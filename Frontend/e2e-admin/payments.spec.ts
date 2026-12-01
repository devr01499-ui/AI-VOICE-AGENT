import { test, expect, type Page } from '@playwright/test';
import { signInAsStaff, STAFF } from './helpers';

/** Payments page (2026-12-01): one filter for analysis, records and export; analysis by role. */

const SUMMARY = {
  range: { from: null, to: null },
  totals: { gross: 15398, refunded: 10799, net: 4599, count: 3, customers: 2, avg: 5132.67 },
  newCustomers: { gross: 800, refunded: 0, net: 800, count: 1, customers: 1, avg: 800 },
  repeatCustomers: { gross: 14598, refunded: 10799, net: 3799, count: 2, customers: 2, avg: 7299 },
  refundPending: { count: 0, amount: 0 },
  byMonth: [{ month: '2026-11', gross: 15398, refunded: 10799, net: 4599, count: 3, customers: 2, avg: 5132.67 }],
  byPlan: [{ plan: 'startup', gross: 3799, refunded: 0, net: 3799, count: 1, customers: 1, avg: 3799 }],
  bySource: [{ source: 'self_serve', gross: 4599, refunded: 0, net: 4599, count: 2, customers: 2, avg: 2299.5 }],
  gst: { invoices: 1, taxable: 677.97, gst: 122.03, gstOnRefunded: 0, paymentsWithoutInvoice: 2 },
  topCustomers: [{ userId: 'u-1', email: 'ops@kesar.example.test', name: 'Kesar Naturals', gross: 3799, refunded: 0, net: 3799, count: 1, customers: 1, avg: 3799 }],
};

async function openPayments(page: Page, permissions: string[]) {
  await signInAsStaff(page);
  const requests: string[] = [];
  await page.route('http://localhost:3001/api/v2/admin/**', (route) => {
    const url = new URL(route.request().url());
    requests.push(url.pathname + url.search);
    const json = (data: unknown, extra: object = {}) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data, ...extra }) });
    if (url.pathname === '/api/v2/admin/me') return json({ ...STAFF, permissions });
    if (url.pathname === '/api/v2/admin/payments/summary') return json(SUMMARY);
    if (url.pathname === '/api/v2/admin/payments') return json([], { pagination: { page: 1, limit: 25, total: 0, totalPages: 1 } });
    return json([]);
  });
  await page.goto('/payments');
  return requests;
}

test('owner/finance see the revenue analysis; the period buttons send IST dates', async ({ page }) => {
  const requests = await openPayments(page, ['customers:view', 'payments:view', 'payments:analytics', 'exports:csv']);
  await expect(page.getByText('Net revenue by month (IST)')).toBeVisible();
  await expect(page.getByText('₹15,398')).toBeVisible();
  await expect(page.getByText('₹4,599').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Export CSV/ })).toBeVisible();

  await page.getByRole('button', { name: 'Last month' }).click();
  const ist = new Date(Date.now() + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const from = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
  const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  await expect.poll(() => requests.some((r) => r.startsWith('/api/v2/admin/payments/summary') && r.includes(`from=${from}`) && r.includes(`to=${to}`))).toBe(true);
  await expect.poll(() => requests.some((r) => r.startsWith('/api/v2/admin/payments?') && r.includes(`from=${from}`))).toBe(true);
});

test('sales staff see the payment records but never request or see the revenue analysis', async ({ page }) => {
  const requests = await openPayments(page, ['customers:view', 'payments:view']);
  await expect(page.getByText('match this filter')).toBeVisible();
  await expect(page.getByText('Net revenue by month (IST)')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Export CSV/ })).toHaveCount(0);
  expect(requests.some((r) => r.includes('/payments/summary'))).toBe(false);
});
