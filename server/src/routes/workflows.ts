/**
 * /api/v2/workflows — the account's one workflow (Enterprise). Design: docs/WORKFLOWS_DESIGN.md.
 *
 *  GET    /                         the workflow (or an empty draft) + whether the plan allows it
 *  PUT    /                         save { name, description, graph, rules }
 *  POST   /status                   { status: 'active' | 'paused' }
 *  DELETE /                         delete the workflow, its runs and log (connections stay)
 *  POST   /hook-token               new secret for the event URL (shown once)
 *  POST   /generate                 { description } → AI draft (not saved; the business edits, then saves)
 *  GET    /templates/:id            ready draft: real_estate | collections | hr
 *  GET    /connections              app connections (secrets never returned)
 *  POST   /connections              add or update { id?, kind, label, config, secret }
 *  POST   /connections/:id/test     check the credentials against the app
 *  DELETE /connections/:id
 *  POST   /runs/import              { rows: [{ phone, email, name, vars, reference }], whatsappOptIn, optInSource }
 *  POST   /runs/test                one run for the business's own number/email
 *  GET    /runs                     ?status=&before=&limit=
 *  POST   /runs/:id/stop
 *  GET    /events                   ?runId=&before=&limit=
 *  POST   /opt-outs                 { channel, address }
 *  POST   /hook                     public: Authorization: Bearer wfh_… (the customer's own system)
 *  GET    /unsubscribe              public: confirmation page from an email link
 *  POST   /unsubscribe              public: one-click unsubscribe (RFC 8058) or the page's button
 *
 * Signed-in routes act on the workspace owner's account (effectiveWorkspaceId); changes need an
 * editor; every route is rate limited.
 */
import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth, requireEditor } from '../middleware/auth';
import { aiFeatureLimiter, getRateLimitKey, webhookRateLimiter } from '../middleware/rateLimiter';
import { TextModelError } from '../services/ai/textModel';
import { AppError } from '../types/errors';
import { logAuditEvent } from '../utils/auditLogger';
import { generateDraft, templateDraft } from '../workflows/generator';
import { ConnectionError, deleteConnection, listConnections, saveConnection, testConnection } from '../workflows/connections';
import {
  addOptOut, assertEnterprise, deleteWorkflow, getWorkflow, handleHook, importList, listEvents, listRuns,
  rotateHookToken, saveWorkflow, setWorkflowStatus, stopRun, testRun, unsubscribe, unsubscribeLinkValid,
} from '../workflows/WorkflowService';

const router = Router();

const limiter = (windowMin: number, max: number, error: string) => rateLimit({
  windowMs: windowMin * 60 * 1000, max, standardHeaders: true, legacyHeaders: false, keyGenerator: getRateLimitKey, validate: false,
  message: { success: false, code: 'TOO_MANY_REQUESTS', error },
});
const readLimiter = limiter(15, 300, 'Too many requests. Please wait a few minutes.');
const writeLimiter = limiter(15, 60, 'Too many changes in a short time. Please wait a few minutes.');
const connectionTestLimiter = limiter(60, 20, 'Too many connection tests. Please wait a while, check the details, then try again.');
const importLimiter = limiter(60, 20, 'Too many uploads in the last hour. Please wait a little.');
const publicLimiter = limiter(15, 60, 'Too many requests.');

const workspaceOf = (req: Request): string => (req as any).effectiveWorkspaceId || (req as any).userId;
const actorOf = (req: Request): string => (req as any).userId;

/** Wraps a handler; app-connection problems are the customer's to fix, so they come back as 400. */
const handle = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await fn(req, res);
    if (!res.headersSent) res.json({ success: true, data });
  } catch (err) {
    if (err instanceof ConnectionError) return next(new AppError(400, 'CONNECTION_ERROR', err.message));
    if (err instanceof TextModelError) {
      const map: Record<string, [number, string]> = {
        timeout: [504, 'The AI builder took too long. Please try again.'],
        blocked: [422, 'The AI builder could not process this text. Please rephrase it.'],
        bad_output: [502, 'The AI could not turn this description into a workflow. Try again, one step per line.'],
      };
      const [status, message] = map[err.kind] || [503, 'The AI builder is busy or unavailable right now. Please try again in a minute.'];
      return next(new AppError(status, `AI_${err.kind.toUpperCase()}`, message));
    }
    next(err);
  }
};

const audit = (req: Request, action: string, details: Record<string, unknown> = {}) =>
  logAuditEvent({ workspaceOwnerId: workspaceOf(req), actorUserId: actorOf(req), action, targetId: workspaceOf(req), metadata: details });

router.get('/', requireAuth, readLimiter, handle((req) => getWorkflow(workspaceOf(req))));

router.put('/', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const w = await saveWorkflow(workspaceOf(req), req.body || {});
  audit(req, 'workflow.saved', { version: w.version, steps: w.graph.nodes.length });
  return w;
}));

router.post('/status', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const w = await setWorkflowStatus(workspaceOf(req), req.body?.status);
  audit(req, 'workflow.status', { status: w.status });
  return w;
}));

router.delete('/', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const deleted = await deleteWorkflow(workspaceOf(req));
  if (deleted) audit(req, 'workflow.deleted');
  return { deleted };
}));

router.post('/hook-token', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const t = await rotateHookToken(workspaceOf(req));
  audit(req, 'workflow.hook_token_rotated');
  return t;
}));

router.post('/generate', requireAuth, requireEditor, aiFeatureLimiter, handle(async (req) => {
  await assertEnterprise(workspaceOf(req));
  return generateDraft(workspaceOf(req), req.body || {});
}));

router.get('/templates/:id', requireAuth, readLimiter, handle(async (req) => {
  await assertEnterprise(workspaceOf(req));
  return templateDraft(workspaceOf(req), String(req.params.id));
}));

// ─── App connections ─────────────────────────────────────────────────────────

router.get('/connections', requireAuth, readLimiter, handle((req) => listConnections(workspaceOf(req))));

router.post('/connections', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  await assertEnterprise(workspaceOf(req));
  const c = await saveConnection(workspaceOf(req), req.body || {});
  audit(req, 'workflow.connection_saved', { kind: c.kind, connectionId: c.id });
  return c;
}));

router.post('/connections/:id/test', requireAuth, requireEditor, connectionTestLimiter, handle(async (req) => {
  await assertEnterprise(workspaceOf(req));
  return testConnection(workspaceOf(req), String(req.params.id));
}));

router.delete('/connections/:id', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const deleted = await deleteConnection(workspaceOf(req), String(req.params.id));
  if (!deleted) throw new AppError(404, 'NOT_FOUND', 'Connection not found.');
  audit(req, 'workflow.connection_deleted', { connectionId: req.params.id });
  return { deleted };
}));

// ─── Runs ────────────────────────────────────────────────────────────────────

router.post('/runs/import', requireAuth, requireEditor, importLimiter, handle(async (req) => {
  const r = await importList(workspaceOf(req), req.body || {});
  audit(req, 'workflow.list_imported', { started: r.started, skipped: r.skippedCount, whatsappOptIn: req.body?.whatsappOptIn === true });
  return r;
}));

router.post('/runs/test', requireAuth, requireEditor, importLimiter, handle(async (req) => {
  const r = await testRun(workspaceOf(req), req.body || {});
  audit(req, 'workflow.test_run');
  return r;
}));

router.get('/runs', requireAuth, readLimiter, handle((req) => listRuns(workspaceOf(req), req.query)));

router.post('/runs/:id/stop', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const stopped = await stopRun(workspaceOf(req), String(req.params.id));
  if (!stopped) throw new AppError(404, 'NOT_FOUND', 'No running workflow for that person.');
  return { stopped };
}));

router.get('/events', requireAuth, readLimiter, handle((req) => listEvents(workspaceOf(req), req.query)));

router.post('/opt-outs', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const o = await addOptOut(workspaceOf(req), req.body || {});
  audit(req, 'workflow.opt_out_added', { channel: o.channel });
  return o;
}));

// ─── Public: event trigger and email unsubscribe ─────────────────────────────

router.post('/hook', webhookRateLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const header = String(req.headers.authorization || '');
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const r = await handleHook(token, req.body || {});
    if (r.ok) return res.status(202).json({ success: true, data: { runId: r.runId } });
    if (r.reason === 'unauthorized') return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Missing or wrong workflow secret.' } });
    return res.status(409).json({ success: false, error: { code: 'NOT_STARTED', message: r.reason } });
  } catch (err) { next(err); }
});

const page = (title: string, body: string) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px;color:#111}button{font:inherit;padding:10px 18px;border-radius:8px;border:0;background:#111;color:#fff;cursor:pointer}</style></head><body>${body}</body></html>`;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const INVALID_LINK_PAGE = page('Link not valid', '<h1>This link is not valid</h1><p>Reply to the email and ask the business to stop, or use the link from the latest email.</p>');

// GET never changes anything (mail scanners open links): it shows a button that POSTs.
router.get('/unsubscribe', publicLimiter, (req: Request, res: Response) => {
  const q = req.query as Record<string, string>;
  // A broken or edited link says so instead of offering a button that cannot work.
  if (!unsubscribeLinkValid(q.u, q.e, q.s)) return res.status(400).type('html').send(INVALID_LINK_PAGE);
  const action = `?u=${encodeURIComponent(String(q.u || ''))}&e=${encodeURIComponent(String(q.e || ''))}&s=${encodeURIComponent(String(q.s || ''))}`;
  res.type('html').send(page('Unsubscribe', `<h1>Stop these emails?</h1><p>${escapeHtml(String(q.e || ''))} will get no more automated emails from this business.</p><form method="post" action="${escapeHtml(action)}"><button type="submit">Unsubscribe</button></form>`));
});

router.post('/unsubscribe', publicLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = req.query as Record<string, string>;
    const ok = await unsubscribe(q.u, q.e, q.s);
    res.status(ok ? 200 : 400).type('html').send(ok
      ? page('Unsubscribed', '<h1>You are unsubscribed</h1><p>You will get no more automated emails from this business.</p>')
      : INVALID_LINK_PAGE);
  } catch (err) { next(err); }
});

export default router;
