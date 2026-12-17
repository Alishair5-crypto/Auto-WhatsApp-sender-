import test from 'node:test';
import express from 'express';
import assert from 'node:assert/strict';
import { createEvolutionWebhookSync, createEvolutionWebhookAuthMiddleware, createEvolutionActionRouteAuth, EVOLUTION_WEBHOOK_EVENTS } from '../src/evolution-webhook.js';

function mockPool(initialToken) {
  const state = { token: initialToken, inserts: 0 };
  return {
    state,
    async query(sql, params) {
      if (sql.includes("select config_value from app_settings where config_key='evolution_webhook_token'")) {
        return { rows: state.token ? [{ config_value: { token: state.token } }] : [] };
      }
      if (sql.includes("insert into app_settings") && sql.includes("evolution_webhook_token")) {
        state.inserts += 1;
        if (!state.token) state.token = params[0].token;
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('select instance_name from wa_client_instances')) return { rows: [] };
      throw new Error('Unexpected SQL in test: ' + sql);
    }
  };
}

test('registration does not retain a startup-cached token and always uses the current database token', async () => {
  const pool = mockPool('startup-token-old');
  const registered = new Map();
  const evolution = async (path, method, body, timeout, onStatus) => {
    onStatus?.(200);
    const name = decodeURIComponent(path.split('/').pop());
    if (path.startsWith('/webhook/set/')) registered.set(name, body.webhook.url);
    if (path.startsWith('/webhook/find/')) return { webhook: { url: registered.get(name) } };
    return {};
  };
  const sync = createEvolutionWebhookSync({
    pool,
    evolution,
    publicBaseUrl: 'https://backend.example.test'
  });

  const first = await sync.syncEvolutionWebhook('cl1_khalid599_ece96e');
  pool.state.token = 'rotated-current-token';
  const second = await sync.syncEvolutionWebhook('cl1_khalid599_ece96e');

  assert.equal(new URL(registered.get('cl1_khalid599_ece96e')).searchParams.get('token'), 'rotated-current-token');
  assert.equal(first.sha256Match, true);
  assert.equal(second.sha256Match, true);
  assert.equal(second.dbTokenLast4, 'oken');
  assert.equal(second.evolutionUrlTokenLast4, 'oken');
  assert.equal(second.evolutionHttpStatus, 200);
  assert.deepEqual(EVOLUTION_WEBHOOK_EVENTS, ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'CONNECTION_UPDATE', 'SEND_MESSAGE']);
});

test('missing token is generated and persisted once before webhook registration', async () => {
  const pool = mockPool('');
  const evolution = async (path, method, body, timeout, onStatus) => {
    onStatus?.(200);
    if (path.startsWith('/webhook/set/')) pool.state.registeredUrl = body.webhook.url;
    if (path.startsWith('/webhook/find/')) return { webhook: { url: pool.state.registeredUrl } };
    return {};
  };
  const sync = createEvolutionWebhookSync({
    pool,
    evolution,
    publicBaseUrl: 'https://backend.example.test',
    randomBytesImpl: () => Buffer.alloc(32, 7)
  });
  const result = await sync.syncEvolutionWebhook('cl1_khalid599_ece96e');
  assert.equal(pool.state.inserts, 1);
  assert.equal(pool.state.token, '07'.repeat(32));
  assert.equal(result.sha256Match, true);
});

test('valid callback token proceeds to handler and invalid token returns HTTP 401', async () => {
  const pool = mockPool('db-current-token');
  const auth = createEvolutionWebhookAuthMiddleware({ pool });
  const invoke = async (token) => {
    let status = null;
    let jsonBody = null;
    let proceeded = false;
    const res = {
      sendStatus(code) { status = code; return this; },
      status(code) { status = code; return this; },
      json(body) { jsonBody = body; return this; }
    };
    await auth({
      query: { token },
      body: { event: 'messages.update', instance: 'cl1_khalid599_ece96e', data: { key: { id: 'message-id-test' } } }
    }, res, () => {
      proceeded = true;
      status = 200;
      jsonBody = { success: true };
    });
    return { status, jsonBody, proceeded };
  };

  assert.deepEqual(await invoke('db-current-token'), {
    status: 200,
    jsonBody: { success: true },
    proceeded: true
  });
  assert.deepEqual(await invoke('wrong-token'), {
    status: 401,
    jsonBody: null,
    proceeded: false
  });
});


test('webhook route bypasses generic license auth while send actions remain license-protected', async (t) => {
  const pool = mockPool('valid-webhook-token');
  const app = express();
  app.use(express.json());
  const licenseAuth = (req, res, next) => {
    if (!req.headers['x-license-key'] || !req.headers['x-device-id']) return res.status(401).json({ error: 'License key and device ID are required' });
    return next();
  };
  const webhookAuth = createEvolutionWebhookAuthMiddleware({ pool });
  app.post('/api/evolution/:action', createEvolutionActionRouteAuth(licenseAuth), (_req, res) => res.status(202).json({ route: 'generic-action' }));
  app.post('/api/evolution/webhook', webhookAuth, (_req, res) => res.status(200).json({ route: 'webhook-handler' }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const payload = { event: 'messages.update', instance: 'cl1_test', data: { key: { id: 'provider-test-id' } } };
  const validWebhook = await fetch(base + '/api/evolution/webhook?token=valid-webhook-token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  assert.equal(validWebhook.status, 200);
  assert.deepEqual(await validWebhook.json(), { route: 'webhook-handler' });
  const sendWithoutLicense = await fetch(base + '/api/evolution/send-text', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  assert.equal(sendWithoutLicense.status, 401);
  assert.deepEqual(await sendWithoutLicense.json(), { error: 'License key and device ID are required' });
  const invalidWebhook = await fetch(base + '/api/evolution/webhook?token=wrong-token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  assert.equal(invalidWebhook.status, 401);
});
