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
}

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
  deal?: { id: string; title: string; stage: string; phone: string | null };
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

export const CRM = '/api/v2/admin/crm';

export const stageLabel = (s: string | null | undefined) => (s && (STAGE_LABEL as Record<string, string>)[s]) || s || '';

/** A <input type="datetime-local"> value one hour from now, in the browser's time. */
export function inOneHourLocal(): string {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
