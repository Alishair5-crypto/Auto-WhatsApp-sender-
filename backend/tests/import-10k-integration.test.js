import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pg from 'pg';
import { createHash } from 'node:crypto';
import { registerClientDashboard } from '../src/client-dashboard.js';

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required for the isolated PostgreSQL import integration test');

const tokenHash = token => createHash('sha256').update(String(token)).digest('hex');

test('real PostgreSQL 10,000-row import: counts, normalization, batch logs, resume, pagination and search', { timeout: 60000 }, async t => {
  const pool = new Pool({ connectionString: DATABASE_URL, max: 8 });
  const app = express();
  app.use(express.json({ limit: '16mb' }));

  // The GitHub Actions PostgreSQL service is disposable and isolated from Railway/KHALID01.
  await pool.query(`
    DROP TABLE IF EXISTS wa_contact_import_jobs, wa_client_sessions, wa_client_login_attempts,
      wa_client_instances, wa_client_templates, wa_client_daily_usage, wa_client_webhook_deliveries,
      wa_client_webhooks, wa_campaign_messages, wa_campaigns, wa_contacts, wa_clients CASCADE;
    CREATE TABLE wa_contacts (
      id bigserial PRIMARY KEY, client_id bigint, name text NOT NULL, phone text NOT NULL,
      email text, group_name text, notes text, opted_in boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX wa_contacts_client_phone_uq
      ON wa_contacts(client_id, phone) WHERE client_id IS NOT NULL;
    CREATE TABLE wa_campaigns (id bigserial PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE wa_campaign_messages (id bigserial PRIMARY KEY, campaign_id bigint, client_id bigint, status text, details jsonb NOT NULL DEFAULT '{}'::jsonb);
  `);

  const { runContactImportWorker } = await registerClientDashboard(app, {
    pool,
    admin: (_req, _res, next) => next(),
    decryptSecret: () => 'test-only-secret',
    startContactImportWorker: false
  });

  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const request = (path, options = {}) => nativeFetch(base + path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: 'Bearer ' + options.token } : {}),
      ...options.headers
    }
  });

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await pool.query('DROP TABLE IF EXISTS wa_contact_import_jobs, wa_client_sessions, wa_client_login_attempts, wa_client_instances, wa_client_templates, wa_client_daily_usage, wa_client_webhook_deliveries, wa_client_webhooks, wa_campaign_messages, wa_campaigns, wa_contacts, wa_clients CASCADE').catch(() => {});
    await pool.end();
  });

  // Create a dedicated tenant. TEST_TENANT_10K is its unique client code;
  // client_id remains the numeric FK used by the existing production schema.
  const password = 'Isolated10K-Test-Password!';
  const created = await pool.query(
    "INSERT INTO wa_clients(client_code,username,password_hash,password_salt) VALUES($1,$2,$3,$4) RETURNING id",
    ['TEST_TENANT_10K', 'test_tenant_10k', 'unused', 'unused']
  );
  const clientId = created.rows[0].id;
  const { scryptSync } = await import('node:crypto');
  const salt = 'isolated-10k-test-salt';
  await pool.query('UPDATE wa_clients SET password_hash=$1,password_salt=$2 WHERE id=$3',
    [scryptSync(password, salt, 64).toString('hex'), salt, clientId]);

  // Seed exactly 400 tenant-local duplicates. No production database is referenced.
  const duplicatePhones = Array.from({ length: 400 }, (_, i) => '923' + String(900000000 + i));
  await pool.query(
    `INSERT INTO wa_contacts(client_id,name,phone,email) SELECT $1,'Existing duplicate '||d.n,d.phone,'seed@example.test' FROM unnest($2::text[]) WITH ORDINALITY AS d(phone,n)`,
    [clientId, duplicatePhones]
  );

  const rows = [];
  // 9,500 unique valid contacts. The first two rows explicitly exercise normalization.
  rows.push({ _row: 2, name: 'NameSearchNeedle', phone: '03001234567', email: 'first@example.test' });
  rows.push({ _row: 3, name: 'Second normalized', phone: '923001234568', email: 'emailneedle@example.test' });
  for (let i = 2; i < 9500; i++) {
    const phone = '923' + String(100000000 + i);
    rows.push({
      _row: i + 2,
      name: i === 25 ? 'SearchNameNeedle' : 'New Contact ' + i,
      phone,
      email: i === 26 ? 'SearchEmailNeedle@example.test' : 'contact' + i + '@example.test'
    });
  }
  for (let i = 0; i < 400; i++) {
    rows.push({ _row: rows.length + 2, name: 'Duplicate ' + i, phone: duplicatePhones[i], email: 'duplicate@example.test' });
  }
  // 67 invalid rows: 34 empty phones and 33 malformed phones. Email is optional, so the remaining 33 phone rows are valid.
  for (let i = 0; i < 34; i++) rows.push({ _row: rows.length + 2, name: 'Empty phone ' + i, phone: '', email: 'invalid@example.test' });
  for (let i = 0; i < 33; i++) rows.push({ _row: rows.length + 2, name: 'Wrong phone ' + i, phone: '12345-not-a-mobile-' + i, email: 'invalid@example.test' });
  for (let i = 0; i < 33; i++) rows.push({ _row: rows.length + 2, name: 'Empty email ' + i, phone: '923' + String(700000000 + i), email: '' });

  assert.equal(rows.length, 10000, 'fixture must contain exactly 10,000 rows');
  assert.equal(rows.filter(r => /^923\d{9}$/.test(r.phone) || /^03\d{9}$/.test(r.phone)).length, 9933);
  console.log('FIXTURE: exactly 10,000 rows (9,500 new, 400 duplicates, 100 invalid)');

  const login = await request('/api/client/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'test_tenant_10k', password, clientCode: 'TEST_TENANT_10K' })
  });
  assert.equal(login.status, 200, 'isolated test tenant login must succeed');
  const { token } = await login.json();
  assert.ok(token);

  const importResponse = await request('/api/client/contacts/import', {
    method: 'POST', token, body: JSON.stringify({ contacts: rows })
  });
  assert.equal(importResponse.status, 202, 'import endpoint must create a persistent job');
  const { jobId } = await importResponse.json();
  assert.ok(jobId);

  // Capture the real worker's log output to prove all ten 1,000-row batches ran.
  const batchLogs = [];
  const originalLog = console.log;
  console.log = (...args) => { batchLogs.push(args.join(' ')); originalLog(...args); };
  try {
    // Three batches, then simulate the browser closing: no further browser requests occur.
    await runContactImportWorker();
    await runContactImportWorker();
    await runContactImportWorker();
    const checkpoint = await pool.query(
      'SELECT status,imported,duplicates,failed,imported+duplicates+failed AS processed,claimed_at FROM wa_contact_import_jobs WHERE id=$1',
      [jobId]
    );
    assert.equal(checkpoint.rows[0].status, 'processing');
    assert.equal(Number(checkpoint.rows[0].processed), 3000);
    assert.equal(checkpoint.rows[0].claimed_at, null, 'completed batch releases the lease for a safe restart');
    console.log('BROWSER CLOSE SIMULATION: client stopped polling after batch 3; persisted job checkpoint:', JSON.stringify(checkpoint.rows[0]));

    // Simulate a restarted worker with a fresh PostgreSQL connection pool.
    const restartedPool = new Pool({ connectionString: DATABASE_URL, max: 4 });
    try {
      const restartedWorker = await registerClientDashboard(express(), {
        pool: restartedPool,
        admin: (_req, _res, next) => next(),
        decryptSecret: () => 'test-only-secret',
        startContactImportWorker: false
      });
      await restartedWorker.runContactImportWorker();
      assert.ok(batchLogs.includes('Batch 4/10 done'), 'restarted worker must resume at batch 4, not batch 1');
      for (let i = 5; i <= 10; i++) await restartedWorker.runContactImportWorker();
    } finally {
      await restartedPool.end();
    }
  } finally {
    console.log = originalLog;
  }

  const job = await pool.query(
    'SELECT status,total,imported,duplicates,failed,imported+duplicates+failed AS processed FROM wa_contact_import_jobs WHERE id=$1',
    [jobId]
  );
  const counts = job.rows[0];
  assert.equal(counts.status, 'completed');
  assert.equal(Number(counts.total), 10000);
  assert.equal(Number(counts.imported), 9533);
  assert.equal(Number(counts.duplicates), 400);
  assert.equal(Number(counts.failed), 67);
  assert.equal(Number(counts.processed), 10000);
  console.log('FINAL COUNTS:', JSON.stringify({ Imported: Number(counts.imported), Duplicate: Number(counts.duplicates), Failed: Number(counts.failed), Total: Number(counts.processed) }));

  const normalized = await pool.query(
    'SELECT phone FROM wa_contacts WHERE client_id=$1 AND phone=ANY($2::text[]) ORDER BY phone',
    [clientId, ['923001234567', '923001234568']]
  );
  assert.deepEqual(normalized.rows.map(row => row.phone), ['923001234567', '923001234568']);
  console.log('PHONE NORMALIZATION DB PROOF: 03001234567 -> ' + normalized.rows.find(x => x.phone === '923001234567').phone);
  console.log('PHONE NORMALIZATION DB PROOF: 923001234568 -> ' + normalized.rows.find(x => x.phone === '923001234568').phone);

  const expectedBatchLogs = Array.from({ length: 10 }, (_, i) => 'Batch ' + (i + 1) + '/10 done');
  for (const line of expectedBatchLogs) assert.ok(batchLogs.includes(line), 'missing worker log: ' + line);
  console.log('BATCH LOG PROOF:', expectedBatchLogs.join(' | '));

  const persisted = await pool.query('SELECT status,imported,duplicates,failed FROM wa_contact_import_jobs WHERE id=$1', [jobId]);
  assert.equal(persisted.rows[0].status, 'completed');
  assert.equal(Number(persisted.rows[0].imported), 9533);
  console.log('RESUME PROOF: persisted job completed from batch 4 onward; final counts match and prior 3,000 rows were not reinserted');

  // Exercise the real authenticated Contacts API after the worker has completed.
  const pageResponse = await request('/api/client/contacts?page=1', { token });
  assert.equal(pageResponse.status, 200);
  const page = await pageResponse.json();
  assert.equal(page.limit, 50);
  assert.equal(page.contacts.length, 50);
  assert.equal(page.total, 9933, '400 pre-existing + 9,533 imported contacts');
  console.log('PAGINATION PROOF: API returned ' + page.contacts.length + ' rows with limit=' + page.limit + ', total=' + page.total);

  for (const [term, expected] of [
    ['SearchNameNeedle', 'SearchNameNeedle'],
    ['923001234567', '923001234567'],
    ['SearchEmailNeedle', 'SearchEmailNeedle@example.test']
  ]) {
    const response = await request('/api/client/contacts?search=' + encodeURIComponent(term), { token });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.ok(result.total >= 1, 'server-side search returned no rows for ' + term);
    assert.ok(result.contacts.some(contact => String(contact.name).includes(expected) || String(contact.phone).includes(expected) || String(contact.email).includes(expected)),
      'search result did not match ' + term);
    console.log('SERVER-SIDE ILIKE SEARCH PASS:', term, '->', result.total, 'match(es)');
  }

  console.log('TEST 1 PASS: final counts 9533 / 400 / 67; empty email remains optional');
  console.log('TEST 2 PASS: normalized phone values verified directly in PostgreSQL');
  console.log('TEST 3 PASS: all ten 1,000-row batch logs present');
  console.log('TEST 4 PASS: persisted job resumed after browser polling stopped at batch 3');
  console.log('TEST 5 PASS: 50-row Contacts API pagination and Name/Phone/Email server-side search');
});
