import { test, expect, type Page } from '@playwright/test';
import { stubBackend, loginAsTestUser } from './helpers/dashboard';

/**
 * Launch gate (CLAUDE.md §8: "no console errors on any dashboard page"), added by the tester audit
 * of 2026-12-02: every public page and every dashboard section loads with no console error and no
 * uncaught script error. The backend is stubbed (empty lists), as in the other suites.
 */
const PUBLIC = [
  '/', '/guide', '/pricing', '/how-it-works', '/use-cases', '/solutions', '/voices', '/docs', '/blog',
  '/blog/how-to-reduce-cod-rto', '/privacy', '/terms', '/security', '/faq', '/contact', '/voice-ai-index',
  '/ai-voice-agent-software', '/use-cases/healthcare', '/hindi-ai-voice-agent', '/ai-receptionist', '/ai-telecaller',
  '/conversational-ivr', '/voice-ai-index/ai-voice-calling-agents', '/this-page-does-not-exist',
];
const SECTIONS = ['agents', 'calling', 'batch', 'calls', 'numbers', 'knowledge', 'voices', 'calendar', 'settings', 'billing',
  'contacts', 'analytics', 'live_monitoring', 'qa', 'alerting', 'integrations', 'reports'];

/** Collects console errors and uncaught exceptions (stubbed third-party noise excluded). */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // The stub answers third-party scripts with an empty body; a blocked analytics/font request is not ours.
    if (/googletagmanager|google-analytics|fonts\.g(oogle|static)apis|razorpay\.com\/v1\/checkout|ERR_BLOCKED_BY_CLIENT/i.test(text)) return;
    problems.push(`console: ${text.slice(0, 300)}`);
  });
  return problems;
}

test('public pages load without console errors', async ({ page }) => {
  test.setTimeout(240_000);
  await stubBackend(page);
  const problems = watch(page);
  const byPage: Record<string, string[]> = {};
  for (const path of PUBLIC) {
    const before = problems.length;
    await page.goto(path);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(600);
    if (problems.length > before) byPage[path] = problems.slice(before);
  }
  expect(byPage).toEqual({});
});

test('every dashboard section loads without console errors', async ({ page }) => {
  test.setTimeout(240_000);
  await loginAsTestUser(page);
  await stubBackend(page);
  const problems = watch(page);
  const byPage: Record<string, string[]> = {};
  for (const s of SECTIONS) {
    const before = problems.length;
    await page.goto(s === 'agents' ? '/dashboard' : `/dashboard/${s}`);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    await page.waitForTimeout(800);
    if (problems.length > before) byPage[s] = problems.slice(before);
  }
  expect(byPage).toEqual({});
});
