import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { loginAsTestUser, stubBackend, ok } from './helpers/dashboard';

/**
 * U4 (docs/COMPETITOR_GAP_BOLNA.md 9.3): minutes left and "Add minutes" in the top bar of every
 * dashboard page. Before, minutes were only in Billing and Settings. The number is the server's
 * balance (profile.callingBalanceMinutes); it is re-read when the user changes page (at most every 15 s).
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/topbar-minutes');

async function open(page: Page, balance: { minutes: number }, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await loginAsTestUser(page);
  const seen = await stubBackend(page, {
    '/api/v2/agents/me/profile': (route) => ok(route, { id: 'u', accountType: 'startup', hasPaidPlan: true, callingBalanceMinutes: balance.minutes }),
  });
  return seen;
}

test('every page shows minutes left; "Add minutes" opens Billing', async ({ page }) => {
  await open(page, { minutes: 1234.6 });
  await page.goto('/dashboard');
  const chip = page.getByTestId('topbar-minutes');
  await expect(chip).toContainText('1,234', { timeout: 30_000 });
  await expect(chip).toContainText('minutes left');
  await page.screenshot({ path: path.join(PROOF, 'agents-1440.png') });
  for (const nav of ['nav-calls', 'nav-batch', 'nav-analytics', 'nav-settings']) {
    await page.locator(`[data-tour="${nav}"]`).click();
    await expect(page.getByTestId('topbar-minutes-value')).toHaveText('1,234');
  }
  await page.getByTestId('topbar-add-minutes').click();
  await expect(page.locator('[data-tour="nav-billing"]')).toHaveClass(/nm-pressed/);
});

test('a low balance (under 100 minutes) is amber', async ({ page }) => {
  const balance = { minutes: 42 };
  await open(page, balance);
  await page.goto('/dashboard');
  const chip = page.getByTestId('topbar-minutes').getByRole('button').first();
  await expect(page.getByTestId('topbar-minutes-value')).toHaveText('42', { timeout: 30_000 });
  await expect(chip).toHaveClass(/amber/);
});

test('an empty balance is red and says 0', async ({ page }) => {
  await open(page, { minutes: 0 });
  await page.goto('/dashboard');
  await expect(page.getByTestId('topbar-minutes-value')).toHaveText('0', { timeout: 30_000 });
  await expect(page.getByTestId('topbar-minutes').getByRole('button').first()).toHaveClass(/rose/);
});

test('the balance is read again after a call when the user changes page', async ({ page }) => {
  const balance = { minutes: 300 };
  await page.clock.install();
  const seen = await open(page, balance);
  await page.goto('/dashboard');
  await expect(page.getByTestId('topbar-minutes-value')).toHaveText('300', { timeout: 30_000 });
  balance.minutes = 297; // a 3-minute call was billed on the server
  await page.clock.fastForward(16_000);
  await page.locator('[data-tour="nav-calls"]').click();
  await expect(page.getByTestId('topbar-minutes-value')).toHaveText('297');
  // Throttled: an immediate second page change does not ask again.
  const before = seen.filter((r) => r.url.includes('/me/profile')).length;
  await page.locator('[data-tour="nav-batch"]').click();
  await page.waitForTimeout(300);
  expect(seen.filter((r) => r.url.includes('/me/profile')).length).toBe(before);
});

test('on a phone the balance fits the top bar (no sideways scroll)', async ({ page }) => {
  await open(page, { minutes: 1234 }, 390, 844);
  await page.goto('/dashboard');
  await expect(page.getByTestId('topbar-minutes-value')).toHaveText('1,234', { timeout: 30_000 });
  await expect(page.getByTestId('topbar-add-minutes')).toBeHidden();
  // The page title must still fit next to the balance (first try squeezed "Agents" to "A...").
  const title = page.locator('p.truncate', { hasText: /^Agents$/ }).first();
  expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: path.join(PROOF, 'agents-390.png') });
});
