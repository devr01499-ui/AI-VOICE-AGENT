import { useEffect, useState } from 'react';
import { openSupportView, supportViewStorageInstalled } from '../../lib/supportView';

/**
 * /support-view — where an owner support link lands (lib/supportView.ts).
 *  #sv=<code>       exchange the single-use code, then open the customer's dashboard in this tab
 *  ?ended=exit|...  the support view has ended
 */
export default function SupportViewEntry() {
  const [state, setState] = useState<{ kind: 'opening' | 'ended' | 'error'; message?: string }>(() => {
    const ended = new URLSearchParams(window.location.search).get('ended');
    if (ended) return { kind: 'ended', message: ended === 'expired' ? 'The support view expired.' : 'The support view has ended.' };
    return { kind: 'opening' };
  });

  useEffect(() => {
    if (state.kind !== 'opening') return;
    const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
    const code = new URLSearchParams(hash).get('sv') || '';
    // The code works once: take it out of the address bar and history straight away.
    window.history.replaceState(null, '', window.location.pathname);
    if (!code) {
      setState({ kind: 'error', message: 'This link has no support code. Create a new one from the admin console.' });
      return;
    }
    if (!supportViewStorageInstalled()) {
      setState({ kind: 'error', message: 'This browser cannot keep the support view separate from your own login. Please use a current Chrome, Edge, Firefox or Safari.' });
      return;
    }
    openSupportView(code)
      .then(() => window.location.replace('/dashboard'))
      .catch((err: Error) => setState({ kind: 'error', message: err.message }));
    // Runs once on load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#E5E3DC] px-6 font-sans" data-testid="support-view-entry">
      <div className="max-w-md w-full rounded-2xl bg-white/80 shadow-sm border border-black/5 p-6 text-center">
        <p className="text-[11px] font-bold uppercase tracking-wider text-[#5a5a5a]">Claritiy support view</p>
        {state.kind === 'opening' && <p className="mt-3 text-sm text-[#121212]" role="status">Opening the customer dashboard…</p>}
        {state.kind === 'ended' && (
          <>
            <p className="mt-3 text-base font-semibold text-[#121212]" role="status">{state.message}</p>
            <p className="mt-2 text-sm text-[#5a5a5a]">You can close this tab. Your own login was not changed.</p>
          </>
        )}
        {state.kind === 'error' && (
          <p className="mt-3 text-sm text-red-700" role="alert">{state.message}</p>
        )}
      </div>
    </div>
  );
}
