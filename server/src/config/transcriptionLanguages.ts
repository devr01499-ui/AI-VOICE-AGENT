/**
 * Language hints for the caller's live transcript (owner report 2026-12-05: "I speak Hindi but the
 * transcript sometimes writes English"). Without hints Gemini's input transcription detects the
 * language on its own, piece by piece, so Hindi speech was sometimes written as English.
 *
 * Gemini Live API reference, AudioTranscriptionConfig (read 2026-12-05):
 *   languageCodes: "Optional. BCP-47 language codes providing hints about the languages present in
 *   the audio. If omitted or empty, defaults to automatic language detection."
 *   customVocabulary: "Optional. A list of custom vocabulary phrases to bias the speech recognition
 *   model toward recognizing specific terms".
 * Codes are the ones in Google's supported-languages table (hi, en, bn, ...).
 *
 * An agent set to one language gets that language plus English (Indian callers mix English words
 * in). "auto" is the India-first default: Hindi and English, the two languages most callers use.
 */
const AGENT_LANGUAGE_TO_CODES: Record<string, string[]> = {
  // India-first: callers of English agents often answer in Hindi (2026-12-06 report).
  en: ['en', 'hi'],
  hi: ['hi', 'en'],
  bn: ['bn', 'en'],
  kn: ['kn', 'en'],
  ml: ['ml', 'en'],
  gu: ['gu', 'en'],
  ta: ['ta', 'en'],
  zh: ['zh', 'en'],
  ar: ['ar', 'en'],
};
const AUTO_CODES = ['hi', 'en'];
const MAX_VOCABULARY = 50;
const MAX_TERM_LENGTH = 60;

export function transcriptionLanguageCodes(languageMode: string | null | undefined): string[] {
  const mode = String(languageMode || 'auto').trim().toLowerCase();
  return [...(AGENT_LANGUAGE_TO_CODES[mode] || AUTO_CODES)];
}

/** The inputAudioTranscription block for a live session (agent's language + its boosted keywords). */
export function buildInputTranscriptionConfig(
  languageMode: string | null | undefined,
  boostedKeywords?: unknown,
): { languageCodes: string[]; customVocabulary?: string[] } {
  const vocab = Array.isArray(boostedKeywords)
    ? Array.from(new Set(boostedKeywords
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim())
        .filter((k) => k.length > 0 && k.length <= MAX_TERM_LENGTH)))
        .slice(0, MAX_VOCABULARY)
    : [];
  return { languageCodes: transcriptionLanguageCodes(languageMode), ...(vocab.length ? { customVocabulary: vocab } : {}) };
}
