/**
 * api.ts — Centralized typed API client for Claritiy Voice Frontend
 *
 * SIGNALING DESTINATION: https://ai-voice-agent-backend-mv32.onrender.com
 * All requests include `x-user-id` header for dev-mode auth bypass.
 *
 * Non-JSON fallback shield: All fetches check Content-Type before JSON.parse
 * to prevent HTML 404 pages from throwing parse errors.
 */

import { supabase } from "./lib/supabaseClient";
import { getSupportToken, endSupportView, supportViewStorageInstalled } from "./lib/supportView";
import { AUTH_NOTICE_KEY } from "./lib/plans";
import { raiseIfBlocking } from "./lib/systemDialog";

const PRODUCTION_TARGET = 'https://ai-voice-agent-backend-mv32.onrender.com';

let envUrl = 
  (import.meta as any).env?.VITE_API_BASE_URL || 
  (import.meta as any).env?.VITE_API_URL || 
  (import.meta as any).env?.VITE_BACKEND_URL || 
  PRODUCTION_TARGET;

// Strip any stray markdown/bracket characters, however partial or malformed
envUrl = envUrl.replace(/[\[\]()]/g, '').trim();

// Validate the result is actually a usable URL before trusting it —
// if it isn't, fall back to the known-good production target and warn loudly
try {
  new URL(envUrl);
  if ((envUrl.match(/https?:\/\//g) || []).length > 1) throw new Error('Multiple URLs detected');
} catch {
  console.error('[api.ts] Invalid API base URL detected in environment configuration, falling back to production target:', envUrl);
  envUrl = PRODUCTION_TARGET;
}

export const API_BASE = envUrl.endsWith('/') ? envUrl.slice(0, -1) : envUrl;

/** Seeded fallback user ID for dev-mode auth bypass */
export const DEV_USER_ID = "1e69187e-82d5-4166-929f-4bbba90e5304";

/** Default agent ID for outbound calls */
export const DEFAULT_AGENT_ID = "d0eebc99-9c0b-4ef8-bb6d-6bb9bd380d22";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ApiAgent {
  id: string;
  name: string;
  description: string | null;
  agentType: string;
  status: string;
  version: number;
  workspaceId: string | null;
  model: string | null;
  voiceName: string | null;
  temperature: number | null;
  systemPrompt: string | null;
  flowGraph: string | null;
  agentConfig: unknown;
  isRecordingEnabled?: boolean;
  isTranscriptionEnabled?: boolean;
  systemVoice?: string | null;
  languageMode?: string | null;
  direction?: string | null;
  industry?: string | null;
  firstMessage?: string | null;
  tags?: string[];
  /** GET /agents list only: every call this agent has made or taken (counted by the server). */
  callCount?: number;
  qaEvaluation?: {
    overallScore: number;
    passed: boolean;
    status: 'PASS' | 'WARN' | 'FAIL';
    summary: string;
    flaggedIssues: string[];
  };
  createdAt: string;
  updatedAt: string;
}

export interface ApiCall {
  id: string;
  direction?: 'inbound' | 'outbound';
  callDirection?: string;
  status: string;
  /** Live calls only: the caller has been handed to a person (ringing or connected). */
  handoff?: { kind: 'human'; status: string; destination: string | null } | null;
  contactNumber?: string;
  businessNumber?: string;
  phoneNumber?: string;
  recipientPhoneNumber?: string;
  fromPhoneNumber?: string;
  agentName?: string;
  agentId?: string;
  agent?: { name: string } | null;
  startedAt?: string | null;
  endedAt?: string | null;
  duration?: number | null;
  durationSeconds?: number | null;
  billedMinutes?: number;
  hasTranscript?: boolean;
  hasRecording?: boolean;
  recordingUrl?: string | null;
  transcript?: string | null;
  sentiment?: string | null;
  summary?: string | null;
  userId?: string;
  batchId?: string | null;
  batchName?: string | null;
  lastError?: string | null;
  lastErrorCode?: string | null;
  endReason?: string | null;
  endDetail?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface ApiProfile {
  id: string;
  email: string;
  fullName: string | null;
  billingBalance: number | null;
  geminiApiKey?: string | null;
  callingBalanceMinutes?: number | null;
  workspaceRole?: string;
  accountType?: string;
  /** Server-decided: API keys, webhooks and MCP need an active paid plan. */
  hasPaidPlan?: boolean;
  /** Server-decided, free plan only: the 30 free test minutes (desktop tests and test calls) and what is left. */
  freeTest?: { totalSeconds: number; secondsLeft: number } | null;
}


export interface ApiResponse<T> {
  success: boolean;
  data: T;
  count?: number;
  error?: string;
}

export interface InitiateCallPayload {
  phoneNumber: string;
  agentId: string;
  userId?: string;
  fromPhoneNumber?: string;
  record?: boolean;
  userData?: Record<string, unknown>;
  maxDuration?: number;
}

export interface CreateAgentPayload {
  name: string;
  description?: string;
  agentType?: string;
  status?: string;
  model?: string;
  voiceName?: string;
  temperature?: number;
  systemPrompt?: string;
  flowGraph?: string;
  agentConfig?: Record<string, unknown>;
  tags?: string[];
  workspaceId?: string;
  isRecordingEnabled?: boolean;
  isTranscriptionEnabled?: boolean;
  systemVoice?: string;
}

// ─── Core Fetch Helper ────────────────────────────────────────────────────────

/** Where the Supabase client keeps the current session (lib/supabaseClient.ts storageKey). */
const SESSION_STORAGE_KEY = 'claritiy_voice_supabase_auth_token';

/** True when a JWT's exp is at least 30 s away (an unreadable exp counts as usable). */
function tokenIsFresh(token: string): boolean {
  try {
    const part = token.split('.')[1] || '';
    const payload = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
    const exp = Number(payload?.exp);
    return !Number.isFinite(exp) || exp * 1000 > Date.now() + 30_000;
  } catch {
    return true;
  }
}

/**
 * The current session's access token, or null (then callers ask the Supabase client, which
 * refreshes). New-user bounce (2026-12-06): this used to prefer any leftover "sb-*-auth-token"
 * entry (an older build's or another login's session) and never checked expiry, so a fresh account
 * could send an old token, get a 401, be signed out and land on the home page.
 */
export function getAuthToken(): string | null {
  // Owner support view (lib/supportView.ts): this tab acts as the customer with its own token.
  const supportToken = getSupportToken();
  if (supportToken) return supportToken;
  try {
    const candidates: Array<string | null> = [];
    const sessionData = localStorage.getItem(SESSION_STORAGE_KEY);
    if (sessionData) {
      try { candidates.push(JSON.parse(sessionData)?.access_token || null); } catch { /* malformed */ }
    }
    candidates.push(localStorage.getItem('token'));
    for (const t of candidates) {
      if (t && t !== 'undefined' && t !== 'null' && !t.startsWith('{') && tokenIsFresh(t)) return t;
    }
    return null;
  } catch (error) {
    console.error("[getAuthToken Extraction Fault]:", error);
    return null;
  }
}

/** One refresh of the Supabase session after a 401; the new token, or null. */
async function refreshedToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.refreshSession();
    const token = data?.session?.access_token || null;
    if (token) localStorage.setItem('token', token);
    return token;
  } catch {
    return null;
  }
}

export async function getValidAuthToken(): Promise<string | null> {
  let token: string | null = getAuthToken();
  if (!token) {
    const sessionResult = await supabase.auth.getSession().catch(() => null);
    token = sessionResult?.data?.session?.access_token || null;
  }
  if (!token || token === 'undefined' || token === 'null' || token.startsWith('{')) {
    return null;
  }
  return token;
}

/**
 * Every error apiFetch throws carries the server's code, the HTTP status and the request id (the
 * support reference), so lib/systemDialog can show the right dialog and send the customer to the
 * place the problem is solved. The message stays as before for code that reads it.
 */
export class ApiError extends Error {
  code?: string;
  status?: number;
  requestId?: string;
  retryAfterSec?: number;
  /** A readable sentence from the server, when the message itself is a code. */
  detail?: string;
  constructor(message: string, info: { code?: string; status?: number; requestId?: string | null; retryAfterSec?: number } = {}) {
    super(message);
    this.name = 'ApiError';
    if (info.code) this.code = info.code;
    if (info.status) this.status = info.status;
    if (info.requestId) this.requestId = info.requestId;
    if (info.retryAfterSec) this.retryAfterSec = info.retryAfterSec;
  }
}

const NETWORK_MESSAGE = 'We could not reach Claritiy. Please check your internet connection and try again.';

let sessionEndedAt = 0;
/** True for a few seconds after the server ended the session: several requests fail together and
 *  each signs out, so App must keep sending the customer to the sign-in page, not home. */
export function sessionEndedRecently(): boolean {
  return Date.now() - sessionEndedAt < 15_000;
}

/** The session was refused for good: the sign-in page explains why (lib/plans AUTH_NOTICE_KEY). */
function noteSessionEnded(text?: string) {
  sessionEndedAt = Date.now();
  try { sessionStorage.setItem(AUTH_NOTICE_KEY, text || 'Your session has ended. Please sign in again.'); } catch { /* private mode */ }
}

/** Server paging info sent next to `data` by list endpoints (calls, contacts…). */
export interface ApiPagination {
  total: number;
  limit?: number;
  offset?: number;
  page?: number;
  totalPages?: number;
  hasMore?: boolean;
}

/** Calls the API and returns the data together with the server's paging info (audit #75, #110:
 *  apiFetch returns only `data`, so list pages could not know the real total). */
async function apiFetchWithMeta<T>(
  path: string,
  options: RequestInit = {}
): Promise<{ data: T; pagination?: ApiPagination; summary?: unknown }> {
  const url = `${API_BASE}${path}`;

  let token: string | null = getAuthToken();

  // Asymmetric fallback: retrieve active Supabase session asynchronously if needed
  if (!token) {
    const sessionResult = await supabase.auth.getSession().catch(() => null);
    token = sessionResult?.data?.session?.access_token || null;
  }

  const isPublicPath =
    path.startsWith('/api/v2/user/consent') ||
    path.startsWith('/api/v2/user/validate-signup') ||
    path.startsWith('/health');

  if ((!token || token === 'undefined' || token === 'null' || token.startsWith('{')) && !isPublicPath) {
    if (supportViewStorageInstalled()) {
      // A support tab whose 60 minutes are over: never fall back to any sign-in.
      await endSupportView('expired');
      throw new Error("UNAUTHORIZED_ACCESS");
    }
    await supabase.auth.signOut().catch(() => {});
    throw new Error("UNAUTHORIZED_ACCESS");
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(token && token !== 'undefined' && token !== 'null' ? { "Authorization": `Bearer ${token}` } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };

  // Read-only requests are retried when the server says "briefly unavailable" (502/503/504, e.g.
  // during a restart): safe because GET has no side effects. Writes are never retried here.
  const method = (options.method || 'GET').toUpperCase();
  const maxAttempts = method === 'GET' ? 3 : 1;
  let res!: Response;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      res = await fetch(url, { ...options, headers });
    } catch (err: any) {
      if (err?.name === 'TypeError' || err?.message === 'Failed to fetch') {
        throw new ApiError(NETWORK_MESSAGE, { code: 'NETWORK_UNAVAILABLE' });
      }
      throw err;
    }
    if (attempt === maxAttempts || ![502, 503, 504].includes(res.status)) break;
    const retryAfterSec = Number(res.headers.get('retry-after'));
    const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? Math.min(retryAfterSec, 5) * 1000 : attempt * 1000;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  if (res.status === 401 && supportViewStorageInstalled()) {
    // Support view ended (Exit elsewhere, expired, or the owner account was disabled).
    await endSupportView('expired');
    throw new Error("UNAUTHORIZED_ACCESS");
  }

  if (res.status === 401) {
    // A token can be refused only because it went stale: refresh the session once and retry
    // before signing the customer out (a real refusal, e.g. an admin sign-out, still signs out).
    const fresh = await refreshedToken();
    if (fresh && fresh !== token) {
      try {
        res = await fetch(url, { ...options, headers: { ...headers, Authorization: `Bearer ${fresh}` } });
      } catch {
        throw new ApiError(NETWORK_MESSAGE, { code: 'NETWORK_UNAVAILABLE' });
      }
    }
    if (res.status === 401) {
      // Tell the customer why on the sign-in page (a support sign-out carries its own text).
      const body = await res.clone().json().catch(() => null) as any;
      const serverText = typeof body?.message === 'string' ? body.message : '';
      noteSessionEnded(body?.error === 'SESSION_REVOKED' && serverText ? serverText : undefined);
      await supabase.auth.signOut().catch(() => {});
      throw new ApiError("UNAUTHORIZED_ACCESS", { code: typeof body?.error === 'string' && /^[A-Z_]+$/.test(body.error) ? body.error : 'UNAUTHORIZED_ACCESS', status: 401, requestId: res.headers.get('x-request-id') });
    }
  }

  if (res.status === 429) {
    const body = await res.clone().json().catch(() => null) as any;
    const retryAfterSec = Number(res.headers.get('retry-after')) || undefined;
    // Rate limiters answer { code, error | message }; the app's own limits (AppError) answer { error: { code, message } }.
    const nested = body?.error && typeof body.error === 'object' ? body.error : null;
    const code = typeof body?.code === 'string' ? body.code
      : typeof nested?.code === 'string' ? nested.code
        : typeof body?.error === 'string' && /^[A-Z_]+$/.test(body.error) ? body.error : 'RATE_LIMITED';
    const err = new ApiError('Too many requests right now. Please wait a few seconds and try again.', { code, status: 429, requestId: res.headers.get('x-request-id'), retryAfterSec });
    const text = typeof body?.message === 'string' ? body.message
      : typeof nested?.message === 'string' ? nested.message
        : typeof body?.error === 'string' && !/^[A-Z_]+$/.test(body.error) ? body.error : '';
    if (text) (err as ApiError & { detail?: string }).detail = text;
    throw err;
  }

  // ── Non-JSON fallback shield ──────────────────────────────────────────────
  // If a Vercel/Render routing rule, proxy, or Cloudflare returns HTML (e.g. 404 page or bot challenge),
  // we catch it as text to prevent JSON.parse from throwing opaque syntax errors.
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    const text = await res.text();
    // The raw answer (often an HTML error page from a proxy) is for the console, never the customer.
    console.warn(`[api] non-JSON response ${res.status} from ${path}`, text.slice(0, 200));
    throw new ApiError('The service sent an unexpected answer. Please try again in a moment.', {
      code: res.status === 404 ? 'NOT_FOUND' : 'BAD_RESPONSE', status: res.status, requestId: res.headers.get('x-request-id'),
    });
  }

  const json = (await res.json()) as ApiResponse<T>;

  if (!res.ok || !json.success) {
    let errorMessage = json.error;
    if (errorMessage && typeof errorMessage === 'object') {
      errorMessage = (errorMessage as any).message || JSON.stringify(errorMessage);
    }
    // Keep the server's machine-readable code, the HTTP status and the request id on the error, so a
    // screen (and lib/systemDialog) can react to a specific refusal. Routes answer in three shapes:
    // { error: text, code }, { error: CODE, message: text } and { error: { code, message, requestId } }.
    const raw = json as any;
    const nested = raw.error && typeof raw.error === 'object' ? raw.error : null;
    const bareCode = typeof raw.error === 'string' && /^[A-Z][A-Z0-9_]+$/.test(raw.error) ? raw.error : undefined;
    const code = typeof raw.code === 'string' ? raw.code : typeof nested?.code === 'string' ? nested.code : bareCode;
    const apiErr = new ApiError(errorMessage as string ?? `API error ${res.status}`, {
      code, status: res.status, requestId: nested?.requestId || res.headers.get('x-request-id'),
    }) as ApiError & { detail?: string };
    // The readable sentence that came with a bare code (message stays the code for older checks).
    if (bareCode && typeof raw.message === 'string') apiErr.detail = raw.message;
    // A refused change that needs the customer to act elsewhere (plan, minutes, KYC, limit, account
    // on hold) always gets its dialog and the button to the fix, also on screens that only show a line.
    if (method !== 'GET') raiseIfBlocking(apiErr);
    throw apiErr;
  }

  // Defensive fallback: If backend returned success: true but omitted the "data" wrapper,
  // extract top-level properties so UI callers never receive undefined.
  if (json.data === undefined) {
    const { success, error, message, ...rest } = json as any;
    return { data: (Object.keys(rest).length > 0 ? rest : json) as T, pagination: (json as any).pagination };
  }

  return { data: json.data, pagination: (json as any).pagination, summary: (json as any).summary };
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  return (await apiFetchWithMeta<T>(path, options)).data;
}

// ─── Agents ───────────────────────────────────────────────────────────────────

/** GET /api/v2/agents — List all agents for the authenticated user */
export async function fetchAgents(filters?: {
  status?: string;
  limit?: number;
  offset?: number;
}): Promise<ApiAgent[]> {
  const params = new URLSearchParams();
  if (filters?.status) params.set("status", filters.status);
  if (filters?.limit !== undefined) params.set("limit", String(filters.limit));
  if (filters?.offset !== undefined) params.set("offset", String(filters.offset));
  const qs = params.toString();
  // Parts of the dashboard that ask for the same list at the same moment share one request (the
  // Agents page and the dashboard shell both load it on open). Nothing is kept after it answers.
  const key = `/api/v2/agents${qs ? `?${qs}` : ""}`;
  const pending = agentListsInFlight.get(key);
  if (pending) return pending;
  const request = apiFetch<ApiAgent[]>(key).finally(() => agentListsInFlight.delete(key));
  agentListsInFlight.set(key, request);
  return request;
}
const agentListsInFlight = new Map<string, Promise<ApiAgent[]>>();

/** GET /api/v2/agents/:agentId — Get a single agent */
export async function fetchAgent(agentId: string): Promise<ApiAgent> {
  return apiFetch<ApiAgent>(`/api/v2/agents/${agentId}`);
}

/** POST /api/v2/agents — Create a new agent */
export async function createAgent(payload: CreateAgentPayload): Promise<ApiAgent> {
  return apiFetch<ApiAgent>("/api/v2/agents", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/** DELETE /api/v2/agents/:agentId — Delete an agent */
export async function deleteAgent(agentId: string): Promise<{ message: string }> {
  return apiFetch<{ message: string }>(`/api/v2/agents/${agentId}`, {
    method: "DELETE",
  });
}

export interface AgentExportEnvelope {
  claritiyVoiceAgentExport: string;
  exportedAt: string;
  agent: {
    name: string;
    description?: string | null;
    agentType?: string;
    agentConfig?: any;
    model?: string | null;
    voiceName?: string | null;
    systemVoice?: string | null;
    languageMode?: string | null;
    temperature?: number;
    systemPrompt?: string | null;
    tags?: string[];
    flowGraph?: any;
  };
}

/** Export an agent as a downloadable JSON file */
export async function exportAgentAsJson(agentId: string): Promise<void> {
  const agent = await fetchAgent(agentId);
  const exportData: AgentExportEnvelope = {
    claritiyVoiceAgentExport: "1.0",
    exportedAt: new Date().toISOString(),
    agent: {
      name: agent.name,
      description: agent.description ?? null,
      agentType: agent.agentType || 'conversational',
      agentConfig: agent.agentConfig || {},
      model: agent.model ?? null,
      voiceName: agent.voiceName ?? null,
      systemVoice: agent.systemVoice ?? 'Puck',
      languageMode: agent.languageMode ?? 'auto',
      temperature: agent.temperature !== null && agent.temperature !== undefined ? Number(agent.temperature) : 0.7,
      systemPrompt: agent.systemPrompt ?? null,
      tags: Array.isArray(agent.tags) ? agent.tags : [],
      flowGraph: agent.flowGraph ?? null,
    },
  };

  const jsonStr = JSON.stringify(exportData, null, 2);
  const blob = new Blob([jsonStr], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const sanitizedName = (agent.name || "agent").replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
  a.href = url;
  a.download = `${sanitizedName}-export.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** Import a sanitized agent payload to create a new draft agent */
export async function importAgentFromJson(payload: Record<string, any>): Promise<ApiAgent> {
  return createAgent(payload as any);
}


/** PUT /api/v2/agents/:agentId — Update an existing agent */
export async function updateAgent(
  agentId: string,
  payload: Partial<CreateAgentPayload>
): Promise<ApiAgent> {
  return apiFetch<ApiAgent>(`/api/v2/agents/${agentId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

/** POST /api/v2/agents/conversational-builder — Chat with AI to build agent config */
export async function buildAgentConversation(
  message: string,
  history: Array<{ role: 'user' | 'model'; content: string }>
): Promise<{
  isFinal: boolean;
  response: string | null;
  config: {
    systemPrompt: string;
    systemVoice: string;
    temperature: number;
    languageMode: string;
  } | null;
}> {
  return apiFetch("/api/v2/agents/conversational-builder", {
    method: "POST",
    body: JSON.stringify({ message, history }),
  });
}

/** POST /api/v2/agents/:agentId/chat — Converse with an agent using LLM */
export async function chatWithAgent(
  agentId: string,
  message: string,
  history: Array<{ role: 'user' | 'model'; text: string }> = []
): Promise<{ text: string }> {
  return apiFetch<{ text: string }>(`/api/v2/agents/${agentId}/chat`, {
    method: "POST",
    body: JSON.stringify({ message, history }),
  });
}

/** POST /api/v2/agents/test-prompt — Fast LLM text test for prompt preview */
export async function testAgentPrompt(
  systemPrompt: string,
  userQuery: string,
  history?: Array<{ role: 'user' | 'model'; content: string }>
): Promise<{ reply: string }> {
  return apiFetch<{ reply: string }>("/api/v2/agents/test-prompt", {
    method: "POST",
    body: JSON.stringify({ systemPrompt, userQuery, history }),
  });
}


/** GET /api/v2/agents/me/profile — Fetch current user profile */
export async function fetchProfile(): Promise<ApiProfile> {
  return apiFetch<ApiProfile>("/api/v2/agents/me/profile");
}

// ─── Calls ────────────────────────────────────────────────────────────────────

/** GET /api/v2/calls — List all calls for the authenticated user */
export async function fetchCalls(filters?: {
  status?: string;
  direction?: string;
  search?: string;
  agentId?: string;
  batchId?: string;
  dateRange?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
  offset?: number;
}): Promise<ApiCall[]> {
  const params = new URLSearchParams();
  if (filters?.status && filters.status !== 'all') params.set("status", filters.status);
  if (filters?.direction && filters.direction !== 'all') params.set("direction", filters.direction);
  if (filters?.search && filters.search.trim()) params.set("search", filters.search.trim());
  if (filters?.agentId && filters.agentId !== 'all') params.set("agentId", filters.agentId);
  if (filters?.batchId && filters.batchId !== 'all') params.set("batchId", filters.batchId);
  if (filters?.dateRange && filters.dateRange !== 'all') params.set("dateRange", filters.dateRange);
  if (filters?.startDate) params.set("startDate", filters.startDate);
  if (filters?.endDate) params.set("endDate", filters.endDate);
  if (filters?.limit !== undefined) params.set("limit", String(filters.limit));
  if (filters?.offset !== undefined) params.set("offset", String(filters.offset));
  const qs = params.toString();
  return apiFetch<ApiCall[]>(`/api/v2/calls${qs ? `?${qs}` : ""}`);
}

/** Same as fetchCalls, plus the real total so the page can say how many calls exist (audit #110). */
/** Totals for the whole filtered call list (server-computed; U5 KPI strip). */
export interface CallsSummary {
  calls: number;
  connected: number;
  connectRatePct: number;
  billedMinutes: number;
  talkSeconds: number;
  averageSeconds: number;
}

export async function fetchCallsPage(filters: Parameters<typeof fetchCalls>[0] & { summary?: boolean } = {}): Promise<{ items: ApiCall[]; total: number; hasMore: boolean; summary: CallsSummary | null }> {
  const params = new URLSearchParams();
  if (filters?.status && filters.status !== 'all') params.set("status", filters.status);
  if (filters?.direction && filters.direction !== 'all') params.set("direction", filters.direction);
  if (filters?.search && filters.search.trim()) params.set("search", filters.search.trim());
  if (filters?.agentId && filters.agentId !== 'all') params.set("agentId", filters.agentId);
  if (filters?.batchId && filters.batchId !== 'all') params.set("batchId", filters.batchId);
  if (filters?.dateRange && filters.dateRange !== 'all') params.set("dateRange", filters.dateRange);
  if (filters?.startDate) params.set("startDate", filters.startDate);
  if (filters?.endDate) params.set("endDate", filters.endDate);
  if (filters?.limit !== undefined) params.set("limit", String(filters.limit));
  if (filters?.offset !== undefined) params.set("offset", String(filters.offset));
  if (filters?.summary) params.set("summary", "1");
  const qs = params.toString();
  const { data, pagination, summary } = await apiFetchWithMeta<ApiCall[]>(`/api/v2/calls${qs ? `?${qs}` : ""}`);
  const items = Array.isArray(data) ? data : [];
  const total = pagination?.total ?? items.length;
  return { items, total, hasMore: pagination?.hasMore ?? false, summary: summary && typeof summary === 'object' ? summary as CallsSummary : null };
}

/** Contacts, one page at a time with server-side search (audit #75, #103: only the first 50 were
 *  ever shown, and search ran on those 50 only). */
export async function fetchContactsPage(opts: { page?: number; limit?: number; search?: string } = {}): Promise<{ items: any[]; total: number; hasMore: boolean }> {
  const params = new URLSearchParams();
  params.set("page", String(opts.page ?? 1));
  params.set("limit", String(opts.limit ?? 100));
  if (opts.search && opts.search.trim()) params.set("search", opts.search.trim());
  const { data, pagination } = await apiFetchWithMeta<any[]>(`/api/v2/contacts?${params.toString()}`);
  const items = Array.isArray(data) ? data : [];
  const total = pagination?.total ?? items.length;
  const page = opts.page ?? 1;
  const limit = opts.limit ?? 100;
  return { items, total, hasMore: pagination?.hasMore ?? page * limit < total };
}

/**
 * POST /api/v2/calls — Initiate an outbound call
 *
 * ABSOLUTE SIGNALING DESTINATION:
 *   POST https://ai-voice-agent-backend-mv32.onrender.com/api/v2/calls
 *
 * Schema:
 *   { phoneNumber, agentId, userId }
 */
export async function initiateCall(payload: InitiateCallPayload): Promise<ApiCall> {
  return apiFetch<ApiCall>("/api/v2/calls", {
    method: "POST",
    body: JSON.stringify({
      phoneNumber: payload.phoneNumber,
      agentId: payload.agentId,
      userId: payload.userId ?? DEV_USER_ID,
      ...(payload.fromPhoneNumber ? { fromPhoneNumber: payload.fromPhoneNumber } : {}),
      ...(payload.record !== undefined ? { record: payload.record } : {}),
      ...(payload.userData ? { userData: payload.userData } : {}),
      ...(payload.maxDuration ? { maxDuration: payload.maxDuration } : {}),
    }),
  });
}

/** GET /api/v2/calls/:callId — Get call status and details */
export async function getCallStatus(callId: string): Promise<ApiCall> {
  return apiFetch<ApiCall>(`/api/v2/calls/${callId}`);
}

/** POST /api/v2/calls/:callId/terminate — End an active call */
export async function terminateCall(callId: string): Promise<void> {
  await apiFetch<void>(`/api/v2/calls/${callId}/terminate`, {
    method: "POST",
  });
}

export interface CallTranscriptTurn {
  id: string;
  speaker: 'agent' | 'caller';
  role: 'agent' | 'caller';
  text: string;
  startTime?: number;
  endTime?: number;
  sequenceNumber?: number;
}

export interface CallTranscriptResponse {
  callId: string;
  transcript: string | null;
  turns?: CallTranscriptTurn[];
  totalTurns?: number;
}

/**
 * GET /api/v2/calls/live — calls that are really live right now (Live Monitoring source of truth).
 * The server drops leftover rows from restarts/missed webhooks, so the count here is the real count.
 */
export async function fetchLiveCalls(batchId?: string | null): Promise<ApiCall[]> {
  const qs = batchId && batchId !== 'all' ? `?batchId=${encodeURIComponent(batchId)}` : '';
  return apiFetch<ApiCall[]>(`/api/v2/calls/live${qs}`);
}

/** GET /api/v2/calls/:callId/transcript — Fetch call transcript */
export async function getCallTranscript(callId: string): Promise<CallTranscriptResponse> {
  return apiFetch<CallTranscriptResponse>(`/api/v2/calls/${callId}/transcript`);
}

// ─── WebSocket Helper ─────────────────────────────────────────────────────────

/**
 * Requests a short-lived single-use ticket to authenticate the live transcript WebSocket stream.
 */
export async function requestTranscriptTicket(callId: string): Promise<string> {
  const res = await apiClient.post(`/api/v2/calls/${callId}/transcript-ticket`);
  return res.data?.data?.ticket || '';
}

/**
 * Builds the WebSocket URL for the live transcript stream with signed ticket authentication.
 */
export function getLiveTranscriptWsUrl(callId: string, ticket?: string): string {
  const wsBase = API_BASE.replace(/^http/, "ws");
  const ticketParam = ticket ? `&ticket=${encodeURIComponent(ticket)}` : '';
  return `${wsBase}/live-transcript?callId=${callId}${ticketParam}`;
}

export function getSandboxTestWsUrl(agentId: string, token: string): string {
  const wsBase = API_BASE.replace(/^http/, "ws");
  return `${wsBase}/api/v2/sandbox/test-stream?agentId=${agentId}&token=${encodeURIComponent(token)}`;
}


export interface ApiKnowledgeBase {
  id: string;
  name: string;
  agentId?: string;
  agentIds?: string[];
  createdAt: string;
  sizeChars: number;
  status?: 'queued' | 'processing' | 'ready' | 'failed';
  progress?: number;
  errorMessage?: string;
}

export interface KBTestQueryChunk {
  id: string;
  source: string;
  section: string;
  page?: number;
  score: number;
  /** 0..1 meaning-match strength (only for chunks found by meaning). */
  similarity?: number;
  matchType: string;
  /** False for near-misses that live calls do not use. */
  usedOnCalls?: boolean;
  content: string;
}

export interface KBLimitsInfo {
  limits: { maxDocuments: number; maxStorageMb: number; maxFileSizeMb: number; maxChunksPerWorkspace: number; maxKbAttachedPerAgent: number };
  usage: { documents: number; storageMb: number; chunks: number };
  supportedFileTypes: string[];
}

/** GET /api/v2/knowledge-base/limits — plan limits (effective) and usage. */
export async function fetchKBLimits(): Promise<KBLimitsInfo> {
  const info = await apiFetch<KBLimitsInfo>('/api/v2/knowledge-base/limits');
  // A partial answer (e.g. mid-deploy) must not crash the Knowledge Base page: callers fall back.
  if (!info || typeof info !== 'object' || !info.usage || !info.limits) throw new Error('Knowledge base limits are not available right now.');
  return info;
}

export interface KBTestQueryResult {
  query: string;
  queryRewritten: string;
  chunksCount: number;
  latencyMs: number;
  embeddingMs: number;
  dbQueryMs: number;
  chunks: KBTestQueryChunk[];
  /** Best chunks the relevance gate keeps away from calls (too weak a match). */
  nearMisses?: KBTestQueryChunk[];
  message?: string;
}

export async function fetchKBList(): Promise<ApiKnowledgeBase[]> {
  return apiFetch<ApiKnowledgeBase[]>('/api/v2/knowledge-base');
}

export async function uploadKBDocument(name: string, agentId: string, fileBase64: string): Promise<ApiKnowledgeBase> {
  return apiFetch<ApiKnowledgeBase>('/api/v2/knowledge-base/upload', {
    method: 'POST',
    body: JSON.stringify({ name, agentId: agentId || undefined, fileBase64 }),
  });
}

export async function scrapeKBUrl(url: string, agentId: string): Promise<ApiKnowledgeBase> {
  return apiFetch<ApiKnowledgeBase>('/api/v2/knowledge-base/scrape', {
    method: 'POST',
    body: JSON.stringify({ url, agentId: agentId || undefined }),
  });
}

export async function updateKBAgents(id: string, agentIds: string[]): Promise<void> {
  return apiFetch<void>(`/api/v2/knowledge-base/${id}/update-agents`, {
    method: 'POST',
    body: JSON.stringify({ agentIds }),
  });
}

export async function assignKBAgent(kbId: string, agentId: string): Promise<void> {
  return apiFetch<void>(`/api/v2/knowledge-base/${kbId}/assign`, {
    method: 'POST',
    body: JSON.stringify({ agentId }),
  });
}

export async function unassignKBAgent(kbId: string, agentId: string): Promise<void> {
  return apiFetch<void>(`/api/v2/knowledge-base/${kbId}/unassign`, {
    method: 'POST',
    body: JSON.stringify({ agentId }),
  });
}

export async function reindexKBDocument(id: string): Promise<{ success: boolean; message: string }> {
  return apiFetch<{ success: boolean; message: string }>(`/api/v2/knowledge-base/${id}/reindex`, {
    method: 'POST',
  });
}

export async function testKBQuery(params: { agentId?: string; kbId?: string; query: string }): Promise<KBTestQueryResult> {
  const res = await apiFetch<{ success: boolean; data: KBTestQueryResult }>('/api/v2/knowledge-base/test-query', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  return (res as any)?.data || res;
}

export async function deleteKBDocument(id: string): Promise<void> {
  return apiFetch<void>(`/api/v2/knowledge-base/${id}`, {
    method: 'DELETE',
  });
}

// ── Agent Intelligence Playbooks & Test Lab ──
export interface PlaybookRequiredField {
  key: string;
  label: string;
  placeholder: string;
  example: string;
  required: boolean;
  maxLength?: number;
}

export interface PlaybookObjection {
  objection: string;
  response: string;
}

export interface PlaybookTemplate {
  id: string;
  title: string;
  category: string;
  description: string;
  targetRole: string;
  recommendedResponseStyle: 'concise' | 'balanced' | 'consultative';
  goal: string;
  opening: string;
  discoveryQuestions: string[];
  qualificationCriteria: string[];
  objectionHandlingLibrary: PlaybookObjection[];
  closingNextStep: string;
  complianceRules: string[];
  requiredFields: PlaybookRequiredField[];
}

export interface PromptCoachReviewData {
  score: number;
  letterGrade: 'A+' | 'A' | 'B' | 'C' | 'D' | 'F' | string;
  missingSections: string[];
  contradictions: string[];
  warnings: string[];
  strengths: string[];
  characterCount: number;
  passed?: boolean;
  issues?: string[];
  recommendations?: string[];
}

export async function fetchPlaybooks(): Promise<PlaybookTemplate[]> {
  const res = await apiFetch<{ success: boolean; data: PlaybookTemplate[] }>('/api/v2/agents/playbooks');
  const rawList = (res as any)?.data || (Array.isArray(res) ? res : []);
  if (!Array.isArray(rawList)) return [];
  return rawList.map((p: any) => ({
    id: p.id || '',
    title: p.title || p.name || 'Untitled Playbook',
    category: p.category || 'General',
    description: p.description || '',
    targetRole: p.targetRole || 'AI Voice Specialist',
    recommendedResponseStyle: p.recommendedResponseStyle || p.defaultResponseStyle || 'balanced',
    goal: p.goal || '',
    opening: p.opening || '',
    discoveryQuestions: p.discoveryQuestions || [],
    qualificationCriteria: p.qualificationCriteria || [],
    objectionHandlingLibrary: p.objectionHandlingLibrary || (p.objectionHandling ? Object.entries(p.objectionHandling).map(([objection, response]) => ({ objection, response: response as string })) : []),
    closingNextStep: p.closingNextStep || p.closingAsk || '',
    complianceRules: p.complianceRules || [],
    requiredFields: Array.isArray(p.requiredFields) ? p.requiredFields : [],
  }));
}

export interface PromptCoachEnhanceResult {
  improvedPrompt: string;
  summary: string;
  changes: Array<{ area: string; change: string; reason: string }>;
  placeholders: string[];
  diff: Array<{ type: 'same' | 'added' | 'removed'; text: string }>;
  scoreBefore: number;
  scoreAfter: number;
  model: string;
}

/** Rewrites the agent's own prompt with the AI model (server-side; keys never reach the browser). */
export async function enhancePromptWithCoach(input: {
  prompt: string;
  goal?: string;
  agentName?: string;
  direction?: 'inbound' | 'outbound' | 'both';
  language?: string;
  industry?: string;
}): Promise<PromptCoachEnhanceResult> {
  return apiFetch<PromptCoachEnhanceResult>('/api/v2/agents/prompt-coach/enhance', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function generatePromptFromCoach(playbookId: string, businessFacts: Record<string, string>): Promise<{
  playbookId: string;
  title: string;
  generatedPrompt: string;
  recommendedStyle: 'concise' | 'balanced' | 'consultative';
  review?: PromptCoachReviewData;
}> {
  const res = await apiFetch<{ success: boolean; data: any }>('/api/v2/agents/prompt-coach/generate', {
    method: 'POST',
    body: JSON.stringify({ playbookId, businessFacts }),
  });
  const data = (res as any)?.data || res;
  return {
    playbookId: data.playbookId || playbookId,
    title: data.title || '',
    generatedPrompt: data.generatedPrompt || data.prompt || '',
    recommendedStyle: data.recommendedStyle || 'balanced',
    review: data.review,
  };
}

export type TestLabPersona = 'hesitant' | 'price_sensitive' | 'angry' | 'rushed' | 'hinglish_speaker';

export interface TestLabPersonaResult {
  persona: TestLabPersona;
  name: string;
  status: 'completed' | 'error';
  passed: boolean;
  score: number;
  dimensionScores: { objectionHandling: number; accuracy: number; compliance: number; nextStep: number; tone: number } | null;
  issues: string[];
  transcript: Array<{ speaker: 'customer' | 'agent'; text: string }>;
  error?: string;
}

export interface TestLabRun {
  runId: string;
  agentId: string;
  agentName: string;
  passed: boolean;
  averageScore: number;
  model: string;
  createdAt: string;
  results: TestLabPersonaResult[];
}

export interface TestLabRunSummary {
  runId: string;
  passed: boolean;
  averageScore: number;
  personaCount: number;
  createdAt: string;
}

/** Tests the agent's SAVED prompt against simulated callers with the AI model (no call minutes used). */
export async function runTestLabSimulation(agentId: string, personas?: TestLabPersona[]): Promise<TestLabRun> {
  return apiFetch<TestLabRun>(`/api/v2/agents/${encodeURIComponent(agentId)}/test-lab`, {
    method: 'POST',
    body: JSON.stringify(personas ? { personas } : {}),
  });
}

export async function listTestLabRuns(agentId: string): Promise<TestLabRunSummary[]> {
  const data = await apiFetch<TestLabRunSummary[]>(`/api/v2/agents/${encodeURIComponent(agentId)}/test-lab/runs`);
  return Array.isArray(data) ? data : [];
}

export async function getTestLabRun(agentId: string, runId: string): Promise<TestLabRun> {
  return apiFetch<TestLabRun>(`/api/v2/agents/${encodeURIComponent(agentId)}/test-lab/runs/${encodeURIComponent(runId)}`);
}

export async function fetchCalendarBookings(): Promise<any> {
  return apiFetch<any>('/api/v2/calendar/bookings');
}

export async function fetchCalendarBatches(): Promise<any> {
  const res = await apiFetch<any>('/api/v2/calendar/batches');
  return res?.success && Array.isArray(res.data) ? res.data : (Array.isArray(res) ? res : []);
}

export async function createBatchCampaign(data: {
  name: string;
  agentId: string;
  numberId?: string;
  scheduleNow?: boolean;
  scheduledAt?: string;
  recipients: any[];
  idempotencyKey?: string;
  consentConfirmed?: boolean;
  consentConfirmedBy?: string;
  estimatedMinutes?: number;
  dialMode?: 'sequential' | 'concurrent';
  interCallDelaySeconds?: number;
}): Promise<any> {
  return apiFetch<any>('/api/v2/calendar/batches', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function pauseBatchCampaign(id: string): Promise<any> {
  return apiFetch<any>(`/api/v2/calendar/batches/${id}/pause`, { method: 'POST' });
}

export async function resumeBatchCampaign(id: string): Promise<any> {
  return apiFetch<any>(`/api/v2/calendar/batches/${id}/resume`, { method: 'POST' });
}

export async function cancelBatchCampaign(id: string, options?: { endCurrentCall?: boolean }): Promise<any> {
  return apiFetch<any>(`/api/v2/calendar/batches/${id}/cancel`, {
    method: 'POST',
    body: JSON.stringify(options || {}),
  });
}

export async function getCalendarStatus(): Promise<{ connected?: boolean; email?: string }> {
  return apiFetch<{ connected?: boolean; email?: string }>('/api/v2/calendar/status');
}


export async function updateBillingConfig(geminiApiKey: string | null): Promise<any> {
  return apiFetch<any>('/api/v2/user/billing-config', {
    method: 'POST',
    body: JSON.stringify({ geminiApiKey }),
  });
}

export async function verifyGeminiKey(geminiApiKey?: string | null): Promise<{ valid: boolean; message?: string; error?: string; availableModelsCount?: number }> {
  return apiFetch<any>('/api/v2/user/verify-gemini-key', {
    method: 'POST',
    body: JSON.stringify({ geminiApiKey: geminiApiKey || undefined }),
  });
}

// ─── Shared KYC API Response Contract ──────────────────────────────────────
export interface KycSuccessResponse<T = Record<string, unknown>> {
  success: true;
  data: T;
  message?: string;
}

export interface KycErrorResponse {
  success: false;
  error: string;
  code?: string;
  outcome?: string;
}

export type KycApiResponse<T = Record<string, unknown>> = KycSuccessResponse<T> | KycErrorResponse;

export interface KycDigiLockerInitiateData {
  auth_url: string;
  link: string;
  access_request_id: string;
}

// Harmonized Axios-like apiClient contract for cross-platform compliance
export const apiClient = {
  get: async <T = any>(path: string, options?: RequestInit) => {
    const result = await apiFetch<T>(path, { ...options, method: 'GET' });
    return { data: { success: true, data: result } };
  },
  post: async <T = any>(path: string, data?: any, options?: RequestInit) => {
    const result = await apiFetch<T>(path, { ...options, method: 'POST', body: JSON.stringify(data) });
    return { data: { success: true, data: result } };
  },
  put: async <T = any>(path: string, data?: any, options?: RequestInit) => {
    const result = await apiFetch<T>(path, { ...options, method: 'PUT', body: JSON.stringify(data) });
    return { data: { success: true, data: result } };
  },
  delete: async <T = any>(path: string, options?: RequestInit) => {
    const result = await apiFetch<T>(path, { ...options, method: 'DELETE' });
    return { data: { success: true, data: result } };
  }
};

export interface ApiTeamMember { id: string; ownerId: string; memberId: string; role: string; createdAt: string; member: { id: string; email: string; fullName: string; createdAt: string; }; }
export async function fetchTeamMembers(): Promise<ApiTeamMember[]> { return await apiFetch('/api/v2/team'); }
export async function inviteTeamMember(email: string, role: string = 'viewer'): Promise<ApiTeamMember> { return await apiFetch('/api/v2/team/invite', { method: 'POST', body: JSON.stringify({ email, role }) }); }
export async function updateTeamMemberRole(memberId: string, role: string): Promise<ApiTeamMember> { return await apiFetch('/api/v2/team/' + memberId + '/role', { method: 'PUT', body: JSON.stringify({ role }) }); }
export async function removeTeamMember(memberId: string): Promise<void> { await apiFetch('/api/v2/team/' + memberId, { method: 'DELETE' }); }

export async function fetchDataRetention(): Promise<{ dataRetentionDays: number | null }> {
  return await apiFetch('/api/v2/user/retention');
}

export async function updateDataRetention(dataRetentionDays: number | null): Promise<{ dataRetentionDays: number | null; message: string }> {
  return await apiFetch('/api/v2/user/retention', {
    method: 'POST',
    body: JSON.stringify({ dataRetentionDays }),
  });
}

export async function fetchIpAllowlist(): Promise<{ allowedIpRanges: string[] }> {
  return await apiFetch('/api/v2/user/ip-allowlist');
}

export async function updateIpAllowlist(allowedIpRanges: string[]): Promise<{ allowedIpRanges: string[]; message: string }> {
  return await apiFetch('/api/v2/user/ip-allowlist', {
    method: 'POST',
    body: JSON.stringify({ allowedIpRanges }),
  });
}

export async function fetchConcurrencyTelemetry(): Promise<{ activeCallCount: number; softLimit: number }> {
  return await apiFetch('/api/v2/user/concurrency');
}

export async function updateConcurrencyLimit(maxConcurrentCalls: number): Promise<{ softLimit: number; message: string }> {
  return await apiFetch('/api/v2/user/concurrency', {
    method: 'POST',
    body: JSON.stringify({ maxConcurrentCalls }),
  });
}

// ─── Call Results & Reports API (M4) ─────────────────────────────────────────

export interface ReportListItem {
  id: string;
  callId: string;
  /** True for a call still waiting for (or in) analysis: no result to open yet. */
  queued?: boolean;
  blueprintId: string;
  blueprintName?: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  label: string;
  score: number | null;
  confidence: number | null;
  reviewNeeded: boolean;
  reviewReason?: string | null;
  summary?: string | null;
  fields?: Record<string, any>;
  evidenceQuotes?: Record<string, any>;
  hasHumanCorrection: boolean;
  createdAt: string;
  updatedAt: string;
  call?: {
    id: string;
    recipientPhoneNumber: string;
    fromPhoneNumber?: string;
    direction?: string;
    contactNumber?: string;
    businessNumber?: string;
    status: string;
    durationSeconds?: number;
    recordingUrl?: string | null;
    startedAt?: string;
    endedAt?: string;
    transcript?: string | null;
    agent?: { id: string; name: string } | null;
  };
}

export interface DetailedReport extends Omit<ReportListItem, 'call'> {
  call: ApiCall & {
    agent?: { id: string; name: string } | null;
  };
  job?: {
    id: string;
    status: string;
    attempts: number;
    maxAttempts: number;
    lastError?: string | null;
    createdAt: string;
    updatedAt: string;
  };
  auditLogs?: Array<{
    id: string;
    action: string;
    actorUserId: string;
    createdAt: string;
    metadata: any;
  }>;
}

/** "Re-analyse the last 30 days": decided by the server (Enterprise only, 6 runs per month). */
export interface BulkReanalysisStatus {
  allowed: boolean;
  refusal: 'PLAN_NOT_INCLUDED' | 'MONTHLY_LIMIT_REACHED' | 'RUN_IN_PROGRESS' | 'CONCURRENT_RUN' | null;
  message: string | null;
  unlimited: boolean;
  limit: number;
  used: number;
  remaining: number | null;
  resetsAt: string;
  days: number;
  maxCalls: number;
}

export interface ReportsSummary {
  totalCalls: number;
  analyzedCalls: number;
  pendingAnalysis: number;
  failedAnalysis: number;
  needsReviewCount: number;
  /** null when no report in the range has a score. */
  avgScore: number | null;
  humanCorrectionRate: number;
  labelDistribution: Record<string, number>;
  /** null when no report in the range was analysed. */
  avgConfidence: number | null;
}

export interface BlueprintSummary {
  id: string;
  name: string;
  industry: string;
  description: string;
  labels: string[];
  fieldCount: number;
}

export const reportsApi = {
  listReports: async (params?: {
    status?: string;
    label?: string;
    reviewNeeded?: boolean;
    agentId?: string;
    batchId?: string;
    direction?: string;
    dateFrom?: string;
    dateTo?: string;
    cursor?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.append('status', params.status);
    if (params?.label) qs.append('label', params.label);
    if (params?.reviewNeeded !== undefined) qs.append('reviewNeeded', String(params.reviewNeeded));
    if (params?.agentId) qs.append('agentId', params.agentId);
    if (params?.batchId) qs.append('batchId', params.batchId);
    if (params?.direction && params.direction !== 'all') qs.append('direction', params.direction);
    if (params?.dateFrom) qs.append('dateFrom', params.dateFrom);
    if (params?.dateTo) qs.append('dateTo', params.dateTo);
    if (params?.cursor) qs.append('cursor', params.cursor);
    if (params?.limit) qs.append('limit', String(params.limit));
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return await apiFetch<{ items: ReportListItem[]; nextCursor: string | null; hasMore: boolean; totalCount: number }>(`/api/v2/reports${query}`);
  },
  getSummary: async (params?: { dateFrom?: string; dateTo?: string; agentId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.dateFrom) qs.append('dateFrom', params.dateFrom);
    if (params?.dateTo) qs.append('dateTo', params.dateTo);
    if (params?.agentId) qs.append('agentId', params.agentId);
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return await apiFetch<ReportsSummary>(`/api/v2/reports/summary${query}`);
  },
  getBlueprints: async () => {
    return await apiFetch<BlueprintSummary[]>('/api/v2/reports/blueprints');
  },
  getReport: async (callId: string) => {
    return await apiFetch<DetailedReport>(`/api/v2/reports/${callId}`);
  },
  submitCorrection: async (callId: string, payload: { label?: string; fields?: Record<string, any>; score?: number; notes?: string }) => {
    return await apiFetch<{ report: ReportListItem; message: string }>(`/api/v2/reports/${callId}/correct`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  },
  getBulkReanalysisStatus: async () => {
    return await apiFetch<BulkReanalysisStatus>('/api/v2/reports/reanalyze-recent');
  },
  startBulkReanalysis: async () => {
    return await apiFetch<{ queued: number; counted: boolean; status: BulkReanalysisStatus }>('/api/v2/reports/reanalyze-recent', { method: 'POST', body: '{}' });
  },
  reanalyze: async (callId: string, payload?: { blueprintId?: string; priority?: number }) => {
    return await apiFetch<{ message: string; jobId: string }>(`/api/v2/reports/${callId}/reanalyze`, {
      method: 'POST',
      body: JSON.stringify(payload || {})
    });
  },
  downloadCsv: async (params?: {
    dateFrom?: string;
    dateTo?: string;
    label?: string;
    status?: string;
    direction?: string;
    batchId?: string;
    agentId?: string;
    reviewNeeded?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.dateFrom) qs.append('dateFrom', params.dateFrom);
    if (params?.dateTo) qs.append('dateTo', params.dateTo);
    if (params?.label && params.label !== 'all') qs.append('label', params.label);
    if (params?.status && params.status !== 'all') qs.append('status', params.status);
    if (params?.direction && params.direction !== 'all') qs.append('direction', params.direction);
    if (params?.batchId && params.batchId !== 'all') qs.append('batchId', params.batchId);
    if (params?.agentId && params.agentId !== 'all') qs.append('agentId', params.agentId);
    if (params?.reviewNeeded !== undefined) qs.append('reviewNeeded', String(params.reviewNeeded));
    const query = qs.toString() ? `?${qs.toString()}` : '';

    const token = await getValidAuthToken();
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE}/api/v2/reports/export/csv${query}`, {
      method: 'GET',
      headers,
    });
    if (!res.ok) throw new Error(`Export CSV failed with HTTP ${res.status}`);
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `claritiy_call_reports_${Date.now()}.csv`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
  },
};

// ── WhatsApp (customer's own WhatsApp Business account) and live transfers ──────────────────────

export interface WhatsAppTemplateInfo {
  name: string;
  language: string;
  category: string;
  status: string;
  bodyText: string;
  variables: Array<{ key: string; named: boolean }>;
  usable: boolean;
  unusableReason?: string;
}

export interface WhatsAppAccountInfo {
  id: string;
  phoneNumberId: string;
  wabaId: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  status: 'connected' | 'error' | string;
  lastError: string | null;
  webhookUrl: string;
  verifyToken?: string;
  webhookVerifiedAt: string | null;
  templatesSyncedAt: string | null;
  templates: WhatsAppTemplateInfo[];
}

export async function fetchWhatsAppAccount(): Promise<{ connected: boolean; account: WhatsAppAccountInfo | null }> {
  return apiFetch('/api/v2/whatsapp/account');
}

/** Checked with Meta on the server; tokens are stored encrypted and never sent back. */
export async function connectWhatsAppAccount(input: { phoneNumberId: string; wabaId: string; accessToken: string; appSecret: string }): Promise<{ connected: boolean; account: WhatsAppAccountInfo }> {
  return apiFetch('/api/v2/whatsapp/account', { method: 'POST', body: JSON.stringify(input) });
}

export async function syncWhatsAppTemplates(): Promise<{ connected: boolean; account: WhatsAppAccountInfo }> {
  return apiFetch('/api/v2/whatsapp/account/sync-templates', { method: 'POST', body: JSON.stringify({}) });
}

export async function disconnectWhatsAppAccount(): Promise<void> {
  await apiFetch('/api/v2/whatsapp/account', { method: 'DELETE' });
}

/** Approved templates an agent can send (only ones Claritiy can actually send). */
export async function fetchWhatsAppTemplates(): Promise<{ connected: boolean; businessName: string | null; templates: WhatsAppTemplateInfo[] }> {
  return apiFetch('/api/v2/whatsapp/templates');
}

export interface CallTransferInfo {
  id: string;
  kind: 'human' | 'agent';
  destinationLabel: string | null;
  destinationNumber: string | null;
  toAgentId: string | null;
  toAgentName: string | null;
  reason: string | null;
  summary: string | null;
  status: string;
  dialStatus: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface WhatsAppMessageInfo {
  id: string;
  callId: string | null;
  direction: 'outbound' | 'inbound';
  phoneNumber: string;
  templateName: string | null;
  body: string;
  status: string;
  errorMessage: string | null;
  createdAt: string;
}

/** Transfers and WhatsApp messages of one call (Call History). */
export async function fetchCallHandoffs(callId: string): Promise<{ transfers: CallTransferInfo[]; whatsapp: WhatsAppMessageInfo[] }> {
  return apiFetch(`/api/v2/calls/${encodeURIComponent(callId)}/handoffs`);
}

export interface CallWebhookDelivery {
  at: string;
  event: string;
  target: 'agent' | 'account';
  host: string;
  ok: boolean;
  httpStatus: number | null;
  attempts: number;
  durationMs: number | null;
  error: string | null;
}
export interface CallAgentSnapshot {
  at: string;
  handoff: boolean;
  agentId: string;
  agentName: string;
  version: number;
  savedAt: string;
  editedSince: boolean;
  settings: {
    name?: string; agentType?: string; systemPrompt?: string; firstMessage?: string | null; voice?: string | null;
    model?: string | null; temperature?: number | null; languageMode?: string | null; functions?: string[];
    knowledgeBaseDocs?: number; flowSteps?: number | null;
  };
}
export interface CallDetails {
  status: string;
  endReason: string | null;
  endedBy: string | null;
  endDetail: string | null;
  webhookDeliveries: CallWebhookDelivery[];
  agentSnapshots: CallAgentSnapshot[];
}

/** Who ended the call and why, webhook sends and the agent settings the call ran with (U6). */
export async function fetchCallDetails(callId: string): Promise<CallDetails> {
  return apiFetch(`/api/v2/calls/${encodeURIComponent(callId)}/details`);
}

/** Supervisor: hand a live call to a person (Live Monitoring). */
export async function transferLiveCall(callId: string, targetNumber: string): Promise<{ transferId: string; status: string }> {
  return apiFetch(`/api/v2/calls/${encodeURIComponent(callId)}/transfer`, { method: 'POST', body: JSON.stringify({ targetNumber }) });
}

// ─── Follow-ups after the call (Growth and above) and the flow builder's AI assistant (Enterprise) ──

export type WorkflowStepType = 'start' | 'call' | 'whatsapp' | 'email' | 'payment_link' | 'sheets' | 'http' | 'wait' | 'decide' | 'notify' | 'end';
export interface WorkflowNode { id: string; type: WorkflowStepType; label: string; config: Record<string, any>; position?: { x: number; y: number } }
export interface WorkflowEdge { id: string; from: string; to: string; branch: string }
export interface WorkflowGraph { nodes: WorkflowNode[]; edges: WorkflowEdge[] }
export interface WorkflowRules {
  timezone: string;
  callWindow: { start: string; end: string; days: number[] };
  messageWindow: { start: string; end: string };
  maxCallsPerPersonPerDay: number;
  maxActionsPerPersonPerDay: number;
  stopWords: string[];
  instructions: string[];
}
/** One agent's follow-ups (the steps that run after its calls). */
export interface WorkflowView {
  id: string | null; agentId: string; name: string; description: string; status: 'draft' | 'active' | 'paused'; graph: WorkflowGraph; rules: WorkflowRules;
  version: number; hookTokenLast4: string | null; activatedAt: string | null; updatedAt: string | null;
  counts: { active: number; done: number; stopped: number; failed: number };
}
export interface WorkflowDraft { name: string; description: string; graph: WorkflowGraph; rules: WorkflowRules; issues: string[]; notes: string[] }
export type WorkflowConnectionKind = 'email_smtp' | 'razorpay' | 'google_sheets' | 'http';
export interface WorkflowConnection {
  id: string; kind: WorkflowConnectionKind; label: string; config: Record<string, any>; secretLast4: string;
  status: 'untested' | 'ok' | 'failed'; lastError: string | null; lastTestedAt: string | null; createdAt: string;
}
export interface WorkflowRun {
  id: string; contactKey: string; name: string | null; phone: string | null; email: string | null; status: string; nodeId: string | null;
  nextRunAt: string | null; triggerType: string; outcome: string | null; lastError: string | null; createdAt: string; updatedAt: string; parentRunId: string | null;
}
export interface WorkflowEvent { id: string; runId: string | null; nodeId: string | null; kind: string; status: string; channel: string | null; message: string; createdAt: string }
/** Today's assistant messages (limit null = not limited) and the time estimate (ms = base + per step × steps). */
export interface AssistantUsage { used: number; limit: number | null }
export interface AssistantEstimate { baseMs: number; perStepMs: number; measured: boolean }
export interface BuilderAccess {
  followUps: boolean; assistant: boolean; maxActiveFollowUps: number;
  assistantUsage?: AssistantUsage | null; assistantEstimate?: AssistantEstimate | null;
}
export interface FollowUpsState { allowed: boolean; activeElsewhere: number; maxActive: number; followUps: WorkflowView }

const agentPath = (agentId: string) => `/api/v2/workflows/agents/${encodeURIComponent(agentId)}`;

export const getBuilderAccess = () => apiFetch<BuilderAccess>('/api/v2/workflows/access');
export const getFollowUps = (agentId: string) => apiFetch<FollowUpsState>(agentPath(agentId));
export const saveFollowUps = (agentId: string, body: { name?: string; description?: string; graph: WorkflowGraph; rules: WorkflowRules }) =>
  apiFetch<WorkflowView>(agentPath(agentId), { method: 'PUT', body: JSON.stringify(body) });
export const setFollowUpsStatus = (agentId: string, status: 'active' | 'paused') =>
  apiFetch<WorkflowView>(`${agentPath(agentId)}/status`, { method: 'POST', body: JSON.stringify({ status }) });
export const deleteFollowUps = (agentId: string) => apiFetch<{ deleted: boolean }>(agentPath(agentId), { method: 'DELETE' });
export const rotateFollowUpsHookToken = (agentId: string) => apiFetch<{ token: string }>(`${agentPath(agentId)}/hook-token`, { method: 'POST' });
export const getFollowUpsTemplate = (agentId: string, id: 'real_estate' | 'collections' | 'hr') =>
  apiFetch<WorkflowDraft>(`${agentPath(agentId)}/templates/${id}`);
/** A test run: no first call is made; the business picks whether it was answered. */
export const startFollowUpsTestRun = (agentId: string, body: { phone?: string; email?: string; name?: string; outcome: 'answered' | 'not_answered'; whatsappOptIn?: boolean; optInSource?: string }) =>
  apiFetch<{ ok: true; runId: string }>(`${agentPath(agentId)}/test`, { method: 'POST', body: JSON.stringify(body) });
export const listWorkflowConnections = () => apiFetch<WorkflowConnection[]>('/api/v2/workflows/connections');
export const saveWorkflowConnection = (body: { id?: string; kind: WorkflowConnectionKind; label: string; config: Record<string, unknown>; secret?: string }) =>
  apiFetch<WorkflowConnection>('/api/v2/workflows/connections', { method: 'POST', body: JSON.stringify(body) });
export const testWorkflowConnection = (id: string) =>
  apiFetch<WorkflowConnection>(`/api/v2/workflows/connections/${encodeURIComponent(id)}/test`, { method: 'POST' });
export const deleteWorkflowConnection = (id: string) =>
  apiFetch<{ deleted: boolean }>(`/api/v2/workflows/connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const listWorkflowRuns = (q: { agentId: string; status?: string; before?: string }) => {
  const p = new URLSearchParams();
  p.set('agentId', q.agentId);
  if (q.status) p.set('status', q.status);
  if (q.before) p.set('before', q.before);
  return apiFetch<WorkflowRun[]>(`/api/v2/workflows/runs?${p.toString()}`);
};
export const stopWorkflowRun = (id: string) => apiFetch<{ stopped: boolean }>(`/api/v2/workflows/runs/${encodeURIComponent(id)}/stop`, { method: 'POST' });
export const listWorkflowEvents = (q: { agentId: string; runId?: string; before?: string }) => {
  const p = new URLSearchParams();
  p.set('agentId', q.agentId);
  if (q.runId) p.set('runId', q.runId);
  if (q.before) p.set('before', q.before);
  return apiFetch<WorkflowEvent[]>(`/api/v2/workflows/events?${p.toString()}`);
};
export const addWorkflowOptOut = (channel: 'call' | 'email' | 'whatsapp' | 'all', address: string) =>
  apiFetch<{ channel: string; address: string }>('/api/v2/workflows/opt-outs', { method: 'POST', body: JSON.stringify({ channel, address }) });
/** The public address the customer's own systems POST to (the event link). */
export const workflowHookUrl = () => `${API_BASE}/api/v2/workflows/hook`;

export interface CallFlowGraph {
  schemaVersion: number;
  nodes: Array<{ id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> }>;
  edges: Array<{ id: string; source: string; target: string; label?: string }>;
}
export interface FlowAssistantMessage { role: 'user' | 'assistant'; text: string }
export interface FlowAssistantResult {
  reply: string; changes: string[]; notes: string[];
  callFlow: CallFlowGraph | null;
  followUps: { graph: WorkflowGraph; rules: WorkflowRules; issues: string[] } | null;
  usage?: AssistantUsage & { tookMs: number };
  estimate?: AssistantEstimate;
}
/** Asks the assistant for a change. It proposes; nothing is saved until the business saves the agent. */
export const askFlowAssistant = (body: { agentId?: string; message: string; history: FlowAssistantMessage[]; callFlow: CallFlowGraph; followUps: { graph: WorkflowGraph; rules: WorkflowRules } | null }) =>
  apiFetch<FlowAssistantResult>('/api/v2/workflows/assistant', { method: 'POST', body: JSON.stringify(body) });
