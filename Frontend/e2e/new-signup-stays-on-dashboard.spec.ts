import { test, expect, type Page, type Route } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, json, TEST_USER } from './helpers/dashboard';

/**
 * Owner report 2026-12-06: a friend signed up, the dashboard and its tour appeared, then the app
 * jumped to the home page. Any 401 signed the customer out (sign-out = home page), and the token
 * sent was the first "sb-*-auth-token" left in the browser (an older build's or another login's),
 * never the current session's, and never checked for expiry.
 * Every request leaving the dev server is stubbed: no backend or Supabase is reached.
 */

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (expSec: number, nonce: string) =>
  `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: TEST_USER.id, exp: expSec, iat: expSec - 3600, role: 'authenticated', email: TEST_USER.email, aud: 'authenticated', n: nonce })}.e2e-signature`;

function session(token: string, exp: number) {
  return {
    access_token: token, refresh_token: 'e2e-refresh-2', token_type: 'bearer', expires_in: 3600, expires_at: exp,
    user: { id: TEST_USER.id, aud: 'authenticated', role: 'authenticated', email: TEST_USER.email, email_confirmed_at: new Date().toISOString(), user_metadata: { full_name: TEST_USER.fullName, has_consented_terms: true }, app_metadata: { provider: 'email' }, created_at: new Date().toISOString() },
  };
}

/** Bearer tokens the app sent to our API. */
function watchApiTokens(page: Page): string[] {
  const tokens: string[] = [];
  page.on('request', (req) => {
    if (!req.url().includes('/api/v2/')) return;
    const auth = req.headers()['authorization'] || '';
    if (auth.startsWith('Bearer ')) tokens.push(auth.slice(7));
  });
  return tokens;
}

async function expectStillOnDashboard(page: Page) {
  await expect(page.getByTestId('product-tour')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(4000); // the bounce happened right after the first API answers
  expect(new URL(page.url()).pathname).toBe('/dashboard');
  await expect(page.getByTestId('tour-launch')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Welcome Back/ })).toHaveCount(0);
}

test('a login left over in the browser is never sent; the new account stays on its dashboard', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const stale = jwt(Math.floor(Date.now() / 1000) - 86_400, 'old-build');
  await page.addInitScript((t) => {
    (window as any).__e2eShowTour = true;
    localStorage.setItem('sb-oldproject-auth-token', JSON.stringify({ access_token: t, refresh_token: 'x' }));
  }, stale);
  await loginAsTestUser(page, { once: true });
  const tokens = watchApiTokens(page);
  await stubBackend(page, {
    '/api/v2/': (route: Route) => {
      const auth = route.request().headers()['authorization'] || '';
      if (auth.includes(stale)) return json(route, 401, { success: false, error: 'Unauthorized: Invalid Supabase signature token' });
      return ok(route, []);
    },
  });
  await page.goto('/dashboard');
  await expectStillOnDashboard(page);
  expect(tokens.length).toBeGreaterThan(0);
  expect(tokens.filter((t) => t === stale)).toHaveLength(0);
});

test('one refused token is refreshed and retried instead of signing the new customer out', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => { (window as any).__e2eShowTour = true; });
  await loginAsTestUser(page, { once: true });
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const fresh = jwt(exp, 'refreshed');
  let refreshed = 0;
  const tokens = watchApiTokens(page);
  await stubBackend(page, {
    '/auth/v1/token': (route: Route) => { refreshed++; return json(route, 200, session(fresh, exp)); },
    '/api/v2/': (route: Route) => {
      const auth = route.request().headers()['authorization'] || '';
      // The server refuses the token the browser started with (e.g. issued before a key rotation).
      if (!auth.includes(fresh)) return json(route, 401, { success: false, error: 'Unauthorized: Invalid Supabase signature token' });
      return ok(route, []);
    },
  });
  await page.goto('/dashboard');
  await expectStillOnDashboard(page);
  expect(refreshed).toBeGreaterThan(0);
  expect(tokens.some((t) => t === fresh)).toBeTruthy();
});
