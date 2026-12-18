# Bolna vs Claritiy Voice: what our dashboard is missing

Researched 2026-12-18 from Bolna's public site and docs (bolna.ai, bolna.ai/pricing, bolna.ai/docs: agent tabs, call history, reports, batches, telephony, enterprise, security). Their dashboard itself (platform.bolna.ai) needs an account and was not opened; section 9 uses the dashboard screenshots published in their docs instead. "Ours" was checked in our code on the same day.

Priority: **P1** = expected by business buyers or blocks sales; **P2** = strong differentiator; **P3** = nice to have.

## 1. Agent builder

| # | Bolna has | Ours today | Priority |
|---|---|---|---|
| 1 | Real versions: save as new version, "Make live", view, rename, delete; test-call any version; inbound always uses the live one | "Prompt Version History" is a placeholder ("Version 1 (Current) · No past snapshots saved in DB yet") | P1 |
| 2 | A/B test 2–4 agent versions across a batch by percentage | None | P2 |
| 3 | Choice of the speech stack: LLM (OpenAI, Anthropic, Azure, Groq, custom), 12 transcribers (Deepgram, AssemblyAI, Sarvam, Google, ...), 4 voice providers (ElevenLabs, Cartesia, Azure, Sarvam), plus Gemini Live / OpenAI Realtime; bring your own provider keys | Gemini Live only, fixed voice list | P2 |
| 4 | Voice cloning and importing ElevenLabs/Cartesia voices; voice picker with search, gender filter and preview | No cloning (one template prompt even claims "native voice cloning", see §8) | P2 |
| 5 | Pronunciation dictionary (CSV/JSON import) | None | P2 |
| 6 | Engine numbers in the UI: endpointing ms, linear delay, words before an interruption, "are you still there?" message after N s, hang up on silence after N s, total call timeout, final message | Partly (call settings exist); no endpointing/delay controls, no "still there?" prompt found | P2 |
| 7 | Ambient office/call-centre sound, noise-cancellation level | None | P3 |
| 8 | Auto-reschedule: the caller asks for a call-back and it is booked within 14 days | Call-back notification only | P2 |
| 9 | Agent JSON import/export; "Auto Build" from a description or uploaded SOP | Duplicate agent + 17 templates + Prompt Coach; no import/export, no build-from-SOP | P3 |
| 10 | 11+ Indian languages with a per-agent switching rule (auto / on request / locked) | 7 languages, automatic detection | P2 |

## 2. Calls, monitoring and reports

| # | Bolna has | Ours today | Priority |
|---|---|---|---|
| 11 | Per-call debug page: per-provider latency, execution log, raw JSON payload, the agent snapshot used | Transcript, recording, summary, outcome; no latency timeline or raw payload | P1 |
| 12 | Per-call cost breakdown (itemised, "No charge" on busy/no-answer) | Minutes used only | P2 |
| 13 | Call history filters by version, batch, hangup-by, termination reason, voicemail, provider; per-call rating | Fewer filters; no hangup-by / termination reason filter | P2 |
| 14 | Report generator: background CSV per agent (up to 366 days), batch or campaign, shared across the team | CSV export on some pages | P2 |
| 15 | "Self-improving agents": failed-call reasons, suggested prompt fixes, test and publish | AI Quality Assurance (scores, flags); no suggest → test → publish loop | P2 |

## 3. Telephony

| # | Bolna has | Ours today | Priority |
|---|---|---|---|
| 16 | Carriers: Twilio, Plivo, Exotel, Vobiz, and SIP trunks (Airtel, Telnyx, Acefone) with gateways and IP ACLs | Vobiz and Plivo (own account) only | P1 (SIP/Exotel/Airtel matter to Indian enterprises) |
| 17 | Inbound: caller lookup database (CSV, Google Sheet, API), blocklist by number or prefix, spam prevention, IVR | Inbound agent per number; no caller database or blocklist | P1 |
| 18 | Truecaller verified caller ID; regulated 140/160-series numbers with DLT | None | P2 |
| 19 | WhatsApp voice calls answered by the agent | WhatsApp messages only | P3 |
| 20 | Web call SDK and embeddable widget so a business puts the agent on its own site | Our site chat is for our own website only | P2 |

## 4. Campaigns

| # | Bolna has | Ours today | Priority |
|---|---|---|---|
| 21 | Workflows: multi-step journeys mixing calls, WhatsApp, API calls, waits and retries, with per-step reports | Single-step batches (with retries, calling hours, opt-outs) | P2 |
| 22 | Per-batch status webhook; retry with "prioritise retries" | Account-level webhooks | P3 |

## 5. Developers and integrations

| # | Bolna has | Ours today | Priority |
|---|---|---|---|
| 23 | Full public API reference (agents, calls, numbers, batches, KB, sub-accounts, SIP), SDKs (Python/JS), CLI, MCP server, llms.txt | API keys + a Docs page; no SDKs, CLI or MCP | P2 |
| 24 | Public status page and changelog | None | P1 (cheap, builds trust) |
| 25 | Zapier, Make, n8n node, Google Sheets, Cal.com, AiSensy | Google Calendar, WhatsApp, webhooks/functions | P2 |

## 6. Accounts and enterprise

| # | Bolna has | Ours today | Priority |
|---|---|---|---|
| 26 | Sub-accounts (separate wallet, agents, numbers, keys) for agencies | None (white-label is missing at Bolna too: an opening for us) | P2 |
| 27 | Pay-as-you-go wallet from $10, pilot packs, volume enterprise pricing, concurrency tier shown | Fixed one-time packs | P2 |
| 28 | Data residency (India or US region), on-prem (Docker/Kubernetes), AWS Marketplace | One region, cloud only | P3 |
| 29 | ISO 27001 and DPDP badges, "A+" VAPT report on request | Security page; no certificate or pen-test report | P1 for enterprise deals (never claim one we do not hold) |
| 30 | Trust: customer logos, case studies, usage numbers, YC launch | None yet | P1 for sales |
| 31 | Support: Slack community, WhatsApp group, account manager on pilots | Email/contact form | P2 |
| — | SSO, 2FA, customer-visible audit log | Not at Bolna either; we have none (audit log tab was removed) | P2: buyers still ask |

## 7. Where we are already ahead (keep and say so)

- Webhooks to customers are HMAC-signed; Bolna's security doc says theirs are not.
- TRAI calling hours, DND/opt-out list and recording-consent notice built in; Bolna has calling-hour guardrails but no consent or DND page.
- Test Lab (practice callers with pass/fail) and Prompt Coach.
- Help marks on every editor feature and a product tour.
- Four team roles (admin, developer, analyst, viewer) vs Bolna's two.
- GST invoices; billing per started minute only on answered calls.

## 8. Defect found while checking

- The onboarding-guide agent template (Frontend/src/app/App.tsx, about line 655) tells callers about a "14-day free trial", "native voice cloning" and "retell phone number assignment". None of that exists. Fix the template text.

## 9. Screens, content, UI and UX, side by side

Sources. Bolna: the 61 dashboard screenshots embedded in their docs (Agent Studio tabs, Call History, Debugging, Batches, Upload Batch, Analytics, Reports, Tools). Ours: dashboard proof screenshots (docs/proof/demo-calls-1440.png, demo-batch-1440.png, demo-analytics-1440.png, agents-desktop-1440.png, dashboard-tour-1440.png, help-marks/prompt-editor-marks-1440.png). The text and formats in them were checked against the current code on 2026-12-18.

### 9.1 What Bolna's screens do well

1. **Money is always in view.**
   - The top bar on every page shows wallet balance, minutes left and a "+" to top up.
   - Each agent shows "Cost per min $0.060", with a coloured bar split into agent, telephony and platform cost.
2. **One screen for agents.** The agent list sits on the left, with search, Import and New Agent. The selected agent opens on the right. Switching agents takes one click and no page change.
3. **Seven flat tabs, one sticky footer.**
   - Tabs: Agent, Intelligence, Languages, Calling, Engine, Tools, Extractions.
   - Every tab ends in the same footer: "Updated 25 days ago", Save agent, Get a call from agent.
4. **Variables panel next to the prompt.**
   - You fill in sample values for {{candidate_name}} and the rest, import or export them as JSON, and set a timezone.
   - Variables show as chips inside the prompt, and the prompt shows its size ("5,149 tokens").
5. **Every number is a slider with an exact box and an info icon.** Examples: endpointing 150 ms, linear delay 250 ms, words to wait before interrupting, hang up after 13 s of silence, total call timeout 820 s.
6. **Tools are cards with "+ Add".** Calendar availability, Book appointment, Transfer call and Web search. A custom tool is written by hand or generated from a cURL command.
7. **Call History is a KPI strip over a dense table.**
   - Tiles: total calls, total cost, total duration, average cost, average duration.
   - Filters: status, call type, voicemail, provider, batch, date range.
   - Columns: call ID (copy button), number, type, duration, hang-up by, batch, start time, cost, status, recording and transcript, debug, rating.
   - Controls: rows per page and page arrows; Refresh, Stop queued calls and Download records.
8. **Every call has a debug page.**
   - A waveform player with speed control.
   - Status chips (type, status, webhook delivery), batch, start time, who hung up, end reason.
   - Tabs: Summary, Transcript, Extraction, Execution logs, Raw payload, Agent snapshot.
   - Download recording and Rate call buttons.
9. **The batch upload explains itself.**
   - It states the CSV must have a contact_number column and that variables are extra columns.
   - It offers a sample CSV and drag-and-drop.
   - A Run now / Schedule switch, auto-retry, a webhook URL and an A/B versions toggle follow.
   - Each row of the batch list has Run now, Stop, Download, Delete and Call log.
10. **Analytics a manager can act on:**
    - a call funnel: dialled, connected, person on the line, two-way talk, qualified (30 s or more);
    - best time to call;
    - call outcomes;
    - average duration.
11. **One look throughout.** One blue for every main button, white cards with thin borders, the same control heights everywhere. Plain, dense and calm.

### 9.2 What our screens show today

- **Three main-button colours.** The active menu item is orange, "Create an Agent" and "Publish" are indigo, "New campaign" is black. Buyers read this as unfinished.
- **No minutes or balance in the top bar.** It holds only the page title, Tour and the bell. Minutes left are only in Billing and Settings.
- **The Agents page repeats its title.** "Agents" (top bar), "All Agents" (left panel) and "All Agents" (table) all show at once. The left panel holds one folder and uses about 220 px.
- **Row actions wrap.** Call, Edit Studio and Export sit on one line and the delete icon drops to a second line.
- **The empty state is weak.** It is grey text: "No agents found in workspace. Click Create an Agent above to build one." There are no template cards and no "start from a template" button.
- **Agent editor (three panes).**
  - Strong: help marks on every control, Prompt Coach, and Test Audio, Test LLM and Test Lab.
  - The middle column is 11 closed accordions, so no setting is visible without a click.
  - The "Environment" chip next to the name is a fixed label with no meaning (SinglePromptStudio.tsx line 1732).
  - The industry picker shows only "Other", with no visible label.
  - Save and Publish show no version or "last saved" time.
  - There is no variables panel and no prompt size.
  - The prompt box is plain monospace with no variable highlighting.
- **Call History.**
  - At 1440 px the time cell wraps to four lines ("Nov 20, 2026, 6:53 PM GMT+5:30") and duration to three ("1m 35s (2m billed)").
  - So each row is about 100 px tall and about 6 calls fit on screen, against about 15 on Bolna.
  - There is no KPI strip, no copyable call ID, no hang-up-by, no rating and no page-size control.
  - The search box is beige; the other filters are white.
- **Batch Calls.** The KPI tiles and progress bars are clean. Missing: Run now, Stop and Download per row, and a sample CSV link on the page.
- **Analytics.**
  - Present: four tiles, a daily bar chart and the inbound/outbound split.
  - Missing: the funnel, best time to call and outcomes by result.
  - **False content:** the subtitle still promises "AI sentiment analysis", which was removed earlier (DashAnalytics.tsx line 96).
  - Two lines in one card are monospace while the rest is not.
- **Navigation.**
  - 16 items in 5 groups, always open, and groups cannot collapse.
  - There is no user card (name, plan) at the bottom.
  - The red Sign Out button is the strongest colour on the screen.
- **Where we look better:** an 11-step guided tour, help marks on every control, plain-language copy, Indian time on every time stamp, and billed minutes shown honestly on each call.

### 9.3 UI and UX gaps, in order

| # | Gap | Pri | Size |
|---|-----|-----|------|
| U1 | Remove "AI sentiment analysis" from the Analytics subtitle (false claim) | P1 | tiny |
| U2 | Remove the meaningless "Environment" chip; give the industry picker a visible label | P1 | tiny |
| U3 | One main-button colour across the app; the active menu item uses the same colour | P1 | small |
| U4 | Minutes left and "Buy minutes" in the top bar of every page | P1 | small |
| U5 | Call History: one-line time ("20 Nov, 6:53 pm") and duration ("1:35 · 2 min"), copyable call ID, KPI strip (calls, minutes, average duration, connect rate), page-size control | P1 | medium |
| U6 | Call detail: player with speed, who hung up, end reason, webhook delivery, and an "agent snapshot" tab (which prompt version ran) | P1 | medium |
| U7 | Agent editor: sticky footer ("Saved 2 min ago", Save, Call me); settings visible without opening each accordion | P1 | medium |
| U8 | Agents page: drop the one-folder panel or make it list-plus-editor; fix the action wrap; empty state with three template cards | P2 | medium |
| U9 | Variables panel with sample values, highlighted {{variables}} in the prompt, and prompt size | P2 | medium |
| U10 | Batch: CSV rules box, sample CSV link, Run now / Schedule switch, Stop and Download on each row | P2 | small |
| U11 | Analytics: call funnel and best time to call | P2 | medium |
| U12 | Sidebar: collapsible groups, a user card with plan, a quieter Sign Out | P3 | small |

## Suggested order

0. First, the screen fixes U1 to U7 (section 9.3): two of them remove false or meaningless text, and the rest make every page look like one product.
1. Quick trust wins: status page, changelog, real agent versions (#1), call debug view with latency (#11), customer logos/case studies once permitted (#30).
2. Telephony breadth for Indian enterprises: SIP trunk + Exotel/Airtel (#16), inbound blocklist and caller database (#17).
3. Voice quality controls: engine numbers (#6), pronunciation (#5), more Indian languages (#10), then voice choice/cloning (#3, #4).
4. Growth: web widget (#20), Zapier/Make/n8n/Sheets (#25), workflows (#21), sub-accounts (#26).
