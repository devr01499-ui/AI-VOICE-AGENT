import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok } from './helpers/dashboard';

/**
 * Owner request 2026-12-19: Run Test also works on the free plan, for 30 minutes in total, shared with
 * test calls on a number the customer connects; after that a plan is needed. The server grants and
 * meters the minutes (FreeTestMinutesService, SandboxStreamHandler); the editor only shows what is
 * left and explains the server's answers. Real editor code; only the backend and the sandbox socket
 * are replaced.
 */
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

const AGENT = {
  id: '88888888-1111-4222-8333-555555555555', name: 'Salon Booking', description: null, agentType: 'prompt', type: 'prompt',
  status: 'active', version: 1, workspaceId: null, model: null, voiceName: null, temperature: 0.7,
  systemPrompt: 'You book appointments for a hair salon.', flowGraph: null, agentConfig: '{}', languageMode: 'auto',
  direction: 'inbound', industry: 'other', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

const FREE_PROFILE = { id: 'u', email: 'owner@example.org', accountType: 'free', callingBalanceMinutes: 30, hasPaidPlan: false, freeTest: { totalSeconds: 1800, secondsLeft: 1800 } };
const USED_TEXT = 'Your 30 free test minutes are used up. Buy a plan to keep testing and calling.';
const ONE_AT_A_TIME_TEXT = 'A free test is already running for this account. End it first, then start a new one.';

async function fakeSandboxSocket(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as any;
    const Real = window.WebSocket;
    class FakeSandbox {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
      readyState = 0; url: string;
      onopen: ((e: any) => void) | null = null; onmessage: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null; onclose: ((e: any) => void) | null = null;
      constructor(url: string) {
        this.url = url;
        w.__sandbox = this;
        setTimeout(() => { if (this.readyState !== 0) return; this.readyState = 1; this.onopen?.({}); }, 20);
      }
      send() {}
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

async function openEditor(page: Page, profile: Record<string, unknown>, width = 1440, height = 900): Promise<string[]> {
  await page.setViewportSize({ width, height });
  await loginAsTestUser(page);
  await fakeSandboxSocket(page);
  const profileCalls: string[] = [];
  await stubBackend(page, {
    '/api/v2/agents/me/profile': (route) => { profileCalls.push(route.request().url()); return ok(route, profile); },
    [`/api/v2/agents/${AGENT.id}`]: (route) => ok(route, AGENT),
    '/api/v2/agents': (route) => ok(route, [AGENT]),
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Edit Studio' }).click({ timeout: 30_000 });
  // On a phone the editor shows one step at a time: open the test step.
  if (width < 768) await page.getByRole('button', { name: '3. Test Audio & LLM' }).click();
  await expect(page.getByRole('button', { name: 'Run Test', exact: true })).toBeVisible();
  return profileCalls;
}

async function startTest(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Run Test', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Test Call' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__sandbox?.readyState)).toBe(1);
}

test('free plan: the editor shows the free test minutes left next to Run Test', async ({ page }) => {
  await openEditor(page, FREE_PROFILE);
  const line = page.getByTestId('free-test-minutes');
  await expect(line).toHaveText('Free plan: 30 of 30 free test minutes left, for Run Test here and test calls on a number you connect.');
  await page.screenshot({ path: '../docs/proof/free-test-minutes/editor-free-plan-1440.png' });
});

test('free plan, mobile: the minutes line fits the screen', async ({ page }) => {
  await openEditor(page, { ...FREE_PROFILE, freeTest: { totalSeconds: 1800, secondsLeft: 1290 } }, 390, 844);
  const line = page.getByTestId('free-test-minutes');
  await line.scrollIntoViewIfNeeded();
  await expect(line).toContainText('21 of 30 free test minutes left');
  const box = await line.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 390).toBeTruthy();
  await page.screenshot({ path: '../docs/proof/free-test-minutes/editor-free-plan-390.png' });
});

test('paid plan: no free test line', async ({ page }) => {
  await openEditor(page, { id: 'u', email: 'owner@example.org', accountType: 'developer', callingBalanceMinutes: 500, hasPaidPlan: true, freeTest: null });
  await expect(page.getByTestId('free-test-minutes')).toHaveCount(0);
});

test('free test minutes used up: the server refusal is explained, also when only the close code arrives', async ({ page }) => {
  await openEditor(page, { ...FREE_PROFILE, freeTest: { totalSeconds: 1800, secondsLeft: 0 } });
  await expect(page.getByTestId('free-test-minutes')).toContainText('0 of 30 free test minutes left');
  await startTest(page);
  await page.evaluate((t) => {
    (window as any).__serverSays({ event: 'error', error: t, message: t });
    (window as any).__serverCloses(4402, 'Free test minutes used up');
  }, USED_TEXT);
  await expect(page.getByText(USED_TEXT)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run Test', exact: true })).toBeVisible();
  await page.screenshot({ path: '../docs/proof/free-test-minutes/editor-minutes-used-1440.png' });

  await startTest(page);
  await expect(page.getByText(USED_TEXT)).toHaveCount(0);
  await page.evaluate(() => (window as any).__serverCloses(4402, 'Free test minutes used up'));
  await expect(page.getByText(USED_TEXT)).toBeVisible();
});

test('a second free test at the same time is refused with a clear reason', async ({ page }) => {
  await openEditor(page, FREE_PROFILE);
  await startTest(page);
  await page.evaluate(() => (window as any).__serverCloses(4409, 'One free test at a time'));
  await expect(page.getByText(ONE_AT_A_TIME_TEXT)).toBeVisible();
});

test('after a free test ends, the editor reads the balance again', async ({ page }) => {
  const calls = await openEditor(page, FREE_PROFILE);
  const before = calls.length;
  await startTest(page);
  await page.getByRole('button', { name: 'End Test Call' }).click();
  await expect.poll(() => calls.length, { timeout: 10_000 }).toBeGreaterThan(before);
});
