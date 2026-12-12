/**
 * Emails a proforma or tax invoice PDF to the buyer (docs/INVOICING.md). Same verified sender as
 * every other Claritiy email; replies go to the seller email when one is set. Without
 * RESEND_API_KEY nothing is pretended: the caller is told the email was not sent.
 */
import { Resend } from 'resend';
import { logger } from '../../utils/logger';

const FROM = process.env.RESEND_FROM_EMAIL || 'Claritiy Voice <notifications@claritiy.com>';

export interface EmailResult { sent: boolean; error?: string }

/** Tests only: replaces the transport (production code path otherwise unchanged). */
let transport: ((msg: { from: string; to: string; subject: string; html: string; text: string; replyTo?: string; attachments: { filename: string; content: Buffer }[] }) => Promise<void>) | null = null;
export function setInvoiceEmailTransportForTests(t: typeof transport): void { transport = t; }

/** True when an email can actually go out (provider key set, or a test transport). */
export function invoiceEmailConfigured(): boolean { return Boolean(transport || process.env.RESEND_API_KEY); }

const esc =(v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export async function sendInvoiceEmail(p: {
  to: string;
  subject: string;
  paragraphs: string[];
  link?: { label: string; url: string } | null;
  replyTo?: string | null;
  attachment: { filename: string; content: Buffer };
}): Promise<EmailResult> {
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#121212;line-height:1.5">${p.paragraphs.map((t) => `<p>${esc(t)}</p>`).join('')}${
    p.link ? `<p><a href="${esc(p.link.url)}" style="display:inline-block;background:#121212;color:#ffffff;padding:10px 18px;text-decoration:none;border-radius:2px">${esc(p.link.label)}</a></p><p style="font-size:12px;color:#5E5A52">${esc(p.link.url)}</p>` : ''
  }<p style="font-size:12px;color:#5E5A52">The document is attached as a PDF.</p></div>`;
  const text = [...p.paragraphs, p.link ? `${p.link.label}: ${p.link.url}` : '', 'The document is attached as a PDF.'].filter(Boolean).join('\n\n');
  const msg = { from: FROM, to: p.to, subject: p.subject, html, text, replyTo: p.replyTo || undefined, attachments: [p.attachment] };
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
