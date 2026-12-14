import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('client login presentation preserves auth contract and single responsive help entry', async () => {
  const source = await readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');
  const loginStart = source.indexOf('<div id="login" class="card login">');
  const appStart = source.indexOf('<div id="app" class="hidden">', loginStart);
  assert.ok(loginStart >= 0 && appStart > loginStart, 'client login markup must exist before the dashboard app');
  const loginMarkup = source.slice(loginStart, appStart);
  for (const id of ['username', 'password', 'clientCode', 'loginBtn', 'loginError']) {
    assert.match(loginMarkup, new RegExp('id="' + id + '"'), id + ' DOM ID must remain unchanged');
  }
  assert.doesNotMatch(loginMarkup, /login-help|Need Help\\? Contact Developer/, 'support entry must not be duplicated inside the card');
  assert.doesNotMatch(loginMarkup, /class="help-fab"/, 'floating dashboard Help must not be inside the login card');
  assert.match(source, /body:has\\(#login:not\\(\\.hidden\\)\\) \\.help-fab,\\s*body:has\\(#login:not\\(\\.hidden\\)\\) \\.help-dialog\\{display:none!important\\}/, 'floating Help and dialog must be hidden while logged out');
  const supportStart = source.indexOf('class="login-help"');
  assert.ok(supportStart > appStart, 'single support entry must be outside the login card');
  assert.equal((source.match(/Need Help\\? Contact Developer/g) || []).length, 1, 'only one login support entry may be rendered');
  assert.match(source, /white-space:normal;overflow-wrap:anywhere/, 'support text must wrap without truncation');
  assert.match(source, /@media\\(max-width:480px\\)[\\s\\S]*?body:has\\(#login:not\\(\\.hidden\\)\\) \\.login-help/, 'mobile login layout must have dedicated narrow-screen rules');
  assert.match(source, /api\\('\\/api\\/client\\/login',\\{method:'POST',body:JSON\\.stringify\\(\\{username:\\$\\('username'\\)\\.value,password:\\$\\('password'\\)\\.value,clientCode:\\$\\('clientCode'\\)\\.value\\}\\)\\}\\)/, 'login endpoint and request fields must remain unchanged');
  assert.equal((source.slice(source.indexOf('const clientHtml='), source.indexOf('const clientPage=')).match(/<footer class="dev-credit">/g) || []).length, 1, 'client login page must render one developer footer');
});
