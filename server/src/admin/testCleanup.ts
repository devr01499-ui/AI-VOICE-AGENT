/**
 * Test data cleanup (owner request 2026-12-12, docs/TEST_DATA_CLEANUP.md): the owner picks test
 * accounts and test/trial payments in the admin console and deletes them for good.
 *
 * Rules:
 *  - Owner only (data:test_cleanup), typed "DELETE", a reason, at most 25 accounts / 100 payments per
 *    request, every deletion in the admin audit log. Nothing is pre-selected: the owner ticks each row.
 *  - Never deletable: the platform owner account and any account whose email is a staff login.
 *  - An account is deleted completely (owner decision: "delete everything"): its phone numbers are
 *    returned to the carrier first (an account whose number cannot be released yet is left alone and
 *    reported), then its login, its KYC files, and every database row that belongs to it, including
 *    its payments and invoices. Its carrier sub-account IDs are listed for the owner to delete in the
 *    carrier's console (our carrier API has no delete call for sub-accounts).
 *  - Deleted payments are remembered (voided_payments), so a late Razorpay webhook or the reconcile
 *    job never records them again.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { env } from '../config/env';
import { supabaseAdmin } from '../utils/supabase';
import { ADMIN_EMAIL } from '../config/constants';
import { releaseCarrierNumber, type ReleaseOutcome } from '../services/CarrierNumberReleaseService';
import { PAYMENT_REVIEW_TYPE, parseIssueMeta } from '../services/PaymentIssueService';
import type { StaffContext } from '../middleware/requireStaff';

export class CleanupError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export interface CleanupCtx { staff: StaffContext; ip?: string; userAgent?: string; requestId?: string }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_ACCOUNTS_PER_REQUEST = 25;
export const MAX_PAYMENTS_PER_REQUEST = 100;
const PAGE_SIZE = 50;

// ── What makes an account look like a test account (a hint only; the owner decides) ──────────────
const TEST_DOMAINS = new Set([
  'example.com', 'example.org', 'example.net', 'example.test', 'test.com', 'test.in', 'testing.com',
  'claritiy-test.co.in', 'mailinator.com', 'yopmail.com', 'guerrillamail.com', 'sharklasers.com',
  'tempmail.com', 'temp-mail.org', '10minutemail.com', 'trashmail.com', 'maildrop.cc', 'getnada.com',
]);
const TEST_TLDS = ['.test', '.invalid', '.local', '.example', '.localhost'];
const TEST_WORD = /(^|[._+\-])(test|tests|testing|tester|demo|dummy|e2e|qa|fake|trial|sample|temp)\d*($|[._+\-])/i;
const TEST_NAME = /\b(test|testing|tester|demo|dummy|e2e|qa|fake|sample)\b/i;

export function testSignals(u: { email: string; fullName?: string | null; tags?: string[] }): string[] {
  const out: string[] = [];
  const email = String(u.email || '').trim().toLowerCase();
  const [local = '', domain = ''] = email.split('@');
  if (TEST_DOMAINS.has(domain) || TEST_TLDS.some((t) => domain.endsWith(t))) out.push('test email domain');
  if (TEST_WORD.test(local)) out.push('"test" in the email');
  if (u.fullName && TEST_NAME.test(u.fullName)) out.push('"test" in the name');
  if ((u.tags || []).some((t) => t === 'test' || t === 'test-account')) out.push('tagged test');
  return out;
}

async function staffEmails(): Promise<Set<string>> {
  const rows = await prisma.staffUser.findMany({ select: { email: true } });
  return new Set(rows.map((r) => r.email.trim().toLowerCase()));
}

type Holdings = { numbers: number; subAccounts: number };

/**
 * Accounts that are never deleted. The platform owner is the owner email. Old test scripts also set
 * accountType 'admin' on throwaway accounts (owner list 2026-12-12: admin_tester_*, zero_admin_*), so an
 * admin-type account can be deleted, but only while it holds no phone number and no carrier sub-account:
 * those may be the company's own and must be moved or released first. Unknown holdings = protected.
 */
function protectedReason(u: { email: string; accountType?: string | null }, staff: Set<string>, holds?: Holdings): string | null {
  const email = String(u.email || '').trim().toLowerCase();
  if (email === String(ADMIN_EMAIL || '').trim().toLowerCase()) return 'The platform owner account cannot be deleted.';
  if (staff.has(email)) return 'This email is a staff login for the admin console; it cannot be deleted here.';
  if (u.accountType === 'admin' && (!holds || holds.numbers > 0 || holds.subAccounts > 0)) {
    return 'Admin-type account that holds a phone number or carrier sub-account (it may be the company\'s). Release the number first.';
  }
  return null;
}

/** Up to 500 distinct emails found anywhere in pasted text (a copied Customers page works). */
export function emailsInText(text: unknown): string[] {
  if (typeof text !== 'string') return [];
  const found = text.slice(0, 100_000).match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g) || [];
  return [...new Set(found.map((e) => e.toLowerCase()))].slice(0, 500);
}

// ── Listing ──────────────────────────────────────────────────────────────────────────────────────

export async function listCleanupAccounts(f: { filter?: string; q?: string; page?: number }) {
  const onlyLikely = f.filter !== 'all';
  const where: Prisma.UserWhereInput = f.q
    ? { OR: [{ email: { contains: f.q, mode: 'insensitive' } }, { fullName: { contains: f.q, mode: 'insensitive' } }] }
    : {};
  const users = await prisma.user.findMany({ where, orderBy: { createdAt: 'desc' }, take: 5000, select: ACCOUNT_SELECT });
  const rows = (await accountRows(users)).filter((r) => (onlyLikely ? r.likelyTest && !r.protected : true));
  const page = Math.max(1, Math.min(200, f.page || 1));
  return { total: rows.length, page, pageSize: PAGE_SIZE, rows: rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) };
}

/**
 * The accounts for a pasted list of emails (owner 2026-12-12: "delete the below users"). Exact email
 * matches only, protected ones included and flagged; emails with no account are returned as notFound.
 */
export async function matchCleanupAccounts(input: any) {
  const emails = emailsInText(input?.text);
  if (emails.length === 0) throw new CleanupError(400, 'NO_EMAILS', 'No email addresses found in the pasted text.');
  const users: Prisma.UserGetPayload<{ select: typeof ACCOUNT_SELECT }>[] = [];
  for (let i = 0; i < emails.length; i += 100) {
    users.push(...await prisma.user.findMany({
      where: { OR: emails.slice(i, i + 100).map((e) => ({ email: { equals: e, mode: 'insensitive' as const } })) },
      orderBy: { createdAt: 'desc' }, take: 1000, select: ACCOUNT_SELECT,
    }));
  }
  const have = new Set(users.map((u) => u.email.trim().toLowerCase()));
  return { rows: await accountRows(users), notFound: emails.filter((e) => !have.has(e)) };
}

const ACCOUNT_SELECT = { id: true, email: true, fullName: true, accountType: true, accountStatus: true, createdAt: true } satisfies Prisma.UserSelect;

async function accountRows(users: Prisma.UserGetPayload<{ select: typeof ACCOUNT_SELECT }>[]) {
  const ids = users.map((u) => u.id);
  const staff = await staffEmails();
  const [profiles, pays, numbers, calls, vobiz, plivo] = await Promise.all([
    prisma.customerAdminProfile.findMany({ where: { userId: { in: ids } }, select: { userId: true, tags: true } }),
    prisma.paymentTransaction.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _count: { _all: true }, _sum: { amount: true } }),
    prisma.phoneNumber.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _count: { _all: true } }),
    prisma.call.groupBy({ by: ['userId'], where: { userId: { in: ids } }, _count: { _all: true } }),
    prisma.vobizSubAccount.findMany({ where: { userId: { in: ids } }, select: { userId: true } }),
    prisma.plivoSubAccount.findMany({ where: { userId: { in: ids } }, select: { userId: true } }),
  ]);
  const subOf = new Map<string, number>();
  for (const r of [...vobiz, ...plivo]) subOf.set(r.userId, (subOf.get(r.userId) || 0) + 1);
  const tagsOf = new Map(profiles.map((p) => [p.userId, p.tags]));
  const payOf = new Map(pays.map((p) => [p.userId, { count: p._count._all, amountInr: Number(p._sum.amount) || 0 }]));
  const numOf = new Map(numbers.map((n) => [n.userId, n._count._all]));
  const callOf = new Map(calls.map((c) => [c.userId, c._count._all]));
  return users.map((u) => {
    const signals = testSignals({ email: u.email, fullName: u.fullName, tags: tagsOf.get(u.id) });
    return {
      ...u,
      payments: payOf.get(u.id) || { count: 0, amountInr: 0 },
      numbers: numOf.get(u.id) || 0,
      calls: callOf.get(u.id) || 0,
      signals,
      likelyTest: signals.length > 0,
      protected: protectedReason(u, staff, { numbers: numOf.get(u.id) || 0, subAccounts: subOf.get(u.id) || 0 }),
    };
  });
}

export async function listCleanupPayments(f: { q?: string; page?: number }) {
  const where: Prisma.PaymentTransactionWhereInput = f.q
    ? { OR: [{ paymentId: { contains: f.q, mode: 'insensitive' } }, { orderId: { contains: f.q, mode: 'insensitive' } }, { planName: { contains: f.q, mode: 'insensitive' } }] }
    : {};
  const page = Math.max(1, Math.min(1000, f.page || 1));
  const [total, sum, rows] = await Promise.all([
    prisma.paymentTransaction.count({ where }),
    prisma.paymentTransaction.aggregate({ where, _sum: { amount: true, refundedAmount: true } }),
    prisma.paymentTransaction.findMany({
      where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE,
      select: { id: true, userId: true, orderId: true, paymentId: true, planName: true, amount: true, status: true, source: true, invoiceNo: true, createdAt: true },
    }),
  ]);
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, email: true, fullName: true } });
  const userOf = new Map(users.map((u) => [u.id, u]));
  return {
    total, page, pageSize: PAGE_SIZE,
    totalAmountInr: Number(sum._sum.amount) || 0,
    rows: rows.map((r) => ({ ...r, amount: Number(r.amount) || 0, customer: userOf.get(r.userId) || null })),
  };
}

// ── Seams (tests replace the carrier and login calls; production code otherwise unchanged) ──────

type ReleaseFn = (n: { phoneNumber: string; telephonyProvider?: string | null; source?: string | null }) => Promise<ReleaseOutcome>;
type LoginDeleteFn = (userId: string) => Promise<{ ok: true } | { ok: false; detail: string }>;
type FileDeleteFn = (userId: string) => Promise<{ removed: number; error?: string }>;
let releaseSeam: ReleaseFn | null = null;
let loginSeam: LoginDeleteFn | null = null;
let fileSeam: FileDeleteFn | null = null;
export function setCleanupSeamsForTests(s: { release?: ReleaseFn | null; deleteLogin?: LoginDeleteFn | null; deleteFiles?: FileDeleteFn | null }): void {
  if ('release' in s) releaseSeam = s.release || null;
  if ('deleteLogin' in s) loginSeam = s.deleteLogin || null;
  if ('deleteFiles' in s) fileSeam = s.deleteFiles || null;
}

async function releaseNumber(n: { phoneNumber: string; telephonyProvider?: string | null; source?: string | null }): Promise<ReleaseOutcome> {
  if (releaseSeam) return releaseSeam(n);
  const out = await releaseCarrierNumber(n);
  // Local development and tests have no carrier keys: nothing is rented there to release.
  if (out.result === 'failed' && /not configured|no_credentials/.test(out.detail) && env.NODE_ENV !== 'production') return { result: 'already_gone' };
  return out;
}

async function deleteLogin(userId: string): Promise<{ ok: true } | { ok: false; detail: string }> {
  if (loginSeam) return loginSeam(userId);
  if (!supabaseAdmin) {
    return env.NODE_ENV === 'production'
      ? { ok: false, detail: 'The login service key (SUPABASE_SERVICE_ROLE_KEY) is not set on the server, so the login could not be removed.' }
      : { ok: true };
  }
  const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
  if (!error || (error as any).status === 404 || /not.?found/i.test(error.message || '')) return { ok: true };
  return { ok: false, detail: `The login could not be removed: ${String(error.message || 'unknown error').slice(0, 200)}` };
}

async function deleteKycFiles(userId: string): Promise<{ removed: number; error?: string }> {
  if (fileSeam) return fileSeam(userId);
  if (!supabaseAdmin) return { removed: 0 };
  try {
    const bucket = supabaseAdmin.storage.from('kyc-documents');
    const { data, error } = await bucket.list(userId, { limit: 1000 });
    if (error) return { removed: 0, error: error.message };
    const paths = (data || []).map((f) => `${userId}/${f.name}`);
    if (!paths.length) return { removed: 0 };
    const rm = await bucket.remove(paths);
    return rm.error ? { removed: 0, error: rm.error.message } : { removed: paths.length };
  } catch (err: any) {
    return { removed: 0, error: String(err?.message || err) };
  }
}

// ── Deleting ─────────────────────────────────────────────────────────────────────────────────────

function checkRequest(ids: unknown, max: number, input: any, what: string): { ids: string[]; reason: string } {
  if (String(input?.confirm || '') !== 'DELETE') throw new CleanupError(400, 'CONFIRM_REQUIRED', 'Type DELETE to confirm.');
  const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 5 || reason.length > 300) throw new CleanupError(400, 'REASON_REQUIRED', 'Give a short reason (5-300 characters).');
  if (!Array.isArray(ids) || ids.length === 0) throw new CleanupError(400, 'NOTHING_SELECTED', `Tick at least one ${what}.`);
  const clean = [...new Set(ids.map(String))];
  if (clean.length > max) throw new CleanupError(400, 'TOO_MANY', `At most ${max} ${what}s at a time.`);
  if (!clean.every((id) => UUID_RE.test(id))) throw new CleanupError(400, 'INVALID_ID', 'One of the selected rows is not valid. Reload the page.');
  return { ids: clean, reason };
}

/** Remembers payments as deleted and removes their review cases (inside the caller's transaction). */
async function voidPayments(tx: Prisma.TransactionClient, payments: { userId: string; orderId: string; paymentId: string; amount: number | null; planName: string | null }[], reason: string, staffId: string) {
  if (!payments.length) return;
  await tx.voidedPayment.createMany({
    data: payments.map((p) => ({ paymentId: p.paymentId, orderId: p.orderId, userId: p.userId, amountInr: p.amount ?? null, planName: p.planName, reason, staffId })),
    skipDuplicates: true,
  });
  const ids = new Set(payments.map((p) => p.paymentId));
  const cases = await tx.systemAlert.findMany({ where: { userId: null, type: PAYMENT_REVIEW_TYPE }, select: { id: true, metadata: true } });
  const caseIds = cases.filter((c) => ids.has(parseIssueMeta(c.metadata)?.paymentId || '')).map((c) => c.id);
  if (caseIds.length) await tx.systemAlert.deleteMany({ where: { id: { in: caseIds } } });
}

/** Proformas paid with these payments (or for this account) and their tax invoices. */
async function deleteProformas(tx: Prisma.TransactionClient, where: Prisma.ProformaInvoiceWhereInput) {
  const pfs = await tx.proformaInvoice.findMany({ where, select: { id: true } });
  if (!pfs.length) return 0;
  const ids = pfs.map((p) => p.id);
  await tx.invoice.deleteMany({ where: { proformaId: { in: ids } } });
  await tx.proformaInvoice.deleteMany({ where: { id: { in: ids } } });
  return ids.length;
}

export type AccountOutcome = {
  userId: string; email: string | null; outcome: 'deleted' | 'skipped' | 'failed'; detail?: string;
  numbersReleased: string[];
  /** Carrier sub-accounts to delete by hand in the carrier's console. */
  carrierSubAccounts: { carrier: string; id: string }[];
  kycFilesRemoved?: number;
};

async function deleteOneAccount(userId: string, reason: string, ctx: CleanupCtx, staff: Set<string>, action = 'data:test_account_delete'): Promise<AccountOutcome> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, email: true, fullName: true, accountType: true, createdAt: true,
      vobizSubAccount: { select: { authId: true } }, plivoSubAccount: { select: { authId: true } },
      phoneNumbers: { select: { id: true, phoneNumber: true, telephonyProvider: true, source: true } },
    },
  });
  const base = { userId, email: user?.email || null, numbersReleased: [] as string[], carrierSubAccounts: [] as { carrier: string; id: string }[] };
  if (!user) return { ...base, outcome: 'skipped', detail: 'Already deleted.' };
  const blocked = protectedReason(user, staff, { numbers: user.phoneNumbers.length, subAccounts: (user.vobizSubAccount ? 1 : 0) + (user.plivoSubAccount ? 1 : 0) });
  if (blocked) return { ...base, outcome: 'skipped', detail: blocked };
  if (user.vobizSubAccount?.authId) base.carrierSubAccounts.push({ carrier: 'Vobiz', id: user.vobizSubAccount.authId });
  if (user.plivoSubAccount?.authId) base.carrierSubAccounts.push({ carrier: 'Plivo', id: user.plivoSubAccount.authId });

  // 0. A connected own carrier account (bring your own carrier): numbers detached and Claritiy's
  // application removed from it; its numbers stay the customer's (never released).
  {
    const { CarrierConnectionService } = await import('../services/byoc/CarrierConnectionService');
    await CarrierConnectionService.disconnect(userId).catch(() => {});
  }

  // 1. Numbers back to the carrier (stops the monthly rent). One that cannot go yet keeps the account.
  for (const n of user.phoneNumbers) {
    const r = await releaseNumber(n);
    if (r.result === 'released' || r.result === 'already_gone') {
      await prisma.phoneNumber.deleteMany({ where: { id: n.id, userId } });
      base.numbersReleased.push(n.phoneNumber);
      continue;
    }
    const why = r.result === 'cool_off'
      ? `Number ${n.phoneNumber} cannot be returned to the carrier yet (15-day cool-off after its last call${r.retryAfter ? `, until ${r.retryAfter.toISOString().slice(0, 10)}` : ''}). Try again then.`
      : `Number ${n.phoneNumber} could not be returned to the carrier (${r.result === 'failed' ? r.detail : 'unknown'}). Nothing else was deleted.`;
    return { ...base, outcome: 'skipped', detail: why };
  }

  // 2. Login first: while it exists, signing in would create the account again.
  const login = await deleteLogin(userId);
  if (!login.ok) return { ...base, outcome: 'failed', detail: login.detail };

  // 3. KYC files (best effort; reported).
  const files = await deleteKycFiles(userId);

  // 4. Every row of the account, one transaction, audited.
  try {
    const summary = await prisma.$transaction(async (tx) => {
      const payments = await tx.paymentTransaction.findMany({ where: { userId }, select: { userId: true, orderId: true, paymentId: true, amount: true, planName: true } });
      await voidPayments(tx, payments, `Account deleted: ${reason}`, ctx.staff.id);
      await deleteProformas(tx, { OR: [{ userId }, ...(payments.length ? [{ paymentReference: { in: payments.map((p) => p.paymentId) } }] : [])] });
      // Tables that hold the account id without a database link (the rest cascade with the user).
      await tx.paymentLink.deleteMany({ where: { userId } });
      await tx.paymentTransaction.deleteMany({ where: { userId } });
      await tx.planCatalog.deleteMany({ where: { customerUserId: userId } });
      await tx.sipTrunk.deleteMany({ where: { userId } });
      await tx.phoneNumberOrder.deleteMany({ where: { userId } });
      await tx.integrationAuditLog.deleteMany({ where: { userId } });
      await tx.supportSession.deleteMany({ where: { customerId: userId } });
      await tx.customerAdminProfile.deleteMany({ where: { userId } });
      await tx.customerNote.deleteMany({ where: { userId } });
      await tx.followUp.deleteMany({ where: { userId } });
      await tx.systemAlert.deleteMany({ where: { userId } });
      await tx.notificationReceipt.deleteMany({ where: { userId } });
      await tx.analysisJob.deleteMany({ where: { workspaceId: userId } });
      await tx.callResult.deleteMany({ where: { workspaceId: userId } });
      await tx.reportReanalysisRun.deleteMany({ where: { workspaceId: userId } });
      await tx.kycEmailLog.deleteMany({ where: { userId } });
      await tx.testLabRun.deleteMany({ where: { userId } });
      await tx.geminiUsageEvent.deleteMany({ where: { userId } });
      await tx.user.delete({ where: { id: userId } });
      const amountInr = payments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
      await tx.adminAuditLog.create({
        data: {
          staffId: ctx.staff.id, staffEmail: ctx.staff.email, staffRole: ctx.staff.role,
          action, targetType: 'User', targetId: userId, customerId: userId, reason,
          before: { email: user.email, name: user.fullName, accountType: user.accountType, createdAt: user.createdAt.toISOString(), payments: payments.length, amountInr, numbersReleased: base.numbersReleased, carrierSubAccounts: base.carrierSubAccounts } as Prisma.InputJsonValue,
          after: Prisma.JsonNull,
          ip: ctx.ip || null, userAgent: ctx.userAgent || null, requestId: ctx.requestId || null,
        },
      });
      return { payments: payments.length };
    }, { timeout: 60_000, maxWait: 10_000 });
    logger.warn(action === 'customers:delete' ? '[ADMIN] customer account deleted' : '[ADMIN][TEST_CLEANUP] test account deleted', { userId, payments: summary.payments, staffId: ctx.staff.id });
    return {
      ...base, outcome: 'deleted', kycFilesRemoved: files.removed,
      ...(files.error ? { detail: `KYC files could not all be removed (${files.error}); delete the folder ${userId} in Supabase storage "kyc-documents".` } : {}),
    };
  } catch (err: any) {
    logger.error('[ADMIN][TEST_CLEANUP] account rows could not be deleted', { userId, error: err?.message });
    return { ...base, outcome: 'failed', detail: 'The login was removed, but the account data could not be deleted. Press Delete again for this account.' };
  }
}

export async function deleteTestAccounts(input: any, ctx: CleanupCtx) {
  const { ids, reason } = checkRequest(input?.userIds, MAX_ACCOUNTS_PER_REQUEST, input, 'account');
  const staff = await staffEmails();
  const results: AccountOutcome[] = [];
  for (const id of ids) results.push(await deleteOneAccount(id, reason, ctx, staff));
  return {
    results,
    deleted: results.filter((r) => r.outcome === 'deleted').length,
    carrierSubAccounts: results.filter((r) => r.outcome === 'deleted').flatMap((r) => r.carrierSubAccounts.map((s) => ({ ...s, email: r.email }))),
  };
}

/**
 * Deletes test/trial payments (owner: "there is no real payment so delete those fake or trial
 * payments"): the payment record, its invoice, a proforma it paid (with that proforma's invoice) and
 * its review case. The account keeps its plan and minutes; delete the account to remove those.
 */
export async function deleteTestPayments(input: any, ctx: CleanupCtx) {
  const { ids, reason } = checkRequest(input?.paymentIds, MAX_PAYMENTS_PER_REQUEST, input, 'payment');
  return prisma.$transaction(async (tx) => {
    const payments = await tx.paymentTransaction.findMany({ where: { id: { in: ids } }, select: { id: true, userId: true, orderId: true, paymentId: true, amount: true, planName: true, invoiceNo: true } });
    if (!payments.length) return { deleted: 0, amountInr: 0 };
    await voidPayments(tx, payments, reason, ctx.staff.id);
    const invoices = await tx.invoice.findMany({ where: { paymentTransactionId: { in: payments.map((p) => p.id) } }, select: { id: true, proformaId: true } });
    const proformaIds = invoices.map((i) => i.proformaId).filter((x): x is string => Boolean(x));
    await tx.invoice.deleteMany({ where: { id: { in: invoices.map((i) => i.id) } } });
    await deleteProformas(tx, { OR: [{ id: { in: proformaIds } }, { paymentReference: { in: payments.map((p) => p.paymentId) } }] });
    await tx.paymentTransaction.deleteMany({ where: { id: { in: payments.map((p) => p.id) } } });
    for (const p of payments) {
      await tx.adminAuditLog.create({
        data: {
          staffId: ctx.staff.id, staffEmail: ctx.staff.email, staffRole: ctx.staff.role,
          action: 'data:test_payment_delete', targetType: 'PaymentTransaction', targetId: p.id, customerId: p.userId, reason,
          before: { paymentId: p.paymentId, orderId: p.orderId, amountInr: Number(p.amount) || 0, planName: p.planName, invoiceNo: p.invoiceNo } as Prisma.InputJsonValue,
          after: Prisma.JsonNull,
          ip: ctx.ip || null, userAgent: ctx.userAgent || null, requestId: ctx.requestId || null,
        },
      });
    }
    const amountInr = payments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    logger.warn('[ADMIN][TEST_CLEANUP] test payments deleted', { count: payments.length, amountInr, staffId: ctx.staff.id });
    return { deleted: payments.length, amountInr };
  }, { timeout: 60_000, maxWait: 10_000 });
}

// ── Delete one customer from the Customers page (owner request 2026-12-12) ──────────────────────
// "In admin console give me a delete user button in customers; once admin clicks it, the data is
// deleted completely." Same complete deletion as above; owner and admin (customers:delete); the
// account's email must be typed to confirm; an account with payments needs an explicit tick.

export async function customerDeletePreview(userId: string) {
  if (!UUID_RE.test(userId)) throw new CleanupError(404, 'NOT_FOUND', 'Customer not found.');
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, fullName: true, accountType: true } });
  if (!user) throw new CleanupError(404, 'NOT_FOUND', 'Customer not found.');
  const [pay, numbers, calls, agents, staff, vobiz, plivo] = await Promise.all([
    prisma.paymentTransaction.aggregate({ where: { userId }, _count: { _all: true }, _sum: { amount: true } }),
    prisma.phoneNumber.count({ where: { userId } }),
    prisma.call.count({ where: { userId } }),
    prisma.agent.count({ where: { userId } }),
    staffEmails(),
    prisma.vobizSubAccount.findUnique({ where: { userId }, select: { authId: true } }),
    prisma.plivoSubAccount.findUnique({ where: { userId }, select: { authId: true } }),
  ]);
  return {
    id: user.id, email: user.email, name: user.fullName,
    payments: { count: pay._count._all, amountInr: Number(pay._sum.amount) || 0 },
    numbers, calls, agents,
    carrierSubAccounts: [...(vobiz ? [{ carrier: 'Vobiz', id: vobiz.authId }] : []), ...(plivo ? [{ carrier: 'Plivo', id: plivo.authId }] : [])],
    protected: protectedReason(user, staff, { numbers, subAccounts: (vobiz ? 1 : 0) + (plivo ? 1 : 0) }),
  };
}

export async function deleteCustomerAccount(userId: string, input: any, ctx: CleanupCtx): Promise<AccountOutcome> {
  const preview = await customerDeletePreview(userId);
  if (preview.protected) throw new CleanupError(409, 'PROTECTED_ACCOUNT', preview.protected);
  const typed = typeof input?.confirmEmail === 'string' ? input.confirmEmail.trim().toLowerCase() : '';
  if (typed !== preview.email.trim().toLowerCase()) throw new CleanupError(400, 'CONFIRM_REQUIRED', "Type the customer's email exactly to confirm.");
  const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
  if (reason.length < 5 || reason.length > 300) throw new CleanupError(400, 'REASON_REQUIRED', 'Give a short reason (5-300 characters).');
  if (preview.payments.count > 0 && input?.deletePayments !== true) {
    throw new CleanupError(400, 'PAYMENTS_ACK_REQUIRED', `This account has ${preview.payments.count} payment(s). Tick that its payments and invoices are deleted too.`);
  }
  const out = await deleteOneAccount(userId, reason, ctx, await staffEmails(), 'customers:delete');
  // A number in cool-off, or a protected account: nothing was deleted; say why.
  if (out.outcome === 'skipped') throw new CleanupError(409, 'NOT_DELETED', out.detail || 'The account was not deleted.');
  if (out.outcome === 'failed') throw new CleanupError(502, 'DELETE_FAILED', out.detail || 'The account could not be deleted.');
  return out;
}
