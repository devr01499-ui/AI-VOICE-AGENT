/**
 * The Claritiy Voice mark: the angled "C" with a sound wave from the brand logo (public/logo.png),
 * drawn as SVG so it is sharp at any size and has no white box behind it on dark pages. The name is
 * always written next to it as text ("Claritiy Voice"), so the mark has no wordmark and is hidden
 * from screen readers (they read the name once, from the text).
 */
import { useId } from "react";

const BARS = [3, 6, 10, 15, 20, 13, 8, 17, 11, 6, 3];

export default function BrandMark({ className = "h-7 w-auto" }: { className?: string }) {
  const uid = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 44 32" className={className} aria-hidden="true" focusable="false" data-testid="brand-mark">
      <defs>
        <linearGradient id={`cv-mark-c-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7C3AED" />
          <stop offset="1" stopColor="#2563EB" />
        </linearGradient>
        <linearGradient id={`cv-mark-wave-${uid}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#22D3EE" />
          <stop offset="1" stopColor="#38BDF8" />
        </linearGradient>
      </defs>
      <path d="M17 2.5H9L2.5 9v14L9 29.5h8v-5.6h-6.2l-2.7-2.7V10.8l2.7-2.7H17z" fill={`url(#cv-mark-c-${uid})`} />
      <g fill={`url(#cv-mark-wave-${uid})`}>
        {BARS.map((h, i) => (
          <rect key={i} x={14 + i * 2.7} y={16 - h / 2} width={1.5} height={h} rx={0.75} />
        ))}
      </g>
    </svg>
  );
}
