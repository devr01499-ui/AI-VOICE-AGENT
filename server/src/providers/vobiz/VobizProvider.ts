/**
 * Claritiy Voice Server — Vobiz Telephony Provider
 *
 * REST client for the Vobiz voice API. Handles outbound call placement,
 * termination, and status polling. All failures are wrapped in ProviderError
 * for consistent upstream handling.
 */

import { logger } from '../../utils/logger';
import { ProviderError } from '../../types/errors';
import { env } from '../../config/env';
import { ADMIN_EMAIL } from '../../config/constants';
import { prisma } from '../../lib/prisma';
import { EncryptionService } from '../../utils/EncryptionService';
import { v4 as uuidv4 } from 'uuid';
import type {
  ITelephonyProvider,
  HealthCheckResult,
  InitiateCallParams,
  InitiateCallResult,
  CallStatusResult,
} from '../interfaces/IProvider';

interface VobizCallResponse {
  api_id: string;
  request_uuid: string;
  message: string;
}

interface VobizCallStatusResponse {
  api_id: string;
  call_uuid: string;
  direction: string;
  call_status: string;
  duration?: number;
}

/** How long the carrier credential check may take before it is reported as "no answer". */
export const VOBIZ_HEALTH_TIMEOUT_MS = 10_000;

export class VobizProvider implements ITelephonyProvider {
  public readonly name = 'vobiz';
  public readonly type = 'telephony';

  private readonly baseUrl: string;
  private readonly authId: string;
  private readonly authToken: string;

  constructor() {
    // Same rule as every other Vobiz caller: VOBIZ_API_URL may be given with or without the
    // documented /api/v1 suffix; requests always go to <root>/api/v1/... (production had the bare
    // root, so every call, hang-up and transfer path here answered 404).
    const root = (env.VOBIZ_API_URL || 'https://api.vobiz.ai').trim().replace(/\/+$/, '').replace(/\/api\/v1$/i, '') || 'https://api.vobiz.ai';
    this.baseUrl = `${root}/api/v1`;
    this.authId = (env.VOBIZ_AUTH_ID || 'MA_PLACEHOLDER').trim();
    this.authToken = (env.VOBIZ_AUTH_TOKEN || 'placeholder').trim();
  }

  private get isMock(): boolean {
    return (
      !this.authId ||
      this.authId === 'MA_PLACEHOLDER' ||
      this.authId.includes('placeholder') ||
      !this.authToken ||
      this.authToken.includes('placeholder')
    );
  }

  /** Validates API credentials on startup. */
  async connect(): Promise<void> {
    logger.info('VobizProvider: connecting...', { baseUrl: this.baseUrl, isMock: this.isMock });
    const health = await this.healthCheck();
    if (!health.healthy) {
      throw new ProviderError('vobiz', `Failed to connect — health check failed: ${health.details || 'Unknown reason'}`);
    }
    logger.info('VobizProvider: connected', { latencyMs: health.latencyMs, isMock: this.isMock });
  }

  async disconnect(): Promise<void> {
    logger.info('VobizProvider: disconnected');
  }

  /**
   * Verifies the credentials with Vobiz's documented "Retrieve account" call (GET /api/v1/auth/me;
   * the account the auth headers belong to). The old probe used GET /Account/{id}/, which the docs
   * do not list for reading the account: on Render it timed out after 5 s at every start-up while
   * calls worked (owner log 2026-11-26).
   */
  async healthCheck(): Promise<HealthCheckResult> {
    if (this.isMock) {
      return {
        healthy: true,
        latencyMs: 1,
        details: 'Mock Mode: Health check bypassed.',
      };
    }

    const start = Date.now();
    try {
      const response = await fetch(`${this.baseUrl}/auth/me`, {
        method: 'GET',
        headers: this.buildHeaders(),
        signal: AbortSignal.timeout(VOBIZ_HEALTH_TIMEOUT_MS),
      });
      const latencyMs = Date.now() - start;

      if (response.ok) {
        return { healthy: true, latencyMs };
      }

      return {
        healthy: false,
        latencyMs,
        details: `Vobiz responded with status ${response.status}`,
      };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      const message = timedOut ? `no answer from the carrier within ${VOBIZ_HEALTH_TIMEOUT_MS / 1000} s` : err instanceof Error ? err.message : 'Unknown error';
      return { healthy: false, latencyMs, details: message };
    }
  }

  private async getAuthCredentials(userId?: string): Promise<{ authId: string; authToken: string }> {
    if (!userId) {
      throw new ProviderError(
        'vobiz',
        'Access Denied: userId is required to authorize Vobiz account credentials.'
      );
    }
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (user && (user.accountType === 'admin' || user.email === ADMIN_EMAIL)) {
      return { authId: this.authId, authToken: this.authToken };
    }

    // The customer's OWN connected carrier account (bring your own carrier) comes first: their
    // numbers live there, so calls, hang-ups and transfers must use its keys.
    const { CarrierConnectionService } = await import('../../services/byoc/CarrierConnectionService');
    const own = await CarrierConnectionService.getActiveCredentials(userId, 'vobiz');
    if (own) return { authId: own.authId, authToken: own.authToken };

    try {
      const subAccount = await prisma.vobizSubAccount.findUnique({
        where: { userId },
      });
      if (subAccount) {
        const { plaintext, needsMigration } = EncryptionService.decryptWithMetadata(subAccount.authToken);
        if (needsMigration) {
          const reEncrypted = EncryptionService.encrypt(plaintext);
          prisma.vobizSubAccount.update({
            where: { id: subAccount.id },
            data: { authToken: reEncrypted },
          }).catch(migrationErr => {
            logger.warn('VobizProvider: lazy token migration warning', {
              userId,
              subAuthId: subAccount.authId,
              error: migrationErr instanceof Error ? migrationErr.message : String(migrationErr),
            });
          });
        }
        return {
          authId: subAccount.authId,
          authToken: plaintext,
        };
      }
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      logger.warn('VobizProvider: sub-account query exception', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    throw new ProviderError(
      'vobiz',
      'Calling account not provisioned for this user — complete setup first.'
    );
  }

  /** Places an outbound call via Vobiz REST API. */
  async initiateCall(params: InitiateCallParams): Promise<InitiateCallResult> {
    if (!params.userId) {
      throw new ProviderError('vobiz', 'Access Denied: userId is required to authorize Vobiz calls.');
    }

    const { authId: activeAuthId, authToken: activeAuthToken } = await this.getAuthCredentials(params.userId);

    if (this.isMock) {
      const mockUuid = `mock-call-${uuidv4()}`;
      logger.info('VobizProvider: initiating mock call', {
        to: params.to,
        from: params.from,
        answerUrl: params.answerUrl,
        callUuid: mockUuid,
      });

      // Simulate a webhook call asynchronously to transition state to connected/in_progress
      // and simulate the call flow in dev environments.
      setTimeout(async () => {
        try {
          logger.info('VobizProvider [Mock]: simulating incoming answer callback', {
            callUuid: mockUuid,
            answerUrl: params.answerUrl,
          });

          const res = await fetch(params.answerUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              call_uuid: mockUuid,
              event: 'answer',
            }),
          });
          
          if (res.ok) {
            logger.info('VobizProvider [Mock]: simulated answer callback succeeded');
          } else {
            logger.warn('VobizProvider [Mock]: simulated answer callback failed', {
              status: res.status,
            });
          }
        } catch (err) {
          logger.error('VobizProvider [Mock]: failed to simulate answer callback', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }, 1500);

      return {
        callUuid: mockUuid,
        requestUuid: mockUuid,
      };
    }

    const url = `${this.baseUrl}/Account/${activeAuthId}/Call/`;
    const body = {
      from: params.from,
      to: params.to,
      answer_url: params.answerUrl,
      answer_method: 'POST',
      ...(params.ringUrl && { ring_url: params.ringUrl, ring_method: 'POST' }),
      ...(params.hangupUrl && { hangup_url: params.hangupUrl, hangup_method: 'POST' }),
      record: params.record === true, // off unless explicitly requested (audit #32)
    };

    const dynamicHeaders = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'X-Auth-ID': activeAuthId,
      'X-Auth-Token': activeAuthToken,
    };

    logger.info('VobizProvider: initiating call', {
      to: params.to,
      from: params.from,
      answerUrl: params.answerUrl,
      authId: activeAuthId,
      record: body.record,
    });

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: dynamicHeaders,
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const text = await response.text();
        throw new ProviderError(
          'vobiz',
          `Initiate call failed (${response.status}): ${text}`
        );
      }

      const data = (await response.json()) as VobizCallResponse;

      logger.info('VobizProvider: call initiated', {
        requestUuid: data.request_uuid,
      });

      return {
        callUuid: data.request_uuid,
        requestUuid: data.request_uuid,
      };
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const message = err instanceof Error ? err.message : 'Unknown error';
      throw new ProviderError('vobiz', `Initiate call error: ${message}`);
    }
  }

  /** Hangs up an active call. */
  async terminateCall(callUuid: string, userId?: string): Promise<void> {
    if (this.isMock) {
      logger.info('VobizProvider: terminating mock call', { callUuid });
      return;
    }

    const { authId, authToken } = await this.getAuthCredentials(userId);
    const url = `${this.baseUrl}/Account/${authId}/Call/${callUuid}/`;

    logger.info('VobizProvider: terminating call', { callUuid, authId });

    try {
      const response = await fetch(url, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-Auth-ID': authId,
          'X-Auth-Token': authToken,
        },
      });

      if (!response.ok && response.status !== 404) {
        const text = await response.text();
        throw new ProviderError(
          'vobiz',
          `Terminate call failed (${response.status}): ${text}`
        );
      }

      if (response.status === 404) {
        // The id may be the dial REQUEST uuid (call not answered yet, or the CallUUID was never
        // stored): cancel the request too, so the line never stays up (audit #29). 404 = nothing to end.
        const reqResponse = await fetch(`${this.baseUrl}/Account/${authId}/Request/${callUuid}/`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Auth-ID': authId, 'X-Auth-Token': authToken },
        });
        if (!reqResponse.ok && reqResponse.status !== 404) {
          const text = await reqResponse.text();
          throw new ProviderError('vobiz', `Cancel call request failed (${reqResponse.status}): ${text}`);
        }
        logger.info('VobizProvider: call already ended or request cancelled', { callUuid, requestStatus: reqResponse.status });
        return;
      }

      logger.info('VobizProvider: call terminated', { callUuid });
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const message = err instanceof Error ? err.message : 'Unknown error';
      throw new ProviderError('vobiz', `Terminate call error: ${message}`);
    }
  }

  /**
   * Moves the caller's leg of a live call to new XML (hand-off to a person). Vobiz "Transfer Call":
   * POST /Account/{auth_id}/Call/{call_uuid}/ with legs=aleg, aleg_url, aleg_method (202 = done,
   * 404 = call not in progress).
   */
  async transferCall(callUuid: string, alegUrl: string, userId?: string): Promise<'transferred' | 'not_found' | 'failed'> {
    const uuid = (callUuid || '').trim();
    if (!uuid || !/^[A-Za-z0-9-]{8,64}$/.test(uuid) || !/^https:\/\//.test(alegUrl)) return 'failed';
    if (this.isMock) {
      // Never pretend a hand-off worked on a real call: the caller would be left in silence.
      if ((process.env.NODE_ENV || env.NODE_ENV) === 'production') return 'failed';
      logger.info('VobizProvider: mock transfer', { callUuid: uuid });
      return 'transferred';
    }
    try {
      const { authId, authToken } = await this.getAuthCredentials(userId);
      const response = await fetch(`${this.baseUrl}/Account/${authId}/Call/${uuid}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Auth-ID': authId, 'X-Auth-Token': authToken },
        body: JSON.stringify({ legs: 'aleg', aleg_url: alegUrl, aleg_method: 'POST' }),
      });
      logger.info('VobizProvider: transfer call', { callUuid: uuid, status: response.status });
      if (response.status >= 200 && response.status < 300) return 'transferred';
      if (response.status === 404) return 'not_found';
      return 'failed';
    } catch (err) {
      logger.warn('VobizProvider: transfer call error', { callUuid: uuid, error: err instanceof Error ? err.message : String(err) });
      return 'failed';
    }
  }

  /** Queries the status of a specific call. */
  async getCallStatus(callUuid: string, userId?: string): Promise<CallStatusResult> {
    if (this.isMock) {
      return {
        status: 'completed',
        direction: 'outbound',
        duration: 10,
      };
    }

    const { authId, authToken } = await this.getAuthCredentials(userId);
    const url = `${this.baseUrl}/Account/${authId}/Call/${callUuid}/`;

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-Auth-ID': authId,
          'X-Auth-Token': authToken,
        },
      });

      if (!response.ok) {
        const text = await response.text();
        throw new ProviderError(
          'vobiz',
          `Get call status failed (${response.status}): ${text}`
        );
      }

      const data = (await response.json()) as VobizCallStatusResponse;

      return {
        status: data.call_status,
        direction: data.direction,
        duration: data.duration,
      };
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const message = err instanceof Error ? err.message : 'Unknown error';
      throw new ProviderError('vobiz', `Get call status error: ${message}`);
    }
  }

  private buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'X-Auth-ID': this.authId,
      'X-Auth-Token': this.authToken,
    };
  }
}
