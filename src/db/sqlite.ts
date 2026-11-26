import Database from 'better-sqlite3';
import { AgentRun, AgentLog, CronSchedule, CollectedItem, SubTask, CardComment, AgentNode, AgentRole, AgentNodeTransport, AgentNodeStatus } from '../types';
import path from 'path';
import fs from 'fs';

export let db: any;

export function initDb() {
  if (db) return db;

  const dbPath = process.env.DB_PATH
    ? path.resolve(process.cwd(), process.env.DB_PATH)
    : path.resolve(process.cwd(), 'data.db');
  db = new Database(dbPath);

  // Enable WAL mode for better concurrency (readers don't block writers)
  db.pragma('journal_mode = WAL');
  // Busy timeout: wait up to 5s instead of failing immediately on lock
  db.pragma('busy_timeout = 5000');
  // Synchronous mode: NORMAL balances safety and performance
  db.pragma('synchronous = NORMAL');
  // Enable foreign keys
  db.pragma('foreign_keys = ON');

  // Create tables if they do not exist
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      agentType TEXT NOT NULL,
      targetGoal TEXT NOT NULL,
      status TEXT NOT NULL,
      maxTime INTEGER NOT NULL,
      maxTokens INTEGER NOT NULL,
      maxChats INTEGER NOT NULL,
      currentTokens INTEGER NOT NULL,
      currentChats INTEGER NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS logs (
      id TEXT PRIMARY KEY,
      runId TEXT NOT NULL,
      sender TEXT NOT NULL,
      message TEXT NOT NULL,
      isSafe INTEGER NOT NULL DEFAULT 1,
      requiresApproval INTEGER NOT NULL DEFAULT 0,
      isApproved INTEGER NOT NULL DEFAULT 0,
      timestamp TEXT NOT NULL,
      FOREIGN KEY(runId) REFERENCES runs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cron_schedules (
      id TEXT PRIMARY KEY,
      scheduleName TEXT NOT NULL,
      cronExpr TEXT NOT NULL,
      targetTask TEXT NOT NULL,
      lastRun TEXT,
      isActive INTEGER NOT NULL DEFAULT 0,
      maxItems INTEGER NOT NULL DEFAULT 5,
      board_id TEXT,
      card_id TEXT
    );

    CREATE TABLE IF NOT EXISTS collected_items (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      workingDir TEXT PRIMARY KEY,
      projectName TEXT,
      techStack TEXT,
      conventions TEXT,
      progress TEXT,
      lastUpdated TEXT,
      totalRuns INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sub_tasks (
      id TEXT PRIMARY KEY,
      runId TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      dependsOn TEXT,
      files TEXT,
      output TEXT,
      orderIndex INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      FOREIGN KEY (runId) REFERENCES runs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS story_runs (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      theme TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS story_nodes (
      id TEXT PRIMARY KEY,
      runId TEXT NOT NULL,
      nodeType TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      input TEXT NOT NULL DEFAULT '',
      output TEXT NOT NULL DEFAULT '',
      dependsOn TEXT,
      error TEXT,
      startedAt TEXT,
      completedAt TEXT,
      FOREIGN KEY (runId) REFERENCES story_runs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS story_workflows (
      id TEXT PRIMARY KEY,
      runId TEXT NOT NULL UNIQUE,
      nodes TEXT NOT NULL DEFAULT '[]',
      edges TEXT NOT NULL DEFAULT '[]',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      FOREIGN KEY (runId) REFERENCES story_runs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tech_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      templateKey TEXT UNIQUE NOT NULL,
      prompt TEXT NOT NULL,
      isDefault INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    -- ─── Knowledge Base Tables ──────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS knowledge_docs (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      category TEXT,
      content TEXT NOT NULL,
      summary TEXT,                       -- AI-generated summary
      wordCount INTEGER DEFAULT 0,
      source TEXT DEFAULT 'manual',       -- 'file' | 'url' | 'manual'
      sourceUrl TEXT,
      tags TEXT DEFAULT '[]',             -- JSON array
      annotations TEXT DEFAULT '[]',      -- JSON array
      relatedDocIds TEXT DEFAULT '[]',    -- JSON array
      status TEXT DEFAULT 'active',       -- 'active' | 'archived' | 'draft'
      hasEmbedding INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS doc_chunks (
      id TEXT PRIMARY KEY,
      docId TEXT NOT NULL,
      chunkIndex INTEGER NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,                      -- JSON: {docTitle, category, tags, source}
      hasEmbedding INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (docId) REFERENCES knowledge_docs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS knowledge_categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      parentPath TEXT,
      description TEXT,
      sortOrder INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS embedding_cache (
      id TEXT PRIMARY KEY,
      textHash TEXT NOT NULL UNIQUE,      -- SHA-256 of the text
      embedding TEXT NOT NULL,            -- JSON array of floats
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      dimensions INTEGER NOT NULL,
      createdAt TEXT NOT NULL
    );

    -- ─── Board Workspace Tables ────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS boards (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      agent_type TEXT NOT NULL,
      working_dir TEXT,
      layout_mode TEXT DEFAULT 'free',
      sort_index INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL,
      sprint_id TEXT,
      title TEXT NOT NULL,
      description TEXT,
      status TEXT DEFAULT 'backlog',
      priority INTEGER DEFAULT 0,
      tags TEXT DEFAULT '[]',
      grid_x INTEGER DEFAULT 0,
      grid_y INTEGER DEFAULT 0,
      grid_w INTEGER DEFAULT 4,
      grid_h INTEGER DEFAULT 2,
      agent_run_id TEXT,
      agent_status TEXT DEFAULT 'idle',
      agent_summary TEXT,
      source TEXT DEFAULT 'local',
      external_ref TEXT,
      external_url TEXT,
      acceptance TEXT,
      acceptance_results TEXT,
      verify_command TEXT,
      due_date TEXT,
      order_index INTEGER DEFAULT 0,
      depends_on TEXT,
      archived_at TEXT,
      deleted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
    );

    -- External task-source connectors (Feishu CLI, local memory, …).
    -- config is connector-specific JSON; sync imports cards and pushes
    -- completion updates back through the same connector.
    CREATE TABLE IF NOT EXISTS task_sources (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,                -- 'cli' | 'local'
      config TEXT DEFAULT '{}',          -- JSON: command templates etc.
      auto_import INTEGER DEFAULT 0,     -- poll automatically
      poll_interval_sec INTEGER DEFAULT 300,
      last_sync_at TEXT,
      last_sync_status TEXT,
      active INTEGER DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sprints (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL,
      title TEXT,
      start_date TEXT,
      end_date TEXT,
      goal TEXT,
      status TEXT DEFAULT 'planned',
      sort_index INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS card_checklist (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL,
      title TEXT NOT NULL,
      done INTEGER DEFAULT 0,
      sort_index INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (card_id) REFERENCES cards(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS card_comments (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL,
      author TEXT NOT NULL,
      content TEXT NOT NULL,
      source TEXT DEFAULT 'local',
      created_at TEXT NOT NULL,
      FOREIGN KEY (card_id) REFERENCES cards(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS card_acceptance_history (
      id TEXT PRIMARY KEY,
      card_id TEXT NOT NULL,
      run_id TEXT,
      round INTEGER NOT NULL DEFAULT 1,
      passed INTEGER NOT NULL,
      summary TEXT,
      failed_criteria TEXT,
      results TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (card_id) REFERENCES cards(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS agent_nodes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      transport TEXT NOT NULL DEFAULT 'local',
      host TEXT,
      ssh_port INTEGER NOT NULL DEFAULT 22,
      ssh_options TEXT,
      remote_working_dir TEXT,
      executor TEXT NOT NULL DEFAULT 'claude',
      command_override TEXT,
      roles TEXT NOT NULL DEFAULT '[]',
      capabilities_desc TEXT,
      max_concurrency INTEGER NOT NULL DEFAULT 1,
      daily_max_runs INTEGER NOT NULL DEFAULT 0,
      daily_max_tokens INTEGER NOT NULL DEFAULT 0,
      daily_max_cost_usd REAL NOT NULL DEFAULT 0,
      used_runs_today INTEGER NOT NULL DEFAULT 0,
      used_tokens_today INTEGER NOT NULL DEFAULT 0,
      used_cost_usd_today REAL NOT NULL DEFAULT 0,
      quota_reset_date TEXT,
      status TEXT NOT NULL DEFAULT 'online',
      last_heartbeat_at TEXT,
      last_error TEXT,
      total_completed INTEGER NOT NULL DEFAULT 0,
      total_failed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_acceptance_history_card_id ON card_acceptance_history(card_id);
    CREATE INDEX IF NOT EXISTS idx_card_comments_card_id ON card_comments(card_id);
    CREATE INDEX IF NOT EXISTS idx_doc_chunks_docId ON doc_chunks(docId);
    CREATE INDEX IF NOT EXISTS idx_doc_chunks_hasEmbedding ON doc_chunks(hasEmbedding);
    CREATE INDEX IF NOT EXISTS idx_knowledge_docs_status ON knowledge_docs(status);
    CREATE INDEX IF NOT EXISTS idx_knowledge_docs_category ON knowledge_docs(category);
    CREATE INDEX IF NOT EXISTS idx_logs_runId ON logs(runId);
    CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs(timestamp);
    CREATE INDEX IF NOT EXISTS idx_cards_board_id ON cards(board_id);
    CREATE INDEX IF NOT EXISTS idx_cards_sprint_id ON cards(sprint_id);
    CREATE INDEX IF NOT EXISTS idx_cards_status ON cards(status);
    CREATE INDEX IF NOT EXISTS idx_card_checklist_card_id ON card_checklist(card_id);
    CREATE INDEX IF NOT EXISTS idx_sub_tasks_runId ON sub_tasks(runId);
    CREATE INDEX IF NOT EXISTS idx_sprints_board_id ON sprints(board_id);
    CREATE INDEX IF NOT EXISTS idx_task_sources_board_id ON task_sources(board_id);
    CREATE INDEX IF NOT EXISTS idx_story_nodes_runId ON story_nodes(runId);
  `);

  // ─── Knowledge Base Initialization ──────────────────────────────────────
  // Create FTS5 virtual table for hybrid search with automatic sync triggers
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts5(
        content,
        content='doc_chunks',
        content_rowid='rowid'
      );
      CREATE TRIGGER IF NOT EXISTS doc_chunks_ai AFTER INSERT ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
      CREATE TRIGGER IF NOT EXISTS doc_chunks_ad AFTER DELETE ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES('delete', old.rowid, old.content);
      END;
      CREATE TRIGGER IF NOT EXISTS doc_chunks_au AFTER UPDATE ON doc_chunks BEGIN
        INSERT INTO doc_chunks_fts(doc_chunks_fts, rowid, content) VALUES('delete', old.rowid, old.content);
        INSERT INTO doc_chunks_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
    `);

    // Sync any existing unindexed chunks
    try {
      db.exec(`
        INSERT INTO doc_chunks_fts(rowid, content)
          SELECT rowid, content FROM doc_chunks
          WHERE rowid NOT IN (SELECT rowid FROM doc_chunks_fts);
      `);
    } catch { /* ignore if already synced */ }
  } catch (e) {
    console.warn('[initDb] FTS5 not available:', e);
  }

  // Initialize knowledge base directories
  const kbDir = path.resolve(process.cwd(), 'assets', 'knowledge');
  const docsDir = path.join(kbDir, 'docs');
  const catsDir = path.join(kbDir, 'categories');
  if (!fs.existsSync(kbDir)) fs.mkdirSync(kbDir, { recursive: true });
  if (!fs.existsSync(docsDir)) fs.mkdirSync(docsDir, { recursive: true });
  if (!fs.existsSync(catsDir)) fs.mkdirSync(catsDir, { recursive: true });

  // Run graceful migration migrations for possible stale SQLite schemas
  try {
    db.exec('ALTER TABLE cron_schedules ADD COLUMN maxItems INTEGER NOT NULL DEFAULT 5');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN workingDir TEXT');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE cron_schedules ADD COLUMN quotaSince TEXT');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE cron_schedules ADD COLUMN workingDir TEXT');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN agentMode TEXT');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN claudeSessionId TEXT');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN maxBudgetUsd REAL');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN planDoc TEXT');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN allowedTools TEXT');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN disallowedTools TEXT');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN techTemplate TEXT');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN existingProject INTEGER');
  } catch (error) {
    // Already exists or ignore
  }

  try {
    db.exec('ALTER TABLE sub_tasks ADD COLUMN files TEXT');
  } catch (error) {
    // Already exists or ignore
  }
  try {
    db.exec("ALTER TABLE cards ADD COLUMN source TEXT DEFAULT 'local'");
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN external_ref TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN external_url TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN acceptance TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN executor TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE boards ADD COLUMN working_dir TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN acceptance_results TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN archived_at TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN deleted_at TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN verify_command TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN due_date TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN depends_on TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cron_schedules ADD COLUMN board_id TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cron_schedules ADD COLUMN card_id TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN agent_role TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN assigned_node_id TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN parent_card_id TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN git_branch TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN deploy_command TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN deploy_targets TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN card_id TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS fleet_events (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT,
      card_id TEXT,
      board_id TEXT,
      created_at TEXT NOT NULL
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_fleet_events_created ON fleet_events(created_at DESC)');
  } catch (error) { /* already exists */ }
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS node_role_stats (
      node_id TEXT NOT NULL,
      role TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      total_seconds INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (node_id, role)
    )`);
  } catch (error) { /* already exists */ }
  try {
    db.exec("ALTER TABLE cards ADD COLUMN clarify_state TEXT DEFAULT 'none'");
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN clarify_questions TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec("ALTER TABLE cards ADD COLUMN test_cases TEXT DEFAULT '[]'");
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE cards ADD COLUMN tech_stack_selection TEXT DEFAULT NULL');
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE runs ADD COLUMN node_id TEXT');
  } catch (error) { /* already exists */ }
  try {
    db.exec("ALTER TABLE boards ADD COLUMN enabled_node_ids TEXT DEFAULT '[]'");
  } catch (error) { /* already exists */ }
  try {
    db.exec("ALTER TABLE boards ADD COLUMN role_node_bindings TEXT DEFAULT '{}'");
  } catch (error) { /* already exists */ }
  try {
    db.exec('ALTER TABLE boards ADD COLUMN git_remote_url TEXT DEFAULT NULL');
  } catch (error) { /* already exists */ }

  // One-time rebuild: sub_tasks created before ON DELETE CASCADE existed made
  // deleteRun fail with FOREIGN KEY constraint errors. SQLite cannot alter an
  // FK, so rebuild the table when the old schema is detected.
  try {
    const subTasksSql = (db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='sub_tasks'"
    ).get() as { sql: string } | undefined)?.sql || '';
    if (subTasksSql && !/ON DELETE CASCADE/i.test(subTasksSql)) {
      const tx = db.transaction(() => {
        db.exec(`
          CREATE TABLE sub_tasks_new (
            id TEXT PRIMARY KEY,
            runId TEXT NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending',
            dependsOn TEXT,
            files TEXT,
            output TEXT,
            orderIndex INTEGER NOT NULL DEFAULT 0,
            createdAt TEXT NOT NULL,
            updatedAt TEXT NOT NULL,
            FOREIGN KEY (runId) REFERENCES runs(id) ON DELETE CASCADE
          );
          INSERT INTO sub_tasks_new (id, runId, title, description, status, dependsOn, files, output, orderIndex, createdAt, updatedAt)
            SELECT id, runId, title, description, status, dependsOn, files, output, orderIndex, createdAt, updatedAt FROM sub_tasks;
          DROP TABLE sub_tasks;
          ALTER TABLE sub_tasks_new RENAME TO sub_tasks;
        `);
      });
      tx();
    }
  } catch (error) {
    console.warn('[sqlite] sub_tasks FK migration failed (continuing):', error);
  }

  // Seed default data
  const schedulesCount = db.prepare('SELECT COUNT(*) as count FROM cron_schedules').get() as { count: number };
  if (schedulesCount.count === 0) {
    const defaultSchedules = [
      {
        id: '1',
        scheduleName: 'Tech AI News Monitor',
        cronExpr: 'Every 30 seconds',
        targetTask: 'Extract 5 hot AI developer tool headlines from TechCrunch',
        lastRun: null,
        isActive: 0,
        maxItems: 5
      },
      {
        id: '2',
        scheduleName: 'Weekly Report Crawler',
        cronExpr: 'Every minute',
        targetTask: 'Compile latest 3 LLM scaling news updates and write Markdown report',
        lastRun: null,
        isActive: 0,
        maxItems: 3
      }
    ];

    const stmt = db.prepare(`
      INSERT INTO cron_schedules (id, scheduleName, cronExpr, targetTask, lastRun, isActive, maxItems)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    for (const schedule of defaultSchedules) {
      stmt.run(
        schedule.id,
        schedule.scheduleName,
        schedule.cronExpr,
        schedule.targetTask,
        schedule.lastRun,
        schedule.isActive,
        schedule.maxItems
      );
    }
  }

  // Seed default tech templates from config file (async, non-blocking)
  seedTechTemplates().catch(e => console.warn('[initDb] seed failed:', e));

  // Seed default Agent Fleet nodes if empty
  try {
    const nodesCount = db.prepare('SELECT COUNT(*) as count FROM agent_nodes').get() as { count: number };
    if (nodesCount.count === 0) {
      const now = new Date().toISOString();
      const today = now.slice(0, 10);
      const insertNode = db.prepare(`
        INSERT INTO agent_nodes (
          id, name, transport, host, ssh_port, ssh_options, remote_working_dir,
          executor, command_override, roles, capabilities_desc, max_concurrency,
          daily_max_runs, daily_max_tokens, daily_max_cost_usd,
          used_runs_today, used_tokens_today, used_cost_usd_today, quota_reset_date,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, 'online', ?, ?)
      `);
      insertNode.run(
        'claude-local',
        '本机 Claude 主力 (架构/后端)',
        'local',
        null,
        22,
        null,
        null,
        'claude',
        null,
        JSON.stringify(['architect', 'backend', 'qa', 'general']),
        '深度监督流水线，擅长后端架构、复杂核心逻辑重构、联调排错与安全验收',
        2,
        50,
        0,
        15.0,
        today,
        now,
        now
      );
      insertNode.run(
        'codex-local',
        '本机 Codex 节点 (前端/测试)',
        'local',
        null,
        22,
        null,
        null,
        'codex',
        null,
        JSON.stringify(['frontend', 'qa', 'deploy', 'general']),
        '高速通用执行器，擅长 React/Tailwind 前端组件开发、自动化测试编写与构建脚本',
        2,
        100,
        0,
        10.0,
        today,
        now,
        now
      );
    }
  } catch (e) {
    console.warn('[initDb] agent_nodes seed failed:', e);
  }

  return db;
}

// Database query helpers
export function getRuns(): AgentRun[] {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM runs ORDER BY createdAt DESC').all() as AgentRun[];
}

export function getRun(id: string): AgentRun | undefined {
  if (!id) return undefined;
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM runs WHERE id = ?').get(id) as AgentRun | undefined;
}

export function createRun(run: AgentRun & { executor?: string | null; node_id?: string | null; card_id?: string | null }) {
  const localDb = initDb();
  const stmt = localDb.prepare(`
    INSERT INTO runs (id, agentType, targetGoal, status, maxTime, maxTokens, maxChats, currentTokens, currentChats, createdAt, updatedAt, workingDir, agentMode, claudeSessionId, maxBudgetUsd, planDoc, techTemplate, existingProject, allowedTools, disallowedTools, executor, node_id, card_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    run.id,
    run.agentType ?? 'claude-developer',
    run.targetGoal ?? '',
    run.status ?? 'failed',
    run.maxTime ?? 120,
    run.maxTokens ?? 20000,
    run.maxChats ?? 10,
    run.currentTokens ?? 0,
    run.currentChats ?? 0,
    run.createdAt ?? new Date().toISOString(),
    run.updatedAt ?? new Date().toISOString(),
    run.workingDir ?? null,
    run.agentMode ?? 'simulated',
    run.claudeSessionId ?? null,
    run.maxBudgetUsd ?? null,
    run.planDoc ?? null,
    run.techTemplate ?? null,
    run.existingProject ? 1 : null,
    run.allowedTools ?? null,
    run.disallowedTools ?? null,
    (run as any).executor ?? null,
    (run as any).node_id ?? null,
    (run as any).card_id ?? null
  );
}

/** M5: per-role capability stats — the data behind "哪个 Agent 适合做哪些". */
export function recordAgentNodeRoleStats(nodeId: string, role: string, success: boolean, seconds: number, tokens: number): void {
  const localDb = initDb();
  const safeRole = String(role || 'general').slice(0, 24);
  const existing = localDb.prepare('SELECT completed, failed, total_seconds, total_tokens FROM node_role_stats WHERE node_id = ? AND role = ?').get(nodeId, safeRole) as any;
  if (!existing) {
    localDb.prepare(`
      INSERT INTO node_role_stats (node_id, role, completed, failed, total_seconds, total_tokens, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(nodeId, safeRole, success ? 1 : 0, success ? 0 : 1, Math.max(0, Math.round(seconds)), Math.max(0, Math.round(tokens)), new Date().toISOString());
    return;
  }
  localDb.prepare(`
    UPDATE node_role_stats
    SET completed = completed + ?, failed = failed + ?, total_seconds = total_seconds + ?, total_tokens = total_tokens + ?, updated_at = ?
    WHERE node_id = ? AND role = ?
  `).run(success ? 1 : 0, success ? 0 : 1, Math.max(0, Math.round(seconds)), Math.max(0, Math.round(tokens)), new Date().toISOString(), nodeId, safeRole);
}

export function getNodeRoleStats(nodeId: string): Record<string, { completed: number; failed: number; successRate: number; avgSeconds: number }> {
  const localDb = initDb();
  const rows = localDb.prepare('SELECT role, completed, failed, total_seconds, total_tokens FROM node_role_stats WHERE node_id = ?').all(nodeId) as any[];
  const out: Record<string, { completed: number; failed: number; successRate: number; avgSeconds: number }> = {};
  for (const r of rows) {
    const total = (r.completed || 0) + (r.failed || 0);
    out[r.role] = {
      completed: r.completed || 0,
      failed: r.failed || 0,
      successRate: total > 0 ? (r.completed || 0) / total : 0,
      avgSeconds: (r.completed || 0) > 0 ? Math.round((r.total_seconds || 0) / r.completed) : 0,
    };
  }
  return out;
}

/** 舰队事件流: one row per autonomous system decision (audit trail). */
export function addFleetEvent(kind: string, title: string, detail?: string, cardId?: string | null, boardId?: string | null): void {
  try {
    const localDb = initDb();
    localDb.prepare(`
      INSERT INTO fleet_events (id, kind, title, detail, card_id, board_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(`fe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      String(kind).slice(0, 32), String(title).slice(0, 160),
      detail ? String(detail).slice(0, 500) : null, cardId || null, boardId || null,
      new Date().toISOString());
  } catch { /* best effort */ }
}

export function listFleetEvents(limit = 50): any[] {
  try {
    const localDb = initDb();
    return localDb.prepare('SELECT * FROM fleet_events ORDER BY created_at DESC LIMIT ?').all(Math.min(200, Math.max(1, limit))) as any[];
  } catch {
    return [];
  }
}

/** E8 换机重试 eligibility: how many failed runs a card already had. */
export function getCardFailedRunCount(cardId: string): number {
  const localDb = initDb();
  const r = localDb.prepare("SELECT COUNT(*) as c FROM runs WHERE card_id = ? AND status = 'failed'").get(cardId) as { c: number };
  return r?.c || 0;
}

export function updateRun(run: Partial<AgentRun> & { id: string }) {
  if (!run.id) return;
  const localDb = initDb();
  const current = getRun(run.id);
  if (!current) return;

  const merged = { ...current, ...run, updatedAt: new Date().toISOString() };
  const stmt = localDb.prepare(`
    UPDATE runs
    SET status = ?, currentTokens = ?, currentChats = ?, maxTime = ?, maxTokens = ?, maxChats = ?, createdAt = ?, updatedAt = ?, claudeSessionId = ?, maxBudgetUsd = ?, workingDir = ?, allowedTools = ?, disallowedTools = ?, planDoc = ?, techTemplate = ?, existingProject = ?
    WHERE id = ?
  `);
  stmt.run(
    merged.status ?? 'failed',
    merged.currentTokens ?? 0,
    merged.currentChats ?? 0,
    merged.maxTime ?? 120,
    merged.maxTokens ?? 20000,
    merged.maxChats ?? 10,
    merged.createdAt ?? new Date().toISOString(),
    merged.updatedAt ?? new Date().toISOString(),
    merged.claudeSessionId ?? null,
    merged.maxBudgetUsd ?? null,
    merged.workingDir ?? null,
    merged.allowedTools ?? null,
    merged.disallowedTools ?? null,
    merged.planDoc ?? null,
    merged.techTemplate ?? null,
    merged.existingProject ? 1 : null,
    merged.id
  );
}

export function deleteRun(id: string) {
  if (!id) return;
  const localDb = initDb();
  localDb.prepare('DELETE FROM runs WHERE id = ?').run(id);
}

export function getLogs(runId: string): AgentLog[] {
  if (!runId) return [];
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM logs WHERE runId = ? ORDER BY timestamp ASC').all(runId) as AgentLog[];
}

export function createLog(log: AgentLog) {
  const localDb = initDb();
  const stmt = localDb.prepare(`
    INSERT INTO logs (id, runId, sender, message, isSafe, requiresApproval, isApproved, timestamp)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    log.id ?? Math.random().toString(36).substring(2, 9),
    log.runId ?? '',
    log.sender ?? 'system',
    log.message ?? '',
    log.isSafe ? 1 : 0,
    log.requiresApproval ? 1 : 0,
    log.isApproved ? 1 : 0,
    log.timestamp ?? new Date().toISOString()
  );
}

export function updateLogApproval(id: string, isApproved: boolean) {
  if (!id) return;
  const localDb = initDb();
  const stmt = localDb.prepare('UPDATE logs SET isApproved = ? WHERE id = ?');
  stmt.run(isApproved ? 1 : 0, id);
}

export function getCronSchedules(): CronSchedule[] {
  const localDb = initDb();
  const rows = localDb.prepare('SELECT * FROM cron_schedules').all() as any[];
  return rows.map(r => ({
    ...r,
    isActive: !!r.isActive,
    board_id: r.board_id || null,
    card_id: r.card_id || null,
  }));
}

export function updateCronSchedule(schedule: CronSchedule) {
  const localDb = initDb();
  const stmt = localDb.prepare(`
    UPDATE cron_schedules
    SET scheduleName = ?, cronExpr = ?, targetTask = ?, lastRun = ?, isActive = ?, maxItems = ?, quotaSince = ?, workingDir = ?, board_id = ?, card_id = ?
    WHERE id = ?
  `);
  stmt.run(
    schedule.scheduleName ?? '',
    schedule.cronExpr ?? '',
    schedule.targetTask ?? '',
    schedule.lastRun ?? null,
    schedule.isActive ? 1 : 0,
    schedule.maxItems ?? 5,
    schedule.quotaSince ?? null,
    schedule.workingDir ?? null,
    schedule.board_id ?? null,
    schedule.card_id ?? null,
    schedule.id
  );
}

// Count collected items since a given ISO timestamp (inclusive). Used to enforce the
// per-schedule maxItems quota: once a schedule has gathered maxItems items since it was
// activated, it is auto-deactivated.
export function countCollectedSince(since: string | null | undefined): number {
  const localDb = initDb();
  if (!since) {
    return (localDb.prepare('SELECT COUNT(*) as c FROM collected_items').get() as { c: number }).c;
  }
  return (localDb.prepare('SELECT COUNT(*) as c FROM collected_items WHERE timestamp >= ?').get(since) as { c: number }).c;
}

export function addCronSchedule(schedule: CronSchedule) {
  const localDb = initDb();
  const stmt = localDb.prepare(`
    INSERT INTO cron_schedules (id, scheduleName, cronExpr, targetTask, lastRun, isActive, maxItems, workingDir, board_id, card_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    schedule.id,
    schedule.scheduleName ?? '',
    schedule.cronExpr ?? '',
    schedule.targetTask ?? '',
    schedule.lastRun ?? null,
    schedule.isActive ? 1 : 0,
    schedule.maxItems ?? 5,
    schedule.workingDir ?? null,
    schedule.board_id ?? null,
    schedule.card_id ?? null
  );
}

export function deleteCronSchedule(id: string) {
  const localDb = initDb();
  localDb.prepare('DELETE FROM cron_schedules WHERE id = ?').run(id);
}

export function getCollectedItems(): CollectedItem[] {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM collected_items ORDER BY timestamp DESC').all() as CollectedItem[];
}

export function addCollectedItem(item: CollectedItem) {
  const localDb = initDb();
  const stmt = localDb.prepare(`
    INSERT INTO collected_items (id, source, title, content, timestamp)
    VALUES (?, ?, ?, ?, ?)
  `);
  stmt.run(
    item.id,
    item.source ?? '',
    item.title ?? '',
    item.content ?? '',
    item.timestamp ?? new Date().toISOString()
  );
}

export function clearCollectedItems() {
  const localDb = initDb();
  localDb.prepare('DELETE FROM collected_items').run();
}

export function getSetting(key: string, defaultValue: string): string {
  const localDb = initDb();
  const row = localDb.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) {
    try {
      localDb.prepare('INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)').run(key, defaultValue);
    } catch (_) {}
    return defaultValue;
  }
  return row.value;
}

export function setSetting(key: string, value: string) {
  const localDb = initDb();
  localDb.prepare('INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)').run(key, value);
}

// ---------------------------------------------------------------------------
// Project memory (cross-session): keyed by workingDir path.
// `techStack` / `conventions` are overwritten each round (latest summary wins).
// `progress` is an append-only log of one line per run "[runId date] message".
// ---------------------------------------------------------------------------

export interface ProjectMemory {
  workingDir: string;
  projectName?: string | null;
  techStack?: string | null;
  conventions?: string | null;
  progress?: string | null;
  lastUpdated?: string | null;
  totalRuns?: number;
}

export function getProjectMemory(workingDir: string): ProjectMemory | null {
  if (!workingDir) return null;
  const localDb = initDb();
  const row = localDb.prepare('SELECT * FROM projects WHERE workingDir = ?').get(workingDir) as ProjectMemory | undefined;
  return row ?? null;
}

export function listProjects(): ProjectMemory[] {
  const localDb = initDb();
  return localDb
    .prepare('SELECT * FROM projects ORDER BY lastUpdated DESC')
    .all() as ProjectMemory[];
}

export function upsertProjectMemory(workingDir: string, patch: Partial<Omit<ProjectMemory, 'workingDir'>> & { progressLine?: string }): void {
  if (!workingDir) return;
  const localDb = initDb();
  const existing = getProjectMemory(workingDir);
  const newProgress = patch.progressLine
    ? `${existing?.progress ? existing.progress + '\n' : ''}${patch.progressLine}`
    : (patch.progress ?? existing?.progress ?? '');
  const merged: ProjectMemory = {
    workingDir,
    projectName: patch.projectName ?? existing?.projectName ?? null,
    techStack: patch.techStack ?? existing?.techStack ?? null,
    conventions: patch.conventions ?? existing?.conventions ?? null,
    progress: newProgress,
    lastUpdated: new Date().toISOString(),
    totalRuns: (existing?.totalRuns ?? 0) + (patch.progressLine ? 1 : 0),
  };
  localDb
    .prepare(`
      INSERT INTO projects (workingDir, projectName, techStack, conventions, progress, lastUpdated, totalRuns)
      VALUES (@workingDir, @projectName, @techStack, @conventions, @progress, @lastUpdated, @totalRuns)
      ON CONFLICT(workingDir) DO UPDATE SET
        projectName = excluded.projectName,
        techStack = excluded.techStack,
        conventions = excluded.conventions,
        progress = excluded.progress,
        lastUpdated = excluded.lastUpdated,
        totalRuns = excluded.totalRuns
    `)
    .run(merged);
}

// ---------------------------------------------------------------------------
// Sub-task CRUD operations for large project progress tracking
// ---------------------------------------------------------------------------

export function addSubTask(task: SubTask) {
  const localDb = initDb();
  localDb.prepare(`
    INSERT INTO sub_tasks (id, runId, title, description, status, dependsOn, files, output, orderIndex, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    task.id,
    task.runId,
    task.title,
    task.description || '',
    task.status || 'pending',
    task.dependsOn || null,
    task.files?.length ? JSON.stringify(task.files) : null,
    task.output || null,
    task.orderIndex || 0,
    task.createdAt || new Date().toISOString(),
    task.updatedAt || new Date().toISOString()
  );
}

export function getSubTasks(runId: string): SubTask[] {
  const localDb = initDb();
  const rows = localDb.prepare(`
    SELECT * FROM sub_tasks WHERE runId = ? ORDER BY orderIndex ASC
  `).all(runId) as Array<SubTask & { files: string | null }>;
  // files is stored as a JSON array; absent column / corrupt JSON → undefined
  return rows.map(({ files, ...rest }) => {
    if (typeof files !== 'string' || !files) return rest;
    try {
      const parsed = JSON.parse(files);
      return Array.isArray(parsed) ? { ...rest, files: parsed } : rest;
    } catch {
      return rest;
    }
  });
}

export function updateSubTask(id: string, updates: Partial<SubTask>) {
  const localDb = initDb();
  const fields: string[] = [];
  const values: any[] = [];

  if (updates.title !== undefined) { fields.push('title = ?'); values.push(updates.title); }
  if (updates.description !== undefined) { fields.push('description = ?'); values.push(updates.description); }
  if (updates.status !== undefined) { fields.push('status = ?'); values.push(updates.status); }
  if (updates.dependsOn !== undefined) { fields.push('dependsOn = ?'); values.push(updates.dependsOn); }
  if (updates.files !== undefined) { fields.push('files = ?'); values.push(updates.files?.length ? JSON.stringify(updates.files) : null); }
  if (updates.output !== undefined) { fields.push('output = ?'); values.push(updates.output); }
  if (updates.orderIndex !== undefined) { fields.push('orderIndex = ?'); values.push(updates.orderIndex); }

  if (fields.length === 0) return;

  fields.push('updatedAt = ?');
  values.push(new Date().toISOString());
  values.push(id);

  localDb.prepare(`UPDATE sub_tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteSubTasksForRun(runId: string) {
  const localDb = initDb();
  localDb.prepare('DELETE FROM sub_tasks WHERE runId = ?').run(runId);
}

export function getSubTaskProgress(runId: string): { total: number; completed: number; pending: number; failed: number } {
  const localDb = initDb();
  const row = localDb.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
    FROM sub_tasks WHERE runId = ?
  `).get(runId) as { total: number; completed: number; pending: number; failed: number };
  return row;
}

/**
 * Execute multiple DB operations in a single transaction.
 * If any operation fails, all changes are rolled back.
 * Usage: dbTransaction(tx => { tx.run(...); tx.run(...); });
 */
// ─── Story / Novel Writing Agent CRUD ──────────────────────────────────────
// NOTE: dbTransaction / updateStoryRun / updateStoryNode were removed —
// zero callers, and the two update* helpers interpolated column names from a
// patch object (SQL injection waiting to happen). Reintroduce with a column
// whitelist if ever needed.

export function createStoryRun(run: { id: string; title: string; theme: string; status: string; createdAt: string; updatedAt: string }) {
  const localDb = initDb();
  localDb.prepare('INSERT INTO story_runs (id, title, theme, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)').run(
    run.id, run.title, run.theme, run.status, run.createdAt, run.updatedAt
  );
}

export function getStoryRuns(): any[] {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM story_runs ORDER BY updatedAt DESC').all() as any[];
}

export function getStoryRun(id: string): any | undefined {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM story_runs WHERE id = ?').get(id) as any | undefined;
}

export function deleteStoryRun(id: string) {
  const localDb = initDb();
  localDb.prepare('DELETE FROM story_runs WHERE id = ?').run(id);
}

export function createStoryNode(node: { id: string; runId: string; nodeType: string; status: string; input: string; output: string; dependsOn?: string | null }) {
  const localDb = initDb();
  localDb.prepare('INSERT INTO story_nodes (id, runId, nodeType, status, input, output, dependsOn) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    node.id, node.runId, node.nodeType, node.status, node.input, node.output, node.dependsOn || null
  );
}

export function getStoryNodes(runId: string): any[] {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM story_nodes WHERE runId = ? ORDER BY rowid ASC').all(runId) as any[];
}

export function getStoryNode(nodeId: string): any | undefined {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM story_nodes WHERE id = ?').get(nodeId) as any | undefined;
}

export function deleteStoryNode(nodeId: string) {
  const localDb = initDb();
  localDb.prepare('DELETE FROM story_nodes WHERE id = ?').run(nodeId);
}

// ─── Story Workflow CRUD ────────────────────────────────────────────────────

export function createStoryWorkflow(runId: string, nodes: string, edges: string) {
  const localDb = initDb();
  const id = Math.random().toString(36).substring(2, 9);
  const now = new Date().toISOString();
  localDb.prepare('INSERT INTO story_workflows (id, runId, nodes, edges, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, runId, nodes, edges, now, now
  );
  return id;
}

export function getStoryWorkflow(runId: string): any | undefined {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM story_workflows WHERE runId = ?').get(runId) as any | undefined;
}

export function updateStoryWorkflow(runId: string, nodes?: string, edges?: string) {
  const localDb = initDb();
  const updates: string[] = [];
  const values: any[] = [];
  if (nodes !== undefined) { updates.push('nodes = ?'); values.push(nodes); }
  if (edges !== undefined) { updates.push('edges = ?'); values.push(edges); }
  updates.push("updatedAt = datetime('now')");
  values.push(runId);
  if (updates.length > 1) {
    localDb.prepare(`UPDATE story_workflows SET ${updates.join(', ')} WHERE runId = ?`).run(...values);
  }
}

export function deleteStoryWorkflow(runId: string) {
  const localDb = initDb();
  localDb.prepare('DELETE FROM story_workflows WHERE runId = ?').run(runId);
}

// ─── Tech Templates CRUD ────────────────────────────────────────────────────

export interface TechTemplate {
  id: string;
  name: string;
  templateKey: string;
  prompt: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export function getTechTemplates(): TechTemplate[] {
  const localDb = initDb();
  const rows = localDb.prepare('SELECT * FROM tech_templates ORDER BY isDefault DESC, name ASC').all() as any[];
  return rows.map(r => ({ ...r, isDefault: !!r.isDefault }));
}

export function getTechTemplateByKey(key: string): TechTemplate | undefined {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM tech_templates WHERE templateKey = ?').get(key) as TechTemplate | undefined;
}

export function createTechTemplate(template: Omit<TechTemplate, 'id' | 'createdAt' | 'updatedAt'>) {
  const localDb = initDb();
  const id = Math.random().toString(36).substring(2, 9);
  const now = new Date().toISOString();
  localDb.prepare(
    'INSERT INTO tech_templates (id, name, templateKey, prompt, isDefault, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(id, template.name, template.templateKey, template.prompt, template.isDefault ? 1 : 0, now, now);
  return { ...template, id, createdAt: now, updatedAt: now };
}

export function updateTechTemplate(id: string, patch: Partial<Omit<TechTemplate, 'id' | 'createdAt'>>) {
  const localDb = initDb();
  const updates: string[] = [];
  const values: any[] = [];

  if (patch.name !== undefined) { updates.push('name = ?'); values.push(patch.name); }
  if (patch.templateKey !== undefined) { updates.push('templateKey = ?'); values.push(patch.templateKey); }
  if (patch.prompt !== undefined) { updates.push('prompt = ?'); values.push(patch.prompt); }
  if (patch.isDefault !== undefined) { updates.push('isDefault = ?'); values.push(patch.isDefault ? 1 : 0); }

  if (updates.length === 0) return;

  updates.push("updatedAt = datetime('now')");
  values.push(id);
  localDb.prepare(`UPDATE tech_templates SET ${updates.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteTechTemplate(id: string) {
  const localDb = initDb();
  localDb.prepare('DELETE FROM tech_templates WHERE id = ?').run(id);
}

/**
 * Seed default tech templates from config file on first run.
 * Only inserts if the table is empty.
 */
export async function seedTechTemplates(configPath?: string) {
  const localDb = initDb();
  const count = localDb.prepare('SELECT COUNT(*) as c FROM tech_templates').get() as { c: number };
  if (count.c > 0) return; // Already seeded

  try {
    const fs = await import('fs');
    const path = await import('path');
    const filePath = configPath || path.resolve(process.cwd(), 'config', 'tech-templates.json');
    if (!fs.existsSync(filePath)) return;

    const config = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const now = new Date().toISOString();
    const stmt = localDb.prepare(
      'INSERT OR IGNORE INTO tech_templates (id, name, templateKey, prompt, isDefault, createdAt, updatedAt) VALUES (?, ?, ?, ?, 1, ?, ?)'
    );

    for (const [key, tpl] of Object.entries(config) as [string, { name: string; prompt: string }][]) {
      const id = `default-${key}`;
      stmt.run(id, tpl.name, key, tpl.prompt, now, now);
    }
  } catch (e) {
    console.warn('[seedTechTemplates] Failed to seed default templates:', e);
  }
}

// ─── Knowledge Base CRUD ──────────────────────────────────────────────────

export interface KnowledgeDocRow {
  id: string;
  title: string;
  path: string;
  category: string | null;
  content: string;
  summary: string | null;
  wordCount: number;
  source: string;
  sourceUrl: string | null;
  tags: string;            // JSON
  annotations: string;     // JSON
  relatedDocIds: string;   // JSON
  status: string;
  hasEmbedding: number;
  createdAt: string;
  updatedAt: string;
}

export function listKnowledgeDocs(filter?: { status?: string; category?: string }): KnowledgeDocRow[] {
  const localDb = initDb();
  let sql = 'SELECT * FROM knowledge_docs WHERE 1=1';
  const params: any[] = [];
  if (filter?.status) { sql += ' AND status = ?'; params.push(filter.status); }
  if (filter?.category) { sql += ' AND category = ?'; params.push(filter.category); }
  sql += ' ORDER BY updatedAt DESC';
  return localDb.prepare(sql).all(...params) as KnowledgeDocRow[];
}

export function getKnowledgeDoc(id: string): KnowledgeDocRow | undefined {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM knowledge_docs WHERE id = ?').get(id) as KnowledgeDocRow | undefined;
}

export function getKnowledgeDocByPath(path: string): KnowledgeDocRow | undefined {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM knowledge_docs WHERE path = ?').get(path) as KnowledgeDocRow | undefined;
}

export function createKnowledgeDoc(doc: {
  id: string; title: string; path: string; category?: string;
  content: string; summary?: string; source?: string; sourceUrl?: string;
  tags?: string[]; status?: string;
}): KnowledgeDocRow {
  const localDb = initDb();
  const now = new Date().toISOString();
  const tags = JSON.stringify(doc.tags || []);
  localDb.prepare(`
    INSERT INTO knowledge_docs (id, title, path, category, content, summary, wordCount, source, sourceUrl, tags, annotations, relatedDocIds, status, hasEmbedding, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, 0, ?, ?)
  `).run(
    doc.id, doc.title, doc.path, doc.category || null, doc.content,
    doc.summary || null, doc.content.length, doc.source || 'manual',
    doc.sourceUrl || null, tags, doc.status || 'active', now, now
  );
  return localDb.prepare('SELECT * FROM knowledge_docs WHERE id = ?').get(doc.id) as KnowledgeDocRow;
}

export function updateKnowledgeDoc(id: string, patch: Partial<{
  title: string; content: string; summary: string; category: string;
  tags: string[]; annotations: any[]; relatedDocIds: string[];
  status: string; sourceUrl: string;
}>): void {
  const localDb = initDb();
  const doc = getKnowledgeDoc(id);
  if (!doc) return;

  const fields: string[] = [];
  const values: any[] = [];

  if (patch.title !== undefined) { fields.push('title = ?'); values.push(patch.title); }
  if (patch.content !== undefined) { fields.push('content = ?'); values.push(patch.content); fields.push('wordCount = ?'); values.push(patch.content.length); fields.push('hasEmbedding = ?'); values.push(0); }
  if (patch.summary !== undefined) { fields.push('summary = ?'); values.push(patch.summary); }
  if (patch.category !== undefined) { fields.push('category = ?'); values.push(patch.category); }
  if (patch.tags !== undefined) { fields.push('tags = ?'); values.push(JSON.stringify(patch.tags)); }
  if (patch.annotations !== undefined) { fields.push('annotations = ?'); values.push(JSON.stringify(patch.annotations)); }
  if (patch.relatedDocIds !== undefined) { fields.push('relatedDocIds = ?'); values.push(JSON.stringify(patch.relatedDocIds)); }
  if (patch.status !== undefined) { fields.push('status = ?'); values.push(patch.status); }
  if (patch.sourceUrl !== undefined) { fields.push('sourceUrl = ?'); values.push(patch.sourceUrl); }

  if (fields.length === 0) return;
  fields.push("updatedAt = datetime('now')");
  values.push(id);
  localDb.prepare(`UPDATE knowledge_docs SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteKnowledgeDoc(id: string): void {
  const localDb = initDb();
  const tx = localDb.transaction(() => {
    // Delete chunks (triggers doc_chunks_ad to sync FTS5 index)
    localDb.prepare('DELETE FROM doc_chunks WHERE docId = ?').run(id);
    // Vector tables (vec_chunks virtual table / vec_embeddings JSON fallback)
    try { localDb.prepare('DELETE FROM vec_embeddings WHERE doc_id = ?').run(id); } catch { /* table may not exist */ }
    try { localDb.prepare('DELETE FROM vec_chunks WHERE doc_id = ?').run(id); } catch { /* extension may not be loaded */ }
    localDb.prepare('DELETE FROM knowledge_docs WHERE id = ?').run(id);
  });
  tx();
}

export function getDocChunks(docId: string): any[] {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM doc_chunks WHERE docId = ? ORDER BY chunkIndex ASC').all(docId) as any[];
}

export function addDocChunk(chunk: { id: string; docId: string; chunkIndex: number; content: string; metadata?: object }): void {
  const localDb = initDb();
  localDb.prepare(`
    INSERT INTO doc_chunks (id, docId, chunkIndex, content, metadata, hasEmbedding, createdAt)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `).run(chunk.id, chunk.docId, chunk.chunkIndex, chunk.content, JSON.stringify(chunk.metadata || {}), new Date().toISOString());
}

export function bulkAddDocChunks(chunks: Array<{ id: string; docId: string; chunkIndex: number; content: string; metadata?: object }>): void {
  const localDb = initDb();
  const insert = localDb.prepare(`
    INSERT INTO doc_chunks (id, docId, chunkIndex, content, metadata, hasEmbedding, createdAt)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `);
  const now = new Date().toISOString();
  const insertMany = localDb.transaction((rows: any[]) => {
    for (const c of rows) {
      insert.run(c.id, c.docId, c.chunkIndex, c.content, JSON.stringify(c.metadata || {}), now);
    }
  });
  insertMany(chunks);
}

export function deleteDocChunks(docId: string): void {
  const localDb = initDb();
  localDb.prepare('DELETE FROM doc_chunks WHERE docId = ?').run(docId);
}

export function markDocEmbedded(docId: string): void {
  const localDb = initDb();
  localDb.prepare("UPDATE knowledge_docs SET hasEmbedding = 1 WHERE id = ?").run(docId);
}

export function markChunkEmbedded(chunkId: string): void {
  const localDb = initDb();
  localDb.prepare("UPDATE doc_chunks SET hasEmbedding = 1 WHERE id = ?").run(chunkId);
}

export function getUnembeddedDocs(): string[] {
  const localDb = initDb();
  const rows = localDb.prepare("SELECT id FROM knowledge_docs WHERE hasEmbedding = 0 AND status = 'active'").all() as { id: string }[];
  return rows.map(r => r.id);
}

export function getUnembeddedChunks(docId: string): any[] {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM doc_chunks WHERE docId = ? AND hasEmbedding = 0').all(docId) as any[];
}

// ─── Knowledge Categories CRUD ────────────────────────────────────────────

export function listKnowledgeCategories(): any[] {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM knowledge_categories ORDER BY sortOrder ASC, name ASC').all() as any[];
}

export function getKnowledgeCategory(id: string): any | undefined {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM knowledge_categories WHERE id = ?').get(id) as any | undefined;
}

export function createKnowledgeCategory(cat: { id: string; name: string; parentPath?: string; description?: string; sortOrder?: number }): void {
  const localDb = initDb();
  localDb.prepare(`
    INSERT INTO knowledge_categories (id, name, parentPath, description, sortOrder, createdAt)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(cat.id, cat.name, cat.parentPath || null, cat.description || '', cat.sortOrder || 0, new Date().toISOString());
}

export function updateKnowledgeCategory(id: string, patch: Partial<{ name: string; parentPath: string; description: string; sortOrder: number }>): void {
  const localDb = initDb();
  const fields: string[] = [];
  const values: any[] = [];
  if (patch.name !== undefined) { fields.push('name = ?'); values.push(patch.name); }
  if (patch.parentPath !== undefined) { fields.push('parentPath = ?'); values.push(patch.parentPath); }
  if (patch.description !== undefined) { fields.push('description = ?'); values.push(patch.description); }
  if (patch.sortOrder !== undefined) { fields.push('sortOrder = ?'); values.push(patch.sortOrder); }
  if (fields.length === 0) return;
  values.push(id);
  localDb.prepare(`UPDATE knowledge_categories SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteKnowledgeCategory(id: string): void {
  const localDb = initDb();
  localDb.prepare('DELETE FROM knowledge_categories WHERE id = ?').run(id);
}

export function getDocCountByCategory(): Array<{ category: string | null; count: number }> {
  const localDb = initDb();
  return localDb.prepare('SELECT category, COUNT(*) as count FROM knowledge_docs WHERE status = "active" GROUP BY category').all() as Array<{ category: string | null; count: number }>;
}

export function getKnowledgeStats(): { totalDocs: number; activeDocs: number; totalChunks: number; embeddedChunks: number; totalCategories: number } {
  const localDb = initDb();
  const totalDocs = (localDb.prepare('SELECT COUNT(*) as c FROM knowledge_docs').get() as { c: number }).c;
  const activeDocs = (localDb.prepare('SELECT COUNT(*) as c FROM knowledge_docs WHERE status = "active"').get() as { c: number }).c;
  const totalChunks = (localDb.prepare('SELECT COUNT(*) as c FROM doc_chunks').get() as { c: number }).c;
  const embeddedChunks = (localDb.prepare('SELECT COUNT(*) as c FROM doc_chunks WHERE hasEmbedding = 1').get() as { c: number }).c;
  const totalCategories = (localDb.prepare('SELECT COUNT(*) as c FROM knowledge_categories').get() as { c: number }).c;
  return { totalDocs, activeDocs, totalChunks, embeddedChunks, totalCategories };
}

// ─── Embedding Cache ──────────────────────────────────────────────────────

export function getCachedEmbedding(textHash: string): number[] | null {
  const localDb = initDb();
  const row = localDb.prepare('SELECT embedding FROM embedding_cache WHERE textHash = ?').get(textHash) as { embedding: string } | undefined;
  if (!row) return null;
  try { return JSON.parse(row.embedding); } catch { return null; }
}

export function setCachedEmbedding(textHash: string, embedding: number[], provider: string, model: string, dimensions: number): void {
  const localDb = initDb();
  localDb.prepare(`
    INSERT OR REPLACE INTO embedding_cache (id, textHash, embedding, provider, model, dimensions, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    textHash, textHash, JSON.stringify(embedding), provider, model, dimensions, new Date().toISOString()
  );
}

// ─── Board Workspace CRUD ────────────────────────────────────────────────────

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function parseTags(tags: string | null | undefined): string[] {
  if (!tags) return [];
  try { return JSON.parse(tags); } catch { return []; }
}

function parseBoardRow(row: any): any {
  if (!row) return row;
  let enabled_node_ids: string[] = [];
  let role_node_bindings: Record<string, string> = {};
  try {
    if (typeof row.enabled_node_ids === 'string') {
      const parsed = JSON.parse(row.enabled_node_ids);
      if (Array.isArray(parsed)) enabled_node_ids = parsed;
    } else if (Array.isArray(row.enabled_node_ids)) {
      enabled_node_ids = row.enabled_node_ids;
    }
  } catch { /* ignore */ }
  try {
    if (typeof row.role_node_bindings === 'string') {
      const parsed = JSON.parse(row.role_node_bindings);
      if (parsed && typeof parsed === 'object') role_node_bindings = parsed;
    } else if (row.role_node_bindings && typeof row.role_node_bindings === 'object') {
      role_node_bindings = row.role_node_bindings;
    }
  } catch { /* ignore */ }
  return {
    ...row,
    git_remote_url: row.git_remote_url || null,
    enabled_node_ids,
    role_node_bindings,
  };
}

export function createBoard(input: {
  title: string;
  agent_type: string;
  description?: string;
  working_dir?: string;
  git_remote_url?: string;
  enabled_node_ids?: string[];
  role_node_bindings?: Record<string, string>;
}): string {
  const localDb = initDb();
  const id = makeId('board');
  const now = new Date().toISOString();
  const maxIdx = localDb.prepare('SELECT COALESCE(MAX(sort_index), -1) as m FROM boards').get() as { m: number };
  localDb.prepare(
    `INSERT INTO boards (id, title, description, agent_type, working_dir, git_remote_url, layout_mode, enabled_node_ids, role_node_bindings, sort_index, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'free', ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.title,
    input.description || null,
    input.agent_type,
    input.working_dir || null,
    input.git_remote_url || null,
    JSON.stringify(Array.isArray(input.enabled_node_ids) ? input.enabled_node_ids : []),
    JSON.stringify(input.role_node_bindings && typeof input.role_node_bindings === 'object' ? input.role_node_bindings : {}),
    maxIdx.m + 1,
    now,
    now
  );
  return id;
}

export function getBoard(id: string): any | undefined {
  const localDb = initDb();
  const row = localDb.prepare('SELECT * FROM boards WHERE id = ?').get(id);
  return row ? parseBoardRow(row) : undefined;
}

export function listBoards(): any[] {
  const localDb = initDb();
  return (localDb.prepare('SELECT * FROM boards ORDER BY sort_index ASC, created_at ASC').all() as any[]).map(parseBoardRow);
}

export function updateBoard(
  id: string,
  patch: {
    title?: string;
    description?: string;
    agent_type?: string;
    working_dir?: string | null;
    git_remote_url?: string | null;
    layout_mode?: 'free' | 'columns';
    enabled_node_ids?: string[];
    role_node_bindings?: Record<string, string>;
  }
): void {
  const localDb = initDb();
  const fields: string[] = [];
  const values: any[] = [];
  if (patch.title !== undefined) { fields.push('title = ?'); values.push(patch.title); }
  if (patch.description !== undefined) { fields.push('description = ?'); values.push(patch.description); }
  if (patch.agent_type !== undefined) { fields.push('agent_type = ?'); values.push(patch.agent_type); }
  if (patch.working_dir !== undefined) { fields.push('working_dir = ?'); values.push(patch.working_dir || null); }
  if (patch.git_remote_url !== undefined) { fields.push('git_remote_url = ?'); values.push(patch.git_remote_url || null); }
  if (patch.layout_mode !== undefined) { fields.push('layout_mode = ?'); values.push(patch.layout_mode); }
  if (patch.enabled_node_ids !== undefined) {
    fields.push('enabled_node_ids = ?');
    values.push(JSON.stringify(Array.isArray(patch.enabled_node_ids) ? patch.enabled_node_ids : []));
  }
  if (patch.role_node_bindings !== undefined) {
    fields.push('role_node_bindings = ?');
    values.push(JSON.stringify(patch.role_node_bindings && typeof patch.role_node_bindings === 'object' ? patch.role_node_bindings : {}));
  }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);
  localDb.prepare(`UPDATE boards SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteBoard(id: string): void {
  const localDb = initDb();
  localDb.prepare('DELETE FROM boards WHERE id = ?').run(id);
}

export function reorderBoards(orderedIds: string[]): void {
  const localDb = initDb();
  const tx = localDb.transaction((ids: string[]) => {
    ids.forEach((id, idx) => {
      localDb.prepare('UPDATE boards SET sort_index = ?, updated_at = ? WHERE id = ?')
        .run(idx, new Date().toISOString(), id);
    });
  });
  tx(orderedIds);
}

export function createCard(input: {
  board_id: string; title: string; description?: string; sprint_id?: string;
  source?: string; external_ref?: string; external_url?: string; acceptance?: string[];
  tags?: string[]; status?: string; due_date?: string | null; priority?: number;
  depends_on?: string[]; verify_command?: string | null;
  agent_role?: string | null; assigned_node_id?: string | null;
  parent_card_id?: string | null; git_branch?: string | null; deploy_command?: string | null;
  deploy_targets?: Array<{ node_id: string; working_dir?: string | null; command?: string | null }> | null;
  grid_x?: number; grid_y?: number; grid_w?: number; grid_h?: number;
}): string {
  const localDb = initDb();
  const id = makeId('card');
  const now = new Date().toISOString();
  const maxIdx = localDb.prepare('SELECT COALESCE(MAX(order_index), -1) as m FROM cards WHERE board_id = ?').get(input.board_id) as { m: number };
  localDb.prepare(
    `INSERT INTO cards (id, board_id, sprint_id, title, description, status, priority, tags,
                        grid_x, grid_y, grid_w, grid_h, agent_run_id, agent_status, agent_summary,
                        source, external_ref, external_url, acceptance, due_date,
                        depends_on, verify_command, agent_role, assigned_node_id, parent_card_id, git_branch, deploy_command, deploy_targets,
                        order_index, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'idle', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id, input.board_id, input.sprint_id || null, input.title, input.description || null,
    input.status || 'backlog',
    input.priority ?? 0,
    JSON.stringify(input.tags || []),
    input.grid_x ?? 0, input.grid_y ?? 0, input.grid_w ?? 4, input.grid_h ?? 2,
    input.source || 'local', input.external_ref || null, input.external_url || null,
    input.acceptance?.length ? JSON.stringify(input.acceptance) : null,
    input.due_date || null,
    input.depends_on?.length ? JSON.stringify(input.depends_on) : null,
    input.verify_command || null,
    input.agent_role || null,
    input.assigned_node_id || null,
    input.parent_card_id || null,
    input.git_branch || null,
    input.deploy_command || null,
    Array.isArray(input.deploy_targets) && input.deploy_targets.length ? JSON.stringify(input.deploy_targets) : null,
    maxIdx.m + 1, now, now
  );
  return id;
}

export function getCard(id: string): any | undefined {
  const localDb = initDb();
  const r = localDb.prepare(`
    SELECT c.*,
           r.status as run_status,
           r.agentType as run_agent_type,
           r.currentChats as run_current_chats,
           r.maxChats as run_max_chats,
           r.currentTokens as run_current_tokens,
           r.maxTokens as run_max_tokens,
           r.executor as run_executor,
           r.workingDir as run_working_dir,
           r.planDoc as run_plan_doc
    FROM cards c
    LEFT JOIN runs r ON c.agent_run_id = r.id
    WHERE c.id = ?
  `).get(id) as any;
  if (!r) return undefined;
  let runBlockedReason: string | null = null;
  if (r.run_status === 'awaiting_approval' && r.agent_run_id) {
    try {
      const blockedLog = localDb.prepare('SELECT message FROM logs WHERE runId = ? AND requiresApproval = 1 AND isApproved = 0 ORDER BY timestamp DESC LIMIT 1').get(r.agent_run_id) as any;
      if (blockedLog) runBlockedReason = blockedLog.message;
    } catch {}
  }
  const effectiveAgentStatus = (r.run_status === 'awaiting_approval')
    ? 'awaiting_approval'
    : (r.run_status === 'interrupted' && r.agent_status === 'running')
    ? 'interrupted'
    : r.agent_status;
  return {
    ...r,
    agent_status: effectiveAgentStatus,
    run_blocked_reason: runBlockedReason,
    tags: (() => { try { return JSON.parse(r.tags || '[]'); } catch { return []; } })(),
    acceptance: (() => { try { return r.acceptance ? JSON.parse(r.acceptance) : null; } catch { return null; } })(),
    acceptance_results: (() => { try { return r.acceptance_results ? JSON.parse(r.acceptance_results) : null; } catch { return null; } })(),
    verify_command: r.verify_command || null,
    due_date: r.due_date || null,
    depends_on: (() => { try { return JSON.parse(r.depends_on || '[]'); } catch { return []; } })(),
    agent_role: r.agent_role || null,
    assigned_node_id: r.assigned_node_id || null,
    parent_card_id: r.parent_card_id || null,
    git_branch: r.git_branch || null,
    deploy_command: r.deploy_command || null,
    deploy_targets: (() => { try { return r.deploy_targets ? JSON.parse(r.deploy_targets) : null; } catch { return null; } })(),
    clarify_state: r.clarify_state || 'none',
    clarify_questions: (() => { try { return r.clarify_questions ? JSON.parse(r.clarify_questions) : null; } catch { return null; } })(),
    test_cases: (() => { try { return r.test_cases ? JSON.parse(r.test_cases) : []; } catch { return []; } })(),
    tech_stack_selection: (() => { try { return r.tech_stack_selection ? JSON.parse(r.tech_stack_selection) : null; } catch { return null; } })(),
  };
}

export function listCards(boardId: string, filter?: { archived?: boolean; trash?: boolean }): any[] {
  const localDb = initDb();
  let sql = `
    SELECT c.*,
           r.status as run_status,
           r.agentType as run_agent_type,
           r.currentChats as run_current_chats,
           r.maxChats as run_max_chats,
           r.currentTokens as run_current_tokens,
           r.maxTokens as run_max_tokens,
           r.executor as run_executor,
           r.workingDir as run_working_dir,
           r.planDoc as run_plan_doc
    FROM cards c
    LEFT JOIN runs r ON c.agent_run_id = r.id
    WHERE c.board_id = ?
  `;
  if (filter?.trash) {
    sql += ' AND c.deleted_at IS NOT NULL';
  } else {
    sql += ' AND c.deleted_at IS NULL';
    if (filter?.archived) {
      sql += ' AND c.archived_at IS NOT NULL';
    } else {
      sql += ' AND c.archived_at IS NULL';
    }
  }
  sql += ' ORDER BY c.order_index ASC, c.created_at ASC';

  const rows = localDb.prepare(sql).all(boardId) as any[];
  return rows.map(r => {
    let runBlockedReason: string | null = null;
    if (r.run_status === 'awaiting_approval' && r.agent_run_id) {
      try {
        const blockedLog = localDb.prepare('SELECT message FROM logs WHERE runId = ? AND requiresApproval = 1 AND isApproved = 0 ORDER BY timestamp DESC LIMIT 1').get(r.agent_run_id) as any;
        if (blockedLog) runBlockedReason = blockedLog.message;
      } catch {}
    }
    const effectiveAgentStatus = (r.run_status === 'awaiting_approval')
      ? 'awaiting_approval'
      : (r.run_status === 'interrupted' && r.agent_status === 'running')
      ? 'interrupted'
      : r.agent_status;
    return {
      ...r,
      agent_status: effectiveAgentStatus,
      run_blocked_reason: runBlockedReason,
      tags: parseTags(r.tags),
      acceptance: r.acceptance ? (() => { try { return JSON.parse(r.acceptance); } catch { return null; } })() : null,
      acceptance_results: r.acceptance_results ? (() => { try { return JSON.parse(r.acceptance_results); } catch { return null; } })() : null,
      verify_command: r.verify_command || null,
      due_date: r.due_date || null,
      depends_on: (() => { try { return JSON.parse(r.depends_on || '[]'); } catch { return []; } })(),
      agent_role: r.agent_role || null,
      assigned_node_id: r.assigned_node_id || null,
      parent_card_id: r.parent_card_id || null,
      git_branch: r.git_branch || null,
      deploy_command: r.deploy_command || null,
      deploy_targets: (() => { try { return r.deploy_targets ? JSON.parse(r.deploy_targets) : null; } catch { return null; } })(),
      clarify_state: r.clarify_state || 'none',
      clarify_questions: (() => { try { return r.clarify_questions ? JSON.parse(r.clarify_questions) : null; } catch { return null; } })(),
      test_cases: (() => { try { return r.test_cases ? JSON.parse(r.test_cases) : []; } catch { return []; } })(),
      tech_stack_selection: (() => { try { return r.tech_stack_selection ? JSON.parse(r.tech_stack_selection) : null; } catch { return null; } })(),
      archived_at: r.archived_at || null,
      deleted_at: r.deleted_at || null,
    };
  });
}

export function archiveCard(id: string): void {
  const localDb = initDb();
  const now = new Date().toISOString();
  localDb.prepare('UPDATE cards SET archived_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
}

export function unarchiveCard(id: string): void {
  const localDb = initDb();
  const now = new Date().toISOString();
  localDb.prepare('UPDATE cards SET archived_at = NULL, updated_at = ? WHERE id = ?').run(now, id);
}

export function trashCard(id: string): void {
  const localDb = initDb();
  const now = new Date().toISOString();
  localDb.prepare('UPDATE cards SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
}

export function restoreCard(id: string): void {
  const localDb = initDb();
  const now = new Date().toISOString();
  localDb.prepare('UPDATE cards SET deleted_at = NULL, updated_at = ? WHERE id = ?').run(now, id);
}

export function emptyTrash(boardId: string): void {
  const localDb = initDb();
  const tx = localDb.transaction(() => {
    // Delete checklist items for cards in trash
    localDb.prepare(`
      DELETE FROM card_checklist WHERE card_id IN (
        SELECT id FROM cards WHERE board_id = ? AND deleted_at IS NOT NULL
      )
    `).run(boardId);
    // Delete the cards themselves
    localDb.prepare('DELETE FROM cards WHERE board_id = ? AND deleted_at IS NOT NULL').run(boardId);
  });
  tx();
}

export function updateCard(id: string, patch: {
  title?: string; description?: string; status?: string; priority?: number;
  tags?: string[]; sprint_id?: string | null;
  grid_x?: number; grid_y?: number; grid_w?: number; grid_h?: number;
  agent_run_id?: string | null; agent_status?: string; agent_summary?: string | null;
  source?: string; external_ref?: string | null; external_url?: string | null; acceptance?: string[] | null; acceptance_results?: Array<{ criterion: string; passed: boolean; reason?: string }> | null; verify_command?: string | null;
  due_date?: string | null;
  agent_role?: string | null; assigned_node_id?: string | null;
  parent_card_id?: string | null; git_branch?: string | null; deploy_command?: string | null;
  deploy_targets?: Array<{ node_id: string; working_dir?: string | null; command?: string | null }> | null;
  clarify_state?: 'none' | 'waiting' | null;
  clarify_questions?: string[] | null;
}): void {
  const localDb = initDb();
  const fields: string[] = [];
  const values: any[] = [];
  const simpleString = [
    'title', 'description', 'status', 'agent_status', 'agent_summary', 'sprint_id',
    'agent_run_id', 'source', 'external_ref', 'external_url', 'due_date',
    'agent_role', 'assigned_node_id', 'parent_card_id', 'git_branch', 'deploy_command'
  ];
  const simpleNumber = ['priority', 'grid_x', 'grid_y', 'grid_w', 'grid_h'];
  for (const k of simpleString) {
    if ((patch as any)[k] !== undefined) { fields.push(`${k} = ?`); values.push((patch as any)[k]); }
  }
  for (const k of simpleNumber) {
    if ((patch as any)[k] !== undefined) { fields.push(`${k} = ?`); values.push((patch as any)[k]); }
  }
  if (patch.tags !== undefined) { fields.push('tags = ?'); values.push(JSON.stringify(patch.tags)); }
  if ((patch as any).acceptance !== undefined) {
    const acc = (patch as any).acceptance;
    fields.push('acceptance = ?');
    values.push(Array.isArray(acc) && acc.length ? JSON.stringify(acc) : null);
  }
  if ((patch as any).verify_command !== undefined) {
    fields.push('verify_command = ?');
    values.push((patch as any).verify_command || null);
  }
  if ((patch as any).acceptance_results !== undefined) {
    const ar = (patch as any).acceptance_results;
    fields.push('acceptance_results = ?');
    values.push(Array.isArray(ar) && ar.length ? JSON.stringify(ar) : null);
  }
  if ((patch as any).depends_on !== undefined) {
    const deps = (patch as any).depends_on;
    fields.push('depends_on = ?');
    values.push(Array.isArray(deps) ? JSON.stringify(deps) : (deps || '[]'));
  }
  if ((patch as any).deploy_targets !== undefined) {
    const dt = (patch as any).deploy_targets;
    fields.push('deploy_targets = ?');
    values.push(Array.isArray(dt) && dt.length ? JSON.stringify(dt) : null);
  }
  if ((patch as any).clarify_state !== undefined) {
    fields.push('clarify_state = ?');
    values.push((patch as any).clarify_state || 'none');
  }
  if ((patch as any).clarify_questions !== undefined) {
    const cq = (patch as any).clarify_questions;
    fields.push('clarify_questions = ?');
    values.push(Array.isArray(cq) && cq.length ? JSON.stringify(cq) : null);
  }
  if ((patch as any).test_cases !== undefined) {
    const tc = (patch as any).test_cases;
    fields.push('test_cases = ?');
    values.push(Array.isArray(tc) ? JSON.stringify(tc) : '[]');
  }
  if ((patch as any).tech_stack_selection !== undefined) {
    const tss = (patch as any).tech_stack_selection;
    fields.push('tech_stack_selection = ?');
    values.push(tss ? JSON.stringify(tss) : null);
  }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);
  localDb.prepare(`UPDATE cards SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteCard(id: string): void {
  const localDb = initDb();
  localDb.prepare('DELETE FROM cards WHERE id = ?').run(id);
}

export function bulkUpdateCardsLayout(items: Array<{ id: string; grid_x: number; grid_y: number; grid_w: number; grid_h: number }>): void {
  const localDb = initDb();
  const tx = localDb.transaction((list: typeof items) => {
    const now = new Date().toISOString();
    for (const it of list) {
      localDb.prepare(
        'UPDATE cards SET grid_x = ?, grid_y = ?, grid_w = ?, grid_h = ?, updated_at = ? WHERE id = ?'
      ).run(it.grid_x, it.grid_y, it.grid_w, it.grid_h, now, it.id);
    }
  });
  tx(items);
}

export function checkCardDependencies(cardId: string): {
  blocked: boolean;
  blockingCards: Array<{ id: string; title: string; status: string }>;
} {
  const card = getCard(cardId);
  if (!card) return { blocked: false, blockingCards: [] };
  const depIds: string[] = Array.isArray(card.depends_on) ? card.depends_on : [];
  if (depIds.length === 0) return { blocked: false, blockingCards: [] };

  const localDb = initDb();
  const placeholders = depIds.map(() => '?').join(',');
  const depCards = localDb.prepare(`SELECT id, title, status FROM cards WHERE id IN (${placeholders})`).all(...depIds) as Array<{ id: string; title: string; status: string }>;

  const blockingCards = depCards.filter(c => c.status !== 'done');
  return {
    blocked: blockingCards.length > 0,
    blockingCards,
  };
}

export function bulkUpdateCardsAction(
  boardId: string,
  input: {
    cardIds: string[];
    action: 'move_status' | 'move_sprint' | 'archive' | 'unarchive' | 'trash' | 'delete';
    status?: string;
    sprintId?: string | null;
  }
): { affected: number } {
  if (!input.cardIds || input.cardIds.length === 0) return { affected: 0 };
  const localDb = initDb();
  let affected = 0;

  const tx = localDb.transaction(() => {
    const now = new Date().toISOString();
    const placeholders = input.cardIds.map(() => '?').join(',');

    switch (input.action) {
      case 'move_status':
        if (!input.status) throw new Error('status is required for move_status action');
        localDb.prepare(`UPDATE cards SET status = ?, updated_at = ? WHERE board_id = ? AND id IN (${placeholders})`)
          .run(input.status, now, boardId, ...input.cardIds);
        break;
      case 'move_sprint':
        localDb.prepare(`UPDATE cards SET sprint_id = ?, updated_at = ? WHERE board_id = ? AND id IN (${placeholders})`)
          .run(input.sprintId || null, now, boardId, ...input.cardIds);
        break;
      case 'archive':
        localDb.prepare(`UPDATE cards SET archived_at = ?, updated_at = ? WHERE board_id = ? AND id IN (${placeholders})`)
          .run(now, now, boardId, ...input.cardIds);
        break;
      case 'unarchive':
        localDb.prepare(`UPDATE cards SET archived_at = NULL, updated_at = ? WHERE board_id = ? AND id IN (${placeholders})`)
          .run(now, boardId, ...input.cardIds);
        break;
      case 'trash':
        localDb.prepare(`UPDATE cards SET deleted_at = ?, updated_at = ? WHERE board_id = ? AND id IN (${placeholders})`)
          .run(now, now, boardId, ...input.cardIds);
        break;
      case 'delete':
        localDb.prepare(`DELETE FROM card_checklist WHERE card_id IN (${placeholders})`).run(...input.cardIds);
        localDb.prepare(`DELETE FROM cards WHERE board_id = ? AND id IN (${placeholders})`).run(boardId, ...input.cardIds);
        break;
      default:
        throw new Error(`Unsupported bulk action: ${input.action}`);
    }
    affected = input.cardIds.length;
  });

  tx();
  return { affected };
}

// ─── Sprints ─────────────────────────────────────────────────────────────

export function createSprint(input: {
  id?: string; board_id: string; title?: string;
  start_date?: string; end_date?: string; goal?: string;
  status?: string; sort_index?: number;
}): string {
  const localDb = initDb();
  const id = input.id || makeId('spr');
  const now = new Date().toISOString();
  const maxIdx = localDb.prepare('SELECT COALESCE(MAX(sort_index), -1) as m FROM sprints WHERE board_id = ?').get(input.board_id) as { m: number };
  localDb.prepare(
    `INSERT INTO sprints (id, board_id, title, start_date, end_date, goal, status, sort_index, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, input.board_id, input.title || null, input.start_date || null, input.end_date || null, input.goal || null, input.status || 'planned', input.sort_index ?? (maxIdx.m + 1), now, now);
  return id;
}

export function listSprints(board_id: string): any[] {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM sprints WHERE board_id = ? ORDER BY sort_index ASC, created_at ASC').all(board_id);
}

export function getSprint(id: string): any {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM sprints WHERE id = ?').get(id) || null;
}

export function updateSprint(id: string, patch: { title?: string; start_date?: string; end_date?: string; goal?: string; status?: string; sort_index?: number }): void {
  const localDb = initDb();
  const fields: string[] = [];
  const values: any[] = [];
  const stringKeys = ['title', 'start_date', 'end_date', 'goal', 'status'];
  for (const k of stringKeys) {
    if ((patch as any)[k] !== undefined) { fields.push(`${k} = ?`); values.push((patch as any)[k]); }
  }
  if (patch.sort_index !== undefined) { fields.push('sort_index = ?'); values.push(patch.sort_index); }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);
  localDb.prepare(`UPDATE sprints SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteSprint(id: string): void {
  const localDb = initDb();
  const tx = localDb.transaction(() => {
    // Null out cards.sprint_id first (since FK is SET NULL by spec, but we don't have it declared)
    localDb.prepare('UPDATE cards SET sprint_id = NULL, updated_at = ? WHERE sprint_id = ?').run(new Date().toISOString(), id);
    localDb.prepare('DELETE FROM sprints WHERE id = ?').run(id);
  });
  tx();
}

/**
 * Atomically replaces a card's checklist items and updates its plan/acceptance/status metadata.
 * Wrapped in a single database transaction to prevent lost checklists during crash/restart.
 */
export function replaceChecklistAndDecompose(input: {
  cardId: string;
  todos: string[];
  acceptance?: string[];
  verifyCommand?: string | null;
  newStatus?: string;
  description?: string;
}): void {
  const localDb = initDb();
  const tx = localDb.transaction(() => {
    // 1. Delete existing checklist items for this card
    localDb.prepare('DELETE FROM card_checklist WHERE card_id = ?').run(input.cardId);

    // 2. Insert new checklist items
    const now = new Date().toISOString();
    const insertStmt = localDb.prepare(`
      INSERT INTO card_checklist (id, card_id, title, done, sort_index, created_at, updated_at)
      VALUES (?, ?, ?, 0, ?, ?, ?)
    `);
    for (let i = 0; i < input.todos.length; i++) {
      const id = makeId('chk');
      insertStmt.run(id, input.cardId, input.todos[i], i, now, now);
    }

    // 3. Update card metadata
    const fields: string[] = ['updated_at = ?'];
    const values: any[] = [now];
    if (input.acceptance) {
      fields.push('acceptance = ?');
      values.push(JSON.stringify(input.acceptance));
    }
    if (input.verifyCommand !== undefined) {
      fields.push('verify_command = ?');
      values.push(input.verifyCommand);
    }
    if (input.newStatus) {
      fields.push('status = ?');
      values.push(input.newStatus);
    }
    if (input.description !== undefined) {
      fields.push('description = ?');
      values.push(input.description);
    }
    values.push(input.cardId);
    localDb.prepare(`UPDATE cards SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  });
  tx();
}

export function activateSprint(id: string): void {
  const localDb = initDb();
  const sprint = getSprint(id);
  if (!sprint) throw new Error('sprint not found');
  const now = new Date().toISOString();
  const tx = localDb.transaction(() => {
    localDb.prepare('UPDATE sprints SET status = ?, updated_at = ? WHERE board_id = ? AND id != ? AND status != ?')
      .run('planned', now, sprint.board_id, id, 'completed');
    localDb.prepare('UPDATE sprints SET status = ?, updated_at = ? WHERE id = ?')
      .run('active', now, id);
  });
  tx();
}

export function completeSprint(id: string): void {
  updateSprint(id, { status: 'completed' });
}

export function getBoardStats(board_id: string): any {
  const localDb = initDb();
  const statusRows = localDb.prepare(
    'SELECT status, COUNT(*) as count FROM cards WHERE board_id = ? AND deleted_at IS NULL GROUP BY status'
  ).all(board_id) as any[];
  const byStatus: Record<string, number> = { backlog: 0, todo: 0, in_progress: 0, review: 0, done: 0 };
  for (const r of statusRows) byStatus[r.status] = r.count;

  // Calculate Average Cycle Time (from created_at to updated_at when status='done')
  const doneCards = localDb.prepare(`
    SELECT created_at, updated_at FROM cards
    WHERE board_id = ? AND status = 'done' AND deleted_at IS NULL
  `).all(board_id) as Array<{ created_at: string; updated_at: string }>;

  let totalCycleHours = 0;
  for (const c of doneCards) {
    const diff = Math.max(0, new Date(c.updated_at).getTime() - new Date(c.created_at).getTime());
    totalCycleHours += diff / 3600000;
  }
  const avgCycleTimeHours = doneCards.length > 0 ? Math.round((totalCycleHours / doneCards.length) * 10) / 10 : 0;

  // 7-day throughput (done cards updated within last 7 days)
  const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const throughputRow = localDb.prepare(`
    SELECT COUNT(*) as c FROM cards
    WHERE board_id = ? AND status = 'done' AND updated_at >= ? AND deleted_at IS NULL
  `).get(board_id, sevenDaysAgo) as { c: number };
  const throughputPast7Days = throughputRow?.c || 0;

  // Blocked cards count
  const nonDoneCards = listCards(board_id);
  let blockedCardsCount = 0;
  for (const c of nonDoneCards) {
    if (c.status !== 'done' && checkCardDependencies(c.id).blocked) {
      blockedCardsCount++;
    }
  }

  // Acceptance pass rate
  const accHistory = localDb.prepare(`
    SELECT passed FROM card_acceptance_history WHERE card_id IN (
      SELECT id FROM cards WHERE board_id = ?
    )
  `).all(board_id) as Array<{ passed: number }>;
  const passedCount = accHistory.filter(h => !!h.passed).length;
  const acceptancePassRate = accHistory.length > 0 ? Math.round((passedCount / accHistory.length) * 100) : 100;

  const sprints = listSprints(board_id);
  const sprintStats = sprints.map((s: any) => {
    const total = (localDb.prepare('SELECT COUNT(*) as c FROM cards WHERE sprint_id = ? AND deleted_at IS NULL').get(s.id) as any).c;
    const done = (localDb.prepare('SELECT COUNT(*) as c FROM cards WHERE sprint_id = ? AND status = ? AND deleted_at IS NULL').get(s.id, 'done') as any).c;
    const progress = total === 0 ? 0 : done / total;
    const remaining_days = s.end_date ? Math.max(0, Math.ceil((new Date(s.end_date).getTime() - Date.now()) / 86400000)) : null;
    return { ...s, total, done, progress, remaining_days };
  });

  return {
    byStatus,
    sprints: sprintStats,
    metrics: {
      avgCycleTimeHours,
      throughputPast7Days,
      blockedCardsCount,
      acceptancePassRate,
      totalCompleted: doneCards.length,
    },
  };
}

// ─── Card Checklist ─────────────────────────────────────────────────────

export function createChecklistItem(input: { id?: string; card_id: string; title: string; done?: number; sort_index?: number }): string {
  const localDb = initDb();
  const id = input.id || makeId('chk');
  const now = new Date().toISOString();
  const maxIdx = localDb.prepare('SELECT COALESCE(MAX(sort_index), -1) as m FROM card_checklist WHERE card_id = ?').get(input.card_id) as { m: number };
  localDb.prepare(
    `INSERT INTO card_checklist (id, card_id, title, done, sort_index, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, input.card_id, input.title, input.done ?? 0, input.sort_index ?? (maxIdx.m + 1), now, now);
  return id;
}

export function listChecklistItems(card_id: string): any[] {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM card_checklist WHERE card_id = ? ORDER BY sort_index ASC, created_at ASC').all(card_id);
}

export function getChecklistItem(id: string): any {
  const localDb = initDb();
  return localDb.prepare('SELECT * FROM card_checklist WHERE id = ?').get(id) || null;
}

export function updateChecklistItem(id: string, patch: { title?: string; done?: number; sort_index?: number }): void {
  const localDb = initDb();
  const fields: string[] = [];
  const values: any[] = [];
  if (patch.title !== undefined) { fields.push('title = ?'); values.push(patch.title); }
  if (patch.done !== undefined) { fields.push('done = ?'); values.push(patch.done ? 1 : 0); }
  if (patch.sort_index !== undefined) { fields.push('sort_index = ?'); values.push(patch.sort_index); }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);
  localDb.prepare(`UPDATE card_checklist SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteChecklistItem(id: string): void {
  const localDb = initDb();
  localDb.prepare('DELETE FROM card_checklist WHERE id = ?').run(id);
}

// ─── Card Agent ─────────────────────────────────────────────────────────

export function updateCardAgent(id: string, patch: { agent_run_id?: string | null; agent_status?: string; agent_summary?: string | null }): void {
  updateCard(id, patch);
}

// ─── Task Sources (external connectors) ─────────────────────────────────

export interface TaskSourceRow {
  id: string;
  board_id: string;
  name: string;
  type: 'cli' | 'local';
  config: any;          // parsed connector config
  auto_import: number;
  poll_interval_sec: number;
  last_sync_at: string | null;
  last_sync_status: string | null;
  active: number;
  created_at: string;
}

export function createTaskSource(input: {
  id?: string; board_id: string; name: string; type: 'cli' | 'local';
  config?: any; auto_import?: boolean; poll_interval_sec?: number;
}): string {
  const localDb = initDb();
  const id = input.id || makeId('src');
  localDb.prepare(`
    INSERT INTO task_sources (id, board_id, name, type, config, auto_import, poll_interval_sec, active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    id, input.board_id, input.name, input.type,
    JSON.stringify(input.config || {}),
    input.auto_import ? 1 : 0,
    input.poll_interval_sec || 300,
    new Date().toISOString()
  );
  return id;
}

export function listTaskSources(boardId?: string): TaskSourceRow[] {
  const localDb = initDb();
  const rows = (boardId
    ? localDb.prepare('SELECT * FROM task_sources WHERE board_id = ? ORDER BY created_at ASC').all(boardId)
    : localDb.prepare('SELECT * FROM task_sources ORDER BY created_at ASC').all()) as any[];
  return rows.map(r => ({
    ...r,
    config: (() => { try { return JSON.parse(r.config); } catch { return {}; } })(),
  }));
}

export function getTaskSource(id: string): TaskSourceRow | undefined {
  const localDb = initDb();
  const r = localDb.prepare('SELECT * FROM task_sources WHERE id = ?').get(id) as any;
  if (!r) return undefined;
  try { r.config = JSON.parse(r.config); } catch { r.config = {}; }
  return r;
}

export function updateTaskSource(id: string, patch: Partial<{
  name: string; type: 'cli' | 'local'; config: any;
  auto_import: boolean; poll_interval_sec: number; active: boolean;
}>): void {
  const localDb = initDb();
  const fields: string[] = [];
  const values: any[] = [];
  if (patch.name !== undefined) { fields.push('name = ?'); values.push(patch.name); }
  if (patch.type !== undefined) { fields.push('type = ?'); values.push(patch.type); }
  if (patch.config !== undefined) { fields.push('config = ?'); values.push(JSON.stringify(patch.config)); }
  if (patch.auto_import !== undefined) { fields.push('auto_import = ?'); values.push(patch.auto_import ? 1 : 0); }
  if (patch.poll_interval_sec !== undefined) { fields.push('poll_interval_sec = ?'); values.push(patch.poll_interval_sec); }
  if (patch.active !== undefined) { fields.push('active = ?'); values.push(patch.active ? 1 : 0); }
  if (fields.length === 0) return;
  values.push(id);
  localDb.prepare(`UPDATE task_sources SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function markTaskSourceSynced(id: string, status: string): void {
  const localDb = initDb();
  localDb.prepare('UPDATE task_sources SET last_sync_at = ?, last_sync_status = ? WHERE id = ?')
    .run(new Date().toISOString(), status.slice(0, 200), id);
}

export function deleteTaskSource(id: string): void {
  const localDb = initDb();
  localDb.prepare('DELETE FROM task_sources WHERE id = ?').run(id);
}

// ─── Card Comments ──────────────────────────────────────────────────────────

export function addCardComment(
  cardId: string,
  author: string,
  content: string,
  source: string = 'local'
): CardComment {
  const localDb = initDb();
  const id = makeId('cmt');
  const now = new Date().toISOString();
  localDb.prepare(`
    INSERT INTO card_comments (id, card_id, author, content, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, cardId, author, content, source, now);

  return { id, card_id: cardId, author, content, source, created_at: now };
}

export function listCardComments(cardId: string): CardComment[] {
  const localDb = initDb();
  return localDb.prepare(`
    SELECT id, card_id, author, content, source, created_at
    FROM card_comments
    WHERE card_id = ?
    ORDER BY created_at ASC
  `).all(cardId) as CardComment[];
}

export function deleteCardComment(id: string): void {
  const localDb = initDb();
  localDb.prepare('DELETE FROM card_comments WHERE id = ?').run(id);
}

// ─── Board Export & Import ──────────────────────────────────────────────────

export interface BoardExportData {
  version: number;
  exportedAt: string;
  board: any;
  sprints: any[];
  cards: any[];
  checklists: any[];
}

export function exportBoardData(boardId: string): BoardExportData | null {
  const localDb = initDb();
  const board = localDb.prepare('SELECT * FROM boards WHERE id = ?').get(boardId) as any;
  if (!board) return null;

  const sprints = localDb.prepare('SELECT * FROM sprints WHERE board_id = ? ORDER BY sort_index ASC, created_at ASC').all(boardId) as any[];
  const cards = localDb.prepare('SELECT * FROM cards WHERE board_id = ? ORDER BY order_index ASC, created_at ASC').all(boardId) as any[];
  const cardIds = cards.map(c => c.id);

  let checklists: any[] = [];
  if (cardIds.length > 0) {
    const placeholders = cardIds.map(() => '?').join(',');
    checklists = localDb.prepare(`SELECT * FROM card_checklist WHERE card_id IN (${placeholders}) ORDER BY sort_index ASC`).all(...cardIds) as any[];
  }

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    board,
    sprints,
    cards,
    checklists,
  };
}

export function importBoardData(
  payload: Partial<BoardExportData>,
  overrideTitle?: string
): { boardId: string; cardsCount: number; sprintsCount: number } {
  if (!payload || !payload.board) {
    throw new Error('Invalid board export payload: missing board definition');
  }

  const localDb = initDb();
  const newBoardId = makeId('board');
  let cardsCount = 0;
  let sprintsCount = 0;

  const tx = localDb.transaction(() => {
    const now = new Date().toISOString();
    const boardTitle = overrideTitle || payload.board.title || 'Imported Board';

    const maxIdx = localDb.prepare('SELECT COALESCE(MAX(sort_index), -1) as m FROM boards').get() as { m: number };

    // 1. Insert new board
    localDb.prepare(`
      INSERT INTO boards (id, title, description, agent_type, working_dir, layout_mode, sort_index, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      newBoardId,
      boardTitle,
      payload.board.description || null,
      payload.board.agent_type || 'claude-developer',
      payload.board.working_dir || null,
      payload.board.layout_mode || 'free',
      maxIdx.m + 1,
      now,
      now
    );

    // 2. Map old sprints to new sprints
    const sprintIdMap = new Map<string, string>();
    const sprints = Array.isArray(payload.sprints) ? payload.sprints : [];
    const insertSprintStmt = localDb.prepare(`
      INSERT INTO sprints (id, board_id, title, start_date, end_date, goal, status, sort_index, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const sp of sprints) {
      const newSpId = makeId('sp');
      sprintIdMap.set(sp.id, newSpId);
      insertSprintStmt.run(
        newSpId,
        newBoardId,
        sp.title,
        sp.start_date || null,
        sp.end_date || null,
        sp.goal || null,
        sp.status || 'planned',
        sp.sort_index ?? 0,
        now,
        now
      );
      sprintsCount++;
    }

    // 3. Map old cards to new cards
    const cardIdMap = new Map<string, string>();
    const cards = Array.isArray(payload.cards) ? payload.cards : [];
    const insertCardStmt = localDb.prepare(`
      INSERT INTO cards (
        id, board_id, sprint_id, title, description, status, priority, tags,
        grid_x, grid_y, grid_w, grid_h, agent_run_id, agent_status, agent_summary,
        source, external_ref, external_url, acceptance, acceptance_results, verify_command,
        due_date, order_index, archived_at, deleted_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'idle', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const c of cards) {
      const newCardId = makeId('card');
      cardIdMap.set(c.id, newCardId);
      const newSprintId = c.sprint_id ? (sprintIdMap.get(c.sprint_id) || null) : null;
      insertCardStmt.run(
        newCardId,
        newBoardId,
        newSprintId,
        c.title,
        c.description || null,
        c.status || 'backlog',
        c.priority ?? 0,
        typeof c.tags === 'string' ? c.tags : JSON.stringify(c.tags || []),
        c.grid_x ?? 0,
        c.grid_y ?? 0,
        c.grid_w ?? 4,
        c.grid_h ?? 2,
        c.source || 'local',
        c.external_ref || null,
        c.external_url || null,
        typeof c.acceptance === 'string' ? c.acceptance : (Array.isArray(c.acceptance) ? JSON.stringify(c.acceptance) : null),
        typeof c.acceptance_results === 'string' ? c.acceptance_results : (Array.isArray(c.acceptance_results) ? JSON.stringify(c.acceptance_results) : null),
        c.verify_command || null,
        c.due_date || null,
        c.order_index ?? 0,
        c.archived_at || null,
        c.deleted_at || null,
        now,
        now
      );
      cardsCount++;
    }

    // 4. Insert checklists
    const checklists = Array.isArray(payload.checklists) ? payload.checklists : [];
    const insertChkStmt = localDb.prepare(`
      INSERT INTO card_checklist (id, card_id, title, done, sort_index, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    for (const chk of checklists) {
      const newCardId = cardIdMap.get(chk.card_id);
      if (newCardId) {
        insertChkStmt.run(
          makeId('chk'),
          newCardId,
          chk.title,
          chk.done ? 1 : 0,
          chk.sort_index ?? 0,
          now,
          now
        );
      }
    }
  });

  tx();
  return { boardId: newBoardId, cardsCount, sprintsCount };
}

// ─── Card Acceptance History ────────────────────────────────────────────────

export interface AcceptanceHistoryRecord {
  id: string;
  card_id: string;
  run_id?: string | null;
  round: number;
  passed: boolean;
  summary: string;
  failed_criteria: string[];
  results: any[];
  created_at: string;
}

export function recordAcceptanceHistory(input: {
  cardId: string;
  runId?: string | null;
  passed: boolean;
  summary: string;
  failedCriteria?: string[];
  results?: any[];
}): AcceptanceHistoryRecord {
  const localDb = initDb();
  const id = makeId('acc');
  const now = new Date().toISOString();

  // Determine next round index for this card
  const row = localDb.prepare('SELECT COALESCE(MAX(round), 0) as m FROM card_acceptance_history WHERE card_id = ?').get(input.cardId) as { m: number };
  const round = row.m + 1;

  localDb.prepare(`
    INSERT INTO card_acceptance_history (id, card_id, run_id, round, passed, summary, failed_criteria, results, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.cardId,
    input.runId || null,
    round,
    input.passed ? 1 : 0,
    input.summary || '',
    JSON.stringify(input.failedCriteria || []),
    JSON.stringify(input.results || []),
    now
  );

  return {
    id,
    card_id: input.cardId,
    run_id: input.runId || null,
    round,
    passed: input.passed,
    summary: input.summary,
    failed_criteria: input.failedCriteria || [],
    results: input.results || [],
    created_at: now,
  };
}

export function listAcceptanceHistory(cardId: string): AcceptanceHistoryRecord[] {
  const localDb = initDb();
  const rows = localDb.prepare(`
    SELECT * FROM card_acceptance_history WHERE card_id = ? ORDER BY round ASC, created_at ASC
  `).all(cardId) as any[];

  return rows.map(r => ({
    id: r.id,
    card_id: r.card_id,
    run_id: r.run_id,
    round: r.round,
    passed: !!r.passed,
    summary: r.summary,
    failed_criteria: (() => { try { return JSON.parse(r.failed_criteria); } catch { return []; } })(),
    results: (() => { try { return JSON.parse(r.results); } catch { return []; } })(),
    created_at: r.created_at,
  }));
}

// ─── Distributed Agent Fleet Nodes (Super-Agent Registry) ──────────────────

function parseAgentNodeRow(r: any): AgentNode {
  let roles: AgentRole[] = [];
  try {
    const parsed = JSON.parse(r.roles || '[]');
    if (Array.isArray(parsed)) roles = parsed;
  } catch { /* ignore */ }
  return {
    id: r.id,
    name: r.name,
    transport: (r.transport === 'ssh' ? 'ssh' : 'local') as AgentNodeTransport,
    host: r.host || null,
    ssh_port: Number(r.ssh_port) || 22,
    ssh_options: r.ssh_options || null,
    remote_working_dir: r.remote_working_dir || null,
    executor: r.executor || 'claude',
    command_override: r.command_override || null,
    roles,
    capabilities_desc: r.capabilities_desc || null,
    max_concurrency: Math.max(1, Number(r.max_concurrency) || 1),
    daily_max_runs: Math.max(0, Number(r.daily_max_runs) || 0),
    daily_max_tokens: Math.max(0, Number(r.daily_max_tokens) || 0),
    daily_max_cost_usd: Math.max(0, Number(r.daily_max_cost_usd) || 0),
    used_runs_today: Math.max(0, Number(r.used_runs_today) || 0),
    used_tokens_today: Math.max(0, Number(r.used_tokens_today) || 0),
    used_cost_usd_today: Math.max(0, Number(r.used_cost_usd_today) || 0),
    quota_reset_date: r.quota_reset_date || null,
    status: (r.status || 'online') as AgentNodeStatus,
    last_heartbeat_at: r.last_heartbeat_at || null,
    last_error: r.last_error || null,
    total_completed: Math.max(0, Number(r.total_completed) || 0),
    total_failed: Math.max(0, Number(r.total_failed) || 0),
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/** Auto-reset daily counters when calendar date has rolled over */
export function ensureAgentNodesDailyReset(): void {
  const localDb = initDb();
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  localDb.prepare(`
    UPDATE agent_nodes
    SET used_runs_today = 0,
        used_tokens_today = 0,
        used_cost_usd_today = 0,
        quota_reset_date = ?,
        status = CASE WHEN status = 'quota_exhausted' THEN 'online' ELSE status END,
        updated_at = ?
    WHERE quota_reset_date IS NULL OR quota_reset_date != ?
  `).run(today, now, today);
}

export function listAgentNodes(): AgentNode[] {
  ensureAgentNodesDailyReset();
  const localDb = initDb();
  const rows = localDb.prepare('SELECT * FROM agent_nodes ORDER BY created_at ASC').all() as any[];
  return rows.map(parseAgentNodeRow);
}

export function getAgentNode(id: string): AgentNode | undefined {
  if (!id) return undefined;
  ensureAgentNodesDailyReset();
  const localDb = initDb();
  const r = localDb.prepare('SELECT * FROM agent_nodes WHERE id = ?').get(id) as any;
  return r ? parseAgentNodeRow(r) : undefined;
}

export function createAgentNode(input: Partial<AgentNode> & { name: string }): AgentNode {
  const localDb = initDb();
  const id = (input.id && /^[a-z0-9][a-z0-9_-]{0,48}$/i.test(input.id.trim()))
    ? input.id.trim().toLowerCase()
    : makeId('node');
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  localDb.prepare(`
    INSERT INTO agent_nodes (
      id, name, transport, host, ssh_port, ssh_options, remote_working_dir,
      executor, command_override, roles, capabilities_desc, max_concurrency,
      daily_max_runs, daily_max_tokens, daily_max_cost_usd,
      used_runs_today, used_tokens_today, used_cost_usd_today, quota_reset_date,
      status, last_heartbeat_at, last_error, total_completed, total_failed,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, 0, 0, ?, ?)
  `).run(
    id,
    input.name.trim(),
    input.transport === 'ssh' ? 'ssh' : 'local',
    input.host?.trim() || null,
    Number(input.ssh_port) || 22,
    input.ssh_options?.trim() || null,
    input.remote_working_dir?.trim() || null,
    input.executor?.trim() || 'claude',
    input.command_override?.trim() || null,
    JSON.stringify(Array.isArray(input.roles) ? input.roles : ['general']),
    input.capabilities_desc?.trim() || null,
    Math.max(1, Number(input.max_concurrency) || 1),
    Math.max(0, Number(input.daily_max_runs) || 0),
    Math.max(0, Number(input.daily_max_tokens) || 0),
    Math.max(0, Number(input.daily_max_cost_usd) || 0),
    today,
    input.status || 'online',
    input.last_heartbeat_at || null,
    input.last_error || null,
    now,
    now
  );
  return getAgentNode(id)!;
}

export function updateAgentNode(id: string, patch: Partial<AgentNode>): AgentNode | undefined {
  const localDb = initDb();
  const fields: string[] = [];
  const values: any[] = [];
  const stringKeys = [
    'name', 'transport', 'host', 'ssh_options', 'remote_working_dir',
    'executor', 'command_override', 'capabilities_desc', 'quota_reset_date',
    'status', 'last_heartbeat_at', 'last_error'
  ];
  const numberKeys = [
    'ssh_port', 'max_concurrency', 'daily_max_runs', 'daily_max_tokens',
    'daily_max_cost_usd', 'used_runs_today', 'used_tokens_today', 'used_cost_usd_today',
    'total_completed', 'total_failed'
  ];
  for (const k of stringKeys) {
    if ((patch as any)[k] !== undefined) { fields.push(`${k} = ?`); values.push((patch as any)[k]); }
  }
  for (const k of numberKeys) {
    if ((patch as any)[k] !== undefined) { fields.push(`${k} = ?`); values.push((patch as any)[k]); }
  }
  if (patch.roles !== undefined) {
    fields.push('roles = ?');
    values.push(JSON.stringify(Array.isArray(patch.roles) ? patch.roles : []));
  }
  if (fields.length === 0) return getAgentNode(id);
  fields.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);
  localDb.prepare(`UPDATE agent_nodes SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  return getAgentNode(id);
}

export function deleteAgentNode(id: string): void {
  const localDb = initDb();
  localDb.prepare('DELETE FROM agent_nodes WHERE id = ?').run(id);
}

export function resetAgentNodeDailyQuota(id: string): AgentNode | undefined {
  const localDb = initDb();
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  localDb.prepare(`
    UPDATE agent_nodes
    SET used_runs_today = 0,
        used_tokens_today = 0,
        used_cost_usd_today = 0,
        quota_reset_date = ?,
        status = CASE WHEN status = 'quota_exhausted' THEN 'online' ELSE status END,
        updated_at = ?
    WHERE id = ?
  `).run(today, now, id);
  return getAgentNode(id);
}

export function recordAgentNodeUsage(id: string, delta: {
  runs?: number;
  tokens?: number;
  costUsd?: number;
  success?: boolean;
}): AgentNode | undefined {
  const node = getAgentNode(id);
  if (!node) return undefined;
  const newRuns = node.used_runs_today + (delta.runs ?? 0);
  const newTokens = node.used_tokens_today + (delta.tokens ?? 0);
  const newCost = Number((node.used_cost_usd_today + (delta.costUsd ?? 0)).toFixed(4));
  const totalCompleted = node.total_completed + (delta.success === true ? 1 : 0);
  const totalFailed = node.total_failed + (delta.success === false ? 1 : 0);

  const runExceeded = node.daily_max_runs > 0 && newRuns >= node.daily_max_runs;
  const tokenExceeded = node.daily_max_tokens > 0 && newTokens >= node.daily_max_tokens;
  const costExceeded = node.daily_max_cost_usd > 0 && newCost >= node.daily_max_cost_usd;

  const nextStatus: AgentNodeStatus = (runExceeded || tokenExceeded || costExceeded)
    ? 'quota_exhausted'
    : (node.status === 'quota_exhausted' ? 'online' : node.status);

  return updateAgentNode(id, {
    used_runs_today: newRuns,
    used_tokens_today: newTokens,
    used_cost_usd_today: newCost,
    total_completed: totalCompleted,
    total_failed: totalFailed,
    status: nextStatus,
    last_heartbeat_at: new Date().toISOString(),
  });
}

