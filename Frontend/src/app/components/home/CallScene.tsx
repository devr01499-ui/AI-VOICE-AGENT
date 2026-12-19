import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { BookOpen, CalendarCheck, Check, FileText, MessageCircle, Phone, PhoneOutgoing, Sparkles } from "lucide-react";
import VoiceSphere from "./VoiceSphere";
import { DISPLAY } from "./ui";

// ── The hero's live-call scene ────────────────────────────────────────────────
// A short, looping example call that shows what the product does, without a word of explanation:
// a phone rings, the caller's voice flows into the AI, the AI turns to the tool it needs (calendar,
// your documents), answers in the caller's language, then books, confirms on WhatsApp and writes the
// summary. Two example calls take turns: one incoming in Hinglish, one outgoing in English.
// Everything shown is something the product does today; the business and caller are examples and
// the scene says so.

type NodeId = "calendar" | "docs" | "whatsapp" | "summary";
const NODES: { id: NodeId; icon: typeof Phone; label: string }[] = [
  { id: "calendar", icon: CalendarCheck, label: "Google Calendar" },
  { id: "docs", icon: BookOpen, label: "Your documents" },
  { id: "whatsapp", icon: MessageCircle, label: "WhatsApp" },
  { id: "summary", icon: FileText, label: "Call summary" },
];
const STAGES = ["Connects", "Listens", "Looks it up", "Replies", "Done"];

type Who = "caller" | "agent";
type Beat = { stage: number; d: number; ring?: boolean; speak?: Who; line?: number; target?: NodeId; chip?: string; done?: boolean; status: string };
type Scenario = { direction: "in" | "out"; who: string; number: string; lang: string; lines: { from: Who; text: string }[]; beats: Beat[]; result: { title: string; detail: string } };

const finish = (when: string): Beat[] => [
  { stage: 4, d: 1.7, target: "calendar", chip: `Booked · ${when}`, done: true, status: "Booking" },
  { stage: 4, d: 1.6, target: "whatsapp", chip: "Confirmation sent", done: true, status: "Confirming" },
  { stage: 4, d: 2.2, target: "summary", chip: "Summary saved", done: true, status: "Writing the summary" },
];

const SCENARIOS: Scenario[] = [
  {
    direction: "in", who: "New caller", number: "+91 98••• ••210", lang: "Hinglish",
    lines: [
      { from: "caller", text: "Hello, kal shaam ka appointment mil sakta hai?" },
      { from: "agent", text: "Haan ji, kal 6:30 baje slot khaali hai. Book kar doon?" },
      { from: "caller", text: "Haan, kar dijiye." },
    ],
    beats: [
      { stage: 0, d: 1.9, ring: true, status: "Picking up" },
      { stage: 1, d: 3.0, speak: "caller", line: 0, status: "Listening" },
      { stage: 2, d: 2.1, target: "calendar", chip: "6:30 pm is free", status: "Checking your calendar" },
      { stage: 3, d: 3.4, speak: "agent", line: 1, status: "Speaking Hinglish" },
      { stage: 3, d: 1.9, speak: "caller", line: 2, status: "Listening" },
      ...finish("tomorrow 6:30 pm"),
    ],
    result: { title: "Appointment booked", detail: "Tomorrow, 6:30 pm" },
  },
  {
    direction: "out", who: "Rahul", number: "+91 97••• ••482", lang: "English",
    lines: [
      { from: "agent", text: "Hi Rahul, this is Lotus Dental. Your check-up is due. Shall I book a visit?" },
      { from: "caller", text: "Does it include an X-ray?" },
      { from: "agent", text: "Yes, the X-ray is included. Does Saturday at 11 am work?" },
      { from: "caller", text: "Yes, book it." },
    ],
    beats: [
      { stage: 0, d: 1.9, ring: true, status: "Dialling" },
      { stage: 0, d: 3.4, speak: "agent", line: 0, status: "Speaking English" },
      { stage: 1, d: 2.4, speak: "caller", line: 1, status: "Listening" },
      { stage: 2, d: 2.1, target: "docs", chip: "Found in your price list", status: "Reading your documents" },
      { stage: 3, d: 3.2, speak: "agent", line: 2, status: "Speaking English" },
      { stage: 3, d: 1.7, speak: "caller", line: 3, status: "Listening" },
      ...finish("Sat 11 am"),
    ],
    result: { title: "Visit booked", detail: "Saturday, 11 am" },
  },
];

const ORANGE = "251,146,60";
const EMERALD = "52,211,153";
const FRONT_ANGLE = Math.PI * 0.32; // where the tool in use turns to: front, right of the sphere
const smooth = (x: number) => { const k = Math.min(1, Math.max(0, x)); return k * k * (3 - 2 * k); };

function Bubble({ from, text, animate, d }: { from: Who; text: string; animate: boolean; d: number }) {
  const words = text.split(" ");
  const per = Math.min(0.11, (d * 0.7) / words.length);
  const agent = from === "agent";
  return (
    <motion.div
      layout
      initial={animate ? { opacity: 0, y: 14, scale: 0.97 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -10, transition: { duration: 0.25 } }}
      transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
      className={`max-w-[88%] sm:max-w-[80%] rounded-2xl px-3 py-2 text-[12px] sm:text-[13px] leading-snug ${agent
        ? "self-end rounded-br-md bg-[#0A1F17]/95 border border-[#34D399]/25 text-white"
        : "self-start rounded-bl-md bg-[#14110D]/95 border border-[#FB923C]/30 text-white/90"}`}
    >
      <span className={`block text-[10px] uppercase tracking-[0.08em] mb-0.5 ${agent ? "text-[#6EE7B7]" : "text-[#FDBA74]"}`}>{agent ? "AI agent" : "Caller"}</span>
      {words.map((w, i) => (
        <motion.span key={i} initial={animate ? { opacity: 0 } : false} animate={{ opacity: 1 }} transition={{ delay: i * per, duration: 0.25 }}>
          {w}{i < words.length - 1 ? " " : ""}
        </motion.span>
      ))}
    </motion.div>
  );
}

export default function CallScene({ level }: { level: MutableRefObject<number> }) {
  const reduced = useReducedMotion();
  // Reduced motion shows one still moment: the first call, booked.
  const [pos, setPos] = useState({ scene: 0, beat: reduced ? 5 : 0 });
  const sc = SCENARIOS[pos.scene];
  const beat = sc.beats[pos.beat];

  const root = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLCanvasElement>(null);
  const front = useRef<HTMLCanvasElement>(null);
  const timer = useRef<HTMLSpanElement>(null);
  const nodeEls = useRef<(HTMLDivElement | null)[]>([]);
  const mix = useRef(0); // what the sphere hears: the real preview, or the scene's own agent voice

  useEffect(() => {
    const el = root.current, bc = back.current, fc = front.current;
    const gb = bc?.getContext("2d"), gf = fc?.getContext("2d");
    if (!el || !bc || !fc || !gb || !gf) return;

    let w = 0, h = 0, dpr = 1, anchor = { x: 0, y: 0 };
    const resize = () => {
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      w = el.clientWidth; h = el.clientHeight;
      for (const c of [bc, fc]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
      const cd = card.current;
      if (cd) anchor = { x: cd.offsetLeft + cd.offsetWidth * 0.94, y: cd.offsetTop + cd.offsetHeight * 0.66 };
      if (reduced) frame(0);
    };

    // Timeline position lives here; React hears about it only when the beat changes.
    const clock = { scene: 0, beat: reduced ? 5 : 0, tb: reduced ? 0.6 : 0, total: 0 };
    let base = 0.4, t = 0, visible = true;

    const frame = (dt: number) => {
      t += dt;
      const S = SCENARIOS[clock.scene];
      const B = S.beats[clock.beat];
      const p = clock.tb / B.d; // 0..1 through this beat
      const env = smooth(clock.tb / 0.3) * smooth((B.d - clock.tb) / 0.35);
      const syl = 0.55 + 0.45 * Math.abs(Math.sin(t * 7.1) * Math.sin(t * 3.3 + 1));

      // Sphere voice: the scene's agent talks through it; a real preview, when playing, wins.
      const synth = B.speak === "agent" ? 0.22 + 0.4 * syl * env : B.speak === "caller" ? 0.05 : B.target && !B.done ? 0.12 : 0.03;
      mix.current = Math.max(level.current ?? 0, synth);

      const cx = w * 0.5, cy = h * 0.4, Rs = w * 0.25;
      const rx = w * 0.44, ry = w * 0.1, tilt = -0.14;
      const cosT = Math.cos(tilt), sinT = Math.sin(tilt);
      const orbit = (a: number) => {
        const x = rx * Math.cos(a), y = ry * Math.sin(a);
        return { x: cx + x * cosT - y * sinT, y: cy + x * sinT + y * cosT, depth: Math.sin(a) };
      };

      // The orbit turns the tool in use to the front; otherwise it drifts.
      const ti = B.target ? NODES.findIndex((n) => n.id === B.target) : -1;
      if (ti >= 0) {
        let want = FRONT_ANGLE - ti * (Math.PI / 2);
        want += Math.round((base - want) / (Math.PI * 2)) * Math.PI * 2;
        base += (want - base) * (1 - Math.exp(-dt * 4));
      } else base += dt * 0.16;

      const pts = NODES.map((_, k) => orbit(base + k * (Math.PI / 2)));
      pts.forEach((q, k) => {
        const n = nodeEls.current[k];
        if (!n) return;
        const s = 0.78 + 0.22 * (q.depth + 1) / 2;
        n.style.transform = `translate(${q.x}px, ${q.y}px) translate(-50%, -50%) scale(${s.toFixed(3)})`;
        const f = (q.depth + 1) / 2;
        n.style.opacity = (0.12 + 0.88 * f * f).toFixed(3); // tools behind the sphere fade well back
        const z = q.depth > 0 ? "4" : "1";
        if (n.style.zIndex !== z) n.style.zIndex = z;
      });

      for (const [g, c] of [[gb, bc], [gf, fc]] as const) { g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, c.width, c.height); }

      // Orbit ring: back half under the sphere, front half over it.
      for (const [g, front] of [[gb, false], [gf, true]] as const) {
        g.beginPath();
        for (let i = 0; i <= 90; i++) {
          const a = front ? (i / 90) * Math.PI : Math.PI + (i / 90) * Math.PI;
          const q = orbit(a);
          if (i === 0) g.moveTo(q.x, q.y); else g.lineTo(q.x, q.y);
        }
        g.strokeStyle = `rgba(255,255,255,${front ? 0.16 : 0.07})`;
        g.lineWidth = 1;
        g.stroke();
      }

      // The line between the phone and the AI.
      const end = (() => {
        const dx = anchor.x - cx, dy = anchor.y - cy, L = Math.hypot(dx, dy) || 1;
        return { x: cx + (dx / L) * Rs * 0.92, y: cy + (dy / L) * Rs * 0.92 };
      })();
      const ctl = { x: (anchor.x + end.x) / 2 + (end.y - anchor.y) * 0.25, y: (anchor.y + end.y) / 2 - (end.x - anchor.x) * 0.25 };
      const at = (s: number) => {
        const u = 1 - s;
        return { x: u * u * anchor.x + 2 * u * s * ctl.x + s * s * end.x, y: u * u * anchor.y + 2 * u * s * ctl.y + s * s * end.y };
      };
      const norm = (s: number) => {
        const tx = 2 * (1 - s) * (ctl.x - anchor.x) + 2 * s * (end.x - ctl.x);
        const ty = 2 * (1 - s) * (ctl.y - anchor.y) + 2 * s * (end.y - ctl.y);
        const L = Math.hypot(tx, ty) || 1;
        return { x: -ty / L, y: tx / L };
      };
      gf.save();
      gf.setLineDash([3, 6]);
      gf.lineDashOffset = -t * (B.ring ? 30 : 8);
      gf.beginPath();
      for (let i = 0; i <= 40; i++) { const q = at(i / 40); if (i === 0) gf.moveTo(q.x, q.y); else gf.lineTo(q.x, q.y); }
      gf.strokeStyle = `rgba(255,255,255,${B.ring ? 0.18 + 0.12 * Math.sin(t * 8) : 0.13})`;
      gf.stroke();
      gf.restore();

      // A voice travelling along that line: orange from the caller, green from the AI.
      if (B.speak) {
        const toAi = B.speak === "caller";
        const col = toAi ? ORANGE : EMERALD;
        const amp = w * 0.028 * env * syl;
        gf.globalCompositeOperation = "lighter";
        [[1, 0.95, 0], [0.6, 0.5, 0.7], [0.35, 0.3, 1.4]].forEach(([k, a, ph]) => {
          gf.beginPath();
          for (let i = 0; i <= 70; i++) {
            const s = i / 70, q = at(s), n = norm(s);
            const off = amp * k * Math.pow(Math.sin(Math.PI * s), 0.8) * Math.sin(s * 30 - t * 16 * (toAi ? 1 : -1) + ph);
            if (i === 0) gf.moveTo(q.x + n.x * off, q.y + n.y * off); else gf.lineTo(q.x + n.x * off, q.y + n.y * off);
          }
          gf.strokeStyle = `rgba(${col},${a * env})`;
          gf.lineWidth = 1.6;
          gf.stroke();
        });
        for (let j = 0; j < 14; j++) {
          const s0 = (t * 0.55 + j / 14) % 1, s = toAi ? s0 : 1 - s0;
          const q = at(s), n = norm(s), jit = Math.sin(j * 12.9 + t * 3) * amp * 0.8;
          gf.fillStyle = `rgba(${col},${0.85 * env * Math.sin(Math.PI * s)})`;
          gf.beginPath(); gf.arc(q.x + n.x * jit, q.y + n.y * jit, 1.2 + (j % 3) * 0.6, 0, Math.PI * 2); gf.fill();
        }
        gf.globalCompositeOperation = "source-over";
      }

      // Thinking: two arcs spin round the sphere while it looks something up.
      if (B.target && !B.done) {
        gf.lineWidth = 2;
        gf.lineCap = "round";
        for (let k = 0; k < 2; k++) {
          const a0 = t * (k ? -2.4 : 3.1) + k * Math.PI;
          gf.beginPath();
          gf.arc(cx, cy, Rs * (1.16 + k * 0.08), a0, a0 + 1.1);
          gf.strokeStyle = `rgba(${k ? ORANGE : EMERALD},${0.75 * env})`;
          gf.stroke();
        }
        gf.lineCap = "butt";
      }

      // A beam from the AI to the tool it is using, with packets running along it.
      if (ti >= 0) {
        const q = pts[ti];
        const g = q.depth > 0 ? gf : gb;
        const be = smooth(clock.tb / 0.45) * (B.done ? smooth((B.d - clock.tb) / 0.3) : 1);
        const grad = g.createLinearGradient(cx, cy, q.x, q.y);
        grad.addColorStop(0, `rgba(${EMERALD},${0.05 * be})`);
        grad.addColorStop(1, `rgba(${ORANGE},${0.85 * be})`);
        g.strokeStyle = grad;
        g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(cx, cy); g.lineTo(q.x, q.y); g.stroke();
        for (let j = 0; j < 3; j++) {
          const s = (t * 1.3 + j / 3) % 1;
          g.fillStyle = `rgba(255,237,213,${be * Math.sin(Math.PI * s)})`;
          g.beginPath(); g.arc(cx + (q.x - cx) * s, cy + (q.y - cy) * s, 2, 0, Math.PI * 2); g.fill();
        }
        const halo = g.createRadialGradient(q.x, q.y, 0, q.x, q.y, 46);
        halo.addColorStop(0, `rgba(${ORANGE},${0.35 * be})`);
        halo.addColorStop(1, `rgba(${ORANGE},0)`);
        g.fillStyle = halo;
        g.fillRect(q.x - 46, q.y - 46, 92, 92);
      }

      // Call timer on the phone card, counted from pick-up.
      if (timer.current) {
        const sec = Math.max(0, Math.floor(clock.total - S.beats[0].d));
        timer.current.textContent = B.ring ? "" : ` · 0:${String(sec).padStart(2, "0")}`;
      }
      return p;
    };

    let raf = 0, last = 0;
    const tick = (now: number) => {
      // Real time even on a slow device (capped so a stalled frame cannot skip a whole beat).
      const dt = last ? Math.min(0.25, (now - last) / 1000) : 0.016;
      last = now;
      clock.tb += dt; clock.total += dt;
      let S = SCENARIOS[clock.scene];
      if (clock.tb >= S.beats[clock.beat].d) {
        clock.tb = 0;
        clock.beat++;
        if (clock.beat >= S.beats.length) { clock.beat = 0; clock.total = 0; clock.scene = (clock.scene + 1) % SCENARIOS.length; S = SCENARIOS[clock.scene]; }
        setPos({ scene: clock.scene, beat: clock.beat });
      }
      frame(dt);
      raf = requestAnimationFrame(tick);
    };
    const run = () => { cancelAnimationFrame(raf); if (visible && !document.hidden && !reduced) { last = 0; raf = requestAnimationFrame(tick); } };

    resize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(el);
    const io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(([e]) => { visible = e.isIntersecting; run(); }) : null;
    io?.observe(el);
    document.addEventListener("visibilitychange", run);
    if (reduced) frame(0); else run();
    return () => { cancelAnimationFrame(raf); ro?.disconnect(); io?.disconnect(); document.removeEventListener("visibilitychange", run); };
  }, [reduced, level]);

  // Captions: what has been said so far in this call, newest two.
  const said = sc.beats.slice(0, pos.beat + 1).filter((b) => b.speak !== undefined && b.line !== undefined).map((b) => b.line!);
  const shown = said.slice(-2);
  const speaking = beat.speak;
  const live = !beat.ring;

  return (
    <div ref={root} data-testid="call-scene" className="relative w-full aspect-[10/11] lg:aspect-square select-none">
      <style>{`@keyframes cvRing{0%,100%{transform:rotate(0)}25%{transform:rotate(-14deg)}75%{transform:rotate(14deg)}}@keyframes cvBar{0%,100%{transform:scaleY(.3)}50%{transform:scaleY(1)}}`}</style>
      <canvas ref={back} aria-hidden className="absolute inset-0 w-full h-full z-[1]" />
      <div className="absolute left-1/2 top-[40%] w-[68%] aspect-square -translate-x-1/2 -translate-y-1/2 z-[2]">
        <VoiceSphere level={mix} points={1500} />
      </div>
      <canvas ref={front} aria-hidden className="absolute inset-0 w-full h-full z-[3] pointer-events-none" />

      {/* Tools the agent uses, on an orbit round the AI. Placed every frame by the effect above. */}
      {NODES.map((n, k) => {
        const on = beat.target === n.id;
        return (
          <div key={n.id} ref={(e) => { nodeEls.current[k] = e; }} className="absolute left-0 top-0 will-change-transform" data-node={n.id}>
            <div className={`relative flex items-center gap-2 rounded-2xl border px-2 py-2 sm:pr-3 transition-colors duration-500 ${on ? "border-[#FB923C]/60 bg-[#1A120A]/95 shadow-[0_0_30px_-4px_rgba(251,146,60,0.7)]" : "border-white/10 bg-[#07100C]/95"}`}>
              <span className={`grid place-items-center w-7 h-7 rounded-xl ${on ? "bg-[#FB923C] text-[#1A0D02]" : "bg-white/[0.07] text-white/75"}`}><n.icon className="w-4 h-4" /></span>
              <span className="hidden sm:block text-[11px] text-white/80 whitespace-nowrap">{n.label}</span>
              <AnimatePresence>
                {on && beat.chip && (
                  <motion.span
                    key={beat.chip}
                    initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                    className="absolute left-1/2 top-full mt-1.5 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#FB923C] px-2.5 py-1 text-[11px] font-medium text-[#1A0D02] shadow-[0_8px_24px_-8px_rgba(251,146,60,0.9)]"
                  >
                    {beat.done && <Check className="inline w-3 h-3 mr-1 -mt-0.5" strokeWidth={3} />}{beat.chip}
                  </motion.span>
                )}
              </AnimatePresence>
            </div>
          </div>
        );
      })}

      {/* The phone: who is on the line, ringing, then live with a timer. */}
      <div ref={card} className="absolute left-0 top-[2%] z-[5] w-[47%] max-w-[230px]" style={{ perspective: 900 }}>
        <div className="rounded-2xl border border-white/10 bg-[#0B1310]/95 p-2.5 sm:p-3 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,255,255,0.08)] [transform:rotateY(14deg)_rotateX(6deg)] origin-left">
          <div className="flex items-center gap-2.5">
            <span className="relative grid place-items-center w-9 h-9 flex-shrink-0 rounded-full bg-gradient-to-br from-[#FDBA74] to-[#EA580C] text-[#1A0D02]">
              {beat.ring && !reduced && <><span className="absolute inset-0 rounded-full border border-[#FB923C] animate-ping" /><span className="absolute -inset-1.5 rounded-full border border-[#FB923C]/40 animate-ping [animation-delay:300ms]" /></>}
              {sc.direction === "in" ? <Phone className={`w-4 h-4 ${beat.ring && !reduced ? "animate-[cvRing_0.5s_ease-in-out_infinite]" : ""}`} fill="currentColor" /> : <PhoneOutgoing className="w-4 h-4" />}
            </span>
            <div className="min-w-0">
              <p className="text-[10px] sm:text-[11px] text-white/55 truncate">
                {beat.ring ? (sc.direction === "in" ? "Incoming call" : "Calling…") : "Live call"}
                <span ref={timer} className="tabular-nums" />
              </p>
              <p className="text-[12px] sm:text-[13px] text-white truncate">{sc.who}</p>
              <p className="hidden sm:block text-[10px] text-white/60 tabular-nums truncate">{sc.number}</p>
            </div>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className={`rounded-full px-2 py-0.5 text-[10px] transition-colors ${live ? "bg-[#F97316]/15 text-[#FDBA74]" : "bg-white/[0.06] text-white/60"}`}>{sc.lang}</span>
            <span aria-hidden className="flex items-end gap-[2px] h-3">
              {[0, 1, 2, 3, 4].map((i) => (
                <span key={i} className={`w-[3px] rounded-full bg-[#FB923C] origin-bottom ${speaking === "caller" && !reduced ? "animate-[cvBar_0.6s_ease-in-out_infinite]" : "scale-y-[0.25] opacity-40"}`} style={{ height: "100%", animationDelay: `${i * 90}ms` }} />
              ))}
            </span>
          </div>
        </div>
      </div>

      {/* What the AI is doing right now; at the end, what it got done. */}
      <div className="absolute right-0 top-[2%] z-[5] w-[47%] max-w-[230px]">
        <AnimatePresence mode="wait" initial={false}>
          {beat.done ? (
            <motion.div
              key={`done-${pos.scene}`}
              initial={{ opacity: 0, y: 10, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
              className="rounded-2xl border border-[#34D399]/30 bg-[#06130D]/95 p-2.5 sm:p-3 shadow-[0_20px_50px_-20px_rgba(52,211,153,0.6)]"
            >
              <div className="flex items-center gap-2.5">
                <span className="grid place-items-center w-9 h-9 flex-shrink-0 rounded-full bg-[#34D399] text-[#04110B]"><Check className="w-5 h-5" strokeWidth={3} /></span>
                <div className="min-w-0">
                  <p className={`text-[13px] sm:text-sm text-white truncate ${DISPLAY}`}>{sc.result.title}</p>
                  <p className="text-[11px] text-[#6EE7B7] truncate">{sc.result.detail}</p>
                </div>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="agent"
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="rounded-2xl border border-white/10 bg-[#07100C]/95 p-2.5 sm:p-3"
            >
              <div className="flex items-center gap-2.5">
                <span className="grid place-items-center w-9 h-9 flex-shrink-0 rounded-full bg-gradient-to-br from-[#6EE7B7] to-[#059669] text-[#04110B]"><Sparkles className="w-4 h-4" /></span>
                <div className="min-w-0">
                  <p className="text-[10px] sm:text-[11px] text-white/55">Your AI agent</p>
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.p key={beat.status} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.2 }} className="text-[12px] sm:text-[13px] leading-tight text-white line-clamp-2">
                      {beat.status}{reduced ? "" : "…"}
                    </motion.p>
                  </AnimatePresence>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Captions and the five steps of a call. */}
      <div className="absolute inset-x-0 bottom-0 z-[5]">
        <div className="flex flex-col gap-1.5 min-h-[104px] sm:min-h-[118px] justify-end" aria-live="off">
          <AnimatePresence initial={false}>
            {shown.map((li) => {
              const b = sc.beats.find((x) => x.line === li)!;
              return <Bubble key={`${pos.scene}-${li}`} from={sc.lines[li].from} text={sc.lines[li].text} animate={!reduced} d={b.d} />;
            })}
          </AnimatePresence>
        </div>
        <ol className="mt-3 grid grid-cols-5 gap-1" aria-label="Steps of the example call">
          {STAGES.map((s, k) => {
            const state = k < beat.stage ? "done" : k === beat.stage ? "now" : "next";
            return (
              <li key={s} className="min-w-0">
                <span className="block h-[3px] rounded-full bg-white/10 overflow-hidden">
                  <span className={`block h-full rounded-full transition-all duration-500 ${state === "done" ? "w-full bg-[#34D399]" : state === "now" ? "w-full bg-gradient-to-r from-[#34D399] to-[#FB923C]" : "w-0"}`} />
                </span>
                <span className={`mt-1.5 block truncate text-[10px] sm:text-[11px] transition-colors ${state === "now" ? "text-[#FDBA74]" : state === "done" ? "text-white/70" : "text-white/60"}`}>{s}</span>
              </li>
            );
          })}
        </ol>
        <p className="mt-1 text-right text-[11px] text-white/60">Example call · names and numbers are made up</p>
      </div>
    </div>
  );
}
