/**
 * "Send sample emails" (Admin console > System health, owner only): sends one of every customer
 * email to an address the owner chooses, built by the same code that builds the real ones
 * (./templates.ts), so the owner sees exactly what customers receive. Subjects start with
 * "[Sample]" and the invoice PDFs say SAMPLE, so nobody mistakes them for real documents.
 */
import PDFDocument from 'pdfkit';
import { deliverEmail, emailFrom, getEmailCompany, renderEmail, type SendResult } from './index';
import { invoicePaidEmail, kycDocumentEmail, kycStatusEmail, proformaEmail, refundEmail } from './templates';
import { renderInvoiceEmail } from '../../admin/invoicing/email';

export const SAMPLE_COOLDOWN_MS = 2 * 60 * 1000;
const lastSentBy = new Map<string, number>();

export class SampleEmailError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

function samplePdf(title: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.fontSize(28).fillColor('#B91C1C').text('SAMPLE', { align: 'center' });
    doc.moveDown().fontSize(14).fillColor('#111827').text(title, { align: 'center' });
    doc.moveDown().fontSize(11).fillColor('#6B7280').text('This is not a real invoice. Customers receive their real invoice PDF here.', { align: 'center' });
    doc.end();
  });
}

export interface SampleResult { to: string; sent: number; failed: { subject: string; error: string }[] }

/** Sends every customer email once to `to`. `staffId` limits it to one batch per 2 minutes. */
export async function sendSampleEmails(to: string, staffId: string): Promise<SampleResult> {
  const address = String(to || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length > 254) {
    throw new SampleEmailError(400, 'INVALID_EMAIL', 'Enter a valid email address.');
  }
  const last = lastSentBy.get(staffId) || 0;
  if (Date.now() - last < SAMPLE_COOLDOWN_MS) {
    throw new SampleEmailError(429, 'TOO_SOON', 'Samples were sent less than 2 minutes ago. Check your inbox (and spam), then try again.');
  }
  lastSentBy.set(staffId, Date.now());

  const company = await getEmailCompany();
  const name = 'Asha Rao';
  const prefix = (s: string) => `[Sample] ${s}`;
  const plain: { subject: string; content: Parameters<typeof renderEmail>[0] }[] = [
    kycDocumentEmail({ docName: 'PAN Card', verified: true, name }, company),
    kycDocumentEmail({ docName: 'GST Certificate', verified: false, name, reason: 'The legal name does not match the GSTIN record.' }, company),
    kycStatusEmail({ verified: true, name }, company),
    kycStatusEmail({ verified: false, name, reason: 'The business PAN and GSTIN belong to different businesses.' }, company),
    refundEmail({ amountText: 'Rs 2,999', what: 'your Starter plan', refundId: 'rfnd_SAMPLE0001', name }, company),
  ];

  const outgoing: { subject: string; html: string; text: string; attachments?: { filename: string; content: Buffer }[] }[] = plain.map((m) => ({ subject: prefix(m.subject), ...renderEmail(m.content, company) }));

  const invoice = invoicePaidEmail({ number: 'CLR-SAMPLE-0001', isTax: Boolean(company.gstin), amountText: '₹ 2,999.00', purchase: 'the Starter plan (500 minutes)', buyerName: name, billingLink: true });
  outgoing.push({ subject: prefix(invoice.subject), ...renderInvoiceEmail({ ...invoice, attachmentName: 'CLR-SAMPLE-0001.pdf' }, company), attachments: [{ filename: 'CLR-SAMPLE-0001.pdf', content: await samplePdf('Sample invoice CLR-SAMPLE-0001') }] });

  const proforma = proformaEmail({ number: 'PF-SAMPLE-0001', tradeName: company.brand, totalText: '₹ 11,800.00', gstIncluded: Boolean(company.gstin), payBy: '31 Dec 2026', payUrl: `${company.website}/pricing`, buyerName: name });
  outgoing.push({ subject: prefix(proforma.subject), ...renderInvoiceEmail({ ...proforma, attachmentName: 'PF-SAMPLE-0001.pdf' }, company), attachments: [{ filename: 'PF-SAMPLE-0001.pdf', content: await samplePdf('Sample proforma invoice PF-SAMPLE-0001') }] });

  const failed: { subject: string; error: string }[] = [];
  let sent = 0;
  for (const m of outgoing) {
    const r: SendResult = await deliverEmail({ from: emailFrom(), to: address, subject: m.subject, html: m.html, text: m.text, replyTo: company.supportEmail, attachments: m.attachments });
    if (r.sent) sent++;
    else failed.push({ subject: m.subject, error: r.error === 'not_configured' ? 'Email is not configured on the server (RESEND_API_KEY is not set on Render).' : String(r.error || 'not sent') });
    if (r.error === 'not_configured') {
      // Nothing can go out: report every email as not sent instead of trying the rest.
      for (const rest of outgoing.slice(outgoing.indexOf(m) + 1)) failed.push({ subject: rest.subject, error: failed[failed.length - 1].error });
      lastSentBy.delete(staffId);
      break;
    }
  }
  return { to: address, sent, failed };
}

export function clearSampleCooldownForTests(): void { lastSentBy.clear(); }
