import express from 'express';
import { registerAdminDashboard } from '../../src/admin-dashboard.js';
import { registerClientDashboard } from '../../src/client-dashboard.js';

const pool = {
  async query(sql) {
    const query = String(sql).trim().toLowerCase();
    if (query.startsWith("select to_regclass(")) return { rows: [{ table_name: null }], rowCount: 1 };
    if (query.startsWith("select config_value from app_settings")) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  }
};

const app = express();
app.use(express.json({ limit: '16mb' }));
app.get('/health', (_req, res) => res.json({ ok: true }));
const admin = (_req, _res, next) => next();
const decryptSecret = () => 'test-only-secret';
const encryptSecret = value => 'test-encrypted:' + Buffer.from(String(value)).toString('base64');

await registerAdminDashboard(app, {
  pool,
  admin,
  decryptSecret,
  fetchImpl: async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
});
await registerClientDashboard(app, {
  pool,
  admin,
  decryptSecret,
  encryptSecret,
  startContactImportWorker: false
});

const port = Number(process.env.PORT || 4173);
app.listen(port, '127.0.0.1', () => process.stdout.write('Webhook E2E fixture listening on ' + port + '\n'));
