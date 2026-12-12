/**
 * Owner support view ("open as customer", 2026-12-12).
 *
 * The platform owner opens a single-use link from the admin console. This tab exchanges it for a
 * support session token and then shows that customer's own dashboard. Everything about the session
 * stays in THIS tab (sessionStorage): the owner's own login in other tabs is never read or changed.
 * See installSupportViewStorage() for how the tab is kept apart from the rest of the site.
 *
 * Keep this module free of imports of the API client or the Supabase client: it runs before them.
 */

export const SUPPORT_VIEW_PATH = '/support-view';
const STATE_KEY = 'claritiy_support_view';
const STORAGE_PREFIX = 'claritiy_sv_store:';

export interface SupportViewCustomer {
  id: string;
  email: string;
  fullName: string;
}

export interface SupportViewState {
  token: string;
  expiresAt: string;
  customer: SupportViewCustomer;
}

function readState(): SupportViewState | null {
  try {
    const raw = window.sessionStorage.getItem(STATE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as SupportViewState;
    if (!s || typeof s.token !== 'string' || !s.token.startsWith('sv_') || !s.customer?.id) return null;
    if (!(new Date(s.expiresAt).getTime() > Date.now())) return null;
    return s;
  } catch {
    return null;
  }
}

/** The active support session of this tab, or null. */
export function getSupportView(): SupportViewState | null {
  if (typeof window === 'undefined') return null;
  return readState();
}

export function isSupportView(): boolean {
  return getSupportView() !== null;
}

/** The support token of this tab, or null. The API client sends it instead of a sign-in token. */
export function getSupportToken(): string | null {
  return getSupportView()?.token ?? null;
}

export function saveSupportView(state: SupportViewState): void {
  window.sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
}

/** Forgets the session and everything the dashboard stored in this tab while it was open. */
export function clearSupportView(): void {
  try {
    const ss = window.sessionStorage;
    const keys: string[] = [];
    for (let i = 0; i < ss.length; i++) {
      const k = ss.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) keys.push(k);
    }
    keys.forEach((k) => ss.removeItem(k));
    ss.removeItem(STATE_KEY);
  } catch {
    /* storage unavailable */
  }
}

async function apiBase(): Promise<string> {
  const { API_BASE } = await import('../api');
  return API_BASE;
}

/** Exchanges the single-use link code for a session (support-view entry page). */
export async function openSupportView(code: string): Promise<SupportViewState> {
  const res = await fetch(`${await apiBase()}/api/v2/support-view/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.data?.token) {
    throw new Error(body?.message || 'This support link could not be opened. Create a new one from the admin console.');
  }
  const state: SupportViewState = { token: body.data.token, expiresAt: body.data.expiresAt, customer: body.data.customer };
  saveSupportView(state);
  return state;
}

/** Ends the session on the server (best effort), forgets it here and shows the "ended" page. */
export async function endSupportView(reason: 'exit' | 'expired' = 'exit'): Promise<void> {
  const token = getSupportToken();
  clearSupportView();
  if (token) {
    try {
      await fetch(`${await apiBase()}/api/v2/support-view/end`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: '{}',
        keepalive: true,
      });
    } catch {
      /* the session still expires on its own */
    }
  }
  window.location.replace(`${SUPPORT_VIEW_PATH}?ended=${reason}`);
}

/** A sign-in token never belongs in a support tab: Sign Out there ends the support view instead. */
export async function signOutOrEndSupportView(signOut: () => Promise<unknown>): Promise<void> {
  if (isSupportView()) {
    await endSupportView('exit');
    return;
  }
  await signOut();
}

/** localStorage stand-in for a support tab: keys live in this tab's sessionStorage under a prefix. */
function tabStorage(): Storage {
  const ss = window.sessionStorage;
  const ownKeys = () => {
    const keys: string[] = [];
    for (let i = 0; i < ss.length; i++) {
      const k = ss.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) keys.push(k.slice(STORAGE_PREFIX.length));
    }
    return keys;
  };
  return {
    get length() { return ownKeys().length; },
    key: (i: number) => ownKeys()[i] ?? null,
    getItem: (k: string) => ss.getItem(STORAGE_PREFIX + String(k)),
    setItem: (k: string, v: string) => ss.setItem(STORAGE_PREFIX + String(k), String(v)),
    removeItem: (k: string) => ss.removeItem(STORAGE_PREFIX + String(k)),
    clear: () => ownKeys().forEach((k) => ss.removeItem(STORAGE_PREFIX + k)),
  } as Storage;
}

let installed = false;

/**
 * In a support tab (or on the support-view entry page), point `localStorage` at this tab's own
 * storage before anything else runs. Then:
 *  - the Supabase client finds no sign-in in this tab, so it can never use, refresh or sign out the
 *    owner's own login;
 *  - dashboard caches (profile, agents, numbers...) of the customer never land in the owner's normal
 *    tabs, and the owner's caches never show up here.
 */
export function installSupportViewStorage(): boolean {
  if (installed || typeof window === 'undefined') return installed;
  const onEntryPage = window.location.pathname === SUPPORT_VIEW_PATH;
  if (!onEntryPage && !readState()) return false;
  try {
    const storage = tabStorage();
    Object.defineProperty(window, 'localStorage', { configurable: true, get: () => storage });
    installed = window.localStorage === storage;
  } catch {
    installed = false;
  }
  // Without a separate storage the tab could touch the owner's own login: no support view then.
  if (!installed) clearSupportView();
  return installed;
}

export function supportViewStorageInstalled(): boolean {
  return installed;
}
