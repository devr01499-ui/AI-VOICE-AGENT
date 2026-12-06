/**
 * Centralized Greeting and Persona Utility
 * 
 * Consolidates duplicated greeting logic across AudioStreamHandler, SandboxStreamHandler,
 * and CallOrchestrator. Supports agent-level verbatim "First message" and context-appropriate
 * inbound vs outbound default greetings.
 */

export interface GreetingOptions {
  languageMode?: string | null;
  direction?: 'inbound' | 'outbound' | string | null;
  agentName?: string | null;
  businessName?: string | null;
  firstMessage?: string | null;
  isRecordingEnabled?: boolean;
}

const DEFAULT_GREETINGS_INBOUND: Record<string, string> = {
  en: 'Thank you for calling. How can I help you today?',
  hi: 'कॉल करने के लिए धन्यवाद। आज मैं आपकी क्या मदद कर सकता हूँ?',
  bn: 'কল করার জন্য ধন্যবাদ। আজ আমি আপনাকে কীভাবে সাহায্য করতে পারি?',
  kn: 'ಕರೆ ಮಾಡಿದ್ದಕ್ಕಾಗಿ ಧನ್ಯವಾದಗಳು. ಇಂದು ನಾನು ನಿಮಗೆ ಹೇಗೆ ಸಹಾಯ ಮಾಡಬಹುದು?',
  ml: 'വിളിച്ചതിന് നന്ദി. ഇന്ന് ഞാൻ നിങ്ങളെ എങ്ങനെ സഹായിക്കണം?',
  gu: 'કૉલ કરવા બદલ આભાર. આજે હું તમને કેવી રીતે મદદ કરી શકું?',
  ta: 'அழைத்ததற்கு நன்றி. இன்று நான் உங்களுக்கு எவ்வாறு உதவ முடியும்?',
  zh: '感谢您的致电。今天我能为您做些什么？',
  ar: 'شكراً لاتصالك. كيف يمكنني مساعدتك اليوم؟',
};

const DEFAULT_GREETINGS_OUTBOUND: Record<string, string> = {
  en: 'Hello, this is an automated assistant. How can I help you today?',
  hi: 'नमस्ते, मैं एक स्वचालित सहायक बोल रहा हूँ। आज मैं आपकी क्या मदद कर सकता हूँ?',
  bn: 'হ্যালো, আমি একটি স্বয়ংক্রিয় সহকারী বলছি। আজ আমি আপনাকে কীভাবে সাহায্য করতে পারি?',
  kn: 'ಹಲೋ, ನಾನು ಸ್ವಯಂಚಾಲಿತ ಸಹಾಯಕ ಮಾತನಾಡುತ್ತಿದ್ದೇನೆ. ಇಂದು ನಾನು ನಿಮಗೆ ಹೇಗೆ ಸಹಾಯ ಮಾಡಬಹುದು?',
  ml: 'ഹലോ, ഇതൊരു ഓട്ടോമേറ്റഡ് അസിസ്റ്റന്റാണ്. ഇന്ന് ഞാൻ നിങ്ങളെ എങ്ങനെ സഹായിക്കണം?',
  gu: 'નમસ્તે, હું એક સ્વચાલિત સહાયક બોલી રહ્યો છું. આજે હું તમને કેવી રીતે મદદ કરી શકું?',
  ta: 'வணக்கம், நான் ஒரு தானியங்கி உதவியாளர். இன்று நான் உங்களுக்கு எவ்வாறு உதவ முடியும்?',
  zh: '您好，我是自动化语音助手。今天我能为您做些什么？',
  ar: 'مرحباً، أنا مساعد صوتي آلي. كيف يمكنني مساعدتك اليوم؟',
};

export function buildGreetingText(options: GreetingOptions): string {
  const {
    languageMode = 'en',
    direction = 'outbound',
    agentName,
    businessName = 'Claritiy Voice',
    firstMessage,
    isRecordingEnabled = false,
  } = options;

  let baseGreeting = '';

  // 1. If explicit verbatim firstMessage is configured on the agent, use it directly
  if (firstMessage && firstMessage.trim()) {
    baseGreeting = firstMessage.trim();
  } else {
    const lang = (languageMode || 'en').toLowerCase().trim();
    const isOutbound = direction === 'outbound';
    const dict = isOutbound ? DEFAULT_GREETINGS_OUTBOUND : DEFAULT_GREETINGS_INBOUND;
    let template = dict[lang] || dict.en;

    if (agentName) {
      if (isOutbound) {
        template = `Hello, this is ${agentName} calling from ${businessName}. How can I assist you today?`;
      } else {
        template = `Thank you for calling ${businessName}. My name is ${agentName}, how can I help you today?`;
      }
    }

    baseGreeting = template;
  }

  // 2. Append recording notice AFTER the first greeting sentence rather than prepending/blocking
  if (isRecordingEnabled) {
    baseGreeting = `${baseGreeting} Please note this call is recorded for quality and compliance.`;
  }

  return baseGreeting;
}

export interface ResolvedGreeting {
  mode: 'agent_first' | 'user_first';
  /** The words the customer typed for the agent to say verbatim (with the recording notice), or '' when the agent opens naturally. */
  text: string;
  /** The exact turn sent to the model to open the call (verbatim or natural). */
  prompt: string;
  silenceStart: {
    enabled: boolean;
    seconds: number;
  };
}

/**
 * Call openings (owner report 2026-12-05: "the openings are not so perfect, outbound and inbound").
 * The editor used to store this placeholder on every new agent, even with "User speaks first", and
 * outbound calls then read it verbatim: "Thank you for calling Claritiy Voice" on a call the agent
 * placed, with the platform's brand instead of the customer's business, always in English. It is
 * never spoken.
 */
const PLACEHOLDER_GREETINGS = ['hello! thank you for calling claritiy voice.'];
export function isPlaceholderGreeting(text: string | null | undefined): boolean {
  return PLACEHOLDER_GREETINGS.includes(String(text || '').trim().toLowerCase());
}

const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English', hi: 'Hindi', bn: 'Bengali', kn: 'Kannada', ml: 'Malayalam', gu: 'Gujarati', ta: 'Tamil', zh: 'Mandarin Chinese', ar: 'Arabic',
};

const RECORDING_NOTICE: Record<string, string> = {
  en: 'Please note this call is recorded for quality and compliance.',
  hi: 'कृपया ध्यान दें, गुणवत्ता और अनुपालन के लिए यह कॉल रिकॉर्ड की जा रही है।',
};

function withRecordingNotice(text: string, languageMode: string | null | undefined): string {
  if (/recorded for quality|रिकॉर्ड की जा रही/i.test(text)) return text;
  const lang = String(languageMode || 'en').toLowerCase();
  return `${text} ${RECORDING_NOTICE[lang] || RECORDING_NOTICE.en}`;
}

/**
 * The turn that makes the agent open the call naturally when the customer did not type an opening:
 * in the agent's language, with the name and business its own instructions give (never invented,
 * never the platform's brand), and what fits the direction (outbound: why we are calling; inbound:
 * how can I help). The recording notice, when on, is said in the same language.
 */
export function buildNaturalOpeningPrompt(opts: { direction?: string | null; languageMode?: string | null; isRecordingEnabled?: boolean }): string {
  const outbound = String(opts.direction || '').toLowerCase() === 'outbound';
  const langName = LANGUAGE_NAMES[String(opts.languageMode || 'auto').toLowerCase()];
  const language = langName
    ? `Speak in ${langName}.`
    : 'Speak in the language your instructions ask for (if they do not say, the language they are written in).';
  const recording = opts.isRecordingEnabled
    ? ' Right after the greeting, tell them in the same language that this call is recorded for quality and compliance.'
    : '';
  const never = ' Never invent a name or a business your instructions do not give; if they give none, greet without one.';
  return outbound
    ? `(The person you are calling has just answered the phone.) Open the call now in one or two short, warm sentences, the way a polite human caller would: greet them, say your name and the business you are calling from exactly as your instructions give them, and briefly say why you are calling. ${language}${recording}${never} Do not ask how you can help them: you are the one calling. Then stop and let them reply.`
    : `(A caller has just called you and is waiting.) Answer the call now in one or two short, warm sentences, the way a polite receptionist would: greet them, say the business name (and your own name if your instructions give one), and ask how you can help. ${language}${recording}${never} Then stop and listen.`;
}

/**
 * Single source of truth for resolving greeting behavior across all telephony channels.
 * Hydrates and prioritizes agentConfig.greeting { mode, text, silenceStart },
 * with fallback to agent.firstMessage and localized defaults.
 */
export function resolveGreeting(
  agent: any,
  direction?: string | null,
  isRecordingEnabled: boolean = false
): ResolvedGreeting {
  // No opening configured at all: the agent answers (an inbound caller used to hear silence).
  let mode: 'agent_first' | 'user_first' = 'agent_first';
  let verbatim = '';
  let silenceStart = { enabled: false, seconds: 4 };

  let agentConfig: any = {};
  if (agent?.agentConfig) {
    try {
      agentConfig = typeof agent.agentConfig === 'string' ? JSON.parse(agent.agentConfig) : agent.agentConfig;
    } catch {}
  }

  const greetingConfig = agentConfig?.greeting;
  if (greetingConfig) {
    if (greetingConfig.mode === 'agent_first' || greetingConfig.mode === 'user_first') {
      mode = greetingConfig.mode;
    }
    // Only text the customer wrote for "Agent speaks first" is said verbatim. With "User speaks
    // first" the editor hides the text box, so any text stored there was never chosen by them.
    if (mode === 'agent_first' && typeof greetingConfig.text === 'string' && greetingConfig.text.trim() && !isPlaceholderGreeting(greetingConfig.text)) {
      verbatim = greetingConfig.text.trim();
    }
    if (greetingConfig.silenceStart) {
      silenceStart = {
        enabled: Boolean(greetingConfig.silenceStart.enabled),
        seconds: Math.max(2, Math.min(15, Number(greetingConfig.silenceStart.seconds) || 4)),
      };
    }
  } else if (agent?.firstMessage && agent.firstMessage.trim() && !isPlaceholderGreeting(agent.firstMessage)) {
    verbatim = agent.firstMessage.trim();
  }

  const effectiveDirection = direction || agent?.direction || 'outbound';

  // Outbound calls: The AI is reaching out to the customer. Defaulting to user_first with silence disabled
  // leads to dead air where neither party speaks. For outbound calls, enforce agent_first so the AI
  // introduces itself immediately upon call answer.
  const isOutbound = String(effectiveDirection).toLowerCase() === 'outbound';
  if (isOutbound && mode === 'user_first' && !silenceStart.enabled) {
    mode = 'agent_first';
  }

  const text = verbatim ? (isRecordingEnabled ? withRecordingNotice(verbatim, agent?.languageMode) : verbatim) : '';
  // The editor offers {{name}} and {{company}} in the opening text: the model fills them from the
  // call details and its instructions instead of reading the braces out.
  const placeholderHint = /\{\{\s*\w+\s*\}\}/.test(text)
    ? ' Replace each {{...}} placeholder with the real value from the call details or your instructions (for example the person\'s name, your business name); if you do not know a value, say the sentence naturally without it and never put a role word such as "the candidate" or "the customer" in its place. Never say the braces.'
    : '';
  const prompt = text
    ? `${formatGreetingTurnPrompt(text)}${placeholderHint}`
    : buildNaturalOpeningPrompt({ direction: effectiveDirection, languageMode: agent?.languageMode, isRecordingEnabled });

  return { mode, text, prompt, silenceStart };
}

/**
 * Returns exact model steering instruction so Gemini native-audio outputs
 * the greeting verbatim without conversational improvisation or pretending to be the user.
 */
export function formatGreetingTurnPrompt(greetingText: string): string {
  return `Please greet the caller now. Say verbatim: "${greetingText}". Do not add, change, or omit any words.`;
}

/**
 * Legacy compatibility export for SandboxStreamHandler and existing callers
 */
export function getGreetingTextForLanguage(languageMode: string | null | undefined): string {
  return buildGreetingText({ languageMode, direction: 'outbound' });
}
