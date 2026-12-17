import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const client = await readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');
const admin = await readFile(new URL('../src/admin-dashboard.js', import.meta.url), 'utf8');
const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');

test('webhook CRUD and delivery routes are tenant-scoped behind client router auth', () => {
  assert.match(client, /const cr=express\\.Router\\(\\);cr\\.use\\('\\/api\\/client',clientAuth\\)/);
  for (const route of [
    "cr.get('/api/client/webhooks'",
    "cr.post('/api/client/webhooks'",
    "cr.patch('/api/client/webhooks/:id'",
    "cr.delete('/api/client/webhooks/:id'",
    "cr.get('/api/client/webhooks/:id/deliveries'",
    "cr.post('/api/client/webhooks/:id/test'"
  ]) assert.ok(client.includes(route), 'missing '+route);
  assert.match(client, /where id=\\$6 and client_id=\\$7 returning id,url,events,enabled/);
  assert.match(client, /delete from wa_client_webhooks where id=\\$1 and client_id=\\$2 returning id/);
  assert.match(client, /where id=\\$1 and client_id=\\$2 and enabled=true/);
  assert.match(client, /from wa_client_webhooks w where w\\.client_id=\\$1/);
  assert.match(client, /where webhook_id=\\$1 and client_id=\\$2 order by created_at desc limit 50/);
});

test('webhook destinations require HTTPS and optional secrets are encrypted and signed', () => {
  assert.match(client, /u\\.protocol==='https:'/);
  assert.match(client, /secret_encrypted text/);
  assert.match(client, /alter table wa_client_webhooks add column if not exists secret_encrypted text/);
  assert.match(client, /createHmac\\('sha256',secret\\)/);
  assert.match(client, /X-Webhook-Signature/);
  assert.match(client, /response_status integer/);
  assert.match(client, /response_body text not null default ''/);
  assert.match(client, /responseBody=\\(await upstream\\.text\\(\\)\\)\\.slice\\(0,1000\\)/);
  assert.match(client, /async function deliverTenantEvent\\(clientId,event,data\\)/);
  assert.match(client, /deliverTenantEvent\\(c\\.client_id,'message\\.sent'/);
  assert.match(client, /deliverTenantEvent\\(c\\.client_id,'message\\.failed'/);
  assert.match(client, /deliverTenantEvent\\(c\\.client_id,'campaign\\.completed'/);
});

test('Evolution callbacks are registered with the nested provider contract and tenant-scoped event fanout', () => {
  assert.match(client, /webhook:\\{enabled:true,url:callbackUrl,events,webhook_by_events:false,webhook_base64:false\\}/);
  assert.match(client, /PUBLIC_BASE_URL\\|\\|process\\.env\\.RAILWAY_PUBLIC_DOMAIN/);
  assert.doesNotMatch(client, /auto-whatsapp-backend-production\\.up\\.railway\\.app/);
  assert.match(admin, /webhook:\\{enabled:true,url:hook,events,webhook_by_events:false,webhook_base64:false\\}/);
  assert.match(admin, /where client_id=\\$1 and enabled=true and \\$2=any\\(events\\)/);
  assert.match(admin, /MESSAGES_UPSERT:'messages\\.upsert'/);
  assert.match(admin, /CONNECTION_UPDATE:'connection\\.update'/);
  assert.match(server, /registerClientDashboard\\(app,\\{pool,admin,decryptSecret,encryptSecret\\}\\)/);
});

test('webhook UI exposes the supported events, active toggle, secret, edit/delete/test and delivery history', () => {
  assert.match(client, /messages\\.upsert/);
  assert.match(client, /messages\\.update/);
  assert.match(client, /connection\\.update/);
  assert.match(client, /presence\\.update/);
  assert.match(client, /id="webhookActive" type="checkbox" checked/);
  assert.match(client, /id="webhookSecret" type="password"/);
  assert.match(client, /data-test-hook/);
  assert.match(client, /data-edit-hook/);
  assert.match(client, /data-delete-hook/);
  assert.match(client, /data-logs-hook/);
  assert.match(client, /Last 50 deliveries/);
});

test('webhook endpoints do not use stale cached status and have mobile card table rules', () => {
  assert.match(client, /cr\\.use\\('\/api\/client\/webhooks',\\(req,res,next\\)=>\\{res\\.set\\('Cache-Control','no-store'\\)/);
  assert.match(client, /\\.tablewrap tr:not\\(:has\\(th\\)\\)\\{display:block/);
  assert.match(client, /\\.tablewrap td:before,\\.scroll td:before\\{content:attr\\(data-label\\)/);
});
