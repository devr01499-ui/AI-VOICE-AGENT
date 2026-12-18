/**
 * The carriers a customer can bring (bring your own carrier). Everything carrier-specific that the
 * connection service needs lives here: key formats, the API client, the low-balance default.
 */
import { VobizAccountClient } from './VobizAccountClient';
import { PlivoAccountClient } from './PlivoAccountClient';
import type { CarrierAccountClient } from './types';

export const BYOC_PROVIDERS = ['vobiz', 'plivo'] as const;
export type ByocProvider = typeof BYOC_PROVIDERS[number];

export function isByocProvider(v: unknown): v is ByocProvider {
  return typeof v === 'string' && (BYOC_PROVIDERS as readonly string[]).includes(v);
}

interface CarrierSpec {
  /** Auth ID format as the carrier issues it. */
  authIdRe: RegExp;
  authIdHint: string;
  /** Used when the carrier gives no low-balance threshold of its own. */
  defaultLowBalance: number;
  client(authId: string, authToken: string): CarrierAccountClient;
}

const SPECS: Record<ByocProvider, CarrierSpec> = {
  vobiz: {
    authIdRe: /^[A-Za-z]{2}_[A-Za-z0-9]{4,40}$/,
    authIdHint: 'It starts with two letters and an underscore, for example MA_XXXXXXXX or SA_XXXXXXXX.',
    defaultLowBalance: 200, // INR
    client: (id, token) => new VobizAccountClient(id, token),
  },
  plivo: {
    // Main accounts start "MA", subaccounts "SA", then letters and digits (20 characters in all).
    authIdRe: /^(MA|SA)[A-Z0-9]{14,30}$/,
    authIdHint: 'It starts with MA (or SA for a subaccount) followed by letters and digits, for example MAXXXXXXXXXXXXXXXXXX.',
    defaultLowBalance: 2, // USD
    client: (id, token) => new PlivoAccountClient(id, token),
  },
};

export function carrierSpec(provider: ByocProvider): CarrierSpec {
  return SPECS[provider];
}

export function carrierClient(provider: string, authId: string, authToken: string): CarrierAccountClient {
  if (!isByocProvider(provider)) throw new Error(`Unknown carrier ${provider}`);
  return SPECS[provider].client(authId, authToken);
}
