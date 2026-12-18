import { useCallback, useEffect, useRef, useState } from 'react';
import { MessageCircle, Mic, PhoneOff, Send, X, Loader2, CheckCircle2 } from 'lucide-react';
import { API_BASE } from '../../api';
import { MicStream, PcmPlayer } from '../../lib/voiceAudio';

/**
 * Website assistant (text + voice), public pages only. Answers come from the website's own content
 * (server-side RAG); prices are live. Visitors can leave their details with consent.
 * Chat text is kept only in this browser tab (sessionStorage) so the conversation survives navigation.
 */

type Msg = { role: 'user' | 'assistant'; text: string; sources?: Array<{ title: string; url: string }> };
/** What the assistant learned in the conversation, used to fill the contact form. */
export type LeadPrefill = { name?: string; company?: string; need?: string; preferredTime?: string };
interface ChatConfig {
  enabled: boolean;
  voiceEnabled: boolean;
  maxMessageChars: number;
  voiceMaxSeconds: number;
  consent: { version: string; text: string };
}

const STORE_KEY = 'claritiy.siteChat.v1';
const WELCOME: Msg = { role: 'assistant', text: 'Hi! I can answer questions about Claritiy Voice: plans, features, languages, setup and more. You can type or talk to me.' };
const SUGGESTIONS = ['What does it cost?', 'Can the agent speak Hindi?', 'How do I get a phone number?', 'I want a demo'];

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
}

function load(): { messages: Msg[]; conversationId: string } {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    if (raw) {
      const v = JSON.parse(raw);
      if (Array.isArray(v.messages) && typeof v.conversationId === 'string') return { messages: v.messages.slice(-40), conversationId: v.conversationId };
    }
  } catch { /* storage unavailable */ }
  return { messages: [WELCOME], conversationId: newId() };
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/api/v2/site-chat${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    credentials: 'omit',
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.message || 'Something went wrong. Please try again.');
  return body.data as T;
}

type Answer = { reply: string; sources: Msg['sources']; leadIntent: boolean; form?: LeadPrefill };

/**
 * Asks a question and reads the answer as it streams (server-sent events: delta… then done).
 * Limits and errors before the answer starts come back as plain JSON and are handled the same way.
 */
async function streamMessage(body: object, onText: (soFar: string) => void): Promise<Answer> {
  const res = await fetch(`${API_BASE}/api/v2/site-chat/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    credentials: 'omit',
  });
  if (!(res.headers.get('content-type') || '').includes('text/event-stream')) {
    const b = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(b?.message || 'Something went wrong. Please try again.');
    return b.data as Answer;
  }
  let soFar = '';
  let final: Answer | null = null;
  let failure: string | null = null;
  const handle = (block: string) => {
    const ev = /^event: (.*)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    if (!ev || !data) return;
    let j: any;
    try { j = JSON.parse(data); } catch { return; }
    if (ev === 'delta' && typeof j.text === 'string') {
      soFar += j.text;
      onText(soFar);
    } else if (ev === 'done') final = j.data;
    else if (ev === 'error') failure = j.message || 'Something went wrong. Please try again.';
  };
  const drain = (buf: string) => {
    let rest = buf;
    for (let i = rest.indexOf('\n\n'); i >= 0; i = rest.indexOf('\n\n')) {
      handle(rest.slice(0, i));
      rest = rest.slice(i + 2);
    }
    return rest;
  };
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf = drain(buf + dec.decode(value, { stream: true }));
    }
    if (buf.trim()) handle(buf);
  } else {
    const rest = drain(await res.text());
    if (rest.trim()) handle(rest);
  }
  if (failure) throw new Error(failure);
  if (!final) throw new Error('The answer was interrupted. Please try again.');
  return final;
}

/** Turns "/pricing" style paths in answers into in-site links. */
export function linkParts(text: string): Array<{ text: string; path?: string }> {
  const out: Array<{ text: string; path?: string }> = [];
  const re = /(^|[\s(])(\/[a-z0-9](?:[a-z0-9\-/]*[a-z0-9])?)(?=$|[\s.,;:)!?])/gi;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const start = (m.index ?? 0) + m[1].length;
    if (start > last) out.push({ text: text.slice(last, start) });
    out.push({ text: m[2], path: m[2] });
    last = start + m[2].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

function Linkified({ text, onNavigate }: { text: string; onNavigate: (path: string) => void }) {
  return (
    <>
      {linkParts(text).map((p, i) => p.path
        ? <a key={i} href={p.path} onClick={(e) => { e.preventDefault(); onNavigate(p.path!); }} className="underline underline-offset-2 font-medium">{p.text}</a>
        : <span key={i}>{p.text}</span>)}
    </>
  );
}

type VoiceState = 'off' | 'connecting' | 'live' | 'ending';

export default function SiteChatWidget({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<ChatConfig | null>(null);
  const initial = useRef(load());
  const [messages, setMessages] = useState<Msg[]>(initial.current.messages);
  const conversationId = useRef(initial.current.conversationId);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showLead, setShowLead] = useState(false);
  const [prefill, setPrefill] = useState<LeadPrefill>({});
  const openLead = useCallback((p?: LeadPrefill) => {
    if (p) setPrefill((old) => ({ ...old, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v)) }));
    setShowLead(true);
  }, []);
  const [voice, setVoice] = useState<VoiceState>('off');
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [assistantTalking, setAssistantTalking] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const voiceRef = useRef<{ ws: WebSocket; mic: MicStream; player: PcmPlayer; timer: number } | null>(null);

  useEffect(() => {
    api<ChatConfig>('/config').then(setConfig).catch(() => setConfig(null));
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify({ messages: messages.slice(-40), conversationId: conversationId.current }));
    } catch { /* storage unavailable */ }
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, showLead]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 50);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && open) setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const navigate = useCallback((path: string) => {
    onNavigate(path);
    if (window.matchMedia('(max-width: 640px)').matches) setOpen(false);
  }, [onNavigate]);

  const send = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    if (/^(i want a demo|book a demo|talk to sales)$/i.test(q)) openLead();
    const history = messages.filter((m) => m !== WELCOME).map((m) => ({ role: m.role, text: m.text })).slice(-12);
    setMessages((m) => [...m, { role: 'user', text: q }]);
    setInput('');
    setBusy(true);
    setError(null);
    // The answer streams in: one assistant bubble grows as the words arrive, then the final answer replaces it.
    let started = false;
    const show = (text: string, extra?: Partial<Msg>) => {
      // Decided here, not inside the state update (which runs later): the first piece adds the bubble.
      const append = !started;
      started = true;
      setMessages((m) => {
        if (append) return [...m, { role: 'assistant', text, ...extra }];
        const last = m[m.length - 1];
        return [...m.slice(0, -1), { ...last, text, ...extra }];
      });
    };
    try {
      const r = await streamMessage({ message: q, history, conversationId: conversationId.current }, (soFar) => show(soFar));
      show(r.reply, { sources: r.sources });
      if (r.leadIntent) openLead(r.form);
      else if (r.form) setPrefill((old) => ({ ...old, ...Object.fromEntries(Object.entries(r.form!).filter(([, v]) => v)) }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const stopVoice = useCallback((note?: string) => {
    const v = voiceRef.current;
    voiceRef.current = null;
    if (v) {
      try { if (v.ws.readyState === WebSocket.OPEN) v.ws.send(JSON.stringify({ type: 'end' })); } catch { /* closed */ }
      try { v.ws.close(); } catch { /* closed */ }
      v.mic.stop();
      v.player.close();
      window.clearInterval(v.timer);
    }
    setVoice('off');
    setAssistantTalking(false);
    if (note) setVoiceNote(note);
  }, []);

  useEffect(() => () => stopVoice(), [stopVoice]);

  const startVoice = async () => {
    if (voice !== 'off' || !config?.voiceEnabled) return;
    setVoiceNote(null);
    setError(null);
    setVoice('connecting');
    const player = new PcmPlayer();
    player.unlock();
    try {
      const t = await api<{ ticket: string; path: string; maxSeconds: number; conversationId: string }>('/voice-session', {
        method: 'POST',
        body: JSON.stringify({ conversationId: conversationId.current }),
      });
      const wsUrl = `${API_BASE.replace(/^http/, 'ws')}${t.path}?ticket=${encodeURIComponent(t.ticket)}`;
      const ws = new WebSocket(wsUrl);
      const mic = new MicStream((chunk) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'audio', data: chunk }));
      });
      let started = false;
      const timer = window.setInterval(() => {
        setSecondsLeft((s) => Math.max(0, s - 1));
        setAssistantTalking(player.speaking);
      }, 1000);
      voiceRef.current = { ws, mic, player, timer };
      let lastRole: 'user' | 'assistant' | null = null;
      ws.onmessage = async (ev) => {
        let e: any;
        try { e = JSON.parse(String(ev.data)); } catch { return; }
        if (e.event === 'ready' && !started) {
          started = true;
          setSecondsLeft(e.maxSeconds);
          try {
            // false: the session was closed while the microphone opened (it is released, not left on).
            if (await mic.start()) setVoice('live');
          } catch {
            stopVoice('Microphone access was blocked. Allow the microphone in your browser, or chat by text.');
          }
        } else if (e.event === 'audio') {
          player.play(e.data);
          setAssistantTalking(true);
        } else if (e.event === 'interrupted') {
          player.flush();
          setAssistantTalking(false);
        } else if (e.event === 'transcript' && e.text) {
          const role: 'user' | 'assistant' = e.role === 'user' ? 'user' : 'assistant';
          // Decide now (not inside the state update, which runs later): continue this speaker's bubble
          // only if the previous caption piece was theirs; otherwise start a new bubble.
          const continues = lastRole === role;
          lastRole = role;
          setMessages((m) => {
            const last = m[m.length - 1];
            if (continues && last && last.role === role) return [...m.slice(0, -1), { ...last, text: `${last.text}${e.text}` }];
            return [...m, { role, text: String(e.text).trimStart() }];
          });
        } else if (e.event === 'turn_complete') {
          lastRole = null;
        } else if (e.event === 'lead_form') {
          openLead(e.form);
        } else if (e.event === 'ended' || e.event === 'error') {
          stopVoice(e.message || 'Voice chat ended.');
        }
      };
      ws.onclose = () => { if (voiceRef.current?.ws === ws) stopVoice('Voice chat ended.'); };
      ws.onerror = () => { if (voiceRef.current?.ws === ws) stopVoice('Voice chat could not connect. Please chat by text.'); };
    } catch (e: any) {
      player.close();
      setVoice('off');
      setVoiceNote(e.message);
    }
  };

  if (!config?.enabled) return null;

  const mm = Math.floor(secondsLeft / 60);
  const ss = String(secondsLeft % 60).padStart(2, '0');

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open the Claritiy Voice assistant"
          data-testid="site-chat-launcher"
          className="fixed z-[60] bottom-5 right-5 inline-flex items-center gap-2 rounded-full bg-[#121212] text-[#EBE9E2] pl-4 pr-5 h-12 shadow-lg hover:bg-black focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#121212]"
        >
          <MessageCircle className="h-5 w-5" aria-hidden />
          <span className="text-sm font-semibold">Ask us</span>
        </button>
      )}

      {open && (
        <div
          role="dialog"
          aria-label="Claritiy Voice assistant"
          data-testid="site-chat-panel"
          className="fixed z-[60] inset-0 sm:inset-auto sm:bottom-5 sm:right-5 sm:w-[390px] sm:h-[min(640px,calc(100vh-2.5rem))] flex flex-col bg-[#EBE9E2] text-[#121212] sm:rounded-2xl border border-[#CBC8BE] shadow-2xl overflow-hidden"
        >
          <div className="flex items-center gap-3 px-4 py-3 bg-[#121212] text-[#EBE9E2]">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold">Claritiy Assistant</div>
              <div className="text-[11px] text-[#B9B6AC] truncate">AI answers from our website · can make mistakes</div>
            </div>
            <button type="button" onClick={() => { stopVoice(); setOpen(false); }} aria-label="Close the assistant" className="p-1.5 rounded-lg hover:bg-white/10">
              <X className="h-5 w-5" aria-hidden />
            </button>
          </div>

          <div ref={listRef} className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 space-y-3 [scrollbar-width:thin] [scrollbar-color:#B9B6AC_transparent]" aria-live="polite">
            {messages.map((m, i) => (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words ${m.role === 'user' ? 'bg-[#121212] text-[#EBE9E2] rounded-br-md' : 'bg-white/70 border border-[#DFDCD4] rounded-bl-md'}`}>
                  {m.role === 'assistant' ? <Linkified text={m.text} onNavigate={navigate} /> : m.text}
                  {m.sources && m.sources.length > 0 && (
                    <div className="mt-2 pt-2 border-t border-[#DFDCD4] text-[11px] text-[#5E5D57]">
                      From:{' '}
                      {m.sources.map((s, j) => (
                        <span key={s.url}>
                          {j > 0 && ' · '}
                          <a href={s.url} onClick={(e) => { e.preventDefault(); navigate(s.url); }} className="underline underline-offset-2">{s.title}</a>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {messages.length === 1 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" onClick={() => void send(s)} className="text-xs px-3 py-1.5 rounded-full border border-[#CBC8BE] bg-[#E5E3DC] hover:bg-[#DFDCD4]">{s}</button>
                ))}
              </div>
            )}
            {busy && (
              <div className="flex items-center gap-2 text-xs text-[#5E5D57]"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Thinking…</div>
            )}
            {error && <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}
            {showLead && <LeadForm key={JSON.stringify(prefill)} config={config} prefill={prefill} conversationId={conversationId.current} channel={voice === 'off' ? 'chat' : 'voice'} onDone={() => setShowLead(false)} />}
          </div>

          {voice !== 'off' ? (
            <div className="border-t border-[#CBC8BE] px-4 py-3 bg-[#E5E3DC]" data-testid="site-chat-voice-bar">
              <div className="flex items-center gap-3">
                <span className={`h-3 w-3 rounded-full ${voice === 'live' ? 'bg-emerald-600 animate-pulse' : 'bg-[#8C8A82]'}`} aria-hidden />
                <div className="flex-1 min-w-0 text-sm">
                  <div className="font-semibold">{voice === 'connecting' ? 'Connecting…' : assistantTalking ? 'Assistant is speaking' : 'Listening… speak any time'}</div>
                  {voice === 'live' && <div className="text-[11px] text-[#5E5D57]">{mm}:{ss} left · you can interrupt</div>}
                </div>
                <button type="button" onClick={() => stopVoice()} className="inline-flex items-center gap-1.5 rounded-full bg-red-700 text-white px-3.5 h-9 text-sm font-semibold hover:bg-red-800">
                  <PhoneOff className="h-4 w-4" aria-hidden /> End
                </button>
              </div>
            </div>
          ) : (
            <form
              className="border-t border-[#CBC8BE] px-3 py-3 bg-[#E5E3DC]"
              onSubmit={(e) => { e.preventDefault(); void send(input); }}
            >
              {voiceNote && <p className="text-[11px] text-[#5E5D57] mb-2" role="status">{voiceNote}</p>}
              <div className="flex items-end gap-2">
                <label htmlFor="site-chat-input" className="sr-only">Your question</label>
                <textarea
                  id="site-chat-input"
                  ref={inputRef}
                  rows={1}
                  value={input}
                  maxLength={config.maxMessageChars}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(input); } }}
                  placeholder="Ask about plans, features, setup…"
                  className="flex-1 resize-none max-h-28 rounded-xl border border-[#CBC8BE] bg-[#EBE9E2] px-3 py-2.5 text-sm focus:outline-none focus:border-[#121212]"
                />
                {config.voiceEnabled && (
                  <button type="button" onClick={() => void startVoice()} aria-label="Talk to the assistant" title="Talk (voice)" className="h-10 w-10 shrink-0 inline-flex items-center justify-center rounded-xl border border-[#CBC8BE] bg-[#EBE9E2] hover:bg-[#DFDCD4]">
                    <Mic className="h-5 w-5" aria-hidden />
                  </button>
                )}
                <button type="submit" disabled={busy || !input.trim()} aria-label="Send" className="h-10 w-10 shrink-0 inline-flex items-center justify-center rounded-xl bg-[#121212] text-[#EBE9E2] disabled:opacity-40">
                  <Send className="h-4.5 w-4.5" aria-hidden />
                </button>
              </div>
              <p className="mt-2 text-[10.5px] leading-snug text-[#5E5D57]">
                Please don't share sensitive personal details. Chats are processed by AI to answer you and are not stored by us.{' '}
                <a href="/privacy" onClick={(e) => { e.preventDefault(); navigate('/privacy'); }} className="underline">Privacy</a>
              </p>
            </form>
          )}
        </div>
      )}
    </>
  );
}

function LeadForm({ config, prefill, conversationId, channel, onDone }: { config: ChatConfig; prefill: LeadPrefill; conversationId: string; channel: 'chat' | 'voice'; onDone: () => void }) {
  const [form, setForm] = useState({
    name: prefill.name || '',
    phone: '',
    email: '',
    company: prefill.company || '',
    message: prefill.need || '',
    preferredTime: prefill.preferredTime || '',
  });
  const [consent, setConsent] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.phone.trim() && !form.email.trim()) {
      setError('Please give a phone number or an email address.');
      return;
    }
    setSending(true);
    try {
      await api('/leads', {
        method: 'POST',
        body: JSON.stringify({ ...form, consent, consentVersion: config.consent.version, channel, conversationId }),
      });
      setDone(true);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  };

  if (done) {
    return (
      <div className="rounded-2xl border border-[#CBC8BE] bg-white/70 p-4 text-sm" data-testid="site-chat-lead-done">
        <div className="flex items-center gap-2 font-semibold"><CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden /> Thanks, we've got your details.</div>
        <p className="mt-1 text-[#5E5D57]">Our team will contact you soon.</p>
        <button type="button" onClick={onDone} className="mt-3 text-xs underline">Back to chat</button>
      </div>
    );
  }

  const field = 'w-full rounded-lg border border-[#CBC8BE] bg-[#EBE9E2] px-3 py-2 text-sm focus:outline-none focus:border-[#121212]';
  return (
    <form onSubmit={submit} className="rounded-2xl border border-[#CBC8BE] bg-white/70 p-4 space-y-2.5" data-testid="site-chat-lead-form" aria-label="Contact details">
      <div className="text-sm font-semibold">Book your free demo</div>
      <p className="text-[11.5px] text-[#5E5D57] -mt-1">{prefill.name || prefill.need ? "I've filled in what you told me. Add your phone or email and tick the box." : "Leave your details and we'll reach out."}</p>
      <input aria-label="Name" required maxLength={120} placeholder="Your name *" value={form.name} onChange={set('name')} className={field} autoComplete="name" />
      <input aria-label="Phone" maxLength={32} placeholder="Phone (+91…)" value={form.phone} onChange={set('phone')} className={field} autoComplete="tel" inputMode="tel" />
      <input aria-label="Email" type="email" maxLength={254} placeholder="Email" value={form.email} onChange={set('email')} className={field} autoComplete="email" />
      <input aria-label="Company" maxLength={160} placeholder="Company (optional)" value={form.company} onChange={set('company')} className={field} autoComplete="organization" />
      <textarea aria-label="What do you need?" maxLength={1000} rows={2} placeholder="What do you need? (optional)" value={form.message} onChange={set('message')} className={`${field} resize-none`} />
      <input aria-label="Best time to call" maxLength={120} placeholder="Best time to call (optional, e.g. 9 am to 12 noon)" value={form.preferredTime} onChange={set('preferredTime')} className={field} />
      <label className="flex items-start gap-2 text-[11.5px] leading-snug text-[#3E3D39]">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#121212]" required aria-label="I agree to be contacted" />
        <span>{config.consent.text}</span>
      </label>
      {error && <div role="alert" className="text-xs text-red-700">{error}</div>}
      <div className="flex items-center gap-3 pt-1">
        <button type="submit" disabled={sending || !consent} className="rounded-xl bg-[#121212] text-[#EBE9E2] px-4 h-9 text-sm font-semibold disabled:opacity-40">
          {sending ? 'Sending…' : 'Send details'}
        </button>
        <button type="button" onClick={onDone} className="text-xs underline">Not now</button>
      </div>
    </form>
  );
}
