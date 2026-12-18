import type { ReactNode } from 'react';

/**
 * Privacy Policy. Every statement here must match what the product really does (owner request
 * 2026-12-18: align with Indian and global law). The facts it relies on are listed in
 * docs/COMPLIANCE_NOTES.md "Legal pages rewrite (2026-12-18)"; change them together.
 */

const H2 = ({ id, children }: { id?: string; children: ReactNode }) => (
  <h2 id={id} className="font-sora text-2xl font-bold text-ink mt-10 mb-4 scroll-mt-28">{children}</h2>
);
const H3 = ({ id, children }: { id?: string; children: ReactNode }) => (
  <h3 id={id} className="font-sora text-xl font-bold text-ink mt-6 mb-3 scroll-mt-28">{children}</h3>
);
const H4 = ({ children }: { children: ReactNode }) => (
  <h4 className="font-sora text-lg font-bold text-ink mt-4 mb-2">{children}</h4>
);
const Code = ({ children }: { children: ReactNode }) => (
  <code className="text-xs bg-[color:var(--pa-card2,#F1F5F9)] px-1 py-0.5 rounded break-all">{children}</code>
);
const A = ({ href, children }: { href: string; children: ReactNode }) => {
  const external = href.startsWith('http');
  return (
    <a href={href} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined} className="text-mint-primary hover:underline break-words">
      {children}
    </a>
  );
};

const CONTENTS: Array<[string, string]> = [
  ['who-we-are', '1. Who we are and our two roles'],
  ['what-we-collect', '2. Personal data we collect'],
  ['google', '3. Google Sign-In and Google Calendar'],
  ['how-we-use', '4. Why we use personal data'],
  ['ai', '5. AI processing, recording and automated decisions'],
  ['sharing', '6. Who we share personal data with'],
  ['integrations', '7. Integration and connector data'],
  ['transfers', '8. Where personal data is stored'],
  ['retention', '9. How long we keep personal data'],
  ['security', '10. How we protect personal data'],
  ['rights', '11. Your rights and how to use them'],
  ['callers', '12. If one of our customers called you'],
  ['children', '13. Children'],
  ['cookies', '14. Cookies and browser storage'],
  ['marketing', '15. Service emails and marketing'],
  ['grievance', '16. Grievance Officer and contact'],
  ['changes', '17. Changes to this policy'],
];

const PURPOSES: Array<[string, string, string]> = [
  ['Create and run your account, agents, calls and campaigns; provide support', 'Your consent at sign-up, and data you give us voluntarily to receive the service', 'Performance of our contract with you'],
  ['Process calls and caller data for our customers', 'On the customer\u2019s instructions (we are its Data Processor)', 'On the customer\u2019s instructions (Article 28)'],
  ['Payments, invoices and tax records', 'Compliance with law (GST and income-tax record keeping)', 'Contract; legal obligation'],
  ['Security, fraud and abuse prevention, sign-up checks', 'Your consent; and uses the law permits to keep services safe', 'Legitimate interest in keeping the Services safe'],
  ['Service emails (verification, receipts, security, plan status)', 'Your consent at sign-up', 'Contract; legitimate interest'],
  ['Answering enquiries from the website', 'Your consent, recorded with its wording and time', 'Consent'],
  ['Complying with law, court orders and lawful requests', 'Compliance with law', 'Legal obligation'],
];

const PROVIDERS: Array<[string, string, string]> = [
  ['Supabase', 'Sign-in and the main database', 'United States (AWS)'],
  ['Render', 'Application servers that run the Services and calls', 'Singapore'],
  ['Vercel', 'Hosting of the website and dashboard', 'Global network'],
  ['Google (Gemini API)', 'AI processing of calls, transcripts, AI features and the website assistant', 'Global'],
  ['Google (Sign-In, Calendar)', 'Only if you use them (section 3)', 'Global'],
  ['Razorpay', 'Payments', 'India'],
  ['Resend', 'Sending service emails', 'United States'],
  ['Telephone carriers', 'Connecting calls: the licensed carrier you connect, or the one that serves your number', 'India and the carrier\u2019s countries'],
  ['Google Fonts and Fontshare', 'Website fonts (they receive your IP address when the fonts load)', 'Global'],
];

const cell = 'p-2 border border-[color:var(--pa-line,#CBC8BE)]';

export default function Privacy() {
  return (
    <div className="pt-32 px-6 max-w-4xl mx-auto pb-32 bg-[color:var(--pa-page,#E5E3DC)] min-h-screen text-[color:var(--pa-body,#262523)] font-sans">
      <div className="space-y-4 mb-12">
        <span className="text-xs font-bold text-[color:var(--pa-ink,#121212)] uppercase tracking-wider bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] px-3 py-1 rounded-[var(--pa-r-chip,2px)] font-mono">
          PRIVACY POLICY
        </span>
        <h1 className="text-4xl md:text-5xl font-extrabold text-[color:var(--pa-ink,#121212)] leading-tight">Privacy Policy</h1>
        <p className="text-xs font-bold text-[color:var(--pa-mute,#5E5D57)] font-mono">Last Updated: December 18, 2026</p>
      </div>

      <div className="prose prose-lg text-[color:var(--pa-body,#262523)] text-sm md:text-base leading-relaxed space-y-6 bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] p-6 md:p-12 rounded-[var(--pa-r-card,2px)] break-words">
        <p>
          This Privacy Policy explains how Claritiy Voice Solutions (&quot;Claritiy Voice&quot;, &quot;we&quot;, &quot;us&quot; or &quot;our&quot;) collects, uses, shares and protects personal data when you visit www.claritiy.com, create or use an account on our AI voice agent platform, talk to our website assistant, or otherwise contact us (together, the &quot;Services&quot;).
        </p>
        <p>
          It is written to meet India&apos;s Digital Personal Data Protection Act, 2023 and the Digital Personal Data Protection Rules, 2025 (together, the &quot;DPDP Act&quot;) and the Information Technology Act, 2000 and its rules, and, for people there, the EU and UK General Data Protection Regulation (&quot;GDPR&quot;) and California privacy law (CCPA/CPRA). Where a law that applies to you gives you more protection than this policy, that law applies.
        </p>

        <div className="bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-5 space-y-2 not-prose text-sm">
          <p className="font-bold text-[color:var(--pa-ink,#121212)]">In short</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>We collect only what we need to run your account, your AI agents and your billing.</li>
            <li>We do not sell personal data, we do not show ads, and our website uses no advertising or analytics trackers.</li>
            <li>We do not use your call recordings, transcripts or prompts to train AI models.</li>
            <li>Call recording is off until you switch it on for an agent; callers then hear a recording notice first.</li>
            <li>You can ask us to show, correct or delete your personal data at any time: <A href="mailto:privacy@claritiy.com">privacy@claritiy.com</A>.</li>
          </ul>
        </div>

        <nav aria-label="Contents" className="not-prose text-sm">
          <p className="font-bold text-[color:var(--pa-ink,#121212)] mb-2">Contents</p>
          <ol className="grid sm:grid-cols-2 gap-x-6 gap-y-1">
            {CONTENTS.map(([id, label]) => (
              <li key={id}><a href={`#${id}`} className="text-mint-primary hover:underline">{label}</a></li>
            ))}
          </ol>
        </nav>

        <H2 id="who-we-are">1. Who we are and our two roles</H2>
        <p>
          Claritiy Voice Solutions is a business based in India. We handle personal data in two different roles, and your rights depend on which one applies:
        </p>
        <ul className="list-disc pl-6 space-y-2">
          <li>
            <strong>As a Data Fiduciary (GDPR: &quot;controller&quot;)</strong> for our own business: our website and website assistant, your account and login, billing and invoices, support, security, and our communications with customers and prospective customers.
          </li>
          <li>
            <strong>As a Data Processor (GDPR: &quot;processor&quot;)</strong> for our customers: when a business uses Claritiy Voice to make or answer calls, the personal data of the people it calls or who call it (phone numbers, what they say, transcripts, recordings, contact lists, details captured on the call) is that business&apos;s data. The business decides why and how it is used and is the Data Fiduciary for it; we process it only on the business&apos;s instructions and under the data processing terms in our <A href="/terms">Terms of Service</A>.
          </li>
        </ul>

        <H2 id="what-we-collect">2. Personal data we collect</H2>
        <H3>Data you give us</H3>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>Account and sign-up:</strong> full name, email address, contact phone number with its country code, account type (individual, company or agency), your password (kept only by our sign-in provider as a one-way hash, never readable by us), and the record of your acceptance of our Terms (version and time).</li>
          <li><strong>Team members:</strong> name, email and role of the people you invite to your workspace.</li>
          <li><strong>Billing:</strong> the plan you buy, amounts, payment status and references, invoice details and, if you give them, your GSTIN and billing address. Card, UPI and bank details are entered on our payment partner&apos;s (Razorpay&apos;s) checkout; we never receive or store full card numbers, CVVs or UPI PINs.</li>
          <li><strong>Telephone carrier connection:</strong> if you connect your own telephone carrier account, its account identifier and API credentials (stored encrypted and never shown back in full) and the phone numbers on it. Your carrier verifies your identity (KYC) itself, under its own terms.</li>
          <li><strong>Identity verification, only for numbers bought through us before 18 December 2026:</strong> business name, PAN, GSTIN, address and verification status, as Indian telecom rules require for issuing a phone number. Aadhaar was verified only through DigiLocker; we did not receive or store Aadhaar numbers or copies of Aadhaar cards.</li>
          <li><strong>Your agents and content:</strong> agent instructions (prompts), greetings, knowledge-base documents and web pages you add, contact lists and campaign data you upload, and settings.</li>
          <li><strong>Support and enquiries:</strong> what you write to us, and the details you enter in our contact or demo forms.</li>
        </ul>

        <H3>Data created when our customers&apos; agents make or take calls (processed for the customer)</H3>
        <ul className="list-disc pl-6 space-y-2">
          <li>Phone numbers of the caller and the called party, call date, time, duration, status and minutes used.</li>
          <li>The live audio of the call, processed in real time to produce the agent&apos;s replies (section 5).</li>
          <li>Transcripts, summaries, details captured on the call (for example a name, an appointment time or a reason for calling) and call outcomes. If the customer switches on PII redaction, card numbers, bank account numbers, tax identifiers and similar details are masked before the transcript is stored.</li>
          <li>Recordings, only for agents where the customer has switched recording on.</li>
          <li>Appointments booked, WhatsApp messages sent with the caller&apos;s agreement, and call transfers (section 7).</li>
          <li>Opt-out requests (&quot;do not call me again&quot;), so the customer&apos;s campaigns skip those numbers.</li>
        </ul>

        <H3>Data collected automatically</H3>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>Server and security logs:</strong> IP address, browser and device type, the page or API address requested, time, and errors. We use them to run the Services securely, stop abuse and fix problems.</li>
          <li><strong>Sign-up checks:</strong> to stop fake and automated sign-ups we check that your email&apos;s domain can receive mail (a lookup of the domain only, never of your mailbox), compare the domain with public lists of throwaway email services, and use a hidden form field that only bots fill in.</li>
          <li><strong>Website assistant limits:</strong> daily message and voice-minute counts tied to a one-way code made from your IP address (not the address itself).</li>
          <li>We do not collect precise location, and we do not use advertising identifiers, tracking pixels or session-recording tools.</li>
        </ul>

        <H3>Website assistant (chat and voice) and contact requests</H3>
        <p>
          Our website has an AI assistant you can type or talk to. What you type or say is sent to our AI provider only to produce the answer, together with passages from our own website; we do not store the text of these chats or any audio. Your browser keeps the current chat in its session storage until you close the tab. Please do not share sensitive personal data in the chat.
        </p>
        <p>
          If you ask us to contact you through the assistant, we store the details you enter (name, phone number and/or email, company and message), the consent you gave with its exact wording and time, and whether you used chat or voice. We use them only to answer your enquiry, by phone, WhatsApp or email. They are deleted automatically 12 months after your last update, or earlier if you ask us.
        </p>

        <H3>Data from other sources</H3>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>Google</strong>, if you sign in with Google or connect Google Calendar (section 3).</li>
          <li><strong>Razorpay:</strong> payment status and transaction references for your purchases.</li>
          <li><strong>Telephone carriers:</strong> call status, duration, numbers, routing and error information needed to connect and bill calls, and the verification status of carrier accounts.</li>
          <li><strong>Meta (WhatsApp)</strong>, if a customer connects its WhatsApp Business account: delivery and read statuses and replies to its messages.</li>
        </ul>

        <H2 id="google">3. Google Sign-In and Google Calendar</H2>
        <p>
          You can sign in with Google (OAuth 2.0), and you can connect Google Calendar so that your AI agents can check availability and book appointments during calls. Google Calendar is connected separately, from Dashboard &gt; Integrations.
        </p>
        <H4>What Google data we access</H4>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>Profile and identity:</strong> your name, email address and profile picture, only to sign you in and manage your account.</li>
          <li><strong>Free/busy availability (<Code>https://www.googleapis.com/auth/calendar.freebusy</Code>):</strong> only busy and free time ranges, to compute open slots during calls and avoid double-booking. We do not read the titles, notes, descriptions or guests of your existing events.</li>
          <li><strong>Event scheduling (<Code>https://www.googleapis.com/auth/calendar.events</Code>):</strong> only to create, move or cancel the appointments that callers request from your agents.</li>
        </ul>
        <p>We do not request access to Gmail, Google Drive, Google Photos, Google Contacts or any other Google service.</p>
        <H4>How we use, store and delete it</H4>
        <ul className="list-disc pl-6 space-y-2">
          <li>Google user data is used only for sign-in and for the scheduling features you see in the product. It is never used for advertising, never sold, and never used to train, retrain or improve AI or machine-learning models.</li>
          <li>Google access and refresh tokens are encrypted at rest with AES-256-GCM. Free/busy answers are kept in memory for at most 30 seconds and never written to disk.</li>
          <li>Our staff do not look at your calendar data unless you ask us to, for troubleshooting.</li>
          <li>When you disconnect Google Calendar in Dashboard &gt; Integrations, we revoke the token at Google (<Code>https://oauth2.googleapis.com/revoke</Code>) and delete it from our database. You can also remove our access at any time in your <A href="https://myaccount.google.com/permissions">Google Account permissions</A>.</li>
        </ul>
        <H4>Google Limited Use</H4>
        <p className="font-medium text-ink">
          Claritiy Voice&apos;s use and transfer to any other app of information received from Google APIs will adhere to the <A href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</A>, including the Limited Use requirements. If we ever ask for more Google permissions, we will update this policy and ask for your consent first.
        </p>

        <H2 id="how-we-use">4. Why we use personal data (purposes and legal grounds)</H2>
        <div className="not-prose overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm border border-[color:var(--pa-line,#CBC8BE)]">
            <thead className="bg-[color:var(--pa-card2,#DFDCD4)] text-left">
              <tr>
                <th className={cell}>Purpose</th>
                <th className={cell}>India (DPDP Act)</th>
                <th className={cell}>EU/UK (GDPR)</th>
              </tr>
            </thead>
            <tbody>
              {PURPOSES.map(([p, i, g]) => (
                <tr key={p} className="align-top">
                  <td className={cell}>{p}</td>
                  <td className={cell}>{i}</td>
                  <td className={cell}>{g}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Where we rely on your consent you can withdraw it at any time, as easily as you gave it, by writing to <A href="mailto:privacy@claritiy.com">privacy@claritiy.com</A>. Withdrawal does not affect processing already done, and we may then be unable to provide the part of the Services that needs it (for example, we cannot run an account without an email address).
        </p>

        <H2 id="ai">5. AI processing, call recording and automated decisions</H2>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>Live calls:</strong> call audio is streamed in real time to our AI provider (Google Gemini) to understand the caller and produce the agent&apos;s spoken replies. Live audio is processed in memory and not stored unless recording is on.</li>
          <li><strong>Other AI features</strong> (transcripts and summaries, knowledge-base search, Prompt Coach, Test Lab and the website assistant) also send the relevant text or audio to our AI provider, only to produce the result.</li>
          <li><strong>No model training on your content:</strong> we do not use customers&apos; recordings, transcripts, prompts or knowledge-base content to train AI models. We may use aggregated, de-identified usage figures (such as call counts and durations) to run and improve the Services.</li>
          <li><strong>Recording:</strong> off by default. When a customer switches it on for an agent, every call starts with a spoken recording notice before recording begins. Recordings are played only through short-lived private links and are deleted after 90 days by default, or sooner under the customer&apos;s retention setting.</li>
          <li><strong>AI identity:</strong> our agents are built never to claim to be human. If a caller asks whether they are speaking to a person or an AI, the agent says it is an AI assistant. Customers must also give any AI disclosure that the law of the caller&apos;s location requires (for example the EU AI Act).</li>
          <li><strong>Automated decisions:</strong> we do not make decisions about you that have legal or similarly significant effects based solely on automated processing. Sign-up and fraud checks may block a sign-up automatically; you can ask a person to review it by writing to us.</li>
        </ul>

        <H2 id="sharing">6. Who we share personal data with</H2>
        <p>
          We do not sell personal data, and we do not share it for cross-context behavioural advertising. We share it only with the service providers below, who process it on our behalf under contracts that require them to protect it and use it only to provide their service to us:
        </p>
        <div className="not-prose overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm border border-[color:var(--pa-line,#CBC8BE)]">
            <thead className="bg-[color:var(--pa-card2,#DFDCD4)] text-left">
              <tr>
                <th className={cell}>Provider</th>
                <th className={cell}>What it does for us</th>
                <th className={cell}>Location</th>
              </tr>
            </thead>
            <tbody>
              {PROVIDERS.map(([p, w, l]) => (
                <tr key={p} className="align-top">
                  <td className={`${cell} font-medium`}>{p}</td>
                  <td className={cell}>{w}</td>
                  <td className={cell}>{l}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>We also disclose personal data:</p>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>To the services you connect</strong>, when you or your team tell us to (section 7).</li>
          <li><strong>To authorities</strong>, when Indian or other applicable law, a court order or a lawful request from a government agency requires it, and to protect the rights, safety and security of our customers, the public or Claritiy Voice.</li>
          <li><strong>In a business transfer</strong> (merger, acquisition or sale of assets), to the new owner, who must keep honouring this policy.</li>
        </ul>
        <p>We will update the table above before we add or replace a provider that handles personal data.</p>

        <H3 id="staff-access">Access to your account by authorised Claritiy staff</H3>
        <p>
          To provide support, fix problems, keep the Services secure and comply with the law, authorised Claritiy Voice staff may access your account and dashboard, view its contents (including agents, call records, transcripts and recordings) and make changes on your behalf. This access is limited to authorised personnel and needs a recorded reason; each support session lasts at most 60 minutes, and every change made during it is written to an internal audit log. It never includes making payments, changing your login details or password, deleting your account, submitting identity documents, or viewing saved API keys.
        </p>

        <H2 id="integrations">7. Integration and connector data</H2>
        <p>
          When you connect another service to Claritiy Voice, we send it the data your settings say to send, at your direction. That service then handles the data under its own terms and privacy policy, and you are responsible for having the right to send the data there. This includes:
        </p>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>Webhooks:</strong> call results (outcome, captured details, transcript) sent to the web address you enter, signed with an <Code>X-Claritiy-Signature</Code> header so you can check they came from us. We refuse addresses on private or internal networks.</li>
          <li><strong>MCP servers and agent tools:</strong> the details a caller gives during a call that the tool needs (for example an order number), sent to the tool server you configure.</li>
          <li><strong>API keys:</strong> software you or your developers build (for example with n8n, Make or Zapier) can start calls and read results through our API with your key. Keys are shown once, stored only as hashes, and can be revoked at any time.</li>
          <li><strong>WhatsApp (Meta):</strong> if you connect your WhatsApp Business account, your agent sends an approved template message only to the person on the call and only after that person agrees during the call. We store the recipient&apos;s number, the template and the values filled in, the time of the agreement with a short excerpt of what was said, delivery statuses and replies, including opt-outs such as &quot;STOP&quot;. Your access token and app secret are stored encrypted.</li>
          <li><strong>Call transfers:</strong> when an agent hands a live call to a person, the call is connected to the number you set. We record where the call went and the outcome and, for a hand-off to another AI agent, a short summary so the caller does not have to repeat themselves.</li>
          <li><strong>Google Calendar:</strong> see section 3.</li>
        </ul>

        <H2 id="transfers">8. Where personal data is stored (international transfers)</H2>
        <p>
          Our main database is hosted in the United States and our application servers in Singapore, so personal data is transferred outside India and, for people in the EU or UK, outside the EEA and UK. The DPDP Act allows transfers outside India except to countries the Government of India restricts; we will stop any transfer to a restricted country. For EU and UK personal data we rely on the European Commission&apos;s Standard Contractual Clauses (with the UK addendum) or another lawful transfer mechanism offered by our providers. Write to us for a copy of the relevant safeguards.
        </p>

        <H2 id="retention">9. How long we keep personal data</H2>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>Account data:</strong> while your account is open. After you ask us to close it, we delete it within 30 days, except what the law requires us to keep.</li>
          <li><strong>Call records and transcripts:</strong> until the customer deletes them, or automatically after the retention period the customer sets for its workspace.</li>
          <li><strong>Recordings:</strong> 90 days by default, or sooner under the customer&apos;s retention setting.</li>
          <li><strong>Payments and invoices:</strong> 8 years, as Indian tax law (GST and income-tax rules) requires.</li>
          <li><strong>Website enquiries and sales contacts:</strong> 12 months after the last update, or sooner on request.</li>
          <li><strong>Consent records</strong> (what was agreed and when): as long as the related data is kept, and longer where the law requires us to prove consent.</li>
          <li><strong>Security and audit logs:</strong> as long as needed to keep the Services secure and investigate incidents, and as long as Indian law requires.</li>
        </ul>
        <p>When a period ends we delete the data or make it anonymous.</p>

        <H2 id="security">10. How we protect personal data</H2>
        <p>
          We use reasonable security safeguards, including encryption in transit (TLS) for all traffic and call audio, encryption at rest, separate application-level encryption (AES-256-GCM) for calendar tokens and carrier and WhatsApp credentials, strict separation of each customer&apos;s data, role-based access, short-lived private links for recordings, rate limits, verified webhooks and audit logs of staff access. Our <A href="/security">Security page</A> describes them in more detail.
        </p>
        <p>
          No system is perfectly secure. If a personal data breach happens, we will inform the Data Protection Board of India and the affected people as the DPDP Act requires, report cyber security incidents to CERT-In within the time Indian law sets, tell affected customers without undue delay so they can meet their own duties, and meet GDPR breach-notification duties where they apply.
        </p>

        <H2 id="rights">11. Your rights and how to use them</H2>
        <p>Depending on where you live, you have the right to:</p>
        <ul className="list-disc pl-6 space-y-2">
          <li><strong>Access:</strong> get a summary of the personal data we hold about you, what we do with it and who we shared it with.</li>
          <li><strong>Correction and completion:</strong> have wrong or incomplete data fixed or updated.</li>
          <li><strong>Erasure:</strong> have your personal data deleted, unless the law requires us to keep it.</li>
          <li><strong>Withdraw consent</strong> at any time, as easily as you gave it.</li>
          <li><strong>Grievance redressal:</strong> complain to our Grievance Officer (section 16) and get an answer.</li>
          <li><strong>Nominate</strong> someone to use your rights if you die or become unable to (India).</li>
          <li><strong>EU and UK:</strong> also restrict or object to processing, receive your data in a portable format, and complain to your data protection authority.</li>
          <li><strong>California:</strong> also know what we collect, delete and correct it, and not be treated differently for using your rights. We do not sell or share personal information, so there is nothing to opt out of.</li>
        </ul>
        <p>
          To use any right, email <A href="mailto:privacy@claritiy.com">privacy@claritiy.com</A> from the email address on your account (or tell us how we can verify you). We may ask for information to confirm your identity before acting. We reply within 30 days, and in any case within the time the law sets. Using your rights is free.
        </p>

        <H2 id="callers">12. If one of our customers called you</H2>
        <p>
          The business that called you (or that you called) decides how your data is used, and is the right place to start: ask it to stop calling you, or to show, correct or delete your data. If you tell its agent during a call that you do not want to be called again, that request is recorded so its campaigns skip your number. If you cannot reach the business, or are unsure which business it was, write to <A href="mailto:privacy@claritiy.com">privacy@claritiy.com</A> with the number that called you and the date, and we will pass your request to the business and help it respond.
        </p>

        <H2 id="children">13. Children</H2>
        <p>
          The Services are for businesses and adults. They are not meant for anyone under 18, and we do not knowingly collect personal data from children or track children or target advertising at them. If we learn that we have collected a child&apos;s personal data without verifiable consent from a parent or lawful guardian, we will delete it. If you believe a child has given us personal data, please write to us.
        </p>

        <H2 id="cookies">14. Cookies and browser storage</H2>
        <p>
          We use only what is strictly necessary for the Services to work: your browser&apos;s storage keeps your sign-in session, your settings and, for the website assistant, the current chat until you close the tab. We do not use advertising cookies, analytics or tracking pixels, or session-recording tools. Our payment partner&apos;s checkout (Razorpay) loads only when you start a payment and may set its own cookies for security and fraud prevention. Because these are all essential, there is no cookie banner; if we ever add optional cookies, we will ask for your consent first.
        </p>

        <H2 id="marketing">15. Service emails and marketing</H2>
        <p>
          We send the service emails needed to run your account (sign-up verification, password reset, receipts and invoices, security notices, verification and plan status). We send marketing emails or messages only if you have agreed to receive them, and each one lets you unsubscribe.
        </p>

        <H2 id="grievance">16. Grievance Officer and contact</H2>
        <p>
          Questions, requests and complaints about personal data go to our Grievance Officer, who can also answer questions about how we process your personal data:
        </p>
        <p>
          Grievance Officer, Claritiy Voice Solutions<br />
          Email: <A href="mailto:privacy@claritiy.com">privacy@claritiy.com</A>
        </p>
        <p>
          We acknowledge complaints promptly and resolve them within 30 days (and in any case within the time the DPDP Act and its rules allow). If you are not satisfied with our answer, you can complain to the Data Protection Board of India; in the EU or UK, to your local data protection authority. Security problems can be reported to <A href="mailto:security@claritiy.com">security@claritiy.com</A>.
        </p>

        <H2 id="changes">17. Changes to this policy</H2>
        <p>
          We update this policy when our practices or the law change, and show the date of the last update at the top. If a change materially affects how we use your personal data, we will tell you by email or in the dashboard before it takes effect and, where the law requires, ask for your consent again.
        </p>
      </div>
    </div>
  );
}
