import { test, expect, type Page } from '@playwright/test';
import { signInAsStaff, STAFF } from './helpers';

/**
 * Tester audit 2026-12-02: every admin console page opens with no console error and no uncaught
 * script error, as the owner (all menu items). The admin API is stubbed with empty answers, so a page
 * that crashes on an empty or partial answer is caught here.
 */
const PAGES = ['/overview', '/control', '/customers', '/kyc', '/calls', '/usage', '/ai-usage', '/crm', '/crm/pipeline', '/leads', '/numbers',
  '/payments', '/invoices', '/plans', '/staff', '/health', '/audit-logs', '/settings'];
const ALL_PERMISSIONS = ['customers:view', 'customers:edit', 'customers:suspend', 'customers:restrict', 'customers:restore', 'metrics:view',
  'payments:view', 'payments:analytics', 'call_content:view', 'minutes:grant', 'minutes:deduct', 'plans:manage', 'plans:assign',
  'payment_links:create', 'refunds:manage', 'numbers:activate', 'kyc:reset', 'kyc:recheck', 'security:force_logout', 'security:revoke_keys',
  'calls:terminate', 'agents:disable', 'staff:manage', 'settings:manage', 'audit:view', 'exports:csv', 'crm:view', 'crm:edit',
  'crm:invoice_approve', 'crm:delete', 'invoices:view', 'invoices:create', 'invoices:record_payment', 'invoices:settings'];

function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text().slice(0, 300)}`); });
  return problems;
}

test('every admin page opens without console errors (owner, empty data)', async ({ page }) => {
  test.setTimeout(240_000);
  await signInAsStaff(page);
  await page.route('http://localhost:3001/api/v2/admin/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { ...STAFF, permissions: ALL_PERMISSIONS } }) }));
  const problems = watch(page);
  const byPage: Record<string, string[]> = {};
  for (const p of PAGES) {
    const before = problems.length;
    await page.goto(p);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(700);
    if (problems.length > before) byPage[p] = problems.slice(before);
  }
  expect(byPage).toEqual({});
});

test('a page given an answer it cannot read shows an error box instead of crashing', async ({ page }) => {
  await signInAsStaff(page);
  await page.route('http://localhost:3001/api/v2/admin/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { ...STAFF, permissions: ALL_PERMISSIONS } }) }));
  for (const p of ['/leads', '/ai-usage', '/crm']) {
    await page.goto(p);
    await expect(page.getByText('The server sent an answer this page cannot read').first()).toBeVisible();
  }
});
