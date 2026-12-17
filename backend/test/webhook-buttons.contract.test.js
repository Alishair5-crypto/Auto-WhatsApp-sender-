import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');

test('webhook click handling is delegated only after the dynamic markup exists', () => {
  const webhookStart = source.indexOf("if(tab==='webhooks')");
  const markup = source.indexOf('content.innerHTML=', webhookStart);
  const delegatedHandler = source.indexOf('content.onclick=async event=>', webhookStart);

  assert.notEqual(webhookStart, -1, 'webhook render branch exists');
  assert.ok(markup > webhookStart, 'webhook markup is rendered');
  assert.ok(delegatedHandler > markup, 'Retry and Add handlers are attached after markup insertion');
  assert.match(source, /data-webhook-area/);
  assert.match(source, /b\.closest\('\[data-webhook-area\]'\)/);
  assert.doesNotMatch(source, /document\.querySelectorAll\('\[data-retry-evolution-hook\]'\)/);
});

test('Add webhook opens a guarded form without generic capture-phase validation blocking it', () => {
  assert.match(source, /id="webhookForm" hidden/);
  assert.match(source, /button\.id==='addWebhook'/);
  assert.match(source, /form\.hidden=false/);
  assert.match(source, /id="webhookActive" type="checkbox" checked/);
  assert.match(source, /id="webhookSecret" type="password"/);
  assert.match(source, /if\(!content\)return/);
});

test('Retry registration handler runs after render and displays the provider error', () => {
  assert.match(source, /button\.matches\('\[data-retry-evolution-hook\]'\)/);
  assert.ok(source.includes("api('/api/webhooks/retry-evolution'"));
  assert.ok(source.includes('JSON.stringify({instance})'));
  assert.match(source, /showHookError\('evolutionHookResult',error\)/);
  assert.match(source, /providerResponse:result\.providerResponse/);
});

test('Webhook DOM access uses guarded lookups and safe text updates', () => {
  assert.match(source, /const getHook=id=>content\.querySelector\('#'\+id\)/);
  assert.match(source, /const writeHook=\(id,value\)=>\{const el=getHook\(id\);if\(el\)el\.textContent=/);
  assert.match(source, /function say\(x\)\{const el=\$\('msg'\);if\(el\)el\.textContent=/);
});
