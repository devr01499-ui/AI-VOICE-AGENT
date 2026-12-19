import { test, expect } from '@playwright/test';
import path from 'path';
import { loginAsTestUser, stubBackend, json } from './helpers/dashboard';

/**
 * U5 (docs/COMPETITOR_GAP_BOLNA.md 9.3) — Call History reads at a glance:
 *  - time on one line ("20 Nov, 6:53 pm") and duration as talk time plus billed minutes ("1:35 · 2 min")
 *  - a copyable call ID
 *  - a KPI strip (calls, billed minutes, average call, connect rate) from the server's totals
 *  - a rows-per-page control that is remembered
 */

function call(i: number, extra: Record<string, unknown> = {}) {
  return {
    id: `aaaaaaaa-bbbb-4ccc-8ddd-${String(i).padStart(12, '0')}`,
    recipientPhoneNumber: `+9198000000${String(i).padStart(2, '0')}`,
    status: 'completed', callDirection: 'outbound', durationSeconds: 95, billedMinutes: 2,
    createdAt: new Date(Date.now() - i * 60000).toISOString(), agentName: 'Clinic Booker', ...extra,
  };
}

const PROOF = path.resolve(process.cwd(), '../docs/proof/call-history');
const SUMMARY = { calls: 1234, connected: 1000, connectRatePct: 81.0, billedMinutes: 2345, talkSeconds: 95000, averageSeconds: 95 };

async function open(page: import('@playwright/test').Page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await loginAsTestUser(page);
  const all = Array.from({ length: 30 }, (_, i) => call(i + 1));
  const seen: string[] = [];
  await stubBackend(page, {
    '/api/v2/calls': (route) => {
      const u = new URL(route.request().url());
      if (u.pathname !== '/api/v2/calls') return json(route, 200, { success: true, data: [] });
      seen.push(u.search);
      const wantSummary = u.searchParams.get('summary') === '1';
      return json(route, 200, {
        success: true,
        data: all,
        pagination: { total: all.length, hasMore: false },
        ...(wantSummary ? { summary: SUMMARY } : {}),
      });
    },
  });
  await page.goto('/dashboard/calls');
  await expect(page.getByTestId('calls-paging')).toBeVisible({ timeout: 30_000 });
  return seen;
}

test('U5 KPI strip shows the server totals for the whole list', async ({ page }) => {
  const seen = await open(page);
  expect(seen.some((s) => s.includes('summary=1'))).toBe(true);
  await expect(page.getByTestId('calls-kpi-calls')).toContainText('1,234');
  await expect(page.getByTestId('calls-kpi-calls')).toContainText('1,000 connected');
  await expect(page.getByTestId('calls-kpi-billed-minutes')).toContainText('2,345');
  await expect(page.getByTestId('calls-kpi-average-call')).toContainText('1:35');
  await expect(page.getByTestId('calls-kpi-connect-rate')).toContainText('81%');
  await page.screenshot({ path: path.join(PROOF, 'u5-desktop-1440.png') });
});

test('U5 time and duration fit on one line each, in plain words', async ({ page }) => {
  await open(page);
  const row = page.locator('table tbody tr').first();
  await expect(row).toContainText('1:35 · 2 min');
  const cells = row.locator('td');
  // Time cell: "19 Dec, 6:53 pm" style, no year for this year, and no wrapping.
  const timeCell = cells.nth(9);
  await expect(timeCell).toHaveText(/^\d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2} (am|pm)$/);
  for (const c of [timeCell, cells.nth(5)]) {
    // Count the text's own line boxes (the cell itself is as tall as the row).
    const lines = await c.evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return new Set(Array.from(r.getClientRects()).filter((b) => b.width > 0).map((b) => Math.round(b.top))).size;
    });
    expect(lines).toBeLessThanOrEqual(1);
  }
});

test('U5 the call ID copies to the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page);
  const btn = page.getByTestId('copy-call-id').first();
  await expect(btn).toContainText('aaaaaaaa');
  await btn.click();
  await expect(page.getByText('Call ID copied.')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe('aaaaaaaa-bbbb-4ccc-8ddd-000000000001');
});

test('U5 rows per page: 25 shows 25 rows and is remembered after reload', async ({ page }) => {
  await open(page);
  await expect(page.locator('table tbody tr')).toHaveCount(10);
  await expect(page.getByTestId('calls-paging')).toContainText('Showing Page 1 of 3');
  await page.getByTestId('calls-page-size').selectOption('25');
  await expect(page.locator('table tbody tr')).toHaveCount(25);
  await expect(page.getByTestId('calls-paging')).toContainText('Showing Page 1 of 2');
  await page.reload();
  await expect(page.getByTestId('calls-page-size')).toHaveValue('25', { timeout: 30_000 });
  await expect(page.locator('table tbody tr')).toHaveCount(25);
});

test('U5 phone: KPI strip and cards fit the screen', async ({ page }) => {
  await open(page, 390, 844);
  await expect(page.getByTestId('calls-kpis')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await expect(page.getByText('Talk · Billed', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: path.join(PROOF, 'u5-phone-390.png') });
});
