import { prisma } from '../lib/prisma';

/**
 * Daily limit and time estimate of the flow builder's AI assistant (owner 2026-12-26).
 *  - 25 messages per account per IST day; every message counts, whatever the answer. A message that
 *    fails on the platform's side (the AI service times out, is down, or answers twice with something
 *    unusable) is given back. The check and the count are one SQL statement, so simultaneous
 *    messages can never pass the limit, and a server restart does not reset it.
 *  - The estimate shown while the assistant works: a default model (a fixed start plus time per step,
 *    since the answer repeats the whole flow) scaled by how fast the last 7 days of answers really
 *    were, once at least MIN_SAMPLES answers exist.
 */

export const ASSISTANT_DAILY_LIMIT = 25;
/** Admin accounts (support, demos) are not limited; this stands in for "no limit" in the SQL. */
const UNLIMITED = 1_000_000;

const BASE_MS = 4000;
const PER_STEP_MS = 500;
const MAX_STEPS = 120;
const MIN_SAMPLES = 5;
/** A single answer counted in the estimate is capped, so one stuck request cannot skew it. */
const MAX_SAMPLE_MS = 120_000;

export type AssistantEstimate = { baseMs: number; perStepMs: number; measured: boolean };
export type AssistantUsage = { used: number; limit: number | null };

export function istDay(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** The default estimate (before scaling) for a flow of this many steps (call flow + follow-ups). */
export function defaultEstimateMs(steps: number): number {
  const n = Math.min(Math.max(0, Math.floor(Number(steps) || 0)), MAX_STEPS);
  return BASE_MS + PER_STEP_MS * n;
}

/** Counts one message if today's limit allows it; null when the limit is reached. */
export async function takeAssistantMessage(userId: string, limit: number | null, now: Date = new Date()): Promise<{ day: string; used: number } | null> {
  const day = istDay(now);
  const max = limit ?? UNLIMITED;
  const rows = await prisma.$queryRaw<Array<{ n: number }>>`
    INSERT INTO flow_assistant_daily (user_id, day, messages, updated_at) VALUES (${userId}, ${day}, 1, NOW())
    ON CONFLICT (user_id, day) DO UPDATE SET messages = flow_assistant_daily.messages + 1, updated_at = NOW()
    WHERE flow_assistant_daily.messages < ${max}
    RETURNING messages AS n`;
  return rows.length === 1 ? { day, used: Number(rows[0].n) } : null;
}

/** Gives a message back (it failed on the platform's side). */
export async function giveBackAssistantMessage(userId: string, day: string): Promise<void> {
  await prisma.$executeRaw`UPDATE flow_assistant_daily SET messages = GREATEST(0, messages - 1), updated_at = NOW() WHERE user_id = ${userId} AND day = ${day}`;
}

/** Records how long an answered message took, for the estimate. */
export async function recordAssistantAnswer(userId: string, day: string, tookMs: number, steps: number): Promise<void> {
  const took = Math.min(Math.max(0, Math.round(tookMs)), MAX_SAMPLE_MS);
  await prisma.$executeRaw`UPDATE flow_assistant_daily
    SET answered = answered + 1, answer_ms = answer_ms + ${took}, model_ms = model_ms + ${defaultEstimateMs(steps)}, updated_at = NOW()
    WHERE user_id = ${userId} AND day = ${day}`;
}

export async function assistantUsage(userId: string, limit: number | null, now: Date = new Date()): Promise<AssistantUsage> {
  const row = await prisma.flowAssistantDaily.findUnique({ where: { userId_day: { userId, day: istDay(now) } }, select: { messages: true } });
  return { used: row?.messages ?? 0, limit };
}

/** The estimate from the last 7 days of answers on the whole platform (the AI service's speed is shared). */
export async function assistantEstimate(now: Date = new Date()): Promise<AssistantEstimate> {
  const since = istDay(new Date(now.getTime() - 7 * 86400_000));
  const rows = await prisma.$queryRaw<Array<{ answered: bigint | number | null; answer_ms: bigint | number | null; model_ms: bigint | number | null }>>`
    SELECT SUM(answered) AS answered, SUM(answer_ms) AS answer_ms, SUM(model_ms) AS model_ms FROM flow_assistant_daily WHERE day >= ${since} AND day <= ${istDay(now)}`;
  const answered = Number(rows[0]?.answered ?? 0);
  const answerMs = Number(rows[0]?.answer_ms ?? 0);
  const modelMs = Number(rows[0]?.model_ms ?? 0);
  if (answered < MIN_SAMPLES || modelMs <= 0) return { baseMs: BASE_MS, perStepMs: PER_STEP_MS, measured: false };
  const speed = Math.min(Math.max(answerMs / modelMs, 0.3), 5);
  return { baseMs: Math.round(BASE_MS * speed), perStepMs: Math.round(PER_STEP_MS * speed), measured: true };
}
