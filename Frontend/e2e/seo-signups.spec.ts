import { test, expect, type Page } from '@playwright/test';
import { stubBackend } from './helpers/dashboard';
import fs from 'fs';
import path from 'path';

/**
 * SEO for organic sign-ups (2026-11-30, branch feat/seo-signups):
 *  - Search landing pages (/ai-receptionist, /ai-telecaller, /hindi-ai-voice-agent, /conversational-ivr)
 *    and the cost post render from data/contentPages.json with their own title, H1 and canonical,
 *    and send visitors to /signup.
 *  - Industry pages /use-cases/:id have their own title, H1 and canonical (they used to inherit the
 *    hub's, and the server sent the home page for them), and the industry tabs are real links.
 *  - The three older blog posts render the same text from the shared file.
 *  - No layout jump while a page loads: the footer used to sit in the first screen and then jump
 *    down (CLS 0.9 on every public page).
 */
const SEO = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/app/data/seoPages.json'), 'utf-8')).pages;
const CONTENT = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/app/data/contentPages.json'), 'utf-8')).pages;
const USE_CASES = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/app/data/useCases.json'), 'utf-8')).topics;

const meta = (page: Page, sel: string, attr: string) => page.locator(sel).getAttribute(attr);

test.beforeEach(async ({ page }) => {
  await stubBackend(page);
});

async function expectSeo(page: Page, slug: string) {
  await expect(page.getByRole('heading', { level: 1, name: SEO[slug].h1 })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.title()).toBe(SEO[slug].title);
  await expect.poll(() => meta(page, 'meta[name="description"]', 'content')).toBe(SEO[slug].description);
  await expect.poll(() => meta(page, 'link[rel="canonical"]', 'href')).toBe(`https://www.claritiy.com/${slug}`);
  await expect.poll(() => meta(page, 'meta[name="robots"]', 'content')).toContain('index, follow');
}

for (const slug of Object.keys(CONTENT)) {
  test(`content page /${slug} has its own SEO tags, full text and a sign-up link`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/${slug}`);
    await expectSeo(page, slug);
    const entry = CONTENT[slug];
    // Every section heading of the shared file is on the page, and no {placeholder} is left.
    for (const b of entry.blocks.filter((x: any) => x.h2)) await expect(page.getByRole('heading', { level: 2, name: b.h2 })).toBeVisible();
    await expect(page.locator('main, #root').first()).not.toContainText(/\{(plans|lowestPlan|validity|grace|perMinuteRange)\}/);
    await expect(page.locator('a[href="/signup"]').first()).toBeVisible();
    // No horizontal scrolling on a phone either.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
}

test('every industry page has its own title, H1 and canonical; the tabs are real links', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const t of USE_CASES) {
    await page.goto(`/use-cases/${t.id}`);
    await expectSeo(page, `use-cases/${t.id}`);
  }
  // Tabs are <a href> (crawlable) and still switch industry inside the app.
  await page.goto('/use-cases/healthcare');
  await expectSeo(page, 'use-cases/healthcare');
  await page.evaluate(() => { (window as any).__sameDocument = true; });
  await page.locator('a[href="/use-cases/finance"]').first().click();
  await expectSeo(page, 'use-cases/finance');
  expect(await page.evaluate(() => (window as any).__sameDocument)).toBe(true);
  // The hub keeps its own H1.
  await page.goto('/use-cases');
  await expect(page.getByRole('heading', { level: 1, name: SEO['use-cases'].h1 })).toBeVisible({ timeout: 30_000 });
});

test('links inside a landing page and the footer navigate within the app', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/ai-receptionist');
  await expectSeo(page, 'ai-receptionist');
  await page.evaluate(() => { (window as any).__sameDocument = true; });
  await page.locator('a[href="/use-cases/healthcare"]').first().click();
  await expectSeo(page, 'use-cases/healthcare');
  await page.locator('footer a[href="/ai-telecaller"]').click();
  await expectSeo(page, 'ai-telecaller');
  expect(await page.evaluate(() => (window as any).__sameDocument)).toBe(true);
  await page.goBack();
  await expectSeo(page, 'use-cases/healthcare');
});

test('the blog index opens the cost post, and the older posts keep their text', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/blog');
  await page.getByText('How Much Does an AI Voice Agent Cost in India?').first().click();
  await expectSeo(page, 'blog/ai-voice-agent-cost-india');
  await page.goto('/blog/how-to-reduce-cod-rto');
  await expectSeo(page, 'blog/how-to-reduce-cod-rto');
  await expect(page.getByText('Every returned parcel costs you shipping twice')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Q: What if the buyer does not pick up?' })).toBeVisible();
});

for (const p of ['/', '/pricing', '/ai-telecaller', '/use-cases/ecommerce']) {
  test(`no layout jump while ${p} loads (CLS under 0.1)`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      (window as any).__cls = 0;
      new PerformanceObserver((l) => {
        for (const e of l.getEntries() as any[]) if (!e.hadRecentInput) (window as any).__cls += e.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.goto(p);
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(2500);
    const cls = await page.evaluate(() => (window as any).__cls);
    expect(cls).toBeLessThan(0.1);
  });
}
