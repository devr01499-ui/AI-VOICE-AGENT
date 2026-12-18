import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, json } from './helpers/dashboard';
import { managedNumbersOn } from './helpers/dashboard';

/**
 * First paying customer, 2026-12-15: the PAN check answered "Verification provider is temporarily
 * unavailable ... continue with carrier hosted verification", but no such button existed, and the
 * DigiLocker OTP never arrived. Root causes: (1) the on-page PAN / DigiLocker checks call carrier
 * endpoints that the carrier documents only for test mode; the documented live path is the hosted
 * KYC session; (2) apiFetch throws plain errors with no `response`, so the page's 502/503 test never
 * matched and the hosted fallback was never shown. Now the hosted path is offered up front and after
 * any provider failure. Every request leaving the dev server is stubbed.
 */

const PARTNER_URL = 'https://kyc.partner.invalid/widget/abc';

async function openKyc(page: Page, verifyDocument?: Parameters<typeof stubBackend>[1][string], viewport = { width: 1440, height: 900 }) {
  await page.setViewportSize(viewport);
  await loginAsTestUser(page);
  const seen = await stubBackend(page, {
    ...managedNumbersOn, // covers the managed-number flow (admin switch, off by default)
    'kyc.partner.invalid': (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Partner KYC</h1>' }),
    '/api/v2/kyc/documents': (route) => ok(route, {
      documents: [], overallStatus: 'not_submitted', hasCarrierAccount: true, kycCallsBlocked: true, businessType: 'individual', isFullyVerified: false,
    }),
    '/api/v2/kyc/status': (route) => ok(route, { kycCallsBlocked: true, overallStatus: 'pending', businessType: 'individual' }),
    '/api/v2/kyc/initiate-session': (route) => ok(route, { redirectUrl: PARTNER_URL }),
    ...(verifyDocument ? { '/api/v2/kyc/verify-document': verifyDocument } : {}),
  });
  await page.goto('/dashboard/compliance');
  await expect(page.getByRole('heading', { name: 'KYC & Regulatory Compliance' })).toBeVisible({ timeout: 30_000 });
  return seen;
}

test('KYC: the secure partner verification is offered up front and opens the partner page', async ({ page }) => {
  const seen = await openKyc(page);
  const start = page.getByRole('button', { name: 'Start secure verification' });
  await expect(start).toBeVisible();
  await expect(page.getByText('The Aadhaar OTP goes to the mobile number linked to your Aadhaar')).toBeVisible();
  await page.screenshot({ path: '../docs/proof/kyc-hosted-primary-1440.png' });
  await start.click();
  await page.waitForURL(PARTNER_URL);
  expect(seen.some((r) => r.url.includes('/api/v2/kyc/initiate-session') && r.method === 'POST')).toBe(true);
});

test('KYC: a provider failure on the PAN check shows the way forward, not a dead end', async ({ page }) => {
  await openKyc(page, (route) => json(route, 502, {
    success: false, outcome: 'error', canFallbackHosted: true,
    error: 'Verification provider is temporarily unavailable. Please try again shortly or continue with carrier hosted verification.',
  }));
  await page.getByPlaceholder('e.g. ABCDE1234F', { exact: true }).fill('ABCPE1234F');
  await page.getByPlaceholder('e.g. Rajesh Kumar Sharma').fill('Test Customer');
  await page.getByRole('button', { name: /Verify PAN Card/ }).click();
  const fallback = page.getByRole('button', { name: 'Continue with Carrier Verification' });
  await expect(fallback).toBeVisible();
  await page.screenshot({ path: '../docs/proof/kyc-pan-provider-failure-1440.png' });
  await fallback.click();
  await page.waitForURL(PARTNER_URL);
});

test('KYC: starting the secure page forgets an old DigiLocker attempt, so the return does not re-check it', async ({ page }) => {
  // The customer had started on-page DigiLocker earlier in this tab.
  await page.addInitScript(() => { if (!sessionStorage.getItem('__seeded')) { sessionStorage.setItem('kyc_access_request_id', 'AR_OLD_ATTEMPT'); sessionStorage.setItem('__seeded', '1'); } });
  const seen = await openKyc(page);
  await page.getByRole('button', { name: 'Start secure verification' }).click();
  await page.waitForURL(PARTNER_URL);
  // Back from the partner page (same tab, as the carrier redirects).
  const before = seen.filter((r) => r.url.includes('/api/v2/kyc/digilocker/verify')).length;
  await page.goto('/dashboard/compliance');
  await expect(page.getByRole('heading', { name: 'KYC & Regulatory Compliance' })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => sessionStorage.getItem('kyc_access_request_id'))).toBeNull();
  expect(seen.filter((r) => r.url.includes('/api/v2/kyc/digilocker/verify')).length).toBe(before);
});

test('KYC: the secure partner verification fits a phone screen', async ({ page }) => {
  await openKyc(page, undefined, { width: 390, height: 844 });
  const start = page.getByRole('button', { name: 'Start secure verification' });
  await start.scrollIntoViewIfNeeded();
  await expect(start).toBeInViewport();
  await page.screenshot({ path: '../docs/proof/kyc-hosted-primary-390.png' });
});
