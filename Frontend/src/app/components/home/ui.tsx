import type { ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";

/** Small label above a section heading. */
export function Eyebrow({ children, dark = false }: { children: ReactNode; dark?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-2 text-[11px] font-mono uppercase tracking-[0.18em] ${dark ? "text-[#A7F3D0]" : "text-[#4A473F]"}`}>
      <span className={`w-5 h-px ${dark ? "bg-[#34D399]" : "bg-[#121212]"}`} aria-hidden />
      {children}
    </span>
  );
}

/** Fades and lifts its content in once, when it first scrolls into view. Still with reduced motion. */
export function Reveal({ children, className = "", delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  const reduced = useReducedMotion();
  if (reduced) return <div className={className}>{children}</div>;
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 24 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -80px 0px" }}
      transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1], delay }}
    >
      {children}
    </motion.div>
  );
}

/** Centered or left heading block used by most sections. */
export function SectionHead({ eyebrow, title, intro, center = false, dark = false }: {
  eyebrow: string; title: ReactNode; intro?: ReactNode; center?: boolean; dark?: boolean;
}) {
  return (
    <Reveal className={`${center ? "text-center mx-auto" : ""} max-w-3xl mb-12 lg:mb-14`}>
      <Eyebrow dark={dark}>{eyebrow}</Eyebrow>
      <h2 className={`mt-4 text-4xl sm:text-5xl font-medium tracking-[-0.03em] leading-[1.05] ${dark ? "text-white" : "text-[#121212]"}`}>{title}</h2>
      {intro && <p className={`mt-5 text-base sm:text-lg leading-relaxed ${dark ? "text-white/65" : "text-[#4A473F]"}`}>{intro}</p>}
    </Reveal>
  );
}
