import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');

test('webhook action handlers retain the original PR #28 registration order', () => {
  const webhookStart = source.indexOf("if(tab==='webhooks')");
  const markup = source.indexOf("$('content').innerHTML=", webhookStart);
  const retryBinding = source.indexOf("document.querySelectorAll('[data-retry-evolution-hook]')", webhookStart);
  const addBinding = source.indexOf("$('addWebhook').onclick=", webhookStart);

  assert.notEqual(webhookStart, -1, 'webhook render branch exists');
  assert.ok(markup > webhookStart, 'webhook markup is rendered');
  assert.ok(retryBinding > webhookStart && retryBinding < markup, 'PR #28 registers Retry handlers before inserting callback buttons');
  assert.ok(addBinding > markup, 'PR #28 binds Add handler after inserting the Add button');
});

test('Add webhook reveals the original PR #28 inline form', () => {
  assert.match(source, /<div id="webhookForm" hidden>/);
  assert.match(source, /\$\('addWebhook'\)\.onclick=\(\)=>\{/);
  assert.match(source, /form\.hidden=false/);
  assert.match(source, /\$\('cancelWebhook'\)\.onclick=\(\)=>\{form\.hidden=true\}/);
  assert.doesNotMatch(source, /<dialog id="webhookDialog"/);
});

test('Retry webhook retains the original PR #28 progress and error feedback', () => {
  assert.match(source, /button\.onclick=async\(\)=>\{const instance=button\.dataset\.retryEvolutionHook;button\.disabled=true;button\.textContent='Registering…'/);
  assert.match(source, /catch\(error\)\{say\(error\.message\);button\.disabled=false;button\.textContent='Retry webhook registration'\}/);
  assert.match(source, /data-retry-evolution-hook/);
  assert.doesNotMatch(source, /\[Webhook\] Retry clicked|\[Webhook\] Retry failed/);
});
