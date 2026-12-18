import { useState } from "react";
import { motion } from "motion/react";
import { ArrowRight, Pause, Play } from "lucide-react";
import { useVoicePlayer } from "./voicePlayer";
import { VOICE_LANGUAGES, type VoiceSample } from "./voicePreviewData";
import { BTN_GHOST, DISPLAY, Reveal, SectionHead } from "./ui";

type Page = any;

const AVATAR = [
  "from-[#34D399] via-[#10B981] to-[#0F766E]",
  "from-[#FDBA74] via-[#F97316] to-[#C2410C]",
  "from-[#2DD4BF] via-[#0EA5E9] to-[#1E3A8A]",
  "from-[#F9A8D4] via-[#F472B6] to-[#9D174D]",
];

function VoiceCard({ v, lang, k }: { v: VoiceSample; lang: string; k: number }) {
  const { playing, progress, toggle } = useVoicePlayer();
  const on = playing === v.file;
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, delay: k * 0.06, ease: [0.16, 1, 0.3, 1] }}
      className={`group relative rounded-3xl border p-5 transition-colors ${on ? "border-[#34D399]/40 bg-[rgba(8,26,19,0.95)]" : "border-white/[0.08] bg-[rgba(12,17,15,0.94)] hover:bg-[rgba(17,22,20,0.95)]"}`}
    >
      <div className="flex items-center gap-4">
        <div className={`relative w-14 h-14 rounded-full bg-gradient-to-br ${AVATAR[k % AVATAR.length]} flex items-center justify-center flex-shrink-0`}>
          {on && <span aria-hidden className="absolute -inset-1.5 rounded-full border border-[#34D399]/60 animate-ping" />}
          <span className={`text-xl text-white/95 ${DISPLAY}`}>{v.name[0]}</span>
        </div>
        <div className="min-w-0 flex-1">
          <h3 className={`text-xl text-white font-medium ${DISPLAY}`}>{v.name}</h3>
          <p className="text-xs text-white/45">{v.gender} · {lang} · {v.seconds.toFixed(1)} s</p>
        </div>
        <button
          type="button"
          onClick={() => toggle(v)}
          aria-label={`${on ? "Pause" : "Play"} ${v.name}, ${lang} voice`}
          className={`w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 transition-colors cursor-pointer ${on ? "bg-[#34D399] text-[#04110B]" : "bg-white text-[#04110B] hover:bg-[#ECFDF5]"}`}
        >
          {on ? <Pause className="w-4 h-4" fill="currentColor" /> : <Play className="w-4 h-4 ml-0.5" fill="currentColor" />}
        </button>
      </div>
      {/* The waveform of the actual file; it fills in as the preview plays. */}
      <div className="mt-5 h-12 flex items-center gap-[3px]" aria-hidden>
        {v.peaks.map((p, i) => {
          const lit = on && i / v.peaks.length <= progress;
          return <span key={i} className={`flex-1 rounded-full transition-colors duration-150 ${lit ? "bg-[#34D399]" : "bg-white/15 group-hover:bg-white/25"}`} style={{ height: `${Math.max(8, p)}%` }} />;
        })}
      </div>
    </motion.div>
  );
}

export default function VoiceGallery({ setPage }: { setPage: (p: Page) => void }) {
  const [tab, setTab] = useState(0);
  const lang = VOICE_LANGUAGES[tab];
  return (
    <section id="voices" className="relative py-16 lg:py-24 px-5 sm:px-6 lg:px-8 max-w-7xl mx-auto scroll-mt-20">
      <SectionHead
        eyebrow="Voice library"
        title={<>Real voices, in the language <span className={`${DISPLAY} text-white/40`}>your callers speak.</span></>}
        intro="Press play. These are the same previews you choose from when you build an agent, nothing re-recorded for this page."
      />
      <Reveal>
        <div role="tablist" aria-label="Language" className="flex flex-wrap gap-2 mb-8">
          {VOICE_LANGUAGES.map((l, k) => (
            <button
              key={l.lang}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className="relative rounded-full px-4 py-2 text-sm cursor-pointer"
            >
              {tab === k && <motion.span layoutId="voice-tab" className="absolute inset-0 rounded-full bg-white" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
              <span className={`relative ${tab === k ? "text-[#04110B] font-medium" : "text-white/60 hover:text-white"}`}>{l.lang} <span className={`ml-1 ${tab === k ? "text-[#04110B]/60" : "text-white/35"}`}>{l.native}</span></span>
            </button>
          ))}
        </div>
      </Reveal>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="tabpanel" aria-label={`${lang.lang} voices`}>
        {lang.voices.map((v, k) => <VoiceCard key={v.file} v={v} lang={lang.lang} k={k} />)}
      </div>
      <Reveal className="mt-8 flex flex-col sm:flex-row sm:items-center gap-4 justify-between">
        <p className="text-sm text-white/50">30 voices in the app, male and female.</p>
        <button type="button" onClick={() => setPage("voices")} className={BTN_GHOST}>
          Explore all voices <ArrowRight className="w-4 h-4" />
        </button>
      </Reveal>
    </section>
  );
}
