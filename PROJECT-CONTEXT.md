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
- `npm audit --audit-level=high`: CI gate; latest QA runs #198–#201 passed all steps.
- Responsive CSS supports mobile (up to 767px), tablet (768–1023px), and desktop (1024px+).
- The prior release had Playwright checks at 390, 768, 1024 and 1440px. The new UI changes in PR #2 still require fresh browser/incognito verification at those widths.

## Current release state — 2026-12-13
- Production backend: https://auto-whatsapp-backend-production.up.railway.app
- Production Railway project: `Auto WhatsApp Sender`; environment: `production`.
- Production backend service deploys from `main`. Latest observed successful deployment: `2a5dbf0b-f745-4632-b195-736febac1362` (2026-12-13 05:19 UTC); it has NOT received the UI/image changes from PR #2.
- Main branch head at this update: `6123307ba9f7259ec30d206956410568d84bb083`.
- PR #1 was merged as `66bd586d018c0c83861825b5f90f1eda46c3cee3`. Its release record confirms both tenant-specific partial contact indexes, production health HTTP 200 and database connectivity. The previous migration gate is resolved.
- New work is on `fix/tenant-auth-dashboard-qa`, head `4df68f28d1b8d2672560dd6ead5249c121063a34`.
- PR #2: https://github.com/Alishair5-crypto/Auto-WhatsApp-sender-/pull/2 — draft, open, not merged.
- PR #2 changes: mobile four-tab navigation plus More menu; additional safe top/bottom spacing; mobile labelled table cards; one floating Help action on client/admin dashboards; image upload and preview for client templates/campaigns; tenant-owned image campaign delivery through the shared Evolution API; admin Text Only / Image + Caption campaign controls; admin template image-status visibility.
- Client template media uses additive `wa_client_templates.media_url`; campaign media uses additive `wa_campaigns.media_url`. Existing `client_id` tenant isolation is preserved.
- GitHub Actions Backend QA runs #198 (`49099689066`), #199 (`49099748514`), #200 (`49099837508`) and #201 (`49099841143`) completed successfully. Each run passed `npm run build`, `npm test` and `npm audit --audit-level=high`.
- Railway manual service backup was attempted before deployment. Railway returned that manual backups are Pro-only on this workspace and explicitly confirmed that nothing was backed up or changed.
- Do NOT merge/deploy PR #2 until a verified database backup is available and fresh browser/incognito checks are completed at 390, 768, 1024 and 1440px. No new Railway deployment or real WhatsApp send/QR test has been completed for PR #2.
- Developer credit is present in the existing dashboard footers and help content; click-through behavior must be included in the final browser QA.
- Estimated project progress: 88%. Code and CI for PR #2 are complete; production rollout and browser verification remain.

## Next actions
1. Obtain a verified PostgreSQL backup through an available backup channel or a Railway Pro workspace.
2. Run authenticated browser/incognito checks on all dashboard routes at 390, 768, 1024 and 1440px; inspect dropdowns, table cards, pagination, help popup and image upload previews.
3. Merge PR #2 only after backup and visual QA pass.
4. Verify the Railway production deployment, fresh runtime logs and `/health`.
5. Perform a consented live WhatsApp test only after the release is deployed and the sender is confirmed connected.
