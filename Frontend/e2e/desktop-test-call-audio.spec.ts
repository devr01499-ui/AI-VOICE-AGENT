import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok } from './helpers/dashboard';

/**
 * Owner report 2026-12-06 (a friend tried the dashboard test call): "can't hear properly what the
 * user is saying, can't understand while interrupting". Two browser-side causes, both checked here
 * through the real editor code (Chromium's fake microphone; only the sandbox socket is replaced):
 *  - the microphone was sent in 8 ms fragments (256 bytes); Gemini Live works on steady 20-100 ms
 *    blocks. Now 40 ms blocks: 640 samples = 1280 bytes of 16 kHz PCM16.
 *  - when Google said "the caller interrupted", the queued agent audio kept playing, so the agent
 *    talked over the caller. Now every queued piece stops at once.
 */
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

const AGENT = {
  id: '77777777-1111-4222-8333-555555555555', name: 'Clinic Receptionist', description: null, agentType: 'prompt', type: 'prompt',
  status: 'active', version: 1, workspaceId: null, model: null, voiceName: null, temperature: 0.7,
  systemPrompt: 'You are the receptionist of a dental clinic.', flowGraph: null, agentConfig: '{}', languageMode: 'auto',
  direction: 'inbound', industry: 'other', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

async function fakeSandboxSocket(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as any;
    w.__sent = [];
    w.__audioStarts = 0;
    w.__audioStops = 0;
    const proto = AudioBufferSourceNode.prototype;
    const start = proto.start;
    const stop = proto.stop;
    proto.start = function (...args: any[]) { w.__audioStarts++; return (start as any).apply(this, args); };
    proto.stop = function (...args: any[]) { w.__audioStops++; return (stop as any).apply(this, args); };
    const Real = window.WebSocket;
    class FakeSandbox {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
      readyState = 0; url: string;
      onopen: ((e: any) => void) | null = null; onmessage: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null; onclose: ((e: any) => void) | null = null;
      constructor(url: string) {
        this.url = url;
        w.__sandbox = this;
        // Like a real socket: a connection that was already closed never opens afterwards.
        setTimeout(() => { if (this.readyState !== 0) return; this.readyState = 1; this.onopen?.({}); }, 20);
      }
      send(data: string) { w.__sent.push(JSON.parse(data)); }
      close() { this.readyState = 3; this.onclose?.({}); }
      addEventListener() {} removeEventListener() {}
    }
    w.__serverSays = (msg: unknown) => w.__sandbox?.onmessage?.({ data: JSON.stringify(msg) });
    w.__serverCloses = (code: number, reason: string) => { const s = w.__sandbox; if (!s) return; s.readyState = 3; s.onclose?.({ code, reason }); };
    w.WebSocket = new Proxy(Real, {
      construct(target, args: any[]) {
        return String(args[0]).includes('/api/v2/sandbox/test-stream') ? new FakeSandbox(args[0]) : new (target as any)(...args);
      },
    });
  });
}

/** Half a second of quiet 24 kHz PCM16 speech from the "agent", base64. */
const AGENT_AUDIO = Buffer.alloc(24_000).toString('base64');

test('desktop test call: 40 ms microphone blocks, and an interruption silences the agent at once', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await fakeSandboxSocket(page);
  await stubBackend(page, {
    [`/api/v2/agents/${AGENT.id}`]: (route) => ok(route, AGENT),
    '/api/v2/agents': (route) => ok(route, [AGENT]),
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Edit Studio' }).click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Run Test', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Test Call' })).toBeVisible();

  // Microphone: steady 40 ms blocks of 16 kHz PCM16.
  await expect.poll(() => page.evaluate(() => (window as any).__sent.length), { timeout: 15_000 }).toBeGreaterThan(10);
  const sizes: number[] = await page.evaluate(() => (window as any).__sent.map((m: any) => (m.event === 'audio' ? atob(m.data).length : -1)));
  expect(new Set(sizes)).toEqual(new Set([1280]));

  // The agent starts a long answer: three pieces queued, none stopped.
  await page.evaluate((data) => { for (let i = 0; i < 3; i++) (window as any).__serverSays({ event: 'audio', data }); }, AGENT_AUDIO);
  await page.evaluate(() => (window as any).__serverSays({ event: 'transcript', text: 'Hello, thank you for calling', isUser: false }));
  expect(await page.evaluate(() => (window as any).__audioStarts)).toBe(3);
  expect(await page.evaluate(() => (window as any).__audioStops)).toBe(0);

  // The caller talks over it: everything queued stops immediately.
  await page.evaluate(() => (window as any).__serverSays({ event: 'interrupted' }));
  expect(await page.evaluate(() => (window as any).__audioStops)).toBe(3);
  await expect(page.getByText('Hello, thank you for calling [interrupted]')).toBeVisible();
  await page.screenshot({ path: 'test-results/desktop-test-call-interrupted-1440.png' });

  await page.getByRole('button', { name: 'End Test Call' }).click();
  await expect(page.getByRole('button', { name: 'Run Test', exact: true })).toBeVisible();
});

/**
 * Owner report 2026-12-06 (recruiter test call): the closing goodbye was spoken twice and the call
 * never ended. Now the server sends "call_ended" when the agent ends the call: the microphone stops
 * at once, the goodbye already queued plays to the end (not cut), then the test call hangs up.
 */
test('desktop test call: when the agent ends the call, the mic stops and the call hangs up after the goodbye', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await fakeSandboxSocket(page);
  await stubBackend(page, {
    [`/api/v2/agents/${AGENT.id}`]: (route) => ok(route, AGENT),
    '/api/v2/agents': (route) => ok(route, [AGENT]),
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Edit Studio' }).click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Run Test', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Test Call' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__sent.length), { timeout: 15_000 }).toBeGreaterThan(5);

  // The goodbye (two pieces, one second) is queued, then the agent ends the call.
  await page.evaluate((data) => { for (let i = 0; i < 2; i++) (window as any).__serverSays({ event: 'audio', data }); }, AGENT_AUDIO);
  await page.evaluate(() => (window as any).__serverSays({ event: 'transcript', text: 'Thank you for your time, goodbye.', isUser: false, isFinal: true }));
  await page.evaluate(() => (window as any).__serverSays({ event: 'call_ended', reason: 'completed' }));

  // Microphone: nothing more is sent after the call ended.
  const sentAtEnd: number = await page.evaluate(() => (window as any).__sent.length);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => (window as any).__sent.length)).toBe(sentAtEnd);

  // The goodbye is not cut off, and the call hangs up by itself once it has played.
  await expect(page.getByRole('button', { name: 'Run Test', exact: true })).toBeVisible({ timeout: 10_000 });
  expect(await page.evaluate(() => (window as any).__audioStops)).toBe(0);
  await expect(page.getByText('Thank you for your time, goodbye.')).toBeVisible();
  await page.screenshot({ path: 'test-results/desktop-test-call-agent-ended-1440.png' });
});

/**
 * Live client 2026-12-16: she pressed Run Test, then left the editor, and the agent kept talking
 * "out of nowhere": nothing closed the test call when the editor closed, so the socket, the
 * microphone and the speaker stayed on. Leaving the editor must hang up.
 */
test('desktop test call: leaving the editor hangs up the test call and turns the microphone off', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await fakeSandboxSocket(page);
  await stubBackend(page, {
    [`/api/v2/agents/${AGENT.id}`]: (route) => ok(route, AGENT),
    '/api/v2/agents': (route) => ok(route, [AGENT]),
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Edit Studio' }).click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Run Test', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Test Call' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__sent.length), { timeout: 15_000 }).toBeGreaterThan(5);

  await page.getByRole('button', { name: 'Back to dashboard' }).click();
  const leave = page.getByRole('button', { name: /leave|discard/i });
  if (await leave.isVisible().catch(() => false)) await leave.click();
  await expect(page.getByRole('button', { name: 'End Test Call' })).toHaveCount(0);

  // The socket is closed and nothing more is sent from the microphone.
  await expect.poll(() => page.evaluate(() => (window as any).__sandbox?.readyState), { timeout: 5_000 }).toBe(3);
  const sentAfterLeave: number = await page.evaluate(() => (window as any).__sent.length);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as any).__sent.length)).toBe(sentAfterLeave);
  // Agent audio arriving late is not played on another page.
  const startsBefore: number = await page.evaluate(() => (window as any).__audioStarts);
  await page.evaluate((data) => (window as any).__serverSays({ event: 'audio', data }), AGENT_AUDIO);
  expect(await page.evaluate(() => (window as any).__audioStarts)).toBe(startsBefore);
});

/**
 * Live client 2026-12-15 ("run test error"): an account with no plan and no minutes pressed Run Test.
 * The server refuses with {event:'error', error:'Subscription required: ...'} then closes 4403; the page
 * read only `message`, so the reason was dropped and the client never learned a plan was needed.
 */
const NO_PLAN_TEXT = 'Run Test needs an active plan or calling minutes.';

test('desktop test call: an account without a plan is told why Run Test was refused', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await fakeSandboxSocket(page);
  await stubBackend(page, {
    [`/api/v2/agents/${AGENT.id}`]: (route) => ok(route, AGENT),
    '/api/v2/agents': (route) => ok(route, [AGENT]),
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Edit Studio' }).click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Run Test', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Test Call' })).toBeVisible();

  // Exactly what production sends today (SandboxStreamHandler entitlement gate).
  await page.evaluate(() => {
    (window as any).__serverSays({ event: 'error', error: 'Subscription required: You need an active plan, calling minutes, or a configured Gemini API key to use the live audio sandbox.' });
    (window as any).__serverCloses(4403, 'Subscription or Gemini API key required');
  });
  await expect(page.getByText(NO_PLAN_TEXT)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run Test', exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/desktop-test-call-no-plan-1440.png' });

  // A refusal that arrives only as the close code still explains itself.
  await page.getByRole('button', { name: 'Run Test', exact: true }).click();
  await expect(page.getByText(NO_PLAN_TEXT)).toHaveCount(0);
  // The server can only refuse a connection that exists: wait for the new socket (no race with the old one).
  await expect(page.getByRole('button', { name: 'End Test Call' })).toBeVisible();
  // ...and that it is open: the server sends 4403 on an open connection. Closing it before the open
  // event used to let a late open undo the refusal (flaky about 1 run in 3, 2026-12-18).
  await expect.poll(() => page.evaluate(() => (window as any).__sandbox?.readyState)).toBe(1);
  await page.evaluate(() => (window as any).__serverCloses(4403, 'Subscription or Gemini API key required'));
  await expect(page.getByText(NO_PLAN_TEXT)).toBeVisible();

  // An expired sign-in is described as such, not as raw server text.
  await page.getByRole('button', { name: 'Run Test', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Test Call' })).toBeVisible();
  await page.evaluate(() => (window as any).__serverSays({ event: 'error', message: 'Invalid or expired authentication token' }));
  await expect(page.getByText('Your session has expired. Please sign in again.')).toBeVisible();
});

/**
 * 2026-12-18, found while making the suite green: when the server refused a test call while the browser
 * was still opening the microphone, the page showed "Microphone permission denied" instead of the plan
 * message (about 1 run in 2), and a microphone that finished opening after the refusal stayed on.
 * Here the browser takes 600 ms to open the microphone, so the refusal always lands in that window.
 */
test('desktop test call: a refusal while the microphone opens shows the plan message and leaves the microphone off', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await fakeSandboxSocket(page);
  await page.addInitScript(() => {
    const w = window as any;
    w.__micStreams = [];
    const md = navigator.mediaDevices;
    const real = md.getUserMedia.bind(md);
    md.getUserMedia = async (c?: MediaStreamConstraints) => {
      const s = await real(c);
      w.__micStreams.push(s);
      await new Promise((r) => setTimeout(r, 600));
      return s;
    };
  });
  await stubBackend(page, {
    [`/api/v2/agents/${AGENT.id}`]: (route) => ok(route, AGENT),
    '/api/v2/agents': (route) => ok(route, [AGENT]),
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Edit Studio' }).click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Run Test', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__sandbox?.readyState)).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as any).__micStreams.length)).toBe(1); // the browser is opening the microphone
  await page.evaluate(() => (window as any).__serverCloses(4403, 'Subscription or Gemini API key required'));
  await page.waitForTimeout(1200); // past the moment the microphone finishes opening
  await expect(page.getByText(NO_PLAN_TEXT)).toBeVisible();
  await expect(page.getByText('Microphone permission denied or audio device failure.')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__micStreams.flatMap((s: MediaStream) => s.getTracks().map((t) => t.readyState)))).toEqual(['ended']);
  await expect(page.getByRole('button', { name: 'Run Test', exact: true })).toBeVisible();
});
