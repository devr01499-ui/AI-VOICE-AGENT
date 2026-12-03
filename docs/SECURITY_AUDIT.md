# Security audit — Phase 12 (CLAUDE.md §7)

Date: 2026-11-18. Scope: `server/` (Express + Prisma), browser-facing config, dependencies.
Method: code reading, an IDOR sweep of every Prisma call on tenant data in routes/controllers/services, and tests against the production code paths (`npm run test:security-hardening`, part of `npm run test:security`).
Earlier phases already fixed and tested billing (Phase 6), numbers/KYC (Phase 7), batch/TRAI hours (Phase 8), KB upload/SSRF (Phase 5) and recordings (Phase 10). Those are listed briefly at the end.

Status legend: **FIXED** (code changed and tested here) · **OK** (checked, no change needed) · **OWNER** (needs a setting or a check on a live system) · **ACCEPTED** (known, mitigated, reason given).

## 1. Findings fixed in Phase 12

| # | Severity | Finding | Fix | Proof |
|---|---|---|---|---|
| S1 | Critical | **Cross-tenant calls.** `POST /api/v2/calls` accepted any `agentId`, so a customer could place calls with another customer's agent: its prompt, knowledge base, calendar and webhook secrets. | `CallService.createCall` refuses an agent the caller does not own (404, same as a missing agent). Admins keep their bypass. Batches already checked ownership. | test "a user cannot place a call with another customer's agent" (fails on old code) |
| S2 | High | **Calendar scheduling rules IDOR.** `GET/POST /api/v2/calendar/rules/:agentId` and `POST /calendar/slots` never checked the agent's owner. Anyone signed in could read or overwrite another customer's booking rules, including the free-text instructions the agent follows. | `ownsAgent()` check on all three routes (workspace or own user id). Rate limits added. | test "calendar scheduling rules…" (fails on old code) |
| S3 | High | **Number purchase/claim attached a foreign agent.** `agentId` from the request body was stored as the number's `assignedAgentId`, so inbound calls to the attacker's number ran the victim's agent. | `ownedAgentIdOrNull()` in Vobiz and Plivo provisioning: a foreign id is dropped, not failed, because the number is already paid at that point. Inbound routing also re-checks that the agent belongs to the number owner, which covers old rows. The "any agent in the database" fallback for blocked calls was removed. | test "numbers: an agent id from another customer…" (fails on old code) |
| S4 | Medium | **Legal consent forgery.** Public `POST /user/consent` marked any existing account as having accepted the Terms, by email alone. `consent-status` also self-healed from any record with that email. | An existing account is linked and flagged only when its own signed-in session sends the consent. Others get the same reply (no account enumeration) but the record stays unlinked. Self-heal accepts only linked records, or signup-time records (≤ 5 min after the account row). The client IP now comes from the trusted proxy hop, not the raw first `X-Forwarded-For` value. | test "legal consent…" (fails on old code) |
| S5 | High | **Rate limits bypassable (P5).** The limiter key trusted the client header `x-user-id`; a new value per request was never limited. | Key uses only identities set by the auth middleware, else the IP. | test "rate-limit key ignores…" (fails on old code) |
| S6 | High | **DNS rebinding (P10).** User-supplied URLs (agent webhooks, MCP servers, agent tools, KB page import) were validated once and then fetched. A DNS answer could change to a private IP between the check and the connection. | `ssrfSafeDispatcher` (undici Agent) checks every resolved address **at connect time**; all 6 such `fetch` calls use it. | tests "outbound fetch refuses…", "every user-URL fetch…" |
| S7 | High | **Toll fraud.** Single calls could dial any country and premium-rate numbers; the platform pays the carrier. | `checkOutboundDestination`: Indian numbers only; 1900/1860 premium/shared-cost blocked; other countries only via `OUTBOUND_ALLOWED_COUNTRY_CODES`. Batches were already India-mobile-only. Spend is also capped by prepaid minutes, per-plan concurrency, the global cap and the 2-hour maximum call length. | test "toll fraud…" |
| S8 | Medium | **CORS allowed `localhost` in production** with credentials, so any page served on a visitor's machine could call the API with their session. A blocked origin also produced a logged 500 error. | `config/cors.ts`: production allows only claritiy.com (+www/app/admin), `FRONTEND_URL` and `ADMIN_ORIGIN`, over https. localhost is allowed outside production only. A blocked origin now gets 403 `CORS_ORIGIN_BLOCKED`. | test "CORS…" |
| S9 | Medium | **WebSocket messages up to 100 MB** (library default) on the carrier-audio, sandbox and transcript sockets: a memory-exhaustion vector on the voice server. | 1 MB cap (audio/sandbox; real frames are about 1–11 KB) and 64 KB (transcript). Every socket already handles `error`, so an oversized message closes only that socket. | test "WebSocket servers cap message size" |
| S10 | Medium | **Secrets and personal data in logs.** Structured log metadata was written verbatim. | Logger redacts secret-named fields. Phone numbers are cut to their last 4 digits and emails to their first letter + domain; ids are kept. Error objects now log their message (they used to log `{}`). Circular metadata can no longer throw. | test "logs: secrets removed…" |
| S11 | Medium | **Missing rate limits** on routes that change data or spend AI budget: agent delete, conversational builder, optimize, test-prompt, prompt-coach generate, agent chat, report re-analyse/correct/accept, call terminate/delete/transcript ticket, calendar connect/disconnect/rules/slots, billing sync, admin number activation. | `aiFeatureLimiter` (30/h) on AI routes; new `callActionLimiter` (120/15 min) on call and report actions; `agentWriteLimiter` / `sensitiveOperationsLimiter` elsewhere. | `test:rate-limiting` 7/7 |
| S12 | Medium | **Admin order retry** changed order state with the read-only permission `customers:view`. | Now requires `numbers:activate` (owner/admin). | code review |
| S13 | Medium | **Alert evaluation loaded every call row** of the window, every minute, for every rule. This does not scale under traffic. | Aggregated in the database (`groupBy` status + duration sum; one count for sentiment). Same metrics. | test "alert evaluation aggregates…" |
| S14 | High | **Weak secret configuration goes unnoticed (P9/P12).** Without `ENCRYPTION_KEY`, stored secrets (calendar tokens, user AI keys) are encrypted with a key derived from the webhook secret, or with a legacy key written in the source code. Without `VOBIZ_WEBHOOK_SECRET`, webhook and stream signatures fall back to another service's secret or a per-process random value. | Production boot prints a `CRITICAL security configuration` line for each missing secret (`auditSecretConfiguration`). The server does not exit, so production is not taken down before the owner sets them. **OWNER** steps 20–21 below. Removing the legacy fallbacks is safe only after the variables are set and existing values are re-encrypted. | test "production boot reports…" |
| S15 | High | **Dependency advisories.** `npm audit` found 15 (8 high): body-parser, qs, follow-redirects, mysql2, prisma CLI/config, undici, etc. | `npm audit fix` (non-breaking). Prisma CLI, client and adapter aligned at 7.10.1 (client regenerated). undici pinned at 7.30.2. Left: see A1, A2. | `npm audit --omit=dev`: 6 left (1 high, 5 moderate), all explained below |

## 2. Checked, no change needed (OK)

- **AuthN:** every protected route uses `requireAuth`, which verifies the token with Supabase (`auth.getUser`, server-side signature/expiry check), blocks disposable emails and loads the workspace role. Admin API: `requireStaff(permission)` on every route, an origin check, and AAL2/MFA as implemented in `adminRoutes.ts`.
- **IDOR sweep (rest):** agents (CRUD, chat, test-lab), calls (status, transcript, end, transfer, delete, recording link), contacts, QA cohorts, alert rules, knowledge base, notifications, invoices, team, batches, API keys and calendar bookings all filter by user/workspace or check ownership after the fetch.
- **Headers:** helmet (CSP, HSTS 1 y + preload, frameguard deny, nosniff, referrer policy); `x-powered-by` off; `trust proxy 1`.
- **Errors:** production 500s return a reference code, never a stack trace or the raw message.
- **Body size:** JSON 10 MB (KB uploads have their own capped, concurrency-gated parser, Phase 5). Since 2026-12-03, bodies over 1 MB are also capped in flight and the API limiter runs before parsing (S17).
- **Webhooks:**
  - Razorpay: timing-safe signature, fail-closed, idempotent (Phase 6).
  - Carrier XML webhooks: signature-checked, and they return XML.
  - Audio streams: an unverified handshake can no longer affect a call (Phase 11).
- **Voice abuse:** 2-hour maximum call length (schema `maxDuration` ≤ 7200), per-plan concurrency, global telephony cap, prepaid minutes required before dialling, TRAI calling hours and opt-out list for batches (Phase 8).
- **Boot/health:** `server.listen` is immediate; `/live`, `/healthz` and readiness probes exist; graceful shutdown with a 90 s delay (Render).
- **Payments, invoices, CSV exports:** see Phases 6 and 9 (CSV formula injection neutralised in all exports).

## 3. Accepted / owner items

- **A1 zod (high) — FIXED 2026-11-24 (branch fix/zod-4):** "memory exhaustion while validating oversized constrained collections" (GHSA-mrhx-c7xc-m3w5).
  - The old mitigation did not hold: a 10 MB body carries ~2 million array items, and zod 3 built one issue per bad item (measured: 300,000 issues from one Prompt Coach request).
  - Server now on zod 4.6.7 (pinned). zod 4 stops at a size limit, but an array with NO `.max()` still makes one issue per bad item (measured ~640 MB for 2 M items), so every user-facing collection has a limit: agent tags `.max(50)`; Prompt Coach `businessFacts` checks its key count (max 50) before its values.
  - Behaviour kept: IDs use `z.guid()` (zod 3's loose 8-4-4-4-12 check; zod 4's `.uuid()` would refuse non-RFC IDs); `PORT` default is the number 3001 (zod 4 does not parse defaults).
  - Guard: `npm run test:validation-limits` (in test:security): version check, hostile payloads answer one issue in < 1.5 s, and a static check that every `z.array()` in `src/routes` has a `.max()`. Old code 3/8, now 8/8.
- **A2 glob/minimatch/rimraf/gaxios (moderate) — FIXED 2026-11-24 (branch fix/googleapis-advisories):** `googleapis-common` 8.0.3 pins `gaxios` 7.1.3 exactly, which pulls in rimraf → glob → minimatch. server/package.json `overrides` sets that gaxios to 7.3.1 (same major; google-auth-library already used 7.3.1 in the same process), so rimraf/glob/minimatch are gone. Proof: `npm audit --omit=dev` 5 moderate → 0; a real `google.calendar().events.list()` through gaxios 7.3.1 to a local fake server answers 200 with the bearer token sent; calendar-bookings 7/7, calendar-status 2/2, agent-tools 13/13. Remove the override when googleapis is upgraded to a major that no longer pins gaxios 7.1.3.
- **A4 prisma CLI → @prisma/config → effect (high, ACCEPTED):** ReDoS in `effect` Schema.TemplateLiteral, reached only when the Prisma CLI loads its config at build/deploy time, never on a request. npm's only offer is a downgrade to Prisma 6 (breaking). Clears when Prisma ships a release with effect > 3.22.
- **A3 Rate-limit store:** in memory per instance. Correct while Render runs one instance (`plan: starter`). Before scaling to 2+ instances, move the limiter store to Redis (connection details are owner infrastructure).
- **A4 Supabase RLS (OWNER):** the browser apps never read tables directly (no `supabase.from(...)` in Frontend or Admin); every read goes through this API. The public anon key therefore only needs auth. Turning on RLS with no policies on every `public` table blocks direct PostgREST access with that key. Owner steps 22–23.
- **A6 Admin console without login (OWNER DECISION 2026-11-24, ACCEPTED RISK):** the owner asked twice to remove the admin login. Implemented as an owner access key instead of no check: `ADMIN_ACCESS_KEY` (>= 32 chars) on Render, the same value as `VITE_ADMIN_ACCESS_KEY` in the admin Vercel project only. The key is inside that project's JavaScript, so anyone who has the admin Vercel address can use the console (the address is the secret); someone who only knows the public API address cannot. Still enforced: ENABLE_STRICT_AUTH, ADMIN_ORIGIN/CORS, optional ADMIN_IP_ALLOWLIST, per-person rate limit, timing-safe key check, audit log (actions recorded as the owner). Not available any more on the key build: two-factor, per-person accounts (every action is the owner). If the address leaks: change ADMIN_ACCESS_KEY on Render and Vercel (old key stops at once), and consider ADMIN_IP_ALLOWLIST. Recommendation stands: two-factor sign-in (remove both key variables to return to it).
- **A5 Phone numbers in logs:** masked to the last 4 digits (S10). Render log retention is the platform default; no other log sink is configured.

## 4. Owner steps added by Phase 12 (also in PROGRESS.md)

20. Render → Environment: add `ENCRYPTION_KEY` = 64 random hex characters (for example `openssl rand -hex 32`); keep a copy in your password manager. Existing encrypted values keep working: decryption also tries the previous keys (`EncryptionService.getCandidateKeys`). **Do not remove or change an existing `VOBIZ_WEBHOOK_SECRET` or `SIP_ENCRYPTION_KEY` afterwards** until Claude has re-encrypted the stored values with the new key. After the change: sign in, open Integrations, and check Google Calendar still shows "Connected".
21. Render → Environment: add a dedicated `VOBIZ_WEBHOOK_SECRET`, and set the same secret wherever the carrier signs webhooks. The CRITICAL boot line disappears.
22. Supabase → SQL editor (read-only check): `select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;` lists tables without RLS. Also run `select rolbypassrls from pg_roles where rolname = current_user;` while connected as the role in `DATABASE_URL`; it must return `true` before step 23.
23. Only if step 22 returned `true`: run `alter table public."<name>" enable row level security;` for each listed table, then check that the live dashboard still loads.
24. Calls to countries other than India: set `OUTBOUND_ALLOWED_COUNTRY_CODES` (for example `971,65`) only for countries you sell to.

## 5. Attack-surface sweep 2026-12-03 (branch fix/security-sweep)

Owner question: "can someone hack our website, send a virus, send unnecessary load; protect me from big competitors and fraud". Checked from outside against production (read-only, a handful of requests) and in the code.

**Fixed**

| # | Severity | Finding | Fix | Proof |
|---|---|---|---|---|
| S16 | Medium | **Broken or over-size request bodies were logged as server crashes.** `{"a":` or a too-large body fell through to the 500 branch, so a script could fill the error log (and the error-spike alert) with stack traces. | `errorHandler` answers body-parser errors with their own status (400 / 413 / 415) and one short warning line. | test "Broken or over-size request bodies…" (failed on the old handler) |
| S17 | High | **Memory exhaustion with large bodies.** Every route parsed JSON up to 10 MB *before* login and *before* the per-IP limiter. A few dozen parallel 10 MB posts from many addresses could run the server out of memory and drop live calls. | `middleware/bodyLoadGuard.ts`, mounted before any parser: bodies over 1 MB (or streamed without a size) need a slot, 8 server-wide and 2 per IP, else 429/503 at once with nothing read. The KB upload keeps its own gate. `generalApiLimiter` now runs before parsing (mounted once). | test "Load guard…" (held uploads, per-IP and global caps, release, source order); test_rate_limiting 7/7 |
| S18 | Medium | **KYC certificate upload trusted the browser's file type.** `uploadKycDocumentToStorage` stored the file with the declared type, so an HTML or SVG page labelled as a GST certificate was stored and served as a web page. No server size limit. | The type comes from the first bytes (PDF / PNG / JPEG only, `utils/documentSniff.ts`, shared with the compliance upload); the stored name ends in the real extension; 7 MB cap checked before decoding. The dashboard limit was 8 MB, which could not fit the 10 MB request once base64-encoded; both ends are now 7 MB. | test "KYC upload…"; test_plivo_business 5/5 |
| S19 | Low | **No Content-Security-Policy on the website / admin console** (helmet's CSP covers only API responses). | `frame-ancestors`, `object-src 'none'`, `base-uri 'self'`, `upgrade-insecure-requests` in all three vercel.json files. No script/connect limits, so Razorpay, Google sign-in and the API are unaffected. | Live pages /, /pricing, /login, /signup, /contact loaded in Chromium with the header injected: no violations, no console errors. Test "Website security headers…" |
| S20 | High | **Website build dependencies:** axios (high, ships in the browser bundle), follow-redirects, form-data, cross-spawn (critical, build-time) in the root lockfile. | `npm audit fix` (non-breaking): axios 1.22.0. Left: prisma CLI chain (A4, build-time) and googleapis chain (root copy is not imported by Frontend or Admin; the server has its own lockfile with 0 advisories). | `npm audit --omit=dev`: server 0, Admin 0, root 23 → 9 (none bundled) |

**Checked, already protected (production probe)**
- Website: HSTS, nosniff, X-Frame-Options, Referrer-Policy, Permissions-Policy present; `/.env`, `/.git/config`, `/server/.env`, source files return the app page (no secret content); no source maps published; no raw-HTML injection in React (`dangerouslySetInnerHTML` / `innerHTML` not used).
- API: helmet headers; CORS refuses foreign origins (403); protected routes 401 without a token; forged JWT 401; forged Razorpay signature 400; unsigned carrier webhook 401; chatbot without our Origin 403.
- New accounts get 0 minutes; disposable emails blocked; the ₹1 trial is once per account.
- Website assistant cost is bounded: 12 history turns × 1,500 chars, 600 output tokens, 15 s timeout, per-visitor and site-wide daily caps, 40/min per IP.
- Contact form: zod limits, 30 per 15 min per IP, emails only the owner.

**Recommendations for the owner (not code)**
- R1 **Cloudflare in front of the API and website** (free plan): absorbs volumetric DDoS that no app code can stop, and adds bot scoring. Highest value against a hostile competitor.
- R2 **CAPTCHA on sign-up and the chatbot/contact form** (Cloudflare Turnstile is free; Supabase Auth supports it under Authentication → Bot protection). Someone with many IP addresses can still use up the chatbot's site-wide daily cap (cost stays capped; the chatbot just stops for the day).
- R3 **Trial abuse:** one person with several Google accounts can buy the ₹1 trial once per account. If it happens, switch the trial off in Admin → Control Panel → plans ("can be bought"). Claude can add a once-per-payer check (card/UPI) if wanted.
- R4 **KYC storage bucket:** certificates are saved with `getPublicUrl`. In Supabase → Storage, check whether `kyc-documents` is public. If it is, anyone with a link can open a certificate. Making it private needs a short-lived signed-link endpoint first (ask Claude) so "View Uploaded Certificate" keeps working. Also, if the upload fails, the code still stores a link to a file that does not exist (kept so KYC is not blocked; Render log shows "Supabase Storage: Error uploading").
- R5 Key rotation (P0, open since Phase 12) and steps 20–23 above remain the most important items.

## 6. Account resale / sub-account abuse sweep 2026-12-03 (branch fix/resale-abuse)

Owner concern: "some people take one paid account and create sub accounts by themselves through coding and sell that to other people".

**Fixed**

| # | Severity | Finding | Fix | Proof |
|---|---|---|---|---|
| S21 | High | **A suspended account's team kept working.** `requireAuth` checked only the signed-in person's own status, so when staff suspended a reseller, every person it had added as a team member kept using that workspace with their own login. | Members of a suspended workspace get 403 `WORKSPACE_SUSPENDED` (the owner's status is read with the workspace lookup that already ran). | test_auth_session_resolver "team members of a SUSPENDED workspace…" (failed on the old code) |
| S22 | High | **Plan gates judged the wrong account.** `requireActivePlan`, `requireCallingMinutes`, `requireAgentQuota`, `requireActivePlanOrBYOK` used `req.user` (the member) instead of the workspace owner: a restricted workspace could still pass the calling gate through a member, and members of a paying workspace were judged by their own free account. | `workspaceOwnerOf()` reads the owner (no extra query when the owner calls). | test "plan and calling gates judge the WORKSPACE OWNER…" (failed on the old code) |
| S23 | Medium | **Shared / sold logins went unnoticed.** | `SharedLoginMonitor`: one login seen from 5 different networks (/24, /48) within 30 minutes sets the customer's staff risk to "high" with a note → Admin → Overview "Needs Attention" and the customer page (Suspend is there). Never blocks, never overrides staff, silenced per account by the tag `shared-login-ok`; only the count is stored. | test "one login used from 5 networks…" |
| S24 | Medium | **Carrier sub-account ID sent to customers** (`subAccountAuthId` / `authId` in three KYC responses): half of a carrier login, useful only to someone trying to go around Claritiy. | Responses send `hasCarrierAccount` (yes/no); the dashboard only needed that. | test "Customers never receive the carrier sub-account ID…" |

**Checked, already safe**
- No customer route creates carrier sub-accounts; creation happens only inside KYC/number flows, once per user (unique `user_id` on both carrier tables, concurrent requests merged). Carrier auth tokens are encrypted and never returned.
- One phone number per account (atomic slot), one call at a time per plan, prepaid minutes, carrier KYC bound to the account holder: a reseller cannot host many clients' lines on one account.
- Team: one workspace per person; a paying account cannot be pulled into another workspace.
- Suspension also stops the account's API keys; restricted accounts' keys are read-only.
- No route moves minutes or plans between accounts; no plan, custom plan or purchase can grant account type `admin` (unlimited); founder-email look-alikes (dots, +tags) are refused as duplicates.
- Terms §4 already forbid an "intermediary layer on top of the Services", sharing credentials/API keys, and limit use to internal business purposes.

**Owner decisions (not changed without you)**
- O1 Plans have **no limit on team members, agents or API keys**. A seat/agent cap per plan is the strongest remaining anti-resale control. Suggested: team members Trial 1 / Starter 2 / Startup 3 / Growth 5 / Enterprise 10; agents 1 / 3 / 5 / 15 / 50; API keys 5. Tell Claude the numbers (existing accounts over a limit keep what they have; only new additions are refused).
- O2 The website has two pages titled "Deployable white-label AI voice agent" and "White-label AI voice agent business model" (/voice-ai-index). They don't offer reselling, but their titles attract resellers through search. Keep, rename or remove?
- O3 Lawyer: add an explicit "no resale, sub-licensing or account sharing; one login per person" sentence to Terms §4 and the right to suspend without refund for it.
