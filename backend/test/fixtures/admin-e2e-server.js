import express from 'express';
import { registerAdminDashboard } from '../../src/admin-dashboard.js';
import { registerClientDashboard } from '../../src/client-dashboard.js';

const pool={
  async query(sql){
    const q=String(sql).trim().toLowerCase();
    if(q.startsWith('select to_regclass('))return {rows:[{table_name:null}],rowCount:1};
    if(q.startsWith('select (select count(*)::int from wa_contacts) contacts')){
      return {rows:[{contacts:7,campaigns:3,messages_sent:4}],rowCount:1};
    }
    if(q.startsWith('select c.id client_id,c.username client_username')){
      return {rows:[{client_id:1,client_username:'tenant-alpha',contacts:4,campaigns:2,messages_sent:3}],rowCount:1};
    }
    if(q.startsWith('select (select count(*)::int from wa_contacts where client_id is null) contacts')){
      return {rows:[{contacts:3,campaigns:1,messages_sent:1}],rowCount:1};
    }
    if(q.startsWith('select i.id,i.instance_name,i.client_id')){
      return {rows:[{id:11,instance_name:'cl_khalid599',client_id:1,client_username:'tenant-alpha'}],rowCount:1};
    }
    if(q.startsWith('select c.id,c.client_code,c.username,c.enabled,c.created_at')){
      return {rows:[{id:1,client_code:'TENANT-ALPHA',username:'tenant-alpha',enabled:true,created_at:'2026-12-18T00:00:00.000Z',instance_limit:1,campaign_total_cap:500,campaign_allocated:0,instances:1,contacts:4,campaigns:2}],rowCount:1};
    }
    if(q.startsWith('select instance_name,status from wa_admin_instances')){
      // Seeded database owner record; no live Evolution instance is required.
      return {rows:[{instance_name:'shahzad',status:'Connected'}],rowCount:1};
    }
    if(q.startsWith('select id,username from wa_clients order by username')){
      return {rows:[{id:1,username:'tenant-alpha'}],rowCount:1};
    }
    if(q.startsWith('with raw as')){
      return {rows:[{client_id:1,client_username:'tenant-alpha',group_number:1,duplicate_count:2,record_ids:['101','102']}],rowCount:1};
    }
    if(q.includes('select distinct group_name from wa_contacts'))return {rows:[],rowCount:0};
    if(q.includes('from wa_contacts where client_id is null'))return {rows:[],rowCount:0};
    if(q.includes('from wa_campaigns'))return {rows:[],rowCount:0};
    if(q.includes('from wa_campaign_messages'))return {rows:[],rowCount:0};
    if(q.includes('from wa_client_instances'))return {rows:[],rowCount:0};
    return {rows:[],rowCount:0};
  }
};

const app=express();
app.use(express.json({limit:'16mb'}));
app.get('/health',(_req,res)=>res.json({ok:true}));
app.get('/api/admin/session',(req,res)=>{const token=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('wa_admin_session='))?.split('=')[1];res.json({authenticated:token==='qa-admin-session'})});
app.post('/api/admin/login',(req,res)=>{
  if(String(req.body?.adminKey||'')!=='qa-only-admin-key')return res.status(401).json({success:false,error:'Wrong Admin Key'});
  res.setHeader('Set-Cookie','wa_admin_session=qa-admin-session; Path=/; HttpOnly; SameSite=Strict');
  res.json({success:true,expiresIn:43200});
});
const admin=(req,res,next)=>{
  const token=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('wa_admin_session='))?.split('=')[1];
  if(token!=='qa-admin-session')return res.status(401).json({success:false,error:'Admin login required'});
  next();
};
app.get('/api/admin/evolution-settings',admin,(_req,res)=>res.json({success:true,configured:true,url:'https://evolution.example.test',keyMasked:'••••••••qa01'}));
app.get('/settings',(_req,res)=>res.type('html').send(`<!doctype html><html><title>Evolution API Settings</title><main><h1>Evolution API Settings</h1><input id="admin"><div id="status"></div></main><script>
const $=id=>document.getElementById(id);
$('admin').addEventListener('change',async()=>{
  const login=await fetch('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'include',body:JSON.stringify({adminKey:$('admin').value})});
  const loginBody=await login.json();
  if(!login.ok){$('status').textContent=loginBody.error||'Login failed';return}
  $('admin').value='';
  const response=await fetch('/api/admin/evolution-settings',{credentials:'include'});
  const data=await response.json();
  $('status').textContent=response.ok&&data.configured?'Saved key: '+data.keyMasked:data.error||'Could not load settings';
});
</script></main></html>`));
const fetchImpl=async url=>{
  if(String(url).includes('/instance/fetchInstances')){
    return new Response('[]',{status:200,headers:{'content-type':'application/json'}});
  }
  return new Response('{}',{status:200,headers:{'content-type':'application/json'}});
};
await registerAdminDashboard(app,{pool,admin,decryptSecret:()=> 'test-only-secret',fetchImpl});
await registerClientDashboard(app,{pool,admin,decryptSecret:()=> 'test-only-secret',encryptSecret:value=>'test-only:'+String(value),startContactImportWorker:false});
const port=Number(process.env.PORT||4174);
app.listen(port,'127.0.0.1',()=>process.stdout.write('Authenticated Admin E2E fixture listening on '+port+'\n'));
