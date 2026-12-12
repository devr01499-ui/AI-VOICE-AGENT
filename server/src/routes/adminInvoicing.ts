/**
 * Invoicing API for the admin console, mounted at /api/v2/admin/invoicing (behind the admin
 * router's origin gate and IP limiter; requireStaff adds the per-staff limit). Logic:
 * admin/invoicing/*. docs/INVOICING.md.
 */
import { Router, Response } from 'express';
import { requireStaff, StaffAuthenticatedRequest } from '../middleware/requireStaff';
import { logger } from '../utils/logger';
import {
  InvCtx, InvoicingError, attachProformaToAccount, cancelProforma, createProforma, formOptions, getProforma, listProformas,
  listTaxInvoices, previewProforma, proformaPdf, recordOfflinePayment, resendTaxInvoiceEmail, sendProforma, taxInvoicePdf, updateDraftProforma,
} from '../admin/invoicing/proforma';
import { SellerError, getSellerProfile, hasInvoiceDetails, isTaxInvoiceReady, updateSellerProfile } from '../admin/invoicing/seller';
import { prisma } from '../lib/prisma';
import { PaymentVerificationError } from '../services/BillingService';

export const adminInvoicingRouter = Router();
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ['all', 'draft', 'sending', 'sent', 'paid', 'expired', 'cancelled'];

function ctxOf(req: StaffAuthenticatedRequest): InvCtx {
  const h = req.headers['x-request-id'];
  const rid = Array.isArray(h) ? h[0] : h;
  return { staff: req.staff!, ip: req.ip, userAgent: req.get('User-Agent'), requestId: typeof rid === 'string' && rid.length <= 100 ? rid : undefined };
}

function idParam(req: StaffAuthenticatedRequest, res: Response): string | null {
  const v = String(req.params.id || '');
  if (!ID_RE.test(v)) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Not found.' });
    return null;
  }
  return v;
}

/** Known refusals become their status + plain message; anything else is a logged 500. */
function fail(res: Response, err: any, what: string): void {
  // Our refusals, and the payment gateway's own (e.g. 502 "Razorpay could not create the link").
  const known = err instanceof InvoicingError || err instanceof SellerError || err instanceof PaymentVerificationError;
  if (known || (typeof err?.status === 'number' && typeof err?.code === 'string' && err.status >= 400 && err.status < 500)) {
    res.status(err.status).json({ error: err.code, message: err.message });
    return;
  }
  logger.error(`[ADMIN_INVOICING] ${what} failed`, { error: err?.message });
  res.status(500).json({ error: 'INTERNAL_ERROR', message: `Could not ${what}.` });
}

const q = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : undefined);
const page = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 1);

function sendPdf(res: Response, filename: string, pdf: Buffer, download: boolean): void {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(200).send(pdf);
}

// ── Seller details ──
adminInvoicingRouter.get('/seller', requireStaff('invoices:view'), async (_req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const s = await getSellerProfile();
    res.status(200).json({ success: true, data: { ...s, complete: hasInvoiceDetails(s), gstRegistered: Boolean(s.gstin), taxInvoiceReady: isTaxInvoiceReady(s), gstinFromEnv: Boolean(process.env.COMPANY_GSTIN) } });
  } catch (err) { fail(res, err, 'load the seller details'); }
});

adminInvoicingRouter.put('/seller', requireStaff('invoices:settings'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const s = await updateSellerProfile(req.body || {}, ctxOf(req));
    res.status(200).json({ success: true, data: { ...s, complete: hasInvoiceDetails(s), gstRegistered: Boolean(s.gstin), taxInvoiceReady: isTaxInvoiceReady(s) } });
  } catch (err) { fail(res, err, 'save the seller details'); }
});

// ── Form helpers ──
adminInvoicingRouter.get('/form-options', requireStaff('invoices:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const c = typeof req.query.customerId === 'string' && ID_RE.test(req.query.customerId) ? req.query.customerId : null;
  try { res.status(200).json({ success: true, data: await formOptions(c) }); } catch (err) { fail(res, err, 'load the form options'); }
});

/** Customer picker: name / email / company search (max 10). */
adminInvoicingRouter.get('/customers', requireStaff('invoices:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const term = q(req.query.q);
  if (!term || term.length < 2) { res.status(200).json({ success: true, data: [] }); return; }
  try {
    const rows = await prisma.user.findMany({
      where: { OR: [{ email: { contains: term, mode: 'insensitive' } }, { fullName: { contains: term, mode: 'insensitive' } }] },
      select: { id: true, email: true, fullName: true, contactNumber: true, companyGstin: true, accountStatus: true },
      take: 10,
      orderBy: { createdAt: 'desc' },
    });
    res.status(200).json({ success: true, data: rows });
  } catch (err) { fail(res, err, 'search customers'); }
});

adminInvoicingRouter.post('/proformas/preview', requireStaff('invoices:create'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try { res.status(200).json({ success: true, data: await previewProforma(req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'work out the totals'); }
});

// ── Proformas ──
adminInvoicingRouter.get('/proformas', requireStaff('invoices:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const status = typeof req.query.status === 'string' && STATUSES.includes(req.query.status) ? req.query.status : 'all';
  try { res.status(200).json({ success: true, data: await listProformas({ status, q: q(req.query.q), page: page(req.query.page) }) }); } catch (err) { fail(res, err, 'load proformas'); }
});

adminInvoicingRouter.post('/proformas', requireStaff('invoices:create'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try { res.status(201).json({ success: true, data: await createProforma(req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'create the proforma'); }
});

adminInvoicingRouter.get('/proformas/:id', requireStaff('invoices:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res); if (!id) return;
  try { res.status(200).json({ success: true, data: await getProforma(id) }); } catch (err) { fail(res, err, 'load the proforma'); }
});

adminInvoicingRouter.patch('/proformas/:id', requireStaff('invoices:create'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res); if (!id) return;
  try { res.status(200).json({ success: true, data: await updateDraftProforma(id, req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'save the draft'); }
});

adminInvoicingRouter.post('/proformas/:id/send', requireStaff('invoices:create'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res); if (!id) return;
  try { res.status(200).json({ success: true, data: await sendProforma(id, req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'send the proforma'); }
});

adminInvoicingRouter.post('/proformas/:id/cancel', requireStaff('invoices:create'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res); if (!id) return;
  try { res.status(200).json({ success: true, data: await cancelProforma(id, req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'cancel the proforma'); }
});

adminInvoicingRouter.post('/proformas/:id/record-payment', requireStaff('invoices:record_payment'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res); if (!id) return;
  try { res.status(200).json({ success: true, data: await recordOfflinePayment(id, req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'record the payment'); }
});

adminInvoicingRouter.post('/proformas/:id/attach-account', requireStaff('invoices:record_payment'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res); if (!id) return;
  try { res.status(200).json({ success: true, data: await attachProformaToAccount(id, req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'link the account'); }
});

adminInvoicingRouter.get('/proformas/:id/pdf', requireStaff('invoices:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res); if (!id) return;
  try {
    const pf = await getProforma(id);
    sendPdf(res, `${pf.number}.pdf`, await proformaPdf(pf), req.query.download === '1');
  } catch (err) { fail(res, err, 'make the PDF'); }
});

// ── Tax invoices (every sale: website purchases and paid proformas) ──
adminInvoicingRouter.get('/tax-invoices', requireStaff('invoices:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try { res.status(200).json({ success: true, data: await listTaxInvoices({ q: q(req.query.q), page: page(req.query.page) }) }); } catch (err) { fail(res, err, 'load tax invoices'); }
});

adminInvoicingRouter.get('/tax-invoices/:id/pdf', requireStaff('invoices:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res); if (!id) return;
  try {
    const built = await taxInvoicePdf(id);
    if (!built) { res.status(404).json({ error: 'NOT_FOUND', message: 'Invoice not found.' }); return; }
    sendPdf(res, `${built.number}.pdf`, built.pdf, req.query.download === '1');
  } catch (err) { fail(res, err, 'make the PDF'); }
});

/** Email the invoice (again) to the buyer, or to another address in { email }. Audited. */
adminInvoicingRouter.post('/tax-invoices/:id/email', requireStaff('invoices:create'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res); if (!id) return;
  try { res.status(200).json({ success: true, data: await resendTaxInvoiceEmail(id, req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'email the invoice'); }
});
