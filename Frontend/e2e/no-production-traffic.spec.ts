import { test, expect } from '@playwright/test';

/**
 * Local browser tests must never reach the production backend (production log 2026-12-12 showed a
 * test's live-transcript WebSocket and CORS-refused requests from http://localhost:5173).
 * Nothing is stubbed here on purpose: every request and WebSocket the app opens is recorded.
 */
const PRODUCTION = /onrender\.com|claritiy\.com\/api/i;

for (const path of ['/', '/pricing', '/login', '/dashboard']) {
  test(`no request or WebSocket from ${path} reaches the production backend`, async ({ page }) => {
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    page.on('websocket', (ws) => urls.push(ws.url()));
    await page.goto(path);
    await page.waitForTimeout(3_000);
    const apiCalls = urls.filter((u) => u.includes('/api/v2/'));
    expect(apiCalls.length, 'the app made API calls (so the check is meaningful)').toBeGreaterThan(0);
    expect(urls.filter((u) => PRODUCTION.test(u)), 'requests to production').toEqual([]);
    expect(apiCalls.every((u) => u.startsWith('https://api.e2e.invalid/')), `API calls go to the test address: ${apiCalls.join(', ')}`).toBe(true);
  });
}
