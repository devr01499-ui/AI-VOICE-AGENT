import { useEffect, useState } from 'react';
import { endSupportView, getSupportView } from '../../lib/supportView';

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });

/**
 * Small pill shown only in an owner support view (lib/supportView.ts): whose dashboard this is, when
 * the view ends, and Exit. It is the only thing that tells the owner this tab acts as a customer.
 * Customers never see it (their own sign-in has no support session).
 */
export default function SupportViewBar() {
  const [view] = useState(() => getSupportView());

  useEffect(() => {
    if (!view) return;
    const ms = new Date(view.expiresAt).getTime() - Date.now();
    const t = window.setTimeout(() => { void endSupportView('expired'); }, Math.max(0, ms));
    return () => window.clearTimeout(t);
  }, [view]);

  if (!view) return null;
  const name = view.customer.fullName || view.customer.email;
  return (
    <div
      role="region"
      aria-label="Support view"
      data-testid="support-view-bar"
      className="fixed bottom-3 left-1/2 -translate-x-1/2 z-[9999] max-w-[calc(100vw-1.5rem)] flex items-center gap-3 rounded-full bg-[#121212] text-white shadow-lg pl-4 pr-1.5 py-1.5 text-xs"
    >
      <span className="min-w-0 truncate">
        <strong className="font-semibold">Support view</strong>
        <span className="opacity-80"> · {name}</span>
        <span className="hidden sm:inline opacity-60"> ({view.customer.email}) · until {timeOf(view.expiresAt)}</span>
      </span>
      <button
        type="button"
        onClick={() => { void endSupportView('exit'); }}
        className="flex-shrink-0 rounded-full bg-white text-[#121212] font-semibold px-3 py-1 hover:bg-white/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
      >
        Exit
      </button>
    </div>
  );
}
