import { ADMIN_EMAIL } from '../config/constants';

/**
 * Single rule for the account-level KYC state (audit #2 and #17).
 *
 * Before this, `kycCallsBlocked` (default true) was never written as false anywhere, so every
 * non-admin call on the default carrier was refused even after KYC was verified. And the
 * `/kyc/status` sync stored the carrier's raw status ("approved"), which every `=== 'verified'`
 * check rejected, and could overwrite a verified account with a lower status.
 */
export type KycState = 'verified' | 'failed' | 'pending';

export function normalizeKycStatus(raw: unknown): KycState {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'verified' || s === 'approved' || s === 'completed' || s === 'kyc_completed') return 'verified';
  if (s === 'failed' || s === 'rejected') return 'failed';
  return 'pending';
}

/**
 * One-time repair (audit #2): accounts verified before this fix still carry the column default
 * kycCallsBlocked=true. Unblock verified accounts once; a later carrier sync re-applies a real block.
 * Idempotent (marker row in audit_logs) and safe to call at every boot.
 */
export async function repairVerifiedCallBlocks(): Promise<number> {
  const { prisma } = await import('../lib/prisma');
  const MARKER = 'maintenance.kyc_calls_unblocked_v1';
  const done = await prisma.auditLog.findFirst({ where: { action: MARKER }, select: { id: true } });
  if (done) return 0;
  const res = await prisma.vobizSubAccount.updateMany({
    where: { kycStatus: 'verified', kycCallsBlocked: true },
    data: { kycCallsBlocked: false },
  });
  const anyUser = await prisma.vobizSubAccount.findFirst({ select: { userId: true } });
  if (anyUser) {
    await prisma.auditLog.create({
      data: { workspaceOwnerId: anyUser.userId, actorUserId: anyUser.userId, action: MARKER, metadata: { repaired: res.count } },
    });
  }
  return res.count;
}

/**
 * One-time repair (audit #79): the old inbound switch stored status 'inactive' (blocking outbound
 * too). Restore those numbers to 'active' with inbound off. Render deploys with db push, which does
 * not run the migration's UPDATE, so the same statement runs here once.
 */
export async function repairInactiveInboundNumbers(): Promise<number> {
  const { prisma } = await import('../lib/prisma');
  const res = await prisma.phoneNumber.updateMany({
    where: { status: 'inactive' },
    data: { status: 'active', inboundEnabled: false },
  });
  return res.count;
}


/**
 * The platform owner's account (accountType admin / the owner's email). It IS the carrier's main
 * account: Vobiz verified it when the account was opened and lets it call only because of that.
 * Vobiz documents NO KYC field for a main account (GET /auth/me has none) — KYC status exists only
 * for sub-accounts — so this account is never judged by a sub-account's KYC.
 */
export function isPlatformAccount(user: { accountType?: string | null; email?: string | null } | null | undefined): boolean {
  return user?.accountType === 'admin' || String(user?.email || '').trim().toLowerCase() === ADMIN_EMAIL;
}

export type KycVerifications = Record<'pan' | 'gst' | 'aadhaar' | 'cin', string>;

/**
 * THE customer KYC rule, from Vobiz's documented answer (GET /sub-accounts/{SA}/kyc/status):
 * verified only when kyc_mode is customer_use (the customer's OWN KYC — personal_use only inherits
 * ours), overall_status is verified and kyc_calls_blocked is false; overall failed = failed;
 * anything else = pending. No "sticky" state: the carrier's latest answer wins, both directions.
 */
export function vobizKycVerdict(data: any) {
  const kycMode: string | null = typeof data?.kyc_mode === 'string' ? data.kyc_mode : null;
  const customerUse = kycMode === 'customer_use';
  const overall = normalizeKycStatus(data?.overall_status ?? data?.kyc_status);
  // Vobiz docs (sub-accounts/kyc/kyc-status, onboarding-flow, read 2026-12-05): "gate customer's
  // 'go live' on kyc_calls_blocked === false". That flag is the verdict; overall_status is only
  // shown (Vobiz's pages name the finished state "verified" in one place and "completed" in
  // another, and requiring one exact word left finished customers stuck on pending). A failed
  // overall status is never treated as verified (conservative).
  const kycStatus: KycState = !customerUse ? 'pending'
    : overall === 'failed' ? 'failed'
      : data?.kyc_calls_blocked === false ? 'verified' : 'pending';
  const v = data?.verifications || {};
  const doc = (k: string) => String(v[k] || data?.[`${k}_status`] || 'not_started').toLowerCase();
  const verifications: KycVerifications = { pan: doc('pan'), gst: doc('gst'), aadhaar: doc('aadhaar'), cin: doc('cin') };
  return { kycStatus, kycCallsBlocked: kycStatus !== 'verified', customerUse, kycMode, verifications };
}

type StoredKyc = {
  authId: string; kycMode: string; kycStatus: string; kycCallsBlocked: boolean; businessType: string;
  kycVerifiedAt: Date | null; kycCheckedAt?: Date | null; kycVerifications?: unknown;
};

/**
 * THE KYC reader: the customer dashboard and the admin console both show exactly this.
 * Customers: the stored carrier verdict (written only by VobizSubAccountService.refreshKyc).
 * Platform owner: verified as the carrier's main account (source 'company'), with or without a row.
 */
export function kycSummary(sub: StoredKyc | null | undefined, platformAccount: boolean) {
  if (platformAccount) {
    return { status: 'verified' as const, callsBlocked: false, source: 'company' as const, mode: 'main_account', businessType: sub?.businessType ?? null, verifiedAt: sub?.kycVerifiedAt ?? null, checkedAt: sub?.kycCheckedAt ?? null, verifications: null, simulated: false };
  }
  if (!sub) {
    return { status: 'not_started' as const, callsBlocked: true, source: null, mode: null, businessType: null, verifiedAt: null, checkedAt: null, verifications: null, simulated: false };
  }
  const status = normalizeKycStatus(sub.kycStatus);
  return {
    status,
    callsBlocked: status !== 'verified' || sub.kycCallsBlocked,
    source: 'own' as const,
    mode: sub.kycMode,
    businessType: sub.businessType,
    verifiedAt: status === 'verified' ? sub.kycVerifiedAt : null,
    checkedAt: sub.kycCheckedAt ?? null,
    verifications: (sub.kycVerifications as KycVerifications | null) ?? null,
    simulated: sub.authId.startsWith('SA_MOCK_'),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// When does Claritiy KYC matter? (owner 2026-12-19)
// Customers now bring their own carrier account: they did KYC with that carrier to rent the number,
// and their calls are never gated by Claritiy KYC (CallService / InboundCallService: own-carrier
// numbers are stored verified and only need a live connection). Claritiy KYC and its "calls
// blocked" flag only have an outcome for a Claritiy-managed number that is still in service, or
// while the admin switch "Claritiy-managed numbers" is on (customers can buy one). The platform
// owner's numbers sit on the carrier's main account and never need it.
// ─────────────────────────────────────────────────────────────────────────────

/** A Claritiy-managed number still in service (deleted ones waiting for the carrier do not count). */
export const MANAGED_IN_SERVICE_NUMBER = { source: 'managed', status: { notIn: ['release_pending', 'disconnected'] } };

/** Prisma filter: not the platform owner's account. */
export function notPlatformAccountWhere() {
  return { NOT: [{ accountType: 'admin' }, { email: { equals: ADMIN_EMAIL, mode: 'insensitive' as const } }] };
}

/** Prisma filter on users: customers for whom Claritiy KYC can change anything. */
export function kycMattersWhere(managedSwitchOn: boolean): Record<string, unknown> {
  if (managedSwitchOn) return {};
  return { AND: [notPlatformAccountWhere(), { phoneNumbers: { some: MANAGED_IN_SERVICE_NUMBER } }] };
}

/** Same rule for one customer already loaded with their numbers. */
export function kycMattersFor(
  user: { accountType?: string | null; email?: string | null; phoneNumbers?: Array<{ source?: string | null; status?: string | null }> },
  managedSwitchOn: boolean,
): boolean {
  if (isPlatformAccount(user)) return false;
  if (managedSwitchOn) return true;
  return (user.phoneNumbers || []).some((n) => (n.source || 'managed') === 'managed' && !['release_pending', 'disconnected'].includes(String(n.status)));
}
