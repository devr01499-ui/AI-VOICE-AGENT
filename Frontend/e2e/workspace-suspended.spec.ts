import { test, expect } from '@playwright/test';
import { loginAsTestUser, stubBackend, json } from './helpers/dashboard';

// Resale sweep 2026-12-03: when staff suspend an account (for example one that was resold), its
// owner and every team member are refused by the server. The dashboard must sign them out and say
// why on the sign-in page, not show raw codes on a broken dashboard.
for (const [code, text] of [
  ['WORKSPACE_SUSPENDED', 'The workspace you belong to has been suspended.'],
  ['ACCOUNT_SUSPENDED', 'Your account has been suspended.'],
] as const) {
  test(`${code}: signed out and told why on the sign-in page`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsTestUser(page, { once: true });
    const refuse = (route: any) => json(route, 403, { success: false, error: code, message: 'refused' });
    await stubBackend(page, { '/api/v2/agents/me/profile': refuse });
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
    await expect(page.getByText(text)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(code)).toHaveCount(0);
  });
}
