/**
 * Claritiy Voice Server — Webhook Routes
 *
 * Endpoints that Vobiz hits during call lifecycle events.
 * These are registered as answer_url, ring_url, and hangup_url
 * when initiating outbound calls.
 */

import { Router } from 'express';
import { CallController } from '../controllers/CallController';
import { verifyVobizWebhook, verifyConnectionVobizWebhook } from '../middleware/vobizWebhook';
import { enforceByocWebhookScope } from '../middleware/byocWebhookScope';
import { verifyPlivoWebhook, verifyConnectionPlivoWebhook } from '../middleware/plivoWebhook';
import { handleRecordingCallback, streamRecording } from '../services/RecordingService';
import { webhookRateLimiter, generalApiLimiter } from '../middleware/rateLimiter';

const router = Router();

/**
 * POST /api/v2/webhooks/vobiz/answer
 *
 * Called when the recipient answers. Returns XML with a <Stream>
 * directive that tells Vobiz to open a bidirectional WebSocket
 * audio stream to our server.
 */
router.post('/vobiz/answer', verifyVobizWebhook, CallController.handleVobizAnswer);

/**
 * POST /api/v2/webhooks/vobiz/status
 *
 * Called on call status transitions: ringing, answered, etc.
 * Updates the call record in the database.
 */
router.post('/vobiz/status', verifyVobizWebhook, CallController.handleVobizStatus);

/**
 * POST /api/v2/webhooks/vobiz/hangup
 *
 * Called when the call is hung up (by either party).
 * Triggers session cleanup and transcript finalization.
 */
router.post('/vobiz/hangup', verifyVobizWebhook, CallController.handleVobizHangup);

/**
 * Customer-owned carrier accounts (bring your own carrier): the same three callbacks, on a path per
 * connection so each is verified with that customer's own token, then scoped to that customer's
 * calls and numbers. URLs are set on the customer's account by CarrierConnectionService. No
 * webhookRateLimiter (100 per 15 min per IP): every callback comes from the carrier's few IPs, so it
 * would cut off live calls under load; the managed routes above skip it for the same reason.
 */
router.post('/vobiz/c/:connectionId/answer', verifyConnectionVobizWebhook, enforceByocWebhookScope, CallController.handleVobizAnswer);
router.post('/vobiz/c/:connectionId/status', verifyConnectionVobizWebhook, enforceByocWebhookScope, CallController.handleVobizStatus);
router.post('/vobiz/c/:connectionId/hangup', verifyConnectionVobizWebhook, enforceByocWebhookScope, CallController.handleVobizHangup);
// The same for a customer's own Plivo account (the application we create asks for POST callbacks).
router.post('/plivo/c/:connectionId/answer', verifyConnectionPlivoWebhook, enforceByocWebhookScope, CallController.handlePlivoAnswer);
router.post('/plivo/c/:connectionId/status', verifyConnectionPlivoWebhook, enforceByocWebhookScope, CallController.handlePlivoStatus);
router.post('/plivo/c/:connectionId/hangup', verifyConnectionPlivoWebhook, enforceByocWebhookScope, CallController.handlePlivoHangup);

/**
 * ─────────────────────────────────────────────
 * PLIVO XML & VOICE APPLICATION WEBHOOKS
 * ─────────────────────────────────────────────
 */

/**
 * ALL /api/v2/webhooks/plivo/answer
 * Returns Plivo XML <Stream> directive with clean WebSocket URL and extraHeaders.
 */
router.all('/plivo/answer', verifyPlivoWebhook, CallController.handlePlivoAnswer);

/**
 * ALL /api/v2/webhooks/plivo/status
 * Plivo call status transitions: ringing, answered, in-progress, etc.
 */
router.all('/plivo/status', verifyPlivoWebhook, CallController.handlePlivoStatus);

/**
 * ALL /api/v2/webhooks/plivo/hangup
 * Plivo call termination: triggers session cleanup, metrics, and transcript finalization.
 */
router.all('/plivo/hangup', verifyPlivoWebhook, CallController.handlePlivoHangup);

/**
 * ALL /api/v2/webhooks/plivo/fallback
 * Plivo fallback route if primary Answer URL encounters network timeout.
 */
router.all('/plivo/fallback', verifyPlivoWebhook, CallController.handlePlivoAnswer);

/**
 * POST /api/v2/webhooks/plivo/compliance
 * Plivo business-KYC review result (submitted -> accepted / rejected). The payload format is not
 * documented, so it is only a trigger: the state is read back from Plivo's Compliance API.
 */
router.post('/plivo/compliance', webhookRateLimiter, verifyPlivoWebhook, async (req, res) => {
  try {
    const { PlivoComplianceService } = await import('../services/PlivoComplianceService');
    const svc = new PlivoComplianceService();
    const complianceId = String((req.body && (req.body.compliance_id || req.body.ComplianceId)) || '');
    const { prisma } = await import('../lib/prisma');
    const app = complianceId ? await prisma.plivoComplianceApplication.findUnique({ where: { complianceId }, select: { userId: true } }) : null;
    if (app) await svc.refresh(app.userId);
    else await svc.refreshPending();
    res.status(200).json({ success: true });
  } catch (err) {
    res.status(200).json({ success: false });
  }
});

/**
 * POST /api/v2/webhooks/recording — carrier posts the finished recording link. Authorised by the
 * per-call HMAC token in the callback URL (see RecordingService).
 */
router.post('/recording', webhookRateLimiter, handleRecordingCallback);

export default router;

/** Public router for /api/v2/recordings — signed, short-lived playback links only. */
export const recordingStreamRouter = Router();
recordingStreamRouter.get('/:callId/stream', generalApiLimiter, streamRecording);
