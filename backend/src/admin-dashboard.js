import express from 'express';
import XLSX from 'xlsx';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';

export async function registerAdminDashboard(app,{pool,admin,decryptSecret}) {
  await pool.query(`create table if not exists wa_contacts(
    id bigserial primary key,name text not null,phone text not null unique,group_name text not null default '',
    notes text not null default '',opted_in boolean not null default false,created_at timestamptz not null default now()
  );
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
  create index if not exists wa_campaign_messages_campaign_idx on wa_campaign_messages(campaign_id,created_at desc);
  create index if not exists wa_campaign_messages_provider_idx on wa_campaign_messages(provider_id);`);
  const router=express.Router();
  router.use(admin);
  let webhookTokenRow=await pool.query("select config_value from app_settings where config_key='evolution_webhook_token'");
  let webhookToken=webhookTokenRow.rows[0]?.config_value?.token;
  if(!webhookToken){webhookToken=randomBytes(32).toString('hex');await pool.query("insert into app_settings(config_key,config_value,updated_at) values('evolution_webhook_token',$1,now()) on conflict(config_key) do update set config_value=excluded.config_value,updated_at=now()",[{token:webhookToken}])}
  const webhookUrl=()=>{const host=String(process.env.PUBLIC_BASE_URL||process.env.RAILWAY_PUBLIC_DOMAIN||'auto-whatsapp-backend-production.up.railway.app').replace(/^https?:[/][/]/,'').replace(/[/]$/,'');return host?'https://'+host+'/api/webhooks/evolution?token='+encodeURIComponent(webhookToken):''};
  const fail=(res,status,error)=>res.status(status).json({success:false,error});
  app.post('/api/webhooks/evolution',async(req,res)=>{try{
    const supplied=String(req.query.token||''),expected=String(webhookToken||'');
    if(!supplied||supplied.length!==expected.length||!timingSafeEqual(Buffer.from(supplied),Buffer.from(expected)))return res.sendStatus(401);
    const event=String(req.body?.event||'').toUpperCase(),data=req.body?.data||{};
    if(event.includes('MESSAGES_UPDATE')){
      const id=data.key?.id||data.id,raw=data.update?.status??data.status;
      const value=typeof raw==='number'?raw:String(raw||'').toUpperCase();
      const status=(value===4||value===5||['READ','PLAYED','READ_ACK'].includes(value))?'read':
        (value===3||['DELIVERY_ACK','DELIVERED'].includes(value))?'delivered':
        (value===2||['SERVER_ACK','SENT'].includes(value))?'sent':null;
      if(id&&status)await pool.query("update wa_campaign_messages set status=$1,details=details||$2::jsonb where provider_id=$3",[status,JSON.stringify(req.body),String(id)]);
    }
    res.json({success:true});
  }catch(e){console.error('Evolution webhook',e);res.sendStatus(500)}});
  async function evolution(path,method='GET',body) {
    const q=await pool.query("select config_value from app_settings where config_key='evolution'");
    const cfg=q.rows[0]?.config_value||{};
    const base=String(cfg.url||process.env.EVOLUTION_URL||'').replace(/\/$/,'');
    const key=cfg.encryptedKey?decryptSecret(cfg.encryptedKey):String(process.env.EVOLUTION_API_KEY||'');
    if(!base||!key) throw Object.assign(new Error('Evolution API credentials are not configured'),{status:503});
    const response=await fetch(base+path,{method,headers:{apikey:key,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const raw=await response.text(); let data; try{data=JSON.parse(raw)}catch{data={message:raw}};
    if(!response.ok) throw Object.assign(new Error(data.message||data.error||'Evolution API request failed'),{status:response.status});
    return data;
  }
  router.get('/api/admin/dashboard',async(_req,res)=>{try{
    const [i,c,g,m]=await Promise.all([
      evolution('/instance/fetchInstances').catch(()=>[]),
      pool.query('select count(*)::int total from wa_contacts'),
      pool.query('select count(*)::int total from wa_campaigns'),
      pool.query("select count(*)::int total from wa_campaign_messages where status in ('sent','delivered','read')")
    ]);
    const instances=Array.isArray(i)?i:(i.instances||[]);
    res.json({success:true,stats:{instances:instances.length,connected:instances.filter(x=>(x.connectionStatus||x.instance?.state)==='open').length,contacts:c.rows[0].total,campaigns:g.rows[0].total,messagesSent:m.rows[0].total}});
  }catch(e){console.error(e);fail(res,e.status||500,e.message||'Dashboard unavailable')}});
  router.get('/api/admin/instances',async(_req,res)=>{try{
    const data=await evolution('/instance/fetchInstances');
    const rows=Array.isArray(data)?data:(data.instances||[]);
    res.json({success:true,instances:rows.map(x=>({name:x.instance?.instanceName||x.instanceName||x.name,status:((x.connectionStatus||x.instance?.state)==='open'?'Connected':((x.connectionStatus||x.instance?.state)==='close'?'Disconnected':'QR Pending'))}))});
  }catch(e){fail(res,e.status||502,e.message)}});
  router.post('/api/admin/instances',async(req,res)=>{try{
    const name=String(req.body?.name||'shahzad').trim();
    if(!/^[A-Za-z0-9_-]{1,64}$/.test(name))return fail(res,400,'Invalid instance name');
    const data=await evolution('/instance/create','POST',{instanceName:name,qrcode:true,integration:'WHATSAPP-BAILEYS'});
    const hook=webhookUrl();if(hook)await evolution('/webhook/set/'+encodeURIComponent(name),'POST',{enabled:true,url:hook,webhookByEvents:false,webhookBase64:false,events:['MESSAGES_UPDATE']});
    res.status(201).json({success:true,data,webhookConfigured:Boolean(hook)});
  }catch(e){fail(res,e.status||502,e.message)}});
  router.get('/api/admin/instances/:name/connect',async(req,res)=>{try{res.json({success:true,data:await evolution('/instance/connect/'+encodeURIComponent(req.params.name))})}catch(e){fail(res,e.status||502,e.message)}});
  router.get('/api/admin/instances/:name/status',async(req,res)=>{try{res.json({success:true,data:await evolution('/instance/connectionState/'+encodeURIComponent(req.params.name))})}catch(e){fail(res,e.status||502,e.message)}});
  router.post('/api/admin/instances/:name/restart',async(req,res)=>{try{res.json({success:true,data:await evolution('/instance/restart/'+encodeURIComponent(req.params.name),'PUT',{})})}catch(e){fail(res,e.status||502,e.message)}});
  router.delete('/api/admin/instances/:name',async(req,res)=>{try{res.json({success:true,data:await evolution('/instance/delete/'+encodeURIComponent(req.params.name),'DELETE')})}catch(e){fail(res,e.status||502,e.message)}});
  router.get('/api/admin/contacts',async(req,res)=>{try{
    const term=String(req.query.search||'').slice(0,100),group=String(req.query.group||'').slice(0,100);
    const q=await pool.query("select id,name,phone,group_name as \"group\",notes,opted_in,created_at from wa_contacts where ($1='' or name ilike '%'||$1||'%' or phone ilike '%'||$1||'%') and ($2='' or group_name=$2) order by created_at desc limit 2000",[term,group]);
    const groups=await pool.query("select distinct group_name from wa_contacts where group_name<>'' order by group_name");
    res.json({success:true,contacts:q.rows,groups:groups.rows.map(x=>x.group_name)});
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
      const name=String(row.name||'').trim().slice(0,160),phone=String(row.phone||'').replace(/\D/g,'').slice(0,20);
      if(!name||phone.length<8||phone.length>15){invalid++;continue}
      const q=await pool.query("insert into wa_contacts(name,phone,group_name,notes,opted_in) values($1,$2,$3,$4,$5) on conflict(phone) do nothing returning id",[name,phone,String(row.group||'').trim().slice(0,100),String(row.notes||'').slice(0,1000),row.opted_in===true||String(row.opted_in).toLowerCase()==='true'||String(row.opted_in)==='1']);
      if(q.rowCount)inserted++;else duplicates++;
    }
    res.json({success:true,inserted,duplicates,invalid});
  }catch(e){console.error(e);fail(res,500,'Contact import failed')}});
  router.delete('/api/admin/contacts/:id',async(req,res)=>{try{const q=await pool.query('delete from wa_contacts where id=$1 returning id',[req.params.id]);if(!q.rowCount)return fail(res,404,'Contact not found');res.json({success:true})}catch(e){fail(res,500,'Could not delete contact')}});
  async function runCampaign(id){
    const q=await pool.query("update wa_campaigns set status='sending',started_at=now() where id=$1 and status in ('scheduled','queued') returning *",[id]);if(!q.rowCount)return;
    const campaign=q.rows[0];
    const localHour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Karachi',hour:'2-digit',hourCycle:'h23'}).format(new Date()));
    if(localHour<9||localHour>=18){
      const next=new Date();next.setUTCHours(4,0,0,0);if(next<=new Date())next.setUTCDate(next.getUTCDate()+1);
      await pool.query("update wa_campaigns set status='scheduled',scheduled_at=$2 where id=$1",[id,next]);return;
    }
    const daily=await pool.query("select count(*)::int total from wa_campaign_messages where status in ('sent','delivered','read') and created_at >= date_trunc('day',now() at time zone 'Asia/Karachi') at time zone 'Asia/Karachi'");
    let remaining=Math.max(0,500-daily.rows[0].total);
    const targets=await pool.query("select c.id,c.name,c.phone from wa_contacts c where c.opted_in=true and ($1::text='' or c.group_name=$1) order by c.id",[campaign.group_name||'']);
    for(const contact of targets.rows){
      if(remaining<=0){await pool.query("insert into wa_campaign_messages(campaign_id,contact_id,phone,status,details) values($1,$2,$3,'failed',$4)",[id,contact.id,contact.phone,{error:'Daily campaign limit reached'}]);continue}
      const body=campaign.message.replace(/\{\{\s*name\s*\}\}/gi,contact.name);
      try{
        const result=await evolution('/message/sendText/'+encodeURIComponent(campaign.instance_name),'POST',{number:contact.phone,text:body});
        await pool.query("insert into wa_campaign_messages(campaign_id,contact_id,phone,status,provider_id,details) values($1,$2,$3,'sent',$4,$5)",[id,contact.id,contact.phone,result.key?.id||null,result]);remaining--;await new Promise(resolve=>setTimeout(resolve,1000));
      }catch(e){
        await pool.query("insert into wa_campaign_messages(campaign_id,contact_id,phone,status,details) values($1,$2,$3,'failed',$4)",[id,contact.id,contact.phone,{error:e.message}]);
      }
    }
    await pool.query("update wa_campaigns set status='completed',completed_at=now() where id=$1",[id]);
  }
  router.post('/api/admin/campaigns',async(req,res)=>{try{
    const name=String(req.body?.name||'Campaign').trim().slice(0,120),instance=String(req.body?.instance||'').trim(),message=String(req.body?.message||'').trim(),group=String(req.body?.group||'').trim(),scheduled=req.body?.scheduledAt?new Date(req.body.scheduledAt):new Date();
    if(!instance||!message||message.length>4000)return fail(res,400,'Instance and a message (max 4000 chars) are required');
    if(Number.isNaN(scheduled.getTime())||scheduled.getTime()<Date.now()-60000)return fail(res,400,'Schedule must be a valid future date/time');
    const q=await pool.query("insert into wa_campaigns(name,instance_name,group_name,message,status,scheduled_at) values($1,$2,$3,$4,$5,$6) returning id,status,scheduled_at",[name,instance,group,message,scheduled.getTime()>Date.now()+30000?'scheduled':'queued',scheduled]);
    if(q.rows[0].status==='queued')runCampaign(q.rows[0].id).catch(e=>console.error('Campaign failed',e));
    res.status(201).json({success:true,campaign:q.rows[0]});
  }catch(e){console.error(e);fail(res,500,'Could not create campaign')}});
  router.get('/api/admin/campaigns',async(_req,res)=>{try{
    const q=await pool.query("select c.id,c.name,c.instance_name,c.group_name,c.message,c.status,c.scheduled_at,c.started_at,c.completed_at,count(m.id)::int total,count(m.id) filter(where m.status='sent')::int sent,count(m.id) filter(where m.status='failed')::int failed,count(m.id) filter(where m.status='delivered')::int delivered,count(m.id) filter(where m.status='read')::int read from wa_campaigns c left join wa_campaign_messages m on m.campaign_id=c.id group by c.id order by c.created_at desc limit 200");
    res.json({success:true,campaigns:q.rows});
  }catch(e){console.error(e);fail(res,500,'Could not load campaigns')}});
  router.get('/api/admin/campaigns/:id/report',async(req,res)=>{try{
    const q=await pool.query("select phone,status,provider_id,details,created_at from wa_campaign_messages where campaign_id=$1 order by created_at desc",[req.params.id]);
    res.json({success:true,messages:q.rows});
  }catch(e){fail(res,500,'Could not load report')}});
  app.get('/api/admin/dashboard-meta',admin,async(_req,res)=>res.json({success:true,version:1}));
  const page=(_req,res)=>res.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'").set('Cache-Control','no-store').type('html').send(adminHtml);
  app.get('/admin-dashboard.js',(_req,res)=>res.set('Cache-Control','no-store').type('application/javascript').send(adminHtml.match(/<script src="/admin-dashboard.js" defer></script></body></html>`;
