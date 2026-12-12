import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { withAudit } from '../admin/audit';
import { ADMIN_EMAIL } from '../config/constants';
import type { StaffContext } from '../middleware/requireStaff';

/**
 * Owner "open as customer" support view (owner request 2026-12-12).
 *
 * 1. The platform owner creates a link for one customer in the admin console (with a reason).
 *    The link carries a single-use code that works for 10 minutes.
 * 2. Opening the link exchanges the code for a support session token ("sv_..."), valid 60 minutes.
 *    The dashboard sends it like a normal sign-in token and the server treats the request as the
 *    customer's own, with these differences:
 *      - money, login/identity and API-key actions are refused (owner decision: "Block money/identity");
 *      - every change (non-GET request) is written to admin_audit_logs under the owner's name;
 *      - the customer's own sign-ins, IP allowlist and last-seen time are untouched.
 * 3. The session ends on Exit, after 60 minutes, or as soon as the staff account stops being an
 *    active owner.
 *
 * Only SHA-256 hashes of the code and the token are stored, so a database read cannot be turned
 * into access. The customer is not notified (owner decision: "Log only"); the Privacy Policy says
 * authorised staff may access accounts for support.
 */

export const SUPPORT_TOKEN_PREFIX = 'sv_';
export const SUPPORT_LINK_TTL_MS = 10 * 60 * 1000;
export const SUPPORT_SESSION_TTL_MS = 60 * 60 * 1000;
const LAST_USED_REFRESH_MS = 60 * 1000;

const sha256 = (v: string) => crypto.createHash('sha256').update(v, 'utf8').digest('hex');
const randomPart = () => crypto.randomBytes(32).toString('base64url');

export class SupportViewError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

export interface SupportSessionInfo {
  sessionId: string;
  staffId: string;
  staffEmail: string;
  customerId: string;
  customerEmail: string;
  reason: string;
  expiresAt: Date;
}

export interface SupportResolved {
  info: SupportSessionInfo;
  userProfile: any;
  effectiveWorkspaceId: string;
  workspaceRole: string;
}

/** Owner staff that is still active. The session dies with the staff account. */
async function activeOwner(staffId: string): Promise<{ id: string; email: string; role: string } | null> {
  const staff = await prisma.staffUser.findUnique({ where: { id: staffId }, select: { id: true, email: true, role: true, status: true } });
  return staff && staff.status === 'active' && staff.role === 'owner' ? staff : null;
}

/** Creates a single-use link code for one customer. Owner only (checked by the route and again here). */
export async function createSupportLink(input: {
  staff: StaffContext;
  customerId: string;
  reason: string;
  ip?: string;
  userAgent?: string;
  requestId?: string;
}): Promise<{ code: string; linkExpiresAt: Date; customerEmail: string }> {
  if (input.staff.role !== 'owner') throw new SupportViewError('FORBIDDEN', 'Only the platform owner can open a customer dashboard.', 403);
  const customer = await prisma.user.findUnique({ where: { id: input.customerId }, select: { id: true, email: true, accountType: true } });
  if (!customer) throw new SupportViewError('NOT_FOUND', 'Customer not found.', 404);
  // Platform admin accounts carry extra powers in the customer API; they are never opened this way.
  if (customer.accountType === 'admin' || customer.email.toLowerCase() === ADMIN_EMAIL.toLowerCase()) throw new SupportViewError('NOT_ALLOWED', 'Platform admin accounts cannot be opened in support view.', 400);

  const code = randomPart();
  const linkExpiresAt = new Date(Date.now() + SUPPORT_LINK_TTL_MS);
  await withAudit(
    {
      staff: input.staff,
      action: 'support_view:link_created',
      targetType: 'customer',
      targetId: customer.id,
      customerId: customer.id,
      reason: input.reason,
      ip: input.ip,
      userAgent: input.userAgent,
      requestId: input.requestId,
    },
    async (tx) => {
      const row = await tx.supportSession.create({
        data: {
          linkCodeHash: sha256(code),
          customerId: customer.id,
          staffId: input.staff.id,
          staffEmail: input.staff.email,
          reason: input.reason,
          linkExpiresAt,
        },
        select: { id: true },
      });
      return { result: row.id, after: { supportSessionId: row.id, linkExpiresAt: linkExpiresAt.toISOString() } };
    },
  );
  return { code, linkExpiresAt, customerEmail: customer.email };
}

/** Exchanges a link code for a session token. The code works once, within 10 minutes. */
export async function exchangeSupportCode(code: unknown, meta: { ip?: string; userAgent?: string; requestId?: string }): Promise<{
  token: string;
  expiresAt: Date;
  customer: { id: string; email: string; fullName: string };
}> {
  const invalid = new SupportViewError('LINK_INVALID', 'This support link is invalid, expired or already used. Create a new one from the admin console.', 401);
  if (typeof code !== 'string' || code.length < 20 || code.length > 200) throw invalid;
  const row = await prisma.supportSession.findUnique({ where: { linkCodeHash: sha256(code) } });
  if (!row || row.linkUsedAt || row.revokedAt || row.linkExpiresAt.getTime() <= Date.now()) throw invalid;

  const staff = await activeOwner(row.staffId);
  if (!staff) throw invalid;
  const customer = await prisma.user.findUnique({ where: { id: row.customerId }, select: { id: true, email: true, fullName: true } });
  if (!customer) throw invalid;

  const token = `${SUPPORT_TOKEN_PREFIX}${randomPart()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SUPPORT_SESSION_TTL_MS);
  const opened = await prisma.$transaction(async (tx) => {
    // Conditional update: two tabs opening the same link at once cannot both get a session.
    const claimed = await tx.supportSession.updateMany({
      where: { id: row.id, linkUsedAt: null, revokedAt: null },
      data: { linkUsedAt: now, tokenHash: sha256(token), expiresAt, lastUsedAt: now },
    });
    if (claimed.count !== 1) return false;
    await tx.adminAuditLog.create({
      data: {
        staffId: staff.id,
        staffEmail: staff.email,
        staffRole: staff.role,
        action: 'support_view:open',
        targetType: 'customer',
        targetId: customer.id,
        customerId: customer.id,
        reason: row.reason,
        after: { supportSessionId: row.id, expiresAt: expiresAt.toISOString() },
        ip: meta.ip || null,
        userAgent: meta.userAgent || null,
        requestId: meta.requestId || null,
      },
    });
    return true;
  });
  if (!opened) throw invalid;
  return { token, expiresAt, customer };
}

const inflight = new Map<string, Promise<SupportResolved | null>>();

/** The support session behind a token, or null when it is unknown, ended, expired or its owner is no longer active. */
export function resolveSupportToken(token: string): Promise<SupportResolved | null> {
  const key = sha256(token);
  const pending = inflight.get(key);
  if (pending) return pending;
  const p = resolveUncached(key).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function resolveUncached(tokenHash: string): Promise<SupportResolved | null> {
  const row = await prisma.supportSession.findUnique({ where: { tokenHash } });
  if (!row || row.revokedAt || !row.expiresAt || row.expiresAt.getTime() <= Date.now()) return null;
  const staff = await activeOwner(row.staffId);
  if (!staff) return null;
  const userProfile = await prisma.user.findUnique({ where: { id: row.customerId } });
  if (!userProfile) return null;

  // Same workspace rule as a normal sign-in: oldest team membership wins.
  const teamMember = await prisma.teamMember.findFirst({ where: { memberId: row.customerId }, orderBy: { createdAt: 'asc' } });

  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > LAST_USED_REFRESH_MS) {
    prisma.supportSession.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  }
  return {
    info: {
      sessionId: row.id,
      staffId: staff.id,
      staffEmail: staff.email,
      customerId: row.customerId,
      customerEmail: userProfile.email,
      reason: row.reason,
      expiresAt: row.expiresAt,
    },
    userProfile,
    effectiveWorkspaceId: teamMember ? teamMember.ownerId : row.customerId,
    workspaceRole: teamMember ? teamMember.role || 'viewer' : 'admin',
  };
}

/** Ends a session (Exit button). Unknown or already-ended tokens are a no-op. */
export async function endSupportSession(token: unknown, meta: { ip?: string; userAgent?: string; requestId?: string }): Promise<boolean> {
  if (typeof token !== 'string' || !token.startsWith(SUPPORT_TOKEN_PREFIX) || token.length > 200) return false;
  const row = await prisma.supportSession.findUnique({ where: { tokenHash: sha256(token) } });
  if (!row || row.revokedAt) return false;
  await prisma.$transaction([
    prisma.supportSession.update({ where: { id: row.id }, data: { revokedAt: new Date() } }),
    prisma.adminAuditLog.create({
      data: {
        staffId: row.staffId,
        staffEmail: row.staffEmail,
        staffRole: 'owner',
        action: 'support_view:end',
        targetType: 'customer',
        targetId: row.customerId,
        customerId: row.customerId,
        reason: row.reason,
        ip: meta.ip || null,
        userAgent: meta.userAgent || null,
        requestId: meta.requestId || null,
      },
    }),
  ]);
  return true;
}

/**
 * Requests a support session may never make (owner decision "Block money/identity").
 * Matched on the path without the query string. Returns a plain reason, or null when allowed.
 */
const BLOCKED: Array<{ methods: 'mutating' | 'all' | 'DELETE'; pattern: RegExp; reason: string }> = [
  // Payments and anything that spends money or buys a number.
  { methods: 'mutating', pattern: /^\/api\/v2\/billing(\/|$)/, reason: 'payments' },
  { methods: 'mutating', pattern: /^\/api\/v2\/numbers\/(create-order|purchase|claim|plivo\/(claim|onboard|compliance))(\/|$)/, reason: 'payments' },
  { methods: 'mutating', pattern: /^\/api\/v2\/numbers\/[^/]+\/(mark-funded-and-activate|activate)$/, reason: 'payments' },
  // Releasing a paid number.
  { methods: 'DELETE', pattern: /^\/api\/v2\/numbers\/[^/]+$/, reason: 'payments' },
  // Identity: KYC documents, who can sign in to the workspace, linking a Google account.
  { methods: 'mutating', pattern: /^\/api\/v2\/kyc(\/|$)/, reason: 'identity' },
  { methods: 'mutating', pattern: /^\/api\/v2\/team(\/|$)/, reason: 'identity' },
  { methods: 'mutating', pattern: /^\/api\/v2\/user\/ip-allowlist$/, reason: 'identity' },
  { methods: 'mutating', pattern: /^\/api\/v2\/calendar\/(connect-url|link-from-signin)$/, reason: 'identity' },
  // Saved API keys and credentials: not even viewable.
  { methods: 'all', pattern: /^\/api\/v2\/apikeys(\/|$)/, reason: 'api_keys' },
  { methods: 'mutating', pattern: /^\/api\/v2\/user\/(billing-config|verify-gemini-key)$/, reason: 'api_keys' },
  { methods: 'mutating', pattern: /^\/api\/v2\/whatsapp\/account$/, reason: 'api_keys' },
  // Account deletion, login and password (no such API today; refused in advance if one is added).
  { methods: 'all', pattern: /^\/api\/v2\/(user|account)\/(delete|delete-account|password|email|change-password|change-email)(\/|$)/, reason: 'identity' },
];

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isReadMethod(method: string): boolean {
  return READ_METHODS.has(String(method || '').toUpperCase());
}

export function supportViewBlockReason(method: string, originalUrl: string): string | null {
  const path = String(originalUrl || '').split('?')[0].replace(/\/+$/, '') || '/';
  const mutating = !isReadMethod(method);
  for (const rule of BLOCKED) {
    if (rule.methods === 'mutating' && !mutating) continue;
    if (rule.methods === 'DELETE' && String(method || '').toUpperCase() !== 'DELETE') continue;
    if (rule.pattern.test(path)) return rule.reason;
  }
  return null;
}

export const SUPPORT_BLOCK_MESSAGES: Record<string, string> = {
  payments: 'Payments and number purchases are not available in support view.',
  identity: 'Login, identity and account-access settings are not available in support view.',
  api_keys: 'Saved API keys and credentials are not available in support view.',
};

/** One audit row per change made in a support session. The body is not stored (it may hold customer data). */
export async function auditSupportChange(info: SupportSessionInfo, req: { method: string; originalUrl: string; ip?: string; get?: (h: string) => string | undefined; headers?: any }, statusCode: number): Promise<void> {
  try {
    const path = String(req.originalUrl || '').split('?')[0].slice(0, 300);
    await prisma.adminAuditLog.create({
      data: {
        staffId: info.staffId,
        staffEmail: info.staffEmail,
        staffRole: 'owner',
        action: 'support_view:change',
        targetType: 'customer',
        targetId: info.customerId,
        customerId: info.customerId,
        reason: info.reason,
        after: { method: String(req.method).toUpperCase(), path, status: statusCode, supportSessionId: info.sessionId },
        ip: req.ip || null,
        userAgent: (req.get ? req.get('User-Agent') : undefined) || null,
        requestId: (req.headers && typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : null),
      },
    });
  } catch (err: any) {
    logger.error('[SUPPORT_VIEW] Could not write the audit row for a support-view change', { error: err?.message, customerId: info.customerId });
  }
}

export function resetSupportViewForTests(): void {
  inflight.clear();
}
