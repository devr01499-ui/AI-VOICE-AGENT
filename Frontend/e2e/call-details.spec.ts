import { test, expect } from '@playwright/test';
import path from 'path';
import { loginAsTestUser, stubBackend, ok } from './helpers/dashboard';

/**
 * U6 (docs/COMPETITOR_GAP_BOLNA.md 9.3) — the call detail explains what happened:
 * player with speed (B14, unchanged), who ended the call and why, each webhook send with its result,
 * and an "Agent snapshot" tab with the prompt and settings the call ran with.
 */
const PROOF = path.resolve(process.cwd(), '../docs/proof/call-details');
const CALL = {
  id: 'call-det-1', callId: 'call-det-1', status: 'completed', callDirection: 'outbound', direction: 'outbound',
  recipientPhoneNumber: '+919812345678', contactNumber: '+919812345678', fromPhoneNumber: '+918045671234',
  agentName: 'Clinic Booker', durationSeconds: 95, billedMinutes: 2, hasRecording: true, recordingUrl: null,
  hasTranscript: true, summary: 'Booked a cleaning.', endReason: 'caller_hangup', endedBy: 'caller',
  createdAt: new Date().toISOString(),
};
const now = new Date().toISOString();
const DETAILS = {
  status: 'completed', endReason: 'caller_hangup', endedBy: 'caller', endDetail: null,
  webhookDeliveries: [
    { at: now, event: 'call_ended', target: 'agent', host: 'hooks.example.in', ok: true, httpStatus: 200, attempts: 1, durationMs: 230, error: null },
    { at: now, event: 'call_analyzed', target: 'agent', host: 'hooks.example.in', ok: false, httpStatus: null, attempts: 3, durationMs: 28000, error: 'No answer within 8 s' },
  ],
  agentSnapshots: [{
    at: now, handoff: false, agentId: 'a1', agentName: 'Clinic Booker', version: 3, savedAt: now, editedSince: true,
    settings: { name: 'Clinic Booker', agentType: 'prompt', systemPrompt: 'You book appointments for Lotus Dental. Version A.', firstMessage: 'Namaste, Lotus Dental here.', voice: 'Kore', model: 'gemini-live', temperature: 0.7, languageMode: 'auto', functions: ['book_slot'], knowledgeBaseDocs: 2, flowSteps: null },
  }],
};

async function openCall(page: import('@playwright/test').Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await loginAsTestUser(page);
  await stubBackend(page, {
    '/api/v2/calls/call-det-1/details': (route) => ok(route, DETAILS),
    '/api/v2/calls/call-det-1/handoffs': (route) => ok(route, { transfers: [], whatsapp: [] }),
    '/api/v2/calls/call-det-1/transcript': (route) => ok(route, []),
    '/api/v2/calls': (route) => ok(route, [CALL]),
  });
  await page.goto('/dashboard/calls');
  await page.getByRole('button', { name: /Transcript/ }).first().click({ timeout: 30_000 });
  const panel = page.getByTestId('call-details');
  await expect(panel).toBeVisible();
  return panel;
}

test('U6 how it ended: who hung up and the reason, in plain words; player keeps its speed control', async ({ page }) => {
  const panel = await openCall(page, 1440, 900);
  await expect(panel.getByTestId('call-ended-by')).toHaveText('The caller hung up');
  await expect(panel.getByTestId('call-end-reason')).toHaveText('Caller hung up');
  await expect(page.getByTestId('recording-player').getByLabel('Playback speed')).toBeVisible();
});

test('U6 webhooks tab lists each send with its result', async ({ page }) => {
  const panel = await openCall(page, 1440, 900);
  await panel.getByTestId('call-details-tab-webhooks').click();
  await expect(panel.getByTestId('call-details-tab-webhooks')).toHaveText('Webhooks (2)');
  const list = panel.getByTestId('call-webhooks');
  await expect(list).toContainText('Call ended to hooks.example.in');
  await expect(list).toContainText('Delivered · HTTP 200 · 1 try · 0.2 s');
  await expect(list).toContainText('Call analysed to hooks.example.in');
  await expect(list).toContainText('Not delivered · No answer within 8 s · 3 tries');
});

test('U6 agent snapshot tab shows the version, prompt and settings the call ran with', async ({ page }) => {
  const panel = await openCall(page, 1440, 900);
  await panel.getByTestId('call-details-tab-agent').click();
  await expect(panel.getByTestId('call-snapshot-version')).toHaveText('Version 3');
  await expect(panel.getByTestId('call-snapshot-prompt')).toHaveText('You book appointments for Lotus Dental. Version A.');
  await expect(panel.getByTestId('call-snapshot-edited')).toBeVisible();
  await expect(panel).toContainText('Namaste, Lotus Dental here.');
  await expect(panel).toContainText('book_slot');
  await expect(panel).toContainText('2 documents');
  await expect(panel.getByTestId('call-details-tab-agent')).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: path.join(PROOF, 'u6-agent-snapshot-1440.png'), animations: 'disabled' });
});

test('U6 phone: the panel fits and its tabs work', async ({ page }) => {
  const panel = await openCall(page, 390, 844);
  await panel.getByTestId('call-details-tab-webhooks').click();
  await expect(panel.getByTestId('call-webhooks')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(PROOF, 'u6-webhooks-390.png') });
});

test('U6 an older backend without the details route shows nothing and breaks nothing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await stubBackend(page, {
    '/api/v2/calls/call-det-1/details': (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"success":false,"error":"Not found"}' }),
    '/api/v2/calls/call-det-1/transcript': (route) => ok(route, []),
    '/api/v2/calls': (route) => ok(route, [CALL]),
  });
  await page.goto('/dashboard/calls');
  await page.getByRole('button', { name: /Transcript/ }).first().click({ timeout: 30_000 });
  await expect(page.getByTestId('recording-player')).toBeVisible();
  await expect(page.getByTestId('call-details')).toHaveCount(0);
});

test('U6 Reports drawer shows the same call details', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  const call = { id: 'call-det-1', recipientPhoneNumber: '+919812345678', fromPhoneNumber: '', direction: 'outbound', contactNumber: '+919812345678', businessNumber: '', status: 'completed', durationSeconds: 95, hasRecording: false, agent: { id: 'a1', name: 'Clinic Booker' } };
  const item = {
    id: 'rep-1', callId: 'call-det-1', queued: false, blueprintId: 'tpl-0', blueprintName: 'Clinic', status: 'completed',
    label: 'Booked', resultLabel: 'Booked', score: 90, confidence: 0.9, reviewNeeded: false, reviewReason: null, summary: 'Booked a cleaning.',
    fields: {}, evidenceQuotes: {}, hasHumanCorrection: false, reviewStatus: null, createdAt: now, updatedAt: now, call,
  };
  await stubBackend(page, {
    '/api/v2/calls/call-det-1/details': (route) => ok(route, DETAILS),
    '/api/v2/calls/call-det-1/handoffs': (route) => ok(route, { transfers: [], whatsapp: [] }),
    '/api/v2/reports/call-det-1': (route) => ok(route, item),
    '/api/v2/reports': (route) => {
      const u = new URL(route.request().url());
      if (u.pathname !== '/api/v2/reports') return ok(route, {});
      const items = [item];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { items, nextCursor: null, hasMore: false, totalCount: 1 }, items, nextCursor: null, hasMore: false, totalCount: 1 }) });
    },
  });
  await page.goto('/dashboard/reports');
  await page.getByText('+919812345678').first().click({ timeout: 30_000 });
  const panel = page.getByTestId('call-details');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('call-ended-by')).toHaveText('The caller hung up');
  await panel.getByTestId('call-details-tab-agent').click();
  await expect(panel.getByTestId('call-snapshot-version')).toHaveText('Version 3');
});
