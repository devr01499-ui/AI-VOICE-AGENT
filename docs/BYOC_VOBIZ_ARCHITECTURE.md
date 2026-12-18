# Bring Your Own Carrier (BYOC): Vobiz first

Status: **BUILT 2026-12-18** (owner: "go ahead, do not delete the current flow, just remove it"; branch feat/byoc-vobiz). Managed KYC and number purchase are switched off by the admin switch `managedNumbers` (Admin > Control Panel, default OFF); their code is kept.

What the build settled against the Vobiz docs (read 2026-12-18):
- Numbers on an account: `GET /Account/{auth_id}/numbers?page&per_page&search` returns `items[]` with `e164`, `status` (active, pending_purchase, pending_release, released, blocked) and `application_id`. Only `active` numbers can be linked.
- Callback signature: V3 = base64(HMAC-SHA256(auth token, URL without query + "." + nonce)). The plain headers are signed with the token of the account that owns the call, so each connection's webhooks are checked with that connection's own token only (`verifyConnectionVobizWebhook`), and every call or number they touch must belong to that connection (`enforceByocWebhookScope`).
- Routes differ from the sketch below: one connection per workspace, so they are `/api/v2/carrier-connections` (GET, POST, POST /rotate, DELETE, GET/POST /numbers, DELETE /numbers/:phoneNumberId). Per-connection webhooks: `/api/v2/webhooks/vobiz/c/:connectionId/answer|status|hangup`.
- Numbers per account: 1 (same rule as the managed flow); platform accounts have no cap.
- Not confirmed by the docs: the exact path for deleting an Application (`DELETE /Application/{app_id}/` assumed; a failure is logged and does not block disconnect).
- Plivo added the same day (owner: "add plivo as well"): the customer chooses Vobiz or Plivo; one live connection per workspace. Plivo facts used (plivo.com/docs, read 2026-12-18): Basic auth; `GET /Account/{id}/` gives `cash_credits` in USD; `GET /Number/` (limit at most 20) lists numbers without "+" with `application` as a URI; Applications as for Vobiz; attach with `POST /Number/{n}/ app_id`; V3 signature URL "." sorted POST params "." nonce with the token of the account that owns the call. Undocumented (best effort): detaching a number (`app_id` "" sent) and the bad-keys status (401 assumed). Per-connection webhooks: `/api/v2/webhooks/plivo/c/:connectionId/answer|status|hangup`.
Written: 2026-12-18. Owner: Rohit. Scope: Vobiz first, then Plivo using the same model.

---

## 1. Why we are changing

Today Claritiy buys the number and runs KYC for the customer, through a Vobiz sub-account under Claritiy's main account. Three things break that model:

1. **Legal exposure.** Vobiz confirmed (2026-12-18) that the first client's sub-account (SA_43FV0VSP) is an *individual* account that **inherits our main account's KYC** (`personal_use`). That means the client's calls run on Claritiy's identity, which goes against the owner decision of 2026-11-19 ("every customer does their own KYC").
2. **Money exposure.** Number rental and call charges come out of Claritiy's carrier wallet. That wallet is already at −₹154.55 from old charges, and a short wallet blocks purchases (fixed honestly in merge 877e0ee, but the risk itself remains).
3. **We are not a Vobiz partner/reseller.** Reselling numbers under our account is the riskiest part of the model, both legally and commercially.

**The new model:** the customer opens and verifies their **own** Vobiz account, buys their own number there, and connects that account to Claritiy. Claritiy provides only the AI agent, the call logic and the minutes. The carrier bills the customer directly for the number and the telephony. This is the same model Bolna and similar platforms use.

## 2. Goals and non-goals

**Goals**
- A customer can connect a Vobiz account in under 3 minutes with a guided wizard, then pick a number and assign an agent.
- Inbound and outbound calls on a connected number work exactly like today's calls: same pipeline, same Stream codec `audio/x-l16;rate=16000`, same hangup path, same minute billing.
- Credentials are stored encrypted, never returned to the browser, and can be revoked in one click.
- Every webhook is verified fail-closed and timing-safe with **that customer's** token.
- Tenant isolation: a number, connection or call can only ever be read or used by its owner.
- The existing managed client keeps working through the whole migration.

**Non-goals (for this phase)**
- SIP trunking (Option B). We will revisit it when a customer brings a non-Vobiz carrier or needs PBX integration.
- Plivo BYOC. It comes next, reusing the same model (section 13).
- Reselling or marking up telephony.

## 3. Verified carrier facts this design relies on

Sources were read on 2026-12-18 at docs.vobiz.ai and plivo.com/docs. Items marked **(confirm)** must be confirmed with Vobiz before we build.

| Fact | Consequence for the design |
|---|---|
| API auth is the `X-Auth-ID` + `X-Auth-Token` headers. There are no scoped or OAuth keys. | We must store the customer's token. Encrypt it and recommend that they connect a **sub-account** they create, never their master (least privilege). |
| `GET /api/v1/Account/{auth_id}/balance/INR` returns the balance and `low_balance_threshold`. | A cheap, read-only call that validates credentials on connect and feeds the low-balance warnings. |
| `POST /api/v1/Account/{auth_id}/Application/` with `answer_url`, `hangup_url`, methods. | We create **one Claritiy application per connection** on the customer's account. |
| `POST /api/v1/Account/{auth_id}/numbers/{e164}/application` with `application_id`. | Attaches a number to our application. The same call is already used in `VobizInboundLinkService`. |
| Listing the numbers on an account **(confirm the exact path)**. | Ownership proof: we only link numbers the carrier says the account owns. |
| `POST /api/v1/Account/{auth_id}/Call/` returns 402 on low balance. | Outbound calls use the customer's credentials, and a 402 becomes a friendly "top up your carrier balance" dialog. |
| Webhooks are signed with V3 HMAC-SHA256 using the **account's own auth token** **(confirm for sub-accounts)**. | Verify with the connection's token, not our master token. |
| `<Stream bidirectional keepCallAlive contentType="audio/x-l16;rate=16000">` | No change to the audio pipeline. |
| India rules: only India-registered businesses can rent numbers; landline numbers are transactional only; 140 series is promotional, 10am–8pm; 160 series is BFSI; no cold calling without consent. | KYC and number type are now the customer's responsibility with Vobiz. We still enforce DND, calling hours and consent on our side (section 8). |

## 4. Architecture overview

```
                ┌─────────────────────────────── Customer's own Vobiz account ──────────┐
                │  KYC (theirs)   Wallet (theirs)   Numbers (theirs)                    │
                │  Application "Claritiy – <connectionId>"  answer_url / hangup_url ──┐ │
                └──────────────────────────────────────────────────────────────────────┼─┘
        API calls with the customer's Auth ID + Token  ▲                                │ webhooks
                                                       │                                ▼
┌──────────────────────────────────────────────────── Claritiy backend (Render) ──────────────────────┐
│  CarrierConnectionService ── validate, encrypt, health, revoke                                      │
│  ByocNumberService ───────── sync numbers, ownership proof, link/unlink to our application          │
│  CarrierCredentialResolver ─ ONE function: (userId, phoneNumber) → credentials to dial with         │
│  /api/v2/webhooks/vobiz/c/:connectionId/{answer,hangup,status} ── verifyConnectionWebhook ──┐       │
│                                                                    InboundCallService ◄─────┘       │
│  Outbound / Batch ── CarrierCredentialResolver ── Make Call (customer creds)                        │
│  Existing pipeline: PipecatRunner, Gemini Live, hangupCarrierLeg, MinutesService.debit (unchanged)  │
└─────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

The core idea: **everything that varies between a managed number and a BYOC number sits behind one resolver.** The call pipeline, billing and hangup do not know which kind of number they are handling.

## 5. Data model (additive migration only)

```prisma
model CarrierConnection {
  id              String    @id @default(uuid())
  userId          String    @map("user_id")
  provider        String    // "vobiz" (later "plivo")
  authId          String    @map("auth_id")            // shown masked: SA_****VSP
  authTokenEnc    String    @map("auth_token_enc")      // EncryptionService, never returned
  tokenLast4      String    @map("token_last4")
  status          String    @default("pending_validation") // pending_validation | active | invalid_credentials | revoked
  applicationId   String?   @map("application_id")      // our app on THEIR account
  lastHealthAt    DateTime? @map("last_health_at")
  lastHealthError String?   @map("last_health_error")
  lastBalance     Decimal?  @map("last_balance")
  lowBalanceAt    DateTime? @map("low_balance_at")       // de-dupes warnings
  createdAt       DateTime  @default(now()) @map("created_at")
  revokedAt       DateTime? @map("revoked_at")
  user    User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  numbers PhoneNumber[]
  @@unique([provider, authId])   // one carrier account can belong to one Claritiy tenant only
  @@index([userId])
  @@map("carrier_connections")
}

// PhoneNumber gains (all nullable / defaulted, so existing rows are untouched):
//   source        String  @default("managed")   // managed | byoc
//   connectionId  String? → CarrierConnection (onDelete: SetNull)
```

Rules:
- `PhoneNumber.phoneNumber` stays `@unique`, so the same number cannot be linked twice by two tenants.
- `@@unique([provider, authId])`: one carrier account can belong to one tenant only. This stops a second tenant connecting the same account and hijacking its numbers.
- Rollback: the new columns are nullable and the new table is standalone. Rolling back the code leaves them unused, and nothing old reads them.

## 6. Flows

### 6.1 Connect (wizard step 2)
1. `POST /api/v2/carrier-connections` with `{ provider: "vobiz", authId, authToken }`. Rate limited: 5 per hour per user, plus the global limiter.
2. Validation: format check (Auth ID pattern, token length), then a **live** `GET balance/INR` with a 10 s timeout.
   - 401/403 → `invalid_credentials`: "These keys were not accepted by your carrier."
   - Timeout or 5xx → retryable: "Your carrier did not answer; try again."
3. Refuse when the account is already connected to another tenant (unique constraint) with a neutral message ("This carrier account is already connected to another workspace"). It never reveals which workspace.
4. Encrypt the token with `EncryptionService` and store `tokenLast4`.
5. Create or reuse the application "Claritiy – {connectionId}" on their account, with answer/hangup URLs pointing at our per-connection webhooks (6.4). Store `applicationId`.
6. `status = active`. An audit-log entry is written. The response is `{ id, provider, authIdMasked, tokenLast4, status }` and **never** the token.

### 6.2 Sync numbers (wizard step 3)
`POST /api/v2/carrier-connections/:id/sync` lists the numbers on their account (the carrier is the source of truth). The UI shows each number with a status: *available to link*, *linked to agent X*, *linked elsewhere*.

### 6.3 Link a number to an agent
`POST /api/v2/carrier-connections/:id/numbers` with `{ phoneNumber, agentId }`:
1. Ownership proof: the number must appear in that connection's live number list. A number the carrier does not list is refused.
2. The agent must pass `findFirst({ id: agentId, userId })`.
3. Plan check: is a number slot allowed? (See section 9 for what the entitlement means under BYOC.)
4. A transaction upserts the `PhoneNumber` row (`source: "byoc"`, `connectionId`, `telephonyProvider: "vobiz"`) and the `InboundConfig`.
5. Attach the number to our `applicationId` on their account, idempotently, then set `inboundLinkedAt`.
6. If the carrier attach fails, the row stays with `inboundLinkedAt = null` and the existing 30-minute link job retries. The UI shows "Connecting…".

### 6.4 Inbound call
```
Vobiz → POST /api/v2/webhooks/vobiz/c/:connectionId/answer
  1. load connection (status must be active; else 403 + XML <Hangup/>)
  2. verifyConnectionWebhook: V3 HMAC with THIS connection's decrypted token,
     timing-safe compare, nonce/timestamp replay window, fail-closed
  3. To-number must belong to THIS connection (phoneNumber.connectionId === :connectionId)
  4. existing InboundCallService: agent lookup {id, userId}, plan/minutes/concurrency checks
  5. respond application/xml: <Stream bidirectional keepCallAlive contentType="audio/x-l16;rate=16000">
```
Step 3 matters: even with a valid signature, a connection can only answer for its own numbers, so a stolen connection cannot route someone else's number.
The old `/webhooks/vobiz/answer` (master token) stays for managed numbers until none remain.

### 6.5 Outbound and batch calls
- `CarrierCredentialResolver.forCall(userId, fromNumber)`:
  - BYOC number → the connection's credentials. The connection must be `active`, and `fromNumber` must belong to it.
  - Managed number → today's `getAuthCredentials(userId)`.
  - Anything else → refused.
- The caller ID can only be one of the tenant's own linked numbers (anti-spoofing).
- Unchanged guards: DND, calling hours (9am–9pm IST, series rules), the minutes guard, plan concurrency, the destination allow-list (India only), the daily spend cap.
- A carrier 402 sets `lowBalanceAt` and shows the dialog "Your carrier balance is too low to place calls. Top up in your carrier account, then retry." For batches, the campaign **pauses** (it does not fail), so it resumes after a top-up.

### 6.6 Health and reconciliation (background job, every 30 min, replaces nothing)
For each active connection:
- Read the balance and store it in `lastBalance`. Below the carrier's `low_balance_threshold` (or ₹200), send the customer an in-app notification plus an email, at most once per 24 h.
- A 401 sets `status = invalid_credentials`. Inbound calls on its numbers get a polite carrier-level hangup message, and the customer is notified "Reconnect your carrier".
- Check that every linked number is still on the account and still attached to our application; re-attach when needed. A number the customer released at the carrier is unlinked and the customer is told.
- Jitter, per-connection timeouts, and a circuit breaker so one slow carrier cannot stall the job.

### 6.7 Disconnect / revoke
`DELETE /api/v2/carrier-connections/:id`:
1. Detach our application from their numbers (best effort).
2. Delete our application on their account (best effort).
3. Wipe `authTokenEnc` and set `status = revoked` and `revokedAt`.
4. Unlink the numbers (rows kept for call history, `connectionId` set to null).
5. Write an audit entry.

Calls already in progress finish normally. We also tell the customer to rotate their token at the carrier.

## 7. API routing table (all under `/api/v2`, authenticated, `json.data` envelope)

| Method & path | Purpose | Limiter |
|---|---|---|
| `GET /carrier-connections` | list my connections (masked) | read |
| `POST /carrier-connections` | connect + validate | 5/h/user |
| `POST /carrier-connections/:id/rotate` | replace the token (validate first, then swap) | 5/h/user |
| `POST /carrier-connections/:id/sync` | refresh the number list | 10/h/user |
| `GET /carrier-connections/:id/numbers` | numbers on the account + link state | read |
| `POST /carrier-connections/:id/numbers` | link a number → agent | mutating |
| `DELETE /carrier-connections/:id/numbers/:numberId` | unlink | mutating |
| `DELETE /carrier-connections/:id` | revoke | mutating |
| `POST /webhooks/vobiz/c/:connectionId/answer\|hangup\|status` | carrier webhooks (XML replies) | webhook limiter |

Every query uses the compound filter `{ id, userId }`, and admin access goes through `adminRoutes.ts` only.

## 8. Security threat model

| Threat | Control |
|---|---|
| Token theft from our DB | AES encryption at rest (`EncryptionService`). The token never appears in responses or logs (logger redaction of `authToken*`). Recommend connecting a sub-account. One-click revoke plus rotate. |
| Token leakage in transit | HTTPS only. The token is accepted only in the POST body, never in a query string. |
| Webhook spoofing | Per-connection HMAC, timing-safe, replay window, fail-closed. An unknown or revoked connection gets 403 plus XML hangup. |
| Number hijacking (linking someone else's number) | Live ownership proof from the carrier, the `PhoneNumber.phoneNumber` unique constraint, the `(provider, authId)` unique constraint, and the per-connection number check on every webhook. |
| Cross-tenant reads | The `{ id, userId }` filter everywhere, plus IDOR tests for every new route. |
| Toll fraud / abuse of their wallet through us | Destination allow-list (India), per-day spend cap, max call duration, plan concurrency cap, outbound rate limit. |
| Brute-forcing credentials through the connect endpoint | 5/h/user plus the global IP limiter. Failed validations are logged with the IP. |
| Enumeration ("is this account connected?") | Neutral error message that names no workspace. |
| Compliance (DND, consent, hours) | Our existing guards still run, because the carrier being theirs does not remove our duty as the platform placing the call. Recording consent notice unchanged. |
| SSRF | The carrier base URL is fixed in config; users never supply URLs here. |

## 9. Billing and plan model

- **Carrier costs** (number rental, per-minute telephony, KYC): billed by Vobiz to the customer. Claritiy never touches that money.
- **Claritiy charges** for AI minutes and the plan, exactly as today (`MinutesService.debit`, `Math.max(1, ceil(seconds/60))`, idempotent).
- **The plan's "1 number" entitlement** becomes "**N connected numbers**" (owner decision, section 12). Plans still gate concurrency, agents, KB and features.
- The pricing page and Terms must state clearly that telephony is billed by the carrier.

## 10. User experience

Wizard ("Connect your phone line"), 4 steps, each with a "?" help mark (the existing `HelpMark`):
1. **Create your carrier account.** A button opens the carrier signup in a new tab, with a checklist: sign up → finish KYC (about 2 min: Aadhaar + PAN for individuals, PAN + GST for companies) → add balance → buy a number.
2. **Paste your keys.** Auth ID + Auth Token, a "Where do I find these?" help dialog with a screenshot, and the tip "Create a sub-account and use its keys."
3. **Pick numbers.** The synced list; tick the numbers to use.
4. **Assign agents.** A dropdown per number, then a "Make a test call" button.

Health is visible on the Phone Numbers page: connection status, carrier balance, last check, and a "Reconnect" button when the keys stop working.

**White-label conflict (owner decision needed):** CLAUDE.md says the UI must never show "Vobiz" or "Plivo". BYOC cannot work without telling the customer *where* to sign up. Proposal: an explicit, documented exception for the connect wizard only (the carrier name and signup link), while everything else stays neutral.

## 11. Removing managed KYC and number purchase (strangler plan)

The removal is **phased**, because a live client (managed number, sub-account SA_43FV0VSP) is mid-flow and BYOC does not exist yet. Ripping the managed path out first would leave customers with no way to get a number at all.

| Phase | What ships | Flag / state | Exit criteria |
|---|---|---|---|
| **P0** | This design approved; Vobiz answers the **(confirm)** items | none | owner sign-off |
| **P1** | Data model, `CarrierConnectionService`, resolver, per-connection webhooks, wizard, all behind a flag | `BYOC_ENABLED=false` (on for test accounts only) | full tests + a real test call on a test Vobiz account |
| **P2** | BYOC on for everyone. New customers see **only** the BYOC wizard: the KYC and purchase UI is hidden, and the server refuses new managed purchases and KYC starts with a dialog that redirects to the wizard | `MANAGED_NUMBERS_NEW=false` | 2 weeks without BYOC incidents |
| **P3** | Existing managed customers are migrated: guided "move to your own carrier account" (number port or a new number), each confirmed with the customer | per-customer | zero managed numbers left |
| **P4** | Delete the managed code per CLAUDE.md §9, in separate revertable PRs: KYC routes/services/UI, purchase routes, `VobizSubAccountService`, KYC polls, inventory services, managed webhooks (**last**, only once no managed numbers remain) | — | `BACKEND_UNUSED_REPORT.md` updated |
| **P5** | Data clean-up under DPDP: delete the stored KYC documents/data of customers who moved, keeping the legally required billing records | — | written retention note in `COMPLIANCE_NOTES.md` |

Until P2, the first client stays on the managed path. Their open items (main-account KYC inheritance, the negative Claritiy wallet) are owner actions with Vobiz.

## 12. Decisions needed from the owner

1. Approve this design (P0) and the start of P1.
2. White-label exception for the connect wizard (section 10).
3. Number entitlement under BYOC: how many connected numbers per plan?
4. The first client: migrate them to their own Vobiz account in P3 (recommended), or keep them managed with business KYC?
5. Questions to send Vobiz: (a) the list-numbers endpoint; (b) is the webhook signature on a sub-account made with the sub-account's token; (c) any rate limits per account; (d) can a customer create a sub-account with its own keys from their console; (e) any partner/referral programme for platforms sending them customers.

## 13. Plivo later (same model)

Same `CarrierConnection` with `provider: "plivo"`. Differences to handle: the account must be in Plivo's India data region; "both legs must originate and terminate in India" means our media endpoint must also be served from India for SIP (not needed for API + Stream, but confirm); the compliance API has a callback.

## 14. Operations

- **Keep-alive** (built 2026-12-18): the server pings its own `/live` every 5 minutes, so a free Render instance does not go to sleep. On a paid plan it is harmless. Add an external monitor (UptimeRobot, 5 min, `/live`) as a second signal and as downtime alerting. See `RUNBOOK.md`.
- Hosting for BYOC production: Render Starter at minimum (a voice call needs an always-on instance; free instances can restart at any time), Supabase Pro (backups, no pausing), Vercel Pro (commercial use, no pausing). Realistic minimum: about $70/month.
- Alerts: connection invalid, carrier 402 spikes, webhook signature failures (possible attack), link-job failures. All go through the existing owner alert path.
- Runbook additions: rotating a customer's token, a customer reports "calls not arriving" (check connection status → number attached → application URLs), revoking a compromised connection.

## 15. Test plan (all against production code, guarded test DB)

- Connect: valid keys, invalid keys (401), carrier timeout, duplicate account across tenants, rate limit, token never in the response or logs.
- Link: number not on the account (refused), another tenant's agent (refused), duplicate number, attach failure then retry job.
- Webhooks: valid signature, forged signature, other connection's token, replayed request, revoked connection, number not on the connection: each fail-closed with an XML reply.
- Outbound: BYOC creds used for BYOC numbers and master creds for managed ones (resolver test), spoofed caller ID refused, 402 → dialog + batch paused.
- Health job: balance warning de-dupe, a 401 marks the connection invalid, a released number is unlinked.
- Revoke: token wiped, numbers unlinked, history kept.
- E2E (Playwright): the wizard happy path with a simulated carrier, plus the error dialogs.
- Manual (owner): one real inbound and one real outbound call on a test Vobiz account, which cannot be verified here.
