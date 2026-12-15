/**
 * The words of every customer email, in one place. Production code (KYC, refunds, invoices,
 * proformas) and the owner's "Send sample emails" button both build their emails here, so a sample
 * is exactly what a customer receives.
 */
import type { EmailCompany, EmailContent } from './layout';
import { cleanLine } from './layout';

function appLink(company: Pick<EmailCompany, 'website'>, path: string): string {
  return `${company.website.replace(/\/+$/, '')}${path}`;
}

const KYC_DATA_NOTE = 'Your documents are used only to verify your business for telephone numbers, as required by Indian telecom rules, and are handled as described in our Privacy Policy.';

/** One KYC document verified, or it needs to be uploaded again. */
export function kycDocumentEmail(p: { docName: string; verified: boolean; name?: string | null; reason?: string | null }, company: EmailCompany): { subject: string; content: EmailContent } {
  const kycUrl = appLink(company, '/dashboard/settings?tab=kyc');
  const why = cleanLine(p.reason, 300);
  if (p.verified) {
    return {
      subject: `Your ${p.docName} is verified`,
      content: {
        preheader: `Your ${p.docName} passed verification.`,
        heading: `${p.docName} verified`,
        tone: 'success',
        greetingName: p.name,
        paragraphs: [
          `Good news: your ${p.docName} has been verified.`,
          'When all the documents required for your business type are verified, you can activate your phone number. You can see what is still pending in Settings > KYC & Compliance.',
        ],
        details: [{ label: 'Document', value: p.docName }, { label: 'Status', value: 'Verified' }],
        cta: { label: 'View KYC status', url: kycUrl },
        reason: 'You are receiving this email because you submitted a document for verification on your account.',
      },
    };
  }
  return {
    subject: `Action needed: we could not verify your ${p.docName}`,
    content: {
      preheader: `Your ${p.docName} needs another look before we can verify it.`,
      heading: `We could not verify your ${p.docName}`,
      tone: 'warning',
      greetingName: p.name,
      paragraphs: [
        `We tried to verify your ${p.docName} but could not complete it.`,
        'Please check that the details match the document exactly (name, number and date of birth or registration date), then upload it again.',
      ],
      details: [{ label: 'Document', value: p.docName }, { label: 'Reason', value: why || 'The details could not be matched.' }],
      cta: { label: 'Upload again', url: kycUrl },
      note: KYC_DATA_NOTE,
      reason: 'You are receiving this email because you submitted a document for verification on your account.',
    },
  };
}

/** The whole business verification approved, or it needs attention. */
export function kycStatusEmail(p: { verified: boolean; name?: string | null; reason?: string | null }, company: EmailCompany): { subject: string; content: EmailContent } {
  if (p.verified) {
    return {
      subject: 'Your business verification is approved',
      content: {
        preheader: 'Your verification is complete. You can now activate your phone number.',
        heading: 'Business verification approved',
        tone: 'success',
        greetingName: p.name,
        paragraphs: [
          'Your business verification with our telephone network is complete.',
          'You can now activate your phone number and start taking and making calls with your AI agents.',
        ],
        cta: { label: 'Go to your dashboard', url: appLink(company, '/dashboard') },
        reason: 'You are receiving this email because you completed business verification on your account.',
      },
    };
  }
  const why = cleanLine(p.reason, 300);
  return {
    subject: 'Action needed: complete your business verification',
    content: {
      preheader: 'Your verification needs your attention before your phone number can be activated.',
      heading: 'Your business verification needs attention',
      tone: 'warning',
      greetingName: p.name,
      paragraphs: [
        'We could not complete your business verification, so your phone number cannot be activated yet.',
        'Please review your documents and submit them again. It usually takes only a few minutes.',
      ],
      details: [{ label: 'Reason', value: why || 'Some details could not be verified.' }],
      cta: { label: 'Review verification', url: appLink(company, '/dashboard/settings?tab=kyc') },
      note: KYC_DATA_NOTE,
      reason: 'You are receiving this email because you started business verification on your account.',
    },
  };
}

/** A refund was issued. `what` reads like "your Starter plan" or "your phone number purchase". */
export function refundEmail(p: { amountText: string; what: string; refundId?: string | null; name?: string | null }, company: EmailCompany): { subject: string; content: EmailContent } {
  return {
    subject: `Your refund of ${p.amountText} has been issued`,
    content: {
      preheader: `${p.amountText} is on its way back to you. Banks usually take 5-7 working days.`,
      heading: 'Your refund has been issued',
      tone: 'success',
      greetingName: p.name,
      paragraphs: [
        `We have refunded ${p.amountText} for ${p.what}.`,
        'It goes back to the card, UPI or bank account you paid with. Banks usually take 5-7 working days to show it; if you cannot see it after that, your bank can trace it with the refund reference below.',
      ],
      details: [
        { label: 'Amount', value: p.amountText },
        { label: 'For', value: p.what.replace(/^your /, '').replace(/^./, (c) => c.toUpperCase()) },
        { label: 'Refund reference', value: p.refundId || '' },
      ],
      cta: { label: 'View billing', url: appLink(company, '/dashboard/billing') },
      reason: 'You are receiving this email because a payment you made to us was refunded.',
    },
  };
}

/** Fields for sendInvoiceEmail (admin/invoicing/email.ts), without the PDF. */
export interface InvoiceEmailFields {
  subject: string;
  heading: string;
  preheader: string;
  greetingName?: string | null;
  paragraphs: string[];
  details?: { label: string; value: string }[];
  link?: { label: string; url: string } | null;
  afterLink?: string[];
}

/** Payment received: the paid invoice (PDF attached by the caller). `purchase` reads like "the Starter plan (500 minutes)". */
export function invoicePaidEmail(p: { number: string; isTax: boolean; amountText: string; purchase: string; buyerName?: string | null; billingLink: boolean }): InvoiceEmailFields {
  const docLabel = p.isTax ? 'GST tax invoice' : 'invoice';
  return {
    subject: `${p.isTax ? 'Tax invoice' : 'Invoice'} ${p.number}: payment received`,
    heading: 'Payment received. Thank you!',
    preheader: `We received ${p.amountText}. Your ${docLabel} ${p.number} is attached.`,
    greetingName: p.buyerName || null,
    paragraphs: [
      `Thank you. We received your payment of ${p.amountText} for ${p.purchase}.`,
      `Your ${docLabel} ${p.number} is attached. Please keep it for your records${p.isTax ? '; if you are GST registered, you can use it to claim input tax credit' : ''}.`,
    ],
    details: [
      { label: p.isTax ? 'Tax invoice' : 'Invoice', value: p.number },
      { label: 'Amount paid', value: p.amountText },
      { label: 'For', value: p.purchase.replace(/^(the|your) /, '').replace(/^./, (c) => c.toUpperCase()) },
    ],
    // A link starting with / is a page on our website (made absolute when sent).
    link: p.billingLink ? { label: 'View billing', url: '/dashboard/billing' } : null,
  };
}

/** A proforma invoice with its pay link (PDF attached by the caller). */
export function proformaEmail(p: { number: string; tradeName: string; totalText: string; gstIncluded: boolean; payBy?: string | null; payUrl?: string | null; buyerName?: string | null }): InvoiceEmailFields {
  const amount = `${p.totalText}${p.gstIncluded ? ' (GST included)' : ''}`;
  return {
    subject: `Proforma invoice ${p.number} from ${p.tradeName}`,
    heading: `Proforma invoice ${p.number}`,
    preheader: `Amount due ${p.totalText}${p.payBy ? `, payable until ${p.payBy}` : ''}.`,
    greetingName: p.buyerName || null,
    paragraphs: [`Please find attached proforma invoice ${p.number} for ${amount}.`],
    details: [
      { label: 'Proforma invoice', value: p.number },
      { label: 'Amount due', value: amount },
      { label: 'Pay by', value: p.payBy || '' },
    ],
    link: p.payUrl ? { label: `Pay ${p.totalText} securely`, url: p.payUrl } : null,
    afterLink: [
      `${p.payUrl ? 'The payment is processed by Razorpay. ' : ''}${p.gstIncluded ? 'A GST tax invoice' : 'The final invoice'} is emailed to you as soon as the payment is received. A proforma invoice is not a tax invoice.`,
      'Reply to this email if you have any questions.',
    ],
  };
}
