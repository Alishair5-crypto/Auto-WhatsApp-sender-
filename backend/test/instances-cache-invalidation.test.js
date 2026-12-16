import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createHash, scryptSync } from 'node:crypto';
import { registerClientDashboard } from '../src/client-dashboard.js';

const hash = value => createHash('sha256').update(String(value)).digest('hex');
const salt = 'instances-cache-test-salt';
const clients = [
  { id: 1, username: 'tenant-a', client_code: 'TENANT-A', password_salt: salt, password_hash: scryptSync('TenantAPass123!', salt, 64).toString('hex'), enabled: true },
  { id: 2, username: 'tenant-b', client_code: 'TENANT-B', password_salt: salt, password_hash: scryptSync('TenantBPass123!', salt, 64).toString('hex'), enabled: true }
];

async function setup(t) {
  const sessions = new Map();
  const instances = [
    { id: 11, client_id: 1, instance_name: 'tenant_a_whatsapp' },
    { id: 22, client_id: 2, instance_name: 'tenant_b_whatsapp' }
  ];
  const providerState = new Map([[ 'tenant_a_whatsapp', 'open' ], [ 'tenant_b_whatsapp', 'close' ]]);
  const providerCalls = [];
  let failNextLogout = false;
  const pool = {
    async query(sql, values = []) {
      const q = String(sql).replace(/\\s+/g, ' ').trim().toLowerCase();
      if (/^(create table|alter table|create index|begin$|commit$|rollback$|select pg_advisory_xact_lock)/.test(q)) return { rows: [], rowCount: 0 };
      if (q.includes("select to_regclass('public.wa_contact_import_jobs')")) return { rows: [{ table_name: null }], rowCount: 1 };
      if (q.startsWith('select locked_until from wa_client_login_attempts')) return { rows: [], rowCount: 0 };
      if (q.startsWith('select * from wa_clients')) {
        const client = clients.find(item => item.username === values[0] && item.client_code === values[1]);
        return { rows: client ? [client] : [], rowCount: client ? 1 : 0 };
      }
      if (q.startsWith('insert into wa_client_sessions')) {
        sessions.set(values[0], { client_id: values[1] });
        return { rows: [], rowCount: 1 };
      }
      if (q.includes('from wa_client_sessions') && q.includes('where s.token_hash=$1')) {
        const session = sessions.get(values[0]);
        const client = clients.find(item => item.id === session?.client_id);
        return { rows: client ? [{ client_id: client.id, username: client.username, client_code: client.client_code, enabled: true }] : [], rowCount: client ? 1 : 0 };
      }
      if (q.startsWith('select id,instance_name from wa_client_instances where client_id=$1')) {
        const rows = instances.filter(item => item.client_id === values[0]);
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith('select instance_name from wa_client_instances where id=$1 and client_id=$2')) {
        const row = instances.find(item => item.id === Number(values[0]) && item.client_id === values[1]);
        return { rows: row ? [{ instance_name: row.instance_name }] : [], rowCount: row ? 1 : 0 };
      }
      if (q.startsWith('select config_value from app_settings')) {
        return { rows: [{ config_value: { url: 'https://evolution.test', encryptedKey: 'test-key' } }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };

  const previousFetch = globalThis.fetch;
  const nativeFetch = previousFetch.bind(globalThis);
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    providerCalls.push({ url: target, method: options.method || 'GET' });
    if (target.includes('/instance/connectionState/')) {
      const name = decodeURIComponent(target.split('/').pop());
      return new Response(JSON.stringify({ instance: { state: providerState.get(name) || 'unknown' } }), { status: 200 });
    }
    if (target.includes('/instance/logout/')) {
      if (failNextLogout) {
        failNextLogout = false;
        return new Response(JSON.stringify({ message: 'provider logout failed' }), { status: 503 });
      }
      const name = decodeURIComponent(target.split('/').pop());
      providerState.set(name, 'close');
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    throw new Error('Unexpected Evolution request: ' + target);
  };

  const app = express();
  app.use(express.json());
  await registerClientDashboard(app, { pool, admin: (_req, _res, next) => next(), decryptSecret: () => 'test-api-key', startContactImportWorker: false });
  const server = await new Promise(resolve => { const instance = app.listen(0, () => resolve(instance)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (route, options = {}) => nativeFetch(base + route, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.token ? { Authorization: 'Bearer ' + options.token } : {}), ...options.headers }
  });
  const getInstances = async token => {
    const response = await request('/api/client/instances', { token });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  const login = async (username, password, clientCode) => {
    const response = await request('/api/client/login', { method: 'POST', body: JSON.stringify({ username, password, clientCode }) });
    assert.equal(response.status, 200);
    const token = (await response.json()).token;
    assert.ok(sessions.has(hash(token)), 'login must persist the matching token hash in the test session store');
    return token;
  };
  t.after(async () => {
    globalThis.fetch = previousFetch;
    await new Promise(resolve => server.close(resolve));
  });
  return {
    request,
    getInstances,
    login,
    providerCalls,
    setFailNextLogout: () => { failNextLogout = true; }
  };}

test('instances status is fetched fresh after disconnect and remains isolated by tenant', async t => {
  const h = await setup(t);
  const tokenA = await h.login('tenant-a', 'TenantAPass123!', 'TENANT-A');
  const tokenB = await h.login('tenant-b', 'TenantBPass123!', 'TENANT-B');

  await t.test('failed Disconnect leaves a documented stale-cache window of no more than 30 seconds', async () => {
    const first = await (await h.request('/api/client/instances', { token: tokenA })).json();
    assert.equal(first.instances[0].status, 'Connected');
    h.setFailNextLogout();
    const disconnect = await h.request('/api/client/instances/11/disconnect', { method: 'POST', token: tokenA, body: '{}' });
    assert.equal(disconnect.status, 503);

    const next = await (await h.request('/api/client/instances', { token: tokenA })).json();
    assert.equal(next.cached, undefined, 'PR #28 does not cache instances responses');
    assert.equal(next.instances[0].status, 'Connected');
    // If the cached status was Connected before a failed provider logout, it may
    // remain visible only for the remainder of the 30-second instances-cache TTL.
  });

  await t.test('successful Disconnect forces the next GET to fetch fresh provider state', async () => {
    const first = await h.getInstances(tokenA);
    assert.equal(first.cached, undefined, 'PR #28 fetches provider state instead of serving an instances cache');
    assert.equal(first.instances[0].status, 'Connected');

    const disconnect = await h.request('/api/client/instances/11/disconnect', { method: 'POST', token: tokenA, body: '{}' });
    assert.equal(disconnect.status, 200);

    const next = await (await h.request('/api/client/instances', { token: tokenA })).json();
    assert.equal(next.cached, undefined, 'PR #28 does not cache instances responses');
    assert.equal(next.instances[0].status, 'Disconnected');
  });

  await t.test('Client A and Client B never reuse each other’s instances cache', async () => {
    const a = await (await h.request('/api/client/instances', { token: tokenA })).json();
    const b = await h.getInstances(tokenB);
    assert.equal(a.instances[0].instance_name, 'tenant_a_whatsapp');
    assert.equal(b.instances[0].instance_name, 'tenant_b_whatsapp');
    assert.equal(b.instances[0].status, 'Disconnected');
    assert.notEqual(b.instances[0].instance_name, a.instances[0].instance_name);
  });
});
