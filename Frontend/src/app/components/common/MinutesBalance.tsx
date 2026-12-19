import { Clock, Plus } from 'lucide-react';

/**
 * U4 (docs/COMPETITOR_GAP_BOLNA.md 9.3): calling minutes left and "Add minutes" in the dashboard top
 * bar on every page. The number is the server's balance (profile.callingBalanceMinutes, kept in step
 * with every call by MinutesService); the browser only shows it. Under 100 minutes it turns amber
 * (the same rule as Settings), at 0 red.
 */
export function MinutesBalance({ minutes, onAddMinutes }: { minutes: number | null | undefined; onAddMinutes: () => void }) {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return null;
  const left = Math.max(0, Math.floor(minutes));
  const tone = left === 0
    ? 'text-rose-700 bg-rose-50 border-rose-200'
    : left < 100
      ? 'text-amber-800 bg-amber-50 border-amber-200'
      : 'text-[var(--nm-text)] bg-white border-slate-200';
  const label = `${left.toLocaleString('en-IN')} ${left === 1 ? 'minute' : 'minutes'} left`;
  return (
    <div className="flex items-center gap-2" data-testid="topbar-minutes">
      <button
        type="button"
        onClick={onAddMinutes}
        className={`flex items-center gap-1 sm:gap-1.5 h-9 px-2 sm:px-3 rounded-xl border text-xs font-semibold whitespace-nowrap ${tone}`}
        title={`${label}. Open Billing`}
        aria-label={`${label}. Open Billing`}
      >
        <Clock className="w-3.5 h-3.5 flex-shrink-0" />
        <span data-testid="topbar-minutes-value">{left.toLocaleString('en-IN')}</span>
        <span className="hidden lg:inline">{left === 1 ? 'minute left' : 'minutes left'}</span>
        <span className="hidden sm:inline lg:hidden">min</span>
      </button>
      <button
        type="button"
        onClick={onAddMinutes}
        data-testid="topbar-add-minutes"
        className="hidden sm:flex items-center gap-1 h-9 px-3 rounded-xl text-xs font-bold text-white bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] whitespace-nowrap"
      >
        <Plus className="w-3.5 h-3.5" /> Add minutes
      </button>
    </div>
  );
}
