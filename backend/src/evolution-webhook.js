import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const EVOLUTION_WEBHOOK_EVENTS = [
  'MESSAGES_UPSERT',
  'MESSAGES_UPDATE',
  'CONNECTION_UPDATE',
  'SEND_MESSAGE'
];

const sha256 = (value) => createHash('sha256').update(String(value)).digest('hex');
const last4 = (value) => String(value || '').slice(-4);

function extractRegisteredWebhookUrl(value) {
  if (!value || typeof value !== 'object') return '';
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractRegisteredWebhookUrl(item);
      if (found) return found;
    }
    return '';
  }
  const webhook = value.webhook && typeof value.webhook === 'object' ? value.webhook : value;
  if (typeof webhook.url === 'string') return webhook.url;
  if (typeof webhook.webhookUrl === 'string') return webhook.webhookUrl;
  for (const key of ['data', 'response', 'config', 'webhook']) {
    const found = extractRegisteredWebhookUrl(value[key]);
    if (found) return found;
  }
  return '';
}

export function createEvolutionWebhookSync({
  pool,
  evolution,
  publicBaseUrl,
  randomBytesImpl = randomBytes
}) {
  async function readCurrentToken() {
    let result = await pool.query(
      "select config_value from app_settings where config_key='evolution_webhook_token'"
    );
    let token = String(result.rows[0]?.config_value?.token || '');
    if (!token) {
      const generated = randomBytesImpl(32).toString('hex');
      await pool.query(
        "insert into app_settings(config_key,config_value,updated_at) values('evolution_webhook_token',$1,now()) on conflict(config_key) do nothing",
        [{ token: generated }]
      );
      result = await pool.query(
        "select config_value from app_settings where config_key='evolution_webhook_token'"
      );
      token = String(result.rows[0]?.config_value?.token || '');
    }
    if (!token) throw new Error('Evolution webhook token could not be initialized');
    return token;
  }

  function callbackFor(token) {
    const configured = String(publicBaseUrl || '').trim();
    if (!configured) throw new Error('PUBLIC_BASE_URL or RAILWAY_PUBLIC_DOMAIN is required for Evolution callbacks');
    let origin;
    try {
      const parsed = new URL(configured.includes('://') ? configured : 'https://' + configured);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('invalid origin');
      origin = parsed.origin;
    } catch {
      throw new Error('PUBLIC_BASE_URL or RAILWAY_PUBLIC_DOMAIN must be a valid HTTPS origin');
    }
    const callback = new URL('/api/evolution/webhook', origin);
    callback.searchParams.set('token', token);
    return callback.toString();
  }

  async function syncEvolutionWebhook(instanceName) {
    const name = String(instanceName || '').trim();
    if (!name) throw new Error('Evolution instance name is required');
    // Always read the database immediately before constructing the provider URL.
    const dbToken = await readCurrentToken();
    const callbackUrl = callbackFor(dbToken);
    let registrationStatus = null;
    await evolution(
      '/webhook/set/' + encodeURIComponent(name),
      'POST',
      {
        webhook: {
          enabled: true,
          url: callbackUrl,
          events: EVOLUTION_WEBHOOK_EVENTS,
          webhook_by_events: false,
          webhook_base64: false
        }
      },
      12000,
      (status) => { registrationStatus = status; }
    );

    let registeredUrl = '';
    let inspectStatus = null;
    try {
      const config = await evolution(
        '/webhook/find/' + encodeURIComponent(name),
        'GET',
        undefined,
        10000,
        (status) => { inspectStatus = status; }
      );
      registeredUrl = extractRegisteredWebhookUrl(config);
    } catch (error) {
      console.warn('[EVOLUTION WEBHOOK SYNC] config inspection failed instance=' + name + ' status=' + String(error.status || 'unknown'));
    }

    let evolutionToken = '';
    try {
      if (registeredUrl) evolutionToken = new URL(registeredUrl).searchParams.get('token') || '';
    } catch {
      evolutionToken = '';
    }
    const sha256Match = Boolean(evolutionToken) &&
      sha256(evolutionToken) === sha256(dbToken);
    const diagnostic = {
      instance: name,
      evolutionUrlTokenLast4: last4(evolutionToken),
      dbTokenLast4: last4(dbToken),
      sha256Match,
      evolutionHttpStatus: registrationStatus,
      configHttpStatus: inspectStatus
    };
    console.log('[EVOLUTION WEBHOOK SYNC] instance=' + name +
      ' evolutionUrlTokenLast4=' + diagnostic.evolutionUrlTokenLast4 +
      ' dbTokenLast4=' + diagnostic.dbTokenLast4 +
      ' sha256Match=' + String(sha256Match) +
      ' evolutionHttpStatus=' + String(registrationStatus ?? 'unknown'));
    return diagnostic;
  }

  async function syncAllEvolutionWebhooks() {
    const provider = await evolution('/instance/fetchInstances');
    const providerRows = Array.isArray(provider) ? provider : (provider.instances || []);
    const providerNames = providerRows.map((row) =>
      row.instance?.instanceName || row.instanceName || row.name
    ).filter(Boolean);
    const database = await pool.query(
      "select instance_name from wa_client_instances union select instance_name from wa_admin_instances where status not in ('Draft','Failed')"
    );
    const names = [...new Set([...providerNames, ...database.rows.map((row) => row.instance_name).filter(Boolean)])];
    const results = [];
    for (const name of names) {
      try {
        const result = await syncEvolutionWebhook(name);
        results.push(result);
      } catch (error) {
        console.error('[EVOLUTION WEBHOOK SYNC] failed instance=' + name + ' status=' + String(error.status || 'unknown') + ' error=' + String(error.message || error));
        results.push({ instance: name, success: false, error: String(error.message || 'Webhook sync failed') });
      }
    }
    return results;
  }

  return { readCurrentToken, syncEvolutionWebhook, syncAllEvolutionWebhooks };
}

function tokenFromRequest(req) {
  try {
    const requestUrl = req.originalUrl || req.url;
    if (!requestUrl) return String(req.query?.token || '');
    return new URL(String(requestUrl), 'http://localhost').searchParams.get('token') || '';
  } catch {
    return String(req.query?.token || '');
  }
}

function tokenMatch(supplied, expected) {
  return Boolean(supplied && expected &&
    Buffer.byteLength(supplied) === Buffer.byteLength(expected) &&
    timingSafeEqual(Buffer.from(supplied), Buffer.from(expected)));
}

// Installed before all application middleware. If anything other than the
// webhook token middleware returns 401, this records the same safe fingerprints.
export function createEvolutionWebhook401AuditMiddleware({ pool, logger = console }) {
  return function evolutionWebhook401Audit(req, res, next) {
    const path = String(req.path || req.url || '').split('?')[0];
    if (req.method !== 'POST' || !['/api/evolution/webhook', '/api/webhooks/evolution'].includes(path)) {
      return next();
    }
    const supplied = tokenFromRequest(req);
    res.on('finish', async () => {
      if (res.statusCode !== 401 || req.evolutionWebhookAuthRejected) return;
      let expected = '';
      try {
        const result = await pool.query(
          "select config_value from app_settings where config_key='evolution_webhook_token'"
        );
        expected = String(result.rows[0]?.config_value?.token || '');
      } catch {
        // Preserve the response trace even if the diagnostic DB read fails.
      }
      const body = req.body || {};
      logger.error(JSON.stringify({
        event: 'evolution_webhook_401',
        rejectionStage: 'before_webhook_token_auth',
        method: req.method,
        path,
        instanceRaw: body.instance ?? body.instanceName ?? body.sender ?? null,
        suppliedTokenLast4: last4(supplied),
        expectedTokenLast4: last4(expected),
        tokenSource: 'url.query.token',
        sha256Match: tokenMatch(supplied, expected),
        eventName: String(body.event || 'unknown'),
        providerId: String(body.data?.key?.id || body.data?.[0]?.key?.id || body.data?.data?.key?.id || 'unknown')
      }));
    });
    next();
  };
}

export function createEvolutionWebhookAuthMiddleware({ pool, logger = console }) {
  return async function evolutionWebhookAuth(req, res, next) {
    const supplied = tokenFromRequest(req);
    const event = String(req.body?.event || 'unknown');
    const data = req.body?.data || {};
    const keyId = String(data.key?.id || data[0]?.key?.id || data.data?.key?.id || data.id || data.messageId || 'unknown');
    let expected = '';
    try {
      const tokenResult = await pool.query(
        "select config_value from app_settings where config_key='evolution_webhook_token'"
      );
      expected = String(tokenResult.rows[0]?.config_value?.token || '');
      const match = tokenMatch(supplied, expected);
      if (!match) {
        req.evolutionWebhookAuthRejected = true;
        const instanceRaw = req.body?.instance ?? req.body?.instanceName ?? req.body?.sender ?? null;
        logger.error(JSON.stringify({
          event: 'evolution_webhook_401',
          rejectionStage: 'webhook_token_auth',
          instanceRaw,
          suppliedTokenLast4: last4(supplied),
          expectedTokenLast4: last4(expected),
          tokenSource: 'url.query.token',
          sha256Match: false,
          eventName: event,
          providerId: keyId
        }));
        return res.sendStatus(401);
      }
      return next();
    } catch (error) {
      logger.error(JSON.stringify({
        event: 'evolution_webhook_auth_error',
        rejectionStage: 'webhook_token_lookup',
        instanceRaw: req.body?.instance ?? req.body?.instanceName ?? req.body?.sender ?? null,
        suppliedTokenLast4: last4(supplied),
        expectedTokenLast4: last4(expected),
        tokenSource: 'url.query.token',
        sha256Match: tokenMatch(supplied, expected)
      }));
      return res.sendStatus(503);
    }
  };
}


/** Skip the generic authenticated Evolution action route for the webhook path. */
export function createEvolutionActionRouteAuth(licenseAuth) {
  return function evolutionActionRouteAuth(req, res, next) {
    if (req.params.action === 'webhook') return next('route');
    return licenseAuth(req, res, next);
  };
}
