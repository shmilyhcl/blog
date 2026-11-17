# 架构设计

> 最后更新：2026-11-17 · 对应功能状态见 [CHANGELOG](../CHANGELOG.md) · 历史审计快照见 [architecture-review.md](architecture-review.md)（2026-09-30，三批治理已全部落地）

## 1. 总览

单进程 Node 服务（Express 5）+ React 19 SPA（Vite 构建后由同一进程静态托管）。所有状态落本地 SQLite（`data.db`，better-sqlite3 + WAL），向量检索用 sqlite-vec 加载扩展。定位是**单用户、本地优先的个人 AI 开发助手**——没有多租户/账号体系，安全模型围绕「本机 + 可选局域网」设计。

```
React 19 SPA（Vite 分包懒加载）
   │  fetch /api/*（可选 Bearer AUTH_TOKEN）
Express 5 单进程（server.ts + src/routes/*）
   ├─ agentRunner.ts        双 Agent 开发流水线（三条监督循环）
   ├─ integrations/         看板连接层（任务源 / 执行器注册表 / 拆解验收管道 / 通知 / lark 事件）
   ├─ services/             board 派发队列、验收历史、代码评审、dev server、PR、trending、晨报
   │                        舰队层：agentFleetService / integrationOrchestrator / deployMatrixService /
   │                        watchdogService / projectKickoffService / readinessGate / usageSyncService /
   │                        contextMemory / lark 审批·广播·评论回流 / gitTreeMutex
   ├─ knowledge/ + rag/     文档解析、采集入库、分块、嵌入（去重缓存）、检索
   ├─ mcpserver.ts          Agent 工具层（fetch/search/文件/shell，带围栏与安全规则）
   ├─ safetyRules.ts        确定性安全规则
   └─ db/sqlite.ts          全量数据层（WAL，26 张表，system_settings 充当 KV）
        │
        ├─ 子进程：claude / codex / pi / gemini / qwen / gh / git / lark-cli / docker / ccusage（按需 spawn）
        └─ 外部 API：Gemini / OpenAI / DeepSeek / OpenRouter / 百炼（熔断 failover）；各热点平台；飞书 webhook
```

三组常驻定时器（均不阻塞请求）：

| 定时器 | 周期 | 职责 |
|---|---|---|
| cronTimer（server.ts） | 30s | agent 定时调度（cron schedules、卡片定时派发、采集配额） |
| digestTimer（dailyDigestService） | 60s | 每日晨报到点触发（热点晨报 + 看板晨报，每日各最多一次） |
| fleetTimers（watchdogService.startFleetTimers） | 300s ×2（`watchdog_interval_sec` / `heartbeat_interval_sec`） | ① Watchdog 巡检：运行中 run 无日志增长超阈值 → 标「疑似停滞」+ 飞书（K0 定时触发 `kickoff_auto_*` 也挂在本 sweep 内）；② 心跳探活：SSH 节点 probe 刷新在线态 |

## 2. 关键子系统

### 2.1 双 Agent 开发流水线（agentRunner.ts）

三条监督循环并存：`simulated`（模拟）、`task`（任务自动化）、`claude-real`（真实 Claude Code 子进程，stream-json 深度监督：流式安全评审 + 轮次评估 + 交付门）。多供应商经 `llm.ts` 统一适配：同协议家族内熔断切换、429/500/503 指数退避（尊重 Retry-After）、分场景模型路由（review 用低价模型 / coding 用主力模型）。

### 2.2 看板连接层（integrations/ + services/）

外部待办 → 卡片 → Agent → 验收 → 回写外部系统的完整闭环：

- **taskSources.ts**：连接器抽象。`cli` 约定（fetchCommand 输出 JSON、updateCommandTemplate 回写）、`local` 本地项目记忆、飞书 preset（向导式安装/扫码授权）。按 `external_ref` 去重增量导入，支持状态回流（外部关闭→本地归档）。
- **pipeline.ts**：AI 拆解（todos + acceptance + verifyCommand 建议，MetaRag/本地知识库增强）与验收结算（judgeAcceptance → settleDispatchedCard，详见 [key-flows.md](key-flows.md) §2）。结算链含脏工作区自动补提交、E8 失败换机重试（上限 1 次，危险拦截绝不重试）、三层记忆提炼与 fleet 事件记录。
- **boardDispatchQueue.ts**：全局并发闸（`board_max_concurrency`，默认 2）+ 每日预算（`board_daily_budget_usd`，0=不限）。
- **board.ts 路由内 watcher**：run 终态 2s 轮询 → 触发结算 → 回写外部 → 飞书通知。

### 2.3 执行器层（agentExecutors.ts）

- 内置执行器经**统一注册表**（agentExecutors.ts `DISCOVERY_CANDIDATES`：发现命令/版本/无头模板/安装命令/用量命令的单一事实源）收编：claude（走 2.1 深度流水线）、codex、pi、gemini、qwen、antigravity 等（通用 spawn 适配器：stdin 提示词 / 退出码定结果 / 危险标记后验扫描）。发行中心的发现、远程扫描、一键安装、真实额度回流全部读同一注册表；`command_override` 是用户级最终兜底。
- **自定义执行器**：`custom_agent_executors` 设置注册任意 CLI Agent（id 规则与校验见源码头部注释），零代码进入派发链路（`isRegisteredExecutor` 统一校验，路由与队列不感知差异）。
- **可选 Docker 隔离**：`dispatch_docker_image` 设置后，通用执行器包裹为 `docker run --rm -i --user <uid>:<gid> -v <workdir>:/workspace`；容器环境刻意最小化，密钥经 `dispatch_docker_extra_args` 显式 `-e` 注入。Claude 深度流水线始终宿主机执行。
- 卡片工作区：每卡独立 git worktree（`<workingDir>/.worktrees/<cardId>`，projectTooling.ts `ensureCardWorktree`），Agent 永不跑在编排器仓库内。

### 2.4 每日晨报（dailyDigestService.ts）

热点晨报（抓取 → 跨源标题去重（bigram Dice > 0.6）→ 关键词过滤（命中 <5 自动补量）→ 按平台分组 → notifyFeishu（内置静默时段））与看板晨报（当日交付/进行中/受阻统计）。每日到点各触发一次，`*_last_sent` 记账防重；失败也记账，防止故障日每分钟重试。日期语义为**本地日**（卡片 `updated_at` 存 UTC ISO，经 `localDayOfIso` 换算）。

### 2.5 知识库与 RAG（knowledge/ + rag/ + routes/knowledge.ts）

入库通道：文件上传（PDF/DOCX/TXT/MD）、URL 采集（HTML→Markdown）、目录监听、热点条目（trending，fetchUrl 抓正文）、采集文章（collected，正文已在库）。入库统一走 `createKnowledgeDoc`（只插行）+ `collector.ingestDocument`（分块 → 批量嵌入（64/批，内容哈希去重缓存）→ sqlite-vec 向量 + FTS 混合检索）。外部 MetaRag 知识库可作 RAG 问答与卡片拆解的增强源（失败优雅降级）。

### 2.6 小说工作流（routes/story.ts）

属性节点图（风格/人物/世界观…逐属性 LLM 解析）→ 大纲生成 → 整本导出为后台 job（进度持久化于 settings `novelJob_*`，上限 20 个，重启自动续跑）。每章生成由**同一次 LLM 调用**顺带产出 `recap`（前情摘要）与 `foreshadowing`（新伏笔），写入工程内 `continuity.json`；后续章节 prompt 注入最近 3 章摘要 + 未回收伏笔（≤10 条）。断点恢复：已存在章节跳过并补账本占位；最终合并输出 `novel.md`。

### 2.7 多机舰队编排层（services/ 舰队系，2026-11-10 立项）

个人多机算力池：发现/注册/画像只在全局「Agent 发行中心」，项目下纯使用。原则是「能用代码判断的不交给模型」。

- **agentFleetService**：节点注册 / SSH probe 探活 / 远程扫描与一键安装 / **跨机接力协议**（开跑 `git checkout -B <branch> origin/<branch>` 拿远端最新 + 硬性 commit/push 协议 + 结算前脏工作区自动补提交）/ 评分路由 `selectBestNodeForCard`（分角色成功率+速度+剩余额度；额度耗尽自动故障转移；E8 失败换机重试带 excludeNodeIds）。
- **integrationOrchestrator**：qa/deploy 卡派发**前**，确定性把各上游卡分支 `merge --no-ff` 进 `int/*` 联调分支（冲突 → `merge --abort` 回滚 + 卡片 review + 飞书 + 拦截派发）；合并是代码的事，模型只负责在合并好的树上跑验证。
- **deployMatrixService**：`cards.deploy_targets` 逐机 SSH/本机执行部署，`deploy_requires_approval` 审批门（审批卡片经 larkApprovalService 推飞书；按钮回调需飞书应用回调服务器——已知边界）。
- **watchdogService**：见 §1 fleetTimers——停滞检测 / SSH 心跳 / K0 定时触发。
- **projectKickoffService + sprintService + readinessGate**：K0 一键流水（拉飞书待办 → Sprint 归置 → 就绪门「主动但不盲目」批量评估上下文，不清晰置 waiting 绝不派发 → 串行拆分（多角色 DAG 或单卡）→ 派发 → Sprint 全 done 自动完结 → 飞书汇总）。
- **usageSyncService**：节点机执行 ccusage 回填真实今日 tokens/cost（GLM 等未定价模型 cost=0 保留估算；**非 claude 节点仍为估算——已知边界**）。
- **larkApprovalService / larkBroadcastService / larkCommentService / feishuCommentFlow**：审批卡片 / 广播 / 评论回流（通道① task-v2 拉取 + 通道② `POST /api/feishu/comments` 接收端点）。
- **gitTreeMutex**：每工作目录 FIFO promise 链，串行化结算期间的分支切换（task-context 补写 / 联调 merge / 脏工作区提交），消除并发结算互踩。
- **fleet_events 表 + `GET /api/fleet-events`**：E8 重试、Watchdog 停滞、就绪门等待/解除、K0 流水、部署结果、记忆提炼 7 个决策点写入——自主行为审计流，发行中心可折叠查看。

### 2.8 三层记忆（contextMemory.ts + memoryConsolidation.ts）

设计详见 [context-memory-design.md](context-memory-design.md)。① **L1 任务记忆**：`task-context.md` 提交在卡分支（跨机接力 checkout 即恢复前情），派发时 `readTaskContextFromBranch` 读回注入；② **L2 项目账本**：工作目录 `memory/DECISIONS.md` + `memory/LESSONS.md`（judgeAcceptance 同调用提炼、失败轮次也提炼、bigram-Dice 去重、RAG 入库）+ `memory/skills/` SOP 经验习得；③ **L3 全局记忆**：`memory_user_md` 注入所有派发/拆解 prompt 最前缀（稳定段，KV-cache 友好）。buildTargetGoal 分段预算，超限段 onSpill 外置到卡片评论（零丢失）；「🧠 项目记忆」面板 + 「整理账本」手动治理（LLM 合并退役、.bak 备份、fail-closed）。

## 3. 数据层

- better-sqlite3 同步 API + WAL；默认 `./data.db`（测试用 `DB_PATH` 覆盖）。
- 无迁移版本表：40 处 try/catch ALTER 探测式迁移（历史债，见 architecture-review.md P2；`sub_tasks` 重建、`runs.card_id` 等关键迁移已事务化）。
- `system_settings` 表是通用 KV（`getSetting`/`setSetting`），承载模型选择、webhook、晨报、执行器、隔离、自动 PR 等全部运行时配置；敏感 key 在 `/api/settings/kv` 读取时打码回传。
- 密钥明文存于 data.db（个人单机取舍，勿把 data.db 提交或外发）。

## 4. 安全模型

1. **确定性规则**（safetyRules.ts）：危险命令黑名单 + 直调白名单 + 三态判定（allow/block/uncertain→LLM 兜底）；`isSafeVerifyCommand` 守卫验收验证命令形状。
2. **执行层围栏**（mcpserver.ts）：文件读写列目录的词法 + symlink 双重路径 containment，独立于上层判定。
3. **访问控制与启动加固**（server.ts）：默认绑定 127.0.0.1；**非环回绑定且无 AUTH_TOKEN 时拒绝启动**（`ALLOW_INSECURE_BIND=1` 显式放行）；AUTH_TOKEN 开启后所有 `/api` 需携带（`/api/status` 豁免供健康检查）。
4. **子进程纪律**：第三方 agent CLI 环境剥离密钥类变量；git 操作走 `runProjectGitCommand`（元字符拦截 + argv spawn，无 shell）；gh/git 子进程同样 argv 传参。
5. **SSRF 防护**：URL 类设置强制 http/https 且拒绝内网/回环地址。

## 5. 已知架构债（诚实清单）

- 巨石文件：agentRunner.ts（~5.5k 行，三条循环模式未统一）、server.ts（~1.7k，仍有内联端点）、sqlite.ts（~2.8k）、CardDetailModal.tsx（~2.2k）。三批治理（ec750ad/3bab896/d15c7d8）解决了横切问题，拆分策略见 [TODO.md](TODO.md) P3。
- 前端无全局状态层：轮询已治理（页面隐藏暂停、去重跳渲染），但状态仍是 hooks 各自为政。
- 迁移体系无版本号（§3）。

## 6. 相关文档

- [deployment.md](deployment.md) — 部署与环境变量
- [usage.md](usage.md) — 使用手册与设置项速查
- [key-flows.md](key-flows.md) — 关键流程时序
- [fleet-orchestration-plan.md](fleet-orchestration-plan.md) — 多机舰队计划与 CLI 调研表
- [agent-lifecycle-roles.md](agent-lifecycle-roles.md) — 角色分工 · 生命周期 · 异常处置矩阵
- [context-memory-design.md](context-memory-design.md) — 三层记忆体系设计
- [TODO.md](TODO.md) — 待办与路线图
- [verification-runbook.md](verification-runbook.md) — 功能验证手册
