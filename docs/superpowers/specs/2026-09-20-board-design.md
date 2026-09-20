# 工作看板（Board Workspace）设计方案

> 日期：2026-09-20
> 状态：设计完成，待实施
> 路径：作为现有 App 的新顶级 TAB 加入

## 1. 背景与目标

当前系统已有三个 Agent 面板（Claude Developer / Task Automation / Story Workflow）、控制台、知识库、项目管理等模块，但缺少一个**以"项目"为维度组织日常待办**的统一界面。用户需要：

- 在多个项目（TAB）之间切换
- 每个项目选用一个 Agent（三选一）
- 在自由画布上摆放待办卡片，拖动调整位置/大小
- 卡片可手动创建，也可从 Agent 执行结果生成
- 卡片可一键发送给 Agent（主要是开发助手）执行，结果回写
- 按 Sprint 时间盒组织工作，看时间线与进度

## 2. 方案选型

对比了三种方案：

| 方案 | 布局 | 优点 | 缺点 |
|---|---|---|---|
| A 经典 Kanban | 按状态分四列 | 直觉、简单 | 不够灵活 |
| **B 自由画布** ✅ | react-grid-layout | 像白板/Miro，完全自由 | 进度呈现需侧栏辅助 |
| C 多视图 | Kanban + Timeline + List | 全面 | 工程量大 |

**选择方案 B**：自由画布 + Sprint 侧栏。后续如需 Kanban/Timeline 视图，可基于同一数据模型扩展。

## 3. 关键决策记录

| 决策点 | 选择 |
|---|---|
| 数据存储 | 复用现有 SQLite，新增表 |
| 卡片本质 | 混合型：既是任务也是产物载体 |
| Sprint 语义 | 时间盒（有起止日期） |
| 卡片→Agent | 一键拉起 run，结果回写到卡片 |
| 入口形式 | App 内新增顶级 TAB |
| Agent 绑定粒度 | TAB 级别 |
| 布局 | 自由画布（react-grid-layout） |

## 4. 数据模型

### 4.1 新表

```sql
-- 项目 TAB
CREATE TABLE boards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  agent_type TEXT NOT NULL,          -- 'claude-developer' | 'task-automation' | 'story'
  layout_mode TEXT DEFAULT 'free',   -- 预留扩展
  sort_index INTEGER,
  created_at TEXT,
  updated_at TEXT
);

-- Sprint（时间盒）
CREATE TABLE sprints (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  title TEXT,                        -- 'Sprint 1'
  start_date TEXT,                   -- ISO date
  end_date TEXT,
  goal TEXT,
  status TEXT DEFAULT 'planned',     -- planned | active | completed
  sort_index INTEGER,
  created_at TEXT,
  FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
);

-- 卡片（混合型：任务+产物）
CREATE TABLE cards (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  sprint_id TEXT,                    -- 可空（Backlog）
  title TEXT NOT NULL,
  description TEXT,                  -- Markdown
  status TEXT DEFAULT 'backlog',     -- backlog | todo | in_progress | review | done
  priority INTEGER DEFAULT 0,        -- 0=none,1=low,2=medium,3=high,4=urgent
  tags TEXT,                         -- JSON array
  -- 自由画布定位（react-grid-layout 格式）
  grid_x INTEGER,
  grid_y INTEGER,
  grid_w INTEGER DEFAULT 4,          -- 宽度（1-12 列）
  grid_h INTEGER DEFAULT 2,
  -- Agent 关联
  agent_run_id TEXT,                 -- 执行后回写的 runId
  agent_status TEXT DEFAULT 'idle',  -- idle | running | completed | failed
  agent_summary TEXT,
  -- 排序/时间
  order_index INTEGER,
  created_at TEXT,
  updated_at TEXT,
  FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
  FOREIGN KEY (sprint_id) REFERENCES sprints(id) ON DELETE SET NULL
);

-- 卡片子任务/检查项
CREATE TABLE card_checklist (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  title TEXT,
  done INTEGER DEFAULT 0,
  sort_index INTEGER,
  FOREIGN KEY (card_id) REFERENCES cards(id) ON DELETE CASCADE
);
```

### 4.2 与现有表关系

- `cards.agent_run_id` → `agent_runs.id`（现有表）
- 复用现有 `AgentRun` / `AgentLog` 链路，不需要新增 Agent 类型
- 复用现有 SSE `/api/runs/:id/stream`

### 4.3 迁移策略

在 `src/db/sqlite.ts` 的 `initDb()` 中追加 `CREATE TABLE IF NOT EXISTS` 语句。无破坏性变更，老数据无影响。

## 5. API 设计

### 5.1 Boards（TAB）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/boards` | 列出所有项目（按 sort_index） |
| POST | `/api/boards` | 创建项目 `{ title, agent_type, description? }` |
| PATCH | `/api/boards/:id` | 更新标题/agent/描述 |
| DELETE | `/api/boards/:id` | 级联删除 cards + sprints |
| POST | `/api/boards/reorder` | `{ ids: [...] }` 整体重排 TAB |

### 5.2 Sprints

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/boards/:boardId/sprints` | 列出项目 Sprint |
| POST | `/api/boards/:boardId/sprints` | 创建 |
| PATCH | `/api/boards/:boardId/sprints/:id` | 更新（日期/目标/状态） |
| DELETE | `/api/boards/:boardId/sprints/:id` | 删除 |
| POST | `/api/boards/:boardId/sprints/:id/activate` | 设为 active（同项目其他自动 planned） |
| POST | `/api/boards/:boardId/sprints/:id/complete` | 设为 completed |

### 5.3 Cards

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/boards/:boardId/cards` | 列出项目卡片 |
| POST | `/api/boards/:boardId/cards` | 创建 |
| PATCH | `/api/boards/:boardId/cards/:id` | 更新（含 grid 位置/状态/sprint 归属） |
| DELETE | `/api/boards/:boardId/cards/:id` | 删除 |
| POST | `/api/boards/:boardId/cards/bulk-move` | 批量改 sprint/位置 |
| **POST** | `/api/boards/:boardId/cards/:id/dispatch` | **一键拉起 Agent** |

### 5.4 Checklist

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/cards/:cardId/checklist` | 添加子项 |
| PATCH | `/api/cards/:cardId/checklist/:itemId` | 更新/勾选 |
| DELETE | `/api/cards/:cardId/checklist/:itemId` | 删除 |

### 5.5 进度统计

`GET /api/boards/:boardId/stats` 返回：
- 各 status 计数
- 每个 Sprint 的进度（已完成/总数）、剩余天数
- 燃尽数据（按日统计已完成数）

### 5.6 dispatch 接口语义

`POST /cards/:id/dispatch` 行为：

1. 读 card + board.agent_type
2. `targetGoal = ${card.title}\n\n${card.description}`
3. 调 `createRun({ agentType, targetGoal, ... })`
4. `UPDATE cards SET agent_run_id=?, agent_status='running'`
5. 返回 `{ runId }`
6. 前端订阅该 runId 的 SSE，实时更新状态
7. run 结束时回写 `agent_summary`（取最后一条 result log 的前 200 字）

## 6. 组件结构

```
src/components/board/
├── BoardWorkspace.tsx        -- 顶层容器
├── BoardTabs.tsx             -- 横向 TAB 栏
├── BoardCanvas.tsx           -- react-grid-layout 画布
├── BoardCard.tsx             -- 单张卡片
├── CardDetailModal.tsx       -- 卡片详情 Modal
├── SprintSidebar.tsx         -- Sprint 侧栏
├── SprintTimeline.tsx        -- 甘特式时间线（迭代 4）
├── BoardToolbar.tsx          -- 工具栏
├── AgentStatusChip.tsx       -- Agent 状态徽标
└── hooks/
    ├── useBoards.ts
    ├── useCards.ts
    ├── useSprints.ts
    └── useCardDispatch.ts
```

### 6.1 顶层布局

```
┌─────────────────────────────────────────────────────────────┐
│  [项目 1] [项目 2] [项目 3] [+]  ← BoardTabs                │
├───────────────────────────────────────────────┬─────────────┤
│  🔍 筛选 ▾ [Sprint 2 ▾] [状态▾]    Agent: 🤖 Dev  │ 🗓 Sprint │
├───────────────────────────────────────────────┤             │
│   ┌──────┐  ┌──────┐   ┌────────┐            │ Sprint 1 ✓  │
│   │ Card │  │ Card │   │  Card  │            │ ▓▓▓▓░ 80%   │
│   │  🟢  │  │  🟡  │   │  🔵🔄  │            │             │
│   └──────┘  └──────┘   └────────┘            │ Sprint 2 ●  │
│        ┌──────┐                               │ ▓▓░░░ 40%   │
│        │ Card │   ┌──────────────┐            │ ▁▂▃▄▅ 燃尽  │
│        │  ⚪  │   │     Card     │            │             │
│        └──────┘   │      🟣      │            │ Sprint 3 ○  │
│                   └──────────────┘            │             │
│   [ + 新卡片 ]                                │ [新建Sprint]│
└───────────────────────────────────────────────┴─────────────┘
```

### 6.2 react-grid-layout 配置

```tsx
<GridLayout
  className="board-canvas"
  layout={layout}
  cols={12}
  rowHeight={80}
  draggableHandle=".card-drag-handle"
  onLayoutChange={debouncedLayoutSave}  // 300ms 防抖
  isResizable={true}
  compactType="top"
>
  {cards.map(card => <BoardCard key={card.id} ... />)}
</GridLayout>
```

### 6.3 卡片内部结构

- 顶部 drag handle（拖拽把手）
- 标题 + 优先级色条
- 状态徽标 + Agent 状态徽标
- 描述预览（前 2 行）
- 子任务进度条（如有）
- 双击打开详情 Modal

### 6.4 CardDetailModal 区块

1. 标题（可编辑）
2. Markdown 描述（textarea + react-markdown 预览切换）
3. 元数据：状态 / 优先级 / Sprint / Tags
4. 子任务 checklist
5. Agent 区块：
   - idle：[🚀 发送给 Agent]
   - running：进度动画 + [查看日志] 链接（跳 Console 对应 run）
   - completed：摘要 + 折叠日志 + [再次执行]
   - failed：错误信息 + [重试]

## 7. 关键交互

### 7.1 卡片拖拽/调整大小

- react-grid-layout 原生支持
- `onLayoutChange` 300ms 防抖后批量 PATCH
- 卡片内部编辑走独立 PATCH，不混

### 7.2 卡片归属 Sprint

- 方式 A：Modal 内下拉选择
- 方式 B：拖拽卡片到 SprintSidebar 条目（react-grid-layout 拖出 + 侧栏 drop zone）

### 7.3 一键 Dispatch 数据流

```
用户点 [🚀 发送给 Agent]
  │
  ▼
POST /api/boards/:boardId/cards/:cardId/dispatch
  ├─ 后端创建 run + 更新 card.agent_run_id / agent_status='running'
  └─ 返回 { runId }
  │
  ▼
前端启动 EventSource /api/runs/:runId/stream
  ├─ log 事件 → 可选追加到卡片"执行日志"折叠区
  ├─ status=completed → 写 agent_summary（最后一条 result log 截取前 200 字）
  └─ status=failed → 写错误信息到 agent_summary
```

### 7.4 Agent 结果 → 卡片（反向生成）

**方式 1：从 Console 推送**
- Agent1Panel / Agent2Panel 完成界面加 [📋 推送到看板] 按钮
- 弹出看板选择器（项目 / Sprint）
- POST /cards 创建已完成状态的卡片

**方式 2：从历史 run 导入**
- CardDetailModal 里 [从历史 run 导入] 按钮
- 选择 run → 自动填标题/描述/agent_run_id

## 8. 进度计算

### 8.1 Sprint 进度

```
progress = (sprint 内 status='done' 的卡片数) / (sprint 内总卡片数) × 100%
```

### 8.2 燃尽数据

```sql
SELECT date(updated_at) as day, COUNT(*) as completed
FROM cards
WHERE sprint_id = ? AND status = 'done'
  AND updated_at BETWEEN (SELECT start_date FROM sprints WHERE id=?)
                     AND (SELECT end_date FROM sprints WHERE id=?)
GROUP BY date(updated_at)
```

前端用纯 SVG 画折线，不引入 chart 库。

## 9. 测试策略

| 层级 | 覆盖内容 | 工具 |
|---|---|---|
| 单元 | DB 迁移、dispatch 拼装、进度计算 | vitest |
| API | 每个新 endpoint 成功/失败/级联删除 | supertest |
| E2E（可选） | 看板→卡片→dispatch→回写 完整流程 | vitest.e2e |

重点覆盖：
- `dispatch` 接口：card 的 agent_run_id 正确回写
- 级联删除：删 board 必须级联删 cards + sprints
- Sprint 状态切换：激活一个时其他自动回 planned
- Grid 布局批量保存不丢数据

## 10. 交付顺序

### 迭代 1：骨架 + 静态 CRUD（MVP 1）

- 数据表 + DB 迁移
- Board TAB 增删改查 + 项目级 agent 选择
- 画布（react-grid-layout）+ 卡片增删改
- 基础布局（无 Sprint）

*交付物：能在画布上自由摆卡片、能切换项目*

### 迭代 2：Sprint + 进度（MVP 2）

- Sprint CRUD + 侧栏
- 卡片归属 Sprint（Modal 选择 / 拖拽）
- Sprint 进度条 + 剩余天数
- 过滤视图（按 Sprint 筛）

*交付物：能按 Sprint 组织工作、看进度*

### 迭代 3：Agent 集成（核心价值）

- `dispatch` 接口 + SSE 订阅
- AgentStatusChip 实时状态
- Agent 完成自动回写摘要
- 从 Console 推送结果到看板

*交付物：卡片能一键驱动 Agent、能沉淀 Agent 产出*

### 迭代 4：体验打磨

- CardDetailModal：Markdown 编辑、子任务 checklist、Tags
- SprintTimeline 甘特视图
- 筛选/排序/搜索
- 键盘快捷键

*交付物：可日常使用的完整看板*

## 11. 依赖变更

### 新增前端依赖

- `react-grid-layout` + `@types/react-grid-layout`：自由画布拖拽/resize

### 后端

无新依赖，复用 Express + better-sqlite3。

## 12. 风险与权衡

| 风险 | 应对 |
|---|---|
| react-grid-layout 与 React 19 兼容性 | 先做小规模验证（半小时内），不行换 `@dnd-kit` + 自实现网格 |
| 拖拽过程高频 PATCH 影响性能 | 300ms 防抖 + 批量接口 |
| dispatch 后 SSE 连接管理 | 组件卸载必须 close EventSource，避免泄漏 |
| Sprint 时间线复杂度高 | 放到迭代 4，MVP 不强求 |
| 卡片数量大时画布性能 | 虚拟滚动 / 分页（暂不实现，先观察） |

## 13. 不做清单（YAGNI）

- ❌ 多人协作/实时同步（个人看板，单用户）
- ❌ 附件/图片上传到卡片（描述用 Markdown 引用即可）
- ❌ 移动端适配（桌面优先）
- ❌ Kanban 列视图（如需，后续基于同一数据加视图）
- ❌ 通知推送（飞书等，除非用户强烈要求）
- ❌ 子卡片/嵌套卡片
