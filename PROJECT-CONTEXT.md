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
- `npm test`: automated regression suite.
- `npm audit --audit-level=high`: CI gate; final source-code QA run #206 passed all checks.
- Responsive CSS supports mobile (up to 767px), tablet (768–1023px), and desktop (1024px+).
- Prior release Playwright checks covered 390, 768, 1024 and 1440px. Fresh visual/incognito checks for PR #2 remain pending.

## Current release state — 2026-12-13
- Production backend: https://auto-whatsapp-backend-production.up.railway.app
- Railway project: `Auto WhatsApp Sender`; environment: `production`.
- Production backend deploys from `main`. Latest observed successful deployment: `2a5dbf0b-f745-4632-b195-736febac1362` (2026-12-13 05:19 UTC). PR #2 UI/image changes are NOT deployed.
- Main branch head: `6123307ba9f7259ec30d206956410568d84bb083`.
- PR #1 merged as `66bd586d018c0c83861825b5f90f1eda46c3cee3`; release record confirms both tenant partial indexes, production health HTTP 200 and DB connectivity. The earlier migration gate is resolved.
- New work branch: `fix/tenant-auth-dashboard-qa`, current head `25fbef9c376a5da167536987d345a6b888e7f8b2`.
- PR #2: https://github.com/Alishair5-crypto/Auto-WhatsApp-sender-/pull/2 — draft, open, not merged.
- PR #2 includes: four primary mobile tabs plus More menu; fixed safe top/bottom content spacing; responsive labelled table cards and pagination; one floating Help action on admin, client and client-administrator dashboards; tenant-scoped client template/campaign image uploads; preview, original/compressed dimensions and file-size display; image+caption sending through shared Evolution API; admin Text Only / Image + Caption controls; admin template image-status visibility; clickable developer WhatsApp links.
- Additive schema: `wa_client_templates.media_url` and `wa_campaigns.media_url`. Existing `client_id` tenant isolation and server-side Evolution credentials are preserved.
- CI runs #198–#204 passed except run #205, which caught the exact developer-credit source-string contract after making the Settings footer link clickable. The exact source contract was retained; final source QA run #206 (`49100260997`) passed `npm install --ignore-scripts`, `npm run build`, `npm test`, and `npm audit --audit-level=high`.
- Railway manual service backup was attempted but the workspace plan rejected it as Pro-only and explicitly confirmed nothing was backed up or changed.
- No PR #2 production deploy or new authenticated browser/incognito test has been completed. Browser checks at 390, 768, 1024 and 1440px remain required.
- Developer credit remains visible on the public/dashboard/support surfaces; WhatsApp support links are now clickable in footers and Help popups.
- Estimated project progress: 89%. Implementation and CI are complete; backup, visual verification and production rollout remain.

## Next actions
1. Obtain a verified PostgreSQL backup through an authorized backup channel or a Railway Pro workspace.
2. Run authenticated mobile/desktop browser checks on every dashboard route at 390, 768, 1024 and 1440px; verify dropdown visibility, table cards, pagination, Help popup, footer links and image previews.
3. Merge PR #2 only after backup and visual QA pass.
4. Verify the new Railway production deployment, runtime logs and `/health`.
5. Perform a consented live WhatsApp send only after the new release is deployed and the sender is confirmed connected.
