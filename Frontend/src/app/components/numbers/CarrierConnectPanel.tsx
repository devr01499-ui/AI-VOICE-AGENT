import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, KeyRound, Loader2, Phone, PlugZap, RefreshCw, ShieldCheck, TriangleAlert, Unplug } from 'lucide-react';
import { apiClient } from '../../api';
import { showDialog, showErrorDialog, errorText } from '../../lib/systemDialog';
import { useNumberSourcing, setCarrierConnection, loadNumberSourcing, type CarrierConnectionView } from '../../lib/numberSourcing';
import { HelpMark } from '../common/HelpMark';

/**
 * "Connect your carrier account" (bring your own carrier, owner 2026-12-18). The customer picks a
 * carrier (Vobiz or Plivo), opens and verifies their own account there, buys a number there, pastes the account's Auth ID and Auth Token
 * here, and picks which number Claritiy should answer and call from. Claritiy never shows the token
 * again; the server checks the keys with the carrier before saving them.
 *
 * White-label note: this panel is the one place the carriers are named, because the customer has to
 * sign up there (owner decision recorded in docs/BYOC_VOBIZ_ARCHITECTURE.md). Server messages stay neutral.
 */

type CarrierKey = 'vobiz' | 'plivo';

interface CarrierInfo {
  name: string;
  signupUrl: string;
  consoleUrl: string;
  authIdPlaceholder: string;
  blurb: string;
  kyc: string;
  balance: string;
  keys: string;
}

const CARRIERS: Record<CarrierKey, CarrierInfo> = {
  vobiz: {
    name: 'Vobiz',
    signupUrl: 'https://vobiz.ai',
    consoleUrl: 'https://console.vobiz.ai',
    authIdPlaceholder: 'MA_XXXXXXXX or SA_XXXXXXXX',
    blurb: 'Indian carrier, billed in rupees.',
    kyc: 'Online, about 2 minutes: Aadhaar + PAN for individuals, PAN + GST for companies. Indian rules require it before a number can be rented.',
    balance: 'In their console, add balance and rent a +91 number with voice turned on.',
    keys: 'Find the Auth ID and Auth Token on the console dashboard. Tip: create a sub-account there and use its keys, so Claritiy only sees that sub-account.',
  },
  plivo: {
    name: 'Plivo',
    signupUrl: 'https://www.plivo.com',
    consoleUrl: 'https://console.plivo.com',
    authIdPlaceholder: 'MAXXXXXXXXXXXXXXXXXX or SAXXXXXXXXXXXXXXXXXX',
    blurb: 'International carrier, billed in US dollars.',
    kyc: 'Indian rules require verified identity documents before a +91 number can be rented. The carrier lists the documents it needs in its console.',
    balance: 'In their console, add credits and rent a +91 number with voice turned on.',
    keys: 'Find the Auth ID and Auth Token on the console overview page. Tip: create a subaccount there and use its keys, so Claritiy only sees that subaccount.',
  },
};

const carrierOf = (provider: string | null | undefined): CarrierInfo => CARRIERS[(provider === 'plivo' ? 'plivo' : 'vobiz') as CarrierKey];

interface CarrierNumber {
  phoneNumber: string;
  carrierStatus: string;
  usable: boolean;
  linked: boolean;
  phoneNumberId: string | null;
  agentId: string | null;
  inboundReady: boolean;
}

const font = { fontFamily: "'Plus Jakarta Sans', sans-serif" };
const btn = 'inline-flex items-center justify-center gap-2 font-semibold rounded-pill transition-all disabled:opacity-50 text-xs px-4 py-2';
const primary = `${btn} bg-[var(--cv-primary)] text-white shadow-level-1 hover:bg-[var(--cv-primary-hover)]`;
const secondary = `${btn} border border-border-soft text-ink hover:bg-cream-bg shadow-sm`;
const input = 'w-full bg-surface-white border border-border-soft rounded-pill px-4 py-3 text-ink text-sm focus:outline-none focus:ring-2 focus:ring-mint-primary placeholder:text-ink-muted';

function KeysForm({ mode, provider, onDone }: { mode: 'connect' | 'rotate'; provider: CarrierKey; onDone: (c: CarrierConnectionView) => void }) {
  const carrier = CARRIERS[provider];
  const [authId, setAuthId] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = mode === 'connect'
        ? await apiClient.post('/api/v2/carrier-connections', { provider, authId: authId.trim(), authToken: authToken.trim() })
        : await apiClient.post('/api/v2/carrier-connections/rotate', { authToken: authToken.trim() });
      setAuthToken('');
      onDone(res.data.data.connection as CarrierConnectionView);
    } catch (err) {
      setError(errorText(err, 'connect your carrier account'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3" data-testid={`carrier-keys-form-${mode}`}>
      {mode === 'connect' && (
        <label className="block space-y-1.5">
          <span className="text-xs font-bold text-ink-muted uppercase tracking-wider">Auth ID</span>
          <input className={input} style={font} value={authId} onChange={(e) => setAuthId(e.target.value)} placeholder={carrier.authIdPlaceholder} autoComplete="off" spellCheck={false} data-testid="carrier-auth-id" required />
        </label>
      )}
      <label className="block space-y-1.5">
        <span className="text-xs font-bold text-ink-muted uppercase tracking-wider">Auth Token</span>
        <input className={input} style={font} type="password" value={authToken} onChange={(e) => setAuthToken(e.target.value)} placeholder="Paste the Auth Token" autoComplete="new-password" spellCheck={false} data-testid="carrier-auth-token" required />
      </label>
      {error && <p className="text-xs font-semibold text-red-600" role="alert" data-testid="carrier-keys-error">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={primary} style={font} disabled={busy || !authToken.trim() || (mode === 'connect' && !authId.trim())} data-testid="carrier-connect-submit">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlugZap className="w-4 h-4" />}
          {mode === 'connect' ? 'Connect account' : 'Save new token'}
        </button>
        <span className="text-[11px] text-ink-muted">We check the keys with {carrier.name} before saving. The token is stored encrypted and never shown again.</span>
      </div>
    </form>
  );
}

function SetupSteps({ carrier }: { carrier: CarrierInfo }) {
  const steps = [
    { title: `Create your ${carrier.name} account`, body: 'Sign up as an individual or a company. You pay the carrier directly for your number and call charges.', link: { href: carrier.signupUrl, label: `Open ${carrier.name}` } },
    { title: 'Finish KYC with the carrier', body: carrier.kyc },
    { title: 'Add balance and buy a number', body: carrier.balance },
    { title: 'Copy your keys and paste them below', body: carrier.keys, link: { href: carrier.consoleUrl, label: 'Open the console' } },
  ];
  return (
    <ol className="grid gap-3 sm:grid-cols-2" data-testid="carrier-setup-steps">
      {steps.map((s, i) => (
        <li key={s.title} className="nm-pressed rounded-2xl p-4 min-w-0">
          <p className="text-sm font-bold text-[var(--nm-text)] break-words">{i + 1}. {s.title}</p>
          <p className="text-xs text-ink-muted mt-1 break-words">{s.body}</p>
          {s.link && (
            <a href={s.link.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline mt-2">
              {s.link.label} <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </li>
      ))}
    </ol>
  );
}

export function CarrierConnectPanel({ agents, onNumbersChanged }: { agents: Array<{ id: string; name: string }>; onNumbersChanged?: () => void }) {
  const { loaded, connection } = useNumberSourcing();
  const [numbers, setNumbers] = useState<CarrierNumber[] | null>(null);
  const [numbersError, setNumbersError] = useState<string | null>(null);
  const [loadingNumbers, setLoadingNumbers] = useState(false);
  const [agentFor, setAgentFor] = useState<Record<string, string>>({});
  const [busyNumber, setBusyNumber] = useState<string | null>(null);
  const [showRotate, setShowRotate] = useState(false);
  const [choice, setChoice] = useState<CarrierKey>('vobiz');

  const active = connection?.status === 'active';
  const CARRIER_NAME = carrierOf(connection?.provider).name;

  const loadNumbers = useCallback(async () => {
    setLoadingNumbers(true);
    setNumbersError(null);
    try {
      const res = await apiClient.get('/api/v2/carrier-connections/numbers');
      setNumbers((res.data.data?.numbers || []) as CarrierNumber[]);
    } catch (err) {
      setNumbersError(errorText(err, 'load the numbers on your carrier account'));
    } finally {
      setLoadingNumbers(false);
    }
  }, []);

  useEffect(() => { if (active) void loadNumbers(); else setNumbers(null); }, [active, connection?.id, loadNumbers]);

  const onConnected = (c: CarrierConnectionView) => {
    setCarrierConnection(c);
    setShowRotate(false);
    void showDialog({ tone: 'success', title: 'Carrier account connected', message: 'Now choose the number Claritiy should answer and call from.', actions: [{ label: 'OK', value: 'ok', kind: 'primary' }], testId: 'carrier-connected-dialog' });
    onNumbersChanged?.();
  };

  const link = async (n: CarrierNumber) => {
    setBusyNumber(n.phoneNumber);
    try {
      const agentId = agentFor[n.phoneNumber] || agents[0]?.id || undefined;
      const res = await apiClient.post('/api/v2/carrier-connections/numbers', { phoneNumber: n.phoneNumber, agentId });
      const ready = Boolean(res.data.data?.inboundReady);
      await loadNumbers();
      await loadNumberSourcing(true);
      onNumbersChanged?.();
      void showDialog({
        tone: 'success',
        title: 'Number connected',
        message: ready
          ? `${n.phoneNumber} now answers with your agent and can place calls.`
          : `${n.phoneNumber} can place calls now. Incoming calls are being connected and will work within 30 minutes.`,
        actions: [{ label: 'OK', value: 'ok', kind: 'primary' }],
        testId: 'carrier-number-linked-dialog',
      });
    } catch (err) {
      void showErrorDialog(err, 'connect this number');
    } finally {
      setBusyNumber(null);
    }
  };

  const unlink = async (n: CarrierNumber) => {
    if (!n.phoneNumberId) return;
    const choice = await showDialog({
      tone: 'warning',
      title: 'Stop using this number?',
      message: `Claritiy will stop answering and calling from ${n.phoneNumber}. The number stays yours on your carrier account.`,
      actions: [{ label: 'Cancel', value: 'cancel', kind: 'secondary' }, { label: 'Stop using it', value: 'unlink', kind: 'danger' }],
      testId: 'carrier-unlink-confirm',
    });
    if (choice !== 'unlink') return;
    setBusyNumber(n.phoneNumber);
    try {
      await apiClient.delete(`/api/v2/carrier-connections/numbers/${encodeURIComponent(n.phoneNumberId)}`);
      await loadNumbers();
      await loadNumberSourcing(true);
      onNumbersChanged?.();
    } catch (err) {
      void showErrorDialog(err, 'stop using this number');
    } finally {
      setBusyNumber(null);
    }
  };

  const disconnect = async () => {
    const choice = await showDialog({
      tone: 'warning',
      title: 'Disconnect your carrier account?',
      message: 'Claritiy stops answering and calling from your numbers and deletes the saved keys. Your numbers and balance stay on your carrier account. For extra safety, change the Auth Token in the carrier console afterwards.',
      actions: [{ label: 'Cancel', value: 'cancel', kind: 'secondary' }, { label: 'Disconnect', value: 'disconnect', kind: 'danger' }],
      testId: 'carrier-disconnect-confirm',
    });
    if (choice !== 'disconnect') return;
    try {
      await apiClient.delete('/api/v2/carrier-connections');
      setCarrierConnection(null);
      onNumbersChanged?.();
    } catch (err) {
      void showErrorDialog(err, 'disconnect your carrier account');
    }
  };

  if (!loaded) {
    return <div className="nm-card p-6 text-xs font-bold text-[var(--nm-text)]" data-testid="carrier-panel-loading"><Loader2 className="w-4 h-4 animate-spin inline mr-2" />Loading your carrier connection…</div>;
  }

  if (!connection) {
    return (
      <section className="nm-card p-5 sm:p-6 space-y-5 min-w-0" data-testid="carrier-connect-panel">
        <div className="flex items-start gap-3">
          <PlugZap className="w-6 h-6 text-[var(--nm-text)] shrink-0 mt-0.5" />
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-[var(--nm-text)] flex items-center gap-2" style={font}>Connect your phone number <HelpMark topic="numbers.connect" /></h2>
            <p className="text-sm text-ink-muted mt-1 break-words">Use your own number from your own carrier account. You keep the number and its KYC; Claritiy answers and places calls on it with your AI agents.</p>
          </div>
        </div>
        <div role="radiogroup" aria-label="Your carrier" className="grid gap-3 sm:grid-cols-2" data-testid="carrier-choice">
          {(Object.keys(CARRIERS) as CarrierKey[]).map((key) => {
            const c = CARRIERS[key];
            const selected = choice === key;
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setChoice(key)}
                className={`text-left rounded-2xl p-4 border-2 transition-all min-w-0 ${selected ? 'border-mint-primary bg-surface-white shadow-level-1' : 'border-border-soft hover:bg-cream-bg'}`}
                data-testid={`carrier-choice-${key}`}
              >
                <p className="text-sm font-bold text-[var(--nm-text)] flex items-center gap-2">{selected && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}{c.name}</p>
                <p className="text-xs text-ink-muted mt-1 break-words">{c.blurb}</p>
              </button>
            );
          })}
        </div>
        <SetupSteps carrier={CARRIERS[choice]} />
        <div className="border-t border-border-soft pt-5">
          <p className="text-sm font-bold text-[var(--nm-text)] mb-3 flex items-center gap-2"><KeyRound className="w-4 h-4" /> Paste your {CARRIERS[choice].name} keys</p>
          <KeysForm key={choice} mode="connect" provider={choice} onDone={onConnected} />
        </div>
      </section>
    );
  }

  const statusBadge = active
    ? <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100"><CheckCircle2 className="w-3 h-3" /> Connected</span>
    : <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-100"><TriangleAlert className="w-3 h-3" /> Needs new keys</span>;

  return (
    <section className="nm-card p-5 sm:p-6 space-y-5 min-w-0" data-testid="carrier-connected-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-[var(--nm-text)] flex flex-wrap items-center gap-2" style={font}>{CARRIER_NAME} account {statusBadge} <HelpMark topic="numbers.connect" /></h2>
          <p className="text-xs text-ink-muted mt-1 break-words">
            Account {connection.authIdMasked} · token ending {connection.tokenLast4}
            {connection.balance !== null && <> · balance {connection.balanceCurrency || 'INR'} {connection.balance.toFixed(2)}</>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} style={font} onClick={() => setShowRotate((v) => !v)} data-testid="carrier-rotate-toggle"><KeyRound className="w-3.5 h-3.5" /> Update token</button>
          <button type="button" className={secondary} style={font} onClick={disconnect} data-testid="carrier-disconnect"><Unplug className="w-3.5 h-3.5" /> Disconnect</button>
        </div>
      </div>

      {connection.lowBalance && active && (
        <p className="text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2" data-testid="carrier-low-balance">Your {CARRIER_NAME} balance is low. Calls stop when it runs out: add balance in the carrier console.</p>
      )}
      {!active && (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2 space-y-1" data-testid="carrier-needs-keys">
          <p className="font-semibold">{CARRIER_NAME} is not accepting the saved keys{connection.lastHealthError ? `: ${connection.lastHealthError}` : '.'}</p>
          <p>Calls on your number are paused. Paste the current Auth Token from the carrier console to continue.</p>
        </div>
      )}
      {(showRotate || !active) && <KeysForm mode="rotate" provider={connection.provider === 'plivo' ? 'plivo' : 'vobiz'} onDone={onConnected} />}

      {active && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-bold text-[var(--nm-text)] flex items-center gap-2"><Phone className="w-4 h-4" /> Numbers on your account</p>
            <button type="button" className={secondary} style={font} onClick={() => void loadNumbers()} disabled={loadingNumbers} data-testid="carrier-numbers-refresh">
              <RefreshCw className={`w-3.5 h-3.5 ${loadingNumbers ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
          {numbersError && <p className="text-xs font-semibold text-red-600" role="alert">{numbersError}</p>}
          {numbers && numbers.length === 0 && (
            <p className="text-xs text-ink-muted nm-pressed rounded-xl p-4" data-testid="carrier-no-numbers">No numbers on this account yet. Buy a +91 number with voice in the {CARRIER_NAME} console, then press Refresh.</p>
          )}
          {numbers && numbers.length > 0 && (
            <ul className="space-y-2" data-testid="carrier-numbers">
              {numbers.map((n) => (
                <li key={n.phoneNumber} className="nm-pressed rounded-2xl p-3 flex flex-wrap items-center justify-between gap-3 min-w-0" data-testid={`carrier-number-${n.phoneNumber}`}>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[var(--nm-text)]">{n.phoneNumber}</p>
                    <p className="text-[11px] text-ink-muted">
                      {n.linked
                        ? (n.inboundReady ? <span className="inline-flex items-center gap-1 text-emerald-700"><ShieldCheck className="w-3 h-3" /> In use by Claritiy</span> : 'In use for calls · incoming calls connecting…')
                        : n.usable ? 'Available' : `Not usable yet (carrier status: ${n.carrierStatus})`}
                    </p>
                  </div>
                  {n.linked ? (
                    <button type="button" className={secondary} style={font} disabled={busyNumber === n.phoneNumber} onClick={() => void unlink(n)} data-testid={`carrier-unlink-${n.phoneNumber}`}>Stop using</button>
                  ) : n.usable ? (
                    <div className="flex flex-wrap items-center gap-2">
                      {agents.length > 0 && (
                        <select className="bg-surface-white border border-border-soft rounded-pill px-3 py-2 text-xs text-ink" value={agentFor[n.phoneNumber] || agents[0].id} onChange={(e) => setAgentFor((m) => ({ ...m, [n.phoneNumber]: e.target.value }))} aria-label={`Agent for ${n.phoneNumber}`} data-testid={`carrier-agent-${n.phoneNumber}`}>
                          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </select>
                      )}
                      <button type="button" className={primary} style={font} disabled={busyNumber === n.phoneNumber} onClick={() => void link(n)} data-testid={`carrier-link-${n.phoneNumber}`}>
                        {busyNumber === n.phoneNumber ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null} Use this number
                      </button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export default CarrierConnectPanel;
