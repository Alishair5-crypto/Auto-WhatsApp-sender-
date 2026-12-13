# Slim Smart Auto WhatsApp Sender — Project Context

## Project
- Name: Slim Smart Auto WhatsApp Sender
- Repository: https://github.com/Alishair5-crypto/Auto-WhatsApp-sender-
- Production: https://auto-whatsapp-backend-production.up.railway.app
- Business model: shared Evolution API server; tenant-scoped client accounts, instances, contacts and campaigns.
- Stack: Node.js 20+, Express 5, PostgreSQL, Railway, Evolution API, Redis.
- Backend source: `backend/`; Railway production backend deploys from `main`.

## Architecture and security
- Preserve the existing Express/PostgreSQL stack and `client_id` tenant ownership; do not add a parallel tenant identifier.
- Evolution API credentials remain server-side and encrypted at rest.
- Client contacts use partial unique index `wa_contacts_client_phone_uq` on `(client_id, phone)` for non-NULL client IDs.
- Global administrator contacts use partial unique index `wa_contacts_admin_phone_uq` on `phone` for NULL client IDs.
- Both indexes are ensured idempotently during server startup after dashboard schema initialization using `CREATE UNIQUE INDEX IF NOT EXISTS`.
- Successful startup logs exactly: `Migration checked: both indexes OK`.
- Client routes, campaigns, templates, instances, reports and webhook updates are scoped to the owning `client_id`.
- Admin campaign processing is restricted to records where `client_id IS NULL`.
- Client login locks after five failed attempts for 15 minutes; sessions expire after 12 hours and store token hashes only.
- Admin authentication uses a server-side session with a hashed random token in a Secure, HttpOnly, SameSite=Strict cookie.
- Duplicate client contact inserts return HTTP 409: `This phone already exists for this client`.

## Dashboard UX
- Shared light navy/white SaaS visual system; fixed desktop sidebar and mobile bottom navigation.
- QR state indicators, refresh polling, reconnect action, field-level validation and loading states.
- Tenant-scoped templates, searchable/paginated tables and mobile labelled-card layouts.
- Developer credit is required in public pages, dashboard/help and admin/settings:
  `Developed by Muhammad Shahzad | WhatsApp 03046093592 | wa.me/923046093592`.

## Spreadsheet parser
- Use patched SheetJS 0.20.3 from the official CDN; do not restore npm registry `xlsx@0.18.5`.

## Verification
- `npm run build`: syntax checks for server and dashboard modules.
- `npm test`: regression suite passed in GitHub Actions.
- `npm audit --audit-level=high`: passed with no high-severity advisories in GitHub Actions.
- Production health endpoint returns HTTP 200: `{"ok":true,"service":"auto-whatsapp-sender-api","database":"connected"}`.
- Responsive Playwright checks completed at 390, 768, 1024 and 1440px: HTTP 200, no page errors, and no horizontal document overflow at all four widths.
- Screenshots captured in QA desktop workspace: `~/pw/screenshots/dashboard-390.jpg`, `dashboard-768.jpg`, `dashboard-1024.jpg`, `dashboard-1440.jpg`.

## Release state — 2026-12-13
- PR #1: https://github.com/Alishair5-crypto/Auto-WhatsApp-sender-/pull/1 — merged into `main`.
- Merge commit: `66bd586d018c0c83861825b5f90f1eda46c3cee3`.
- Feature commit: `0824a52ca47ef26f933393aff25d8fecaf938ffc`.
- GitHub Actions Backend QA run #176 (`49054427997`): SUCCESS. npm install, build, tests and npm audit all passed.
- Railway production deployment: `894f90c8-03fe-4587-af17-5a3191e611db` — SUCCESS, branch `main`, merge commit above.
- Deployment logs explicitly confirm `Migration checked: both indexes OK`, followed by `API listening on 3000` and Railway healthcheck success.
- Post-deploy PostgreSQL index inspection confirms both `wa_contacts_admin_phone_uq` and `wa_contacts_client_phone_uq` exist, are unique and valid, with the correct partial predicates.
- Live test client creation and outbound WhatsApp delivery to 03046093592 are NOT DONE. Admin credentials and an authorized Evolution instance/session were not available to the QA session; no test message was sent.
- Developer credit, Help button and Admin About support placement still require explicit browser verification before claiming full project completion.
