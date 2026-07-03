/**
 * Common TypeScript Types for Dual Agent Orchestrator
 */

export type AgentType = 'claude-developer' | 'task-automation';
export type AgentMode = 'simulated' | 'claude-real';

export interface AgentRun {
  id: string;
  agentType: AgentType;
  targetGoal: string;
  status: 'running' | 'completed' | 'failed' | 'awaiting_approval' | 'interrupted' | 'awaiting_design_review' | 'awaiting_requirements_confirm';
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
  planDoc?: string; // path to architecture design document (for large projects)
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
  output?: string; // result/output of this sub-task
  orderIndex: number; // execution order
  createdAt: string;
  updatedAt: string;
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
