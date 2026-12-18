# Runbook — Claritiy Voice

Status: complete as of Phase 14 (2026-11-18). Deploy, rollback, migrations, CI and incident steps are at the end.

## Hosting
- Backend: Render (`render.yaml`, Singapore, health check `/live`).
- Frontend: Vercel (`Frontend/vercel.json`, SPA rewrite).
- Keep-alive (2026-12-18, `server/src/services/KeepAliveService.ts`): every 5 minutes the server calls its own public `/live` (from Render's `RENDER_EXTERNAL_URL`, or `KEEP_ALIVE_URL` if set), so a free Render service never reaches the 15 idle minutes after which Render puts it to sleep (an asleep server misses incoming calls; waking takes about a minute). No setup needed. Turn off with `KEEP_ALIVE=off` once on a paid plan (harmless to leave on). Startup log: "KeepAlive: pinging every few minutes…". It cannot wake a server that is already asleep: also add a free external monitor (for example UptimeRobot, 5-minute HTTP check on `https://<backend>/live`) for outage emails.

## Commands
- `npm run typecheck` · `npm run build` · `npm run test:security` (root; see CLAUDE.md §2 for the full list).

## Test database (mandatory for every test and DB script)
`DATABASE_URL` in `server/.env` is the PRODUCTION database. Never connect to it from a dev machine: no tests, no Prisma migrate/db push, no seeds, no ad-hoc queries.

Every test script and DB-touching script loads `server/scripts/lib/testDbGuard.cjs` first (added on branch `chore/test-db-guard`). It exits unless `TEST_DATABASE_URL` is set, refuses the database configured in `.env`, refuses non-local hosts unless `TEST_DATABASE_ALLOW_REMOTE=1`, then forces `DATABASE_URL` and `DIRECT_URL` to the test URL. There is no bypass switch. The same guard blanks live payment, email, carrier, AI and Supabase-admin keys so guarded scripts cannot reach real services; set `TEST_<NAME>` (for example `TEST_RAZORPAY_KEY_ID` with an `rzp_test_` key) to use a sandbox credential on purpose. Live Razorpay keys and `NODE_ENV=production` are refused.

Local throwaway database used so far (PGlite: in-memory Postgres with pgvector; nothing is installed in the repo):
1. In a temp folder outside the repo: `npm i @electric-sql/pglite @electric-sql/pglite-pgvector @electric-sql/pglite-socket`.
2. Start a small script that calls `PGlite.create({ extensions: { vector } })`, runs `CREATE EXTENSION IF NOT EXISTS vector; CREATE SCHEMA auth;` plus a stub `auth.uid()` function, and serves it with `PGLiteSocketServer` on `127.0.0.1:54330`.
3. Set `TEST_DATABASE_URL` to `postgresql://postgres:postgres@127.0.0.1:54330/postgres?sslmode=disable`. `sslmode=disable` is required: the app's pg pool otherwise demands TLS.
4. Create the schema from `server/`: run `npx prisma migrate deploy` (builds the database from the committed baseline, like CI) or `npx prisma db push`, with BOTH `DATABASE_URL` and `DIRECT_URL` set inline to the test URL. The Prisma CLI reads `server/.env` and is NOT covered by the guard, so never run it without those two inline variables.
5. Run `npm run build` in `server/` (the JS suites import `dist/`), then `npm run test:security`.

Since Phase 14 the committed migrations build an empty database (one baseline, `20261118000000_baseline`; the 17 older ones are in `prisma/migrations_archive/`). CI proves it on every run: `migrate deploy` on an empty database, then `migrate diff` against `schema.prisma` must be empty.

## Environment variables (names only — never commit values)
Collected by scanning `process.env.*` in `server/src`, `import.meta.env.*` in `Frontend/src`, `render.yaml` and the `.env.example` files. Which ones are required vs optional is defined in `server/src/config/env.ts`.

### Server
Tests only: `TEST_DATABASE_URL`, `TEST_DATABASE_ALLOW_REMOTE`, `TEST_API_URL`

Core: `NODE_ENV`, `PORT`, `PUBLIC_URL`, `PUBLIC_IP`, `FRONTEND_URL`, `ADMIN_ORIGIN`, `ADMIN_IP_ALLOWLIST`, `LOG_LEVEL`, `DATABASE_URL`, `ENCRYPTION_KEY`, `ENABLE_STRICT_AUTH`, `SEED_TEST_DATA`, `DB_POOL_MAX` (optional, 1–100, default 10: DB connections per server instance; keep instances × DB_POOL_MAX under the database plan limit)

Supabase / auth: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXTAUTH_SECRET`

AI models: `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_API_KEY`, `GEMINI_API_VERSION`, `GEMINI_REALTIME_MODEL`, `GEMINI_BUILDER_MODEL`, `GEMINI_HTTP_BASE`, `GEMINI_WS_BASE`, `REPORT_ANALYSIS_MODEL`, `OPENAI_API_KEY`, `OPENAI_REALTIME_MODEL`
Website chatbot: `WEBSITE_CHAT_GEMINI_API_KEY` (optional; a Gemini key from the Google account that should pay for the website assistant; without it the platform key is used). Usage per account/feature: admin console > AI Usage. Optional `SITE_CHAT_THINKING` = minimal|low|medium|high (default low: faster answers).

Carriers: `VOBIZ_API_URL`, `VOBIZ_AUTH_ID`, `VOBIZ_AUTH_TOKEN`, `VOBIZ_APPLICATION_ID`, `VOBIZ_FROM_NUMBER`, `VOBIZ_WEBHOOK_SECRET`, `PLIVO_API_BASE`, `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN`, `PLIVO_APP_ID`, `TELEPHONY_AUTH_TOKEN`, `OUTBOUND_ALLOWED_COUNTRY_CODES` (optional; comma-separated calling codes besides 91 that single calls may dial, e.g. `971,65`; default: India only — toll-fraud guard)

Payments / invoices: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (required: without it every webhook is refused), `COMPANY_GSTIN` (fallback only: the GSTIN, legal name, address and bank details now live in the admin console, Invoices → Seller details, owner only; without a GSTIN receipts are issued). Invoice emails need `RESEND_API_KEY`. The Razorpay webhook must include the `payment_link.paid` event (proforma payments); a reconcile job also asks Razorpay every 15 minutes

Razorpay dashboard > Webhooks: URL `https://<backend>/api/v2/webhooks/razorpay`, secret = `RAZORPAY_WEBHOOK_SECRET`, events `payment.captured`, `order.paid`, `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled` (proforma invoices and plan links need these three), `refund.processed` and `payment.failed` (full steps under "Razorpay webhook" below). Extra events such as `subscription.*` or other `refund.*` are answered 200 and ignored, so ticking them is harmless. The server answers 500 on temporary failures so Razorpay retries. A 15-minute reconciliation job also activates any captured plan payment that was missed and logs `[ADMIN_ALERT][PAYMENTS]` for paid numbers that were never provisioned.

Email: `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `CONTACT_TO_EMAIL` (where website enquiries and chatbot leads are emailed; default: the owner address)

Google Calendar: `GOOGLE_CALENDAR_ENABLED`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`

Call behaviour / feature flags: `GLOBAL_MAX_CONCURRENT_CALLS`, `FAREWELL_AUTOHANGUP`, `FAREWELL_HANGUP_SILENCE_MS`, `SHUTDOWN_DRAIN_SECONDS`, `PLAYOUT_LEAD_MS`, `PLAYOUT_PACING_V2`, `RESAMPLER_V2`, `INBOUND_FORMAT_V2`, `VOICE_PERSONAS_V1`, `CORE_SKILLS_ENABLED`, `EVENT_LOOP_MONITOR`

SIP / dev tooling: `SIP_ENCRYPTION_KEY` (still a fallback encryption key — do not remove), `NGROK_AUTH_TOKEN`

### Frontend (Vite, public at build time — never put secrets here)
`VITE_API_BASE_URL`, `VITE_API_URL`, `VITE_BACKEND_URL`, `VITE_WS_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_RAZORPAY_KEY_ID`

### Known gaps (not verifiable from the repo; check the Render dashboard)
- `render.yaml` declares only 15 keys; `RAZORPAY_*`, `RESEND_*`, `ENCRYPTION_KEY` and `FRONTEND_URL` are not listed there.
- `server/.env.example` has no `RAZORPAY_*`; `Frontend/.env.example` lists only `VITE_API_BASE_URL`.
- `Admin/.env.example` was not scanned.
- Batch campaigns have no platform calling-hours window since 2026-12-15 (owner decision; `ALLOW_OFFHOURS_BATCH_CALLS` removed). See COMPLIANCE_NOTES "Batch calling".
- Stale names still referenced: `NEXTAUTH_SECRET`, `NEXT_PUBLIC_*` (no Next.js in this project).

## Carriers (accuracy rules, docs checked 2026-11-19)
- **Vobiz:**
  - Every customer sub-account is `customer_use`, so Vobiz verifies that customer's own KYC and blocks their calls until it is done. Older `personal_use` accounts are switched by the boot job `VobizKycModeService` (retried every 30 min; look for `[ADMIN_ALERT][VOBIZ_KYC_MODE]` in the Render log).
  - KYC results reach Claritiy two ways: the webhook `POST /api/v2/kyc/webhook/vobiz` (fast; needs `VOBIZ_WEBHOOK_SECRET` and the URL set in the Vobiz console), and the boot job `VobizKycStatusPoll` (every 5 min, up to 50 pending accounts per run, least recently checked first). Either one marks the account verified, unblocks calls, activates KYC-gated numbers and tells the customer once. Render log: `VobizKycStatusPoll: KYC result picked up from Vobiz`.
  - Numbers are bought on the master account, then moved with `assign-subaccount`.
  - Releasing a number: unrent, or unassign first. A number cannot leave a sub-account for 15 days after its last call; it is kept as `release_pending` and retried hourly.
- **Plivo** (business customers only):
  - The India compliance application is filed per customer sub-account. Callback: `POST {PUBLIC_URL}/api/v2/webhooks/plivo/compliance`; it is only sent when `PUBLIC_URL` is https.
  - Status is also polled every 15 min.
  - A number is bought with `compliance_application_id` and `subaccount`.
- **Plan lifecycle** (`PlanLifecycleService`, hourly):
  - A plan ends at 0 minutes or 30 days, whichever comes first. Unused minutes lapse at the 30-day end.
  - The number is released 5 days after the plan ends.

## Live transfers and WhatsApp (2026-11-22)
- **Live transfer to a person** needs `PUBLIC_URL` on https: the carrier fetches the dial XML from it.
  - The transfer uses the carrier's documented "transfer a call" request: `POST /Account/{auth_id}/Call/{call_uuid}/` with `legs=aleg` and `aleg_url`. For Vobiz this goes through `VOBIZ_API_URL`, the same base as hangup; Vobiz documents it as `https://api.vobiz.ai/api/v1`.
  - The XML is then fetched from signed URLs at `/api/v2/webhooks/transfer/:id/xml`, `/dial-event` and `/dial-result`.
- **Billing after a hand-off:** the carrier's final hangup webhook closes the call and bills the whole call at the carrier's duration.
  - The 1-hour stuck-call reaper is the ceiling.
  - The Dial `timeLimit` is set to whatever is left of the call's maximum duration and the account's minutes.
- **WhatsApp** uses each customer's own Meta app and WhatsApp Business account. Claritiy holds no Meta keys.
  - Optional env: `WHATSAPP_GRAPH_VERSION` (default `v27.0`) and `WHATSAPP_GRAPH_BASE` (tests only).
  - Per-customer webhook: `{PUBLIC_URL}/api/v2/webhooks/whatsapp/{accountId}`, with the verify token shown on the Integrations card. It is fail-closed: `X-Hub-Signature-256` with the customer's app secret.
  - Tokens and app secrets are stored encrypted with `ENCRYPTION_KEY`.
- **Incident:** search the logs for `[CALL_TRANSFER]`, `[ADMIN_ALERT][CALL_TRANSFER]`, `[WHATSAPP]` and `[WHATSAPP_WEBHOOK]`.

## Admin console and Control Panel (2026-11-23)
- **Where it runs:** its own Vercel project (root `Admin/`, built with base `/`) and/or under `https://www.claritiy.com/admin` (copied in by `scripts/build_all.js`, base `/admin/`). The server answers `/api/v2/admin/*` (and CORS) only from the exact origins in `ADMIN_ORIGIN`, comma separated, e.g. `ADMIN_ORIGIN=https://<your-admin-project>.vercel.app,https://admin.claritiy.com` (default `https://admin.claritiy.com`; no wildcards). A refused console shows `[CORS] Request from an origin that is not allowed` with the origin in the Render log. Vercel gives every deployment a new address, so list the project's stable production address and, optionally, one pattern for its deployment addresses (one `*` inside the first part of the host, with the team name after it). Current value: `ADMIN_ORIGIN=https://ai-voice-agent-i23g.vercel.app,https://ai-voice-agent-i23g-*-rohits-projects-50816922.vercel.app`. The console sends `noindex` (meta, X-Robots-Tag, robots.txt) and `Referrer-Policy: no-referrer` so its address is not listed or leaked. For Google sign-in on the console, add `https://<admin address>/overview` to Supabase → Authentication → URL configuration → Redirect URLs (email + password works without it).
- **No-login mode (owner decision 2026-11-24):** set `ADMIN_ACCESS_KEY` on Render and `VITE_ADMIN_ACCESS_KEY` in the admin Vercel project (Settings → Environment Variables, Production) to the same random value of at least 32 characters, then redeploy both (Vite puts the value in at build time). The console then opens without any sign-in and acts as the owner. To change the key: set a new value in both places and redeploy; to go back to sign-in + two-factor: delete both. Never put the key in the main site's Vercel project or in git. See SECURITY_AUDIT A6.
- **First owner:** the platform owner email (ADMIN_EMAIL in `server/src/config/constants.ts`) is added to `staff_users` as owner on its first verified sign-in if it has no row; everyone else must be invited from Staff Governance.
- **Who gets in:** a row in `staff_users` (status active/invited), `ENABLE_STRICT_AUTH=true`, and two-factor (authenticator app) for every role, the owner included. The first sign-in shows a QR code to scan. Optional `ADMIN_IP_ALLOWLIST`.
- **Control Panel (owner):** plan prices/minutes/limits and "on sale", pause outgoing calls, pause sign-ups, staff limits, announcements (the dashboard banner was removed 2026-12-12; a stored banner switch is ignored). Stored in `admin_settings` (`platform.plans`, `platform.switches`, `caps_<role>`); every change is in `admin_audit_logs` with before/after and the reason. Servers re-read every 30 s.
  - "Back to standard" returns a plan to the values in `server/src/config/plans.ts`.
  - A price change applies to new checkouts at once. Payments already started keep the price and minutes stamped on their Razorpay order.
  - The website shows live prices after its first API answer. Search-engine copies (pre-rendered pages, `public/llms.txt`) keep the code values until the code defaults are changed and the site is redeployed: after a lasting price change, ask for `config/plans.ts` and `Frontend/src/app/lib/plans.ts` to be updated (test:marketing-claims keeps them equal).
- **Carrier main account balance (2026-12-12):** Control Panel → top card. The server reads the Vobiz master wallet with its own `VOBIZ_AUTH_ID` / `VOBIZ_AUTH_TOKEN` (`GET /api/v1/Account/{auth_id}/balance/INR`, cached 1 minute; "Check now" re-asks, at most every 15 s). Customers' number claims are paid from this account. Alert level (default ₹500, `admin_settings` key `platform.carrierBalance`, audit action `platform:carrier_balance_alert_level`; 0 = off): a check every 30 minutes opens ONE internal alert (`system_alerts` type `CARRIER_BALANCE_LOW`, never shown to customers), log marker `[ADMIN_ALERT][CARRIER_BALANCE]`, and emails every active owner once (needs `RESEND_API_KEY`). The alert closes by itself when the balance is back above the level. "Balance not available" with a credentials message means the Vobiz keys on Render are wrong or rotated.
- **Open as customer (2026-12-12, owner only):** Admin > Customers > customer > "Open as customer", give a reason, then "Open dashboard" (or copy the link). The link works once within 10 minutes; the customer dashboard opens in a new tab for 60 minutes with a "Support view" pill and Exit. Payments, number purchases, KYC, team access, IP allowlist, calendar linking and API keys are blocked there. Every visit and change is in Audit Logs (actions `support_view:*`). To cut off all open support views at once, disable and re-enable the owner staff row, or wait 60 minutes. The link points at `FRONTEND_URL`.
- **Number carriers (2026-12-12):** Control Panel → "Offer Plivo numbers (business carrier)". Off by default: customers see only Vobiz numbers (shown to them as the standard network), and the server refuses new Plivo search, onboarding, business verification and claims (`BUSINESS_CARRIER_PAUSED`). Numbers customers already have on Plivo keep working (calls, release). Switch it on to offer Plivo again; it applies within 30 seconds on every instance.
- **Emergency stop:** Control Panel → "Pause all outgoing calls". New calls are refused, scheduled calls wait, campaigns pause and resume by themselves when switched off. Calls already in progress continue; incoming calls are not affected. Log marker for paused campaigns: status reason starting `Paused by Claritiy`.
- **KYC page (2026-11-25):** every customer's carrier KYC (waiting / rejected / calls blocked / paid but not started / verified), documents and business KYC. "Re-check now" asks the carrier at once (same check as the 5-minute job); the customer is told only when the result really changes. There is no manual approve, by design (B9). Audit action `kyc:recheck`.
- **No automatic refunds (owner rule 2026-11-23):** a paid but undelivered purchase (number not set up, slot already taken, price changed, or found by the 15-minute payment check) opens a case under Payments → "Waiting for your decision" and on the Overview. Log marker `[ADMIN_ALERT][PAYMENT_REVIEW]`. Decide there: Refund (one click + reason) or Close without refund.
- **Refunds:** Payments page → Refund. Afterwards the customer gets a dashboard notification and an email (when RESEND_API_KEY is set), and any open case for that payment closes. Razorpay is asked first; only an accepted refund is recorded, and the minutes that purchase added are taken back. A `refund_pending` payment means Razorpay refunded but recording failed: log `[CRITICAL_ADMIN_ALERT] Refund issued at Razorpay but not recorded`.
- **Force sign-out:** sets `users.sessions_revoked_at`; any session signed in before it gets 401 `SESSION_REVOKED`. The customer can sign in again.

## Sales CRM, payment analysis, account edits (admin console, 2026-12-01)
- **Sales CRM** (menu "Sales CRM", `/crm`): stages New sign-ups → Leads → Demo → Follow-up → Invoice → Won / Lost, plus Renewals. Accounts created in the last 30 days and open website leads appear by themselves (when anyone opens the board, at most once a minute). Facts move cards by themselves, each with a timeline entry: an account on a paid plan → Won; a Won customer whose plan ends within 10 days → Renewals; renewed → Won; a paid invoice link → Won.
- **Who can do what:** owner/admin/sales/finance see it; owner/admin/sales move cards, write notes, set reminders, request invoices; owner/admin/finance approve invoices (nobody but the owner approves their own request); owner/admin erase a prospect card. Support has no CRM. Roles are server-side (`server/src/admin/permissions.ts`, `crm:*`).
- **Invoice requests:** sales pick a plan (+ discount); the price is always computed by the server from the plan. Approval creates a Razorpay payment link (same code path as Plans & Links, the approver's discount cap applies: finance 0 %, admin 30 %, owner 100 % by default). The GST invoice is issued when the link is paid. A card must be linked to the customer's account first (prospects sign up, then "Link to the customer's account").
- **Reminders:** each staff member sees "My reminders" on the CRM page and a red count on the menu item; an email goes to them about 30 minutes before (needs `RESEND_API_KEY`; without it, console only; `ADMIN_ORIGIN`'s first entry is used for the link in the email). Worker: `startCrmReminderWorker` (every minute, each reminder claimed once, safe with several servers).
- **Payments page:** period presets in IST, search (customer, email, payment id, invoice no.), status/plan/channel filters; one filter drives the records, the analysis and "Export CSV (this filter)". The analysis (permission `payments:analytics`: owner, admin, finance) shows received, refunded, net, GST on invoices, monthly net revenue, new vs repeat customers, channels, plans and top customers. Refunds count in the month of the original payment.
- **Customer 360 → "Edit account details":** name, contact number (stored E.164) and GSTIN, with a reason; audited and shown to the customer as "Account details updated by Claritiy Support". The email cannot be changed here (sign-in identity).
- **Local check of the real admin API:** `TEST_DATABASE_URL=… ADMIN_ACCESS_KEY=<32+ chars> node scripts/admin_demo_backend.js 54410 http://localhost:5185` (fictional seed incl. CRM deals with tasks; origins may be comma separated), then the console with `VITE_ADMIN_ACCESS_KEY` + `VITE_API_BASE`. Use `DB_POOL_MAX=1` with PGlite.

### CRM workspace (2026-12-02)
- **Layout:** the console uses the full screen width (no 1280 px cap); the menu collapses to icons (button at the bottom of the menu; collapsed by default on the CRM, then each browser remembers the choice).
- **Pages:** `/crm` Home (my numbers, smart suggestions, my tasks), `/crm/pipeline` (Kanban; Won/Lost are drop columns), `/crm/list` (filters, sort, bulk assign), `/crm/activities`, `/crm/reports`, `/crm/approvals`, `/crm/deals/<id>` (deal page). The top search box searches all deals.
- **Accurate data:** a new email or phone that is already on another card shows the match; saving needs "Save anyway". Deals carry closing date, lead source, rating (hot/warm/cold), industry and next step; "last activity" is set by any staff action (note, call log, move, task, invoice), never by automatic syncs.
- **Suggestions (worst first, one per deal):** overdue task, renewal not planned, new lead/sign-up not contacted within 24 h, hot deal idle 3+ days, payment link unpaid 3+ days, closing date passed, no next step, no activity 7+ days.
- **Reminders:** task pop-ups in the console on every page from 10 minutes before (Done / Snooze 15 min / Open); the email 30 minutes before (as before); a **daily digest email from 9:00 IST** to every active owner/admin/sales with overdue + today's tasks and their top suggestions (one per person per day, row in `crm_digests`; outcome `sent`, `empty`, `skipped` without `RESEND_API_KEY`, or `failed`, never retried that day).
- **Reports:** weighted pipeline = expected value × stage chance (sign-up/lead 10 %, demo 40 %, follow-up 60 %, invoice 90 %, renewal 80 %); forecast = open deals by expected closing date (this and next IST month). Values are staff estimates; platform revenue stays in Payments → analysis.
- **Database:** additive migration `20261202090000_crm_workspace` (six nullable `crm_deals` columns, two indexes, table `crm_digests`). On Render, `deploy_schema_sync.js` adds them and runs the two one-time backfills (last activity from the timeline; website leads → lead source "website").

## Razorpay webhook (set up 2026-12-02; docs: https://razorpay.com/docs/webhooks)
- **Endpoint:** `https://ai-voice-agent-backend-mv32.onrender.com/api/v2/webhooks/razorpay` (POST).
- **What the server checks:**
  - the X-Razorpay-Signature header, HMAC-SHA256 of the raw body with `RAZORPAY_WEBHOOK_SECRET`, timing-safe and fail-closed;
  - duplicate deliveries by x-razorpay-event-id, so each event is applied once.
- **Answer time.** It answers 2xx when the event is done. Razorpay counts only a 2xx within 5 seconds as success and retries for 24 hours, then disables the webhook. Invoice emails therefore go out after the answer.
- **Order of setup (important).** Without the secret on Render, every delivery gets 500 and Razorpay disables the webhook after a day.
  1. Make a secret on your own computer: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Keep it in your password manager. Do not paste it into chat, git or email.
  2. Render → the backend service → Environment: add `RAZORPAY_WEBHOOK_SECRET` = that value, then save (Render redeploys). Check that the admin console System Health shows Razorpay webhook "configured".
  3. Razorpay Dashboard, in the SAME mode as the keys on Render (`RAZORPAY_KEY_ID` starting `rzp_live_` = Live mode, `rzp_test_` = Test mode): Accounts & Settings → Webhooks → + Add New Webhook. Fill in:
     - Webhook URL: the endpoint above;
     - Secret: the same value;
     - Alert Email: the owner's email;
     - Active Events: payment.captured, payment.failed, order.paid, payment_link.paid, payment_link.expired, payment_link.cancelled, refund.processed. Subscription, other refund and payout events are not needed (the platform creates no Razorpay subscriptions); if ticked they are answered 200 and ignored, which is harmless.
     - Then Create Webhook.
- **One webhook per mode.** Never point a Test-mode webhook at the production server (with live keys it cannot look up test orders, the retries fail for 24 hours and the webhook is disabled). Test mode needs a staging backend with test keys.
- **Without a webhook (or while it is down)** nothing is lost, only slower. Every 15 minutes the server checks with Razorpay:
  - captured payments of the last 48 hours (website plans);
  - every open proforma link and every open Plans & Links link;
  - it fulfils what was paid, exactly once.
- **Secret rotation.** Change it in Render and Razorpay together. Razorpay signs retries of older events with the old secret, so expect a few refused retries; the 15-minute check covers them.

## Deploy / rollback / incident steps

### Deploy
- Every push to `main` runs CI (`.github/workflows/ci.yml`): typecheck + build, the server test chain on a pgvector Postgres built from the migrations, browser tests, and the migration-drift check. The `deploy-render.yml` workflow calls the Render deploy hook (secret `RENDER_DEPLOY_HOOK_URL`) only after CI passes.
- If Render auto-deploy on push is also on, Render deploys without waiting for CI. To make CI a hard gate: Render → service → Settings → Auto-Deploy: Off, and add the deploy hook URL as a GitHub secret.
- Vercel deploys the frontend from `main` on its own; check the deployment in the Vercel dashboard.
- Database schema on deploy: today the Render build runs `prisma db push` (render.yaml; the dashboard command may differ). After the owner completes the M0 steps (PROGRESS owner step 25), change the build command to `npm install --include=dev && npx prisma generate && npx prisma migrate deploy && npm run build`.

### Schema changes (after M0)
- Edit `schema.prisma`, then create an additive migration offline: `npx prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --script` into a new `prisma/migrations/<timestamp>_<name>/migration.sql` (test URL inline), apply it to a test database, and let CI prove zero drift. Never `--accept-data-loss`, never `migrate reset` on production.

### Rollback
- Code: Render → service → Events → pick the previous successful deploy → Rollback (or revert the merge commit on `main` and push). Vercel → Deployments → previous → Promote.
- Schema: migrations are additive; each migration file states its rollback statement (for example `DROP INDEX IF EXISTS ...`). Run a rollback statement on production only after a backup (Supabase → Database → Backups).

### Health and incidents
- `/live` (liveness, Render health check), `/healthz`, `/health` and `/ready` (readiness: database reachable, analysis backlog).
- Boot log lines starting with `🚨  CRITICAL security configuration` mean a secret is missing (SECURITY_AUDIT S14).
- Calls failing: check carrier status, then the Render log for `[CallService]` / `AudioStreamHandler` errors and the `latency_summary` call events. Payments: search the log for `[ADMIN_ALERT][PAYMENTS]` (paid but not provisioned); the reconciliation job retries every 15 minutes.
- Webhook URLs to configure at providers: carrier answer/status/hangup URLs are set per call by the server; Razorpay `https://<backend>/api/v2/webhooks/razorpay`; carrier KYC `https://<backend>/api/v2/kyc/webhook/vobiz`; recording callbacks `https://<backend>/api/v2/webhooks/recording` (signed, set per call).

### Bring your own carrier (since 2026-12-18)
- Customers connect their own carrier account in Dashboard > Phone Numbers: they paste the Auth ID and Auth Token, the server checks them live (balance call), stores the token encrypted, creates one carrier Application named after the connection, and the customer picks one active number on that account and an agent.
- Per-connection webhook URLs (set on the customer's carrier Application by the server; never configure by hand): https://<backend>/api/v2/webhooks/vobiz/c/<connectionId>/answer, /hangup and /status. They need PUBLIC_URL set on Render; without it connecting fails with "SERVER_NOT_READY".
- Health job (every 30 min, first run 3 min after boot): checks each connection's balance and keys, relinks a missing Application or number, marks numbers that left the account as disconnected and notifies the customer (low balance at most once a day).
- Old managed flow (number purchase, our KYC): Admin > Control Panel > "Claritiy-managed numbers & KYC (old flow)". Off by default; while off, those endpoints answer 410 MANAGED_NUMBERS_OFF and the dashboard hides Buy number and the KYC tab. Numbers already bought keep working.
- Incident: a customer says calls stopped → Admin support view: check the connection status (invalid_credentials means their token changed: they use Update token), the carrier balance, and whether the number is still on their carrier account.
- Plivo (added 2026-12-18): the customer picks Vobiz or Plivo; webhook URLs for a Plivo connection are https://<backend>/api/v2/webhooks/plivo/c/<connectionId>/answer, /hangup and /status, set on the Application we create in their Plivo account. Low-balance warning below USD 2 (Plivo gives no threshold). One live connection per workspace: to switch carriers the customer disconnects first.
