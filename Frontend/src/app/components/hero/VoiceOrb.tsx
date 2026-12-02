import { motion } from "motion/react";

// ── Voice orb ────────────────────────────────────────────────────────────────
// Emerald core, gold orbit, emerald ripples, drawn with CSS and motion. It replaces a hand-written
// lottie file that never rendered (its layers and keyframes are incomplete, so the player drew
// nothing and left an empty space). Fills its parent; pass animate={false} to hold it still
// (off screen or reduced motion).
export default function VoiceOrb({ animate = true }: { animate?: boolean }) {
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
