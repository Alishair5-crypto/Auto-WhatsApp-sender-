import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('client login preserves authentication contract and uses footer-only support', async () => {
  const source = await readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');
  const loginStart = source.indexOf('<div id="login" class="card login">');
  const appStart = source.indexOf('<div id="app" class="hidden">', loginStart);
  const loginCardEnd = source.indexOf('</div><div id="app"', loginStart);
  assert.ok(loginStart >= 0 && loginCardEnd > loginStart && appStart > loginCardEnd);
  const loginMarkup = source.slice(loginStart, loginCardEnd);
  for (const id of ['username', 'password', 'clientCode', 'loginBtn', 'loginError']) {
    assert.ok(loginMarkup.includes('id="' + id + '"'), id + ' DOM ID must remain unchanged');
  }
  assert.doesNotMatch(source, /login-help|Need Help\? Contact Developer/);
  assert.doesNotMatch(source, /help-fab|help-dialog|data-open-help|data-close-help/i);
  assert.match(source, /Developed by Muhammad Shahzad \| Need Help\? WhatsApp:/);
  assert.match(source, /href="https:\/\/wa\.me\/923046093592"/);
  assert.ok(source.includes("api('/api/client/login',{method:'POST',body:JSON.stringify({username:$('username').value,password:$('password').value,clientCode:$('clientCode').value})})"));
  assert.equal((source.slice(source.indexOf('const clientHtml='), source.indexOf('const clientPage=')).match(/<footer class="dev-credit">/g) || []).length, 1);
});

test('client and admin dashboard branding uses Auto WhatsApp Sender only', async () => {
  const client = await readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');
  const admin = await readFile(new URL('../src/admin-dashboard.js', import.meta.url), 'utf8');
  for (const [name, source] of [['client', client], ['admin', admin]]) {
    assert.doesNotMatch(source, /Slim\s+Smart/i, name + ' must not contain legacy product branding');
    assert.match(source, /Auto WhatsApp Sender/, name + ' must show the product brand');
    assert.doesNotMatch(source, /help-fab|help-dialog|data-open-help|data-close-help/i, name + ' must not render floating Help widgets or dialogs');
  }
  assert.match(client, /aria-label="Auto WhatsApp Sender"/);
  assert.match(client, /stroke:#16A34A/);
});
