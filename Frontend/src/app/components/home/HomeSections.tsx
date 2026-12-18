import { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowRight, CalendarCheck, Check, ChevronDown, Database, FileText, Headphones, KeyRound, Lock, Mic, PhoneCall,
  PhoneOutgoing, ShieldCheck, Sparkles, UserX, Webhook,
} from "lucide-react";
import LazyLottie from "../animation/LazyLottie";
import { pulseRingsLottie, voiceBarsLottie } from "./homeLotties";
import { Eyebrow, Reveal, SectionHead } from "./ui";
import { useInView } from "./HomeHero";
import { effectiveRate, formatInr, PLAN_VALIDITY_DAYS, usePublicPlans } from "../../lib/plans";

type Page = any;
const RINGS_DARK = pulseRingsLottie("#34D399");
const BARS_INK = voiceBarsLottie("#121212");

// ── How it works ─────────────────────────────────────────────────────────────
const PROMPT = "You are Meera, the receptionist for Lotus Dental. Answer fees from the price list, book check-ups on the clinic calendar, and offer a call-back when you are not sure.";

function TypedPrompt() {
  const reduced = useReducedMotion();
  const [ref, inView] = useInView<HTMLDivElement>(0.4);
  const [n, setN] = useState(reduced ? PROMPT.length : 0);
  useEffect(() => {
    if (reduced || !inView) return;
    const t = setInterval(() => setN((p) => (p >= PROMPT.length + 40 ? 0 : p + 2)), 45);
    return () => clearInterval(t);
  }, [reduced, inView]);
  return (
    <div ref={ref} className="rounded-[2px] bg-white border border-[#D6D3CA] p-3.5 h-[132px] text-[12.5px] leading-relaxed text-[#262523] font-mono">
      {PROMPT.slice(0, Math.min(n, PROMPT.length))}
      <span className="inline-block w-[7px] h-[14px] -mb-[2px] bg-[#10B981] animate-pulse" aria-hidden />
    </div>
  );
}

export function HowItWorks() {
  const steps = [
    {
      n: "01", title: "Describe your agent", body: "Start from a template or write, in plain words, what the agent should say and do. Prompt Coach helps tighten it, and you can test it in the browser before you pay.",
      visual: <TypedPrompt />,
    },
    {
      n: "02", title: "Connect your number", body: "Connect your own carrier account and pick your +91 number. Choose which agent answers it and which one calls out.",
      visual: (
        <div className="rounded-[2px] bg-white border border-[#D6D3CA] p-3.5 h-[132px] flex flex-col justify-between">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-medium text-[#121212]">Carrier account</span>
            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[#047857]"><Check className="w-3.5 h-3.5" /> Connected</span>
          </div>
          <div className="rounded-[2px] border border-[#E5E3DC] bg-[#F7F6F2] px-3 py-2 flex items-center justify-between text-[12px] font-mono text-[#262523]">
            <span>+91 80 •••• 0001</span>
            <span className="text-[#6B675E]">→ Meera</span>
          </div>
          <div className="flex gap-1.5 text-[10.5px] font-mono">
            <span className="rounded-full bg-[#121212] text-white px-2 py-0.5">Inbound</span>
            <span className="rounded-full border border-[#CBC8BE] text-[#4A473F] px-2 py-0.5">Outbound</span>
          </div>
        </div>
      ),
    },
    {
      n: "03", title: "Go live and review", body: "Calls start. Read every transcript and summary, sort outcomes in Call Reports, and get an email when failed calls cross the limit you set.",
      visual: (
        <div className="rounded-[2px] bg-white border border-[#D6D3CA] p-2 h-[132px] flex flex-col justify-between">
          {[["Appointment booked", "#047857"], ["Order confirmed", "#047857"], ["Call-back requested", "#B45309"]].map(([o, c], k) => (
            <div key={o} className="flex items-center justify-between px-2 py-1.5 text-[12px] border-b last:border-b-0 border-[#F0EEE8]">
              <span className="font-mono text-[#6B675E]">+91 9•••• ••{k}0{k + 3}</span>
              <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: c }}><span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: c }} />{o}</span>
            </div>
          ))}
        </div>
      ),
    },
  ];
  return (
    <section className="py-14 lg:py-20 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <SectionHead eyebrow="How it works" title="From sign-up to your first call, without an engineering team." intro="No code and no call-centre setup. Three steps, all from the dashboard." />
      <div className="relative grid grid-cols-1 lg:grid-cols-3 gap-3">
        {steps.map((s, k) => (
          <Reveal key={s.n} delay={k * 0.12} className="relative rounded-[2px] border border-[#CBC8BE] bg-[#EBE9E2] p-5 sm:p-6">
            <span className="relative z-10 inline-flex items-center justify-center w-11 h-11 rounded-full bg-[#121212] text-white text-sm font-mono">{s.n}</span>
            <h3 className="mt-5 text-xl font-medium tracking-tight text-[#121212]">{s.title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-[#4A473F] min-h-[84px]">{s.body}</p>
            <div className="mt-5">{s.visual}</div>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

// ── Inbound and outbound ─────────────────────────────────────────────────────
export function Directions() {
  const [tab, setTab] = useState<"in" | "out">("in");
  const data = {
    in: {
      label: "Inbound", icon: Headphones, title: "Every call to your number, answered.",
      body: "Day and night, holidays included. The agent answers questions from your documents, books appointments, qualifies enquiries, and offers a call-back when a person should follow up. A friendlier replacement for \"press 1, press 2\".",
      points: ["Answers every call, day and night", "Google Calendar appointment booking", "Answers from your own documents", "Call-back offered when unsure", "Transcript and summary for every call"],
    },
    out: {
      label: "Outbound", icon: PhoneOutgoing, title: "Your list, called for you.",
      body: "Confirm COD orders before dispatch, remind customers about appointments and EMIs, and call new enquiries back: one at a time through the API, or as a campaign from a CSV list.",
      points: ["Campaigns of up to 5,000 contacts", "Busy and unanswered numbers retried", "Opted-out numbers skipped automatically", "Consent confirmed before every campaign", "Outcome label for every call"],
    },
  }[tab];
  const Icon = data.icon;
  return (
    <section className="py-14 lg:py-20 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6 mb-10">
        <SectionHead eyebrow="Inbound and outbound" title="One agent platform, both directions." />
        <Reveal className="lg:mb-14">
          <div role="tablist" aria-label="Call direction" className="inline-flex p-1 rounded-full border border-[#CBC8BE] bg-[#EBE9E2]">
            {(["in", "out"] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className="relative rounded-full px-5 py-2 text-sm font-medium cursor-pointer">
                {tab === k && <motion.span layoutId="dir-tab" className="absolute inset-0 rounded-full bg-[#121212]" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
                <span className={`relative ${tab === k ? "text-white" : "text-[#4A473F]"}`}>{k === "in" ? "Inbound" : "Outbound"}</span>
              </button>
            ))}
          </div>
        </Reveal>
      </div>
      <Reveal className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="relative rounded-[2px] bg-[#0B0C0A] text-white overflow-hidden min-h-[320px] flex items-center justify-center">
          <div aria-hidden className="absolute inset-0 bg-[radial-gradient(50%_60%_at_50%_50%,rgba(16,185,129,0.18),transparent_70%)]" />
          <AnimatePresence mode="wait">
            <motion.div key={tab} initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }} transition={{ duration: 0.35 }} className="relative w-full p-8 flex flex-col items-center">
              {tab === "in" ? (
                <>
                  <div className="relative w-40 h-40">
                    <LazyLottie animationData={RINGS_DARK} loop autoplay className="absolute inset-0" />
                    <span className="absolute inset-0 m-auto w-14 h-14 rounded-full bg-[#0B0C0A] border border-[#34D399]/50 flex items-center justify-center"><PhoneCall className="w-6 h-6 text-[#6EE7B7]" /></span>
                  </div>
                  <p className="mt-4 text-sm text-white/70">Incoming call · answered by your agent</p>
                </>
              ) : (
                <div className="grid grid-cols-3 gap-3 w-full max-w-md">
                  {[["5,000", "Contacts per campaign"], ["3", "Attempts per person"], ["0", "Opted-out numbers called"]].map(([v, l]) => (
                    <div key={l} className="rounded-[2px] border border-white/10 bg-white/[0.04] p-4 text-center">
                      <p className="text-3xl font-medium tracking-tight">{v}</p>
                      <p className="mt-1 text-[10.5px] font-mono uppercase tracking-wider text-white/50 leading-tight">{l}</p>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        </div>
        <div className="rounded-[2px] border border-[#CBC8BE] bg-[#EBE9E2] p-6 sm:p-8 lg:p-10">
          <AnimatePresence mode="wait">
            <motion.div key={tab} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -12 }} transition={{ duration: 0.3 }}>
              <span className="inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.16em] text-[#4A473F]"><Icon className="w-4 h-4" /> {data.label}</span>
              <h3 className="mt-3 text-2xl sm:text-3xl font-medium tracking-tight text-[#121212]">{data.title}</h3>
              <p className="mt-3 text-sm sm:text-base leading-relaxed text-[#4A473F]">{data.body}</p>
              <ul className="mt-6 space-y-2.5">
                {data.points.map((p) => (
                  <li key={p} className="flex items-center gap-3 text-sm text-[#262523]">
                    <span className="w-5 h-5 rounded-full bg-[#121212] text-white flex items-center justify-center flex-shrink-0"><Check className="w-3 h-3" /></span>{p}
                  </li>
                ))}
              </ul>
            </motion.div>
          </AnimatePresence>
        </div>
      </Reveal>
    </section>
  );
}

// ── Every call, written down ─────────────────────────────────────────────────
export function CallRecord() {
  const [tab, setTab] = useState(0);
  const tabs = ["Summary", "Transcript", "Details"];
  return (
    <section className="py-14 lg:py-20 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-center">
        <div className="lg:col-span-5">
          <SectionHead
            eyebrow="After every call"
            title="Every call, written down."
            intro="Each call gets a transcript, a summary, an outcome and the details you asked the agent to collect. Send them to your CRM with signed webhooks, pull them through the API, or export to CSV."
          />
          <Reveal className="-mt-6 grid grid-cols-2 gap-3">
            {[
              [FileText, "Transcript and summary"],
              [Sparkles, "Outcome label"],
              [Database, "Fields you choose"],
              [Webhook, "Signed webhooks and API"],
            ].map(([I, l]) => {
              const Ico = I as typeof FileText;
              return (
                <div key={l as string} className="flex items-center gap-2.5 text-sm text-[#262523]">
                  <span className="w-8 h-8 rounded-[2px] bg-[#EBE9E2] border border-[#CBC8BE] flex items-center justify-center flex-shrink-0"><Ico className="w-4 h-4" /></span>
                  {l as string}
                </div>
              );
            })}
          </Reveal>
        </div>
        <Reveal delay={0.1} className="lg:col-span-7">
          <div className="rounded-[2px] border border-[#CBC8BE] bg-[#F7F6F2] shadow-[0_30px_80px_-40px_rgba(18,18,18,0.35)] overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#E5E3DC]">
              <div className="min-w-0">
                <p className="text-sm font-medium text-[#121212] truncate">+91 98••• ••201 · Clinic receptionist</p>
                <p className="text-[11px] font-mono text-[#6B675E]">Inbound · 0:42 · 1 min billed · 20 Nov, 6:53 pm IST</p>
              </div>
              <span className="flex-shrink-0 inline-flex items-center gap-1.5 rounded-full bg-[#D1FAE5] text-[#065F46] text-[11px] font-medium px-2.5 py-1"><CalendarCheck className="w-3.5 h-3.5" /> Appointment booked</span>
            </div>
            <div className="px-5 pt-3 flex gap-5 border-b border-[#E5E3DC]" role="tablist" aria-label="Call record">
              {tabs.map((t, k) => (
                <button key={t} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`relative pb-3 text-sm cursor-pointer ${tab === k ? "text-[#121212] font-medium" : "text-[#6B675E] hover:text-[#121212]"}`}>
                  {t}
                  {tab === k && <motion.span layoutId="rec-tab" className="absolute left-0 right-0 -bottom-px h-0.5 bg-[#121212]" />}
                </button>
              ))}
            </div>
            <div className="p-5 min-h-[214px]">
              <AnimatePresence mode="wait">
                <motion.div key={tab} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.2 }}>
                  {tab === 0 && (
                    <div className="space-y-4">
                      <p className="text-sm leading-relaxed text-[#262523]">Caller asked for a check-up tomorrow morning. Agent offered 11:00 and 12:30; caller chose 11:00. Appointment booked and a WhatsApp confirmation sent after the caller agreed.</p>
                      <div className="flex items-center gap-3 rounded-[2px] border border-[#E5E3DC] bg-white px-3 py-2.5">
                        <span className="w-8 h-8 flex-shrink-0"><LazyLottie animationData={BARS_INK} loop autoplay className="w-8 h-8" /></span>
                        <span className="text-xs text-[#4A473F]">Recording is off by default. When you switch it on, callers hear a notice first.</span>
                      </div>
                    </div>
                  )}
                  {tab === 1 && (
                    <div className="space-y-2.5 text-[13px]">
                      {[
                        ["Agent", "Namaste, Lotus Dental Clinic. Main Meera bol rahi hoon, kaise madad karun?"],
                        ["Caller", "Kal subah ka appointment mil jayega?"],
                        ["Agent", "Haan ji. Kal 11 baje aur 12:30 free hain. Kaunsa time theek rahega?"],
                        ["Caller", "11 baje. Aur WhatsApp pe confirm kar dena."],
                      ].map(([w, t], k) => (
                        <p key={k} className="leading-snug"><span className={`font-mono text-[11px] uppercase tracking-wider mr-2 ${w === "Agent" ? "text-[#047857]" : "text-[#6B675E]"}`}>{w}</span><span className="text-[#262523]">{t}</span></p>
                      ))}
                    </div>
                  )}
                  {tab === 2 && (
                    <dl className="grid grid-cols-2 gap-px bg-[#E5E3DC] border border-[#E5E3DC] text-sm">
                      {[["Patient name", "Riya Sharma"], ["Visit type", "Check-up"], ["Date", "Tomorrow"], ["Time", "11:00 AM"], ["WhatsApp consent", "Yes"], ["Follow-up needed", "No"]].map(([k, v]) => (
                        <div key={k} className="bg-white px-3 py-2.5">
                          <dt className="text-[10.5px] font-mono uppercase tracking-wider text-[#6B675E]">{k}</dt>
                          <dd className="mt-0.5 text-[#121212]">{v}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </motion.div>
              </AnimatePresence>
            </div>
            <p className="px-5 py-2.5 border-t border-[#E5E3DC] text-[10.5px] font-mono uppercase tracking-wider text-[#9C998F]">Example record, shown for illustration</p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

// ── Comparison ───────────────────────────────────────────────────────────────
export function Comparison({ setPage }: { setPage: (p: Page) => void }) {
  const rows: [string, string, string, string][] = [
    ["How the voice works", "One speech-to-speech model", "Speech-to-text, LLM and text-to-speech chained", "People on a calling floor"],
    ["Languages", "7 Indian languages + Hinglish", "Depends on each vendor", "Depends on who you hire"],
    ["Answers from your documents", "Built in", "Set up separately", "Scripts and training"],
    ["Your +91 number", "Your own, from your carrier", "Bought separately", "Your own lines"],
    ["Pricing", "All-inclusive minute plans", "Each service billed separately", "Salary per caller"],
    ["Time to first call", "Same day", "Days of engineering", "Weeks of hiring"],
  ];
  return (
    <section className="py-14 lg:py-20 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <SectionHead eyebrow="Compare" title="One platform, instead of a stack of vendors or a calling floor." center />
      <Reveal className="overflow-x-auto rounded-[2px] border border-[#CBC8BE]">
        <table className="w-full min-w-[720px] text-sm border-collapse">
          <thead>
            <tr className="text-left">
              <th className="p-4 font-mono text-[11px] uppercase tracking-wider text-[#6B675E] bg-[#EBE9E2] w-[22%]" scope="col"><span className="sr-only">Feature</span></th>
              <th className="p-4 bg-[#0B0C0A] text-white font-medium w-[30%]" scope="col">Claritiy Voice</th>
              <th className="p-4 bg-[#EBE9E2] text-[#4A473F] font-medium" scope="col">Chained AI services</th>
              <th className="p-4 bg-[#EBE9E2] text-[#4A473F] font-medium" scope="col">Human call centre</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([f, a, b, c]) => (
              <tr key={f} className="border-t border-[#D6D3CA]">
                <th scope="row" className="p-4 text-left font-medium text-[#121212] bg-[#EBE9E2]">{f}</th>
                <td className="p-4 bg-[#121410] text-white"><span className="inline-flex items-start gap-2"><Check className="w-4 h-4 mt-0.5 text-[#34D399] flex-shrink-0" />{a}</span></td>
                <td className="p-4 bg-[#F2F0EA] text-[#4A473F]">{b}</td>
                <td className="p-4 bg-[#F2F0EA] text-[#4A473F]">{c}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Reveal>
      <Reveal className="mt-6 text-center">
        <button type="button" onClick={() => setPage("compare")} className="inline-flex items-center gap-1.5 text-sm font-medium text-[#121212] underline underline-offset-4 decoration-[#9C998F] hover:decoration-[#121212] cursor-pointer">
          Detailed platform comparison <ArrowRight className="w-4 h-4" />
        </button>
      </Reveal>
    </section>
  );
}

// ── Privacy and consent ──────────────────────────────────────────────────────
export function Trust({ setPage }: { setPage: (p: Page) => void }) {
  const items = [
    [Lock, "Encrypted call streams", "Call audio travels over TLS-encrypted connections."],
    [Mic, "Recording off by default", "When you switch it on, callers hear a notice at the start of the call."],
    [UserX, "Opt-outs respected", "Numbers on your opt-out list are skipped by every campaign."],
    [ShieldCheck, "Consent per campaign", "Each campaign asks you to confirm consent before it dials."],
    [FileText, "Personal details hidden", "Transcripts can hide personal details, and data is deleted after the retention period you choose."],
    [KeyRound, "Encrypted credentials", "Carrier keys and calendar tokens are stored encrypted."],
  ] as const;
  return (
    <section className="px-2 sm:px-3">
      <div className="relative overflow-hidden rounded-[2px] bg-[#0B0C0A] text-white">
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(45%_55%_at_15%_10%,rgba(16,185,129,0.16),transparent_70%)]" />
        <div className="relative max-w-7xl mx-auto px-5 sm:px-8 lg:px-10 py-14 lg:py-20">
          <SectionHead dark eyebrow="Privacy and consent" title="Built for calls people trust." intro="Privacy controls are on from the first call, not an add-on for big contracts." />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-px bg-white/10 border border-white/10">
            {items.map(([I, t, d], k) => (
              <Reveal key={t} delay={(k % 3) * 0.06} className="bg-[#0B0C0A] p-6 sm:p-7">
                <I className="w-5 h-5 text-[#34D399]" />
                <h3 className="mt-4 text-base font-medium text-white">{t}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-white/60">{d}</p>
              </Reveal>
            ))}
          </div>
          <Reveal className="mt-8">
            <button type="button" onClick={() => setPage("security")} className="inline-flex items-center gap-1.5 text-sm font-medium text-white underline underline-offset-4 decoration-white/30 hover:decoration-white cursor-pointer">
              How we protect your data <ArrowRight className="w-4 h-4" />
            </button>
          </Reveal>
        </div>
      </div>
    </section>
  );
}

// ── Pricing teaser ───────────────────────────────────────────────────────────
export function PricingTeaser({ setPage }: { setPage: (p: Page) => void }) {
  const plans = usePublicPlans();
  return (
    <section className="py-14 lg:py-20 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <SectionHead
        eyebrow="Pricing"
        title="Minute plans with everything included."
        intro={`Each plan is a one-time minute pack, valid ${PLAN_VALIDITY_DAYS} days. A call uses minutes from your plan, counted per started minute; unanswered calls use none.`}
      />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {plans.map((p, k) => (
          <Reveal key={p.key} delay={k * 0.08} className={`rounded-[2px] border p-6 sm:p-7 flex flex-col ${k === 1 ? "bg-[#0B0C0A] border-[#0B0C0A] text-white" : "bg-[#EBE9E2] border-[#CBC8BE] text-[#121212]"}`}>
            <div className="flex items-center justify-between">
              <h3 className={`text-lg font-medium ${k === 1 ? "text-white" : "text-[#121212]"}`}>{p.name}</h3>
              <span className={`text-[10.5px] font-mono uppercase tracking-wider rounded-full px-2 py-0.5 border ${k === 1 ? "border-white/20 text-white/70" : "border-[#CBC8BE] text-[#4A473F]"}`}>{p.tag}</span>
            </div>
            <p className="mt-5 text-4xl font-medium tracking-tight">{formatInr(p.price)}</p>
            <p className={`mt-1 text-sm ${k === 1 ? "text-white/60" : "text-[#4A473F]"}`}>{p.minutes.toLocaleString("en-IN")} minutes · about ₹{effectiveRate(p)} a minute</p>
            <p className={`mt-4 text-sm leading-relaxed flex-1 ${k === 1 ? "text-white/70" : "text-[#4A473F]"}`}>{p.description}</p>
            <button
              type="button"
              onClick={() => setPage("pricing")}
              className={`mt-6 inline-flex items-center justify-center gap-2 rounded-[2px] px-4 py-3 text-sm font-medium transition-colors cursor-pointer ${k === 1 ? "bg-white text-[#0B0C0A] hover:bg-[#ECFDF5]" : "bg-[#121212] text-white hover:bg-black"}`}
            >
              See what's included <ArrowRight className="w-4 h-4" />
            </button>
          </Reveal>
        ))}
      </div>
      <p className="mt-5 text-xs text-[#6B675E]">Prices in INR. GST is shown on your invoice.</p>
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
    <section className="py-14 lg:py-20 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
        <div className="lg:col-span-4">
          <SectionHead eyebrow="Questions" title="Asked before the first call." />
          <Reveal className="-mt-6">
            <button type="button" onClick={() => setPage("faq")} className="inline-flex items-center gap-1.5 text-sm font-medium text-[#121212] underline underline-offset-4 decoration-[#9C998F] hover:decoration-[#121212] cursor-pointer">
              All questions <ArrowRight className="w-4 h-4" />
            </button>
          </Reveal>
        </div>
        <Reveal className="lg:col-span-8 border-t border-[#CBC8BE]">
          {FAQS.map(([q, a], k) => {
            const isOpen = open === k;
            return (
              <div key={q} className="border-b border-[#CBC8BE]">
                <h3>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={`faq-${k}`}
                    onClick={() => setOpen(isOpen ? null : k)}
                    className="w-full flex items-center justify-between gap-6 py-5 text-left text-base sm:text-lg font-medium text-[#121212] cursor-pointer"
                  >
                    {q}
                    <ChevronDown className={`w-5 h-5 flex-shrink-0 transition-transform duration-300 ${isOpen ? "rotate-180" : ""}`} />
                  </button>
                </h3>
                <AnimatePresence initial={false}>
                  {isOpen && (
                    <motion.div id={`faq-${k}`} initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }} className="overflow-hidden">
                      <p className="pb-5 pr-10 text-sm sm:text-base leading-relaxed text-[#4A473F]">{a}</p>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </Reveal>
      </div>
    </section>
  );
}

// ── Final call to action ─────────────────────────────────────────────────────
export function FinalCta({ setPage }: { setPage: (p: Page) => void }) {
  return (
    <section className="px-2 sm:px-3 pb-3">
      <div className="relative overflow-hidden rounded-[2px] bg-[#0B0C0A] text-white">
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(50%_70%_at_50%_100%,rgba(16,185,129,0.25),transparent_70%)]" />
        <div aria-hidden className="absolute left-1/2 -translate-x-1/2 -bottom-[430px] w-[760px] h-[760px] opacity-50">
          <LazyLottie animationData={RINGS_DARK} loop autoplay className="w-full h-full" />
        </div>
        <div className="relative max-w-4xl mx-auto px-5 sm:px-8 py-24 lg:py-32 text-center">
          <Eyebrow dark>Start today</Eyebrow>
          <h2 className="mt-5 text-white text-4xl sm:text-6xl font-medium tracking-[-0.035em] leading-[1.03]">Give every caller an answer.</h2>
          <p className="mt-6 text-base sm:text-lg text-white/65 max-w-2xl mx-auto leading-relaxed">
            Pick a template, write what the agent should do, and test it in your browser before you pay. Real calls start with a plan, on the +91 number from your own carrier account.
          </p>
          <div className="mt-9 flex flex-wrap justify-center gap-3">
            <button type="button" onClick={() => setPage("dashboard")} className="group inline-flex items-center gap-2 rounded-[2px] bg-white text-[#0B0C0A] px-6 py-3.5 text-sm font-semibold shadow-[0_10px_40px_-10px_rgba(52,211,153,0.7)] hover:bg-[#ECFDF5] transition-colors cursor-pointer">
              Build your AI agent <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
            </button>
            <button type="button" onClick={() => setPage("contact")} className="inline-flex items-center gap-2 rounded-[2px] border border-white/20 px-6 py-3.5 text-sm font-medium text-white hover:bg-white/[0.06] transition-colors cursor-pointer">
              Talk to our team
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
