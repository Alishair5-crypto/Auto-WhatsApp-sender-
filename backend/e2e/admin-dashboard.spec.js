import { test, expect } from '@playwright/test';

test('authenticated Admin pages capture console and page errors with direct header Help', async ({ page }, testInfo) => {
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
    await expect(page.locator('#helpFab')).toHaveCount(0);
    await expect(page.locator('#login')).toBeVisible();
    await expect(page.locator('#adminKey')).toBeVisible();
    await expect.poll(()=>sessionResponses.length).toBe(1);
    expect(sessionResponses[0].status).toBe(200);
    expect(adminDashboardRequestsBeforeLogin,JSON.stringify(adminDashboardRequestsBeforeLogin,null,2)).toEqual([]);
    expect(unauthorizedResponses,JSON.stringify(unauthorizedResponses,null,2)).toEqual([]);
    await page.locator('#adminKey').fill('qa-only-admin-key');
    loginSubmitted=true;
    await page.locator('#unlock').click();
    const expectHeaderActions = async () => {
      await expect(page.locator('.more-menu')).toHaveCount(0);
      const help=page.locator('.top .header-help[href="https://wa.me/923046093592"]');
      await expect(help).toBeVisible();
      await expect(help).toHaveAttribute('target','_blank');
      await expect(page.locator('.top #logout')).toBeVisible();
      await expect(page.locator('.top #themeToggle')).toBeVisible();
      await expect(page.locator('.top .header-identity')).toContainText('Admin');
      await expect(page.locator('.top .brand')).toContainText('Auto WhatsApp Sender');
      const viewport=page.viewportSize();
      await page.setViewportSize({width:390,height:844});
      await expect(page.getByRole('link',{name:'Templates',exact:true})).toBeVisible();
      await expect(page.getByRole('link',{name:'Webhooks',exact:true})).toBeVisible();
      const navWidth=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
      expect(navWidth.document,JSON.stringify(navWidth)).toBeLessThanOrEqual(navWidth.viewport);
      if(viewport)await page.setViewportSize(viewport);
    };
    await expectHeaderActions();
    await expect(page.locator('#content')).toContainText('Global client breakdown');
    await expect(page.locator('#content')).toContainText('tenant-alpha');
    await expect(page.locator('#content')).toContainText('Admin / Unassigned');

    await page.goto('http://127.0.0.1:4174/instances');
    await expectHeaderActions();
    await expect(page.locator('#content')).toContainText('Create instance');
    await expect(page.locator('#instancesList')).toContainText('cl_khalid599');
    await expect(page.locator('#instancesList')).toContainText('Admin · wa_admin_instances');
    await expect(page.locator('#instancesList')).toContainText('Unavailable');

    await page.goto('http://127.0.0.1:4174/contacts');
    await expectHeaderActions();
    await expect(page.locator('#content')).toContainText('Import contacts');
    await page.locator('#duplicateReport').click();
    await expect(page.locator('#duplicateReportBox')).toContainText('Record IDs');
    await expect(page.locator('#duplicateReportBox')).toContainText('101, 102');
    await expect(page.locator('#duplicateReportBox')).not.toContainText('923');
    await expect(page.locator('#duplicateReportBox')).toContainText('tenant-alpha');

    await page.goto('http://127.0.0.1:4174/campaigns');
    await expectHeaderActions();
    await expect(page.locator('#content')).toContainText('New campaign');
    await page.goto('http://127.0.0.1:4174/templates');
    await expectHeaderActions();
    await expect(page.locator('#content')).toContainText('Client message templates');
    await page.goto('http://127.0.0.1:4174/webhooks');
    await expectHeaderActions();
    await expect(page.locator('#content')).toContainText('Evolution webhook health');
    await page.goto('http://127.0.0.1:4174/dashboard');
    await expectHeaderActions();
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


test('Admin last-click-wins prevents a delayed Contacts response from replacing Campaigns', async ({page}) => {
  await page.goto('http://127.0.0.1:4174/');
  await page.locator('#adminKey').fill('qa-only-admin-key');
  await page.locator('#unlock').click();
  await expect(page.locator('#content')).toContainText('Global client breakdown');
  await page.route('**/api/admin/contacts?*',async route=>{await new Promise(resolve=>setTimeout(resolve,500));await route.fallback()});
  await page.getByRole('link',{name:'Contacts',exact:true}).click();
  await page.getByRole('link',{name:'Campaigns',exact:true}).click();
  await expect(page.locator('#content')).toContainText('New campaign');
  await page.waitForTimeout(650);
  await expect(page.locator('#content')).toContainText('New campaign');
  await expect(page.locator('#content')).not.toContainText('Import contacts');
});

test('Admin cached tabs paint synchronously after first load', async ({page}) => {
  await page.goto('http://127.0.0.1:4174/');
  await page.locator('#adminKey').fill('qa-only-admin-key');
  await page.locator('#unlock').click();
  await expect(page.locator('#content')).toContainText('Global client breakdown');
  await page.getByRole('link',{name:'Instances',exact:true}).click();
  await expect(page.locator('#instancesList')).toContainText('shahzad');
  await page.getByRole('link',{name:'Dashboard',exact:true}).click();
  await expect(page.locator('#content')).toContainText('Global client breakdown');
  const cached=await page.evaluate(()=>{const start=performance.now();document.querySelector('.nav a[href="/instances"]').click();return {elapsedMs:performance.now()-start,cacheHit:document.querySelector('#content').dataset.cacheHit==='true',text:document.querySelector('#content').innerText}});
  console.log('[PERF] Admin cached tab paint: '+cached.elapsedMs.toFixed(2)+'ms');
  expect(cached.cacheHit).toBe(true);
  expect(cached.text).toContain('Create instance');
  expect(cached.elapsedMs).toBeLessThan(50);
});

test('Admin and Client Administration fit 390, 768, 1024 and 1440px viewports', async ({page}) => {
  await page.goto('http://127.0.0.1:4174/');
  await page.locator('#adminKey').fill('qa-only-admin-key');
  await page.locator('#unlock').click();
  await expect(page.locator('#content')).toContainText('Global client breakdown');
  for(const width of [390,768,1024,1440]){
    await page.setViewportSize({width,height:900});
    const size=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
    expect(size.document,JSON.stringify(size)).toBeLessThanOrEqual(size.viewport);
  }
  await page.goto('http://127.0.0.1:4174/admin/clients');
  await expect(page.locator('h1')).toContainText('Client Administration');
  await expect(page.locator('#list')).toBeVisible();
  for(const width of [390,768,1024,1440]){
    await page.setViewportSize({width,height:900});
    const size=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
    expect(size.document,JSON.stringify(size)).toBeLessThanOrEqual(size.viewport);
  }
  await page.setViewportSize({width:390,height:844});
  const clientCard=page.locator('.client-admin-content .scroll tr:not(:has(th))').filter({hasText:'tenant-alpha'});
  await expect(clientCard).toBeVisible();
  await expect(clientCard).toHaveCSS('display','block');
  const cardFields=await clientCard.locator('td').evaluateAll(cells=>cells.map(cell=>({label:getComputedStyle(cell,'::before').content.replaceAll('"',''),text:cell.innerText,visible:!!(cell.getBoundingClientRect().width&&cell.getBoundingClientRect().height)})));
  expect(cardFields.map(field=>field.label)).toEqual(['Client','Code','Status','Instances','Instance limit','Pool cap (total)','Pool allocated','Contacts','Campaigns','Action']);
  expect(cardFields.every(field=>field.visible&&field.text.trim().length>0)).toBe(true);
  const disable=clientCard.getByRole('button',{name:'Disable'});
  await expect(disable).toBeVisible();
  const actionBounds=await disable.boundingBox();
  expect(actionBounds).not.toBeNull();
  expect(actionBounds.x).toBeGreaterThanOrEqual(0);
  expect(actionBounds.x+actionBounds.width).toBeLessThanOrEqual(390);
  await expect(page.locator('.client-admin-content')).toContainText('Client Administration');
});

test('Admin theme toggle persists across reload and captures light/dark dashboard screenshots', async ({ page }, testInfo) => {
  await page.goto('http://127.0.0.1:4174/');
  await expect(page.locator('#themeToggle')).toBeVisible();
  await expect(page.locator('.top .brand')).toContainText('Auto WhatsApp Sender');
  await expect(page.locator('.top .header-identity')).toContainText('Admin');
  await expect(page.locator('.top .header-help')).toBeVisible();
  await expect(page.locator('.top #logout')).toBeVisible();
  await expect(page.locator('.more-menu')).toHaveCount(0);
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
  expect(switchNav).toBe('rgb(29, 78, 216)');
  const loadingRail=await page.evaluate(()=>{const probe=document.createElement('div');probe.className='loading';document.body.append(probe);const display=getComputedStyle(probe,'::before').display;probe.remove();return display});
  expect(loadingRail).toBe('none');
  const switchNavPosition=await page.locator('.shell > .admin-switch-nav').evaluate(el=>getComputedStyle(el).position);
  expect(switchNavPosition).not.toBe('fixed');
  const badge=await page.locator('#connectionBadge').evaluate(el=>({state:el.dataset.state,background:getComputedStyle(el).backgroundColor}));
  if(badge.state==='disconnected')expect(badge.background).toBe('rgb(127, 29, 29)');
  else expect(badge.background).toBe('rgb(20, 83, 45)');
  await expect(page.locator('#content')).toContainText('Global client breakdown');
  await page.screenshot({path:testInfo.outputPath('admin-dashboard-dark.png'),fullPage:true});
});
