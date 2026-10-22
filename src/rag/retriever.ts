/**
 * RAG Retriever — orchestrates search strategies and context assembly.
 * Supports semantic, hybrid, and filtered retrieval.
 */
import { db, getSetting } from '../db/sqlite';
import { searchSimilar, VectorSearchResult } from './vectorStore';
import { getEmbedding } from './embedding';
import { RagSearchRequest, RagSearchResult, RagChatRequest, RagChatResponse, DocChunk, ChunkMetadata } from '../types';
import { callUnifiedLlm } from '../llm';

export interface RetrievalResult {
  chunks: RagSearchResult[];
  strategy: string;
  totalElapsed: number;
}

/**
 * Execute a RAG search with the specified strategy.
 */
export async function searchRag(request: RagSearchRequest): Promise<RetrievalResult> {
  const start = Date.now();
  const strategy = request.strategy || await autoSelectStrategy(request.query);

  // Generate query embedding
  const queryEmbedding = await getEmbedding(request.query);

  let results: VectorSearchResult[];

  if (strategy === 'filtered') {
    results = searchSimilar(queryEmbedding, request.topK || 5, {
      category: request.category,
      tags: request.tags,
    });
  } else if (strategy === 'hybrid') {
    // Semantic search + FTS keyword matching, then weighted merge
    const semanticResults = searchSimilar(queryEmbedding, (request.topK || 5) * 2, {
      category: request.category,
      tags: request.tags,
    });

    // FTS search (if FTS5 table exists)
    const ftsResults = ftsSearch(request.query, request.topK || 5, request.category);

    // Merge and deduplicate
    results = mergeResults(semanticResults, ftsResults, 0.6, 0.4);
  } else {
    // Default: semantic search
    results = searchSimilar(queryEmbedding, request.topK || 5, {
      category: request.category,
      tags: request.tags,
    });
  }

  // Enrich with chunk content and document metadata
  const enrichedResults = enrichResults(results);

  return {
    chunks: enrichedResults,
    strategy,
    totalElapsed: Date.now() - start,
  };
}

/**
 * RAG-powered chat: search + generate answer.
 */
export async function chatWithRag(request: RagChatRequest): Promise<RagChatResponse> {
  // Search for relevant context
  const searchResult = await searchRag({
    query: request.message,
    topK: request.topK || 5,
    category: request.category,
    strategy: 'hybrid',
  });

  // Build context from search results
  const context = searchResult.chunks
    .map((r, i) => `[Source ${i + 1}: ${r.docTitle} (${r.docPath})]\n${r.chunk.content}`)
    .join('\n\n---\n\n');

  // Construct prompt
  const systemPrompt = getSetting('ragSystemPrompt', `你是一个基于本地知识库的问答助手。请根据以下文档内容回答用户的问题。
如果知识库中没有相关信息，请明确告知用户。回答时请引用来源。

相关文档：
${context}`);

  const provider = request.provider || getSetting('selectedProvider', 'google-gemini');
  const model = request.model || getSetting('chatModel', getSetting('selectedModel', 'gpt-4o-mini'));

  // Call LLM
  const answer = await callUnifiedLlm({
    systemInstruction: systemPrompt,
    prompt: request.message,
    schema: {
      type: 'object',
      properties: {
        answer: { type: 'string' },
        sources: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              docTitle: { type: 'string' },
              docPath: { type: 'string' },
              relevance: { type: 'number' },
            },
          },
        },
      },
      required: ['answer', 'sources'],
    },
    model,
  });

  // Parse response
  let parsed: { answer: string; sources: Array<{ docTitle: string; docPath: string; relevance: number }> };
  try {
    parsed = JSON.parse(answer);
  } catch {
    parsed = { answer: answer, sources: [] };
  }

  return {
    answer: parsed.answer || answer,
    sources: searchResult.chunks.map(r => ({
      docTitle: r.docTitle,
      docPath: r.docPath,
      score: r.score,
      chunkContent: r.chunk.content.substring(0, 200) + '...',
    })),
    model,
    provider,
  };
}

/**
 * Find similar documents to a given document.
 */
export async function recommendSimilarDocs(docId: string, topK = 5): Promise<RagSearchResult[]> {
  if (!db) return [];

  // Get the first chunk of the document as the query
  const chunk = db.prepare('SELECT content FROM doc_chunks WHERE docId = ? LIMIT 1').get(docId) as { content: string } | undefined;
  if (!chunk) return [];

  // Generate embedding from the chunk
  const embedding = await getEmbedding(chunk.content);

  // Search for similar chunks, excluding the source document
  const results = searchSimilar(embedding, topK + 3);
  const enriched = enrichResults(results.filter(r => r.docId !== docId));

  return enriched.slice(0, topK);
}

/**
 * Auto-select the best retrieval strategy based on query analysis.
 */
async function autoSelectStrategy(query: string): Promise<'semantic' | 'hybrid' | 'filtered'> {
  // Simple heuristic: if query has specific terms (quoted, proper nouns), use hybrid
  if (query.includes('"') || /[A-Z][a-z]+ [A-Z][a-z]+/.test(query)) {
    return 'hybrid';
  }
  // If query is very short (< 5 chars), use semantic
  if (query.length < 5) {
    return 'semantic';
  }
  // Default: hybrid
  return 'hybrid';
}

/**
 * FTS5 keyword search.
 */
function ftsSearch(query: string, topK: number, category?: string): VectorSearchResult[] {
  if (!db) return [];

  try {
    // Check if FTS5 table exists
    const hasFts = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='doc_chunks_fts'").get();
    if (!hasFts) return [];

    const sql = category
      ? `SELECT c.id as chunk_id, c.docId as doc_id, rank as score FROM doc_chunks_fts f
         JOIN doc_chunks c ON f.rowid = c.rowid
         WHERE f MATCH ? AND c.metadata LIKE ?
         ORDER BY rank LIMIT ?`
      : `SELECT c.id as chunk_id, c.docId as doc_id, rank as score FROM doc_chunks_fts f
         JOIN doc_chunks c ON f.rowid = c.rowid
         WHERE f MATCH ?
         ORDER BY rank LIMIT ?`;

    const params = category
      ? [query, `%${category}%`, topK]
      : [query, topK];

    const results = db.prepare(sql).all(...params) as Array<{ chunk_id: string; doc_id: string; score: number }>;

    return results.map(r => ({
      chunkId: r.chunk_id,
      docId: r.doc_id,
      score: Math.abs(r.score),  // FTS rank is negative
      distance: 1 - Math.abs(r.score),
    }));
  } catch {
    return [];
  }
}

/**
 * Merge semantic and FTS results with weighted scores.
 */
function mergeResults(
  semantic: VectorSearchResult[],
  fts: VectorSearchResult[],
  semanticWeight: number,
  ftsWeight: number
): VectorSearchResult[] {
  const combined = new Map<string, VectorSearchResult>();

  // Normalize scores to 0-1 range
  const maxSemantic = semantic.length > 0 ? Math.max(...semantic.map(r => r.score)) : 1;
  const maxFts = fts.length > 0 ? Math.max(...fts.map(r => r.score)) : 1;

  for (const r of semantic) {
    combined.set(r.chunkId, {
      ...r,
      score: (r.score / maxSemantic) * semanticWeight,
    });
  }

  for (const r of fts) {
    const existing = combined.get(r.chunkId);
    const normalizedScore = (r.score / maxFts) * ftsWeight;
    if (existing) {
      existing.score += normalizedScore;
    } else {
      combined.set(r.chunkId, {
        ...r,
        score: normalizedScore,
      });
    }
  }

  // Sort by combined score
  return Array.from(combined.values()).sort((a, b) => b.score - a.score);
}

/**
 * Enrich search results with chunk content and document metadata.
 */
function enrichResults(results: VectorSearchResult[]): RagSearchResult[] {
  if (!db) return [];

  return results.map(r => {
    const chunk = db.prepare('SELECT * FROM doc_chunks WHERE id = ?').get(r.chunkId) as DocChunk | undefined;
    const doc = db.prepare('SELECT title, path FROM knowledge_docs WHERE id = ?').get(r.docId) as { title: string; path: string } | undefined;

    let metadata: ChunkMetadata = { docTitle: '', category: '', tags: [], source: '', docPath: '' };
    if (chunk?.metadata) {
      try {
        metadata = typeof chunk.metadata === 'string' ? JSON.parse(chunk.metadata) : chunk.metadata;
      } catch {}
    }

    return {
      chunk: chunk || { id: r.chunkId, docId: r.docId, chunkIndex: 0, content: '', metadata, createdAt: '' },
      score: r.score,
      docTitle: doc?.title || metadata.docTitle || r.docId,
      docPath: doc?.path || metadata.docPath || '',
    };
  });
}

/**
 * Initialize FTS5 table for hybrid search.
 */
export function initFtsIndex(): void {
  if (!db) return;

  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts5(
        content,
        content='doc_chunks',
        content_rowid='rowid'
      );
      CREATE TRIGGER IF NOT EXISTS doc_chunks_ai AFTER INSERT ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
      CREATE TRIGGER IF NOT EXISTS doc_chunks_ad AFTER DELETE ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES('delete', old.rowid, old.content);
      END;
      CREATE TRIGGER IF NOT EXISTS doc_chunks_au AFTER UPDATE ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES('delete', old.rowid, old.content);
        INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
    `);

    // Populate FTS index
    const chunks = db.prepare('SELECT rowid, content FROM doc_chunks').all() as Array<{ rowid: number; content: string }>;
    const insertStmt = db.prepare('INSERT INTO doc_chunks_fts(rowid, content) VALUES (?, ?)');

    for (const chunk of chunks) {
      try {
        insertStmt.run(chunk.rowid, chunk.content);
      } catch {
        // Already indexed
      }
    }
  } catch (err) {
    console.warn('[retriever] FTS5 init failed:', err);
  }
}
