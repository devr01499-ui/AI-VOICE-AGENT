/**
 * Runs after a per-connection signature check (verifyConnectionVobizWebhook or
 * verifyConnectionPlivoWebhook): a valid signature proves WHICH customer account sent the callback,
 * and this makes sure that account only ever acts on its own calls and numbers.
 *  - every call the callback names (callId, RequestUUID, CallUUID, ALegRequestUUID, ALegUUID) must
 *    belong to the connection's workspace; a callId we do not know is refused;
 *  - an incoming call (answer, no known call) must be to a number linked through THIS connection.
 * Anything else is refused with a hang-up, before the shared call handlers run.
 */
import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

const field = (req: Request, key: string): string => {
  const b = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>)[key] : undefined;
  const q = (req.query || {})[key];
  const v = typeof b === 'string' && b ? b : typeof q === 'string' ? q : '';
  return v.trim();
};

export async function enforceByocWebhookScope(req: Request, res: Response, next: NextFunction): Promise<void> {
  const conn = res.locals.byocConnection as { id: string; userId: string } | undefined;
  const refuse = (reason: string) => {
    logger.warn('BYOC webhook out of scope', { reason, connectionId: conn?.id, path: req.path });
    res.status(403).type('application/xml').send('<Response><Hangup/></Response>');
  };
  if (!conn) return refuse('no verified connection');
  try {
    const callId = typeof req.query.callId === 'string' ? req.query.callId.trim() : '';
    const uuids = Array.from(new Set(['RequestUUID', 'CallUUID', 'ALegRequestUUID', 'ALegUUID'].map((k) => field(req, k)).filter(Boolean)));
    const or = [
      ...(callId ? [{ id: callId }] : []),
      ...uuids.map((u) => ({ telemetryId: u })),
    ];
    const calls = or.length ? await prisma.call.findMany({ where: { OR: or }, select: { id: true, userId: true }, take: 10 }) : [];
    if (calls.some((c) => c.userId !== conn.userId)) return refuse('call belongs to another workspace');
    if (callId && !calls.some((c) => c.id === callId)) return refuse('unknown call id');
    if (calls.length) return next();
    if (req.path.endsWith('/answer')) {
      const raw = field(req, 'To');
      const digits = raw.replace(/\D/g, '');
      const variants = Array.from(new Set([raw, `+${digits}`, digits])).filter((v) => v && v !== '+');
      const phone = variants.length ? await prisma.phoneNumber.findFirst({ where: { phoneNumber: { in: variants } }, select: { connectionId: true, source: true } }) : null;
      if (!phone || phone.source !== 'byoc' || phone.connectionId !== conn.id) return refuse('number not linked through this connection');
    }
    next();
  } catch (err) {
    logger.error('BYOC webhook scope check error', { error: err instanceof Error ? err.message : String(err) });
    refuse('scope check error');
  }
}
