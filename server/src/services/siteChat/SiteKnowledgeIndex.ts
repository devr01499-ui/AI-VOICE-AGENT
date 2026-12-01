/**
 * Retrieval for the website chatbot (RAG): keyword ranking (BM25) over the website's own passages,
 * blended with meaning-based similarity (embeddings) when the embedding service answers in time.
 * The corpus is small (~120 passages), so it lives in memory; passage embeddings are made once per
 * knowledge version and cached. If embeddings fail, keyword ranking alone still answers.
 *
 * Prices never come from passages: pricingFacts() reads the live plan table, which the admin console
 * can change, so the chatbot always quotes what checkout will charge.
 */
import { SITE_KNOWLEDGE, SITE_KNOWLEDGE_VERSION } from '../../config/siteKnowledge.generated';
import { PLAN_VALIDITY_DAYS, WEBSITE_PLAN_KEYS } from '../../config/plans';
import { PlatformConfigService } from '../PlatformConfigService';
import { getEmbedding, getEmbeddingsBatch } from '../../utils/embedding';
import { logger } from '../../utils/logger';
import { siteChatApiKey } from './siteChatKey';
import type { SiteKnowledgeChunk, SiteChatSettings } from './types';

/** Meaning-based search. Default: Gemini embeddings on the chatbot's own key; null = keyword ranking only. */
export interface SiteEmbedder {
  passages(items: Array<{ text: string; title: string }>): Promise<number[][]>;
  query(text: string, refId?: string): Promise<number[]>;
}

const geminiEmbedder: SiteEmbedder = {
  passages: (items) => getEmbeddingsBatch(items, 'RETRIEVAL_DOCUMENT', 4, undefined, { userId: null, source: 'website_chat_text', refId: 'knowledge-index', apiKey: siteChatApiKey() }),
  query: (text, refId) => getEmbedding(text, 'RETRIEVAL_QUERY', undefined, { userId: null, source: 'website_chat_text', refId, apiKey: siteChatApiKey() }),
};

let embedder: SiteEmbedder | null = geminiEmbedder;
/** Tests only: a deterministic embedder, or null for keyword ranking only. */
export function setSiteEmbedderForTests(e: SiteEmbedder | null | 'default'): void {
  embedder = e === 'default' ? geminiEmbedder : e;
  corpus = null;
}

const STOP = new Set(('a an the and or but if of to in on at for with by from is are was were be been am do does did can could ' +
  'will would should shall may might must i me my we our you your it its this that these those there here what which who whom ' +
  'how why when where about as into than then so not no yes please tell know want need get got any some much many more most ' +
  'kya hai hain ka ki ke ko se me mein aur ya bhi kaise kitna kitne kab kahan').split(' '));

export function tokenize(text: string): string[] {
  return (String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t));
}

interface Indexed {
  chunk: SiteKnowledgeChunk;
  tf: Map<string, number>;
  len: number;
}

interface Corpus {
  key: string;
  docs: Indexed[];
  df: Map<string, number>;
  avgLen: number;
  vectors: number[][] | null;
  vectorsPending: Promise<void> | null;
}

let corpus: Corpus | null = null;
// The question's embedding must not hold up the answer: keyword ranking alone is used past this.
const QUERY_EMBED_TIMEOUT_MS = 700;

function corpusChunks(settings: Pick<SiteChatSettings, 'extraKnowledge'>): SiteKnowledgeChunk[] {
  const extra = settings.extraKnowledge.map((e, i) => ({ id: `owner-${i + 1}`, title: e.q, url: null, text: `${e.q} ${e.a}` }));
  return [...extra, ...SITE_KNOWLEDGE];
}

function build(settings: Pick<SiteChatSettings, 'extraKnowledge'>): Corpus {
  const chunks = corpusChunks(settings);
  const key = `${SITE_KNOWLEDGE_VERSION}:${JSON.stringify(settings.extraKnowledge)}`;
  if (corpus && corpus.key === key) return corpus;
  const df = new Map<string, number>();
  const docs = chunks.map((chunk) => {
    // The title counts twice: it is the passage's question or heading.
    const tokens = [...tokenize(chunk.title), ...tokenize(chunk.title), ...tokenize(chunk.text)];
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    return { chunk, tf, len: tokens.length };
  });
  corpus = { key, docs, df, avgLen: docs.reduce((a, d) => a + d.len, 0) / Math.max(1, docs.length), vectors: null, vectorsPending: null };
  return corpus;
}

function bm25(c: Corpus, query: string[]): number[] {
  const k1 = 1.4;
  const b = 0.75;
  const N = c.docs.length;
  return c.docs.map((d) => {
    let s = 0;
    for (const q of new Set(query)) {
      const f = d.tf.get(q);
      if (!f) continue;
      const n = c.df.get(q) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / c.avgLen)));
    }
    return s;
  });
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Starts embedding the passages (once per knowledge version) without waiting for it. */
function warmVectors(c: Corpus): void {
  if (c.vectors || c.vectorsPending || !embedder || !siteChatApiKey()) return;
  c.vectorsPending = embedder
    .passages(c.docs.map((d) => ({ text: d.chunk.text, title: d.chunk.title })))
    .then((v) => { if (corpus === c) c.vectors = v; })
    .catch((err) => { logger.warn('[SITE_CHAT] passage embeddings unavailable; keyword search only', { error: String(err?.message || err).slice(0, 160) }); })
    .finally(() => { c.vectorsPending = null; });
}

export interface RetrievedPassage {
  chunk: SiteKnowledgeChunk;
  score: number;
}

/** Best passages for a question. Never throws: worst case is keyword ranking only. */
export async function searchSiteKnowledge(
  query: string,
  settings: Pick<SiteChatSettings, 'extraKnowledge'>,
  opts: { k?: number; refId?: string } = {}
): Promise<RetrievedPassage[]> {
  const c = build(settings);
  const k = Math.max(1, Math.min(opts.k ?? 5, 8));
  const words = tokenize(query);
  const lexical = bm25(c, words);
  const maxLex = Math.max(...lexical, 0);
  let semantic: number[] | null = null;
  warmVectors(c);
  if (c.vectors && embedder) {
    try {
      const qv = await Promise.race([
        embedder.query(query.slice(0, 1000), opts.refId),
        new Promise<null>((r) => setTimeout(() => r(null), QUERY_EMBED_TIMEOUT_MS).unref?.()),
      ]);
      if (qv) semantic = c.vectors.map((v) => cosine(qv, v));
    } catch {
      semantic = null;
    }
  }
  const scored = c.docs.map((d, i) => {
    const lex = maxLex > 0 ? lexical[i] / maxLex : 0;
    const sem = semantic ? Math.max(0, semantic[i]) : 0;
    return { chunk: d.chunk, score: semantic ? 0.45 * lex + 0.55 * sem : lex };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/**
 * Live prices and limits of the plans the website offers (WEBSITE_PLAN_KEYS, still on sale), as plain
 * sentences: the only allowed price source. Plans not on the website (trial, starter) are never quoted.
 */
export async function pricingFacts(): Promise<string> {
  await PlatformConfigService.ensureLoaded();
  const plans = PlatformConfigService.getPublicState().plans.filter((p) => p.purchasable && WEBSITE_PLAN_KEYS.includes(p.key));
  if (!plans.length) return 'No plan is on sale right now; ask the visitor to contact the team.';
  const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;
  // Prices include 18% GST (InvoiceService splits the GST out of the amount paid).
  return plans
    .map((p) => `${p.name} plan: ${inr(p.price)} (GST included), one-time payment for ${p.minutes.toLocaleString('en-IN')} calling minutes, valid ${PLAN_VALIDITY_DAYS} days; `
      + `${p.maxConcurrentCalls} call${p.maxConcurrentCalls === 1 ? '' : 's'} at a time; up to ${p.kbDocuments} knowledge-base documents; `
      + `${p.calendars} Google Calendar${p.calendars === 1 ? '' : 's'}; ${p.bookingsPerMonth} calendar bookings per month.`)
    .join('\n');
}

/** Tests only. */
export function resetSiteKnowledgeIndexForTests(): void {
  corpus = null;
}
