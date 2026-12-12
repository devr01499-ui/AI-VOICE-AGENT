import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { signInAsStaff, STAFF } from './helpers';

/**
 * Invoices page (2026-12-02, docs/INVOICING.md): proforma list and filters, new proforma with the
 * server's live totals, detail with send / record payment / cancel, seller-details warning, tax
 * invoice list, roles, phone width. The admin API is stubbed; server rules are tested in
 * server/scripts/test_invoicing.js.
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/invoicing');
const PF_ID = '44444444-4444-4444-8444-444444444444';
const CUSTOMER = { id: '55555555-5555-4555-8555-555555555555', email: 'asha@sunrise.example', fullName: 'Asha Rao', contactNumber: '+919876543210', companyGstin: null, accountStatus: 'active' };

const proforma = (extra: object = {}) => ({
  id: PF_ID, number: 'PI-FY26-27-0007', status: 'draft', userId: CUSTOMER.id, crmDealId: null, crmInvoiceRequestId: null,
  buyerName: 'Asha Rao', buyerCompany: 'Sunrise Dental', buyerEmail: CUSTOMER.email, buyerPhone: null, buyerGstin: null, buyerAddress: null, buyerStateCode: '29',
  lines: [
    { kind: 'plan', description: 'Growth plan', sac: '998413', quantity: 1, unitPaise: 1079900, discountPercent: 10, amountPaise: 971900, planKey: 'growth', minutes: 3000 },
    { kind: 'custom', description: 'Onboarding and agent setup', sac: '998413', quantity: 2, unitPaise: 590000, discountPercent: 0, amountPaise: 1180000 },
  ],
  gstRate: 18, gstMode: 'intra', listPaise: 2259900, discountPaise: 108000, totalPaise: 2151900, taxablePaise: 1823644, cgstPaise: 164128, sgstPaise: 164128, igstPaise: 0,
  dueDate: '2026-12-09T06:00:00Z', notes: null, payUrl: null, linkExpiresAt: null, sentAt: null, sentTo: null, paidAt: null, paymentMethod: null, paymentReference: null,
  fulfilment: 'not_needed', cancelledAt: null, cancelReason: null, createdByEmail: 'owner@example.test', createdAt: '2026-12-02T06:00:00Z', taxInvoice: null,
  ...extra,
});

const OPTIONS = {
  plans: [{ key: 'starter', name: 'Starter', priceInr: 3799, minutes: 1000, custom: false }, { key: 'growth', name: 'Growth', priceInr: 10799, minutes: 3000, custom: false }],
  states: [{ code: '27', name: 'Maharashtra' }, { code: '29', name: 'Karnataka' }],
  seller: { tradeName: 'Claritiy Voice', legalName: '', gstin: null, stateCode: null, defaultSac: '998413', gstRegistered: false, complete: false },
  gstRate: 18,
};

const taxRow = (extra: object = {}) => ({
  id: 'inv-1', invoiceNumber: 'CLR-FY26-27-0042', userId: CUSTOMER.id, buyerName: 'Asha Rao', buyerCompany: 'Sunrise Dental', buyerEmail: CUSTOMER.email, buyerGstin: null,
  amountInr: 21519, gstAmountInr: 3282.56, sellerGstin: null, status: 'paid', createdAt: '2026-12-02T07:00:00Z', paymentMethod: 'bank_transfer',
  planKey: 'growth', planName: 'Growth', emailStatus: 'sent', emailedAt: '2026-12-02T07:01:00Z', emailError: null as string | null,
  proforma: { id: PF_ID, number: 'PI-FY26-27-0007' } as { id: string; number: string } | null,
  ...extra,
});
let taxRows: ReturnType<typeof taxRow>[] = [];

async function openInvoices(page: Page, permissions: string[], role = 'owner', rows = [taxRow()]) {
  taxRows = rows;
  await signInAsStaff(page);
  const calls: Array<{ method: string; path: string; body: any }> = [];
  let current = proforma();
  await page.route('http://localhost:3001/api/v2/admin/**', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const body = req.postDataJSON?.() ?? null;
    calls.push({ method: req.method(), path: url.pathname + url.search, body });
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status < 400 ? { success: true, data } : data) });
    const p = url.pathname.replace('/api/v2/admin', '');
    if (p === '/me') return json({ ...STAFF, role, permissions });
    if (p === '/invoicing/form-options') return json(OPTIONS);
    if (p === '/invoicing/seller') return json({ ...OPTIONS.seller, addressLine1: '', addressLine2: '', city: '', pincode: '', pan: '', email: '', phone: '', website: '', bankAccountName: '', bankAccountNumber: '', bankIfsc: '', bankName: '', upiId: '', terms: '' });
    if (p === '/invoicing/customers') return json([CUSTOMER]);
    if (p === '/invoicing/proformas/preview') return json({ ...proforma(), totalPaise: 2151900 });
    if (p === '/invoicing/proformas' && req.method() === 'GET') {
      return json({ total: 1, page: 1, pageSize: 25, rows: [current], byStatus: [{ status: current.status, count: 1, totalPaise: current.totalPaise }] });
    }
    if (p === '/invoicing/proformas' && req.method() === 'POST') return json(current, 201);
    if (p === `/invoicing/proformas/${PF_ID}`) return json(current);
    if (p === `/invoicing/proformas/${PF_ID}/send`) {
      current = proforma({ status: 'sent', payUrl: 'https://rzp.io/i/Test1234', linkExpiresAt: '2026-12-09T06:00:00Z', sentTo: body?.email, sentAt: '2026-12-02T06:05:00Z' });
      return json({ proforma: current, emailed: true, testMode: false });
    }
    if (p === `/invoicing/proformas/${PF_ID}/record-payment`) {
      if (Number(body?.amountInr) !== 21519) return json({ error: 'INVALID_INPUT', message: 'The amount received must equal the total, ₹ 21,519.00.' }, 400);
      current = proforma({ status: 'paid', paidAt: '2026-12-02T07:00:00Z', paymentMethod: body.method, paymentReference: `${body.method}:${body.reference}`, taxInvoice: { id: 'inv-1', invoiceNumber: 'CLR-FY26-27-0042', sellerGstin: null } });
      return json(current);
    }
    if (p === '/invoicing/tax-invoices') {
      return json({ total: taxRows.length, page: 1, pageSize: 25, rows: taxRows });
    }
    const resend = p.match(/^\/invoicing\/tax-invoices\/([^/]+)\/email$/);
    if (resend && req.method() === 'POST') {
      const row = taxRows.find((r) => r.id === resend[1])!;
      Object.assign(row, { emailStatus: 'sent', emailedAt: '2026-12-12T10:00:00Z', emailError: null });
      return json({ id: row.id, emailStatus: 'sent', emailedAt: row.emailedAt, emailError: null });
    }
    return json([]);
  });
  await page.goto('/invoices');
  return calls;
}

const OWNER_PERMS = ['customers:view', 'invoices:view', 'invoices:create', 'invoices:record_payment', 'invoices:settings'];

test('owner: seller warning, new proforma with live totals, send, then record a bank transfer', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await openInvoices(page, OWNER_PERMS);
  await expect(page.getByRole('heading', { name: 'Invoices' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Add your company's legal name and address in Seller details/)).toBeVisible();
  // Not GST-registered (owner 2026-12-02): said plainly, with how to switch GST on later.
  await expect(page.getByRole('note')).toContainText('GST: not registered, so invoices carry no GST');
  await expect(page.getByText('Not GST-registered: no GST is charged.', { exact: false })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'PI-FY26-27-0007' })).toBeVisible();
  await page.screenshot({ path: path.join(PROOF, 'invoices-list-1440.png') });

  await page.getByRole('button', { name: 'New proforma' }).click();
  const dlg = page.getByRole('dialog', { name: 'New proforma invoice' });
  // Tester audit: no customer chosen → no silent lead proforma; an empty form asks the server nothing.
  await expect(dlg.getByRole('button', { name: 'Create draft' })).toBeDisabled();
  await expect(dlg.getByText('Choose the customer first, or switch to "Lead".')).toBeVisible();
  await page.waitForTimeout(800);
  expect(calls.filter((c) => c.path.includes('/proformas/preview')).length).toBe(0);
  await dlg.getByPlaceholder('Search a customer by name or email').fill('asha');
  await dlg.getByRole('button', { name: /Asha Rao/ }).click();
  await expect(dlg.getByLabel('Email')).toHaveValue(CUSTOMER.email);
  await dlg.getByLabel('State (optional)').selectOption('29'); // not GST-registered: the state is optional
  await dlg.getByLabel('Plan for item 1').selectOption('growth');
  await dlg.getByLabel('Discount % for item 1').fill('10');
  await dlg.getByRole('button', { name: 'Add a custom item' }).click();
  await dlg.getByLabel('Description for item 2').fill('Onboarding and agent setup');
  await dlg.getByLabel('Quantity for item 2').fill('2');
  await dlg.getByLabel('Price for item 2').fill('5900');
  await expect(dlg.getByTestId('preview-total')).toHaveText('₹ 21,519.00');
  await expect(dlg.getByText('CGST 9%')).toBeVisible();
  await page.screenshot({ path: path.join(PROOF, 'invoices-new-1440.png') });
  await dlg.getByRole('button', { name: 'Create draft' }).click();
  const create = calls.find((c) => c.method === 'POST' && c.path === '/api/v2/admin/invoicing/proformas')!;
  expect(create.body.customerUserId).toBe(CUSTOMER.id);
  expect(create.body.lines).toEqual([
    { kind: 'plan', planKey: 'growth', discountPercent: 10 },
    { kind: 'custom', description: 'Onboarding and agent setup', sac: undefined, quantity: 2, unitInr: 5900 },
  ].map((l) => JSON.parse(JSON.stringify(l))));
  expect(JSON.stringify(create.body)).not.toContain('amountPaise'); // prices are the server's

  const detail = page.getByRole('dialog', { name: 'Proforma PI-FY26-27-0007' });
  await expect(detail.getByText('Draft', { exact: true })).toBeVisible();
  await detail.getByRole('button', { name: 'Send', exact: true }).click();
  await detail.getByRole('button', { name: 'Send now' }).click();
  await expect(detail.getByText(/Sent to asha@sunrise.example with the PDF and the payment link/)).toBeVisible();
  await expect(detail.getByRole('link', { name: 'https://rzp.io/i/Test1234' })).toBeVisible();
  await page.screenshot({ path: path.join(PROOF, 'invoices-sent-1440.png') });

  await detail.getByRole('button', { name: 'Record offline payment' }).click();
  await detail.getByLabel('Reference (UTR / cheque no.)').fill('UTR123456789');
  await detail.getByLabel('Amount received (₹)').fill('21000');
  await detail.getByRole('button', { name: 'Record payment' }).click();
  await expect(detail.getByRole('alert')).toContainText('must equal the total');
  await detail.getByLabel('Amount received (₹)').fill('21519');
  await detail.getByRole('button', { name: 'Record payment' }).click();
  await expect(detail.getByText(/Payment recorded. The tax invoice was issued/)).toBeVisible();
  await expect(detail.getByText('Invoice CLR-FY26-27-0042 issued without GST (not registered).')).toBeVisible();
});

test('tax invoice list, roles: sales views but cannot create; phone width has no sideways scroll', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openInvoices(page, ['customers:view', 'invoices:view'], 'sales');
  await expect(page.getByRole('heading', { name: 'Invoices' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'New proforma' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: path.join(PROOF, 'invoices-list-390.png') });
  await page.getByRole('tab', { name: 'Issued invoices' }).click();
  await expect(page.getByText('CLR-FY26-27-0042')).toBeVisible();
  await expect(page.getByText('From PI-FY26-27-0007')).toBeVisible();
  await expect(page.getByText('Invoice (no GST)')).toBeVisible();
  await expect(page.getByTestId('email-status-CLR-FY26-27-0042')).toContainText('Emailed');
  // Sales cannot email invoices (invoices:create).
  await expect(page.getByRole('button', { name: /Email CLR-/ })).toHaveCount(0);
  // Detail: sales sees PDFs but no send / payment buttons.
  await page.getByRole('tab', { name: 'Proforma invoices' }).click();
  await page.getByRole('button', { name: 'PI-FY26-27-0007' }).click();
  const detail = page.getByRole('dialog', { name: 'Proforma PI-FY26-27-0007' });
  await expect(detail.getByRole('button', { name: 'Download PDF' })).toBeVisible();
  await expect(detail.getByRole('button', { name: /Send/ })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Record offline payment' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('issued invoices: website purchases show whether the customer was emailed; owner can email one again', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await openInvoices(page, OWNER_PERMS, 'owner', [
    taxRow({ id: 'inv-web', invoiceNumber: 'CLR-FY26-27-0050', planKey: 'starter', planName: 'Starter', amountInr: 3799, paymentMethod: 'razorpay', proforma: null, emailStatus: 'sent', emailedAt: '2026-12-12T09:00:00Z' }),
    taxRow({ id: 'inv-num', invoiceNumber: 'CLR-FY26-27-0051', planKey: 'phone_number', planName: 'Phone number', amountInr: 499, paymentMethod: 'razorpay', proforma: null, emailStatus: 'failed', emailedAt: null, emailError: 'The email could not be sent. Download the PDF and send it yourself, or try again.' }),
    taxRow({ id: 'inv-old', invoiceNumber: 'CLR-FY26-27-0012', planKey: 'starter', planName: 'Starter', amountInr: 3799, paymentMethod: 'razorpay', proforma: null, emailStatus: 'not_sent', emailedAt: null }),
  ]);
  await expect(page.getByRole('heading', { name: 'Invoices' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('tab', { name: 'Issued invoices' }).click();
  await expect(page.getByText('Website · Starter plan').first()).toBeVisible();
  await expect(page.getByText('Website · phone number')).toBeVisible();
  await expect(page.getByTestId('email-status-CLR-FY26-27-0050')).toContainText('Emailed');
  await expect(page.getByTestId('email-status-CLR-FY26-27-0051')).toContainText('Not sent');
  await expect(page.getByTestId('email-status-CLR-FY26-27-0051')).toContainText('could not be sent');
  await expect(page.getByTestId('email-status-CLR-FY26-27-0012')).toContainText('Not emailed');
  await expect(page.getByRole('button', { name: 'Email CLR-FY26-27-0050 to the buyer' })).toHaveText(/Resend/);
  await page.screenshot({ path: path.join(PROOF, 'invoices-issued-email-1440.png') });

  // Confirm first; cancelling sends nothing.
  page.once('dialog', (d) => d.dismiss());
  await page.getByRole('button', { name: 'Email CLR-FY26-27-0051 to the buyer' }).click();
  await page.waitForTimeout(300);
  expect(calls.filter((c) => c.path.endsWith('/email')).length).toBe(0);
  page.once('dialog', (d) => { expect(d.message()).toContain(CUSTOMER.email); d.accept(); });
  await page.getByRole('button', { name: 'Email CLR-FY26-27-0051 to the buyer' }).click();
  await expect(page.getByText(`Invoice CLR-FY26-27-0051 emailed to ${CUSTOMER.email}.`)).toBeVisible();
  await expect(page.getByTestId('email-status-CLR-FY26-27-0051')).toContainText('Emailed');
  const post = calls.find((c) => c.method === 'POST' && c.path === '/api/v2/admin/invoicing/tax-invoices/inv-num/email')!;
  expect(post).toBeTruthy();
});
