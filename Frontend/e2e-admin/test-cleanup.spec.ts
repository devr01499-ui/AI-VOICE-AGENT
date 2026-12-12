import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { signInAsStaff, STAFF } from './helpers';

/**
 * Test data cleanup page (owner request 2026-12-12, docs/TEST_DATA_CLEANUP.md): nothing pre-ticked,
 * protected accounts cannot be ticked, typed DELETE + reason, results with the carrier sub-accounts
 * to remove by hand, test payments tab, hidden from non-owners. The admin API is stubbed; the server
 * rules are tested in server/scripts/test_test_data_cleanup.js.
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/cleanup');
const TEST_ID = '11111111-1111-4111-8111-111111111111';
const REAL_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = '33333333-3333-4333-8333-333333333333';
const PAY_ID = '44444444-4444-4444-8444-444444444444';

const account = (id: string, email: string, extra: object = {}) => ({
  id, email, fullName: 'Person', accountType: 'free', accountStatus: 'active', createdAt: '2026-12-01T06:00:00Z',
  payments: { count: 0, amountInr: 0 }, numbers: 0, calls: 0, signals: [] as string[], likelyTest: false, protected: null as string | null, ...extra,
});

async function openCleanup(page: Page, role = 'owner') {
  await signInAsStaff(page);
  const calls: Array<{ method: string; path: string; body: any }> = [];
  let deleted = false;
  await page.route('http://localhost:3001/api/v2/admin/**', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const body = req.postDataJSON?.() ?? null;
    calls.push({ method: req.method(), path: url.pathname + url.search, body });
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status < 400 ? { success: true, data } : data) });
    const p = url.pathname.replace('/api/v2/admin', '');
    if (p === '/me') return json({ ...STAFF, role, permissions: role === 'owner' ? ['customers:view', 'data:test_cleanup', 'payments:view'] : ['customers:view'] });
    if (p === '/cleanup/accounts') {
      const all = url.searchParams.get('filter') === 'all';
      const rows = [
        ...(deleted ? [] : [account(TEST_ID, 'e2e-buyer@example.org', { signals: ['test email domain'], likelyTest: true, payments: { count: 1, amountInr: 1 }, numbers: 1 })]),
        ...(all ? [account(REAL_ID, 'asha@sunrise.in'), account(OWNER_ID, 'owner@claritiy.in', { accountType: 'admin', protected: 'The platform owner account cannot be deleted.' })] : []),
      ];
      return json({ total: rows.length, page: 1, pageSize: 50, rows });
    }
    if (p === '/cleanup/accounts/delete') {
      deleted = true;
      return json({ deleted: 1, results: [{ userId: TEST_ID, email: 'e2e-buyer@example.org', outcome: 'deleted', numbersReleased: ['+918000000001'], carrierSubAccounts: [{ carrier: 'Vobiz', id: 'SA_TEST123' }] }], carrierSubAccounts: [{ carrier: 'Vobiz', id: 'SA_TEST123', email: 'e2e-buyer@example.org' }] });
    }
    if (p === '/cleanup/payments') {
      return json({ total: 1, page: 1, pageSize: 50, totalAmountInr: 3799, rows: [{ id: PAY_ID, userId: REAL_ID, orderId: 'order_1', paymentId: 'pay_trial_1', planName: 'Starter', amount: 3799, status: 'completed', source: 'self_serve', invoiceNo: 'CLR-FY26-27-0001', createdAt: '2026-12-05T06:00:00Z', customer: { id: REAL_ID, email: 'asha@sunrise.in', fullName: 'Asha' } }] });
    }
    if (p === '/cleanup/payments/delete') return json({ deleted: 1, amountInr: 3799 });
    return json([]);
  });
  await page.goto('/cleanup');
  return calls;
}

test('owner deletes a test account: nothing pre-ticked, protected rows locked, typed DELETE, sub-accounts listed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await openCleanup(page);
  await expect(page.getByRole('heading', { name: 'Test data cleanup' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('link', { name: /Test data cleanup/ }).or(page.getByRole('button', { name: /Test data cleanup/ })).first()).toBeVisible();
  const box = page.getByRole('checkbox', { name: 'Select e2e-buyer@example.org' });
  await expect(box).not.toBeChecked();
  await expect(page.getByRole('button', { name: /Delete .*selected/ })).toBeDisabled();
  // All accounts: the real one is offered unticked; the platform owner cannot be ticked at all.
  await page.getByRole('button', { name: 'All accounts' }).click();
  await expect(page.getByText('asha@sunrise.in')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Select asha@sunrise.in' })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Select owner@claritiy.in' })).toHaveCount(0);
  await expect(page.getByText('The platform owner account cannot be deleted.')).toBeVisible();
  await page.getByRole('button', { name: 'Looks like a test' }).click();
  await page.getByRole('checkbox', { name: 'Select e2e-buyer@example.org' }).check();
  await page.screenshot({ path: path.join(PROOF, 'cleanup-accounts-1440.png') });
  await page.getByRole('button', { name: 'Delete 1 selected' }).click();
  const dlg = page.getByRole('dialog', { name: 'Delete 1 account for good?' });
  const go = dlg.getByRole('button', { name: 'Delete for good' });
  await expect(go).toBeDisabled();
  await dlg.getByLabel('Reason (saved in the audit log)').fill('test accounts made before launch');
  await dlg.getByLabel('Type DELETE to confirm').fill('delete');
  await expect(go).toBeDisabled();
  await dlg.getByLabel('Type DELETE to confirm').fill('DELETE');
  await go.click();
  await expect(page.getByText('1 account deleted.')).toBeVisible();
  await expect(page.getByTestId('carrier-subaccounts')).toContainText('Vobiz: SA_TEST123');
  const post = calls.find((c) => c.method === 'POST' && c.path === '/api/v2/admin/cleanup/accounts/delete')!;
  expect(post.body).toEqual({ userIds: [TEST_ID], confirm: 'DELETE', reason: 'test accounts made before launch' });
  await page.screenshot({ path: path.join(PROOF, 'cleanup-done-1440.png') });
});

test('owner deletes a trial payment; phone width has no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const calls = await openCleanup(page);
  await expect(page.getByRole('heading', { name: 'Test data cleanup' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('tab', { name: 'Test payments' }).click();
  await expect(page.getByText('pay_trial_1')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Select payment pay_trial_1' }).check();
  await page.getByRole('button', { name: /Delete 1 selected/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Delete 1 payment for good?' });
  await dlg.getByLabel('Reason (saved in the audit log)').fill('trial payment, no real money');
  await dlg.getByLabel('Type DELETE to confirm').fill('DELETE');
  await dlg.getByRole('button', { name: 'Delete for good' }).click();
  await expect(page.getByText(/1 payment deleted/)).toBeVisible();
  expect(calls.find((c) => c.path === '/api/v2/admin/cleanup/payments/delete')!.body.paymentIds).toEqual([PAY_ID]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: path.join(PROOF, 'cleanup-payments-390.png') });
});

test('non-owner staff never see the page or the menu item', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await openCleanup(page, 'admin');
  await expect(page.getByRole('heading', { name: 'Test data cleanup' })).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText('Test data cleanup')).toHaveCount(0);
  expect(calls.some((c) => c.path.startsWith('/api/v2/admin/cleanup'))).toBe(false);
});

test('owner pastes a list of emails: exact matches ticked, protected and unknown shown, deleted 25 at a time', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAsStaff(page);
  const ids = Array.from({ length: 30 }, (_, i) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`);
  const rows = ids.map((id, i) => account(id, `e2e_test_${i}@claritiyvoice.com`, { accountType: i === 0 ? 'admin' : 'developer', ...(i === 0 ? { protected: 'Admin-type account that holds a phone number or carrier sub-account (it may be the company\'s). Release the number first.' } : {}) }));
  const deleteBodies: any[] = [];
  let matchBody: any = null;
  await page.route('http://localhost:3001/api/v2/admin/**', (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace('/api/v2/admin', '');
    const json = (data: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data }) });
    if (p === '/me') return json({ ...STAFF, role: 'owner', permissions: ['customers:view', 'data:test_cleanup'] });
    if (p === '/cleanup/accounts') return json({ total: 0, page: 1, pageSize: 50, rows: [] });
    if (p === '/cleanup/accounts/match') { matchBody = req.postDataJSON(); return json({ rows, notFound: ['gone@claritiyvoice.com'] }); }
    if (p === '/cleanup/accounts/delete') {
      const b = req.postDataJSON(); deleteBodies.push(b);
      return json({ deleted: b.userIds.length, results: b.userIds.map((id: string) => ({ userId: id, email: null, outcome: 'deleted', numbersReleased: [], carrierSubAccounts: [] })), carrierSubAccounts: [] });
    }
    return json([]);
  });
  await page.goto('/cleanup');
  await expect(page.getByRole('heading', { name: 'Test data cleanup' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Paste emails' }).click();
  const dlg = page.getByRole('dialog', { name: 'Paste the accounts to delete' });
  // Rows copied straight from the Customers page, with a repeated email and noise.
  const pasted = rows.map((r) => `E2E Test User\n${r.email.toUpperCase()}\ndeveloper\tactive\tnone\n750\nmin remaining\nCustomer 360`).join('\n') + '\ne2e_test_1@claritiyvoice.com\ngone@claritiyvoice.com\nPage 3 of 4 (71 total)';
  await dlg.getByLabel('Emails').fill(pasted);
  await expect(dlg.getByText('31 email addresses found.', { exact: false })).toBeVisible();
  await dlg.getByRole('button', { name: 'Find these accounts' }).click();
  expect(matchBody.text.split('\n')).toHaveLength(31);
  const summary = page.getByTestId('pasted-summary');
  await expect(summary).toContainText('30 of 31 pasted emails have an account here; 1 cannot be deleted');
  await expect(summary).toContainText('gone@claritiyvoice.com');
  await expect(page.getByRole('checkbox', { name: 'Select e2e_test_0@claritiyvoice.com' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Select e2e_test_5@claritiyvoice.com' })).toBeChecked();
  await page.getByRole('checkbox', { name: 'Select e2e_test_5@claritiyvoice.com' }).uncheck();
  await page.screenshot({ path: path.join(PROOF, 'cleanup-pasted-1440.png') });
  await page.getByRole('button', { name: 'Delete 28 selected' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete 28 accounts for good?' });
  await confirm.getByLabel('Reason (saved in the audit log)').fill('test accounts from the owner list');
  await confirm.getByLabel('Type DELETE to confirm').fill('DELETE');
  await confirm.getByRole('button', { name: 'Delete for good' }).click();
  await expect(page.getByText('28 accounts deleted.')).toBeVisible();
  expect(deleteBodies.map((b) => b.userIds.length)).toEqual([25, 3]);
  expect(deleteBodies.flatMap((b) => b.userIds)).not.toContain(ids[5]);
  expect(deleteBodies.flatMap((b) => b.userIds)).not.toContain(ids[0]);
  // What is left in the pasted list: the protected one and the unticked one.
  await expect(page.getByText('e2e_test_5@claritiyvoice.com')).toBeVisible();
  await expect(page.getByText('e2e_test_7@claritiyvoice.com')).toHaveCount(0);
});
