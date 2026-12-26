import { test, expect, type Page } from '@playwright/test';
import { loginAsTestUser, stubBackend, ok, json, type StubHandler } from './helpers/dashboard';

/**
 * Owner decision 2026-12-24: the separate Workflows page is gone. Inside the conversational flow
 * builder, "After the call" holds the agent's follow-ups (Growth plan and above, up to 5 agents
 * switched on), and the AI assistant (Enterprise) changes the call flow or the follow-ups from plain
 * words. Real page code; only the backend is replaced. The server checks plan, tenant and every step
 * again (server/scripts/test_workflows.js).
 */

const AGENT = {
  id: '22222222-3333-4444-8555-777777777777', name: 'Lotus Flow', description: null, agentType: 'conversational', type: 'conversational',
  status: 'active', version: 1, workspaceId: null, model: 'gemini-3.8-live', voiceName: 'Kore', systemVoice: 'Kore', temperature: 0.7,
  systemPrompt: 'You work for Lotus Dental Clinic.',
  flowGraph: {
    schemaVersion: 1,
    nodes: [
      { id: 'n1', type: 'conversation', position: { x: 300, y: 80 }, data: { label: 'Welcome', text: 'Namaste!' } },
      { id: 'n4', type: 'ending', position: { x: 300, y: 300 }, data: { label: 'Goodbye', text: 'Thank you!' } },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'n4' }],
  },
  agentConfig: JSON.stringify({ flexibilityMode: 'flex', handbookPresets: [] }),
  languageMode: 'en-IN', direction: 'inbound', industry: 'other', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};
const RULES = { timezone: 'Asia/Kolkata', callWindow: { start: '09:00', end: '21:00', days: [1, 2, 3, 4, 5, 6] }, messageWindow: { start: '08:00', end: '21:00' }, maxCallsPerPersonPerDay: 2, maxActionsPerPersonPerDay: 6, stopWords: ['stop'], instructions: [] };
const START = { id: 'start', type: 'start', label: 'After the call', config: { event: { enabled: false, goal: '' } }, position: { x: 0, y: 0 } };
const view = (over: Record<string, unknown> = {}) => ({
  id: null, agentId: AGENT.id, name: 'Follow-ups: Lotus Flow', description: '', status: 'draft', graph: { nodes: [START], edges: [] }, rules: RULES,
  version: 0, hookTokenLast4: null, activatedAt: null, updatedAt: null, counts: { active: 0, done: 0, stopped: 0, failed: 0 }, ...over,
});
const SAVED_GRAPH = {
  nodes: [START, { id: 'thanks', type: 'whatsapp', label: 'Thank you on WhatsApp', config: { templateName: 'visit_thanks', language: 'en', variables: ['{{name}}'] }, position: { x: 300, y: 0 } }],
  edges: [{ id: 'e_start_thanks_answered', from: 'start', to: 'thanks', branch: 'answered' }],
};

type Plan = { followUps: boolean; assistant: boolean };

async function openBuilder(page: Page, plan: Plan, extra: Record<string, StubHandler> = {}, opts: { activeElsewhere?: number; saved?: Record<string, unknown>; size?: { width: number; height: number }; access?: Record<string, unknown> } = {}) {
  await page.setViewportSize(opts.size || { width: 1440, height: 900 });
  await loginAsTestUser(page);
  const base = `/api/v2/workflows/agents/${AGENT.id}`;
  const seen = await stubBackend(page, {
    ...extra,
    '/api/v2/workflows/access': (route) => ok(route, { ...plan, maxActiveFollowUps: 5, ...(opts.access || {}) }),
    [`${base}/test`]: (route) => ok(route, { ok: true, runId: 'run1' }),
    [`${base}/status`]: (route, req) => ok(route, view({ ...(opts.saved || {}), id: 'wf1', version: 1, status: req.body?.status === 'active' ? 'active' : 'paused' })),
    [base]: (route, req) => (req.method === 'PUT'
      ? ok(route, view({ id: 'wf1', version: 1, graph: req.body?.graph, rules: req.body?.rules }))
      : plan.followUps
        ? ok(route, { allowed: true, activeElsewhere: opts.activeElsewhere ?? 0, maxActive: 5, followUps: view(opts.saved) })
        : json(route, 403, { success: false, error: { code: 'PLAN_REQUIRED', message: 'Follow-ups after the call need the Growth plan or above.' } })),
    '/api/v2/workflows/connections': (route) => ok(route, []),
    '/api/v2/workflows/runs': (route) => ok(route, []),
    '/api/v2/workflows/events': (route) => ok(route, []),
    '/api/v2/knowledge-base': (route) => ok(route, []),
    [`/api/v2/agents/${AGENT.id}`]: (route, req) => ok(route, req.method === 'PUT' ? { ...AGENT, ...(req.body || {}) } : AGENT),
    '/api/v2/agents': (route) => ok(route, [AGENT]),
  });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Edit Studio' }).click({ timeout: 30_000 });
  await expect(page.getByTestId('flow-view-during')).toBeVisible({ timeout: 30_000 });
  return seen;
}

test('the Workflows page is gone: no menu item, its address opens Agents, and Create agent offers two types', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsTestUser(page);
  await stubBackend(page, { '/api/v2/agents': (route) => ok(route, [AGENT]) });
  await page.goto('/dashboard/workflows');
  await expect(page.getByRole('button', { name: 'Edit Studio' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Workflows', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /Create an Agent/i }).first().click();
  await expect(page.getByText('Conversational flow', { exact: true })).toBeVisible();
  await expect(page.getByTestId('create-type-workflow')).toHaveCount(0);
});

test('below Growth: "After the call" explains the plan and the assistant explains Enterprise; nothing is sent', async ({ page }) => {
  const seen = await openBuilder(page, { followUps: false, assistant: false });
  await page.getByTestId('flow-view-after').click();
  await expect(page.getByTestId('followups-upsell')).toBeVisible();
  await expect(page.getByText('Growth plan and above')).toBeVisible();
  await page.getByTestId('flow-assistant-open').click();
  await expect(page.getByTestId('flow-assistant-upsell')).toBeVisible();
  await expect(page.getByTestId('flow-assistant-input')).toHaveCount(0);
  expect(seen.some((r) => r.url.includes(`/workflows/agents/${AGENT.id}`))).toBe(false);
  expect(seen.some((r) => r.url.includes('/workflows/assistant'))).toBe(false);
});

test('Growth: build follow-ups after the call, save them, run a test as "not answered", see only this agent\'s activity', async ({ page }) => {
  const seen = await openBuilder(page, { followUps: true, assistant: false });
  await page.getByTestId('flow-view-after').click();
  await expect(page.getByTestId('followups-panel')).toBeVisible();
  await expect(page.getByTestId('workflow-node-start')).toContainText('After the call');
  await expect(page.getByTestId('workflow-node-start')).toContainText('Answered');
  await expect(page.getByTestId('workflow-node-start')).toContainText('Not answered');

  await page.getByTestId('followups-add-whatsapp').click();
  await page.getByPlaceholder('payment_reminder').fill('visit_thanks');
  await expect(page.getByTestId('flow-view-after')).toContainText('•');
  await page.screenshot({ path: '../docs/proof/flow-followups-1440.png' });

  await page.getByTestId('followups-save').click();
  await expect.poll(() => seen.filter((r) => r.method === 'PUT' && r.url.includes(`/workflows/agents/${AGENT.id}`)).length).toBe(1);
  const put = seen.find((r) => r.method === 'PUT' && r.url.includes(`/workflows/agents/${AGENT.id}`))!.body;
  const wa = put.graph.nodes.find((n: any) => n.type === 'whatsapp');
  expect(wa.config.templateName).toBe('visit_thanks');
  expect(put.graph.edges).toEqual([expect.objectContaining({ from: 'start', to: wa.id, branch: 'answered' })]);
  await expect(page.getByTestId('followups-save')).toBeDisabled();

  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await page.getByPlaceholder('Phone', { exact: true }).fill('+919876543210');
  await page.getByTestId('followups-test-outcome').selectOption('not_answered');
  await page.getByTestId('followups-test-start').click();
  await expect.poll(() => seen.filter((r) => r.url.includes(`/workflows/agents/${AGENT.id}/test`)).length).toBe(1);
  expect(seen.find((r) => r.url.includes('/test'))!.body).toMatchObject({ phone: '+919876543210', outcome: 'not_answered' });
  expect(seen.filter((r) => r.url.includes('/api/v2/workflows/runs')).every((r) => r.url.includes(`agentId=${AGENT.id}`))).toBe(true);
  expect(seen.filter((r) => r.url.includes('/api/v2/workflows/events')).every((r) => r.url.includes(`agentId=${AGENT.id}`))).toBe(true);
});

test('Growth: with 5 agents already switched on, these follow-ups cannot be switched on and it says why', async ({ page }) => {
  await openBuilder(page, { followUps: true, assistant: false }, {}, { activeElsewhere: 5, saved: { id: 'wf1', version: 1, status: 'paused', graph: SAVED_GRAPH } });
  await page.getByTestId('flow-view-after').click();
  await expect(page.getByTestId('followups-limit')).toContainText('5 agents already have follow-ups switched on');
  await expect(page.getByTestId('followups-toggle')).toBeDisabled();
});

test('Enterprise: the assistant changes the call flow on the canvas (outlined), with the knowledge base and follow-ups sent; Undo and Save work', async ({ page }) => {
  const proposal = {
    reply: 'I added a step that asks for the budget before the goodbye.',
    changes: ['Added "Ask budget".', 'Added 1 link, removed 1 link.'],
    notes: [],
    callFlow: {
      schemaVersion: 1,
      nodes: [
        AGENT.flowGraph.nodes[0],
        { id: 'ai_budget', type: 'askQuestion', position: { x: 300, y: 190 }, data: { label: 'Ask budget', question: 'What budget do you have in mind?' } },
        AGENT.flowGraph.nodes[1],
      ],
      edges: [{ id: 'e_n1_ai', source: 'n1', target: 'ai_budget' }, { id: 'e_ai_n4', source: 'ai_budget', target: 'n4' }],
    },
    followUps: null,
  };
  const seen = await openBuilder(page, { followUps: true, assistant: true }, {
    '/api/v2/workflows/assistant': (route) => ok(route, proposal),
  }, { saved: { id: 'wf1', version: 1, status: 'active', graph: SAVED_GRAPH } });

  await page.getByTestId('flow-assistant-open').click();
  await page.getByTestId('flow-assistant-input').fill('Ask for the budget before saying goodbye');
  await page.getByTestId('flow-assistant-send').click();
  await expect(page.getByTestId('flow-assistant-reply')).toContainText('asks for the budget');
  await expect(page.getByTestId('flow-assistant-changes')).toContainText('Added "Ask budget".');

  const sent = seen.find((r) => r.url.includes('/workflows/assistant'))!.body;
  expect(sent.agentId).toBe(AGENT.id);
  expect(sent.message).toBe('Ask for the budget before saying goodbye');
  expect(sent.callFlow.nodes.map((n: any) => n.id)).toEqual(['n1', 'n4']);
  // The saved follow-ups go with the message, so the assistant never plans over an empty set.
  expect(sent.followUps.graph.nodes.map((n: any) => n.id)).toEqual(['start', 'thanks']);

  await expect(page.locator('.react-flow__node[data-id="ai_budget"]')).toHaveClass(/cv-ai-changed/);
  await expect(page.locator('.react-flow__node[data-id="n1"]')).not.toHaveClass(/cv-ai-changed/);
  await page.screenshot({ path: '../docs/proof/flow-assistant-1440.png' });
  expect(seen.filter((r) => r.method === 'PUT')).toHaveLength(0); // nothing saved by itself

  await page.getByTestId('flow-assistant-undo').click();
  await expect(page.locator('.react-flow__node[data-id="ai_budget"]')).toHaveCount(0);
  await expect(page.locator('.react-flow__node[data-id="n4"]')).toBeVisible();

  // Ask again and keep it: Save stores the new step in the agent's flow.
  await page.getByTestId('flow-assistant-input').fill('Ask for the budget before saying goodbye');
  await page.getByTestId('flow-assistant-send').click();
  await expect(page.locator('.react-flow__node[data-id="ai_budget"]')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => seen.filter((r) => r.method === 'PUT' && r.url.includes(`/api/v2/agents/${AGENT.id}`)).length).toBe(1);
  const saved = seen.find((r) => r.method === 'PUT' && r.url.includes(`/api/v2/agents/${AGENT.id}`))!.body;
  const graph = typeof saved.flowGraph === 'string' ? JSON.parse(saved.flowGraph) : saved.flowGraph;
  expect(graph.nodes.map((n: any) => n.id)).toEqual(['n1', 'ai_budget', 'n4']);
  expect(JSON.stringify(graph)).not.toContain('cv-ai-changed');
  await expect(page.locator('.react-flow__node[data-id="ai_budget"]')).not.toHaveClass(/cv-ai-changed/);
  // The follow-ups were not changed, so they are not saved again.
  expect(seen.filter((r) => r.method === 'PUT' && r.url.includes('/workflows/agents/'))).toHaveLength(0);
});

test('Enterprise: a follow-ups proposal opens "After the call" outlined; the header Save saves the agent and the follow-ups', async ({ page }) => {
  const proposal = {
    reply: 'After a missed call, a WhatsApp message now goes out.',
    changes: ['Follow-ups updated (3 steps, 1 new).'],
    notes: ['Get the WhatsApp template missed_call approved by Meta first.'],
    callFlow: null,
    followUps: {
      graph: {
        nodes: [...SAVED_GRAPH.nodes, { id: 'missed', type: 'whatsapp', label: 'Missed call message', config: { templateName: 'missed_call', language: 'en', variables: ['{{name}}'] }, position: { x: 300, y: 180 } }],
        edges: [...SAVED_GRAPH.edges, { id: 'e_start_missed_not_answered', from: 'start', to: 'missed', branch: 'not_answered' }],
      },
      rules: RULES, issues: [],
    },
  };
  const seen = await openBuilder(page, { followUps: true, assistant: true }, {
    '/api/v2/workflows/assistant': (route) => ok(route, proposal),
  }, { saved: { id: 'wf1', version: 1, status: 'active', graph: SAVED_GRAPH } });

  await page.getByTestId('flow-assistant-open').click();
  await page.getByTestId('flow-assistant-input').fill('If they do not answer, send a WhatsApp message');
  await page.getByTestId('flow-assistant-input').press('Enter');
  await expect(page.getByTestId('flow-assistant-reply')).toContainText('WhatsApp message now goes out');
  await expect(page.getByTestId('flow-assistant-reply')).toContainText('missed_call approved by Meta');
  await expect(page.getByTestId('followups-panel')).toBeVisible();
  await expect(page.locator('[data-testid="workflow-node-whatsapp"][data-changed="true"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="workflow-node-whatsapp"][data-changed="true"]')).toContainText('Missed call message');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => seen.filter((r) => r.method === 'PUT' && r.url.includes(`/workflows/agents/${AGENT.id}`)).length).toBe(1);
  expect(seen.filter((r) => r.method === 'PUT' && r.url.includes(`/api/v2/agents/${AGENT.id}`))).toHaveLength(1);
  const put = seen.find((r) => r.method === 'PUT' && r.url.includes(`/workflows/agents/${AGENT.id}`))!.body;
  expect(put.graph.nodes.map((n: any) => n.id)).toEqual(['start', 'thanks', 'missed']);
});

test('Enterprise: Undo of a call-flow change keeps follow-up edits made by hand afterwards, and they still save', async ({ page }) => {
  const proposal = {
    reply: 'Added the budget question.', changes: ['Added "Ask budget".'], notes: [], followUps: null,
    callFlow: {
      schemaVersion: 1,
      nodes: [AGENT.flowGraph.nodes[0], { id: 'ai_budget', type: 'askQuestion', position: { x: 300, y: 190 }, data: { label: 'Ask budget', question: 'What budget?' } }, AGENT.flowGraph.nodes[1]],
      edges: [{ id: 'e_n1_ai', source: 'n1', target: 'ai_budget' }, { id: 'e_ai_n4', source: 'ai_budget', target: 'n4' }],
    },
  };
  const seen = await openBuilder(page, { followUps: true, assistant: true }, {
    '/api/v2/workflows/assistant': (route) => ok(route, proposal),
  }, { saved: { id: 'wf1', version: 1, status: 'active', graph: SAVED_GRAPH } });

  await page.getByTestId('flow-assistant-open').click();
  await page.getByTestId('flow-assistant-input').fill('Ask for the budget');
  await page.getByTestId('flow-assistant-send').click();
  await expect(page.locator('.react-flow__node[data-id="ai_budget"]')).toBeVisible();
  await page.getByRole('button', { name: 'Close the assistant' }).click();

  // A follow-up step added by hand after the assistant's change.
  await page.getByTestId('flow-view-after').click();
  await page.getByTestId('followups-add-notify').click();
  await expect(page.getByTestId('workflow-node-notify')).toHaveCount(1);

  await page.getByTestId('flow-assistant-open').click();
  await page.getByTestId('flow-assistant-undo').click();
  // The call flow is back as it was; the hand-made follow-up step is still there.
  await expect(page.getByTestId('flow-view-during')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.react-flow__node[data-id="ai_budget"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close the assistant' }).click();
  await page.getByTestId('flow-view-after').click();
  await expect(page.getByTestId('workflow-node-notify')).toHaveCount(1);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => seen.filter((r) => r.method === 'PUT' && r.url.includes(`/workflows/agents/${AGENT.id}`)).length).toBe(1);
  const put = seen.find((r) => r.method === 'PUT' && r.url.includes(`/workflows/agents/${AGENT.id}`))!.body;
  expect(put.graph.nodes.map((n: any) => n.type)).toEqual(['start', 'whatsapp', 'notify']);
});

test('Enterprise: a step added by hand while the assistant is answering is kept; the late answer is not applied and it says so', async ({ page }) => {
  const proposal = {
    reply: 'Added the budget question.', changes: ['Added "Ask budget".'], notes: [], followUps: null,
    callFlow: {
      schemaVersion: 1,
      nodes: [AGENT.flowGraph.nodes[0], { id: 'ai_budget', type: 'askQuestion', position: { x: 300, y: 190 }, data: { label: 'Ask budget', question: 'What budget?' } }, AGENT.flowGraph.nodes[1]],
      edges: [{ id: 'e_n1_ai', source: 'n1', target: 'ai_budget' }, { id: 'e_ai_n4', source: 'ai_budget', target: 'n4' }],
    },
  };
  let answer: (() => void) | null = null;
  const asked = new Promise<void>((resolveAsked) => {
    void openBuilder(page, { followUps: true, assistant: true }, {
      '/api/v2/workflows/assistant': (route) => new Promise<void>((done) => {
        answer = () => { void ok(route, proposal).then(done); };
        resolveAsked();
      }),
    }).then(async () => {
      await page.getByTestId('flow-assistant-open').click();
      await page.getByTestId('flow-assistant-input').fill('Ask for the budget');
      await page.getByTestId('flow-assistant-send').click();
    });
  });
  await asked;
  // While the assistant is still working, the business adds a step by hand.
  await page.getByRole('button', { name: 'Close the assistant' }).click();
  await page.getByRole('button', { name: /^Ending/ }).first().click();
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  answer!();
  await page.getByTestId('flow-assistant-open').click();
  await expect(page.getByTestId('flow-assistant-reply')).toContainText('Added the budget question.');
  await expect(page.getByTestId('flow-assistant')).toContainText('did not apply my change');
  // The hand-made step is still there and the late answer did not land.
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  await expect(page.locator('.react-flow__node[data-id="ai_budget"]')).toHaveCount(0);
  await expect(page.getByTestId('flow-assistant-undo')).toBeDisabled();
});

const QUESTION = { reply: 'Which step do you mean, the welcome or the goodbye?', changes: [], notes: [], callFlow: null, followUps: null };
const delayed = (ms: number, body: Record<string, unknown>): StubHandler => (route) => new Promise<void>((done) => { setTimeout(() => { void ok(route, body).then(() => done()); }, ms); });

test('Enterprise: while the assistant works it shows moving dots, what it is doing and a moving bar, with no time shown; then the messages left', async ({ page }) => {
  const answer = { ...QUESTION, usage: { used: 4, limit: 25, tookMs: 2400 }, estimate: { baseMs: 4000, perStepMs: 500, measured: true } };
  await openBuilder(page, { followUps: true, assistant: true }, {
    '/api/v2/workflows/assistant': delayed(2500, answer),
  }, { access: { assistantUsage: { used: 3, limit: 25 }, assistantEstimate: { baseMs: 4000, perStepMs: 500, measured: true } } });
  await page.getByTestId('flow-assistant-open').click();
  await expect(page.getByTestId('flow-assistant-left')).toHaveText('22 of 25 messages left today · each message counts');
  await page.getByTestId('flow-assistant-input').fill('Change the greeting');
  await page.getByTestId('flow-assistant-send').click();
  const working = page.getByTestId('flow-assistant-thinking');
  await expect(working).toBeVisible();
  await expect(working.getByRole('status')).toContainText('Working on it');
  await expect(working.locator('.motion-safe\\:animate-bounce')).toHaveCount(3);
  await expect(page.getByTestId('flow-assistant-stage')).toContainText('…');
  // No time is shown (owner 2026-12-26): no seconds, no "usually about".
  await expect(working).not.toContainText(/\d+\s*s\b|usually|estimate/i);
  const widthOf = () => page.getByTestId('flow-assistant-progress').evaluate((el) => parseFloat((el as HTMLElement).style.width));
  const first = await widthOf();
  await page.waitForTimeout(900);
  expect(await widthOf()).toBeGreaterThan(first);
  expect(await widthOf()).toBeLessThan(85);
  await expect(page.getByTestId('flow-assistant-send')).toBeDisabled();
  await page.screenshot({ path: '../docs/proof/flow-assistant-working-1440.png' });
  await expect(page.getByTestId('flow-assistant-reply')).toContainText('Which step do you mean', { timeout: 10_000 });
  await expect(working).toHaveCount(0);
  await expect(page.getByTestId('flow-assistant-reply')).not.toContainText(/took \d+/i);
  await expect(page.getByTestId('flow-assistant-left')).toHaveText('21 of 25 messages left today · each message counts');
});

test('Enterprise: an answer taking much longer than usual keeps the plain animation, with no extra note, and the bar never reaches the end', async ({ page }) => {
  await openBuilder(page, { followUps: true, assistant: true }, {
    '/api/v2/workflows/assistant': delayed(2500, QUESTION),
  }, { access: { assistantUsage: { used: 0, limit: 25 }, assistantEstimate: { baseMs: 300, perStepMs: 0, measured: false } } });
  await page.getByTestId('flow-assistant-open').click();
  await page.getByTestId('flow-assistant-input').fill('Change the greeting');
  await page.getByTestId('flow-assistant-send').click();
  const working = page.getByTestId('flow-assistant-thinking');
  await expect(page.getByTestId('flow-assistant-stage')).toContainText('Checking the changes');
  await page.waitForTimeout(1200); // well past 1.5 times the 300 ms estimate
  await expect(working).toBeVisible();
  await expect(working).not.toContainText(/longer than usual|keep editing/i);
  const width = await page.getByTestId('flow-assistant-progress').evaluate((el) => parseFloat((el as HTMLElement).style.width));
  expect(width).toBeLessThan(95.1);
  await expect(page.getByTestId('flow-assistant-reply')).toContainText('Which step do you mean', { timeout: 10_000 });
});

test('Enterprise: closing and reopening the assistant while it works keeps the bar where it was, not back at the start', async ({ page }) => {
  await openBuilder(page, { followUps: true, assistant: true }, {
    '/api/v2/workflows/assistant': delayed(4000, QUESTION),
  }, { access: { assistantUsage: { used: 0, limit: 25 }, assistantEstimate: { baseMs: 4000, perStepMs: 500, measured: true } } });
  await page.getByTestId('flow-assistant-open').click();
  await page.getByTestId('flow-assistant-input').fill('Change the greeting');
  await page.getByTestId('flow-assistant-send').click();
  await expect(page.getByTestId('flow-assistant-thinking')).toBeVisible();
  await page.getByRole('button', { name: 'Close the assistant' }).click();
  await page.getByRole('button', { name: /^Ending/ }).first().click();
  await page.waitForTimeout(2200);
  await page.getByTestId('flow-assistant-open').click();
  // Paced over about 5.5 s (3 steps when sent): after 2.2 s or more it is well past a third, not back at 0.
  const width = await page.getByTestId('flow-assistant-progress').evaluate((el) => parseFloat((el as HTMLElement).style.width));
  expect(width).toBeGreaterThanOrEqual(30);
  await expect(page.getByTestId('flow-assistant-reply')).toContainText('Which step do you mean', { timeout: 10_000 });
});

test('Enterprise: the daily limit: the server\'s reason shows, sending stops; at 25 used the builder opens with sending blocked', async ({ page }) => {
  const reason = "You have used today's 25 assistant messages. They come back at midnight (India time). You can still change the flow by hand.";
  const seen = await openBuilder(page, { followUps: true, assistant: true }, {
    '/api/v2/workflows/assistant': (route) => json(route, 429, { success: false, error: { code: 'ASSISTANT_DAILY_LIMIT', message: reason } }),
  }, { access: { assistantUsage: { used: 24, limit: 25 }, assistantEstimate: { baseMs: 4000, perStepMs: 500, measured: false } } });
  await page.getByTestId('flow-assistant-open').click();
  await expect(page.getByTestId('flow-assistant-left')).toHaveText('1 of 25 messages left today · each message counts');
  await page.getByTestId('flow-assistant-input').fill('Change the greeting');
  await page.getByTestId('flow-assistant-send').click();
  await expect(page.getByTestId('flow-assistant-reply')).toHaveText(reason);
  await expect(page.getByTestId('flow-assistant-blocked')).toHaveText(reason);
  await expect(page.getByTestId('flow-assistant-left')).toHaveText('0 of 25 messages left today · each message counts');
  await page.getByTestId('flow-assistant-input').fill('Try again');
  await expect(page.getByTestId('flow-assistant-send')).toBeDisabled();
  await page.getByTestId('flow-assistant-input').press('Enter');
  expect(seen.filter((r) => r.url.includes('/workflows/assistant'))).toHaveLength(1);
});

test('Enterprise: opening the builder with all 25 used blocks sending and says when they come back', async ({ page }) => {
  await openBuilder(page, { followUps: true, assistant: true }, {}, { access: { assistantUsage: { used: 25, limit: 25 }, assistantEstimate: null } });
  await page.getByTestId('flow-assistant-open').click();
  await expect(page.getByTestId('flow-assistant-blocked')).toContainText('midnight (India time)');
  await page.getByTestId('flow-assistant-input').fill('Change the greeting');
  await expect(page.getByTestId('flow-assistant-send')).toBeDisabled();
});

test('Enterprise: an error from the assistant shows in the chat and changes nothing', async ({ page }) => {
  await openBuilder(page, { followUps: true, assistant: true }, {
    '/api/v2/workflows/assistant': (route) => json(route, 502, { success: false, error: { code: 'AI_BAD_OUTPUT', message: 'The assistant could not make that change. Try saying it another way, one change at a time.' } }),
  });
  await page.getByTestId('flow-assistant-open').click();
  await page.getByTestId('flow-assistant-input').fill('Do something');
  await page.getByTestId('flow-assistant-send').click();
  await expect(page.getByTestId('flow-assistant-reply')).toContainText('could not make that change');
  await expect(page.getByTestId('flow-assistant-undo')).toBeDisabled();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
});

test('390 px: the view switch, the assistant and the follow-ups fit the phone screen', async ({ page }) => {
  await openBuilder(page, { followUps: true, assistant: true }, {}, { size: { width: 390, height: 844 }, saved: { id: 'wf1', version: 1, status: 'active', graph: SAVED_GRAPH } });
  await page.getByTestId('flow-assistant-open').click();
  const box = await page.getByTestId('flow-assistant').boundingBox();
  expect(box && box.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: '../docs/proof/flow-assistant-390.png' });
  await page.getByRole('button', { name: 'Close the assistant' }).click();
  await page.getByTestId('flow-view-after').click();
  await expect(page.getByTestId('followups-panel')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: '../docs/proof/flow-followups-390.png' });
});

test('390 px: the working indicator fits the phone screen', async ({ page }) => {
  await openBuilder(page, { followUps: true, assistant: true }, {
    '/api/v2/workflows/assistant': delayed(3000, QUESTION),
  }, { size: { width: 390, height: 844 }, access: { assistantUsage: { used: 3, limit: 25 }, assistantEstimate: { baseMs: 4000, perStepMs: 500, measured: true } } });
  await page.getByTestId('flow-assistant-open').click();
  await page.getByTestId('flow-assistant-input').fill('Change the greeting');
  await page.getByTestId('flow-assistant-send').click();
  const box = await page.getByTestId('flow-assistant-thinking').boundingBox();
  expect(box && box.x + box.width).toBeLessThanOrEqual(390);
  await expect(page.getByTestId('flow-assistant-progress')).toBeVisible();
  await page.screenshot({ path: '../docs/proof/flow-assistant-working-390.png' });
  await expect(page.getByTestId('flow-assistant-reply')).toContainText('Which step do you mean', { timeout: 10_000 });
});
