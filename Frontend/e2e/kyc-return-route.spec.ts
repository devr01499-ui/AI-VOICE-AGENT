import { test, expect } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok } from './helpers/dashboard';
import { managedNumbersOn } from './helpers/dashboard';

/**
 * Buyer-journey audit 2026-12-05 (J2): after the carrier's hosted KYC page the customer is sent back
 * to /dashboard/compliance (server/src/routes/kyc.ts redirect_url). That address must open
 * Settings > KYC, not an empty dashboard. Any other unknown /dashboard/<x> opens Agents.
 * Every request leaving the dev server is stubbed.
 */

async function open(page: import('@playwright/test').Page, path: string, viewport = { width: 1440, height: 900 }) {
  await page.setViewportSize(viewport);
  await loginAsTestUser(page);
  await stubBackend(page, {
    ...managedNumbersOn, // covers the managed-number flow (admin switch, off by default)
    '/api/v2/kyc/status': (route) => ok(route, { isVerified: false, kycStatus: 'pending' }),
    '/api/v2/kyc/documents': (route) => ok(route, []),
  });
  await page.goto(path);
}

test('returning from the hosted KYC page opens Settings > KYC', async ({ page }) => {
  await open(page, '/dashboard/compliance');
  await expect(page.getByRole('heading', { name: 'KYC & Regulatory Compliance' })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: '../docs/proof/kyc-return-route-1440.png' });
});

test('returning from the hosted KYC page on a phone opens Settings > KYC', async ({ page }) => {
  await open(page, '/dashboard/compliance', { width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'KYC & Regulatory Compliance' })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: '../docs/proof/kyc-return-route-390.png' });
});

test('an unknown dashboard address opens Agents instead of an empty page', async ({ page }) => {
  await open(page, '/dashboard/no-such-section');
  await expect(page.getByRole('paragraph').filter({ hasText: /^Agents$/ })).toBeVisible({ timeout: 30_000 });
});
