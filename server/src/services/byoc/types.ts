/**
 * What every bring-your-own-carrier client offers, whatever the carrier. CarrierConnectionService
 * and the health job talk to this shape only; each carrier client maps its own documented API to it.
 */
export type CarrierErrorKind = 'invalid_credentials' | 'not_found' | 'conflict' | 'rate_limited' | 'timeout' | 'carrier_error' | 'bad_request';

export class CarrierApiError extends Error {
  constructor(public readonly kind: CarrierErrorKind, public readonly status: number | null, message: string) {
    super(message);
    this.name = 'CarrierApiError';
  }
}

export interface AccountNumber {
  /** The carrier's own id for the number when it has one (else null). */
  id: string | null;
  e164: string;
  /** 'active' when the carrier can route calls to it; other values are shown to the customer as-is. */
  status: string;
  voiceEnabled: boolean;
  /** The application the number is attached to at the carrier (bare app id), or null. */
  applicationId: string | null;
  region: string | null;
  country: string | null;
}

export interface AccountBalance {
  balance: number | null;
  availableBalance: number | null;
  currency: string;
  lowBalanceThreshold: number | null;
}

export interface CarrierAccountClient {
  getBalance(): Promise<AccountBalance>;
  /** Numbers on the account; `search` narrows to one number when given (E.164). */
  listNumbers(search?: string): Promise<AccountNumber[]>;
  listApplications(): Promise<Array<{ appId: string; appName: string; answerUrl: string | null; hangupUrl: string | null }>>;
  createApplication(input: { appName: string; answerUrl: string; hangupUrl: string }): Promise<string>;
  updateApplication(appId: string, input: { answerUrl: string; hangupUrl: string }): Promise<void>;
  deleteApplication(appId: string): Promise<void>;
  attachNumber(e164: string, appId: string): Promise<void>;
  /** Not on the account counts as done. */
  detachNumber(e164: string): Promise<void>;
}

/** App names: letters, digits, "-" and "_" only (both carriers' Create Application docs). */
export function applicationNameFor(connectionId: string): string {
  return `Claritiy-AI-${connectionId.replace(/[^A-Za-z0-9]/g, '').slice(0, 12)}`;
}

export const CARRIER_REQUEST_TIMEOUT_MS = 10_000;

export const toNumber = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Shared HTTP error mapping: 401/403 on these account APIs means the keys were refused. */
export function errorFor(status: number, detail: string): CarrierApiError {
  if (status === 401 || status === 403) return new CarrierApiError('invalid_credentials', status, 'The carrier did not accept these keys.');
  if (status === 404) return new CarrierApiError('not_found', 404, detail || 'Not found at the carrier.');
  if (status === 409) return new CarrierApiError('conflict', 409, detail || 'Conflict at the carrier.');
  if (status === 429) return new CarrierApiError('rate_limited', 429, 'The carrier is limiting requests; try again in a minute.');
  if (status === 400) return new CarrierApiError('bad_request', 400, detail || 'The carrier refused the request.');
  return new CarrierApiError('carrier_error', status, detail || `The carrier answered ${status}.`);
}

export async function carrierFetch(url: string, init: RequestInit): Promise<{ status: number; data: any }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(CARRIER_REQUEST_TIMEOUT_MS) });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new CarrierApiError(timedOut ? 'timeout' : 'carrier_error', null, timedOut ? 'The carrier did not answer in time.' : 'The carrier could not be reached.');
  }
  const text = await res.text().catch(() => '');
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (res.ok) return { status: res.status, data };
  throw errorFor(res.status, String(data?.message || data?.error || text || '').slice(0, 200));
}
