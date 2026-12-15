/**
 * Model Context Protocol (MCP) client.
 *
 * Lets an agent use tools on the customer's MCP servers during a call (for example an n8n
 * "MCP Server Trigger" or Zapier MCP). Speaks the MCP spec, both transports:
 *  - Streamable HTTP (current spec): POST JSON-RPC with `Accept: application/json, text/event-stream`,
 *    `initialize` handshake, `Mcp-Session-Id` kept and resent, replies as JSON or as an SSE stream.
 *  - HTTP+SSE (older spec, URLs that usually end in /sse): GET opens an event stream, the server
 *    names a POST endpoint in an `endpoint` event, replies arrive on the stream.
 * The transport chosen in the agent is tried first, then the other one (spec backwards-compat rule).
 * Servers that answer plain JSON-RPC without a handshake keep working.
 *
 * Safety: every URL (including an SSE `endpoint`, which must stay on the same origin) is
 * SSRF-checked before connecting and again at connect time (DNS rebinding); no redirects; time
 * limits on everything; response size capped. Tool names and schemas are made safe for the voice
 * model (Gemini function names: [A-Za-z_][A-Za-z0-9_.-]{0,63}; schema reduced to its supported subset)
 * so one odd tool can never break a call's setup.
 */

import crypto from 'crypto';
import { ssrfSafeDispatcher } from '../utils/ssrfValidator';
import { revealSecret } from '../utils/agentSecrets';
import { logger } from '../utils/logger';
import { assertSafeUrl } from '../utils/ssrfValidator';

export interface MCPServerConfig {
  id: string;
  name: string;
  url: string;
  transport: 'sse' | 'http';
  apiKey?: string;
}

export interface DiscoveredMcpTool {
  /** The tool's own name on the MCP server (sent in tools/call). */
  name: string;
  description: string;
  parameters?: Record<string, any>;
  serverUrl: string;
  transport: 'sse' | 'http';
  apiKey?: string;
  /** Streamable HTTP session from discovery (reused for tools/call; renewed if the server drops it). */
  sessionId?: string;
  protocolVersion?: string;
}

export const MCP_PROTOCOL_VERSION = '2025-06-18';
export const MCP_DISCOVERY_TIMEOUT_MS = 5_000;
export const MCP_CALL_TIMEOUT_MS = 10_000;
export const MCP_MAX_TOOLS_PER_SERVER = 20;
/** How long an HTTP+SSE server may take to name its POST endpoint. */
export const MCP_SSE_ENDPOINT_WAIT_MS = 2_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const CLIENT_INFO = { name: 'Claritiy Voice', version: '1.1' };

class McpHttpError extends Error {
  constructor(public status: number) {
    super(`HTTP ${status} from MCP server`);
  }
}

type RpcMessage = { jsonrpc: '2.0'; id?: string | number; method: string; params?: Record<string, any> };

/** Parses a text/event-stream body into events. The caller decides when to stop (reader is cancelled then). */
async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw new Error('MCP response too large');
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n?/g, '\n');
      let cut: number;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        let event = 'message';
        const data: string[] = [];
        for (const line of raw.split('\n')) {
          if (!line || line.startsWith(':')) continue;
          const colon = line.indexOf(':');
          const field = colon < 0 ? line : line.slice(0, colon);
          let value = colon < 0 ? '' : line.slice(colon + 1);
          if (value.startsWith(' ')) value = value.slice(1);
          if (field === 'event') event = value;
          else if (field === 'data') data.push(value);
        }
        if (data.length) yield { event, data: data.join('\n') };
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** Reads events (without closing the stream) until a JSON-RPC message with this id arrives. */
async function awaitRpcReply(events: AsyncGenerator<{ event: string; data: string }>, id: string | number): Promise<any> {
  for (;;) {
    const next = await events.next();
    if (next.done) throw new Error('MCP stream ended before the reply');
    if (next.value.event !== 'message') continue;
    let msg: any;
    try {
      msg = JSON.parse(next.value.data);
    } catch {
      continue;
    }
    const list = Array.isArray(msg) ? msg : [msg];
    const hit = list.find((m) => m && m.id === id && ('result' in m || 'error' in m));
    if (hit) return hit;
  }
}

/** One open conversation with an MCP server over either transport. */
interface McpConnection {
  transport: 'http' | 'sse';
  request(method: string, params?: Record<string, any>): Promise<any>;
  notify(method: string, params?: Record<string, any>): Promise<void>;
  close(): void;
  sessionId?: string;
  protocolVersion?: string;
}

function baseHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': 'Claritiy-Voice-MCP-Client/1.1' };
  const key = revealSecret(apiKey); // stored encrypted (utils/agentSecrets)
  if (key) headers['Authorization'] = `Bearer ${key}`;
  return headers;
}

const newId = () => `cv-${crypto.randomBytes(6).toString('hex')}`;

/** Streamable HTTP connection. `session` lets a tool call reuse the session made at discovery. */
function streamableConnection(
  url: string,
  apiKey: string | undefined,
  signal: AbortSignal,
  session: { sessionId?: string; protocolVersion?: string } = {}
): McpConnection {
  const conn: McpConnection = {
    transport: 'http',
    sessionId: session.sessionId,
    protocolVersion: session.protocolVersion,
    async request(method, params) {
      const reply = await send({ jsonrpc: '2.0', id: newId(), method, params: params || {} });
      return reply;
    },
    async notify(method, params) {
      await send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    },
    close() {
      /* stateless between requests; the session is ended by the server's own timeout */
    },
  };

  async function send(msg: RpcMessage): Promise<any> {
    const headers: Record<string, string> = {
      ...baseHeaders(apiKey),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (conn.sessionId) headers['Mcp-Session-Id'] = conn.sessionId;
    if (conn.protocolVersion) headers['MCP-Protocol-Version'] = conn.protocolVersion;
    const response = await fetch(url, {
      ...({ dispatcher: ssrfSafeDispatcher } as object), // connect-time SSRF check (DNS rebinding)
      method: 'POST',
      headers,
      body: JSON.stringify(msg),
      signal,
      redirect: 'error', // never follow a redirect to an address the SSRF check did not see
    });
    const sid = response.headers?.get?.('mcp-session-id');
    if (sid) conn.sessionId = sid;
    if (msg.id === undefined) {
      // Notification: 202 Accepted with no body is the normal answer.
      response.body?.cancel().catch(() => {});
      if (!response.ok) throw new McpHttpError(response.status);
      return undefined;
    }
    if (!response.ok) {
      response.body?.cancel().catch(() => {});
      throw new McpHttpError(response.status);
    }
    const type = response.headers?.get?.('content-type') || '';
    if (type.includes('text/event-stream') && response.body) {
      const events = sseEvents(response.body);
      try {
        return await awaitRpcReply(events, msg.id);
      } finally {
        await events.return(undefined).catch(() => {});
      }
    }
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new Error('MCP response too large');
    const data = JSON.parse(text);
    if (Array.isArray(data)) return data.find((m) => m && m.id === msg.id) || data[0];
    return data;
  }

  return conn;
}

/** Older HTTP+SSE transport: GET the stream, POST to the endpoint it names, replies come on the stream. */
async function legacySseConnection(url: string, apiKey: string | undefined, signal: AbortSignal): Promise<McpConnection> {
  // The stream has its own abort: if no `endpoint` event arrives quickly this is not an HTTP+SSE
  // server (a Streamable HTTP server can also answer GET with a stream), and the caller must still
  // have time to try Streamable HTTP.
  const streamAbort = new AbortController();
  const onParentAbort = () => streamAbort.abort();
  if (signal.aborted) streamAbort.abort();
  else signal.addEventListener('abort', onParentAbort, { once: true });
  const endpointTimer = setTimeout(() => streamAbort.abort(), MCP_SSE_ENDPOINT_WAIT_MS);
  try {
    return await openLegacySse(url, apiKey, signal, streamAbort.signal);
  } finally {
    clearTimeout(endpointTimer);
  }
}

async function openLegacySse(url: string, apiKey: string | undefined, signal: AbortSignal, streamSignal: AbortSignal): Promise<McpConnection> {
  const stream = await fetch(url, {
    ...({ dispatcher: ssrfSafeDispatcher } as object),
    method: 'GET',
    headers: { ...baseHeaders(apiKey), Accept: 'text/event-stream' },
    signal: streamSignal,
    redirect: 'error',
  });
  if (!stream.ok || !stream.body) {
    stream.body?.cancel().catch(() => {});
    throw new McpHttpError(stream.status);
  }
  const events = sseEvents(stream.body);
  let postUrl = '';
  for (;;) {
    const next = await events.next();
    if (next.done) throw new Error('MCP SSE stream ended before naming its endpoint');
    if (next.value.event === 'endpoint') {
      postUrl = new URL(next.value.data.trim(), url).toString();
      break;
    }
  }
  if (new URL(postUrl).origin !== new URL(url).origin) {
    await events.return(undefined).catch(() => {});
    throw new Error('MCP SSE endpoint is on a different origin; refused');
  }
  await assertSafeUrl(postUrl);

  const post = async (msg: RpcMessage) => {
    const response = await fetch(postUrl, {
      ...({ dispatcher: ssrfSafeDispatcher } as object),
      method: 'POST',
      headers: { ...baseHeaders(apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify(msg),
      signal,
      redirect: 'error',
    });
    response.body?.cancel().catch(() => {});
    if (!response.ok) throw new McpHttpError(response.status);
  };

  return {
    transport: 'sse',
    async request(method, params) {
      const id = newId();
      await post({ jsonrpc: '2.0', id, method, params: params || {} });
      return awaitRpcReply(events, id);
    },
    async notify(method, params) {
      await post({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    },
    close() {
      events.return(undefined).catch(() => {});
    },
  };
}

/**
 * Opens a connection and does the MCP handshake. Tries the configured transport, then the other.
 * A server that rejects `initialize` with a JSON-RPC error is treated as a plain JSON-RPC server.
 */
async function connect(
  server: { url: string; transport?: string; apiKey?: string },
  signal: AbortSignal
): Promise<McpConnection> {
  await assertSafeUrl(server.url); // OWASP A10: SSRF
  const order: Array<'http' | 'sse'> = server.transport === 'sse' ? ['sse', 'http'] : ['http', 'sse'];
  let lastErr: unknown;
  let httpAnswered = false;
  for (const transport of order) {
    try {
      const conn = transport === 'sse'
        ? await legacySseConnection(server.url, server.apiKey, signal)
        : streamableConnection(server.url, server.apiKey, signal);
      const init = await conn.request('initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      });
      if (init?.result) {
        if (typeof init.result.protocolVersion === 'string') conn.protocolVersion = init.result.protocolVersion;
        await conn.notify('notifications/initialized').catch(() => {});
      }
      return conn;
    } catch (err) {
      lastErr = err;
      if (transport === 'http' && err instanceof McpHttpError) httpAnswered = true;
      if (signal.aborted) break;
    }
  }
  // Last resort for an older server that answers plain JSON-RPC but rejects the handshake.
  if (httpAnswered && !signal.aborted) return streamableConnection(server.url, server.apiKey, signal);
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// ── Making tools safe for the voice model ────────────────────────────────────

const GEMINI_TYPES = new Set(['STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'ARRAY', 'OBJECT']);

/** Reduces a JSON Schema to the subset Gemini function declarations accept. */
export function toGeminiSchema(schema: any, depth = 0): Record<string, any> {
  if (!schema || typeof schema !== 'object' || depth > 8) return { type: 'STRING' };
  let type = schema.type;
  let nullable = schema.nullable === true;
  if (Array.isArray(type)) {
    nullable = nullable || type.includes('null');
    type = type.find((t: any) => t !== 'null');
  }
  const variants = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : null;
  if (!type && variants) {
    const real = variants.filter((v: any) => v && v.type !== 'null');
    const picked = toGeminiSchema(real[0] || { type: 'string' }, depth + 1);
    if (real.length < variants.length) picked.nullable = true;
    if (typeof schema.description === 'string' && !picked.description) picked.description = schema.description.slice(0, 1000);
    return picked;
  }
  if (!type && schema.properties) type = 'object';
  if (!type && schema.items) type = 'array';
  let upper = String(type || 'string').toUpperCase();
  if (!GEMINI_TYPES.has(upper)) upper = 'STRING';

  const out: Record<string, any> = { type: upper };
  if (typeof schema.description === 'string' && schema.description) out.description = schema.description.slice(0, 1000);
  if (upper === 'STRING' && Array.isArray(schema.enum)) {
    const values = schema.enum.filter((v: any) => typeof v === 'string').slice(0, 100);
    if (values.length) out.enum = values;
  }
  if (upper === 'OBJECT') {
    const properties: Record<string, any> = {};
    const source = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    for (const [key, value] of Object.entries(source).slice(0, 64)) properties[key] = toGeminiSchema(value, depth + 1);
    out.properties = properties;
    if (Array.isArray(schema.required)) {
      const required = schema.required.filter((k: any) => typeof k === 'string' && k in properties);
      if (required.length) out.required = required;
    }
  }
  if (upper === 'ARRAY') out.items = toGeminiSchema(schema.items || { type: 'string' }, depth + 1);
  if (nullable) out.nullable = true;
  return out;
}

/** Function parameters: always an OBJECT schema. */
export function toGeminiParameters(inputSchema: any): Record<string, any> {
  const converted = toGeminiSchema(inputSchema && typeof inputSchema === 'object' ? inputSchema : { type: 'object' });
  return converted.type === 'OBJECT' ? converted : { type: 'OBJECT', properties: {} };
}

/** `mcp_<server>_<tool>`, limited to the characters and length Gemini allows; unique per discovery. */
export function mcpFunctionName(serverName: string, toolName: string, taken: { has(name: string): boolean }): string {
  const clean = (v: string) => String(v || '').toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const base = `mcp_${clean(serverName)}_${String(toolName || '').replace(/[^A-Za-z0-9_.-]/g, '_')}`;
  if (base.length <= 64 && !taken.has(base)) return base;
  const hash = crypto.createHash('sha256').update(`${serverName}\u0000${toolName}`).digest('hex').slice(0, 8);
  let name = `${base.slice(0, 55)}_${hash}`;
  for (let i = 2; taken.has(name); i++) name = `${base.slice(0, 50)}_${hash}_${i}`;
  return name;
}

function textFromContent(content: any[]): string {
  return content
    .filter((c: any) => c && c.type === 'text')
    .map((c: any) => c.text)
    .join('\n');
}

export class McpService {
  /**
   * Connects to each configured MCP server and lists its tools (tools/list, following pages).
   * A server that fails is skipped; it never stops the call.
   */
  static async fetchMcpTools(servers: MCPServerConfig[]): Promise<{
    functionDeclarations: any[];
    mcpToolMap: Map<string, DiscoveredMcpTool>;
  }> {
    const functionDeclarations: any[] = [];
    const mcpToolMap = new Map<string, DiscoveredMcpTool>();

    if (!servers || !Array.isArray(servers) || servers.length === 0) {
      return { functionDeclarations, mcpToolMap };
    }

    for (const server of servers) {
      if (!server?.url) continue;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), MCP_DISCOVERY_TIMEOUT_MS);
      let conn: McpConnection | null = null;
      try {
        conn = await connect(server, controller.signal);
        const tools: Array<{ name: string; description?: string; inputSchema?: any }> = [];
        let cursor: string | undefined;
        for (let page = 0; page < 5 && tools.length < MCP_MAX_TOOLS_PER_SERVER; page++) {
          const reply = await conn.request('tools/list', cursor ? { cursor } : {});
          if (reply?.error) throw new Error(reply.error.message || 'tools/list failed');
          const list = reply?.result?.tools || reply?.tools || [];
          tools.push(...list);
          cursor = reply?.result?.nextCursor;
          if (!cursor) break;
        }

        for (const tool of tools.slice(0, MCP_MAX_TOOLS_PER_SERVER)) {
          if (!tool?.name) continue;
          const toolName = mcpFunctionName(server.name, tool.name, mcpToolMap);
          functionDeclarations.push({
            name: toolName,
            description: String(tool.description || `MCP tool ${tool.name} provided by ${server.name}`).slice(0, 1000),
            parameters: toGeminiParameters(tool.inputSchema),
          });
          mcpToolMap.set(toolName, {
            name: tool.name,
            description: tool.description || '',
            parameters: tool.inputSchema,
            serverUrl: server.url,
            transport: conn.transport,
            apiKey: server.apiKey,
            sessionId: conn.sessionId,
            protocolVersion: conn.protocolVersion,
          });
        }
        if (tools.length > MCP_MAX_TOOLS_PER_SERVER) {
          logger.warn(`McpService: "${server.name}" offers ${tools.length} tools; using the first ${MCP_MAX_TOOLS_PER_SERVER}`);
        }
        logger.info(`McpService: Discovered ${Math.min(tools.length, MCP_MAX_TOOLS_PER_SERVER)} tool(s) from MCP server "${server.name}" (${conn.transport})`);
      } catch (err: any) {
        logger.warn(`McpService: Error connecting to MCP server "${server.name}"`, {
          error: err?.name === 'AbortError' ? 'timed out' : err?.message || String(err),
        });
      } finally {
        clearTimeout(timer);
        conn?.close();
      }
    }

    return { functionDeclarations, mcpToolMap };
  }

  /** Calls one tool (tools/call). Reuses the discovery session; reconnects once if the server dropped it. */
  static async executeMcpTool(
    discoveredTool: DiscoveredMcpTool,
    args: Record<string, any>
  ): Promise<Record<string, any>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MCP_CALL_TIMEOUT_MS);
    let conn: McpConnection | null = null;
    try {
      await assertSafeUrl(discoveredTool.serverUrl); // OWASP A10: SSRF
      const params = { name: discoveredTool.name, arguments: args || {} };
      let reply: any;
      if (discoveredTool.transport === 'sse') {
        conn = await connect({ url: discoveredTool.serverUrl, transport: 'sse', apiKey: discoveredTool.apiKey }, controller.signal);
        reply = await conn.request('tools/call', params);
      } else {
        conn = streamableConnection(discoveredTool.serverUrl, discoveredTool.apiKey, controller.signal, {
          sessionId: discoveredTool.sessionId,
          protocolVersion: discoveredTool.protocolVersion,
        });
        try {
          reply = await conn.request('tools/call', params);
        } catch (err) {
          // Session expired or the server wants a fresh handshake (spec: 404 for an unknown session).
          if (!(err instanceof McpHttpError) || (err.status !== 404 && err.status !== 400)) throw err;
          conn = await connect({ url: discoveredTool.serverUrl, transport: 'http', apiKey: discoveredTool.apiKey }, controller.signal);
          discoveredTool.sessionId = conn.sessionId;
          discoveredTool.protocolVersion = conn.protocolVersion;
          reply = await conn.request('tools/call', params);
        }
      }

      if (reply?.error) {
        return { error: true, message: reply.error.message || 'MCP tool execution failed' };
      }
      const result = reply?.result;
      const content = result?.content;
      if (Array.isArray(content)) {
        const text = textFromContent(content);
        if (result?.isError) return { error: true, message: text || 'The tool reported an error' };
        return { result: text || content };
      }
      return { result: result ?? reply };
    } catch (err: any) {
      const message = err?.name === 'AbortError' ? 'timed out' : err?.message || String(err);
      logger.error(`McpService: Failed to execute MCP tool "${discoveredTool.name}"`, { error: message });
      return { error: true, message: `MCP execution error: ${message}` };
    } finally {
      clearTimeout(timer);
      conn?.close();
    }
  }
}
