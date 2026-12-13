import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const client = await readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');

test('webhook CRUD and delivery routes are tenant-scoped behind client router auth', () => {
  assert.match(client, /const cr=express\.Router\(\);cr\.use\('\/api\/client',clientAuth\)/);
  for (const route of [
    "cr.get('/api/client/webhooks'",
    "cr.post('/api/client/webhooks'",
    "cr.patch('/api/client/webhooks/:id'",
    "cr.get('/api/client/webhooks/:id/deliveries'",
    "cr.post('/api/client/webhooks/:id/test'"
  ]) assert.ok(client.includes(route), 'missing '+route);
  assert.match(client, /where id=\$4 and client_id=\$5 returning id,url,events,enabled/);
  assert.match(client, /where id=\$1 and client_id=\$2 and enabled=true/);
  assert.match(client, /order by created_at desc limit 50/);
});

test('webhook destination validation requires HTTPS and delivery logs retain response details', () => {
  assert.match(client, /u\.protocol==='https:'/);
  assert.match(client, /response_status integer/);
  assert.match(client, /response_body text not null default ''/);
  assert.match(client, /responseBody=\(await upstream\.text\(\)\)\.slice\(0,1000\)/);
  assert.match(client, /status=upstream\.ok\?'success':'failed'/);
  assert.match(client, /async function deliverTenantEvent\(clientId,event,data\)/);
  assert.match(client, /deliverTenantEvent\(c\.client_id,'message\.sent'/);
  assert.match(client, /deliverTenantEvent\(c\.client_id,'message\.failed'/);
  assert.match(client, /deliverTenantEvent\(c\.client_id,'campaign\.completed'/);
});

test('webhook UI exposes event selection, test action, delivery history and failure state', () => {
  assert.match(client, /data-test-hook/);
  assert.match(client, /data-logs-hook/);
  assert.match(client, /data-edit-hook/);
  assert.match(client, /Last 50 deliveries/);
  assert.match(client, /<strong style="color:#b91c1c">Failed<\/strong>/);
});
