import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { registerAdminDashboard } from '../src/admin-dashboard.js';

function createPool() {
  const tenantInstances = new Set(['tenant-owned']);
  const providerCalls = [];
  return {
    tenantInstances, providerCalls,
    async query(sql, values = []) {
      const q = String(sql).replace(/\\s+/g, ' ').trim().toLowerCase();
      if (/^(create table|alter table|create index)/.test(q)) return { rows: [], rowCount: 0 };
      if (q.startsWith("select config_value from app_settings where config_key='evolution_webhook_token'")) return { rows: [], rowCount: 0 };
      if (q.startsWith("insert into app_settings(config_key,config_value,updated_at) values('evolution_webhook_token'")) return { rows: [], rowCount: 1 };
      if (q.startsWith('select client_id from wa_client_instances where instance_name=$1 and client_id is not null')) {
        const rows = tenantInstances.has(values[0]) ? [{ client_id: 1 }] : [];
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith("select config_value from app_settings where config_key='evolution'")) {
        return { rows: [{ config_value: { url: 'https://evolution.test', encryptedKey: 'test-encrypted-key' } }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };
}

async function setup(t) {
  const pool = createPool(), app = express(), previousFetch = globalThis.fetch, nativeFetch = globalThis.fetch.bind(globalThis);
  app.use(express.json());
  globalThis.fetch = async (url, options = {}) => {
    pool.providerCalls.push({ url: String(url), method: options.method || 'GET' });
    return new Response(JSON.stringify({ status: 'loggedOut' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await registerAdminDashboard(app, { pool, admin: (_req, _res, next) => next(), decryptSecret: () => 'test-api-key' });
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, options = {}) => nativeFetch(base + path, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
  t.after(async () => { globalThis.fetch = previousFetch; await new Promise(resolve => server.close(resolve)); });
  return { pool, request };
}

test('admin disconnect calls Evolution logout and reports Disconnected for admin-owned instances', async t => {
  const h = await setup(t);
  const response = await h.request('/api/admin/instances/admin-owned/disconnect', { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.status, 'Disconnected');
  assert.equal(h.pool.providerCalls.length, 1);
  assert.equal(h.pool.providerCalls[0].method, 'DELETE');
  assert.match(h.pool.providerCalls[0].url, /\\/instance\\/logout\\/admin-owned$/);
});

test('admin disconnect refuses tenant-owned instances without calling Evolution', async t => {
  const h = await setup(t);
  const response = await h.request('/api/admin/instances/tenant-owned/disconnect', { method: 'POST', body: '{}' });
  assert.equal(response.status, 403);
  assert.equal(h.pool.providerCalls.length, 0);
});
