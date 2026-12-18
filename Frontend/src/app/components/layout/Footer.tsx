import type React from "react";
import { ArrowRight, ArrowUpRight, Check, Globe2, Mail, MessageCircle } from "lucide-react";
import { pathForPage, type Page as RoutePage } from "../../lib/routes";

type Page =
  | "home"
  | "solutions"
  | "how-it-works"
  | "voices"
  | "pricing"
  | "blog"
  | "blog-rto"
  | "blog-healthcare"
  | "blog-fintech"
  | "docs"
  | "privacy"
  | "terms"
  | "security"
  | "dashboard"
  | "industries"
  | "use-cases"
  | "faq"
  | "guide"
  | "contact"
  | "voice-ai-index"
  | "ai-voice-agent-software"
  | "compare"
  | "content";

interface FooterProps {
  setPage: (p: Page, extraId?: string) => void;
  /** The home page ends with its own call to action, so it hides this one (no two in a row). */
  hideCta?: boolean;
  /** The Product Guide link shows only to signed-in users (account holders only, owner 2026-12-18). */
  signedIn?: boolean;
}

// One link: [label, page, extra id]. Every footer item is a real link (crawlable, opens in a new
// tab) that navigates inside the app on a normal click.
type Item = [string, Page, string?];

const SOLUTIONS: Item[] = [
  ["E-Commerce COD & RTO", "use-cases", "ecommerce"],
  ["Healthcare Clinic Intake", "use-cases", "healthcare"],
  ["BFSI & EMI Collections", "use-cases", "finance"],
  ["Real Estate Speed-to-Lead", "use-cases", "realestate"],
  ["Home Services Dispatch", "use-cases", "logistics"],
  ["BPO & Overflow Deflection", "use-cases", "bpo"],
];
const TEMPLATES: Item[] = [
  ["Front Desk Receptionist", "use-cases", "healthcare"],
  ["Dental Clinic Scheduler", "blog-healthcare"],
  ["B2B Lead Qualifier (SDR)", "use-cases", "saas"],
  ["Win-Back & Reactivation", "use-cases", "ecommerce"],
  ["EMI Pre-Due & Overdue", "blog-fintech"],
  ["After-Hours P1 Triage", "use-cases", "saas"],
];
const PRODUCT: Item[] = [
  ["How a Call Works", "how-it-works"],
  ["HD Voices & 7 Languages", "voices"],
  ["Pricing (plans from ₹3,799)", "pricing"],
  ["Developer API & Webhooks", "docs"],
  ["Product Guide (Dashboard How-To)", "guide"],
  ["FAQ", "faq"],
  ["Compare platforms", "compare"],
];
// Search landing pages (data/contentPages.json) are linked from every page of the site.
const LEARN: Item[] = [
  ["AI Voice Agent Software", "ai-voice-agent-software"],
  ["AI Receptionist", "content", "ai-receptionist"],
  ["AI Telecaller", "content", "ai-telecaller"],
  ["Hindi AI Voice Agent", "content", "hindi-ai-voice-agent"],
  ["Conversational IVR Alternative", "content", "conversational-ivr"],
  ["AI Voice Agent Cost in India", "content", "blog/ai-voice-agent-cost-india"],
  ["Voice AI Index (Knowledge)", "voice-ai-index"],
  ["Blog & Guides", "blog"],
];
const LANGUAGES = ["English", "हिन्दी", "বাংলা", "ಕನ್ನಡ", "മലയാളം", "ગુજરાતી", "தமிழ்"];
// Each is how the product works today (docs/COMPLIANCE_NOTES.md).
const TRUST = ["TLS encrypted", "Signed webhooks", "Recording off by default", "Opt-out list enforced"];

const DISPLAY = "font-['Clash_Display',Inter,sans-serif]!";

// A short voice clip drawn as a line: quiet, a phrase, a pause, a longer phrase. Built once.
const WAVE = (() => {
  const W = 1440, mid = 30, pts: string[] = [];
  const env = (x: number) => {
    const bump = (c: number, w: number, a: number) => a * Math.exp(-(((x - c) / w) ** 2));
    return 0.6 + bump(300, 120, 14) + bump(560, 60, 8) + bump(880, 160, 20) + bump(1180, 80, 10);
  };
  for (let x = 0; x <= W; x += 4) {
    const y = mid + Math.sin(x * 0.11) * Math.sin(x * 0.023 + 1) * env(x);
    pts.push(`${x === 0 ? "M" : "L"}${x},${y.toFixed(1)}`);
  }
  return pts.join(" ");
})();

function Column({ title, items, render }: { title: string; items: Item[]; render: (i: Item) => React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/45">{title}</p>
      <ul className="mt-4 space-y-2.5 text-sm">{items.map((i) => <li key={i[0] + (i[2] ?? "")}>{render(i)}</li>)}</ul>
    </div>
  );
}

export default function Footer({ setPage, hideCta = false, signedIn = false }: FooterProps) {
  const hrefFor = (p: Page, extraId?: string) => pathForPage(p as RoutePage, extraId);
  const go = (e: React.MouseEvent<HTMLAnchorElement>, p: Page, extraId?: string) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setPage(p, extraId);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const link = ([label, p, id]: Item) => (
    <a href={hrefFor(p, id)} onClick={(e) => go(e, p, id)} className="group inline-flex items-center gap-1 text-white/65 hover:text-white transition-colors">
      {label}
      <ArrowUpRight aria-hidden className="w-3 h-3 opacity-0 -translate-x-1 group-hover:opacity-60 group-hover:translate-x-0 transition-all" />
    </a>
  );

  return (
    <footer className="relative z-10 overflow-hidden bg-[#050807] text-white/65 font-sans">
      <style>{`
        @keyframes cvFooterPulse { from { stroke-dashoffset: 0 } to { stroke-dashoffset: -1640 } }
        .cv-footer-pulse { stroke-dasharray: 220 1420; animation: cvFooterPulse 7s linear infinite; }
        @media (prefers-reduced-motion: reduce) { .cv-footer-pulse { animation: none; stroke-dasharray: none; opacity: .35 } }
      `}</style>

      {/* Top edge: a voice waveform with a pulse of light running along it. */}
      <div aria-hidden className="relative h-[60px]">
        <svg className="absolute inset-0 w-full h-full" viewBox="0 0 1440 60" preserveAspectRatio="none">
          <defs>
            <linearGradient id="cvFooterLine" x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="#34D399" stopOpacity="0" />
              <stop offset="0.2" stopColor="#34D399" />
              <stop offset="0.6" stopColor="#2DD4BF" />
              <stop offset="0.85" stopColor="#FB923C" />
              <stop offset="1" stopColor="#FB923C" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={WAVE} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <path d={WAVE} fill="none" stroke="url(#cvFooterLine)" strokeWidth="1.6" vectorEffect="non-scaling-stroke" className="cv-footer-pulse" />
        </svg>
        <div className="absolute inset-x-0 top-1/2 h-40 -translate-y-1/2 bg-[radial-gradient(40%_50%_at_50%_50%,rgba(16,185,129,0.12),transparent_70%)]" />
      </div>

      <div className="relative max-w-7xl mx-auto px-5 sm:px-6 lg:px-8 pt-10 pb-8">
        {/* Call to action (other pages; the home page ends with its own). */}
        {!hideCta && (
          <div className="relative mb-16 rounded-[28px] p-px bg-gradient-to-r from-[#34D399]/50 via-white/10 to-[#FB923C]/50">
            <div className="relative overflow-hidden rounded-[27px] bg-[#08110D] px-6 py-8 sm:px-10 sm:py-10 flex flex-col lg:flex-row lg:items-center justify-between gap-8">
              <div aria-hidden className="absolute -top-24 -right-20 w-80 h-80 rounded-full bg-[#F97316]/15 blur-[90px]" />
              <div aria-hidden className="absolute -bottom-28 -left-16 w-80 h-80 rounded-full bg-[#10B981]/15 blur-[90px]" />
              <div className="relative max-w-2xl">
                <p className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-xs text-white/70">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#FB923C]" /> Start free · no card needed to build
                </p>
                <h3 className={`mt-4 text-2xl sm:text-3xl lg:text-[2.1rem] leading-tight text-white ${DISPLAY}`}>Ready to put your phone calls on autopilot?</h3>
                <p className="mt-3 text-sm sm:text-base leading-relaxed text-white/65">
                  Pick a template for your clinic, store, lending desk or front office, adjust it in plain words, and chat with it before you pay anything. Real phone calls start with a plan from ₹3,799.
                </p>
              </div>
              <div className="relative flex flex-col sm:flex-row gap-3 lg:flex-shrink-0">
                <button type="button" onClick={() => { setPage("dashboard"); window.scrollTo({ top: 0, behavior: "smooth" }); }} className="group inline-flex items-center justify-center gap-2 rounded-full bg-white px-6 py-3.5 text-sm font-semibold text-[#04110B] shadow-[0_14px_44px_-12px_rgba(249,115,22,0.75)] hover:bg-[#ECFDF5] transition-colors">
                  Create a free account <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                </button>
                <a href={hrefFor("contact")} onClick={(e) => go(e, "contact")} className="inline-flex items-center justify-center rounded-full border border-white/15 bg-white/[0.04] px-6 py-3.5 text-sm font-medium text-white hover:bg-white/[0.09] transition-colors">
                  Talk to our team
                </a>
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-8">
          {/* Brand, languages and how to reach us. */}
          <div className="lg:col-span-4 space-y-6">
            <a href="/" onClick={(e) => go(e, "home")} className="inline-flex items-center gap-3">
              <img src="/logo-sm.webp" width={162} height={108} loading="lazy" alt="Claritiy Voice Logo" className="h-9 w-auto object-contain rounded-lg" />
              <span className={`text-xl text-white ${DISPLAY}`}>Claritiy <span className="text-white/55">Voice</span></span>
            </a>
            <p className="text-sm leading-relaxed max-w-sm">
              AI voice agents that answer and place phone calls for Indian businesses: appointment booking, COD order confirmation, payment reminders and customer support, on your own +91 number.
            </p>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/45">7 Indian languages, plus Hinglish</p>
              <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Languages">
                {LANGUAGES.map((l) => <li key={l} className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-xs text-white/75">{l}</li>)}
              </ul>
            </div>
            <div className="flex flex-wrap gap-2">
              <a href="https://wa.me/919707337259?text=Hello%20Claritiy%20Voice%20Team%2C%20I%20would%20like%20to%20learn%20more%20about%20enterprise%20voice%20agents" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs text-white/80 hover:bg-white/[0.08] hover:text-white transition-colors">
                <MessageCircle className="w-3.5 h-3.5 text-[#34D399]" /> WhatsApp Enterprise
              </a>
              <a href={hrefFor("contact")} onClick={(e) => go(e, "contact")} className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs text-white/80 hover:bg-white/[0.08] hover:text-white transition-colors">
                <Mail className="w-3.5 h-3.5 text-[#FB923C]" /> Contact Sales Desk
              </a>
              <a href="https://www.linkedin.com/company/claritiy/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs text-white/80 hover:bg-white/[0.08] hover:text-white transition-colors">
                <Globe2 className="w-3.5 h-3.5 text-[#2DD4BF]" /> LinkedIn Updates
              </a>
            </div>
            <p className="text-xs text-white/50">Support: Mon – Sat, 9:00 AM – 8:00 PM IST</p>
          </div>

          <nav aria-label="Footer" className="lg:col-span-8 grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-10">
            <Column title="Client Solutions" items={SOLUTIONS} render={link} />
            <Column title="Agent Templates" items={TEMPLATES} render={link} />
            <Column title="Product" items={signedIn ? PRODUCT : PRODUCT.filter(([, p]) => p !== "guide")} render={link} />
            <Column title="Learn" items={LEARN} render={link} />
          </nav>
        </div>

        {/* What is true of every call, then the legal line. */}
        <ul className="mt-14 flex flex-wrap gap-x-6 gap-y-2 border-t border-white/[0.08] pt-6 text-xs text-white/60" aria-label="How calls are protected">
          {TRUST.map((t) => <li key={t} className="inline-flex items-center gap-1.5"><Check className="w-3.5 h-3.5 text-[#34D399]" strokeWidth={2.5} />{t}</li>)}
        </ul>
        <div className="mt-6 flex flex-col md:flex-row md:items-center justify-between gap-4 text-xs text-white/50">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <p>&copy; 2026 Claritiy Voice. All rights reserved.</p>
            <a href={hrefFor("privacy")} onClick={(e) => go(e, "privacy")} className="hover:text-white transition-colors">Privacy Policy</a>
            <a href={hrefFor("terms")} onClick={(e) => go(e, "terms")} className="hover:text-white transition-colors">Terms of Use</a>
            <a href={hrefFor("security")} onClick={(e) => go(e, "security")} className="hover:text-white transition-colors">Security Architecture</a>
          </div>
          <span className="self-start md:self-auto rounded-full border border-[#FB923C]/30 bg-[#F97316]/10 px-3 py-1 text-[#FDBA74]">Plans from ₹3,799 · 750 minutes</span>
        </div>
        <p className="mt-5 text-[11px] leading-relaxed text-white/40 max-w-3xl">
          You decide how your agent introduces itself. We recommend that every agent tells callers they are speaking with an AI assistant; for many uses the law requires it.
        </p>
      </div>

      {/* The name, large and quiet, as the last thing on the page. */}
      <div aria-hidden className="relative select-none pointer-events-none -mt-2 overflow-hidden">
        <p
          className={`text-center whitespace-nowrap leading-[0.78] tracking-[-0.02em] bg-clip-text text-transparent ${DISPLAY}`}
          style={{ fontSize: "min(15vw, 230px)", backgroundImage: "linear-gradient(180deg, rgba(255,255,255,0.12), rgba(255,255,255,0.02) 85%), linear-gradient(90deg, rgba(52,211,153,0.16), rgba(45,212,191,0.06), rgba(251,146,60,0.16))" }}
        >
          Claritiy Voice
        </p>
      </div>
    </footer>
  );
}
