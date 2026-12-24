import crypto from 'crypto';
import dns from 'dns';
import net from 'net';
import { z } from 'zod';
import nodemailer from 'nodemailer';
import { prisma } from '../lib/prisma';
import { EncryptionService } from '../utils/EncryptionService';
import { assertSafeUrl, isRestrictedIp } from '../utils/ssrfValidator';
import { AppError } from '../types/errors';

/**
 * The customer's own app credentials for workflows (docs/WORKFLOWS_DESIGN.md). The secret part is
 * encrypted at rest (EncryptionService) and never returned; the dashboard sees the last 4 characters.
 * Every lookup is scoped to the account ({ id, userId }). Each kind has a "Test connection".
 */

export const CONNECTION_KINDS = ['email_smtp', 'razorpay', 'google_sheets', 'http'] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];
export const MAX_CONNECTIONS_PER_ACCOUNT = 20;
const OUTBOUND_TIMEOUT_MS = 15_000;

const SMTP_PORTS = [25, 465, 587, 2525];

const CONFIG_SCHEMAS: Record<ConnectionKind, z.ZodTypeAny> = {
  email_smtp: z.object({
    host: z.string().trim().min(3).max(253).regex(/^[A-Za-z0-9.-]+$/, 'Enter a host name like smtp.gmail.com'),
    port: z.number().int().refine((p) => SMTP_PORTS.includes(p), 'Port must be 465, 587, 2525 or 25'),
    username: z.string().trim().min(1).max(254),
    fromEmail: z.string().trim().email().max(254),
    fromName: z.string().trim().max(100).default(''),
  }),
  razorpay: z.object({
    keyId: z.string().trim().regex(/^rzp_(live|test)_[A-Za-z0-9]{6,40}$/, 'A Razorpay key id starts with rzp_live_ or rzp_test_'),
  }),
  google_sheets: z.object({
    clientEmail: z.string().trim().email().max(254).refine((e) => e.endsWith('.iam.gserviceaccount.com'), 'Use a Google service account email (…iam.gserviceaccount.com)'),
  }),
  http: z.object({
    baseUrl: z.string().trim().max(500).default(''),
    headerName: z.string().trim().max(60).regex(/^[A-Za-z0-9-]+$/).default('Authorization'),
    headerPrefix: z.string().max(30).default('Bearer '),
  }),
};

export type PublicConnection = {
  id: string; kind: string; label: string; config: Record<string, unknown>; secretLast4: string;
  status: string; lastError: string | null; lastTestedAt: Date | null; createdAt: Date;
};

function toPublic(row: any): PublicConnection {
  return {
    id: row.id, kind: row.kind, label: row.label, config: (row.config || {}) as Record<string, unknown>,
    secretLast4: row.secretLast4, status: row.status, lastError: row.lastError, lastTestedAt: row.lastTestedAt, createdAt: row.createdAt,
  };
}

function badRequest(message: string): AppError {
  return new AppError(400, 'INVALID_CONNECTION', message);
}

/**
 * A Google service-account key arrives as the whole JSON file; only client_email and private_key
 * are kept (client_email goes to config, the key is the secret).
 */
function splitGoogleKey(secret: string): { clientEmail: string; privateKey: string } | null {
  try {
    const j = JSON.parse(secret);
    if (typeof j?.client_email === 'string' && typeof j?.private_key === 'string' && j.private_key.includes('PRIVATE KEY')) {
      return { clientEmail: j.client_email, privateKey: j.private_key };
    }
  } catch { /* not JSON */ }
  return null;
}

export async function listConnections(userId: string): Promise<PublicConnection[]> {
  const rows = await prisma.workflowConnection.findMany({ where: { userId }, orderBy: { createdAt: 'asc' }, take: MAX_CONNECTIONS_PER_ACCOUNT });
  return rows.map(toPublic);
}

export async function saveConnection(userId: string, input: { id?: unknown; kind?: unknown; label?: unknown; config?: unknown; secret?: unknown }): Promise<PublicConnection> {
  const kind = String(input.kind || '') as ConnectionKind;
  if (!CONNECTION_KINDS.includes(kind)) throw badRequest('Choose what to connect: email, Razorpay, Google Sheets or any app.');
  const label = String(input.label || '').trim().slice(0, 60);
  if (!label) throw badRequest('Give the connection a name.');
  let secret = typeof input.secret === 'string' ? input.secret.trim() : '';
  const configInput: any = input.config && typeof input.config === 'object' ? { ...(input.config as any) } : {};
  if (kind === 'google_sheets' && secret) {
    const g = splitGoogleKey(secret);
    if (!g) throw badRequest('Paste the whole service-account key file (JSON) from Google Cloud.');
    secret = g.privateKey;
    configInput.clientEmail = g.clientEmail;
  }
  if (kind === 'email_smtp' && typeof configInput.port === 'string') configInput.port = Number(configInput.port);
  const parsed = CONFIG_SCHEMAS[kind].safeParse(configInput);
  if (!parsed.success) throw badRequest(parsed.error.issues.map((i: any) => i.message).slice(0, 3).join(' '));
  const config = parsed.data as Record<string, unknown>;
  if (kind === 'http' && config.baseUrl) await assertSafeUrl(String(config.baseUrl));
  if (secret.length > 8000) throw badRequest('That key is too long.');

  if (input.id) {
    const existing = await prisma.workflowConnection.findFirst({ where: { id: String(input.id), userId } });
    if (!existing || existing.kind !== kind) throw new AppError(404, 'NOT_FOUND', 'Connection not found.');
    const row = await prisma.workflowConnection.update({
      where: { id: existing.id },
      data: {
        label, config: config as any, status: 'untested', lastError: null,
        ...(secret ? { secretEnc: EncryptionService.encrypt(secret), secretLast4: secret.slice(-4) } : {}),
      },
    });
    return toPublic(row);
  }
  if (!secret) throw badRequest('Enter the password or key for this connection.');
  const count = await prisma.workflowConnection.count({ where: { userId } });
  if (count >= MAX_CONNECTIONS_PER_ACCOUNT) throw badRequest(`An account can save up to ${MAX_CONNECTIONS_PER_ACCOUNT} connections.`);
  try {
    const row = await prisma.workflowConnection.create({
      data: { userId, kind, label, config: config as any, secretEnc: EncryptionService.encrypt(secret), secretLast4: secret.slice(-4) },
    });
    return toPublic(row);
  } catch (err: any) {
    if (err?.code === 'P2002') throw badRequest('A connection with this name already exists.');
    throw err;
  }
}

export async function deleteConnection(userId: string, id: string): Promise<boolean> {
  const r = await prisma.workflowConnection.deleteMany({ where: { id, userId } });
  return r.count > 0;
}

export type LoadedConnection = { id: string; kind: ConnectionKind; label: string; config: any; secret: string };

/** Loads and decrypts one connection of this account, of the expected kind. */
export async function loadConnection(userId: string, id: string, kind: ConnectionKind): Promise<LoadedConnection> {
  const row = await prisma.workflowConnection.findFirst({ where: { id, userId } });
  if (!row || row.kind !== kind) throw new ConnectionError(`The ${kindName(kind)} connection used by this step was removed. Choose another one.`);
  return { id: row.id, kind, label: row.label, config: row.config, secret: EncryptionService.decrypt(row.secretEnc) };
}

export function kindName(kind: string): string {
  return ({ email_smtp: 'email', razorpay: 'Razorpay', google_sheets: 'Google Sheets', http: 'app' } as Record<string, string>)[kind] || kind;
}

/** A failure the customer can fix (wrong password, sheet not shared): shown in the activity log. */
export class ConnectionError extends Error {}

async function assertPublicHost(host: string): Promise<void> {
  if (net.isIP(host)) {
    if (isRestrictedIp(host).isRestricted) throw new ConnectionError('That mail server address is not allowed.');
    return;
  }
  const lower = host.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.internal')) throw new ConnectionError('That mail server address is not allowed.');
  let records: dns.LookupAddress[] = [];
  try { records = await dns.promises.lookup(host, { all: true }); } catch { throw new ConnectionError(`The mail server ${host} could not be found.`); }
  if (!records.length || records.some((r) => isRestrictedIp(r.address).isRestricted)) throw new ConnectionError('That mail server address is not allowed.');
}

// ─── Email (customer's own mailbox over SMTP) ───────────────────────────────

function smtpTransport(c: LoadedConnection) {
  return nodemailer.createTransport({
    host: c.config.host, port: Number(c.config.port), secure: Number(c.config.port) === 465,
    auth: { user: c.config.username, pass: c.secret },
    connectionTimeout: OUTBOUND_TIMEOUT_MS, greetingTimeout: OUTBOUND_TIMEOUT_MS, socketTimeout: 20_000,
    requireTLS: Number(c.config.port) !== 465 && Number(c.config.port) !== 25,
  });
}

export async function sendEmail(c: LoadedConnection, msg: { to: string; subject: string; text: string; unsubscribeUrl?: string; idempotencyKey: string }): Promise<string> {
  await assertPublicHost(String(c.config.host));
  const footer = msg.unsubscribeUrl ? `\n\n—\nTo stop these emails: ${msg.unsubscribeUrl}` : '';
  try {
    const info = await smtpTransport(c).sendMail({
      from: c.config.fromName ? { name: String(c.config.fromName), address: String(c.config.fromEmail) } : String(c.config.fromEmail),
      to: msg.to,
      subject: msg.subject.replace(/[\r\n]+/g, ' ').slice(0, 300),
      text: msg.text + footer,
      messageId: `<${msg.idempotencyKey}@workflows.claritiy.com>`,
      headers: msg.unsubscribeUrl ? { 'List-Unsubscribe': `<${msg.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {},
    });
    return String(info.messageId || '');
  } catch (err: any) {
    throw new ConnectionError(smtpErrorText(err));
  }
}

function smtpErrorText(err: any): string {
  const code = String(err?.code || err?.responseCode || '');
  if (code === 'EAUTH' || code === '535') return 'The mail server refused the username or password. For Gmail and Outlook use an app password.';
  if (code === 'ETIMEDOUT' || code === 'ECONNECTION' || code === 'ESOCKET') return 'The mail server did not answer. Check the host and port.';
  if (code === 'EENVELOPE') return 'The mail server refused the address.';
  return 'The mail server did not accept the email.';
}

// ─── Razorpay payment links (customer's own account) ────────────────────────

const RAZORPAY_API = 'https://api.razorpay.com/v1';

async function razorpay(c: LoadedConnection, path: string, init: { method?: string; body?: unknown } = {}): Promise<any> {
  const auth = Buffer.from(`${c.config.keyId}:${c.secret}`).toString('base64');
  let res: Response;
  try {
    res = await fetch(`${RAZORPAY_API}${path}`, {
      method: init.method || 'GET',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
      redirect: 'error',
    });
  } catch {
    throw new ConnectionError('Razorpay did not answer. The step will try again.');
  }
  const json: any = await res.json().catch(() => ({}));
  if (res.status === 401) throw new ConnectionError('Razorpay refused the key id or secret.');
  if (!res.ok) {
    const e = new ConnectionError(`Razorpay: ${String(json?.error?.description || 'request refused').slice(0, 200)}`);
    (e as any).status = res.status;
    throw e;
  }
  return json;
}

/** Razorpay allows 40 characters for reference_id; one per run and step, so a retry never makes a second link. */
export function paymentReference(runId: string, nodeId: string): string {
  return `wf_${crypto.createHash('sha256').update(`${runId}:${nodeId}`).digest('hex').slice(0, 30)}`;
}

/** Amount in rupees as text ("1,250.50", "₹999") to paise. Null when it is not a positive amount. */
export function rupeesToPaise(text: string): number | null {
  const cleaned = String(text || '').replace(/[₹,\s]|INR|Rs\.?/gi, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const paise = Math.round(Number(cleaned) * 100);
  return paise >= 100 && paise <= 50_00_000_00 ? paise : null; // ₹1 … ₹50 lakh
}

export async function createPaymentLink(c: LoadedConnection, p: {
  amountPaise: number; description: string; reference: string; expireDays: number; name?: string | null; phone?: string | null; email?: string | null; notes?: Record<string, string>;
}): Promise<{ id: string; url: string }> {
  try {
    const link = await razorpay(c, '/payment_links', {
      method: 'POST',
      body: {
        amount: p.amountPaise, currency: 'INR', accept_partial: false,
        description: p.description.slice(0, 2048), reference_id: p.reference,
        expire_by: Math.floor(Date.now() / 1000) + p.expireDays * 86400,
        customer: { ...(p.name ? { name: p.name.slice(0, 100) } : {}), ...(p.phone ? { contact: p.phone } : {}), ...(p.email ? { email: p.email } : {}) },
        notify: { sms: false, email: false }, reminder_enable: false,
        notes: p.notes || {},
      },
    });
    return { id: String(link.id), url: String(link.short_url) };
  } catch (err: any) {
    // A retry after a crash: Razorpay keeps reference_id unique, so the link already exists.
    if (err?.status === 400) {
      const found = await razorpay(c, `/payment_links?reference_id=${encodeURIComponent(p.reference)}`);
      const link = Array.isArray(found?.payment_links) ? found.payment_links[0] : null;
      if (link?.id) return { id: String(link.id), url: String(link.short_url) };
    }
    throw err;
  }
}

export async function paymentLinkStatus(c: LoadedConnection, linkId: string): Promise<string> {
  if (!/^plink_[A-Za-z0-9]+$/.test(linkId)) throw new ConnectionError('Unknown payment link.');
  const link = await razorpay(c, `/payment_links/${linkId}`);
  return String(link?.status || '');
}

// ─── Google Sheets (service account the customer shares the sheet with) ─────

const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const tokenCache = new Map<string, { token: string; until: number }>();

/** OAuth access token for the service account (signed JWT, RS256), cached until shortly before expiry. */
async function googleToken(c: LoadedConnection): Promise<string> {
  const hit = tokenCache.get(c.id);
  if (hit && hit.until > Date.now()) return hit.token;
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: c.config.clientEmail, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  let signature: string;
  try { signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(c.secret, 'base64url'); } catch { throw new ConnectionError('Google refused the service-account key.'); }
  let res: Response;
  try {
    res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }).toString(),
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS), redirect: 'error',
    });
  } catch { throw new ConnectionError('Google did not answer. The step will try again.'); }
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) throw new ConnectionError('Google refused the service-account key.');
  tokenCache.set(c.id, { token: json.access_token, until: Date.now() + (Number(json.expires_in || 3600) - 120) * 1000 });
  if (tokenCache.size > 500) tokenCache.delete(tokenCache.keys().next().value as string);
  return json.access_token;
}

async function sheetsFetch(c: LoadedConnection, path: string, init: { method?: string; body?: unknown } = {}): Promise<any> {
  const token = await googleToken(c);
  let res: Response;
  try {
    res = await fetch(`${SHEETS_API}/${path}`, {
      method: init.method || 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS), redirect: 'error',
    });
  } catch { throw sheetsError({}); }
  if (!res.ok) throw sheetsError({ code: res.status });
  return res.json().catch(() => ({}));
}

const rangeOf = (spreadsheetId: string, sheet: string, cells: string) =>
  `${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`'${sheet.replace(/'/g, "''")}'!${cells}`)}`;

function sheetsError(err: any): ConnectionError {
  const status = err?.code || err?.response?.status;
  if (status === 403 || status === 404) return new ConnectionError('Google Sheets: the sheet was not found or not shared with the service account email (share it as Editor).');
  if (status === 400) return new ConnectionError('Google Sheets: the sheet (tab) name or range is wrong.');
  return new ConnectionError('Google Sheets did not answer. The step will try again.');
}

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();

export async function readSheet(c: LoadedConnection, spreadsheetId: string, sheet: string): Promise<{ headers: string[]; rows: string[][] }> {
  const r = await sheetsFetch(c, rangeOf(spreadsheetId, sheet, 'A1:Z5000'));
  const values = (Array.isArray(r?.values) ? r.values : []) as string[][];
  return { headers: (values[0] || []).map((h) => String(h)), rows: values.slice(1) };
}

export function rowObject(headers: string[], row: string[]): Record<string, string> {
  const o: Record<string, string> = {};
  headers.forEach((h, i) => { if (h) o[h] = String(row[i] ?? ''); });
  return o;
}

export async function sheetLookup(c: LoadedConnection, spreadsheetId: string, sheet: string, column: string, value: string): Promise<{ row: Record<string, string>; index: number } | null> {
  const { headers, rows } = await readSheet(c, spreadsheetId, sheet);
  const col = headers.findIndex((h) => norm(h) === norm(column));
  if (col < 0) throw new ConnectionError(`Google Sheets: there is no column "${column}" in "${sheet}".`);
  const i = rows.findIndex((r) => norm(r[col]) === norm(value));
  return i < 0 ? null : { row: rowObject(headers, rows[i]), index: i + 2 };
}

export async function sheetAppend(c: LoadedConnection, spreadsheetId: string, sheet: string, values: Record<string, string>): Promise<void> {
  const { headers } = await readSheet(c, spreadsheetId, sheet);
  if (!headers.length) throw new ConnectionError(`Google Sheets: "${sheet}" needs a header row first.`);
  const row = headers.map((h) => { const k = Object.keys(values).find((x) => norm(x) === norm(h)); return k ? values[k] : ''; });
  await sheetsFetch(c, `${rangeOf(spreadsheetId, sheet, 'A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: { values: [row] } });
}

export async function sheetUpdate(c: LoadedConnection, spreadsheetId: string, sheet: string, column: string, value: string, values: Record<string, string>): Promise<boolean> {
  const { headers, rows } = await readSheet(c, spreadsheetId, sheet);
  const col = headers.findIndex((h) => norm(h) === norm(column));
  if (col < 0) throw new ConnectionError(`Google Sheets: there is no column "${column}" in "${sheet}".`);
  const i = rows.findIndex((r) => norm(r[col]) === norm(value));
  if (i < 0) return false;
  const row = headers.map((h, j) => { const k = Object.keys(values).find((x) => norm(x) === norm(h)); return k !== undefined ? values[k] : String(rows[i][j] ?? ''); });
  await sheetsFetch(c, `${rangeOf(spreadsheetId, sheet, `A${i + 2}`)}?valueInputOption=RAW`, { method: 'PUT', body: { values: [row] } });
  return true;
}

// ─── Any app: one HTTP request (SSRF-blocked, no redirects, time-out, size cap) ─

const MAX_RESPONSE_BYTES = 256 * 1024;

export async function httpRequest(p: { method: string; url: string; body?: string; connection?: LoadedConnection | null }): Promise<{ status: number; data: unknown }> {
  let url = p.url;
  if (p.connection?.config?.baseUrl && !/^https?:\/\//i.test(url)) url = String(p.connection.config.baseUrl).replace(/\/+$/, '') + '/' + url.replace(/^\/+/, '');
  try { await assertSafeUrl(url); } catch { throw new ConnectionError('That address is not allowed (only public http/https addresses).'); }
  const headers: Record<string, string> = { 'User-Agent': 'Claritiy-Workflows/1.0' };
  if (p.connection) headers[String(p.connection.config.headerName || 'Authorization')] = `${p.connection.config.headerPrefix ?? ''}${p.connection.secret}`;
  const hasBody = p.method !== 'GET' && p.method !== 'DELETE' && p.body;
  if (hasBody) headers['Content-Type'] = /^\s*[[{]/.test(p.body!) ? 'application/json' : 'text/plain';
  let res: Response;
  try {
    res = await fetch(url, { method: p.method, headers, body: hasBody ? p.body : undefined, signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS), redirect: 'error' });
  } catch {
    throw new ConnectionError('The app did not answer in time (or tried to redirect).');
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const raw = buf.subarray(0, MAX_RESPONSE_BYTES).toString('utf8');
  let data: unknown = raw;
  try { data = JSON.parse(raw); } catch { /* keep text */ }
  if (!res.ok) throw new ConnectionError(`The app answered with an error (HTTP ${res.status}).`);
  return { status: res.status, data };
}

// ─── Test connection ─────────────────────────────────────────────────────────

export async function testConnection(userId: string, id: string): Promise<PublicConnection> {
  const row = await prisma.workflowConnection.findFirst({ where: { id, userId } });
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Connection not found.');
  const c: LoadedConnection = { id: row.id, kind: row.kind as ConnectionKind, label: row.label, config: row.config, secret: EncryptionService.decrypt(row.secretEnc) };
  let error: string | null = null;
  try {
    if (c.kind === 'email_smtp') {
      await assertPublicHost(String(c.config.host));
      try { await smtpTransport(c).verify(); } catch (err) { throw new ConnectionError(smtpErrorText(err)); }
    } else if (c.kind === 'razorpay') {
      await razorpay(c, '/payment_links?count=1');
    } else if (c.kind === 'google_sheets') {
      tokenCache.delete(c.id);
      await googleToken(c);
    } else if (c.kind === 'http') {
      if (!c.config.baseUrl) throw new ConnectionError('Add the app address (base URL) to test it, or test it from a workflow step.');
      await httpRequest({ method: 'GET', url: String(c.config.baseUrl), connection: c });
    }
  } catch (err: any) {
    error = err instanceof ConnectionError ? err.message : 'The test did not work.';
  }
  const updated = await prisma.workflowConnection.update({
    where: { id: row.id },
    data: { status: error ? 'failed' : 'ok', lastError: error, lastTestedAt: new Date() },
  });
  return toPublic(updated);
}
