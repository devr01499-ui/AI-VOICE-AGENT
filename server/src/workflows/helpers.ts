import { normalizePhoneNumber } from '../utils/phoneValidator';
import { toMinutes } from './types';

/** Reads a dotted path ("call.summary", "row.Amount") from the run's data. */
export function getPath(vars: Record<string, unknown>, path: string): unknown {
  let cur: unknown = vars;
  for (const part of String(path || '').split('.')) {
    if (!part) continue;
    if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, part)) cur = (cur as any)[part];
    else return undefined;
  }
  return cur;
}

function asText(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try { return JSON.stringify(v); } catch { return ''; }
}

/** Fills {{name}}, {{row.Amount}} etc. from the run's data. Unknown names become empty text. */
export function renderTemplate(template: string, vars: Record<string, unknown>, maxLength = 4000): string {
  const out = String(template || '').replace(/\{\{\s*([A-Za-z0-9_.-]{1,120})\s*\}\}/g, (_m, p) => asText(getPath(vars, p)));
  return out.length > maxLength ? out.slice(0, maxLength) : out;
}

/** The names a template uses, for the editor's "missing data" warnings. */
export function templateNames(template: string): string[] {
  const names = new Set<string>();
  for (const m of String(template || '').matchAll(/\{\{\s*([A-Za-z0-9_.-]{1,120})\s*\}\}/g)) names.add(m[1]);
  return [...names];
}

/** One key per person: the E.164 phone when there is one, else the lower-case email. */
export function contactKeyOf(phone?: string | null, email?: string | null): { key: string; phone: string | null; email: string | null } | null {
  let p: string | null = null;
  if (phone) {
    const n = normalizePhoneNumber(String(phone));
    if (n.ok) p = n.e164;
  }
  const e = email && /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(String(email).trim()) ? String(email).trim().toLowerCase() : null;
  if (!p && !e) return null;
  return { key: p || e!, phone: p, email: e };
}

type LocalParts = { year: number; month: number; day: number; weekday: number; minutes: number };

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localParts(date: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short',
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '0';
  return {
    year: Number(get('year')), month: Number(get('month')), day: Number(get('day')),
    weekday: WEEKDAYS[get('weekday')] ?? 0,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/** The UTC instant of a local wall-clock time in a time zone. */
export function zonedTime(year: number, month: number, day: number, minutes: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day, Math.floor(minutes / 60), minutes % 60);
  const p = localParts(new Date(guess), timeZone);
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, Math.floor(p.minutes / 60), p.minutes % 60);
  return new Date(guess - (asIfUtc - guess));
}

/**
 * `now` when it falls inside the window (local time in `timeZone`, on one of `days`), otherwise the
 * next moment the window opens. Days: 0 = Sunday … 6 = Saturday.
 */
export function nextInWindow(now: Date, timeZone: string, window: { start: string; end: string; days?: number[] }): Date {
  const start = toMinutes(window.start);
  const end = toMinutes(window.end);
  const days = window.days && window.days.length ? window.days : [0, 1, 2, 3, 4, 5, 6];
  const p = localParts(now, timeZone);
  if (days.includes(p.weekday) && p.minutes >= start && p.minutes < end) return now;
  for (let add = 0; add <= 7; add++) {
    const base = new Date(Date.UTC(p.year, p.month - 1, p.day + add, 12));
    const wd = base.getUTCDay();
    if (!days.includes(wd)) continue;
    if (add === 0 && p.minutes >= start) continue; // today's window has passed (or we are past its start)
    return zonedTime(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), start, timeZone);
  }
  return new Date(now.getTime() + 24 * 3600 * 1000);
}

/** Start of the local day (in `timeZone`) that contains `now`, as a UTC instant. */
export function startOfLocalDay(now: Date, timeZone: string): Date {
  const p = localParts(now, timeZone);
  return zonedTime(p.year, p.month, p.day, 0, timeZone);
}
