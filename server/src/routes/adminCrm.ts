/**
 * Sales CRM API for the admin console, mounted at /api/v2/admin/crm (behind the admin router's
 * origin gate and IP limiter; requireStaff adds the per-staff limit). Logic: admin/crm.ts.
 */
import { Router, Response } from 'express';
import { requireStaff, StaffAuthenticatedRequest } from '../middleware/requireStaff';
import { logger } from '../utils/logger';
import {
  CrmCtx, CrmError, addNote, cancelInvoiceRequest, createAppointment, createDeal, crmStaff, crmStats, decideInvoiceRequest,
  deleteDeal, getDeal, listBoard, listInvoiceRequests, moveDeal, myAppointments, requestInvoice, setAppointmentDone, syncBoard, updateDeal,
} from '../admin/crm';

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
    res.status(err.status).json({ error: err.code, message: err.message });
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
