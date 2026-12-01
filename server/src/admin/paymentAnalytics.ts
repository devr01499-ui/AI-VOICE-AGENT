/**
 * Payment records and analysis for the admin console (2026-12-01).
 *
 * One filter (date range in IST, search, status, plan, source) is shared by the payments list,
 * the summary and the CSV export, so the three always describe the same set of payments.
 * Amounts are rupees as stored on payment_transactions (GST-inclusive, as charged). A refund is
 * counted against the payment it reverses, i.e. in that payment's month.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const PAYMENT_STATUSES = ['completed', 'refund_pending', 'refunded'] as const;
/** Where a payment came from: checkout, a staff payment link, the payment check, a number purchase case. */
export const PAYMENT_SOURCES = ['self_serve', 'admin', 'reconciliation', 'number_purchase'] as const;

export interface PaymentFilter {
  start?: Date; // inclusive (00:00 IST of the "from" day)
  end?: Date; // exclusive (00:00 IST of the day after "to")
  q?: string;
  status?: string;
  plan?: string;
  source?: string;
}

/** "2026-04-01" (an IST calendar day) -> the UTC instant that day starts in India. */
function istDayStart(s: string): Date | null {
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - IST_OFFSET_MS;
  const d = new Date(t);
  // Reject 2026-02-31 and friends (Date.UTC rolls them over).
  return new Date(t + IST_OFFSET_MS).toISOString().slice(0, 10) === s ? d : null;
}

/** Reads ?from=&to=&q=&status=&plan=&source= ; returns the filter or the reasons it is invalid. */
export function parsePaymentFilter(query: Record<string, unknown>): { ok: true; filter: PaymentFilter } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const filter: PaymentFilter = {};
  const str = (k: string) => (typeof query[k] === 'string' ? (query[k] as string).trim() : '');
  const from = str('from');
  const to = str('to');
  if (from) {
    const d = istDayStart(from);
    if (d) filter.start = d; else errors.push('from must be a date like 2026-04-01.');
  }
  if (to) {
    const d = istDayStart(to);
    if (d) filter.end = new Date(d.getTime() + DAY_MS); else errors.push('to must be a date like 2026-03-31.');
  }
  if (filter.start && filter.end && filter.start >= filter.end) errors.push('from must be on or before to.');
  const q = str('q');
  if (q) filter.q = q.slice(0, 100);
  const status = str('status');
  if (status && status !== 'all') {
    if ((PAYMENT_STATUSES as readonly string[]).includes(status)) filter.status = status; else errors.push(`status must be one of ${PAYMENT_STATUSES.join(', ')}.`);
  }
  const plan = str('plan');
  if (plan && plan !== 'all') {
    if (/^[A-Za-z0-9_:. -]{1,60}$/.test(plan)) filter.plan = plan; else errors.push('plan is not a plan name.');
  }
  const source = str('source');
  if (source && source !== 'all') {
    if ((PAYMENT_SOURCES as readonly string[]).includes(source)) filter.source = source; else errors.push(`source must be one of ${PAYMENT_SOURCES.join(', ')}.`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, filter };
}

/** Prisma where clause for the list and the export. A search matches ids, invoice no. or customer. */
export async function paymentWhere(f: PaymentFilter): Promise<Prisma.PaymentTransactionWhereInput> {
  const and: Prisma.PaymentTransactionWhereInput[] = [];
  if (f.start || f.end) and.push({ createdAt: { ...(f.start ? { gte: f.start } : {}), ...(f.end ? { lt: f.end } : {}) } });
  if (f.status) and.push({ status: f.status });
  // Plan names are stored in mixed case ("growth" by older paths, "Growth" by checkout): one plan.
  if (f.plan) and.push({ planName: { equals: f.plan, mode: 'insensitive' } });
  if (f.source) and.push({ source: f.source });
  if (f.q) {
    const users = await prisma.user.findMany({
      where: { OR: [{ email: { contains: f.q, mode: 'insensitive' } }, { fullName: { contains: f.q, mode: 'insensitive' } }] },
      select: { id: true },
      take: 200,
    });
    and.push({
      OR: [
        { paymentId: { contains: f.q } },
        { orderId: { contains: f.q } },
        { invoice: { is: { invoiceNumber: { contains: f.q, mode: 'insensitive' } } } },
        ...(users.length ? [{ userId: { in: users.map((u) => u.id) } }] : []),
      ],
    });
  }
  return and.length ? { AND: and } : {};
}

/** Same filter in SQL (for the summary), on alias p = payment_transactions. */
async function filterSql(f: PaymentFilter): Promise<Prisma.Sql> {
  const parts: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (f.start) parts.push(Prisma.sql`p.created_at >= ${f.start}`);
  if (f.end) parts.push(Prisma.sql`p.created_at < ${f.end}`);
  if (f.status) parts.push(Prisma.sql`p.status = ${f.status}`);
  if (f.plan) parts.push(Prisma.sql`lower(p.plan_name) = lower(${f.plan})`);
  if (f.source) parts.push(Prisma.sql`p.source = ${f.source}`);
  if (f.q) {
    // Resolve the search to payment ids with the same rules as the list.
    const ids = await prisma.paymentTransaction.findMany({ where: await paymentWhere({ q: f.q }), select: { id: true }, take: 5000 });
    parts.push(ids.length ? Prisma.sql`p.id IN (${Prisma.join(ids.map((r) => r.id))})` : Prisma.sql`FALSE`);
  }
  return Prisma.join(parts, ' AND ');
}

const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const money = (v: unknown) => Math.round(n(v) * 100) / 100;

interface Totals { gross: number; refunded: number; net: number; count: number; customers: number; avg: number }
function totalsOf(r: any): Totals {
  const gross = money(r?.gross);
  const refunded = money(r?.refunded);
  const count = n(r?.count);
  return { gross, refunded, net: money(gross - refunded), count, customers: n(r?.customers), avg: count ? money(gross / count) : 0 };
}

/**
 * Summary of the filtered payments: totals, new vs repeat customers, per IST month, per plan,
 * per source, GST on the invoices of those payments, and the ten largest customers by net amount.
 */
export async function paymentSummary(f: PaymentFilter) {
  const where = await filterSql(f);
  // nth = 1 is the customer's first payment ever (any kind): "new" revenue; later ones are repeat.
  const base = Prisma.sql`WITH p AS (
      SELECT t.*, ROW_NUMBER() OVER (PARTITION BY t.user_id ORDER BY t.created_at, t.id) AS nth
      FROM payment_transactions t
    )`;
  const sums = Prisma.sql`COALESCE(SUM(p.amount), 0)::float8 AS gross, COALESCE(SUM(p.refunded_amount), 0)::float8 AS refunded,
      COUNT(*)::int AS count, COUNT(DISTINCT p.user_id)::int AS customers`;

  const [all, byNth, byMonth, byPlan, bySource, gst, top, pending] = await Promise.all([
    prisma.$queryRaw<any[]>`${base} SELECT ${sums} FROM p WHERE ${where}`,
    prisma.$queryRaw<any[]>`${base} SELECT (p.nth = 1) AS first, ${sums} FROM p WHERE ${where} GROUP BY 1`,
    prisma.$queryRaw<any[]>`${base} SELECT to_char((p.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month, ${sums}
      FROM p WHERE ${where} GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw<any[]>`${base} SELECT lower(p.plan_name) AS plan, ${sums} FROM p WHERE ${where} GROUP BY 1 ORDER BY gross DESC LIMIT 20`,
    prisma.$queryRaw<any[]>`${base} SELECT p.source AS source, ${sums} FROM p WHERE ${where} GROUP BY 1 ORDER BY gross DESC`,
    prisma.$queryRaw<any[]>`${base} SELECT COUNT(i.id)::int AS invoices,
        COALESCE(SUM(i.subtotal_inr), 0)::float8 AS taxable, COALESCE(SUM(i.gst_amount_inr), 0)::float8 AS gst,
        COALESCE(SUM(CASE WHEN i.status = 'refunded' THEN i.gst_amount_inr ELSE 0 END), 0)::float8 AS gst_refunded,
        COUNT(*) FILTER (WHERE i.id IS NULL)::int AS without_invoice
      FROM p LEFT JOIN invoices i ON i.payment_transaction_id = p.id WHERE ${where}`,
    prisma.$queryRaw<any[]>`${base} SELECT p.user_id, u.email, u.full_name, ${sums}
      FROM p LEFT JOIN users u ON u.id = p.user_id WHERE ${where}
      GROUP BY p.user_id, u.email, u.full_name ORDER BY (COALESCE(SUM(p.amount), 0) - COALESCE(SUM(p.refunded_amount), 0)) DESC LIMIT 10`,
    prisma.$queryRaw<any[]>`${base} SELECT COUNT(*)::int AS c, COALESCE(SUM(p.amount), 0)::float8 AS amount FROM p WHERE ${where} AND p.status = 'refund_pending'`,
  ]);

  const firstRow = byNth.find((r) => r.first === true);
  const repeatRow = byNth.find((r) => r.first === false);
  const g = gst[0] || {};
  return {
    range: { from: f.start ? new Date(f.start.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10) : null, to: f.end ? new Date(f.end.getTime() - DAY_MS + IST_OFFSET_MS).toISOString().slice(0, 10) : null },
    totals: totalsOf(all[0]),
    newCustomers: totalsOf(firstRow),
    repeatCustomers: totalsOf(repeatRow),
    refundPending: { count: n(pending[0]?.c), amount: money(pending[0]?.amount) },
    byMonth: byMonth.map((r) => ({ month: String(r.month), ...totalsOf(r) })),
    byPlan: byPlan.map((r) => ({ plan: String(r.plan), ...totalsOf(r) })),
    bySource: bySource.map((r) => ({ source: String(r.source), ...totalsOf(r) })),
    gst: { invoices: n(g.invoices), taxable: money(g.taxable), gst: money(g.gst), gstOnRefunded: money(g.gst_refunded), paymentsWithoutInvoice: n(g.without_invoice) },
    topCustomers: top.map((r) => ({ userId: String(r.user_id), email: r.email ?? null, name: r.full_name ?? null, ...totalsOf(r) })),
  };
}
