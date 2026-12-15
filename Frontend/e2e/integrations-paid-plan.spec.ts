import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, TEST_USER } from './helpers/dashboard';

/**
 * Integrations are a paid-plan feature (owner decision 2026-12-15). The SERVER decides and enforces
 * it (profile.hasPaidPlan, 403 PAID_PLAN_REQUIRED; server test: test:integrations-paid); the
 * dashboard explains it: API keys, agent webhooks and MCP show a "needs a paid plan" notice.
 * The developer docs show the real API address and the real request fields.
 */
const AGENT = {
  id: '77777777-6666-4777-8888-999999999999', name: 'Order Bot', description: null, agentType: 'prompt', type: 'prompt',
  status: 'active', version: 1, workspaceId: null, model: null, voiceName: null, temperature: 0.7,
  systemPrompt: 'You confirm orders for Lotus Store.', flowGraph: null, languageMode: 'auto', direction: 'outbound', industry: 'other',
  agentConfig: JSON.stringify({}),
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

const profile = (hasPaidPlan: boolean) => ({
  id: TEST_USER.id, email: TEST_USER.email, fullName: TEST_USER.fullName, billingBalance: 0,
  callingBalanceMinutes: hasPaidPlan ? 700 : 20, accountType: hasPaidPlan ? 'developer' : 'free', hasPaidPlan, workspaceRole: 'owner',
});

async function signIn(page: Page, hasPaidPlan: boolean) {
  await loginAsTestUser(page);
  return stubBackend(page, {
    '/api/v2/agents/me/profile': (route) => ok(route, profile(hasPaidPlan)),
    [`/api/v2/agents/${AGENT.id}`]: (route) => ok(route, AGENT),
    '/api/v2/agents': (route) => ok(route, [AGENT]),
  });
}

for (const width of [1440, 390]) {
  test(`free workspace sees why API keys are locked (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await signIn(page, false);
    await page.goto('/dashboard/settings?tab=api');
    await expect(page.getByTestId('api-keys-paid-plan-notice')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('api-key-generate')).toBeDisabled();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `test-results/integrations-api-locked-${width}.png` });
  });
}

test('paid workspace can generate keys; the quickstart shows the real API address and fields', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, true);
  await page.goto('/dashboard/settings?tab=api');
  await expect(page.getByTestId('api-key-generate')).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByTestId('api-keys-paid-plan-notice')).toHaveCount(0);
  const quickstart = await page.locator('pre').filter({ hasText: 'curl -X POST' }).first().innerText();
  expect(quickstart).toContain('/api/v2/calls/outbound');
  expect(quickstart).toContain('"userData"');
  expect(quickstart).not.toContain(new URL(page.url()).origin); // not the website's own address
  await expect(page.getByText('120 requests/minute')).toHaveCount(0);
  await expect(page.getByText(/30 requests per 15 minutes/)).toBeVisible();
});

for (const paid of [false, true]) {
  test(`agent editor: webhooks and MCP ${paid ? 'have no lock on a paid plan' : 'explain the paid-plan rule'}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, paid);
    await page.goto('/dashboard');
    await page.getByRole('button', { name: 'Edit Studio' }).click({ timeout: 30_000 });
    await page.getByRole('button', { name: /Webhook Settings/ }).click();
    await page.getByRole('button', { name: /MCPs \(/ }).click();
    await expect(page.getByText(/n8n Webhook node/)).toBeVisible();
    await expect(page.getByTestId('webhooks-paid-plan-notice')).toHaveCount(paid ? 0 : 1);
    await expect(page.getByTestId('mcp-paid-plan-notice')).toHaveCount(paid ? 0 : 1);
    if (!paid) {
      // The editor covers the dashboard: "See plans" opens Billing in a new tab and keeps the editor (and unsaved edits).
      const link = page.getByTestId('webhooks-paid-plan-notice').getByRole('link', { name: 'See plans' });
      await expect(link).toHaveAttribute('href', '/dashboard/billing');
      await expect(link).toHaveAttribute('target', '_blank');
      const [tab] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
      await tab.waitForLoadState('domcontentloaded');
      expect(new URL(tab.url()).pathname).toBe('/dashboard/billing');
      await tab.close();
      await expect(page.getByTestId('webhooks-paid-plan-notice')).toBeVisible(); // still in the editor
      await page.screenshot({ path: 'test-results/integrations-agent-locked-1440.png' });
    }
  });
}

test('developer docs: real API address and fields, paid-plan note, webhook and MCP guides', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubBackend(page);
  await page.goto('/docs');
  await expect(page.getByTestId('docs-paid-plan-note')).toBeVisible({ timeout: 30_000 });
  const base = (await page.getByTestId('docs-api-base').innerText()).trim();
  expect(base).toMatch(/^https:\/\//);
  const body = await page.locator('body').innerText();
  expect(body).not.toContain('api.claritiy.com'); // that host does not exist
  const n8n = await page.locator('pre').first().innerText();
  expect(n8n).toContain(`${base}/api/v2/calls/outbound`);
  expect(n8n).toContain('userData');
  expect(n8n).not.toContain('variables');

  await page.getByRole('button', { name: /Webhooks \(call events\)/ }).click();
  const receiver = await page.locator('pre').filter({ hasText: 'express' }).innerText();
  expect(await page.locator('pre').filter({ hasText: '"event": "call_ended"' }).count()).toBe(1);
  expect(receiver).toContain('X-Claritiy-Signature-V2');
  expect(receiver).toContain('timingSafeEqual');
  expect(receiver).toContain("case 'call_ended'");

  await page.getByRole('button', { name: /MCP tools/ }).click();
  await expect(page.getByTestId('docs-mcp')).toContainText('MCP Server Trigger');
  await page.screenshot({ path: 'test-results/integrations-docs-mcp-1440.png' });
});
