/**
 * Admin console reports on Gemini usage: overall, per account, per feature, per model, per day (IST),
 * and the website chatbot. Costs are estimates from the price list the owner enters in the console
 * (Settings → AI price list); Google's bill is the final word. Only usage on Claritiy's own key costs
 * Claritiy money: usage on a customer's own key is shown but never priced as ours.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { withAudit } from '../../admin/audit';
import type { StaffContext } from '../../middleware/requireStaff';

export const PRICING_SETTING_KEY = 'platform.geminiPricing';
export const MAX_REPORT_DAYS = 90;
export const CHATBOT_SOURCES = ['website_chat_text', 'website_chat_voice'] as const;

/** USD per 1 million tokens. Audio rates fall back to the text rates when not set. */
export interface ModelRate {
  inputPerM: number;
  outputPerM: number;
  audioInputPerM?: number | null;
  audioOutputPerM?: number | null;
}
export type PriceList = Record<string, ModelRate>;

interface Agg {
  inputTokens: number;
  outputTokens: number;
  audioInputTokens: number;
  audioOutputTokens: number;
  totalTokens: number;
  requests: number;
  estimatedRequests: number;
  platformTokens: number;
  customerKeyTokens: number;
  /** Estimated cost in USD of usage on Claritiy's key; null when a model in it has no price. */
  costUsd: number | null;
  unpricedModels: string[];
}

const emptyAgg = (): Agg => ({
  inputTokens: 0, outputTokens: 0, audioInputTokens: 0, audioOutputTokens: 0, totalTokens: 0,
  requests: 0, estimatedRequests: 0, platformTokens: 0, customerKeyTokens: 0, costUsd: 0, unpricedModels: [],
});

interface GroupRow {
  model: string;
  key_owner: string;
  input_tokens: bigint | number;
  output_tokens: bigint | number;
  audio_input_tokens: bigint | number;
  audio_output_tokens: bigint | number;
  requests: bigint | number;
  estimated_requests: bigint | number;
  [k: string]: unknown;
}

const num = (v: unknown) => Number(v ?? 0) || 0;

/** USD cost of one group of tokens at a model's price, or null when the model has no price. */
export function costOf(rate: ModelRate | undefined, t: { inputTokens: number; outputTokens: number; audioInputTokens: number; audioOutputTokens: number }): number | null {
  if (!rate) return null;
  const audioIn = Math.min(t.audioInputTokens, t.inputTokens);
  const audioOut = Math.min(t.audioOutputTokens, t.outputTokens);
  const usd =
    (t.inputTokens - audioIn) * rate.inputPerM +
    audioIn * (rate.audioInputPerM ?? rate.inputPerM) +
    (t.outputTokens - audioOut) * rate.outputPerM +
    audioOut * (rate.audioOutputPerM ?? rate.outputPerM);
  return usd / 1_000_000;
}

function add(agg: Agg, row: GroupRow, prices: PriceList): void {
  const t = {
    inputTokens: num(row.input_tokens),
    outputTokens: num(row.output_tokens),
    audioInputTokens: num(row.audio_input_tokens),
    audioOutputTokens: num(row.audio_output_tokens),
  };
  const total = t.inputTokens + t.outputTokens;
  agg.inputTokens += t.inputTokens;
  agg.outputTokens += t.outputTokens;
  agg.audioInputTokens += t.audioInputTokens;
  agg.audioOutputTokens += t.audioOutputTokens;
  agg.totalTokens += total;
  agg.requests += num(row.requests);
  agg.estimatedRequests += num(row.estimated_requests);
  if (row.key_owner === 'customer') {
    agg.customerKeyTokens += total;
    return;
  }
  agg.platformTokens += total;
  const c = costOf(prices[row.model], t);
  if (c === null) {
    if (total > 0 && !agg.unpricedModels.includes(row.model)) agg.unpricedModels.push(row.model);
    agg.costUsd = null;
  } else if (agg.costUsd !== null) {
    agg.costUsd += c;
  }
}

const roundCost = (a: Agg): Agg => ({ ...a, costUsd: a.costUsd === null ? null : Math.round(a.costUsd * 10_000) / 10_000 });

function groupBy(rows: GroupRow[], key: (r: GroupRow) => string, prices: PriceList) {
  const map = new Map<string, Agg>();
  for (const r of rows) {
    const k = key(r);
    if (!map.has(k)) map.set(k, emptyAgg());
    add(map.get(k)!, r, prices);
  }
  return map;
}

export function clampDays(raw: unknown, fallback = 30): number {
  const d = Math.floor(Number(raw));
  return Number.isFinite(d) && d >= 1 ? Math.min(d, MAX_REPORT_DAYS) : fallback;
}

/** Start of the period: midnight IST, `days` calendar days back (today counts as day 1). */
export function periodStart(days: number, now = new Date()): Date {
  const istMs = now.getTime() + 330 * 60_000;
  const istMidnight = Math.floor(istMs / 86_400_000) * 86_400_000;
  return new Date(istMidnight - (days - 1) * 86_400_000 - 330 * 60_000);
}

export async function getPriceList(): Promise<{ rates: PriceList; updatedBy: string | null; updatedAt: Date | null }> {
  const row = await prisma.adminSetting.findUnique({ where: { key: PRICING_SETTING_KEY } });
  const v = row?.value as any;
  const rates: PriceList = {};
  if (v && typeof v.rates === 'object') {
    for (const [model, r] of Object.entries(v.rates as Record<string, any>)) {
      const parsed = parseRate(r);
      if (parsed) rates[model] = parsed;
    }
  }
  return { rates, updatedBy: row?.updatedBy ?? null, updatedAt: row?.updatedAt ?? null };
}

function parseRate(r: any): ModelRate | null {
  const ok = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 10_000;
  if (!r || !ok(r.inputPerM) || !ok(r.outputPerM)) return null;
  const opt = (x: unknown) => (x === null || x === undefined || x === '' ? null : ok(x) ? (x as number) : undefined);
  const ai = opt(r.audioInputPerM);
  const ao = opt(r.audioOutputPerM);
  if (ai === undefined || ao === undefined) return null;
  return { inputPerM: r.inputPerM, outputPerM: r.outputPerM, audioInputPerM: ai, audioOutputPerM: ao };
}

/** Validates the whole price list sent by the console. */
export function validatePriceList(input: any): { ok: true; value: PriceList } | { ok: false; errors: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['rates must be an object of model → prices.'] };
  const entries = Object.entries(input);
  if (entries.length > 50) return { ok: false, errors: ['At most 50 models.'] };
  const value: PriceList = {};
  const errors: string[] = [];
  for (const [model, r] of entries) {
    if (!/^[a-zA-Z0-9._:\-/]{2,120}$/.test(model)) { errors.push(`"${model.slice(0, 40)}" is not a model name.`); continue; }
    const parsed = parseRate(r);
    if (!parsed) { errors.push(`${model}: prices must be numbers from 0 to 10000 (USD per 1M tokens); input and output are required.`); continue; }
    value[model] = parsed;
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

export async function savePriceList(rates: PriceList, ctx: { staff: StaffContext; reason: string; ip?: string; userAgent?: string; requestId?: string }) {
  await withAudit(
    { ...ctx, action: 'platform:ai_pricing_update', targetType: 'AdminSetting', targetId: PRICING_SETTING_KEY },
    async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM admin_settings WHERE key = ${PRICING_SETTING_KEY} FOR UPDATE`;
      const before = await tx.adminSetting.findUnique({ where: { key: PRICING_SETTING_KEY } });
      await tx.adminSetting.upsert({
        where: { key: PRICING_SETTING_KEY },
        create: { key: PRICING_SETTING_KEY, value: { rates } as any, updatedBy: ctx.staff.email },
        update: { value: { rates } as any, updatedBy: ctx.staff.email },
      });
      return { result: null, before: (before?.value as any) ?? null, after: { rates } as any };
    }
  );
}

const SELECT_SUMS = Prisma.sql`
  COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
  COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
  COALESCE(SUM(audio_input_tokens), 0)::bigint AS audio_input_tokens,
  COALESCE(SUM(audio_output_tokens), 0)::bigint AS audio_output_tokens,
  COALESCE(SUM(requests), 0)::bigint AS requests,
  COALESCE(SUM(CASE WHEN estimated THEN requests ELSE 0 END), 0)::bigint AS estimated_requests`;

function filterSql(since: Date, opts: { userId?: string; sources?: readonly string[] }) {
  const parts = [Prisma.sql`created_at >= ${since}`];
  if (opts.userId) parts.push(Prisma.sql`user_id = ${opts.userId}`);
  if (opts.sources && opts.sources.length) parts.push(Prisma.sql`source IN (${Prisma.join([...opts.sources])})`);
  return Prisma.join(parts, ' AND ');
}

/** Overview of one period: totals, by feature, by model, by key owner, per day (IST). */
export async function usageOverview(opts: { days: number; userId?: string; sources?: readonly string[] }) {
  const since = periodStart(opts.days);
  const where = filterSql(since, opts);
  const { rates } = await getPriceList();
  const [groups, daily] = await Promise.all([
    prisma.$queryRaw<GroupRow[]>`SELECT source, model, key_owner, ${SELECT_SUMS}
      FROM gemini_usage_events WHERE ${where} GROUP BY source, model, key_owner`,
    prisma.$queryRaw<GroupRow[]>`SELECT to_char((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, model, key_owner, ${SELECT_SUMS}
      FROM gemini_usage_events WHERE ${where} GROUP BY 1, model, key_owner`,
  ]);
  const total = emptyAgg();
  for (const g of groups) add(total, g, rates);
  const bySource = [...groupBy(groups, (r) => String(r.source), rates)].map(([source, a]) => ({ source, ...roundCost(a) }))
    .sort((a, b) => b.totalTokens - a.totalTokens);
  const byModel = [...groupBy(groups, (r) => r.model, rates)].map(([model, a]) => ({ model, priced: Boolean(rates[model]), ...roundCost(a) }))
    .sort((a, b) => b.totalTokens - a.totalTokens);
  const dayMap = groupBy(daily, (r) => String(r.day), rates);
  const byDay: Array<{ day: string } & Agg> = [];
  for (let i = opts.days - 1; i >= 0; i--) {
    const d = new Date(since.getTime() + (opts.days - 1 - i) * 86_400_000 + 330 * 60_000).toISOString().slice(0, 10);
    byDay.push({ day: d, ...roundCost(dayMap.get(d) ?? emptyAgg()) });
  }
  return { days: opts.days, since: since.toISOString(), total: roundCost(total), bySource, byModel, byDay };
}

/** Accounts ranked by tokens in the period (platform use without an account is excluded). */
export async function usageByAccount(opts: { days: number; page: number; pageSize: number; q?: string }) {
  const since = periodStart(opts.days);
  const { rates } = await getPriceList();
  let userFilter = Prisma.empty;
  if (opts.q && opts.q.trim()) {
    const users = await prisma.user.findMany({
      where: { OR: [{ email: { contains: opts.q.trim(), mode: 'insensitive' } }, { fullName: { contains: opts.q.trim(), mode: 'insensitive' } }, { id: opts.q.trim() }] },
      select: { id: true },
      take: 500,
    });
    if (!users.length) return { days: opts.days, page: opts.page, pageSize: opts.pageSize, total: 0, accounts: [] };
    userFilter = Prisma.sql`AND user_id IN (${Prisma.join(users.map((u) => u.id))})`;
  }
  const rows = await prisma.$queryRaw<GroupRow[]>`SELECT user_id, model, key_owner, ${SELECT_SUMS}
    FROM gemini_usage_events WHERE created_at >= ${since} AND user_id IS NOT NULL ${userFilter}
    GROUP BY user_id, model, key_owner`;
  const ranked = [...groupBy(rows, (r) => String(r.user_id), rates)]
    .map(([userId, a]) => ({ userId, ...roundCost(a) }))
    .sort((a, b) => b.totalTokens - a.totalTokens);
  const pageRows = ranked.slice((opts.page - 1) * opts.pageSize, opts.page * opts.pageSize);
  const users = await prisma.user.findMany({
    where: { id: { in: pageRows.map((r) => r.userId) } },
    select: { id: true, email: true, fullName: true, accountType: true },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return {
    days: opts.days,
    page: opts.page,
    pageSize: opts.pageSize,
    total: ranked.length,
    accounts: pageRows.map((r) => ({
      ...r,
      email: byId.get(r.userId)?.email ?? null,
      fullName: byId.get(r.userId)?.fullName ?? null,
      accountType: byId.get(r.userId)?.accountType ?? null,
      deleted: !byId.has(r.userId),
    })),
  };
}

/** One account: overview plus its latest records. */
export async function usageForAccount(userId: string, days: number) {
  const [overview, recent, user] = await Promise.all([
    usageOverview({ days, userId }),
    prisma.geminiUsageEvent.findMany({
      where: { userId, createdAt: { gte: periodStart(days) } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, source: true, model: true, keyOwner: true, inputTokens: true, outputTokens: true, totalTokens: true, requests: true, estimated: true, refId: true, createdAt: true },
    }),
    prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, fullName: true, accountType: true } }),
  ]);
  return { account: user, ...overview, recent };
}
