import { Lock, Server, Key, EyeOff, Mail, ShieldCheck, Webhook, Gauge, UserCog, Database } from "lucide-react";

/**
 * Security architecture page. Every statement here is checked against the code (see
 * docs/COMPLIANCE_NOTES.md "Legal pages rewrite (2026-12-18)") and scanned by
 * server/scripts/test_marketing_claims.js. Do not add certifications or timings we cannot prove.
 */
export default function Security() {
  const securityPillars = [
    {
      icon: Lock,
      title: "Encryption in Transit and at Rest",
      desc: "The website, dashboard, API and call audio stream between the carrier and our servers all use TLS. The database is encrypted at rest (AES-256) by our hosting provider. On top of that, the application encrypts secrets such as calendar tokens, carrier credentials and agent tool secrets with AES-256-GCM before storing them."
    },
    {
      icon: Database,
      title: "Workspace Isolation",
      desc: "Every query on customer data is filtered by the workspace that owns it, so one customer can never read or change another's agents, calls, contacts or recordings. Automated security tests check this on every release."
    },
    {
      icon: Key,
      title: "Sign-in, Roles and API Keys",
      desc: "Passwords are handled by our authentication provider and stored only as salted hashes. Email addresses must be confirmed before a workspace opens. Team members get one of four roles (admin, developer, analyst or viewer). API keys are shown once, stored only as a hash and can be revoked at any time."
    },
    {
      icon: UserCog,
      title: "Controlled Staff Access",
      desc: "Our staff can open a customer's dashboard only through a single-use support link created with a recorded reason. A support session lasts at most 60 minutes, and every change made in it is written to an audit log. Staff cannot make payments, change login details or view saved API keys."
    },
    {
      icon: Webhook,
      title: "Signed Webhooks and SSRF Protection",
      desc: "Webhooks from carriers and our payment partner are rejected unless their signature checks out (constant-time comparison; a missing or wrong signature is refused). Webhooks we send to you are signed with HMAC-SHA256. Webhook, connector and knowledge-base URLs that point to private or internal network addresses are refused."
    },
    {
      icon: Gauge,
      title: "Abuse and Traffic Protection",
      desc: "Rate limits protect sign-up, payments, AI features and every endpoint that changes data, and our authentication provider limits sign-in attempts. Security headers (including HSTS and a content security policy) are set on every response, and the API only accepts browser requests from our own sites. Sign-up checks refuse throwaway email domains and invalid phone numbers."
    },
    {
      icon: EyeOff,
      title: "PII Redaction and Clean Logs",
      desc: "Switch on PII redaction for an agent and its transcripts are stored with card numbers, bank account numbers, tax identifiers and similar details masked. Agents can be told never to ask for card numbers, CVVs or OTPs. Server logs mask phone numbers and email addresses and strip passwords, tokens and keys."
    },
    {
      icon: Server,
      title: "Recording Only When You Choose",
      desc: "Live call audio is processed in memory and not stored. Calls are recorded only for agents where you switch recording on: the caller hears a recording notice, playback links are private and expire after 5 minutes, and recordings are deleted after the retention period (90 days by default)."
    }
  ];

  const hosting = [
    { what: "Database and sign-in", where: "Supabase, on AWS in the United States" },
    { what: "Application servers and call handling", where: "Render, Singapore" },
    { what: "Website", where: "Vercel, global edge network" },
    { what: "Speech and language AI", where: "Google Gemini API (not used to train models)" },
    { what: "Payments", where: "Razorpay, India (we never see card details)" },
    { what: "Telephone calls", where: "Your own licensed carrier account" }
  ];

  const complianceStandards = [
    {
      title: "Digital Personal Data Protection",
      authority: "India: DPDP Act 2023 and Rules 2025",
      desc: "We act as your Data Processor for your callers' data: we process it only to run your calls, never sell it or train AI on it, keep reasonable security safeguards, and delete it on your retention schedule. You stay the Data Fiduciary and give callers the notice and consent the Act requires."
    },
    {
      title: "Information Technology Act and CERT-In",
      authority: "India: IT Act 2000, CERT-In Directions 2022",
      desc: "Reportable cyber security incidents are reported to CERT-In within the 6 hours its Directions require, and personal data breaches to the Data Protection Board and the people affected as the DPDP Rules require."
    },
    {
      title: "TRAI Commercial Calling Rules",
      authority: "India: TRAI TCCCPR 2018 (amended 2025)",
      desc: "Batch campaigns skip everyone on your opt-out list and ask you to confirm consent before they start. Calling hours (9 am to 9 pm IST for promotional calls), DND (NCPR) checks, registration and the 140 / 1600 number series remain your responsibility."
    },
    {
      title: "For Lenders: RBI Fair Practices",
      authority: "Reserve Bank of India",
      desc: "EMI reminder templates confirm the borrower's identity before any detail and never use pressure or threats. RBI expects recovery calls between 8 am and 7 pm, so schedule lending campaigns inside those hours."
    },
    {
      title: "GDPR and UK GDPR",
      authority: "European Union and United Kingdom",
      desc: "For callers in the EU and UK we act as processor under your instructions, with Standard Contractual Clauses for data stored outside Europe. Our Privacy Policy lists every sub-processor and where it stores data."
    },
    {
      title: "AI Disclosure and Telemarketing Laws",
      authority: "EU AI Act Art. 50, US TCPA and others",
      desc: "Agents are built never to claim to be human and to say they are an AI assistant when asked. Where the law requires disclosure at the start of the call, or consent for AI voice calls (US TCPA), configure the greeting and collect consent as our Terms describe."
    }
  ];

  const responsibilities = [
    { us: "Secure hosting, encryption, isolation between workspaces and access control", you: "Strong passwords, the right role for each team member, keeping API keys secret" },
    { us: "Processing caller data only to run your calls, and deleting it on schedule", you: "A lawful basis and notice for every number you call, and honouring opt-outs" },
    { us: "A spoken recording notice whenever recording is on", you: "Any further recording consent your sector or the caller's country requires" },
    { us: "Opt-out list and consent confirmation in batch campaigns", you: "Calling hours, DND checks, TRAI registration and the correct number series" }
  ];

  return (
    <div className="pt-28 px-6 max-w-5xl mx-auto pb-32 bg-[color:var(--pa-page,#E5E3DC)] min-h-screen font-sans text-[color:var(--pa-ink,#121212)]">
      {/* ── Hero Header ────────────────────────────────────────────────── */}
      <div className="hatched-strip h-10 w-full mb-8" />
      <div className="text-center space-y-4 mb-16">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] text-[color:var(--pa-ink,#121212)] text-xs font-mono uppercase tracking-wider">
          <span>|</span>
          <span>Security & Compliance</span>
        </div>
        <h1 className="text-4xl md:text-5xl font-normal md:font-medium text-[color:var(--pa-ink,#121212)] tracking-tight leading-[1.08] font-sans">
          Security architecture and data governance
        </h1>
        <p className="text-[color:var(--pa-body,#262523)] text-base md:text-lg max-w-2xl mx-auto leading-relaxed font-sans">
          How we protect call data, where it is stored, what you control, and which responsibilities stay with you under Indian and international law.
        </p>
        <p className="text-xs font-bold text-[color:var(--pa-mute,#5E5D57)] font-mono">Last Updated: December 18, 2026</p>
      </div>

      {/* ── Security Architecture Pillars ──────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-14">
        {securityPillars.map((pillar) => {
          const Icon = pillar.icon;
          return (
            <div
              key={pillar.title}
              className="bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-6 hover:border-[color:var(--pa-line2,#9C998F)] transition-colors space-y-3 min-w-0"
            >
              <div className="w-10 h-10 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] flex items-center justify-center text-[color:var(--pa-ink,#121212)]">
                <Icon className="w-5 h-5" />
              </div>
              <h3 className="text-lg font-medium text-[color:var(--pa-ink,#121212)] font-sans">
                {pillar.title}
              </h3>
              <p className="text-xs sm:text-sm text-[color:var(--pa-body,#262523)] leading-relaxed font-sans break-words">
                {pillar.desc}
              </p>
            </div>
          );
        })}
      </div>

      {/* ── Where data is stored ─────────────────────────────────────────── */}
      <div className="bg-[color:var(--pa-card,#EBE9E2)] text-[color:var(--pa-ink,#121212)] rounded-[var(--pa-r-card,2px)] p-8 md:p-10 border border-[color:var(--pa-line,#CBC8BE)] space-y-6 mb-14">
        <div className="space-y-1">
          <span className="text-xs font-mono text-[color:var(--pa-ink,#121212)] uppercase tracking-widest block">
            | INFRASTRUCTURE
          </span>
          <h2 className="text-2xl md:text-3xl font-medium text-[color:var(--pa-ink,#121212)] font-sans tracking-tight">
            Where your data is processed
          </h2>
          <p className="text-[color:var(--pa-body,#262523)] text-xs md:text-sm font-sans leading-relaxed">
            We use established cloud providers, each bound by written data protection terms. The full list of sub-processors is in our <a href="/privacy" className="underline hover:text-black">Privacy Policy</a>.
          </p>
        </div>
        <div className="divide-y divide-[color:var(--pa-line,#CBC8BE)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)]">
          {hosting.map((h) => (
            <div key={h.what} className="grid grid-cols-1 sm:grid-cols-2 gap-1 sm:gap-4 px-4 py-3 text-xs sm:text-sm">
              <span className="font-medium text-[color:var(--pa-ink,#121212)]">{h.what}</span>
              <span className="text-[color:var(--pa-body,#262523)] break-words">{h.where}</span>
            </div>
          ))}
        </div>
      </div>

      {/* ── Regulatory frameworks ────────────────────────────────────────── */}
      <div className="bg-[color:var(--pa-card,#EBE9E2)] text-[color:var(--pa-ink,#121212)] rounded-[var(--pa-r-card,2px)] p-8 md:p-10 border border-[color:var(--pa-line,#CBC8BE)] space-y-6 mb-14">
        <div className="space-y-1">
          <span className="text-xs font-mono text-[color:var(--pa-ink,#121212)] uppercase tracking-widest block">
            | REGULATORY ALIGNMENT
          </span>
          <h2 className="text-2xl md:text-3xl font-medium text-[color:var(--pa-ink,#121212)] font-sans tracking-tight">
            Laws we design for
          </h2>
          <p className="text-[color:var(--pa-body,#262523)] text-xs md:text-sm font-sans leading-relaxed">
            What we do under each law, and what stays with you as the business making the calls. We do not yet hold an independent security certification such as SOC 2 or ISO 27001.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {complianceStandards.map((std) => (
            <div key={std.title} className="bg-[color:var(--pa-card2,#DFDCD4)] p-5 rounded-[var(--pa-r-card,2px)] border border-[color:var(--pa-line,#CBC8BE)] space-y-2 min-w-0">
              <span className="text-[10px] font-mono font-medium text-[color:var(--pa-ink,#121212)] bg-[color:var(--pa-card,#EBE9E2)] px-2 py-0.5 rounded-[1px] border border-[color:var(--pa-line,#CBC8BE)] uppercase block w-fit max-w-full break-words">
                {std.authority}
              </span>
              <h4 className="font-medium text-sm text-[color:var(--pa-ink,#121212)] font-sans">{std.title}</h4>
              <p className="text-xs text-[color:var(--pa-body,#262523)] leading-relaxed font-sans break-words">{std.desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* ── Shared responsibility ────────────────────────────────────────── */}
      <div className="bg-[color:var(--pa-card,#EBE9E2)] text-[color:var(--pa-ink,#121212)] rounded-[var(--pa-r-card,2px)] p-8 md:p-10 border border-[color:var(--pa-line,#CBC8BE)] space-y-6 mb-14">
        <div className="space-y-1">
          <span className="text-xs font-mono text-[color:var(--pa-ink,#121212)] uppercase tracking-widest block">
            | SHARED RESPONSIBILITY
          </span>
          <h2 className="text-2xl md:text-3xl font-medium text-[color:var(--pa-ink,#121212)] font-sans tracking-tight">
            Who does what
          </h2>
        </div>
        <div className="border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] text-xs sm:text-sm">
          <div className="hidden sm:grid grid-cols-2 gap-4 px-4 py-2 font-mono uppercase text-[10px] tracking-wider border-b border-[color:var(--pa-line,#CBC8BE)]">
            <span>Claritiy Voice</span>
            <span>You</span>
          </div>
          {responsibilities.map((r) => (
            <div key={r.us} className="grid grid-cols-1 sm:grid-cols-2 gap-1 sm:gap-4 px-4 py-3 border-b last:border-b-0 border-[color:var(--pa-line,#CBC8BE)]">
              <span className="text-[color:var(--pa-ink,#121212)]"><span className="sm:hidden font-mono text-[10px] uppercase mr-1">Us:</span>{r.us}</span>
              <span className="text-[color:var(--pa-body,#262523)]"><span className="sm:hidden font-mono text-[10px] uppercase mr-1">You:</span>{r.you}</span>
            </div>
          ))}
        </div>
      </div>

      {/* ── Incident response ────────────────────────────────────────────── */}
      <div className="bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-8 md:p-10 space-y-3 mb-14">
        <div className="flex items-center gap-3">
          <ShieldCheck className="w-5 h-5" />
          <h2 className="text-xl md:text-2xl font-medium text-[color:var(--pa-ink,#121212)] font-sans tracking-tight">Incident response</h2>
        </div>
        <p className="text-sm text-[color:var(--pa-body,#262523)] leading-relaxed font-sans">
          If we find a security incident, we contain it first, then investigate what was affected. We tell affected customers without undue delay, with the details they need for their own duties; report to CERT-In within 6 hours where its Directions require; and notify the Data Protection Board of India and the people affected as the DPDP Rules require, and other regulators (such as EU supervisory authorities) where their laws apply. Afterwards we fix the cause and record what we learned.
        </p>
      </div>

      {/* ── Security Contacts & Vulnerability Disclosure ─────────────────── */}
      <div className="bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-8 text-center space-y-4">
        <h3 className="text-xl font-medium text-[color:var(--pa-ink,#121212)] font-sans">
          Report a Vulnerability
        </h3>
        <p className="text-sm text-[color:var(--pa-body,#262523)] max-w-xl mx-auto leading-relaxed font-sans">
          Found a security problem? Email us with the steps to reproduce it. We aim to reply within two working days. Please test only against your own account, do not access other people&apos;s data or disrupt the service, and give us reasonable time to fix the problem before you disclose it. For security questionnaires, write to the same address.
        </p>
        <div className="pt-2 flex justify-center">
          <a
            href="mailto:security@claritiy.com"
            className="px-6 py-3 bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] font-mono uppercase tracking-wider text-xs rounded-[var(--pa-r-card,2px)] transition-colors inline-flex items-center gap-2 cursor-pointer font-medium max-w-full break-all"
          >
            <Mail className="w-4 h-4 text-white shrink-0" />
            security@claritiy.com
          </a>
        </div>
      </div>
    </div>
  );
}
