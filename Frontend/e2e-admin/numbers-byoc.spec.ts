import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { signInAsStaff, STAFF } from './helpers';

/**
 * Admin console after the KYC / number changes (owner 2026-12-19): numbers show where they come from
 * (own carrier account or Claritiy), a deleted number the carrier still holds says since when and why
 * and can be released again with a reason, own carrier accounts have their own tab, and the KYC page
 * marks own-carrier customers. The admin API is stubbed; the server side is tested in
 * server/scripts/test_admin_numbers_byoc.js.
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/admin-numbers');
const CUST_A = { id: 'cust-a', email: 'asha@sunrise.in', fullName: 'Asha Rao' };
const CUST_B = { id: 'cust-b', email: 'ravi@kirana.in', fullName: 'Ravi Kumar' };

const NUMBERS = [
  {
    id: 'n-own', phoneNumber: '+918045550101', telephonyProvider: 'vobiz', status: 'active', kycStatus: 'verified', purchasedAt: '2026-12-18T05:00:00Z',
    region: 'Bengaluru', source: 'byoc', inboundLinkedAt: '2026-12-18T05:01:00Z', userId: CUST_A.id, user: CUST_A, agent: { id: 'ag1', name: 'Front desk' },
    connection: { id: 'c1', provider: 'vobiz', status: 'active' }, releasePending: null,
  },
  {
    id: 'n-pending', phoneNumber: '+918045550202', telephonyProvider: 'vobiz', status: 'release_pending', kycStatus: 'verified', purchasedAt: '2026-11-02T05:00:00Z',
    region: 'Mumbai', source: 'managed', inboundLinkedAt: null, userId: CUST_B.id, user: CUST_B, agent: null, connection: null,
    releasePending: { since: '2026-12-19T03:30:00Z', reason: 'carrier cool-off after recent calls', retryAfter: '2026-12-30T00:00:00Z' },
  },
  {
    id: 'n-old', phoneNumber: '+918045550303', telephonyProvider: 'vobiz', status: 'active', kycStatus: 'verified', purchasedAt: '2026-10-10T05:00:00Z',
    region: 'Delhi', source: 'managed', inboundLinkedAt: null, userId: CUST_B.id, user: CUST_B, agent: null, connection: null, releasePending: null,
  },
];
const CONNECTIONS = [
  {
    id: 'c1', provider: 'vobiz', status: 'active', authIdMasked: '**********7Q2Z', inboundApplicationReady: true, lastHealthAt: '2026-12-19T03:55:00Z',
    lastHealthError: null, lastBalance: 512.5, balanceCurrency: 'INR', lowBalanceAt: null, connectedAt: '2026-12-18T04:50:00Z', revokedAt: null,
    createdAt: '2026-12-18T04:50:00Z', user: CUST_A, numbers: 1, numbersInboundReady: 1,
  },
  {
    id: 'c2', provider: 'plivo', status: 'invalid_credentials', authIdMasked: '****************K9M1', inboundApplicationReady: true, lastHealthAt: '2026-12-19T03:50:00Z',
    lastHealthError: 'The carrier refused the saved keys (401). Ask the customer to reconnect.', lastBalance: null, balanceCurrency: null, lowBalanceAt: null,
    connectedAt: '2026-12-10T04:50:00Z', revokedAt: null, createdAt: '2026-12-10T04:50:00Z', user: CUST_B, numbers: 0, numbersInboundReady: 0,
  },
];

async function openAdmin(page: Page, permissions: string[]) {
  await signInAsStaff(page);
  const calls: Array<{ method: string; path: string; body: any }> = [];
  const state = { released: false };
  await page.route('http://localhost:3001/api/v2/admin/**', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace('/api/v2/admin', '');
    calls.push({ method: req.method(), path: p, body: req.postDataJSON?.() ?? null });
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/me') return json({ success: true, data: { ...STAFF, role: 'admin', permissions } });
    if (p === '/numbers') return json({ success: true, data: state.released ? NUMBERS.filter((n) => n.id !== 'n-pending') : NUMBERS });
    if (p === '/carrier-connections') return json({ success: true, data: CONNECTIONS, summary: { managedNumbers: false, byStatus: { active: 1, invalid_credentials: 1 } } });
    if (p === '/numbers/n-pending/retry-release') {
      state.released = true;
      return json({ success: true, data: { released: true, retryAfter: null, reason: null } });
    }
    if (p.startsWith('/kyc')) {
      return json({
        success: true,
        data: [{ id: CUST_A.id, email: CUST_A.email, fullName: CUST_A.fullName, accountType: 'starter', planExpiresAt: null, carrierKyc: null, businessKyc: null, documents: [], numbersWaitingOnKyc: 0, numbersTotal: 1, ownCarrier: { provider: 'vobiz', status: 'active' } }],
        summary: { byStatus: {}, callsBlocked: 0, notStarted: 0, managedNumbers: false },
        pagination: { page: 1, limit: 25, total: 1, totalPages: 1 },
      });
    }
    return json({ success: true, data: [] });
  });
  return calls;
}

test('numbers: source, deleted number held by the carrier, release again with a reason', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await openAdmin(page, ['customers:view', 'numbers:activate']);
  await page.goto('/numbers');
  const own = page.getByTestId('admin-number-n-own');
  await expect(own).toBeVisible({ timeout: 30_000 });
  await expect(own.getByText('Own carrier account')).toBeVisible();
  await expect(own.getByText(/Vobiz · Connected · incoming calls linked/)).toBeVisible();
  await expect(page.getByTestId('managed-numbers-note')).toContainText('Claritiy-managed numbers are OFF');

  const pending = page.getByTestId('admin-number-n-pending');
  await expect(pending.getByText('Deleted · carrier still holds it')).toBeVisible();
  await expect(pending.getByText('Carrier: carrier cool-off after recent calls')).toBeVisible();
  await expect(pending.getByText(/Carrier allows release after/)).toBeVisible();
  await expect(page.getByText(/1 deleted number is still held by the carrier/)).toBeVisible();
  await page.screenshot({ path: path.join(PROOF, 'numbers-1440.png'), fullPage: true });

  // Filter: only deleted numbers still held.
  await page.getByRole('button', { name: 'Deleted, carrier still holds (1)' }).click();
  await expect(page.getByTestId('admin-number-n-own')).toHaveCount(0);
  await expect(pending).toBeVisible();

  await pending.getByRole('button', { name: /Release again now/ }).click();
  const dlg = page.getByRole('dialog', { name: /Release \+918045550202 again now/ });
  const go = dlg.getByRole('button', { name: 'Release now' });
  await expect(go).toBeDisabled();
  await dlg.locator('textarea').fill('cool-off date has passed');
  await go.click();
  await expect(page.getByText('+918045550202: the carrier released it, and it is removed.')).toBeVisible();
  await expect(page.getByTestId('admin-number-n-pending')).toHaveCount(0);
  const post = calls.find((c) => c.method === 'POST' && c.path === '/numbers/n-pending/retry-release');
  expect(post?.body).toEqual({ reason: 'cool-off date has passed' });
});

test('numbers: without numbers:activate there is no release button', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAdmin(page, ['customers:view']);
  await page.goto('/numbers');
  await expect(page.getByTestId('admin-number-n-pending')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: /Release again now/ })).toHaveCount(0);
});

test('own carrier accounts tab: status, health error, balance, numbers; no keys', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAdmin(page, ['customers:view']);
  await page.goto('/numbers');
  await page.getByRole('button', { name: /Own carrier accounts \(2\)/ }).click();
  const ok = page.getByTestId('admin-connection-c1');
  await expect(ok.getByText('Connected')).toBeVisible();
  await expect(ok.getByText('512.50 INR')).toBeVisible();
  await expect(ok.getByText('1 with incoming calls linked')).toBeVisible();
  await expect(ok.getByText('Auth ID **********7Q2Z')).toBeVisible();
  const bad = page.getByTestId('admin-connection-c2');
  await expect(bad.getByText('Keys no longer work')).toBeVisible();
  await expect(bad.getByText(/refused the saved keys/)).toBeVisible();
  await page.screenshot({ path: path.join(PROOF, 'carrier-accounts-1440.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(ok).toBeVisible();
  await page.screenshot({ path: path.join(PROOF, 'carrier-accounts-390.png'), fullPage: true });
});

test('KYC page: own-carrier customer marked, managed-numbers-off note', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAdmin(page, ['customers:view']);
  await page.goto('/kyc');
  await expect(page.getByTestId('kyc-managed-off-note')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('kyc-own-carrier')).toContainText('Own carrier account (Vobiz, connected): KYC done with that carrier');
  await expect(page.getByText('Not started', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: path.join(PROOF, 'kyc-1440.png'), fullPage: true });
});

test('numbers page on a phone: no sideways page scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAdmin(page, ['customers:view', 'numbers:activate']);
  await page.goto('/numbers');
  await expect(page.getByTestId('admin-number-n-pending')).toBeVisible({ timeout: 30_000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: path.join(PROOF, 'numbers-390.png'), fullPage: true });
});
