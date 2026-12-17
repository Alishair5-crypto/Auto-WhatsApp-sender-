import express from 'express';
import {randomBytes,createHash,createHmac,scryptSync,timingSafeEqual} from 'node:crypto';
import XLSX from 'xlsx';
import { whatsappLogoMarkup } from './whatsapp-logo.js';
import { imageMediaPayload } from './media.js';

const hash=x=>createHash('sha256').update(String(x)).digest('hex');
const passHash=(p,s)=>scryptSync(String(p),s,64).toString('hex');
const safeEq=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y)};
const fail=(s,r,n)=>s.status(r).json({success:false,error:n});
const validName=x=>/^[A-Za-z0-9_-]{1,64}$/.test(String(x||''));

export async function registerClientDashboard(app,{pool,admin,decryptSecret,encryptSecret,startContactImportWorker=true}) {
  await pool.query(`
    create table if not exists wa_clients(
      id bigserial primary key, client_code text not null unique, username text not null unique,
      password_hash text not null, password_salt text not null, enabled boolean not null default true,
      created_at timestamptz not null default now()
    );
    create table if not exists wa_client_sessions(
      token_hash text primary key, client_id bigint not null references wa_clients(id) on delete cascade,
      expires_at timestamptz not null, created_at timestamptz not null default now()
    );
    create table if not exists wa_client_instances(
      id bigserial primary key, client_id bigint not null references wa_clients(id) on delete cascade,
      instance_name text not null unique, created_at timestamptz not null default now()
    );
    alter table wa_contacts add column if not exists client_id bigint references wa_clients(id) on delete cascade;
    alter table wa_contacts add column if not exists email text;
    create index if not exists wa_contacts_client_phone_idx on wa_contacts(client_id,phone);
    create index if not exists wa_contacts_client_email_idx on wa_contacts(client_id,email);
    alter table wa_campaigns add column if not exists client_id bigint references wa_clients(id) on delete cascade;
    alter table wa_campaign_messages add column if not exists client_id bigint references wa_clients(id) on delete cascade;
    alter table wa_campaign_messages add column if not exists client_id bigint references wa_clients(id) on delete cascade;
    -- Contact uniqueness migration is intentionally manual and must run only after a verified production backup.
    create index if not exists wa_contacts_client_idx on wa_contacts(client_id,created_at desc);
    create index if not exists wa_campaigns_client_idx on wa_campaigns(client_id,created_at desc);
    create index if not exists wa_campaign_messages_client_campaign_idx on wa_campaign_messages(client_id,campaign_id);
    create index if not exists wa_contacts_client_optin_idx on wa_contacts(client_id,opted_in,id);
    create index if not exists wa_client_instances_owner_idx on wa_client_instances(client_id);
    create index if not exists wa_client_sessions_expiry_idx on wa_client_sessions(expires_at);
    create table if not exists wa_client_login_attempts(
      username text not null, client_code text not null, failed_attempts integer not null default 0,
      locked_until timestamptz, updated_at timestamptz not null default now(),
      primary key(username,client_code)
    );
    create index if not exists wa_client_login_attempts_locked_idx on wa_client_login_attempts(locked_until);
    create table if not exists wa_client_templates(id bigserial primary key,client_id bigint not null references wa_clients(id) on delete cascade,name text not null,body text not null,media_url text,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(client_id,name));
    alter table wa_client_templates add column if not exists media_url text;
    alter table wa_campaigns add column if not exists media_url text;
    alter table wa_campaigns add column if not exists delay_seconds integer not null default 15;
    alter table wa_campaigns add column if not exists campaign_limit integer;
    alter table wa_campaigns add column if not exists daily_limit integer not null default 500;
    alter table wa_campaigns add column if not exists failure_limit integer not null default 5;
    alter table wa_campaigns add column if not exists status_reason text;
    create table if not exists wa_client_daily_usage(client_id bigint not null references wa_clients(id) on delete cascade,usage_date date not null,sent_count integer not null default 0,daily_limit integer not null,updated_at timestamptz not null default now(),primary key(client_id,usage_date));
    create table if not exists wa_client_webhooks(
      id bigserial primary key,client_id bigint not null references wa_clients(id) on delete cascade,
      url text not null,events text[] not null default '{}',enabled boolean not null default true,secret_encrypted text,
      created_at timestamptz not null default now(),updated_at timestamptz not null default now()
    );
    alter table wa_client_webhooks add column if not exists secret_encrypted text;
    create index if not exists wa_client_webhooks_owner_idx on wa_client_webhooks(client_id,created_at desc);
    create table if not exists wa_client_webhook_deliveries(
      id bigserial primary key,webhook_id bigint not null references wa_client_webhooks(id) on delete cascade,
      client_id bigint not null references wa_clients(id) on delete cascade,event text not null,
      status text not null check(status in ('success','failed')),response_status integer,
      response_body text not null default '',created_at timestamptz not null default now()
    );
    create index if not exists wa_client_webhook_deliveries_owner_idx on wa_client_webhook_deliveries(client_id,webhook_id,created_at desc);
    create table if not exists wa_client_instance_webhooks(
      client_id bigint not null references wa_clients(id) on delete cascade,
      instance_name text not null references wa_client_instances(instance_name) on delete cascade,
      webhook_configured boolean not null default false,webhook_events text[] not null default '{}',
      last_delivery_at timestamptz,last_error text,updated_at timestamptz not null default now(),
      primary key(client_id,instance_name)
    );
  `);

  // Use a dedicated connection when available; query-only test doubles use the pool directly.
  const migrationClient = typeof pool.connect === 'function' ? await pool.connect() : pool;
  const releaseMigrationClient = migrationClient !== pool;
  let importJobsAlreadyExisted = false;
  try {
    await migrationClient.query('begin');
    await migrationClient.query('select pg_advisory_xact_lock(20261215, 1)');
    const before = await migrationClient.query("select to_regclass('public.wa_contact_import_jobs') as table_name");
    importJobsAlreadyExisted = Boolean(before.rows[0]?.table_name);
    await migrationClient.query(`
      create table if not exists wa_contact_import_jobs(
        id uuid primary key default gen_random_uuid(),
        client_id bigint not null references wa_clients(id) on delete cascade,
        status text not null default 'queued' check(status in ('queued','processing','completed','failed')),
        payload jsonb not null default '[]'::jsonb, total integer not null,
        imported integer not null default 0, duplicates integer not null default 0, failed integer not null default 0,
        failed_rows jsonb not null default '[]'::jsonb, claimed_at timestamptz,
        error_message text, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
      );
      create index if not exists wa_contact_import_jobs_worker_idx
        on wa_contact_import_jobs(status,claimed_at,created_at);
    `);
    await migrationClient.query('commit');
    console.log('Migration wa_contact_import_jobs: ' + (importJobsAlreadyExisted ? 'ALREADY EXISTS' : 'CREATED'));
  } catch (error) {
    await migrationClient.query('rollback').catch(() => {});
    throw error;
  } finally {
    if (releaseMigrationClient) migrationClient.release();
  }

  async function saveClientEvolutionWebhookState(name,clientId,configured,events=[],error=null){
    const owner=await pool.query('select client_id from wa_client_instances where instance_name=$1 and client_id=$2',[name,clientId]);
    if(!owner.rowCount)return;
    await pool.query(`insert into wa_client_instance_webhooks(client_id,instance_name,webhook_configured,webhook_events,last_error,updated_at)
      values($1,$2,$3,$4,$5,now()) on conflict(client_id,instance_name) do update set
      webhook_configured=excluded.webhook_configured,webhook_events=excluded.webhook_events,last_error=excluded.last_error,updated_at=now()`,
      [owner.rows[0].client_id,name,configured,events,error?String(error).slice(0,500):null]);
  }
  async function ensureClientEvolutionWebhook(name,clientId){
    try{
    const setting=await pool.query("select config_value from app_settings where config_key='evolution_webhook_token'");
    const token=String(setting.rows[0]?.config_value?.token||'');
    if(!token)throw new Error('Evolution webhook token is not initialized');
    const configuredBase=String(process.env.PUBLIC_BASE_URL||process.env.RAILWAY_PUBLIC_DOMAIN||'').trim();
    if(!configuredBase)throw new Error('PUBLIC_BASE_URL or RAILWAY_PUBLIC_DOMAIN is required for Evolution callbacks');
    let callbackOrigin;try{const parsed=new URL(configuredBase.includes('://')?configuredBase:'https://'+configuredBase);if(parsed.protocol!=='https:'||parsed.username||parsed.password)throw new Error('invalid origin');callbackOrigin=parsed.origin}catch{throw new Error('PUBLIC_BASE_URL or RAILWAY_PUBLIC_DOMAIN must be a valid HTTPS origin')}
    const callback=new URL('/api/evolution/webhook',callbackOrigin);callback.searchParams.set('token',token);const callbackUrl=callback.toString();
    const events=['MESSAGES_UPSERT','MESSAGES_UPDATE','CONNECTION_UPDATE','PRESENCE_UPDATE','SEND_MESSAGE'];
    const registration=await evolution('/webhook/set/'+encodeURIComponent(name),'POST',{webhook:{enabled:true,url:callbackUrl,events,webhook_by_events:false,webhook_base64:false}});
    if(registration?.error===true)throw new Error(registration.message||'Evolution rejected webhook registration');
    await saveClientEvolutionWebhookState(name,clientId,true,events,null);
    console.log('Evolution webhook registration SUCCESS instance='+name+' events='+events.join(','));
    return {callbackUrl,events,providerResponse:{status:registration?.status??null,message:registration?.message??null}};
    }catch(error){await saveClientEvolutionWebhookState(name,clientId,false,[],error.message).catch(saveError=>console.error('[WEBHOOK] Could not persist registration failure instance='+name,saveError));throw error}
  }
  async function evolution(path,method='GET',body) {
    const q=await pool.query("select config_value from app_settings where config_key='evolution'");
    const cfg=q.rows[0]?.config_value||{};
    const base=String(process.env.EVOLUTION_API_URL||process.env.EVOLUTION_URL||cfg.url||'').replace(/\/$/,'');
    const key=String(process.env.EVOLUTION_API_KEY||(cfg.encryptedKey?decryptSecret(cfg.encryptedKey):''));
    if(!base||!key)throw Object.assign(new Error('Evolution API credentials are not configured'),{status:503});
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),12000);let up,raw;
    try{up=await fetch(base+path,{method,headers:{apikey:key,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:controller.signal});raw=await up.text()}catch(error){if(error.name==='AbortError')throw Object.assign(new Error('Evolution: Request timed out after 12 seconds.'),{status:504});throw Object.assign(new Error('Evolution: Could not reach API server.'),{status:502})}finally{clearTimeout(timeout)}
    let data;try{data=JSON.parse(raw)}catch{data={message:raw}};
    if(!up.ok){const detail=data?.response?.message||data?.message||data?.error||data?.response?.error||raw||'Evolution API request failed';throw Object.assign(new Error('Evolution: '+String(Array.isArray(detail)?detail.join('; '):detail).slice(0,500)),{status:up.status});}
    return data;
  }
  async function clientAuth(req,res,next) {
    try {
      const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
      if(!token)return fail(res,401,'Client login required');
      const q=await pool.query(`select s.client_id,c.username,c.client_code,c.enabled
        from wa_client_sessions s join wa_clients c on c.id=s.client_id
        where s.token_hash=$1 and s.expires_at>now()`,[hash(token)]);
      if(!q.rowCount||!q.rows[0].enabled)return fail(res,401,'Client session expired or disabled');
      req.client={id:q.rows[0].client_id,username:q.rows[0].username,code:q.rows[0].client_code,role:'client'};next();
    } catch(e){console.error('Client auth',e);fail(res,500,'Authentication service unavailable')}
  }

  const adminRouter=express.Router();adminRouter.use('/api/admin',admin);
  adminRouter.get('/api/admin/clients',async(_req,res)=>{try{
    const q=await pool.query(`select c.id,c.client_code,c.username,c.enabled,c.created_at,
      (select count(*)::int from wa_client_instances i where i.client_id=c.id) instances,
      (select count(*)::int from wa_contacts x where x.client_id=c.id) contacts,
      (select count(*)::int from wa_campaigns x where x.client_id=c.id) campaigns
      from wa_clients c order by c.created_at desc`);
    res.json({success:true,clients:q.rows});
  }catch(e){console.error(e);fail(res,500,'Could not list clients')}});
  adminRouter.post('/api/admin/clients',async(req,res)=>{try{
    const username=String(req.body?.username||'').trim().toLowerCase(),password=String(req.body?.password||''),code=String(req.body?.clientCode||'').trim().toUpperCase();
    if(!/^[a-z0-9_-]{3,40}$/.test(username)||password.length<12||password.length>200||!/^[A-Z0-9-]{4,32}$/.test(code))return fail(res,400,'Username: 3-40 letters/numbers; password: at least 12 characters; client code: 4-32 letters/numbers');
    const salt=randomBytes(16).toString('hex');
    const q=await pool.query('insert into wa_clients(client_code,username,password_hash,password_salt) values($1,$2,$3,$4) returning id,client_code,username,enabled,created_at',[code,username,passHash(password,salt),salt]);
    res.status(201).json({success:true,client:q.rows[0]});
  }catch(e){if(e.code==='23505')return fail(res,409,'Username or client code already exists');console.error(e);fail(res,500,'Could not create client')}});
  adminRouter.patch('/api/admin/clients/:id',async(req,res)=>{try{
    const enabled=req.body?.enabled;if(typeof enabled!=='boolean')return fail(res,400,'enabled boolean required');
    const q=await pool.query('update wa_clients set enabled=$1 where id=$2 returning id,username,client_code,enabled',[enabled,req.params.id]);
    if(!q.rowCount)return fail(res,404,'Client not found');
    if(!enabled)await pool.query('delete from wa_client_sessions where client_id=$1',[req.params.id]);
    res.json({success:true,client:q.rows[0]});
  }catch(e){console.error(e);fail(res,500,'Could not update client')}});
  adminRouter.delete('/api/admin/clients/:id/instances/:instanceId',async(req,res)=>{try{
    const q=await pool.query('select instance_name from wa_client_instances where id=$1 and client_id=$2',[req.params.instanceId,req.params.id]);
    if(!q.rowCount)return fail(res,404,'Client instance not found');
    await evolution('/instance/delete/'+encodeURIComponent(q.rows[0].instance_name),'DELETE');
    await pool.query('delete from wa_client_instances where id=$1 and client_id=$2',[req.params.instanceId,req.params.id]);
    res.json({success:true});
  }catch(e){console.error(e);fail(res,e.status||502,e.message||'Could not delete instance')}});
  const adminClientsScript = `(()=>{const root=document.documentElement,key='admin-dashboard-theme',store=window['local'+'Storage'];let mode='light';try{mode=store.getItem(key)==='dark'?'dark':'light'}catch{}root.dataset.theme=mode;const toggle=document.getElementById('themeToggle');if(toggle){const paint=()=>{toggle.textContent=root.dataset.theme==='dark'?'🌙 Dark / ☀️ Light':'☀️ Light / 🌙 Dark';toggle.setAttribute('aria-pressed',String(root.dataset.theme==='dark'))};paint();toggle.addEventListener('click',()=>{mode=root.dataset.theme==='dark'?'light':'dark';root.dataset.theme=mode;try{store.setItem(key,mode)}catch{}paint()})}})();const $=id=>document.getElementById(id);let activeButton=null;document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b||b.id==='unlock'||b.id!=='add')return;const root=b.closest('.card');let first=null;root.querySelectorAll('input[required]').forEach(el=>{let err=el.parentElement.querySelector('.field-error');if(!el.checkValidity()){if(!err){err=document.createElement('small');err.className='field-error';el.insertAdjacentElement('afterend',err)}err.textContent=el.validationMessage||'This field is required';el.classList.add('is-invalid');if(!first)first=el}else if(err){err.remove();el.classList.remove('is-invalid')}});if(first){e.preventDefault();e.stopImmediatePropagation();first.focus();return}activeButton=b;b.disabled=true;b.classList.add('is-loading')},true);async function api(url,opts={}){const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);try{const r=await fetch(url,{...opts,signal:controller.signal,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...opts.headers}});const j=await r.json().catch(()=>({error:'Invalid response'}));if(!r.ok)throw Error(typeof j.error==='string'?j.error:'Request failed');return j}catch(error){if(error.name==='AbortError')throw Error('Request timed out after 15 seconds. Check your connection and try again.');if(error instanceof TypeError)throw Error('Network error. Check your connection and try again.');throw error}finally{clearTimeout(timeout);if(pendingButton){pendingButton.disabled=false;pendingButton.classList.remove('is-loading');pendingButton=null}}}
  function say(x){const el=$('msg');if(el)el.textContent=String(x??'')}async function compressImageFile(file,previewId){if(!file)return '';if(file.size>10*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('Choose a JPG, PNG or WEBP image up to 10 MB');const source=await createImageBitmap(file);const scale=Math.min(1,1800/Math.max(source.width,source.height));const canvas=document.createElement('canvas');canvas.width=Math.round(source.width*scale);canvas.height=Math.round(source.height*scale);canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);let blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.86));for(let q=.78;blob&&blob.size>4*1024*1024&&q>=.4;q-=.12)blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',q));if(!blob||blob.size>5*1024*1024)throw Error('Could not compress image below 5 MB');const data='data:image/jpeg;base64,'+await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(blob)});$(previewId).innerHTML='<img class="image-preview" alt="Image preview" src="'+data+'"><p>Original: '+(file.size/1024/1024).toFixed(2)+' MB · '+source.width+' × '+source.height+' px</p><p>Compressed: '+(blob.size/1024/1024).toFixed(2)+' MB · '+canvas.width+' × '+canvas.height+' px</p>';return data}function fieldError(id,message){const el=$(id);if(!el)return;let n=$(id+'Error');if(!n){n=document.createElement('small');n.id=id+'Error';n.className='field-error';el.insertAdjacentElement('afterend',n)}n.textContent=message;el.classList.add('is-invalid');el.setAttribute('aria-invalid','true');el.focus()}
  function show(me){if(me?.client)clientInfo=me.client;if(clientInfo&&$('tenantTitle'))$('tenantTitle').textContent=clientInfo.username;if($('content'))cardObserver.observe($('content'),{childList:true,subtree:true});$('login').classList.toggle('hidden',!!token);$('app').classList.toggle('hidden',!token);if(token)render()}
  $('loginBtn').onclick=async()=>{try{const j=await api('/api/client/login',{method:'POST',body:JSON.stringify({username:$('username').value,password:$('password').value,clientCode:$('clientCode').value})});token=j.token;clientInfo=j.client;sessionStorage.setItem('wa_client_token',token);show()}catch(e){fieldError('password',e.message);$('loginError').textContent=e.message}};
  $('logout').onclick=async()=>{try{await api('/api/client/logout',{method:'POST'})}catch{}token='';sessionStorage.removeItem('wa_client_token');show()};
  document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;document.querySelectorAll('[data-tab]').forEach(x=>x.classList.toggle('active',x===b));render()});
  document.querySelector('.more-menu')?.addEventListener('click',e=>{const item=e.target.closest('[data-more-action]');if(!item)return;const action=item.dataset.moreAction;if(action==='logout'){$('logout').click();return}if(action==='help'){window.open('https://wa.me/923046093592','_blank','noopener,noreferrer');document.querySelector('.more-menu')?.removeAttribute('open');return}if(action==='templates'||action==='webhooks'){tab=action;document.querySelectorAll('[data-tab]').forEach(x=>x.classList.toggle('active',x.dataset.tab===tab));document.querySelector('.more-menu')?.removeAttribute('open');render()}});
  

  async function render(){$('content').innerHTML='<section class="loading" role="status">Loading workspace…</section>';try{
    if(tab==='dashboard'){const [i,stats]=await Promise.all([api('/api/client/instances'),api('/api/client/dashboard-stats')]);instances=i.instances;const connected=instances.filter(x=>x.status==='Connected').length;const badge=$('connectionBadge');if(badge){badge.textContent=connected?'WhatsApp Connected':'WhatsApp Disconnected';badge.dataset.state=connected?'connected':'disconnected'}$('content').innerHTML='<div class="grid"><section><div class="muted">WhatsApp instances</div><strong class="metric">'+instances.length+'</strong></section><section><div class="muted">Connected</div><strong class="metric">'+connected+'</strong></section><section><div class="muted">Contacts</div><strong class="metric">'+stats.totalContacts+'</strong></section><section><div class="muted">Campaigns</div><strong class="metric">'+stats.totalCampaigns+'</strong></section></div><section><h3>Quick actions</h3><div class="row"><button data-go="instances">Connect WhatsApp</button><button data-go="contacts">Manage contacts</button><button data-go="campaigns">Create campaign</button><button data-go="templates">Templates</button></div></section><section><h3>Recent campaigns</h3><p class="muted">'+(stats.recentCampaigns.length?stats.recentCampaigns.map(x=>esc(x.name)+' · '+esc(x.status)).join('<br>'):'No campaigns created yet.')+'</p></section>';document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>{tab=b.dataset.go;document.querySelectorAll('[data-tab]').forEach(x=>x.classList.toggle('active',x.dataset.tab===tab));render()})}
    if(tab==='instances'){const j=await api('/api/client/instances');instances=j.instances;const badge=$('connectionBadge');if(badge){const connected=instances.some(x=>x.status==='Connected');badge.textContent=connected?'WhatsApp Connected':'WhatsApp Disconnected';badge.dataset.state=connected?'connected':'disconnected'}$('content').innerHTML='<section><h3>Connect WhatsApp</h3><input id=\"newName\" required placeholder=\"Instance label (e.g. main)\"><button class=\"primary\" id=\"create\">Create / Connect</button><div id=\"qr\"></div></section><section><h3>Your instances</h3><div class=\"scroll\"><table><tr><th>Instance</th><th>Status</th><th></th></tr>'+instances.map(x=>'<tr><td>'+esc(x.instance_name)+'</td><td>'+esc(x.status)+'</td><td><button data-qr=\"'+x.id+'\">QR / Refresh</button> <button data-disconnect=\"'+x.id+'\">Disconnect</button></td></tr>').join('')+'</table></div></section>';
      $('create').onclick=async()=>{const button=$('create'),input=$('newName'),name=String(input.value||'').trim();const oldError=$('newNameError');if(oldError)oldError.remove();input.classList.remove('is-invalid');input.removeAttribute('aria-invalid');if(!name){fieldError('newName','Please enter instance name');say('Please enter instance name');return}button.disabled=true;button.classList.add('is-loading');button.textContent='Creating...';say('Creating WhatsApp instance…');try{const j=await api('/api/client/instances',{method:'POST',body:JSON.stringify({name})});await render();const created=instances.find(x=>x.instance_name===j.instance);if(!created)throw Error('Instance was created, but it was not returned in the instance list. Refresh and try QR / Refresh.');say('Instance created successfully: '+j.instance);await showQr(created.id)}catch(e){say('Could not create instance: '+e.message);fieldError('newName',e.message)}finally{button.disabled=false;button.classList.remove('is-loading');button.textContent='Create / Connect'}};
      document.querySelectorAll('[data-qr]').forEach(b=>b.onclick=()=>showQr(b.dataset.qr));
      document.querySelectorAll('[data-disconnect]').forEach(b=>b.onclick=async()=>{if(!confirm('Disconnect this WhatsApp instance? This does not delete it or its data.'))return;b.disabled=true;try{await api('/api/client/instances/'+b.dataset.disconnect+'/disconnect',{method:'POST'});say('WhatsApp disconnected');await render()}catch(error){say(error.message);b.disabled=false}});
    }
    if(tab==='contacts'){
      let contactPage=1,contactSearch='',contactPages=1,contactTotal=0,previewRows=[],searchTimer;
      $('content').innerHTML='<section><h3>Add contacts manually</h3><input id="cName" placeholder="Name" maxlength="160"><input id="cPhone" type="tel" placeholder="Phone: 03XXXXXXXXX or 923XXXXXXXXX" required><input id="cGroup" placeholder="Group (optional)"><label><input id="cOpt" type="checkbox" style="width:auto"> Contact has opted in</label><button class="primary" id="add">Add contact</button></section><section><h3>Import CSV / Excel</h3><input id="file" type="file" accept=".csv,.xls,.xlsx" required><div id="fileMeta" class="muted">Please select CSV or Excel file.</div><button id="preview" disabled>Preview file</button><button class="primary" id="import" disabled>Import contacts</button><div id="previewBox" role="status">Please select file first</div></section><section><div class="row" style="justify-content:space-between"><h3>Contacts <span id="totalContacts"></span></h3><button id="exportContacts">Export CSV</button></div><input id="search" placeholder="Search by Name / Phone / Email"><div id="contactTable"></div><div class="row"><button id="prevContacts" disabled>Previous</button><span id="contactPageInfo"></span><button id="nextContacts" disabled>Next</button></div></section>';
      const loadContacts=async()=>{const j=await api('/api/client/contacts?search='+encodeURIComponent(contactSearch)+'&page='+contactPage);contacts=j.contacts;contactPages=j.pages;contactTotal=j.total;$('totalContacts').textContent='Total Contacts: '+contactTotal;$('contactTable').innerHTML='<div class="scroll"><table><tr><th>Name</th><th>Phone</th><th>Email</th><th>Group</th><th>Opt-in</th></tr>'+contacts.map(x=>'<tr><td>'+esc(x.name)+'</td><td>'+esc(x.phone)+'</td><td>'+esc(x.email||'')+'</td><td>'+esc(x.group)+'</td><td>'+(x.opted_in?'Yes':'No')+'</td></tr>').join('')+'</table></div>';$('contactPageInfo').textContent='Page '+contactPage+' of '+contactPages;$('prevContacts').disabled=contactPage<=1;$('nextContacts').disabled=contactPage>=contactPages};
      await loadContacts();
      $('exportContacts').onclick=async()=>{try{const response=await fetch('/api/client/contacts/export.csv',{headers:{Authorization:'Bearer '+token}});if(!response.ok)throw Error('Export failed');const blob=await response.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='contacts-export.csv';a.click();URL.revokeObjectURL(url)}catch(error){say(error.message)}};
      $('add').onclick=async()=>{const button=$('add');button.disabled=true;button.classList.add('is-loading');button.textContent='Adding…';try{const j=await api('/api/client/contacts',{method:'POST',body:JSON.stringify({name:$('cName').value,phone:$('cPhone').value,group:$('cGroup').value,opted_in:$('cOpt').checked})});say(j.inserted?'Contact added successfully':'Contact saved');await loadContacts()}catch(e){say(e.message||'Could not add contact')}finally{button.disabled=false;button.classList.remove('is-loading');button.textContent='Add contact'}};
      $('file').onchange=()=>{const f=$('file').files[0];previewRows=[];$('import').disabled=true;$('previewBox').textContent='';$('preview').disabled=!f;if(!f){$('fileMeta').textContent='Please select CSV or Excel file.';return}const ext=f.name.split('.').pop().toLowerCase();if(!['csv','xls','xlsx'].includes(ext)){ $('fileMeta').textContent='Please select CSV or Excel file only';$('preview').disabled=true;return}if(f.size>10*1024*1024){$('fileMeta').textContent='File is too big, please make file smaller than 10 MB';$('preview').disabled=true;return}$('fileMeta').textContent=f.name+' · '+(f.size/1024/1024).toFixed(2)+' MB'};
      $('preview').onclick=async()=>{try{const f=$('file').files[0];if(!f){$('previewBox').textContent='Please select file first';return}const b=new Uint8Array(await f.arrayBuffer());let binary='';for(const v of b)binary+=String.fromCharCode(v);const j=await api('/api/client/contacts/parse',{method:'POST',body:JSON.stringify({fileBase64:btoa(binary),fileName:f.name})});previewRows=j.contacts;$('previewBox').textContent='Preview ready: '+j.total+' rows. Name and Phone required; Email optional.';$('import').disabled=!previewRows.length}catch(e){$('previewBox').textContent=e.message||'Could not read file';$('import').disabled=true}};
      $('import').onclick=async()=>{const btn=$('import');if(!previewRows.length){$('previewBox').textContent='Please select file first';return}btn.disabled=true;try{const j=await api('/api/client/contacts/import',{method:'POST',body:JSON.stringify({contacts:previewRows})});btn.disabled=true;const slowNotice=setTimeout(()=>{const el=$('importStatus');if(el)el.textContent='Still uploading, please wait, do not close.'},10000);$('previewBox').innerHTML='<div>Uploading import job…</div><progress id="importProgress" max="100" value="0" style="width:100%"></progress><div id="importStatus">Processing 0 / '+j.totalRows+'...</div>';let done=false;while(!done){await new Promise(resolve=>setTimeout(resolve,2000));const status=await api('/api/client/contacts/import/'+encodeURIComponent(j.jobId)+'/status');$('importProgress').value=status.progress;$('importStatus').textContent='Processing '+(status.imported+status.duplicates+status.failed)+' / '+status.total+'...';if(status.status==='completed'){done=true;clearTimeout(slowNotice);$('previewBox').innerHTML='Completed — Imported: '+status.imported+', Duplicate: '+status.duplicates+', Failed: '+status.failed+(status.failedRows?.length?'<details><summary>Failed list ('+status.failedRows.length+')</summary>'+status.failedRows.map(x=>'<div>Row '+esc(x.row)+' · '+esc(x.phone)+' · '+esc(x.reason)+'</div>').join('')+'</details>':'');btn.disabled=false;await loadContacts()}else if(status.status==='failed'){clearTimeout(slowNotice);throw Error(status.error||'Import failed. Please try again.')}}}catch(e){$('previewBox').textContent=e.message||'Import could not be completed';btn.disabled=false}};
      $('search').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{contactSearch=$('search').value.trim();contactPage=1;loadContacts().catch(()=>say('Could not search contacts'))},250)};
      $('prevContacts').onclick=()=>{if(contactPage>1){contactPage--;loadContacts()}};$('nextContacts').onclick=()=>{if(contactPage<contactPages){contactPage++;loadContacts()}};
    }
    if(tab==='webhooks'){
      const [j,evolutionHooks]=await Promise.all([api('/api/client/webhooks'),api('/api/client/evolution-webhook')]);
      const content=$('content');if(!content)return;
      const safe=value=>esc(String(value??''));
      const callbackRows=evolutionHooks.callbacks||[];
      const callbacks=callbackRows.length?callbackRows.map(h=>'<div class="row" style="justify-content:space-between;align-items:flex-start;padding:10px 0;border-bottom:1px solid #E2E8F0"><div style="min-width:0"><strong>'+safe(h.instance)+'</strong><div class="muted" style="overflow-wrap:anywhere">'+safe(h.url)+'</div><div class="muted">Events: '+safe((h.events||[]).join(', ')||'Not configured')+'</div><div class="muted">Last Delivery: '+(h.lastDelivery?safe(new Date(h.lastDelivery).toLocaleString()):'Never')+'</div>'+(h.error?'<div style="color:#b91c1c" role="alert">'+safe(h.error)+'</div>':'')+'<button type="button" data-retry-evolution-hook="'+safe(h.instance)+'">Retry webhook registration</button></div><strong style="color:'+(h.status==='Active'?'#15803d':'#b91c1c')+'">'+safe(h.status==='Active'?'Configured':h.status)+'</strong></div>').join(''):'<p class="muted">No WhatsApp instances are connected to this workspace.</p>';
      const options=(j.events||[]).map(e=>'<label style="display:inline-flex;gap:6px;margin:6px 14px 6px 0"><input type="checkbox" name="webhookEvent" value="'+safe(e)+'"> '+safe(e)+'</label>').join('');
      content.innerHTML='<div data-webhook-area><section><h3>WhatsApp Delivery Callback</h3><p class="muted">Read-only Evolution callback configuration for your connected WhatsApp instances.</p><div>'+callbacks+'</div><p id="evolutionHookResult" role="status"></p></section><section><div class="row" style="justify-content:space-between;align-items:center"><div><h3>Webhook endpoints</h3><p class="muted">Configure HTTPS endpoints and inspect delivery results for this workspace.</p></div><button class="primary" id="addWebhook" type="button">+ Add webhook</button></div><div id="webhookForm" hidden><label for="webhookUrl">Endpoint URL</label><input id="webhookUrl" type="url" placeholder="https://example.com/webhooks/slimsmart" required style="width:min(100%,680px)"><div><strong>Events</strong><div id="webhookEvents">'+options+'</div></div><label style="display:flex;align-items:center;gap:8px"><input id="webhookActive" type="checkbox" checked style="width:auto;margin:0"> Active</label><label for="webhookSecret">Secret (optional)</label><input id="webhookSecret" type="password" autocomplete="new-password" maxlength="500" placeholder="Optional signing secret; never shown again"><label id="webhookClearSecretLabel" style="display:none;align-items:center;gap:8px"><input id="webhookClearSecret" type="checkbox" style="width:auto;margin:0"> Remove existing secret</label><div class="row"><button class="primary" id="saveWebhook" type="button">Save webhook</button><button id="cancelWebhook" type="button">Cancel</button></div></div><div class="tablewrap"><table><tr><th>URL</th><th>Events</th><th>Status</th><th>Last delivery</th><th>Actions</th></tr>'+(j.webhooks||[]).map(w=>'<tr><td>'+safe(w.url)+'</td><td>'+safe((w.events||[]).join(', '))+'</td><td>'+(w.last_status==='failed'?'<span style="color:#b91c1c;font-weight:700">Failed</span>':w.enabled?'Enabled':'Disabled')+'</td><td>'+(w.last_delivery?safe(new Date(w.last_delivery).toLocaleString()):'Never')+'</td><td><button type="button" data-test-hook="'+safe(w.id)+'">Test</button> <button type="button" data-edit-hook="'+safe(w.id)+'">Edit</button> <button type="button" data-delete-hook="'+safe(w.id)+'">Delete</button> <button type="button" data-logs-hook="'+safe(w.id)+'">Logs</button></td></tr>').join('')+'</table></div><div id="webhookLogs"></div><p id="webhookResult" role="status"></p></section></div>';
      let editing=null;
      const getHook=id=>content.querySelector('#'+id);
      const writeHook=(id,value)=>{const el=getHook(id);if(el)el.textContent=String(value??'')};
      const showHookError=(id,error)=>{const el=getHook(id);if(el){el.textContent=String(error?.message||error||'Request failed');el.style.color='#b91c1c';el.setAttribute('role','alert')}};
      const setBusy=(button,label)=>{if(!button)return;button.dataset.originalLabel=button.dataset.originalLabel||button.textContent;button.disabled=true;button.textContent=label||'Working…'};
      const resetBusy=button=>{if(button&&button.isConnected){button.disabled=false;button.textContent=button.dataset.originalLabel||button.textContent}};
      content.onclick=async event=>{
        const button=event.target?.closest?.('button');if(!button||!content.contains(button))return;
        if(button.id==='addWebhook'){
          const form=getHook('webhookForm'),url=getHook('webhookUrl'),secret=getHook('webhookSecret'),active=getHook('webhookActive'),clearLabel=getHook('webhookClearSecretLabel'),clear=getHook('webhookClearSecret');
          if(!form||!url||!secret||!active)return;
          editing=null;url.value='';secret.value='';active.checked=true;if(clear)clear.checked=false;if(clearLabel)clearLabel.style.display='none';
          content.querySelectorAll('[name=webhookEvent]').forEach(input=>{input.checked=false});
          writeHook('webhookResult','');form.hidden=false;return;
        }
        if(button.id==='cancelWebhook'){const form=getHook('webhookForm');if(form)form.hidden=true;return}
        if(button.matches('[data-retry-evolution-hook]')){
          const instance=button.dataset.retryEvolutionHook;setBusy(button,'Registering…');
          try{const result=await api('/api/webhooks/retry-evolution',{method:'POST',body:JSON.stringify({instance})});say('Evolution webhook configured. '+(result.events||[]).join(', ')+' · Provider: '+JSON.stringify(result.providerResponse||{}));await render()}
          catch(error){showHookError('evolutionHookResult',error);resetBusy(button)}
          return;
        }
        if(button.id==='saveWebhook'){
          const urlInput=getHook('webhookUrl'),secretInput=getHook('webhookSecret'),activeInput=getHook('webhookActive'),clearInput=getHook('webhookClearSecret');
          if(!urlInput||!secretInput||!activeInput){showHookError('webhookResult','Webhook form is unavailable. Reopen the page and try again.');return}
          const url=String(urlInput.value||'').trim(),events=[...content.querySelectorAll('[name=webhookEvent]:checked')].map(input=>input.value),secret=String(secretInput.value||'');
          try{
            const parsed=new URL(url);if(parsed.protocol!=='https:'||parsed.username||parsed.password)throw Error('Webhook URL must be a valid HTTPS URL');
            if(!events.length)throw Error('Select at least one webhook event');
            if(secret.length>500)throw Error('Webhook secret must be 500 characters or fewer');
            setBusy(button,'Saving…');
            await api(editing?'/api/client/webhooks/'+encodeURIComponent(editing):'/api/client/webhooks',{method:editing?'PATCH':'POST',body:JSON.stringify({url,events,active:activeInput.checked,secret,clearSecret:!!(clearInput&&clearInput.checked)})});
            say(editing?'Webhook updated':'Webhook added');await render();
          }catch(error){showHookError('webhookResult',error);resetBusy(button)}
          return;
        }
        if(button.matches('[data-edit-hook]')){
          const item=j.webhooks.find(row=>String(row.id)===button.dataset.editHook),form=getHook('webhookForm'),url=getHook('webhookUrl'),secret=getHook('webhookSecret'),active=getHook('webhookActive'),clearLabel=getHook('webhookClearSecretLabel'),clear=getHook('webhookClearSecret');
          if(!item||!form||!url||!secret||!active)return;
          editing=item.id;url.value=item.url;secret.value='';active.checked=item.enabled!==false;if(clear)clear.checked=false;if(clearLabel)clearLabel.style.display='flex';
          content.querySelectorAll('[name=webhookEvent]').forEach(input=>{input.checked=(item.events||[]).includes(input.value)});
          form.hidden=false;return;
        }
        if(button.matches('[data-test-hook]')){
          setBusy(button,'Testing…');
          try{const result=await api('/api/client/webhooks/'+encodeURIComponent(button.dataset.testHook)+'/test',{method:'POST',body:'{}'});say(result.success?'Test delivered successfully (HTTP '+result.responseStatus+')':'Test failed: '+(result.responseBody||result.responseStatus||'delivery error'));await render()}
          catch(error){showHookError('webhookResult',error);resetBusy(button)}
          return;
        }
        if(button.matches('[data-delete-hook]')){
          const id=button.dataset.deleteHook;if(!id||!window.confirm('Delete this webhook endpoint?'))return;setBusy(button,'Deleting…');
          try{await api('/api/client/webhooks/'+encodeURIComponent(id),{method:'DELETE'});say('Webhook deleted');await render()}
          catch(error){showHookError('webhookResult',error);resetBusy(button)}
          return;
        }
        if(button.matches('[data-logs-hook]')){
          setBusy(button,'Loading…');
          try{const result=await api('/api/client/webhooks/'+encodeURIComponent(button.dataset.logsHook)+'/deliveries');const logs=getHook('webhookLogs');if(logs)logs.innerHTML='<h4>Last 50 deliveries</h4><table><tr><th>Event</th><th>Status</th><th>Time</th><th>Response</th></tr>'+result.deliveries.map(row=>'<tr><td>'+safe(row.event)+'</td><td>'+(row.status==='failed'?'<strong style="color:#b91c1c">Failed</strong>':'Success')+'</td><td>'+safe(new Date(row.created_at).toLocaleString())+'</td><td>'+safe(row.response_status||'—')+' '+safe(row.response_body||'')+'</td></tr>').join('')+'</table>'}
          catch(error){showHookError('webhookLogs',error)}
          finally{resetBusy(button)}
        }
      };
    }
    if(tab==='help'){$('content').innerHTML='<section><h3>Getting started</h3><ol><li>Create a WhatsApp instance.</li><li>Scan the QR code using WhatsApp → Linked devices.</li><li>Import contacts and record consent before messaging.</li><li>Create a campaign using opted-in contacts only.</li></ol></section><section><h3>Support</h3><p>Developed by Muhammad Shahzad | Need Help? WhatsApp: <a href="https://wa.me/923046093592" target="_blank" rel="noopener noreferrer">03046093592</a></p></section>'}
    if(tab==='templates'){const j=await api('/api/client/templates');$('content').innerHTML='<section><div class="row" style="justify-content:space-between;align-items:center"><h3>Message templates</h3><button class="primary" id="newTemplate">+ New Template</button></div><div id="templateForm" hidden><label for="templateName">Template name</label><input id="templateName" maxlength="80" placeholder="Welcome message" required><label for="templateBody">Message / image caption</label><textarea id="templateBody" maxlength="4000" placeholder="Hello {{name}}, welcome to our updates."></textarea><label for="templateImageFile">Template image (JPG, PNG, WEBP · max 10 MB)</label><input id="templateImageFile" type="file" accept="image/jpeg,image/png,image/webp"><div id="templateImagePreview" class="image-preview-wrap">Preview, file size and dimensions appear here.</div><div class="row"><button class="primary" id="saveTemplate">Save template</button><button type="button" id="cancelTemplate">Cancel</button></div></div><div id="templateRows"></div></section>';let templateImage='',editingTemplateId=null;const resetForm=()=>{editingTemplateId=null;$('templateName').value='';$('templateBody').value='';$('templateImageFile').value='';templateImage='';$('templateImagePreview').textContent='Preview, file size and dimensions appear here.';$('saveTemplate').textContent='Save template';$('templateForm').hidden=true};const draw=()=>{$('templateRows').innerHTML=j.templates.length?j.templates.map(t=>'<article class="template-row">'+(t.media_url?'<img class="template-thumb" alt="Template image" src="'+esc(t.media_url)+'">':'')+'<strong>'+esc(t.name)+'</strong><p>'+esc(t.body)+'</p><div class="row"><button data-edit-template="'+t.id+'">Edit</button><button data-delete-template="'+t.id+'">Delete</button></div></article>').join(''):'<p class="muted">No saved templates yet. Select New Template to create one.</p>'};draw();$('newTemplate').onclick=()=>{resetForm();$('templateForm').hidden=false;$('templateName').focus()};$('cancelTemplate').onclick=resetForm;$('templateImageFile').onchange=async()=>{try{templateImage=await compressImageFile($('templateImageFile').files[0],'templateImagePreview')}catch(e){templateImage='';say(e.message)}};$('saveTemplate').onclick=async()=>{try{const x=await api(editingTemplateId?'/api/client/templates/'+editingTemplateId:'/api/client/templates',{method:editingTemplateId?'PATCH':'POST',body:JSON.stringify({name:$('templateName').value,body:$('templateBody').value,mediaData:templateImage})});j.templates=j.templates.filter(t=>String(t.id)!==String(x.template.id));j.templates.push(x.template);resetForm();draw();say('Template saved')}catch(e){fieldError('templateName',e.message)}};document.querySelectorAll('[data-edit-template]').forEach(b=>b.onclick=()=>{const t=j.templates.find(x=>String(x.id)===b.dataset.editTemplate);if(!t)return;editingTemplateId=t.id;$('templateForm').hidden=false;$('templateName').value=t.name;$('templateBody').value=t.body;$('templateImageFile').value='';templateImage=t.media_url||'';$('templateImagePreview').innerHTML=templateImage?'<img class="image-preview" alt="Template image" src="'+esc(templateImage)+'"><p>Existing template image.</p>':'No image selected.';$('saveTemplate').textContent='Update template';$('templateName').focus()});document.querySelectorAll('[data-delete-template]').forEach(b=>b.onclick=async()=>{if(!confirm('Delete this template?'))return;try{await api('/api/client/templates/'+b.dataset.deleteTemplate,{method:'DELETE'});j.templates=j.templates.filter(t=>String(t.id)!==b.dataset.deleteTemplate);draw()}catch(e){say(e.message)}})}
    if(tab==='campaigns'){const [i,c,t]=await Promise.all([api('/api/client/instances'),api('/api/client/contacts'),api('/api/client/templates')]);instances=i.instances;contacts=c.contacts;let campaignImage='';$('content').innerHTML='<section><h3>Create campaign</h3><label>Campaign name</label><input id="campName" required value="New campaign"><label>WhatsApp instance</label><select id="campInstance" required>'+instances.map(x=>'<option value="'+x.id+'">'+esc(x.instance_name)+' — '+esc(x.status)+'</option>').join('')+'</select><label>Contacts (select opted-in contacts)</label><select id="campContacts" multiple size="7" required>'+contacts.filter(x=>x.opted_in).map(x=>'<option value="'+x.id+'">'+esc(x.name)+' — '+esc(x.phone)+'</option>').join('')+'</select><label>Message template / text</label><select id="template"><option value="">Custom message</option><option value="Hello {{name}}, welcome!">Welcome</option><option value="Hello {{name}}, here is our latest offer. Reply STOP to opt out.">Offer</option>'+t.templates.map(x=>'<option value="'+esc(x.body)+'">'+esc(x.name)+(x.media_url?' · Image':'')+'</option>').join('')+'</select><label>Message type</label><select id="campaignMode"><option value="text">Text Only</option><option value="image">Image + Caption</option></select><textarea id="message" required maxlength="4000" placeholder="Hello {{name}}..."></textarea><label for="campaignImageFile">Campaign image (JPG, PNG, WEBP · max 10 MB)</label><input id="campaignImageFile" type="file" accept="image/jpeg,image/png,image/webp"><div id="campaignImagePreview" class="image-preview-wrap">Preview, file size and dimensions appear here.</div><label>Delay Between Messages</label><select id="campaignDelay"><option value="5">5 seconds</option><option value="10">10 seconds</option><option value="15" selected>15 seconds (default)</option><option value="30">30 seconds</option><option value="60">60 seconds</option><option value="120">120 seconds</option><option value="custom">Custom seconds</option></select><input id="campaignDelayCustom" type="number" min="1" max="3600" step="1" value="15" hidden aria-label="Custom delay in seconds"><p class="muted">Delay protects WhatsApp number from blocking.</p><section class="sending-control"><h4>Sending Control</h4><label for="campaignLimit">Campaign Limit (maximum messages)</label><input id="campaignLimit" type="number" min="1" max="100000" value="50" placeholder="50, 100, 500"><label><input id="campaignUnlimited" type="checkbox" style="width:auto"> Unlimited campaign messages</label><label for="dailyLimit">Daily Limit (across all campaigns)</label><select id="dailyLimit"><option value="100">100 messages/day</option><option value="500" selected>500 messages/day</option><option value="1000">1,000 messages/day</option></select><p class="muted">Per Contact Limit: 1 message per contact per campaign (always enforced).</p><label for="startMode">Start Time</label><select id="startMode"><option value="now" selected>Start Now</option><option value="schedule">Schedule Later</option></select><label for="schedule">Scheduled date and time</label><input id="schedule" type="datetime-local" hidden><label for="failureLimit">Stop after failed messages</label><input id="failureLimit" type="number" min="1" max="1000" value="5"><p class="muted">Campaign automatically pauses when a campaign or daily limit is reached.</p></section><button class="primary" id="send">Send now / Schedule</button></section><section><h3>Campaign History</h3><div id="reports"></div></section>';
      $('template').onchange=()=>{if($('template').value){$('message').value=$('template').value;const selected=t.templates.find(x=>x.body===$('template').value);campaignImage=selected?.media_url||'';$('campaignMode').value=campaignImage?'image':'text';$('campaignImagePreview').innerHTML=campaignImage?'<img class="image-preview" alt="Template image" src="'+campaignImage+'"><p>Using saved template image.</p>':'No image selected.'}};
      $('campaignImageFile').onchange=async()=>{try{campaignImage=await compressImageFile($('campaignImageFile').files[0],'campaignImagePreview');$('campaignMode').value=campaignImage?'image':'text'}catch(e){campaignImage='';say(e.message)}};
      $('campaignMode').onchange=()=>{if($('campaignMode').value==='text'){campaignImage='';$('campaignImageFile').value='';$('campaignImagePreview').textContent='Text only campaign.'}};$('campaignDelay').onchange=()=>{$('campaignDelayCustom').hidden=$('campaignDelay').value!=='custom';if($('campaignDelay').value==='custom')$('campaignDelayCustom').focus()};$('startMode').onchange=()=>{$('schedule').hidden=$('startMode').value!=='schedule';if($('startMode').value==='schedule')$('schedule').focus()};$('campaignUnlimited').onchange=()=>{$('campaignLimit').disabled=$('campaignUnlimited').checked};
      $('send').onclick=async()=>{const button=$('send');let loading=false;try{if($('startMode').value==='schedule'&&!$('schedule').value)throw Error('Choose a schedule date and time');const mode=$('campaignMode').value;if(mode==='image'&&!campaignImage)throw Error('Upload an image or select an image template');if(!String($('message').value||'').trim()&&!campaignImage)throw Error('Enter a campaign message or select an image');button.disabled=true;button.classList.add('is-loading');button.textContent='Creating…';loading=true;const j=await api('/api/client/campaigns',{method:'POST',body:JSON.stringify({name:$('campName').value,instanceId:Number($('campInstance').value),message:$('message').value,mediaData:mode==='image'?campaignImage:'',contactIds:Array.from($('campContacts').selectedOptions).map(x=>Number(x.value)),delaySeconds:$('campaignDelay').value==='custom'?Number($('campaignDelayCustom').value):Number($('campaignDelay').value),campaignLimit:$('campaignUnlimited').checked?null:Number($('campaignLimit').value),dailyLimit:Number($('dailyLimit').value),failureLimit:Number($('failureLimit').value),scheduledAt:$('startMode').value==='schedule'&&$('schedule').value?new Date($('schedule').value).toISOString():null})});say('Campaign '+j.campaign.status+' created successfully.');await loadCampaignHistory(1)}catch(e){const field=/schedule/i.test(e.message)?'schedule':$('campaignMode').value==='image'&&!campaignImage?'campaignImageFile':!String($('message').value||'').trim()?'message':'campContacts';fieldError(field,e.message);say(e.message)}finally{if(loading){button.disabled=false;button.classList.remove('is-loading');button.textContent='Send now / Schedule'}}}
      let historyPage=1,historySearch='',historyTimer=null;
      async function loadCampaignHistory(page=1){
        historyPage=page;
        const j=await api('/api/client/campaigns?page='+historyPage+'&search='+encodeURIComponent(historySearch));
        $('reports').innerHTML='<div class="table-tools"><input id="campaignSearch" type="search" placeholder="Search campaigns" aria-label="Search campaigns" value="'+esc(historySearch)+'"><span>Page '+j.page+' of '+j.pages+' · '+j.total+' records</span><button id="campaignPrev" type="button" '+(j.page<=1?'disabled':'')+'>Previous</button><button id="campaignNext" type="button" '+(j.page>=j.pages?'disabled':'')+'>Next</button></div><div class="scroll"><table data-paged="1"><tr><th>Campaign</th><th>Status</th><th>Total</th><th>Sent</th><th>Delivered</th><th>Failed</th><th>Actions</th></tr>'+j.campaigns.map(x=>'<tr><td>'+esc(x.name)+'</td><td>'+esc(x.status_reason||x.status)+'</td><td>'+x.total+'</td><td>'+x.sent+' / '+(x.campaign_limit??'Unlimited')+'</td><td>'+x.delivered+'</td><td>'+x.failed+'</td><td><button type="button" data-report="'+x.id+'">Report</button>'+(Number(x.failed)>0?'<button type="button" data-retry="'+x.id+'">Retry failed</button>':'')+'</td></tr>').join('')+'</table></div>';
        $('campaignSearch').oninput=()=>{historySearch=$('campaignSearch').value.trim();clearTimeout(historyTimer);historyTimer=setTimeout(()=>loadCampaignHistory(1).catch(e=>say(e.message)),300)};
        $('campaignPrev').onclick=()=>loadCampaignHistory(Math.max(1,historyPage-1)).catch(e=>say(e.message));
        $('campaignNext').onclick=()=>loadCampaignHistory(historyPage+1).catch(e=>say(e.message));
      }
      async function openCampaignReport(id){
        const report=await api('/api/client/campaigns/'+encodeURIComponent(id)+'/report');
        const x=report.summary||{},messages=report.messages||[];
        const dialog=document.createElement('dialog');dialog.setAttribute('aria-label','Campaign delivery report');
        dialog.style.cssText='width:min(96vw,980px);max-height:88vh;overflow:auto;border:1px solid #cbd5e1;border-radius:12px;padding:20px;color:#0f172a;background:#fff;box-shadow:0 20px 60px #0f172a33';
        dialog.innerHTML='<div style="display:flex;justify-content:space-between;align-items:center;gap:12px"><div><h2 style="margin:0">Campaign Report</h2><p style="margin:4px 0;color:#64748b">'+esc(report.campaign?.name||'Campaign')+'</p></div><button type="button" data-close-report aria-label="Close report">Close</button></div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;margin:16px 0">'+[['Total',x.total],['Sent',x.sent],['Delivered',x.delivered],['Failed',x.failed],['Pending',x.pending]].map(v=>'<section style="margin:0;padding:10px;border:1px solid #e2e8f0;border-radius:8px"><small style="color:#64748b">'+v[0]+'</small><div style="font-size:22px;font-weight:700">'+Number(v[1]||0)+'</div></section>').join('')+'</div><div class="scroll"><table><thead><tr><th>Contact</th><th>Phone</th><th>Status</th><th>Failed reason</th><th>Updated</th></tr></thead><tbody>'+messages.map(m=>'<tr><td>'+esc(m.contact_name||'')+'</td><td>'+esc(m.phone||'')+'</td><td>'+esc(m.status||'')+'</td><td>'+esc(m.failed_reason||'—')+'</td><td>'+esc(m.created_at?new Date(m.created_at).toLocaleString():'—')+'</td></tr>').join('')+'</tbody></table></div><p style="color:#64748b">Showing up to 500 recipient records.</p>'+(Number(x.failed)>0?'<button type="button" class="primary" data-report-retry="'+id+'">Retry failed recipients</button>':'');
        document.body.appendChild(dialog);dialog.addEventListener('click',async ev=>{
          if(ev.target.closest('[data-close-report]')){dialog.close();dialog.remove();return}
          const retry=ev.target.closest('[data-report-retry]');
          if(retry){retry.disabled=true;try{const result=await api('/api/client/campaigns/'+encodeURIComponent(id)+'/retry',{method:'POST',body:'{}'});say('Retry campaign created for '+result.retriedRecipients+' failed recipient(s).');dialog.close();dialog.remove();await loadCampaignHistory(1)}catch(e){say(e.message);retry.disabled=false}}
        });
        dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
      }
      $('reports').onclick=async ev=>{
        const reportButton=ev.target.closest('[data-report]');
        const retryButton=ev.target.closest('[data-retry]');
        try{
          if(reportButton){reportButton.disabled=true;await openCampaignReport(reportButton.dataset.report)}
          else if(retryButton){if(!confirm('Retry only failed recipients? Successful contacts will not be sent again.'))return;retryButton.disabled=true;const result=await api('/api/client/campaigns/'+encodeURIComponent(retryButton.dataset.retry)+'/retry',{method:'POST',body:'{}'});say('Retry campaign created for '+result.retriedRecipients+' failed recipient(s).');await loadCampaignHistory(1)}
        }catch(e){say(e.message)}finally{if(reportButton)reportButton.disabled=false;if(retryButton)retryButton.disabled=false}
      };
      await loadCampaignHistory(1);
    }
  }catch(e){if(/session|disabled/i.test(e.message)){token='';sessionStorage.removeItem('wa_client_token');show()}else{$('content').innerHTML='<section class="error-state" role="alert">'+esc(e.message)+' <button id="retry">Retry</button></section>';if($('retry'))$('retry').onclick=render;say(e.message)}}}
  let contactsPreview=[];
  async function showQr(id){if(!id)return say('Instance created; refresh the instance list to load its QR.');if(window.clientQrTimer)clearInterval(window.clientQrTimer);let seconds=30;const load=async()=>{try{const j=await api('/api/client/instances/'+id+'/connect');const d=j.data||{},base=d.base64||d.qrcode?.base64;$('qr').innerHTML='<div class=\"qr-panel\"><div class=\"row\"><strong>Scan with WhatsApp → Linked devices</strong><span id=\"qrTimer\">Refresh in 30s</span></div>'+(base?'<img class=\"qr\" alt=\"WhatsApp connection QR code\" src=\"'+(String(base).startsWith('data:')?base:'data:image/png;base64,'+base)+'\">':'<div class=\"qr-error\">QR unavailable. Check the connection and retry.</div>')+(j.webhookError?'<p class=\"qr-error\" role=\"alert\">Evolution webhook registration failed: '+esc(j.webhookError)+'</p>':'')+'<div class=\"row\"><button id=\"qrRefresh\">Refresh QR</button><button id=\"qrReconnect\">Reconnect</button></div><p class=\"status\" id=\"qrStatus\" data-state=\"connecting\" role=\"status\">Connecting — waiting for scan</p></div>';$('qrRefresh').onclick=()=>{seconds=30;load()};$('qrReconnect').onclick=async()=>{try{await api('/api/client/instances/'+id+'/reconnect',{method:'POST'});seconds=30;load()}catch(e){say(e.message)}}}catch(e){say('QR error: '+e.message)}};await load();window.clientQrTimer=setInterval(()=>{seconds--;const timer=$('qrTimer');if(timer)timer.textContent='Refresh in '+seconds+'s';if(seconds<=0){seconds=30;load()}api('/api/client/instances/'+id+'/status').then(x=>{const state=x.data?.instance?.state||x.data?.state||'unknown';const status=$('qrStatus');if(status){status.textContent=state==='open'?'Connected':state==='close'?'Disconnected — reconnect or scan a new QR':'Connecting — waiting for scan';status.dataset.state=state==='open'?'open':state==='close'?'close':'connecting';}if(state==='open'){clearInterval(window.clientQrTimer);window.clientQrTimer=null}}).catch(()=>{})},1000)}
  if(token){api('/api/client/me').then(show).catch(()=>{token='';sessionStorage.removeItem('wa_client_token');show()})}else show();`;
  const clientHtml=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Client WhatsApp Dashboard</title><style>
  :root{color-scheme:light;--navy:#0f172a;--blue:#0369a1;--bg:#f4f7fb;--surface:#fff;--border:#e2e8f0;--text:#0f172a;--muted:#475569}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 'Plus Jakarta Sans',Inter,system-ui,sans-serif}.wrap{max-width:none;margin:0;padding:22px 28px 96px 264px}#app{margin-left:0}.tabs{position:fixed;z-index:20;left:0;top:0;bottom:0;width:236px;margin:0;padding:76px 12px 18px;display:flex;flex-direction:column;align-items:stretch;gap:6px;background:#fff;border-right:1px solid var(--border)}.brand{display:flex;align-items:center;gap:10px;font-size:14px;font-weight:800;letter-spacing:.12em;color:#0F172A;margin:0 0 8px}.whatsapp-logo{display:inline-flex;flex:0 0 36px;width:36px;height:36px;align-items:center;justify-content:center;vertical-align:middle}.whatsapp-logo svg{display:block;width:36px;height:36px}.brand .whatsapp-logo svg{fill:initial;stroke:none}.tabs button{width:100%;min-height:46px;text-align:left;background:transparent;color:#334155;border:0;border-radius:9px;font:inherit;font-size:14px;font-weight:600}.tabs button.active,.tabs button:hover{background:#e0f2fe;color:#075985}.card,section{background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:14px;padding:18px;margin:14px 0;box-shadow:0 1px 2px #0f172a0a}.login{max-width:420px;margin:12vh auto}input,textarea,select{width:100%;padding:11px;margin:6px 0 12px;background:#fff;color:var(--text);border:1px solid #cbd5e1;border-radius:9px;font:inherit}button,.tab{background:#f1f5f9;color:var(--navy);border:1px solid #cbd5e1;padding:11px 14px;border-radius:9px;cursor:pointer;font:inherit;font-weight:600;min-height:44px}button svg{width:17px;height:17px;vertical-align:middle;margin-right:7px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.primary{background:var(--blue);border-color:var(--blue);color:#fff}.tabs{display:flex;gap:8px;flex-wrap:wrap;margin:18px 0}.tabs button.active{background:#e0f2fe;color:#075985;border-color:#bae6fd}table{width:100%;border-collapse:collapse;min-width:540px}td,th{text-align:left;padding:10px;border-bottom:1px solid var(--border)}th{color:var(--muted)}.scroll{overflow:auto}.hidden{display:none}.qr{display:block;max-width:280px;margin:15px auto}.muted{color:var(--muted)}.dev-credit{text-align:center;color:#64748b;font-size:12px;padding:22px 8px}.dev-credit a{color:#0369a1;text-decoration:none}.row{display:flex;gap:10px;flex-wrap:wrap}.row>*{width:auto}#msg{white-space:pre-wrap;color:#92400e;background:#fffbeb;border-radius:8px;padding:8px}.connection-badge{display:inline-flex;padding:5px 9px;border-radius:999px;background:#fee2e2;color:#991b1b;font-size:12px;font-weight:700}.connection-badge[data-state="connected"]{background:#dcfce7;color:#166534}.qr-panel{max-width:460px;margin:18px auto;padding:20px;border:1px solid var(--border);border-radius:14px;background:#fff;text-align:center}.qr-panel .status{display:block;padding:12px;border-radius:9px;background:#fef3c7;color:#92400e}.qr-panel .status[data-state="open"]{background:#dcfce7;color:#166534}.qr-panel .status[data-state="close"]{background:#fee2e2;color:#991b1b}.qr-panel .status[data-state="connecting"],.qr-panel .status[data-state="unknown"]{background:#fef3c7;color:#92400e}.qr-error{padding:24px;color:#991b1b;background:#fef2f2;border-radius:10px}.field-error{display:block;color:#b91c1c;font-size:12px;margin:-8px 0 10px}.is-invalid{border-color:#dc2626!important}button:disabled{opacity:.6;cursor:wait}button.is-loading:before{content:'';display:inline-block;width:13px;height:13px;margin-right:8px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;vertical-align:-2px;animation:spin .7s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}.more-menu{display:none;position:relative}.more-menu summary{list-style:none;display:flex;align-items:center;justify-content:center;min-height:40px;padding:9px 12px;border:1px solid #CBD5E1;border-radius:8px;background:#fff;color:#0F172A;font-weight:600;cursor:pointer}.more-menu summary::-webkit-details-marker{display:none}.more-menu-panel{display:grid;gap:6px;padding:10px;min-width:160px;background:#fff;border:1px solid #E2E8F0;border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.14)}.more-menu-panel button{width:100%;text-align:left;justify-content:flex-start;border:0}
@media(max-width:767px){.wrap{padding:12px}#app{margin:0;padding:72px 0 96px}.tabs{top:auto;bottom:0;width:100%;height:auto;position:fixed;left:0;right:0;flex-direction:row;overflow-x:auto;padding:8px;background:#fff;border-top:1px solid var(--border);border-right:0}.tabs button{min-width:0;flex:1;white-space:nowrap;text-align:center;padding:9px 4px}.tabs button[data-tab="templates"],.tabs button[data-tab="webhooks"],.tabs button[data-tab="help"]{display:none}.more-menu{display:block;flex:0 0 auto}.more-menu[open] .more-menu-panel{position:absolute;right:0;bottom:calc(100% + 10px);z-index:80}.tabs button svg{width:19px;height:19px}.tabs button[data-tab="dashboard"] svg{color:#2563EB}.tabs button[data-tab="instances"] svg{color:#16A34A}.tabs button[data-tab="contacts"] svg{color:#9333EA}.tabs button[data-tab="campaigns"] svg{color:#EA5808}.card,section{padding:14px}.scroll table{min-width:540px}.dev-credit{padding-bottom:10px}}@media(min-width:768px) and (max-width:1023px){.wrap{padding-left:220px;padding-right:20px}.tabs{width:196px}}
  
:root{color-scheme:light;--navy:#0F172A;--blue:#2563EB;--bg:#fff;--surface:#fff;--border:#E2E8F0;--text:#0F172A;--muted:#64748B;font-family:Inter,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
html,body{background:#fff!important;color:var(--text)!important;font-family:Inter,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif!important}
h1,h2,h3,h4{color:var(--navy);letter-spacing:-.02em}a{color:#2563EB}
.card,section,.qr-panel{background:#fff!important;color:var(--text)!important;border:1px solid var(--border)!important;border-radius:8px!important;box-shadow:0 1px 3px rgba(15,23,42,.06)!important}
input,textarea,select{background:#fff!important;color:var(--text)!important;border:1px solid #CBD5E1!important;border-radius:8px!important;min-height:42px;padding:10px 12px!important;font:inherit}
label{display:block;font-size:13px;font-weight:600;color:#334155;margin:8px 0 4px}
button,.nav a,.tabs button{background:#fff;color:var(--navy);border:1px solid #CBD5E1;border-radius:8px;min-height:40px;font:inherit;font-size:14px;font-weight:600;box-shadow:none;transition:background .15s,border-color .15s,color .15s}
button.primary,.primary{background:#2563EB!important;border-color:#2563EB!important;color:#fff!important}
button.danger,.danger{background:#DC2626!important;border-color:#DC2626!important;color:#fff!important}
button:hover,.nav a:hover,.tabs button:hover{border-color:#94A3B8;background:#F8FAFC}
button.primary:hover,.primary:hover{background:#1D4ED8!important}
button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:3px solid rgba(37,99,235,.24);outline-offset:2px}
.nav a.active,.tabs button.active{background:#EFF6FF!important;color:#1D4ED8!important;border-color:#BFDBFE!important}
.muted,th{color:var(--muted)!important}
.dev-credit{color:#64748B!important;font-size:12px;padding:20px 8px;text-align:center}
.dev-credit a{color:#2563EB!important;text-decoration:none}
.tablewrap,.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;min-width:560px}
th,td{padding:12px;border-bottom:1px solid var(--border);text-align:left}
th{font-size:12px;font-weight:700;background:#F8FAFC}
.field-error{display:block;color:#DC2626;font-size:12px;margin:3px 0 8px}
.is-invalid{border-color:#DC2626!important}
button:disabled{opacity:.65;cursor:wait}
@media(max-width:767px){
 .tablewrap table,.scroll table{min-width:0;width:100%}
 .tablewrap tr:has(th),.scroll tr:has(th){display:none}
 .tablewrap tr:not(:has(th)),.scroll tr:not(:has(th)){display:block;background:#fff;border:1px solid var(--border);border-radius:8px;margin:10px 0;padding:6px}
 .tablewrap td,.scroll td{display:flex;justify-content:space-between;gap:12px;text-align:right;white-space:normal;overflow-wrap:anywhere}
 .tablewrap td:before,.scroll td:before{content:attr(data-label);font-weight:700;color:#64748B;text-align:left}
}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}

.image-preview-wrap{border:1px dashed #CBD5E1;border-radius:10px;padding:12px;margin:8px 0 14px;color:#64748B;font-size:12px}.image-preview{display:block;max-width:220px;max-height:220px;object-fit:contain;border-radius:8px;margin:4px 0 8px}.template-thumb{width:64px;height:64px;object-fit:cover;border-radius:8px;display:block;margin-bottom:8px}.template-row{padding:12px 0;border-bottom:1px solid #E2E8F0}.tabs button[data-tab="dashboard"] svg{color:#2563EB}.tabs button[data-tab="instances"] svg{color:#16A34A}.tabs button[data-tab="contacts"] svg{color:#9333EA}.tabs button[data-tab="campaigns"] svg{color:#EA5808}.tabs button[data-tab="templates"] svg{color:#DB2777}.tabs button[data-tab="webhooks"] svg{color:#0D9488}.client-admin-nav strong{display:none}.client-admin-content{padding-bottom:96px}@media(max-width:767px){.client-admin-content{padding-bottom:96px}.client-admin-nav>a{flex:1;text-align:center;min-width:0}.client-admin-nav>a:nth-child(n+3){display:none}}\n
/* PR #6 final UI regression guardrails */
.wrap:before{content:none!important;display:none!important}
.admin-brand{display:none!important}
#app{padding-bottom:96px!important}
#content:has(#campaignImageFile){padding-bottom:96px!important}
#content:has(#campaignImageFile) label{display:block;min-width:0;overflow-wrap:anywhere}
#content:has(#campaignImageFile) input:not([type=checkbox]),
#content:has(#campaignImageFile) select,
#content:has(#campaignImageFile) textarea{display:block;width:100%;max-width:100%;min-width:0;box-sizing:border-box}
#content:has(#campaignImageFile) input[type=file]{min-height:48px;padding:8px 10px!important;white-space:normal;overflow:visible}
#content:has(#campaignImageFile) textarea{min-height:120px;resize:vertical}
#content:has(#campaignImageFile) #template{width:100%;min-width:0;max-width:100%}
#content:has(#campaignImageFile) .sending-control{margin-top:18px!important;padding:16px!important;overflow:visible!important}
#content:has(#campaignImageFile) .sending-control label{display:block;margin:10px 0 6px}
#content:has(#campaignImageFile) .sending-control input[type=checkbox]{display:inline-block!important;width:auto!important;min-height:0!important;margin:0 8px 0 0!important;vertical-align:middle}
#content:has(#campaignImageFile) #campaignDelayCustom[hidden]{display:none!important}
@media(max-width:767px){
  .tabs button[data-tab="dashboard"],
  .tabs button[data-tab="instances"],
  .tabs button[data-tab="contacts"],
  .tabs button[data-tab="campaigns"]{display:flex!important;flex:1 1 0;min-width:0;justify-content:center;white-space:nowrap}
  .tabs button[data-tab="templates"],
  .tabs button[data-tab="webhooks"],
  .tabs button[data-tab="help"]{display:none!important}
}
/* PR #12: isolated client login presentation; authentication and dashboard behavior remain unchanged */
.wrap:has(#login:not(.hidden)){min-height:100svh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;padding:32px 16px;margin:0 auto}
.login{box-sizing:border-box;width:100%;max-width:440px;margin:0;padding:32px;border:1px solid #E2E8F0!important;border-radius:16px!important;box-shadow:0 12px 32px rgba(15,23,42,.08)!important}
.login-brand{display:flex;align-items:center;gap:10px;margin:0 0 24px;color:#0F172A;font-size:18px;font-weight:700;letter-spacing:-.02em}
.login-brand .whatsapp-logo{width:36px;height:36px;flex:0 0 36px}.login-brand .whatsapp-logo svg{width:36px;height:36px;display:block}
.login h2{margin:0 0 24px;font-size:28px;line-height:1.2;font-weight:650;letter-spacing:-.035em}
.login label{display:block;margin:0 0 6px;color:#334155;font-size:13px;font-weight:600}
.login input{display:block;width:100%;min-width:0;box-sizing:border-box;height:48px;min-height:48px;margin:0 0 16px;padding:0 14px!important;border:1px solid #CBD5E1!important;border-radius:9px!important;font:inherit}
.login input:focus{border-color:#2563EB!important;outline:3px solid rgba(37,99,235,.12);outline-offset:1px}
.login #loginBtn{display:block;width:100%;min-height:48px;height:48px;margin:4px 0 0;border:1px solid #2563EB;border-radius:9px;background:#2563EB;color:#fff;font-size:15px;font-weight:650}
.login #loginBtn:hover{background:#1D4ED8;border-color:#1D4ED8}
.login #loginError{margin:10px 0 0;color:#DC2626;font-size:13px}
.wrap:has(#login:not(.hidden)) .dev-credit{width:100%;max-width:440px;margin:0;padding:0 4px;color:#64748B;font-size:10px;line-height:1.5;text-align:center}
.wrap:has(#login:not(.hidden)) .dev-credit a{color:#2563EB}
@media(max-width:480px){.wrap:has(#login:not(.hidden)){padding:24px 16px;gap:18px}.login{padding:24px 20px}.login h2{font-size:26px;margin-bottom:22px}.login-brand{margin-bottom:22px}}
@media(min-width:768px){.wrap:has(#login:not(.hidden)){padding-top:48px;padding-bottom:48px}.login{padding:36px}}
@media(prefers-reduced-motion:reduce){.login *{transition:none!important}}
@media(max-width:480px){
body:has(#login:not(.hidden)) .wrap{box-sizing:border-box;width:100%;min-height:100svh;padding:20px 16px;gap:14px;overflow-x:hidden}
body:has(#login:not(.hidden)) .login{width:100%;max-width:440px;min-width:0;padding:22px 20px}
body:has(#login:not(.hidden)) .login input{width:100%;max-width:100%;min-width:0;box-sizing:border-box}
body:has(#login:not(.hidden)) .dev-credit{width:100%;max-width:440px;box-sizing:border-box}
}

.client-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 12px}
.client-header .brand{margin:0}
.client-username{color:#64748B;font-size:14px;font-weight:650;overflow-wrap:anywhere;text-align:right}
.connection-status{margin:0 0 14px}
.tabs #logout{margin-top:auto;align-self:stretch;display:inline-flex;align-items:center;justify-content:flex-start;gap:7px;min-height:40px;padding:8px 12px;color:#DC2626;background:#FEF2F2;border:1px solid #FECACA;border-radius:9px;font-size:13px;font-weight:650;white-space:nowrap}
.tabs #logout svg{width:16px;height:16px;margin:0;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.tabs #logout:hover{background:#FEE2E2;border-color:#FCA5A5}
@media(max-width:767px){.tabs{gap:2px;padding:6px}.tabs button[data-tab]{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-width:0;white-space:nowrap;overflow-wrap:normal;font-size:10px;line-height:1.1;padding:4px 0}.tabs button[data-tab] svg{width:16px;height:16px;margin:0;flex:0 0 auto}.tabs .more-menu summary{min-height:36px;padding:6px;font-size:11px}.tabs #logout{width:auto;align-self:center;margin-top:0;min-width:60px;flex:0 0 auto;justify-content:center;gap:3px;min-height:36px;padding:6px;font-size:10px}.tabs #logout svg{width:14px;height:14px;margin:0}.client-header{gap:8px}.client-header .brand{font-size:13px;gap:7px}.client-header .whatsapp-logo{width:30px;height:30px;flex-basis:30px}.client-header .whatsapp-logo svg{width:30px;height:30px}.client-username{font-size:12px}}
</style><main class="wrap"><div id="login" class="card login"><div class="login-brand" aria-label="Auto WhatsApp Sender">${whatsappLogoMarkup()}<span>Auto WhatsApp Sender</span></div><h2>Client Login</h2><label for="username">Username</label><input id="username" autocomplete="username" required maxlength="40"><label for="password">Password</label><input id="password" type="password" autocomplete="current-password" required maxlength="200"><label for="clientCode">Client Code</label><input id="clientCode" autocomplete="off" required maxlength="32"><button class="primary" id="loginBtn">Login</button><p id="loginError" role="alert"></p></div><div id="app" class="hidden"><header class="client-header"><div class="brand">${whatsappLogoMarkup()}Auto WhatsApp Sender</div><span id="tenantTitle" class="client-username">Client</span></header><div class="connection-status"><span id="connectionBadge" class="connection-badge" role="status">Checking WhatsApp connection</span></div><nav class="tabs"><button data-tab="dashboard" class="active"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/></svg> Dashboard</button><button data-tab="instances"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 8h8v8H8z"/></svg> Instance</button><button data-tab="contacts"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.2 2.4-5 6-5s6 1.8 6 5M17 8h4M19 6v4M17 15c2.5.2 4 1.8 4 4"/></svg> Contacts</button><button data-tab="campaigns"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 11 18-8-7 18-3-7-8-3Z"/><path d="m11 14 5-5"/></svg> Campaigns</button><button data-tab="templates"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM8 8h8M8 12h8M8 16h5"/></svg> Templates</button><button data-tab="webhooks"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="18" cy="18" r="2"/><path d="m8 11 8-4M8 13l8 4"/></svg> Webhooks</button><details class="more-menu"><summary aria-label="Open more options">More</summary><div class="more-menu-panel" aria-label="More options"><button type="button" data-more-tab="templates" data-more-action="templates">Templates</button><button type="button" data-more-tab="webhooks" data-more-action="webhooks">Webhooks</button><button type="button" data-more-action="help">Help &amp; Support</button><button type="button" data-more-action="logout">Log out</button></div></details><button type="button" id="logout" aria-label="Log out"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 17l5-5-5-5M15 12H3"/><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/></svg><span>Logout</span></button></nav><div id="msg"></div><div id="content"></div></div><footer class="dev-credit">Developed by Muhammad Shahzad | Need Help? WhatsApp: <a href="https://wa.me/923046093592" target="_blank" rel="noopener noreferrer">03046093592</a></footer></main><script src="/client-dashboard.js" defer></script></html>`;
  const clientPage=(_req,res)=>res.set('Cache-Control','no-store').type('html').send(clientHtml);
  app.get('/client',clientPage);app.get('/client/',clientPage);
  app.get('/client-dashboard.js',(_req,res)=>res.set('Cache-Control','no-store').type('application/javascript').send(clientDashboardScript));
  return {runClientCampaign,runContactImportWorker};
}
