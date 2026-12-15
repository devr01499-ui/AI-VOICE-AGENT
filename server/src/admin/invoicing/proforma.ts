/**
 * Proforma invoices → payment → GST tax invoice (docs/INVOICING.md).
 *
 * Money is integer paise, GST-inclusive like the website plan prices. Plan lines take the server
 * price and the staff member's discount cap. A proforma is marked paid only by the signed Razorpay
 * webhook, the reconcile job (asks Razorpay), or an audited offline payment; the amount must equal
 * the total. The tax invoice uses the one CLR- series and is created in the same transaction as
 * the payment record (and, for a plan, the minutes credit).
 */
import crypto from 'crypto';
import { Prisma, type ProformaInvoice } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../utils/logger';
import { withAudit } from '../audit';
import { validateDiscountCap } from '../capEnforcement';
import { computedDiscountPercent, discountedPrice, resolveSellablePlan } from '../planLinks';
import { BillingService } from '../../services/BillingService';
import { fulfillPlanPurchase } from '../../services/PlanFulfillmentService';
import { financialYearLabel, nextTaxInvoiceNumber } from '../../services/InvoiceService';
import type { StaffContext } from '../../middleware/requireStaff';
import {
  GST_RATE, GST_STATES, InvoiceLine, MAX_LINES, MAX_TOTAL_PAISE, MIN_TOTAL_PAISE, computeTotals, formatPaise, isValidGstin,
} from './gst';
import { SellerProfile, getSellerProfile, hasInvoiceDetails } from './seller';
import { PdfModel, istDate, renderInvoicePdf } from './pdf';
import { sendInvoiceEmail } from './email';
import { emailInvoice } from '../../services/InvoiceEmailService';

export interface InvCtx { staff: StaffContext; ip?: string; userAgent?: string; requestId?: string }

export class InvoicingError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
const invalid = (message: string) => new InvoicingError(400, 'INVALID_INPUT', message);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const OFFLINE_METHODS = ['bank_transfer', 'upi', 'cheque', 'cash'] as const;
const OPEN_STATUSES = ['draft', 'sent', 'expired'];

type Proforma = ProformaInvoice;

function text(v: unknown, label: string, max: number, required: boolean): string | null {
  if (v === undefined || v === null || v === '') {
    if (required) throw invalid(`${label} is required.`);
    return null;
  }
  if (typeof v !== 'string') throw invalid(`${label} must be text.`);
  const t = v.trim().replace(/\s+\n/g, '\n');
  if (required && t.length < 2) throw invalid(`${label} is required.`);
  if (t.length > max) throw invalid(`${label} is too long (max ${max} characters).`);
  return t || null;
}

const linesOf = (pf: { lines: Prisma.JsonValue }): InvoiceLine[] => (Array.isArray(pf.lines) ? (pf.lines as unknown as InvoiceLine[]) : []);
const planLineOf = (pf: { lines: Prisma.JsonValue }) => linesOf(pf).find((l) => l.kind === 'plan') || null;

// ── Building a document from the form ────────────────────────────────────────────────────────────

async function buildDocument(input: any, ctx: InvCtx) {
  const seller = await getSellerProfile();
  const customerUserId = input?.customerUserId ? String(input.customerUserId) : null;
  if (customerUserId && !UUID_RE.test(customerUserId)) throw invalid('Unknown customer.');
  const user = customerUserId
    ? await prisma.user.findUnique({ where: { id: customerUserId }, select: { id: true, email: true, fullName: true, contactNumber: true, companyGstin: true, accountStatus: true } })
    : null;
  if (customerUserId && !user) throw new InvoicingError(404, 'NOT_FOUND', 'Customer not found.');
  if (user?.accountStatus === 'suspended') throw new InvoicingError(409, 'ACCOUNT_SUSPENDED', 'This account is suspended. Restore it before invoicing.');

  const crmDealId = input?.crmDealId ? String(input.crmDealId) : null;
  if (crmDealId) {
    if (!UUID_RE.test(crmDealId)) throw invalid('Unknown CRM card.');
    const deal = await prisma.crmDeal.findUnique({ where: { id: crmDealId }, select: { userId: true } });
    if (!deal) throw new InvoicingError(404, 'NOT_FOUND', 'CRM card not found.');
    if (deal.userId && customerUserId && deal.userId !== customerUserId) throw invalid('The CRM card belongs to another customer.');
  }

  const b = input?.buyer || {};
  const buyerName = text(b.name ?? user?.fullName, 'Buyer name', 120, true)!;
  const buyerCompany = text(b.company, 'Company', 160, false);
  const buyerEmail = (text(b.email ?? user?.email, 'Email', 200, true) || '').toLowerCase();
  if (!EMAIL_RE.test(buyerEmail)) throw invalid('The email address is not valid.');
  const buyerPhone = text(b.phone ?? user?.contactNumber, 'Phone', 20, false);
  if (buyerPhone && !/^\+?[0-9][0-9 -]{6,18}$/.test(buyerPhone)) throw invalid('The phone number is not valid.');
  let buyerGstin = text(b.gstin === undefined ? (user?.companyGstin && isValidGstin(user.companyGstin) ? user.companyGstin : null) : b.gstin, 'GSTIN', 15, false);
  if (buyerGstin) {
    buyerGstin = buyerGstin.toUpperCase();
    if (!isValidGstin(buyerGstin)) throw invalid('The buyer GSTIN is not valid (format or check digit).');
  }
  const buyerAddress = text(b.address, 'Address', 400, false);
  // Place of supply: the state of a registered buyer's GSTIN, otherwise the state chosen.
  const gstRegistered = Boolean(seller.gstin);
  let buyerStateCode = buyerGstin ? buyerGstin.slice(0, 2) : String(b.stateCode || '');
  if (!GST_STATES[buyerStateCode] && !gstRegistered) {
    // Not GST-registered: no tax, so the place of supply does not change anything; kept if given.
    buyerStateCode = '';
  } else if (!GST_STATES[buyerStateCode] && input?.supplierStateFallback === true) {
    // CRM approvals carry no address: where the recipient's address is not on record, the place of
    // supply is the supplier's location (IGST Act s.12(2)(b)). Unknown both ways: left blank (the
    // document is then a receipt anyway, as there is no seller GSTIN).
    buyerStateCode = seller.stateCode || '';
  } else if (!GST_STATES[buyerStateCode]) {
    throw invalid("Choose the buyer's state (place of supply).");
  }

  const rawLines = Array.isArray(input?.lines) ? input.lines : [];
  if (rawLines.length < 1) throw invalid('Add at least one line.');
  if (rawLines.length > MAX_LINES) throw invalid(`At most ${MAX_LINES} lines.`);
  if (rawLines.filter((l: any) => l?.kind === 'plan').length > 1) throw invalid('One plan per invoice (a plan sets the validity window).');

  const lines: InvoiceLine[] = [];
  let planDiscount = 0;
  for (const [i, l] of rawLines.entries()) {
    const n = i + 1;
    if (l?.kind === 'plan') {
      const plan = await resolveSellablePlan(String(l.planKey || ''), customerUserId || '');
      if (!plan) throw invalid(`Line ${n}: unknown or inactive plan, or a custom plan made for another customer.`);
      const d = l.discountPercent === undefined || l.discountPercent === '' ? 0 : Number(l.discountPercent);
      if (!Number.isFinite(d) || d < 0 || d >= 100 || Math.round(d * 10) !== d * 10) throw invalid(`Line ${n}: the discount must be 0-99.9 % (one decimal).`);
      const amountInr = discountedPrice(plan.priceInr, d);
      planDiscount = Math.max(d, computedDiscountPercent(amountInr, plan.minutes, plan.accountType));
      lines.push({
        kind: 'plan', description: `${plan.name} plan`, sac: seller.defaultSac, quantity: 1,
        unitPaise: Math.round(plan.priceInr * 100), discountPercent: d, amountPaise: amountInr * 100,
        planKey: plan.key, minutes: plan.minutes,
      });
    } else if (l?.kind === 'custom') {
      const description = text(l.description, `Line ${n} description`, 300, true)!;
      const sac = l.sac ? String(l.sac).trim() : seller.defaultSac;
      if (!/^\d{4,8}$/.test(sac)) throw invalid(`Line ${n}: the SAC code must be 4-8 digits.`);
      const quantity = Number(l.quantity ?? 1);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) throw invalid(`Line ${n}: quantity must be a whole number 1-10000.`);
      const unitInr = Number(l.unitInr);
      if (!Number.isFinite(unitInr) || unitInr <= 0 || Math.round(unitInr * 100) !== Math.round(unitInr * 100 * 1000) / 1000) {
        throw invalid(`Line ${n}: enter the price (incl. GST) in rupees, up to 2 decimals.`);
      }
      const unitPaise = Math.round(unitInr * 100);
      if (unitPaise * quantity > MAX_TOTAL_PAISE) throw invalid(`Line ${n}: the amount is too large.`);
      lines.push({ kind: 'custom', description, sac, quantity, unitPaise, discountPercent: 0, amountPaise: unitPaise * quantity });
    } else {
      throw invalid(`Line ${n}: choose a plan or a custom item.`);
    }
  }
  if (planDiscount > 0) {
    const capErr = await validateDiscountCap(ctx.staff.role, planDiscount);
    if (capErr) throw new InvoicingError(403, 'OVER_DISCOUNT_CAP', capErr);
  }

  const totals = computeTotals(lines, seller.stateCode, buyerStateCode, gstRegistered);
  if (totals.totalPaise < MIN_TOTAL_PAISE) throw invalid('The total must be at least ₹1.');
  if (totals.totalPaise > MAX_TOTAL_PAISE) throw invalid('The total must be at most ₹1 crore.');

  const dueInDays = input?.dueInDays === undefined || input.dueInDays === '' ? 7 : Number(input.dueInDays);
  if (!Number.isInteger(dueInDays) || dueInDays < 0 || dueInDays > 90) throw invalid('Due in must be 0-90 days.');
  const notes = text(input?.notes, 'Notes', 1000, false);

  return {
    seller,
    data: {
      userId: customerUserId, crmDealId, buyerName, buyerCompany, buyerEmail, buyerPhone, buyerGstin, buyerAddress, buyerStateCode,
      sellerSnapshot: seller as unknown as Prisma.InputJsonValue,
      lines: lines as unknown as Prisma.InputJsonValue,
      gstRate: gstRegistered ? GST_RATE : 0, ...totals,
      dueDate: new Date(Date.now() + dueInDays * 86400000),
      notes,
    },
  };
}

/** Totals for the form preview (nothing saved). */
export async function previewProforma(input: any, ctx: InvCtx) {
  const { data, seller } = await buildDocument(input, ctx);
  return { ...data, sellerStateCode: seller.stateCode, sellerHasGstin: Boolean(seller.gstin), gstRegistered: Boolean(seller.gstin) };
}

async function nextProformaNumber(tx: Prisma.TransactionClient): Promise<string> {
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', 'proforma_number_sequence');
  const prefix = `PI-${financialYearLabel()}-`;
  const count = await tx.proformaInvoice.count({ where: { number: { startsWith: prefix } } });
  return `${prefix}${String(count + 1).padStart(4, '0')}`;
}

export async function createProforma(input: any, ctx: InvCtx, opts: { crmInvoiceRequestId?: string } = {}) {
  const { data } = await buildDocument(input, ctx);
  const id = crypto.randomUUID();
  return withAudit(
    { ...ctx, action: 'invoices:proforma_create', targetType: 'ProformaInvoice', targetId: id, customerId: data.userId, reason: `Proforma for ${data.buyerCompany || data.buyerName}` },
    async (tx) => {
      const number = await nextProformaNumber(tx);
      const pf = await tx.proformaInvoice.create({
        data: { id, number, status: 'draft', ...data, crmInvoiceRequestId: opts.crmInvoiceRequestId || null, createdByStaffId: ctx.staff.id, createdByEmail: ctx.staff.email },
      });
      return { result: pf, after: { number, totalPaise: pf.totalPaise, lines: data.lines } };
    }
  );
}

export async function updateDraftProforma(id: string, input: any, ctx: InvCtx) {
  const pf = await prisma.proformaInvoice.findUnique({ where: { id } });
  if (!pf) throw new InvoicingError(404, 'NOT_FOUND', 'Proforma not found.');
  if (pf.status !== 'draft') throw new InvoicingError(409, 'NOT_DRAFT', 'Only a draft can be edited. Cancel it and make a new one.');
  if (pf.crmInvoiceRequestId) throw new InvoicingError(409, 'CRM_APPROVED', 'This proforma comes from an approved CRM request and cannot be changed.');
  const { data } = await buildDocument(input, ctx);
  return withAudit(
    { ...ctx, action: 'invoices:proforma_update', targetType: 'ProformaInvoice', targetId: id, customerId: data.userId, reason: `Draft ${pf.number} edited` },
    async (tx) => {
      const u = await tx.proformaInvoice.updateMany({ where: { id, status: 'draft' }, data });
      if (u.count !== 1) throw new InvoicingError(409, 'NOT_DRAFT', 'This proforma changed a moment ago.');
      return { result: await tx.proformaInvoice.findUniqueOrThrow({ where: { id } }), before: { totalPaise: pf.totalPaise, lines: pf.lines }, after: { totalPaise: data.totalPaise, lines: data.lines } };
    }
  );
}

// ── PDFs ─────────────────────────────────────────────────────────────────────────────────────────

export function proformaPdfModel(pf: Proforma): PdfModel {
  const status = pf.status === 'paid' ? 'PAID' : pf.status === 'cancelled' ? 'CANCELLED' : pf.status === 'expired' ? 'EXPIRED' : 'UNPAID';
  return {
    kind: 'proforma', number: pf.number, date: pf.createdAt, dueDate: pf.dueDate, status,
    seller: pf.sellerSnapshot as unknown as SellerProfile,
    buyer: { name: pf.buyerName, company: pf.buyerCompany, email: pf.buyerEmail, phone: pf.buyerPhone, gstin: pf.buyerGstin, address: pf.buyerAddress, stateCode: pf.buyerStateCode },
    lines: linesOf(pf), gstRate: pf.gstRate, gstMode: pf.gstMode === 'intra' ? 'intra' : pf.gstMode === 'none' ? 'none' : 'inter',
    listPaise: pf.listPaise, discountPaise: pf.discountPaise, totalPaise: pf.totalPaise, taxablePaise: pf.taxablePaise,
    cgstPaise: pf.cgstPaise, sgstPaise: pf.sgstPaise, igstPaise: pf.igstPaise,
    payUrl: pf.status === 'sent' ? pf.payUrl : null, linkExpiresAt: pf.linkExpiresAt, notes: pf.notes,
  };
}

export const proformaPdf = (pf: Proforma) => renderInvoicePdf(proformaPdfModel(pf));

/** Any tax invoice or receipt (proforma-based or a website plan purchase). */
export async function taxInvoicePdfModel(inv: Prisma.InvoiceGetPayload<{ include: { proforma: true; paymentTransaction: true } }>): Promise<PdfModel> {
  const current = await getSellerProfile();
  const seller: SellerProfile = { ...current, ...((inv.sellerSnapshot as object) || {}), gstin: inv.sellerGstin || null };
  const totalPaise = Math.round(Number(inv.amountInr) * 100);
  const taxablePaise = Math.round(Number(inv.subtotalInr) * 100);
  const lines: InvoiceLine[] = Array.isArray(inv.lines) && inv.lines.length
    ? (inv.lines as unknown as InvoiceLine[])
    : [{ kind: 'plan', description: `${inv.planName} plan`, sac: seller.defaultSac, quantity: 1, unitPaise: totalPaise, discountPercent: 0, amountPaise: totalPaise, planKey: inv.planKey, minutes: Number(inv.minutesCredited) || undefined }];
  const sellerState = seller.gstin ? seller.gstin.slice(0, 2) : seller.stateCode;
  const buyerState = inv.buyerStateCode || (inv.buyerGstin ? inv.buyerGstin.slice(0, 2) : null);
  // No seller GSTIN on the invoice: no GST was (or could be) charged; the whole amount is the price.
  const mode: PdfModel['gstMode'] = !inv.sellerGstin ? 'none'
    : inv.proforma ? (inv.proforma.gstMode === 'intra' ? 'intra' : 'inter')
      : sellerState && buyerState ? (sellerState === buyerState ? 'intra' : 'inter') : 'unknown';
  const taxable = mode === 'none' ? totalPaise : taxablePaise;
  const tax = totalPaise - taxable;
  const cgst = mode === 'intra' ? Math.floor(tax / 2) : 0;
  const listPaise = lines.reduce((s, l) => s + l.unitPaise * l.quantity, 0);
  return {
    kind: inv.sellerGstin ? 'tax_invoice' : 'invoice', number: inv.invoiceNumber, date: inv.createdAt,
    status: inv.status === 'refunded' ? 'REFUNDED' : 'PAID', seller,
    buyer: { name: inv.buyerName, company: inv.buyerCompany, email: inv.buyerEmail, gstin: inv.buyerGstin, address: inv.buyerAddress, stateCode: buyerState },
    lines, gstRate: mode === 'none' ? 0 : Number(inv.gstRate), gstMode: mode,
    listPaise, discountPaise: Math.max(0, listPaise - totalPaise), totalPaise, taxablePaise: taxable,
    cgstPaise: cgst, sgstPaise: mode === 'intra' ? tax - cgst : 0, igstPaise: mode === 'inter' ? tax : 0,
    payment: { method: inv.paymentMethod || 'razorpay', reference: inv.paymentReference || inv.paymentTransaction?.paymentId || null, paidAt: inv.proforma?.paidAt || inv.createdAt },
    proformaNumber: inv.proforma?.number || null,
  };
}

export async function taxInvoicePdf(invoiceId: string): Promise<{ number: string; pdf: Buffer } | null> {
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId }, include: { proforma: true, paymentTransaction: true } });
  if (!inv) return null;
  return { number: inv.invoiceNumber, pdf: await renderInvoicePdf(await taxInvoicePdfModel(inv)) };
}

// ── Send / cancel ────────────────────────────────────────────────────────────────────────────────

export async function sendProforma(id: string, input: any, ctx: InvCtx) {
  const pf = await prisma.proformaInvoice.findUnique({ where: { id } });
  if (!pf) throw new InvoicingError(404, 'NOT_FOUND', 'Proforma not found.');
  if (pf.status === 'paid') throw new InvoicingError(409, 'ALREADY_PAID', 'This proforma is already paid.');
  if (pf.status === 'cancelled') throw new InvoicingError(409, 'CANCELLED', 'This proforma is cancelled.');
  if (pf.status === 'sending') throw new InvoicingError(409, 'BUSY', 'This proforma is being sent right now.');
  const to = (text(input?.email ?? pf.buyerEmail, 'Email', 200, true) || '').toLowerCase();
  if (!EMAIL_RE.test(to)) throw invalid('The email address is not valid.');
  const expiresInDays = input?.expiresInDays === undefined || input.expiresInDays === '' ? 7 : Number(input.expiresInDays);
  if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 30) throw invalid('The payment link must expire in 1-30 days.');

  let current = pf;
  let testMode = false;
  if (pf.status === 'draft' || pf.status === 'expired') {
    // GST registration added (or removed) after this was made: its taxes no longer match the seller.
    const registeredNow = Boolean((await getSellerProfile()).gstin);
    if ((pf.gstMode === 'none') === registeredNow) {
      throw new InvoicingError(409, 'GST_STATUS_CHANGED', pf.status === 'draft'
        ? 'Your GST registration changed after this proforma was made. Open it, press Edit and save it again to update the taxes, then send it.'
        : 'Your GST registration changed after this proforma was made. Cancel it and make a new one.');
    }
    // Claim first: one proforma can never get two live links.
    const claim = await prisma.proformaInvoice.updateMany({ where: { id, status: pf.status }, data: { status: 'sending' } });
    if (claim.count !== 1) throw new InvoicingError(409, 'BUSY', 'This proforma changed a moment ago.');
    const expireBy = Math.floor(Date.now() / 1000) + expiresInDays * 86400;
    let link;
    try {
      link = await new BillingService().createPaymentLink({
        amountPaise: pf.totalPaise,
        description: `Claritiy Voice proforma invoice ${pf.number}`,
        customer: { name: pf.buyerCompany || pf.buyerName, email: to, contact: pf.buyerPhone ? pf.buyerPhone.replace(/[\s-]/g, '') : undefined },
        notes: { purpose: 'proforma', proformaId: pf.id, number: pf.number, ...(pf.userId ? { userId: pf.userId } : {}) },
        expireBy,
      });
    } catch (err) {
      await prisma.proformaInvoice.updateMany({ where: { id, status: 'sending' }, data: { status: pf.status } });
      throw err;
    }
    testMode = link.mock;
    const plan = planLineOf(pf);
    current = await withAudit(
      { ...ctx, action: 'invoices:proforma_send', targetType: 'ProformaInvoice', targetId: id, customerId: pf.userId, reason: `Proforma ${pf.number} sent to ${to}` },
      async (tx) => {
        if (pf.paymentLinkId) await tx.paymentLink.updateMany({ where: { id: pf.paymentLinkId, status: 'created' }, data: { status: 'expired' } });
        // A payment-link row for customers keeps Plans & Links and the CRM board (paid → Won) in step.
        const row = pf.userId
          ? await tx.paymentLink.create({
            data: {
              userId: pf.userId, planKey: plan?.planKey || null, amountInr: pf.totalPaise / 100, minutes: plan?.minutes || 0,
              status: 'created', razorpayLinkId: link.id, shortUrl: link.shortUrl || null, expiresAt: new Date(expireBy * 1000), createdByStaffId: ctx.staff.id,
            },
          })
          : null;
        const updated = await tx.proformaInvoice.update({
          where: { id },
          data: { status: 'sent', razorpayLinkId: link.id, payUrl: link.shortUrl || null, linkExpiresAt: new Date(expireBy * 1000), paymentLinkId: row?.id || null, sentAt: new Date() },
        });
        return { result: updated, after: { razorpayLinkId: link.id, testMode: link.mock, to } };
      }
    );
  }

  const email = await sendInvoiceEmail({
    to,
    subject: `Proforma invoice ${current.number} from ${(current.sellerSnapshot as any)?.tradeName || 'Claritiy Voice'}`,
    heading: `Proforma invoice ${current.number}`,
    preheader: `Amount due ₹ ${formatPaise(current.totalPaise)}${current.linkExpiresAt ? `, payable until ${istDate(current.linkExpiresAt)}` : ''}.`,
    greetingName: current.buyerName,
    paragraphs: [
      `Please find attached proforma invoice ${current.number} for ₹ ${formatPaise(current.totalPaise)}${current.gstMode === 'none' ? '' : ' (GST included)'}.`,
    ],
    details: [
      { label: 'Proforma invoice', value: current.number },
      { label: 'Amount due', value: `₹ ${formatPaise(current.totalPaise)}${current.gstMode === 'none' ? '' : ' (GST included)'}` },
      { label: 'Pay by', value: current.linkExpiresAt ? istDate(current.linkExpiresAt) : '' },
    ],
    link: current.payUrl ? { label: `Pay ₹ ${formatPaise(current.totalPaise)} securely`, url: current.payUrl } : null,
    afterLink: [
      `${current.payUrl ? 'The payment is processed by Razorpay. ' : ''}${current.gstMode === 'none' ? 'The final invoice' : 'A GST tax invoice'} is emailed to you as soon as the payment is received. A proforma invoice is not a tax invoice.`,
      'Reply to this email if you have any questions.',
    ],
    replyTo: (current.sellerSnapshot as any)?.email || null,
    attachment: { filename: `${current.number}.pdf`, content: await proformaPdf(current) },
  });
  if (email.sent) current = await prisma.proformaInvoice.update({ where: { id }, data: { sentTo: to, sentAt: new Date() } });
  return { proforma: current, emailed: email.sent, emailError: email.error, testMode };
}

export async function cancelProforma(id: string, input: any, ctx: InvCtx) {
  const reason = text(input?.reason, 'Reason', 500, true)!;
  if (reason.length < 3) throw invalid('Say why it is cancelled (3+ characters).');
  const pf = await prisma.proformaInvoice.findUnique({ where: { id } });
  if (!pf) throw new InvoicingError(404, 'NOT_FOUND', 'Proforma not found.');
  if (!OPEN_STATUSES.includes(pf.status)) throw new InvoicingError(409, 'NOT_OPEN', `A ${pf.status} proforma cannot be cancelled.`);
  if (pf.status === 'sent' && pf.razorpayLinkId) {
    try {
      await new BillingService().cancelPaymentLink(pf.razorpayLinkId);
    } catch (err) {
      // Maybe it was paid a moment ago: check with Razorpay before refusing.
      await reconcileOneProforma(id).catch(() => undefined);
      throw new InvoicingError(409, 'LINK_NOT_CANCELLED', 'Razorpay could not cancel the payment link (it may have just been paid). Refresh and check the status.');
    }
  }
  return withAudit(
    { ...ctx, action: 'invoices:proforma_cancel', targetType: 'ProformaInvoice', targetId: id, customerId: pf.userId, reason },
    async (tx) => {
      const u = await tx.proformaInvoice.updateMany({ where: { id, status: { in: OPEN_STATUSES } }, data: { status: 'cancelled', cancelledAt: new Date(), cancelReason: reason } });
      if (u.count !== 1) throw new InvoicingError(409, 'NOT_OPEN', 'This proforma changed a moment ago (it may be paid).');
      if (pf.paymentLinkId) await tx.paymentLink.updateMany({ where: { id: pf.paymentLinkId, status: 'created' }, data: { status: 'cancelled' } });
      return { result: await tx.proformaInvoice.findUniqueOrThrow({ where: { id } }), before: { status: pf.status }, after: { status: 'cancelled' } };
    }
  );
}

// ── Payment ──────────────────────────────────────────────────────────────────────────────────────

export type PaidOutcome = 'paid' | 'already_paid' | 'rejected' | 'duplicate';

/** Ids the payment record uses: the Razorpay payment id, or a fixed one for an offline payment. */
function paymentIds(pf: Proforma) {
  return { orderId: `pi_ord_${pf.id}`, paymentId: pf.paymentMethod === 'razorpay' && pf.paymentReference ? pf.paymentReference : `offline_${pf.id}` };
}

/**
 * Marks a proforma paid (one payment pays one document; the amount must equal the total), then
 * issues the tax invoice, credits a plan and emails the buyer. Idempotent per payment reference.
 */
export async function markProformaPaid(
  proformaId: string,
  pay: { method: string; reference: string; amountPaise: number; currency?: string; paidAt: Date },
  via: 'webhook' | 'reconcile' | 'offline',
  opts: FinishOptions = {}
): Promise<PaidOutcome> {
  const pf = await prisma.proformaInvoice.findUnique({ where: { id: proformaId } });
  if (!pf) return 'rejected';
  if ((pay.currency || 'INR') !== 'INR' || !Number.isInteger(pay.amountPaise) || pay.amountPaise !== pf.totalPaise) {
    logger.error('[ADMIN_ALERT][INVOICING] Security alert: payment amount/currency does not match the proforma; NOT marked paid', { proforma: pf.number, paidPaise: pay.amountPaise, totalPaise: pf.totalPaise, currency: pay.currency, via });
    return 'rejected';
  }
  // One payment pays one document (checked first; the unique index still guards a race).
  const usedBy = await prisma.proformaInvoice.findUnique({ where: { paymentReference: pay.reference }, select: { id: true, number: true } });
  if (usedBy && usedBy.id !== pf.id) {
    logger.error('[ADMIN_ALERT][INVOICING] payment reference already used for another document; NOT marked paid', { proforma: pf.number, usedBy: usedBy.number, reference: pay.reference, via });
    return 'rejected';
  }
  let claimed = 0;
  try {
    const u = await prisma.proformaInvoice.updateMany({
      where: { id: pf.id, status: { in: ['draft', 'sent', 'expired', 'sending'] } },
      data: { status: 'paid', paidAt: pay.paidAt, paymentMethod: pay.method, paymentReference: pay.reference, paidAmountPaise: pay.amountPaise },
    });
    claimed = u.count;
  } catch (err: any) {
    if (err?.code === 'P2002') {
      logger.error('[ADMIN_ALERT][INVOICING] payment reference already used for another document; NOT marked paid', { proforma: pf.number, reference: pay.reference, via });
      return 'rejected';
    }
    throw err;
  }
  if (!claimed) {
    const now = await prisma.proformaInvoice.findUniqueOrThrow({ where: { id: pf.id } });
    if (now.status === 'paid' && now.paymentReference === pay.reference) {
      await finishPaidProforma(pf.id, opts);
      return 'already_paid';
    }
    // Paid twice (e.g. bank transfer and the link), or paid after it was cancelled: money came in
    // that this document does not cover. The owner decides (refund or credit); nothing automatic.
    logger.error('[ADMIN_ALERT][INVOICING] payment received for a proforma that is already paid or cancelled — refund or credit it', { proforma: pf.number, status: now.status, existingReference: now.paymentReference, newReference: pay.reference, amountPaise: pay.amountPaise, via });
    return 'duplicate';
  }
  logger.info('[INVOICING] proforma paid', { proforma: pf.number, method: pay.method, via });
  await finishPaidProforma(pf.id, opts);
  return 'paid';
}

/** The plan fulfilment would accept: a built-in plan, or a catalog plan that is still active for this customer. */
async function planStillFulfillable(planKey: string, userId: string): Promise<boolean> {
  return Boolean(await resolveSellablePlan(planKey, userId));
}

/** Creates the tax invoice row for a paid proforma inside the caller's transaction. */
async function issueTaxInvoice(tx: Prisma.TransactionClient, pf: Proforma, paymentTransactionId: string | null) {
  const seller = await getSellerProfile(tx);
  const plan = planLineOf(pf);
  const lines = linesOf(pf);
  if ((pf.gstMode === 'none') === Boolean(seller.gstin)) {
    // Paid at the terms that were sent; the owner checks it with the CA (registration changed in between).
    logger.error('[ADMIN_ALERT][INVOICING] GST registration changed between the proforma and its payment; invoiced as the proforma said', { proforma: pf.number, proformaGstMode: pf.gstMode, sellerHasGstin: Boolean(seller.gstin) });
  }
  const invoiceNumber = await nextTaxInvoiceNumber(tx);
  const inv = await tx.invoice.create({
    data: {
      invoiceNumber, userId: pf.userId, paymentTransactionId,
      amountInr: pf.totalPaise / 100, gstRate: pf.gstRate, gstAmountInr: (pf.totalPaise - pf.taxablePaise) / 100, subtotalInr: pf.taxablePaise / 100,
      buyerGstin: pf.buyerGstin, buyerName: pf.buyerName, buyerEmail: pf.buyerEmail, buyerCompany: pf.buyerCompany, buyerAddress: pf.buyerAddress, buyerStateCode: pf.buyerStateCode,
      sellerGstin: pf.gstMode === 'none' ? null : seller.gstin, sellerSnapshot: seller as unknown as Prisma.InputJsonValue,
      planKey: plan?.planKey || 'custom', planName: (plan ? plan.description.replace(/ plan$/, '') : lines[0]?.description || 'Invoice items').slice(0, 200),
      minutesCredited: plan?.minutes || 0, status: 'paid', proformaId: pf.id, lines: pf.lines as Prisma.InputJsonValue,
      paymentMethod: pf.paymentMethod, paymentReference: pf.paymentMethod === 'razorpay' ? pf.paymentReference : (pf.paymentReference || '').replace(/^[a-z_]+:/, ''),
      emailStatus: 'pending',
    },
  });
  if (paymentTransactionId) await tx.paymentTransaction.update({ where: { id: paymentTransactionId }, data: { invoiceNo: invoiceNumber } });
  return inv;
}

/**
 * Brings a paid proforma to its end state; every step is idempotent, so the webhook, the reconcile
 * job and a retry can all call it: tax invoice (+ payment record and plan minutes for a customer),
 * payment-link row marked paid, tax invoice emailed.
 */
export interface FinishOptions {
  /**
   * Send the buyer's email after returning (the Razorpay webhook must answer within 5 seconds; the
   * payment, tax invoice and minutes are saved before it answers). The reconcile job resends an
   * email that did not go out.
   */
  emailInBackground?: boolean;
}

export async function finishPaidProforma(proformaId: string, opts: FinishOptions = {}): Promise<void> {
  let pf = await prisma.proformaInvoice.findUnique({ where: { id: proformaId }, include: { taxInvoice: true } });
  if (!pf || pf.status !== 'paid') return;
  if (!pf.taxInvoice) {
    const plan = planLineOf(pf);
    const { orderId, paymentId } = paymentIds(pf);
    const doc = pf;
    try {
      const planGone = doc.userId && plan?.planKey ? !(await planStillFulfillable(plan.planKey, doc.userId)) : false;
      if (planGone) {
        // Money received: the invoice is issued and the payment recorded now; the minutes need a
        // person (Customer → Grant minutes), never a silent loop.
        logger.error('[ADMIN_ALERT][INVOICING] plan on a paid proforma is no longer active: invoice issued, grant the minutes by hand', { proforma: doc.number, planKey: plan!.planKey, minutes: plan!.minutes });
        await prisma.$transaction(async (tx) => {
          const existing = await tx.paymentTransaction.findUnique({ where: { paymentId } });
          const ptx = existing || await tx.paymentTransaction.create({
            data: { userId: doc.userId!, orderId, paymentId, planName: `Invoice ${doc.number}`, amount: doc.totalPaise / 100, currency: 'INR', status: 'completed', source: 'admin', createdByStaffId: doc.createdByStaffId, razorpayLinkId: doc.razorpayLinkId },
          });
          await issueTaxInvoice(tx, doc, ptx.id);
          await tx.proformaInvoice.update({ where: { id: doc.id }, data: { fulfilment: 'needs_review' } });
        });
      } else if (doc.userId && plan?.planKey) {
        await fulfillPlanPurchase({
          userId: doc.userId, orderId, paymentId, planKey: plan.planKey, source: 'admin', staffId: doc.createdByStaffId,
          razorpayLinkId: doc.razorpayLinkId || undefined, amountOverrideInr: doc.totalPaise / 100, minutesOverride: plan.minutes,
          issueInvoice: (tx, ptx) => issueTaxInvoice(tx, doc, ptx.id),
        });
        await prisma.proformaInvoice.update({ where: { id: doc.id }, data: { fulfilment: 'done' } });
      } else if (doc.userId) {
        await prisma.$transaction(async (tx) => {
          const existing = await tx.paymentTransaction.findUnique({ where: { paymentId } });
          const ptx = existing || await tx.paymentTransaction.create({
            data: { userId: doc.userId!, orderId, paymentId, planName: `Invoice ${doc.number}`, amount: doc.totalPaise / 100, currency: 'INR', status: 'completed', source: 'admin', createdByStaffId: doc.createdByStaffId, razorpayLinkId: doc.razorpayLinkId },
          });
          await issueTaxInvoice(tx, doc, ptx.id);
        });
      } else {
        await prisma.$transaction(async (tx) => {
          await issueTaxInvoice(tx, doc, null);
          if (plan) await tx.proformaInvoice.update({ where: { id: doc.id }, data: { fulfilment: 'pending_account' } });
        });
      }
    } catch (err: any) {
      // A concurrent finish already issued it (unique proforma id on the invoice): carry on.
      if (err?.code !== 'P2002') throw err;
    }
    if (doc.paymentLinkId) await prisma.paymentLink.updateMany({ where: { id: doc.paymentLinkId }, data: { status: 'paid' } });
    pf = await prisma.proformaInvoice.findUniqueOrThrow({ where: { id: proformaId }, include: { taxInvoice: true } });
  }
  if (pf.taxInvoice && !pf.taxInvoiceEmailedAt) {
    if (opts.emailInBackground) {
      void emailPaidInvoice(pf.id).catch((err) => logger.error('[INVOICING] invoice email failed; the reconcile job retries it', { proforma: pf!.number, error: err?.message }));
    } else {
      await emailPaidInvoice(pf.id);
    }
  }
}

/**
 * Emails the paid invoice once, through the one invoice email path (InvoiceEmailService), which
 * claims the invoice so no two sends run at the same time, records the result on the invoice for
 * the admin console, and marks the proforma emailed.
 */
async function emailPaidInvoice(proformaId: string): Promise<void> {
  const pf = await prisma.proformaInvoice.findUnique({ where: { id: proformaId }, select: { id: true, taxInvoiceEmailedAt: true, taxInvoice: { select: { id: true } } } });
  if (!pf?.taxInvoice || pf.taxInvoiceEmailedAt) return;
  const r = await emailInvoice(pf.taxInvoice.id);
  // Already emailed (e.g. resent from the console): the proforma only needs to know.
  if (r.outcome === 'already_sent') await prisma.proformaInvoice.update({ where: { id: pf.id }, data: { taxInvoiceEmailedAt: new Date() } });
}

/** Offline payment (bank transfer, UPI outside Razorpay, cheque, cash): owner/admin/finance, audited. */
export async function recordOfflinePayment(id: string, input: any, ctx: InvCtx) {
  const method = String(input?.method || '');
  if (!(OFFLINE_METHODS as readonly string[]).includes(method)) throw invalid('Choose how it was paid: bank transfer, UPI, cheque or cash.');
  const reference = text(input?.reference, 'Payment reference', 100, true)!;
  if (reference.length < 3) throw invalid('Enter the payment reference (UTR, cheque no., receipt no.).');
  const paidOn = new Date(String(input?.paidOn || ''));
  if (Number.isNaN(paidOn.getTime()) || paidOn.getTime() > Date.now() + 86400000) throw invalid('Enter the date the money was received (not in the future).');
  const amountPaise = Math.round(Number(input?.amountInr) * 100);
  const pf = await prisma.proformaInvoice.findUnique({ where: { id } });
  if (!pf) throw new InvoicingError(404, 'NOT_FOUND', 'Proforma not found.');
  if (paidOn.getTime() < pf.createdAt.getTime() - 60 * 86400000) throw invalid('The payment date is long before the proforma was made.');
  if (!OPEN_STATUSES.includes(pf.status)) throw new InvoicingError(409, 'NOT_OPEN', `A ${pf.status} proforma cannot take a payment.`);
  if (amountPaise !== pf.totalPaise) throw invalid(`The amount received must equal the total, ₹ ${formatPaise(pf.totalPaise)}. For a part payment, cancel this proforma and make one for the amount received.`);
  const note = text(input?.note, 'Note', 500, false);
  const fullRef = `${method}:${reference}`;
  // A reference already used elsewhere is refused BEFORE the customer's live link is touched.
  const usedBy = await prisma.proformaInvoice.findUnique({ where: { paymentReference: fullRef }, select: { id: true, number: true } });
  if (usedBy && usedBy.id !== id) throw new InvoicingError(409, 'REFERENCE_USED', `This payment reference is already recorded on ${usedBy.number}.`);

  // Stop the online link first, so the customer cannot pay twice.
  if (pf.status === 'sent' && pf.razorpayLinkId) {
    try {
      await new BillingService().cancelPaymentLink(pf.razorpayLinkId);
    } catch {
      await reconcileOneProforma(id).catch(() => undefined);
      throw new InvoicingError(409, 'LINK_NOT_CANCELLED', 'Razorpay could not cancel the online link (it may have just been paid). Refresh and check the status.');
    }
  }
  const outcome = await markProformaPaid(id, { method, reference: fullRef, amountPaise, paidAt: paidOn }, 'offline');
  if (outcome === 'rejected') throw new InvoicingError(409, 'REFERENCE_USED', 'This payment reference is already recorded on another document.');
  if (outcome === 'duplicate') throw new InvoicingError(409, 'ALREADY_PAID', 'This proforma was paid a moment ago by another payment. Check it before refunding or crediting.');
  // Audited once it is applied (a refused attempt is not a recorded payment).
  await withAudit(
    { ...ctx, action: 'invoices:offline_payment', targetType: 'ProformaInvoice', targetId: id, customerId: pf.userId, reason: `Offline payment ${fullRef} for ${pf.number}${note ? `: ${note}` : ''}`.slice(0, 1000) },
    async () => ({ result: null, after: { method, reference, paidOn: paidOn.toISOString(), amountPaise, outcome } })
  );
  return getProforma(id);
}

/** A lead paid before having an account: link the paid proforma (and its tax invoice) to it once. */
export async function attachProformaToAccount(id: string, input: any, ctx: InvCtx) {
  const customerUserId = String(input?.customerUserId || '');
  if (!UUID_RE.test(customerUserId)) throw invalid('Choose the customer account.');
  const reason = text(input?.reason, 'Reason', 500, true)!;
  const user = await prisma.user.findUnique({ where: { id: customerUserId }, select: { id: true, email: true } });
  if (!user) throw new InvoicingError(404, 'NOT_FOUND', 'Customer not found.');
  const pf = await prisma.proformaInvoice.findUnique({ where: { id }, include: { taxInvoice: true } });
  if (!pf) throw new InvoicingError(404, 'NOT_FOUND', 'Proforma not found.');
  if (pf.userId) throw new InvoicingError(409, 'ALREADY_LINKED', 'This proforma is already linked to an account.');
  if (pf.status === 'cancelled') throw new InvoicingError(409, 'CANCELLED', 'This proforma is cancelled.');
  const plan = planLineOf(pf);
  if (plan?.planKey && !(await resolveSellablePlan(plan.planKey, customerUserId))) {
    throw new InvoicingError(409, 'PLAN_NOT_FOR_ACCOUNT', 'The plan on this proforma is a custom plan made for another customer.');
  }
  await withAudit(
    { ...ctx, action: 'invoices:attach_account', targetType: 'ProformaInvoice', targetId: id, customerId: customerUserId, reason },
    async (tx) => {
      const u = await tx.proformaInvoice.updateMany({ where: { id, userId: null }, data: { userId: customerUserId } });
      if (u.count !== 1) throw new InvoicingError(409, 'ALREADY_LINKED', 'This proforma was linked a moment ago.');
      if (pf.taxInvoice) await tx.invoice.update({ where: { id: pf.taxInvoice.id }, data: { userId: customerUserId } });
      return { result: null, after: { customerUserId } };
    }
  );
  if (pf.status === 'paid' && pf.taxInvoice) {
    const fresh = await prisma.proformaInvoice.findUniqueOrThrow({ where: { id } });
    const { orderId, paymentId } = paymentIds(fresh);
    const invoiceId = pf.taxInvoice.id;
    const linkInvoice = async (tx: Prisma.TransactionClient, ptxId: string) => {
      const inv = await tx.invoice.update({ where: { id: invoiceId }, data: { paymentTransactionId: ptxId } });
      await tx.paymentTransaction.update({ where: { id: ptxId }, data: { invoiceNo: inv.invoiceNumber } });
      return inv;
    };
    if (plan?.planKey && fresh.fulfilment === 'pending_account') {
      await fulfillPlanPurchase({
        userId: customerUserId, orderId, paymentId, planKey: plan.planKey, source: 'admin', staffId: ctx.staff.id,
        razorpayLinkId: fresh.razorpayLinkId || undefined, amountOverrideInr: fresh.totalPaise / 100, minutesOverride: plan.minutes,
        issueInvoice: (tx, ptx) => linkInvoice(tx, ptx.id),
      });
      await prisma.proformaInvoice.update({ where: { id }, data: { fulfilment: 'done' } });
    } else if (!pf.taxInvoice.paymentTransactionId) {
      await prisma.$transaction(async (tx) => {
        const ptx = await tx.paymentTransaction.create({
          data: { userId: customerUserId, orderId, paymentId, planName: `Invoice ${fresh.number}`, amount: fresh.totalPaise / 100, currency: 'INR', status: 'completed', source: 'admin', createdByStaffId: ctx.staff.id, razorpayLinkId: fresh.razorpayLinkId },
        });
        await linkInvoice(tx, ptx.id);
      });
    }
  }
  return getProforma(id);
}

// ── Razorpay: webhook and reconcile ──────────────────────────────────────────────────────────────

/**
 * payment_link.paid for a proforma link (signature already verified by the webhook route). Returns
 * false when the link is not a proforma's, so the plan-link handler can take it.
 */
export async function handleProformaLinkPaid(linkEntity: any, paymentEntity: any): Promise<boolean> {
  const razorpayLinkId = String(linkEntity?.id || '');
  if (!razorpayLinkId) return false;
  let pf = await prisma.proformaInvoice.findUnique({ where: { razorpayLinkId } });
  const notes = linkEntity?.notes && typeof linkEntity.notes === 'object' ? linkEntity.notes : {};
  if (!pf && notes.purpose === 'proforma' && UUID_RE.test(String(notes.proformaId || ''))) {
    // The link was created but the server stopped before saving it on the proforma.
    const byId = await prisma.proformaInvoice.findUnique({ where: { id: String(notes.proformaId) } });
    if (byId && (!byId.razorpayLinkId || byId.razorpayLinkId === razorpayLinkId)) {
      pf = await prisma.proformaInvoice.update({ where: { id: byId.id }, data: { razorpayLinkId } });
    }
  }
  if (!pf) return false;
  if (!paymentEntity?.id || (paymentEntity.status && paymentEntity.status !== 'captured')) {
    logger.warn('[INVOICING] payment_link.paid without a captured payment; waiting for reconcile', { proforma: pf.number });
    return true;
  }
  await markProformaPaid(pf.id, {
    method: 'razorpay', reference: String(paymentEntity.id), amountPaise: Number(paymentEntity.amount), currency: String(paymentEntity.currency || 'INR'),
    paidAt: paymentEntity.created_at ? new Date(Number(paymentEntity.created_at) * 1000) : new Date(),
  }, 'webhook', { emailInBackground: true });
  return true;
}

/**
 * payment_link.expired / payment_link.cancelled for a proforma's link: the proforma shows "link
 * expired" at once (it can be sent again with a new link). Returns false for other links.
 */
export async function handleProformaLinkClosed(linkEntity: any, event: 'payment_link.expired' | 'payment_link.cancelled'): Promise<boolean> {
  const razorpayLinkId = String(linkEntity?.id || '');
  if (!razorpayLinkId) return false;
  const pf = await prisma.proformaInvoice.findUnique({ where: { razorpayLinkId } });
  if (!pf) return false;
  // Only a proforma still waiting on this link: a paid or cancelled one is left as it is.
  await prisma.proformaInvoice.updateMany({ where: { id: pf.id, status: 'sent', razorpayLinkId }, data: { status: 'expired' } });
  if (pf.paymentLinkId) await prisma.paymentLink.updateMany({ where: { id: pf.paymentLinkId, status: 'created' }, data: { status: event === 'payment_link.expired' ? 'expired' : 'cancelled' } });
  return true;
}

/** Asks Razorpay about one sent proforma: paid → mark paid; expired/cancelled → expired. */
export async function reconcileOneProforma(id: string): Promise<void> {
  const pf = await prisma.proformaInvoice.findUnique({ where: { id } });
  if (!pf || pf.status !== 'sent' || !pf.razorpayLinkId) return;
  const link = await new BillingService().fetchPaymentLink(pf.razorpayLinkId);
  if (!link) {
    if (pf.linkExpiresAt && pf.linkExpiresAt.getTime() < Date.now()) {
      await prisma.proformaInvoice.updateMany({ where: { id, status: 'sent' }, data: { status: 'expired' } });
    }
    return;
  }
  const captured = link.payments.find((p) => p.status === 'captured');
  if (link.status === 'paid' || captured) {
    if (!captured) return;
    await markProformaPaid(id, { method: 'razorpay', reference: captured.id, amountPaise: captured.amountPaise, currency: captured.currency, paidAt: captured.createdAt ? new Date(captured.createdAt * 1000) : new Date() }, 'reconcile');
    return;
  }
  if (link.status === 'expired' || link.status === 'cancelled') {
    await prisma.proformaInvoice.updateMany({ where: { id, status: 'sent' }, data: { status: 'expired' } });
    if (pf.paymentLinkId) await prisma.paymentLink.updateMany({ where: { id: pf.paymentLinkId, status: 'created' }, data: { status: link.status } });
  }
}

/**
 * Catches what a webhook missed and finishes interrupted work. Runs with the payment
 * reconciliation (every 15 minutes); safe to run from several servers.
 */
export async function reconcileProformas(): Promise<{ checked: number; finished: number; errors: number }> {
  const out = { checked: 0, finished: 0, errors: 0 };
  // A send that stopped half way (server restart) goes back to draft after 10 minutes.
  await prisma.proformaInvoice.updateMany({ where: { status: 'sending', updatedAt: { lt: new Date(Date.now() - 10 * 60000) }, razorpayLinkId: null }, data: { status: 'draft' } });
  const sent = await prisma.proformaInvoice.findMany({ where: { status: 'sent', razorpayLinkId: { not: null } }, orderBy: { updatedAt: 'asc' }, take: 100, select: { id: true } });
  for (const { id } of sent) {
    out.checked++;
    try { await reconcileOneProforma(id); } catch (err: any) { out.errors++; logger.error('[INVOICING] reconcile could not check a proforma', { id, error: err?.message }); }
  }
  const emailReady = Boolean(process.env.RESEND_API_KEY);
  const unfinished = await prisma.proformaInvoice.findMany({
    where: { status: 'paid', OR: [{ taxInvoice: { is: null } }, ...(emailReady ? [{ taxInvoiceEmailedAt: null }] : [])], updatedAt: { lt: new Date(Date.now() - 2 * 60000) } },
    take: 50, select: { id: true },
  });
  for (const { id } of unfinished) {
    try { await finishPaidProforma(id); out.finished++; } catch (err: any) { out.errors++; logger.error('[ADMIN_ALERT][INVOICING] could not finish a paid proforma', { id, error: err?.message }); }
  }
  return out;
}

// ── Reading ──────────────────────────────────────────────────────────────────────────────────────

export async function getProforma(id: string) {
  const pf = await prisma.proformaInvoice.findUnique({ where: { id }, include: { taxInvoice: { select: { id: true, invoiceNumber: true, sellerGstin: true, createdAt: true } } } });
  if (!pf) throw new InvoicingError(404, 'NOT_FOUND', 'Proforma not found.');
  return pf;
}

const PAGE_SIZE = 25;
export async function listProformas(f: { status?: string; q?: string; page?: number }) {
  const where: Prisma.ProformaInvoiceWhereInput = {};
  if (f.status && f.status !== 'all') where.status = f.status;
  if (f.q) {
    where.OR = [
      { number: { contains: f.q, mode: 'insensitive' } }, { buyerName: { contains: f.q, mode: 'insensitive' } },
      { buyerCompany: { contains: f.q, mode: 'insensitive' } }, { buyerEmail: { contains: f.q, mode: 'insensitive' } },
    ];
  }
  const page = Math.max(1, Math.min(1000, f.page || 1));
  const [total, rows, sums] = await Promise.all([
    prisma.proformaInvoice.count({ where }),
    prisma.proformaInvoice.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { taxInvoice: { select: { id: true, invoiceNumber: true } } } }),
    prisma.proformaInvoice.groupBy({ by: ['status'], _count: { _all: true }, _sum: { totalPaise: true } }),
  ]);
  return { total, page, pageSize: PAGE_SIZE, rows, byStatus: sums.map((s) => ({ status: s.status, count: s._count._all, totalPaise: s._sum.totalPaise || 0 })) };
}

export async function listTaxInvoices(f: { q?: string; page?: number }) {
  const where: Prisma.InvoiceWhereInput = {};
  if (f.q) {
    where.OR = [
      { invoiceNumber: { contains: f.q, mode: 'insensitive' } }, { buyerName: { contains: f.q, mode: 'insensitive' } },
      { buyerEmail: { contains: f.q, mode: 'insensitive' } }, { buyerCompany: { contains: f.q, mode: 'insensitive' } },
    ];
  }
  const page = Math.max(1, Math.min(1000, f.page || 1));
  const [total, rows] = await Promise.all([
    prisma.invoice.count({ where }),
    prisma.invoice.findMany({
      where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE,
      select: { id: true, invoiceNumber: true, userId: true, buyerName: true, buyerCompany: true, buyerEmail: true, buyerGstin: true, amountInr: true, gstAmountInr: true, sellerGstin: true, status: true, createdAt: true, paymentMethod: true, planKey: true, planName: true, emailStatus: true, emailedAt: true, emailError: true, proforma: { select: { id: true, number: true } } },
    }),
  ]);
  return { total, page, pageSize: PAGE_SIZE, rows };
}

/**
 * Staff: email an issued invoice (again) to the buyer, or to another address given. Audited, sent
 * through the one invoice email path, so the console shows the result on the invoice.
 */
export async function resendTaxInvoiceEmail(id: string, input: any, ctx: InvCtx) {
  const inv = await prisma.invoice.findUnique({ where: { id }, select: { id: true, invoiceNumber: true, userId: true, buyerEmail: true } });
  if (!inv) throw new InvoicingError(404, 'NOT_FOUND', 'Invoice not found.');
  const given = input?.email === undefined || input?.email === null || input?.email === '' ? null : text(input.email, 'Email', 200, true);
  const to = String(given || inv.buyerEmail || '').trim().toLowerCase();
  if (!EMAIL_RE.test(to)) throw invalid('The email address is not valid.');
  const r = await emailInvoice(id, { force: true, to });
  if (r.outcome === 'not_found') throw new InvoicingError(404, 'NOT_FOUND', 'Invoice not found.');
  if (r.outcome === 'busy') throw new InvoicingError(409, 'BUSY', 'This invoice is being emailed right now. Try again in a minute.');
  await withAudit(
    { ...ctx, action: 'invoices:tax_invoice_email', targetType: 'Invoice', targetId: id, customerId: inv.userId, reason: `Invoice ${inv.invoiceNumber} emailed to ${to}` },
    async () => ({ result: null, after: { to, outcome: r.outcome, ...(r.error ? { error: r.error } : {}) } }),
  );
  if (r.outcome === 'failed') throw new InvoicingError(502, 'EMAIL_FAILED', r.error || 'The email could not be sent.');
  return prisma.invoice.findUnique({ where: { id }, select: { id: true, emailStatus: true, emailedAt: true, emailError: true } });
}

/** Options for the form: sellable plans for the chosen customer, states, seller readiness. */
export async function formOptions(customerUserId: string | null) {
  const seller = await getSellerProfile();
  const { PLAN_CONFIG } = await import('../../config/plans');
  const builtIn = Object.entries(PLAN_CONFIG).filter(([, p]) => p.price > 0).map(([key, p]) => ({ key, name: p.name, priceInr: p.price, minutes: p.minutes, custom: false }));
  const catalog = await prisma.planCatalog.findMany({
    where: { active: true, OR: [{ customerUserId: null }, ...(customerUserId ? [{ customerUserId }] : [])] },
    select: { key: true, name: true, priceInr: true, minutes: true, customerUserId: true },
    orderBy: { priceInr: 'asc' },
  });
  return {
    plans: [...builtIn, ...catalog.filter((c) => !(PLAN_CONFIG as any)[c.key]).map((c) => ({ key: c.key, name: c.name, priceInr: c.priceInr, minutes: c.minutes, custom: Boolean(c.customerUserId) }))],
    states: Object.entries(GST_STATES).map(([code, name]) => ({ code, name })),
    seller: { tradeName: seller.tradeName, legalName: seller.legalName, gstin: seller.gstin, stateCode: seller.stateCode, defaultSac: seller.defaultSac, gstRegistered: Boolean(seller.gstin), complete: hasInvoiceDetails(seller) },
    gstRate: GST_RATE,
  };
}
