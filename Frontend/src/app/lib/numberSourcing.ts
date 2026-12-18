/**
 * Where this workspace's phone numbers come from (owner 2026-12-18, docs/BYOC_VOBIZ_ARCHITECTURE.md):
 *  - managedNumbers false (default): the customer connects their OWN carrier account and links its
 *    numbers (bring your own carrier); buying a number and KYC in Claritiy are hidden;
 *  - managedNumbers true (admin switch): the old flow (Claritiy buys the number, KYC in Settings).
 * The server decides (GET /api/v2/carrier-connections); this only reads it, once, shared by every screen.
 */
import { useEffect, useState } from 'react';
import { apiClient } from '../api';

export type CarrierConnectionStatus = 'pending_validation' | 'active' | 'invalid_credentials' | 'revoked';

export interface CarrierConnectionView {
  id: string;
  provider: string;
  authIdMasked: string;
  tokenLast4: string;
  status: CarrierConnectionStatus;
  connectedAt: string | null;
  lastHealthAt: string | null;
  lastHealthError: string | null;
  balance: number | null;
  balanceCurrency: string | null;
  lowBalance: boolean;
  numbersLinked: number;
}

export interface NumberSourcingState {
  loaded: boolean;
  managedNumbers: boolean;
  connection: CarrierConnectionView | null;
}

let state: NumberSourcingState = { loaded: false, managedNumbers: false, connection: null };
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: NumberSourcingState) {
  state = next;
  for (const l of listeners) l();
}

/** Reads the server's answer (again when `force`). Never throws: on failure the new flow is shown. */
export function loadNumberSourcing(force = false): Promise<void> {
  if (inflight) return inflight;
  if (state.loaded && !force) return Promise.resolve();
  inflight = (async () => {
    try {
      const res = await apiClient.get('/api/v2/carrier-connections');
      const data = res.data?.data as { connection?: CarrierConnectionView | null; managedNumbers?: boolean } | undefined;
      set({ loaded: true, managedNumbers: data?.managedNumbers === true, connection: data?.connection ?? null });
    } catch {
      set({ ...state, loaded: true });
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function setCarrierConnection(connection: CarrierConnectionView | null) {
  set({ ...state, loaded: true, connection });
}

export function useNumberSourcing(): NumberSourcingState {
  const [snap, setSnap] = useState(state);
  useEffect(() => {
    const l = () => setSnap(state);
    listeners.add(l);
    void loadNumberSourcing();
    l();
    return () => { listeners.delete(l); };
  }, []);
  return snap;
}
