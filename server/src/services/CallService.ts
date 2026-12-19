/**
 * Claritiy Voice Server — Call Service
 *
 * Business logic layer for call operations. Validates inputs, coordinates
 * between repositories and the VoiceRuntimeEngine, and enforces business
 * rules. Controllers call this layer — it never touches HTTP concerns.
 */

import { logger } from '../utils/logger';
import { ValidationError, NotFoundError, CallError } from '../types/errors';
import { CallRepository } from '../repositories/CallRepository';
import { AgentRepository } from '../repositories/AgentRepository';
import { TranscriptRepository } from '../repositories/TranscriptRepository';
import { callOrchestrator } from '../core/orchestrator/CallOrchestrator';
import { env } from '../config/env';
import type { CallStatus, CallResponse, TranscriptSegmentResponse, Speaker } from '../types';
import { Call, Execution, TranscriptSegment } from '@prisma/client';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { configuredTextModel } from '../config/geminiModels';
import { prisma } from '../lib/prisma';
import { ADMIN_EMAIL } from '../config/constants';
import { WebhookDispatcher, WEBHOOK_TRANSCRIPT_MAX_CHARS } from '../utils/WebhookDispatcher';
import { ContactsController } from '../controllers/ContactsController';
import { applyPiiRedaction, piiCategoriesForCall } from '../repositories/TranscriptRepository';
import { countActiveCalls, countGlobalActiveCalls, GLOBAL_TELEPHONY_CAP, withUserCallLock } from '../utils/concurrency';
import { hasCallableBalance } from '../utils/balanceUtils';
import { EncryptionService } from '../utils/EncryptionService';
import { checkOutboundDestination } from '../utils/destinationPolicy';
import { getPlanConcurrency } from '../config/plans';
import { normalizePhoneNumber } from '../utils/phoneValidator';
import { PlatformConfigService } from './PlatformConfigService';
import { GeminiUsageMeter, tokensFromGoogleUsage } from './usage/GeminiUsageMeter';

// ─── Input Shapes ─────────────────────────────────

interface CreateCallInput {
  phoneNumber: string;
  agentId: string;
  userId: string;
  userData?: Record<string, unknown>;
  maxDuration?: number;
  fromPhoneNumber?: string;
  record?: boolean;
  batchId?: string;
}

// A number in one of these states never places a call: 'release_pending' was deleted by its owner and
// waits for the carrier to release it; 'disconnected' sits on a carrier account that was disconnected.
export const NUMBER_OUT_OF_SERVICE: string[] = ['release_pending', 'disconnected'];
function numberOutOfService(status: string): ValidationError {
  const message = status === 'release_pending'
    ? 'This number was deleted and no longer places calls. Choose another number.'
    : 'This number belongs to a carrier account that is disconnected. Reconnect the account in Phone Numbers, or choose another number.';
  return new ValidationError('Number out of service', [{ field: 'fromPhoneNumber', message }]);
}

// ─── Service Implementation ───────────────────────

export class CallService {
  /**
   * Creates a new call record and initiates the outbound call via Vobiz.
   *
   * Flow:
   *   1. Validate agent exists
   *   2. Validate phone number format
   *   3. Create Call + Execution records in DB
   *   4. Place the call via Vobiz telephony provider
   *   5. Update call status to 'ringing'
   *   6. Return call response
   */
  static async createCall(input: CreateCallInput): Promise<CallResponse> {
    const { agentId, userId, userData, maxDuration, fromPhoneNumber } = input;

    // ── Validate and normalise the number (the shared rule: spaces/dashes allowed, "98123 45678",
    // "+91 98123 45678" and "098123 45678" all become +919812345678; a bare 10-digit number used to
    // pass unchanged, without its country code, and "+91 98123 45678" was refused) ──
    const normalizedNumber = normalizePhoneNumber(input.phoneNumber);
    if (!normalizedNumber.ok) {
      throw new ValidationError('Invalid phone number', [
        { field: 'phoneNumber', message: normalizedNumber.error },
      ]);
    }
    const phoneNumber = normalizedNumber.e164;

    // ── Toll-fraud guard: Indian numbers only (premium-rate blocked) unless a country is enabled ──
    const destination = checkOutboundDestination(phoneNumber);
    if (!destination.allowed) {
      throw new ValidationError('Destination not allowed', [{ field: 'phoneNumber', message: destination.reason }]);
    }

    // ── Platform emergency switch (admin panel): no outgoing call is placed while it is on ──
    await PlatformConfigService.ensureLoaded();
    if (PlatformConfigService.isOutboundPaused()) {
      throw new ValidationError('Outbound calling is paused', [
        { field: 'calling', message: PlatformConfigService.getSwitches().outboundPausedMessage },
      ]);
    }

    return withUserCallLock(userId, async () => {
      // ── Enforce minutes remaining pre-call gate ─────────────
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) throw new ValidationError('User not found');

      if (user.accountStatus === 'suspended') {
        throw new ValidationError(`Account suspended: ${user.suspendedReason || 'Administrative hold'}. Please contact support@claritiy.com.`);
      }

      if (user.accountStatus === 'restricted') {
        throw new ValidationError('Account restricted: Outbound calls are temporarily disabled. Please contact support@claritiy.com.');
      }

      if (user.accountType !== 'admin' && user.email !== ADMIN_EMAIL && !hasCallableBalance(user)) {
        throw new ValidationError('Insufficient call minutes remaining. You have 0 minutes left. Please purchase a plan.');
      }

      // ── Enforce Global Telephony Concurrency Cap ───────────
      const globalActive = await countGlobalActiveCalls();
      if (globalActive >= GLOBAL_TELEPHONY_CAP) {
        logger.warn('[CallService] Global telephony concurrency capacity reached', {
          globalActive,
          globalCap: GLOBAL_TELEPHONY_CAP,
        });
        throw new ValidationError('Global telephony capacity reached', [
          { field: 'concurrency', message: 'System-wide concurrent call limit reached. Please retry in a few moments.' }
        ]);
      }

      // ── Enforce Tenant Concurrency Cap ────────────────────
      // The plan decides the limit; the stored value can only lower it (audit #6: the column's
      // default of 10 used to apply to every plan, the ₹1 trial included).
      const maxConcurrency = user.email === ADMIN_EMAIL
        ? Number.MAX_SAFE_INTEGER
        : getPlanConcurrency(user.accountType, user.maxConcurrentCalls);

      const activeCallCount = await countActiveCalls(userId);

      if (activeCallCount >= maxConcurrency) {
        logger.warn('[CallService] Concurrency limit exceeded before placing call', {
          userId,
          activeCallCount,
          maxConcurrency,
        });
        throw new ValidationError('Concurrency limit exceeded', [
          { field: 'concurrency', message: `Max allowed concurrent calls (${maxConcurrency}) reached. You currently have ${activeCallCount} active call(s).` }
        ]);
      }

      // ── Caller ID resolution and ownership gate ──
      const isAdmin = user.accountType === 'admin' || user.email === ADMIN_EMAIL;
      const { effectiveFromNumber, numberRecord } = await CallService.validateCallerNumber(userId, fromPhoneNumber, isAdmin);

      // ── Enforce Provider-Specific Account Provisioning Check ──
      if (!isAdmin) {
        const provider = numberRecord?.telephonyProvider || 'vobiz';
        if (numberRecord?.source === 'byoc') {
          // The customer's own carrier account (either carrier): the connection the number was linked
          // through must still be live with working keys.
          const conn = await prisma.carrierConnection.findFirst({ where: { id: numberRecord.connectionId || '', userId, provider, status: 'active' }, select: { id: true } });
          if (!conn) {
            throw new ValidationError('Carrier account not connected', [
              { field: 'callingAccount', message: 'Your carrier account needs to be reconnected before calls can go out. Open Phone Numbers and paste fresh keys.' }
            ]);
          }
        } else if (provider === 'vobiz') {
          const subAccount = await prisma.vobizSubAccount.findUnique({ where: { userId } });
          if (!subAccount || subAccount.kycCallsBlocked) {
            throw new ValidationError('Calling account not provisioned or calls blocked — complete setup first.', [
              { field: 'callingAccount', message: 'Your calling account is not set up yet or calls are paused. Complete setup and KYC first.' }
            ]);
          }
        } else if (provider === 'plivo') {
          const plivoSub = await prisma.plivoSubAccount.findUnique({ where: { userId } });
          if (plivoSub && !plivoSub.enabled) {
            throw new ValidationError('Calling account is disabled for this user.', [
              { field: 'callingAccount', message: 'Your calling account is disabled. Please contact support.' }
            ]);
          }
        }
      }

      // ── Enforce Opt-out / DNC Gate (TRAI / UCC compliance) ─────────
      const cleanToDigits = phoneNumber.replace(/\D/g, '');
      const toVariants = Array.from(new Set([
        phoneNumber,
        `+${cleanToDigits}`,
        cleanToDigits,
        cleanToDigits.length === 10 ? `+91${cleanToDigits}` : '',
        cleanToDigits.length === 10 ? `91${cleanToDigits}` : '',
        cleanToDigits.startsWith('91') && cleanToDigits.length === 12 ? cleanToDigits.slice(2) : '',
      ])).filter(Boolean);

      const optedOutContact = await prisma.contact.findFirst({
        where: {
          userId,
          phoneNumber: { in: toVariants },
          optedOutAt: { not: null }
        }
      });

      if (optedOutContact) {
        logger.warn('CallService: Outbound call blocked - recipient opted out', {
          userId,
          phoneNumber,
          optedOutAt: optedOutContact.optedOutAt
        });
        throw new ValidationError('Outbound call blocked: recipient has opted out (DNC)', [
          {
            field: 'phoneNumber',
            message: `Recipient ${phoneNumber} is on the Do Not Call (DNC) list (opted out on ${optedOutContact.optedOutAt?.toISOString()}). Calling is prohibited under UCC regulations.`
          }
        ]);
      }

      // ── Validate agent exists ──────────────────
      const agent = await AgentRepository.findById(agentId);
      // Tenant isolation: an agent carries its owner's prompt, knowledge base, calendar and webhook
      // secrets, so only its owner may place calls with it (same message as a missing agent).
      if (!isAdmin && agent.userId !== userId) {
        throw new NotFoundError('Agent');
      }
      if (agent.status !== 'active' && agent.status !== 'draft') {
        throw new ValidationError('Agent is not available', [
          { field: 'agentId', message: `Agent status is '${agent.status}', must be 'active' or 'draft'` },
        ]);
      }

      // ── Initiate via CallOrchestrator ──────────
      try {
        const callId = await callOrchestrator.initiateOutboundCall(
          phoneNumber,
          agentId,
          userId,
          effectiveFromNumber,
          maxDuration ?? 1800,
          input.record,
          input.batchId,
          userData && typeof userData === 'object' ? (userData as Record<string, unknown>) : undefined
        );

        const call = await CallRepository.findById(callId);

        ContactsController.upsertContactOnCall(userId, phoneNumber).catch(() => {});

        return {
          id: call.id,
          callId: call.id,
          status: call.status as CallStatus,
          phoneNumber: call.recipientPhoneNumber,
          agentId: call.agentId,
          createdAt: call.createdAt.toISOString(),
        };
      } catch (err) {
        logger.error('CallService: failed to initiate call', {
          error: err instanceof Error ? err.message : String(err),
        });

        throw new CallError(
          'unknown',
          `Failed to place call: ${err instanceof Error ? err.message : 'Unknown error'}`
        );
      }
    });
  }

  /**
   * Returns the current status of a call.
   */
  static async getCallById(callId: string): Promise<CallResponse> {
    const call = await CallRepository.findById(callId);

    return {
      callId: call.id,
      status: call.status as CallStatus,
      phoneNumber: call.recipientPhoneNumber,
      agentId: call.agentId,
      createdAt: call.createdAt.toISOString(),
    };
  }

  /**
   * Returns the full call record with execution details.
   */
  static async getCallDetails(callId: string) {
    const call = await CallRepository.findById(callId);
    const sessionInfo = callOrchestrator.getSessionInfo(callId);

    // Recordings are played through GET /calls/:id/recording-link; the carrier link is never returned.
    const { isAllowedRecordingUrl } = await import('./RecordingService');
    const hasRecording = isAllowedRecordingUrl(call.recordingUrl);
    const modifiedExecution = call.execution ? { ...call.execution, recordingUrl: null } : null;

    return {
      ...call,
      recordingUrl: null,
      hasRecording,
      execution: modifiedExecution,
      runtime: {
        active: sessionInfo.active,
        metrics: sessionInfo.metrics,
        conversationTurns: sessionInfo.conversationTurns,
      },
    };
  }

  /**
   * Terminates an active call.
   *
   * Flow:
   *   1. End the VoiceRuntimeEngine session
   *   2. Terminate the Vobiz call
   *   3. Update DB status
   */
  static async terminateCall(
    callId: string,
    reason: string = 'user_terminated',
    detail?: string,
    endedBy?: string
  ): Promise<void> {
    // Throws NotFound for an unknown call id (unchanged behaviour for the API route).
    await CallRepository.findById(callId);

    // 1. End the AI session and finalize the record. Idempotent: if the call is already finalized
    //    (or another end event is in flight) nothing is overwritten. endCallSession also hangs up the carrier.
    await callOrchestrator.endCallSession(callId, reason, detail, endedBy);

    // 2. Belt and braces: guarantee the PHONE leg is closed. The previous version skipped this whenever
    //    the call was already marked finished, which is exactly when a stuck leg needs closing.
    const { hangupCarrierLeg } = await import('../core/telephony/carrierHangup');
    const outcome = await hangupCarrierLeg(callId, { reason });

    logger.info('CallService: call terminated', { callId, carrierHangup: outcome });
  }

  /**
   * Returns the transcript for a call.
   */
  static async getCallTranscript(callId: string): Promise<TranscriptSegmentResponse[]> {
    await CallRepository.findById(callId); // throws if the call does not exist
    const segments = await TranscriptRepository.findByCallId(callId);

    // Transcripts are redacted when stored; this also covers segments saved before redaction was
    // switched on, using the same categories the agent chose.
    const categories = await piiCategoriesForCall(callId);

    return segments.map((seg: TranscriptSegment) => ({
      id: seg.id,
      speaker: seg.speaker as Speaker,
      content: categories.length > 0 ? applyPiiRedaction(seg.content, categories) : seg.content,
      startTime: seg.startTime,
      endTime: seg.endTime,
      sequenceNumber: seg.sequenceNumber,
    }));
  }

  /**
   * Validates that a caller ID / phone number belongs to the user,
   * is active, and has passed KYC verification.
   * Reused across individual calls and batch campaign creation.
   */
  static async validateCallerNumber(
    userId: string,
    numberIdentifier: string | undefined | null,
    isAdmin: boolean
  ): Promise<{ effectiveFromNumber: string; numberRecord?: any }> {
    if (isAdmin) {
      const effectiveFromNumber = (numberIdentifier && numberIdentifier.trim()) || env.VOBIZ_FROM_NUMBER;
      if (!effectiveFromNumber) {
        throw new ValidationError('Missing caller ID', [
          { field: 'fromPhoneNumber', message: 'No caller ID provided and VOBIZ_FROM_NUMBER is not configured.' }
        ]);
      }
      const numberRecord = await prisma.phoneNumber.findFirst({
        where: {
          OR: [
            { id: numberIdentifier?.trim() },
            { phoneNumber: numberIdentifier?.trim() }
          ]
        }
      });
      // A deleted number (being released) or one on a disconnected carrier account never calls out,
      // not even from the platform account (owner report 2026-12-19: a deleted number kept working).
      if (numberRecord && NUMBER_OUT_OF_SERVICE.includes(numberRecord.status)) throw numberOutOfService(numberRecord.status);
      return { effectiveFromNumber: numberRecord?.phoneNumber || effectiveFromNumber, numberRecord };
    }

    if (!numberIdentifier || !numberIdentifier.trim()) {
      throw new ValidationError('Caller ID required', [
        { field: 'fromPhoneNumber', message: 'Caller ID is required. Please specify one of your active purchased phone numbers.' }
      ]);
    }

    const trimmed = numberIdentifier.trim();
    const cleanFromDigits = trimmed.replace(/\D/g, '');
    const fromVariants = Array.from(new Set([
      trimmed,
      `+${cleanFromDigits}`,
      cleanFromDigits,
    ])).filter(Boolean);

    const numberRecord = await prisma.phoneNumber.findFirst({
      where: {
        userId,
        OR: [
          { id: trimmed },
          { phoneNumber: { in: fromVariants } }
        ]
      }
    });

    if (!numberRecord) {
      throw new ValidationError('Unauthorized caller ID', [
        { field: 'fromPhoneNumber', message: `Phone number ${trimmed} does not exist or belong to your account. Please assign a valid active phone number.` }
      ]);
    }

    if (NUMBER_OUT_OF_SERVICE.includes(numberRecord.status)) throw numberOutOfService(numberRecord.status);
    if (numberRecord.status !== 'active') {
      throw new ValidationError('Your number is awaiting activation', [
        { field: 'fromPhoneNumber', message: 'Your number is awaiting activation. It becomes active once its KYC is verified.' }
      ]);
    }

    if (numberRecord.kycStatus === 'pending' || numberRecord.kycStatus === 'failed') {
      throw new ValidationError('Outbound call blocked due to unverified KYC', [
        { field: 'fromPhoneNumber', message: `KYC verification is ${numberRecord.kycStatus} for caller ID ${numberRecord.phoneNumber}. Please complete KYC verification in your dashboard before placing outbound calls.` }
      ]);
    }

    return {
      effectiveFromNumber: numberRecord.phoneNumber,
      numberRecord
    };
  }

  /**
   * Updates call status based on a Vobiz or Plivo webhook callback.
   * This is called from the webhook route handlers.
   */
  static async handleStatusUpdate(callId: string, vobizStatus: string): Promise<void> {
    const statusMap: Record<string, CallStatus> = {
      ringing: 'ringing',
      progressing: 'ringing',
      answered: 'connected',
      in_progress: 'in_progress',
      'in-progress': 'in_progress',
      completed: 'completed',
      failed: 'failed',
      busy: 'busy',
      no_answer: 'no_answer',
      'no-answer': 'no_answer',
      hangup: 'completed',
      timeout: 'timeout',
      cancelled: 'cancelled',
      canceled: 'cancelled',
      rejected: 'failed',
    };

    const mappedStatus = statusMap[vobizStatus.toLowerCase()];
    if (!mappedStatus) {
      logger.warn('CallService: unknown telephony status', { callId, vobizStatus });
      return;
    }

    const terminalStatuses: CallStatus[] = ['completed', 'failed', 'busy', 'no_answer', 'cancelled', 'timeout'];
    const isTerminal = terminalStatuses.includes(mappedStatus);

    await CallRepository.updateStatus(callId, mappedStatus, isTerminal ? {
      endReason: mappedStatus,
      endedBy: 'provider',
      endDetail: `Telephony webhook status: ${vobizStatus}`,
    } : undefined);
    logger.info('CallService: status updated from webhook', {
      callId,
      vobizStatus,
      mappedStatus,
    });

    // Sync linked BatchRecipient status if call reached a terminal state
    if (isTerminal) {
      try {
        callOrchestrator.emit('callEnded', { callId, status: mappedStatus, reason: vobizStatus });
        const { BatchService } = await import('./BatchService');
        await BatchService.resolveRecipientOutcome(callId, vobizStatus);
      } catch (batchSyncErr) {
        logger.warn('CallService: failed to sync BatchRecipient status', { callId, error: String(batchSyncErr) });
      }
    }
  }

  /**
   * Lists calls for a user with optional filtering.
   */
  static async listCalls(
    userId: string,
    options?: { status?: CallStatus; limit?: number; offset?: number }
  ) {
    const calls = await CallRepository.findByUserId(userId, options);
    const { isAllowedRecordingUrl } = await import('./RecordingService');

    return Promise.all(calls.map(async (call: Call & { execution: Execution | null }) => {
      return {
        callId: call.id,
        status: call.status as CallStatus,
        phoneNumber: call.recipientPhoneNumber,
        agentId: call.agentId,
        createdAt: call.createdAt.toISOString(),
        durationSeconds: call.durationSeconds,
        recordingUrl: null,
        hasRecording: isAllowedRecordingUrl(call.recordingUrl),
      };
    }));
  }

  static async generatePostCallIntelligence(callId: string): Promise<void> {
    try {
      const call = await prisma.call.findUnique({
        where: { id: callId },
        include: { user: true, agent: true }
      });
      if (!call) return;

      const segments = await TranscriptRepository.findByCallId(callId);
      if (segments.length === 0) return;

      const transcriptText = segments.map((s: any) => `${s.speaker === 'agent' ? 'Agent' : 'Caller'}: ${s.content}`).join('\n');

      const rawUserApiKey = EncryptionService.decryptIfEncrypted(call.user?.geminiApiKey);
      const apiKey = rawUserApiKey || env.GEMINI_API_KEY || env.GOOGLE_API_KEY;
      if (!apiKey || apiKey.trim() === '') {
        logger.warn('generatePostCallIntelligence: skipped, missing gemini api key');
        return;
      }

      // Extract agent's postCallAnalysis config
      let postCallConfig: any = {};
      if (call.agent && call.agent.agentConfig) {
        try {
          const parsed = typeof call.agent.agentConfig === 'string'
            ? JSON.parse(call.agent.agentConfig)
            : call.agent.agentConfig;
          if (parsed?.postCallAnalysis) {
            postCallConfig = parsed.postCallAnalysis;
          }
        } catch {}
      }

      const customSummaryPrompt = postCallConfig.summaryPrompt || 'Concise two-sentence summary of the call.';
      const customFields: Array<{ name: string; type: string; description: string; options?: string[] }> = postCallConfig.fields || [];

      let fieldInstructions = '';
      if (customFields.length > 0) {
        fieldInstructions = `\nExtract the following custom data fields:\n` +
          customFields.map(f => `- "${f.name}" (${f.type}): ${f.description}${f.options ? ' Choices: [' + f.options.join(', ') + ']' : ''}`).join('\n');
      }

      const prompt = `You are an expert AI call intelligence analyst. Analyze the following transcript.

Summary Instructions: ${customSummaryPrompt}
Note: If the caller asked for information to be sent via SMS, WhatsApp, or email, or requested a callback or follow-up, explicitly note "[Callback requested: <reason>]" in the summary.
${fieldInstructions}

Return a single raw JSON object with no markdown formatting or backticks, formatted as:
{
  "summary": "...",
  "sentiment": "Positive|Neutral|Negative",
  "extractedFields": {
    <field_name>: <extracted_value>
  }
}

Transcript:
${transcriptText}`;

      const genAI = new GoogleGenerativeAI(apiKey);
      const reportModelName = configuredTextModel(process.env.REPORT_ANALYSIS_MODEL);
      const model = genAI.getGenerativeModel({ model: reportModelName });

      const result = await model.generateContent(prompt);
      const usage = tokensFromGoogleUsage((result.response as any).usageMetadata);
      GeminiUsageMeter.record({
        userId: call.userId,
        source: 'call_report',
        model: reportModelName,
        keyOwner: rawUserApiKey ? 'customer' : 'platform',
        ...(usage ?? { inputTokens: Math.ceil(prompt.length / 4), outputTokens: 0 }),
        estimated: !usage,
        refId: callId,
      });
      let responseText = result.response.text().trim();
      responseText = responseText.replace(/^```json\s*/i, '').replace(/\s*```$/i, '').trim();

      let parsedResult: any = {};
      try {
        parsedResult = JSON.parse(responseText);
      } catch {
        parsedResult = { summary: responseText, sentiment: 'Neutral', extractedFields: {} };
      }

      const sentiment = parsedResult.sentiment || 'Neutral';
      let summary = parsedResult.summary || responseText;
      const isCallbackRequested = /callback|call back|follow up|reach out|contact me|call me|send.*(sms|text|whatsapp|email|detail|link)/i.test(transcriptText);
      if (isCallbackRequested && !summary.toLowerCase().includes('callback')) {
        summary = `${summary} [Callback requested: caller requested follow-up / details]`;
      }
      const extractedFields = parsedResult.extractedFields || {};

      // Merge extracted fields into call.userData JSON
      let existingUserData: Record<string, any> = {};
      try {
        existingUserData = typeof call.userData === 'string' ? JSON.parse(call.userData) : (call.userData || {});
      } catch {}

      const updatedUserData = JSON.stringify({
        ...existingUserData,
        postCallAnalysis: {
          extractedFields,
          processedAt: new Date().toISOString(),
        }
      });

      await prisma.call.update({
        where: { id: callId },
        data: {
          sentiment,
          summary,
          userData: updatedUserData,
        }
      });

      WebhookDispatcher.dispatch({
        agentId: call.agentId,
        userId: call.userId,
        eventType: 'call_analyzed',
        payload: {
          callId,
          sentiment,
          summary,
          extractedFields,
          // The saved transcript (already redacted per the agent's PII settings), capped at 50k chars.
          transcript: transcriptText.slice(0, WEBHOOK_TRANSCRIPT_MAX_CHARS),
        },
      });

      logger.info('generatePostCallIntelligence: success', { callId, sentiment, extractedFieldsCount: Object.keys(extractedFields).length });
    } catch (err: any) {
      logger.error('generatePostCallIntelligence: error', { error: err.message, callId });
    }
  }

  /**
   * Deducts the real elapsed call duration (in seconds) from the user's remaining minutes balance.
   * Routes through MinutesService.debit() so every call deduction gets a ledger entry with idempotency.
   * The GeminiLiveProvider's processSessionBalanceDeduction is a no-op on balance writes;
   * this is the single deduction path for completed calls.
   */
  static async deductCallMinutes(callId: string, durationSeconds: number): Promise<void> {
    if (durationSeconds <= 0) return;

    try {
      const call = await prisma.call.findUnique({ where: { id: callId } });
      if (!call) return;

      const user = await prisma.user.findUnique({ where: { id: call.userId } });
      if (!user || user.accountType === 'admin' || user.email === ADMIN_EMAIL) return;

      // Structured duration audit: compare platform computed duration vs Vobiz CDR reported duration vs timestamps
      const vobizCdrDuration = call.durationSeconds ?? null;
      const createdAtTs = call.createdAt ? call.createdAt.toISOString() : null;
      const startTimeTs = call.startTime ? call.startTime.toISOString() : null;
      const endTimeTs = call.endTime ? call.endTime.toISOString() : new Date().toISOString();
      const setupLatencyMs = (call.startTime && call.createdAt)
        ? (call.startTime.getTime() - call.createdAt.getTime())
        : null;
      const totalWallDurationSec = (call.endTime && call.startTime)
        ? Math.round((call.endTime.getTime() - call.startTime.getTime()) / 1000)
        : null;

      logger.info('[CALL_DURATION_AUDIT] Comparing computed vs provider CDR duration metrics', {
        callId,
        userId: call.userId,
        computedDurationSeconds: durationSeconds,
        vobizCdrDurationSeconds: vobizCdrDuration,
        discrepancySeconds: vobizCdrDuration !== null ? Math.round(durationSeconds - vobizCdrDuration) : null,
        timestamps: {
          createdAt: createdAtTs,
          startTime: startTimeTs,
          endTime: endTimeTs,
          setupLatencyMs,
          totalWallDurationSec,
        },
      });

      const billableMinutes = Math.max(1, Math.ceil(durationSeconds / 60));
      const billableSeconds = billableMinutes * 60;

      // Use MinutesService for atomic ledger + balance update (idempotent by callId)
      const { MinutesService } = await import('./MinutesService');
      await MinutesService.debit({
        userId: call.userId,
        deltaSeconds: billableSeconds,
        reason: 'call_usage',
        refType: 'call',
        refId: callId,
        note: `Call ${callId} duration: ${Math.round(durationSeconds)}s (billed: ${billableMinutes}m)`,
        actorType: 'system',
        idempotencyKey: `call_usage_${callId}`,
        allowNegative: true, // Don't fail the deduction if balance dipped during the call
      });

      logger.info('[POST_CALL_DEDUCTION] Deducted call seconds via MinutesService ledger', {
        callId,
        userId: call.userId,
        durationSeconds,
      });
    } catch (err: any) {
      logger.error('[POST_CALL_DEDUCTION_ERROR] Failed to deduct call minutes', { callId, error: err.message });
    }
  }
}
