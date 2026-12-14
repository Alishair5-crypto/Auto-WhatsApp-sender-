import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('admin and client dashboard pages keep developer support in the footer only', async () => {
  const [admin, client] = await Promise.all([
    readFile(new URL('../src/admin-dashboard.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/client-dashboard.js', import.meta.url), 'utf8')
  ]);
  for (const [name, source] of [['admin', admin], ['client', client]]) {
    assert.doesNotMatch(source, /help-fab|help-dialog|data-open-help|data-close-help/i, name + ' must not include floating Help or a Help dialog');
    assert.match(source, /Developed by Muhammad Shahzad \| Need Help\? WhatsApp:/, name + ' footer credit must remain');
    assert.match(source, /href="https:\/\/wa\.me\/923046093592"/, name + ' footer WhatsApp number must remain clickable');
  }
});
