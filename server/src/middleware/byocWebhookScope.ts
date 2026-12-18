/**
 * Runs after verifyConnectionVobizWebhook: a valid signature proves WHICH customer account sent the
 * callback, and this makes sure that account only ever acts on its own calls and numbers.
 *  - a known call (callId query, RequestUUID or CallUUID) must belong to the connection's workspace;
 *  - an incoming call (answer, no known call) must be to a number linked through THIS connection.
 * Anything else is refused with a hang-up, before the shared call handlers run.
 */
import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

export async function enforceByocWebhookScope(req: Request, res: Response, next: NextFunction): Promise<void> {
  const conn = res.locals.byocConnection as { id: string; userId: string } | undefined;
  const refuse = (reason: string) => {
    logger.warn('Vobiz BYOC webhook out of scope', { reason, connectionId: conn?.id, path: req.path });
    res.status(403).type('application/xml').send('<Response><Hangup/></Response>');
  };
  if (!conn) return refuse('no verified connection');
  try {
    const callId = typeof req.query.callId === 'string' ? req.query.callId : '';
    const requestUuid = String(req.body?.RequestUUID || '');
    const callUuid = String(req.body?.CallUUID || '');
    const or = [
      ...(callId ? [{ id: callId }] : []),
      ...(requestUuid ? [{ telemetryId: requestUuid }] : []),
      ...(callUuid ? [{ telemetryId: callUuid }] : []),
    ];
    const call = or.length ? await prisma.call.findFirst({ where: { OR: or }, select: { userId: true } }) : null;
    if (call) {
      if (call.userId !== conn.userId) return refuse('call belongs to another workspace');
      return next();
    }
    if (callId) return refuse('unknown call id');
    if (req.path.endsWith('/answer')) {
      const raw = String(req.body?.To || '').trim();
      const digits = raw.replace(/\D/g, '');
      const variants = Array.from(new Set([raw, `+${digits}`, digits])).filter(Boolean);
      const phone = variants.length ? await prisma.phoneNumber.findFirst({ where: { phoneNumber: { in: variants } }, select: { connectionId: true, source: true } }) : null;
      if (!phone || phone.source !== 'byoc' || phone.connectionId !== conn.id) return refuse('number not linked through this connection');
    }
    next();
  } catch (err) {
    logger.error('Vobiz BYOC scope check error', { error: err instanceof Error ? err.message : String(err) });
    refuse('scope check error');
  }
}
