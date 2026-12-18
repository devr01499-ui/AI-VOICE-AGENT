import { test, expect, type Page } from '@playwright/test';
import { stubBackend } from './helpers/dashboard';
import path from 'path';

/**
 * Home page redesign (2026-12-18, owner: "look for all the voice ai platforms, redesign the home page,
 * proper content, animations, lotties, ui, ux"):
 *  - the hero starts under the navbar; the H1 (same words as seoPages.json) and the main button are on
 *    the first screen at laptop, wide and phone sizes
 *  - every heading is readable against its own background (the global heading colour once made the
 *    hero H1 dark-on-dark)
 *  - the example call plays turn by turn, ends with its outcomes, and is labelled as an example
 *  - the Lottie animations really paint shapes (the old hand-written lottie never drew)
 *  - the voice previews switch language and play / pause the real preview files
 *  - reduced motion: the example call is shown complete and still
 *  - no sideways scroll at phone, tablet, laptop and wide sizes; the footer call to action is not
 *    repeated on the home page (it stays on other pages)
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/home-redesign');
const H1 = 'Human-Like AI Voice Agents for Indian Businesses';

test.beforeEach(async ({ page }) => { await stubBackend(page); });

async function open(page: Page, w: number, h: number) {
  await page.setViewportSize({ width: w, height: h });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: H1 })).toBeVisible({ timeout: 30_000 });
}

test('first screen: hero under the navbar, H1 and main button visible, H1 readable', async ({ page }) => {
  test.setTimeout(90_000);
  for (const [w, h] of [[1440, 900], [1920, 1080], [1280, 720], [390, 844]]) {
    await open(page, w, h);
    const hero = page.getByTestId('home-hero');
    await expect.poll(async () => {
      const r = await page.evaluate(() => {
        const s = document.querySelector('[data-testid=home-hero]')!.getBoundingClientRect();
        const n = document.querySelector('nav, header')!.getBoundingClientRect();
        return s.top - n.bottom;
      });
      return Math.abs(r);
    }, { timeout: 5_000 }).toBeLessThanOrEqual(2);
    const cta = hero.getByRole('button', { name: 'Build your AI agent' });
    await expect(cta).toBeVisible();
    expect((await cta.boundingBox())!.y + 40).toBeLessThanOrEqual(h);
    expect(await page.getByRole('heading', { level: 1 }).evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 255, 255)');
  }
});

test('every heading is readable on its own background', async ({ page }) => {
  await open(page, 1440, 900);
  const bad = await page.evaluate(() => {
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const rgb = (s: string) => (s.match(/[\d.]+/g) || []).map(Number);
    const bgOf = (el: Element | null): number[] => {
      for (let e = el; e; e = e.parentElement) {
        const c = rgb(getComputedStyle(e).backgroundColor);
        if (c.length >= 3 && (c.length < 4 || c[3] > 0.5)) return c.slice(0, 3);
      }
      return [255, 255, 255];
    };
    const out: string[] = [];
    document.querySelectorAll('main h1, main h2, main h3, [data-testid=home-hero] h1, section h1, section h2, section h3').forEach((h) => {
      const fg = rgb(getComputedStyle(h).color).slice(0, 3);
      const a = lum(fg), b = lum(bgOf(h));
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < 3) out.push(`${(h as HTMLElement).innerText.slice(0, 40)} (${ratio.toFixed(2)})`);
    });
    return out;
  });
  expect(bad).toEqual([]);
});

test('example call plays turn by turn and ends with its outcomes', async ({ page }) => {
  await open(page, 1440, 900);
  const call = page.getByTestId('hero-call');
  await expect(call.getByText('Example call', { exact: false })).toBeVisible();
  await expect(call.getByText('Namaste, Lotus Dental Clinic', { exact: false })).toBeVisible({ timeout: 6_000 });
  await expect(call.getByText('confirmation WhatsApp par bhej rahi hoon', { exact: false })).toBeVisible({ timeout: 15_000 });
  await expect(call.getByTestId('call-status')).toContainText('Call ended', { timeout: 8_000 });
  await expect(call.getByText('Appointment booked')).toBeVisible();
  await page.screenshot({ path: path.join(PROOF, 'hero-1440.png') });
});

test('the Lottie animations paint real shapes', async ({ page }) => {
  await open(page, 1440, 900);
  // the player loads after the page is idle; scroll through so every section mounts its animation
  const H = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < H; y += 700) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await page.waitForTimeout(250); }
  await expect.poll(async () => page.evaluate(() => Array.from(document.querySelectorAll('svg[preserveAspectRatio]')).filter((s) => {
    const g = s.querySelector('g');
    const r = g?.getBoundingClientRect();
    return s.querySelectorAll('path').length >= 4 && !!r && r.width > 4 && r.height > 4;
  }).length), { timeout: 15_000 }).toBeGreaterThanOrEqual(4);
});

test('voice previews: switch language, play and pause the real files', async ({ page }) => {
  await open(page, 1440, 900);
  await page.getByRole('button', { name: 'Hear the voices' }).click();
  const voices = page.locator('#voices');
  await expect(voices.getByRole('heading', { name: /Real voices/ })).toBeInViewport({ timeout: 5_000 });
  await voices.getByRole('tab', { name: /বাংলা/ }).click();
  await expect(voices.getByText('Tanu')).toBeVisible();
  const files: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/previews/')) files.push(new URL(r.url()).pathname); });
  await voices.getByRole('button', { name: 'Play Tanu, Bengali voice' }).click();
  await expect(voices.getByRole('button', { name: 'Pause Tanu, Bengali voice' })).toBeVisible();
  await expect.poll(() => files.includes('/previews/kore_bn.wav'), { timeout: 5_000 }).toBe(true);
  await page.screenshot({ path: path.join(PROOF, 'voices-1440.png') });
  await voices.getByRole('button', { name: 'Pause Tanu, Bengali voice' }).click();
  await expect(voices.getByRole('button', { name: 'Play Tanu, Bengali voice' })).toBeVisible();
});

test('reduced motion: the example call is shown complete and still', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await stubBackend(page);
  await page.goto('/');
  const call = page.getByTestId('hero-call');
  await expect(call.getByText('confirmation WhatsApp par bhej rahi hoon', { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(call.getByText('Namaste, Lotus Dental Clinic', { exact: false })).toBeVisible();
  await expect(call.getByTestId('call-status')).toHaveText('Call ended');
  await ctx.close();
});

test('no sideways scroll at any size; footer call to action only off the home page (proof screenshots)', async ({ page }) => {
  test.setTimeout(120_000);
  for (const [w, h] of [[390, 844], [768, 1024], [1440, 900], [1920, 1080]]) {
    await open(page, w, h);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(PROOF, `first-screen-${w}.png`) });
  }
  await expect(page.getByText('Ready to put your phone calls on autopilot?')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Give every caller an answer.' })).toHaveCount(1);
  await page.goto('/pricing');
  await expect(page.getByText('Ready to put your phone calls on autopilot?')).toBeVisible({ timeout: 30_000 });
});
