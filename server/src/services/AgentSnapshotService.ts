/**
 * Agent snapshot per call (U6, docs/COMPETITOR_GAP_BOLNA.md 9.3): which version of the agent ran.
 *
 * When a call's voice session starts, the settings that shape what the agent says are saved:
 * prompt, opening line, voice, model, temperature, language, function names, knowledge-base count
 * and (for flow agents) the number of steps. Identical settings share one saved version
 * (AgentVersion, matched by a hash of the content), so a thousand calls on an unchanged agent store
 * one copy; each call keeps a CallEvent 'agent_snapshot' that points at its version.
 *
 * Never stored: secrets (function headers, webhook secrets, MCP tokens) or anything outside the list.
 * Never blocks a call: callers fire and forget; failures are logged and the call goes on.
 */
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { logger } from '../utils/logger';

export interface AgentSnapshot {
  name: string;
  agentType: string;
  systemPrompt: string;
  firstMessage: string | null;
  voice: string | null;
  model: string | null;
  temperature: number | null;
  languageMode: string | null;
  functions: string[];
  knowledgeBaseDocs: number;
  flowSteps: number | null;
}

export interface SnapshotInput {
  agent: {
    id: string;
    name: string;
    agentType?: string | null;
    systemPrompt?: string | null;
    firstMessage?: string | null;
    languageMode?: string | null;
    flowGraph?: string | null;
  };
  rawConfig: any;
  /** What the call actually uses, as resolved by the orchestrator. */
  voice?: string | null;
  model?: string | null;
  temperature?: number | null;
}

const MARK = 'call-snapshot sha256:';
const MAX_PROMPT_CHARS = 60_000;

function flowSteps(flowGraph?: string | null): number | null {
  if (!flowGraph) return null;
  try {
    const g = JSON.parse(flowGraph);
    return Array.isArray(g?.nodes) ? g.nodes.length : null;
  } catch {
    return null;
  }
}

export function buildAgentSnapshot(input: SnapshotInput): AgentSnapshot {
  const { agent, rawConfig } = input;
  const cfg = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const functions = Array.isArray(cfg.functions)
    ? cfg.functions.map((f: any) => (typeof f?.name === 'string' ? f.name : '')).filter(Boolean).slice(0, 50)
    : [];
  return {
    name: agent.name,
    agentType: agent.agentType || 'prompt',
    systemPrompt: String(agent.systemPrompt || '').slice(0, MAX_PROMPT_CHARS),
    firstMessage: agent.firstMessage ? String(agent.firstMessage).slice(0, 2_000) : null,
    voice: input.voice ?? null,
    model: input.model ?? null,
    temperature: typeof input.temperature === 'number' && Number.isFinite(input.temperature) ? input.temperature : null,
    languageMode: agent.languageMode || null,
    functions,
    knowledgeBaseDocs: Array.isArray(cfg.knowledgeBaseIds) ? cfg.knowledgeBaseIds.length : 0,
    flowSteps: flowSteps(agent.flowGraph),
  };
}

export function snapshotHash(s: AgentSnapshot): string {
  return crypto.createHash('sha256').update(JSON.stringify(s)).digest('hex');
}

/** The saved version for these settings: the existing one, or a new one numbered after the last. */
async function versionFor(agentId: string, snapshot: AgentSnapshot): Promise<{ id: string; version: number }> {
  const changelog = MARK + snapshotHash(snapshot);
  for (let tries = 0; tries < 3; tries++) {
    const existing = await prisma.agentVersion.findFirst({ where: { agentId, changelog }, select: { id: true, version: true } });
    if (existing) return existing;
    const last = await prisma.agentVersion.findFirst({ where: { agentId }, orderBy: { version: 'desc' }, select: { version: true } });
    try {
      return await prisma.agentVersion.create({
        data: { agentId, version: (last?.version ?? 0) + 1, agentConfig: JSON.stringify(snapshot), changelog },
        select: { id: true, version: true },
      });
    } catch (err: any) {
      // Two calls started at once and took the same number: look again.
      if (err?.code !== 'P2002') throw err;
    }
  }
  throw new Error('AgentSnapshot: could not save a version after 3 tries');
}

export const AgentSnapshotService = {
  /** Saves which agent settings this call runs with. Resolves to the version, or null on failure. Never throws. */
  async recordForCall(callId: string, input: SnapshotInput, opts: { handoff?: boolean } = {}): Promise<{ version: number } | null> {
    try {
      const snapshot = buildAgentSnapshot(input);
      const v = await versionFor(input.agent.id, snapshot);
      // The answer webhook can start a session the ringing pre-warm already started: one event per version.
      const already = await prisma.callEvent.findFirst({
        where: { callId, eventType: 'agent_snapshot', payload: { contains: v.id } },
        select: { id: true },
      });
      if (!already) {
        await prisma.callEvent.create({
          data: {
            callId,
            eventType: 'agent_snapshot',
            payload: JSON.stringify({ agentId: input.agent.id, agentVersionId: v.id, version: v.version, handoff: Boolean(opts.handoff) }),
          },
        });
      }
      return { version: v.version };
    } catch (err) {
      logger.warn('AgentSnapshot: not saved for this call', { callId, error: String(err) });
      return null;
    }
  },
};
