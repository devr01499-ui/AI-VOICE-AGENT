import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok } from './helpers/dashboard';

/**
 * Owner request 2026-12-16: every feature of the prompt-based and the conversational agent editor
 * has a "?" mark that opens a Claritiy dialog explaining how to use it (lib/helpTopics).
 *  - each mark opens its own topic (title, summary, numbered steps) and "Got it" closes it;
 *  - a mark on a section header does not also open or close the section;
 *  - the flow editor's step help follows the selected step type;
 *  - every topic is complete and never names a telephony carrier (white-label rule).
 */

const NOW = new Date().toISOString();
const PROMPT_AGENT = {
  id: '11111111-2222-4333-8444-555555555555', name: 'Lotus Booking', description: null,
  agentType: 'prompt', type: 'prompt', status: 'active', version: 1, workspaceId: null, model: null,
  voiceName: null, temperature: 0.7, systemPrompt: 'You are Meera, the booking assistant for Lotus Yoga Studio.',
  flowGraph: null, agentConfig: '{}', languageMode: 'auto', direction: 'outbound', industry: 'other',
  createdAt: NOW, updatedAt: NOW,
};
const FLOW_AGENT = {
  ...PROMPT_AGENT,
  id: '22222222-3333-4444-8555-666666666666', name: 'Lotus Flow', agentType: 'conversational', type: 'conversational',
  systemPrompt: 'You work for Lotus Dental Clinic.',
  flowGraph: {
    schemaVersion: 1,
    nodes: [
      { id: 'n1', type: 'conversation', position: { x: 300, y: 80 }, data: { label: 'Welcome', text: 'Namaste!' } },
      { id: 'n2', type: 'logicSplit', position: { x: 300, y: 260 }, data: { label: 'Intent Split', variable: 'user_intent' } },
      { id: 'n3', type: 'ending', position: { x: 300, y: 440 }, data: { label: 'Goodbye', text: 'Thank you!' } },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'n2' }, { id: 'e2', source: 'n2', target: 'n3', label: 'is done' }],
  },
};

async function openEditor(page: Page, agent: typeof PROMPT_AGENT, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await loginAsTestUser(page);
  await stubBackend(page, {
    '/api/v2/knowledge-base': (route) => ok(route, []),
    [`/api/v2/agents/${agent.id}`]: (route) => ok(route, agent),
    '/api/v2/agents': (route) => ok(route, [agent]),
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Edit Studio' }).first().click({ timeout: 30_000 });
}

/** Clicks a mark, checks the dialog shows that topic, closes it with "Got it". */
async function expectHelp(page: Page, topic: string, title: string) {
  await page.getByTestId(`help-mark-${topic}`).click();
  const dialog = page.getByTestId(`help-dialog-${topic}`);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await expect(dialog.getByText('How to use it')).toBeVisible();
  await expect(dialog.locator('ol li').first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Got it' }).click();
  await expect(dialog).toBeHidden();
}

test('every topic is complete and never names a carrier', async ({ page }) => {
  await page.goto('/');
  const problems = await page.evaluate(async () => {
    const mod = await import('/src/app/lib/helpTopics.ts');
    const out: string[] = [];
    for (const [id, t] of Object.entries(mod.HELP_TOPICS) as [string, any][]) {
      if (!t.title || !t.summary || !Array.isArray(t.steps) || t.steps.length === 0) out.push(`${id}: incomplete`);
      if (/vobiz|plivo/i.test(JSON.stringify(t))) out.push(`${id}: names a carrier`);
    }
    for (const type of ['start', 'conversation', 'askQuestion', 'logicSplit', 'checkCalendar', 'function', 'transferCall', 'agentTransfer', 'whatsapp', 'extractVariable', 'ending', 'note', 'code']) {
      if (!(mod.flowNodeHelpTopic(type) in mod.HELP_TOPICS)) out.push(`no topic for step ${type}`);
    }
    return out;
  });
  expect(problems).toEqual([]);
});

test('prompt-based editor: every feature has a "?" that explains it', async ({ page }) => {
  await openEditor(page, PROMPT_AGENT);
  await expect(page.getByTestId('help-mark-prompt.overview')).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: '../docs/proof/help-marks/prompt-editor-marks-1440.png' });

  const marks: [string, string][] = [
    ['prompt.overview', 'How a prompt-based agent works'],
    ['prompt.voice', 'Voice'],
    ['prompt.language', 'Language'],
    ['prompt.direction', 'Call direction'],
    ['prompt.industry', 'Industry sector'],
    ['prompt.handbook', 'Agent Handbook'],
    ['prompt.coach', 'Prompt Coach'],
    ['prompt.systemPrompt', 'Writing the prompt'],
    ['prompt.welcome', 'Welcome message & who speaks first'],
    ['prompt.functions', 'Functions (actions during a call)'],
    ['prompt.knowledge', 'Knowledge Base'],
    ['prompt.scheduling', 'Scheduling & Calendar'],
    ['prompt.intelligence', 'Intelligence & Response Style'],
    ['prompt.speech', 'Speech Settings'],
    ['prompt.transcription', 'Realtime Transcription Settings'],
    ['prompt.callSettings', 'Call Settings'],
    ['prompt.postCall', 'Post-Call Data Extraction'],
    ['prompt.security', 'Security & Fallback Settings'],
    ['prompt.webhooks', 'Webhook Settings'],
    ['prompt.mcp', 'MCPs (connected tool servers)'],
    ['prompt.testAudio', 'Run Test (voice call in your browser)'],
  ];
  for (const [topic, title] of marks) await expectHelp(page, topic, title);

  // The section's own "?" does not open the section.
  await expect(page.getByRole('button', { name: 'Add Function' })).toBeHidden();

  // The test-panel mark follows the chosen tab.
  await page.getByRole('button', { name: 'Test LLM', exact: true }).click();
  await expectHelp(page, 'prompt.testLlm', 'Test LLM (text chat)');
  await page.getByRole('button', { name: 'Test Lab', exact: true }).click();
  await expectHelp(page, 'prompt.testLab', 'Test Lab (simulated callers)');

  // Escape closes a help dialog too.
  await page.getByTestId('help-mark-prompt.functions').click();
  await expect(page.getByTestId('help-dialog-prompt.functions')).toHaveCSS('opacity', '1');
  await page.screenshot({ path: '../docs/proof/help-marks/prompt-functions-help-1440.png' });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('help-dialog-prompt.functions')).toBeHidden();
});

test('conversational editor: global settings, steps and actions each have a "?"', async ({ page }) => {
  await openEditor(page, FLOW_AGENT);
  await expect(page.getByTestId('help-mark-flow.overview')).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: '../docs/proof/help-marks/flow-editor-marks-1440.png' });

  const marks: [string, string][] = [
    ['flow.overview', 'How a conversational (flow) agent works'],
    ['flow.direction', 'Call direction'],
    ['flow.test', 'Test the flow'],
    ['flow.save', 'Save and Publish'],
    ['flow.palette', 'Steps you can add'],
    ['flow.voiceLanguage', 'Language & voice'],
    ['flow.handbook', 'Agent Handbook'],
    ['flow.globalPrompt', 'Global prompt'],
    ['flow.flexibility', 'Transition flexibility'],
    ['flow.knowledge', 'Knowledge Base'],
    ['flow.speech', 'Speech Settings'],
    ['flow.transcription', 'Realtime Transcription Settings'],
  ];
  for (const [topic, title] of marks) await expectHelp(page, topic, title);

  // The Handbook "?" opens help, not the Handbook list.
  await expect(page.getByText('Agent Handbook Presets')).toBeHidden();

  // Step help follows the selected step.
  await page.getByText('Intent Split', { exact: true }).first().click();
  await expectHelp(page, 'flow.node.logicSplit', 'Logic Split step');
  await page.getByText('Goodbye', { exact: true }).first().click();
  await page.getByTestId('help-mark-flow.node.ending').click();
  await expect(page.getByTestId('help-dialog-flow.node.ending')).toHaveCSS('opacity', '1');
  await page.screenshot({ path: '../docs/proof/help-marks/flow-step-help-1440.png' });
  await page.getByRole('button', { name: 'Got it' }).click();
});

test('phone: the help dialog fits the screen', async ({ page }) => {
  await openEditor(page, PROMPT_AGENT, 390, 844);
  await page.getByTestId('help-mark-prompt.overview').click();
  const dialog = page.getByTestId('help-dialog-prompt.overview');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('opacity', '1');
  const box = await dialog.boundingBox();
  expect(box && box.width <= 390 && box.height <= 844).toBeTruthy();
  await expect(dialog.getByRole('button', { name: 'Got it' })).toBeInViewport();
  await page.screenshot({ path: '../docs/proof/help-marks/prompt-overview-help-390.png' });
});
