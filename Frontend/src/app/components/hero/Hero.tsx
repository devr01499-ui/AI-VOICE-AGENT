import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  ArrowRight, Zap, Globe, Phone, Play,
  Activity, Database, Lock,
  Radio} from "lucide-react";
import { formatInr, usePublicPlans, lowestPricePlan } from "../../lib/plans";

type Page = any;
interface HeroProps {
  setPage: (p: Page) => void;
}

// ── Real-Time Animated Equalizer Waveform ─────────────────────────────────────
function RealtimeAudioWaveform({ active, color = "#121212", barsCount = 28, heightClass = "h-8", barClass = "w-[3px]" }: {
  active: boolean; color?: string; barsCount?: number; heightClass?: string; barClass?: string;
}) {
  const [heights, setHeights] = useState<number[]>(Array.from({ length: barsCount }, () => 0.2));
  const animFrame = useRef<number | null>(null);

  useEffect(() => {
    let t = 0;
    const animate = () => {
      t += 0.08;
      setHeights(Array.from({ length: barsCount }, (_, i) => {
        if (!active) return 0.15;
        const wave1 = Math.sin(t + i * 0.3) * 0.4 + 0.5;
        const wave2 = Math.cos(t * 1.7 + i * 0.5) * 0.3;
        const wave3 = Math.sin(t * 2.5 + i * 0.8) * 0.15;
        return Math.max(0.1, Math.min(1, wave1 + wave2 + wave3));
      }));
      animFrame.current = requestAnimationFrame(animate);
    };
    animFrame.current = requestAnimationFrame(animate);
    return () => {
      if (animFrame.current) cancelAnimationFrame(animFrame.current);
    };
  }, [active, barsCount]);

  return (
    <div className={`flex items-center justify-center gap-[3px] ${heightClass}`}>
      {heights.map((h, idx) => (
        <div
          key={idx}
          className={`${barClass} rounded-full transition-all duration-75`}
          style={{
            height: `${h * 100}%`,
            backgroundColor: color,
            opacity: 0.4 + h * 0.6,
          }}
        />
      ))}
    </div>
  );
}

// ── Voice orb ────────────────────────────────────────────────────────────────
// The hub orb used a hand-written lottie file that never rendered (its layers and keyframes are
// incomplete, so the player drew nothing and the hub showed an empty space). Same intended design
// (emerald core, gold orbit, emerald ripples) drawn with CSS and motion; no 300 KB player needed.
function VoiceOrb() {
  return (
    <div className="relative w-full h-full" aria-hidden>
      {[0, 1.5].map((delay) => (
        <motion.span
          key={delay}
          className="absolute inset-0 rounded-full border-2 border-[#059669]/50"
          animate={{ scale: [0.7, 1.12], opacity: [0.7, 0] }}
          transition={{ duration: 3, repeat: Infinity, ease: "easeOut", delay }}
        />
      ))}
      <motion.span
        className="absolute inset-[10%] rounded-full border-2 border-dashed border-[#F59E0B]/70"
        animate={{ rotate: 360 }}
        transition={{ duration: 12, repeat: Infinity, ease: "linear" }}
      />
      <motion.span
        className="absolute inset-[20%] rounded-full border-[3px] border-[#059669]/75"
        animate={{ scale: [1, 1.06, 1] }}
        transition={{ duration: 1.5, repeat: Infinity, ease: "easeInOut" }}
      />
      <motion.span
        className="absolute inset-[29%] rounded-full border-2 border-[#A7F3D0]"
        style={{ background: "radial-gradient(circle at 35% 30%, #6EE7B7 0%, #10B981 45%, #047857 100%)" }}
        animate={{ scale: [0.92, 1.08, 0.92] }}
        transition={{ duration: 1.5, repeat: Infinity, ease: "easeInOut" }}
      />
    </div>
  );
}

// ── High-Definition Geometrical & Flow Architecture Animation Component ────────
// Fills the whole first screen under the navbar, edge to edge (owner 2026-12-01: "use the complete
// frame, no space left, right, top or bottom, make it look big"). Same design and content as before.
function HdGeometricalArchitectureDiagram() {
  const [selectedNode, setSelectedNode] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<"flow" | "features">("flow");

  // What the platform does, as it works today (no unmeasured numbers: docs/COMPLIANCE_NOTES.md).
  const nodes = [
    {
      id: 0,
      title: "Real-Time Speech Engine",
      badge: "Real-Time Replies",
      category: "CORE ENGINE",
      desc: "Call audio streams straight to a single speech-to-speech model, without separate speech-to-text and text-to-speech hops, so replies come quickly and sound natural.",
      icon: Zap,
      stats: { primary: "Real-time", label: "Replies", detail: "Single speech-to-speech model" }
    },
    {
      id: 1,
      title: "7 Indian Languages + Auto-Detect",
      badge: "Hinglish Included",
      category: "MULTILINGUAL",
      desc: "Speaks English, Hindi, Bengali, Kannada, Malayalam, Gujarati and Tamil, and can switch to the caller's language on its own, Hinglish included.",
      icon: Globe,
      stats: { primary: "7", label: "Indian Languages", detail: "Plus automatic detection" }
    },
    {
      id: 2,
      title: "Natural Interruptions",
      badge: "Barge-In Support",
      category: "REAL-TIME AUDIO",
      desc: "Callers can cut in mid-sentence, the way people do. The agent stops talking, listens, and answers the new question.",
      icon: Activity,
      stats: { primary: "Live", label: "Interruptions", detail: "Agent stops and listens" }
    },
    {
      id: 3,
      title: "Your +91 Business Number",
      badge: "Included With Every Plan",
      category: "TELEPHONY",
      desc: "Every plan includes one local +91 number after KYC. Answer inbound calls and place outbound calls and campaigns from it.",
      icon: Phone,
      stats: { primary: "+91", label: "Local Number", detail: "After KYC" }
    },
    {
      id: 4,
      title: "Answers From Your Documents",
      badge: "Knowledge Base",
      category: "KNOWLEDGE RETRIEVAL",
      desc: "Upload price lists, policies and FAQs (PDF, TXT, CSV, Markdown or a web page). The agent answers from them instead of guessing, and you can test every answer first.",
      icon: Database,
      stats: { primary: "Docs", label: "Grounded Answers", detail: "Retrieval Inspector" }
    },
    {
      id: 5,
      title: "Privacy Controls",
      badge: "Built-In Guardrails",
      category: "COMPLIANCE",
      desc: "TLS-encrypted call streams, recording off by default (with a spoken notice when you switch it on), optional PII redaction in transcripts, and a data retention period you choose.",
      icon: Lock,
      stats: { primary: "TLS", label: "Encrypted Streams", detail: "Recording opt-in" }
    }
  ];

  // Auto rotate selected node every 4 seconds when playing
  useEffect(() => {
    if (!isPlaying) return;
    const interval = setInterval(() => {
      setSelectedNode((prev) => (prev + 1) % nodes.length);
    }, 4000);
    return () => clearInterval(interval);
  }, [isPlaying, nodes.length]);

  const activeData = nodes[selectedNode];
  const ActiveIcon = activeData.icon;

  return (
    <div
      data-testid="hero-diagram"
      className="w-full flex flex-col font-sans bg-[#EBE9E2] border-b border-[#CBC8BE] lg:min-h-[calc(100svh-57px)]"
    >

      {/* ── Top Telemetry & Control Bar ────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#EBE9E2] px-4 sm:px-6 lg:px-10 py-3.5 lg:py-4 lg:[@media(max-height:820px)]:py-2.5 border-b border-[#CBC8BE]">
        <div className="flex items-center gap-3">
          <div className="w-2.5 h-2.5 rounded-full bg-[#121212] animate-pulse" />
          <span className="text-sm lg:text-base font-bold text-[#121212] font-mono tracking-wider">
            HOW A CALL FLOWS
          </span>
          <span className="text-xs font-bold font-mono text-[#121212] bg-[#DFDCD4] px-2.5 py-0.5 rounded-[2px] border border-[#CBC8BE]">
            LIVE
          </span>
        </div>

        {/* Play/Pause & Mode Controls */}
        <div className="flex items-center gap-2 ml-auto">
          <button
            onClick={() => setActiveTab("flow")}
            className={`text-xs lg:text-sm font-mono px-3 lg:px-4 py-1.5 rounded-[2px] transition-all cursor-pointer ${
              activeTab === "flow"
                ? "bg-[#121212] text-white"
                : "bg-transparent border border-[#CBC8BE] text-[#262523] hover:text-[#121212]"
            }`}
          >
            Diagram Flow
          </button>
          <button
            onClick={() => setActiveTab("features")}
            className={`text-xs lg:text-sm font-mono px-3 lg:px-4 py-1.5 rounded-[2px] transition-all cursor-pointer ${
              activeTab === "features"
                ? "bg-[#121212] text-white"
                : "bg-transparent border border-[#CBC8BE] text-[#262523] hover:text-[#121212]"
            }`}
          >
            USP Grid
          </button>
          <button
            onClick={() => setIsPlaying(!isPlaying)}
            className="w-8 h-8 lg:w-9 lg:h-9 rounded-[2px] border border-[#CBC8BE] bg-transparent hover:bg-black/5 flex items-center justify-center text-[#121212] transition-colors ml-1 cursor-pointer"
            title={isPlaying ? "Pause Rotation" : "Play Rotation"}
            aria-label={isPlaying ? "Pause Rotation" : "Play Rotation"}
          >
            {isPlaying ? (
              <div className="flex gap-0.5">
                <div className="w-1 h-3 bg-[#121212]" />
                <div className="w-1 h-3 bg-[#121212]" />
              </div>
            ) : (
              <Play className="w-3.5 h-3.5 ml-0.5 fill-[#121212] text-[#121212]" />
            )}
          </button>
        </div>
      </div>

      {/* ── Main Canvas View: Interactive Architecture Diagram Flow ────────── */}
      {activeTab === "flow" ? (
        <div className="relative flex-1 flex flex-col w-full bg-[#EBE9E2] px-4 sm:px-6 lg:px-10 py-6 lg:py-8 lg:[@media(max-height:820px)]:py-4 lg:[@media(min-height:1000px)]:py-12 overflow-hidden">

          {/* Background SVG Geometrical Grid & Laser Beams */}
          <svg className="absolute inset-0 w-full h-full pointer-events-none opacity-30" viewBox="0 0 650 360" preserveAspectRatio="none">
            <defs>
              <pattern id="dot-grid" width="12" height="12" patternUnits="userSpaceOnUse">
                <circle cx="2" cy="2" r="0.6" fill="#121212" opacity="0.3" />
              </pattern>
            </defs>

            <rect width="100%" height="100%" fill="url(#dot-grid)" />

            {/* Stage 1 (Gateway) -> Stage 2 (Hub) Laser Pulse Beam */}
            <path d="M 140 180 Q 210 180 280 180" fill="none" stroke="#121212" strokeWidth="2" strokeDasharray="8 4" vectorEffect="non-scaling-stroke">
              <animate attributeName="stroke-dashoffset" from="24" to="0" dur="1s" repeatCount="indefinite" />
            </path>

            {/* Stage 2 (Hub) -> Stage 3 (Right Nodes) Pulsing Connection Spoke Lines */}
            <path d="M 360 150 Q 440 85 510 85" fill="none" vectorEffect="non-scaling-stroke" stroke={selectedNode === 1 ? "#121212" : "#CBC8BE"} strokeWidth={selectedNode === 1 ? "2.5" : "1"} />
            <path d="M 360 170 Q 440 150 510 150" fill="none" vectorEffect="non-scaling-stroke" stroke={selectedNode === 2 ? "#121212" : "#CBC8BE"} strokeWidth={selectedNode === 2 ? "2.5" : "1"} />
            <path d="M 360 190 Q 440 215 510 215" fill="none" vectorEffect="non-scaling-stroke" stroke={selectedNode === 4 ? "#121212" : "#CBC8BE"} strokeWidth={selectedNode === 4 ? "2.5" : "1"} />
            <path d="M 360 210 Q 440 280 510 280" fill="none" vectorEffect="non-scaling-stroke" stroke={selectedNode === 5 ? "#121212" : "#CBC8BE"} strokeWidth={selectedNode === 5 ? "2.5" : "1"} />
          </svg>

          {/* 3-Stage Pipeline Diagram Flow (Left -> Center Hub -> Right Capabilities) */}
          <div className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-5 lg:gap-10 items-center relative z-10">

            {/* STAGE 1: Phone network (left) */}
            <div className="md:col-span-3 space-y-3">
              <span className="text-[11px] lg:text-xs font-bold uppercase tracking-widest text-[#262523] font-mono block text-left">
                STAGE 01 · GATEWAY
              </span>

              <div
                onClick={() => { setSelectedNode(3); setIsPlaying(false); }}
                className={`p-4 lg:p-6 lg:[@media(min-height:1000px)]:p-9 rounded-[2px] border transition-all cursor-pointer text-left ${
                  selectedNode === 3
                    ? "bg-[#DFDCD4] border-[#121212] shadow-sm"
                    : "bg-[#DFDCD4] border-[#CBC8BE] hover:bg-[#D5D1C7]"
                }`}
              >
                <div className="flex items-center gap-3 lg:gap-4 mb-3">
                  <div className="w-10 h-10 lg:w-14 lg:h-14 lg:[@media(min-height:1000px)]:w-16 lg:[@media(min-height:1000px)]:h-16 rounded-[2px] bg-[#EBE9E2] border border-[#CBC8BE] text-[#121212] flex items-center justify-center flex-shrink-0">
                    <Phone className="w-5 h-5 lg:w-7 lg:h-7" strokeWidth={2} />
                  </div>
                  <div className="min-w-0">
                    <h5 className="text-sm lg:text-lg lg:[@media(min-height:1000px)]:text-xl font-semibold text-[#121212] font-sans">Phone Network</h5>
                    <p className="text-xs lg:text-sm text-[#262523] font-mono">Your +91 number</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-2 border-t border-[#CBC8BE] text-[11px] lg:text-xs font-mono font-medium text-[#121212]">
                  <Radio className="w-3.5 h-3.5 text-[#121212] flex-shrink-0" />
                  <span>Bi-Directional Audio Stream</span>
                </div>
              </div>
            </div>

            {/* STAGE 2: Central Claritiy Voice Core Engine (center) */}
            <div className="md:col-span-5 flex flex-col items-center justify-center py-2">
              <span className="text-[11px] lg:text-xs font-bold uppercase tracking-widest text-[#121212] font-mono block mb-3">
                STAGE 02 · NATIVE VOICE ENGINE
              </span>

              <motion.div
                whileHover={{ scale: 1.02 }}
                onClick={() => { setSelectedNode(0); setIsPlaying(false); }}
                className={`w-full p-6 lg:p-10 lg:[@media(max-height:820px)]:p-5 lg:[@media(min-height:1000px)]:p-16 rounded-[2px] border text-center cursor-pointer transition-all ${
                  selectedNode === 0
                    ? "bg-[#DFDCD4] border-2 border-[#121212] shadow-sm"
                    : "bg-[#EBE9E2] border border-[#CBC8BE] hover:border-[#9C998F]"
                }`}
              >
                <div className="relative w-20 h-20 lg:w-32 lg:h-32 lg:[@media(max-height:820px)]:w-20 lg:[@media(max-height:820px)]:h-20 lg:[@media(min-height:1000px)]:w-44 lg:[@media(min-height:1000px)]:h-44 mx-auto mb-2 flex items-center justify-center">
                  <VoiceOrb />
                </div>
                <h4 className="text-xl lg:text-3xl lg:[@media(min-height:1000px)]:text-4xl font-medium text-[#121212] font-sans">
                  Claritiy Voice AI
                </h4>
                <p className="text-xs lg:text-sm font-mono mt-1 text-[#262523]">
                  Real-Time Native Stream
                </p>

                {/* Animated Equalizer Waveform inside Core Hub */}
                <div className="mt-4 lg:mt-6 pt-3 lg:pt-5 lg:[@media(max-height:820px)]:mt-3 lg:[@media(max-height:820px)]:pt-3 border-t border-[#CBC8BE]">
                  <RealtimeAudioWaveform active={true} color="#121212" barsCount={36} heightClass="h-10 lg:h-16 lg:[@media(max-height:820px)]:h-10 lg:[@media(min-height:1000px)]:h-24" barClass="w-[3px] lg:w-1" />
                </div>
              </motion.div>
            </div>

            {/* STAGE 3: USPs & capabilities (right) */}
            <div className="md:col-span-4 space-y-2.5 lg:space-y-3 lg:[@media(min-height:1000px)]:space-y-4">
              <span className="text-[11px] lg:text-xs font-bold uppercase tracking-widest text-[#262523] font-mono block text-left">
                STAGE 03 · USPs & CAPABILITIES
              </span>

              {[1, 2, 4, 5].map((nodeIdx) => {
                const item = nodes[nodeIdx];
                const ItemIcon = item.icon;
                const isSelected = selectedNode === nodeIdx;

                return (
                  <div
                    key={nodeIdx}
                    onClick={() => { setSelectedNode(nodeIdx); setIsPlaying(false); }}
                    className={`p-3 lg:p-4 lg:[@media(max-height:820px)]:p-2.5 lg:[@media(min-height:1000px)]:p-6 rounded-[2px] border transition-all cursor-pointer text-left flex items-center gap-3 lg:gap-4 ${
                      isSelected
                        ? "bg-[#DFDCD4] border-[#121212] shadow-sm"
                        : "bg-[#EBE9E2] border-[#CBC8BE] hover:bg-[#DFDCD4]"
                    }`}
                  >
                    <div className="w-9 h-9 lg:w-11 lg:h-11 rounded-[2px] bg-[#DFDCD4] border border-[#CBC8BE] flex items-center justify-center flex-shrink-0 text-[#121212]">
                      <ItemIcon className="w-4 h-4 lg:w-5 lg:h-5" strokeWidth={2} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm lg:text-base lg:[@media(min-height:1000px)]:text-lg font-medium text-[#121212] leading-snug font-sans">
                        {item.title}
                      </p>
                      <p className="text-[11px] lg:text-xs font-mono text-[#262523]">
                        {item.badge}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>

          </div>

          {/* ── Active Node Telemetry Card Overlay ── */}
          <div className="mt-6 lg:mt-8 pt-5 lg:pt-6 lg:[@media(max-height:820px)]:mt-3 lg:[@media(max-height:820px)]:pt-3 border-t border-[#CBC8BE] text-left relative z-10">
            <AnimatePresence mode="wait">
              <motion.div
                key={selectedNode}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.2 }}
                className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-[#DFDCD4] rounded-[2px] p-4 lg:p-6 lg:[@media(max-height:820px)]:p-4 lg:[@media(min-height:1000px)]:p-8 border border-[#CBC8BE]"
              >
                <div className="flex items-center gap-4 min-w-0 flex-1">
                  <div className="w-11 h-11 lg:w-14 lg:h-14 rounded-[2px] bg-[#EBE9E2] border border-[#CBC8BE] flex items-center justify-center flex-shrink-0 text-[#121212]">
                    <ActiveIcon className="w-5 h-5 lg:w-7 lg:h-7" strokeWidth={2} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm lg:text-lg font-semibold text-[#121212] font-sans">
                        {activeData.title}
                      </h4>
                      <span className="text-[11px] lg:text-xs font-mono font-medium px-2 py-0.5 rounded-[2px] bg-[#EBE9E2] border border-[#CBC8BE] text-[#121212]">
                        {activeData.category}
                      </span>
                    </div>
                    <p className="text-sm lg:text-base lg:[@media(min-height:1000px)]:text-lg text-[#262523] leading-relaxed mt-1 font-sans">
                      {activeData.desc}
                    </p>
                  </div>
                </div>

                {/* Key Metric Highlight */}
                <div className="flex items-center gap-3 sm:pl-6 sm:border-l border-[#CBC8BE] flex-shrink-0 w-full sm:w-auto justify-between sm:justify-end border-t sm:border-t-0 pt-2 sm:pt-0">
                  <div className="text-left sm:text-right">
                    <span className="text-2xl lg:text-4xl font-bold text-[#121212] font-mono block leading-none">
                      {activeData.stats.primary}
                    </span>
                    <span className="text-xs lg:text-sm font-mono text-[#262523] block mt-1.5">
                      {activeData.stats.label}
                    </span>
                  </div>
                </div>
              </motion.div>
            </AnimatePresence>
          </div>

        </div>
      ) : (
        /* ── Grid View Mode: 6 Wireframe Cards ───────────────────────────── */
        <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 auto-rows-fr gap-4 lg:gap-5 px-4 sm:px-6 lg:px-10 py-6 lg:py-8">
          {nodes.map((u, idx) => {
            const Icon = u.icon;
            const isSelected = selectedNode === idx;

            return (
              <motion.div
                key={u.id}
                whileHover={{ scale: 1.01 }}
                onClick={() => { setSelectedNode(idx); setIsPlaying(false); }}
                className={`p-5 lg:p-7 rounded-[2px] border text-left cursor-pointer transition-all flex flex-col justify-between ${
                  isSelected
                    ? "bg-[#DFDCD4] border-[#121212] shadow-sm"
                    : "bg-[#EBE9E2] border-[#CBC8BE] hover:border-[#9C998F]"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <div className="w-10 h-10 lg:w-12 lg:h-12 rounded-[2px] bg-[#DFDCD4] border border-[#CBC8BE] flex items-center justify-center text-[#121212]">
                      <Icon className="w-5 h-5 lg:w-6 lg:h-6" strokeWidth={2} />
                    </div>
                    <span className="text-[11px] lg:text-xs font-mono font-medium px-2 py-0.5 rounded-[2px] bg-[#DFDCD4] border border-[#CBC8BE] text-[#121212]">
                      {u.badge}
                    </span>
                  </div>
                  <h4 className="text-base lg:text-lg font-semibold text-[#121212] mb-1.5 font-sans">
                    {u.title}
                  </h4>
                  <p className="text-sm lg:text-base text-[#262523] leading-relaxed font-sans">
                    {u.desc}
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-[#CBC8BE] flex items-center justify-between text-xs lg:text-sm font-mono font-bold text-[#121212]">
                  <span>{u.stats.label}</span>
                  <span>{u.stats.primary}</span>
                </div>
              </motion.div>
            );
          })}
        </div>
      )}

    </div>
  );
}

// ── Main Hero Section ─────────────────────────────────────────────────────────
// The diagram fills the first screen edge to edge; the headline, explanation, buttons and key
// facts sit below it. No entry animation on the text, so the headline paints at once.
export default function Hero({ setPage }: HeroProps) {
  const lowestPlan = lowestPricePlan(usePublicPlans());
  return (
    <section className="relative overflow-hidden pb-12 lg:pb-14 bg-[#E5E3DC]">
      <HdGeometricalArchitectureDiagram />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
        {/* ── Headline + explanation ───────────────────────────────────────── */}
        <div className="mt-10 lg:mt-14 grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-12 lg:items-end text-left">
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
