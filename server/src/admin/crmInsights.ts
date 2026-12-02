/**
 * Sales CRM workspace (owner request 2026-12-02: "make it like Zoho, easy to use, send reminders,
 * smart, accurate data"): list view with filters, activities, smart suggestions, reports and
 * forecast, and the daily digest email. Card rules and actions live in ./crm.ts.
 *
 * Every number here comes from CRM records (stage, staff-entered expected value, dates, timeline);
 * platform revenue stays in Payments → analysis (payments:analytics).
 */
import { Resend } from 'resend';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { adminOriginsFrom } from '../config/cors';
import { hasPermission } from './permissions';
import {
  ACTIVE_STAGES, CARD_SELECT, CRM_STAGES, CrmError, LEAD_SOURCES, RATINGS, STAGE_PROBABILITY, STALE_DAYS, cardOut, dealFlags, staffNameMap,
} from './crm';

const DAY_MS = 86_400_000;
const IST_MS = 330 * 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = (m: string) => new CrmError(400, 'VALIDATION_ERROR', m);

/** Start of the IST day containing `d`, as a UTC instant. */
export function istDayStart(d: Date): Date {
  const ist = new Date(d.getTime() + IST_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_MS);
}
function istMonthStart(d: Date, addMonths = 0): Date {
  const ist = new Date(d.getTime() + IST_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + addMonths, 1) - IST_MS);
}
const istDayKey = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);

// ── List view ───────────────────────────────────

export const LIST_FILTERS = ['untouched', 'no_next_step', 'overdue', 'closing_month', 'hot', 'new_7d', 'open'] as const;
const SORTS: Record<string, string> = {
  updated: 'updatedAt', created: 'createdAt', name: 'title', value: 'valueInr', close: 'expectedCloseAt', activity: 'lastActivityAt', stage: 'stage',
};

function csv(v: unknown): string[] {
  return typeof v === 'string' && v.trim() ? v.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20) : [];
}

/**
 * Filtered, sorted, paged card list (Zoho "list view"). Query: q, stage (comma list), owner
 * (me | none | staff id), leadSource, rating, filter (comma list of LIST_FILTERS), sort, dir,
 * page (1+), pageSize (10-200).
 */
export async function listDeals(query: Record<string, unknown>, staffId: string, now = new Date()) {
  const where: Prisma.CrmDealWhereInput = {};
  const and: Prisma.CrmDealWhereInput[] = [];
  const stages = csv(query.stage);
  if (stages.some((s) => !(CRM_STAGES as readonly string[]).includes(s))) throw invalid(`stage must be among ${CRM_STAGES.join(', ')}.`);
  if (stages.length) where.stage = { in: stages };
  const owner = typeof query.owner === 'string' ? query.owner : '';
  if (owner === 'me') where.ownerStaffId = staffId;
  else if (owner === 'none') where.ownerStaffId = null;
  else if (owner) {
    if (!UUID_RE.test(owner)) throw invalid('owner must be me, none or a staff id.');
    where.ownerStaffId = owner;
  }
  const sources = csv(query.leadSource);
  if (sources.some((s) => !(LEAD_SOURCES as readonly string[]).includes(s))) throw invalid('Unknown lead source.');
  if (sources.length) where.leadSource = { in: sources };
  const ratings = csv(query.rating);
  if (ratings.some((s) => !(RATINGS as readonly string[]).includes(s))) throw invalid('Unknown rating.');
  if (ratings.length) where.rating = { in: ratings };
  if (typeof query.q === 'string' && query.q.trim()) {
    const q = query.q.trim().slice(0, 100);
    and.push({ OR: [
      { title: { contains: q, mode: 'insensitive' } },
      { contactName: { contains: q, mode: 'insensitive' } },
      { company: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
      { phone: { contains: q.replace(/\s/g, '') } },
    ] });
  }
  const filters = csv(query.filter);
  if (filters.some((f) => !(LIST_FILTERS as readonly string[]).includes(f))) throw invalid(`filter must be among ${LIST_FILTERS.join(', ')}.`);
  const active = { stage: { in: [...ACTIVE_STAGES] } };
  for (const f of filters) {
    if (f === 'open') and.push(active);
    if (f === 'untouched') and.push(active, { OR: [{ lastActivityAt: null }, { lastActivityAt: { lt: new Date(now.getTime() - STALE_DAYS * DAY_MS) } }] });
    if (f === 'no_next_step') and.push(active, { appointments: { none: { doneAt: null } } });
    if (f === 'overdue') and.push({ appointments: { some: { doneAt: null, dueAt: { lt: now } } } });
    if (f === 'closing_month') and.push(active, { expectedCloseAt: { gte: istMonthStart(now), lt: istMonthStart(now, 1) } });
    if (f === 'hot') and.push({ rating: 'hot' });
    if (f === 'new_7d') and.push({ createdAt: { gte: new Date(now.getTime() - 7 * DAY_MS) } });
  }
  if (and.length) where.AND = and;

  const sortKey = typeof query.sort === 'string' && SORTS[query.sort] ? SORTS[query.sort] : 'updatedAt';
  const dir: Prisma.SortOrder = query.dir === 'asc' ? 'asc' : 'desc';
  const pageSize = Math.min(200, Math.max(10, Number(query.pageSize) || 50));
  const page = Math.max(1, Math.min(10_000, Math.floor(Number(query.page) || 1)));
  const orderBy: Prisma.CrmDealOrderByWithRelationInput[] = [
    { [sortKey]: ['valueInr', 'expectedCloseAt', 'lastActivityAt'].includes(sortKey) ? { sort: dir, nulls: 'last' } : dir } as Prisma.CrmDealOrderByWithRelationInput,
    { id: 'asc' },
  ];
  const [names, total, sum, rows] = await Promise.all([
    staffNameMap(),
    prisma.crmDeal.count({ where }),
    prisma.crmDeal.aggregate({ where, _sum: { valueInr: true } }),
    prisma.crmDeal.findMany({ where, orderBy, skip: (page - 1) * pageSize, take: pageSize, select: CARD_SELECT }),
  ]);
  return { rows: rows.map((d) => cardOut(d, names, now)), total, page, pageSize, totalValueInr: Math.round(sum._sum.valueInr || 0) };
}

// ── Activities (reminders across the team) ──────

export const ACTIVITY_WHEN = ['overdue', 'today', 'upcoming', 'done'] as const;

export async function listActivities(query: Record<string, unknown>, staffId: string, now = new Date()) {
  const when = typeof query.when === 'string' && (ACTIVITY_WHEN as readonly string[]).includes(query.when) ? query.when : 'today';
  const scope = query.scope === 'all' ? 'all' : 'mine';
  const where: Prisma.CrmAppointmentWhereInput = scope === 'mine' ? { staffId } : {};
  const dayStart = istDayStart(now);
  const dayEnd = new Date(dayStart.getTime() + DAY_MS);
  if (when === 'overdue') Object.assign(where, { doneAt: null, dueAt: { lt: now } });
  if (when === 'today') Object.assign(where, { doneAt: null, dueAt: { gte: now, lt: dayEnd } });
  if (when === 'upcoming') Object.assign(where, { doneAt: null, dueAt: { gte: dayEnd } });
  if (when === 'done') Object.assign(where, { doneAt: { not: null, gte: new Date(now.getTime() - 30 * DAY_MS) } });
  const pageSize = Math.min(200, Math.max(10, Number(query.pageSize) || 50));
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const baseMine = scope === 'mine' ? { staffId } : {};
  const [names, total, rows, overdue, today, upcoming] = await Promise.all([
    staffNameMap(),
    prisma.crmAppointment.count({ where }),
    prisma.crmAppointment.findMany({
      where,
      orderBy: when === 'done' ? { doneAt: 'desc' } : { dueAt: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { deal: { select: { id: true, title: true, stage: true, phone: true, company: true, contactName: true } } },
    }),
    prisma.crmAppointment.count({ where: { ...baseMine, doneAt: null, dueAt: { lt: now } } }),
    prisma.crmAppointment.count({ where: { ...baseMine, doneAt: null, dueAt: { gte: now, lt: dayEnd } } }),
    prisma.crmAppointment.count({ where: { ...baseMine, doneAt: null, dueAt: { gte: dayEnd } } }),
  ]);
  return {
    rows: rows.map((a) => ({ ...a, staffName: names.get(a.staffId) || null })),
    total, page, pageSize, when, scope,
    counts: { overdue, today, upcoming },
  };
}

// ── Smart suggestions ───────────────────────────

const SEVERITY: Record<string, number> = { overdue: 1, renewal_due: 2, uncontacted: 3, hot_idle: 4, invoice_unpaid: 5, close_passed: 6, no_next_step: 7, stale: 8 };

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
  /** What the one-click button does in the console. */
  action: 'open' | 'schedule' | 'call';
  phone: string | null;
}

function ago(from: Date, now: Date): string {
  const mins = Math.floor((now.getTime() - from.getTime()) / 60_000);
  if (mins < 60) { const m = Math.max(1, mins); return `${m} minute${m === 1 ? '' : 's'}`; }
  const h = Math.floor(mins / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'}`;
  return `${Math.floor(h / 24)} days`;
}

/** 27 Nov 2026 (IST), for sentences people read. */
const readableDay = (d: Date) => d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });

/**
 * What to do next, worst first: one suggestion per card (its most urgent problem). `mine` limits
 * to cards owned by, or reminders assigned to, the staff member.
 */
export async function insights(opts: { staffId: string; mine: boolean; limit?: number }, now = new Date()): Promise<{ items: Insight[]; counts: Record<string, number> }> {
  const where: Prisma.CrmDealWhereInput = { stage: { in: [...ACTIVE_STAGES] } };
  if (opts.mine) where.OR = [{ ownerStaffId: opts.staffId }, { appointments: { some: { staffId: opts.staffId, doneAt: null } } }];
  const [names, deals] = await Promise.all([
    staffNameMap(),
    prisma.crmDeal.findMany({
      where,
      take: 3000,
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true, title: true, stage: true, ownerStaffId: true, createdAt: true, lastActivityAt: true, expectedCloseAt: true, rating: true, phone: true, source: true, renewalDueAt: true,
        appointments: { where: { doneAt: null }, orderBy: { dueAt: 'asc' }, take: 1, select: { dueAt: true, kind: true } },
        invoiceRequests: { where: { status: 'approved', paymentLinkId: { not: null } }, orderBy: { decidedAt: 'desc' }, take: 1, select: { decidedAt: true, paymentLinkId: true } },
      },
    }),
  ]);
  // Approved invoice links that are still unpaid after 3 days.
  const linkIds = deals.flatMap((d) => d.invoiceRequests.map((r) => r.paymentLinkId!)).filter(Boolean);
  const paid = new Set(linkIds.length ? (await prisma.paymentLink.findMany({ where: { id: { in: linkIds }, status: 'paid' }, select: { id: true } })).map((l) => l.id) : []);

  const items: Insight[] = [];
  const counts: Record<string, number> = {};
  for (const d of deals) {
    const flags = dealFlags(d, now);
    const inv = d.invoiceRequests[0];
    if (d.stage === 'invoice' && inv?.decidedAt && !paid.has(inv.paymentLinkId!) && now.getTime() - inv.decidedAt.getTime() > 3 * DAY_MS) flags.push('invoice_unpaid');
    if (d.stage === 'renewal' && !d.appointments[0]) flags.push('renewal_due');
    for (const f of new Set(flags)) counts[f] = (counts[f] || 0) + 1;
    const top = [...new Set(flags)].sort((a, b) => (SEVERITY[a] || 99) - (SEVERITY[b] || 99))[0];
    if (!top) continue;
    const last = d.lastActivityAt || d.createdAt;
    const next = d.appointments[0];
    const base = { type: top, dealId: d.id, title: d.title, stage: d.stage, ownerStaffId: d.ownerStaffId, ownerName: d.ownerStaffId ? names.get(d.ownerStaffId) || null : null, phone: d.phone };
    const map: Record<string, Pick<Insight, 'severity' | 'message' | 'suggestion' | 'action'>> = {
      overdue: { severity: 'high', message: `${next ? next.kind.replace('_', '-').replace(/^./, (c) => c.toUpperCase()) : 'A reminder'} was due ${next ? ago(next.dueAt, now) : ''} ago.`, suggestion: 'Do it now, or reschedule it so the customer is not forgotten.', action: 'open' },
      renewal_due: { severity: 'high', message: `Plan ends ${d.renewalDueAt ? (d.renewalDueAt > now ? `on ${readableDay(d.renewalDueAt)}` : `ended ${readableDay(d.renewalDueAt)}`) : 'soon'}; no renewal call planned.`, suggestion: 'Schedule a renewal call before the plan ends.', action: 'schedule' },
      uncontacted: { severity: 'high', message: `${d.source === 'signup' ? 'New sign-up' : 'New lead'} waiting ${ago(d.createdAt, now)} with no contact.`, suggestion: 'Call within the first day: replies drop fast after that.', action: d.phone ? 'call' : 'open' },
      hot_idle: { severity: 'high', message: `Hot deal untouched for ${ago(last, now)}.`, suggestion: 'Follow up today while interest is high.', action: d.phone ? 'call' : 'open' },
      invoice_unpaid: { severity: 'medium', message: `Payment link sent ${inv?.decidedAt ? ago(inv.decidedAt, now) : ''} ago and still unpaid.`, suggestion: 'Call to help them pay, or resend the link.', action: d.phone ? 'call' : 'open' },
      close_passed: { severity: 'medium', message: `Expected closing date ${d.expectedCloseAt ? readableDay(d.expectedCloseAt) : ''} has passed.`, suggestion: 'Update the closing date or the stage so the forecast stays accurate.', action: 'open' },
      no_next_step: { severity: 'medium', message: 'No next step planned.', suggestion: 'Schedule the next call, demo or follow-up.', action: 'schedule' },
      stale: { severity: 'medium', message: `No activity for ${ago(last, now)}.`, suggestion: 'Check in, or mark it lost if it is no longer real.', action: 'open' },
    };
    items.push({ ...base, ...map[top] });
  }
  items.sort((a, b) => (SEVERITY[a.type] || 99) - (SEVERITY[b.type] || 99));
  return { items: items.slice(0, Math.min(200, opts.limit || 100)), counts };
}

// ── Reports & forecast ──────────────────────────

const PIPELINE_STAGES = ['signup', 'lead', 'demo', 'follow_up', 'invoice', 'renewal'] as const;
const FUNNEL_ORDER = ['demo', 'follow_up', 'invoice', 'won'];

export async function reports(daysInput: unknown, now = new Date()) {
  const days = [30, 90, 180, 365].includes(Number(daysInput)) ? Number(daysInput) : 90;
  const since = new Date(now.getTime() - days * DAY_MS);
  const [names, openRows, createdRows, closedRows, doneByStaff, loggedByStaff, overdueByStaff] = await Promise.all([
    staffNameMap(),
    prisma.crmDeal.findMany({ where: { stage: { in: [...PIPELINE_STAGES] } }, select: { stage: true, valueInr: true, expectedCloseAt: true, ownerStaffId: true } }),
    prisma.crmDeal.findMany({
      where: { createdAt: { gte: since } },
      select: { id: true, stage: true, source: true, leadSource: true, valueInr: true, activities: { where: { toStage: { not: null } }, select: { toStage: true } } },
    }),
    prisma.crmDeal.findMany({ where: { stage: { in: ['won', 'lost'] }, stageChangedAt: { gte: since } }, select: { stage: true, valueInr: true, ownerStaffId: true, lostReason: true, createdAt: true, stageChangedAt: true } }),
    prisma.crmAppointment.groupBy({ by: ['staffId'], where: { doneAt: { gte: since } }, _count: { _all: true } }),
    prisma.crmActivity.groupBy({ by: ['staffId'], where: { createdAt: { gte: since }, staffId: { not: null }, type: { in: ['note', 'call', 'email', 'meeting'] } }, _count: { _all: true } }),
    prisma.crmAppointment.groupBy({ by: ['staffId'], where: { doneAt: null, dueAt: { lt: now } }, _count: { _all: true } }),
  ]);

  // Pipeline (now): count, value, weighted value per stage.
  const pipeline = PIPELINE_STAGES.map((stage) => {
    const rows = openRows.filter((r) => r.stage === stage);
    const value = rows.reduce((n, r) => n + (r.valueInr || 0), 0);
    return { stage, count: rows.length, valueInr: Math.round(value), weightedInr: Math.round((value * (STAGE_PROBABILITY[stage] ?? 0)) / 100), probability: STAGE_PROBABILITY[stage] ?? 0 };
  });

  // Forecast: open deals expected to close this IST month and next, weighted by stage.
  const forecast = [0, 1].map((m) => {
    const from = istMonthStart(now, m);
    const to = istMonthStart(now, m + 1);
    const rows = openRows.filter((r) => r.expectedCloseAt && r.expectedCloseAt >= from && r.expectedCloseAt < to);
    const value = rows.reduce((n, r) => n + (r.valueInr || 0), 0);
    const weighted = rows.reduce((n, r) => n + ((r.valueInr || 0) * (STAGE_PROBABILITY[r.stage] ?? 0)) / 100, 0);
    return { month: istDayKey(from).slice(0, 7), count: rows.length, valueInr: Math.round(value), weightedInr: Math.round(weighted) };
  });
  const missingCloseDate = openRows.filter((r) => !r.expectedCloseAt).length;

  // Funnel: of the cards created in the period, how many reached each step (any time since).
  const reached = (d: (typeof createdRows)[number], step: string) => {
    const seen = new Set([d.stage, ...d.activities.map((a) => a.toStage!)]);
    const idx = FUNNEL_ORDER.indexOf(step);
    return FUNNEL_ORDER.slice(idx).some((s) => seen.has(s));
  };
  const funnel = [
    { step: 'created', count: createdRows.length },
    ...FUNNEL_ORDER.map((step) => ({ step, count: createdRows.filter((d) => reached(d, step)).length })),
  ];

  // By lead source (cards created in the period).
  const sourceOf = (d: { leadSource: string | null; source: string }) => d.leadSource || (d.source === 'website_lead' ? 'website' : d.source === 'signup' ? 'signup' : 'unknown');
  const bySourceMap = new Map<string, { source: string; created: number; won: number; lost: number; wonValueInr: number }>();
  for (const d of createdRows) {
    const k = sourceOf(d);
    const r = bySourceMap.get(k) || { source: k, created: 0, won: 0, lost: 0, wonValueInr: 0 };
    r.created++;
    if (d.stage === 'won') { r.won++; r.wonValueInr += d.valueInr || 0; }
    if (d.stage === 'lost') r.lost++;
    bySourceMap.set(k, r);
  }
  const bySource = [...bySourceMap.values()]
    .map((r) => ({ ...r, wonValueInr: Math.round(r.wonValueInr), winRate: r.won + r.lost ? Math.round((r.won / (r.won + r.lost)) * 1000) / 10 : null }))
    .sort((a, b) => b.created - a.created);

  // Team leaderboard.
  const staffIds = new Set<string>([
    ...openRows.map((r) => r.ownerStaffId).filter((x): x is string => Boolean(x)),
    ...closedRows.map((r) => r.ownerStaffId).filter((x): x is string => Boolean(x)),
    ...doneByStaff.map((r) => r.staffId),
    ...loggedByStaff.map((r) => r.staffId!).filter(Boolean),
  ]);
  const cnt = (rows: Array<{ staffId: string | null; _count: { _all: number } }>, id: string) => rows.find((r) => r.staffId === id)?._count._all || 0;
  const team = [...staffIds].map((id) => {
    const open = openRows.filter((r) => r.ownerStaffId === id);
    const won = closedRows.filter((r) => r.ownerStaffId === id && r.stage === 'won');
    const lost = closedRows.filter((r) => r.ownerStaffId === id && r.stage === 'lost');
    return {
      staffId: id,
      name: names.get(id) || 'Former staff',
      openDeals: open.length,
      openValueInr: Math.round(open.reduce((n, r) => n + (r.valueInr || 0), 0)),
      won: won.length,
      wonValueInr: Math.round(won.reduce((n, r) => n + (r.valueInr || 0), 0)),
      lost: lost.length,
      activitiesDone: cnt(doneByStaff, id) + cnt(loggedByStaff, id),
      overdue: cnt(overdueByStaff, id),
    };
  }).sort((a, b) => b.wonValueInr - a.wonValueInr || b.won - a.won || b.activitiesDone - a.activitiesDone);

  // Why deals are lost (same wording grouped).
  const reasons = new Map<string, number>();
  for (const r of closedRows.filter((x) => x.stage === 'lost' && x.lostReason)) {
    const k = r.lostReason!.trim().toLowerCase().replace(/[.!]+$/, '').slice(0, 80);
    reasons.set(k, (reasons.get(k) || 0) + 1);
  }
  const lostReasons = [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 8);

  const won = closedRows.filter((r) => r.stage === 'won');
  const lost = closedRows.filter((r) => r.stage === 'lost');
  const cycle = won.length ? Math.round((won.reduce((n, r) => n + (r.stageChangedAt.getTime() - r.createdAt.getTime()), 0) / won.length / DAY_MS) * 10) / 10 : null;
  return {
    days,
    totals: {
      openDeals: openRows.length,
      pipelineValueInr: pipeline.reduce((n, p) => n + p.valueInr, 0),
      weightedValueInr: pipeline.reduce((n, p) => n + p.weightedInr, 0),
      won: won.length,
      wonValueInr: Math.round(won.reduce((n, r) => n + (r.valueInr || 0), 0)),
      lost: lost.length,
      winRate: won.length + lost.length ? Math.round((won.length / (won.length + lost.length)) * 1000) / 10 : null,
      avgDaysToWin: cycle,
      created: createdRows.length,
      missingCloseDate,
      missingValue: openRows.filter((r) => r.valueInr == null).length,
    },
    pipeline, forecast, funnel, bySource, team, lostReasons,
  };
}

// ── Daily digest email ──────────────────────────

const DIGEST_HOUR_IST = 9;
let digestKeyLogged = false;

/**
 * Once per IST day from 9:00, each active CRM user with something to do gets one email: overdue
 * and today's reminders plus their top suggestions. The crm_digests row (unique staff + day) is
 * the claim, so two servers or restarts never send it twice. Returns the number of emails sent.
 */
export async function sendDailyDigests(now = new Date()): Promise<number> {
  const ist = new Date(now.getTime() + IST_MS);
  if (ist.getUTCHours() < DIGEST_HOUR_IST) return 0;
  const day = istDayKey(now);
  const staff = (await prisma.staffUser.findMany({ where: { status: { not: 'disabled' } }, select: { id: true, email: true, name: true, role: true } }))
    .filter((s) => hasPermission(s.role, 'crm:edit'));
  if (!staff.length) return 0;
  const already = new Set((await prisma.crmDigest.findMany({ where: { day, staffId: { in: staff.map((s) => s.id) } }, select: { staffId: true } })).map((r) => r.staffId));
  const key = process.env.RESEND_API_KEY;
  const consoleUrl = adminOriginsFrom(process.env.ADMIN_ORIGIN)[0];
  const dayEnd = new Date(istDayStart(now).getTime() + DAY_MS);
  let sent = 0;
  for (const s of staff.filter((x) => !already.has(x.id))) {
    let claimId: string;
    try {
      claimId = (await prisma.crmDigest.create({ data: { staffId: s.id, day, outcome: 'pending' } })).id;
    } catch (err: any) {
      if (err?.code === 'P2002') continue; // another server claimed it
      throw err;
    }
    const finish = (outcome: string) => prisma.crmDigest.update({ where: { id: claimId }, data: { outcome } });
    const [due, tips] = await Promise.all([
      prisma.crmAppointment.findMany({
        where: { staffId: s.id, doneAt: null, dueAt: { lt: dayEnd } },
        orderBy: { dueAt: 'asc' },
        take: 30,
        include: { deal: { select: { title: true, phone: true } } },
      }),
      insights({ staffId: s.id, mine: true, limit: 10 }, now),
    ]);
    const tipItems = tips.items.filter((t) => t.type !== 'overdue');
    if (!due.length && !tipItems.length) { await finish('empty'); continue; }
    if (!key) {
      if (!digestKeyLogged && process.env.NODE_ENV !== 'test') { digestKeyLogged = true; logger.warn('[CRM] RESEND_API_KEY is not set: daily digests are not emailed'); }
      await finish('skipped');
      continue;
    }
    const time = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    const overdue = due.filter((a) => a.dueAt < now);
    const today = due.filter((a) => a.dueAt >= now);
    const lines = [
      `Good morning ${s.name || ''},`.trim(),
      '',
      `Your Claritiy sales day (${day}):`,
      overdue.length ? `\nOVERDUE (${overdue.length})` : '',
      ...overdue.map((a) => `- ${a.kind.replace('_', '-')} with ${a.deal.title} (was ${time(a.dueAt)})${a.deal.phone ? ` · ${a.deal.phone}` : ''}`),
      today.length ? `\nTODAY (${today.length})` : '',
      ...today.map((a) => `- ${time(a.dueAt)}: ${a.kind.replace('_', '-')} with ${a.deal.title}${a.deal.phone ? ` · ${a.deal.phone}` : ''}`),
      tipItems.length ? '\nSUGGESTED NEXT STEPS' : '',
      ...tipItems.map((t) => `- ${t.title}: ${t.message} ${t.suggestion}`),
      '',
      consoleUrl ? `Open your CRM: ${consoleUrl}/crm` : 'Open the admin console → Sales CRM.',
    ].filter((l) => l !== '');
    try {
      const result = await new Resend(key).emails.send({
        from: process.env.RESEND_FROM_EMAIL || 'Claritiy Voice <notifications@claritiy.com>',
        to: s.email,
        subject: `Your sales day: ${overdue.length} overdue, ${today.length} today, ${tipItems.length} suggestions`,
        text: lines.join('\n'),
      });
      if (result.error) throw new Error(String(result.error.message || result.error));
      await finish('sent');
      sent++;
    } catch (err: any) {
      // Kept as failed (not retried every minute); the console still shows everything.
      logger.warn('[CRM] daily digest email failed', { staffId: s.id, error: String(err?.message || err).slice(0, 160) });
      await finish('failed');
    }
  }
  return sent;
}

/** Validates an id list for routes. */
export function assertUuid(id: string): void {
  if (!UUID_RE.test(id)) throw new CrmError(404, 'NOT_FOUND', 'Not found.');
}
