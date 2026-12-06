import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok } from './helpers/dashboard';

/**
 * Owner 2026-12-06: "any agent built can talk like a human ... street style, professional, friendly,
 * based on the agent". The prompt editor's "Intelligence & Response Style" section now has a
 * Conversation Style choice, saved as agentConfig.conversationStyle (the server turns it into the
 * call instructions: server/scripts/test_conversation_rag.js K8, K9).
 */
const AGENT = {
  id: '88888888-1111-4222-8333-444444444444', name: 'Jolly Recruiter', description: null, agentType: 'prompt', type: 'prompt',
  status: 'active', version: 1, workspaceId: null, model: null, voiceName: null, temperature: 0.7,
  systemPrompt: 'You are Jolly, a recruiter for ABC Private Limited.', flowGraph: null, agentConfig: '{}', languageMode: 'auto',
  direction: 'outbound', industry: 'recruitment', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

async function openStyle(page: Page, agent: typeof AGENT, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await loginAsTestUser(page);
  const seen = await stubBackend(page, {
    [`/api/v2/agents/${agent.id}`]: (route) => ok(route, agent),
    '/api/v2/agents': (route) => ok(route, [agent]),
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Edit Studio' }).click({ timeout: 30_000 });
  // On a phone the editor shows one panel at a time: settings are under "2. Settings & Tools".
  if (width < 768) await page.getByRole('button', { name: '2. Settings & Tools' }).click();
  await page.getByRole('button', { name: 'Intelligence & Response Style' }).click();
  const box = page.getByTestId('conversation-style');
  await expect(box).toBeVisible();
  return { seen, box };
}

test('conversation style: a new agent starts on Auto; Street-smart is saved with the agent', async ({ page }) => {
  const { seen, box } = await openStyle(page, AGENT, 1440, 900);
  for (const label of ['Auto', 'Professional', 'Friendly', 'Street-smart', 'Empathetic', 'Energetic sales']) {
    await expect(box.getByRole('button', { name: new RegExp(`^${label}`) })).toBeVisible();
  }
  await expect(box.getByRole('button', { name: /^Auto/ })).toHaveAttribute('aria-pressed', 'true');

  await box.getByRole('button', { name: /^Street-smart/ }).click();
  await expect(box.getByRole('button', { name: /^Street-smart/ })).toHaveAttribute('aria-pressed', 'true');
  await box.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/conversation-style-1440.png' });
  await page.getByRole('button', { name: /^Save$/ }).click();

  const put = () => seen.find((r) => r.method === 'PUT' && r.url.includes(`/api/v2/agents/${AGENT.id}`));
  await expect.poll(() => put()?.body?.agentConfig?.conversationStyle, { timeout: 15_000 }).toBe('street_smart');
});

test('conversation style: a saved style is shown again when the agent is reopened (mobile too)', async ({ page }) => {
  const saved = { ...AGENT, agentConfig: JSON.stringify({ conversationStyle: 'professional' }) };
  const { box } = await openStyle(page, saved, 390, 844);
  await expect(box.getByRole('button', { name: /^Professional/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(box.getByRole('button', { name: /^Auto/ })).toHaveAttribute('aria-pressed', 'false');
  // Nothing spills out of the section on a phone.
  const overflow = await box.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await box.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/conversation-style-390.png' });
});

test('conversation style: an unknown stored value shows Auto instead of breaking the editor', async ({ page }) => {
  const odd = { ...AGENT, agentConfig: JSON.stringify({ conversationStyle: 'shouty' }) };
  const { box } = await openStyle(page, odd, 1440, 900);
  await expect(box.getByRole('button', { name: /^Auto/ })).toHaveAttribute('aria-pressed', 'true');
});
