import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createHash, scryptSync } from 'node:crypto';
import { registerClientDashboard, readableEvolutionError } from '../src/client-dashboard.js';

const tokenHash = (token) => createHash('sha256').update(String(token)).digest('hex');
const salt = 'integration-test-salt';
const clients = [
  { id: 1, username: 'tenantone', client_code: 'TENANT-01', password_salt: salt, password_hash: scryptSync('CorrectPass123!', salt, 64).toString('hex'), enabled: true },
  { id: 2, username: 'tenanttwo', client_code: 'TENANT-02', password_salt: salt, password_hash: scryptSync('CorrectPass456!', salt, 64).toString('hex'), enabled: true }
];

function createPool() {
  const sessions = new Map(), attempts = new Map(), templates = [], campaigns = [], sentMessages = [], campaignMessages = [], reportSummarySql = [];
  const instances = [
    { id: 11, client_id: 1, instance_name: 'tenant1_main' },
    { id: 22, client_id: 2, instance_name: 'tenant2_main' }
  ];
  const contacts = [
    { id: 101, client_id: 1, name: 'Tenant One Contact', phone: '923001111111', group_name: 'A', opted_in: true },
    { id: 202, client_id: 2, name: 'Tenant Two Contact', phone: '923002222222', group_name: 'B', opted_in: true }
  ];
  let nextTemplateId = 1, nextCampaignId = 100, nextContactId = 300;
  return {
    sessions, attempts, templates, campaigns, sentMessages, campaignMessages, reportSummarySql, instances, contacts,
    async query(sql, values = []) {
      const q = String(sql).replace(/\s+/g, ' ').trim().toLowerCase();
      if (/^(create table|alter table|create index)/.test(q)) return { rows: [], rowCount: 0 };
      if (q.startsWith('select locked_until from wa_client_login_attempts')) {
        const a = attempts.get(values[0] + '|' + values[1]);
        return a?.lockedUntil > Date.now() ? { rows: [{ locked_until: new Date(a.lockedUntil) }], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (q.startsWith('select * from wa_clients')) {
        const c = clients.find(x => x.username === values[0] && x.client_code === values[1]);
        return { rows: c ? [c] : [], rowCount: c ? 1 : 0 };
      }
      if (q.startsWith('insert into wa_client_login_attempts')) {
        const key = values[0] + '|' + values[1], prior = attempts.get(key);
        const failedAttempts = prior?.lockedUntil && prior.lockedUntil <= Date.now() ? 1 : (prior?.failedAttempts || 0) + 1;
        const lockedUntil = failedAttempts >= 5 ? Date.now() + 15 * 60 * 1000 : null;
        attempts.set(key, { failedAttempts, lockedUntil });
        return { rows: [{ failed_attempts: failedAttempts, locked_until: lockedUntil ? new Date(lockedUntil) : null }], rowCount: 1 };
      }
      if (q.startsWith('delete from wa_client_login_attempts')) {
        attempts.delete(values[0] + '|' + values[1]); return { rows: [], rowCount: 1 };
      }
      if (q.startsWith('insert into wa_client_sessions')) {
        sessions.set(values[0], { client_id: values[1], expiresAt: Date.now() + 12 * 60 * 60 * 1000 });
        return { rows: [], rowCount: 1 };
      }
      if (q.startsWith('select s.client_id,c.username,c.client_code,c.enabled from wa_client_sessions')) {
        const session = sessions.get(values[0]), c = clients.find(x => x.id === session?.client_id);
        return session && session.expiresAt > Date.now() && c?.enabled
          ? { rows: [{ client_id: c.id, username: c.username, client_code: c.client_code, enabled: c.enabled }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (q.startsWith('delete from wa_client_sessions')) {
        sessions.delete(values[0]); return { rows: [], rowCount: 1 };
      }
      if (q.startsWith('select id,instance_name from wa_client_instances where client_id=$1')) {
        const rows = instances.filter(x => x.client_id === values[0]);
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith('select instance_name from wa_client_instances where id=$1 and client_id=$2')) {
        const row = instances.find(x => x.id === Number(values[0]) && x.client_id === values[1]);
        return { rows: row ? [{ instance_name: row.instance_name }] : [], rowCount: row ? 1 : 0 };
      }
      if (q.startsWith('select phone from wa_contacts where client_id=$1 and phone=any')) {
        const rows = contacts.filter(x => x.client_id === values[0] && values[1].includes(x.phone)).map(x => ({ phone: x.phone }));
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith('insert into wa_contacts(client_id,name,phone,group_name,notes,opted_in)')) {
        const exists = contacts.some(x => x.client_id === values[0] && x.phone === values[2]);
        if (exists) return { rows: [], rowCount: 0 };
        const row = { id: nextContactId++, client_id: values[0], name: values[1], phone: values[2], group_name: values[3], notes: values[4], opted_in: values[5] };
        contacts.push(row); return { rows: [{ id: row.id }], rowCount: 1 };
      }
      if (q.startsWith('select id,name,phone,email,group_name as')) {
        const rows = contacts.filter(x => x.client_id === values[0] && (!values[1] || (x.name + x.phone + (x.email || '')).toLowerCase().includes(String(values[1]).toLowerCase())));
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith('select count(*)::int total from wa_contacts where client_id=$1')) {
        const rows = contacts.filter(x => x.client_id === values[0] && (!values[1] || (x.name + x.phone + (x.email || '')).toLowerCase().includes(String(values[1]).toLowerCase())));
        return { rows: [{ total: rows.length }], rowCount: 1 };
      }
      if (q.startsWith('insert into wa_client_templates')) {
        let row = templates.find(x => x.client_id === values[0] && x.name === values[1]);
        if (row) row.body = values[2];
        else { row = { id: nextTemplateId++, client_id: values[0], name: values[1], body: values[2] }; templates.push(row); }
        return { rows: [row], rowCount: 1 };
      }
      if (q.startsWith('select id,name,body,created_at,updated_at from wa_client_templates')) {
        const rows = templates.filter(x => x.client_id === values[0]);
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith('update wa_client_templates set name=$1,body=$2,media_url=$3,updated_at=now()')) {
        const row = templates.find(x => x.id === Number(values[3]) && x.client_id === values[4]);
        if (!row) return { rows: [], rowCount: 0 };
        row.name = values[0]; row.body = values[1]; row.media_url = values[2];
        return { rows: [row], rowCount: 1 };
      }
      if (q.startsWith('delete from wa_client_templates')) {
        const index = templates.findIndex(x => x.id === Number(values[0]) && x.client_id === values[1]);
        if (index < 0) return { rows: [], rowCount: 0 };
        const [row] = templates.splice(index, 1); return { rows: [row], rowCount: 1 };
      }
      if (q.startsWith('select id from wa_contacts where client_id=$1 and id=any')) {
        const ids = values[1].map(Number), rows = contacts.filter(x => x.client_id === values[0] && x.opted_in && ids.includes(x.id)).map(x => ({ id: x.id }));
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith('select c.id,c.name, case when campaign_summary.total>0')) {
        const row = campaigns.find(x => x.id === Number(values[0]) && x.client_id === values[1]);
        return { rows: row ? [{ id: row.id, name: row.name, status: row.status || 'queued' }] : [], rowCount: row ? 1 : 0 };
      }
      if (q.startsWith('select campaign_summary.total,campaign_summary.sent')) {
        reportSummarySql.push(q);
        const rows = campaignMessages.filter(x => x.campaign_id === Number(values[0]) && x.client_id === values[1]);
        const campaign = campaigns.find(x => x.id === Number(values[0]) && x.client_id === values[1]);
        const total = campaign?.contact_ids?.length || contacts.filter(x => x.client_id === values[1] && x.opted_in).length;
        const countDistinct = statuses => new Set(rows.filter(x => statuses.includes(x.status)).map(x => x.contact_id)).size;
        const sent = countDistinct(['sent','delivered','read']), delivered = countDistinct(['delivered','read']);
        const failed = countDistinct(['failed']), read = countDistinct(['read']);
        const attempted = countDistinct(['sent','delivered','read','failed']);
        return { rows: [{ total, sent, delivered, read, failed, pending: Math.max(total-attempted,0) }], rowCount: 1 };
      }
      if (q.startsWith('select ct.phone,ct.name contact_name,coalesce(m.status,\'pending\') status')) {
        const rows = campaignMessages.filter(x => x.campaign_id === Number(values[0]) && x.client_id === values[1]).map(x => ({ phone: x.phone || contacts.find(c => c.id === x.contact_id)?.phone || '', contact_name: contacts.find(c => c.id === x.contact_id && c.client_id === values[1])?.name || x.phone || '', status: x.status, failed_reason: x.status === 'failed' ? (x.failed_reason || x.details?.error?.message || x.details?.error?.error || x.details?.error || x.details?.message || '') : '', created_at: x.created_at || new Date(0).toISOString() }));
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith('select c.id,c.name,c.instance_name,c.message,c.status,c.status_reason')) {
        const [clientId, search, limit, offset] = values;
        const matched = campaigns.filter(x => x.client_id === clientId && (!search || x.name.toLowerCase().includes(search.toLowerCase()))).sort((a,b) => b.id-a.id);
        const rows = matched.slice(offset, offset + limit).map(x => {
          const messages = campaignMessages.filter(m => m.campaign_id === x.id && m.client_id === clientId);
          const total = x.contact_ids?.length || contacts.filter(contact => contact.client_id === clientId && contact.opted_in).length;
          const distinct = statuses => new Set(messages.filter(m => statuses.includes(m.status)).map(m => m.contact_id)).size;
          const sent = distinct(['sent','delivered','read']), delivered = distinct(['delivered','read']);
          const failed = distinct(['failed']), read = distinct(['read']);
          const attempted = distinct(['sent','delivered','read','failed']);
          return { ...x, total, sent, failed, delivered, read, pending: Math.max(total-attempted,0) };
        });
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith("select count(*)::int total from wa_campaigns where client_id=$1 and ($2=''")) {
        const rows = campaigns.filter(x => x.client_id === values[0] && (!values[1] || x.name.toLowerCase().includes(values[1].toLowerCase())));
        return { rows: [{ total: rows.length }], rowCount: 1 };
      }
      if (q.startsWith('select c.id,c.name,c.instance_name,c.message,c.media_url,c.delay_seconds,c.campaign_limit,c.daily_limit,c.failure_limit from wa_campaigns c where c.id=$1 and c.client_id=$2')) {
        const row = campaigns.find(x => x.id === Number(values[0]) && x.client_id === values[1]);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (q.startsWith('select distinct c.id from wa_campaign_messages m join wa_contacts c')) {
        const rows = [...new Set(campaignMessages.filter(x => x.campaign_id === Number(values[0]) && x.client_id === values[1] && x.status === 'failed')
          .filter(x => contacts.some(c => c.id === x.contact_id && c.client_id === values[1] && c.opted_in))
          .filter(x => !campaignMessages.some(ok => ok.campaign_id === x.campaign_id && ok.client_id === values[1] && ok.contact_id === x.contact_id && ['sent','delivered','read'].includes(ok.status)))
          .map(x => x.contact_id))].sort((a,b)=>a-b).map(id=>({id}));
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith('insert into wa_campaigns(client_id')) {
        const row = { id: nextCampaignId++, client_id: values[0], name: values[1], instance_name: values[2], message: values[3], media_url: values[4], contact_ids: values[5], status: values[6], scheduled_at: values[7], delay_seconds: values[8], campaign_limit: values[9], daily_limit: values[10], failure_limit: values[11] };
        campaigns.push(row); return { rows: [row], rowCount: 1 };
      }
      if (q.startsWith("update wa_campaigns set status='sending'")) {
        const row = campaigns.find(x => x.id === Number(values[0]) && x.client_id !== null);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (q.startsWith('select id,name,phone from wa_contacts where client_id=$1 and opted_in=true')) {
        const ids = values[1] || [];
        const rows = contacts.filter(x => x.client_id === values[0] && x.opted_in && (!ids.length || ids.includes(x.id)));
        return { rows, rowCount: rows.length };
      }
      if (q.startsWith('select 1 from wa_contacts where id=$1 and client_id=$2 and opted_in=true')) {
        const row = contacts.find(x => x.id === Number(values[0]) && x.client_id === values[1] && x.opted_in);
        return { rows: row ? [{ '?column?': 1 }] : [], rowCount: row ? 1 : 0 };
      }
      if (q.startsWith('select config_value from app_settings')) {
        return { rows: [{ config_value: { url: 'https://evolution.test', encryptedKey: 'test-encrypted-key' } }], rowCount: 1 };
      }
      if (q.startsWith('select 1 from wa_campaign_messages where campaign_id=$1 and contact_id=$2')) return { rows: [], rowCount: 0 };
      if (q.startsWith('insert into wa_client_daily_usage')) return { rows: [], rowCount: 1 };
      if (q.startsWith('update wa_client_daily_usage set daily_limit=least')) return { rows: [{ sent_count: 1 }], rowCount: 1 };
      if (q.startsWith('select sent_count,daily_limit from wa_client_daily_usage')) return { rows: [{ sent_count: 1, daily_limit: 500 }], rowCount: 1 };
      if (q.startsWith("select count(*)::int count from wa_campaign_messages where campaign_id=$1 and status in")) {
        const count = sentMessages.filter(x => Number(x.values[1]) === Number(values[0]) && /'sent'/.test(x.query)).length;
        return { rows: [{ count }], rowCount: 1 };
      }
      if (q.startsWith("select count(*)::int count from wa_campaign_messages where campaign_id=$1 and status='failed'")) {
        const count = sentMessages.filter(x => Number(x.values[1]) === Number(values[0]) && /'failed'/.test(x.query)).length;
        return { rows: [{ count }], rowCount: 1 };
      }
      if (q.startsWith('insert into wa_campaign_messages')) {
        sentMessages.push({ values, query: q }); return { rows: [], rowCount: 1 };
      }
      if (q.startsWith("update wa_campaigns set status='paused'")) {
        const row = campaigns.find(x => x.id === Number(values[1]) && x.client_id === values[2]);
        if (row) { row.status = 'paused'; row.status_reason = values[0]; }
        return { rows: [], rowCount: row ? 1 : 0 };
      }
      if (q.startsWith("update wa_campaigns set status='completed'")) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
  };
}

async function setup(t, providerResponse = new Response(JSON.stringify({ base64: 'data:image/png;base64,AAAA', key: { id: 'provider-message-1' }, instance: { state: 'close' } }), { status: 200, headers: { 'content-type': 'application/json' } })) {
  const pool = createPool(), app = express(), previousFetch = globalThis.fetch, nativeFetch = globalThis.fetch.bind(globalThis), providerCalls = [];
  app.use(express.json());
  globalThis.fetch = async (url, options = {}) => {
    providerCalls.push({ url: String(url), method: options.method || 'GET', body: options.body || null });
    return providerResponse.clone();
  };
  const { runClientCampaign } = await registerClientDashboard(app, { pool, admin: (_req, _res, next) => next(), decryptSecret: () => 'test-api-key' });
  const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, options = {}) => nativeFetch(base + path, { ...options, headers: { 'Content-Type': 'application/json', ...(options.token ? { Authorization: 'Bearer ' + options.token } : {}), ...options.headers } });
  const login = async (username, password, clientCode) => {
    const response = await request('/api/client/login', { method: 'POST', body: JSON.stringify({ username, password, clientCode }) });
    return { response, data: await response.json() };
  };
  t.after(async () => { globalThis.fetch = previousFetch; await new Promise(resolve => server.close(resolve)); });
  return { pool, providerCalls, runClientCampaign, request, login };
}

test('Evolution error formatter extracts structured messages without object coercion', () => {
  assert.equal(readableEvolutionError({ response: { data: { message: 'Invalid number' } } }), 'Invalid number');
  assert.equal(readableEvolutionError({ response: { data: { error: 'Instance not connected' } } }), 'Instance not connected');
  assert.notEqual(readableEvolutionError({ message: '[object Object]', response: { data: { details: { code: 400 } } } }), '[object Object]');
  assert.equal(readableEvolutionError({ response: { data: { message: '{"imageMessage":{"mediaKey":{"secret":"x"}}}' } } }), 'Message could not be sent');
  assert.equal(readableEvolutionError({ message: 'E'.repeat(260) }).length, 200);
});

test('client login accepts valid credentials and locks after five invalid attempts', async t => {
  const h = await setup(t);
  const valid = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  assert.equal(valid.response.status, 200);
  for (let i = 0; i < 4; i++) {
    const bad = await h.login('tenantone', 'WrongPassword!', 'TENANT-01');
    assert.equal(bad.response.status, 401);
  }
  const fifth = await h.login('tenantone', 'WrongPassword!', 'TENANT-01');
  assert.equal(fifth.response.status, 429);
  assert.match(fifth.data.error, /Five failed attempts/);
  const blocked = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  assert.equal(blocked.response.status, 429);
});

test('expired sessions are rejected and logout invalidates the token', async t => {
  const h = await setup(t);
  const first = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  assert.equal(first.response.status, 200);
  h.pool.sessions.get(tokenHash(first.data.token)).expiresAt = Date.now() - 1;
  const expired = await h.request('/api/client/me', { token: first.data.token });
  assert.equal(expired.status, 401);
  const second = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  assert.equal(second.response.status, 200);
  const logout = await h.request('/api/client/logout', { method: 'POST', token: second.data.token, body: '{}' });
  assert.equal(logout.status, 200);
  const invalidated = await h.request('/api/client/me', { token: second.data.token });
  assert.equal(invalidated.status, 401);
});

test('contacts and QR instance access are isolated between tenants', async t => {
  const h = await setup(t);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  const b = await h.login('tenanttwo', 'CorrectPass456!', 'TENANT-02');
  const contactsA = await (await h.request('/api/client/contacts', { token: a.data.token })).json();
  const contactsB = await (await h.request('/api/client/contacts', { token: b.data.token })).json();
  assert.deepEqual(contactsA.contacts.map(x => x.id), [101]);
  assert.deepEqual(contactsB.contacts.map(x => x.id), [202]);
  const blockedQr = await h.request('/api/client/instances/11/connect', { token: b.data.token });
  assert.equal(blockedQr.status, 404);
  assert.equal(h.providerCalls.length, 0);
  const allowedQr = await h.request('/api/client/instances/11/connect', { token: a.data.token });
  assert.equal(allowedQr.status, 200);
  assert.equal(h.providerCalls.length, 1);
  assert.match(h.providerCalls[0].url, /tenant1_main/);
  const status = await h.request('/api/client/instances/11/status', { token: a.data.token });
  assert.equal(status.status, 200);
  const reconnect = await h.request('/api/client/instances/11/reconnect', { method: 'POST', token: a.data.token, body: '{}' });
  assert.equal(reconnect.status, 200);
  assert.equal(h.providerCalls.length, 3);
  assert.equal(h.providerCalls[2].method, 'PUT');
});

test('templates and campaigns remain tenant-scoped; campaign worker sends only the owning tenant audience', async t => {
  const h = await setup(t);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  const b = await h.login('tenanttwo', 'CorrectPass456!', 'TENANT-02');
  const saved = await h.request('/api/client/templates', { method: 'POST', token: a.data.token, body: JSON.stringify({ name: 'Welcome', body: 'Hello {{name}}' }) });
  assert.equal(saved.status, 201);
  const savedData = await saved.json();
  const otherTemplates = await (await h.request('/api/client/templates', { token: b.data.token })).json();
  assert.equal(otherTemplates.templates.length, 0);
  const edited = await h.request('/api/client/templates/' + savedData.template.id, { method: 'PATCH', token: a.data.token, body: JSON.stringify({ name: 'Welcome edited', body: 'Hello again' }) });
  assert.equal(edited.status, 200);
  const foreignEdit = await h.request('/api/client/templates/' + savedData.template.id, { method: 'PATCH', token: b.data.token, body: JSON.stringify({ name: 'Hijack', body: 'No' }) });
  assert.equal(foreignEdit.status, 404);
  const foreignDelete = await h.request('/api/client/templates/' + savedData.template.id, { method: 'DELETE', token: b.data.token });
  assert.equal(foreignDelete.status, 404);
  const foreignCampaign = await h.request('/api/client/campaigns', { method: 'POST', token: a.data.token, body: JSON.stringify({ instanceId: 11, message: 'Hello', contactIds: [202] }) });
  assert.equal(foreignCampaign.status, 403);
  const ownCampaign = await h.request('/api/client/campaigns', { method: 'POST', token: a.data.token, body: JSON.stringify({ instanceId: 11, message: 'Hello {{name}}', contactIds: [101] }) });
  assert.equal(ownCampaign.status, 201);
  const ownData = await ownCampaign.json();
  await h.runClientCampaign(ownData.campaign.id);
  assert.equal(h.providerCalls.length, 1);
  assert.match(h.providerCalls[0].url, /message\/sendText\/tenant1_main/);
  const sent = h.pool.sentMessages[0];
  assert.equal(sent.values[0], 1);
  assert.equal(sent.values[2], 101);
  assert.equal(sent.values[3], '923001111111');
});

test('image campaign requires HTTP 2xx and provider key.id before recording SENT', async t => {
  const providerResponse = new Response(JSON.stringify({ key: { id: 'provider-message-1' } }), { status: 201, headers: { 'content-type': 'application/json' } });
  const h = await setup(t, providerResponse);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  const mediaData = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
  const created = await h.request('/api/client/campaigns', {
    method: 'POST', token: a.data.token,
    body: JSON.stringify({ instanceId: 11, message: 'Hello Its Test Messaging Service', mediaData, contactIds: [101] })
  });
  assert.equal(created.status, 201);
  const campaign = await created.json();
  await h.runClientCampaign(campaign.campaign.id);
  assert.equal(h.providerCalls.length, 1);
  assert.ok(h.providerCalls[0].url.includes('/message/sendMedia/tenant1_main'));
  const payload = JSON.parse(h.providerCalls[0].body);
  assert.equal(payload.mimetype, 'image/jpeg');
  assert.equal(payload.mediatype, 'image');
  assert.equal(payload.media, '/9j/4AAQSkZJRg==');
  assert.equal(payload.caption, 'Hello Its Test Messaging Service');
  assert.equal(payload.fileName, 'campaign-image.jpg', 'Evolution infers base64 media MIME type from the filename extension');
  const stored = h.pool.sentMessages[0];
  assert.equal(stored.query.includes('provider_id,failed_reason'), true);
  assert.equal(stored.values[4], 'provider-message-1');
  assert.equal(stored.values.length, 5, 'successful response body must not be persisted');
  assert.match(stored.query, /'sent'/);
});

for (const status of [400, 500]) {
  test('image campaign records Evolution HTTP ' + status + ' as FAILED, never SENT', async t => {
    const providerResponse = new Response(JSON.stringify({ message: status === 400 ? 'Invalid media URL' : 'Evolution internal error' }), { status, headers: { 'content-type': 'application/json' } });
    const h = await setup(t, providerResponse);
    const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
    const created = await h.request('/api/client/campaigns', {
      method: 'POST', token: a.data.token,
      body: JSON.stringify({ instanceId: 11, message: 'Image test caption', mediaData: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', contactIds: [101] })
    });
    assert.equal(created.status, 201);
    const campaign = await created.json();
    await h.runClientCampaign(campaign.campaign.id);
    assert.equal(h.providerCalls.length, 1);
    assert.equal(h.pool.sentMessages.length, 1);
    const stored = h.pool.sentMessages[0];
    assert.match(stored.query, /'failed'/);
    assert.doesNotMatch(stored.query, /'sent'/);
    assert.equal(stored.values[4], status === 400 ? 'Evolution HTTP 400: Invalid media URL' : 'Evolution HTTP 500: Evolution internal error');
    assert.equal(stored.values.length, 5);
  });
}

test('image campaign treats HTTP 201 without key.id as FAILED and never increments successful-send count', async t => {
  const providerResponse = new Response(JSON.stringify({ message: { status: 'PENDING' } }), { status: 201, headers: { 'content-type': 'application/json' } });
  const h = await setup(t, providerResponse);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  const created = await h.request('/api/client/campaigns', {
    method: 'POST', token: a.data.token,
    body: JSON.stringify({ instanceId: 11, message: 'Image test caption', mediaData: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', contactIds: [101] })
  });
  assert.equal(created.status, 201);
  const campaign = await created.json();
  await h.runClientCampaign(campaign.campaign.id);
  assert.equal(h.pool.sentMessages.length, 1);
  const stored = h.pool.sentMessages[0];
  assert.match(stored.query, /'failed'/);
  assert.equal(stored.values[4], 'Evolution returned HTTP success without a provider message ID');
});

test('campaign delay is enforced and campaign limit 50 pauses before the 51st send', async t => {
  const h = await setup(t);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  for (let id = 102; id <= 151; id++) h.pool.contacts.push({ id, client_id: 1, name: 'Contact ' + id, phone: '92300' + String(id).padStart(7, '0'), opted_in: true });
  const ids = Array.from({ length: 51 }, (_, i) => 101 + i);
  const created = await h.request('/api/client/campaigns', { method: 'POST', token: a.data.token, body: JSON.stringify({ instanceId: 11, message: 'Hello {{name}}', contactIds: ids, delaySeconds: 15, campaignLimit: 50, dailyLimit: 500, failureLimit: 5 }) });
  assert.equal(created.status, 201);
  const campaign = await created.json();
  const originalSetTimeout = globalThis.setTimeout, waits = [];
  globalThis.setTimeout = (fn, ms, ...args) => { waits.push(ms); return originalSetTimeout(fn, 0, ...args); };
  try { await h.runClientCampaign(campaign.campaign.id); }
  finally { globalThis.setTimeout = originalSetTimeout; }
  assert.equal(h.providerCalls.length, 50);
  assert.equal(waits.filter(ms => ms === 15000).length, 49);
  assert.equal(h.pool.campaigns[0].status, 'paused');
  assert.equal(h.pool.campaigns[0].status_reason, 'Limit Reached');
});


test('campaign retry creates a separate campaign for failed-only recipients and enforces tenant ownership', async t => {
  const h = await setup(t);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  const b = await h.login('tenanttwo', 'CorrectPass456!', 'TENANT-02');
  h.pool.contacts.push(
    { id: 102, client_id: 1, name: 'Failed Contact', phone: '923001111112', opted_in: true },
    { id: 103, client_id: 1, name: 'Already Sent Contact', phone: '923001111113', opted_in: true }
  );
  const original = { id: 700, client_id: 1, name: 'Original campaign', instance_name: 'tenant1_main', message: 'Hello {{name}}', media_url: null, delay_seconds: 15, campaign_limit: 50, daily_limit: 500, failure_limit: 5, status: 'completed' };
  h.pool.campaigns.push(original);
  h.pool.campaignMessages.push(
    { campaign_id: 700, client_id: 1, contact_id: 101, status: 'failed' },
    { campaign_id: 700, client_id: 1, contact_id: 102, status: 'failed' },
    { campaign_id: 700, client_id: 1, contact_id: 103, status: 'failed' },
    { campaign_id: 700, client_id: 1, contact_id: 103, status: 'sent' },
    { campaign_id: 700, client_id: 2, contact_id: 202, status: 'failed' }
  );
  const foreign = await h.request('/api/client/campaigns/700/retry', { method: 'POST', token: b.data.token, body: '{}' });
  assert.equal(foreign.status, 404);
  assert.equal(h.pool.campaigns.length, 1);
  const response = await h.request('/api/client/campaigns/700/retry', { method: 'POST', token: a.data.token, body: '{}' });
  assert.equal(response.status, 201);
  const data = await response.json();
  assert.equal(data.retriedRecipients, 2);
  const retry = h.pool.campaigns.find(x => x.id === data.retryCampaign.id);
  assert.deepEqual(retry.contact_ids, [101, 102]);
  assert.equal(retry.client_id, 1);
  assert.equal(retry.instance_name, 'tenant1_main');
  assert.equal(retry.message, 'Hello {{name}}');
  assert.equal(retry.campaign_limit, 2);
  assert.equal(h.pool.campaignMessages.length, 5, 'original delivery history must remain unchanged');
  assert.equal(h.providerCalls.length, 0, 'retry creation must not send recipients inline');
});

test('same phone is allowed across clients but duplicate within one client returns 409 without another row', async t => {
  const h = await setup(t);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  const b = await h.login('tenanttwo', 'CorrectPass456!', 'TENANT-02');
  const phone = '923009999999';
  const addA = await h.request('/api/client/contacts', { method: 'POST', token: a.data.token, body: JSON.stringify({ name: 'Shared Number A', phone }) });
  const addB = await h.request('/api/client/contacts', { method: 'POST', token: b.data.token, body: JSON.stringify({ name: 'Shared Number B', phone }) });
  assert.equal(addA.status, 201);
  assert.equal(addB.status, 201);
  const duplicate = await h.request('/api/client/contacts', { method: 'POST', token: a.data.token, body: JSON.stringify({ name: 'Duplicate', phone }) });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error, 'This phone already exists for this client');
  assert.equal(h.pool.contacts.filter(x => x.client_id === 1 && x.phone === phone).length, 1);
  assert.equal(h.pool.contacts.filter(x => x.client_id === 2 && x.phone === phone).length, 1);
});

test('manual contact creation rejects truncated Pakistani numbers and normalizes valid 03 numbers', async t => {
  const h = await setup(t);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  const invalidTenDigits = await h.request('/api/client/contacts', { method: 'POST', token: a.data.token, body: JSON.stringify({ name: 'Bad ten-digit number', phone: '0303627765' }) });
  assert.equal(invalidTenDigits.status, 400);
  assert.equal((await invalidTenDigits.json()).error, 'Invalid phone number, must be 11 digits starting with 03');
  const invalidTruncated = await h.request('/api/client/contacts', { method: 'POST', token: a.data.token, body: JSON.stringify({ name: 'Truncated number', phone: '92323953310' }) });
  assert.equal(invalidTruncated.status, 400);
  assert.equal((await invalidTruncated.json()).error, 'Invalid phone number, must be 11 digits starting with 03');
  assert.equal(h.pool.contacts.some(x => x.client_id === 1 && ['0303627765','92323953310'].includes(x.phone)), false);
  const valid = await h.request('/api/client/contacts', { method: 'POST', token: a.data.token, body: JSON.stringify({ name: 'Valid Pakistan number', phone: '03036277656' }) });
  assert.equal(valid.status, 201);
  assert.equal(h.pool.contacts.find(x => x.name === 'Valid Pakistan number').phone, '923036277656');
});

test('campaign history and report return identical audience counters and partial status', async t => {
  const h = await setup(t);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  for (let id = 102; id <= 105; id++) h.pool.contacts.push({ id, client_id: 1, name: 'Recipient '+id, phone: '9230011111'+String(id).padStart(2,'0'), opted_in: true });
  h.pool.campaigns.push({ id: 702, client_id: 1, name: 'Five recipient acceptance', instance_name: 'tenant1_main', contact_ids: [101,102,103,104,105], status: 'queued' });
  h.pool.campaignMessages.push(
    { campaign_id: 702, client_id: 1, contact_id: 101, status: 'delivered' },
    { campaign_id: 702, client_id: 1, contact_id: 102, status: 'delivered' },
    { campaign_id: 702, client_id: 1, contact_id: 103, status: 'delivered' },
    { campaign_id: 702, client_id: 1, contact_id: 104, status: 'read' },
    { campaign_id: 702, client_id: 1, contact_id: 105, status: 'failed', details: { error: 'Provider rejected recipient' } }
  );
  const history = await (await h.request('/api/client/campaigns', { token: a.data.token })).json();
  const row = history.campaigns.find(x => x.id === 702);
  assert.deepEqual(
    { total: row.total, sent: row.sent, delivered: row.delivered, failed: row.failed, pending: row.pending, status: row.status },
    { total: 5, sent: 4, delivered: 4, failed: 1, pending: 0, status: 'partial' }
  );
  const reportResponse = await h.request('/api/client/campaigns/702/report', { token: a.data.token });
  assert.equal(reportResponse.status, 200);
  const report = await reportResponse.json();
  assert.deepEqual(
    { total: report.summary.total, sent: report.summary.sent, delivered: report.summary.delivered, failed: report.summary.failed, pending: report.summary.pending, status: report.campaign.status },
    { total: 5, sent: 4, delivered: 4, failed: 1, pending: 0, status: 'partial' }
  );
});

test('campaign report modal API returns delivery summary and tenant-scoped per-contact failure reasons', async t => {
  const h = await setup(t);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  const b = await h.login('tenanttwo', 'CorrectPass456!', 'TENANT-02');
  h.pool.campaigns.push({ id: 701, client_id: 1, name: 'Report fixture', instance_name: 'tenant1_main', contact_ids: [101,102,103,104,105], status: 'queued' });
  for (let id = 102; id <= 105; id++) h.pool.contacts.push({ id, client_id: 1, name: 'Tenant One Contact '+id, phone: '9230011111'+String(id).padStart(2,'0'), opted_in: true });
  h.pool.campaignMessages.push(
    { campaign_id: 701, client_id: 1, contact_id: 101, status: 'sent', failed_reason: 'stale raw JSON must be hidden', details: { imageMessage: { mimetype: 'false', mediaKey: { secret: true } } } },
    { campaign_id: 701, client_id: 1, contact_id: 102, status: 'delivered' },
    { campaign_id: 701, client_id: 1, contact_id: 103, status: 'read' },
    { campaign_id: 701, client_id: 1, contact_id: 104, status: 'failed', details: { error: 'Provider rejected recipient' } },
    { campaign_id: 701, client_id: 1, contact_id: 105, status: 'pending' },
    { campaign_id: 701, client_id: 2, contact_id: 202, status: 'failed', details: { error: 'foreign tenant' } }
  );
  const response = await h.request('/api/client/campaigns/701/report', { token: a.data.token });
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.deepEqual(report.summary, { total: 5, sent: 3, delivered: 2, read: 1, failed: 1, pending: 1 });
  assert.match(h.pool.reportSummarySql[0], /count\\(distinct m\\.contact_id\\) filter\\(where m\\.status in \\('delivered','read'\\)\\)::int delivered/);
  assert.equal(report.messages.length, 5);
  assert.equal(report.messages.find(x => x.status === 'failed').failed_reason, 'Provider rejected recipient');
  assert.equal(report.messages.find(x => x.status === 'sent').failed_reason, '');
  const foreign = await h.request('/api/client/campaigns/701/report', { token: b.data.token });
  assert.equal(foreign.status, 404);
});

test('campaign history API paginates at 20 and searches within the authenticated tenant', async t => {
  const h = await setup(t);
  const a = await h.login('tenantone', 'CorrectPass123!', 'TENANT-01');
  const b = await h.login('tenanttwo', 'CorrectPass456!', 'TENANT-02');
  for (let id = 1; id <= 23; id++) h.pool.campaigns.push({ id, client_id: 1, name: id === 22 ? 'Special lookup' : 'Campaign ' + id, instance_name: 'tenant1_main', status: 'completed' });
  h.pool.campaigns.push({ id: 99, client_id: 2, name: 'Special lookup foreign', instance_name: 'tenant2_main', status: 'completed' });
  const first = await (await h.request('/api/client/campaigns', { token: a.data.token })).json();
  assert.equal(first.campaigns.length, 20);
  assert.equal(first.total, 23);
  assert.equal(first.pages, 2);
  const search = await (await h.request('/api/client/campaigns?page=1&search=Special', { token: a.data.token })).json();
  assert.equal(search.total, 1);
  assert.equal(search.campaigns[0].name, 'Special lookup');
  const foreign = await (await h.request('/api/client/campaigns', { token: b.data.token })).json();
  assert.equal(foreign.total, 1);
  assert.equal(foreign.campaigns[0].name, 'Special lookup foreign');
});
