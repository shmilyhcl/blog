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
} from '../db/sqlite';

export interface ExternalTask {
  ref: string;
  title: string;
  description?: string;
  url?: string;
  tags?: string[];
}

export interface SyncResult {
  imported: number;
  /** Existing cards whose title/description/url changed in the source. */
  updated: number;
  skipped: number;
  error?: string;
}

export interface SourcePushUpdate {
  status: 'completed' | 'failed';
  summary: string;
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

function normalizeTasks(raw: any): ExternalTask[] {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.tasks) ? raw.tasks : [];
  return list
    .map((t: any) => ({
      ref: String(t?.ref ?? t?.id ?? ''),
      title: String(t?.title ?? t?.name ?? '').trim(),
      description: t?.description || t?.content || undefined,
      url: t?.url || undefined,
      tags: Array.isArray(t?.tags) ? t.tags.map(String) : undefined,
    }))
    .filter(t => t.ref && t.title);
}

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
    return normalizeTasks(parsed);
  },

  async pushUpdate(source, ref, update): Promise<boolean> {
    const tpl = String(source.config?.updateCommandTemplate || '').trim();
    if (!tpl) return false; // source is read-only — not an error
    const safe = (v: string) => v.replace(/["`$\\]/g, '');
    const cmd = tpl
      .replace(/\{ref\}/g, safe(ref))
      .replace(/\{status\}/g, safe(update.status))
      .replace(/\{summary\}/g, safe(update.summary).slice(0, 300));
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
        // Incremental semantics: propagate title/description/url changes from
        // the external source onto the local card instead of freezing the
        // first import as a snapshot.
        const nextDescription = t.description ?? existing.description ?? null;
        const changed =
          existing.title !== t.title ||
          existing.description !== nextDescription ||
          (existing.external_url || null) !== (t.url || null);
        if (changed) {
          updateCard(existing.id, {
            title: t.title,
            description: nextDescription,
            external_url: t.url || null,
          });
          updated++;
        } else {
          skipped++;
        }
        continue;
      }
      createCard({
        board_id: source.board_id,
        title: t.title,
        description: t.description,
        source: source.id,
        external_ref: ref,
        external_url: t.url,
        tags: t.tags,
      });
      imported++;
    }
    markTaskSourceSynced(sourceId, `ok：导入 ${imported}，更新 ${updated}，跳过 ${skipped}`);
    return { imported, updated, skipped };
  } catch (e: any) {
    const msg = String(e?.message || e);
    markTaskSourceSynced(sourceId, `error：${msg}`);
    return { imported: 0, updated: 0, skipped: 0, error: msg };
  }
}

/** Push a card's terminal state back to its external source (best-effort). */
export async function pushCardUpdateToSource(card: {
  source?: string | null; external_ref?: string | null;
  status?: string; agent_summary?: string | null;
}): Promise<boolean> {
  if (!card.source || !card.external_ref) return false;
  const source = getTaskSource(card.source);
  if (!source) return false;
  const connector = CONNECTORS[source.type];
  if (!connector) return false;
  const status = card.status === 'done' ? 'completed' : 'failed';
  try {
    return await connector.pushUpdate(source, card.external_ref, {
      status,
      summary: card.agent_summary || '',
    });
  } catch {
    return false;
  }
}

// ─── Polling scheduler ─────────────────────────────────────────────────────

const syncing = new Set<string>();

/** Import-due sources: active + auto_import + poll interval elapsed. */
export function getDueSources(now = Date.now()): TaskSourceRow[] {
  return listTaskSources().filter(s => {
    if (!s.active || !s.auto_import) return false;
    if (!s.last_sync_at) return true;
    return now - new Date(s.last_sync_at).getTime() >= (s.poll_interval_sec || 300) * 1000;
  });
}

export async function pollDueSources(): Promise<void> {
  for (const source of getDueSources()) {
    if (syncing.has(source.id)) continue;
    syncing.add(source.id);
    syncTaskSource(source.id)
      .catch(() => { /* status already recorded */ })
      .finally(() => syncing.delete(source.id));
  }
}
