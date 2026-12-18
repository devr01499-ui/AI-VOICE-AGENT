/**
 * Bring your own carrier (BYOC): Vobiz and Plivo. Design: docs/BYOC_VOBIZ_ARCHITECTURE.md.
 *
 * The customer opens and verifies their OWN carrier account, buys their number there and pays the
 * carrier directly. Here they connect that account to Claritiy with its Auth ID + Auth Token:
 *  - connect: the keys are checked live (balance API) before anything is stored; the token is
 *    stored encrypted and never returned; Claritiy creates ONE application on their account whose
 *    answer/hangup URLs point at this connection's own webhook path, so every callback is verified
 *    with THIS account's token (both carriers sign callbacks with the token of the account the call belongs to);
 *  - numbers: only numbers the carrier lists on that account can be linked (ownership proof);
 *    linking attaches the number to our application and creates the PhoneNumber row (source byoc);
 *  - disconnect: numbers detached, our application deleted, token wiped, rows kept out of service.
 * One live connection per workspace (either carrier); one carrier account belongs to one workspace.
 */
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';
import { EncryptionService } from '../../utils/EncryptionService';
import { AppError } from '../../types/errors';
import { isPlatformAccount } from '../../utils/kycStatus';
import { CarrierApiError, applicationNameFor, type AccountNumber, type CarrierAccountClient } from './types';
import { BYOC_PROVIDERS, carrierClient, carrierSpec, isByocProvider, type ByocProvider } from './carriers';

export { BYOC_PROVIDERS };

/** Numbers one account may link (owner rule "one number per account", 2026-12-15). Platform accounts: no cap. */
export const BYOC_MAX_NUMBERS_PER_ACCOUNT = 1;

export type ConnectionStatus = 'pending_validation' | 'active' | 'invalid_credentials' | 'revoked';

export interface ConnectionView {
  id: string;
  provider: string;
  authIdMasked: string;
  tokenLast4: string;
  status: ConnectionStatus;
  connectedAt: string | null;
  lastHealthAt: string | null;
  lastHealthError: string | null;
  balance: number | null;
  balanceCurrency: string | null;
  lowBalance: boolean;
  numbersLinked: number;
}

const TOKEN_RE = /^[A-Za-z0-9._~+/=-]{8,256}$/;
const E164_RE = /^\+[1-9]\d{7,14}$/;

export function maskAuthId(authId: string): string {
  const s = String(authId || '');
  if (s.length <= 7) return `${s.slice(0, 3)}****`;
  return `${s.slice(0, 3)}****${s.slice(-3)}`;
}

/** The webhook URLs Claritiy gives a connected account (per connection, so the right token verifies them). */
export function connectionWebhookUrls(connectionId: string, provider: string): { answer: string; hangup: string; status: string } {
  const publicUrl = String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(publicUrl)) {
    throw new AppError(503, 'SERVER_NOT_READY', 'Connecting a carrier account is not available right now. Please try again later.');
  }
  if (!isByocProvider(provider)) throw new AppError(400, 'INVALID_CARRIER', 'Choose a supported carrier.');
  const base = `${publicUrl}/api/v2/webhooks/${provider}/c/${connectionId}`;
  return { answer: `${base}/answer`, hangup: `${base}/hangup`, status: `${base}/status` };
}

function carrierToAppError(err: unknown, context: string): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof CarrierApiError) {
    switch (err.kind) {
      case 'invalid_credentials':
        return new AppError(400, 'INVALID_CARRIER_KEYS', 'Your carrier did not accept these keys. Copy the Auth ID and Auth Token again from your carrier console and paste them here.');
      case 'timeout':
      case 'carrier_error':
        return new AppError(502, 'CARRIER_UNAVAILABLE', 'Your carrier did not answer just now. Please try again in a minute.');
      case 'rate_limited':
        return new AppError(429, 'CARRIER_RATE_LIMITED', 'Your carrier is limiting requests right now. Please try again in a minute.');
      case 'not_found':
        return new AppError(404, 'CARRIER_NOT_FOUND', 'Your carrier could not find that item on your account.');
      default:
        return new AppError(502, 'CARRIER_REFUSED', `Your carrier refused the request (${context}). Please try again or contact support.`);
    }
  }
  logger.error('[BYOC] unexpected error', { context, error: err instanceof Error ? err.message : String(err) });
  return new AppError(500, 'BYOC_ERROR', 'Something went wrong while talking to your carrier. Please try again.');
}

function decryptToken(enc: string): string {
  if (!enc) return '';
  return EncryptionService.decryptWithMetadata(enc).plaintext;
}

async function viewOf(row: any): Promise<ConnectionView> {
  const numbersLinked = await prisma.phoneNumber.count({ where: { userId: row.userId, connectionId: row.id, status: 'active' } });
  return {
    id: row.id,
    provider: row.provider,
    authIdMasked: maskAuthId(row.authId),
    tokenLast4: row.tokenLast4,
    status: row.status,
    connectedAt: row.connectedAt ? row.connectedAt.toISOString() : null,
    lastHealthAt: row.lastHealthAt ? row.lastHealthAt.toISOString() : null,
    lastHealthError: row.lastHealthError || null,
    balance: typeof row.lastBalance === 'number' ? row.lastBalance : null,
    balanceCurrency: row.balanceCurrency || null,
    lowBalance: Boolean(row.lowBalanceAt),
    numbersLinked,
  };
}

/** Creates or repoints Claritiy's application on the customer's account; returns its app_id. */
export async function ensureApplication(client: CarrierAccountClient, connectionId: string, provider: string, existingAppId: string | null): Promise<string> {
  const urls = connectionWebhookUrls(connectionId, provider);
  if (existingAppId) {
    try {
      await client.updateApplication(existingAppId, { answerUrl: urls.answer, hangupUrl: urls.hangup });
      return existingAppId;
    } catch (err) {
      if (!(err instanceof CarrierApiError && err.kind === 'not_found')) throw err;
    }
  }
  const name = applicationNameFor(connectionId);
  const found = (await client.listApplications()).find((a) => a.appName === name);
  if (found) {
    await client.updateApplication(found.appId, { answerUrl: urls.answer, hangupUrl: urls.hangup });
    return found.appId;
  }
  return client.createApplication({ appName: name, answerUrl: urls.answer, hangupUrl: urls.hangup });
}

/** The workspace's live connection (any carrier): at most one is not revoked (connect enforces it). */
function currentRow(userId: string) {
  return prisma.carrierConnection.findFirst({ where: { userId, status: { not: 'revoked' } }, orderBy: { updatedAt: 'desc' } });
}

export class CarrierConnectionService {
  static async get(userId: string): Promise<ConnectionView | null> {
    const row = await currentRow(userId);
    return row ? viewOf(row) : null;
  }

  /**
   * Keys of the user's ACTIVE connection, for placing and controlling calls. Null when the user has
   * none (the caller then falls back to the managed path).
   */
  static async getActiveCredentials(userId: string, provider: ByocProvider): Promise<{ connectionId: string; authId: string; authToken: string } | null> {
    const row = await prisma.carrierConnection.findFirst({ where: { userId, provider, status: 'active' } });
    if (!row || !row.authTokenEnc) return null;
    const authToken = decryptToken(row.authTokenEnc);
    if (!authToken) return null;
    return { connectionId: row.id, authId: row.authId, authToken };
  }

  /** Keys of one ACTIVE connection (calls on a number linked through it). Null when not active. */
  static async credentialsForConnection(connectionId: string | null | undefined): Promise<{ provider: string; userId: string; authId: string; authToken: string } | null> {
    if (!connectionId || !/^[0-9a-f-]{36}$/i.test(connectionId)) return null;
    const row = await prisma.carrierConnection.findFirst({ where: { id: connectionId, status: 'active' } });
    if (!row || !row.authTokenEnc) return null;
    const authToken = decryptToken(row.authTokenEnc);
    return authToken ? { provider: row.provider, userId: row.userId, authId: row.authId, authToken } : null;
  }

  /** The decrypted token of one connection (webhook verification). Null when unknown or not active. */
  static async getWebhookToken(connectionId: string, provider: ByocProvider): Promise<{ userId: string; token: string } | null> {
    if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return null;
    const row = await prisma.carrierConnection.findFirst({ where: { id: connectionId, provider } });
    if (!row || row.status !== 'active' || !row.authTokenEnc) return null;
    const token = decryptToken(row.authTokenEnc);
    return token ? { userId: row.userId, token } : null;
  }

  static async connect(userId: string, input: { provider?: unknown; authId?: unknown; authToken?: unknown }): Promise<ConnectionView> {
    const provider = input?.provider === undefined || input?.provider === null || input?.provider === '' ? 'vobiz' : input.provider;
    if (!isByocProvider(provider)) throw new AppError(400, 'INVALID_CARRIER', 'Choose a supported carrier.');
    const spec = carrierSpec(provider);
    const authId = String(input?.authId ?? '').trim();
    const authToken = String(input?.authToken ?? '').trim();
    if (!spec.authIdRe.test(authId)) {
      throw new AppError(400, 'INVALID_AUTH_ID', `That Auth ID does not look right. ${spec.authIdHint}`);
    }
    if (!TOKEN_RE.test(authToken)) {
      throw new AppError(400, 'INVALID_AUTH_TOKEN', 'That Auth Token does not look right. Copy it again from your carrier console (no spaces).');
    }

    // One live connection per workspace: another carrier (or another account) must be disconnected first.
    const other = await prisma.carrierConnection.findFirst({ where: { userId, status: { not: 'revoked' }, provider: { not: provider } }, select: { id: true } });
    const mine = await prisma.carrierConnection.findFirst({ where: { userId, provider } });
    if (other || (mine && mine.status === 'active' && mine.authId !== authId)) {
      throw new AppError(409, 'ALREADY_CONNECTED', 'Your workspace is already connected to another carrier account. Disconnect it first, then connect the new one.');
    }
    const holder = await prisma.carrierConnection.findFirst({ where: { provider, authId } });
    if (holder && holder.userId !== userId && holder.status !== 'revoked') {
      throw new AppError(409, 'ACCOUNT_IN_USE', 'This carrier account is already connected to another workspace. Each carrier account can be connected to one workspace only.');
    }

    // 1. The carrier must accept the keys before anything is stored.
    const client = carrierClient(provider, authId, authToken);
    let balance;
    try {
      balance = await client.getBalance();
    } catch (err) {
      throw carrierToAppError(err, 'checking your keys');
    }

    // 2. Store (encrypted). A revoked row of another workspace for the same account is removed first.
    if (holder && holder.userId !== userId && holder.status === 'revoked') {
      await prisma.carrierConnection.delete({ where: { id: holder.id } }).catch(() => {});
    }
    const data = {
      authId,
      authTokenEnc: EncryptionService.encrypt(authToken),
      tokenLast4: authToken.slice(-4),
      status: 'pending_validation',
      lastBalance: balance.availableBalance ?? balance.balance,
      balanceCurrency: balance.currency,
      lastHealthAt: new Date(),
      lastHealthError: null,
      revokedAt: null,
    };
    const sameAccount = mine && mine.authId === authId;
    const row = mine
      ? await prisma.carrierConnection.update({ where: { id: mine.id }, data: { ...data, applicationId: sameAccount ? mine.applicationId : null } })
      : await prisma.carrierConnection.create({ data: { ...data, userId, provider } });

    // 3. Claritiy's application on their account (answer/hangup -> this connection's webhooks).
    let applicationId: string;
    try {
      applicationId = await ensureApplication(client, row.id, provider, row.applicationId);
    } catch (err) {
      const appErr = carrierToAppError(err, 'setting up call handling');
      await prisma.carrierConnection.update({ where: { id: row.id }, data: { lastHealthError: appErr.message } }).catch(() => {});
      throw appErr;
    }

    const active = await prisma.carrierConnection.update({
      where: { id: row.id },
      data: { status: 'active', applicationId, connectedAt: row.connectedAt || new Date(), lowBalanceAt: null },
    });
    logger.info('[BYOC] carrier account connected', { userId, provider, connectionId: active.id, authId: maskAuthId(authId) });

    // Numbers linked earlier on the same account are attached again (they were detached on disconnect).
    if (sameAccount) await CarrierConnectionService.reattachNumbers(active.id).catch(() => {});
    return viewOf(active);
  }

  /** Replaces the token of the connected account (checked live first). */
  static async rotate(userId: string, input: { authToken?: unknown }): Promise<ConnectionView> {
    const row = await currentRow(userId);
    if (!row) throw new AppError(404, 'NOT_CONNECTED', 'No carrier account is connected.');
    return CarrierConnectionService.connect(userId, { provider: row.provider, authId: row.authId, authToken: input?.authToken });
  }

  static async disconnect(userId: string): Promise<{ disconnected: boolean; numbersUnlinked: number }> {
    const rows = await prisma.carrierConnection.findMany({ where: { userId, status: { not: 'revoked' } } });
    let numbersUnlinked = 0;
    for (const row of rows) numbersUnlinked += await CarrierConnectionService.disconnectRow(row);
    return { disconnected: rows.length > 0, numbersUnlinked };
  }

  private static async disconnectRow(row: any): Promise<number> {
    const userId: string = row.userId;
    const numbers = await prisma.phoneNumber.findMany({ where: { userId, connectionId: row.id }, select: { id: true, phoneNumber: true } });
    const token = decryptToken(row.authTokenEnc);
    if (token) {
      const client = carrierClient(row.provider, row.authId, token);
      for (const n of numbers) await client.detachNumber(n.phoneNumber).catch(() => {});
      if (row.applicationId) await client.deleteApplication(row.applicationId).catch(() => {});
    }
    // Rows stay (call history, batches) but are out of service; a reconnect of the same account
    // re-attaches them. Inbound routing rows go.
    await prisma.$transaction([
      prisma.inboundConfig.deleteMany({ where: { phoneNumberId: { in: numbers.map((n) => n.id) } } }),
      prisma.phoneNumber.updateMany({ where: { userId, connectionId: row.id }, data: { status: 'disconnected', inboundLinkedAt: null } }),
      prisma.carrierConnection.update({
        where: { id: row.id },
        data: { status: 'revoked', authTokenEnc: '', applicationId: null, revokedAt: new Date(), lowBalanceAt: null },
      }),
    ]);
    logger.info('[BYOC] carrier account disconnected', { userId, provider: row.provider, connectionId: row.id, numbers: numbers.length });
    return numbers.length;
  }

  private static async clientFor(userId: string): Promise<{ row: any; client: CarrierAccountClient }> {
    const row = await currentRow(userId);
    if (!row) throw new AppError(404, 'NOT_CONNECTED', 'Connect your carrier account first.');
    if (row.status !== 'active') throw new AppError(409, 'CONNECTION_NOT_ACTIVE', 'Your carrier account needs to be reconnected: its keys stopped working. Paste fresh keys to continue.');
    const token = decryptToken(row.authTokenEnc);
    if (!token) throw new AppError(409, 'CONNECTION_NOT_ACTIVE', 'Your carrier account needs to be reconnected.');
    return { row, client: carrierClient(row.provider, row.authId, token) };
  }

  /** The numbers on the connected account, with their state in Claritiy. */
  static async listNumbers(userId: string): Promise<Array<{
    phoneNumber: string; carrierStatus: string; usable: boolean; linked: boolean; phoneNumberId: string | null; agentId: string | null; inboundReady: boolean;
  }>> {
    const { row, client } = await CarrierConnectionService.clientFor(userId);
    let items: AccountNumber[];
    try {
      items = await client.listNumbers();
    } catch (err) {
      throw carrierToAppError(err, 'listing your numbers');
    }
    const local = await prisma.phoneNumber.findMany({
      where: { userId, connectionId: row.id },
      select: { id: true, phoneNumber: true, status: true, assignedAgentId: true, inboundLinkedAt: true },
    });
    const byNumber = new Map(local.map((l) => [l.phoneNumber, l]));
    return items
      .filter((it) => it.status !== 'released')
      .map((it) => {
        const l = byNumber.get(it.e164);
        const linked = Boolean(l && l.status === 'active');
        return {
          phoneNumber: it.e164,
          carrierStatus: it.status,
          usable: it.status === 'active' && it.voiceEnabled,
          linked,
          phoneNumberId: linked ? l!.id : null,
          agentId: linked ? l!.assignedAgentId : null,
          inboundReady: linked && Boolean(l!.inboundLinkedAt) && it.applicationId === row.applicationId,
        };
      });
  }

  /** Links one number of the connected account to Claritiy (and optionally to an agent). */
  static async linkNumber(userId: string, input: { phoneNumber?: unknown; agentId?: unknown }): Promise<{ phoneNumberId: string; phoneNumber: string; inboundReady: boolean }> {
    const e164 = String(input?.phoneNumber ?? '').trim().replace(/[\s()-]/g, '');
    if (!E164_RE.test(e164)) throw new AppError(400, 'INVALID_NUMBER', 'Choose a number in international format, for example +919876543210.');
    const agentId = input?.agentId ? String(input.agentId) : null;
    if (agentId) {
      const agent = await prisma.agent.findFirst({ where: { id: agentId, userId }, select: { id: true } });
      if (!agent) throw new AppError(404, 'AGENT_NOT_FOUND', 'That agent was not found in your workspace.');
    }

    const { row, client } = await CarrierConnectionService.clientFor(userId);

    // Ownership proof: the carrier must list this number on THIS account, active and voice-enabled.
    let carrierNumber: AccountNumber | undefined;
    try {
      carrierNumber = (await client.listNumbers(e164)).find((n) => n.e164 === e164);
    } catch (err) {
      throw carrierToAppError(err, 'checking the number');
    }
    if (!carrierNumber) throw new AppError(404, 'NUMBER_NOT_ON_ACCOUNT', 'This number is not on your connected carrier account. Buy it in your carrier console first, then refresh the list.');
    if (carrierNumber.status !== 'active' || !carrierNumber.voiceEnabled) {
      throw new AppError(409, 'NUMBER_NOT_ACTIVE', `Your carrier shows this number as "${carrierNumber.status}". It can be connected once the carrier marks it active for voice.`);
    }

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { accountType: true, email: true } });
    const existing = await prisma.phoneNumber.findFirst({ where: { phoneNumber: e164 } });
    if (existing && existing.userId !== userId && !(existing.source === 'byoc' && existing.status === 'disconnected')) {
      throw new AppError(409, 'NUMBER_IN_USE', 'This number is already connected to another workspace.');
    }
    if (existing && existing.userId === userId && existing.source !== 'byoc') {
      throw new AppError(409, 'NUMBER_MANAGED', 'This number is already set up in your workspace through Claritiy.');
    }
    if (!isPlatformAccount(user)) {
      const linkedCount = await prisma.phoneNumber.count({
        where: { userId, status: { in: ['active', 'activation_pending', 'release_pending'] }, NOT: { phoneNumber: e164 } },
      });
      if (linkedCount >= BYOC_MAX_NUMBERS_PER_ACCOUNT) {
        throw new AppError(409, 'NUMBER_LIMIT', 'Your plan includes one phone number. Remove the number you have connected before adding another.');
      }
    }

    const fields = {
      userId,
      source: 'byoc',
      connectionId: row.id,
      telephonyProvider: row.provider,
      countryCode: e164.startsWith('+91') ? 'IN' : (carrierNumber.country || 'XX'),
      region: carrierNumber.region,
      type: 'local',
      status: 'active',
      // The carrier verified the account holder before it let them rent this number (their own KYC).
      kycStatus: 'verified',
      aadhaarRequired: false,
      monthlyCost: 0,
      setupFee: 0,
      currency: 'INR',
      vobizNumberId: row.provider === 'vobiz' ? carrierNumber.id : null,
      inboundEnabled: true,
      inboundLinkedAt: null as Date | null,
      ...(agentId ? { assignedAgentId: agentId } : {}),
    };
    const phone = await prisma.$transaction(async (tx) => {
      if (existing && existing.userId !== userId) await tx.inboundConfig.deleteMany({ where: { phoneNumberId: existing.id } });
      const saved = existing
        ? await tx.phoneNumber.update({ where: { id: existing.id }, data: { ...fields, purchasedAt: new Date() } })
        : await tx.phoneNumber.create({ data: { phoneNumber: e164, ...fields } });
      if (agentId) {
        const cfg = await tx.inboundConfig.findFirst({ where: { phoneNumberId: saved.id } });
        if (cfg) await tx.inboundConfig.update({ where: { id: cfg.id }, data: { agentId } });
        else await tx.inboundConfig.create({ data: { phoneNumberId: saved.id, agentId } });
      }
      return saved;
    });

    // Attach to our application on their account so incoming calls reach Claritiy. A failure is
    // retried by the health job; the number still works for outgoing calls meanwhile.
    let inboundReady = false;
    try {
      if (!row.applicationId) throw new CarrierApiError('not_found', 404, 'application missing');
      await client.attachNumber(e164, row.applicationId);
      await prisma.phoneNumber.update({ where: { id: phone.id }, data: { inboundLinkedAt: new Date() } });
      inboundReady = true;
    } catch (err) {
      logger.warn('[BYOC] number linked but not attached for inbound yet (health job retries)', {
        userId, connectionId: row.id, error: err instanceof Error ? err.message : String(err),
      });
    }
    logger.info('[BYOC] number linked', { userId, connectionId: row.id, phoneNumberId: phone.id, inboundReady });
    return { phoneNumberId: phone.id, phoneNumber: e164, inboundReady };
  }

  /** Unlinks a connected number: detached at the carrier (never released: it is the customer's). */
  static async unlinkNumber(userId: string, phoneNumberId: string): Promise<{ unlinked: boolean }> {
    const phone = await prisma.phoneNumber.findFirst({ where: { id: phoneNumberId, userId, source: 'byoc' } });
    if (!phone) throw new AppError(404, 'NOT_FOUND', 'Phone number not found.');
    if (phone.connectionId) {
      const row = await prisma.carrierConnection.findFirst({ where: { id: phone.connectionId, userId } });
      const token = row?.authTokenEnc ? decryptToken(row.authTokenEnc) : '';
      if (row && token) {
        try {
          await carrierClient(row.provider, row.authId, token).detachNumber(phone.phoneNumber);
        } catch (err) {
          logger.warn('[BYOC] detach failed while unlinking (number removed from Claritiy anyway)', { userId, phoneNumberId, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    await prisma.inboundConfig.deleteMany({ where: { phoneNumberId: phone.id } });
    await prisma.phoneNumber.deleteMany({ where: { id: phone.id, userId } });
    logger.info('[BYOC] number unlinked', { userId, phoneNumberId });
    return { unlinked: true };
  }

  /** After a reconnect of the same account: numbers kept from before are attached and served again. */
  static async reattachNumbers(connectionId: string): Promise<number> {
    const row = await prisma.carrierConnection.findFirst({ where: { id: connectionId, status: 'active' } });
    if (!row?.applicationId) return 0;
    const token = decryptToken(row.authTokenEnc);
    if (!token) return 0;
    const client = carrierClient(row.provider, row.authId, token);
    const rows = await prisma.phoneNumber.findMany({ where: { userId: row.userId, connectionId: row.id, status: { in: ['active', 'disconnected'] } } });
    let n = 0;
    for (const p of rows) {
      try {
        await client.attachNumber(p.phoneNumber, row.applicationId);
        await prisma.phoneNumber.update({ where: { id: p.id }, data: { status: 'active', inboundLinkedAt: new Date() } });
        n++;
      } catch { /* the health job tries again */ }
    }
    return n;
  }
}
