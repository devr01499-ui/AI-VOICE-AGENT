import { useState, useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import {
  ArrowRight, Zap, Globe, Phone, Play,
  Activity, Database, Lock,
  Radio, CalendarCheck, PackageCheck, MessageCircle, Languages, BookOpen, Hand, BellRing, FileText,
  CheckCircle2, Sparkles} from "lucide-react";
import { formatInr, usePublicPlans, lowestPricePlan } from "../../lib/plans";
import VoiceOrb from "./VoiceOrb";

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
    // Still while inactive (off screen or reduced motion): no per-frame updates at all.
    if (!active) { setHeights(Array.from({ length: barsCount }, (_, i) => 0.25 + 0.2 * Math.abs(Math.sin(i * 0.5)))); return; }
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

// ── Flow connectors ──────────────────────────────────────────────────────────
// Lines drawn between the real card positions (measured), with call audio moving along them:
// both ways between the phone network and the engine, and out to the capability in focus.
type Pt = { x: number; y: number };
interface Links { w: number; h: number; inA: Pt; inB: Pt; outA: Pt; caps: Pt[] }

const curve = (a: Pt, b: Pt) => {
  const mx = (a.x + b.x) / 2;
  return `M ${a.x} ${a.y} C ${mx} ${a.y}, ${mx} ${b.y}, ${b.x} ${b.y}`;
};

function FlowConnectors({ links, activeCap, motionOn }: { links: Links; activeCap: number; motionOn: boolean }) {
  const inPath = curve(links.inA, links.inB);
  return (
    <svg className="absolute inset-0 pointer-events-none z-20 overflow-visible" width={links.w} height={links.h} aria-hidden>
      {/* phone network <-> engine: audio both ways */}
      <path d={inPath} fill="none" stroke="#DFDCD4" strokeWidth={8} strokeLinecap="round" />
      <path d={inPath} fill="none" stroke="#121212" strokeWidth={2} strokeDasharray="8 6" className={motionOn ? "flow-dash" : ""} />
      {motionOn && [0, 0.8].map((b) => (
        <circle key={`in-${b}`} r={4} fill="#121212">
          <animateMotion dur="1.6s" begin={`${b}s`} repeatCount="indefinite" path={inPath} />
        </circle>
      ))}
      {motionOn && (
        <circle r={4} fill="#059669">
          <animateMotion dur="1.6s" begin="0.4s" repeatCount="indefinite" path={inPath} keyPoints="1;0" keyTimes="0;1" calcMode="linear" />
        </circle>
      )}

      {/* engine -> capabilities */}
      {links.caps.map((c, k) => {
        const d = curve(links.outA, c);
        const on = k === activeCap;
        return (
          <g key={k}>
            <path
              d={d}
              fill="none"
              stroke={on ? "#121212" : "#CBC8BE"}
              strokeWidth={on ? 2 : 1.25}
              strokeDasharray={on ? "8 6" : undefined}
              className={on && motionOn ? "flow-dash" : ""}
              style={{ transition: "stroke 0.3s, stroke-width 0.3s" }}
            />
            {on && motionOn && [0, 0.6].map((b) => (
              <circle key={`${k}-${b}`} r={3.5} fill="#059669">
                <animateMotion dur="1.2s" begin={`${b}s`} repeatCount="indefinite" path={d} />
              </circle>
            ))}
            <circle cx={c.x} cy={c.y} r={on ? 4.5 : 3} fill={on ? "#121212" : "#CBC8BE"} style={{ transition: "r 0.3s, fill 0.3s" }} />
          </g>
        );
      })}
      {[links.inA, links.inB, links.outA].map((p, k) => (
        <circle key={`port-${k}`} cx={p.x} cy={p.y} r={4.5} fill="#EBE9E2" stroke="#121212" strokeWidth={2} />
      ))}
    </svg>
  );
}

// Vertical flow line between stacked stages (phones and small tablets).
function StackConnector({ motionOn }: { motionOn: boolean }) {
  return (
    <div className="md:hidden flex justify-center -my-2" aria-hidden>
      <span className="relative block h-9 border-l-2 border-dashed border-[#121212]/50">
        {motionOn && (
          <motion.span
            className="absolute -left-[5px] w-2 h-2 rounded-full bg-[#059669]"
            animate={{ top: ["0%", "100%"], opacity: [0, 1, 0] }}
            transition={{ duration: 1.2, repeat: Infinity, ease: "linear" }}
          />
        )}
      </span>
    </div>
  );
}

// Small moving signal bars (CSS animation, no React updates).
function SignalBars({ on }: { on: boolean }) {
  return (
    <span className="ml-auto flex items-end gap-[2px] h-3" aria-hidden>
      {[0, 1, 2, 3].map((k) => (
        <span
          key={k}
          className={`w-[2px] h-full rounded-full bg-[#121212] ${on ? "wave-bar" : ""}`}
          style={{ ["--duration" as string]: `${0.7 + k * 0.15}s`, animationDelay: `${-k * 0.2}s`, transform: on ? undefined : "scaleY(0.4)", transformOrigin: "bottom" } as CSSProperties}
        />
      ))}
    </span>
  );
}

const HUB_PHASES = ["Listening", "Understanding", "Speaking"];

// Quiet numbered label above each stage of the flow.
function StageLabel({ n, text, className = "" }: { n: string; text: string; className?: string }) {
  return (
    <span className={`flex items-center gap-2 text-[11px] lg:text-xs font-mono uppercase tracking-[0.16em] text-[#5E5A52] ${className}`}>
      <span className="font-bold text-[#121212]">{n}</span>
      <span className="w-4 h-px bg-[#9C998F]" aria-hidden />
      {text}
    </span>
  );
}

// ── Billboard pieces ─────────────────────────────────────────────────────────
// Owner 2026-12-02: "first impression is last impression"; the first screen must feel calm and
// premium, not crowded. One rotating headline with one call to action, a greeting line inside the
// engine hub (no separate language card), and one example outcome at a time. Every line describes
// a real product feature; outcomes are labelled as examples and carry no unmeasured figures.

const TAGLINES: { pre: string; hl: string; post: string }[] = [
  { pre: "Never miss a ", hl: "customer call", post: " again." },
  { pre: "Speaks ", hl: "Hindi, English", post: " and 5 more Indian languages." },
  { pre: "Books appointments. Confirms ", hl: "COD orders.", post: " Sends reminders." },
  { pre: "Your own ", hl: "+91 number", post: ", from your own carrier account." },
  { pre: "Every call ", hl: "transcribed and summarised.", post: "" },
];

function Billboard({ motionOn, onStart }: { motionOn: boolean; onStart: () => void }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!motionOn) return;
    const t = setInterval(() => setI((p) => (p + 1) % TAGLINES.length), 4200);
    return () => clearInterval(t);
  }, [motionOn]);
  const tl = TAGLINES[i];
  const words = (s: string) => s.split(/(\s+)/).filter((w) => w.length > 0);
  let n = 0;
  const word = (w: string, k: string) => {
    if (/^\s+$/.test(w)) return <span key={k}>{" "}</span>;
    const delay = 0.05 * n++;
    return (
      <span key={k} className="inline-block overflow-hidden align-bottom pb-[0.14em] -mb-[0.14em]">
        <motion.span
          className="inline-block"
          initial={motionOn ? { y: "100%", opacity: 0 } : false}
          animate={{ y: "0%", opacity: 1 }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1], delay }}
        >
          {w}
        </motion.span>
      </span>
    );
  };
  const hlDelay = 0.05 * (words(tl.pre).filter((w) => !/^\s+$/.test(w)).length) + 0.15;
  return (
    <div className="relative z-10 flex flex-col md:flex-row md:items-center gap-4 md:gap-8 mb-6 lg:mb-8 lg:[@media(max-height:820px)]:mb-4 lg:[@media(min-height:821px)_and_(max-height:950px)]:mb-5">
      <div className="min-w-0 flex-1 h-[4.6rem] sm:h-[4.8rem] lg:h-[3.4rem] lg:[@media(min-height:1000px)]:h-[3.9rem] flex items-center">
        <AnimatePresence mode="wait">
          <motion.p
            key={i}
            aria-live="off"
            className="text-[1.6rem] sm:text-3xl lg:text-[2.25rem] xl:text-[2.6rem] lg:[@media(max-height:820px)]:text-[2rem] lg:[@media(min-height:1000px)]:text-5xl font-medium tracking-tight leading-[1.1] text-[#121212] font-sans"
            exit={motionOn ? { opacity: 0, y: -14, transition: { duration: 0.25 } } : undefined}
          >
            {words(tl.pre).map((w, k) => word(w, `p${k}`))}
            <span className="relative inline-block px-1.5 -mx-0.5">
              <motion.span
                aria-hidden
                className="absolute inset-0 bg-[#121212] origin-left"
                initial={motionOn ? { scaleX: 0 } : false}
                animate={{ scaleX: 1 }}
                transition={{ duration: 0.45, ease: [0.65, 0, 0.35, 1], delay: hlDelay }}
              />
              <motion.span
                className="relative"
                initial={motionOn ? { color: "#121212" } : false}
                animate={{ color: "#EBE9E2" }}
                transition={{ duration: 0.2, delay: hlDelay + 0.2 }}
              >
                {tl.hl}
              </motion.span>
            </span>
            {words(tl.post).map((w, k) => word(w, `s${k}`))}
          </motion.p>
        </AnimatePresence>
      </div>
      <motion.button
        type="button"
        onClick={onStart}
        whileHover={{ x: 2 }}
        className="btn-primary self-start md:self-auto flex-shrink-0 uppercase font-mono text-xs tracking-wider px-5 py-3 shadow-[4px_4px_0_0_#059669]"
      >
        Build Your AI Agent
        <ArrowRight className="w-4 h-4" />
      </motion.button>
    </div>
  );
}

const GREETINGS = [
  { text: "नमस्ते", lang: "Hindi" },
  { text: "Hello", lang: "English" },
  { text: "வணக்கம்", lang: "Tamil" },
  { text: "নমস্কার", lang: "Bengali" },
  { text: "ನಮಸ್ಕಾರ", lang: "Kannada" },
  { text: "നമസ്കാരം", lang: "Malayalam" },
  { text: "નમસ્તે", lang: "Gujarati" },
];

// The engine greets the caller in each supported language. Greeting and language name live in the
// same animated element, so they always change together.
function HubGreeting({ motionOn }: { motionOn: boolean }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!motionOn) return;
    const t = setInterval(() => setI((p) => (p + 1) % GREETINGS.length), 1800);
    return () => clearInterval(t);
  }, [motionOn]);
  const g = GREETINGS[i];
  return (
    <div className="relative mt-1.5 h-8 lg:h-9 flex items-center justify-center overflow-hidden [perspective:400px]" role="group" aria-label="Speaks 7 Indian languages">
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={g.lang}
          data-testid="hub-greeting"
          className="inline-flex items-baseline gap-2"
          initial={{ rotateX: -90, opacity: 0 }}
          animate={{ rotateX: 0, opacity: 1 }}
          exit={{ rotateX: 90, opacity: 0 }}
          transition={{ duration: 0.3 }}
        >
          <span className="text-lg lg:text-2xl font-medium text-[#121212] leading-none">{g.text}</span>
          <span className="text-[11px] lg:text-xs font-mono uppercase tracking-wider text-[#5E5A52]">{g.lang}</span>
        </motion.span>
      </AnimatePresence>
    </div>
  );
}

const OUTCOMES: { icon: typeof Phone; text: string }[] = [
  { icon: CalendarCheck, text: "Appointment booked for tomorrow, 11 AM" },
  { icon: PackageCheck, text: "COD order confirmed by the customer" },
  { icon: MessageCircle, text: "Confirmation sent on WhatsApp" },
  { icon: Languages, text: "Caller switched to Hindi, agent followed" },
  { icon: BookOpen, text: "Fee answered from your price list" },
  { icon: Hand, text: "Caller cut in, agent stopped and listened" },
  { icon: BellRing, text: "EMI reminder delivered, payment promised" },
  { icon: FileText, text: "Call summary saved to Call History" },
];

// One example outcome at a time, sliding in like a notification.
function OutcomeToast({ motionOn }: { motionOn: boolean }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!motionOn) return;
    const t = setInterval(() => setN((p) => (p + 1) % OUTCOMES.length), 2600);
    return () => clearInterval(t);
  }, [motionOn]);
  const o = OUTCOMES[n];
  const Icon = o.icon;
  return (
    <div className="h-full rounded-[2px] border border-[#CBC8BE] bg-[#EBE9E2] px-4 py-3 flex flex-col justify-center gap-2" data-testid="hero-outcome">
      <span className="flex items-center gap-2 text-[10px] lg:text-[11px] font-mono font-bold uppercase tracking-widest text-[#5E5A52]">
        <span className="w-1.5 h-1.5 rounded-full bg-[#059669] animate-pulse" />
        Example outcome
      </span>
      <div className="relative h-7 overflow-hidden">
        <AnimatePresence initial={false}>
          <motion.div
            key={n}
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: -24, opacity: 0 }}
            transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
            className="absolute inset-0 flex items-center gap-2.5"
          >
            <span className="w-6 h-6 rounded-[2px] bg-[#121212] text-white flex items-center justify-center flex-shrink-0">
              <Icon className="w-3.5 h-3.5" />
            </span>
            <span className="text-xs lg:text-[13px] text-[#121212] truncate">{o.text}</span>
            <CheckCircle2 className="w-4 h-4 text-[#059669] ml-auto flex-shrink-0" />
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

const TICKER = [
  "Answers every call, day and night",
  "Books appointments",
  "Confirms COD orders",
  "Payment reminders",
  "Hindi · English · Hinglish",
  "Tamil · Bengali · Kannada · Malayalam · Gujarati",
  "Your own +91 number",
  "Answers from your documents",
  "Callers can interrupt",
  "Transcripts and call summaries",
  "Batch calls from a CSV list",
  "Recording off by default",
];

function FeatureTicker({ motionOn }: { motionOn: boolean }) {
  return (
    <div className="relative overflow-hidden bg-[#121212] text-[#EBE9E2]" aria-label="Features">
      <div className="marquee-track py-2.5 lg:py-3" style={{ animationDuration: "55s", animationPlayState: motionOn ? undefined : "paused" }}>
        {[...TICKER, ...TICKER].map((t, k) => (
          <span key={k} aria-hidden={k >= TICKER.length} className="flex items-center gap-3 pr-8 text-[11px] lg:text-xs font-mono uppercase tracking-wider whitespace-nowrap">
            <Sparkles className="w-3.5 h-3.5 text-[#059669] flex-shrink-0" />
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

// ── High-Definition Geometrical & Flow Architecture Animation Component ────────
// Fills the whole first screen under the navbar, edge to edge (owner 2026-12-01: "use the complete
// frame, no space left, right, top or bottom, make it look big"). Same design and content as before,
// with more movement (owner 2026-12-01: "upgrade the animation and movements, keep the theme").
// Motion pauses while the diagram is off screen; with reduced motion it stays still.
function HdGeometricalArchitectureDiagram({ onStart }: { onStart: () => void }) {
  const [selectedNode, setSelectedNode] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<"flow" | "features">("flow");
  const [inView, setInView] = useState(true);
  const [phase, setPhase] = useState(0);
  const [links, setLinks] = useState<Links | null>(null);
  const reduced = useReducedMotion();
  const motionOn = !reduced && inView;

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const gatewayRef = useRef<HTMLDivElement>(null);
  const hubRef = useRef<HTMLDivElement>(null);
  const capRefs = useRef<(HTMLDivElement | null)[]>([]);

  // What the platform does, as it works today (no unmeasured numbers: docs/COMPLIANCE_NOTES.md).
  const nodes = [
    {
      id: 0,
      title: "Real-Time Speech Engine",
      badge: "Real-Time Replies",
      desc: "Call audio streams straight to a single speech-to-speech model, without separate speech-to-text and text-to-speech hops, so replies come quickly and sound natural.",
      icon: Zap,
      stats: { primary: "Real-time", label: "Replies", detail: "Single speech-to-speech model" }
    },
    {
      id: 1,
      title: "7 Indian Languages + Auto-Detect",
      badge: "Hinglish Included",
      desc: "Speaks English, Hindi, Bengali, Kannada, Malayalam, Gujarati and Tamil, and can switch to the caller's language on its own, Hinglish included.",
      icon: Globe,
      stats: { primary: "7", label: "Indian Languages", detail: "Plus automatic detection" }
    },
    {
      id: 2,
      title: "Natural Interruptions",
      badge: "Barge-In Support",
      desc: "Callers can cut in mid-sentence, the way people do. The agent stops talking, listens, and answers the new question.",
      icon: Activity,
      stats: { primary: "Live", label: "Interruptions", detail: "Agent stops and listens" }
    },
    {
      id: 3,
      title: "Your +91 Business Number",
      badge: "Included With Every Plan",
      desc: "Connect your carrier account and use your own local +91 number. Answer inbound calls and place outbound calls and campaigns from it.",
      icon: Phone,
      stats: { primary: "+91", label: "Local Number", detail: "Your own carrier" }
    },
    {
      id: 4,
      title: "Answers From Your Documents",
      badge: "Knowledge Base",
      desc: "Upload price lists, policies and FAQs (PDF, TXT, CSV, Markdown or a web page). The agent answers from them instead of guessing, and you can test every answer first.",
      icon: Database,
      stats: { primary: "Docs", label: "Grounded Answers", detail: "Retrieval Inspector" }
    },
    {
      id: 5,
      title: "Privacy Controls",
      badge: "Built-In Guardrails",
      desc: "TLS-encrypted call streams, recording off by default (with a spoken notice when you switch it on), optional PII redaction in transcripts, and a data retention period you choose.",
      icon: Lock,
      stats: { primary: "TLS", label: "Encrypted Streams", detail: "Recording opt-in" }
    }
  ];
  const CAPS = [1, 2, 4, 5];

  // Pause everything while the diagram is off screen.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.1 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Auto rotate selected node every 4 seconds when playing
  useEffect(() => {
    if (!isPlaying || !inView) return;
    const interval = setInterval(() => {
      setSelectedNode((prev) => (prev + 1) % nodes.length);
    }, 4000);
    return () => clearInterval(interval);
  }, [isPlaying, inView, nodes.length]);

  // Engine status: listening -> understanding -> speaking
  useEffect(() => {
    if (!motionOn) return;
    const t = setInterval(() => setPhase((p) => (p + 1) % HUB_PHASES.length), 1800);
    return () => clearInterval(t);
  }, [motionOn]);

  // Measure the cards so the connection lines meet them exactly (side-by-side layout only).
  useLayoutEffect(() => {
    if (activeTab !== "flow") { setLinks(null); return; }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => {
      const c = canvas.getBoundingClientRect();
      const g = gatewayRef.current?.getBoundingClientRect();
      const h = hubRef.current?.getBoundingClientRect();
      const caps = capRefs.current.slice(0, CAPS.length).map((el) => el?.getBoundingClientRect());
      if (!g || !h || caps.some((r) => !r) || h.left < g.right + 8) { setLinks(null); return; }
      const rel = (x: number, y: number) => ({ x: x - c.left, y: y - c.top });
      setLinks({
        w: c.width, h: c.height,
        inA: rel(g.right, g.top + g.height / 2),
        inB: rel(h.left, h.top + h.height / 2),
        outA: rel(h.right, h.top + h.height / 2),
        caps: caps.map((r) => rel(r!.left, r!.top + r!.height / 2)),
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    [canvas, gatewayRef.current, hubRef.current, ...capRefs.current].forEach((el) => el && ro.observe(el));
    window.addEventListener("resize", measure);
    return () => { ro.disconnect(); window.removeEventListener("resize", measure); };
  }, [activeTab]);

  const activeData = nodes[selectedNode];
  const ActiveIcon = activeData.icon;
  const select = (idx: number) => { setSelectedNode(idx); setIsPlaying(false); };

  return (
    <div
      ref={rootRef}
      data-testid="hero-diagram"
      className="w-full flex flex-col font-sans bg-[#EBE9E2] border-b border-[#CBC8BE] lg:min-h-[calc(100svh-57px)]"
    >

      {/* ── Top Telemetry & Control Bar ────────────────────────────────────── */}
      <div className="relative z-10 flex items-center justify-between gap-3 bg-[#EBE9E2] px-4 sm:px-6 lg:px-10 pt-4 lg:pt-6 lg:[@media(max-height:820px)]:pt-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="relative flex w-2 h-2 flex-shrink-0">
            {motionOn && <span className="absolute inset-0 rounded-full bg-[#059669] opacity-60 animate-ping" />}
            <span className="relative w-2 h-2 rounded-full bg-[#059669]" />
          </span>
          <span className="text-[11px] lg:text-xs font-bold text-[#5E5A52] font-mono uppercase tracking-[0.18em] truncate">
            How a call flows
          </span>
        </div>

        {/* View switch (wider screens) and pause; the stacked phone layout already shows everything */}
        <div className="flex items-center gap-1.5">
          <div className="hidden sm:flex items-center p-0.5 rounded-[2px] border border-[#CBC8BE] bg-[#E5E3DC]">
            {(["flow", "features"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                aria-pressed={activeTab === tab}
                className={`text-[11px] lg:text-xs font-mono px-3 py-1 rounded-[2px] transition-colors cursor-pointer ${
                  activeTab === tab ? "bg-[#121212] text-white" : "text-[#5E5A52] hover:text-[#121212]"
                }`}
              >
                {tab === "flow" ? "Diagram Flow" : "USP Grid"}
              </button>
            ))}
          </div>
          <button
            onClick={() => setIsPlaying(!isPlaying)}
            className="w-7 h-7 lg:w-8 lg:h-8 rounded-[2px] border border-[#CBC8BE] bg-transparent hover:bg-black/5 flex items-center justify-center text-[#121212] transition-colors cursor-pointer"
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
        <div className="relative flex-1 flex flex-col w-full bg-[#EBE9E2] px-4 sm:px-6 lg:px-10 pt-4 pb-6 lg:pt-5 lg:pb-7 lg:[@media(max-height:820px)]:pt-2 lg:[@media(max-height:820px)]:pb-3 lg:[@media(min-height:821px)_and_(max-height:950px)]:pt-3 lg:[@media(min-height:821px)_and_(max-height:950px)]:pb-4 lg:[@media(min-height:1000px)]:pb-8 overflow-hidden">

          {/* Drifting dot grid, faint and fading out toward the edges so the content stays calm */}
          <motion.div
            aria-hidden
            className="absolute inset-0 pointer-events-none"
            style={{
              backgroundImage: "radial-gradient(rgba(18,18,18,0.09) 1px, transparent 1px)",
              backgroundSize: "24px 24px",
              maskImage: "radial-gradient(ellipse 70% 65% at 50% 55%, #000 30%, transparent 100%)",
              WebkitMaskImage: "radial-gradient(ellipse 70% 65% at 50% 55%, #000 30%, transparent 100%)",
            }}
            animate={motionOn ? { backgroundPosition: ["0px 0px", "22px 22px"] } : undefined}
            transition={{ duration: 6, repeat: Infinity, ease: "linear" }}
          />

          {/* Billboard: rotating headline + call to action */}
          <Billboard motionOn={motionOn} onStart={onStart} />

          {/* 3-Stage Pipeline Diagram Flow (Left -> Center Hub -> Right Capabilities) */}
          <div ref={canvasRef} className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-5 lg:gap-14 xl:gap-20 items-center relative z-10">
            {links && <FlowConnectors links={links} activeCap={CAPS.indexOf(selectedNode)} motionOn={motionOn} />}

            {/* STAGE 1: Phone network (left) */}
            <motion.div
              className="md:col-span-3 space-y-3 relative"
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.4 }}
            >
              <StageLabel n="01" text="The caller" />

              <div
                ref={gatewayRef}
                onClick={() => select(3)}
                className={`p-4 lg:p-5 xl:p-6 lg:[@media(min-height:1000px)]:p-9 rounded-[2px] border transition-all duration-300 cursor-pointer text-left hover:-translate-y-0.5 ${
                  selectedNode === 3
                    ? "bg-[#DFDCD4] border-[#121212] shadow-[4px_4px_0_0_#121212]"
                    : "bg-[#DFDCD4] border-[#CBC8BE] hover:bg-[#D5D1C7]"
                }`}
              >
                <div className="flex items-center gap-3 lg:gap-4 mb-3">
                  <div className="relative w-10 h-10 lg:w-12 lg:h-12 xl:w-14 xl:h-14 lg:[@media(min-height:1000px)]:w-16 lg:[@media(min-height:1000px)]:h-16 rounded-[2px] bg-[#EBE9E2] border border-[#CBC8BE] text-[#121212] flex items-center justify-center flex-shrink-0">
                    {motionOn && [0, 1].map((k) => (
                      <motion.span
                        key={k}
                        aria-hidden
                        className="absolute inset-0 rounded-[2px] border border-[#121212]"
                        animate={{ scale: [1, 1.55], opacity: [0.45, 0] }}
                        transition={{ duration: 2, repeat: Infinity, delay: k, ease: "easeOut" }}
                      />
                    ))}
                    <motion.span
                      className="flex"
                      animate={motionOn ? { rotate: [0, -14, 14, -10, 10, 0] } : { rotate: 0 }}
                      transition={{ duration: 0.8, repeat: motionOn ? Infinity : 0, repeatDelay: 2.4 }}
                    >
                      <Phone className="w-5 h-5 lg:w-7 lg:h-7" strokeWidth={2} />
                    </motion.span>
                  </div>
                  <div className="min-w-0">
                    <h5 className="text-sm lg:text-lg lg:[@media(min-height:1000px)]:text-xl font-semibold text-[#121212] font-sans lg:whitespace-nowrap">Phone Network</h5>
                    <p className="text-xs lg:text-sm text-[#262523] font-mono">Your +91 number</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-2 border-t border-[#CBC8BE] text-[11px] lg:text-xs font-mono font-medium text-[#121212]">
                  <Radio className="w-3.5 h-3.5 text-[#121212] flex-shrink-0" />
                  <span className="whitespace-nowrap">Two-way call audio</span>
                  <SignalBars on={motionOn} />
                </div>
              </div>
            </motion.div>

            <StackConnector motionOn={motionOn} />

            {/* STAGE 2: Central Claritiy Voice Core Engine (center) */}
            <motion.div
              className="md:col-span-5 flex flex-col items-center justify-center py-2"
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.4, delay: 0.08 }}
            >
              <StageLabel n="02" text="Your AI voice agent" className="mb-3 justify-center" />

              <motion.div
                ref={hubRef}
                whileHover={{ scale: 1.01 }}
                onClick={() => select(0)}
                className={`relative overflow-hidden w-full p-6 lg:p-10 lg:[@media(max-height:820px)]:p-5 lg:[@media(min-height:821px)_and_(max-height:950px)]:p-8 lg:[@media(min-height:1000px)]:p-12 rounded-[2px] border text-center cursor-pointer transition-colors duration-300 ${
                  selectedNode === 0
                    ? "bg-[#DFDCD4] border-2 border-[#121212] shadow-[6px_6px_0_0_#121212]"
                    : "bg-[#EBE9E2] border border-[#CBC8BE] hover:border-[#9C998F]"
                }`}
              >
                {/* Corner brackets */}
                {[
                  "top-2 left-2 border-t-2 border-l-2",
                  "top-2 right-2 border-t-2 border-r-2",
                  "bottom-2 left-2 border-b-2 border-l-2",
                  "bottom-2 right-2 border-b-2 border-r-2",
                ].map((pos) => (
                  <motion.span
                    key={pos}
                    aria-hidden
                    className={`absolute w-4 h-4 border-[#121212] ${pos}`}
                    animate={motionOn ? { opacity: [0.35, 1, 0.35] } : { opacity: 0.6 }}
                    transition={{ duration: 2.4, repeat: motionOn ? Infinity : 0, ease: "easeInOut" }}
                  />
                ))}

                <div className="relative w-20 h-20 lg:w-32 lg:h-32 lg:[@media(max-height:820px)]:w-20 lg:[@media(max-height:820px)]:h-20 lg:[@media(min-height:1000px)]:w-36 lg:[@media(min-height:1000px)]:h-36 lg:[@media(min-height:821px)_and_(max-height:950px)]:w-28 lg:[@media(min-height:821px)_and_(max-height:950px)]:h-28 mx-auto mb-2 flex items-center justify-center">
                  <VoiceOrb animate={motionOn} />
                </div>
                <h4 className="relative text-xl lg:text-3xl lg:[@media(min-height:1000px)]:text-4xl font-medium text-[#121212] font-sans">
                  Claritiy Voice AI
                </h4>
                <HubGreeting motionOn={motionOn} />
                {/* Engine status */}
                <div className="relative mt-2.5 flex justify-center">
                  <span className="inline-flex items-center gap-2 text-[11px] lg:text-xs font-mono font-bold uppercase tracking-wider text-[#121212] bg-[#EBE9E2] border border-[#CBC8BE] rounded-[2px] px-2.5 py-1 min-w-[150px] justify-center overflow-hidden">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#059669] animate-pulse flex-shrink-0" />
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.span
                        key={phase}
                        initial={{ y: 10, opacity: 0 }}
                        animate={{ y: 0, opacity: 1 }}
                        exit={{ y: -10, opacity: 0 }}
                        transition={{ duration: 0.25 }}
                      >
                        {HUB_PHASES[phase]}
                      </motion.span>
                    </AnimatePresence>
                  </span>
                </div>

                {/* Animated Equalizer Waveform inside Core Hub */}
                <div className="relative mt-4 lg:mt-6 pt-3 lg:pt-5 lg:[@media(max-height:820px)]:mt-3 lg:[@media(max-height:820px)]:pt-3 lg:[@media(min-height:821px)_and_(max-height:950px)]:mt-3 lg:[@media(min-height:821px)_and_(max-height:950px)]:pt-3 border-t border-[#CBC8BE]">
                  <RealtimeAudioWaveform active={motionOn} color="#121212" barsCount={36} heightClass="h-10 lg:h-16 lg:[@media(max-height:820px)]:h-10 lg:[@media(min-height:821px)_and_(max-height:950px)]:h-14 lg:[@media(min-height:1000px)]:h-24" barClass="w-[3px] lg:w-1" />
                </div>
              </motion.div>
            </motion.div>

            <StackConnector motionOn={motionOn} />

            {/* STAGE 3: USPs & capabilities (right) */}
            <motion.div
              className="md:col-span-4 space-y-2.5 lg:space-y-3 lg:[@media(min-height:1000px)]:space-y-4"
              initial={reduced ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.4, delay: 0.16 }}
            >
              <StageLabel n="03" text="What it handles" />

              {CAPS.map((nodeIdx, k) => {
                const item = nodes[nodeIdx];
                const ItemIcon = item.icon;
                const isSelected = selectedNode === nodeIdx;

                return (
                  <div
                    key={nodeIdx}
                    ref={(el) => { capRefs.current[k] = el; }}
                    onClick={() => select(nodeIdx)}
                    className={`relative overflow-hidden p-3 lg:p-4 lg:[@media(max-height:820px)]:p-2.5 lg:[@media(min-height:1000px)]:p-6 rounded-[2px] border transition-all duration-300 cursor-pointer text-left flex items-center gap-3 lg:gap-4 ${
                      isSelected
                        ? "bg-[#DFDCD4] border-[#121212] shadow-[4px_4px_0_0_#121212]"
                        : "bg-[#EBE9E2] border-[#CBC8BE] hover:bg-[#DFDCD4] hover:border-[#9C998F]"
                    }`}
                  >
                    {isSelected && (
                      <motion.span
                        layoutId="cap-accent"
                        aria-hidden
                        className="absolute left-0 top-0 bottom-0 w-1 bg-[#121212]"
                        transition={{ type: "spring", stiffness: 380, damping: 32 }}
                      />
                    )}
                    <div className={`w-9 h-9 lg:w-11 lg:h-11 rounded-[2px] border flex items-center justify-center flex-shrink-0 transition-colors duration-300 ${
                      isSelected ? "bg-[#121212] border-[#121212] text-white" : "bg-[#DFDCD4] border-[#CBC8BE] text-[#121212]"
                    }`}>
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
            </motion.div>

          </div>

          {/* ── The part in focus, in one line, plus one example outcome ── */}
          <div className="mt-6 lg:mt-8 lg:[@media(max-height:820px)]:mt-3 lg:[@media(min-height:821px)_and_(max-height:950px)]:mt-5 text-left relative z-10 lg:grid lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-4 lg:[@media(max-height:820px)]:grid-cols-1">
            <div className="relative overflow-hidden rounded-[2px] border border-[#CBC8BE] bg-[#DFDCD4]/70">
              <AnimatePresence mode="wait">
                <motion.div
                  key={selectedNode}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.25 }}
                  className="flex items-center gap-4 px-4 sm:pr-20 py-3.5 lg:px-5 lg:pr-20 lg:py-4 lg:[@media(min-height:1000px)]:py-6"
                >
                  <div className="w-10 h-10 lg:w-11 lg:h-11 rounded-[2px] bg-[#121212] flex items-center justify-center flex-shrink-0 text-white">
                    <ActiveIcon className="w-5 h-5" strokeWidth={2} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h4 className="text-sm lg:text-base font-semibold text-[#121212] font-sans">
                      {activeData.title}
                    </h4>
                    <p className="text-[13px] lg:text-sm lg:[@media(min-height:1000px)]:text-base text-[#262523] leading-snug mt-0.5 font-sans">
                      {activeData.desc}
                    </p>
                  </div>
                </motion.div>
              </AnimatePresence>
              {/* Which part is in focus; click to jump. The bar fills until the next one. */}
              <div className="absolute right-3 top-2.5 hidden sm:flex items-center gap-1">
                {nodes.map((n, k) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => select(k)}
                    aria-label={`Show ${n.title}`}
                    className={`h-1 rounded-full transition-all duration-300 cursor-pointer ${k === selectedNode ? "w-4 bg-[#121212]" : "w-1 bg-[#B8B4A9] hover:bg-[#5E5A52]"}`}
                  />
                ))}
              </div>
              {isPlaying && motionOn && (
                <motion.span
                  key={`timer-${selectedNode}`}
                  aria-hidden
                  className="absolute left-0 bottom-0 h-[2px] bg-[#121212]"
                  initial={{ width: "0%" }}
                  animate={{ width: "100%" }}
                  transition={{ duration: 4, ease: "linear" }}
                />
              )}
            </div>
            <div className="hidden lg:block lg:[@media(max-height:820px)]:hidden">
              <OutcomeToast motionOn={motionOn} />
            </div>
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
                initial={reduced ? false : { opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35, delay: idx * 0.06 }}
                whileHover={reduced ? undefined : { y: -4 }}
                onClick={() => select(idx)}
                className={`relative overflow-hidden p-5 lg:p-7 rounded-[2px] border text-left cursor-pointer transition-colors duration-300 flex flex-col justify-between ${
                  isSelected
                    ? "bg-[#DFDCD4] border-[#121212] shadow-[4px_4px_0_0_#121212]"
                    : "bg-[#EBE9E2] border-[#CBC8BE] hover:border-[#9C998F]"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <div className={`w-10 h-10 lg:w-12 lg:h-12 rounded-[2px] border flex items-center justify-center transition-colors duration-300 ${
                      isSelected ? "bg-[#121212] border-[#121212] text-white" : "bg-[#DFDCD4] border-[#CBC8BE] text-[#121212]"
                    }`}>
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
                {isSelected && isPlaying && motionOn && (
                  <motion.span
                    key={`grid-timer-${selectedNode}`}
                    aria-hidden
                    className="absolute left-0 bottom-0 h-[3px] bg-[#121212]"
                    initial={{ width: "0%" }}
                    animate={{ width: "100%" }}
                    transition={{ duration: 4, ease: "linear" }}
                  />
                )}
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Scrolling feature ticker */}
      <FeatureTicker motionOn={motionOn} />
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
      <HdGeometricalArchitectureDiagram onStart={() => setPage("dashboard")} />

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
