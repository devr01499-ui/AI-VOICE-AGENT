import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { signInAsStaff, STAFF } from './helpers';

/**
 * System health > Customer emails card (owner 2026-12-15): shows whether RESEND_API_KEY is set,
 * and the owner can send one of every customer email to an address. The admin API is stubbed; the
 * server side is tested in server/scripts/test_customer_emails.js (C8).
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/emails');

async function openHealth(page: Page, opts: { role?: string; email?: string } = {}) {
  await signInAsStaff(page);
  const posts: any[] = [];
  await page.route('http://localhost:3001/api/v2/admin/**', (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace('/api/v2/admin', '');
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status < 400 ? { success: true, data } : data) });
    const owner = (opts.role || 'owner') === 'owner';
    if (p === '/me') return json({ ...STAFF, role: opts.role || 'owner', permissions: owner ? ['metrics:view', 'email:samples'] : ['metrics:view'] });
    if (p === '/health') return json({ status: 'operational', database: { status: 'healthy', latencyMs: 4 }, integrations: { gemini: 'configured', razorpay: 'configured', email: opts.email || 'configured', trustProxy: 'active (level 1)' }, audit: { ledgerSampleMismatches: 0 } });
    if (p === '/email/samples' && req.method() === 'POST') {
      posts.push(req.postDataJSON());
      return json({ to: posts[posts.length - 1].to, sent: 7, failed: [] });
    }
    return json([]);
  });
  await page.goto('/health');
  return posts;
}

test('owner sends sample emails to the address typed', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const posts = await openHealth(page);
  const card = page.getByTestId('email-card');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('email-status')).toHaveText('CONFIGURED');
  const input = card.getByLabel('Send one of every customer email to');
  await expect(input).toHaveValue(STAFF.email);
  await input.fill('owner.inbox@example.test');
  await card.getByTestId('send-sample-emails').click();
  await expect(page.getByTestId('sample-email-result')).toContainText('Sent 7 sample emails to owner.inbox@example.test');
  expect(posts).toEqual([{ to: 'owner.inbox@example.test' }]);
  await card.screenshot({ path: path.join(PROOF, 'admin-email-card-1440.png') });
});

test('not configured: the card says so; non-owners see no send button', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHealth(page, { role: 'admin', email: 'not_configured' });
  await expect(page.getByTestId('email-status')).toHaveText('NOT CONFIGURED', { timeout: 30_000 });
  await expect(page.getByTestId('email-card')).toContainText('Add RESEND_API_KEY on Render');
  await expect(page.getByTestId('send-sample-emails')).toHaveCount(0);
  await page.getByTestId('email-card').screenshot({ path: path.join(PROOF, 'admin-email-card-390.png') });
});
