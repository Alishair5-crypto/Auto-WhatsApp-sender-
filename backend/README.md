# Auto WhatsApp Sender — Railway backend

Node 20+ / Express service for the existing Railway deployment. The backend serves the mobile-friendly admin dashboard and proxies all privileged Evolution API operations. Do not expose admin keys or Evolution API credentials in browser code.

## Required Railway variables

- `DATABASE_URL` — PostgreSQL connection string for the existing database.
- `ADMIN_KEY` — existing long random admin secret. Do not rotate as part of routine deployments.
- `SETTINGS_ENCRYPTION_KEY` — 32-byte key encoded as 64 hexadecimal characters. Required to encrypt/decrypt the Evolution API key saved in Settings.
- `PORT` — supplied by Railway.

Optional:
- `EVOLUTION_URL` and `EVOLUTION_API_KEY` — server-side fallback credentials. The preferred configuration is the encrypted credential saved at `/settings`.
- `PUBLIC_BASE_URL` or `RAILWAY_PUBLIC_DOMAIN` — public backend host used to register Evolution webhooks.
- `DAILY_LIMIT` — campaign send cap (defaults to 500).
- `PGSSLMODE=disable` — only for database environments that explicitly require disabling TLS.
- `ALLOWED_ORIGINS` — comma-separated browser origins for the separate license-client API.

## Existing dashboard

- `/` — admin dashboard and metrics
- `/instances` — Evolution instance creation, QR connection, reconnect and delete
- `/contacts` — CSV/XLSX preview, import, search, delete and opt-out
- `/campaigns` — text/image campaigns, group or individual opted-in contacts, scheduling and reports
- `/settings` — encrypted Evolution API URL/key configuration

All `/api/admin/*` routes require an active server-side administrator session. Authenticate once with `POST /api/admin/login` using the existing backend admin key; the server issues a Secure, HttpOnly, SameSite=Strict session cookie. The key is not stored in browser storage or sent with subsequent API requests. The Evolution webhook uses a generated per-installation token and does not expose the Evolution API key.

## Database

The backend creates/updates its operational tables at startup: `licenses`, `wa_sender_events`, `app_settings`, `wa_contacts`, `wa_campaigns`, and `wa_campaign_messages`. Existing records are retained; schema changes use additive `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` statements.

## Spreadsheet parser security

Spreadsheet imports use the patched SheetJS 0.20.3 distribution from the official SheetJS CDN; the stale npm registry release `xlsx@0.18.5` is affected by high-severity advisories.

## Contact and campaign safeguards

- Imported contacts default to not opted in. Set `Opted_In` to true only when documented consent exists.
- Incoming STOP, UNSUBSCRIBE, CANCEL, END or QUIT messages automatically opt a matching contact out when the Evolution `MESSAGES_UPSERT` webhook is configured.
- Campaign workers recheck consent immediately before sending.
- Campaigns require a connected Evolution instance and a non-empty opted-in audience.
- Public advertising media URLs must use HTTPS.
- Campaign sends are restricted to 9 AM–6 PM Pakistan time and the configured daily cap.
- Respect WhatsApp policies, local law, consent, and all opt-out requests.

## Deployment

Railway deploys the existing backend service from this folder using `npm start`. The `/health` endpoint verifies PostgreSQL connectivity. Do not create a replacement service or database for routine feature work.

## Known production verification limits

A successful Railway deployment and database health check do not prove a real WhatsApp device has scanned its QR code, or that WhatsApp has accepted and delivered a message. Those require a live, opted-in test contact and Evolution webhook verification.


## Client phone uniqueness migration

`migrations/20261212_client_phone_uniqueness.sql` is a manual, backup-gated migration. Do not run it at application startup. Take and verify a production backup first, then obtain explicit approval before executing the SQL.
