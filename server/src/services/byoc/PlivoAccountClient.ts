/**
 * Talks to a CUSTOMER's own Plivo account with that account's keys (bring your own carrier).
 * Paths and fields from the Plivo docs (read 2026-12-18):
 *  - auth: HTTP Basic, Auth ID as user and Auth Token as password    (base https://api.plivo.com/v1/Account/{auth_id}/)
 *  - account: GET /Account/{auth_id}/ -> { cash_credits (USD, string), account_type, billing_mode, auto_recharge, ... }
 *  - numbers: GET /Account/{auth_id}/Number/?limit(max 20)&offset&number_startswith
 *      -> objects [{ number (digits, no "+"), application (URI ".../Application/{app_id}/"), voice_enabled, region, ... }]
 *      (the list response shape is not shown in the docs; we read meta/objects like every other Plivo list)
 *  - applications: POST /Application/ { app_name, answer_url, answer_method, hangup_url, hangup_method } -> { app_id, message: "created" }
 *                  GET  /Application/?limit(max 20)&offset&app_name (prefix) -> { meta, objects }
 *                  POST /Application/{app_id}/ (update) -> { message: "changed" }
 *                  DELETE /Application/{app_id}/ -> 204
 *  - attach:  POST /Number/{number}/ { app_id }
 *  - detach:  NOT documented. We send { app_id: "" } and treat a refusal as "could not detach"
 *             (callers log it; inbound calls to a number no longer linked are refused by our webhook).
 * The bad-credentials status is not documented either; Plivo answers 401 in practice, and 401/403 on
 * these account APIs are read as "keys refused". The token is never logged; every request times out.
 */
import { CarrierApiError, carrierFetch, toNumber, type AccountBalance, type AccountNumber, type CarrierAccountClient } from './types';

const PAGE = 20; // Plivo's documented maximum for limit
const MAX_PAGES = 50;

export function plivoApiRoot(): string {
  return String(process.env.PLIVO_API_BASE || 'https://api.plivo.com/v1').trim().replace(/\/+$/, '');
}

/** "/v1/Account/X/Application/123/" -> "123" */
export function appIdFromUri(uri: unknown): string | null {
  const m = /Application\/([^/?#]+)\/?$/.exec(String(uri || '').trim());
  return m ? decodeURIComponent(m[1]) : null;
}

const digitsOf = (e164: string) => String(e164 || '').replace(/\D/g, '');

export class PlivoAccountClient implements CarrierAccountClient {
  private readonly base: string;

  constructor(private readonly authId: string, private readonly authToken: string, base?: string) {
    this.base = base || plivoApiRoot();
  }

  private request(method: string, path: string, body?: unknown) {
    return carrierFetch(`${this.base}/Account/${encodeURIComponent(this.authId)}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.authId}:${this.authToken}`).toString('base64')}`,
        Accept: 'application/json',
        'User-Agent': 'Claritiy-Voice/2.0',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  }

  async getBalance(): Promise<AccountBalance> {
    const { data } = await this.request('GET', '/');
    const credits = toNumber(data?.cash_credits);
    // The docs give cash_credits in USD and no threshold field.
    return { balance: credits, availableBalance: credits, currency: 'USD', lowBalanceThreshold: null };
  }

  async listNumbers(search?: string): Promise<AccountNumber[]> {
    const out: AccountNumber[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({ limit: String(PAGE), offset: String(page * PAGE) });
      if (search) q.set('number_startswith', digitsOf(search));
      const { data } = await this.request('GET', `/Number/?${q.toString()}`);
      const objects: any[] = Array.isArray(data?.objects) ? data.objects : [];
      for (const o of objects) {
        const digits = digitsOf(o?.number);
        if (!digits) continue;
        out.push({
          id: digits,
          e164: `+${digits}`,
          // A number listed on the account is rented and routable; the docs have no status field.
          status: 'active',
          voiceEnabled: o?.voice_enabled !== false,
          applicationId: appIdFromUri(o?.application),
          region: o?.region ? String(o.region) : null,
          country: null,
        });
      }
      if (objects.length < PAGE || (data?.meta && !data.meta.next)) break;
    }
    return search ? out.filter((n) => n.e164 === `+${digitsOf(search)}`) : out;
  }

  async listApplications(): Promise<Array<{ appId: string; appName: string; answerUrl: string | null; hangupUrl: string | null }>> {
    const out: Array<{ appId: string; appName: string; answerUrl: string | null; hangupUrl: string | null }> = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({ limit: String(PAGE), offset: String(page * PAGE), app_name: 'Claritiy-AI-' });
      const { data } = await this.request('GET', `/Application/?${q.toString()}`);
      const objects: any[] = Array.isArray(data?.objects) ? data.objects : [];
      for (const o of objects) {
        if (!o?.app_id) continue;
        out.push({ appId: String(o.app_id), appName: String(o.app_name || ''), answerUrl: o.answer_url || null, hangupUrl: o.hangup_url || null });
      }
      if (objects.length < PAGE || !data?.meta?.next) break;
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
    try {
      await this.request('DELETE', `/Application/${encodeURIComponent(appId)}/`);
    } catch (err) {
      if (err instanceof CarrierApiError && err.kind === 'not_found') return;
      throw err;
    }
  }

  async attachNumber(e164: string, appId: string): Promise<void> {
    await this.request('POST', `/Number/${digitsOf(e164)}/`, { app_id: appId });
  }

  async detachNumber(e164: string): Promise<void> {
    try {
      await this.request('POST', `/Number/${digitsOf(e164)}/`, { app_id: '' });
    } catch (err) {
      if (err instanceof CarrierApiError && err.kind === 'not_found') return;
      throw err;
    }
  }
}
