import { VOICE_CATALOG, normalizeVoiceName } from "../../data/voices";
import { formatDateTime, formatTime } from '../../lib/dateFormat';
import { DIRECTION_TEXTS, DIRECTION_HEADER, HANDBOOK_HEADER, stripGeneratedPromptBlocks } from './promptBlocks';
import { TransferCallFields, AgentTransferFields, WhatsAppFields, transferNumberProblem, type WhatsAppVariableSetting } from './RoutingFunctionFields';
import { useState, useEffect, useRef, useMemo, lazy, Suspense } from 'react';
import { MicStream, PcmPlayer, whenPlaybackDone } from '../../lib/voiceAudio';
import { HelpMark } from '../common/HelpMark';
import { CONVERSATION_STYLE_OPTIONS, normalizeConversationStyle, type ConversationStyleId } from '../../lib/conversationStyles';
import { PaidPlanNotice } from '../common/PaidPlanNotice';
import { showErrorDialog, confirmDialog, notify } from '../../lib/systemDialog';
import { sandboxErrorText, sandboxCloseText, freeTestLeftText } from '../../lib/sandboxMessages';

/** U7 "Call me": the real-call dialog, loaded only when opened. */
const RealCallModal = lazy(() => import('../calls/RealCallModal').then((m) => ({ default: m.RealCallModal })));

const SAVED_AGENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "just now", "4 min ago", "2 h ago", then the date: for the editor footer (U7). */
function savedAgo(ts: number, now: number): string {
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  return `on ${formatDateTime(new Date(ts), { day: 'numeric', month: 'short', showZone: false })}`;
}

/** 40 ms of 16 kHz audio per message to the voice model (was 8 ms fragments). */
const TEST_CALL_CHUNK_SAMPLES = 640;
import {
  ArrowLeft,
  Volume2,
  Sparkles,
  BookOpen,
  Clock,
  Copy,
  ChevronRight,
  ChevronDown,
  Play,
  Pause,
  Wrench,
  FileText,
  Sliders,
  PhoneCall,
  PhoneOff,
  Shield,
  Globe,
  Plus,
  Trash2,
  Check,
  X,
  Send,
  MoreHorizontal,
  HelpCircle,
  Download,
  Mic,
  Radio,
  Pencil,
  AlertTriangle,
  AlertCircle,
  ShieldCheck,
  Wand2,
  CheckCircle2,
  Calendar,
  MessageCircle,
  PhoneForwarded,
  Phone,
} from 'lucide-react';
import {
  apiClient,
  getSandboxTestWsUrl,
  getValidAuthToken,
  DEFAULT_AGENT_ID,
  testAgentPrompt,
  exportAgentAsJson,
  fetchKBList,
  assignKBAgent,
  unassignKBAgent,
  fetchPlaybooks,
  generatePromptFromCoach,
  enhancePromptWithCoach,
  type PromptCoachEnhanceResult,
  runTestLabSimulation,
  listTestLabRuns,
  getTestLabRun,
  type TestLabRun,
  type TestLabRunSummary,
  type TestLabPersona,
  type ApiAgent,
  type ApiKnowledgeBase,
  type PlaybookTemplate,
} from '../../api';

/** The 30 Gemini voices (data/voices.ts, same list as the server). */
export const GEMINI_VOICES = VOICE_CATALOG.map((v) => ({ name: v.name, desc: `${v.name} (${v.gender} • ${v.style})` }));

export const RECOMMENDED_VOICES_BY_LANG: Record<string, string[]> = {
  auto: ['Puck', 'Kore', 'Aoede', 'Charon'],
  en: ['Puck', 'Kore', 'Aoede', 'Charon', 'Fenrir'],
  hi: ['Puck', 'Kore', 'Aoede', 'Charon'],
  bn: ['Kore', 'Puck', 'Aoede'],
  kn: ['Kore', 'Puck'],
  ml: ['Kore', 'Puck'],
  gu: ['Kore', 'Puck'],
  ta: ['Kore', 'Puck'],
  zh: ['Kore', 'Puck', 'Aoede'],
  ar: ['Kore', 'Puck', 'Charon'],
};

export const LANGUAGE_OPTIONS = [
  { code: 'auto', label: 'Automatic / Multilingual' },
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'kn', label: 'Kannada' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'ta', label: 'Tamil' },
];

/**
 * How long the caller must be silent before the agent answers. Every millisecond here is added to
 * each reply; 600 ms (the old default) used most of the 1-second reply budget before the AI even started.
 */
/** Pause that ends the caller's turn (server: 500 ms default, 400 ms floor; 2026-12-06 report). */
export const DEFAULT_RESPONSIVENESS_MS = 500;
const clampResponsiveness = (v: unknown) => Math.max(400, Math.min(1500, typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_RESPONSIVENESS_MS));

export const HANDBOOK_PRESETS = [
  {
    id: 'ai_disclosure',
    label: 'AI Disclosure',
    defaultOn: true,
    instruction: "If asked whether you are an AI, respond honestly, e.g. 'Yes — I'm an AI assistant here to help.'",
  },
  {
    id: 'restrict_kb',
    label: 'Restrict to Knowledge Base',
    defaultOn: false,
    instruction: "Only answer using information in your prompt and knowledge base. If you don't know, say so rather than guessing, and offer to connect the caller to someone who can help.",
  },
  {
    id: 'speech_norm',
    label: 'Speech Normalization',
    defaultOn: false,
    instruction: "Read numbers, currency, dates, and times in natural spoken form, e.g. 'seventy dollars and eighty-four cents' rather than '$70.84'.",
  },
  {
    id: 'echo_verify',
    label: 'Echo Verification',
    defaultOn: false,
    instruction: "When the caller provides a phone number, email, or account number, repeat it back to confirm before proceeding.",
  },
  {
    id: 'filler_words',
    label: 'Natural Filler Words',
    defaultOn: false,
    instruction: "Use brief, natural filler words occasionally (e.g. 'okay', 'got it') to sound more conversational, without overusing them.",
  },
];

export function compilePromptWithHandbook(
  prompt: string,
  enabledPresets: string[] = [],
  direction: string = 'outbound'
): string {
  // Take off the previously generated blocks (only the generated lines: the customer's own text,
  // wherever it was typed, is kept) so they are never duplicated or swallowed.
  const cleanPrompt = stripPromptForEditing(prompt);
  const directionText = DIRECTION_TEXTS[direction] || '';

  const active = HANDBOOK_PRESETS.filter(p => enabledPresets.includes(p.id));
  let result = cleanPrompt;

  if (directionText) {
    result += `\n\n${DIRECTION_HEADER}\n${directionText}`;
  }

  if (active.length > 0) {
    result += `\n\n${HANDBOOK_HEADER}\n` + active.map(p => `- ${p.instruction}`).join('\n');
  }

  return result;
}

/** The customer's own instructions, without the generated direction/handbook blocks. */
export function stripPromptForEditing(prompt: string | null | undefined): string {
  return stripGeneratedPromptBlocks(prompt, HANDBOOK_PRESETS.map((p) => p.instruction));
}

const normalizeLangCode = (code?: string): string => {
  if (!code) return 'auto';
  const map: Record<string, string> = {
    'English (US)': 'en',
    'English (UK)': 'en',
    'English': 'en',
    'Hindi': 'hi',
    'Hindi (India)': 'hi',
    'Bengali': 'bn',
    'Kannada': 'kn',
    'Malayalam': 'ml',
    'Gujarati': 'gu',
    'Tamil': 'ta',
    'Spanish': 'en',
  };
  return map[code] || (['auto', 'en', 'hi', 'bn', 'kn', 'ml', 'gu', 'ta', 'zh', 'ar'].includes(code) ? code : 'auto');
};

export interface AgentFunction {
  id: string;
  name: string;
  description: string;
  type: 'custom_api' | 'end_call' | 'transfer_call' | 'send_sms' | 'send_whatsapp' | 'check_calendar' | 'book_calendar' | 'press_digit' | 'agent_transfer';
  url?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: string;
  parameters?: Record<string, any>;
  targetNumber?: string;
  /** Transfer to a person: what the caller hears if nobody answers. */
  fallbackMessage?: string;
  /** Old SMS text (kept when an SMS step became a WhatsApp step). */
  messageTemplate?: string;
  calendarId?: string;
  digits?: string;
  targetAgentId?: string;
  whatsappTemplate?: string;
  whatsappLanguage?: string;
  whatsappVariables?: WhatsAppVariableSetting[];
}

/** SMS never worked and is replaced by WhatsApp: an old SMS step becomes a WhatsApp step (text kept). */
export function upgradeLegacyFunction(fn: AgentFunction): AgentFunction {
  return fn && fn.type === 'send_sms' ? { ...fn, type: 'send_whatsapp', whatsappTemplate: fn.whatsappTemplate || '', whatsappVariables: fn.whatsappVariables || [] } : fn;
}

export interface PostCallExtractionField {
  id: string;
  name: string;
  type: 'string' | 'number' | 'boolean' | 'enum';
  description: string;
  options?: string[];
}

export interface MCPServerConfig {
  id: string;
  name: string;
  url: string;
  transport: 'sse' | 'http';
  apiKey?: string;
}

interface SinglePromptStudioProps {
  initialAgent?: ApiAgent | null;
  agentName?: string;
  onSave: (agentData: Record<string, any>) => void;
  onEnsureSaved?: (agentData: Record<string, any>) => Promise<string>;
  onBack: () => void;
  onViewCallLogs?: (agentId?: string) => void;
  onDeleteAgent?: (agentId?: string) => Promise<void>;
  onDuplicateAgent?: (agent?: any) => void;
  kbList?: ApiKnowledgeBase[];
  /** From the server (profile.hasPaidPlan): webhooks and MCP work only on an active paid plan. */
  hasPaidPlan?: boolean;
  /** From the server (profile.freeTest), free plan only: the 30 free test minutes and what is left. */
  freeTest?: { totalSeconds: number; secondsLeft: number } | null;
  /** Called when a desktop test on the free test minutes ends, so the page reloads the balance. */
  onTestEnded?: () => void;
}

/** Short date-time for Test Lab runs, in the workspace timezone (audit #104). */
function formatTestLabDate(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : formatDateTime(d, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', showZone: false });
}


export default function SinglePromptStudio({
  initialAgent,
  agentName: initialAgentName = 'Single-Prompt Agent',
  onSave,
  onEnsureSaved,
  onBack,
  onViewCallLogs,
  onDeleteAgent,
  onDuplicateAgent,
  kbList: initialKbList = [],
  hasPaidPlan,
  freeTest,
  onTestEnded,
}: SinglePromptStudioProps) {
  const [currentAgentId, setCurrentAgentId] = useState<string | undefined>(initialAgent?.id);

  useEffect(() => {
    if (initialAgent?.id) {
      setCurrentAgentId(initialAgent.id);
    }
  }, [initialAgent?.id]);
  const [agentName, setAgentName] = useState(initialAgent?.name || initialAgentName);
  const [model] = useState('gemini-3.8-live');
  // An agent saved with an old voice name shows (and keeps) the voice its preview played.
  const [voice, setVoice] = useState(normalizeVoiceName(initialAgent?.systemVoice || initialAgent?.voiceName));
  const [language, setLanguage] = useState(normalizeLangCode(initialAgent?.languageMode || undefined));
  const [direction, setDirection] = useState<'outbound' | 'inbound' | 'both'>(
    initialAgent?.direction === 'inbound' || initialAgent?.direction === 'both' ? initialAgent.direction : 'outbound'
  );
  // "Auto-detect" was removed. Agents saved with it open on the industry the server was already
  // applying for them, so re-saving does not change how their live calls behave.
  const [industry, setIndustry] = useState<string>(() => {
    const allowed = ['sales', 'support', 'bfsi', 'healthcare', 'real_estate', 'recruitment', 'other'];
    let saved: unknown = initialAgent?.industry;
    if (!saved) {
      try {
        const cfg = typeof initialAgent?.agentConfig === 'string' ? JSON.parse(initialAgent.agentConfig) : initialAgent?.agentConfig;
        saved = cfg?.industry;
      } catch { /* unreadable config: fall through to the default */ }
    }
    if (typeof saved === 'string' && allowed.includes(saved)) return saved;
    const applied: unknown = (initialAgent as { detectedIndustry?: string } | null | undefined)?.detectedIndustry;
    return typeof applied === 'string' && allowed.includes(applied) ? applied : 'other';
  });

  // The editor shows only the customer's own text; the generated blocks are added back on save.
  const [systemPrompt, setSystemPrompt] = useState(
    stripPromptForEditing(initialAgent?.systemPrompt) ||
      'You are an energetic and friendly outbound sales agent for a dental clinic. Your primary goal is to engage potential new patients, inform them about the clinic\'s services, and schedule a consultation.'
  );
  const initialGreeting = useMemo(() => {
    const raw = initialAgent?.agentConfig;
    const cfg = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : (raw || {});
    if (cfg?.greeting) {
      return {
        mode: (cfg.greeting.mode === 'agent_first' ? 'agent_first' : 'user_first') as 'user_first' | 'agent_first',
        text: typeof cfg.greeting.text === 'string' ? cfg.greeting.text : '',
        silenceStartEnabled: Boolean(cfg.greeting.silenceStart?.enabled),
        silenceStartSeconds: typeof cfg.greeting.silenceStart?.seconds === 'number' ? cfg.greeting.silenceStart.seconds : 4,
      };
    }
    if (initialAgent?.firstMessage && initialAgent.firstMessage.trim()) {
      return {
        mode: 'agent_first' as const,
        text: initialAgent.firstMessage.trim(),
        silenceStartEnabled: false,
        silenceStartSeconds: 4,
      };
    }
    // New agent: the agent opens the call naturally from its prompt (empty text). The old default
    // text "Hello! Thank you for calling Claritiy Voice." was read out on outbound calls.
    return {
      mode: 'agent_first' as const,
      text: '',
      silenceStartEnabled: false,
      silenceStartSeconds: 4,
    };
  }, [initialAgent?.id, initialAgent?.agentConfig, initialAgent?.firstMessage]);

  const [welcomeMessageMode, setWelcomeMessageMode] = useState<'user_first' | 'agent_first'>(initialGreeting.mode);
  const [customWelcomeText, setCustomWelcomeText] = useState(initialGreeting.text);
  const [silenceStartEnabled, setSilenceStartEnabled] = useState(initialGreeting.silenceStartEnabled);
  const [silenceStartSeconds, setSilenceStartSeconds] = useState(initialGreeting.silenceStartSeconds);
  const [mobileStudioTab, setMobileStudioTab] = useState<'prompt' | 'settings' | 'test'>('prompt');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Reload the greeting only when the agent's stored greeting changes. The first save of a new agent
  // only gives it an id (its config here is still the template's): resetting then wiped the greeting
  // the customer had typed, and the next save stored it empty (found with U7, 2026-12-19).
  const greetingSourceRef = useRef<string | null>(null);
  useEffect(() => {
    const source = `${typeof initialAgent?.agentConfig === 'string' ? initialAgent.agentConfig : JSON.stringify(initialAgent?.agentConfig ?? null)}|${initialAgent?.firstMessage ?? ''}`;
    if (greetingSourceRef.current === source) return;
    greetingSourceRef.current = source;
    setWelcomeMessageMode(initialGreeting.mode);
    setCustomWelcomeText(initialGreeting.text);
    setSilenceStartEnabled(initialGreeting.silenceStartEnabled);
    setSilenceStartSeconds(initialGreeting.silenceStartSeconds);
  }, [initialGreeting]);

  // isDirty (U7) is computed from the whole saved payload, below getStudioPayload.

  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const audioPreviewRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      if (audioPreviewRef.current) {
        audioPreviewRef.current.pause();
        audioPreviewRef.current = null;
      }
    };
  }, []);

  const toggleVoicePreview = () => {
    if (isPlayingPreview && audioPreviewRef.current) {
      audioPreviewRef.current.pause();
      audioPreviewRef.current.currentTime = 0;
      setIsPlayingPreview(false);
      return;
    }
    if (audioPreviewRef.current) {
      audioPreviewRef.current.pause();
    }
    const cleanVoice = voice.toLowerCase();
    const cleanLang = (language || 'en').toLowerCase();
    const primarySrc = `/previews/${cleanVoice}_${cleanLang}.wav`;
    const fallbackSrc = `/previews/${cleanVoice}.wav`;

    const audio = new Audio(primarySrc);
    audioPreviewRef.current = audio;
    setIsPlayingPreview(true);
    audio.onended = () => setIsPlayingPreview(false);
    audio.onerror = () => {
      if (audio.src.endsWith(primarySrc)) {
        audio.src = fallbackSrc;
        audio.play().catch(() => setIsPlayingPreview(false));
      } else {
        setIsPlayingPreview(false);
      }
    };
    audio.play().catch(() => setIsPlayingPreview(false));
  };

  const [handbookPresets, setHandbookPresets] = useState<string[]>(
    initialAgent?.agentConfig && Array.isArray((initialAgent.agentConfig as any).handbookPresets)
      ? (initialAgent.agentConfig as any).handbookPresets
      : ['ai_disclosure']
  );

  // ── Accordion 1: Functions State & Modal Controls ──────────────────────────
  const [functions, setFunctions] = useState<AgentFunction[]>(() => {
    const rawCfg = initialAgent?.agentConfig;
    if (!rawCfg) return [];
    const parsed = typeof rawCfg === 'string' ? (() => { try { return JSON.parse(rawCfg); } catch { return {}; } })() : rawCfg;
    return Array.isArray(parsed?.functions) ? parsed.functions.map(upgradeLegacyFunction) : [];
  });

  const [isFunctionModalOpen, setIsFunctionModalOpen] = useState(false);
  const [editingFunction, setEditingFunction] = useState<AgentFunction | null>(null);

  const [fnName, setFnName] = useState('');
  const [fnDesc, setFnDesc] = useState('');
  const [fnType, setFnType] = useState<AgentFunction['type']>('custom_api');
  const [fnUrl, setFnUrl] = useState('');
  const [fnMethod, setFnMethod] = useState<'GET' | 'POST' | 'PUT' | 'DELETE'>('POST');
  const [fnHeaders, setFnHeaders] = useState('{\n  "Content-Type": "application/json"\n}');
  const [fnParamsJson, setFnParamsJson] = useState('{\n  "type": "OBJECT",\n  "properties": {\n    "query": {\n      "type": "STRING",\n      "description": "User search query"\n    }\n  },\n  "required": ["query"]\n}');
  const [fnTargetNumber, setFnTargetNumber] = useState('');
  const [fnMessageTemplate, setFnMessageTemplate] = useState('Thank you for calling. Here is your info: https://example.com');
  const [fnCalendarId, setFnCalendarId] = useState('primary');
  const [fnDigits, setFnDigits] = useState('1');
  const [fnTargetAgentId, setFnTargetAgentId] = useState('');
  const [fnFallbackMessage, setFnFallbackMessage] = useState('');
  const [fnWaTemplate, setFnWaTemplate] = useState('');
  const [fnWaLanguage, setFnWaLanguage] = useState('');
  const [fnWaVariables, setFnWaVariables] = useState<WhatsAppVariableSetting[]>([]);
  const [fnFormError, setFnFormError] = useState<string | null>(null);

  // Quick-add presets (2026-12-06 report: "I can't find WhatsApp in the prompt editor"; it was only
  // an option inside Add Function's type list). Name and description are starting points to edit.
  const FUNCTION_PRESETS: Partial<Record<AgentFunction['type'], { name: string; description: string }>> = {
    send_whatsapp: { name: 'send_details_on_whatsapp', description: 'The caller wants the details (address, prices, booking confirmation) on WhatsApp.' },
    transfer_call: { name: 'transfer_to_team', description: 'The caller asks for a person, or needs something the agent cannot handle.' },
  };

  const openAddFunctionModal = (type: AgentFunction['type'] = 'custom_api') => {
    const preset = FUNCTION_PRESETS[type];
    setEditingFunction(null);
    setFnName(preset?.name || '');
    setFnDesc(preset?.description || '');
    setFnType(type);
    setFnUrl('');
    setFnMethod('POST');
    setFnHeaders('{\n  "Content-Type": "application/json"\n}');
    setFnParamsJson('{\n  "type": "OBJECT",\n  "properties": {\n    "query": {\n      "type": "STRING",\n      "description": "User search query"\n    }\n  },\n  "required": ["query"]\n}');
    setFnTargetNumber('');
    setFnMessageTemplate('');
    setFnCalendarId('primary');
    setFnDigits('1');
    setFnTargetAgentId('');
    setFnFallbackMessage('');
    setFnWaTemplate('');
    setFnWaLanguage('');
    setFnWaVariables([]);
    setFnFormError(null);
    setIsFunctionModalOpen(true);
  };

  const openEditFunctionModal = (fn: AgentFunction) => {
    setEditingFunction(fn);
    setFnName(fn.name);
    setFnDesc(fn.description);
    setFnType(fn.type);
    setFnUrl(fn.url || '');
    setFnMethod(fn.method || 'POST');
    setFnHeaders(fn.headers || '{\n  "Content-Type": "application/json"\n}');
    setFnParamsJson(fn.parameters ? JSON.stringify(fn.parameters, null, 2) : '{\n  "type": "OBJECT",\n  "properties": {}\n}');
    setFnTargetNumber(fn.targetNumber || '');
    setFnMessageTemplate(fn.messageTemplate || '');
    setFnCalendarId(fn.calendarId || 'primary');
    setFnDigits(fn.digits || '1');
    setFnTargetAgentId(fn.targetAgentId || '');
    setFnFallbackMessage(fn.fallbackMessage || '');
    setFnWaTemplate(fn.whatsappTemplate || '');
    setFnWaLanguage(fn.whatsappLanguage || '');
    setFnWaVariables(Array.isArray(fn.whatsappVariables) ? fn.whatsappVariables : []);
    setFnFormError(null);
    setIsFunctionModalOpen(true);
  };

  const handleSaveFunction = () => {
    if (!fnName.trim()) {
      setFnFormError('Function name is required.');
      return;
    }
    const cleanedName = fnName.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^[^a-z_]+/, '').slice(0, 64);
    if (!cleanedName) {
      setFnFormError('Valid function name (alphanumeric & underscore) is required.');
      return;
    }
    // Same rules as the server (runtime/agentTools.ts): a function may not reuse a built-in tool
    // name, and names must be unique, otherwise it would be skipped on live calls.
    const BUILT_IN_TOOL_NAMES = ['hang_up', 'end_call', 'transfer_call', 'send_sms', 'send_whatsapp', 'book_follow_up_call', 'get_available_slots', 'book_appointment', 'reschedule_appointment', 'cancel_appointment', 'check_availability', 'check_calendar_availability', 'schedule_event', 'lookup_knowledge_base', 'query_knowledge_base', 'search_knowledge_base', 'press_digit', 'agent_transfer', 'execute_inline_code'];
    if (fnType === 'custom_api' && (BUILT_IN_TOOL_NAMES.includes(cleanedName) || cleanedName.startsWith('code_'))) {
      setFnFormError(`"${cleanedName}" is a built-in tool name. Choose a different name.`);
      return;
    }
    if (functions.some((f) => f.name === cleanedName && f.id !== editingFunction?.id)) {
      setFnFormError(`A function named "${cleanedName}" already exists.`);
      return;
    }
    if (!fnDesc.trim()) {
      setFnFormError(fnType === 'transfer_call' || fnType === 'agent_transfer' || fnType === 'send_whatsapp'
        ? 'Describe when the agent should use this (for example: "The caller asks for a person or a refund").'
        : 'Function description for LLM is required.');
      return;
    }
    if (fnType === 'transfer_call') {
      const problem = transferNumberProblem(fnTargetNumber);
      if (problem) { setFnFormError(problem); return; }
    }
    if (fnType === 'agent_transfer' && !fnTargetAgentId.trim()) {
      setFnFormError('Choose the agent to hand the call to.');
      return;
    }

    let parsedParameters: Record<string, any> | undefined = undefined;
    if (fnType === 'custom_api') {
      if (!fnUrl.trim()) {
        setFnFormError('URL is required for Custom API functions.');
        return;
      }
      if (!/^https?:\/\/[^\s]+$/i.test(fnUrl.trim())) {
        setFnFormError('The URL must start with https:// (or http://).');
        return;
      }
      if (fnHeaders.trim()) {
        try {
          const h = JSON.parse(fnHeaders);
          if (!h || typeof h !== 'object' || Array.isArray(h)) throw new Error('not an object');
        } catch {
          setFnFormError('Headers must be a JSON object, for example {"Authorization": "Bearer ..."}.');
          return;
        }
      }
      try {
        parsedParameters = JSON.parse(fnParamsJson);
      } catch {
        setFnFormError('Invalid JSON schema format in parameters.');
        return;
      }
    }

    const updatedFn: AgentFunction = {
      id: editingFunction?.id || `fn-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      name: cleanedName,
      description: fnDesc.trim(),
      type: fnType,
      ...(fnType === 'custom_api' && {
        url: fnUrl.trim(),
        method: fnMethod,
        headers: fnHeaders,
        parameters: parsedParameters,
      }),
      ...(fnType === 'transfer_call' && { targetNumber: fnTargetNumber.trim(), ...(fnFallbackMessage.trim() ? { fallbackMessage: fnFallbackMessage.trim().slice(0, 300) } : {}) }),
      ...(fnType === 'send_whatsapp' && {
        whatsappTemplate: fnWaTemplate,
        whatsappLanguage: fnWaLanguage,
        whatsappVariables: fnWaVariables.map((v) => ({ ...(v.description?.trim() ? { description: v.description.trim() } : {}), ...(v.fixedValue?.trim() ? { fixedValue: v.fixedValue.trim() } : {}) })),
        ...(fnMessageTemplate.trim() ? { messageTemplate: fnMessageTemplate.trim() } : {}),
      }),
      ...((fnType === 'check_calendar' || fnType === 'book_calendar') && { calendarId: fnCalendarId.trim() }),
      ...(fnType === 'press_digit' && { digits: fnDigits.trim() }),
      ...(fnType === 'agent_transfer' && { targetAgentId: fnTargetAgentId.trim() }),
    };

    setFunctions((prev) => {
      const idx = prev.findIndex((f) => f.id === updatedFn.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = updatedFn;
        return next;
      }
      return [...prev, updatedFn];
    });

    setIsFunctionModalOpen(false);
  };

  const handleDeleteFunction = (id: string) => {
    setFunctions((prev) => prev.filter((f) => f.id !== id));
  };

  const [accordionState, setAccordionState] = useState<Record<string, boolean>>({
    intelligence: false,
    functions: false,
    kb: false,
    scheduling: false,
    speech: false,
    transcription: false,
    callSettings: false,
    postCall: false,
    security: false,
    webhooks: false,
    mcps: false,
  });

  const [schedulingRule, setSchedulingRule] = useState<{
    timeZone: string;
    workingDays: number[];
    workingHours: { start: string; end: string };
    appointmentMinutes: number;
    bufferBeforeAfterMinutes: number;
    minNoticeMinutes: number;
    maxDaysAhead: number;
    maxBookingsPerDay: number;
    addMeetLink: boolean;
    instructions: string;
  }>({
    timeZone: 'Asia/Kolkata',
    workingDays: [1, 2, 3, 4, 5],
    workingHours: { start: '09:00', end: '17:00' },
    appointmentMinutes: 30,
    bufferBeforeAfterMinutes: 10,
    minNoticeMinutes: 120,
    maxDaysAhead: 30,
    maxBookingsPerDay: 8,
    addMeetLink: false,
    instructions: '',
  });
  const [isSavingScheduling, setIsSavingScheduling] = useState(false);
  const [isParsingInstructions, setIsParsingInstructions] = useState(false);
  const [schedulingPreviewSlots, setSchedulingPreviewSlots] = useState<any[] | null>(null);
  const [isPreviewingSlots, setIsPreviewingSlots] = useState(false);

  useEffect(() => {
    if (currentAgentId) {
      apiClient.get(`/api/v2/calendar/rules/${currentAgentId}`).then((res) => {
        // apiClient wraps the body as { success, data: body } and the body is { rule }.
        const r = (res.data?.data as any)?.rule;
        if (r) {
          setSchedulingRule({
            timeZone: r.timeZone || 'Asia/Kolkata',
            workingDays: Array.isArray(r.workingDays) ? r.workingDays : [1, 2, 3, 4, 5],
            workingHours: r.workingHours || { start: '09:00', end: '17:00' },
            appointmentMinutes: r.appointmentMinutes || 30,
            bufferBeforeAfterMinutes: r.bufferBeforeAfterMinutes ?? 10,
            minNoticeMinutes: r.minNoticeMinutes ?? 120,
            maxDaysAhead: r.maxDaysAhead || 30,
            maxBookingsPerDay: r.maxBookingsPerDay || 8,
            addMeetLink: Boolean(r.addMeetLink),
            instructions: r.instructions || '',
          });
        }
      }).catch(() => {});
    }
  }, [currentAgentId]);

  const handleSaveSchedulingRule = async () => {
    if (!currentAgentId) return;
    try {
      setIsSavingScheduling(true);
      await apiClient.post(`/api/v2/calendar/rules/${currentAgentId}`, schedulingRule);
      notify('Scheduling rules saved.');
    } catch (err) {
      showErrorDialog(err, 'save the scheduling rules');
    } finally {
      setIsSavingScheduling(false);
    }
  };

  const handleParseInstructions = async () => {
    if (!currentAgentId || !schedulingRule.instructions) return;
    try {
      setIsParsingInstructions(true);
      const res = await apiClient.post(`/api/v2/calendar/rules/${currentAgentId}/parse-instructions`, {
        instructions: schedulingRule.instructions,
      });
      const parsed = (res.data?.data as any)?.parsed;
      if (parsed) {
        setSchedulingRule((prev) => ({
          ...prev,
          ...parsed,
        }));
      }
    } catch (err) {
      showErrorDialog(err, 'read your scheduling instructions');
    } finally {
      setIsParsingInstructions(false);
    }
  };

  const handleTryItSlots = async () => {
    try {
      setIsPreviewingSlots(true);
      const res = await apiClient.post('/api/v2/calendar/slots', {
        agentId: currentAgentId,
      });
      const slots = (res.data?.data as any)?.slots;
      if (Array.isArray(slots)) {
        setSchedulingPreviewSlots(slots);
      } else {
        setSchedulingPreviewSlots([]);
      }
    } catch (err) {
      showErrorDialog(err, 'preview free slots (is Google Calendar connected in Integrations?)');
    } finally {
      setIsPreviewingSlots(false);
    }
  };

  const toggleAccordion = (key: string) => {
    setAccordionState((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // ── Accordion: Intelligence & Response Style State ───────────────────────
  const initialAgentCfg = useMemo(() => {
    const raw = initialAgent?.agentConfig;
    return typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : (raw || {});
  }, [initialAgent?.agentConfig]);

  const [responseStyle, setResponseStyle] = useState<'concise' | 'balanced' | 'consultative'>(
    initialAgentCfg.responseStyle || 'balanced'
  );
  const [conversationStyle, setConversationStyle] = useState<ConversationStyleId>(
    normalizeConversationStyle(initialAgentCfg.conversationStyle)
  );
  const [intelligenceMode, setIntelligenceMode] = useState<'fast' | 'smart'>(
    initialAgentCfg.intelligenceMode || 'fast'
  );

  // ── Prompt Coach & Playbooks State ───────────────────────────────────────
  const [isCoachModalOpen, setIsCoachModalOpen] = useState(false);
  const [playbooks, setPlaybooks] = useState<PlaybookTemplate[]>([]);
  const [isLoadingPlaybooks, setIsLoadingPlaybooks] = useState(false);
  const [playbooksError, setPlaybooksError] = useState<string | null>(null);
  const [selectedPlaybookId, setSelectedPlaybookId] = useState<string>('outbound_sales');
  const [businessFacts, setBusinessFacts] = useState<Record<string, string>>({
    agentName: initialAgent?.name || initialAgentName || 'Alex',
  });
  const [touchedFields, setTouchedFields] = useState<Record<string, boolean>>({});
  const [coachGeneratedPrompt, setCoachGeneratedPrompt] = useState<string | null>(null);
  const [isGeneratingCoach, setIsGeneratingCoach] = useState(false);
  const [coachError, setCoachError] = useState<string | null>(null);

  // ── Prompt Coach: AI enhancement of the agent's own prompt ────────────────
  const [coachTab, setCoachTab] = useState<'enhance' | 'playbook'>('enhance');
  const [enhanceGoal, setEnhanceGoal] = useState('');
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [enhanceError, setEnhanceError] = useState<string | null>(null);
  const [enhanceResult, setEnhanceResult] = useState<PromptCoachEnhanceResult | null>(null);
  const [enhanceView, setEnhanceView] = useState<'result' | 'diff'>('result');

  async function handleEnhancePrompt() {
    setEnhanceError(null);
    setEnhanceResult(null);
    const text = (systemPrompt || '').trim();
    if (text.length < 20) {
      setEnhanceError('Write at least a sentence or two about what your agent should do, then press Enhance.');
      return;
    }
    if (text.length > 12000) {
      setEnhanceError(`Your prompt is ${text.length} characters; Prompt Coach can enhance up to 12,000. Shorten it and try again.`);
      return;
    }
    setIsEnhancing(true);
    try {
      const result = await enhancePromptWithCoach({
        prompt: text,
        goal: enhanceGoal.trim() || undefined,
        agentName: agentName || undefined,
        direction,
        language: language || undefined,
        industry: industry || undefined,
      });
      setEnhanceResult(result);
      setEnhanceView('result');
    } catch (err: any) {
      const msg = String(err?.message || '');
      setEnhanceError(/UNAUTHORIZED_ACCESS/.test(msg) ? 'Your session has expired. Please sign in again.' : msg || 'Prompt Coach could not enhance your prompt. Please try again.');
    } finally {
      setIsEnhancing(false);
    }
  }

  // ── Test Lab Simulation State ─────────────────────────────────────────────
  const [isTestLabRunning, setIsTestLabRunning] = useState(false);
  const [testLabRun, setTestLabRun] = useState<TestLabRun | null>(null);
  const [testLabHistory, setTestLabHistory] = useState<TestLabRunSummary[]>([]);
  const [testLabPersonas, setTestLabPersonas] = useState<TestLabPersona[]>(['hesitant', 'price_sensitive', 'angry', 'rushed', 'hinglish_speaker']);
  const [openTranscript, setOpenTranscript] = useState<string | null>(null);
  const [testLabError, setTestLabError] = useState<string | null>(null);

  const loadPlaybooks = async () => {
    try {
      setIsLoadingPlaybooks(true);
      setPlaybooksError(null);
      const list = await fetchPlaybooks();
      setPlaybooks(list);
      if (list.length > 0 && !selectedPlaybookId) {
        setSelectedPlaybookId(list[0].id);
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to load playbook templates. Please check your connection and try again.';
      setPlaybooksError(msg);
    } finally {
      setIsLoadingPlaybooks(false);
    }
  };

  useEffect(() => {
    loadPlaybooks();
  }, []);

  const activePlaybook = useMemo(() => {
    return playbooks.find((p) => p.id === selectedPlaybookId) || playbooks[0] || null;
  }, [playbooks, selectedPlaybookId]);

  const fieldValidationErrors = useMemo(() => {
    const errors: Record<string, string> = {};
    if (!activePlaybook || !activePlaybook.requiredFields) return errors;

    for (const f of activePlaybook.requiredFields) {
      const val = (businessFacts[f.key] || '').trim();
      if (f.required && !val) {
        errors[f.key] = `${f.label} is required.`;
      } else if (f.maxLength && val.length > f.maxLength) {
        errors[f.key] = `Maximum ${f.maxLength} characters allowed.`;
      }
    }
    return errors;
  }, [activePlaybook, businessFacts]);

  const isFormValid = Object.keys(fieldValidationErrors).length === 0;

  async function handleGenerateFromCoach() {
    setCoachError(null);
    if (!isFormValid) {
      // Mark all required fields as touched to trigger inline errors
      const newTouched: Record<string, boolean> = {};
      activePlaybook?.requiredFields?.forEach(f => {
        newTouched[f.key] = true;
      });
      setTouchedFields(prev => ({ ...prev, ...newTouched }));
      return;
    }

    try {
      setIsGeneratingCoach(true);
      const res = await generatePromptFromCoach(selectedPlaybookId, businessFacts);
      if (!res.generatedPrompt) {
        throw new Error('Server returned an empty prompt.');
      }
      setCoachGeneratedPrompt(res.generatedPrompt);
      if (res.recommendedStyle) {
        setResponseStyle(res.recommendedStyle);
      }
    } catch (err: any) {
      setCoachError(err?.message || 'Failed to generate prompt from coach.');
    } finally {
      setIsGeneratingCoach(false);
    }
  }

  async function refreshTestLabHistory(agentId: string) {
    try {
      setTestLabHistory(await listTestLabRuns(agentId));
    } catch {
      setTestLabHistory([]);
    }
  }

  async function handleRunTestLab() {
    if (!currentAgentId) {
      setTestLabError('Save the agent first. Test Lab tests the saved version of your prompt.');
      return;
    }
    if (testLabPersonas.length === 0) {
      setTestLabError('Choose at least one caller type to test.');
      return;
    }
    try {
      setIsTestLabRunning(true);
      setTestLabError(null);
      const run = await runTestLabSimulation(currentAgentId, testLabPersonas);
      setTestLabRun(run);
      setOpenTranscript(null);
      refreshTestLabHistory(currentAgentId);
    } catch (err: any) {
      const msg = String(err?.message || '');
      setTestLabError(/UNAUTHORIZED_ACCESS/.test(msg) ? 'Your session has expired. Please sign in again.' : msg || 'Test Lab could not finish. Please try again.');
    } finally {
      setIsTestLabRunning(false);
    }
  }

  async function handleOpenTestLabRun(runId: string) {
    if (!currentAgentId) return;
    try {
      setTestLabError(null);
      setTestLabRun(await getTestLabRun(currentAgentId, runId));
      setOpenTranscript(null);
    } catch (err: any) {
      setTestLabError(String(err?.message || 'Could not open that run.'));
    }
  }


  // ── Accordion 2: Knowledge Base State & Assign Handlers ──────────────────
  const [kbList, setKbList] = useState<ApiKnowledgeBase[]>(initialKbList);
  const [isLoadingKb, setIsLoadingKb] = useState(false);

  useEffect(() => {
    async function loadKBs() {
      try {
        setIsLoadingKb(true);
        const fetched = await fetchKBList();
        setKbList(fetched);
      } catch (err) {
        console.error('Failed to load KB list:', err);
      } finally {
        setIsLoadingKb(false);
      }
    }
    // Load once when the editor opens (so the "Knowledge Base (n)" badge is right before the section
    // is expanded), and refresh whenever the section is opened.
    if (accordionState.kb || kbList.length === 0) {
      loadKBs();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accordionState.kb]);

  const toggleKbAssignment = async (kb: ApiKnowledgeBase) => {
    const isAssigned = (kb.agentIds && currentAgentId && kb.agentIds.includes(currentAgentId)) || (kb.agentId === currentAgentId);

    setKbList((prev) =>
      prev.map((item) => {
        if (item.id !== kb.id) return item;
        const currentIds = item.agentIds || (item.agentId ? [item.agentId] : []);
        const nextIds = isAssigned
          ? currentIds.filter((id) => id !== currentAgentId)
          : currentAgentId
          ? [...currentIds, currentAgentId]
          : currentIds;
        return {
          ...item,
          agentId: isAssigned ? '' : (currentAgentId || ''),
          agentIds: nextIds,
        };
      })
    );

    if (currentAgentId) {
      try {
        if (isAssigned) {
          await unassignKBAgent(kb.id, currentAgentId);
        } else {
          await assignKBAgent(kb.id, currentAgentId);
        }
      } catch (err) {
        console.error('Failed to toggle KB assignment:', err);
        const fresh = await fetchKBList();
        setKbList(fresh);
      }
    }
  };

  // ── Accordion 3: Speech Settings State ─────────────────────────────────────
  const initialSpeech = (() => {
    const raw = initialAgent?.agentConfig;
    const cfg = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : (raw || {});
    return cfg.speechSettings || {};
  })();

  const [speechSpeed, setSpeechSpeed] = useState<number>(initialSpeech.speed ?? 1.0);
  const [responsivenessMs, setResponsivenessMs] = useState<number>(clampResponsiveness(initialSpeech.responsivenessMs));
  const [interruptionSensitivity, setInterruptionSensitivity] = useState<'HIGH' | 'LOW'>(initialSpeech.interruptionSensitivity === 'HIGH' ? 'HIGH' : 'LOW');
  const [backchannelingEnabled, setBackchannelingEnabled] = useState<boolean>(initialSpeech.backchanneling ?? false);
  const [speechVolume, setSpeechVolume] = useState<number>(initialSpeech.volume ?? 1.0);

  // ── Accordion 4: Realtime Transcription Settings State ─────────────────────
  const initialTranscription = (() => {
    const raw = initialAgent?.agentConfig;
    const cfg = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : (raw || {});
    return cfg.transcriptionSettings || {};
  })();

  const [boostedKeywords, setBoostedKeywords] = useState<string>(
    Array.isArray(initialTranscription.boostedKeywords)
      ? initialTranscription.boostedKeywords.join(', ')
      : typeof initialTranscription.boostedKeywords === 'string'
      ? initialTranscription.boostedKeywords
      : ''
  );
  // ── Accordion 5: Call Settings State ─────────────────────────────────────
  const initialCallSettings = (() => {
    const raw = initialAgent?.agentConfig;
    const cfg = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : (raw || {});
    return cfg.callSettings || {};
  })();

  const [endCallToolEnabled, setEndCallToolEnabled] = useState<boolean>(initialCallSettings.endCallToolEnabled !== undefined ? Boolean(initialCallSettings.endCallToolEnabled) : true);
  const [endOnGoodbyeEnabled, setEndOnGoodbyeEnabled] = useState<boolean>(initialCallSettings.endOnGoodbyeEnabled !== undefined ? Boolean(initialCallSettings.endOnGoodbyeEnabled) : true);
  const [closingMessage, setClosingMessage] = useState<string>(
    initialCallSettings.closingMessage || 'Thank you for your time. Have a wonderful day!'
  );
  const [recordingEnabled, setRecordingEnabled] = useState<boolean>(Boolean(initialCallSettings.recordingEnabled));
  const [recordingNotice, setRecordingNotice] = useState<string>(initialCallSettings.recordingNotice || '');
  const [endOnSilenceEnabled, setEndOnSilenceEnabled] = useState<boolean>(initialCallSettings.endCallOnSilenceSeconds ? true : false);
  const [endCallSilenceSec, setEndCallSilenceSec] = useState<number>(initialCallSettings.endCallOnSilenceSeconds || 30);
  const [maxCallDurationMins, setMaxCallDurationMins] = useState<number>(initialCallSettings.maxDurationSeconds ? Math.round(initialCallSettings.maxDurationSeconds / 60) : 15);
  const [voicemailEnabled, setVoicemailEnabled] = useState<boolean>(initialCallSettings.voicemailDetection?.enabled ?? false);
  const [voicemailAction, setVoicemailAction] = useState<'hangup' | 'leave_message' | 'ignore'>(initialCallSettings.voicemailDetection?.action || 'hangup');
  const [optOutKeywords, setOptOutKeywords] = useState<string>(
    Array.isArray(initialCallSettings.optOutKeywords)
      ? initialCallSettings.optOutKeywords.join(', ')
      : typeof initialCallSettings.optOutKeywords === 'string'
      ? initialCallSettings.optOutKeywords
      : 'stop, unsubscribe, do not call, remove me'
  );

  // ── Accordion 6: Post-Call Data Extraction State ───────────────────────────
  const initialPostCall = (() => {
    const raw = initialAgent?.agentConfig;
    const cfg = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : (raw || {});
    return cfg.postCallAnalysis || {};
  })();

  const [summaryPrompt, setSummaryPrompt] = useState<string>(
    initialPostCall.summaryPrompt || 'Concise two-sentence summary of the call conversation.'
  );
  const [postCallFields, setPostCallFields] = useState<PostCallExtractionField[]>(
    Array.isArray(initialPostCall.fields) ? initialPostCall.fields : []
  );

  const [isFieldModalOpen, setIsFieldModalOpen] = useState(false);
  const [editingFieldId, setEditingFieldId] = useState<string | null>(null);
  const [fieldName, setFieldName] = useState('');
  const [fieldType, setFieldType] = useState<'string' | 'number' | 'boolean' | 'enum'>('string');
  const [fieldDesc, setFieldDesc] = useState('');
  const [fieldOptions, setFieldOptions] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);

  const openAddFieldModal = () => {
    setEditingFieldId(null);
    setFieldName('');
    setFieldType('string');
    setFieldDesc('');
    setFieldOptions('');
    setFieldError(null);
    setIsFieldModalOpen(true);
  };

  const openEditFieldModal = (field: PostCallExtractionField) => {
    setEditingFieldId(field.id);
    setFieldName(field.name);
    setFieldType(field.type);
    setFieldDesc(field.description);
    setFieldOptions(field.options ? field.options.join(', ') : '');
    setFieldError(null);
    setIsFieldModalOpen(true);
  };

  const handleSaveField = () => {
    const cleanName = fieldName.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!cleanName) {
      setFieldError('Valid field name (alphanumeric & underscore) is required.');
      return;
    }
    if (!fieldDesc.trim()) {
      setFieldError('Field extraction description is required.');
      return;
    }

    const updatedField: PostCallExtractionField = {
      id: editingFieldId || `field_${Date.now()}`,
      name: cleanName,
      type: fieldType,
      description: fieldDesc.trim(),
      ...(fieldType === 'enum' && {
        options: fieldOptions.split(',').map((o) => o.trim()).filter((o) => o.length > 0),
      }),
    };

    setPostCallFields((prev) => {
      const idx = prev.findIndex((f) => f.id === updatedField.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = updatedField;
        return next;
      }
      return [...prev, updatedField];
    });

    setIsFieldModalOpen(false);
  };

  const handleDeleteField = (id: string) => {
    setPostCallFields((prev) => prev.filter((f) => f.id !== id));
  };

  // ── Accordion 7: Security & Fallback Settings State ────────────────────────
  const initialSecurity = (() => {
    const raw = initialAgent?.agentConfig;
    const cfg = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : (raw || {});
    return cfg.securityFallback || {};
  })();

  const [piiCategories, setPiiCategories] = useState<string[]>(
    Array.isArray(initialSecurity.piiRedaction) ? initialSecurity.piiRedaction : []
  );

  const togglePiiCategory = (category: string) => {
    setPiiCategories((prev) =>
      prev.includes(category) ? prev.filter((c) => c !== category) : [...prev, category]
    );
  };

  // ── Accordion 8: Webhook Settings State ────────────────────────────────────
  const initialWebhooks = (() => {
    const raw = initialAgent?.agentConfig;
    const cfg = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : (raw || {});
    return cfg.webhooks || {};
  })();

  const [webhookUrl, setWebhookUrl] = useState<string>(initialWebhooks.url || '');
  const [webhookEvents, setWebhookEvents] = useState<string[]>(
    Array.isArray(initialWebhooks.events)
      ? initialWebhooks.events
      : ['call_started', 'call_ended', 'call_analyzed', 'transcript_updated']
  );
  const [webhookSecret, setWebhookSecret] = useState<string>(initialWebhooks.secret || '');
  const [webhookHeaders, setWebhookHeaders] = useState<Array<{ key: string; value: string }>>(
    initialWebhooks.headers
      ? Object.entries(initialWebhooks.headers).map(([key, value]) => ({ key, value: String(value) }))
      : []
  );

  const generateWebhookSecret = () => {
    const randomBytes = Array.from(window.crypto.getRandomValues(new Uint8Array(24)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    setWebhookSecret(`whsec_${randomBytes}`);
  };

  const toggleWebhookEvent = (eventKey: string) => {
    setWebhookEvents((prev) =>
      prev.includes(eventKey) ? prev.filter((e) => e !== eventKey) : [...prev, eventKey]
    );
  };

  const addHeaderRow = () => {
    setWebhookHeaders((prev) => [...prev, { key: '', value: '' }]);
  };

  const updateHeaderRow = (index: number, field: 'key' | 'value', val: string) => {
    setWebhookHeaders((prev) => {
      const next = [...prev];
      next[index][field] = val;
      return next;
    });
  };

  const removeHeaderRow = (index: number) => {
    setWebhookHeaders((prev) => prev.filter((_, i) => i !== index));
  };

  // ── Accordion 9: MCPs State ────────────────────────────────────────────────
  const initialMcps = (() => {
    const raw = initialAgent?.agentConfig;
    const cfg = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return {}; } })() : (raw || {});
    return cfg.mcpServers || [];
  })();

  const [mcpServers, setMcpServers] = useState<MCPServerConfig[]>(
    Array.isArray(initialMcps) ? initialMcps : []
  );

  const [isMcpModalOpen, setIsMcpModalOpen] = useState(false);
  const [editingMcpId, setEditingMcpId] = useState<string | null>(null);
  const [mcpName, setMcpName] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpTransport, setMcpTransport] = useState<'sse' | 'http'>('http');
  const [mcpApiKey, setMcpApiKey] = useState('');
  const [mcpError, setMcpError] = useState<string | null>(null);

  const openAddMcpModal = () => {
    setEditingMcpId(null);
    setMcpName('');
    setMcpUrl('');
    setMcpTransport('http');
    setMcpApiKey('');
    setMcpError(null);
    setIsMcpModalOpen(true);
  };

  const openEditMcpModal = (server: MCPServerConfig) => {
    setEditingMcpId(server.id);
    setMcpName(server.name);
    setMcpUrl(server.url);
    setMcpTransport(server.transport);
    setMcpApiKey(server.apiKey || '');
    setMcpError(null);
    setIsMcpModalOpen(true);
  };

  const handleSaveMcp = () => {
    if (!mcpName.trim()) {
      setMcpError('Server name is required.');
      return;
    }
    if (!mcpUrl.trim()) {
      setMcpError('Valid server endpoint URL is required.');
      return;
    }

    const updatedMcp: MCPServerConfig = {
      id: editingMcpId || `mcp_${Date.now()}`,
      name: mcpName.trim(),
      url: mcpUrl.trim(),
      transport: mcpTransport,
      apiKey: mcpApiKey.trim() || undefined,
    };

    setMcpServers((prev) => {
      const idx = prev.findIndex((m) => m.id === updatedMcp.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = updatedMcp;
        return next;
      }
      return [...prev, updatedMcp];
    });

    setIsMcpModalOpen(false);
  };

  const handleDeleteMcp = (id: string) => {
    setMcpServers((prev) => prev.filter((m) => m.id !== id));
  };

  const [showHandbookPopover, setShowHandbookPopover] = useState(false);
  const [showPromptHistoryPopover, setShowPromptHistoryPopover] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [copiedAgentId, setCopiedAgentId] = useState(false);

  const [testTab, setTestTab] = useState<'audio' | 'llm' | 'testLab'>('audio');

  // Load the saved Test Lab history when the Test Lab tab is opened.
  useEffect(() => {
    if (testTab === 'testLab' && currentAgentId) refreshTestLabHistory(currentAgentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testTab, currentAgentId]);

  const [isTestActive, setIsTestActive] = useState(false);
  const [testStatus, setTestStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [testError, setTestError] = useState<string | null>(null);
  const [transcriptTurns, setTranscriptTurns] = useState<Array<{ speaker: 'user' | 'agent'; text: string; finalized?: boolean }>>([]);
  const [latency, setLatency] = useState<number | null>(null);

  const [llmQuery, setLlmQuery] = useState('');
  const [llmResponses, setLlmResponses] = useState<Array<{ sender: 'user' | 'agent'; text: string }>>([]);
  const [isLlmLoading, setIsLlmLoading] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  // Desktop test call audio (2026-12-06 report: "can't hear, can't interrupt"): the same tested mic
  // and player as the website voice chat. The old copy sent 8 ms fragments and, on an interruption,
  // kept playing everything already queued, so the agent talked over the caller.
  const micRef = useRef<MicStream | null>(null);
  const playerRef = useRef<PcmPlayer | null>(null);

  // Leaving the editor (or closing the tab) hangs up a running test call: the socket, the
  // microphone and the speaker all stop. Before this, the agent kept talking on another page and
  // the microphone stayed open (live client, 2026-12-16).
  useEffect(() => {
    const hangUp = () => {
      micRef.current?.stop();
      micRef.current = null;
      playerRef.current?.close();
      playerRef.current = null;
      const ws = wsRef.current;
      wsRef.current = null;
      try { ws?.close(1000, 'Editor closed'); } catch {}
    };
    window.addEventListener('pagehide', hangUp);
    return () => {
      window.removeEventListener('pagehide', hangUp);
      hangUp();
    };
  }, []);

  async function startWebsocketsTestCall() {
    try {
      // Created in the click that starts the test, so the browser lets it play right away.
      playerRef.current?.close();
      playerRef.current = new PcmPlayer();
      playerRef.current.unlock();
      setIsTestActive(true);
      setTestStatus('connecting');
      setTestError(null);
      setTranscriptTurns([]);

      let targetAgentId = currentAgentId;
      if (!targetAgentId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetAgentId)) {
        if (onEnsureSaved) {
          targetAgentId = await onEnsureSaved(getStudioPayload());
          setCurrentAgentId(targetAgentId);
        } else {
          targetAgentId = DEFAULT_AGENT_ID;
        }
      }

      const rawToken = (await getValidAuthToken()) || '';
      const wsUrl = getSandboxTestWsUrl(targetAgentId || DEFAULT_AGENT_ID, rawToken);

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = async () => {
        setTestStatus('connected');
        try {
          const mic = new MicStream((base64Audio) => {
            if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ event: 'audio', data: base64Audio }));
            }
          }, TEST_CALL_CHUNK_SAMPLES);
          micRef.current = mic;
          await mic.start();
        } catch (micErr: any) {
          // A call that already ended (the server refused it, or it was hung up) is not a microphone
          // problem: keep the real reason on screen.
          if (wsRef.current !== ws) return;
          setTestError('Microphone permission denied or audio device failure.');
          stopWebsocketsTestCall();
        }
      };

      ws.onmessage = (event) => {
        // A test call that was hung up (or replaced) never plays or shows anything again.
        if (wsRef.current !== ws) return;
        try {
          const msg = JSON.parse(event.data);
          if ((msg.event === 'audio' && msg.data) || (msg.event === 'media' && msg.media?.payload)) {
            if (!playerRef.current) playerRef.current = new PcmPlayer();
            playerRef.current.volume = speechVolume;
            playerRef.current.play(msg.data || msg.media?.payload);
          } else if (msg.event === 'transcript' || msg.event === 'user_transcript' || msg.event === 'agent_transcript') {
            const deltaText = msg.text || msg.transcript || '';
            if (deltaText) {
              const isUserSpeaker = msg.isUser !== undefined ? msg.isUser : msg.event !== 'agent_transcript';
              const speaker: 'user' | 'agent' = isUserSpeaker ? 'user' : 'agent';
              const isFinal = Boolean(msg.isFinal);

              setTranscriptTurns((prev) => {
                if (prev.length === 0) {
                  return [{ speaker, text: deltaText, finalized: isFinal }];
                }
                const lastIndex = prev.length - 1;
                const lastTurn = prev[lastIndex];

                if (lastTurn.speaker === speaker && !lastTurn.finalized) {
                  const updatedTurns = [...prev];
                  updatedTurns[lastIndex] = {
                    ...lastTurn,
                    text: lastTurn.text + deltaText,
                    finalized: isFinal,
                  };
                  return updatedTurns;
                } else {
                  return [...prev, { speaker, text: deltaText, finalized: isFinal }];
                }
              });
            }
          } else if (msg.event === 'interrupted') {
            playerRef.current?.flush();
            setTranscriptTurns((prev) => {
              if (prev.length === 0) return prev;
              const lastIndex = prev.length - 1;
              const lastTurn = prev[lastIndex];
              if (lastTurn.speaker === 'agent' && !lastTurn.finalized) {
                const updatedTurns = [...prev];
                updatedTurns[lastIndex] = {
                  ...lastTurn,
                  text: lastTurn.text + ' [interrupted]',
                  finalized: true,
                };
                return updatedTurns;
              }
              return prev;
            });
          } else if (msg.event === 'call_ended') {
            // The agent ended the call (as on a phone call): stop listening now, hang up once its
            // goodbye has finished playing.
            micRef.current?.stop();
            micRef.current = null;
            void whenPlaybackDone(playerRef.current).then(() => { if (wsRef.current === ws) stopWebsocketsTestCall(); });
          } else if (msg.event === 'error' && (msg.message || msg.error)) {
            // The entitlement refusal arrives as `error`, the other failures as `message`.
            setTestError(sandboxErrorText(String(msg.message || msg.error)));
          } else if (msg.event === 'latency' && typeof msg.latencyMs === 'number') {
            setLatency(msg.latencyMs);
          }
        } catch (err) {
          console.error('Error parsing sandbox WS message', err);
        }
      };

      ws.onerror = () => {
        setTestStatus('error');
        setTestError('WebSocket sandbox connection error.');
      };

      ws.onclose = (ev: CloseEvent) => {
        // A refusal that arrives only as the close code still tells the user why.
        const closeText = sandboxCloseText(ev?.code);
        if (closeText) setTestError((prev) => prev || closeText);
        // Free plan: the test used free test minutes; let the page read the new balance.
        if (freeTest) onTestEnded?.();
        // Closed by the server too: never leave the microphone open; let queued audio finish.
        if (wsRef.current === ws) {
          micRef.current?.stop();
          micRef.current = null;
          const player = playerRef.current;
          void whenPlaybackDone(player).then(() => { player?.close(); if (playerRef.current === player) playerRef.current = null; });
          wsRef.current = null;
        }
        setTestStatus('idle');
        setIsTestActive(false);
      };
    } catch (err: any) {
      setTestStatus('error');
      setTestError(err?.message || 'Failed to start sandbox test call.');
      setIsTestActive(false);
    }
  }

  function stopWebsocketsTestCall() {
    micRef.current?.stop();
    micRef.current = null;
    playerRef.current?.close();
    playerRef.current = null;
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setIsTestActive(false);
    setTestStatus('idle');
  }

  async function handleSendLlmTest() {
    if (!llmQuery.trim()) return;
    const userMsg = llmQuery.trim();
    const history = llmResponses.map((r) => ({
      role: r.sender === 'user' ? ('user' as const) : ('model' as const),
      content: r.text,
    }));

    setLlmResponses((prev) => [...prev, { sender: 'user', text: userMsg }]);
    setLlmQuery('');
    setIsLlmLoading(true);

    let coldStartTimer: any = setTimeout(() => {
      setLlmResponses((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.sender === 'user') {
          return [...prev, { sender: 'agent', text: "Waking up the test assistant — this can take up to a minute on cold start..." }];
        }
        return prev;
      });
    }, 3000);

    try {
      const finalPrompt = compilePromptWithHandbook(systemPrompt, handbookPresets, direction);
      const res = await testAgentPrompt(finalPrompt, userMsg, history);
      clearTimeout(coldStartTimer);
      const agentReply = res?.reply || 'No response generated.';
      setLlmResponses((prev) => {
        const filtered = prev.filter(r => !r.text.startsWith("Waking up the test assistant"));
        return [...filtered, { sender: 'agent', text: agentReply }];
      });
    } catch (err: any) {
      clearTimeout(coldStartTimer);
      const errorText = err?.message || "Couldn't reach the test assistant — please try again.";
      setLlmResponses((prev) => {
        const filtered = prev.filter(r => !r.text.startsWith("Waking up the test assistant"));
        return [...filtered, { sender: 'agent', text: `Error: ${errorText}` }];
      });
    } finally {
      setIsLlmLoading(false);
    }
  }

  const toggleHandbookPreset = (id: string) => {
    setHandbookPresets((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  };

  const [isSaving, setIsSaving] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [showSavedToast, setShowSavedToast] = useState(false);

  const getStudioPayload = () => {
    const rawCfg = initialAgent?.agentConfig;
    const initialConfig = typeof rawCfg === 'string' ? (() => { try { return JSON.parse(rawCfg); } catch { return {}; } })() : (rawCfg || {});

    const initialKbIds: string[] = Array.isArray(initialConfig.knowledgeBaseIds)
      ? initialConfig.knowledgeBaseIds
      : [];

    const assignedKbIds = kbList.length > 0
      ? kbList
          .filter((k) => (k.agentIds && currentAgentId && k.agentIds.includes(currentAgentId)) || k.agentId === currentAgentId)
          .map((k) => k.id)
      : initialKbIds;

    return {
      name: agentName,
      agentType: 'prompt',
      // Redaction is on when any category is chosen (the server reads the categories at save time).
      isPiiRedactionEnabled: piiCategories.length > 0,
      model,
      voiceName: voice,
      systemVoice: voice,
      languageMode: language,
      direction,
      industry: industry || 'other',
      systemPrompt: compilePromptWithHandbook(systemPrompt, handbookPresets, direction),
      welcomeMessageMode,
      customWelcomeText,
      silenceStartEnabled,
      silenceStartSeconds,
      firstMessage: welcomeMessageMode === 'agent_first' ? customWelcomeText : null,
      agentConfig: {
        ...initialConfig,
        industry: industry || 'other',
        responseStyle,
        conversationStyle,
        intelligenceMode,
        greeting: {
          mode: welcomeMessageMode,
          text: customWelcomeText,
          silenceStart: {
            enabled: silenceStartEnabled,
            seconds: silenceStartSeconds,
          },
        },
        handbookPresets,
        functions,
        knowledgeBaseIds: assignedKbIds,
        speechSettings: {
          speed: speechSpeed,
          responsivenessMs,
          interruptionSensitivity,
          backchanneling: backchannelingEnabled,
          volume: speechVolume,
        },
        transcriptionSettings: {
          asrProvider: 'gemini_native',
          boostedKeywords: boostedKeywords
            .split(',')
            .map((k) => k.trim())
            .filter((k) => k.length > 0),
        },
        callSettings: {
          endCallToolEnabled,
          endOnGoodbyeEnabled,
          closingMessage,
          recordingEnabled,
          recordingNotice: recordingNotice.trim(),
          endCallOnSilenceSeconds: endOnSilenceEnabled ? endCallSilenceSec : 0,
          maxDurationSeconds: maxCallDurationMins * 60,
          voicemailDetection: {
            enabled: voicemailEnabled,
            action: voicemailAction,
          },
          optOutKeywords: optOutKeywords
            .split(',')
            .map((k) => k.trim())
            .filter((k) => k.length > 0),
        },
        postCallAnalysis: {
          summaryPrompt,
          fields: postCallFields,
        },
        securityFallback: {
          piiRedaction: piiCategories,
        },
        webhooks: {
          url: webhookUrl.trim(),
          events: webhookEvents,
          secret: webhookSecret.trim(),
          headers: webhookHeaders.reduce((acc, h) => {
            if (h.key.trim()) acc[h.key.trim()] = h.value.trim();
            return acc;
          }, {} as Record<string, string>),
        },
        mcpServers,
      },
    };
  };

  const validateStudio = (): string | null => {
    if (!systemPrompt.trim()) {
      return 'Universal prompt cannot be empty. Please provide instructions for your agent.';
    }
    if (silenceStartEnabled && (silenceStartSeconds < 2 || silenceStartSeconds > 15)) {
      return 'Silence duration must be between 2 and 15 seconds.';
    }
    return null;
  };

  // U7: "Unsaved changes" covers every section (speech, call settings, webhooks, ...), not only the
  // name, voice, language, direction, prompt and greeting it used to compare. Baseline: what the
  // editor showed when it opened, then what was last saved. Knowledge-base links save on their own.
  const settingsFingerprint = (() => {
    try {
      const p: any = getStudioPayload();
      const { knowledgeBaseIds: _kb, ...cfg } = p.agentConfig || {};
      return JSON.stringify({ ...p, agentConfig: cfg });
    } catch {
      return '';
    }
  })();
  const [savedFingerprint, setSavedFingerprint] = useState<string | null>(null);
  useEffect(() => {
    if (savedFingerprint === null) setSavedFingerprint(settingsFingerprint);
  }, [savedFingerprint, settingsFingerprint]);
  const isDirty = savedFingerprint !== null && settingsFingerprint !== savedFingerprint;

  // U7 footer: "Saved 2 min ago" (the agent's last save on the server, then this session's saves).
  const [lastSavedTs, setLastSavedTs] = useState<number | null>(() => {
    const t = initialAgent?.id && SAVED_AGENT_ID.test(String(initialAgent.id)) && initialAgent?.updatedAt ? new Date(initialAgent.updatedAt as any).getTime() : NaN;
    return Number.isFinite(t) ? t : null;
  });
  const [nowTs, setNowTs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowTs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const [callMeAgentId, setCallMeAgentId] = useState<string | null>(null);

  /** Saves the agent. Resolves to its id when saved, else null (validation or server error shown). */
  const handleSave = async (): Promise<string | null> => {
    const error = validateStudio();
    if (error) {
      setValidationError(error);
      return null;
    }
    setValidationError(null);

    try {
      setIsSaving(true);
      setPublishError(null);
      const payload = getStudioPayload();
      const fingerprintAtSave = settingsFingerprint;
      let savedId: string | null = currentAgentId || null;
      if (onEnsureSaved) {
        savedId = await onEnsureSaved(payload);
        setCurrentAgentId(savedId);
      } else {
        await onSave(payload);
      }
      setLastSavedAt(formatTime(new Date(), { hour: '2-digit', minute: '2-digit' }));
      setSavedFingerprint(fingerprintAtSave);
      setLastSavedTs(Date.now());
      setNowTs(Date.now());
      setShowSavedToast(true);
      setTimeout(() => setShowSavedToast(false), 2500);
      return savedId;
    } catch (err: any) {
      console.error('Failed to save agent state:', err);
      setPublishError(err?.message || 'Failed to save agent configuration.');
      return null;
    } finally {
      setIsSaving(false);
    }
  };

  // U7: one line per section that says what it is set to, so the settings read without opening each one.
  const onOff = (v: boolean) => (v ? 'on' : 'off');
  const assignedKbCount = kbList.filter((k) => (k.agentIds && currentAgentId && k.agentIds.includes(currentAgentId)) || k.agentId === currentAgentId).length;
  const keywordCount = boostedKeywords.split(',').map((k) => k.trim()).filter(Boolean).length;
  const PII_LABELS: Record<string, string> = { phone: 'phone numbers', email: 'emails', aadhaar: 'Aadhaar', pan: 'PAN', credit_card: 'card numbers' };
  const sectionSummary: Record<string, string> = {
    functions: functions.length ? functions.map((f: any) => f?.name).filter(Boolean).join(', ') : 'None added',
    kb: assignedKbCount ? `${assignedKbCount} document${assignedKbCount === 1 ? '' : 's'} linked` : 'No documents linked',
    scheduling: `Hours ${schedulingRule.workingHours?.start || '—'}–${schedulingRule.workingHours?.end || '—'} · ${schedulingRule.appointmentMinutes || 30}-min appointments`,
    intelligence: `${CONVERSATION_STYLE_OPTIONS.find((o) => o.id === conversationStyle)?.label || 'Auto'} style · ${responseStyle.charAt(0).toUpperCase() + responseStyle.slice(1)} answers · ${intelligenceMode === 'smart' ? 'Smart' : 'Fast'} mode`,
    speech: `Speed ${speechSpeed.toFixed(1)}x · waits ${(responsivenessMs / 1000).toFixed(1)} s · interruptions ${interruptionSensitivity === 'HIGH' ? 'sensitive' : 'ignore noise'} · backchannel ${onOff(backchannelingEnabled)}`,
    transcription: keywordCount ? `${keywordCount} boosted keyword${keywordCount === 1 ? '' : 's'}` : 'No boosted keywords',
    callSettings: `Recording ${onOff(recordingEnabled)} · max ${maxCallDurationMins} min · end on silence ${endOnSilenceEnabled ? `${endCallSilenceSec} s` : 'off'} · voicemail ${voicemailEnabled ? voicemailAction.replace('_', ' ') : 'off'}`,
    postCall: postCallFields.length ? `${postCallFields.length} field${postCallFields.length === 1 ? '' : 's'}: ${postCallFields.map((f: any) => f?.name || f?.key).filter(Boolean).join(', ')}` : 'Summary only, no fields',
    security: piiCategories.length ? `Hides ${piiCategories.map((c) => PII_LABELS[c] || c).join(', ')} in transcripts` : 'No redaction',
    webhooks: webhookUrl.trim() ? `${(() => { try { return new URL(webhookUrl.trim()).host; } catch { return webhookUrl.trim(); } })()} · ${webhookEvents.length} event${webhookEvents.length === 1 ? '' : 's'}` : 'Not set',
    mcps: mcpServers.length ? mcpServers.map((m: any) => m?.name || m?.label || 'server').join(', ') : 'None added',
  };

  /** U7 "Call me": a real call to your own phone with this agent (saved first when needed). */
  const handleCallMe = async () => {
    let id = currentAgentId && SAVED_AGENT_ID.test(currentAgentId) ? currentAgentId : null;
    if (!id || isDirty) id = await handleSave();
    if (id) setCallMeAgentId(id);
  };

  const handlePublish = async () => {
    const error = validateStudio();
    if (error) {
      setValidationError(error);
      return;
    }
    setValidationError(null);

    try {
      setIsPublishing(true);
      setPublishError(null);
      // Publishing makes the agent live; Save keeps its current status (audit #99: Publish left
      // new agents as drafts).
      const fingerprintAtPublish = settingsFingerprint;
      await onSave({ ...getStudioPayload(), status: 'active' } as any);
      setLastSavedAt(formatTime(new Date(), { hour: '2-digit', minute: '2-digit' }));
      setSavedFingerprint(fingerprintAtPublish);
      setLastSavedTs(Date.now());
    } catch (err: any) {
      console.error('Failed to publish agent:', err);
      setPublishError(err?.message || 'Failed to publish agent.');
    } finally {
      setIsPublishing(false);
    }
  };

  const rawJsonConfig = JSON.stringify(
    {
      agent_name: agentName,
      agent_type: 'single_prompt',
      model: model,
      voice_id: voice,
      language: language,
      direction: direction,
      system_prompt: compilePromptWithHandbook(systemPrompt, handbookPresets, direction),
      handbook_presets: handbookPresets,
      welcome_message: welcomeMessageMode === 'user_first' ? 'User speaks first' : customWelcomeText,
      silence_start: silenceStartEnabled,
    },
    null,
    2
  );

  const handleSafeBack = async () => {
    if (isDirty) {
      const confirmLeave = await confirmDialog({
        title: 'Leave without saving?',
        message: 'You have changes in this agent that are not saved yet. If you leave now, they are lost.',
        confirmLabel: 'Leave without saving',
        cancelLabel: 'Stay and keep editing',
        danger: true,
      });
      if (!confirmLeave) return;
    }
    onBack();
  };

  return (
    <div className="fixed inset-0 z-[9999] bg-slate-50 dark:bg-slate-950 flex flex-col overflow-hidden font-sans text-slate-900 dark:text-slate-100 min-h-[100dvh] h-[100dvh]">
      <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 flex items-center justify-between gap-4 z-20 flex-shrink-0">
        <div className="flex items-center gap-3">
          <button
            onClick={handleSafeBack}
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 transition-colors"
            title="Back to dashboard"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <input
            type="text"
            value={agentName}
            onChange={(e) => setAgentName(e.target.value)}
            aria-label="Agent name"
            className="font-bold text-sm bg-transparent border-b border-transparent hover:border-slate-300 focus:border-indigo-500 focus:outline-none px-1 py-0.5"
          />
        </div>

        <div className="flex items-center gap-2 relative">
          <div className="relative">
            <button
              onClick={() => setShowMoreMenu(!showMoreMenu)}
              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 transition-colors"
              title="More Options"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
            {showMoreMenu && (
              <div className="absolute right-0 mt-1 w-48 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl z-50 py-1 text-xs">
                <button
                  onClick={() => {
                    setShowMoreMenu(false);
                    const studioPayload = {
                      ...(initialAgent || {}),
                      name: agentName,
                      agentType: 'prompt',
                      model,
                      voiceName: voice,
                      systemVoice: voice,
                      languageMode: language,
                      direction,
                      systemPrompt: compilePromptWithHandbook(systemPrompt, handbookPresets, direction),
                      welcomeMessageMode,
                      customWelcomeText,
                      silenceStartEnabled,
                      agentConfig: {
                        ...(typeof initialAgent?.agentConfig === 'object' && initialAgent?.agentConfig ? initialAgent.agentConfig : {}),
                        handbookPresets,
                      },
                    };
                    if (onDuplicateAgent) {
                      onDuplicateAgent(studioPayload);
                    } else {
                      onSave({
                        ...studioPayload,
                        name: `${agentName} (Copy)`,
                      });
                    }
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium"
                >
                  <Copy className="w-3.5 h-3.5 text-indigo-500" /> Duplicate Agent
                </button>
                <button
                  onClick={async () => {
                    setShowMoreMenu(false);
                    if (currentAgentId) {
                      await exportAgentAsJson(currentAgentId);
                    } else {
                      const blob = new Blob([rawJsonConfig], { type: 'application/json' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `${agentName.toLowerCase().replace(/\s+/g, '_')}_config.json`;
                      a.click();
                    }
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-500" /> Export as JSON
                </button>
                {onViewCallLogs && (
                  <button
                    onClick={() => {
                      setShowMoreMenu(false);
                      onViewCallLogs(currentAgentId);
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2 font-medium"
                  >
                    <PhoneCall className="w-3.5 h-3.5 text-sky-500" /> View Call Logs
                  </button>
                )}
                <button
                  onClick={async () => {
                    setShowMoreMenu(false);
                    if (currentAgentId && await confirmDialog({ title: 'Delete this agent?', message: 'The agent and its settings are deleted. This cannot be undone.', confirmLabel: 'Delete agent', danger: true })) {
                      if (onDeleteAgent) {
                        await onDeleteAgent(currentAgentId);
                        onBack();
                      }
                    }
                  }}
                  disabled={!currentAgentId}
                  className="w-full text-left px-3 py-2 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-rose-600 dark:text-rose-400 flex items-center gap-2 font-medium border-t border-slate-100 dark:border-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete Agent
                </button>
              </div>
            )}
          </div>

          {/* U7: Save, Publish and the saved status live in the sticky footer (every screen size). */}
        </div>
      </header>

      {validationError && (
        <div className="bg-rose-50 dark:bg-rose-950/60 border-b border-rose-200 dark:border-rose-900/60 px-4 py-2 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center justify-between z-30 flex-shrink-0">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-500 flex-shrink-0" />
            <span>{validationError}</span>
          </div>
          <button onClick={() => setValidationError(null)} className="p-1 hover:opacity-70 text-rose-500">✕</button>
        </div>
      )}

      {publishError && (
        <div className="bg-rose-500/10 border-b border-rose-500/20 px-4 py-2.5 flex items-center justify-between text-xs text-rose-600 dark:text-rose-400 z-30 flex-shrink-0">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-rose-500 flex-shrink-0" />
            <span className="font-semibold">Save/Publish Error:</span>
            <span>{publishError}</span>
          </div>
          <button
            onClick={() => setPublishError(null)}
            className="p-1 hover:bg-rose-500/20 rounded text-rose-500 transition-colors flex items-center gap-1 text-[11px] font-medium"
            title="Dismiss error"
          >
            <X className="w-3.5 h-3.5" /> Dismiss
          </button>
        </div>
      )}

      {/* ── Mobile/Tablet Viewport Tab Switcher (<1280px) ── */}
      <div className="xl:hidden flex items-center justify-around border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2 py-1.5 z-10 flex-shrink-0">
        <button
          type="button"
          onClick={() => setMobileStudioTab('prompt')}
          className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all text-center min-h-[40px] flex items-center justify-center ${
            mobileStudioTab === 'prompt'
              ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 shadow-sm border border-indigo-200/60 dark:border-indigo-800/60'
              : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          1. Universal Prompt
        </button>
        <button
          type="button"
          onClick={() => setMobileStudioTab('settings')}
          className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all text-center min-h-[40px] flex items-center justify-center ${
            mobileStudioTab === 'settings'
              ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 shadow-sm border border-indigo-200/60 dark:border-indigo-800/60'
              : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          2. Settings & Tools
        </button>
        <button
          type="button"
          onClick={() => setMobileStudioTab('test')}
          className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all text-center min-h-[40px] flex items-center justify-center ${
            mobileStudioTab === 'test'
              ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 shadow-sm border border-indigo-200/60 dark:border-indigo-800/60'
              : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          3. Test Audio & LLM
        </button>
      </div>

      {/* ── 2. MAIN 3-COLUMN SPLIT STUDIO LAYOUT ── */}
      <div className="flex-1 grid grid-cols-1 xl:grid-cols-12 overflow-hidden relative bg-slate-100/40 dark:bg-slate-950">
        {/* ── COLUMN 1: UNIVERSAL PROMPT EDITOR (LEFT 6 COLS = 50% ON DESKTOP) ── */}
        <div className={`xl:col-span-6 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex-col overflow-hidden ${
          mobileStudioTab === 'prompt' ? 'flex' : 'hidden xl:flex'
        }`}>
          {/* Metadata Ribbon Header (Item 1: Cost/Latency/Tokens removed; Item 7: Copy Agent ID) */}
          <div className="p-2.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px] text-slate-500 bg-slate-50/30 dark:bg-slate-900/30">
            <span className="flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
              How this editor works <HelpMark topic="prompt.overview" />
            </span>
            <button
              onClick={() => {
                if (currentAgentId) {
                  navigator.clipboard.writeText(currentAgentId);
                  setCopiedAgentId(true);
                  setTimeout(() => setCopiedAgentId(false), 1500);
                }
              }}
              disabled={!currentAgentId}
              className="px-2 py-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-50 flex items-center gap-1.5 text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed transition-all"
              title="Copy Agent ID"
            >
              {copiedAgentId ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedAgentId ? 'Copied ID' : 'Copy Agent ID'}
            </button>
          </div>

          {/* Voice, Language & Handbook Toolbar (Item 2: Model selector removed) */}
          <div className="p-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap bg-slate-50/50 dark:bg-slate-900 relative">
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              {/* Voice Selector (Item 4: All 30 canonical Gemini voices with curated Top Picks & Preview) */}
              <div className="flex items-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 gap-1.5">
                <div className="w-4 h-4 rounded-full bg-purple-100 text-purple-700 font-bold text-[9px] flex items-center justify-center">
                  {voice.charAt(0)}
                </div>
                <select
                  value={voice}
                  onChange={(e) => {
                    setVoice(e.target.value);
                    if (isPlayingPreview && audioPreviewRef.current) {
                      audioPreviewRef.current.pause();
                      setIsPlayingPreview(false);
                    }
                  }}
                  className="bg-transparent text-xs font-semibold focus:outline-none max-w-[210px] truncate"
                >
                  <optgroup label={`Top Picks for ${(LANGUAGE_OPTIONS.find(l => l.code === language)?.label || 'Language')}`}>
                    {(RECOMMENDED_VOICES_BY_LANG[language] || RECOMMENDED_VOICES_BY_LANG.en).map((recName) => {
                      const match = GEMINI_VOICES.find(v => v.name === recName);
                      return (
                        <option key={`rec-${recName}`} value={recName}>
                          ★ {match ? match.desc : recName}
                        </option>
                      );
                    })}
                  </optgroup>
                  <optgroup label="All Prebuilt Voices">
                    {GEMINI_VOICES.map((v) => (
                      <option key={v.name} value={v.name}>
                        {v.desc}
                      </option>
                    ))}
                  </optgroup>
                </select>

                <button
                  type="button"
                  onClick={toggleVoicePreview}
                  className={`px-1.5 py-0.5 rounded text-[11px] font-semibold flex items-center gap-1 transition-all ${
                    isPlayingPreview
                      ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/60 dark:text-purple-300 animate-pulse'
                      : 'hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                  title="Play audio preview of selected voice"
                >
                  {isPlayingPreview ? <Volume2 className="w-3 h-3 text-purple-600 dark:text-purple-300" /> : <Play className="w-3 h-3 text-purple-600" />}
                  <span>{isPlayingPreview ? 'Playing' : 'Preview'}</span>
                </button>
                <HelpMark topic="prompt.voice" />
              </div>

              {/* Language Selector (Item 3: 2-letter codes) */}
              <div className="flex items-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 gap-1">
                <Globe className="w-3.5 h-3.5 text-slate-400" />
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  aria-label="Language"
                  className="bg-transparent text-xs font-semibold focus:outline-none"
                >
                  {LANGUAGE_OPTIONS.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label}
                    </option>
                  ))}
                </select>
                <HelpMark topic="prompt.language" />
              </div>

              {/* Call Direction Selector (Inbound / Outbound / Both) */}
              <div className="flex items-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 gap-1">
                <PhoneCall className="w-3.5 h-3.5 text-indigo-500" />
                <select
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as 'outbound' | 'inbound' | 'both')}
                  className="bg-transparent text-xs font-semibold focus:outline-none"
                  aria-label="Call direction"
                  title="Call Direction"
                >
                  <option value="outbound">Outbound Call</option>
                  <option value="inbound">Inbound Call</option>
                  <option value="both">Both Directions</option>
                </select>
                <HelpMark topic="prompt.direction" />
              </div>

              {/* Industry Overlay Selector */}
              <div className="flex items-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                <label htmlFor="sps-industry" className="text-[11px] text-slate-500 dark:text-slate-400">Industry</label>
                <select
                  id="sps-industry"
                  value={industry}
                  onChange={(e) => setIndustry(e.target.value)}
                  className="bg-transparent text-xs font-semibold focus:outline-none"
                  title="Industry Sector & Street-Smart Conversation Skills"
                >
                  <option value="sales">Sales / Lead-gen</option>
                  <option value="support">Customer Support</option>
                  <option value="bfsi">BFSI (Banking / Loans / Insurance)</option>
                  <option value="healthcare">Healthcare</option>
                  <option value="real_estate">Real Estate</option>
                  <option value="recruitment">Recruitment / HR</option>
                  <option value="other">Other</option>
                </select>
                <HelpMark topic="prompt.industry" />
              </div>
            </div>

            {/* Agent Handbook Button & Prompt History */}
            <div className="flex items-center gap-1 relative">
              <button
                onClick={() => setShowHandbookPopover(!showHandbookPopover)}
                className={`px-2.5 py-1 text-xs font-semibold border rounded-lg flex items-center gap-1.5 transition-all ${
                  handbookPresets.length > 0
                    ? 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300'
                    : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5 text-indigo-500" />
                Agent Handbook
                <span className="px-1.5 py-0.2 bg-indigo-200 dark:bg-indigo-800 text-indigo-900 dark:text-indigo-100 rounded-full text-[10px] font-bold">
                  {handbookPresets.length}
                </span>
              </button>
              <HelpMark topic="prompt.handbook" />

              {/* Handbook Popover Panel (Item 5) */}
              {showHandbookPopover && (
                <div className="absolute right-0 top-9 w-80 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl z-50 p-4 space-y-3">
                  <div className="flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-2">
                    <div className="flex items-center gap-2">
                      <BookOpen className="w-4 h-4 text-indigo-500" />
                      <span className="font-bold text-xs">Agent Handbook Presets</span>
                    </div>
                    <button
                      onClick={() => setShowHandbookPopover(false)}
                      className="p-1 text-slate-400 hover:text-slate-600 rounded-md"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500 leading-tight">
                    One-click best practice instructions appended to your system prompt at save time.
                  </p>
                  <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                    {HANDBOOK_PRESETS.map((preset) => {
                      const active = handbookPresets.includes(preset.id);
                      return (
                        <div
                          key={preset.id}
                          onClick={() => toggleHandbookPreset(preset.id)}
                          className={`p-2.5 rounded-lg border cursor-pointer transition-all ${
                            active
                              ? 'bg-indigo-50/60 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-800'
                              : 'bg-slate-50/50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800 hover:bg-slate-100'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-xs text-slate-800 dark:text-slate-200">
                              {preset.label}
                            </span>
                            <div
                              className={`w-4 h-4 rounded flex items-center justify-center border ${
                                active
                                  ? 'bg-indigo-600 border-indigo-600 text-white'
                                  : 'border-slate-300 dark:border-slate-600'
                              }`}
                            >
                              {active && <Check className="w-3 h-3" />}
                            </div>
                          </div>
                          <p className="text-[10px] text-slate-500 mt-1 leading-snug">
                            {preset.instruction}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Prompt Coach & Playbooks Button */}
              <button
                type="button"
                onClick={() => setIsCoachModalOpen(true)}
                className="px-2.5 py-1 bg-gradient-to-r from-indigo-500/10 to-purple-500/10 hover:from-indigo-500/20 hover:to-purple-500/20 border border-indigo-500/30 text-indigo-600 dark:text-indigo-400 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm"
                title="Improve your prompt with AI, or start from a playbook"
              >
                <Wand2 className="w-3.5 h-3.5 text-indigo-500" /> Prompt Coach
              </button>
              <HelpMark topic="prompt.coach" />

              {/* Prompt History Clock Button (Item 6) */}
              <button
                onClick={() => setShowPromptHistoryPopover(!showPromptHistoryPopover)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-md transition-colors relative"
                title="Prompt History"
              >
                <Clock className="w-3.5 h-3.5" />
              </button>

              {showPromptHistoryPopover && (
                <div className="absolute right-0 top-9 w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl z-50 p-3 space-y-2">
                  <div className="flex justify-between items-center border-b border-slate-100 dark:border-slate-800 pb-2">
                    <div className="flex items-center gap-1.5">
                      <Clock className="w-4 h-4 text-indigo-500" />
                      <span className="font-bold text-xs">Prompt Version History</span>
                    </div>
                    <button
                      onClick={() => setShowPromptHistoryPopover(false)}
                      className="p-1 text-slate-400 hover:text-slate-600"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="text-[11px] text-slate-500 py-4 text-center space-y-1">
                    <p className="font-medium text-slate-700 dark:text-slate-300">Version 1 (Current)</p>
                    <p className="text-[10px]">No past snapshots saved in DB yet.</p>
                  </div>
                </div>
              )}
            </div>
          </div>
          {/* Universal System Prompt Textarea */}
          <div className="flex-1 p-4 overflow-y-auto flex flex-col">
            <div className="flex items-center gap-1 mb-2 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
              Agent prompt <HelpMark topic="prompt.systemPrompt" />
            </div>
            <textarea
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="Type in a universal prompt for your agent, such as its role, conversational style, objective, etc. Type {{ to add dynamic variables."
              className="w-full flex-1 bg-transparent text-xs font-mono text-slate-800 dark:text-slate-200 focus:outline-none resize-none leading-relaxed"
            />
          </div>

          {/* Bottom Prompt Controls: Welcome Message & Silence Toggle */}
          <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 space-y-3.5">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                  <span>Welcome Message & Call Turn Mode</span>
                </label>
                <HelpMark topic="prompt.welcome" className="mr-auto ml-1" />
                <span className="text-[10px] text-slate-400 font-medium">
                  {welcomeMessageMode === 'agent_first' ? (customWelcomeText.trim() ? 'Your exact words' : 'Natural opening from your prompt') : 'Caller initiates conversation'}
                </span>
              </div>
              <select
                value={welcomeMessageMode}
                onChange={(e) => setWelcomeMessageMode(e.target.value as any)}
                className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-indigo-500"
              >
                <option value="user_first">User speaks first (AI listens upon answer)</option>
                <option value="agent_first">Agent speaks first (natural opening, or your exact words)</option>
              </select>
            </div>

            {welcomeMessageMode === 'agent_first' ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">
                    Spoken Greeting Text ({language.toUpperCase()})
                  </span>
                  <span className="font-mono text-[10px]">
                    {customWelcomeText.length} chars • supports {'{{name}}'}, {'{{company}}'}
                  </span>
                </div>
                <textarea
                  rows={3}
                  value={customWelcomeText}
                  onChange={(e) => setCustomWelcomeText(e.target.value)}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-medium focus:outline-none focus:ring-1 focus:ring-indigo-500 leading-relaxed resize-none"
                  placeholder="Leave empty and the agent opens naturally: greets, gives its name and your business from the prompt, and (outbound) says why it is calling, in the agent's language. Or type the exact words to say."
                />
                <p className="text-[10px] text-slate-400">
                  {customWelcomeText.trim()
                    ? 'These words are spoken exactly as typed: write them in the language your callers speak.'
                    : 'Empty: natural opening in the agent\'s language (recommended).'}
                </p>
              </div>
            ) : (
              <div className="p-3 bg-slate-100/70 dark:bg-slate-800/60 rounded-xl border border-slate-200/80 dark:border-slate-700/80 text-xs text-slate-600 dark:text-slate-300 flex items-start gap-2">
                <HelpCircle className="w-4 h-4 text-indigo-500 flex-shrink-0 mt-0.5" />
                <p className="text-[11px] leading-relaxed">
                  The AI listens silently upon call connection until the caller speaks. No greeting audio is played upfront.
                </p>
              </div>
            )}

            {/* AI starts speaking after silence */}
            <div className="pt-2 border-t border-slate-200/60 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  <span>AI starts speaking after silence</span>
                  <span
                    className="cursor-help text-slate-400"
                    title="If user_first is active and the caller stays silent after connection, the AI initiates conversation automatically after N seconds."
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSilenceStartEnabled(!silenceStartEnabled)}
                  className={`w-9 h-5 rounded-full transition-colors relative ${
                    silenceStartEnabled ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                  aria-label="Toggle silence start"
                >
                  <span
                    className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                      silenceStartEnabled ? 'left-4.5' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>

              {silenceStartEnabled && (
                <div className="flex items-center justify-between p-2.5 bg-indigo-50/50 dark:bg-indigo-950/30 border border-indigo-100 dark:border-indigo-900/50 rounded-lg text-xs">
                  <span className="text-slate-600 dark:text-slate-300 text-[11px]">
                    Trigger greeting after silence:
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={2}
                      max={15}
                      value={silenceStartSeconds}
                      onChange={(e) => setSilenceStartSeconds(Math.max(2, Math.min(15, parseInt(e.target.value, 10) || 4)))}
                      className="w-14 px-2 py-1 bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-800 rounded font-bold text-center text-xs font-mono"
                    />
                    <span className="text-[11px] text-slate-500 font-semibold">seconds (2–15s)</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ── COLUMN 2: EXPANDABLE ACCORDIONS CONFIGURATION PANEL (MIDDLE 3 COLS ON DESKTOP) ── */}
        <div className={`xl:col-span-3 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex-col overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 ${
          mobileStudioTab === 'settings' ? 'flex' : 'hidden xl:flex'
        }`}>
          {/* Accordion 1: Functions */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('functions')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Wrench className="w-4 h-4 text-indigo-500 shrink-0" /> Functions ({functions.length})
                  <span className="font-medium text-[10px] text-slate-400 truncate">WhatsApp, transfers, calendar, your API</span>
                </span>
                {accordionState.functions ? <ChevronDown className="w-4 h-4 shrink-0" /> : <ChevronRight className="w-4 h-4 shrink-0" />}
              </button>
              <HelpMark topic="prompt.functions" />
            </div>
            {!accordionState.functions && (
              <p data-testid="section-summary-functions" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.functions}>{sectionSummary.functions}</p>
            )}
            {accordionState.functions && (
              <div className="mt-3 space-y-2 text-xs text-slate-500">
                <p>Actions the agent can take during a call: send a WhatsApp message, transfer the call, check or book your calendar, or call your own API.</p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="quick-add-whatsapp"
                    onClick={() => openAddFunctionModal('send_whatsapp')}
                    className="py-1.5 px-2 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors flex items-center justify-center gap-1 min-w-0"
                  >
                    <MessageCircle className="w-3.5 h-3.5 shrink-0" /> <span className="truncate">WhatsApp message</span>
                  </button>
                  <button
                    type="button"
                    data-testid="quick-add-transfer"
                    onClick={() => openAddFunctionModal('transfer_call')}
                    className="py-1.5 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold hover:bg-indigo-50 dark:hover:bg-indigo-900/30 transition-colors flex items-center justify-center gap-1 min-w-0"
                  >
                    <PhoneForwarded className="w-3.5 h-3.5 shrink-0" /> <span className="truncate">Transfer to a person</span>
                  </button>
                </div>
                {functions.length === 0 ? (
                  <div className="p-2.5 bg-slate-50 dark:bg-slate-800/50 rounded-lg text-center text-slate-400 italic">
                    No functions configured yet.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {functions.map((fn) => (
                      <div
                        key={fn.id}
                        className="p-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400 text-[11px]">
                              {fn.name}
                            </span>
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300 uppercase">
                              {fn.type === 'send_whatsapp' ? 'whatsapp' : fn.type === 'transfer_call' ? 'transfer to person' : fn.type === 'agent_transfer' ? 'transfer to agent' : fn.type.replace('_', ' ')}
                            </span>
                            {fn.type === 'send_whatsapp' && !fn.whatsappTemplate && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" title="Not used on calls until a template is chosen">choose a template</span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">{fn.description}</p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditFunctionModal(fn)}
                            className="p-1 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                            title="Edit Function"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteFunction(fn.id)}
                            className="p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
                            title="Delete Function"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => openAddFunctionModal()}
                  className="w-full py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 transition-colors flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Function
                </button>
              </div>
            )}
          </div>

          {/* Accordion 2: Knowledge Base */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('kb')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-teal-500" /> Knowledge Base ({kbList.filter(k => (k.agentIds && currentAgentId && k.agentIds.includes(currentAgentId)) || k.agentId === currentAgentId).length})
                </span>
                {accordionState.kb ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              <HelpMark topic="prompt.knowledge" />
            </div>
            {!accordionState.kb && (
              <p data-testid="section-summary-kb" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.kb}>{sectionSummary.kb}</p>
            )}
            {accordionState.kb && (
              <div className="mt-3 space-y-2 text-xs text-slate-500">
                <p>Select documents or scraped links to provide grounded context.</p>

                {isLoadingKb ? (
                  <div className="p-3 text-center text-slate-400 italic">
                    Loading knowledge bases...
                  </div>
                ) : kbList.length === 0 ? (
                  <div className="p-2.5 bg-slate-50 dark:bg-slate-800/50 rounded-lg text-center text-slate-400 italic">
                    No knowledge bases uploaded yet.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                    {kbList.map((kb) => {
                      const isAssigned = (kb.agentIds && currentAgentId && kb.agentIds.includes(currentAgentId)) || (kb.agentId === currentAgentId);
                      return (
                        <label
                          key={kb.id}
                          className={`p-2 rounded-lg border flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            isAssigned
                              ? 'bg-teal-50/60 dark:bg-teal-950/30 border-teal-200 dark:border-teal-800 text-teal-900 dark:text-teal-200'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-750'
                          }`}
                        >
                          <div className="min-w-0 flex-1 flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={Boolean(isAssigned)}
                              onChange={() => toggleKbAssignment(kb)}
                              className="w-3.5 h-3.5 rounded text-teal-600 focus:ring-teal-500"
                            />
                            <div className="min-w-0">
                              <span className="font-semibold block truncate text-[11px]">{kb.name}</span>
                              <span className="text-[9px] text-slate-400 block">
                                {(kb.sizeChars / 1000).toFixed(1)}k chars
                              </span>
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Accordion: Scheduling & Calendar */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('scheduling')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-emerald-500" /> Scheduling & Calendar
                </span>
                {accordionState.scheduling ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              <HelpMark topic="prompt.scheduling" />
            </div>
            {!accordionState.scheduling && (
              <p data-testid="section-summary-scheduling" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.scheduling}>{sectionSummary.scheduling}</p>
            )}
            {accordionState.scheduling && (
              <div className="mt-3 space-y-3 text-xs text-slate-500">
                <p>Configure automated appointment booking rules, working hours, and availability buffers.</p>

                {/* Working Hours */}
                <div className="space-y-1">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Daily Working Hours
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-[10px] text-slate-400 block mb-0.5">Start</span>
                      <input
                        type="time"
                        value={schedulingRule.workingHours.start}
                        onChange={(e) =>
                          setSchedulingRule((prev) => ({
                            ...prev,
                            workingHours: { ...prev.workingHours, start: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-200 font-mono"
                      />
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block mb-0.5">End</span>
                      <input
                        type="time"
                        value={schedulingRule.workingHours.end}
                        onChange={(e) =>
                          setSchedulingRule((prev) => ({
                            ...prev,
                            workingHours: { ...prev.workingHours, end: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-200 font-mono"
                      />
                    </div>
                  </div>
                </div>

                {/* Duration & Buffer */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-0.5">
                      Duration (min)
                    </label>
                    <input
                      type="number"
                      data-testid="scheduling-duration"
                      value={schedulingRule.appointmentMinutes}
                      onChange={(e) =>
                        setSchedulingRule((prev) => ({
                          ...prev,
                          appointmentMinutes: parseInt(e.target.value, 10) || 30,
                        }))
                      }
                      className="w-full px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-200"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-0.5">
                      Buffer (min)
                    </label>
                    <input
                      type="number"
                      value={schedulingRule.bufferBeforeAfterMinutes}
                      onChange={(e) =>
                        setSchedulingRule((prev) => ({
                          ...prev,
                          bufferBeforeAfterMinutes: Math.max(0, parseInt(e.target.value, 10) || 0), // 0 = no buffer (audit #53)
                        }))
                      }
                      className="w-full px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-200"
                    />
                  </div>
                </div>

                {/* Min Notice & Max Bookings */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-0.5">
                      Min Notice (min)
                    </label>
                    <input
                      type="number"
                      value={schedulingRule.minNoticeMinutes}
                      onChange={(e) =>
                        setSchedulingRule((prev) => ({
                          ...prev,
                          minNoticeMinutes: Math.max(0, parseInt(e.target.value, 10) || 0), // 0 = no minimum notice
                        }))
                      }
                      className="w-full px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-200"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-0.5">
                      Daily Max Calls
                    </label>
                    <input
                      type="number"
                      value={schedulingRule.maxBookingsPerDay}
                      onChange={(e) =>
                        setSchedulingRule((prev) => ({
                          ...prev,
                          maxBookingsPerDay: parseInt(e.target.value, 10) || 8,
                        }))
                      }
                      className="w-full px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-200"
                    />
                  </div>
                </div>

                {/* Google Meet Link Toggle */}
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={schedulingRule.addMeetLink}
                    onChange={(e) =>
                      setSchedulingRule((prev) => ({
                        ...prev,
                        addMeetLink: e.target.checked,
                      }))
                    }
                    className="w-3.5 h-3.5 rounded text-emerald-600 focus:ring-emerald-500"
                  />
                  <span className="text-xs text-slate-700 dark:text-slate-300">
                    Automatically generate Google Meet link for bookings
                  </span>
                </label>

                {/* Natural Language Instructions */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Owner Scheduling Rules
                    </label>
                    <button
                      type="button"
                      onClick={handleParseInstructions}
                      disabled={isParsingInstructions || !schedulingRule.instructions}
                      className="text-[10px] text-indigo-600 dark:text-indigo-400 font-bold hover:underline disabled:opacity-50"
                    >
                      {isParsingInstructions ? 'Parsing…' : 'Parse with AI'}
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={schedulingRule.instructions}
                    onChange={(e) =>
                      setSchedulingRule((prev) => ({
                        ...prev,
                        instructions: e.target.value,
                      }))
                    }
                    placeholder="e.g. No appointments on Fridays after 3 pm, prefer mornings, 4 hours notice"
                    className="w-full p-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-200 resize-none"
                  />
                </div>

                {/* Save Rules Button */}
                <button
                  type="button"
                  onClick={handleSaveSchedulingRule}
                  disabled={isSavingScheduling}
                  className="w-full py-1.5 bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] text-white rounded-lg text-xs font-semibold shadow-xs transition-colors disabled:opacity-50"
                >
                  {isSavingScheduling ? 'Saving…' : 'Save Scheduling Rules'}
                </button>

                {/* Try It Preview Box */}
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Try It: Caller Slots Preview
                    </span>
                    <button
                      type="button"
                      onClick={handleTryItSlots}
                      disabled={isPreviewingSlots}
                      className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold hover:underline disabled:opacity-50"
                    >
                      {isPreviewingSlots ? 'Checking…' : 'Check Open Slots'}
                    </button>
                  </div>
                  {schedulingPreviewSlots !== null && (
                    <div className="p-2 bg-slate-50 dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 space-y-1">
                      {schedulingPreviewSlots.length === 0 ? (
                        <p className="text-[10px] text-slate-400 italic">No free slots found.</p>
                      ) : (
                        schedulingPreviewSlots.map((s) => (
                          <div
                            key={s.id}
                            className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium"
                          >
                            ✓ Propose: "{s.spokenLabel}"
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Accordion: Intelligence & Response Style */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('intelligence')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-500" /> Intelligence & Response Style
                </span>
                {accordionState.intelligence ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              <HelpMark topic="prompt.intelligence" />
            </div>
            {!accordionState.intelligence && (
              <p data-testid="section-summary-intelligence" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.intelligence}>{sectionSummary.intelligence}</p>
            )}
            {accordionState.intelligence && (
              <div className="mt-3 space-y-4 text-xs text-slate-600 dark:text-slate-400">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Response Style</span>
                    <span className="text-[10px] font-mono text-amber-600 font-bold capitalize">{responseStyle}</span>
                  </div>
                  <p className="text-[10px] text-slate-500 mb-2">Controls turn length and persona conversational structure.</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {([
                      { id: 'concise', label: 'Concise', desc: '1-2 brief turns' },
                      { id: 'balanced', label: 'Balanced', desc: '2-3 sentences' },
                      { id: 'consultative', label: 'Consultative', desc: '3-4 structured sentences' },
                    ] as const).map(s => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setResponseStyle(s.id)}
                        className={`p-2 rounded-lg text-left transition-all border ${
                          responseStyle === s.id
                            ? 'bg-amber-500/10 border-amber-500/30 text-amber-600 font-bold'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <div className="text-[11px] font-bold">{s.label}</div>
                        <div className="text-[9px] text-slate-400 font-normal leading-tight">{s.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div data-testid="conversation-style">
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Conversation Style</span>
                    <span className="text-[10px] font-mono text-amber-600 font-bold">{CONVERSATION_STYLE_OPTIONS.find(s => s.id === conversationStyle)?.label}</span>
                  </div>
                  <p className="text-[10px] text-slate-500 mb-2">How the agent sounds on calls. Every style handles questions and pushback like a person and stays polite.</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {CONVERSATION_STYLE_OPTIONS.map(s => (
                      <button
                        key={s.id}
                        type="button"
                        aria-pressed={conversationStyle === s.id}
                        onClick={() => setConversationStyle(s.id)}
                        className={`p-2 rounded-lg text-left transition-all border min-w-0 ${
                          conversationStyle === s.id
                            ? 'bg-amber-500/10 border-amber-500/30 text-amber-600 font-bold'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <div className="text-[11px] font-bold">{s.label}</div>
                        <div className="text-[9px] text-slate-400 font-normal leading-tight break-words">{s.summary}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Speed vs. Smartness Mode</span>
                    <span className="text-[10px] font-mono text-indigo-600 font-bold uppercase">{intelligenceMode}</span>
                  </div>
                  <p className="text-[10px] text-slate-500 mb-2">Toggle between immediate turn handover and multi-turn conversational reasoning.</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setIntelligenceMode('fast')}
                      className={`p-2 rounded-lg text-left transition-all border ${
                        intelligenceMode === 'fast'
                          ? 'bg-indigo-500/10 border-indigo-500/30 text-indigo-600 font-bold'
                          : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="text-[11px] font-bold">⚡ Fast Mode</div>
                      <div className="text-[9px] text-slate-400 font-normal mt-0.5">Native audio, lowest roundtrip</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setIntelligenceMode('smart')}
                      className={`p-2 rounded-lg text-left transition-all border ${
                        intelligenceMode === 'smart'
                          ? 'bg-purple-500/10 border-purple-500/30 text-purple-600 font-bold'
                          : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="text-[11px] font-bold">🧠 Smart Mode</div>
                      <div className="text-[9px] text-slate-400 font-normal mt-0.5">Deep objection analysis</div>
                    </button>
                  </div>
                </div>

                {/* Built-in Conversation Skills & Industry Overlay */}
                <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Industry & Conversation Skills Layer</span>
                    <span className="text-[10px] font-mono text-emerald-600 font-bold uppercase">v1.0.0 Built-in</span>
                  </div>
                  <p className="text-[10px] text-slate-500">
                    Platform-level intelligence (active listening, objection handling, closing) is automatically injected for every call.
                  </p>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Industry Sector
                    </label>
                    <select
                      value={industry}
                      onChange={(e) => setIndustry(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-medium focus:outline-none"
                    >
                      <option value="sales">Sales / Lead-gen</option>
                      <option value="support">Customer Support</option>
                      <option value="bfsi">BFSI (Banking, Financial Services & Insurance)</option>
                      <option value="healthcare">Healthcare</option>
                      <option value="real_estate">Real Estate</option>
                      <option value="recruitment">Recruitment / HR</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div className="p-2 bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/60 dark:border-emerald-800/40 rounded-md text-[11px] text-emerald-800 dark:text-emerald-300">
                    <div className="font-semibold flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                      Active Overlay: {industry.replace('_', ' ').toUpperCase()}
                    </div>
                    {industry === 'bfsi' && (
                      <div className="text-[10px] text-emerald-700 dark:text-emerald-400 mt-1">
                        Strict BFSI compliance active: OTP protection, no guaranteed returns, debt distress escalation.
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Accordion 3: Speech Settings */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('speech')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2">
                  <Volume2 className="w-4 h-4 text-purple-500" /> Speech Settings
                </span>
                {accordionState.speech ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              <HelpMark topic="prompt.speech" />
            </div>
            {!accordionState.speech && (
              <p data-testid="section-summary-speech" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.speech}>{sectionSummary.speech}</p>
            )}
            {accordionState.speech && (
              <div className="mt-3 space-y-3.5 text-xs text-slate-600 dark:text-slate-400">
                {/* Speed Rate */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Speech Speed</span>
                    <span className="font-mono font-bold text-purple-600 dark:text-purple-400">{speechSpeed.toFixed(1)}x</span>
                  </div>
                  <input
                    type="range"
                    min="0.8"
                    max="1.4"
                    step="0.05"
                    value={speechSpeed}
                    onChange={(e) => setSpeechSpeed(parseFloat(e.target.value))}
                    className="w-full accent-purple-600"
                  />
                  <p className="mt-1 text-[10px] text-slate-400">
                    Tells the AI voice to speak slower or faster. It is guidance to the voice, not an exact rate.
                  </p>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>0.8x Slow</span>
                    <span>1.0x Normal</span>
                    <span>1.4x Fast</span>
                  </div>
                </div>

                {/* Responsiveness / Silence Duration */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Responsiveness (Silence Window)</span>
                    <span className="font-mono font-bold text-purple-600 dark:text-purple-400">{responsivenessMs}ms</span>
                  </div>
                  <input
                    type="range"
                    min="400"
                    max="1500"
                    step="50"
                    value={responsivenessMs}
                    onChange={(e) => setResponsivenessMs(parseInt(e.target.value, 10))}
                    className="w-full accent-purple-600"
                  />
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>400ms Quick</span>
                    <span>500ms Balanced</span>
                    <span>1500ms Patient</span>
                  </div>
                </div>

                {/* Interruption Sensitivity */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Interruption Sensitivity
                  </label>
                  <select
                    value={interruptionSensitivity}
                    onChange={(e) => setInterruptionSensitivity(e.target.value as 'HIGH' | 'LOW')}
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-purple-500"
                  >
                    <option value="LOW">Normal: ignores background noise, stops when the caller talks (recommended)</option>
                    <option value="HIGH">High: stops at any sound (quiet rooms only)</option>
                  </select>
                </div>

                {/* Backchanneling */}
                <div className="flex items-center justify-between pt-1">
                  <div>
                    <span className="block font-semibold text-slate-700 dark:text-slate-300">Natural Backchanneling</span>
                    <span className="text-[10px] text-slate-400">Agent uses brief acknowledgments ("mm-hmm", "I see")</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBackchannelingEnabled(!backchannelingEnabled)}
                    className={`w-9 h-5 rounded-full transition-colors relative ${
                      backchannelingEnabled ? 'bg-purple-600' : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                        backchannelingEnabled ? 'left-4.5' : 'left-0.5'
                      }`}
                    />
                  </button>
                </div>

                {/* Volume Gain */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Playback Volume</span>
                    <span className="font-mono font-bold text-purple-600 dark:text-purple-400">{Math.round(speechVolume * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min="0.5"
                    max="2.0"
                    step="0.1"
                    value={speechVolume}
                    onChange={(e) => setSpeechVolume(parseFloat(e.target.value))}
                    className="w-full accent-purple-600"
                  />
                  <p className="mt-1 text-[10px] text-slate-400">
                    Changes the preview loudness here. On calls it guides the voice to sound softer or more projected.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Accordion 4: Realtime Transcription Settings */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('transcription')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-blue-500" /> Realtime Transcription Settings
                </span>
                {accordionState.transcription ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              <HelpMark topic="prompt.transcription" />
            </div>
            {!accordionState.transcription && (
              <p data-testid="section-summary-transcription" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.transcription}>{sectionSummary.transcription}</p>
            )}
            {accordionState.transcription && (
              <div className="mt-3 space-y-3 text-xs text-slate-600 dark:text-slate-400">
                {/* Active Provider Badge */}
                <div className="p-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg flex items-center justify-between">
                  <div>
                    <span className="font-semibold block text-slate-800 dark:text-slate-200">Gemini Native Audio ASR</span>
                    <span className="text-[10px] text-slate-400">Bi-directional streaming (real-time)</span>
                  </div>
                  <span className="px-2 py-0.5 bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 rounded text-[10px] font-medium">
                    Active
                  </span>
                </div>

                {/* Boosted Keywords List */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Boosted Keywords / Technical Vocabulary
                  </label>
                  <input
                    type="text"
                    value={boostedKeywords}
                    onChange={(e) => setBoostedKeywords(e.target.value)}
                    placeholder="e.g. Claritiy, Invisalign, Dr. Smith, Model-X (comma separated)"
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                  <p className="mt-1 text-[10px] text-slate-400">
                    Comma-separated names, brands or jargon. The AI is told to listen for and pronounce these carefully (guidance, not a hard speech-recognition setting).
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Accordion 5: Call Settings */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('callSettings')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2">
                  <PhoneCall className="w-4 h-4 text-green-500" /> Call Settings
                </span>
                {accordionState.callSettings ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              <HelpMark topic="prompt.callSettings" />
            </div>
            {!accordionState.callSettings && (
              <p data-testid="section-summary-callSettings" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.callSettings}>{sectionSummary.callSettings}</p>
            )}
            {accordionState.callSettings && (
              <div className="mt-3 space-y-3.5 text-xs text-slate-600 dark:text-slate-400">
                {/* AI Hangup / End Call Tool Toggle */}
                <div className="pt-1">
                  <div className="flex items-center justify-between mb-1">
                    <div>
                      <span className="font-semibold text-slate-700 dark:text-slate-300">Enable AI End Call Tool</span>
                      <p className="text-[10px] text-slate-400">Allows AI agent to conclude and terminate the call via end_call tool</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setEndCallToolEnabled(!endCallToolEnabled)}
                      className={`w-9 h-5 rounded-full transition-colors relative ${
                        endCallToolEnabled ? 'bg-green-600' : 'bg-slate-300 dark:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                          endCallToolEnabled ? 'left-4.5' : 'left-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Auto-Hangup on Farewell / Goodbye */}
                <div className="pt-1">
                  <div className="flex items-center justify-between mb-1">
                    <div>
                      <span className="font-semibold text-slate-700 dark:text-slate-300">Auto-Hangup on Goodbye</span>
                      <p className="text-[10px] text-slate-400">Carrier watchdog disconnects phone line after AI farewell</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setEndOnGoodbyeEnabled(!endOnGoodbyeEnabled)}
                      className={`w-9 h-5 rounded-full transition-colors relative ${
                        endOnGoodbyeEnabled ? 'bg-green-600' : 'bg-slate-300 dark:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                          endOnGoodbyeEnabled ? 'left-4.5' : 'left-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Closing Farewell Message */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Closing Farewell Message
                  </label>
                  <input
                    type="text"
                    value={closingMessage}
                    onChange={(e) => setClosingMessage(e.target.value)}
                    placeholder="Thank you for your time. Have a wonderful day!"
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-green-500"
                  />
                  <p className="mt-1 text-[10px] text-slate-400">
                    Spoken by the agent right before ending the call session.
                  </p>
                </div>

                {/* Call recording (consent notice is always played first) */}
                <div className="pt-1 border-t border-slate-200 dark:border-slate-700">
                  <label className="flex items-center justify-between gap-3 font-semibold text-slate-700 dark:text-slate-300">
                    <span>Record calls</span>
                    <input type="checkbox" data-testid="recording-enabled" checked={recordingEnabled} onChange={(e) => setRecordingEnabled(e.target.checked)} className="rounded border-slate-300 text-green-600 focus:ring-green-500" />
                  </label>
                  <p className="mt-1 text-[10px] text-slate-400">Callers first hear a short notice that the call is recorded. Recordings are kept 90 days and played only from your dashboard.</p>
                  {recordingEnabled && (
                    <input
                      type="text"
                      value={recordingNotice}
                      maxLength={200}
                      onChange={(e) => setRecordingNotice(e.target.value)}
                      placeholder="This call is recorded for quality and training purposes."
                      className="mt-2 w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-green-500"
                    />
                  )}
                  {recordingEnabled && <p className="mt-1 text-[10px] text-slate-400">Optional custom notice (must mention recording; otherwise the standard notice is used).</p>}
                </div>

                {/* Max Call Duration Limit */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Max Call Duration Limit</span>
                    <span className="font-mono font-bold text-green-600 dark:text-green-400">{maxCallDurationMins} mins</span>
                  </div>
                  <input
                    type="range"
                    min="1"
                    max="60"
                    step="1"
                    value={maxCallDurationMins}
                    onChange={(e) => setMaxCallDurationMins(parseInt(e.target.value, 10))}
                    className="w-full accent-green-600"
                  />
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>1 min</span>
                    <span>30 mins</span>
                    <span>60 mins</span>
                  </div>
                </div>

                {/* End Call on Silence */}
                <div className="pt-1">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">End Call on Silence</span>
                    <button
                      type="button"
                      onClick={() => setEndOnSilenceEnabled(!endOnSilenceEnabled)}
                      className={`w-9 h-5 rounded-full transition-colors relative ${
                        endOnSilenceEnabled ? 'bg-green-600' : 'bg-slate-300 dark:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                          endOnSilenceEnabled ? 'left-4.5' : 'left-0.5'
                        }`}
                      />
                    </button>
                  </div>
                  {endOnSilenceEnabled && (
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-[11px] text-slate-500">Disconnect after</span>
                      <input
                        type="number"
                        min="5"
                        max="120"
                        value={endCallSilenceSec}
                        onChange={(e) => setEndCallSilenceSec(parseInt(e.target.value, 10) || 30)}
                        className="w-16 px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-center text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-green-500 font-mono"
                      />
                      <span className="text-[11px] text-slate-500">seconds of silence</span>
                    </div>
                  )}
                </div>

                {/* Voicemail Detection (Honesty: Telephony carrier AMD integration pending) */}
                <div className="pt-1 opacity-80">
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">Answering Machine / Voicemail</span>
                      <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                        Coming soon
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled
                      className="w-9 h-5 rounded-full bg-slate-300 dark:bg-slate-700 relative opacity-50 cursor-not-allowed"
                      title="Carrier AMD integration in progress"
                    >
                      <span className="w-4 h-4 rounded-full bg-white absolute top-0.5 left-0.5" />
                    </button>
                  </div>
                  <p className="text-[10px] text-slate-400">
                    Carrier-level tone & beep detection is currently in beta pipeline and will be available in the upcoming release.
                  </p>
                </div>

                {/* DNC Opt-Out Keywords */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Opt-Out / DNC Keywords
                  </label>
                  <input
                    type="text"
                    value={optOutKeywords}
                    onChange={(e) => setOptOutKeywords(e.target.value)}
                    placeholder="stop, unsubscribe, do not call, remove me"
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-green-500"
                  />
                  <p className="mt-1 text-[10px] text-slate-400">
                    Triggers polite acknowledgment and immediate call termination on match.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Accordion 6: Post-Call Data Extraction */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('postCall')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-amber-500" /> Post-Call Data Extraction ({postCallFields.length})
                </span>
                {accordionState.postCall ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              <HelpMark topic="prompt.postCall" />
            </div>
            {!accordionState.postCall && (
              <p data-testid="section-summary-postCall" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.postCall}>{sectionSummary.postCall}</p>
            )}
            {accordionState.postCall && (
              <div className="mt-3 space-y-3.5 text-xs text-slate-600 dark:text-slate-400">
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  After every call the AI fills in these fields from the conversation. Results appear in <strong>Call Reports</strong> (open a call → Fields) and in the <code>call_analyzed</code> webhook.
                </p>
                {/* Custom Summary Prompt */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Call Summary Instructions
                  </label>
                  <textarea
                    rows={2}
                    value={summaryPrompt}
                    onChange={(e) => setSummaryPrompt(e.target.value)}
                    placeholder="Custom prompt for generating call summaries..."
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-amber-500 text-xs resize-y"
                  />
                </div>

                {/* Structured Extraction Fields */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Custom Extraction Schema</span>
                    <span className="text-[10px] text-slate-400">{postCallFields.length} field(s)</span>
                  </div>

                  {postCallFields.length === 0 ? (
                    <div className="p-2.5 bg-slate-50 dark:bg-slate-800/50 rounded-lg text-center text-slate-400 italic">
                      No custom extraction fields configured.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {postCallFields.map((field) => (
                        <div
                          key={field.id}
                          className="p-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 mb-0.5">
                              <span className="font-mono font-semibold text-amber-700 dark:text-amber-300 text-[11px]">{field.name}</span>
                              <span className="px-1.5 py-0.2 bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 rounded text-[9px] font-mono">
                                {field.type}
                              </span>
                            </div>
                            <p className="text-[10px] text-slate-500 truncate">{field.description}</p>
                            {field.type === 'enum' && field.options && field.options.length > 0 && (
                              <p className="text-[9px] font-mono text-slate-400 mt-0.5">Choices: [{field.options.join(', ')}]</p>
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEditFieldModal(field)}
                              className="p-1 text-slate-400 hover:text-amber-600 dark:hover:text-amber-400 transition-colors"
                              title="Edit Field"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteField(field.id)}
                              className="p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
                              title="Delete Field"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={openAddFieldModal}
                    className="mt-2 w-full py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-900/30 transition-colors flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Extraction Field
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Accordion 7: Security & Fallback Settings */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('security')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2">
                  <Shield className="w-4 h-4 text-rose-500" /> Security & Fallback Settings
                </span>
                {accordionState.security ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              <HelpMark topic="prompt.security" />
            </div>
            {!accordionState.security && (
              <p data-testid="section-summary-security" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.security}>{sectionSummary.security}</p>
            )}
            {accordionState.security && (
              <div className="mt-3 space-y-3.5 text-xs text-slate-600 dark:text-slate-400">
                {/* PII Redaction Categories */}
                <div>
                  <span className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Redact personal data from saved transcripts
                  </span>
                  <p className="text-[11px] text-slate-500 mb-1.5 leading-relaxed">
                    Selected items are replaced with [REDACTED …] before the transcript is stored, so call history, reports, exports and post-call extraction never contain them. The AI still hears the caller normally during the call.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: 'phone', label: 'Phone numbers' },
                      { id: 'email', label: 'Email addresses' },
                      { id: 'aadhaar', label: 'Aadhaar numbers' },
                      { id: 'pan', label: 'PAN numbers' },
                      { id: 'credit_card', label: 'Card numbers' },
                    ].map((cat) => {
                      const isChecked = piiCategories.includes(cat.id);
                      return (
                        <label
                          key={cat.id}
                          className={`p-2 rounded-lg border flex items-center gap-2 cursor-pointer transition-colors ${
                            isChecked
                              ? 'bg-rose-50/60 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => togglePiiCategory(cat.id)}
                            className="w-3.5 h-3.5 rounded text-rose-600 focus:ring-rose-500"
                          />
                          <span className="font-semibold text-[11px]">{cat.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* The old fallback model / voice / retry controls were removed: nothing on the
                    server read them (audit A8). Failover is handled by the platform. */}
                <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-500">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">Automatic failover:</span> if the voice AI connection drops during a call, the platform reconnects automatically. No setup is needed.
                </div>
              </div>
            )}
          </div>

          {/* Accordion 8: Webhook Settings */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('webhooks')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-sky-500" /> Webhook Settings
                </span>
                {accordionState.webhooks ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              <HelpMark topic="prompt.webhooks" />
            </div>
            {!accordionState.webhooks && (
              <p data-testid="section-summary-webhooks" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.webhooks}>{sectionSummary.webhooks}</p>
            )}
            {accordionState.webhooks && (
              <div className="mt-3 space-y-3.5 text-xs text-slate-600 dark:text-slate-400">
                {hasPaidPlan === false && <PaidPlanNotice feature="Webhooks" testId="webhooks-paid-plan-notice" newTab />}
                <p className="text-[11px] text-slate-500">
                  Sends call events to any URL, for example an n8n Webhook node, a Zapier &quot;Catch Hook&quot; or a Make custom webhook.
                </p>
                {/* Webhook Endpoint URL */}
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Agent Endpoint Webhook URL
                  </label>
                  <input
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://api.yourdomain.com/webhooks/voice"
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-sky-500 font-mono text-[11px]"
                  />
                </div>

                {/* Event Subscriptions */}
                <div>
                  <span className="block font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Subscribed Event Triggers
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: 'call_started', label: 'call_started' },
                      { id: 'call_ended', label: 'call_ended' },
                      { id: 'call_analyzed', label: 'call_analyzed' },
                      { id: 'transcript_updated', label: 'transcript_updated' },
                    ].map((evt) => {
                      const isSubscribed = webhookEvents.includes(evt.id);
                      return (
                        <label
                          key={evt.id}
                          className={`p-2 rounded-lg border flex items-center gap-2 cursor-pointer transition-colors ${
                            isSubscribed
                              ? 'bg-sky-50/60 dark:bg-sky-950/30 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isSubscribed}
                            onChange={() => toggleWebhookEvent(evt.id)}
                            className="w-3.5 h-3.5 rounded text-sky-600 focus:ring-sky-500"
                          />
                          <span className="font-mono font-semibold text-[10px]">{evt.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Secret Signing Key */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-semibold text-slate-700 dark:text-slate-300">
                      HMAC-SHA256 Secret Signing Key
                    </label>
                    <button
                      type="button"
                      onClick={generateWebhookSecret}
                      className="text-[10px] font-semibold text-sky-600 dark:text-sky-400 hover:underline"
                    >
                      Generate Secret
                    </button>
                  </div>
                  <input
                    type="text"
                    value={webhookSecret}
                    onChange={(e) => setWebhookSecret(e.target.value)}
                    placeholder="whsec_..."
                    className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-sky-500 font-mono text-[11px]"
                  />
                  <p className="mt-1 text-[10px] text-slate-400">
                    Used to generate HMAC-SHA256 signature passed in X-Claritiy-Signature header.
                  </p>
                </div>

                {/* Custom Headers Builder */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">Custom Delivery Headers</span>
                    <button
                      type="button"
                      onClick={addHeaderRow}
                      className="text-[10px] font-semibold text-sky-600 dark:text-sky-400 hover:underline flex items-center gap-0.5"
                    >
                      <Plus className="w-3 h-3" /> Add Header
                    </button>
                  </div>

                  {webhookHeaders.length === 0 ? (
                    <div className="p-2 bg-slate-50 dark:bg-slate-800/50 rounded-lg text-center text-slate-400 italic text-[11px]">
                      No custom headers added.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {webhookHeaders.map((header, idx) => (
                        <div key={idx} className="flex items-center gap-1.5">
                          <input
                            type="text"
                            placeholder="Header (Authorization)"
                            value={header.key}
                            onChange={(e) => updateHeaderRow(idx, 'key', e.target.value)}
                            className="flex-1 px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-800 dark:text-slate-200 font-mono text-[10px]"
                          />
                          <input
                            type="text"
                            placeholder="Value (Bearer token...)"
                            value={header.value}
                            onChange={(e) => updateHeaderRow(idx, 'value', e.target.value)}
                            className="flex-1 px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded text-slate-800 dark:text-slate-200 font-mono text-[10px]"
                          />
                          <button
                            type="button"
                            onClick={() => removeHeaderRow(idx)}
                            className="p-1 text-slate-400 hover:text-rose-500 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Accordion 9: MCPs */}
          <div className="p-3">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => toggleAccordion('mcps')}
                className="flex-1 min-w-0 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-200"
              >
                <span className="flex items-center gap-2">
                  <Radio className="w-4 h-4 text-cyan-500" /> MCPs ({mcpServers.length})
                </span>
                {accordionState.mcps ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              <HelpMark topic="prompt.mcp" />
            </div>
            {!accordionState.mcps && (
              <p data-testid="section-summary-mcps" className="mt-1 ml-6 text-[11px] text-slate-500 dark:text-slate-400 truncate" title={sectionSummary.mcps}>{sectionSummary.mcps}</p>
            )}
            {accordionState.mcps && (
              <div className="mt-3 space-y-3.5 text-xs text-slate-600 dark:text-slate-400">
                {hasPaidPlan === false && <PaidPlanNotice feature="MCP connections" testId="mcp-paid-plan-notice" newTab />}
                <p className="text-[11px] text-slate-500">
                  Connect external Model Context Protocol (MCP) servers for live dynamic tool discovery, for example an n8n MCP Server Trigger or Zapier MCP.
                </p>

                {mcpServers.length === 0 ? (
                  <div className="p-2.5 bg-slate-50 dark:bg-slate-800/50 rounded-lg text-center text-slate-400 italic text-[11px]">
                    No external MCP endpoints connected.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {mcpServers.map((server) => (
                      <div
                        key={server.id}
                        className="p-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 mb-0.5">
                            <span className="font-bold text-slate-800 dark:text-slate-200 text-xs">{server.name}</span>
                            <span className="px-1.5 py-0.2 bg-cyan-100 dark:bg-cyan-950/50 text-cyan-700 dark:text-cyan-300 rounded text-[9px] font-mono uppercase">
                              {server.transport}
                            </span>
                          </div>
                          <p className="font-mono text-[10px] text-slate-500 truncate">{server.url}</p>
                          {server.apiKey && (
                            <span className="text-[9px] font-mono text-emerald-600 dark:text-emerald-400">
                              Auth token configured
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditMcpModal(server)}
                            className="p-1 text-slate-400 hover:text-cyan-600 dark:hover:text-cyan-400 transition-colors"
                            title="Edit MCP Server"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteMcp(server.id)}
                            className="p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
                            title="Delete MCP Server"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={openAddMcpModal}
                  className="w-full py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-cyan-600 dark:text-cyan-400 hover:bg-cyan-50 dark:hover:bg-cyan-900/30 transition-colors flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Add MCP Server Endpoint
                </button>
              </div>
            )}
          </div>
        </div>

        {/* ── COLUMN 3: INTERACTIVE PLAYGROUND & TEST SUITE (RIGHT 3 COLS = 25%) ──────────────────────────── */}
        <div className={`xl:col-span-3 bg-white dark:bg-slate-900 flex-col overflow-hidden ${
          mobileStudioTab === 'test' ? 'flex' : 'hidden xl:flex'
        }`}>
          {/* Playground Header Tabs */}
          <div className="p-2 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-1 bg-slate-50/50 dark:bg-slate-900">
            <div className="flex gap-1">
              <button
                onClick={() => setTestTab('audio')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${
                  testTab === 'audio'
                    ? 'bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 font-bold shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Test Audio
              </button>
              <button
                onClick={() => setTestTab('llm')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${
                  testTab === 'llm'
                    ? 'bg-white dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 font-bold shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Test LLM
              </button>
              <button
                onClick={() => setTestTab('testLab')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all ${
                  testTab === 'testLab'
                    ? 'bg-white dark:bg-slate-800 text-purple-600 dark:text-purple-400 font-bold shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Test Lab
              </button>
            </div>
            <HelpMark topic={testTab === 'audio' ? 'prompt.testAudio' : testTab === 'llm' ? 'prompt.testLlm' : 'prompt.testLab'} />
          </div>

          {/* Playground Body Content */}
          <div className="flex-1 p-4 overflow-y-auto flex flex-col">
            {testTab === 'audio' && (
              <div className="flex-1 flex flex-col items-center justify-center space-y-6 text-center">
                {/* Big Microphone Icon */}
                <div
                  className={`w-20 h-20 rounded-full flex items-center justify-center transition-all ${
                    isTestActive
                      ? 'bg-indigo-600 text-white animate-pulse ring-8 ring-indigo-100 dark:ring-indigo-950'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-400'
                  }`}
                >
                  <Mic className="w-8 h-8" />
                </div>

                {/* Status and Error */}
                {testError && (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-600 text-xs rounded-lg max-w-xs">
                    {testError}
                  </div>
                )}

                {latency !== null && isTestActive && (
                  <div className="text-[11px] font-mono text-emerald-600 font-bold">
                    ⚡ Real-time Latency: {latency}ms
                  </div>
                )}

                {/* Free plan: the 30 free test minutes are shared by desktop tests and test calls. */}
                {freeTest && !isTestActive && (
                  <p data-testid="free-test-minutes" className="text-[11px] text-slate-500 dark:text-slate-400 max-w-xs">
                    Free plan: {freeTestLeftText(freeTest)}, for Run Test here and test calls on a number you connect.
                  </p>
                )}

                {/* Run Test Action Button */}
                {!isTestActive ? (
                  <button
                    onClick={startWebsocketsTestCall}
                    className="px-6 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-indigo-500 text-slate-800 dark:text-slate-200 font-semibold text-xs rounded-xl shadow-sm flex items-center gap-2 transition-all"
                  >
                    <Play className="w-4 h-4 text-indigo-600" /> Run Test
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={stopWebsocketsTestCall}
                      className="px-4 py-2 bg-rose-600 text-white font-semibold text-xs rounded-xl shadow-sm flex items-center gap-2 hover:bg-rose-700 transition-all"
                      title="End the active test session immediately"
                    >
                      <Pause className="w-4 h-4" /> End Test Call
                    </button>
                    <button
                      onClick={() => {
                        setTranscriptTurns((prev) => [
                          ...prev,
                          { speaker: 'agent', text: closingMessage || 'Thank you for your time. Have a wonderful day! Goodbye.' }
                        ]);
                        setTimeout(() => {
                          stopWebsocketsTestCall();
                        }, 1000);
                      }}
                      className="px-4 py-2 bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 font-semibold text-xs rounded-xl shadow-sm flex items-center gap-2 hover:bg-amber-500/20 transition-all"
                      title="Test the goodbye auto-hangup flow"
                    >
                      <PhoneOff className="w-4 h-4" /> Test End Call (Say Goodbye)
                    </button>
                  </div>
                )}

                {/* Live Transcript Stream */}
                {transcriptTurns.length > 0 && (
                  <div className="w-full text-left space-y-2 mt-4 max-h-48 overflow-y-auto border-t border-slate-100 dark:border-slate-800 pt-3">
                    {transcriptTurns.map((turn, i) => (
                      <div key={i} className="text-xs">
                        <span className="font-bold text-slate-500 uppercase text-[10px]">
                          {turn.speaker === 'user' ? 'Caller' : 'Agent'}:
                        </span>{' '}
                        <span className="text-slate-800 dark:text-slate-200">{turn.text}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {testTab === 'llm' && (
              <div className="flex-1 flex flex-col overflow-hidden space-y-3">
                <div className="flex-1 overflow-y-auto space-y-2 p-2 bg-slate-50 dark:bg-slate-800/40 rounded-xl">
                  {llmResponses.map((res, idx) => (
                    <div
                      key={idx}
                      className={`p-2.5 rounded-lg text-xs max-w-[85%] ${
                        res.sender === 'user'
                          ? 'ml-auto bg-indigo-600 text-white'
                          : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {res.text}
                    </div>
                  ))}
                  {isLlmLoading && (
                    <div className="text-xs text-slate-400 italic p-2">Agent generating response...</div>
                  )}
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={llmQuery}
                    onChange={(e) => setLlmQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleSendLlmTest()}
                    placeholder="Test prompt query..."
                    className="flex-1 px-3 py-2 bg-slate-100 dark:bg-slate-800 text-xs rounded-xl focus:outline-none"
                  />
                  <button
                    onClick={handleSendLlmTest}
                    className="p-2 bg-[var(--cv-primary)] text-white rounded-xl hover:bg-[var(--cv-primary-hover)]"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {testTab === 'testLab' && (
              <div className="flex-1 flex flex-col overflow-hidden space-y-3">
                <div className="p-3 rounded-xl bg-purple-500/10 border border-purple-500/20 text-xs" data-testid="test-lab-panel">
                  <div className="font-bold text-purple-600 dark:text-purple-400 flex items-center gap-1.5 mb-1">
                    <Sparkles className="w-3.5 h-3.5" /> Test your agent before going live
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    The AI plays your agent using its <strong>saved</strong> prompt and talks to simulated callers, then grades each conversation for objection handling, accuracy, compliance (honouring "stop calling", saying it is an AI), next step and tone. Uses AI credits, not call minutes.
                  </p>
                </div>

                {isDirty && currentAgentId && (
                  <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[11px] text-amber-700 dark:text-amber-300">
                    You have unsaved changes. Test Lab tests the last saved version — save first to test your latest prompt.
                  </div>
                )}

                <div>
                  <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Callers to test</p>
                  <div className="flex flex-wrap gap-1.5">
                    {([
                      ['hesitant', 'Hesitant'],
                      ['price_sensitive', 'Price-sensitive'],
                      ['angry', 'Upset / opt-out'],
                      ['rushed', 'Busy'],
                      ['hinglish_speaker', 'Hinglish'],
                    ] as const).map(([key, label]) => {
                      const on = testLabPersonas.includes(key);
                      return (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={on}
                          onClick={() => setTestLabPersonas(prev => on ? prev.filter(p => p !== key) : [...prev, key])}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${on ? 'bg-purple-600 text-white border-purple-600' : 'bg-white dark:bg-slate-900 text-slate-500 border-slate-200 dark:border-slate-700'}`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleRunTestLab}
                  disabled={isTestLabRunning || !currentAgentId || testLabPersonas.length === 0}
                  className="w-full py-2.5 px-3 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 shadow-sm disabled:opacity-50 transition-all"
                >
                  {isTestLabRunning ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      Testing {testLabPersonas.length} caller{testLabPersonas.length === 1 ? '' : 's'}… (about a minute)
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" /> {currentAgentId ? 'Run Test Lab' : 'Save the agent to run Test Lab'}
                    </>
                  )}
                </button>

                {testLabError && (
                  <div role="alert" className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                    <span>{testLabError}</span>
                  </div>
                )}

                {testLabRun ? (
                  <div className="flex-1 overflow-y-auto space-y-3 pr-1" data-testid="test-lab-results">
                    <div className="p-3 rounded-xl border border-border/50 bg-slate-50 dark:bg-slate-800/40 text-center">
                      <p className="text-[10px] font-bold text-muted-foreground uppercase">Average score · {formatTestLabDate(testLabRun.createdAt)}</p>
                      <div className="flex items-center justify-center gap-2 mt-1 flex-wrap">
                        <span className={`text-2xl font-bold ${testLabRun.averageScore >= 80 ? 'text-emerald-500' : 'text-amber-500'}`}>
                          {testLabRun.averageScore} / 100
                        </span>
                        <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                          testLabRun.passed
                            ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20'
                            : 'bg-rose-500/10 text-rose-600 border border-rose-500/20'
                        }`}>
                          {testLabRun.passed ? 'PASSED — ready to go live' : 'NEEDS WORK'}
                        </span>
                      </div>
                    </div>

                    <div className="space-y-2">
                      {testLabRun.results.map((res) => (
                        <div key={res.persona} data-testid="test-lab-persona" className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-800 dark:text-slate-200">{res.name}</span>
                            {res.status === 'error' ? (
                              <span className="font-semibold text-amber-600 text-[11px]">Not completed</span>
                            ) : (
                              <span className={`font-mono font-bold ${res.passed ? 'text-emerald-500' : 'text-rose-500'}`}>
                                {res.score} / 100 {res.passed ? '✓' : '✗'}
                              </span>
                            )}
                          </div>
                          {res.status === 'error' ? (
                            <p className="text-[11px] text-amber-700 dark:text-amber-300">{res.error}</p>
                          ) : res.dimensionScores && (
                            <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10px] text-slate-500 pt-1 border-t border-slate-100 dark:border-slate-800">
                              <div>Objections: {res.dimensionScores.objectionHandling}/100</div>
                              <div>Accuracy: {res.dimensionScores.accuracy}/100</div>
                              <div className={res.dimensionScores.compliance < 90 ? 'text-rose-500 font-semibold' : ''}>Compliance: {res.dimensionScores.compliance}/100</div>
                              <div>Next step: {res.dimensionScores.nextStep}/100</div>
                              <div>Tone: {res.dimensionScores.tone}/100</div>
                            </div>
                          )}
                          {res.issues.length > 0 && (
                            <ul className="list-disc pl-4 space-y-0.5 text-[10px] text-rose-600 dark:text-rose-400">
                              {res.issues.map((issue, i) => <li key={i} className="break-words">{issue}</li>)}
                            </ul>
                          )}
                          {res.transcript.length > 0 && (
                            <div>
                              <button
                                type="button"
                                onClick={() => setOpenTranscript(openTranscript === res.persona ? null : res.persona)}
                                className="text-[11px] font-semibold text-purple-600 dark:text-purple-400 hover:underline"
                              >
                                {openTranscript === res.persona ? 'Hide conversation' : 'Show conversation'}
                              </button>
                              {openTranscript === res.persona && (
                                <div className="mt-1.5 space-y-1.5" data-testid="test-lab-transcript">
                                  {res.transcript.map((t, i) => (
                                    <div key={i} className={`p-2 rounded-lg text-[11px] leading-snug break-words ${t.speaker === 'agent' ? 'bg-purple-50 dark:bg-purple-950/30 text-slate-700 dark:text-slate-200' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>
                                      <span className="font-bold">{t.speaker === 'agent' ? 'Agent' : 'Caller'}:</span> {t.text}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-slate-400 text-xs">
                    <Sparkles className="w-8 h-8 text-slate-300 dark:text-slate-700 mb-2" />
                    <p className="font-semibold text-slate-600 dark:text-slate-300">No test run yet</p>
                    <p className="text-[11px] text-slate-400 mt-1 max-w-xs">
                      Choose the callers to test and press "Run Test Lab".
                    </p>
                  </div>
                )}

                {testLabHistory.length > 0 && (
                  <div className="pt-1">
                    <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">Previous runs</p>
                    <div className="space-y-1" data-testid="test-lab-history">
                      {testLabHistory.map((h) => (
                        <button
                          key={h.runId}
                          type="button"
                          onClick={() => handleOpenTestLabRun(h.runId)}
                          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-[11px] transition-colors ${testLabRun?.runId === h.runId ? 'border-purple-400 bg-purple-50/50 dark:bg-purple-950/20' : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'}`}
                        >
                          <span className="text-slate-500">{formatTestLabDate(h.createdAt)} · {h.personaCount} caller{h.personaCount === 1 ? '' : 's'}</span>
                          <span className={`font-mono font-bold ${h.passed ? 'text-emerald-500' : 'text-rose-500'}`}>{h.averageScore}/100</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── U7: Sticky footer on every screen size: saved status, Call me, Save, Publish ── */}
      <div data-testid="editor-footer" className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2.5 flex items-center justify-between gap-2 z-20 flex-shrink-0">
        <div className="flex items-center gap-1.5 min-w-0" data-testid="editor-save-status" aria-live="polite">
          {isDirty ? (
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[11px] font-bold border border-amber-500/20 truncate">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
              Unsaved changes
            </span>
          ) : showSavedToast ? (
            <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 truncate">Saved ✓</span>
          ) : lastSavedTs ? (
            <span className="text-[11px] text-slate-500 font-medium truncate" title={formatDateTime(new Date(lastSavedTs))}>
              Saved {savedAgo(lastSavedTs, nowTs)}
            </span>
          ) : (
            <span className="text-[11px] text-slate-500 font-medium truncate">Not saved yet</span>
          )}
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={handleCallMe}
            disabled={isSaving || isPublishing}
            title="Call your own phone with this agent (saves first if needed)"
            className="px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg flex items-center gap-1.5 disabled:opacity-40"
          >
            <Phone className="w-3.5 h-3.5" /> Call me
          </button>
          <button
            type="button"
            onClick={() => { void handleSave(); }}
            disabled={isSaving || (!isDirty && Boolean(lastSavedAt))}
            className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {isSaving ? 'Saving...' : 'Save'}
          </button>
          <button
            type="button"
            onClick={handlePublish}
            disabled={isPublishing || isSaving}
            className="px-4 py-1.5 text-xs font-bold text-white bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] rounded-lg shadow-sm disabled:opacity-50"
          >
            {isPublishing ? 'Publishing...' : 'Publish'}
          </button>
        </div>
      </div>

      {callMeAgentId && (
        <Suspense fallback={null}>
          <RealCallModal
            open
            onClose={() => setCallMeAgentId(null)}
            initialAgentId={callMeAgentId}
            rememberToNumber
          />
        </Suspense>
      )}

      {/* ── FUNCTION CONFIGURE MODAL ────────────────────────────────────── */}
      {isFunctionModalOpen && (
        <div className="fixed inset-0 z-[10000] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden flex flex-col max-h-[90vh]">
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50/50 dark:bg-slate-800/50">
              <div className="flex items-center gap-2">
                <Wrench className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">
                  {editingFunction ? 'Edit Function' : 'Add New Function'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsFunctionModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {fnFormError && (
                <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-xl text-rose-600 dark:text-rose-400 font-medium">
                  {fnFormError}
                </div>
              )}

              {/* Function Type */}
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Function Type
                </label>
                <select
                  value={fnType}
                  onChange={(e) => setFnType(e.target.value as AgentFunction['type'])}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="custom_api">Custom API (HTTP Request)</option>
                  <option value="end_call">End Call</option>
                  <option value="transfer_call">Transfer Call to a Person (phone number)</option>
                  <option value="agent_transfer">Transfer to Another Agent</option>
                  <option value="send_whatsapp">Send WhatsApp Message (approved template)</option>
                  <option value="check_calendar">Check Calendar Availability</option>
                  <option value="book_calendar">Book Calendar Appointment</option>
                  <option value="press_digit">Press Digit / IVR Navigation (Coming Soon)</option>
                </select>
              </div>

              {/* Function Name */}
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Function Name <span className="text-slate-400 font-normal">(snake_case)</span>
                </label>
                <input
                  type="text"
                  value={fnName}
                  onChange={(e) => setFnName(e.target.value)}
                  placeholder="e.g. check_inventory, end_call"
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-mono text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {/* Description */}
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Description <span className="text-slate-400 font-normal">(Instructs LLM when to invoke)</span>
                </label>
                <textarea
                  rows={2}
                  value={fnDesc}
                  onChange={(e) => setFnDesc(e.target.value)}
                  placeholder="e.g. Call this function when the user asks to check availability for an item or date."
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {/* Type-Specific Fields */}
              {fnType === 'custom_api' && (
                <>
                  <div className="grid grid-cols-4 gap-2">
                    <div className="col-span-1">
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Method</label>
                      <select
                        value={fnMethod}
                        onChange={(e) => setFnMethod(e.target.value as any)}
                        className="w-full px-2.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-mono text-slate-800 dark:text-slate-200 focus:outline-none"
                      >
                        <option value="GET">GET</option>
                        <option value="POST">POST</option>
                        <option value="PUT">PUT</option>
                        <option value="DELETE">DELETE</option>
                      </select>
                    </div>
                    <div className="col-span-3">
                      <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Endpoint URL</label>
                      <input
                        type="url"
                        value={fnUrl}
                        onChange={(e) => setFnUrl(e.target.value)}
                        placeholder="https://api.yourdomain.com/v1/action"
                        className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-mono text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      HTTP Headers <span className="text-slate-400 font-normal">(JSON string)</span>
                    </label>
                    <textarea
                      rows={2}
                      value={fnHeaders}
                      onChange={(e) => setFnHeaders(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-mono text-[11px] text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Arguments JSON Schema <span className="text-slate-400 font-normal">(Exposed to Gemini)</span>
                    </label>
                    <textarea
                      rows={5}
                      value={fnParamsJson}
                      onChange={(e) => setFnParamsJson(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-mono text-[11px] text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </>
              )}

              {fnType === 'transfer_call' && (
                <TransferCallFields targetNumber={fnTargetNumber} setTargetNumber={setFnTargetNumber} fallbackMessage={fnFallbackMessage} setFallbackMessage={setFnFallbackMessage} />
              )}

              {fnType === 'send_whatsapp' && (
                <WhatsAppFields
                  template={fnWaTemplate} setTemplate={setFnWaTemplate}
                  language={fnWaLanguage} setLanguage={setFnWaLanguage}
                  variables={fnWaVariables} setVariables={setFnWaVariables}
                  legacyText={editingFunction?.messageTemplate && !editingFunction?.whatsappTemplate ? editingFunction.messageTemplate : undefined}
                />
              )}

              {(fnType === 'check_calendar' || fnType === 'book_calendar') && (
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Calendar ID
                  </label>
                  <input
                    type="text"
                    value={fnCalendarId}
                    onChange={(e) => setFnCalendarId(e.target.value)}
                    placeholder="primary"
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-mono text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              )}

              {fnType === 'press_digit' && (
                <div className="space-y-3">
                  <div className="flex items-start gap-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl p-4">
                    <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-bold text-amber-800 dark:text-amber-300" style={{ fontFamily: "'Outfit', sans-serif" }}>
                        Press Digit / DTMF is Coming Soon
                      </p>
                      <p className="text-xs font-medium text-amber-700 dark:text-amber-400 mt-1" style={{ fontFamily: "'Outfit', sans-serif" }}>
                        This function type is currently disabled. DTMF key tone transmission via our telephony network is undergoing maintenance and cannot be executed during live calls.
                      </p>
                    </div>
                  </div>
                  <div className="opacity-50 pointer-events-none">
                    <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      DTMF Digits to Press
                    </label>
                    <input
                      disabled
                      type="text"
                      value={fnDigits}
                      placeholder="e.g. 1 or 123#"
                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-mono text-slate-800 dark:text-slate-200 cursor-not-allowed"
                    />
                  </div>
                </div>
              )}

              {fnType === 'agent_transfer' && (
                <AgentTransferFields targetAgentId={fnTargetAgentId} setTargetAgentId={setFnTargetAgentId} currentAgentId={initialAgent?.id} />
              )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsFunctionModalOpen(false)}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl font-semibold transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveFunction}
                className="px-4 py-2 bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] text-white rounded-xl font-semibold shadow-sm transition-colors flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" /> Save Function
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Post-Call Extraction Field Modal ────────────────────────────────────── */}
      {isFieldModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Sliders className="w-4 h-4 text-amber-500" />
                {editingFieldId ? 'Edit Extraction Field' : 'Add Extraction Field'}
              </h3>
              <button
                type="button"
                onClick={() => setIsFieldModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {fieldError && (
                <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 rounded-xl text-xs">
                  {fieldError}
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Field Key Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. appointment_date, user_sentiment, interested"
                  value={fieldName}
                  onChange={(e) => setFieldName(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono"
                />
                <p className="mt-1 text-[10px] text-slate-400">Unique alphanumeric key (e.g. user_intent)</p>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Field Variable Type
                </label>
                <select
                  value={fieldType}
                  onChange={(e) => setFieldType(e.target.value as any)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500"
                >
                  <option value="string">String (Text response)</option>
                  <option value="number">Number (Numeric quantity or score)</option>
                  <option value="boolean">Boolean (True / False flag)</option>
                  <option value="enum">Enum (Predefined list of choices)</option>
                </select>
              </div>

              {fieldType === 'enum' && (
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Enum Choice Options
                  </label>
                  <input
                    type="text"
                    placeholder="High, Medium, Low"
                    value={fieldOptions}
                    onChange={(e) => setFieldOptions(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono text-[11px]"
                  />
                  <p className="mt-1 text-[10px] text-slate-400">Comma-separated list of allowed option values</p>
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Extraction Description for LLM <span className="text-rose-500">*</span>
                </label>
                <textarea
                  rows={2}
                  placeholder="Instructions for LLM on how to extract this value from transcript..."
                  value={fieldDesc}
                  onChange={(e) => setFieldDesc(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsFieldModalOpen(false)}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl font-semibold transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveField}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-semibold shadow-sm transition-colors flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" /> Save Field
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MCP Server Endpoint Modal ────────────────────────────────────────── */}
      {isMcpModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
            {/* Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Radio className="w-4 h-4 text-cyan-500" />
                {editingMcpId ? 'Edit MCP Endpoint' : 'Add MCP Server Endpoint'}
              </h3>
              <button
                type="button"
                onClick={() => setIsMcpModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              {mcpError && (
                <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 rounded-xl text-xs">
                  {mcpError}
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  MCP Server Identifier Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. CRM_Tools, Inventory_DB"
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-cyan-500 font-mono"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Endpoint URL <span className="text-rose-500">*</span>
                </label>
                <input
                  type="url"
                  placeholder="https://mcp.yourdomain.com/sse"
                  value={mcpUrl}
                  onChange={(e) => setMcpUrl(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-cyan-500 font-mono"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Transport Protocol
                </label>
                <select
                  value={mcpTransport}
                  onChange={(e) => setMcpTransport(e.target.value as any)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                >
                  <option value="http">HTTP JSON-RPC POST</option>
                  <option value="sse">Server-Sent Events (SSE)</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  API Auth Token (Optional)
                </label>
                <input
                  type="password"
                  placeholder="Bearer token or secret key..."
                  value={mcpApiKey}
                  onChange={(e) => setMcpApiKey(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-cyan-500 font-mono text-[11px]"
                />
              </div>
            </div>

            {/* Footer */}
            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsMcpModalOpen(false)}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl font-semibold transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveMcp}
                className="px-4 py-2 bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl font-semibold shadow-sm transition-colors flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" /> Save Endpoint
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ── Prompt Coach Modal ── */}
      {isCoachModalOpen && (
        <div className="fixed inset-0 z-[10000] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden text-xs">
            {/* Header */}
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50/50 dark:bg-slate-800/40">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-indigo-500/10 text-indigo-600 flex items-center justify-center">
                  <Wand2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">AI Prompt Coach</h3>
                  <p className="text-[11px] text-slate-500">Turn your prompt into a clear, complete, production-ready voice-agent prompt.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsCoachModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Tabs */}
            <div className="px-6 pt-3 flex gap-1 border-b border-slate-200 dark:border-slate-800" role="tablist">
              {([['enhance', 'Enhance my prompt'], ['playbook', 'Start from a playbook']] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={coachTab === key}
                  onClick={() => setCoachTab(key)}
                  className={`px-3.5 py-2 -mb-px border-b-2 font-bold text-xs transition-colors ${
                    coachTab === key
                      ? 'border-indigo-600 text-indigo-700 dark:text-indigo-300'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-6">
              {coachTab === 'enhance' ? (
                <div className="space-y-4" data-testid="coach-enhance">
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                    <div className="md:col-span-5 space-y-3">
                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                        Prompt Coach reads your current prompt ({(systemPrompt || '').trim().length.toLocaleString()} characters) and rewrites it with a clear role, goal, tone, call flow, objection handling, guardrails and escalation rules. It keeps your facts and never invents prices or policies: anything missing becomes a <span className="font-mono font-semibold">[PLACEHOLDER]</span> for you to fill in.
                      </div>
                      <div>
                        <label htmlFor="coach-goal" className="font-bold text-slate-700 dark:text-slate-300 block mb-1.5">What should the agent achieve? <span className="font-normal text-slate-400">(optional)</span></label>
                        <textarea
                          id="coach-goal"
                          value={enhanceGoal}
                          maxLength={1000}
                          rows={3}
                          onChange={(e) => setEnhanceGoal(e.target.value)}
                          placeholder="e.g. Book a dental check-up, confirm the patient's name and preferred time, and send the clinic address."
                          className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
                        />
                        <div className="text-right text-[10px] text-slate-400">{enhanceGoal.length}/1000</div>
                      </div>
                      {enhanceError && (
                        <div role="alert" className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-[11px] font-medium flex items-start gap-1.5">
                          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                          <span>{enhanceError}</span>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={handleEnhancePrompt}
                        disabled={isEnhancing}
                        className="w-full py-2.5 px-4 bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] text-white rounded-xl font-bold flex items-center justify-center gap-2 shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {isEnhancing ? (
                          <>
                            <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                            Enhancing your prompt… (up to 30 seconds)
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3.5 h-3.5" /> {enhanceResult ? 'Enhance again' : 'Enhance my prompt'}
                          </>
                        )}
                      </button>

                      {enhanceResult && (
                        <div className="space-y-3" data-testid="coach-result-details">
                          <div className="flex items-center gap-2 text-[11px]">
                            <span className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 font-semibold text-slate-600 dark:text-slate-300">Quality before: {enhanceResult.scoreBefore}/100</span>
                            <span className="px-2 py-1 rounded-lg bg-emerald-100 dark:bg-emerald-950/50 font-bold text-emerald-700 dark:text-emerald-300">After: {enhanceResult.scoreAfter}/100</span>
                          </div>
                          {enhanceResult.summary && <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">{enhanceResult.summary}</p>}
                          {enhanceResult.changes.length > 0 && (
                            <div>
                              <div className="font-bold text-slate-700 dark:text-slate-300 mb-1">What changed</div>
                              <ul className="space-y-1.5">
                                {enhanceResult.changes.map((c, idx) => (
                                  <li key={idx} className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug break-words">
                                    <span className="font-semibold text-indigo-600 dark:text-indigo-400">{c.area}:</span> {c.change}
                                    {c.reason && <span className="text-slate-400"> — {c.reason}</span>}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {enhanceResult.placeholders.length > 0 && (
                            <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-[11px] text-amber-800 dark:text-amber-300">
                              <div className="font-bold mb-1">Fill these in before going live</div>
                              <div className="flex flex-wrap gap-1.5">
                                {enhanceResult.placeholders.map((p) => (
                                  <span key={p} className="px-1.5 py-0.5 rounded bg-white/70 dark:bg-amber-900/40 font-mono break-all">{p}</span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="md:col-span-7 flex flex-col space-y-2 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-700 dark:text-slate-300">{enhanceResult ? 'Enhanced prompt' : 'Your current prompt'}</span>
                        {enhanceResult && (
                          <div className="flex bg-slate-100 dark:bg-slate-800 rounded-lg p-0.5 text-[11px] font-semibold">
                            {([['result', 'Enhanced'], ['diff', 'Compare changes']] as const).map(([key, label]) => (
                              <button key={key} type="button" onClick={() => setEnhanceView(key)}
                                className={`px-2.5 py-1 rounded-md ${enhanceView === key ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-300 shadow-sm' : 'text-slate-500'}`}>
                                {label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <div data-testid="coach-preview" className="flex-1 min-h-[340px] max-h-[52vh] p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 font-mono text-[11px] leading-relaxed overflow-y-auto whitespace-pre-wrap break-words select-text">
                        {!enhanceResult ? (
                          (systemPrompt || '').trim() || <span className="text-slate-400">Your prompt is empty. Write what your agent should do first.</span>
                        ) : enhanceView === 'result' ? (
                          enhanceResult.improvedPrompt
                        ) : (
                          enhanceResult.diff.map((line, idx) => (
                            <div key={idx} className={
                              line.type === 'added' ? 'bg-emerald-100/70 dark:bg-emerald-900/30 text-emerald-900 dark:text-emerald-200'
                                : line.type === 'removed' ? 'bg-rose-100/70 dark:bg-rose-900/30 text-rose-900 dark:text-rose-200 line-through'
                                : 'text-slate-600 dark:text-slate-300'
                            }>
                              <span className="select-none opacity-60 mr-1">{line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ' '}</span>{line.text || ' '}
                            </div>
                          ))
                        )}
                      </div>
                      {enhanceResult && (
                        <div className="flex items-center justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setEnhanceResult(null)}
                            className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl font-semibold transition-colors"
                          >
                            Discard
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSystemPrompt(enhanceResult.improvedPrompt);
                              setLastSavedAt(null); // Mark unsaved
                              setEnhanceResult(null);
                              setIsCoachModalOpen(false);
                            }}
                            className="px-5 py-2 bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] text-white rounded-xl font-bold flex items-center gap-1.5 shadow-sm transition-all"
                          >
                            <Check className="w-4 h-4" /> Use enhanced prompt
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : isLoadingPlaybooks ? (
                <div className="py-20 flex flex-col items-center justify-center text-center space-y-3">
                  <div className="w-8 h-8 border-3 border-indigo-600/30 border-t-indigo-600 rounded-full animate-spin" />
                  <p className="font-semibold text-slate-600 dark:text-slate-300">Loading enterprise playbooks...</p>
                </div>
              ) : playbooksError ? (
                <div className="p-6 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-center space-y-3 my-6">
                  <AlertCircle className="w-8 h-8 text-rose-500 mx-auto" />
                  <p className="font-semibold text-rose-700 dark:text-rose-400">{playbooksError}</p>
                  <button
                    type="button"
                    onClick={loadPlaybooks}
                    className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold transition-colors"
                  >
                    Retry Loading Playbooks
                  </button>
                </div>
              ) : playbooks.length === 0 ? (
                <div className="py-16 text-center text-slate-400 space-y-2">
                  <BookOpen className="w-8 h-8 opacity-40 mx-auto" />
                  <p className="font-semibold text-slate-600 dark:text-slate-300">No playbooks currently available.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
                  {/* Playbook selection and facts form */}
                  <div className="md:col-span-5 space-y-4">
                    <div>
                      <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1.5">1. SELECT STARTER PLAYBOOK</label>
                      <select
                        value={selectedPlaybookId}
                        onChange={(e) => {
                          setSelectedPlaybookId(e.target.value);
                          setCoachGeneratedPrompt(null);
                          setCoachError(null);
                        }}
                        className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-800 dark:text-slate-200"
                      >
                        {playbooks.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title}
                          </option>
                        ))}
                      </select>
                      {activePlaybook && (
                        <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/40 p-2.5 rounded-lg border border-slate-200/60 dark:border-slate-800">
                          <div className="font-semibold text-indigo-600 dark:text-indigo-400 mb-0.5">{activePlaybook.targetRole}</div>
                          <div>{activePlaybook.description}</div>
                        </div>
                      )}
                    </div>

                    {/* Form fields for the selected playbook */}
                    <div className="space-y-3 pt-1">
                      <label className="font-bold text-slate-700 dark:text-slate-300 block">2. ENTER YOUR BUSINESS FACTS</label>
                      {activePlaybook?.requiredFields.map((field) => {
                        const hasError = touchedFields[field.key] && Boolean(fieldValidationErrors[field.key]);
                        return (
                          <div key={field.key} className="space-y-1">
                            <label className="font-medium text-slate-600 dark:text-slate-400 flex items-center justify-between text-[11px]">
                              <span>
                                {field.label} {field.required && <span className="text-rose-500">*</span>}
                              </span>
                              {field.maxLength && (
                                <span className="text-[10px] text-slate-400">
                                  {(businessFacts[field.key] || '').length}/{field.maxLength}
                                </span>
                              )}
                            </label>
                            <input
                              type="text"
                              maxLength={field.maxLength}
                              placeholder={field.placeholder}
                              value={businessFacts[field.key] || ''}
                              onBlur={() => setTouchedFields(prev => ({ ...prev, [field.key]: true }))}
                              onChange={(e) => {
                                setBusinessFacts({ ...businessFacts, [field.key]: e.target.value });
                                setCoachError(null);
                              }}
                              className={`w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border rounded-xl text-xs focus:outline-none focus:ring-2 transition-colors ${
                                hasError
                                  ? 'border-rose-400 dark:border-rose-500 focus:ring-rose-500'
                                  : 'border-slate-200 dark:border-slate-700 focus:ring-indigo-500'
                              }`}
                            />
                            {hasError ? (
                              <span className="text-[10px] text-rose-500 font-semibold block flex items-center gap-1">
                                <AlertCircle className="w-3 h-3 flex-shrink-0" /> {fieldValidationErrors[field.key]}
                              </span>
                            ) : (
                              <span className="text-[10px] text-slate-400 block">e.g. {field.example}</span>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {coachError && (
                      <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-[11px] font-medium flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 flex-shrink-0" />
                        <span>{coachError}</span>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={handleGenerateFromCoach}
                      disabled={isGeneratingCoach || !isFormValid}
                      className="w-full py-2.5 px-4 bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] text-white rounded-xl font-bold flex items-center justify-center gap-2 shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isGeneratingCoach ? (
                        <>
                          <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                          Generating Architecture...
                        </>
                      ) : (
                        <>
                          <Wand2 className="w-3.5 h-3.5" /> Generate Production Prompt
                        </>
                      )}
                    </button>
                  </div>

                  {/* Generated Prompt Preview */}
                  <div className="md:col-span-7 flex flex-col space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="font-bold text-slate-700 dark:text-slate-300">3. PROMPT PREVIEW</label>
                      {coachGeneratedPrompt && (
                        <span className="text-[11px] font-mono text-emerald-600 font-bold flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Ready to Apply ({coachGeneratedPrompt.length} chars)
                        </span>
                      )}
                    </div>

                    <div className="flex-1 min-h-[340px] p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 font-mono text-[11px] leading-relaxed overflow-y-auto whitespace-pre-wrap select-text">
                      {coachGeneratedPrompt ? (
                        coachGeneratedPrompt
                      ) : (
                        <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 p-8 space-y-2">
                          <Wand2 className="w-8 h-8 opacity-40 mx-auto" />
                          <p className="font-medium text-slate-600 dark:text-slate-300">Fill in your business facts and click generate.</p>
                          <p className="text-[10px] text-slate-400 max-w-sm">
                            The Prompt Coach will automatically compile persona directives, discovery queries, objection handling, closing next steps, and regulatory guardrails.
                          </p>
                        </div>
                      )}
                    </div>

                    {coachGeneratedPrompt && (
                      <div className="flex items-center justify-end gap-2 pt-2">
                        <button
                          type="button"
                          onClick={() => setIsCoachModalOpen(false)}
                          className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl font-semibold transition-colors"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSystemPrompt(coachGeneratedPrompt);
                            setLastSavedAt(null); // Mark unsaved
                            setIsCoachModalOpen(false);
                          }}
                          className="px-5 py-2 bg-[var(--cv-primary)] hover:bg-[var(--cv-primary-hover)] text-white rounded-xl font-bold flex items-center gap-1.5 shadow-sm transition-all"
                        >
                          <Check className="w-4 h-4" /> Use this prompt
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
