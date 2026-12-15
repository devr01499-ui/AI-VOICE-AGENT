/**
 * Emails a proforma or tax invoice PDF to the buyer (docs/INVOICING.md), in the shared customer
 * email layout (services/email/layout.ts). Same verified sender as every other Claritiy email;
 * replies go to the seller email when one is set. Without RESEND_API_KEY nothing is pretended:
 * the caller is told the email was not sent.
 */
import { Resend } from 'resend';
import { logger } from '../../utils/logger';
import { appUrl, emailFrom, getEmailCompany, renderEmail, type EmailCompany } from '../../services/email';

export interface EmailResult { sent: boolean; error?: string }

/** Tests only: replaces the transport (production code path otherwise unchanged). */
let transport: ((msg: { from: string; to: string; subject: string; html: string; text: string; replyTo?: string; attachments: { filename: string; content: Buffer }[] }) => Promise<void>) | null = null;
export function setInvoiceEmailTransportForTests(t: typeof transport): void { transport = t; }

/** True when an email can actually go out (provider key set, or a test transport). */
export function invoiceEmailConfigured(): boolean { return Boolean(transport || process.env.RESEND_API_KEY); }

export interface InvoiceEmailInput {
  to: string;
  subject: string;
  heading: string;
  preheader: string;
  greetingName?: string | null;
  paragraphs: string[];
  details?: { label: string; value: string }[];
  link?: { label: string; url: string } | null;
  afterLink?: string[];
  replyTo?: string | null;
  attachment: { filename: string; content: Buffer };
}

/** The invoice/proforma email in the shared layout (also used by the owner's sample emails). */
export function renderInvoiceEmail(p: Omit<InvoiceEmailInput, 'to' | 'subject' | 'replyTo' | 'attachment'> & { attachmentName: string }, company: EmailCompany): { html: string; text: string } {
  return renderEmail({
    preheader: p.preheader,
    heading: p.heading,
    tone: 'info',
    greetingName: p.greetingName,
    paragraphs: p.paragraphs,
    details: p.details,
    // A link starting with / is a page on our website (www.claritiy.com/dashboard/...).
    cta: p.link ? { label: p.link.label, url: p.link.url.startsWith('/') ? appUrl(p.link.url, company) : p.link.url } : null,
    afterCta: p.afterLink,
    note: `The document is attached as a PDF (${p.attachmentName}).`,
    reason: 'You are receiving this email because of a purchase or a quote from us.',
  }, company);
}

export async function sendInvoiceEmail(p: InvoiceEmailInput): Promise<EmailResult> {
  const company = await getEmailCompany();
  const { html, text } = renderInvoiceEmail({ ...p, attachmentName: p.attachment.filename }, company);
  const msg = { from: emailFrom(), to: p.to, subject: p.subject, html, text, replyTo: p.replyTo || company.supportEmail, attachments: [p.attachment] };
  try {
    if (transport) { await transport(msg); return { sent: true }; }
    if (!process.env.RESEND_API_KEY) {
      logger.error('[ADMIN_ALERT][INVOICING] RESEND_API_KEY is not set: invoice email not sent', { subject: p.subject });
      return { sent: false, error: 'Email is not configured on the server (RESEND_API_KEY). Download the PDF and send it yourself.' };
    }
    const result: any = await new Resend(process.env.RESEND_API_KEY).emails.send(msg);
    if (result?.error) throw new Error(result.error.message || 'email provider refused the message');
    return { sent: true };
  } catch (err: any) {
    logger.error('[INVOICING] invoice email failed', { subject: p.subject, error: err?.message });
    return { sent: false, error: 'The email could not be sent. Download the PDF and send it yourself, or try again.' };
  }
}
