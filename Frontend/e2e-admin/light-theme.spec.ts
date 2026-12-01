import { test, expect, type Page } from '@playwright/test';
import { signInAsStaff } from './helpers';

/**
 * Owner request 2026-12-01: the admin console is white with black text (feat/admin-light-theme).
 * Before that change the page, sidebar and cards were black with white text.
 */

const WHITE = 'rgb(255, 255, 255)';

/** Relative luminance (WCAG) of an "rgb(r, g, b)" / "rgba(...)" string. */
function luminance(css: string): number {
  const [r, g, b] = (css.match(/[\d.]+/g) || ['0', '0', '0']).slice(0, 3).map(Number).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function colours(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((el) => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, fg: s.color };
  });
}

test.beforeEach(async ({ page }) => {
  await signInAsStaff(page);
  await page.goto('/overview');
  await expect(page.getByText('ADMIN CONSOLE').first()).toBeVisible();
});

test('page and sidebar are white with black text', async ({ page }) => {
  const body = await colours(page, 'body');
  expect(body.bg).toBe(WHITE);
  expect(luminance(body.fg)).toBeLessThan(0.02);

  const aside = await colours(page, 'aside');
  expect(aside.bg).toBe(WHITE);

  const heading = await colours(page, 'h1');
  expect(luminance(heading.fg)).toBeLessThan(0.02);
});

test('the active menu item is black with white text (readable on the white sidebar)', async ({ page }) => {
  const active = page.locator('aside nav button', { hasText: 'Overview' }).first();
  const c = await active.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, fg: getComputedStyle(el).color }));
  expect(luminance(c.bg)).toBeLessThan(0.02);
  expect(c.fg).toBe(WHITE);
});

test('text inputs are white with black text', async ({ page }) => {
  await page.goto('/customers');
  const input = page.locator('main input[placeholder^="Search by customer"]').first();
  await expect(input).toBeVisible();
  const c = await input.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, fg: getComputedStyle(el).color }));
  expect(c.bg).toBe(WHITE);
  expect(luminance(c.fg)).toBeLessThan(0.02);
});
