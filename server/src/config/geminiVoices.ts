/**
 * Gemini voices: single source of truth on the server (detective audit 2026-12-02).
 *
 * The 30 prebuilt voices Google lists for its speech models (aistudio.google.com/docs/speech-generation,
 * "Prebuilt voices"; genders from docs.cloud.google.com/text-to-speech/docs/chirp3-hd). The customer
 * dashboard keeps the same list in Frontend/src/app/data/voices.ts; test_gemini_models.js fails if the
 * two differ.
 *
 * The dashboard used to offer five names Google does not have (Adara, Castor, Deneb, Eltanin, Mizar)
 * and misspelled Callirrhoe. Their preview recordings were made with the real voices below, so an
 * agent saved with an old name keeps the voice its owner heard in the preview.
 */
export interface GeminiVoice { name: string; gender: 'Female' | 'Male'; style: string }

export const GEMINI_VOICES: readonly GeminiVoice[] = [
  { name: 'Zephyr', gender: 'Female', style: 'Bright' },
  { name: 'Puck', gender: 'Male', style: 'Upbeat' },
  { name: 'Charon', gender: 'Male', style: 'Informative' },
  { name: 'Kore', gender: 'Female', style: 'Firm' },
  { name: 'Fenrir', gender: 'Male', style: 'Excitable' },
  { name: 'Leda', gender: 'Female', style: 'Youthful' },
  { name: 'Orus', gender: 'Male', style: 'Firm' },
  { name: 'Aoede', gender: 'Female', style: 'Breezy' },
  { name: 'Callirrhoe', gender: 'Female', style: 'Easy-going' },
  { name: 'Autonoe', gender: 'Female', style: 'Bright' },
  { name: 'Enceladus', gender: 'Male', style: 'Breathy' },
  { name: 'Iapetus', gender: 'Male', style: 'Clear' },
  { name: 'Umbriel', gender: 'Male', style: 'Easy-going' },
  { name: 'Algieba', gender: 'Male', style: 'Smooth' },
  { name: 'Despina', gender: 'Female', style: 'Smooth' },
  { name: 'Erinome', gender: 'Female', style: 'Clear' },
  { name: 'Algenib', gender: 'Male', style: 'Gravelly' },
  { name: 'Rasalgethi', gender: 'Male', style: 'Informative' },
  { name: 'Laomedeia', gender: 'Female', style: 'Upbeat' },
  { name: 'Achernar', gender: 'Female', style: 'Soft' },
  { name: 'Alnilam', gender: 'Male', style: 'Firm' },
  { name: 'Schedar', gender: 'Male', style: 'Even' },
  { name: 'Gacrux', gender: 'Female', style: 'Mature' },
  { name: 'Pulcherrima', gender: 'Female', style: 'Forward' },
  { name: 'Achird', gender: 'Male', style: 'Friendly' },
  { name: 'Zubenelgenubi', gender: 'Male', style: 'Casual' },
  { name: 'Vindemiatrix', gender: 'Female', style: 'Gentle' },
  { name: 'Sadachbia', gender: 'Male', style: 'Lively' },
  { name: 'Sadaltager', gender: 'Male', style: 'Knowledgeable' },
  { name: 'Sulafat', gender: 'Female', style: 'Warm' },
];

export const DEFAULT_VOICE = 'Puck';

/** Names saved by older versions → the real voice (lower-case keys). */
export const LEGACY_VOICE_NAMES: Readonly<Record<string, string>> = {
  // Names the dashboard showed; the preview recordings used these voices.
  adara: 'Sadachbia',
  castor: 'Sadaltager',
  deneb: 'Vindemiatrix',
  eltanin: 'Sulafat',
  mizar: 'Zubenelgenubi',
  callirhoe: 'Callirrhoe',
  // Old OpenAI voice names from the first agent format.
  alloy: 'Aoede',
  echo: 'Fenrir',
  fable: 'Fenrir',
  onyx: 'Kore',
  shimmer: 'Aoede',
};

const BY_LOWER: ReadonlyMap<string, string> = new Map(GEMINI_VOICES.map((v) => [v.name.toLowerCase(), v.name]));

/** A voice Google accepts, in its exact spelling. Unknown or empty values give the default voice. */
export function resolveVoiceName(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_VOICE;
  const key = value.trim().toLowerCase();
  if (!key) return DEFAULT_VOICE;
  return BY_LOWER.get(key) || LEGACY_VOICE_NAMES[key] || DEFAULT_VOICE;
}

/** True when the value is one of the 30 voices (any letter case). */
export function isGeminiVoice(value: unknown): boolean {
  return typeof value === 'string' && BY_LOWER.has(value.trim().toLowerCase());
}
