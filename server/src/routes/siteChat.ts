/**
 * Public website chatbot API (no sign-in): /api/v2/site-chat
 *   GET  /config          switches, consent text and limits the widget needs
 *   POST /message         one text question → answer (+ sources, lead intent)
 *   POST /voice-session   single-use ticket for the voice WebSocket (/api/v2/site-chat/voice)
 *   POST /leads           contact details with consent
 * Guards: browser origin from our websites only (production), per-IP limiter on every route, per-visitor
 * and site-wide daily caps from the admin console, input limits. Responses use the { data } envelope.
 */
import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../config/env';
import { isAllowedCorsOrigin } from '../config/cors';
import { getTrustedClientIp } from '../utils/ipChecker';
import { logger } from '../utils/logger';
import { getSiteChatSettings } from '../services/siteChat/SiteChatSettings';
import { answerSiteChat, MAX_MESSAGE_CHARS, siteChatApiKey } from '../services/siteChat/SiteChatService';
import { takeTextMessage, visitorKey, visitorMaySubmitLead, visitorMayStartVoice, visitorMayText, voiceSlots } from '../services/siteChat/SiteChatQuota';
import { createLead, LEAD_CONSENT_TEXT, LEAD_CONSENT_VERSION } from '../services/siteChat/SiteChatLeads';
import { issueVoiceTicket } from '../services/siteChat/SiteVoiceSession';

const router = Router();

/** Browser requests from our own websites only (a script without an Origin is refused in production). */
export function isSiteChatOriginAllowed(origin: string | undefined, nodeEnv = env.NODE_ENV): boolean {
  if (!origin) return nodeEnv !== 'production';
  return isAllowedCorsOrigin(origin, { nodeEnv, frontendUrl: env.FRONTEND_URL, adminOrigin: process.env.ADMIN_ORIGIN });
}

function requireSiteOrigin(req: Request, res: Response, next: NextFunction): void {
  if (!isSiteChatOriginAllowed(req.headers.origin as string | undefined)) {
    res.status(403).json({ error: 'FORBIDDEN_ORIGIN', message: 'This assistant is only available on the Claritiy Voice website.' });
    return;
  }
  next();
}

// Backstop per IP across all chatbot routes (the admin-configured caps are stricter and per visitor).
const siteChatIpLimiter = rateLimit({
  windowMs: 60_000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => getTrustedClientIp(req),
  handler: (_req, res) => {
    res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many messages at once. Please wait a moment.' });
  },
});

router.use(requireSiteOrigin, siteChatIpLimiter);

const visitorOf = (req: Request) => visitorKey(getTrustedClientIp(req));
const CONVERSATION_ID = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

router.get('/config', async (_req, res) => {
  const s = await getSiteChatSettings();
  res.setHeader('Cache-Control', 'public, max-age=60');
  res.status(200).json({
    data: {
      enabled: s.enabled && Boolean(siteChatApiKey()),
      voiceEnabled: s.enabled && s.voiceEnabled && Boolean(siteChatApiKey()),
      maxMessageChars: MAX_MESSAGE_CHARS,
      voiceMaxSeconds: s.voiceMaxSeconds,
      consent: { version: LEAD_CONSENT_VERSION, text: LEAD_CONSENT_TEXT },
    },
  });
});

const MessageSchema = z.object({
  message: z.string().trim().min(1, 'Please type a question.').max(MAX_MESSAGE_CHARS, `Please keep questions under ${MAX_MESSAGE_CHARS} characters.`),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(4000) })).max(30).optional(),
  conversationId: CONVERSATION_ID.optional(),
});

router.post('/message', async (req, res) => {
  const parsed = MessageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0].message });
    return;
  }
  const settings = await getSiteChatSettings();
  if (!settings.enabled) {
    res.status(503).json({ error: 'CHAT_DISABLED', message: 'The assistant is not available right now. You can reach us at /contact.' });
    return;
  }
  if (!visitorMayText(visitorOf(req), settings)) {
    res.status(429).json({ error: 'VISITOR_LIMIT', message: "You've sent a lot of questions this hour. Please try again later, or leave your details and we'll call you." });
    return;
  }
  try {
    if (!(await takeTextMessage(settings))) {
      res.status(503).json({ error: 'DAILY_LIMIT', message: "The assistant has reached today's limit. Please leave your details and we'll get back to you, or visit /contact." });
      return;
    }
    const conversationId = parsed.data.conversationId ?? crypto.randomUUID();
    const input = { message: parsed.data.message, history: parsed.data.history, conversationId };

    // Streaming (the widget asks for it): words appear as the model writes them, then one final event
    // with the cleaned full answer, sources and form pre-fill. Limits above still answer with plain JSON.
    if (String(req.headers.accept || '').includes('text/event-stream')) {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      (res as any).flushHeaders?.();
      const sse = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const streamed = await answerSiteChat(input, settings, (piece) => sse('delta', { text: piece }));
      if ('kind' in streamed) sse('error', { error: streamed.kind === 'not_configured' ? 'CHAT_UNAVAILABLE' : 'CHAT_BUSY', message: streamed.message });
      else sse('done', { data: { ...streamed, conversationId } });
      res.end();
      return;
    }

    const result = await answerSiteChat(input, settings);
    if ('kind' in result) {
      res.status(503).json({ error: result.kind === 'not_configured' ? 'CHAT_UNAVAILABLE' : 'CHAT_BUSY', message: result.message });
      return;
    }
    res.status(200).json({ data: { ...result, conversationId } });
  } catch (err: any) {
    logger.error('[SITE_CHAT] message failed', { error: String(err?.message || err).slice(0, 160) });
    if (res.headersSent) {
      try {
        res.write(`event: error\ndata: ${JSON.stringify({ error: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' })}\n\n`);
        res.end();
      } catch { /* connection closed */ }
      return;
    }
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' });
  }
});

router.post('/voice-session', async (req, res) => {
  const settings = await getSiteChatSettings();
  if (!settings.enabled || !settings.voiceEnabled || !siteChatApiKey()) {
    res.status(503).json({ error: 'VOICE_DISABLED', message: 'Voice chat is not available right now. Please chat by text.' });
    return;
  }
  if (voiceSlots.active() >= settings.maxConcurrentVoice) {
    res.status(503).json({ error: 'VOICE_BUSY', message: 'Voice chat is busy right now. Please try again in a few minutes, or chat by text.' });
    return;
  }
  const visitor = visitorOf(req);
  if (!visitorMayStartVoice(visitor, settings)) {
    res.status(429).json({ error: 'VISITOR_LIMIT', message: "You've reached today's voice chats. Please chat by text, or leave your details and we'll call you." });
    return;
  }
  const cid = CONVERSATION_ID.safeParse(req.body?.conversationId);
  const conversationId = cid.success ? cid.data : crypto.randomUUID();
  res.status(200).json({ data: { ticket: issueVoiceTicket(visitor, conversationId), path: '/api/v2/site-chat/voice', maxSeconds: settings.voiceMaxSeconds, conversationId } });
});

router.post('/leads', async (req, res) => {
  const visitor = visitorOf(req);
  if (!visitorMaySubmitLead(visitor)) {
    res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many submissions. Please try again later.' });
    return;
  }
  try {
    const r = await createLead(req.body, { visitor });
    if (!r.ok) {
      res.status(r.status).json({ error: 'VALIDATION_ERROR', message: r.message });
      return;
    }
    res.status(201).json({ data: { id: r.id, received: true } });
  } catch (err: any) {
    logger.error('[SITE_CHAT] lead could not be saved', { error: String(err?.message || err).slice(0, 160) });
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'We could not save your details. Please try again or use the contact page.' });
  }
});

export default router;
