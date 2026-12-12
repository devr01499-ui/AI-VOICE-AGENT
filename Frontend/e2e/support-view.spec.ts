import { test, expect } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, json, TEST_USER } from './helpers/dashboard';

/**
 * Owner "open as customer" support view (2026-12-12, lib/supportView.ts). The owner is also signed in
 * on the site with their own account (loginAsTestUser). The support tab must:
 *  - exchange the single-use code, drop it from the address bar and open the customer's dashboard;
 *  - send only the support token to the API, never the owner's own sign-in token;
 *  - leave the owner's own login and caches in other tabs untouched;
 *  - end on Exit (server told, "ended" page shown) and on a refused token.
 */
const SV_TOKEN = 'sv_e2e_support_token_0123456789abcdefghijklmnopqrstuv';
const CUSTOMER = { id: '7c1f8d0e-2b4a-4f7e-9a51-5d2c3b4a1e90', email: 'asha.customer@example.test', fullName: 'Asha Customer' };

for (const vp of [{ width: 1440, height: 900, name: 'desktop' }, { width: 390, height: 844, name: 'mobile' }]) {
  test(`support link opens the customer dashboard in its own tab and Exit ends it (${vp.name})`, async ({ page, context }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await loginAsTestUser(page);

    const authHeaders: string[] = [];
    page.on('request', (r) => {
      const u = r.url();
      if (u.includes('/api/v2/') && !u.includes('/api/v2/support-view/') && !u.includes('/api/v2/public/')) {
        authHeaders.push(r.headers()['authorization'] || '');
      }
    });
    let exchangedWith: any = null;
    let endedWith = '';
    await stubBackend(page, {
      '/api/v2/support-view/exchange': (route, req) => {
        exchangedWith = req.body;
        return ok(route, { token: SV_TOKEN, expiresAt: new Date(Date.now() + 3600_000).toISOString(), customer: CUSTOMER });
      },
      '/api/v2/support-view/end': (route) => {
        endedWith = route.request().headers()['authorization'] || '';
        return ok(route, { ended: true });
      },
      '/api/v2/billing/create-plan-order': (route) => json(route, 403, { success: false, error: 'SUPPORT_VIEW_BLOCKED', message: 'Payments and number purchases are not available in support view.' }),
    });

    await page.goto('/support-view#sv=abcdefghijklmnopqrstuvwxyz0123456789');
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });
    expect(exchangedWith).toEqual({ code: 'abcdefghijklmnopqrstuvwxyz0123456789' });
    expect(page.url()).not.toContain('abcdefghijklmnopqrstuvwxyz');

    const bar = page.getByTestId('support-view-bar');
    await expect(bar).toBeVisible({ timeout: 30_000 });
    await expect(bar).toContainText('Support view');
    await expect(bar).toContainText(CUSTOMER.fullName);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `../docs/proof/support-view/dashboard-${vp.width}.png` });

    // Every dashboard API call used the support token; the owner's own token was never sent.
    expect(authHeaders.length).toBeGreaterThan(0);
    for (const h of authHeaders) expect(h).toBe(`Bearer ${SV_TOKEN}`);

    // The owner's own login in the shared browser storage is untouched, and no customer data was cached there.
    const other = await context.newPage();
    await stubBackend(other);
    await other.goto('/terms');
    const stored = await other.evaluate(() => ({
      session: window.localStorage.getItem('claritiy_voice_supabase_auth_token'),
      profile: window.localStorage.getItem('cache_user_profile'),
      agents: window.localStorage.getItem('cache_api_agents'),
      support: window.sessionStorage.getItem('claritiy_support_view'),
    }));
    expect(stored.session).toContain(TEST_USER.id);
    expect(stored.session).not.toContain(SV_TOKEN);
    expect(stored.profile || '').not.toContain(CUSTOMER.email);
    expect(stored.agents || '').not.toContain(SV_TOKEN);
    expect(stored.support).toBeNull();
    await other.close();

    await bar.getByRole('button', { name: 'Exit' }).click();
    await expect(page).toHaveURL(/\/support-view\?ended=exit$/, { timeout: 15_000 });
    await expect(page.getByText('The support view has ended.')).toBeVisible();
    expect(endedWith).toBe(`Bearer ${SV_TOKEN}`);
    const after = await page.evaluate(() => window.sessionStorage.getItem('claritiy_support_view'));
    expect(after).toBeNull();
  });
}

test('a used or expired support link shows a plain message and opens nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubBackend(page, {
    '/api/v2/support-view/exchange': (route) => json(route, 401, { success: false, error: 'LINK_INVALID', message: 'This support link is invalid, expired or already used. Create a new one from the admin console.' }),
  });
  await page.goto('/support-view#sv=abcdefghijklmnopqrstuvwxyz0123456789');
  await expect(page.getByRole('alert')).toContainText('already used', { timeout: 30_000 });
  expect(page.url()).toMatch(/\/support-view$/);
  expect(await page.evaluate(() => window.sessionStorage.getItem('claritiy_support_view'))).toBeNull();
});

test('when the server refuses the support token, the tab ends the view instead of signing anyone out', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  let supabaseLogout = 0;
  await stubBackend(page, {
    '/api/v2/support-view/exchange': (route) => ok(route, { token: SV_TOKEN, expiresAt: new Date(Date.now() + 3600_000).toISOString(), customer: CUSTOMER }),
    '/api/v2/support-view/end': (route) => ok(route, { ended: true }),
    '/auth/v1/logout': (route) => { supabaseLogout++; return json(route, 204, {}); },
    '/api/v2/': (route) => json(route, 401, { success: false, error: 'SUPPORT_SESSION_ENDED' }),
  });
  await page.goto('/support-view#sv=abcdefghijklmnopqrstuvwxyz0123456789');
  await expect(page).toHaveURL(/\/support-view\?ended=expired$/, { timeout: 30_000 });
  await expect(page.getByText('The support view expired.')).toBeVisible();
  expect(supabaseLogout).toBe(0);
  const other = await context.newPage();
  await stubBackend(other);
  await other.goto('/terms');
  expect(await other.evaluate(() => window.localStorage.getItem('claritiy_voice_supabase_auth_token'))).toContain(TEST_USER.id);
  await other.close();
});
