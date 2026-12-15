/**
 * Sign-up form controls: a smooth dropdown (account type); the phone field with every country
 * code (CountryPhoneInput.tsx, loaded on demand) uses the same list. One listbox popover: it opens with a short fade and
 * scale, follows the keyboard (arrows, Enter, Escape, typing to search), and closes on an outside click.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { Check, ChevronDown, Search } from 'lucide-react';
import { cn } from '../ui/utils';

export interface ListOption {
  value: string;
  label: string;
  /** Short text on the right (a dial code). */
  hint?: string;
  /** Short badge on the left (a country's two-letter code). */
  badge?: string;
  /** Extra words a search should match. */
  keywords?: string;
}

export const panelClass =
  'z-[200] overflow-hidden rounded-2xl border border-[#EADEC9] bg-white shadow-[0_18px_48px_rgba(15,23,42,0.16)] ' +
  'w-[var(--radix-popover-trigger-width)] min-w-[240px] origin-[var(--radix-popover-content-transform-origin)] ' +
  'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 ' +
  'data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1 ' +
  'duration-150 ease-out';

function normalise(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** The list inside the popover; owns search and keyboard focus. */
export function OptionList({
  options, value, onPick, searchable, searchLabel, listId,
}: {
  options: ListOption[];
  value: string;
  onPick: (value: string) => void;
  searchable: boolean;
  searchLabel: string;
  listId: string;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const q = normalise(query.trim()).replace(/^\+/, '');
    if (!q) return options;
    // Best matches first: name starts with the search, then a word or the code does, then anywhere.
    const rank = (o: ListOption): number => {
      const label = normalise(o.label);
      const dial = (o.hint || '').replace('+', '');
      if (/^\d+$/.test(q)) return dial === q ? 0 : dial.startsWith(q) ? 1 : -1;
      if (label.startsWith(q)) return 0;
      if (normalise(o.badge || '') === q || label.split(/[\s-]+/).some((w) => w.startsWith(q))) return 1;
      return normalise(`${o.label} ${o.badge || ''} ${o.keywords || ''}`).includes(q) ? 2 : -1;
    };
    return options
      .map((o, i) => ({ o, r: rank(o), i }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.o);
  }, [options, query]);
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.value === value)));
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setActive(query ? 0 : Math.max(0, filtered.findIndex((o) => o.value === value))); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, filtered]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(filtered.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(filtered.length - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); const o = filtered[active]; if (o) onPick(o.value); }
    else if (!searchable && e.key.length === 1 && /\S/.test(e.key)) {
      // Type-ahead for short lists: jump to the first option starting with the letter.
      const i = filtered.findIndex((o) => normalise(o.label).startsWith(normalise(e.key)));
      if (i >= 0) setActive(i);
    }
  };

  const activeId = filtered[active] ? `${listId}-opt-${filtered[active].value}` : undefined;
  return (
    <div onKeyDown={onKeyDown}>
      {searchable && (
        <div className="relative border-b border-[#F1E7D6] p-2">
          <Search className="pointer-events-none absolute left-5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            ref={searchRef}
            autoFocus
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeId}
            aria-label={searchLabel}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full rounded-xl bg-[#FAF8F5] py-2.5 pl-9 pr-3 text-sm font-medium text-[#0F172A] outline-none ring-[#059669]/40 focus:ring-2"
          />
        </div>
      )}
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        tabIndex={searchable ? -1 : 0}
        aria-activedescendant={searchable ? undefined : activeId}
        autoFocus={!searchable}
        className="max-h-[min(300px,calc(var(--radix-popover-content-available-height)-64px))] overflow-y-auto overscroll-contain p-1.5 outline-none"
      >
        {filtered.length === 0 && <p className="px-3 py-6 text-center text-sm text-slate-500">No match. Try a country name or code.</p>}
        {filtered.map((o, i) => {
          const selected = o.value === value;
          return (
            <div
              key={o.value}
              id={`${listId}-opt-${o.value}`}
              data-index={i}
              role="option"
              aria-selected={selected}
              onMouseMove={() => { if (i !== active) setActive(i); }}
              onClick={() => onPick(o.value)}
              className={`flex cursor-pointer select-none items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors duration-100 ${
                i === active ? 'bg-[#ECFDF5] text-[#065F46]' : 'text-[#0F172A]'
              }`}
            >
              {o.badge && (
                <span className="inline-flex h-6 w-8 shrink-0 items-center justify-center rounded-md bg-[#F1E7D6] font-mono text-[10px] font-bold text-slate-600">{o.badge}</span>
              )}
              <span className="min-w-0 flex-1 truncate font-medium">{o.label}</span>
              {o.hint && <span className="shrink-0 font-mono text-xs text-slate-500">{o.hint}</span>}
              <Check className={`h-4 w-4 shrink-0 text-[#059669] ${selected ? 'opacity-100' : 'opacity-0'}`} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A styled dropdown with the same feel as the country list (replaces a native select). */
export function SmoothSelect({
  id, value, options, onChange, className,
}: {
  id: string;
  value: string;
  options: ListOption[];
  onChange: (value: string) => void;
  className: string;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button
          id={id}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          className={cn(className, 'flex items-center justify-between text-left')}
        >
          <span className="truncate">{current?.label}</span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content align="start" sideOffset={6} collisionPadding={12} className={panelClass}>
          <OptionList
            options={options}
            value={value}
            searchable={false}
            searchLabel=""
            listId={`${id}-list`}
            onPick={(v) => { onChange(v); setOpen(false); }}
          />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
