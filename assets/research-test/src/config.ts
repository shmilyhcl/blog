/**
 * Configuration management for the knowledge base application.
 * Loads settings from environment variables with sensible defaults.
 */

export interface AppConfig {
  /** Google AI API key for embeddings and chat generation */
  googleApiKey: string;
  /** Model used for text embeddings */
  embeddingModel: string;
  /** Model used for chat generation */
  chatModel: string;
  /** Dimensionality of embedding vectors */
  embeddingDimension: number;
  /** Max tokens per chunk when splitting documents */
  chunkSize: number;
  /** Overlap between consecutive chunks */
  chunkOverlap: number;
  /** Number of chunks to retrieve per query */
  topK: number;
  /** SQLite database file path */
  dbPath: string;
  /** Port for the Express server */
  port: number;
}

/**
 * Load configuration from environment variables.
 * Falls back to defaults for non-critical settings.
 */
export function loadConfig(): AppConfig {
  const googleApiKey = process.env.GOOGLE_API_KEY ?? "";
  const embeddingModel = process.env.EMBEDDING_MODEL ?? "text-embedding-004";
  const chatModel = process.env.CHAT_MODEL ?? "gemini-2.0-flash";
  const dbPath = process.env.KB_DB_PATH ?? "data/knowledge.db";
  const port = parseInt(process.env.KB_PORT ?? "3100", 10);

  return {
    googleApiKey,
    embeddingModel,
    chatModel,
    embeddingDimension: 768, // text-embedding-004 produces 768-dim vectors
    chunkSize: parseInt(process.env.KB_CHUNK_SIZE ?? "500", 10),
    chunkOverlap: parseInt(process.env.KB_CHUNK_OVERLAP ?? "50", 10),
    topK: parseInt(process.env.KB_TOP_K ?? "5", 10),
    dbPath,
    port,
  };
}
