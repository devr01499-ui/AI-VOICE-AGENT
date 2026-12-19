import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend } from './helpers/dashboard';
import fs from 'fs';
import path from 'path';

/**
 * Product guide for account holders only (owner 2026-12-18; replaces the public /guide of the
 * 2026-11-22 SEO pass):
 *  - signed out: /guide shows the sign-in card with the reason, never the guide, and is noindex;
 *    the navbar, footer, FAQ and How it works show no guide links.
 *  - signed in: /guide shows every section with its real screenshots (still noindex), and the
 *    links appear, including "Guide" next to "Tour" in the dashboard.
 *  - Home: no invented testimonials, no unmeasured figures (kept from the SEO pass).
 * Proof screenshots: docs/proof/guide-account-only/*.png (1440 and 390).
 */
const GUIDE = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/app/data/guideContent.json'), 'utf-8'));
const SEO = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/app/data/seoPages.json'), 'utf-8')).pages;
const PROOF = path.resolve(process.cwd(), '../docs/proof/guide-account-only');

const meta = (page: Page, sel: string, attr: string) => page.locator(sel).getAttribute(attr);
const gate = (page: Page) => page.getByTestId('guide-account-gate');

test('signed out: /guide asks the visitor to sign in and never shows the guide', async ({ page }) => {
  await stubBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/guide');
  await expect(gate(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'The Product Guide is for account holders' })).toBeVisible();
  await expect(page.locator('#auth-email')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: GUIDE.title })).toHaveCount(0);
  for (const id of Object.keys(GUIDE.sections)) await expect(page.locator(`section#${id}`)).toHaveCount(0);
  await expect.poll(() => meta(page, 'meta[name="robots"]', 'content')).toContain('noindex');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('signed out: no guide links in the navbar, footer, FAQ or How it works', async ({ page }) => {
  await stubBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: SEO[''].h1 })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /Resources/ }).hover();
  await expect(page.getByRole('button', { name: /Developer Docs/ }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Product Guide/ })).toHaveCount(0);
  await expect(page.locator('a[href="/guide"]')).toHaveCount(0);
  await page.goto('/faq');
  await expect(page.getByText('Still have a question?')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Read the Product Guide' })).toHaveCount(0);
  await page.goto('/how-it-works');
  await expect(page.getByRole('button', { name: /Create Free Account/ }).last()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Read the Product Guide' })).toHaveCount(0);
});

test('signed in: the guide shows every section with its screenshots, and is noindex', async ({ page }) => {
  await loginAsTestUser(page);
  await stubBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/guide');
  await expect(page.getByRole('heading', { level: 1, name: GUIDE.title })).toBeVisible({ timeout: 30_000 });
  await expect(gate(page)).toHaveCount(0);
  await expect.poll(() => meta(page, 'meta[name="robots"]', 'content')).toContain('noindex');
  for (const [id, s] of Object.entries<any>(GUIDE.sections)) {
    await expect(page.locator(`section#${id} h2`)).toHaveText(s.title);
    for (const img of s.images) {
      const el = page.locator(`img[src="${img.src}"]`);
      await el.scrollIntoViewIfNeeded();
      await expect.poll(() => el.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), { timeout: 15_000 }).toBe(true);
      await expect(el).toHaveAttribute('alt', img.alt);
    }
  }
  await expect(page.locator('body')).not.toContainText('{plans}');
  await expect(page.locator('body')).not.toContainText('{lowestPlan}');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('signed in: the guide links appear in the FAQ, footer, navbar and dashboard header', async ({ page }) => {
  await loginAsTestUser(page);
  await stubBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/faq');
  await expect(page.getByRole('button', { name: 'Read the Product Guide' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('footer a[href="/guide"]')).toHaveCount(1);
  await page.getByRole('button', { name: /Resources/ }).hover();
  await page.getByRole('button', { name: /^Product Guide/ }).click();
  await expect(page).toHaveURL(/\/guide$/);
  await page.goto('/dashboard');
  await expect(page.getByTestId('guide-launch')).toHaveAttribute('href', '/guide', { timeout: 30_000 });
});

test('home page: example setups instead of testimonials, and no unmeasured figures', async ({ page }) => {
  await stubBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: SEO[''].h1 })).toBeVisible({ timeout: 30_000 });
  // Since the 2026-12-18 home redesign the examples are an example call and an example campaign, each
  // labelled as an example (the old "typical setups" grid left the home page).
  await expect(page.getByTestId('call-story').getByText('Example call').first()).toBeAttached();
  await expect(page.getByTestId('campaign-demo').getByText('Example campaign')).toBeAttached();
  const text = await page.locator('body').innerText();
  for (const banned of ['99.9%', 'MSME', 'Warm Transfer', '94.2%', '89%', 'Commodities are hot']) expect(text).not.toContain(banned);
});

test('proof screenshots: guide signed out and signed in, at 1440 and 390', async ({ page }) => {
  test.setTimeout(120_000);
  await stubBackend(page);
  for (const vp of [{ name: '1440', width: 1440, height: 900 }, { name: '390', width: 390, height: 844 }]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto('/guide');
    await expect(gate(page)).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(PROOF, `signed-out-${vp.name}.png`) });
  }
  await loginAsTestUser(page);
  for (const vp of [{ name: '1440', width: 1440, height: 900 }, { name: '390', width: 390, height: 844 }]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto('/guide');
    await expect(page.getByRole('heading', { level: 1, name: GUIDE.title })).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: path.join(PROOF, `signed-in-${vp.name}.png`) });
  }
});

/**
 * Owner 2026-12-19: on the Product Guide the moving sound-wave background distracted readers. There it
 * is one still frame; every other public page keeps the movement.
 */
const fieldPixels = (page: Page) => page.getByTestId('voice-field').evaluate((c: HTMLCanvasElement) => c.toDataURL());

test('signed in: the guide background stands still; other public pages still move', async ({ page }) => {
  await loginAsTestUser(page);
  await stubBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/guide');
  await expect(page.getByRole('heading', { level: 1, name: GUIDE.title })).toBeVisible({ timeout: 30_000 });
  const field = page.getByTestId('voice-field');
  await expect(field).toHaveAttribute('data-motion', 'still');
  const first = await fieldPixels(page);
  await page.mouse.wheel(0, 900); // scrolling used to push the waves too
  await page.waitForTimeout(1200);
  expect(await fieldPixels(page)).toBe(first);

  await page.goto('/pricing');
  await expect(field).toHaveAttribute('data-motion', 'moving');
  const a = await fieldPixels(page);
  await page.waitForTimeout(800);
  expect(await fieldPixels(page)).not.toBe(a);
});
