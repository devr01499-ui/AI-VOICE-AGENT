import { test, expect, type Page } from '@playwright/test';
import { stubBackend } from './helpers/dashboard';
import path from 'path';

/**
 * Home hero, 2026-12-01 (owner: "the exact animation that was there earlier, use the complete frame,
 * no space left, right, top or bottom, make it look big"; headline and text below it).
 *  - the "How a call flows" diagram starts right under the navbar, spans the full width and fills the
 *    first screen on desktop; the headline, explanation, buttons and key facts are below it
 *  - Diagram Flow / USP Grid tabs and the pause button work
 *  - the voice orb in the hub is drawn (it used to be an empty space: broken lottie data)
 *  - no sideways scroll on phone, tablet, laptop and wide screens
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof');
const H1 = 'Human-Like AI Voice Agents for Indian Businesses';

async function layout(page: Page) {
  return page.evaluate(() => {
    const d = document.querySelector('[data-testid=hero-diagram]')!.getBoundingClientRect();
    const nav = document.querySelector('nav, header')!.getBoundingClientRect();
    const h1 = document.querySelector('h1')!.getBoundingClientRect();
    return { top: d.top, bottom: d.bottom, left: d.left, width: d.width, navBottom: nav.bottom, h1Top: h1.top, vw: innerWidth, vh: innerHeight };
  });
}

// The page wrapper slides in (0.3 s) on load; measure once it has settled.
async function settledLayout(page: Page) {
  await expect.poll(async () => { const l = await layout(page); return Math.abs(l.top - l.navBottom); }, { timeout: 5_000 }).toBeLessThanOrEqual(1);
  return layout(page);
}

test.beforeEach(async ({ page }) => { await stubBackend(page); });

test('the diagram fills the first screen edge to edge; the headline is below it', async ({ page }) => {
  for (const [w, h] of [[1440, 900], [1920, 1080], [1280, 720]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/');
    await expect(page.getByTestId('hero-diagram')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1, name: H1 })).toBeVisible();
    const l = await settledLayout(page); // no gap under the navbar
    expect(l.left).toBe(0);
    expect(l.width).toBe(l.vw); // full width, no side margins
    expect(l.bottom).toBeGreaterThanOrEqual(l.vh - 4); // reaches the bottom of the first screen
    expect(l.h1Top).toBeGreaterThan(l.bottom); // headline below the animation
  }
  await expect(page.getByTestId('hero-diagram').getByRole('button', { name: /Build Your AI Agent/ })).toBeVisible(); // billboard CTA in the first screen
});

test('tabs, pause and the voice orb', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const d = page.getByTestId('hero-diagram');
  await expect(d.getByText('Claritiy Voice AI')).toBeVisible({ timeout: 30_000 });
  // the orb sits above the hub title and has a real size
  const orb = d.getByText('Claritiy Voice AI').locator('xpath=preceding-sibling::div[1]');
  const ob = (await orb.boundingBox())!;
  expect(ob.width).toBeGreaterThan(60);
  expect(await orb.locator('span').count()).toBeGreaterThanOrEqual(4);
  await d.getByRole('button', { name: 'Pause Rotation' }).click();
  await expect(d.getByRole('button', { name: 'Play Rotation' })).toBeVisible();
  await d.getByRole('button', { name: 'USP Grid' }).click();
  await expect(d.getByText('Your +91 Business Number')).toBeVisible();
  await expect(d.getByText('TLS-encrypted call streams', { exact: false })).toBeVisible();
  await d.getByRole('button', { name: 'Diagram Flow' }).click();
  await expect(d.getByText('STAGE 02 · NATIVE VOICE ENGINE')).toBeVisible();
});

test('phone, tablet, laptop and wide: no sideways scroll (proof screenshots)', async ({ page }) => {
  test.setTimeout(90_000);
  for (const vp of [{ name: '390', width: 390, height: 844 }, { name: '768', width: 768, height: 1024 }, { name: '1280x720', width: 1280, height: 720 }, { name: '1440', width: 1440, height: 900 }, { name: '1920', width: 1920, height: 1080 }]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto('/');
    await expect(page.getByTestId('hero-diagram')).toBeVisible({ timeout: 30_000 });
    await settledLayout(page); // flush under the navbar
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(PROOF, `home-hero-${vp.name}.png`) });
  }
});

test('connection lines meet the cards and carry moving audio; still with reduced motion', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const d = page.getByTestId('hero-diagram');
  await expect(d.getByText('Claritiy Voice AI')).toBeVisible({ timeout: 30_000 });
  await settledLayout(page);
  await d.getByText('Answers From Your Documents', { exact: true }).click(); // a capability in focus: audio flows out to it
  const check = await page.evaluate(() => {
    const root = document.querySelector('[data-testid=hero-diagram]')!;
    const svg = root.querySelector('svg.overflow-visible')!;
    const s = svg.getBoundingClientRect();
    const gateway = [...root.querySelectorAll('h5')].find((h) => h.textContent === 'Phone Network')!.closest('div.cursor-pointer')!.getBoundingClientRect();
    const firstPath = svg.querySelector('path')!.getAttribute('d')!; // "M x y C ..."
    const [, x, y] = firstPath.match(/^M ([\d.]+) ([\d.]+)/)!.map(Number) as unknown as [string, number, number];
    return {
      paths: svg.querySelectorAll('path').length,
      moving: svg.querySelectorAll('animateMotion').length,
      startOffX: Math.abs(s.left + x - gateway.right),
      startOffY: Math.abs(s.top + y - (gateway.top + gateway.height / 2)),
    };
  });
  expect(check.paths).toBe(6); // 2 for the phone line + 4 to the capabilities
  expect(check.moving).toBe(5); // audio both ways (3) + out to the capability in focus (2)
  expect(check.startOffX).toBeLessThanOrEqual(2); // the line starts exactly at the card edge
  expect(check.startOffY).toBeLessThanOrEqual(2);
  await expect(d.getByText(/^(Listening|Understanding|Speaking)$/)).toBeVisible();

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const still = await ctx.newPage();
  await stubBackend(still);
  await still.goto('/');
  await expect(still.getByTestId('hero-diagram').getByText('Claritiy Voice AI')).toBeVisible({ timeout: 30_000 });
  await still.waitForTimeout(800);
  expect(await still.evaluate(() => document.querySelectorAll('[data-testid=hero-diagram] animateMotion').length)).toBe(0);
  await ctx.close();
});

test('billboard: rotating headline, call to action, 7-language card, outcome feed and feature ticker', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const d = page.getByTestId('hero-diagram');
  await expect(d.getByText('customer call', { exact: true })).toBeVisible({ timeout: 30_000 });
  // the headline rotates to the next message
  await expect(d.getByText('Hindi, English', { exact: true })).toBeVisible({ timeout: 8_000 });
  // greeting cycles through the languages, with the language name
  await expect(d.getByText('Speaks 7 Indian languages')).toBeVisible();
  const seen = new Set<string>();
  for (let k = 0; k < 6; k++) { seen.add(await d.getByText(/^(Hindi|English|Tamil|Bengali|Kannada|Malayalam|Gujarati)$/).first().innerText()); await page.waitForTimeout(900); }
  expect(seen.size).toBeGreaterThanOrEqual(3);
  // outcome feed is labelled as examples and shows 3 rows that fit
  await expect(d.getByText('Example outcomes')).toBeVisible();
  const feed = await page.evaluate(() => { const ul = [...document.querySelectorAll('[data-testid=hero-diagram] ul')].pop()!; const u = ul.getBoundingClientRect(); return [...ul.children].map((li) => li.getBoundingClientRect().bottom <= u.bottom + 0.5); });
  expect(feed.length).toBe(3);
  expect(feed.every(Boolean)).toBe(true);
  // ticker at the bottom of the first screen
  await expect(d.getByLabel('Features')).toBeVisible();
  const tickerBottom = await d.getByLabel('Features').evaluate((el) => el.getBoundingClientRect().bottom);
  expect(tickerBottom).toBeLessThanOrEqual(900);
  // the call to action opens the sign-in / dashboard flow
  await d.getByRole('button', { name: /Build Your AI Agent/ }).click();
  await expect(page).not.toHaveURL(/:\d+\/$/);
});
