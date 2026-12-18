import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowRight, CalendarCheck, FileText, MessageCircle, PhoneIncoming, Play } from "lucide-react";
import LazyLottie from "../animation/LazyLottie";
import { checkDrawLottie, pulseRingsLottie, voiceBarsLottie } from "./homeLotties";
import { formatInr, lowestPricePlan, usePublicPlans } from "../../lib/plans";

type Page = any;

// Built once; the player only reads them.
const BARS = voiceBarsLottie("#34D399");
const RINGS = pulseRingsLottie("#34D399");
const CHECK = checkDrawLottie("#34D399");

/** True while the element is on screen (animations pause when it is not). */
export function useInView<T extends Element>(threshold = 0.15) {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, inView] as const;
}

// ── Example call ─────────────────────────────────────────────────────────────
// A made-up clinic call in Hinglish, labelled as an example. Each outcome is a real product feature:
// Google Calendar booking, a WhatsApp confirmation sent only after the caller agrees, and the call
// summary in Call History.
const TURNS: { who: "agent" | "caller"; text: string }[] = [
  { who: "agent", text: "Namaste, Lotus Dental Clinic. Main Meera bol rahi hoon, kaise madad karun?" },
  { who: "caller", text: "Kal subah ka appointment mil jayega?" },
  { who: "agent", text: "Haan ji. Kal 11 baje aur 12:30 free hain. Kaunsa time theek rahega?" },
  { who: "caller", text: "11 baje. Aur WhatsApp pe confirm kar dena." },
  { who: "agent", text: "Ho gaya. Kal 11 baje book hai, confirmation WhatsApp par bhej rahi hoon." },
];
const OUTCOMES = [
  { icon: CalendarCheck, text: "Appointment booked", meta: "Google Calendar · Tomorrow 11:00" },
  { icon: MessageCircle, text: "Confirmation sent", meta: "WhatsApp · caller said yes" },
  { icon: FileText, text: "Summary saved", meta: "Call History" },
];
const STEP_MS = 2300;
const STEPS = TURNS.length + OUTCOMES.length + 2; // turns, outcomes, then a pause before the loop

function CallConsole() {
  const reduced = useReducedMotion();
  const [ref, inView] = useInView<HTMLDivElement>();
  const motionOn = !reduced && inView;
  const [step, setStep] = useState(reduced ? STEPS - 1 : 1);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (!motionOn) return;
    const t = setInterval(() => setStep((s) => (s + 1) % STEPS), STEP_MS);
    return () => clearInterval(t);
  }, [motionOn]);
  const live = step >= 1 && step <= TURNS.length;
  useEffect(() => {
    if (!motionOn || !live) return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [motionOn, live]);
  useEffect(() => { if (step === 0) setSeconds(0); }, [step]);

  const shown = reduced ? TURNS.length : Math.min(step, TURNS.length);
  const outcomes = reduced ? OUTCOMES.length : Math.max(0, Math.min(step - TURNS.length, OUTCOMES.length));
  const speaking = !reduced && step <= TURNS.length && shown > 0 && TURNS[shown - 1].who === "agent";
  const clock = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <div ref={ref} data-testid="hero-call" className="relative">
      {/* Soft light behind the card */}
      <div aria-hidden className="absolute -inset-6 bg-[radial-gradient(closest-side,rgba(16,185,129,0.22),transparent)] blur-2xl" />
      <div className="relative rounded-[2px] border border-white/10 bg-[#111310]/90 backdrop-blur-xl shadow-[0_40px_120px_-40px_rgba(0,0,0,0.9)] overflow-hidden">
        {/* Header */}
        <div className="flex items-center gap-3 px-4 sm:px-5 py-3.5 border-b border-white/10">
          <div className="relative w-9 h-9 flex-shrink-0">
            <LazyLottie animationData={RINGS} loop autoplay={motionOn} className="absolute -inset-3" />
            <span className="absolute inset-0 rounded-full bg-[#10B981]/15 border border-[#34D399]/40 flex items-center justify-center text-[#6EE7B7]">
              <PhoneIncoming className="w-4 h-4" />
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-white truncate">Incoming call · +91 98••• ••201</p>
            <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-white/45">Example call · Clinic receptionist</p>
          </div>
          <span className="hidden sm:inline-flex text-[11px] font-mono text-white/60 border border-white/10 rounded-full px-2 py-0.5">Hinglish</span>
          <span className="text-xs font-mono tabular-nums text-[#6EE7B7]" aria-hidden>{clock}</span>
        </div>

        {/* Transcript */}
        <div className="px-4 sm:px-5 py-4 h-[292px] sm:h-[300px] flex flex-col justify-end gap-2.5 overflow-hidden" aria-live="off">
          <AnimatePresence initial={false}>
            {TURNS.slice(0, shown).map((t, k) => (
              <motion.div
                key={`${k}-${t.text}`}
                layout={!reduced}
                initial={reduced ? false : { opacity: 0, y: 14, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.2 } }}
                transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
                className={`flex items-end gap-2 ${t.who === "caller" ? "justify-end" : ""}`}
              >
                {t.who === "agent" && (
                  <span className="w-6 h-6 rounded-full bg-gradient-to-br from-[#6EE7B7] to-[#047857] text-[9px] font-bold text-[#04110B] flex items-center justify-center flex-shrink-0">AI</span>
                )}
                <p className={`max-w-[82%] text-[13px] leading-snug px-3 py-2 rounded-[2px] ${
                  t.who === "agent" ? "bg-[#10B981]/12 border border-[#34D399]/20 text-[#E7FFF4]" : "bg-white/[0.07] border border-white/10 text-white/85"
                }`}>
                  {t.text}
                </p>
              </motion.div>
            ))}
          </AnimatePresence>
          <div data-testid="call-status" className="h-6 flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.14em] text-white/40">
            {speaking ? (
              <>
                <LazyLottie animationData={BARS} loop autoplay className="w-8 h-5" />
                <span className="text-[#6EE7B7]">Agent speaking</span>
              </>
            ) : step <= TURNS.length && !reduced ? (
              <><span className="w-1.5 h-1.5 rounded-full bg-white/50 animate-pulse" /> Listening</>
            ) : (
              <><span className="w-1.5 h-1.5 rounded-full bg-[#34D399]" /> Call ended{reduced ? "" : ` · ${clock}`}</>
            )}
          </div>
        </div>

        {/* Outcomes */}
        <div className="grid grid-cols-1 sm:grid-cols-3 border-t border-white/10 bg-black/20">
          {OUTCOMES.map((o, k) => {
            const Icon = o.icon;
            const on = k < outcomes;
            return (
              <div key={o.text} className={`flex items-center gap-2.5 px-4 py-3 sm:border-l first:border-l-0 border-white/10 transition-opacity duration-500 ${on ? "opacity-100" : "opacity-30"} ${k > 0 ? "hidden sm:flex" : ""}`}>
                <span className="relative w-7 h-7 flex-shrink-0 flex items-center justify-center">
                  {on && !reduced ? (
                    <LazyLottie animationData={CHECK} loop={false} autoplay className="absolute inset-0" />
                  ) : (
                    <Icon className={`w-4 h-4 ${on ? "text-[#34D399]" : "text-white/50"}`} />
                  )}
                </span>
                <span className="min-w-0">
                  <span className="block text-[12.5px] leading-tight font-medium text-white">{o.text}</span>
                  <span className="block mt-0.5 text-[10.5px] leading-tight font-mono text-white/45">{o.meta}</span>
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── Languages strip (in place of a logo wall: we show what the agent speaks) ──
const GREETINGS = [
  ["नमस्ते", "Hindi"], ["Hello", "English"], ["வணக்கம்", "Tamil"], ["নমস্কার", "Bengali"],
  ["ನಮಸ್ಕಾರ", "Kannada"], ["നമസ്കാരം", "Malayalam"], ["નમસ્તે", "Gujarati"], ["Namaste ji", "Hinglish"],
];

function LanguageStrip({ motionOn }: { motionOn: boolean }) {
  return (
    <div className="relative border-t border-white/10" aria-label="Speaks Hindi, English, Tamil, Bengali, Kannada, Malayalam, Gujarati and Hinglish" role="group">
      <div className="absolute inset-y-0 left-0 w-24 z-10 bg-gradient-to-r from-[#0B0C0A] to-transparent pointer-events-none" />
      <div className="absolute inset-y-0 right-0 w-24 z-10 bg-gradient-to-l from-[#0B0C0A] to-transparent pointer-events-none" />
      <div className="overflow-hidden py-5">
        <div className="marquee-track" style={{ animationDuration: "40s", animationPlayState: motionOn ? undefined : "paused" }}>
          {[...GREETINGS, ...GREETINGS].map(([g, l], k) => (
            <span key={k} aria-hidden className="flex items-baseline gap-2.5 pr-12 whitespace-nowrap">
              <span className="text-xl sm:text-2xl text-white/85">{g}</span>
              <span className="text-[10.5px] font-mono uppercase tracking-[0.16em] text-white/35">{l}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── Hero ─────────────────────────────────────────────────────────────────────
// The headline and buttons paint at once (no entry animation on first paint, F1); only the
// decoration and the example call move, and they hold still with reduced motion or off screen.
export default function HomeHero({ setPage }: { setPage: (p: Page) => void }) {
  const lowest = lowestPricePlan(usePublicPlans());
  const reduced = useReducedMotion();
  const [ref, inView] = useInView<HTMLElement>(0.05);
  const motionOn = !reduced && inView;
  const hearVoices = () => document.getElementById("voices")?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });

  return (
    <section ref={ref} className="px-2 sm:px-3 pt-2 sm:pt-3" data-testid="home-hero">
      <div className="relative overflow-hidden rounded-[2px] bg-[#0B0C0A] text-white">
        {/* Backdrop: emerald light, a faint grid, and a slow drifting glow */}
        <div aria-hidden className="absolute inset-0 pointer-events-none">
          <div className="absolute inset-0 bg-[radial-gradient(55%_60%_at_78%_35%,rgba(16,185,129,0.20),transparent_70%)]" />
          <div
            className="absolute inset-0 opacity-[0.35]"
            style={{
              backgroundImage: "linear-gradient(rgba(255,255,255,0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.05) 1px, transparent 1px)",
              backgroundSize: "56px 56px",
              maskImage: "radial-gradient(ellipse 80% 70% at 50% 40%, #000 20%, transparent 75%)",
              WebkitMaskImage: "radial-gradient(ellipse 80% 70% at 50% 40%, #000 20%, transparent 75%)",
            }}
          />
          <motion.div
            className="absolute -top-40 -left-40 w-[620px] h-[620px] rounded-full bg-[radial-gradient(closest-side,rgba(245,158,11,0.10),transparent)]"
            animate={motionOn ? { x: [0, 120, 0], y: [0, 60, 0] } : undefined}
            transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
          />
        </div>

        <div className="relative max-w-7xl mx-auto px-5 sm:px-8 lg:px-10 pt-12 sm:pt-16 lg:pt-20 pb-10 lg:pb-14 grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-12 items-center lg:min-h-[calc(100svh-150px)]">
          <div className="lg:col-span-6 xl:col-span-6">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.04] pl-2 pr-3 py-1 text-[11px] font-mono uppercase tracking-[0.16em] text-[#A7F3D0]">
              <span className="relative flex w-2 h-2">
                {motionOn && <span className="absolute inset-0 rounded-full bg-[#34D399] opacity-70 animate-ping" />}
                <span className="relative w-2 h-2 rounded-full bg-[#34D399]" />
              </span>
              AI calling for Indian businesses
            </span>

            <h1 className="mt-6 text-white text-[2.55rem] leading-[1.03] sm:text-6xl xl:text-[4.4rem] font-medium tracking-[-0.035em]">
              Human-Like AI Voice Agents{" "}
              <span className="bg-gradient-to-r from-[#6EE7B7] via-[#34D399] to-[#FCD34D] bg-clip-text text-transparent">for Indian Businesses</span>
            </h1>

            <p className="mt-6 max-w-xl text-base sm:text-lg leading-relaxed text-white/70">
              Your agent answers every call, books appointments, confirms COD orders and sends payment reminders, in{" "}
              <span className="text-white">Hindi, English and 5 more Indian languages</span>. Write what it should do in plain words, connect your own +91 number, and read every conversation afterwards.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setPage("dashboard")}
                className="group inline-flex items-center gap-2 rounded-[2px] bg-white text-[#0B0C0A] px-6 py-3.5 text-sm font-semibold shadow-[0_10px_40px_-10px_rgba(52,211,153,0.7)] hover:bg-[#ECFDF5] transition-colors cursor-pointer"
              >
                Build your AI agent
                <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
              </button>
              <button
                type="button"
                onClick={hearVoices}
                className="inline-flex items-center gap-2 rounded-[2px] border border-white/20 px-6 py-3.5 text-sm font-medium text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-white" />
                Hear the voices
              </button>
            </div>
            <p className="mt-4 text-xs text-white/45">Build and test your agent in the browser before you pay. Plans from {formatInr(lowest.price)}.</p>

            <dl className="mt-10 pt-6 border-t border-white/10 grid grid-cols-2 sm:grid-cols-4 gap-y-5 gap-x-4 max-w-xl">
              {[
                ["7", "Indian languages"],
                ["30", "AI voices"],
                ["+91", "Your own number"],
                [formatInr(lowest.price), "Plans from"],
              ].map(([v, l]) => (
                <div key={l}>
                  <dt className="sr-only">{l}</dt>
                  <dd className="text-2xl font-medium tracking-tight text-white">{v}</dd>
                  <dd className="mt-0.5 text-[11px] font-mono uppercase tracking-[0.12em] text-white/45">{l}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="lg:col-span-6">
            <CallConsole />
          </div>
        </div>

        <LanguageStrip motionOn={motionOn} />
      </div>
    </section>
  );
}
