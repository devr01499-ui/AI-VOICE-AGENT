/**
 * Gemini voices shown in the dashboard: single source for every voice list (detective audit 2026-12-02).
 *
 * Same 30 voices, genders and Google style words as server/src/config/geminiVoices.ts;
 * server/scripts/test_gemini_models.js fails if the two lists differ. Each voice has a preview
 * recording at /previews/<name in lower case>.wav.
 */
export interface VoiceInfo { name: string; gender: 'Female' | 'Male'; style: string }

export const VOICE_CATALOG: readonly VoiceInfo[] = [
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

/** Names saved by older versions (lower case) → the voice their preview actually played. */
const LEGACY: Readonly<Record<string, string>> = {
  adara: 'Sadachbia', castor: 'Sadaltager', deneb: 'Vindemiatrix', eltanin: 'Sulafat', mizar: 'Zubenelgenubi', callirhoe: 'Callirrhoe',
  alloy: 'Aoede', echo: 'Fenrir', fable: 'Fenrir', onyx: 'Kore', shimmer: 'Aoede',
};

/** The catalog name for a saved voice (old names included); unknown or empty gives Puck, as on calls. */
export function normalizeVoiceName(value: string | null | undefined): string {
  const key = (value || '').trim().toLowerCase();
  const hit = VOICE_CATALOG.find((v) => v.name.toLowerCase() === key);
  return hit ? hit.name : LEGACY[key] || 'Puck';
}
