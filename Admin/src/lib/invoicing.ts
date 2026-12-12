/** Types and helpers for the Invoices page (server: /api/v2/admin/invoicing, docs/INVOICING.md). */

export interface InvoiceLine {
  kind: 'plan' | 'custom';
  description: string;
  sac: string;
  quantity: number;
  unitPaise: number;
  discountPercent: number;
  amountPaise: number;
  planKey?: string;
  minutes?: number;
}

export type ProformaStatus = 'draft' | 'sending' | 'sent' | 'paid' | 'expired' | 'cancelled';

export interface Proforma {
  id: string;
  number: string;
  status: ProformaStatus;
  userId: string | null;
  crmDealId: string | null;
  crmInvoiceRequestId: string | null;
  buyerName: string;
  buyerCompany: string | null;
  buyerEmail: string;
  buyerPhone: string | null;
  buyerGstin: string | null;
  buyerAddress: string | null;
  buyerStateCode: string;
  lines: InvoiceLine[];
  gstRate: number;
  /** none: issued while the seller was not GST-registered (no GST at all). */
  gstMode: 'intra' | 'inter' | 'none';
  listPaise: number;
  discountPaise: number;
  totalPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  dueDate: string | null;
  notes: string | null;
  payUrl: string | null;
  linkExpiresAt: string | null;
  sentAt: string | null;
  sentTo: string | null;
  paidAt: string | null;
  paymentMethod: string | null;
  paymentReference: string | null;
  /** needs_review: the plan was switched off before payment; grant the minutes by hand. */
  fulfilment: 'not_needed' | 'pending_account' | 'done' | 'needs_review';
  cancelledAt: string | null;
  cancelReason: string | null;
  createdByEmail: string;
  createdAt: string;
  taxInvoice: { id: string; invoiceNumber: string; sellerGstin?: string | null; createdAt?: string } | null;
}

export interface TaxInvoiceRow {
  id: string;
  invoiceNumber: string;
  userId: string | null;
  buyerName: string;
  buyerCompany: string | null;
  buyerEmail: string;
  buyerGstin: string | null;
  amountInr: number;
  gstAmountInr: number;
  sellerGstin: string | null;
  status: string;
  createdAt: string;
  paymentMethod: string | null;
  planKey?: string;
  planName?: string;
  /** pending | sending | sent | failed | not_sent (issued before invoices were emailed automatically) */
  emailStatus?: string | null;
  emailedAt?: string | null;
  emailError?: string | null;
  proforma: { id: string; number: string } | null;
}

/** What the "Emailed" column says for an issued invoice. */
export function invoiceEmailLabel(r: Pick<TaxInvoiceRow, 'emailStatus' | 'emailedAt'>): { label: string; tone: 'ok' | 'wait' | 'bad' | 'none' } {
  if (r.emailedAt || r.emailStatus === 'sent') return { label: 'Emailed', tone: 'ok' };
  if (r.emailStatus === 'failed') return { label: 'Not sent', tone: 'bad' };
  if (r.emailStatus === 'pending' || r.emailStatus === 'sending') return { label: 'Sending', tone: 'wait' };
  return { label: 'Not emailed', tone: 'none' };
}

export interface FormOptions {
  plans: { key: string; name: string; priceInr: number; minutes: number; custom: boolean }[];
  states: { code: string; name: string }[];
  /** complete: legal name and address are filled in (printed on every invoice). */
  seller: { tradeName: string; legalName: string; gstin: string | null; stateCode: string | null; defaultSac: string; gstRegistered: boolean; complete: boolean };
  gstRate: number;
}

export interface SellerProfile {
  legalName: string; tradeName: string; addressLine1: string; addressLine2: string; city: string; pincode: string;
  stateCode: string | null; gstin: string | null; pan: string; email: string; phone: string; website: string;
  bankAccountName: string; bankAccountNumber: string; bankIfsc: string; bankName: string; upiId: string;
  defaultSac: string; terms: string; complete: boolean; gstRegistered?: boolean; gstinFromEnv?: boolean;
}

/** "₹ 3,799.00" from paise. */
export const rupees = (paise: number | null | undefined) =>
  `₹ ${((paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const STATUS_LABEL: Record<ProformaStatus, string> = {
  draft: 'Draft', sending: 'Sending…', sent: 'Awaiting payment', paid: 'Paid', expired: 'Link expired', cancelled: 'Cancelled',
};

export const STATUS_CLASS: Record<ProformaStatus, string> = {
  draft: 'bg-zinc-100 text-zinc-700 border-zinc-200',
  sending: 'bg-zinc-100 text-zinc-700 border-zinc-200',
  sent: 'bg-amber-50 text-amber-800 border-amber-200',
  paid: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  expired: 'bg-orange-50 text-orange-800 border-orange-200',
  cancelled: 'bg-zinc-100 text-zinc-500 border-zinc-200 line-through',
};

export const METHOD_LABEL: Record<string, string> = {
  razorpay: 'Razorpay (online)', bank_transfer: 'Bank transfer', upi: 'UPI', cheque: 'Cheque', cash: 'Cash',
};
