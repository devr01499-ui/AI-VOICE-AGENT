require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Phase 12 (CLAUDE.md §7): security / traffic hardening — production code paths only.
 *
 *  - Rate limits cannot be dodged by sending a new `x-user-id` header per request (P5).
 *  - Outbound fetches to user-supplied URLs re-check the resolved IP when connecting, so a DNS
 *    name that resolves to a private/loopback address is refused (DNS rebinding, P10).
 *  - Production boot reports missing ENCRYPTION_KEY / carrier webhook secret (P9/P12).
 *  - CORS: localhost origins are refused in production; product domains allowed.
 *  - Toll fraud: only Indian numbers (no 1900/1860 premium-rate) unless a country is enabled.
 *  - Tenant isolation: a user cannot place a call with another customer's agent.
 * Run: npm run test:security-hardening   (part of npm run test:security)
 */
const assert = require('assert');
const http = require('http');
const crypto = require('crypto');
const { prisma } = require('../dist/lib/prisma');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`);
  }
}

async function main() {
  console.log('\n--- SECURITY HARDENING (Phase 12) ---');

  await test('rate-limit key ignores a client-sent x-user-id header', async () => {
    const { getRateLimitKey } = require('../dist/middleware/rateLimiter');
    const anon = { ip: '203.0.113.9', headers: { 'x-user-id': 'spoofed-1' } };
    assert.strictEqual(getRateLimitKey(anon), '203.0.113.9');
    assert.strictEqual(getRateLimitKey({ ...anon, headers: { 'x-user-id': 'spoofed-2' } }), '203.0.113.9');
    assert.strictEqual(getRateLimitKey({ ip: '203.0.113.9', userId: 'u-1', headers: {} }), 'user:u-1');
    assert.strictEqual(getRateLimitKey({ ip: '203.0.113.9', auth: { userId: 'u-2' }, headers: {} }), 'user:u-2');
  });

  await test('outbound fetch refuses a host that resolves to loopback at connect time (DNS rebinding)', async () => {
    const { ssrfSafeDispatcher } = require('../dist/utils/ssrfValidator');
    const server = http.createServer((_req, res) => res.end('internal-secret'));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    try {
      // Without the dispatcher the request reaches the local service (proves the test is meaningful).
      const plain = await fetch(`http://localhost:${port}/`);
      assert.strictEqual(await plain.text(), 'internal-secret');
      let blocked = null;
      try {
        await fetch(`http://localhost:${port}/`, { dispatcher: ssrfSafeDispatcher });
      } catch (err) {
        blocked = err;
      }
      assert.ok(blocked, 'fetch through the SSRF dispatcher must fail');
      const code = blocked.cause?.code || blocked.code;
      assert.strictEqual(code, 'SSRF_BLOCKED', `expected SSRF_BLOCKED, got ${code}`);
    } finally {
      server.close();
    }
  });

  await test('every user-URL fetch (webhooks, MCP, tools, KB pages) uses the SSRF dispatcher', async () => {
    const fs = require('fs');
    const path = require('path');
    const files = ['utils/WebhookDispatcher.ts', 'services/McpService.ts', 'runtime/ToolExecutor.ts', 'controllers/KnowledgeBaseController.ts'];
    for (const f of files) {
      const src = fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
      const fetches = (src.match(/await fetch\(/g) || []).length;
      const guarded = (src.match(/dispatcher: ssrfSafeDispatcher/g) || []).length;
      assert.ok(fetches > 0 && guarded >= fetches, `${f}: ${guarded}/${fetches} fetches guarded`);
    }
  });

  await test('production boot reports missing encryption key and carrier webhook secret', async () => {
    const { auditSecretConfiguration } = require('../dist/config/env');
    const none = auditSecretConfiguration({});
    assert.strictEqual(none.length, 2);
    assert.ok(/LEGACY key/.test(none[0]) && /VOBIZ_WEBHOOK_SECRET/.test(none[1]));
    const onlyWebhook = auditSecretConfiguration({ VOBIZ_WEBHOOK_SECRET: 'w' });
    assert.strictEqual(onlyWebhook.length, 1);
    assert.ok(/derived from the carrier webhook secret/.test(onlyWebhook[0]));
    assert.deepStrictEqual(auditSecretConfiguration({ ENCRYPTION_KEY: 'k', VOBIZ_WEBHOOK_SECRET: 'w' }), []);
    assert.deepStrictEqual(auditSecretConfiguration({ ENCRYPTION_KEY: '  ', SIP_ENCRYPTION_KEY: 's' }).length, 1);
  });

  await test('CORS: product domains allowed; localhost refused in production, allowed in development', async () => {
    const { isAllowedCorsOrigin } = require('../dist/config/cors');
    const prod = { nodeEnv: 'production', frontendUrl: 'https://app.example-frontend.com/dashboard' };
    assert.ok(isAllowedCorsOrigin('https://claritiy.com', prod));
    assert.ok(isAllowedCorsOrigin('https://www.claritiy.com', prod));
    assert.ok(isAllowedCorsOrigin('https://admin.claritiy.com', prod));
    assert.ok(isAllowedCorsOrigin('https://app.example-frontend.com', prod), 'FRONTEND_URL origin');
    assert.ok(!isAllowedCorsOrigin('http://localhost:5173', prod));
    assert.ok(!isAllowedCorsOrigin('https://claritiy.com.evil.io', prod));
    assert.ok(!isAllowedCorsOrigin('https://evilclaritiy.com', prod));
    assert.ok(!isAllowedCorsOrigin('http://claritiy.com', prod), 'plain http refused');
    assert.ok(isAllowedCorsOrigin('http://localhost:5173', { nodeEnv: 'development' }));
  });

  await test('Website enquiries: verified sender, reply goes to the visitor, never a fake "sent" in production, size limits', async () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '../src/routes/contact.ts'), 'utf8');
    assert.ok(!src.includes('onboarding@resend.dev'), 'not the Resend sandbox sender (it only delivers to the Resend account owner)');
    assert.ok(src.includes('replyTo: data.email'), 'replies go to the visitor');
    assert.ok(/\.max\(5000/.test(src) && /\.max\(120/.test(src), 'length limits');
    const router = require('../dist/routes/contact').default;
    const handler = router.stack.find((l) => l.route && l.route.path === '/' && l.route.methods.post).route.stack.slice(-1)[0].handle;
    const call = (body) => new Promise((resolve) => {
      const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ statusCode: this.statusCode, body: b }); return this; } };
      handler({ body, headers: {} }, res);
    });
    const savedKey = process.env.RESEND_API_KEY;
    const savedEnv = process.env.NODE_ENV;
    delete process.env.RESEND_API_KEY;
    try {
      process.env.NODE_ENV = 'production';
      const prod = await call({ name: 'Asha', email: 'asha@example.org', message: 'Need a demo' });
      assert.strictEqual(prod.statusCode, 503, 'production without an email key must not claim "sent"');
      process.env.NODE_ENV = 'test';
      assert.strictEqual((await call({ name: 'Asha', email: 'asha@example.org', message: 'x' })).statusCode, 200, 'simulated only in dev/test');
      assert.strictEqual((await call({ name: 'Asha', email: 'asha@example.org', message: 'x'.repeat(5001) })).statusCode, 400, 'oversized message refused');
      assert.strictEqual((await call({ name: 'Asha', email: 'not-an-email', message: 'hi' })).statusCode, 400);
    } finally {
      process.env.NODE_ENV = savedEnv;
      if (savedKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = savedKey;
    }
  });

  await test('Website security headers: no framing by other sites, no type sniffing, no URL leaks, microphone only for our own pages', async () => {
    const fs = require('fs');
    const path = require('path');
    const read = (p) => JSON.parse(fs.readFileSync(path.join(__dirname, '../..', p), 'utf8'));
    const root = read('vercel.json');
    const fe = read('Frontend/vercel.json');
    for (const [name, cfg] of [['vercel.json', root], ['Frontend/vercel.json', fe]]) {
      const all = (cfg.headers || []).find((h) => h.source === '/(.*)');
      assert.ok(all, `${name}: headers for every page`);
      const v = Object.fromEntries(all.headers.map((h) => [h.key, h.value]));
      assert.strictEqual(v['X-Frame-Options'], 'SAMEORIGIN', name);
      assert.strictEqual(v['X-Content-Type-Options'], 'nosniff', name);
      assert.strictEqual(v['Referrer-Policy'], 'strict-origin-when-cross-origin', name);
      assert.ok(/microphone=\(self\)/.test(v['Permissions-Policy']) && /camera=\(\)/.test(v['Permissions-Policy']), name);
      // Security sweep 2026-12-03: a CSP that cannot break checkout or sign-in (no script/connect
      // limits) but stops framing, plugin embeds and <base> hijacking, and forces https.
      assert.strictEqual(v['Content-Security-Policy'], "frame-ancestors 'self'; object-src 'none'; base-uri 'self'; upgrade-insecure-requests", name);
    }
    assert.deepStrictEqual(root.headers, fe.headers, 'both website configs send the same headers');
    const admin = Object.fromEntries(read('Admin/vercel.json').headers.find((h) => h.source === '/(.*)').headers.map((h) => [h.key, h.value]));
    assert.strictEqual(admin['X-Frame-Options'], 'DENY', 'the admin console is never framed');
    assert.ok(/frame-ancestors 'none'/.test(admin['Content-Security-Policy']) && /object-src 'none'/.test(admin['Content-Security-Policy']), 'admin CSP');
  });

  await test('CORS: a refused origin is not logged per request (once a minute per origin is enough); other errors still are', async () => {
    const fs = require('fs');
    const path = require('path');
    const { errorHandler, AppError } = require('../dist/utils/errorHandler');
    const { logger } = require('../dist/utils/logger');
    // Every level is watched: the first fix only silenced warn and sent refusals to error level.
    const warned = [];
    const levels = ['info', 'warn', 'error', 'debug'];
    const orig = Object.fromEntries(levels.map((l) => [l, logger[l]]));
    for (const l of levels) logger[l] = (msg, meta) => warned.push(meta && meta.code);
    const res = { status() { return this; }, json() { return this; } };
    try {
      for (let i = 0; i < 20; i++) errorHandler(new AppError(403, 'CORS_ORIGIN_BLOCKED', 'Cross-Origin Request Blocked by Security Policy'), { headers: {} }, res, () => {});
      assert.strictEqual(warned.filter((c) => c === 'CORS_ORIGIN_BLOCKED').length, 0, 'no per-request log line at any level');
      errorHandler(new AppError(404, 'NOT_FOUND', 'x'), { headers: {} }, res, () => {});
      assert.ok(warned.includes('NOT_FOUND'), 'other operational errors are still logged');
    } finally {
      for (const l of levels) logger[l] = orig[l];
    }
    assert.ok(fs.readFileSync(path.join(__dirname, '../src/index.ts'), 'utf8').includes('< 60_000) return;'), 'the per-origin warning stays rate-limited');
  });

  await test('Broken or over-size request bodies get 400/413, never a logged 500 (log-flood guard)', async () => {
    const express = require('express');
    const { errorHandler } = require('../dist/utils/errorHandler');
    const { logger } = require('../dist/utils/logger');
    const errors = [];
    const origError = logger.error;
    logger.error = (msg) => errors.push(msg);
    const app = express();
    app.use(express.json({ limit: '1kb' }));
    app.post('/x', (req, res) => res.json({ ok: true }));
    app.use(errorHandler);
    const server = app.listen(0);
    const port = server.address().port;
    const post = (body, type = 'application/json', extra = {}) => new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port, path: '/x', method: 'POST', headers: { 'Content-Type': type, ...extra } }, (resp) => {
        let s = ''; resp.on('data', (c) => { s += c; }); resp.on('end', () => resolve({ status: resp.statusCode, body: JSON.parse(s) }));
      });
      r.on('error', reject); r.end(body);
    });
    try {
      const broken = await post('{"a":');
      assert.strictEqual(broken.status, 400, 'broken JSON is the caller\'s fault');
      assert.strictEqual(broken.body.error.code, 'INVALID_JSON');
      const big = await post(JSON.stringify({ a: 'x'.repeat(5000) }));
      assert.strictEqual(big.status, 413, 'an over-size body is refused as too large');
      assert.strictEqual(big.body.error.code, 'PAYLOAD_TOO_LARGE');
      const enc = await post('{}', 'application/json', { 'Content-Encoding': 'bogus' });
      assert.strictEqual(enc.status, 415, 'an unknown encoding is refused');
      const ok = await post('{"a":1}');
      assert.strictEqual(ok.status, 200, 'a good body still works');
      assert.deepStrictEqual(errors, [], 'nothing reaches the error log');
      for (const r of [broken, big, enc]) assert.ok(!JSON.stringify(r.body).includes('at '), 'no stack trace in the answer');
    } finally {
      logger.error = origError;
      server.close();
    }
  });

  await test('Load guard: large bodies capped in flight (per IP and server-wide) before any byte is read; limiter runs before parsing', async () => {
    const express = require('express');
    const fs = require('fs');
    const path = require('path');
    const { createBodyLoadGuard, LARGE_BODY_BYTES } = require('../dist/middleware/bodyLoadGuard');
    const guard = createBodyLoadGuard({ maxInFlight: 2, maxPerIp: 1, exemptPaths: ['/kb'] });
    const app = express();
    app.set('trust proxy', true);
    app.use(guard);
    app.use(express.json({ limit: '10mb' }));
    app.post(['/x', '/kb'], (req, res) => res.json({ size: JSON.stringify(req.body).length }));
    const server = app.listen(0);
    const port = server.address().port;
    const big = Buffer.from(JSON.stringify({ a: 'x'.repeat(LARGE_BODY_BYTES + 1000) }));
    // Opens a POST, sends only the first bytes, and keeps it open until finish() is called.
    const open = (ip, { body = big, chunked = false, url = '/x' } = {}) => {
      let resolveRes;
      const done = new Promise((r) => { resolveRes = r; });
      const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': ip };
      if (!chunked) headers['Content-Length'] = String(body.length);
      const r = http.request({ host: '127.0.0.1', port, path: url, method: 'POST', headers }, (resp) => {
        let s = ''; resp.on('data', (c) => { s += c; }); resp.on('end', () => resolveRes({ status: resp.statusCode, body: s }));
      });
      r.on('error', () => resolveRes({ status: 'socket-closed' }));
      r.write(body.subarray(0, 100));
      return { done, finish: () => { r.end(body.subarray(100)); return done; } };
    };
    const settle = () => new Promise((r) => setTimeout(r, 150));
    try {
      const a = open('1.1.1.1'); await settle();
      assert.strictEqual(guard.inFlight(), 1, 'the first large upload takes a slot');
      const b = open('1.1.1.1');
      assert.strictEqual((await b.done).status, 429, 'a second large upload from the same address is refused at once');
      const c = open('2.2.2.2', { chunked: true }); await settle();
      assert.strictEqual(guard.inFlight(), 2, 'a streamed body of unknown size counts as large');
      const d = open('3.3.3.3');
      assert.strictEqual((await d.done).status, 503, 'server-wide cap reached: refused at once');
      const small = open('3.3.3.3', { body: Buffer.from('{"ok":true}') });
      assert.strictEqual((await small.finish()).status, 200, 'small requests are never held back');
      const kb = open('3.3.3.3', { url: '/kb' });
      assert.strictEqual((await kb.finish()).status, 200, 'the KB upload keeps its own gate');
      assert.strictEqual((await a.finish()).status, 200, 'the admitted upload completes normally');
      assert.strictEqual((await c.finish()).status, 200);
      await settle();
      assert.strictEqual(guard.inFlight(), 0, 'slots are released when uploads finish');
      assert.strictEqual((await open('1.1.1.1').finish()).status, 200, 'the address can upload again');
    } finally {
      server.close();
    }
    // In the real server both guards are mounted before the JSON parser reads anything.
    const src = fs.readFileSync(path.join(__dirname, '../src/index.ts'), 'utf8');
    const parserAt = src.indexOf('defaultJsonParser(req, res, next)');
    const limiterAt = src.indexOf("app.use('/api/v2/', generalApiLimiter)");
    const guardAt = src.indexOf('app.use(createBodyLoadGuard(');
    assert.ok(limiterAt > 0 && limiterAt < parserAt, 'the API limiter runs before body parsing');
    assert.ok(guardAt > 0 && guardAt < parserAt, 'the load guard runs before body parsing');
    assert.strictEqual(src.split("app.use('/api/v2/', generalApiLimiter)").length, 2, 'the limiter is mounted once (no double counting)');
  });

  await test('Customers never receive the carrier sub-account ID (KYC responses send only hasCarrierAccount)', async () => {
    const fs = require('fs');
    const path = require('path');
    const kyc = fs.readFileSync(path.join(__dirname, '../src/routes/kyc.ts'), 'utf8');
    for (const leak of ['subAccountAuthId:', 'subAccountId: sub', 'authId: sub?.authId']) {
      assert.ok(!kyc.includes(leak), `kyc.ts must not send ${leak}`);
    }
    assert.strictEqual((kyc.match(/hasCarrierAccount:/g) || []).length, 3, '/documents, /initiate-session and /status');
    const ui = fs.readFileSync(path.join(__dirname, '../../Frontend/src/app/components/kyc/KycComplianceSettings.tsx'), 'utf8');
    assert.ok(ui.includes('data.hasCarrierAccount') && !ui.includes('subAccountAuthId'), 'the dashboard reads the yes/no field');
  });

  await test('KYC upload: real file type from the bytes; HTML/SVG labelled as PDF refused; 7 MB cap', async () => {
    const { readKycDocument } = require('../dist/utils/kycStorage');
    const { readComplianceDocument } = require('../dist/services/PlivoComplianceService');
    const b64 = (s) => Buffer.from(s, 'latin1').toString('base64');
    const pdf = readKycDocument(`data:image/png;base64,${b64('%PDF-1.7 hello')}`);
    assert.strictEqual(pdf.mimeType, 'application/pdf', 'the declared type is ignored; the bytes decide');
    assert.strictEqual(pdf.ext, 'pdf');
    assert.strictEqual(readKycDocument(b64('\x89PNG\r\n\x1a\n....')).mimeType, 'image/png', 'bare base64 works too');
    assert.strictEqual(readKycDocument(`data:image/jpeg;base64,${b64('\xff\xd8\xff\xe0JFIF')}`).mimeType, 'image/jpeg');
    const refused = (input) => { try { readKycDocument(input); return null; } catch (e) { return e; } };
    for (const evil of [
      `data:application/pdf;base64,${b64('<html><script>alert(1)</script></html>')}`,
      `data:image/png;base64,${b64('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')}`,
      `data:application/pdf;base64,${b64('MZ\x90\x00 an exe')}`,
      '', null, 'data:application/pdf;base64,',
    ]) {
      const e = refused(evil);
      assert.ok(e && e.statusCode === 400 && e.code === 'INVALID_DOCUMENT', `refused with a 400: ${String(evil).slice(0, 40)}`);
    }
    const big = refused(`data:application/pdf;base64,${'A'.repeat(Math.ceil((7 * 1024 * 1024 * 4) / 3) + 100)}`);
    assert.ok(big && big.statusCode === 413, 'over 7 MB is refused before decoding');
    // The compliance upload uses the same byte check.
    assert.throws(() => readComplianceDocument({ name: 'x.pdf', contentBase64: b64('<html></html>') }, 'GST certificate'), /PDF, PNG or JPEG/);
    assert.strictEqual(readComplianceDocument({ name: 'x', contentBase64: b64('%PDF-1.4') }, 'GST certificate').name, 'x.pdf');
  });

  await test('CORS: the browser may read the support reference (X-Request-ID) and Retry-After', async () => {
    // The dashboard runs on another domain: without exposedHeaders the browser hides these response
    // headers, so error dialogs could not show the reference support needs (2026-12-16).
    const src = require('fs').readFileSync(require('path').join(__dirname, '../src/index.ts'), 'utf8');
    const m = src.match(/exposedHeaders: \[([^\]]*)\]/);
    assert.ok(m, 'exposedHeaders set on the CORS middleware');
    assert.ok(/'X-Request-ID'/.test(m[1]), 'X-Request-ID exposed');
    assert.ok(/'Retry-After'/.test(m[1]), 'Retry-After exposed');
  });

  await test('CORS: ADMIN_ORIGIN lists several exact console origins; never a wildcard; PATCH allowed', async () => {
    const { isAllowedCorsOrigin, adminOriginsFrom } = require('../dist/config/cors');
    const cfg = { nodeEnv: 'production', adminOrigin: 'https://claritiy-admin-abc123.vercel.app/ , https://admin.claritiy.com, *.vercel.app, not a url' };
    assert.deepStrictEqual(adminOriginsFrom(cfg.adminOrigin), ['https://claritiy-admin-abc123.vercel.app', 'https://admin.claritiy.com']);
    assert.ok(isAllowedCorsOrigin('https://claritiy-admin-abc123.vercel.app', cfg), 'the console on its Vercel address');
    assert.ok(!isAllowedCorsOrigin('https://someone-else.vercel.app', cfg), 'any other Vercel site refused');
    assert.deepStrictEqual(adminOriginsFrom(''), ['https://admin.claritiy.com'], 'default when unset');
    const src = require('fs').readFileSync(require('path').join(__dirname, '../src/index.ts'), 'utf8');
    assert.ok(/methods: \[[^\]]*'PATCH'/.test(src), 'PATCH in the CORS methods (admin console uses it)');
    assert.ok(src.includes('isAdminOrigin(origin, process.env.ADMIN_ORIGIN)'), 'admin route gate uses the same rule as CORS');
    // Deployment-address pattern for ONE Vercel project (every deploy gets a new address).
    const { isAdminOrigin, adminOriginPatternsFrom } = require('../dist/config/cors');
    const pat = 'https://ai-voice-agent-i23g-*-rohits-projects-50816922.vercel.app, https://ai-voice-agent-i23g.vercel.app';
    assert.ok(isAdminOrigin('https://ai-voice-agent-i23g-m0r1jash8-rohits-projects-50816922.vercel.app', pat), 'any deployment of that project');
    assert.ok(isAdminOrigin('https://ai-voice-agent-i23g.vercel.app', pat), 'its production address');
    assert.ok(isAllowedCorsOrigin('https://ai-voice-agent-i23g-56fnd9dim-rohits-projects-50816922.vercel.app', { nodeEnv: 'production', adminOrigin: pat }));
    assert.ok(!isAdminOrigin('https://ai-voice-agent-i23g-x-attacker-team.vercel.app', pat), 'another team refused');
    assert.ok(!isAdminOrigin('https://ai-voice-agent-i23g-a.b-rohits-projects-50816922.vercel.app', pat), 'star never spans a dot');
    assert.ok(!isAdminOrigin('https://evil.com/ai-voice-agent-i23g-x-rohits-projects-50816922.vercel.app', pat));
    assert.strictEqual(adminOriginPatternsFrom('*.vercel.app, https://*, https://ab*cd.vercel.app, http://abc*def.vercel.app').length, 0, 'no broad patterns, no plain http');
  });

  await test('admin access key never ships in the main-site /admin copy (build_all blanks it and checks the bundle)', async () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../scripts/build_all.js'), 'utf8');
    assert.ok(/ADMIN_BASE: '\/admin\/', VITE_ADMIN_ACCESS_KEY: ''/.test(src), 'key blanked for the main-site admin build');
    assert.ok(src.includes('refusing to publish it'), 'bundle checked for the key');
  });

  await test('toll fraud: Indian numbers allowed, premium-rate and foreign numbers refused by default', async () => {
    const { checkOutboundDestination: chk } = require('../dist/utils/destinationPolicy');
    for (const n of ['+919812345678', '919812345678', '09812345678', '9812345678', '+911123456789', '+918045678901']) {
      assert.ok(chk(n, '').allowed, `${n} should be allowed`);
    }
    for (const n of ['+911900123456', '+911860123456', '01900123456']) {
      const r = chk(n, '');
      assert.ok(!r.allowed && /Premium-rate/.test(r.reason), `${n} premium-rate`);
    }
    for (const n of ['+14155550100', '+442079460958', '+882345678901', '14155550100']) {
      assert.ok(!chk(n, '').allowed, `${n} should be refused`);
    }
    assert.ok(chk('+971501234567', '971').allowed, 'enabled country allowed');
    assert.ok(!chk('+14155550100', '971').allowed, 'other countries still refused');
  });

  await test('a user cannot place a call with another customer\'s agent (tenant isolation)', async () => {
    const { CallService } = require('../dist/services/CallService');
    const { callOrchestrator } = require('../dist/core/orchestrator/CallOrchestrator');
    const original = callOrchestrator.initiateOutboundCall;
    const dialed = [];
    callOrchestrator.initiateOutboundCall = async (phone, agentId, userId) => {
      dialed.push({ phone, agentId, userId });
      return crypto.randomUUID();
    };
    const owner = crypto.randomUUID();
    const attacker = crypto.randomUUID();
    try {
      for (const id of [owner, attacker]) {
        await prisma.user.create({ data: { id, email: `${id}@example.org`, fullName: 'Tenant', passwordHash: 'x', accountType: 'starter', callingBalanceMinutes: 100 } });
        await prisma.vobizSubAccount.create({ data: { userId: id, authId: `SA_${id.slice(0, 8)}`, authToken: 't', kycStatus: 'verified', kycCallsBlocked: false, walletFundedAt: new Date() } });
      }
      const agent = await prisma.agent.create({ data: { userId: owner, name: 'Owner agent', status: 'active', systemPrompt: 'private prompt' } });
      // The attacker is a fully set-up paying customer with their own verified caller ID.
      const attackerNumber = `+9198${Math.floor(10000000 + Math.random() * 89999999)}`;
      await prisma.phoneNumber.create({ data: { userId: attacker, phoneNumber: attackerNumber, status: 'active', kycStatus: 'verified', countryCode: 'IN', type: 'local', telephonyProvider: 'vobiz', monthlyCost: 500, setupFee: 0, currency: 'INR' } });
      let refused = null;
      try {
        await CallService.createCall({ phoneNumber: '+919812345678', agentId: agent.id, userId: attacker, fromPhoneNumber: attackerNumber });
      } catch (err) {
        refused = err;
      }
      assert.ok(refused, 'call with another tenant\'s agent must be refused');
      assert.strictEqual(refused.statusCode, 404, `${refused.statusCode} ${refused.message} ${JSON.stringify(refused.details || '')}`);
      assert.strictEqual(dialed.length, 0, 'nothing may be dialed');
      // Foreign destination is refused before anything else happens.
      let foreign = null;
      try {
        await CallService.createCall({ phoneNumber: '+14155550100', agentId: agent.id, userId: owner });
      } catch (err) {
        foreign = err;
      }
      assert.ok(foreign && /country/.test(JSON.stringify(foreign.details || foreign.message)));
      assert.strictEqual(dialed.length, 0);
      // A number typed the way the Test Call box shows it ("+91 98123 45678") is dialed as E.164;
      // junk is refused with a clear message and never dialed.
      const ownerNumber = `+9197${Math.floor(10000000 + Math.random() * 89999999)}`;
      await prisma.phoneNumber.create({ data: { userId: owner, phoneNumber: ownerNumber, status: 'active', kycStatus: 'verified', countryCode: 'IN', type: 'local', telephonyProvider: 'vobiz', monthlyCost: 500, setupFee: 0, currency: 'INR' } });
      // The dial is stubbed (no call row is written), so only the dialed number matters here.
      await CallService.createCall({ phoneNumber: '+91 98123 45678', agentId: agent.id, userId: owner, fromPhoneNumber: ownerNumber }).catch(() => {});
      assert.strictEqual(dialed.length, 1, 'spaced Indian number is accepted');
      assert.strictEqual(dialed[0].phone, '+919812345678', 'dialed in E.164');
      let junk = null;
      try {
        await CallService.createCall({ phoneNumber: '12ab', agentId: agent.id, userId: owner, fromPhoneNumber: ownerNumber });
      } catch (err) {
        junk = err;
      }
      assert.ok(junk && junk.statusCode === 400, `junk number refused: ${junk && junk.statusCode}`);
      assert.strictEqual(dialed.length, 1, 'junk is never dialed');
    } finally {
      callOrchestrator.initiateOutboundCall = original;
    }
  });

  // ── Route-level tenant isolation (real routers, Supabase auth stubbed: token = user id) ──
  const express = require('express');
  const { supabaseClient } = require('../dist/utils/supabase');
  const originalGetUser = supabaseClient.auth.getUser;
  const emails = new Map();
  supabaseClient.auth.getUser = async (token) => {
    if (!emails.has(token)) return { data: { user: null }, error: { message: 'invalid' } };
    const now = new Date().toISOString();
    return { data: { user: { id: token, email: emails.get(token), email_confirmed_at: now, user_metadata: { email_confirmed_at: now } } }, error: null };
  };
  const newUser = async (accountType = 'starter') => {
    const id = crypto.randomUUID();
    const email = `sec-${id.slice(0, 8)}@claritiy-test.co.in`;
    emails.set(id, email);
    await prisma.user.create({ data: { id, email, fullName: 'Tenant', passwordHash: 'x', accountType, callingBalanceMinutes: 50 } });
    return { id, email };
  };
  const serve = async (mount) => {
    const app = express();
    app.use(express.json());
    mount(app);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = (method, url, token, body) => fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    return { server, call };
  };

  await test('calendar scheduling rules: another customer\'s agent can be neither read nor overwritten', async () => {
    const calendarRouter = require('../dist/routes/calendar').default;
    const owner = await newUser();
    const attacker = await newUser();
    const agent = await prisma.agent.create({ data: { userId: owner.id, name: 'Booking agent', status: 'active' } });
    const { server, call } = await serve((app) => app.use('/api/v2/calendar', calendarRouter));
    try {
      const saved = await call('POST', `/api/v2/calendar/rules/${agent.id}`, owner.id, { instructions: 'Only weekday mornings', maxBookingsPerDay: 4 });
      assert.strictEqual(saved.status, 200, JSON.stringify(saved.body));
      const read = await call('GET', `/api/v2/calendar/rules/${agent.id}`, owner.id);
      assert.strictEqual(read.status, 200);
      assert.strictEqual(read.body.rule.instructions, 'Only weekday mornings');

      const peek = await call('GET', `/api/v2/calendar/rules/${agent.id}`, attacker.id);
      assert.strictEqual(peek.status, 404, 'attacker must not read the rule');
      const overwrite = await call('POST', `/api/v2/calendar/rules/${agent.id}`, attacker.id, { instructions: 'Book everyone at 3am', maxBookingsPerDay: 99 });
      assert.strictEqual(overwrite.status, 404, 'attacker must not overwrite the rule');
      const slots = await call('POST', '/api/v2/calendar/slots', attacker.id, { agentId: agent.id });
      assert.strictEqual(slots.status, 404, 'attacker must not use the rule for slots');
      const rule = await prisma.agentSchedulingRule.findUnique({ where: { agentId: agent.id } });
      assert.strictEqual(rule.instructions, 'Only weekday mornings');
      assert.strictEqual(rule.maxBookingsPerDay, 4);
    } finally {
      server.close();
    }
  });

  await test('numbers: an agent id from another customer is never attached to a purchased number', async () => {
    const { ownedAgentIdOrNull } = require('../dist/utils/agentOwnership');
    const owner = await newUser();
    const other = await newUser();
    const agent = await prisma.agent.create({ data: { userId: owner.id, name: 'Inbound agent', status: 'active' } });
    assert.strictEqual(await ownedAgentIdOrNull(owner.id, agent.id), agent.id);
    assert.strictEqual(await ownedAgentIdOrNull(other.id, agent.id), null);
    assert.strictEqual(await ownedAgentIdOrNull(owner.id, ''), null);
    assert.strictEqual(await ownedAgentIdOrNull(owner.id, crypto.randomUUID()), null);
    const fs = require('fs');
    const path = require('path');
    for (const f of ['services/VobizPhoneNumberService.ts', 'core/telephony/PlivoService.ts']) {
      const src = fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
      assert.ok(/assignedAgentId: await ownedAgentIdOrNull\(/.test(src), `${f} must check agent ownership`);
      assert.ok(!/assignedAgentId: (params\.)?agentId \|\| null/.test(src), `${f} still trusts the request agent id`);
    }
    const inbound = fs.readFileSync(path.join(__dirname, '../src/services/InboundCallService.ts'), 'utf8');
    assert.ok(!/prisma\.agent\.findFirst\(\)/.test(inbound), 'no unscoped "any agent" fallback');
  });

  await test('legal consent: posting someone else\'s email does not mark their account as consented', async () => {
    const userRoutes = require('../dist/routes/user');
    const victim = await newUser();
    const { server, call } = await serve((app) => {
      app.use('/api/v2/user', userRoutes.publicUserRouter);
      app.use('/api/v2/user', userRoutes.default);
    });
    try {
      // Pretend the account was created an hour ago, so a new unlinked record is not signup consent.
      await prisma.user.update({ where: { id: victim.id }, data: { createdAt: new Date(Date.now() - 60 * 60 * 1000), hasConsentedTerms: false } });
      const forged = await call('POST', '/api/v2/user/consent', null, { email: victim.email, termsAndConditions: true, termsOfUse: true });
      assert.strictEqual(forged.status, 200, 'same answer as for anyone (no account enumeration)');
      let u = await prisma.user.findUnique({ where: { id: victim.id } });
      assert.strictEqual(u.hasConsentedTerms, false, 'forged consent must not mark the account');
      const rec = await prisma.userConsent.findFirst({ where: { email: victim.email }, orderBy: { consentedAt: 'desc' } });
      assert.strictEqual(rec.userId, null, 'forged consent stays unlinked');
      const status = await call('GET', '/api/v2/user/consent-status', victim.id);
      assert.strictEqual(status.status, 200);
      assert.strictEqual(status.body.data.hasConsented, false, 'a later unlinked record does not self-heal the flag');

      await new Promise((r) => setTimeout(r, 1600)); // the route paces requests from one IP
      const own = await call('POST', '/api/v2/user/consent', victim.id, { email: victim.email, termsAndConditions: true, termsOfUse: true });
      assert.strictEqual(own.status, 200, JSON.stringify(own.body));
      u = await prisma.user.findUnique({ where: { id: victim.id } });
      assert.strictEqual(u.hasConsentedTerms, true, 'the account holder\'s own consent is recorded');
    } finally {
      server.close();
    }
  });

  await test('alert evaluation aggregates in the database and computes the same metrics', async () => {
    const { AlertEvaluator } = require('../dist/services/AlertEvaluator');
    const u = await newUser();
    const agent = await prisma.agent.create({ data: { userId: u.id, name: 'Alert agent' } });
    const rows = [['completed', 'Positive', 120], ['completed', 'neutral', 60], ['failed', null, 0], ['canceled', null, 0]];
    for (const [status, sentiment, durationSeconds] of rows) {
      await prisma.call.create({ data: { userId: u.id, agentId: agent.id, recipientPhoneNumber: '+919812345678', status, sentiment, durationSeconds } });
    }
    const base = { userId: u.id, name: 'r', evaluationWindowMins: 60, comparator: 'greater_than', thresholdValue: 0 };
    const metric = async (m) => (await AlertEvaluator.evaluateSingleRule({ ...base, metric: m })).metricValue;
    assert.strictEqual(await metric('call_volume'), 4);
    assert.strictEqual(await metric('error_rate'), 50);
    assert.strictEqual(await metric('success_rate'), 50);
    assert.strictEqual(await metric('sentiment_score'), 25);
    // "cost" = billed minutes by the billing rule (audit #149): 120 s = 2 min, 60 s = 1 min, unanswered = 0.
    assert.strictEqual(await metric('cost'), 3);
  });

  supabaseClient.auth.getUser = originalGetUser;

  await test('logs: secrets removed, phone numbers and emails masked, ids kept', async () => {
    const { logger } = require('../dist/utils/logger');
    const lines = [];
    const orig = console.warn;
    console.warn = (line) => lines.push(line);
    try {
      const circular = { a: 1 };
      circular.self = circular;
      logger.warn('test', {
        callId: 'c-123', userId: 'u-1', authorization: 'Bearer abc.def', apiKey: 'AIzaSecret', webhookSecret: 'whsec_x',
        hasSignature: true, recipientPhoneNumber: '+919812345678', from: '+91 98123 45679', to: '2026-11-18',
        email: 'asha.k@example.org', nested: { password: 'p@ss', phone: '9812345670' }, err: new Error('boom'),
      });
      logger.warn('circular', { circular });
    } finally {
      console.warn = orig;
    }
    const out = JSON.parse(lines[0]);
    assert.strictEqual(out.callId, 'c-123');
    assert.strictEqual(out.userId, 'u-1');
    assert.strictEqual(out.authorization, '[REDACTED]');
    assert.strictEqual(out.apiKey, '[REDACTED]');
    assert.strictEqual(out.webhookSecret, '[REDACTED]');
    assert.strictEqual(out.hasSignature, true);
    assert.strictEqual(out.recipientPhoneNumber, '***5678');
    assert.strictEqual(out.from, '***5679');
    assert.strictEqual(out.to, '2026-11-18', 'dates are not phone numbers');
    assert.strictEqual(out.email, 'a***@example.org');
    assert.deepStrictEqual(out.nested, { password: '[REDACTED]', phone: '***5670' });
    assert.strictEqual(out.err.message, 'boom', 'errors are logged with their message (was {})');
    assert.ok(!lines[0].includes('9812345678') && !lines[0].includes('AIzaSecret') && !lines[0].includes('asha.k'));
    assert.ok(lines[1] && lines[1].includes('circular'), 'circular metadata does not throw');
  });

  await test('WebSocket servers cap message size (default would be 100 MB)', async () => {
    const fs = require('fs');
    const path = require('path');
    const limits = require('../dist/config/limits');
    assert.strictEqual(limits.WS_MAX_AUDIO_MESSAGE_BYTES, 1024 * 1024);
    assert.strictEqual(limits.WS_MAX_TRANSCRIPT_MESSAGE_BYTES, 64 * 1024);
    const src = require('fs').readFileSync(require('path').join(__dirname, '../src/index.ts'), 'utf8');
    const servers = src.match(/new WebSocketServer\(\{[\s\S]*?\}\)/g) || [];
    // carrier audio, live transcript, browser tester, website voice chat (feat/website-chatbot)
    assert.strictEqual(servers.length, 4);
    for (const s of servers) assert.ok(/maxPayload: WS_MAX_/.test(s), s);
    // The cap is enforced by the ws library: an oversized message closes the socket with 1009.
    const { WebSocketServer, WebSocket } = require('ws');
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', maxPayload: limits.WS_MAX_AUDIO_MESSAGE_BYTES });
    await new Promise((r) => wss.on('listening', r));
    // Like the production handlers (AudioStreamHandler, SandboxStreamHandler, transcript socket),
    // listen for the per-socket error so an oversized message closes only that socket.
    wss.on('connection', (s) => s.on('error', () => {}));
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${wss.address().port}`);
      await new Promise((r) => ws.on('open', r));
      const code = await new Promise((resolve) => {
        ws.on('close', (c) => resolve(c));
        ws.send(Buffer.alloc(limits.WS_MAX_AUDIO_MESSAGE_BYTES + 1));
      });
      assert.strictEqual(code, 1009);
    } finally {
      wss.close();
    }
  });

  console.log(`\nSECURITY HARDENING: ${passed === total ? 'PASS' : 'FAIL'} — ${passed}/${total} tests passed\n`);
  await prisma.$disconnect().catch(() => {});
  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal error in security hardening tests:', err);
  process.exit(1);
});
