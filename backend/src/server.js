import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import pg from 'pg';
import {createHash,timingSafeEqual,randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';

const {Pool}=pg;
const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.PGSSLMODE==='disable'?false:{rejectUnauthorized:false},max:10});
const app=express(); app.set('trust proxy',1); app.use(helmet());
app.use(cors({origin:(process.env.ALLOWED_ORIGINS||'https://auto-whatsapp-sender.vercel.app').split(',').map(x=>x.trim()),allowedHeaders:['Content-Type','X-License-Key','X-Device-Id','X-Admin-Key'],methods:['GET','POST','OPTIONS']}));
app.use(express.json({limit:'2mb'})); app.use(rateLimit({windowMs:60000,limit:120,standardHeaders:true,legacyHeaders:false}));
const TZ='Asia/Karachi', LIMIT=Number(process.env.DAILY_LIMIT||500);
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const hour=()=>Number(new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hour:'2-digit',hourCycle:'h23'}).format(new Date()));
const hash=x=>createHash('sha256').update(String(x)).digest('hex');
const encKey=()=>{const k=Buffer.from(String(process.env.SETTINGS_ENCRYPTION_KEY||''),'hex');if(k.length!==32)throw new Error('SETTINGS_ENCRYPTION_KEY must be 32-byte hex');return k};
function encryptSecret(value){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',encKey(),iv);const data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return [iv.toString('hex'),cipher.getAuthTag().toString('hex'),data.toString('hex')].join(':')}
function decryptSecret(value){const [iv,tag,data]=String(value).split(':');const d=createDecipheriv('aes-256-gcm',encKey(),Buffer.from(iv,'hex'));d.setAuthTag(Buffer.from(tag,'hex'));return Buffer.concat([d.update(Buffer.from(data,'hex')),d.final()]).toString('utf8')}
const fail=(r,s,e)=>r.status(s).json({success:false,error:e});
const keyOf=r=>String(r.headers['x-license-key']||r.body?.licenseKey||'').trim();
const deviceOf=r=>String(r.headers['x-device-id']||r.body?.deviceId||'').trim();
async function auth(r,s,n){try{
 const key=keyOf(r),device=deviceOf(r); if(!key||!device)return fail(s,401,'License key and device ID are required');
 const q=await pool.query('select * from licenses where license_hash=$1',[hash(key)]),l=q.rows[0];
 if(!l||!l.active||String(l.expiry).slice(0,10)<today())return fail(s,403,'License is invalid, inactive, or expired');
 if(l.device_id&&l.device_id!==device)return fail(s,403,'License is bound to another device');
 if(!l.device_id){const a=await pool.query('update licenses set device_id=$1,updated_at=now() where license_hash=$2 and device_id is null returning device_id',[device,hash(key)]);if(!a.rowCount)return fail(s,409,'License activation conflict; retry');}
 r.license=l;r.licenseKey=key;n();
 }catch(e){console.error(e);fail(s,500,'License service error')}}
function admin(r,s,n){const a=String(r.headers['x-admin-key']||r.body?.adminKey||''),b=String(process.env.ADMIN_KEY||'');if(!b||a.length!==b.length||!timingSafeEqual(Buffer.from(a),Buffer.from(b)))return fail(s,401,'Unauthorized');n()}
async function log(k,type,dest=null,details={}){await pool.query('insert into wa_sender_events(license_hash,event_type,destination,details) values($1,$2,$3,$4)',[k,type,dest,details])}

app.get('/api/admin/evolution-settings',admin,async(_r,s)=>{try{const q=await pool.query("select config_value from app_settings where config_key='evolution'");if(!q.rowCount)return s.json({success:true,configured:false,url:'',keyMasked:''});const v=q.rows[0].config_value;s.json({success:true,configured:true,url:v.url,keyMasked:'••••••••'+v.keyLast4})}catch(e){console.error(e);fail(s,500,'Could not load Evolution settings')}});
app.post('/api/admin/evolution-settings',admin,async(r,s)=>{try{const url=String(r.body?.url||'').trim(),apiKey=String(r.body?.apiKey||'').trim();let parsed;try{parsed=new URL(url)}catch{return fail(s,400,'Enter a valid Evolution API URL')}if(!['https:','http:'].includes(parsed.protocol)||parsed.username||parsed.password)return fail(s,400,'URL must be a valid HTTP(S) address without embedded credentials');if(!apiKey)return fail(s,400,'API key is required');const value={url:url.replace(/\/$/,''),encryptedKey:encryptSecret(apiKey),keyLast4:apiKey.slice(-4)};await pool.query("insert into app_settings(config_key,config_value,updated_at) values('evolution',$1,now()) on conflict(config_key) do update set config_value=excluded.config_value,updated_at=now()",[value]);s.json({success:true,message:'Evolution API settings saved securely',url:value.url,keyMasked:'••••••••'+value.keyLast4})}catch(e){console.error(e);fail(s,500,'Could not save settings; verify encryption key is configured')}});
\napp.get('/health',async(_r,s)=>{try{await pool.query('select 1');s.json({ok:true,service:'auto-whatsapp-sender-api',database:'connected'})}catch{s.status(503).json({ok:false,database:'unavailable'})}});
app.post('/api/login',async(r,s)=>{try{const k=String(r.body?.licenseKey||'').trim(),d=String(r.body?.deviceId||'').trim();if(!k||!d)return fail(s,400,'License key and device ID required');const q=await pool.query('select * from licenses where license_hash=$1',[hash(k)]),l=q.rows[0];if(!l||!l.active||String(l.expiry).slice(0,10)<today())return fail(s,403,'Invalid or expired license');if(l.device_id&&l.device_id!==d)return fail(s,403,'License is activated on another device');if(!l.device_id){const u=await pool.query('update licenses set device_id=$1,updated_at=now() where license_hash=$2 and device_id is null',[d,hash(k)]);if(!u.rowCount)return fail(s,409,'Activation conflict; retry login')}await log(hash(k),'login',null,{});s.json({success:true,clientName:l.client_name,allowedNumbers:l.numbers,expiry:l.expiry,sentToday:l.last_sent_date===today()?l.sent_today:0,dailyLimit:LIMIT})}catch(e){console.error(e);fail(s,500,'Login failed')}});
app.post('/api/can-send',auth,async(r,s)=>{const l=r.license,c=l.last_sent_date===today()?l.sent_today:0;if(c>=LIMIT)return fail(s,429,'Daily limit reached');if(hour()<9||hour()>=18)return fail(s,403,'Sending hours are 9 AM–6 PM Pakistan time');const number=String(r.body?.number||'');if(number&&!l.numbers.includes(number))return fail(s,403,'Sending number not authorized');s.json({success:true,sentToday:c,remaining:LIMIT-c,dailyLimit:LIMIT,timezone:TZ})});
app.post('/api/sent',auth,async(r,s)=>{const dest=String(r.body?.destination||'').replace(/\D/g,'');if(!dest)return fail(s,400,'Destination required');try{const q=await pool.query("update licenses set sent_today=case when last_sent_date=$1 then sent_today+1 else 1 end,last_sent_date=$1,updated_at=now() where license_hash=$2 and active=true and expiry >= $1::date and (last_sent_date is distinct from $1::date or sent_today<$3) returning sent_today",[today(),hash(r.licenseKey),LIMIT]);if(!q.rowCount)return fail(s,429,'Daily limit reached or license inactive');await log(hash(r.licenseKey),'sent',dest,{});s.json({success:true,sentToday:q.rows[0].sent_today,remaining:LIMIT-q.rows[0].sent_today})}catch(e){console.error(e);fail(s,500,'Could not record send')}});
app.post('/api/admin/licenses',admin,async(r,s)=>{try{const {licenseKey,clientName,numbers=[],expiry}=r.body||{};if(!licenseKey||!clientName||!Array.isArray(numbers)||!/^\d{4}-\d{2}-\d{2}$/.test(String(expiry)))return fail(s,400,'licenseKey, clientName, numbers and YYYY-MM-DD expiry required');await pool.query('insert into licenses(license_hash,client_name,numbers,expiry) values($1,$2,$3,$4)',[hash(licenseKey),String(clientName).slice(0,120),[...new Set(numbers.map(String))],expiry]);s.status(201).json({success:true,licenseKey,clientName,expiry})}catch(e){console.error(e);fail(s,409,'Could not create license; key may already exist')}});
app.post('/api/admin/renew',admin,async(r,s)=>{const k=String(r.body?.licenseKey||''),x=String(r.body?.expiry||'');if(!k||!/^\d{4}-\d{2}-\d{2}$/.test(x))return fail(s,400,'licenseKey and YYYY-MM-DD expiry required');const q=await pool.query('update licenses set expiry=$1,active=true,updated_at=now() where license_hash=$2 returning client_name,expiry',[x,hash(k)]);if(!q.rowCount)return fail(s,404,'License not found');s.json({success:true,...q.rows[0]})});
app.get('/api/admin/licenses',admin,async(_r,s)=>{try{const q=await pool.query('select client_name,numbers,expiry,device_id,sent_today,last_sent_date,active,created_at from licenses order by created_at desc limit 500');s.json({success:true,licenses:q.rows})}catch(e){console.error(e);fail(s,500,'Could not list licenses')}});
app.post('/api/evolution/:action',auth,async(r,s)=>{let reserved=false,dest='';try{
 const actions={'instance-create':['POST','/instance/create'],'instance-connect':['GET','/instance/connect'],'instance-status':['GET','/instance/connectionState'],'send-text':['POST','/message/sendText'],'send-media':['POST','/message/sendMedia']};
 const a=actions[r.params.action],instance=String(r.body?.instance||'').trim();if(!a)return fail(s,404,'Unknown action');if(!instance)return fail(s,400,'Instance required');
 const sending=['send-text','send-media'].includes(r.params.action);
 if(sending){if(hour()<9||hour()>=18)return fail(s,403,'Sending hours are 9 AM–6 PM PKT');if(!r.license.numbers.includes(instance))return fail(s,403,'Instance not authorized');dest=String(r.body?.payload?.number||'').replace(/\D/g,'');if(!dest)return fail(s,400,'Payload recipient number required');
 const q=await pool.query("update licenses set sent_today=case when last_sent_date=$1::date then sent_today+1 else 1 end,last_sent_date=$1::date,updated_at=now() where license_hash=$2 and active=true and expiry >= $1::date and (last_sent_date is distinct from $1::date or sent_today<$3) returning sent_today",[today(),hash(r.licenseKey),LIMIT]);if(!q.rowCount)return fail(s,429,'Daily limit reached');reserved=true;
 }
 const base=String(process.env.EVOLUTION_URL||'').replace(/\/$/,'');const url=base+a[1]+'/'+encodeURIComponent(instance);
 const up=await fetch(url,{method:a[0],headers:{'Content-Type':'application/json','apikey':process.env.EVOLUTION_API_KEY},...(a[0]==='POST'?{body:JSON.stringify(r.body?.payload||{})}:{})});
 const body=await up.text();if(!up.ok&&reserved){await pool.query("update licenses set sent_today=greatest(sent_today-1,0) where license_hash=$1 and last_sent_date=$2::date",[hash(r.licenseKey),today()]);reserved=false}
 if(up.ok&&reserved)await log(hash(r.licenseKey),'sent',dest,{});
 s.status(up.status).type(up.headers.get('content-type')||'application/json').send(body);
 }catch(e){if(reserved)await pool.query("update licenses set sent_today=greatest(sent_today-1,0) where license_hash=$1 and last_sent_date=$2::date",[hash(r.licenseKey),today()]).catch(()=>{});console.error(e);fail(s,502,'Evolution API request failed')}});
const port=Number(process.env.PORT||3000);app.listen(port,()=>console.log('API listening on '+port));
