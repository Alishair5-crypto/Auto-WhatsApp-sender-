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
- All three dashboard surfaces use a light SaaS system: white canvas, navy text `#0F172A`, primary blue `#2563EB`, 8px controls/cards, restrained borders and soft shadows.
- Admin Dashboard and Client Dashboard use fixed desktop sidebars with mobile bottom navigation; Client Administrator has a dedicated responsive sidebar/navigation.
- Forms use top labels, field-level red errors and button loading states; tables provide search, discrete-value/status filters, pagination and mobile labelled-card layouts.
- Floating WhatsApp Help control is present on all three dashboard surfaces.
- Footer credit is clickable on all three dashboard surfaces: `Developed by Muhammad Shahzad | Need Help? WhatsApp: 03046093592` → `https://wa.me/923046093592`.
- `taste-skill` and `hallmark` package files were not available in the installed skill catalogue or current Project/Library files; the explicit visual rules in the task brief were implemented directly.

## Spreadsheet parser
- Use patched SheetJS 0.20.3 from the official CDN; do not restore npm registry `xlsx@0.18.5`.

## Verification
- `npm run build`: syntax checks for server and dashboard modules.
- `npm test`: regression suite passed in GitHub Actions.
- `npm audit --audit-level=high`: passed with no high-severity advisories in GitHub Actions.
- Production health endpoint returns HTTP 200: `{"ok":true,"service":"auto-whatsapp-sender-api","database":"connected"}`.
- Responsive Playwright checks completed for Admin, Client and Client Administrator at 390, 768, 1024 and 1440px: HTTP 200, no page errors and no horizontal document overflow across all 12 route/viewport combinations. Screenshots show the logged-out/auth-gated entry screens; authenticated dashboard data views and tenant workflows still need a user-authorized session.
- Browser checks confirmed the Help control and developer footer on all three surfaces, plus the requested primary blue `rgb(37, 99, 235)`.
- Latest screenshots are saved in the QA desktop workspace under `~/qa/shots/` as `<dashboard>-<viewport>.png`.

## Release state — 2026-12-13
- PR #1: https://github.com/Alishair5-crypto/Auto-WhatsApp-sender-/pull/1 — merged into `main`.
- Merge commit: `66bd586d018c0c83861825b5f90f1eda46c3cee3`.
- Feature commit: `0824a52ca47ef26f933393aff25d8fecaf938ffc`.
- GitHub Actions Backend QA run #176 (`49054427997`): SUCCESS. npm install, build, tests and npm audit all passed.
- Railway production deployment: `894f90c8-03fe-4587-af17-5a3191e611db` — SUCCESS, branch `main`, merge commit above.
- Deployment logs explicitly confirm `Migration checked: both indexes OK`, followed by `API listening on 3000` and Railway healthcheck success.
- Post-deploy PostgreSQL index inspection confirms both `wa_contacts_admin_phone_uq` and `wa_contacts_client_phone_uq` exist, are unique and valid, with the correct partial predicates.
- Live test client creation and outbound WhatsApp delivery to 03046093592 are NOT DONE. Admin credentials and an authorized Evolution instance/session were not available to the QA session; no test message was sent.
- Developer credit and floating Help links are browser-verified on Admin, Client and Client Administrator dashboards. Admin sidebar/footer exposes the developer support contact.

## Dashboard redesign release — 2026-12-13
- Admin Dashboard, Client Dashboard and Client Administrator visual refresh committed directly to `main`; design tokens use white, `#0F172A` and `#2563EB`.
- Added consistent responsive navigation, footer WhatsApp links, floating Help controls, table search/filter/pagination and mobile card treatment.
- Fixed a pre-existing stray brace in the served Client Administrator browser script that caused `Unexpected token '}'`; the post-deploy browser check reports no page errors.
- QA coverage: 3 dashboard routes × 4 viewport widths (390/768/1024/1440) = 12 successful HTTP 200 checks, zero page errors, zero horizontal overflow.
- The final UI screenshots are in the QA desktop workspace at `~/qa/shots/`.
- Live WhatsApp test remains explicitly PAUSED per owner instruction; no outbound message has been sent.
- Project progress estimate: 90%; authenticated dashboard visual QA, live delivery test and authenticated end-to-end tenant workflow remain pending.

## Admin unlock hotfix — 2026-12-13
- User reported the Railway admin unlock request hangs indefinitely.
- Inspection of production `main` confirmed frontend `POST /api/admin/login` sends `{adminKey}` and backend issues `wa_admin_session` HttpOnly cookie; the methods were aligned, not an old localStorage/header flow.
- Root defects found: backend login handler had no exception handling around session insert; ADMIN_KEY and supplied key were compared without trimming; frontend fetch had no timeout and could leave the user waiting on a stalled request.
- Hotfix branch: `hotfix/admin-login-unlock-20261213`.
- `backend/src/server.js`: trims both configured and supplied key, returns explicit 503 if ADMIN_KEY missing, 400 for empty input, 401 `Wrong Admin Key`, catches session/database errors and returns 500 `Server Error`; preserves hashed random session token and Secure/HttpOnly/SameSite=Strict cookie.
- `backend/src/admin-dashboard.js`: 15-second request timeout, clear network/server error states, trims the entered key, and always re-enables the unlock button.
- Latest hotfix commit: `01a022440aa6f52f953f0dc88857863dc30ea8b3` (frontend commit; backend commit is its parent).
- Production Railway service: `Auto WhatsApp Backend`, service ID `ddccbbef-d983-4c90-ad80-b788d220438a`, production environment `756ee9de-a29d-4954-9e19-a0716c5f5eaa`, normally tracks `main`.
- Hotfix has not yet been built, tested, deployed or verified live. Do not claim success until CI/build/audit and a Railway deployment are verified.
- PR #1 remains unmerged; do not merge it as part of this hotfix. A one-off Railway deploy by commit SHA can test the hotfix without changing the service's tracked branch.
- Deployment verification update: Railway deployment `831da2ca-8c6c-4cc8-af20-c36d857037a9` completed with status `SUCCESS` on 2026-12-13. Build logs confirm `npm run build` passed (`node --check` for server, admin dashboard and client dashboard); Railway `/health` healthcheck succeeded and runtime log reports `API listening on 3000`.
- Live service domain verified: `https://auto-whatsapp-backend-production.up.railway.app` (port 3000). Deployment was triggered as a one-off commit-SHA deploy; Railway service continues to track `main`, and the hotfix is not merged. A later push to `main` could supersede this one-off deployment unless the hotfix is integrated.
- `npm test`, `npm audit --audit-level=high`, browser responsive tests and a real Admin Key login/cookie round-trip have NOT been executed in this task. User was not asked to reveal the key. Ask the user to test the correct key in Incognito and report the exact visible result if it still fails.
