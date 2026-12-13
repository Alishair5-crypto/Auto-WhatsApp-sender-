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
- Client contacts must use a partial unique index on `(client_id, phone)` for non-NULL client IDs.
- Global administrator contacts must use a separate partial unique index on `phone` for NULL client IDs.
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
- `npm test`: branch CI has previously passed the regression suite.
- `npm audit --audit-level=high`: branch CI has previously passed with zero high-severity advisories.
- Responsive CSS supports mobile (up to 767px), tablet (768–1023px), and desktop (1024px+).
- Visual browser screenshots at 390/768/1024/1440 are not yet captured.

## Current release state — 2026-12-13
- PR #1: https://github.com/Alishair5-crypto/Auto-WhatsApp-sender-/pull/1
- Branch: `fix/tenant-auth-dashboard-qa`; PR was changed from Draft to Ready for review.
- At the time of this update, PR #1 is open and unmerged. Latest observed head before this context update: `af08417192a27500c9085377845fbda5a6fe45a4`.
- GitHub Actions push run #172 (`49052787713`) completed successfully on that observed head.
- Railway project: `Auto WhatsApp Sender`; production environment is online. Backend currently deploys `main`, with successful deployment `571ae3f5-cd1d-4e28-9482-946fa17c750f` from 2026-12-11.
- Production database index inspection shows `wa_contacts_client_phone_uq` exists and is valid with predicate `client_id IS NOT NULL`. The required `wa_contacts_admin_phone_uq` partial index is not present in the inspected index list.
- The complete SQL migration transaction has NOT been verified as executed. The available Railway database index management operation cannot express partial-index predicates or execute arbitrary SQL. Do not substitute a global unique index on `phone`, because that would prevent the same phone being used by different tenants.
- Do not merge/deploy this release until the missing administrator partial index and complete migration state are verified.
- No new production deploy, live WhatsApp send, QR scan or visual browser screenshot run has been completed in this task.
- Next actions: execute the exact SQL migration using an authorized PostgreSQL SQL execution channel; verify both partial indexes; rerun CI against the final PR head; merge PR #1; deploy Railway; inspect fresh deployment logs and health; perform a consented live test to 03046093592; capture browser screenshots at 390, 768, 1024 and 1440 pixels.
