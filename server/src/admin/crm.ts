/**
 * Sales CRM for the admin console (owner request 2026-12-01).
 *
 * Board stages: New sign-ups → Leads → Demo → Follow-up → Invoice → Won / Lost, plus Renewals.
 * - New accounts (last 30 days) and website leads (last 30 days) appear on the board by
 *   themselves; a card is never created twice (unique user / lead id).
 * - Objective facts move cards by themselves, always with a timeline entry: an account that starts
 *   paying is Won; a Won customer whose plan ends within 10 days is a Renewal; a renewed plan is
 *   Won again; a paid invoice link is Won.
 * - Employees (sales) move cards, write notes, set appointment reminders and request invoices.
 *   Owner/admin/finance approve an invoice request; approval creates a Razorpay payment link
 *   priced by the server from the plan. The GST tax invoice is issued only when it is paid.
 * - Personal data: a card without an account is deleted 12 months after its last change, and with
 *   its website lead when that lead is erased.
 */
import { Resend } from 'resend';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { normalizePhoneNumber } from '../utils/phoneValidator';
import { adminOriginsFrom } from '../config/cors';
import { withAudit } from './audit';
import { hasPermission } from './permissions';
import type { StaffContext } from '../middleware/requireStaff';
import { discountedPrice, resolveSellablePlan } from './planLinks';
import { createProforma, sendProforma } from './invoicing/proforma';

export const CRM_STAGES = ['signup', 'lead', 'demo', 'follow_up', 'invoice', 'won', 'lost', 'renewal'] as const;
export type CrmStage = (typeof CRM_STAGES)[number];
export const OPEN_STAGES: readonly CrmStage[] = ['signup', 'lead', 'demo', 'follow_up', 'invoice'];
export const APPOINTMENT_KINDS = ['demo', 'call', 'follow_up', 'meeting', 'renewal'] as const;
export const LEAD_SOURCES = ['website', 'referral', 'cold_call', 'event', 'partner', 'social', 'ads', 'existing_customer', 'other'] as const;
export const RATINGS = ['hot', 'warm', 'cold'] as const;
/** What staff can log on a card's timeline (Zoho-style "log a call" etc.). */
export const LOG_TYPES = ['note', 'call', 'email', 'meeting'] as const;
export const CALL_OUTCOMES = ['connected', 'no_answer', 'busy', 'call_back', 'wrong_number'] as const;
/** Chance of closing per stage, in %, for the weighted pipeline and forecast. */
export const STAGE_PROBABILITY: Record<string, number> = { signup: 10, lead: 10, demo: 40, follow_up: 60, invoice: 90, won: 100, lost: 0, renewal: 80 };
/** Open work: everything a salesperson still has to act on (renewals included). */
export const ACTIVE_STAGES: readonly CrmStage[] = ['signup', 'lead', 'demo', 'follow_up', 'invoice', 'renewal'];
export const STALE_DAYS = 7;
export const SIGNUP_SYNC_DAYS = 30;
export const RENEWAL_WINDOW_DAYS = 10;
export const CRM_RETENTION_DAYS = 365;
const DAY_MS = 86_400_000;
const SYNC_EVERY_MS = 60_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNPAID_TYPES = ['free', 'trial', 'admin'];

export class CrmError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}
const invalid = (message: string) => new CrmError(400, 'VALIDATION_ERROR', message);

export interface CrmCtx {
  staff: StaffContext;
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

// ── Input rules ─────────────────────────────────

function text(v: unknown, field: string, min: number, max: number, required: boolean): string | null {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
    if (required) throw invalid(`${field} is required.`);
    return null;
  }
  if (typeof v !== 'string') throw invalid(`${field} must be text.`);
  const t = v.replace(/\s+/g, ' ').trim();
  // eslint-disable-next-line no-control-regex
  if (t.length < min || t.length > max || /[\u0000-\u001f<>]/.test(t)) throw invalid(`${field} must be ${min}-${max} characters, without < or >.`);
  return t;
}

/** Multi-line text (notes): keeps line breaks, refuses other control characters and markup. */
function note(v: unknown, field: string, max: number, required: boolean): string | null {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
    if (required) throw invalid(`${field} is required.`);
    return null;
  }
  if (typeof v !== 'string') throw invalid(`${field} must be text.`);
  const t = v.replace(/\r\n/g, '\n').trim();
  // eslint-disable-next-line no-control-regex
  if (t.length > max || /[\u0000-\u0009\u000b-\u001f<>]/.test(t)) throw invalid(`${field} must be at most ${max} characters, without < or >.`);
  return t;
}

function stageOf(v: unknown): CrmStage {
  if (typeof v === 'string' && (CRM_STAGES as readonly string[]).includes(v)) return v as CrmStage;
  throw invalid(`stage must be one of ${CRM_STAGES.join(', ')}.`);
}

function pick<T extends string>(v: unknown, field: string, list: readonly T[]): T | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string' && (list as readonly string[]).includes(v)) return v as T;
  throw invalid(`${field} must be one of ${list.join(', ')}.`);
}

/** A calendar date (yyyy-mm-dd, read as the IST day) or an ISO time; from one year ago to three years ahead. */
function closeDate(v: unknown): Date | null {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T12:00:00+05:30`) : new Date(s);
  if (Number.isNaN(d.getTime())) throw invalid('Closing date is not a date.');
  const now = Date.now();
  if (d.getTime() < now - 366 * DAY_MS || d.getTime() > now + 3 * 366 * DAY_MS) throw invalid('Closing date must be within one year back and three years ahead.');
  return d;
}

type ContactFields = {
  title?: string; contactName?: string | null; email?: string | null; phone?: string | null; company?: string | null; valueInr?: number | null; planKey?: string | null;
  expectedCloseAt?: Date | null; leadSource?: string | null; rating?: string | null; industry?: string | null; nextStep?: string | null;
};

function contactFields(input: any, partial: boolean): ContactFields {
  const out: ContactFields = {};
  if (!partial || input.title !== undefined) out.title = text(input.title, 'Name', 2, 120, true)!;
  if (input.contactName !== undefined) out.contactName = text(input.contactName, 'Contact person', 2, 120, false);
  if (input.company !== undefined) out.company = text(input.company, 'Company', 2, 160, false);
  if (input.email !== undefined) {
    const e = text(input.email, 'Email', 3, 254, false);
    if (e && !EMAIL_RE.test(e)) throw invalid('Email is not a valid address.');
    out.email = e ? e.toLowerCase() : null;
  }
  if (input.phone !== undefined) {
    if (input.phone === null || input.phone === '') out.phone = null;
    else {
      const p = normalizePhoneNumber(input.phone);
      if (!p.ok) throw invalid(p.error);
      out.phone = p.e164;
    }
  }
  if (input.valueInr !== undefined) {
    if (input.valueInr === null || input.valueInr === '') out.valueInr = null;
    else {
      const n = Number(input.valueInr);
      if (!Number.isFinite(n) || n < 0 || n > 10_00_00_000) throw invalid('Deal value must be 0 to 10,00,00,000 INR.');
      out.valueInr = Math.round(n);
    }
  }
  if (input.planKey !== undefined) {
    const k = text(input.planKey, 'Plan', 2, 60, false);
    if (k && !/^[a-z0-9_-]+$/i.test(k)) throw invalid('Plan is not a plan key.');
    out.planKey = k ? k.toLowerCase() : null;
  }
  if (input.expectedCloseAt !== undefined) out.expectedCloseAt = closeDate(input.expectedCloseAt);
  if (input.leadSource !== undefined) out.leadSource = pick(input.leadSource, 'Lead source', LEAD_SOURCES);
  if (input.rating !== undefined) out.rating = pick(input.rating, 'Rating', RATINGS);
  if (input.industry !== undefined) out.industry = text(input.industry, 'Industry', 2, 80, false);
  if (input.nextStep !== undefined) out.nextStep = text(input.nextStep, 'Next step', 2, 200, false);
  return out;
}

/**
 * Cards with the same email or phone (accurate data: one person, one card). `allowDuplicate`
 * lets staff go ahead after seeing the match (e.g. two branches of one company share a phone).
 */
export async function findDuplicates(f: { email?: string | null; phone?: string | null }, excludeId?: string) {
  const or: Prisma.CrmDealWhereInput[] = [];
  if (f.email) or.push({ email: f.email });
  if (f.phone) or.push({ phone: f.phone });
  if (!or.length) return [];
  return prisma.crmDeal.findMany({
    where: { OR: or, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { id: true, title: true, stage: true, email: true, phone: true, ownerStaffId: true },
    take: 5,
  });
}

async function refuseDuplicates(f: ContactFields, input: any, excludeId?: string) {
  if (input?.allowDuplicate === true) return;
  const dupes = await findDuplicates({ email: f.email, phone: f.phone }, excludeId);
  if (dupes.length) {
    const err = new CrmError(409, 'DUPLICATE', `A card with this ${dupes.some((d) => f.email && d.email === f.email) ? 'email' : 'phone number'} already exists: ${dupes.map((d) => `“${d.title}”`).join(', ')}. Open it, or save anyway if it is really a different deal.`);
    (err as any).duplicates = dupes;
    throw err;
  }
}

/** Staff who may be given cards and reminders: active and allowed to use the CRM. */
async function assignableStaff(id: string) {
  const s = await prisma.staffUser.findUnique({ where: { id }, select: { id: true, role: true, status: true, email: true, name: true } });
  if (!s || s.status === 'disabled' || !hasPermission(s.role, 'crm:edit')) {
    throw invalid('That staff member does not exist, is disabled, or cannot use the CRM.');
  }
  return s;
}

/** Adds a timeline entry. A staff action (ctx set) also marks the card as touched now. */
async function activity(tx: Prisma.TransactionClient, dealId: string, ctx: CrmCtx | null, type: string, body: string | null, fromStage?: string | null, toStage?: string | null) {
  const now = new Date();
  await tx.crmActivity.create({
    data: { dealId, type, body, fromStage: fromStage ?? null, toStage: toStage ?? null, staffId: ctx?.staff.id ?? null, staffEmail: ctx?.staff.email ?? null, createdAt: now },
  });
  if (ctx) await tx.crmDeal.update({ where: { id: dealId }, data: { lastActivityAt: now } });
}

// ── Automatic board sync ────────────────────────

function isPaying(u: { accountType: string; planExpiresAt: Date | null }, now: Date): boolean {
  return !UNPAID_TYPES.includes(u.accountType) && (!u.planExpiresAt || u.planExpiresAt > now);
}
const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

let lastSyncAt = 0;
let syncRunning: Promise<{ created: number; moved: number }> | null = null;

/** Adds new sign-ups and website leads; moves cards on facts. Idempotent; at most once a minute. */
export async function syncBoard(opts: { now?: Date; force?: boolean } = {}): Promise<{ created: number; moved: number }> {
  const now = opts.now ?? new Date();
  if (!opts.force && Date.now() - lastSyncAt < SYNC_EVERY_MS) return { created: 0, moved: 0 };
  if (syncRunning) return syncRunning;
  syncRunning = runSync(now).finally(() => { lastSyncAt = Date.now(); syncRunning = null; });
  return syncRunning;
}

async function runSync(now: Date): Promise<{ created: number; moved: number }> {
  let created = 0;
  let moved = 0;
  const since = new Date(now.getTime() - SIGNUP_SYNC_DAYS * DAY_MS);

  // 1. New sign-ups (the platform's own admin account is not a sales prospect).
  const users = await prisma.user.findMany({
    where: { createdAt: { gte: since }, crmDeal: { is: null }, accountType: { not: 'admin' } },
    select: { id: true, email: true, fullName: true, contactNumber: true, accountType: true, planExpiresAt: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
    take: 500,
  });
  for (const u of users) {
    const stage: CrmStage = isPaying(u, now) ? 'won' : 'signup';
    try {
      await prisma.$transaction(async (tx) => {
        const d = await tx.crmDeal.create({ data: { stage, title: u.fullName || u.email, email: u.email, phone: u.contactNumber, source: 'signup', userId: u.id, stageChangedAt: now } });
        await activity(tx, d.id, null, 'created', `Signed up on ${istDay(u.createdAt)}${stage === 'won' ? ' and is already on a paid plan' : ''}.`, null, stage);
      });
      created++;
    } catch (err: any) {
      if (err?.code !== 'P2002') throw err; // already on the board (another sync won the race)
    }
  }

  // 2. Website leads that are not closed.
  const leads = await prisma.siteChatLead.findMany({
    where: { createdAt: { gte: since }, status: { not: 'closed' } },
    orderBy: { createdAt: 'asc' },
    take: 500,
  });
  const known = new Set((await prisma.crmDeal.findMany({ where: { siteLeadId: { in: leads.map((l) => l.id) } }, select: { siteLeadId: true } })).map((d) => d.siteLeadId));
  for (const l of leads.filter((x) => !known.has(x.id))) {
    try {
      await prisma.$transaction(async (tx) => {
        const d = await tx.crmDeal.create({ data: { stage: 'lead', title: l.company || l.name, contactName: l.name, email: l.email, phone: l.phone, company: l.company, source: 'website_lead', leadSource: 'website', siteLeadId: l.id, stageChangedAt: now } });
        const parts = [`Website ${l.channel === 'voice' ? 'voice' : 'chat'} lead on ${istDay(l.createdAt)}.`];
        if (l.preferredTime) parts.push(`Best time to call: ${l.preferredTime}.`);
        if (l.message) parts.push(`Message: ${l.message.slice(0, 1000)}`);
        await activity(tx, d.id, null, 'created', parts.join(' '), null, 'lead');
      });
      created++;
    } catch (err: any) {
      if (err?.code !== 'P2002') throw err;
    }
  }

  // 3. Facts that move cards.
  const linked = await prisma.crmDeal.findMany({
    where: { userId: { not: null }, stage: { in: [...OPEN_STAGES, 'lost', 'won', 'renewal'] } },
    select: { id: true, stage: true, renewalDueAt: true, user: { select: { accountType: true, planExpiresAt: true } } },
    take: 5000,
  });
  const renewBy = new Date(now.getTime() + RENEWAL_WINDOW_DAYS * DAY_MS);
  for (const d of linked) {
    const u = d.user;
    if (!u) continue;
    const paying = isPaying(u, now);
    let to: CrmStage | null = null;
    let why = '';
    let renewalDueAt: Date | null | undefined;
    if ((OPEN_STAGES as readonly string[]).includes(d.stage) || d.stage === 'lost') {
      if (paying) { to = 'won'; why = `The customer is on a paid plan${u.planExpiresAt ? ` until ${istDay(u.planExpiresAt)}` : ''}.`; }
    } else if (d.stage === 'won') {
      if (u.planExpiresAt && u.planExpiresAt <= renewBy) {
        to = 'renewal';
        renewalDueAt = u.planExpiresAt;
        why = u.planExpiresAt > now ? `The plan ends on ${istDay(u.planExpiresAt)}.` : `The plan ended on ${istDay(u.planExpiresAt)}.`;
      }
    } else if (d.stage === 'renewal') {
      if (paying && u.planExpiresAt && u.planExpiresAt > renewBy) {
        to = 'won';
        renewalDueAt = null;
        why = `Renewed: the plan now runs until ${istDay(u.planExpiresAt)}.`;
      }
    }
    if (!to) continue;
    const target = to;
    await prisma.$transaction(async (tx) => {
      const r = await tx.crmDeal.updateMany({ where: { id: d.id, stage: d.stage }, data: { stage: target, stageChangedAt: now, ...(renewalDueAt !== undefined ? { renewalDueAt } : {}) } });
      if (r.count === 1) {
        await activity(tx, d.id, null, 'system', why, d.stage, target);
        moved++;
      }
    });
  }

  // 4. A paid invoice link wins the card (also for a deal whose account is not yet "paying",
  //    e.g. a custom plan that the webhook has just fulfilled).
  const paidRequests = await prisma.crmInvoiceRequest.findMany({
    where: { status: 'approved', paymentLinkId: { not: null }, deal: { stage: 'invoice' } },
    select: { dealId: true, paymentLinkId: true },
    take: 500,
  });
  if (paidRequests.length) {
    const paidLinks = new Set((await prisma.paymentLink.findMany({ where: { id: { in: paidRequests.map((r) => r.paymentLinkId!) }, status: 'paid' }, select: { id: true } })).map((l) => l.id));
    for (const r of paidRequests.filter((x) => paidLinks.has(x.paymentLinkId!))) {
      await prisma.$transaction(async (tx) => {
        const u = await tx.crmDeal.updateMany({ where: { id: r.dealId, stage: 'invoice' }, data: { stage: 'won', stageChangedAt: now } });
        if (u.count === 1) { await activity(tx, r.dealId, null, 'system', 'The payment link was paid.', 'invoice', 'won'); moved++; }
      });
    }
  }
  if (created || moved) logger.info('[CRM] board sync', { created, moved });
  return { created, moved };
}

// ── Board, card, stats ──────────────────────────

const CARD_SELECT = {
  id: true, stage: true, title: true, contactName: true, email: true, phone: true, company: true, source: true, userId: true, siteLeadId: true,
  ownerStaffId: true, valueInr: true, planKey: true, lostReason: true, renewalDueAt: true, stageChangedAt: true, createdAt: true, updatedAt: true,
  expectedCloseAt: true, leadSource: true, rating: true, industry: true, nextStep: true, lastActivityAt: true,
  user: { select: { accountType: true, planExpiresAt: true, accountStatus: true } },
  appointments: { where: { doneAt: null }, orderBy: { dueAt: 'asc' as const }, take: 1, select: { id: true, kind: true, dueAt: true, staffId: true } },
  invoiceRequests: { where: { status: { in: ['pending', 'processing'] } }, select: { id: true }, take: 1 },
} satisfies Prisma.CrmDealSelect;

export type CardRow = Prisma.CrmDealGetPayload<{ select: typeof CARD_SELECT }>;

/**
 * Attention flags of one card, worst first (shown on cards and rows; the insights list explains them):
 * overdue (a reminder is past due), uncontacted (sign-up/lead older than 24 h never touched),
 * no_next_step (active card with no open reminder), stale (no staff action for 7+ days),
 * close_passed (expected closing date is over), hot_idle (hot card untouched for 3+ days).
 */
export function dealFlags(d: { stage: string; createdAt: Date; lastActivityAt: Date | null; expectedCloseAt: Date | null; rating: string | null; appointments: Array<{ dueAt: Date }> }, now = new Date()): string[] {
  if (!(ACTIVE_STAGES as readonly string[]).includes(d.stage)) return [];
  const flags: string[] = [];
  const t = now.getTime();
  const next = d.appointments[0];
  if (next && next.dueAt.getTime() < t) flags.push('overdue');
  if ((d.stage === 'signup' || d.stage === 'lead') && !d.lastActivityAt && t - d.createdAt.getTime() > DAY_MS) flags.push('uncontacted');
  if (d.rating === 'hot' && t - (d.lastActivityAt || d.createdAt).getTime() > 3 * DAY_MS) flags.push('hot_idle');
  if (d.expectedCloseAt && d.expectedCloseAt.getTime() < t - DAY_MS / 2) flags.push('close_passed');
  if (!next) flags.push('no_next_step');
  if (t - (d.lastActivityAt || d.createdAt).getTime() > STALE_DAYS * DAY_MS) flags.push('stale');
  return flags;
}

export function cardOut(d: CardRow, staffNames: Map<string, string>, now = new Date()) {
  const { appointments, invoiceRequests, user, ...rest } = d;
  return {
    ...rest,
    ownerName: d.ownerStaffId ? staffNames.get(d.ownerStaffId) || null : null,
    account: user ? { plan: user.accountType, planExpiresAt: user.planExpiresAt, status: user.accountStatus } : null,
    nextAppointment: appointments[0] || null,
    invoicePending: invoiceRequests.length > 0,
    probability: STAGE_PROBABILITY[d.stage] ?? 0,
    flags: dealFlags(d, now),
  };
}

export { CARD_SELECT };

export async function staffNameMap(): Promise<Map<string, string>> {
  const rows = await prisma.staffUser.findMany({ select: { id: true, name: true, email: true } });
  return new Map(rows.map((r) => [r.id, r.name || r.email]));
}

/** The board: open stages in full (up to 300 each), Won/Lost of the last 90 days (up to 100). */
export async function listBoard(opts: { q?: string; ownerStaffId?: string; mine?: string }) {
  const where: Prisma.CrmDealWhereInput = {};
  if (opts.ownerStaffId) where.ownerStaffId = opts.ownerStaffId;
  if (opts.q) {
    const q = opts.q.slice(0, 100);
    where.OR = [
      { title: { contains: q, mode: 'insensitive' } },
      { contactName: { contains: q, mode: 'insensitive' } },
      { company: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
      { phone: { contains: q.replace(/\s/g, '') } },
    ];
  }
  const closedSince = new Date(Date.now() - 90 * DAY_MS);
  const [names, ...perStage] = await Promise.all([
    staffNameMap(),
    ...CRM_STAGES.map((stage) => prisma.crmDeal.findMany({
      where: { ...where, stage, ...(stage === 'won' || stage === 'lost' ? { stageChangedAt: { gte: closedSince } } : {}) },
      orderBy: stage === 'renewal' ? [{ renewalDueAt: 'asc' }, { updatedAt: 'desc' }] : [{ updatedAt: 'desc' }],
      take: stage === 'won' || stage === 'lost' ? 100 : 300,
      select: CARD_SELECT,
    })),
  ]);
  const counts = await prisma.crmDeal.groupBy({ by: ['stage'], where, _count: { _all: true } });
  const countOf = new Map(counts.map((c) => [c.stage, c._count._all]));
  return CRM_STAGES.map((stage, i) => ({ stage, total: countOf.get(stage) || 0, cards: perStage[i].map((d) => cardOut(d, names)) }));
}

export async function getDeal(id: string) {
  if (!UUID_RE.test(id)) throw new CrmError(404, 'NOT_FOUND', 'Card not found.');
  const d = await prisma.crmDeal.findUnique({ where: { id }, select: CARD_SELECT });
  if (!d) throw new CrmError(404, 'NOT_FOUND', 'Card not found.');
  const [names, activities, appointments, invoiceRequests] = await Promise.all([
    staffNameMap(),
    prisma.crmActivity.findMany({ where: { dealId: id }, orderBy: { createdAt: 'desc' }, take: 200 }),
    prisma.crmAppointment.findMany({ where: { dealId: id }, orderBy: { dueAt: 'desc' }, take: 100 }),
    listInvoiceRequests({ dealId: id }),
  ]);
  return {
    ...cardOut(d, names),
    activities,
    appointments: appointments.map((a) => ({ ...a, staffName: names.get(a.staffId) || null })),
    invoiceRequests,
  };
}

/** Sales numbers every CRM user may see (no platform revenue: that is Payments → analysis). */
export async function crmStats(staffId: string, now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const monthStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 330 * 60_000);
  const dayStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 330 * 60_000);
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);
  const since90 = new Date(now.getTime() - 90 * DAY_MS);
  const [byStage, signups7, wonMonth, won90, lost90, myDueToday, myOverdue, pendingInvoices, wonValue] = await Promise.all([
    prisma.crmDeal.groupBy({ by: ['stage'], _count: { _all: true } }),
    prisma.user.count({ where: { createdAt: { gte: new Date(now.getTime() - 7 * DAY_MS) }, accountType: { not: 'admin' } } }),
    prisma.crmDeal.count({ where: { stage: 'won', stageChangedAt: { gte: monthStart } } }),
    prisma.crmDeal.count({ where: { stage: 'won', stageChangedAt: { gte: since90 } } }),
    prisma.crmDeal.count({ where: { stage: 'lost', stageChangedAt: { gte: since90 } } }),
    prisma.crmAppointment.count({ where: { staffId, doneAt: null, dueAt: { gte: dayStart, lt: dayEnd } } }),
    prisma.crmAppointment.count({ where: { staffId, doneAt: null, dueAt: { lt: now } } }),
    prisma.crmInvoiceRequest.count({ where: { status: 'pending' } }),
    prisma.crmDeal.aggregate({ where: { stage: 'won', stageChangedAt: { gte: monthStart } }, _sum: { valueInr: true } }),
  ]);
  const stageCount = Object.fromEntries(CRM_STAGES.map((s) => [s, 0])) as Record<CrmStage, number>;
  for (const r of byStage) if ((CRM_STAGES as readonly string[]).includes(r.stage)) stageCount[r.stage as CrmStage] = r._count._all;
  const open = OPEN_STAGES.reduce((n, s) => n + stageCount[s], 0);
  return {
    byStage: stageCount,
    openDeals: open,
    signupsLast7Days: signups7,
    wonThisMonth: wonMonth,
    wonValueThisMonthInr: Math.round(wonValue._sum.valueInr || 0),
    winRate90Days: won90 + lost90 ? Math.round((won90 / (won90 + lost90)) * 1000) / 10 : null,
    renewalsDue: stageCount.renewal,
    myAppointmentsToday: myDueToday,
    myAppointmentsOverdue: myOverdue,
    invoiceRequestsPending: pendingInvoices,
  };
}

// ── Card actions ────────────────────────────────

export async function createDeal(input: any, ctx: CrmCtx) {
  const fields = contactFields(input || {}, false);
  const stage = input?.stage === undefined ? 'lead' : stageOf(input.stage);
  if (stage === 'won' || stage === 'lost' || stage === 'renewal') throw invalid('A new card starts in an open stage.');
  let userId: string | null = null;
  if (input?.userId) {
    userId = String(input.userId);
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, crmDeal: { select: { id: true } } } });
    if (!u) throw new CrmError(404, 'NOT_FOUND', 'Customer account not found.');
    if (u.crmDeal) throw new CrmError(409, 'ALREADY_ON_BOARD', 'This customer already has a card.');
  }
  const ownerStaffId = input?.ownerStaffId ? (await assignableStaff(String(input.ownerStaffId))).id : ctx.staff.id;
  await refuseDuplicates(fields, input);
  try {
    return await prisma.$transaction(async (tx) => {
      const d = await tx.crmDeal.create({ data: { ...fields, title: fields.title!, stage, source: 'manual', userId, ownerStaffId, createdByStaffId: ctx.staff.id, lastActivityAt: new Date() } });
      await activity(tx, d.id, ctx, 'created', 'Card added.', null, stage);
      return d;
    });
  } catch (err: any) {
    if (err?.code === 'P2002') throw new CrmError(409, 'ALREADY_ON_BOARD', 'This customer already has a card.');
    throw err;
  }
}

export async function updateDeal(id: string, input: any, ctx: CrmCtx) {
  const fields = contactFields(input || {}, true);
  const data: Prisma.CrmDealUncheckedUpdateInput = { ...fields };
  const changes: string[] = Object.keys(fields);
  if (input?.ownerStaffId !== undefined) {
    data.ownerStaffId = input.ownerStaffId ? (await assignableStaff(String(input.ownerStaffId))).id : null;
    changes.push('owner');
  }
  if (input?.userId !== undefined) {
    if (input.userId) {
      const u = await prisma.user.findUnique({ where: { id: String(input.userId) }, select: { id: true, crmDeal: { select: { id: true } } } });
      if (!u) throw new CrmError(404, 'NOT_FOUND', 'Customer account not found.');
      if (u.crmDeal && u.crmDeal.id !== id) throw new CrmError(409, 'ALREADY_ON_BOARD', 'That customer already has another card.');
      data.userId = u.id;
    } else data.userId = null;
    changes.push('account');
  }
  if (!changes.length) throw invalid('Nothing to change.');
  const exists = await prisma.crmDeal.findUnique({ where: { id }, select: { id: true } });
  if (!exists) throw new CrmError(404, 'NOT_FOUND', 'Card not found.');
  if (fields.email || fields.phone) await refuseDuplicates({ email: fields.email, phone: fields.phone }, input, id);
  return prisma.$transaction(async (tx) => {
    const d = await tx.crmDeal.update({ where: { id }, data });
    await activity(tx, id, ctx, changes.includes('owner') && changes.length === 1 ? 'assign' : 'note', `Changed: ${changes.join(', ')}.`);
    return d;
  });
}

/** Moves a card. `fromStage` (what the person saw) stops two people moving the same card at once. */
export async function moveDeal(id: string, input: any, ctx: CrmCtx) {
  const to = stageOf(input?.stage);
  const from = input?.fromStage === undefined ? undefined : stageOf(input.fromStage);
  const lostReason = to === 'lost' ? text(input?.lostReason, 'Reason for losing the deal', 3, 300, true) : null;
  const comment = note(input?.note, 'Note', 2000, false);
  const d = await prisma.crmDeal.findUnique({ where: { id }, select: { id: true, stage: true, siteLeadId: true } });
  if (!d) throw new CrmError(404, 'NOT_FOUND', 'Card not found.');
  if (from && d.stage !== from) throw new CrmError(409, 'STAGE_CHANGED', 'Someone else moved this card a moment ago. The board has been refreshed.');
  if (d.stage === to) return d;
  return prisma.$transaction(async (tx) => {
    const r = await tx.crmDeal.updateMany({ where: { id, stage: d.stage }, data: { stage: to, stageChangedAt: new Date(), lostReason: to === 'lost' ? lostReason : null } });
    if (r.count !== 1) throw new CrmError(409, 'STAGE_CHANGED', 'Someone else moved this card a moment ago. The board has been refreshed.');
    await activity(tx, id, ctx, 'stage', [lostReason ? `Lost: ${lostReason}` : null, comment].filter(Boolean).join(' — ') || null, d.stage, to);
    // Keep the Website leads page in step with the board.
    if (d.siteLeadId) {
      const leadStatus = to === 'won' || to === 'lost' ? 'closed' : to === 'lead' ? null : 'contacted';
      if (leadStatus) await tx.siteChatLead.updateMany({ where: { id: d.siteLeadId, status: { not: leadStatus } }, data: { status: leadStatus } });
    }
    return tx.crmDeal.findUnique({ where: { id } });
  });
}

const OUTCOME_LABEL: Record<string, string> = { connected: 'Connected', no_answer: 'No answer', busy: 'Busy', call_back: 'Asked to call back', wrong_number: 'Wrong number' };

/** A note, or a logged call / email / meeting (a call has an outcome). Marks the card touched. */
export async function addNote(id: string, input: any, ctx: CrmCtx) {
  const type = input?.type === undefined ? 'note' : String(input.type);
  if (!(LOG_TYPES as readonly string[]).includes(type)) throw invalid(`type must be one of ${LOG_TYPES.join(', ')}.`);
  const outcome = type === 'call' ? pick(input?.outcome, 'Call outcome', CALL_OUTCOMES) : null;
  if (type === 'call' && !outcome) throw invalid('Pick how the call went.');
  const summary = note(input?.body, type === 'note' ? 'Note' : 'Summary', 2000, type !== 'call');
  const body = [outcome ? `${OUTCOME_LABEL[outcome]}.` : null, summary].filter(Boolean).join(' ');
  const d = await prisma.crmDeal.findUnique({ where: { id }, select: { id: true } });
  if (!d) throw new CrmError(404, 'NOT_FOUND', 'Card not found.');
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    await tx.crmDeal.update({ where: { id }, data: { lastActivityAt: now } });
    return tx.crmActivity.create({ data: { dealId: id, type, body, staffId: ctx.staff.id, staffEmail: ctx.staff.email, createdAt: now } });
  });
}

/** Gives up to 200 cards to one owner (or to nobody) in one go; one timeline entry per card. */
export async function bulkAssign(input: any, ctx: CrmCtx) {
  const ids: unknown[] = Array.isArray(input?.ids) ? input.ids : [];
  if (!ids.length || ids.length > 200 || !ids.every((x) => typeof x === 'string' && UUID_RE.test(x))) throw invalid('Pick 1-200 cards.');
  const unique = [...new Set(ids as string[])];
  const owner = input?.ownerStaffId ? await assignableStaff(String(input.ownerStaffId)) : null;
  const label = owner ? owner.name || owner.email : 'nobody';
  return prisma.$transaction(async (tx) => {
    const found = await tx.crmDeal.findMany({ where: { id: { in: unique } }, select: { id: true, ownerStaffId: true } });
    const toChange = found.filter((d) => d.ownerStaffId !== (owner?.id ?? null));
    if (toChange.length) await tx.crmDeal.updateMany({ where: { id: { in: toChange.map((d) => d.id) } }, data: { ownerStaffId: owner?.id ?? null } });
    for (const d of toChange) await activity(tx, d.id, ctx, 'assign', `Owner set to ${label} (bulk).`);
    return { updated: toChange.length, unchanged: found.length - toChange.length, notFound: unique.length - found.length };
  }, { timeout: 30_000 });
}

/** Erasure of a prospect card (DPDP request). Cards of accounts go with the account. */
export async function deleteDeal(id: string, reason: string, ctx: CrmCtx) {
  return withAudit({ ...ctx, action: 'crm:deal_delete', targetType: 'CrmDeal', targetId: id, reason }, async (tx) => {
    const d = await tx.crmDeal.findUnique({ where: { id }, select: { userId: true, siteLeadId: true, stage: true, source: true, createdAt: true } });
    if (!d) throw new CrmError(404, 'NOT_FOUND', 'Card not found.');
    if (d.userId) throw new CrmError(409, 'ACCOUNT_CARD', 'This card belongs to a customer account. Move it to Lost instead; it is deleted with the account.');
    await tx.crmDeal.delete({ where: { id } });
    // The website lead holds the same personal data: erase it too.
    if (d.siteLeadId) await tx.siteChatLead.deleteMany({ where: { id: d.siteLeadId } });
    return { result: true, before: { stage: d.stage, source: d.source, createdAt: d.createdAt }, after: { deleted: true, leadDeleted: Boolean(d.siteLeadId) } };
  });
}

// ── Appointments & reminders ────────────────────

export async function createAppointment(dealId: string, input: any, ctx: CrmCtx) {
  const kind = input?.kind === undefined ? 'follow_up' : String(input.kind);
  if (!(APPOINTMENT_KINDS as readonly string[]).includes(kind)) throw invalid(`kind must be one of ${APPOINTMENT_KINDS.join(', ')}.`);
  const dueAt = new Date(String(input?.dueAt || ''));
  const now = Date.now();
  if (Number.isNaN(dueAt.getTime())) throw invalid('Pick a date and time.');
  if (dueAt.getTime() < now - 5 * 60_000 || dueAt.getTime() > now + 366 * DAY_MS) throw invalid('The time must be from now up to one year ahead.');
  const body = note(input?.note, 'Note', 1000, false);
  const staffId = input?.staffId && input.staffId !== ctx.staff.id ? (await assignableStaff(String(input.staffId))).id : ctx.staff.id;
  const d = await prisma.crmDeal.findUnique({ where: { id: dealId }, select: { id: true } });
  if (!d) throw new CrmError(404, 'NOT_FOUND', 'Card not found.');
  return prisma.$transaction(async (tx) => {
    const a = await tx.crmAppointment.create({ data: { dealId, staffId, createdByStaffId: ctx.staff.id, kind, dueAt, note: body } });
    await activity(tx, dealId, ctx, 'appointment', `${kind.replace('_', '-')} set for ${dueAt.toISOString()}${body ? `: ${body}` : ''}`);
    await tx.crmDeal.update({ where: { id: dealId }, data: { updatedAt: new Date() } });
    return a;
  });
}

/** Marks an appointment done (or not done). Only the person it is for, or owner/admin. */
export async function setAppointmentDone(id: string, done: boolean, ctx: CrmCtx) {
  const a = await prisma.crmAppointment.findUnique({ where: { id } });
  if (!a) throw new CrmError(404, 'NOT_FOUND', 'Appointment not found.');
  if (a.staffId !== ctx.staff.id && !['owner', 'admin'].includes(ctx.staff.role)) {
    throw new CrmError(403, 'FORBIDDEN', 'Only the person this reminder is for (or an owner/admin) can close it.');
  }
  return prisma.$transaction(async (tx) => {
    const r = await tx.crmAppointment.update({ where: { id }, data: { doneAt: done ? new Date() : null } });
    await activity(tx, a.dealId, ctx, 'appointment', `${a.kind.replace('_', '-')} of ${a.dueAt.toISOString()} marked ${done ? 'done' : 'not done'}.`);
    return r;
  });
}

/**
 * Reschedules / edits an open reminder (snooze too). Only the person it is for, or owner/admin.
 * A new time means a new reminder email (the claim is cleared).
 */
export async function updateAppointment(id: string, input: any, ctx: CrmCtx) {
  const a = await prisma.crmAppointment.findUnique({ where: { id } });
  if (!a) throw new CrmError(404, 'NOT_FOUND', 'Appointment not found.');
  if (a.staffId !== ctx.staff.id && !['owner', 'admin'].includes(ctx.staff.role)) {
    throw new CrmError(403, 'FORBIDDEN', 'Only the person this reminder is for (or an owner/admin) can change it.');
  }
  if (a.doneAt) throw new CrmError(409, 'ALREADY_DONE', 'This reminder is already done. Add a new one instead.');
  const data: Prisma.CrmAppointmentUncheckedUpdateInput = {};
  const parts: string[] = [];
  if (input?.dueAt !== undefined) {
    const dueAt = new Date(String(input.dueAt));
    const now = Date.now();
    if (Number.isNaN(dueAt.getTime())) throw invalid('Pick a date and time.');
    if (dueAt.getTime() < now - 5 * 60_000 || dueAt.getTime() > now + 366 * DAY_MS) throw invalid('The time must be from now up to one year ahead.');
    data.dueAt = dueAt;
    data.remindedAt = null;
    parts.push(`moved to ${dueAt.toISOString()}`);
  }
  if (input?.kind !== undefined) {
    data.kind = pick(input.kind, 'kind', APPOINTMENT_KINDS) || a.kind;
    parts.push(`type ${String(data.kind).replace('_', '-')}`);
  }
  if (input?.note !== undefined) { data.note = note(input.note, 'Note', 1000, false); parts.push('note'); }
  if (input?.staffId !== undefined && input.staffId !== a.staffId) {
    data.staffId = (await assignableStaff(String(input.staffId))).id;
    data.remindedAt = null;
    parts.push('assignee');
  }
  if (!parts.length) throw invalid('Nothing to change.');
  return prisma.$transaction(async (tx) => {
    const r = await tx.crmAppointment.update({ where: { id }, data });
    await activity(tx, a.dealId, ctx, 'appointment', `${a.kind.replace('_', '-')} of ${a.dueAt.toISOString()} changed: ${parts.join(', ')}.`);
    return r;
  });
}

/** My reminders: overdue and the next 14 days. */
export async function myAppointments(staffId: string, now = new Date()) {
  const rows = await prisma.crmAppointment.findMany({
    where: { staffId, doneAt: null, dueAt: { lte: new Date(now.getTime() + 14 * DAY_MS) } },
    orderBy: { dueAt: 'asc' },
    take: 200,
    include: { deal: { select: { id: true, title: true, stage: true, phone: true } } },
  });
  return rows;
}

const REMIND_BEFORE_MS = 30 * 60_000;
let missingKeyLogged = false;

/**
 * Emails each staff member about their appointments due in the next 30 minutes, once each. The
 * claim (remindedAt) is set before sending, so two servers never send the same reminder twice; a
 * failed send is released for the next run.
 */
export async function sendDueReminders(now = new Date()): Promise<number> {
  const due = await prisma.crmAppointment.findMany({
    where: { doneAt: null, remindedAt: null, dueAt: { lte: new Date(now.getTime() + REMIND_BEFORE_MS), gte: new Date(now.getTime() - 60 * 60_000) } },
    include: { deal: { select: { title: true, phone: true, company: true } } },
    take: 100,
  });
  if (!due.length) return 0;
  const key = process.env.RESEND_API_KEY;
  const staff = new Map((await prisma.staffUser.findMany({ where: { id: { in: due.map((a) => a.staffId) } }, select: { id: true, email: true, name: true, status: true } })).map((s) => [s.id, s]));
  const consoleUrl = adminOriginsFrom(process.env.ADMIN_ORIGIN)[0];
  let sent = 0;
  for (const a of due) {
    const claim = await prisma.crmAppointment.updateMany({ where: { id: a.id, remindedAt: null }, data: { remindedAt: now } });
    if (claim.count !== 1) continue;
    const person = staff.get(a.staffId);
    if (!key || !person || person.status === 'disabled') {
      if (!key && !missingKeyLogged && process.env.NODE_ENV !== 'test') {
        missingKeyLogged = true;
        logger.warn('[CRM] RESEND_API_KEY is not set: appointment reminders show in the console only');
      }
      continue;
    }
    const when = a.dueAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    try {
      const result = await new Resend(key).emails.send({
        from: process.env.RESEND_FROM_EMAIL || 'Claritiy Voice <notifications@claritiy.com>',
        to: person.email,
        subject: `Reminder: ${a.kind.replace('_', '-')} with ${a.deal.title} at ${when} IST`.slice(0, 180),
        text: [
          `Hi ${person.name || ''},`.trim(),
          '',
          `${a.kind.replace('_', '-')} with ${a.deal.title}${a.deal.company && a.deal.company !== a.deal.title ? ` (${a.deal.company})` : ''} at ${when} IST.`,
          a.deal.phone ? `Phone: ${a.deal.phone}` : '',
          a.note ? `Note: ${a.note}` : '',
          '',
          consoleUrl ? `Open the CRM: ${consoleUrl}/crm` : 'Open the admin console → Sales CRM.',
        ].filter((l, i, arr) => l !== '' || arr[i - 1] !== '').join('\n'),
      });
      if (result.error) throw new Error(String(result.error.message || result.error));
      sent++;
    } catch (err: any) {
      logger.warn('[CRM] reminder email failed; will retry', { appointmentId: a.id, error: String(err?.message || err).slice(0, 160) });
      await prisma.crmAppointment.updateMany({ where: { id: a.id, remindedAt: now }, data: { remindedAt: null } });
    }
  }
  return sent;
}

let reminderTimer: NodeJS.Timeout | null = null;
/** Every minute: reminder emails. Started once at boot (index.ts). */
export function startCrmReminderWorker(): void {
  if (reminderTimer) return;
  reminderTimer = setInterval(() => {
    sendDueReminders().catch((err) => logger.warn('[CRM] reminder run failed', { error: String(err?.message || err) }));
    // Daily digest from 9:00 IST, once per person per day (crmInsights imports this module).
    import('./crmInsights')
      .then((m) => m.sendDailyDigests())
      .catch((err) => logger.warn('[CRM] daily digest run failed', { error: String(err?.message || err) }));
  }, 60_000);
  reminderTimer.unref?.();
}

// ── Invoice requests ────────────────────────────

export async function listInvoiceRequests(opts: { status?: string; dealId?: string }) {
  const where: Prisma.CrmInvoiceRequestWhereInput = {};
  if (opts.status && opts.status !== 'all') where.status = opts.status;
  if (opts.dealId) where.dealId = opts.dealId;
  const rows = await prisma.crmInvoiceRequest.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 200,
    include: { deal: { select: { id: true, title: true, userId: true, stage: true } } },
  });
  const links = new Map((await prisma.paymentLink.findMany({ where: { id: { in: rows.map((r) => r.paymentLinkId).filter((x): x is string => Boolean(x)) } }, select: { id: true, status: true, shortUrl: true, amountInr: true, expiresAt: true } })).map((l) => [l.id, l]));
  return Promise.all(rows.map(async (r) => {
    const plan = r.deal.userId ? await resolveSellablePlan(r.planKey, r.deal.userId) : null;
    return {
      ...r,
      planName: plan?.name || r.planKey,
      // The price the link will charge, computed by the server (never entered by staff).
      amountInr: plan ? discountedPrice(plan.priceInr, r.discountPercent) : null,
      paymentLink: r.paymentLinkId ? links.get(r.paymentLinkId) || null : null,
    };
  }));
}

export async function requestInvoice(dealId: string, input: any, ctx: CrmCtx) {
  const idem = typeof input?.idempotencyKey === 'string' && /^[A-Za-z0-9_:.-]{8,128}$/.test(input.idempotencyKey) ? input.idempotencyKey : null;
  if (!idem) throw invalid('A request key is required (refresh the page and try again).');
  const prior = await prisma.crmInvoiceRequest.findUnique({ where: { idempotencyKey: idem } });
  if (prior) return prior; // a double click or a retry
  const planKey = text(input?.planKey, 'Plan', 2, 60, true)!.toLowerCase();
  const discountPercent = input?.discountPercent === undefined || input.discountPercent === '' ? 0 : Number(input.discountPercent);
  if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) throw invalid('Discount must be 0-100%.');
  const comment = note(input?.note, 'Note', 1000, false);
  const d = await prisma.crmDeal.findUnique({ where: { id: dealId }, select: { id: true, stage: true, userId: true, user: { select: { accountStatus: true } } } });
  if (!d) throw new CrmError(404, 'NOT_FOUND', 'Card not found.');
  if (!d.userId) throw new CrmError(409, 'NO_ACCOUNT', 'Link this card to the customer’s account first (the customer signs up, then you link the card). The invoice is issued to that account.');
  if (d.user?.accountStatus === 'suspended') throw new CrmError(409, 'ACCOUNT_SUSPENDED', 'This account is suspended. Restore it before requesting an invoice.');
  const plan = await resolveSellablePlan(planKey, d.userId);
  if (!plan) throw new CrmError(400, 'PLAN_UNKNOWN', 'Unknown or inactive plan, or a custom plan made for another customer.');
  const open = await prisma.crmInvoiceRequest.findFirst({ where: { dealId, status: { in: ['pending', 'processing'] } }, select: { id: true } });
  if (open) throw new CrmError(409, 'REQUEST_OPEN', 'This card already has an invoice request waiting for approval.');
  try {
    return await prisma.$transaction(async (tx) => {
      const r = await tx.crmInvoiceRequest.create({ data: { dealId, requestedByStaffId: ctx.staff.id, requestedByEmail: ctx.staff.email, planKey: plan.key, discountPercent, note: comment, idempotencyKey: idem } });
      await activity(tx, dealId, ctx, 'invoice_request', `Invoice requested: ${plan.name}${discountPercent ? ` with ${discountPercent}% off` : ''} (${discountedPrice(plan.priceInr, discountPercent).toLocaleString('en-IN')} INR).${comment ? ` ${comment}` : ''}`);
      if (d.stage !== 'invoice') {
        await tx.crmDeal.update({ where: { id: dealId }, data: { stage: 'invoice', stageChangedAt: new Date(), planKey: plan.key } });
        await activity(tx, dealId, ctx, 'stage', 'Moved by the invoice request.', d.stage, 'invoice');
      }
      return r;
    });
  } catch (err: any) {
    if (err?.code === 'P2002') return prisma.crmInvoiceRequest.findUnique({ where: { idempotencyKey: idem } });
    throw err;
  }
}

/**
 * Owner/admin/finance decide. Approve → a proforma invoice with a Razorpay payment link (server
 * price, the approver's discount cap; docs/INVOICING.md), emailed with its PDF. One request can
 * never create two: the request is claimed (pending → processing) before the gateway is called and
 * released if that fails; a retry reuses the proforma already made for it.
 */
export async function decideInvoiceRequest(id: string, input: any, ctx: CrmCtx) {
  const decision = input?.decision;
  if (decision !== 'approve' && decision !== 'reject') throw invalid('decision must be approve or reject.');
  const decisionNote = decision === 'reject' ? note(input?.note, 'Reason', 500, true) : note(input?.note, 'Note', 500, false);
  if (decision === 'reject' && (decisionNote || '').length < 3) throw invalid('Say why the request is rejected (3+ characters).');
  const expiresInDays = input?.expiresInDays === undefined || input.expiresInDays === '' ? 7 : Number(input.expiresInDays);
  if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 30) throw invalid('The link must expire in 1-30 days.');
  const r = await prisma.crmInvoiceRequest.findUnique({ where: { id }, include: { deal: { select: { id: true, userId: true, title: true } } } });
  if (!r) throw new CrmError(404, 'NOT_FOUND', 'Invoice request not found.');
  if (r.status !== 'pending') throw new CrmError(409, 'ALREADY_DECIDED', `This request is already ${r.status}.`);
  // Four-eyes rule: only the owner may approve their own request.
  if (decision === 'approve' && r.requestedByStaffId === ctx.staff.id && ctx.staff.role !== 'owner') {
    throw new CrmError(403, 'OWN_REQUEST', 'Someone else must approve an invoice you requested.');
  }

  if (decision === 'reject') {
    return prisma.$transaction(async (tx) => {
      const u = await tx.crmInvoiceRequest.updateMany({ where: { id, status: 'pending' }, data: { status: 'rejected', decidedByStaffId: ctx.staff.id, decidedByEmail: ctx.staff.email, decidedAt: new Date(), decisionNote } });
      if (u.count !== 1) throw new CrmError(409, 'ALREADY_DECIDED', 'This request was decided a moment ago.');
      await activity(tx, r.dealId, ctx, 'invoice_request', `Invoice request rejected: ${decisionNote}`);
      return tx.crmInvoiceRequest.findUnique({ where: { id } });
    });
  }

  if (!r.deal.userId) throw new CrmError(409, 'NO_ACCOUNT', 'The card is no longer linked to a customer account.');
  const claim = await prisma.crmInvoiceRequest.updateMany({ where: { id, status: 'pending' }, data: { status: 'processing' } });
  if (claim.count !== 1) throw new CrmError(409, 'ALREADY_DECIDED', 'This request was decided a moment ago.');
  let sent;
  try {
    const existing = await prisma.proformaInvoice.findUnique({ where: { crmInvoiceRequestId: id } });
    const pf = existing || await createProforma(
      // Place of supply: the customer's GSTIN state, else the supplier's state (address not on record).
      { customerUserId: r.deal.userId, crmDealId: r.dealId, lines: [{ kind: 'plan', planKey: r.planKey, discountPercent: r.discountPercent }], dueInDays: expiresInDays, notes: decisionNote, supplierStateFallback: true },
      ctx,
      { crmInvoiceRequestId: id }
    );
    sent = await sendProforma(pf.id, { expiresInDays }, ctx);
  } catch (err) {
    await prisma.crmInvoiceRequest.updateMany({ where: { id, status: 'processing' }, data: { status: 'pending' } });
    throw err;
  }
  const pf = sent.proforma;
  const link = pf.paymentLinkId ? await prisma.paymentLink.findUnique({ where: { id: pf.paymentLinkId } }) : null;
  return prisma.$transaction(async (tx) => {
    const done = await tx.crmInvoiceRequest.update({ where: { id }, data: { status: 'approved', decidedByStaffId: ctx.staff.id, decidedByEmail: ctx.staff.email, decidedAt: new Date(), decisionNote, paymentLinkId: pf.paymentLinkId } });
    await activity(tx, r.dealId, ctx, 'invoice_request', `Invoice approved: proforma ${pf.number} for ${(pf.totalPaise / 100).toLocaleString('en-IN')} INR ${sent.emailed ? `emailed to ${pf.sentTo}` : 'created (email not sent: download the PDF from Invoices)'} with a payment link${sent.testMode ? ' (test mode)' : ''}. The GST invoice is issued when it is paid.`);
    return { ...done, paymentLink: link, proforma: { id: pf.id, number: pf.number }, emailed: sent.emailed, testMode: sent.testMode };
  });
}

export async function cancelInvoiceRequest(id: string, ctx: CrmCtx) {
  const r = await prisma.crmInvoiceRequest.findUnique({ where: { id } });
  if (!r) throw new CrmError(404, 'NOT_FOUND', 'Invoice request not found.');
  if (r.requestedByStaffId !== ctx.staff.id && !['owner', 'admin'].includes(ctx.staff.role)) throw new CrmError(403, 'FORBIDDEN', 'Only the person who asked (or an owner/admin) can cancel it.');
  return prisma.$transaction(async (tx) => {
    const u = await tx.crmInvoiceRequest.updateMany({ where: { id, status: 'pending' }, data: { status: 'cancelled', decidedByStaffId: ctx.staff.id, decidedByEmail: ctx.staff.email, decidedAt: new Date() } });
    if (u.count !== 1) throw new CrmError(409, 'ALREADY_DECIDED', `This request is already ${r.status}.`);
    await activity(tx, r.dealId, ctx, 'invoice_request', 'Invoice request cancelled.');
    return tx.crmInvoiceRequest.findUnique({ where: { id } });
  });
}

/** Staff who can hold cards (for the owner / assignee pickers). */
export async function crmStaff() {
  const rows = await prisma.staffUser.findMany({ where: { status: { not: 'disabled' } }, select: { id: true, name: true, email: true, role: true }, orderBy: { name: 'asc' } });
  return rows.filter((r) => hasPermission(r.role, 'crm:edit'));
}

// ── Retention ───────────────────────────────────

/** Deletes prospect cards (no account) unchanged for 12 months. Run hourly by DataRetentionJob. */
export async function purgeExpiredCrmDeals(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - CRM_RETENTION_DAYS * DAY_MS);
  const r = await prisma.crmDeal.deleteMany({ where: { userId: null, updatedAt: { lt: cutoff } } });
  if (r.count) logger.info('[CRM] expired prospect cards deleted (12-month retention)', { count: r.count });
  return r.count;
}
