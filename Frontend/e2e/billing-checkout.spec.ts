import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, json } from './helpers/dashboard';

/**
 * Issue B13 — the plan checkout shows success ONLY after the server confirmed the payment with
 * the gateway. A browser-side "payment done" from the checkout widget alone never upgrades
 * anything; a pending confirmation says so; the browser never sends a price.
 */

async function openBilling(page: Page, verify: (route: any) => unknown) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await page.addInitScript(() => {
    localStorage.setItem('token', 'test-session-token');
    // Fake checkout widget: "pays" immediately and hands back ids + signature like Razorpay does.
    (window as any).Razorpay = function (opts: any) {
      return {
        on() {},
        open() {
          (window as any).__checkoutOpened = { order_id: opts.order_id, amount: opts.amount, key: opts.key };
          setTimeout(() => opts.handler({ razorpay_order_id: opts.order_id, razorpay_payment_id: 'pay_test_1', razorpay_signature: 'sig_from_widget' }), 10);
        },
      };
    };
  });
  const dialogs: string[] = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  const seen = await stubBackend(page, {
    '/api/v2/billing/create-plan-order': (route) => ok(route, { id: 'order_test_1', orderId: 'order_test_1', amount: 379900, currency: 'INR', keyId: 'rzp_test_public' }),
    '/api/v2/billing/verify-plan': verify,
  });
  await page.goto('/dashboard/billing');
  await page.getByRole('button', { name: 'Purchase Startup Plan' }).click({ timeout: 30_000 });
  return { seen, dialogs };
}

test('success is shown only after the server confirms the payment; no price is sent', async ({ page }) => {
  const { seen, dialogs } = await openBilling(page, (route) => ok(route, { message: 'Plan purchased successfully.', plan: 'startup', planName: 'Startup', alreadyActive: false }));
  // Claritiy's own dialog (never a browser popup), shown only after the server confirmed.
  await expect(page.getByTestId('payment-success-dialog')).toContainText('now on the Startup Plan', { timeout: 15_000 });
  expect(dialogs).toEqual([]);
  const create = seen.find((r) => r.url.includes('/create-plan-order'));
  expect(create?.body).toEqual({ planName: 'Startup' });
  const verify = seen.find((r) => r.url.includes('/verify-plan'));
  expect(verify?.body).toMatchObject({ orderId: 'order_test_1', paymentId: 'pay_test_1', signature: 'sig_from_widget' });
});

// Owner 2026-12-06: no EMI at checkout; a temporary Rs 1,000 / 100-minute test plan in the dashboard only.
const PLATFORM = { plans: [
  { key: 'startup', name: 'Startup', price: 3799, minutes: 750, maxConcurrentCalls: 1, kbDocuments: 25, calendars: 3, bookingsPerMonth: 500, purchasable: true },
  { key: 'test', name: 'Test', price: 1000, minutes: 100, maxConcurrentCalls: 1, kbDocuments: 1000, calendars: 20, bookingsPerMonth: 10000, purchasable: true },
], banner: null, signupsPaused: false, signupsPausedMessage: null, callingPaused: false, callingPausedMessage: null };

test('dashboard: the test plan is bought by name (server price) and checkout hides EMI', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await page.addInitScript(() => {
    localStorage.setItem('token', 'test-session-token');
    (window as any).Razorpay = function (opts: any) {
      return { on() {}, open() { (window as any).__checkoutOptions = { amount: opts.amount, config: opts.config }; } };
    };
  });
  const seen = await stubBackend(page, {
    '/api/v2/public/platform': (route) => ok(route, PLATFORM),
    '/api/v2/billing/create-plan-order': (route) => ok(route, { id: 'order_test_2', orderId: 'order_test_2', amount: 100000, currency: 'INR', keyId: 'rzp_test_public' }),
  });
  await page.goto('/dashboard/billing');
  const card = page.getByTestId('plan-card-test');
  await expect(card).toContainText('₹1,000', { timeout: 30_000 });
  await expect(card).toContainText('100 minutes');
  await expect(card).toContainText('Enterprise');
  await page.screenshot({ path: 'test-results/billing-test-plan-1440.png' });
  await card.getByRole('button', { name: 'Purchase Test Plan' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__checkoutOptions)).toBeTruthy();
  expect(seen.find((r) => r.url.includes('/create-plan-order'))?.body).toEqual({ planName: 'Test' });
  const options = await page.evaluate(() => (window as any).__checkoutOptions);
  expect(options.amount).toBe(100000);
  expect(options.config.display.hide).toEqual([{ method: 'emi' }, { method: 'cardless_emi' }]);
});

test('the public pricing page never shows the test plan', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubBackend(page, { '/api/v2/public/platform': (route) => ok(route, PLATFORM) });
  await page.goto('/pricing');
  await expect(page.getByTestId('plan-card-startup')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500); // the live plan list has arrived
  await expect(page.getByTestId('plan-card-test')).toHaveCount(0);
});

test('a rejected payment never shows success', async ({ page }) => {
  const { dialogs } = await openBilling(page, (route) => json(route, 400, { success: false, error: 'Invalid payment signature', code: 'PAYMENT_SIGNATURE_INVALID' }));
  const failed = page.getByTestId('payment-failed-dialog');
  await expect(failed).toContainText('We could not confirm this payment', { timeout: 15_000 });
  await expect(failed).toContainText('Invalid payment signature');
  await expect(failed).toContainText('pay_test_1'); // the payment id to quote to support
  await expect(page.getByTestId('payment-success-dialog')).toHaveCount(0);
  expect(dialogs).toEqual([]);
});

test('a payment the server cannot confirm yet is shown as processing, not success or failure', async ({ page }) => {
  const { dialogs } = await openBilling(page, (route) => json(route, 503, {
    success: false, pending: true, code: 'PAYMENT_UNCONFIRMED',
    error: 'We could not confirm your payment yet. If money was deducted, your purchase will be activated automatically within a few minutes.',
  }));
  await expect(page.getByTestId('payment-pending-dialog')).toContainText('activated automatically', { timeout: 15_000 });
  await expect(page.getByTestId('payment-failed-dialog')).toHaveCount(0);
  await expect(page.getByTestId('payment-success-dialog')).toHaveCount(0);
  expect(dialogs).toEqual([]);
});
