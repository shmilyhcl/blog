/**
 * Story / Novel Writing Agent
 * Uses configured AI models (callUnifiedLlm) for pure text generation.
 * No Claude CLI subprocess, no file system operations.
 */

import { callUnifiedLlm } from './llm';
import { getSetting } from './db/sqlite';
import { StoryNodeType } from './types';

// ─── Node Prompts ───────────────────────────────────────────────────────────

const NODE_PROMPTS: Record<StoryNodeType, string> = {
  character: `你是专业的小说创作助手。请根据用户提供的故事主题，创建详细的角色档案。

每个角色应包括：
1. 姓名、年龄、性别
2. 外貌特征（简短精炼）
3. 性格特点（3-5 个关键词）
4. 背景故事（1-2 句话）
5. 与其他角色的关系

请用中文输出，格式清晰，便于后续创作参考。`,

  background: `你是专业的小说创作助手。请根据用户提供的故事主题，构建详细的世界观和背景设定。

应包括：
1. 时代背景（古代/现代/未来/架空）
2. 地点设定（城市/乡村/异世界）
3. 社会环境（政治/经济/文化）
4. 特殊规则（魔法/科技/超能力）
5. 氛围基调（明亮/阴暗/紧张/温馨）

请用中文输出，便于后续章节创作参考。`,

  reference: `你是专业的小说创作助手。请根据用户提供的参考资料，提取关键信息并生成结构化的参考摘要。

应包括：
1. 核心事件/概念
2. 关键人物/组织
3. 重要时间线
4. 相关背景知识

请用中文输出，条理清晰。`,

  story: `你是专业的小说创作助手。请根据以下参考资料和主题，提取并创作一个完整的故事梗概。

故事梗概应包括：
1. 故事主线（一句话概括）
2. 起承转合（开端→发展→高潮→结局）
3. 核心冲突
4. 主题思想

请用中文输出，结构清晰，情节引人入胜。`,

  chapter_outline: `你是专业的小说创作助手。请将以下故事梗概分解为 3-8 个章节的大纲。

每个章节应包括：
1. 章节标题
2. 本章主要内容（2-3 句话）
3. 本章涉及的角色
4. 情节推进（从开端到高潮的节奏）

请用中文输出，章节之间要有连贯性和递进感。`,

  character_event: `你是专业的小说创作助手。请根据以下章节大纲，提取每个章节中的人物和事件。

格式：
- 第 X 章：[章节标题]
  - 出场人物：[角色列表]
  - 主要事件：[发生了什么]
  - 情感变化：[角色内心变化]
  - 关键线索：[伏笔/暗示]

请用中文输出，清晰明了。`,

  chapter_generate: `你是专业的小说创作助手。请根据以下章节大纲、角色设定和背景设定，生成完整的章节正文。

要求：
1. 字数 1000-3000 字
2. 符合角色性格和世界观设定
3. 有对话、有描写、有情节推进
4. 语言流畅，有画面感
5. 结尾留有悬念或情感共鸣

请用中文创作，直接输出章节正文，不要加额外说明。`
};

// ─── Node Dependency Graph ─────────────────────────────────────────────────

const NODE_DEPENDENCIES: Partial<Record<StoryNodeType, StoryNodeType[]>> = {
  story: ['reference'],
  chapter_outline: ['story'],
  character_event: ['chapter_outline'],
  chapter_generate: ['chapter_outline', 'character', 'background']
};

// ─── Node Execution ─────────────────────────────────────────────────────────

/**
 * Execute a single story node.
 * Returns the generated text output.
 */
export async function executeStoryNode(
  nodeType: StoryNodeType,
  input: string,
  context?: Record<string, string>  // additional context from other nodes
): Promise<string> {
  const systemPrompt = NODE_PROMPTS[nodeType];

  // Build the full prompt with context
  let userPrompt = input;
  if (context) {
    const ctxParts: string[] = [];
    if (context.character) ctxParts.push(`【角色设定】\n${context.character}`);
    if (context.background) ctxParts.push(`【背景设定】\n${context.background}`);
    if (context.story) ctxParts.push(`【故事梗概】\n${context.story}`);
    if (context.chapter_outline) ctxParts.push(`【章节大纲】\n${context.chapter_outline}`);
    if (context.reference) ctxParts.push(`【参考资料】\n${context.reference}`);
    if (ctxParts.length > 0) {
      userPrompt = `参考资料：\n${ctxParts.join('\n\n')}\n\n请根据以上资料，处理以下请求：\n\n${input}`;
    }
  }

  const model = getSetting('selectedModel', 'agnes-2.0-flash');

  const result = await callUnifiedLlm({
    systemInstruction: systemPrompt,
    prompt: userPrompt,
    model,
    schema: {
      type: 'object' as any,
      properties: {
        output: { type: 'string' as any, description: '生成的内容' }
      },
      required: ['output']
    }
  });

  // Parse result - may be JSON or plain text
  try {
    const parsed = JSON.parse(result);
    return parsed.output || result;
  } catch {
    return result;
  }
}

/**
 * Resolve the execution order based on dependencies (topological sort).
 * Returns an array of node types in execution order.
 */
export function resolveExecutionOrder(selectedNodes: StoryNodeType[]): StoryNodeType[] {
  const order: StoryNodeType[] = [];
  const visited = new Set<string>();

  function visit(node: StoryNodeType) {
    if (visited.has(node)) return;
    visited.add(node);

    const deps = NODE_DEPENDENCIES[node] || [];
    for (const dep of deps) {
      if (selectedNodes.includes(dep)) {
        visit(dep);
      }
    }
    order.push(node);
  }

  for (const node of selectedNodes) {
    visit(node);
  }

  return order;
}

/**
 * Check if a node can be executed given the available context.
 */
export function canExecuteNode(
  nodeType: StoryNodeType,
  availableContext: Record<string, string>
): boolean {
  const deps = NODE_DEPENDENCIES[nodeType] || [];
  return deps.every(dep => !!availableContext[dep]);
}
