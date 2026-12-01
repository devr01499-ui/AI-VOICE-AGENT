import { ArrowRight, Play } from "lucide-react";
import LiveCallShowcase from "./LiveCallShowcase";
import { formatInr, usePublicPlans, lowestPricePlan } from "../../lib/plans";

type Page = any;
interface HeroProps {
  setPage: (p: Page) => void;
}

// ── Main Hero Section ─────────────────────────────────────────────────────────
// The animated example call fills the top of the page; the headline, explanation, buttons and
// key facts sit right below it. No entry animation on the text, so the headline paints at once.
export default function Hero({ setPage }: HeroProps) {
  const lowestPlan = lowestPricePlan(usePublicPlans());
  return (
    <section className="relative overflow-hidden pt-4 pb-12 sm:pt-6 lg:pt-6 lg:pb-14 bg-[#E5E3DC]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
        {/* ── The example call ─────────────────────────────────────────────── */}
        <LiveCallShowcase />
        <p className="mt-2 text-right text-[10px] sm:text-[11px] font-mono text-[#5E5D57]">
          Example call. Names, numbers and businesses are made up.
        </p>

        {/* ── Headline + explanation ───────────────────────────────────────── */}
        <div className="mt-8 lg:mt-12 grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-12 lg:items-end text-left">
          <div className="lg:col-span-7 space-y-5">
            <div className="flex items-center gap-2 text-xs font-mono text-[#262523]">
              <span className="text-[#121212] font-bold">|</span>
              <span className="uppercase tracking-wider">Claritiy Voice · AI Calling for Indian Businesses</span>
            </div>
            <h1 className="text-[#121212] text-4xl sm:text-5xl lg:text-6xl font-normal lg:font-medium tracking-tight leading-[1.08] font-sans">
              Human-Like AI Voice Agents for Indian Businesses
            </h1>
          </div>

          <div className="lg:col-span-5 space-y-6">
            <p className="text-[#262523] text-base sm:text-lg leading-relaxed font-normal">
              Your AI agent picks up every call, books appointments, confirms COD orders and sends payment reminders, in <span className="text-[#121212] font-semibold">Hindi, English and 5 more Indian languages</span>. Write what it should do in plain words, connect your own +91 number, and read every conversation afterwards.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={() => setPage("dashboard")}
                className="btn-primary uppercase font-mono text-xs tracking-wider px-6 py-3"
              >
                Build Your AI Agent
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                onClick={() => setPage("how-it-works")}
                className="btn-secondary uppercase font-mono text-xs tracking-wider px-6 py-3 flex items-center gap-2"
              >
                <Play className="w-3.5 h-3.5 fill-[#121212] text-[#121212]" />
                See How a Call Works
              </button>
            </div>
          </div>
        </div>

        {/* ── Key facts ────────────────────────────────────────────────────── */}
        <div className="mt-10 pt-6 border-t border-[#CBC8BE] grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: "Replies", value: "Real-time" },
            { label: "Indian Languages", value: "7 + Auto" },
            { label: "AI Voices", value: "30" },
            { label: "Plans from", value: formatInr(lowestPlan.price) },
          ].map((stat) => (
            <div key={stat.label} className="bg-[#EBE9E2] border border-[#CBC8BE] p-3 sm:p-4 rounded-[2px] space-y-0.5">
              <p className="text-base sm:text-lg font-bold text-[#121212] font-mono">{stat.value}</p>
              <p className="text-[11px] text-[#262523] font-mono">{stat.label}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
