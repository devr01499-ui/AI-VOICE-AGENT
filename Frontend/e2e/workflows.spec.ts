import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, json, type StubHandler } from './helpers/dashboard';

/**
 * Workflows (owner request 2026-12-24, docs/WORKFLOWS_DESIGN.md): Enterprise accounts build one
 * workflow from a description (AI), a template or by hand, connect their apps, set rules and switch
 * it on. Real page code; only the backend is replaced. The server checks everything again.
 */

const AGENT = { id: '77777777-1111-4222-8333-555555555555', name: 'Sales Caller', status: 'active', agentType: 'prompt', type: 'prompt', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
const RULES = { timezone: 'Asia/Kolkata', callWindow: { start: '09:00', end: '21:00', days: [1, 2, 3, 4, 5, 6] }, messageWindow: { start: '08:00', end: '21:00' }, maxCallsPerPersonPerDay: 2, maxActionsPerPersonPerDay: 6, stopWords: ['stop'], instructions: [] };
const EMPTY = { id: null, name: 'My workflow', description: '', status: 'draft', graph: { nodes: [{ id: 'start', type: 'start', label: 'Start', config: { list: { enabled: true } } }], edges: [] }, rules: RULES, version: 0, hookTokenLast4: null, activatedAt: null, updatedAt: null, counts: { active: 0, done: 0, stopped: 0, failed: 0 } };

const DRAFT = {
  name: 'Real estate: enquiry to site visit',
  description: 'Call every new enquiry.',
  graph: {
    nodes: [
      { id: 'start', type: 'start', label: 'New enquiry', config: { list: { enabled: true } }, position: { x: 0, y: 0 } },
      { id: 'qualify', type: 'call', label: 'Call the enquiry', config: { agentId: AGENT.id, goal: 'Ask about budget', maxDurationSec: 600 }, position: { x: 300, y: 0 } },
      { id: 'details', type: 'whatsapp', label: 'Send property details', config: { templateName: 'property_details', language: 'en', variables: ['{{name}}'] }, position: { x: 600, y: 0 } },
      { id: 'missed', type: 'notify', label: 'Tell the sales team', config: { message: 'Missed {{name}}' }, position: { x: 600, y: 160 } },
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'qualify', branch: 'next' },
      { id: 'e2', from: 'qualify', to: 'details', branch: 'answered' },
      { id: 'e3', from: 'qualify', to: 'missed', branch: 'not_answered' },
    ],
  },
  rules: RULES, issues: [], notes: ['Get the WhatsApp template property_details approved by Meta first.'],
};

async function openWorkflows(page: Page, allowed: boolean, extra: Record<string, StubHandler> = {}, size = { width: 1440, height: 900 }) {
  await page.setViewportSize(size);
  await loginAsTestUser(page);
  const seen = await stubBackend(page, {
    ...extra,
    '/api/v2/workflows/connections': (route) => ok(route, []),
    '/api/v2/workflows/runs': (route) => ok(route, []),
    '/api/v2/workflows/events': (route) => ok(route, []),
    '/api/v2/workflows': (route, req) => (req.method === 'GET'
      ? ok(route, { allowed, workflow: EMPTY })
      : ok(route, { ...EMPTY, id: 'wf1', version: 1, name: req.body?.name, description: req.body?.description, graph: req.body?.graph, rules: req.body?.rules })),
    '/api/v2/agents': (route) => ok(route, [AGENT]),
  });
  await page.goto('/dashboard/workflows');
  return seen;
}

test('not on Enterprise: Workflows is in the menu and explains the plan, with no builder', async ({ page }) => {
  await openWorkflows(page, false);
  await expect(page.getByTestId('workflow-upsell')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Enterprise plan').first()).toBeVisible();
  await expect(page.getByTestId('workflow-canvas')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Workflows' }).first()).toBeVisible();
});

test('Enterprise: a template becomes a draft on the canvas; Save sends it; switching on asks the server', async ({ page }) => {
  const seen = await openWorkflows(page, true, {
    '/api/v2/workflows/templates/real_estate': (route) => ok(route, DRAFT),
    '/api/v2/workflows/status': (route) => ok(route, { ...EMPTY, id: 'wf1', name: DRAFT.name, graph: DRAFT.graph, status: 'active', version: 2 }),
  });
  await expect(page.getByTestId('workflows-page')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('workflow-template-real_estate').click();
  await expect(page.getByTestId('workflow-draft-notes')).toContainText('property_details');
  await expect(page.getByTestId('workflow-node-call')).toBeVisible();
  await expect(page.getByTestId('workflow-node-whatsapp')).toBeVisible();
  await expect(page.getByTestId('workflow-canvas').getByText('Answered').first()).toBeVisible();
  await page.screenshot({ path: '../docs/proof/workflows-builder-1440.png' });

  await page.getByTestId('workflow-save').click();
  await expect.poll(() => seen.filter((r) => r.method === 'PUT' && r.url.endsWith('/api/v2/workflows')).length).toBe(1);
  const put = seen.find((r) => r.method === 'PUT' && r.url.endsWith('/api/v2/workflows'))!;
  expect(put.body.graph.nodes.map((n: any) => n.id)).toEqual(['start', 'qualify', 'details', 'missed']);
  expect(put.body.graph.edges.find((e: any) => e.from === 'qualify' && e.to === 'missed').branch).toBe('not_answered');
  expect(put.body.rules.callWindow.start).toBe('09:00');

  await page.getByTestId('workflow-toggle').click();
  await expect.poll(() => seen.some((r) => r.method === 'POST' && r.url.endsWith('/api/v2/workflows/status') && r.body?.status === 'active')).toBe(true);
  await expect(page.getByTestId('workflow-status')).toHaveText('On');
});

test('AI builder: the description goes to the server and the draft is drawn; a refusal is explained', async ({ page }) => {
  let calls = 0;
  const seen = await openWorkflows(page, true, {
    '/api/v2/workflows/generate': (route) => {
      calls++;
      return calls === 1 ? ok(route, DRAFT) : json(route, 503, { success: false, error: { code: 'AI_UNAVAILABLE', message: 'The AI builder is busy or unavailable right now. Please try again in a minute.' } });
    },
  });
  await expect(page.getByTestId('workflows-page')).toBeVisible({ timeout: 30_000 });
  const text = 'When a new lead comes in, call them. If they answer, send the brochure on WhatsApp. If not, tell my team.';
  await page.getByTestId('workflow-description').fill(text);
  await page.getByTestId('workflow-generate').click();
  await expect(page.getByTestId('workflow-node-notify')).toBeVisible();
  const gen = seen.find((r) => r.url.endsWith('/api/v2/workflows/generate'))!;
  expect(gen.body).toEqual({ description: text });

  await page.getByRole('button', { name: /Describe your process/ }).click();
  await page.getByTestId('workflow-generate').click();
  await page.getByRole('button', { name: 'Replace' }).click();
  await expect(page.getByText('The AI builder is busy or unavailable right now').first()).toBeVisible();
  await expect(page.getByTestId('workflow-node-notify')).toBeVisible();
});

test('by hand: a step added after the selected one is linked to it, edited, and missing settings are listed', async ({ page }) => {
  await openWorkflows(page, true);
  await expect(page.getByTestId('workflows-page')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('workflow-node-start').click();
  await page.getByTestId('workflow-add-call').click();
  await expect(page.getByTestId('workflow-node-call')).toBeVisible();
  await expect(page.getByTestId('workflow-step-editor')).toContainText('Agent that calls');
  await expect(page.getByTestId('workflow-issues')).toContainText('choose the agent that calls');
  await page.getByTestId('workflow-step-editor').locator('select').first().selectOption(AGENT.id);
  await expect(page.getByTestId('workflow-issues')).toHaveCount(0);
  await expect(page.getByTestId('workflow-node-call')).toContainText('Sales Caller');
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
});

test('every saved link is drawn: a plain link from a call step shows as "Otherwise"; renamed AI answers drop their old links', async ({ page }) => {
  const draft = {
    ...DRAFT,
    graph: {
      nodes: [
        DRAFT.graph.nodes[0], DRAFT.graph.nodes[1],
        { id: 'pick', type: 'decide', label: 'Interested?', config: { mode: 'ai', question: 'Interested?', options: ['hot', 'cold'] }, position: { x: 600, y: 0 } },
        DRAFT.graph.nodes[3],
      ],
      edges: [
        { id: 'e1', from: 'start', to: 'qualify', branch: 'next' },
        { id: 'e2', from: 'qualify', to: 'pick', branch: 'next' },
        { id: 'e3', from: 'pick', to: 'missed', branch: 'hot' },
      ],
    },
  };
  await openWorkflows(page, true, { '/api/v2/workflows/templates/hr': (route) => ok(route, draft) });
  await expect(page.getByTestId('workflows-page')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('workflow-template-hr').click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await expect(page.getByTestId('workflow-node-call')).toContainText('Otherwise');
  await page.getByTestId('workflow-node-decide').click();
  await page.getByTestId('workflow-step-editor').getByPlaceholder('interested, not_interested, call_later').fill('warm, cold');
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
});

test('Create agent offers Workflow next to single prompt and conversational flow', async ({ page }) => {
  await openWorkflows(page, true);
  await page.goto('/dashboard');
  await page.getByRole('button', { name: /Create an Agent/ }).click({ timeout: 30_000 });
  await page.getByTestId('create-type-workflow').click();
  await expect(page.getByTestId('workflows-page')).toBeVisible({ timeout: 30_000 });
});

test('phone (390): the page fits the screen and the builder is usable', async ({ page }) => {
  await openWorkflows(page, true, { '/api/v2/workflows/templates/collections': (route) => ok(route, DRAFT) }, { width: 390, height: 844 });
  await expect(page.getByTestId('workflows-page')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('workflow-template-collections').click();
  await expect(page.getByTestId('workflow-node-call')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: '../docs/proof/workflows-builder-390.png', fullPage: false });
});
