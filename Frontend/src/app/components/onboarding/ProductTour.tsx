import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, BookOpen, X } from "lucide-react";

/**
 * Short "next, next" dashboard tour (owner request 2026-12-05: "like CRMs, a short important tour
 * to use the platform"). Each step points at one sidebar item and says in one or two lines what it
 * is for, in the order a new customer goes live: agent -> knowledge -> plan -> own carrier account
 * (KYC is done with the carrier, owner 2026-12-18) -> number ->
 * calling -> batch -> results. It opens by itself once per user on this device and can be reopened
 * from the "Tour" button in the dashboard header. It only highlights; it never changes anything.
 */
export interface TourStep {
  /** Sidebar item to highlight (matches data-tour="nav-<id>"); none = centred card. */
  target?: string;
  title: string;
  body: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    title: "Welcome! A one-minute tour",
    body: "Here is where everything lives and the order to go live: build an agent, test it, pick a plan, connect your phone number, then start calling.",
  },
  {
    target: "agents",
    title: "1. Agents",
    body: "Create your AI agent from a template or your own prompt. In the editor, press Test Call to talk to it from your browser, and use Test Lab to try sample conversations.",
  },
  {
    target: "knowledge",
    title: "2. Knowledge Base",
    body: "Upload your FAQs, price lists or brochures and attach them to an agent, so it answers from your facts.",
  },
  {
    target: "billing",
    title: "3. Billing",
    body: "Choose a plan. Your minutes and plan features are added as soon as the payment is confirmed.",
  },
  {
    target: "numbers",
    title: "4. Phone Numbers: your carrier account",
    body: "Your number lives on your own carrier account. The Phone Numbers page shows how to open one, finish its online KYC and rent a +91 number.",
  },
  {
    target: "numbers",
    title: "5. Phone Numbers: choose your number",
    body: "Paste your carrier account's keys, then pick the number your agents answer and call from.",
  },
  {
    target: "calling",
    title: "6. Calling Config",
    body: "Choose which agent answers calls to your number, and the caller ID for outbound calls.",
  },
  {
    target: "batch",
    title: "7. Batch Call",
    body: "Upload a contact list (CSV) to call many people with one agent. Start campaigns within the legal calling hours for your contacts (9 AM to 9 PM IST for Indian numbers).",
  },
  {
    target: "calls",
    title: "8. Call History",
    body: "Every call with its transcript, recording (when enabled) and duration. Contacts holds your contact list.",
  },
  {
    target: "analytics",
    title: "9. Monitor and improve",
    body: "Analytics, Live Monitoring, AI Quality Assurance, Call Reports and Alerting show how your calls perform and what to fix.",
  },
  {
    title: "You're ready",
    body: "Start with Agents. You can reopen this tour any time from the Tour button at the top, or read the full step-by-step guide.",
  },
];

const seenKey = (userId?: string | null) => `cv_tour_seen_v1:${userId || "anon"}`;

export function hasSeenTour(userId?: string | null): boolean {
  try { return localStorage.getItem(seenKey(userId)) === "1"; } catch { return true; }
}

export function markTourSeen(userId?: string | null): void {
  try { localStorage.setItem(seenKey(userId), "1"); } catch { /* private mode: the tour may show again */ }
}

interface Rect { top: number; left: number; width: number; height: number }

const MOBILE_MAX = 767;
const CARD_W = 340;
const PAD = 6;

export function ProductTour({ open, userId, onClose, onOpenSidebar }: {
  open: boolean;
  userId?: string | null;
  onClose: () => void;
  /** Mobile: the sidebar is a drawer, so it is opened while a step points into it. */
  onOpenSidebar?: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [viewport, setViewport] = useState({ w: typeof window !== "undefined" ? window.innerWidth : 1440, h: typeof window !== "undefined" ? window.innerHeight : 900 });
  const nextRef = useRef<HTMLButtonElement>(null);
  const step = TOUR_STEPS[index];
  const last = index === TOUR_STEPS.length - 1;
  const mobile = viewport.w <= MOBILE_MAX;

  useEffect(() => { if (open) setIndex(0); }, [open]);

  const finish = useCallback(() => {
    markTourSeen(userId);
    onClose();
  }, [userId, onClose]);

  // Find the highlighted sidebar item (after the mobile drawer has slid in).
  useLayoutEffect(() => {
    if (!open) return;
    let cancelled = false;
    const measure = () => {
      if (cancelled) return;
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      const el = step.target ? document.querySelector<HTMLElement>(`[data-tour="nav-${step.target}"]`) : null;
      if (!el) { setRect(null); return; }
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      setRect(r.width > 0 && r.height > 0 ? { top: r.top, left: r.left, width: r.width, height: r.height } : null);
    };
    if (step.target && window.innerWidth <= MOBILE_MAX) onOpenSidebar?.();
    measure();
    const t = window.setTimeout(measure, 320); // drawer / sidebar width transition is 300 ms
    window.addEventListener("resize", measure);
    return () => { cancelled = true; window.clearTimeout(t); window.removeEventListener("resize", measure); };
  }, [open, index, step.target, onOpenSidebar]);

  useEffect(() => { if (open) nextRef.current?.focus(); }, [open, index]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); finish(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); setIndex((i) => Math.min(i + 1, TOUR_STEPS.length - 1)); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, finish]);

  if (!open) return null;

  // Card placement: beside the highlighted item on desktop; on phones a full-width card on the
  // half of the screen the item is not on; centred when there is nothing to point at.
  let cardStyle: React.CSSProperties;
  if (!rect) {
    cardStyle = { top: "50%", left: "50%", transform: "translate(-50%, -50%)", width: Math.min(CARD_W + 60, viewport.w - 24) };
  } else if (mobile) {
    const itemBelowMiddle = rect.top + rect.height / 2 > viewport.h / 2;
    cardStyle = itemBelowMiddle ? { top: 12, left: 12, right: 12 } : { bottom: 12, left: 12, right: 12 };
  } else {
    const left = Math.min(rect.left + rect.width + 16, viewport.w - CARD_W - 12);
    const top = Math.max(12, Math.min(rect.top - 24, viewport.h - 260));
    cardStyle = { top, left, width: CARD_W };
  }

  return (
    <div className="fixed inset-0 z-[80]" data-testid="product-tour">
      {/* Click guard + dim; the highlighted item is cut out by the spotlight's shadow. */}
      <div className={`absolute inset-0 ${rect ? "" : "bg-slate-900/60"}`} onClick={(e) => e.stopPropagation()} />
      {rect && (
        <div
          data-testid="tour-spotlight"
          className="absolute rounded-xl pointer-events-none ring-2 ring-indigo-400 transition-all duration-200"
          style={{
            top: rect.top - PAD,
            left: rect.left - PAD,
            width: rect.width + PAD * 2,
            height: rect.height + PAD * 2,
            boxShadow: "0 0 0 9999px rgba(15, 23, 42, 0.6)",
          }}
        />
      )}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        className="absolute bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 p-5 min-w-0"
        style={cardStyle}
      >
        <div className="flex items-start justify-between gap-3">
          <p className="text-[11px] font-bold tracking-wider text-indigo-600 dark:text-indigo-400" data-testid="tour-progress">
            STEP {index + 1} OF {TOUR_STEPS.length}
          </p>
          <button onClick={finish} className="p-1 -m-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200" aria-label="Close tour">
            <X className="w-4 h-4" />
          </button>
        </div>
        <h2 id="tour-title" className="mt-1 text-base font-bold break-words" style={{ fontFamily: "'Outfit', sans-serif" }}>{step.title}</h2>
        <p id="tour-body" className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300 break-words">{step.body}</p>
        {last && (
          <a href="/guide" target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">
            <BookOpen className="w-4 h-4" /> Open the full guide
          </a>
        )}
        <div className="mt-4 flex items-center justify-between gap-2">
          {index === 0 ? (
            <button onClick={finish} className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">Skip tour</button>
          ) : (
            <button onClick={() => setIndex(index - 1)} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">
              <ArrowLeft className="w-3.5 h-3.5" /> Back
            </button>
          )}
          <div className="flex items-center gap-1" aria-hidden="true">
            {TOUR_STEPS.map((_, i) => (
              <span key={i} className={`h-1.5 rounded-full transition-all ${i === index ? "w-4 bg-indigo-600" : "w-1.5 bg-slate-300 dark:bg-slate-600"}`} />
            ))}
          </div>
          <button
            ref={nextRef}
            onClick={() => (last ? finish() : setIndex(index + 1))}
            className="inline-flex items-center gap-1 px-4 py-2 rounded-xl text-xs font-bold bg-[var(--cv-primary)] text-white hover:bg-[var(--cv-primary-hover)]"
          >
            {last ? "Start building" : index === 0 ? "Show me" : "Next"} {!last && <ArrowRight className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
}
