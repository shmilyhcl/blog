import { GoogleGenAI, Type } from '@google/genai';
import { getSetting } from './db/sqlite';

export { Type };

function getGenAi(): GoogleGenAI {
  const key = getSetting('google_api_key', '') || process.env.GEMINI_API_KEY || 'MOCK_KEY_IF_UNDEFINED';
  const baseUrl = process.env.API_BASE_URL || '';
  const httpOptions: any = { headers: { 'User-Agent': 'aistudio-build' } };
  if (baseUrl) httpOptions.baseUrl = baseUrl;
  return new GoogleGenAI({ apiKey: key, httpOptions });
}

const PROVIDER_CONFIG: Record<string, { defaultUrl: string; keySetting: string; urlSetting: string }> = {
  'openai-api':     { defaultUrl: 'https://api.openai.com/v1',               keySetting: 'openai_api_key',   urlSetting: 'openai_api_url' },
  'deepseek-api':   { defaultUrl: 'https://api.deepseek.com/v1',             keySetting: 'deepseek_api_key', urlSetting: 'deepseek_api_url' },
  'openrouter-api': { defaultUrl: 'https://openrouter.ai/api/v1',            keySetting: 'openrouter_api_key', urlSetting: 'openrouter_api_url' },
  'dashscope-api':  { defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keySetting: 'dashscope_api_key', urlSetting: 'dashscope_api_url' },
};

const llmFailureCount = new Map<string, number>();
const MAX_LLM_FAILURES_BEFORE_FALLBACK = 3;

export async function callUnifiedLlm(options: {
  systemInstruction?: string; prompt: string; schema: any; model: string;
}): Promise<string> {
  const provider = getSetting('selectedProvider', 'google-gemini');
  if (provider === 'google-gemini') {
    const ai = getGenAi();
    const config: any = { responseMimeType: 'application/json', responseSchema: options.schema };
    if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
    const response = await ai.models.generateContent({
      model: options.model, contents: [{ text: options.prompt }], config,
    });
    return response.text || '{}';
  }

  const pConfig = PROVIDER_CONFIG[provider];
  if (!pConfig) {
    console.warn(`[LLM] Unknown provider "${provider}", falling back to Gemini`);
    const ai = getGenAi();
    const config: any = { responseMimeType: 'application/json', responseSchema: options.schema };
    if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
    const response = await ai.models.generateContent({
      model: 'gemini-2.0-flash',
      contents: [{ text: `[System override fallback from ${provider} due to missing API Key]:\n${options.prompt}` }],
      config,
    });
    return response.text || '{}';
  }

  const apiKey = getSetting(pConfig.keySetting, '') || process.env[`${pConfig.keySetting.toUpperCase()}`] || '';
  const baseUrl = getSetting(pConfig.urlSetting, '') || pConfig.defaultUrl;

  if (!apiKey) {
    console.log(`[LLM] Missing API key for ${provider}, falling back to Gemini`);
    const ai = getGenAi();
    const config: any = { responseMimeType: 'application/json', responseSchema: options.schema };
    if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
    const response = await ai.models.generateContent({
      model: 'agnes-2.0-flash',
      contents: [{ text: `[System override fallback from ${provider} due to missing API Key]:\n${options.prompt}` }],
      config,
    });
    return response.text || '{}';
  }

  const messages: any[] = [];
  if (options.systemInstruction) messages.push({ role: 'system', content: options.systemInstruction });
  messages.push({
    role: 'user',
    content: `${options.prompt}\n\nPlease output your response as valid JSON matching this schema:\n${JSON.stringify(options.schema, null, 2)}`,
  });

  const fetchUrl = `${baseUrl.trim().replace(/\/$/, '')}/chat/completions`;
  const maxRetries = 2;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`,
      };
      if (provider === 'openrouter-api') {
        headers['HTTP-Referer'] = 'http://localhost:3000';
        headers['X-Title'] = 'Dual Agent Orchestrator';
      }
      const res = await fetch(fetchUrl, {
        method: 'POST', headers,
        body: JSON.stringify({ model: options.model, messages, response_format: { type: 'json_object' }, temperature: 0.2 }),
      });
      if (res.status === 500 || res.status === 503) {
        const errorBody = await res.text();
        lastError = new Error(`HTTP Error from ${provider} (${res.status}): ${errorBody}`);
        if (attempt < maxRetries) {
          await new Promise(r => setTimeout(r, 1000 * Math.pow(2, attempt)));
          continue;
        }
        throw lastError;
      }
      if (!res.ok) throw new Error(`HTTP Error from ${provider} (${res.status}): ${await res.text()}`);
      const data = await res.json() as any;
      const content = data.choices?.[0]?.message?.content;
      if (!content) throw new Error(`Empty completion content returned by ${provider}`);
      return content;
    } catch (err: any) {
      if (lastError && attempt < maxRetries) continue;
      throw err;
    }
  }
  throw lastError || new Error('callUnifiedLlm failed');
}

export function safeJsonParse(raw: string, fallback: Record<string, any>, context = ''): Record<string, any> {
  try { return JSON.parse(raw || '{}') as Record<string, any>; }
  catch (e: any) {
    console.warn(`[safeJsonParse] Failed to parse JSON${context ? ` (${context})` : ''}: ${raw.slice(0, 200)}`);
    return fallback;
  }
}

export function extractJsonFromLlm(raw: string | null | undefined, fallback: Record<string, any>, context = ''): Record<string, any> {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as Record<string, any>; } catch {}
  const codeBlockMatch = raw.match(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/);
  if (codeBlockMatch) { try { return JSON.parse(codeBlockMatch[1].trim()) as Record<string, any>; } catch {} }
  const jsonMatch = raw.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
  if (jsonMatch) { try { return JSON.parse(jsonMatch[1]) as Record<string, any>; } catch {} }
  console.warn(`[extractJsonFromLlm] No valid JSON found${context ? ` (${context})` : ''}: ${raw.slice(0, 200)}`);
  return fallback;
}

export function getFallbackProvider(): string {
  const current = getSetting('selectedProvider', 'google-gemini');
  const fallbackOrder = ['openai-api', 'deepseek-api', 'openrouter-api', 'google-gemini'];
  return fallbackOrder[(fallbackOrder.indexOf(current) + 1) % fallbackOrder.length];
}

export { llmFailureCount, MAX_LLM_FAILURES_BEFORE_FALLBACK };
