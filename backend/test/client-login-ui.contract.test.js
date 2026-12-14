import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('client login presentation preserves the existing auth contract', async () => {
  const source = await readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');
  const loginStart = source.indexOf('<div id="login" class="card login">');
  const appStart = source.indexOf('<div id="app" class="hidden">', loginStart);
  assert.ok(loginStart >= 0 && appStart > loginStart, 'client login markup must exist before the dashboard app');
  const loginMarkup = source.slice(loginStart, appStart);
  for (const id of ['username', 'password', 'clientCode', 'loginBtn', 'loginError']) {
    assert.match(loginMarkup, new RegExp('id="' + id + '"'), id + ' DOM ID must remain unchanged');
  }
  assert.match(loginMarkup, /class="login-help"[^>]*>Need Help\? Contact Developer<\/a>/);
  assert.doesNotMatch(loginMarkup, /class="help-fab"/, 'floating dashboard Help must not be inside the login card');
  assert.match(source, /:has\(#login:not\(\.hidden\)\) \.help-fab\{display:none!important\}/, 'floating Help must be hidden while logged out');
  assert.match(source, /api\('\/api\/client\/login',\{method:'POST',body:JSON\.stringify\(\{username:\$\('username'\)\.value,password:\$\('password'\)\.value,clientCode:\$\('clientCode'\)\.value\}\)\}\)/, 'login endpoint and request fields must remain unchanged');
  assert.equal((source.slice(source.indexOf('const clientHtml='), source.indexOf('const clientPage=')).match(/<footer class="dev-credit">/g) || []).length, 1, 'client login page must render one developer footer');
});
