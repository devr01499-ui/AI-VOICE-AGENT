import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok } from './helpers/dashboard';

/**
 * One-click Google sign-up (owner 2026-12-18). The notice under "Continue with Google" says that
 * continuing accepts the Terms and Privacy Policy; pressing the button is noted (lib/signInIntent.ts)
 * and recorded with the server on return, so a new Google user is not stopped by a second consent box.
 * Without a fresh note the consent box still shows. A Google sign-in started on /guide returns there.
 */
const CONSENT_KEY = 'cv_google_continue_consent';
const GUIDE_KEY = 'cv_return_to_guide';
const consentBox = (page: Page) => page.getByText('Claritiy Voice Terms & Regulatory Consent');

/** Backend that says this account has no consent yet, and records consent posts. */
async function notConsentedBackend(page: Page) {
  return stubBackend(page, {
    '/api/v2/user/consent-status': (route) => ok(route, { hasConsented: false }),
    '/api/v2/user/consent': (route) => ok(route, { id: 'consent-1' }),
  });
}

test('the notice under the Google button says continuing accepts the Terms and Privacy Policy', async ({ page }) => {
  await stubBackend(page);
  await page.goto('/login');
  const notice = page.getByTestId('auth-terms-notice');
  await expect(notice).toContainText('By continuing with Google or email, you confirm that you are 18 or older and agree to our', { timeout: 30_000 });
  await expect(notice.getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms');
  await expect(notice.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy');
});

test('pressing Continue with Google notes the consent (and the guide, when started there)', async ({ page }) => {
  // 204: the browser stays on the page (no real Google round trip in tests).
  await stubBackend(page, { '/auth/v1/authorize': (route) => route.fulfill({ status: 204, body: '' }) });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), CONSENT_KEY)).not.toBeNull();
  expect(await page.evaluate((k) => localStorage.getItem(k), GUIDE_KEY)).toBeNull();

  await page.evaluate(() => localStorage.clear());
  await page.goto('/guide');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), GUIDE_KEY)).not.toBeNull();
  expect(await page.evaluate((k) => localStorage.getItem(k), CONSENT_KEY)).not.toBeNull();
});

test('back from Google: consent is recorded once, no consent box', async ({ page }) => {
  await loginAsTestUser(page);
  await page.addInitScript(([k]) => localStorage.setItem(k, String(Date.now())), [CONSENT_KEY]);
  const seen = await notConsentedBackend(page);
  await page.goto('/dashboard');
  await expect.poll(() => seen.filter((r) => r.method === 'POST' && r.url.includes('/api/v2/user/consent')).length, { timeout: 30_000 }).toBe(1);
  const post = seen.find((r) => r.method === 'POST' && r.url.includes('/api/v2/user/consent'))!;
  expect(post.body).toMatchObject({ termsAndConditions: true, termsOfUse: true, privacyPolicy: true, consentVersion: 'v1.0-google-continue' });
  await page.waitForTimeout(1000);
  await expect(consentBox(page)).toHaveCount(0);
});

test('no Google press noted: the consent box still shows and nothing is recorded', async ({ page }) => {
  await loginAsTestUser(page);
  const seen = await notConsentedBackend(page);
  await page.goto('/dashboard');
  await expect(consentBox(page)).toBeVisible({ timeout: 30_000 });
  expect(seen.filter((r) => r.method === 'POST' && r.url.includes('/api/v2/user/consent'))).toHaveLength(0);
});

test('an old note (over 30 minutes) is not used', async ({ page }) => {
  await loginAsTestUser(page);
  await page.addInitScript(([k]) => localStorage.setItem(k, String(Date.now() - 31 * 60 * 1000)), [CONSENT_KEY]);
  const seen = await notConsentedBackend(page);
  await page.goto('/dashboard');
  await expect(consentBox(page)).toBeVisible({ timeout: 30_000 });
  expect(seen.filter((r) => r.method === 'POST' && r.url.includes('/api/v2/user/consent'))).toHaveLength(0);
});

test('a Google sign-in started on /guide comes back to the guide', async ({ page }) => {
  await loginAsTestUser(page);
  await page.addInitScript(([k]) => { if (!sessionStorage.getItem('e2e-once')) { sessionStorage.setItem('e2e-once', '1'); localStorage.setItem(k, String(Date.now())); } }, [GUIDE_KEY]);
  await stubBackend(page);
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/guide$/, { timeout: 30_000 });
  await expect(page.getByTestId('guide-account-gate')).toHaveCount(0);
});
