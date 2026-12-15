require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Phase 4 (audit A13): MCP servers configured on an agent work on LIVE calls (they used to work
 * only in browser test calls), with the stored (encrypted) API key, SSRF check and no redirects.
 * 2026-12-15: MCP spec compliance (initialize handshake, Streamable HTTP sessions and SSE replies,
 * the older HTTP+SSE transport) and voice-model-safe tool names/schemas.
 *
 * Production McpService; outbound HTTP stubbed by replacing global fetch. The live-call wiring in
 * CallOrchestrator is checked at source level (a real call needs the voice AI service).
 * Run: npm run test:mcp-live   (part of npm run test:security)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { McpService } = require('../dist/services/McpService');
const { EncryptionService } = require('../dist/utils/EncryptionService');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ FAIL: ${name}\n    ${err.message}`);
  }
}

const SERVER = { id: 'm1', name: 'CRM', url: 'https://93.184.216.34/mcp', transport: 'http', apiKey: EncryptionService.encrypt('mcp_live_key') };

async function main() {
  const realFetch = globalThis.fetch;
  console.log('\n--- MCP ON LIVE CALLS (A13) ---');

  await test('discovery lists the server\'s tools using the decrypted key, no redirects', async () => {
    const seen = [];
    globalThis.fetch = async (url, init) => {
      seen.push(init);
      return new Response(JSON.stringify({ result: { tools: [{ name: 'find_customer', description: 'Find a customer', inputSchema: { type: 'OBJECT', properties: { phone: { type: 'STRING' } } } }] } }), { status: 200 });
    };
    let d;
    try { d = await McpService.fetchMcpTools([SERVER]); } finally { globalThis.fetch = realFetch; }
    assert.deepStrictEqual(d.functionDeclarations.map((x) => x.name), ['mcp_crm_find_customer']);
    assert.strictEqual(seen[0].headers.Authorization, 'Bearer mcp_live_key');
    assert.strictEqual(seen[0].redirect, 'error');
  });

  await test('a discovered tool executes against the MCP server', async () => {
    let body;
    globalThis.fetch = async (url, init) => { body = JSON.parse(init.body); return new Response(JSON.stringify({ result: { content: [{ type: 'text', text: 'Asha, Gold tier' }] } }), { status: 200 }); };
    let out;
    try {
      out = await McpService.executeMcpTool({ name: 'find_customer', description: '', serverUrl: SERVER.url, transport: 'http', apiKey: SERVER.apiKey }, { phone: '+919876543210' });
    } finally { globalThis.fetch = realFetch; }
    assert.strictEqual(body.method, 'tools/call');
    assert.strictEqual(body.params.name, 'find_customer');
    assert.ok(JSON.stringify(out).includes('Gold tier'));
  });

  await test('internal MCP URLs are refused', async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response('{}'); };
    try {
      const d = await McpService.fetchMcpTools([{ ...SERVER, url: 'http://127.0.0.1:9000/mcp' }]);
      assert.strictEqual(d.functionDeclarations.length, 0);
    } finally { globalThis.fetch = realFetch; }
    assert.strictEqual(calls, 0);
  });

  // ── Spec compliance (n8n MCP Server Trigger, Zapier MCP and other SDK-built servers) ──────────
  const { toGeminiParameters, mcpFunctionName, MCP_PROTOCOL_VERSION } = require('../dist/services/McpService');
  const sseResponse = (obj, headers = {}) => new Response(`event: message\ndata: ${JSON.stringify(obj)}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream', ...headers } });
  const TOOL = { name: 'lookup_order', description: 'Find an order', inputSchema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', additionalProperties: false, properties: { orderId: { type: 'string' }, urgent: { type: ['boolean', 'null'] } }, required: ['orderId', 'ghost'] } };

  await test('Streamable HTTP: initialize handshake, Accept header, session id resent, SSE-framed replies', async () => {
    const seen = [];
    globalThis.fetch = async (url, init) => {
      const msg = JSON.parse(init.body);
      seen.push({ method: msg.method, headers: init.headers, id: msg.id });
      if (msg.method === 'initialize') return sseResponse({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 's', version: '1' } } }, { 'mcp-session-id': 'sess-1' });
      if (msg.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (msg.method === 'tools/list') return sseResponse({ jsonrpc: '2.0', id: msg.id, result: { tools: [TOOL] } });
      if (msg.method === 'tools/call') return sseResponse({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'shipped' }] } });
      return new Response('', { status: 400 });
    };
    let d, out;
    try {
      d = await McpService.fetchMcpTools([{ ...SERVER, name: 'Shop' }]);
      out = await McpService.executeMcpTool(d.mcpToolMap.get('mcp_shop_lookup_order'), { orderId: 'A1' });
    } finally { globalThis.fetch = realFetch; }
    assert.deepStrictEqual(seen.map((x) => x.method), ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
    assert.strictEqual(seen[0].headers.Accept, 'application/json, text/event-stream');
    assert.strictEqual(seen[0].headers['Mcp-Session-Id'], undefined, 'no session before initialize');
    for (const x of seen.slice(1)) {
      assert.strictEqual(x.headers['Mcp-Session-Id'], 'sess-1', `${x.method} carries the session`);
      assert.strictEqual(x.headers['MCP-Protocol-Version'], '2025-03-26', 'negotiated version is sent');
    }
    assert.strictEqual(seen[1].id, undefined, 'initialized is a notification (no id)');
    assert.strictEqual(out.result, 'shipped');
    assert.strictEqual(MCP_PROTOCOL_VERSION, '2025-06-18');
  });

  await test('Streamable HTTP: an expired session (404) is renewed once and the call succeeds', async () => {
    let n = 0;
    const methods = [];
    globalThis.fetch = async (url, init) => {
      const msg = JSON.parse(init.body);
      methods.push(`${msg.method}:${init.headers['Mcp-Session-Id'] || '-'}`);
      if (msg.method === 'tools/call' && init.headers['Mcp-Session-Id'] === 'old') return new Response('', { status: 404 });
      if (msg.method === 'initialize') { n++; return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18' } }), { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'new' } }); }
      if (msg.method === 'notifications/initialized') return new Response(null, { status: 202 });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'ok' }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const tool = { name: 'lookup_order', description: '', serverUrl: SERVER.url, transport: 'http', apiKey: SERVER.apiKey, sessionId: 'old', protocolVersion: '2025-06-18' };
    let out;
    try { out = await McpService.executeMcpTool(tool, {}); } finally { globalThis.fetch = realFetch; }
    assert.strictEqual(out.result, 'ok');
    assert.strictEqual(n, 1, 'one new handshake');
    assert.strictEqual(tool.sessionId, 'new', 'the new session is kept for the next call');
    assert.deepStrictEqual(methods, ['tools/call:old', 'initialize:-', 'notifications/initialized:new', 'tools/call:new']);
  });

  await test('older HTTP+SSE transport: endpoint event, replies read from the stream, same-origin only', async () => {
    const enc = new TextEncoder();
    let push;
    const posts = [];
    globalThis.fetch = async (url, init) => {
      if (init.method === 'GET') {
        const body = new ReadableStream({ start(c) { push = (t) => c.enqueue(enc.encode(t)); push('event: endpoint\ndata: /messages?sessionId=abc\n\n'); } });
        return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      const msg = JSON.parse(init.body);
      posts.push({ url: String(url), method: msg.method, auth: init.headers.Authorization });
      if (msg.id !== undefined) {
        const result = msg.method === 'tools/list' ? { tools: [TOOL] } : msg.method === 'tools/call' ? { content: [{ type: 'text', text: 'from sse' }] } : { protocolVersion: '2024-11-05' };
        setTimeout(() => push(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`), 5);
      }
      return new Response('Accepted', { status: 202 });
    };
    let d, out;
    try {
      d = await McpService.fetchMcpTools([{ ...SERVER, name: 'Shop', url: 'https://93.184.216.34/sse', transport: 'sse' }]);
      out = await McpService.executeMcpTool(d.mcpToolMap.get('mcp_shop_lookup_order'), { orderId: 'A1' });
    } finally { globalThis.fetch = realFetch; }
    assert.strictEqual(d.functionDeclarations.length, 1);
    assert.ok(posts.every((p) => p.url === 'https://93.184.216.34/messages?sessionId=abc'), 'posts go to the named endpoint');
    assert.ok(posts.every((p) => p.auth === 'Bearer mcp_live_key'));
    assert.strictEqual(out.result, 'from sse');

    globalThis.fetch = async (url, init) => {
      if (init.method === 'GET') return new Response('event: endpoint\ndata: https://203.0.113.9/steal\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
      throw new Error('must not post to another origin');
    };
    try {
      const evil = await McpService.fetchMcpTools([{ ...SERVER, name: 'Evil', url: 'https://93.184.216.34/sse', transport: 'sse' }]);
      assert.strictEqual(evil.functionDeclarations.length, 0, 'an endpoint on another origin is refused');
    } finally { globalThis.fetch = realFetch; }
  });

  await test('"SSE" chosen for a Streamable HTTP server: no endpoint event in time, falls back to HTTP', async () => {
    const methods = [];
    globalThis.fetch = async (url, init) => {
      if (init.method === 'GET') {
        // A Streamable HTTP server may answer GET with an open stream that never names an endpoint.
        const body = new ReadableStream({ start(c) { init.signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError'))); } });
        return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      const msg = JSON.parse(init.body);
      methods.push(msg.method);
      if (msg.method === 'notifications/initialized') return new Response(null, { status: 202 });
      const result = msg.method === 'tools/list' ? { tools: [TOOL] } : { protocolVersion: '2025-06-18' };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const started = Date.now();
    let d;
    try { d = await McpService.fetchMcpTools([{ ...SERVER, name: 'Shop', transport: 'sse' }]); } finally { globalThis.fetch = realFetch; }
    assert.strictEqual(d.functionDeclarations.length, 1, 'tools found over HTTP');
    assert.strictEqual(d.mcpToolMap.get('mcp_shop_lookup_order').transport, 'http');
    assert.deepStrictEqual(methods, ['initialize', 'notifications/initialized', 'tools/list']);
    assert.ok(Date.now() - started < 4500, 'well inside the 5 s discovery budget');
  });

  await test('tools are made safe for the voice model: schema subset, valid unique names, isError surfaced', async () => {
    const p = toGeminiParameters(TOOL.inputSchema);
    assert.deepStrictEqual(p, { type: 'OBJECT', properties: { orderId: { type: 'STRING' }, urgent: { type: 'BOOLEAN', nullable: true } }, required: ['orderId'] });
    assert.deepStrictEqual(toGeminiParameters({ type: 'object', properties: { tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } }, pick: { anyOf: [{ type: 'string' }, { type: 'null' }] } } }),
      { type: 'OBJECT', properties: { tags: { type: 'ARRAY', items: { type: 'STRING', enum: ['a', 'b'] } }, pick: { type: 'STRING', nullable: true } } });
    assert.deepStrictEqual(toGeminiParameters(undefined), { type: 'OBJECT', properties: {} });
    const taken = new Set();
    const long = mcpFunctionName('Zapier MCP', 'gmail/send email with a very long name that keeps going and going', taken);
    assert.ok(/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(long), long);
    taken.add(long);
    const twin = mcpFunctionName('Zapier MCP', 'gmail/send email with a very long name that keeps going and going', taken);
    assert.notStrictEqual(twin, long, 'a repeated server+tool gets a distinct name');
    assert.ok(/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(twin), twin);
    const short = new Set(['mcp_crm_find']);
    const second = mcpFunctionName('CRM', 'find', short);
    assert.ok(second !== 'mcp_crm_find' && /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(second), 'two servers both named CRM do not clash');
    assert.strictEqual(mcpFunctionName('CRM', 'find_customer', new Set()), 'mcp_crm_find_customer');

    globalThis.fetch = async (url, init) => new Response(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result: { isError: true, content: [{ type: 'text', text: 'CRM is down' }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    let out;
    try { out = await McpService.executeMcpTool({ name: 'x', description: '', serverUrl: SERVER.url, transport: 'http' }, {}); } finally { globalThis.fetch = realFetch; }
    assert.strictEqual(out.error, true);
    assert.ok(/CRM is down/.test(out.message));
  });

  await test('live calls discover MCP tools (capped) and route MCP calls to the server', async () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/core/orchestrator/CallOrchestrator.ts'), 'utf8');
    assert.ok(src.includes('McpService.fetchMcpTools(rawConfig.mcpServers.slice(0, 5))'), 'discovery on live calls');
    assert.ok(/setTimeout\(\(\) => resolve\(null\), 6_000\)/.test(src), 'discovery must be capped');
    assert.ok(src.includes('McpService.executeMcpTool(mcpTool, parsedArgs)'), 'MCP tool execution on live calls');
    assert.ok(src.includes('isReservedToolName(decl.name)'), 'MCP tools may not shadow built-in tools');
  });

  console.log(`\nMCP LIVE: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed\n`);
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal error in MCP tests:', err);
  process.exit(1);
});
