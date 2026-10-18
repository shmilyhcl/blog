/**
 * Integration routes — external task sources, local agent detection, and the
 * model-config assistant chat (optionally grounded via the external KB).
 */
import express from 'express';
import {
  listTaskSources, createTaskSource, updateTaskSource, deleteTaskSource, getTaskSource,
  getSetting, getCard, listChecklistItems,
} from '../db/sqlite';
import { listAgentExecutors } from '../integrations/agentExecutors';
import { syncTaskSource } from '../integrations/taskSources';
import { queryExternalKnowledge, formatKnowledgeBlock, getMetaRagConfig } from '../integrations/externalKnowledge';
import {
  listPresets, getPresetStatus, startAuthSession, getAuthSession,
  cancelAuthSession, runPresetInstall, createSourceFromPreset,
} from '../integrations/sourcePresets';
import { callUnifiedLlm, extractJsonFromLlm } from '../llm';
import {
  getLarkEventListenerStatus, startLarkEventListener, stopLarkEventListener,
} from '../integrations/larkEventListener';

const router = express.Router();

// ─── Source presets (guided setup: install → auth → create) ───────────────

router.get('/sources/presets', (req, res) => {
  const force = req.query.refresh === '1';
  const presets = listPresets().map(p => ({
    id: p.id,
    name: p.name,
    binary: p.binary,
    hint: p.hint,
    docsUrl: p.docsUrl,
    fetchCommandTemplate: p.fetchCommandTemplate,
    updateCommandTemplate: p.updateCommandTemplate,
    ...getPresetStatus(p.id, force),
  }));
  res.json({ presets });
});

router.post('/sources/presets/:id/install', (req, res) => {
  const result = runPresetInstall(req.params.id);
  res.status(result.ok ? 200 : 502).json(result);
});

router.post('/sources/presets/:id/auth', (req, res) => {
  const session = startAuthSession(req.params.id);
  if ('error' in session) return res.status(404).json(session);
  res.status(202).json({ sessionId: session.id, status: session.status });
});

router.get('/sources/presets/:id/auth/:sessionId', async (req, res) => {
  const session = await getAuthSession(req.params.sessionId);
  if (!session || session.presetId !== req.params.id) {
    return res.status(404).json({ error: 'auth session not found' });
  }
  res.json({
    sessionId: session.id,
    status: session.status,
    exitCode: session.exitCode,
    authUrl: session.authUrl || null,
    qrDataUrl: session.qrDataUrl || null,
    outputTail: session.output.slice(-2000),
  });
});

router.post('/sources/presets/:id/auth/:sessionId/cancel', (req, res) => {
  const ok = cancelAuthSession(req.params.sessionId);
  res.json({ cancelled: ok });
});

router.post('/sources/presets/:id/create', (req, res) => {
  const { boardId, autoImport, pollIntervalSec } = req.body || {};
  if (!boardId) return res.status(400).json({ error: 'boardId required' });
  const result = createSourceFromPreset(req.params.id, boardId, { autoImport, pollIntervalSec });
  if (typeof result !== 'string') return res.status(400).json(result);
  res.status(201).json({ sourceId: result });
});

// ─── Local agent executors ────────────────────────────────────────────────

router.get('/agents', (_req, res) => {
  res.json({ agents: listAgentExecutors(true) });
});

// ─── Task sources (external connectors) ───────────────────────────────────

router.get('/sources', (req, res) => {
  const boardId = req.query.boardId ? String(req.query.boardId) : undefined;
  res.json({ sources: listTaskSources(boardId) });
});

router.post('/sources', (req, res) => {
  const { boardId, name, type, config, autoImport, pollIntervalSec } = req.body || {};
  if (!boardId || !name || !type) {
    return res.status(400).json({ error: 'boardId, name, type required' });
  }
  if (!['cli', 'local'].includes(type)) {
    return res.status(400).json({ error: "type must be 'cli' or 'local'" });
  }
  if (type === 'cli' && !config?.fetchCommand) {
    return res.status(400).json({ error: 'CLI 连接器需要 config.fetchCommand' });
  }
  const id = createTaskSource({
    board_id: boardId,
    name,
    type,
    config,
    auto_import: !!autoImport,
    poll_interval_sec: Number(pollIntervalSec) || 300,
  });
  res.status(201).json({ source: getTaskSource(id) });
});

router.patch('/sources/:id', (req, res) => {
  const existing = getTaskSource(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { name, type, config, autoImport, pollIntervalSec, active } = req.body || {};
  updateTaskSource(req.params.id, {
    name, type, config,
    auto_import: autoImport,
    poll_interval_sec: pollIntervalSec !== undefined ? Number(pollIntervalSec) : undefined,
    active,
  });
  res.json({ source: getTaskSource(req.params.id) });
});

router.delete('/sources/:id', (req, res) => {
  deleteTaskSource(req.params.id);
  res.status(204).end();
});

router.post('/sources/:id/sync', async (req, res) => {
  const result = await syncTaskSource(req.params.id);
  if (result.error && !getTaskSource(req.params.id)) {
    return res.status(404).json({ error: result.error });
  }
  res.json(result);
});

// ─── Assistant chat (model-config LLM, optional external-KB grounding) ────

router.post('/assistant/chat', async (req, res) => {
  const { messages, useKnowledge, cardId } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages required' });
  }
  // Keep the last few turns only — the assistant is stateless per call.
  const recent = messages.slice(-8).map((m: any) => ({
    role: m?.role === 'assistant' ? 'assistant' : 'user',
    content: String(m?.content || '').slice(0, 4000),
  })).filter((m: any) => m.content);

  try {
    let contextBlock = '';
    if (useKnowledge) {
      const lastUser = [...recent].reverse().find(m => m.role === 'user');
      if (lastUser) {
        const kb = await queryExternalKnowledge(lastUser.content, 4);
        contextBlock = formatKnowledgeBlock(kb, 2000);
      }
    }
    let systemPrompt = getSetting('ragSystemPrompt', '') ||
      '你是开发工作台里的 AI 助手，熟悉本地项目与工作流，回答简洁、可执行。';

    // Optional card context: lets the user ask "how should this card be
    // decomposed?" with the card's real content grounding the answer.
    if (cardId) {
      const card = getCard(String(cardId));
      if (card) {
        const checklist = listChecklistItems(card.id).map((i: any) => `- [${i.done ? 'x' : ' '}] ${i.title}`).join('\n');
        systemPrompt += `\n\n【当前讨论的看板卡片】\n标题：${card.title}\n描述：${card.description || '（无）'}${Array.isArray(card.acceptance) && card.acceptance.length ? `\n验收标准：${card.acceptance.join('；')}` : ''}${checklist ? `\n子任务：\n${checklist}` : ''}\n请结合这张卡片的实际内容回答。`;
      }
    }

    const prompt = contextBlock
      ? `${contextBlock}\n\n---\n\n用户问题：${recent[recent.length - 1].content}`
      : recent[recent.length - 1].content;

    const reply = await callUnifiedLlm({
      systemInstruction: systemPrompt,
      prompt,
      model: getSetting('selectedModel', ''),
      schema: { type: 'object', properties: { reply: { type: 'string' } }, required: ['reply'] },
    });
    const parsed = extractJsonFromLlm(reply, { reply }, 'assistantChat');
    res.json({
      reply: typeof parsed.reply === 'string' && parsed.reply ? parsed.reply : String(reply),
      grounded: !!contextBlock,
      kbConfigured: !!getMetaRagConfig(),
    });
  } catch (e: any) {
    res.status(502).json({ error: e?.message || '模型调用失败' });
  }
});

// ─── Lark Event Listener Management ───────────────────────────────────────

router.get('/sources/lark-listener/status', (_req, res) => {
  res.json(getLarkEventListenerStatus());
});

router.post('/sources/lark-listener/start', (req, res) => {
  const identity = req.body?.identity || 'auto';
  const result = startLarkEventListener(identity);
  res.json({ ...result, status: getLarkEventListenerStatus() });
});

router.post('/sources/lark-listener/stop', (_req, res) => {
  const result = stopLarkEventListener();
  res.json({ ...result, status: getLarkEventListenerStatus() });
});

export default router;

