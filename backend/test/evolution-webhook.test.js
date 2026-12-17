import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvolutionWebhookSync, createEvolutionWebhookAuthMiddleware, EVOLUTION_WEBHOOK_EVENTS } from '../src/evolution-webhook.js';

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
