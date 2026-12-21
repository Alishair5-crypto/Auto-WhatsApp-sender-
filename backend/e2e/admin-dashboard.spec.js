import { test, expect } from '@playwright/test';

test('authenticated Admin pages capture console and page errors and expose read-only reports', async ({ page }, testInfo) => {
  const consoleEntries=[];
  const runtimeErrors=[];
  const unauthorizedResponses=[];
  const sessionResponses=[];
  const adminDashboardRequestsBeforeLogin=[];
  let loginSubmitted=false;
  page.on('console',message=>{
    const entry={route:new URL(page.url()).pathname,type:message.type(),text:message.text()};
    consoleEntries.push(entry);
    if(message.type()==='error')runtimeErrors.push(entry);
  });
  page.on('response',response=>{
    if(response.status()===401)unauthorizedResponses.push({status:response.status(),url:response.url()});
    if(response.url().includes('/api/admin/session'))sessionResponses.push({status:response.status(),url:response.url()});
  });
  page.on('request',request=>{
    if(request.url().includes('/api/admin/dashboard')&&!loginSubmitted)adminDashboardRequestsBeforeLogin.push(request.url());
  });
  page.on('pageerror',error=>{
    runtimeErrors.push({route:new URL(page.url()).pathname,type:'pageerror',message:error.message,stack:error.stack||''});
  });

  try {
    await page.goto('http://127.0.0.1:4174/');
    await expect(page.locator('#helpFab')).toBeVisible();
    await expect(page.locator('#helpFab')).toHaveAttribute('href','https://wa.me/923046093592');
    await expect(page.locator('#login')).toBeVisible();
    await expect(page.locator('#adminKey')).toBeVisible();
    await expect.poll(()=>sessionResponses.length).toBe(1);
    expect(sessionResponses[0].status).toBe(200);
    expect(adminDashboardRequestsBeforeLogin,JSON.stringify(adminDashboardRequestsBeforeLogin,null,2)).toEqual([]);
    expect(unauthorizedResponses,JSON.stringify(unauthorizedResponses,null,2)).toEqual([]);
    await page.locator('#adminKey').fill('qa-only-admin-key');
    loginSubmitted=true;
    await page.locator('#unlock').click();
    const expectHelpButton = async () => {
      const help = page.locator('#helpFab');
      await expect(help).toBeVisible();
      await expect(help).toHaveAttribute('href','https://wa.me/923046093592');
    };
    await expectHelpButton();
    await expect(page.locator('#content')).toContainText('Global client breakdown');
    await expect(page.locator('#content')).toContainText('tenant-alpha');
    await expect(page.locator('#content')).toContainText('Admin / Unassigned');

    await page.goto('http://127.0.0.1:4174/instances');
    await expectHelpButton();
    await expect(page.locator('#content')).toContainText('Create instance');
    await expect(page.locator('#instancesList')).toContainText('shahzad');
    await expect(page.locator('#instancesList')).toContainText('Admin · wa_admin_instances');
    await expect(page.locator('#instancesList')).toContainText('Unavailable');

    await page.goto('http://127.0.0.1:4174/contacts');
    await expectHelpButton();
    await expect(page.locator('#content')).toContainText('Import contacts');
    await page.locator('#duplicateReport').click();
    await expect(page.locator('#duplicateReportBox')).toContainText('Record IDs');
    await expect(page.locator('#duplicateReportBox')).toContainText('101, 102');
    await expect(page.locator('#duplicateReportBox')).not.toContainText('923');
    await expect(page.locator('#duplicateReportBox')).toContainText('tenant-alpha');

    await page.goto('http://127.0.0.1:4174/campaigns');
    await expectHelpButton();
    await expect(page.locator('#content')).toContainText('New campaign');
    await page.goto('http://127.0.0.1:4174/templates');
    await expectHelpButton();
    await expect(page.locator('#content')).toContainText('Client message templates');
    await page.goto('http://127.0.0.1:4174/webhooks');
    await expectHelpButton();
    await expect(page.locator('#content')).toContainText('Evolution webhook health');
    await page.goto('http://127.0.0.1:4174/dashboard');
    await expectHelpButton();
    await expect(page.locator('#content')).toContainText('Global client breakdown');

    await page.goto('http://127.0.0.1:4174/admin/clients');
  const adminClientsHead=await page.locator('.admin-page-head').evaluate(el=>getComputedStyle(el).backgroundColor);
  expect(adminClientsHead).toBe('rgb(255, 255, 255)');
    await expect(page.locator('h1')).toContainText('Client Administration');
    await expect(page.locator('#list')).toBeVisible();
    await expect(page.locator('#clientCount')).toContainText('clients');

    await page.goto('http://127.0.0.1:4174/settings');
    await expect(page.locator('h1')).toContainText('Evolution API Settings');
    await page.locator('#admin').fill('qa-only-admin-key');
    await page.locator('h1').click();
    await expect(page.locator('#status')).toContainText('Saved key:');
  } finally {
    await testInfo.attach('admin-console-capture.json',{body:JSON.stringify({consoleEntries,runtimeErrors,unauthorizedResponses,sessionResponses,adminDashboardRequestsBeforeLogin},null,2),contentType:'application/json'});
  }

  expect(runtimeErrors,JSON.stringify(runtimeErrors,null,2)).toEqual([]);
});


test('Admin theme toggle persists across reload and captures light/dark dashboard screenshots', async ({ page }, testInfo) => {
  await page.goto('http://127.0.0.1:4174/');
  await expect(page.locator('#themeToggle')).toBeVisible();
  await page.locator('#adminKey').fill('qa-only-admin-key');
  await page.locator('#unlock').click();
  await expect(page.locator('#content')).toContainText('Global client breakdown');
  await page.screenshot({path:testInfo.outputPath('admin-dashboard-light.png'),fullPage:true});
  await page.locator('#themeToggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await expect(page.locator('#themeToggle')).toHaveAttribute('aria-pressed','true');
  const navColors=await page.locator('.nav a').evaluateAll(els=>els.slice(0,2).map(el=>getComputedStyle(el).backgroundColor));
  expect(navColors.length).toBe(2);
  expect(navColors.every(color=>color!=='rgb(255, 255, 255)')).toBe(true);
  const switchNav=await page.locator('.admin-switch-nav a[aria-current="page"]').evaluate(el=>getComputedStyle(el).backgroundColor);
  expect(switchNav).toBe('rgb(22, 163, 106)');
  const badge=await page.locator('#connectionBadge').evaluate(el=>({state:el.dataset.state,background:getComputedStyle(el).backgroundColor}));
  if(badge.state==='disconnected')expect(badge.background).toBe('rgb(127, 29, 29)');
  else expect(badge.background).toBe('rgb(20, 83, 45)');
  await expect(page.locator('#content')).toContainText('Global client breakdown');
  await page.screenshot({path:testInfo.outputPath('admin-dashboard-dark.png'),fullPage:true});
});


test('Admin mobile bottom navigation switches sections without reload in under one second at 360/390/430px',async({page},testInfo)=>{
  const tapTimings=[],apiStarted=new Map(),apiTimings=[];
  page.on('request',request=>{if(request.url().includes('/api/'))apiStarted.set(request,Date.now())});
  page.on('response',response=>{const started=apiStarted.get(response.request());if(started!==undefined){apiTimings.push({endpoint:new URL(response.url()).pathname,status:response.status(),durationMs:Date.now()-started});apiStarted.delete(response.request())}});
  await page.setViewportSize({width:390,height:844});
  const sessionResponse=page.waitForResponse(response=>response.url().includes('/api/admin/session'));
  await page.goto('http://127.0.0.1:4174/');
  await sessionResponse;
  await page.locator('#adminKey').fill('qa-only-admin-key');
  const loginResponsePromise=page.waitForResponse(response=>response.url().includes('/api/admin/login'));
  await page.locator('#unlock').click();
  const loginResponse=await loginResponsePromise;console.log('ADMIN LOGIN HTTP',loginResponse.status(),await loginResponse.text());
  await expect(page.locator('#content')).toContainText('Global client breakdown');
  for(const width of [360,390,430]){
    await page.setViewportSize({width,height:844});
    await page.evaluate(()=>window.scrollTo(0,0));
    await expect(page.locator('.top')).toBeVisible();
    await expect(page.locator('#connectionBadge')).toBeVisible();
    await expect(page.locator('.nav')).toBeVisible();
    const shellLayout=await page.evaluate(()=>{const header=document.querySelector('.top').getBoundingClientRect(),switcher=document.querySelector('.admin-switch-nav').getBoundingClientRect(),heading=document.querySelector('#heading').getBoundingClientRect();return{headerBottom:header.bottom,switcherTop:switcher.top,switcherBottom:switcher.bottom,headingTop:heading.top,switcherPosition:getComputedStyle(document.querySelector('.admin-switch-nav')).position}});
    expect(shellLayout.switcherPosition,'admin/client switcher must stay in normal flow').toBe('static');
    expect(shellLayout.switcherTop,JSON.stringify(shellLayout)).toBeGreaterThanOrEqual(shellLayout.headerBottom-1);
    expect(shellLayout.headingTop,JSON.stringify(shellLayout)).toBeGreaterThanOrEqual(shellLayout.switcherBottom-1);
    const size=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
    expect(size.document,JSON.stringify(size)).toBeLessThanOrEqual(size.viewport);
    for(const [href,heading] of [['/instances','Instances'],['/contacts','Contacts'],['/campaigns','Campaigns'],['/','Dashboard']]){
      const nav=page.locator('.nav a[href="'+href+'"]');
      const before=await page.evaluate(()=>performance.getEntriesByType('navigation').length),start=await page.evaluate(()=>performance.now());
      await nav.click();
      await expect(nav).toHaveClass(/active/);
      await expect(page.locator('#heading')).toHaveText(heading);
      const elapsed=await page.evaluate(start=>performance.now()-start,start);
      expect(elapsed,href+' at '+width+'px').toBeLessThan(1000);tapTimings.push({width,section:heading,elapsedMs:Number(elapsed.toFixed(1))});
      expect(await page.evaluate(()=>performance.getEntriesByType('navigation').length)).toBe(before);
    }
    const more=page.locator('.nav .more-menu');
    await more.locator('.more-toggle').click();
    await expect(more.locator('.more-toggle')).toHaveAttribute('aria-expanded','true');
    await expect(more.getByRole('link',{name:'Templates'})).toBeVisible();
    if(width===390){await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:testInfo.outputPath('admin-mobile-navigation-390.png'),fullPage:false});}
    await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
    const bounds=await page.evaluate(()=>{const footer=document.querySelector('.dev-credit'),footerBox=footer.getBoundingClientRect(),nav=document.querySelector('.nav').getBoundingClientRect();return{footerBottom:footerBox.bottom,navTop:nav.top,footerPosition:getComputedStyle(footer).position}});
    expect(bounds.footerPosition,'developer credit must remain in document flow').toBe('static');
    expect(bounds.footerBottom,JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.navTop);
  }
  await testInfo.attach('admin-mobile-navigation-timings.json',{body:JSON.stringify({tapTimings,apiTimings},null,2),contentType:'application/json'});
  console.log('ADMIN MOBILE NAV TIMINGS',JSON.stringify({tapTimings,apiTimings}));
});
