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
- Admin authentication uses a server-side PostgreSQL session with a hashed random token in an HttpOnly, Secure, SameSite=Strict cookie; the ADMIN_KEY is accepted only at login and is not persisted in browser storage.
- The contact uniqueness migration is a separate manual SQL file and must not run automatically at startup; execute only after a verified production backup.

## Dashboard UX
- Shared navy/white accessible SaaS design direction, blue primary actions, responsive app navigation.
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
- `npm test`: 16 passing tests, including runtime client login/lockout, expiry/logout, tenant contact isolation, QR connect/status/reconnect, template isolation, campaign audience isolation and message send worker.
- `npm audit --audit-level=high`: clean on GitHub Actions after the SheetJS update.
- Responsive CSS covers mobile (up to 767px), tablet (768–1023px), and desktop (1024px+). Visual browser screenshots at 390/768/1024/1440 have not yet been captured.

## Deployment and remaining verification
- Changes are on branch `fix/tenant-auth-dashboard-qa` and draft PR #1.
- No Railway deployment, production database operation, credential rotation or Evolution API configuration change has been performed.
- The manual phone uniqueness migration is not run automatically. It must be executed only after a verified production backup and explicit approval.
- Live Railway database migration, real WhatsApp QR scan, actual message delivery and viewport screenshot checks remain deployment/manual verification items.
