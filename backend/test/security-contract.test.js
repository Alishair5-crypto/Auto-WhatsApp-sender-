import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const [client, admin, server, migration, webhook] = await Promise.all([
  read('../src/client-dashboard.js'),
  read('../src/admin-dashboard.js'),
  read('../src/server.js'),
  read('../migrations/20261212_client_phone_uniqueness.sql'),
  read('../src/evolution-webhook.js')
]);

test('contact phone uniqueness migration is explicit and backup-gated', () => {
  assert.doesNotMatch(client, /drop constraint if exists wa_contacts_phone_key/i, 'startup must not mutate production phone uniqueness');
  assert.match(migration, /ALTER TABLE wa_contacts DROP CONSTRAINT IF EXISTS wa_contacts_phone_key/i);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS wa_contacts_client_phone_uq ON wa_contacts\(client_id, phone\) WHERE client_id IS NOT NULL/i);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS wa_contacts_admin_phone_uq ON wa_contacts\(phone\) WHERE client_id IS NULL/i);
  assert.match(migration, /BEGIN;[\s\S]*COMMIT;/i);
  assert.doesNotMatch(admin.slice(0, 800), /phone text not null unique/i);
});

test('client instance limits default to one, are admin-controlled and enforced under a tenant row lock', () => {
  assert.match(client, /instance_limit integer not null default 1/i);
  assert.match(client, /alter table wa_clients add column if not exists instance_limit integer not null default 1/i);
  assert.match(client, /adminRouter\.patch\('\/api\/admin\/clients\/:id\/instance-limit'/);
  assert.match(client, /Number\.isInteger\(instanceLimit\).*instanceLimit<1.*instanceLimit>100/);
  assert.match(client, /select instance_limit from wa_clients where id=\$1 for update/i);
  assert.match(client, /select count\(\*\)::int as count from wa_client_instances where client_id=\$1/i);
  assert.match(client, /Instance limit poori hai, admin se rabta karein/);
  assert.match(client, /data-save-instance-limit/);
  assert.match(client, /instances\.length>=Number\(j\.instanceLimit\|\|1\)/);
});

test('client login locks after five failures and clears attempts on success', () => {
  assert.match(client, /failed_attempts/);
  assert.match(client, />=5 then now\(\)\+interval '15 minutes'/i);
  assert.match(client, /Five failed attempts\. Account locked for 15 minutes/i);
  assert.match(client, /delete from wa_client_login_attempts where username=\$1 and client_code=\$2/i);
});

test('client sessions enforce expiry and logout invalidates token hash', () => {
  assert.match(client, /s\.token_hash=\$1 and s\.expires_at>now\(\)/i);
  assert.match(client, /now\(\)\+interval \\'12 hours\\'/i);
  assert.match(client, /delete from wa_client_sessions where token_hash=\$1/i);
});

test('client contacts, campaigns, reports, instances and templates are tenant-scoped', () => {
  assert.match(client, /client_id=\$1 and \(\$2='' or name ilike/i);
  assert.match(client, /coalesce\(email,''\) ilike/i);
  assert.match(client, /limit=Math\.max\(1,Math\.min\(500,Number\.parseInt\(req\.query\.limit\|\|'50',10\)\|\|50\)\),offset=\(page-1\)\*limit/i);
  assert.match(client, /limit \$\{limit\} offset \$\{offset\}/i);
  assert.match(client, /where id=\$1 and client_id=\$2/i);
  assert.match(client, /left join wa_campaign_messages m on m\.campaign_id=c\.id and m\.client_id=\$2/i);
  assert.match(client, /where c\.id=\$1 and c\.client_id=\$2/i);
  assert.match(client, /wa_client_templates where client_id=\$1/i);
  assert.match(client, /delete from wa_client_templates where id=\$1 and client_id=\$2/i);
});

test('client campaign worker cannot select another tenant contacts or campaigns', () => {
  assert.match(client, /where id=\$1 and client_id is not null and status in \('queued','scheduled'\)/i);
  assert.match(client, /from wa_contacts where client_id=\$1 and opted_in=true/i);
  assert.match(client, /where id=\$1 and client_id=\$2 and opted_in=true/i);
});

test('admin campaign worker is restricted to admin-owned (NULL tenant) records', () => {
  assert.match(admin, /where id=\$1 and client_id is null and status in \('scheduled','queued'\)/i);
  assert.match(admin, /from wa_contacts c where c\.client_id is null and c\.opted_in=true/i);
  assert.match(admin, /where c\.client_id is null group by c\.id/i);
});

test('webhook STOP and delivery updates are scoped by instance tenant', () => {
  assert.match(admin, /client_id is not distinct from \$2/i);
  assert.match(admin, /provider_id=\$3 and client_id is not distinct from \$4/i);
});

test('client and admin roles remain on separate authentication boundaries', () => {
  assert.match(client, /role:'client'/);
  assert.match(client, /adminRouter\.use\('\/api\/admin',admin\)/);
  assert.match(server, /async function admin\(/);
  assert.match(server, /wa_admin_session/);
  assert.match(server, /httpOnly:true/);
  assert.doesNotMatch(server, /x-admin-key/i);
});

test('QR reconnect/status and template routes exist', () => {
  assert.match(client, /\/api\/client\/instances\/:id\/reconnect/);
  assert.match(client, /\/api\/client\/instances\/:id\/status/);
  assert.match(client, /\/api\/client\/templates/);
});

test('admin disconnect and client failed-only retry routes remain present and tenant-scoped', () => {
  assert.ok(admin.includes("router.post('/api/admin/instances/:id/disconnect'"));
  assert.ok(admin.includes('select client_id from wa_client_instances where instance_name=$1 and client_id is not null'));
  assert.ok(admin.includes("'/instance/logout/'"));
  assert.ok(admin.includes('data-disconnect'));
  assert.ok(admin.includes('Are you sure?'));
  assert.ok(client.includes("cr.post('/api/client/campaigns/:id/retry'"));
  assert.ok(client.includes("m.status='failed'"));
  assert.ok(client.includes("ok.status in ('sent','delivered','read')"));
  assert.ok(client.includes('where c.id=$1 and c.client_id=$2'));
  assert.ok(client.includes('data-retry'));
});
test('developer credit and responsive layouts are present in both dashboards', () => {
  assert.match(admin, /Developed by Muhammad Shahzad \| Need Help\? WhatsApp:/);
  assert.match(client, /Developed by Muhammad Shahzad \| Need Help\? WhatsApp:/);
  assert.ok(admin.includes('href="https://wa.me/923046093592"'));
  assert.ok(client.includes('href="https://wa.me/923046093592"'));
  assert.match(admin, /@media\(max-width:768px\)/);
  assert.match(client, /@media\(max-width:768px\)/);
  assert.match(admin, /@media\(min-width:769px\) and \(max-width:1023px\)/);
  assert.match(client, /@media\(min-width:769px\) and \(max-width:1023px\)/);
});

test('responsive breakpoint matrix covers the required viewport widths', () => {
  const layout = (width) => width <= 768 ? 'mobile' : width <= 1023 ? 'tablet' : 'desktop';
  assert.deepEqual([390, 768, 1024, 1440].map(layout), ['mobile', 'mobile', 'desktop', 'desktop']);
  assert.match(admin, /@media\(max-width:768px\)/);
  assert.match(admin, /@media\(min-width:769px\) and \(max-width:1023px\)/);
  assert.match(client, /@media\(max-width:768px\)/);
  assert.match(client, /@media\(min-width:769px\) and \(max-width:1023px\)/);
  assert.match(admin, /table-tools/);
  assert.match(client, /table-tools/);
});

test('embedded dashboard browser scripts parse and do not expose Evolution credentials', () => {
  const tick = String.fromCharCode(96);
  const adminStartToken = 'const adminScript = ' + tick;
  const adminEndToken = tick + ';\nconst adminHtml';
  const clientStartToken = 'const clientDashboardScript = ' + tick;
  const clientEndToken = tick + ';\n  const clientHtml';
  const adminStart = admin.indexOf(adminStartToken) + adminStartToken.length;
  const adminEnd = admin.indexOf(adminEndToken, adminStart);
  const clientStart = client.indexOf(clientStartToken) + clientStartToken.length;
  const clientEnd = client.indexOf(clientEndToken, clientStart);
  const adminScript = admin.slice(adminStart, adminEnd);
  const clientScript = client.slice(clientStart, clientEnd);
  assert.ok(adminStart >= adminStartToken.length && adminEnd > adminStart);
  assert.ok(clientStart >= clientStartToken.length && clientEnd > clientStart);
  const evaluateTemplate = source => new Function('return ' + tick + source + tick)();
  const servedAdminScript = evaluateTemplate(adminScript);
  const servedClientScript = evaluateTemplate(clientScript);
  assert.doesNotThrow(() => new Function(servedAdminScript));
  assert.doesNotThrow(() => new Function(servedClientScript));
  assert.doesNotMatch(servedAdminScript, /EVOLUTION_API_KEY|encryptedKey/);
  assert.doesNotMatch(servedClientScript, /EVOLUTION_API_KEY|encryptedKey/);
});

test('admin key is not persisted in browser storage or sent as a custom header', () => {
  const tick = String.fromCharCode(96);
  const adminStart = admin.indexOf('const adminScript = ' + tick);
  const adminEnd = admin.indexOf(tick + ';\\nconst adminHtml', adminStart);
  const clientAdminStart = client.indexOf('const adminClientsScript = ' + tick);
  const clientAdminEnd = client.indexOf('const adminClientsPage=', clientAdminStart);
  const adminBrowser = admin.slice(adminStart, adminEnd);
  const clientAdminBrowser = client.slice(clientAdminStart, clientAdminEnd);
  assert.doesNotMatch(adminBrowser, /sessionStorage|localStorage|X-Admin-Key/i);
  assert.doesNotMatch(clientAdminBrowser, /sessionStorage|localStorage|X-Admin-Key/i);
  assert.ok(server.includes("app.get('/api/admin/session'"));
  assert.ok(server.includes("app.post('/api/admin/login'"));
  assert.ok(server.includes('httpOnly:true'));
  assert.ok(server.includes('insert into wa_admin_sessions(token_hash,expires_at)'));
  assert.ok(server.includes('select token_hash from wa_admin_sessions where token_hash=$1 and expires_at>now()'));
});

test('client duplicate phone returns HTTP 409 and uses the tenant unique index conflict target', () => {
  assert.ok(client.includes('This phone already exists for this client'));
  assert.ok(client.includes("return fail(res,409,'This phone already exists for this client')"));
  assert.ok(client.includes('on conflict(client_id,phone) where client_id is not null do nothing returning id'));
  assert.ok(client.includes('on conflict(client_id,phone) where client_id is not null do nothing returning id'));
});

test('dashboard pages use shared light theme, sidebar, QR state alerts and loading affordances', () => {
  assert.ok(client.includes('--bg:#f4f7fb'));
  assert.ok(client.includes('.tabs{position:fixed'));
  assert.ok(admin.includes('--bg:#f4f7fb'));
  assert.ok(admin.includes('.nav{'));
  assert.equal((admin.match(/<style>/g)||[]).length, 1, 'admin page must have one valid style block');
  assert.equal(client.split('<style>').length-1, client.split('</style>').length-1, 'each client and client-admin style block must be balanced');
  for (const source of [client, admin]) {
    assert.ok(source.includes('data-state=\\\"open\\\"') || source.includes("data-state='open'") || source.includes('data-state="open"'));
    assert.ok(source.includes('status[data-state=\\\"close\\\"]') || source.includes('status[data-state="close"]'));
    assert.ok(source.includes('status[data-state=\\\"connecting\\\"]') || source.includes('status[data-state="connecting"]'));
    assert.ok(source.includes('.is-loading:before'));
    assert.ok(source.includes('.field-error'));
  }
});

test('developer credit is exact and WhatsApp number is clickable in dashboard and support views', () => {
  const exact = 'Developed by Muhammad Shahzad | Need Help? WhatsApp:';
  const wa = 'href="https://wa.me/923046093592"';
  const serverLegacy = 'Developed by Muhammad Shahzad | WhatsApp 03046093592 | wa.me/923046093592';
  assert.ok(client.includes(exact));
  assert.ok(admin.includes(exact));
  assert.ok(server.includes(serverLegacy));
  assert.ok(client.includes('<h3>Support</h3>') && client.includes(exact) && client.includes(wa));
  assert.ok(admin.includes('Help & support') && admin.includes(exact) && admin.includes(wa));
});

test('admin instance QR job uses bounded Evolution requests and safe QR display', () => {
  assert.match(admin, /AbortController\(\),timeout=setTimeout\(\(\)=>controller\.abort\(\),timeoutMs\)/);
  assert.match(admin, /async function runAdminInstanceJob\(jobId,name\)/);
  assert.match(admin, /await update\('getting_qr',3\)/);
  assert.match(admin, /await update\('completed',3,\{qr\}\)/);
  assert.match(admin, /async function showQr\(name,initialData=null\)/);
  assert.match(admin, /showQr\(name,job\.qr\)/);
  assert.match(admin, /button\.disabled=false;button\.textContent='＋ Create Instance'/);
});

test('client webhook management is authenticated, tenant-scoped, and bounded to 50 delivery logs', async () => {
  const client = await read('../src/client-dashboard.js');
  assert.match(client, /cr\.get\('\/api\/client\/webhooks'/);
  assert.match(client, /insert into wa_client_webhooks\(client_id,url,events,enabled,secret_encrypted\)/);
  assert.match(client, /where w\.client_id=\$1/);
  assert.match(client, /where id=\$4 and client_id=\$5/);
  assert.match(client, /where webhook_id=\$1 and client_id=\$2 order by created_at desc limit 50/);
  assert.match(client, /where id=\$1 and client_id=\$2 and enabled=true/);
  assert.match(client, /protocol==='https:'/);
  assert.match(client, /data-test-hook/);
  assert.match(client, /Last 50 deliveries/);
  assert.match(client, /Failed/);
});
test('Evolution webhook authentication reads the canonical query token and emits staged 401 diagnostics', () => {
  assert.ok(webhook.includes('function tokenFromRequest(req)'));
  assert.ok(webhook.includes("searchParams.get('token')"));
  assert.ok(webhook.includes("select config_value from app_settings where config_key='evolution_webhook_token'"));
  assert.ok(webhook.includes("expected = String(tokenResult.rows[0]?.config_value?.token || '')"));
  assert.ok(webhook.includes('timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))'));
  assert.ok(webhook.includes("rejectionStage: 'webhook_token_auth'"));
  assert.ok(webhook.includes("rejectionStage: 'before_webhook_token_auth'"));
  assert.ok(webhook.includes('return res.sendStatus(401)'));
  assert.ok(admin.includes('createEvolutionWebhookAuthMiddleware({pool,logger:webhookLogger})'));
});

test('client campaign form contains exactly one schedule input ID', () => {
  const matches = client.match(/id=["']schedule["']/g) || [];
  assert.equal(matches.length, 1, 'schedule ID must be unique');
  assert.match(client, /<label for="schedule">Scheduled date and time<\/label><input id="schedule"/);
});

test('Admin and Client navigation exposes Templates and Webhooks without More', () => {
  assert.doesNotMatch(admin, /<details class="more-menu"/);
  assert.doesNotMatch(client, /<details class="more-menu"/);
  assert.match(admin, /href="\/templates"/);
  assert.match(admin, /href="\/webhooks"/);
  assert.match(client, /data-tab="templates"/);
  assert.match(client, /data-tab="webhooks"/);
  for (const source of [admin, client]) assert.match(source, /@media\(max-width:768px\)/);
  assert.doesNotMatch(admin, /nav a:nth-of-type\(n\+5\)\{display:none/);
  assert.doesNotMatch(client, /data-tab="templates"[^}]*display:none|data-tab="webhooks"[^}]*display:none/);
});

test('Admin and Client support/logout controls are visible in their headers', () => {
  assert.match(admin, /class="header-help"/);
  assert.match(admin, /id="logout"/);
  assert.match(client, /class="header-help"/);
  assert.match(client, /id="logout"/);
  assert.doesNotMatch(admin, /<details class="more-menu"/);
  assert.doesNotMatch(client, /<details class="more-menu"/);
  assert.doesNotMatch(admin, /class="help-fab"|id="helpFab"/);
  assert.match(admin, /<footer class="dev-credit">Developed by Muhammad Shahzad \| Need Help\? WhatsApp:/);
  assert.match(admin, /href="https:\/\/wa\.me\/923046093592"/);
  assert.doesNotMatch(client, /<dialog class="help-dialog" id="helpDialog">|class="help-fab"|data-open-help|data-close-help/);
  assert.match(client, /<footer class="dev-credit">Developed by Muhammad Shahzad \| Need Help\? WhatsApp:/);
  assert.match(client, /href="https:\/\/wa\.me\/923046093592"/);
  assert.doesNotMatch(client, /class="login-help"|Need Help\? Contact Developer/);
});

test('client business identity is tenant-scoped and validates profile images server-side', () => {
  assert.ok(client.includes('alter table wa_clients add column if not exists business_name'));
  assert.ok(client.includes("cr.patch('/api/client/profile'"));
  assert.ok(client.includes("where id=$4"));
  assert.ok(client.includes("Buffer.from(match[2],'base64').length>512*1024"));
  assert.ok(client.includes('id="identityButton"') && client.includes('id="identityDialog"'));
  assert.ok(client.includes('canvas.width=canvas.height=320'));
  assert.ok(client.includes('file.type))throw Error'));
});

test('dashboard layouts define mobile, tablet and desktop responsive breakpoints and safe content padding', () => {
  for (const source of [admin, client]) {
    assert.match(source, /@media\(max-width:768px\)/);
    assert.match(source, /@media\(min-width:769px\) and \(max-width:1023px\)/);
    assert.match(source, /box-sizing:border-box/);
    assert.match(source, /padding-bottom:96px/);
    assert.match(source, /\.dev-credit/);
  }
});


test('PR10 Evolution connection status, sync/repair, delete fallback and QR timeout contracts', () => {
  assert.match(admin, /router\.get\('\/api\/admin\/evolution-status'/);
  assert.match(admin, /evolution:'Online',instances_count:rows\.length,error:null/);
  assert.match(admin, /evolution:'Offline',instances_count:0,error:error\.message/);
  assert.match(admin, /router\.post\('\/api\/admin\/instances\/sync'/);
  assert.match(admin, /Evolution Sync: repaired=/);
  assert.match(admin, /providerDeleted/);
  assert.match(admin, /Instance was not found after creation/);
  assert.match(admin, /Evolution: QR code was not included in the response/);
  assert.match(admin, /Evolution Check: Online/);
  assert.match(admin, /Evolution Check: Offline/);
  assert.match(client, /setTimeout\(\(\)=>controller\.abort\(\),12000\)/);
  assert.match(client, /Evolution: Request timed out after 12 seconds/);
  assert.match(admin, /\(j\.error\|\|'Request failed'\)/);
  assert.match(client, /\(j\.error\|\|'Request failed'\)/);
  assert.match(client, /status:'Unavailable'/);
  assert.match(admin, /id="syncInstances"/);
  assert.match(admin, /id="evolutionHealth"/);
});

test('admin instance creation is persisted and asynchronous with bounded provider steps', () => {
  assert.match(admin, /create table if not exists wa_admin_instances/i);
  assert.match(admin, /create table if not exists wa_admin_instance_jobs/i);
  assert.match(admin, /router\.post\('\/api\/admin\/instances'/);
  assert.match(admin, /res\.status\(202\)\.json\(\{success:true,jobId,instance:name,step:1,status:'saving'\}\)/);
  assert.match(admin, /schedule\(\(\)=>runAdminInstanceJob\(jobId,name\)/);
  assert.match(admin, /router\.get\('\/api\/admin\/instances\/jobs\/:id'/);
  assert.match(webhook, /12000/);
  assert.match(admin, /'POST',\{instanceName:name,qrcode:true,integration:'WHATSAPP-BAILEYS'\},10000/);
  assert.match(admin, /Failed to create: Evolution timeout\. Try again\./);
  assert.match(admin, /router\.delete\('\/api\/admin\/instances\/drafts\/:name'/);
});
test('admin create UX reports progress, isolates list loading, retries and always restores button state', () => {
  assert.match(admin, /Creating\.\.\./);
  assert.match(admin, /Step '\+step\+'\/3/);
  assert.match(admin, /async function loadInstances\(sequence\)/);
  assert.match(admin, /if\(sequence!==undefined&&sequence!==adminRenderSequence\)return instances/);
  assert.match(admin, /loadInstances\(sequence\)\.then\(list=>\{if\(\$\('instancesList'\)\)/);
  assert.match(admin, /retryInstance/);
  assert.match(admin, /deleteDraft/);
  assert.match(admin, /button\.disabled=false;button\.textContent='＋ Create Instance'/);
  assert.match(admin, /instanceQrModal/);
  assert.match(admin, /qrClose/);
});

test('contact importer duplicate upsert only adds consent and keeps tenant conflict scope',()=>{
  assert.match(client,/on conflict\(client_id,phone\) where client_id is not null do update set opted_in=\(wa_contacts\.opted_in or excluded\.opted_in\) returning \(xmax=0\) as was_inserted/i);
});

test('manual contact add defaults opt-in only when consent field is omitted and respects explicit false',()=>{
  assert.match(client,/x\.opted_in===undefined\|\|x\.opted_in===true/);
});
