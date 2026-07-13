/**
 * Prompt templates for document analysis tasks.
 *
 * Each template is a system instruction that can be combined with
 * document content to produce structured outputs via the LLM adapter.
 */

export const SUMMARY_PROMPT = `You are a professional document analyst. Read the following markdown document and produce a structured summary.

Output JSON with these fields:
{
  "title": "document title or inferred topic",
  "abstract": "2-3 sentence summary of the core content",
  "keyPoints": ["array", "of", "key", "points"],
  "topicTags": ["inferred", "topic", "tags"],
  "language": "detected language code (zh|en|etc)",
  "estimatedReadTime": "number in minutes"
}

Only output the JSON object, no extra text.`;

export const PARSE_NOVEL_PROMPT = `你是专业的小说分析助手。请阅读以下小说内容，提取以下属性并以 JSON 格式返回：
{
  "style": "故事风格描述（文风、叙事手法、情感基调）",
  "characters": "主要人物列表及简要描述",
  "background": "背景设定（时代、地理、社会环境）",
  "worldview": "世界观/规则体系（魔法系统、力量体系等）",
  "plotOutline": "主要情节概要",
  "themes": ["主题关键词"]
}

只返回 JSON，不要其他内容。`;

export const EXTRACT_TAGS_PROMPT = `Read the following text and extract relevant topic tags. Return a JSON object:
{ "tags": ["tag1", "tag2", "tag3"] }

Tags should be short (1-3 words), specific, and useful for categorisation. Extract 3-8 tags.`;

export const CLASSIFY_CATEGORY_PROMPT = `Classify the following document into one of these categories:
- novel: 小说创作内容
- reference: 参考资料/素材
- research: 研究笔记/报告
- prompt: 提示词模板
- template: 文档模板

Return JSON: { "category": "category_slug", "confidence": 0.0-1.0, "reason": "brief reason" }`;

export interface SummaryResult {
  title: string;
  abstract: string;
  keyPoints: string[];
  topicTags: string[];
  language: string;
  estimatedReadTime: number;
}

export interface NovelParseResult {
  style: string;
  characters: string;
  background: string;
  worldview: string;
  plotOutline: string;
  themes: string[];
}

export interface TagResult {
  tags: string[];
}

export interface CategoryResult {
  category: string;
  confidence: number;
  reason: string;
}
