/**
 * Integration routes — external task sources, local agent detection, and the
 * model-config assistant chat (optionally grounded via the external KB).
 */
import express from 'express';
import { execSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  listTaskSources, createTaskSource, updateTaskSource, deleteTaskSource, getTaskSource,
  getSetting, getCard, listChecklistItems,
  listAgentNodes, getAgentNode, createAgentNode, updateAgentNode, deleteAgentNode, resetAgentNodeDailyQuota,
  getNodeRoleStats, listFleetEvents,
} from '../db/sqlite';
import { listAgentExecutors, DISCOVERY_CANDIDATES, detectBinary } from '../integrations/agentExecutors';
import { diagnoseNodeLastError } from '../services/agentDiagnostics';
import { getNodeLiveQuota, syncNodeUsage, syncAllNodesUsage } from '../services/usageSyncService';
import { detectNodeModel } from '../services/agentModelDetector';
import { checkNodeQuota, probeAgentNode } from '../services/agentFleetService';
import { boardDispatchQueue } from '../services/boardDispatchQueue';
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

// ─── Fleet event stream (自主行为审计) ─────────────────────────────────────

router.get('/fleet-events', (req, res) => {
  res.json({ events: listFleetEvents(Number(req.query.limit) || 50) });
});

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

// ─── Agent Discovery (unified registration source: 全局发行中心唯一注册入口) ──

/**
 * Local machine scan: which known agent CLIs exist, their versions, config
 * dirs and whether a node for that executor is already registered. `all`
 * returns the full catalog (for the edit-form executor dropdown), `candidates`
 * only entries worth registering (installed binary or leftover config dir).
 */
router.get('/agent-discovery/local', (_req, res) => {
  const registered = new Set(
    listAgentNodes().filter(n => n.transport === 'local').map(n => n.executor)
  );
  const custom = listAgentExecutors().filter(a => a.custom);
  const all = DISCOVERY_CANDIDATES.map(c => {
    const available = detectBinary(c.binary);
    let version: string | null = null;
    if (available) {
      try {
        version = execSync(`${JSON.stringify(c.binary)} --version 2>/dev/null || true`, {
          encoding: 'utf8', timeout: 4000, stdio: 'pipe',
        }).trim().split('\n')[0]?.slice(0, 80) || null;
      } catch { version = null; }
    }
    return {
      ...c,
      available,
      version,
      config_found: c.configDirs.some(d => fs.existsSync(path.join(os.homedir(), d))),
      registered: registered.has(c.id),
    };
  });
  res.json({
    candidates: all.filter(c => (c.available || c.config_found) && !c.registered),
    all: [...all, ...custom.map(c => ({ id: c.id, name: c.name, binary: c.binary, configDirs: [], headlessArgs: c.args, note: c.description, available: c.available, version: null, config_found: false, registered: false }))],
  });
});

/**
 * Remote SSH machine scan: probe a host once and list which known agent CLIs
 * are installed there, so each found CLI can be registered as its own node.
 */
router.post('/agent-discovery/remote', (req, res) => {
  const { host, port, options } = req.body || {};
  if (!host || !String(host).trim()) {
    return res.status(400).json({ error: 'host required（如 user@192.168.1.50）' });
  }
  const sshArgs = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=accept-new', '-p', String(Number(port) || 22)];
  if (options?.trim()) sshArgs.push(...options.trim().split(/\s+/));
  sshArgs.push(String(host).trim());
  // Non-interactive sshd hands commands a minimal PATH (/usr/bin:/bin:…) that
  // misses every user-level install (~/.local/bin, /opt/homebrew/bin, npm
  // globals…). Augment it explicitly, then probe each candidate binary and
  // its aliases; echo id:matchedBinary:absolutePath for exact registration.
  const pathPrefix = 'export PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/local/sbin:$HOME/bin:$HOME/.cargo/bin:$HOME/.local/share/pnpm";';
  const script = pathPrefix + ' ' + DISCOVERY_CANDIDATES.map(c => {
    const names = [c.binary, ...(c.aliases || [])];
    return names.map(n => `command -v ${n} >/dev/null 2>&1 && echo "${c.id}:${n}:$(command -v ${n})" || true`).join('; ');
  }).join('; ');
  sshArgs.push(script);
  try {
    const out = execSync(`ssh ${sshArgs.map(a => JSON.stringify(a)).join(' ')}`, {
      encoding: 'utf8', timeout: 15_000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const found = out.split('\n').map(l => l.trim()).filter(Boolean).map(line => {
      const seg = line.split(':');
      if (seg.length < 3) return null;
      const id = seg[0];
      const cand = DISCOVERY_CANDIDATES.find(c => c.id === id);
      if (!cand) return null;
      const matchedBinary = seg[1];
      const binaryPath = seg.slice(2).join(':');
      return { ...cand, binaryPath, matchedBinary };
    }).filter(Boolean);
    const foundIds = new Set(found.map((f: any) => f.id));
    res.json({
      ok: true,
      found,
      // Candidates absent from this machine — the UI offers install-assist.
      missing: DISCOVERY_CANDIDATES.filter(c => !foundIds.has(c.id)),
      registeredExecutors: listAgentNodes()
        .filter(n => n.transport === 'ssh' && n.host === String(host).trim())
        .map(n => n.executor),
    });
  } catch (e: any) {
    // Surface the REAL ssh failure reason (last stderr line) instead of the
    // echoed command, plus an actionable hint per common failure class.
    const stderr = String(e?.stderr || '');
    const stdout = String(e?.stdout || '');
    const blob = `${stderr}\n${stdout}`;
    const reason = blob.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('usage:')).pop()
      || String(e?.message || e).slice(0, 160);
    let hint = '';
    if (/permission denied/i.test(blob)) {
      hint = '目标机未授权本机公钥：把本机 ~/.ssh/*.pub 追加到目标机 ~/.ssh/authorized_keys，或改用 user@host 指定账号';
    } else if (/connection refused/i.test(blob)) {
      hint = '远端 sshd 未运行或端口不对（默认探测 22）';
    } else if (/timed out|connect to host/i.test(blob)) {
      hint = '网络不可达或被防火墙拦截';
    } else if (/host key verification/i.test(blob)) {
      hint = 'known_hosts 指纹冲突，请手动 ssh 该机器一次并确认';
    }
    const userNote = !String(host).includes('@') ? `（未填 user@，按本机用户名尝试）` : '';
    res.status(502).json({
      ok: false,
      error: `SSH 扫描失败：${reason.slice(0, 160)}${userNote}${hint ? `。建议：${hint}` : ''}`,
    });
  }
});

/** Host suggestions from ~/.ssh/config (wildcards excluded). */
router.get('/ssh-hosts', (_req, res) => {
  try {
    const cfgPath = path.join(os.homedir(), '.ssh', 'config');
    if (!fs.existsSync(cfgPath)) {
      return res.json({ hosts: [] });
    }
    const text = fs.readFileSync(cfgPath, 'utf8');
    const hosts: string[] = [];
    for (const m of text.matchAll(/^\s*Host\s+(.+)$/gmi)) {
      for (const h of m[1].split(/\s+/)) {
        if (h && !h.includes('*') && !h.includes('?') && !hosts.includes(h)) hosts.push(h);
      }
    }
    res.json({ hosts: hosts.slice(0, 50) });
  } catch {
    res.json({ hosts: [] });
  }
});

/**
 * Install assist (一键部署): run a catalog's verified install command either
 * locally or on a remote host over SSH. Only catalog commands are accepted —
 * no free-form command execution from the UI. Installs can take minutes, so
 * this spawns asynchronously (never execSync) with a hard timeout.
 */
const INSTALL_PATH_PREFIX = 'export PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/local/sbin:$HOME/bin:$HOME/.cargo/bin:$HOME/.local/share/pnpm";';

function runInstallScript(opts: {
  local: boolean; script: string; host?: string; port?: number; sshOptions?: string; timeoutMs?: number;
}): Promise<{ exitCode: number | null; output: string }> {
  return new Promise((resolve) => {
    let command: string; let argv: string[]; let cwd: string;
    if (opts.local) {
      command = 'sh'; argv = ['-c', opts.script]; cwd = process.cwd();
    } else {
      command = 'ssh';
      argv = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', '-p', String(opts.port || 22)];
      if (opts.sshOptions?.trim()) argv.push(...opts.sshOptions.trim().split(/\s+/));
      argv.push(String(opts.host), opts.script);
      cwd = process.cwd();
    }
    let child;
    try {
      child = spawn(command, argv, { cwd, env: { ...process.env, FORCE_COLOR: '0', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e: any) {
      resolve({ exitCode: -1, output: `启动失败: ${e?.message || e}` });
      return;
    }
    let settled = false;
    let output = '';
    const finish = (exitCode: number | null) => {
      if (settled) return; settled = true;
      clearTimeout(timer);
      resolve({ exitCode, output: output.trim().slice(-4000) });
    };
    const timer = setTimeout(() => {
      output += '\n[安装超时被终止]';
      try { child.kill('SIGTERM'); } catch { /* already dead */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already dead */ } }, 5000).unref?.();
      finish(-1);
    }, opts.timeoutMs ?? 300_000);
    timer.unref?.();
    child.stdout?.on('data', (d: Buffer) => { output += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { output += d.toString(); });
    child.on('error', (err: Error) => { output += `\n执行错误: ${err.message}`; finish(-1); });
    child.on('exit', (code) => finish(code));
  });
}

/** Classify an install failure's output into an actionable hint. */
function installFailureHint(output: string): string {
  if (/permission denied \(publickey/i.test(output)) return '目标机公钥未授权：本机跑 ssh-copy-id user@host';
  if (/EACCES/i.test(output)) return 'npm 全局目录不可写：目标机 npm config set prefix 到用户目录，或用 sudo 安装';
  if (/command not found/i.test(output) && /npm|node/i.test(output)) return '目标机没有 Node.js/npm：先装 Node ≥ 20（brew install node 或 nvm install 22）';
  if (/connection refused/i.test(output)) return '目标机 SSH 服务未开启（Mac: 系统设置→通用→共享→远程登录）';
  if (/host key verification/i.test(output)) return 'known_hosts 指纹冲突：手动 ssh 该机器一次并确认新指纹';
  if (/404|ETARGET|Not Found/i.test(output)) return 'npm 包不存在或镜像源缺包：检查 registry 配置（npm config set registry）';
  if (/timed out|network|ENOTFOUND/i.test(output)) return '网络不通：检查目标机出网与 DNS';
  return '';
}

router.post('/agent-discovery/install', async (req, res) => {
  const { candidateId, target, host, port, options } = req.body || {};
  const cand = DISCOVERY_CANDIDATES.find(c => c.id === String(candidateId || ''));
  if (!cand?.install?.command) {
    return res.status(400).json({ ok: false, error: '该候选未配置安装命令' });
  }
  const isLocal = target === 'local';
  if (!isLocal && (!host || !String(host).trim())) {
    return res.status(400).json({ ok: false, error: '远程安装需要提供 host' });
  }
  const script = `${INSTALL_PATH_PREFIX} ${cand.install.command}`;
  try {
    const result = isLocal
      ? await runInstallScript({ local: true, script })
      : await runInstallScript({ local: false, script, host: String(host).trim(), port: Number(port) || 22, sshOptions: options });
    res.json({
      ok: result.exitCode === 0,
      exitCode: result.exitCode,
      output: result.output,
      ...(result.exitCode !== 0 ? { hint: installFailureHint(result.output) } : {}),
      command: cand.install.command,
      docsUrl: cand.install.docsUrl || null,
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '安装执行失败' });
  }
});

/**
 * Feishu comment backflow (Channel B): receive one Feishu-side reply/comment
 * and append it to the matching card's comment feed. Cards resolve by
 * card_id / external_ref (`<sourceId>:<ref>`) / task_guid. Any Feishu-side
 * automation (relay script, bot, event bridge) can POST here; duplicate
 * deliveries are deduped by (author, content). Honors AUTH_TOKEN when set.
 */
router.post('/feishu/comments', async (req, res) => {
  try {
    const { ingestFeishuCommentAndWake } = await import('../services/feishuCommentFlow');
    const result = await ingestFeishuCommentAndWake(req.body || {});
    if (!result.ok) return res.status(result.error?.includes('未找到') ? 404 : 400).json(result);
    res.status(201).json(result);
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '飞书评论接收失败' });
  }
});

/**
 * Feishu Interactive Card callback (`card.action.trigger` / url_verification / flat JSON):
 * directly wakes/resumes, rejects & redispatches, or merges a board card from Feishu.
 */
router.post('/feishu/card-action', async (req, res) => {
  try {
    const { handleFeishuCardAction } = await import('../services/feishuCommentFlow');
    const result = await handleFeishuCardAction(req.body || {});
    if (result.challenge) {
      return res.json({ challenge: result.challenge });
    }
    return res.status(result.statusCode || (result.ok ? 200 : 400)).json(result);
  } catch (e: any) {
    res.status(500).json({
      ok: false,
      error: e?.message || '飞书卡片回调处理失败',
      toast: { type: 'error', content: '服务端处理飞书卡片回调失败' },
    });
  }
});

// ─── Distributed Agent Fleet Nodes (Super-Agent Registry & Quota) ─────────

router.get('/agent-nodes', (_req, res) => {
  const activeCounts = boardDispatchQueue.getActiveNodeCounts();
  const nodes = listAgentNodes().map(n => {
    const q = checkNodeQuota(n);
    return {
      ...n,
      active_runs: activeCounts[n.id] || 0,
      quota_allowed: q.allowed,
      quota_reason: q.reason || null,
      quota_usage_ratio: q.usageRatio,
      role_stats: getNodeRoleStats(n.id),
      error_diagnostic: diagnoseNodeLastError(n.last_error, n.executor, n.host),
      live_quota: getNodeLiveQuota(n.id),
      model_profile: detectNodeModel(n),
    };
  });
  res.json({ nodes, activeCounts });
});

router.post('/agent-nodes', (req, res) => {
  const { name, transport } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: '节点名称 (name) 不能为空' });
  }
  if (transport === 'ssh' && (!req.body?.host || !String(req.body.host).trim())) {
    return res.status(400).json({ error: 'SSH 远程节点必须提供主机地址 (host，如 user@192.168.1.50)' });
  }
  try {
    const node = createAgentNode(req.body);
    res.status(201).json({ node });
  } catch (e: any) {
    res.status(400).json({ error: e?.message || '创建节点失败' });
  }
});

router.patch('/agent-nodes/:id', (req, res) => {
  const existing = getAgentNode(req.params.id);
  if (!existing) return res.status(404).json({ error: '节点不存在' });
  try {
    const node = updateAgentNode(req.params.id, req.body || {});
    res.json({ node });
  } catch (e: any) {
    res.status(400).json({ error: e?.message || '更新节点失败' });
  }
});

router.delete('/agent-nodes/:id', (req, res) => {
  const existing = getAgentNode(req.params.id);
  if (!existing) return res.status(404).json({ error: '节点不存在' });
  deleteAgentNode(req.params.id);
  res.status(204).end();
});

router.post('/agent-nodes/:id/probe', (req, res) => {
  const existing = getAgentNode(req.params.id);
  if (!existing) return res.status(404).json({ error: '节点不存在' });
  const result = probeAgentNode(req.params.id);
  res.json({ ...result, node: getAgentNode(req.params.id) });
});

router.post('/agent-nodes/:id/reset-quota', (req, res) => {
  const existing = getAgentNode(req.params.id);
  if (!existing) return res.status(404).json({ error: '节点不存在' });
  const node = resetAgentNodeDailyQuota(req.params.id);
  res.json({ ok: true, node });
});

/**
 * Multi-agent real quota sync: batch-sync all active nodes at once.
 */
router.post('/agent-nodes/usage-sync-all', async (_req, res) => {
  try {
    const results = await syncAllNodesUsage();
    res.json({ ok: true, results });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '批量额度同步失败' });
  }
});

/**
 * Multi-agent real quota sync: read actual usage from each executor's native
 * ledger (Claude JSONL / ccusage / CodeArts SQLite / Codex sessions / fleet runs).
 */
router.post('/agent-nodes/:id/usage-sync', async (req, res) => {
  const existing = getAgentNode(req.params.id);
  if (!existing) return res.status(404).json({ error: '节点不存在' });
  try {
    const result = await syncNodeUsage(req.params.id);
    if (result.ok) {
      res.json({
        ok: true,
        source: result.source,
        tokens: result.tokens,
        costUsd: result.costUsd,
        model: result.model,
        rateLimitPercent: result.rateLimitPercent,
        rateLimitResetAt: result.rateLimitResetAt,
        note: result.note,
        node: getAgentNode(req.params.id),
      });
    } else {
      res.status(502).json({ ok: false, error: result.error, output: result.output });
    }
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || '额度同步失败' });
  }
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

