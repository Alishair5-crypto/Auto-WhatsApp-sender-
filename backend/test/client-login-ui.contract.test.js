import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('client login preserves auth contract, Auto WhatsApp Sender branding and footer-only support', async () => {
  const source = await readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');
  const loginStart = source.indexOf('<div id="login" class="card login">');
  const appStart = source.indexOf('<div id="app" class="hidden">', loginStart);
  assert.ok(loginStart >= 0 && appStart > loginStart, 'client login and dashboard markup must exist in order');
  const loginMarkup = source.slice(loginStart, appStart);
  for (const id of ['username', 'password', 'clientCode', 'loginBtn', 'loginError']) {
    assert.ok(loginMarkup.includes('id="' + id + '"'), id + ' DOM ID must remain unchanged');
  }
  assert.ok(loginMarkup.includes('aria-label="Auto WhatsApp Sender"') && loginMarkup.includes('<span>Auto WhatsApp Sender</span>'), 'login must use the product brand');
  assert.ok(source.includes('${whatsappLogoMarkup()}Auto WhatsApp Sender</div>'), 'authenticated client header must use the shared WhatsApp logo component');
  assert.ok(!/Slim Smart|SLIM SMART/i.test(source), 'client UI must not contain Slim Smart branding');
  assert.ok(!source.includes('class="login-help"') && !source.includes('Need Help? Contact Developer'), 'support must not be duplicated outside the footer');
  assert.ok(!source.includes('class="help-fab"') && !source.includes('class="help-dialog"') && !source.includes('data-open-help') && !source.includes('data-close-help'), 'client and client-admin pages must not render floating Help or Help dialogs');
  assert.ok(source.includes('<footer class="dev-credit">Developed by Muhammad Shahzad | Need Help? WhatsApp:'), 'developer support must remain in the footer');
  assert.ok(source.includes('https://wa.me/923046093592'), 'footer WhatsApp support link must remain intact');
  assert.ok(!source.includes('<details class="more-menu"') && source.includes('class="header-help"') && source.includes('id="logout"'), 'Client navigation must remove More and expose Help and Logout in the header');
  assert.ok(source.includes('id="identityButton"') && source.includes('id="clientThemeToggle"'), 'Client header identity and theme controls must remain available');
  assert.ok(source.includes('tabs button[data-tab="instances"] svg{color:#16A34A}') && source.includes('tabs button[data-tab="campaigns"] svg{color:#EA5808}'), 'colorful navigation icon treatment must remain');
  assert.ok(source.includes("api('/api/client/login',{method:'POST',body:JSON.stringify({username:$('username').value,password:$('password').value,clientCode:$('clientCode').value})})"), 'login endpoint and request fields must remain unchanged');
  assert.equal((source.slice(source.indexOf('const clientHtml='), source.indexOf('const clientPage=')).match(/<footer class="dev-credit">/g) || []).length, 1, 'client login page must render one developer footer');
});

test('admin dashboard preserves product branding and exposes direct header Help without More', async () => {
  const source = await readFile(new URL('../src/admin-dashboard.js', import.meta.url), 'utf8');
  assert.ok(source.includes('${whatsappLogoMarkup()}Auto WhatsApp Sender</div>'), 'admin header must use the shared WhatsApp logo component');
  assert.ok(!/Slim Smart|SLIM SMART/i.test(source), 'admin UI must not contain Slim Smart branding');
  assert.ok(!source.includes('<details class="more-menu"') && source.includes('class="header-help"') && source.includes('https://wa.me/923046093592'), 'Admin must expose direct header Help and remove More');
  assert.ok(source.includes('id="logout"') && source.includes('id="themeToggle"'), 'Admin header must retain Logout and theme controls');
  assert.ok(!source.includes('class="help-fab"') && !source.includes('id="helpFab"'), 'Admin pages must not render a floating Help control');
  assert.ok(!source.includes('class="help-dialog"') && !source.includes('data-open-help') && !source.includes('data-close-help'), 'Admin Help must remain a direct WhatsApp link without an unnecessary dialog');
  assert.ok(source.includes('<footer class="dev-credit">Developed by Muhammad Shahzad | Need Help? WhatsApp:'), 'admin developer support must remain in the footer');
});
