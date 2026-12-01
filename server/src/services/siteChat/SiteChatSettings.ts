/**
 * Website chatbot settings: stored in admin_settings (key platform.siteChat), changed only from the
 * admin console with a reason (audited). Defaults = the owner's "Moderate" choice (2026-11-30).
 */
import { prisma } from '../../lib/prisma';
import { withAudit } from '../../admin/audit';
import type { StaffContext } from '../../middleware/requireStaff';
import { logger } from '../../utils/logger';
import { RECOMMENDED_VOICES_BY_LANGUAGE } from '../../utils/personaPrompt';
import type { SiteChatSettings } from './types';

/** Voices tested for English and Hindi (the languages most visitors use). */
export const SITE_CHAT_VOICES: readonly string[] = Array.from(new Set(['en', 'hi'].flatMap((l) => [
  ...(RECOMMENDED_VOICES_BY_LANGUAGE[l]?.female ?? []),
  ...(RECOMMENDED_VOICES_BY_LANGUAGE[l]?.male ?? []),
])));

export const SITE_CHAT_SETTING_KEY = 'platform.siteChat';

export const DEFAULT_SITE_CHAT_SETTINGS: Readonly<SiteChatSettings> = Object.freeze({
  enabled: true,
  voiceEnabled: true,
  textPerVisitorPerHour: 30,
  textPerDay: 3000,
  voiceMaxSeconds: 180,
  voicePerVisitorPerDay: 5,
  voiceMinutesPerDay: 120,
  maxConcurrentVoice: 3,
  voiceName: 'Aoede',
  extraKnowledge: [],
});

const LIMITS: Record<string, [number, number]> = {
  textPerVisitorPerHour: [1, 500],
  textPerDay: [0, 100_000],
  voiceMaxSeconds: [30, 900],
  voicePerVisitorPerDay: [0, 100],
  voiceMinutesPerDay: [0, 10_000],
  maxConcurrentVoice: [0, 20],
};
export const MAX_EXTRA_ANSWERS = 50;

let cached: { value: SiteChatSettings; at: number } | null = null;
const CACHE_MS = 30_000;

function merge(stored: any): SiteChatSettings {
  const out: SiteChatSettings = { ...DEFAULT_SITE_CHAT_SETTINGS, extraKnowledge: [] };
  if (!stored || typeof stored !== 'object') return out;
  if (typeof stored.enabled === 'boolean') out.enabled = stored.enabled;
  if (typeof stored.voiceEnabled === 'boolean') out.voiceEnabled = stored.voiceEnabled;
  if (typeof stored.voiceName === 'string' && SITE_CHAT_VOICES.includes(stored.voiceName)) out.voiceName = stored.voiceName;
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    const v = stored[k];
    if (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi) (out as any)[k] = v;
  }
  if (Array.isArray(stored.extraKnowledge)) {
    out.extraKnowledge = stored.extraKnowledge
      .filter((e: any) => e && typeof e.q === 'string' && typeof e.a === 'string')
      .slice(0, MAX_EXTRA_ANSWERS)
      .map((e: any) => ({ q: e.q.slice(0, 300), a: e.a.slice(0, 2000) }));
  }
  return out;
}

/** Current settings (30 s cache; a database error keeps the last good value, or the defaults). */
export async function getSiteChatSettings(): Promise<SiteChatSettings> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    const row = await prisma.adminSetting.findUnique({ where: { key: SITE_CHAT_SETTING_KEY } });
    cached = { value: merge(row?.value), at: Date.now() };
  } catch (err) {
    logger.warn('[SITE_CHAT] could not read settings; using the last known values', { error: String(err).slice(0, 160) });
    if (!cached) return { ...DEFAULT_SITE_CHAT_SETTINGS, extraKnowledge: [] };
  }
  return cached!.value;
}

export function clearSiteChatSettingsCacheForTests(): void {
  cached = null;
}

export function validateSiteChatSettings(input: any, current: SiteChatSettings): { ok: true; value: SiteChatSettings } | { ok: false; errors: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['settings must be an object.'] };
  const next: SiteChatSettings = { ...current, extraKnowledge: [...current.extraKnowledge] };
  const errors: string[] = [];
  for (const k of ['enabled', 'voiceEnabled'] as const) {
    if (k in input) {
      if (typeof input[k] !== 'boolean') errors.push(`${k} must be true or false.`);
      else next[k] = input[k];
    }
  }
  if ('voiceName' in input) {
    if (typeof input.voiceName !== 'string' || !SITE_CHAT_VOICES.includes(input.voiceName)) errors.push(`voiceName must be one of: ${SITE_CHAT_VOICES.join(', ')}.`);
    else next.voiceName = input.voiceName;
  }
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    if (!(k in input)) continue;
    const v = input[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) errors.push(`${k} must be a whole number from ${lo} to ${hi}.`);
    else (next as any)[k] = v;
  }
  if ('extraKnowledge' in input) {
    const list = input.extraKnowledge;
    if (!Array.isArray(list) || list.length > MAX_EXTRA_ANSWERS) {
      errors.push(`extraKnowledge must be a list of at most ${MAX_EXTRA_ANSWERS} answers.`);
    } else {
      const clean: Array<{ q: string; a: string }> = [];
      list.forEach((e: any, i: number) => {
        const q = typeof e?.q === 'string' ? e.q.trim() : '';
        const a = typeof e?.a === 'string' ? e.a.trim() : '';
        if (q.length < 3 || q.length > 300) errors.push(`Answer ${i + 1}: the question must be 3-300 characters.`);
        else if (a.length < 3 || a.length > 2000) errors.push(`Answer ${i + 1}: the answer must be 3-2000 characters.`);
        else clean.push({ q, a });
      });
      next.extraKnowledge = clean;
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: next };
}

export async function saveSiteChatSettings(
  input: any,
  ctx: { staff: StaffContext; reason: string; ip?: string; userAgent?: string; requestId?: string }
): Promise<{ ok: true; value: SiteChatSettings } | { ok: false; errors: string[] }> {
  let result: { ok: true; value: SiteChatSettings } | { ok: false; errors: string[] } = { ok: false, errors: ['not applied'] };
  class Invalid extends Error {}
  await withAudit(
    { ...ctx, action: 'platform:site_chat_settings', targetType: 'AdminSetting', targetId: SITE_CHAT_SETTING_KEY },
    async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM admin_settings WHERE key = ${SITE_CHAT_SETTING_KEY} FOR UPDATE`;
      const row = await tx.adminSetting.findUnique({ where: { key: SITE_CHAT_SETTING_KEY } });
      const current = merge(row?.value);
      result = validateSiteChatSettings(input, current);
      if (!result.ok) throw new Invalid();
      await tx.adminSetting.upsert({
        where: { key: SITE_CHAT_SETTING_KEY },
        create: { key: SITE_CHAT_SETTING_KEY, value: result.value as any, updatedBy: ctx.staff.email },
        update: { value: result.value as any, updatedBy: ctx.staff.email },
      });
      return { result: null, before: current as any, after: result.value as any };
    }
  ).catch((err) => {
    if (err instanceof Invalid) return;
    throw err;
  });
  cached = null;
  return result;
}
