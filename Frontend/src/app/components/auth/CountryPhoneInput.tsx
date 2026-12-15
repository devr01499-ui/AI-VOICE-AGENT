/**
 * Phone field with a searchable list of every country code (loaded on demand with the
 * phone-number metadata, so the first page load stays small).
 */
import React, { useMemo, useRef, useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { ChevronDown } from 'lucide-react';
import { countryOptions, formatNationalNumber, splitInternationalNumber } from '../../lib/phoneIntl';
import { cn } from '../ui/utils';
import { OptionList, panelClass, type ListOption } from './SignupFields';

/** Country code picker + national number, one field. The parent validates on submit. */
export default function CountryPhoneInput({
  id, country, national, onCountryChange, onNationalChange, onBlur, invalid, inputClass,
}: {
  id: string;
  country: string;
  national: string;
  onCountryChange: (code: string) => void;
  onNationalChange: (national: string) => void;
  onBlur?: () => void;
  invalid?: boolean;
  inputClass: string;
}) {
  const [open, setOpen] = useState(false);
  const options = useMemo<ListOption[]>(
    () => countryOptions().map((c) => ({ value: c.code, label: c.name, hint: c.dial, badge: c.code })),
    [],
  );
  const current = options.find((o) => o.value === country);
  const inputRef = useRef<HTMLInputElement>(null);
  // A plain button (not Radix Trigger): with a custom anchor, Trigger re-wraps its child after the
  // first render, which rebuilt the button a moment after it appeared.
  const buttonRef = useRef<HTMLButtonElement>(null);

  const handleChange = (raw: string) => {
    const split = splitInternationalNumber(raw);
    if (split) {
      onCountryChange(split.country);
      onNationalChange(split.national);
      return;
    }
    onNationalChange(raw);
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Anchor asChild>
        <div
          className={cn(
            inputClass,
            'flex items-stretch gap-0 p-0 focus-within:ring-2 focus-within:ring-[#059669]/40 focus-within:border-[#059669]/50',
            invalid && 'border-rose-300',
          )}
        >
          <button
            ref={buttonRef}
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-label={`Country code: ${current ? `${current.label} ${current.hint}` : 'choose'}`}
            aria-haspopup="listbox"
            aria-expanded={open}
            data-testid="country-code-button"
            className="flex shrink-0 items-center gap-1.5 rounded-l-2xl border-r border-[#EADEC9] pl-3 pr-2.5 text-sm font-semibold text-[#0F172A] transition-colors hover:bg-[#F3EEE6] focus:outline-none"
          >
            <span className="inline-flex h-5 w-7 items-center justify-center rounded bg-[#F1E7D6] font-mono text-[10px] font-bold text-slate-600">{current?.badge}</span>
            <span className="font-mono">{current?.hint}</span>
            <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
          </button>
          <input
            ref={inputRef}
            id={id}
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            maxLength={24}
            required
            aria-invalid={invalid || undefined}
            value={national}
            onChange={(e) => handleChange(e.target.value)}
            onBlur={() => { onNationalChange(formatNationalNumber(national, country)); onBlur?.(); }}
            className="min-w-0 flex-1 rounded-r-2xl bg-transparent px-3 py-3 text-sm font-medium text-[#0F172A] outline-none"
          />
        </div>
      </PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className={panelClass}
          onCloseAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus(); }}
          onInteractOutside={(e) => { if (buttonRef.current?.contains(e.target as Node)) e.preventDefault(); }}
        >
          <OptionList
            options={options}
            value={country}
            searchable
            searchLabel="Search country or code"
            listId={`${id}-countries`}
            onPick={(v) => { onCountryChange(v); setOpen(false); }}
          />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
