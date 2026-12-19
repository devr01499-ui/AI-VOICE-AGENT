import { test, expect, type Page } from '@playwright/test';
import { stubBackend } from './helpers/dashboard';
import path from 'path';

/**
 * Home page "Aurora" redesign (2026-12-18, owner: "make it more better, you have full freedom, create
 * something unique, remove wireframe"):
 *  - the hero runs under the see-through navbar; the H1 (same words as seoPages.json) and the main
 *    button are on the first screen at laptop, wide and phone sizes
 *  - every heading is readable against its own background
 *  - the voice sphere draws, and the hero play button plays a real preview file
 *  - the hero call scene (2026-12-18, owner: "build this animation so that users understand AI voice
 *    calling agents"): an example call plays through ring, listen, look up, reply and done, and the
 *    tool in use (calendar) shows what it found and that it booked
 *  - the scroll story: the phone follows the step being read and ends on the call summary
 *  - the Lottie animations really paint shapes
 *  - the voice gallery switches language and plays / pauses the real preview files
 *  - reduced motion: everything is shown, still
 *  - no sideways scroll at phone, tablet, laptop and wide sizes; the footer call to action is not
 *    repeated on the home page (other pages keep it)
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/home-redesign');
const H1 = 'Natural-sounding AI voice agents for Indian businesses';

test.beforeEach(async ({ page }) => { await stubBackend(page); });

async function open(page: Page, w: number, h: number) {
  await page.setViewportSize({ width: w, height: h });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: H1 })).toBeVisible({ timeout: 30_000 });
}

/** Number of painted pixels in the sphere canvas (0 = nothing drawn). */
const spherePixels = (page: Page) => page.getByTestId('voice-sphere').first().evaluate((c: HTMLCanvasElement) => {
  const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 16) if (d[i] > 40) n++;
  return n;
});

test('first screen: hero under the navbar, H1 and main button visible, H1 white', async ({ page }) => {
  test.setTimeout(90_000);
  for (const [w, h] of [[1440, 900], [1920, 1080], [1280, 720], [390, 844]]) {
    await open(page, w, h);
    const pos = await page.evaluate(() => {
      const s = document.querySelector('[data-testid=home-hero]')!.getBoundingClientRect();
      const t = document.querySelector('[data-testid=home-hero] h1')!.getBoundingClientRect();
      const n = document.querySelector('nav')!.getBoundingClientRect();
      return { heroTop: s.top, h1Top: t.top, navBottom: n.bottom };
    });
    expect(Math.abs(pos.heroTop)).toBeLessThanOrEqual(2); // the hero starts at the very top, behind the bar
    expect(pos.h1Top).toBeGreaterThan(pos.navBottom); // and its heading starts below the bar
    const cta = page.getByTestId('home-hero').getByRole('button', { name: 'Build your AI agent' });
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
    // Any CSS colour (Tailwind v4 writes faded colours as oklab()) to [r, g, b, alpha] via a 1 px canvas.
    const cv = document.createElement('canvas'); cv.width = cv.height = 1;
    const g = cv.getContext('2d', { willReadFrequently: true })!;
    const rgba = (css: string) => {
      g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = css; g.fillRect(0, 0, 1, 1);
      const d = g.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const bgOf = (el: Element | null): number[] => {
      for (let e = el; e; e = e.parentElement) {
        const c = rgba(getComputedStyle(e).backgroundColor);
        if (c[3] > 0.5) return c.slice(0, 3);
      }
      return [255, 255, 255];
    };
    const out: string[] = [];
    document.querySelectorAll('section h1, section h2, section h3').forEach((h) => {
      const bg = bgOf(h);
      const c = rgba(getComputedStyle(h).color);
      const fg = [0, 1, 2].map((i) => c[i] * c[3] + bg[i] * (1 - c[3])); // faded text over its background
      const a = lum(fg), b = lum(bg);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < 3) out.push(`${(h as HTMLElement).innerText.slice(0, 40)} (${ratio.toFixed(2)})`);
    });
    return out;
  });
  expect(bad).toEqual([]);
});

test('hero: the sphere draws, and play starts a real preview', async ({ page }) => {
  await open(page, 1440, 900);
  await expect.poll(() => spherePixels(page), { timeout: 5_000 }).toBeGreaterThan(200);
  const files: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/previews/')) files.push(new URL(r.url()).pathname); });
  const hero = page.getByTestId('home-hero');
  await hero.getByTestId('hero-play').click();
  await expect(hero.getByRole('button', { name: 'Pause Priya, Hindi voice' })).toBeVisible();
  // one shared player: the gallery card of the same voice shows it playing too
  await expect(page.locator('#voices').getByRole('button', { name: 'Pause Priya, Hindi voice' })).toBeAttached();
  await expect.poll(() => files.includes('/previews/kore_hi.wav'), { timeout: 5_000 }).toBe(true);
  await hero.getByRole('radio', { name: /বাংলা/ }).click(); // switching voice while playing plays the new one
  await expect(hero.getByRole('button', { name: 'Pause Tanu, Bengali voice' })).toBeVisible();
  await expect.poll(() => files.includes('/previews/kore_bn.wav'), { timeout: 5_000 }).toBe(true);
  await page.screenshot({ path: path.join(PROOF, 'hero-1440.png') });
  await hero.getByRole('button', { name: 'Pause Tanu, Bengali voice' }).click();
  await expect(hero.getByRole('button', { name: 'Play Tanu, Bengali voice' })).toBeVisible();
});

test('hero call scene: an example call plays through its five steps and ends booked', async ({ page }) => {
  test.setTimeout(60_000);
  await open(page, 1440, 900);
  const scene = page.getByTestId('call-scene');
  const step = (name: string) => scene.getByRole('list', { name: 'Steps of the example call' }).getByText(name, { exact: true });
  await expect(scene.getByText('Incoming call')).toBeVisible();
  await expect(scene.getByText('Example call · names and numbers are made up')).toBeVisible();
  // the caller speaks, the agent checks the calendar, then answers in Hinglish
  await expect(scene.getByText('Hello, kal shaam ka appointment mil sakta hai?')).toBeVisible({ timeout: 10_000 });
  await expect(scene.getByText('Checking your calendar')).toBeVisible({ timeout: 10_000 });
  await expect(scene.locator('[data-node=calendar]').getByText('6:30 pm is free')).toBeVisible();
  expect(await step('Looks it up').evaluate((el) => getComputedStyle(el).color)).toBe('rgb(253, 186, 116)'); // current step is orange
  await expect(scene.getByText('Haan ji, kal 6:30 baje slot khaali hai. Book kar doon?')).toBeVisible({ timeout: 10_000 });
  await expect(scene.getByText('Appointment booked')).toBeVisible({ timeout: 15_000 });
  await expect(scene.locator('[data-node=whatsapp]').getByText('Confirmation sent')).toBeVisible({ timeout: 6_000 });
  // then the second example: an outgoing call in English that looks something up in the documents
  await expect(scene.getByText('Calling…')).toBeVisible({ timeout: 10_000 });
  await expect(scene.locator('[data-node=docs]').getByText('Found in your price list')).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(PROOF, 'hero-call-scene-1440.png') });
});

test('scroll story: the phone follows the step and ends on the call summary', async ({ page }) => {
  await open(page, 1440, 900);
  const story = page.getByTestId('call-story');
  const phone = page.getByTestId('story-phone');
  const steps = story.locator('li[data-step]');
  await expect(steps).toHaveCount(7);
  const center = async (k: number) => {
    await steps.nth(k).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(700);
  };
  await center(0);
  await expect(phone.getByText('Namaste, Lotus Dental Clinic', { exact: false })).toBeVisible();
  await expect(phone.getByText('Example call')).toBeVisible();
  await center(3);
  await expect(phone.getByText('Added to Google Calendar')).toBeVisible();
  // the phone stays on screen while the steps scroll past it (sticky)
  const box = (await phone.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  await center(6);
  await expect(phone.getByText('Appointment booked')).toBeVisible();
  await expect(phone.getByText('Minutes used')).toBeVisible();
  await page.screenshot({ path: path.join(PROOF, 'story-1440.png') });
});

test('the Lottie animations paint real shapes', async ({ page }) => {
  test.setTimeout(90_000); // scrolls the whole page, slow on a machine without a graphics card
  await open(page, 1440, 900);
  // the player loads after the page is idle; scroll through so every section mounts its animation
  const H = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < H; y += 700) { await page.evaluate((yy) => window.scrollTo(0, yy), y); await page.waitForTimeout(200); }
  await page.getByTestId('call-story').locator('li[data-step="6"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  // phone voice bars, the call summary tick and the one-model rings
  await expect.poll(async () => page.evaluate(() => Array.from(document.querySelectorAll('svg[preserveAspectRatio]')).filter((s) => {
    const g = s.querySelector('g');
    const r = g?.getBoundingClientRect();
    return s.querySelectorAll('path').length >= 2 && !!r && r.width > 4 && r.height > 4;
  }).length), { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
});

test('voice gallery: switch language, play and pause the real files', async ({ page }) => {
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

test('reduced motion: everything is shown, still', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await stubBackend(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: H1 })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => spherePixels(page), { timeout: 5_000 }).toBeGreaterThan(200); // one still frame
  const scene = page.getByTestId('call-scene'); // the hero call stands still on its booked moment
  await expect(scene.getByText('Appointment booked')).toBeVisible();
  await expect(scene.getByText('Haan, kar dijiye.')).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(scene.getByText('Appointment booked')).toBeVisible();
  const phone = page.getByTestId('story-phone');
  await phone.scrollIntoViewIfNeeded();
  await expect(phone.getByText('Namaste, Lotus Dental Clinic', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Give every caller an answer.' })).toBeVisible();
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
  expect(await page.locator('footer').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(5, 8, 7)');
  // the whole public site is dark now (e2e/public-aurora.spec.ts); other pages keep the footer call to action
  await page.goto('/pricing');
  await expect(page.getByText('Ready to put your phone calls on autopilot?')).toBeVisible({ timeout: 30_000 });
  expect(await page.locator('footer').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(5, 8, 7)');
});
