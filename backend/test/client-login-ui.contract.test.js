import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('client login presentation preserves auth contract and single responsive help entry', async () => {
  const source = await readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');
  const loginStart = source.indexOf('<div id="login" class="card login">');
  const appStart = source.indexOf('<div id="app" class="hidden">', loginStart);
  const loginCardEnd = source.indexOf('</div><a class="login-help"', loginStart);
  assert.ok(loginStart >= 0 && loginCardEnd > loginStart && appStart > loginCardEnd, 'client login card, support entry and dashboard markup must exist in order');
  const loginMarkup = source.slice(loginStart, loginCardEnd);
  for (const id of ['username', 'password', 'clientCode', 'loginBtn', 'loginError']) {
    assert.ok(loginMarkup.includes('id="' + id + '"'), id + ' DOM ID must remain unchanged');
  }
  assert.ok(!loginMarkup.includes('login-help'), 'support entry must not be duplicated inside the card');
  assert.ok(!loginMarkup.includes('Need Help? Contact Developer'), 'support text must not be inside the card');
  assert.ok(!loginMarkup.includes('class="help-fab"'), 'floating dashboard Help must not be inside the login card');
  assert.ok(source.includes('body:has(#login:not(.hidden)) .help-fab,') && source.includes('body:has(#login:not(.hidden)) .help-dialog,') && source.includes('body:has(#login:not(.hidden)) .help-dialog-card{display:none!important}'), 'floating Help and dialog must be hidden while logged out');
  assert.ok(source.includes('body:has(#login:not(.hidden)) .help-dialog-card{display:none!important}'), 'detached Help card and Chat/Close actions must be hidden while logged out');
  const supportStart = source.indexOf('class="login-help"');
  assert.ok(supportStart > loginCardEnd && supportStart < appStart, 'single support entry must be outside the login card and before the dashboard app');
  assert.equal(source.split('Need Help? Contact Developer').length - 1, 1, 'only one login support entry may be rendered');
  assert.ok(source.includes('white-space:normal;overflow-wrap:anywhere'), 'support text must wrap without truncation');
  assert.ok(source.includes('@media(max-width:480px)'), 'mobile login layout must have dedicated narrow-screen rules');
  assert.ok(source.includes("api('/api/client/login',{method:'POST',body:JSON.stringify({username:$('username').value,password:$('password').value,clientCode:$('clientCode').value})})"), 'login endpoint and request fields must remain unchanged');
  assert.equal((source.slice(source.indexOf('const clientHtml='), source.indexOf('const clientPage=')).match(/<footer class="dev-credit">/g) || []).length, 1, 'client login page must render one developer footer');
  assert.ok(source.includes('aria-label="Auto WhatsApp Sender"') && source.includes('<span>Auto WhatsApp Sender</span>'), 'client login must use Auto WhatsApp Sender branding');
  assert.ok(source.includes('<div class="brand"><svg viewBox="0 0 24 24" aria-hidden="true">') && source.includes('</svg>Auto WhatsApp Sender</div>'), 'client dashboard header must include WhatsApp mark and Auto WhatsApp Sender brand');
  assert.ok(!source.includes('class="help-fab"') && !source.includes('<dialog class="help-dialog"'), 'client page must not render a floating Help pill or Help dialog');
  const adminSource = await readFile(new URL('../src/admin-dashboard.js', import.meta.url), 'utf8');
  assert.ok(adminSource.includes('</svg>Auto WhatsApp Sender</div>'), 'admin header must retain Auto WhatsApp Sender branding with WhatsApp mark');
  assert.ok(!adminSource.includes('class="help-fab"') && !adminSource.includes('<dialog class="help-dialog"'), 'admin page must not render a floating Help pill or Help dialog');
  assert.ok(!/Slim Smart|SLIM SMART/i.test(source + adminSource), 'Slim Smart branding must not appear in either dashboard');

});
