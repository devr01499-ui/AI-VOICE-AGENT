import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  BookOpen, CalendarCheck, CheckCircle2, ClipboardCheck, FileText, Hand, Languages, ListChecks,
  MessageCircle, Pause, Phone, PhoneIncoming, PhoneOutgoing, Play, Webhook, type LucideIcon,
} from "lucide-react";

/**
 * Home page hero: an animated example call. Three everyday calls (clinic booking, COD order check,
 * EMI reminder) play one after another: the caller and the AI agent talk (word by word, like live
 * captions), the agent does its jobs (calendar, WhatsApp, your systems) and the call is saved with a
 * summary. Everything shown is a real product feature; names, numbers and businesses are made up and
 * the stage says so. No timing or accuracy figures are shown (docs/COMPLIANCE_NOTES.md).
 *
 * Cost: one 80 ms timer while the stage is on screen and the tab is visible; nothing runs otherwise.
 * People who ask for reduced motion see each call complete, without animation.
 */

type Feature = "number" | "lang" | "interrupt" | "kb" | "calendar" | "whatsapp" | "webhook" | "list";
type Who = "caller" | "agent";
type Step =
  | { kind: "ring" }
  | { kind: "say"; who: Who; text: string; cutAt?: number; source?: string; uses?: Feature[] }
  | { kind: "act"; text: string; icon: LucideIcon; uses?: Feature[] }
  | { kind: "save" };

interface Scenario {
  id: string;
  industry: string;
  task: string;
  direction: "in" | "out";
  language: string;
  caller: { name: string; initials: string; number: string };
  steps: Step[];
  summary: [string, string][];
}

const SCENARIOS: Scenario[] = [
  {
    id: "clinic",
    industry: "Clinic",
    task: "Books an appointment",
    direction: "in",
    language: "Hinglish",
    caller: { name: "Priya Sharma", initials: "PS", number: "+91 98••• ••210" },
    steps: [
      { kind: "ring" },
      { kind: "say", who: "caller", text: "Hello, kal dentist ka appointment mil sakta hai? Aur check-up ki fees kitni hai?" },
      { kind: "act", text: "Checked free slots in Google Calendar", icon: CalendarCheck, uses: ["calendar"] },
      { kind: "say", who: "agent", text: "Ji zaroor! Check-up ki fees ₹500 hai. Kal subah 11 baje aur shaam 5 baje slot khaali hai. Aapko kaunsa time theek rahega?", source: "Fee taken from your price list", uses: ["kb"] },
      { kind: "say", who: "caller", text: "11 baje theek hai. Naam Priya Sharma." },
      { kind: "say", who: "agent", text: "Ho gaya, Priya ji! Kal subah 11 baje ka appointment book hai. Details WhatsApp par bhej di hain." },
      { kind: "act", text: "Appointment booked: tomorrow, 11:00 AM", icon: CalendarCheck },
      { kind: "act", text: "Confirmation sent on WhatsApp", icon: MessageCircle, uses: ["whatsapp"] },
      { kind: "save" },
    ],
    summary: [["Caller", "Priya Sharma"], ["Reason", "Dental check-up"], ["Booked", "Tomorrow, 11:00 AM"], ["Outcome", "Appointment booked"]],
  },
  {
    id: "store",
    industry: "Online store",
    task: "Confirms a COD order",
    direction: "out",
    language: "Hindi",
    caller: { name: "Rahul Verma", initials: "RV", number: "+91 97••• ••583" },
    steps: [
      { kind: "ring" },
      { kind: "say", who: "agent", text: "Namaste Rahul ji, main Lotus Store se Aarna bol rahi hoon. Aapke ₹1,499 ke cash-on-delivery order ke liye call kiya hai. Kya main aapka delivery address confirm kar sakti hoon?", cutAt: 24, source: "Order details from your call list", uses: ["list"] },
      { kind: "say", who: "caller", text: "Haan haan, address wahi hai. Bas shaam ko bhejna, din mein ghar pe koi nahi hota.", uses: ["interrupt"] },
      { kind: "say", who: "agent", text: "Bilkul, Rahul ji. Order confirm ho gaya hai, delivery shaam 5 baje ke baad hogi. Dhanyavaad!" },
      { kind: "act", text: "COD order #LS-4821 confirmed", icon: ClipboardCheck },
      { kind: "act", text: "Delivery note added: after 5 PM", icon: FileText },
      { kind: "act", text: "Update sent to your store system", icon: Webhook, uses: ["webhook"] },
      { kind: "save" },
    ],
    summary: [["Customer", "Rahul Verma"], ["Order", "#LS-4821 · ₹1,499 COD"], ["Delivery", "After 5 PM"], ["Outcome", "Order confirmed"]],
  },
  {
    id: "finance",
    industry: "Finance",
    task: "Sends an EMI reminder",
    direction: "out",
    language: "English",
    caller: { name: "Ravi Iyer", initials: "RI", number: "+91 99••• ••047" },
    steps: [
      { kind: "ring" },
      { kind: "say", who: "agent", text: "Hello Mr. Iyer, this is Aarna from Lotus Finance. A quick reminder: your EMI of ₹4,200 is due on the 5th. Shall I send you the payment link?", source: "Amount and due date from your call list", uses: ["list"] },
      { kind: "say", who: "caller", text: "Yes, please send it. I'll pay by Friday." },
      { kind: "say", who: "agent", text: "Done! The payment link is on WhatsApp, and I've noted Friday as your payment date. Thank you, Mr. Iyer." },
      { kind: "act", text: "Payment link sent on WhatsApp", icon: MessageCircle, uses: ["whatsapp"] },
      { kind: "act", text: "Promise to pay noted: Friday", icon: ClipboardCheck },
      { kind: "save" },
    ],
    summary: [["Customer", "Ravi Iyer"], ["EMI due", "₹4,200 on the 5th"], ["Promised", "Friday"], ["Outcome", "Promise to pay"]],
  },
];

const FEATURES: { id: Feature; label: string; icon: LucideIcon }[] = [
  { id: "number", label: "Your +91 number", icon: Phone },
  { id: "lang", label: "7 Indian languages", icon: Languages },
  { id: "interrupt", label: "Callers can interrupt", icon: Hand },
  { id: "kb", label: "Answers from your documents", icon: BookOpen },
  { id: "calendar", label: "Google Calendar", icon: CalendarCheck },
  { id: "whatsapp", label: "WhatsApp messages", icon: MessageCircle },
  { id: "webhook", label: "Data to your systems", icon: Webhook },
  { id: "list", label: "Calls from your list", icon: ListChecks },
];

// ── Timing ────────────────────────────────────────────────────────────────────
const TICK = 80;
const WORD_MS = 140;
const AGENT_LEAD = 650; // "thinking" dots before the agent speaks
const CALLER_LEAD = 250;

const wordsOf = (text: string) => text.split(" ");
const shownWords = (s: Extract<Step, { kind: "say" }>) => s.cutAt ?? wordsOf(s.text).length;
const leadOf = (s: Extract<Step, { kind: "say" }>) => (s.who === "agent" ? AGENT_LEAD : CALLER_LEAD);

function stepMs(s: Step): number {
  if (s.kind === "ring") return 1700;
  if (s.kind === "act") return 1100;
  if (s.kind === "save") return 6000;
  return leadOf(s) + shownWords(s) * WORD_MS + (s.cutAt ? 200 : 800);
}

interface PlayState { sc: number; i: number; el: number }

function advance(p: PlayState, dt: number): PlayState {
  let { sc, i, el } = p;
  el += dt;
  while (el >= stepMs(SCENARIOS[sc].steps[i])) {
    el -= stepMs(SCENARIOS[sc].steps[i]);
    i += 1;
    if (i >= SCENARIOS[sc].steps.length) return { sc: (sc + 1) % SCENARIOS.length, i: 0, el: 0 };
  }
  return { sc, i, el };
}

const endOf = (sc: number): PlayState => {
  const steps = SCENARIOS[sc].steps;
  return { sc, i: steps.length - 1, el: stepMs(steps[steps.length - 1]) - 1 };
};

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

// ── Small visual pieces ───────────────────────────────────────────────────────
function Bars({ active, count = 14, tone = "light" }: { active: boolean; count?: number; tone?: "light" | "green" }) {
  const color = tone === "green" ? "#4ADE80" : "#EDEBE4";
  return (
    <div className="flex items-end gap-[3px] h-5" aria-hidden>
      {Array.from({ length: count }, (_, k) => (
        <span
          key={k}
          className={`w-[3px] h-full rounded-full ${active ? "wave-bar" : ""}`}
          style={{
            backgroundColor: color,
            opacity: active ? 0.9 : 0.28,
            transform: active ? undefined : "scaleY(0.18)",
            transformOrigin: "bottom center",
            ["--duration" as string]: `${0.55 + (k % 5) * 0.12}s`,
            animationDelay: `${-k * 0.09}s`,
          } as CSSProperties}
        />
      ))}
    </div>
  );
}

function AgentOrb({ speaking }: { speaking: boolean }) {
  return (
    <div className="relative w-10 h-10 flex-shrink-0" aria-hidden>
      {speaking && (
        <motion.span
          className="absolute inset-0 rounded-full bg-[#4ADE80]/35"
          animate={{ scale: [1, 1.35], opacity: [0.6, 0] }}
          transition={{ duration: 1.1, repeat: Infinity, ease: "easeOut" }}
        />
      )}
      <span
        className="absolute inset-0 rounded-full"
        style={{ background: "radial-gradient(circle at 35% 30%, #F5F3EC 0%, #A8E6C1 38%, #2F9E63 72%, #14331F 100%)" }}
      />
      <span className="absolute inset-[30%] rounded-full bg-white/40 blur-[2px]" />
    </div>
  );
}

function TypingDots() {
  return (
    <span className="inline-flex gap-1 items-center h-4" aria-label="Agent is thinking">
      {[0, 1, 2].map((k) => (
        <motion.span
          key={k}
          className="w-1.5 h-1.5 rounded-full bg-[#121212]/60"
          animate={{ opacity: [0.25, 1, 0.25], y: [0, -2, 0] }}
          transition={{ duration: 0.9, repeat: Infinity, delay: k * 0.15 }}
        />
      ))}
    </span>
  );
}

// ── The stage ────────────────────────────────────────────────────────────────
export default function LiveCallShowcase() {
  const reduced = usePrefersReducedMotion();
  const [play, setPlay] = useState<PlayState>({ sc: 0, i: 0, el: 0 });
  const [userPaused, setUserPaused] = useState(false);
  const [inView, setInView] = useState(true);
  const [pageVisible, setPageVisible] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);

  // Keep the current call's tab in view when the tabs scroll sideways (phones). Scrolls the tab row only.
  useEffect(() => {
    const row = tabsRef.current;
    const tab = row?.children[play.sc] as HTMLElement | undefined;
    if (!row || !tab || row.scrollWidth <= row.clientWidth) return;
    row.scrollTo({ left: Math.max(0, tab.offsetLeft - 4), behavior: reduced ? "auto" : "smooth" });
  }, [play.sc, reduced]);

  // Reduced motion: show each call finished instead of playing it.
  useEffect(() => {
    if (reduced) setPlay((p) => endOf(p.sc));
  }, [reduced]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const on = () => setPageVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);

  const running = !reduced && !userPaused && inView && pageVisible;
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => setPlay((p) => advance(p, TICK)), TICK);
    return () => window.clearInterval(t);
  }, [running]);

  const pick = (sc: number) => setPlay(reduced ? endOf(sc) : { sc, i: 0, el: 0 });

  const scenario = SCENARIOS[play.sc];
  const steps = scenario.steps;
  const current = steps[play.i];

  const view = useMemo(() => {
    const durations = steps.map(stepMs);
    const total = durations.reduce((a, b) => a + b, 0);
    const before = durations.slice(0, play.i).reduce((a, b) => a + b, 0);
    const progress = Math.min(1, (before + play.el) / total);

    const ringing = current.kind === "ring";
    const saved = current.kind === "save";
    const callMs = Math.max(0, before + play.el - durations[0]);
    const callSecs = Math.floor(callMs / 1000);

    // Messages so far; the one being spoken reveals word by word.
    const messages: { key: number; who: Who; text: string; cut: boolean; source?: string; thinking: boolean; live: boolean }[] = [];
    steps.forEach((s, k) => {
      if (s.kind !== "say" || k > play.i) return;
      const words = wordsOf(s.text);
      const limit = shownWords(s);
      if (k < play.i) {
        messages.push({ key: k, who: s.who, text: words.slice(0, limit).join(" "), cut: Boolean(s.cutAt), source: s.source, thinking: false, live: false });
        return;
      }
      const lead = leadOf(s);
      if (play.el < lead) {
        if (s.who === "agent") messages.push({ key: k, who: s.who, text: "", cut: false, thinking: true, live: true });
        return;
      }
      const n = Math.min(limit, Math.floor((play.el - lead) / WORD_MS) + 1);
      const done = n >= limit;
      messages.push({ key: k, who: s.who, text: words.slice(0, n).join(" "), cut: Boolean(s.cutAt) && done, source: done ? s.source : undefined, thinking: false, live: !done });
    });

    const speaking: Who | null =
      current.kind === "say" && play.el >= leadOf(current) && play.el < leadOf(current) + shownWords(current) * WORD_MS ? current.who : null;
    const thinking = current.kind === "say" && current.who === "agent" && play.el < AGENT_LEAD;

    const actions: { key: number; text: string; icon: LucideIcon; done: boolean }[] = [];
    steps.forEach((s, k) => {
      if (s.kind === "act" && k <= play.i) actions.push({ key: k, text: s.text, icon: s.icon, done: k < play.i || play.el > 450 });
    });
    if (saved) actions.push({ key: 999, text: "Transcript and summary saved to Call History", icon: FileText, done: play.el > 450 });

    const used = new Set<Feature>();
    if (!ringing) { used.add("number"); used.add("lang"); }
    steps.forEach((s, k) => {
      if (k > play.i || (s.kind !== "say" && s.kind !== "act")) return;
      const startedSpeaking = s.kind === "act" || k < play.i || play.el >= leadOf(s as Extract<Step, { kind: "say" }>);
      if (startedSpeaking) s.uses?.forEach((f) => used.add(f));
    });

    const heardLanguage = messages.some((m) => m.text.length > 0);
    const stage = saved ? 3 : actions.length > 0 && current.kind === "act" ? 2 : ringing ? 0 : actions.length > 0 ? 2 : 1;
    return { progress, ringing, saved, callSecs, messages, speaking, thinking, actions, used, heardLanguage, stage };
  }, [steps, current, play.i, play.el]);

  const clock = `${String(Math.floor(view.callSecs / 60)).padStart(2, "0")}:${String(view.callSecs % 60).padStart(2, "0")}`;
  const DirectionIcon = scenario.direction === "in" ? PhoneIncoming : PhoneOutgoing;

  const stepsList = [
    { title: scenario.direction === "in" ? "Answers the call" : "Places the call", sub: "On your own +91 number" },
    { title: "Understands the caller", sub: `${scenario.language}, interruptions included` },
    { title: "Takes action", sub: "Calendar, WhatsApp, your systems" },
    { title: "Saves the call", sub: "Transcript, summary, details" },
  ];

  const statusText = view.ringing
    ? scenario.direction === "in" ? "Incoming call…" : "Calling…"
    : view.saved ? `Call ended · ${clock}` : `On call · ${clock}`;

  const agentStatus = view.saved ? "Call saved" : view.ringing ? "Ready" : view.thinking ? "Thinking…" : view.speaking === "agent" ? "Speaking…" : "Listening…";

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label="Example call: an AI agent answering a customer"
      className="relative w-full rounded-[4px] border border-[#2F2D2A] bg-[#141312] text-[#EDEBE4] overflow-hidden shadow-[0_24px_60px_-28px_rgba(18,18,18,0.55)]"
    >
      {/* Dot grid + soft glow behind the conversation */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.35]"
        style={{ backgroundImage: "radial-gradient(rgba(237,235,228,0.10) 1px, transparent 1px)", backgroundSize: "22px 22px" }}
      />
      <div aria-hidden className="pointer-events-none absolute left-1/2 top-1/3 -translate-x-1/2 w-[520px] h-[320px] rounded-full bg-[#2F9E63]/10 blur-[90px]" />

      {/* ── Header: what this is + the three calls ─────────────────────────── */}
      <div className="relative flex flex-col lg:flex-row lg:items-center gap-3 lg:gap-6 px-4 sm:px-5 pt-4 pb-3 border-b border-[#2F2D2A]">
        <div className="flex items-center gap-3 min-w-0">
          <span className="relative flex w-2.5 h-2.5 flex-shrink-0" aria-hidden>
            <span className="absolute inset-0 rounded-full bg-[#4ADE80] opacity-60 animate-ping" />
            <span className="relative w-2.5 h-2.5 rounded-full bg-[#4ADE80]" />
          </span>
          <div className="min-w-0">
            <p className="text-[11px] font-mono font-bold tracking-[0.18em] text-[#4ADE80]">EXAMPLE CALL</p>
            <p className="text-sm sm:text-[15px] text-[#EDEBE4] leading-snug">Watch an AI agent handle a real business call, start to finish</p>
          </div>
          <button
            type="button"
            onClick={() => setUserPaused((v) => !v)}
            className="lg:hidden ml-auto w-8 h-8 flex-shrink-0 rounded-[3px] border border-[#3A3834] flex items-center justify-center text-[#EDEBE4] hover:bg-white/5 cursor-pointer"
            aria-label={userPaused ? "Play the example call" : "Pause the example call"}
          >
            {userPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
          </button>
        </div>

        <div className="flex items-stretch gap-2 lg:ml-auto min-w-0">
          <div ref={tabsRef} className="relative flex gap-2 overflow-x-auto scrollbar-hide -mx-1 px-1 min-w-0">
            {SCENARIOS.map((s, k) => {
              const active = k === play.sc;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => pick(k)}
                  aria-pressed={active}
                  className={`relative flex-shrink-0 text-left px-3 pt-1.5 pb-2 rounded-[3px] border transition-colors cursor-pointer overflow-hidden ${
                    active ? "bg-[#EDEBE4] border-[#EDEBE4] text-[#121212]" : "border-[#3A3834] text-[#C9C6BC] hover:border-[#6F6C65] hover:text-[#EDEBE4]"
                  }`}
                >
                  <span className={`block text-[10px] font-mono font-bold uppercase tracking-wider ${active ? "text-[#2F6B4A]" : "text-[#8C897F]"}`}>{s.industry}</span>
                  <span className="block text-xs font-medium whitespace-nowrap">{s.task}</span>
                  {active && (
                    <span className="absolute left-0 bottom-0 h-[3px] bg-[#2F9E63]" style={{ width: `${Math.round(view.progress * 100)}%` }} aria-hidden />
                  )}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setUserPaused((v) => !v)}
            className="hidden lg:flex w-10 flex-shrink-0 rounded-[3px] border border-[#3A3834] items-center justify-center text-[#EDEBE4] hover:bg-white/5 cursor-pointer"
            aria-label={userPaused ? "Play the example call" : "Pause the example call"}
            title={userPaused ? "Play" : "Pause"}
          >
            {userPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* ── Body: caller · conversation · results ─────────────────────────── */}
      <div className="relative grid grid-cols-1 md:grid-cols-12 gap-3 lg:gap-4 p-3 sm:p-4 lg:p-5">
        {/* LEFT: caller + what the agent is doing */}
        <div className="md:col-span-12 lg:col-span-3 flex flex-col gap-3 min-w-0">
          <div className="rounded-[4px] border border-[#2F2D2A] bg-[#1C1B19] p-3 sm:p-4">
            <div className="flex items-center gap-3">
              <div className="relative flex-shrink-0">
                {view.ringing && <span className="absolute -inset-1 rounded-full border-2 border-[#4ADE80]/60 animate-ping" aria-hidden />}
                <div className="w-11 h-11 rounded-full bg-[#2A2825] border border-[#3A3834] flex items-center justify-center text-sm font-semibold text-[#EDEBE4]">
                  {scenario.caller.initials}
                </div>
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[#EDEBE4] truncate">{scenario.caller.name}</p>
                <p className="text-[11px] font-mono text-[#A3A097] truncate">{scenario.caller.number}</p>
              </div>
              <div className="lg:hidden flex-shrink-0">
                <Bars active={view.speaking === "caller"} count={8} />
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-[2px] border border-[#3A3834] text-[#C9C6BC]">
                <DirectionIcon className="w-3 h-3" /> {scenario.direction === "in" ? "Inbound" : "Outbound"}
              </span>
              <span className={`inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-[2px] border ${view.saved ? "border-[#3A3834] text-[#A3A097]" : "border-[#2F9E63]/60 text-[#4ADE80]"}`}>
                {statusText}
              </span>
              <AnimatePresence>
                {view.heardLanguage && (
                  <motion.span
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0 }}
                    className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-[2px] bg-[#EDEBE4] text-[#121212]"
                  >
                    <Languages className="w-3 h-3" /> {scenario.language}
                  </motion.span>
                )}
              </AnimatePresence>
            </div>
            <div className="hidden lg:flex items-center justify-between mt-3 pt-3 border-t border-[#2F2D2A]">
              <span className="text-[10px] font-mono uppercase tracking-wider text-[#8C897F]">Caller voice</span>
              <Bars active={view.speaking === "caller"} count={12} />
            </div>
          </div>

          {/* Progress through the call (desktop) */}
          <ol className="hidden lg:block rounded-[4px] border border-[#2F2D2A] bg-[#1C1B19] p-4 space-y-0">
            {stepsList.map((s, k) => {
              const state = k < view.stage ? "done" : k === view.stage ? "now" : "next";
              return (
                <li key={k} className="relative flex gap-3 pb-3 last:pb-0">
                  {k < stepsList.length - 1 && (
                    <span aria-hidden className={`absolute left-[11px] top-6 bottom-0 w-px ${k < view.stage ? "bg-[#2F9E63]" : "bg-[#2F2D2A]"}`} />
                  )}
                  <span
                    className={`relative z-10 w-6 h-6 flex-shrink-0 rounded-full flex items-center justify-center text-[10px] font-mono font-bold border transition-colors ${
                      state === "done" ? "bg-[#2F9E63] border-[#2F9E63] text-white" : state === "now" ? "bg-[#EDEBE4] border-[#EDEBE4] text-[#121212]" : "border-[#3A3834] text-[#8C897F]"
                    }`}
                  >
                    {state === "done" ? <CheckCircle2 className="w-3.5 h-3.5" /> : k + 1}
                  </span>
                  <div className="min-w-0 pt-0.5">
                    <p className={`text-xs font-semibold leading-tight ${state === "next" ? "text-[#8C897F]" : "text-[#EDEBE4]"}`}>{s.title}</p>
                    <p className="text-[11px] text-[#A3A097] leading-snug mt-0.5">{s.sub}</p>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>

        {/* CENTER: the conversation */}
        <div className="md:col-span-7 lg:col-span-6 min-w-0 rounded-[4px] border border-[#2F2D2A] bg-[#1A1917]/90 flex flex-col">
          <div className="flex items-center gap-3 px-3 sm:px-4 py-3 border-b border-[#2F2D2A]">
            <AgentOrb speaking={view.speaking === "agent"} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[#EDEBE4] truncate">AI agent · Aarna</p>
              <p className="text-[11px] font-mono text-[#A3A097]">{agentStatus}</p>
            </div>
            <Bars active={view.speaking === "agent"} count={16} tone="green" />
          </div>

          <div
            className="relative h-[250px] sm:h-[300px] lg:h-[332px] overflow-hidden flex flex-col justify-end gap-2.5 px-3 sm:px-4 py-3"
            style={{ maskImage: "linear-gradient(to bottom, transparent 0, #000 44px)", WebkitMaskImage: "linear-gradient(to bottom, transparent 0, #000 44px)" }}
          >
            {view.ringing && (
              <motion.div
                key={`ring-${scenario.id}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center px-6"
              >
                <motion.div
                  animate={{ rotate: [0, -12, 12, -12, 12, 0] }}
                  transition={{ duration: 0.9, repeat: Infinity, repeatDelay: 0.4 }}
                  className="w-14 h-14 rounded-full bg-[#2F9E63] flex items-center justify-center"
                >
                  <DirectionIcon className="w-6 h-6 text-white" />
                </motion.div>
                <p className="text-sm text-[#EDEBE4]">
                  {scenario.direction === "in" ? `${scenario.caller.name} is calling your business` : `Calling ${scenario.caller.name} from your call list`}
                </p>
                <p className="text-[11px] font-mono text-[#A3A097]">{scenario.direction === "in" ? "The AI agent picks up, day or night" : "Within calling hours, from your +91 number"}</p>
              </motion.div>
            )}

            {view.messages.map((m) => (
              <motion.div
                key={`${scenario.id}-${m.key}`}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25 }}
                className={`flex flex-col max-w-[88%] sm:max-w-[80%] ${m.who === "agent" ? "self-end items-end" : "self-start items-start"}`}
              >
                <span className="text-[10px] font-mono uppercase tracking-wider text-[#8C897F] mb-1">
                  {m.who === "agent" ? "AI agent" : scenario.caller.name.split(" ")[0]}
                </span>
                <div
                  className={`px-3.5 py-2.5 text-[13px] sm:text-sm leading-relaxed rounded-[10px] break-words ${
                    m.who === "agent" ? "bg-[#EDEBE4] text-[#121212] rounded-br-[2px]" : "bg-[#2A2825] text-[#EDEBE4] border border-[#3A3834] rounded-bl-[2px]"
                  }`}
                >
                  {m.thinking ? <TypingDots /> : (
                    <>
                      {m.text}
                      {m.cut && <span className="text-[#121212]/50"> —</span>}
                      {m.live && <span className="inline-block w-[2px] h-[1em] align-[-2px] ml-0.5 bg-current opacity-60 animate-pulse" aria-hidden />}
                    </>
                  )}
                </div>
                {m.cut && (
                  <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-mono text-[#4ADE80]">
                    <Hand className="w-3 h-3" /> Caller cut in, the agent stopped and listened
                  </span>
                )}
                {m.source && (
                  <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-mono text-[#A3A097]">
                    <BookOpen className="w-3 h-3" /> {m.source}
                  </span>
                )}
              </motion.div>
            ))}
          </div>
        </div>

        {/* RIGHT: what the agent did + the saved summary */}
        <div className="md:col-span-5 lg:col-span-3 min-w-0 flex flex-col gap-3">
          <div className={`rounded-[4px] border border-[#2F2D2A] bg-[#1C1B19] p-3 sm:p-4 flex-col min-h-[156px] md:flex-1 lg:min-h-0 ${view.saved ? "hidden lg:flex" : "flex"}`}>
            <p className="text-[10px] font-mono font-bold uppercase tracking-[0.14em] text-[#8C897F] mb-2.5">What the agent did</p>
            {view.actions.length === 0 ? (
              <p className="text-xs text-[#8C897F] leading-relaxed">Actions show up here as the agent works: bookings, messages, updates.</p>
            ) : (
              <ul className="space-y-2">
                {view.actions.map((a) => {
                  const Icon = a.icon;
                  return (
                    <motion.li
                      key={`${scenario.id}-${a.key}`}
                      initial={{ opacity: 0, x: 8 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.25 }}
                      className="flex items-start gap-2.5"
                    >
                      <span className={`mt-px w-6 h-6 flex-shrink-0 rounded-[3px] flex items-center justify-center ${a.done ? "bg-[#2F9E63]/20 text-[#4ADE80]" : "bg-[#2A2825] text-[#A3A097]"}`}>
                        {a.done ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Icon className="w-3.5 h-3.5 animate-pulse" />}
                      </span>
                      <span className={`text-xs leading-snug pt-1 ${a.done ? "text-[#EDEBE4]" : "text-[#A3A097]"}`}>{a.text}</span>
                    </motion.li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className={`relative rounded-[4px] border border-[#2F2D2A] bg-[#1C1B19] p-3 sm:p-4 min-h-[156px] md:flex-1 lg:flex-none lg:min-h-[148px] ${view.saved ? "block" : "hidden lg:block"}`}>
            <AnimatePresence mode="wait">
              {view.saved ? (
                <motion.div key={`sum-${scenario.id}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }}>
                  <p className="flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-[0.14em] text-[#4ADE80] mb-2.5">
                    <FileText className="w-3 h-3" /> Saved to Call History
                  </p>
                  <dl className="space-y-1.5">
                    {scenario.summary.map(([k, v]) => (
                      <div key={k} className="flex items-baseline justify-between gap-3 text-xs">
                        <dt className="text-[#A3A097] flex-shrink-0">{k}</dt>
                        <dd className="text-[#EDEBE4] font-medium text-right min-w-0 break-words">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </motion.div>
              ) : (
                <motion.div key="sum-wait" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="h-full">
                  <p className="text-[10px] font-mono font-bold uppercase tracking-[0.14em] text-[#8C897F] mb-2.5">Call summary</p>
                  <div className="space-y-2" aria-hidden>
                    {[78, 62, 70, 54].map((w, k) => (
                      <div key={k} className="h-2.5 rounded-full bg-[#2A2825]" style={{ width: `${w}%` }} />
                    ))}
                  </div>
                  <p className="text-[11px] text-[#8C897F] mt-3">Written for you when the call ends.</p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* ── Footer: features used on this call ────────────────────────────── */}
      <div className="relative flex flex-col lg:flex-row lg:items-center gap-2 lg:gap-4 px-4 sm:px-5 py-3 border-t border-[#2F2D2A]">
        <span className="text-[10px] font-mono font-bold uppercase tracking-[0.14em] text-[#8C897F] flex-shrink-0">Used on this call</span>
        <div className="flex gap-1.5 overflow-x-auto scrollbar-hide md:flex-wrap min-w-0 -mx-1 px-1">
          {FEATURES.map((f) => {
            const on = view.used.has(f.id);
            const Icon = f.icon;
            return (
              <span
                key={f.id}
                className={`inline-flex items-center gap-1.5 flex-shrink-0 text-[11px] px-2 py-1 rounded-[3px] border transition-colors duration-300 ${
                  on ? "bg-[#EDEBE4] border-[#EDEBE4] text-[#121212]" : "border-[#2F2D2A] text-[#8C897F]"
                }`}
              >
                <Icon className="w-3 h-3" /> {f.label}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
