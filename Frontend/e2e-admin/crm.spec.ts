import { test, expect, type Page } from '@playwright/test';
import { signInAsStaff, STAFF } from './helpers';

/** Sales CRM page (2026-12-01): board, drag to move (with the stage the person saw), roles. */

const STAGES = ['signup', 'lead', 'demo', 'follow_up', 'invoice', 'won', 'lost', 'renewal'];
const card = (id: string, stage: string, title: string, extra: object = {}) => ({
  id, stage, title, contactName: null, email: null, phone: null, company: null, source: 'website_lead', userId: null, siteLeadId: null,
  ownerStaffId: null, ownerName: null, valueInr: null, planKey: null, lostReason: null, renewalDueAt: null,
  stageChangedAt: '2026-12-01T05:00:00Z', createdAt: '2026-12-01T05:00:00Z', updatedAt: '2026-12-01T05:00:00Z',
  account: null, nextAppointment: null, invoicePending: false, ...extra,
});
const BOARD = STAGES.map((stage) => ({
  stage,
  total: stage === 'lead' ? 2 : stage === 'signup' ? 1 : 0,
  cards: stage === 'lead' ? [card('11111111-1111-4111-8111-111111111111', 'lead', 'Kulkarni Motors'), card('22222222-2222-4222-8222-222222222222', 'lead', 'Nair Hospitals')]
    : stage === 'signup' ? [card('33333333-3333-4333-8333-333333333333', 'signup', 'Vista Coaching', { source: 'signup', userId: 'u-1', account: { plan: 'free', planExpiresAt: null, status: 'active' } })] : [],
}));
const STATS = {
  byStage: Object.fromEntries(STAGES.map((s) => [s, 0])), openDeals: 3, signupsLast7Days: 1, wonThisMonth: 0, wonValueThisMonthInr: 0,
  winRate90Days: null, renewalsDue: 0, myAppointmentsToday: 1, myAppointmentsOverdue: 1, invoiceRequestsPending: 0,
};

async function openCrm(page: Page, permissions: string[]) {
  await signInAsStaff(page);
  const calls: Array<{ method: string; path: string; body: any }> = [];
  await page.route('http://localhost:3001/api/v2/admin/**', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    calls.push({ method: req.method(), path: url.pathname + url.search, body: req.postDataJSON?.() ?? null });
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ success: true, data }) });
    if (url.pathname === '/api/v2/admin/me') return json({ ...STAFF, role: permissions.includes('crm:invoice_approve') ? 'owner' : 'sales', permissions });
    if (url.pathname === '/api/v2/admin/crm/board') return json(BOARD);
    if (url.pathname === '/api/v2/admin/crm/stats') return json(STATS);
    if (url.pathname === '/api/v2/admin/crm/appointments/mine') return json([]);
    if (url.pathname === '/api/v2/admin/crm/invoice-requests') return json([]);
    if (url.pathname === '/api/v2/admin/crm/staff') return json([]);
    if (/\/crm\/deals\/[^/]+\/move$/.test(url.pathname)) return json({ ok: true });
    const detail = /\/crm\/deals\/([^/]+)$/.exec(url.pathname);
    if (detail && req.method() === 'GET') {
      const c = BOARD.flatMap((col) => col.cards).find((x) => x.id === detail[1]);
      return json({ ...c, activities: [], appointments: [], invoiceRequests: [] });
    }
    return json([]);
  });
  await page.goto('/crm');
  await expect(page.getByRole('heading', { name: 'Sales CRM' })).toBeVisible();
  return calls;
}

test('board shows every stage; dragging sends the stage the person saw; Lost asks for a reason', async ({ page }) => {
  // All eight columns on screen (a drag cannot scroll the board in an automated browser).
  await page.setViewportSize({ width: 2560, height: 1000 });
  const calls = await openCrm(page, ['customers:view', 'crm:view', 'crm:edit', 'crm:invoice_approve', 'crm:delete']);
  for (const name of ['New sign-ups', 'Leads', 'Demo', 'Follow-up', 'Invoice', 'Won', 'Lost', 'Renewals']) {
    await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('region', { name: 'Invoice approvals', exact: true })).toBeVisible();
  await expect(page.getByText('1 overdue · 1 today')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sales CRM' })).toContainText('2');

  await page.getByRole('region', { name: 'Leads', exact: true }).locator('article', { hasText: 'Kulkarni Motors' })
    .dragTo(page.getByRole('region', { name: 'Demo', exact: true }));
  await expect.poll(() => calls.find((c) => c.method === 'POST' && c.path.endsWith('/move'))?.body).toEqual({ stage: 'demo', fromStage: 'lead' });

  // Moving to Lost from the card (works on phones too): a reason is required.
  // (Dragging to Lost opens the same reason dialog; that path is proven against the real API in
  // docs/proof/admin-sales/crm-*.png, since a second automated drag in one page is unreliable.)
  await page.getByRole('region', { name: 'Leads', exact: true }).locator('article', { hasText: 'Nair Hospitals' }).getByRole('button').click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Move to stage').selectOption('lost');
  const moveBtn = dlg.getByRole('button', { name: 'Move', exact: true });
  await expect(moveBtn).toBeDisabled();
  await dlg.getByLabel('Why was it lost').fill('No budget this year');
  await moveBtn.click();
  await expect.poll(() => calls.filter((c) => c.path.endsWith('/move')).map((c) => c.body)).toContainEqual({ stage: 'lost', fromStage: 'lead', lostReason: 'No budget this year' });
});

test('sales staff: no invoice approvals panel', async ({ page }) => {
  const calls = await openCrm(page, ['customers:view', 'crm:view', 'crm:edit']);
  await expect(page.getByRole('region', { name: 'Leads', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Invoice approvals', exact: true })).toHaveCount(0);
  expect(calls.some((c) => c.path.includes('/crm/invoice-requests'))).toBe(false);
});
