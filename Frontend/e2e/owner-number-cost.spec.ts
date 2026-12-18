import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, managedNumbersOn } from './helpers/dashboard';

/**
 * Number prices (owner 2026-12-12). Everyone sees each number's monthly rate and setup fee, marked as
 * included in the plan (`numberRate`). TEMPORARY owner view: the server adds `ownerCost` only for the
 * platform owner's account; the purple box shows nothing when the field is absent (every customer).
 * Server side: server/scripts/test_owner_number_cost.js.
 */
const BASE = { country: 'IN', region: 'Karnataka', status: 'active', capabilities: { voice: true, sms: false }, aadhaar_verification_required: false, currency: 'INR' };
const OWNER_ITEMS = [
  { ...BASE, id: 'n1', e164: '+918045670001', setup_fee: 100, monthly_fee: 500, numberRate: { monthlyFee: 500, setupFee: 100, currency: 'INR' }, ownerCost: { setupFee: 100, monthlyFee: 500, firstCharge: 600, currency: 'INR', minimumCommitmentMonths: 0 } },
  { ...BASE, id: 'n2', e164: '+918045670002', setup_fee: 600, monthly_fee: 500, numberRate: { monthlyFee: 500, setupFee: 600, currency: 'INR' }, ownerCost: { setupFee: 600, monthlyFee: 500, firstCharge: 1100, currency: 'INR', minimumCommitmentMonths: 3 } },
  { ...BASE, id: 'n3', e164: '+918045670003', setup_fee: 500, numberRate: null, ownerCost: null },
];

async function openPicker(page: Page, items: unknown[], viewport = { width: 1440, height: 900 }) {
  await page.setViewportSize(viewport);
  await loginAsTestUser(page);
  await stubBackend(page, {
    ...managedNumbersOn, // the number picker belongs to the managed-number flow (admin switch, off by default)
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

async function openAsCustomer(page: Page, viewport?: { width: number; height: number }) {
  await openPicker(page, OWNER_ITEMS.map((item) => { const copy: Record<string, unknown> = { ...item }; delete copy.ownerCost; return copy; }), viewport);
}

test('a customer sees each number\'s monthly rate and setup, included in the plan, and no carrier details', async ({ page }) => {
  await openAsCustomer(page);
  const rates = page.getByTestId('number-rate');
  await expect(rates).toHaveCount(2);
  await expect(rates.nth(0)).toContainText('₹500/month');
  await expect(rates.nth(0)).toContainText('₹100 one-time setup');
  await expect(rates.nth(0)).toContainText('Included in your plan · you pay ₹0');
  await expect(rates.nth(1)).toContainText('₹500/month');
  await expect(rates.nth(1)).toContainText('₹600 one-time setup');
  await expect(page.getByText('Included in Plan')).toHaveCount(1); // the number without a known rate keeps the old text
  await expect(page.getByTestId('owner-carrier-cost')).toHaveCount(0);
  await expect(page.getByText(/Vobiz/i)).toHaveCount(0);
  await expect(page.getByText(/Debited at purchase|₹1,100/)).toHaveCount(0);
  await page.screenshot({ path: '../docs/proof/number-rate-customer-1440.png' });
});

test('the customer rate fits a phone screen and shows on the chosen number', async ({ page }) => {
  await openAsCustomer(page, { width: 390, height: 844 });
  await page.getByTestId('number-rate').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: '../docs/proof/number-rate-customer-390.png' });
  await page.getByRole('button', { name: 'Select Number' }).first().click();
  await expect(page.getByTestId('number-rate').first()).toContainText('₹500/month');
  await expect(page.getByTestId('number-rate').first()).toContainText('Included in your plan · you pay ₹0');
});
