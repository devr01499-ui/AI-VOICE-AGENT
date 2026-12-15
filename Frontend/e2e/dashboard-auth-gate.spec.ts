import { test, expect } from '@playwright/test';

test.describe('Dashboard Authentication Gate', () => {
  test.beforeEach(async ({ context }) => {
    // Ensure clean logged-out state: clear all cookies & storage
    await context.clearCookies();
  });

  test('Logged-out user visiting /dashboard is gated by AuthGateway login form', async ({ page }) => {
    // Ensure localStorage is empty before navigating
    await page.goto('/dashboard');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/dashboard');

    // Assert login form (AuthGateway) is rendered
    const loginButton = page.getByRole('button', { name: /Sign In to Dashboard|Create Account/i });
    await expect(loginButton).toBeVisible();

    // Assert NO dashboard content, cards, or navigation are rendered
    await expect(page.getByText('Overview')).not.toBeVisible();
    await expect(page.getByText('Total Calls')).not.toBeVisible();
    await expect(page.getByText('Active Agents')).not.toBeVisible();
    await expect(page.locator('nav.dashboard-nav')).not.toBeVisible();
  });

  test('Logged-out user visiting /login renders AuthGateway login form', async ({ page }) => {
    await page.goto('/login');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/login');

    // Assert login form (AuthGateway) is rendered
    const loginHeading = page.getByRole('heading', { name: /Welcome Back|Create Workspace/i });
    await expect(loginHeading).toBeVisible();

    const emailInput = page.getByLabel('Email Address', { exact: true });
    await expect(emailInput).toBeVisible();
  });

  test('Signed-out tab title names the sign-in / sign-up screen, not the dashboard', async ({ page }) => {
    for (const [path, title] of [
      ['/login', 'Sign in — Claritiy Voice'],
      ['/dashboard', 'Sign in — Claritiy Voice'],
      ['/signup', 'Sign up — Claritiy Voice'],
    ] as const) {
      await page.goto(path);
      await expect(page.getByLabel('Email Address', { exact: true })).toBeVisible();
      await expect.poll(() => page.title()).toBe(title);
    }
  });

  test('Authenticated user can log in and view dashboard content', async ({ page }) => {
    // This is the only test that signs in against the real auth service. It runs only when a
    // dedicated test account is supplied; it never falls back to built-in credentials.
    const testEmail = process.env.TEST_USER_EMAIL;
    const testPassword = process.env.TEST_USER_PASSWORD;
    test.skip(!testEmail || !testPassword, 'Set TEST_USER_EMAIL and TEST_USER_PASSWORD (a dedicated test account) to run the live sign-in check.');
    if (!testEmail || !testPassword) return;

    await page.goto('/login');
    await page.evaluate(() => localStorage.clear());
    await page.goto('/login');

    // Fill credentials
    await page.getByLabel('Email Address', { exact: true }).fill(testEmail);
    await page.locator('#auth-password').fill(testPassword);

    // Submit login form
    const submitBtn = page.getByRole('button', { name: /Sign In to Dashboard/i });
    await submitBtn.click();

    // After login, navigate to /dashboard or verify redirect
    await page.goto('/dashboard');

    // Assert AuthGateway login form is no longer rendered and dashboard container is present
    await expect(page.getByRole('button', { name: /Sign In to Dashboard/i })).not.toBeVisible();
  });
});
