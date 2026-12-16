import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');

test('webhook action handlers bind only after their dynamic markup is inserted', () => {
  const webhookStart = source.indexOf("if(tab==='webhooks')");
  const markup = source.indexOf("$('content').innerHTML=", webhookStart);
  const retryBinding = source.indexOf("document.querySelectorAll('[data-retry-evolution-hook]')", webhookStart);
  const addBinding = source.indexOf("$('addWebhook').addEventListener('click'", webhookStart);

  assert.notEqual(webhookStart, -1, 'webhook render branch exists');
  assert.ok(markup > webhookStart, 'webhook markup is rendered');
  assert.ok(retryBinding > markup, 'Retry handlers bind after callback buttons enter the DOM');
  assert.ok(addBinding > markup, 'Add handler binds after the Add button enters the DOM');
});

test('Add webhook opens a real dialog and is exempt from generic capture validation', () => {
  assert.match(source, /<dialog id="webhookDialog"/);
  assert.match(source, /\$\('addWebhook'\)\.addEventListener\('click'/);
  assert.match(source, /dialog\.showModal\(\)/);
  assert.match(source, /b\.id==='addWebhook'/);
  assert.match(source, /webhookDialog/);
});

test('Retry webhook provides visible progress and explicit console/error feedback', () => {
  assert.match(source, /async event=>\{button\.textContent='Registering…';button\.disabled=true;event\.preventDefault\(\)/);
  assert.match(source, /\[Webhook\] Retry clicked/);
  assert.match(source, /\[Webhook\] Retry failed/);
  assert.match(source, /Webhook registration failed: '\+error\.message/);
  assert.match(source, /data-retry-evolution-hook/);
});
