/**
 * External knowledge adapter — talks to a MetaRag instance
 * (https://github.com/… multi-source RAG engine, REST API) for retrieval over
 * an externally managed knowledge base.
 *
 * Configuration lives in system_settings (editable from the Knowledge panel's
 * Settings tab):
 *   metarag_base_url  e.g. http://127.0.0.1:9000
 *   metarag_api_key   optional — sent as X-API-Key
 *   metarag_kb_ids    optional comma-separated knowledge-base ids
 *
 * All queries degrade gracefully: any failure returns null and callers must
 * carry on without external context.
 */
import { getSetting } from '../db/sqlite';

export interface MetaRagConfig {
  baseUrl: string;
  apiKey: string;
  kbIds: string[];
}

export interface KnowledgeAnswer {
  answer: string;
  references: Array<{ chunk_id?: string; document_id?: string; text?: string; score?: number }>;
}

export function getMetaRagConfig(): MetaRagConfig | null {
  const baseUrl = (getSetting('metarag_base_url', '') || '').trim();
  if (!baseUrl) return null;
  const kbIds = (getSetting('metarag_kb_ids', '') || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  return {
    baseUrl: baseUrl.replace(/\/$/, ''),
    apiKey: (getSetting('metarag_api_key', '') || '').trim(),
    kbIds,
  };
}

/** Ask the external knowledge base; returns null when unconfigured/unreachable. */
export async function queryExternalKnowledge(question: string, topK = 5): Promise<KnowledgeAnswer | null> {
  const config = getMetaRagConfig();
  if (!config || !question.trim()) return null;

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.apiKey) headers['X-API-Key'] = config.apiKey;
    const res = await fetch(`${config.baseUrl}/api/rag/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        question,
        top_k: topK,
        ...(config.kbIds.length ? { knowledge_base_ids: config.kbIds } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const body = await res.json() as any;
    const data = body?.data ?? body;
    if (!data?.answer) return null;
    return {
      answer: String(data.answer),
      references: Array.isArray(data.references) ? data.references : [],
    };
  } catch {
    return null;
  }
}

/** Compact retrieval block for prompt injection. Empty string when nothing. */
export function formatKnowledgeBlock(answer: KnowledgeAnswer | null, maxChars = 2500): string {
  if (!answer || !answer.answer) return '';
  const refs = answer.references
    .slice(0, 3)
    .map((r, i) => `[${i + 1}] ${String(r.text || '').slice(0, 200)}`)
    .join('\n');
  const block = `【外部知识库参考】\n${answer.answer.slice(0, maxChars)}${refs ? `\n\n来源片段:\n${refs}` : ''}`;
  return block;
}
