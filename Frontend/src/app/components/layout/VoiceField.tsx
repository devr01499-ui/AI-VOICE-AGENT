import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";

/**
 * The moving background of the public website: three silk ribbons of thin sound-wave lines that drift
 * across the screen, twist slowly, and swell a little while the page scrolls. Small signal pulses run
 * along each ribbon. One fixed canvas for the whole site, so it costs the same on every page.
 *
 * Cheap on purpose: low pixel ratio (the lines are soft anyway), fewer lines on phones, stops while the
 * tab is hidden, and draws one still frame with reduced motion. Very low opacity, so text stays readable.
 *
 * `still`: one still frame, no movement and no scroll push. Used on the Product Guide, where people
 * read step by step and the moving waves distracted them (owner 2026-12-19).
 */
type Ribbon = { y: number; amp: number; width: number; f1: number; f2: number; f3: number; s1: number; s2: number; s3: number; phase: number; hue: [string, string]; alpha: number };

// Large soft lights that wander slowly behind the ribbons, so no screen of the page is flat black.
const GLOWS = [
  { c: "16,185,129", a: 0.13, x: 0.12, y: 0.18, r: 0.62, sx: 0.031, sy: 0.023, p: 0 },
  { c: "249,115,22", a: 0.085, x: 0.88, y: 0.78, r: 0.58, sx: 0.027, sy: 0.035, p: 2 },
  { c: "13,148,136", a: 0.09, x: 0.7, y: 0.22, r: 0.5, sx: 0.022, sy: 0.029, p: 4 },
];

const RIBBONS: Ribbon[] = [
  { y: 0.24, amp: 0.07, width: 0.09, f1: 1.6, f2: 3.1, f3: 1.1, s1: 0.16, s2: 0.11, s3: 0.07, phase: 0.0, hue: ["52,211,153", "45,212,191"], alpha: 0.16 },
  { y: 0.62, amp: 0.09, width: 0.12, f1: 1.2, f2: 2.4, f3: 0.8, s1: -0.12, s2: 0.09, s3: -0.05, phase: 2.1, hue: ["251,146,60", "52,211,153"], alpha: 0.13 },
  { y: 0.9, amp: 0.06, width: 0.08, f1: 2.0, f2: 3.6, f3: 1.4, s1: 0.1, s2: -0.14, s3: 0.06, phase: 4.2, hue: ["45,212,191", "251,146,60"], alpha: 0.11 },
];

export default function VoiceField({ className = "", still = false }: { className?: string; still?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion() || still;

  useEffect(() => {
    const cv = ref.current;
    const g = cv?.getContext("2d");
    if (!cv || !g) return;

    let w = 0, h = 0, dpr = 1, lines = 14, step = 14;
    const resize = () => {
      dpr = 1; // soft lines: full resolution would cost more and look the same
      w = window.innerWidth; h = window.innerHeight;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      lines = w < 640 ? 9 : 15;
      step = w < 640 ? 12 : 16;
      if (reduced) draw(0);
    };

    // Scroll gives the waves a gentle push: the phase follows the scroll position and the amplitude
    // rises with scroll speed, then settles.
    let lastY = window.scrollY, push = 0, scrollPhase = 0;
    const onScroll = () => {
      const y = window.scrollY;
      const dy = y - lastY;
      lastY = y;
      scrollPhase += dy * 0.0016;
      push = Math.min(1, push + Math.abs(dy) * 0.004);
    };

    const draw = (t: number) => {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const M = Math.max(w, h);
      for (const l of GLOWS) {
        const x = w * (l.x + 0.08 * Math.sin(t * l.sx * 6 + l.p));
        const y = h * (l.y + 0.08 * Math.cos(t * l.sy * 6 + l.p));
        const r = M * l.r;
        const grad = g.createRadialGradient(x, y, 0, x, y, r);
        grad.addColorStop(0, `rgba(${l.c},${l.a})`);
        grad.addColorStop(0.55, `rgba(${l.c},${l.a * 0.35})`);
        grad.addColorStop(1, `rgba(${l.c},0)`);
        g.fillStyle = grad;
        g.fillRect(0, 0, w, h);
      }
      g.globalCompositeOperation = "lighter";
      g.lineWidth = 1;
      const boost = 1 + push * 0.6;
      for (const r of RIBBONS) {
        const cy = h * r.y;
        const A = h * r.amp * boost;
        const W = h * r.width;
        const ph = r.phase + scrollPhase;
        const grad = g.createLinearGradient(0, 0, w, 0);
        grad.addColorStop(0, `rgba(${r.hue[0]},0)`);
        grad.addColorStop(0.25, `rgba(${r.hue[0]},${r.alpha})`);
        grad.addColorStop(0.7, `rgba(${r.hue[1]},${r.alpha})`);
        grad.addColorStop(1, `rgba(${r.hue[1]},0)`);
        g.strokeStyle = grad;
        const centre = (u: number) => cy + A * (Math.sin(u * r.f1 + t * r.s1 + ph) * 0.65 + Math.sin(u * r.f2 - t * r.s2 + ph * 1.7) * 0.35);
        const spread = (u: number) => W * Math.cos(u * r.f3 + t * r.s3 + ph * 0.5);
        for (let i = 0; i < lines; i++) {
          const k = i / (lines - 1) - 0.5; // -0.5 .. 0.5 across the ribbon
          g.beginPath();
          for (let x = -step; x <= w + step; x += step) {
            const u = (x / w) * Math.PI * 2;
            const y = centre(u) + k * spread(u) + Math.sin(u * 6 + t * 0.6 + i) * 2;
            if (x === -step) g.moveTo(x, y); else g.lineTo(x, y);
          }
          g.stroke();
        }
        // Two signal pulses ride along the middle of each ribbon.
        for (let p = 0; p < 2; p++) {
          const x = (((t * 0.045 + p * 0.5 + r.phase * 0.13) % 1) + 1) % 1 * (w + 200) - 100;
          const u = (x / w) * Math.PI * 2;
          const y = centre(u);
          const fade = Math.sin(Math.PI * Math.min(1, Math.max(0, x / w)));
          const glow = g.createRadialGradient(x, y, 0, x, y, 26);
          glow.addColorStop(0, `rgba(${r.hue[1]},${0.55 * fade})`);
          glow.addColorStop(1, `rgba(${r.hue[1]},0)`);
          g.fillStyle = glow;
          g.fillRect(x - 26, y - 26, 52, 52);
        }
      }
      g.globalCompositeOperation = "source-over";
    };

    resize();
    window.addEventListener("resize", resize);
    if (reduced) return () => window.removeEventListener("resize", resize);

    window.addEventListener("scroll", onScroll, { passive: true });
    // On a slow device (frames over about 22 ms) the field draws every other frame, leaving the time
    // to the page itself; the drift is slow enough that this does not show.
    let raf = 0, t = 0, last = performance.now(), avg = 0.016, n = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      t += dt;
      avg += (dt - avg) * 0.05;
      push *= 0.94;
      if (avg < 0.022 || (n++ & 1) === 0) draw(t);
      raf = requestAnimationFrame(frame);
    };
    const onVis = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); }
    };
    document.addEventListener("visibilitychange", onVis);
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [reduced]);

  return <canvas ref={ref} aria-hidden data-testid="voice-field" data-motion={reduced ? "still" : "moving"} className={`pointer-events-none fixed inset-0 block w-full h-full ${className}`} />;
}
