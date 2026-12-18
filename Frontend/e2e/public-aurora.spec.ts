import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend } from './helpers/dashboard';
import path from 'path';

/**
 * The public website in the dark "Aurora" look (2026-12-18, owner: "convert the pages into this
 * design"). Colours are CSS variables with the old beige values as fallback, switched dark only on the
 * public site (components/layout/auroraTheme.ts):
 *  - every public page is dark, has no text below 3:1 contrast and no sideways scroll, at laptop and
 *    phone sizes
 *  - the mobile menu is solid and sits above the bar
 *  - the dashboard's Billing tab, which reuses pages/Pricing.tsx, keeps its light look, and the
 *    dashboard's loading splash stays light
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/public-aurora');
const PAGES = ['/pricing', '/how-it-works', '/solutions', '/voices', '/compare', '/faq', '/contact', '/security', '/docs',
  '/guide', '/blog', '/blog/how-to-reduce-cod-rto', '/privacy', '/terms', '/voice-ai-index', '/ai-voice-agent-software',
  '/use-cases/ecommerce'];

test.beforeEach(async ({ page }) => { await stubBackend(page); });

/** Text whose contrast with its own background is below 3:1 (faded colours composited over it). */
const lowContrast = (page: Page) => page.evaluate(() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  const rgba = (css: string) => { g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = css; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const lum = (c: number[]) => { const [r, gg, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * gg + 0.0722 * b; };
  const bgOf = (el: Element | null): number[] | null => {
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage.includes('url(')) return null; // text over a picture: not measurable here
      const c = rgba(s.backgroundColor);
      if (c[3] > 0.5) return c.slice(0, 3);
    }
    return [5, 8, 7];
  };
  const out: string[] = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    if (el.closest('svg, script, style, noscript, .cv-splash')) continue;
    const t = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim()).join(' ').trim();
    if (t.length < 2) continue;
    const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || Number(s.opacity) < 0.2 || s.backgroundClip === 'text') continue;
    const bg = bgOf(el); if (!bg) continue;
    const c = rgba(s.color); const fg = [0, 1, 2].map((i) => c[i] * c[3] + bg[i] * (1 - c[3]));
    const a = lum(fg), b = lum(bg); const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 3) out.push(`${el.tagName.toLowerCase()} "${t.slice(0, 40)}" ${ratio.toFixed(2)}`);
  }
  return out;
});

for (const [w, h] of [[1440, 900], [390, 844]]) {
  test(`every public page is dark, readable and fits the screen at ${w}px`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: w, height: h });
    for (const p of PAGES) {
      await page.goto(p);
      await expect(page.locator('h1').first()).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(400);
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('.cv-aurora')!).backgroundColor), p).toBe('rgb(5, 8, 7)');
      expect(await page.locator('footer').evaluate((el) => getComputedStyle(el).backgroundColor), p).toBe('rgb(5, 8, 7)');
      expect(await lowContrast(page), p).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), p).toBeLessThanOrEqual(0);
      if (['/pricing', '/how-it-works', '/solutions', '/contact', '/docs'].includes(p)) {
        await page.screenshot({ path: path.join(PROOF, `${p.slice(1)}-${w}.png`) });
      }
    }
  });
}

test('mobile menu is solid and above the bar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/pricing');
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  const panel = page.locator('div.fixed.inset-0 > div.absolute.top-0.right-0');
  await expect(panel).toBeVisible();
  expect(await panel.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(10, 20, 16)');
  expect(await page.locator('div.fixed.inset-0').first().evaluate((el) => getComputedStyle(el).zIndex)).toBe('60');
  await page.screenshot({ path: path.join(PROOF, 'menu-390.png') });
});

test('dashboard Billing keeps its light look (it reuses the Pricing page)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await page.addInitScript(() => localStorage.setItem('token', 'test-session-token'));
  await page.goto('/dashboard/billing');
  const buy = page.getByRole('button', { name: 'Purchase Startup Plan' });
  await expect(buy).toBeVisible({ timeout: 30_000 });
  expect(await buy.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(18, 18, 18)');
  expect(await buy.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 255, 255)');
  expect(await page.evaluate(() => document.documentElement.classList.contains('cv-dark-home'))).toBe(false);
  expect(await page.locator('.cv-aurora').count()).toBe(0);
});
