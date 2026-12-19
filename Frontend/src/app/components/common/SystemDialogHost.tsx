import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, Trash2, X, XCircle, Copy, Check, Lightbulb } from 'lucide-react';
import {
  subscribeSystemDialogs,
  getSystemDialogState,
  closeDialog,
  dismissToast,
  type OpenDialog,
  type DialogTone,
} from '../../lib/systemDialog';

/**
 * Renders the dialogs and notices raised through lib/systemDialog (mounted once in main.tsx).
 * Layer 100000: above every other overlay (the agent editor is 9999, its own modals up to 99999).
 * Accessible: alertdialog role with labelled title and message, focus moves into the dialog and
 * stays there (Tab cycles), Escape closes it, focus returns to where it was. Phone friendly.
 */

const TONE: Record<DialogTone, { icon: typeof Info; ring: string; iconColor: string }> = {
  error: { icon: XCircle, ring: 'bg-rose-50 border-rose-200', iconColor: 'text-rose-600' },
  danger: { icon: Trash2, ring: 'bg-rose-50 border-rose-200', iconColor: 'text-rose-600' },
  warning: { icon: AlertTriangle, ring: 'bg-amber-50 border-amber-200', iconColor: 'text-amber-600' },
  info: { icon: Info, ring: 'bg-sky-50 border-sky-200', iconColor: 'text-sky-600' },
  success: { icon: CheckCircle2, ring: 'bg-emerald-50 border-emerald-200', iconColor: 'text-emerald-600' },
  help: { icon: Lightbulb, ring: 'bg-indigo-50 border-indigo-200', iconColor: 'text-indigo-600' },
};

const BUTTON = {
  primary: 'bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] text-white',
  danger: 'bg-rose-600 hover:bg-rose-700 text-white',
  secondary: 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-200',
};

/** The "how to use it" part of a help dialog: numbered steps, tips and an example. */
function GuideBody({ guide }: { guide: NonNullable<OpenDialog['guide']> }) {
  return (
    <div className="mt-4 text-left space-y-4" data-testid="help-guide">
      {guide.steps && guide.steps.length > 0 && (
        <section>
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 mb-2">How to use it</h3>
          <ol className="space-y-2">
            {guide.steps.map((step, i) => (
              <li key={i} className="flex gap-2.5 text-sm text-slate-700 leading-relaxed">
                <span className="shrink-0 w-5 h-5 mt-0.5 rounded-full bg-indigo-600 text-white text-[11px] font-bold flex items-center justify-center" aria-hidden="true">{i + 1}</span>
                <span className="min-w-0 break-words">{step}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
      {guide.example && (
        <section>
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">Example</h3>
          <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 whitespace-pre-line break-words leading-relaxed">{guide.example}</p>
        </section>
      )}
      {guide.tips && guide.tips.length > 0 && (
        <section className="bg-amber-50/70 border border-amber-200 rounded-xl px-3.5 py-3">
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-amber-700 mb-1.5">Good to know</h3>
          <ul className="space-y-1.5 list-disc pl-4 marker:text-amber-500">
            {guide.tips.map((tip, i) => (
              <li key={i} className="text-xs text-slate-700 leading-relaxed break-words">{tip}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function DialogCard({ dialog }: { dialog: OpenDialog }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const tone = TONE[dialog.tone];
  const Icon = dialog.tone === 'error' && /account/i.test(dialog.title) ? ShieldAlert : tone.icon;
  const titleId = `sysdlg-title-${dialog.id}`;
  const textId = `sysdlg-text-${dialog.id}`;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const buttons = boxRef.current?.querySelectorAll<HTMLButtonElement>('[data-dialog-action]');
    // The safe choice gets focus: the last button is the main action, except for a danger dialog.
    const target = dialog.tone === 'danger' ? buttons?.[0] : buttons?.[buttons.length - 1];
    target?.focus();
    return () => { if (before && document.contains(before)) before.focus(); };
  }, [dialog.id, dialog.tone]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeDialog(dialog.id, null); return; }
    if (e.key !== 'Tab' || !boxRef.current) return;
    const focusable = Array.from(boxRef.current.querySelectorAll<HTMLElement>('button, a[href]')).filter((el) => !el.hasAttribute('disabled'));
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  return (
    <div
      className="fixed inset-0 z-[100000] flex items-end sm:items-center justify-center p-3 sm:p-4 bg-slate-950/60 backdrop-blur-sm"
      onMouseDown={(e) => { if (e.target === e.currentTarget) closeDialog(dialog.id, null); }}
    >
      <div
        ref={boxRef}
        role={dialog.tone === 'help' ? 'dialog' : 'alertdialog'}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        data-testid={dialog.testId || 'system-dialog'}
        data-tone={dialog.tone}
        onKeyDown={onKeyDown}
        className={`sysdlg-in relative w-full ${dialog.guide ? 'max-w-lg flex flex-col max-h-[92vh]' : 'max-w-md'} bg-white rounded-2xl sm:rounded-3xl shadow-2xl border border-slate-200 overflow-hidden text-slate-800`}
        style={{ fontFamily: "'Outfit', sans-serif" }}
      >
        <button
          type="button"
          aria-label="Close"
          onClick={() => closeDialog(dialog.id, null)}
          className="absolute top-3 right-3 p-1.5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
        <div className={`px-6 pt-7 pb-5 text-center${dialog.guide ? ' overflow-y-auto min-h-0' : ''}`}>
          <div className={`w-12 h-12 rounded-2xl border flex items-center justify-center mx-auto mb-3 ${tone.ring}`}>
            <Icon className={`w-6 h-6 ${tone.iconColor}`} aria-hidden="true" />
          </div>
          <h2 id={titleId} className="text-lg font-extrabold text-slate-900 break-words" style={{ fontFamily: "'Clash Display', 'Outfit', sans-serif" }}>
            {dialog.title}
          </h2>
          <p id={textId} className="text-sm text-slate-600 mt-2 leading-relaxed break-words whitespace-pre-line">
            {dialog.message}
          </p>
          {dialog.hint && <p className="text-xs text-slate-500 mt-2 leading-relaxed break-words">{dialog.hint}</p>}
          {dialog.guide && <GuideBody guide={dialog.guide} />}
          {dialog.reference && (
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(dialog.reference!).then(() => setCopied(true)).catch(() => {});
              }}
              className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-slate-400 hover:text-slate-600 font-mono"
              title="Copy the support reference"
            >
              Ref {dialog.reference.slice(0, 8)}
              {copied ? <Check className="w-3 h-3" aria-hidden="true" /> : <Copy className="w-3 h-3" aria-hidden="true" />}
              <span className="sr-only">{copied ? 'Copied' : 'Copy support reference'}</span>
            </button>
          )}
        </div>
        <div className="shrink-0 px-5 py-4 bg-slate-50 border-t border-slate-100 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
          {dialog.actions.map((action) => (
            <button
              key={action.label}
              type="button"
              data-dialog-action
              onClick={() => closeDialog(dialog.id, action)}
              className={`py-2.5 px-5 rounded-xl font-bold text-sm transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 ${BUTTON[action.kind || 'secondary']}`}
            >
              {action.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function SystemDialogHost() {
  const { dialogs, toasts } = useSyncExternalStore(subscribeSystemDialogs, getSystemDialogState, getSystemDialogState);
  // One dialog at a time, oldest first; the rest wait their turn.
  const current = dialogs[0];
  return (
    <>
      <style>{`@keyframes sysdlgIn{from{opacity:0;transform:translateY(12px) scale(.97)}to{opacity:1;transform:none}}.sysdlg-in{animation:sysdlgIn .16s ease-out}@media (prefers-reduced-motion: reduce){.sysdlg-in{animation:none}}`}</style>
      {current && <DialogCard key={current.id} dialog={current} />}
      <div className="fixed z-[100001] bottom-4 right-4 left-4 sm:left-auto flex flex-col gap-2 items-stretch sm:items-end pointer-events-none" aria-live="polite" role="status">
        {toasts.map((t) => {
          const tone = TONE[t.tone];
          const Icon = tone.icon;
          return (
            <div
              key={t.id}
              data-testid="system-toast"
              data-tone={t.tone}
              className="sysdlg-in pointer-events-auto flex items-start gap-3 w-full sm:w-96 bg-white border border-slate-200 shadow-xl rounded-2xl px-4 py-3 text-sm text-slate-700"
              style={{ fontFamily: "'Outfit', sans-serif" }}
            >
              <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${tone.iconColor}`} aria-hidden="true" />
              <p className="flex-1 min-w-0 break-words leading-relaxed">{t.message}</p>
              <button type="button" aria-label="Dismiss" onClick={() => dismissToast(t.id)} className="p-0.5 text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}

export default SystemDialogHost;
