/**
 * Test data cleanup API, mounted at /api/v2/admin/cleanup (behind the admin router's origin gate and
 * IP limiter; requireStaff adds the per-staff limit). Owner only. Logic: admin/testCleanup.ts,
 * docs/TEST_DATA_CLEANUP.md.
 */
import { Router, Response } from 'express';
import { requireStaff, StaffAuthenticatedRequest } from '../middleware/requireStaff';
import { logger } from '../utils/logger';
import { CleanupCtx, CleanupError, customerDeletePreview, deleteCustomerAccount, deleteTestAccounts, deleteTestPayments, listCleanupAccounts, listCleanupPayments, matchCleanupAccounts } from '../admin/testCleanup';

export const adminCleanupRouter = Router();

function ctxOf(req: StaffAuthenticatedRequest): CleanupCtx {
  const h = req.headers['x-request-id'];
  const rid = Array.isArray(h) ? h[0] : h;
  return { staff: req.staff!, ip: req.ip, userAgent: req.get('User-Agent'), requestId: typeof rid === 'string' && rid.length <= 100 ? rid : undefined };
}

function fail(res: Response, err: any, what: string): void {
  if (err instanceof CleanupError) { res.status(err.status).json({ error: err.code, message: err.message }); return; }
  logger.error(`[ADMIN_CLEANUP] ${what} failed`, { error: err?.message });
  res.status(500).json({ error: 'INTERNAL_ERROR', message: `Could not ${what}.` });
}

const q = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : undefined);
const page = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 1);

adminCleanupRouter.get('/accounts', requireStaff('data:test_cleanup'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try {
    res.status(200).json({ success: true, data: await listCleanupAccounts({ filter: req.query.filter === 'all' ? 'all' : 'likely', q: q(req.query.q), page: page(req.query.page) }) });
  } catch (err) { fail(res, err, 'load accounts'); }
});

// Pasted list of emails -> exactly those accounts (read-only; POST because the list can be long).
adminCleanupRouter.post('/accounts/match', requireStaff('data:test_cleanup'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try { res.status(200).json({ success: true, data: await matchCleanupAccounts(req.body || {}) }); } catch (err) { fail(res, err, 'find the accounts'); }
});

adminCleanupRouter.post('/accounts/delete', requireStaff('data:test_cleanup'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try { res.status(200).json({ success: true, data: await deleteTestAccounts(req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'delete the accounts'); }
});

adminCleanupRouter.get('/payments', requireStaff('data:test_cleanup'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try { res.status(200).json({ success: true, data: await listCleanupPayments({ q: q(req.query.q), page: page(req.query.page) }) }); } catch (err) { fail(res, err, 'load payments'); }
});

adminCleanupRouter.post('/payments/delete', requireStaff('data:test_cleanup'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try { res.status(200).json({ success: true, data: await deleteTestPayments(req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'delete the payments'); }
});

/**
 * Delete one customer from the Customers page, mounted at /api/v2/admin/customers:
 *   GET  /api/v2/admin/customers/:id/delete-preview
 *   POST /api/v2/admin/customers/:id/delete  { confirmEmail, reason, deletePayments }
 * Owner and admin (customers:delete). Same complete deletion as the cleanup tool; audited as customers:delete.
 */
export const adminCustomerDeleteRouter = Router();
const idOf = (req: StaffAuthenticatedRequest) => String(req.params.id || '');

adminCustomerDeleteRouter.get('/:id/delete-preview', requireStaff('customers:delete'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try { res.status(200).json({ success: true, data: await customerDeletePreview(idOf(req)) }); } catch (err) { fail(res, err, 'load the customer'); }
});

adminCustomerDeleteRouter.post('/:id/delete', requireStaff('customers:delete'), async (req: StaffAuthenticatedRequest, res: Response): Promise<void> => {
  try { res.status(200).json({ success: true, data: await deleteCustomerAccount(idOf(req), req.body || {}, ctxOf(req)) }); } catch (err) { fail(res, err, 'delete the customer'); }
});
