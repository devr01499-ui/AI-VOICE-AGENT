import { test, expect } from '@playwright/test';
import { stubBackend } from './helpers/dashboard';
import path from 'path';
import fs from 'fs';

const DATA = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/app/data/competitors.json'), 'utf-8')) as {
  checkedOnText: string;
  competitors: { id: string; name: string; site: string; facts: Record<string, string>; sources: { url: string }[] }[];
};

/**
 * /compare (owner request 2026-12-15): Claritiy Voice next to ten AI voice agent platforms, with every
 * competitor figure copied from that company's own site and the source pages linked.
 *  - /compare opens the comparison page (it used to show the Solutions page)
 *  - our card plus all ten competitor cards, each competitor with source links on its own domain
 *  - our prices come from the live plans, the check date and the trademark notice are shown
 *  - no sideways scroll on phone and desktop; the footer links to the page
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/compare');

test.beforeEach(async ({ page }) => { await stubBackend(page); });

test('/compare lists ten platforms with source links on each company\'s own site', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/compare');
  await expect(page.getByTestId('compare-page')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Claritiy Voice vs 10 AI Voice Agent Platforms');
  await expect(page).toHaveTitle(/Platforms Compared/);
  await expect(page.getByText(DATA.checkedOnText).first()).toBeVisible();

  // Our own card: prices from the plan list, never typed on the page.
  const ours = page.getByTestId('compare-card-claritiy');
  await expect(ours).toContainText('₹3,799 for 750 minutes');
  await expect(ours).toContainText('One call at a time per account');

  expect(DATA.competitors).toHaveLength(10);
  for (const c of DATA.competitors) {
    const card = page.getByTestId(`compare-card-${c.id}`);
    await expect(card).toContainText(c.name);
    await expect(card).toContainText(c.facts.perMinute);
    const host = new URL(c.site).hostname.replace(/^www\./, '');
    const links = card.locator('a[href^="https://"]');
    await expect(links).toHaveCount(c.sources.length);
    for (const href of await links.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href))) {
      expect(new URL(href).hostname.replace(/^www\./, '')).toBe(host);
    }
    await expect(links.first()).toHaveAttribute('rel', /nofollow/);
  }
  await expect(page.getByTestId('compare-table').locator('tbody tr')).toHaveCount(11);
  await expect(page.getByTestId('compare-disclaimer')).toContainText('trademarks of their owners');
  await page.screenshot({ path: path.join(PROOF, 'compare-1440.png'), fullPage: false });
});

test('/compare fits a phone screen and is linked from the footer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const link = page.locator('footer').getByRole('link', { name: 'Compare platforms' });
  await link.scrollIntoViewIfNeeded();
  await link.click();
  await expect(page).toHaveURL(/\/compare$/);
  await expect(page.getByTestId('compare-card-vapi')).toBeVisible({ timeout: 30_000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.getByTestId('compare-card-bolna').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(PROOF, 'compare-390.png'), fullPage: false });
});
