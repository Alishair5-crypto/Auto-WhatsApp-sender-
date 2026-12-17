import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const client = readFileSync(new URL('../src/client-dashboard.js', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../src/admin-dashboard.js', import.meta.url), 'utf8');

test('client action validation runs in capture phase but generic loading runs after target handlers', () => {
  assert.ok(client.includes("document.addEventListener('click',e=>{validateAction(e)},true)"));
  assert.ok(client.includes("b.id==='add'||b.id==='send'"));
  assert.ok(client.includes("pendingButton=b;b.disabled=true;b.classList.add('is-loading')},false)"));
});

test('client Add Contact and Create Campaign own loading cleanup and have a bounded API request', () => {
  assert.ok(client.includes("button.textContent='Adding…'"));
  assert.ok(client.includes("button.textContent='Add contact'}};"));
  assert.ok(client.includes("button.textContent='Creating…';loading=true"));
  assert.ok(client.includes("button.textContent='Send now / Schedule'}}"));
  assert.ok(client.includes("setTimeout(()=>controller.abort(),15000)"));
  assert.ok(client.includes("Request timed out after 15 seconds."));
});

test('Client Administrator Create Client validation does not disable the button before its handler', () => {
  assert.ok(client.includes("validateClientAdminAdd(e)},true);document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b||b.id!=='add'||b.disabled)return;activeButton=b;b.disabled=true;b.classList.add('is-loading')},false)"));
  assert.ok(client.includes("clearTimeout(timeout);if(activeButton){activeButton.disabled=false"));
});

test('Admin Dashboard validation is capture-phase and loading is deferred until after target handlers', () => {
  assert.ok(admin.includes("document.addEventListener('click',e=>{validateAction(e)},true)"));
  assert.ok(admin.includes("pendingButton=b;b.disabled=true;b.classList.add('is-loading')},false)"));
  assert.ok(admin.includes("setTimeout(()=>controller.abort(),timeoutMs)"));
  assert.ok(admin.includes("button.textContent='➤ Send now / Schedule'}}"));
});
