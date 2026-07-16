/** LLM utilities — model selection, unified call, provider config. */
import { GoogleGenAI, Type } from '@google/genai';
import { getSetting, setSetting } from '../db/sqlite';
import { trackApiCall, trackTokens, trackCost, trackRoundDuration } from './metrics';

/** Select model based on task type. */
export function selectModelForTask(taskType: 'coding' | 'review' | 'research'): string {
  const overrides: Record<string, string> = {
    coding: getSetting('codingModel', '') || '',
    review: getSetting('reviewModel', '') || '',
    research: getSetting('researchModel', '') || '',
  };
  if (overrides[taskType]) return overrides[taskType];
  const mainModel = getSetting('selectedModel', 'agnes-2.0-flash');
  return taskType === 'coding' ? mainModel : 'agnes-2.0-flash';
}

const PROVIDER_CONFIG: Record<string, { defaultUrl: string; keySetting: string; urlSetting: string }> = {
  'openai-api': { defaultUrl: 'https://api.openai.com/v1', keySetting: 'openai_api_key', urlSetting: 'OPENAI_API_URL' },
  'deepseek-api': { defaultUrl: 'https://api.deepseek.com/v1', keySetting: 'deepseek_api_key', urlSetting: 'DEEPSEEK_API_URL' },
  'openrouter-api': { defaultUrl: 'https://openrouter.ai/api/v1', keySetting: 'openrouter_api_key', urlSetting: 'OPENROUTER_API_URL' },
  'dashscope-api': { defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keySetting: 'dashscope_api_key', urlSetting: 'DASHSCOPE_API_URL' },
};

export function getGenAi(): GoogleGenAI {
  const key = getSetting('google_api_key', '') || process.env.GEMINI_API_KEY || 'MOCK_KEY_IF_UNDEFINED';
  return new GoogleGenAI({ apiKey: key });
}

function getFallbackProvider(): string {
  return getSetting('fallbackProvider', 'openai-api');
}

export async function callUnifiedLlm(options: {
  prompt: string; model?: string; schema?: Record<string, any>;
  systemInstruction?: string;
}): Promise<string | Record<string, any>> {
  const { prompt, schema, systemInstruction } = options;
  const model = options.model || selectModelForTask('review');

  trackApiCall();
  const startTime = Date.now();

  // Gemini path
  if (model === 'gemini-2.0-flash' || model.includes('gemini')) {
    try {
      const ai = getGenAi();
      const result = await ai.models.generateContent({ model: model || 'gemini-2.0-flash', contents: [{ text: prompt }] });
      trackTokens((result as any).usageMetadata?.totalTokenCount || 0);
      trackRoundDuration(Date.now() - startTime);
      return (result as any).text || '';
    } catch (e: any) {
      console.warn(`[callUnifiedLlm] Gemini failed: ${e?.message}`);
    }
  }

  // OpenAI-compatible path
  const provider = getFallbackProvider();
  const config = PROVIDER_CONFIG[provider] || PROVIDER_CONFIG['openai-api'];
  const apiKey = getSetting(config.keySetting, '') || process.env[config.keySetting.toUpperCase()] || '';
  const baseUrl = getSetting(config.urlSetting, '') || process.env[config.urlSetting] || config.defaultUrl;

  const messages: Array<{ role: string; content: string }> = [];
  if (systemInstruction) messages.push({ role: 'system', content: systemInstruction });
  messages.push({ role: 'user', content: prompt });

  const body: any = { model: model.replace('-api', ''), messages };
  if (schema) body.response_format = { type: 'json_object' };

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP Error from ${provider} (${res.status}): ${text.slice(0, 200)}`);
  }

  const data = await res.json() as any;
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error(`Empty response from ${provider}`);

  const usage = data.usage;
  if (usage) {
    trackTokens(usage.prompt_tokens + usage.completion_tokens);
    trackCost(0);
  }
  trackRoundDuration(Date.now() - startTime);

  if (schema) {
    try { return JSON.parse(content) as Record<string, any>; } catch { return content; }
  }
  return content;
}
