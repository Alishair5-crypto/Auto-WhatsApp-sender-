import express from 'express';
import XLSX from 'xlsx';
import { whatsappLogoMarkup } from './whatsapp-logo.js';
import { imageMediaPayload, extractEvolutionMessageUpdate } from './media.js';
import {randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto';
import { dashboardThemeCss } from './dashboard-theme.js';
import {createEvolutionWebhookSync,createEvolutionWebhookAuthMiddleware,EVOLUTION_WEBHOOK_EVENTS} from './evolution-webhook.js';

export async function registerAdminDashboard(app,{pool,admin,decryptSecret,fetchImpl=globalThis.fetch,providerTimeoutMs=10000,schedule=setImmediate,publicBaseUrl=process.env.PUBLIC_BASE_URL||process.env.RAILWAY_PUBLIC_DOMAIN,webhookLogger=console}) {
  await pool.query(`create table if not exists wa_contacts(
    id bigserial primary key,name text not null,phone text not null,group_name text not null default '',
    notes text not null default '',opted_in boolean not null default false,opted_out_at timestamptz,created_at timestamptz not null default now()
  );
  alter table wa_contacts add column if not exists opted_out_at timestamptz;
  create index if not exists wa_contacts_group_idx on wa_contacts(group_name);
  create table if not exists wa_campaigns(
    id bigserial primary key,name text not null,instance_name text not null,group_name text not null default '',
    message text not null,status text not null check(status in ('scheduled','queued','sending','completed','failed')),
    scheduled_at timestamptz not null,started_at timestamptz,completed_at timestamptz,created_at timestamptz not null default now()
  );
  create table if not exists wa_campaign_messages(
    id bigserial primary key,campaign_id bigint not null references wa_campaigns(id) on delete cascade,
    contact_id bigint references wa_contacts(id) on delete set null,phone text not null,
    status text not null check(status in ('sent','delivered','failed','read')),provider_id text,
    details jsonb not null default '{}',created_at timestamptz not null default now()
  );
  alter table wa_campaign_messages add column if not exists delivered_at timestamptz;
  alter table wa_campaign_messages add column if not exists updated_at timestamptz not null default now();
  alter table wa_campaigns add column if not exists media_url text;
  alter table wa_campaigns add column if not exists contact_ids bigint[] not null default '{}';
  create index if not exists wa_campaign_messages_campaign_idx on wa_campaign_messages(campaign_id,created_at desc);
  create index if not exists wa_campaign_messages_provider_idx on wa_campaign_messages(provider_id);`);
  await pool.query(`create table if not exists wa_admin_instances(
    instance_name text primary key,status text not null default 'Draft',created_at timestamptz not null default now(),updated_at timestamptz not null default now()
  );
  create table if not exists wa_admin_instance_jobs(
    id bigserial primary key,instance_name text not null,status text not null default 'saving',
    step integer not null default 1,error text,qr jsonb,created_at timestamptz not null default now(),updated_at timestamptz not null default now()
  );
  create index if not exists wa_admin_instance_jobs_created_idx on wa_admin_instance_jobs(created_at desc);`);
  await pool.query(`create table if not exists wa_evolution_webhook_deliveries(
    id bigserial primary key,instance_name text not null,client_id bigint,event text not null,received_at timestamptz not null default now()
  );
  create index if not exists wa_evolution_webhook_deliveries_client_received_idx on wa_evolution_webhook_deliveries(client_id,received_at desc);`);
  const router=express.Router();
  router.use('/api/admin',admin);
  const fail=(res,status,error)=>res.status(status).json({success:false,error});
  async function deliverClientWebhookEvent(clientId,event,data){
    const hooks=await pool.query('select id,url,secret_encrypted from wa_client_webhooks where client_id=$1 and enabled=true and $2=any(events)',[clientId,event]);
    console.log('[WEBHOOK] Evolution fanout clientId='+clientId+' event='+event+' endpoints='+hooks.rows.length);
    for(const hook of hooks.rows){let status='failed',responseStatus=null,responseBody='';const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);
      try{const payload=JSON.stringify({id:randomBytes(8).toString('hex'),event,createdAt:new Date().toISOString(),data});const secret=hook.secret_encrypted?decryptSecret(hook.secret_encrypted):'';const signature=secret?createHmac('sha256',secret).update(payload).digest('hex'):'';const upstream=await fetch(hook.url,{method:'POST',headers:{'Content-Type':'application/json','User-Agent':'SlimSmart-Webhook/1.0',...(signature?{'X-Webhook-Signature':'sha256='+signature}:{})},body:payload,signal:controller.signal});responseStatus=upstream.status;responseBody=(await upstream.text()).slice(0,1000);status=upstream.ok?'success':'failed'}catch(error){responseBody=String(error.name==='AbortError'?'Request timed out':error.message||'Delivery failed').slice(0,1000)}finally{clearTimeout(timeout)}
      await pool.query('insert into wa_client_webhook_deliveries(webhook_id,client_id,event,status,response_status,response_body) values($1,$2,$3,$4,$5,$6)',[hook.id,clientId,event,status,responseStatus,responseBody]).catch(error=>console.error('[WEBHOOK] Evolution delivery log failed',error));
      console.log('[WEBHOOK] Evolution endpoint delivery id='+hook.id+' clientId='+clientId+' event='+event+' status='+status+' http='+String(responseStatus||'none'));
    }
  }
  const evolutionWebhookHandler=async(req,res)=>{try{
    const event=String(req.body?.event||'').toUpperCase().replace(/[.\s-]+/g,'_'),data=req.body?.data||{};
    const callbackInstance=String(req.body?.instance||req.body?.instanceName||'');
    const firstUpdate=Array.isArray(data)?data[0]:data;
    const firstReceipt=extractEvolutionMessageUpdate(firstUpdate,req.body);
    const webhookLog=(level,line)=>{const logger=webhookLogger||console;const fn=typeof logger[level]==='function'?logger[level]:console[level];fn.call(logger,line);};
    webhookLog('info','[EVOLUTION WEBHOOK] received instance='+callbackInstance+' event='+event+' keyId='+(firstReceipt.keyId||'none')+' matchedRows=0 oldStatus=none newStatus=none');
    const callbackOwner=callbackInstance?await pool.query('select client_id from wa_client_instances where instance_name=$1',[callbackInstance]):{rows:[{client_id:null}]};
    const tenantClientId=callbackOwner.rows[0]?.client_id;
    if(tenantClientId&&callbackInstance&&['MESSAGES_UPDATE','MESSAGES_UPSERT','CONNECTION_UPDATE','PRESENCE_UPDATE','SEND_MESSAGE'].some(name=>event.includes(name)))await pool.query(`insert into wa_client_instance_webhooks(client_id,instance_name,webhook_configured,webhook_events,last_delivery_at,last_error,updated_at)
      values($1,$2,true,$3,now(),null,now()) on conflict(client_id,instance_name) do update set last_delivery_at=now(),updated_at=now()`,[tenantClientId,callbackInstance,['MESSAGES_UPSERT','MESSAGES_UPDATE','CONNECTION_UPDATE','PRESENCE_UPDATE','SEND_MESSAGE']]);
    if(callbackInstance&&['MESSAGES_UPDATE','MESSAGES_UPSERT','CONNECTION_UPDATE','PRESENCE_UPDATE','SEND_MESSAGE'].some(name=>event.includes(name))){
      await pool.query('insert into wa_evolution_webhook_deliveries(instance_name,client_id,event) values($1,$2,$3)',[callbackInstance,callbackOwner.rows[0]?.client_id??null,event]);
      const clientId=callbackOwner.rows[0]?.client_id;
      const eventName=({MESSAGES_UPSERT:'messages.upsert',MESSAGES_UPDATE:'messages.update',CONNECTION_UPDATE:'connection.update',PRESENCE_UPDATE:'presence.update'})[event];
      if(clientId&&eventName)schedule(()=>deliverClientWebhookEvent(clientId,eventName,data).catch(error=>console.error('[WEBHOOK] Evolution fanout failed clientId='+clientId+' event='+eventName,error)));
    }
    if(event.includes('MESSAGES_UPSERT')){
      const messages=Array.isArray(data)?data:[data];
      for(const message of messages){
        const key=message.key||{},payload=message.message||{};
        if(key.fromMe)continue;
        const text=String(payload.conversation||payload.extendedTextMessage?.text||payload.imageMessage?.caption||'').trim().toLowerCase();
        if(!['stop','unsubscribe','cancel','end','quit'].includes(text))continue;
        const jid=String(key.remoteJid||'').split('@')[0].split(':')[0],phone=jid.replace(/\D/g,'');
        if(phone){const instanceName=String(req.body?.instance||req.body?.instanceName||'');const owner=instanceName?await pool.query('select client_id from wa_client_instances where instance_name=$1',[instanceName]):{rows:[{client_id:null}]};await pool.query("update wa_contacts set opted_in=false,opted_out_at=now() where regexp_replace(phone,'[^0-9]','','g')=$1 and client_id is not distinct from $2",[phone,owner.rows[0]?.client_id??null]);}
      }
    }
    if(event.includes('MESSAGES_UPDATE')){
      const updates=Array.isArray(data)?data:[data];
      const instanceName=String(req.body?.instance||req.body?.instanceName||'');
      if(!instanceName)webhookLog('warn','[EVOLUTION WEBHOOK] messages.update ignored instance=unknown reason=callback instance missing keyId='+(firstReceipt.keyId||'none')+' matchedRows=0 oldStatus=unknown newStatus=unknown');
      const owner=instanceName?await pool.query('select client_id from wa_client_instances where instance_name=$1',[instanceName]):{rows:[],rowCount:0};
      if(instanceName&&!owner.rowCount)webhookLog('warn','[EVOLUTION WEBHOOK] messages.update could not resolve instance owner instance='+instanceName+' keyId='+(firstReceipt.keyId||'none')+' matchedRows=0 oldStatus=unknown newStatus=unknown');
      for(const item of updates){
        const receipt=extractEvolutionMessageUpdate(item,req.body);
        const keyId=receipt.keyId;
        const status=receipt.status;
        if(!keyId||!status){webhookLog('warn','[EVOLUTION WEBHOOK] messages.update ignored instance='+instanceName+' event='+event+' keyId='+(keyId||'none')+' matchedRows=0 oldStatus=unknown newStatus=unknown reason='+(!keyId?'provider keyId missing':'unsupported status')+' rawStatus='+String(receipt.rawStatus??'missing'));continue}
        if(!owner.rowCount){webhookLog('warn','[EVOLUTION WEBHOOK] messages.update skipped instance='+instanceName+' event='+event+' keyId='+keyId+' matchedRows=0 oldStatus=unknown newStatus='+status+' reason=instance owner not found');continue}
        const clientId=owner.rows[0].client_id??null;
        const updated=await pool.query(`with previous as materialized (
          select id,status as old_status from wa_campaign_messages
          where provider_id=$3 and client_id is not distinct from $4
        ), changed as (
          update wa_campaign_messages m
          set status=case when m.status in ('delivered','read') and $1='sent' then m.status else $1 end,
              details=details||$2::jsonb,
              delivered_at=case when $1 in ('delivered','read') then coalesce(delivered_at,now()) else delivered_at end,
              updated_at=now()
          where m.id in (select id from previous)
          returning m.id,m.status as new_status
        )
        select changed.id,previous.old_status,changed.new_status
        from changed join previous using(id)`,[status,JSON.stringify(req.body),String(keyId),clientId]);
        const matchedRows=Number(updated.rowCount??updated.rows.length);
        if(!matchedRows)webhookLog('warn','[EVOLUTION WEBHOOK] delivery receipt unmatched instance='+instanceName+' clientId='+String(clientId)+' event='+event+' keyId='+keyId+' matchedRows=0 oldStatus=unknown newStatus='+status);
        else for(const row of updated.rows)webhookLog('info','[EVOLUTION WEBHOOK] campaign delivery updated instance='+instanceName+' clientId='+String(clientId)+' event='+event+' keyId='+keyId+' matchedRows='+matchedRows+' oldStatus='+String(row.old_status)+' newStatus='+String(row.new_status));
      }
    }
    res.json({success:true});
  }catch(e){console.error('Evolution webhook',e);res.sendStatus(500)}};
  const evolutionWebhookAuth=createEvolutionWebhookAuthMiddleware({pool,logger:webhookLogger});
  app.post('/api/webhooks/evolution',evolutionWebhookAuth,evolutionWebhookHandler);
  app.post('/api/evolution/webhook',evolutionWebhookAuth,evolutionWebhookHandler);
  async function evolution(path,method='GET',body,timeoutMs=providerTimeoutMs,onResponseStatus) {
    const q=await pool.query("select config_value from app_settings where config_key='evolution'");
    const cfg=q.rows[0]?.config_value||{};
    const base=String(process.env.EVOLUTION_API_URL||process.env.EVOLUTION_URL||cfg.url||'').replace(/\/$/,'');
    const key=String(process.env.EVOLUTION_API_KEY||(cfg.encryptedKey?decryptSecret(cfg.encryptedKey):''));
    if(!base||!key) throw Object.assign(new Error('Evolution API credentials are not configured'),{status:503});
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),timeoutMs);
    let response,raw;
    try{response=await fetchImpl(base+path,{method,headers:{apikey:key,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:controller.signal});if(onResponseStatus)onResponseStatus(response.status);raw=await response.text()}
    catch(error){if(error.name==='AbortError')throw Object.assign(new Error(`Evolution API timed out after ${timeoutMs / 1000} seconds. Check that the shared WhatsApp server is online, then retry.`),{status:504});throw Object.assign(new Error('Could not reach Evolution API. Check the server URL and network.'),{status:502})}
    finally{clearTimeout(timeout)}
    let data; try{data=JSON.parse(raw)}catch{data={message:raw}};
    if(!response.ok){const detail=data?.response?.message||data?.message||data?.error||data?.response?.error||data?.errors?.[0]?.message||raw||'Evolution API request failed';throw Object.assign(new Error(String(Array.isArray(detail)?detail.join('; '):detail).slice(0,600)),{status:response.status,provider:data})}
    if(data?.error===true)throw Object.assign(new Error(data.message||'Evolution API could not generate the QR code'),{status:502,provider:data});
    return data;
  }
  const webhookSync=createEvolutionWebhookSync({pool,evolution,publicBaseUrl});
  app.locals.syncEvolutionWebhook=webhookSync.syncEvolutionWebhook;
  app.locals.syncEvolutionWebhooksOnStartup=webhookSync.syncAllEvolutionWebhooks;
  // Verify the shared Evolution provider during startup; never log credentials.
  try{const check=await evolution('/instance/fetchInstances');const checkRows=Array.isArray(check)?check:(check.instances||[]);console.log('Evolution fetchInstances: '+checkRows.length+' instance(s)');console.log('Evolution Check: Online')}catch(error){console.error('Evolution fetchInstances failed:',error.message);console.log('Evolution Check: Offline')}
  router.get('/api/admin/evolution-status',async(_req,res)=>{try{const data=await evolution('/instance/fetchInstances');const rows=Array.isArray(data)?data:(data.instances||[]);res.json({evolution:'Online',instances_count:rows.length,error:null})}catch(error){res.json({evolution:'Offline',instances_count:0,error:error.message||'Evolution connection failed'})}});
  router.get('/api/admin/templates',async(_req,res)=>{try{const q=await pool.query('select t.id,c.username as tenant_name,t.name,t.body,t.updated_at from wa_client_templates t join wa_clients c on c.id=t.client_id order by t.updated_at desc limit 500');res.json({success:true,templates:q.rows})}catch(e){console.error(e);fail(res,500,'Could not load client templates')}});
  router.get('/api/admin/dashboard',async(_req,res)=>{try{
    const [i,totals,clients,adminOwned,clientInstances,adminInstances]=await Promise.all([
      evolution('/instance/fetchInstances').catch(()=>[]),
      pool.query(`select (select count(*)::int from wa_contacts) contacts,
        (select count(*)::int from wa_campaigns) campaigns,
        (select count(*)::int from wa_campaign_messages where status in ('sent','delivered','read')) messages_sent`),
      pool.query(`select c.id client_id,c.username client_username,
        (select count(*)::int from wa_contacts x where x.client_id=c.id)::int contacts,
        (select count(*)::int from wa_campaigns x where x.client_id=c.id)::int campaigns,
        (select count(*)::int from wa_campaign_messages x where x.client_id=c.id and x.status in ('sent','delivered','read'))::int messages_sent
        from wa_clients c order by c.username`),
      pool.query(`select (select count(*)::int from wa_contacts where client_id is null) contacts,
        (select count(*)::int from wa_campaigns where client_id is null) campaigns,
        (select count(*)::int from wa_campaign_messages where client_id is null and status in ('sent','delivered','read')) messages_sent`),
      pool.query('select instance_name,client_id from wa_client_instances order by created_at desc'),
      pool.query('select instance_name,status from wa_admin_instances order by created_at desc')
    ]);
    const instances=Array.isArray(i)?i:(i.instances||[]);
    const providerState=new Map(instances.map(x=>[x.instance?.instanceName||x.instanceName||x.name,x.connectionStatus||x.instance?.state||x.instance?.status]));
    const clientInstanceCounts=new Map(),clientConnectedCounts=new Map();
    for(const row of clientInstances.rows){
      const id=String(row.client_id);
      clientInstanceCounts.set(id,(clientInstanceCounts.get(id)||0)+1);
      if(providerState.get(row.instance_name)==='open')clientConnectedCounts.set(id,(clientConnectedCounts.get(id)||0)+1);
    }
    const clientNames=new Set(clientInstances.rows.map(row=>row.instance_name));
    const adminNames=new Set(adminInstances.rows.map(row=>row.instance_name));
    const knownNames=new Set([...clientNames,...adminNames]);
    const providerOnly=instances.filter(x=>!knownNames.has(x.instance?.instanceName||x.instanceName||x.name));
    const totalNames=new Set([...knownNames,...instances.map(x=>x.instance?.instanceName||x.instanceName||x.name).filter(Boolean)]);
    const total=totals.rows[0]||{contacts:0,campaigns:0,messages_sent:0};
    const breakdown=clients.rows.map(row=>({clientId:row.client_id,clientUsername:row.client_username,instances:clientInstanceCounts.get(String(row.client_id))||0,connected:clientConnectedCounts.get(String(row.client_id))||0,contacts:Number(row.contacts||0),campaigns:Number(row.campaigns||0),messagesSent:Number(row.messages_sent||0)}));
    const admin=adminOwned.rows[0]||{contacts:0,campaigns:0,messages_sent:0};
    const adminConnected=adminInstances.rows.filter(row=>providerState.get(row.instance_name)==='open').length+providerOnly.filter(x=>(x.connectionStatus||x.instance?.state||x.instance?.status)==='open').length;
    breakdown.push({clientId:null,clientUsername:'Admin / Unassigned',instances:adminInstances.rows.length+providerOnly.length,connected:adminConnected,contacts:Number(admin.contacts||0),campaigns:Number(admin.campaigns||0),messagesSent:Number(admin.messages_sent||0)});
    res.json({success:true,stats:{instances:totalNames.size,connected:instances.filter(x=>(x.connectionStatus||x.instance?.state||x.instance?.status)==='open').length,contacts:Number(total.contacts||0),campaigns:Number(total.campaigns||0),messagesSent:Number(total.messages_sent||0)},breakdown});
  }catch(e){console.error(e);fail(res,e.status||500,e.message||'Dashboard unavailable')}});
  router.get('/api/admin/instances',async(_req,res)=>{try{
    // The database is the ownership/source-of-truth registry. Evolution is an
    // optional live-status overlay: an outage must not hide persisted instances.
    let rows=[],providerError=null;
    try{const data=await evolution('/instance/fetchInstances');rows=Array.isArray(data)?data:(data.instances||[])}
    catch(error){providerError=String(error.message||'Evolution provider unavailable').slice(0,300)}
    const [db,adminDb]=await Promise.all([
      pool.query('select i.id,i.instance_name,i.client_id,c.username client_username from wa_client_instances i left join wa_clients c on c.id=i.client_id order by i.created_at desc'),
      pool.query('select instance_name,status from wa_admin_instances order by created_at desc')
    ]);
    const clientOwners=new Map(db.rows.map(row=>[row.instance_name,row]));
    const adminOwners=new Map(adminDb.rows.map(row=>[row.instance_name,row]));
    const providerRows=rows.map(x=>{const name=x.instance?.instanceName||x.instanceName||x.name,clientOwner=clientOwners.get(name),adminOwner=adminOwners.get(name);const ownerType=clientOwner?(adminOwner?'conflict':'client'):(adminOwner?'admin':'provider-only');return {name,status:((x.connectionStatus||x.instance?.state||x.instance?.status)==='open'?'Connected':((x.connectionStatus||x.instance?.state||x.instance?.status)==='close'?'Disconnected':'QR Pending')),ownerType,ownerSource:clientOwner?(adminOwner?'wa_client_instances + wa_admin_instances':'wa_client_instances'):(adminOwner?'wa_admin_instances':'evolution_provider'),ownerClientId:clientOwner?.client_id??null,ownerUsername:clientOwner?.client_username??null}});
    const known=new Set(providerRows.map(x=>x.name));
    for(const row of db.rows){if(!known.has(row.instance_name)){const adminOwner=adminOwners.has(row.instance_name);providerRows.push({id:row.id,name:row.instance_name,status:'Unavailable',ownerType:adminOwner?'conflict':'client',ownerSource:adminOwner?'wa_client_instances + wa_admin_instances':'wa_client_instances',ownerClientId:row.client_id,ownerUsername:row.client_username});}}
    for(const row of adminDb.rows){if(!known.has(row.instance_name)&&!clientOwners.has(row.instance_name))providerRows.push({name:row.instance_name,status:'Unavailable',ownerType:'admin',ownerSource:'wa_admin_instances',ownerClientId:null,ownerUsername:null});}
    res.json({success:true,providerAvailable:!providerError,providerError,instances:providerRows});
  }catch(e){fail(res,e.status||500,e.message||'Could not load instances')}});
  router.post('/api/admin/evolution/sync-webhook',async(req,res)=>{try{
    const name=String(req.body?.instanceName||'').trim();
    const results=name?[await webhookSync.syncEvolutionWebhook(name)]:await webhookSync.syncAllEvolutionWebhooks();
    res.json({success:results.length>0&&results.every(item=>item.sha256Match===true),instances:results});
  }catch(error){console.error('Evolution webhook sync endpoint failed:',error.message);fail(res,error.status||502,error.message||'Webhook synchronization failed')}});
  router.post('/api/admin/instances/sync',async(_req,res)=>{try{
    const data=await evolution('/instance/fetchInstances');const rows=Array.isArray(data)?data:(data.instances||[]);
    const existing=new Set(rows.map(x=>x.instance?.instanceName||x.instanceName||x.name).filter(Boolean));
    const db=await pool.query('select id,instance_name from wa_client_instances order by created_at');
    const repaired=[];for(const row of db.rows){if(existing.has(row.instance_name))continue;await evolution('/instance/create','POST',{instanceName:row.instance_name,qrcode:true,integration:'WHATSAPP-BAILEYS'});repaired.push(row.instance_name);}
    const verify=await evolution('/instance/fetchInstances');const verifiedRows=Array.isArray(verify)?verify:(verify.instances||[]);const verified=new Set(verifiedRows.map(x=>x.instance?.instanceName||x.instanceName||x.name));
    const missing=db.rows.map(x=>x.instance_name).filter(name=>!verified.has(name));
    console.log('Evolution Sync: repaired='+repaired.length+' missing='+missing.length);
    res.json({success:true,repaired,missing,instances_count:verifiedRows.length});
  }catch(e){console.error('Evolution sync failed:',e.message);fail(res,e.status||502,e.message)}});
  async function runAdminInstanceJob(jobId,name){
    const update=async(status,step,extra={})=>pool.query('update wa_admin_instance_jobs set status=$2,step=$3,error=$4,qr=$5,updated_at=now() where id=$1',[jobId,status,step,extra.error||null,extra.qr||null]);
    try{
      await update('creating_evolution',2);
      let data;
      try{data=await evolution('/instance/create','POST',{instanceName:name,qrcode:true,integration:'WHATSAPP-BAILEYS'},10000)}
      catch(error){
        if(error.status===400||error.status===409){
          const existing=await evolution('/instance/fetchInstances','GET',undefined,10000),rows=Array.isArray(existing)?existing:(existing.instances||[]);
          data=rows.find(x=>(x.instance?.instanceName||x.instanceName||x.name)===name);
          if(!data)throw error;
        }else throw error;
      }
      await update('getting_qr',3);
      const hasCreateQr=Boolean(data?.base64||data?.qrcode?.base64||data?.qrCode?.base64||data?.qrcode?.code||data?.qr);
      const [verifyData,qrData]=await Promise.all([
        evolution('/instance/fetchInstances','GET',undefined,10000),
        hasCreateQr?Promise.resolve(data):evolution('/instance/connect/'+encodeURIComponent(name),'GET',undefined,10000)
      ]);
      const verifyRows=Array.isArray(verifyData)?verifyData:(verifyData.instances||[]);
      if(!verifyRows.some(x=>(x.instance?.instanceName||x.instanceName||x.name)===name)){
        throw Object.assign(new Error('Evolution: Instance was not found after creation; no success reported.'),{status:502});
      }
      await pool.query("update wa_admin_instances set status='QR Pending',updated_at=now() where instance_name=$1",[name]);
      const qr=qrData?.qrcode||qrData?.qr||qrData?.base64?qrData:null;
      if(!qr||!(qr.base64||qr.qrcode?.base64||qr.qrCode?.base64))throw Object.assign(new Error('Evolution did not return a QR code. Try Refresh.'),{status:502});
      await ensureWebhook(name,10000);
      await update('completed',3,{qr});
    }catch(error){
      const timedOut=/timed out/i.test(error.message||'')||error.name==='AbortError';
      const message=timedOut?'Failed to create: Evolution timeout. Try again.':String(error.message||'Could not create instance').slice(0,500);
      await update('failed',0,{error:message});
      await pool.query("update wa_admin_instances set status='Failed',updated_at=now() where instance_name=$1",[name]).catch(()=>{});
    }
  }
  router.post('/api/admin/instances',async(req,res)=>{try{
    const name=String(req.body?.name||'shahzad').trim();
    if(!/^[A-Za-z0-9_-]{1,64}$/.test(name))return fail(res,400,'Invalid instance name');
    const saved=await pool.query("insert into wa_admin_instances(instance_name,status) values($1,'Creating') on conflict(instance_name) do update set status='Creating',updated_at=now() returning instance_name",[name]);
    const job=await pool.query("insert into wa_admin_instance_jobs(instance_name,status,step) values($1,'saving',1) returning id",[name]);
    const jobId=job.rows[0].id;
    res.status(202).json({success:true,jobId,instance:name,step:1,status:'saving'});
    schedule(()=>runAdminInstanceJob(jobId,name).catch(error=>console.error('Instance job failed:',error.message)));
  }catch(e){console.error('Instance draft save failed:',e.message);fail(res,500,e.message||'Could not save instance draft')}});
  router.get('/api/admin/instances/jobs/:id',async(req,res)=>{try{
    const q=await pool.query('select id,instance_name,status,step,error,qr,created_at,updated_at from wa_admin_instance_jobs where id=$1',[req.params.id]);
    if(!q.rowCount)return fail(res,404,'Creation job not found');
    res.json({success:true,job:q.rows[0]});
  }catch(e){fail(res,500,'Could not read creation progress')}});
  router.delete('/api/admin/instances/drafts/:name',async(req,res)=>{try{
    const name=String(req.params.name||'').trim();
    await pool.query("delete from wa_admin_instances where instance_name=$1 and status in ('Draft','Failed')",[name]);
    res.json({success:true});
  }catch(e){fail(res,500,'Could not delete draft')}});

  async function ensureWebhook(name){
    const diagnostic=await webhookSync.syncEvolutionWebhook(name);
    return {...diagnostic,events:EVOLUTION_WEBHOOK_EVENTS};
  }
  async function assertAdminInstanceAccess(name,res){const owned=await pool.query('select client_id from wa_client_instances where instance_name=$1 and client_id is not null',[name]);if(owned.rowCount){fail(res,403,'Tenant-owned instances cannot be controlled by the admin instance action');return false}return true}
  router.get('/api/admin/instances/:name/connect',async(req,res)=>{try{const name=String(req.params.name||'').trim();if(!name)return fail(res,400,'Instance name is required');if(!await assertAdminInstanceAccess(name,res))return;const data=await evolution('/instance/connect/'+encodeURIComponent(name),'GET',undefined,providerTimeoutMs);const webhook=await ensureWebhook(name,10000);res.json({success:true,data,webhookStatus:'Active',webhookWarning:null,webhookEvents:webhook.events})}catch(e){console.error('Evolution QR connect failed:',e.status,e.message,e.provider||'');fail(res,e.status||502,e.message)}});
  router.get('/api/admin/instances/:name/status',async(req,res)=>{try{res.json({success:true,data:await evolution('/instance/connectionState/'+encodeURIComponent(req.params.name))})}catch(e){fail(res,e.status||502,e.message)}});
  router.post('/api/admin/instances/:name/restart',async(req,res)=>{try{const name=String(req.params.name||'').trim();if(!name)return fail(res,400,'Instance name is required');if(!await assertAdminInstanceAccess(name,res))return;await ensureWebhook(name,4000);res.json({success:true,data:await evolution('/instance/restart/'+encodeURIComponent(name),'PUT',{},6000)})}catch(e){console.error('Evolution reconnect failed:',e.status,e.message,e.provider||'');fail(res,e.status||502,e.message)}});
  router.post('/api/admin/instances/:id/disconnect',async(req,res)=>{try{
    const name=String(req.params.id||'').trim();
    if(!name)return fail(res,400,'Instance name is required');
    if(!await assertAdminInstanceAccess(name,res))return;
    const data=await evolution('/instance/logout/'+encodeURIComponent(name),'DELETE',undefined,10000);
    res.json({success:true,status:'Disconnected',data});
  }catch(e){console.error('Instance disconnect failed:',e.message);fail(res,e.status||502,e.message||'Could not disconnect instance')}});
  router.delete('/api/admin/instances/:name',async(req,res)=>{try{const name=String(req.params.name||'').trim();if(!name)return fail(res,400,'Instance name is required');const saved=await pool.query('select id from wa_client_instances where instance_name=$1',[name]);let providerDeleted=false,providerError=null;try{await evolution('/instance/delete/'+encodeURIComponent(name),'DELETE');providerDeleted=true}catch(error){providerError=error.message||'Evolution delete failed';if(!saved.rowCount&&!/instance not found|not found|does not exist/i.test(providerError))throw error;}const db=await pool.query('delete from wa_client_instances where instance_name=$1 returning id',[name]);res.json({success:true,providerDeleted,databaseDeleted:db.rowCount>0,providerError:providerDeleted?null:providerError})}catch(e){fail(res,e.status||502,e.message)}});
  router.get('/api/admin/contacts/duplicates',async(_req,res)=>{try{
    const [clients,groups]=await Promise.all([
      pool.query('select id,username from wa_clients order by username'),
      pool.query(`with raw as (
        select id,client_id,regexp_replace(coalesce(phone,''),'[^0-9]','','g') digits from wa_contacts where client_id is not null
      ), normalized as (
        select id,client_id,case when digits like '0092%' then substring(digits from 3) when digits ~ '^03[0-9]{9}$' then '92'||substring(digits from 2) when digits ~ '^3[0-9]{9}$' then '92'||digits when digits ~ '^923[0-9]{9}$' then digits else '' end normalized_phone from raw
      ), duplicate_groups as (
        select client_id,normalized_phone,count(*)::int duplicate_count,array_agg(id order by id) record_ids from normalized where normalized_phone<>'' group by client_id,normalized_phone having count(*)>1
      )
      select d.client_id,c.username client_username,row_number() over(partition by d.client_id order by d.normalized_phone)::int group_number,d.duplicate_count,d.record_ids from duplicate_groups d join wa_clients c on c.id=d.client_id order by c.username,group_number`)
    ]);
    const summary=clients.rows.map(client=>{const owned=groups.rows.filter(group=>String(group.client_id)===String(client.id));return {clientId:client.id,clientUsername:client.username,duplicateGroups:owned.length,duplicateRecords:owned.reduce((sum,group)=>sum+Number(group.duplicate_count||0),0)}});
    const safeGroups=groups.rows.map(group=>({clientId:group.client_id,clientUsername:group.client_username,groupNumber:group.group_number,duplicateCount:Number(group.duplicate_count),recordIds:group.record_ids}));
    res.json({success:true,summary,groups:safeGroups,totals:{duplicateGroups:safeGroups.length,duplicateRecords:safeGroups.reduce((sum,group)=>sum+group.duplicateCount,0)}});
  }catch(e){console.error('Client duplicate report failed',e);fail(res,500,'Could not generate duplicate report')}});
  router.get('/api/admin/contacts',async(req,res)=>{try{
    const term=String(req.query.search||'').slice(0,100),group=String(req.query.group||'').slice(0,100);
    const q=await pool.query("select id,name,phone,group_name as \"group\",notes,opted_in,created_at from wa_contacts where client_id is null and ($1='' or name ilike '%'||$1||'%' or phone ilike '%'||$1||'%') and ($2='' or group_name=$2) order by created_at desc limit 2000",[term,group]);
    const groups=await pool.query("select distinct group_name from wa_contacts where client_id is null and group_name<>'' order by group_name");
    const invalid=await pool.query("select w.id,w.name,w.phone,coalesce(c.username,'Admin') owner from wa_contacts w left join wa_clients c on c.id=w.client_id where length(regexp_replace(w.phone,'[^0-9]','','g'))<>12 or regexp_replace(w.phone,'[^0-9]','','g') !~ '^923[0-9]{9}$' order by w.created_at desc limit 500");
    res.json({success:true,contacts:q.rows,groups:groups.rows.map(x=>x.group_name),invalidContacts:invalid.rows});
  }catch(e){console.error(e);fail(res,500,'Could not load contacts')}});
  router.post('/api/admin/contacts/parse',async(req,res)=>{try{
    const raw=String(req.body?.fileBase64||'').replace(/^data:[^,]+,/,'');
    if(!raw||raw.length>12000000)return fail(res,400,'Choose a file smaller than 9 MB');
    const workbook=XLSX.read(Buffer.from(raw,'base64'),{type:'buffer'});
    const sheet=workbook.Sheets[workbook.SheetNames[0]];
    const rows=XLSX.utils.sheet_to_json(sheet,{defval:'',raw:false});
    const contacts=rows.map(row=>{const clean={};for(const [k,v] of Object.entries(row)){const key=String(k).toLowerCase().replace(/[^a-z]/g,'');if(['name','phone','group','groupname','notes','optedin'].includes(key))clean[key==='groupname'?'group':key==='optedin'?'opted_in':key]=v}return clean}).filter(x=>x.name&&x.phone);
    res.json({success:true,contacts:contacts.slice(0,5000),total:contacts.length});
  }catch(e){console.error(e);fail(res,400,'Could not read file. Use a valid CSV or XLSX with Name and Phone columns')}});
  router.post('/api/admin/contacts/import',async(req,res)=>{try{
    const rows=Array.isArray(req.body?.contacts)?req.body.contacts:[];
    if(!rows.length||rows.length>5000)return fail(res,400,'Upload between 1 and 5000 contacts');
    let inserted=0,duplicates=0,invalid=0;
    for(const row of rows){
      const name=String(row.name||'').trim().slice(0,160),rawPhone=String(row.phone||'').replace(/\D/g,''),phone=/^03\d{9}$/.test(rawPhone)?'92'+rawPhone.slice(1):rawPhone;
      if(!name||phone.length!==12||!/^923\d{9}$/.test(phone)){invalid++;continue}
      const q=await pool.query("insert into wa_contacts(name,phone,group_name,notes,opted_in) values($1,$2,$3,$4,$5) on conflict(phone) where client_id is null do nothing returning id",[name,phone,String(row.group||'').trim().slice(0,100),String(row.notes||'').slice(0,1000),row.opted_in===true||String(row.opted_in).toLowerCase()==='true'||String(row.opted_in)==='1']);
      if(q.rowCount)inserted++;else duplicates++;
    }
    res.json({success:true,inserted,duplicates,invalid});
  }catch(e){console.error(e);fail(res,500,'Contact import failed')}});
  router.post('/api/admin/contacts/:id/opt-out',async(req,res)=>{try{const q=await pool.query('update wa_contacts set opted_in=false,opted_out_at=now() where id=$1 and client_id is null returning id',[req.params.id]);if(!q.rowCount)return fail(res,404,'Contact not found');res.json({success:true,optedIn:false})}catch(e){fail(res,500,'Could not update consent')}});
  router.delete('/api/admin/contacts/:id',async(req,res)=>{try{const q=await pool.query('delete from wa_contacts where id=$1 and client_id is null returning id',[req.params.id]);if(!q.rowCount)return fail(res,404,'Contact not found');res.json({success:true})}catch(e){fail(res,500,'Could not delete contact')}});
  async function runCampaign(id){
    try{
    const q=await pool.query("update wa_campaigns set status='sending',started_at=now() where id=$1 and client_id is null and status in ('scheduled','queued') returning *",[id]);if(!q.rowCount)return;
    const campaign=q.rows[0];
    const localHour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Karachi',hour:'2-digit',hourCycle:'h23'}).format(new Date()));
    if(localHour<9||localHour>=18){
      const next=new Date();next.setUTCHours(4,0,0,0);if(next<=new Date())next.setUTCDate(next.getUTCDate()+1);
      await pool.query("update wa_campaigns set status='scheduled',scheduled_at=$2 where id=$1 and client_id is null",[id,next]);return;
    }
    const connection=await evolution('/instance/connectionState/'+encodeURIComponent(campaign.instance_name));
    if((connection.instance?.state||connection.state||connection.instance?.connectionStatus)!=='open'){await pool.query("update wa_campaigns set status='failed',completed_at=now() where id=$1 and client_id is null",[id]);await pool.query("insert into wa_campaign_messages(campaign_id,phone,status,details) values($1,'','failed',$2)",[id,{error:'WhatsApp instance is not connected'}]);return}
    const daily=await pool.query("select count(*)::int total from wa_campaign_messages where client_id is null and status in ('sent','delivered','read') and created_at >= date_trunc('day',now() at time zone 'Asia/Karachi') at time zone 'Asia/Karachi'");
    let remaining=Math.max(0,500-daily.rows[0].total);
    const targets=await pool.query("select c.id,c.name,c.phone from wa_contacts c where c.client_id is null and c.opted_in=true and ((cardinality($2::bigint[])>0 and c.id=any($2::bigint[])) or (cardinality($2::bigint[])=0 and ($1::text='' or c.group_name=$1))) order by c.id",[campaign.group_name||'',campaign.contact_ids||[]]);
    if(!targets.rows.length){await pool.query("update wa_campaigns set status='failed',completed_at=now() where id=$1 and client_id is null",[id]);await pool.query("insert into wa_campaign_messages(campaign_id,phone,status,details) values($1,'','failed',$2)",[id,{error:'No opted-in contacts matched this campaign'}]);return}
    for(const contact of targets.rows){
      const consent=await pool.query('select opted_in from wa_contacts where id=$1 and client_id is null',[contact.id]);
      if(!consent.rows[0]?.opted_in){await pool.query("insert into wa_campaign_messages(campaign_id,contact_id,phone,status,details) values($1,$2,$3,'failed',$4)",[id,contact.id,contact.phone,{error:'Contact opted out before send'}]);continue}
      if(remaining<=0){await pool.query("insert into wa_campaign_messages(campaign_id,contact_id,phone,status,details) values($1,$2,$3,'failed',$4)",[id,contact.id,contact.phone,{error:'Daily campaign limit reached'}]);continue}
      const body=campaign.message.replace(/\{\{\s*name\s*\}\}/gi,contact.name);
      try{
        let result;
        if(campaign.media_url){
          const image=imageMediaPayload(campaign.media_url);
          console.log('Evolution image payload mimetype='+image.mimetype);
          result=await evolution('/message/sendMedia/'+encodeURIComponent(campaign.instance_name),'POST',{number:contact.phone,mediatype:'image',mimetype:image.mimetype,media:image.media,caption:body,fileName:'campaign-image'});
        }else result=await evolution('/message/sendText/'+encodeURIComponent(campaign.instance_name),'POST',{number:contact.phone,text:body});
        await pool.query("insert into wa_campaign_messages(campaign_id,contact_id,phone,status,provider_id,details) values($1,$2,$3,'sent',$4,$5)",[id,contact.id,contact.phone,result.key?.id||null,result]);remaining--;await new Promise(resolve=>setTimeout(resolve,1000));
      }catch(e){
        await pool.query("insert into wa_campaign_messages(campaign_id,contact_id,phone,status,details) values($1,$2,$3,'failed',$4)",[id,contact.id,contact.phone,{error:e.message}]);
      }
    }
    await pool.query("update wa_campaigns set status='completed',completed_at=now() where id=$1 and client_id is null",[id]);
    }catch(error){console.error('Campaign execution failed',error);await pool.query("update wa_campaigns set status='failed',completed_at=now() where id=$1 and client_id is null and status='sending'",[id]).catch(()=>{});await pool.query("insert into wa_campaign_messages(campaign_id,phone,status,details) values($1,'','failed',$2)",[id,{error:String(error.message||'Campaign execution failed').slice(0,500)}]).catch(()=>{});}
  }
  router.post('/api/admin/campaigns',async(req,res)=>{try{
    const name=String(req.body?.name||'Campaign').trim().slice(0,120),instance=String(req.body?.instance||'').trim(),message=String(req.body?.message||'').trim(),group=String(req.body?.group||'').trim(),mediaUrl=String(req.body?.mediaData||req.body?.mediaUrl||'').trim(),contactIds=Array.isArray(req.body?.contactIds)?[...new Set(req.body.contactIds.map(Number).filter(x=>Number.isSafeInteger(x)&&x>0))]:[],scheduled=req.body?.scheduledAt?new Date(req.body.scheduledAt):new Date();
    if(!instance||(!message&&!mediaUrl)||message.length>4000)return fail(res,400,'Instance and a message or image are required');
    if(mediaUrl){
      if(mediaUrl.startsWith('data:')){
        const match=mediaUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
        if(!match)return fail(res,400,'Image must be JPG, PNG or WEBP');
        if(match[2].length>7*1024*1024)return fail(res,413,'Compressed image must be smaller than 5 MB');
      }else{try{const u=new URL(mediaUrl);if(u.protocol!=='https:'||u.username||u.password||/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(u.hostname))throw new Error()}catch{return fail(res,400,'Image URL must be a public HTTPS URL')}}
    }
    if(contactIds.length>5000)return fail(res,400,'Select no more than 5000 contacts');
    if(Number.isNaN(scheduled.getTime())||scheduled.getTime()<Date.now()-60000)return fail(res,400,'Schedule must be a valid future date/time');
    if(contactIds.length){const eligible=await pool.query('select count(*)::int total from wa_contacts where id=any($1::bigint[]) and client_id is null and opted_in=true',[contactIds]);if(eligible.rows[0].total!==contactIds.length)return fail(res,400,'One or more selected contacts are missing or have not opted in')}
    const q=await pool.query("insert into wa_campaigns(name,instance_name,group_name,message,media_url,contact_ids,status,scheduled_at) values($1,$2,$3,$4,$5,$6,$7,$8) returning id,status,scheduled_at",[name,instance,group,message,mediaUrl||null,contactIds,scheduled.getTime()>Date.now()+30000?'scheduled':'queued',scheduled]);
    if(q.rows[0].status==='queued')runCampaign(q.rows[0].id).catch(e=>console.error('Campaign failed',e));
    res.status(201).json({success:true,campaign:q.rows[0]});
  }catch(e){console.error(e);fail(res,500,'Could not create campaign')}});
  router.get('/api/admin/campaigns',async(_req,res)=>{try{
    const q=await pool.query("select c.id,c.name,c.instance_name,c.group_name,c.message,c.status,c.scheduled_at,c.started_at,c.completed_at,count(m.id)::int total,count(m.id) filter(where m.status='sent')::int sent,count(m.id) filter(where m.status='failed')::int failed,count(m.id) filter(where m.status='delivered')::int delivered,count(m.id) filter(where m.status='read')::int read from wa_campaigns c left join wa_campaign_messages m on m.campaign_id=c.id and m.client_id is null where c.client_id is null group by c.id order by c.created_at desc limit 200");
    res.json({success:true,campaigns:q.rows});
  }catch(e){console.error(e);fail(res,500,'Could not load campaigns')}});
  router.get('/api/admin/campaigns/:id/report',async(req,res)=>{try{
    const q=await pool.query("select phone,status,provider_id,details,created_at from wa_campaign_messages where campaign_id=$1 and client_id is null order by created_at desc",[req.params.id]);
    res.json({success:true,messages:q.rows});
  }catch(e){fail(res,500,'Could not load report')}});
  app.get('/api/admin/dashboard-meta',admin,async(_req,res)=>res.json({success:true,version:1}));
  const page=(_req,res)=>res.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'").set('Cache-Control','no-store').type('html').send(adminHtml);
  app.get('/dashboard-theme.css',(_req,res)=>res.set('Cache-Control','public, max-age=300').type('text/css').send(dashboardThemeCss));
  app.get('/dashboard-theme.js',(_req,res)=>res.set('Cache-Control','no-store').type('application/javascript').send("(()=>{const root=document.documentElement,store=window['local'+'Storage'];try{const legacy=location.pathname.startsWith('/client')?'client-dashboard-theme':'admin-dashboard-theme';const mode=store.getItem('dashboard-theme')||store.getItem(legacy)||'light';root.dataset.theme=mode==='dark'?'dark':'light';store.setItem('dashboard-theme',root.dataset.theme)}catch{root.dataset.theme='light'}})()"));
  app.get('/admin-theme.js',(_req,res)=>res.set('Cache-Control','no-store').type('application/javascript').send("(()=>{const root=document.documentElement,store=window['local'+'Storage'];try{root.dataset.theme=store.getItem('admin-dashboard-theme')==='dark'?'dark':'light'}catch{root.dataset.theme='light'}})()"));
  app.get('/admin-dashboard.js',(_req,res)=>res.set('Cache-Control','no-store').type('application/javascript').send(adminScript));
  app.get('/',page);
  app.get('/dashboard',page);
  app.get('/instances',page);
  app.get('/contacts',page);
  app.get('/campaigns',page);
  app.get('/templates',page);app.get('/webhooks',page);app.get('/help',page);
  app.use(router);
  const timer=setInterval(async()=>{try{
    const q=await pool.query("select id from wa_campaigns where client_id is null and status='scheduled' and scheduled_at<=now() order by scheduled_at limit 5");
    for(const row of q.rows)runCampaign(row.id).catch(e=>console.error('Scheduled campaign failed',e));
  }catch(e){console.error('Campaign scheduler',e)}},15000);timer.unref();
}
const adminScript = `(()=>{const eyeOn='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',eyeOff='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7s-3.6 7-10 7c-1.1 0-2.1-.2-3-.6"/></svg>';function attach(input){if(!input||input.dataset.eyeToggleReady==='1'||!input.parentElement)return;input.dataset.eyeToggleReady='1';input.type='password';input.style.paddingRight='44px';const host=input.parentElement;if(getComputedStyle(host).position==='static')host.style.position='relative';const b=document.createElement('button');b.type='button';b.className='password-eye-toggle';b.setAttribute('aria-label','Show password');b.setAttribute('aria-pressed','false');b.innerHTML=eyeOn;b.style.cssText='position:absolute;right:7px;top:50%;transform:translateY(-50%);width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;padding:5px;border:0;background:transparent;color:#64748b;cursor:pointer;z-index:2';const paint=()=>{const svg=b.querySelector('svg');if(svg)svg.style.cssText='width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round'};paint();b.addEventListener('click',()=>{const show=input.type==='password';input.type=show?'text':'password';b.setAttribute('aria-label',show?'Hide password':'Show password');b.setAttribute('aria-pressed',String(show));b.innerHTML=show?eyeOff:eyeOn;paint()});host.appendChild(b)}function labels(root=document){root.querySelectorAll('table').forEach(t=>{let h=[...t.querySelectorAll('thead th')].map(x=>x.textContent.trim());if(!h.length){const r=t.querySelector('tr');if(r)h=[...r.querySelectorAll('th')].map(x=>x.textContent.trim())}t.querySelectorAll('tbody tr').forEach(r=>[...r.children].forEach((c,i)=>{if(c.tagName==='TD'&&h[i]&&!c.dataset.label)c.dataset.label=h[i]}))})}function scan(root=document){root.querySelectorAll('input[type="password"]').forEach(attach);labels(root)}scan();new MutationObserver(()=>scan()).observe(document.documentElement,{childList:true,subtree:true})})();(()=>{const root=document.documentElement,key='dashboard-theme',store=window['local'+'Storage'];let mode='light';try{mode=store.getItem(key)==='dark'?'dark':'light'}catch{}root.dataset.theme=mode;const toggle=document.getElementById('themeToggle');if(toggle){const paint=()=>{toggle.textContent=root.dataset.theme==='dark'?'Light mode':'Dark mode';toggle.setAttribute('aria-pressed',String(root.dataset.theme==='dark'))};paint();toggle.addEventListener('click',()=>{mode=root.dataset.theme==='dark'?'light':'dark';root.dataset.theme=mode;try{store.setItem(key,mode)}catch{}paint()})}})();
const $=id=>document.getElementById(id);let path=location.pathname,authenticated=false,contacts=[],instances=[];let adminRenderSequence=0;const adminApiCache=new Map(),adminApiPending=new Map();
function enhanceTables(){document.querySelectorAll('#content table').forEach(t=>{const labels=[...t.querySelectorAll('tr:first-child th')].map(x=>x.textContent.trim());t.querySelectorAll('tr').forEach(r=>[...r.querySelectorAll('td')].forEach((d,i)=>d.dataset.label=labels[i]||'Detail'));if(t.dataset.paged)return;const rows=[...t.querySelectorAll('tr')].filter(r=>r.querySelector('td'));if(!rows.length)return;t.dataset.paged='1';let page=0;const size=10,tools=document.createElement('div'),search=document.createElement('input'),filter=document.createElement('select'),prev=document.createElement('button'),next=document.createElement('button'),info=document.createElement('span');tools.className='table-tools';search.type='search';search.placeholder='Search records';search.setAttribute('aria-label','Search table records');filter.setAttribute('aria-label','Filter records');const filterColumn=Array.from({length:Math.max(0,labels.length-1)},(_,i)=>i+1).find(i=>{const vals=[...new Set(rows.map(r=>r.cells[i]?.textContent.trim()).filter(Boolean))];return vals.length>1&&vals.length<=20});if(filterColumn===undefined){filter.hidden=true}else{const values=[...new Set(rows.map(r=>r.cells[filterColumn]?.textContent.trim()).filter(Boolean))];filter.add(new Option('All '+(labels[filterColumn]||'values'),'') );values.forEach(v=>filter.add(new Option(v,v)))}prev.type='button';prev.textContent='Previous';next.type='button';next.textContent='Next';tools.append(search,filter,prev,info,next);t.parentElement.insertBefore(tools,t);const draw=()=>{const term=search.value.toLowerCase(),selected=filter.value,matched=rows.filter(r=>r.textContent.toLowerCase().includes(term)&&(!selected||r.cells[filterColumn]?.textContent.trim()===selected)),pages=Math.max(1,Math.ceil(matched.length/size));page=Math.min(page,pages-1);const visible=new Set(matched.slice(page*size,(page+1)*size));rows.forEach(r=>r.hidden=!visible.has(r));info.textContent='Page '+(page+1)+' of '+pages+' · '+matched.length+' records';prev.disabled=page===0;next.disabled=page>=pages-1};search.oninput=()=>{page=0;draw()};filter.onchange=()=>{page=0;draw()};prev.onclick=()=>{page=Math.max(0,page-1);draw()};next.onclick=()=>{page++;draw()};draw()})}
const cardObserver=new MutationObserver(enhanceTables);cardObserver.observe($('content'),{childList:true,subtree:true});
let pendingButton=null;function validateAction(e){const b=e.target.closest('button');if(!b||!/save|send|connect|reconnect|refresh|create|import|add|unlock|test/i.test(b.textContent||''))return;const root=b.closest('section')||b.closest('.card')||document;let first=null;root.querySelectorAll('input,select,textarea').forEach(el=>{if(!el.required)return;let error=el.parentElement.querySelector(':scope > .field-error');if(!el.checkValidity()){if(!error){error=document.createElement('span');error.className='field-error';el.insertAdjacentElement('afterend',error)}error.textContent=el.validationMessage||'This field is required';el.classList.add('is-invalid');if(!first)first=el}else if(error){error.remove();el.classList.remove('is-invalid')}});if(first){e.preventDefault();e.stopImmediatePropagation();first.focus()}}document.addEventListener('click',e=>{validateAction(e)},true);document.addEventListener('click',e=>{if(e.defaultPrevented)return;const b=e.target.closest('button');if(!b||b.disabled||b.id==='unlock'||b.id==='createInstance'||b.id==='sendCampaign'||b.matches('[data-connect],[data-refresh],[data-restart],[data-disconnect]')||!/save|send|connect|reconnect|refresh|create|import|add|test/i.test(b.textContent||''))return;pendingButton=b;b.disabled=true;b.classList.add('is-loading')},false);document.addEventListener('input',e=>{const el=e.target;if(!el.matches('input,select,textarea'))return;const error=el.parentElement.querySelector(':scope > .field-error');if(error&&el.checkValidity()){error.remove();el.classList.remove('is-invalid')}},true);
function say(t){$('msg').textContent=t;$('msg').classList.remove('hidden')}function fieldError(id,message){const el=$(id);if(!el)return;let n=$(id+'Error');if(!n){n=document.createElement('span');n.id=id+'Error';n.className='field-error';el.insertAdjacentElement('afterend',n)}n.textContent=message;el.classList.add('is-invalid');el.setAttribute('aria-invalid','true');el.focus()}async function api(url,opts={},timeoutMs=15000){const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),timeoutMs);try{const r=await fetch(url,{credentials:'include',...opts,signal:controller.signal,headers:{'Content-Type':'application/json',...opts.headers}});const j=await r.json().catch(()=>({error:'Invalid server response'}));if(r.status===401&&url!=='/api/admin/login'){authenticated=false;showLogin()}if(!r.ok)throw Error(r.status===401?'Wrong Admin Key':(j.error||'Request failed'));return j}catch(e){if(e.name==='AbortError')throw Error('Server Error, try again');if(e instanceof TypeError)throw Error('Server Error, try again');throw e}finally{clearTimeout(timeout);if(pendingButton){pendingButton.disabled=false;pendingButton.classList.remove('is-loading');pendingButton=null}}}
const rawAdminApi=api;api=async(url,opts={},timeoutMs=15000)=>{const method=String(opts.method||'GET').toUpperCase();if(method!=='GET'){adminApiCache.clear();return rawAdminApi(url,opts,timeoutMs)}const cached=adminApiCache.get(url);if(cached&&Date.now()-cached.at<8000)return cached.value;if(adminApiPending.has(url))return adminApiPending.get(url);const pending=rawAdminApi(url,opts,timeoutMs).then(value=>{adminApiCache.set(url,{at:Date.now(),value});return value}).finally(()=>adminApiPending.delete(url));adminApiPending.set(url,pending);return pending};
function prefetchAdminSections(page){const routes={dashboard:['/api/admin/instances','/api/admin/contacts?search='],instances:['/api/admin/contacts?search=','/api/admin/campaigns'],contacts:['/api/admin/campaigns','/api/admin/templates'],campaigns:['/api/admin/instances','/api/admin/contacts?search='],templates:['/api/admin/campaigns','/api/admin/instances'],webhooks:['/api/admin/instances']};(routes[page]||[]).forEach(url=>api(url).catch(()=>{}))}
function showLogin(){$('login').classList.remove('hidden');$('app').classList.add('hidden')}
async function unlock(e){if(e){e.preventDefault();e.stopPropagation()}const adminKey=String($('adminKey').value||'').trim();if(!adminKey){$('loginMsg').textContent='Enter Admin Key';$('adminKey').focus();return}const b=$('unlock');$('loginMsg').textContent='Checking…';b.disabled=true;b.classList.add('is-loading');try{await api('/api/admin/login',{method:'POST',credentials:'include',body:JSON.stringify({adminKey})});authenticated=true;$('adminKey').value='';$('login').classList.add('hidden');$('app').classList.remove('hidden');await render()}catch(err){const message=err.message==='Wrong Admin Key'?'Wrong Admin Key':'Server Error, try again';$('loginMsg').textContent=message;fieldError('adminKey',message)}finally{b.disabled=false;b.classList.remove('is-loading')}}
$('unlock').addEventListener('click',unlock);$('adminKey').addEventListener('keydown',e=>{if(e.key==='Enter')unlock()});$('logout').onclick=async()=>{try{await api('/api/admin/logout',{method:'POST',body:'{}'})}catch{}authenticated=false;showLogin()};
document.querySelector('.nav')?.addEventListener('click',event=>{const link=event.target.closest('a[href]');if(!link||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;const href=link.getAttribute('href');if(!['/','/instances','/contacts','/campaigns','/templates','/webhooks'].includes(href))return;event.preventDefault();if(path===href)return;const moreToggle=document.querySelector('.nav .more-toggle'),morePanel=document.getElementById('adminMoreMenu');if(moreToggle)moreToggle.setAttribute('aria-expanded','false');if(morePanel)morePanel.hidden=true;document.querySelectorAll('.nav a').forEach(item=>item.classList.toggle('active',item===link));path=href;history.pushState({adminPath:href},'',href);void render().then(()=>prefetchAdminSections(path==='/'?'dashboard':path.slice(1))).catch(()=>{});});
window.addEventListener('popstate',()=>{path=location.pathname;document.querySelectorAll('.nav a').forEach(item=>item.classList.toggle('active',item.getAttribute('href')===path));void render()});
document.addEventListener('click',event=>{const toggle=event.target.closest('.nav .more-toggle');if(!toggle)return;const panel=document.getElementById('adminMoreMenu');const open=toggle.getAttribute('aria-expanded')!=='true';toggle.setAttribute('aria-expanded',String(open));if(panel)panel.hidden=!open});

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function loadInstances(){const j=await api('/api/admin/instances');instances=j.instances;const badge=$('connectionBadge');if(badge){const connected=instances.some(x=>x.status==='Connected');badge.textContent=connected?'WhatsApp Connected':'WhatsApp Disconnected';badge.dataset.state=connected?'connected':'disconnected'}return instances}
async function loadEvolutionStatus(){const el=$('evolutionHealth');if(!el)return;try{const j=await api('/api/admin/evolution-status');el.innerHTML='<span class="health-dot '+(j.evolution==='Online'?'online':'offline')+'"></span>Evolution '+esc(j.evolution)+(j.error?' · '+esc(j.error):'');el.dataset.state=j.evolution.toLowerCase()}catch(e){el.innerHTML='<span class="health-dot offline"></span>Evolution Offline · '+esc(e.message);el.dataset.state='offline'}}
async function render(){if(!authenticated){showLogin();return}const sequence=++adminRenderSequence,renderApi=async(...args)=>{const value=await api(...args);if(sequence!==adminRenderSequence){const stale=new Error('Stale dashboard render');stale.name='StaleRenderError';throw stale}return value};$('app').classList.remove('hidden');$('login').classList.add('hidden');const page=path==='/instances'?'instances':path==='/contacts'?'contacts':path==='/campaigns'?'campaigns':path==='/templates'?'templates':path==='/webhooks'?'webhooks':path==='/help'?'help':'dashboard';document.querySelectorAll('.nav a').forEach(a=>a.classList.toggle('active',a.getAttribute('href')===(page==='dashboard'?'/':('/'+page))));$('heading').textContent=page[0].toUpperCase()+page.slice(1);
try{$('content').innerHTML='<section class="loading" role="status">Loading workspace…</section>';if(page==='dashboard'){const j=await renderApi('/api/admin/dashboard');await loadEvolutionStatus();const badge=$('connectionBadge');if(badge){const connected=Number(j.stats.connected)>0;badge.textContent=connected?'WhatsApp Connected':'WhatsApp Disconnected';badge.dataset.state=connected?'connected':'disconnected'}const clientRows=(j.breakdown||[]).map(x=>'<tr><td>'+esc(x.clientUsername)+'</td><td>'+x.instances+'</td><td>'+x.connected+'</td><td>'+x.contacts+'</td><td>'+x.campaigns+'</td><td>'+x.messagesSent+'</td></tr>').join('')||'<tr><td colspan="6" class="empty-state">No client data yet.</td></tr>';$('content').innerHTML='<div class="grid">'+[['Instances',j.stats.instances],['Connected',j.stats.connected],['Contacts',j.stats.contacts],['Campaigns',j.stats.campaigns],['Messages Sent',j.stats.messagesSent]].map(x=>'<div class="card"><div class="muted">'+x[0]+'</div><div class="metric">'+x[1]+'</div></div>').join('')+'</div><section><h3>Global client breakdown</h3><p class="muted">Global totals include every tenant plus Admin / Unassigned records.</p><div class="tablewrap"><table><thead><tr><th>Client</th><th>Instances</th><th>Connected</th><th>Contacts</th><th>Campaigns</th><th>Messages sent</th></tr></thead><tbody>'+clientRows+'</tbody></table></div></section><section><h3>Quick actions</h3><div class="row"><a href="/instances"><button>Manage instances</button></a><a href="/contacts"><button>Import contacts</button></a><a href="/campaigns"><button>Create campaign</button></a></div></section>'}
if(page==='templates'){const j=await renderApi('/api/admin/templates');$('content').innerHTML='<section><h3>Client message templates</h3><p class="muted">Read-only overview. Templates remain owned by their client tenant.</p><div class="tablewrap"><table><tr><th>Tenant</th><th>Template</th><th>Message</th><th>Updated</th></tr>'+j.templates.map(t=>'<tr><td>'+esc(t.tenant_name)+'</td><td>'+esc(t.name)+'</td><td>'+esc(t.body)+'</td><td>'+new Date(t.updated_at).toLocaleString()+'</td></tr>').join('')+'</table></div></section>'}
if(page==='webhooks'){const list=await loadInstances();$('content').innerHTML='<section><h3>Evolution webhook health</h3><p>Webhook registration is managed server-side. API credentials and webhook tokens are never displayed.</p><div class="tablewrap"><table><tr><th>Instance</th><th>Connection</th></tr>'+list.map(x=>'<tr><td>'+esc(x.name||x.instanceName||x.instance?.instanceName||'WhatsApp instance')+'</td><td>'+esc(x.status||x.connectionStatus||'Unknown')+'</td></tr>').join('')+'</table></div><p class="muted">If delivery status or opt-out events are delayed, verify the Evolution webhook configuration and instance status.</p></section>'}
if(page==='help')$('content').innerHTML='<section><h3>Help & support</h3><p>Use Instances to connect WhatsApp, Contacts to import opted-in contacts, and Campaigns to schedule messaging.</p><p>Developed by Muhammad Shahzad | Need Help? WhatsApp: <a href="https://wa.me/923046093592" target="_blank" rel="noopener noreferrer">03046093592</a></p></section>';
if(page==='instances'){
await loadEvolutionStatus();
$('content').innerHTML='<section><div class="row" style="justify-content:space-between"><h3>Instances</h3><button class="primary" id="syncInstances">↻ Sync / Repair</button></div><p class="muted">Sync checks saved tenant instances against Evolution and repairs missing provider instances.</p><div id="syncMessage" role="status"></div></section><section><h3>Create instance</h3><div class="row"><input id="instanceName" required value="shahzad" placeholder="Instance name"><button class="primary" id="createInstance">＋ Create Instance</button></div><div id="creationProgress" aria-live="polite"></div><p class="muted">Scan the QR code with WhatsApp → Linked devices. QR refreshes every 30 seconds.</p><dialog id="instanceQrModal" style="border:0;border-radius:14px;padding:20px;width:min(94vw,520px);max-height:90vh;overflow:auto"><div class="row" style="justify-content:space-between"><h3>WhatsApp QR Code</h3><button type="button" id="qrClose">Close</button></div><div id="qrbox"></div></dialog></section><section><h3>Instances</h3><div id="instancesList" class="tablewrap"><p class="muted">Loading instances independently…</p></div></section>';
const rows=list=>'<table><thead><tr><th>Name</th><th>Status</th><th>Owner / Source</th><th>Actions</th></tr></thead><tbody>'+(list.map(x=>'<tr><td>'+esc(x.name)+'</td><td>'+esc(x.status)+'</td><td>'+esc(x.ownerType==='client'?'Client · '+(x.ownerUsername||x.ownerClientId):x.ownerType==='admin'?'Admin · wa_admin_instances':x.ownerType==='conflict'?'Ownership conflict':'Evolution only · '+(x.ownerSource||'unknown'))+'</td><td class="row instance-actions"><button class="primary" data-connect="'+esc(x.name)+'">Connect / QR</button><button type="button" data-refresh="'+esc(x.name)+'" aria-label="Refresh QR">↻</button><button type="button" data-restart="'+esc(x.name)+'" aria-label="Reconnect">⟳</button><details class="instance-more"><summary aria-label="More instance actions">•••</summary><div><button class="danger" data-disconnect="'+esc(x.name)+'">Disconnect</button><button class="danger" data-delete="'+esc(x.name)+'">Delete</button></div></details></td></tr>').join('')||'<tr><td colspan="4" class="empty-state">No instances found.</td></tr>')+'</tbody></table>';
function showInstanceActionError(message){const host=$('content');if(!host)return;let el=$('instanceActionError');if(!el){el=document.createElement('div');el.id='instanceActionError';el.className='qr-error';el.setAttribute('role','alert');host.prepend(el)}el.textContent=String(message||'Instance action failed')}
function setInstanceButtonLoading(button,label='Loading…'){if(!button.dataset.originalText)button.dataset.originalText=button.textContent;button.disabled=true;button.textContent=label}function resetInstanceButton(button){button.disabled=false;if(button.dataset.originalText){button.textContent=button.dataset.originalText;delete button.dataset.originalText}}
function bindInstanceActions(){document.querySelectorAll('[data-connect],[data-refresh]').forEach(b=>b.onclick=async()=>{setInstanceButtonLoading(b);try{await showQr(b.dataset.connect||b.dataset.refresh)}finally{resetInstanceButton(b)}});document.querySelectorAll('[data-restart]').forEach(b=>b.onclick=async()=>{setInstanceButtonLoading(b);try{await renderApi('/api/admin/instances/'+encodeURIComponent(b.dataset.restart)+'/restart',{method:'POST',body:'{}'},10000);say('Reconnect requested.');resetInstanceButton(b);await showQr(b.dataset.restart)}catch(e){showInstanceActionError(e.message)}finally{resetInstanceButton(b)}});document.querySelectorAll('[data-disconnect]').forEach(b=>b.onclick=async()=>{const name=b.dataset.disconnect;if(!confirm('Are you sure?'))return;setInstanceButtonLoading(b);try{await renderApi('/api/admin/instances/'+encodeURIComponent(name)+'/disconnect',{method:'POST',body:'{}'},10000);say('Disconnected successfully.');resetInstanceButton(b);loadInstances().then(list=>{if($('instancesList')){$('instancesList').innerHTML=rows(list);bindInstanceActions()}}).catch(e=>showInstanceActionError(e.message))}catch(e){showInstanceActionError(e.message);resetInstanceButton(b)}});document.querySelectorAll('[data-delete]').forEach(b=>b.onclick=async()=>{if(!confirm('Delete instance '+b.dataset.delete+'?'))return;try{await renderApi('/api/admin/instances/'+encodeURIComponent(b.dataset.delete),{method:'DELETE'});instances=instances.filter(x=>x.name!==b.dataset.delete);$('instancesList').innerHTML=rows(instances);bindInstanceActions()}catch(e){say(e.message)}})}
loadInstances().then(list=>{if($('instancesList')){$('instancesList').innerHTML=rows(list);bindInstanceActions()}}).catch(e=>{if($('instancesList'))$('instancesList').innerHTML='<p class="qr-error">Could not load instances: '+esc(e.message)+' <button id="reloadInstances">Retry</button></p>';if($('reloadInstances'))$('reloadInstances').onclick=()=>render()});
$('qrClose').onclick=()=>{if(window.qrTimer)clearInterval(window.qrTimer);window.qrTimer=null;$('instanceQrModal').close()};
async function createInstanceFlow(name){
 const button=$('createInstance'),progress=$('creationProgress');button.disabled=true;button.textContent='Creating...';
 const draw=(step,error='')=>{const labels=['Saving in database','Creating in Evolution','Getting QR code'];progress.innerHTML=error?'<div role="alert" style="padding:14px;margin-top:12px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;border-radius:10px"><strong>'+esc(error)+'</strong><div class="row" style="margin-top:12px"><button type="button" id="retryInstance">Retry</button><button type="button" id="deleteDraft">Delete Draft</button></div></div>':'<section style="margin-top:12px"><strong>Creating instance “'+esc(name)+'”… Step '+step+'/3</strong><ol style="padding-left:22px;margin-bottom:0">'+labels.map((label,i)=>'<li style="padding:5px 0;color:'+(i+1<step?'#15803d':i+1===step?'#1d4ed8':'#64748b')+'">'+(i+1<step?'✓':i+1===step?'◌':'○')+' '+label+(i+1===1&&step>1?' — Saved':'')+'</li>').join('')+'</ol></section>'};
 try{
  draw(1);const started=await renderApi('/api/admin/instances',{method:'POST',body:JSON.stringify({name})});draw(2);
  const deadline=Date.now()+25000;let job;
  while(Date.now()<deadline){const state=await renderApi('/api/admin/instances/jobs/'+started.jobId);job=state.job;if(job.status==='failed')throw Error(job.error||'Failed to create instance. Try again.');if(job.status==='completed')break;draw(job.step||2);await new Promise(resolve=>setTimeout(resolve,500))}
  if(!job||job.status!=='completed')throw Error('Failed to create: Evolution timeout. Try again.');
  draw(3);progress.innerHTML='<section role="status" style="margin-top:12px;color:#166534">Instance created. QR code is ready.</section>';
  await loadInstances().then(list=>{if($('instancesList')){$('instancesList').innerHTML=rows(list);bindInstanceActions()}});
  await showQr(name,job.qr);
 }catch(error){
  draw(0,error.message||'Failed to create instance. Try again.');
  $('retryInstance')?.addEventListener('click',()=>createInstanceFlow(name));
  $('deleteDraft')?.addEventListener('click',async()=>{const del=$('deleteDraft');del.disabled=true;try{await renderApi('/api/admin/instances/drafts/'+encodeURIComponent(name),{method:'DELETE'});progress.innerHTML='<p class="muted">Draft deleted.</p>'}catch(e){del.disabled=false;draw(0,e.message)}})
 }finally{button.disabled=false;button.textContent='＋ Create Instance'}
}
$('createInstance').onclick=()=>{const name=String($('instanceName').value||'').trim();if(!name)return fieldError('instanceName','Enter an instance name.');createInstanceFlow(name)};
$('syncInstances').onclick=async()=>{const b=$('syncInstances');b.disabled=true;b.classList.add('is-loading');try{const j=await renderApi('/api/admin/instances/sync',{method:'POST',body:'{}'});$('syncMessage').textContent='Sync complete. Repaired: '+j.repaired.length+'. Still missing: '+j.missing.length+'.';const list=await loadInstances();$('instancesList').innerHTML=rows(list);bindInstanceActions()}catch(e){$('syncMessage').textContent='Evolution Sync: '+e.message}finally{b.disabled=false;b.classList.remove('is-loading')}}
}if(page==='contacts'){$('content').innerHTML='<section><h3>Import contacts</h3><p class="muted">CSV/XLSX columns: Name, Phone, Group, Notes, Opted_In. Only explicitly opted-in contacts are eligible for campaigns.</p><div class="row"><input type="file" id="file" accept=".csv,.xlsx,.xls" required><button id="preview">Preview file</button><button class="primary" id="saveContacts" disabled>Import contacts</button></div><div id="previewBox"></div></section><section><div class="row" style="justify-content:space-between"><h3>Client duplicate report</h3><button type="button" id="duplicateReport">Run read-only report</button></div><div id="duplicateReportBox"></div></section><section><div class="row"><input id="search" placeholder="Search name or phone"><button id="searchBtn">Search</button></div><div id="contactTable"></div></section>';
$('duplicateReport').onclick=async()=>{const button=$('duplicateReport'),box=$('duplicateReportBox');button.disabled=true;box.textContent='Generating read-only report…';try{const j=await renderApi('/api/admin/contacts/duplicates');const summaries=(j.summary||[]).map(x=>'<tr><td>'+esc(x.clientUsername)+'</td><td>'+x.duplicateGroups+'</td><td>'+x.duplicateRecords+'</td></tr>').join('');const groups=(j.groups||[]).map(x=>'<tr><td>'+esc(x.clientUsername)+'</td><td>'+x.groupNumber+'</td><td>'+x.duplicateCount+'</td><td>'+esc((x.recordIds||[]).join(', '))+'</td></tr>').join('');box.innerHTML='<p class="muted">Duplicate groups: '+j.totals.duplicateGroups+' · Duplicate records: '+j.totals.duplicateRecords+'. Phone numbers are intentionally not returned or displayed.</p><h4>Per-client summary</h4><div class="tablewrap"><table><thead><tr><th>Client</th><th>Duplicate groups</th><th>Duplicate records</th></tr></thead><tbody>'+summaries+'</tbody></table></div><h4>Duplicate groups and record IDs</h4><div class="tablewrap"><table><thead><tr><th>Client</th><th>Group</th><th>Count</th><th>Record IDs</th></tr></thead><tbody>'+groups+'</tbody></table></div>'}catch(e){box.textContent=e.message||'Could not generate duplicate report'}finally{button.disabled=false}};
$('preview').onclick=async()=>{const f=$('file').files[0];if(!f)return say('Choose a CSV or XLSX file.');try{const bytes=new Uint8Array(await f.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i++)binary+=String.fromCharCode(bytes[i]);const j=await renderApi('/api/admin/contacts/parse',{method:'POST',body:JSON.stringify({fileBase64:btoa(binary)})});contacts=j.contacts;$('previewBox').innerHTML='<p>'+contacts.length+' of '+j.total+' rows ready. First 10:</p><pre>'+esc(JSON.stringify(contacts.slice(0,10),null,2))+'</pre>';if(contacts.length)$('saveContacts').disabled=false}catch(e){say(e.message)}};
$('saveContacts').onclick=async()=>{try{const j=await renderApi('/api/admin/contacts/import',{method:'POST',body:JSON.stringify({contacts})});say('Imported '+j.inserted+'; duplicates '+j.duplicates+'; invalid '+j.invalid);loadContacts()}catch(e){say(e.message)}};
$('searchBtn').onclick=loadContacts;loadContacts()}
if(page==='campaigns'){await loadInstances();const c=await renderApi('/api/admin/contacts');$('content').innerHTML='<section><h3>New campaign</h3><div class="form"><label>Campaign name<input id="campName" required value="New campaign"></label><label>Connected instance<select id="campInstance" required>'+instances.map(x=>'<option value="'+esc(x.name)+'">'+esc(x.name)+' — '+esc(x.status)+'</option>').join('')+'</select></label><label>Contact group (optional)<select id="campGroup"><option value="">All groups</option>'+c.groups.map(g=>'<option>'+esc(g)+'</option>').join('')+'</select></label><label>Choose individual contacts (optional; overrides group filter)<select id="campContacts" multiple size="6">'+c.contacts.filter(x=>x.opted_in).map(x=>'<option value="'+x.id+'">'+esc(x.name)+' — '+esc(x.phone)+'</option>').join('')+'</select></label><label>Message template<select id="campTemplate"><option value="custom">Custom message</option><option value="consent">Consent First Message + Auto WhatsApp Sender Picture</option><option value="slim">Auto WhatsApp Sender Offer + Product Picture</option><option value="fairness">Fairness Cream Offer + Product Picture</option></select></label><label>Message text / image caption<textarea id="campMessage" required maxlength="4000" placeholder="Hello {{name}}, ..."></textarea></label><label>Message type<select id="campMode"><option value="text">Text Only</option><option value="image">Image + Caption</option></select></label><label id="campImageWrap" hidden>Product picture (JPG / PNG / WEBP, up to 10 MB)<input id="campImageFile" type="file" accept="image/jpeg,image/png,image/webp"></label><div id="imagePreview" class="muted">Image preview will appear here. Image and caption are sent together in one WhatsApp message.</div><p class="muted">The three product templates require a picture. The image is compressed in your browser before upload and sent as one image-with-caption message.</p><label>Schedule (optional)<input id="campTime" type="datetime-local"></label><button class="primary" id="sendCampaign">➤ Send now / Schedule</button></div></section><section><h3>Campaign reports</h3><div id="campaignTable"></div></section>';const templates={consent:{name:'Consent First Message + Auto WhatsApp Sender Picture',text:'Hello {{name}}, may we share details about Auto WhatsApp Sender with you? Reply YES if you would like to receive product information, or STOP to opt out.'},slim:{name:'Auto WhatsApp Sender Offer + Product Picture',text:'Hello {{name}}, discover our Auto WhatsApp Sender product. Reply for product details and current availability. Reply STOP to opt out.'},fairness:{name:'Fairness Cream Offer + Product Picture',text:'Hello {{name}}, discover our skincare cream. Reply for product details and current availability. Reply STOP to opt out.'}};let compressedImage='';$('campTemplate').onchange=()=>{const t=templates[$('campTemplate').value];if(t){$('campName').value=t.name;$('campMessage').value=t.text;$('campMode').value='image'}else $('campMode').value='text';$('campImageWrap').hidden=$('campMode').value!=='image';$('campImageFile').required=$('campMode').value==='image'};$('campMode').onchange=()=>{$('campImageWrap').hidden=$('campMode').value!=='image';$('campImageFile').required=$('campMode').value==='image'&&!compressedImage};$('campImageFile').onchange=async()=>{$('campMode').value='image';$('campImageWrap').hidden=false;const file=$('campImageFile').files[0];compressedImage='';$('imagePreview').textContent='';if(!file)return;if(file.size>10*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type)){say('Choose a JPG, PNG or WEBP image up to 10 MB.');$('campImageFile').value='';return}try{const source=await createImageBitmap(file);const scale=Math.min(1,1800/Math.max(source.width,source.height));const canvas=document.createElement('canvas');canvas.width=Math.round(source.width*scale);canvas.height=Math.round(source.height*scale);canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);let blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.86));for(let q=.78;blob.size>4*1024*1024&&q>=.4;q-=.12)blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',q));if(!blob||blob.size>5*1024*1024)throw Error('Could not compress image below 5 MB');compressedImage='data:image/jpeg;base64,'+await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(blob)});$('imagePreview').innerHTML='<img class="qr" alt="Product image preview" src="'+compressedImage+'"><p>Original: '+(file.size/1024/1024).toFixed(2)+' MB · '+source.width+' × '+source.height+' px</p><p>Compressed: '+(blob.size/1024/1024).toFixed(2)+' MB · '+canvas.width+' × '+canvas.height+' px</p>'}catch(e){say(e.message||'Image processing failed')}};$('sendCampaign').onclick=async()=>{const button=$('sendCampaign');let loading=false;try{const mode=$('campMode').value;if(mode==='image'&&!compressedImage)throw Error('Upload a product picture for Image + Caption.');button.disabled=true;button.classList.add('is-loading');button.textContent='Sending…';loading=true;const j=await renderApi('/api/admin/campaigns',{method:'POST',body:JSON.stringify({name:$('campName').value,instance:$('campInstance').value,group:$('campGroup').value,message:$('campMessage').value,mediaData:mode==='image'?compressedImage:'',contactIds:Array.from($('campContacts').selectedOptions).map(o=>Number(o.value)),scheduledAt:$('campTime').value?new Date($('campTime').value).toISOString():null})});say('Campaign '+j.campaign.status+' created. Image and caption will be sent together in one WhatsApp message.');await loadCampaigns()}catch(e){if($('campMode').value==='image'&&!compressedImage)fieldError('campImageFile',e.message);else fieldError('campMessage',e.message);say(e.message)}finally{if(loading){button.disabled=false;button.classList.remove('is-loading');button.textContent='➤ Send now / Schedule'}}};loadCampaigns()}}
catch(e){if(sequence!==adminRenderSequence||e.name==='StaleRenderError')return;say(e.message);$('content').innerHTML='<section class="error-state" role="alert">'+esc(e.message)+' <button id="retry">Retry</button></section>';if($('retry'))$('retry').onclick=render}}
async function loadContacts(){try{const j=await api('/api/admin/contacts?search='+encodeURIComponent($('search')?.value||''));const invalid=j.invalidContacts||[];$('contactTable').innerHTML=(invalid.length?'<section><h3>Contacts with invalid phone numbers</h3><p class="muted">These contacts are not in the required Pakistan format (12 digits: 92 + 10 digits). Review and correct them before sending.</p><div class="tablewrap"><table><thead><tr><th>Name</th><th>Phone</th><th>Owner</th><th>Digits</th></tr></thead><tbody>'+invalid.map(c=>'<tr><td>'+esc(c.name)+'</td><td>'+esc(c.phone)+'</td><td>'+esc(c.owner)+'</td><td>'+String(String(c.phone||'').replace(/\\D/g,'').length)+'</td></tr>').join('')+'</tbody></table></div></section>':'')+'<section><h3>Saved Admin contacts</h3><div class="tablewrap"><table><thead><tr><th>Name</th><th>Phone</th><th>Group</th><th>Opt-in</th><th>Actions</th></tr></thead ><tbody>'+((j.contacts||[]).map(c=>'<tr><td>'+esc(c.name)+'</td><td>'+esc(c.phone)+'</td><td>'+esc(c.group)+'</td><td>'+ (c.opted_in?'Yes':'No')+'</td><td>'+(c.opted_in?'<button class="danger" data-optout="'+c.id+'">Opt out</button> ':'')+'<button class="danger" data-remove="'+c.id+'">Delete</button></td></tr>').join('')||'<tr><td colspan="5" class="empty-state">No contacts yet. Import opted-in contacts to get started.</td></tr>')+'</tbody></table></div></section>';document.querySelectorAll('[data-optout]').forEach(b=>b.onclick=async()=>{if(!confirm('Mark this contact as opted out?'))return;await api('/api/admin/contacts/'+b.dataset.optout+'/opt-out',{method:'POST',body:'{}'});loadContacts()});document.querySelectorAll('[data-remove]').forEach(b=>b.onclick=async()=>{if(!confirm('Delete this contact?'))return;await api('/api/admin/contacts/'+b.dataset.remove,{method:'DELETE'});loadContacts()})}catch(e){say(e.message)}}
async function loadCampaigns(){try{const j=await api('/api/admin/campaigns');$('campaignTable').innerHTML='<div class="tablewrap"><table><thead><tr><th>Name</th><th>Status</th><th>Total</th><th>Sent</th><th>Delivered</th><th>Read</th><th>Failed</th><th></th></tr></thead><tbody>'+((j.campaigns||[]).map(c=>'<tr><td>'+esc(c.name)+'</td><td>'+esc(c.status)+'</td><td>'+c.total+'</td><td>'+c.sent+'</td><td>'+c.delivered+'</td><td>'+c.read+'</td><td>'+c.failed+'</td><td><button data-report="'+c.id+'">Report</button></td></tr>').join('')||'<tr><td colspan="8" class="empty-state">No campaigns yet. Create a campaign when you are ready.</td></tr>')+'</tbody></table></div>';document.querySelectorAll('[data-report]').forEach(b=>b.onclick=async()=>{const r=await api('/api/admin/campaigns/'+b.dataset.report+'/report');say(JSON.stringify(r.messages,null,2))})}catch(e){say(e.message)}}
async function showQr(name,initialData=null){const box=$('qrbox');if(!box)return;$('instanceQrModal')?.showModal();if(window.qrTimer)clearInterval(window.qrTimer);let seconds=30,firstData=initialData;box.innerHTML='<section class="qr-panel"><p role="status">Loading WhatsApp QR…</p></section>';const load=async()=>{try{let d=firstData||null;firstData=null;if(!d||!(d.base64||d.qrcode?.base64||d.qrCode?.base64)){const j=await api('/api/admin/instances/'+encodeURIComponent(name)+'/connect',{},10000);d=j.data||{}}const base=d.base64||d.qrcode?.base64||d.qrCode?.base64;box.innerHTML='<section class="qr-panel"><h3>Connect '+esc(name)+'</h3>'+(base?'<img class="qr" alt="WhatsApp connection QR code" src="'+(String(base).startsWith('data:image')?String(base):'data:image/png;base64,'+String(base))+'">':'<div class="qr-error">Evolution: QR code was not included in the response. Use Refresh QR or Sync.</div>')+'<div class="row"><button id="qrRefresh">Refresh QR</button><button id="qrReconnect">Reconnect</button><span id="qrTimer">Refresh in 30s</span></div><p id="qrState" class="status" role="status">Waiting for scan</p></section>';$('qrRefresh').onclick=async()=>{const b=$('qrRefresh');setInstanceButtonLoading(b);seconds=30;try{await load()}finally{if($('qrRefresh'))resetInstanceButton($('qrRefresh'))}};$('qrReconnect').onclick=async()=>{const b=$('qrReconnect');setInstanceButtonLoading(b);try{await api('/api/admin/instances/'+encodeURIComponent(name)+'/restart',{method:'POST',body:'{}'},10000);seconds=30;resetInstanceButton(b);await load()}catch(e){const state=$('qrState');if(state){state.textContent=e.message;state.dataset.state='error'}}finally{if($('qrReconnect'))resetInstanceButton($('qrReconnect'))}}}catch(e){box.innerHTML='<section class="qr-panel"><p class="qr-error">'+esc(e.message)+'</p><button id="qrRetry">Retry</button></section>';if($('qrRetry'))$('qrRetry').onclick=()=>load()}};await load();window.qrTimer=setInterval(()=>{seconds--;const t=$('qrTimer');if(t)t.textContent='Refresh in '+seconds+'s';if(seconds<=0){seconds=30;load()}api('/api/admin/instances/'+encodeURIComponent(name)+'/status').then(x=>{const state=x.data?.instance?.state||x.data?.state||'unknown',el=$('qrState');if(el){el.textContent=state==='open'?'Connected':state==='close'?'Disconnected — reconnect or scan a new QR':'Waiting for scan';el.dataset.state=state}if(state==='open'){clearInterval(window.qrTimer);window.qrTimer=null}}).catch(()=>{})},1000)}
api('/api/admin/session').then(session=>{if(session.authenticated){authenticated=true;return render()}authenticated=false;showLogin()}).catch(()=>{authenticated=false;showLogin()})
`;
const adminHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WhatsApp Sender Admin</title><script src="/dashboard-theme.js"></script><style>
:root{color-scheme:light;font:15px Inter,system-ui,sans-serif;background:#fff;color:#0F172A}*{box-sizing:border-box}body{margin:0}.shell{max-width:1180px;margin:auto;padding:22px}.top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}.brand{display:flex;align-items:center;gap:10px;font-size:21px;font-weight:800}.whatsapp-logo{display:inline-flex;flex:0 0 36px;width:36px;height:36px;align-items:center;justify-content:center;vertical-align:middle}.whatsapp-logo svg{display:block;width:36px;height:36px}.brand .whatsapp-logo svg{fill:initial;stroke:none}.nav{display:flex;gap:8px;flex-wrap:wrap;margin:22px 0}.nav a,button{display:inline-flex;align-items:center;gap:7px;background:#1d2b40;color:#eaf1ff;border:1px solid #30435e;padding:10px 14px;border-radius:9px;text-decoration:none;cursor:pointer}.nav a svg{width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.nav a.active,button.primary{background:#16a36a;border-color:#16a36a;color:white}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:13px}.card,section{background:#121e30;border:1px solid #263850;border-radius:14px;padding:18px;margin-bottom:14px}.metric{font-size:28px;font-weight:800;margin-top:7px}.muted{color:#9fb0c7}.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}input,textarea,select{background:#0c1727;color:#f2f6ff;border:1px solid #354a66;border-radius:8px;padding:11px;font:inherit;max-width:100%}textarea{width:100%;min-height:110px}table{width:100%;border-collapse:collapse;min-width:650px}th,td{text-align:left;padding:11px;border-bottom:1px solid #263850}th{color:#9fb0c7}.tablewrap{overflow:auto}button.danger{background:#702f3c}.status{padding:12px;border-radius:9px;background:#172b3a;margin:12px 0;white-space:pre-wrap}.hidden{display:none}.qr{max-width:280px;display:block;margin:15px auto}.form{display:grid;gap:12px;max-width:650px}.form input,.form select{width:100%}.login{max-width:420px;margin:12vh auto}.pill{padding:4px 8px;border-radius:20px;background:#263850}.dev-credit{text-align:center;color:#8fa2bb;font-size:12px;padding:20px 8px}.dev-credit a{color:#9fe5c5;text-decoration:none}@media(max-width:600px){.shell{padding:14px}.top{align-items:flex-start}.nav a{padding:9px}.card,section{padding:14px}}
:root{color-scheme:light;--navy:#0f172a;--blue:#0369a1;--bg:#f4f7fb;--surface:#fff;--border:#e2e8f0;--text:#0f172a;--muted:#475569}
body{background:var(--bg);color:var(--text);font:16px/1.5 'Plus Jakarta Sans',Inter,system-ui,sans-serif}
.shell{max-width:none;margin-left:244px;padding:28px 32px 96px}
.nav{position:fixed;z-index:5;left:0;top:0;bottom:0;width:220px;margin:0;padding:76px 12px 20px;display:flex;flex-direction:column;align-items:stretch;gap:6px;background:#fff;border-right:1px solid var(--border)}
.nav a{min-height:46px;justify-content:flex-start;background:transparent;color:#334155;border:0;border-radius:9px;font-weight:600}
.nav a.active,.nav a:hover{background:#EFF6FF;color:#1D4ED8}.nav a:nth-of-type(1) svg{color:#2563EB}.nav a:nth-of-type(2) svg{color:#16A34A}.nav a:nth-of-type(3) svg{color:#9333EA}.nav a:nth-of-type(4) svg{color:#EA5808}.nav a:nth-of-type(5) svg{color:#DB2777}.nav a:nth-of-type(6) svg{color:#0D9488}
.card,section{background:var(--surface);border:1px solid var(--border);border-radius:14px;box-shadow:0 1px 2px #0f172a0a}
input,textarea,select{background:#fff;color:var(--text);border:1px solid #cbd5e1;border-radius:9px;min-height:44px;font:inherit}
button{min-height:44px;background:#f1f5f9;color:var(--navy);border:1px solid #cbd5e1;border-radius:9px;font:inherit;font-size:14px;font-weight:600;transition:background .18s,border-color .18s}
button.primary,.nav a.active{background:var(--blue);border-color:var(--blue);color:#fff}
.muted{color:var(--muted)}
button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:3px solid #38bdf8;outline-offset:2px}.loading{min-height:120px;display:flex;align-items:center;justify-content:center;gap:12px;color:var(--muted)}.loading:before{content:'';width:18px;height:18px;border:2px solid #cbd5e1;border-top-color:var(--blue);border-radius:50%;animation:spin .8s linear infinite}.error-state{display:flex;align-items:center;justify-content:space-between;gap:12px;color:#991b1b;background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:16px}@keyframes spin{to{transform:rotate(360deg)}}.table-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0}.table-tools input{flex:1;min-width:160px;margin:0}.table-tools button{min-width:84px}.table-tools span{font-size:12px;color:var(--muted)}.table-tools button:disabled{opacity:.45;cursor:not-allowed}.field-error{display:block;color:#b91c1c;font-size:12px;margin:-8px 0 10px}.is-invalid{border-color:#dc2626!important}button:disabled{opacity:.6;cursor:wait}button.is-loading:before{content:'';display:inline-block;width:13px;height:13px;margin-right:8px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;vertical-align:-2px;animation:spin .7s linear infinite}.health-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:7px}.health-dot.online{background:#16a34a}.health-dot.offline{background:#dc2626}#evolutionHealth{font-size:12px;color:#64748b;margin:8px 0}.connection-badge{display:inline-flex;padding:5px 9px;border-radius:999px;background:#fee2e2;color:#991b1b;font-size:12px;font-weight:700}.connection-badge[data-state="connected"]{background:#dcfce7;color:#166534}.qr-panel{max-width:460px;margin:18px auto;padding:20px;border:1px solid var(--border);border-radius:14px;background:#fff;text-align:center}.qr{width:min(100%,320px);max-width:320px;aspect-ratio:1;object-fit:contain;display:block;margin:16px auto}.qr-error{padding:24px;color:#991b1b;background:#fef2f2;border-radius:10px}.status[data-state="open"]{display:block;padding:12px;border-radius:9px;color:#166534;background:#dcfce7}.status[data-state="close"]{display:block;padding:12px;border-radius:9px;color:#991b1b;background:#fee2e2}.status[data-state="connecting"],.status[data-state="unknown"]{display:block;padding:12px;border-radius:9px;color:#92400e;background:#fef3c7}.qr-panel .row{align-items:center;justify-content:center;gap:10px;flex-wrap:wrap}
@media(max-width:767px){.tablewrap table{min-width:0}.tablewrap tr:has(th){display:none}.tablewrap table,.tablewrap tbody{display:block}.tablewrap tr:not(:has(th)){display:block;background:#fff;border:1px solid var(--border);border-radius:12px;margin:10px 0;padding:6px}.tablewrap td{display:flex;justify-content:space-between;gap:12px;text-align:right;white-space:normal}.tablewrap td:before{content:attr(data-label);font-weight:700;color:var(--muted);text-align:left}.shell{margin:0;padding:82px 14px 96px}.top{align-items:center}.nav{top:auto;bottom:0;width:100%;height:auto;position:fixed;left:0;right:0;flex-direction:row;overflow-x:auto;padding:8px;background:#fff;border-top:1px solid var(--border);border-right:0}.nav a{min-width:0;flex:1;white-space:nowrap;justify-content:center;padding:9px}.nav a:nth-of-type(n+5){display:none}.nav a svg{width:19px;height:19px}.nav a:nth-of-type(1) svg{color:#2563EB}.nav a:nth-of-type(2) svg{color:#16A34A}.nav a:nth-of-type(3) svg{color:#9333EA}.nav a:nth-of-type(4) svg{color:#EA5808}.dev-credit{padding-bottom:10px}.card,section{padding:14px}}
@media(min-width:768px) and (max-width:1023px){.shell{margin-left:204px;padding:24px}.nav{width:188px}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition:none!important;animation:none!important}}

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
.row:has(#createInstance){display:grid!important;grid-template-columns:minmax(0,1fr) max-content;align-items:center;gap:8px}
#instanceName{width:100%;min-width:0}
#createInstance{display:inline-flex;align-items:center;justify-content:center;width:auto!important;min-width:max-content;max-width:none;flex:0 0 auto;white-space:nowrap;overflow:visible;padding-inline:14px}
#content:has(#campImageFile){padding-bottom:96px!important}
#content:has(#campImageFile) .form{gap:14px;min-width:0}
#content:has(#campImageFile) .form input,
#content:has(#campImageFile) .form select,
#content:has(#campImageFile) .form textarea{width:100%;max-width:100%;min-width:0;box-sizing:border-box}
#content:has(#campImageFile) input[type=file]{display:block;min-height:48px;padding:10px!important;white-space:normal}
.more-menu{display:none;position:relative}.more-menu summary{list-style:none;display:flex;align-items:center;justify-content:center;min-height:40px;padding:9px 12px;border:1px solid #CBD5E1;border-radius:8px;background:#fff;color:#0F172A;font-weight:600;cursor:pointer}.more-menu summary::-webkit-details-marker{display:none}.more-menu-panel{display:grid;gap:6px;padding:10px;min-width:160px;background:#fff;border:1px solid #E2E8F0;border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.14)}.more-menu-panel a,.more-menu-panel button{display:flex;justify-content:flex-start;min-height:40px;padding:9px 12px;color:#0F172A;background:#fff;border:0;text-decoration:none;font:inherit}
@media(max-width:767px){
  .nav{gap:4px}
  .nav a{display:flex;flex:1 1 0;min-width:0;justify-content:center;text-align:center;white-space:nowrap;padding:9px 4px;font-size:13px}
  .nav a:nth-of-type(n+5){display:none!important}.more-menu{display:block;flex:0 0 auto}.more-menu[open] .more-menu-panel{position:absolute;right:0;bottom:calc(100% + 10px);z-index:80}
  .shell{padding-bottom:96px!important}
}

:root{color-scheme:light;--dash-bg:#F0F2F5;--dash-card:#fff;--dash-text:#111B21;--dash-border:#D1D7DB}
html,body{background:#F0F2F5!important;color:#111B21!important}.shell{padding-bottom:112px!important}
.top{background:linear-gradient(110deg,#25D366,#128C7E);color:#fff;border-radius:12px;padding:14px 18px}.top .brand,.top #evolutionHealth{color:#fff!important}.top .connection-badge{background:rgba(255,255,255,.2);color:#fff}.top button#logout{background:rgba(255,255,255,.16);color:#fff;border-color:rgba(255,255,255,.5)}
button.primary,#unlock{background:linear-gradient(110deg,#25D366,#128C7E)!important;border-color:#128C7E!important;color:#fff!important}
.card,section,.qr-panel{background:#fff!important;color:#111B21!important;border-color:#D1D7DB!important}h1,h2,h3,h4,label{color:#111B21}input,textarea,select{background:#fff!important;color:#111B21!important;border-color:#D1D7DB!important}
.nav a.active{background:#25D366!important;color:#fff!important;border-color:#25D366!important}
.admin-switch-nav{position:fixed;z-index:30;left:0;right:0;bottom:0;display:flex;justify-content:center;gap:8px;padding:10px 16px calc(10px + env(safe-area-inset-bottom));background:#fff;border-top:1px solid #D1D7DB;box-shadow:0 -4px 18px rgba(17,27,33,.08)}
.admin-switch-nav a{display:flex;align-items:center;justify-content:center;min-height:42px;min-width:170px;padding:9px 18px;border-radius:8px;text-decoration:none;font-size:14px;font-weight:700;color:#667781;background:transparent}.admin-switch-nav a[aria-current="page"]{background:#2563EB;color:#fff}.admin-switch-nav a:hover{background:#EFF6FF;color:#1D4ED8}
.theme-toggle{background:rgba(255,255,255,.16)!important;color:#fff!important;border:1px solid rgba(255,255,255,.45)!important}
html[data-theme="dark"]{color-scheme:dark;--dash-bg:#0B141A;--dash-card:#202C33;--dash-text:#fff;--dash-border:#37474F}
html[data-theme="dark"],html[data-theme="dark"] body{background:#0B141A!important;color:#fff!important}
html[data-theme="dark"] .top{background:linear-gradient(110deg,#25D366,#128C7E);color:#fff}
html[data-theme="dark"] .card,html[data-theme="dark"] section,html[data-theme="dark"] .qr-panel{background:#202C33!important;color:#fff!important;border-color:#37474F!important}
html[data-theme="dark"] h1,html[data-theme="dark"] h2,html[data-theme="dark"] h3,html[data-theme="dark"] h4,html[data-theme="dark"] label{color:#fff!important}
html[data-theme="dark"] input,html[data-theme="dark"] textarea,html[data-theme="dark"] select{background:#2A3942!important;color:#fff!important;border-color:#52636B!important}
html[data-theme="dark"] .muted,html[data-theme="dark"] th,html[data-theme="dark"] #evolutionHealth{color:#AEBAC1!important}
html[data-theme="dark"] .nav{background:#202C33;border-color:#37474F}html[data-theme="dark"] .nav a{color:#AEBAC1}html[data-theme="dark"] .nav a.active{background:#25D366!important;color:#fff!important}
html[data-theme="dark"] .admin-switch-nav{background:#202C33;border-color:#37474F}html[data-theme="dark"] .admin-switch-nav a{color:#AEBAC1}html[data-theme="dark"] .admin-switch-nav a[aria-current="page"]{background:#25D366;color:#fff}html[data-theme="dark"] .admin-switch-nav a:hover{background:#2A3942;color:#fff}
html[data-theme="dark"] .dev-credit{color:#AEBAC1!important}html[data-theme="dark"] .dev-credit a{color:#25D366!important}.help-fab{position:fixed;z-index:30;right:24px;bottom:24px;display:inline-flex;align-items:center;justify-content:center;gap:9px;min-height:52px;padding:0 18px;border:0;border-radius:999px;background:#2563EB;color:#fff;text-decoration:none;font-size:14px;font-weight:700;box-shadow:0 8px 24px #0f172a26}.help-fab svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.help-fab:focus-visible{outline:3px solid #38bdf8;outline-offset:3px}@media(max-width:767px){.help-fab{right:16px;bottom:92px;min-height:48px;padding:0 15px}}
@media(max-width:767px){.nav{bottom:62px!important}.admin-switch-nav{gap:6px;padding:8px 10px calc(8px + env(safe-area-inset-bottom))}.admin-switch-nav a{flex:1;min-width:0;padding:8px 6px;font-size:12px}.shell{padding-bottom:176px!important}}

/* Targeted dashboard palette and theme tokens */
:root{color-scheme:light;--dash-bg:#F8FAFC;--dash-surface:#FFFFFF;--dash-text:#0F172A;--dash-border:#E2E8F0}
html,body{background:var(--dash-bg)!important;color:var(--dash-text)!important}
.top{background:var(--dash-surface)!important;color:var(--dash-text)!important;border:1px solid var(--dash-border)!important;border-radius:12px;padding:14px 18px}
.top .brand,.top #evolutionHealth{color:var(--dash-text)!important}.top .connection-badge{background:#F1F5F9!important;color:#334155!important}.top .connection-badge[data-state="connected"]{background:#DCFCE7!important;color:#166534!important}.top .connection-badge[data-state="disconnected"]{background:#FEE2E2!important;color:#991B1B!important}
.top button#logout,.theme-toggle{background:#F8FAFC!important;color:#0F172A!important;border:1px solid #CBD5E1!important}
.nav{background:var(--dash-surface)!important;border-color:var(--dash-border)!important}.nav a{color:#334155!important}
.nav a.active,.nav a:hover{background:#EFF6FF!important;color:#1D4ED8!important}
.nav a:nth-of-type(7) svg{color:#64748B}
.card,section,.qr-panel{background:var(--dash-surface)!important;color:var(--dash-text)!important;border-color:var(--dash-border)!important}
input,textarea,select{background:#fff!important;color:#0F172A!important;border-color:#CBD5E1!important}
th{color:#334155!important;font-weight:700!important}h1,h2,h3,h4{font-weight:750;letter-spacing:-.02em;color:var(--dash-text)}label,.field-label,button,.nav a{font-weight:600}.metric{font-weight:800}
html[data-theme="dark"]{color-scheme:dark;--dash-bg:#0B1220;--dash-surface:#111C2E;--dash-text:#F1F5F9;--dash-border:#334155}
html[data-theme="dark"],html[data-theme="dark"] body{background:var(--dash-bg)!important;color:var(--dash-text)!important}
html[data-theme="dark"] .top,html[data-theme="dark"] .nav,html[data-theme="dark"] .card,html[data-theme="dark"] section,html[data-theme="dark"] .qr-panel,html[data-theme="dark"] .admin-switch-nav{background:var(--dash-surface)!important;color:var(--dash-text)!important;border-color:var(--dash-border)!important}
html[data-theme="dark"] .top .brand,html[data-theme="dark"] .top #evolutionHealth,html[data-theme="dark"] h1,html[data-theme="dark"] h2,html[data-theme="dark"] h3,html[data-theme="dark"] h4,html[data-theme="dark"] label{color:var(--dash-text)!important}
html[data-theme="dark"] .nav a{background:#17243A!important;color:#CBD5E1!important;border-color:#334155!important}html[data-theme="dark"] .nav a.active,html[data-theme="dark"] .nav a:hover{background:#1E3A5F!important;color:#BFDBFE!important;border-color:#31547C!important}
html[data-theme="dark"] input,html[data-theme="dark"] textarea,html[data-theme="dark"] select{background:#0B1220!important;color:#F1F5F9!important;border-color:#475569!important}
html[data-theme="dark"] th,html[data-theme="dark"] td{border-color:var(--dash-border)!important;color:var(--dash-text)}html[data-theme="dark"] th{background:#17243A!important}
html[data-theme="dark"] .muted,html[data-theme="dark"] #evolutionHealth{color:#CBD5E1!important}html[data-theme="dark"] .dev-credit{color:#94A3B8!important}html[data-theme="dark"] .dev-credit a{color:#86EFAC!important}
html[data-theme="dark"] .theme-toggle,html[data-theme="dark"] .top button#logout{background:#1E293B!important;color:#F1F5F9!important;border-color:#475569!important}
html[data-theme="dark"] .admin-switch-nav a[aria-current="page"]{background:#1D4ED8!important;color:#fff!important}html[data-theme="dark"] .status{background:#1E293B!important;color:#E2E8F0!important}
html[data-theme="dark"] .connection-badge{background:#1E293B!important;color:#E2E8F0!important}html[data-theme="dark"] .connection-badge[data-state="connected"]{background:#14532D!important;color:#DCFCE7!important}html[data-theme="dark"] .connection-badge[data-state="disconnected"]{background:#7F1D1D!important;color:#FEE2E2!important}
dialog{background:#fff;color:#0F172A;border:1px solid #CBD5E1;border-radius:12px;max-width:min(94vw,760px)}dialog::backdrop{background:rgba(15,23,42,.56)}html[data-theme="dark"] dialog{background:#111C2E;color:#F1F5F9;border-color:#475569}html[data-theme="dark"] dialog h1,html[data-theme="dark"] dialog h2,html[data-theme="dark"] dialog h3{color:#F1F5F9}

/* Mobile shell: stable header, one bottom nav, and reserved footer clearance. */
.more-menu-panel[hidden]{display:none!important}
@media(max-width:767px){
.shell{margin:0!important;padding:12px 12px calc(154px + env(safe-area-inset-bottom))!important}
.top{position:relative;z-index:1;align-items:center;gap:8px;padding:12px!important}
.top .brand{font-size:16px;min-width:0}.top #connectionBadge,.top #evolutionHealth{font-size:11px}
.nav{position:fixed!important;z-index:40!important;inset:auto 0 0!important;width:100%!important;height:auto!important;min-height:58px;margin:0!important;padding:6px 6px calc(6px + env(safe-area-inset-bottom))!important;display:flex!important;flex-direction:row!important;gap:3px!important;overflow:visible!important;background:#fff!important;border-top:1px solid var(--dash-border)!important;box-shadow:0 -4px 18px rgba(15,23,42,.08)}
.nav>a{display:flex!important;flex:1 1 0!important;min-width:0!important;min-height:44px;padding:5px 2px!important;justify-content:center!important;flex-direction:column!important;gap:2px!important;font-size:10px!important;line-height:1.1;text-align:center;white-space:normal!important}
.nav>a:nth-of-type(n+5){display:none!important}.nav>a svg{width:18px!important;height:18px!important;margin:0!important}
.nav .more-menu{display:block!important;position:relative;flex:1 1 0;min-width:0}
.nav .more-menu .more-toggle{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:2px;min-height:44px;padding:5px 2px;border:0;background:transparent;color:#334155;font-size:10px;font-weight:600;list-style:none}
.nav .more-menu .more-toggle:after{content:'•••';font-size:18px;line-height:16px;order:-1}
.nav .more-menu-panel{position:absolute;right:0;bottom:calc(100% + 8px);z-index:50;min-width:160px;background:#fff;border:1px solid var(--dash-border);border-radius:10px;padding:8px;box-shadow:0 8px 24px rgba(15,23,42,.16)}
.admin-switch-nav{position:static!important;display:flex;gap:8px;margin:10px 0 14px;padding:6px!important;border:1px solid var(--dash-border);border-radius:10px;box-shadow:none!important}
.admin-switch-nav a{flex:1;min-width:0;min-height:38px;padding:7px!important;font-size:12px!important}
.help-fab{right:12px!important;bottom:calc(72px + env(safe-area-inset-bottom))!important;min-height:42px!important}
.dev-credit{padding:16px 8px 8px!important;line-height:1.5}
#content{min-height:40px}#content>.loading{display:flex;align-items:center;gap:9px;min-height:52px;padding:12px;border:1px solid var(--dash-border);border-radius:9px;background:#fff;color:#64748b}
}
@media(min-width:360px) and (max-width:430px){.shell{max-width:100%;overflow-x:clip}}
</style><link rel="stylesheet" href="/dashboard-theme.css"></head><body><main class="shell"><header class="top"><div class="brand">${whatsappLogoMarkup()}Auto WhatsApp Sender</div><span id="connectionBadge" class="connection-badge" role="status">WhatsApp status pending</span><span id="evolutionHealth" role="status"><span class="health-dot offline"></span>Evolution status pending</span><button id="themeToggle" class="theme-toggle" type="button" aria-label="Toggle colour theme">Dark mode</button><button id="logout">Lock dashboard</button></header><nav class="nav"><a href="/"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/></svg>Dashboard</a><a href="/instances"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 8h8v8H8z"/></svg>Instances</a><a href="/contacts"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.2 2.4-5 6-5s6 1.8 6 5M17 8h4M19 6v4"/></svg>Contacts</a><a href="/campaigns"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 11 18-8-7 18-3-7-8-3Z"/><path d="m11 14 5-5"/></svg>Campaigns</a><a href="/templates"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM8 8h8M8 12h8M8 16h5"/></svg>Templates</a><a href="/webhooks"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="18" cy="18" r="2"/><path d="m8 11 8-4M8 13l8 4"/></svg>Webhooks</a><a href="/settings"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19 13.5a7 7 0 0 0 0-3l2-1.5-2-3.5-2.4 1a7 7 0 0 0-2.6-1.5L13.5 2h-4L9 5a7 7 0 0 0-2.6 1.5L4 5.5 2 9l2 1.5a7 7 0 0 0 0 3L2 15l2 3.5 2.4-1A7 7 0 0 0 9 19l.5 3h4l.5-3a7 7 0 0 0 2.6-1.5l2.4 1 2-3.5Z"/></svg>Settings</a><div class="more-menu"><button type="button" class="more-toggle" aria-expanded="false" aria-controls="adminMoreMenu">More</button><div id="adminMoreMenu" class="more-menu-panel" hidden><a href="/templates">Templates</a><a href="/webhooks">Webhooks</a></div></div></nav><nav class="admin-switch-nav" aria-label="Admin navigation"><a href="/dashboard" aria-current="page">Admin dashboard</a><a href="/admin/clients">Client administration</a></nav><div id="login" class="card login hidden"><h2>Admin access</h2><p class="muted">Enter the existing backend Admin Key.</p><input id="adminKey" required type="password" placeholder="Admin Key" style="width:100%"><button class="primary" id="unlock">Unlock dashboard</button><div id="loginMsg" class="muted"></div></div><div id="app" class="hidden"><h1 id="heading">Dashboard</h1><div style="font-size:12px;color:#64748B;margin:-8px 0 16px">Developer: Muhammad Shahzad · Support: <a style="color:#2563EB;text-decoration:none;font-weight:600" href="https://wa.me/923046093592" target="_blank" rel="noopener noreferrer">03046093592</a></div><div id="content"></div></div><a class="help-fab" id="helpFab" href="https://wa.me/923046093592" target="_blank" rel="noopener noreferrer" aria-label="Contact developer support on WhatsApp" title="Need help? Chat on WhatsApp"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5a8.5 8.5 0 0 1-12.6 7.4L3 20l1.2-4.1A8.5 8.5 0 1 1 20 11.5Z"/><path d="M8.5 9.2c.3 2.1 2.2 4 4.3 4.3l1.2-1.2 2 1c-.2 1.1-1.1 1.8-2.2 1.8-3.5-.2-6.3-3-6.5-6.5 0-1.1.7-2 1.8-2.2l1 2-1.6.8Z"/></svg><span>Help</span></a><div id="msg" class="status hidden"></div><footer class="dev-credit">Developed by Muhammad Shahzad | Need Help? WhatsApp: <a href="https://wa.me/923046093592" target="_blank" rel="noopener noreferrer">03046093592</a></footer></main><script src="/admin-dashboard.js" defer></script></body></html>`;
