/**
 * Project Local Knowledge Base Service (项目默认本地知识库)
 *
 * Automatically creates and maintains a structured local knowledge base for every project
 * under `<workingDir>/.knowledge/` AND syncs it into the orchestrator's Knowledge Base UI (`knowledge_docs`):
 *
 *   <workingDir>/.knowledge/
 *     ├── README.md          (项目关键信息：简介、路径、Git 仓库、技术栈、治理 Skills、任务索引)
 *     ├── architecture.md    (实现方式：目录结构、核心依赖、模块与数据模型、接口规范)
 *     ├── workflows.md       (主要流程：核心业务流程、研发交付流水线、启动与验证方式)
 *     └── tasks/
 *         └── <cardId>/      (任务级单独存储目录)
 *             ├── summary.md (该任务做了哪些：目标、拆解清单、验收结果、Git 分支/Commit)
 *             └── impact.md  (造成哪些影响：变更文件、Diff 统计、影响范围、可复现用例)
 */
import fs from 'fs';
import path from 'path';
import {
  getBoard,
  getCard,
  listCards,
  listChecklistItems,
  getRun,
} from '../db/sqlite';
import {
  initKnowledgeBase,
  listCategories,
  createCategory,
  getDocByPath,
  createDoc,
  updateDoc,
} from '../knowledge/docManager';
import { getProjectRepoInfo, getRunCommitSha, getRecentCommits } from '../projectTooling';
import { SkillGovernanceService } from './skillGovernanceService';

const KNOWLEDGE_DIR_NAME = '.knowledge';

export interface TaskArchiveInfo {
  cardId: string;
  title: string;
  dirPath: string;
  summaryPath: string;
  impactPath: string;
  updatedAt: string;
}

export interface ProjectKnowledgeOverview {
  workingDir: string;
  knowledgeDir: string;
  initialized: boolean;
  files: Array<{ name: string; path: string; exists: boolean; preview: string }>;
  taskArchives: TaskArchiveInfo[];
}

function safeMkdir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function writeIfChanged(filePath: string, content: string): void {
  safeMkdir(path.dirname(filePath));
  if (fs.existsSync(filePath)) {
    const prev = fs.readFileSync(filePath, 'utf8');
    if (prev === content) return;
  }
  fs.writeFileSync(filePath, content, 'utf8');
}

/**
 * Sync a markdown file into the global orchestrator Knowledge Base UI (`knowledge_docs`),
 * grouped under a per-project category `项目知识库：<board.title>`.
 */
function syncDocToGlobalKnowledgeUi(
  boardId: string,
  boardTitle: string,
  relKey: string,
  title: string,
  content: string,
  tags: string[]
): void {
  try {
    initKnowledgeBase();
    const catName = `项目：${boardTitle || boardId}`;
    const categories = listCategories();
    let cat = categories.find(c => c.id === `cat_${boardId}` || c.name === catName);
    if (!cat) {
      cat = createCategory({
        id: `cat_${boardId}`,
        name: catName,
        parentPath: null,
        description: `项目「${boardTitle}」默认本地知识库与任务影响归档`,
        sortOrder: 0,
      });
    }

    const docPath = `projects/${boardId}/${relKey}`;
    const kbFileDir = path.dirname(path.resolve(process.cwd(), 'assets', 'knowledge', docPath));
    safeMkdir(kbFileDir);
    const existing = getDocByPath(docPath);
    if (existing) {
      updateDoc(existing.id, {
        title,
        category: cat.id,
        content,
        tags,
        source: 'project-knowledge',
      });
    } else {
      createDoc({
        id: `doc_${boardId}_${relKey.replace(/[^a-zA-Z0-9]/g, '_')}`.slice(0, 80),
        title,
        path: docPath,
        category: cat.id,
        content,
        source: 'project-knowledge',
        tags,
        annotations: [],
        relatedDocIds: [],
        status: 'active',
      });
    }
  } catch {
    // Best-effort: filesystem `.knowledge/` is the primary source of truth
  }
}

function scanProjectStructure(workingDir: string): {
  packageJson: any | null;
  topEntries: string[];
  srcFiles: string[];
} {
  let packageJson: any | null = null;
  const pkgPath = path.join(workingDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      packageJson = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch { /* ignore */ }
  }

  let topEntries: string[] = [];
  try {
    topEntries = fs.readdirSync(workingDir)
      .filter(f => !['node_modules', '.git', '.knowledge', '.DS_Store', 'dist', 'build'].includes(f))
      .slice(0, 30);
  } catch { /* ignore */ }

  const srcFiles: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 2 || srcFiles.length >= 40) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.git', '.knowledge', 'dist', 'build', '.agents'].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(workingDir, full);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        } else {
          srcFiles.push(rel);
        }
      }
    } catch { /* ignore */ }
  };
  walk(workingDir, 0);

  return { packageJson, topEntries, srcFiles };
}

/**
 * Ensure a project has its default local knowledge base created and updated
 * under `<workingDir>/.knowledge/` (`README.md`, `architecture.md`, `workflows.md`, `tasks/`).
 */
export async function ensureProjectKnowledgeBase(
  boardId: string,
  explicitWorkingDir?: string | null
): Promise<ProjectKnowledgeOverview> {
  const board = getBoard(boardId);
  if (!board) throw new Error('board not found');

  const workingDir = path.resolve(
    explicitWorkingDir || board.working_dir || path.join(process.cwd(), 'agent-projects')
  );
  const kDir = path.join(workingDir, KNOWLEDGE_DIR_NAME);
  const tasksDir = path.join(kDir, 'tasks');
  safeMkdir(kDir);
  safeMkdir(tasksDir);

  const govStatus = SkillGovernanceService.getProjectGovernanceStatus(workingDir);
  const { packageJson, topEntries, srcFiles } = scanProjectStructure(workingDir);
  const cards = listCards(boardId).filter(c => !c.deleted_at);
  const doneCards = cards.filter(c => c.status === 'done');

  // Detect any approved tech_stack_selection from cards
  const stackCard = cards.find(c => c.tech_stack_selection?.status === 'approved')
    || cards.find(c => c.tech_stack_selection);
  const techStack = stackCard?.tech_stack_selection || null;

  // 1. README.md — 项目关键信息
  const readmeContent = [
    `# ${board.title} — 项目本地知识库`,
    ``,
    `> 本目录由双智能体编排系统自动创建并持续维护，用于归档项目关键信息、实现方式、主要业务流程以及每个任务的独立改动与影响分析。`,
    ``,
    `## 1. 项目关键信息`,
    `- **项目名称**: ${board.title}`,
    `- **看板 ID**: \`${board.id}\``,
    `- **工程绝对路径**: \`${workingDir}\``,
    `- **Git 远端仓库**: ${board.git_remote_url ? `\`${board.git_remote_url}\`` : '暂未绑定（可在卡片或工程面板配置）'}`,
    `- **治理状态**: ${govStatus.isGoverned ? `✅ 已接入工程治理 (${govStatus.installedSkills.length} 个 Skills)` : '⏳ 待接入工程治理'}`,
    govStatus.installedSkills.length > 0
      ? `- **已搭载 Skills**: ${govStatus.installedSkills.map(s => `\`$${s}\``).join(', ')}`
      : '',
    `- **任务归档统计**: 共 ${cards.length} 项任务（已完成 ${doneCards.length} 项）`,
    ``,
    `## 2. 技术栈与核心选型`,
    techStack ? [
      `- **架构模式**: ${techStack.architecture} (${techStack.status === 'approved' ? '✅ 已确认' : '⏳ 待确认'})`,
      techStack.frontend ? `- **前端方案**: ${techStack.frontend}` : '',
      techStack.backend ? `- **后端方案**: ${techStack.backend}` : '',
      techStack.database ? `- **数据存储**: ${techStack.database}` : '',
      techStack.rationale ? `- **选型说明**: ${techStack.rationale}` : '',
    ].filter(Boolean).join('\n') : (packageJson
      ? `- **运行时/工程**: Node.js (${packageJson.name || 'app'} v${packageJson.version || '1.0.0'})\n- **核心依赖**: ${Object.keys(packageJson.dependencies || {}).join(', ') || '无'}`
      : '- 暂未初始化技术选型（新项目将在首次拆解时生成选型方案并等待人工确认）'),
    ``,
    `## 3. 知识库目录索引`,
    `- [README.md](./README.md) — 项目关键信息与全局索引`,
    `- [architecture.md](./architecture.md) — 实现方式、目录结构与架构规范`,
    `- [workflows.md](./workflows.md) — 主要业务流程、验证与交付链路`,
    `- [tasks/](./tasks/) — **任务级独立归档目录**（每个任务拥有独立子目录，含 \`summary.md\` 与 \`impact.md\`）`,
    ``,
    `## 4. 已归档任务速览`,
    doneCards.length > 0
      ? doneCards.slice(0, 20).map(c => `- [${c.title}](./tasks/${c.id}/summary.md)（分支: \`${c.git_branch || 'main'}\` · [影响分析](./tasks/${c.id}/impact.md)）`).join('\n')
      : '- 暂无已完成归档的任务',
    ``,
    `_最后更新: ${new Date().toISOString()}_`,
  ].filter(Boolean).join('\n');

  // 2. architecture.md — 实现方式与架构规范
  const archContent = [
    `# ${board.title} — 实现方式与架构规范`,
    ``,
    `## 1. 工程目录结构`,
    `顶层目录/文件：`,
    topEntries.length > 0 ? topEntries.map(e => `- \`${e}\``).join('\n') : '- （空工程目录）',
    ``,
    `核心源码文件清单（采样）：`,
    srcFiles.length > 0 ? srcFiles.map(f => `- \`${f}\``).join('\n') : '- （暂无源码文件）',
    ``,
    packageJson ? [
      `## 2. 依赖与脚本配置 (\`package.json\`)`,
      `- **Scripts**: ${Object.entries(packageJson.scripts || {}).map(([k, v]) => `\`${k}: ${v}\``).join(' | ') || '无'}`,
      `- **Dependencies**: ${Object.keys(packageJson.dependencies || {}).map(d => `\`${d}\``).join(', ') || '无'}`,
      `- **DevDependencies**: ${Object.keys(packageJson.devDependencies || {}).map(d => `\`${d}\``).join(', ') || '无'}`,
    ].join('\n') : '',
    ``,
    `## 3. 工程治理与编码约束`,
    govStatus.isGoverned
      ? `本项目已通过 \`.agents/governance.lock.json\` 锁定以下工程规范：\n${govStatus.installedSkills.map(s => `- \`$${s}\` (位于 \`.agents/skills/${s}/\`)`).join('\n')}`
      : '尚未应用工程治理 Skills，建议在首次任务确认选型时自动挂载。',
    ``,
    `## 4. 关键架构决策记录`,
    cards.filter(c => c.agent_summary).slice(0, 10).map(c => `### ${c.title}\n${c.agent_summary}`).join('\n\n') || '- 暂无额外架构记录',
    ``,
    `_最后更新: ${new Date().toISOString()}_`,
  ].filter(Boolean).join('\n');

  // 3. workflows.md — 主要业务流程与验证链路
  const workflowsContent = [
    `# ${board.title} — 主要业务流程与交付链路`,
    ``,
    `## 1. 研发自动化主流程`,
    `1. **任务接入与建分支**：外部任务同步（如飞书）或本地新建后，自动生成语义化 Git 分支（如 \`feat/...\`, \`fix/...\`）。`,
    `2. **AI 自动拆解**：自动拆解为可执行待办清单（Checklist）与验收标准。`,
    `3. **智能门禁把关**：`,
    `   - 首次新项目或涉及架构/UI风格选型时，生成推荐方案并暂停等待人工确认；`,
    `   - 常规功能调整或增量需求，结合本知识库上下文直接自主开发；仅当复杂业务超出知识库时才暂停询问。`,
    `4. **验收与知识归档**：产出可复现测试用例（\`TestCase\`）与结项报告，并自动将任务改动与影响写入 \`.knowledge/tasks/<cardId>/\`。`,
    ``,
    `## 2. 核心功能验证与复现命令`,
    ...cards.filter(c => Array.isArray(c.test_cases) && c.test_cases.length > 0).slice(0, 5).map(c => {
      const tcs = (c.test_cases || []).map((tc: any) =>
        `- **${tc.id}: ${tc.title}** (${tc.passed ? '✅ PASSED' : '❌ FAILED'})\n  - 步骤: ${(tc.reproduce_steps || []).join(' → ')}\n  ${tc.reproduce_command ? `- 复现命令: \`${tc.reproduce_command}\`` : ''}`
      ).join('\n');
      return `### ${c.title}\n${tcs}`;
    }),
    ``,
    `_最后更新: ${new Date().toISOString()}_`,
  ].filter(Boolean).join('\n');

  const readmePath = path.join(kDir, 'README.md');
  const archPath = path.join(kDir, 'architecture.md');
  const workflowsPath = path.join(kDir, 'workflows.md');

  const isDeepAnalyzed = (fp: string): boolean => {
    try {
      return fs.existsSync(fp) && fs.readFileSync(fp, 'utf8').includes('<!-- deep-analyzed:');
    } catch {
      return false;
    }
  };

  writeIfChanged(readmePath, readmeContent);
  if (!isDeepAnalyzed(archPath)) {
    writeIfChanged(archPath, archContent);
  }
  if (!isDeepAnalyzed(workflowsPath)) {
    writeIfChanged(workflowsPath, workflowsContent);
  }

  const finalArchContent = fs.existsSync(archPath) ? fs.readFileSync(archPath, 'utf8') : archContent;
  const finalWorkflowsContent = fs.existsSync(workflowsPath) ? fs.readFileSync(workflowsPath, 'utf8') : workflowsContent;

  syncDocToGlobalKnowledgeUi(boardId, board.title, 'README.md', `${board.title} · 项目关键信息总览`, readmeContent, ['project-kb', 'overview']);
  syncDocToGlobalKnowledgeUi(boardId, board.title, 'architecture.md', `${board.title} · 实现方式与架构规范`, finalArchContent, ['project-kb', 'architecture']);
  syncDocToGlobalKnowledgeUi(boardId, board.title, 'workflows.md', `${board.title} · 主要业务流程`, finalWorkflowsContent, ['project-kb', 'workflows']);

  // Collect existing task archive dirs
  const taskArchives: TaskArchiveInfo[] = [];
  if (fs.existsSync(tasksDir)) {
    for (const entry of fs.readdirSync(tasksDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const tDir = path.join(tasksDir, entry.name);
      const sumPath = path.join(tDir, 'summary.md');
      const impPath = path.join(tDir, 'impact.md');
      const matchedCard = cards.find(c => c.id === entry.name);
      let updatedAt = '';
      try {
        if (fs.existsSync(sumPath)) updatedAt = fs.statSync(sumPath).mtime.toISOString();
      } catch {}
      taskArchives.push({
        cardId: entry.name,
        title: matchedCard?.title || entry.name,
        dirPath: tDir,
        summaryPath: sumPath,
        impactPath: impPath,
        updatedAt,
      });
    }
  }

  return {
    workingDir,
    knowledgeDir: kDir,
    initialized: true,
    files: [
      { name: 'README.md', path: readmePath, exists: fs.existsSync(readmePath), preview: readmeContent.slice(0, 400) },
      { name: 'architecture.md', path: archPath, exists: fs.existsSync(archPath), preview: archContent.slice(0, 400) },
      { name: 'workflows.md', path: workflowsPath, exists: fs.existsSync(workflowsPath), preview: workflowsContent.slice(0, 400) },
    ],
    taskArchives,
  };
}

/**
 * Archive a specific task's execution details and impact analysis into its own
 * dedicated directory: `<workingDir>/.knowledge/tasks/<cardId>/{summary.md, impact.md}`
 * and refresh the project-level knowledge base index.
 */
export async function archiveTaskToProjectKnowledge(
  cardId: string,
  runId?: string | null
): Promise<TaskArchiveInfo | null> {
  const card = getCard(cardId);
  if (!card) return null;
  const board = getBoard(card.board_id);
  if (!board) return null;

  const run = runId ? getRun(runId) : (card.agent_run_id ? getRun(card.agent_run_id) : null);
  const workingDir = path.resolve(
    run?.workingDir || board.working_dir || path.join(process.cwd(), 'agent-projects')
  );

  // Ensure project-level KB exists first
  const kDir = path.join(workingDir, KNOWLEDGE_DIR_NAME);
  const taskDir = path.join(kDir, 'tasks', card.id);
  safeMkdir(taskDir);

  const checklist = listChecklistItems(card.id);
  const acceptance = Array.isArray(card.acceptance) ? card.acceptance : [];
  const acceptanceResults = Array.isArray(card.acceptance_results) ? card.acceptance_results : [];
  const testCases = Array.isArray(card.test_cases) ? card.test_cases : [];

  let commitSha: string | undefined;
  let changedFiles: string[] = [];
  let gitStatusSummary = '';

  try {
    if (run?.id) commitSha = (await getRunCommitSha(workingDir, run.id)) || undefined;
    if (!commitSha) {
      const recent = await getRecentCommits(workingDir, 1);
      if (recent.length > 0) commitSha = recent[0].sha;
    }
    const repoInfo = await getProjectRepoInfo(workingDir);
    gitStatusSummary = repoInfo.statusSummary || '';
    changedFiles = (repoInfo.uncommittedFiles || []).map(f => `${f.file} (${f.status})`);
  } catch { /* best effort */ }

  // 1. summary.md — 这个任务做了哪些
  const summaryContent = [
    `# 任务归档：${card.title}`,
    ``,
    `- **任务 ID**: \`${card.id}\``,
    `- **当前状态**: \`${card.status}\``,
    `- **所属 Git 分支**: \`${card.git_branch || 'main'}\``,
    commitSha ? `- **关联 Commit**: \`${commitSha.slice(0, 10)}\`` : '',
    `- **执行节点 / 角色**: \`${card.assigned_node_id || 'auto'}\` (${card.agent_role || 'general'})`,
    `- **归档时间**: ${new Date().toISOString()}`,
    ``,
    `## 1. 任务目标与背景`,
    card.description ? card.description : '（无补充描述）',
    ``,
    `## 2. 实际完成了哪些事项 (Checklist)`,
    checklist.length > 0
      ? checklist.map((it, i) => `${i + 1}. [${it.done ? 'x' : ' '}] ${it.title}`).join('\n')
      : '- （未配置子任务清单）',
    ``,
    `## 3. 验收标准达成情况`,
    acceptance.length > 0
      ? acceptance.map((a, i) => {
          const res = acceptanceResults.find(r => r.criterion === a);
          return `${i + 1}. [${res?.passed ? 'x' : ' '}] ${a}${res?.reason ? ` —— *${res.reason}*` : ''}`;
        }).join('\n')
      : '- （未配置验收标准）',
    ``,
    `## 4. 研发总结`,
    card.agent_summary || '（暂无研发总结）',
  ].filter(Boolean).join('\n');

  // 2. impact.md — 造成哪些影响 & 可复现验证
  const impactContent = [
    `# 影响分析与可复现验证：${card.title}`,
    ``,
    `- **任务 ID**: \`${card.id}\``,
    `- **工程目录**: \`${workingDir}\``,
    `- **Git 工作区状态**: ${gitStatusSummary || '正常'}`,
    ``,
    `## 1. 变更范围与文件影响`,
    changedFiles.length > 0
      ? changedFiles.map(f => `- \`${f}\``).join('\n')
      : '- 代码改动已提交至分支 `' + (card.git_branch || 'main') + '`' + (commitSha ? ` (Commit \`${commitSha.slice(0, 10)}\`)` : ''),
    ``,
    `## 2. 对系统架构与模块的影响`,
    card.tech_stack_selection
      ? `- **技术选型与规范挂载**: ${card.tech_stack_selection.architecture}，搭载技能: ${(card.tech_stack_selection.skills || []).map((s: string) => `\`$${s}\``).join(', ')}`
      : '- 遵循既有项目架构与治理规范增量迭代。',
    `- **前置依赖任务**: ${(Array.isArray(card.depends_on) && card.depends_on.length > 0) ? card.depends_on.join(', ') : '无'}`,
    card.verify_command ? `- **客观验证命令**: \`${card.verify_command}\`` : '',
    ``,
    `## 3. 可复现验收用例 (${testCases.length} 项)`,
    testCases.length > 0
      ? testCases.map((tc: any) => [
          `### ${tc.id}: ${tc.title} [${tc.passed ? '✅ PASSED' : '❌ FAILED'}]`,
          `- **关联验收项**: ${tc.criterion}`,
          `- **复现步骤**: ${(tc.reproduce_steps || []).join(' → ')}`,
          tc.reproduce_command ? `- **复现命令**: \`${tc.reproduce_command}\`` : '',
          `- **预期结果**: ${tc.expected_result}`,
          tc.actual_result ? `- **实际输出**: ${tc.actual_result}` : '',
        ].filter(Boolean).join('\n')).join('\n\n')
      : '- 暂无结构化可复现用例',
    ``,
    `_归档时间: ${new Date().toISOString()}_`,
  ].filter(Boolean).join('\n');

  const summaryPath = path.join(taskDir, 'summary.md');
  const impactPath = path.join(taskDir, 'impact.md');

  writeIfChanged(summaryPath, summaryContent);
  writeIfChanged(impactPath, impactContent);

  syncDocToGlobalKnowledgeUi(board.id, board.title, `tasks/${card.id}/summary.md`, `[任务归档] ${card.title}`, summaryContent, ['task-archive', card.id]);
  syncDocToGlobalKnowledgeUi(board.id, board.title, `tasks/${card.id}/impact.md`, `[影响分析] ${card.title}`, impactContent, ['task-impact', card.id]);

  // Refresh project-level README/architecture/workflows index
  await ensureProjectKnowledgeBase(board.id, workingDir);

  // Incremental maintenance: append concise evolution entry to workflows.md when deep-analyzed
  try {
    const workflowsPath = path.join(kDir, 'workflows.md');
    if (fs.existsSync(workflowsPath)) {
      const wfText = fs.readFileSync(workflowsPath, 'utf8');
      if (wfText.includes('<!-- deep-analyzed:') && !wfText.includes(`[${card.id}]`)) {
        const day = new Date().toISOString().slice(0, 10);
        const filesNote = changedFiles.length > 0
          ? `涉及 ${changedFiles.length} 个文件（${changedFiles.slice(0, 4).join(', ')}${changedFiles.length > 4 ? '…' : ''}）`
          : `分支 ${card.git_branch || 'main'}`;
        const entry = `- ${day} [${card.id}] **${card.title}**：${filesNote}`;
        const updated = wfText.includes('## 近期演进记录')
          ? `${wfText.trimEnd()}\n${entry}\n`
          : `${wfText.trimEnd()}\n\n## 近期演进记录\n${entry}\n`;
        fs.writeFileSync(workflowsPath, updated, 'utf8');
      }
    }
  } catch { /* best effort */ }

  return {
    cardId: card.id,
    title: card.title,
    dirPath: taskDir,
    summaryPath,
    impactPath,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Read project knowledge base summary for prompt injection into readiness gate & agent dispatch.
 */
export function readProjectKnowledgeSummary(workingDir: string): string {
  const kDir = path.join(workingDir, KNOWLEDGE_DIR_NAME);
  if (!fs.existsSync(kDir)) return '';

  const parts: string[] = [];
  for (const name of ['README.md', 'architecture.md', 'workflows.md']) {
    const p = path.join(kDir, name);
    if (fs.existsSync(p)) {
      try {
        const text = fs.readFileSync(p, 'utf8').trim();
        if (text) parts.push(`【项目知识库: ${name}】\n${text.slice(0, 1000)}`);
      } catch { /* ignore */ }
    }
  }
  return parts.join('\n\n');
}

export function hasDeepProjectAnalysis(workingDir?: string | null): boolean {
  if (!workingDir) return false;
  const archPath = path.join(workingDir, KNOWLEDGE_DIR_NAME, 'architecture.md');
  try {
    return fs.existsSync(archPath) && fs.readFileSync(archPath, 'utf8').includes('<!-- deep-analyzed:');
  } catch {
    return false;
  }
}

function collectCodebaseAnalysisSnapshot(workingDir: string): string {
  const sections: string[] = [];
  const { packageJson, topEntries, srcFiles } = scanProjectStructure(workingDir);
  sections.push(`顶层目录: ${topEntries.join(', ') || '(空)'}`);
  if (packageJson) {
    sections.push(`package.json: name=${packageJson.name}, scripts=${Object.keys(packageJson.scripts || {}).join(',')}, deps=${Object.keys(packageJson.dependencies || {}).slice(0, 20).join(',')}`);
  }
  if (srcFiles.length > 0) {
    sections.push(`源码文件样本 (${srcFiles.length}):\n${srcFiles.slice(0, 60).join('\n')}`);
  }
  const keyCandidates = [
    'README.md', 'pyproject.toml', 'Makefile', 'frontend/package.json',
    'docs/01-architecture.md', 'docs/06-data-model.md',
    'server.ts', 'src/index.ts', 'src/index.tsx', 'src/App.tsx',
    'src/db/sqlite.ts', 'src/types.ts',
  ];
  for (const rel of keyCandidates) {
    const fp = path.join(workingDir, rel);
    if (fs.existsSync(fp)) {
      try {
        const snippet = fs.readFileSync(fp, 'utf8').slice(0, 1400).trim();
        if (snippet) sections.push(`--- ${rel} ---\n${snippet}`);
      } catch { /* ignore */ }
    }
  }
  const docsDir = path.join(workingDir, 'docs');
  if (fs.existsSync(docsDir)) {
    try {
      const mds = fs.readdirSync(docsDir).filter(f => f.endsWith('.md')).slice(0, 8);
      if (mds.length > 0) sections.push(`已有 docs/ 文档: ${mds.join(', ')}`);
    } catch { /* ignore */ }
  }
  return sections.join('\n\n').slice(0, 12000);
}

/**
 * Lifecycle Stage 1 (First-Change / Deep Analysis):
 * Picks the best analyst node/model (`architect` role) to analyze an existing
 * codebase before dispatching changes, generating rich `.knowledge/architecture.md`,
 * `.knowledge/workflows.md`, and seeding `memory/DECISIONS.md`.
 */
export async function runDeepProjectAnalysis(
  boardId: string,
  opts: {
    workingDir?: string | null;
    force?: boolean;
    timeoutMs?: number;
    llmFn?: (prompt: string) => Promise<string>;
  } = {},
): Promise<{ ok: boolean; skipped?: boolean; analyst?: string; reason?: string }> {
  const board = getBoard(boardId);
  if (!board) return { ok: false, reason: 'board not found' };
  const workingDir = path.resolve(opts.workingDir || board.working_dir || path.join(process.cwd(), 'agent-projects'));

  if (!fs.existsSync(workingDir)) {
    return { ok: false, reason: '工作目录不存在' };
  }

  await ensureProjectKnowledgeBase(boardId, workingDir);

  if (!opts.force && hasDeepProjectAnalysis(workingDir)) {
    return { ok: true, skipped: true, reason: 'already_analyzed' };
  }

  let analystLabel = 'architect-llm';
  try {
    const { selectBestNodeForCard } = await import('./agentFleetService');
    const best = selectBestNodeForCard({
      title: '项目架构与上下文深度分析',
      description: '分析项目架构、设计模式与基础流程',
      agent_role: 'architect',
    } as any);
    if (best?.node) {
      analystLabel = `${best.node.name}${best.reason ? ` (${best.reason.slice(0, 40)})` : ''}`;
    }
  } catch { /* fallback label */ }

  const snapshot = collectCodebaseAnalysisSnapshot(workingDir);
  const prompt = [
    `你是资深软件架构师。请基于下面项目的真实文件结构与代码片段，生成结构化的项目知识文档，方便后续研发 Agent 在不盲猜的情况下直接接手改造。`,
    `请严格使用如下两个分隔标记输出两部分内容（中文 Markdown）：`,
    `===ARCHITECTURE===`,
    `1. 系统架构与技术栈定位`,
    `2. 核心目录与模块职责`,
    `3. 关键数据模型 / 接口约定 / 工程约束（如必须遵守的规范或边界）`,
    `===WORKFLOWS===`,
    `1. 核心业务链路与端到端数据流`,
    `2. 本地开发、构建、测试与验证命令`,
    `3. 常见修改落点与注意事项`,
    ``,
    `项目名称: ${board.title}`,
    `工作目录: ${workingDir}`,
    snapshot,
  ].join('\n');

  try {
    let rawOut = '';
    if (opts.llmFn) {
      rawOut = await opts.llmFn(prompt);
    } else {
      const { callUnifiedLlm, selectModelForTask } = await import('../llm');
      const { Type } = await import('@google/genai');
      const model = selectModelForTask('research');
      analystLabel = `${analystLabel} · ${model}`;
      const schema = {
        type: Type.OBJECT,
        properties: {
          architecture: { type: Type.STRING },
          workflows: { type: Type.STRING },
        },
        required: ['architecture', 'workflows'],
      };
      rawOut = await Promise.race([
        callUnifiedLlm({ prompt, schema, model }),
        new Promise<string>((_, reject) => setTimeout(() => reject(new Error('深度分析超时')), opts.timeoutMs ?? 28000)),
      ]);
    }
    const text = String(rawOut || '').trim();
    if (!text) return { ok: false, reason: '分析模型返回空内容' };

    const unescapeMarkdown = (s: string) =>
      s.includes('\n') ? s.trim() : s.replace(/\\n/g, '\n').replace(/\\"/g, '"').trim();

    let archBody = '';
    let workflowsBody = '';
    const jsonCandidate = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    if (jsonCandidate.startsWith('{')) {
      try {
        const parsed = JSON.parse(jsonCandidate);
        if (parsed.error) {
          return { ok: false, analyst: analystLabel, reason: String(parsed.error) };
        }
        archBody = unescapeMarkdown(String(parsed.architecture || ''));
        workflowsBody = unescapeMarkdown(String(parsed.workflows || ''));
      } catch { /* fall through to marker split */ }
    }
    if (!archBody) {
      const archSplit = text.split('===WORKFLOWS===');
      archBody = unescapeMarkdown(archSplit[0].replace('===ARCHITECTURE===', ''));
      workflowsBody = unescapeMarkdown(archSplit[1] || '');
    }
    if (archBody.length < 60) {
      return { ok: false, analyst: analystLabel, reason: '深度分析结果过短，已保留原文档' };
    }

    const nowIso = new Date().toISOString();
    const marker = `<!-- deep-analyzed: ${nowIso} analyst:${analystLabel.replace(/-->/g, '')} -->`;
    const kDir = path.join(workingDir, KNOWLEDGE_DIR_NAME);
    safeMkdir(kDir);

    const archFull = `${marker}\n# ${board.title} — 架构与实现方案（AI 深度分析）\n\n> 分析执行：\`${analystLabel}\` · 更新于 ${nowIso}\n\n${archBody}\n`;
    fs.writeFileSync(path.join(kDir, 'architecture.md'), archFull, 'utf8');
    syncDocToGlobalKnowledgeUi(boardId, board.title, 'architecture.md', `${board.title} · 实现方式与架构规范`, archFull, ['project-kb', 'architecture']);

    if (workflowsBody) {
      const wfFull = `${marker}\n# ${board.title} — 基础流程与开发规范（AI 深度分析）\n\n> 分析执行：\`${analystLabel}\` · 更新于 ${nowIso}\n\n${workflowsBody}\n`;
      fs.writeFileSync(path.join(kDir, 'workflows.md'), wfFull, 'utf8');
      syncDocToGlobalKnowledgeUi(boardId, board.title, 'workflows.md', `${board.title} · 主要业务流程`, wfFull, ['project-kb', 'workflows']);
    }

    try {
      const cm = await import('./contextMemory');
      cm.appendMemoryLedger(workingDir, 'deep-analysis', {
        decisions: [`[架构基线] 已由 ${analystLabel} 完成首次深度分析，架构与流程文档沉淀于 .knowledge/`],
        lessons: [],
      });
    } catch { /* best effort */ }

    return { ok: true, analyst: analystLabel };
  } catch (e: any) {
    return { ok: false, analyst: analystLabel, reason: e?.message || '深度分析失败' };
  }
}

/**
 * Lifecycle Stage 3 (Export):
 * Packages project memory (L3/L2/SOPs) + `.knowledge/` docs + task archives
 * into a single portable Markdown handbook for backup or team handoff.
 */
export async function buildProjectKnowledgeBundleMarkdown(boardId: string): Promise<{ filename: string; markdown: string }> {
  const board = getBoard(boardId);
  if (!board) throw new Error('board not found');
  const workingDir = board.working_dir || '';
  const safeSlug = String(board.title || board.id).replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-').replace(/^-+|-+$/g, '') || board.id;

  const cm = await import('./contextMemory');
  const userMem = cm.getUserMemory();
  const projMem = workingDir ? cm.readProjectMemory(workingDir) : { decisions: '', lessons: '', skillsIndex: [] };

  const sections: string[] = [
    `# ${board.title} — 项目知识与记忆全量导出`,
    `- **看板 ID**: \`${board.id}\``,
    `- **工作目录**: \`${workingDir || '(未配置)'}\``,
    `- **导出时间**: ${new Date().toISOString()}`,
    '',
    '---',
    '## 一、L3 全局记忆（用户铁律与偏好）',
    userMem || '（暂无）',
    '',
    '## 二、L2 决策账本（DECISIONS.md）',
    projMem.decisions || '（暂无）',
    '',
    '## 三、L2 踩坑账本（LESSONS.md）',
    projMem.lessons || '（暂无）',
  ];

  if (workingDir) {
    const kDir = path.join(workingDir, KNOWLEDGE_DIR_NAME);
    for (const [label, fname] of [
      ['四、项目总览 (.knowledge/README.md)', 'README.md'],
      ['五、架构与实现方案 (.knowledge/architecture.md)', 'architecture.md'],
      ['六、基础流程与演进 (.knowledge/workflows.md)', 'workflows.md'],
    ]) {
      const fp = path.join(kDir, fname);
      if (fs.existsSync(fp)) {
        try {
          sections.push('', `## ${label}`, fs.readFileSync(fp, 'utf8').trim());
        } catch { /* ignore */ }
      }
    }

    const tasksDir = path.join(kDir, 'tasks');
    if (fs.existsSync(tasksDir)) {
      try {
        const taskIds = fs.readdirSync(tasksDir).filter(d => fs.statSync(path.join(tasksDir, d)).isDirectory()).slice(0, 30);
        if (taskIds.length > 0) {
          sections.push('', '## 七、已完成任务归档摘要');
          for (const tid of taskIds) {
            const sumPath = path.join(tasksDir, tid, 'summary.md');
            if (fs.existsSync(sumPath)) {
              sections.push('', `### 任务 ${tid}`, fs.readFileSync(sumPath, 'utf8').trim());
            }
          }
        }
      } catch { /* ignore */ }
    }
  }

  return {
    filename: `${safeSlug}-knowledge-export.md`,
    markdown: sections.join('\n'),
  };
}
