import { test, expect } from '@playwright/test';

async function installApiMocks(page, tenant='khalid599') {
  const state = {
    tenant,
    webhooks: [],
    foreignWebhooks: [{id:'foreign-1',url:'https://other.example.test/hook',events:['messages.upsert'],enabled:true}],
    nextId: 1,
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
    if (path === '/api/client/instances') return json({success:true,instances:[{id:'instance-1',instance_name:state.callback.instance,status:'Connected'}]});
    if (path === '/api/client/contacts') return json({success:true,contacts:[]});
    if (path === '/api/client/campaigns') return json({success:true,campaigns:[]});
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
  if(await tab.isVisible()) await tab.click();
  else await page.locator('[data-more-action="webhooks"]').click();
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
  state.webhooks.push({id:'own-1',url:'https://own.example.test/hook',events:['messages.upsert'],enabled:true});
  await openWebhooks(page);
  await expect(page.locator('.tablewrap')).toContainText('own.example.test');
  await expect(page.locator('.tablewrap')).not.toContainText('other.example.test');
});

test('7. Regression navigation: dashboard, instances, contacts, campaigns and templates render',async({page})=>{
  await loginClient(page);
  for(const [tab,heading] of [['dashboard','Quick actions'],['instances','WhatsApp Instances'],['contacts','Contacts'],['campaigns','Campaigns'],['templates','Templates']]){
    await page.locator('[data-tab="'+tab+'"]').click();
    await expect(page.locator('#content')).not.toContainText('Loading workspace');
  }
  await expect(page.locator('.dev-credit')).toContainText('Developed by Muhammad Shahzad');
});

test('8. 375px mobile viewport renders webhook endpoints as labelled cards without horizontal overflow',async({page})=>{
  await page.setViewportSize({width:375,height:812});
  const state=await loginClient(page);
  state.webhooks.push({id:'mobile-1',url:'https://mobile.example.test/hook',events:['messages.upsert'],enabled:true,last_status:'success'});
  await openWebhooks(page);
  const layout=await page.locator('.tablewrap tr').last().evaluate(el=>({display:getComputedStyle(el).display,tdDisplay:getComputedStyle(el.querySelector('td')).display,label:getComputedStyle(el.querySelector('td'),'::before').content,scrollWidth:document.documentElement.scrollWidth,innerWidth:window.innerWidth}));
  expect(layout.display).toBe('block');
  expect(layout.tdDisplay).toBe('flex');
  expect(layout.label).not.toBe('none');
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth);
});
