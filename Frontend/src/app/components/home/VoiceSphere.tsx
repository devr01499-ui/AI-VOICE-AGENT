import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";

/**
 * A sphere of light points that breathes slowly and swells with the voice that is playing.
 * Canvas 2D, about 1,400 points: cheap enough for phones. It stops drawing while off screen, and
 * draws a single still frame with reduced motion.
 */
export default function VoiceSphere({ level, className = "", points = 1400 }: {
  level?: React.MutableRefObject<number>; className?: string; points?: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const g = cv.getContext("2d");
    if (!g) return;

    // Points spread evenly over a sphere (Fibonacci lattice).
    const P: [number, number, number][] = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < points; i++) {
      const y = 1 - (i / (points - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const t = golden * i;
      P.push([Math.cos(t) * r, y, Math.sin(t) * r]);
    }

    // Emerald at the top, orange toward the bottom: each point gets one of BANDS colours.
    const BANDS = 8, ALPHAS = 6;
    const COLORS = Array.from({ length: BANDS }, (_, c) => {
      const m = (1 - (c + 0.5) / BANDS) * 0.85;
      return `${Math.round(52 + (251 - 52) * m)},${Math.round(211 + (146 - 211) * m)},${Math.round(153 + (60 - 153) * m)}`;
    });
    const band = P.map(([, y]) => Math.min(BANDS - 1, Math.floor(((y + 1) / 2) * BANDS)));
    const buckets: number[][] = Array.from({ length: BANDS * ALPHAS }, () => []);

    let w = 0, h = 0, dpr = 1;
    let redraw: (() => void) | null = null; // set once draw exists; a still frame must follow a resize
    const resize = () => {
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      const r = cv.getBoundingClientRect();
      w = r.width; h = r.height;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      redraw?.();
    };
    resize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(cv);

    let visible = true;
    const io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible && !reduced) loop(); }, { threshold: 0 }) : null;
    io?.observe(cv);

    let raf = 0, t = 0, energy = 0;
    const draw = () => {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const lv = level?.current ?? 0;
      energy += (lv - energy) * 0.18;
      const cx = w / 2, cy = h / 2;
      const R = Math.min(w, h) * 0.4 * (1 + energy * 0.12);

      // Glow behind the sphere, brighter while a voice plays.
      // It fades out inside the canvas, so no square edge shows.
      const glow = g.createRadialGradient(cx, cy, R * 0.1, cx, cy, Math.min(R * 1.6, Math.min(w, h) / 2));
      glow.addColorStop(0, `rgba(52,211,153,${0.20 + energy * 0.35})`);
      glow.addColorStop(0.5, `rgba(16,185,129,${0.06 + energy * 0.12})`);
      glow.addColorStop(1, "rgba(16,185,129,0)");
      g.fillStyle = glow;
      g.fillRect(0, 0, w, h);

      const ay = t * 0.18, ax = 0.42 + Math.sin(t * 0.13) * 0.08;
      const cosY = Math.cos(ay), sinY = Math.sin(ay), cosX = Math.cos(ax), sinX = Math.sin(ax);
      const amp = 0.035 + energy * 0.32;
      // Points are grouped by colour band and brightness, so each group is one fill (about 48 fills a
      // frame instead of one colour change per point).
      for (const b of buckets) b.length = 0;
      for (let i = 0; i < P.length; i++) {
        const [x0, y0, z0] = P[i];
        // Ripples across the surface; they grow with the voice.
        const n = Math.sin(x0 * 4.1 + t * 1.7) * Math.sin(y0 * 3.7 - t * 1.3) + Math.sin(z0 * 5.3 + t * 2.1) * 0.6;
        const d = 1 + amp * n;
        const x1 = x0 * cosY + z0 * sinY, z1 = -x0 * sinY + z0 * cosY;
        const y2 = y0 * cosX - z1 * sinX, z2 = y0 * sinX + z1 * cosX;
        const depth = (z2 + 1) / 2; // 0 back .. 1 front
        const persp = 1 / (1.9 - z2 * 0.55);
        const px = cx + x1 * d * R * persp * 1.25;
        const py = cy + y2 * d * R * persp * 1.25;
        const sz = 0.7 + depth * 1.9 + energy * depth * 1.4;
        const a = Math.min(ALPHAS - 1, Math.floor(depth * ALPHAS));
        buckets[band[i] * ALPHAS + a].push(px - sz / 2, py - sz / 2, sz);
      }
      for (let c = 0; c < BANDS; c++) for (let a = 0; a < ALPHAS; a++) {
        const b = buckets[c * ALPHAS + a];
        if (!b.length) continue;
        g.fillStyle = `rgba(${COLORS[c]},${(0.15 + ((a + 0.5) / ALPHAS) * 0.8).toFixed(3)})`;
        for (let j = 0; j < b.length; j += 3) g.fillRect(b[j], b[j + 1], b[j + 2], b[j + 2]);
      }
    };
    const loop = () => {
      cancelAnimationFrame(raf);
      const step = () => {
        if (!visible) return;
        t += 0.016;
        draw();
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };
    if (reduced) { redraw = draw; draw(); } else loop();
    return () => { cancelAnimationFrame(raf); ro?.disconnect(); io?.disconnect(); };
  }, [reduced, points, level]);

  return <canvas ref={canvas} className={`block w-full h-full ${className}`} aria-hidden data-testid="voice-sphere" />;
}
