import { test, expect, type Page } from '@playwright/test';
import { signInAsStaff, STAFF } from './helpers';

/**
 * Sales CRM workspace (2026-12-02, Zoho-style): pipeline fits the screen, drag to move with the
 * stage the person saw, full-page deal record (Lost needs a reason, a call log needs an outcome),
 * list filters + bulk assign, duplicate warning on New deal, reminder pop-up, roles.
 */

const STAGES = ['signup', 'lead', 'demo', 'follow_up', 'invoice', 'won', 'lost', 'renewal'];
const card = (id: string, stage: string, title: string, extra: object = {}) => ({
  id, stage, title, contactName: null, email: null, phone: null, company: null, source: 'website_lead', userId: null, siteLeadId: null,
  ownerStaffId: null, ownerName: null, valueInr: null, planKey: null, lostReason: null, renewalDueAt: null,
  stageChangedAt: '2026-12-01T05:00:00Z', createdAt: '2026-12-01T05:00:00Z', updatedAt: '2026-12-01T05:00:00Z',
  account: null, nextAppointment: null, invoicePending: false,
  expectedCloseAt: null, leadSource: 'website', rating: null, industry: null, nextStep: null, lastActivityAt: null, probability: 10, flags: ['no_next_step'],
  ...extra,
});
const KULKARNI = '11111111-1111-4111-8111-111111111111';
const NAIR = '22222222-2222-4222-8222-222222222222';
const CARDS = [
  card(KULKARNI, 'lead', 'Kulkarni Motors', { phone: '+919000000900', valueInr: 10799 }),
  card(NAIR, 'lead', 'Nair Hospitals'),
  card('33333333-3333-4333-8333-333333333333', 'signup', 'Vista Coaching', { source: 'signup', userId: 'u-1', account: { plan: 'free', planExpiresAt: null, status: 'active' } }),
];
const BOARD = STAGES.map((stage) => ({ stage, total: CARDS.filter((c) => c.stage === stage).length, cards: CARDS.filter((c) => c.stage === stage) }));
const STATS = {
  byStage: Object.fromEntries(STAGES.map((s) => [s, 0])), openDeals: 3, signupsLast7Days: 1, wonThisMonth: 0, wonValueThisMonthInr: 0,
  winRate90Days: null, renewalsDue: 0, myAppointmentsToday: 1, myAppointmentsOverdue: 1, invoiceRequestsPending: 0,
};
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

async function openCrm(page: Page, permissions: string[], path = '/crm/pipeline', opts: { dueSoon?: boolean } = {}) {
  await signInAsStaff(page);
  const calls: Array<{ method: string; path: string; body: any }> = [];
  await page.route('http://localhost:3001/api/v2/admin/**', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    calls.push({ method: req.method(), path: url.pathname + url.search, body: req.postDataJSON?.() ?? null });
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ success: true, data }) });
    const p = url.pathname.replace('/api/v2/admin', '');
    if (p === '/me') return json({ ...STAFF, role: permissions.includes('crm:invoice_approve') ? 'owner' : 'sales', permissions });
    if (p === '/crm/board') return json(BOARD);
    if (p === '/crm/stats') return json(STATS);
    if (p === '/crm/staff') return json([{ id: 'staff-neha', name: 'Neha', email: 'neha@example.test', role: 'sales' }]);
    if (p === '/crm/appointments/mine') {
      return json(opts.dueSoon ? [{ id: 'appt-1', dealId: KULKARNI, staffId: STAFF.id, kind: 'call', dueAt: inMinutes(2), note: 'Pricing call', doneAt: null, deal: { id: KULKARNI, title: 'Kulkarni Motors', stage: 'lead', phone: '+919000000900' } }] : []);
    }
    if (p === '/crm/insights') return json({ items: [{ type: 'uncontacted', severity: 'high', dealId: NAIR, title: 'Nair Hospitals', stage: 'lead', ownerStaffId: null, ownerName: null, message: 'New lead waiting 30 hours with no contact.', suggestion: 'Call within the first day.', action: 'open', phone: null }], counts: { uncontacted: 1 } });
    if (p === '/crm/activities') return json({ rows: [], total: 0, page: 1, pageSize: 50, counts: { overdue: 1, today: 1, upcoming: 0 } });
    if (p === '/crm/deals' && req.method() === 'GET') return json({ rows: CARDS, total: CARDS.length, page: 1, pageSize: 50, totalValueInr: 10799 });
    if (p === '/crm/duplicates') return json(url.searchParams.get('phone') ? [{ id: KULKARNI, title: 'Kulkarni Motors', stage: 'lead', email: null, phone: '+919000000900' }] : []);
    if (p === '/crm/deals' && req.method() === 'POST') return json({ id: NAIR }, 201);
    if (p === '/crm/deals/bulk-assign') return json({ updated: 2, unchanged: 0, notFound: 0 });
    if (p === '/crm/invoice-requests') return json([]);
    if (/^\/crm\/deals\/[^/]+\/(move|notes)$/.test(p)) return json({ ok: true });
    if (/^\/crm\/appointments\/[^/]+$/.test(p)) return json({ ok: true });
    const detail = /^\/crm\/deals\/([^/]+)$/.exec(p);
    if (detail && req.method() === 'GET') {
      const c = CARDS.find((x) => x.id === detail[1]);
      return json({ ...c, activities: [], appointments: [], invoiceRequests: [] });
    }
    return json([]);
  });
  await page.goto(path);
  await expect(page.getByRole('navigation', { name: 'CRM modules' })).toBeVisible();
  return calls;
}

const OWNER = ['customers:view', 'crm:view', 'crm:edit', 'crm:invoice_approve', 'crm:delete'];
const SALES = ['customers:view', 'crm:view', 'crm:edit'];

test('pipeline fits a 1440 screen; dragging sends the stage the person saw', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await openCrm(page, OWNER);
  for (const name of ['New sign-ups', 'Leads', 'Demo', 'Follow-up', 'Invoice', 'Renewals', 'Won', 'Lost']) {
    await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
  }
  const board = await page.getByLabel('Sales board').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(board.scroll).toBeLessThanOrEqual(board.client); // no sideways scrolling
  // The menu collapses to icons on the CRM; the due badge stays (1 overdue + 1 today).
  await expect(page.getByRole('button', { name: 'Sales CRM (2 reminders due)' })).toBeVisible();

  await page.getByRole('region', { name: 'Leads', exact: true }).locator('article', { hasText: 'Kulkarni Motors' })
    .dragTo(page.getByRole('region', { name: 'Demo', exact: true }));
  await expect.poll(() => calls.find((c) => c.method === 'POST' && c.path.endsWith('/move'))?.body).toEqual({ stage: 'demo', fromStage: 'lead' });
});

test('deal record: Mark lost needs a reason; a call log needs an outcome', async ({ page }) => {
  const calls = await openCrm(page, OWNER);
  await page.getByRole('region', { name: 'Leads', exact: true }).locator('article', { hasText: 'Nair Hospitals' }).getByRole('button', { name: /^Nair Hospitals/ }).click();
  await expect(page).toHaveURL(new RegExp(`/crm/deals/${NAIR}$`));
  await expect(page.getByRole('heading', { name: /Nair Hospitals/ })).toBeVisible();

  await page.getByRole('button', { name: 'Mark lost' }).click();
  const dlg = page.getByRole('dialog');
  const confirm = dlg.getByRole('button', { name: 'Mark lost' });
  await expect(confirm).toBeDisabled();
  await dlg.getByRole('button', { name: 'No budget now' }).click();
  await confirm.click();
  await expect.poll(() => calls.filter((c) => c.path.endsWith('/move')).map((c) => c.body)).toContainEqual({ stage: 'lost', fromStage: 'lead', lostReason: 'No budget now' });

  await page.getByRole('button', { name: 'Log call' }).click();
  const save = page.getByRole('button', { name: 'Save call' });
  await expect(save).toBeDisabled();
  await page.getByRole('button', { name: 'No answer' }).click();
  await page.getByLabel('Activity text').fill('Will try after 5 pm');
  await save.click();
  await expect.poll(() => calls.find((c) => c.path.endsWith('/notes'))?.body).toEqual({ type: 'call', outcome: 'no_answer', body: 'Will try after 5 pm' });
});

test('list view: quick filters reach the server; bulk assign sends the selected ids', async ({ page }) => {
  const calls = await openCrm(page, OWNER, '/crm/list');
  await page.getByRole('radio', { name: 'Overdue tasks' }).click();
  await expect.poll(() => calls.some((c) => c.path.startsWith('/api/v2/admin/crm/deals?') && c.path.includes('filter=overdue'))).toBe(true);
  await page.getByLabel('Select Kulkarni Motors').check();
  await page.getByLabel('Select Nair Hospitals').check();
  await page.getByLabel('Assign selected to').selectOption('staff-neha');
  await page.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect.poll(() => calls.find((c) => c.path.endsWith('/bulk-assign'))?.body).toEqual({ ids: [KULKARNI, NAIR], ownerStaffId: 'staff-neha' });
});

test('new deal warns about a duplicate phone and only saves after the person confirms', async ({ page }) => {
  const calls = await openCrm(page, OWNER, '/crm');
  await page.getByRole('button', { name: 'New deal' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel(/Deal \/ business name/).fill('Kulkarni Motors Pune');
  await dlg.getByLabel('Phone').fill('90000 00900');
  await expect(dlg.getByRole('alert')).toContainText('Possible duplicate');
  await expect(dlg.getByRole('alert')).toContainText('Kulkarni Motors');
  await dlg.getByRole('button', { name: 'Save anyway' }).click();
  await expect.poll(() => calls.find((c) => c.method === 'POST' && c.path === '/api/v2/admin/crm/deals')?.body).toMatchObject({ title: 'Kulkarni Motors Pune', phone: '90000 00900', allowDuplicate: true });
});

test('reminder pop-up appears for a task due now and snoozes it', async ({ page }) => {
  const calls = await openCrm(page, OWNER, '/crm', { dueSoon: true });
  const pop = page.getByRole('alertdialog', { name: /Reminder: Call with Kulkarni Motors/ });
  await expect(pop).toBeVisible();
  const before = Date.now();
  await pop.getByRole('button', { name: 'Snooze 15 min' }).click();
  await expect.poll(() => calls.find((c) => c.method === 'PATCH' && c.path.endsWith('/appointments/appt-1'))?.body?.dueAt).toBeTruthy();
  const due = new Date(calls.find((c) => c.method === 'PATCH')!.body.dueAt).getTime();
  expect(due - before).toBeGreaterThan(14 * 60_000);
  expect(due - before).toBeLessThan(16 * 60_000);
  await expect(pop).toHaveCount(0);
});

test('sales staff: suggestions on Home, no approvals panel', async ({ page }) => {
  const calls = await openCrm(page, SALES, '/crm');
  await expect(page.getByRole('region', { name: 'Smart suggestions' })).toContainText('Nair Hospitals');
  await page.getByRole('navigation', { name: 'CRM modules' }).getByRole('button', { name: /^Invoices/ }).click();
  await expect(page.getByRole('region', { name: 'Invoice requests' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Invoice approvals', exact: true })).toHaveCount(0);
  expect(calls.some((c) => c.path.includes('/crm/invoice-requests?status=pending'))).toBe(false);
});
