import crypto from 'crypto';
import { Router } from 'express';
import { z } from 'zod';
import { CallController } from '../controllers/CallController';
import { validateBody, validateParams } from '../middleware/validation';
import { getUserIdFromRequest } from '../utils/auth';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';
import { sensitiveOperationsLimiter, callActionLimiter } from '../middleware/rateLimiter';
import { requireAuth, requireEditor } from '../middleware/auth';
import { requireCallingMinutes } from '../middleware/planValidation';
import { getWebhookSigningSecret } from '../utils/security';
import { ADMIN_EMAIL } from '../config/constants';
import { isAllowedRecordingUrl } from '../services/RecordingService';
import { getWorkspaceDayBounds } from '../lib/calendar/timezone';
import { parseDateRange } from '../utils/queryDates';

const router = Router();

/** Calls belong to the workspace, so team members see and act on its calls (audit #88). */
const workspaceOf = (req: any): string | null => req.effectiveWorkspaceId || getUserIdFromRequest(req);

// ─── Validation Schemas ──────────────────────────

const initiateCallSchema = z.object({
  phoneNumber: z
    .string()
    .min(7, 'Phone number too short')
    .max(16, 'Phone number too long'),
  agentId: z.guid('agentId must be a valid UUID'),
  userId: z.string().optional(),
  fromPhoneNumber: z.string().optional(),
  record: z.boolean().optional(),
  isRecordingEnabled: z.boolean().optional(),
  userData: z.record(z.string(), z.unknown()).optional(),
  maxDuration: z.number().int().min(30).max(7200).optional(),
});

const callIdParamSchema = z.object({
  callId: z.guid('callId must be a valid UUID'),
});

// ─── Routes ──────────────────────────────────────



/** GET /api/v2/calls — List all calls (isolated to the authenticated userId). */
router.get(
  '/',
  async (req, res, next) => {
    try {
      const userId = (req as any).effectiveWorkspaceId || (req as any).userId || ((req as any).user && (req as any).user.id);
      if (!userId) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return;
      }

      const { status, direction, search, agentId, batchId, dateRange, startDate, endDate } = req.query as {
        status?: string;
        direction?: string;
        search?: string;
        agentId?: string;
        batchId?: string;
        dateRange?: string;
        startDate?: string;
        endDate?: string;
      };

      const limitParam = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;
      const safeLimit = Math.min(isNaN(limitParam) ? 50 : Math.max(1, limitParam), 500);

      const offsetParam = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;
      const safeOffset = isNaN(offsetParam) ? 0 : Math.max(0, offsetParam);

      const where: any = {
        userId: userId,
      };

      if (batchId && batchId !== 'all') {
        where.batchId = batchId;
      }

      if (direction === 'inbound' || direction === 'outbound') {
        where.callDirection = direction;
      }

      if (status && status !== 'all') {
        where.status = status;
      }

      if (agentId && agentId !== 'all') {
        where.agentId = agentId;
      }

      if (search && search.trim()) {
        const q = search.trim();
        where.OR = [
          { recipientPhoneNumber: { contains: q } },
          { fromPhoneNumber: { contains: q } },
          { summary: { contains: q } },
        ];
      }

      if (dateRange && dateRange !== 'all') {
        const now = new Date();
        const start = new Date();
        if (dateRange === 'today') {
          // Start of today in India, not in the server's UTC clock (audit #92: calls between 00:00 and
          // 05:30 IST were missing from Today).
          const istDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
          start.setTime(getWorkspaceDayBounds(istDate, 'Asia/Kolkata').startUtc.getTime());
        } else if (dateRange === '7d') {
          start.setDate(now.getDate() - 7);
        } else if (dateRange === '30d') {
          start.setDate(now.getDate() - 30);
        }
        where.createdAt = { gte: start };
      } else if (startDate || endDate) {
        const range = parseDateRange(startDate, endDate); // audit #161: a bad date is a 400, not a 500
        if (!range.ok) {
          res.status(400).json({ success: false, error: range.error });
          return;
        }
        where.createdAt = {};
        if (range.start) where.createdAt.gte = range.start;
        if (range.end) where.createdAt.lte = range.end;
      }

      // U5 KPI strip: totals for the WHOLE filtered list (not just the page loaded), first page only.
      // Grouped by duration so billed minutes follow the billing rule exactly (every started minute of
      // a connected call, at least 1; never-connected calls cost nothing) without reading every row.
      const wantSummary = req.query.summary === '1' && safeOffset === 0;
      const summaryPromise = wantSummary
        ? prisma.call.groupBy({ by: ['durationSeconds'], where, _count: { _all: true } })
        : Promise.resolve(null);

      const [totalCount, calls, durationGroups] = await Promise.all([
        prisma.call.count({ where }),
        // Only the columns the list sends. Full transcripts are NOT read here: they were loaded for up to
        // 100 calls on every Call History / Agents page open, only to answer "has a transcript".
        prisma.call.findMany({
          where,
          select: {
            id: true,
            batchId: true,
            agentId: true,
            callDirection: true,
            fromPhoneNumber: true,
            recipientPhoneNumber: true,
            status: true,
            startTime: true,
            endTime: true,
            durationSeconds: true,
            recordingUrl: true,
            summary: true,
            sentiment: true,
            endReason: true,
            endDetail: true,
            endedBy: true,
            createdAt: true,
            agent: {
              select: {
                name: true,
              },
            },
            batch: {
              select: {
                id: true,
                name: true,
              },
            },
            batchRecipients: {
              select: {
                lastError: true,
                lastErrorCode: true,
              },
              take: 1,
            },
            transcriptSegments: {
              select: { id: true },
              take: 1,
            },
            execution: {
              select: { recordingUrl: true },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: safeLimit,
          skip: safeOffset,
        }),
        summaryPromise,
      ]);

      // Which of these calls have a stored transcript: the database compares, only ids come back.
      const withExecTranscript = new Set<string>();
      const needCheck = calls.filter((c) => !(c.transcriptSegments && c.transcriptSegments.length > 0)).map((c) => c.id);
      if (needCheck.length > 0) {
        const rows = await prisma.execution.findMany({
          where: { callId: { in: needCheck }, transcript: { notIn: ['', '[]'] } },
          select: { callId: true },
        });
        for (const r of rows) withExecTranscript.add(r.callId);
      }

      let summary: { calls: number; connected: number; connectRatePct: number; billedMinutes: number; talkSeconds: number; averageSeconds: number } | undefined;
      if (durationGroups) {
        let connected = 0;
        let billedMinutes = 0;
        let talkSeconds = 0;
        for (const g of durationGroups) {
          const sec = g.durationSeconds ?? 0;
          const n = g._count._all;
          if (sec > 0) {
            connected += n;
            talkSeconds += sec * n;
            billedMinutes += Math.max(1, Math.ceil(sec / 60)) * n;
          }
        }
        summary = {
          calls: totalCount,
          connected,
          connectRatePct: totalCount ? Math.round((connected / totalCount) * 1000) / 10 : 0,
          billedMinutes,
          talkSeconds,
          averageSeconds: connected ? Math.round(talkSeconds / connected) : 0,
        };
      }

      const normalizedCalls = calls.map((c) => {
        const durationSec = c.durationSeconds ?? 0;
        // Billing rule: every started minute of a connected call, at least 1 (0 when it never connected).
        const billedMins = durationSec > 0 ? Math.max(1, Math.ceil(durationSec / 60)) : 0;
        const inbound = c.callDirection === 'inbound';
        // Inbound rows store the caller in fromPhoneNumber and our number in recipientPhoneNumber.
        const contact = (inbound ? c.fromPhoneNumber : c.recipientPhoneNumber) || null;
        const business = (inbound ? c.recipientPhoneNumber : c.fromPhoneNumber) || null;
        const hasTrans = (c.transcriptSegments && c.transcriptSegments.length > 0) || withExecTranscript.has(c.id);
        const recUrl = c.recordingUrl || c.execution?.recordingUrl || null;
        const recipientRecord = c.batchRecipients?.[0];

        return {
          id: c.id,
          batchId: c.batchId || null,
          batchName: c.batch?.name || null,
          direction: (inbound ? 'inbound' : 'outbound') as 'inbound' | 'outbound',
          callDirection: inbound ? 'inbound' : 'outbound',
          contactNumber: contact || '—',
          businessNumber: business || '—',
          // Fields the dashboard filters on (audit #76: agent call counts, contact history and the
          // inbound test-call radar read these, and the list never sent them).
          agentId: c.agentId,
          agent: { name: c.agent?.name || 'Voice Agent' },
          phoneNumber: contact,
          recipientPhoneNumber: c.recipientPhoneNumber || null,
          fromPhoneNumber: c.fromPhoneNumber || null,
          agentName: c.agent?.name || 'Voice Agent',
          status: c.status,
          startedAt: c.startTime ? c.startTime.toISOString() : (c.createdAt ? c.createdAt.toISOString() : null),
          endedAt: c.endTime ? c.endTime.toISOString() : null,
          durationSeconds: durationSec,
          duration: durationSec,
          billedMinutes: billedMins,
          hasTranscript: hasTrans,
          // The carrier link never leaves the server: play via GET /calls/:id/recording-link.
          hasRecording: isAllowedRecordingUrl(recUrl),
          recordingUrl: null,
          summary: c.summary || null,
          sentiment: c.sentiment || null,
          lastError: recipientRecord?.lastError || null,
          lastErrorCode: recipientRecord?.lastErrorCode || null,
          endReason: c.endReason || null,
          endDetail: c.endDetail || null,
          endedBy: c.endedBy || null,
          createdAt: c.createdAt.toISOString(),
        };
      });

      res.status(200).json({
        success: true,
        data: normalizedCalls,
        pagination: {
          total: totalCount,
          limit: safeLimit,
          offset: safeOffset,
          hasMore: safeOffset + normalizedCalls.length < totalCount,
        },
        ...(summary ? { summary } : {}),
      });
    } catch (err: any) {
      logger.error('calls route: GET / failure', { error: err?.message || String(err) });
      res.status(500).json({
        success: false,
        // Never the raw database error (audit #156).
        error: 'Could not load your call history. Please refresh the page.',
      });
    }
  }
);

/** GET /api/v2/calls/live — Calls that are really live right now (Live Monitoring source of truth). */
/**
 * GET /api/v2/calls/:id/recording-link — owner only. Returns a 5-minute signed link to our stream
 * endpoint; the carrier's own link is never sent to the browser.
 */
router.get('/:id/recording-link', requireAuth, async (req, res) => {
  const userId = (req as any).effectiveWorkspaceId || getUserIdFromRequest(req);
  if (!userId) { res.status(401).json({ success: false, error: 'Unauthorized' }); return; }
  try {
    const { createPlaybackLink } = await import('../services/RecordingService');
    const link = await createPlaybackLink(String(userId), String(req.params.id));
    if (!link) { res.status(404).json({ success: false, error: 'No recording for this call.' }); return; }
    res.json({ success: true, data: link });
  } catch (err) {
    logger.error('Calls: recording link failed', { error: String(err) });
    res.status(500).json({ success: false, error: 'Could not open the recording.' });
  }
});

/**
 * GET /api/v2/calls/:id/details (U6): who ended the call and why, the webhook sends of the call and
 * the agent settings it ran with (one entry per agent: a hand-off adds the second agent).
 * Tenant-scoped through the call; versions are read only for agents of the same account.
 */
router.get('/:id/details', requireAuth, async (req, res) => {
  const userId = (req as any).effectiveWorkspaceId || getUserIdFromRequest(req);
  if (!userId) { res.status(401).json({ success: false, error: 'Unauthorized' }); return; }
  try {
    const callId = String(req.params.id);
    const call = await prisma.call.findFirst({
      where: { id: callId, userId: String(userId) },
      select: { id: true, status: true, endReason: true, endedBy: true, endDetail: true, durationSeconds: true },
    });
    if (!call) { res.status(404).json({ success: false, error: 'Call not found' }); return; }

    const events = await prisma.callEvent.findMany({
      where: { callId, eventType: { in: ['webhook_delivery', 'agent_snapshot'] } },
      orderBy: { timestamp: 'asc' },
      take: 100,
    });
    const parse = (p: string): any => { try { return JSON.parse(p); } catch { return {}; } };

    const webhookDeliveries = events
      .filter((e) => e.eventType === 'webhook_delivery')
      .map((e) => {
        const p = parse(e.payload);
        return {
          at: e.timestamp.toISOString(),
          event: String(p.event || ''),
          target: p.target === 'account' ? 'account' : 'agent',
          host: String(p.host || ''),
          ok: Boolean(p.ok),
          httpStatus: typeof p.httpStatus === 'number' ? p.httpStatus : null,
          attempts: typeof p.attempts === 'number' ? p.attempts : 0,
          durationMs: typeof p.durationMs === 'number' ? p.durationMs : null,
          error: typeof p.error === 'string' ? p.error : null,
        };
      });

    const snapEvents = events.filter((e) => e.eventType === 'agent_snapshot').map((e) => ({ at: e.timestamp, p: parse(e.payload) }));
    const versionIds = Array.from(new Set(snapEvents.map((s) => String(s.p.agentVersionId || '')).filter(Boolean)));
    const versions = versionIds.length
      ? await prisma.agentVersion.findMany({
          where: { id: { in: versionIds }, agent: { userId: String(userId) } },
          select: { id: true, version: true, agentConfig: true, createdAt: true, agent: { select: { id: true, name: true, updatedAt: true } } },
        })
      : [];
    const agentSnapshots = snapEvents
      .map((s) => {
        const v = versions.find((x) => x.id === s.p.agentVersionId);
        if (!v) return null;
        return {
          at: s.at.toISOString(),
          handoff: Boolean(s.p.handoff),
          agentId: v.agent.id,
          agentName: v.agent.name,
          version: v.version,
          savedAt: v.createdAt.toISOString(),
          // Any save of the agent after this call started (prompt, settings or status).
          editedSince: v.agent.updatedAt.getTime() > s.at.getTime(),
          settings: parse(v.agentConfig),
        };
      })
      .filter(Boolean);

    res.json({ success: true, data: {
      status: call.status,
      endReason: call.endReason || null,
      endedBy: call.endedBy || null,
      endDetail: call.endDetail || null,
      webhookDeliveries,
      agentSnapshots,
    } });
  } catch (err) {
    logger.error('Calls: details lookup failed', { error: String(err) });
    res.status(500).json({ success: false, error: 'Could not load the details of this call.' });
  }
});

/**
 * GET /api/v2/calls/:id/handoffs: live transfers (to a person or another agent) and WhatsApp
 * messages of one call, for Call History. Tenant-scoped through the call.
 */
router.get('/:id/handoffs', requireAuth, async (req, res) => {
  const userId = (req as any).effectiveWorkspaceId || getUserIdFromRequest(req);
  if (!userId) { res.status(401).json({ success: false, error: 'Unauthorized' }); return; }
  try {
    const callId = String(req.params.id);
    const call = await prisma.call.findFirst({ where: { id: callId, userId: String(userId) }, select: { id: true } });
    if (!call) { res.status(404).json({ success: false, error: 'Call not found' }); return; }
    const { CallTransferService } = await import('../services/CallTransferService');
    const { WhatsAppService } = await import('../services/whatsapp/WhatsAppService');
    const [transfers, whatsapp] = await Promise.all([
      CallTransferService.listForCall(callId, String(userId)),
      WhatsAppService.listMessages(String(userId), { callId, limit: 20 }),
    ]);
    const agentIds = Array.from(new Set(transfers.map((t) => t.toAgentId).filter((x): x is string => Boolean(x))));
    const agents = agentIds.length ? await prisma.agent.findMany({ where: { id: { in: agentIds }, userId: String(userId) }, select: { id: true, name: true } }) : [];
    res.json({ success: true, data: {
      transfers: transfers.map((t) => ({ ...t, toAgentName: agents.find((a) => a.id === t.toAgentId)?.name || null })),
      whatsapp,
    } });
  } catch (err) {
    logger.error('Calls: handoffs lookup failed', { error: String(err) });
    res.status(500).json({ success: false, error: 'Could not load the transfers for this call.' });
  }
});

router.get('/live', async (req, res) => {
  try {
    const userId = (req as any).effectiveWorkspaceId || (req as any).userId || ((req as any).user && (req as any).user.id);
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    const { getLiveCalls } = await import('../utils/concurrency');
    const batchId = typeof req.query.batchId === 'string' && req.query.batchId && req.query.batchId !== 'all' ? req.query.batchId : null;
    const rows = await getLiveCalls(userId, Date.now(), batchId);
    const ids = rows.map((c: any) => c.id);
    const withPerson = ids.length ? await prisma.callTransfer.findMany({ where: { userId, callId: { in: ids }, kind: 'human', status: { in: ['requested', 'dialing', 'connected'] } }, select: { callId: true, status: true, destinationLabel: true } }) : [];
    const data = rows.map((c: any) => ({
      id: c.id,
      direction: String(c.callDirection || '').toLowerCase() === 'inbound' ? 'inbound' : 'outbound',
      contactNumber: String(c.callDirection || '').toLowerCase() === 'inbound' ? c.fromPhoneNumber : c.recipientPhoneNumber,
      businessNumber: String(c.callDirection || '').toLowerCase() === 'inbound' ? c.recipientPhoneNumber : c.fromPhoneNumber,
      agentId: c.agentId || null,
      batchId: c.batchId || null,
      status: c.status,
      handoff: (() => { const t = withPerson.find((w) => w.callId === c.id); return t ? { kind: 'human', status: t.status, destination: t.destinationLabel } : null; })(),
      startedAt: (c.startTime || c.createdAt).toISOString(),
      createdAt: c.createdAt.toISOString(),
    }));
    res.status(200).json({ success: true, data, count: data.length });
  } catch (err: any) {
    logger.error('calls route: GET /live failure', { error: err?.message || String(err) });
    res.status(500).json({ success: false, error: 'Failed to load live calls' });
  }
});

/** POST /api/v2/calls — Initiate a new outbound call. */
router.post(
  '/',
  requireEditor,
  sensitiveOperationsLimiter,
  validateBody(initiateCallSchema),
  async (req, res, next) => {
    const userId = workspaceOf(req);
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    // Force set the authenticated userId in auth namespace to prevent body spoofing
    if (req && typeof req === 'object') {
      (req as any).auth = { userId };
    }
    next();
  },
  requireCallingMinutes,
  CallController.initiateCall
);

/** GET /api/v2/calls/:callId — Get call status and details. */
router.get(
  '/:callId',
  validateParams(callIdParamSchema),
  async (req, res, next) => {
    const userId = workspaceOf(req);
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    const callId = req.params.callId as string;
    const exists = await prisma.call.findFirst({
      where: { id: callId, userId }
    });
    if (!exists) {
      res.status(404).json({ success: false, error: 'Call record not found or inaccessible' });
      return;
    }
    next();
  },
  CallController.getCallStatus
);

/** POST /api/v2/calls/:callId/terminate — End an active call. */
router.post(
  '/:callId/terminate',
  requireEditor,
  callActionLimiter,
  validateParams(callIdParamSchema),
  async (req, res, next) => {
    const userId = workspaceOf(req);
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    const callId = req.params.callId as string;
    const exists = await prisma.call.findFirst({
      where: { id: callId, userId }
    });
    if (!exists) {
      res.status(404).json({ success: false, error: 'Call record not found or inaccessible' });
      return;
    }
    next();
  },
  CallController.terminateCall
);

/** GET /api/v2/calls/:callId/transcript — Get call transcript. */
router.get(
  '/:callId/transcript',
  validateParams(callIdParamSchema),
  async (req, res, next) => {
    const userId = workspaceOf(req);
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    const callId = req.params.callId as string;
    const exists = await prisma.call.findFirst({
      where: { id: callId, userId }
    });
    if (!exists) {
      res.status(404).json({ success: false, error: 'Call record not found or inaccessible' });
      return;
    }
    next();
  },
  CallController.getCallTranscript
);

/** POST /api/v2/calls/:callId/transcript-ticket — Issue a short-lived ticket to connect to the live transcript WebSocket stream. */
router.post(
  '/:callId/transcript-ticket',
  callActionLimiter,
  validateParams(callIdParamSchema),
  async (req, res) => {
    try {
      const authenticatedUserId = (req as any).effectiveWorkspaceId || (req as any).auth?.userId || (req as any).userId || (req as any).user?.id || getUserIdFromRequest(req);
      if (!authenticatedUserId) {
        res.status(401).json({ success: false, error: 'Unauthorized: Authentication required' });
        return;
      }

      const callId = req.params.callId as string;
      const isAdmin = (req as any).user?.accountType === 'admin' || (req as any).user?.email === ADMIN_EMAIL;

      // Compound tenant filtering: caller must own the call or be an administrative operator
      const call = await prisma.call.findFirst({
        where: isAdmin ? { id: callId } : { id: callId, userId: authenticatedUserId },
        select: { id: true, userId: true },
      });

      if (!call) {
        res.status(404).json({ success: false, error: 'Call not found or inaccessible' });
        return;
      }

      const secret = getWebhookSigningSecret();
      const exp = Date.now() + 60 * 1000; // 60 seconds TTL
      const nonce = crypto.randomBytes(8).toString('hex');
      const payloadObj = { callId: call.id, userId: authenticatedUserId, exp, nonce };
      const payloadBase64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
      const sig = crypto.createHmac('sha256', secret).update(payloadBase64).digest('base64url');
      const ticket = `${payloadBase64}.${sig}`;

      res.status(200).json({
        success: true,
        data: {
          ticket,
          callId: call.id,
          expiresAt: exp,
        },
      });
    } catch (err: any) {
      logger.error('Error generating transcript ticket', { error: err.message });
      res.status(500).json({ success: false, error: 'Failed to generate transcript ticket' });
    }
  }
);

/** DELETE /api/v2/calls/:callId — Permanently delete a call log and its child executions. */
router.delete(
  '/:callId',
  requireEditor,
  callActionLimiter,
  validateParams(callIdParamSchema),
  async (req, res, next) => {
    try {
      const userId = workspaceOf(req);
      if (!userId) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return;
      }
      const callId = req.params.callId as string;
      const exists = await prisma.call.findFirst({
        where: { id: callId, userId }
      });
      if (!exists) {
        res.status(404).json({ success: false, error: 'Call record not found' });
        return;
      }

      await prisma.execution.deleteMany({ where: { callId } }).catch(() => {});
      await prisma.transcriptSegment.deleteMany({ where: { callId } }).catch(() => {});
      await prisma.callEvent.deleteMany({ where: { callId } }).catch(() => {});
      await prisma.call.deleteMany({ where: { id: callId, userId } });

      res.json({ success: true, message: 'Call log deleted permanently from Supabase' });
    } catch (err) {
      next(err);
    }
  }
);

/** POST /api/v2/calls/:id/end — Supervisor intervention: Terminate live active call. */
router.post('/:id/end', requireAuth, requireEditor, sensitiveOperationsLimiter, CallController.endActiveCall);

/** POST /api/v2/calls/:id/transfer — Supervisor intervention: Force call transfer. */
router.post('/:id/transfer', requireAuth, requireEditor, sensitiveOperationsLimiter, CallController.transferActiveCall);

export default router;
