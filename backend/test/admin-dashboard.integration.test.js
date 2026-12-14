import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import express from 'express';
import { registerAdminDashboard } from '../src/admin-dashboard.js';

function createPool() {
  const tenantInstances = new Set(['tenant-owned']);
  const providerCalls = [];
  return {
    tenantInstances, providerCalls,
    async query(sql, values = []) {
      const q = String(sql).replace(/\s+/g, ' ').trim().toLowerCase();
      if (/^(create table|alter table|create index)/.test(q)) return { rows: [], rowCount: 0 };
      if (q.startsWith("select config_value from app_settings where config_key='evolution_webhook_token'")) return { rows: [], rowCount: 0 };
      if (q.startsWith("insert into app_settings(config_key,config_value,updated_at) values('evolution_webhook_token'")) return { rows: [], rowCount: 1 };
      if (q.startsWith('select id,instance_name,client_id from wa_client_instances')) return { rows: [{ id: 77, instance_name: 'missing-instance', client_id: 5 }], rowCount: 1 };
      if (q.startsWith('select id from wa_client_instances where instance_name=$1')) return { rows: [], rowCount: 0 };
      if (q.startsWith('insert into wa_admin_instances')) return { rows: [{ instance_name: values[0] }], rowCount: 1 };
      if (q.startsWith('insert into wa_admin_instance_jobs')) return { rows: [{ id: 91 }], rowCount: 1 };
      if (q.startsWith('update wa_admin_instance_jobs')) return { rows: [], rowCount: 1 };
      if (q.startsWith('delete from wa_admin_instances')) return { rows: [], rowCount: 1 };
      if (q.startsWith('delete from wa_client_instances')) return { rows: [], rowCount: 0 };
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

async function setup(t, fetchImpl = null) {
  const pool = createPool(), app = express(), previousFetch = globalThis.fetch, nativeFetch = globalThis.fetch.bind(globalThis);
  app.use(express.json());
  globalThis.fetch = async (url, options = {}) => {
    pool.providerCalls.push({ url: String(url), method: options.method || 'GET', signal: options.signal });
    if (fetchImpl) return fetchImpl(url, options);
    return new Response(JSON.stringify({ status: 'loggedOut' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await registerAdminDashboard(app, { pool, admin: (_req, _res, next) => next(), decryptSecret: () => 'test-api-key' });
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, options = {}) => nativeFetch(base + path, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
  t.after(async () => { globalThis.fetch = previousFetch; await new Promise(resolve => server.close(resolve)); });
  return { pool, request };
}

test('admin disconnect calls Evolution logout and reports Disconnected for shahzad instances', async t => {
  const h = await setup(t);
  const response = await h.request('/api/admin/instances/shahzad/disconnect', { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.status, 'Disconnected');
  assert.equal(h.pool.providerCalls.length, 2); // startup fetchInstances check + logout
  assert.equal(h.pool.providerCalls[1].method, 'DELETE');
  assert.ok(h.pool.providerCalls[1].url.endsWith('/instance/logout/shahzad'));
});

test('admin disconnect refuses tenant-owned instances without calling Evolution', async t => {
  const h = await setup(t);
  const response = await h.request('/api/admin/instances/tenant-owned/disconnect', { method: 'POST', body: '{}' });
  assert.equal(response.status, 403);
  assert.equal(h.pool.providerCalls.length, 1); // startup fetchInstances check only
});


test('admin instances surfaces DB instances missing from Evolution as Unavailable and deletable', async t => {
  const h = await setup(t);
  const response = await h.request('/api/admin/instances');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.instances[0].name, 'missing-instance');
  assert.equal(data.instances[0].status, 'Unavailable');
  assert.equal(data.instances[0].source, 'database');
});

test('Evolution QR connect timeout returns HTTP 504 and a real timeout message', async t => {
  const pool = createPool(), app = express(), previousFetch = globalThis.fetch, nativeFetch = globalThis.fetch.bind(globalThis);
  app.use(express.json());
  globalThis.fetch = async (url, options = {}) => {
    pool.providerCalls.push({ url: String(url), method: options.method || 'GET' });
    if (String(url).endsWith('/instance/fetchInstances')) return new Response('[]', { status: 200 });
    if (String(url).includes('/instance/connect/')) return await new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
    return new Response('{}', { status: 200 });
  };
  await registerAdminDashboard(app, { pool, admin: (_req, _res, next) => next(), decryptSecret: () => 'test-api-key' });
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
  const response = await nativeFetch('http://127.0.0.1:' + server.address().port + '/api/admin/instances/missing-instance/connect');
  assert.equal(response.status, 504);
  assert.match((await response.json()).error, /timed out after 10 seconds/i);
  t.after(async () => { globalThis.fetch = previousFetch; await new Promise(resolve => server.close(resolve)); });
});


test('Connect/QR succeeds with a QR payload and never exposes the Evolution API key', async t => {
  const h = await setup(t, async url => String(url).endsWith('/instance/connect/shahzad')
    ? new Response(JSON.stringify({ base64: 'cXItcGF5bG9hZA==' }), { status: 200 })
    : new Response('[]', { status: 200 }));
  const response = await h.request('/api/admin/instances/shahzad/connect');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.data.base64, 'cXItcGF5bG9hZA==');
  assert.doesNotMatch(JSON.stringify(body), /test-api-key|test-encrypted-key/);
});

test('Connect/QR failure returns the real Evolution error', async t => {
  const h = await setup(t, async url => String(url).endsWith('/instance/connect/shahzad')
    ? new Response(JSON.stringify({ message: 'QR provider rejected request' }), { status: 422 })
    : new Response('[]', { status: 200 }));
  const response = await h.request('/api/admin/instances/shahzad/connect');
  assert.equal(response.status, 422);
  assert.match((await response.json()).error, /QR provider rejected request/);
});

test('Refresh QR success uses the bounded Connect/QR endpoint', async t => {
  const h = await setup(t, async url => String(url).endsWith('/instance/connect/shahzad')
    ? new Response(JSON.stringify({ base64: 'refresh-qr' }), { status: 200 })
    : new Response('[]', { status: 200 }));
  const response = await h.request('/api/admin/instances/shahzad/connect');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.base64, 'refresh-qr');
});

test('Refresh QR failure preserves the provider error', async t => {
  const h = await setup(t, async url => String(url).endsWith('/instance/connect/shahzad')
    ? new Response(JSON.stringify({ error: 'refresh rejected' }), { status: 502 })
    : new Response('[]', { status: 200 }));
  const response = await h.request('/api/admin/instances/shahzad/connect');
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /refresh rejected/);
});

test('Reconnect succeeds and calls Evolution restart', async t => {
  const h = await setup(t);
  const response = await h.request('/api/admin/instances/shahzad/restart', { method: 'POST', body: '{}' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
  assert.ok(h.pool.providerCalls.some(x => x.url.endsWith('/instance/restart/shahzad')));
});

test('Reconnect failure returns the real Evolution error', async t => {
  const h = await setup(t, async url => String(url).endsWith('/instance/restart/shahzad')
    ? new Response(JSON.stringify({ message: 'Evolution restart failed' }), { status: 503 })
    : new Response('{}', { status: 200 }));
  const response = await h.request('/api/admin/instances/shahzad/restart', { method: 'POST', body: '{}' });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /Evolution restart failed/);
});

test('Disconnect failure returns the real Evolution logout error', async t => {
  const h = await setup(t, async url => String(url).endsWith('/instance/logout/shahzad')
    ? new Response(JSON.stringify({ message: 'Evolution logout failed' }), { status: 502 })
    : new Response('{}', { status: 200 }));
  const response = await h.request('/api/admin/instances/shahzad/disconnect', { method: 'POST', body: '{}' });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /Evolution logout failed/);
});

test('Connect/QR and Refresh refuse tenant-owned instances before Evolution access', async t => {
  const h = await setup(t);
  for (const action of ['connect', 'refresh']) {
    const response = await h.request('/api/admin/instances/tenant-owned/connect');
    assert.equal(response.status, 403, action);
  }
  assert.equal(h.pool.providerCalls.length, 1);
});

test('Reconnect refuses tenant-owned instances before Evolution access', async t => {
  const h = await setup(t);
  const response = await h.request('/api/admin/instances/tenant-owned/restart', { method: 'POST', body: '{}' });
  assert.equal(response.status, 403);
  assert.equal(h.pool.providerCalls.length, 1);
});

test('Create Instance still accepts a draft and returns its async job', async t => {
  const h = await setup(t);
  const response = await h.request('/api/admin/instances', { method: 'POST', body: JSON.stringify({ name: 'shahzad' }) });
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.instance, 'shahzad');
  assert.equal(body.jobId, 91);
});

test('Delete Instance still calls Evolution and preserves the existing response contract', async t => {
  const h = await setup(t);
  const response = await h.request('/api/admin/instances/shahzad', { method: 'DELETE' });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.providerDeleted, true);
  assert.ok(h.pool.providerCalls.some(x => x.url.endsWith('/instance/delete/shahzad')));
});


test('instance action buttons bypass the generic capture-phase disabling listener', async () => {
  const source = await readFile(new URL('../src/admin-dashboard.js', import.meta.url), 'utf8');
  assert.match(source, /b\.matches\('\[data-connect\],\[data-refresh\],\[data-restart\],\[data-disconnect\]'\)/);
  assert.match(source, /function setInstanceButtonLoading/);
  assert.match(source, /function resetInstanceButton/);
  assert.match(source, /setTimeout\(\(\)=>controller\.abort\(\),timeoutMs\)/);
  assert.match(source, /let seconds=30/);
});
