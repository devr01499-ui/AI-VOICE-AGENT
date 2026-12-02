/** Sales CRM: shared types, stage names and API paths (server: server/src/admin/crm.ts). */

export const STAGES = ['signup', 'lead', 'demo', 'follow_up', 'invoice', 'won', 'lost', 'renewal'] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABEL: Record<Stage, string> = {
  signup: 'New sign-ups',
  lead: 'Leads',
  demo: 'Demo',
  follow_up: 'Follow-up',
  invoice: 'Invoice',
  won: 'Won',
  lost: 'Lost',
  renewal: 'Renewals',
};

export const STAGE_HINT: Record<Stage, string> = {
  signup: 'Accounts created in the last 30 days (added automatically)',
  lead: 'Website leads and prospects you add',
  demo: 'Demo booked or done',
  follow_up: 'Waiting on the customer',
  invoice: 'Invoice requested or payment link sent',
  won: 'Paying customers (last 90 days)',
  lost: 'Closed without a sale (last 90 days)',
  renewal: 'Plan ends within 10 days',
};

/** Stage accent colours (inline styles, so the console's monochrome class overrides never touch them). */
export const STAGE_COLOR: Record<Stage, string> = {
  signup: '#0ea5e9', lead: '#6366f1', demo: '#8b5cf6', follow_up: '#f59e0b', invoice: '#f97316', won: '#16a34a', lost: '#71717a', renewal: '#0d9488',
};
/** Chance of closing per stage, in % (same table as the server's weighted pipeline). */
export const STAGE_PROBABILITY: Record<Stage, number> = { signup: 10, lead: 10, demo: 40, follow_up: 60, invoice: 90, won: 100, lost: 0, renewal: 80 };
/** The Kanban's working columns; Won and Lost are slim drop columns at the end. */
export const BOARD_STAGES: Stage[] = ['signup', 'lead', 'demo', 'follow_up', 'invoice', 'renewal'];

export const LEAD_SOURCES = ['website', 'referral', 'cold_call', 'event', 'partner', 'social', 'ads', 'existing_customer', 'other'] as const;
export const LEAD_SOURCE_LABEL: Record<string, string> = {
  website: 'Website', referral: 'Referral', cold_call: 'Cold call', event: 'Event', partner: 'Partner', social: 'Social media', ads: 'Ads',
  existing_customer: 'Existing customer', other: 'Other', signup: 'Self sign-up', unknown: 'Not set',
};
export const RATINGS = ['hot', 'warm', 'cold'] as const;
export const RATING_LABEL: Record<string, string> = { hot: 'Hot', warm: 'Warm', cold: 'Cold' };
export const RATING_COLOR: Record<string, string> = { hot: '#dc2626', warm: '#f59e0b', cold: '#0ea5e9' };
export const INDUSTRIES = ['Healthcare', 'Real estate', 'Education', 'Finance & insurance', 'E-commerce', 'Logistics', 'Hospitality', 'Automotive', 'Professional services', 'Other'];
export const CALL_OUTCOMES = [
  { key: 'connected', label: 'Connected' }, { key: 'no_answer', label: 'No answer' }, { key: 'busy', label: 'Busy' },
  { key: 'call_back', label: 'Asked to call back' }, { key: 'wrong_number', label: 'Wrong number' },
] as const;
export const LOG_LABEL: Record<string, string> = { note: 'Note', call: 'Call', email: 'Email', meeting: 'Meeting' };

/** Attention flags the server puts on cards (worst first) and in suggestions. */
export const FLAG_LABEL: Record<string, string> = {
  overdue: 'Overdue task', renewal_due: 'Renewal not planned', uncontacted: 'Not contacted', hot_idle: 'Hot, going cold', invoice_unpaid: 'Link unpaid',
  close_passed: 'Closing date passed', no_next_step: 'No next step', stale: 'No activity 7+ days',
};
export const FLAG_SEVERE = new Set(['overdue', 'renewal_due', 'uncontacted', 'hot_idle']);

export const KINDS = ['demo', 'call', 'follow_up', 'meeting', 'renewal'] as const;
export const KIND_LABEL: Record<string, string> = { demo: 'Demo', call: 'Call', follow_up: 'Follow-up', meeting: 'Meeting', renewal: 'Renewal call' };
export const SOURCE_LABEL: Record<string, string> = { signup: 'Sign-up', website_lead: 'Website lead', manual: 'Added by staff' };

export interface Card {
  id: string;
  stage: Stage;
  title: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  source: string;
  userId: string | null;
  siteLeadId: string | null;
  ownerStaffId: string | null;
  ownerName: string | null;
  valueInr: number | null;
  planKey: string | null;
  lostReason: string | null;
  renewalDueAt: string | null;
  stageChangedAt: string;
  createdAt: string;
  updatedAt: string;
  account: { plan: string; planExpiresAt: string | null; status: string } | null;
  nextAppointment: { id: string; kind: string; dueAt: string; staffId: string } | null;
  invoicePending: boolean;
  expectedCloseAt: string | null;
  leadSource: string | null;
  rating: string | null;
  industry: string | null;
  nextStep: string | null;
  lastActivityAt: string | null;
  probability: number;
  flags: string[];
}

export interface DealList { rows: Card[]; total: number; page: number; pageSize: number; totalValueInr: number }

export interface Insight {
  type: string;
  severity: 'high' | 'medium';
  dealId: string;
  title: string;
  stage: string;
  ownerStaffId: string | null;
  ownerName: string | null;
  message: string;
  suggestion: string;
  action: 'open' | 'schedule' | 'call';
  phone: string | null;
}

export interface ActivityList {
  rows: Appointment[];
  total: number;
  page: number;
  pageSize: number;
  counts: { overdue: number; today: number; upcoming: number };
}

export interface Reports {
  days: number;
  totals: {
    openDeals: number; pipelineValueInr: number; weightedValueInr: number; won: number; wonValueInr: number; lost: number;
    winRate: number | null; avgDaysToWin: number | null; created: number; missingCloseDate: number; missingValue: number;
  };
  pipeline: Array<{ stage: Stage; count: number; valueInr: number; weightedInr: number; probability: number }>;
  forecast: Array<{ month: string; count: number; valueInr: number; weightedInr: number }>;
  funnel: Array<{ step: string; count: number }>;
  bySource: Array<{ source: string; created: number; won: number; lost: number; wonValueInr: number; winRate: number | null }>;
  team: Array<{ staffId: string; name: string; openDeals: number; openValueInr: number; won: number; wonValueInr: number; lost: number; activitiesDone: number; overdue: number }>;
  lostReasons: Array<{ reason: string; count: number }>;
}

export interface Duplicate { id: string; title: string; stage: string; email: string | null; phone: string | null }

export interface Column { stage: Stage; total: number; cards: Card[] }

export interface Stats {
  byStage: Record<Stage, number>;
  openDeals: number;
  signupsLast7Days: number;
  wonThisMonth: number;
  wonValueThisMonthInr: number;
  winRate90Days: number | null;
  renewalsDue: number;
  myAppointmentsToday: number;
  myAppointmentsOverdue: number;
  invoiceRequestsPending: number;
}

export interface Appointment {
  id: string;
  dealId: string;
  staffId: string;
  staffName?: string | null;
  kind: string;
  dueAt: string;
  note: string | null;
  doneAt: string | null;
  deal?: { id: string; title: string; stage: string; phone: string | null; company?: string | null; contactName?: string | null };
}

export interface InvoiceRequest {
  id: string;
  dealId: string;
  requestedByEmail: string;
  requestedByStaffId: string;
  planKey: string;
  planName: string;
  discountPercent: number;
  amountInr: number | null;
  note: string | null;
  status: 'pending' | 'processing' | 'approved' | 'rejected' | 'cancelled';
  decidedByEmail: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  deal: { id: string; title: string; userId: string | null; stage: string };
  paymentLink: { id: string; status: string; shortUrl: string | null; amountInr: number; expiresAt: string | null } | null;
}

export interface Activity {
  id: string;
  type: string;
  body: string | null;
  fromStage: string | null;
  toStage: string | null;
  staffEmail: string | null;
  createdAt: string;
}

export interface DealDetail extends Card {
  activities: Activity[];
  appointments: Appointment[];
  invoiceRequests: InvoiceRequest[];
}

export interface CrmStaff { id: string; name: string; email: string; role: string }


export const stageLabel = (s: string | null | undefined) => (s && (STAGE_LABEL as Record<string, string>)[s]) || s || '';

const pad = (n: number) => String(n).padStart(2, '0');
const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** A <input type="datetime-local"> value one hour from now, in the browser's time. */
export function inOneHourLocal(): string {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setMinutes(0, 0, 0);
  return localInput(d);
}

/** Quick times for reminders (browser time): in 1 h, later today, tomorrow 10:00, next Monday 10:00. */
export function quickTimes(now = new Date()): Array<{ label: string; value: string }> {
  const inHour = new Date(now.getTime() + 60 * 60_000);
  inHour.setMinutes(0, 0, 0);
  const later = new Date(now);
  later.setHours(Math.max(now.getHours() + 3, 16), 0, 0, 0);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  tomorrow.setHours(10, 0, 0, 0);
  const monday = new Date(now);
  monday.setDate(now.getDate() + (((8 - now.getDay()) % 7) || 7));
  monday.setHours(10, 0, 0, 0);
  const out = [{ label: 'In 1 hour', value: localInput(inHour) }];
  if (later.getDate() === now.getDate() && later.getHours() <= 19) out.push({ label: 'Later today', value: localInput(later) });
  out.push({ label: 'Tomorrow 10 AM', value: localInput(tomorrow) }, { label: 'Next Monday', value: localInput(monday) });
  return out;
}

/** The IST calendar day of a date, yyyy-mm-dd (for <input type="date">). */
export function istDateInput(v: string | null | undefined): string {
  if (!v) return '';
  return new Date(new Date(v).getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** "3h ago", "2d ago", "in 4h" ... short relative time. */
export function relTime(v: string | null | undefined, now = Date.now()): string {
  if (!v) return 'never';
  const diff = new Date(v).getTime() - now;
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60_000);
  const txt = m < 60 ? `${Math.max(1, m)}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
  return diff < 0 ? `${txt} ago` : `in ${txt}`;
}

export const initials = (name: string | null | undefined) =>
  (name || '?').replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '?';

/** Compact INR for tight spaces: ₹1.2L, ₹45k, ₹800. */
export function shortInr(n: number | null | undefined): string {
  if (!n) return '₹0';
  if (n >= 1_00_00_000) return `₹${(n / 1_00_00_000).toFixed(1).replace(/\.0$/, '')}Cr`;
  if (n >= 1_00_000) return `₹${(n / 1_00_000).toFixed(1).replace(/\.0$/, '')}L`;
  if (n >= 1000) return `₹${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `₹${Math.round(n)}`;
}
