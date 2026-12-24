/**
 * One way to tell a customer that something went wrong, was refused, or needs their decision.
 *
 *  - showDialog()       a modal with a title, a plain-language message and the next step as buttons
 *  - confirmDialog()    replaces window.confirm(): resolves true / false
 *  - notify()           a short non-blocking notice (successes, small warnings)
 *  - showErrorDialog()  turns any thrown error (API refusal, lost connection, ...) into the right
 *                       dialog, with a button that takes the customer where the problem is solved
 *
 * Plain module state + a subscribe function, so code outside React (api.ts) can raise a dialog too.
 * <SystemDialogHost/> (components/common) renders it; it is mounted once in main.tsx.
 */

export type DialogTone = 'error' | 'warning' | 'info' | 'success' | 'danger' | 'help';

/** "How to use this" content for a help dialog (lib/helpTopics + components/common/HelpMark). */
export interface HelpGuide {
  steps?: string[];
  tips?: string[];
  /** Shown as-is in a small box, e.g. a sample prompt or a sample value. */
  example?: string;
}

/** Where a dialog button takes the customer. */
export type Destination =
  | { section: DashboardSection; settingsTab?: 'workspace' | 'kyc' | 'api' | 'team' }
  | { page: 'login' | 'signup' | 'pricing' | 'contact' | 'home' }
  | { href: string; newTab?: boolean }
  | { reload: true };

/** Dashboard sections a dialog may open (a subset of App's DashSection). */
export type DashboardSection =
  | 'agents' | 'calling' | 'batch' | 'calls' | 'numbers' | 'knowledge' | 'settings' | 'billing'
  | 'contacts' | 'analytics' | 'live_monitoring' | 'reports' | 'integrations' | 'calendar' | 'workflows';

export interface DialogAction {
  label: string;
  /** Returned by showDialog() when this button is chosen. */
  value?: string;
  kind?: 'primary' | 'secondary' | 'danger';
  go?: Destination;
}

export interface DialogRequest {
  tone: DialogTone;
  title: string;
  message: string;
  /** Small print under the message, e.g. what the customer can do or who to contact. */
  hint?: string;
  /** Support reference (the server's request id), shown so support can find the exact request. */
  reference?: string;
  actions?: DialogAction[];
  /** Step-by-step help, shown under the message (help dialogs). */
  guide?: HelpGuide;
  /** Same key while open = shown once (a burst of failing requests gives one dialog). */
  dedupeKey?: string;
  testId?: string;
}

export interface OpenDialog extends DialogRequest {
  id: number;
  actions: DialogAction[];
  resolve: (value: string | null) => void;
}

export interface Toast {
  id: number;
  tone: Exclude<DialogTone, 'danger' | 'help'>;
  message: string;
}

interface State { dialogs: OpenDialog[]; toasts: Toast[] }

let state: State = { dialogs: [], toasts: [] };
const listeners = new Set<() => void>();
let nextId = 1;

function emit(next: State) {
  state = next;
  listeners.forEach((l) => l());
}
export function subscribeSystemDialogs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function getSystemDialogState(): State {
  return state;
}

/** Opens a dialog; resolves with the chosen action's value (or label), or null when dismissed. */
export function showDialog(req: DialogRequest): Promise<string | null> {
  if (req.dedupeKey) {
    const open = state.dialogs.find((d) => d.dedupeKey === req.dedupeKey);
    if (open) return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const actions = req.actions && req.actions.length > 0 ? req.actions : [{ label: 'OK', value: 'ok', kind: 'primary' as const }];
    emit({ ...state, dialogs: [...state.dialogs, { ...req, actions, id: nextId++, resolve }] });
  });
}

/** Closes a dialog (host only): navigates first when the button has a destination. */
export function closeDialog(id: number, action: DialogAction | null) {
  const dialog = state.dialogs.find((d) => d.id === id);
  if (!dialog) return;
  emit({ ...state, dialogs: state.dialogs.filter((d) => d.id !== id) });
  if (action?.go) goTo(action.go);
  dialog.resolve(action ? action.value ?? action.label : null);
}

/** window.confirm() replacement. `danger` styles the confirm button red (deletes, cancels). */
export async function confirmDialog(opts: {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  hint?: string;
}): Promise<boolean> {
  const chosen = await showDialog({
    tone: opts.danger ? 'danger' : 'info',
    title: opts.title,
    message: opts.message,
    hint: opts.hint,
    testId: 'confirm-dialog',
    actions: [
      { label: opts.cancelLabel || 'Cancel', value: 'cancel', kind: 'secondary' },
      { label: opts.confirmLabel || 'Continue', value: 'confirm', kind: opts.danger ? 'danger' : 'primary' },
    ],
  });
  return chosen === 'confirm';
}

/** A short notice in the corner that goes away by itself (4.5 s; errors 7 s). */
export function notify(message: string, tone: Toast['tone'] = 'success') {
  const id = nextId++;
  emit({ ...state, toasts: [...state.toasts.slice(-3), { id, tone, message }] });
  window.setTimeout(() => dismissToast(id), tone === 'error' ? 7000 : 4500);
}
export function dismissToast(id: number) {
  if (!state.toasts.some((t) => t.id === id)) return;
  emit({ ...state, toasts: state.toasts.filter((t) => t.id !== id) });
}

// ── Navigation used by dialog buttons ───────────────────────────────────────────────────────────

const PAGE_PATHS: Record<'login' | 'signup' | 'pricing' | 'contact' | 'home', string> = {
  login: '/login', signup: '/signup', pricing: '/pricing', contact: '/contact', home: '/',
};

/** Takes the customer to the place a dialog points at. Inside the dashboard no reload happens. */
export function goTo(dest: Destination) {
  if ('reload' in dest) { window.location.reload(); return; }
  if ('href' in dest) {
    if (dest.newTab) window.open(dest.href, '_blank', 'noopener');
    else window.location.assign(dest.href);
    return;
  }
  if ('page' in dest) { window.location.assign(PAGE_PATHS[dest.page]); return; }
  const inDashboard = window.location.pathname.startsWith('/dashboard');
  if (!inDashboard) {
    const path = dest.settingsTab === 'kyc' ? '/dashboard/compliance' : dest.section === 'agents' ? '/dashboard' : `/dashboard/${dest.section}`;
    window.location.assign(dest.settingsTab && dest.settingsTab !== 'kyc' ? `${path}?tab=${dest.settingsTab}` : path);
    return;
  }
  if (dest.settingsTab) {
    try { localStorage.setItem('open_settings_tab', dest.settingsTab); } catch { /* private mode */ }
    // Settings may already be open on another tab: it listens for this and switches.
    window.dispatchEvent(new CustomEvent('open_settings_tab', { detail: dest.settingsTab }));
  }
  window.dispatchEvent(new CustomEvent('navigate_section', { detail: dest.section }));
}

// ── Errors → dialogs ────────────────────────────────────────────────────────────────────────────

/** What api.ts attaches to the errors it throws. */
export interface ApiErrorLike {
  message?: string;
  /** Readable sentence sent with a bare code (api.ts). */
  detail?: string;
  code?: string;
  status?: number;
  requestId?: string;
}

export interface ErrorView {
  /** Account-level refusals show a dialog automatically, wherever the request came from. */
  category: 'session' | 'account' | 'plan' | 'minutes' | 'kyc' | 'numbers' | 'limit' | 'rate' | 'network' | 'maintenance' | 'permission' | 'not_found' | 'conflict' | 'validation' | 'unknown';
  title: string;
  message: string;
  hint?: string;
  actions: DialogAction[];
  tone: DialogTone;
}

const SUPPORT_EMAIL = 'support@claritiy.com';
const contactSupport: DialogAction = { label: 'Contact support', kind: 'secondary', go: { href: `mailto:${SUPPORT_EMAIL}` } };
const close: DialogAction = { label: 'Close', value: 'close', kind: 'secondary' };

/** Server codes, grouped by what the customer has to do. Kept in step with the server (see FIX_LOG). */
const CODE_GROUPS: Record<Exclude<ErrorView['category'], 'unknown'>, RegExp> = {
  session: /^(UNAUTHORIZED_ACCESS|SESSION_REVOKED|SUPPORT_SESSION_ENDED|EMAIL_NOT_VERIFIED)$/,
  account: /^(ACCOUNT_SUSPENDED|WORKSPACE_SUSPENDED|ACCOUNT_RESTRICTED)$/,
  plan: /^(PAID_PLAN_REQUIRED|ACTIVE_PLAN_REQUIRED|PLAN_OR_KEY_REQUIRED|FREE_TEST_MINUTES_USED)$/,
  minutes: /^(INSUFFICIENT_CALLING_MINUTES)$/,
  kyc: /^(BUSINESS_VERIFICATION_REQUIRED|KYC_REQUIRED)$/,
  // Numbers come from the customer's own carrier account (managed purchase/KYC switched off).
  numbers: /^(MANAGED_NUMBERS_OFF|NOT_CONNECTED|CONNECTION_NOT_ACTIVE)$/,
  limit: /^(AGENT_QUOTA_EXCEEDED|ABOVE_PLAN_LIMIT|NUMBER_SLOT_TAKEN)$/,
  rate: /^(RATE_LIMITED|KB_RATE_LIMITED|AI_RATE_LIMITED|AUTH_RATE_LIMIT_EXCEEDED|SIGNUP_RATE_LIMIT_EXCEEDED|RACE_CONDITION_THROTTLED)$/,
  network: /^(NETWORK_UNAVAILABLE)$/,
  maintenance: /^(AUTH_TEMPORARILY_UNAVAILABLE|BUSINESS_CARRIER_PAUSED|KB_UPLOAD_BUSY|KB_SEARCH_UNAVAILABLE|KB_SEARCH_TIMEOUT|SIGNUPS_PAUSED|UNAVAILABLE|BAD_RESPONSE)$/,
  permission: /^(SUPPORT_VIEW_BLOCKED|FORBIDDEN)$/,
  not_found: /^(NOT_FOUND)$/,
  conflict: /^(PAYMENT_ALREADY_REDEEMED|ALREADY_IN_TEAM|HAS_OWN_WORKSPACE|DUPLICATE_ACCOUNT|DUPLICATE_CONTACT_NUMBER|DUPLICATE_EMAIL)$/,
  validation: /^(VALIDATION_ERROR|KB_FILE_TOO_LARGE|PAYLOAD_TOO_LARGE|INVALID_JSON|INVALID_CONTACT_NUMBER|EMAIL_DOMAIN_NO_MAIL|DISPOSABLE_EMAIL_PROHIBITED)$/,
};

/** True for text a customer can read (a sentence), false for codes, stack traces, URLs or JSON. */
export function isReadableMessage(msg: string | undefined | null): msg is string {
  if (!msg) return false;
  const m = msg.trim();
  if (m.length < 8 || m.length > 400) return false;
  if (/^[A-Z0-9_]+$/.test(m)) return false; // a bare code
  if (/https?:\/\/|\bat \S+\.(js|ts):\d+|prisma|ECONN|ETIMEDOUT|ENOTFOUND|stack|undefined|null\b|\[object |SyntaxError|TypeError|ReferenceError|Unexpected token|<html|<!doctype|\{\s*"/i.test(m)) return false;
  return /[a-z]/.test(m) && /\s/.test(m);
}

function categoryOf(err: ApiErrorLike): ErrorView['category'] {
  const code = String(err.code || '').toUpperCase();
  const msgCode = String(err.message || '').trim().toUpperCase();
  for (const [category, re] of Object.entries(CODE_GROUPS) as [ErrorView['category'], RegExp][]) {
    if ((code && re.test(code)) || re.test(msgCode)) return category;
  }
  const status = err.status;
  if (status === 401) return 'session';
  if (status === 402) return 'plan';
  if (status === 429) return 'rate';
  if (status === 503 || status === 502 || status === 504) return 'maintenance';
  if (status === 403) return 'permission';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 400 || status === 413 || status === 422) return 'validation';
  // Text-only refusals from older routes.
  const text = String(err.message || '');
  if (/subscription required|paid plan|active plan|upgrade your plan/i.test(text)) return 'plan';
  if (/insufficient (minutes|balance|credits)|out of minutes|no minutes left/i.test(text)) return 'minutes';
  if (/\bkyc\b|identity verification|verify your identity/i.test(text)) return 'kyc';
  return 'unknown';
}

/** Turns any error into a customer-facing title, message and next step. */
export function describeError(raw: unknown, context?: string): ErrorView {
  const err: ApiErrorLike = raw && typeof raw === 'object' ? (raw as ApiErrorLike) : { message: String(raw ?? '') };
  const category = categoryOf(err);
  const serverText = isReadableMessage(err.detail) ? err.detail!.trim() : isReadableMessage(err.message) ? err.message!.trim() : '';
  switch (category) {
    case 'session':
      if (String(err.code || err.message) === 'EMAIL_NOT_VERIFIED') {
        return { category, tone: 'warning', title: 'Please confirm your email', message: serverText || 'Open the link we emailed you to confirm your address, then sign in again.', actions: [{ label: 'Sign in', kind: 'primary', go: { page: 'login' } }] };
      }
      return { category, tone: 'warning', title: 'Your session has ended', message: (String(err.code) === 'SESSION_REVOKED' && serverText) || 'For your security you were signed out. Please sign in again to continue.', actions: [{ label: 'Sign in', kind: 'primary', go: { page: 'login' } }] };
    case 'account':
      if (String(err.code || err.message) === 'ACCOUNT_RESTRICTED') {
        return { category, tone: 'warning', title: 'Calling is paused on this account', message: serverText || 'Outgoing calls are paused on this account. Please contact support to restore them.', actions: [close, { ...contactSupport, kind: 'primary' }] };
      }
      return { category, tone: 'error', title: 'Your account is on hold', message: serverText || 'Access to this account has been paused. Please contact support so we can help you.', hint: `Write to ${SUPPORT_EMAIL} from your account email.`, actions: [close, { ...contactSupport, kind: 'primary' }] };
    case 'plan':
      return { category, tone: 'warning', title: 'A paid plan is needed', message: serverText || 'This needs an active paid plan. It starts working as soon as you choose a plan.', actions: [close, { label: 'See plans', kind: 'primary', go: { section: 'billing' } }] };
    case 'minutes':
      return { category, tone: 'warning', title: 'You are out of calling minutes', message: serverText || 'There are no calling minutes left on this account. Add minutes or upgrade your plan to continue.', actions: [close, { label: 'Add minutes', kind: 'primary', go: { section: 'billing' } }] };
    case 'kyc':
      return { category, tone: 'warning', title: 'Identity verification needed', message: serverText || 'Indian telecom rules require a verified identity (KYC) before phone numbers and calls can be used.', actions: [close, { label: 'Complete KYC', kind: 'primary', go: { section: 'settings', settingsTab: 'kyc' } }] };
    case 'numbers':
      return { category, tone: 'info', title: 'Connect your phone number', message: serverText || 'Phone numbers now come from your own carrier account. Connect it on the Phone Numbers page.', actions: [close, { label: 'Open Phone Numbers', kind: 'primary', go: { section: 'numbers' } }] };
    case 'limit':
      return { category, tone: 'warning', title: 'Plan limit reached', message: serverText || 'You have reached the limit of your current plan. Upgrade to add more.', actions: [close, { label: 'Upgrade plan', kind: 'primary', go: { section: 'billing' } }] };
    case 'rate':
      return { category, tone: 'warning', title: 'Too many requests', message: 'You are going a little fast. Please wait a few seconds and try again.', actions: [{ label: 'OK', kind: 'primary', value: 'ok' }] };
    case 'network':
      return { category, tone: 'error', title: 'Connection problem', message: 'We could not reach Claritiy. Please check your internet connection and try again.', actions: [close, { label: 'Reload page', kind: 'primary', go: { reload: true } }] };
    case 'maintenance':
      return { category, tone: 'warning', title: 'Service briefly unavailable', message: serverText || 'This part of Claritiy is briefly unavailable. Please try again in a minute.', actions: [close, { label: 'Reload page', kind: 'primary', go: { reload: true } }] };
    case 'permission':
      return { category, tone: 'warning', title: 'Not allowed', message: serverText || 'Your role in this workspace does not allow this action. Ask the workspace owner for access.', actions: [{ label: 'OK', kind: 'primary', value: 'ok' }] };
    case 'not_found':
      return { category, tone: 'info', title: 'Not found', message: serverText || 'This item no longer exists. It may have been deleted. Refresh the page to see the latest list.', actions: [close, { label: 'Reload page', kind: 'primary', go: { reload: true } }] };
    case 'conflict':
      return { category, tone: 'warning', title: 'Already in use', message: serverText || 'This conflicts with something that already exists. Please check and try again.', actions: [{ label: 'OK', kind: 'primary', value: 'ok' }] };
    case 'validation':
      return { category, tone: 'warning', title: 'Please check the details', message: serverText || 'Some of the details are not valid. Please check them and try again.', actions: [{ label: 'OK', kind: 'primary', value: 'ok' }] };
    default:
      return { category, tone: 'error', title: 'Something went wrong', message: serverText || `We could not ${context || 'finish this'}. Please try again. If it keeps happening, contact support.`, actions: [close, { ...contactSupport }] };
  }
}

/** Shows the right dialog for any error. `context` is what failed, as a verb phrase ("save the agent"). */
export function showErrorDialog(err: unknown, context?: string): Promise<string | null> {
  const view = describeError(err, context);
  const e = (err && typeof err === 'object' ? err : {}) as ApiErrorLike;
  return showDialog({
    tone: view.tone,
    title: view.title,
    message: view.message,
    hint: view.hint,
    reference: e.requestId,
    actions: view.actions,
    dedupeKey: `${view.category}:${view.message}`,
    testId: `error-dialog-${view.category}`,
  });
}

/** One-line text for inline error areas (forms), so inline and dialog texts never disagree. */
export function errorText(err: unknown, context?: string): string {
  return describeError(err, context).message;
}

/** Refusals that stop the customer until they act somewhere else (buy a plan, add minutes, KYC, support). */
const BLOCKING: ReadonlySet<ErrorView['category']> = new Set(['plan', 'minutes', 'kyc', 'numbers', 'limit', 'account']);

/**
 * Called by api.ts for every refused change (POST/PUT/PATCH/DELETE): a blocking refusal opens its
 * dialog with the button that leads to the fix, whatever the screen does with the error. A screen
 * that also calls showErrorDialog() gets the same dialog once (same dedupe key).
 */
export function raiseIfBlocking(err: ApiErrorLike): boolean {
  if (!BLOCKING.has(describeError(err).category)) return false;
  void showErrorDialog(err);
  return true;
}
