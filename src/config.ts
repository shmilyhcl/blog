/**
 * Centralized configuration module.
 *
 * Mirrors the role of a Flask config.py — reads environment variables with
 * sensible defaults so the rest of the codebase never touches process.env
 * directly.
 */

export interface AppConfig {
  // Server
  port: number;
  nodeEnv: 'development' | 'production' | 'test';

  // Database
  dbPath: string;

  // LLM API Keys (any subset may be present)
  geminiApiKey?: string;
  openaiApiKey?: string;
  openaiApiBaseUrl?: string;
  deepseekApiKey?: string;
  deepseekApiUrl?: string;
  openrouterApiKey?: string;
  openrouterApiUrl?: string;
  dashscopeApiKey?: string;
  dashscopeApiUrl?: string;

  // App
  appUrl?: string;

  // Uploads
  uploadDir: string;
  maxUploadSizeMb: number;
}

function parseNumberEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  return Number.isNaN(parsed) ? fallback : parsed;
}

export const config: AppConfig = {
  // ── Server ────────────────────────────────────────────────
  port: parseNumberEnv('PORT', 3000),
  nodeEnv: (process.env.NODE_ENV as AppConfig['nodeEnv']) || 'development',

  // ── Database ──────────────────────────────────────────────
  dbPath: process.env.DB_PATH || 'data.db',

  // ── LLM API Keys ──────────────────────────────────────────
  geminiApiKey: process.env.GEMINI_API_KEY,
  openaiApiKey: process.env.OPENAI_API_KEY,
  openaiApiBaseUrl: process.env.API_BASE_URL,
  deepseekApiKey: process.env.DEEPSEEK_API_KEY,
  deepseekApiUrl: process.env.DEEPSEEK_API_URL,
  openrouterApiKey: process.env.OPENROUTER_API_KEY,
  openrouterApiUrl: process.env.OPENROUTER_API_URL,
  dashscopeApiKey: process.env.DASHSCOPE_API_KEY,
  dashscopeApiUrl: process.env.DASHSCOPE_API_URL,

  // ── App ───────────────────────────────────────────────────
  appUrl: process.env.APP_URL,

  // ── Uploads ───────────────────────────────────────────────
  uploadDir: process.env.UPLOAD_DIR || 'uploads',
  maxUploadSizeMb: parseNumberEnv('MAX_UPLOAD_SIZE_MB', 10),
};

/**
 * Returns true if at least one LLM provider key is configured.
 */
export function hasAnyLLMProvider(): boolean {
  return !!(
    config.geminiApiKey ||
    config.openaiApiKey ||
    config.deepseekApiKey ||
    config.openrouterApiKey ||
    config.dashscopeApiKey
  );
}
