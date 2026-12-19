/**
 * /api/v2/carrier-connections — bring your own carrier (Vobiz first).
 * The customer connects their OWN carrier account (they do KYC, buy numbers and pay telephony with
 * the carrier), then links its numbers to their agents. Design: docs/BYOC_VOBIZ_ARCHITECTURE.md.
 *
 *  GET    /                        the workspace's connection (masked) or null, plus the flow switch
 *  POST   /                        connect: keys checked live, stored encrypted, never returned
 *  POST   /rotate                  replace the token (checked live first)
 *  DELETE /                        disconnect (numbers detached, our application removed)
 *  GET    /numbers                 numbers on the connected account + their state in Claritiy
 *  POST   /numbers                 link a number { phoneNumber, agentId? }  (paid plan required)
 *  DELETE /numbers/:phoneNumberId  unlink (detached; never released: the number is the customer's)
 *
 * Every route: signed-in workspace (effectiveWorkspaceId), editors for changes, rate limited.
 */
import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth, requireEditor } from '../middleware/auth';
import { requirePaidPlanOrFreeTest } from '../middleware/planValidation';
import { sensitiveOperationsLimiter, getRateLimitKey } from '../middleware/rateLimiter';
import { CarrierConnectionService } from '../services/byoc/CarrierConnectionService';
import { PlatformConfigService } from '../services/PlatformConfigService';
import { logAuditEvent } from '../utils/auditLogger';

const router = Router();

/** Key checks hit the carrier: 5 attempts per hour per user (stops guessing keys through us). */
const connectLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: getRateLimitKey,
  validate: false,
  message: { success: false, code: 'TOO_MANY_ATTEMPTS', error: 'Too many connection attempts. Please wait an hour, check your keys in your carrier console, then try again.' },
});

/** Number list refreshes call the carrier: 30 per 15 minutes per user. */
const carrierReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: getRateLimitKey,
  validate: false,
  message: { success: false, code: 'TOO_MANY_REQUESTS', error: 'Too many refreshes. Please wait a few minutes.' },
});

const workspaceOf = (req: Request): string => (req as any).effectiveWorkspaceId || (req as any).userId;
const actorOf = (req: Request): string => (req as any).userId;

router.get('/', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await PlatformConfigService.ensureLoaded().catch(() => {});
    const connection = await CarrierConnectionService.get(workspaceOf(req));
    res.json({ success: true, data: { connection, managedNumbers: PlatformConfigService.getSwitches().managedNumbers } });
  } catch (err) { next(err); }
});

router.post('/', requireAuth, requireEditor, connectLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = workspaceOf(req);
    const connection = await CarrierConnectionService.connect(userId, { provider: req.body?.provider, authId: req.body?.authId, authToken: req.body?.authToken });
    await logAuditEvent({ workspaceOwnerId: userId, actorUserId: actorOf(req), action: 'carrier.connected', targetId: connection.id, metadata: { provider: connection.provider, authId: connection.authIdMasked } });
    res.status(201).json({ success: true, data: { connection } });
  } catch (err) { next(err); }
});

router.post('/rotate', requireAuth, requireEditor, connectLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = workspaceOf(req);
    const connection = await CarrierConnectionService.rotate(userId, { authToken: req.body?.authToken });
    await logAuditEvent({ workspaceOwnerId: userId, actorUserId: actorOf(req), action: 'carrier.keys_rotated', targetId: connection.id, metadata: { provider: connection.provider } });
    res.json({ success: true, data: { connection } });
  } catch (err) { next(err); }
});

router.delete('/', requireAuth, requireEditor, sensitiveOperationsLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = workspaceOf(req);
    const result = await CarrierConnectionService.disconnect(userId);
    if (result.disconnected) await logAuditEvent({ workspaceOwnerId: userId, actorUserId: actorOf(req), action: 'carrier.disconnected', metadata: { numbersUnlinked: result.numbersUnlinked } });
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.get('/numbers', requireAuth, carrierReadLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const numbers = await CarrierConnectionService.listNumbers(workspaceOf(req));
    res.json({ success: true, data: { numbers } });
  } catch (err) { next(err); }
});

router.post('/numbers', requireAuth, requireEditor, requirePaidPlanOrFreeTest, sensitiveOperationsLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = workspaceOf(req);
    const linked = await CarrierConnectionService.linkNumber(userId, { phoneNumber: req.body?.phoneNumber, agentId: req.body?.agentId });
    await logAuditEvent({ workspaceOwnerId: userId, actorUserId: actorOf(req), action: 'carrier.number_linked', targetId: linked.phoneNumberId, metadata: { inboundReady: linked.inboundReady } });
    res.status(201).json({ success: true, data: linked });
  } catch (err) { next(err); }
});

router.delete('/numbers/:phoneNumberId', requireAuth, requireEditor, sensitiveOperationsLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = workspaceOf(req);
    const result = await CarrierConnectionService.unlinkNumber(userId, String(req.params.phoneNumberId || ''));
    await logAuditEvent({ workspaceOwnerId: userId, actorUserId: actorOf(req), action: 'carrier.number_unlinked', targetId: String(req.params.phoneNumberId || '') });
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

export default router;
