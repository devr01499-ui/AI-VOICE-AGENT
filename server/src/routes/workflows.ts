/**
 * /api/v2/workflows: "After the call" follow-ups of conversational agents (Growth plan and above, up
 * to 5 agents switched on per account) and the flow builder's AI assistant (Enterprise). Design:
 * docs/WORKFLOWS_DESIGN.md. The path keeps its name so links already sent (unsubscribe, event link)
 * keep working.
 *
 *  GET    /access                      what the plan allows: { followUps, assistant, maxActiveFollowUps }
 *  POST   /assistant                   { agentId?, message, history, callFlow, followUps } → reply + checked changes (not saved)
 *  GET    /agents/:agentId             the agent's follow-ups (or an empty draft)
 *  PUT    /agents/:agentId             save { name, description, graph, rules }
 *  POST   /agents/:agentId/status      { status: 'active' | 'paused' }
 *  DELETE /agents/:agentId             delete the follow-ups, their runs and log (connections stay)
 *  POST   /agents/:agentId/hook-token  new secret for the event link (shown once)
 *  POST   /agents/:agentId/test        one test run for the business's own number/email { outcome }
 *  GET    /agents/:agentId/templates/:id  ready draft: real_estate | collections | hr
 *  GET    /runs                        ?agentId=&status=&before=&limit=
 *  POST   /runs/:id/stop
 *  GET    /events                      ?agentId=&runId=&before=&limit=
 *  GET    /connections                 app connections (secrets never returned)
 *  POST   /connections                 add or update { id?, kind, label, config, secret }
 *  POST   /connections/:id/test        check the credentials against the app
 *  DELETE /connections/:id
 *  POST   /opt-outs                    { channel, address }
 *  POST   /hook                        public: Authorization: Bearer wfh_… (the customer's own system)
 *  GET    /unsubscribe                 public: confirmation page from an email link
 *  POST   /unsubscribe                 public: one-click unsubscribe (RFC 8058) or the page's button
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
import { templateDraft } from '../workflows/generator';
import { assistFlow } from '../workflows/flowAssistant';
import { ConnectionError, deleteConnection, listConnections, saveConnection, testConnection } from '../workflows/connections';
import {
  addOptOut, assertFollowUpsPlan, builderAccess, deleteFollowUps, getFollowUps, handleHook, listEvents, listRuns,
  rotateHookToken, saveFollowUps, setFollowUpsStatus, stopRun, testRun, unsubscribe, unsubscribeLinkValid,
} from '../workflows/WorkflowService';

const router = Router();

const limiter = (windowMin: number, max: number, error: string) => rateLimit({
  windowMs: windowMin * 60 * 1000, max, standardHeaders: true, legacyHeaders: false, keyGenerator: getRateLimitKey, validate: false,
  message: { success: false, code: 'TOO_MANY_REQUESTS', error },
});
const readLimiter = limiter(15, 300, 'Too many requests. Please wait a few minutes.');
const writeLimiter = limiter(15, 60, 'Too many changes in a short time. Please wait a few minutes.');
const connectionTestLimiter = limiter(60, 20, 'Too many connection tests. Please wait a while, check the details, then try again.');
const testLimiter = limiter(60, 20, 'Too many test runs in the last hour. Please wait a little.');
// The assistant: 40 messages an hour per account on top of the shared AI limit.
const assistantLimiter = limiter(60, 40, 'You have sent the assistant many messages in the last hour. Please wait a little and try again.');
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
        timeout: [504, 'The assistant took too long. Please try again.'],
        blocked: [422, 'The assistant could not process this text. Please rephrase it.'],
        bad_output: [502, 'The assistant could not make that change. Try saying it another way, one change at a time.'],
      };
      const [status, message] = map[err.kind] || [503, 'The assistant is busy or unavailable right now. Please try again in a minute.'];
      return next(new AppError(status, `AI_${err.kind.toUpperCase()}`, message));
    }
    next(err);
  }
};

const audit = (req: Request, action: string, details: Record<string, unknown> = {}) =>
  logAuditEvent({ workspaceOwnerId: workspaceOf(req), actorUserId: actorOf(req), action, targetId: workspaceOf(req), metadata: details });

router.get('/access', requireAuth, readLimiter, handle((req) => builderAccess(workspaceOf(req))));

router.post('/assistant', requireAuth, requireEditor, assistantLimiter, aiFeatureLimiter, handle(async (req) => {
  const r = await assistFlow(workspaceOf(req), req.body || {});
  audit(req, 'flow_assistant.used', { agentId: typeof req.body?.agentId === 'string' ? req.body.agentId : null, changedCallFlow: Boolean(r.callFlow), changedFollowUps: Boolean(r.followUps) });
  return r;
}));

router.get('/agents/:agentId', requireAuth, readLimiter, handle((req) => getFollowUps(workspaceOf(req), req.params.agentId)));

router.put('/agents/:agentId', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const w = await saveFollowUps(workspaceOf(req), req.params.agentId, req.body || {});
  audit(req, 'follow_ups.saved', { agentId: w.agentId, version: w.version, steps: w.graph.nodes.length });
  return w;
}));

router.post('/agents/:agentId/status', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const w = await setFollowUpsStatus(workspaceOf(req), req.params.agentId, req.body?.status);
  audit(req, 'follow_ups.status', { agentId: w.agentId, status: w.status });
  return w;
}));

router.delete('/agents/:agentId', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const deleted = await deleteFollowUps(workspaceOf(req), req.params.agentId);
  if (deleted) audit(req, 'follow_ups.deleted', { agentId: req.params.agentId });
  return { deleted };
}));

router.post('/agents/:agentId/hook-token', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const t = await rotateHookToken(workspaceOf(req), req.params.agentId);
  audit(req, 'follow_ups.hook_token_rotated', { agentId: req.params.agentId });
  return t;
}));

router.post('/agents/:agentId/test', requireAuth, requireEditor, testLimiter, handle(async (req) => {
  const r = await testRun(workspaceOf(req), req.params.agentId, req.body || {});
  audit(req, 'follow_ups.test_run', { agentId: req.params.agentId });
  return r;
}));

router.get('/agents/:agentId/templates/:id', requireAuth, readLimiter, handle(async (req) => {
  await assertFollowUpsPlan(workspaceOf(req));
  return templateDraft(workspaceOf(req), String(req.params.id), req.params.agentId);
}));

// ─── App connections ─────────────────────────────────────────────────────────

router.get('/connections', requireAuth, readLimiter, handle((req) => listConnections(workspaceOf(req))));

router.post('/connections', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  await assertFollowUpsPlan(workspaceOf(req));
  const c = await saveConnection(workspaceOf(req), req.body || {});
  audit(req, 'follow_ups.connection_saved', { kind: c.kind, connectionId: c.id });
  return c;
}));

router.post('/connections/:id/test', requireAuth, requireEditor, connectionTestLimiter, handle(async (req) => {
  await assertFollowUpsPlan(workspaceOf(req));
  return testConnection(workspaceOf(req), String(req.params.id));
}));

router.delete('/connections/:id', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const deleted = await deleteConnection(workspaceOf(req), String(req.params.id));
  if (!deleted) throw new AppError(404, 'NOT_FOUND', 'Connection not found.');
  audit(req, 'follow_ups.connection_deleted', { connectionId: req.params.id });
  return { deleted };
}));

// ─── Runs ────────────────────────────────────────────────────────────────────

router.get('/runs', requireAuth, readLimiter, handle((req) => listRuns(workspaceOf(req), req.query)));

router.post('/runs/:id/stop', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const stopped = await stopRun(workspaceOf(req), String(req.params.id));
  if (!stopped) throw new AppError(404, 'NOT_FOUND', 'No running follow-ups for that person.');
  return { stopped };
}));

router.get('/events', requireAuth, readLimiter, handle((req) => listEvents(workspaceOf(req), req.query)));

router.post('/opt-outs', requireAuth, requireEditor, writeLimiter, handle(async (req) => {
  const o = await addOptOut(workspaceOf(req), req.body || {});
  audit(req, 'follow_ups.opt_out_added', { channel: o.channel });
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
