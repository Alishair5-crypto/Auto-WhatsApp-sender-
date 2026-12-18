import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Admin, Client Administration, Client Login and Client Dashboard share one official WhatsApp logo component', async () => {
  const [logo, admin, client] = await Promise.all([
    readFile(new URL('../src/whatsapp-logo.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/admin-dashboard.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8')
  ]);

  assert.ok(logo.includes('fill="#25D366"'), 'logo background must use official WhatsApp green');
  assert.ok(logo.includes('stroke="#FFFFFF"') && logo.includes('fill="#FFFFFF"'), 'chat bubble and handset must be white');
  assert.ok(logo.includes('class="whatsapp-logo"'), 'shared component must expose one reusable logo class');
  assert.ok(admin.includes("import { whatsappLogoMarkup } from './whatsapp-logo.js'"), 'Admin must import shared component');
  assert.ok(client.includes("import { whatsappLogoMarkup } from './whatsapp-logo.js'"), 'Client must import shared component');
  assert.equal((admin.match(/\$\{whatsappLogoMarkup\(\)\}/g) || []).length, 1, 'Admin header must render the shared component once');
  assert.equal((client.match(/\$\{whatsappLogoMarkup\(\)\}/g) || []).length, 3, 'Client Administration, Client Login and Client Dashboard must render the shared component');
  assert.ok(!client.includes('.login-brand-mark'), 'blue generic login icon styling must be removed');
  for (const source of [admin, client]) {
    assert.ok(source.includes('.whatsapp-logo{display:inline-flex;flex:0 0 36px;width:36px;height:36px;'), 'dashboard logo dimensions must match at 36px');
    assert.ok(source.includes('gap:10px'), 'brand logo/text spacing must be consistent');
  }
});
