import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, json, managedNumbersOn, type CapturedRequest } from './helpers/dashboard';

/**
 * Bring your own carrier (owner 2026-12-18, docs/BYOC_VOBIZ_ARCHITECTURE.md). With the managed-number
 * flow switched off (default), Phone Numbers shows "Connect your phone number": the steps to open
 * and verify an account with the carrier, a keys form, then the numbers on that account to choose
 * from. Buying a number and the KYC tab are hidden. The customer picks the carrier (Vobiz or Plivo).
 * Server side: server/scripts/test_byoc_vobiz.js (14) and test_byoc_plivo.js (10).
 */
const AGENT = { id: 'agent-1', name: 'Front desk', status: 'active', agentType: 'prompt' };
const NUM = '+918045670001';
const CONN = { id: 'conn-1', provider: 'vobiz', authIdMasked: 'MA_****123', tokenLast4: 'abcd', status: 'active', connectedAt: '2026-12-18T10:00:00.000Z', lastHealthAt: null, lastHealthError: null, balance: 1500, balanceCurrency: 'INR', lowBalance: false, numbersLinked: 0 };

async function openNumbers(page: Page, opts: { connection?: unknown; connectAs?: unknown; failKeys?: boolean; viewport?: { width: number; height: number } } = {}) {
  await page.setViewportSize(opts.viewport || { width: 1440, height: 900 });
  await loginAsTestUser(page);
  const state = { connection: opts.connection ?? null, linked: false };
  const seen: CapturedRequest[] = await stubBackend(page, {
    '/api/v2/carrier-connections/numbers': (route, req) => {
      if (req.method === 'POST') { state.linked = true; return json(route, 201, { success: true, data: { phoneNumberId: 'pn-1', phoneNumber: NUM, inboundReady: true } }); }
      return ok(route, { numbers: [
        { phoneNumber: NUM, carrierStatus: 'active', usable: true, linked: state.linked, phoneNumberId: state.linked ? 'pn-1' : null, agentId: state.linked ? AGENT.id : null, inboundReady: state.linked },
        { phoneNumber: '+912240000009', carrierStatus: 'pending_purchase', usable: false, linked: false, phoneNumberId: null, agentId: null, inboundReady: false },
      ] });
    },
    '/api/v2/carrier-connections': (route, req) => {
      if (req.method === 'POST') {
        if (opts.failKeys) return json(route, 400, { success: false, error: { code: 'INVALID_CARRIER_KEYS', message: 'Your carrier did not accept these keys. Copy the Auth ID and Auth Token again from your carrier console and paste them here.' } });
        state.connection = opts.connectAs ?? CONN;
        return json(route, 201, { success: true, data: { connection: state.connection } });
      }
      return ok(route, { connection: state.connection, managedNumbers: false });
    },
    '/api/v2/agents/me/profile': (route) => ok(route, { id: 'u', accountType: 'startup', callingBalanceMinutes: 500 }),
    '/api/v2/agents': (route) => ok(route, [AGENT]),
    '/api/v2/numbers': (route) => ok(route, state.linked ? [{ id: 'pn-1', phoneNumber: NUM, type: 'local', region: 'Bengaluru', status: 'active', kycStatus: 'verified', assignedAgentId: AGENT.id, source: 'byoc' }] : []),
  });
  await page.goto('/dashboard/numbers');
  return seen;
}

test('connect your own carrier account, then choose a number (no buying, no KYC here)', async ({ page }) => {
  const seen = await openNumbers(page);
  const panel = page.getByTestId('carrier-connect-panel');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Buy number' })).toHaveCount(0);
  await expect(page.getByTestId('carrier-setup-steps')).toContainText('Finish KYC with the carrier');
  await expect(panel).toContainText('Vobiz');
  await expect(panel.getByRole('link', { name: /Open Vobiz/ })).toHaveAttribute('href', 'https://vobiz.ai');
  await page.screenshot({ path: '../docs/proof/byoc/connect-1440.png', fullPage: true });

  await page.getByTestId('carrier-auth-id').fill('MA_TEST123');
  await page.getByTestId('carrier-auth-token').fill('secret_token_abcd');
  await page.getByTestId('carrier-connect-submit').click();
  await page.getByTestId('carrier-connected-dialog').getByRole('button', { name: 'OK' }).click({ timeout: 15_000 });
  const connect = seen.find((r) => r.method === 'POST' && r.url.endsWith('/api/v2/carrier-connections'));
  expect(connect?.body).toEqual({ provider: 'vobiz', authId: 'MA_TEST123', authToken: 'secret_token_abcd' });

  const connected = page.getByTestId('carrier-connected-panel');
  await expect(connected).toContainText('MA_****123');
  await expect(connected).toContainText('token ending abcd');
  await expect(connected).not.toContainText('secret_token');
  await expect(page.getByTestId('carrier-number-+912240000009')).toContainText('Not usable yet');
  await expect(page.getByTestId('carrier-link-+912240000009')).toHaveCount(0);

  await page.getByTestId(`carrier-link-${NUM}`).click();
  await page.getByTestId('carrier-number-linked-dialog').getByRole('button', { name: 'OK' }).click({ timeout: 15_000 });
  const link = seen.find((r) => r.method === 'POST' && r.url.endsWith('/api/v2/carrier-connections/numbers'));
  expect(link?.body).toEqual({ phoneNumber: NUM, agentId: AGENT.id });
  await expect(page.getByTestId(`carrier-number-${NUM}`)).toContainText('In use by Claritiy');
  await expect(page.getByRole('cell', { name: NUM })).toBeVisible();
  await expect(page.getByText('KYC Pending')).toHaveCount(0);
  await page.screenshot({ path: '../docs/proof/byoc/connected-1440.png', fullPage: true });
});

test('choosing Plivo shows its own steps and connects a Plivo account (balance in US dollars)', async ({ page }) => {
  const plivoConn = { ...CONN, id: 'conn-p', provider: 'plivo', authIdMasked: 'MAX****Y12', balance: 25.5, balanceCurrency: 'USD' };
  const seen = await openNumbers(page, { connectAs: plivoConn });
  await expect(page.getByTestId('carrier-choice-vobiz')).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 });
  await page.getByTestId('carrier-choice-plivo').click();
  await expect(page.getByTestId('carrier-choice-plivo')).toHaveAttribute('aria-checked', 'true');
  const steps = page.getByTestId('carrier-setup-steps');
  await expect(steps).toContainText('Create your Plivo account');
  await expect(steps.getByRole('link', { name: /Open Plivo/ })).toHaveAttribute('href', 'https://www.plivo.com');
  await expect(page.getByTestId('carrier-auth-id')).toHaveAttribute('placeholder', /^MAX/);
  await page.screenshot({ path: '../docs/proof/byoc/connect-plivo-1440.png', fullPage: true });
  await page.getByTestId('carrier-auth-id').fill('MAABCDEFGHIJ12345678');
  await page.getByTestId('carrier-auth-token').fill('plivo_secret_token_9876');
  await page.getByTestId('carrier-connect-submit').click();
  await page.getByTestId('carrier-connected-dialog').getByRole('button', { name: 'OK' }).click({ timeout: 15_000 });
  const connect = seen.find((r) => r.method === 'POST' && r.url.endsWith('/api/v2/carrier-connections'));
  expect(connect?.body).toEqual({ provider: 'plivo', authId: 'MAABCDEFGHIJ12345678', authToken: 'plivo_secret_token_9876' });
  const connected = page.getByTestId('carrier-connected-panel');
  await expect(connected).toContainText('Plivo account');
  await expect(connected).toContainText('balance USD 25.50');
  await expect(connected).not.toContainText('Vobiz');
});

test('keys the carrier refuses show a plain message next to the form', async ({ page }) => {
  await openNumbers(page, { failKeys: true });
  await page.getByTestId('carrier-auth-id').fill('MA_TEST123', { timeout: 30_000 });
  await page.getByTestId('carrier-auth-token').fill('wrong_token_1234');
  await page.getByTestId('carrier-connect-submit').click();
  await expect(page.getByTestId('carrier-keys-error')).toContainText('did not accept these keys');
});

test('keys that stopped working: calls paused notice and a field for the new token', async ({ page }) => {
  await openNumbers(page, { connection: { ...CONN, status: 'invalid_credentials', lastHealthError: 'The carrier stopped accepting the saved keys.' } });
  await expect(page.getByTestId('carrier-needs-keys')).toContainText('Calls on your number are paused', { timeout: 30_000 });
  await expect(page.getByTestId('carrier-keys-form-rotate')).toBeVisible();
  await expect(page.getByTestId('carrier-auth-id')).toHaveCount(0);
});

test('phone layout: the connect panel fits 390 px', async ({ page }) => {
  await openNumbers(page, { viewport: { width: 390, height: 844 } });
  await expect(page.getByTestId('carrier-connect-panel')).toBeVisible({ timeout: 30_000 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: '../docs/proof/byoc/connect-390.png', fullPage: true });
});

test('Settings has no KYC tab while the managed-number flow is off, and has it when switched on', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await stubBackend(page, { '/api/v2/carrier-connections': (route) => ok(route, { connection: null, managedNumbers: false }) });
  await page.goto('/dashboard/settings');
  await expect(page.getByTestId('settings-tab-workspace')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('settings-tab-kyc')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });

  const page2 = await page.context().newPage();
  await loginAsTestUser(page2);
  await page2.setViewportSize({ width: 1440, height: 900 });
  await stubBackend(page2, managedNumbersOn);
  await page2.goto('/dashboard/settings');
  await expect(page2.getByTestId('settings-tab-kyc')).toBeVisible({ timeout: 30_000 });
});
