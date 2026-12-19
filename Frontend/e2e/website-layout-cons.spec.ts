import { test, expect, type Page } from '@playwright/test';
import path from 'path';

/**
 * Website layout fixes (owner 2026-12-19: "fix the cons of our website layout"):
 *  1. the logo is a sharp mark with no white box and no second, misspelt name ("Clarity" in the old image)
 *  2. "How It Works" no longer appears twice in the navbar; "Sign in" and "Book a demo" are there
 *  3. one main button label everywhere ("Build your AI agent", the navbar used to say "Join Now")
 *  4. the home page says which laws it is designed for and where data is processed (same as /security)
 *  5. inner-page headings match the home page: medium weight, sentence case
 *  6. small text on the dark site is readable (no small text below 55% white)
 *  7. between 768 and 1023 px the menu is reachable (there was no menu button)
 *  8. the headline no longer claims "Human-Like"
 *  9. looping animations stop while off screen and with "reduce motion" (slow phones)
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/website-cons');

async function stubApi(page: Page) {
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => {
    const url = route.request().url();
    if (url.includes('/api/')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) });
    if (url.includes('fonts.') || url.includes('fontshare')) return route.fulfill({ status: 200, body: '' });
    return route.fulfill({ status: 200, body: '' });
  });
}

test('navbar: brand mark, no duplicate link, Sign in, Book a demo, one main label', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await page.goto('/');
  const nav = page.getByRole('navigation');
  await expect(nav.getByTestId('brand-mark')).toBeVisible({ timeout: 30_000 });
  await expect(nav.locator('img[src*="logo"]')).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'How It Works', exact: true })).toHaveCount(1);
  await expect(nav.getByRole('button', { name: 'Join Now' })).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'Build your AI agent' })).toBeVisible();
  await expect(nav.getByTestId('nav-book-demo')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Natural-sounding AI voice agents for Indian businesses');
  await expect(page.getByText(/human-like/i)).toHaveCount(0);
  await page.screenshot({ path: path.join(PROOF, 'home-1440.png') });

  await nav.getByTestId('nav-book-demo').click();
  await expect(page).toHaveURL(/\/contact$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Book a demo with our team');

  await page.getByRole('navigation').getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('home: trust strip with the laws and where data is processed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await page.goto('/');
  const strip = page.getByTestId('home-trust-strip');
  await strip.scrollIntoViewIfNeeded({ timeout: 30_000 });
  await expect(strip).toContainText('DPDP Act 2023 (India)');
  await expect(strip).toContainText('TRAI commercial calling rules');
  await expect(strip).toContainText('Supabase on AWS, United States');
  await expect(strip).toContainText('Render, Singapore');
  await expect(strip).not.toContainText(/certified|compliant|SOC 2|ISO/i);
  await page.waitForTimeout(900);
  await strip.screenshot({ path: path.join(PROOF, 'trust-strip-1440.png'), animations: 'disabled' });
});

test('inner pages: headings in medium weight and sentence case, like the home page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  const expected: Record<string, string> = {
    '/pricing': 'Simple plans with everything included',
    '/how-it-works': 'How Claritiy Voice keeps conversations real-time',
    '/solutions': 'Voice AI engineered for your exact business operations',
    '/voices': '30 AI voices and 7 Indian languages',
    '/faq': 'Frequently asked questions',
    '/security': 'Security architecture and data governance',
  };
  for (const [p, h1] of Object.entries(expected)) {
    await page.goto(p);
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toHaveText(h1, { timeout: 30_000 });
    const weight = await heading.evaluate((el) => getComputedStyle(el).fontWeight);
    expect(Number(weight), `${p} h1 weight`).toBe(500);
  }
  await page.goto('/pricing');
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(PROOF, 'pricing-1440.png') });
});

test('readability: no small white text below 55% on the home page', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
  const faint = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll('body *')) as HTMLElement[]) {
      const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim().length > 1);
      if (!own) continue;
      if (el.closest('[aria-hidden="true"], .select-none, .line-through, nav, [role="dialog"]')) continue;
      const s = getComputedStyle(el);
      if (parseFloat(s.fontSize) >= 24) continue; // large text: 3:1 is enough, and accent words in headings are dimmed on purpose
      const m = s.color.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
      if (!m) continue;
      const [r, g, b, a] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
      if (r < 200 || g < 200 || b < 200) continue; // coloured text is checked by eye
      if (a < 0.55) out.push(`${a} ${s.fontSize} "${el.textContent!.trim().slice(0, 50)}"`);
    }
    return out;
  });
  expect(faint, faint.join('\n')).toEqual([]);
  const disclaimer = page.getByText('Example call · names and numbers are made up');
  expect(parseFloat(await disclaimer.evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(11);
});

/** Attribute changes inside Lottie drawings (inside `scope`, or the whole page) during `ms`. */
async function lottieRedraws(page: Page, scope: string | null, ms = 1500) {
  return page.evaluate(async ({ scope, ms }) => {
    const root = scope ? document.querySelector(scope) : document.body;
    const svgs = Array.from(root!.querySelectorAll('svg')).filter((s) => s.querySelector('[id^="__lottie_element"]'));
    let n = 0;
    const mo = new MutationObserver((m) => { n += m.length; });
    for (const s of svgs) mo.observe(s, { attributes: true, subtree: true });
    await new Promise((f) => setTimeout(f, ms));
    mo.disconnect();
    return { drawings: svgs.length, changes: n };
  }, { scope, ms });
}

test('phones: looping animations stop off screen and with reduced motion', async ({ page, browser }) => {
  // 9: three looping Lottie animations kept redrawing far below the fold (and with "reduce motion" on),
  // so the main thread of a slow phone never rested.
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(5000); // the player loads when the browser is idle
  const atTop = await lottieRedraws(page, null);
  expect(atTop.changes, `redraws off screen in ${atTop.drawings} drawings`).toBe(0);

  const phone = page.getByTestId('story-phone');
  await phone.scrollIntoViewIfNeeded();
  await expect(phone.locator('svg [id^="__lottie_element"]').first()).toBeAttached({ timeout: 15_000 });
  const inView = await lottieRedraws(page, '[data-testid="story-phone"]');
  expect(inView.changes, 'the animation plays while on screen').toBeGreaterThan(0);

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const calm = await ctx.newPage();
  await stubApi(calm);
  await calm.goto('/');
  await expect(calm.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
  await calm.getByTestId('story-phone').scrollIntoViewIfNeeded();
  await expect(calm.getByTestId('story-phone').locator('svg [id^="__lottie_element"]').first()).toBeAttached({ timeout: 15_000 });
  const still = await lottieRedraws(calm, '[data-testid="story-phone"]');
  expect(still.changes, 'reduce motion: one still frame').toBe(0);
  await ctx.close();
});

test('menu reachable between 768 and 1023 px; phone layout', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open menu' }).click({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Pricing Plans' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Book a demo' }).last()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('navigation').getByTestId('brand-mark')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: path.join(PROOF, 'home-390.png') });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('button', { name: 'Already a customer? Sign in' })).toBeVisible();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(PROOF, 'menu-390.png') });
});
