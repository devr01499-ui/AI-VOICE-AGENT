import { csvLine } from '../utils/csv';
import { Router, Response } from 'express';
import { requireStaff, StaffAuthenticatedRequest } from '../middleware/requireStaff';
import { getPermissionsForRole, StaffRole } from '../admin/permissions';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { AccountEnforcementService, SuspensionCategory } from '../services/AccountEnforcementService';
import { MinutesService } from '../services/MinutesService';
import { withAudit } from '../admin/audit';
import { validateGrantCap, getRoleCaps, validateDiscountCap } from '../admin/capEnforcement';
import { BillingService } from '../services/BillingService';
import { CallService } from '../services/CallService';
import { logAdminRead } from '../admin/audit';
import { PLAN_CONFIG, PLAN_VALIDITY_DAYS } from '../config/plans';
import { adminOriginsFrom } from '../config/cors';
import { PlatformConfigService } from '../services/PlatformConfigService';
import { NotificationService, ANNOUNCEMENT_TYPE } from '../services/NotificationService';
import { PAYMENT_REVIEW_TYPE, parseIssueMeta, closeIssuesForPayment, notifyCustomerOfRefund } from '../services/PaymentIssueService';
import rateLimit from 'express-rate-limit';
import { isPlatformAccount, kycSummary, kycMattersWhere, kycMattersFor } from '../utils/kycStatus';
import { CHATBOT_SOURCES, clampDays, getPriceList, savePriceList, usageByAccount, usageForAccount, usageOverview, validatePriceList } from '../services/usage/GeminiUsageReport';
import { DEFAULT_SITE_CHAT_SETTINGS, SITE_CHAT_SETTING_KEY, SITE_CHAT_VOICES, getSiteChatSettings, saveSiteChatSettings } from '../services/siteChat/SiteChatSettings';
import { dailyTotals as siteChatDailyTotals, voiceSlots as siteChatVoiceSlots } from '../services/siteChat/SiteChatQuota';
import { LEAD_STATUSES as SITE_CHAT_LEAD_STATUSES, deleteLead as deleteSiteChatLead, listLeads as listSiteChatLeads, setLeadStatus as setSiteChatLeadStatus } from '../services/siteChat/SiteChatLeads';
import { siteChatApiKey } from '../services/siteChat/SiteChatService';
import { normalizePhoneNumber } from '../utils/phoneValidator';
import { parsePaymentFilter, paymentSummary, paymentWhere } from '../admin/paymentAnalytics';
import { computedDiscountPercent, createPlanPaymentLink, resolveSellablePlan } from '../admin/planLinks';
import { adminCrmRouter } from './adminCrm';
import { adminInvoicingRouter } from './adminInvoicing';
import { adminCleanupRouter, adminCustomerDeleteRouter } from './adminCleanup';
import { sendSampleEmails, SampleEmailError } from '../services/email/samples';
import { carrierBalanceView, saveLowBalanceThreshold } from '../services/CarrierBalanceService';
import { createSupportLink, SupportViewError, SUPPORT_LINK_TTL_MS } from '../services/SupportViewService';
import { env } from '../config/env';
import { siteUrl } from '../utils/siteUrl';
import { contactNumberTakenByOther, CONTACT_NUMBER_TAKEN_CODE } from '../utils/contactNumberOwner';

/** Kept exported from here for existing importers; the implementation lives in admin/planLinks. */
export { computedDiscountPercent };

/** Built per use, so a test (or a key rotation) that swaps the gateway client is honoured. */
const billing = () => new BillingService();

export const adminRouter = Router();

// Pre-sign-in limiter, counted per client IP (who the caller is is not known yet at this point).
// The per-staff limit (120/min) is applied inside requireStaff once the person is verified.
const adminIpLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({ error: 'RATE_LIMIT_EXCEEDED', message: 'Too many admin requests. Please slow down.' });
  },
});

adminRouter.use(adminIpLimiter);

// Sales CRM (2026-12-01): every route declares its own requireStaff('crm:*') permission.
adminRouter.use('/crm', adminCrmRouter);
adminRouter.use('/invoicing', adminInvoicingRouter);
adminRouter.use('/cleanup', adminCleanupRouter);
adminRouter.use('/customers', adminCustomerDeleteRouter);

/**
 * POST /api/v2/admin/email/samples  { to? }
 * Owner only: sends one of every customer email (subjects start with [Sample]) to `to`, or to the
 * owner's own login email. One batch per 2 minutes. Built by the same code as the real emails.
 */
adminRouter.post('/email/samples', requireStaff('email:samples'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const to = typeof req.body?.to === 'string' && req.body.to.trim() ? req.body.to : req.staff!.email;
    const result = await sendSampleEmails(to, req.staff!.id);
    logger.info('[ADMIN] sample customer emails sent', { staffId: req.staff!.id, sent: result.sent, failed: result.failed.length });
    res.status(200).json({ success: true, data: result });
  } catch (err: any) {
    if (err instanceof SampleEmailError) { res.status(err.status).json({ error: err.code, message: err.message }); return; }
    logger.error('[ADMIN] sample emails failed', { error: err?.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Could not send the sample emails.' });
  }
});


// ─── Shared input rules ─────────────────────────
/** Largest number of minutes one admin action may add or remove. */
export const MAX_ADMIN_MINUTES = 100_000;
const ACCOUNT_STATUSES = ['active', 'restricted', 'suspended'];
const CUSTOMER_SORTS: Record<string, any> = {
  newest: [{ createdAt: 'desc' }, { id: 'asc' }],
  oldest: [{ createdAt: 'asc' }, { id: 'asc' }],
  minutes: [{ minutesRemainingSeconds: 'desc' }, { id: 'asc' }],
  calls: [{ calls: { _count: 'desc' } }, { id: 'asc' }],
};
const RISK_LEVELS = ['none', 'watch', 'high'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function paramOf(req: StaffAuthenticatedRequest, name = 'id'): string {
  const v = (req.params as Record<string, string | string[]>)[name];
  return String(Array.isArray(v) ? v[0] : v || '');
}

function requestIdOf(req: StaffAuthenticatedRequest): string | undefined {
  const h = req.headers['x-request-id'];
  const v = Array.isArray(h) ? h[0] : h;
  return typeof v === 'string' && v.length <= 100 ? v : undefined;
}

/** A written reason (3-500 characters) is required for every change. */
function reasonOf(body: any): string | null {
  const r = body?.reason;
  if (typeof r !== 'string') return null;
  const t = r.trim();
  return t.length >= 3 && t.length <= 500 ? t : null;
}

/** Whole minutes, 1 .. MAX_ADMIN_MINUTES. Anything else (text, decimals, negatives) is refused. */
function wholeMinutesOf(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= MAX_ADMIN_MINUTES ? n : null;
}

/** The browser sends one key per dialog, so a double click or a retry never applies twice. */
function idempotencyKeyOf(req: StaffAuthenticatedRequest): string | null {
  const raw = req.body?.idempotencyKey ?? req.headers['idempotency-key'];
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && /^[A-Za-z0-9_:.-]{8,128}$/.test(v) ? v : null;
}

async function customerExists(id: string): Promise<boolean> {
  if (!id || id.length > 100) return false;
  return Boolean(await prisma.user.findUnique({ where: { id }, select: { id: true } }));
}

function auditBase(req: StaffAuthenticatedRequest) {
  return { staff: req.staff!, ip: req.ip, userAgent: req.get('User-Agent'), requestId: requestIdOf(req) };
}

/** "ABCDE1234F" -> "******234F": staff can match a document without seeing the full number. */
function maskTail(v: string | null | undefined, keep = 4): string | null {
  if (!v) return v ?? null;
  const s = String(v);
  return s.length <= keep ? '*'.repeat(s.length) : `${'*'.repeat(s.length - keep)}${s.slice(-keep)}`;
}

/** Known service errors become a plain message with the right status; anything else is generic. */
function sendServiceError(res: Response, err: any, fallback: string): void {
  const msg = String(err?.message || '');
  if (msg.startsWith('INSUFFICIENT_BALANCE')) {
    res.status(400).json({ error: 'INSUFFICIENT_BALANCE', message: 'The customer does not have that many minutes. Lower the amount (only the owner may push a balance below zero).' });
    return;
  }
  if (msg.startsWith('USER_NOT_FOUND')) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
    return;
  }
  if (msg.startsWith('AUDIT_ERROR')) {
    res.status(400).json({ error: 'REASON_REQUIRED', message: 'A reason is required.' });
    return;
  }
  res.status(500).json({ error: 'INTERNAL_ERROR', message: fallback });
}

/**
 * GET /api/v2/admin/me
 * Returns authenticated staff identity, active status, role, and authorized permissions.
 */
adminRouter.get('/me', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const staff = req.staff!;
  // The console hides the KYC page when Claritiy KYC has no outcome for anyone (utils/kycStatus).
  const managedSwitchOn = PlatformConfigService.getSwitches().managedNumbers;
  const kycInUse = managedSwitchOn || (await prisma.user.count({ where: kycMattersWhere(false) as any }).catch(() => 1)) > 0;
  res.status(200).json({
    success: true,
    data: {
      id: staff.id,
      email: staff.email,
      name: staff.name,
      role: staff.role,
      status: staff.status,
      permissions: getPermissionsForRole(staff.role),
      managedNumbers: managedSwitchOn,
      kycInUse,
    },
  });
});

/**
 * GET /api/v2/admin/health
 * Comprehensive operational health status (Phase 2 Step 3.3).
 */
adminRouter.get('/health', requireStaff('metrics:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const startTime = Date.now();
  let dbStatus = 'healthy';
  let dbLatencyMs = 0;

  try {
    await prisma.$queryRaw`SELECT 1`;
    dbLatencyMs = Date.now() - startTime;
  } catch (err: any) {
    // The raw driver message can name hosts and users: it goes to the log, not the screen.
    logger.error('[ADMIN_API] Health: database check failed', { error: err?.message });
    dbStatus = 'unhealthy';
  }

  // Ledger reconciliation check on the 20 most recently active accounts (a fixed sample of the
  // oldest rows never looked at anyone who actually uses the product).
  let ledgerMismatchesCount = 0;
  try {
    const userSample = await prisma.user.findMany({
      take: 20,
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    });
    for (const u of userSample) {
      const rec = await MinutesService.reconcileUser(u.id);
      if (!rec.isReconciled) ledgerMismatchesCount++;
    }
  } catch {
    // Non-fatal
  }

  const geminiConfigured = !!process.env.GEMINI_API_KEY;
  const razorpayConfigured = !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
  const trustProxyActive = req.app.get('trust proxy') === 1;
  const configured = (name: string) => Boolean(process.env[name] && String(process.env[name]).trim());

  res.status(200).json({
    success: true,
    data: {
      status: dbStatus === 'healthy' ? 'operational' : 'degraded',
      timestamp: new Date().toISOString(),
      database: { status: dbStatus, latencyMs: dbLatencyMs },
      integrations: {
        gemini: geminiConfigured ? 'configured' : 'missing_key',
        razorpay: razorpayConfigured ? 'configured' : 'missing_credentials',
        razorpayWebhook: configured('RAZORPAY_WEBHOOK_SECRET') ? 'configured' : 'missing_secret',
        carrierVobiz: configured('VOBIZ_AUTH_ID') ? 'configured' : 'not_configured',
        carrierPlivo: configured('PLIVO_AUTH_ID') ? 'configured' : 'not_configured',
        email: configured('RESEND_API_KEY') ? 'configured' : 'not_configured',
        trustProxy: trustProxyActive ? 'active (level 1)' : 'misconfigured',
      },
      // Real state of the admin console's own protections (the Settings page shows these instead of
      // fixed text). Booleans only: no address lists or secrets leave the server.
      security: {
        strictAuth: process.env.ENABLE_STRICT_AUTH === 'true',
        ipAllowlistEnabled: configured('ADMIN_IP_ALLOWLIST'),
        adminOrigin: adminOriginsFrom(process.env.ADMIN_ORIGIN).join(', '),
        encryptionKeySet: configured('ENCRYPTION_KEY'),
        twoFactorRequiredForAllRoles: true,
        staffRateLimitPerMinute: 120,
      },
      audit: {
        ledgerSampleMismatches: ledgerMismatchesCount,
      },
      version: process.env.npm_package_version || '1.0.0',
    },
  });
});

/**
 * POST /api/v2/admin/customers/:id/suspend
 */
export const SUSPENSION_CATEGORIES: SuspensionCategory[] = [
  'illegal_activity', 'telecom_abuse', 'payment_fraud', 'non_compliance', 'suspicious_traffic', 'requested_by_user', 'other',
];

adminRouter.post('/customers/:id/suspend', requireStaff('customers:suspend'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const category = req.body?.category;
  const reason = reasonOf(req.body);

  if (!SUSPENSION_CATEGORIES.includes(category) || !reason) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: `A category (${SUSPENSION_CATEGORIES.join(', ')}) and a reason of at least 3 characters are required.` });
    return;
  }
  if (!(await customerExists(id))) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
    return;
  }

  const requestId = requestIdOf(req);

  try {
    const updated = await AccountEnforcementService.suspendAccount({
      userId: id,
      category: category as SuspensionCategory,
      details: reason,
      staff: req.staff!,
      requestId,
      ip: req.ip,
      userAgent: req.get('User-Agent'),
    });

    res.status(200).json({ success: true, data: updated });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to suspend customer', { customerId: id, error: err.message });
    res.status(500).json({ error: 'Failed to suspend account' });
  }
});

/**
 * POST /api/v2/admin/customers/:id/support-link  { reason }
 * Owner only. A single-use link (10 minutes) that opens this customer's own dashboard for 60 minutes.
 * Money, identity and API-key actions stay blocked there; every visit and change is audited.
 */
adminRouter.post('/customers/:id/support-link', requireStaff('customers:open_dashboard'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const reason = reasonOf(req.body);
  if (!reason) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'A reason of at least 3 characters is required.' });
    return;
  }
  try {
    const link = await createSupportLink({ customerId: id, reason, ...auditBase(req) });
    const base = siteUrl();
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      success: true,
      data: {
        // In the fragment: never sent to any server, so it cannot land in access logs or Referer headers.
        url: `${base}/support-view#sv=${encodeURIComponent(link.code)}`,
        linkExpiresAt: link.linkExpiresAt.toISOString(),
        linkValidMinutes: Math.round(SUPPORT_LINK_TTL_MS / 60000),
        customerEmail: link.customerEmail,
      },
    });
  } catch (err: any) {
    if (err instanceof SupportViewError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    logger.error('[ADMIN_API] Failed to create support link', { customerId: id, error: err?.message });
    res.status(500).json({ error: 'Failed to create the support link' });
  }
});

/**
 * POST /api/v2/admin/customers/:id/restrict
 */
adminRouter.post('/customers/:id/restrict', requireStaff('customers:restrict'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const reason = reasonOf(req.body);

  if (!reason) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'A reason of at least 3 characters is required.' });
    return;
  }
  if (!(await customerExists(id))) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
    return;
  }

  const requestId = requestIdOf(req);

  try {
    const updated = await AccountEnforcementService.restrictAccount({
      userId: id,
      reason,
      staff: req.staff!,
      requestId,
      ip: req.ip,
      userAgent: req.get('User-Agent'),
    });

    res.status(200).json({ success: true, data: updated });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to restrict customer', { customerId: id, error: err.message });
    res.status(500).json({ error: 'Failed to restrict account' });
  }
});

/**
 * POST /api/v2/admin/customers/:id/restore
 */
adminRouter.post('/customers/:id/restore', requireStaff('customers:restore'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const reason = reasonOf(req.body);

  if (!reason) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'A reason of at least 3 characters is required.' });
    return;
  }
  if (!(await customerExists(id))) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
    return;
  }

  const requestId = requestIdOf(req);

  try {
    const updated = await AccountEnforcementService.restoreAccount({
      userId: id,
      reason,
      staff: req.staff!,
      requestId,
      ip: req.ip,
      userAgent: req.get('User-Agent'),
    });

    res.status(200).json({ success: true, data: updated });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to restore customer', { customerId: id, error: err.message });
    res.status(500).json({ error: 'Failed to restore account' });
  }
});

/**
 * POST /api/v2/admin/customers/:id/minutes/grant
 */
adminRouter.post('/customers/:id/minutes/grant', requireStaff('minutes:grant'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const minutes = wholeMinutesOf(req.body?.minutes);
  const reason = reasonOf(req.body);
  const key = idempotencyKeyOf(req);

  if (minutes === null || !reason) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: `Minutes must be a whole number from 1 to ${MAX_ADMIN_MINUTES.toLocaleString('en-IN')}, and a reason is required.` });
    return;
  }
  if (!key) {
    res.status(400).json({ error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Missing request key. Reload the page and try again.' });
    return;
  }
  if (!(await customerExists(id))) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
    return;
  }

  // A retry of the same dialog (same key) returns the first result without counting against the cap.
  const replay = await prisma.minutesLedger.findUnique({ where: { idempotencyKey: `admin_grant:${key}` } });
  if (!replay) {
    // Enforce staff role grant cap per Founder Decision #3
    const capError = await validateGrantCap(req.staff!.role, req.staff!.id, minutes);
    if (capError) {
      res.status(403).json({ error: 'OVER_ROLE_CAP', message: capError });
      return;
    }
  } else if (replay.userId !== id) {
    res.status(409).json({ error: 'IDEMPOTENCY_KEY_REUSED', message: 'This request key belongs to another action. Reload the page and try again.' });
    return;
  }

  try {
    const result = await withAudit(
      {
        ...auditBase(req),
        action: 'minutes:grant',
        targetType: 'User',
        targetId: id,
        customerId: id,
        reason,
        isCustomerVisible: true,
        customerActionDescription: `Granted ${minutes} promotional minutes by Claritiy Support`,
      },
      async (tx) => {
        const credit = await MinutesService.credit(
          {
            userId: id,
            deltaSeconds: minutes * 60,
            reason: 'admin_grant',
            note: reason,
            actorType: 'staff',
            actorId: req.staff!.id,
            idempotencyKey: `admin_grant:${key}`,
          },
          tx
        );
        return { result: credit, after: { grantedMinutes: minutes, newBalanceSeconds: credit.balanceSeconds, idempotent: Boolean(replay) } };
      }
    );

    res.status(200).json({ success: true, data: result });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to grant minutes', { customerId: id, error: err.message });
    sendServiceError(res, err, 'Failed to grant minutes.');
  }
});

/**
 * POST /api/v2/admin/customers/:id/minutes/deduct
 */
adminRouter.post('/customers/:id/minutes/deduct', requireStaff('minutes:deduct'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const minutes = wholeMinutesOf(req.body?.minutes);
  const reason = reasonOf(req.body);
  const key = idempotencyKeyOf(req);

  if (minutes === null || !reason) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: `Minutes must be a whole number from 1 to ${MAX_ADMIN_MINUTES.toLocaleString('en-IN')}, and a reason is required.` });
    return;
  }
  if (!key) {
    res.status(400).json({ error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Missing request key. Reload the page and try again.' });
    return;
  }

  // Verify role deduction capability
  const caps = await getRoleCaps(req.staff!.role);
  if (!caps.canDeduct) {
    res.status(403).json({ error: 'FORBIDDEN', message: `Your role (${req.staff!.role}) does not have permission to deduct minutes.` });
    return;
  }
  if (!(await customerExists(id))) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
    return;
  }
  const replay = await prisma.minutesLedger.findUnique({ where: { idempotencyKey: `admin_deduct:${key}` }, select: { userId: true } });
  if (replay && replay.userId !== id) {
    res.status(409).json({ error: 'IDEMPOTENCY_KEY_REUSED', message: 'This request key belongs to another action. Reload the page and try again.' });
    return;
  }

  // Only Owner can force negative balance
  const canAllowNegative = req.staff!.role === 'owner' && req.body?.allowNegative === true;

  try {
    const result = await withAudit(
      {
        ...auditBase(req),
        action: 'minutes:deduct',
        targetType: 'User',
        targetId: id,
        customerId: id,
        reason,
        isCustomerVisible: true,
        customerActionDescription: `Deducted ${minutes} minutes by Claritiy Support`,
      },
      async (tx) => {
        const debit = await MinutesService.debit(
          {
            userId: id,
            deltaSeconds: minutes * 60,
            reason: 'admin_deduct',
            note: reason,
            actorType: 'staff',
            actorId: req.staff!.id,
            idempotencyKey: `admin_deduct:${key}`,
            allowNegative: canAllowNegative,
          },
          tx
        );
        return { result: debit, after: { deductedMinutes: minutes, newBalanceSeconds: debit.balanceSeconds } };
      }
    );

    res.status(200).json({ success: true, data: result });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to deduct minutes', { customerId: id, error: err.message });
    sendServiceError(res, err, 'Failed to deduct minutes.');
  }
});

// ─────────────────────────────────────────────
// STAFF GOVERNANCE ENDPOINTS (OWNER ONLY)
// ─────────────────────────────────────────────

/**
 * GET /api/v2/admin/staff
 * Lists all staff members with their current roles and statuses.
 */
adminRouter.get('/staff', requireStaff('staff:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const staffList = await prisma.staffUser.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        status: true,
        lastLoginAt: true,
        createdBy: true,
        createdAt: true,
      },
    });

    res.status(200).json({ success: true, data: staffList });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list staff', { error: err.message });
    res.status(500).json({ error: 'Failed to retrieve staff members' });
  }
});

/**
 * POST /api/v2/admin/staff/invite
 * Invites a new staff member with a specified role.
 */
adminRouter.post('/staff/invite', requireStaff('staff:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const { email, name, role } = req.body || {};

  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim()) || email.length > 254
    || typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'A valid email address and a name (up to 100 characters) are required.' });
    return;
  }

  const validRoles: StaffRole[] = ['owner', 'admin', 'sales', 'support', 'finance'];
  if (!validRoles.includes(role)) {
    res.status(400).json({ error: 'INVALID_ROLE', message: `Invalid role. Must be one of: ${validRoles.join(', ')}` });
    return;
  }

  const normalizedEmail = email.toLowerCase().trim();

  try {
    const existing = await prisma.staffUser.findUnique({
      where: { email: normalizedEmail },
    });

    if (existing) {
      res.status(409).json({ error: 'A staff member with this email already exists.' });
      return;
    }

    const newStaff = await withAudit(
      {
        staff: req.staff!,
        action: 'staff:invite',
        targetType: 'StaffUser',
        targetId: normalizedEmail,
        reason: `Invited new staff member ${name} (${role})`,
        ip: req.ip,
        userAgent: req.get('User-Agent'),
      },
      async (tx) => {
        const created = await tx.staffUser.create({
          data: {
            email: normalizedEmail,
            name: name.trim(),
            role,
            status: 'invited',
            createdBy: req.staff!.email,
          },
        });
        return { result: created, after: { email: normalizedEmail, role, status: 'invited' } };
      }
    );

    res.status(201).json({ success: true, data: newStaff });
  } catch (err: any) {
    if (err?.code === 'P2002') {
      res.status(409).json({ error: 'CONFLICT', message: 'A staff member with this email already exists.' });
      return;
    }
    logger.error('[ADMIN_API] Failed to invite staff', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to invite staff member.' });
  }
});

/**
 * PATCH /api/v2/admin/staff/:id
 * Updates a staff member's role or name.
 * Safeguards:
 * - Cannot modify self.
 * - Non-owner cannot modify owner.
 * - Cannot demote last active owner.
 */
adminRouter.patch('/staff/:id', requireStaff('staff:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const targetId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { role, name } = req.body;

  // Only a real role (audit #70: a typo was saved and removed every permission of that person).
  const validRoles: StaffRole[] = ['owner', 'admin', 'sales', 'support', 'finance'];
  if (role !== undefined && role !== null && role !== '' && !validRoles.includes(role)) {
    res.status(400).json({ error: 'INVALID_ROLE', message: `Invalid role. Must be one of: ${validRoles.join(', ')}` });
    return;
  }
  if (name !== undefined && name !== null && (typeof name !== 'string' || !name.trim() || name.trim().length > 100)) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Name must be 1-100 characters.' });
    return;
  }

  if (targetId === req.staff!.id) {
    res.status(400).json({ error: 'SELF_MODIFICATION_FORBIDDEN', message: 'You cannot modify your own staff account.' });
    return;
  }

  try {
    const targetStaff = await prisma.staffUser.findUnique({ where: { id: targetId } });
    if (!targetStaff) {
      res.status(404).json({ error: 'Staff member not found.' });
      return;
    }

    // Owner protection
    if (targetStaff.role === 'owner' && req.staff!.role !== 'owner') {
      res.status(403).json({ error: 'OWNER_PROTECTED', message: 'Only owners can modify owner accounts.' });
      return;
    }

    // Last owner demotion protection
    if (targetStaff.role === 'owner' && role && role !== 'owner') {
      const activeOwners = await prisma.staffUser.count({
        where: { role: 'owner', status: 'active' },
      });
      if (activeOwners <= 1) {
        res.status(400).json({ error: 'LAST_OWNER_PROTECTED', message: 'Cannot demote the last remaining active owner.' });
        return;
      }
    }

    const updated = await withAudit(
      {
        staff: req.staff!,
        action: 'staff:update',
        targetType: 'StaffUser',
        targetId,
        reason: `Updated staff user ${targetStaff.email}: role=${role || targetStaff.role}`,
        ip: req.ip,
        userAgent: req.get('User-Agent'),
      },
      async (tx) => {
        const resStaff = await tx.staffUser.update({
          where: { id: targetId },
          data: {
            role: role || undefined,
            name: name ? name.trim() : undefined,
          },
        });
        return {
          result: resStaff,
          before: { role: targetStaff.role, name: targetStaff.name },
          after: { role: role || targetStaff.role, name: name || targetStaff.name },
        };
      }
    );

    res.status(200).json({ success: true, data: updated });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to update staff', { targetId, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to update staff member.' });
  }
});

/**
 * POST /api/v2/admin/staff/:id/disable
 * Disables a staff member and revokes their active sessions.
 * Safeguards:
 * - Cannot disable self.
 * - Non-owner cannot disable owner.
 * - Cannot disable the last remaining active owner.
 */
adminRouter.post('/staff/:id/disable', requireStaff('staff:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const targetId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (targetId === req.staff!.id) {
    res.status(400).json({ error: 'SELF_MODIFICATION_FORBIDDEN', message: 'You cannot disable your own staff account.' });
    return;
  }

  try {
    const targetStaff = await prisma.staffUser.findUnique({ where: { id: targetId } });
    if (!targetStaff) {
      res.status(404).json({ error: 'Staff member not found.' });
      return;
    }

    if (targetStaff.role === 'owner' && req.staff!.role !== 'owner') {
      res.status(403).json({ error: 'OWNER_PROTECTED', message: 'Only owners can disable owner accounts.' });
      return;
    }

    if (targetStaff.role === 'owner') {
      const activeOwners = await prisma.staffUser.count({
        where: { role: 'owner', status: 'active' },
      });
      if (activeOwners <= 1) {
        res.status(400).json({ error: 'LAST_OWNER_PROTECTED', message: 'Cannot disable the last remaining active owner.' });
        return;
      }
    }

    const disabled = await withAudit(
      {
        staff: req.staff!,
        action: 'staff:disable',
        targetType: 'StaffUser',
        targetId,
        reason: `Disabled staff account for ${targetStaff.email}`,
        ip: req.ip,
        userAgent: req.get('User-Agent'),
      },
      async (tx) => {
        const resStaff = await tx.staffUser.update({
          where: { id: targetId },
          data: { status: 'disabled' },
        });
        return {
          result: resStaff,
          before: { status: targetStaff.status },
          after: { status: 'disabled' },
        };
      }
    );

    // No session revocation call is needed: requireStaff re-reads the staff row on every request,
    // so a disabled person is refused from their very next request. (The old code listed only the
    // first 50 sign-in accounts and passed a user id where Supabase expects the user's own token,
    // so it never signed anyone out.)
    res.status(200).json({ success: true, data: disabled });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to disable staff', { targetId, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to disable staff member.' });
  }
});

/**
 * POST /api/v2/admin/staff/:id/enable
 * Re-enables a previously disabled staff member.
 */
adminRouter.post('/staff/:id/enable', requireStaff('staff:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const targetId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  try {
    const targetStaff = await prisma.staffUser.findUnique({ where: { id: targetId } });
    if (!targetStaff) {
      res.status(404).json({ error: 'Staff member not found.' });
      return;
    }

    const enabled = await withAudit(
      {
        staff: req.staff!,
        action: 'staff:enable',
        targetType: 'StaffUser',
        targetId,
        reason: `Re-enabled staff account for ${targetStaff.email}`,
        ip: req.ip,
        userAgent: req.get('User-Agent'),
      },
      async (tx) => {
        const resStaff = await tx.staffUser.update({
          where: { id: targetId },
          data: { status: 'active' },
        });
        return {
          result: resStaff,
          before: { status: targetStaff.status },
          after: { status: 'active' },
        };
      }
    );

    res.status(200).json({ success: true, data: enabled });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to enable staff', { targetId, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to enable staff member.' });
  }
});

// ─────────────────────────────────────────────
// CUSTOMER DIRECTORY & CUSTOMER 360 ENDPOINTS
// ─────────────────────────────────────────────

/**
 * GET /api/v2/admin/customers
 * Paginated list of customers with search and filtering.
 */
adminRouter.get('/customers', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const { q, status, risk, page = '1', limit = '20' } = req.query;
  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const take = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 20));
  const skip = (pageNum - 1) * take;

  const whereClause: any = {};

  if (status && typeof status === 'string' && status !== 'all') {
    if (!ACCOUNT_STATUSES.includes(status)) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: `status must be one of: all, ${ACCOUNT_STATUSES.join(', ')}` });
      return;
    }
    whereClause.accountStatus = status;
  }
  if (typeof q === 'string' && q.length > 200) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Search text is too long.' });
    return;
  }

  if (risk && typeof risk === 'string' && risk !== 'all') {
    if (!RISK_LEVELS.includes(risk)) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: `risk must be one of: all, ${RISK_LEVELS.join(', ')}` });
      return;
    }
    const riskProfiles = await prisma.customerAdminProfile.findMany({
      where: { riskLevel: risk },
      select: { userId: true },
    });
    whereClause.id = { in: riskProfiles.map((p) => p.userId) };
  }

  if (q && typeof q === 'string' && q.trim()) {
    const searchTerm = q.trim();
    whereClause.OR = [
      { email: { contains: searchTerm, mode: 'insensitive' } },
      { fullName: { contains: searchTerm, mode: 'insensitive' } },
      { contactNumber: { contains: searchTerm } },
      { id: { equals: searchTerm } },
    ];
  }

  try {
    const [totalCount, users] = await Promise.all([
      prisma.user.count({ where: whereClause }),
      prisma.user.findMany({
        where: whereClause,
        skip,
        take,
        // Sorted in the database (sorting one page in the browser showed the wrong customers).
        orderBy: CUSTOMER_SORTS[typeof req.query.sort === 'string' && CUSTOMER_SORTS[req.query.sort] ? req.query.sort : 'newest'],
        select: {
          id: true,
          email: true,
          fullName: true,
          contactNumber: true,
          companyGstin: true,
          accountType: true,
          accountStatus: true,
          suspendedReason: true,
          suspendedAt: true,
          callingBalanceMinutes: true,
          minutesRemainingSeconds: true,
          totalMinutesConsumed: true,
          billingBalance: true,
          lastSeenAt: true,
          createdAt: true,
          _count: {
            select: {
              calls: true,
              agents: true,
              batches: true,
            },
          },
        },
      }),
    ]);

    // Fetch customer admin profiles
    const userIds = users.map((u) => u.id);
    const adminProfiles = await prisma.customerAdminProfile.findMany({
      where: { userId: { in: userIds } },
    });
    const profileMap = new Map(adminProfiles.map((p) => [p.userId, p]));

    const enrichedUsers = users.map((u) => ({
      ...u,
      adminProfile: profileMap.get(u.id) || null,
      callsCount: u._count.calls,
      agentsCount: u._count.agents,
      campaignsCount: u._count.batches,
    }));

    // Filter by risk if requested
    const filteredUsers = risk && typeof risk === 'string' && risk !== 'all'
      ? enrichedUsers.filter((u) => u.adminProfile?.riskLevel === risk)
      : enrichedUsers;

    res.status(200).json({
      success: true,
      data: filteredUsers,
      pagination: {
        page: pageNum,
        limit: take,
        total: totalCount,
        totalPages: Math.ceil(totalCount / take),
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list customers', { error: err.message });
    res.status(500).json({ error: 'Failed to retrieve customers' });
  }
});

/**
 * GET /api/v2/admin/customers/:id
 * Detailed Customer 360 profile.
 */
adminRouter.get('/customers/:id', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  try {
    // An explicit field list: the full row carried the password hash, the customer's own AI key,
    // encrypted calendar tokens and the carrier sub-account token to every staff role.
    const user = await prisma.user.findUnique({
      where: { id: customerId },
      select: {
        id: true,
        email: true,
        fullName: true,
        contactNumber: true,
        companyGstin: true,
        accountType: true,
        accountStatus: true,
        suspendedAt: true,
        suspendedReason: true,
        callingBalanceMinutes: true,
        minutesRemainingSeconds: true,
        totalMinutesConsumed: true,
        billingBalance: true,
        planExpiresAt: true,
        numberLocked: true,
        maxConcurrentCalls: true,
        dataRetentionDays: true,
        lastSeenAt: true,
        createdAt: true,
        updatedAt: true,
        vobizSubAccount: {
          select: { authId: true, kycMode: true, kycStatus: true, businessType: true, kycCallsBlocked: true, kycVerifiedAt: true, kycCheckedAt: true, kycVerifications: true, createdAt: true },
        },
        phoneNumbers: {
          select: { id: true, phoneNumber: true, status: true, kycStatus: true, telephonyProvider: true, purchasedAt: true, source: true },
        },
        // The customer's own carrier account (bring your own carrier). No token, no full Auth ID.
        carrierConnections: {
          select: { id: true, provider: true, status: true, lastHealthAt: true, lastHealthError: true, lastBalance: true, balanceCurrency: true, connectedAt: true, revokedAt: true },
        },
        kycDocuments: {
          select: {
            id: true, documentType: true, status: true, panNumber: true, panType: true, fullName: true, gstin: true,
            aadhaarNumber: true, failureReason: true, verifiedAt: true, createdAt: true, updatedAt: true,
          },
        },
      },
    });

    if (!user) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found' });
      return;
    }
    const kycDocuments = user.kycDocuments.map((d) => ({
      ...d,
      panNumber: maskTail(d.panNumber),
      aadhaarNumber: maskTail(d.aadhaarNumber),
    }));

    const [callsCount, agentsCount, phoneNumbersCount, apiKeysCount, adminProfile, totalPayments] = await Promise.all([
      prisma.call.count({ where: { userId: customerId } }),
      prisma.agent.count({ where: { userId: customerId } }),
      prisma.phoneNumber.count({ where: { userId: customerId } }),
      prisma.apiKey.count({ where: { userId: customerId, isActive: true } }),
      prisma.customerAdminProfile.findUnique({ where: { userId: customerId } }),
      // Fulfilled payments are stored as 'completed' ('paid' is kept for older rows).
      prisma.paymentTransaction.aggregate({
        where: { userId: customerId, status: { in: ['completed', 'paid'] } },
        _sum: { amount: true },
      }),
    ]);

    // Claritiy KYC only has an outcome for a Claritiy-managed number (or while that switch is on);
    // a customer on their own carrier account did KYC with the carrier: never "calls blocked" here.
    const kycNeeded = kycMattersFor(user, PlatformConfigService.getSwitches().managedNumbers);
    const kyc = kycSummary(user.vobizSubAccount, isPlatformAccount(user));
    res.status(200).json({
      success: true,
      data: {
        ...user,
        kycDocuments,
        // The same KYC summary the customer's own KYC page shows (utils/kycStatus.kycSummary).
        // "Calls blocked" only where it blocks something: a Claritiy-managed number in service.
        kyc: { ...kyc, callsBlocked: kyc.callsBlocked && kycMattersFor(user, false) },
        kycNeeded,
        adminProfile: adminProfile || null,
        stats: {
          callsCount,
          agentsCount,
          phoneNumbersCount,
          apiKeysCount,
          totalSpentInr: totalPayments._sum?.amount || 0,
        },
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to get customer 360', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to load customer details' });
  }
});

/**
 * GET /api/v2/admin/customers/:id/calls
 * Customer calls list.
 */
adminRouter.get('/customers/:id/calls', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { page = '1', limit = '20' } = req.query;
  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const take = Math.min(50, Math.max(1, parseInt(limit as string, 10) || 20));
  const skip = (pageNum - 1) * take;

  const isOwner = req.staff!.role === 'owner';

  try {
    const [total, calls] = await Promise.all([
      prisma.call.count({ where: { userId: customerId } }),
      prisma.call.findMany({
        where: { userId: customerId },
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          recipientPhoneNumber: true,
          status: true,
          callDirection: true,
          durationSeconds: true,
          createdAt: true,
          recordingUrl: isOwner ? true : false,
          summary: isOwner ? true : false,
          sentiment: true,
          agent: {
            select: { id: true, name: true },
          },
        },
      }),
    ]);

    res.status(200).json({
      success: true,
      // The carrier recording address never leaves the server: the owner gets hasRecording and
      // asks POST /calls/:id/recording-link for a short-lived, audited playback link.
      data: calls.map(({ recordingUrl, ...c }: any) => ({ ...c, hasRecording: isOwner ? Boolean(recordingUrl) : undefined })),
      pagination: {
        page: pageNum,
        limit: take,
        total,
        totalPages: Math.ceil(total / take),
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to get customer calls', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to load customer calls' });
  }
});

/**
 * GET /api/v2/admin/customers/:id/ledger
 * Customer minutes ledger transactions.
 */
adminRouter.get('/customers/:id/ledger', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { limit = '50' } = req.query;
  const take = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 50));

  try {
    const entries = await prisma.minutesLedger.findMany({
      where: { userId: customerId },
      take,
      orderBy: { createdAt: 'desc' },
    });

    res.status(200).json({ success: true, data: entries });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to get customer ledger', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to load minutes ledger' });
  }
});

/**
 * GET /api/v2/admin/customers/:id/agents
 * Customer's agents list for the admin detail view.
 */
adminRouter.get('/customers/:id/agents', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { page = '1', limit = '20' } = req.query;
  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const take = Math.min(50, Math.max(1, parseInt(limit as string, 10) || 20));
  const skip = (pageNum - 1) * take;

  try {
    const [total, agents] = await Promise.all([
      prisma.agent.count({ where: { userId: customerId } }),
      prisma.agent.findMany({
        where: { userId: customerId },
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          description: true,
          status: true,
          agentType: true,
          direction: true,
          model: true,
          voiceName: true,
          createdAt: true,
          updatedAt: true,
          _count: {
            select: { calls: true, batches: true },
          },
        },
      }),
    ]);

    res.status(200).json({
      success: true,
      data: agents.map((a) => ({ ...a, callsCount: a._count.calls, campaignsCount: a._count.batches })),
      pagination: { page: pageNum, limit: take, total, totalPages: Math.ceil(total / take) },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to get customer agents', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to load customer agents' });
  }
});

/**
 * GET /api/v2/admin/customers/:id/campaigns
 * Customer's Batch campaigns for the admin detail view.
 */
adminRouter.get('/customers/:id/campaigns', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { page = '1', limit = '20' } = req.query;
  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const take = Math.min(50, Math.max(1, parseInt(limit as string, 10) || 20));
  const skip = (pageNum - 1) * take;

  try {
    const [total, campaigns] = await Promise.all([
      prisma.batch.count({ where: { userId: customerId } }),
      prisma.batch.findMany({
        where: { userId: customerId },
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          status: true,
          totalRecipients: true,
          completedCount: true,
          failedCount: true,
          createdAt: true,
          startedAt: true,
          completedAt: true,
          agent: { select: { id: true, name: true } },
        },
      }),
    ]);

    res.status(200).json({
      success: true,
      data: campaigns,
      pagination: { page: pageNum, limit: take, total, totalPages: Math.ceil(total / take) },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to get customer campaigns', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to load customer campaigns' });
  }
});

/**
 * GET /api/v2/admin/customers/:id/payments
 * Customer's payment transactions and invoices for the admin detail view.
 */
adminRouter.get('/customers/:id/payments', requireStaff('payments:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const { page = '1', limit = '20' } = req.query;
  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const take = Math.min(50, Math.max(1, parseInt(limit as string, 10) || 20));
  const skip = (pageNum - 1) * take;

  try {
    const [total, transactions] = await Promise.all([
      prisma.paymentTransaction.count({ where: { userId: customerId } }),
      prisma.paymentTransaction.findMany({
        where: { userId: customerId },
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          invoice: {
            select: {
              id: true,
              invoiceNumber: true,
              amountInr: true,
              subtotalInr: true,
              gstRate: true,
              gstAmountInr: true,
              buyerGstin: true,
              sellerGstin: true,
              status: true,
              pdfUrl: true,
              createdAt: true,
            },
          },
        },
      }),
    ]);

    res.status(200).json({
      success: true,
      data: transactions,
      pagination: { page: pageNum, limit: take, total, totalPages: Math.ceil(total / take) },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to get customer payments', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to load customer payments' });
  }
});


/**
 * GET /api/v2/admin/customers/:id/notes
 * CRM Notes for customer.
 */
adminRouter.get('/customers/:id/notes', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  try {
    const notes = await prisma.customerNote.findMany({
      where: { userId: customerId },
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
    });

    res.status(200).json({ success: true, data: notes });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to get customer notes', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to load notes' });
  }
});

/**
 * POST /api/v2/admin/customers/:id/notes
 * Create a CRM note.
 */
adminRouter.post('/customers/:id/notes', requireStaff('customers:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = paramOf(req);
  const { body, pinned = false } = req.body || {};

  if (typeof body !== 'string' || !body.trim() || body.length > 5000) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'A note of 1-5,000 characters is required.' });
    return;
  }
  if (!(await customerExists(customerId))) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
    return;
  }

  try {
    const note = await prisma.customerNote.create({
      data: {
        userId: customerId,
        staffId: req.staff!.id,
        staffEmail: req.staff!.email,
        body: body.trim(),
        pinned: !!pinned,
      },
    });

    res.status(201).json({ success: true, data: note });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to create note', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to create note' });
  }
});

/**
 * GET /api/v2/admin/customers/:id/follow-ups
 * Follow-ups for customer.
 */
adminRouter.get('/customers/:id/follow-ups', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  try {
    const followUps = await prisma.followUp.findMany({
      where: { userId: customerId },
      orderBy: { dueAt: 'asc' },
    });

    res.status(200).json({ success: true, data: followUps });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to get follow-ups', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to load follow-ups' });
  }
});

/**
 * POST /api/v2/admin/customers/:id/follow-ups
 * Schedule a new follow-up.
 */
adminRouter.post('/customers/:id/follow-ups', requireStaff('customers:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = paramOf(req);
  const { note, dueAt } = req.body || {};
  const due = typeof dueAt === 'string' || typeof dueAt === 'number' ? new Date(dueAt) : null;
  const maxDue = Date.now() + 2 * 365 * 86400000;

  if (typeof note !== 'string' || !note.trim() || note.length > 2000 || !due || Number.isNaN(due.getTime()) || due.getTime() > maxDue) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'A note (up to 2,000 characters) and a valid due date within two years are required.' });
    return;
  }
  if (!(await customerExists(customerId))) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
    return;
  }

  try {
    const followUp = await prisma.followUp.create({
      data: {
        userId: customerId,
        staffId: req.staff!.id,
        note: note.trim(),
        dueAt: due,
      },
    });

    res.status(201).json({ success: true, data: followUp });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to create follow-up', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to schedule follow-up' });
  }
});

/**
 * POST /api/v2/admin/customers/:id/follow-ups/:followUpId/done
 * Marks a follow-up as done (it stays in the history).
 */
adminRouter.post('/customers/:id/follow-ups/:followUpId/done', requireStaff('customers:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = paramOf(req);
  const followUpId = paramOf(req, 'followUpId');
  try {
    // Compound filter: the follow-up must belong to this customer.
    const updated = await prisma.followUp.updateMany({
      where: { id: followUpId, userId: customerId, doneAt: null },
      data: { doneAt: new Date() },
    });
    if (updated.count === 0) {
      const exists = await prisma.followUp.findFirst({ where: { id: followUpId, userId: customerId }, select: { id: true } });
      if (!exists) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Follow-up not found.' });
        return;
      }
    }
    res.status(200).json({ success: true });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to complete follow-up', { customerId, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to update follow-up.' });
  }
});

/**
 * PATCH /api/v2/admin/customers/:id/profile
 * Update tags, risk level, or assigned staff.
 */
adminRouter.patch('/customers/:id/profile', requireStaff('customers:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = paramOf(req);
  const { tags, riskLevel, riskNote, assignedStaffId } = req.body || {};
  const reason = reasonOf(req.body) || 'Customer profile updated';

  const cleanTags = tags === undefined ? undefined
    : Array.isArray(tags) && tags.length <= 20 && tags.every((t) => typeof t === 'string' && t.trim() && t.length <= 40)
      ? Array.from(new Set(tags.map((t: string) => t.trim().toLowerCase())))
      : null;
  if (cleanTags === null
    || (riskLevel !== undefined && !RISK_LEVELS.includes(riskLevel))
    || (riskNote !== undefined && riskNote !== null && (typeof riskNote !== 'string' || riskNote.length > 1000))
    || (assignedStaffId !== undefined && assignedStaffId !== null && typeof assignedStaffId !== 'string')) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: `Up to 20 tags of 40 characters; risk level one of ${RISK_LEVELS.join(', ')}; note up to 1,000 characters.` });
    return;
  }

  try {
    if (!(await customerExists(customerId))) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
      return;
    }
    if (assignedStaffId) {
      const owner = await prisma.staffUser.findUnique({ where: { id: assignedStaffId }, select: { status: true } });
      if (!owner || owner.status === 'disabled') {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Assigned staff member not found or disabled.' });
        return;
      }
    }
    const before = await prisma.customerAdminProfile.findUnique({ where: { userId: customerId } });
    const updated = await withAudit(
      {
        ...auditBase(req),
        action: 'customers:profile_update',
        targetType: 'CustomerAdminProfile',
        targetId: customerId,
        customerId,
        reason,
      },
      async (tx) => {
        const row = await tx.customerAdminProfile.upsert({
          where: { userId: customerId },
          create: {
            userId: customerId,
            tags: cleanTags || [],
            riskLevel: riskLevel || 'none',
            riskNote: riskNote || null,
            assignedStaffId: assignedStaffId || null,
          },
          update: {
            tags: cleanTags,
            riskLevel: riskLevel || undefined,
            riskNote: riskNote !== undefined ? riskNote : undefined,
            assignedStaffId: assignedStaffId !== undefined ? assignedStaffId : undefined,
          },
        });
        return {
          result: row,
          before: before ? { tags: before.tags, riskLevel: before.riskLevel, riskNote: before.riskNote, assignedStaffId: before.assignedStaffId } : undefined,
          after: { tags: row.tags, riskLevel: row.riskLevel, riskNote: row.riskNote, assignedStaffId: row.assignedStaffId },
        };
      }
    );

    res.status(200).json({ success: true, data: updated });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to update customer profile', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

/** Indian GSTIN: 2-digit state, PAN, entity number, "Z", check character (same rule as KYC). */
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

/**
 * PATCH /api/v2/admin/customers/:id/account { fullName?, contactNumber?, companyGstin?, reason }
 * Corrects a customer's account details (name, contact number, GSTIN used on invoices). The email
 * is the sign-in identity at Supabase and is not changed here. Audited; the customer sees
 * "Account details updated by Claritiy Support" in their activity log.
 */
adminRouter.patch('/customers/:id/account', requireStaff('customers:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = paramOf(req);
  const body = req.body || {};
  const reason = reasonOf(body);
  const errors: string[] = [];
  const data: { fullName?: string; contactNumber?: string; companyGstin?: string | null } = {};

  if (!reason) errors.push('A reason (3-500 characters) is required.');
  if (body.fullName !== undefined) {
    const name = typeof body.fullName === 'string' ? body.fullName.replace(/\s+/g, ' ').trim() : '';
    // eslint-disable-next-line no-control-regex
    if (name.length < 2 || name.length > 120 || /[\u0000-\u001f<>]/.test(name)) errors.push('Name must be 2-120 characters, without < or >.');
    else data.fullName = name;
  }
  if (body.contactNumber !== undefined) {
    const phone = normalizePhoneNumber(body.contactNumber);
    if (!phone.ok) errors.push(phone.error);
    else data.contactNumber = phone.e164;
  }
  if (body.companyGstin !== undefined) {
    const g = body.companyGstin === null ? '' : typeof body.companyGstin === 'string' ? body.companyGstin.trim().toUpperCase() : null;
    if (g === null || (g !== '' && !GSTIN_RE.test(g))) errors.push('GSTIN must be 15 characters like 27ABCDE1234F1Z5 (leave empty to remove it).');
    else data.companyGstin = g || null;
  }
  if (body.email !== undefined) errors.push('The email is the sign-in address and cannot be changed from the console.');
  if (!errors.length && Object.keys(data).length === 0) errors.push('Nothing to change: send a name, contact number or GSTIN.');
  if (errors.length) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: errors.join(' '), errors });
    return;
  }

  try {
    const before = await prisma.user.findUnique({ where: { id: customerId }, select: { fullName: true, contactNumber: true, companyGstin: true } });
    if (!before) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
      return;
    }
    // One mobile number, one account (owner rule 2026-12-16), for staff edits too.
    if (data.contactNumber && await contactNumberTakenByOther(data.contactNumber, customerId)) {
      res.status(409).json({ error: CONTACT_NUMBER_TAKEN_CODE, message: 'This mobile number is already on another customer account. Each mobile number can belong to one account only.' });
      return;
    }
    const updated = await withAudit(
      {
        ...auditBase(req),
        action: 'customers:account_update',
        targetType: 'User',
        targetId: customerId,
        customerId,
        reason: reason!,
        isCustomerVisible: true,
        customerActionDescription: 'Account details updated by Claritiy Support',
      },
      async (tx) => {
        const row = await tx.user.update({ where: { id: customerId }, data, select: { id: true, fullName: true, contactNumber: true, companyGstin: true } });
        const changed = Object.keys(data) as Array<keyof typeof data>;
        return {
          result: row,
          before: Object.fromEntries(changed.map((k) => [k, before[k] ?? null])),
          after: Object.fromEntries(changed.map((k) => [k, row[k] ?? null])),
        };
      }
    );
    res.status(200).json({ success: true, data: updated });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to update customer account', { customerId, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to update the account details' });
  }
});

/**
 * POST /api/v2/admin/customers/:id/force-logout
 * Revokes customer sessions.
 */
adminRouter.post('/customers/:id/force-logout', requireStaff('security:force_logout'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = paramOf(req);
  const reason = reasonOf(req.body) || 'Staff initiated forced session termination';

  try {
    const user = await prisma.user.findUnique({ where: { id: customerId }, select: { id: true, sessionsRevokedAt: true } });
    if (!user) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found' });
      return;
    }

    // Every session signed in before now is refused by requireAuth from the next request on
    // (the customer can sign in again). Recorded in the same transaction as the audit entry.
    const revokedAt = new Date();
    await withAudit(
      {
        ...auditBase(req),
        action: 'security:force_logout',
        targetType: 'User',
        targetId: customerId,
        customerId,
        reason,
        isCustomerVisible: true,
        customerActionDescription: 'All sessions were signed out by Claritiy Support',
      },
      async (tx) => {
        await tx.user.update({ where: { id: customerId }, data: { sessionsRevokedAt: revokedAt } });
        return { result: { terminated: true }, before: { sessionsRevokedAt: user.sessionsRevokedAt ? user.sessionsRevokedAt.toISOString() : null }, after: { sessionsRevokedAt: revokedAt.toISOString() } };
      }
    );

    res.status(200).json({ success: true, message: 'All of this customer\'s sessions are signed out. They can sign in again.' });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to force logout customer', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to terminate sessions' });
  }
});

/**
 * POST /api/v2/admin/customers/:id/revoke-api-keys
 * Revokes all API keys for the customer.
 */
adminRouter.post('/customers/:id/revoke-api-keys', requireStaff('security:revoke_keys'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = paramOf(req);
  const reason = reasonOf(req.body) || 'Staff revoked all customer API keys';

  try {
    if (!(await customerExists(customerId))) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
      return;
    }
    const count = await withAudit(
      {
        ...auditBase(req),
        action: 'security:revoke_keys',
        targetType: 'User',
        targetId: customerId,
        customerId,
        reason,
        isCustomerVisible: true,
        customerActionDescription: 'All API keys were revoked by Claritiy Support',
      },
      async (tx) => {
        const updated = await tx.apiKey.updateMany({
          where: { userId: customerId, isActive: true },
          data: { isActive: false },
        });
        return { result: updated.count, after: { revokedKeysCount: updated.count } };
      }
    );

    res.status(200).json({ success: true, revokedCount: count });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to revoke API keys', { customerId, error: err.message });
    res.status(500).json({ error: 'Failed to revoke API keys' });
  }
});

/**
 * GET /api/v2/admin/metrics/overview
 * Platform-wide overview counters including agents, campaigns, call status breakdown.
 * Gemini tokens: the last 30 days from the usage meter (a failed read never breaks the page).
 */
adminRouter.get('/metrics/overview', requireStaff('metrics:view'), async (_req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const [
      totalUsers,
      activeUsers,
      suspendedUsers,
      restrictedUsers,
      totalCalls,
      completedCalls,
      failedCalls,
      inProgressCalls,
      queuedCalls,
      totalAgents,
      totalCampaigns,
      totalMinutesLedger,
      vobizMinutesUsed,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { accountStatus: 'active' } }),
      prisma.user.count({ where: { accountStatus: 'suspended' } }),
      prisma.user.count({ where: { accountStatus: 'restricted' } }),
      prisma.call.count(),
      prisma.call.count({ where: { status: 'completed' } }),
      // Both spellings are stored (carrier callbacks use hyphens, the app uses underscores).
      prisma.call.count({ where: { status: { in: ['failed', 'no_answer', 'no-answer', 'busy'] } } }),
      prisma.call.count({ where: { status: { in: ['in_progress', 'in-progress'] } } }),
      prisma.call.count({ where: { status: { in: ['queued', 'ringing', 'initiated'] } } }),
      prisma.agent.count(),
      prisma.batch.count(),
      // Free minutes given by staff (purchases are counted separately below).
      prisma.minutesLedger.aggregate({
        where: { reason: 'admin_grant', deltaSeconds: { gt: 0 } },
        _sum: { deltaSeconds: true },
      }),
      prisma.minutesLedger.aggregate({
        where: { reason: 'call_usage', deltaSeconds: { lt: 0 } },
        _sum: { deltaSeconds: true },
      }),
    ]);
    const purchasedMinutes = await prisma.minutesLedger.aggregate({
      where: { reason: 'plan_purchase', deltaSeconds: { gt: 0 } },
      _sum: { deltaSeconds: true },
    });
    const geminiLast30 = await usageOverview({ days: 30 }).catch((err: any) => {
      logger.warn('[ADMIN_API] Overview could not read Gemini usage', { error: err?.message });
      return null;
    });

    res.status(200).json({
      success: true,
      data: {
        totalCustomers: totalUsers,
        activeCustomers: activeUsers,
        suspendedCustomers: suspendedUsers,
        restrictedCustomers: restrictedUsers,
        inactiveCustomers: totalUsers - activeUsers - suspendedUsers - restrictedUsers,
        totalCallsPlaced: totalCalls,
        callsByStatus: {
          completed: completedCalls,
          failed: failedCalls,
          inProgress: inProgressCalls,
          queued: queuedCalls,
        },
        totalAgents,
        totalCampaigns,
        totalMinutesGranted: Math.round((totalMinutesLedger._sum.deltaSeconds || 0) / 60),
        totalMinutesPurchased: Math.round((purchasedMinutes._sum.deltaSeconds || 0) / 60),
        vobizMinutesUsed: Math.round(Math.abs(vobizMinutesUsed._sum.deltaSeconds || 0) / 60),
        // Metered per call/request since 2026-12-01 (gemini_usage_events); details on AI Usage.
        geminiTokenUsage: geminiLast30
          ? { available: true, days: 30, totalTokens: geminiLast30.total.totalTokens, requests: geminiLast30.total.requests, costUsd: geminiLast30.total.costUsd }
          : { available: false, note: 'Token usage could not be read right now. Open AI Usage for details.' },
        dataSource: 'internal_ledger',
        lastSyncedAt: new Date().toISOString(),
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to fetch metrics overview', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch overview metrics' });
  }
});

/**
 * GET /api/v2/admin/usage
 * Platform usage breakdown by customer, recent telephony ledger activity, and provider health.
 */
adminRouter.get('/usage', requireStaff('metrics:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const [topConsumers, recentUsageTransactions, totalUsageAgg, totalGrantedAgg] = await Promise.all([
      prisma.user.findMany({
        take: 25,
        orderBy: { totalMinutesConsumed: 'desc' },
        select: {
          id: true,
          email: true,
          fullName: true,
          accountType: true,
          accountStatus: true,
          totalMinutesConsumed: true,
          callingBalanceMinutes: true,
          minutesRemainingSeconds: true,
          createdAt: true,
          _count: {
            select: { calls: true, agents: true },
          },
        },
      }),
      prisma.minutesLedger.findMany({
        where: { reason: 'call_usage' },
        take: 30,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: { id: true, email: true, fullName: true },
          },
        },
      }),
      prisma.minutesLedger.aggregate({
        where: { reason: 'call_usage' },
        _sum: { deltaSeconds: true },
        _count: true,
      }),
      prisma.minutesLedger.aggregate({
        where: { reason: 'admin_grant', deltaSeconds: { gt: 0 } },
        _sum: { deltaSeconds: true },
      }),
    ]);
    const totalPurchasedAgg = await prisma.minutesLedger.aggregate({
      where: { reason: 'plan_purchase', deltaSeconds: { gt: 0 } },
      _sum: { deltaSeconds: true },
    });

    res.status(200).json({
      success: true,
      data: {
        summary: {
          totalMinutesUsed: Math.round(Math.abs(totalUsageAgg._sum.deltaSeconds || 0) / 60),
          totalMinutesGranted: Math.round((totalGrantedAgg._sum.deltaSeconds || 0) / 60),
          totalMinutesPurchased: Math.round((totalPurchasedAgg._sum.deltaSeconds || 0) / 60),
          callUsageRecordsCount: totalUsageAgg._count,
          providerStatus: {
            vobiz: {
              source: 'Internal Ledger',
              isLiveSynced: false,
              note: 'Tracked via MinutesLedger call_usage debits. Reconciliation job with Vobiz vendor API is not yet automated.',
            },
            gemini: {
              source: 'Gemini usage records',
              isLiveSynced: false,
              note: 'Tokens per account and feature are on the AI Usage page (as reported by Google; costs are estimates from your price list).',
            },
          },
        },
        topConsumers: topConsumers.map((u) => ({
          ...u,
          callsCount: u._count.calls,
          agentsCount: u._count.agents,
        })),
        recentActivity: recentUsageTransactions,
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to fetch usage metrics', { error: err.message });
    res.status(500).json({ error: 'Failed to load usage data' });
  }
});

/**
 * GET /api/v2/admin/calls
 * Platform-wide calls list with filtering and search.
 */
adminRouter.get('/calls', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const { page = '1', limit = '25', status, direction, q } = req.query;
  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const take = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 25));
  const skip = (pageNum - 1) * take;

  const whereClause: any = {};
  // A status filter matches both stored spellings (no-answer / no_answer, in-progress / in_progress).
  const STATUS_ALIASES: Record<string, string[]> = {
    completed: ['completed'],
    failed: ['failed'],
    no_answer: ['no_answer', 'no-answer'],
    busy: ['busy'],
    in_progress: ['in_progress', 'in-progress'],
    ringing: ['ringing', 'initiated'],
    queued: ['queued'],
    cancelled: ['cancelled', 'canceled'],
  };
  if (status && typeof status === 'string' && status !== 'all') {
    if (!STATUS_ALIASES[status]) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: `status must be one of: all, ${Object.keys(STATUS_ALIASES).join(', ')}` });
      return;
    }
    whereClause.status = { in: STATUS_ALIASES[status] };
  }
  if (direction && typeof direction === 'string' && direction !== 'all') {
    if (!['inbound', 'outbound'].includes(direction)) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'direction must be all, inbound or outbound' });
      return;
    }
    whereClause.callDirection = direction;
  }
  if (typeof q === 'string' && q.length > 200) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Search text is too long.' });
    return;
  }
  if (q && typeof q === 'string' && q.trim()) {
    const term = q.trim();
    whereClause.OR = [
      { recipientPhoneNumber: { contains: term } },
      { id: { equals: term } },
      { user: { email: { contains: term, mode: 'insensitive' } } },
    ];
  }

  const isOwner = req.staff!.role === 'owner';

  try {
    const [total, calls] = await Promise.all([
      prisma.call.count({ where: whereClause }),
      prisma.call.findMany({
        where: whereClause,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          recipientPhoneNumber: true,
          fromPhoneNumber: true,
          status: true,
          endReason: true,
          endDetail: true,
          endedBy: true,
          callDirection: true,
          durationSeconds: true,
          createdAt: true,
          recordingUrl: isOwner,
          summary: isOwner,
          sentiment: true,
          agent: {
            select: { id: true, name: true },
          },
          batch: {
            select: { id: true, name: true },
          },
          user: {
            select: { id: true, email: true, fullName: true },
          },
        },
      }),
    ]);

    res.status(200).json({
      success: true,
      // The carrier recording address never leaves the server: the owner gets hasRecording and
      // asks POST /calls/:id/recording-link for a short-lived, audited playback link.
      data: calls.map(({ recordingUrl, ...c }: any) => ({ ...c, hasRecording: isOwner ? Boolean(recordingUrl) : undefined })),
      pagination: {
        page: pageNum,
        limit: take,
        total,
        totalPages: Math.ceil(total / take),
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list platform calls', { error: err.message });
    res.status(500).json({ error: 'Failed to retrieve calls' });
  }
});

/**
 * GET /api/v2/admin/numbers
 * Platform-wide phone numbers list.
 */
adminRouter.get('/numbers', requireStaff('customers:view'), async (_req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const numbers = await prisma.phoneNumber.findMany({
      orderBy: { purchasedAt: 'desc' },
      take: 2000,
      select: {
        id: true,
        phoneNumber: true,
        telephonyProvider: true,
        status: true,
        kycStatus: true,
        purchasedAt: true,
        region: true,
        // 'managed' = Claritiy rents it on its carrier account; 'byoc' = the customer's own carrier account.
        source: true,
        inboundLinkedAt: true,
        userId: true,
        user: {
          select: { id: true, email: true, fullName: true },
        },
        agent: {
          select: { id: true, name: true },
        },
        connection: {
          select: { id: true, provider: true, status: true },
        },
      },
    });

    // A number the customer deleted that the carrier has not released yet ('release_pending', up to
    // 15 days after its last call): since when, and why, from the audit entry the delete wrote.
    const pendingIds = numbers.filter((n) => n.status === 'release_pending').map((n) => n.id);
    const pendingLogs = pendingIds.length
      ? await prisma.auditLog.findMany({
          where: { action: 'number.release_pending', targetId: { in: pendingIds } },
          orderBy: { createdAt: 'asc' },
          select: { targetId: true, metadata: true, createdAt: true },
        })
      : [];
    const pendingInfo = new Map<string, { since: Date; reason: string | null; retryAfter: string | null }>();
    for (const log of pendingLogs) {
      const meta = (log.metadata || {}) as { reason?: string; retryAfter?: string | null };
      const first = pendingInfo.get(log.targetId as string);
      // 'since' = the first time it was deleted; reason and retry date = the latest attempt.
      pendingInfo.set(log.targetId as string, { since: first?.since || log.createdAt, reason: meta.reason || null, retryAfter: meta.retryAfter || null });
    }

    res.status(200).json({
      success: true,
      data: numbers.map((n) => ({
        ...n,
        releasePending: n.status === 'release_pending' ? (pendingInfo.get(n.id) || { since: null, reason: null, retryAfter: null }) : null,
      })),
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list phone numbers', { error: err.message });
    res.status(500).json({ error: 'Failed to retrieve phone numbers' });
  }
});

/**
 * GET /api/v2/admin/carrier-connections
 * Every customer's own carrier account (bring your own carrier): status, last health check, balance
 * and numbers. Never sends the carrier token (encrypted or not) or the full Auth ID.
 */
adminRouter.get('/carrier-connections', requireStaff('customers:view'), async (_req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const [rows, byStatus] = await Promise.all([
      prisma.carrierConnection.findMany({
        orderBy: { createdAt: 'desc' },
        take: 1000,
        select: {
          id: true, provider: true, status: true, authId: true, applicationId: true,
          lastHealthAt: true, lastHealthError: true, lastBalance: true, balanceCurrency: true, lowBalanceAt: true,
          connectedAt: true, revokedAt: true, createdAt: true,
          user: { select: { id: true, email: true, fullName: true } },
          numbers: { select: { status: true, inboundLinkedAt: true } },
        },
      }),
      prisma.carrierConnection.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);
    res.status(200).json({
      success: true,
      data: rows.map(({ authId, applicationId, numbers, ...c }) => ({
        ...c,
        authIdMasked: maskTail(authId),
        inboundApplicationReady: Boolean(applicationId),
        numbers: numbers.length,
        numbersInboundReady: numbers.filter((n) => n.inboundLinkedAt).length,
      })),
      summary: {
        managedNumbers: PlatformConfigService.getSwitches().managedNumbers,
        byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list carrier connections', { error: err.message });
    res.status(500).json({ success: false, error: 'INTERNAL_ERROR', message: 'Failed to load carrier connections' });
  }
});

/**
 * POST /api/v2/admin/numbers/:id/retry-release   { reason }
 * A number the customer deleted that the carrier would not release yet (cool-off up to 15 days after
 * its last call) is retried by the daily job. This asks the carrier again right now, e.g. after the
 * cool-off date. Only Claritiy-rented numbers: a customer's own number is never released by us.
 */
adminRouter.post('/numbers/:id/retry-release', requireStaff('numbers:activate'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const reason = reasonOf(req.body);
  if (!reason) {
    sendValidation(res, ['A reason (3 to 500 characters) is required.']);
    return;
  }
  try {
    const number = await prisma.phoneNumber.findUnique({ where: { id }, select: { id: true, userId: true, phoneNumber: true, status: true, source: true } });
    if (!number) {
      res.status(404).json({ success: false, error: 'NOT_FOUND', message: 'Number not found' });
      return;
    }
    if (number.status !== 'release_pending' || number.source !== 'managed') {
      res.status(409).json({ success: false, error: 'NOT_RELEASE_PENDING', message: 'Only a deleted Claritiy number that is waiting for the carrier can be released again.' });
      return;
    }
    // The carrier call runs outside the audit transaction (it uses its own connection and can take seconds).
    const { UsageSyncService } = await import('../services/UsageSyncService');
    const result = await UsageSyncService.releaseNumber(number.id, number.userId);
    const retryAfter = result.released ? null : (result.retryAfter ? new Date(result.retryAfter).toISOString() : null);
    const carrierReason = result.released ? null : result.reason;
    await withAudit(
      { ...auditBase(req), action: 'numbers:retry_release', targetType: 'PhoneNumber', targetId: number.id, customerId: number.userId, reason },
      async () => ({ result: null, before: { status: 'release_pending', phoneNumber: number.phoneNumber }, after: { released: result.released, retryAfter, carrier: carrierReason } })
    );
    res.status(200).json({
      success: true,
      data: { released: result.released, retryAfter, reason: carrierReason },
      message: result.released ? 'The carrier released the number; it is removed.' : 'The carrier still holds the number. The daily job keeps trying.',
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to retry number release', { id, error: err.message });
    res.status(500).json({ success: false, error: 'INTERNAL_ERROR', message: 'Failed to retry the release.' });
  }
});

/**
 * GET /api/v2/admin/payments
 * Platform-wide payment transactions and invoices.
 */
adminRouter.get('/payments', requireStaff('payments:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const { page = '1', limit = '25' } = req.query;
  const pageNum = Math.max(1, Math.min(10_000, parseInt(page as string, 10) || 1));
  const take = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 25));
  const skip = (pageNum - 1) * take;

  // ?from=&to= (IST days), ?q= (payment/order id, invoice no., customer email or name),
  // ?status=, ?plan=, ?source= : the same filter as the summary and the CSV export.
  const parsed = parsePaymentFilter(req.query as Record<string, unknown>);
  if (!parsed.ok) {
    sendValidation(res, parsed.errors);
    return;
  }

  try {
    const whereClause = await paymentWhere(parsed.filter);
    const [total, transactions] = await Promise.all([
      prisma.paymentTransaction.count({ where: whereClause }),
      prisma.paymentTransaction.findMany({
        where: whereClause,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          invoice: {
            select: { id: true, invoiceNumber: true, amountInr: true, status: true, pdfUrl: true },
          },
        },
      }),
    ]);

    // Enrich with user emails
    const userIds = Array.from(new Set(transactions.map((t) => t.userId)));
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, email: true, fullName: true },
    });
    const userMap = new Map(users.map((u) => [u.id, u]));

    const enriched = transactions.map((t) => ({
      ...t,
      user: userMap.get(t.userId) || null,
    }));

    res.status(200).json({
      success: true,
      data: enriched,
      pagination: {
        page: pageNum,
        limit: take,
        total,
        totalPages: Math.ceil(total / take),
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list payments', { error: err.message });
    res.status(500).json({ error: 'Failed to retrieve payments' });
  }
});

/**
 * GET /api/v2/admin/payments/summary?from=&to=&q=&status=&plan=&source=
 * Revenue analysis of the filtered payments (totals, new vs repeat, months in IST, plans,
 * sources, GST on their invoices, top customers). Owner, admin and finance only.
 */
adminRouter.get('/payments/summary', requireStaff('payments:analytics'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const parsed = parsePaymentFilter(req.query as Record<string, unknown>);
  if (!parsed.ok) {
    sendValidation(res, parsed.errors);
    return;
  }
  try {
    res.status(200).json({ success: true, data: await paymentSummary(parsed.filter) });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to summarise payments', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to summarise payments' });
  }
});

/**
 * GET /api/v2/admin/audit-logs
 * Platform-wide immutable audit logs.
 */
adminRouter.get('/audit-logs', requireStaff('audit:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const { page = '1', limit = '30', action, staffId, customerId } = req.query;
  const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
  const take = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 30));
  const skip = (pageNum - 1) * take;

  const whereClause: any = {};
  if (action && typeof action === 'string') whereClause.action = action;
  if (staffId && typeof staffId === 'string') whereClause.staffId = staffId;
  if (customerId && typeof customerId === 'string') whereClause.customerId = customerId;

  try {
    const [total, logs] = await Promise.all([
      prisma.adminAuditLog.count({ where: whereClause }),
      prisma.adminAuditLog.findMany({
        where: whereClause,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    res.status(200).json({
      success: true,
      data: logs,
      pagination: {
        page: pageNum,
        limit: take,
        total,
        totalPages: Math.ceil(total / take),
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list audit logs', { error: err.message });
    res.status(500).json({ error: 'Failed to retrieve audit logs' });
  }
});

/**
 * GET /api/v2/admin/metrics/daily
 * Daily rollups for the overview charts (IST Asia/Kolkata boundary).
 */
adminRouter.get('/metrics/daily', requireStaff('metrics:view'), async (_req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    // The LATEST 14 days, oldest first for the chart (audit #62: ascending + take returned the
    // oldest 14 days ever recorded).
    const latest = await prisma.dailyMetric.findMany({
      take: 14,
      orderBy: { date: 'desc' },
    });
    const dailyMetrics = latest.reverse();

    res.status(200).json({ success: true, data: dailyMetrics });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to fetch daily metrics', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch daily metrics' });
  }
});

/**
 * Number activation and KYC "reset" routes were removed (fix/admin-panel 2026-11-23):
 *  - PATCH /numbers/:id/activate marked a number active AND its KYC verified without any check,
 *    bypassing the real KYC state and the paid-plan rule (CLAUDE.md B9: never auto-approve).
 *  - POST /customers/:id/kyc/reset only set phone_numbers.kyc_status = pending, which blocked the
 *    customer's calls while the real KYC record (carrier sub-account, documents) stayed unchanged.
 * Neither was called by the admin console. KYC truth comes from the carrier sync (routes/kyc.ts).
 */

/**
 * POST /api/v2/admin/calls/:id/terminate
 * Terminates an in-flight call session immediately (single hang-up path: CallService.terminateCall).
 */
adminRouter.post('/calls/:id/terminate', requireStaff('calls:terminate'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const callId = paramOf(req);
  const reason = reasonOf(req.body) || 'Staff initiated immediate call termination';

  try {
    const callRow = await prisma.call.findUnique({ where: { id: callId }, select: { id: true, userId: true, status: true } });
    if (!callRow) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Call not found.' });
      return;
    }
    // Same end path as a supervisor hang-up (final status, minutes billed once, carrier leg closed).
    await CallService.terminateCall(callId, 'user_terminated', `Ended by Claritiy support: ${reason}`.slice(0, 300), 'system');
    await withAudit(
      {
        ...auditBase(req),
        action: 'calls:terminate',
        targetType: 'Call',
        targetId: callId,
        customerId: callRow.userId,
        reason,
      },
      async () => ({ result: { terminated: true }, before: { status: callRow.status } })
    );

    res.status(200).json({ success: true, message: 'Call terminated successfully.' });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to terminate call', { callId, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to terminate call.' });
  }
});

// ─── Plans: built-in (server price list) and private custom plans ───

/** Account tiers a custom plan may grant: exactly the tiers the built-in plans use. */
export const PLAN_ACCOUNT_TYPES = ['trial', 'starter', 'developer', 'professional', 'enterprise'];
const PLAN_KEY_RE = /^[a-z0-9_]{3,40}$/;

/** List price per minute of the built-in plan that grants this tier (best public rate as fallback). */
function builtInPlanList() {
  return Object.entries(PLAN_CONFIG).map(([key, p]) => ({
    key,
    name: p.name,
    priceInr: p.price,
    minutes: p.minutes,
    accountType: p.accountType,
    maxConcurrentCalls: p.maxConcurrentCalls,
    purchasable: p.purchasable !== false,
  }));
}

/**
 * GET /api/v2/admin/plans
 * Custom private plans (data) plus the built-in price list as the server applies it right now.
 */
adminRouter.get('/plans', requireStaff('plans:manage'), async (_req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const plans = await prisma.planCatalog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    res.status(200).json({ success: true, data: plans, builtIn: builtInPlanList() });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list plans', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to retrieve plans' });
  }
});

/**
 * POST /api/v2/admin/plans/custom
 * Creates a private plan (optionally for one customer). The discount is computed by the server
 * from price and minutes against the list rate of the same tier, and checked against the role cap.
 * A custom plan is sold only through a payment link (or given with "Assign plan").
 */
adminRouter.post('/plans/custom', requireStaff('plans:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const body = req.body || {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const priceInr = Number(body.priceInr);
  const minutes = Number(body.minutes);
  const accountType = typeof body.accountType === 'string' ? body.accountType : '';
  const validityDays = body.validityDays === undefined || body.validityDays === null || body.validityDays === '' ? null : Number(body.validityDays);
  const customerUserId = typeof body.customerUserId === 'string' && body.customerUserId.trim() ? body.customerUserId.trim() : null;
  const reason = reasonOf(body) || `Created custom plan ${name}`;
  const planKey = typeof body.key === 'string' && body.key.trim() ? body.key.trim().toLowerCase() : `custom_${Date.now().toString(36)}`;

  if (!name || name.length > 80
    || !Number.isInteger(priceInr) || priceInr < 1 || priceInr > 10_000_000
    || !Number.isInteger(minutes) || minutes < 1 || minutes > 1_000_000
    || !PLAN_ACCOUNT_TYPES.includes(accountType)
    || (validityDays !== null && (!Number.isInteger(validityDays) || validityDays < 1 || validityDays > 365))) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: `Name (up to 80 characters), whole-rupee price 1-1,00,00,000, whole minutes 1-10,00,000, features of one of: ${PLAN_ACCOUNT_TYPES.join(', ')}, and validity 1-365 days are required.`,
    });
    return;
  }
  if (!PLAN_KEY_RE.test(planKey) || (PLAN_CONFIG as Record<string, unknown>)[planKey]) {
    res.status(400).json({ error: 'INVALID_PLAN_KEY', message: 'The plan key must be 3-40 lowercase letters, digits or _ and must not be a built-in plan name.' });
    return;
  }
  if (customerUserId && !(await customerExists(customerUserId))) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
    return;
  }

  const discountPercent = computedDiscountPercent(priceInr, minutes, accountType);
  const discountErr = await validateDiscountCap(req.staff!.role, discountPercent);
  if (discountErr) {
    res.status(403).json({ error: 'OVER_DISCOUNT_CAP', message: discountErr });
    return;
  }

  try {
    const newPlan = await withAudit(
      {
        ...auditBase(req),
        action: 'plans:manage',
        targetType: 'PlanCatalog',
        targetId: planKey,
        customerId: customerUserId,
        reason,
      },
      async (tx) => {
        const p = await tx.planCatalog.create({
          data: {
            key: planKey,
            name,
            priceInr,
            minutes,
            accountType,
            isPublic: false,
            customerUserId,
            validityDays,
            active: true,
            createdBy: req.staff!.email,
          },
        });
        return { result: p, after: { planKey, name, priceInr, minutes, accountType, validityDays, customerUserId, discountPercent } };
      }
    );

    res.status(201).json({ success: true, data: { ...newPlan, discountPercent } });
  } catch (err: any) {
    if (err?.code === 'P2002') {
      res.status(409).json({ error: 'CONFLICT', message: 'A plan with this key already exists.' });
      return;
    }
    logger.error('[ADMIN_API] Failed to create custom plan', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to create custom plan' });
  }
});

/**
 * PATCH /api/v2/admin/plans/:id
 * Turns a custom plan on or off (price and minutes are fixed once created: make a new plan instead,
 * so a link or invoice never changes meaning afterwards).
 */
adminRouter.patch('/plans/:id', requireStaff('plans:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const active = req.body?.active;
  const reason = reasonOf(req.body);
  if (typeof active !== 'boolean' || !reason) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'active (true/false) and a reason are required.' });
    return;
  }
  try {
    const row = await prisma.planCatalog.findUnique({ where: { id } });
    if (!row) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Plan not found.' });
      return;
    }
    const updated = await withAudit(
      { ...auditBase(req), action: 'plans:toggle', targetType: 'PlanCatalog', targetId: row.key, customerId: row.customerUserId, reason },
      async (tx) => ({ result: await tx.planCatalog.update({ where: { id }, data: { active } }), before: { active: row.active }, after: { active } })
    );
    res.status(200).json({ success: true, data: updated });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to update plan', { id, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to update plan' });
  }
});

/**
 * POST /api/v2/admin/payments/create-link
 * Creates a real Razorpay payment link for one customer and one plan. Price and minutes come from
 * the server (plan price minus the discount, checked against the role cap). When the link is paid,
 * the Razorpay webhook (payment_link.paid) fulfils exactly this amount and these minutes.
 */
adminRouter.post('/payments/create-link', requireStaff('payment_links:create'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const body = req.body || {};
  const customerUserId = typeof body.customerUserId === 'string' ? body.customerUserId.trim() : '';
  const discountPercent = body.discountPercent === undefined || body.discountPercent === '' ? 0 : Number(body.discountPercent);
  const expiresInDays = body.expiresInDays === undefined || body.expiresInDays === '' ? 7 : Number(body.expiresInDays);
  const reason = reasonOf(body) || 'Payment link for a customer';

  if (!customerUserId || typeof body.planKey !== 'string' || !body.planKey.trim()) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'A customer and a plan are required (price and minutes always come from the plan).' });
    return;
  }
  if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100 || !Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 30) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Discount must be 0-100% and the link must expire in 1-30 days.' });
    return;
  }

  try {
    const { link, testMode } = await createPlanPaymentLink({
      ...auditBase(req),
      customerUserId,
      planKey: body.planKey,
      discountPercent,
      expiresInDays,
      reason,
    });
    res.status(201).json({ success: true, data: { ...link, testMode } });
  } catch (err: any) {
    if (err?.status && err?.code) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    logger.error('[ADMIN_API] Failed to create payment link', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to create payment link' });
  }
});

/**
 * GET /api/v2/admin/payment-links?customerId=
 */
adminRouter.get('/payment-links', requireStaff('payments:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const customerId = typeof req.query.customerId === 'string' ? req.query.customerId : undefined;
  try {
    const links = await prisma.paymentLink.findMany({
      where: customerId ? { userId: customerId } : {},
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.status(200).json({ success: true, data: links });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list payment links', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load payment links' });
  }
});

/**
 * POST /api/v2/admin/payment-links/:id/cancel
 * Cancels an unpaid link at Razorpay first; only then is it marked cancelled here.
 */
adminRouter.post('/payment-links/:id/cancel', requireStaff('payment_links:create'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const reason = reasonOf(req.body) || 'Payment link cancelled';
  try {
    const link = await prisma.paymentLink.findUnique({ where: { id } });
    if (!link) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Payment link not found.' });
      return;
    }
    if (link.status !== 'created') {
      res.status(409).json({ error: 'NOT_CANCELLABLE', message: `This link is already ${link.status}.` });
      return;
    }
    await billing().cancelPaymentLink(link.razorpayLinkId);
    const updated = await withAudit(
      { ...auditBase(req), action: 'payment_links:cancel', targetType: 'PaymentLink', targetId: link.razorpayLinkId, customerId: link.userId, reason },
      async (tx) => ({ result: await tx.paymentLink.update({ where: { id }, data: { status: 'cancelled' } }), before: { status: link.status }, after: { status: 'cancelled' } })
    );
    res.status(200).json({ success: true, data: updated });
  } catch (err: any) {
    if (err?.status && err?.code) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    logger.error('[ADMIN_API] Failed to cancel payment link', { id, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to cancel payment link' });
  }
});

/**
 * POST /api/v2/admin/payments/:id/refund
 * Full refund through Razorpay. Order of operations:
 *   1. claim the payment (completed -> refund_pending) so two clicks can never refund twice;
 *   2. ask Razorpay; on failure the payment goes back to completed and nothing else changes;
 *   3. on success, in one transaction: payment + invoice "refunded", the minutes that purchase added
 *      are taken back (never below zero), and optionally the plan ends now.
 */
adminRouter.post('/payments/:id/refund', requireStaff('refunds:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const transactionId = paramOf(req);
  const reason = reasonOf(req.body);
  const endPlan = req.body?.endPlan === true;

  if (!reason) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'A refund reason (at least 3 characters) is mandatory.' });
    return;
  }

  const txRecord = await prisma.paymentTransaction.findUnique({ where: { id: transactionId } }).catch(() => null);
  if (!txRecord) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Payment transaction not found.' });
    return;
  }
  const refundable = ['completed', 'paid'];
  if (!refundable.includes(txRecord.status) || !txRecord.paymentId || !(Number(txRecord.amount) > 0)) {
    res.status(409).json({ error: 'NOT_REFUNDABLE', message: `This payment cannot be refunded (status: ${txRecord.status}).` });
    return;
  }

  // 1. Claim.
  const claim = await prisma.paymentTransaction.updateMany({
    where: { id: transactionId, status: { in: refundable } },
    data: { status: 'refund_pending' },
  });
  if (claim.count !== 1) {
    res.status(409).json({ error: 'NOT_REFUNDABLE', message: 'This payment is already being refunded or was refunded.' });
    return;
  }

  // 2. Gateway.
  const amountPaise = Math.round(Number(txRecord.amount) * 100);
  const refundResult = await billing().refundOrder(txRecord.paymentId, amountPaise, `Admin refund: ${reason}`.slice(0, 250));
  if (!refundResult.success) {
    await prisma.paymentTransaction.update({ where: { id: transactionId }, data: { status: txRecord.status } }).catch(() => {});
    await withAudit(
      { ...auditBase(req), action: 'refunds:failed', targetType: 'PaymentTransaction', targetId: transactionId, customerId: txRecord.userId, reason },
      async () => ({ result: null, after: { gateway: 'refund_failed', amountPaise } })
    ).catch(() => {});
    res.status(502).json({ error: 'REFUND_FAILED', message: 'Razorpay did not accept the refund. Nothing was changed. Check the Razorpay dashboard, then try again.' });
    return;
  }

  // 3. Record.
  try {
    const updated = await withAudit(
      {
        ...auditBase(req),
        action: 'refunds:manage',
        targetType: 'PaymentTransaction',
        targetId: transactionId,
        customerId: txRecord.userId,
        reason,
        isCustomerVisible: true,
        customerActionDescription: `Payment of INR ${Number(txRecord.amount).toLocaleString('en-IN')} refunded by Claritiy Support`,
      },
      async (tx) => {
        const updatedTx = await tx.paymentTransaction.update({ where: { id: transactionId }, data: { status: 'refunded', refundedAmount: Number(txRecord.amount) } });
        await tx.invoice.updateMany({ where: { paymentTransactionId: transactionId }, data: { status: 'refunded' } });

        // Minutes this purchase added (ledger rows that reference it).
        const credits = await tx.minutesLedger.aggregate({
          where: { userId: txRecord.userId, refType: 'payment_transaction', refId: transactionId, deltaSeconds: { gt: 0 } },
          _sum: { deltaSeconds: true },
        });
        const creditedSeconds = credits._sum.deltaSeconds || 0;
        const user = await tx.user.findUnique({ where: { id: txRecord.userId }, select: { minutesRemainingSeconds: true } });
        const takeBack = Math.min(creditedSeconds, Math.max(0, Math.floor(user?.minutesRemainingSeconds || 0)));
        if (takeBack > 0) {
          await MinutesService.debit(
            {
              userId: txRecord.userId,
              deltaSeconds: takeBack,
              reason: 'refund',
              refType: 'payment_transaction',
              refId: transactionId,
              note: `Refund of ${txRecord.planName}: purchased minutes removed`,
              actorType: 'staff',
              actorId: req.staff!.id,
              idempotencyKey: `refund_${transactionId}`,
            },
            tx
          );
        }
        if (endPlan) {
          await tx.user.update({ where: { id: txRecord.userId }, data: { planExpiresAt: new Date() } });
        }
        return {
          result: { ...updatedTx, refundId: refundResult.refundId, minutesRemoved: Math.round(takeBack / 60), planEnded: endPlan },
          before: { status: txRecord.status },
          after: { status: 'refunded', refundId: refundResult.refundId, minutesRemoved: Math.round(takeBack / 60), planEnded: endPlan },
        };
      }
    );

    // The refund is done and recorded: close any "needs your decision" case for this payment and
    // tell the customer (bell + email). Best effort, never undoes the refund.
    const casesClosed = await closeIssuesForPayment(txRecord.paymentId).catch(() => 0);
    await notifyCustomerOfRefund({ userId: txRecord.userId, amountInr: Number(txRecord.amount), refundId: refundResult.refundId, planName: txRecord.planName });

    res.status(200).json({ success: true, data: { ...updated, casesClosed, customerNotified: true } });
  } catch (err: any) {
    // Money has gone back to the customer but the records could not be updated: leave the payment in
    // refund_pending (visible in the console) and alert loudly so a person finishes it.
    logger.error('[CRITICAL_ADMIN_ALERT] Refund issued at Razorpay but not recorded', { transactionId, refundId: refundResult.refundId, error: err.message });
    res.status(500).json({ error: 'REFUND_NOT_RECORDED', message: `Razorpay refunded the payment (refund ${refundResult.refundId}), but the records could not be updated. The payment stays "refund_pending"; ask engineering to finish it.` });
  }
});

/**
 * GET /api/v2/admin/exports/:type
 * CSV download of customers, calls or payments (latest 5,000 rows). Every export is recorded in the
 * admin audit log as a sensitive read.
 */
adminRouter.get('/exports/:type', requireStaff('exports:csv'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const exportType = paramOf(req, 'type');
  const LIMIT = 5000;

  try {
    let csvData = '';
    const now = new Date().toISOString().slice(0, 10);

    if (exportType === 'customers') {
      const users = await prisma.user.findMany({
        take: LIMIT,
        orderBy: { createdAt: 'desc' },
        select: { id: true, email: true, fullName: true, accountType: true, accountStatus: true, minutesRemainingSeconds: true, planExpiresAt: true, createdAt: true },
      });
      csvData = 'ID,Email,FullName,Plan,AccountStatus,MinutesRemaining,PlanEnds,CreatedAt\n' +
        users.map((u) => csvLine([u.id, u.email, u.fullName || '', u.accountType, u.accountStatus, Math.floor((u.minutesRemainingSeconds || 0) / 60), u.planExpiresAt ? u.planExpiresAt.toISOString() : '', u.createdAt.toISOString()])).join('\n');
    } else if (exportType === 'calls') {
      const calls = await prisma.call.findMany({
        take: LIMIT,
        orderBy: { createdAt: 'desc' },
        select: { id: true, recipientPhoneNumber: true, status: true, callDirection: true, durationSeconds: true, createdAt: true, userId: true },
      });
      csvData = 'ID,Number,Direction,Status,DurationSeconds,UserId,CreatedAt\n' +
        calls.map((c) => csvLine([c.id, c.recipientPhoneNumber, c.callDirection || '', c.status, c.durationSeconds || 0, c.userId, c.createdAt.toISOString()])).join('\n');
    } else if (exportType === 'payments') {
      // Same filter as the Payments page (?from=&to=&q=&status=&plan=&source=). The first eight
      // columns are unchanged; the record-keeping columns are appended after them.
      const parsed = parsePaymentFilter(req.query as Record<string, unknown>);
      if (!parsed.ok) {
        sendValidation(res, parsed.errors);
        return;
      }
      const payments = await prisma.paymentTransaction.findMany({
        where: await paymentWhere(parsed.filter),
        take: LIMIT,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, paymentId: true, orderId: true, planName: true, amount: true, refundedAmount: true, status: true, source: true, userId: true, createdAt: true,
          invoice: { select: { invoiceNumber: true, subtotalInr: true, gstAmountInr: true, buyerGstin: true } },
        },
      });
      const owners = await prisma.user.findMany({ where: { id: { in: Array.from(new Set(payments.map((p) => p.userId))) } }, select: { id: true, email: true, fullName: true } });
      const ownerOf = new Map(owners.map((u) => [u.id, u]));
      const istDate = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
      csvData = 'ID,PaymentId,PlanName,AmountINR,Status,Source,UserId,CreatedAt,DateIST,OrderId,CustomerEmail,CustomerName,RefundedINR,NetINR,InvoiceNo,TaxableINR,GSTINR,BuyerGSTIN\n' +
        payments.map((p) => {
          const u = ownerOf.get(p.userId);
          const amount = p.amount || 0;
          return csvLine([p.id, p.paymentId, p.planName, amount, p.status, p.source || '', p.userId, p.createdAt.toISOString(),
            istDate(p.createdAt), p.orderId, u?.email || '', u?.fullName || '', p.refundedAmount || 0, Math.round((amount - (p.refundedAmount || 0)) * 100) / 100,
            p.invoice?.invoiceNumber || '', p.invoice?.subtotalInr ?? '', p.invoice?.gstAmountInr ?? '', p.invoice?.buyerGstin || '']);
        }).join('\n');
    } else {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid export type. Must be customers, calls, or payments.' });
      return;
    }

    await logAdminRead({ ...auditBase(req), action: 'exports:csv', targetType: 'Export', targetId: exportType, reason: `CSV export of ${exportType}` });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="claritiy_${exportType}_${now}.csv"`);
    // BOM so Excel opens Hindi and other non-Latin names correctly.
    res.status(200).send(`\uFEFF${csvData}`);
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to generate export', { exportType, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to generate CSV export' });
  }
});

/**
 * GET /api/v2/admin/provisioning-alerts
 * Lists failed phone number orders, KYC-verified users with no number, and system alerts.
 */
adminRouter.get('/provisioning-alerts', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const failedOrders = await prisma.phoneNumberOrder.findMany({
      where: {
        orderStatus: { in: ['failed', 'assignment_failed'] },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    const userIds = [...new Set(failedOrders.map(o => o.userId))];
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, email: true, fullName: true },
    });
    const userMap = new Map(users.map(u => [u.id, u]));

    const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
    const verifiedUsersWithoutNumber = await prisma.user.findMany({
      where: {
        kycDocuments: {
          some: {
            status: 'verified',
            updatedAt: { lte: fifteenMinutesAgo },
          },
        },
        phoneNumbers: {
          none: {},
        },
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        createdAt: true,
        kycDocuments: {
          where: { status: 'verified' },
          select: { updatedAt: true },
          take: 1,
        },
      },
      take: 50,
    });

    const systemAlerts = await prisma.systemAlert.findMany({
      where: {
        type: 'FAILED_PROVISIONING',
        userId: null,
        isResolved: false,
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    res.status(200).json({
      success: true,
      data: {
        failedOrders: failedOrders.map(o => ({
          ...o,
          user: userMap.get(o.userId) || null,
        })),
        verifiedUsersWithoutNumber: verifiedUsersWithoutNumber.map(u => ({
          userId: u.id,
          email: u.email,
          fullName: u.fullName,
          verifiedAt: u.kycDocuments[0]?.updatedAt || u.createdAt,
        })),
        systemAlerts,
        // Off (the default): customers cannot buy a Claritiy number, so "verified, no number" is expected.
        managedNumbers: PlatformConfigService.getSwitches().managedNumbers,
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to fetch provisioning alerts', { error: err.message });
    res.status(500).json({ success: false, error: 'Failed to fetch provisioning alerts' });
  }
});

/**
 * POST /api/v2/admin/orders/:orderId/resolve
 * Closes a failed number order after a person has dealt with it (refunded, assigned by hand in the
 * carrier console, or other). Replaces the old "retry", which reset the order to 'validating':
 * nothing ever picks that state up, and the customer was then stuck on "purchase already in
 * progress" for that payment (and for an already-bought number a re-run would buy it twice).
 */
const ORDER_RESOLUTIONS = ['refunded', 'assigned_manually', 'other'];

adminRouter.post('/orders/:orderId/resolve', requireStaff('numbers:activate'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const orderId = paramOf(req, 'orderId');
  const resolution = req.body?.resolution;
  const reason = reasonOf(req.body);
  if (!ORDER_RESOLUTIONS.includes(resolution) || !reason) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: `A resolution (${ORDER_RESOLUTIONS.join(', ')}) and a reason are required.` });
    return;
  }
  try {
    const order = await prisma.phoneNumberOrder.findUnique({ where: { id: orderId } });
    if (!order) {
      res.status(404).json({ success: false, error: 'NOT_FOUND', message: 'Order not found' });
      return;
    }
    if (!['failed', 'assignment_failed'].includes(order.orderStatus)) {
      res.status(409).json({ success: false, error: 'NOT_FAILED', message: `Only failed orders can be resolved (this one is ${order.orderStatus}).` });
      return;
    }
    const note = `Resolved by support (${resolution}): ${reason}`;
    await withAudit(
      { ...auditBase(req), action: 'orders:resolve', targetType: 'PhoneNumberOrder', targetId: orderId, customerId: order.userId, reason },
      async (tx) => {
        await tx.phoneNumberOrder.update({
          where: { id: orderId },
          data: { orderStatus: 'resolved', failureReason: `${order.failureReason ? `${order.failureReason} | ` : ''}${note}`.slice(0, 2000) },
        });
        return { result: null, before: { orderStatus: order.orderStatus }, after: { orderStatus: 'resolved', resolution } };
      }
    );
    res.status(200).json({ success: true, message: 'Order marked as resolved.' });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to resolve order', { orderId, error: err.message });
    res.status(500).json({ success: false, error: 'INTERNAL_ERROR', message: 'Failed to resolve the order.' });
  }
});


// ═════════════════════════════════════════════════════════════════════════════
// CONTROL PANEL (owner request 2026-11-23): settings that used to need a code change
// ═════════════════════════════════════════════════════════════════════════════

function sendValidation(res: Response, errors: string[]): void {
  res.status(400).json({ error: 'VALIDATION_ERROR', message: errors.join(' '), errors });
}

/**
 * GET /api/v2/admin/platform
 * Plans (default vs live), switches, role caps. Owner only (settings:manage).
 */
adminRouter.get('/platform', requireStaff('settings:manage'), async (_req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    res.status(200).json({ success: true, data: await PlatformConfigService.getAdminView() });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to load platform settings', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load platform settings' });
  }
});

/**
 * PUT /api/v2/admin/platform/plans/:key
 * Changes a built-in plan (price, minutes, limits, can be bought). Takes effect for new checkouts
 * at once; payments already started keep the terms they were created with.
 */
adminRouter.put('/platform/plans/:key', requireStaff('settings:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const reason = reasonOf(req.body);
  if (!reason) {
    sendValidation(res, ['A reason (at least 3 characters) is required.']);
    return;
  }
  try {
    const result = await PlatformConfigService.updatePlan(paramOf(req, 'key'), req.body?.plan ?? {}, { ...auditBase(req), reason });
    if (!result.ok) {
      sendValidation(res, result.errors);
      return;
    }
    res.status(200).json({ success: true, data: await PlatformConfigService.getAdminView() });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to update plan settings', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to save the plan' });
  }
});

/**
 * POST /api/v2/admin/platform/plans/:key/reset
 * Back to the values written in the code (config/plans.ts).
 */
adminRouter.post('/platform/plans/:key/reset', requireStaff('settings:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const reason = reasonOf(req.body);
  if (!reason) {
    sendValidation(res, ['A reason (at least 3 characters) is required.']);
    return;
  }
  try {
    const result = await PlatformConfigService.resetPlan(paramOf(req, 'key'), { ...auditBase(req), reason });
    if (!result.ok) {
      sendValidation(res, result.errors);
      return;
    }
    res.status(200).json({ success: true, data: await PlatformConfigService.getAdminView() });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to reset plan settings', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to reset the plan' });
  }
});

/**
 * PUT /api/v2/admin/platform/switches
 * Maintenance banner, pause sign-ups, pause outgoing calling (partial updates allowed).
 */
adminRouter.put('/platform/switches', requireStaff('settings:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const reason = reasonOf(req.body);
  if (!reason) {
    sendValidation(res, ['A reason (at least 3 characters) is required.']);
    return;
  }
  try {
    const result = await PlatformConfigService.updateSwitches(req.body?.switches ?? {}, { ...auditBase(req), reason });
    if (!result.ok) {
      sendValidation(res, result.errors);
      return;
    }
    res.status(200).json({ success: true, data: await PlatformConfigService.getAdminView() });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to update platform switches', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to save the switches' });
  }
});

/**
 * PUT /api/v2/admin/platform/caps/:role
 * Per-role limits for granting minutes and discounts (admin, sales, support, finance).
 */
adminRouter.put('/platform/caps/:role', requireStaff('settings:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const reason = reasonOf(req.body);
  if (!reason) {
    sendValidation(res, ['A reason (at least 3 characters) is required.']);
    return;
  }
  try {
    const result = await PlatformConfigService.updateRoleCaps(paramOf(req, 'role'), req.body?.caps ?? {}, { ...auditBase(req), reason });
    if (!result.ok) {
      sendValidation(res, result.errors);
      return;
    }
    res.status(200).json({ success: true, data: await PlatformConfigService.getAdminView() });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to update role caps', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to save the caps' });
  }
});

/**
 * GET /api/v2/admin/carrier-balance[?refresh=1]
 * The carrier main account's wallet balance (read by the server with its own credentials, cached a
 * minute; refresh=1 re-asks, at most once per 15 s), the low-balance alert level and any open alert.
 * Owner only (settings:manage).
 */
adminRouter.get('/carrier-balance', requireStaff('settings:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const fresh = req.query.refresh === '1';
    res.status(200).json({ success: true, data: await carrierBalanceView({ fresh }) });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to load the carrier balance', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load the carrier balance' });
  }
});

/**
 * PUT /api/v2/admin/carrier-balance/alert-level  { lowBalanceInr, reason }
 * Below this many rupees the owner gets one alert (console + email). Audited.
 */
adminRouter.put('/carrier-balance/alert-level', requireStaff('settings:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const reason = reasonOf(req.body);
  if (!reason) {
    sendValidation(res, ['A reason (at least 3 characters) is required.']);
    return;
  }
  try {
    const result = await saveLowBalanceThreshold(req.body?.lowBalanceInr, { ...auditBase(req), reason });
    if (!result.ok) {
      sendValidation(res, result.errors);
      return;
    }
    res.status(200).json({ success: true, data: await carrierBalanceView() });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to save the carrier balance alert level', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to save the alert level' });
  }
});

/** Same request key = same action: answers a retry without doing it twice. */
async function alreadyDone(action: string, requestId: string): Promise<boolean> {
  return Boolean(await prisma.adminAuditLog.findFirst({ where: { action, requestId }, select: { id: true } }));
}

/**
 * POST /api/v2/admin/customers/:id/plan/assign
 * Gives a customer a plan without a payment (e.g. a goodwill upgrade): sets the plan tier and a
 * fresh validity window, and (optionally) adds the plan's minutes through the minutes ledger
 * (counted against the role's grant cap). The tier is set exactly (it can also lower a tier).
 */
adminRouter.post('/customers/:id/plan/assign', requireStaff('plans:assign'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const reason = reasonOf(req.body);
  const key = idempotencyKeyOf(req);
  const creditMinutes = req.body?.creditMinutes !== false;
  const rawDays = req.body?.validityDays;
  const validityDays = rawDays === undefined || rawDays === null || rawDays === '' ? null : Number(rawDays);

  if (!reason || typeof req.body?.planKey !== 'string' || (validityDays !== null && (!Number.isInteger(validityDays) || validityDays < 1 || validityDays > 365))) {
    sendValidation(res, ['A plan, a reason, and (optional) validity of 1-365 days are required.']);
    return;
  }
  if (!key) {
    res.status(400).json({ error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Missing request key. Reload the page and try again.' });
    return;
  }
  const requestId = `plan_assign:${key}`;

  try {
    const customer = await prisma.user.findUnique({ where: { id }, select: { id: true, accountType: true, planExpiresAt: true } });
    if (!customer) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
      return;
    }
    if (customer.accountType === 'admin') {
      res.status(409).json({ error: 'PLATFORM_ADMIN_ACCOUNT', message: 'This is a platform admin account (unlimited). It does not take customer plans.' });
      return;
    }
    if (await alreadyDone('plans:assign', requestId)) {
      res.status(200).json({ success: true, data: { idempotent: true } });
      return;
    }
    await PlatformConfigService.ensureLoaded();
    const plan = await resolveSellablePlan(req.body.planKey, id);
    if (!plan) {
      res.status(400).json({ error: 'PLAN_UNKNOWN', message: 'Unknown or inactive plan, or a custom plan made for another customer.' });
      return;
    }
    if (creditMinutes) {
      const capError = await validateGrantCap(req.staff!.role, req.staff!.id, plan.minutes);
      if (capError) {
        res.status(403).json({ error: 'OVER_ROLE_CAP', message: capError });
        return;
      }
    }
    const days = validityDays ?? plan.validityDays ?? PLAN_VALIDITY_DAYS;
    const expiresAt = new Date(Date.now() + days * 86400000);

    const result = await withAudit<Record<string, unknown>>(
      {
        ...auditBase(req),
        requestId,
        action: 'plans:assign',
        targetType: 'User',
        targetId: id,
        customerId: id,
        reason,
        isCustomerVisible: true,
        customerActionDescription: `${plan.name} plan activated by Claritiy Support${creditMinutes ? ` with ${plan.minutes} minutes` : ''}`,
      },
      async (tx) => {
        // Lock the customer row and re-check, so two identical requests cannot both apply.
        await tx.$executeRaw`SELECT 1 FROM users WHERE id = ${id} FOR UPDATE`;
        const dup = await tx.adminAuditLog.findFirst({ where: { action: 'plans:assign', requestId }, select: { id: true } });
        if (dup) return { result: { idempotent: true } };
        let balanceSeconds: number | undefined;
        if (creditMinutes) {
          const credit = await MinutesService.credit({
            userId: id,
            deltaSeconds: plan.minutes * 60,
            reason: 'admin_grant',
            refType: 'plan_assignment',
            refId: plan.key,
            note: `${plan.name} plan assigned by support: ${reason}`.slice(0, 500),
            actorType: 'staff',
            actorId: req.staff!.id,
            idempotencyKey: requestId,
          }, tx);
          balanceSeconds = credit.balanceSeconds;
        }
        const heldNumbers = await tx.phoneNumber.count({ where: { userId: id } });
        await tx.user.update({
          where: { id },
          data: {
            accountType: plan.accountType,
            planExpiresAt: expiresAt,
            ...(heldNumbers === 0 ? { numberLocked: false } : {}),
          },
        });
        return {
          result: { planKey: plan.key, accountType: plan.accountType, planExpiresAt: expiresAt.toISOString(), minutesAdded: creditMinutes ? plan.minutes : 0, balanceSeconds },
          before: { accountType: customer.accountType, planExpiresAt: customer.planExpiresAt ? customer.planExpiresAt.toISOString() : null },
          after: { planKey: plan.key, accountType: plan.accountType, planExpiresAt: expiresAt.toISOString(), minutesAdded: creditMinutes ? plan.minutes : 0 },
        };
      }
    );
    res.status(200).json({ success: true, data: result });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to assign plan', { customerId: id, error: err.message });
    sendServiceError(res, err, 'Failed to assign the plan.');
  }
});

/**
 * POST /api/v2/admin/customers/:id/plan/extend
 * Moves the plan end date later by N days (from today if the plan has already ended).
 */
adminRouter.post('/customers/:id/plan/extend', requireStaff('plans:assign'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const reason = reasonOf(req.body);
  const key = idempotencyKeyOf(req);
  const days = Number(req.body?.days);
  if (!reason || !Number.isInteger(days) || days < 1 || days > 365) {
    sendValidation(res, ['Days (1-365) and a reason are required.']);
    return;
  }
  if (!key) {
    res.status(400).json({ error: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Missing request key. Reload the page and try again.' });
    return;
  }
  const requestId = `plan_extend:${key}`;
  try {
    const customer = await prisma.user.findUnique({ where: { id }, select: { id: true, planExpiresAt: true } });
    if (!customer) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Customer not found.' });
      return;
    }
    if (await alreadyDone('plans:extend', requestId)) {
      res.status(200).json({ success: true, data: { idempotent: true } });
      return;
    }
    const result = await withAudit<Record<string, unknown>>(
      {
        ...auditBase(req),
        requestId,
        action: 'plans:extend',
        targetType: 'User',
        targetId: id,
        customerId: id,
        reason,
        isCustomerVisible: true,
        customerActionDescription: `Plan validity extended by ${days} day(s) by Claritiy Support`,
      },
      async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM users WHERE id = ${id} FOR UPDATE`;
        if (await tx.adminAuditLog.findFirst({ where: { action: 'plans:extend', requestId }, select: { id: true } })) return { result: { idempotent: true } };
        const fresh = await tx.user.findUnique({ where: { id }, select: { planExpiresAt: true } });
        const base = Math.max(Date.now(), fresh?.planExpiresAt ? fresh.planExpiresAt.getTime() : 0);
        const next = new Date(base + days * 86400000);
        await tx.user.update({ where: { id }, data: { planExpiresAt: next } });
        return {
          result: { planExpiresAt: next.toISOString() },
          before: { planExpiresAt: fresh?.planExpiresAt ? fresh.planExpiresAt.toISOString() : null },
          after: { planExpiresAt: next.toISOString(), days },
        };
      }
    );
    res.status(200).json({ success: true, data: result });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to extend plan', { customerId: id, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to extend the plan.' });
  }
});

/**
 * GET /api/v2/admin/announcements — the latest 30 announcements shown in every customer's bell.
 */
adminRouter.get('/announcements', requireStaff('settings:manage'), async (_req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const rows = await prisma.systemAlert.findMany({
      where: { userId: null, type: ANNOUNCEMENT_TYPE },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: { id: true, message: true, metadata: true, createdAt: true, _count: { select: { receipts: true } } },
    });
    res.status(200).json({
      success: true,
      data: rows.map((r) => {
        let important = false;
        try { important = JSON.parse(r.metadata || '{}').isImportant === true; } catch { /* old rows */ }
        return { id: r.id, message: r.message, isImportant: important, createdAt: r.createdAt, readOrDismissedBy: r._count.receipts };
      }),
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list announcements', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load announcements' });
  }
});

/**
 * POST /api/v2/admin/announcements — posts a message to every customer's notification bell.
 */
adminRouter.post('/announcements', requireStaff('settings:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  const reason = reasonOf(req.body) || 'Announcement to all customers';
  if (!message || message.length > 2000) {
    sendValidation(res, ['The announcement must be 1-2,000 characters.']);
    return;
  }
  try {
    const created = await NotificationService.createInAppNotification({
      type: ANNOUNCEMENT_TYPE,
      title: 'Announcement',
      message,
      isImportant: req.body?.isImportant === true,
    });
    const createdId = (created as { id?: string } | null)?.id || 'announcement';
    await withAudit(
      { ...auditBase(req), action: 'announcements:create', targetType: 'SystemAlert', targetId: String(createdId), reason },
      async () => ({ result: null, after: { message, isImportant: req.body?.isImportant === true } })
    );
    res.status(201).json({ success: true, data: created });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to post announcement', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to post the announcement' });
  }
});

/**
 * POST /api/v2/admin/announcements/:id/delete — removes it from every customer's bell.
 */
adminRouter.post('/announcements/:id/delete', requireStaff('settings:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const reason = reasonOf(req.body) || 'Announcement removed';
  try {
    const row = await prisma.systemAlert.findFirst({ where: { id, userId: null, type: ANNOUNCEMENT_TYPE } });
    if (!row) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Announcement not found.' });
      return;
    }
    await withAudit(
      { ...auditBase(req), action: 'announcements:delete', targetType: 'SystemAlert', targetId: id, reason },
      async (tx) => {
        await tx.systemAlert.delete({ where: { id } });
        return { result: null, before: { message: row.message } };
      }
    );
    res.status(200).json({ success: true });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to delete announcement', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to delete the announcement' });
  }
});

/**
 * POST /api/v2/admin/alerts/:id/resolve — marks an internal operations alert (e.g. failed
 * provisioning) as handled, so the Numbers page only lists open ones.
 */
adminRouter.post('/alerts/:id/resolve', requireStaff('numbers:activate'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const reason = reasonOf(req.body);
  if (!reason) {
    sendValidation(res, ['A reason (at least 3 characters) is required.']);
    return;
  }
  try {
    // Only internal alerts (no owner, not an announcement): customer notifications are not touched here.
    const row = await prisma.systemAlert.findFirst({ where: { id, userId: null, NOT: { type: ANNOUNCEMENT_TYPE } } });
    if (!row) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Alert not found.' });
      return;
    }
    await withAudit(
      { ...auditBase(req), action: 'alerts:resolve', targetType: 'SystemAlert', targetId: id, reason },
      async (tx) => {
        await tx.systemAlert.update({ where: { id }, data: { isResolved: true } });
        return { result: null, before: { isResolved: row.isResolved }, after: { isResolved: true } };
      }
    );
    res.status(200).json({ success: true });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to resolve alert', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to resolve the alert' });
  }
});

/**
 * POST /api/v2/admin/calls/:id/recording-link
 * Owner only (call_content:view). Returns the same short-lived signed stream link customers get
 * (RecordingService.createPlaybackLink); the carrier address is never sent to the browser.
 * Every request is written to the admin audit log as a sensitive read.
 */
adminRouter.post('/calls/:id/recording-link', requireStaff('call_content:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const callId = paramOf(req);
  try {
    const callRow = await prisma.call.findUnique({ where: { id: callId }, select: { id: true, userId: true } });
    if (!callRow) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Call not found.' });
      return;
    }
    const { createPlaybackLink } = await import('../services/RecordingService');
    const link = await createPlaybackLink(callRow.userId, callId);
    if (!link) {
      res.status(404).json({ error: 'NO_RECORDING', message: 'This call has no recording.' });
      return;
    }
    await logAdminRead({ ...auditBase(req), action: 'call_content:recording_play', targetType: 'Call', targetId: callId, customerId: callRow.userId, reason: reasonOf(req.body) || 'Recording played in the admin console' });
    res.status(200).json({ success: true, data: link });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to create recording link', { callId, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Could not open the recording.' });
  }
});

// ─── Payments waiting for the owner's decision (no automatic refunds, owner rule 2026-11-23) ───

/**
 * GET /api/v2/admin/payment-issues
 * Open cases: a customer paid but did not get what they paid for. Each row has the payment (for the
 * one-click Refund button) and the customer.
 */
adminRouter.get('/payment-issues', requireStaff('payments:view'), async (_req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const rows = await prisma.systemAlert.findMany({
      where: { userId: null, type: PAYMENT_REVIEW_TYPE, isResolved: false },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    const metas = rows.map((r) => ({ row: r, meta: parseIssueMeta(r.metadata) }));
    const customerIds = Array.from(new Set(metas.map((m) => m.meta?.customerId).filter(Boolean) as string[]));
    const paymentIds = metas.map((m) => m.meta?.paymentId).filter(Boolean) as string[];
    const [customers, txs] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: customerIds } }, select: { id: true, email: true, fullName: true, contactNumber: true } }),
      prisma.paymentTransaction.findMany({ where: { paymentId: { in: paymentIds } }, select: { id: true, paymentId: true, status: true, amount: true, planName: true } }),
    ]);
    const customerMap = new Map(customers.map((c) => [c.id, c]));
    const txMap = new Map(txs.map((t) => [t.paymentId, t]));
    res.status(200).json({
      success: true,
      data: metas.map(({ row, meta }) => ({
        id: row.id,
        createdAt: row.createdAt,
        reason: meta?.reason || row.message,
        source: meta?.source || null,
        amountInr: meta?.amountInr ?? null,
        paymentId: meta?.paymentId || null,
        orderId: meta?.orderId || null,
        customer: meta?.customerId ? customerMap.get(meta.customerId) || { id: meta.customerId } : null,
        payment: meta?.paymentId ? txMap.get(meta.paymentId) || null : null,
      })),
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list payment issues', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load payments waiting for a decision' });
  }
});

/**
 * POST /api/v2/admin/payment-issues/:id/close
 * Closes a case WITHOUT a refund (e.g. the number was set up by hand). To refund, use the Refund
 * button (POST /payments/:id/refund), which closes the case itself.
 */
const ISSUE_OUTCOMES = ['number_set_up', 'no_refund', 'other'];

adminRouter.post('/payment-issues/:id/close', requireStaff('refunds:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const outcome = req.body?.outcome;
  const reason = reasonOf(req.body);
  if (!ISSUE_OUTCOMES.includes(outcome) || !reason) {
    sendValidation(res, [`An outcome (${ISSUE_OUTCOMES.join(', ')}) and a reason are required.`]);
    return;
  }
  try {
    const row = await prisma.systemAlert.findFirst({ where: { id, userId: null, type: PAYMENT_REVIEW_TYPE } });
    if (!row) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Case not found.' });
      return;
    }
    if (row.isResolved) {
      res.status(409).json({ error: 'ALREADY_CLOSED', message: 'This case is already closed.' });
      return;
    }
    const meta = parseIssueMeta(row.metadata);
    await withAudit(
      { ...auditBase(req), action: 'payments:issue_closed', targetType: 'SystemAlert', targetId: id, customerId: meta?.customerId || null, reason },
      async (tx) => {
        await tx.systemAlert.update({ where: { id }, data: { isResolved: true } });
        return { result: null, before: { isResolved: false }, after: { isResolved: true, outcome, refunded: false, paymentId: meta?.paymentId || null } };
      }
    );
    res.status(200).json({ success: true });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to close payment issue', { id, error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to close the case.' });
  }
});

// ─── KYC overview (owner request 2026-11-25) ───
// Read-only view of every customer's KYC, plus "re-check with the carrier now". There is NO manual
// approve: approval only ever comes from the carrier's own verification (CLAUDE.md B9).

const KYC_SELECT = { authId: true, kycMode: true, kycStatus: true, kycCallsBlocked: true, kycVerifiedAt: true, kycCheckedAt: true, kycVerifications: true, businessType: true } as const;

const KYC_FILTERS: Record<string, any> = {
  all: { OR: [{ vobizSubAccount: { isNot: null } }, { plivoCompliance: { isNot: null } }, { kycDocuments: { some: {} } }] },
  pending: { vobizSubAccount: { is: { kycStatus: 'pending' } } },
  verified: { vobizSubAccount: { is: { kycStatus: 'verified' } } },
  failed: { vobizSubAccount: { is: { kycStatus: 'failed' } } },
  blocked: { vobizSubAccount: { is: { kycCallsBlocked: true } } },
  // Paying customers who have not started KYC with either carrier yet. A customer on their own carrier
  // account (bring your own carrier) did KYC with that carrier, so they are not listed here.
  not_started: { vobizSubAccount: { is: null }, plivoCompliance: { is: null }, accountType: { notIn: ['free', 'admin'] }, carrierConnections: { none: { status: 'active' } } },
};

/**
 * GET /api/v2/admin/kyc?status=&q=&page=&limit=
 */
adminRouter.get('/kyc', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : 'all';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const pageNum = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  const take = Math.min(100, Math.max(1, parseInt(String(req.query.limit || '25'), 10) || 25));
  if (!KYC_FILTERS[status] || q.length > 200) {
    sendValidation(res, [`status must be one of: ${Object.keys(KYC_FILTERS).join(', ')}; search up to 200 characters.`]);
    return;
  }
  // With "Claritiy-managed numbers" off, only customers who still have such a number are listed and
  // counted: everyone else did KYC with their own carrier, so nothing here can change their calls.
  const managedSwitchOn = PlatformConfigService.getSwitches().managedNumbers;
  const matters = kycMattersWhere(managedSwitchOn);
  const where: any = { AND: [KYC_FILTERS[status], matters] };
  // The "calls blocked" list matches its count: only customers with a Claritiy-managed number in service.
  if (status === 'blocked') where.AND.push(kycMattersWhere(false));
  if (q) {
    where.AND.push({ OR: [{ email: { contains: q, mode: 'insensitive' } }, { fullName: { contains: q, mode: 'insensitive' } }, { id: { equals: q } }] });
  }
  try {
    const [total, users, byStatus, blocked, notStarted] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        skip: (pageNum - 1) * take,
        take,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        select: {
          id: true,
          email: true,
          fullName: true,
          accountType: true,
          planExpiresAt: true,
          vobizSubAccount: { select: KYC_SELECT },
          plivoCompliance: { select: { status: true, businessName: true, rejectionReason: true, updatedAt: true } },
          kycDocuments: { select: { documentType: true, status: true, failureReason: true, updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 10 },
          phoneNumbers: { select: { status: true, kycStatus: true, source: true } },
          carrierConnections: { select: { provider: true, status: true }, orderBy: { createdAt: 'desc' }, take: 1 },
        },
      }),
      prisma.vobizSubAccount.groupBy({ by: ['kycStatus'], where: { user: matters as any }, _count: { _all: true } }),
      // "Calls blocked" only where a Claritiy-managed number can actually be blocked by it.
      prisma.user.count({ where: { AND: [KYC_FILTERS.blocked, kycMattersWhere(false)] } as any }),
      prisma.user.count({ where: { AND: [KYC_FILTERS.not_started, matters] } as any }),
    ]);
    res.status(200).json({
      success: true,
      data: users.map((u) => {
        const kycNeeded = kycMattersFor(u, managedSwitchOn);
        const carrierKyc = u.vobizSubAccount || isPlatformAccount(u) ? kycSummary(u.vobizSubAccount, isPlatformAccount(u)) : null;
        return {
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        accountType: u.accountType,
        planExpiresAt: u.planExpiresAt,
        kycNeeded,
        // The same reader the customer's KYC page uses (utils/kycStatus.kycSummary). "Calls blocked"
        // only where it can block anything (a Claritiy-managed number in service).
        carrierKyc: carrierKyc ? { ...carrierKyc, callsBlocked: carrierKyc.callsBlocked && kycMattersFor(u, false) } : null,
        businessKyc: u.plivoCompliance,
        documents: u.kycDocuments,
        // Deleted numbers waiting for the carrier (release_pending) no longer count.
        numbersWaitingOnKyc: u.phoneNumbers.filter((n) => n.kycStatus !== 'verified' && n.status !== 'release_pending').length,
        numbersTotal: u.phoneNumbers.filter((n) => n.status !== 'release_pending').length,
        // On their own carrier account the customer did KYC with that carrier, not with Claritiy.
        ownCarrier: u.carrierConnections[0] ? { provider: u.carrierConnections[0].provider, status: u.carrierConnections[0].status } : null,
        };
      }),
      summary: {
        byStatus: Object.fromEntries(byStatus.map((g) => [g.kycStatus, g._count._all])),
        callsBlocked: blocked,
        notStarted,
        // Off (the default): customers connect their own carrier account; Claritiy KYC is only for the old managed flow.
        managedNumbers: PlatformConfigService.getSwitches().managedNumbers,
      },
      pagination: { page: pageNum, limit: take, total, totalPages: Math.max(1, Math.ceil(total / take)) },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to list KYC', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load KYC' });
  }
});

/**
 * POST /api/v2/admin/customers/:id/kyc/recheck
 * Asks the carrier for this customer's KYC result right now (the same check the 5-minute job and
 * the carrier webhook use). Never approves anything itself; when the carrier's answer changes the
 * status to verified/failed, the customer is told once.
 */
adminRouter.post('/customers/:id/kyc/recheck', requireStaff('kyc:recheck'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  try {
    const sub = await prisma.vobizSubAccount.findUnique({ where: { userId: id }, select: { authId: true, kycStatus: true, kycCallsBlocked: true, kycMode: true } });
    if (!sub) {
      const exists = await customerExists(id);
      res.status(exists ? 409 : 404).json(exists
        ? { error: 'NO_CARRIER_KYC', message: 'This customer has no carrier KYC account yet (KYC not started, or they use the business-KYC carrier).' }
        : { error: 'NOT_FOUND', message: 'Customer not found.' });
      return;
    }
    if (sub.authId.startsWith('SA_MOCK_')) {
      res.status(409).json({ error: 'SIMULATED', message: 'This is a simulated (test) carrier account; there is nothing to check.' });
      return;
    }
    const { VobizSubAccountService } = await import('../services/VobizSubAccountService');
    // The single KYC writer (stores, mirrors to numbers, audits, notifies the customer of a change).
    // When the carrier does not answer it changes nothing and returns null.
    const r = await new VobizSubAccountService().refreshKyc(id, 'admin_recheck');
    if (!r) throw new Error('carrier did not answer');
    const after = await prisma.vobizSubAccount.findUnique({ where: { userId: id }, select: { ...KYC_SELECT, user: { select: { email: true, accountType: true } } } });
    const kyc = kycSummary(after, isPlatformAccount(after?.user));
    await withAudit(
      { ...auditBase(req), action: 'kyc:recheck', targetType: 'User', targetId: id, customerId: id, reason: reasonOf(req.body) || 'KYC re-checked with the carrier from the admin console' },
      async () => ({
        result: null,
        before: { kycStatus: sub.kycStatus, kycCallsBlocked: sub.kycCallsBlocked },
        after: { kycStatus: kyc.status, kycCallsBlocked: kyc.callsBlocked, changed: r.changed },
      })
    );
    res.status(200).json({ success: true, data: { before: sub.kycStatus, after: kyc.status, changed: r.changed, callsBlocked: kyc.callsBlocked, verifiedAt: kyc.verifiedAt, kyc } });
  } catch (err: any) {
    logger.error('[ADMIN_API] KYC re-check failed', { customerId: id, error: err.message });
    res.status(502).json({ error: 'CARRIER_UNAVAILABLE', message: 'The carrier did not answer. Nothing was changed; try again in a minute.' });
  }
});

// ─── Gemini (AI) usage ──────────────────────────
// Tokens per account, per feature, per model and per day (IST), plus the website chatbot.
// Costs are estimates from the owner's price list; Google's bill is the final word.

const UUIDISH_RE = /^[A-Za-z0-9-]{8,64}$/;

/** GET /api/v2/admin/ai-usage?days=30 : platform-wide overview. */
adminRouter.get('/ai-usage', requireStaff('metrics:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const days = clampDays(req.query.days);
    const [overview, chatbot, pricing] = await Promise.all([
      usageOverview({ days }),
      usageOverview({ days, sources: CHATBOT_SOURCES }),
      getPriceList(),
    ]);
    res.status(200).json({ success: true, data: { ...overview, chatbot: { total: chatbot.total, byDay: chatbot.byDay, bySource: chatbot.bySource }, pricing } });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to load AI usage', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load AI usage' });
  }
});

/** GET /api/v2/admin/ai-usage/accounts?days=30&page=1&q= : accounts ranked by tokens. */
adminRouter.get('/ai-usage/accounts', requireStaff('metrics:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const page = Math.max(1, Math.min(10_000, parseInt(String(req.query.page || '1'), 10) || 1));
    const pageSize = Math.max(1, Math.min(100, parseInt(String(req.query.pageSize || '25'), 10) || 25));
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : undefined;
    res.status(200).json({ success: true, data: await usageByAccount({ days: clampDays(req.query.days), page, pageSize, q }) });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to load AI usage by account', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load AI usage by account' });
  }
});

/** GET /api/v2/admin/ai-usage/accounts/:id?days=30 : one account. */
adminRouter.get('/ai-usage/accounts/:id', requireStaff('metrics:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  if (!UUIDISH_RE.test(id)) {
    sendValidation(res, ['Unknown account id.']);
    return;
  }
  try {
    const data = await usageForAccount(id, clampDays(req.query.days));
    if (!data.account && data.total.requests === 0) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Account not found' });
      return;
    }
    res.status(200).json({ success: true, data });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to load AI usage for account', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load AI usage for this account' });
  }
});

/** PUT /api/v2/admin/ai-usage/pricing { rates: { model: { inputPerM, outputPerM, audioInputPerM?, audioOutputPerM? } }, reason } */
adminRouter.put('/ai-usage/pricing', requireStaff('settings:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const reason = reasonOf(req.body);
  if (!reason) {
    sendValidation(res, ['A reason (at least 3 characters) is required.']);
    return;
  }
  const check = validatePriceList(req.body?.rates);
  if (!check.ok) {
    sendValidation(res, check.errors);
    return;
  }
  try {
    await savePriceList(check.value, { ...auditBase(req), reason });
    res.status(200).json({ success: true, data: await getPriceList() });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to save AI price list', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to save the price list' });
  }
});

// ─── Website chatbot (settings, daily totals, leads) ──────────────────────────

/** GET /api/v2/admin/site-chat?days=30 : settings, daily totals, live voice chats. */
adminRouter.get('/site-chat', requireStaff('metrics:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const days = clampDays(req.query.days);
    const [settings, daily, row] = await Promise.all([
      getSiteChatSettings(),
      siteChatDailyTotals(days),
      prisma.adminSetting.findUnique({ where: { key: SITE_CHAT_SETTING_KEY }, select: { updatedBy: true, updatedAt: true } }),
    ]);
    res.status(200).json({
      success: true,
      data: {
        settings,
        defaults: DEFAULT_SITE_CHAT_SETTINGS,
        voices: SITE_CHAT_VOICES,
        keyConfigured: Boolean(siteChatApiKey()),
        dedicatedKey: Boolean((process.env.WEBSITE_CHAT_GEMINI_API_KEY || '').trim()),
        liveVoiceChats: siteChatVoiceSlots.active(),
        daily,
        updatedBy: row?.updatedBy ?? null,
        updatedAt: row?.updatedAt ?? null,
      },
    });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to load website chatbot', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load the website chatbot' });
  }
});

/** PUT /api/v2/admin/site-chat/settings { settings: {...partial}, reason } */
adminRouter.put('/site-chat/settings', requireStaff('settings:manage'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const reason = reasonOf(req.body);
  if (!reason) {
    sendValidation(res, ['A reason (at least 3 characters) is required.']);
    return;
  }
  try {
    const r = await saveSiteChatSettings(req.body?.settings ?? {}, { ...auditBase(req), reason });
    if (!r.ok) {
      sendValidation(res, r.errors);
      return;
    }
    res.status(200).json({ success: true, data: { settings: r.value } });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to save website chatbot settings', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to save the chatbot settings' });
  }
});

/** GET /api/v2/admin/site-chat/leads?status=&q=&page= (personal data: customers:view, read logged) */
adminRouter.get('/site-chat/leads', requireStaff('customers:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const page = Math.max(1, Math.min(10_000, parseInt(String(req.query.page || '1'), 10) || 1));
    const pageSize = Math.max(1, Math.min(100, parseInt(String(req.query.pageSize || '25'), 10) || 25));
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : undefined;
    const data = await listSiteChatLeads({ status, q, page, pageSize });
    void logAdminRead({ staff: req.staff!, action: 'site_chat:leads_view', targetType: 'SiteChatLead', targetId: 'list', reason: 'Viewed website leads', ip: req.ip, userAgent: req.get('User-Agent'), requestId: requestIdOf(req) }).catch(() => {});
    res.status(200).json({ success: true, data });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to load website leads', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to load website leads' });
  }
});

/** PATCH /api/v2/admin/site-chat/leads/:id { status: new|contacted|closed, reason? } */
adminRouter.patch('/site-chat/leads/:id', requireStaff('customers:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const status = String(req.body?.status || '');
  if (!UUIDISH_RE.test(id) || !(SITE_CHAT_LEAD_STATUSES as readonly string[]).includes(status)) {
    sendValidation(res, ['status must be new, contacted or closed.']);
    return;
  }
  try {
    const ok = await setSiteChatLeadStatus(id, status, { ...auditBase(req), reason: reasonOf(req.body) || `Lead marked ${status}` });
    if (!ok) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Lead not found' });
      return;
    }
    res.status(200).json({ success: true, data: { id, status } });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to update website lead', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to update the lead' });
  }
});

/** DELETE /api/v2/admin/site-chat/leads/:id { reason } : erasure request (audit keeps no personal data). */
adminRouter.delete('/site-chat/leads/:id', requireStaff('customers:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = paramOf(req);
  const reason = reasonOf(req.body);
  if (!UUIDISH_RE.test(id) || !reason) {
    sendValidation(res, ['A reason (at least 3 characters) is required.']);
    return;
  }
  try {
    const ok = await deleteSiteChatLead(id, { ...auditBase(req), reason });
    if (!ok) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Lead not found' });
      return;
    }
    res.status(200).json({ success: true, data: { id, deleted: true } });
  } catch (err: any) {
    logger.error('[ADMIN_API] Failed to delete website lead', { error: err.message });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to delete the lead' });
  }
});
