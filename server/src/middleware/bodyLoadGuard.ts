import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { logger } from '../utils/logger';

/**
 * Large-body load guard (security sweep 2026-12-03).
 *
 * The JSON parser accepts bodies up to 10 MB on every route, and it runs before login is checked
 * and before the per-IP rate limiter. Each 10 MB body costs several times that in memory while it
 * is parsed, so a few dozen of them sent at once (from many addresses) could run the server out of
 * memory and drop every live call. Legitimate large bodies (KYC and compliance documents) are rare.
 *
 * This middleware runs BEFORE any body is read. A request that announces a body over
 * LARGE_BODY_BYTES (or streams one without saying its size) needs a slot: at most `maxInFlight`
 * across the server and `maxPerIp` per address. Without a free slot it is refused at once, with
 * nothing read. Small requests (nearly all traffic) never wait and are never counted.
 */
export const LARGE_BODY_BYTES = 1024 * 1024;

export interface BodyLoadGuardOptions {
  maxInFlight: number;
  maxPerIp: number;
  /** Paths with their own upload gate (the knowledge-base upload). */
  exemptPaths?: readonly string[];
}

export function isLargeBody(req: Request): boolean {
  const len = req.headers['content-length'];
  if (typeof len === 'string' && len.trim() !== '') {
    const n = Number(len);
    return !Number.isFinite(n) || n > LARGE_BODY_BYTES;
  }
  // A streamed body of unknown size may be up to the parser's limit.
  return req.headers['transfer-encoding'] !== undefined;
}

export function createBodyLoadGuard(opts: BodyLoadGuardOptions): RequestHandler & { inFlight: () => number } {
  let inFlight = 0;
  const perIp = new Map<string, number>();
  const exempt = new Set(opts.exemptPaths || []);

  const guard = (req: Request, res: Response, next: NextFunction): void => {
    if (exempt.has(req.path) || !isLargeBody(req)) {
      next();
      return;
    }
    const ip = req.ip || 'unknown';
    const mine = perIp.get(ip) || 0;
    const refuse = (status: number, code: string, message: string) => {
      logger.warn('Large request body refused', { code, ip, path: req.path, contentLength: req.headers['content-length'] });
      res.setHeader('Retry-After', '10');
      // Nothing of the body has been read; close the connection so it is not read either.
      res.setHeader('Connection', 'close');
      res.status(status).json({ success: false, error: { code, message } });
    };
    if (mine >= opts.maxPerIp) {
      refuse(429, 'TOO_MANY_UPLOADS', 'Too many large uploads at once. Please wait for the current one to finish.');
      return;
    }
    if (inFlight >= opts.maxInFlight) {
      refuse(503, 'SERVER_BUSY', 'The server is busy with other uploads. Please try again in a few seconds.');
      return;
    }
    inFlight++;
    perIp.set(ip, mine + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      inFlight--;
      const left = (perIp.get(ip) || 1) - 1;
      if (left <= 0) perIp.delete(ip); else perIp.set(ip, left);
    };
    res.on('finish', release);
    res.on('close', release);
    next();
  };
  return Object.assign(guard, { inFlight: () => inFlight });
}
