import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { logger } from '../utils/logger';
import { exchangeSupportCode, endSupportSession, SupportViewError } from '../services/SupportViewService';

/**
 * Public half of the owner support view ("open as customer", 2026-12-12). The link itself is created
 * by the owner-only admin route POST /api/v2/admin/customers/:id/support-link.
 *
 * POST /api/v2/support-view/exchange { code } -> { token, expiresAt, customer }   (single-use code)
 * POST /api/v2/support-view/end      (Bearer sv_ token) -> ends the session (Exit button)
 */
export const supportViewRouter = Router();

const meta = (req: Request) => ({
  ip: req.ip,
  userAgent: req.get('User-Agent'),
  requestId: typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : undefined,
});

/** Guessing a 256-bit code is hopeless; the limit still keeps scanners from filling the logs. */
export const supportViewLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.ip || '127.0.0.1',
  validate: false,
  message: { success: false, error: 'RATE_LIMIT_EXCEEDED', message: 'Too many attempts. Please wait a few minutes.' },
});

supportViewRouter.post('/exchange', supportViewLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const opened = await exchangeSupportCode(req.body?.code, meta(req));
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      success: true,
      data: { token: opened.token, expiresAt: opened.expiresAt.toISOString(), customer: opened.customer },
    });
  } catch (err: any) {
    if (err instanceof SupportViewError) {
      res.status(err.status).json({ success: false, error: err.code, message: err.message });
      return;
    }
    logger.error('[SUPPORT_VIEW] Exchange failed', { error: err?.message });
    res.status(500).json({ success: false, error: 'SUPPORT_VIEW_UNAVAILABLE', message: 'The support view could not be opened. Please try again.' });
  }
});

supportViewRouter.post('/end', supportViewLimiter, async (req: Request, res: Response): Promise<void> => {
  try {
    const header = req.headers.authorization;
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : req.body?.token;
    await endSupportSession(token, meta(req));
    res.status(200).json({ success: true, data: { ended: true } });
  } catch (err: any) {
    logger.error('[SUPPORT_VIEW] End failed', { error: err?.message });
    res.status(500).json({ success: false, error: 'SUPPORT_VIEW_UNAVAILABLE', message: 'Please try again.' });
  }
});
