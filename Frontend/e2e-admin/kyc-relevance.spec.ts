import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { signInAsStaff, STAFF } from './helpers';

/**
 * Claritiy KYC only where it has an outcome (owner 2026-12-19: "in admin panel there is still kyc
 * verification and calls blocked ... users are directly sourcing the numbers from vobiz ... they did
 * kyc, that's why they got the numbers and can make the calls"). With Claritiy-managed numbers off and
 * no such number in service, the KYC menu item is hidden; a customer on their own carrier account
 * shows "Claritiy KYC: not needed", never "calls blocked"; numbers on their own carrier show
 * "own carrier" in the KYC column. The admin API is stubbed; the server side is tested in
 * server/scripts/test_admin_kyc_relevance.js.
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/admin-kyc-relevance');
const ID = '66666666-6666-4666-8666-666666666666';
const EMAIL = 'asha@sunrise.in';

function customerBody(kycNeeded: boolean) {
  return {
    id: ID, email: EMAIL, fullName: 'Asha Rao', accountStatus: 'active', accountType: 'starter', planExpiresAt: null,
    createdAt: '2026-12-01T06:00:00Z', lastSeenAt: null, minutesRemainingSeconds: 0, totalMinutesConsumed: 0, billingBalance: 0,
    contactNumber: null, companyGstin: null, stats: { agentsCount: 2, callsCount: 14, totalSpentInr: 3799 },
    kyc: { status: kycNeeded ? 'pending' : 'not_started', callsBlocked: kycNeeded, source: 'own', simulated: false, checkedAt: null },
    kycNeeded,
    kycDocuments: [],
    phoneNumbers: kycNeeded
      ? [{ id: 'n-m', phoneNumber: '+918045550303', status: 'active', kycStatus: 'pending', source: 'managed', telephonyProvider: 'vobiz' }]
      : [{ id: 'n-own', phoneNumber: '+918045550101', status: 'active', kycStatus: 'verified', source: 'byoc', telephonyProvider: 'vobiz' }],
    carrierConnections: kycNeeded ? [] : [{ id: 'c1', provider: 'vobiz', status: 'active', lastHealthAt: '2026-12-19T03:55:00Z', lastBalance: 512.5, balanceCurrency: 'INR', lastHealthError: null }],
    adminProfile: null,
    vobizSubAccount: kycNeeded ? { kycStatus: 'pending' } : null,
  };
}

async function openAdmin(page: Page, opts: { kycInUse: boolean; kycNeeded?: boolean }) {
  await signInAsStaff(page);
  await page.route('http://localhost:3001/api/v2/admin/**', (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname.replace('/api/v2/admin', '');
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/me') {
      return json({ success: true, data: { ...STAFF, role: 'admin', permissions: ['customers:view', 'numbers:activate', 'kyc:recheck'], managedNumbers: false, kycInUse: opts.kycInUse } });
    }
    if (p === `/customers/${ID}`) return json({ success: true, data: customerBody(!!opts.kycNeeded) });
    if (p === '/numbers') {
      return json({
        success: true,
        data: [{
          id: 'n-own', phoneNumber: '+918045550101', telephonyProvider: 'vobiz', status: 'active', kycStatus: 'verified', purchasedAt: '2026-12-18T05:00:00Z',
          region: 'Bengaluru', source: 'byoc', inboundLinkedAt: '2026-12-18T05:01:00Z', userId: ID, user: { id: ID, email: EMAIL, fullName: 'Asha Rao' },
          agent: null, connection: { id: 'c1', provider: 'vobiz', status: 'active' }, releasePending: null,
        }],
      });
    }
    if (p === '/carrier-connections') return json({ success: true, data: [], summary: { managedNumbers: false, byStatus: {} } });
    if (p === '/provisioning-alerts') {
      return json({ success: true, data: { failedOrders: [], systemAlerts: [], verifiedUsersWithoutNumber: [{ userId: 'u9', fullName: 'Old Case', email: 'old@case.in', verifiedAt: '2026-11-01T00:00:00Z' }], managedNumbers: false } });
    }
    return json({ success: true, data: [] });
  });
}

const menu = (page: Page) => page.getByRole('complementary', { name: 'Console menu' });

test('KYC menu item hidden when Claritiy KYC has no outcome, shown when it does', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAdmin(page, { kycInUse: false });
  await page.goto('/customers');
  await expect(menu(page).getByRole('button', { name: 'Customers', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(menu(page).getByRole('button', { name: 'KYC', exact: true })).toHaveCount(0);

  const page2 = await page.context().newPage();
  await page2.setViewportSize({ width: 1440, height: 900 });
  await openAdmin(page2, { kycInUse: true });
  await page2.goto('/customers');
  await expect(menu(page2).getByRole('button', { name: 'KYC', exact: true })).toBeVisible({ timeout: 30_000 });
  await page2.close();
});

test('customer on their own carrier: "Claritiy KYC: not needed", no "calls blocked", no re-check', async ({ page }) => {
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await openAdmin(page, { kycInUse: false, kycNeeded: false });
    await page.goto(`/customers/${ID}`);
    const note = page.getByTestId('kyc-not-needed');
    await expect(note).toBeVisible({ timeout: 30_000 });
    await expect(note).toContainText('Claritiy KYC: not needed.');
    await expect(note).toContainText('own carrier account');
    await expect(page.getByText('calls blocked')).toHaveCount(0);
    await expect(page.getByText('Carrier KYC:')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Re-check now' })).toHaveCount(0);
    await expect(page.getByText('No KYC documents uploaded yet.')).toHaveCount(0);
    await expect(page.getByTestId('customer-own-carrier')).toBeVisible();
    await note.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(PROOF, `customer-own-carrier-${w}.png`) });
  }
});

test('customer with a Claritiy-managed number in service still shows "calls blocked"', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAdmin(page, { kycInUse: true, kycNeeded: true });
  await page.goto(`/customers/${ID}`);
  await expect(page.getByText('Carrier KYC:')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('· calls blocked')).toBeVisible();
  await expect(page.getByTestId('kyc-not-needed')).toHaveCount(0);
});

test('numbers: own-carrier number shows "own carrier" for KYC; no "KYC verified, no number" list with the switch off', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAdmin(page, { kycInUse: false });
  await page.goto('/numbers');
  await expect(page.getByTestId('number-kyc-own-carrier')).toHaveText(/own carrier/i, { timeout: 30_000 });
  await page.screenshot({ path: path.join(PROOF, 'numbers-own-carrier-1440.png') });
  await page.getByRole('button', { name: /Alerts \/ Failed Provisioning/ }).click();
  await expect(page.getByTestId('kyc-no-number-hidden')).toBeVisible();
  await expect(page.getByText('KYC-Verified Customers With No Phone Number')).toHaveCount(0);
  await expect(page.getByText('old@case.in')).toHaveCount(0);
});
