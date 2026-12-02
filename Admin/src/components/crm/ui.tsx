/** Small shared pieces of the Sales CRM workspace (Zoho-style layout, Claritiy monochrome look). */
import React from 'react';
import { FLAG_LABEL, FLAG_SEVERE, RATING_COLOR, RATING_LABEL, STAGE_COLOR, Stage, initials, stageLabel } from '../../lib/crm';

export const Avatar: React.FC<{ name: string | null | undefined; size?: 'sm' | 'md' }> = ({ name, size = 'sm' }) => (
  <span
    title={name || 'No owner'}
    className={`inline-flex items-center justify-center rounded-full font-semibold shrink-0 ${size === 'sm' ? 'h-5 w-5 text-[9px]' : 'h-7 w-7 text-[11px]'} ${name ? 'bg-zinc-800 text-white' : 'bg-zinc-200 text-zinc-500'}`}
  >
    {name ? initials(name) : '–'}
  </span>
);

export const StageBadge: React.FC<{ stage: string }> = ({ stage }) => (
  <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-800 whitespace-nowrap">
    <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: STAGE_COLOR[stage as Stage] || '#a1a1aa' }} />
    {stageLabel(stage)}
  </span>
);

export const RatingDot: React.FC<{ rating: string | null | undefined; withLabel?: boolean }> = ({ rating, withLabel }) =>
  rating ? (
    <span className="inline-flex items-center gap-1 text-[11px] text-zinc-700" title={`${RATING_LABEL[rating]} deal`}>
      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: RATING_COLOR[rating] }} />
      {withLabel && RATING_LABEL[rating]}
    </span>
  ) : null;

/** Attention flags as small chips (severe ones red). */
export const FlagChips: React.FC<{ flags: string[]; max?: number }> = ({ flags, max = 2 }) => (
  <>
    {flags.slice(0, max).map((f) => (
      <span
        key={f}
        className={`text-[10px] px-1.5 py-0.5 rounded border whitespace-nowrap ${FLAG_SEVERE.has(f) ? 'bg-red-50 border-red-200 text-red-700' : 'bg-amber-50 border-amber-200 text-amber-800'}`}
      >
        {FLAG_LABEL[f] || f}
      </span>
    ))}
    {flags.length > max && <span className="text-[10px] text-zinc-500">+{flags.length - max}</span>}
  </>
);

/** A white panel with a small uppercase header and optional actions on the right. */
export const Panel: React.FC<{ title: string; icon?: React.ReactNode; actions?: React.ReactNode; className?: string; bodyClass?: string; children: React.ReactNode; label?: string }> = ({ title, icon, actions, className = '', bodyClass = 'p-4', children, label }) => (
  <section aria-label={label || title} className={`bg-white border border-zinc-200 rounded-xl flex flex-col min-w-0 min-h-0 ${className}`}>
    <header className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-zinc-200 shrink-0">
      <h2 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-700 font-mono flex items-center gap-2 min-w-0 truncate">{icon}{title}</h2>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </header>
    <div className={`min-h-0 ${bodyClass}`}>{children}</div>
  </section>
);

export const Kpi: React.FC<{ label: string; value: string; sub?: string; tone?: 'warn' | 'good'; onClick?: () => void }> = ({ label, value, sub, tone, onClick }) => {
  const body = (
    <>
      <div className="text-[10px] font-mono uppercase text-zinc-600 truncate">{label}</div>
      <div className={`text-xl font-bold tabular-nums mt-0.5 ${tone === 'warn' ? 'text-red-700' : tone === 'good' ? 'text-green-700' : 'text-black'}`}>{value}</div>
      {sub && <div className="text-[10px] text-zinc-500 mt-0.5 truncate">{sub}</div>}
    </>
  );
  const cls = `bg-white border rounded-xl px-3.5 py-2.5 min-w-0 text-left ${tone === 'warn' ? 'border-red-200' : 'border-zinc-200'}`;
  return onClick ? <button type="button" onClick={onClick} className={`${cls} hover:border-zinc-400 cursor-pointer`}>{body}</button> : <div className={cls}>{body}</div>;
};

export const EmptyState: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="text-xs text-zinc-500 text-center py-8 px-4">{children}</p>
);
