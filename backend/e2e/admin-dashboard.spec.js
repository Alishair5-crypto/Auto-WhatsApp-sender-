import { test, expect } from '@playwright/test';

test('authenticated Admin pages capture console and page errors and expose read-only reports', async ({ page }, testInfo) => {
  const consoleEntries=[];
  const runtimeErrors=[];
  page.on('console',message=>{
    const entry={route:new URL(page.url()).pathname,type:message.type(),text:message.text()};
    consoleEntries.push(entry);
    if(message.type()==='error')runtimeErrors.push(entry);
  });
  page.on('pageerror',error=>{
    runtimeErrors.push({route:new URL(page.url()).pathname,type:'pageerror',message:error.message,stack:error.stack||''});
  });

  try {
    await page.goto('http://127.0.0.1:4174/');
    await page.locator('#adminKey').fill('qa-only-admin-key');
    await page.locator('#unlock').click();
    await expect(page.locator('#content')).toContainText('Global client breakdown');
    await expect(page.locator('#content')).toContainText('tenant-alpha');
    await expect(page.locator('#content')).toContainText('Admin / Unassigned');

    await page.goto('http://127.0.0.1:4174/instances');
    await expect(page.locator('#content')).toContainText('Create instance');
    await expect(page.locator('#instancesList')).toContainText('shahzad');
    await expect(page.locator('#instancesList')).toContainText('Admin · wa_admin_instances');
    await expect(page.locator('#instancesList')).toContainText('Unavailable');

    await page.goto('http://127.0.0.1:4174/contacts');
    await expect(page.locator('#content')).toContainText('Import contacts');
    await page.locator('#duplicateReport').click();
    await expect(page.locator('#duplicateReportBox')).toContainText('Record IDs');
    await expect(page.locator('#duplicateReportBox')).toContainText('101, 102');
    await expect(page.locator('#duplicateReportBox')).not.toContainText('923');
    await expect(page.locator('#duplicateReportBox')).toContainText('tenant-alpha');

    await page.goto('http://127.0.0.1:4174/campaigns');
    await expect(page.locator('#content')).toContainText('New campaign');
    await page.goto('http://127.0.0.1:4174/templates');
    await expect(page.locator('#content')).toContainText('Client message templates');
    await page.goto('http://127.0.0.1:4174/webhooks');
    await expect(page.locator('#content')).toContainText('Evolution webhook health');
    await page.goto('http://127.0.0.1:4174/dashboard');
    await expect(page.locator('#content')).toContainText('Global client breakdown');

    await page.goto('http://127.0.0.1:4174/admin/clients');
    await expect(page.locator('h1')).toContainText('Client Administration');
    await expect(page.locator('#list')).toBeVisible();
    await expect(page.locator('#clientCount')).toContainText('clients');

    await page.goto('http://127.0.0.1:4174/settings');
    await expect(page.locator('h1')).toContainText('Evolution API Settings');
    await page.locator('#admin').fill('qa-only-admin-key');
    await page.locator('h1').click();
    await expect(page.locator('#status')).toContainText('Saved key:');
  } finally {
    await testInfo.attach('admin-console-capture.json',{body:JSON.stringify({consoleEntries,runtimeErrors},null,2),contentType:'application/json'});
  }

  expect(runtimeErrors,JSON.stringify(runtimeErrors,null,2)).toEqual([]);
});
