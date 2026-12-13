# Slim Smart Auto WhatsApp Sender — Project Context

## Existing architecture (preserved)
- Node.js 20+, Express 5, PostgreSQL.
- Existing Railway backend service and existing PostgreSQL database.
- Evolution API remains server-side only; the API URL/key are read from server settings and decrypted server-side.
- Separate administrator and client dashboards.
- Client tenant ownership is represented by the existing `client_id` columns. Do not introduce a parallel `tenant_id` field.

## Security and data ownership
- Client contacts: unique index on `(client_id, phone)` where `client_id IS NOT NULL`.
- Global administrator contacts: separate unique index on `phone` where `client_id IS NULL`.
- Client routes, campaign workers, templates, instance access and reports are scoped by `client_id`.
- Global admin campaign processing is restricted to records where `client_id IS NULL`.
- Evolution webhook opt-out and delivery updates resolve the instance owner and apply the matching client scope.
- Client login: persistent failed-attempt counter; five failures lock the username/client-code pair for 15 minutes.
- Client sessions: 12-hour expiry; only token hashes are stored; logout deletes the token hash.
- Admin authentication uses a server-side PostgreSQL session with a hashed random token in an HttpOnly, Secure, SameSite=Strict cookie; the ADMIN_KEY is accepted only at login and is not persisted in browser storage or sent in custom headers.
- Duplicate client contact inserts return HTTP 409 with `This phone already exists for this client`; cross-client phone reuse is supported by the manual partial-index migration.
- The contact uniqueness migration is a separate manual SQL file and must not run automatically at startup; execute only after a verified production backup.

## Dashboard UX
- Shared navy/white accessible SaaS design direction, blue primary actions, responsive app navigation; admin and client use the same light theme and fixed desktop sidebar / mobile bottom navigation.
- QR status uses green Connected, red Disconnected and amber Connecting states, with Refresh, 30-second timer and Reconnect actions.
- Form validation renders field-level errors for required/invalid fields; key server validation failures are mapped to the relevant fields. Save/Send/Connect/Refresh actions show disabled spinner states.
- Admin and client navigation includes Dashboard/Instances/Contacts/Campaigns/Templates/Webhooks/Help as applicable.
- Client dashboard overview includes connection/contacts/campaign metrics and quick actions.
- Client templates are stored per client and can be selected in campaign composition.
- Dashboard tables receive search, pagination and mobile labelled-card behavior.
- QR UI includes loading feedback, refresh timer, status polling and reconnect action.
- Mobile table rows are converted to labelled cards by a MutationObserver and responsive CSS.
- Developer credit is present on dashboard, client administration, settings and help views:
  `Developed by Muhammad Shahzad | WhatsApp 03046093592 | wa.me/923046093592`.

## Spreadsheet parser
- The npm registry's `xlsx@0.18.5` release triggered two high-severity advisories.
- The project now uses the patched SheetJS 0.20.3 package tarball from the official SheetJS CDN; import call sites retain the same `XLSX.read` API.

## Verification
- `npm run build`: Node syntax checks for server and dashboard modules.
- `npm test`: 21 passing tests, including runtime client login/lockout, expiry/logout, cross-tenant same-phone reuse and same-tenant HTTP 409 duplicate rejection, tenant contact isolation, QR connect/status/reconnect, template isolation, campaign audience isolation and message send worker.
- `npm audit --audit-level=high`: clean on GitHub Actions after the SheetJS update.
- Responsive CSS covers mobile (up to 767px), tablet (768–1023px), and desktop (1024px+). Visual browser screenshots at 390/768/1024/1440 have not yet been captured.

## Deployment and remaining verification
- Changes are on branch `fix/tenant-auth-dashboard-qa` and draft PR #1. Latest verified application-code head at this update: `8ca5d76bc2e5328befeae71a5e1534e50d5e92b5`. Latest project-context-only commit: `3412c3fe56b700d42ce2298470d8e95ffbbe0493`.
- No Railway deployment, production database operation, credential rotation or Evolution API configuration change has been performed.
- GitHub Actions run #168 (`49052707969`) passed on head `8ca5d76bc2e5328befeae71a5e1534e50d5e92b5`: `npm run build`, 21/21 `npm test`, and `npm audit --audit-level=high` with 0 vulnerabilities. Audit log: `found 0 vulnerabilities`.
- Railway manual backup was requested with label `before-client-phone-uniqueness` but Railway rejected it because manual volume backups require a Pro workspace; no backup was created. The PostgreSQL backup inventory was rechecked on 2026-12-13 and contains zero backups. The `pg_dump` option has not been run because a safe DATABASE_URL execution environment is not available in this session. Railway production backend still deploys `main` commit `2ed4a84e80f6f0288256f14bbd0e3cd46f037b0f`; Postgres, Redis, Evolution API and backend are all online with no reported service issues. Do not run the production migration until the user completes and verifies a local logical dump or enables a Railway backup.
- The manual phone uniqueness migration is not run automatically. It must be executed only after a verified production backup and explicit approval.
- Live Railway database migration, real WhatsApp QR scan, actual message delivery and viewport screenshot checks remain deployment/manual verification items.


## Phase 1 implementation review (2026-12-13)
- Admin browser script and embedded Client Administration admin script no longer use `sessionStorage`, `localStorage`, or `X-Admin-Key`; admin key is submitted once to `/api/admin/login` and subsequent calls use same-origin cookie credentials.
- Admin session uses a random token, stores only its hash in `wa_admin_sessions`, expires after 12 hours, and is issued as Secure, HttpOnly, SameSite=Strict cookie. Logout deletes the hashed session.
- Client duplicate phone endpoint returns HTTP 409 with the requested message; integration test verifies no duplicate row is added.
- CI #159 verifies 21 passing tests, build success and zero npm audit vulnerabilities. Browser screenshot verification and complete manual visual QA remain outstanding.
- PR remains DRAFT and unmerged. No Railway deployment, database backup, migration, live QR scan or real WhatsApp send was performed.

- Follow-up QA found and fixed an invalid nested `<style>` opening in the Admin dashboard template; a regression assertion now checks that admin style markup is balanced. The CI check also confirms client and client-admin style blocks are balanced.

- Latest PR branch commit `3412c3fe56b700d42ce2298470d8e95ffbbe0493` updates only this context file; the immediately preceding application-code commit `8ca5d76bc2e5328befeae71a5e1534e50d5e92b5` passed CI run #168.
