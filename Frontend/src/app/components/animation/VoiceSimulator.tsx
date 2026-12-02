import { useState, useEffect, useRef } from "react";
import { Play, Pause, Zap, ArrowRight, Check } from "lucide-react";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import VoiceOrb from "../hero/VoiceOrb";
import { effectiveRate, usePublicPlans, bestRatePlan } from "../../lib/plans";

interface VoiceSimulatorProps {
  className?: string;
  onExploreClick?: () => void;
}

// Sample conversations played on a loop (home page, "Experience Real-Time Voice AI").
// Owner 2026-12-02 ("first impression is last impression"): the orb is drawn with CSS (the old
// lottie file never rendered and left an empty space), pause and speed now control the
// conversation itself, every turn of every sample is shown, and no copy claims the agent is
// human or quotes unmeasured figures.
const SCENARIOS = [
  {
    id: "cod",
    title: "COD Confirmation",
    tag: "E-COMMERCE",
    dialogue: [
      { speaker: "agent", text: "Namaste Rohan ji! Claritiy se calling. Aapka linen shirt COD order ₹2,499 confirm karna tha?" },
      { speaker: "caller", text: "Haan confirm hai! But please Thursday ko deliver karna." },
      { speaker: "agent", text: "Done! Thursday delivery note kar li hai. Dhanyavaad!" },
    ],
    language: "Hinglish",
  },
  {
    id: "clinic",
    title: "Clinic Receptionist",
    tag: "HEALTHCARE",
    dialogue: [
      { speaker: "caller", text: "Hi, do you have an opening for a root canal checkup tomorrow at 4 PM?" },
      { speaker: "agent", text: "Yes! Dr. Sharma has a 4:15 PM slot available. Shall I reserve that for you?" },
      { speaker: "caller", text: "Perfect, please book it under Ananya." },
    ],
    language: "English",
  },
  {
    id: "bfsi",
    title: "EMI Pre-Due Reminder",
    tag: "BFSI & FINTECH",
    dialogue: [
      { speaker: "agent", text: "Namaste, Claritiy Finance se automated reminder hai. Kya main Priya ji se baat kar rahi hoon?" },
      { speaker: "caller", text: "Haan, main Priya bol rahi hoon." },
      { speaker: "agent", text: "Dhanyavaad. Aapka ₹4,200 ka EMI 12 tareekh ko due hai." },
      { speaker: "caller", text: "Main kal pay kar dungi." },
      { speaker: "agent", text: "Theek hai, kal ka note kar liya. Thank you!" },
    ],
    language: "Hindi",
  },
] as const;

const TURN_MS = 4000;

export default function VoiceSimulator({ className = "", onExploreClick }: VoiceSimulatorProps) {
  const livePlans = usePublicPlans();
  const reduced = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  const [isPlaying, setIsPlaying] = useState(true);
  const [activeScenario, setActiveScenario] = useState(0);
  const [speed, setSpeed] = useState<1 | 1.5>(1);
  const [turn, setTurn] = useState(0);

  const current = SCENARIOS[activeScenario];
  const turns = current.dialogue.length;
  const line = current.dialogue[Math.min(turn, turns - 1)];
  const running = isPlaying && inView;

  // Only run while on screen.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") { setInView(true); return; }
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Next turn of the conversation; paused by the pause button, faster at 1.5x.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setTurn((p) => (p + 1) % turns), TURN_MS / speed);
    return () => clearInterval(t);
  }, [running, speed, turns, activeScenario]);

  const pick = (idx: number) => { setActiveScenario(idx); setTurn(0); };

  return (
    <div ref={rootRef} className={`relative rounded-[2px] bg-[#EBE9E2] text-[#121212] p-5 md:p-8 border border-[#CBC8BE] overflow-hidden font-sans ${className}`}>

      {/* ── Header ───────────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-5 border-b border-[#CBC8BE]">
        <div className="flex items-center gap-3">
          <span className="relative flex h-2.5 w-2.5">
            {running && !reduced && <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#059669] opacity-60" />}
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#059669]" />
          </span>
          <div>
            <h3 className="text-sm sm:text-base font-medium tracking-tight text-[#121212] font-mono uppercase">
              Voice AI Simulator
            </h3>
            <p className="text-xs text-[#5E5A52] font-sans mt-0.5">
              Sample conversations, played on a loop
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-end sm:self-auto">
          <button
            type="button"
            onClick={() => setSpeed(speed === 1 ? 1.5 : 1)}
            className="px-2.5 py-1.5 rounded-[2px] bg-[#DFDCD4] hover:bg-[#D5D1C7] text-[11px] font-mono font-medium text-[#121212] border border-[#CBC8BE] transition-colors cursor-pointer"
            aria-label={`Playback speed ${speed}x`}
          >
            {speed}x SPEED
          </button>
          <button
            type="button"
            onClick={() => setIsPlaying(!isPlaying)}
            className="p-2 rounded-[2px] bg-[#DFDCD4] hover:bg-[#D5D1C7] text-[#121212] border border-[#CBC8BE] transition-all flex items-center justify-center cursor-pointer"
            aria-label={isPlaying ? "Pause conversation" : "Play conversation"}
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-[#121212]" />}
          </button>
        </div>
      </div>

      {/* ── Scenario chips ───────────────────────────────────────────────── */}
      <div className="flex items-center gap-2 pt-5 pb-2 overflow-x-auto no-scrollbar">
        {SCENARIOS.map((sc, idx) => (
          <button
            key={sc.id}
            type="button"
            onClick={() => pick(idx)}
            aria-pressed={activeScenario === idx}
            className={`px-3.5 py-2 rounded-[2px] text-xs font-mono uppercase tracking-wider transition-all whitespace-nowrap border cursor-pointer ${
              activeScenario === idx
                ? "bg-[#121212] text-white border-[#121212]"
                : "bg-[#DFDCD4] text-[#121212] border-[#CBC8BE] hover:bg-[#D5D1C7]"
            }`}
          >
            {sc.title}
          </button>
        ))}
      </div>

      {/* ── Orb and conversation ─────────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-center py-5">
        <div className="lg:col-span-5 flex flex-col items-center justify-center">
          <div className="relative w-44 h-44 sm:w-56 sm:h-56" data-testid="simulator-orb">
            <VoiceOrb animate={running && !reduced} />
          </div>
          <div className="mt-3 inline-flex items-center gap-2 bg-[#DFDCD4] border border-[#CBC8BE] px-3 py-1 rounded-[2px] text-[11px] font-mono uppercase tracking-wider text-[#121212]">
            <Zap className="w-3 h-3" />
            {line.speaker === "agent" ? "AI agent speaking" : "Caller speaking"}
          </div>
        </div>

        <div className="lg:col-span-7 space-y-4">
          <div className="bg-[#DFDCD4] rounded-[2px] p-5 border border-[#CBC8BE] min-h-[168px] flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between text-xs text-[#5E5A52] font-mono pb-2 border-b border-[#CBC8BE]">
              <span className="text-[#121212] font-bold">{current.tag}</span>
              <span>Turn {turn + 1} of {turns}</span>
            </div>

            <AnimatePresence mode="wait">
              <motion.div
                key={`${activeScenario}-${turn}`}
                initial={reduced ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.2 }}
                className="flex items-start gap-2.5 py-1"
              >
                <span className={`w-9 h-6 rounded-[2px] flex items-center justify-center font-bold text-[10px] font-mono flex-shrink-0 border ${
                  line.speaker === "agent" ? "bg-[#121212] border-[#121212] text-white" : "bg-[#EBE9E2] border-[#CBC8BE] text-[#121212]"
                }`}>
                  {line.speaker === "agent" ? "AI" : "User"}
                </span>
                <p className="text-sm sm:text-base text-[#121212] leading-relaxed font-medium">
                  "{line.text}"
                </p>
              </motion.div>
            </AnimatePresence>

            <div className="flex items-center justify-between pt-2 border-t border-[#CBC8BE] text-[10px] font-mono text-[#5E5A52]">
              <div className="flex items-center gap-1.5">
                {current.dialogue.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setTurn(i)}
                    aria-label={`Show turn ${i + 1}`}
                    className={`h-1.5 rounded-[1px] transition-all cursor-pointer ${turn === i ? "w-6 bg-[#121212]" : "w-2 bg-[#CBC8BE] hover:bg-[#9C998F]"}`}
                  />
                ))}
              </div>
              <span className="hidden sm:inline">Click a bar to jump to that turn</span>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {[
              { k: "Interruptions", v: "Barge-in" },
              { k: "Language", v: current.language },
              { k: "Calls from", v: `₹${effectiveRate(bestRatePlan(livePlans))}/min` },
            ].map((m) => (
              <div key={m.k} className="bg-[#DFDCD4] p-3 rounded-[2px] border border-[#CBC8BE] min-w-0">
                <span className="text-[10px] font-mono text-[#5E5A52] block uppercase tracking-wider truncate">{m.k}</span>
                <span className="text-sm font-mono font-bold text-[#121212] truncate block">{m.v}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── Footer ───────────────────────────────────────────────────────── */}
      <div className="pt-4 border-t border-[#CBC8BE] flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-[#262523]">
        <div className="flex items-center gap-2">
          <Check className="w-4 h-4 text-[#059669]" />
          <span>Natural, polite voice that says it is an AI when asked</span>
        </div>
        {onExploreClick && (
          <button
            type="button"
            onClick={onExploreClick}
            className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[#121212] underline hover:no-underline cursor-pointer"
          >
            <span>Explore industry templates</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
