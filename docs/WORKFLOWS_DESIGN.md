# Workflows: the AI employee (Enterprise)

Owner request 2026-12-24. A third way to build an agent, next to Single prompt and Conversational: a
**Workflow** runs a department's whole process from start to end, in several directions at once, the
way an employee would. Real estate: call the lead, send the location, photos and videos, follow up,
send other properties. Collections: send each debtor their own payment link, remind, call, stop when
paid. HR: a candidate calls back for an update; the agent looks up their status and answers.

Owner decisions (2026-12-24):
- Triggers: all of them (incoming call, contact list, event from the customer's system, schedule).
- Apps in the first release: WhatsApp + email, payment links, Google Sheets & Calendar, any app by
  API/webhook. Always the customer's own accounts and credentials.
- One workflow per account, Enterprise plan only.
- Runs automatically, inside rules the customer sets, plus hard platform limits.

## How a customer builds one
1. **Describe it** step by step in plain words. The AI turns the description into a draft workflow
   (steps, branches, waits, messages). Nothing runs yet.
2. **Edit** every step on a canvas: texts, what the agent says, which template, waits, branches.
3. **Connect apps** with their own credentials (stored encrypted, never shown again, each with a
   "Test connection" button).
4. **Set rules**: calling hours, days, how often a person may be contacted, when to stop.
5. **Test** with their own number, then **switch on**. Every action is logged per person.

## Building blocks (steps)
| Step | Does | Uses |
|---|---|---|
| Start | Incoming call, list/CSV, event (signed URL), schedule | — |
| Call | Calls the person with one of the account's voice agents and a goal for this call; the outcome (answered, summary, extracted fields, result label) becomes data for the next steps | existing call pipeline, minutes, numbers |
| WhatsApp | Approved template from the customer's own WhatsApp Business number; links to photos, videos, Google Maps | existing WhatsApp service and consent rules |
| Email | From the customer's own mailbox (SMTP: Gmail/Outlook app password or any SMTP) | new |
| Payment link | Unique link from the customer's own Razorpay account; a later step can wait until it is paid | new |
| Google Sheets | Look up, add or update a row (service-account key the customer shares the sheet with) | new |
| Calendar | Book a slot | existing calendar engine |
| Any app | HTTP request to any API (CRM, HR system, n8n, Zapier, Make) with the customer's key | existing hardened request runner (SSRF-blocked) |
| Wait | A time (e.g. 2 days) or until something happens (paid, replied), with a time-out branch | engine |
| Decide | Branch on data (equals, contains, more/less than, empty) or let the AI decide between named options | engine, text model |
| Notify team | In-app alert/email to the business | existing notifications |
| End | Ends this person's run with an outcome | engine |

A step may have several next steps: they run in parallel ("multi-direction").

## Safety limits (platform, not editable)
- Opt-out always wins: STOP on WhatsApp, "do not call" on a call, unsubscribe in email; the run stops
  that channel for that person.
- WhatsApp: approved templates only; opt-in must exist (given on a call, or attested by the business
  for the list/event with a source), the existing 5-per-person-per-day cap.
- Calls: plan concurrency and minutes, the account's numbers only, Indian mobiles (same as campaigns).
  A calling window is always set (default 09:00–21:00 IST, collections template 08:00–19:00 per RBI
  recovery-agent guidance); the customer may narrow or move it, not remove it.
- Per person: at most 3 calls a day and 10 actions a day across channels (customer can set lower).
- Payment links: amount and currency come from the customer's data, never from the person; links
  expire; no card data ever passes through Claritiy.
- Every step has a time-out and retries with back-off; a failing app is reported, not retried forever.
- Debt is never disclosed to anyone but the person (calls confirm identity first; template guidance).

## Data (additive migration)
`workflows` (one per account), `workflow_connections` (encrypted credentials), `workflow_runs` (one
per person and branch, with the next time to act), `workflow_events` (the activity log),
`workflow_opt_outs` (email / call opt-outs per address).

## Delivery stages (each merged and shipped)
1. Engine, data, connections (email, payment links, Sheets, any app, WhatsApp), rules, list and event
   triggers, activity log, Enterprise gate, tests.
2. Call step, incoming-call and schedule triggers.
3. AI builder (description → draft), ready-made examples (real estate, collections, HR).
4. Screens: builder canvas, connections, rules, test run, runs and activity log; browser tests.
5. Docs, compliance notes, help topics.

Not in the first release (later, on request): WhatsApp media-header templates and free-form media
inside the 24-hour reply window, Gmail/Outlook sign-in (OAuth) instead of an app password, Razorpay
webhooks (status is polled instead), SMS.

## Status (2026-12-24)
- Stages 1-5 built on feat/workflows-engine: engine, connections, all four triggers, AI builder and templates, dashboard page, docs. Tests: npm run test:workflows (22), Frontend/e2e/workflows.spec.ts (6).
- Still v2 (not built): WhatsApp media headers (photos/videos/locations go as links today), Gmail/Outlook sign-in instead of SMTP app passwords, Razorpay webhooks instead of polling for "until paid", SMS.
