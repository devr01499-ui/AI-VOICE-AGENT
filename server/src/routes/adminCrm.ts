/**
 * Sales CRM API for the admin console, mounted at /api/v2/admin/crm (behind the admin router's
 * origin gate and IP limiter; requireStaff adds the per-staff limit). Logic: admin/crm.ts.
 */
import { Router, Response } from 'express';
import { requireStaff, StaffAuthenticatedRequest } from '../middleware/requireStaff';
import { logger } from '../utils/logger';
import {
  CrmCtx, CrmError, addNote, cancelInvoiceRequest, createAppointment, createDeal, crmStaff, crmStats, decideInvoiceRequest,
  bulkAssign, deleteDeal, findDuplicates, getDeal, listBoard, listInvoiceRequests, moveDeal, myAppointments, requestInvoice, setAppointmentDone, syncBoard,
  updateAppointment, updateDeal,
} from '../admin/crm';
import { insights, listActivities, listDeals, reports } from '../admin/crmInsights';
import { normalizePhoneNumber } from '../utils/phoneValidator';

export const adminCrmRouter = Router();
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVOICE_STATUSES = ['all', 'pending', 'processing', 'approved', 'rejected', 'cancelled'];

function ctxOf(req: StaffAuthenticatedRequest): CrmCtx {
  const h = req.headers['x-request-id'];
  const rid = Array.isArray(h) ? h[0] : h;
  return { staff: req.staff!, ip: req.ip, userAgent: req.get('User-Agent'), requestId: typeof rid === 'string' && rid.length <= 100 ? rid : undefined };
}

function idParam(req: StaffAuthenticatedRequest, res: Response, name = 'id'): string | null {
  const v = String((req.params as Record<string, string>)[name] || '');
  if (!ID_RE.test(v)) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'Not found.' });
    return null;
  }
  return v;
}

/** Known refusals become their status + plain message; anything else is a logged 500. */
function fail(res: Response, err: any, what: string): void {
  if (err instanceof CrmError || (err?.status && err?.code && typeof err.status === 'number')) {
    res.status(err.status).json({ error: err.code, message: err.message, ...(Array.isArray(err.duplicates) ? { duplicates: err.duplicates } : {}) });
    return;
  }
  logger.error(`[ADMIN_CRM] ${what} failed`, { error: err?.message });
  res.status(500).json({ error: 'INTERNAL_ERROR', message: `Could not ${what}.` });
}

/** GET /crm/board?q=&owner=me|<staffId> : syncs new sign-ups/leads (at most once a minute), then the board. */
adminCrmRouter.get('/board', requireStaff('crm:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    await syncBoard().catch((err) => logger.warn('[ADMIN_CRM] board sync failed (board still shown)', { error: err?.message }));
    const owner = typeof req.query.owner === 'string' ? req.query.owner : '';
    const ownerStaffId = owner === 'me' ? req.staff!.id : ID_RE.test(owner) ? owner : undefined;
    const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : undefined;
    res.status(200).json({ success: true, data: await listBoard({ q, ownerStaffId }) });
  } catch (err) {
    fail(res, err, 'load the board');
  }
});

adminCrmRouter.get('/stats', requireStaff('crm:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    res.status(200).json({ success: true, data: await crmStats(req.staff!.id) });
  } catch (err) {
    fail(res, err, 'load the sales numbers');
  }
});

adminCrmRouter.get('/staff', requireStaff('crm:view'), async (_req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    res.status(200).json({ success: true, data: await crmStaff() });
  } catch (err) {
    fail(res, err, 'load the team');
  }
});

adminCrmRouter.get('/appointments/mine', requireStaff('crm:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    res.status(200).json({ success: true, data: await myAppointments(req.staff!.id) });
  } catch (err) {
    fail(res, err, 'load your reminders');
  }
});

adminCrmRouter.post('/appointments/:id/done', requireStaff('crm:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  try {
    res.status(200).json({ success: true, data: await setAppointmentDone(id, req.body?.done !== false, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'update the reminder');
  }
});

adminCrmRouter.get('/invoice-requests', requireStaff('crm:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const status = typeof req.query.status === 'string' ? req.query.status : 'pending';
  if (!INVOICE_STATUSES.includes(status)) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: `status must be one of ${INVOICE_STATUSES.join(', ')}.` });
    return;
  }
  try {
    res.status(200).json({ success: true, data: await listInvoiceRequests({ status }) });
  } catch (err) {
    fail(res, err, 'load invoice requests');
  }
});

adminCrmRouter.post('/invoice-requests/:id/decision', requireStaff('crm:invoice_approve'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  try {
    res.status(200).json({ success: true, data: await decideInvoiceRequest(id, req.body || {}, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'decide the invoice request');
  }
});

adminCrmRouter.post('/invoice-requests/:id/cancel', requireStaff('crm:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  try {
    res.status(200).json({ success: true, data: await cancelInvoiceRequest(id, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'cancel the invoice request');
  }
});

/** GET /crm/deals : list view (filters, sort, pages). See listDeals for the query. */
adminCrmRouter.get('/deals', requireStaff('crm:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    await syncBoard().catch((err) => logger.warn('[ADMIN_CRM] board sync failed (list still shown)', { error: err?.message }));
    res.status(200).json({ success: true, data: await listDeals(req.query as Record<string, unknown>, req.staff!.id) });
  } catch (err) {
    fail(res, err, 'load the list');
  }
});

/** GET /crm/duplicates?email=&phone=&exclude= : cards that already have this email or phone (live check in forms). */
adminCrmRouter.get('/duplicates', requireStaff('crm:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const email = typeof req.query.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(req.query.email.trim()) ? req.query.email.trim().toLowerCase() : null;
    const rawPhone = typeof req.query.phone === 'string' ? req.query.phone.trim() : '';
    const p = rawPhone ? normalizePhoneNumber(rawPhone) : null;
    const exclude = typeof req.query.exclude === 'string' && ID_RE.test(req.query.exclude) ? req.query.exclude : undefined;
    res.status(200).json({ success: true, data: await findDuplicates({ email, phone: p && p.ok ? p.e164 : null }, exclude) });
  } catch (err) {
    fail(res, err, 'check for duplicates');
  }
});

/** POST /crm/deals/bulk-assign { ids, ownerStaffId|null } */
adminCrmRouter.post('/deals/bulk-assign', requireStaff('crm:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    res.status(200).json({ success: true, data: await bulkAssign(req.body || {}, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'assign the cards');
  }
});

/** GET /crm/activities?when=overdue|today|upcoming|done&scope=mine|all&page= */
adminCrmRouter.get('/activities', requireStaff('crm:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    res.status(200).json({ success: true, data: await listActivities(req.query as Record<string, unknown>, req.staff!.id) });
  } catch (err) {
    fail(res, err, 'load the activities');
  }
});

/** PATCH /crm/appointments/:id { dueAt?, kind?, note?, staffId? } : reschedule / snooze / reassign. */
adminCrmRouter.patch('/appointments/:id', requireStaff('crm:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  try {
    res.status(200).json({ success: true, data: await updateAppointment(id, req.body || {}, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'change the reminder');
  }
});

/** GET /crm/insights?scope=mine|all : smart suggestions, worst first. */
adminCrmRouter.get('/insights', requireStaff('crm:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    await syncBoard().catch(() => { /* suggestions still shown */ });
    res.status(200).json({ success: true, data: await insights({ staffId: req.staff!.id, mine: req.query.scope !== 'all' }) });
  } catch (err) {
    fail(res, err, 'load the suggestions');
  }
});

/** GET /crm/reports?days=30|90|180|365 : pipeline, forecast, funnel, sources, team, lost reasons. */
adminCrmRouter.get('/reports', requireStaff('crm:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    res.status(200).json({ success: true, data: await reports(req.query.days) });
  } catch (err) {
    fail(res, err, 'load the reports');
  }
});

adminCrmRouter.post('/deals', requireStaff('crm:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    res.status(201).json({ success: true, data: await createDeal(req.body || {}, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'add the card');
  }
});

adminCrmRouter.get('/deals/:id', requireStaff('crm:view'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  try {
    res.status(200).json({ success: true, data: await getDeal(id) });
  } catch (err) {
    fail(res, err, 'open the card');
  }
});

adminCrmRouter.patch('/deals/:id', requireStaff('crm:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  try {
    res.status(200).json({ success: true, data: await updateDeal(id, req.body || {}, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'save the card');
  }
});

adminCrmRouter.post('/deals/:id/move', requireStaff('crm:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  try {
    res.status(200).json({ success: true, data: await moveDeal(id, req.body || {}, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'move the card');
  }
});

adminCrmRouter.post('/deals/:id/notes', requireStaff('crm:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  try {
    res.status(201).json({ success: true, data: await addNote(id, req.body || {}, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'save the note');
  }
});

adminCrmRouter.post('/deals/:id/appointments', requireStaff('crm:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  try {
    res.status(201).json({ success: true, data: await createAppointment(id, req.body || {}, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'set the reminder');
  }
});

adminCrmRouter.post('/deals/:id/invoice-requests', requireStaff('crm:edit'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  try {
    res.status(201).json({ success: true, data: await requestInvoice(id, req.body || {}, ctxOf(req)) });
  } catch (err) {
    fail(res, err, 'request the invoice');
  }
});

/** DELETE /crm/deals/:id { reason } : erasure of a prospect card (and its website lead). */
adminCrmRouter.delete('/deals/:id', requireStaff('crm:delete'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  const id = idParam(req, res);
  if (!id) return;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: 'A reason (3-500 characters) is required.' });
    return;
  }
  try {
    await deleteDeal(id, reason, ctxOf(req));
    res.status(200).json({ success: true, data: { id, deleted: true } });
  } catch (err) {
    fail(res, err, 'delete the card');
  }
});
