import { formatTime } from '../../lib/dateFormat';
import { useState, useEffect, useCallback } from 'react';
import { Calendar, CheckCircle2, XCircle, AlertTriangle, RefreshCw, LogIn, Sliders } from 'lucide-react';
import { apiClient } from '../../api';
import { WhatsAppIntegrationCard } from './WhatsAppIntegrationCard';
import { showErrorDialog, confirmDialog } from '../../lib/systemDialog';

interface CalendarStatus {
  connected: boolean;
  status?: 'healthy' | 'needs_reauth' | 'disconnected';
  lastCheckedAt?: string;
  googleEmail?: string;
  message?: string;
}

/**
 * DashIntegrations — Google Calendar Integration Management.
 *
 * Provides single-click OAuth initiation via POST /api/v2/calendar/connect-url,
 * token revocation on disconnect, connection health tracking, and callback toast handling.
 */
export function DashIntegrations() {
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [testingSlots, setTestingSlots] = useState(false);
  const [testSlots, setTestSlots] = useState<Array<{ id: string; spokenLabel: string; startIso: string; endIso: string }> | null>(null);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      setLoading(true);
      const res = await apiClient.get('/api/v2/calendar/status');
      const payload = res.data?.data || res.data;
      if (payload && typeof payload.connected === 'boolean') {
        setStatus({
          connected: payload.connected,
          status: payload.status || (payload.connected ? 'healthy' : 'disconnected'),
          lastCheckedAt: payload.lastCheckedAt,
          googleEmail: payload.googleEmail,
          message: payload.message
        });
      } else {
        setStatus({ connected: false, status: 'disconnected' });
      }
    } catch {
      setStatus({ connected: false, status: 'disconnected' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();

    // Catch callback query params from OAuth redirection: ?calendar=connected or ?calendar=error&reason=...
    const urlParams = new URLSearchParams(window.location.search);
    const calendarParam = urlParams.get('calendar');
    if (calendarParam === 'connected') {
      setNotification({ type: 'success', message: 'Google Calendar successfully connected!' });
      window.history.replaceState({}, document.title, window.location.pathname);
    } else if (calendarParam === 'error') {
      const reason = urlParams.get('reason') || 'unknown';
      setNotification({ type: 'error', message: `Google Calendar connection failed: ${reason}` });
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }, [fetchStatus]);

  const handleConnect = async () => {
    try {
      setConnecting(true);
      const res = await apiClient.post('/api/v2/calendar/connect-url');
      const payload = res.data?.data || res.data;
      if (payload?.url) {
        window.location.assign(payload.url);
      } else {
        showErrorDialog(null, 'open the Google Calendar sign-in');
      }
    } catch (err: any) {
      showErrorDialog(err, 'connect Google Calendar');
    } finally {
      setConnecting(false);
    }
  };

  const handleTestNow = async () => {
    try {
      setTestingSlots(true);
      const res = await apiClient.post('/api/v2/calendar/slots', {});
      const payload = res.data?.data || res.data;
      if (payload?.slots && Array.isArray(payload.slots)) {
        setTestSlots(payload.slots);
      } else {
        setTestSlots([]);
      }
    } catch (err: any) {
      showErrorDialog(err, 'check your free time in Google Calendar');
    } finally {
      setTestingSlots(false);
    }
  };

  const handleDisconnect = async () => {
    if (!(await confirmDialog({ title: 'Disconnect Google Calendar?', message: 'Your agents can no longer check your availability or book appointments.', confirmLabel: 'Disconnect', danger: true }))) {
      return;
    }
    try {
      setDisconnecting(true);
      await apiClient.delete('/api/v2/calendar/disconnect');
      setStatus({ connected: false, status: 'disconnected' });
      setNotification({ type: 'success', message: 'Google Calendar disconnected and access revoked.' });
    } catch (err) {
      showErrorDialog(err, 'disconnect Google Calendar');
    } finally {
      setDisconnecting(false);
    }
  };

  const connected = status?.connected ?? false;
  const isNeedsReauth = status?.status === 'needs_reauth';

  return (
    <div className="space-y-6 font-sans">
      {/* Notifications */}
      {notification && (
        <div
          className={`p-4 rounded-xl text-xs font-semibold flex items-center justify-between border ${
            notification.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
              : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800'
          }`}
        >
          <span>{notification.message}</span>
          <button
            onClick={() => setNotification(null)}
            className="text-xs font-bold underline ml-4 hover:opacity-80"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Sliders className="w-5 h-5 text-indigo-600 dark:text-indigo-400" /> Integrations
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Connect Claritiy Voice to external services: Google Calendar and WhatsApp Business.
          </p>
        </div>

        <button
          onClick={fetchStatus}
          disabled={loading}
          className="px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {/* Google Calendar Card */}
      {loading ? (
        <div className="p-16 text-center text-xs text-slate-400">Checking integration status…</div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 max-w-4xl items-start">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-xs flex flex-col justify-between space-y-4 hover:border-slate-300 dark:hover:border-slate-700 transition-all min-w-0">
            <div className="space-y-3">
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center flex-shrink-0">
                    <Calendar className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100">Google Calendar</h3>
                    <span className="text-[10px] text-slate-400 font-semibold uppercase">Calendar &amp; Scheduling</span>
                  </div>
                </div>

                <span
                  className={`px-2.5 py-1 rounded-full text-[10px] font-bold flex items-center gap-1.5 ${
                    connected
                      ? 'bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300'
                      : isNeedsReauth
                      ? 'bg-amber-100 dark:bg-amber-950/80 text-amber-700 dark:text-amber-300'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                  }`}
                >
                  {connected ? (
                    <>
                      <CheckCircle2 className="w-3 h-3 text-emerald-500" /> Connected
                    </>
                  ) : isNeedsReauth ? (
                    <>
                      <AlertTriangle className="w-3 h-3 text-amber-500" /> Needs Reconnect
                    </>
                  ) : (
                    <>
                      <XCircle className="w-3 h-3 text-slate-400" /> Not Connected
                    </>
                  )}
                </span>
              </div>

              <p className="text-xs text-slate-500 leading-relaxed">
                {connected
                  ? 'Your Google Calendar is linked. AI agents can check your availability and schedule events during live calls.'
                  : isNeedsReauth
                  ? 'Your Google Calendar authorization has expired or was revoked. Please reconnect to restore AI scheduling.'
                  : 'Link your Google Calendar to allow AI agents to check your availability and schedule appointments automatically during calls.'}
              </p>

              {connected && (
                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  {status?.googleEmail && (
                    <div className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center justify-between">
                      <span className="font-medium">Account:</span>
                      <span className="font-mono text-slate-700 dark:text-slate-300 font-semibold truncate max-w-[180px]">
                        {status.googleEmail}
                      </span>
                    </div>
                  )}
                  {status?.lastCheckedAt && (
                    <div className="text-[10px] text-slate-400 flex items-center justify-between">
                      <span>Last checked:</span>
                      <span>{formatTime(status.lastCheckedAt, { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  )}

                  <button
                    onClick={handleTestNow}
                    disabled={testingSlots}
                    className="w-full mt-2 py-1.5 px-3 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${testingSlots ? 'animate-spin' : ''}`} />
                    {testingSlots ? 'Querying free/busy…' : 'Test now (view 3 free slots)'}
                  </button>

                  {testSlots !== null && (
                    <div className="mt-2 p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1.5 text-left">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Next 3 Available Slots
                      </div>
                      {testSlots.length === 0 ? (
                        <p className="text-[11px] text-slate-500 italic">No open slots in the next 7 days.</p>
                      ) : (
                        <div className="space-y-1">
                          {testSlots.map((slot) => (
                            <div
                              key={slot.id}
                              className="text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold flex items-center gap-1.5 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-1 rounded-md border border-emerald-100 dark:border-emerald-900"
                            >
                              <span>•</span>
                              <span>{slot.spokenLabel}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
              {connected ? (
                <>
                  <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
                    ✓ Calendar access active
                  </span>
                  <button
                    onClick={handleDisconnect}
                    disabled={disconnecting}
                    className="text-xs text-rose-500 hover:text-rose-700 font-semibold disabled:opacity-50"
                  >
                    {disconnecting ? 'Disconnecting…' : 'Disconnect'}
                  </button>
                </>
              ) : (
                <button
                  onClick={handleConnect}
                  disabled={connecting}
                  className="px-4 py-2 bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] text-white rounded-xl text-xs font-bold shadow-xs transition-colors flex items-center gap-1.5 disabled:opacity-50"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  {connecting ? 'Redirecting…' : isNeedsReauth ? 'Reconnect Calendar' : 'Connect Google Calendar'}
                </button>
              )}
            </div>
          </div>
          <WhatsAppIntegrationCard />
        </div>
      )}
    </div>
  );
}
