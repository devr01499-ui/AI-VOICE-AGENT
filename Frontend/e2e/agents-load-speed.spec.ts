import { test, expect } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok } from './helpers/dashboard';

/**
 * Dashboard load speed (owner 2026-12-19: "can you make the pages load fast, it's taking some time").
 * Every stubbed request answers after DELAY ms, like production (round trip to the server plus sign-in
 * check and database). The Agents page (first page after sign-in) used to wait for the knowledge-base
 * list before starting its other requests (two round trips), downloaded the last 100 calls only to
 * count them, and asked for the agents list twice. Server side: server/scripts/test_dashboard_load_speed.js.
 */
const DELAY = 400;

test('Agents page: one wave of requests, no call download, one agents request', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  const t0 = Date.now();
  const log: Array<{ path: string; start: number; end: number }> = [];
  await stubBackend(page, {
    '/api/v2/agents?': (route) => ok(route, []),
    '/api/v2/agents/me/profile': (route) => ok(route, { plan: 'starter' }),
    '/api/v2/agents': (route) => ok(route, [{ id: 'a1', name: 'Front desk', agentType: 'prompt', status: 'active', callCount: 105, updatedAt: '2026-12-19T05:00:00Z' }]),
  });
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, async (route) => {
    const url = route.request().url();
    if (!url.includes('/api/')) return route.fallback();
    const entry = { path: url.replace(/^https?:\/\/[^/]+/, ''), start: Date.now() - t0, end: 0 };
    log.push(entry);
    await new Promise((r) => setTimeout(r, DELAY));
    entry.end = Date.now() - t0;
    return route.fallback();
  });

  await page.goto('/dashboard');
  await expect(page.getByText('Front desk').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');

  const pagePaths = ['/api/v2/knowledge-base', '/api/v2/agents', '/api/v2/numbers'];
  const starts = pagePaths.map((p) => {
    const hit = log.find((l) => l.path.split('?')[0] === p);
    expect(hit, `${p} requested`).toBeTruthy();
    return hit!.start;
  });
  // All three start together: none waits for another to answer.
  expect(Math.max(...starts) - Math.min(...starts), JSON.stringify(log)).toBeLessThan(DELAY / 2);
  expect(log.filter((l) => l.path.startsWith('/api/v2/calls')), 'the Agents page downloads no calls').toHaveLength(0);
  expect(log.filter((l) => l.path.split('?')[0] === '/api/v2/agents'), 'one agents request, shared').toHaveLength(1);
  // Every request on this page has answered within about one round trip of the first one.
  const first = Math.min(...log.map((l) => l.start));
  const last = Math.max(...log.map((l) => l.end));
  console.log(`Agents page: ${log.length} requests, all answered ${last - first} ms after the first started (each takes ${DELAY} ms)`);
  expect(last - first, JSON.stringify(log)).toBeLessThan(DELAY * 2);
});
