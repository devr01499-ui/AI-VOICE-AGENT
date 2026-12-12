import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { signInAsStaff, STAFF } from './helpers';

/**
 * "Delete user" on a customer's page (owner request 2026-12-12, docs/TEST_DATA_CLEANUP.md): shows what
 * will be deleted, needs a reason and the customer's email typed, an extra tick when the account has
 * payments, then lists the carrier sub-account to remove by hand and goes back to Customers. Hidden from
 * roles without customers:delete. The admin API is stubbed; the server rules are tested in
 * server/scripts/test_test_data_cleanup.js (T9, T10).
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/cleanup');
const ID = '55555555-5555-4555-8555-555555555555';
const EMAIL = 'asha@sunrise.in';

const customer = {
  id: ID, email: EMAIL, fullName: 'Asha Rao', accountStatus: 'active', accountType: 'starter', planExpiresAt: null,
  createdAt: '2026-12-01T06:00:00Z', lastSeenAt: null, minutesRemainingSeconds: 0, totalMinutesConsumed: 0, billingBalance: 0,
  contactNumber: null, companyGstin: null, stats: { agentsCount: 2, callsCount: 14, totalSpentInr: 3799 },
  kyc: null, kycDocuments: [], phoneNumbers: [], adminProfile: null, vobizSubAccount: null,
};

async function openCustomer(page: Page, permissions: string[], payments = { count: 1, amountInr: 3799 }) {
  await signInAsStaff(page);
  const calls: Array<{ method: string; path: string; body: any }> = [];
  await page.route('http://localhost:3001/api/v2/admin/**', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const body = req.postDataJSON?.() ?? null;
    const p = url.pathname.replace('/api/v2/admin', '');
    calls.push({ method: req.method(), path: p, body });
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status < 400 ? { success: true, data } : data) });
    if (p === '/me') return json({ ...STAFF, role: 'admin', permissions });
    if (p === `/customers/${ID}`) return json(customer);
    if (p === `/customers/${ID}/delete-preview`) {
      return json({ id: ID, email: EMAIL, name: 'Asha Rao', payments, numbers: 1, calls: 14, agents: 2, carrierSubAccounts: [{ carrier: 'Vobiz', id: 'SA_ASHA1' }], protected: null });
    }
    if (p === `/customers/${ID}/delete`) {
      return json({ userId: ID, email: EMAIL, outcome: 'deleted', numbersReleased: ['+918000000002'], carrierSubAccounts: [{ carrier: 'Vobiz', id: 'SA_ASHA1' }] });
    }
    return json([]);
  });
  await page.goto(`/customers/${ID}`);
  await expect(page.getByText(EMAIL).first()).toBeVisible({ timeout: 30_000 });
  return calls;
}

test('admin deletes a customer: reason, typed email and payments tick required; sub-account listed; back to Customers', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await openCustomer(page, ['customers:view', 'customers:delete']);
  await page.getByTestId('delete-customer').click();
  const dlg = page.getByRole('dialog', { name: 'Delete this customer completely?' });
  await expect(dlg.getByText(/2 agent\(s\), 14 call\(s\)/)).toBeVisible();
  const go = dlg.getByTestId('delete-customer-confirm');
  await expect(go).toBeDisabled();
  await dlg.getByLabel('Reason').fill('customer asked to close the account');
  await dlg.getByLabel("Type the customer's email to confirm").fill('asha@other.in');
  await expect(go).toBeDisabled();
  await dlg.getByLabel("Type the customer's email to confirm").fill('ASHA@sunrise.in');
  await expect(go).toBeDisabled(); // payments not yet acknowledged
  await expect(dlg.getByText(/1 payment\(s\) totalling ₹3,799/)).toBeVisible();
  await dlg.getByTestId('delete-customer-ack').check();
  await expect(go).toBeEnabled();
  await page.screenshot({ path: path.join(PROOF, 'customer-delete-1440.png') });
  await go.click();
  const done = page.getByRole('dialog', { name: 'Customer deleted' });
  await expect(done.getByTestId('delete-customer-subaccounts')).toContainText('SA_ASHA1');
  await expect(done.getByText(/\+918000000002/)).toBeVisible();
  await page.screenshot({ path: path.join(PROOF, 'customer-delete-done-1440.png') });
  const post = calls.find((c) => c.method === 'POST' && c.path === `/customers/${ID}/delete`);
  expect(post?.body).toEqual({ confirmEmail: 'ASHA@sunrise.in', reason: 'customer asked to close the account', deletePayments: true });
  await done.getByRole('button', { name: 'Back to customers' }).click();
  await expect(page).toHaveURL(/\/customers$/);
});

test('no payments: no tick needed; mobile layout', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCustomer(page, ['customers:view', 'customers:delete'], { count: 0, amountInr: 0 });
  await page.getByTestId('delete-customer').click();
  const dlg = page.getByRole('dialog', { name: 'Delete this customer completely?' });
  await expect(dlg.getByTestId('delete-customer-ack')).toHaveCount(0);
  await dlg.getByLabel('Reason').fill('duplicate account');
  await dlg.getByLabel("Type the customer's email to confirm").fill(EMAIL);
  await expect(dlg.getByTestId('delete-customer-confirm')).toBeEnabled();
  await page.screenshot({ path: path.join(PROOF, 'customer-delete-390.png') });
});

test('roles without customers:delete do not see the button', async ({ page }) => {
  await openCustomer(page, ['customers:view', 'customers:suspend']);
  await expect(page.getByTestId('delete-customer')).toHaveCount(0);
});
