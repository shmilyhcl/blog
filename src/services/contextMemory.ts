/**
 * Context & Memory layer (三层记忆) — the design in docs/context-memory-design.md.
 *
 *  L3 全局恒久记忆: `memory_user_md` KV (user preferences / iron rules) —
 *     injected as the stable prefix of every dispatch/decompose prompt.
 *  L2 项目记忆:   ledger files under the board's working_dir/memory/ —
 *     DECISIONS.md (决策账本) + LESSONS.md (踩坑账本) + skills/*.md (SOP).
 *     Board-local files (no forced git commits into the user's repo); workers
 *     receive excerpts via prompt injection, never via file distribution.
 *  L1 任务记忆:   task-context.md carried ON the card branch by the worker
 *     (branch-as-context extension) — read back here via git for the next
 *     dispatch of the same card (resume / failover).
 *
 * No LLM calls in this module: extraction products arrive from the
 * acceptance judge (same-call memory_notes); this layer only persists,
 * formats (with budgets) and injects.
 */
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { getSetting } from '../db/sqlite';

const MEMORY_DIR = 'memory';

export const USER_MEMORY_BUDGET = 1024;
export const DECISIONS_TAIL_BUDGET = 800;
export const LESSONS_TAIL_BUDGET = 800;
export const TASK_CONTEXT_BUDGET = 2048;

function memoryDir(workingDir: string): string {
  return path.join(workingDir, MEMORY_DIR);
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** L3: user iron rules & preferences (stable prompt prefix material). */
export function getUserMemory(): string {
  try {
    return getSetting('memory_user_md', '').trim();
  } catch {
    return '';
  }
}

/** L2 read: ledger contents + learned-skill index for a project. */
export function readProjectMemory(workingDir: string): {
  decisions: string;
  lessons: string;
  skillsIndex: string[];
} {
  const out = { decisions: '', lessons: '', skillsIndex: [] as string[] };
  try {
    out.decisions = fs.readFileSync(path.join(memoryDir(workingDir), 'DECISIONS.md'), 'utf8');
  } catch { /* not created yet */ }
  try {
    out.lessons = fs.readFileSync(path.join(memoryDir(workingDir), 'LESSONS.md'), 'utf8');
  } catch { /* not created yet */ }
  try {
    const skillsDir = path.join(memoryDir(workingDir), 'skills');
    if (fs.existsSync(skillsDir)) {
      out.skillsIndex = fs.readdirSync(skillsDir).filter(f => f.endsWith('.md')).map(f => f.replace(/\.md$/, ''));
    }
  } catch { /* best effort */ }
  return out;
}

/**
 * Tail of a ledger within a char budget — most recent lines win (they carry
 * the freshest decisions/lessons); older entries are cut from the TOP.
 */
export function memoryTail(text: string, maxChars: number): string {
  const clean = String(text || '').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const lines = clean.split('\n');
  let out = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    const candidate = out ? `${lines[i]}\n${out}` : lines[i];
    if (candidate.length > maxChars) break;
    out = candidate;
  }
  return `[账本过长，仅保留最近条目]\n${out}`;
}

export interface LedgerAppend {
  lessons?: string[];
  decisions?: string[];
}

/** Extract the comparable text of a ledger line (strip "- date [ref] " prefix). */
function ledgerEntryText(line: string): string {
  return line.replace(/^-\s*\d{4}-\d{2}-\d{2}\s*\[[^\]]*\]\s*/, '').trim();
}

/** Bigram Dice similarity (same trick as the digest dedupe) — 0..1. */
function bigramDice(a: string, b: string): number {
  const gram = (s: string) => {
    const set = new Set<string>();
    const clean = s.replace(/\s+/g, '');
    for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
    return set;
  };
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const ga = gram(a); const gb = gram(b);
  let overlap = 0;
  for (const g of ga) if (gb.has(g)) overlap++;
  return (2 * overlap) / (ga.size + gb.size);
}

const DEDUPE_THRESHOLD = 0.6;

/**
 * Returns true when `text` is near-duplicate of any entry already in `body`.
 * Runs before every append so repeated settle-time extractions (the same
 * lesson week after week) can't bloat the ledger.
 */
export function isLedgerDuplicate(body: string, text: string): boolean {
  const candidate = ledgerEntryText(text);
  if (!candidate) return true;
  return body.split('\n').some(line => {
    const entry = ledgerEntryText(line.trim());
    return entry && bigramDice(candidate, entry) >= DEDUPE_THRESHOLD;
  });
}

/**
 * Append dated, card-referenced entries to the project ledgers. Files are
 * created on demand; entries are append-only (保留 wrong turns), deduped by
 * bigram-Dice similarity against existing entries, and capped per call —
 * the ledgers are the project's long-term "定了的事/踩过坑" memory.
 */
export function appendMemoryLedger(
  workingDir: string,
  cardRef: string,
  append: LedgerAppend
): { lessons: number; decisions: number; skippedDuplicates: number } {
  let lessons = 0;
  let decisions = 0;
  let skippedDuplicates = 0;
  const ledgerPath = (kind: 'lessons' | 'decisions') => path.join(memoryDir(workingDir), kind === 'lessons' ? 'LESSONS.md' : 'DECISIONS.md');
  const readLedger = (kind: 'lessons' | 'decisions'): string => {
    try { return fs.readFileSync(ledgerPath(kind), 'utf8'); } catch { return ''; }
  };
  try {
    fs.mkdirSync(memoryDir(workingDir), { recursive: true });
    for (const lesson of (append.lessons || []).map(s => String(s).trim()).filter(Boolean).slice(0, 2)) {
      const body = readLedger('lessons');
      if (isLedgerDuplicate(body, lesson)) { skippedDuplicates++; continue; }
      fs.appendFileSync(
        ledgerPath('lessons'),
        `- ${today()} [${cardRef}] ${lesson.slice(0, 240)}\n`
      );
      lessons++;
    }
    for (const decision of (append.decisions || []).map(s => String(s).trim()).filter(Boolean).slice(0, 1)) {
      const body = readLedger('decisions');
      if (isLedgerDuplicate(body, decision)) { skippedDuplicates++; continue; }
      fs.appendFileSync(
        ledgerPath('decisions'),
        `- ${today()} [${cardRef}] ${decision.slice(0, 240)}\n`
      );
      decisions++;
    }
  } catch { /* best effort */ }
  return { lessons, decisions, skippedDuplicates };
}

/**
 * M-C5: persist a self-learned SOP (hermes-style experience skill) as
 * memory/skills/<slug>.md. Skips silently when the same-titled SOP exists.
 */
export function saveSkillSop(
  workingDir: string,
  skill: { title: string; appliesWhen?: string | null; steps: string[] }
): string | null {
  try {
    const title = String(skill.title || '').trim();
    const steps = (skill.steps || []).map(s => String(s).trim()).filter(Boolean);
    if (!title || steps.length === 0) return null;
    const skillsDir = path.join(memoryDir(workingDir), 'skills');
    fs.mkdirSync(skillsDir, { recursive: true });
    const slug = title.replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'sop';
    const file = path.join(skillsDir, `${slug}.md`);
    if (fs.existsSync(file)) return null;
    const body = [
      `# SOP：${title}`,
      skill.appliesWhen ? `\n**适用场景**：${String(skill.appliesWhen).slice(0, 200)}` : '',
      '\n## 步骤',
      ...steps.map((s, i) => `${i + 1}. ${s.slice(0, 240)}`),
      `\n（来源：结算自动提炼 ${today()}）`,
    ].join('\n');
    fs.writeFileSync(file, body);
    return file;
  } catch {
    return null;
  }
}

/**
 * L1: read task-context.md from the card branch. Remote tip first
 * (origin/<branch> — reflects what another machine pushed), local branch as
 * fallback. No fetch here on purpose: reads must stay fast and offline-safe;
 * qa/deploy dispatches already fetch via the integration orchestrator.
 *
 * Self-contained git read (spawn, same metachar guard as runProjectGitCommand)
 * — deliberately NOT importing projectTooling, which drags the whole
 * agentRunner graph into every consumer of this low-level module.
 */
function gitShowFile(workingDir: string, ref: string, file: string): Promise<string | null> {
  if (/[\&\|\;\`\$\<\>]/.test(ref) || /[\&\|\;\`\$\<\>]/.test(file)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', ['show', `${ref}:${file}`], { cwd: workingDir, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve(null);
      return;
    }
    let stdout = '';
    let settled = false;
    const finish = (v: string | null) => { if (!settled) { settled = true; resolve(v); } };
    const timer = setTimeout(() => finish(null), 5000);
    timer.unref?.();
    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.resume();
    child.on('error', () => { clearTimeout(timer); finish(null); });
    child.on('exit', (code) => { clearTimeout(timer); finish(code === 0 && stdout.trim() ? stdout.trim() : null); });
  });
}

export async function readTaskContextFromBranch(workingDir: string, branch: string): Promise<string | null> {
  if (!workingDir || !branch) return null;
  for (const ref of [`origin/${branch}`, branch]) {
    const content = await gitShowFile(workingDir, ref, 'task-context.md');
    if (content) return content;
  }
  return null;
}

/**
 * Compose the injected memory block (stable prefix material for prompts).
 * Everything is tail-budgeted here so callers never need to worry.
 */
export function formatMemoryInjection(input: {
  user?: string;
  decisions?: string;
  lessons?: string;
  skillsIndex?: string[];
}): string {
  const parts: string[] = [];
  const user = memoryTail(input.user || '', USER_MEMORY_BUDGET);
  if (user) parts.push(`【全局记忆 · 用户铁律与偏好】\n${user}`);
  const decisions = memoryTail(input.decisions || '', DECISIONS_TAIL_BUDGET);
  if (decisions) parts.push(`【决策账本 · 最近（定了的事不问第二遍；若新旧条目冲突，以时间最新的一条为准）】\n${decisions}`);
  const lessons = memoryTail(input.lessons || '', LESSONS_TAIL_BUDGET);
  if (lessons) parts.push(`【踩坑账本 · 最近（不要重犯）】\n${lessons}`);
  if (input.skillsIndex?.length) {
    parts.push(`【可复用 SOP 索引（全文在 memory/skills/）】\n${input.skillsIndex.map(s => `- ${s}`).join('\n')}`);
  }
  return parts.join('\n\n');
}
