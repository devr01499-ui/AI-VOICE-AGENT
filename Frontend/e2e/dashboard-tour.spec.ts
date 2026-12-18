import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, TEST_USER } from './helpers/dashboard';

/**
 * Dashboard tour (owner 2026-12-05: "a short important tour, next, next, like CRMs"):
 * opens by itself on the first dashboard visit, points at each sidebar item in the go-live
 * order, closes with Skip / Esc / the last button, is not shown again, and reopens from "Tour".
 */

async function open(page: Page, { width = 1440, firstVisit = true } = {}) {
  await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
  if (firstVisit) await page.addInitScript(() => { (window as any).__e2eShowTour = true; });
  await loginAsTestUser(page);
  await stubBackend(page);
  await page.goto('/dashboard');
}

const card = (page: Page) => page.getByRole('dialog', { name: /tour|Agents|Knowledge|Billing|Settings|Phone|Calling|Batch|Call History|Monitor|ready/i });

test('first visit: the tour opens, walks every sidebar step in order and is not shown again', async ({ page }) => {
  await open(page);
  const tour = page.getByTestId('product-tour');
  await expect(tour).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('tour-progress')).toHaveText('STEP 1 OF 11');
  await expect(card(page)).toContainText('one-minute tour');
  await page.screenshot({ path: 'test-results/tour-1440-step1.png' });

  // Steps 4 and 5 both point at Phone Numbers since 2026-12-18 (own carrier account, then the number).
  const expected = ['agents', 'knowledge', 'billing', 'numbers', 'numbers', 'calling', 'batch', 'calls', 'analytics'];
  for (const [i, id] of expected.entries()) {
    await page.getByRole('button', { name: i === 0 ? 'Show me' : 'Next' }).click();
    await expect(page.getByTestId('tour-progress')).toHaveText(`STEP ${i + 2} OF 11`);
    // The spotlight settles on that sidebar item (it glides there in 200 ms).
    await expect.poll(async () => {
      const spot = await page.getByTestId('tour-spotlight').boundingBox();
      const item = await page.locator(`[data-tour="nav-${id}"]`).boundingBox();
      if (!spot || !item) return 'missing';
      return Math.abs(spot.y + 6 - item.y) < 3 && Math.abs(spot.x + 6 - item.x) < 3 ? 'on item' : `off by ${Math.round(spot.y + 6 - item.y)}px`;
    }, { message: `step ${id}` }).toBe('on item');
    if (id === 'numbers') await page.screenshot({ path: '../docs/proof/dashboard-tour-1440.png' });
  }
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(card(page)).toContainText("You're ready");
  await expect(page.getByRole('link', { name: /Open the full guide/ })).toHaveAttribute('href', '/guide');
  await page.getByRole('button', { name: 'Start building' }).click();
  await expect(tour).toHaveCount(0);

  // Once finished it stays closed on the next visit.
  await page.reload();
  await expect(page.getByTestId('tour-launch')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('product-tour')).toHaveCount(0);
  expect(await page.evaluate((id) => localStorage.getItem(`cv_tour_seen_v1:${id}`), TEST_USER.id)).toBe('1');
});

test('Skip and Esc close it; Back and arrow keys move between steps; "Tour" reopens it', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('product-tour')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Skip tour' }).click();
  await expect(page.getByTestId('product-tour')).toHaveCount(0);

  await page.getByTestId('tour-launch').click();
  await expect(page.getByTestId('tour-progress')).toHaveText('STEP 1 OF 11');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('tour-progress')).toHaveText('STEP 3 OF 11');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByTestId('tour-progress')).toHaveText('STEP 2 OF 11');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('product-tour')).toHaveCount(0);
});

test('returning users do not get the tour, and the dashboard stays usable', async ({ page }) => {
  await open(page, { firstVisit: false });
  await expect(page.getByTestId('tour-launch')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('product-tour')).toHaveCount(0);
  await page.locator('[data-tour="nav-billing"]').click();
  await expect(page).toHaveURL(/\/dashboard\/billing$/);
});

test('phone: the menu opens, the highlighted item is visible and the card does not cover it', async ({ page }) => {
  await open(page, { width: 390 });
  await expect(page.getByTestId('product-tour')).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: 'test-results/tour-390-step1.png' });
  for (let i = 0; i < 9; i++) {
    await page.getByRole('button', { name: i === 0 ? 'Show me' : 'Next' }).click();
    await page.waitForTimeout(350);
    const spot = await page.getByTestId('tour-spotlight').boundingBox();
    const dialog = await page.getByRole('dialog').boundingBox();
    expect(spot, `step ${i + 2} spotlight`).toBeTruthy();
    expect(spot!.y >= -1 && spot!.y + spot!.height <= 845, `step ${i + 2} spotlight on screen`).toBeTruthy();
    const overlap = !(dialog!.y + dialog!.height <= spot!.y || spot!.y + spot!.height <= dialog!.y);
    expect(overlap, `step ${i + 2}: card covers the highlighted item`).toBeFalsy();
    if (i === 6) await page.screenshot({ path: '../docs/proof/dashboard-tour-390.png' });
  }
});
