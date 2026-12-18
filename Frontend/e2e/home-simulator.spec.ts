import { test, expect } from '@playwright/test';
import { stubBackend } from './helpers/dashboard';
import path from 'path';

/**
 * Home page sample-conversation simulator (2026-12-02, owner: "first impression is last
 * impression"; since the 2026-12-18 redesign it sits under the "Sample conversations" tab of the
 * "Hear it for yourself" section):
 *  - the voice orb is drawn (the old lottie file rendered nothing and left an empty space)
 *  - pause stops the conversation; play resumes it
 *  - every turn of every sample is reachable (the EMI sample has 5 turns; only 3 were ever shown)
 *  - no copy claims the agent is human
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof');

test.beforeEach(async ({ page }) => { await stubBackend(page); });

test('voice simulator: orb drawn, pause works, all turns reachable, honest copy', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const heading = page.getByRole('heading', { name: /Real voices, in the language/ });
  await heading.scrollIntoViewIfNeeded({ timeout: 30_000 });
  await page.locator('#voices').getByRole('tab', { name: 'Sample conversations' }).click();
  const orb = page.getByTestId('simulator-orb');
  await orb.scrollIntoViewIfNeeded();
  const box = (await orb.boundingBox())!;
  expect(box.width).toBeGreaterThan(150);
  expect(await orb.locator('span').count()).toBeGreaterThanOrEqual(4); // rings and core are drawn

  // pause: the turn stays put
  await page.getByRole('button', { name: 'Pause conversation' }).click();
  const turn = page.getByText(/^Turn \d of \d$/);
  const before = await turn.innerText();
  await page.waitForTimeout(5_000);
  expect(await turn.innerText()).toBe(before);
  await page.getByRole('button', { name: 'Play conversation' }).click();
  await expect.poll(() => turn.innerText(), { timeout: 6_000 }).not.toBe(before);

  // the EMI sample shows all 5 turns
  await page.getByRole('button', { name: 'EMI Pre-Due Reminder' }).click();
  await expect(turn).toHaveText('Turn 1 of 5');
  await page.getByRole('button', { name: 'Show turn 5' }).click();
  await expect(turn).toHaveText('Turn 5 of 5');
  await expect(page.getByText('kal ka note kar liya', { exact: false })).toBeVisible();

  await expect(page.getByText('says it is an AI when asked', { exact: false })).toBeVisible();
  await expect(page.getByText(/indistinguishable/i)).toHaveCount(0);
  await expect(page.getByText(/positive ROI/i)).toHaveCount(0);
  await orb.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(PROOF, 'home-simulator-1440.png') });
});
