import { IncomingMessage } from 'http';
import crypto from 'crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { logger } from '../utils/logger';
import { prisma } from '../lib/prisma';
import { GeminiLiveProvider } from '../providers/gemini/GeminiLiveProvider';
import { McpService, DiscoveredMcpTool } from '../services/McpService';
import { ownerHasActivePaidPlan, FREE_TEST_USED_MESSAGE } from '../middleware/planValidation';
import { ensureFreeTestGrant, isFreePlanAccount } from '../services/FreeTestMinutesService';
import { MinutesService } from '../services/MinutesService';
import { getCallableSecondsRemaining } from '../utils/balanceUtils';
import { verifySupabaseToken } from '../utils/auth';
import { ADMIN_EMAIL } from '../config/constants';
import { CalendarService } from '../core/orchestrator/CalendarService';
import { extractToolsFromFlowGraph } from '../core/orchestrator/CallOrchestrator';
import { resolveLiveModel } from '../utils/modelResolver';
import { resolveGreeting } from '../utils/greetingUtils';
import { buildFinalSystemInstruction } from '../utils/systemInstructionBuilder';
import { filterActiveTools } from '../utils/capabilities';
import { hasCallableBalance } from '../utils/balanceUtils';
import { buildAgentTools, endCallToolDeclarations } from '../runtime/agentTools';

/** After the agent ends a test call: the browser hangs up once the goodbye has played; this is the backstop. */
export const SANDBOX_END_CLOSE_MS = 20_000;
import { ToolExecutor } from '../runtime/ToolExecutor';

interface ActiveSandboxSession {
  ws: WebSocket;
  agentId: string;
  providerSessionId?: string;
  createdAt: number;
  /** Set for an account on the free plan: this test draws from its free test minutes. */
  freeTest?: { userId: string; secondsAtStart: number; startedAt?: number; settled?: boolean };
}

/** Close codes the browser maps to a message (SinglePromptStudio). */
export const SANDBOX_CLOSE_FREE_TEST_USED = 4402;
export const SANDBOX_CLOSE_ONE_FREE_TEST = 4409;
export const ONE_FREE_TEST_MESSAGE = 'A free test is already running for this account. End it first, then start a new one.';

/**
 * Seconds a desktop test on the free test minutes is charged: per started minute, like a call
 * (Math.max(1, ceil(seconds/60)) minutes), never more than the account had when the test started.
 */
export function freeTestChargeSeconds(elapsedMs: number, secondsAtStart: number): number {
  const minutes = Math.max(1, Math.ceil(Math.max(0, elapsedMs) / 60_000));
  return Math.max(0, Math.min(minutes * 60, Math.floor(secondsAtStart)));
}

export class SandboxStreamHandler {
  private readonly connections = new Map<string, ActiveSandboxSession>();
  private readonly provider = new GeminiLiveProvider();
  /** Free-plan accounts with a test running (one at a time, so two tabs cannot share one balance). */
  private readonly freeTestUsers = new Set<string>();

  /**
   * Ends the free-test bookkeeping of a session once: frees the account's slot and, when the voice
   * session had started, debits the time used from the free test minutes (idempotent per session).
   */
  private async settleFreeTest(session: ActiveSandboxSession, connectionId: string): Promise<void> {
    const ft = session.freeTest;
    if (!ft || ft.settled) return;
    ft.settled = true;
    this.freeTestUsers.delete(ft.userId);
    if (!ft.startedAt) return;
    const seconds = freeTestChargeSeconds(Date.now() - ft.startedAt, ft.secondsAtStart);
    if (seconds <= 0) return;
    try {
      await MinutesService.debit({
        userId: ft.userId,
        deltaSeconds: seconds,
        reason: 'call_usage',
        refType: 'sandbox',
        refId: connectionId,
        note: 'Desktop Run Test (free test minutes)',
        actorType: 'system',
        idempotencyKey: `sandbox:${connectionId}`,
      });
    } catch (err: any) {
      logger.error('SandboxStreamHandler: free test debit failed', { connectionId, userId: ft.userId, seconds, error: err?.message });
    }
  }

  /**
   * Attaches upgrade connection logic.
   */
  initialize(wss: WebSocketServer): void {
    wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });
    logger.info('SandboxStreamHandler: WebSocket listener initialized');
  }

  private async handleConnection(ws: WebSocket, req: IncomingMessage): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host || 'localhost'}`);
    const agentId = url.searchParams.get('agentId');
    const token = url.searchParams.get('token');

    if (!agentId) {
      logger.warn('SandboxStreamHandler: Rejected connection — missing agentId');
      ws.close(1008, 'Missing agentId parameter');
      return;
    }

    if (!token) {
      logger.warn('SandboxStreamHandler: Rejected connection — missing token parameter');
      ws.close(1008, 'Missing token parameter');
      return;
    }

    // Unique per session: it is also the idempotency key of the free-test debit.
    const connectionId = `sandbox-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    logger.info('SandboxStreamHandler: New browser sandbox client connecting', { connectionId, agentId });

    const session: ActiveSandboxSession = {
      ws,
      agentId,
      createdAt: Date.now(),
    };
    this.connections.set(connectionId, session);

    // Close handling is registered BEFORE the async setup (audit #37: closing the tab during setup
    // happened before the listener existed, so the model session kept running). A session that
    // finishes setting up after the tab closed is closed straight away below.
    let clientClosed = false;
    ws.on('close', async () => {
      clientClosed = true;
      logger.info('SandboxStreamHandler: Client connection closed', { connectionId });
      if (session.providerSessionId) {
        try {
          await this.provider.closeSession(session.providerSessionId);
        } catch (err: any) {
          logger.error('SandboxStreamHandler: Error closing provider session during cleanup', { connectionId, error: err.message });
        }
      }
      this.connections.delete(connectionId);
      await this.settleFreeTest(session, connectionId);
    });

    // ── Register message handler IMMEDIATELY (before any async await) ──────
    // This prevents audio chunks sent during the setup latency window from being lost.
    ws.on('message', (message: WebSocket.RawData) => {
      try {
        const event = JSON.parse(message.toString());
        if (event.event === 'audio' && event.data) {
          if (session.providerSessionId) {
            this.provider.sendAudio(session.providerSessionId, event.data);
          }
          // else: session not ready yet — drop silently (Gemini hasn't opened yet)
        } else if (event.event === 'media' && event.media?.payload) {
          if (session.providerSessionId) {
            this.provider.sendAudio(session.providerSessionId, event.media.payload);
          }
        } else {
          logger.warn('SandboxStreamHandler: Unrecognized inbound event', { connectionId, event: event?.event });
        }
      } catch (err: any) {
        logger.error('SandboxStreamHandler: Failed to process incoming socket message', { connectionId, error: err.message });
      }
    });

    ws.on('error', (err: Error) => {
      logger.error('SandboxStreamHandler: Client connection error', { connectionId, error: err.message });
    });

    try {
      // 1. Verify Supabase JWT token
      const verified = await verifySupabaseToken(token);
      if (!verified) {
        throw new Error('Invalid or expired authentication token');
      }

      const userId = verified.sub;
      if (verified.supportSession) {
        // Owner support view: the test call is logged like any other change made for the customer.
        const { auditSupportChange } = await import('../services/SupportViewService');
        void auditSupportChange(verified.supportSession, { method: 'WEBSOCKET', originalUrl: `/api/v2/sandbox/test-stream/agents/${String(agentId || '').slice(0, 64)}` }, 101);
      }

      // 1b. Enforce server-side entitlement check (Admin, Paid Tier, Calling Minutes, or BYOK)
      let user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) {
        throw new Error('User not found in workspace database');
      }

      const isAdmin = user.accountType === 'admin' || user.email === ADMIN_EMAIL;
      const isPaid = ['developer', 'professional', 'enterprise', 'growth', 'scale'].includes(user.accountType?.toLowerCase() || '');
      const hasByokKey = Boolean(user.geminiApiKey);
      // Free plan (owner request 2026-12-19): Run Test works on the 30 free test minutes, shared with
      // test calls. Paid plans, admins and accounts using their own Gemini key are not metered here.
      const onFreeTest = !isAdmin && !hasByokKey && isFreePlanAccount(user);
      if (onFreeTest && (await ensureFreeTestGrant(user))) {
        user = (await prisma.user.findUnique({ where: { id: userId } })) || user;
      }
      const hasCallingMinutes = hasCallableBalance(user);

      if (onFreeTest && !hasCallingMinutes) {
        logger.info('SandboxStreamHandler: free test minutes used up', { userId });
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ event: 'error', error: FREE_TEST_USED_MESSAGE, message: FREE_TEST_USED_MESSAGE }));
        }
        ws.close(SANDBOX_CLOSE_FREE_TEST_USED, 'Free test minutes used up');
        return;
      }
      if (onFreeTest) {
        if (clientClosed) return;
        if (this.freeTestUsers.has(userId)) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'error', error: ONE_FREE_TEST_MESSAGE, message: ONE_FREE_TEST_MESSAGE }));
          }
          ws.close(SANDBOX_CLOSE_ONE_FREE_TEST, 'One free test at a time');
          return;
        }
        this.freeTestUsers.add(userId);
        session.freeTest = { userId, secondsAtStart: getCallableSecondsRemaining(user) };
      }

      if (!isAdmin && !isPaid && !hasCallingMinutes && !hasByokKey) {
        logger.warn('SandboxStreamHandler: Connection rejected — unentitled account', { userId, accountType: user.accountType });
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            event: 'error',
            error: 'Subscription required: You need an active plan, calling minutes, or a configured Gemini API key to use the live audio sandbox.',
          }));
        }
        ws.close(4403, 'Subscription or Gemini API key required');
        return;
      }

      // 2. Fetch the exact agent rules
      const agent = await prisma.agent.findUnique({
        where: { id: agentId },
        include: { kbLinks: true },
      });

      if (!agent) {
        throw new Error(`Agent with ID ${agentId} not found in workspace database`);
      }

      if (agent.userId !== userId && !isAdmin) {
        throw new Error('Access denied: Agent is not associated with this workspace session context');
      }

      // Extract tools from agentConfig.functions & agentConfig.mcpServers
      let tools: any[] = [];
      let mcpToolMap = new Map<string, DiscoveredMcpTool>();

      if (agent.agentConfig) {
        try {
          const parsedCfg = typeof agent.agentConfig === 'string' ? JSON.parse(agent.agentConfig) : agent.agentConfig;
          if (Array.isArray(parsedCfg?.functions)) {
            tools = parsedCfg.functions.map((fn: any) => {
              let parameters = fn.parameters;
              if (!parameters || typeof parameters !== 'object' || Object.keys(parameters).length === 0) {
                if (fn.type === 'transfer_call') {
                  parameters = {
                    type: 'OBJECT',
                    properties: {
                      phoneNumber: { type: 'STRING', description: 'Target phone number to transfer to' },
                    },
                  };
                } else if (fn.type === 'send_sms') {
                  parameters = {
                    type: 'OBJECT',
                    properties: {
                      message: { type: 'STRING', description: 'SMS message content' },
                    },
                  };
                } else if (fn.type === 'press_digit') {
                  parameters = {
                    type: 'OBJECT',
                    properties: {
                      digits: { type: 'STRING', description: 'DTMF digits to press' },
                    },
                  };
                } else if (fn.type === 'end_call') {
                  parameters = {
                    type: 'OBJECT',
                    properties: {
                      reason: { type: 'STRING', description: 'Reason for terminating call (e.g. opt_out, user_request, completed)' }
                    }
                  };
                } else {
                  parameters = { type: 'OBJECT', properties: {} };
                }
              }
              return {
                type: 'function',
                name: fn.name,
                description: fn.description || '',
                parameters,
              };
            });
          }

          // MCP is a paid-plan feature (owner decision 2026-12-15), judged on the agent owner's account.
          if (Array.isArray(parsedCfg?.mcpServers) && parsedCfg.mcpServers.length > 0 && (await ownerHasActivePaidPlan(agent.userId).catch(() => false))) {
            const mcpDiscovery = await McpService.fetchMcpTools(parsedCfg.mcpServers);
            mcpToolMap = mcpDiscovery.mcpToolMap;
            if (mcpDiscovery.functionDeclarations.length > 0) {
              tools = [...tools, ...mcpDiscovery.functionDeclarations];
            }
          }
        } catch (e) {
          logger.warn('SandboxStreamHandler: Failed to parse agentConfig for functions or MCPs', { error: String(e) });
        }
      }

      const flowGraphTools = extractToolsFromFlowGraph(agent.flowGraph);
      if (flowGraphTools.length > 0) {
        tools = [...tools, ...flowGraphTools];
      }

      // 2. Setup Gemini Live configuration
      // For flow agents, compile the flow graph the same way CallOrchestrator does,
      // so sandbox tests are identical to real calls.
      let sandboxInstructions = agent.systemPrompt || 'You are a helpful assistant.';
      if (agent.flowGraph && agent.flowGraph !== '' && agent.flowGraph !== '{}') {
        try {
          const FlowCompiler = require('../core/orchestrator/FlowCompiler');
          sandboxInstructions = FlowCompiler.resolveFlowAgentInstructions(agent);
          logger.info('SandboxStreamHandler: FlowCompiler compiled instructions for flow agent', { connectionId, agentId });
        } catch (compileErr) {
          logger.warn('SandboxStreamHandler: FlowCompiler failed, falling back to systemPrompt', { error: String(compileErr) });
        }
      }

      // The same built-in "end the call" tools as a phone call (the instructions tell the agent to
      // use them; without them a test never ended and the agent said goodbye twice).
      const sandboxCfg = (() => { try { return typeof agent.agentConfig === 'string' ? JSON.parse(agent.agentConfig) : (agent.agentConfig || {}); } catch { return {}; } })();
      const sandboxCallSettings = (agent as any)?.callSettings || sandboxCfg?.callSettings || {};
      const endCallBuiltins = sandboxCallSettings.endCallToolEnabled === false
        ? []
        : endCallToolDeclarations().filter((b) => !tools.some((t: any) => t?.name === b.name));
      const activeTools = filterActiveTools([...tools, ...endCallBuiltins]);

      const finalInstruction = buildFinalSystemInstruction(
        { ...agent, systemPrompt: sandboxInstructions },
        { callId: connectionId, tools: activeTools }
      );

      const config = {
        callId: connectionId,
        agentId: agentId,
        model: resolveLiveModel(agent.model),
        voice: agent.voiceName || 'Aoede',
        instructions: finalInstruction,
        tools: activeTools.length > 0 ? activeTools : undefined,
        userId: userId,
        agent: { ...agent, systemPrompt: finalInstruction },
      };

      let endingCall = false;
      const callbacks = {
        onAudioDelta: (_sessId: string, audioBase64: string) => {
          if (endingCall) return; // the goodbye was said; nothing after it is played
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'audio', data: audioBase64 }));
          }
        },
        onTranscriptDelta: (_sessId: string, delta: string, isFinal: boolean, isUser?: boolean) => {
          if (endingCall) return;
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'transcript', text: delta, isFinal, isUser }));
          }
        },
        onSpeechStopped: (_sessId: string, interrupted?: boolean) => {
          if (interrupted && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'interrupted' }));
          }
        },
        onFunctionCall: async (_sessId: string, callId: string, name: string, argsJson: string) => {
          logger.info('SandboxStreamHandler: onFunctionCall triggered', { connectionId, callId, name, argsJson });
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(argsJson);
          } catch {
            args = {};
          }

          let functionDef: any = null;
          if (agent.agentConfig) {
            try {
              const parsedCfg = typeof agent.agentConfig === 'string' ? JSON.parse(agent.agentConfig) : agent.agentConfig;
              if (Array.isArray(parsedCfg?.functions)) {
                functionDef = parsedCfg.functions.find((f: any) => f.name === name);
              }
            } catch {}
          }

          // Ending the call, as on a phone call (CallOrchestrator.endCallGracefully + markClosing):
          // nothing the model says after its goodbye is played, the browser hears that the call
          // ended and hangs up once the goodbye has finished playing. Before, the test answered the
          // tool and stayed open, so the agent said goodbye a second time (owner report 2026-12-06).
          if (name === 'end_call' || name === 'hang_up' || (functionDef && functionDef.type === 'end_call')) {
            const reason = String((args as any)?.reason || '').toLowerCase();
            const isOptOut = reason.includes('opt_out') || reason.includes('optout') || reason.includes('dnc') || reason.includes('do_not_call');
            endingCall = true;
            const targetSessionId = session.providerSessionId || connectionId;
            this.provider.sendFunctionResult(targetSessionId, callId, JSON.stringify({
              status: 'call_ended',
              message: 'The call has ended. Do not say anything more.',
            }));
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ event: 'transcript', text: isOptOut ? '[Caller opted out — registered on Do Not Call list]' : '[Call ended by the agent]', isFinal: true }));
              ws.send(JSON.stringify({ event: 'call_ended', reason: isOptOut ? 'opted_out' : 'agent_ended' }));
              // The browser closes after playing the goodbye; close here too if it does not.
              setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.close(1000, 'Call ended by agent'); }, SANDBOX_END_CLOSE_MS).unref?.();
            }
            return;
          }

          let resultOutput: any = { status: 'success', message: `Tool ${name} executed successfully.` };

          if (mcpToolMap.has(name)) {
            const discoveredMcp = mcpToolMap.get(name)!;
            resultOutput = await McpService.executeMcpTool(discoveredMcp, args as Record<string, any>);
          } else if (functionDef && functionDef.type === 'custom_api' && functionDef.url) {
            // Same hardened path as live calls (SSRF check, timeout, no redirects, safe headers):
            // a test call must never be able to reach internal addresses either.
            const [tool] = buildAgentTools([functionDef], null);
            if (!tool) {
              resultOutput = { error: `Function "${name}" has an invalid name or URL.` };
            } else {
              const executor = new ToolExecutor();
              executor.registerTools([tool]);
              const result = await executor.executeTool(tool.name, (args || {}) as Record<string, unknown>);
              if (!result.success) {
                logger.warn('SandboxStreamHandler: Custom API tool execution failed', { name, error: result.error });
              }
              resultOutput = result.success ? result.result : { error: `Failed to execute custom API function: ${result.error}` };
            }
          } else if (name === 'get_available_slots') {
            try {
              const slots = await CalendarService.getFreeSlots(userId, agentId, {
                fromDate: (args as any)?.date ? String((args as any).date) : undefined,
                partOfDay: (args as any)?.part_of_day ? String((args as any).part_of_day) : undefined,
              });
              resultOutput = { success: true, slots };
            } catch (err: any) {
              resultOutput = { success: false, error: err?.message || 'Failed to get slots' };
            }
          } else if (name === 'book_appointment') {
            try {
              const booking = await CalendarService.bookAppointment({
                workspaceId: userId,
                agentId,
                slotId: String((args as any)?.slot_id),
                callerName: String((args as any)?.caller_name || 'Caller'),
                callerPhone: (args as any)?.caller_phone ? String((args as any).caller_phone) : undefined,
                callerEmail: (args as any)?.caller_email ? String((args as any).caller_email) : undefined,
                notes: (args as any)?.notes ? String((args as any).notes) : undefined,
              });
              resultOutput = booking;
            } catch (err: any) {
              resultOutput = { status: 'failed', error: err?.message || 'Failed to book' };
            }
          } else if (name === 'reschedule_appointment') {
            try {
              const resched = await CalendarService.rescheduleAppointment({
                workspaceId: userId,
                bookingId: String((args as any)?.booking_id),
                slotId: String((args as any)?.slot_id),
              });
              resultOutput = resched;
            } catch (err: any) {
              resultOutput = { status: 'failed', error: err?.message || 'Failed to reschedule' };
            }
          } else if (name === 'cancel_appointment') {
            try {
              const canc = await CalendarService.cancelAppointment({
                workspaceId: userId,
                bookingId: String((args as any)?.booking_id),
              });
              resultOutput = canc;
            } catch (err: any) {
              resultOutput = { status: 'failed', error: err?.message || 'Failed to cancel' };
            }
          } else if (name === 'check_calendar_availability' || name === 'check_availability') {
            try {
              const avail = await CalendarService.checkAvailability(
                userId,
                (args as any).startTime as string,
                (args as any).endTime as string
              );
              resultOutput = avail;
            } catch (err: any) {
              resultOutput = { status: 'calendar_processed', calendarId: 'primary', details: args };
            }
          } else if (functionDef && functionDef.type === 'transfer_call') {
            resultOutput = { success: false, error: 'Call transfer capability is currently unavailable on this system.' };
          } else if (functionDef && functionDef.type === 'send_sms') {
            resultOutput = { success: false, error: 'SMS sending capability is currently unavailable on this system.' };
          } else if (functionDef && (functionDef.type === 'check_calendar' || functionDef.type === 'book_calendar')) {
            resultOutput = { status: 'calendar_processed', calendarId: functionDef.calendarId || 'primary', details: args };
          } else if (functionDef && functionDef.type === 'press_digit') {
            resultOutput = { success: false, error: 'DTMF digit pressing capability is currently unavailable on this system.' };
          } else if (functionDef && functionDef.type === 'agent_transfer') {
            resultOutput = { success: false, error: 'Agent transfer capability is currently unavailable on this system.' };
          }

          const targetSessionId = session.providerSessionId || connectionId;
          this.provider.sendFunctionResult(targetSessionId, callId, JSON.stringify(resultOutput));
        },
        onError: (_sessId: string, error: Error) => {
          logger.error('SandboxStreamHandler: Gemini runtime provider error', { connectionId, error: error.message });
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'error', message: error.message }));
          }
        }
      };

      // 3. Spawn the Gemini session
      logger.info('SandboxStreamHandler: Creating live provider session', { connectionId, agentId, voice: config.voice });
      const result = await this.provider.createSession(config, callbacks);
      session.providerSessionId = result.sessionId;
      if (clientClosed || ws.readyState !== WebSocket.OPEN) {
        await this.provider.closeSession(result.sessionId).catch(() => {});
        this.connections.delete(connectionId);
        await this.settleFreeTest(session, connectionId);
        return;
      }

      // Free test: the clock starts once the voice session is up, and the test ends when the
      // minutes the account had at the start are used (the debit happens on close).
      if (session.freeTest) {
        session.freeTest.startedAt = Date.now();
        const capMs = Math.max(1, session.freeTest.secondsAtStart) * 1000;
        const freeTestTimer = setTimeout(() => {
          logger.info('SandboxStreamHandler: free test minutes reached during the test', { connectionId });
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'error', error: FREE_TEST_USED_MESSAGE, message: FREE_TEST_USED_MESSAGE }));
            ws.close(SANDBOX_CLOSE_FREE_TEST_USED, 'Free test minutes used up');
          }
        }, capMs);
        freeTestTimer.unref?.();
        ws.on('close', () => clearTimeout(freeTestTimer));
      }

      logger.info('SandboxStreamHandler: Session handshake confirmed. Sending greeting.', { connectionId });
      
      // The same opening a real call gets (resolveGreeting): the agent's own words when the customer
      // typed some, otherwise a natural opening in the agent's language for its direction. The desktop
      // test used to always say "Thank you for calling ... Claritiy Voice" in English.
      const opening = resolveGreeting(agent, (agent as any).direction || 'inbound', false);
      this.provider.triggerGreeting(result.sessionId, opening.prompt);

      // Max Call Duration Enforcement
      try {
        const parsedCfg = typeof agent.agentConfig === 'string' ? JSON.parse(agent.agentConfig) : agent.agentConfig;
        const maxDurationSec = parsedCfg?.callSettings?.maxDurationSeconds;
        if (typeof maxDurationSec === 'number' && maxDurationSec > 0) {
          const durationTimer = setTimeout(() => {
            logger.info('SandboxStreamHandler: Call duration limit reached', { connectionId, maxDurationSec });
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ event: 'error', message: 'Maximum call duration limit reached.' }));
              ws.close(1000, 'Max duration reached');
            }
          }, maxDurationSec * 1000);
          ws.on('close', () => clearTimeout(durationTimer));
        }
      } catch (timerErr) {
        logger.warn('SandboxStreamHandler: Failed to set max call duration timer', { error: String(timerErr) });
      }

    } catch (err: any) {
      logger.error('SandboxStreamHandler: Failed to initialize session', { connectionId, error: err.message });
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ event: 'error', message: err.message }));
        ws.close(1011, 'Initialization failed');
      }
      this.connections.delete(connectionId);
      await this.settleFreeTest(session, connectionId);
      return;
    }

  }
}
