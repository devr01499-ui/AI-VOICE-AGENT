/**
 * Can this email domain receive mail? A DNS check made once at sign-up, before an account exists.
 *
 * "no_mail" (sign-up is refused) only when DNS answers clearly:
 *  - the domain does not exist (NXDOMAIN), or
 *  - it publishes a "null MX" (RFC 7505: the domain says it accepts no email), or
 *  - it has no MX record and no A/AAAA record either (RFC 5321 fallback impossible).
 * Anything else (timeouts, server failures, no network) is "unknown" and the sign-up goes on:
 * a DNS hiccup must never lock a real customer out. The verification link is still required.
 *
 * It does not prove the mailbox exists; only the verification link does that.
 */
import { promises as dnsPromises } from 'dns';
import { logger } from './logger';

export type EmailDomainVerdict = 'ok' | 'no_mail' | 'unknown';

export interface EmailDnsResolver {
  resolveMx(domain: string): Promise<Array<{ exchange: string; priority: number }>>;
  resolve4(domain: string): Promise<string[]>;
  resolve6(domain: string): Promise<string[]>;
}

const LOOKUP_TIMEOUT_MS = 3_000;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 5_000;

function defaultResolver(): EmailDnsResolver {
  const r = new dnsPromises.Resolver({ timeout: LOOKUP_TIMEOUT_MS, tries: 1 });
  return {
    resolveMx: (d) => r.resolveMx(d),
    resolve4: (d) => r.resolve4(d),
    resolve6: (d) => r.resolve6(d),
  };
}

let resolver: EmailDnsResolver | null = null;
const cache = new Map<string, { verdict: EmailDomainVerdict; at: number }>();

/** Tests swap in a fake DNS (the same seam as a fake carrier); pass null to restore real DNS. */
export function setEmailDnsResolverForTests(r: EmailDnsResolver | null): void {
  resolver = r;
  cache.clear();
}

const NOT_FOUND = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN']);

function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expire = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), LOOKUP_TIMEOUT_MS + 500);
    timer.unref();
  });
  return Promise.race([p, expire]).finally(() => clearTimeout(timer));
}

async function hasAddress(dns: EmailDnsResolver, domain: string): Promise<'yes' | 'no' | 'unknown'> {
  const results = await Promise.allSettled([withTimeout(dns.resolve4(domain)), withTimeout(dns.resolve6(domain))]);
  if (results.some((r) => r.status === 'fulfilled' && r.value.length > 0)) return 'yes';
  const allNotFound = results.every((r) => r.status === 'rejected' && NOT_FOUND.has((r.reason as { code?: string })?.code || ''));
  return allNotFound ? 'no' : 'unknown';
}

async function lookup(domain: string): Promise<EmailDomainVerdict> {
  const dns = resolver || defaultResolver();
  try {
    const mx = await withTimeout(dns.resolveMx(domain));
    const real = mx.filter((m) => m.exchange && m.exchange !== '.');
    if (real.length > 0) return 'ok';
    // Only a null MX ("MX 0 ."): the domain says it takes no mail.
    if (mx.length > 0) return 'no_mail';
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'ENOTFOUND' || code === 'NXDOMAIN') return 'no_mail';
    if (code !== 'ENODATA') return 'unknown';
  }
  // The domain exists but has no MX: mail goes to its A/AAAA address, if it has one.
  const addr = await hasAddress(dns, domain);
  return addr === 'yes' ? 'ok' : addr === 'no' ? 'no_mail' : 'unknown';
}

export async function checkEmailDomain(email: string): Promise<EmailDomainVerdict> {
  const at = email.lastIndexOf('@');
  const domain = email.slice(at + 1).trim().toLowerCase().replace(/\.$/, '');
  if (at < 1 || !domain || !domain.includes('.')) return 'no_mail';

  const hit = cache.get(domain);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.verdict;

  const verdict = await lookup(domain).catch(() => 'unknown' as const);
  if (verdict === 'unknown') {
    logger.warn('[EMAIL_DOMAIN_CHECK] DNS gave no clear answer; sign-up allowed', { domain });
  } else {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(domain, { verdict, at: Date.now() });
  }
  return verdict;
}
