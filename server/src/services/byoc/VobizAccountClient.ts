/**
 * Talks to a CUSTOMER's own Vobiz account with that account's keys (bring your own carrier).
 * Every path, field and status code here comes from the Vobiz docs (read 2026-12-18):
 *  - auth: headers X-Auth-ID / X-Auth-Token; 401 = invalid credentials      (docs/api-reference/authentication)
 *  - balance: GET  /api/v1/Account/{auth_id}/balance/{currency}            (docs/account/balance)
 *      -> { balance, available_balance, currency, low_balance_threshold, ... }
 *  - numbers: GET  /api/v1/Account/{auth_id}/numbers?page&per_page&search   (docs/account-phone-number/list-account-phone-numbers)
 *      -> { items: [{ id, e164, status, voice_enabled, application_id, region, ... }], page, per_page, total }
 *  - applications: POST /api/v1/Account/{auth_id}/Application/   -> 201 { app_id, message: "created" }
 *                  GET  /api/v1/Account/{auth_id}/Application/?limit&offset -> { meta, objects: [{ app_id, app_name, ... }] }
 *                  POST /api/v1/Account/{auth_id}/Application/{app_id}/  (partial update) -> { message: "changed" }
 *                  DELETE /api/v1/Account/{auth_id}/Application/{app_id}/  (409 while numbers are attached)
 *  - attach:  POST   /api/v1/Account/{auth_id}/numbers/{e164 url-encoded}/application { application_id }
 *    detach:  DELETE /api/v1/Account/{auth_id}/numbers/{e164 url-encoded}/application   (404 = not on the account)
 * The token is never logged. Every request has a timeout. Errors become CarrierApiError with a kind
 * the callers turn into plain customer messages.
 */
import { env } from '../../config/env';

export type CarrierErrorKind = 'invalid_credentials' | 'not_found' | 'conflict' | 'rate_limited' | 'timeout' | 'carrier_error' | 'bad_request';

export class CarrierApiError extends Error {
  constructor(public readonly kind: CarrierErrorKind, public readonly status: number | null, message: string) {
    super(message);
    this.name = 'CarrierApiError';
  }
}

export interface VobizAccountNumber {
  id: string | null;
  e164: string;
  status: string;
  voiceEnabled: boolean;
  applicationId: string | null;
  region: string | null;
  country: string | null;
  accountId: string | null;
}

export interface VobizBalance {
  balance: number | null;
  availableBalance: number | null;
  currency: string;
  lowBalanceThreshold: number | null;
}

export const VOBIZ_REQUEST_TIMEOUT_MS = 10_000;
const MAX_NUMBER_PAGES = 20; // 20 x 100 numbers: far beyond any customer account we serve

export function vobizApiRoot(): string {
  // Same rule as VobizProvider: VOBIZ_API_URL with or without /api/v1; requests go to <root>/api/v1.
  const root = String(env.VOBIZ_API_URL || 'https://api.vobiz.ai').trim().replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
  return `${root || 'https://api.vobiz.ai'}/api/v1`;
}

/** Vobiz app names allow letters, digits, "-" and "_" only (Create Application docs). */
export function applicationNameFor(connectionId: string): string {
  return `Claritiy-AI-${connectionId.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`;
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

export class VobizAccountClient {
  private readonly base: string;

  constructor(private readonly authId: string, private readonly authToken: string, base?: string) {
    this.base = base || vobizApiRoot();
  }

  private async request(method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
    let res: Response;
    try {
      res = await fetch(`${this.base}/Account/${encodeURIComponent(this.authId)}${path}`, {
        method,
        headers: {
          'X-Auth-ID': this.authId,
          'X-Auth-Token': this.authToken,
          'Accept': 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(VOBIZ_REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new CarrierApiError(timedOut ? 'timeout' : 'carrier_error', null, timedOut ? 'The carrier did not answer in time.' : 'The carrier could not be reached.');
    }
    const text = await res.text().catch(() => '');
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (res.ok) return { status: res.status, data };
    const detail = String(data?.message || data?.error || text || '').slice(0, 200);
    if (res.status === 401 || res.status === 403) throw new CarrierApiError('invalid_credentials', res.status, 'The carrier did not accept these keys.');
    if (res.status === 404) throw new CarrierApiError('not_found', 404, detail || 'Not found at the carrier.');
    if (res.status === 409) throw new CarrierApiError('conflict', 409, detail || 'Conflict at the carrier.');
    if (res.status === 429) throw new CarrierApiError('rate_limited', 429, 'The carrier is limiting requests; try again in a minute.');
    if (res.status === 400) throw new CarrierApiError('bad_request', 400, detail || 'The carrier refused the request.');
    throw new CarrierApiError('carrier_error', res.status, detail || `The carrier answered ${res.status}.`);
  }

  async getBalance(currency = 'INR'): Promise<VobizBalance> {
    const { data } = await this.request('GET', `/balance/${encodeURIComponent(currency)}`);
    return {
      balance: num(data?.balance),
      availableBalance: num(data?.available_balance),
      currency: String(data?.currency || currency),
      lowBalanceThreshold: num(data?.low_balance_threshold),
    };
  }

  /** Every number on the account (all pages), as the carrier lists it. */
  async listNumbers(search?: string): Promise<VobizAccountNumber[]> {
    const out: VobizAccountNumber[] = [];
    for (let page = 1; page <= MAX_NUMBER_PAGES; page++) {
      const q = new URLSearchParams({ page: String(page), per_page: '100' });
      if (search) q.set('search', search);
      const { data } = await this.request('GET', `/numbers?${q.toString()}`);
      const items: any[] = Array.isArray(data?.items) ? data.items : [];
      for (const it of items) {
        const e164 = String(it?.e164 || '').trim();
        if (!e164) continue;
        out.push({
          id: it?.id ? String(it.id) : null,
          e164: e164.startsWith('+') ? e164 : `+${e164.replace(/\D/g, '')}`,
          status: String(it?.status || 'unknown'),
          voiceEnabled: it?.voice_enabled !== false,
          applicationId: it?.application_id ? String(it.application_id) : null,
          region: it?.region ? String(it.region) : null,
          country: it?.country ? String(it.country) : null,
          accountId: it?.account_id ? String(it.account_id) : null,
        });
      }
      const total = num(data?.total);
      const perPage = num(data?.per_page) || 100;
      if (items.length < perPage || (total !== null && page * perPage >= total)) break;
    }
    return out;
  }

  async listApplications(): Promise<Array<{ appId: string; appName: string; answerUrl: string | null; hangupUrl: string | null }>> {
    const out: Array<{ appId: string; appName: string; answerUrl: string | null; hangupUrl: string | null }> = [];
    for (let offset = 0; offset < 2000; offset += 100) {
      const { data } = await this.request('GET', `/Application/?limit=100&offset=${offset}`);
      const objects: any[] = Array.isArray(data?.objects) ? data.objects : [];
      for (const o of objects) {
        if (!o?.app_id) continue;
        out.push({ appId: String(o.app_id), appName: String(o.app_name || ''), answerUrl: o.answer_url || null, hangupUrl: o.hangup_url || null });
      }
      if (objects.length < 100 || !data?.meta?.next) break;
    }
    return out;
  }

  async createApplication(input: { appName: string; answerUrl: string; hangupUrl: string }): Promise<string> {
    const { data } = await this.request('POST', '/Application/', {
      app_name: input.appName,
      answer_url: input.answerUrl,
      answer_method: 'POST',
      hangup_url: input.hangupUrl,
      hangup_method: 'POST',
    });
    const appId = data?.app_id ? String(data.app_id) : '';
    if (!appId) throw new CarrierApiError('carrier_error', null, 'The carrier did not return an application id.');
    return appId;
  }

  async updateApplication(appId: string, input: { answerUrl: string; hangupUrl: string }): Promise<void> {
    await this.request('POST', `/Application/${encodeURIComponent(appId)}/`, {
      answer_url: input.answerUrl,
      answer_method: 'POST',
      hangup_url: input.hangupUrl,
      hangup_method: 'POST',
    });
  }

  async deleteApplication(appId: string): Promise<void> {
    await this.request('DELETE', `/Application/${encodeURIComponent(appId)}/`);
  }

  async attachNumber(e164: string, appId: string): Promise<void> {
    await this.request('POST', `/numbers/${encodeURIComponent(e164)}/application`, { application_id: appId });
  }

  /** Detaches a number from whatever application it has. Not on the account (404) counts as done. */
  async detachNumber(e164: string): Promise<void> {
    try {
      await this.request('DELETE', `/numbers/${encodeURIComponent(e164)}/application`);
    } catch (err) {
      if (err instanceof CarrierApiError && err.kind === 'not_found') return;
      throw err;
    }
  }
}
