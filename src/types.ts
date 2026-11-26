/**
 * Common TypeScript Types for Dual Agent Orchestrator
 */

export type AgentType = 'claude-developer' | 'task-automation';
export type AgentMode = 'simulated' | 'claude-real';

export interface AgentRun {
  id: string;
  agentType: AgentType;
  targetGoal: string;
  status: 'running' | 'completed' | 'failed' | 'awaiting_approval' | 'interrupted' | 'awaiting_design_review' | 'awaiting_requirements_confirm' | 'awaiting_feature_confirm';
  maxTime: number; // in seconds
  maxTokens: number;
  maxChats: number;
  currentTokens: number;
  currentChats: number;
  createdAt: string;
  updatedAt: string;
  timeSpent?: number; // total duration
  workingDir?: string; // working directory for file operations
  agentMode?: AgentMode; // 'simulated' (one LLM plays everything) or 'claude-real' (spawn real claude CLI)
  claudeSessionId?: string | null; // session id from claude CLI, reused across turns via --resume
  maxBudgetUsd?: number; // hard dollar limit for a claude run (--max-budget-usd)
  techTemplate?: string; // selected tech stack template ID
  executor?: string; // which local agent CLI runs this: 'claude' | 'codex' | 'pi'
  planDoc?: string; // inline requirements JSON (see /api/runs/:id/design note)
  existingProject?: boolean; // incremental mode: analyze existing code before designing
  uiStyle?: string; // UI style hint injected into prompts
  /** M5: owning board card (set by board dispatch) — powers per-role stats & E8 retry counting. */
  card_id?: string | null;
  node_id?: string | null;
  // Tool permissions saved after first pre-auth review, reused on resume to avoid changing permissions
  allowedTools?: string; // JSON string of allowed tool names
  disallowedTools?: string; // JSON string of disallowed tool names
}

export interface AgentLog {
  id: string;
  runId: string;
  sender: string; // 'claude' | 'agent_thought' | 'agent_auth' | 'result' | 'user' | 'system'
                  //  | 'agent_to_claude' | 'claude_text' | 'claude_tool_use' | 'claude_tool_result' | 'claude_session'
  message: string;
  isSafe: boolean; // safety evaluation
  requiresApproval: boolean;
  isApproved: boolean; // user approved or auto-approved
  timestamp: string; // ISO string format
}

export interface CronSchedule {
  id: string;
  scheduleName: string;
  cronExpr: string; // user cron representation e.g. "*/30 * * * * *" or text like "Every 15s"
  targetTask: string;
  lastRun?: string;
  isActive: boolean;
  maxItems: number; // limit e.g. terminat after 5 news items
  quotaSince?: string | null; // ISO timestamp: count items collected since this moment toward maxItems quota
  workingDir?: string | null; // output directory for generated reports
  board_id?: string | null;
  card_id?: string | null;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: any;
}

export interface CollectedItem {
  id: string;
  source: string;
  title: string;
  content: string;
  timestamp: string;
  // Optional enrichment fields (not stored in DB, passed to agent in results)
  url?: string;
  author?: string;
  tags?: string;
  score?: number;
}

export type SubTaskStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'skipped';

export interface SubTask {
  id: string;
  runId: string;
  title: string;
  description: string;
  status: SubTaskStatus;
  dependsOn?: string | null; // comma-separated sub-task IDs that must complete first
  files?: string[]; // file paths this sub-task claims — used to prevent parallel write conflicts
  output?: string; // result/output of this sub-task
  orderIndex: number; // execution order
  createdAt: string;
  updatedAt: string;
}

// ─── Knowledge Base / RAG Types ─────────────────────────────────────────────

export interface KnowledgeDoc {
  id: string;
  title: string;
  path: string;                    // relative path under assets/knowledge
  category: string | null;         // e.g. "tech/ai/rag"
  content: string;                 // full markdown content
  wordCount: number;
  source: 'file' | 'url' | 'manual';
  sourceUrl: string | null;
  tags: string[];
  annotations: Annotation[];
  relatedDocIds: string[];
  status: 'active' | 'archived' | 'draft';
  createdAt: string;
  updatedAt: string;
}

export interface Annotation {
  id: string;
  text: string;           // highlighted text
  note: string;           // user's annotation
  createdAt: string;
}

export interface DocChunk {
  id: string;
  docId: string;
  chunkIndex: number;
  content: string;
  metadata: ChunkMetadata;
  embedding?: number[];   // not stored in this table, stored in vec table
  createdAt: string;
}

export interface ChunkMetadata {
  docTitle: string;
  category: string;
  tags: string[];
  source: string;
  docPath: string;
}

export interface KnowledgeCategory {
  id: string;
  name: string;
  parentPath: string | null;
  description: string;
  sortOrder: number;
  createdAt: string;
}

export interface RagSearchRequest {
  query: string;
  topK?: number;
  category?: string;
  tags?: string[];
  strategy?: 'semantic' | 'hybrid' | 'filtered';
}

export interface RagSearchResult {
  chunk: DocChunk;
  score: number;
  docTitle: string;
  docPath: string;
}

export interface RagChatRequest {
  message: string;
  topK?: number;
  category?: string;
  model?: string;
  provider?: string;
}

export interface RagChatResponse {
  answer: string;
  sources: Array<{ docTitle: string; docPath: string; score: number; chunkContent: string }>;
  model: string;
  provider: string;
}

export interface CollectorFetchRequest {
  url: string;
  category?: string;
  tags?: string[];
}

export interface ChunkerOptions {
  chunkSize?: number;       // default 500
  overlap?: number;          // default 50
  separator?: string;        // default "\n\n"
}

// ─── Story / Novel Writing Agent Types ──────────────────────────────────────

export type StoryNodeType =
  | 'character'        // 角色设定
  | 'background'       // 背景设定
  | 'reference'        // 参考资料
  | 'story'            // 故事提取
  | 'chapter_outline'  // 章节提取
  | 'character_event'  // 人物事件
  | 'chapter_generate'; // 章节生成

export interface StoryRun {
  id: string;
  title: string;          // 小说标题
  theme: string;          // 故事主题
  status: 'draft' | 'running' | 'completed' | 'failed';
  createdAt: string;
  updatedAt: string;
}

export interface StoryNode {
  id: string;
  runId: string;
  nodeType: StoryNodeType;
  status: 'pending' | 'running' | 'completed' | 'failed';
  input: string;          // 输入内容
  output: string;         // 输出结果
  dependsOn?: string | null;  // 依赖的上游节点
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

// ─── Board Workspace Types ──────────────────────────────────────────────────

export type BoardAgentType = 'claude-developer' | 'task-automation' | 'story';

export type AgentRole = 'frontend' | 'backend' | 'qa' | 'deploy' | 'architect' | 'general';

export interface Board {
  id: string;
  title: string;
  description: string | null;
  agent_type: BoardAgentType;
  working_dir?: string | null;     // project directory dispatched agents run in
  git_remote_url?: string | null;  // e.g. https://github.com/shmilyhcl/blog.git
  layout_mode: 'free' | 'columns';
  /** Subset of globally published AgentNode IDs enabled for this project (empty = all online nodes) */
  enabled_node_ids?: string[];
  /** Default role -> AgentNode ID bindings for this project (e.g. { frontend: 'codex-local', backend: 'claude-local' }) */
  role_node_bindings?: Partial<Record<AgentRole, string>>;
  sort_index: number;
  created_at: string;
  updated_at: string;
}

export type CardStatus = 'backlog' | 'todo' | 'in_progress' | 'review' | 'done';

export type AgentNodeTransport = 'local' | 'ssh';

export type AgentNodeStatus = 'online' | 'busy' | 'quota_exhausted' | 'offline' | 'disabled';

export interface AgentNode {
  id: string;
  name: string;
  transport: AgentNodeTransport;
  host?: string | null;
  ssh_port: number;
  ssh_options?: string | null;
  remote_working_dir?: string | null;
  executor: string;
  command_override?: string | null;
  roles: AgentRole[];
  capabilities_desc?: string | null;
  max_concurrency: number;
  daily_max_runs: number;
  daily_max_tokens: number;
  daily_max_cost_usd: number;
  used_runs_today: number;
  used_tokens_today: number;
  used_cost_usd_today: number;
  quota_reset_date?: string | null;
  status: AgentNodeStatus;
  last_heartbeat_at?: string | null;
  last_error?: string | null;
  total_completed: number;
  total_failed: number;
  created_at: string;
  updated_at: string;
}

export interface TestCase {
  id: string;                      // e.g. "TC-01"
  title: string;                   // 用例标题
  criterion: string;               // 对应的验收标准
  preconditions?: string;          // 测试前置条件 (如服务运行在 http://localhost:4001)
  reproduce_steps: string[];       // 详细人工复现步骤
  reproduce_command?: string;      // 客观可执行复现命令 (curl / npm test / node verify.js)
  expected_result: string;         // 预期结果
  actual_result?: string;          // 实际执行/复现结果
  passed: boolean;                 // 是否通过
  verified_at?: string;            // 验证时间戳
}

export interface TechStackSelection {
  status: 'pending_approval' | 'approved' | 'rejected';
  architecture: string;            // 如 "前后端同构 / Node.js 现代微服务 / SPA + API"
  frontend?: string;               // 如 "Liquid Glass UI + Tailwind CSS"
  backend?: string;                // 如 "Node.js (Express)"
  database?: string;               // 如 "SQLite + better-sqlite3"
  key_dependencies?: string[];     // 关键核心依赖
  skills: string[];                // 推荐搭载的工程治理技能列表 (来自 codex-skills-export)
  rationale: string;               // 选型与架构理由说明
  approved_by?: string;            // 审批人
  approved_at?: string;            // 审批时间
}

export interface Card {
  id: string;
  board_id: string;
  sprint_id: string | null;
  title: string;
  description: string | null;
  status: CardStatus;
  priority: number;                  // 0-4
  tags: string[];                    // DB 存 JSON string，应用层解析
  grid_x: number;
  grid_y: number;
  grid_w: number;
  grid_h: number;
  agent_run_id: string | null;
  agent_status: 'idle' | 'running' | 'completed' | 'failed' | 'queued' | 'awaiting_approval' | 'interrupted';
  agent_summary: string | null;
  run_status?: 'running' | 'completed' | 'failed' | 'awaiting_approval' | 'interrupted' | 'queued' | null;
  run_agent_type?: string | null;
  run_current_chats?: number | null;
  run_max_chats?: number | null;
  run_current_tokens?: number | null;
  run_max_tokens?: number | null;
  run_executor?: string | null;
  run_working_dir?: string | null;
  run_blocked_reason?: string | null;
  source?: string | null;          // 'local' or a task-source id (external import)
  external_ref?: string | null;    // stable id in the external source
  external_url?: string | null;    // link back to the external task
  acceptance?: string[] | null;    // acceptance criteria (from decompose)
  acceptance_results?: Array<{ criterion: string; passed: boolean; reason?: string; overridden?: boolean }> | null;
  verify_command?: string | null;
  due_date?: string | null;        // ISO 8601 string or date string (e.g. from Feishu task due_time)
  order_index: number;
  depends_on?: string[] | null;
  agent_role?: AgentRole | null;
  assigned_node_id?: string | null;
  parent_card_id?: string | null;
  git_branch?: string | null;
  deploy_command?: string | null;
  /** Deploy Matrix: per-machine deploy steps executed after acceptance. */
  deploy_targets?: Array<{ node_id: string; working_dir?: string | null; command?: string | null; check?: string | null }> | null;
  /** Readiness gate: 'waiting' = context insufficient, questions pending user input. */
  clarify_state?: 'none' | 'waiting' | null;
  /** Concrete questions the dev-assistant needs answered before starting. */
  clarify_questions?: string[] | null;
  /** Visible & reproducible test cases for transparent human acceptance. */
  test_cases?: TestCase[] | null;
  /** Tech stack selection & human confirmation gate for new projects. */
  tech_stack_selection?: TechStackSelection | null;
  archived_at?: string | null;
  deleted_at?: string | null;
  created_at: string;
  updated_at: string;
}

export type SprintStatus = 'planned' | 'active' | 'completed';

export interface Sprint {
  id: string;
  board_id: string;
  title: string | null;
  start_date: string | null;
  end_date: string | null;
  goal: string | null;
  status: SprintStatus;
  sort_index: number;
  created_at: string;
  updated_at: string;
}

export interface ChecklistItem {
  id: string;
  card_id: string;
  title: string;
  done: number;                      // 0/1 (SQLite boolean)
  sort_index: number;
  created_at: string;
  updated_at: string;
}

export interface CardComment {
  id: string;
  card_id: string;
  author: string;
  content: string;
  source: string;                    // 'local' | 'feishu' | 'system'
  created_at: string;
}

export interface BoardStats {
  byStatus: Record<CardStatus, number>;
  sprints: Array<Sprint & { total: number; done: number; progress: number; remaining_days: number | null }>;
  metrics?: {
    avgCycleTimeHours: number;
    throughputPast7Days: number;
    blockedCardsCount: number;
    acceptancePassRate: number;
    totalCompleted: number;
  };
}
