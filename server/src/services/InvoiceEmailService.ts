/**
 * Emails a paid invoice (PDF attached) to the buyer and records the result on the invoice, so the
 * admin console shows whether the customer got it (owner 2026-12-12). Used after every website
 * payment (plans and phone numbers), by the 15-minute reconcile job for anything that failed, and
 * by the admin "Resend" button. docs/INVOICING.md.
 *
 * One invoice is never emailed twice at the same time, even from several servers: a send first
 * claims the invoice in the database (status "sending"); a claim older than 10 minutes (server
 * restart mid-send) can be taken again.
 */
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { invoiceEmailConfigured, sendInvoiceEmail } from '../admin/invoicing/email';
import { formatPaise } from '../admin/invoicing/gst';

/** Automatic tries per invoice (the admin can always resend by hand). */
export const MAX_AUTO_EMAIL_ATTEMPTS = 5;
/** The reconcile job only emails invoices issued in this window (never a surprise old invoice). */
const AUTO_EMAIL_WINDOW_MS = 7 * 24 * 3600 * 1000;
const STALE_CLAIM_MS = 10 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type InvoiceEmailOutcome = 'sent' | 'already_sent' | 'failed' | 'busy' | 'not_found';

export interface InvoiceEmailResult { outcome: InvoiceEmailOutcome; to?: string; error?: string }

/** What the email says was paid for. */
function purchaseText(inv: { planKey: string; planName: string; minutesCredited: number; proforma?: { number: string } | null }): string {
  if (inv.proforma) return `proforma ${inv.proforma.number}`;
  if (inv.planKey === 'phone_number') return 'your phone number';
  const minutes = Number(inv.minutesCredited) || 0;
  return `the ${inv.planName} plan${minutes > 0 ? ` (${minutes.toLocaleString('en-IN')} minutes)` : ''}`;
}

/**
 * Emails one invoice. Without force, an invoice already emailed is not sent again. With force
 * (admin resend), it is sent again, to `to` when given (else the buyer's email).
 */
export async function emailInvoice(invoiceId: string, opts: { force?: boolean; to?: string } = {}): Promise<InvoiceEmailResult> {
  const now = new Date();
  const claim = await prisma.invoice.updateMany({
    where: {
      id: invoiceId,
      ...(opts.force ? {} : { emailedAt: null }),
      OR: [{ emailStatus: null }, { emailStatus: { not: 'sending' } }, { emailLastAttemptAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } }],
    },
    data: { emailStatus: 'sending', emailLastAttemptAt: now, emailAttempts: { increment: 1 } },
  });
  if (claim.count === 0) {
    const row = await prisma.invoice.findUnique({ where: { id: invoiceId }, select: { emailedAt: true } });
    if (!row) return { outcome: 'not_found' };
    return { outcome: row.emailedAt && !opts.force ? 'already_sent' : 'busy' };
  }

  const finish = async (data: { emailStatus: string; emailedAt?: Date; emailError: string | null }) => {
    await prisma.invoice.update({ where: { id: invoiceId }, data });
  };

  try {
    const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: { proforma: { select: { id: true, number: true, taxInvoiceEmailedAt: true } } } });
    if (!inv) return { outcome: 'not_found' };
    const to = String(opts.to || inv.buyerEmail || '').trim().toLowerCase();
    if (!EMAIL_RE.test(to)) {
      const error = 'The buyer has no valid email address on this invoice.';
      await finish({ emailStatus: 'failed', emailError: error });
      return { outcome: 'failed', error };
    }
    // Lazy: proforma.ts imports the plan fulfilment code, which starts these emails.
    const { taxInvoicePdf } = await import('../admin/invoicing/proforma');
    const built = await taxInvoicePdf(inv.id);
    if (!built) return { outcome: 'not_found' };
    const isTax = Boolean(inv.sellerGstin);
    const replyTo = (inv.sellerSnapshot as { email?: string } | null)?.email || null;
    const amount = `₹ ${formatPaise(Math.round(Number(inv.amountInr) * 100))}`;
    const docLabel = isTax ? 'GST tax invoice' : 'invoice';
    const r = await sendInvoiceEmail({
      to,
      subject: `${isTax ? 'Tax invoice' : 'Invoice'} ${built.number}: payment received`,
      heading: 'Payment received. Thank you!',
      preheader: `We received ${amount}. Your ${docLabel} ${built.number} is attached.`,
      greetingName: inv.buyerName || null,
      paragraphs: [
        `Thank you. We received your payment of ${amount} for ${purchaseText(inv)}.`,
        `Your ${docLabel} ${built.number} is attached. Please keep it for your records${isTax ? '; if you are GST registered, you can use it to claim input tax credit' : ''}.`,
      ],
      details: [
        { label: isTax ? 'Tax invoice' : 'Invoice', value: built.number },
        { label: 'Amount paid', value: amount },
        { label: 'For', value: purchaseText(inv).replace(/^(the|your) /, '').replace(/^./, (c) => c.toUpperCase()) },
      ],
      link: inv.proforma ? null : { label: 'View billing', url: '/dashboard/billing' },
      replyTo,
      attachment: { filename: `${built.number}.pdf`, content: built.pdf },
    });
    if (!r.sent) {
      const error = (r.error || 'The email could not be sent.').slice(0, 300);
      await finish({ emailStatus: 'failed', emailError: error });
      logger.warn('[INVOICING] invoice email not sent; the reconcile job retries it', { invoice: inv.invoiceNumber, error });
      return { outcome: 'failed', to, error };
    }
    await finish({ emailStatus: 'sent', emailedAt: new Date(), emailError: null });
    if (inv.proforma && !inv.proforma.taxInvoiceEmailedAt) {
      await prisma.proformaInvoice.update({ where: { id: inv.proforma.id }, data: { taxInvoiceEmailedAt: new Date() } });
    }
    logger.info('[INVOICING] invoice emailed to the buyer', { invoice: inv.invoiceNumber });
    return { outcome: 'sent', to };
  } catch (err: any) {
    const error = 'The email could not be sent. Try again.';
    await finish({ emailStatus: 'failed', emailError: error }).catch(() => undefined);
    logger.error('[INVOICING] invoice email failed', { invoiceId, error: err?.message });
    return { outcome: 'failed', error };
  }
}

/**
 * Starts the email for a just-paid invoice without making the payment wait for it (the Razorpay
 * webhook must answer within seconds). A failure is recorded and retried by the reconcile job.
 */
export function emailInvoiceInBackground(invoiceId: string | null | undefined): void {
  if (!invoiceId) return;
  void emailInvoice(invoiceId).catch((err) => logger.error('[INVOICING] invoice email failed; the reconcile job retries it', { invoiceId, error: err?.message }));
}

/**
 * Reconcile: invoices from the last 7 days that were not emailed yet (failed, or the server stopped
 * before sending) are emailed, at most MAX_AUTO_EMAIL_ATTEMPTS times each. Proforma invoices are
 * finished by the proforma reconcile. Safe to run from several servers.
 */
export async function emailPendingInvoices(now: number = Date.now()): Promise<{ checked: number; sent: number; failed: number }> {
  const out = { checked: 0, sent: 0, failed: 0 };
  // Not configured: keep the tries for when it is (each failure is already on the invoice).
  if (!invoiceEmailConfigured()) return out;
  const rows = await prisma.invoice.findMany({
    where: {
      proformaId: null,
      emailedAt: null,
      emailStatus: { in: ['pending', 'failed', 'sending'] },
      emailAttempts: { lt: MAX_AUTO_EMAIL_ATTEMPTS },
      createdAt: { gte: new Date(now - AUTO_EMAIL_WINDOW_MS), lt: new Date(now - 2 * 60 * 1000) },
    },
    orderBy: { createdAt: 'asc' },
    take: 50,
    select: { id: true },
  });
  for (const { id } of rows) {
    out.checked++;
    const r = await emailInvoice(id);
    if (r.outcome === 'sent') out.sent++;
    else if (r.outcome === 'failed') out.failed++;
  }
  if (out.failed) logger.error('[ADMIN_ALERT][INVOICING] some invoices could not be emailed to customers; see Invoices > Issued invoices', out);
  return out;
}
