/**
 * Claritiy Voice Server — WebSocket Audio Stream Handler
 * 
 * Refactored to utilize the decoupled Provider SDK & CallOrchestrator.
 */

import crypto from 'crypto';
import { IncomingMessage } from 'http';
import WebSocket, { WebSocketServer } from 'ws';
import { logger } from '../utils/logger';
import { getWebhookSigningSecret } from '../utils/security';
import { callOrchestrator } from '../core/orchestrator/CallOrchestrator';
import { eventBus, PROVIDER_EVENTS, type ProviderEventType } from '../core/provider-sdk/provider.events';
import type { VobizStreamEvent } from '../types';
import { callTimingTracker } from '../utils/CallTimingTracker';
import { resolveGreeting } from '../utils/greetingUtils';
import { PlayoutPacer } from '../utils/playoutPacer';

const PLAYOUT_PACING_V2 = process.env.PLAYOUT_PACING_V2 === 'true';

// ─── Active Connection Tracking ───────────────────────

interface ActiveConnection {
  ws: WebSocket;
  callId: string;
  streamId: string | null;
  createdAt: number;
  audioStats: {
    packetsReceived: number;
    bytesReceived: number;
    bytesConverted: number;
    conversionErrors: number;
  };
  sessionId?: string;
  playbackQueue: string[]; // Sequential array buffer for outbound payloads
  isPlayoutActive: boolean;
  playoutTimeout?: NodeJS.Timeout;
  sessionReady: boolean;       // True once Gemini session setup is confirmed
  inboundAudioBuffer: string[]; // Buffer audio packets arriving before session is ready
  hasSentFirstAudio?: boolean;
  silenceTimer?: NodeJS.Timeout;
  /** Milliseconds of speech-level caller audio heard while the silent-caller greeting timer runs. */
  callerVoiceMs?: number;
  greetingResolved?: boolean;
  isFallingBack?: boolean;
  /** Epoch ms at which everything we have sent to the carrier will have finished playing. */
  playoutEndsAt?: number;
  /** Set once the call is being hung up: stop forwarding any further AI audio. */
  isClosing?: boolean;
  playoutStats: {
    framesSent: number;
    underruns: number;
    maxGapMs: number;
    totalLeadMs: number;
    leadSamplesCount: number;
    maxQueueMs: number;
    lastFrameSentAt?: number;
  };
  pacer?: PlayoutPacer;
  inboundFormat?: 'audio/x-l16' | 'audio/x-mulaw';
}

// ─── Pipeline Safety Limits ───────────────────────────
const MAX_INBOUND_BUFFER_CHUNKS = 50;  // Max ~1 second of buffered audio before session ready


// ─── Provider Error Classifier ────────────────────────
/** Caller speech needed (ms of speech-level frames) before the silent-caller greeting is cancelled. */
export const CALLER_SPEECH_CANCEL_MS = 160;
/** RMS (16-bit scale) above which a telephony frame is treated as speech rather than line noise. */
export const SPEECH_RMS_THRESHOLD = 500;

function mulawToLinear(byte: number): number {
  const u = ~byte & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  const magnitude = (((mantissa << 3) + 0x84) << exponent) - 0x84;
  return sign ? -magnitude : magnitude;
}

/**
 * Duration (ms) of a caller audio frame if it carries speech-level energy, else 0.
 * L16 frames are 16 kHz 16-bit mono (32 bytes per ms); mu-law frames are 8 kHz (8 bytes per ms).
 */
export function speechFrameMs(payloadBase64: string, format?: 'audio/x-l16' | 'audio/x-mulaw'): number {
  if (!payloadBase64) return 0;
  const raw = Buffer.from(payloadBase64, 'base64');
  let sum = 0;
  let count = 0;
  let ms = 0;
  if (format === 'audio/x-mulaw') {
    for (let i = 0; i < raw.length; i++) { const v = mulawToLinear(raw[i]); sum += v * v; }
    count = raw.length;
    ms = raw.length / 8;
  } else {
    count = Math.floor(raw.length / 2);
    for (let i = 0; i < count; i++) { const v = raw.readInt16LE(i * 2); sum += v * v; }
    ms = raw.length / 32;
  }
  if (count === 0) return 0;
  return Math.sqrt(sum / count) >= SPEECH_RMS_THRESHOLD ? ms : 0;
}

export function classifyProviderError(errorStr: string): 'transient' | 'fatal' {
  const err = (errorStr || '').toLowerCase();
  if (
    err.includes('api key') ||
    err.includes('unauthenticated') ||
    err.includes('unauthorized') ||
    err.includes('401') ||
    err.includes('402') ||
    err.includes('403') ||
    err.includes('forbidden') ||
    err.includes('kyc') ||
    err.includes('out of calling minutes') ||
    err.includes('insufficient_balance') ||
    err.includes('insufficient balance') ||
    err.includes('balance_exhausted') ||
    err.includes('balance exhausted') ||
    err.includes('payment required') ||
    err.includes('permission_denied') ||
    err.includes('user_not_found') ||
    err.includes('model not found') ||
    err.includes('setup_validation_failed') ||
    err.includes('invalid argument') ||
    err.includes('configuration invalid')
  ) {
    return 'fatal';
  }
  return 'transient';
}

// ─── Handler Implementation ──────────────────────────

let activeAudioStreamHandler: AudioStreamHandler | null = null;
/** The running handler (set by initialize()). Lets the orchestrator wait for playout before hanging up. */
export function getAudioStreamHandler(): AudioStreamHandler | null {
  return activeAudioStreamHandler;
}

export class AudioStreamHandler {
  private readonly connections = new Map<string, ActiveConnection>();
  private readonly reconnectAttempts = new Map<string, number>();

  /**
   * Attaches the WebSocket upgrade handler to the given WebSocketServer.
   * Should be called once during server bootstrap.
   */
  initialize(wss: WebSocketServer): void {
    activeAudioStreamHandler = this;
    wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });

    callOrchestrator.on('outboundAudio', ({ callId, audio }: { callId: string; audio: string }) => {
      this.sendAudioToVobiz(callId, audio);
    });

    logger.info('AudioStreamHandler: initialized');
  }

  /**
   * Returns the count of active audio stream connections.
   */
  getActiveConnectionCount(): number {
    return this.connections.size;
  }

  /** Milliseconds of already-sent AI audio that the caller has not heard yet. */
  getPlayoutRemainingMs(callId: string): number {
    const conn = this.connections.get(callId);
    if (!conn?.playoutEndsAt) return 0;
    return Math.max(0, conn.playoutEndsAt - Date.now());
  }

  /** Stop forwarding any further AI audio for this call (it is about to be hung up). */
  markClosing(callId: string): void {
    const conn = this.connections.get(callId);
    if (conn) conn.isClosing = true;
  }

  /** Lets the AI talk again (a live transfer that could not be started). */
  reopenAudio(callId: string): void {
    const conn = this.connections.get(callId);
    if (conn) conn.isClosing = false;
  }

  /**
   * Resolves once the caller has heard everything we already sent (plus a small network margin),
   * or after maxMs. Used so "goodbye" is never cut off by the hangup.
   */
  async waitForPlayoutDrain(callId: string, maxMs: number = 8000): Promise<void> {
    const deadline = Date.now() + maxMs;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const remaining = this.getPlayoutRemainingMs(callId);
      if (remaining <= 0 || Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, Math.min(remaining, 250)));
    }
    // Carrier-side jitter buffer margin
    await new Promise((r) => setTimeout(r, 600));
  }

  /**
   * Closes all active connections. Used during graceful shutdown.
   */
  async closeAll(): Promise<void> {
    for (const [callId, conn] of this.connections) {
      try {
        if (conn.pacer) conn.pacer.destroy();
        conn.ws.close(1000, 'Server shutting down');
      } catch {
        // Ignore close errors during shutdown
      }
      this.connections.delete(callId);
      this.releaseCallResources(callId);
    }
  }

  private readonly callEventHandlers = new Map<string, Array<[ProviderEventType, (payload: any) => void]>>();
  private readonly recoveringCalls = new Set<string>();

  /** Subscribes a handler that belongs to one call, so it can be removed when the call ends (audit #25). */
  private subscribeForCall(callId: string, event: ProviderEventType, handler: (payload: any) => void): void {
    eventBus.subscribe(event, handler);
    const list = this.callEventHandlers.get(callId) || [];
    list.push([event, handler]);
    this.callEventHandlers.set(callId, list);
  }

  /** Removes a call's event-bus handlers and per-call bookkeeping (audit #25, #42). Idempotent. */
  private releaseCallResources(callId: string): void {
    for (const [event, handler] of this.callEventHandlers.get(callId) || []) {
      eventBus.unsubscribe(event, handler);
    }
    this.callEventHandlers.delete(callId);
    this.reconnectAttempts.delete(callId);
  }

  // ─── Private: Connection Handling ───────────────

  private setupAuthorizedConnection(ws: WebSocket, callId: string): ActiveConnection {
    const conn: ActiveConnection = {
      ws,
      callId,
      streamId: null,
      createdAt: Date.now(),
      audioStats: {
        packetsReceived: 0,
        bytesReceived: 0,
        bytesConverted: 0,
        conversionErrors: 0,
      },
      playbackQueue: [],
      isPlayoutActive: false,
      sessionReady: false,
      inboundAudioBuffer: [],
      playoutStats: {
        framesSent: 0,
        underruns: 0,
        maxGapMs: 0,
        totalLeadMs: 0,
        leadSamplesCount: 0,
        maxQueueMs: 0,
      },
    };

    if (PLAYOUT_PACING_V2) {
      conn.pacer = new PlayoutPacer({
        onSendFrame: (frameBase64) => {
          this.sendAudioToVobizDirect(callId, frameBase64);
        },
        onPlayoutStateChange: (isPlaying) => {
          const c = this.connections.get(callId);
          if (c) c.isPlayoutActive = isPlaying;
        },
      });
    }

    this.connections.set(callId, conn);

    // Wire up event handlers
    ws.on('message', (data: WebSocket.RawData) => {
      this.handleMessage(callId, data);
    });

    ws.on('close', (code: number, reason: Buffer) => {
      this.handleClose(callId, code, reason.toString());
    });

    ws.on('error', (err: Error) => {
      this.handleError(callId, err);
    });

    logger.info('AudioStreamHandler: connection registered and active', { callId });
    return conn;
  }

  private async validateAndSetupAuthorizedConnection(
    ws: WebSocket,
    callId: string,
    preSetup?: () => void
  ): Promise<ActiveConnection | null> {
    if (this.connections.has(callId)) {
      logger.warn('AudioStreamHandler: stream connection rejected — stream already active for call', { callId });
      try {
        ws.close(1008, 'Stream already active for this call');
      } catch {}
      return null;
    }

    try {
      const { prisma } = await import('../lib/prisma');
      const call = await prisma.call.findUnique({
        where: { id: callId },
        select: { id: true, status: true, endTime: true },
      });

      if (!call) {
        logger.warn('AudioStreamHandler: stream connection rejected — call session not found', { callId });
        try {
          ws.close(1008, 'Call session not found');
        } catch {}
        return null;
      }

      const terminalStatuses = ['completed', 'failed', 'canceled', 'busy', 'no_answer'];
      if (call.endTime !== null || terminalStatuses.includes(call.status)) {
        logger.warn('AudioStreamHandler: stream connection rejected — call already ended', { callId, status: call.status });
        try {
          ws.close(1008, 'Call already ended');
        } catch {}
        return null;
      }
    } catch (dbErr) {
      logger.error('AudioStreamHandler: DB session validation error', { callId, error: dbErr });
      try {
        ws.close(1011, 'Internal session error');
      } catch {}
      return null;
    }

    if (preSetup) {
      preSetup();
    }
    return this.setupAuthorizedConnection(ws, callId);
  }

  private async handleConnection(ws: WebSocket, req: IncomingMessage): Promise<void> {
    // Early message buffer: queue any messages that arrive while the connection is still
    // being set up / authenticated, and replay them in order after registration.
    const earlyMessageQueue: WebSocket.RawData[] = [];
    let isFullySetup = false;
    let initialHandshakeData: WebSocket.RawData | null = null;

    const earlyQueueListener = (data: WebSocket.RawData) => {
      if (!isFullySetup && data !== initialHandshakeData) {
        earlyMessageQueue.push(data);
      }
    };
    ws.on('message', earlyQueueListener);

    // Parse callId, token, and timestamp from the URL query string
    // Clean XML entity escapes (&amp;) if present
    const rawUrl = (req.url ?? '/').replace(/&amp;/g, '&');
    const url = new URL(rawUrl, `http://${req.headers.host || 'localhost'}`);
    let callId = url.searchParams.get('callId');
    const token = url.searchParams.get('token') || url.searchParams.get('amp;token');
    const tsStr = url.searchParams.get('ts') || url.searchParams.get('amp;ts');

    // Case 1: callId provided directly in URL query parameters
    if (callId) {
      let isAuthorized = false;
      if (token && tsStr) {
        const secret = getWebhookSigningSecret();
        const expectedToken = crypto.createHmac('sha256', secret).update(`${callId}:${tsStr}`).digest('hex');
        const timestamp = parseInt(tsStr, 10);
        if (
          token.length === expectedToken.length &&
          crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expectedToken)) &&
          timestamp > 0 &&
          Math.abs(Date.now() - timestamp) < 15 * 60 * 1000
        ) {
          isAuthorized = true;
        }
      }

      if (!isAuthorized) {
        ws.off('message', earlyQueueListener);
        const rejectionReason = (!token || !tsStr)
          ? 'Missing token or ts in query params'
          : 'Invalid or expired stream token HMAC signature';
        // An unauthenticated connection must not change the call it names (audit #145: anyone who
        // knew a call id could mark a live call failed). The real stream can still connect.
        logger.warn('AudioStreamHandler: unauthorized stream connection attempt via URL parameters', { callId, rejectionReason });
        try {
          ws.close(1008, `Unauthorized: ${rejectionReason}`);
        } catch {}
        return;
      }

      logger.info('AudioStreamHandler: connection authorized via URL parameters', { callId });
      const conn = await this.validateAndSetupAuthorizedConnection(ws, callId, () => {
        isFullySetup = true;
        ws.off('message', earlyQueueListener);
      });

      if (!conn) {
        ws.off('message', earlyQueueListener);
        return;
      }

      // Replay any early messages received while connection was being validated and registered
      if (earlyMessageQueue.length > 0) {
        logger.info('AudioStreamHandler: replaying early messages received during connection setup', {
          callId,
          count: earlyMessageQueue.length,
        });
        while (earlyMessageQueue.length > 0) {
          const queued = earlyMessageQueue.shift()!;
          this.handleMessage(callId, queued);
        }
      }
      return;
    }

    // Case 2: Telephony carrier (such as Plivo) connected without query parameters.
    // Await initial 'start' event carrying extra_headers with verified token.
    logger.info('AudioStreamHandler: stream connection received without URL query parameters. Awaiting initial start event payload.');

    let isHandshakeComplete = false;
    const handshakeTimeout = setTimeout(() => {
      if (!isHandshakeComplete) {
        ws.off('message', earlyQueueListener);
        logger.warn('AudioStreamHandler: handshake timeout waiting for stream start payload');
        try {
          ws.close(1008, 'Handshake timeout');
        } catch {}
      }
    }, 15000);

    ws.once('close', () => {
      clearTimeout(handshakeTimeout);
      ws.off('message', earlyQueueListener);
    });

    const onInitialMessage = async (data: WebSocket.RawData) => {
      if (isHandshakeComplete) return;
      initialHandshakeData = data;
      ws.off('message', onInitialMessage);
      clearTimeout(handshakeTimeout);

      try {
        const message = JSON.parse(data.toString());
        logger.info('AudioStreamHandler: received initial handshake message', { event: message.event });

        // Extract and cryptographically verify token from extra_headers (supports root/nested start, string or object format)
        const rawHeaders = message.extra_headers || (message as any).extraHeaders || message.start?.extra_headers || message.start?.extraHeaders || message.start?.custom_parameters || '';
        let verifiedCallId: string | null = null;

        let parsedCallId: string | null = null;
        let parsedToken: string | null = null;
        let parsedTs: number | null = null;

        if (typeof rawHeaders === 'object' && rawHeaders !== null) {
          parsedCallId = rawHeaders.callId || rawHeaders.call_id || null;
          parsedToken = rawHeaders.token || null;
          parsedTs = rawHeaders.ts ? parseInt(String(rawHeaders.ts), 10) : null;
        } else if (typeof rawHeaders === 'string' && rawHeaders.trim() !== '') {
          // Supports both comma and semicolon delimiters (Plivo comma format vs semicolon format)
          const pairs = rawHeaders.split(/[;,]/);
          for (const pair of pairs) {
            const [k, v] = pair.split('=');
            if (k && v) {
              const key = k.trim();
              const val = decodeURIComponent(v.trim());
              if (key === 'callId' || key === 'call_id') parsedCallId = val;
              if (key === 'token') parsedToken = val;
              if (key === 'ts') parsedTs = parseInt(val, 10);
            }
          }
        }

        if (parsedCallId && parsedToken && parsedTs) {
          const secret = getWebhookSigningSecret();
          const expectedToken = crypto.createHmac('sha256', secret).update(`${parsedCallId}:${parsedTs}`).digest('hex');

          if (
            parsedToken.length === expectedToken.length &&
            crypto.timingSafeEqual(Buffer.from(parsedToken), Buffer.from(expectedToken)) &&
            parsedTs > 0 &&
            Math.abs(Date.now() - parsedTs) < 15 * 60 * 1000
          ) {
            verifiedCallId = parsedCallId;
          }
        }

        if (!verifiedCallId) {
          ws.off('message', earlyQueueListener);
          const startCallId = message.start?.callId || message.callId;
          const rejectionReason = 'Missing or invalid cryptographic token in stream extra_headers';
          logger.warn('AudioStreamHandler: unauthorized stream start payload', {
            hasRawHeaders: Boolean(rawHeaders),
            rawType: typeof rawHeaders,
            startCallId,
            rejectionReason,
          });
          // Never change a call from an UNVERIFIED handshake: anyone could name a live call's id here
          // and end it. The real call finishes through its own verified stream or carrier hangup.
          try {
            ws.close(1008, `Unauthorized: ${rejectionReason}`);
          } catch {}
          return;
        }

        // Confirm call exists and matches verifiedCallId
        const { prisma } = await import('../lib/prisma');
        const matchedCall = await prisma.call.findUnique({
          where: { id: verifiedCallId },
          select: { id: true, telemetryId: true, status: true, endTime: true },
        });

        if (!matchedCall) {
          ws.off('message', earlyQueueListener);
          logger.warn('AudioStreamHandler: call record not found for verified token', { callId: verifiedCallId });
          try {
            ws.close(1008, 'Unknown call session');
          } catch {}
          return;
        }

        // If payload explicitly carries a start.callId, it must match the verified call
        const startCallId = message.start?.callId || message.callId;
        if (startCallId && startCallId !== matchedCall.id && startCallId !== matchedCall.telemetryId) {
          ws.off('message', earlyQueueListener);
          logger.warn('AudioStreamHandler: start payload identifier mismatch with verified call session', {
            startCallId,
            verifiedCallId,
          });
          try {
            ws.close(1008, 'Session identifier mismatch');
          } catch {}
          return;
        }

        isHandshakeComplete = true;
        const finalCallId = matchedCall.id;
        logger.info('AudioStreamHandler: successfully resolved and verified stream to call session', {
          callId: finalCallId,
          status: matchedCall.status,
        });

        const conn = await this.validateAndSetupAuthorizedConnection(ws, finalCallId, () => {
          isFullySetup = true;
          ws.off('message', earlyQueueListener);
        });

        if (!conn) {
          ws.off('message', earlyQueueListener);
          return;
        }

        // Process the initial start event message now that the connection is registered
        if (message.event === 'start') {
          this.handleStreamStart(finalCallId, message);
        } else {
          this.handleMessage(finalCallId, data);
        }

        // Replay any subsequent early messages queued while resolving session
        if (earlyMessageQueue.length > 0) {
          logger.info('AudioStreamHandler: replaying early messages received during handshake resolution', {
            callId: finalCallId,
            count: earlyMessageQueue.length,
          });
          while (earlyMessageQueue.length > 0) {
            const queued = earlyMessageQueue.shift()!;
            this.handleMessage(finalCallId, queued);
          }
        }
      } catch (err) {
        ws.off('message', earlyQueueListener);
        logger.error('AudioStreamHandler: failed to process initial stream message', { error: err });
        try {
          ws.close(1008, 'Invalid start payload');
        } catch {}
      }
    };

    ws.on('message', onInitialMessage);
  }

  private handleMessage(callId: string, data: WebSocket.RawData): void {
    try {
      const message = JSON.parse(data.toString()) as VobizStreamEvent;

      switch (message.event) {
        case 'start':
          this.handleStreamStart(callId, message);
          break;

        case 'media':
          this.handleMediaEvent(callId, message);
          break;

        case 'stop':
          this.handleStreamStop(callId, message);
          break;

        default:
          logger.debug('AudioStreamHandler: unhandled event', {
            callId,
            event: (message as { event: string }).event,
          });
      }
    } catch (err) {
      logger.error('AudioStreamHandler: failed to parse message', {
        callId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Vobiz stream started — initialize the CallOrchestrator session.
   */
  private handleStreamStart(callId: string, event: VobizStreamEvent): void {
    if (event.event !== 'start') return;

    callTimingTracker.mark(callId, 'ws_stream_started');

    const conn = this.connections.get(callId);
    const rawEvent = event as any;
    const streamId = rawEvent.streamId || rawEvent.start?.streamId || null;
    const declaredFormat = (rawEvent.mediaFormat || rawEvent.format || rawEvent.start?.mediaFormat || rawEvent.start?.contentType || '').toLowerCase();
    const inboundFormat = declaredFormat.includes('mulaw') || declaredFormat.includes('pcmu') || declaredFormat.includes('g711u')
      ? 'audio/x-mulaw'
      : 'audio/x-l16';
    if (conn) {
      conn.inboundFormat = inboundFormat;
      if (conn.sessionId) {
        logger.info('AudioStreamHandler: stream start event received, but session is already active. Ignoring duplication.', { callId, sessionId: conn.sessionId });
        return;
      }
      conn.streamId = streamId;
    }

    logger.info('AudioStreamHandler: stream started', {
      callId,
      streamId,
    });

    const orchestrator = callOrchestrator;

    import('../repositories/CallRepository').then(({ CallRepository }) => {
      CallRepository.findById(callId)
        .then(async (call) => {
          const prismaInstance = (await import('../lib/prisma')).prisma;
          // The OTHER party: on inbound calls recipientPhoneNumber is our own number (audit #39: an
          // opt-out then never reached the caller's DNC entry).
          const otherParty = String(call.callDirection || '').toLowerCase() === 'inbound'
            ? (call.fromPhoneNumber || call.recipientPhoneNumber)
            : call.recipientPhoneNumber;
          // The agent lookup (greeting text) and the attach run together: the opening line waits
          // for neither one after the other.
          const [agent, sessionId] = await Promise.all([
            prismaInstance.agent.findUnique({
              where: { id: call.agentId },
              select: { name: true, languageMode: true, firstMessage: true, agentConfig: true, direction: true }
            }),
            orchestrator.attachPrewarmedVoiceSession(
              callId,
              call.agentId,
              otherParty,
              (audioBase64: string) => {
                this.sendAudioToVobiz(callId, audioBase64);
              }
            ),
          ]);
          return { sessionId, agent, call };
        })
        .then(({ sessionId, agent, call }) => {
          logger.info('AudioStreamHandler: CallOrchestrator session started', { callId, sessionId });

          const currentConn = this.connections.get(callId);
          if (currentConn) {
            currentConn.sessionId = sessionId;
            // Mark session as ready and discard early handshake/ringing buffer (just silence/noise)
            currentConn.sessionReady = true;
            currentConn.inboundAudioBuffer = [];
            logger.info('AudioStreamHandler: session marked ready. Discarded early handshake buffer to prevent VAD flooding.', { callId });
          }

          logger.info('AudioStreamHandler: audio response callback registered via startVoiceSession', { callId, sessionId });

          // Register speech-started interruption clearance
          this.subscribeForCall(callId, PROVIDER_EVENTS.AI_STARTED_SPEAKING, (payload) => {
            if (payload.callId === callId) {
              this.clearAudio(callId);
            }
          });

          // Register AI-stopped / interrupted speech (definitive barge-in trigger confirmed by Gemini or error fallback)
          this.subscribeForCall(callId, PROVIDER_EVENTS.AI_STOPPED_SPEAKING, (payload) => {
            if (payload.callId === callId && (payload as any).interrupted) {
              logger.info('AudioStreamHandler: Gemini confirmed speech interruption (barge-in), clearing outbound audio queue', { callId });
              this.clearAudio(callId);
            }
            if (payload.callId === callId && (payload as any).error) {
              this.handleProviderRuntimeError(callId, (payload as any).error);
            }
          });

          // Register explicit engine error event for instant fallback on transport disconnect
          this.subscribeForCall(callId, PROVIDER_EVENTS.ERROR_OCCURRED, (payload) => {
            if (payload.callId === callId) {
              this.handleProviderRuntimeError(callId, (payload as any).reason || 'Provider error');
            }
          });

          // Trigger greeting or start silence timer based on unified greeting resolution
          try {
            const direction = (call as any)?.callDirection || (call as any)?.direction;
            const isRecording = Boolean((call as any)?.isRecordingEnabled || (call as any)?.record);
            const resolved = resolveGreeting(agent, direction, isRecording);

            logger.info('AudioStreamHandler: greeting resolved', {
              callId,
              sessionId,
              mode: resolved.mode,
              silenceStart: resolved.silenceStart,
              greetingLength: resolved.text.length,
            });

            const activeConn = this.connections.get(callId);
            if (resolved.mode === 'agent_first') {
              if (activeConn) {
                activeConn.greetingResolved = true;
              }
              callOrchestrator.triggerGreeting(callId, sessionId, resolved.prompt);
              logger.info('AudioStreamHandler: agent_first greeting triggered immediately', { callId, sessionId });
            } else {
              // Mode is user_first: caller speaks first upon connection
              callOrchestrator.enableInboundAudio(callId);
              logger.info('AudioStreamHandler: user_first mode active; listening for caller speech', { callId });

              if (resolved.silenceStart?.enabled) {
                const silenceSec = resolved.silenceStart.seconds || 4;
                logger.info(`AudioStreamHandler: silence timer started (${silenceSec}s)`, { callId, seconds: silenceSec });
                const timer = setTimeout(() => {
                  const currentActiveConn = this.connections.get(callId);
                  if (currentActiveConn && !currentActiveConn.greetingResolved) {
                    currentActiveConn.greetingResolved = true;
                    logger.info(`[SILENCE_START] User remained silent for ${silenceSec}s; AI initiated greeting`, {
                      callId,
                      sessionId,
                      silenceSec,
                    });
                    callOrchestrator.triggerGreeting(callId, sessionId, resolved.prompt);
                  }
                }, silenceSec * 1000);

                if (activeConn) {
                  activeConn.silenceTimer = timer;
                }
              }
            }
          } catch (err) {
            logger.error('AudioStreamHandler: failed to process greeting configuration', {
              callId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        })
        .catch((err) => {
          logger.error('AudioStreamHandler: failed to start orchestrator session', {
            callId,
            error: err instanceof Error ? err.message : String(err),
          });

          if (conn?.silenceTimer) {
            clearTimeout(conn.silenceTimer);
            conn.silenceTimer = undefined;
          }

          // ✅ Immediately close WebSocket
          if (conn && conn.ws.readyState === WebSocket.OPEN) {
            conn.ws.close(1011, 'Session initialization failed');
          }

          // End the call through the one end path (audit #35): it marks the call failed, hangs up the
          // carrier leg (keepCallAlive would otherwise keep the line open) and emits 'callEnded' so a
          // waiting batch worker moves on instead of waiting 30 minutes.
          const errorText = err instanceof Error ? err.message : String(err);
          callOrchestrator.endCallSession(callId, 'gemini_setup_failed', `Session initialization failed: ${errorText}`, 'system')
            .then(() => CallRepository.updateExecution(callId, {
              outcome: 'unsuccessful',
              metadata: JSON.stringify({ error: errorText }),
            }))
            .catch((dbErr) => {
              logger.error('AudioStreamHandler: cleanup on error failed', { callId, error: dbErr });
            });

          // ✅ Clean up connection reference
          this.connections.delete(callId);
          this.releaseCallResources(callId);

          // ✅ Terminate carrier call to prevent stranded PSTN leg
          import('../services/CallService').then(({ CallService }) => {
            CallService.terminateCall(callId, 'agent_failed', err instanceof Error ? err.message : String(err), 'system').catch((termErr) => {
              logger.warn('AudioStreamHandler: failed to terminate carrier call on session startup error', { callId, error: String(termErr) });
            });
          }).catch(() => {});
        });
    }).catch((err) => {
      logger.error('AudioStreamHandler: failed to import CallRepository', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  /**
   * Vobiz audio media received — forward to CallOrchestrator.
   * Buffers audio packets if the Gemini session is not yet ready.
   */
  private handleMediaEvent(callId: string, event: VobizStreamEvent): void {
    if (event.event !== 'media') return;
    const conn = this.connections.get(callId);
    if (!conn) return;

    try {
      const audioPayload = event.media.payload; // Base64 L16 PCM at 16kHz

      // Track stats
      conn.audioStats.packetsReceived++;
      conn.audioStats.bytesReceived += audioPayload.length;

      // Cancel the "greet a silent caller" timer only when the caller actually speaks (audit #31: the
      // carrier streams frames continuously, silence included, so the first frame always cancelled it
      // and a silent caller was never greeted).
      if (conn.silenceTimer) {
        conn.callerVoiceMs = (conn.callerVoiceMs || 0) + speechFrameMs(audioPayload, conn.inboundFormat);
        if (conn.callerVoiceMs >= CALLER_SPEECH_CANCEL_MS) {
          clearTimeout(conn.silenceTimer);
          conn.silenceTimer = undefined;
          conn.greetingResolved = true;
          logger.info('[SILENCE_START] Caller speech detected before timeout, silence timer cancelled', { callId, voicedMs: conn.callerVoiceMs });
        }
      }

      // If session not ready yet, buffer the audio with boundary cap against OOM/jitter
      if (!conn.sessionReady) {
        if (conn.inboundAudioBuffer.length >= MAX_INBOUND_BUFFER_CHUNKS) {
          conn.inboundAudioBuffer.shift(); // Drop oldest to avoid lag and memory bloat
        }
        conn.inboundAudioBuffer.push(audioPayload);
        return;
      }

      // Echo suppression: while AI is speaking, if inbound audio RMS is below threshold (< 90),
      // it is speakerphone/telephony echo of the AI voice leaking back. Suppress it to prevent double-voice feedback.
      if (conn.isPlayoutActive) {
        const rawInbound = Buffer.from(audioPayload, 'base64');
        if (rawInbound.length >= 320) {
          const samples16 = new Int16Array(rawInbound.buffer, rawInbound.byteOffset, Math.floor(rawInbound.length / 2));
          let sum = 0;
          for (let i = 0; i < samples16.length; i++) sum += samples16[i] * samples16[i];
          const rms = Math.sqrt(sum / samples16.length);
          if (rms < 90) {
            // Low energy echo while AI is speaking - drop to avoid dual voice feedback
            return;
          }
        }
      }

      callOrchestrator.processAudioStream(callId, audioPayload, conn.inboundFormat);

      if (conn.sessionId) {
        logger.debug('AudioStreamHandler: audio sent to Gemini', {
          callId,
          sessionId: conn.sessionId,
          bytes: audioPayload.length,
        });
      }
    } catch (err) {
      logger.error('AudioStreamHandler: media pipe execution failed', { callId, error: err });
    }
  }

  /**
   * Vobiz stream stopped — clean up.
   */
  private handleStreamStop(callId: string, _event: VobizStreamEvent): void {
    const conn = this.connections.get(callId);
    if (conn?.silenceTimer) {
      clearTimeout(conn.silenceTimer);
      conn.silenceTimer = undefined;
    }

    if (conn) {
      const stats = conn.pacer ? conn.pacer.stats : conn.playoutStats;
      logger.info('[PLAYOUT_STATS]', {
        callId,
        framesSent: stats.framesSent,
        underruns: stats.underruns,
        maxGapMs: stats.maxGapMs,
        avgLeadMs: stats.leadSamplesCount > 0
          ? Math.round(stats.totalLeadMs / stats.leadSamplesCount)
          : 0,
        maxQueueMs: stats.maxQueueMs,
      });
      if (conn.pacer) {
        conn.pacer.destroy();
      }
    }

    logger.info('AudioStreamHandler: stream stopped', {
      callId,
      stats: conn?.audioStats,
    });

    callOrchestrator.endCallSession(callId, 'stream_stopped').catch((err) => {
      logger.error('AudioStreamHandler: failed to end session', {
        callId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  /**
   * Streams audio chunks directly to telephony without artificial queue delay.
   */
  private sendAudioToVobiz(callId: string, audioBase64: string): void {
    const conn = this.connections.get(callId);
    if (!conn) return;
    if (conn.isClosing) return; // call is being hung up: never talk after the goodbye

    if (PLAYOUT_PACING_V2 && conn.pacer) {
      conn.pacer.enqueueAudio(audioBase64);
      conn.playoutEndsAt = Date.now() + conn.pacer.getRemainingMs();
      return;
    }

    // Send audio packet immediately to telephony WebSocket without buffering delay
    this.sendAudioToVobizDirect(callId, audioBase64);

    // Track playout state for echo cancellation
    conn.isPlayoutActive = true;
    const pcmBytes = Math.floor((audioBase64.length * 3) / 4);
    const durationMs = Math.max(20, Math.round(pcmBytes / 32));
    // Carrier plays queued audio back-to-back, so playout end is CUMULATIVE, not per chunk.
    conn.playoutEndsAt = Math.max(Date.now(), conn.playoutEndsAt || 0) + durationMs;

    if (conn.playoutTimeout) {
      clearTimeout(conn.playoutTimeout);
    }
    conn.playoutTimeout = setTimeout(() => {
      const current = this.connections.get(callId);
      if (current) {
        current.isPlayoutActive = false;
      }
    }, durationMs + 100);
  }

  /**
   * Playout pump to send audio sequentially to Vobiz (legacy fallback).
   */
  private flushNextAudioChunk(callId: string): void {
    const conn = this.connections.get(callId);
    if (!conn || conn.playbackQueue.length === 0) {
      if (conn) conn.isPlayoutActive = false;
      return;
    }

    conn.isPlayoutActive = true;
    const nextChunkBase64 = conn.playbackQueue.shift()!;
    this.sendAudioToVobizDirect(callId, nextChunkBase64);

    const pcmBytes = Math.floor((nextChunkBase64.length * 3) / 4);
    const durationMs = Math.max(10, Math.min(200, Math.round(pcmBytes / 32)));

    if (conn.playoutTimeout) {
      clearTimeout(conn.playoutTimeout);
    }
    conn.playoutTimeout = setTimeout(() => this.flushNextAudioChunk(callId), durationMs || 30);
  }

  /**
   * Sends audio data immediately to Vobiz via the WebSocket connection.
   *
   * CRITICAL FIX: Vobiz bidirectional stream expects a JSON `playAudio` event
   * with base64-encoded L16 PCM payload — NOT raw binary WebSocket frames.
   * The stream was configured with contentType="audio/x-l16;rate=16000" so
   * we must send the same format back.
   */
  private sendAudioToVobizDirect(callId: string, audioBase64: string): void {
    const conn = this.connections.get(callId);
    if (!conn || conn.ws.readyState !== WebSocket.OPEN) {
      logger.warn('AudioStreamHandler: cannot send audio - no connection', { callId });
      return;
    }

    if (!conn.hasSentFirstAudio) {
      conn.hasSentFirstAudio = true;
      callTimingTracker.mark(callId, 'first_audio_sent_to_telephony');
    }
    callTimingTracker.markTurnFirstAudioSentToTelephony(callId);

    // Track baseline playout stats
    conn.playoutStats.framesSent++;
    const nowPerf = performance.now();
    if (conn.playoutStats.lastFrameSentAt !== undefined) {
      const gap = nowPerf - conn.playoutStats.lastFrameSentAt;
      if (gap > conn.playoutStats.maxGapMs) {
        conn.playoutStats.maxGapMs = Math.round(gap);
      }
    }
    conn.playoutStats.lastFrameSentAt = nowPerf;

    // Send as JSON playAudio event with base64 L16 payload
    // Vobiz and Plivo bidirectional stream protocols require this JSON envelope
    const playAudioEvent = JSON.stringify({
      event: 'playAudio',
      ...(conn.streamId ? { streamId: conn.streamId } : {}),
      media: {
        contentType: 'audio/x-l16',
        sampleRate: 16000,
        payload: audioBase64,
      },
    });

    logger.debug('AudioStreamHandler: sending audio to telephony provider', {
      callId,
      bytes: audioBase64.length,
      hasStreamId: Boolean(conn.streamId),
    });

    try {
      conn.ws.send(playAudioEvent);
    } catch (err) {
      logger.error('AudioStreamHandler: failed to send audio to telephony provider', {
        callId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Clears any active audio in telephony playback queue (for interruptions).
   */
  private clearAudio(callId: string): void {
    const conn = this.connections.get(callId);
    if (!conn || conn.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    // Clear buffer queue immediately to drop any pending outbound frames on user barge-in!
    conn.playbackQueue = [];
    if (conn.pacer) {
      conn.pacer.clear();
    }
    conn.isPlayoutActive = false;
    conn.playoutEndsAt = 0;
    if (conn.playoutTimeout) {
      clearTimeout(conn.playoutTimeout);
      conn.playoutTimeout = undefined;
    }

    const message = JSON.stringify({
      event: 'clearAudio',
      ...(conn.streamId ? { streamId: conn.streamId } : {}),
    });

    try {
      conn.ws.send(message);
      logger.info('AudioStreamHandler: sent clearAudio to Vobiz', { callId });
    } catch (err) {
      logger.error('AudioStreamHandler: failed to send clearAudio to Vobiz', {
        callId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Synthesizes and plays a brief soft fallback tone over outbound audio before gracefully closing the call on mid-call runtime error.
   */
  private async handleProviderRuntimeError(callId: string, errorReason: string): Promise<void> {
    // One recovery at a time per call, and none after the call has closed (audit #22: the same error
    // arrived as AI_STOPPED_SPEAKING{error} and ERROR_OCCURRED, plus ws 'error' and 'close', so up to
    // four recoveries ran at once and a late reconnect revived a call that had already ended).
    if (this.recoveringCalls.has(callId) || !this.connections.has(callId)) return;
    this.recoveringCalls.add(callId);
    try {
      await this.recoverFromProviderError(callId, errorReason);
    } finally {
      this.recoveringCalls.delete(callId);
    }
  }

  private async recoverFromProviderError(callId: string, errorReason: string): Promise<void> {
    const classification = classifyProviderError(errorReason);
    const retries = this.reconnectAttempts.get(callId) || 0;
    const MAX_RETRIES = 2;

    logger.warn('[PROVIDER_ERROR_CLASSIFICATION]', {
      callId,
      classification,
      errorReason,
      retryCount: retries,
      maxRetries: MAX_RETRIES,
    });

    if (classification === 'transient' && retries < MAX_RETRIES) {
      this.reconnectAttempts.set(callId, retries + 1);
      logger.info('AudioStreamHandler: attempting mid-call session recovery for transient error', { callId, attempt: retries + 1 });
      try {
        const newSessionId = await callOrchestrator.reconnectVoiceSession(callId, (audioBase64: string) => {
          this.sendAudioToVobiz(callId, audioBase64);
        });
        const conn = this.connections.get(callId);
        if (conn) {
          conn.sessionId = newSessionId;
          conn.sessionReady = true;
        }
        logger.info('AudioStreamHandler: transient error reconnected successfully, telephony call kept alive', { callId, newSessionId });
        return;
      } catch (recErr) {
        logger.error('AudioStreamHandler: mid-call session recovery failed', { callId, error: String(recErr) });
      }
    }

    // Fatal or exhausted retries: play spoken apology chime and end cleanly
    const endReason = errorReason.toLowerCase().includes('balance') ? 'balance_exhausted' : 'provider_error';
    this.playFallbackAndEndCall(callId, endReason, errorReason);
  }

  /**
   * Synthesizes and plays a soft apology audio chime over outbound audio before gracefully closing the call on unrecoverable error.
   */
  private playFallbackAndEndCall(callId: string, endReason: string = 'provider_error', detail?: string): void {
    const conn = this.connections.get(callId);
    if (!conn) {
      callOrchestrator.endCallSession(callId, endReason, detail, 'system').catch(() => {});
      import('../services/CallService').then(({ CallService }) => {
        CallService.terminateCall(callId, endReason, detail, 'system').catch(() => {});
      }).catch(() => {});
      return;
    }

    if (conn.isFallingBack) return;
    conn.isFallingBack = true;

    this.clearAudio(callId);

    if (conn.ws.readyState !== WebSocket.OPEN) {
      callOrchestrator.endCallSession(callId, endReason, detail, 'system').catch(() => {});
      import('../services/CallService').then(({ CallService }) => {
        CallService.terminateCall(callId, endReason, detail, 'system').catch(() => {});
      }).catch(() => {});
      return;
    }

    // Synthesize a gentle 1.5-second two-tone apology chime (440Hz -> 330Hz) at 16kHz PCM16 mono
    const sampleRate = 16000;
    const durationSec = 1.5;
    const numSamples = Math.floor(sampleRate * durationSec);
    const pcmBuffer = Buffer.alloc(numSamples * 2);

    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      const freq = t < 0.7 ? 440 : 330;
      const decay = Math.exp(-2.5 * t);
      const sampleValue = Math.floor(Math.sin(2 * Math.PI * freq * t) * 7000 * decay);
      pcmBuffer.writeInt16LE(sampleValue, i * 2);
    }

    const fallbackBase64 = pcmBuffer.toString('base64');
    this.sendAudioToVobiz(callId, fallbackBase64);

    // After playout finishes (~1.8s), close connection cleanly, end call session, and terminate carrier leg
    setTimeout(() => {
      const activeConn = this.connections.get(callId);
      if (activeConn && activeConn.ws.readyState === WebSocket.OPEN) {
        logger.info('AudioStreamHandler: error fallback playout completed, closing websocket', { callId, endReason });
        activeConn.ws.close(1000, 'Call completed with fallback');
      }
      callOrchestrator.endCallSession(callId, endReason, detail, 'system').catch((err) => {
        logger.error('AudioStreamHandler: failed to end session after fallback', { callId, error: err });
      });
      import('../services/CallService').then(({ CallService }) => {
        CallService.terminateCall(callId, endReason, detail, 'system').catch((termErr) => {
          logger.warn('AudioStreamHandler: failed to terminate carrier call after fallback playout', { callId, error: String(termErr) });
        });
      }).catch(() => {});
    }, 1800);
  }

  private handleClose(callId: string, code: number, reason: string): void {
    const conn = this.connections.get(callId);
    if (conn?.playoutTimeout) {
      clearTimeout(conn.playoutTimeout);
      conn.playoutTimeout = undefined;
    }
    if (conn?.silenceTimer) {
      clearTimeout(conn.silenceTimer);
      conn.silenceTimer = undefined;
    }

    logger.info('AudioStreamHandler: connection closed', {
      callId,
      code,
      reason,
      stats: conn?.audioStats,
    });



    this.connections.delete(callId);
    this.releaseCallResources(callId);

    callOrchestrator.endCallSession(callId, 'ws_closed', `ws close code=${code}`).catch((err) => {
      logger.error('AudioStreamHandler: cleanup on close failed', {
        callId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  private handleError(callId: string, err: Error): void {
    logger.error('AudioStreamHandler: WebSocket error', {
      callId,
      error: err.message,
    });
    const conn = this.connections.get(callId);
    if (conn && conn.ws.readyState === WebSocket.OPEN) {
      try {
        conn.ws.send(JSON.stringify({ event: 'clearAudio' }));
        conn.ws.close(1011, 'Voice pipeline network error');
      } catch {}
    }
  }
}
