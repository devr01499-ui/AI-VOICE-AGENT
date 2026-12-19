import { test, expect } from '@playwright/test';
import path from 'path';
import { loginAsTestUser, stubBackend, ok, json } from './helpers/dashboard';

/**
 * U7 (docs/COMPETITOR_GAP_BOLNA.md 9.3) — the agent editor:
 *  - one sticky footer on every screen size: "Saved 5 min ago" / "Unsaved changes", Call me, Save, Publish
 *  - every section says what it is set to while closed
 *  - a change inside any section counts as unsaved (it used to count only name, voice, language,
 *    direction, prompt and greeting, so after one save a section change could not be saved)
 *  - Call me opens the real-call dialog with this agent and the number used last time on this device
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/editor-footer');
const AGENT_ID = '55555555-6666-4777-8888-999999999999';
const agent = () => ({
  id: AGENT_ID, name: 'Lotus Receptionist', description: null, agentType: 'prompt', type: 'prompt',
  status: 'active', version: 1, workspaceId: null, model: null, voiceName: 'Kore', temperature: 0.7,
  systemPrompt: 'You answer questions for Lotus Dental.', flowGraph: null, languageMode: 'auto', direction: 'inbound', industry: 'other',
  agentConfig: JSON.stringify({ callSettings: { recordingEnabled: false, maxDurationSeconds: 900 } }),
  createdAt: new Date(Date.now() - 86400000).toISOString(), updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
});

async function openEditor(page: import('@playwright/test').Page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await loginAsTestUser(page);
  const a = agent();
  const seen = await stubBackend(page, {
    '/api/v2/numbers': (route) => ok(route, [{ id: 'n1', phoneNumber: '+918045671234', status: 'active', telephonyProvider: 'vobiz' }]),
    [`/api/v2/agents/${AGENT_ID}`]: (route) => ok(route, a),
    '/api/v2/agents': (route) => ok(route, [a]),
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Edit Studio' }).click({ timeout: 30_000 });
  await expect(page.getByTestId('editor-footer')).toBeVisible();
  return seen;
}

test('U7 footer on desktop: saved time, Call me, Save, Publish; one Save button only', async ({ page }) => {
  await openEditor(page);
  const footer = page.getByTestId('editor-footer');
  await expect(page.getByTestId('editor-save-status')).toHaveText('Saved 5 min ago');
  await expect(footer.getByRole('button', { name: 'Call me' })).toBeVisible();
  await expect(footer.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  await expect(footer.getByRole('button', { name: 'Publish', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(1);
  // The footer stays on screen (sticky) at the bottom of the window.
  const box = await footer.boundingBox();
  expect(box && box.y + box.height).toBeGreaterThan(890);
  await page.screenshot({ path: path.join(PROOF, 'u7-editor-1440.png') });
});

test('U7 closed sections say what they are set to; the line hides when the section opens', async ({ page }) => {
  await openEditor(page);
  await expect(page.getByTestId('section-summary-callSettings')).toContainText('Recording off · max 15 min');
  await expect(page.getByTestId('section-summary-speech')).toContainText('Speed 1.0x');
  await expect(page.getByTestId('section-summary-webhooks')).toHaveText('Not set');
  await expect(page.getByTestId('section-summary-functions')).toHaveText('None added');
  await expect(page.getByTestId('section-summary-kb')).toHaveText('No documents linked');
  await page.getByRole('button', { name: /Call Settings/ }).click();
  await expect(page.getByTestId('section-summary-callSettings')).toHaveCount(0);
  await page.getByTestId('recording-enabled').check();
  await page.getByRole('button', { name: /Call Settings/ }).click();
  await expect(page.getByTestId('section-summary-callSettings')).toContainText('Recording on');
});

test('U7 a change inside a section is unsaved, also after an earlier save; Save stores it', async ({ page }) => {
  const seen = await openEditor(page);
  const status = page.getByTestId('editor-save-status');
  const save = page.getByTestId('editor-footer').getByRole('button', { name: 'Save', exact: true });
  // First save (a prompt change), as a customer would.
  await page.locator('textarea').first().fill('You answer questions for Lotus Dental. Be brief.');
  await expect(status).toHaveText('Unsaved changes');
  await save.click();
  await expect.poll(() => seen.filter((r) => r.method === 'PUT').length).toBe(1);
  await expect(status).toHaveText(/Saved/);
  await expect(save).toBeDisabled();
  // Then a change inside a section: it must be unsaved and savable.
  await page.getByRole('button', { name: /Call Settings/ }).click();
  await page.getByTestId('recording-enabled').check();
  await expect(status).toHaveText('Unsaved changes');
  await expect(save).toBeEnabled();
  await save.click();
  await expect.poll(() => seen.filter((r) => r.method === 'PUT').length).toBe(2);
  const body = seen.filter((r) => r.method === 'PUT').pop()!.body;
  const cfg = typeof body.agentConfig === 'string' ? JSON.parse(body.agentConfig) : body.agentConfig;
  expect(cfg.callSettings.recordingEnabled).toBe(true);
  await expect(status).toHaveText(/Saved (✓|just now)/);
});

test('U7 leaving with an unsaved section change asks first', async ({ page }) => {
  await openEditor(page);
  await page.getByRole('button', { name: /Speech Settings/ }).click();
  await page.getByRole('button', { name: /Call Settings/ }).click();
  await page.getByTestId('recording-enabled').check();
  await page.getByTitle('Back to dashboard').click();
  await expect(page.getByText('Leave without saving?')).toBeVisible();
});

test('U7 Call me opens the real-call dialog with this agent and the number used last time', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('call_me_number', '+919812345678'));
  const seen = await openEditor(page);
  await page.getByTestId('editor-footer').getByRole('button', { name: 'Call me' }).click();
  await expect(page.getByTestId('agent-select')).toHaveValue(AGENT_ID, { timeout: 15_000 });
  await expect(page.getByPlaceholder('+91 98765 43210')).toHaveValue('+919812345678');
  expect(seen.filter((r) => r.method === 'PUT').length).toBe(0); // nothing to save: no save
});

test('U7 Call me saves unsaved changes first', async ({ page }) => {
  const seen = await openEditor(page);
  await page.getByRole('button', { name: /Call Settings/ }).click();
  await page.getByTestId('recording-enabled').check();
  await page.getByTestId('editor-footer').getByRole('button', { name: 'Call me' }).click();
  await expect.poll(() => seen.filter((r) => r.method === 'PUT').length).toBe(1);
  await expect(page.getByTestId('agent-select')).toHaveValue(AGENT_ID, { timeout: 15_000 });
});

test('U7 phone: the footer fits with all three buttons', async ({ page }) => {
  await openEditor(page, 390, 844);
  const footer = page.getByTestId('editor-footer');
  for (const name of ['Call me', 'Save', 'Publish']) await expect(footer.getByRole('button', { name, exact: true })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  const fb = await footer.boundingBox();
  expect(fb && fb.x + fb.width).toBeLessThanOrEqual(391);
  await page.screenshot({ path: path.join(PROOF, 'u7-editor-390.png') });
});

test('U7 a new agent keeps the greeting typed before its first save (it used to be wiped)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  const NEWID = '77777777-6666-4777-8888-999999999999';
  const seen = await stubBackend(page, {
    '/api/v2/agents': (route) => {
      if (route.request().method() === 'POST') return json(route, 201, { success: true, data: { id: NEWID, name: 'New', agentType: 'prompt', status: 'draft', agentConfig: '{}', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } });
      return ok(route, []);
    },
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Create an Agent' }).click({ timeout: 30_000 });
  await page.getByTestId('create-agent-dialog').getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByTestId('editor-save-status')).toHaveText('Not saved yet');
  const greet = page.getByPlaceholder(/Leave empty and the agent opens naturally/);
  await greet.fill('Namaste, this is Priya from Lotus Dental.');
  await page.getByTestId('editor-footer').getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => seen.filter((r) => r.method === 'POST').length).toBe(1);
  await expect(page.getByTestId('editor-save-status')).toHaveText(/Saved (✓|just now)/);
  await page.waitForTimeout(500);
  await expect(greet).toHaveValue('Namaste, this is Priya from Lotus Dental.');
  await expect(page.getByTestId('editor-save-status')).not.toHaveText('Unsaved changes');
});
