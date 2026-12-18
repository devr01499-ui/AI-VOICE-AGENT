import { useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, BookOpen, CalendarCheck, Languages, Pause, Play } from "lucide-react";
import VoiceSphere from "./VoiceSphere";
import { useVoicePlayer } from "./voicePlayer";
import { VOICE_LANGUAGES } from "./voicePreviewData";
import { ACCENT_TEXT, BTN_GHOST, BTN_PRIMARY, DISPLAY } from "./ui";
import { formatInr, lowestPricePlan, usePublicPlans } from "../../lib/plans";

type Page = any;

// Four voices to try straight from the hero, one per script, so the first click already shows range.
const pick = (lang: string, name: string) => {
  const l = VOICE_LANGUAGES.find((x) => x.lang === lang)!;
  return { lang: l.lang, native: l.native, voice: l.voices.find((v) => v.name === name)! };
};
const FEATURED = [pick("Hindi", "Priya"), pick("English", "Deepa"), pick("Bengali", "Tanu"), pick("Kannada", "Lakshmi")];

/** Slow-moving colour fields behind the page top. Pure CSS gradients; frozen with reduced motion. */
export function Aurora({ className = "" }: { className?: string }) {
  const reduced = useReducedMotion();
  const blob = (cls: string, x: number[], y: number[], d: number) => (
    <motion.div
      aria-hidden
      className={`absolute rounded-full blur-[110px] ${cls}`}
      animate={reduced ? undefined : { x, y }}
      transition={{ duration: d, repeat: Infinity, repeatType: "mirror", ease: "easeInOut" }}
    />
  );
  return (
    <div aria-hidden className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}>
      {blob("w-[620px] h-[620px] -top-60 -left-40 bg-[#059669]/35", [0, 120, -40], [0, 60, 120], 18)}
      {blob("w-[520px] h-[520px] top-10 right-[-180px] bg-[#0D9488]/30", [0, -100, 40], [0, 80, -40], 22)}
      {blob("w-[380px] h-[380px] top-[38%] right-[8%] bg-[#EA580C]/[0.18]", [0, -60, 30], [0, 50, -30], 20)}
      {blob("w-[460px] h-[460px] bottom-[-220px] left-[30%] bg-[#F97316]/[0.22]", [0, 80, -80], [0, -60, 0], 26)}
    </div>
  );
}

function VoiceDock() {
  const { playing, progress, toggle } = useVoicePlayer();
  const [sel, setSel] = useState(0);
  const cur = FEATURED[sel];
  const isPlaying = playing === cur.voice.file;
  const choose = (k: number) => {
    setSel(k);
    // Switching voice while one plays starts the new one, so the sphere keeps moving.
    if (playing) toggle(FEATURED[k].voice);
  };
  return (
    <div className="relative w-full max-w-[460px] mx-auto rounded-[28px] border border-white/10 bg-[#07100C]/70 backdrop-blur-xl p-2.5 shadow-[0_30px_80px_-30px_rgba(16,185,129,0.45),inset_0_1px_0_rgba(255,255,255,0.08)]">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => toggle(cur.voice)}
          aria-label={`${isPlaying ? "Pause" : "Play"} ${cur.voice.name}, ${cur.lang} voice`}
          data-testid="hero-play"
          className="relative w-12 h-12 rounded-full bg-white text-[#04110B] flex items-center justify-center flex-shrink-0 cursor-pointer hover:scale-105 transition-transform"
        >
          {isPlaying && (
            <svg className="absolute -inset-1 w-14 h-14 -rotate-90" viewBox="0 0 56 56" aria-hidden>
              <circle cx="28" cy="28" r="26" fill="none" stroke="#FB923C" strokeWidth="2.5" strokeDasharray={`${2 * Math.PI * 26}`} strokeDashoffset={`${2 * Math.PI * 26 * (1 - progress)}`} strokeLinecap="round" />
            </svg>
          )}
          {isPlaying ? <Pause className="w-5 h-5" fill="currentColor" /> : <Play className="w-5 h-5 ml-0.5" fill="currentColor" />}
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-white truncate">
            {isPlaying ? `${cur.voice.name} is speaking ${cur.lang}` : `Hear ${cur.voice.name} speak ${cur.lang}`}
          </p>
          <p className="text-xs text-white/50 truncate">A real preview from the voice library · {cur.voice.seconds.toFixed(0)} s</p>
        </div>
      </div>
      <div role="radiogroup" aria-label="Choose a voice" className="mt-2.5 grid grid-cols-4 gap-1.5">
        {FEATURED.map((f, k) => (
          <button
            key={f.voice.file}
            type="button"
            role="radio"
            aria-checked={sel === k}
            onClick={() => choose(k)}
            className={`rounded-2xl px-2 py-2 text-center transition-colors cursor-pointer ${sel === k ? "bg-white/[0.12] text-white" : "text-white/55 hover:bg-white/[0.05] hover:text-white/80"}`}
          >
            <span className="block text-[13px] leading-tight">{f.native}</span>
            <span className="block text-[11px] text-white/45 mt-0.5">{f.voice.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function FloatTag({ icon: Icon, children, className, delay }: { icon: typeof Languages; children: string; className: string; delay: number }) {
  const reduced = useReducedMotion();
  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, y: 12 }}
      animate={reduced ? undefined : { opacity: 1, y: [0, -8, 0] }}
      transition={{ opacity: { delay, duration: 0.6 }, y: { delay, duration: 6, repeat: Infinity, ease: "easeInOut" } }}
      className={`absolute hidden sm:flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] backdrop-blur-md px-3.5 py-2 text-xs text-white/80 shadow-[0_10px_30px_-10px_rgba(0,0,0,0.6)] ${className}`}
    >
      <Icon className="w-3.5 h-3.5 text-[#FDBA74]" />
      {children}
    </motion.div>
  );
}

export default function AuroraHero({ setPage }: { setPage: (p: Page) => void }) {
  const { level } = useVoicePlayer();
  const reduced = useReducedMotion();
  const lowest = lowestPricePlan(usePublicPlans());
  const rise = (d: number) => (reduced ? {} : {
    initial: { opacity: 0, y: 24, filter: "blur(10px)" },
    animate: { opacity: 1, y: 0, filter: "blur(0px)" },
    transition: { duration: 0.9, delay: d, ease: [0.16, 1, 0.3, 1] as const },
  });
  return (
    <section data-testid="home-hero" className="relative isolate pt-24 sm:pt-28 lg:pt-32 pb-14 lg:pb-24 lg:min-h-[100svh] flex items-center">
      <Aurora />
      <div className="relative w-full max-w-7xl mx-auto px-5 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-6 items-center">
        <div className="lg:col-span-7 text-center lg:text-left">
          <motion.p {...rise(0)} className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] pl-1.5 pr-3.5 py-1.5 text-xs text-white/70">
            <span className="rounded-full bg-[#F97316]/15 text-[#FDBA74] px-2 py-0.5 font-medium">Hinglish</span>
            Talks the way your callers talk
          </motion.p>
          <motion.h1 {...rise(0.08)} className={`mt-6 text-white text-[2.7rem] leading-[1] sm:text-7xl lg:text-[4.9rem] font-medium tracking-[-0.02em] ${DISPLAY}`}>
            Human-Like AI Voice Agents{" "}
            <span className={`${DISPLAY} ${ACCENT_TEXT}`}>for Indian Businesses</span>
          </motion.h1>
          <motion.p {...rise(0.16)} className="mt-6 text-base sm:text-lg leading-relaxed text-white/65 max-w-xl mx-auto lg:mx-0">
            An agent that answers your phone and calls your customers in seven Indian languages. It answers from your documents, books on your calendar and writes up every call, on your own +91 number.
          </motion.p>
          <motion.div {...rise(0.24)} className="mt-8 flex flex-col sm:flex-row gap-3 justify-center lg:justify-start">
            <button type="button" onClick={() => setPage("dashboard")} className={BTN_PRIMARY}>
              Build your AI agent <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
            </button>
            <button type="button" onClick={() => document.getElementById("voices")?.scrollIntoView({ behavior: reduced ? "auto" : "smooth" })} className={BTN_GHOST}>
              Hear the voices
            </button>
          </motion.div>
          <motion.dl {...rise(0.32)} className="mt-10 grid grid-cols-3 gap-4 max-w-lg mx-auto lg:mx-0 text-left">
            {[
              ["7", "Indian languages, plus Hinglish"],
              ["30", "natural voices"],
              [formatInr(lowest.price), `for ${lowest.minutes.toLocaleString("en-IN")} minutes`],
            ].map(([v, l]) => (
              <div key={l} className="border-l border-white/10 pl-4">
                <dt className="sr-only">{l}</dt>
                <dd className={`text-xl sm:text-2xl text-white ${DISPLAY}`}>{v}</dd>
                <dd className="text-xs text-white/50 mt-0.5">{l}</dd>
              </div>
            ))}
          </motion.dl>
        </div>

        <motion.div
          initial={reduced ? false : { opacity: 0, scale: 0.92 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 1.2, delay: 0.1, ease: [0.16, 1, 0.3, 1] }}
          className="lg:col-span-5 relative"
        >
          <div className="relative mx-auto w-full max-w-[520px] aspect-square -my-8 sm:my-0">
            <VoiceSphere level={level} points={2200} />
            <FloatTag icon={Languages} className="top-[10%] left-[2%]" delay={0.9}>Switches language mid-call</FloatTag>
            <FloatTag icon={BookOpen} className="top-[46%] -right-4" delay={1.1}>Answers from your documents</FloatTag>
            <FloatTag icon={CalendarCheck} className="bottom-[16%] -left-6" delay={1.3}>Books on Google Calendar</FloatTag>
          </div>
          <div className="relative -mt-6 sm:-mt-10">
            <VoiceDock />
          </div>
        </motion.div>
      </div>
    </section>
  );
}

