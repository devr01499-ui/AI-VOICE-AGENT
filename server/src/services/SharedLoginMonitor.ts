/**
 * Shared / resold login detector (resale sweep 2026-12-03).
 *
 * Owner concern: people buy one paid account and sell access to it. Team members have their own
 * logins, so one LOGIN used at the same time from many different internet connections means the
 * password is being shared or sold. This watches each signed-in login (in memory, no database
 * write per request) and, when one login is seen from THRESHOLD different networks within
 * WINDOW_MS, flags the customer for staff: risk level "high" with a note, which puts the account
 * in Admin → Overview "Needs Attention" and on the customer page, next to Suspend.
 *
 * It never blocks anyone (a false alarm costs a staff look, not a customer), never lowers or
 * overrides a staff decision (only none/watch become high), and stays quiet for an account whose
 * staff added the tag "shared-login-ok". Raw addresses are not stored: networks are /24 (IPv4) or
 * /48 (IPv6) prefixes held in memory, and only their count is written.
 */
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

export const SHARED_LOGIN_OK_TAG = 'shared-login-ok';
export const SHARED_LOGIN_TAG = 'shared-login';

export interface SharedLoginOptions {
  windowMs: number;
  threshold: number;
  cooldownMs: number;
  maxTrackedUsers: number;
}

export const DEFAULT_SHARED_LOGIN_OPTIONS: SharedLoginOptions = {
  windowMs: 30 * 60 * 1000,
  threshold: 5,
  cooldownMs: 24 * 60 * 60 * 1000,
  maxTrackedUsers: 20_000,
};

/** The network an address belongs to: IPv4 /24, IPv6 /48. Null for loopback or unusable values. */
export function networkOf(ip: string | null | undefined): string | null {
  if (!ip || typeof ip !== 'string') return null;
  let a = ip.trim().toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(a)) {
    if (a.startsWith('127.')) return null;
    return a.split('.').slice(0, 3).join('.');
  }
  if (a.includes(':')) {
    if (a === '::1') return null;
    const groups = a.split('::')[0].split(':').filter(Boolean);
    if (groups.length === 0) return null;
    return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return null;
}

export class SharedLoginMonitor {
  private seen = new Map<string, Map<string, number>>();
  private flaggedAt = new Map<string, number>();

  constructor(
    private readonly opts: SharedLoginOptions,
    private readonly onFlag: (userId: string, networkCount: number) => Promise<void>,
  ) {}

  /** Records one authenticated request. Returns true when this request raised a flag. */
  record(userId: string, ip: string | null | undefined, now: number = Date.now()): boolean {
    const net = networkOf(ip);
    if (!userId || !net) return false;

    let nets = this.seen.get(userId);
    if (nets) {
      this.seen.delete(userId); // re-insert below: Map order = least recently used first
    } else {
      nets = new Map();
    }
    nets.set(net, now);
    for (const [n, at] of nets) if (now - at > this.opts.windowMs) nets.delete(n);
    this.seen.set(userId, nets);
    while (this.seen.size > this.opts.maxTrackedUsers) {
      const oldest = this.seen.keys().next().value as string;
      this.seen.delete(oldest);
    }

    if (nets.size < this.opts.threshold) return false;
    const last = this.flaggedAt.get(userId) || 0;
    if (now - last < this.opts.cooldownMs) return false;
    this.flaggedAt.set(userId, now);
    if (this.flaggedAt.size > this.opts.maxTrackedUsers) {
      for (const [u, at] of this.flaggedAt) if (now - at >= this.opts.cooldownMs) this.flaggedAt.delete(u);
    }
    logger.warn('[FRAUD_SIGNAL][SHARED_LOGIN] One login used from many networks at once', {
      userId,
      networks: nets.size,
      windowMinutes: Math.round(this.opts.windowMs / 60000),
    });
    this.onFlag(userId, nets.size).catch((err) =>
      logger.warn('[SHARED_LOGIN] Could not flag the account for staff', { userId, error: String(err?.message || err) }),
    );
    return true;
  }

  /** For tests. */
  trackedUsers(): number {
    return this.seen.size;
  }
}

/** Raises the customer's staff risk level to "high" with a note, unless staff decided otherwise. */
export async function flagSharedLogin(userId: string, networkCount: number, opts: SharedLoginOptions = DEFAULT_SHARED_LOGIN_OPTIONS): Promise<void> {
  const profile = await prisma.customerAdminProfile.findUnique({ where: { userId } });
  if (profile?.tags?.includes(SHARED_LOGIN_OK_TAG)) return;
  if (profile && profile.riskLevel === 'high') return;
  const note = `Automatic: this login was used from ${networkCount} different internet connections within `
    + `${Math.round(opts.windowMs / 60000)} minutes (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC). `
    + `Possible shared or resold account (Terms §4). Review, then suspend, or add the tag "${SHARED_LOGIN_OK_TAG}" if it is fine.`;
  const tags = Array.from(new Set([...(profile?.tags || []), SHARED_LOGIN_TAG]));
  await prisma.customerAdminProfile.upsert({
    where: { userId },
    create: { userId, riskLevel: 'high', riskNote: note, tags },
    update: { riskLevel: 'high', riskNote: profile?.riskNote ? `${note}\n${profile.riskNote}`.slice(0, 2000) : note, tags },
  });
}

export const sharedLoginMonitor = new SharedLoginMonitor(DEFAULT_SHARED_LOGIN_OPTIONS, (userId, n) => flagSharedLogin(userId, n));
