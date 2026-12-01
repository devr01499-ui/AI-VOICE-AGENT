import { test, expect, type Page } from '@playwright/test';
import { stubBackend, json, type CapturedRequest } from './helpers/dashboard';

/**
 * Website assistant (feat/website-chatbot): text + voice on public pages, lead form with consent.
 * The chatbot API and the voice WebSocket are stubbed; the server side is covered by test:site-chat.
 */

test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
});

const CONSENT = { version: 'lead-v1', text: 'I agree that Claritiy Voice may contact me about this enquiry.' };
const CONFIG = { enabled: true, voiceEnabled: true, maxMessageChars: 1000, voiceMaxSeconds: 180, consent: CONSENT };

async function setup(page: Page, opts: { config?: object; reply?: object; messageStatus?: number } = {}): Promise<CapturedRequest[]> {
  return stubBackend(page, {
    '/site-chat/config': (route) => json(route, 200, { data: { ...CONFIG, ...(opts.config || {}) } }),
    '/site-chat/message': (route) => opts.messageStatus
      ? json(route, opts.messageStatus, { error: 'VISITOR_LIMIT', message: "You've sent a lot of questions this hour." })
      : json(route, 200, { data: { reply: 'The Startup plan is ₹3,799 for 750 minutes. See /pricing for all plans.', sources: [{ title: 'Pricing', url: '/pricing' }], leadIntent: false, conversationId: 'conv-e2e-1', ...(opts.reply || {}) } }),
    '/site-chat/leads': (route) => json(route, 201, { data: { id: 'lead-1', received: true } }),
    '/site-chat/voice-session': (route) => json(route, 200, { data: { ticket: 'ticket-e2e', path: '/api/v2/site-chat/voice', maxSeconds: 180, conversationId: 'conv-e2e-1' } }),
  });
}

async function openAssistant(page: Page) {
  await page.goto('/');
  await page.getByTestId('site-chat-launcher').click({ timeout: 20_000 });
  await expect(page.getByTestId('site-chat-panel')).toBeVisible();
}

test('text chat: suggestions, answer with sources, in-site links', async ({ page }) => {
  const seen = await setup(page);
  await openAssistant(page);
  await page.getByRole('button', { name: 'What does it cost?' }).click();
  await expect(page.getByText('The Startup plan is ₹3,799 for 750 minutes.')).toBeVisible();
  const req = seen.find((r) => r.url.includes('/site-chat/message'))!;
  expect(req.body.message).toBe('What does it cost?');
  expect(req.body.conversationId).toBeTruthy();
  await expect(page.getByTestId('site-chat-panel').getByRole('link', { name: 'Pricing', exact: true })).toBeVisible();
  await page.getByTestId('site-chat-panel').getByRole('link', { name: '/pricing', exact: true }).click();
  await expect(page).toHaveURL(/\/pricing$/);
  // Follow-up question carries the earlier turns; Escape closes the panel.
  await page.getByLabel('Your question').fill('And does it speak Hindi?');
  await page.keyboard.press('Enter');
  await expect.poll(() => seen.filter((r) => r.url.includes('/site-chat/message')).length).toBe(2);
  const second = seen.filter((r) => r.url.includes('/site-chat/message'))[1];
  expect(second.body.history.map((h: any) => h.role)).toEqual(['user', 'assistant']);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('site-chat-panel')).toHaveCount(0);
});

test('lead form: shown on buying intent, consent required, server consent version sent', async ({ page }) => {
  const seen = await setup(page, { reply: { reply: 'Happy to set up a demo. Please leave your details in the form below.', leadIntent: true, sources: [] } });
  await openAssistant(page);
  await page.getByLabel('Your question').fill('Can someone call me for a demo?');
  await page.keyboard.press('Enter');
  const form = page.getByTestId('site-chat-lead-form');
  await expect(form).toBeVisible();
  await form.getByLabel('Name').fill('Asha Verma');
  await form.getByLabel('Phone').fill('+91 98123 45678');
  const sendBtn = form.getByRole('button', { name: 'Send details' });
  await expect(sendBtn).toBeDisabled();
  await expect(form.getByText(CONSENT.text)).toBeVisible();
  await form.getByLabel('I agree to be contacted').check();
  await sendBtn.click();
  await expect(page.getByTestId('site-chat-lead-done')).toBeVisible();
  const lead = seen.find((r) => r.url.includes('/site-chat/leads'))!;
  expect(lead.body).toMatchObject({ name: 'Asha Verma', phone: '+91 98123 45678', consent: true, consentVersion: 'lead-v1', channel: 'chat' });
  expect(lead.body.consentText).toBeUndefined();
});

test('limits and switches: clear message on a limit; hidden when off and on the sign-in screen', async ({ page }) => {
  await setup(page, { messageStatus: 429 });
  await openAssistant(page);
  await page.getByLabel('Your question').fill('hello');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText("You've sent a lot of questions this hour.");

  await page.goto('/dashboard');
  await page.waitForTimeout(4_000);
  await expect(page.getByTestId('site-chat-launcher')).toHaveCount(0);
});

test('assistant hidden when switched off in the admin console', async ({ page }) => {
  await setup(page, { config: { enabled: false } });
  await page.goto('/');
  await page.waitForTimeout(4_000);
  await expect(page.getByTestId('site-chat-launcher')).toHaveCount(0);
});

test('voice chat: ticket, microphone audio out, assistant audio and captions in, lead form, end', async ({ page }) => {
  const seen = await setup(page);
  const fromBrowser: any[] = [];
  let wsUrl = '';
  await page.routeWebSocket(/site-chat\/voice/, (ws) => {
    wsUrl = ws.url();
    ws.onMessage((m) => {
      const msg = JSON.parse(String(m));
      fromBrowser.push(msg);
      if (msg.type === 'end') ws.send(JSON.stringify({ event: 'ended', reason: 'visitor_ended', message: 'Voice chat ended.' }));
    });
    ws.send(JSON.stringify({ event: 'ready', maxSeconds: 180 }));
    setTimeout(() => {
      ws.send(JSON.stringify({ event: 'audio', data: 'AAAAAAAAAAAAAAAA' }));
      ws.send(JSON.stringify({ event: 'transcript', role: 'assistant', text: 'Namaste! How can I help?' }));
      ws.send(JSON.stringify({ event: 'turn_complete' }));
      ws.send(JSON.stringify({ event: 'lead_form', form: { name: 'Ravi', need: 'COD confirmation calls in Hindi', preferredTime: 'after 6 pm' } }));
    }, 300);
  });
  await openAssistant(page);
  await page.getByRole('button', { name: 'Talk to the assistant' }).click();
  await expect(page.getByTestId('site-chat-voice-bar')).toBeVisible();
  await expect(page.getByText('Namaste! How can I help?')).toBeVisible();
  await expect(page.getByTestId('site-chat-lead-form')).toBeVisible();
  // Filled from what the visitor said; they only add phone/email and consent.
  await expect(page.getByTestId('site-chat-lead-form').getByLabel('Name')).toHaveValue('Ravi');
  await expect(page.getByTestId('site-chat-lead-form').getByLabel('Best time to call')).toHaveValue('after 6 pm');
  expect(wsUrl).toContain('ticket=ticket-e2e');
  expect(seen.some((r) => r.url.includes('/site-chat/voice-session') && r.method === 'POST')).toBe(true);
  await expect.poll(() => fromBrowser.filter((m) => m.type === 'audio').length, { timeout: 10_000 }).toBeGreaterThan(2);
  expect(fromBrowser.find((m) => m.type === 'audio').data).toMatch(/^[A-Za-z0-9+/=]+$/);
  await page.getByRole('button', { name: 'End', exact: true }).click();
  await expect(page.getByTestId('site-chat-voice-bar')).toHaveCount(0);
  expect(fromBrowser.some((m) => m.type === 'end')).toBe(true);
  await expect(page.getByLabel('Your question')).toBeVisible();
});

test('streaming: the answer grows as it arrives; a demo request fills the form from the conversation', async ({ page }) => {
  const sse = (ev: string, data: unknown) => `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`;
  await stubBackend(page, {
    '/site-chat/config': (route) => json(route, 200, { data: CONFIG }),
    '/site-chat/message': (route) => {
      expect(route.request().headers()['accept']).toContain('text/event-stream');
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        body: sse('delta', { text: 'Great choice, Asha! ' }) + sse('delta', { text: 'For a clinic the AI receptionist books ' }) + sse('delta', { text: 'appointments in Hindi and English. ' })
          + sse('done', { data: { reply: 'Great choice, Asha! For a clinic the AI receptionist books appointments in Hindi and English. I have filled the demo form below for you.', sources: [], leadIntent: true, conversationId: 'c1', form: { name: 'Asha', company: 'Smile Dental', need: 'AI receptionist for a dental clinic', preferredTime: '9 am to 12 noon' } } }),
      });
    },
  });
  await openAssistant(page);
  await page.getByLabel('Your question').fill('I run a dental clinic, Smile Dental. Can your team call me between 9 and 12 for a demo? I am Asha.');
  await page.keyboard.press('Enter');
  await expect(page.getByText('I have filled the demo form below for you.')).toBeVisible();
  // One assistant bubble for the whole answer (pieces joined, not one bubble per piece).
  await expect(page.getByText(/^Great choice, Asha!/)).toHaveCount(1);
  const form = page.getByTestId('site-chat-lead-form');
  await expect(form).toBeVisible();
  await expect(form.getByLabel('Name')).toHaveValue('Asha');
  await expect(form.getByLabel('Company')).toHaveValue('Smile Dental');
  await expect(form.getByLabel('What do you need?')).toHaveValue('AI receptionist for a dental clinic');
  await expect(form.getByLabel('Best time to call')).toHaveValue('9 am to 12 noon');
  await expect(form.getByText("I've filled in what you told me")).toBeVisible();
});

test('voice greeting after a text answer starts its own bubble (it used to be glued to the text answer)', async ({ page }) => {
  await setup(page);
  await page.routeWebSocket(/site-chat\/voice/, (ws) => {
    ws.onMessage(() => {});
    ws.send(JSON.stringify({ event: 'ready', maxSeconds: 180 }));
    setTimeout(() => {
      ws.send(JSON.stringify({ event: 'transcript', role: 'assistant', text: 'Hello! Welcome to Claritiy Voice.' }));
      ws.send(JSON.stringify({ event: 'transcript', role: 'assistant', text: ' How can I help?' }));
      ws.send(JSON.stringify({ event: 'turn_complete' }));
    }, 300);
  });
  await openAssistant(page);
  await page.getByRole('button', { name: 'What does it cost?' }).click();
  const textAnswer = page.getByText('The Startup plan is ₹3,799 for 750 minutes.', { exact: false });
  await expect(textAnswer).toBeVisible();
  await page.getByRole('button', { name: 'Talk to the assistant' }).click();
  await expect(page.getByText('Hello! Welcome to Claritiy Voice. How can I help?', { exact: true })).toBeVisible();
  await expect(textAnswer).not.toContainText('Hello! Welcome');
});

test('mobile: the assistant fills the screen without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await openAssistant(page);
  const box = await page.getByTestId('site-chat-panel').boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(388);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
