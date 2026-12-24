# Compliance notes

Conservative choices made in code, and items a qualified professional (CA / lawyer) must confirm. This is not legal advice.

## Payments, GST invoices (Phase 6, B13)
- **Seller GSTIN.** Invoices print the company GSTIN only from the `COMPANY_GSTIN` environment variable.
  - The old code printed a hard-coded GSTIN (`27AAACC…`) on every invoice when that variable was missing. That GSTIN is not known to be ours, so printing it would make the invoice a false tax document.
  - Without `COMPANY_GSTIN` the document is now titled "PAYMENT RECEIPT", not "TAX INVOICE".
  - **Owner:** set `COMPANY_GSTIN` on Render once GST registration exists. Check whether invoices already issued carried the wrong GSTIN; they may need credit notes or re-issue (ask your CA).
- **Invoice numbering.** New numbers are consecutive per Indian financial year (April–March, IST), for example `CLR-FY26-27-0001`, because GST rule 46 requires a unique consecutive serial per financial year.
  - Older invoices keep their `CLR-YYYY-NNNN` numbers.
  - A database lock prevents two purchases from getting the same number.
- **CGST/SGST vs IGST.** The invoice shows:
  - CGST 9% + SGST 9% when the supplier and customer GSTINs are in the same state;
  - IGST 18% when they are in different states;
  - "GST 18%" when the customer has no GSTIN (B2C, state unknown).
  - **CA to confirm:** the place-of-supply rule for B2C customers (we do not collect a billing address or state), and whether we should collect one.
- **SAC code.** Invoices print SAC 998413. **CA to confirm** the correct SAC for an AI voice-agent SaaS; it may be an IT or online-service code rather than a telecom one.
- **Prices include GST.** The invoice splits the plan price into taxable value + 18% GST. **Owner/CA to confirm** that published plan prices are meant to include GST.
- **Refunds.**
  - Each refund is now recorded once; the old webhook counted every refund twice.
  - Partial refunds show as `partially_refunded`.
  - Credit notes are not generated yet. **CA to confirm** whether refunded invoices need credit notes; this is logged for a later phase.

## Admin invoicing: proforma and tax invoices (2026-12-02, docs/INVOICING.md) — CA review needed
What the system does:
- **Proforma.** A proforma (PI- series) says "This is a proforma invoice, not a tax invoice". It is a payment request, not a GST document.
- **Tax invoice.** It is issued only when the payment is received:
  - online, through Razorpay's signed webhook, with the amount checked;
  - offline, recorded by owner, admin or finance staff, with a reference and an audit entry.
- **Numbering.** One consecutive series per financial year (CLR-FY…) covers website purchases and proforma payments together (rule 46).
- **GST maths.** Amounts include 18 % GST. The taxable value is worked back from the total.
- **CGST/SGST or IGST.** Decided from the seller's state against the place of supply. The place of supply is the buyer's GSTIN state, otherwise the state chosen on the form. A CRM approval with no address on record uses the supplier's state (IGST Act s.12(2)(b)).
- **Printed fields.** The supplier's legal name, address and GSTIN; the buyer's name, address, GSTIN (or "Unregistered") and place of supply; "Reverse charge: No"; SAC per line; taxable value, tax and total; the amount in words.
- **Not GST-registered (current state, owner 2026-12-02).** With no seller GSTIN, no GST is charged or shown on proformas, invoices or website-purchase invoices (CGST Act s.32: only a registered person may collect tax). The document is titled "Invoice" and says "The supplier is not registered under GST, so no GST is charged".
  - **CA check:** invoices issued before this change printed an 18 % GST split without a GSTIN. Ask the CA whether they need correcting.
  - **Watch the threshold:** registration is mandatory above the aggregate-turnover threshold for services (₹20 lakh in most states), and for some supplies regardless of turnover (e.g. inter-state supplies of some services). The CA should confirm whether inter-state online sales oblige registration now.
  - **On registration:** enter the GSTIN in Seller details. Everything switches to GST automatically.

Please confirm with the CA:
1. **SAC code.** The default is 998413, inherited from the old website invoices. AI voice SaaS may belong under another SAC (e.g. 998314 / 998431). It can be changed in Seller details and per custom line.
2. **Signature.** The tax invoice prints "computer-generated tax invoice" and carries no signature or digital signature. Rule 46 asks for a signature or digital signature of the supplier or an authorised representative.
3. **E-invoicing (IRN/QR).** Not built. It is needed only if aggregate turnover crosses the e-invoice threshold.
4. **Advances.** A proforma paid before the service starts: the tax invoice is issued on receipt (treated as the time of supply for services). Confirm this, or a receipt voucher may be needed instead.
5. **Refunds.** A refund of a proforma-based tax invoice needs a credit note. That is not built yet (docs/INVOICING.md, open items); until then refunds need a manual credit note.
6. **Double payment.** If a customer pays twice (online and by bank), the second payment is flagged for the owner ([ADMIN_ALERT][INVOICING]) and nothing is invoiced for it. The owner decides between a refund and a credit.

## Batch calling (Phase 8, B10)
- **Calling hours: no longer enforced by the platform (owner decision 2026-12-15).** The owner asked to remove the 09:00–21:00 IST batch window so clients abroad can run campaigns in their own working day, and to add calling hours back later. Campaigns now dial at any hour; a campaign that sets its own `startHour`/`endHour` (IST) in `scheduleConfig` is still held to them. The developer switch `ALLOW_OFFHOURS_BATCH_CALLS` is gone. All website, dashboard and assistant text that promised "only 9 am to 9 pm IST" now says the customer must keep to legal calling hours (Terms §7 already places this on the customer).
  - **Risk (flagged, owner accepted):** TRAI still expects commercial calls to Indian numbers only between 9 am and 9 pm IST. Batch import accepts Indian mobiles only, so today every campaign calls Indian numbers: a customer who runs a campaign at night breaks that rule, and the platform no longer stops it. Scheduled single calls (`ScheduledCallService`) keep their 09:00–21:00 window in the call's own time zone; this change covers batch campaigns only.
  - **Recommended follow-up:** per-number hours: Indian numbers 9 am–9 pm IST, foreign numbers 9 am–9 pm in a time zone the client picks per campaign (needs foreign destinations enabled in `OUTBOUND_ALLOWED_COUNTRY_CODES` and in the batch importer, which today accepts `+91[6-9]` mobiles only).
- **Retries.** At most 3 attempts per person per campaign, at least 10 minutes apart.
- **Opt-outs.** Contacts marked opted out are removed from every new campaign and skipped again before each dial; matching is on the normalised number (the old raw-digit match missed `+91…` vs 10-digit forms).
- **Destinations.** Campaigns accept Indian mobile numbers only (no international, landline or premium-rate numbers) — conservative toll-fraud protection. **Owner to decide** whether Indian landlines should be allowed.
- **National DND registry (TRAI NCPR / DLT).** NOT checked by this software. Commercial calling in India generally requires registration as a telemarketer on the DLT platform, a registered 140/160-series or permitted number, and scrubbing against the national preference register. **Owner/lawyer to confirm** the obligations for Claritiy Voice and for its customers before launch, and whether to integrate a DND scrubbing API.
- **Consent.** The customer must confirm consent for every campaign; who confirmed, when, and a hash of the list are stored.

## Call recording (Phase 10, B14)
- **Off by default, per agent.** Recording is switched on per agent ("Record calls" in Call Settings).
- **Notice first.** When on, every call starts with a spoken notice before recording begins (default: "This call is recorded for quality and training purposes."). A custom notice is accepted only if it mentions recording; the notice cannot be switched off while recording is on. **Lawyer to confirm** the wording and whether explicit consent (press a key / say yes) is needed for some uses or callers (DPDP Act, sector rules).
- **Access.** Recordings are played only by the account owner through 5-minute signed links to our server; the carrier link is never shown. Downloads are possible for the owner.
- **Retention.** Recordings are deleted after 90 days by default (`RECORDING_RETENTION_DAYS`), and with the call when a workspace retention period (`dataRetentionDays`) expires. Deletion happens at the carrier first; if the carrier does not confirm, the call is kept and an `[ADMIN_ALERT][DPDP]` log line is written. **Owner/lawyer to confirm** the retention period and add it to the Privacy Policy.
- **Plans.** No plan currently lists recording as a feature, so it is not plan-gated. **Owner to decide** whether recording is a paid feature.

## Marketing claims (Phase 11, launch gate §8)
- **Fixed:** all numeric latency claims ("sub-180ms", "verified 174ms", per-stage 45/65/90 ms timings, competitor latency figures) and "WebRTC" architecture claims were removed from the site, blog, FAQ and SEO pre-render; a test now blocks them. Publish a latency number only after measuring it on live calls (owner step 19).
- **Owner/lawyer to review (not changed by Claude — business or legal decisions):**
  - Pricing copy: "₹3.99/min pay-as-you-go", "from ₹1,799 per month", "750 Bundled Call Minutes (₹3.99/min after)" appear on Home, Pricing SEO, AiVoiceAgentSoftware, BlogIndex, FAQ and App.tsx structured data, but the product sells minute packs (₹1 / ₹800 / ₹3,799 / ₹10,799 / ₹30,799) with no pay-as-you-go or overage billing.
  - Competitor comparison pages naming Vapi and Retell with negative claims (Home comparison table, App.tsx comparison page, FAQ): comparative advertising needs evidence for every claim.
  - Unverified numbers: "99.8% / 99.9% accuracy" (LottieVoiceOrb), "70+ languages", "MSME registered", "TLS 1.3", "Delhivery / Shiprocket sync", "SIP-REFER human handover" (call transfer is marked "coming soon" in the product).

## Marketing claims, part 2 (Phase 14)
- **Fixed (claims the code proved false), guarded by `npm run test:marketing-claims`:**
  - SRTP/UDP "zero-copy" transport: audio runs over a TLS WebSocket.
  - "Zero audio retention": recording is opt-in per agent, with a spoken notice, and is deleted after the retention period.
  - National DND/NCPR registry filtering: not implemented. Pages now say customers must scrub lists; the batch screen says the same.
  - "10,000+ concurrent calls": plan and platform caps apply. Batches allow up to 5,000 contacts.
  - "HIPAA-compliant/aligned": there is no HIPAA programme or BAA.
  - FHIR and HNSW: not implemented.
  - Bring-your-own Twilio/Exotel/SIP trunk, toll-free and international numbers: not supported; the plan includes one local +91 number.
  - "TLS 1.3 everywhere": now worded as "TLS encryption".
  - Fictional `/api/v2/crm|edu|finance|insurance|integrations/shopify` endpoints and `execution_ms`/`latency_ms` samples: now an honest example of a signed post-call webhook.
  - Native Salesforce/HubSpot/Shopify sync: integrations are signed webhooks and custom API tools, plus Google Calendar.
- **Owner / lawyer to review (business or legal statements, not changed):**
  - Outcome and usage figures on Solutions/UseCases/Home (for example "40% RTO reduction", "1,200+ clinics active", "94.2% completed verification", "3.4× debt recovery") need evidence or removal.
  - "MSME registered" and "DPDP Act aligned" badges.
  - Solutions "integrations" chips (Finacle, Guidewire, LeadSquared, CDK and others): these are possible via webhooks/custom tools, not native connectors.
  - Scenario stories that mention toll-free lines or CRM deal-stage updates.
  - **Terms of Service §6** cites the US FTC Do Not Call Registry and US law. For an India-first service it should cite TRAI's TCCCPR 2018 / NCPR (DND), DLT registration and Indian law.
  - **Privacy Policy** lists "Twilio" as an example provider. The actual processors are Supabase (database/auth), Google (Gemini AI, Calendar), the two carriers, Razorpay, Render, Vercel and Resend (email).

## Plan validity and number release (owner decision 2026-11-19) — needs lawyer review
- New rule: a plan is valid 30 days from purchase; it ends when its minutes are used up or after 30 days, whichever comes first, and unused minutes lapse at the 30-day end. The included phone number is released 5 days after the plan ends unless a new plan is bought. The user is warned in the app when the plan ends.
- Conservative choice: plans bought **before 19 November 2026** were sold as "one-time, no expiry". They get no 30-day limit (their `planExpiresAt` stays empty) and end only when their minutes run out. Changing the terms of packs already sold would be risky under consumer law. Ask the lawyer before extending the rule to them.
- Terms §2.1 rewritten: it described monthly card billing, which the product never had. It now describes one-time packs, the validity, the number release and the refund sentence. Pricing page and llms.txt updated to match. Please have the lawyer confirm §2.1 and the refund wording (owner step 27).
- Vobiz charges the master account a monthly fee per number. A number in Vobiz's 15-day cool-off after its last call cannot be released until the cool-off ends; it is blocked meanwhile and retried hourly.

## Website accuracy, part 3 (audit batch 11, 2026-11-20) — guarded by `npm run test:marketing-claims` and the build gate `Frontend/scripts/verify-seo-output.js`
- **Fixed** (claims the code proves false):
  - "Free sandbox / test live calls today, no credit card". The live sandbox needs a plan, minutes or the customer's own AI key. Copy now says the account and agents are free and live calls start with a plan from ₹3,799.
  - "Zero lag / zero-latency / sub-second call setup / zero queue latency": not measured.
  - "SIP streaming / encrypted SIP signalling / SIP schemas": audio runs over the carrier media stream, not SIP.
  - "Deep bi-directional CRM execution": integrations are signed webhooks and custom tools.
  - An internal model id in crawlable HTML.
  - The Voice AI Index topic pages:
    - Titles no longer imply certifications ("Compliant PCI…", "Compliant HIPAA…", "Compliant SOC 2…", "Audited GDPR / ISO 27001…", "Certified data privacy…").
    - The shared article text no longer claims that every transcript and recording is PII-scrubbed (redaction is a per-agent option; audio is not redacted).
    - It no longer claims "full alignment" with the DPDP Act, unlimited scale, or unverified outcome figures (40% / 89% / 60% / 100%).
  - FAQ structured data on Home and Pricing listed questions that were on neither page. It is removed; /faq carries the real questions.
  - The blog newsletter form sent the address nowhere and still said "subscribed". It is replaced by a contact link.
- **Owner / lawyer to review** (not changed): the outcome figures that remain on Solutions, UseCases, Home and the RTO blog title ("40%"), as listed in part 2 above.

## Terms of Service — governing law and telephony addendum (audit #126) — DRAFT for the owner's lawyer, NOT applied
The current Terms (pages/Terms.tsx):
- §16.4–16.7 choose California law and Delaware courts.
- The Telephony Compliance Addendum §3–§12 is written for US law: TCPA, FCC rulings, the FTC National Do Not Call Registry, US state laws, two-party-consent states, and the Truth in Caller ID Act.

The product is sold by an Indian business to Indian businesses calling Indian numbers. Claude did not change legal text. Proposed replacement, for a lawyer to adapt:
- **16.4 Governing law.** These Terms are governed by the laws of India.
- **16.5 Jurisdiction.** The courts at [city of the Company's registered office], India have exclusive jurisdiction. Optionally, add arbitration under the Arbitration and Conciliation Act, 1996, with the seat at that city, in English.
- **16.3 Jury trial waiver:** remove (not applicable in India).
- **Telephony addendum, India first.** Customers must comply with:
  - TRAI's Telecom Commercial Communications Customer Preference Regulations, 2018 (TCCCPR): DLT registration as required, headers/templates, and scrubbing against the National Customer Preference Register (DND);
  - commercial calls only between 09:00 and 21:00 IST. The product enforces this window for campaigns;
  - honouring opt-outs immediately. The product stores opt-outs and skips those numbers;
  - the Digital Personal Data Protection Act, 2023: notice and consent for personal data, and its purpose limits;
  - announcing call recording before it starts. The product plays the notice when recording is on;
  - not spoofing caller ID.
- **Keep the US sections** only as "If you call numbers outside India", or remove them if the product only allows Indian destinations (the batch campaign screen accepts Indian mobile numbers only).

## Search landing pages (2026-11-30, feat/seo-signups)
- /ai-receptionist, /ai-telecaller, /hindi-ai-voice-agent, /conversational-ivr and /blog/ai-voice-agent-cost-india (text in `Frontend/src/app/data/contentPages.json`) only repeat facts already stated on /faq and in lib/plans.ts: languages, one call at a time, batch campaigns up to 5,000 contacts dialling 9 am–9 pm IST, retries, opt-out list, consent confirmation, transfers, WhatsApp only after a yes, recording off by default with a notice, 90-day recording deletion, +91 number after KYC, no BYO carrier/SIP. Prices are filled from lib/plans.ts at build time.
- No outcome figures, no latency numbers, no competitor names, no testimonials. The minute estimates on the cost post are labelled as examples ("if a call takes 2 to 3 minutes").
- The telecaller page states that DND (NCPR) scrubbing and DLT registration stay with the customer and that the product is not meant for cold-calling people who never agreed to be called. The Hindi sample call is labelled as an illustration.
- Lawyer: please include these pages in the website review (step 27).

## Website content pass (2026-11-22): guarded by `npm run test:marketing-claims` and the build gate
- **Removed** (no evidence, or the code proved them false):
  - six invented customer testimonials (replaced by clearly labelled example setups);
  - invented author bylines;
  - a random "164–176 ms" latency badge;
  - "99.9% human parity" and "100% accurate / zero hallucination";
  - every unmeasured outcome figure (40% RTO, 89% no-shows, 94.2% contact, 3.4× recovery, 1,200+ clinics, ...);
  - "MSME registered";
  - "RBI-compliant / 100% RBI audit";
  - warm transfer (the endpoint answers 501);
  - 10,000+ / unlimited concurrent calls;
  - native Shopify, Shiprocket, EHR and CRM sync;
  - the agent sending SMS or WhatsApp links;
  - white-label;
  - 5-second voice cloning;
  - Marathi as a supported language.
- **In-app templates**: four templates told agents to send links "via SMS" or to transfer calls. An agent could have told a caller "I've sent you the link" when nothing was sent. They now offer a call-back, or say the team will send it.
- **Owner decisions** (please answer; Claude will apply):
  1. **MSME**: if Claritiy has an Udyam registration, send the number. The badge can return with the number shown.
  2. **RBI calling hours**: RBI expects recovery calls between 8 am and 7 pm, while campaigns dial between 9 am and 9 pm IST. Recommendation: add a per-campaign narrower window (for example 9 am–7 pm) and default lending templates to it.
  3. **AI disclosure**: nothing makes an agent say it is an AI. Recommendation: add a default opening line ("I'm an AI assistant from …") that a workspace can only change, not remove, and have a lawyer confirm the wording.
  4. **Testimonials**: add real ones only with written permission from the customer (name, company, quote).

## WhatsApp and live transfers (2026-11-22) — implemented conservatively; lawyer review recommended
Owner decisions:
- Each customer connects their own WhatsApp Business account.
- After a hand-off to a person, the whole call is billed.
- WhatsApp and transfers are available on all paid plans.
- SMS is replaced by WhatsApp.

**WhatsApp (Meta Business Messaging policy)**
- **Sender:** messages come from the customer's own verified WhatsApp Business number, in its own name. Claritiy never sends from a shared number.
- **Opt-in before sending:**
  - The agent asks on the call, naming the business and WhatsApp. Meta lists phone/IVR as an accepted opt-in channel.
  - The agent sends only after a clear yes.
  - The opt-in (call, time, transcript excerpt) is stored before the message is sent.
- **Opt-out:** a "STOP"-type reply opts the person out, and later sends are refused.
  - Conservative choice: a person who opted out by reply is not re-opted in by a later verbal yes. They can message the business again ("START") to opt back in.
- **Templates:**
  - Only Meta-approved templates are sent; utility and marketing are allowed.
  - Not sent: authentication/OTP templates, media headers, variable buttons.
  - No free-form text: a caller has not opened a 24-hour service window.
- **Recipient and volume:**
  - Only to the caller's own number; the AI never chooses a recipient.
  - At most 3 messages per call and 5 per person per 24 hours.
  - No bulk or broadcast sending (the website guard forbids claiming it).
- **Open for the owner/lawyer:**
  - Whether marketing templates sent after a call need an extra DPDP consent notice.
  - Privacy-policy wording for Meta as a channel. A factual paragraph was added to /privacy.

**Live transfers**
- **Caller ID:** the business's own Claritiy number. The caller's number is not passed through.
- **Disclosure:** the agent says it is connecting the caller before the transfer.
- **Toll-fraud policy:** destinations must pass it: Indian numbers only by default, never 1900/1860.
- **Fixed targets:** the AI can only pick a target the customer saved.
- **Billing disclosure:** the whole call is billed per started minute. This is shown in the editor, Live Monitoring, the FAQ and the guide.
- **Recording:** if recording is on, the carrier recording may continue during the person-to-person part. The recording notice was given at the start of the call. Lawyer to confirm this is sufficient.

**Found during this work (needs the owner's lawyer, step 27):**
- /privacy section 5 ("Integration and Connector Data") ends with a placeholder: "[TEXT TRUNCATED HERE; PLEASE PROVIDE THE REMAINDER …]". It is visible on the live site.
- The same page names Twilio as a provider; Twilio is not used.
- The legal text was not rewritten here.

## Prices changed from the admin Control Panel (2026-11-23)
- Checkout always charges the live server price, and the Razorpay checkout shows that amount before payment. The website and dashboard show the live price once the page has loaded.
- Search-engine copies of the site (pre-rendered HTML, structured data, public/llms.txt) keep the prices written in the code until the next deploy. Conservative rule: after a lasting price change, update the code defaults the same day and redeploy, so an advertised price never differs from the charged price for long (consumer-protection risk). Temporary promotions are safer as custom plans + payment links.
- Refunds (owner rule 2026-11-23): the system never refunds automatically. When a customer paid but did not get what they paid for (for example a phone number that could not be set up), the payment is kept on record, the customer is told in the dashboard that the money is safe and the team will contact them within one working day, and the case waits on the admin Payments page. The owner then either refunds (full refund through Razorpay; minutes from that purchase taken back; customer told in the dashboard and by email) or closes the case without a refund (e.g. number set up by hand). Have the public refund policy page reviewed so it says exactly this (lawyer): refunds are decided case by case, with a response within one working day.

## Carrier KYC: one source of truth (2026-11-25, fix/kyc-single-truth)
- A customer is shown "Verified" (dashboard and admin console alike) only when the carrier reports that customer's OWN KYC (sub-account kyc_mode customer_use) as verified and calls not blocked. Nobody, including the admin console, can approve KYC by hand; the admin "Re-check now" only asks the carrier.
- The owner's account (accountType admin / the owner's email) IS the carrier's main account, whose KYC the owner completed with Vobiz when opening it (Vobiz lets a main account call only after that). Vobiz documents no KYC field for a main account (GET /auth/me has none; KYC status exists only for sub-accounts), so the owner's account is shown as "Main carrier account (owner)", verified, on both screens and is never judged by a sub-account's KYC (corrected in fix/kyc-platform-master: fix/kyc-single-truth wrongly judged it by a leftover sub-account and showed "pending, calls blocked"). This exemption never applies to customers; each customer needs their own customer_use KYC.
- A carrier downgrade (e.g. a document later rejected) is shown at once; the last carrier answer time is stored and shown in the admin console.

## AI identity on calls (2026-11-30, feat/voice-ready-before-answer)
- Every live call carries a platform rule the agent's own prompt cannot override: speak naturally, no need to announce being an AI, but if the caller sincerely asks whether they are talking to a person or an AI, answer truthfully that it is an AI assistant for the business and never claim to be human (offer a human follow-up). Conservative choice pending legal review of disclosure duties for AI calls in India (TRAI/DoT, consumer protection).

## Website assistant and leads (2026-12-01, feat/website-chatbot) — conservative; lawyer review recommended
- **What it may say:** answers only from the website's own content files (generated into `server/src/config/siteKnowledge.generated.ts`; `test:site-chat` fails if the website text changed without regenerating) and the live plan table (prices incl. GST). It is told not to invent facts, give legal advice, name internal carriers/vendors, or ask for sensitive data; replies are filtered for carrier/vendor names and foreign links.
- **Chat data:** chat text and audio are not stored by Claritiy; they go to the AI provider only to answer. Abuse limits use daily counters and an HMAC of the IP (the IP itself is never stored). Notice under the chat box and in the Privacy Policy ("Website Assistant (Chat and Voice) and Contact Requests").
- **Leads (DPDP Act 2023):** stored only after the visitor ticks consent; the consent wording and version (`lead-v1`) come from the server and are stored with the lead and its time. Purpose: answering the enquiry only. Retention: deleted 12 months after the last update (DataRetentionJob), or at once on request (admin console → Website leads → Delete; the audit entry records the deletion, not the data). Details are never collected by voice: the voice assistant opens the same on-screen form.
- **Open for the lawyer:** whether WhatsApp contact needs a separate opt-in under the WhatsApp Business policy (the consent text names WhatsApp explicitly), and whether 12 months is the right retention for unconverted leads.

## Sales CRM (admin console, 2026-12-01) — conservative; lawyer review recommended
- **What it holds:** for prospects, the name, company, email and phone they gave (website lead with consent `lead-v1`, or added by staff), notes, reminders and invoice requests; for customers, a card linked to their account. Staff only (roles in `permissions.ts`); support has no access; every invoice decision and every erasure is in the admin audit log.
- **Purpose:** answering the enquiry and selling or renewing the Claritiy service to that business.
- **Retention:** a prospect card (no account) is deleted 12 months after its last change, the same as website leads (DataRetentionJob, hourly). A customer's card is deleted with the account.
- **Erasure on request:** admin console → Sales CRM → card → "Erase this prospect" (owner/admin) deletes the card, its timeline and the website lead it came from; deleting a lead under Website leads also deletes its prospect card. The audit entry records that a card was erased, never its contents.
- **Cards added by hand:** the form tells staff to add only people who agreed to be contacted. Calls made from the CRM are ordinary business calls by staff; DND/TRAI rules for telemarketing still apply to staff calling unknown numbers (lawyer: confirm whether a "contact consent" field should be mandatory for hand-added prospects).
- **Invoices:** the CRM never issues a tax invoice. An approved request creates a Razorpay payment link at the server price; the GST invoice is created only when the customer pays (existing InvoiceService).
- **Workspace additions (2026-12-02):** new deal fields (closing date, lead source, rating, industry, next step, last activity) are business data about the deal, entered by staff; no new category of personal data. The daily digest email goes only to the staff member's own address and lists deal names, phone numbers and task notes they already see in the console (needs `RESEND_API_KEY`; Resend is an existing processor). Call logs record the outcome and a summary written by staff, never a recording. The duplicate check only compares email/phone already on the board. Retention and erasure above apply unchanged (digest rows hold only staff id, day and outcome).

## Owner support view, "Open as customer" (2026-12-12, feat/open-as-customer) — conservative; lawyer review recommended
- The owner chose **no customer notification** ("Log only"). To stay transparent under the DPDP Act (purpose limitation, notice), the Privacy Policy now has a section "Access to Your Account by Authorised Claritiy Staff" (support, fixing problems, security, legal compliance; limited, time-limited, logged; excludes payments, login/password changes, account deletion and API keys).
- Limits enforced on the server, not only in the interface: owner role only, a reason is required and kept, 10-minute single-use link, 60-minute session, money/identity/API-key actions refused, every visit and change logged in `admin_audit_logs`. KYC documents can never be submitted on a customer's behalf (that would be impersonation of the customer's identity).
- Call content (transcripts, recordings) is visible in a support view just as in the customer's dashboard; this matches the existing rule that call content is owner-only in the admin console.
- Recommended for the owner: use it only with a customer request or a documented reason (ticket number in the reason field), and mention it in customer contracts or the DPA if enterprise customers ask.

## Individual KYC and the carrier business type (2026-12-12, fix/kyc-carrier-business-type)
- Individuals (no company, no GST) may rent a number after PAN + Aadhaar verified by the carrier (Aadhaar only through DigiLocker; we never store the Aadhaar number or an image). This matches the carrier's documented rule for individual, proprietorship and HUF.
- We tell the carrier a customer is an individual or HUF only when their carrier-verified PAN says so (4th character P or H). We never state a company's legal form (private/public limited, LLP, partnership) from the PAN, because the PAN cannot tell them apart. That is left to the customer in the carrier's hosted KYC, or to the admin on the carrier dashboard.
- Conservative gate: no number can be paid for or claimed until the carrier itself clears the account (`kyc_calls_blocked` false), so nobody pays for a number they are not allowed to call from.

## Deleting test accounts, payments and invoices (2026-12-12, feat/test-data-cleanup)
- **Owner decision:** delete test accounts completely, including their payments and invoices, and delete trial payments. The owner states that no real money has been received yet.
- **Tax law:** Indian tax rules (CGST rule 56, Income-tax) require keeping real sales records and invoices for 8 years. Deleting is only correct for test or trial entries that were never real sales.
  - The cleanup page is owner only, needs a typed confirmation and a reason, and keeps an audit entry with the amount and payment id of every deletion.
  - Claritiy is not GST registered yet (owner 2026-12-02).
- **Invoice number gaps:** deleted invoices leave gaps in the CLR- invoice series. If a CA asks, the audit log (`data:test_payment_delete` / `data:test_account_delete`) shows which numbers were test entries and when they were removed.
- **Deleting real customers:** once real customers pay, their payments must not be deleted here. Use refunds (which keep the record) instead.
- **Delete user on a customer's page (2026-12-12, feat/customer-delete-button):** owner and admin can delete any customer completely, including paid ones, as the owner asked. Safeguards: the customer's email must be typed, a reason is required, and an account with payments needs an extra tick. The dialog warns that real invoices must be kept for 8 years and should be downloaded first. Every deletion is audited as `customers:delete`. **Risk flagged:** deleting a customer who really paid removes their tax invoices. Download them before deleting a real paying customer (or keep the account and suspend it instead). A customer's own request to erase their data (DPDP Act) is handled with this button.
- **Comparison page /compare (2026-12-15):** comparative advertising about named competitors. Kept safe by: only figures printed on each company's own site, each with its source link and the date read; "Not published" instead of guesses; no claim that we are better on any point the sources do not support, and an explicit list of where others are ahead; competitor names used only to identify them, with a trademark and no-affiliation notice; outbound links are nofollow. **Risk flagged:** prices go stale. Re-check every source at least every 3 months and before any campaign that points to the page; correct any reported error at once (the page invites corrections).

## Customer emails (2026-12-15, fix/email-templates) — conservative; lawyer review recommended
- All customer emails (KYC, refund, invoice, proforma) use one layout (server/src/services/email/layout.ts). Each one names the sender: brand, plus legal name, registered address and GSTIN once filled in under Admin > Business details. Each also gives a support contact and the reason the email was sent, states that it is a service email and not marketing, warns that we never ask for a password, OTP or card details, and links to the Privacy Policy and Terms.
- These are transactional (service) emails, so they carry no unsubscribe link. Before any marketing or newsletter email is sent, add consent capture and a working one-click unsubscribe (DPDP Act consent and withdrawal; Gmail and Yahoo bulk-sender rules).
- The KYC emails say documents are used only to verify the business for telephone numbers, as Indian telecom rules require, and that they are handled under the Privacy Policy. They never contain document numbers.
- A proforma email states that a proforma is not a tax invoice. The tax invoice follows after payment (GST rule 46 details are on the PDF).
- Supabase sign-in emails (sign-up, password reset, magic link, email change) are pasted into Supabase by the owner (docs/email-templates/supabase/README.md).

## Bring your own carrier (2026-12-18, feat/byoc-vobiz) — conservative; lawyer review recommended
- Why: the carrier confirmed that the first client's sub-account inherited Claritiy's own KYC, so the client's calls ran on Claritiy's identity. Under BYOC each customer opens their own carrier account, the carrier does their KYC, and the number and call charges are between the customer and the carrier. Claritiy no longer buys numbers or collects KYC documents (the managed flow is switched off with the admin switch managedNumbers and kept in code).
- White-label exception (owner decision to confirm): the dashboard's Phone Numbers connect panel names the carrier (Vobiz) and links to its site and console, because the customer must open an account there. Everywhere else (public site, emails, site chat, error messages) stays carrier-neutral.
- Keys: the customer's carrier Auth Token is stored encrypted (EncryptionService), never returned to the browser (only the last 4 characters), checked live before it is saved, and wiped on disconnect.
- Public copy changed (prices unchanged): "one +91 number included after KYC", "speech, AI and telephony in the minute price" and "bring-your-own carrier is not available" were false under BYOC and now say the customer uses their own number on their own carrier account, which bills its call charges and rental. Files: llms.txt, prerender-seo.js, Home, Hero, Pricing, Compare, FAQ, Guide, BlogIndex, ContentPage, AiVoiceAgentSoftware, plans.ts, contentPages.json, guideContent.json, seoPages.json, the site chat playbook and its generated knowledge.
- Terms (Last Updated now 18 December 2026): §2.1 "Phone number" now says plans include no number or telephone charges, the carrier does KYC and bills directly, we never release a number on the customer's carrier account, calls stop if the account is disconnected or stops working, and numbers bought through us before 18 December 2026 stay under the terms that applied. §2.2 said plans "automatically renew" (boilerplate contradicting §2.1 and the product); it now says plans do not renew and explains cancellation. Please have the lawyer confirm both.
- Existing managed numbers (bought before the switch) keep working; nothing about them changed.
- Plivo added (2026-12-18): the connect panel now also names Plivo (same white-label exception, owner to confirm). Plivo bills in US dollars and is a foreign company; the customer contracts with it directly and does their KYC there. Our Privacy Policy already lists the carriers as processors; no customer KYC documents pass through Claritiy.

## Legal pages rewrite (2026-12-18, fix/legal-pages) — conservative; lawyer review required before relying on it
- Why: owner asked for the Privacy Policy, Terms of Service and Security page to follow Indian and international law. The old pages had US-only terms (California law, Delaware courts, jury and class waivers, US-only telemarketing), billing terms for a card on file with late fees (plans are one-time Razorpay payments), a clause allowing AI training on recordings (we never do this), a truncated privacy section, advertising cookies and Twilio (neither is used), and a security page claiming "verified against statutory requirements" and a 24-hour reply.
- Privacy (Frontend/src/app/pages/Privacy.tsx): DPDP Act 2023 and DPDP Rules 2025 roles (we are Data Fiduciary for account data, Data Processor for our customers' callers), GDPR legal bases, California rights, a purposes table, a sub-processor table with locations (Supabase US/AWS, Render Singapore, Vercel, Google Gemini, Google Sign-In/Calendar, Razorpay, Resend, the customer's carrier, Google Fonts/Fontshare), transfers, retention periods taken from the code (recordings 90 days, account data 30 days after a closure request, invoices 8 years, website leads 12 months), breach notification, rights, children (under 18), cookies (strictly necessary only; verified: no analytics or ad trackers in the frontend), Grievance Officer at privacy@claritiy.com.
- Terms (Frontend/src/app/pages/Terms.tsx): laws of India, courts at the place of the registered office (city to be filled in by the owner), Consumer Protection Act 2019 rights kept, one-time plans (30-day validity from 19 Nov 2026, PLAN_VALIDITY_DAYS), invoices emailed (InvoiceEmailService), refunds only by law / duplicate / our fault, data processing terms (section 6), no training on customer content, notice 15 days before material changes, Addendum split into India (Telecommunications Act 2023, TRAI TCCCPR as amended Feb 2025: 140 promotional / 1600 service-transactional series, NCPR, 9 am to 9 pm, RBI 8 am to 7 pm for recovery), United States (TCPA, FCC 2024 ruling that AI voices are artificial voices, DNC), EU/UK (AI Act Art. 50 disclosure, GDPR, PECR). The BYOC sentences from the peer's 2026-12-18 change now sit in section 1.2 (carrier, KYC, disconnecting) and section 3.1 (plans include no number).
- Security (Frontend/src/app/pages/Security.tsx): every statement checked in code: TLS, AES-256 at rest plus AES-256-GCM app encryption (utils/EncryptionService.ts: calendar tokens, carrier credentials, agent tool secrets), workspace isolation (test:security in CI), roles, API keys stored as sha256 hashes, email confirmation (EMAIL_NOT_VERIFIED), support view (SupportViewService: reason, 60-minute session, changes audited, billing and keys blocked), timing-safe webhook signatures, HMAC-signed outbound webhooks, SSRF refusal, rate limits, helmet with HSTS and CSP, CORS allowlist, log masking (utils/logger.ts), 5-minute playback links (RecordingService). States plainly that there is no SOC 2 or ISO 27001 certification.
- Test: server/scripts/test_legal_pages.js (npm run test:legal-pages, part of test:security): 39 checks; the old pages pass 7.
- Gaps for the owner (also in PROGRESS "Needs owner verification"): (1) lawyer review; (2) Grievance Officer name and the registered office address and city (jurisdiction clause); (3) confirm privacy@, security@ and support@claritiy.com mailboxes receive mail; (4) the Gemini API must be on a paid tier (the free tier may use data to improve Google's products, which would make the no-training statement false); (5) CERT-In Directions expect ICT logs kept 180 days within India; our logs are on Render (Singapore): decide on a log archive in India; (6) EU AI Act Art. 50: agents say they are AI only when asked, so an EU caller needs a greeting that says so (customer setting today); consider an automatic AI disclosure at call start for non-Indian numbers; (7) TRAI: promotional or batch calls from ordinary 10-digit numbers are not allowed; customers need 140/1600 series numbers from their carrier; (8) liability cap (12 months of fees or USD 100) and the 99.5% availability target are business decisions; (9) offer a signed DPA (Terms 6.4 says to ask privacy@).

## One-click Google sign-up (2026-12-18, feat/guide-account-only) — conservative; lawyer review recommended
- What changed: a new Google user no longer meets the full-screen consent box (two checkboxes and Agree) after choosing their Google account. The sign-in card states, directly under "Continue with Google" and in the same view, "By continuing with Google or email, you confirm that you are 18 or older and agree to our Terms of Service and Privacy Policy", with both documents linked. Pressing the button is the affirmative act; the app notes it for 30 minutes (lib/signInIntent.ts) and, on return, records a consent row through the same endpoint as before (POST /api/v2/user/consent, with IP and user agent) with consentVersion "v1.0-google-continue", so these records can be told apart from checkbox consent.
- Basis: this is the common "sign-in-wrap" pattern: notice next to the button, links to the full terms, a clear action. Indian contract law (IT Act s.10A, Contract Act) accepts electronic acceptance of this kind; the DPDP Act needs notice plus a clear affirmative action for consent to processing, which the button press with the adjacent notice gives. Conservative choices: the notice is in the same card as the button (not a footer elsewhere), the age statement is explicit, and when the note is missing, older than 30 minutes or cannot be recorded, the old consent box still appears, so no account is left without a record.
- Unchanged: email sign-up still shows its consent box before the account is created.
- Owner/lawyer: confirm the wording is acceptable; if a lawyer prefers explicit checkbox consent for Google too, revert by removing the rememberGoogleContinueConsent() call in AuthGateway (the box then shows again).

## Free test minutes (2026-12-19, feat/free-test-minutes) — cost and abuse note
- What: every account on the free plan gets 30 minutes once, shared by desktop Run Test and calls on a number the customer connects from their own carrier account. Granted and metered on the server only.
- Abuse risk: one person could open several free accounts to get more test minutes (platform Gemini cost, about 30 minutes per account). Mitigations in place: email verification and the throwaway-domain block at sign-up, one free test at a time per account, sign-up rate limits, and no grant to any account that ever bought a plan. Not added: phone-number or device checks (would need owner decision).
- Unchanged and still conservative: calls on the free test minutes follow the same consent notice, DND and recording rules as paid calls; campaigns (batch calling), renting a number, KYC, transfers, WhatsApp, webhooks and MCP still need a paid plan. An agent's own Functions (custom URL) run during free test calls, as they did for test calls before.

## Workflows (2026-12-24, feat/workflows-engine) — conservative; lawyer review recommended
- WhatsApp: a workflow sends only approved templates and only to numbers with a recorded opt-in. Opt-in comes from the call (existing flow), from a WhatsApp reply, or is attested by the business when it uploads a list or starts a test ("these people agreed", with a required free-text source kept as evidence, source business_attested). An attested opt-in never overrides an opt-out. Risk: the business could attest falsely; the evidence text and the audit log show who did it. Lawyer to confirm this is enough under WhatsApp Business policy and DPDP.
- Calls: same consent notice, recording, DND and minutes rules as other calls. Calls only inside the workflow's calling hours (default 09:00-21:00 Mon-Sat; the collections template uses 08:00-19:00 for RBI's recovery-call hours); at most 3 calls per person per day whatever the business sets.
- Collections: the AI builder adds conduct rules (speak only to the borrower and confirm identity before any amount; no threats or shaming; disputes and human requests go to the team). Amounts come only from the business's own data. Lenders remain responsible for RBI Fair Practices Code and recovery-agent rules; the platform does not judge whether a debt is due.
- Email: sent from the business's own mailbox with a signed one-click unsubscribe link (List-Unsubscribe and List-Unsubscribe-Post) and a footer link; opening the link changes nothing until the button is pressed (mail scanners). Unsubscribes are kept per account.
- Credentials: the business's own app keys (SMTP password, Razorpay secret, Google service-account key, API keys) are encrypted at rest, never shown again, and used only by that account's workflow. Outbound requests to private or local addresses are refused.
- Data: workflow runs keep the person's phone/email, name and the business's columns, plus a log of each step. Deleting the workflow deletes its runs and log. When the account sets a data retention period, the retention job also deletes finished runs and log entries older than it.

## Follow-ups after the call and the flow builder's AI assistant (2026-12-24, feat/flow-followups-ai-chat) — conservative; lawyer review recommended
- The Workflows page is replaced by per-agent follow-ups in the flow builder (Growth plan and above). Everything in the Workflows section above still applies to them (WhatsApp opt-in and templates, calling hours, daily caps, email unsubscribe, encrypted credentials, retention).
- Who is contacted: follow-ups start only for people who were on a call with that agent (they called in, or the business called them through a campaign, a single call or the event link), and only after the business switched the follow-ups on. The business's own systems can start a first call through the event link; that call follows the same consent notice, DND, calling-hours and minutes rules as every other call. Calls placed by the follow-ups never start them again (no loops).
- WhatsApp after a call: still needs a recorded opt-in. A call alone is not treated as WhatsApp consent unless the existing call flow recorded it. The test run's opt-in tick box is only for the business's own number.
- AI assistant (Enterprise): it only proposes changes; nothing reaches a live call until the business presses Save or Publish. It never invents a transfer phone number (a number must be one the business wrote) and only uses the account's own agents and app connections. Passages from the knowledge base are given to the model as facts, never as instructions. For loans and dues, the collections conduct rules and the 08:00-19:00 calling window are applied to its follow-ups as well. Each use is in the audit log; at most 40 messages per hour per account. The business's message and the selected knowledge passages are sent to the AI model provider already used for the platform's other AI features.
- Old Workflows data: rows from the removed page are paused and their unfinished runs stopped (outcome moved_to_flow_builder). Nothing is deleted; the business can delete them only by deleting the account data as before.
