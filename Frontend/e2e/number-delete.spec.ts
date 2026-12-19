import { test, expect } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, json, managedNumbersOn } from './helpers/dashboard';

/**
 * Owner report 2026-12-19: "the user deletes a number from the panel; after some time it appears again".
 * When the carrier still holds the number (up to 15 days after its last call) the server answers 202
 * "pending" and keeps the row out of service. The server now leaves it out of the list
 * (server/scripts/test_number_delete_stays_gone.js); here: the page removes it, says what happens next,
 * and it stays gone after a reload.
 */
const NUMBER = { id: 'pn-del-1', phoneNumber: '+918045670077', type: 'local', region: 'Bengaluru', status: 'active', kycStatus: 'verified', assignedAgentId: null, source: 'managed', monthlyCost: 0, setupFee: 0, currency: 'INR' };

test('deleting a number the carrier still holds: removed, explained, and it does not come back', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  const state = { deleted: false };
  await stubBackend(page, {
    ...managedNumbersOn,
    '/api/v2/numbers/pn-del-1': (route, req) => {
      if (req.method !== 'DELETE') return ok(route, NUMBER);
      state.deleted = true;
      return json(route, 202, { success: true, data: { released: false, pending: true, retryAfter: '2026-12-30T00:00:00.000Z' }, message: 'The number is being released.' });
    },
    '/api/v2/numbers': (route) => ok(route, state.deleted ? [] : [NUMBER]),
    '/api/v2/agents/me/profile': (route) => ok(route, { id: 'u', accountType: 'startup', callingBalanceMinutes: 500 }),
  });
  await page.goto('/dashboard/numbers');
  const row = page.getByText('+918045670077').first();
  await expect(row).toBeVisible({ timeout: 30_000 });

  await page.locator('button:has(svg.lucide-trash2)').first().click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();

  const dialog = page.getByTestId('number-release-pending-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Number removed')).toBeVisible();
  await expect(dialog.getByText(/up to 15 days after its last call/)).toBeVisible();
  await page.screenshot({ path: 'test-results/number-delete-pending-1440.png' });
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByText('+918045670077')).toHaveCount(0);

  // The bug: it came back on the next load. Now the server leaves it out, and so does the page cache.
  await page.reload();
  await expect(page.getByText('0 numbers provisioned')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('+918045670077')).toHaveCount(0);
});
