import { test, expect } from '@playwright/test';

/**
 * Legal pages (owner request 2026-12-18): Privacy, Terms and Security render the rewritten text,
 * fit phones and desktops without sideways scrolling, and their table-of-contents links work.
 * The wording itself is checked by server/scripts/test_legal_pages.js.
 */
test.setTimeout(60000);

const PAGES = [
  { path: '/privacy', heading: 'Privacy Policy', text: ['Data Fiduciary', 'Grievance Officer'] },
  { path: '/terms', heading: 'Terms of Service', text: ['governed by the laws of India', 'Calls and messages to Indian numbers'] },
  { path: '/security', heading: 'Security architecture and data governance', text: ['Where Your Data Is Processed', 'Incident Response'] },
];

for (const vp of [{ w: 1440, h: 900 }, { w: 390, h: 844 }]) {
  for (const p of PAGES) {
    test(`${p.path} at ${vp.w}px shows the new text and fits the screen`, async ({ page }) => {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await page.goto(p.path, { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { level: 1, name: p.heading })).toBeVisible({ timeout: 20000 });
      for (const t of p.text) await expect(page.getByText(t, { exact: false }).first()).toBeVisible();
      await expect(page.getByText('Last Updated: December 18, 2026').first()).toBeVisible();
      const [scrollWidth, innerWidth] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      expect(scrollWidth, `sideways scroll on ${p.path} at ${vp.w}px`).toBeLessThanOrEqual(innerWidth + 1);
      await page.screenshot({ path: `../docs/proof/legal/${p.path.slice(1)}-${vp.w}.png` });
    });
  }
}

test('privacy policy contents links jump to their sections', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/privacy', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible({ timeout: 20000 });
  const hrefs = await page.locator('a[href^="#"]').evaluateAll((as) => as.map((a) => a.getAttribute('href') || ''));
  expect(hrefs.length).toBeGreaterThan(5);
  for (const h of hrefs) expect(await page.locator(h).count(), `target ${h} exists`).toBe(1);
});
