import { useEffect, useState, type ReactNode, type MouseEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowRight, AudioLines, BadgeIndianRupee, CalendarCheck, Check, ChevronDown, FileText, Headphones, KeyRound, Lock,
  Megaphone, Mic, PackageCheck, PhoneCall, ShieldCheck, UserRoundCheck, UserX, Webhook,
} from "lucide-react";
import LazyLottie from "../animation/LazyLottie";
import { pulseRingsLottie } from "./homeLotties";
import VoiceSphere from "./VoiceSphere";
import { useVoicePlayer } from "./voicePlayer";
import { ACCENT_TEXT, ORANGE_TEXT, BTN_GHOST, BTN_PRIMARY, DISPLAY, Eyebrow, GLASS, Reveal, SectionHead, useInView } from "./ui";
import { effectiveRate, formatInr, PLAN_VALIDITY_DAYS, usePublicPlans } from "../../lib/plans";
import { API_BASE } from "../../api";

type Page = any;
const RINGS = pulseRingsLottie("#34D399");

/** Glass card with a soft light that follows the pointer. */
function Spotlight({ children, className = "" }: { children: ReactNode; className?: string }) {
  const move = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty("--x", `${e.clientX - r.left}px`);
    e.currentTarget.style.setProperty("--y", `${e.clientY - r.top}px`);
  };
  return (
    <div onMouseMove={move} className={`group relative overflow-hidden ${GLASS} ${className}`}>
      <div aria-hidden className="pointer-events-none absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500 bg-[radial-gradient(380px_circle_at_var(--x)_var(--y),rgba(249,115,22,0.14),transparent_60%)]" />
      <div className="relative h-full">{children}</div>
    </div>
  );
}

// ── Use cases ────────────────────────────────────────────────────────────────
export function UseCases({ setPage }: { setPage: (p: Page) => void }) {
  const items = [
    { icon: PackageCheck, title: "Confirm COD orders", body: "Calls every cash-on-delivery order before dispatch, confirms the address and marks the ones to hold.", wide: true, tag: "Outbound" },
    { icon: CalendarCheck, title: "Book appointments", body: "Clinics, salons and service centres: books, moves and reminds, on your Google Calendar.", tag: "Inbound" },
    { icon: BadgeIndianRupee, title: "EMI and payment reminders", body: "Set it to confirm who it is speaking to before it mentions any amount.", tag: "Outbound" },
    { icon: UserRoundCheck, title: "Call new leads back", body: "Your website form calls our API and the agent rings the lead, asks your qualifying questions and books the next step.", tag: "API" },
    { icon: Headphones, title: "Support helpline", body: "Answers from your own documents, day and night, and offers a call-back when a person should follow up.", wide: true, tag: "Inbound" },
    { icon: Megaphone, title: "Campaigns from a list", body: "Upload a CSV of up to 5,000 contacts. Busy and unanswered numbers are tried again.", tag: "Outbound" },
  ];
  return (
    <section className="py-16 lg:py-24 px-5 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <SectionHead eyebrow="What teams use it for" title={<>Calls your team makes every day. <span className={`${DISPLAY} text-white/40`}>Handled.</span></>} />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {items.map((it, k) => (
          <Reveal key={it.title} delay={(k % 3) * 0.06} className={it.wide ? "md:col-span-2" : ""}>
            <Spotlight className="p-6 sm:p-7 h-full min-h-[200px] flex flex-col">
              <div className="flex items-center justify-between">
                <span className={`w-11 h-11 rounded-2xl border flex items-center justify-center ${k % 2 ? "bg-gradient-to-br from-[#F97316]/25 to-[#F97316]/5 border-[#F97316]/25" : "bg-gradient-to-br from-[#34D399]/25 to-[#34D399]/5 border-[#34D399]/20"}`}>
                  <it.icon className={`w-5 h-5 ${k % 2 ? "text-[#FDBA74]" : "text-[#6EE7B7]"}`} />
                </span>
                <span className="text-[11px] rounded-full border border-white/10 px-2.5 py-1 text-white/60">{it.tag}</span>
              </div>
              <h3 className={`mt-auto pt-8 text-2xl text-white font-medium ${DISPLAY}`}>{it.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-white/55 max-w-md">{it.body}</p>
            </Spotlight>
          </Reveal>
        ))}
      </div>
      <Reveal className="mt-8">
        <button type="button" onClick={() => setPage("solutions")} className={BTN_GHOST}>
          Templates for 12 industries <ArrowRight className="w-4 h-4" />
        </button>
      </Reveal>
    </section>
  );
}

// ── Campaigns (animated example) ─────────────────────────────────────────────
const CAMPAIGN_ROWS = [
  ["+91 98••• ••210", "Order confirmed", "ok"],
  ["+91 99••• ••034", "Busy · will retry", "retry"],
  ["+91 70••• ••882", "Address updated", "ok"],
  ["+91 81••• ••417", "On opt-out list · skipped", "skip"],
  ["+91 63••• ••590", "Order confirmed", "ok"],
  ["+91 90••• ••126", "No answer · will retry", "retry"],
  ["+91 88••• ••753", "Asked to cancel", "warn"],
] as const;

function useCountUp(target: number, run: boolean, ms = 1600) {
  const reduced = useReducedMotion();
  const [v, setV] = useState(reduced ? target : 0);
  useEffect(() => {
    if (!run || reduced) { if (reduced) setV(target); return; }
    let raf = 0; const t0 = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      setV(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, run, ms, reduced]);
  return v;
}

export function Campaigns() {
  const [ref, inView] = useInView<HTMLDivElement>(0.3);
  const [seen, setSeen] = useState(false);
  useEffect(() => { if (inView) setSeen(true); }, [inView]);
  const total = 2400;
  const called = useCountUp(1872, seen);
  const confirmed = useCountUp(1311, seen);
  const pct = Math.round((called / total) * 100);
  const reduced = useReducedMotion();
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    if (!inView || reduced) return;
    const id = setInterval(() => setOffset((o) => (o + 1) % CAMPAIGN_ROWS.length), 1800);
    return () => clearInterval(id);
  }, [inView, reduced]);
  const rows = Array.from({ length: 5 }, (_, i) => CAMPAIGN_ROWS[(offset + i) % CAMPAIGN_ROWS.length]);
  const tone = { ok: "text-[#6EE7B7] bg-[#34D399]/10", retry: "text-[#FDBA74] bg-[#F97316]/10", skip: "text-white/60 bg-white/[0.06]", warn: "text-[#FDA4AF] bg-[#FB7185]/10" };
  return (
    <section className="py-16 lg:py-24 px-5 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
        <div className="lg:col-span-5">
          <SectionHead eyebrow="Outbound campaigns" title="Thousands of calls. One upload." className="mb-8 lg:mb-8" />
          <Reveal>
            <ul className="space-y-3">
              {[
                "Campaigns of up to 5,000 contacts from a CSV",
                "Busy and unanswered numbers tried up to 3 times",
                "Numbers on your opt-out list skipped automatically",
                "You confirm consent before every campaign dials",
                "An outcome for every call, ready to export",
              ].map((t) => (
                <li key={t} className="flex items-start gap-3 text-white/70">
                  <span className="mt-0.5 w-5 h-5 rounded-full bg-[#34D399]/15 flex items-center justify-center flex-shrink-0"><Check className="w-3 h-3 text-[#6EE7B7]" /></span>
                  {t}
                </li>
              ))}
            </ul>
          </Reveal>
        </div>
        <Reveal className="lg:col-span-7">
          <div ref={ref} className={`${GLASS} p-5 sm:p-7`} data-testid="campaign-demo">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-white font-medium truncate">COD confirmation · Diwali orders</p>
                <p className="text-xs text-white/60">Example campaign</p>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#34D399]/10 border border-[#34D399]/25 px-3 py-1 text-xs text-[#A7F3D0]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#34D399] animate-pulse" /> Running
              </span>
            </div>
            <div className="mt-6 grid grid-cols-3 gap-3">
              {[["Contacts", total.toLocaleString("en-IN")], ["Called", called.toLocaleString("en-IN")], ["Confirmed", confirmed.toLocaleString("en-IN")]].map(([l, v]) => (
                <div key={l} className="rounded-2xl bg-white/[0.04] p-3 sm:p-4">
                  <p className="text-[11px] text-white/60">{l}</p>
                  <p className={`mt-1 text-xl sm:text-3xl text-white tabular-nums ${DISPLAY}`}>{v}</p>
                </div>
              ))}
            </div>
            <div className="mt-5 h-2 rounded-full bg-white/[0.06] overflow-hidden">
              <div className="h-full rounded-full bg-gradient-to-r from-[#34D399] via-[#2DD4BF] to-[#FB923C] transition-[width] duration-300" style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-2 text-xs text-white/60">{pct}% called</p>
            <ul className="mt-5 space-y-1.5 min-h-[230px]">
              <AnimatePresence initial={false} mode="popLayout">
                {rows.map(([n, s, t]) => (
                  <motion.li
                    key={n}
                    layout
                    initial={{ opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -14 }}
                    transition={{ duration: 0.4 }}
                    className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.025] px-3.5 py-2.5"
                  >
                    <span className="flex items-center gap-2.5 text-sm text-white/75 tabular-nums"><PhoneCall className="w-3.5 h-3.5 text-white/35" />{n}</span>
                    <span className={`text-[11px] rounded-full px-2.5 py-1 whitespace-nowrap ${tone[t]}`}>{s}</span>
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

// ── One model, not a chain ───────────────────────────────────────────────────
export function OneModel({ setPage }: { setPage: (p: Page) => void }) {
  const reduced = useReducedMotion();
  const chain = ["Speech to text", "Language model", "Text to speech"];
  return (
    <section className="py-16 lg:py-24 px-5 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <SectionHead
        center
        eyebrow="Why it sounds human"
        title={<>One model that <span className={`${DISPLAY} ${ACCENT_TEXT}`}>hears and speaks.</span></>}
        intro="Most voice bots pass a call through three services: speech becomes text, text goes to a language model, and the answer is turned back into speech. Tone is lost at every hand-off. Our agent uses one speech-to-speech model, so it hears how something is said, not just the words."
      />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <Reveal className={`${GLASS} p-6 sm:p-8`}>
          <p className="text-sm text-white/60">A typical chained voice bot</p>
          <div className="mt-8 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            {chain.map((c, k) => (
              <div key={c} className="contents">
                <div className="flex-1 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 sm:py-5 text-center text-sm text-white/60">{c}</div>
                {k < chain.length - 1 && (
                  <div className="relative h-6 sm:h-px sm:w-8 self-center w-px bg-white/15 overflow-hidden" aria-hidden>
                    {!reduced && <motion.span className="absolute w-1.5 h-1.5 -ml-[2.5px] sm:ml-0 sm:-mt-[2.5px] rounded-full bg-white/50" animate={{ x: [0, 32], y: [0, 0] }} transition={{ duration: 1.4, repeat: Infinity, delay: k * 0.7 }} />}
                  </div>
                )}
              </div>
            ))}
          </div>
          <p className="mt-8 text-sm text-white/60">Three services, three hand-offs, and the caller's tone turned into plain text on the way.</p>
        </Reveal>
        <Reveal delay={0.08} className="relative overflow-hidden rounded-3xl border border-[#34D399]/25 bg-gradient-to-br from-[#34D399]/[0.10] to-transparent p-6 sm:p-8">
          <p className="text-sm text-[#A7F3D0]">Claritiy Voice</p>
          <div className="mt-6 flex items-center justify-center gap-4">
            <div className="flex flex-col items-center gap-2 text-xs text-white/60"><Mic className="w-5 h-5 text-white/70" />Caller</div>
            <div className="relative w-32 h-32 flex items-center justify-center">
              <LazyLottie animationData={RINGS} loop autoplay className="absolute -inset-8" />
              <div className="relative w-20 h-20 rounded-full bg-gradient-to-br from-[#34D399] via-[#2DD4BF] to-[#FB923C] shadow-[0_0_60px_rgba(52,211,153,0.55)] flex items-center justify-center">
                <AudioLines className="w-8 h-8 text-[#04110B]" />
              </div>
            </div>
            <div className="flex flex-col items-center gap-2 text-xs text-white/60"><Headphones className="w-5 h-5 text-white/70" />Agent</div>
          </div>
          <p className="mt-6 text-center text-sm text-white/70">One speech-to-speech model. It hears the pause, the hesitation and the Hinglish, and answers in voice.</p>
        </Reveal>
      </div>
      <Reveal className="mt-8 text-center">
        <button type="button" onClick={() => setPage("compare")} className={BTN_GHOST}>
          Compare platforms <ArrowRight className="w-4 h-4" />
        </button>
      </Reveal>
    </section>
  );
}

// ── Developers ───────────────────────────────────────────────────────────────
export function Developers({ setPage }: { setPage: (p: Page) => void }) {
  const [tab, setTab] = useState<"call" | "hook">("call");
  const code = {
    call: [
      ["c", "# Start an outbound call"],
      ["t", `curl -X POST ${API_BASE}/api/v2/calls/outbound \\`],
      ["t", `  -H "Authorization: Bearer $CLARITIY_API_KEY" \\`],
      ["t", `  -H "Content-Type: application/json" \\`],
      ["t", `  -d '{`],
      ["s", `    "agentId": "agt_lotus_reception",`],
      ["s", `    "phoneNumber": "+919876543210",`],
      ["s", `    "userData": { "name": "Ravi", "order": "COD-1042" }`],
      ["t", `  }'`],
    ],
    hook: [
      ["c", "// Verify a webhook from Claritiy Voice (Node.js)"],
      ["t", `const ts  = req.headers["x-claritiy-timestamp"];`],
      ["t", `const sig = req.headers["x-claritiy-signature-v2"];`],
      ["t", `const expected = crypto`],
      ["t", `  .createHmac("sha256", WEBHOOK_SECRET)`],
      ["t", "  .update(ts + \".\" + rawBody)"],
      ["t", `  .digest("hex");`],
      ["s", `if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) reject();`],
      ["c", "// Answer 2xx within 8 s. We try up to 3 times."],
    ],
  }[tab];
  const color = { c: "text-white/55", t: "text-white/80", s: "text-[#6EE7B7]" } as const;
  return (
    <section className="py-16 lg:py-24 px-5 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
        <div className="lg:col-span-5">
          <SectionHead eyebrow="For developers" title="Your systems, in the loop." className="mb-8 lg:mb-8" intro="Start calls from your app, and get every outcome back as a signed webhook the moment the call ends." />
          <Reveal>
            <ul className="space-y-3">
              {[
                [PhoneCall, "One request starts a call, with your own data for the agent"],
                [Webhook, "Signed webhooks with a timestamp, retried on failure"],
                [FileText, "Transcript, summary and outcome on every call"],
              ].map(([I, t]) => {
                const Icon = I as typeof PhoneCall;
                return (
                  <li key={t as string} className="flex items-start gap-3 text-white/70">
                    <Icon className="w-5 h-5 text-[#6EE7B7] flex-shrink-0 mt-0.5" />{t as string}
                  </li>
                );
              })}
            </ul>
            <button type="button" onClick={() => setPage("docs")} className={`${BTN_GHOST} mt-8`}>
              Read the docs <ArrowRight className="w-4 h-4" />
            </button>
          </Reveal>
        </div>
        <Reveal className="lg:col-span-7 min-w-0">
          <div className="rounded-3xl border border-white/10 bg-[#050A08] shadow-[0_40px_100px_-40px_rgba(16,185,129,0.4)] overflow-hidden">
            <div className="flex items-center gap-2 px-4 py-3 border-b border-white/[0.06]">
              <span className="w-2.5 h-2.5 rounded-full bg-white/15" /><span className="w-2.5 h-2.5 rounded-full bg-white/15" /><span className="w-2.5 h-2.5 rounded-full bg-white/15" />
              <div role="tablist" aria-label="Code example" className="ml-3 flex gap-1">
                {([["call", "Start a call"], ["hook", "Verify a webhook"]] as const).map(([k, l]) => (
                  <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`rounded-lg px-3 py-1.5 text-xs cursor-pointer transition-colors ${tab === k ? "bg-white/10 text-white" : "text-white/60 hover:text-white/80"}`}>{l}</button>
                ))}
              </div>
            </div>
            <AnimatePresence mode="wait">
              <motion.pre key={tab} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} className="p-5 sm:p-6 text-[12.5px] leading-6 font-['IBM_Plex_Mono',monospace]! overflow-x-auto">
                {code.map(([k, line], i) => (
                  <div key={i} className="flex">
                    <span className="select-none w-7 flex-shrink-0 text-white/20">{i + 1}</span>
                    <code className={`whitespace-pre font-['IBM_Plex_Mono',monospace]! ${color[k as keyof typeof color]}`}>{line}</code>
                  </div>
                ))}
              </motion.pre>
            </AnimatePresence>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

// ── Three steps ──────────────────────────────────────────────────────────────
export function ThreeSteps() {
  const steps = [
    ["Describe your agent", "Start from a template or write, in plain words, what the agent should say and do. Prompt Coach helps tighten it, and you can test it in the browser before you pay."],
    ["Connect your number", "Connect your own carrier account and pick your +91 number. Choose which agent answers it and which one calls out."],
    ["Go live and review", "Read every transcript and summary, sort outcomes in Call Reports, and get an email when failed calls cross the limit you set."],
  ];
  return (
    <section className="py-16 lg:py-24 px-5 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <SectionHead center eyebrow="How to start" title="Live in three steps." />
      <div className="relative grid grid-cols-1 md:grid-cols-3 gap-3">
        {steps.map(([t, b], k) => (
          <Reveal key={t} delay={k * 0.08}>
            <Spotlight className="p-7 h-full">
              <span className={`text-6xl ${DISPLAY} ${k === 1 ? ORANGE_TEXT : ACCENT_TEXT}`}>{k + 1}</span>
              <h3 className={`mt-6 text-2xl text-white font-medium ${DISPLAY}`}>{t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-white/55">{b}</p>
            </Spotlight>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

// ── Privacy and consent ──────────────────────────────────────────────────────
export function Privacy({ setPage }: { setPage: (p: Page) => void }) {
  const items = [
    [Lock, "Encrypted call streams", "Call audio travels over TLS-encrypted connections."],
    [Mic, "Recording off by default", "When you switch it on, callers hear a notice at the start of the call."],
    [UserX, "Opt-outs respected", "Numbers on your opt-out list are skipped by every campaign."],
    [ShieldCheck, "Consent per campaign", "Each campaign asks you to confirm consent before it dials."],
    [FileText, "Personal details hidden", "Transcripts can hide personal details, and data is deleted after the retention period you choose."],
    [KeyRound, "Encrypted credentials", "Carrier keys and calendar tokens are stored encrypted."],
  ] as const;
  return (
    <section className="py-16 lg:py-24 px-5 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <SectionHead eyebrow="Privacy and consent" title="Built for calls people trust." intro="Privacy controls are on from the first call, not an add-on for big contracts." />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {items.map(([I, t, d], k) => (
          <Reveal key={t} delay={(k % 3) * 0.06}>
            <Spotlight className="p-6 sm:p-7 h-full">
              <I className="w-5 h-5 text-[#6EE7B7]" />
              <h3 className="mt-5 text-base font-medium text-white">{t}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-white/55">{d}</p>
            </Spotlight>
          </Reveal>
        ))}
      </div>
      {/* For legal and IT reviewers: the laws we design for and where data is processed. Same facts as
          pages/Security.tsx (checked against the code; scanned by server/scripts/test_marketing_claims.js).
          "Designed around", never "certified" or "compliant": we hold no SOC 2 / ISO 27001 yet. */}
      <Reveal className="mt-3">
        <div data-testid="home-trust-strip" className="rounded-3xl border border-white/[0.08] bg-[#070C0A] p-6 sm:p-7 grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/60">Laws we design for</p>
            <ul className="mt-3 flex flex-wrap gap-1.5">
              {["DPDP Act 2023 (India)", "IT Act and CERT-In rules", "TRAI commercial calling rules", "RBI fair practices (lenders)", "GDPR (EU and UK callers)"].map((l) => (
                <li key={l} className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-xs text-white/80">{l}</li>
              ))}
            </ul>
            <p className="mt-3 text-xs leading-relaxed text-white/60">We process your callers' data only to run your calls, never sell it and never train AI on it.</p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/60">Where your data is processed</p>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
              {[
                ["Calls and app", "Render, Singapore"],
                ["Database", "Supabase on AWS, United States"],
                ["Speech and AI", "Google Gemini API, not used to train models"],
                ["Phone lines", "Your own licensed carrier account"],
              ].map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-white/60">{k}</dt>
                  <dd className="text-white/80">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </Reveal>
      <Reveal className="mt-8">
        <button type="button" onClick={() => setPage("security")} className={BTN_GHOST}>
          How we protect your data <ArrowRight className="w-4 h-4" />
        </button>
      </Reveal>
    </section>
  );
}

// ── Pricing ──────────────────────────────────────────────────────────────────
export function Pricing({ setPage }: { setPage: (p: Page) => void }) {
  const plans = usePublicPlans();
  return (
    <section className="py-16 lg:py-24 px-5 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <SectionHead
        center
        eyebrow="Pricing"
        title="Minute plans, everything included."
        intro={`Each plan is a one-time minute pack, valid ${PLAN_VALIDITY_DAYS} days. Calls are counted per started minute; unanswered calls use none.`}
      />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-stretch">
        {plans.map((p, k) => {
          const hi = k === 1;
          return (
            <Reveal key={p.key} delay={k * 0.08} className={`relative rounded-3xl p-px ${hi ? "bg-gradient-to-b from-[#34D399] via-[#2DD4BF]/50 to-[#FB923C]/40" : "bg-white/[0.08]"}`}>
              <div className={`h-full rounded-[23px] p-6 sm:p-7 flex flex-col ${hi ? "bg-[#06120D]" : "bg-[#070C0A]"}`}>
                <div className="flex items-center justify-between">
                  <h3 className={`text-xl text-white font-medium ${DISPLAY}`}>{p.name}</h3>
                  <span className="text-[11px] rounded-full px-2.5 py-1 border border-white/10 text-white/55">{p.tag}</span>
                </div>
                <p className={`mt-6 text-5xl tracking-tight ${DISPLAY} ${hi ? ORANGE_TEXT : "text-white"}`}>{formatInr(p.price)}</p>
                <p className="mt-2 text-sm text-white/60">{p.minutes.toLocaleString("en-IN")} minutes · about ₹{effectiveRate(p)} a minute</p>
                <p className="mt-5 text-sm leading-relaxed text-white/60 flex-1">{p.description}</p>
                <button type="button" onClick={() => setPage("pricing")} className={`mt-7 ${hi ? BTN_PRIMARY : BTN_GHOST}`}>
                  See what's included <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </Reveal>
          );
        })}
      </div>
      <p className="mt-6 text-center text-xs text-white/60">Prices in INR. GST is shown on your invoice.</p>
    </section>
  );
}

// ── FAQ ──────────────────────────────────────────────────────────────────────
const FAQS: [string, string][] = [
  ["Do I need to write code?", "No. Start from a template or describe the agent in plain words. Developers can also use the API and signed webhooks to connect their own systems."],
  ["Which languages can the agent speak?", "English, Hindi, Bengali, Kannada, Malayalam, Gujarati and Tamil, plus Hinglish. It can switch to the caller's language during the call."],
  ["Which phone number does it use?", "Your own +91 number, from your own carrier account, which you connect in the dashboard. You choose which agent answers it and which one calls out."],
  ["Does the caller know it is an AI?", "The agent says it is an AI when asked, and it offers a call-back when a person should follow up."],
  ["Are calls recorded?", "Recording is off by default. When you switch it on, callers hear a notice at the start of the call."],
  ["How are calls billed?", `Each call uses minutes from your plan, counted per started minute. Unanswered calls use none. Plans are one-time minute packs valid for ${PLAN_VALIDITY_DAYS} days.`],
];

export function Faq({ setPage }: { setPage: (p: Page) => void }) {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section className="py-16 lg:py-24 px-5 sm:px-6 lg:px-8 max-w-4xl mx-auto">
      <SectionHead center eyebrow="Questions" title="Asked before the first call." />
      <Reveal className="space-y-2">
        {FAQS.map(([q, a], k) => {
          const isOpen = open === k;
          return (
            <div key={q} className={`rounded-2xl border transition-colors ${isOpen ? "border-white/15 bg-[rgba(18,22,20,0.95)]" : "border-white/[0.07] bg-[rgba(11,15,13,0.94)]"}`}>
              <h3 className="text-white">
                <button type="button" aria-expanded={isOpen} aria-controls={`faq-${k}`} onClick={() => setOpen(isOpen ? null : k)} className="w-full flex items-center justify-between gap-6 px-5 sm:px-6 py-5 text-left text-base sm:text-lg font-medium text-white cursor-pointer">
                  {q}
                  <ChevronDown className={`w-5 h-5 flex-shrink-0 text-white/50 transition-transform duration-300 ${isOpen ? "rotate-180" : ""}`} />
                </button>
              </h3>
              <AnimatePresence initial={false}>
                {isOpen && (
                  <motion.div id={`faq-${k}`} initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }} className="overflow-hidden">
                    <p className="px-5 sm:px-6 pb-5 pr-12 text-sm sm:text-base leading-relaxed text-white/60">{a}</p>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </Reveal>
      <Reveal className="mt-8 text-center">
        <button type="button" onClick={() => setPage("faq")} className={BTN_GHOST}>
          All questions <ArrowRight className="w-4 h-4" />
        </button>
      </Reveal>
    </section>
  );
}

// ── Final call to action ─────────────────────────────────────────────────────
export function FinalCta({ setPage }: { setPage: (p: Page) => void }) {
  const { level } = useVoicePlayer();
  return (
    <section className="relative px-3 sm:px-4 pb-6">
      <div className="relative overflow-hidden rounded-[36px] border border-white/10 bg-[#06100C]">
        <div aria-hidden className="absolute left-1/2 -translate-x-1/2 -bottom-[340px] w-[820px] h-[820px] opacity-70">
          <VoiceSphere level={level} points={1100} />
        </div>
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(60%_50%_at_50%_0%,rgba(6,16,12,0.9),transparent)]" />
        <div aria-hidden className="absolute -top-40 -right-40 w-[520px] h-[520px] rounded-full bg-[#F97316]/[0.14] blur-[120px]" />
        <div aria-hidden className="absolute -top-40 -left-40 w-[460px] h-[460px] rounded-full bg-[#10B981]/[0.12] blur-[120px]" />
        <div className="relative max-w-3xl mx-auto px-6 pt-20 pb-64 sm:pt-28 sm:pb-80 text-center">
          <Eyebrow>Start today</Eyebrow>
          <h2 className={`mt-6 text-white text-5xl sm:text-7xl font-medium tracking-[-0.02em] leading-[0.98] ${DISPLAY}`}>
            Give every caller <span className={`${DISPLAY} ${ACCENT_TEXT}`}>an answer.</span>
          </h2>
          <p className="mt-6 text-base sm:text-lg text-white/60 max-w-xl mx-auto">Build your agent, test it in the browser, and connect your number when you are ready.</p>
          <div className="mt-9 flex flex-col sm:flex-row gap-3 justify-center">
            <button type="button" onClick={() => setPage("dashboard")} className={BTN_PRIMARY}>
              Build your AI agent <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
            </button>
            <button type="button" onClick={() => setPage("contact")} className={BTN_GHOST}>Talk to our team</button>
          </div>
        </div>
      </div>
    </section>
  );
}
