import { Component, ErrorInfo, ReactNode } from 'react';
import { AlertCircle, RefreshCw, Home, LogOut } from 'lucide-react';

/**
 * Crash handling for the whole app (main.tsx) and for the dashboard (App.tsx).
 *
 *  - A new release replaces the app's files. A tab opened before it then fails to load the next
 *    screen ("Failed to fetch dynamically imported module"). That is not a bug the customer can do
 *    anything about: the page reloads itself once to pick up the new release.
 *  - Anything else shows a calm screen with a reference the customer can quote to support. The
 *    technical text stays folded away (and in the browser console), never in the customer's face.
 */

const STALE_BUILD_RE = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Loading (CSS )?chunk [\w-]+ failed|Unable to preload CSS/i;
const RELOAD_KEY = 'claritiy_stale_build_reload_at';

/** True when the error means "this tab runs an older release than the server has". */
export function isStaleBuildError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  return STALE_BUILD_RE.test(text);
}

/** Reloads once per minute at most (a real outage must not loop). Returns true when it reloads. */
export function reloadForNewRelease(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch { /* private mode: still reload once */ }
  window.location.reload();
  return true;
}

function newReference(): string {
  const bytes = new Uint8Array(4);
  try { crypto.getRandomValues(bytes); } catch { return Math.random().toString(16).slice(2, 10).toUpperCase(); }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function CrashScreen({
  title = 'Something went wrong on this page',
  message = 'Your data is safe. Reloading the page usually fixes this. If it happens again, contact support and quote the reference below.',
  reference,
  error,
  updating,
  onSignOutFresh,
}: {
  title?: string;
  message?: string;
  reference: string;
  error: Error | null;
  updating?: boolean;
  onSignOutFresh?: () => void;
}) {
  if (updating) {
    return (
      <div role="status" className="min-h-screen bg-[#FAF8F5] flex flex-col items-center justify-center gap-3 p-6 text-slate-700" style={{ fontFamily: "'Outfit', sans-serif" }}>
        <RefreshCw className="w-6 h-6 animate-spin text-emerald-600" aria-hidden="true" />
        <p className="text-sm font-semibold">Updating Claritiy to the latest version…</p>
      </div>
    );
  }
  return (
    <div className="min-h-screen bg-[#FAF8F5] flex flex-col items-center justify-center p-6 text-slate-800" style={{ fontFamily: "'Outfit', sans-serif" }}>
      <div role="alert" data-testid="crash-screen" className="max-w-md w-full bg-white rounded-3xl p-8 border border-slate-200 shadow-xl space-y-5 text-center">
        <div className="w-14 h-14 bg-rose-50 border border-rose-200 text-rose-600 rounded-2xl flex items-center justify-center mx-auto">
          <AlertCircle className="w-7 h-7" aria-hidden="true" />
        </div>
        <div className="space-y-2">
          <h1 className="text-xl font-extrabold tracking-tight text-slate-900" style={{ fontFamily: "'Clash Display', 'Outfit', sans-serif" }}>{title}</h1>
          <p className="text-sm text-slate-500 leading-relaxed">{message}</p>
          <p className="text-xs text-slate-400 font-mono">Reference {reference}</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="flex-1 px-4 py-2.5 bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] text-white font-bold text-sm rounded-xl shadow-md transition-colors flex items-center justify-center gap-2"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> Reload page
          </button>
          <button
            type="button"
            onClick={() => { window.location.href = '/'; }}
            className="flex-1 px-4 py-2.5 bg-white hover:bg-slate-100 text-slate-700 font-bold text-sm rounded-xl border border-slate-200 transition-colors flex items-center justify-center gap-2"
          >
            <Home className="w-4 h-4" aria-hidden="true" /> Go to home
          </button>
        </div>
        {onSignOutFresh && (
          <button type="button" onClick={onSignOutFresh} className="text-xs font-semibold text-slate-500 hover:text-slate-800 inline-flex items-center gap-1.5">
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" /> Still broken? Sign out and start fresh
          </button>
        )}
        <p className="text-xs text-slate-400">
          Support: <a className="underline hover:text-slate-600" href={`mailto:support@claritiy.com?subject=${encodeURIComponent(`Error reference ${reference}`)}`}>support@claritiy.com</a>
        </p>
        {error && (
          <details className="text-left">
            <summary className="text-[11px] text-slate-400 cursor-pointer select-none">Technical details</summary>
            <pre className="mt-2 p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-600 overflow-x-auto max-h-32 whitespace-pre-wrap break-words">{error.name}: {error.message}</pre>
          </details>
        )}
      </div>
    </div>
  );
}

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  /** Dashboard: offers "sign out and start fresh" and names the dashboard in the title. */
  variant?: 'app' | 'dashboard';
}

interface State {
  hasError: boolean;
  error: Error | null;
  reference: string;
  updating: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = { hasError: false, error: null, reference: '', updating: false };

  public static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error, reference: newReference(), updating: isStaleBuildError(error) };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error(`[ErrorBoundary] reference ${this.state.reference}`, error, errorInfo);
    if (isStaleBuildError(error) && !reloadForNewRelease()) {
      // Reloaded a minute ago and still failing: a real problem, show the screen.
      this.setState({ updating: false });
    }
  }

  public render() {
    if (!this.state.hasError) return this.props.children;
    if (this.props.fallback) return this.props.fallback;
    const dashboard = this.props.variant === 'dashboard';
    return (
      <CrashScreen
        title={dashboard ? 'Your dashboard could not be shown' : undefined}
        reference={this.state.reference}
        error={this.state.error}
        updating={this.state.updating}
        onSignOutFresh={dashboard ? () => { try { localStorage.clear(); } catch { /* ignore */ } window.location.href = '/login'; } : undefined}
      />
    );
  }
}

export default ErrorBoundary;
