/**
 * RAG (Retrieval-Augmented Generation)问答 core logic.
 * 1. Embed the user query
 * 2. Find similar chunks via sqlite-vec cosine similarity
 * 3. Assemble a prompt with retrieved context
 * 4. Generate an answer via the LLM
 */

import Database from "better-sqlite3";
import type { AppConfig } from "./config.js";
import { embedText, generateChat } from "./embedder.js";

export interface SearchResult {
  id: number;
  docId: number;
  text: string;
  chunkIndex: number;
  distance: number;
}

export interface RagResponse {
  answer: string;
  sources: Array<{
    docId: number;
    title: string;
    distance: number;
  }>;
}

/**
 * Search for semantically similar chunks using sqlite-vec.
 * Uses cosine distance (1 - cosine_similarity).
 */
export function vectorSearch(
  db: Database.Database,
  config: AppConfig,
  queryEmbedding: Float32Array,
  topK: number
): SearchResult[] {
  const rows = db
    .prepare(
      `
    SELECT
      c.id,
      c.doc_id as docId,
      c.text,
      c.chunk_index as chunkIndex,
      v.distance
    FROM vec_match_chunks c
    JOIN (
      SELECT rowid, distance
      FROM chunks
      WHERE embedding MATCH ?
      ORDER BY distance
      LIMIT ?
    ) v ON v.rowid = c.id
    ORDER BY v.distance
  `
    )
    .all(queryEmbedding.buffer, topK) as Record<string, unknown>[];

  return rows.map((row) => ({
    id: row.id as number,
    docId: row.docId as number,
    text: row.text as string,
    chunkIndex: row.chunkIndex as number,
    distance: row.distance as number,
  }));
}

/**
 * Build the RAG prompt from retrieved context and the user question.
 */
function buildPrompt(
  contextChunks: SearchResult[],
  question: string,
  docTitles: Map<number, string>
): { systemPrompt: string; userMessage: string } {
  const context = contextChunks
    .map(
      (chunk, i) =>
        `[Source ${i + 1}: ${docTitles.get(chunk.docId) || "Unknown"}]\n${chunk.text}`
    )
    .join("\n\n---\n\n");

  const systemPrompt = `你是一个知识库问答助手。请基于以下提供的参考资料来回答用户的问题。
如果参考资料中没有相关信息，请明确告知用户"知识库中没有找到相关信息"，不要编造答案。
回答时请引用信息来源（使用 [Source N] 格式）。
请用中文回答。`;

  const userMessage = `参考资料：
${context}

---

问题：${question}`;

  return { systemPrompt, userMessage };
}

/**
 * Execute a full RAG pipeline: embed → search → generate.
 */
export async function ragQuery(
  db: Database.Database,
  config: AppConfig,
  question: string
): Promise<RagResponse> {
  // Step 1: Embed the query
  const queryEmbedding = await embedText(config, question);

  // Step 2: Vector search for similar chunks
  const results = vectorSearch(db, config, queryEmbedding, config.topK);

  if (results.length === 0) {
    return {
      answer: "知识库中还没有任何内容。请先上传文档或抓取网页内容。",
      sources: [],
    };
  }

  // Step 3: Get document titles for sources
  const docIds = [...new Set(results.map((r) => r.docId))];
  const titleStmt = db.prepare("SELECT id, title FROM documents WHERE id = ?");
  const docTitles = new Map<number, string>();
  for (const id of docIds) {
    const row = titleStmt.get(id) as { id: number; title: string } | undefined;
    if (row) {
      docTitles.set(row.id, row.title);
    }
  }

  // Step 4: Generate answer
  const { systemPrompt, userMessage } = buildPrompt(results, question, docTitles);
  const answer = await generateChat(config, systemPrompt, userMessage);

  // Step 5: Build sources list
  const sources = docIds.map((docId) => ({
    docId,
    title: docTitles.get(docId) || "Unknown",
    distance: results.find((r) => r.docId === docId)?.distance ?? 0,
  }));

  return { answer, sources };
}
