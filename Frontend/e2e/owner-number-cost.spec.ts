import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok } from './helpers/dashboard';

/**
 * TEMPORARY owner view (owner 2026-12-12): the server adds `ownerCost` to each number only for the
 * platform owner's account; the screen shows it, and shows nothing when the field is absent
 * (every customer). Server side: server/scripts/test_owner_number_cost.js.
 */
const BASE = { country: 'IN', region: 'Karnataka', status: 'active', capabilities: { voice: true, sms: false }, aadhaar_verification_required: false, currency: 'INR' };
const OWNER_ITEMS = [
  { ...BASE, id: 'n1', e164: '+918045670001', setup_fee: 100, monthly_fee: 500, ownerCost: { setupFee: 100, monthlyFee: 500, firstCharge: 600, currency: 'INR', minimumCommitmentMonths: 0 } },
  { ...BASE, id: 'n2', e164: '+918045670002', setup_fee: 600, monthly_fee: 500, ownerCost: { setupFee: 600, monthlyFee: 500, firstCharge: 1100, currency: 'INR', minimumCommitmentMonths: 3 } },
  { ...BASE, id: 'n3', e164: '+918045670003', setup_fee: 500, ownerCost: null },
];

async function openPicker(page: Page, items: unknown[], viewport = { width: 1440, height: 900 }) {
  await page.setViewportSize(viewport);
  await loginAsTestUser(page);
  await stubBackend(page, {
    '/api/v2/numbers/search': (route) => ok(route, { results: items, total: items.length, hasMore: false }),
    '/api/v2/numbers/status': (route) => ok(route, { numberLocked: false, number: null }),
    '/api/v2/kyc/status': (route) => ok(route, { isVerified: true, kycStatus: 'verified' }),
  });
  await page.goto('/dashboard/numbers');
  await page.getByRole('button', { name: 'Buy number' }).first().click({ timeout: 30_000 });
  await expect(page.getByText('+918045670001')).toBeVisible({ timeout: 15_000 });
}

test('owner sees the exact carrier setup, monthly and first charge per number', async ({ page }) => {
  await openPicker(page, OWNER_ITEMS);
  const panels = page.getByTestId('owner-carrier-cost');
  await expect(panels).toHaveCount(3);
  await expect(panels.nth(0)).toContainText('Setup ₹100 once · Monthly ₹500/mo');
  await expect(panels.nth(0)).toContainText('Debited at purchase: ₹600 (setup + first month)');
  await expect(panels.nth(1)).toContainText('Setup ₹600 once · Monthly ₹500/mo');
  await expect(panels.nth(1)).toContainText('Debited at purchase: ₹1,100');
  await expect(panels.nth(1)).toContainText('Minimum commitment: 3 months');
  await expect(panels.nth(2)).toHaveText('Vobiz cost: not provided by the carrier');
  await expect(panels.nth(0)).toContainText('GST not stated');
  await page.screenshot({ path: '../docs/proof/owner-number-cost-1440.png' });
});

test('owner view fits a phone screen', async ({ page }) => {
  await openPicker(page, OWNER_ITEMS, { width: 390, height: 844 });
  await expect(page.getByTestId('owner-carrier-cost').first()).toBeVisible();
  await page.getByTestId('owner-carrier-cost').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: '../docs/proof/owner-number-cost-390.png' });
});

test('a customer (no ownerCost from the server) sees no carrier cost at all', async ({ page }) => {
  await openPicker(page, OWNER_ITEMS.map((item) => { const copy: Record<string, unknown> = { ...item }; delete copy.ownerCost; return copy; }));
  await expect(page.getByTestId('owner-carrier-cost')).toHaveCount(0);
  await expect(page.getByText(/Vobiz/i)).toHaveCount(0);
  await expect(page.getByText(/₹600|₹1,100/)).toHaveCount(0);
});
