import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';
import { createHash, timingSafeEqual } from 'node:crypto';

const required = ['SUPABASE_URL','SUPABASE_SECRET_KEY','ADMIN_KEY','EVOLUTION_URL','EVOLUTION_API_KEY'];
for (const key of required) if (!process.env[key]) console.warn(`Missing env: ${key}`);
const db = process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession:false, autoRefreshToken:false } })
  : null;
const app = express();
app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({ origin: (process.env.ALLOWED_ORIGINS || 'https://auto-whatsapp-sender.vercel.app').split(',').map(x=>x.trim()), methods:['GET','POST','OPTIONS'], allowedHeaders:['Content-Type','Authorization','X-License-Key','X-Device-Id','X-Admin-Key'] }));
app.use(express.json({limit:'2mb'}));
app.use(rateLimit({windowMs:60_000,limit:120,standardHeaders:'draft-8',legacyHeaders:false}));
const PORT = Number(process.env.PORT || 3000);
const LIMIT = Number(process.env.DAILY_LIMIT || 500);
const TZ = 'Asia/Karachi';
const todayPK = () => new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const hourPK = () => Number(new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hour:'2-digit',hourCycle:'h23'}).format(new Date()));
const hash = v => createHash('sha256').update(String(v)).digest('hex');
const fail = (res,status,error) => res.status(status).json({success:false,error});
const ensureDb = (req,res,next) => db ? next() : fail(res,503,'Database is not configured');
const licenseInput = req => String(req.headers['x-license-key'] || req.body?.licenseKey || '').trim();
const deviceInput = req => String(req.headers['x-device-id'] || req.body?.deviceId || '').trim();
async function getLicense(key) {
  if (!key) return null;
  const {data,error}=await db.from('licenses').select('*').eq('license_hash',hash(key)).maybeSingle();
  if (error) throw error;
  return data;
}
async function auth(req,res,next) {
  try {
    const key=licenseInput(req), device=deviceInput(req);
    if (!key || !device) return fail(res,401,'License key and device ID are required');
    const lic=await getLicense(key);
    if (!lic || !lic.active || lic.expiry < todayPK()) return fail(res,403,'License is invalid, inactive, or expired');
    if (lic.device_id && lic.device_id !== device) return fail(res,403,'This license is bound to another device');
    if (!lic.device_id) {
      const {data,error}=await db.from('licenses').update({device_id:device,updated_at:new Date().toISOString()}).eq('license_hash',hash(key)).is('device_id',null).select().maybeSingle();
      if (error) throw error;
      if (!data) return fail(res,409,'License was activated on another device. Contact support.');
      lic.device_id=device;
    }
    req.license=lic; req.licenseKey=key; next();
  } catch(e) { console.error(e); return fail(res,500,'Authentication service error'); }
}
async function logEvent(licenseHash,event_type,destination=null,details={}) {
  const {error}=await db.from('wa_sender_events').insert({license_hash:licenseHash,event_type,destination,details});
  if (error) console.error('event log failed',error.message);
}
app.get('/health',(_req,res)=>res.json({ok:true,service:'auto-whatsapp-sender-api',time:new Date().toISOString()}));
app.post('/api/login',ensureDb,async(req,res)=>{
  try {
    const key=String(req.body?.licenseKey||'').trim(), device=String(req.body?.deviceId||'').trim();
    if(!key||!device) return fail(res,400,'License key and device ID are required');
    const lic=await getLicense(key);
    if(!lic||!lic.active||lic.expiry<todayPK()) return fail(res,403,'Invalid or expired license');
    if(lic.device_id && lic.device_id!==device) return fail(res,403,'License is already activated on another device');
    if(!lic.device_id) {
      const {data,error}=await db.from('licenses').update({device_id:device,updated_at:new Date().toISOString()}).eq('license_hash',hash(key)).is('device_id',null).select().maybeSingle();
      if(error) throw error;
      if(!data) return fail(res,409,'License activation conflict; retry login');
    }
    await logEvent(hash(key),'login',null,{deviceId:device});
    return res.json({success:true,clientName:lic.client_name,allowedNumbers:lic.numbers,expiry:lic.expiry,sentToday:lic.last_sent_date===todayPK()?lic.sent_today:0,dailyLimit:LIMIT});
  } catch(e){console.error(e);return fail(res,500,'Login failed');}
});
app.post('/api/can-send',ensureDb,auth,async(req,res)=>{
  const lic=req.license, count=lic.last_sent_date===todayPK()?lic.sent_today:0;
  if(count>=LIMIT) return fail(res,429,'Daily sending limit reached');
  if(hourPK()<9||hourPK()>=18) return fail(res,403,'Sending is available from 9:00 AM to 6:00 PM Pakistan time');
  const number=String(req.body?.number||'');
  if(number && !lic.numbers.includes(number)) return fail(res,403,'Sending number is not authorized for this license');
  res.json({success:true,sentToday:count,remaining:LIMIT-count,dailyLimit:LIMIT,timezone:TZ});
});
app.post('/api/sent',ensureDb,auth,async(req,res)=>{
  try {
    const dest=String(req.body?.destination||'').replace(/[^0-9]/g,'');
    if(!dest) return fail(res,400,'Destination is required');
    const {data,error}=await db.rpc('record_wa_sender_success',{p_license_hash:hash(req.licenseKey),p_today:todayPK(),p_daily_limit:LIMIT,p_destination:dest});
    if(error) throw error;
    if(!data?.ok) return fail(res,data?.status===429?429:403,data?.error||'Usage could not be recorded');
    res.json({success:true,sentToday:data.sent_today,remaining:LIMIT-data.sent_today});
  } catch(e){console.error(e);return fail(res,500,'Could not record successful send');}
});
function admin(req,res,next) {
  const provided=String(req.headers['x-admin-key']||req.body?.adminKey||'');
  const expected=String(process.env.ADMIN_KEY||'');
  if(!expected||provided.length!==expected.length||!timingSafeEqual(Buffer.from(provided),Buffer.from(expected))) return fail(res,401,'Unauthorized');
  next();
}
app.post('/api/admin/licenses',ensureDb,admin,async(req,res)=>{
  try {
    const {licenseKey,clientName,numbers=[],expiry}=req.body||{};
    if(!licenseKey||!clientName||!Array.isArray(numbers)||!/^\d{4}-\d{2}-\d{2}$/.test(String(expiry))) return fail(res,400,'licenseKey, clientName, numbers and YYYY-MM-DD expiry are required');
    const record={license_hash:hash(licenseKey),client_name:String(clientName).slice(0,120),numbers:[...new Set(numbers.map(x=>String(x).trim()).filter(Boolean))],expiry,active:true,sent_today:0,last_sent_date:null};
    const {error}=await db.from('licenses').insert(record);
    if(error) return fail(res,409,'License could not be created (possibly duplicate)');
    res.status(201).json({success:true,licenseKey,clientName,expiry});
  } catch(e){console.error(e);return fail(res,500,'Could not create license');}
});
app.post('/api/admin/renew',ensureDb,admin,async(req,res)=>{
  const key=String(req.body?.licenseKey||'').trim(), expiry=String(req.body?.expiry||'');
  if(!key||!/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return fail(res,400,'licenseKey and YYYY-MM-DD expiry required');
  const {data,error}=await db.from('licenses').update({expiry,active:true,updated_at:new Date().toISOString()}).eq('license_hash',hash(key)).select('client_name,expiry').maybeSingle();
  if(error) return fail(res,500,'Renewal failed');
  if(!data) return fail(res,404,'License not found');
  res.json({success:true,...data});
});
app.get('/api/admin/licenses',ensureDb,admin,async(_req,res)=>{
  const {data,error}=await db.from('licenses').select('license_hash,client_name,numbers,expiry,device_id,sent_today,last_sent_date,active,created_at').order('created_at',{ascending:false}).limit(500);
  if(error) return fail(res,500,'Could not list licenses');
  res.json({success:true,licenses:data.map(x=>({...x,license_hash:undefined}))});
});
app.post('/api/evolution/:action',ensureDb,auth,async(req,res)=>{
  try {
    const actions={
      'instance-create':{method:'POST',path:'/instance/create'},
      'instance-connect':{method:'GET',path:'/instance/connect'},
      'instance-status':{method:'GET',path:'/instance/connectionState'},
      'send-text':{method:'POST',path:'/message/sendText'},
      'send-media':{method:'POST',path:'/message/sendMedia'}
    };
    const item=actions[req.params.action]; if(!item) return fail(res,404,'Unknown Evolution action');
    const instance=String(req.body?.instance||'').trim();
    if(!instance) return fail(res,400,'Instance is required');
    if(['send-text','send-media'].includes(req.params.action)){
      if(hourPK()<9||hourPK()>=18) return fail(res,403,'Sending is available from 9 AM to 6 PM PKT');
      const count=req.license.last_sent_date===todayPK()?req.license.sent_today:0;
      if(count>=LIMIT) return fail(res,429,'Daily sending limit reached');
      if(!req.license.numbers.includes(instance)) return fail(res,403,'Instance is not authorized for this license');
    }
    const url=process.env.EVOLUTION_URL.replace(/\/$/,'')+item.path+'/'+encodeURIComponent(instance);
    const upstream=await fetch(url,{method:item.method,headers:{'Content-Type':'application/json','apikey':process.env.EVOLUTION_API_KEY},...(item.method==='POST'?{body:JSON.stringify(req.body?.payload||{})}:{})});
    const body=await upstream.text();
    if (upstream.ok && ['send-text','send-media'].includes(req.params.action)) {
      const dest=String(req.body?.payload?.number||req.body?.payload?.remoteJid||'').replace(/[^0-9]/g,'');
      if (!dest) return fail(res,400,'Payload must include a recipient number');
      const {data,error}=await db.rpc('record_wa_sender_success',{p_license_hash:hash(req.licenseKey),p_today:todayPK(),p_daily_limit:LIMIT,p_destination:dest});
      if(error) throw error;
      if(!data?.ok) return fail(res,data?.status===429?429:403,data?.error||'Usage could not be recorded');
    }
    res.status(upstream.status).type(upstream.headers.get('content-type')||'application/json').send(body);
  } catch(e){console.error(e);return fail(res,502,'Evolution API request failed');}
});
app.listen(PORT,()=>console.log(`Auto WhatsApp Sender API listening on ${PORT}`));
