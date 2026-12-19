import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";

// ── Home design language ("Aurora") ──────────────────────────────────────────
// Deep green-black canvas, glass surfaces with soft light, emerald-to-saffron accents, Clash Display
// for headlines. Spans inside headings need the class too (the global base style sets every span to
// the body font).
// The trailing ! is needed: App.tsx sets "* { font-family: Inter }" in an unlayered style, which beats
// any normal Tailwind utility.
export const DISPLAY = "font-['Clash_Display',Inter,sans-serif]!";
// Nearly solid, so the moving page background passes behind the card and never through its text.
export const GLASS = "rounded-3xl border border-white/[0.08] bg-[rgba(12,17,15,0.94)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]";
export const ACCENT_TEXT = "bg-gradient-to-r from-[#6EE7B7] via-[#2DD4BF] to-[#FB923C] bg-clip-text text-transparent";
export const ORANGE_TEXT = "bg-gradient-to-r from-[#FDBA74] via-[#FB923C] to-[#F97316] bg-clip-text text-transparent";
export const BTN_PRIMARY = "group inline-flex items-center justify-center gap-2 rounded-full bg-white text-[#04110B] px-6 py-3.5 text-sm font-semibold shadow-[0_0_0_1px_rgba(255,255,255,0.2),0_14px_44px_-12px_rgba(249,115,22,0.75)] hover:bg-[#ECFDF5] transition-colors cursor-pointer";
export const BTN_GHOST = "inline-flex items-center justify-center gap-2 rounded-full border border-white/15 bg-white/[0.04] px-6 py-3.5 text-sm font-medium text-white hover:bg-white/[0.09] transition-colors cursor-pointer backdrop-blur";

/** True while the element is on screen (animations pause when it is not). */
export function useInView<T extends Element>(threshold = 0.15) {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, inView] as const;
}

/** Small glowing pill above a section heading. */
export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-xs font-medium text-[#A7F3D0]">
      <span className="w-1.5 h-1.5 rounded-full bg-[#FB923C] shadow-[0_0_10px_2px_rgba(249,115,22,0.7)]" aria-hidden />
      {children}
    </span>
  );
}

/** Fades and lifts its content once, when it first scrolls into view. (It used to animate a blur
 *  filter too: costly on phones, with dozens of cards on the home page.) */
export function Reveal({ children, className = "", delay = 0, id }: { children: ReactNode; className?: string; delay?: number; id?: string }) {
  const reduced = useReducedMotion();
  if (reduced) return <div id={id} className={className}>{children}</div>;
  return (
    <motion.div
      id={id}
      className={className}
      initial={{ opacity: 0, y: 28 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -80px 0px" }}
      transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay }}
    >
      {children}
    </motion.div>
  );
}

export function SectionHead({ eyebrow, title, intro, center = false, className = "" }: {
  eyebrow: string; title: ReactNode; intro?: ReactNode; center?: boolean; className?: string;
}) {
  return (
    <Reveal className={`${center ? "text-center mx-auto" : ""} max-w-3xl mb-12 lg:mb-16 ${className}`}>
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className={`mt-5 text-white text-[2.4rem] sm:text-6xl font-medium tracking-[-0.01em] leading-[1.04] ${DISPLAY}`}>{title}</h2>
      {intro && <p className={`mt-5 text-base sm:text-lg leading-relaxed text-white/60 ${center ? "mx-auto max-w-2xl" : ""}`}>{intro}</p>}
    </Reveal>
  );
}
