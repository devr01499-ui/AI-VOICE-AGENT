/**
 * Customer email: who we are (footer details) and one sender for every customer email.
 * Layout and wording rules: ./layout.ts. Provider: Resend (RESEND_API_KEY, RESEND_FROM_EMAIL).
 */
import { Resend } from 'resend';
import { logger } from '../../utils/logger';
import { getSellerProfile } from '../../admin/invoicing/seller';
import { GST_STATES } from '../../admin/invoicing/gst';
import { renderEmail, type EmailCompany, type EmailContent } from './layout';

export { renderEmail, escapeHtml, cleanLine, safeUrl } from './layout';
export type { EmailCompany, EmailContent, EmailTone } from './layout';

export const DEFAULT_FROM = 'Claritiy Voice <notifications@claritiy.com>';
export const DEFAULT_SUPPORT_EMAIL = 'support@claritiy.com';
const DEFAULT_WEBSITE = 'https://www.claritiy.com';

export function emailFrom(): string {
  return process.env.RESEND_FROM_EMAIL || DEFAULT_FROM;
}

/** True when an email can actually go out (provider key set, or a test transport). */
export function emailConfigured(): boolean {
  return Boolean(transport || (process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim()));
}

function toWebsite(raw: string): string {
  const v = String(raw || '').trim().replace(/\/+$/, '');
  if (!v) return DEFAULT_WEBSITE;
  const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  try {
    const u = new URL(withScheme);
    return u.protocol === 'https:' ? `${u.origin}` : DEFAULT_WEBSITE;
  } catch {
    return DEFAULT_WEBSITE;
  }
}

/** The dashboard address customers are sent to (https://www.claritiy.com/dashboard/...). */
export function appUrl(path: string, company?: Pick<EmailCompany, 'website'>): string {
  return `${(company?.website || DEFAULT_WEBSITE).replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}

const COMPANY_CACHE_MS = 5 * 60 * 1000;
let companyCache: { at: number; value: EmailCompany } | null = null;

/**
 * Footer details from Admin > Business details (the same record printed on invoices), cached for
 * five minutes. A database error never stops an email: the brand-only footer is used instead.
 */
export async function getEmailCompany(): Promise<EmailCompany> {
  if (companyCache && Date.now() - companyCache.at < COMPANY_CACHE_MS) return companyCache.value;
  let value: EmailCompany;
  try {
    const s = await getSellerProfile();
    const state = s.stateCode ? GST_STATES[s.stateCode] || '' : '';
    const cityLine = [s.city, state].filter(Boolean).join(', ');
    const address = [s.addressLine1, s.addressLine2, [cityLine, s.pincode].filter(Boolean).join(' - ')]
      .map((x) => String(x || '').trim())
      .filter(Boolean)
      .join(', ');
    value = {
      brand: (s.tradeName || 'Claritiy Voice').trim(),
      legalName: (s.legalName || '').trim(),
      address,
      gstin: s.gstin || null,
      supportEmail: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s.email || '').trim()) ? String(s.email).trim() : DEFAULT_SUPPORT_EMAIL,
      website: toWebsite(s.website),
    };
  } catch (err) {
    logger.warn('[EMAIL] business details unavailable; using the brand-only footer', { error: String(err) });
    value = { brand: 'Claritiy Voice', legalName: '', address: '', gstin: null, supportEmail: DEFAULT_SUPPORT_EMAIL, website: DEFAULT_WEBSITE };
  }
  companyCache = { at: Date.now(), value };
  return value;
}

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  attachments?: { filename: string; content: Buffer }[];
}

export interface SendResult { sent: boolean; id?: string | null; error?: string }

/** Tests only: replaces the provider (the rest of the production code path is unchanged). */
let transport: ((msg: OutgoingEmail) => Promise<void | { id?: string }>) | null = null;
export function setEmailTransportForTests(t: typeof transport): void { transport = t; }
export function clearEmailCompanyCacheForTests(): void { companyCache = null; }

/** Sends one prepared email. Never throws: the caller gets { sent:false, error } instead. */
export async function deliverEmail(msg: OutgoingEmail): Promise<SendResult> {
  try {
    if (transport) {
      const r = await transport(msg);
      return { sent: true, id: (r && (r as any).id) || null };
    }
    if (!process.env.RESEND_API_KEY || !process.env.RESEND_API_KEY.trim()) {
      return { sent: false, error: 'not_configured' };
    }
    const result: any = await new Resend(process.env.RESEND_API_KEY).emails.send(msg as any);
    if (result?.error) return { sent: false, error: String(result.error.message || result.error.name || 'provider refused the message').slice(0, 300) };
    return { sent: true, id: result?.data?.id ?? null };
  } catch (err: any) {
    return { sent: false, error: String(err?.message || err).slice(0, 300) };
  }
}

/**
 * Renders a customer email in the shared layout and sends it. Replies go to the support address
 * unless replyTo is given.
 */
export async function sendCustomerEmail(p: {
  to: string;
  subject: string;
  content: EmailContent;
  replyTo?: string | null;
  attachments?: { filename: string; content: Buffer }[];
}): Promise<SendResult> {
  const company = await getEmailCompany();
  const { html, text } = renderEmail(p.content, company);
  return deliverEmail({
    from: emailFrom(),
    to: p.to,
    subject: p.subject.replace(/[\r\n]+/g, ' ').slice(0, 200),
    html,
    text,
    replyTo: p.replyTo || company.supportEmail,
    attachments: p.attachments,
  });
}
