/**
 * Ledger consolidation (整理账本) — periodic, MANUAL cleanup for the
 * append-only project ledgers: merge near-duplicate lessons, collapse
 * superseded decisions (keep the newest, annotate what it replaces), cap
 * entries, preserve dates & card refs. The LLM proposes merged entries;
 * this module rebuilds the files in the deterministic `- date [ref] text`
 * format and keeps .bak backups before overwriting. Manual-trigger only
 * (个人口径：整理是用户拍板的动作，绝不自动删除记忆)。
 */
import fs from 'fs';
import path from 'path';
import { Type } from '@google/genai';
import { callUnifiedLlm, extractJsonFromLlm, selectModelForTask } from '../llm';

const MAX_ENTRIES = 50;

interface LedgerEntry {
  date: string;
  ref: string;
  text: string;
}

function parseLedger(body: string): LedgerEntry[] {
  const out: LedgerEntry[] = [];
  for (const line of body.split('\n')) {
    const m = line.trim().match(/^-\s*(\d{4}-\d{2}-\d{2})\s*\[([^\]]*)\]\s*(.+)$/);
    if (m) out.push({ date: m[1], ref: m[2], text: m[3].trim() });
  }
  return out;
}

function formatEntry(e: LedgerEntry): string {
  return `- ${e.date} [${e.ref}] ${e.text.slice(0, 240)}`;
}

function readLedger(workingDir: string, file: string): { entries: LedgerEntry[]; exists: boolean } {
  try {
    const body = fs.readFileSync(path.join(workingDir, 'memory', file), 'utf8');
    return { entries: parseLedger(body), exists: true };
  } catch {
    return { entries: [], exists: false };
  }
}

export interface ConsolidateResult {
  ok: boolean;
  lessonsBefore: number;
  lessonsAfter: number;
  decisionsBefore: number;
  decisionsAfter: number;
  backups: string[];
  error?: string;
}

/**
 * Consolidate BOTH ledgers in one LLM call. Fail-closed: when the model is
 * unavailable or returns unusable output, the original files stay untouched.
 */
export async function consolidateLedgers(workingDir: string): Promise<ConsolidateResult> {
  const lessons = readLedger(workingDir, 'LESSONS.md');
  const decisions = readLedger(workingDir, 'DECISIONS.md');
  const lessonsBefore = lessons.entries.length;
  const decisionsBefore = decisions.entries.length;

  if (lessonsBefore === 0 && decisionsBefore === 0) {
    return { ok: true, lessonsBefore: 0, lessonsAfter: 0, decisionsBefore: 0, decisionsAfter: 0, backups: [] };
  }

  const clip = (arr: LedgerEntry[]) => arr.slice(-60).map(e => ({ date: e.date, ref: e.ref, text: e.text.slice(0, 200) }));

  let raw: string;
  try {
    raw = await callUnifiedLlm({
    systemInstruction: '你是项目记忆整理员：合并重复与高相似条目、让被推翻的旧决策退役（保留最终决策并注明"取代自 xxx"），绝不发明新内容，绝不丢失日期与来源引用。宁可少合并，不可错合并。',
    prompt: `整理以下两份项目账本。\n\n【踩坑账本 LESSONS（${lessonsBefore} 条）】\n${JSON.stringify(clip(lessons.entries))}\n\n【决策账本 DECISIONS（${decisionsBefore} 条）】\n${JSON.stringify(clip(decisions.entries))}\n\n规则：\n1. 语义重复/高相似的条目合并为一条（保留最早日期与全部来源 ref，如 ref1,ref2）\n2. 决策被后续推翻时：删除旧条目，在最终决策 text 末尾追加（取代 ref-xxx 的旧决策）\n3. 不相关的条目原样保留；不新增任何内容\n4. 每份账本最多 ${MAX_ENTRIES} 条（超出优先合并最旧条目）\n\n只输出 JSON：{"lessons":[{"date":"YYYY-MM-DD","ref":"原ref","text":"..."}],"decisions":[同结构]}`,
    model: selectModelForTask('review'),
    schema: {
      type: Type.OBJECT,
      properties: {
        lessons: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              date: { type: Type.STRING }, ref: { type: Type.STRING }, text: { type: Type.STRING },
            },
            required: ['date', 'ref', 'text'],
          },
        },
        decisions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              date: { type: Type.STRING }, ref: { type: Type.STRING }, text: { type: Type.STRING },
            },
            required: ['date', 'ref', 'text'],
          },
        },
      },
      required: ['lessons', 'decisions'],
    },
  });
  } catch (e: any) {
    return {
      ok: false, lessonsBefore, lessonsAfter: lessonsBefore, decisionsBefore, decisionsAfter: decisionsBefore,
      backups: [], error: `整理不可用（${String(e?.message || e).slice(0, 100)}），账本保持原样`,
    };
  }

  let parsed: any;
  try {
    parsed = extractJsonFromLlm(raw, null, 'consolidateLedgers');
  } catch {
    parsed = null;
  }
  const sanitize = (arr: any): LedgerEntry[] | null => {
    if (!Array.isArray(arr)) return null;
    const out: LedgerEntry[] = [];
    for (const item of arr.slice(0, MAX_ENTRIES)) {
      const date = String(item?.date || '');
      const text = String(item?.text || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !text) return null; // format breach → fail closed
      out.push({ date, ref: String(item?.ref || '').slice(0, 40), text: text.slice(0, 240) });
    }
    return out;
  };
  const mergedLessons = sanitize(parsed?.lessons);
  const mergedDecisions = sanitize(parsed?.decisions);
  if (!mergedLessons || !mergedDecisions) {
    return {
      ok: false, lessonsBefore, lessonsAfter: lessonsBefore, decisionsBefore, decisionsAfter: decisionsBefore,
      backups: [], error: '整理结果格式不可用，账本保持原样（fail-closed）',
    };
  }

  const backups: string[] = [];
  const memoryDir = path.join(workingDir, 'memory');
  try { fs.mkdirSync(memoryDir, { recursive: true }); } catch { /* best effort */ }
  const writeWithBackup = (file: string, entries: LedgerEntry[], existed: boolean) => {
    const target = path.join(memoryDir, file);
    if (existed) {
      const bak = `${target}.bak`;
      try { fs.copyFileSync(target, bak); backups.push(bak); } catch { /* best effort */ }
    }
    fs.writeFileSync(target, entries.map(formatEntry).join('\n') + (entries.length ? '\n' : ''));
  };
  writeWithBackup('LESSONS.md', mergedLessons, lessons.exists);
  writeWithBackup('DECISIONS.md', mergedDecisions, decisions.exists);

  return {
    ok: true,
    lessonsBefore, lessonsAfter: mergedLessons.length,
    decisionsBefore, decisionsAfter: mergedDecisions.length,
    backups,
  };
}
