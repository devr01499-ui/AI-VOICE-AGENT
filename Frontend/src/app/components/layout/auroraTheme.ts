import { useEffect } from "react";
import type React from "react";

/**
 * "Aurora" look for the public website (2026-12-18). The public pages write their colours as
 * CSS variables whose fallback is the old beige palette, e.g. text-[color:var(--pa-ink,#121212)].
 * Setting AURORA_VARS on the public wrapper turns them dark; anywhere the variables are not set
 * (the dashboard's Billing tab reuses pages/Pricing.tsx) the page renders exactly as before.
 */
export const AURORA_VARS = {
  "--pa-ink": "#FFFFFF",
  "--pa-body": "rgba(255,255,255,0.72)",
  "--pa-mute": "rgba(255,255,255,0.52)",
  "--pa-faint": "rgba(255,255,255,0.38)",
  "--pa-accent": "#34D399",
  "--pa-card": "rgba(14,18,16,0.94)", // cards are nearly solid: the moving background passes behind them
  "--pa-card2": "rgba(20,24,22,0.95)",
  "--pa-card3": "rgba(28,31,29,0.96)",
  "--pa-page": "transparent",
  "--pa-panel": "rgba(23,26,24,0.95)",
  "--pa-menu": "#0A1410", // opaque: menus sit over page content
  "--pa-solid": "#FFFFFF",
  "--pa-on-solid": "#04110B",
  "--pa-on-solid-mute": "rgba(4,17,11,0.6)",
  "--pa-solid-hover": "#ECFDF5",
  "--pa-line": "rgba(255,255,255,0.09)",
  "--pa-line2": "rgba(255,255,255,0.2)",
  "--pa-inkline": "rgba(255,255,255,0.75)",
  "--pa-r-btn": "999px",
  "--pa-r-chip": "999px",
  "--pa-r-card": "18px",
  "--pa-r-input": "12px",
  // theme.css tokens: plain headings use --ink, links use --mint-primary; the light theme squares
  // every rounded-* corner to 2-4 px, these restore Tailwind's own radii.
  "--ink": "#FFFFFF",
  "--ink-muted": "rgba(255,255,255,0.55)",
  "--mint-primary": "#34D399",
  "--border-soft": "rgba(255,255,255,0.09)",
  "--border-fine": "rgba(255,255,255,0.09)",
  "--radius-sm": "0.25rem",
  "--radius-md": "0.375rem",
  "--radius-lg": "0.5rem",
  "--radius-xl": "0.75rem",
} as React.CSSProperties;

/** Headings in the display face (the home page sets its own); typewriter labels become sans (code stays monospace). */
export const AURORA_CSS = `
  .cv-aurora h1:not([class*="Clash"]), .cv-aurora h2:not([class*="Clash"]) { font-family: 'Clash Display', Inter, sans-serif; font-weight: 600; letter-spacing: -0.005em; }
  .cv-aurora h1:not([class*="Clash"]) *, .cv-aurora h2:not([class*="Clash"]) * { font-family: inherit; }
  .cv-aurora .font-mono:not(pre):not(code):not(kbd):not(pre *):not(code *) { font-family: Inter, system-ui, sans-serif; }
  .cv-aurora input, .cv-aurora textarea, .cv-aurora select { color-scheme: dark; }
  .cv-aurora .btn-primary { background: #FFFFFF; color: #04110B; border-color: #FFFFFF; border-radius: 999px; box-shadow: 0 12px 36px -14px rgba(249,115,22,0.7); }
  .cv-aurora .btn-primary:hover { background: #ECFDF5; border-color: #ECFDF5; }
  .cv-aurora .btn-secondary { color: #FFFFFF; border-color: rgba(255,255,255,0.2); border-radius: 999px; }
  .cv-aurora .btn-secondary:hover { border-color: rgba(255,255,255,0.5); background: rgba(255,255,255,0.06); }
  .cv-aurora .hatched-strip { height: 1px !important; border: 0; background: linear-gradient(90deg, transparent, rgba(52,211,153,0.45), rgba(249,115,22,0.45), transparent); }
`;

/**
 * index.html marks <html> with cv-dark-home on public addresses so the first-paint splash is dark.
 * Keep the mark while the public site is shown and drop it when the dashboard takes over, so the
 * dashboard's loading splash stays light.
 */
export function useDarkSplashMark() {
  useEffect(() => {
    document.documentElement.classList.add("cv-dark-home");
    return () => document.documentElement.classList.remove("cv-dark-home");
  }, []);
}

/** Renders nothing; mounts useDarkSplashMark inside the public site's tree. */
export function DarkSplashMark() {
  useDarkSplashMark();
  return null;
}
