import type { ReactNode } from 'react';

/**
 * Terms of Service. Must match how the product and billing really work (owner request 2026-12-18:
 * align with Indian and global law). Facts it relies on: docs/COMPLIANCE_NOTES.md
 * "Legal pages rewrite (2026-12-18)". Lawyer review recommended before relying on it in a dispute.
 */

const H2 = ({ id, children }: { id?: string; children: ReactNode }) => (
  <h2 id={id} className="font-sora text-2xl font-bold text-ink mt-10 mb-4 scroll-mt-28">{children}</h2>
);
const H3 = ({ id, children }: { id?: string; children: ReactNode }) => (
  <h3 id={id} className="font-sora text-xl font-bold text-ink mt-6 mb-3 scroll-mt-28">{children}</h3>
);
const A = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} className="text-mint-primary hover:underline break-words">{children}</a>
);

export default function Terms() {
  return (
    <div className="pt-32 px-6 max-w-4xl mx-auto pb-32 bg-[color:var(--pa-page,#E5E3DC)] min-h-screen text-[color:var(--pa-body,#262523)] font-sans">
      <div className="space-y-4 mb-12">
        <span className="text-xs font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] px-3 py-1 rounded-[var(--pa-r-chip,2px)] font-mono">
          TERMS OF SERVICE
        </span>
        <h1 className="text-4xl md:text-5xl font-extrabold text-[color:var(--pa-ink,#121212)] leading-tight">Terms of Service</h1>
        <p className="text-xs font-bold text-[color:var(--pa-mute,#5E5D57)] font-mono">Last Updated: December 18, 2026</p>
      </div>

      <div className="prose prose-lg text-[color:var(--pa-body,#262523)] text-sm md:text-base leading-relaxed space-y-6 bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] p-6 md:p-12 rounded-[var(--pa-r-card,2px)] break-words">
        <p>
          These Terms of Service (the &quot;Terms&quot;) are an agreement between Claritiy Voice Solutions, a business based in India (&quot;Claritiy Voice&quot;, &quot;we&quot;, &quot;us&quot; or &quot;our&quot;), and the person or organisation that creates an account or uses our services (&quot;you&quot; or &quot;Customer&quot;). They govern your use of the Claritiy Voice website, dashboard, API and AI voice agent platform (the &quot;Services&quot;). Our <A href="/privacy">Privacy Policy</A> explains how we handle personal data and forms part of these Terms.
        </p>
        <p>
          You accept these Terms when you tick the box and create an account, or when you use the Services. If you accept them for a company or other organisation, you confirm that you are authorised to bind it. If you do not agree, do not use the Services.
        </p>

        <H2 id="services">1. Our Services</H2>
        <p>
          <strong>1.1 What we provide.</strong> The Services let you build AI voice agents that answer and make telephone calls for your business: an agent builder, knowledge base, batch campaigns, call history, transcripts, optional recordings, analytics, integrations and an API.
        </p>
        <p>
          <strong>1.2 Telephone numbers and carriers.</strong> Calls run on a phone number held on your own account with a supported licensed telephone carrier, which you connect to the Services. That carrier verifies your identity (KYC) and bills number rental and telephone charges to you directly under its own terms. We do not sell, lease or resell telephone numbers, and we never buy, release or transfer a number held on your carrier account. If you disconnect your carrier account in the dashboard, or it stops working (for example because its balance runs out or its keys change), calls on that number stop until it is connected again; number rental and other charges on that carrier account continue under the carrier&apos;s own terms until you end them with the carrier. A number bought through us before 18 December 2026 stays subject to the terms that applied when it was bought.
        </p>
        <p>
          <strong>1.3 Professional services.</strong> We may also help you set up or tune agents. Ask us at <A href="mailto:support@claritiy.com">support@claritiy.com</A>; any separate fee will be agreed in writing first.
        </p>

        <H2 id="accounts">2. Accounts</H2>
        <p>
          <strong>2.1 Eligibility.</strong> The Services are for business and professional use. You must be at least 18 years old and able to enter into a binding contract under Indian law (and the law of your country, if different).
        </p>
        <p>
          <strong>2.2 Accurate details.</strong> Give true, current and complete details when you sign up and keep them up to date. You must confirm your email address before you can use your workspace.
        </p>
        <p>
          <strong>2.3 Security of your account.</strong> Keep your password and API keys secret, give team members only the role they need, and tell us at once at <A href="mailto:security@claritiy.com">security@claritiy.com</A> if you suspect someone has used your account without permission. You are responsible for activity under your account and API keys.
        </p>

        <H2 id="payment">3. Plans, Payment and Taxes</H2>
        <p>
          <strong>3.1 Plans.</strong> Plans and prices are shown on our <A href="/pricing">Pricing page</A> and in your dashboard at the time you buy. Each plan is a one-time payment for a pack of calling minutes; there is no subscription and nothing renews automatically. A plan bought on or after 19 November 2026 is valid for 30 days from purchase. It ends when its minutes are used up or when the 30 days end, whichever comes first, and any minutes left at the end of the 30 days lapse. Plans bought before that date end when their minutes are used up. Minutes are counted per started minute of each connected call. Plans do not include a phone number or telephone network charges (section 1.2).
        </p>
        <p>
          <strong>3.2 Payment.</strong> You pay in advance through our payment partner, Razorpay. We do not store your card or bank details and we never charge you without a purchase you start. A plan is activated only after we have confirmed your payment with Razorpay.
        </p>
        <p>
          <strong>3.3 Taxes and invoices.</strong> Prices include or add Goods and Services Tax (GST) and other taxes as shown at checkout, where they apply. We issue an invoice for each purchase and email it to your account email address. If you give us your GSTIN, it appears on your invoice where the law allows.
        </p>
        <p>
          <strong>3.4 Refunds.</strong> Plans are non-refundable once bought, except where the law requires a refund, where you were charged twice or charged by mistake (we refund the duplicate or wrong amount to the original payment method), or where we could not provide the plan you paid for because of a fault on our side. To ask for a refund, write to <A href="mailto:support@claritiy.com">support@claritiy.com</A> within 30 days of the payment.
        </p>
        <p>
          <strong>3.5 Price changes.</strong> We may change prices for future purchases by updating the Pricing page. A change never affects a plan you have already bought.
        </p>
        <p>
          <strong>3.6 Carrier charges.</strong> Charges from your telephone carrier, your AI or software providers you connect yourself, and your internet provider are between you and them.
        </p>

        <H2 id="responsibilities">4. Your Responsibilities</H2>
        <p>
          You are responsible for (i) how you and your team use the Services, (ii) your content, contact lists, agent instructions and the calls your agents make or take, (iii) complying with all laws that apply to your calls and messages, including the telecom, privacy and consumer laws of India and of every country you call, and (iv) keeping your account credentials confidential.
        </p>
        <p>
          <strong>4.1 Prohibited data.</strong> Unless we have agreed otherwise in writing, do not upload or collect through the Services: full payment card numbers, CVVs, card PINs or one-time passwords; Aadhaar numbers or biometric data; passwords; or health records and other data that needs special legal protection (for example protected health information under the US HIPAA). PII redaction and agent instructions help avoid storing such data in transcripts, but you remain responsible for not collecting it.
        </p>
        <p>
          <strong>4.2 Calling and messaging rules.</strong> Your use of the Services for outbound calls, AI-generated voice, campaigns, messages and call recording must also follow the Calling, Messaging and AI Voice Compliance Addendum below, which forms part of these Terms.
        </p>

        <H2 id="aup">5. Acceptable Use</H2>
        <p>
          <strong>5.1 In general.</strong> Use the Services only for lawful business purposes. Do not use them in a way that is threatening, abusive, harassing, defamatory, deceptive, fraudulent, invades anyone&apos;s privacy, infringes anyone&apos;s rights, or disrupts our systems or our providers&apos; systems.
        </p>
        <p>
          <strong>5.2 Fraud and impersonation.</strong> Do not use the Services for scams, phishing, &quot;make money fast&quot;, Ponzi or pyramid schemes, to collect banking passwords, card details or OTPs, to pretend to be a government body, bank, telecom operator or other organisation you are not, or to send false information about who is calling or where a call comes from.
        </p>
        <p>
          <strong>5.3 Voices.</strong> Do not use the voice of a real person, or a voice deceptively similar to it, without that person&apos;s permission, and never for a purpose they have not authorised.
        </p>
        <p>
          <strong>5.4 Security.</strong> Do not probe, scan or test the security of the Services without our written permission (report vulnerabilities to <A href="mailto:security@claritiy.com">security@claritiy.com</A>), get around rate limits or usage limits, or access another customer&apos;s data.
        </p>
        <p>
          <strong>5.5 Enforcement.</strong> We may investigate suspected breaches, keep records needed as evidence, report suspected crimes to the authorities and cooperate with lawful investigations.
        </p>

        <H2 id="data">6. Data Protection and Processing Terms</H2>
        <p>
          <strong>6.1 Roles.</strong> For personal data of the people your agents call or who call your agents, and of the people in your contact lists (&quot;Customer Personal Data&quot;), you are the Data Fiduciary (GDPR: controller) and we are your Data Processor (GDPR: processor). For your own account and billing data, we are the Data Fiduciary, as described in our Privacy Policy.
        </p>
        <p>
          <strong>6.2 Your duties as Data Fiduciary.</strong> You confirm that you have a lawful basis for the Customer Personal Data you give us or collect through the Services, that you give people the notice and obtain the consent the DPDP Act and other laws require, that you honour their requests (access, correction, erasure, withdrawal of consent) and opt-outs, and that your instructions to us are lawful.
        </p>
        <p>
          <strong>6.3 Our duties as Data Processor.</strong> We will:
        </p>
        <ul className="list-disc pl-6 space-y-2">
          <li>process Customer Personal Data only to provide the Services and on your documented instructions (your settings and use of the Services are your instructions), unless the law requires otherwise;</li>
          <li>make sure our staff and contractors with access are bound by confidentiality;</li>
          <li>keep reasonable security safeguards to prevent personal data breaches, as described on our <A href="/security">Security page</A>;</li>
          <li>use only the sub-processors listed in our Privacy Policy, under written terms that protect the data at least as well as these Terms, and update that list before we add or replace one, so you can object;</li>
          <li>tell you without undue delay after we become aware of a personal data breach affecting Customer Personal Data, with the information you need to meet your own duties to notify the Data Protection Board of India, other authorities and the people affected;</li>
          <li>help you, as far as reasonably possible, answer people&apos;s requests to use their rights;</li>
          <li>not use Customer Personal Data, recordings, transcripts or prompts to train AI models, and not sell it;</li>
          <li>delete Customer Personal Data within 30 days after your account is closed, except where the law requires us to keep it, and let you download it before then;</li>
          <li>give you, on reasonable request, the information needed to show that we meet these duties.</li>
        </ul>
        <p>
          <strong>6.4 International transfers.</strong> Customer Personal Data is stored and processed in the locations listed in our Privacy Policy. For personal data protected by the GDPR, the European Commission&apos;s Standard Contractual Clauses apply between us where needed. If you need a signed data processing agreement, write to <A href="mailto:privacy@claritiy.com">privacy@claritiy.com</A>.
        </p>

        <H2 id="ai">7. Call Recording, AI Output and Training</H2>
        <p>
          <strong>7.1 Recording.</strong> Recording is off by default and you switch it on per agent. When it is on, each call begins with a spoken recording notice, which cannot be switched off. You are responsible for any further consent the law requires for recording in your sector or in the caller&apos;s country. Recordings are kept for 90 days by default, or less under your retention setting.
        </p>
        <p>
          <strong>7.2 No training on your content.</strong> We do not use your recordings, transcripts, prompts, knowledge-base content or other Customer content to train AI models. We may use aggregated and de-identified usage data that cannot identify you or any person (such as call counts and durations) to operate, secure and improve the Services.
        </p>
        <p>
          <strong>7.3 AI output.</strong> AI agents can misunderstand callers or give wrong or incomplete answers. Write clear instructions, test agents before using them with the public, review transcripts, and do not use agents to give legal, medical or financial advice or to make decisions with legal effects on people without human review.
        </p>
        <p>
          <strong>7.4 AI identity.</strong> Our agents are built never to claim to be human and to say they are an AI assistant when asked. You must not instruct agents otherwise, and you must give any further AI disclosure the law requires (see the Addendum).
        </p>

        <H2 id="ip">8. Intellectual Property</H2>
        <p>
          <strong>8.1 Our property.</strong> The Services, including the software, APIs, models we provide, designs, documentation, trade marks and logos, belong to Claritiy Voice or its licensors. You may not copy, modify, reverse engineer or decompile them, or try to extract their source code or underlying models, except where the law allows this despite this restriction.
        </p>
        <p>
          <strong>8.2 Your licence.</strong> Subject to these Terms and an active plan, we give you a limited, non-exclusive, non-transferable and revocable licence to use the Services for your internal business purposes.
        </p>
        <p>
          <strong>8.3 Your content.</strong> You keep ownership of your content (agent instructions, knowledge-base documents, contact lists, recordings and transcripts). You give us a non-exclusive, worldwide, royalty-free licence to host, process and transmit it only as needed to provide the Services to you.
        </p>
        <p>
          <strong>8.4 AI-generated content.</strong> You may use the transcripts, summaries, voice output and analytics the Services produce for you (&quot;AI-Generated Content&quot;) for your business purposes. Similar output may be produced for other customers, and AI-Generated Content may not be protected by copyright.
        </p>
        <p>
          <strong>8.5 Restrictions.</strong> You may not: (a) use the Services or their output to build or train a competing product; (b) scrape or extract data, voice samples or model output from the Services by automated means outside our API; (c) remove proprietary notices; (d) resell or sublicense access to the Services, or offer AI voice output as a standalone product, without our written agreement; or (e) share API keys or credentials with unauthorised people.
        </p>
        <p>
          <strong>8.6 Feedback.</strong> If you send us suggestions, we may use them freely without paying you.
        </p>
        <p>
          <strong>8.7 Your name and logo.</strong> We will not use your name or logo in our marketing without your permission, which you can withdraw at any time by writing to us.
        </p>

        <H2 id="availability">9. Availability, Beta Features and High-Risk Use</H2>
        <p>
          <strong>9.1 Availability.</strong> We aim to keep the Services available at least 99.5% of the time each month, excluding planned maintenance (we try to announce it in advance) and events outside our control. Calls also depend on your carrier, telephone networks, our AI provider and the internet, which we do not control.
        </p>
        <p>
          <strong>9.2 Beta and trial features.</strong> Features marked beta, preview or trial are provided as they are and may change or be withdrawn.
        </p>
        <p>
          <strong>9.3 No emergency calls; high-risk use.</strong> The Services cannot be used to call emergency services (such as 112, 100, 101, 102, 108 or 911) and must not be relied on for emergency, medical, aviation, nuclear or other safety-critical purposes.
        </p>

        <H2 id="indemnity">10. Indemnity</H2>
        <p>
          <strong>10.1 By you.</strong> You will indemnify and defend Claritiy Voice, its officers, employees and agents against third-party claims, regulatory penalties, losses and reasonable legal costs arising from your content, your calls and messages, your breach of these Terms or the Addendum, or your breach of law (including telecom, privacy, consumer and telemarketing laws such as TRAI regulations, the DPDP Act, the GDPR or the US TCPA). We may take over the defence of such a claim at our own cost, and you will cooperate.
        </p>
        <p>
          <strong>10.2 By us.</strong> We will defend you against a third-party claim that the Services, used as permitted by these Terms, infringe that party&apos;s intellectual property rights, and pay damages finally awarded or a settlement we agree. This does not apply to claims caused by your content, by changes not made by us, by combining the Services with things we did not provide, or by use in breach of these Terms. This is our only obligation for such claims, subject to section 12.
        </p>

        <H2 id="warranty">11. Disclaimer</H2>
        <p>
          To the extent the law allows, the Services are provided &quot;as is&quot; and &quot;as available&quot;. We do not promise that they will be uninterrupted or error-free, that AI output will be accurate, or that the Services will meet every requirement you have, and we exclude implied warranties such as merchantability and fitness for a particular purpose. Nothing in these Terms excludes rights that cannot be excluded by law, including your rights under the Consumer Protection Act, 2019 where it applies.
        </p>

        <H2 id="liability">12. Limitation of Liability</H2>
        <p>
          To the extent the law allows: (a) neither party is liable for indirect, incidental, special or consequential losses, or for loss of profit, revenue, goodwill or data, even if warned of them; and (b) our total liability for all claims relating to the Services is limited to the amount you paid us for the Services in the 12 months before the event giving rise to the claim or, if you have not paid us anything, one hundred US dollars (USD 100) or its equivalent in Indian rupees.
        </p>
        <p>
          These limits do not apply to your payment obligations, your indemnity in section 10.1, your breach of section 5 (Acceptable Use) or the Addendum, or to liability that cannot be limited by law, such as liability for fraud.
        </p>

        <H2 id="termination">13. Suspension and Termination</H2>
        <p>
          <strong>13.1 By you.</strong> You can stop using the Services at any time. To close your account and have your data deleted, write to <A href="mailto:support@claritiy.com">support@claritiy.com</A> from your account email.
        </p>
        <p>
          <strong>13.2 By us.</strong> We may suspend or close your account, or stop specific calls or campaigns, if you breach these Terms or the Addendum, if we receive credible complaints of spam, fraud or harassment, if the law, a regulator or a telecom operator requires it, or if your use puts the Services, other customers or the public at risk. Where reasonable and lawful, we will tell you why first and give you a chance to fix the problem. We may also close accounts that have been inactive for 12 months after giving 30 days&apos; notice.
        </p>
        <p>
          <strong>13.3 Effect.</strong> When your account is closed, your right to use the Services ends, unused minutes lapse (unless the closure was our fault without cause, in which case we refund the unused part of your current plan), and we delete your data as described in section 6.3 and our Privacy Policy. Sections that by their nature should continue (including 4, 6, 8, 10, 11, 12, 15 and 16) survive.
        </p>

        <H2 id="changes">14. Changes to the Services and these Terms</H2>
        <p>
          We improve the Services continually and may change or remove features. If we remove a feature you rely on in a way that materially reduces a plan you have already paid for, we will offer you a pro-rated refund of the unused part. We may update these Terms; we will show the new date at the top and, for material changes, tell you by email or in the dashboard at least 15 days before they take effect. If you do not agree to a change, stop using the Services before it takes effect; continuing to use them afterwards means you accept it.
        </p>

        <H2 id="export">15. Sanctions and Export Control</H2>
        <p>
          You confirm that you are not located in, or acting for anyone in, a country or territory under comprehensive sanctions, and that you are not on a sanctions list of India, the United Nations, or (where they apply to you or our providers) the United States, the European Union or the United Kingdom. You must not use the Services in breach of applicable export control or sanctions laws.
        </p>

        <H2 id="law">16. Governing Law and Disputes</H2>
        <p>
          <strong>16.1 Governing law.</strong> These Terms are governed by the laws of India.
        </p>
        <p>
          <strong>16.2 Talk to us first.</strong> If you have a dispute with us, write to <A href="mailto:support@claritiy.com">support@claritiy.com</A> describing it. Both of us will try in good faith to settle it within 30 days.
        </p>
        <p>
          <strong>16.3 Courts.</strong> If it is not settled, the courts at the place of Claritiy Voice&apos;s registered office in India have exclusive jurisdiction, and both of us submit to them. This does not stop either party from seeking urgent interim relief from any competent court, and it does not remove any right you have to bring a complaint before a consumer commission under the Consumer Protection Act, 2019, or before a court or authority of your own country where the law gives you that right.
        </p>

        <H2 id="general">17. General</H2>
        <p>
          <strong>17.1 Entire agreement and order of precedence.</strong> These Terms, the Addendum, the Privacy Policy and any order form or written agreement signed by both of us are the whole agreement. If they conflict, a signed written agreement wins, then the Addendum (for calling and messaging), then these Terms.
        </p>
        <p>
          <strong>17.2 Severability and waiver.</strong> If any part of these Terms is found unenforceable, it is limited to the minimum extent necessary and the rest stays in force. Not enforcing a right is not a waiver of it.
        </p>
        <p>
          <strong>17.3 Assignment.</strong> You may not transfer these Terms without our written consent. We may transfer them to a company that takes over our business or the Services, after telling you, provided your rights under these Terms are not reduced.
        </p>
        <p>
          <strong>17.4 Force majeure.</strong> Neither party is liable for delay or failure caused by events beyond its reasonable control, such as natural disasters, war, riots, epidemics, government orders, power or network failures or cable cuts. Payment obligations are not excused. The affected party will try to limit the impact.
        </p>
        <p>
          <strong>17.5 Notices.</strong> We send notices to your account email or show them in the dashboard. You send notices to <A href="mailto:support@claritiy.com">support@claritiy.com</A>.
        </p>

        <H2 id="contact">18. Contact and Grievance Officer</H2>
        <p>
          Questions about the Services, your bill or these Terms: <A href="mailto:support@claritiy.com">support@claritiy.com</A>.
        </p>
        <p>
          Complaints, including about personal data: Grievance Officer, Claritiy Voice Solutions, <A href="mailto:privacy@claritiy.com">privacy@claritiy.com</A>. We acknowledge complaints within 48 hours and aim to resolve them within 30 days.
        </p>

        <hr className="my-12 border-[color:var(--pa-line,#CBC8BE)]" />

        <h2 id="addendum" className="font-sora text-3xl font-extrabold text-ink mt-8 mb-6 scroll-mt-28">ADDENDUM: CALLING, MESSAGING AND AI VOICE COMPLIANCE</h2>
        <p>
          This Addendum forms part of the Terms and applies to every call, campaign, message and recording made through the Services. The rules depend on where the person you call is. You are responsible for knowing and following the rules for every place you call; the summaries below are not legal advice and do not list every rule. We may suspend calls or campaigns that appear to break them.
        </p>

        <H3 id="india">A. Calls and messages to Indian numbers</H3>
        <p>
          These are governed by the Telecommunications Act, 2023, the Telecom Commercial Communications Customer Preference Regulations, 2018 of the Telecom Regulatory Authority of India (TRAI) as amended (&quot;TCCCPR&quot;), the DPDP Act, the Consumer Protection Act, 2019, and sector rules. In particular you must:
        </p>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>Registration and number series:</strong> make commercial calls (promotional, service or transactional) only with the registrations, headers and number series TRAI requires, currently the 140 series for promotional calls and the 1600 series for service and transactional calls where TRAI or your regulator requires it, and not from ordinary 10-digit numbers where the TCCCPR forbids it. Your carrier can tell you what applies to your numbers.</li>
          <li><strong>Do Not Disturb:</strong> not make promotional calls to numbers registered on the National Customer Preference Register (DND) unless you hold the person&apos;s consent recorded in the way the TCCCPR requires.</li>
          <li><strong>Calling hours:</strong> make promotional calls only between 9:00 a.m. and 9:00 p.m. IST. The Services do not impose these hours on their own; set your campaign&apos;s calling hours so that it stays within them.</li>
          <li><strong>Opt-outs:</strong> stop calling anyone who asks you to, at once. The Services keep an opt-out list per workspace and skip those numbers in campaigns; you must also honour opt-outs given to you in other ways.</li>
          <li><strong>Personal data:</strong> give the notice and obtain the consent the DPDP Act requires for the people in your contact lists, and use their data only for the purpose they agreed to.</li>
          <li><strong>Identify yourself:</strong> make sure the agent says at the start of each call which business is calling and why, and never claims to be a person or another organisation.</li>
          <li><strong>Recording:</strong> announce recording before it starts (the Services do this when recording is on) and obtain any further consent your sector requires.</li>
          <li><strong>Sector rules:</strong> lenders and recovery agents must follow the Reserve Bank of India&apos;s rules (including calling borrowers only between 8:00 a.m. and 7:00 p.m. and never using threats or harassment); insurers, brokers and other regulated entities must follow their regulator&apos;s rules (IRDAI, SEBI, PFRDA and others).</li>
        </ul>

        <H3 id="us">B. Calls and messages to numbers in the United States</H3>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>AI voice counts as an artificial voice.</strong> The FCC has confirmed that AI-generated voices are &quot;artificial or prerecorded voice&quot; under the Telephone Consumer Protection Act (47 U.S.C. &sect; 227, &quot;TCPA&quot;) and 47 C.F.R. &sect; 64.1200. AI voice calls need the same consent as prerecorded calls.</li>
          <li><strong>Consent:</strong> telemarketing or advertising calls to mobile or residential numbers need prior express written consent that names you, discloses that calls may use an artificial or AI voice, states that consent is not a condition of purchase, and is signed (e-signatures allowed). Informational calls need prior express consent. You must obtain, record and keep proof of consent; we do not obtain consent for you.</li>
          <li><strong>Do Not Call:</strong> scrub lists against the National Do Not Call Registry at least every 31 days, keep an internal do-not-call list, and honour requests within the time the law sets (and revocations made in any reasonable way, including by saying &quot;stop calling&quot; on a call).</li>
          <li><strong>Calling hours:</strong> only between 8:00 a.m. and 9:00 p.m. in the called person&apos;s time zone, or the narrower hours of the relevant state.</li>
          <li><strong>Disclosures:</strong> identify the business and the purpose at the start of the call, provide an automated opt-out where required, and give any AI disclosure required by state law.</li>
          <li><strong>Recording:</strong> some states require every party&apos;s consent to recording; announce recording and obtain consent when calling them.</li>
          <li><strong>Caller ID:</strong> never send misleading caller ID (Truth in Caller ID Act, 47 U.S.C. &sect; 227(e)). Do not call emergency lines, hospital or care-home patient rooms, or paging services with automated or AI calls.</li>
          <li>Also follow the Telemarketing Sales Rule, the FTC Act and state telemarketing and wiretapping laws.</li>
        </ul>

        <H3 id="eu">C. Calls to numbers in the European Union, the United Kingdom and other countries</H3>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>AI disclosure:</strong> under Article 50 of the EU AI Act, people must be told they are interacting with an AI system at the start of the interaction, unless it is obvious. Configure your agent&apos;s greeting to say so on calls to the EU.</li>
          <li><strong>Privacy and marketing:</strong> follow the GDPR, the ePrivacy rules of each EU country, and in the UK the UK GDPR and PECR (including the Telephone Preference Service); many countries require prior consent for automated marketing calls.</li>
          <li><strong>Other countries:</strong> follow the telemarketing, privacy, AI disclosure and recording laws of each country you call.</li>
        </ul>

        <H3 id="records">D. Records and data minimisation (all countries)</H3>
        <ul className="list-disc pl-6 space-y-2">
          <li>Keep records of consent (how and when it was given, what the person was told, and the number) for at least five years or longer where the law requires. The Services do not keep these records for you.</li>
          <li>Upload only the data a campaign needs (for example the phone number, name and appointment time), never the prohibited data listed in section 4.1.</li>
          <li>We may ask for evidence of consent or registration when we receive a complaint or a request from a regulator or telecom operator, and you must provide it promptly.</li>
        </ul>
      </div>
    </div>
  );
}
