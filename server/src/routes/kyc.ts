import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth';
import { requireActivePlan } from '../middleware/planValidation';
import { prisma } from '../lib/prisma';
import { isPlatformAccount, kycSummary } from '../utils/kycStatus';
import { logger } from '../utils/logger';
import { checkRequiredKycDocumentsVerified, derivePanCategory, isMockVobizReference, shownKycDocumentStatus } from '../services/KycVerificationService';
import { VobizSubAccountService } from '../services/VobizSubAccountService';
import { verifyVobizWebhook } from '../middleware/vobizWebhook';
import { appUrl, cleanLine, emailConfigured, getEmailCompany, sendCustomerEmail } from '../services/email';
import { logAuditEvent } from '../utils/auditLogger';
import { sensitiveOperationsLimiter } from '../middleware/rateLimiter';
import { NotificationService } from '../services/NotificationService';
import { EncryptionService } from '../utils/EncryptionService';
import { uploadGstCertificateToStorage } from '../utils/kycStorage';
import { env } from '../config/env';
import { isAllowedCorsOrigin } from '../config/cors';

const router = Router();

// ─── Shared KYC API Response Contract & Structural Assertion Guard ──────────
export interface KycSuccessResponse<T = Record<string, unknown>> {
  success: true;
  data: T;
  message?: string;
}

export interface KycErrorResponse {
  success: false;
  error: string;
  code?: string;
  outcome?: string;
  canFallbackHosted?: boolean;
}

export type KycApiResponse<T = Record<string, unknown>> = KycSuccessResponse<T> | KycErrorResponse;

export interface KycDigiLockerInitiateData {
  auth_url: string;
  link: string;
  access_request_id: string;
}

// Structural Response Guard: All KYC success responses MUST nest payloads under "data".
// Throws in development to fail tests/build immediately if a flat shape is returned.
// In production, logs an error and auto-nests so the frontend never gets undefined.
router.use((req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = (body: any) => {
    if (body && typeof body === 'object' && body.success === true && !('data' in body)) {
      const flatPayloadKeys = Object.keys(body).filter((k) => k !== 'success' && k !== 'message');
      if (flatPayloadKeys.length > 0) {
        const errorMsg = `[KYC_CONTRACT_VIOLATION] Route ${req.method} ${req.originalUrl || req.baseUrl + req.path} returned flat payload keys [${flatPayloadKeys.join(', ')}] without nesting inside 'data'.`;
        logger.error(errorMsg);
        if (process.env.NODE_ENV !== 'production') {
          throw new Error(errorMsg);
        }
        const nestedData: Record<string, unknown> = {};
        for (const k of flatPayloadKeys) {
          nestedData[k] = body[k];
        }
        body = {
          success: true,
          data: nestedData,
          ...(body.message ? { message: body.message } : {}),
        };
      }
    }
    return originalJson(body);
  };
  next();
});

// Validation regexes
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/i;
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/i;

/**
 * Where DigiLocker sends the customer back. Only our own site's KYC page: the browser's value is
 * used just for its origin (local, preview and production sites differ), and only when that origin
 * is one of ours (the CORS allowlist, admin console excluded); anything else falls back to the
 * configured site. Never an open redirect through the carrier.
 */
export function digilockerReturnUrl(requested: unknown): string {
  const site = String(env.FRONTEND_URL || 'https://www.claritiy.com').trim().replace(/\/+$/, '');
  const fallback = `${site}/compliance?tab=kyc`;
  if (typeof requested !== 'string' || requested.length > 500) return fallback;
  let url: URL;
  try { url = new URL(requested); } catch { return fallback; }
  if (url.protocol !== 'https:' && !(env.NODE_ENV !== 'production' && url.protocol === 'http:')) return fallback;
  if (!isAllowedCorsOrigin(url.origin, { nodeEnv: env.NODE_ENV, frontendUrl: env.FRONTEND_URL })) return fallback;
  if (url.pathname !== '/compliance' && url.pathname !== '/dashboard/compliance') return fallback;
  return `${url.origin}${url.pathname}?tab=kyc`;
}

export function maskPan(pan?: string | null): string | null {
  if (!pan) return null;
  const p = pan.trim().toUpperCase();
  if (p.length !== 10) return p;
  return `${p.substring(0, 4)}****${p.substring(8)}`;
}

export function maskAadhaar(aadhaar?: string | null): string | null {
  if (!aadhaar) return null;
  const a = aadhaar.replace(/\s+/g, '');
  if (a.length !== 12) return a;
  return `********${a.substring(8)}`;
}

export function maskFullName(name?: string | null): string | null {
  if (!name) return null;
  const parts = name.trim().split(/\s+/);
  return parts.map((p) => (p.length <= 2 ? p : `${p[0]}***${p[p.length - 1]}`)).join(' ');
}

/**
 * Dispatches both an in-app notification and an email notification via Resend when individual document status changes.
 */
export async function notifyUserDocumentStatus(
  userId: string,
  documentType: string,
  status: 'verified' | 'failed' | 'pending',
  reason?: string
) {
  try {
    // Idempotency guard: only send each document status email once per (userId, eventType, documentType)
    const eventType = status === 'verified' ? 'document_approved' : 'action_required';
    const alreadySent = await prisma.kycEmailLog.findFirst({
      where: { userId, eventType, documentId: documentType },
    });
    if (alreadySent) {
      logger.info('KYC Document Notification: email already sent, skipping', {
        userId,
        eventType,
        documentType,
        sentAt: alreadySent.sentAt,
      });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, fullName: true },
    });

    if (!user) return;

    const docLabels: Record<string, string> = {
      pan: 'PAN Card',
      gst: 'GST Certificate',
      aadhaar: 'Aadhaar Card',
    };
    const docName = docLabels[documentType] || documentType.toUpperCase();
    const isVerified = status === 'verified';

    // 1. In-App Notification
    const inAppMessage = isVerified
      ? `🎉 KYC Approved: Your ${docName} has been successfully verified!`
      : `⚠️ KYC Action Required: Your ${docName} verification could not be completed${reason ? ` (${reason})` : ''}. Please re-submit in Settings.`;

    NotificationService.createInAppNotification({
      userId,
      message: inAppMessage,
      isImportant: true,
    });

    if (!user.email) return;

    logger.info('KYC Document Notification: Sending document status email to user', {
      userId,
      email: user.email,
      documentType,
      status,
    });

    // 2. Email Delivery via Resend (non-fatal side effect)
    if (!emailConfigured()) {
      logger.info('[NOTIFICATION] RESEND_API_KEY is not configured, skipping document email dispatch', {
        userId,
        documentType,
        status,
      });
      return;
    }

    try {
      // Optimistic idempotency record BEFORE sending to block concurrent duplicates
      const logRecord = await prisma.kycEmailLog.create({
        data: { userId, eventType, documentId: documentType, resendId: null },
      }).catch(() => null); // ignore unique-constraint race — another process already inserted

      if (!logRecord) {
        logger.info('KYC Document Notification: concurrent duplicate suppressed by DB unique constraint', { userId, eventType, documentType });
        return;
      }

      const company = await getEmailCompany();
      const why = cleanLine(reason, 300);
      const emailResult = await sendCustomerEmail({
        to: user.email,
        subject: isVerified ? `Your ${docName} is verified` : `Action needed: we could not verify your ${docName}`,
        content: isVerified
          ? {
              preheader: `Your ${docName} passed verification.`,
              heading: `${docName} verified`,
              tone: 'success',
              greetingName: user.fullName,
              paragraphs: [
                `Good news: your ${docName} has been verified.`,
                'When all the documents required for your business type are verified, you can activate your phone number. You can see what is still pending in Settings > KYC & Compliance.',
              ],
              details: [{ label: 'Document', value: docName }, { label: 'Status', value: 'Verified' }],
              cta: { label: 'View KYC status', url: appUrl('/dashboard/settings?tab=kyc', company) },
              reason: 'You are receiving this email because you submitted a document for verification on your account.',
            }
          : {
              preheader: `Your ${docName} needs another look before we can verify it.`,
              heading: `We could not verify your ${docName}`,
              tone: 'warning',
              greetingName: user.fullName,
              paragraphs: [
                `We tried to verify your ${docName} but could not complete it.`,
                'Please check that the details match the document exactly (name, number and date of birth or registration date), then upload it again.',
              ],
              details: [{ label: 'Document', value: docName }, { label: 'Reason', value: why || 'The details could not be matched.' }],
              cta: { label: 'Upload again', url: appUrl('/dashboard/settings?tab=kyc', company) },
              note: 'Your documents are used only to verify your business for telephone numbers, as required by Indian telecom rules, and are handled as described in our Privacy Policy.',
              reason: 'You are receiving this email because you submitted a document for verification on your account.',
            },
      });

      if (!emailResult.sent) {
        // Roll back log on Resend-level error so the next attempt can retry
        await prisma.kycEmailLog.delete({ where: { id: logRecord.id } }).catch(() => {});
        logger.warn('KYC Document Notification: Resend returned error delivering email (non-fatal)', {
          userId,
          error: emailResult.error,
          recipient: user.email,
          documentType,
          status,
        });
      } else {
        // Persist the Resend message ID for auditability
        await prisma.kycEmailLog.update({
          where: { id: logRecord.id },
          data: { resendId: emailResult.id ?? null },
        }).catch(() => {});
        logger.info('KYC Document Notification: Status email dispatched via Resend', {
          userId,
          email: user.email,
          emailId: emailResult.id,
        });
      }
    } catch (emailErr) {
      logger.warn('KYC Document Notification: Failed to dispatch Resend email (non-fatal)', {
        userId,
        recipient: user.email,
        error: String(emailErr),
      });
    }
  } catch (err) {
    logger.warn('KYC Document Notification: Error in document notification handler (non-fatal)', {
      userId,
      documentType,
      error: String(err),
    });
  }
}

/**
 * Dispatches both an in-app notification and an email notification via Resend when overall KYC verification status changes.
 */
export async function notifyUserKycStatus(userId: string, status: string, reason?: string) {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, fullName: true }
    });

    if (!user) return;

    const isVerified = status === 'verified';

    const inAppMessage = isVerified
      ? '🎉 KYC Verification Approved: Your account verification with our telephony network is complete! You can now activate and use your phone numbers.'
      : `⚠️ KYC Verification Action Required: Your verification could not be completed${reason ? ` (${reason})` : ''}. Please retry verification in your dashboard.`;

    NotificationService.createInAppNotification({
      userId,
      message: inAppMessage,
      isImportant: true,
    });

    if (!user.email) return;

    // Idempotency guard: only send the status email once per (userId, eventType)
    const eventType = isVerified ? 'kyc_approved' : 'kyc_action_required';
    const alreadySent = await prisma.kycEmailLog.findFirst({
      where: { userId, eventType },
    });
    if (alreadySent) {
      logger.info('KYC Notification: Status email already sent, skipping', {
        userId,
        eventType,
        sentAt: alreadySent.sentAt,
      });
      return;
    }

    logger.info('KYC Notification: Sending status email to user', { userId, email: user.email, status });

    if (!emailConfigured()) {
      logger.info('[NOTIFICATION] RESEND_API_KEY not configured, skipping status email dispatch', { userId, status });
      return;
    }

    try {
      // Optimistic insert before sending to prevent concurrent duplicates
      const logRecord = await prisma.kycEmailLog.create({
        data: { userId, eventType, resendId: null },
      }).catch(() => null);

      if (!logRecord) {
        logger.info('KYC Notification: concurrent duplicate suppressed by DB unique constraint', { userId, eventType });
        return;
      }

      const company = await getEmailCompany();
      const why = cleanLine(reason, 300);
      const emailResult = await sendCustomerEmail({
        to: user.email,
        subject: isVerified ? 'Your business verification is approved' : 'Action needed: complete your business verification',
        content: isVerified
          ? {
              preheader: 'Your verification is complete. You can now activate your phone number.',
              heading: 'Business verification approved',
              tone: 'success',
              greetingName: user.fullName,
              paragraphs: [
                'Your business verification with our telephone network is complete.',
                'You can now activate your phone number and start taking and making calls with your AI agents.',
              ],
              cta: { label: 'Go to your dashboard', url: appUrl('/dashboard', company) },
              reason: 'You are receiving this email because you completed business verification on your account.',
            }
          : {
              preheader: 'Your verification needs your attention before your phone number can be activated.',
              heading: 'Your business verification needs attention',
              tone: 'warning',
              greetingName: user.fullName,
              paragraphs: [
                'We could not complete your business verification, so your phone number cannot be activated yet.',
                'Please review your documents and submit them again. It usually takes only a few minutes.',
              ],
              details: [{ label: 'Reason', value: why || 'Some details could not be verified.' }],
              cta: { label: 'Review verification', url: appUrl('/dashboard/settings?tab=kyc', company) },
              note: 'Your documents are used only to verify your business for telephone numbers, as required by Indian telecom rules, and are handled as described in our Privacy Policy.',
              reason: 'You are receiving this email because you started business verification on your account.',
            },
      });

      if (!emailResult.sent) {
        await prisma.kycEmailLog.delete({ where: { id: logRecord.id } }).catch(() => {});
        logger.warn('KYC Notification: status email not delivered (non-fatal; retried on the next status change)', {
          userId,
          error: emailResult.error
        });
      } else {
        await prisma.kycEmailLog.update({
          where: { id: logRecord.id },
          data: { resendId: emailResult.id ?? null },
        }).catch(() => {});
        logger.info('KYC Notification: Status email dispatched via Resend', {
          userId,
          emailId: emailResult.id
        });
      }
    } catch (emailErr) {
      logger.warn('KYC Notification: Failed to dispatch Resend email (non-fatal)', {
        userId,
        recipient: user.email,
        error: String(emailErr)
      });
    }
  } catch (err) {
    logger.warn('KYC Notification: Error in status notification handler (non-fatal)', { userId, error: String(err) });
  }
}

/**
 * GET /api/v2/kyc/documents
 * Returns every required document for the user's business type and its current status,
 * for the Settings page to render directly.
 */
router.get('/documents', requireAuth, requireActivePlan, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const [docs, { sub: subAccount, summary }, kycResult] = await Promise.all([
      prisma.kycDocument.findMany({ where: { userId } }),
      kycSummaryFor(userId),
      checkRequiredKycDocumentsVerified(userId),
    ]);

    const panDoc = docs.find((d) => d.documentType === 'pan');
    const gstDoc = docs.find((d) => d.documentType === 'gst');
    const aadhaarDoc = docs.find((d) => d.documentType === 'aadhaar');

    const businessType = kycResult.businessType;
    const isFullyVerified = kycResult.verified;
    // The account headline is the carrier's verdict (kycSummary), exactly what the admin console
    // shows; the per-document rows below are the detail. Every KYC submission creates the carrier
    // account first, so "no carrier account" means KYC has not been submitted.
    const overallStatus = summary.status === 'not_started' ? 'not_submitted' : summary.status;

    const documentList = [
      {
        documentType: 'pan',
        label: 'Permanent Account Number (PAN)',
        description: 'Authorized signatory PAN for tax & identity verification',
        required: true,
        status: shownKycDocumentStatus(panDoc),
        panNumber: maskPan(panDoc?.panNumber),
        panType: panDoc?.panType || 'personal',
        fullName: maskFullName(panDoc?.fullName),
        failureReason: panDoc?.failureReason || null,
        verifiedAt: panDoc?.verifiedAt || null,
        updatedAt: panDoc?.updatedAt || null,
      },
      {
        documentType: 'gst',
        label: 'GST Certificate (GSTIN)',
        description: 'GST registration certificate PDF/image for commercial telephony',
        required: businessType === 'company',
        status: shownKycDocumentStatus(gstDoc),
        gstin: gstDoc?.gstin || null,
        gstCertUrl: gstDoc?.gstCertUrl || null,
        failureReason: gstDoc?.failureReason || null,
        verifiedAt: gstDoc?.verifiedAt || null,
        updatedAt: gstDoc?.updatedAt || null,
      },
      {
        documentType: 'aadhaar',
        label: 'Aadhaar Verification (DigiLocker)',
        description: 'Instant UIDAI identity verification via DigiLocker OTP authorization',
        required: businessType === 'individual',
        status: shownKycDocumentStatus(aadhaarDoc),
        vobizReference: aadhaarDoc?.vobizReference || null,
        failureReason: aadhaarDoc?.failureReason || null,
        verifiedAt: aadhaarDoc?.verifiedAt || null,
        updatedAt: aadhaarDoc?.updatedAt || null,
      },
    ];

    res.json({
      success: true,
      data: {
        businessType,
        overallStatus,
        kycSource: summary.source,
        kycCallsBlocked: summary.callsBlocked,
        isFullyVerified,
        // Whether a carrier account exists; its ID is never sent to customers (resale sweep 2026-12-03).
        hasCarrierAccount: Boolean(subAccount?.authId),
        documents: documentList,
      },
    });
  } catch (err) {
    logger.error('KYC: failed to get documents', { error: String(err) });
    next(err);
  }
});

/**
 * POST /api/v2/kyc/verify-document
 * Body: { documentType: 'pan' | 'gst', panNumber?, fullName?, dob?, gstin?, gstCertFile?, gstCertName? }
 * Calls Vobiz's per-document verification API server-to-server using the sub-account's own SA_ credentials.
 * NEVER uses the master MA_ credentials.
 * Fails closed on any provider error. Idempotent on (userId, documentType).
 */
router.post('/verify-document', requireAuth, requireRole(['admin']), requireActivePlan, sensitiveOperationsLimiter, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const {
      documentType,
      panNumber,
      panType,
      fullName,
      dob,
      gstin,
      gstCertFile,
      gstCertName,
    } = req.body;

    if (documentType === 'aadhaar') {
      res.status(400).json({
        success: false,
        error: 'Aadhaar verification must be initiated via DigiLocker (POST /api/v2/kyc/digilocker/initiate).',
      });
      return;
    }

    if (!documentType || (documentType !== 'pan' && documentType !== 'gst')) {
      res.status(400).json({ success: false, error: 'Invalid documentType. Must be "pan" or "gst".' });
      return;
    }

    // 1. Validate inputs per document type
    if (documentType === 'pan') {
      if (!panNumber || !PAN_REGEX.test(panNumber.trim())) {
        res.status(400).json({
          success: false,
          error: 'Invalid PAN number format. Must be 10 alphanumeric characters (e.g., ABCDE1234F).',
        });
        return;
      }
      if (!fullName || fullName.trim().length < 2) {
        res.status(400).json({ success: false, error: 'Full name / Entity name is required as per PAN card.' });
        return;
      }

      // 1b. Statutory PAN 4th-character category derivation & client mismatch rejection
      const cleanPan = panNumber.trim().toUpperCase();
      const derivedCategory = derivePanCategory(cleanPan);
      const clientPanType = panType ? String(panType).toLowerCase().trim() : null;

      if (clientPanType && (clientPanType === 'company' || clientPanType === 'corporate') && derivedCategory === 'personal') {
        logger.warn('[FRAUD_SIGNAL][PAN_CATEGORY_MISMATCH] Individual PAN submitted with company declaration', {
          userId,
          subAuthId: (req as any).effectiveWorkspaceId || (req as any).userId,
          panMasked: maskPan(cleanPan),
          clientPanType,
          derivedCategory,
        });
        res.status(400).json({
          success: false,
          code: 'PAN_CATEGORY_MISMATCH',
          error: 'PAN classification mismatch: The submitted PAN is registered to an Individual (4th character "P"). It cannot be declared as a Company PAN. Please select Individual PAN and complete Aadhaar verification.',
          derivedCategory,
        });
        return;
      }

      if (clientPanType && (clientPanType === 'personal' || clientPanType === 'individual') && derivedCategory === 'company') {
        logger.warn('[FRAUD_SIGNAL][PAN_CATEGORY_MISMATCH] Company PAN submitted with individual declaration', {
          userId,
          subAuthId: (req as any).effectiveWorkspaceId || (req as any).userId,
          panMasked: maskPan(cleanPan),
          clientPanType,
          derivedCategory,
        });
        res.status(400).json({
          success: false,
          code: 'PAN_CATEGORY_MISMATCH',
          error: `PAN classification mismatch: The submitted PAN is registered to a business entity/company (4th character "${cleanPan.charAt(3)}"). It cannot be declared as an Individual PAN. Please select Company PAN and provide your GSTIN.`,
          derivedCategory,
        });
        return;
      }
    }

    let resolvedGstCertUrl: string | undefined;

    if (documentType === 'gst') {
      if (!gstin || !GSTIN_REGEX.test(gstin.trim())) {
        res.status(400).json({
          success: false,
          error: 'Invalid GSTIN format. Must be a 15-character valid GST number.',
        });
        return;
      }
      if (!gstCertFile) {
        // Check if an existing certificate was already uploaded
        const existingDoc = await prisma.kycDocument.findUnique({
          where: { userId_documentType: { userId, documentType: 'gst' } },
        });
        if (!existingDoc?.gstCertUrl) {
          res.status(400).json({
            success: false,
            error: 'GST certificate document file is required. Please upload your GST certificate PDF or image.',
          });
          return;
        }
        resolvedGstCertUrl = existingDoc.gstCertUrl;
      } else {
        // Upload GST certificate to Supabase Storage (never local disk)
        resolvedGstCertUrl = await uploadGstCertificateToStorage(userId, gstCertFile, gstCertName);
      }
    }

    // 2. Fetch or create sub-account for the user
    const subAccountService = new VobizSubAccountService();
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    const subAccount = await subAccountService.getOrCreateSubAccount(userId, user?.email || undefined);

    if (!subAccount || !subAccount.authId) {
      res.status(502).json({
        success: false,
        error: 'Failed to access telephony sub-account. Please contact support.',
      });
      return;
    }

    // 3. Verify sub-account token decryption health — alert admin and return 503 if failed
    const subAuthId = subAccount.authId;
    let decryptedSubAuthToken = '';
    try {
      const { plaintext, needsMigration } = EncryptionService.decryptWithMetadata(subAccount.authToken);
      decryptedSubAuthToken = plaintext;
      if (needsMigration) {
        const reEncrypted = EncryptionService.encrypt(plaintext);
        prisma.vobizSubAccount.update({
          where: { id: subAccount.id },
          data: { authToken: reEncrypted },
        }).catch((err) => logger.warn('KYC: lazy token migration warning', { error: String(err) }));
      }
    } catch (decryptErr) {
      logger.error('[ADMIN_ALERT][CRYPTO_FAILURE] KYC: Failed to decrypt sub-account auth token', {
        userId,
        subAuthId,
        error: decryptErr instanceof Error ? decryptErr.message : String(decryptErr),
      });
      res.status(503).json({
        success: false,
        outcome: 'error',
        canFallbackHosted: true,
        error: 'Verification is temporarily unavailable, please try again shortly',
      });
      return;
    }

    let verificationResultStatus: 'verified' | 'failed' | 'pending' = 'pending';
    let vobizReference: string | null = null;
    let failureReason: string | null = null;

    const isMock = subAuthId.startsWith('SA_MOCK_') || (env.VOBIZ_AUTH_ID || '').includes('placeholder');

    if (isMock) {
      if (process.env.NODE_ENV === 'production') {
        logger.error('[CRITICAL_SECURITY_ALERT] Mock KYC verification path invoked in production! Failing closed.', {
          userId,
          subAuthId,
          documentType,
        });
        res.status(503).json({
          success: false,
          outcome: 'error',
          canFallbackHosted: true,
          error: 'Live verification required. Mock verification is disabled in production.',
        });
        return;
      }

      logger.warn('[MOCK_MODE_ALERT] Document verification attempted in mock mode. Documents cannot be rubber-stamped as verified without government check.', {
        userId,
        subAuthId,
        documentType,
      });
      verificationResultStatus = 'failed';
      failureReason = 'Live government verification required. Cannot verify document under mock/simulated credentials.';
      vobizReference = `mock_${documentType}_${Date.now()}`;
    } else {
      // Live server-to-server call to documented Vobiz KYC API
      const baseUrl = (env.VOBIZ_API_URL || 'https://api.vobiz.ai').replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
      const masterAuthId = env.VOBIZ_AUTH_ID;
      const masterAuthToken = env.VOBIZ_AUTH_TOKEN;

      if (!masterAuthId || !masterAuthToken || masterAuthId.includes('placeholder')) {
        logger.error('[ADMIN_ALERT][VOBIZ_CONFIG_ERROR] Missing VOBIZ_AUTH_ID or VOBIZ_AUTH_TOKEN in production environment');
        res.status(503).json({
          success: false,
          outcome: 'error',
          canFallbackHosted: true,
          error: 'Verification service is temporarily unavailable, please try again shortly',
        });
        return;
      }

      const masterHeaders = {
        'Content-Type': 'application/json',
        'X-Auth-ID': masterAuthId,
        'X-Auth-Token': masterAuthToken,
      };

      try {
        let vobizRes: Response;
        if (documentType === 'pan') {
          const vobizUrl = `${baseUrl}/api/v1/sub-accounts/${subAuthId}/kyc/verify-pan`;
          vobizRes = await fetch(vobizUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Auth-ID': subAuthId,
              'X-Auth-Token': decryptedSubAuthToken,
            },
            body: JSON.stringify({ pan: (panNumber || '').trim().toUpperCase() }),
          });

          if (vobizRes.status === 401) {
            // Fallback to parent master credentials if sub-account auth token rejected
            vobizRes = await fetch(vobizUrl, {
              method: 'POST',
              headers: masterHeaders,
              body: JSON.stringify({ pan: (panNumber || '').trim().toUpperCase() }),
            });
          }
        } else {
          const vobizUrl = `${baseUrl}/api/v1/sub-accounts/${subAuthId}/kyc/verify-gst`;
          vobizRes = await fetch(vobizUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Auth-ID': subAuthId,
              'X-Auth-Token': decryptedSubAuthToken,
            },
            body: JSON.stringify({ gstin: (gstin || '').trim().toUpperCase() }),
          });

          if (vobizRes.status === 401) {
            // Fallback to parent master credentials if sub-account auth token rejected
            vobizRes = await fetch(vobizUrl, {
              method: 'POST',
              headers: masterHeaders,
              body: JSON.stringify({ gstin: (gstin || '').trim().toUpperCase() }),
            });
          }
        }

        if (vobizRes.ok) {
          const resData = (await vobizRes.json()) as any;
          const status = (resData.status || '').toLowerCase();
          if (status === 'verified' || resData.verified === true) {
            // Only a real carrier reference makes a document "verified" (audit #7): a made-up
            // reference showed "Verified" while the number gate (correctly) refused it. Without
            // one, the document stays pending until the carrier's live KYC status confirms it.
            const carrierRef = resData.api_id || resData.reference || resData.id || null;
            if (carrierRef && !isMockVobizReference(String(carrierRef))) {
              verificationResultStatus = 'verified';
              vobizReference = String(carrierRef);
            } else {
              verificationResultStatus = 'pending';
              vobizReference = null;
              logger.warn('KYC: carrier reported a document verified without a usable reference; kept pending', { subAuthId, documentType });
            }
          } else if (status === 'failed' || status === 'rejected' || resData.verified === false) {
            verificationResultStatus = 'failed';
            failureReason = resData.message || resData.reason || 'Document verification rejected: details did not match official records.';
          } else {
            verificationResultStatus = 'pending';
            vobizReference = resData.api_id || resData.reference || null;
          }
        } else {
          const errText = await vobizRes.text();
          logger.error('[ADMIN_ALERT][VOBIZ_PROVIDER_ERROR] KYC: Vobiz document verification provider error', {
            subAuthId,
            documentType,
            status: vobizRes.status,
            errText: errText.substring(0, 300),
          });

          res.status(502).json({
            success: false,
            outcome: 'error',
            canFallbackHosted: true,
            error: 'Verification provider is temporarily unavailable. Please try again shortly or continue with carrier hosted verification.',
          });
          return;
        }
      } catch (callErr: any) {
        logger.error('[ADMIN_ALERT][VOBIZ_PROVIDER_ERROR] KYC: Network error calling Vobiz document verification', {
          error: String(callErr?.message || callErr),
        });

        res.status(502).json({
          success: false,
          outcome: 'error',
          canFallbackHosted: true,
          error: 'Network error contacting verification provider. Please try again shortly or continue with carrier hosted verification.',
        });
        return;
      }
    }

    // 4. Idempotent database write to KycDocument (upsert on [userId, documentType])
    const cleanPan = panNumber ? panNumber.trim().toUpperCase() : undefined;
    const cleanPanType = cleanPan ? derivePanCategory(cleanPan) : (panType ? String(panType).toLowerCase() : 'personal');
    const cleanName = fullName ? fullName.trim() : undefined;
    const cleanDob = dob ? dob.trim() : undefined;
    const cleanGstin = gstin ? gstin.trim().toUpperCase() : undefined;

    const savedDoc = await prisma.kycDocument.upsert({
      where: {
        userId_documentType: { userId, documentType },
      },
      create: {
        userId,
        documentType,
        status: verificationResultStatus,
        panNumber: cleanPan ? maskPan(cleanPan) : undefined,
        panType: cleanPanType,
        fullName: cleanName ? maskFullName(cleanName) : undefined,
        dob: cleanDob,
        gstin: cleanGstin,
        gstCertUrl: resolvedGstCertUrl,
        vobizReference,
        failureReason,
        verifiedAt: verificationResultStatus === 'verified' ? new Date() : null,
      },
      update: {
        status: verificationResultStatus,
        ...(cleanPan && { panNumber: maskPan(cleanPan) }),
        ...(cleanPanType && { panType: cleanPanType }),
        ...(cleanName && { fullName: maskFullName(cleanName) }),
        ...(cleanDob && { dob: cleanDob }),
        ...(cleanGstin && { gstin: cleanGstin }),
        ...(resolvedGstCertUrl && { gstCertUrl: resolvedGstCertUrl }),
        vobizReference,
        failureReason,
        verifiedAt: verificationResultStatus === 'verified' ? new Date() : null,
      },
    });

    // 5. Audit Logging on status change
    await logAuditEvent({
      workspaceOwnerId: userId,
      actorUserId: userId,
      action: verificationResultStatus === 'verified' ? 'kyc.document_verified' : verificationResultStatus === 'pending' ? 'kyc.document_pending' : 'kyc.document_rejected',
      targetId: savedDoc.id,
      metadata: {
        documentType,
        status: verificationResultStatus,
        vobizReference,
        failureReason,
      },
    });

    // 6. Resend email notification
    if (verificationResultStatus !== 'pending') { // pending is not a failure: no "re-submit" notice
      await notifyUserDocumentStatus(userId, documentType, verificationResultStatus, failureReason || undefined);
    }

    // 7. A verified document never approves the account by itself (no approval email before the
    // carrier approves): the single KYC writer reads the carrier's account verdict now; the 5-minute
    // job picks up a later approval.
    if (verificationResultStatus === 'verified') {
      if (documentType === 'pan' && subAccount?.id) {
        await prisma.vobizSubAccount.update({
          where: { id: subAccount.id },
          data: { businessType: cleanPanType === 'company' ? 'company' : 'individual' },
        }).catch((err) => logger.warn('KYC: failed to sync subAccount.businessType', { error: String(err) }));
      }
      await new VobizSubAccountService().refreshKyc(userId, 'kyc_document_verified')
        .catch((err: any) => logger.warn('KYC: carrier check after a verified document failed; the 5-minute job retries', { error: String(err?.message || err) }));
    }

    res.json({
      success: true,
      data: {
        id: savedDoc.id,
        documentType: savedDoc.documentType,
        status: savedDoc.status,
        failureReason: savedDoc.failureReason,
        verifiedAt: savedDoc.verifiedAt,
        gstCertUrl: savedDoc.gstCertUrl,
      },
    });
  } catch (err) {
    logger.error('KYC: verify-document error', { error: String(err) });
    next(err);
  }
});

/**
 * POST /api/v2/kyc/digilocker/initiate (and alias /aadhaar/initiate)
 * Starts a DigiLocker-based Aadhaar verification session with Vobiz.
 * IMPORTANT: Authenticates using parent MASTER account credentials (X-Auth-ID: VOBIZ_AUTH_ID, X-Auth-Token: VOBIZ_AUTH_TOKEN).
 * Sub-account SA_ id is only in the path parameter.
 */
router.post(['/digilocker/initiate', '/aadhaar/initiate'], requireAuth, requireRole(['admin']), requireActivePlan, sensitiveOperationsLimiter, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const subAccountService = new VobizSubAccountService();
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    const subAccount = await subAccountService.getOrCreateSubAccount(userId, user?.email || undefined);
    const subAuthId = subAccount.authId;
    const isMock = subAuthId.startsWith('SA_MOCK_') || !env.VOBIZ_AUTH_ID || env.VOBIZ_AUTH_ID === 'MA_PLACEHOLDER' || env.VOBIZ_AUTH_ID.includes('placeholder');

    if (isMock) {
      if (process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production') {
        logger.error('[CRITICAL_SECURITY_ALERT] Mock DigiLocker initiate invoked in production! Failing closed.', { userId, subAuthId, hasVobizAuthId: Boolean(env.VOBIZ_AUTH_ID) });
        res.status(503).json({ success: false, error: 'Live DigiLocker verification required. Mock mode is disabled in production.' });
        return;
      }
      const mockAccessRequestId = `AR_MOCK_${Date.now()}`;
      res.json({
        success: true,
        data: {
          auth_url: `https://claritiy.com/compliance?tab=kyc&mock_dl=${mockAccessRequestId}`,
          link: `https://claritiy.com/compliance?tab=kyc&mock_dl=${mockAccessRequestId}`,
          access_request_id: mockAccessRequestId,
        },
        message: 'Open the link to authenticate via DigiLocker. Complete Aadhaar OTP verification.',
      });
      return;
    }

    const baseUrl = (env.VOBIZ_API_URL || 'https://api.vobiz.ai').replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
    const masterAuthId = env.VOBIZ_AUTH_ID;
    const masterAuthToken = env.VOBIZ_AUTH_TOKEN;

    if (!masterAuthId || !masterAuthToken || masterAuthId.includes('placeholder')) {
      res.status(503).json({
        success: false,
        error: 'Verification service is temporarily unavailable, please try again shortly',
      });
      return;
    }

    const vobizUrl = `${baseUrl}/api/v1/sub-accounts/${subAuthId}/kyc/digilocker/initiate`;
    const vobizRes = await fetch(vobizUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Auth-ID': masterAuthId,
        'X-Auth-Token': masterAuthToken,
      },
      body: JSON.stringify({
        redirect_url: digilockerReturnUrl(req.body?.redirect_url),
      }),
    });

    if (vobizRes.ok) {
      const data = (await vobizRes.json()) as any;
      const accessRequestId = data.access_request_id || data.api_id;
      const authUrl = data.auth_url || data.link;

      // Upsert pending Aadhaar document
      await prisma.kycDocument.upsert({
        where: {
          userId_documentType: { userId, documentType: 'aadhaar' },
        },
        create: {
          userId,
          documentType: 'aadhaar',
          status: 'pending',
          vobizReference: accessRequestId,
        },
        update: {
          status: 'pending',
          vobizReference: accessRequestId,
        },
      });

      res.json({
        success: true,
        data: {
          auth_url: authUrl,
          link: authUrl,
          access_request_id: accessRequestId,
        },
        message: data.message || 'Open the link to authenticate via DigiLocker. Complete Aadhaar OTP verification.',
      });
    } else {
      const errText = await vobizRes.text();
      logger.error('KYC: DigiLocker initiate provider error', { status: vobizRes.status, errText: errText.substring(0, 300) });
      res.status(502).json({
        success: false,
        error: 'DigiLocker service is temporarily unavailable. Please try again shortly or use hosted verification.',
      });
    }
  } catch (err) {
    logger.error('KYC: digilocker/initiate error', { error: String(err) });
    next(err);
  }
});

/**
 * POST /api/v2/kyc/digilocker/verify (and alias /verify-aadhaar)
 * Verifies DigiLocker consent using access_request_id.
 * IMPORTANT: Authenticates using parent MASTER account credentials (X-Auth-ID: VOBIZ_AUTH_ID, X-Auth-Token: VOBIZ_AUTH_TOKEN).
 * Sub-account SA_ id is only in the path parameter.
 * Strictly NEVER stores raw Aadhaar number or document image.
 * Shows status plainly without assuming a failure reason exists for Aadhaar.
 */
router.post(['/digilocker/verify', '/verify-aadhaar'], requireAuth, requireRole(['admin']), requireActivePlan, sensitiveOperationsLimiter, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const { access_request_id } = req.body || {};
    if (!access_request_id || typeof access_request_id !== 'string' || access_request_id.length > 128) {
      res.status(400).json({ success: false, error: 'access_request_id is required for DigiLocker consent verification.' });
      return;
    }

    const subAccountService = new VobizSubAccountService();
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    const subAccount = await subAccountService.getOrCreateSubAccount(userId, user?.email || undefined);
    const subAuthId = subAccount.authId;
    const isMock = subAuthId.startsWith('SA_MOCK_') || !env.VOBIZ_AUTH_ID || env.VOBIZ_AUTH_ID === 'MA_PLACEHOLDER' || env.VOBIZ_AUTH_ID.includes('placeholder');

    let verificationResultStatus: 'verified' | 'failed' | 'pending' = 'pending';

    if (isMock) {
      if (process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production') {
        logger.error('[CRITICAL_SECURITY_ALERT] Mock Aadhaar verify invoked in production! Failing closed.', { userId, subAuthId, hasVobizAuthId: Boolean(env.VOBIZ_AUTH_ID) });
        res.status(503).json({ success: false, error: 'Live DigiLocker verification required. Mock mode is disabled in production.' });
        return;
      }
      logger.warn('[MOCK_MODE_WARNING] Aadhaar verify running in mock dev mode. Cannot rubber-stamp as verified.', { userId, access_request_id });
      verificationResultStatus = 'failed';
    } else {
      const baseUrl = (env.VOBIZ_API_URL || 'https://api.vobiz.ai').replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
      const masterAuthId = env.VOBIZ_AUTH_ID;
      const masterAuthToken = env.VOBIZ_AUTH_TOKEN;

      if (!masterAuthId || !masterAuthToken || masterAuthId.includes('placeholder')) {
        res.status(503).json({
          success: false,
          outcome: 'error',
          canFallbackHosted: true,
          error: 'Verification service is temporarily unavailable, please try again shortly',
        });
        return;
      }

      // Only the session this account started (stored by /digilocker/initiate) can be confirmed:
      // an id typed into the request, or one from an older session, is refused before the carrier.
      const started = await prisma.kycDocument.findUnique({
        where: { userId_documentType: { userId, documentType: 'aadhaar' } },
        select: { vobizReference: true },
      });
      if (!started?.vobizReference || started.vobizReference !== access_request_id) {
        logger.warn('KYC: DigiLocker verify for a session this account did not start (or an older one)', { userId, subAuthId });
        res.status(400).json({
          success: false,
          outcome: 'error',
          code: 'DIGILOCKER_SESSION_MISMATCH',
          error: 'This DigiLocker session is not your latest one. Click "Start DigiLocker Verification" and complete it again.',
        });
        return;
      }

      const vobizUrl = `${baseUrl}/api/v1/sub-accounts/${subAuthId}/kyc/digilocker/verify`;

      try {
        const vobizRes = await fetch(vobizUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-ID': masterAuthId,
            'X-Auth-Token': masterAuthToken,
          },
          body: JSON.stringify({ access_request_id }),
        });

        if (vobizRes.ok) {
          const resData = (await vobizRes.json()) as any;
          const status = (resData.status || '').toLowerCase();
          if (status === 'verified' || resData.verified === true) {
            verificationResultStatus = 'verified';
          } else if (status === 'failed' || status === 'rejected') {
            verificationResultStatus = 'failed';
          } else {
            verificationResultStatus = 'pending';
          }
        } else {
          const errText = await vobizRes.text();
          logger.warn('KYC: DigiLocker verify returned non-200', {
            subAuthId,
            status: vobizRes.status,
            errText: errText.substring(0, 300),
          });
          verificationResultStatus = 'failed';
        }
      } catch (err: any) {
        logger.error('[ADMIN_ALERT][VOBIZ_PROVIDER_ERROR] KYC: DigiLocker network error', { error: String(err) });
        res.status(502).json({
          success: false,
          outcome: 'error',
          canFallbackHosted: true,
          error: 'Network error communicating with DigiLocker gateway. Please try again shortly.',
        });
        return;
      }
    }

    // Upsert into KycDocument — NO raw Aadhaar stored, no guessed failure reason for Aadhaar
    const savedDoc = await prisma.kycDocument.upsert({
      where: {
        userId_documentType: { userId, documentType: 'aadhaar' },
      },
      create: {
        userId,
        documentType: 'aadhaar',
        status: verificationResultStatus,
        vobizReference: access_request_id,
        failureReason: null,
        verifiedAt: verificationResultStatus === 'verified' ? new Date() : null,
      },
      update: {
        status: verificationResultStatus,
        vobizReference: access_request_id,
        failureReason: null,
        verifiedAt: verificationResultStatus === 'verified' ? new Date() : null,
      },
    });

    await logAuditEvent({
      workspaceOwnerId: userId,
      actorUserId: userId,
      action: verificationResultStatus === 'verified' ? 'kyc.document_verified' : 'kyc.document_rejected',
      targetId: savedDoc.id,
      metadata: {
        documentType: 'aadhaar',
        status: verificationResultStatus,
        vobizReference: access_request_id,
      },
    });

    await notifyUserDocumentStatus(userId, 'aadhaar', verificationResultStatus);

    if (verificationResultStatus === 'verified') {
      await new VobizSubAccountService().refreshKyc(userId, 'kyc_document_verified')
        .catch((err: any) => logger.warn('KYC: carrier check after a verified document failed; the 5-minute job retries', { error: String(err?.message || err) }));
    }

    res.json({
      success: true,
      data: {
        verification_type: 'aadhaar',
        status: savedDoc.status,
        source: 'digilocker',
        access_request_id,
        verifiedAt: savedDoc.verifiedAt,
      },
    });
  } catch (err) {
    logger.error('KYC: verify-aadhaar error', { error: String(err) });
    next(err);
  }
});

/**
 * Body of Vobiz's hosted KYC session (docs sub-accounts/kyc/kyc-session, read 2026-12-05).
 * webhook_url: "Omit it and no callbacks are sent." It was omitted, so Vobiz never told us when a
 * customer finished (kyc.completed / kyc.failed) and the page stayed "pending" until the 5-minute
 * poll. Vobiz requires an https endpoint, so it is sent only when PUBLIC_URL is https.
 */
export function hostedKycSessionBody(subAuthId: string) {
  const publicUrl = String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return {
    account_auth_id: subAuthId,
    flow_type: 'redirect',
    redirect_url: `${env.FRONTEND_URL || 'https://www.claritiy.com'}/dashboard/compliance`,
    ...(/^https:\/\//i.test(publicUrl) ? { webhook_url: `${publicUrl}/api/v2/kyc/webhook/vobiz` } : {}),
  };
}

/**
 * Hosted verification on the carrier's secure page (also the fallback when a document check errors).
 * POST /api/v2/kyc/initiate-session
 */
router.post(['/initiate-session', '/start'], requireAuth, requireRole(['admin']), requireActivePlan, sensitiveOperationsLimiter, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const subAccountService = new VobizSubAccountService();
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    const subAccount = await subAccountService.getOrCreateSubAccount(userId, user?.email || undefined);

    // Only a hosted verification session from the carrier is a usable link. The old fallback (the
    // carrier's own console) needs a carrier login our customers do not have and showed the
    // carrier's name (audit #95), so without a session the customer is asked to try again.
    let redirectUrl: string | null = null;

    const baseUrl = (env.VOBIZ_API_URL || 'https://api.vobiz.ai').replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
    const masterAuthId = env.VOBIZ_AUTH_ID;
    const masterAuthToken = env.VOBIZ_AUTH_TOKEN;

    if (masterAuthId && masterAuthToken && !masterAuthId.includes('placeholder')) {
      try {
        const sessionUrl = `${baseUrl}/api/v1/sub-accounts/${subAccount.authId}/kyc-sessions`;
        const sessionRes = await fetch(sessionUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-ID': masterAuthId,
            'X-Auth-Token': masterAuthToken,
          },
          body: JSON.stringify(hostedKycSessionBody(subAccount.authId)),
        });

        if (sessionRes.ok) {
          const sessionData = (await sessionRes.json()) as any;
          if (sessionData.widget_url) {
            redirectUrl = sessionData.widget_url;
            logger.info('KYC: successfully obtained Vobiz hosted KYC widget URL', {
              userId,
              subAuthId: subAccount.authId,
              sessionId: sessionData.session_id,
            });
          }
        } else {
          logger.warn('KYC: Vobiz kyc-sessions returned non-200, falling back to console link', {
            status: sessionRes.status,
            subAuthId: subAccount.authId,
          });
        }
      } catch (sessionErr) {
        logger.warn('KYC: error contacting Vobiz kyc-sessions, falling back to console link', {
          error: String(sessionErr),
        });
      }
    }

    if (!redirectUrl) {
      res.status(503).json({
        success: false,
        error: 'Hosted verification is temporarily unavailable. Please try again in a few minutes, or verify your documents on this page.',
      });
      return;
    }

    logger.info('KYC: Initiated Vobiz Hosted KYC Session flow', { userId, subAuthId: subAccount.authId });

    await logAuditEvent({
      workspaceOwnerId: (req as any).effectiveWorkspaceId || userId,
      actorUserId: userId,
      action: 'kyc.initiated',
      targetId: subAccount.authId,
      metadata: { status: 'pending', hostedFallback: true },
    });

    res.json({
      success: true,
      data: {
        redirectUrl,
        hasCarrierAccount: true,
        confirmationMessage: "Your KYC verification is being processed. Complete the verification steps on the hosted portal.",
        status: "pending",
      },
    });
  } catch (err) {
    logger.error('KYC: failed to initiate hosted session', { error: String(err) });
    next(err);
  }
});



/**
 * POST /api/v2/kyc/webhook/vobiz
 */
router.post('/webhook/vobiz', verifyVobizWebhook, async (req, res) => {
  try {
    // Documented KYC events (kyc.initiated/submitted/completed/failed/session_expired/session_revoked)
    // name the sub-account in account_auth_id; older payloads used sub_account_auth_id / phoneNumber.
    const body = req.body || {};
    const authId = body.account_auth_id || body.data?.account_auth_id || body.sub_account_auth_id;
    logger.info('KYC Webhook: received from Vobiz', { event: body.event || body.event_type, authId, phoneNumber: body.phoneNumber });

    let subAccount = authId ? await prisma.vobizSubAccount.findFirst({ where: { authId: String(authId) } }) : null;
    if (!subAccount && body.phoneNumber) {
      const phoneRec = await prisma.phoneNumber.findUnique({ where: { phoneNumber: String(body.phoneNumber) } });
      if (phoneRec) subAccount = await prisma.vobizSubAccount.findUnique({ where: { userId: phoneRec.userId } });
    }

    if (subAccount) {
      // The body is only a trigger: the verdict is read back from Vobiz's documented status endpoint
      // by the single KYC writer (stores, mirrors to numbers, activates, audits, notifies).
      const { VobizSubAccountService } = await import('../services/VobizSubAccountService');
      const applied = await new VobizSubAccountService().refreshKyc(subAccount.userId, 'kyc_webhook');
      if (!applied) logger.warn('KYC Webhook: could not confirm the status with Vobiz; state unchanged (next poll will retry)', { subAuthId: subAccount.authId });
    }

    res.json({ success: true, message: 'KYC status processed successfully' });
  } catch (err) {
    // Vobiz retries non-2xx deliveries, but a retry repeats the same signed body, which the replay
    // guard refuses, so an error answer only lost the event. The event is a trigger: the status
    // job re-reads Vobiz within 5 minutes, so the delivery is acknowledged and the error logged.
    logger.error('KYC Webhook: could not apply now; the KYC status job re-checks within 5 minutes', { error: String(err) });
    res.json({ success: true, message: 'Received; status will be re-checked' });
  }
});

/** The one KYC summary for a workspace (the admin console reads the same kycSummary). */
async function kycSummaryFor(userId: string) {
  const [sub, user] = await Promise.all([
    prisma.vobizSubAccount.findUnique({ where: { userId } }),
    prisma.user.findUnique({ where: { id: userId }, select: { email: true, accountType: true } }),
  ]);
  return { sub, summary: kycSummary(sub, isPlatformAccount(user)) };
}

/**
 * GET /api/v2/kyc/status
 * Refreshes the KYC from the carrier through the single writer (VobizSubAccountService.refreshKyc)
 * and answers with the single reader (kycSummary) the admin console uses too, so the customer and
 * the admin console always show the same state. When the carrier does not answer, the last stored
 * state is shown (live: false) — never a guess.
 */
router.get('/status', requireAuth, requireActivePlan, async (req, res, next) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    const initial = await kycSummaryFor(userId);
    if (!initial.sub && initial.summary.source !== 'company') {
      // Normal before KYC starts (no carrier account yet), not an error; /documents gives the headline.
      res.json({ success: true, data: { provisioned: false, kycStatus: 'none', isVerified: false, kycCallsBlocked: true } });
      return;
    }
    const refreshed = await new VobizSubAccountService().refreshKyc(userId, 'kyc_page').catch((err: any) => {
      logger.warn('KYC: carrier refresh failed; showing the stored state', { error: String(err?.message || err) });
      return null;
    });
    const { sub, summary } = await kycSummaryFor(userId);
    res.json({
      success: true,
      data: {
        hasCarrierAccount: Boolean(sub?.authId),
        overallStatus: summary.status,
        kycStatus: summary.status,
        isVerified: summary.status === 'verified',
        kycCallsBlocked: summary.callsBlocked,
        businessType: summary.businessType,
        verifications: summary.verifications,
        source: summary.source,
        checkedAt: summary.checkedAt,
        live: Boolean(refreshed),
        ...(summary.simulated ? { isMock: true } : {}),
      },
    });
  } catch (err) {
    logger.error('KYC: GET /status error', { error: String(err) });
    next(err);
  }
});

export default router;
