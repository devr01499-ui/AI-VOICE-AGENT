import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowRight, Pause, Play } from "lucide-react";
import { VOICE_LANGUAGES, type VoiceSample } from "./voicePreviewData";
import VoiceSimulator from "../animation/VoiceSimulator";
import { Eyebrow, Reveal } from "./ui";

type Page = any;

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function VoiceCard({ v, lang, playing, progress, onToggle }: {
  v: VoiceSample; lang: string; playing: boolean; progress: number; onToggle: () => void;
}) {
  const played = Math.round(progress * v.peaks.length);
  return (
    <div className={`group rounded-[2px] border p-4 transition-colors ${playing ? "bg-[#0B0C0A] border-[#0B0C0A] text-white" : "bg-[#F2F0EA] border-[#D6D3CA] hover:border-[#9C998F]"}`}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onToggle}
          aria-label={`${playing ? "Pause" : "Play"} ${v.name}, ${lang} voice`}
          className={`w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 transition-transform active:scale-95 cursor-pointer ${playing ? "bg-[#34D399] text-[#04110B]" : "bg-[#121212] text-white group-hover:scale-105"}`}
        >
          {playing ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-medium leading-tight">{v.name}</p>
          <p className={`text-[11px] font-mono uppercase tracking-[0.12em] ${playing ? "text-white/50" : "text-[#6B675E]"}`}>{v.gender} · {lang}</p>
        </div>
        <span className={`text-xs font-mono tabular-nums ${playing ? "text-[#6EE7B7]" : "text-[#6B675E]"}`}>{mmss(playing ? progress * v.seconds : v.seconds)}</span>
      </div>
      {/* The file's own waveform; the played part fills in as it plays */}
      <div className="mt-4 flex items-center gap-[2px] h-10" aria-hidden>
        {v.peaks.map((p, k) => (
          <span
            key={k}
            className={`flex-1 rounded-full transition-colors duration-150 ${
              k < played ? (playing ? "bg-[#34D399]" : "bg-[#121212]") : playing ? "bg-white/20" : "bg-[#C9C5BA]"
            }`}
            style={{ height: `${Math.max(8, p)}%` }}
          />
        ))}
      </div>
    </div>
  );
}

function VoicePlayer({ setPage }: { setPage: (p: Page) => void }) {
  const [langIdx, setLangIdx] = useState(0);
  const [playing, setPlaying] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const audio = useRef<HTMLAudioElement | null>(null);
  const raf = useRef<number | null>(null);

  const stop = () => {
    audio.current?.pause();
    if (raf.current) cancelAnimationFrame(raf.current);
    setPlaying(null);
    setProgress(0);
  };
  useEffect(() => () => { audio.current?.pause(); if (raf.current) cancelAnimationFrame(raf.current); }, []);

  const toggle = (v: VoiceSample) => {
    if (playing === v.file) { stop(); return; }
    stop();
    const a = audio.current ?? new Audio();
    audio.current = a;
    a.src = v.file;
    a.currentTime = 0;
    a.onended = () => stop();
    a.onerror = () => stop();
    setPlaying(v.file);
    a.play().catch(() => stop());
    const tick = () => {
      if (a.duration > 0) setProgress(Math.min(1, a.currentTime / a.duration));
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };

  const lang = VOICE_LANGUAGES[langIdx];
  return (
    <div>
      <div role="tablist" aria-label="Language" className="flex flex-wrap gap-2">
        {VOICE_LANGUAGES.map((l, k) => (
          <button
            key={l.lang}
            type="button"
            role="tab"
            aria-selected={k === langIdx}
            onClick={() => { stop(); setLangIdx(k); }}
            className={`rounded-full border px-4 py-2 text-sm transition-colors cursor-pointer ${
              k === langIdx ? "bg-[#121212] border-[#121212] text-white" : "border-[#CBC8BE] text-[#262523] hover:border-[#121212]"
            }`}
          >
            <span className="font-medium">{l.native}</span>
            {l.native !== l.lang && <span className={`ml-2 text-[11px] font-mono uppercase tracking-wider ${k === langIdx ? "text-white/55" : "text-[#6B675E]"}`}>{l.lang}</span>}
          </button>
        ))}
      </div>
      <AnimatePresence mode="wait">
        <motion.div
          key={lang.lang}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.25 }}
          className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
        >
          {lang.voices.map((v) => (
            <VoiceCard key={v.file} v={v} lang={lang.lang} playing={playing === v.file} progress={playing === v.file ? progress : 0} onToggle={() => toggle(v)} />
          ))}
        </motion.div>
      </AnimatePresence>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 text-sm text-[#4A473F]">
        <p>Voice previews from the agent editor. Tamil is supported on calls; its preview is not recorded yet.</p>
        <button type="button" onClick={() => setPage("voices")} className="inline-flex items-center gap-1.5 font-medium text-[#121212] underline underline-offset-4 decoration-[#9C998F] hover:decoration-[#121212] cursor-pointer">
          Hear all 30 voices <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

export default function VoiceSamples({ setPage }: { setPage: (p: Page) => void }) {
  const [tab, setTab] = useState<"voices" | "calls">("voices");
  const reduced = useReducedMotion();
  return (
    <section id="voices" className="scroll-mt-24 py-14 lg:py-20 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <Reveal className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-end mb-10">
        <div className="lg:col-span-7">
          <Eyebrow>Hear it for yourself</Eyebrow>
          <h2 className="mt-4 text-4xl sm:text-5xl font-medium tracking-[-0.03em] leading-[1.05] text-[#121212]">
            Real voices, in the language your customers speak.
          </h2>
        </div>
        <div className="lg:col-span-5">
          <p className="text-base sm:text-lg text-[#4A473F] leading-relaxed">
            Press play on the voices your agent can use, or play through sample conversations to see how it books, confirms and copes when a caller cuts in.
          </p>
        </div>
      </Reveal>

      <Reveal delay={reduced ? 0 : 0.05} className="rounded-[2px] border border-[#CBC8BE] bg-[#EBE9E2] p-4 sm:p-6 lg:p-8">
        <div role="tablist" aria-label="What to play" className="inline-flex p-1 rounded-full border border-[#CBC8BE] bg-[#E5E3DC] mb-6">
          {([["voices", "Voice previews"], ["calls", "Sample conversations"]] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className="relative rounded-full px-4 sm:px-5 py-2 text-sm font-medium cursor-pointer"
            >
              {tab === k && <motion.span layoutId="voice-tab" className="absolute inset-0 rounded-full bg-[#121212]" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
              <span className={`relative ${tab === k ? "text-white" : "text-[#4A473F]"}`}>{label}</span>
            </button>
          ))}
        </div>
        {tab === "voices" ? <VoicePlayer setPage={setPage} /> : <VoiceSimulator onExploreClick={() => setPage("solutions")} />}
      </Reveal>
    </section>
  );
}
