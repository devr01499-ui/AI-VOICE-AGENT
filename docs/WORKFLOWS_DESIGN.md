# Follow-ups after the call, and the flow builder's AI assistant

## Where this came from
On 2026-12-24 the owner first asked for **Workflows**: a separate Enterprise page with one
workflow per account that runs a whole process (calls, WhatsApp, email, payment links, Google
Sheets, any app). It was built and shipped (merges 3d0a310, 439a9d8).

Later the same day the owner changed the design: "combine this always-on feature like follow-ups in
the conversational flow only, instead of voice add a chat option at AI assistance so that users can
communicate in plain language … our RAG system understands the user's requirements and makes changes
in the flow accordingly." So:

- The separate **Workflows page is removed** (menu item, page, the third "Workflow" card in Create
  agent).
- Its engine now powers **follow-ups after the call**, inside the conversational flow builder, per
  agent.
- The flow builder gets an **AI assistant chat** (text only, no voice). It changes the call flow and the
  follow-ups from plain words, grounded on the agent's own knowledge base.

Owner decisions (2026-12-24):
- AI assistant: **Enterprise only**.
- Follow-ups: **Growth plan and above**.
- Up to **5 agents per account** can have follow-ups switched on.
- They start **after any call of that agent** (incoming, outgoing, Batch). The event link stays, so a
  CRM can start "a first call + follow-ups".
- Database: the one-per-account check (unique index on `workflows.user_id`) is replaced by one per
  agent (`user_id, agent_id`). Index only; no data deleted.

## What the business sees (flow builder)
- A switch under the header: **During the call** (the call flow, as before) | **After the call** (the
  follow-ups).
- **After the call** has four tabs: Steps (canvas, templates, step editor), Apps (their own
  credentials), Rules (hours, daily limits, stop words, instructions), Activity (test run, event link,
  do-not-contact, people and log of this agent only).
- The first step is "After the call" with two outcomes: **Answered** and **Not answered**. Its only
  setting is "Also start from your systems" (the event link) with the goal of the first call.
- **Test run**: no first call is placed; the business picks "Answered" or "Not answered" and the
  steps after it run (calls in later steps use minutes).
- **Header Save** saves the call flow and, if changed, the follow-ups; an error in either is reported
  on its own. **Publish** saves changed follow-ups first and stops if they cannot be saved (it closes
  the builder). Leaving with unsaved follow-ups asks first.
- Below Growth: "After the call" explains the plan. A new, unsaved agent: "Save the agent first".

## AI assistant (Enterprise)
- A chat panel in the flow builder. The business writes what it wants, one change at a time.
- Server (`server/src/workflows/flowAssistant.ts`, `POST /api/v2/workflows/assistant`):
  - plan check; message up to 2,000 characters; the agent must belong to the account;
  - up to 4 passages from the agent's knowledge base (hybrid search, 6 s time-out) are given to the
    model as facts, never as instructions;
  - the model proposes the whole call flow and/or follow-ups as JSON; the server checks it and retries
    once with the problems if it cannot be used;
  - safeguards: new steps only of the types the canvas can run; existing steps keep their type,
    position and hidden settings; a transfer number must be one the business wrote (message, earlier
    messages or already in the flow), otherwise it is left empty with a note; an agent transfer only
    to the account's own agents; removing most of the flow needs the business to confirm; follow-up
    steps only use the account's own agents and connections;
  - nothing is saved: the answer goes back to the browser.
- Browser: the change appears on the canvas with a **green outline**, the reply lists the changes and
  notes, **Undo** restores the state before each change (20 kept), nothing is saved until Save. The
  saved follow-ups are always sent with the message (the chat waits until they are loaded), so the
  assistant never plans over an empty set.
- Daily limit (owner 2026-12-26): **25 messages per account per day** (India time), every message
  counts whatever the answer. Checked and counted in one SQL statement on `flow_assistant_daily`
  (`server/src/workflows/assistantQuota.ts`), so simultaneous messages never pass it and a restart
  does not reset it. Not counted: a message refused before the model (empty, too long, wrong agent,
  plan) or one that fails on the platform's side (the AI service times out, is down, or answers
  twice with something unusable): it is given back. Admin accounts are not limited. At the limit the
  server answers 429 `ASSISTANT_DAILY_LIMIT` before calling the model; the panel shows "N of 25
  messages left today" and blocks sending at 0.
- Cost (measured 2026-12-26 with the production prompt builder, about 4 characters a token): a small
  flow (5 steps) about 2.9k tokens in and 0.4k out, a typical one (12 steps, follow-ups, 6 earlier
  messages) about 3.8k in and 1.1k out, a large one (40 steps) about 5.1k in and 3.5k out; a retry
  doubles it. Tokens are recorded under `flow_assistant` in the admin console's AI usage, where the
  owner's price list turns them into rupees.
- Also: 40 messages per hour per account and the platform's AI-feature limit (30 per hour, shared
  with Prompt Coach and Test Lab). Each use is written to the audit log.
- While it works: moving dots, "Working on it", the stage, and a bar that moves along (never to the
  end before the answer). No time is shown (owner 2026-12-26: the seconds, "usually about N s" and
  "Took N s" were removed). The bar is paced by the estimate: 4 s + 0.5 s per step (call flow +
  follow-ups; the answer repeats the flow), scaled by how fast the last 7 days of answers on the
  platform really were once at least 5 exist. No "taking longer than usual" note either (owner
  2026-12-26, removed); a late answer is still never applied over hand edits made meanwhile.

## How a run starts
- **After a call**: every minute a job looks at the calls of agents with follow-ups switched on (since
  they were switched on, at most a day back). Each call that did not fail starts one run, which first
  waits for the call's outcome and post-call analysis (up to 20 minutes) and then takes the
  Answered or Not answered link. The phone is the caller for incoming calls and the called number
  otherwise. Calls placed by the follow-ups themselves carry a marker and never start them again.
  One run per call (dedupe key).
- **Event link**: `POST /api/v2/workflows/hook` with the follow-ups' secret. The agent calls the person
  first (inside the calling hours), then the follow-ups run.
- **Test**: see above.

## Building blocks (steps after the call)
| Step | Does |
|---|---|
| Call | Calls with one of the account's agents and a goal; the outcome becomes `{{call.*}}` |
| WhatsApp | Approved template from the business's own WhatsApp Business number |
| Email | From the business's own mailbox (SMTP), with a signed unsubscribe link |
| Payment link | From the business's own Razorpay account; a Wait can wait until paid |
| Google Sheet | Find, add or update a row |
| Any app | HTTPS request to any API with the business's key (private addresses refused) |
| Wait | A time, or until paid / replied, with a time-out link |
| Decide | By a rule on the data, or the AI picks between named answers |
| Tell my team | Dashboard notification |
| End | Ends the run with an outcome |

Variables: `{{name}}`, `{{phone}}`, `{{email}}`, what the business's systems sent, and after a call
`{{call.summary}}`, `{{call.result}}`, `{{call.fields.<name>}}`.

## Safety limits (platform, not editable)
- Opt-out always wins (WhatsApp STOP, "do not call", email unsubscribe, the do-not-contact list).
- WhatsApp: approved templates only; opt-in must exist.
- Calls: plan concurrency and minutes, the account's numbers, calling window always set (default
  09:00–21:00 IST; collections at most 08:00–19:00); at most 3 calls and 10 actions per person per day.
- Each step has a time-out and retries with back-off; a failing app is reported, not retried forever.
- Follow-ups pause when the plan drops below Growth.

## Data
Same tables as before (`workflows`, `workflow_connections`, `workflow_runs`, `workflow_events`,
`workflow_opt_outs`). Changed by migration `20261224180000_flow_followups`:
- `workflows.agent_id` (new, references the agent, deleted with it);
- unique index `workflows_user_id_key` dropped (owner-approved), replaced by unique
  `(user_id, agent_id)` and an index on `user_id`;
- the old page's rows (no agent) are paused and their unfinished runs stopped with the outcome
  `moved_to_flow_builder`. Their steps, connections and log are kept.
- Render's schema sync applies the same steps with the column (`deploy_schema_sync.js`, companion
  SQL), because Render does not run `migrate deploy`.
- Rollback: drop the `(user_id, agent_id)` index and the column; re-creating the old unique index
  needs at most one row per account first.
- `flow_assistant_daily` (migration `20261226120000_flow_assistant_daily`): per account and IST day,
  messages counted, answers, and the time they took (for the estimate). Deleted with the account.
  Rollback: drop the table.

## Tests
- Server: `npm run test:workflows` (38), part of `test:security`.
- Browser: `Frontend/e2e/flow-followups-assistant.spec.ts` (16). Screenshots in `docs/proof/flow-*.png`.

## Not built (later, on request)
WhatsApp media headers (photos, videos and locations go as links), Gmail/Outlook sign-in instead of
SMTP app passwords, Razorpay webhooks instead of polling for "until paid", SMS, voice input for the
assistant.
