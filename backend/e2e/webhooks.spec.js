import { test, expect } from '@playwright/test';

async function installApiMocks(page, tenant='khalid599') {
  const state = {
    tenant,
    webhooks: [{id:'foreign-1',tenant:'other',url:'https://other.example.test/hook',events:['messages.upsert'],enabled:true}],
    instances: [{id:'instance-1',instance_name:'cl_khalid599_ece96e',status:'Connected'}],
    clients: [],adminAuthenticated:false,
    nextId: 1,
    createdContacts: [],
    createdCampaigns: [],
    deliveries: [],
    callback: {
      instance: tenant === 'khalid599' ? 'cl_khalid599_ece96e' : 'cl_other_instance',
      url: 'https://callback.example.test/api/webhooks/evolution',
      events: ['MESSAGES_UPSERT','MESSAGES_UPDATE','CONNECTION_UPDATE','PRESENCE_UPDATE','SEND_MESSAGE'],
      status: 'Active',
      lastDelivery: null
    }
  };
  await page.route('**/api/webhooks/retry-evolution', async route => {
    const body=route.request().postDataJSON?.()||{};
    if(body.instance!==state.callback.instance)return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({success:false,error:'WhatsApp instance not found'})});
    return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,status:'Configured',events:state.callback.events,providerResponse:{status:200,message:'Webhook set successfully'}})});
  });
  await page.route('**/api/client/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const body = request.postDataJSON?.() || {};
    const json = data => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    if (path === '/api/client/login' && method === 'POST') return json({success:true,token:'playwright-session',client:{username:tenant,clientCode:tenant==='khalid599'?'KHALID01':'OTHER01'}});
    if (path === '/api/client/me') return json({success:true,client:{username:tenant,clientCode:tenant==='khalid599'?'KHALID01':'OTHER01'}});
    if (path === '/api/client/dashboard-stats') return json({success:true,totalContacts:4,totalCampaigns:5,recentCampaigns:[]});
    if (path === '/api/client/instances' && method === 'GET') return json({success:true,instances:state.instances,instanceLimit:2,instanceCount:state.instances.length});
    if (path === '/api/client/instances' && method === 'POST') {const instance=String(body.name||'');const row={id:'instance-'+(state.instances.length+1),instance_name:instance,status:'Disconnected'};state.instances.push(row);return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify({success:true,instance})});}
    if(path.startsWith('/api/client/instances/')&&path.endsWith('/connect'))return json({success:true,data:{base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/X1sAAAAASUVORK5CYII='}});
    if(path.startsWith('/api/client/instances/')&&path.endsWith('/status'))return json({success:true,data:{state:'connecting'}});
    if (path === '/api/client/contacts' && method === 'POST') { const contact={id:state.createdContacts.length+2,name:body.name,phone:body.phone};state.createdContacts.push(contact);return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify({success:true,inserted:1})}); }
    if (path === '/api/client/contacts' && method === 'GET') return json({success:true,contacts:[{id:1,name:'Test Contact',phone:'923001234567',email:'',group:'QA',opted_in:true}],pages:1,total:1});
    if (path === '/api/client/campaigns' && method === 'POST') { const campaign={id:state.createdCampaigns.length+1,name:body.name,status:'queued'};state.createdCampaigns.push(campaign);return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify({success:true,campaign})}); }
    if (path === '/api/client/campaigns' && method === 'GET') return json({success:true,campaigns:state.createdCampaigns,total:state.createdCampaigns.length,page:1,pages:1});
    if (path === '/api/client/templates') return json({success:true,templates:[]});
    if (path === '/api/client/webhooks' && method === 'GET') return json({success:true,webhooks:state.webhooks.filter(x=>x.tenant===state.tenant),events:['messages.upsert','messages.update','connection.update','presence.update']});
    if (path === '/api/client/webhooks' && method === 'POST') {
      const webhook={id:String(state.nextId++),url:body.url,events:body.events,enabled:body.active!==undefined?body.active!==false:body.enabled!==false,last_status:null,last_delivery:null};
      webhook.tenant=state.tenant;state.webhooks.push(webhook);
      return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify({success:true,webhook})});
    }
    const item=path.match(/^\/api\/client\/webhooks\/([^/]+)$/);
    if (item && method === 'PATCH') {
      const webhook=state.webhooks.find(x=>x.id===item[1]);
      if(!webhook)return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({success:false,error:'Webhook not found'})});
      Object.assign(webhook,{url:body.url,events:body.events,enabled:body.enabled});
      return json({success:true,webhook});
    }
    if (item && method === 'DELETE') {
      state.webhooks=state.webhooks.filter(x=>x.id!==item[1]);
      return json({success:true,deleted:true});
    }
    const action=path.match(/^\/api\/client\/webhooks\/([^/]+)\/(test|deliveries)$/);
    if(action&&action[2]==='test'&&method==='POST'){
      const webhook=state.webhooks.find(x=>x.id===action[1]);
      if(!webhook)return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({success:false,error:'Webhook not found'})});
      webhook.last_status='success';webhook.last_delivery=new Date().toISOString();
      state.deliveries.unshift({id:'1',event:'webhook.test',status:'success',response_status:200,response_body:'OK',created_at:webhook.last_delivery});
      return json({success:true,status:'success',responseStatus:200,responseBody:'OK'});
    }
    if(action&&action[2]==='deliveries')return json({success:true,deliveries:state.deliveries});
    if(path==='/api/client/evolution-webhook'&&method==='GET')return json({success:true,callbacks:[state.callback],requiredEvents:state.callback.events});
    const retry=path.match(/^\/api\/client\/evolution-webhook\/([^/]+)\/retry$/);
    if(retry&&method==='POST')return json({success:true,status:'Active',events:state.callback.events,providerResponse:{status:200,message:'Webhook set successfully'}});
    return json({success:true});
  });
  return state;
}

async function installAdminMocks(page,state) {
  await page.route('**/api/admin/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname,method=request.method(),body=request.postDataJSON?.()||{};
    const json=data=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
    if(path==='/api/admin/login'&&method==='POST'){state.adminAuthenticated=true;return json({success:true})}
    if(path==='/api/admin/clients'&&method==='GET'){if(!state.adminAuthenticated)return route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({success:false,error:'Admin login required'})});return json({success:true,clients:state.clients})}
    if(path==='/api/admin/clients'&&method==='POST'){const client={id:String(state.clients.length+1),username:body.username,client_code:body.clientCode,enabled:true,instances:0,contacts:0,campaigns:0};state.clients.push(client);return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify({success:true,client})})}
    if(path==='/api/admin/dashboard')return json({success:true,instances:[],contacts:0,campaigns:0,messages:0});
    return json({success:true});
  });
}

async function loginClient(page, tenant='khalid599') {
  const state=await installApiMocks(page,tenant);
  await page.goto('/client');
  await page.locator('#username').fill(tenant);
  await page.locator('#password').fill('test-password-not-real');
  await page.locator('#clientCode').fill(tenant==='khalid599'?'KHALID01':'OTHER01');
  await page.locator('#loginBtn').click();
  await expect(page.locator('#app')).toBeVisible();
  return state;
}

async function openWebhooks(page) {
  const tab=page.locator('[data-tab="webhooks"]');
  await expect(tab).toBeVisible();
  await tab.click();
  await expect(page.getByRole('heading',{name:'Webhook endpoints'})).toBeVisible();
}

test('1. Client dashboard opens webhook page and Add webhook saves and appears immediately',async({page})=>{
  await loginClient(page);
  await openWebhooks(page);
  await page.getByRole('button',{name:'+ Add webhook'}).click();
  await expect(page.locator('#webhookForm')).toBeVisible();
  await page.locator('#webhookUrl').fill('https://hooks.example.test/wa');
  await page.locator('[name="webhookEvent"][value="messages.upsert"]').check();
  await page.locator('#saveWebhook').click();
  await expect(page.getByText('https://hooks.example.test/wa')).toBeVisible();
  await expect(page.getByText('Webhook added')).toBeVisible();
});

test('2. Invalid non-HTTPS webhook URL is rejected without a POST',async({page})=>{
  await loginClient(page);
  await openWebhooks(page);
  let postCount=0;
  page.on('request',request=>{if(request.url().endsWith('/api/client/webhooks')&&request.method()==='POST')postCount++});
  await page.getByRole('button',{name:'+ Add webhook'}).click();
  await page.locator('#webhookUrl').fill('http://not-secure.example.test');
  await page.locator('[name="webhookEvent"][value="messages.upsert"]').check();
  await page.locator('#saveWebhook').click();
  await expect(page.getByRole('alert').filter({hasText:'HTTPS'})).toBeVisible();
  expect(postCount).toBe(0);
});

test('3. Test webhook reports HTTP success and refreshes last-delivery state',async({page})=>{
  await loginClient(page);
  await openWebhooks(page);
  await page.getByRole('button',{name:'+ Add webhook'}).click();
  await page.locator('#webhookUrl').fill('https://hooks.example.test/wa');
  await page.locator('[name="webhookEvent"][value="messages.upsert"]').check();
  await page.locator('#saveWebhook').click();
  await page.getByRole('button',{name:'Test'}).click();
  await expect(page.getByText(/Test delivered successfully \(HTTP 200\)/)).toBeVisible();
  await expect(page.locator('.tablewrap')).toContainText(/\d{1,2}[:/]/);
});

test('4. Delete webhook removes the endpoint from the table',async({page})=>{
  await loginClient(page);
  await openWebhooks(page);
  await page.getByRole('button',{name:'+ Add webhook'}).click();
  await page.locator('#webhookUrl').fill('https://hooks.example.test/delete');
  await page.locator('[name="webhookEvent"][value="messages.upsert"]').check();
  await page.locator('#saveWebhook').click();
  page.on('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Delete'}).click();
  await expect(page.locator('.tablewrap')).not.toContainText('https://hooks.example.test/delete');
});

test('5. Retry Evolution registration returns Configured state and real provider response',async({page})=>{
  await loginClient(page);
  await openWebhooks(page);
  await page.getByRole('button',{name:'Retry webhook registration'}).click();
  await expect(page.locator('#msg')).toContainText('Evolution webhook configured');
  await expect(page.locator('section').filter({hasText:'WhatsApp Delivery Callback'})).toContainText('Configured');
});

test('6. Client workspace only receives its own webhook list',async({page})=>{
  const state=await loginClient(page,'khalid599');
  state.webhooks.push({id:'own-1',tenant:'khalid599',url:'https://own.example.test/hook',events:['messages.upsert'],enabled:true});
  await openWebhooks(page);
  await expect(page.locator('.tablewrap')).toContainText('own.example.test');
  await expect(page.locator('.tablewrap')).not.toContainText('other.example.test');
});

test('7. Regression: client navigation, Create Instance and admin Create Client work',async({page})=>{
  const state=await loginClient(page);
  for(const [tab,heading] of [['dashboard','Quick actions'],['instances','Connect WhatsApp'],['contacts','Add contacts manually'],['campaigns','Create campaign'],['templates','Message templates']]){
    await page.locator('[data-tab="'+tab+'"]').click();
    await expect(page.locator('#content')).toContainText(heading);
  }
  await page.locator('[data-tab="instances"]').click();
  await page.locator('#newName').fill('e2e-instance');
  await page.locator('#create').click();
  await expect(page.locator('#qr .qr-panel')).toBeVisible();
  await expect(page.locator('#qr img.qr')).toBeVisible();
  await installAdminMocks(page,state);
  await page.goto('/admin/clients');
  await page.locator('#key').fill('e2e-admin-key');
  await page.locator('#unlock').click();
  await expect(page.locator('#create')).toBeVisible();
  await page.locator('#username').fill('e2e-client');
  await page.locator('#password').fill('safe-test-password-123');
  await page.locator('#code').fill('E2E-CLIENT');
  await page.locator('#add').click();
  await expect(page.locator('#created')).toContainText('e2e-client');
  await expect(page.locator('.dev-credit')).toContainText('Developed by Muhammad Shahzad');
});

test('8. 375px mobile viewport renders webhook endpoints as labelled cards without horizontal overflow',async({page})=>{
  const state=await loginClient(page);
  state.webhooks.push({id:'mobile-1',tenant:'khalid599',url:'https://mobile.example.test/hook',events:['messages.upsert'],enabled:true,last_status:'success'});
  await openWebhooks(page);
  await page.setViewportSize({width:375,height:812});
  const layout=await page.locator('.tablewrap tr').last().evaluate(el=>({display:getComputedStyle(el).display,tdDisplay:getComputedStyle(el.querySelector('td')).display,label:getComputedStyle(el.querySelector('td'),'::before').content,scrollWidth:document.documentElement.scrollWidth,innerWidth:window.innerWidth}));
  expect(layout.display).toBe('block');
  expect(layout.tdDisplay).toBe('flex');
  expect(layout.label).not.toBe('none');
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth);
});

test('9. Add Contact dispatches POST and always restores its loading state',async({page})=>{
  const state=await loginClient(page);
  await page.locator('[data-tab="contacts"]').click();
  let postCount=0;
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/client/contacts'&&request.method()==='POST')postCount++});
  await page.locator('#cName').fill('Muhammad QA');
  await page.locator('#cPhone').fill('03036277656');
  const button=page.locator('#add');
  await button.click();
  await expect(page.locator('#msg')).toContainText('Contact added successfully');
  await expect(button).toBeEnabled();
  await expect(button).not.toHaveClass(/is-loading/);
  expect(postCount).toBe(1);
  expect(state.createdContacts).toHaveLength(1);
});

test('10. Create Campaign dispatches POST and always restores its loading state',async({page})=>{
  const state=await loginClient(page);
  await page.locator('[data-tab="campaigns"]').click();
  await page.locator('#campContacts').selectOption('1');
  await page.locator('#message').fill('Hello from the QA fixture');
  let postCount=0;
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/client/campaigns'&&request.method()==='POST')postCount++});
  const button=page.locator('#send');
  await button.click();
  await expect(page.locator('#msg')).toContainText('Campaign queued created successfully');
  await expect(button).toBeEnabled();
  await expect(button).not.toHaveClass(/is-loading/);
  expect(postCount).toBe(1);
  expect(state.createdCampaigns).toHaveLength(1);
});


test('390px Campaign History renders labelled cards with reachable actions and no overflow',async({page})=>{
  const state=await loginClient(page);
  state.createdCampaigns.push({id:71,name:'Mobile QA Campaign',status:'completed',status_reason:'Completed',total:3,sent:2,delivered:1,failed:0,campaign_limit:50});
  await page.locator('[data-tab="campaigns"]').click();
  await expect(page.locator('#reports')).toContainText('Mobile QA Campaign');
  await page.setViewportSize({width:390,height:844});
  const card=page.locator('#reports .scroll tr:not(:has(th))').filter({hasText:'Mobile QA Campaign'});
  await expect(card).toBeVisible();
  await expect(card).toHaveCSS('display','block');
  const fields=await card.locator('td').evaluateAll(cells=>cells.map(cell=>({label:getComputedStyle(cell,'::before').content.replaceAll('"',''),text:cell.innerText.trim(),visible:!!(cell.getBoundingClientRect().width&&cell.getBoundingClientRect().height)})));
  expect(fields.map(field=>field.label)).toEqual(['Campaign','Status','Total','Sent','Delivered','Failed','Actions']);
  expect(fields.every(field=>field.visible&&field.text.length>0)).toBe(true);
  const reportButton=card.getByRole('button',{name:'Report'});
  await expect(reportButton).toBeVisible();
  const bounds=await reportButton.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x+bounds.width).toBeLessThanOrEqual(390);
  const size=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
  expect(size.document,JSON.stringify(size)).toBeLessThanOrEqual(size.viewport);
  await reportButton.click();
  await expect(page.getByRole('dialog',{name:'Campaign delivery report'})).toBeVisible();
});

test('Client last-click-wins prevents a delayed contacts response from replacing Campaigns', async ({page}) => {
  await loginClient(page);
  await page.route('**/api/client/contacts',async route=>{await new Promise(resolve=>setTimeout(resolve,500));await route.fallback()});
  await page.locator('[data-tab="contacts"]').click();
  await page.locator('[data-tab="campaigns"]').click();
  await expect(page.locator('#content')).toContainText('Create campaign');
  await page.waitForTimeout(650);
  await expect(page.locator('#content')).toContainText('Create campaign');
  await expect(page.locator('#content')).not.toContainText('Add contacts manually');
});

test('Client Dashboard fits 390, 768, 1024 and 1440px viewports', async ({page}) => {
  await loginClient(page);
  for(const width of [390,768,1024,1440]){
    await page.setViewportSize({width,height:900});
    await page.locator('[data-tab="campaigns"]').click();
    await expect(page.locator('#content')).toContainText('Create campaign');
    const size=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
    expect(size.document,JSON.stringify(size)).toBeLessThanOrEqual(size.viewport);
    await page.locator('[data-tab="dashboard"]').click();
    await expect(page.locator('#content')).toContainText('Quick actions');
  }
});

test('Client theme persists through reload and logout/login; cached tabs paint synchronously', async ({page},testInfo) => {
  await loginClient(page);
  const toggle=page.locator('#clientThemeToggle');
  await expect(toggle).toBeVisible();
  await expect(page.locator('#tenantTitle')).toHaveText('khalid599');
  await expect(page.locator('#identityButton')).toBeVisible();
  await expect(page.locator('.client-header .header-help')).toBeVisible();
  await expect(page.locator('.client-header #logout')).toBeVisible();
  await expect(page.locator('.more-menu')).toHaveCount(0);
  await expect(page.locator('[data-tab="templates"]')).toBeVisible();
  await expect(page.locator('[data-tab="webhooks"]')).toBeVisible();
  await page.locator('#identityButton').click();
  await expect(page.locator('#identityDialog')).toBeVisible();
  await page.locator('#identityCancel').click();
  await expect(page.locator('#identityDialog')).not.toBeVisible();
  await expect(page.locator('#content')).toContainText('Quick actions');
  await page.screenshot({path:testInfo.outputPath('client-dashboard-light.png'),fullPage:true});
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.reload();
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await expect(page.locator('#content')).toContainText('Quick actions');
  await page.screenshot({path:testInfo.outputPath('client-dashboard-dark.png'),fullPage:true});
  const clientNavColors=await page.locator('.tabs button').evaluateAll(els=>els.slice(0,2).map(el=>getComputedStyle(el).backgroundColor));
  expect(clientNavColors).toEqual(['rgb(30, 58, 95)','rgb(23, 36, 58)']);
  await page.locator('#logout').click();
  await expect(page.locator('#login')).toBeVisible();
  await page.locator('#username').fill('khalid599');
  await page.locator('#password').fill('test-password-not-real');
  await page.locator('#clientCode').fill('KHALID01');
  await page.locator('#loginBtn').click();
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.route('**/api/client/instances',async route=>{await new Promise(resolve=>setTimeout(resolve,250));await route.fallback()});
  await page.route('**/api/client/dashboard-stats',async route=>{await new Promise(resolve=>setTimeout(resolve,250));await route.fallback()});
  await page.locator('[data-tab="contacts"]').click();
  await expect(page.locator('#content')).toContainText('Add contacts manually');
  await page.evaluate(()=>window.__clientTabHtmlCache.delete('dashboard'));
  const beforeMs=await page.evaluate(async()=>{const start=performance.now();document.querySelector('[data-tab="dashboard"]').click();await new Promise(resolve=>{const root=document.querySelector('#content'),observer=new MutationObserver(()=>{if(root.innerText.includes('Quick actions')){observer.disconnect();resolve()}});observer.observe(root,{childList:true,subtree:true});if(root.innerText.includes('Quick actions')){observer.disconnect();resolve()}});return performance.now()-start});
  await page.locator('[data-tab="contacts"]').click();
  await expect(page.locator('#content')).toContainText('Add contacts manually');
  const after=await page.evaluate(()=>{const started=performance.now();document.querySelector('[data-tab="dashboard"]').click();return {elapsedMs:performance.now()-started,cacheHit:document.querySelector('#content').dataset.cacheHit==='true',text:document.querySelector('#content').innerText}});
  console.log('Client tab click-to-content: before='+beforeMs.toFixed(2)+'ms; after='+after.elapsedMs.toFixed(2)+'ms');
  expect(after.cacheHit).toBe(true);
  expect(after.text).toContain('Quick actions');
  expect(after.elapsedMs).toBeLessThan(50);
});
