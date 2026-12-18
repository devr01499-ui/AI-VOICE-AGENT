require('./lib/testDbGuard.cjs'); // MUST stay first (convention; this test touches no database)
/**
 * Free-plan keep-alive (owner request 2026-12-18): the server pings its own public /live every
 * 5 minutes so Render never idles it (Render idles a free service after 15 minutes without inbound
 * traffic). Production code: dist/services/KeepAliveService, against a local HTTP server.
 * Run: npm run test:keep-alive   (part of npm run test:security)
 */
const assert = require('assert');
const http = require('http');

let total = 0;
let passed = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ FAIL: ${name}\n    ${err.stack || err.message}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log('\n--- KEEP-ALIVE ---');
  const ka = require('../dist/services/KeepAliveService');

  let hits = 0;
  let answer = 200;
  const server = http.createServer((req, res) => {
    if (req.url === '/live') hits++;
    res.statusCode = answer;
    res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    await test('K1 the address comes from Render by itself (RENDER_EXTERNAL_URL + /live)', async () => {
      assert.strictEqual(ka.resolveKeepAliveUrl({ RENDER_EXTERNAL_URL: 'https://api-x.onrender.com/' }), 'https://api-x.onrender.com/live');
    });

    await test('K2 KEEP_ALIVE_URL overrides it', async () => {
      assert.strictEqual(ka.resolveKeepAliveUrl({ KEEP_ALIVE_URL: 'https://api.example.com/healthz', RENDER_EXTERNAL_URL: 'https://api-x.onrender.com' }), 'https://api.example.com/healthz');
    });

    await test('K3 it does not run when switched off, in tests, without an address, or with a bad address', async () => {
      assert.strictEqual(ka.resolveKeepAliveUrl({ KEEP_ALIVE: 'off', RENDER_EXTERNAL_URL: 'https://api-x.onrender.com' }), null);
      assert.strictEqual(ka.resolveKeepAliveUrl({ KEEP_ALIVE: 'OFF', RENDER_EXTERNAL_URL: 'https://api-x.onrender.com' }), null);
      assert.strictEqual(ka.resolveKeepAliveUrl({ NODE_ENV: 'test', RENDER_EXTERNAL_URL: 'https://api-x.onrender.com' }), null);
      assert.strictEqual(ka.resolveKeepAliveUrl({}), null);
      assert.strictEqual(ka.resolveKeepAliveUrl({ KEEP_ALIVE_URL: 'ftp://api.example.com/live' }), null);
      assert.strictEqual(ka.resolveKeepAliveUrl({ KEEP_ALIVE_URL: 'not a url' }), null);
    });

    await test('K4 a ping reports success, failure and an unreachable server without throwing', async () => {
      answer = 200;
      assert.strictEqual(await ka.pingOnce(`${base}/live`), true);
      answer = 503;
      assert.strictEqual(await ka.pingOnce(`${base}/live`), false);
      answer = 200;
      assert.strictEqual(await ka.pingOnce('http://127.0.0.1:1/live'), false);
    });

    await test('K5 it pings again and again, starts once, and stops', async () => {
      hits = 0;
      const url = ka.startKeepAlive({ env: { RENDER_EXTERNAL_URL: base }, intervalMs: 40 });
      assert.strictEqual(url, `${base}/live`);
      assert.strictEqual(ka.startKeepAlive({ env: { RENDER_EXTERNAL_URL: base }, intervalMs: 40 }), null, 'a second start is ignored');
      await sleep(260);
      ka.stopKeepAlive();
      const afterStop = hits;
      assert.ok(afterStop >= 3, `pinged repeatedly (got ${afterStop})`);
      await sleep(150);
      assert.ok(hits <= afterStop + 1, 'no pings after stop');
    });

    await test('K6 the interval is well inside Render\'s 15 idle minutes', async () => {
      assert.ok(ka.KEEP_ALIVE_INTERVAL_MS <= 10 * 60 * 1000 && ka.KEEP_ALIVE_INTERVAL_MS >= 60 * 1000, String(ka.KEEP_ALIVE_INTERVAL_MS));
    });
  } finally {
    ka.stopKeepAlive();
    server.close();
  }

  console.log(`\n${passed}/${total} passed`);
  if (passed !== total) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
