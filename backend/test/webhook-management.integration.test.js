import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const client = await readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');
const admin = await readFile(new URL('../src/admin-dashboard.js', import.meta.url), 'utf8');
const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');
const webhook = await readFile(new URL('../src/evolution-webhook.js', import.meta.url), 'utf8');

test('webhook CRUD routes are behind client auth and tenant ownership is enforced in every query', () => {
  assert.ok(client.includes("const cr=express.Router();cr.use('/api/client',clientAuth)"));
  for (const route of [
    "cr.get('/api/client/webhooks'",
    "cr.post('/api/client/webhooks'",
    "cr.patch('/api/client/webhooks/:id'",
    "cr.delete('/api/client/webhooks/:id'",
    "cr.get('/api/client/webhooks/:id/deliveries'",
    "cr.post('/api/client/webhooks/:id/test'"
  ]) assert.ok(client.includes(route), 'missing '+route);
  assert.ok(client.includes('from wa_client_webhooks w where w.client_id=$1'));
  assert.ok(client.includes('where id=$6 and client_id=$7 returning id,url,events,enabled'));
  assert.ok(client.includes('delete from wa_client_webhooks where id=$1 and client_id=$2 returning id'));
  assert.ok(client.includes('where id=$1 and client_id=$2 and enabled=true'));
  assert.ok(client.includes('where webhook_id=$1 and client_id=$2 order by created_at desc limit 50'));
});

test('webhook URL validation, secret encryption and HMAC signing are implemented', () => {
  assert.ok(client.includes("u.protocol==='https:'"));
  assert.ok(client.includes('secret_encrypted text'));
  assert.ok(client.includes('alter table wa_client_webhooks add column if not exists secret_encrypted text'));
  assert.ok(client.includes('create table if not exists wa_client_instance_webhooks'));
  assert.ok(client.includes("select client_id from wa_client_instances where instance_name=$1 and client_id=$2"));
  assert.ok(client.includes('async function ensureClientEvolutionWebhook(name,clientId)'));
  assert.ok(client.includes("app.locals.syncEvolutionWebhook(name)"));
  assert.ok(client.includes("saveClientEvolutionWebhookState(name,clientId,true,['MESSAGES_UPSERT','MESSAGES_UPDATE','CONNECTION_UPDATE','SEND_MESSAGE'],null)"));
  assert.ok(client.includes('webhook_configured boolean not null default false'));
  assert.ok(client.includes('webhook_events text[] not null default'));
  assert.ok(client.includes('last_delivery_at timestamptz'));
  assert.ok(client.includes("saveClientEvolutionWebhookState(name,clientId,true,['MESSAGES_UPSERT','MESSAGES_UPDATE','CONNECTION_UPDATE','SEND_MESSAGE'],null)"));
  assert.ok(client.includes('lastDelivery:delivery.rows[0]?.last_delivery_at||null'));
  assert.ok(admin.includes('last_delivery_at=now(),updated_at=now()'));
  assert.ok(client.includes('safeProviderResponse'));
  assert.ok(client.includes("url.replace(/([?&]token=)[^&]+/,'$1****')"));
  assert.ok(client.includes("createHmac('sha256',secret)"));
  assert.ok(client.includes("'X-Webhook-Signature'"));
  assert.ok(client.includes('response_status integer'));
  assert.ok(client.includes("response_body text not null default ''"));
  assert.ok(client.includes('responseBody=(await upstream.text()).slice(0,1000)'));
});

test('Evolution callbacks use the shared self-healing registration service and resolve client ownership before fanout', () => {
  assert.ok(webhook.includes('webhook: {'));
  assert.ok(webhook.includes('url: callbackUrl'));
  assert.ok(webhook.includes('webhook_by_events: false'));
  assert.ok(webhook.includes("'/webhook/set/'"));
  assert.ok(webhook.includes("'/webhook/find/'"));
  assert.ok(webhook.includes("new URL('/api/evolution/webhook', origin)"));
  for (const event of ['MESSAGES_UPSERT','MESSAGES_UPDATE','CONNECTION_UPDATE','SEND_MESSAGE']) assert.ok(webhook.includes("'"+event+"'"));
  assert.ok(admin.includes("publicBaseUrl=process.env.PUBLIC_BASE_URL||process.env.RAILWAY_PUBLIC_DOMAIN"));
  assert.ok(client.includes("app.get('/api/webhooks/evolution-status',clientAuth"));
  assert.ok(client.includes("app.post('/api/webhooks/retry-evolution',clientAuth"));
  assert.ok(client.includes("app.use('/api/webhooks'"));
  assert.ok(client.includes("req.url=req.originalUrl.replace(/^\\/api\\/webhooks(?=\\/|$)/,'/api/client/webhooks')"));
  assert.ok(client.includes("req.body?.active!==undefined?req.body.active!==false:req.body?.enabled!==false"));
  assert.ok(admin.includes("app.post('/api/evolution/webhook',evolutionWebhookAuth,evolutionWebhookHandler)"));
  assert.ok(admin.includes("router.post('/api/admin/evolution/sync-webhook'"));
  assert.ok(!client.includes('auto-whatsapp-backend-production.up.railway.app'));
  assert.ok(admin.includes('where instance_name=$1'));
  assert.ok(admin.includes('where client_id=$1 and enabled=true and $2=any(events)'));
  assert.ok(admin.includes("MESSAGES_UPSERT:'messages.upsert'"));
  assert.ok(admin.includes("CONNECTION_UPDATE:'connection.update'"));
  assert.ok(server.includes('registerClientDashboard(app,{pool,admin,decryptSecret,encryptSecret})'));
  assert.ok(client.includes('process.env.EVOLUTION_API_URL||process.env.EVOLUTION_URL||cfg.url'));
  assert.ok(admin.includes('process.env.EVOLUTION_API_URL||process.env.EVOLUTION_URL||cfg.url'));
  assert.ok(client.includes("process.env.EVOLUTION_API_KEY||(cfg.encryptedKey?decryptSecret(cfg.encryptedKey):'')"));
});

test('webhook UI exposes events, active toggle, secret, edit/delete/test and delivery history', () => {
  for (const value of [
    'messages.upsert','messages.update','connection.update','presence.update',
    'id="webhookActive" type="checkbox" checked','id="webhookSecret" type="password"',
    'data-test-hook','data-edit-hook','data-delete-hook','data-logs-hook','Last 50 deliveries'
  ]) assert.ok(client.includes(value), 'missing UI feature '+value);
});

test('webhook UI guards optional DOM nodes and delegates actions after rendering markup', () => {
  assert.ok(client.includes('if(!content)return'));
  assert.ok(client.includes("const getHook=id=>content.querySelector('#'+id)"));
  assert.ok(client.includes("if(el)el.textContent=String(value??'')"));
  assert.ok(client.includes("if(el)el.textContent=String(x??'')"));
  const branch=client.indexOf("if(tab==='webhooks')");
  const markup=client.indexOf('content.innerHTML=',branch);
  const handler=client.indexOf('content.onclick=async event=>',branch);
  assert.ok(branch>=0&&markup>branch&&handler>markup);
  assert.ok(client.includes("b.closest('[data-webhook-area]')"));
});

test('mobile webhook table has labelled card layout rules', () => {
  assert.ok(client.includes('.tablewrap tr:not(:has(th)){display:block'));
  assert.ok(client.includes('.tablewrap td:before{content:attr(data-label)'));
});
