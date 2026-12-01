import { useState, useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import {
  ArrowRight, Zap, Globe, Phone, Play,
  Activity, Database, Lock,
  Radio, CalendarCheck, PackageCheck, MessageCircle, Languages, BookOpen, Hand, BellRing, FileText,
  CheckCircle2, Sparkles} from "lucide-react";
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

// ── Voice orb ────────────────────────────────────────────────────────────────
// The hub orb used a hand-written lottie file that never rendered (its layers and keyframes are
// incomplete, so the player drew nothing and the hub showed an empty space). Same intended design
// (emerald core, gold orbit, emerald ripples) drawn with CSS and motion; no 300 KB player needed.
function VoiceOrb({ animate = true }: { animate?: boolean }) {
  return (
    <div className="relative w-full h-full" aria-hidden>
      {animate && [0, 1.5].map((delay) => (
        <motion.span
          key={delay}
          className="absolute inset-0 rounded-full border-2 border-[#059669]/50"
          animate={{ scale: [0.7, 1.12], opacity: [0.7, 0] }}
          transition={{ duration: 3, repeat: Infinity, ease: "easeOut", delay }}
        />
      ))}
      <motion.span
        className="absolute inset-[10%] rounded-full border-2 border-dashed border-[#F59E0B]/70"
        animate={animate ? { rotate: 360 } : undefined}
        transition={{ duration: 12, repeat: Infinity, ease: "linear" }}
      />
      <motion.span
        className="absolute inset-[20%] rounded-full border-[3px] border-[#059669]/75"
        animate={animate ? { scale: [1, 1.06, 1] } : undefined}
        transition={{ duration: 1.5, repeat: Infinity, ease: "easeInOut" }}
      />
      <motion.span
        className="absolute inset-[29%] rounded-full border-2 border-[#A7F3D0]"
        style={{ background: "radial-gradient(circle at 35% 30%, #6EE7B7 0%, #10B981 45%, #047857 100%)" }}
        animate={animate ? { scale: [0.92, 1.08, 0.92] } : undefined}
        transition={{ duration: 1.5, repeat: Infinity, ease: "easeInOut" }}
      />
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

// ── Billboard pieces (owner 2026-12-01: "more animation, cards and flows; attractive, self-selling,
// a marketing billboard that grabs attention"). Every line describes a real product feature; the
// outcome feed is labelled as examples and shows no figures that were not measured.

const TAGLINES: { pre: string; hl: string; post: string }[] = [
  { pre: "Never miss a ", hl: "customer call", post: " again." },
  { pre: "Speaks ", hl: "Hindi, English", post: " and 5 more Indian languages." },
  { pre: "Books appointments. Confirms ", hl: "COD orders.", post: " Sends reminders." },
  { pre: "Your own ", hl: "+91 number", post: ", ready after KYC." },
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
      <span key={k} className="inline-block overflow-hidden align-bottom">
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
    <div className="relative z-10 flex flex-col md:flex-row md:items-center gap-3 md:gap-8 mb-5 lg:mb-6 lg:[@media(max-height:820px)]:mb-3 lg:[@media(min-height:821px)_and_(max-height:950px)]:mb-3">
      <div className="min-w-0 flex-1 h-[4.4rem] sm:h-[4.6rem] lg:h-[3rem] lg:[@media(max-height:820px)]:h-[2.4rem] lg:[@media(min-height:1000px)]:h-[3.6rem] flex items-center">
        <AnimatePresence mode="wait">
          <motion.p
            key={i}
            aria-live="off"
            className="text-xl sm:text-3xl lg:text-[2.1rem] xl:text-[2.4rem] lg:[@media(max-height:820px)]:text-[1.8rem] lg:[@media(min-height:1000px)]:text-5xl font-medium tracking-tight leading-[1.1] text-[#121212] font-sans"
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
      <div className="flex items-center gap-3 flex-shrink-0">
        <span className="hidden xl:flex items-center gap-1.5" aria-hidden>
          {TAGLINES.map((_, k) => (
            <span key={k} className={`h-1 rounded-full transition-all duration-300 ${k === i ? "w-5 bg-[#121212]" : "w-1 bg-[#CBC8BE]"}`} />
          ))}
        </span>
        <motion.button
          type="button"
          onClick={onStart}
          whileHover={{ x: 2 }}
          className="btn-primary uppercase font-mono text-xs tracking-wider px-5 py-3 shadow-[4px_4px_0_0_#059669]"
        >
          Build Your AI Agent
          <ArrowRight className="w-4 h-4" />
        </motion.button>
      </div>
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

function LanguageCard({ motionOn }: { motionOn: boolean }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!motionOn) return;
    const t = setInterval(() => setI((p) => (p + 1) % GREETINGS.length), 1700);
    return () => clearInterval(t);
  }, [motionOn]);
  const g = GREETINGS[i];
  return (
    <div className="rounded-[2px] border border-[#121212] bg-[#121212] text-[#EBE9E2] p-4 lg:p-5 lg:[@media(max-height:820px)]:p-3 shadow-[4px_4px_0_0_#059669]">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] lg:text-[11px] font-mono font-bold uppercase tracking-widest text-[#9C998F]">Speaks 7 Indian languages</span>
        <Languages className="w-4 h-4 text-[#059669] flex-shrink-0" />
      </div>
      <div className="h-12 lg:h-14 lg:[@media(max-height:820px)]:h-10 flex items-center overflow-hidden [perspective:400px]">
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={g.lang}
            className="block text-3xl lg:text-4xl lg:[@media(max-height:820px)]:text-3xl font-medium leading-none"
            initial={{ rotateX: -90, opacity: 0 }}
            animate={{ rotateX: 0, opacity: 1 }}
            exit={{ rotateX: 90, opacity: 0 }}
            transition={{ duration: 0.3 }}
          >
            {g.text}
          </motion.span>
        </AnimatePresence>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-mono text-[#EBE9E2]">{g.lang}</span>
        <span className="flex gap-1" aria-hidden>
          {GREETINGS.map((x, k) => (
            <span key={x.lang} className={`h-1.5 rounded-full transition-all duration-300 ${k === i ? "w-4 bg-[#059669]" : "w-1.5 bg-[#4A4742]"}`} />
          ))}
        </span>
      </div>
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

function OutcomeFeed({ motionOn }: { motionOn: boolean }) {
  const [n, setN] = useState(3);
  useEffect(() => {
    if (!motionOn) return;
    const t = setInterval(() => setN((p) => p + 1), 2300);
    return () => clearInterval(t);
  }, [motionOn]);
  const L = OUTCOMES.length;
  const rows = [n - 1, n - 2, n - 3].map((k) => ({ key: k, ...OUTCOMES[((k % L) + L) % L] }));
  return (
    <div className="rounded-[2px] border border-[#CBC8BE] bg-[#EBE9E2] p-3.5 lg:p-4 lg:[@media(max-height:820px)]:p-3">
      <div className="flex items-center gap-2 mb-2.5">
        <span className="w-1.5 h-1.5 rounded-full bg-[#059669] animate-pulse" />
        <span className="text-[10px] lg:text-[11px] font-mono font-bold uppercase tracking-widest text-[#262523]">Example outcomes</span>
      </div>
      <ul className="space-y-1.5 h-[6.6rem] overflow-hidden">
        <AnimatePresence initial={false}>
          {rows.map((r, k) => {
            const Icon = r.icon;
            return (
              <motion.li
                key={r.key}
                layout
                initial={{ opacity: 0, y: -14, scale: 0.97 }}
                animate={{ opacity: k === 2 ? 0.55 : 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.15 } }}
                transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                className="flex items-center gap-2 rounded-[2px] bg-[#DFDCD4] border border-[#CBC8BE] px-2 py-1"
              >
                <span className="w-5 h-5 rounded-[2px] bg-[#121212] text-white flex items-center justify-center flex-shrink-0">
                  <Icon className="w-3 h-3" />
                </span>
                <span className="text-[11px] lg:text-xs text-[#121212] leading-tight truncate">{r.text}</span>
                <CheckCircle2 className="w-3.5 h-3.5 text-[#059669] ml-auto flex-shrink-0" />
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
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
  "Batch calls within TRAI calling hours",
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
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#EBE9E2] px-4 sm:px-6 lg:px-10 py-3.5 lg:py-4 lg:[@media(max-height:820px)]:py-2.5 border-b border-[#CBC8BE]">
        <div className="flex items-center gap-3">
          <span className="relative flex w-2.5 h-2.5">
            {motionOn && <span className="absolute inset-0 rounded-full bg-[#059669] opacity-60 animate-ping" />}
            <span className="relative w-2.5 h-2.5 rounded-full bg-[#121212]" />
          </span>
          <span className="text-sm lg:text-base font-bold text-[#121212] font-mono tracking-wider">
            HOW A CALL FLOWS
          </span>
          <span className="text-xs font-bold font-mono text-[#121212] bg-[#DFDCD4] px-2.5 py-0.5 rounded-[2px] border border-[#CBC8BE]">
            LIVE
          </span>
          {/* Step dots: which part is in focus; click to jump */}
          <span className="hidden sm:flex items-center gap-1.5 ml-2">
            {nodes.map((n, k) => (
              <button
                key={n.id}
                type="button"
                onClick={() => select(k)}
                aria-label={`Show ${n.title}`}
                className={`h-1.5 rounded-full transition-all duration-300 cursor-pointer ${k === selectedNode ? "w-6 bg-[#121212]" : "w-1.5 bg-[#CBC8BE] hover:bg-[#9C998F]"}`}
              />
            ))}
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
        <div className="relative flex-1 flex flex-col w-full bg-[#EBE9E2] px-4 sm:px-6 lg:px-10 py-6 lg:py-8 lg:[@media(max-height:820px)]:py-4 lg:[@media(min-height:821px)_and_(max-height:950px)]:py-4 lg:[@media(min-height:1000px)]:py-8 overflow-hidden">

          {/* Drifting dot grid */}
          <motion.div
            aria-hidden
            className="absolute inset-0 pointer-events-none"
            style={{ backgroundImage: "radial-gradient(rgba(18,18,18,0.13) 1px, transparent 1px)", backgroundSize: "22px 22px" }}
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
              <div className="lg:[@media(max-height:820px)]:hidden">
                <LanguageCard motionOn={motionOn} />
              </div>
              <span className="text-[11px] lg:text-xs font-bold uppercase tracking-widest text-[#262523] font-mono block text-left">
                STAGE 01 · GATEWAY
              </span>

              <div
                ref={gatewayRef}
                onClick={() => select(3)}
                className={`p-4 lg:p-6 lg:[@media(min-height:1000px)]:p-9 rounded-[2px] border transition-all duration-300 cursor-pointer text-left hover:-translate-y-0.5 ${
                  selectedNode === 3
                    ? "bg-[#DFDCD4] border-[#121212] shadow-[4px_4px_0_0_#121212]"
                    : "bg-[#DFDCD4] border-[#CBC8BE] hover:bg-[#D5D1C7]"
                }`}
              >
                <div className="flex items-center gap-3 lg:gap-4 mb-3">
                  <div className="relative w-10 h-10 lg:w-14 lg:h-14 lg:[@media(min-height:1000px)]:w-16 lg:[@media(min-height:1000px)]:h-16 rounded-[2px] bg-[#EBE9E2] border border-[#CBC8BE] text-[#121212] flex items-center justify-center flex-shrink-0">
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
                    <h5 className="text-sm lg:text-lg lg:[@media(min-height:1000px)]:text-xl font-semibold text-[#121212] font-sans">Phone Network</h5>
                    <p className="text-xs lg:text-sm text-[#262523] font-mono">Your +91 number</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-2 border-t border-[#CBC8BE] text-[11px] lg:text-xs font-mono font-medium text-[#121212]">
                  <Radio className="w-3.5 h-3.5 text-[#121212] flex-shrink-0" />
                  <span>Bi-Directional Audio Stream</span>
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
              <span className="text-[11px] lg:text-xs font-bold uppercase tracking-widest text-[#121212] font-mono block mb-3">
                STAGE 02 · NATIVE VOICE ENGINE
              </span>

              <motion.div
                ref={hubRef}
                whileHover={{ scale: 1.01 }}
                onClick={() => select(0)}
                className={`relative overflow-hidden w-full p-6 lg:p-10 lg:[@media(max-height:820px)]:p-5 lg:[@media(min-height:821px)_and_(max-height:950px)]:p-6 lg:[@media(min-height:1000px)]:p-12 rounded-[2px] border text-center cursor-pointer transition-colors duration-300 ${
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
                {/* Scan line */}
                {motionOn && (
                  <motion.span
                    aria-hidden
                    className="absolute left-0 right-0 h-10 pointer-events-none"
                    style={{ background: "linear-gradient(to bottom, rgba(5,150,105,0), rgba(5,150,105,0.10), rgba(5,150,105,0))" }}
                    animate={{ top: ["-10%", "100%"] }}
                    transition={{ duration: 3.2, repeat: Infinity, ease: "linear" }}
                  />
                )}

                <div className="relative w-20 h-20 lg:w-32 lg:h-32 lg:[@media(max-height:820px)]:w-20 lg:[@media(max-height:820px)]:h-20 lg:[@media(min-height:1000px)]:w-36 lg:[@media(min-height:1000px)]:h-36 lg:[@media(min-height:821px)_and_(max-height:950px)]:w-24 lg:[@media(min-height:821px)_and_(max-height:950px)]:h-24 mx-auto mb-2 flex items-center justify-center">
                  <VoiceOrb animate={motionOn} />
                </div>
                <h4 className="relative text-xl lg:text-3xl lg:[@media(min-height:1000px)]:text-4xl font-medium text-[#121212] font-sans">
                  Claritiy Voice AI
                </h4>
                <p className="relative text-xs lg:text-sm font-mono mt-1 text-[#262523]">
                  Real-Time Native Stream
                </p>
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
                  <RealtimeAudioWaveform active={motionOn} color="#121212" barsCount={36} heightClass="h-10 lg:h-16 lg:[@media(max-height:820px)]:h-10 lg:[@media(min-height:821px)_and_(max-height:950px)]:h-12 lg:[@media(min-height:1000px)]:h-24" barClass="w-[3px] lg:w-1" />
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
              <span className="text-[11px] lg:text-xs font-bold uppercase tracking-widest text-[#262523] font-mono block text-left">
                STAGE 03 · USPs & CAPABILITIES
              </span>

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

          {/* ── Active Node Telemetry Card Overlay ── */}
          <div className="mt-6 lg:mt-8 pt-5 lg:pt-6 lg:[@media(max-height:820px)]:mt-3 lg:[@media(max-height:820px)]:pt-3 lg:[@media(min-height:821px)_and_(max-height:950px)]:mt-4 lg:[@media(min-height:821px)_and_(max-height:950px)]:pt-3 border-t border-[#CBC8BE] text-left relative z-10 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-5 lg:[@media(max-height:820px)]:grid-cols-1">
            <div className="relative overflow-hidden rounded-[2px] border border-[#CBC8BE] bg-[#DFDCD4]">
              <AnimatePresence mode="wait">
                <motion.div
                  key={selectedNode}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.25 }}
                  className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 lg:p-6 lg:[@media(max-height:820px)]:p-4 lg:[@media(min-height:821px)_and_(max-height:950px)]:p-4 lg:[@media(min-height:1000px)]:p-8"
                >
                  <div className="flex items-center gap-4 min-w-0 flex-1">
                    <motion.div
                      initial={{ rotate: -90, scale: 0.6 }}
                      animate={{ rotate: 0, scale: 1 }}
                      transition={{ type: "spring", stiffness: 260, damping: 18 }}
                      className="w-11 h-11 lg:w-14 lg:h-14 rounded-[2px] bg-[#121212] flex items-center justify-center flex-shrink-0 text-white"
                    >
                      <ActiveIcon className="w-5 h-5 lg:w-7 lg:h-7" strokeWidth={2} />
                    </motion.div>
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
                    <motion.div
                      className="text-left sm:text-right"
                      initial={{ opacity: 0, scale: 0.85 }}
                      animate={{ opacity: 1, scale: 1 }}
                      transition={{ duration: 0.3, delay: 0.08 }}
                    >
                      <span className="text-2xl lg:text-4xl font-bold text-[#121212] font-mono block leading-none">
                        {activeData.stats.primary}
                      </span>
                      <span className="text-xs lg:text-sm font-mono text-[#262523] block mt-1.5">
                        {activeData.stats.label}
                      </span>
                    </motion.div>
                  </div>
                </motion.div>
              </AnimatePresence>
              {/* Time until the next part comes into focus */}
              {isPlaying && motionOn && (
                <motion.span
                  key={`timer-${selectedNode}`}
                  aria-hidden
                  className="absolute left-0 bottom-0 h-[3px] bg-[#121212]"
                  initial={{ width: "0%" }}
                  animate={{ width: "100%" }}
                  transition={{ duration: 4, ease: "linear" }}
                />
              )}
            </div>
            <div className="hidden lg:block lg:[@media(max-height:820px)]:hidden">
              <OutcomeFeed motionOn={motionOn} />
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
