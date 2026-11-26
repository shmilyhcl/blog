/**
 * External task-source connectors — abstracts "where tasks come from" so the
 * board can import work from Feishu (via its CLI), local project memory, or
 * any future connector type, and push completion updates back.
 *
 * CLI connector contract (Feishu CLI, task CLI, …):
 *   fetchCommand         → prints a JSON array of tasks to stdout:
 *                          [{ "ref": "...", "title": "...", "description": "...", "url": "..." }, ...]
 *                          (also accepts { "tasks": [...] })
 *   updateCommandTemplate → optional; {ref} {status} {summary} placeholders
 *                          are substituted and the command executed. Exit 0 = ok.
 */
import { exec } from 'child_process';
import {
  TaskSourceRow, getTaskSource, listTaskSources,
  markTaskSourceSynced, createCard, updateCard, listCards, getRuns,
  getCard, listChecklistItems,
} from '../db/sqlite';

export interface ExternalTask {
  ref: string;
  title: string;
  description?: string;
  url?: string;
  /** Upstream lifecycle status (lowercased) — terminal values drive archival. */
  status?: string;
  tags?: string[];
  due_date?: string;
}

export interface SyncResult {
  imported: number;
  /** Existing cards whose title/description/url changed in the source. */
  updated: number;
  skipped: number;
  error?: string;
}

export interface SourcePushUpdate {
  status: 'completed' | 'failed' | 'in_progress' | 'todo';
  summary: string;
  commitSha?: string;
  filesChanged?: string[];
  verifyResult?: string;
  checklistSummary?: string;
  acceptanceSummary?: string;
  report?: string;
}

interface TaskSourceConnector {
  fetchTasks(source: TaskSourceRow): Promise<ExternalTask[]>;
  pushUpdate(source: TaskSourceRow, ref: string, update: SourcePushUpdate): Promise<boolean>;
}

// ─── CLI connector (Feishu CLI, generic task CLIs) ─────────────────────────

function execCommand(cmd: string, timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    exec(cmd, { timeout: timeoutMs, encoding: 'utf8', maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const rawCode = (error as any)?.code;
      resolve({
        code: error == null ? 0 : (typeof rawCode === 'number' ? rawCode : null),
        stdout: stdout || '',
        stderr: stderr || '',
      });
    });
  });
}

function parseDueDate(t: any): string | undefined {
  const rawDue = t?.due_time ?? t?.due_date ?? t?.deadline ?? t?.due?.timestamp;
  if (!rawDue) return undefined;
  if (typeof rawDue === 'number' || (typeof rawDue === 'string' && /^\d+$/.test(rawDue))) {
    const num = Number(rawDue);
    const ms = num < 1e11 ? num * 1000 : num;
    try { return new Date(ms).toISOString(); } catch { return undefined; }
  }
  if (typeof rawDue === 'string' && rawDue.trim()) {
    try {
      const d = new Date(rawDue);
      if (!isNaN(d.getTime())) return d.toISOString();
    } catch { return undefined; }
  }
  return undefined;
}

function normalizeTasks(raw: any): ExternalTask[] {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.tasks) ? raw.tasks : Array.isArray(raw?.data?.items) ? raw.data.items : [];
  return list
    .map((t: any) => {
      const rawRef = t?.ref || t?.guid || t?.id || t?.task_id || '';
      return {
        ref: String(rawRef === 'null' || rawRef === 'undefined' ? (t?.guid || t?.id || '') : rawRef).trim(),
        title: String(t?.summary || t?.title || t?.name || '').trim(),
        description: t?.description || t?.content || undefined,
        url: t?.url || undefined,
        status: t?.status ? String(t.status).toLowerCase() : (t?.completed ? 'completed' : 'in_progress'),
        tags: Array.isArray(t?.tags) ? t.tags.map(String) : undefined,
        due_date: parseDueDate(t),
      };
    })
    .filter(t => t.ref && t.title);
}

/** External status values that mean "task is finished upstream". */
const TERMINAL_STATUSES = new Set(['done', 'closed', 'completed', 'finished', 'cancelled', 'archived']);

const cliConnector: TaskSourceConnector = {
  async fetchTasks(source): Promise<ExternalTask[]> {
    const cmd = String(source.config?.fetchCommand || '').trim();
    if (!cmd) throw new Error('CLI 连接器缺少 fetchCommand 配置');
    const r = await execCommand(cmd, 30_000);
    if (r.code !== 0) {
      throw new Error(`fetchCommand 退出码 ${r.code}: ${(r.stderr || r.stdout).slice(0, 200)}`);
    }
    let parsed: any;
    try { parsed = JSON.parse(r.stdout); } catch {
      throw new Error(`fetchCommand 输出不是合法 JSON: ${r.stdout.slice(0, 120)}`);
    }
    let tasks = normalizeTasks(parsed);
    // 飞书 task +get-my-tasks 列表接口默认不返回 description 字段，需按 guid 补充详情
    if (cmd.includes('lark-cli')) {
      await Promise.all(
        tasks.map(async (t) => {
          if (!t.description && t.ref) {
            try {
              const detailRes = await execCommand(`lark-cli task tasks get --task-guid ${t.ref}`, 10_000);
              if (detailRes.code === 0) {
                const detailJson = JSON.parse(detailRes.stdout);
                const desc = detailJson?.data?.task?.description;
                if (desc) t.description = desc;
              }
            } catch { /* best effort */ }
          }
        })
      );
    }
    return tasks;
  },

  async pushUpdate(source, ref, update): Promise<boolean> {
    const tpl = String(source.config?.updateCommandTemplate || '').trim();
    if (!tpl) return false; // source is read-only — not an error

    // Peel off source prefix if present (e.g. "feishu:123" -> "123")
    const rawRef = ref.startsWith(`${source.id}:`) ? ref.slice(source.id.length + 1) : ref;
    const safe = (v: string) => v.replace(/["`$\\]/g, '');

    const commitSha = update.commitSha ? safe(update.commitSha) : '';
    const files = Array.isArray(update.filesChanged) ? safe(update.filesChanged.join(', ')) : '';
    const verifyResult = update.verifyResult ? safe(update.verifyResult) : '';
    const checklistSummary = update.checklistSummary ? safe(update.checklistSummary) : '';
    const acceptanceSummary = update.acceptanceSummary ? safe(update.acceptanceSummary) : '';
    const report = update.report ? safe(update.report) : safe(update.summary);

    const cmd = tpl
      .replace(/\{rawRef\}/g, safe(rawRef))
      .replace(/\{ref\}/g, safe(ref))
      .replace(/\{fullRef\}/g, safe(ref))
      .replace(/\{status\}/g, safe(update.status))
      .replace(/\{summary\}/g, safe(update.summary).slice(0, 500))
      .replace(/\{commitSha\}/g, commitSha)
      .replace(/\{files\}/g, files)
      .replace(/\{verifyResult\}/g, verifyResult)
      .replace(/\{checklistSummary\}/g, checklistSummary)
      .replace(/\{acceptanceSummary\}/g, acceptanceSummary)
      .replace(/\{report\}/g, report.slice(0, 1500));

    const r = await execCommand(cmd, 30_000);
    return r.code === 0;
  },
};

// ─── Local connector (project memory → suggested tasks) ────────────────────

const localConnector: TaskSourceConnector = {
  async fetchTasks(source): Promise<ExternalTask[]> {
    // Seed one candidate task per known project, combining recorded memory
    // (tech stack, conventions, last progress) with recent run outcomes.
    const tasks: ExternalTask[] = [];
    try {
      const { listProjects } = await import('../db/sqlite');
      const projects = listProjects();
      const runs = getRuns();
      for (const p of projects.slice(0, 10)) {
        if (!p.workingDir) continue;
        const projectRuns = runs.filter(r => r.workingDir === p.workingDir);
        const lastFailed = projectRuns.find(r => r.status === 'failed');
        const desc = [
          `项目路径: ${p.workingDir}`,
          p.techStack ? `技术栈: ${p.techStack}` : '',
          p.conventions ? `约定: ${String(p.conventions).slice(0, 200)}` : '',
          p.progress ? `上次进度: ${String(p.progress).slice(0, 200)}` : '',
          lastFailed ? `注意: 最近一次运行失败（${String(lastFailed.targetGoal).slice(0, 80)}…），可考虑修复或继续` : '',
        ].filter(Boolean).join('\n');
        tasks.push({
          ref: `project:${p.workingDir}`,
          title: `推进项目「${p.projectName || p.workingDir.split('/').pop()}」的下一步迭代`,
          description: desc,
          tags: ['local-memory'],
        });
      }
    } catch { /* no memory yet — empty source */ }
    void source;
    return tasks;
  },

  async pushUpdate(): Promise<boolean> {
    return true; // local cards have nothing external to update
  },
};

const CONNECTORS: Record<TaskSourceRow['type'], TaskSourceConnector> = {
  cli: cliConnector,
  local: localConnector,
};

// ─── Sync: import external tasks as cards ──────────────────────────────────

export async function syncTaskSource(sourceId: string): Promise<SyncResult> {
  const source = getTaskSource(sourceId);
  if (!source) return { imported: 0, updated: 0, skipped: 0, error: '数据源不存在' };
  if (!source.active) return { imported: 0, updated: 0, skipped: 0, error: '数据源已停用' };

  const connector = CONNECTORS[source.type];
  if (!connector) return { imported: 0, updated: 0, skipped: 0, error: `未知连接器类型: ${source.type}` };

  // Single source of truth for failure counting (manual + polled syncs both
  // flow through here); the poller reads it for exponential backoff.
  const noteFailure = () => failureCounts.set(sourceId, (failureCounts.get(sourceId) || 0) + 1);

  try {
    const tasks = await connector.fetchTasks(source);
    const existingCards = listCards(source.board_id);
    const byRef = new Map(existingCards.filter(c => c.external_ref).map(c => [c.external_ref, c]));
    let imported = 0;
    let updated = 0;
    let skipped = 0;
    for (const t of tasks) {
      const ref = `${source.id}:${t.ref}`;
      const existing = byRef.get(ref);
      if (existing) {
        // Incremental semantics: propagate field changes AND lifecycle status
        // from the external source instead of freezing the first import.
        const nextDescription = t.description ?? existing.description ?? null;
        const nextDueDate = t.due_date ?? existing.due_date ?? null;
        const fieldChanged =
          existing.title !== t.title ||
          existing.description !== nextDescription ||
          (existing.external_url || null) !== (t.url || null) ||
          (existing.due_date || null) !== nextDueDate;

        const terminal = t.status ? TERMINAL_STATUSES.has(t.status) : false;
        const reopened = t.status && !terminal && existing.status === 'done';

        if (terminal && existing.status !== 'done') {
          // Closed upstream → archive the local card.
          updateCard(existing.id, {
            title: t.title,
            description: nextDescription,
            external_url: t.url || null,
            due_date: nextDueDate,
            status: 'done',
          });
          updated++;
          continue;
        }
        if (reopened) {
          updateCard(existing.id, {
            title: t.title,
            description: nextDescription,
            external_url: t.url || null,
            due_date: nextDueDate,
            status: 'todo',
          });
          updated++;
          continue;
        }
        if (fieldChanged) {
          updateCard(existing.id, {
            title: t.title,
            description: nextDescription,
            external_url: t.url || null,
            due_date: nextDueDate,
          });
          updated++;
        } else {
          skipped++;
        }
        continue;
      }
      const newCardId = createCard({
        board_id: source.board_id,
        title: t.title,
        description: t.description,
        source: source.id,
        external_ref: ref,
        external_url: t.url,
        tags: t.tags,
        due_date: t.due_date,
      });
      // Already finished upstream → import straight to done (no busywork).
      if (t.status && TERMINAL_STATUSES.has(t.status)) {
        updateCard(newCardId, { status: 'done' });
      }
      imported++;
    }
    markTaskSourceSynced(sourceId, `ok：导入 ${imported}，更新 ${updated}，跳过 ${skipped}`);
    failureCounts.delete(sourceId);
    // Feishu comment backflow (readiness-gate context channel): pull task
    // discussion comments onto card feeds. Fire-and-forget, best-effort,
    // no-op without a token — never blocks or fails the sync itself.
    void (async () => {
      try {
        const { syncFeishuCommentsForBoard } = await import('../services/feishuCommentFlow');
        await syncFeishuCommentsForBoard(source.board_id);
      } catch { /* best effort */ }
    })();
    return { imported, updated, skipped };
  } catch (e: any) {
    const msg = String(e?.message || e);
    markTaskSourceSynced(sourceId, `error：${msg}`);
    noteFailure();
    return { imported: 0, updated: 0, skipped: 0, error: msg };
  }
}

/** Push a card's state and delivery report back to its external source (best-effort). */
export async function pushCardUpdateToSource(card: {
  source?: string | null; external_ref?: string | null;
  status?: string; agent_summary?: string | null;
  commitSha?: string; filesChanged?: string[];
  verifyResult?: string; checklistSummary?: string;
  acceptanceSummary?: string; report?: string;
}): Promise<boolean> {
  if (!card.source || !card.external_ref) return false;
  const source = getTaskSource(card.source);
  if (!source) return false;
  const connector = CONNECTORS[source.type];
  if (!connector) return false;
  const status = card.status === 'done' ? 'completed' : (card.status === 'in_progress' ? 'in_progress' : (card.status === 'todo' ? 'todo' : 'failed'));
  try {
    return await connector.pushUpdate(source, card.external_ref, {
      status,
      summary: card.agent_summary || '',
      commitSha: card.commitSha,
      filesChanged: card.filesChanged,
      verifyResult: card.verifyResult,
      checklistSummary: card.checklistSummary,
      acceptanceSummary: card.acceptanceSummary,
      report: card.report,
    });
  } catch {
    return false;
  }
}

/** Push decomposed checklist & acceptance items to external task (Feishu/etc). */
export async function pushChecklistToSource(cardId: string): Promise<{ ok: boolean; message: string }> {
  const card = getCard(cardId);
  if (!card) return { ok: false, message: '卡片不存在' };
  if (!card.source || !card.external_ref) return { ok: false, message: '该卡片未关联外部任务数据源' };
  const source = getTaskSource(card.source);
  if (!source) return { ok: false, message: '关联的数据源不存在' };

  const items = listChecklistItems(cardId);
  const acceptance = Array.isArray(card.acceptance) ? card.acceptance : [];

  const doneCount = items.filter(i => i.done).length;
  const checklistLines = items.map((it, idx) => `${idx + 1}. [${it.done ? 'x' : ' '}] ${it.title}`);
  const acceptanceLines = acceptance.map((a, idx) => `${idx + 1}. ${a}`);

  const summary = `【开发事项已拆解 (${doneCount}/${items.length})】\n${checklistLines.join('\n')}${acceptanceLines.length ? `\n\n【验收标准】\n${acceptanceLines.join('\n')}` : ''}`;

  const ok = await pushCardUpdateToSource({
    ...card,
    status: card.status,
    agent_summary: summary,
    checklistSummary: checklistLines.join('; '),
    acceptanceSummary: acceptanceLines.join('; '),
    report: summary,
  });

  return { ok, message: ok ? '开发事项已成功回写至外部任务' : '回写命令执行失败，请检查外部数据源配置' };
}

/** Sync all active task sources for a given board. */
export async function syncAllBoardSources(boardId: string): Promise<{
  totalSources: number;
  imported: number;
  updated: number;
  skipped: number;
  errors: string[];
}> {
  const sources = listTaskSources(boardId).filter(s => s.active);
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const s of sources) {
    const res = await syncTaskSource(s.id);
    imported += res.imported;
    updated += res.updated;
    skipped += res.skipped;
    if (res.error) errors.push(`${s.name}: ${res.error}`);
  }

  return { totalSources: sources.length, imported, updated, skipped, errors };
}

// ─── Polling scheduler ─────────────────────────────────────────────────────

const syncing = new Set<string>();
/** Consecutive sync failures per source id — drives exponential backoff. */
const failureCounts = new Map<string, number>();
const MAX_BACKOFF_MS = 30 * 60 * 1000;

export function getSyncFailureCount(sourceId: string): number {
  return failureCounts.get(sourceId) || 0;
}

/** Import-due sources: active + auto_import + poll interval (with failure
 *  backoff: each consecutive failure doubles the wait, capped at 30 min). */
export function getDueSources(now = Date.now()): TaskSourceRow[] {
  return listTaskSources().filter(s => {
    if (!s.active || !s.auto_import) return false;
    if (!s.last_sync_at) return true;
    const elapsed = now - new Date(s.last_sync_at).getTime();
    const base = (s.poll_interval_sec || 300) * 1000;
    const failures = failureCounts.get(s.id) || 0;
    const wait = failures > 0 ? Math.min(base * Math.pow(2, failures), MAX_BACKOFF_MS) : base;
    return elapsed >= wait;
  });
}

export async function pollDueSources(): Promise<void> {
  for (const source of getDueSources()) {
    if (syncing.has(source.id)) continue;
    syncing.add(source.id);
    syncTaskSource(source.id)
      .then((res) => {
        if (res && res.imported > 0) {
          import('../services/projectKickoffService').then(({ runProjectKickoff }) => {
            void runProjectKickoff(source.board_id, { mode: 'auto' }).catch(() => {});
          }).catch(() => {});
        }
      })
      .catch(() => { /* failure already counted + recorded */ })
      .finally(() => syncing.delete(source.id));
  }
}
