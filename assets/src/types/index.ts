/**
 * Types for the Assets Backend — MD document management, annotations,
 * relationships, parsing status, and async task scheduling.
 */

// ─── MD Document ───────────────────────────────────────────────────────────

export type DocCategory = 'novel' | 'reference' | 'research' | 'prompt' | 'template' | 'custom';

export type DocStatus = 'pending' | 'parsing' | 'parsed' | 'failed' | 'archived';

export type ParsingStage = 'idle' | 'fetching' | 'extracting' | 'summarizing' | 'embedding' | 'done' | 'error';

export interface MdDocument {
  id: string;
  title: string;
  path: string;               // relative path under the assets root
  category: DocCategory | null;
  content: string;            // full markdown text
  summary: string | null;     // AI-generated abstract
  wordCount: number;
  tags: string[];             // user-defined labels
  annotations: Annotation[];  // highlights + notes
  relatedDocIds: string[];    // cross-document associations
  status: DocStatus;
  parseStage: ParsingStage;
  parseError: string | null;
  sourceType: 'file' | 'url' | 'manual' | 'upload';
  sourceUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Annotation {
  id: string;
  text: string;        // highlighted excerpt
  note: string;        // user's note
  createdAt: string;
}

// ─── Doc Chunk (for RAG) ──────────────────────────────────────────────────

export interface DocChunk {
  id: string;
  docId: string;
  chunkIndex: number;
  content: string;
  embedding: number[] | null;
  metadata: ChunkMetadata;
  createdAt: string;
}

export interface ChunkMetadata {
  docTitle: string;
  category: string | null;
  tags: string[];
  sourceType: string;
}

// ─── Category ─────────────────────────────────────────────────────────────

export interface DocCategoryDef {
  id: string;
  name: string;
  slug: DocCategory | 'custom';
  description: string;
  sortOrder: number;
  createdAt: string;
}

// ─── Embedding Cache ──────────────────────────────────────────────────────

export interface EmbeddingCache {
  id: string;
  textHash: string;       // SHA-256 of the source text
  embedding: number[];
  provider: string;
  model: string;
  dimensions: number;
  createdAt: string;
}

// ─── Async Task (for URL watch / parse / summary jobs) ────────────────────

export type TaskType = 'url-fetch' | 'file-parse' | 'summary' | 'embedding' | 'scan';

export type TaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface AsyncTask {
  id: string;
  type: TaskType;
  payload: Record<string, any>;   // serialisable input data
  status: TaskStatus;
  result: string | null;          // output or error message
  docId: string | null;           // associated document
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  retryCount: number;
  maxRetries: number;
}

// ─── URL Watcher Config ───────────────────────────────────────────────────

export interface UrlWatchConfig {
  id: string;
  url: string;
  category: DocCategory | null;
  tags: string[];
  intervalSeconds: number;       // polling frequency
  lastFetchAt: string | null;
  lastContentHash: string | null; // SHA-256 of last fetched content
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// ─── LLM Provider Abstraction ─────────────────────────────────────────────

export interface LlmRequest {
  systemInstruction?: string;
  prompt: string;
  model: string;
  schema?: Record<string, any>;   // JSON Schema for structured output
}

export interface LlmResponse {
  text: string;
  model: string;
  provider: string;
  usage?: { promptTokens: number; completionTokens: number };
}

export interface ProviderConfig {
  name: string;
  keyEnv: string;          // env var name for API key
  urlSetting: string;      // base URL (OpenAI-compatible)
  defaultUrl: string;
}
