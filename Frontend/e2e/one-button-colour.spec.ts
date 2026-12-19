import { test, expect, type Page, type Locator } from '@playwright/test';
import path from 'path';
import { loginAsTestUser, stubBackend } from './helpers/dashboard';

/**
 * U3 (docs/COMPETITOR_GAP_BOLNA.md 9.3): one main-button colour across the dashboard, and the active
 * menu item uses the same colour. Before: active menu orange, "Create an Agent" and "Publish" indigo,
 * "New campaign" black, "Test Call" green. The colour is --cv-primary (#c2410c), dark enough for white
 * text (WCAG AA 4.5:1).
 */
const PRIMARY = 'rgb(194, 65, 12)';
const PROOF = path.resolve(process.cwd(), '../docs/proof/one-colour');

const bg = (l: Locator) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
const fg = (l: Locator) => l.evaluate((el) => getComputedStyle(el).color);

function contrast(a: string, b: string): number {
  const lum = (rgb: string) => {
    const [r, g, bl] = (rgb.match(/\d+/g) || []).slice(0, 3).map(Number).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

async function open(page: Page, url: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await stubBackend(page);
  await page.goto(url);
}

test('main buttons on Agents, Batch, Contacts and Alerting share one colour with the active menu item', async ({ page }) => {
  await open(page, '/dashboard');
  const create = page.getByRole('button', { name: /Create an Agent/ }).first();
  await expect(create).toBeVisible({ timeout: 30_000 });
  expect(await bg(create)).toBe(PRIMARY);
  expect(contrast(await bg(create), await fg(create))).toBeGreaterThanOrEqual(4.5);
  const activeNav = page.locator('[data-tour="nav-agents"]');
  expect(await fg(activeNav)).toBe(PRIMARY);
  await page.screenshot({ path: path.join(PROOF, 'agents-1440.png') });

  await page.locator('[data-tour="nav-batch"]').click();
  const campaign = page.getByRole('button', { name: 'New campaign' });
  await expect(campaign).toBeVisible();
  expect(await bg(campaign)).toBe(PRIMARY);
  expect(await fg(page.locator('[data-tour="nav-batch"]'))).toBe(PRIMARY);
  expect(await fg(page.locator('[data-tour="nav-agents"]'))).not.toBe(PRIMARY);

  await page.locator('[data-tour="nav-contacts"]').click();
  const add = page.getByRole('button', { name: /Add Contact/ }).first();
  await expect(add).toBeVisible();
  expect(await bg(add)).toBe(PRIMARY);

  await page.locator('[data-tour="nav-alerting"]').click();
  const rule = page.getByRole('button', { name: /Alert Rule/ }).first();
  await expect(rule).toBeVisible();
  expect(await bg(rule)).toBe(PRIMARY);
});

test('the agent editor Publish button uses the same colour', async ({ page }) => {
  await open(page, '/dashboard');
  await page.getByRole('button', { name: /Create an Agent/ }).click({ timeout: 30_000 });
  await page.getByText('Build from scratch').click();
  const publish = page.getByRole('button', { name: /^Publish$/ }).first();
  await expect(publish).toBeVisible();
  expect(await bg(publish)).toBe(PRIMARY);
  await page.screenshot({ path: path.join(PROOF, 'editor-1440.png') });
});
