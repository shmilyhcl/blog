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

  writeIfChanged(readmePath, readmeContent);
  writeIfChanged(archPath, archContent);
  writeIfChanged(workflowsPath, workflowsContent);

  syncDocToGlobalKnowledgeUi(boardId, board.title, 'README.md', `${board.title} · 项目关键信息总览`, readmeContent, ['project-kb', 'overview']);
  syncDocToGlobalKnowledgeUi(boardId, board.title, 'architecture.md', `${board.title} · 实现方式与架构规范`, archContent, ['project-kb', 'architecture']);
  syncDocToGlobalKnowledgeUi(boardId, board.title, 'workflows.md', `${board.title} · 主要业务流程`, workflowsContent, ['project-kb', 'workflows']);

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
