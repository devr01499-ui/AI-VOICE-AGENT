/**
 * Words for the desktop test call (Run Test) when the server refuses or ends it. The server decides
 * (SandboxStreamHandler); these only explain its answer. Shared by the prompt studio and the flow
 * canvas so both say the same thing.
 */
export const SANDBOX_NO_PLAN_TEXT = 'Run Test needs an active plan or calling minutes. Choose a plan, or add your own Gemini API key in Settings, then try again.';
export const SANDBOX_SESSION_EXPIRED_TEXT = 'Your session has expired. Please sign in again.';
export const SANDBOX_OUT_OF_MINUTES_TEXT = "You're out of calling minutes. Add minutes or your own Gemini API key in Settings.";
/** Free plan: the 30 free test minutes (desktop tests and test calls share them) are used. */
export const FREE_TEST_USED_TEXT = 'Your 30 free test minutes are used up. Buy a plan to keep testing and calling.';
export const ONE_FREE_TEST_TEXT = 'A free test is already running for this account. End it first, then start a new one.';

/** Close codes the server uses (SandboxStreamHandler). */
const CLOSE_NO_PLAN = 4403;
const CLOSE_FREE_TEST_USED = 4402;
const CLOSE_ONE_FREE_TEST = 4409;
const CLOSE_POLICY = 1008;

/** Turns the test-call server's refusal or failure into words a customer can act on. */
export function sandboxErrorText(raw: string): string {
  if (raw === 'INSUFFICIENT_FUNDS_OR_MISSING_KEY' || raw === 'INSUFFICIENT_BALANCE') return SANDBOX_OUT_OF_MINUTES_TEXT;
  if (/^Subscription required/i.test(raw)) return SANDBOX_NO_PLAN_TEXT;
  if (/free test minutes are used up/i.test(raw)) return FREE_TEST_USED_TEXT;
  if (/Invalid or expired authentication token|Missing token/i.test(raw)) return SANDBOX_SESSION_EXPIRED_TEXT;
  return raw;
}

/** A refusal that arrives only as the close code still explains itself; null for ordinary closes. */
export function sandboxCloseText(code: number | undefined): string | null {
  if (code === CLOSE_NO_PLAN) return SANDBOX_NO_PLAN_TEXT;
  if (code === CLOSE_FREE_TEST_USED) return FREE_TEST_USED_TEXT;
  if (code === CLOSE_ONE_FREE_TEST) return ONE_FREE_TEST_TEXT;
  if (code === CLOSE_POLICY) return SANDBOX_SESSION_EXPIRED_TEXT;
  return null;
}

/** "12 of 30 free test minutes left" for the free plan (whole minutes, rounded down). */
export function freeTestLeftText(freeTest: { totalSeconds: number; secondsLeft: number }): string {
  const left = Math.max(0, Math.floor(freeTest.secondsLeft / 60));
  const total = Math.round(freeTest.totalSeconds / 60);
  return `${left} of ${total} free test minutes left`;
}
