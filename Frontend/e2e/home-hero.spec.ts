import { test, expect } from '@playwright/test';
import { stubBackend } from './helpers/dashboard';
import path from 'path';

/**
 * Home hero, 2026-12-01: the animated example call fills the top of the home page and the headline,
 * explanation, buttons and key facts sit below it.
 *  - the stage plays: the caller speaks, the agent answers word by word, actions tick in, the call
 *    is saved with a summary, then the next example starts
 *  - the three example calls can be picked; pause stops the animation
 *  - people who ask for reduced motion see each call complete, nothing moving
 *  - the stage says it is an example, shows no carrier names, and fits a phone without sideways scroll
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof');
const stage = (page: import('@playwright/test').Page) => page.getByRole('region', { name: /Example call/ });

test.beforeEach(async ({ page }) => { await stubBackend(page); });

test('the example call fills the top and the headline sits below it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const s = stage(page);
  await expect(s).toBeVisible({ timeout: 30_000 });
  const h1 = page.getByRole('heading', { level: 1, name: 'Human-Like AI Voice Agents for Indian Businesses' });
  await expect(h1).toBeVisible();
  const sb = (await s.boundingBox())!;
  const hb = (await h1.boundingBox())!;
  expect(sb.width).toBeGreaterThan(1100); // the whole content width, not half of it
  expect(hb.y).toBeGreaterThan(sb.y + sb.height); // headline below the animation
  await expect(page.getByText('Example call. Names, numbers and businesses are made up.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Build Your AI Agent/ })).toBeVisible();
  const text = await s.innerText();
  for (const banned of ['Vobiz', 'Plivo', 'Warm Transfer']) expect(text).not.toContain(banned);
  expect(text).not.toMatch(/\d+\s?ms\b|\d+(\.\d+)?%/); // no timing or accuracy figures (docs/COMPLIANCE_NOTES.md)
});

test('the call plays: caller, agent reply, actions, saved summary, then the next example', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const s = stage(page);
  await expect(s.getByText('Hello, kal dentist ka appointment', { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(s.getByText('Checked free slots in Google Calendar')).toBeVisible({ timeout: 10_000 });
  await expect(s.getByText('Fee taken from your price list')).toBeVisible({ timeout: 15_000 });
  await expect(s.getByText('Saved to Call History', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(s.getByText('Appointment booked', { exact: true })).toBeVisible();
  // next example starts on its own
  await expect(s.getByRole('button', { name: /Confirms a COD order/ })).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  await expect(s.getByText('Caller cut in, the agent stopped and listened')).toBeVisible({ timeout: 15_000 });
});

test('picking an example and pausing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const s = stage(page);
  await s.getByRole('button', { name: /Sends an EMI reminder/ }).click();
  await expect(s.getByText('Ravi Iyer').first()).toBeVisible();
  await s.getByRole('button', { name: 'Pause the example call' }).click();
  await expect(s.getByRole('button', { name: 'Play the example call' })).toBeVisible();
  const before = await s.innerText();
  await page.waitForTimeout(1500);
  expect(await s.innerText()).toBe(before); // nothing moves while paused
  await s.getByRole('button', { name: 'Play the example call' }).click();
  await expect(s.getByText('Hello Mr. Iyer', { exact: false })).toBeVisible({ timeout: 10_000 });
});

test('reduced motion: each call is shown complete', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await stubBackend(page);
  await page.goto('/');
  const s = stage(page);
  await expect(s.getByText('Saved to Call History', { exact: true })).toBeVisible({ timeout: 30_000 });
  await s.getByRole('button', { name: /Confirms a COD order/ }).click();
  await expect(s.getByText('Order confirmed', { exact: true })).toBeVisible();
  await ctx.close();
});

test('phone and tablet: fits without sideways scroll (proof screenshots)', async ({ page }) => {
  test.setTimeout(90_000);
  for (const vp of [{ name: '390', width: 390, height: 844 }, { name: '768', width: 768, height: 1024 }, { name: '1440', width: 1440, height: 900 }, { name: '1920', width: 1920, height: 1080 }]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto('/');
    await expect(stage(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(9000);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(PROOF, `home-hero-${vp.name}.png`) });
  }
});
