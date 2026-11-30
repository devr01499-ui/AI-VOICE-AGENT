/**
 * Cost caps for the website chatbot.
 * - Site-wide daily caps (IST day) are checked AND counted in one SQL statement on site_chat_daily,
 *   so simultaneous visitors can never push the day over its cap.
 * - Voice reserves the longest allowed conversation up front and gives back what was not used.
 * - Per-visitor limits are kept in memory per server (visitor = hashed IP; the raw IP is never stored).
 */
import crypto from 'crypto';
import { prisma } from '../../lib/prisma';
import { getWebhookSigningSecret } from '../../utils/security';
import type { SiteChatSettings } from './types';

export function istDay(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** Stable, non-reversible visitor key (used for limits and stored on leads instead of the IP). */
export function visitorKey(ip: string): string {
  return crypto.createHmac('sha256', getWebhookSigningSecret()).update(`site-chat:${ip || 'unknown'}`).digest('hex').slice(0, 32);
}

async function ensureDay(day: string): Promise<void> {
  await prisma.$executeRaw`INSERT INTO site_chat_daily (day) VALUES (${day}) ON CONFLICT (day) DO NOTHING`;
}

/** Counts one text message if today's site-wide cap allows it. */
export async function takeTextMessage(settings: SiteChatSettings, now = new Date()): Promise<boolean> {
  const day = istDay(now);
  await ensureDay(day);
  const rows = await prisma.$queryRaw<Array<{ n: number }>>`UPDATE site_chat_daily
    SET text_messages = text_messages + 1, updated_at = NOW()
    WHERE day = ${day} AND text_messages < ${settings.textPerDay}
    RETURNING text_messages AS n`;
  return rows.length === 1;
}

/** Reserves a whole voice conversation (voiceMaxSeconds) against today's minutes, or refuses. */
export async function reserveVoice(settings: SiteChatSettings, now = new Date()): Promise<{ day: string; reservedSeconds: number } | null> {
  const day = istDay(now);
  const reserve = settings.voiceMaxSeconds;
  await ensureDay(day);
  const rows = await prisma.$queryRaw<Array<{ n: number }>>`UPDATE site_chat_daily
    SET voice_seconds = voice_seconds + ${reserve}, voice_sessions = voice_sessions + 1, updated_at = NOW()
    WHERE day = ${day} AND voice_seconds + ${reserve} <= ${settings.voiceMinutesPerDay * 60}
    RETURNING voice_seconds AS n`;
  return rows.length === 1 ? { day, reservedSeconds: reserve } : null;
}

/** Gives back the unused part of a reservation when the conversation ends. Never throws. */
export async function settleVoice(r: { day: string; reservedSeconds: number }, usedSeconds: number): Promise<void> {
  const unused = Math.max(0, r.reservedSeconds - Math.max(0, Math.ceil(usedSeconds)));
  if (!unused) return;
  await prisma.$executeRaw`UPDATE site_chat_daily SET voice_seconds = GREATEST(0, voice_seconds - ${unused}), updated_at = NOW() WHERE day = ${r.day}`.catch(() => {});
}

export async function countLead(now = new Date()): Promise<void> {
  const day = istDay(now);
  await ensureDay(day);
  await prisma.$executeRaw`UPDATE site_chat_daily SET leads = leads + 1, updated_at = NOW() WHERE day = ${day}`;
}

/** Daily totals for the admin console (oldest first, missing days as zero). */
export async function dailyTotals(days: number, now = new Date()) {
  const list: string[] = [];
  for (let i = days - 1; i >= 0; i--) list.push(istDay(new Date(now.getTime() - i * 86_400_000)));
  const rows = await prisma.siteChatDaily.findMany({ where: { day: { in: list } } });
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return list.map((day) => {
    const r = byDay.get(day);
    return { day, textMessages: r?.textMessages ?? 0, voiceSessions: r?.voiceSessions ?? 0, voiceMinutes: Math.round(((r?.voiceSeconds ?? 0) / 60) * 10) / 10, leads: r?.leads ?? 0 };
  });
}

// ─── Per-visitor windows (memory) ───────────────────────────────────────────

const MAX_VISITORS = 50_000;
const windows = new Map<string, number[]>();

function take(key: string, limit: number, windowMs: number, now: number): boolean {
  const list = (windows.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= limit) {
    windows.set(key, list);
    return false;
  }
  list.push(now);
  windows.delete(key);
  windows.set(key, list);
  if (windows.size > MAX_VISITORS) windows.delete(windows.keys().next().value as string);
  return true;
}

export function visitorMayText(visitor: string, settings: SiteChatSettings, now = Date.now()): boolean {
  return take(`t:${visitor}`, settings.textPerVisitorPerHour, 3_600_000, now);
}

export function visitorMayStartVoice(visitor: string, settings: SiteChatSettings, now = Date.now()): boolean {
  return take(`v:${visitor}`, settings.voicePerVisitorPerDay, 86_400_000, now);
}

/** Lead form submissions per visitor (spam guard): 5 per hour. */
export function visitorMaySubmitLead(visitor: string, now = Date.now()): boolean {
  return take(`l:${visitor}`, 5, 3_600_000, now);
}

let activeVoice = 0;
export const voiceSlots = {
  tryTake(max: number): boolean {
    if (activeVoice >= max) return false;
    activeVoice++;
    return true;
  },
  release(): void {
    activeVoice = Math.max(0, activeVoice - 1);
  },
  active(): number {
    return activeVoice;
  },
};

export function resetSiteChatQuotaForTests(): void {
  windows.clear();
  activeVoice = 0;
}

