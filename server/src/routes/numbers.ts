import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireManagedNumbers } from '../middleware/managedNumbers';
import { requireAuth, requireEditor } from '../middleware/auth';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { BillingService, PaymentVerificationError } from '../services/BillingService';
import { UsageSyncService } from '../services/UsageSyncService';
import { VobizInventoryService, carrierCostForOwner, publicNumberRate } from '../services/VobizInventoryService';
import { VobizPhoneNumberService } from '../services/VobizPhoneNumberService';
import { PlivoComplianceService, ComplianceInputError } from '../services/PlivoComplianceService';
import { ADMIN_EMAIL } from '../config/constants';
import { env } from '../config/env';
import { logAuditEvent } from '../utils/auditLogger';
import { sensitiveOperationsLimiter } from '../middleware/rateLimiter';

import { requirePaidPlan } from '../middleware/planValidation';
import { reserveNumberSlot, releaseNumberSlot, NUMBER_SLOT_TAKEN_MESSAGE } from '../services/NumberEntitlementService';
import { checkRequiredKycDocumentsVerified, checkNumberPurchaseKyc } from '../services/KycVerificationService';
import { PlatformConfigService, BUSINESS_CARRIER_PAUSED_MESSAGE } from '../services/PlatformConfigService';
import { isPlatformAccount } from '../utils/kycStatus';
import { PlivoService } from '../core/telephony/PlivoService';
import { NotificationService } from '../services/NotificationService';
import { reportPaymentIssue } from '../services/PaymentIssueService';
import { AppError } from '../types/errors';
import { describeClaimFailure, ownerClaimAlertText, type ClaimFailure } from '../utils/numberClaimFailure';

export { checkRequiredKycDocumentsVerified };

const router = Router();

/**
 * A claim the owner must finish (carrier wallet short, number reserved but not assigned): an
 * unowned FAILED_PROVISIONING alert, which the admin console lists (a customer-owned one only
 * reached the customer's bell), plus an [ADMIN_ALERT] log line.
 */
function raiseOwnerClaimAlert(
  failure: ClaimFailure,
  ctx: { userId: string; carrier: string; numberRef: string; rawError: string; orderId?: string | null },
) {
  const { title, message } = ownerClaimAlertText(failure, ctx);
  logger.error(`[ADMIN_ALERT][${failure.code === 'INSUFFICIENT_FUNDS' ? 'CARRIER_WALLET_SHORT' : 'NUMBER_CLAIM'}] ${title}`, {
    userId: ctx.userId, carrier: ctx.carrier, numberRef: ctx.numberRef, orderId: ctx.orderId || null, code: failure.code,
  });
  NotificationService.createInAppNotification({
    userId: null,
    type: 'FAILED_PROVISIONING',
    title,
    message,
    severity: 'critical',
    isImportant: true,
    metadata: { userId: ctx.userId, carrier: ctx.carrier, numberRef: ctx.numberRef, orderId: ctx.orderId || null, code: failure.code },
  }).catch(() => {});
}

/**
 * New numbers on the second (business) carrier are behind an admin switch (Control Panel), off by
 * default: owner 2026-12-12, "let users use Vobiz only for now to avoid confusion". Reading the
 * verification status stays open; numbers a customer already has are never touched by this.
 */
async function requireBusinessCarrierOpen(_req: Request, res: Response, next: NextFunction) {
  await PlatformConfigService.ensureLoaded().catch(() => {});
  if (PlatformConfigService.getSwitches().businessCarrierNumbers) { next(); return; }
  res.status(403).json({ success: false, code: 'BUSINESS_CARRIER_PAUSED', error: BUSINESS_CARRIER_PAUSED_MESSAGE });
}

/**
 * GET /api/v2/numbers
 * Returns all active phone numbers provisioned to the current authenticated user's workspace.
 * Reads from our PhoneNumber table — no live Vobiz call needed.
 */
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const numbers = await prisma.phoneNumber.findMany({
      // A number the customer deleted that the carrier has not released yet ('release_pending', up to
      // 15 days after its last call) is no longer theirs to use: it must not come back in their list
      // (owner report 2026-12-19). The release job and the admin console still track it.
      where: { userId, status: { not: 'release_pending' } },
      select: {
        id: true,
        phoneNumber: true,
        assignedAgentId: true,
        countryCode: true,
        region: true,
        type: true,
        status: true,
        kycStatus: true,
        monthlyCost: true,
        setupFee: true,
        currency: true,
        capabilities: true,
        aadhaarRequired: true,
        telephonyProvider: true,
        nextBillingDate: true,
        purchasedAt: true,
        source: true, // managed | byoc (the customer's own carrier account)
      },
      orderBy: { purchasedAt: 'desc' },
    });

    res.json({ success: true, data: numbers });
  } catch (err) {
    logger.error('Numbers: failed to fetch numbers', { error: String(err) });
    next(err);
  }
});

/**
  * GET /api/v2/numbers/status
  * Checks if the user's phone number selection is locked and returns active number details.
  */
router.get('/status', requireAuth, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { numberLocked: true, email: true, accountType: true }
    });

    if (!user) {
      res.status(404).json({ success: false, error: 'User not found' });
      return;
    }

    const primaryNumber = await prisma.phoneNumber.findFirst({
      where: { userId },
      orderBy: { purchasedAt: 'desc' },
    });

    const kycCheck = await checkRequiredKycDocumentsVerified(userId);

    res.json({
      success: true,
      data: {
        numberLocked: user.numberLocked || false,
        accountType: user.accountType,
        hasNumber: !!primaryNumber,
        number: primaryNumber ? primaryNumber.phoneNumber : null,
        numberStatus: primaryNumber ? primaryNumber.status : null,
        kycStatus: primaryNumber ? primaryNumber.kycStatus : (kycCheck.verified ? 'verified' : 'pending'),
        isKycVerified: kycCheck.verified,
        missingKycDocuments: kycCheck.missing,
      }
    });
  } catch (err) {
    logger.error('Numbers: failed to fetch status', { error: String(err) });
    next(err);
  }
});

/**
 * GET /api/v2/numbers/search?country=&type=&region=&page=&per_page=
 * Proxies Vobiz Inventory API. Auth required (no plan gate — users must be able to
 * browse numbers before purchasing a plan or with zero calling balance).
 */
router.get('/search', requireAuth, requireManagedNumbers, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId; // numbers belong to the workspace (audit #11, #89)

    const { country = 'IN', type = 'local', region, page = '1', per_page = '20' } = req.query;

    const pageNum = parseInt(page as string, 10) || 1;
    const perPageNum = parseInt(per_page as string, 10) || 20;

    logger.info('[NUMBERS_SEARCH] Fetching inventory', { userId, country, type, region, page: pageNum, perPage: perPageNum });

    const inventoryService = new VobizInventoryService();
    const inventoryResult = await inventoryService.getAvailableNumbers(userId, {
      country: country as string,
      type: type as string,
      region: region as string,
      page: pageNum,
      per_page: perPageNum,
    });

    logger.info('[NUMBERS_SEARCH] Inventory fetched successfully', { userId, count: inventoryResult.items.length, total: inventoryResult.total });

    // Every account sees each number's monthly rate and setup fee (numberRate, no carrier name;
    // owner 2026-12-12). TEMPORARY (owner 2026-12-12, "it's for me, will remove it later"): the
    // platform owner also gets ownerCost (charge at purchase, commitment). Decided here from the
    // signed-in account; nobody else ever receives ownerCost. Remove that part and the owner panel
    // in NumberSearchAndPurchase.tsx when the owner asks.
    const viewer = (req as any).user;
    const ownerView = !(req as any).supportSession && isPlatformAccount(viewer);
    const results = inventoryResult.items.map((item) => {
      const raw = item as unknown as Record<string, unknown>;
      return {
        ...item,
        numberRate: publicNumberRate(raw),
        ...(ownerView ? { ownerCost: carrierCostForOwner(raw) } : {}),
      };
    });

    res.json({
      success: true,
      data: {
        results,
        total: inventoryResult.total,
        page: inventoryResult.page,
        per_page: inventoryResult.per_page,
        hasMore: inventoryResult.hasMore,
      },
    });
  } catch (err) {
    // Log the REAL, specific error
    const errorDetail = err instanceof Error ? err.message : String(err);
    logger.error('[NUMBERS_SEARCH_ERROR] Failed to fetch inventory from Vobiz', {
      error: errorDetail,
      stack: err instanceof Error ? err.stack : undefined,
    });

    // The carrier's own error text (and anything credential-like in it) stays in our logs; the
    // customer gets a plain sentence (demo-readiness sweep: the raw provider message was shown).
    res.status(502).json({
      success: false,
      error: 'Available numbers could not be loaded right now. Please try again in a minute.',
    });
  }
});

/**
 * POST /api/v2/numbers/create-order
 * Creates a Razorpay order for purchasing a number.
 * Body: { baseCost, setupFee?, currency? }
 */
router.post('/create-order', requireAuth, requireManagedNumbers, requireEditor, requirePaidPlan, sensitiveOperationsLimiter, async (req, res, next) => {
  const userId = (req as any).effectiveWorkspaceId || (req as any).userId; // numbers belong to the workspace (audit #11, #89)
  try {
    // Gate on KYC: check every required KycDocument is status: 'verified' before allowing order creation
    const kycCheck = await checkNumberPurchaseKyc(userId);
    if (!kycCheck.verified) {
      res.status(403).json({
        success: false,
        error: kycCheck.error,
        kycRequired: true,
        missing: kycCheck.missing,
        ...(kycCheck.carrierPending ? { carrierPending: true } : {}),
        actionUrl: '/settings',
      });
      return;
    }

    // The price is the carrier inventory price for the chosen number, looked up here. Any price
    // fields sent by the browser are ignored.
    const { vobizNumberId } = req.body || {};
    if (!vobizNumberId || typeof vobizNumberId !== 'string') {
      res.status(400).json({ success: false, error: 'Choose a number first.' });
      return;
    }
    let amountInr: number;
    try {
      const details = await new VobizInventoryService().getNumberDetails(userId, vobizNumberId);
      amountInr = Number(details?.monthly_fee || 0) + Number(details?.setup_fee || 0);
    } catch (lookupErr: any) {
      logger.error('[NUMBERS_CREATE_ORDER] price lookup failed', { userId, vobizNumberId, error: String(lookupErr?.message || lookupErr) });
      res.status(502).json({ success: false, error: 'We could not get the price of this number. Please refresh and try again.' });
      return;
    }

    const order = await new BillingService().createNumberPurchaseOrder(userId, amountInr, { provider: 'vobiz', numberRef: vobizNumberId });
    logger.info('[NUMBERS_CREATE_ORDER] order created', { userId, vobizNumberId, amountInr });
    res.json({ success: true, data: { ...order, amountInr } });
  } catch (err: any) {
    if (err instanceof PaymentVerificationError) {
      res.status(err.status).json({ success: false, error: err.message, code: err.code });
      return;
    }
    logger.error('[NUMBERS_CREATE_ORDER_ERROR] Failed to create order', { userId, error: String(err?.message || err) });
    res.status(500).json({ success: false, error: 'Payment initialization failed. Please try again.' });
  }
});

/**
 * POST /api/v2/numbers/purchase
 * Server-confirmed payment → Vobiz purchase → PhoneNumber DB record.
 * 
 * Body: { vobizNumberId, expectedPrice, orderId, paymentId, signature, agentId? }
 * Idempotency: orderId is the unique idempotency key.
 * 
 * Failure safety:
 *   - If Vobiz purchase fails AFTER payment is verified, we refund the user automatically
 *     and log a [VOBIZ_PURCHASE_FAILURE] alert for ops.
 *   - Raw error strings from Vobiz are never returned to the client.
 */
router.post('/purchase', requireAuth, requireManagedNumbers, requireEditor, requirePaidPlan, sensitiveOperationsLimiter, async (req, res, next) => {
  const userId = (req as any).effectiveWorkspaceId || (req as any).userId; // numbers belong to the workspace (audit #11, #89)
  // expectedPrice from the browser is ignored: the price is the one Razorpay confirms was paid.
  const { vobizNumberId, orderId, paymentId, signature, agentId } = req.body || {};

  // Server-side number lock guard enforcement
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    res.status(401).json({ success: false, error: 'User not found' });
    return;
  }
  // Idempotency first (audit #15): a repeat of a purchase that already succeeded answers with that
  // number, instead of the "already claimed" lock message the first purchase itself set.
  const existingNumber = vobizNumberId ? await prisma.phoneNumber.findFirst({
    where: { userId, vobizNumberId: String(vobizNumberId) },
  }) : null;
  if (existingNumber) {
    logger.info('[NUMBERS_PURCHASE] Idempotent request — number already provisioned', { userId, vobizNumberId, phoneNumber: existingNumber.phoneNumber });
    res.json({
      success: true,
      data: {
        message: 'Number already purchased and assigned.',
        phoneNumberId: existingNumber.id,
        number: existingNumber.phoneNumber,
        status: existingNumber.aadhaarRequired ? 'KYC Required' : 'Active',
        nextBillingDate: existingNumber.nextBillingDate,
        monthlyCost: existingNumber.monthlyCost,
        currency: existingNumber.currency,
        numberLocked: true,
      }
    });
    return;
  }

  if (user.numberLocked) {
    res.status(403).json({
      success: false,
      error: 'Phone number selection is locked for your account. You have already claimed your 1 free bundled phone number.',
      numberLocked: true,
    });
    return;
  }

  // Gate on KYC: check every required KycDocument is status: 'verified' before charging or locking
  const kycCheck = await checkNumberPurchaseKyc(userId);
  if (!kycCheck.verified) {
    res.status(403).json({
      success: false,
      error: kycCheck.error,
      kycRequired: true,
      missing: kycCheck.missing,
      ...(kycCheck.carrierPending ? { carrierPending: true } : {}),
      actionUrl: '/settings',
    });
    return;
  }

  if (!vobizNumberId || !orderId || !paymentId || !signature) {
    res.status(400).json({ success: false, error: 'Missing required purchase fields.' });
    return;
  }

  // Step 1: Payment confirmed with Razorpay (signature, order, amount, user, purpose, captured)
  // and recorded once, so this payment can never be redeemed for anything else.
  const billingService = new BillingService();
  let paid: { amountInr: number; amountPaise: number; alreadyRedeemed?: boolean };
  try {
    paid = await billingService.redeemNumberPayment({ userId, orderId, paymentId, signature, numberRef: vobizNumberId });
  } catch (payErr: any) {
    if (payErr instanceof PaymentVerificationError) {
      res.status(payErr.status).json({ success: false, error: payErr.message, code: payErr.code });
      return;
    }
    logger.error('[NUMBERS_PURCHASE] payment verification error', { userId, orderId, error: String(payErr?.message || payErr) });
    res.status(500).json({ success: false, error: 'We could not confirm your payment. Please contact support if money was deducted.' });
    return;
  }
  const expectedPrice = paid.amountInr;
  // Take the account's single number slot atomically: two purchases at the same moment cannot
  // both win. A repeat of the same paid request continues to the idempotent provisioning below.
  // Owner rule (2026-11-23): nothing is refunded automatically. A paid purchase that cannot be
  // delivered becomes a case on the admin Payments page; the owner decides (one-click refund there).
  const reportUndelivered = async (reason: string) => {
    try {
      await reportPaymentIssue({ userId, paymentId, orderId, amountInr: paid.amountInr, reason, source: 'number_purchase' });
    } catch (reportErr: any) {
      logger.error('[ADMIN_ALERT][PAYMENT_REVIEW] could not record a paid, undelivered number purchase — check this payment by hand', { userId, paymentId, orderId, reason, error: reportErr?.message });
    }
  };
  const PAYMENT_SAFE = 'Your payment is safe and you do not need to pay again: our team has been alerted and will contact you within one working day to set up your number or refund you.';

  if (!paid.alreadyRedeemed && !(await reserveNumberSlot(userId))) {
    await reportUndelivered('The account already holds a phone number (one number per plan), so this paid number was not set up');
    res.status(409).json({
      success: false,
      code: 'NUMBER_SLOT_TAKEN',
      error: `${NUMBER_SLOT_TAKEN_MESSAGE} ${PAYMENT_SAFE}`,
      refunded: false,
      numberLocked: true,
    });
    return;
  }

  // Step 2: Ensure Vobiz sub-account exists BEFORE number purchase (blocks on failure)
  try {
    const { VobizSubAccountService } = require('../services/VobizSubAccountService');
    const subAccountService = new VobizSubAccountService();
    const subAccount = await subAccountService.getOrCreateSubAccount(userId, user.email);
    if (!subAccount || !subAccount.authId) {
      throw new Error('Vobiz sub-account could not be created or retrieved.');
    }
  } catch (subErr: any) {
    logger.error('[SUB_ACCOUNT_PROVISION_BLOCKING_ERROR] Failed to provision sub-account before purchase', {
      userId,
      error: String(subErr?.message || subErr),
    });
    // The payment stays recorded: retrying the same purchase continues from here.
    await releaseNumberSlot(userId, 'sub_account_failed');
    res.status(502).json({
      success: false,
      error: 'Telephony sub-account provisioning failed prior to number purchase. Please contact support.',
    });
    return;
  }

  // Step 3: Attempt Vobiz purchase (idempotency key = orderId, tied to the payment)
  try {
    const phoneService = new VobizPhoneNumberService();
    const result = await phoneService.purchaseAndAssignNumber({
      userId,
      idempotencyKey: orderId,
      vobizNumberId,
      expectedPrice,
      agentId,
    });

    // (The number slot was taken atomically before provisioning.)

    await logAuditEvent({
      workspaceOwnerId: (req as any).effectiveWorkspaceId || userId,
      actorUserId: userId,
      action: 'number.purchased',
      targetId: result.phoneNumber.id,
      metadata: { phoneNumber: result.phoneNumber.phoneNumber, vobizNumberId },
    });

    res.json({
      success: true,
      data: {
        message: 'Number purchased and assigned successfully.',
        phoneNumberId: result.phoneNumber.id,
        number: result.phoneNumber.phoneNumber,
        status: result.phoneNumber.aadhaarRequired ? 'KYC Required' : 'Active',
        nextBillingDate: result.phoneNumber.nextBillingDate,
        monthlyCost: result.phoneNumber.monthlyCost,
        currency: result.phoneNumber.currency,
        numberLocked: true,
      }
    });

  } catch (err: any) {
    const errorMessage = err.message || '';

    // Detect post-payment carrier failure — the owner decides (refund from the admin console).
    if (errorMessage.includes('[VOBIZ_PURCHASE_FAILURE]')) {
      logger.error('[ADMIN_ALERT][VOBIZ_LOW_BALANCE] CRITICAL: Post-payment Vobiz purchase failure - Master Vobiz balance insufficient or provider error', {
        userId,
        paymentId,
        orderId,
        vobizNumberId,
        errorMessage,
      });

      await releaseNumberSlot(userId, 'carrier_purchase_failed');
      await reportUndelivered('The carrier refused to sell this number (master balance or carrier error)');
      res.status(503).json({
        success: false,
        error: `This number could not be set up because of a temporary carrier issue. ${PAYMENT_SAFE}`,
        refunded: false,
      });
      return;
    }

    // Payment taken but no number (audit #4): free the number slot and record the case for the
    // owner; no automatic refund (owner rule 2026-11-23).
    const holdForOwnerDecision = async (slotReason: string, ownerReason: string) => {
      await releaseNumberSlot(userId, slotReason);
      await reportUndelivered(ownerReason);
    };

    if (errorMessage.includes('Price changed')) {
      await holdForOwnerDecision('price_changed', `The number's price changed during checkout (${errorMessage})`);
      res.status(409).json({
        success: false,
        error: `The price of this number changed while you were paying, so it was not set up. ${PAYMENT_SAFE}`,
        refunded: false,
      });
      return;
    }
    if (errorMessage.includes('already in progress')) {
      res.status(409).json({ success: false, error: 'This purchase is already processing. Please wait and refresh.' });
      return;
    }
    if (errorMessage.includes('already been processed')) {
      res.status(409).json({ success: false, error: errorMessage });
      return;
    }

    logger.error('Numbers: purchase failed after payment', { userId, orderId, error: errorMessage });
    await holdForOwnerDecision('purchase_failed', `Setting up the number failed after payment (${errorMessage.slice(0, 200)})`);
    res.status(500).json({
      success: false,
      error: `The number could not be set up. ${PAYMENT_SAFE}`,
      refunded: false,
    });
  }
});

/**
 * POST /api/v2/numbers/claim
 * Claims the 1 free bundled phone number included with the user's plan payment.
 * No second Razorpay charge required — billed against master account balance.
 * Body: { vobizNumberId, agentId? }
 */
router.post('/claim', requireAuth, requireManagedNumbers, requireEditor, requirePaidPlan, sensitiveOperationsLimiter, async (req, res, next) => {
  const userId = (req as any).effectiveWorkspaceId || (req as any).userId; // numbers belong to the workspace (audit #11, #89)
  const { vobizNumberId, agentId } = req.body;

  if (!vobizNumberId) {
    res.status(400).json({ success: false, error: 'Choose a number first.' });
    return;
  }

  // Server-side number lock guard enforcement
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    res.status(401).json({ success: false, error: 'User not found' });
    return;
  }

  if (user.numberLocked) {
    res.status(403).json({
      success: false,
      error: 'Phone number selection is locked for your account. You have already claimed your 1 free bundled phone number.',
      numberLocked: true,
    });
    return;
  }

  // Gate on KYC: check every required KycDocument is status: 'verified' before claiming or locking
  const kycCheck = await checkNumberPurchaseKyc(userId);
  if (!kycCheck.verified) {
    res.status(403).json({
      success: false,
      error: kycCheck.error,
      kycRequired: true,
      missing: kycCheck.missing,
      ...(kycCheck.carrierPending ? { carrierPending: true } : {}),
      actionUrl: '/settings',
    });
    return;
  }

  const claimIdempotencyKey = `claim_${userId}_${vobizNumberId}`;

  // Idempotency check: Return existing record if already claimed
  const existingNumber = await prisma.phoneNumber.findFirst({
    where: { userId, vobizNumberId },
  });
  if (existingNumber) {
    res.json({
      success: true,
      data: {
        message: 'Number already claimed and assigned.',
        phoneNumberId: existingNumber.id,
        number: existingNumber.phoneNumber,
        status: 'Active',
        numberLocked: true,
      }
    });
    return;
  }

  // Take the account's single number slot atomically (two claims at once cannot both win).
  if (!(await reserveNumberSlot(userId))) {
    res.status(403).json({ success: false, code: 'NUMBER_SLOT_TAKEN', error: NUMBER_SLOT_TAKEN_MESSAGE, numberLocked: true });
    return;
  }

  // Move Vobiz sub-account creation to happen BEFORE number claim (blocks on failure)
  try {
    const { VobizSubAccountService } = require('../services/VobizSubAccountService');
    const subAccountService = new VobizSubAccountService();
    const subAccount = await subAccountService.getOrCreateSubAccount(userId, user.email);
    if (!subAccount || !subAccount.authId) {
      throw new Error('Vobiz sub-account could not be created or retrieved.');
    }
  } catch (subErr: any) {
    logger.error('[SUB_ACCOUNT_PROVISION_BLOCKING_ERROR] Failed to provision sub-account before claim', {
      userId,
      error: String(subErr?.message || subErr),
    });
    await releaseNumberSlot(userId, 'sub_account_failed');
    res.status(502).json({
      success: false,
      error: 'Telephony sub-account provisioning failed prior to number claim. Please contact support.',
    });
    return;
  }

  try {
    const phoneService = new VobizPhoneNumberService();
    const result = await phoneService.purchaseAndAssignNumber({
      userId,
      idempotencyKey: claimIdempotencyKey,
      vobizNumberId,
      expectedPrice: 0,
      agentId,
    });

    // (The number slot was taken atomically before provisioning.)

    await logAuditEvent({
      workspaceOwnerId: (req as any).effectiveWorkspaceId || userId,
      actorUserId: userId,
      action: 'number.claimed',
      targetId: result.phoneNumber.id,
      metadata: { phoneNumber: result.phoneNumber.phoneNumber, vobizNumberId },
    });

    res.json({
      success: true,
      data: {
        message: 'Bundled phone number claimed and assigned successfully.',
        phoneNumberId: result.phoneNumber.id,
        number: result.phoneNumber.phoneNumber,
        status: result.phoneNumber.aadhaarRequired ? 'KYC Required' : 'Active',
        numberLocked: true,
      }
    });
  } catch (err: any) {
    const rawError = err?.message || String(err);
    const orderId = err?.orderId || null;
    logger.error('[NUMBERS_CLAIM_ERROR] Failed to claim bundled number', { userId, vobizNumberId, error: rawError, orderId });
    await releaseNumberSlot(userId, 'claim_failed');

    // The claim is billed to our carrier wallet: a short wallet is ours to fix, never the customer's.
    const failure = describeClaimFailure(rawError);
    const { code, message, retryable } = failure;
    if (failure.ownerMustAct) raiseOwnerClaimAlert(failure, { userId, carrier: 'Vobiz', numberRef: String(vobizNumberId), rawError, orderId });

    // The customer's own notice (their bell): plain words, no internal codes.
    NotificationService.createInAppNotification({
      userId,
      type: 'FAILED_PROVISIONING',
      title: failure.customerTitle,
      message: `${message} (Reference: ${orderId || 'N/A'})`,
      severity: 'error',
      metadata: {
        code,
        orderId,
        vobizNumberId,
        reason: rawError,
      }
    }).catch(() => {});

    res.status(400).json({
      success: false,
      code,
      message,
      orderId,
      retryable,
    });
  }
});

/**
 * DELETE /api/v2/numbers/:id
 * Releases a phone number from the user's workspace
 */
router.delete('/:id', requireAuth, requireEditor, sensitiveOperationsLimiter, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId; // numbers belong to the workspace (audit #11, #89)
    const id = req.params.id as string;

    if (!id) {
      res.status(400).json({ success: false, error: 'Phone number ID is required' });
      return;
    }

    const result = await UsageSyncService.releaseNumber(id, userId);

    await logAuditEvent({
      workspaceOwnerId: (req as any).effectiveWorkspaceId || userId,
      actorUserId: userId,
      action: result.released ? 'number.released' : 'number.release_pending',
      targetId: id,
      metadata: result.released ? undefined : { reason: result.reason, retryAfter: result.retryAfter },
    });

    if (!result.released) {
      res.status(202).json({
        success: true,
        data: { released: false, pending: true, retryAfter: result.retryAfter },
        message: 'The number is being released. It stops working now and is removed as soon as the carrier allows (up to 15 days after its last call).',
      });
      return;
    }
    res.json({ success: true, data: { released: true }, message: 'Number released successfully' });
  } catch (err) {
    logger.error('Numbers: failed to release number', { error: String(err) });
    next(err);
  }
});

/**
 * PATCH /api/v2/numbers/:id/activate
 * Admin-only status toggle flipping status to "active".
 * Scoped by admin role, looking up the number by id only (not owner userId), with audit logging.
 */
router.patch('/:id/activate', requireAuth, sensitiveOperationsLimiter, async (req, res, next) => {
  try {
    const adminUserId = (req as any).userId;
    const adminUser = await prisma.user.findUnique({ where: { id: adminUserId } });
    if (!adminUser || (adminUser.accountType !== 'admin' && adminUser.email !== ADMIN_EMAIL)) {
      res.status(403).json({ success: false, error: 'Access Denied: Manual activation requires founder admin confirmation.' });
      return;
    }
    const id = req.params.id as string;

    // Admin lookup by number id only (scoped by admin role, not by owner)
    const phone = await prisma.phoneNumber.findUnique({
      where: { id },
      include: { user: true }
    });

    if (!phone) {
      res.status(404).json({ success: false, error: 'Phone number not found' });
      return;
    }

    const updated = await prisma.phoneNumber.update({
      where: { id },
      data: { status: 'active' },
    });

    await logAuditEvent({
      workspaceOwnerId: phone.userId,
      actorUserId: adminUserId,
      action: 'number.activated',
      targetId: id,
      metadata: {
        activatedBy: adminUser.email,
        phoneNumber: phone.phoneNumber,
        ownerEmail: phone.user?.email,
      },
    });

    logger.info('Numbers: number status updated to active by admin', {
      adminUserId,
      adminEmail: adminUser.email,
      phoneId: id,
      ownerUserId: phone.userId,
      phoneNumber: phone.phoneNumber,
    });
    res.json({ success: true, data: updated });
  } catch (err) {
    logger.error('Numbers: failed to activate number', { error: String(err) });
    next(err);
  }
});

/**
 * GET /api/v2/numbers/pending-activations
 * Admin-only list of numbers pending activation across all customers.
 * Returns: number, owner email, KYC state, funded? (walletFundedAt != null)
 */
router.get('/pending-activations', requireAuth, async (req, res, next) => {
  try {
    const adminUserId = (req as any).userId;
    const adminUser = await prisma.user.findUnique({ where: { id: adminUserId } });
    if (!adminUser || (adminUser.accountType !== 'admin' && adminUser.email !== ADMIN_EMAIL)) {
      res.status(403).json({ success: false, error: 'Access Denied: Founder admin privilege required.' });
      return;
    }

    const pendingNumbers = await prisma.phoneNumber.findMany({
      where: {
        status: { not: 'active' },
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            fullName: true,
            vobizSubAccount: {
              select: {
                authId: true,
                kycStatus: true,
                walletFundedAt: true,
              }
            }
          }
        }
      },
      orderBy: { purchasedAt: 'desc' }
    });

    const formatted = pendingNumbers.map(n => ({
      id: n.id,
      number: n.phoneNumber,
      ownerId: n.userId,
      ownerEmail: n.user?.email || 'unknown',
      ownerName: n.user?.fullName || '',
      kycState: n.kycStatus,
      aadhaarRequired: n.aadhaarRequired,
      funded: !!n.user?.vobizSubAccount?.walletFundedAt,
      walletFundedAt: n.user?.vobizSubAccount?.walletFundedAt || null,
      status: n.status,
      purchasedAt: n.purchasedAt,
    }));

    res.json({ success: true, data: formatted });
  } catch (err) {
    logger.error('Numbers: failed to fetch pending activations', { error: String(err) });
    next(err);
  }
});

/**
 * POST /api/v2/numbers/:id/mark-funded-and-activate
 * Founder daily tool action:
 * 1. Sets walletFundedAt on the owner's Vobiz sub-account.
 * 2. Evaluates the activation rule:
 *    A number becomes active automatically when (KYC verified OR number does not require KYC) AND walletFundedAt is set.
 * 3. Audit-logs who marked it and what was activated.
 */
router.post('/:id/mark-funded-and-activate', requireAuth, sensitiveOperationsLimiter, async (req, res, next) => {
  try {
    const adminUserId = (req as any).userId;
    const adminUser = await prisma.user.findUnique({ where: { id: adminUserId } });
    if (!adminUser || (adminUser.accountType !== 'admin' && adminUser.email !== ADMIN_EMAIL)) {
      res.status(403).json({ success: false, error: 'Access Denied: Founder admin privilege required.' });
      return;
    }

    const id = req.params.id as string;
    const phone = await prisma.phoneNumber.findUnique({
      where: { id },
      include: { user: true }
    });

    if (!phone) {
      res.status(404).json({ success: false, error: 'Phone number not found' });
      return;
    }

    const now = new Date();

    // 1. Mark wallet funded on the user's VobizSubAccount
    await prisma.vobizSubAccount.upsert({
      where: { userId: phone.userId },
      update: { walletFundedAt: now },
      create: {
        userId: phone.userId,
        authId: `SA_MANUAL_${phone.userId.slice(0, 8)}`,
        authToken: 'wallet_funded_manual',
        walletFundedAt: now,
      }
    });

    await logAuditEvent({
      workspaceOwnerId: phone.userId,
      actorUserId: adminUserId,
      action: 'wallet.marked_funded',
      targetId: phone.id,
      metadata: {
        markedBy: adminUser.email,
        phoneNumber: phone.phoneNumber,
        ownerEmail: phone.user?.email,
      }
    });

    // 2. Evaluate activation rule:
    // A number becomes active automatically when (KYC verified OR number does not require KYC) AND walletFundedAt is set.
    const { PhoneNumberActivationService } = await import('../services/PhoneNumberActivationService');
    const activatedNumbers = await PhoneNumberActivationService.evaluateAndActivateUserNumbers(
      phone.userId,
      'admin_wallet_funding',
      adminUserId
    );

    const refreshedPhone = await prisma.phoneNumber.findUnique({ where: { id } });

    res.json({
      success: true,
      data: {
        phoneNumber: refreshedPhone,
        activated: refreshedPhone?.status === 'active',
        activatedNumbers,
        message: refreshedPhone?.status === 'active'
          ? 'Wallet marked funded and phone number activated successfully.'
          : 'Wallet marked funded. Number is awaiting KYC verification before it auto-activates.',
      }
    });
  } catch (err) {
    logger.error('Numbers: failed to mark funded and activate', { error: String(err) });
    next(err);
  }
});

/**
 * GET /api/v2/numbers/calling-config
 * Returns inbound and outbound calling configuration for all numbers owned by user.
 */
const KYC_SYNC_INTERVAL_MS = 5 * 60 * 1000;
const lastKycSync = new Map<string, number>();
/** Starts a carrier KYC refresh without waiting for it; throttled per account. */
export function syncKycInBackground(userId: string): boolean {
  const now = Date.now();
  if (now - (lastKycSync.get(userId) || 0) < KYC_SYNC_INTERVAL_MS) return false;
  if (lastKycSync.size > 10_000) lastKycSync.clear();
  lastKycSync.set(userId, now);
  setImmediate(() => {
    const { VobizSubAccountService } = require('../services/VobizSubAccountService');
    new VobizSubAccountService().syncKycStatus(userId).catch((err: any) => {
      logger.warn('Numbers: background KYC sync failed', { userId, error: String(err?.message || err) });
    });
  });
  return true;
}

router.get('/calling-config', requireAuth, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId; // numbers belong to the workspace (audit #11, #89)
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    // KYC status is refreshed from the carrier in the BACKGROUND (at most every 5 minutes per
    // account). The page used to wait for that live carrier call (no timeout) on every load.
    syncKycInBackground(userId);

    const numbers = await prisma.phoneNumber.findMany({
      where: { userId, status: { not: 'release_pending' } }, // deleted numbers stay out (see GET /)
      include: {
        agent: { select: { id: true, name: true } },
        inboundConfigs: {
          include: { agent: { select: { id: true, name: true } } }
        }
      },
      orderBy: { purchasedAt: 'desc' }
    });

    const formatted = numbers.map(n => {
      const inboundCfg = n.inboundConfigs[0];
      const inboundAgentId = inboundCfg?.agentId || n.assignedAgentId || null;
      const inboundAgentName = inboundCfg?.agent?.name || n.agent?.name || 'Unassigned';

      return {
        id: n.id,
        phoneNumber: n.phoneNumber,
        status: n.status,
        kycStatus: n.kycStatus,
        assignedAgentId: n.assignedAgentId,
        outboundAgentName: n.agent?.name || 'Unassigned',
        inboundEnabled: n.inboundEnabled !== false, // separate from activation status (audit #79)
        inboundAgentId,
        inboundAgentName,
        businessHours: inboundCfg?.businessHours || '{}',
        outsideHoursAction: inboundCfg?.outsideHoursAction || 'agent',
      };
    });

    res.json({ success: true, data: formatted });
  } catch (err) {
    logger.error('Numbers: failed to fetch calling config', { error: String(err) });
    next(err);
  }
});

/**
 * POST /api/v2/numbers/:id/calling-config
 * Updates inbound and outbound calling configuration for a specific number.
 * Body: { assignedAgentId?, inboundAgentId?, inboundEnabled?, businessHours? }
 */
router.post('/:id/calling-config', requireAuth, requireEditor, sensitiveOperationsLimiter, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId; // numbers belong to the workspace (audit #11, #89)
    const id = req.params.id as string;
    const { assignedAgentId, inboundAgentId, inboundEnabled, businessHours } = req.body;

    const { InboundCallService } = require('../services/InboundCallService');
    const updatedNumber = await InboundCallService.updateCallingConfig({
      userId,
      phoneNumberId: id,
      assignedAgentId,
      inboundAgentId,
      inboundEnabled,
      businessHours,
    });

    await logAuditEvent({
      workspaceOwnerId: (req as any).effectiveWorkspaceId || userId,
      actorUserId: userId,
      action: 'number.assigned',
      targetId: id,
      metadata: { assignedAgentId, inboundAgentId, inboundEnabled },
    });

    res.json({
      success: true,
      message: 'Calling configuration updated successfully.',
      data: updatedNumber
    });
  } catch (err: any) {
    logger.error('Numbers: failed to update calling config', { error: String(err) });
    // Only our own messages reach the customer; database or other internal errors stay in the log (audit #156).
    if (err instanceof AppError && err.isOperational) {
      res.status(err.statusCode).json({ success: false, error: err.message, code: err.code });
      return;
    }
    res.status(500).json({ success: false, error: 'Could not save the calling configuration. Please try again.' });
  }
});

// ─────────────────────────────────────────────
// PLIVO TELEPHONY INTEGRATION (INDIAN NUMBERS)
// ─────────────────────────────────────────────

/**
 * GET /api/v2/numbers/plivo/compliance
 * The customer's business verification for business numbers (refreshed from the carrier).
 */
router.get('/plivo/compliance', requireAuth, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    const app = await new PlivoComplianceService().refresh(userId);
    res.json({
      success: true,
      data: app
        ? { status: app.status, businessName: app.businessName, rejectionReason: app.rejectionReason, submittedAt: app.createdAt, updatedAt: app.updatedAt }
        : { status: 'not_started' },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v2/numbers/plivo/compliance
 * Submits business KYC (GST certificate + Certificate of Incorporation or Udyam, as base64 PDF/PNG/JPEG
 * up to 3 MB each) for review by the carrier. Paid plan required.
 */
router.post('/plivo/compliance', requireAuth, requireBusinessCarrierOpen, requireManagedNumbers, requireEditor, requirePaidPlan, sensitiveOperationsLimiter, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    const app = await new PlivoComplianceService().submit(userId, req.body || {});
    await logAuditEvent({ workspaceOwnerId: userId, actorUserId: (req as any).userId, action: 'kyc.business_submitted', targetId: app.complianceId, metadata: { provider: 'plivo' } });
    res.status(201).json({ success: true, data: { status: app.status, businessName: app.businessName } });
  } catch (err: any) {
    if (err instanceof ComplianceInputError) {
      res.status(400).json({ success: false, error: err.message });
      return;
    }
    logger.error('[PLIVO_COMPLIANCE] submission failed', { error: String(err?.message || err) });
    res.status(502).json({ success: false, error: 'The business documents could not be submitted right now. Please try again shortly.' });
  }
});

/**
 * POST /api/v2/numbers/plivo/onboard
 * Automatically creates and maps a Plivo subaccount for the workspace when the customer
 * first initiates Plivo onboarding. Retry-safe & idempotent.
 * Never exposes tokens to the browser.
 */
router.post('/plivo/onboard', requireAuth, requireBusinessCarrierOpen, requireManagedNumbers, requireEditor, requirePaidPlan, sensitiveOperationsLimiter, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      res.status(404).json({ success: false, error: 'User not found' });
      return;
    }

    const plivoService = new PlivoService();
    const subaccount = await plivoService.getOrCreateSubaccount(userId, user.fullName || user.email);

    res.json({
      success: true,
      data: {
        subaccountMapped: true,
        authId: subaccount.authId, // Safe to return subaccount identifier (not secret token)
        message: 'Carrier workspace subaccount ready for number provisioning.',
      },
    });
  } catch (err: any) {
    logger.error('[PLIVO_ONBOARD_ERROR] Failed to map subaccount', { error: err.message });
    res.status(500).json({ success: false, error: 'Your calling account could not be set up right now. Please try again shortly.' });
  }
});

/**
 * GET /api/v2/numbers/plivo/search
 * Browses available Indian local numbers (+91).
 * Gated strictly to Indian local numbers (no US or unsupported toll-free).
 */
router.get('/plivo/search', requireAuth, requireBusinessCarrierOpen, requireManagedNumbers, async (req, res, next) => {
  try {
    const { pattern, region, page = '1', per_page = '15' } = req.query;
    const pageNum = parseInt(page as string, 10) || 1;
    const perPageNum = parseInt(per_page as string, 10) || 15;

    const plivoService = new PlivoService();
    const result = await plivoService.searchIndianNumbers({
      pattern: pattern as string,
      region: region as string,
      page: pageNum,
      per_page: perPageNum,
    });

    res.json({
      success: true,
      data: {
        results: result.items,
        total: result.total,
        page: result.page,
        per_page: result.per_page,
        hasMore: result.hasMore,
        provider: 'plivo',
        country: 'IN',
      },
    });
  } catch (err: any) {
    logger.error('[PLIVO_SEARCH_ROUTE_ERROR]', { error: err.message });
    res.status(502).json({ success: false, error: 'Number search is temporarily unavailable. Please try again shortly.' });
  }
});

/**
 * POST /api/v2/numbers/plivo/claim
 * Claims an Indian local Plivo number as the 1 free bundled number included with plan.
 * Body: { number, region?, agentId? }
 */
router.post('/plivo/claim', requireAuth, requireBusinessCarrierOpen, requireManagedNumbers, requireEditor, requirePaidPlan, sensitiveOperationsLimiter, async (req, res, next) => {
  const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
  const { number, region, agentId } = req.body;

  if (!number) {
    res.status(400).json({ success: false, error: 'Phone number is required.' });
    return;
  }

  // 1. Guard check: number locked
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    res.status(401).json({ success: false, error: 'User not found' });
    return;
  }
  if (user.numberLocked) {
    res.status(403).json({
      success: false,
      error: 'Phone number selection is locked for your account. You have already claimed your 1 free bundled phone number.',
      numberLocked: true,
    });
    return;
  }

  // 2. Plivo rents +91 numbers only against an ACCEPTED business compliance application filed for
  // this customer's own subaccount (Plivo docs). Business customers only; individuals use the other carrier.
  const compliance = await new PlivoComplianceService().acceptedApplication(userId);
  if (!compliance) {
    res.status(403).json({
      success: false,
      code: 'BUSINESS_VERIFICATION_REQUIRED',
      error: 'Business numbers need verified business documents (GST certificate and Certificate of Incorporation or Udyam). Submit them in the business verification panel first.',
      complianceRequired: true,
    });
    return;
  }

  // Take the account's single number slot atomically (two claims at once cannot both win).
  if (!(await reserveNumberSlot(userId))) {
    res.status(403).json({ success: false, code: 'NUMBER_SLOT_TAKEN', error: NUMBER_SLOT_TAKEN_MESSAGE, numberLocked: true });
    return;
  }

  try {
    // 3. Ensure Plivo Subaccount is provisioned
    const plivoService = new PlivoService();
    const subaccount = await plivoService.getOrCreateSubaccount(userId, user.fullName || user.email);

    // 4. Purchase and assign number to subaccount
    const provisioned = await plivoService.purchaseAndAssignNumber({
      userId,
      number,
      subaccountAuthId: subaccount.authId,
      agentId,
      region: region || 'India Local',
      expectedPrice: 450,
      complianceApplicationId: compliance.complianceId,
    });

    await logAuditEvent({
      workspaceOwnerId: userId,
      actorUserId: (req as any).userId,
      action: 'number.purchased',
      targetId: provisioned.id,
      metadata: { provider: 'plivo', phoneNumber: number, subaccountAuthId: subaccount.authId },
    });

    res.json({
      success: true,
      data: {
        message: 'Indian number successfully provisioned and assigned.',
        phoneNumberId: provisioned.id,
        number: provisioned.phoneNumber,
        status: 'Active',
        provider: 'plivo',
        monthlyCost: provisioned.monthlyCost,
        currency: provisioned.currency,
        numberLocked: true,
      },
    });
  } catch (err: any) {
    logger.error('[PLIVO_CLAIM_ERROR]', { error: err.message, stack: err.stack });
    await releaseNumberSlot(userId, 'claim_failed');
    // A short carrier wallet is ours to fix: alert the owner and never ask the customer to retry or pay.
    const rawError = String(err?.message || err);
    const failure = describeClaimFailure(rawError);
    if (failure.code === 'INSUFFICIENT_FUNDS') {
      raiseOwnerClaimAlert(failure, { userId, carrier: 'Plivo', numberRef: String(number), rawError });
      res.status(503).json({ success: false, code: failure.code, error: failure.message, message: failure.message, retryable: false });
      return;
    }
    res.status(500).json({ success: false, error: 'The number could not be set up. Please try again or choose another number.' });
  }
});

export default router;
