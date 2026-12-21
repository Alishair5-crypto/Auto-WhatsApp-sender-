import express from 'express';
import { readFile } from 'node:fs/promises';
import {randomBytes,createHash,createHmac,scryptSync,timingSafeEqual} from 'node:crypto';
import {parseContactWorkbook,validateContactUpload,prepareContactImportBatch,normalizeBulkContactUpdate,summarizeContactImportWrite} from './contact-import.js';
import { whatsappLogoMarkup } from './whatsapp-logo.js';
import { imageMediaPayload } from './media.js';
import { poolWindowState, validatePoolTargets } from './pool-campaign-policy.js';

const hash=x=>createHash('sha256').update(String(x)).digest('hex');
const passHash=(p,s)=>scryptSync(String(p),s,64).toString('hex');
const safeEq=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y)};
const fail=(s,r,n)=>s.status(r).json({success:false,error:n});
const validName=x=>/^[A-Za-z0-9_-]{1,64}$/.test(String(x||''));

export function deriveCampaignStatus(storedStatus, summary) {
  const total=Number(summary?.total||0), failed=Number(summary?.failed||0), pending=Number(summary?.pending||0);
  if(total>0&&pending===0){if(failed===total)return 'failed';if(failed>0)return 'partial';return 'completed'}
  if(storedStatus==='sending'&&pending>0)return 'sending';
  return storedStatus;
}
export function campaignSummaryLateral(clientParam) {
  return `left join lateral (
    select
      (case when cardinality(c.contact_ids)>0 then cardinality(c.contact_ids)
        else (select count(*)::int from wa_contacts t where t.client_id=${clientParam} and t.opted_in=true) end)::int total,
      count(distinct m.contact_id) filter(where m.status in ('sent','delivered','read'))::int sent,
      count(distinct m.contact_id) filter(where m.status='failed')::int failed,
      count(distinct m.contact_id) filter(where m.status in ('delivered','read'))::int delivered,
      count(distinct m.contact_id) filter(where m.status='read')::int read,
      greatest((case when cardinality(c.contact_ids)>0 then cardinality(c.contact_ids)
        else (select count(*)::int from wa_contacts t where t.client_id=${clientParam} and t.opted_in=true) end)
        - count(distinct m.contact_id) filter(where m.status in ('sent','delivered','read','failed')),0)::int pending
    from wa_campaign_messages m where m.campaign_id=c.id and m.client_id=${clientParam}
  ) campaign_summary on true`;
}

export function readableEvolutionError(error){
  const keys=['message','error','reason','description','details','response'];
  const extract=(value,depth=0)=>{
    if(depth>4||value==null)return '';
    if(typeof value==='string'){
      const text=value.trim().replace(/[\r\n\t]+/g,' ').replace(/\s{2,}/g,' ');
      if(!text||/^\[object (?:Object|Array)\]$/i.test(text))return '';
      if((text.startsWith('{')&&text.endsWith('}'))||(text.startsWith('[')&&text.endsWith(']'))){try{return extract(JSON.parse(text),depth+1)}catch{return ''}}
      return text;
    }
    if(Array.isArray(value)){for(const item of value){const found=extract(item,depth+1);if(found)return found}return ''}
    if(typeof value==='object'){for(const key of keys){const found=extract(value[key],depth+1);if(found)return found}}
    return '';
  };
  for(const candidate of [error?.response?.data,error?.response,error?.data,error?.error,error?.message,error]){
    const reason=extract(candidate);if(reason)return reason.slice(0,200);
  }
  return 'Message could not be sent';
}

export async function registerClientDashboard(app,{pool,admin,decryptSecret,encryptSecret,startContactImportWorker=true}) {
  await pool.query(`
    create table if not exists wa_clients(
      id bigserial primary key, client_code text not null unique, username text not null unique,
      password_hash text not null, password_salt text not null, enabled boolean not null default true,
      instance_limit integer not null default 1 check(instance_limit between 1 and 100),
      created_at timestamptz not null default now()
    );
    alter table wa_clients add column if not exists instance_limit integer not null default 1;
    do language plpgsql 'begin
      if not exists(select 1 from pg_constraint where conname=''wa_clients_instance_limit_check'' and conrelid=''wa_clients''::regclass) then
        alter table wa_clients add constraint wa_clients_instance_limit_check check(instance_limit between 1 and 100);
      end if;
    end';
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
    alter table wa_campaign_messages add column if not exists failed_reason text;
    update wa_campaign_messages set failed_reason=null,details='{}'::jsonb where status in ('sent','delivered','read') and (failed_reason is not null or details is not null);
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

  // Pool campaign schema has one authoritative source: the repeat-safe SQL migration.
  const poolCampaignMigration = await readFile(new URL('../migrations/20261217_pool_campaign_phase1.sql', import.meta.url), 'utf8');
  await pool.query(poolCampaignMigration);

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
      if(typeof app.locals.syncEvolutionWebhook!=='function')throw new Error('Shared Evolution webhook sync service is unavailable');
      const diagnostic=await app.locals.syncEvolutionWebhook(name);
      if(!diagnostic.sha256Match)throw new Error('Evolution webhook token verification did not match PostgreSQL');
      await saveClientEvolutionWebhookState(name,clientId,true,['MESSAGES_UPSERT','MESSAGES_UPDATE','CONNECTION_UPDATE','SEND_MESSAGE'],null);
      return diagnostic;
    }catch(error){
      await saveClientEvolutionWebhookState(name,clientId,false,[],error.message).catch(saveError=>console.error('[WEBHOOK] Could not persist registration failure instance='+name,saveError));
      throw error;
    }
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
    if(path.startsWith('/message/sendMedia/')||path.startsWith('/message/sendText/')){
      const providerId=data?.key?.id||data?.data?.key?.id||null;
      const media=typeof body?.media==='string'?body.media:'';
      const mediaSource=!media?'none':/^https?:\/\//i.test(media)?'url':'base64';
      console.log('[EVOLUTION SEND] method='+method+' path='+path+' httpStatus='+up.status+
        ' providerIdPresent='+Boolean(providerId)+' mediatype='+String(body?.mediatype||'text')+
        ' mimetype='+String(body?.mimetype||'none')+' mediaSource='+mediaSource+
        ' mediaLength='+media.length+' captionPresent='+Boolean(body?.caption)+' fileName='+String(body?.fileName||'none'));
    }
    if(!up.ok){const detail=readableEvolutionError(data);throw Object.assign(new Error('Evolution HTTP '+up.status+': '+detail),{status:up.status});}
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
      c.instance_limit,coalesce(l.total_cap,500)::int campaign_total_cap,
      (select coalesce(sum(p.total_target),0)::int from wa_campaign_pools p where p.client_id=c.id) campaign_allocated,
      (select count(*)::int from wa_client_instances i where i.client_id=c.id) instances,
      (select count(*)::int from wa_contacts x where x.client_id=c.id) contacts,
      (select count(*)::int from wa_campaigns x where x.client_id=c.id) campaigns
      from wa_clients c left join wa_client_campaign_limits l on l.client_id=c.id order by c.created_at desc`);
    res.json({success:true,clients:q.rows});
  }catch(e){console.error(e);fail(res,500,'Could not list clients')}});
  adminRouter.post('/api/admin/clients',async(req,res)=>{try{
    const username=String(req.body?.username||'').trim().toLowerCase(),password=String(req.body?.password||''),code=String(req.body?.clientCode||'').trim().toUpperCase();
    if(!/^[a-z0-9_-]{3,40}$/.test(username)||password.length<12||password.length>200||!/^[A-Z0-9-]{4,32}$/.test(code))return fail(res,400,'Username: 3-40 letters/numbers; password: at least 12 characters; client code: 4-32 letters/numbers');
    const salt=randomBytes(16).toString('hex');
    const q=await pool.query('insert into wa_clients(client_code,username,password_hash,password_salt) values($1,$2,$3,$4) returning id,client_code,username,enabled,created_at',[code,username,passHash(password,salt),salt]);
    await pool.query('insert into wa_client_campaign_limits(client_id,total_cap) values($1,500) on conflict(client_id) do nothing',[q.rows[0].id]);
    res.status(201).json({success:true,client:q.rows[0]});
  }catch(e){if(e.code==='23505')return fail(res,409,'Username or client code already exists');console.error(e);fail(res,500,'Could not create client')}});
  adminRouter.patch('/api/admin/clients/:id/instance-limit',async(req,res)=>{try{
    const instanceLimit=req.body?.instanceLimit;
    if(!Number.isInteger(instanceLimit)||instanceLimit<1||instanceLimit>100)return fail(res,400,'Instance limit must be a whole number from 1 to 100');
    const q=await pool.query('update wa_clients set instance_limit=$1 where id=$2 returning id,username,client_code,instance_limit',[instanceLimit,req.params.id]);
    if(!q.rowCount)return fail(res,404,'Client not found');
    res.json({success:true,client:q.rows[0]});
  }catch(e){console.error(e);fail(res,500,'Could not update instance limit')}});
  adminRouter.patch('/api/admin/clients/:id/campaign-cap',async(req,res)=>{try{
    const totalCap=req.body?.totalCap;
    if(!Number.isInteger(totalCap)||totalCap<1||totalCap>1000000)return fail(res,400,'Campaign cap must be a whole number from 1 to 1,000,000');
    const exists=await pool.query('select id from wa_clients where id=$1',[req.params.id]);if(!exists.rowCount)return fail(res,404,'Client not found');
    const q=await pool.query(`insert into wa_client_campaign_limits(client_id,total_cap,updated_at) values($1,$2,now())
      on conflict(client_id) do update set total_cap=excluded.total_cap,updated_at=now() returning client_id,total_cap,updated_at`,[req.params.id,totalCap]);
    const used=await pool.query('select coalesce(sum(total_target),0)::int total from wa_campaign_pools where client_id=$1',[req.params.id]);
    res.json({success:true,limit:q.rows[0],allocated:Number(used.rows[0].total),overAllocated:Number(used.rows[0].total)>totalCap});
  }catch(e){console.error('Admin campaign cap update failed',e);fail(res,500,'Could not update campaign cap')}});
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
  const adminClientsScript = `(()=>{const eyeOn='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',eyeOff='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7s-3.6 7-10 7c-1.1 0-2.1-.2-3-.6"/></svg>';function attach(input){if(!input||input.dataset.eyeToggleReady==='1'||!input.parentElement)return;input.dataset.eyeToggleReady='1';input.type='password';input.style.paddingRight='44px';const host=input.parentElement;if(getComputedStyle(host).position==='static')host.style.position='relative';const b=document.createElement('button');b.type='button';b.className='password-eye-toggle';b.setAttribute('aria-label','Show password');b.setAttribute('aria-pressed','false');b.innerHTML=eyeOn;b.style.cssText='position:absolute;right:7px;top:50%;transform:translateY(-50%);width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;padding:5px;border:0;background:transparent;color:#64748b;cursor:pointer;z-index:2';const paint=()=>{const svg=b.querySelector('svg');if(svg)svg.style.cssText='width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round'};paint();b.addEventListener('click',()=>{const show=input.type==='password';input.type=show?'text':'password';b.setAttribute('aria-label',show?'Hide password':'Show password');b.setAttribute('aria-pressed',String(show));b.innerHTML=show?eyeOff:eyeOn;paint()});host.appendChild(b)}function labels(root=document){root.querySelectorAll('table').forEach(t=>{let h=[...t.querySelectorAll('thead th')].map(x=>x.textContent.trim());if(!h.length){const r=t.querySelector('tr');if(r)h=[...r.querySelectorAll('th')].map(x=>x.textContent.trim())}t.querySelectorAll('tbody tr').forEach(r=>[...r.children].forEach((c,i)=>{if(c.tagName==='TD'&&h[i]&&!c.dataset.label)c.dataset.label=h[i]}))})}function scan(root=document){root.querySelectorAll('input[type="password"]').forEach(attach);labels(root)}scan();new MutationObserver(()=>scan()).observe(document.documentElement,{childList:true,subtree:true})})();(()=>{const root=document.documentElement,key='dashboard-theme',store=window['local'+'Storage'];let mode='light';try{mode=store.getItem(key)==='dark'?'dark':'light'}catch{}root.dataset.theme=mode;const toggle=document.getElementById('themeToggle');if(toggle){const paint=()=>{toggle.textContent=root.dataset.theme==='dark'?'Light mode':'Dark mode';toggle.setAttribute('aria-pressed',String(root.dataset.theme==='dark'))};paint();toggle.addEventListener('click',()=>{mode=root.dataset.theme==='dark'?'light':'dark';root.dataset.theme=mode;try{store.setItem(key,mode)}catch{}paint()})}})();const $=id=>document.getElementById(id);let activeButton=null;function validateClientAdminAdd(e){const b=e.target.closest('button');if(!b||b.id!=='add')return;const root=b.closest('.card');let first=null;root.querySelectorAll('input[required]').forEach(el=>{let err=el.parentElement.querySelector('.field-error');if(!el.checkValidity()){if(!err){err=document.createElement('small');err.className='field-error';el.insertAdjacentElement('afterend',err)}err.textContent=el.validationMessage||'This field is required';el.classList.add('is-invalid');if(!first)first=el}else if(err){err.remove();el.classList.remove('is-invalid')}});if(first){e.preventDefault();e.stopImmediatePropagation();first.focus()}}document.addEventListener('click',e=>{validateClientAdminAdd(e)},true);document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b||b.id!=='add'||b.disabled)return;activeButton=b;b.disabled=true;b.classList.add('is-loading')},false);async function api(url,opts={}){const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);try{const r=await fetch(url,{credentials:'include',...opts,signal:controller.signal,headers:{'Content-Type':'application/json',...opts.headers}});const j=await r.json().catch(()=>({error:'Server Error, try again'}));if(!r.ok)throw Error(r.status===401?'Wrong Admin Key':(j.error||'Request failed'));return j}catch(e){if(e.name==='AbortError'||e instanceof TypeError)throw Error('Server Error, try again');throw e}finally{clearTimeout(timeout);if(activeButton){activeButton.disabled=false;activeButton.classList.remove('is-loading');activeButton=null}}}async function load(){const j=await api('/api/admin/clients');$('rows').innerHTML='<div class="table-tools"><input id="clientSearch" type="search" placeholder="Search clients" aria-label="Search clients"><select id="clientStatus" aria-label="Filter clients by status"><option value="">All statuses</option><option value="Enabled">Enabled</option><option value="Disabled">Disabled</option></select><span id="clientCount"></span><button type="button" id="clientPrev">Previous</button><button type="button" id="clientNext">Next</button></div><div class="scroll"><table><tr><th>Client</th><th>Code</th><th>Status</th><th>Instances</th><th>Instance limit</th><th>Pool cap (total)</th><th>Pool allocated</th><th>Contacts</th><th>Campaigns</th><th>Action</th></tr>'+((j.clients||[]).map(c=>'<tr><td>'+c.username+'</td><td>'+c.client_code+'</td><td><span class="status-pill '+(c.enabled?'active':'disabled')+'">'+(c.enabled?'Active':'Disabled')+'</span></td><td>'+c.instances+'</td><td><input type="number" min="1" max="100" step="1" value="'+c.instance_limit+'" data-instance-limit="'+c.id+'" aria-label="Instance limit for '+c.username+'" style="width:76px;min-height:34px"><button type="button" data-save-instance-limit="'+c.id+'">Save</button></td><td><input type="number" min="1" max="1000000" step="1" value="'+c.campaign_total_cap+'" data-campaign-cap="'+c.id+'" aria-label="Total pool campaign cap for '+c.username+'" style="width:92px;min-height:34px"><button type="button" data-save-campaign-cap="'+c.id+'">Save</button></td><td>'+c.campaign_allocated+'</td><td>'+c.contacts+'</td><td>'+c.campaigns+'</td><td><button data-id="'+c.id+'" data-enabled="'+(!c.enabled)+'">'+(c.enabled?'Disable':'Enable')+'</button></td></tr>').join('')||'<tr class="empty-state-row"><td colspan="10" class="empty-state">No clients yet. Create a client account to get started.</td></tr>')+'</table></div>';
const clientRows=[...$('rows').querySelectorAll('tr')].filter(r=>r.querySelector('td')&&!r.classList.contains('empty-state-row'));let clientPage=0;
const drawClients=()=>{const term=$('clientSearch').value.toLowerCase(),status=$('clientStatus').value,matched=clientRows.filter(r=>r.textContent.toLowerCase().includes(term)&&(!status||r.cells[2]?.textContent.trim()===status)),pages=Math.max(1,Math.ceil(matched.length/10));clientPage=Math.min(clientPage,pages-1);const visible=new Set(matched.slice(clientPage*10,(clientPage+1)*10));clientRows.forEach(r=>r.hidden=!visible.has(r));$('clientCount').textContent='Page '+(clientPage+1)+' of '+pages+' · '+matched.length+' clients';$('clientPrev').disabled=clientPage===0;$('clientNext').disabled=clientPage>=pages-1};
$('clientSearch').oninput=()=>{clientPage=0;drawClients()};$('clientStatus').onchange=()=>{clientPage=0;drawClients()};$('clientPrev').onclick=()=>{clientPage=Math.max(0,clientPage-1);drawClients()};$('clientNext').onclick=()=>{clientPage++;drawClients()};drawClients();
document.querySelectorAll('[data-id]').forEach(b=>b.onclick=async()=>{try{await api('/api/admin/clients/'+b.dataset.id,{method:'PATCH',body:JSON.stringify({enabled:b.dataset.enabled==='true'})});load()}catch(e){$('msg').textContent=e.message}});document.querySelectorAll('[data-save-campaign-cap]').forEach(b=>b.onclick=async()=>{const id=b.dataset.saveCampaignCap,input=document.querySelector('[data-campaign-cap="'+id+'"]'),value=Number(input?.value);b.disabled=true;try{const result=await api('/api/admin/clients/'+id+'/campaign-cap',{method:'PATCH',body:JSON.stringify({totalCap:value})});$('msg').textContent='Campaign cap updated. Allocated: '+result.allocated+(result.overAllocated?' (existing allocation exceeds new cap)':'');await load()}catch(e){$('msg').textContent=e.message;b.disabled=false}});document.querySelectorAll('[data-save-instance-limit]').forEach(b=>b.onclick=async()=>{const id=b.dataset.saveInstanceLimit,input=document.querySelector('[data-instance-limit="'+id+'"]'),value=Number(input?.value);b.disabled=true;try{await api('/api/admin/clients/'+id+'/instance-limit',{method:'PATCH',body:JSON.stringify({instanceLimit:value})});$('msg').textContent='Instance limit updated.';await load()}catch(e){$('msg').textContent=e.message;b.disabled=false}})}$('unlock').addEventListener('click',async e=>{e.preventDefault();e.stopPropagation();const b=$('unlock'),field=$('key'),adminKey=String(field.value||'').trim();if(!adminKey){$('msg').textContent='Enter Admin Key';field.focus();return}const oldErr=field.parentElement.querySelector('.field-error');if(oldErr)oldErr.remove();field.classList.remove('is-invalid');b.disabled=true;b.classList.add('is-loading');$('msg').textContent='Checking…';try{await api('/api/admin/login',{method:'POST',credentials:'include',body:JSON.stringify({adminKey})});$('key').value='';$('create').hidden=false;$('list').hidden=false;$('msg').textContent='Admin authenticated';await load()}catch(e){const message=e.message==='Wrong Admin Key'?'Wrong Admin Key':'Server Error, try again';$('msg').textContent=message;let err=field.parentElement.querySelector('.field-error');if(!err){err=document.createElement('small');err.className='field-error';field.insertAdjacentElement('afterend',err)}err.textContent=message;field.classList.add('is-invalid');field.focus()}finally{b.disabled=false;b.classList.remove('is-loading')}});$('add').onclick=async()=>{try{const j=await api('/api/admin/clients',{method:'POST',body:JSON.stringify({username:$('username').value,password:$('password').value,clientCode:$('code').value})});$('created').textContent='Created: '+j.client.username+' / '+j.client.client_code+' — give these credentials and the password to the client securely.';$('password').value='';load()}catch(e){$('created').textContent=e.message;const id=/password/i.test(e.message)?'password':/client code/i.test(e.message)?'code':'username',field=$(id);let err=field.parentElement.querySelector('.field-error');if(!err){err=document.createElement('small');err.className='field-error';field.insertAdjacentElement('afterend',err)}err.textContent=e.message;field.classList.add('is-invalid');field.focus()}};api('/api/admin/clients').then(()=>{$('create').hidden=false;$('list').hidden=false;$('msg').textContent='Admin session active';return load()}).catch(()=>{});`;
  const adminClientsPage=(_req,res)=>res.set('Cache-Control','no-store').set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'").type('html').send(`<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Client Administration</title><script src="/dashboard-theme.js"></script><style>
body{background:#fff!important;color:#0F172A!important}.client-admin-nav{position:fixed;inset:0 auto 0 0;width:224px;padding:24px 14px;background:#fff;border-right:1px solid #E2E8F0;display:flex;flex-direction:column;gap:8px;z-index:10}
.client-admin-nav strong{font-size:14px;letter-spacing:.1em;padding:4px 10px 22px;color:#0F172A}
.client-admin-nav>a{padding:11px 12px;border-radius:8px;color:#334155;text-decoration:none;font-size:14px;font-weight:600}
.client-admin-nav>a[aria-current],.client-admin-nav>a:hover{background:#EFF6FF;color:#1D4ED8}
.client-admin-nav .nav-support{margin-top:auto;padding:12px;color:#64748B;font-size:12px;border-top:1px solid #E2E8F0}
.client-admin-nav .nav-support a{color:#2563EB;font-weight:700;text-decoration:none}
.client-admin-content{margin-left:224px;max-width:1180px;padding:28px 32px 96px}.admin-brand{display:none!important;font-size:14px;font-weight:800;letter-spacing:.12em;color:#0F172A;margin:0 0 18px}
.dev-credit{color:#64748B!important;font-size:12px;text-align:center;padding:20px 8px}
.dev-credit a{color:#2563EB!important;text-decoration:none}
.client-admin-content button{border-radius:8px;background:#fff;color:#0F172A;border:1px solid #CBD5E1;min-height:42px;font:inherit;font-weight:600}
.client-admin-content button.primary{background:#2563EB;color:#fff;border-color:#2563EB}
.client-admin-content .field-error{color:#DC2626}
@media(max-width:767px){}

.client-admin-content h1{font-size:26px;margin:0 0 6px}
.client-admin-content .page-subtitle{color:#64748B;margin:0 0 24px}
.client-admin-content input{display:block;width:100%;max-width:560px;margin:8px 0 14px}
.client-admin-content .scroll{overflow:auto}
@media(max-width:767px){.client-admin-nav{inset:auto 0 0;width:100%;height:auto;padding:8px;flex-direction:row;overflow-x:auto;border-right:0;border-top:1px solid #E2E8F0}.client-admin-nav strong,.client-admin-nav .nav-support{display:none}.client-admin-nav>a{white-space:nowrap;min-width:max-content}.client-admin-content{margin:0;padding:18px 14px 96px}.client-admin-content h1{font-size:22px}}
body{background:#f4f7fb;color:#0f172a;font:16px/1.5 'Plus Jakarta Sans',Inter,system-ui;margin:0}.wrap{max-width:1000px;margin:auto;padding:24px}.card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:18px;margin:14px 0;box-shadow:0 1px 2px #0f172a0a}input{background:#fff;color:#0f172a;border:1px solid #cbd5e1;border-radius:8px;padding:12px;margin:5px}button{background:#f1f5f9;color:#0f172a;border:1px solid #cbd5e1;border-radius:8px;padding:10px 14px;margin:4px;min-height:44px;cursor:pointer}.primary{background:#0369a1;color:#fff;border-color:#0369a1}.field-error{display:block;color:#b91c1c;font-size:12px;margin:-4px 0 8px}.is-invalid{border-color:#dc2626!important}button:disabled{opacity:.6;cursor:wait}.is-loading:before{content:'';display:inline-block;width:13px;height:13px;margin-right:8px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;vertical-align:-2px;animation:spin .7s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:10px;border-bottom:1px solid #e2e8f0}.scroll{overflow:auto}small{color:#475569}.dev-credit{text-align:center;color:#9fb0c7;font-size:12px;padding:20px 8px}.dev-credit a{color:#9fe5c5;text-decoration:none}
  :root{color-scheme:light;--navy:#0f172a;--blue:#0369a1;--bg:#f4f7fb;--surface:#fff;--border:#e2e8f0;--text:#0f172a;--muted:#475569}
  body{background:var(--bg);color:var(--text);font:16px/1.5 'Plus Jakarta Sans',Inter,system-ui,sans-serif}
  .wrap{max-width:none;margin-left:244px;padding:28px 32px}
  .wrap:before{content:'AUTO WHATSAPP SENDER';position:fixed;left:24px;top:24px;font-size:14px;font-weight:800;letter-spacing:.12em;color:var(--navy)}
  .tabs{position:fixed;z-index:5;left:0;top:64px;bottom:0;width:220px;margin:0;padding:18px 12px;display:flex;flex-direction:column;align-items:stretch;gap:6px;background:#fff;border-right:1px solid var(--border)}
  .tabs button{width:100%;min-height:46px;text-align:left;justify-content:flex-start;background:transparent;color:#334155;border:0;border-radius:9px;font:inherit;font-size:14px;font-weight:600}
  .tabs button.active,.tabs button:hover{background:#e0f2fe;color:#075985}
  .card,section{background:var(--surface);border:1px solid var(--border);border-radius:14px;box-shadow:0 1px 2px #0f172a0a}
  input,textarea,select{background:#fff;color:var(--text);border:1px solid #cbd5e1;border-radius:9px;min-height:44px;font:inherit}
  button{min-height:44px;background:#f1f5f9;color:var(--navy);border:1px solid #cbd5e1;border-radius:9px;font:inherit;font-size:14px;font-weight:600;transition:background .18s,border-color .18s}
  button.primary{background:var(--blue);border-color:var(--blue);color:#fff}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}.metric{font-size:26px;font-weight:800}.muted{color:var(--muted)}.connection-badge{display:inline-flex;padding:5px 9px;border-radius:999px;background:#fee2e2;color:#991b1b;font-size:12px;font-weight:700}.connection-badge[data-state="connected"]{background:#dcfce7;color:#166534}.qr-panel{max-width:440px;margin:18px auto;padding:20px;border:1px solid var(--border);border-radius:14px;background:#fff;text-align:center}.qr{width:min(100%,300px);max-width:300px;aspect-ratio:1;object-fit:contain}.qr-error{padding:28px;color:#b91c1c;background:#fef2f2;border-radius:10px}.qr-panel .status[data-state="close"]{background:#fee2e2;color:#991b1b}.qr-panel .status[data-state="open"]{background:#dcfce7;color:#166534}.template-row{padding:14px 0;border-bottom:1px solid var(--border)}
  #msg{padding:10px 12px;border-radius:8px;color:#92400e;background:#fffbeb}
  button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:3px solid #38bdf8;outline-offset:2px}.loading{min-height:120px;display:flex;align-items:center;justify-content:center;gap:12px;color:var(--muted)}.loading:before{content:'';width:18px;height:18px;border:2px solid #cbd5e1;border-top-color:var(--blue);border-radius:50%;animation:spin .8s linear infinite}.error-state{display:flex;align-items:center;justify-content:space-between;gap:12px;color:#991b1b;background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:16px}@keyframes spin{to{transform:rotate(360deg)}}.table-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0}.table-tools input{flex:1;min-width:160px;margin:0}.table-tools button{min-width:84px}.table-tools span{font-size:12px;color:var(--muted)}.table-tools button:disabled{opacity:.45;cursor:not-allowed}
  @media(max-width:767px){.tablewrap table{min-width:0}.tablewrap tr:has(th){display:none}.tablewrap table,.tablewrap tbody{display:block}.tablewrap tr:not(:has(th)){display:block;background:#fff;border:1px solid var(--border);border-radius:12px;margin:10px 0;padding:6px}.tablewrap td{display:flex;justify-content:space-between;gap:12px;text-align:right;white-space:normal}.tablewrap td:before{content:attr(data-label);font-weight:700;color:var(--muted);text-align:left}.scroll table{min-width:0}.scroll tr:has(th){display:none}.scroll table,.scroll tbody{display:block}.scroll tr:not(:has(th)){display:block;background:#fff;border:1px solid var(--border);border-radius:12px;margin:10px 0;padding:6px}.scroll td{display:flex;justify-content:space-between;gap:12px;text-align:right;white-space:normal}.scroll td:before{content:attr(data-label);font-weight:700;color:var(--muted);text-align:left}.wrap{margin:0;padding:84px 14px 90px}.wrap:before{position:absolute;left:16px;top:18px}.tabs{top:auto;bottom:0;width:100%;height:auto;position:fixed;left:0;right:0;flex-direction:row;overflow-x:auto;padding:8px;background:#fff;border-top:1px solid var(--border);border-right:0}.tabs button{min-width:92px;white-space:nowrap;justify-content:center;padding:9px 10px}.dev-credit{padding-bottom:10px}.card,section{padding:14px}}
  @media(min-width:768px) and (max-width:1023px){.wrap{margin-left:204px;padding:24px}.tabs{width:188px}}
  @media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition:none!important;animation:none!important}}
</style><style>
:root{color-scheme:light;--admin-bg:#F8FAFC;--admin-card:#fff;--admin-text:#0F172A;--admin-border:#E2E8F0;--admin-input:#fff}
html,body{background:var(--admin-bg)!important;color:var(--admin-text)!important}
.client-admin-content{margin:0 auto;max-width:1180px;padding-top:76px!important;padding-bottom:104px!important}
.admin-page-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 22px;margin:0 0 22px;border-radius:12px;background:#fff;color:#0F172A;border:1px solid #E2E8F0}
.admin-page-head h1{color:#0F172A!important;margin:0!important}.admin-page-head .page-subtitle{color:#475569!important;margin:4px 0 0!important}
.theme-toggle{flex:0 0 auto;background:#F8FAFC!important;color:#0F172A!important;border:1px solid #CBD5E1!important;border-radius:8px;padding:9px 12px;min-height:40px;font:inherit;font-weight:600;cursor:pointer}
.client-admin-content .card,.client-admin-content section{background:var(--admin-card)!important;color:var(--admin-text)!important;border-color:var(--admin-border)!important}
.client-admin-content h3,.client-admin-content label{color:var(--admin-text)}
.client-admin-content input,.client-admin-content select,.client-admin-content textarea{background:var(--admin-input)!important;color:var(--admin-text)!important;border-color:var(--admin-border)!important}
.client-admin-content button#unlock,.client-admin-content button.primary{background:linear-gradient(110deg,#25D366,#128C7E)!important;color:#fff!important;border:0!important}
.admin-switch-nav{position:fixed;z-index:30;left:0;right:0;bottom:0;display:flex;justify-content:center;gap:8px;padding:10px 16px calc(10px + env(safe-area-inset-bottom));background:var(--admin-card);border-top:1px solid var(--admin-border);box-shadow:0 -4px 18px rgba(17,27,33,.08)}
.admin-switch-nav a{display:flex;align-items:center;justify-content:center;min-height:42px;min-width:170px;padding:9px 18px;border-radius:8px;text-decoration:none;font-size:14px;font-weight:700;color:#667781;background:transparent}
.admin-switch-nav a[aria-current="page"]{background:#2563EB;color:#fff}.admin-switch-nav a:hover{background:#EFF6FF;color:#1D4ED8}
@media(max-width:767px){.client-admin-content{padding:70px 14px 112px!important}.admin-page-head{align-items:flex-start;padding:14px;gap:8px}.admin-page-head h1{font-size:20px!important}.theme-toggle{font-size:12px;padding:8px}.admin-switch-nav{gap:6px;padding:8px 10px calc(8px + env(safe-area-inset-bottom))}.admin-switch-nav a{flex:1;min-width:0;padding:8px 6px;font-size:12px}}
html[data-theme="dark"]{color-scheme:dark;--admin-bg:#0B1220;--admin-card:#111C2E;--admin-text:#F1F5F9;--admin-border:#334155;--admin-input:#0B1220}
html[data-theme="dark"],html[data-theme="dark"] body{background:#0B1220!important;color:#F1F5F9!important}
html[data-theme="dark"] .admin-page-head{background:#111C2E!important;color:#F1F5F9!important;border-color:#334155!important}
html[data-theme="dark"] .admin-page-head h1,html[data-theme="dark"] .admin-page-head .page-subtitle{color:#F1F5F9!important}
html[data-theme="dark"] .theme-toggle{background:#1E293B!important;color:#F1F5F9!important;border-color:#475569!important}
html[data-theme="dark"] .client-admin-content .card,html[data-theme="dark"] .client-admin-content section{background:#111C2E!important;color:#F1F5F9!important;border-color:#334155!important}
html[data-theme="dark"] .client-admin-content h3,html[data-theme="dark"] .client-admin-content label,html[data-theme="dark"] .client-admin-content .page-subtitle{color:#F1F5F9!important}
html[data-theme="dark"] .client-admin-content input,html[data-theme="dark"] .client-admin-content select,html[data-theme="dark"] .client-admin-content textarea{background:#0B1220!important;color:#F1F5F9!important;border-color:#475569!important}
html[data-theme="dark"] .admin-switch-nav{background:#111C2E;border-color:#334155}html[data-theme="dark"] .admin-switch-nav a{color:#CBD5E1}html[data-theme="dark"] .admin-switch-nav a[aria-current="page"]{background:#1D4ED8;color:#fff}html[data-theme="dark"] .admin-switch-nav a:hover{background:#1E293B;color:#F1F5F9}
html[data-theme="dark"] .dev-credit{color:#AEBAC1!important}html[data-theme="dark"] .dev-credit a{color:#25D366!important}
/* Tablet-width Client Administration: replace the ten-column table with readable cards. */
@media (min-width:768px) and (max-width:1100px){
  .client-admin-content{box-sizing:border-box;width:auto!important;max-width:none!important;margin-left:244px!important;margin-right:0!important;padding-left:22px!important;padding-right:22px!important}
  .client-admin-content .scroll{max-width:100%;overflow:visible}
  .client-admin-content .scroll table,.client-admin-content .scroll tbody{display:block;width:100%;min-width:0;table-layout:fixed}
  .client-admin-content .scroll tr:has(th){display:none}
  .client-admin-content .scroll tr:not(:has(th)){display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 14px;margin:12px 0;padding:12px;border:1px solid var(--admin-border);border-radius:12px;background:var(--admin-card)}
  .client-admin-content .scroll td{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;max-width:100%;padding:9px 4px;overflow-wrap:anywhere;white-space:normal}
  .client-admin-content .scroll td:before{flex:0 0 auto;font-size:11px;font-weight:700;color:#64748B}
  .client-admin-content .scroll td:nth-child(1){grid-column:1/-1;font-size:16px;font-weight:700}
  .client-admin-content .scroll td:nth-child(1):before{content:"Client"}
  .client-admin-content .scroll td:nth-child(2):before{content:"Code"}
  .client-admin-content .scroll td:nth-child(3):before{content:"Status"}
  .client-admin-content .scroll td:nth-child(4):before{content:"Instances"}
  .client-admin-content .scroll td:nth-child(5):before{content:"Instance limit"}
  .client-admin-content .scroll td:nth-child(6):before{content:"Pool cap"}
  .client-admin-content .scroll td:nth-child(7):before{content:"Pool allocated"}
  .client-admin-content .scroll td:nth-child(8):before{content:"Contacts"}
  .client-admin-content .scroll td:nth-child(9):before{content:"Campaigns"}
  .client-admin-content .scroll td:nth-child(10){grid-column:1/-1;justify-content:flex-end}
  .client-admin-content .scroll td:nth-child(10):before{content:"Account action";margin-right:auto}
  .client-admin-content .scroll td input{box-sizing:border-box;width:76px!important;min-width:0;max-width:100%;margin:0}
  .client-admin-content .scroll td button{min-height:34px;padding:6px 10px;margin:0}
  .client-admin-content .scroll .empty-state-row{display:block}
  .client-admin-content .scroll .empty-state-row td{display:block}
  .client-admin-content .scroll .empty-state-row td:before{content:none}
}
@media (min-width:768px) and (max-width:1023px){.client-admin-content{margin-left:204px!important}}
</style><link rel="stylesheet" href="/dashboard-theme.css"><main class="client-admin-content"><nav class="admin-switch-nav" aria-label="Admin navigation"><a href="/dashboard"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/></svg>Admin dashboard</a><a href="/admin/clients" aria-current="page"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.2 2.4-5 6-5s6 1.8 6 5M17 8h4M19 6v4"/></svg>Client administration</a></nav><div class="admin-brand">AUTO WHATSAPP SENDER</div><header class="admin-page-head"><div><h1>Client Administration</h1><p class="page-subtitle">Manage client access and workspace accounts.</p></div><button type="button" id="themeToggle" class="theme-toggle" aria-label="Toggle colour theme">Dark mode</button></header><section class="card"><h3>Admin authentication</h3><input id="key" type="password" required autocomplete="current-password" placeholder="Existing Admin Key"><button id="unlock">Unlock</button><p id="msg"></p></section><section class="card" id="create" hidden><h3>Create client account</h3><input id="username" placeholder="Username e.g. ahmed123" required maxlength="40"><input id="password" type="password" placeholder="Password (minimum 12 characters)" required minlength="12" maxlength="200"><input id="code" placeholder="Client code e.g. AHMED-01" required maxlength="32"><button class="primary" id="add">Create client</button><p id="created"></p></section><section class="card" id="list" hidden><h3>All clients</h3><div id="rows"></div></section><footer class="dev-credit">Developed by Muhammad Shahzad | Need Help? WhatsApp: <a href="https://wa.me/923046093592" target="_blank" rel="noopener noreferrer">03046093592</a></footer></main><script src="/admin-clients.js" defer></script></html>`);
  app.get('/admin-clients-theme.js',(_req,res)=>res.set('Cache-Control','no-store').type('application/javascript').send("(()=>{const root=document.documentElement,store=window['local'+'Storage'];try{root.dataset.theme=store.getItem('admin-dashboard-theme')==='dark'?'dark':'light'}catch{root.dataset.theme='light'}})()"));
  app.get('/admin-clients.js',(_req,res)=>res.set('Cache-Control','no-store').type('application/javascript').send(adminClientsScript));
  app.get('/favicon.ico',(_req,res)=>res.status(204).end());
  app.get('/admin/clients',adminClientsPage);
  app.use(adminRouter);

  app.post('/api/client/login',async(req,res)=>{try{
    const username=String(req.body?.username||'').trim().toLowerCase(),password=String(req.body?.password||''),code=String(req.body?.clientCode||'').trim().toUpperCase();
    if(!username||!password||!code||username.length>40||password.length>200||code.length>32)return fail(res,400,'Username, password and client code are required (maximum lengths: 40, 200 and 32 characters)');
    const lock=await pool.query('select locked_until from wa_client_login_attempts where username=$1 and client_code=$2 and locked_until>now()',[username,code]);
    if(lock.rowCount)return res.status(429).json({success:false,error:'Too many failed attempts. Try again in 15 minutes.',lockedUntil:lock.rows[0].locked_until});
    const q=await pool.query('select * from wa_clients where username=$1 and client_code=$2',[username,code]),c=q.rows[0];
    if(!c||!c.enabled||!safeEq(passHash(password,c.password_salt),c.password_hash)){
      const attempt=await pool.query(`insert into wa_client_login_attempts(username,client_code,failed_attempts,locked_until,updated_at)
        values($1,$2,1,null,now())
        on conflict(username,client_code) do update set
          failed_attempts=case when wa_client_login_attempts.locked_until is not null and wa_client_login_attempts.locked_until<=now() then 1 else wa_client_login_attempts.failed_attempts+1 end,
          locked_until=case when (case when wa_client_login_attempts.locked_until is not null and wa_client_login_attempts.locked_until<=now() then 1 else wa_client_login_attempts.failed_attempts+1 end)>=5 then now()+interval '15 minutes' else null end,
          updated_at=now()
        returning failed_attempts,locked_until`,[username,code]);
      if(Number(attempt.rows[0]?.failed_attempts)>=5)return res.status(429).json({success:false,error:'Five failed attempts. Account locked for 15 minutes.',lockedUntil:attempt.rows[0].locked_until});
      return fail(res,401,'Invalid client credentials or account disabled');
    }
    await pool.query('delete from wa_client_login_attempts where username=$1 and client_code=$2',[username,code]);
    const token=randomBytes(32).toString('base64url');
    await pool.query('insert into wa_client_sessions(token_hash,client_id,expires_at) values($1,$2,now()+interval \'12 hours\')',[hash(token),c.id]);
    res.json({success:true,token,client:{username:c.username,clientCode:c.client_code},expiresIn:43200});
  }catch(e){console.error(e);fail(res,500,'Client login failed')}});
  app.post('/api/client/logout',clientAuth,async(req,res)=>{await pool.query('delete from wa_client_sessions where token_hash=$1',[hash(String(req.headers.authorization||'').replace(/^Bearer\s+/i,''))]);res.json({success:true})});

  const cr=express.Router();cr.use('/api/client',clientAuth);
  // New pool-campaign API. It does not call or modify the legacy campaign sender.
  cr.get('/api/client/pool-campaign-settings',async(req,res)=>{try{
    const cap=await pool.query('select total_cap from wa_client_campaign_limits where client_id=$1',[req.client.id]);
    const allocated=await pool.query('select coalesce(sum(total_target),0)::int total from wa_campaign_pools where client_id=$1',[req.client.id]);
    const totalCap=Number(cap.rows[0]?.total_cap||500),used=Number(allocated.rows[0]?.total||0);
    res.json({success:true,totalCap,allocated:used,available:Math.max(0,totalCap-used),timezone:'Asia/Karachi',windowStart:'09:00',windowEnd:'18:00'});
  }catch(e){console.error('Pool campaign settings failed',e);fail(res,500,'Could not load pool campaign settings')}});
  cr.post('/api/client/pool-campaigns',async(req,res)=>{
    const db=typeof pool.connect==='function'?await pool.connect():pool;let transaction=false;
    try{
      const name=String(req.body?.name||'Pool campaign').trim().slice(0,120);
      const totalTarget=Number(req.body?.totalTarget),dailyTarget=Number(req.body?.dailyTarget);
      if(!Number.isSafeInteger(totalTarget)||!Number.isSafeInteger(dailyTarget))return fail(res,400,'Total and daily targets must be whole numbers');
      await db.query('begin');transaction=true;
      await db.query('insert into wa_client_campaign_limits(client_id,total_cap) values($1,500) on conflict(client_id) do nothing',[req.client.id]);
      const cap=await db.query('select total_cap from wa_client_campaign_limits where client_id=$1 for update',[req.client.id]);
      const used=await db.query('select coalesce(sum(total_target),0)::int total from wa_campaign_pools where client_id=$1',[req.client.id]);
      const error=validatePoolTargets({totalTarget,dailyTarget,cap:Number(cap.rows[0].total_cap),allocated:Number(used.rows[0].total)});
      if(error){await db.query('rollback');transaction=false;return fail(res,409,error)}
      const window=poolWindowState(new Date());
      const created=await db.query(`insert into wa_campaign_pools(client_id,name,total_target,daily_target,status,next_run_at)
        values($1,$2,$3,$4,'queued',$5) returning id,name,total_target,daily_target,status,cursor_position,next_run_at,timezone,window_start,window_end,created_at`,
        [req.client.id,name,totalTarget,dailyTarget,window.nextRunAt]);
      await db.query('commit');transaction=false;
      res.status(201).json({success:true,campaign:created.rows[0],cap:{total:Number(cap.rows[0].total_cap),allocated:Number(used.rows[0].total)+totalTarget,remaining:Number(cap.rows[0].total_cap)-Number(used.rows[0].total)-totalTarget},queuedUntil:window.nextRunAt,windowOpen:window.inside});
    }catch(e){if(transaction)await db.query('rollback').catch(()=>{});console.error('Pool campaign create failed',e);fail(res,500,'Could not create pool campaign')}finally{if(db!==pool)db.release()}
  });
  cr.get('/api/client/pool-campaigns',async(req,res)=>{try{
    const q=await pool.query('select id,name,total_target,daily_target,status,cursor_position,next_run_at,timezone,window_start,window_end,created_at from wa_campaign_pools where client_id=$1 order by created_at desc limit 100',[req.client.id]);
    res.json({success:true,campaigns:q.rows});
  }catch(e){console.error('Pool campaign list failed',e);fail(res,500,'Could not load pool campaigns')}});


  cr.use((req,res,next)=>{const started=process.hrtime.bigint();res.on('finish',()=>console.log('[PERF] '+req.method+' '+req.path+' '+(Number(process.hrtime.bigint()-started)/1e6).toFixed(1)+'ms status='+res.statusCode));next()});
  const dashboardStatsCache=new Map();
  cr.get('/api/client/dashboard-stats',async(req,res)=>{try{const key=String(req.client.id),hit=dashboardStatsCache.get(key);if(hit&&hit.until>Date.now())return res.json({...hit.data,cached:true});const [contacts,campaigns]=await Promise.all([pool.query('select count(*)::int total from wa_contacts where client_id=$1',[req.client.id]),pool.query('select count(*)::int total from wa_campaigns where client_id=$1',[req.client.id]),]);const recent=await pool.query('select id,name,status,created_at from wa_campaigns where client_id=$1 order by created_at desc limit 5',[req.client.id]);const data={success:true,totalContacts:contacts.rows[0].total,totalCampaigns:campaigns.rows[0].total,recentCampaigns:recent.rows};dashboardStatsCache.set(key,{data,until:Date.now()+10000});res.json({...data,cached:false})}catch(error){console.error('Dashboard stats failed',error);fail(res,500,'Could not load dashboard stats')}});
  cr.get('/api/client/me',(req,res)=>res.json({success:true,client:{username:req.client.username,clientCode:req.client.code}}));
  cr.use('/api/client/webhooks',(req,res,next)=>{res.set('Cache-Control','no-store');next()});
  cr.use('/api/client/evolution-webhook',(req,res,next)=>{res.set('Cache-Control','no-store');next()});
  const webhookEvents=['messages.upsert','messages.update','connection.update','presence.update','message.sent','message.failed','campaign.completed'];
  const validWebhookUrl=value=>{try{const u=new URL(String(value||''));return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!['localhost','127.0.0.1','::1'].includes(u.hostname)&&!/^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname)}catch{return false}};
  async function deliverTenantEvent(clientId,event,data){
    const hooks=await pool.query('select id,url,secret_encrypted from wa_client_webhooks where client_id=$1 and enabled=true and $2=any(events)',[clientId,event]);
    for(const hook of hooks.rows){
      let status='failed',responseStatus=null,responseBody='';
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);
      try{
        const payload=JSON.stringify({id:randomBytes(8).toString('hex'),event,createdAt:new Date().toISOString(),data});
        const secret=hook.secret_encrypted&&decryptSecret?decryptSecret(hook.secret_encrypted):'';
        const signature=secret?createHmac('sha256',secret).update(payload).digest('hex'):'';
        const upstream=await fetch(hook.url,{method:'POST',headers:{'Content-Type':'application/json','User-Agent':'SlimSmart-Webhook/1.0',...(signature?{'X-Webhook-Signature':'sha256='+signature}:{})},body:payload,signal:controller.signal});
        responseStatus=upstream.status;responseBody=(await upstream.text()).slice(0,1000);status=upstream.ok?'success':'failed';
      }catch(e){responseBody=String(e.name==='AbortError'?'Request timed out':e.message||'Delivery failed').slice(0,1000)}
      finally{clearTimeout(timeout)}
      await pool.query('insert into wa_client_webhook_deliveries(webhook_id,client_id,event,status,response_status,response_body) values($1,$2,$3,$4,$5,$6)',[hook.id,clientId,event,status,responseStatus,responseBody]).catch(e=>console.error('Webhook delivery log failed',e));
    }
  }
  cr.post('/api/client/evolution-webhook/:instance/retry',async(req,res)=>{try{
    const name=String(req.params.instance||'');
    const own=await pool.query('select instance_name from wa_client_instances where instance_name=$1 and client_id=$2',[name,req.client.id]);
    if(!own.rowCount)return fail(res,404,'WhatsApp instance not found');
    const result=await ensureClientEvolutionWebhook(name,req.client.id);
    console.log('Evolution webhook registration SUCCESS instance='+name+' events='+result.events.join(','));
    res.json({success:true,status:'Active',events:result.events,providerResponse:result.providerResponse});
  }catch(error){
    const reason=String(error.message||'Unknown Evolution registration error').slice(0,300);
    console.error('Evolution webhook registration FAILED instance='+String(req.params.instance||'')+' reason='+reason);
    fail(res,error.status||502,'Evolution webhook registration failed: '+reason);
  }});
  cr.get('/api/client/evolution-webhook',async(req,res)=>{try{
    const instances=await pool.query('select instance_name from wa_client_instances where client_id=$1 order by created_at desc',[req.client.id]);
    const last=await pool.query('select instance_name,last_delivery_at last_delivery from wa_client_instance_webhooks where client_id=$1',[req.client.id]);
    const lastByInstance=new Map(last.rows.map(row=>[row.instance_name,row.last_delivery]));
    const callbacks=await Promise.all(instances.rows.map(async row=>{
      const name=row.instance_name;
      try{
        const provider=await evolution('/webhook/find/'+encodeURIComponent(name));
        const config=provider?.webhook||provider?.data?.webhook||provider?.data||provider;
        const rawUrl=String(config?.url||'');
        const parsed=rawUrl?new URL(rawUrl):null;
        if(parsed&&parsed.searchParams.has('token'))parsed.searchParams.set('token','****');
        const events=Array.isArray(config?.events)?config.events.map(String):[];
        const expected=['MESSAGES_UPDATE','MESSAGES_UPSERT','CONNECTION_UPDATE','PRESENCE_UPDATE','SEND_MESSAGE'];
        const active=config?.enabled===true&&rawUrl.includes('/api/evolution/webhook')&&expected.every(event=>events.includes(event));
        return {instance:name,url:parsed?parsed.toString():'Not configured',events,status:active?'Active':'Inactive',lastDelivery:lastByInstance.get(name)||null,error:null};
      }catch(error){return {instance:name,url:'Unavailable',events:[],status:'Inactive',lastDelivery:lastByInstance.get(name)||null,error:String(error.message||'Could not inspect Evolution webhook').slice(0,240)}}
    }));
    res.json({success:true,callbacks,requiredEvents:['MESSAGES_UPSERT','MESSAGES_UPDATE','CONNECTION_UPDATE','PRESENCE_UPDATE','SEND_MESSAGE']});
  }catch(error){console.error('Client Evolution webhook status failed',error);fail(res,500,'Could not load Evolution webhook status')}});
  cr.get('/api/client/webhooks',async(req,res)=>{try{
    console.log('[WEBHOOK] list requested clientId='+req.client.id);
    const q=await pool.query(`select w.id,w.url,w.events,w.enabled,w.created_at,w.updated_at,
      (select d.status from wa_client_webhook_deliveries d where d.webhook_id=w.id and d.client_id=$1 order by d.created_at desc limit 1) last_status,
      (select d.created_at from wa_client_webhook_deliveries d where d.webhook_id=w.id and d.client_id=$1 order by d.created_at desc limit 1) last_delivery
      from wa_client_webhooks w where w.client_id=$1 order by w.created_at desc`,[req.client.id]);
    console.log('[WEBHOOK] list returned clientId='+req.client.id+' count='+q.rows.length);
    res.json({success:true,webhooks:q.rows,events:webhookEvents});
  }catch(e){console.error('[WEBHOOK] list failed clientId='+req.client?.id,e);fail(res,500,'Could not load webhooks')}});
  cr.post('/api/client/webhooks',async(req,res)=>{try{
    const url=String(req.body?.url||'').trim(),events=Array.isArray(req.body?.events)?[...new Set(req.body.events.map(String))]:[],enabled=(req.body?.active!==undefined?req.body.active!==false:req.body?.enabled!==false),secret=String(req.body?.secret||'');
    console.log('[WEBHOOK] create requested clientId='+req.client.id);
    if(!validWebhookUrl(url))return fail(res,400,'Webhook URL must be a public HTTPS URL');
    if(!events.length||events.some(x=>!webhookEvents.includes(x)))return fail(res,400,'Select one or more supported events');
    if(secret.length>500)return fail(res,400,'Webhook secret must be 500 characters or fewer');
    if(secret&&!encryptSecret)return fail(res,503,'Webhook secret encryption is not configured');
    const secretEncrypted=secret?encryptSecret(secret):null;
    const q=await pool.query('insert into wa_client_webhooks(client_id,url,events,enabled,secret_encrypted) values($1,$2,$3,$4,$5) returning id,url,events,enabled,created_at,updated_at',[req.client.id,url,events,enabled,secretEncrypted]);
    console.log('[WEBHOOK] created id='+q.rows[0]?.id+' clientId='+req.client.id);
    res.status(201).json({success:true,webhook:q.rows[0]});
  }catch(e){console.error('[WEBHOOK] create failed clientId='+req.client?.id+' error='+String(e.message||e));fail(res,500,'Could not create webhook: '+String(e.message||'Database error').slice(0,240))}});
  cr.patch('/api/client/webhooks/:id',async(req,res)=>{try{
    const url=String(req.body?.url||'').trim(),events=Array.isArray(req.body?.events)?[...new Set(req.body.events.map(String))]:[],enabled=(req.body?.active!==undefined?req.body.active!==false:req.body?.enabled!==false),secret=String(req.body?.secret||''),clearSecret=req.body?.clearSecret===true;
    if(!validWebhookUrl(url))return fail(res,400,'Webhook URL must be a public HTTPS URL');
    if(!events.length||events.some(x=>!webhookEvents.includes(x)))return fail(res,400,'Select one or more supported events');
    if(secret.length>500)return fail(res,400,'Webhook secret must be 500 characters or fewer');
    if(secret&&!encryptSecret)return fail(res,503,'Webhook secret encryption is not configured');
    const secretEncrypted=secret?encryptSecret(secret):null;
    const q=await pool.query('update wa_client_webhooks set url=$1,events=$2,enabled=$3,secret_encrypted=case when $4::boolean then null when $5::text is not null then $5 else secret_encrypted end,updated_at=now() where id=$6 and client_id=$7 returning id,url,events,enabled,created_at,updated_at',[url,events,enabled,clearSecret,secretEncrypted,req.params.id,req.client.id]);
    if(!q.rowCount)return fail(res,404,'Webhook not found');
    console.log('[WEBHOOK] updated id='+req.params.id+' clientId='+req.client.id);
    res.json({success:true,webhook:q.rows[0]});
  }catch(e){console.error('[WEBHOOK] update failed clientId='+req.client?.id+' error='+String(e.message||e));fail(res,500,'Could not update webhook: '+String(e.message||'Database error').slice(0,240))}});
  cr.delete('/api/client/webhooks/:id',async(req,res)=>{try{
    console.log('[WEBHOOK] delete requested id='+req.params.id+' clientId='+req.client.id);
    const q=await pool.query('delete from wa_client_webhooks where id=$1 and client_id=$2 returning id',[req.params.id,req.client.id]);
    if(!q.rowCount)return fail(res,404,'Webhook not found');
    console.log('[WEBHOOK] deleted id='+req.params.id+' clientId='+req.client.id);
    res.json({success:true,deleted:true,id:q.rows[0].id});
  }catch(e){console.error('[WEBHOOK] delete failed clientId='+req.client?.id+' error='+String(e.message||e));fail(res,500,'Could not delete webhook: '+String(e.message||'Database error').slice(0,240))}});
  cr.get('/api/client/webhooks/:id/deliveries',async(req,res)=>{try{
    const own=await pool.query('select id from wa_client_webhooks where id=$1 and client_id=$2',[req.params.id,req.client.id]);
    if(!own.rowCount)return fail(res,404,'Webhook not found');
    const q=await pool.query('select id,event,status,response_status,response_body,created_at from wa_client_webhook_deliveries where webhook_id=$1 and client_id=$2 order by created_at desc limit 50',[req.params.id,req.client.id]);
    res.json({success:true,deliveries:q.rows});
  }catch(e){console.error(e);fail(res,500,'Could not load delivery logs')}});
  cr.post('/api/client/webhooks/:id/test',async(req,res)=>{let status='failed',responseStatus=null,responseBody='';try{
    console.log('[WEBHOOK] test requested id='+req.params.id+' clientId='+req.client.id);
    const own=await pool.query('select id,url,events,secret_encrypted from wa_client_webhooks where id=$1 and client_id=$2 and enabled=true',[req.params.id,req.client.id]);
    if(!own.rowCount)return fail(res,404,'Webhook not found or disabled');
    const hook=own.rows[0],payload={id:'test_'+randomBytes(8).toString('hex'),event:'webhook.test',tenantId:req.client.id,createdAt:new Date().toISOString(),data:{message:'This is a test webhook delivery.'}};
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);
    try{
      const body=JSON.stringify(payload),secret=hook.secret_encrypted&&decryptSecret?decryptSecret(hook.secret_encrypted):'',signature=secret?createHmac('sha256',secret).update(body).digest('hex'):'';
      const upstream=await fetch(hook.url,{method:'POST',headers:{'Content-Type':'application/json','User-Agent':'SlimSmart-Webhook/1.0',...(signature?{'X-Webhook-Signature':'sha256='+signature}:{})},body,signal:controller.signal});
      responseStatus=upstream.status;responseBody=(await upstream.text()).slice(0,1000);status=upstream.ok?'success':'failed';
    }finally{clearTimeout(timeout)}
    await pool.query('insert into wa_client_webhook_deliveries(webhook_id,client_id,event,status,response_status,response_body) values($1,$2,$3,$4,$5,$6)',[hook.id,req.client.id,'webhook.test',status,responseStatus,responseBody]);
    console.log('[WEBHOOK] test completed id='+hook.id+' clientId='+req.client.id+' status='+status+' http='+String(responseStatus||'none'));
    res.json({success:status==='success',status,responseStatus,responseBody});
  }catch(e){
    responseBody=String(e.name==='AbortError'?'Request timed out':e.message||'Delivery failed').slice(0,1000);
    try{await pool.query('insert into wa_client_webhook_deliveries(webhook_id,client_id,event,status,response_status,response_body) select id,$2,$3,$4,$5,$6 from wa_client_webhooks where id=$1 and client_id=$2',[req.params.id,req.client.id,'webhook.test','failed',responseStatus,responseBody])}catch{}
    console.error('[WEBHOOK] test failed id='+req.params.id+' clientId='+req.client?.id+' reason='+responseBody);
    res.json({success:false,status:'failed',responseStatus,responseBody});
  }});

  cr.get('/api/client/instances',async(req,res)=>{try{
    const [q,limitRow]=await Promise.all([pool.query('select id,instance_name from wa_client_instances where client_id=$1 order by created_at desc',[req.client.id]),pool.query('select instance_limit from wa_clients where id=$1',[req.client.id])]);
    const rows=await Promise.all(q.rows.map(async x=>{try{const d=await evolution('/instance/connectionState/'+encodeURIComponent(x.instance_name));const state=d.instance?.state||d.state||'unknown';return {...x,status:state==='open'?'Connected':state==='close'?'Disconnected':'QR Pending'}}catch{return {...x,status:'Unavailable'}}}));
    res.json({success:true,instances:rows,instanceLimit:Number(limitRow.rows[0]?.instance_limit||1),instanceCount:rows.length});
  }catch(e){console.error(e);fail(res,500,'Could not load instances')}});
  cr.post('/api/client/instances',async(req,res)=>{
    const db=await pool.connect();let transactionOpen=false;
    try{
      await db.query('BEGIN');transactionOpen=true;
      const client=await db.query('select instance_limit from wa_clients where id=$1 for update',[req.client.id]);
      if(!client.rowCount){await db.query('ROLLBACK');transactionOpen=false;return fail(res,404,'Client not found')}
      const current=await db.query('select count(*)::int as count from wa_client_instances where client_id=$1',[req.client.id]);
      const instanceLimit=Number(client.rows[0].instance_limit||1),instanceCount=Number(current.rows[0].count||0);
      if(instanceCount>=instanceLimit){await db.query('ROLLBACK');transactionOpen=false;return fail(res,409,'Instance limit poori hai, admin se rabta karein')}
      const label=String(req.body?.name||'whatsapp').trim().toLowerCase().replace(/[^a-z0-9_-]/g,'').slice(0,24)||'whatsapp';
      const instance='cl'+req.client.id+'_'+label+'_'+randomBytes(3).toString('hex');
      const d=await evolution('/instance/create','POST',{instanceName:instance,qrcode:true,integration:'WHATSAPP-BAILEYS'});
      await db.query('insert into wa_client_instances(client_id,instance_name) values($1,$2)',[req.client.id,instance]);
      await db.query('COMMIT');transactionOpen=false;
      let webhookStatus='Active',webhookError=null;
      try{await ensureClientEvolutionWebhook(instance,req.client.id)}catch(error){webhookStatus='Inactive';webhookError=String(error.message||'Webhook registration failed');console.error('Evolution webhook registration FAILED instance='+instance+' error='+webhookError)}
      res.status(201).json({success:true,instance:instance,data:d,webhookStatus,webhookError,instanceLimit,instanceCount:instanceCount+1});
    }catch(e){if(transactionOpen)await db.query('ROLLBACK').catch(()=>{});console.error(e);fail(res,e.status||502,e.message||'Could not create instance')}
    finally{db.release()}
  });
  cr.get('/api/client/instances/:id/connect',async(req,res)=>{try{
    const q=await pool.query('select instance_name from wa_client_instances where id=$1 and client_id=$2',[req.params.id,req.client.id]);
    if(!q.rowCount)return fail(res,404,'Instance not found');
    const name=q.rows[0].instance_name,d=await evolution('/instance/connect/'+encodeURIComponent(name));
    let webhookStatus='Active',webhookError=null;
    try{await ensureClientEvolutionWebhook(name,req.client.id)}catch(error){webhookStatus='Inactive';webhookError=String(error.message||'Webhook registration failed');console.error('Evolution webhook registration FAILED instance='+name+' error='+webhookError)}
    res.json({success:true,data:d,webhookStatus,webhookError});
  }catch(e){console.error(e);fail(res,e.status||502,e.message||'Could not get QR')}});
  cr.post('/api/client/instances/:id/reconnect',async(req,res)=>{try{const q=await pool.query('select instance_name from wa_client_instances where id=$1 and client_id=$2',[req.params.id,req.client.id]);if(!q.rowCount)return fail(res,404,'Instance not found');const name=q.rows[0].instance_name;const data=await evolution('/instance/restart/'+encodeURIComponent(name),'PUT',{});let webhookStatus='Active',webhookError=null;try{await ensureClientEvolutionWebhook(name,req.client.id)}catch(error){webhookStatus='Inactive';webhookError=String(error.message||'Webhook registration failed');console.error('Evolution webhook registration FAILED instance='+name+' error='+webhookError)}res.json({success:true,data,webhookStatus,webhookError})}catch(e){fail(res,e.status||502,e.message||'Could not reconnect instance')}});
  cr.post('/api/client/instances/:id/disconnect',async(req,res)=>{try{const q=await pool.query('select instance_name from wa_client_instances where id=$1 and client_id=$2',[req.params.id,req.client.id]);if(!q.rowCount)return fail(res,404,'Instance not found');const data=await evolution('/instance/logout/'+encodeURIComponent(q.rows[0].instance_name),'DELETE');res.json({success:true,data})}catch(error){console.error('WhatsApp disconnect failed',error);fail(res,error.status||502,error.message||'Could not disconnect instance')}});
  cr.get('/api/client/instances/:id/status',async(req,res)=>{try{
    const q=await pool.query('select instance_name from wa_client_instances where id=$1 and client_id=$2',[req.params.id,req.client.id]);
    if(!q.rowCount)return fail(res,404,'Instance not found');
    res.json({success:true,data:await evolution('/instance/connectionState/'+encodeURIComponent(q.rows[0].instance_name))});
  }catch(e){fail(res,e.status||502,e.message)}});
  cr.get('/api/client/contacts/export.csv',async(req,res)=>{try{const q=await pool.query('select name,phone,email,group_name,notes,opted_in,created_at from wa_contacts where client_id=$1 order by created_at desc',[req.client.id]);const cell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';const rows=[['Name','Phone','Email','Group','Notes','Opted In','Created At'],...q.rows.map(x=>[x.name,x.phone,x.email,x.group_name,x.notes,x.opted_in?'Yes':'No',x.created_at])];res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition','attachment; filename="contacts-export.csv"');res.send('\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n'))}catch(error){console.error('Contacts export failed',error);fail(res,500,'Could not export contacts')}});
  cr.get('/api/client/contacts',async(req,res)=>{try{
    const search=String(req.query.search||'').trim().slice(0,100),page=Math.max(1,Math.min(100000,Number.parseInt(req.query.page||'1',10)||1)),limit=Math.max(1,Math.min(500,Number.parseInt(req.query.limit||'50',10)||50)),offset=(page-1)*limit;
    const params=[req.client.id,search];
    const where=`client_id=$1 and ($2='' or name ilike '%'||$2||'%' or phone ilike '%'||$2||'%' or coalesce(email,'') ilike '%'||$2||'%')`;
    const [q,count,consent]=await Promise.all([
      pool.query(`select id,name,phone,email,group_name as "group",notes,opted_in,created_at from wa_contacts where ${where} order by created_at desc limit ${limit} offset ${offset}`,params),
      pool.query(`select count(*)::int total from wa_contacts where ${where}`,params),
      pool.query('select count(*) filter(where opted_in=true)::int opted_in,count(*) filter(where opted_in=false)::int not_opted_in from wa_contacts where client_id=$1',[req.client.id])
    ]);
    res.json({success:true,contacts:q.rows,total:count.rows[0].total,page,limit,pages:Math.max(1,Math.ceil(count.rows[0].total/limit)),consent:consent.rows[0]});
  }catch(e){console.error(e);fail(res,500,'Could not load contacts')}});
  cr.patch('/api/client/contacts/bulk',async(req,res)=>{try{
    const ids=Array.isArray(req.body?.contactIds)?[...new Set(req.body.contactIds.map(Number).filter(x=>Number.isSafeInteger(x)&&x>0))]:[];
    if(!ids.length||ids.length>500)return fail(res,400,'Select between 1 and 500 contacts');
    const update=normalizeBulkContactUpdate(req.body?.update||{}),sets=[],values=[req.client.id,ids];
    if(typeof update.opted_in==='boolean'){values.push(update.opted_in);sets.push(`opted_in=${values.length}`)}
    if(typeof update.group==='string'){values.push(update.group);sets.push(`group_name=${values.length}`)}
    if(!sets.length)return fail(res,400,'Choose opt-in status or group assignment');
    const q=await pool.query(`update wa_contacts set ${sets.join(',')} where client_id=$1 and id=any($2::bigint[]) returning id`,values);
    res.json({success:true,updated:q.rowCount,requested:ids.length});
  }catch(e){console.error('Bulk contact update failed',e);fail(res,500,'Could not update selected contacts')}});
  cr.post('/api/client/contacts',async(req,res)=>{try{
    const x=req.body||{},name=String(x.name||'').trim().slice(0,160),phoneRaw=String(x.phone||'').replace(/[\s+()\-.]/g,'').replace(/\D/g,'');
    const phone=/^03\d{9}$/.test(phoneRaw)?'92'+phoneRaw.slice(1):phoneRaw;
    if(phone.length!==12||!/^923\d{9}$/.test(phone))return fail(res,400,'Invalid phone number, must be 11 digits starting with 03');
    const q=await pool.query(`insert into wa_contacts(client_id,name,phone,group_name,notes,opted_in)
      values($1,$2,$3,$4,$5,$6) on conflict(client_id,phone) where client_id is not null do nothing returning id`,
      [req.client.id,name||phone,phone,String(x.group||'').slice(0,100),String(x.notes||'').slice(0,1000),(x.opted_in===undefined||x.opted_in===true)]);
    if(!q.rowCount)return fail(res,409,'This phone already exists for this client');
    res.status(201).json({success:true,inserted:1});
  }catch(e){console.error(e);fail(res,500,'Could not save contact')}});
  cr.post('/api/client/contacts/parse',async(req,res)=>{try{
    const raw=String(req.body?.fileBase64||'').replace(/^data:[^,]+,/,'');
    const fileName=String(req.body?.fileName||'').toLowerCase();
    const fileMime=String(req.body?.fileMime||'').toLowerCase();
    const upload=validateContactUpload(fileName,fileMime);
    if(!upload.valid)return fail(res,400,upload.error);
    if(!raw)return fail(res,400,'Please select a file first');
    if(raw.length>14000000)return fail(res,413,'File is too big, please make file smaller than 10 MB');
    const parsed=parseContactWorkbook(Buffer.from(raw,'base64'),{
      fileName,fileMime,groupDefault:req.body?.groupDefault,optedInDefault:req.body?.optedInDefault
    });
    res.json({success:true,...parsed});
  }catch(e){fail(res,400,e.message||'Could not read contact file')}});

  async function runContactImportWorker(){
    const client=await pool.connect();
    let job;
    try{
      await client.query('begin');
      const claimed=await client.query(`select id,client_id,payload,total,imported,duplicates,failed,failed_rows
        from wa_contact_import_jobs where status='queued' or (status='processing' and (claimed_at is null or claimed_at < now()-interval '30 seconds'))
        order by created_at for update skip locked limit 1`);
      if(!claimed.rowCount){await client.query('commit');return}
      job=claimed.rows[0];
      await client.query("update wa_contact_import_jobs set status='processing',claimed_at=now(),updated_at=now() where id=$1",[job.id]);
      await client.query('commit');
    }catch(error){await client.query('rollback').catch(()=>{});throw error}
    finally{client.release()}
    if(!job)return;
    try{
      const rows=Array.isArray(job.payload)?job.payload:[];
      const failedRows=Array.isArray(job.failed_rows)?job.failed_rows:[];
      const offset=Number(job.imported)+Number(job.duplicates)+Number(job.failed);
      const batch=rows.slice(offset,offset+1000);
      const batchNumber=Math.floor(offset/1000)+1,totalBatches=Math.ceil(Number(job.total)/1000);
      if(!batch.length){
        await pool.query("update wa_contact_import_jobs set status='completed',payload='[]'::jsonb,claimed_at=null,updated_at=now() where id=$1",[job.id]);return;
      }
      const prepared=prepareContactImportBatch(batch,offset);
      const valid=prepared.valid,bad=prepared.invalid;
      let inserted=0,duplicates=prepared.inFileDuplicates;
      if(valid.length){
        const vals=[job.client_id,valid.map(x=>x.name),valid.map(x=>x.phone),valid.map(x=>x.email),valid.map(x=>x.group),valid.map(x=>x.notes),valid.map(x=>x.opted)];
        const q=await pool.query(`insert into wa_contacts(client_id,name,phone,email,group_name,notes,opted_in)
          select $1,v.name,v.phone,nullif(v.email,''),v.grp,v.notes,v.opted
          from unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::text[],$7::boolean[])
          as v(name,phone,email,grp,notes,opted)
          on conflict(client_id,phone) where client_id is not null do update set opted_in=(wa_contacts.opted_in or excluded.opted_in) returning (xmax=0) as was_inserted`,vals);
        const writeSummary=summarizeContactImportWrite(q.rows,prepared.inFileDuplicates);
         inserted=writeSummary.imported;
         duplicates=writeSummary.duplicates;
      }
      const failed=bad.length;
      await pool.query(`update wa_contact_import_jobs set imported=imported+$2,duplicates=duplicates+$3,failed=failed+$4,
        failed_rows=failed_rows || $5::jsonb,claimed_at=null,updated_at=now(),
        status=case when imported+duplicates+failed+$2+$3+$4 >= total then 'completed' else 'processing' end
        where id=$1`,[job.id,inserted,duplicates,failed,JSON.stringify(bad)]);
      console.log(`Batch ${batchNumber}/${totalBatches} done`);
    }catch(error){
      await pool.query("update wa_contact_import_jobs set status='failed',error_message='Import could not be completed',claimed_at=null,updated_at=now() where id=$1",[job.id]).catch(()=>{});
      console.error('Contact import worker failed',error);
    }
  }
  let contactWorkerRunning=false;
  if(startContactImportWorker&&typeof pool.connect==='function')setInterval(async()=>{if(contactWorkerRunning)return;contactWorkerRunning=true;try{await runContactImportWorker()}catch(error){console.error('Contact import worker error',error)}finally{contactWorkerRunning=false}},1000).unref?.();

  cr.post('/api/client/contacts/import',async(req,res)=>{try{
    const rows=Array.isArray(req.body?.contacts)?req.body.contacts:[];
    if(!rows.length)return fail(res,400,'Please select a file first');
    if(rows.length>10000)return fail(res,400,'File has more than 10,000 contacts, please split into 2 files');
    const job=await pool.query(`insert into wa_contact_import_jobs(client_id,total,payload,status)
      values($1,$2,$3::jsonb,'queued') returning id,total,status`,[req.client.id,rows.length,JSON.stringify(rows)]);
    res.status(202).json({success:true,jobId:job.rows[0].id,totalRows:job.rows[0].total,status:'processing'});
  }catch(e){console.error(e);fail(res,500,'Could not start contact import')}});

  cr.get('/api/client/contacts/import/:jobId/status',async(req,res)=>{try{
    const q=await pool.query(`select id,total,imported,duplicates,failed,status,failed_rows,error_message
      from wa_contact_import_jobs where id=$1 and client_id=$2`,[req.params.jobId,req.client.id]);
    if(!q.rowCount)return fail(res,404,'Import job not found');
    const j=q.rows[0];res.json({success:true,jobId:j.id,total:j.total,imported:j.imported,duplicates:j.duplicates,failed:j.failed,
      progress:Math.min(100,Math.round((j.imported+j.duplicates+j.failed)*100/Math.max(1,j.total))),status:j.status,
      failedRows:j.failed_rows,error:j.error_message});
  }catch(e){fail(res,500,'Could not check import progress')}});
  cr.get('/api/client/campaigns',async(req,res)=>{try{
    const page=Math.max(1,Number.parseInt(req.query.page||'1',10)||1),limit=20,offset=(page-1)*limit,search=String(req.query.search||'').trim().slice(0,100);
    const [q,count]=await Promise.all([
      pool.query(`select c.id,c.name,c.instance_name,c.message,c.status,c.status_reason,c.campaign_limit,c.daily_limit,c.scheduled_at,c.created_at,
        campaign_summary.total,campaign_summary.sent,campaign_summary.failed,campaign_summary.delivered,campaign_summary.read,campaign_summary.pending
        from wa_campaigns c ${campaignSummaryLateral('$1')}
        where c.client_id=$1 and ($2='' or c.name ilike '%'||$2||'%')
        order by c.created_at desc limit $3 offset $4`,[req.client.id,search,limit,offset]),
      pool.query("select count(*)::int total from wa_campaigns where client_id=$1 and ($2='' or name ilike '%'||$2||'%')",[req.client.id,search])
    ]);
    const campaigns=q.rows.map(row=>({...row,status:deriveCampaignStatus(row.status,row)}));
    res.json({success:true,campaigns,total:count.rows[0].total,page,limit,pages:Math.max(1,Math.ceil(count.rows[0].total/limit))});
  }catch(e){console.error(e);fail(res,500,'Could not load campaigns')}});
  cr.post('/api/client/campaigns',async(req,res)=>{try{
    const name=String(req.body?.name||'Campaign').trim().slice(0,120),instanceId=Number(req.body?.instanceId),message=String(req.body?.message||'').trim(),media=String(req.body?.mediaData||'').trim(),contactIds=Array.isArray(req.body?.contactIds)?[...new Set(req.body.contactIds.map(Number).filter(x=>Number.isSafeInteger(x)&&x>0))]:[],scheduled=req.body?.scheduledAt?new Date(req.body.scheduledAt):new Date(),delaySeconds=Number(req.body?.delaySeconds??15),campaignLimit=req.body?.campaignLimit===null?null:Number(req.body?.campaignLimit??50),dailyLimit=Number(req.body?.dailyLimit??500),failureLimit=Number(req.body?.failureLimit??5);
    if((!message&&!media)||message.length>4000||!Number.isSafeInteger(instanceId))return fail(res,400,'Choose an instance and enter a message or image');if(!Number.isInteger(delaySeconds)||delaySeconds<1||delaySeconds>3600)return fail(res,400,'Delay must be between 1 and 3600 seconds');if(campaignLimit!==null&&(!Number.isInteger(campaignLimit)||campaignLimit<1||campaignLimit>100000))return fail(res,400,'Campaign limit must be 1-100000 or unlimited');if(![100,500,1000].includes(dailyLimit))return fail(res,400,'Daily limit must be 100, 500 or 1000');if(!Number.isInteger(failureLimit)||failureLimit<1||failureLimit>1000)return fail(res,400,'Failure limit must be between 1 and 1000');if(media){const m=media.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);if(!m)return fail(res,400,'Image must be JPG, PNG or WEBP');if(m[2].length>7*1024*1024)return fail(res,413,'Compressed image must be smaller than 5 MB')}
    const i=await pool.query('select instance_name from wa_client_instances where id=$1 and client_id=$2',[instanceId,req.client.id]);if(!i.rowCount)return fail(res,403,'Instance does not belong to this client');
    if(Number.isNaN(scheduled.getTime())||scheduled.getTime()<Date.now()-60000)return fail(res,400,'Invalid schedule time');
    let targets;
    if(contactIds.length){targets=await pool.query('select id from wa_contacts where client_id=$1 and id=any($2::bigint[]) and opted_in=true',[req.client.id,contactIds]);if(targets.rowCount!==contactIds.length)return fail(res,403,'Selected contacts must belong to you and be opted in')}
    const q=await pool.query(`insert into wa_campaigns(client_id,name,instance_name,message,media_url,contact_ids,status,scheduled_at,delay_seconds,campaign_limit,daily_limit,failure_limit)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id,status,scheduled_at,campaign_limit,daily_limit,delay_seconds,failure_limit`,
      [req.client.id,name,i.rows[0].instance_name,message,media||null,contactIds,scheduled.getTime()>Date.now()+30000?'scheduled':'queued',scheduled,delaySeconds,campaignLimit,dailyLimit,failureLimit]);
    res.status(201).json({success:true,campaign:q.rows[0]});
  }catch(e){console.error(e);fail(res,500,'Could not create campaign')}});
  cr.post('/api/client/campaigns/:id/retry',async(req,res)=>{try{
    const original=await pool.query('select c.id,c.name,c.instance_name,c.message,c.media_url,c.delay_seconds,c.campaign_limit,c.daily_limit,c.failure_limit from wa_campaigns c where c.id=$1 and c.client_id=$2',[req.params.id,req.client.id]);
    if(!original.rowCount)return fail(res,404,'Campaign not found');
    const failed=await pool.query(`select distinct c.id from wa_campaign_messages m join wa_contacts c on c.id=m.contact_id and c.client_id=$2
      where m.campaign_id=$1 and m.client_id=$2 and m.status='failed' and c.opted_in=true
      and not exists(select 1 from wa_campaign_messages ok where ok.campaign_id=m.campaign_id and ok.client_id=$2 and ok.contact_id=m.contact_id and ok.status in ('sent','delivered','read'))
      order by c.id`,[req.params.id,req.client.id]);
    const contactIds=failed.rows.map(x=>Number(x.id));
    if(!contactIds.length)return fail(res,409,'No eligible failed recipients to retry');
    const source=original.rows[0],name=(String(source.name||'Campaign')+' (retry)').slice(0,120),limit=contactIds.length;
    const retry=await pool.query(`insert into wa_campaigns(client_id,name,instance_name,message,media_url,contact_ids,status,scheduled_at,delay_seconds,campaign_limit,daily_limit,failure_limit)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      returning id,name,status,scheduled_at,campaign_limit,daily_limit,delay_seconds,failure_limit`,
      [req.client.id,name,source.instance_name,source.message,source.media_url,contactIds,'queued',new Date(),source.delay_seconds||15,limit,source.daily_limit||500,source.failure_limit||5]);
    res.status(201).json({success:true,retryCampaign:retry.rows[0],retriedRecipients:contactIds.length});
  }catch(e){console.error('Campaign retry failed',e);fail(res,500,'Could not retry failed campaign recipients')}});
  cr.get('/api/client/campaigns/:id/report',async(req,res)=>{try{
    const own=await pool.query(`select c.id,c.name,
      case when campaign_summary.total>0 and campaign_summary.pending=0 then
        case when campaign_summary.failed=campaign_summary.total then 'failed'
             when campaign_summary.failed>0 then 'partial' else 'completed' end
        when c.status='sending' and campaign_summary.pending>0 then 'sending' else c.status end status
      from wa_campaigns c ${campaignSummaryLateral('$2')}
      where c.id=$1 and c.client_id=$2`,[req.params.id,req.client.id]);
    if(!own.rowCount)return fail(res,404,'Campaign not found');
    const [summary,messages]=await Promise.all([
      pool.query(`select campaign_summary.total,campaign_summary.sent,campaign_summary.delivered,
        campaign_summary.read,campaign_summary.failed,campaign_summary.pending
        from wa_campaigns c ${campaignSummaryLateral('$2')}
        where c.id=$1 and c.client_id=$2`,[req.params.id,req.client.id]),
      pool.query(`select ct.phone,ct.name contact_name,coalesce(m.status,'pending') status,
        case when m.status='failed' then coalesce(nullif(m.failed_reason,''),nullif(m.details->'error'->>'message',''),nullif(m.details->'error'->>'error',''),nullif(m.details->>'error',''),nullif(m.details->>'message',''),'') else '' end failed_reason,coalesce(m.created_at,c.created_at) created_at
        from wa_campaigns c join wa_contacts ct on ct.client_id=$2
          and ((cardinality(c.contact_ids)>0 and ct.id=any(c.contact_ids)) or (cardinality(c.contact_ids)=0 and ct.opted_in=true))
        left join wa_campaign_messages m on m.campaign_id=c.id and m.client_id=$2 and m.contact_id=ct.id
        where c.id=$1 and c.client_id=$2 and (m.client_id=$2 or m.id is null)
        order by coalesce(m.created_at,c.created_at) desc limit 500`,[req.params.id,req.client.id])
    ]);
    const counts=summary.rows[0];
    own.rows[0].status=deriveCampaignStatus(own.rows[0].status,counts);
    const safeMessages=messages.rows.map(row=>({...row,failed_reason:row.status==='failed'?readableEvolutionError(row.failed_reason):''}));
    res.json({success:true,campaign:own.rows[0],summary:{...counts,delivered:Number(counts.delivered)},messages:safeMessages});
  }catch(e){console.error('Campaign report failed',e);fail(res,500,'Could not load report')}});
  cr.get('/api/client/templates',async(req,res)=>{try{const q=await pool.query('select id,name,body,media_url,created_at,updated_at from wa_client_templates where client_id=$1 order by name',[req.client.id]);res.json({success:true,templates:q.rows})}catch(e){console.error(e);fail(res,500,'Could not load templates')}});
  cr.post('/api/client/templates',async(req,res)=>{try{const name=String(req.body?.name||'').trim().slice(0,80),body=String(req.body?.body||'').trim(),media=String(req.body?.mediaData||'').trim();if(!name||(!body&&!media)||body.length>4000)return fail(res,400,'Template name and a message or image are required');if(media){const m=media.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);if(!m)return fail(res,400,'Image must be JPG, PNG or WEBP');if(m[2].length>7*1024*1024)return fail(res,413,'Compressed image must be smaller than 5 MB')}const q=await pool.query(`insert into wa_client_templates(client_id,name,body,media_url) values($1,$2,$3,$4) on conflict(client_id,name) do update set body=excluded.body,media_url=excluded.media_url,updated_at=now() returning id,name,body,media_url,created_at,updated_at`,[req.client.id,name,body,media||null]);res.status(201).json({success:true,template:q.rows[0]})}catch(e){console.error(e);fail(res,500,'Could not save template')}});
  cr.patch('/api/client/templates/:id',async(req,res)=>{try{const name=String(req.body?.name||'').trim().slice(0,80),body=String(req.body?.body||'').trim(),media=String(req.body?.mediaData||'').trim();if(!name||(!body&&!media)||body.length>4000)return fail(res,400,'Template name and a message or image are required');if(media){const m=media.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);if(!m)return fail(res,400,'Image must be JPG, PNG or WEBP');if(m[2].length>7*1024*1024)return fail(res,413,'Compressed image must be smaller than 5 MB')}const q=await pool.query('update wa_client_templates set name=$1,body=$2,media_url=$3,updated_at=now() where id=$4 and client_id=$5 returning id,name,body,media_url,created_at,updated_at',[name,body,media||null,req.params.id,req.client.id]);if(!q.rowCount)return fail(res,404,'Template not found');res.json({success:true,template:q.rows[0]})}catch(e){if(e.code==='23505')return fail(res,409,'A template with this name already exists');console.error(e);fail(res,500,'Could not update template')}});
  cr.delete('/api/client/templates/:id',async(req,res)=>{try{const q=await pool.query('delete from wa_client_templates where id=$1 and client_id=$2 returning id',[req.params.id,req.client.id]);if(!q.rowCount)return fail(res,404,'Template not found');res.json({success:true})}catch(e){fail(res,500,'Could not delete template')}});
  app.use(cr);
  app.get('/api/webhooks/evolution-status',clientAuth,async(req,res)=>{try{
    const name=String(req.query.instance||'').trim();
    if(!name)return fail(res,400,'Instance is required');
    const own=await pool.query('select instance_name from wa_client_instances where instance_name=$1 and client_id=$2',[name,req.client.id]);
    if(!own.rowCount)return fail(res,404,'WhatsApp instance not found');
    const provider=await evolution('/webhook/find/'+encodeURIComponent(name));
    const config=provider?.webhook||provider?.data?.webhook||provider?.data||provider;
    const url=String(config?.url||''),events=Array.isArray(config?.events)?config.events.map(String):[];
    const expected=['MESSAGES_UPSERT','MESSAGES_UPDATE','CONNECTION_UPDATE','PRESENCE_UPDATE','SEND_MESSAGE'];
    const configured=config?.enabled===true&&url.includes('/api/evolution/webhook')&&expected.every(event=>events.includes(event));
    const delivery=await pool.query('select last_delivery_at from wa_client_instance_webhooks where client_id=$1 and instance_name=$2',[req.client.id,name]);
    const safeProviderResponse={enabled:config?.enabled===true,url:url.replace(/([?&]token=)[^&]+/,'$1****'),events,webhook_by_events:config?.webhook_by_events??config?.webhookByEvents??null,webhook_base64:config?.webhook_base64??config?.webhookBase64??null};
    console.log('[WEBHOOK] Evolution status instance='+name+' clientId='+req.client.id+' configured='+configured);
    res.json({success:true,instance:name,status:configured?'Configured':'Not configured',url:configured?url.replace(/([?&]token=)[^&]+/,'$1****'):'Not configured',events,lastDelivery:delivery.rows[0]?.last_delivery_at||null,providerResponse:safeProviderResponse});
  }catch(error){console.error('[WEBHOOK] Evolution status failed clientId='+req.client?.id+' error='+String(error.message||error));fail(res,error.status||502,'Evolution status check failed: '+String(error.message||'Unknown provider error').slice(0,300))}});
  app.post('/api/webhooks/retry-evolution',clientAuth,async(req,res)=>{try{
    const name=String(req.body?.instance||'').trim();
    if(!name)return fail(res,400,'Instance is required');
    const own=await pool.query('select instance_name from wa_client_instances where instance_name=$1 and client_id=$2',[name,req.client.id]);
    if(!own.rowCount)return fail(res,404,'WhatsApp instance not found');
    console.log('[WEBHOOK] Evolution retry requested instance='+name+' clientId='+req.client.id);
    const result=await ensureClientEvolutionWebhook(name,req.client.id);
    res.json({success:true,status:'Configured',events:result.events,providerResponse:result.providerResponse});
  }catch(error){const message=String(error.message||'Unknown Evolution registration error').slice(0,300);console.error('[WEBHOOK] Evolution retry failed clientId='+req.client?.id+' instance='+String(req.body?.instance||'')+' error='+message);fail(res,error.status||502,'Evolution webhook registration failed: '+message)}});
  app.use('/api/webhooks',(req,res,next)=>{if(req.path==='/evolution-status'||req.path==='/retry-evolution')return next();req.url=req.originalUrl.replace(/^\/api\/webhooks(?=\/|$)/,'/api/client/webhooks');next()},cr);
  
  async function runClientCampaign(id){
    const q=await pool.query("update wa_campaigns set status='sending',status_reason=null,started_at=now() where id=$1 and client_id is not null and status in ('queued','scheduled') and scheduled_at<=now() returning *",[id]);
    if(!q.rowCount)return;const c=q.rows[0];let paused=false,campaignSent=0;
    const pause=async reason=>{paused=true;await pool.query("update wa_campaigns set status='paused',status_reason=$1,completed_at=now() where id=$2 and client_id=$3",[reason,id,c.client_id])};
    try{
      const targets=await pool.query("select id,name,phone from wa_contacts where client_id=$1 and opted_in=true and (($2::bigint[]='{}'::bigint[]) or id=any($2::bigint[])) order by id",[c.client_id,c.contact_ids||[]]);
      if(!targets.rowCount)throw new Error('No opted-in contacts selected');
      const localDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      for(let index=0;index<targets.rows.length;index++){
        const t=targets.rows[index];
        const already=await pool.query('select 1 from wa_campaign_messages where campaign_id=$1 and contact_id=$2 limit 1',[c.id,t.id]);
        if(already.rowCount)continue;
        const consent=await pool.query('select 1 from wa_contacts where id=$1 and client_id=$2 and opted_in=true',[t.id,c.client_id]);if(!consent.rowCount)continue;
        if(c.campaign_limit!==null&&c.campaign_limit!==undefined&&campaignSent>=Number(c.campaign_limit)){await pause('Limit Reached');break}
        await pool.query("insert into wa_client_daily_usage(client_id,usage_date,sent_count,daily_limit) values($1,$2,(select count(*)::int from wa_campaign_messages m join wa_campaigns x on x.id=m.campaign_id where x.client_id=$1 and m.status in ('sent','delivered','read') and (m.created_at at time zone 'Asia/Karachi')::date=$2::date),$3) on conflict(client_id,usage_date) do nothing",[c.client_id,localDate,Number(c.daily_limit||500)]);
        const reservation=await pool.query("update wa_client_daily_usage set daily_limit=least(daily_limit,$3),sent_count=sent_count+1,updated_at=now() where client_id=$1 and usage_date=$2::date and sent_count<least(daily_limit,$3) returning sent_count",[c.client_id,localDate,Number(c.daily_limit||500)]);
        if(!reservation.rowCount){await pause('Limit Reached');break}
        try{
          const caption=String(c.message||'').replace(/\{\{\s*name\s*\}\}/gi,t.name);
          let d;
          if(c.media_url){
            const image=imageMediaPayload(c.media_url);
            console.log('Evolution image payload mimetype='+image.mimetype);
            const extension=({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'})[image.mimetype]||'jpg';
            d=await evolution('/message/sendMedia/'+encodeURIComponent(c.instance_name),'POST',{number:t.phone,mediatype:'image',mimetype:image.mimetype,media:image.media,caption,fileName:'campaign-image.'+extension});
          }else d=await evolution('/message/sendText/'+encodeURIComponent(c.instance_name),'POST',{number:t.phone,text:caption});
          const providerId=d?.key?.id||d?.data?.key?.id||null;
          if(typeof providerId!=='string'||!providerId.trim())throw Object.assign(new Error('Evolution returned HTTP success without a provider message ID'),{status:502});
          const confirmedProviderId=providerId.trim();
          console.log('[CAMPAIGN DELIVERY] accepted campaignId='+c.id+' contactId='+t.id+' instance='+c.instance_name+' providerId='+confirmedProviderId);
          await pool.query("insert into wa_campaign_messages(client_id,campaign_id,contact_id,phone,status,provider_id,failed_reason) values($1,$2,$3,$4,'sent',$5,null)",[c.client_id,c.id,t.id,t.phone,confirmedProviderId]);
          campaignSent++;
          await deliverTenantEvent(c.client_id,'message.sent',{campaignId:c.id,contactId:t.id,phone:t.phone,providerId:confirmedProviderId});
        }catch(e){
          await pool.query("update wa_client_daily_usage set sent_count=greatest(sent_count-1,0),updated_at=now() where client_id=$1 and usage_date=$2::date",[c.client_id,localDate]);
          const reason=readableEvolutionError(e);
          await pool.query("insert into wa_campaign_messages(client_id,campaign_id,contact_id,phone,status,failed_reason) values($1,$2,$3,$4,'failed',$5)",[c.client_id,c.id,t.id,t.phone,reason]);
          await deliverTenantEvent(c.client_id,'message.failed',{campaignId:c.id,contactId:t.id,phone:t.phone,error:reason.slice(0,240)});
          const failures=await pool.query("select count(*)::int count from wa_campaign_messages where campaign_id=$1 and status='failed'",[c.id]);
          if(Number(failures.rows[0].count)>=Number(c.failure_limit||5)){await pause('Failure Limit Reached');break}
        }
        if(c.campaign_limit!==null&&c.campaign_limit!==undefined&&campaignSent>=Number(c.campaign_limit)){await pause('Limit Reached');break}
        const dailyAfter=await pool.query("select sent_count,daily_limit from wa_client_daily_usage where client_id=$1 and usage_date=$2::date",[c.client_id,localDate]);
        if(dailyAfter.rowCount&&Number(dailyAfter.rows[0].sent_count)>=Number(dailyAfter.rows[0].daily_limit)){await pause('Limit Reached');break}
        if(index<targets.rows.length-1&&!paused)await new Promise(resolve=>setTimeout(resolve,Math.max(1,Number(c.delay_seconds)||15)*1000));
      }
      if(!paused){await pool.query("update wa_campaigns set status='completed',status_reason=null,completed_at=now() where id=$1 and client_id=$2",[id,c.client_id]);await deliverTenantEvent(c.client_id,'campaign.completed',{campaignId:c.id,name:c.name,sent:campaignSent});}
    }catch(e){console.error('Client campaign failed',e);await pool.query("update wa_campaigns set status='failed',status_reason=$1,completed_at=now() where id=$2 and client_id=$3",[String(e.message||'Campaign failed').slice(0,240),id,c.client_id])}
  }
  const timer=setInterval(async()=>{try{
    const q=await pool.query("select id from wa_campaigns where client_id is not null and status in ('scheduled','queued') and scheduled_at<=now() order by scheduled_at limit 5");
    for(const x of q.rows)runClientCampaign(x.id).catch(e=>console.error(e));
  }catch(e){console.error('Client scheduler',e)}},15000);timer.unref();

  const clientDashboardScript = `(()=>{const eyeOn='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',eyeOff='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7s-3.6 7-10 7c-1.1 0-2.1-.2-3-.6"/></svg>';function attach(input){if(!input||input.dataset.eyeToggleReady==='1'||!input.parentElement)return;input.dataset.eyeToggleReady='1';input.type='password';input.style.paddingRight='44px';const host=input.parentElement;if(getComputedStyle(host).position==='static')host.style.position='relative';const b=document.createElement('button');b.type='button';b.className='password-eye-toggle';b.setAttribute('aria-label','Show password');b.setAttribute('aria-pressed','false');b.innerHTML=eyeOn;b.style.cssText='position:absolute;right:7px;top:50%;transform:translateY(-50%);width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;padding:5px;border:0;background:transparent;color:#64748b;cursor:pointer;z-index:2';const paint=()=>{const svg=b.querySelector('svg');if(svg)svg.style.cssText='width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round'};paint();b.addEventListener('click',()=>{const show=input.type==='password';input.type=show?'text':'password';b.setAttribute('aria-label',show?'Hide password':'Show password');b.setAttribute('aria-pressed',String(show));b.innerHTML=show?eyeOff:eyeOn;paint()});host.appendChild(b)}function labels(root=document){root.querySelectorAll('table').forEach(t=>{let h=[...t.querySelectorAll('thead th')].map(x=>x.textContent.trim());if(!h.length){const r=t.querySelector('tr');if(r)h=[...r.querySelectorAll('th')].map(x=>x.textContent.trim())}t.querySelectorAll('tbody tr').forEach(r=>[...r.children].forEach((c,i)=>{if(c.tagName==='TD'&&h[i]&&!c.dataset.label)c.dataset.label=h[i]}))})}function scan(root=document){root.querySelectorAll('input[type="password"]').forEach(attach);labels(root)}scan();new MutationObserver(()=>scan()).observe(document.documentElement,{childList:true,subtree:true})})();  const $=id=>document.getElementById(id);let token=sessionStorage.getItem('wa_client_token')||'',tab='dashboard',instances=[],contacts=[],clientInfo=null;const clientThemeKey='dashboard-theme',clientThemeButton=$('clientThemeToggle');const applyClientTheme=mode=>{document.documentElement.dataset.theme=mode;if(clientThemeButton){clientThemeButton.textContent=mode==='dark'?'Light mode':'Dark mode';clientThemeButton.setAttribute('aria-pressed',String(mode==='dark'))}};let clientTheme='light';try{clientTheme=localStorage.getItem(clientThemeKey)==='dark'?'dark':'light'}catch{}applyClientTheme(clientTheme);if(clientThemeButton)clientThemeButton.addEventListener('click',()=>{clientTheme=document.documentElement.dataset.theme==='dark'?'light':'dark';applyClientTheme(clientTheme);try{localStorage.setItem(clientThemeKey,clientTheme)}catch{}});const clientTabHtmlCache=new Map();window.__clientTabHtmlCache=clientTabHtmlCache;let clientRenderSequence=0,clientQrPanelMarkup='',clientQrInstanceId='';
  function enhanceTables(){document.querySelectorAll('#content table').forEach(t=>{const labels=[...t.querySelectorAll('tr:first-child th')].map(x=>x.textContent.trim());t.querySelectorAll('tr').forEach(r=>[...r.querySelectorAll('td')].forEach((d,i)=>d.dataset.label=labels[i]||'Detail'));if(t.dataset.paged)return;const rows=[...t.querySelectorAll('tr')].filter(r=>r.querySelector('td'));if(!rows.length)return;t.dataset.paged='1';let page=0;const size=10,tools=document.createElement('div'),search=document.createElement('input'),filter=document.createElement('select'),prev=document.createElement('button'),next=document.createElement('button'),info=document.createElement('span');tools.className='table-tools';search.type='search';search.placeholder='Search records';search.setAttribute('aria-label','Search table records');filter.setAttribute('aria-label','Filter records');const filterColumn=Array.from({length:Math.max(0,labels.length-1)},(_,i)=>i+1).find(i=>{const vals=[...new Set(rows.map(r=>r.cells[i]?.textContent.trim()).filter(Boolean))];return vals.length>1&&vals.length<=20});if(filterColumn===undefined){filter.hidden=true}else{const values=[...new Set(rows.map(r=>r.cells[filterColumn]?.textContent.trim()).filter(Boolean))];filter.add(new Option('All '+(labels[filterColumn]||'values'),'') );values.forEach(v=>filter.add(new Option(v,v)))}prev.type='button';prev.textContent='Previous';next.type='button';next.textContent='Next';tools.append(search,filter,prev,info,next);t.parentElement.insertBefore(tools,t);const draw=()=>{const term=search.value.toLowerCase(),selected=filter.value,matched=rows.filter(r=>r.textContent.toLowerCase().includes(term)&&(!selected||r.cells[filterColumn]?.textContent.trim()===selected)),pages=Math.max(1,Math.ceil(matched.length/size));page=Math.min(page,pages-1);const visible=new Set(matched.slice(page*size,(page+1)*size));rows.forEach(r=>r.hidden=!visible.has(r));info.textContent='Page '+(page+1)+' of '+pages+' · '+matched.length+' records';prev.disabled=page===0;next.disabled=page>=pages-1};search.oninput=()=>{page=0;draw()};filter.onchange=()=>{page=0;draw()};prev.onclick=()=>{page=Math.max(0,page-1);draw()};next.onclick=()=>{page++;draw()};draw()})}
  const cardObserver=new MutationObserver(enhanceTables);
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let pendingButton=null;function validateAction(e){const b=e.target.closest('button');if(!b||b.id==='create'||b.closest('[data-webhook-area]')||!/save|send|connect|reconnect|refresh|create|import|add|unlock|test/i.test(b.textContent||''))return;const root=b.closest('section')||b.closest('.card')||document;let first=null;root.querySelectorAll('input,select,textarea').forEach(el=>{if(!el.required)return;let error=el.parentElement.querySelector(':scope > .field-error');if(!el.checkValidity()){if(!error){error=document.createElement('span');error.className='field-error';el.insertAdjacentElement('afterend',error)}error.textContent=el.validationMessage||'This field is required';el.classList.add('is-invalid');if(!first)first=el}else if(error){error.remove();el.classList.remove('is-invalid')}});if(first){e.preventDefault();e.stopImmediatePropagation();first.focus()}}document.addEventListener('click',e=>{validateAction(e)},true);document.addEventListener('click',e=>{if(e.defaultPrevented)return;const b=e.target.closest('button');if(!b||b.id==='create'||b.id==='add'||b.id==='send'||b.closest('[data-webhook-area]')||b.disabled||!/save|send|connect|reconnect|refresh|create|import|add|unlock|test/i.test(b.textContent||''))return;pendingButton=b;b.disabled=true;b.classList.add('is-loading')},false);document.addEventListener('input',e=>{const el=e.target;if(!el.matches('input,select,textarea'))return;const error=el.parentElement.querySelector(':scope > .field-error');if(error&&el.checkValidity()){error.remove();el.classList.remove('is-invalid')}},true);async function api(url,opts={}){const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);try{const r=await fetch(url,{...opts,signal:controller.signal,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...opts.headers}});const j=await r.json().catch(()=>({error:'Invalid response'}));if(!r.ok)throw Error(typeof j.error==='string'?j.error:'Request failed');return j}catch(error){if(error.name==='AbortError')throw Error('Request timed out after 15 seconds. Check your connection and try again.');if(error instanceof TypeError)throw Error('Network error. Check your connection and try again.');throw error}finally{clearTimeout(timeout);if(pendingButton){pendingButton.disabled=false;pendingButton.classList.remove('is-loading');pendingButton=null}}}
  const rawClientApi=api,clientApiCache=new Map(),clientApiPending=new Map();api=async(url,opts={})=>{const method=String(opts.method||'GET').toUpperCase();if(method!=='GET'){clientApiCache.clear();return rawClientApi(url,opts)}const cached=clientApiCache.get(url);if(cached&&Date.now()-cached.at<8000)return cached.value;if(clientApiPending.has(url))return clientApiPending.get(url);const pending=rawClientApi(url,opts).then(value=>{clientApiCache.set(url,{at:Date.now(),value});return value}).finally(()=>clientApiPending.delete(url));clientApiPending.set(url,pending);return pending};
  function prefetchClientSections(active){const routes={dashboard:['/api/client/instances','/api/client/contacts?search=&page=1'],instances:['/api/client/contacts?search=&page=1','/api/client/campaigns?page=1&search='],contacts:['/api/client/campaigns?page=1&search=','/api/client/instances'],campaigns:['/api/client/contacts?search=&page=1','/api/client/instances'],templates:['/api/client/webhooks','/api/client/campaigns?page=1&search='],webhooks:['/api/client/templates','/api/client/instances']};(routes[active]||[]).forEach(url=>api(url).catch(()=>{}))}
  function say(x){const el=$('msg');if(el)el.textContent=String(x??'')}async function compressImageFile(file,previewId){if(!file)return '';if(file.size>10*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('Choose a JPG, PNG or WEBP image up to 10 MB');const source=await createImageBitmap(file);const scale=Math.min(1,1800/Math.max(source.width,source.height));const canvas=document.createElement('canvas');canvas.width=Math.round(source.width*scale);canvas.height=Math.round(source.height*scale);canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);let blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.86));for(let q=.78;blob&&blob.size>4*1024*1024&&q>=.4;q-=.12)blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',q));if(!blob||blob.size>5*1024*1024)throw Error('Could not compress image below 5 MB');const data='data:image/jpeg;base64,'+await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(blob)});$(previewId).innerHTML='<img class="image-preview" alt="Image preview" src="'+data+'"><p>Original: '+(file.size/1024/1024).toFixed(2)+' MB · '+source.width+' × '+source.height+' px</p><p>Compressed: '+(blob.size/1024/1024).toFixed(2)+' MB · '+canvas.width+' × '+canvas.height+' px</p>';return data}function fieldError(id,message){const el=$(id);if(!el)return;let n=$(id+'Error');if(!n){n=document.createElement('small');n.id=id+'Error';n.className='field-error';el.insertAdjacentElement('afterend',n)}n.textContent=message;el.classList.add('is-invalid');el.setAttribute('aria-invalid','true');el.focus()}
  function show(me){if(me?.client)clientInfo=me.client;if(clientInfo&&$('tenantTitle'))$('tenantTitle').textContent=clientInfo.username;if($('content'))cardObserver.observe($('content'),{childList:true,subtree:true});$('login').classList.toggle('hidden',!!token);$('app').classList.toggle('hidden',!token);if(token)render()}
  $('loginBtn').onclick=async()=>{try{const j=await api('/api/client/login',{method:'POST',body:JSON.stringify({username:$('username').value,password:$('password').value,clientCode:$('clientCode').value})});token=j.token;clientInfo=j.client;sessionStorage.setItem('wa_client_token',token);show()}catch(e){fieldError('password',e.message);$('loginError').textContent=e.message}};
  $('logout').onclick=async()=>{try{await api('/api/client/logout',{method:'POST'})}catch{}token='';sessionStorage.removeItem('wa_client_token');show()};
  document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;document.querySelectorAll('[data-tab]').forEach(x=>{const active=x===b;x.classList.toggle('active',active);if(active)x.setAttribute('aria-current','page');else x.removeAttribute('aria-current')});const content=$('content');if(content)content.setAttribute('aria-busy','true');render().finally(()=>{if(content)content.removeAttribute('aria-busy');prefetchClientSections(tab)})});
  document.querySelector('.more-menu')?.addEventListener('click',e=>{const item=e.target.closest('[data-more-action]');if(!item)return;const action=item.dataset.moreAction;if(action==='logout'){$('logout').click();return}if(action==='help'){window.open('https://wa.me/923046093592','_blank','noopener,noreferrer');closeClientMoreMenu();return}if(action==='templates'||action==='webhooks'){tab=action;document.querySelectorAll('[data-tab]').forEach(x=>x.classList.toggle('active',x.dataset.tab===tab));closeClientMoreMenu();render()}});
  const clientTabsNav=document.querySelector('.tabs');if(clientTabsNav)clientTabsNav.addEventListener('click',event=>{const toggle=event.target.closest('.more-toggle');if(!toggle)return;const panel=document.getElementById('clientMoreMenu');const open=toggle.getAttribute('aria-expanded')!=='true';toggle.setAttribute('aria-expanded',String(open));if(panel)panel.hidden=!open},true);

  function closeClientMoreMenu(){const button=document.querySelector('.tabs .more-toggle'),panel=document.getElementById('clientMoreMenu');if(button)button.setAttribute('aria-expanded','false');if(panel)panel.hidden=true}
  

  async function render(){const renderSequence=++clientRenderSequence,renderTab=tab,cachedHtml=clientTabHtmlCache.get(renderTab),contentRoot=$('content'),sectionLabel=renderTab.charAt(0).toUpperCase()+renderTab.slice(1);const statusWrap=document.querySelector('.connection-status');if(renderTab==='dashboard'&&statusWrap){statusWrap.classList.add('dashboard-connection-shell');if(!statusWrap.querySelector('.dashboard-connect-link'))statusWrap.insertAdjacentHTML('beforeend','<button type="button" class="dashboard-connect-link" data-go="instances">Connect now <span aria-hidden="true">→</span></button>')}else if(statusWrap){statusWrap.classList.remove('dashboard-connection-shell');statusWrap.querySelector('.dashboard-connect-link')?.remove()}contentRoot.dataset.section=renderTab;contentRoot.setAttribute('aria-busy',String(!cachedHtml));contentRoot.innerHTML=cachedHtml||'<section class="loading" role="status" aria-live="polite">Loading '+esc(sectionLabel)+'…</section>';if(cachedHtml)contentRoot.setAttribute('data-cache-hit','true');else contentRoot.removeAttribute('data-cache-hit');try{
    if(tab==='dashboard'){const [i,stats]=await Promise.all([api('/api/client/instances'),api('/api/client/dashboard-stats')]);if(renderSequence!==clientRenderSequence||renderTab!==tab)return;instances=i.instances;const connected=instances.filter(x=>x.status==='Connected').length;const badge=$('connectionBadge');if(badge){badge.textContent=connected?'WhatsApp Connected':'WhatsApp Disconnected';badge.dataset.state=connected?'connected':'disconnected'}const recent=(stats.recentCampaigns||[]).map(x=>{const raw=String(x.status||'pending').toLowerCase(),key=['completed','delivered','partial','pending','failed','disconnected','inactive'].includes(raw)?raw:(['sending','scheduled','paused'].includes(raw)?'pending':'inactive'),label=raw?raw.charAt(0).toUpperCase()+raw.slice(1):'Pending';return '<a class="dashboard-campaign" href="#" data-campaign-id="'+esc(x.id)+'"><span class="campaign-check" aria-hidden="true">✓</span><span class="campaign-name">'+esc(x.name||'Untitled campaign')+'</span><span class="status-pill status-'+key+'">'+esc(label)+'</span><span class="campaign-arrow" aria-hidden="true">›</span></a>'}).join('');$('content').innerHTML='<div class="client-dashboard"><div class="dashboard-stats"><section class="dashboard-stat"><span class="dashboard-stat-icon icon-whatsapp" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20.5 11.7a8.5 8.5 0 0 1-12.6 7.4L3 20l.9-4.6a8.5 8.5 0 1 1 16.6-3.7Z"/><path d="M8.2 8.1c.4-.7.8-.6 1.1-.1l.8 1.3c.2.3.1.6-.2.9l-.5.5c.5 1 1.3 1.8 2.4 2.3l.5-.5c.3-.3.6-.4.9-.2l1.3.8c.5.3.6.7-.1 1.1-.6.5-1.4.7-2.2.4-2.2-.8-4-2.6-4.8-4.8-.3-.8-.1-1.6.4-2.2Z"/></svg></span><span class="dashboard-stat-label">WhatsApp Instances</span><strong class="metric">'+instances.length+'</strong><small>'+instances.length+' instance'+(instances.length===1?'':'s')+' configured</small></section><section class="dashboard-stat"><span class="dashboard-stat-icon icon-connected" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 7h8a3 3 0 0 1 0 6h-1M16 17H8a3 3 0 0 1 0-6h1"/><path d="m13 10 2 3 2-3M11 14l-2-3-2 3"/></svg></span><span class="dashboard-stat-label">Connected</span><strong class="metric">'+connected+'</strong><small><span class="status-dot '+(connected?'dot-success':'dot-danger')+'"></span>'+(connected?'Connected':'Not connected')+'</small></section><section class="dashboard-stat"><span class="dashboard-stat-icon icon-contacts" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.2 2.4-5 6-5s6 1.8 6 5M17 8h4M19 6v4M17 15c2.5.2 4 1.8 4 4"/></svg></span><span class="dashboard-stat-label">Contacts</span><strong class="metric">'+Number(stats.totalContacts||0)+'</strong><small>Total contacts</small></section><section class="dashboard-stat"><span class="dashboard-stat-icon icon-campaigns" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m3 11 18-8-7 18-3-7-8-3Z"/><path d="m11 14 5-5"/></svg></span><span class="dashboard-stat-label">Campaigns</span><strong class="metric">'+Number(stats.totalCampaigns||0)+'</strong><small>Total campaigns</small></section></div><section class="dashboard-panel dashboard-actions"><div class="dashboard-panel-head"><h2>Quick actions</h2><button type="button" class="dashboard-view-all" data-go="campaigns">View all</button></div><div class="dashboard-action-grid"><button type="button" class="dashboard-action" data-go="instances"><span class="action-icon action-whatsapp" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20.5 11.7a8.5 8.5 0 0 1-12.6 7.4L3 20l.9-4.6a8.5 8.5 0 1 1 16.6-3.7Z"/><path d="M8.2 8.1c.4-.7.8-.6 1.1-.1l.8 1.3c.2.3.1.6-.2.9l-.5.5c.5 1 1.3 1.8 2.4 2.3l.5-.5c.3-.3.6-.4.9-.2l1.3.8c.5.3.6.7-.1 1.1-.6.5-1.4.7-2.2.4-2.2-.8-4-2.6-4.8-4.8-.3-.8-.1-1.6.4-2.2Z"/></svg></span><span>Connect WhatsApp</span><span class="action-arrow" aria-hidden="true">→</span></button><button type="button" class="dashboard-action" data-go="contacts"><span class="action-icon action-contacts" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.2 2.4-5 6-5s6 1.8 6 5M17 8h4M19 6v4M17 15c2.5.2 4 1.8 4 4"/></svg></span><span>Manage contacts</span></button><button type="button" class="dashboard-action" data-go="campaigns"><span class="action-icon action-campaigns" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m3 11 18-8-7 18-3-7-8-3Z"/><path d="m11 14 5-5"/></svg></span><span>Create campaign</span></button><button type="button" class="dashboard-action" data-go="templates"><span class="action-icon action-templates" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg></span><span>Templates</span></button></div></section><section class="dashboard-panel dashboard-recent"><div class="dashboard-panel-head"><h2>Recent campaigns</h2><button type="button" class="dashboard-view-all" data-go="campaigns">View all <span aria-hidden="true">→</span></button></div><div class="dashboard-campaign-list">'+(recent||'<p class="dashboard-empty">No campaigns created yet.</p>')+'</div></section></div>';document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>{tab=b.dataset.go;document.querySelectorAll('[data-tab]').forEach(x=>x.classList.toggle('active',x.dataset.tab===tab));render()});document.querySelectorAll('.dashboard-campaign').forEach(b=>b.addEventListener('click',e=>{e.preventDefault();tab='campaigns';document.querySelectorAll('[data-tab]').forEach(x=>x.classList.toggle('active',x.dataset.tab===tab));render()}))}
    if(tab==='instances'){const j=await api('/api/client/instances');if(renderSequence!==clientRenderSequence||renderTab!==tab)return;instances=j.instances;const atLimit=instances.length>=Number(j.instanceLimit||1);const badge=$('connectionBadge');if(badge){const connected=instances.some(x=>x.status==='Connected');badge.textContent=connected?'WhatsApp Connected':'WhatsApp Disconnected';badge.dataset.state=connected?'connected':'disconnected'}$('content').innerHTML='<section><h3>Connect WhatsApp</h3>'+(atLimit?'<p class="muted" role="status">Instance limit poori hai, admin se rabta karein</p>':'<input id="newName" required placeholder="Instance label (e.g. main)"><button class="primary" id="create">Create / Connect</button>')+'<p class="muted">Instances: '+instances.length+' / '+Number(j.instanceLimit||1)+'</p><div id="qr">'+clientQrPanelMarkup+'</div></section><section><h3>Your instances</h3><div class=\"scroll\"><table><tr><th>Instance</th><th>Status</th><th></th></tr>'+(instances.map(x=>'<tr><td>'+esc(x.instance_name)+'</td><td>'+esc(x.status)+'</td><td><button data-qr=\"'+x.id+'\">QR / Refresh</button> <button data-disconnect=\"'+x.id+'\">Disconnect</button></td></tr>').join('')||'<tr><td colspan="3" class="empty-state">No instances connected yet. Create an instance to connect WhatsApp.</td></tr>')+'</table></div></section>';
      if($('create'))$('create').onclick=async()=>{const button=$('create'),input=$('newName'),name=String(input.value||'').trim();const oldError=$('newNameError');if(oldError)oldError.remove();input.classList.remove('is-invalid');input.removeAttribute('aria-invalid');if(!name){fieldError('newName','Please enter instance name');say('Please enter instance name');return}button.disabled=true;button.classList.add('is-loading');button.textContent='Creating...';say('Creating WhatsApp instance…');try{const qrHost=$('qr');clientQrPanelMarkup='<div class="qr-panel"><div class="row"><strong>Scan with WhatsApp → Linked devices</strong><span>Loading QR…</span></div><p class="muted" role="status" aria-live="polite">Creating instance…</p></div>';if(qrHost)qrHost.innerHTML=clientQrPanelMarkup;const j=await api('/api/client/instances',{method:'POST',body:JSON.stringify({name})});const refreshed=await api('/api/client/instances');instances=refreshed.instances;const created=instances.find(x=>x.instance_name===j.instance);if(!created)throw Error('Instance was created, but it was not returned in the instance list. Refresh and try QR / Refresh.');const list=$('content').querySelectorAll('section')[1]?.querySelector('.scroll');if(list)list.innerHTML='<table><tr><th>Instance</th><th>Status</th><th></th></tr>'+(instances.map(x=>'<tr><td>'+esc(x.instance_name)+'</td><td>'+esc(x.status)+'</td><td><button data-qr="'+x.id+'">QR / Refresh</button> <button data-disconnect="'+x.id+'">Disconnect</button></td></tr>').join('')||'<tr><td colspan="3" class="empty-state">No instances connected yet. Create an instance to connect WhatsApp.</td></tr>')+'</table>';document.querySelectorAll('[data-qr]').forEach(b=>b.onclick=()=>{clientQrInstanceId=b.dataset.qr;showQr(b.dataset.qr)});document.querySelectorAll('[data-disconnect]').forEach(b=>b.onclick=async()=>{if(!confirm('Disconnect this WhatsApp instance? This does not delete it or its data.'))return;b.disabled=true;try{await api('/api/client/instances/'+b.dataset.disconnect+'/disconnect',{method:'POST'});say('WhatsApp disconnected');await render()}catch(error){say(error.message);b.disabled=false}});const count=$('content').querySelector('section p.muted');if(count)count.textContent='Instances: '+instances.length+' / '+Number(refreshed.instanceLimit||1);clientQrInstanceId=created.id;say('Instance created successfully: '+j.instance);await showQr(created.id)}catch(e){const message=e.message;say(message);if($('newName'))fieldError('newName',message);if(message==='Instance limit poori hai, admin se rabta karein')await render()}finally{if(button){button.disabled=false;button.classList.remove('is-loading');button.textContent='Create / Connect'}}};
      document.querySelectorAll('[data-qr]').forEach(b=>b.onclick=()=>showQr(b.dataset.qr));
      document.querySelectorAll('[data-disconnect]').forEach(b=>b.onclick=async()=>{if(!confirm('Disconnect this WhatsApp instance? This does not delete it or its data.'))return;b.disabled=true;try{await api('/api/client/instances/'+b.dataset.disconnect+'/disconnect',{method:'POST'});say('WhatsApp disconnected');await render()}catch(error){say(error.message);b.disabled=false}});
    }
    if(tab==='contacts'){
      let contactPage=1,contactSearch='',contactPages=1,contactTotal=0,previewRows=[],searchTimer;
      $('content').innerHTML='<section><h3>Add contacts manually</h3><input id="cName" placeholder="Name" maxlength="160"><input id="cPhone" type="tel" placeholder="Phone: 03XXXXXXXXX or 923XXXXXXXXX" required><input id="cGroup" placeholder="Group (optional)"><label><input id="cOpt" type="checkbox" checked style="width:auto"> Contact has opted in (only with consent)</label><button class="primary" id="add">Add contact</button></section><section><h3>Import CSV / Excel</h3><input id="file" type="file" accept=".csv,text/csv,application/csv,.xls,application/vnd.ms-excel,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required><label for="importGroup">Default group (optional)</label><input id="importGroup" maxlength="100" placeholder="Group for imported contacts"><label><input id="importOptIn" type="checkbox" checked style="width:auto"> Mark imported contacts as opted in (only with consent)</label><div id="fileMeta" class="muted">Please select CSV or Excel file.</div><button id="preview" disabled>Preview file</button><button class="primary" id="import" disabled>Import contacts</button><div id="previewBox" role="status">Please select file first</div></section><section><div class="row" style="justify-content:space-between"><h3>Contacts <span id="totalContacts"></span></h3><button id="exportContacts">Export CSV</button></div><input id="search" placeholder="Search by Name / Phone / Email"><div class="row" style="align-items:center;gap:10px"><label style="display:flex;align-items:center;gap:6px"><input id="selectContactPage" type="checkbox" style="width:auto"> Select this page</label><button id="bulkOptIn" type="button">Mark opt-in</button><button id="bulkOptOut" type="button">Mark opt-out</button></div><div class="row"><input id="bulkGroup" maxlength="100" placeholder="Group name for selected contacts"><button id="bulkAssignGroup" type="button">Assign group</button></div><p id="bulkContactStatus" class="muted" role="status">Select contacts on this page to manage consent or groups.</p><div id="contactTable"></div><div class="row"><button id="prevContacts" disabled>Previous</button><span id="contactPageInfo"></span><button id="nextContacts" disabled>Next</button></div></section>';
      const loadContacts=async()=>{const j=await api('/api/client/contacts?search='+encodeURIComponent(contactSearch)+'&page='+contactPage);contacts=j.contacts;contactPages=j.pages;contactTotal=j.total;$('totalContacts').textContent='Total Contacts: '+contactTotal+' · Opted in: '+(j.consent?.opted_in??'—')+' · Not opted in: '+(j.consent?.not_opted_in??'—');$('contactTable').innerHTML='<div class="scroll"><table><tr><th>Select</th><th>Name</th><th>Phone</th><th>Email</th><th>Group</th><th>Opt-in</th></tr>'+(contacts.map(x=>'<tr><td><input type="checkbox" data-contact-select="'+x.id+'" aria-label="Select '+esc(x.name)+'" style="width:auto"></td><td>'+esc(x.name)+'</td><td>'+esc(x.phone)+'</td><td>'+esc(x.email||'')+'</td><td>'+esc(x.group)+'</td><td><span style="color:'+(x.opted_in?'#15803d':'#b45309')+';font-weight:600">'+(x.opted_in?'Opted in':'Not opted in')+'</span></td></tr>').join('')||'<tr><td colspan="6" class="empty-state">No contacts yet. Add a contact or import a contact list.</td></tr>')+'</table></div>';$('selectContactPage').checked=false;$('selectContactPage').onchange=()=>document.querySelectorAll('[data-contact-select]').forEach(el=>el.checked=$('selectContactPage').checked);$('contactPageInfo').textContent='Page '+contactPage+' of '+contactPages;$('prevContacts').disabled=contactPage<=1;$('nextContacts').disabled=contactPage>=contactPages};
      await loadContacts();
      const selectedContactIds=()=>Array.from(document.querySelectorAll('[data-contact-select]:checked')).map(el=>Number(el.dataset.contactSelect));
      const updateSelected=async(update,success)=>{const ids=selectedContactIds();if(!ids.length){$('bulkContactStatus').textContent='Select at least one contact on this page.';return}for(const id of ['bulkOptIn','bulkOptOut','bulkAssignGroup'])$(id).disabled=true;try{const result=await api('/api/client/contacts/bulk',{method:'PATCH',body:JSON.stringify({contactIds:ids,update})});$('bulkContactStatus').textContent=success+' '+result.updated+' contact(s).';await loadContacts()}catch(error){$('bulkContactStatus').textContent=error.message}finally{for(const id of ['bulkOptIn','bulkOptOut','bulkAssignGroup'])$(id).disabled=false}};
      $('bulkOptIn').onclick=()=>updateSelected({opted_in:true},'Marked opted in:');
      $('bulkOptOut').onclick=()=>updateSelected({opted_in:false},'Marked opted out:');
      $('bulkAssignGroup').onclick=()=>{const group=$('bulkGroup').value.trim();if(!group){$('bulkContactStatus').textContent='Enter a group name first.';return}updateSelected({group},'Group assigned to:')};
      $('exportContacts').onclick=async()=>{try{const response=await fetch('/api/client/contacts/export.csv',{headers:{Authorization:'Bearer '+token}});if(!response.ok)throw Error('Export failed');const blob=await response.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='contacts-export.csv';a.click();URL.revokeObjectURL(url)}catch(error){say(error.message)}};
      $('add').onclick=async()=>{const button=$('add');button.disabled=true;button.classList.add('is-loading');button.textContent='Adding…';try{const j=await api('/api/client/contacts',{method:'POST',body:JSON.stringify({name:$('cName').value,phone:$('cPhone').value,group:$('cGroup').value,opted_in:$('cOpt').checked})});say(j.inserted?'Contact added successfully':'Contact saved');await loadContacts()}catch(e){say(e.message||'Could not add contact')}finally{button.disabled=false;button.classList.remove('is-loading');button.textContent='Add contact'}};
      $('file').onchange=()=>{const f=$('file').files[0];previewRows=[];$('import').disabled=true;$('previewBox').textContent='';$('preview').disabled=!f;if(!f){$('fileMeta').textContent='Please select CSV or Excel file.';return}const ext=f.name.split('.').pop().toLowerCase(),mime=(f.type||'').toLowerCase().split(';')[0];const allowed={csv:['','text/csv','application/csv','text/plain','application/vnd.ms-excel','application/octet-stream'],xls:['','application/vnd.ms-excel','application/octet-stream','application/x-ole-storage'],xlsx:['','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/octet-stream','application/zip']};if(!allowed[ext]||!allowed[ext].includes(mime)){ $('fileMeta').textContent='File extension and file type do not match';$('preview').disabled=true;return}if(f.size>10*1024*1024){$('fileMeta').textContent='File is too big, please make file smaller than 10 MB';$('preview').disabled=true;return}$('fileMeta').textContent=f.name+' · '+(f.size/1024/1024).toFixed(2)+' MB'};
      $('preview').onclick=async()=>{try{const f=$('file').files[0];if(!f){$('previewBox').textContent='Please select file first';return}const b=new Uint8Array(await f.arrayBuffer());let binary='';for(const v of b)binary+=String.fromCharCode(v);const j=await api('/api/client/contacts/parse',{method:'POST',body:JSON.stringify({fileBase64:btoa(binary),fileName:f.name,fileMime:f.type,groupDefault:$('importGroup').value,optedInDefault:$('importOptIn').checked})});previewRows=j.contacts;const m=j.mapping||{};$('previewBox').innerHTML='<strong>Detected columns — please confirm before importing</strong><div>Phone: '+esc(m.phone||'Not detected')+' · Name: '+esc(m.name||'Not detected')+' · Email: '+esc(m.email||'Not detected')+' · Group: '+esc(m.group||'Not detected')+'</div><div class="muted">Detected '+j.total+' non-empty rows. Blank names use the phone number. Email is optional.</div>';$('import').disabled=!previewRows.length}catch(e){$('previewBox').textContent=e.message||'Could not read file';$('import').disabled=true}};
      $('import').onclick=async()=>{const btn=$('import');if(!previewRows.length){$('previewBox').textContent='Please select file first';return}btn.disabled=true;try{const j=await api('/api/client/contacts/import',{method:'POST',body:JSON.stringify({contacts:previewRows})});btn.disabled=true;const slowNotice=setTimeout(()=>{const el=$('importStatus');if(el)el.textContent='Still uploading, please wait, do not close.'},10000);$('previewBox').innerHTML='<div>Uploading import job…</div><progress id="importProgress" max="100" value="0" style="width:100%"></progress><div id="importStatus">Processing 0 / '+j.totalRows+'...</div>';let done=false;while(!done){await new Promise(resolve=>setTimeout(resolve,2000));const status=await api('/api/client/contacts/import/'+encodeURIComponent(j.jobId)+'/status');$('importProgress').value=status.progress;$('importStatus').textContent='Processing '+(status.imported+status.duplicates+status.failed)+' / '+status.total+'...';if(status.status==='completed'){done=true;clearTimeout(slowNotice);$('previewBox').innerHTML='<section role="status" aria-live="polite"><strong>Import completed</strong><p>Processed: '+status.total+'</p><p>Imported: '+status.imported+'</p><p>Skipped (duplicates): '+status.duplicates+'</p><p>Invalid: '+status.failed+'</p></section>'+(status.failedRows?.length?'<details><summary>Invalid rows ('+status.failedRows.length+')</summary>'+status.failedRows.map(x=>'<div>Row '+esc(x.row)+' · '+esc(x.phone)+' · '+esc(x.reason)+'</div>').join('')+'</details>':'');btn.disabled=false;await loadContacts()}else if(status.status==='failed'){clearTimeout(slowNotice);throw Error(status.error||'Import failed. Please try again.')}}}catch(e){$('previewBox').textContent=e.message||'Import could not be completed';btn.disabled=false}};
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
    if(tab==='campaigns'){const [i,c,t]=await Promise.all([api('/api/client/instances'),api('/api/client/contacts?limit=500'),api('/api/client/templates')]);instances=i.instances;contacts=c.contacts;let campaignImage='';$('content').innerHTML='<section><h3>Create campaign</h3><label>Campaign name</label><input id="campName" required value="New campaign"><label>WhatsApp instance</label><select id="campInstance" required>'+instances.map(x=>'<option value="'+x.id+'">'+esc(x.instance_name)+' — '+esc(x.status)+'</option>').join('')+'</select><label>Contacts (only opted-in contacts can be selected)</label><select id="campContacts" multiple size="7" required>'+contacts.map(x=>'<option value="'+x.id+'" '+(x.opted_in?'':'disabled')+'>'+esc(x.name)+' — '+esc(x.phone)+' · '+(x.opted_in?'Opted in':'Not opted in — enable consent in Contacts')+'</option>').join('')+'</select><p id="campaignConsentNote" class="muted">'+(c.consent?.not_opted_in||0)+' contacts are not opted in and cannot receive campaigns. Manage consent in the Contacts tab. '+(c.consent?.opted_in||0)+' eligible contacts shown.</p><label>Message template / text</label><select id="template"><option value="">Custom message</option><option value="Hello {{name}}, welcome!">Welcome</option><option value="Hello {{name}}, here is our latest offer. Reply STOP to opt out.">Offer</option>'+t.templates.map(x=>'<option value="'+esc(x.body)+'">'+esc(x.name)+(x.media_url?' · Image':'')+'</option>').join('')+'</select><label>Message type</label><select id="campaignMode"><option value="text">Text Only</option><option value="image">Image + Caption</option></select><textarea id="message" required maxlength="4000" placeholder="Hello {{name}}..."></textarea><label for="campaignImageFile">Campaign image (JPG, PNG, WEBP · max 10 MB)</label><input id="campaignImageFile" type="file" accept="image/jpeg,image/png,image/webp"><div id="campaignImagePreview" class="image-preview-wrap">Preview, file size and dimensions appear here.</div><label>Delay Between Messages</label><select id="campaignDelay"><option value="5">5 seconds</option><option value="10">10 seconds</option><option value="15" selected>15 seconds (default)</option><option value="30">30 seconds</option><option value="60">60 seconds</option><option value="120">120 seconds</option><option value="custom">Custom seconds</option></select><input id="campaignDelayCustom" type="number" min="1" max="3600" step="1" value="15" hidden aria-label="Custom delay in seconds"><p class="muted">Delay protects WhatsApp number from blocking.</p><section class="sending-control"><h4>Sending Control</h4><label for="campaignLimit">Campaign Limit (maximum messages)</label><input id="campaignLimit" type="number" min="1" max="100000" value="50" placeholder="50, 100, 500"><label><input id="campaignUnlimited" type="checkbox" style="width:auto"> Unlimited campaign messages</label><label for="dailyLimit">Daily Limit (across all campaigns)</label><select id="dailyLimit"><option value="100">100 messages/day</option><option value="500" selected>500 messages/day</option><option value="1000">1,000 messages/day</option></select><p class="muted">Per Contact Limit: 1 message per contact per campaign (always enforced).</p><label for="startMode">Start Time</label><select id="startMode"><option value="now" selected>Start Now</option><option value="schedule">Schedule Later</option></select><label for="schedule">Scheduled date and time</label><input id="schedule" type="datetime-local" hidden><label for="failureLimit">Stop after failed messages</label><input id="failureLimit" type="number" min="1" max="1000" value="5"><p class="muted">Campaign automatically pauses when a campaign or daily limit is reached.</p></section><button class="primary" id="send">Send now / Schedule</button></section><section><h3>Campaign History</h3><div id="reports"></div></section><section><h3>Pool campaign targets</h3><p class="muted">Separate pool campaign setup. This does not start the legacy sender. Recipient snapshot and sending worker are delivered in the next phase.</p><div id="poolCapSummary" class="muted">Loading Admin cap…</div><label for="poolCampaignName">Pool campaign name</label><input id="poolCampaignName" maxlength="120" value="New pool campaign"><label for="poolTotalTarget">Total campaign target</label><input id="poolTotalTarget" type="number" min="1" max="1000000" step="1" value="300"><label for="poolDailyTarget">Daily target for this campaign</label><input id="poolDailyTarget" type="number" min="1" max="300" step="1" value="100"><p class="muted">Daily target is per pool campaign. Admin cap is cumulative across all pool campaigns for this client.</p><button type="button" class="primary" id="createPoolCampaign">Save pool campaign targets</button><div id="poolCampaignStatus" role="status"></div><div id="poolCampaignList"></div></section>';
      const loadPoolCampaigns=async()=>{const [settings,pools]=await Promise.all([api('/api/client/pool-campaign-settings'),api('/api/client/pool-campaigns')]);$('poolCapSummary').textContent='Admin total cap: '+settings.totalCap+' · Allocated across campaigns: '+settings.allocated+' · Available: '+settings.available+' · Sending window: 09:00–18:00 PKT';$('poolTotalTarget').max=String(settings.available||settings.totalCap);$('poolDailyTarget').max=$('poolTotalTarget').value;$('poolCampaignList').innerHTML=(pools.campaigns||[]).length?'<h4>Saved pool campaigns</h4><div class="scroll"><table><tr><th>Name</th><th>Total target</th><th>Daily target</th><th>Status</th><th>Next eligible run (PKT)</th></tr>'+(pools.campaigns||[]).map(x=>'<tr><td>'+esc(x.name)+'</td><td>'+x.total_target+'</td><td>'+x.daily_target+'</td><td>'+esc(x.status)+'</td><td>'+esc(new Date(x.next_run_at).toLocaleString('en-PK',{timeZone:'Asia/Karachi'}))+'</td></tr>').join('')+'</table></div>':'<p class="muted">No pool campaigns created yet.</p>'};
      loadPoolCampaigns().catch(e=>$('poolCampaignStatus').textContent=e.message);
      $('poolTotalTarget').oninput=()=>{$('poolDailyTarget').max=$('poolTotalTarget').value};
      $('createPoolCampaign').onclick=async()=>{const button=$('createPoolCampaign');button.disabled=true;try{const result=await api('/api/client/pool-campaigns',{method:'POST',body:JSON.stringify({name:$('poolCampaignName').value,totalTarget:Number($('poolTotalTarget').value),dailyTarget:Number($('poolDailyTarget').value)})});$('poolCampaignStatus').textContent='Pool campaign targets saved. Total allocation: '+result.cap.allocated+'/'+result.cap.total+'. '+(result.windowOpen?'Inside sending window; campaign is queued for worker activation.':'Outside sending window; queued for next 09:00 PKT.');await loadPoolCampaigns()}catch(e){$('poolCampaignStatus').textContent=e.message}finally{button.disabled=false}};
      $('template').onchange=()=>{if($('template').value){$('message').value=$('template').value;const selected=t.templates.find(x=>x.body===$('template').value);campaignImage=selected?.media_url||'';$('campaignMode').value=campaignImage?'image':'text';$('campaignImagePreview').innerHTML=campaignImage?'<img class="image-preview" alt="Template image" src="'+campaignImage+'"><p>Using saved template image.</p>':'No image selected.'}};
      $('campaignImageFile').onchange=async()=>{try{campaignImage=await compressImageFile($('campaignImageFile').files[0],'campaignImagePreview');$('campaignMode').value=campaignImage?'image':'text'}catch(e){campaignImage='';say(e.message)}};
      $('campaignMode').onchange=()=>{if($('campaignMode').value==='text'){campaignImage='';$('campaignImageFile').value='';$('campaignImagePreview').textContent='Text only campaign.'}};$('campaignDelay').onchange=()=>{$('campaignDelayCustom').hidden=$('campaignDelay').value!=='custom';if($('campaignDelay').value==='custom')$('campaignDelayCustom').focus()};$('startMode').onchange=()=>{$('schedule').hidden=$('startMode').value!=='schedule';if($('startMode').value==='schedule')$('schedule').focus()};$('campaignUnlimited').onchange=()=>{$('campaignLimit').disabled=$('campaignUnlimited').checked};
      $('send').onclick=async()=>{const button=$('send');let loading=false;try{if($('startMode').value==='schedule'&&!$('schedule').value)throw Error('Choose a schedule date and time');const mode=$('campaignMode').value;if(mode==='image'&&!campaignImage)throw Error('Upload an image or select an image template');if(!String($('message').value||'').trim()&&!campaignImage)throw Error('Enter a campaign message or select an image');button.disabled=true;button.classList.add('is-loading');button.textContent='Creating…';loading=true;const j=await api('/api/client/campaigns',{method:'POST',body:JSON.stringify({name:$('campName').value,instanceId:Number($('campInstance').value),message:$('message').value,mediaData:mode==='image'?campaignImage:'',contactIds:Array.from($('campContacts').selectedOptions).map(x=>Number(x.value)),delaySeconds:$('campaignDelay').value==='custom'?Number($('campaignDelayCustom').value):Number($('campaignDelay').value),campaignLimit:$('campaignUnlimited').checked?null:Number($('campaignLimit').value),dailyLimit:Number($('dailyLimit').value),failureLimit:Number($('failureLimit').value),scheduledAt:$('startMode').value==='schedule'&&$('schedule').value?new Date($('schedule').value).toISOString():null})});say('Campaign '+j.campaign.status+' created successfully.');await loadCampaignHistory(1)}catch(e){const field=/schedule/i.test(e.message)?'schedule':$('campaignMode').value==='image'&&!campaignImage?'campaignImageFile':!String($('message').value||'').trim()?'message':'campContacts';fieldError(field,e.message);say(e.message)}finally{if(loading){button.disabled=false;button.classList.remove('is-loading');button.textContent='Send now / Schedule'}}}
      let historyPage=1,historySearch='',historyTimer=null;
      async function loadCampaignHistory(page=1){
        historyPage=page;
        const j=await api('/api/client/campaigns?page='+historyPage+'&search='+encodeURIComponent(historySearch));
        const campaignCards=(j.campaigns||[]).map(x=>{const raw=String(x.status||'pending').toLowerCase(),statusKey=['completed','delivered','partial','pending','failed','sending','paused','scheduled'].includes(raw)?raw:'pending',statusLabel=String(x.status_reason||x.status||'Pending');return '<article class="campaign-mobile-card"><div class="campaign-mobile-head"><h4 title="'+esc(x.name)+'">'+esc(x.name)+'</h4><span class="campaign-mobile-status status-'+statusKey+'">'+esc(statusLabel)+'</span></div><div class="campaign-mobile-stats">'+[['Total',x.total],['Sent',x.sent],['Delivered',x.delivered],['Failed',x.failed]].map(([label,value])=>'<div class="campaign-mobile-stat"><span>'+label+'</span><strong>'+Number(value||0)+'</strong></div>').join('')+'</div><div class="campaign-mobile-actions"><button type="button" data-report="'+x.id+'">Report</button>'+(Number(x.failed)>0?'<button type="button" data-retry="'+x.id+'">Retry failed</button>':'')+'</div></article>'}).join('');$('reports').innerHTML='<div class="table-tools"><input id="campaignSearch" type="search" placeholder="Search campaigns" aria-label="Search campaigns" value="'+esc(historySearch)+'"><span>Page '+j.page+' of '+j.pages+' · '+j.total+' records</span><button id="campaignPrev" type="button" '+(j.page<=1?'disabled':'')+'>Previous</button><button id="campaignNext" type="button" '+(j.page>=j.pages?'disabled':'')+'>Next</button></div><div class="campaign-history-layout"><div class="scroll campaign-history-desktop"><table data-paged="1"><tr><th>Campaign</th><th>Status</th><th>Total</th><th>Sent</th><th>Delivered</th><th>Failed</th><th>Actions</th></tr>'+((j.campaigns||[]).map(x=>'<tr><td>'+esc(x.name)+'</td><td>'+esc(x.status_reason||x.status)+'</td><td>'+x.total+'</td><td>'+x.sent+' / '+(x.campaign_limit??'Unlimited')+'</td><td>'+x.delivered+'</td><td>'+x.failed+'</td><td><button type="button" data-report="'+x.id+'">Report</button>'+(Number(x.failed)>0?'<button type="button" data-retry="'+x.id+'">Retry failed</button>':'')+'</td></tr>').join('')||'<tr><td colspan="7" class="empty-state">No campaigns yet. Create a campaign when you are ready.</td></tr>')+'</table></div><div class="campaign-mobile-cards">'+campaignCards+'</div></div>';
        $('campaignSearch').oninput=()=>{historySearch=$('campaignSearch').value.trim();clearTimeout(historyTimer);historyTimer=setTimeout(()=>loadCampaignHistory(1).catch(e=>say(e.message)),300)};
        $('campaignPrev').onclick=()=>loadCampaignHistory(Math.max(1,historyPage-1)).catch(e=>say(e.message));
        $('campaignNext').onclick=()=>loadCampaignHistory(historyPage+1).catch(e=>say(e.message));
      }
      async function openCampaignReport(id){
        const report=await api('/api/client/campaigns/'+encodeURIComponent(id)+'/report');
        const x=report.summary||{},messages=report.messages||[];
        const dialog=document.createElement('dialog');dialog.setAttribute('aria-label','Campaign delivery report');
        dialog.style.cssText='width:min(96vw,980px);max-height:88vh;overflow:auto;border:1px solid #cbd5e1;border-radius:12px;padding:20px;color:#0f172a;background:#fff;box-shadow:0 20px 60px #0f172a33';
        dialog.innerHTML='<div style="display:flex;justify-content:space-between;align-items:center;gap:12px"><div><h2 style="margin:0">Campaign Report</h2><p style="margin:4px 0;color:#64748b">'+esc(report.campaign?.name||'Campaign')+'</p></div><button type="button" data-close-report aria-label="Close report">Close</button></div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;margin:16px 0">'+[['Total',x.total],['Sent',x.sent],['Delivered',x.delivered],['Failed',x.failed],['Pending',x.pending]].map(v=>'<section style="margin:0;padding:10px;border:1px solid #e2e8f0;border-radius:8px"><small style="color:#64748b">'+v[0]+'</small><div style="font-size:22px;font-weight:700">'+Number(v[1]||0)+'</div></section>').join('')+'</div><div class="scroll"><table><thead><tr><th>Contact</th><th>Phone</th><th>Status</th><th>Failed reason</th><th>Updated</th></tr></thead><tbody>'+messages.map(m=>'<tr><td>'+esc(m.contact_name||'')+'</td><td>'+esc(m.phone||'')+'</td><td>'+esc(m.status||'')+'</td><td>'+esc(m.status==='failed'?String(m.failed_reason||'Unknown error').slice(0,200):'-')+'</td><td>'+esc(m.created_at?new Date(m.created_at).toLocaleString():'—')+'</td></tr>').join('')+'</tbody></table></div><p style="color:#64748b">Showing up to 500 recipient records.</p>'+(Number(x.failed)>0?'<button type="button" class="primary" data-report-retry="'+id+'">Retry failed recipients</button>':'');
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
    if(renderSequence===clientRenderSequence&&renderTab===tab){contentRoot.setAttribute('aria-busy','false');clientTabHtmlCache.set(renderTab,$('content').innerHTML);prefetchClientSections(renderTab);if(renderTab==='instances'&&clientQrInstanceId)showQr(clientQrInstanceId)}
  }catch(e){if(renderSequence!==clientRenderSequence||renderTab!==tab)return;if(/session|disabled/i.test(e.message)){token='';sessionStorage.removeItem('wa_client_token');show()}else{contentRoot.setAttribute('aria-busy','false');$('content').innerHTML='<section class="error-state" role="alert">'+esc(e.message)+' <button id="retry">Retry</button></section>';if($('retry'))$('retry').onclick=render;say(e.message)}}}
  let contactsPreview=[];
  async function showQr(id){
    if(!id)return say('Instance created; refresh the instance list to load its QR.');
    clientQrInstanceId=String(id);
    if(window.clientQrTimer)clearInterval(window.clientQrTimer);
    let seconds=30;
    const host=$('qr');
    if(!host)return say('QR area is unavailable. Open Instances and try QR / Refresh.');
    let panel=host.querySelector('.qr-panel');
    if(!panel){host.innerHTML='<div class="qr-panel"><div class="row"><strong>Scan with WhatsApp → Linked devices</strong><span id="qrTimer">Loading QR…</span></div><p class="muted" role="status" aria-live="polite">Requesting a secure connection QR code…</p></div>';panel=host.querySelector('.qr-panel')}
    else panel.innerHTML='<div class="row"><strong>Scan with WhatsApp → Linked devices</strong><span id="qrTimer">Loading QR…</span></div><p class="muted" role="status" aria-live="polite">Requesting a secure connection QR code…</p>';
    clientQrPanelMarkup=panel.outerHTML;
    const load=async()=>{
      try{
        const j=await api('/api/client/instances/'+id+'/connect');
        const d=j.data||{},base=d.base64||d.qrcode?.base64;
        panel.innerHTML='<div class="row"><strong>Scan with WhatsApp → Linked devices</strong><span id="qrTimer">Refresh in 30s</span></div>'+(base?'<img class="qr" alt="WhatsApp connection QR code" src="'+(String(base).startsWith('data:')?base:'data:image/png;base64,'+base)+'">':'<div class="qr-error" role="status">QR unavailable. Check the connection and retry.</div>')+(j.webhookError?'<p class="qr-error" role="alert">Evolution webhook registration failed: '+esc(j.webhookError)+'</p>':'')+'<div class="row"><button id="qrRefresh">Refresh QR</button><button id="qrReconnect">Reconnect</button></div><p class="status" id="qrStatus" data-state="connecting" role="status">Connecting — waiting for scan</p>';
        clientQrPanelMarkup=panel.outerHTML;
        $('qrRefresh').onclick=()=>{seconds=30;load()};
        $('qrReconnect').onclick=async()=>{try{await api('/api/client/instances/'+id+'/reconnect',{method:'POST'});seconds=30;load()}catch(e){say(e.message)}};
      }catch(e){
        panel.innerHTML='<div class="row"><strong>WhatsApp connection QR</strong></div><div class="qr-error" role="alert">QR could not be loaded: '+esc(e.message)+'</div><div class="row"><button id="qrRefresh">Retry QR</button></div>';
        clientQrPanelMarkup=panel.outerHTML;
        $('qrRefresh').onclick=()=>{seconds=30;load()};
        say('QR error: '+e.message);
      }
    };
    await load();
    window.clientQrTimer=setInterval(()=>{
      seconds--;
      const timer=$('qrTimer');if(timer)timer.textContent='Refresh in '+seconds+'s';
      if(seconds<=0){seconds=30;load()}
      api('/api/client/instances/'+id+'/status').then(x=>{
        const state=x.data?.instance?.state||x.data?.state||'unknown',status=$('qrStatus');
        if(status){status.textContent=state==='open'?'Connected':state==='close'?'Disconnected — reconnect or scan a new QR':'Connecting — waiting for scan';status.dataset.state=state==='open'?'open':state==='close'?'close':'connecting'}
        if(state==='open'){clearInterval(window.clientQrTimer);window.clientQrTimer=null}
      }).catch(()=>{});
    },1000);
  }
  if(token){api('/api/client/me').then(show).catch(()=>{token='';sessionStorage.removeItem('wa_client_token');show()})}else show();`;
  const clientHtml=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Client WhatsApp Dashboard</title><script src="/dashboard-theme.js"></script><style>
  :root{color-scheme:light;--navy:#0f172a;--blue:#0369a1;--bg:#f4f7fb;--surface:#fff;--border:#e2e8f0;--text:#0f172a;--muted:#475569}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 'Plus Jakarta Sans',Inter,system-ui,sans-serif}.wrap{max-width:none;margin:0;padding:22px 28px 96px 264px}#app{margin-left:0}.tabs{position:fixed;z-index:20;left:0;top:0;bottom:0;width:236px;margin:0;padding:76px 12px 18px;display:flex;flex-direction:column;align-items:stretch;gap:6px;background:#fff;border-right:1px solid var(--border)}.brand{display:flex;align-items:center;gap:10px;font-size:14px;font-weight:800;letter-spacing:.12em;color:#0F172A;margin:0 0 8px}.whatsapp-logo{display:inline-flex;flex:0 0 36px;width:36px;height:36px;align-items:center;justify-content:center;vertical-align:middle}.whatsapp-logo svg{display:block;width:36px;height:36px}.brand .whatsapp-logo svg{fill:initial;stroke:none}.tabs button{width:100%;min-height:46px;text-align:left;background:transparent;color:#334155;border:0;border-radius:9px;font:inherit;font-size:14px;font-weight:600}.tabs button.active,.tabs button:hover{background:#e0f2fe;color:#075985}.card,section{background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:14px;padding:18px;margin:14px 0;box-shadow:0 1px 2px #0f172a0a}.login{max-width:420px;margin:12vh auto}input,textarea,select{width:100%;padding:11px;margin:6px 0 12px;background:#fff;color:var(--text);border:1px solid #cbd5e1;border-radius:9px;font:inherit}button,.tab{background:#f1f5f9;color:var(--navy);border:1px solid #cbd5e1;padding:11px 14px;border-radius:9px;cursor:pointer;font:inherit;font-weight:600;min-height:44px}button svg{width:17px;height:17px;vertical-align:middle;margin-right:7px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.primary{background:var(--blue);border-color:var(--blue);color:#fff}.tabs{display:flex;gap:8px;flex-wrap:wrap;margin:18px 0}.tabs button.active{background:#e0f2fe;color:#075985;border-color:#bae6fd}table{width:100%;border-collapse:collapse;min-width:540px}td,th{text-align:left;padding:10px;border-bottom:1px solid var(--border)}th{color:var(--muted)}.scroll{overflow:auto}.hidden{display:none}.qr{display:block;max-width:280px;margin:15px auto}.muted{color:var(--muted)}.dev-credit{text-align:center;color:#64748b;font-size:12px;padding:22px 8px}.dev-credit{max-width:100%;overflow-wrap:anywhere;line-height:1.6}.dev-credit a{color:#0369a1;text-decoration:none}.row{display:flex;gap:10px;flex-wrap:wrap}.row>*{width:auto}#msg{white-space:pre-wrap;color:#92400e;background:#fffbeb;border-radius:8px;padding:8px}.connection-badge{display:inline-flex;padding:5px 9px;border-radius:999px;background:#fee2e2;color:#991b1b;font-size:12px;font-weight:700}.connection-badge[data-state="connected"]{background:#dcfce7;color:#166534}.qr-panel{max-width:460px;margin:18px auto;padding:20px;border:1px solid var(--border);border-radius:14px;background:#fff;text-align:center}.qr-panel .status{display:block;padding:12px;border-radius:9px;background:#fef3c7;color:#92400e}.qr-panel .status[data-state="open"]{background:#dcfce7;color:#166534}.qr-panel .status[data-state="close"]{background:#fee2e2;color:#991b1b}.qr-panel .status[data-state="connecting"],.qr-panel .status[data-state="unknown"]{background:#fef3c7;color:#92400e}.qr-error{padding:24px;color:#991b1b;background:#fef2f2;border-radius:10px}.field-error{display:block;color:#b91c1c;font-size:12px;margin:-8px 0 10px}.is-invalid{border-color:#dc2626!important}button:disabled{opacity:.6;cursor:wait}button.is-loading:before{content:'';display:inline-block;width:13px;height:13px;margin-right:8px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;vertical-align:-2px;animation:spin .7s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}.more-menu{display:none;position:relative}.more-menu summary{list-style:none;display:flex;align-items:center;justify-content:center;min-height:40px;padding:9px 12px;border:1px solid #CBD5E1;border-radius:8px;background:#fff;color:#0F172A;font-weight:600;cursor:pointer}.more-menu summary::-webkit-details-marker{display:none}.more-menu-panel{display:grid;gap:6px;padding:10px;min-width:160px;background:#fff;border:1px solid #E2E8F0;border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.14)}.more-menu-panel button{width:100%;text-align:left;justify-content:flex-start;border:0}
@media(max-width:767px){.wrap{padding:12px 12px calc(160px + env(safe-area-inset-bottom))}#app{margin:0;padding:72px 0 16px}.tabs{top:auto;bottom:0;width:100%;height:auto;position:fixed;left:0;right:0;flex-direction:row;overflow-x:auto;padding:8px;background:#fff;border-top:1px solid var(--border);border-right:0}.tabs button{min-width:0;flex:1;white-space:nowrap;text-align:center;padding:9px 4px}.tabs button[data-tab="templates"],.tabs button[data-tab="webhooks"],.tabs button[data-tab="help"]{display:none}.more-menu{display:block;flex:0 0 auto}.more-menu[open] .more-menu-panel{position:absolute;right:0;bottom:calc(100% + 10px);z-index:80}.tabs button svg{width:19px;height:19px}.tabs button[data-tab="dashboard"] svg{color:#2563EB}.tabs button[data-tab="instances"] svg{color:#16A34A}.tabs button[data-tab="contacts"] svg{color:#9333EA}.tabs button[data-tab="campaigns"] svg{color:#EA5808}.card,section{padding:14px}.scroll table{min-width:540px}.dev-credit{padding-bottom:10px}}@media(min-width:768px) and (max-width:1023px){.wrap{padding-left:220px;padding-right:20px}.tabs{width:196px}}
  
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
@media(max-width:767px){.tabs{gap:2px;padding:6px}.tabs button[data-tab]{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-width:0;white-space:nowrap;overflow-wrap:normal;font-size:10px;line-height:1.1;padding:4px 0}.tabs button[data-tab] svg{width:16px;height:16px;margin:0;flex:0 0 auto}.tabs .more-menu .more-toggle{min-height:36px;padding:6px;font-size:11px}.tabs #logout{width:auto;align-self:center;margin-top:0;min-width:60px;flex:0 0 auto;justify-content:center;gap:3px;min-height:36px;padding:6px;font-size:10px}.tabs #logout svg{width:14px;height:14px;margin:0}.client-header{gap:8px}.client-header .brand{font-size:13px;gap:7px}.client-header .whatsapp-logo{width:30px;height:30px;flex-basis:30px}.client-header .whatsapp-logo svg{width:30px;height:30px}.client-username{font-size:12px}}

/* Targeted client dashboard palette and theme tokens */
:root{color-scheme:light;--client-bg:#F8FAFC;--client-surface:#FFFFFF;--client-text:#0F172A;--client-border:#E2E8F0}
html,body{background:var(--client-bg)!important;color:var(--client-text)!important}
.client-header{background:var(--client-surface)!important;color:var(--client-text)!important;border:1px solid var(--client-border)!important;border-radius:12px;padding:14px 18px}
.client-header .brand,.client-username{color:var(--client-text)!important}.client-header .theme-toggle{background:#F8FAFC!important;color:#0F172A!important;border:1px solid #CBD5E1!important}
.tabs{background:var(--client-surface)!important;border-color:var(--client-border)!important}.tabs button{color:#334155!important}.tabs button.active{background:#EFF6FF!important;color:#1D4ED8!important;border-color:#BFDBFE!important}
.tabs button[data-tab="dashboard"] svg{color:#2563EB!important}.tabs button[data-tab="instances"] svg{color:#16A34A!important}.tabs button[data-tab="contacts"] svg{color:#9333EA!important}.tabs button[data-tab="campaigns"] svg{color:#EA5808!important}.tabs button[data-tab="templates"] svg{color:#DB2777!important}.tabs button[data-tab="webhooks"] svg{color:#0D9488!important}
.card,section,.qr-panel{background:var(--client-surface)!important;color:var(--client-text)!important;border-color:var(--client-border)!important}
input,textarea,select{background:#fff!important;color:#0F172A!important;border-color:#CBD5E1!important}h1,h2,h3,h4{font-weight:750;letter-spacing:-.02em;color:var(--client-text)}label,.field-label,button,.tabs button{font-weight:600}.metric{font-weight:800}
html[data-theme="dark"]{color-scheme:dark;--client-bg:#0B1220;--client-surface:#111C2E;--client-text:#F1F5F9;--client-border:#334155}
html[data-theme="dark"],html[data-theme="dark"] body{background:var(--client-bg)!important;color:var(--client-text)!important}
html[data-theme="dark"] .client-header,html[data-theme="dark"] .tabs,html[data-theme="dark"] .card,html[data-theme="dark"] section,html[data-theme="dark"] .qr-panel{background:var(--client-surface)!important;color:var(--client-text)!important;border-color:var(--client-border)!important}
html[data-theme="dark"] .client-header .brand,html[data-theme="dark"] .client-username,html[data-theme="dark"] h1,html[data-theme="dark"] h2,html[data-theme="dark"] h3,html[data-theme="dark"] h4,html[data-theme="dark"] label{color:var(--client-text)!important}
html[data-theme="dark"] .tabs button{background:#17243A!important;color:#CBD5E1!important;border-color:#334155!important}html[data-theme="dark"] .tabs button.active,html[data-theme="dark"] .tabs button:hover{background:#1E3A5F!important;color:#BFDBFE!important;border-color:#31547C!important}
html[data-theme="dark"] input,html[data-theme="dark"] textarea,html[data-theme="dark"] select{background:#0B1220!important;color:#F1F5F9!important;border-color:#475569!important}
html[data-theme="dark"] th,html[data-theme="dark"] td{border-color:var(--client-border)!important;color:var(--client-text)}html[data-theme="dark"] th{background:#17243A!important}
html[data-theme="dark"] .muted{color:#CBD5E1!important}html[data-theme="dark"] .dev-credit{color:#94A3B8!important}html[data-theme="dark"] .dev-credit a{color:#86EFAC!important}
html[data-theme="dark"] .client-header .theme-toggle{background:#1E293B!important;color:#F1F5F9!important;border-color:#475569!important}
html[data-theme="dark"] .connection-badge[data-state="connected"],html[data-theme="dark"] .qr-panel .status[data-state="open"]{background:#14532D!important;color:#DCFCE7!important}html[data-theme="dark"] .qr-panel .status[data-state="close"]{background:#7F1D1D!important;color:#FEE2E2!important}
html[data-theme="dark"] .more-menu-panel,html[data-theme="dark"] .more-menu-panel button{background:#111C2E!important;color:#F1F5F9!important;border-color:#334155!important}
dialog{background:#fff;color:#0F172A;border:1px solid #CBD5E1;border-radius:12px;max-width:min(94vw,760px)}dialog::backdrop{background:rgba(15,23,42,.56)}html[data-theme="dark"] dialog{background:#111C2E;color:#F1F5F9;border-color:#475569}html[data-theme="dark"] dialog h1,html[data-theme="dark"] dialog h2,html[data-theme="dark"] dialog h3{color:#F1F5F9}

 /* Dashboard page refresh: WhatsApp green design system */
 .client-dashboard{--dash-green:#25D366;--dash-green-deep:#159B50;display:grid;gap:16px;color:#17212B}body:has(.client-dashboard){background:#F5F7F8!important}
 .connection-status.dashboard-connection-shell{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 0 16px;padding:14px 20px;background:#fff;border:1px solid #E7ECEF;border-radius:16px;box-shadow:0 4px 14px rgba(20,40,32,.06)}
 .connection-status.dashboard-connection-shell .connection-badge{font-size:14px;padding:7px 12px}
 .client-dashboard .dashboard-connect-link{min-height:48px}.client-dashboard .dashboard-view-all{min-height:40px;padding:6px 8px;border:0!important;background:transparent!important;color:#159B50!important;font-size:14px;font-weight:700}
 .client-dashboard .dashboard-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}
 .client-dashboard .dashboard-stat{display:flex;flex-direction:column;align-items:flex-start;gap:5px;min-width:0;margin:0;padding:18px 20px;border:1px solid #E7ECEF!important;border-radius:16px!important;box-shadow:0 4px 14px rgba(20,40,32,.055)!important}
 .client-dashboard .dashboard-stat-icon,.client-dashboard .action-icon{display:inline-flex;align-items:center;justify-content:center;width:48px;height:48px;border-radius:14px;font-size:25px;font-weight:700}.client-dashboard .dashboard-stat-icon svg,.client-dashboard .action-icon svg{width:25px;height:25px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
 .client-dashboard .icon-whatsapp,.client-dashboard .action-whatsapp{background:#DCFCE8;color:#159B50}.client-dashboard .icon-connected{background:#FEE8E6;color:#C84B43}.client-dashboard .icon-contacts,.client-dashboard .action-contacts{background:#E0F2FE;color:#1682B5}.client-dashboard .icon-campaigns,.client-dashboard .action-campaigns{background:#F3E8FF;color:#9333B8}.client-dashboard .action-templates{background:#FCE7F3;color:#C02678}
 .client-dashboard .dashboard-stat-label{margin-top:4px;color:#66717B;font-size:14px;font-weight:500}
 .client-dashboard .dashboard-stat .metric{margin:0;color:#111827!important;font-size:36px;line-height:1.15;font-weight:750!important;letter-spacing:-.04em}
 .client-dashboard .dashboard-stat small{display:flex;align-items:center;gap:7px;margin-top:2px;color:#77818B;font-size:13px}
 .client-dashboard .status-dot{width:9px;height:9px;border-radius:50%}.client-dashboard .dot-success{background:#25B76A}.client-dashboard .dot-danger{background:#E56B6B}
 .client-dashboard .dashboard-panel{margin:0;padding:18px 20px;border:1px solid #E7ECEF!important;border-radius:16px!important;box-shadow:0 4px 14px rgba(20,40,32,.055)!important}
 .client-dashboard .dashboard-panel-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}
 .client-dashboard .dashboard-panel-head h2{margin:0;color:#17212B!important;font-size:20px;line-height:1.3;font-weight:750!important;letter-spacing:-.025em}
 .client-dashboard .dashboard-action-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
 .client-dashboard .dashboard-action{display:flex;align-items:center;gap:12px;min-width:0;min-height:48px;padding:8px 12px;text-align:left;background:#fff!important;border:1px solid #DDE4E8!important;border-radius:12px!important;color:#17212B!important;font-size:14px;font-weight:600!important}
 .client-dashboard .dashboard-action .action-icon{width:38px;height:38px;flex:0 0 38px;border-radius:11px;font-size:20px}.client-dashboard .dashboard-action .action-arrow{margin-left:auto;color:#7C8790;font-size:20px}.client-dashboard .dashboard-action:hover{background:#F8FCF9!important;border-color:#9EDDB7!important}
 .client-dashboard .dashboard-campaign-list{display:grid}.client-dashboard .dashboard-campaign{display:flex;align-items:center;gap:12px;min-width:0;min-height:56px;padding:10px 2px;border-bottom:1px solid #E9EEF0;color:#17212B;text-decoration:none}.client-dashboard .dashboard-campaign:last-child{border-bottom:0}
 .client-dashboard .campaign-check{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:0 0 28px;border-radius:50%;background:#DCFCE8;color:#159B50;font-weight:800}
 .client-dashboard .campaign-name{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:600}.client-dashboard .campaign-name small{color:#7C8790;font-size:13px;font-weight:400}
 .client-dashboard .status-pill{flex:0 0 auto;padding:5px 10px;border-radius:8px;font-size:12px;font-weight:650}.client-dashboard .status-completed,.client-dashboard .status-delivered{background:#DCFCE8;color:#16834A}.client-dashboard .status-partial,.client-dashboard .status-pending{background:#FFF1D6;color:#A66A12}.client-dashboard .status-failed,.client-dashboard .status-disconnected{background:#FEE2E2;color:#B42318}.client-dashboard .status-inactive{background:#EEF1F3;color:#64717B}
 .client-dashboard .campaign-arrow{color:#9AA4AC;font-size:22px}.client-dashboard .dashboard-empty{margin:8px 0;color:#77818B}
 .client-help-floating{position:fixed;z-index:25;right:22px;bottom:24px;display:inline-flex;align-items:center;justify-content:center;gap:9px;min-height:44px;padding:10px 18px;border-radius:999px;background:#25D366;color:#fff!important;box-shadow:0 8px 22px rgba(18,140,72,.26);font-size:14px;font-weight:700;text-decoration:none;white-space:nowrap}.campaign-mobile-cards{display:none}.client-help-floating svg{display:block;width:21px;height:21px;flex:0 0 21px;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
 @media(min-width:768px) and (max-width:1199px){.client-dashboard .dashboard-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.client-help-floating{bottom:18px;right:18px}}
 @media(max-width:767px){.client-dashboard{gap:12px}.connection-status.dashboard-connection-shell{padding:12px 14px}.client-dashboard .dashboard-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.client-dashboard .dashboard-stat{padding:14px;gap:4px}.client-dashboard .dashboard-stat-icon{width:42px;height:42px;border-radius:12px;font-size:22px}.client-dashboard .dashboard-stat .metric{font-size:32px}.client-dashboard .dashboard-stat-label{font-size:13px}.client-dashboard .dashboard-panel{padding:14px}.client-dashboard .dashboard-panel-head h2{font-size:18px}.client-dashboard .dashboard-action-grid{gap:8px}.client-dashboard .dashboard-action{gap:8px;min-height:52px;padding:7px 8px;font-size:12px}.client-dashboard .dashboard-action .action-icon{width:32px;height:32px;flex-basis:32px;font-size:17px}.client-dashboard .dashboard-campaign{gap:8px;min-height:54px}.client-dashboard .campaign-name{font-size:12px}.client-dashboard .campaign-name small{font-size:11px}.client-dashboard .status-pill{padding:4px 7px;font-size:10px}.client-help-floating{position:fixed;right:16px;bottom:calc(92px + env(safe-area-inset-bottom));min-height:44px;padding:10px 16px;gap:8px}.client-help-floating svg{width:20px;height:20px;flex-basis:20px}.tabs button[data-tab]{display:flex!important;flex:1 1 0!important;min-width:0!important}.tabs .more-menu,.tabs #logout{display:none!important}}
 @media(max-width:639px){.campaign-history-desktop{display:none}.campaign-mobile-cards{display:grid;gap:12px}.campaign-mobile-card{min-width:0;padding:14px;background:#fff;border:1px solid #E2E8F0;border-radius:12px;box-shadow:0 2px 8px rgba(15,23,42,.04)}.campaign-mobile-head{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}.campaign-mobile-head h4{min-width:0;flex:1;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;word-break:normal;overflow-wrap:normal;font-size:14px;font-weight:700}.campaign-mobile-status{flex:0 0 auto;max-width:44%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:5px 8px;border-radius:999px;font-size:11px;font-weight:700;background:#EEF2F4;color:#475569}.campaign-mobile-status.status-completed,.campaign-mobile-status.status-delivered{background:#DCFCE8;color:#16834A}.campaign-mobile-status.status-partial,.campaign-mobile-status.status-pending,.campaign-mobile-status.status-scheduled,.campaign-mobile-status.status-paused{background:#FFF1D6;color:#A66A12}.campaign-mobile-status.status-failed{background:#FEE2E2;color:#B42318}.campaign-mobile-status.status-sending{background:#DBEAFE;color:#1D4ED8}.campaign-mobile-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin:14px 0}.campaign-mobile-stat{display:flex;min-width:0;flex-direction:column;gap:3px}.campaign-mobile-stat span{font-size:10px;line-height:1.2;color:#64748B;white-space:nowrap}.campaign-mobile-stat strong{font-size:18px;line-height:1.25;color:#0F172A;font-weight:750}.campaign-mobile-actions{display:flex;justify-content:flex-end;gap:8px}.campaign-mobile-actions button{min-height:36px;padding:7px 14px;border:1px solid #D7E1E5;border-radius:8px;background:#fff;color:#17212B;font-weight:650}.campaign-mobile-actions button[data-report]{background:#16A34A;border-color:#16A34A;color:#fff}}
@media(min-width:1200px){.client-dashboard .dashboard-stats{grid-template-columns:repeat(4,minmax(0,1fr))}}
 html[data-theme="dark"] body:has(.client-dashboard){background:#0B141A!important}html[data-theme="dark"] .connection-status.dashboard-connection-shell{background:#17232B!important;border-color:#334155!important}html[data-theme="dark"] .client-dashboard .dashboard-stat,html[data-theme="dark"] .client-dashboard .dashboard-panel{background:#17232B!important;border-color:#334155!important;color:#F1F5F9!important}
 html[data-theme="dark"] .client-dashboard .dashboard-panel-head h2,html[data-theme="dark"] .client-dashboard .dashboard-stat .metric,html[data-theme="dark"] .client-dashboard .dashboard-action,html[data-theme="dark"] .client-dashboard .dashboard-campaign{color:#F1F5F9!important}
 html[data-theme="dark"] .client-dashboard .dashboard-stat-label,html[data-theme="dark"] .client-dashboard .dashboard-stat small,html[data-theme="dark"] .client-dashboard .campaign-name small{color:#B6C2CC!important}
 html[data-theme="dark"] .client-dashboard .dashboard-action{background:#1E293B!important;border-color:#475569!important}html[data-theme="dark"] .client-dashboard .dashboard-campaign{border-color:#334155}html[data-theme="dark"] .client-dashboard .status-inactive{background:#334155;color:#E2E8F0}
 
/* Mobile shell: header/status stay in flow; five-item navigation stays fixed. */
.more-menu-panel[hidden]{display:none!important}
@media(max-width:767px){
.wrap{padding:12px 12px calc(150px + env(safe-area-inset-bottom))!important}
#app{padding:12px 0 16px!important}
.client-header{position:relative;top:auto;margin:0 0 10px;min-height:54px;flex-wrap:wrap;padding:10px 12px!important}
.client-header .brand{min-width:0;font-size:13px}
.connection-status{position:relative;margin:0 0 12px!important;min-height:30px;display:flex;align-items:center;visibility:visible}
.tabs{position:fixed!important;z-index:40!important;inset:auto 0 0!important;width:100%!important;height:auto!important;min-height:58px;margin:0!important;padding:6px 6px calc(6px + env(safe-area-inset-bottom))!important;display:flex!important;flex-direction:row!important;gap:3px!important;overflow:visible!important;background:#fff!important;border-top:1px solid var(--border)!important;box-shadow:0 -4px 18px rgba(15,23,42,.08)}
.tabs button[data-tab="dashboard"],.tabs button[data-tab="instances"],.tabs button[data-tab="contacts"],.tabs button[data-tab="campaigns"]{display:flex!important;flex:1 1 0!important;min-width:0!important;min-height:44px!important;align-items:center;justify-content:center;flex-direction:column;gap:2px;padding:4px 2px!important;font-size:10px!important;line-height:1.1;white-space:normal!important}
.tabs button[data-tab] svg{width:18px!important;height:18px!important;margin:0!important}
.tabs button[data-tab="templates"],.tabs button[data-tab="webhooks"],.tabs #logout{display:none!important}
.tabs .more-menu{display:block!important;position:relative;flex:1 1 0;min-width:0}
.tabs .more-menu .more-toggle{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:2px;min-height:44px;padding:4px 2px;border:0;background:transparent;color:#334155;font-size:10px;font-weight:600;list-style:none}
.tabs .more-menu .more-toggle:after{content:'•••';font-size:18px;line-height:16px;order:-1}
.tabs .more-menu-panel{position:absolute;right:0;bottom:calc(100% + 8px);z-index:50;min-width:160px}
.dev-credit{padding:16px 8px 8px!important;line-height:1.5}
#content{min-height:40px}#content>.loading{display:flex;align-items:center;gap:9px;min-height:52px;padding:12px;border:1px solid var(--border);border-radius:9px;background:#fff;color:#64748b}
}
</style><link rel="stylesheet" href="/dashboard-theme.css"><main class="wrap"><div id="login" class="card login"><div class="login-brand" aria-label="Auto WhatsApp Sender">${whatsappLogoMarkup()}<span>Auto WhatsApp Sender</span></div><h2>Client Login</h2><label for="username">Username</label><input id="username" autocomplete="username" required maxlength="40"><label for="password">Password</label><input id="password" type="password" autocomplete="current-password" required maxlength="200"><label for="clientCode">Client Code</label><input id="clientCode" autocomplete="off" required maxlength="32"><button class="primary" id="loginBtn">Login</button><p id="loginError" role="alert"></p></div><div id="app" class="hidden"><header class="client-header"><div class="brand">${whatsappLogoMarkup()}Auto WhatsApp Sender</div><span id="tenantTitle" class="client-username">Client</span><button type="button" id="clientThemeToggle" class="theme-toggle" aria-label="Toggle colour theme">Dark mode</button></header><div class="connection-status"><span id="connectionBadge" class="connection-badge" role="status">Checking WhatsApp connection</span></div><nav class="tabs"><button data-tab="dashboard" class="active"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/></svg> Dashboard</button><button data-tab="instances"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 8h8v8H8z"/></svg> Instance</button><button data-tab="contacts"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.2 2.4-5 6-5s6 1.8 6 5M17 8h4M19 6v4M17 15c2.5.2 4 1.8 4 4"/></svg> Contacts</button><button data-tab="campaigns"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 11 18-8-7 18-3-7-8-3Z"/><path d="m11 14 5-5"/></svg> Campaigns</button><button data-tab="templates"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM8 8h8M8 12h8M8 16h5"/></svg> Templates</button><button data-tab="webhooks"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="18" cy="18" r="2"/><path d="m8 11 8-4M8 13l8 4"/></svg> Webhooks</button><div class="more-menu"><button type="button" class="more-toggle" aria-label="Open more options" aria-expanded="false" aria-controls="clientMoreMenu">More</button><div id="clientMoreMenu" class="more-menu-panel" aria-label="More options" hidden><button type="button" data-more-tab="templates" data-more-action="templates">Templates</button><button type="button" data-more-tab="webhooks" data-more-action="webhooks">Webhooks</button><button type="button" data-more-action="help">Help &amp; Support</button><button type="button" data-more-action="logout">Log out</button></div></div><button type="button" id="logout" aria-label="Log out"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 17l5-5-5-5M15 12H3"/><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/></svg><span>Logout</span></button></nav><div id="msg"></div><div id="content"></div><a class="client-help-floating" href="https://wa.me/923046093592" target="_blank" rel="noopener noreferrer" aria-label="Help — Contact developer Muhammad Shahzad on WhatsApp"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 11.7a8.5 8.5 0 0 1-12.6 7.4L3 20l.9-4.6a8.5 8.5 0 1 1 16.6-3.7Z"/><path d="M8.2 8.1c.4-.7.8-.6 1.1-.1l.8 1.3c.2.3.1.6-.2.9l-.5.5c.5 1 1.3 1.8 2.4 2.3l.5-.5c.3-.3.6-.4.9-.2l1.3.8c.5.3.6.7-.1 1.1-.6.5-1.4.7-2.2.4-2.2-.8-4-2.6-4.8-4.8-.3-.8-.1-1.6.4-2.2Z"/></svg><span class="client-help-label">Help</span></a></div><footer class="dev-credit">Developed by Muhammad Shahzad | Need Help? WhatsApp: <a href="https://wa.me/923046093592" target="_blank" rel="noopener noreferrer">03046093592</a></footer></main><script src="/client-dashboard.js" defer></script></html>`;
  const clientPage=(_req,res)=>res.set('Cache-Control','no-store').type('html').send(clientHtml);
  app.get('/client',clientPage);app.get('/client/',clientPage);
  app.get('/client-dashboard.js',(_req,res)=>res.set('Cache-Control','no-store').type('application/javascript').send(clientDashboardScript));
  return {runClientCampaign,runContactImportWorker};
}
