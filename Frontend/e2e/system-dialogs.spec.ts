import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, json, managedNumbersOn } from './helpers/dashboard';

/**
 * Owner request 2026-12-16: every error, refusal or block shows a proper Claritiy dialog (never a
 * browser popup), and when the customer has to act somewhere else the dialog takes them there.
 *  - plan / minutes / KYC refusals: one dialog, with the button to Billing or the KYC tab
 *  - a session the server ended: the sign-in page, saying why (not the home page)
 *  - destructive actions: Claritiy's confirm dialog; Cancel and Escape send nothing
 *  - the error-to-dialog table for every server code, and no technical text ever shown
 */

function collectNativeDialogs(page: Page): string[] {
  const seen: string[] = [];
  page.on('dialog', (d) => { seen.push(d.message()); d.dismiss().catch(() => {}); });
  return seen;
}

/** Calls the app's own API client inside the page (same module instance the app uses). */
async function apiPost(page: Page, path: string) {
  await page.evaluate(async (p) => {
    const api = await import('/src/app/api.ts');
    await api.apiClient.post(p, {}).catch(() => {});
  }, path);
}

const CONTACT = { id: 'c-1', userId: 'u', phoneNumber: '+919811100000', name: 'Asha Verma', createdAt: new Date().toISOString() };

test.describe('Claritiy dialogs for errors and blocks', () => {
  test('a plan refusal shows one dialog; "See plans" opens Billing (desktop + phone)', async ({ page }) => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await loginAsTestUser(page);
      const native = collectNativeDialogs(page);
      await stubBackend(page, {
        '/api/v2/numbers/n1/calling-config': (route) => json(route, 403, { success: false, code: 'PAID_PLAN_REQUIRED', error: 'Phone numbers need an active paid plan.' }),
        '/api/v2/numbers/calling-config': (route) => ok(route, [{ id: 'n1', phoneNumber: '+918045671234', status: 'active', kycStatus: 'verified', assignedAgentId: 'a1', inboundEnabled: true, inboundAgentId: 'a1', businessHours: '{}', outsideHoursAction: 'agent' }]),
        '/api/v2/agents': (route) => ok(route, [{ id: 'a1', name: 'Front Desk', agentType: 'prompt', status: 'active' }, { id: 'a2', name: 'Sales', agentType: 'prompt', status: 'active' }]),
      });
      await page.goto('/dashboard/calling');
      const outbound = page.locator('select').first();
      await expect(outbound).toHaveValue('a1', { timeout: 30_000 });
      await outbound.selectOption('a2');

      const dialog = page.getByRole('alertdialog', { name: 'A paid plan is needed' });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('Phone numbers need an active paid plan.');
      await expect(page.getByRole('alertdialog')).toHaveCount(1); // the screen and the API layer raise it once
      await expect(dialog.getByRole('button', { name: 'See plans' })).toBeFocused();
      await page.screenshot({ path: `../docs/proof/system-dialogs/plan-refused-${viewport.width}.png` });
      await dialog.getByRole('button', { name: 'See plans' }).click();
      await expect(page).toHaveURL(/\/dashboard\/billing$/);
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      expect(native, 'no browser popups').toEqual([]);
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  test('a KYC refusal opens the KYC tab, also when Settings is already open on another tab', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsTestUser(page);
    await stubBackend(page, {
      ...managedNumbersOn, // the KYC tab belongs to the managed-number flow (admin switch, off by default)
      '/api/v2/numbers/claim': (route) => json(route, 403, { success: false, code: 'BUSINESS_VERIFICATION_REQUIRED', error: 'Business verification is needed before this number can be bought.' }),
    });
    await page.goto('/dashboard/settings');
    await expect(page.getByTestId('settings-tab-workspace')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
    await apiPost(page, '/api/v2/numbers/claim');
    const dialog = page.getByRole('alertdialog', { name: 'Identity verification needed' });
    await expect(dialog).toContainText('Business verification is needed');
    await dialog.getByRole('button', { name: 'Complete KYC' }).click();
    await expect(page.getByTestId('settings-tab-kyc')).toHaveAttribute('aria-pressed', 'true');
  });

  test('out of minutes: "Add minutes" opens Billing; a read (GET) refusal never pops a dialog', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsTestUser(page);
    await stubBackend(page, {
      '/api/v2/calls/outbound': (route) => json(route, 402, { success: false, code: 'INSUFFICIENT_CALLING_MINUTES', error: 'You have 0 calling minutes left.' }),
      '/api/v2/integrations/status': (route) => json(route, 403, { success: false, code: 'PAID_PLAN_REQUIRED', error: 'Integrations need an active paid plan.' }),
    });
    await page.goto('/dashboard');
    await expect(page.getByRole('button', { name: 'Create an Agent' })).toBeVisible({ timeout: 30_000 });
    await page.evaluate(async () => { const api = await import('/src/app/api.ts'); await api.apiClient.get('/api/v2/integrations/status').catch(() => {}); });
    await page.waitForTimeout(300);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await apiPost(page, '/api/v2/calls/outbound');
    const dialog = page.getByRole('alertdialog', { name: 'You are out of calling minutes' });
    await expect(dialog).toContainText('0 calling minutes left');
    await dialog.getByRole('button', { name: 'Add minutes' }).click();
    await expect(page).toHaveURL(/\/dashboard\/billing$/);
  });

  test('a session the server ended goes to the sign-in page and says why', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsTestUser(page, { once: true });
    await stubBackend(page, {
      '/auth/v1/token': (route) => json(route, 400, { error: 'invalid_grant', error_description: 'Refresh Token Not Found' }),
      '/auth/v1/logout': (route) => route.fulfill({ status: 204, body: '' }),
      '/api/v2/agents': (route) => json(route, 401, { success: false, error: 'SESSION_REVOKED', message: 'You were signed out by Claritiy support. Please sign in again.' }),
    });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText('You were signed out by Claritiy support. Please sign in again.')).toBeVisible();
    await page.screenshot({ path: '../docs/proof/system-dialogs/session-ended-1440.png' });
  });

  test('deleting asks in a Claritiy dialog: Cancel and Escape send nothing, Delete deletes and confirms', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsTestUser(page);
    const native = collectNativeDialogs(page);
    const seen = await stubBackend(page, {
      '/api/v2/contacts': (route) => {
        const u = new URL(route.request().url());
        if (route.request().method() === 'DELETE') return ok(route, { deleted: true });
        if (u.pathname !== '/api/v2/contacts') return ok(route, []);
        return json(route, 200, { success: true, data: [CONTACT], pagination: { page: 1, limit: 100, total: 1 } });
      },
    });
    await page.goto('/dashboard/contacts');
    await expect(page.getByText('Asha Verma')).toBeVisible({ timeout: 30_000 });
    const deletes = () => seen.filter((r) => r.method === 'DELETE').length;

    await page.getByTitle('Delete Contact').click();
    let confirm = page.getByRole('alertdialog', { name: 'Delete this contact?' });
    await expect(confirm).toBeVisible();
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused(); // the safe choice
    await page.screenshot({ path: '../docs/proof/system-dialogs/confirm-delete-1440.png' });
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);

    await page.getByTitle('Delete Contact').click();
    confirm = page.getByRole('alertdialog', { name: 'Delete this contact?' });
    await expect(confirm).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    expect(deletes()).toBe(0);

    await page.getByTitle('Delete Contact').click();
    await page.getByRole('alertdialog', { name: 'Delete this contact?' }).getByRole('button', { name: 'Delete contact' }).click();
    await expect.poll(deletes).toBe(1);
    await expect(page.getByTestId('system-toast').filter({ hasText: 'Contact deleted.' })).toBeVisible();
    expect(native, 'no browser popups').toEqual([]);
  });

  test('an unknown dashboard address opens Agents and the address bar follows; the KYC return address stays', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsTestUser(page);
    await stubBackend(page, managedNumbersOn); // the KYC return address needs the managed-number flow on
    await page.goto('/dashboard/no-such-page');
    await expect(page.getByRole('button', { name: 'Create an Agent' })).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto('/dashboard/compliance');
    await expect(page.getByTestId('settings-tab-kyc')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
    await expect(page).toHaveURL(/\/dashboard\/compliance$/);
  });

  test('every server code maps to the right dialog; technical text never reaches the customer', async ({ page }) => {
    await stubBackend(page);
    await page.goto('/pricing');
    const result = await page.evaluate(async () => {
      const m = await import('/src/app/lib/systemDialog.ts');
      const eb = await import('/src/app/components/common/ErrorBoundary.tsx');
      const cat = (e: any) => m.describeError(e).category;
      return {
        plan: ['PAID_PLAN_REQUIRED', 'ACTIVE_PLAN_REQUIRED', 'PLAN_OR_KEY_REQUIRED'].map((code) => cat({ code })),
        minutes: cat({ code: 'INSUFFICIENT_CALLING_MINUTES', status: 402 }),
        kyc: cat({ code: 'BUSINESS_VERIFICATION_REQUIRED' }),
        numbers: ['MANAGED_NUMBERS_OFF', 'NOT_CONNECTED', 'CONNECTION_NOT_ACTIVE'].map((code) => cat({ code })),
        limit: ['AGENT_QUOTA_EXCEEDED', 'ABOVE_PLAN_LIMIT', 'NUMBER_SLOT_TAKEN'].map((code) => cat({ code })),
        account: ['ACCOUNT_SUSPENDED', 'WORKSPACE_SUSPENDED', 'ACCOUNT_RESTRICTED'].map((code) => cat({ code })),
        // auth.ts puts the code in `error` (it becomes the message); planValidation in `code`.
        suspendedAsMessage: cat({ message: 'ACCOUNT_SUSPENDED', status: 403 }),
        session: ['UNAUTHORIZED_ACCESS', 'SESSION_REVOKED'].map((message) => cat({ message, status: 401 })),
        rate: [cat({ code: 'KB_RATE_LIMITED', status: 429 }), cat({ status: 429, message: 'Too many requests, please try again later.' })],
        network: cat({ code: 'NETWORK_UNAVAILABLE' }),
        maintenance: [cat({ code: 'KB_SEARCH_UNAVAILABLE', status: 503 }), cat({ status: 502 })],
        validation: cat({ status: 400, code: 'VALIDATION_ERROR', message: 'Name is too long.' }),
        unknown: cat({ status: 500, message: 'PrismaClientKnownRequestError: Unique constraint failed' }),
        // The readable sentence that came with a bare code is used; technical text never is.
        restrictedText: m.describeError({ message: 'ACCOUNT_RESTRICTED', code: 'ACCOUNT_RESTRICTED', detail: 'Outbound calls are disabled on your account.' }).message,
        leaks: [
          'PrismaClientKnownRequestError: Unique constraint failed on users_email_key',
          'Non-JSON response [502] from https://api.example.test/x: <html>',
          'TypeError: Cannot read properties of undefined (reading "id")',
          'connect ECONNREFUSED 10.0.0.1:5432',
          'INTERNAL_ERROR',
        ].map((message) => m.describeError({ message, status: 500 }, 'save the agent').message),
        stale: [eb.isStaleBuildError(new TypeError('Failed to fetch dynamically imported module: https://www.claritiy.com/assets/Billing-abc.js')), eb.isStaleBuildError(new Error('Cannot read properties of undefined'))],
      };
    });
    expect(result.plan).toEqual(['plan', 'plan', 'plan']);
    expect(result.minutes).toBe('minutes');
    expect(result.kyc).toBe('kyc');
    expect(result.numbers).toEqual(['numbers', 'numbers', 'numbers']);
    expect(result.limit).toEqual(['limit', 'limit', 'limit']);
    expect(result.account).toEqual(['account', 'account', 'account']);
    expect(result.suspendedAsMessage).toBe('account');
    expect(result.session).toEqual(['session', 'session']);
    expect(result.rate).toEqual(['rate', 'rate']);
    expect(result.network).toBe('network');
    expect(result.maintenance).toEqual(['maintenance', 'maintenance']);
    expect(result.validation).toBe('validation');
    expect(result.unknown).toBe('unknown');
    expect(result.restrictedText).toBe('Outbound calls are disabled on your account.');
    for (const text of result.leaks) {
      expect(text).toBe('We could not save the agent. Please try again. If it keeps happening, contact support.');
    }
    expect(result.stale).toEqual([true, false]);
  });
});
