# 架构评估报告 — dual-agent-orchestrator

> 调研日期：2026-09-30 · 方式：四路并行只读调研（后端/安全、前端、数据层与并发、Agent 执行管线）+ 近期验证轮实证 · **未改动任何代码**
>
> 对应提交：`30409c2`（301/291 单测全绿时点）

---

## 总评

功能密度很高、迭代很快的个人工具型项目：301 个测试、安全加固有历史有测试、UI 交互打磨认真。但四个方向的一致结论是：

1. **安全防线有一处真实漏洞 + 一组"组合拳"风险**（P0）；
2. **正确性存在两个数据丢失隐患**（迁移丢列、多步写无事务）；
3. **架构上"三个巨石文件 + 前端无数据层"的债在快速累积**——横切层（错误处理、校验、事务、状态同步）系统性缺位，每加一个功能都在扩大它。

当前最大的问题不是缺功能，而是横切层欠账。

---

## 架构现状（30 秒版）

| 层 | 现状 |
|---|---|
| 后端 | Express 5 单入口 `server.ts`（**1545 行**，51 个内联端点 + cron 守护 + 进程恢复）+ 5 个路由模块（142 端点）；`agentRunner.ts` **5539 行**承载三条监督循环；`sqlite.ts` **1690 行**单文件全量数据层（better-sqlite3 + WAL，22 张表）；无错误中间件、无校验库（zod 缺位）、约 230+ 行 `any` |
| 前端 | React 19 + Vite 7 懒加载分包（好）；**零全局状态方案**（无 context/zustand/react-query），13 处轮询点各自为政，fetch 响应 100% 裸 `any`，tsconfig 未开 strict；14 个 400+ 行组件（最大 CardDetailModal **1568 行**） |
| 执行管线 | simulated / task / claude-real 三条循环并存，限流熔断、超时升级、中断恢复都有实现但**模式不统一**（有的路径有 SIGKILL 升级有的没有、有的进熔断有的不进） |

---

## P0 — 安全（建议最先处理）

| # | 问题 | 证据 |
|---|---|---|
| 1 | **局域网 RCE 组合拳**：监听 `0.0.0.0` + 默认无 AUTH_TOKEN + 多个任意命令执行端点（dev-server 的 body 命令 `shell:true` 直接执行、MCP `execute_bash_command`、数据源 `fetchCommand` 存储型任意命令）→ 同网段任何设备可远程执行 shell | server.ts:1540；server.ts:108-116（AUTH_TOKEN 默认空）；board.ts:631→devServerService.ts:267；server.ts:252→mcpserver.ts:1029；integrations.ts:93→taskSources.ts:59 |
| 2 | **子任务标题命令注入**：`execSync('git commit -m "...title..."')` 只把 `"` 换成 `'`，双引号内 `$(...)` 与反引号仍会命令替换；title 可由用户（POST subtasks）或 LLM 拆解写入 | agentRunner.ts:5492-5493 |
| 3 | **交付门的验证命令无守卫**：卡片管线有 `isSafeVerifyCommand` 白名单，但 claude-real 交付门直接执行 **LLM 生成的**验证命令（约束只在 system prompt 文字里）；且 `runVerification` 继承完整 `process.env`（含全部密钥），与其他执行器的密钥过滤（agentExecutors.ts:101-106）不一致 | agentRunner.ts:4740-4753；projectTooling.ts:121-126、172-178 |
| 4 | **守卫白名单可被被验仓库反向利用**：`make/pytest/npm test/vitest/eslint/tsc` 执行的是被验仓库里 agent 自己写的 Makefile/conftest/配置——验证对象可承载任意代码，"客观验证"存在被验方绕过面 | pipeline.ts:34-40 |
| 5 | **密钥外带残留链**：可先写 `openai_api_url` 指向任意地址，再让 `/api/provider/models` 携带存储密钥去 fetch 该 URL | server.ts:1099-1114 |

**最低成本缓解**：P0-1 默认绑定 `127.0.0.1`（支持 `HOST` 覆盖，若设为 `0.0.0.0` 且无 `AUTH_TOKEN` 则输出高危警告）；P0-2 改为 `execFileSync('git', ['commit', '-q', '-m', ...])` 数组传参（不进 shell）；P0-3 把同一 `isSafeVerifyCommand` 守卫接到交付门 + 运行期剥离环境变量密钥；P0-5 对 `*_api_url` 增加内网/环回地址过滤防 SSRF。

## P1 — 正确性 / 数据风险

| # | 问题 | 证据 |
|---|---|---|
| 1 | **迁移重建丢数据**：sub_tasks 外键迁移的 DROP→CREATE→INSERT→RENAME 四条语句**不在事务里**，且 INSERT 列清单漏了 `files` 列（老库数据静默清空）；失败仅 warn 后继续启动 | sqlite.ts:431-454 |
| 2 | **多步写无事务**：拆解（先删光 checklist 再逐条建，中途崩溃全丢）、验收结算链（4-6 次独立 UPDATE）、deleteSprint、deleteKnowledgeDoc（4 次 DELETE，向量删除吞错）。对照 `activateSprint` 已有事务范式（sqlite.ts:1494）——是没推广，不是没能力 | pipeline.ts:118-128、301-372；sqlite.ts:1127-1136、1482-1487 |
| 3 | **验收门两处形同虚设**：无验收标准的卡自动通过；verifyCommand 失败的退出码只是 prompt 里的文字，LLM 判定可无视（"客观结果优先"无机械约束） | pipeline.ts:157-167、179-193 |
| 4 | **FTS 索引建成即死**：`initFtsIndex` 全仓库零调用，`doc_chunks_fts` 永远为空——知识库混合检索的词法腿静默失效 | retriever.ts:279-300（查询侧 181-190） |
| 5 | **hash 路由只写不读**：选项目时写 `#board-xxx`，刷新后匹配不到 TAB_KEYS 回落 developer tab，且产生浏览器历史与全局 replaceState 策略冲突；无 hashchange 监听 | useBoards.ts:46 vs App.tsx:21-24 |
| 6 | **验收/拆解零 run 日志**：pipeline 全部函数不写 logs 表——验收为何通过/打回在 run 日志流中不可审计（卡片失败日志难找的深层原因之一） | pipeline.ts 全文件 |
| 7 | **重启后卡片挂 6 小时**：run 被标 `interrupted`，但卡片 watcher 只认 completed/failed，空转到 6h tick 上限才判失败 | board.ts:70-74；agentRunner.ts:2278 |
| 8 | **错误信息丢失 + 信号升级不对称**：generic 执行器 `child.on('error')` 双重 resolve 吞掉"CLI 未安装"诊断；`runVerification` 超时只 SIGTERM 无 SIGKILL 升级且立即 resolve（忽略信号的子进程残留） | agentExecutors.ts:144-147；projectTooling.ts:185-189 |
| 9 | `awaiting_approval` 等非 running 非终态的 run 重启后无恢复路径，靠 6h 上限兜底 | board.ts:41-43 注释自认 |

## P2 — 架构债与性能

### 后端

- **巨石文件**：agentRunner 5539 行（三循环并存、限流/重试/超时模式各写各的）、server.ts 1545 行、board.ts 910 行（63 端点 + 内嵌 watcher 定时器）、story.ts 793 行
- **横切层缺位**：无统一错误中间件（大量 handler 裸奔；dev 模式未捕获异常会回传**带堆栈的 HTML**）；无输入校验库；PATCH body 直通 DB（mass-assignment：board.ts:172、knowledge.ts:77、server.ts:937）
- **同步阻塞事件循环**：CLI 安装 `execSync` 最长 **10 分钟**（sourcePresets.ts:251）、npm install/test 120s（agentRunner 多处）——期间整个服务（UI/SSE/所有 API）冻结
- **429 无退避重试**：LLM 层只重试 500/503（llm.ts:233-244），限流直接上抛触发熔断切供应商——agnes 免费档风暴的技术放大器
- **进程卫生**：退出只杀 Claude 子进程（agentRunner.ts:2242-2244），**lark-cli 与 dev-server 子进程成孤儿**；cron 守护是唯一不 unref 的常驻 interval（server.ts:1380）
- **泄漏点**：`_compressCache`（context-manager.ts:20，run 结束不删）、mcpserver cache（:23，仅懒 TTL 无容量上限）、codeReview reportCache（codeReviewService.ts:36 + :273，内存与 system_settings 双份无清理）
- **迁移体系**：无版本表/user_version，24 个 try/catch ALTER 靠抛异常探测、catch 吞一切真实错误（sqlite.ts:328-421）
- ESM/CJS 混用：`"type":"module"` 包内 `require()`（server.ts:593），仅 tsx/CJS 打包下能跑
- 密钥明文存 data.db；`maskSecret` 尾 4 字符回传；AUTH_TOKEN 走 URL query（进历史）且非常量时间比较

### 前端

- **每秒全树重渲染**：App 的 1s 时钟 setState + 5s status（每次新对象），叠加全仓库 **0 个 `React.memo`**——所有已挂载面板（含 1568 行弹窗、RGL 画布）每秒 reconcile
- **轮询无治理 + 同端点多实例**：cards 5s（useCards）与 2s（useCardDispatch 全量拉列表只为找一张卡）并行；dev-server 三路并存（SSE + 3s + 5s）；stats 双实例；`/api/agent/runs/:id` 十处独立调用；除 useCards 外均不响应 `document.hidden`。已有 SSE 事件源（BoardWorkspace.tsx:105）本可承担广播
- **类型系统形同虚设**：tsconfig 无 strict；fetch 响应 100% 裸 `any`（0 处类型化 json()）；字段漂移靠 `as any` 压制（`execution_target` 不在 types.ts Card 定义，BoardCard.tsx:118 / CardDetailModal.tsx:341）
- **可访问性**：18 处手写 `fixed inset-0` 弹窗、0 处 dialog/aria 语义、无焦点管理；非 board 面板弹窗无 Esc（KnowledgePanel.tsx:210 等 4 处）；嵌套弹窗按 Esc 连父级一起关（BoardWorkspace.tsx:356-360 + PullRequestModal 无自身 Escape）；ConfirmHost 无键盘支持
- **巨石组件**：CardDetailModal 1568 行（内嵌日志/清单/评审/PR/广播/评论 8+ 职责）、StoryWorkflow 1340、Agent1Panel 1284、ProjectRepoModal 976；board 有 hooks 抽象而其余面板完全没有
- **日志渲染**：Agent2Panel SSE 追加无上限全量 map（Agent2Panel.tsx:150-155、649）——对照 Agent1Panel 尾窗 120 条、DevServerModal 上限 1000 已有正确做法
- 视觉双主题并存：Console 系 neo-brutalism vs 其余圆角 soft 风

### 可观测

- **成本盲区**：Claude 子进程 `total_cost_usd` 已解析（agentRunner.ts:3248）但从不调 `trackCost`——**最贵的一半开销不进 metrics**；`trackPoolHit/Miss` 死代码（全库无调用）；metrics 纯内存重启清零、无 per-run/per-model 维度
- token 口径不可比：simulated 用真实 usage、generic 用 `output.length/4` 估算
- 三重限制（maxTime/maxChats/maxTokens）只在循环边界生效，单轮上限 120 分钟可大幅越过 run.maxTime

---

## 做得好的部分（避免误伤）

- **SQL 全参数化**：动态拼接的 SET 列名全部来自硬编码白名单，值全走绑定，注入面干净
- **历史安全修复真实到位且带测试**：governed-root + realpath 双校验、SSRF、路径穿越、密钥脱敏（CHANGELOG 与代码相符）
- **前端分包**：面板级 lazy chunk（Console 88KB / KnowledgePanel 28KB 不进首屏）+ visitedTabs 保活
- **性能局部优化**：useCards 空轮询跳 setState（逐卡字段白名单比较）、RGL 布局 diff + 300ms 防抖保存、Agent1 日志尾窗
- **UI 统一**：Toast/confirmDialog 全局统一（14 处复用，无 window.confirm 残留）；三处 SSE；每面板 ErrorBoundary
- **可靠性**：中断恢复机制存在（running → interrupted + killChildren）；watcher 有 6h 上限与重启恢复；多个缓存有界（seenEventIds FIFO 500、novelExportJobs 淘汰、MAX_LOGS 1000）

---

## 落地实施与优化成果（全部已交付，413 单测全绿）

| 批次 | 覆盖范围 | 交付成果与对应 Commit |
|---|---|---|
| **第一批：安全止血** | P0-1 ~ P0-5 安全风险加固 | ✅ 默认绑定 `127.0.0.1` 本地回环；git commit 改用无 shell 的 `execFileSync` 数组传参；交付门全量接入 `isSafeVerifyCommand` 白名单校验并在验证子进程环境中净化剔除 API 密钥；SSRF 回环与内网地址校验；dev-server 命令白名单防护。(`ec750ad`) |
| **第二批：正确性与数据风险治理** | P1-1 ~ P1-9 正确性与事务化 | ✅ `sub_tasks` 迁移补全 `files` 列并开启事务；`replaceChecklistAndDecompose` 与删除级联事务化；交付门客观命令未通过硬阻断（客观失败机械判定不过）；FTS5 双向同步触发器；Hash 路由全生命周期状态同步；Pipeline 实时记录 run 日志；interrupted 卡片即时结算；generic 执行器单次 settle。(`3bab896`) |
| **第三批：体验与架构债治理** | P2 体验与性能治理 | ✅ App 1s 时钟下沉至顶层消灭全应用每秒重渲染；卡片独立轮询、精确到卡、后台切出自动暂停；Agent2 日志展示滑动窗口（cap 500 条）；PATCH 白名单过滤；Express 全局统一错误中间件；Claude 真实消耗计入 Prometheus/OpenMetrics；LLM 429 退避；优雅关机清理 dev-server 子进程；A1 内置 RAG 接通卡片拆解。(`d15c7d8`) |
| **第四批：高价值核心能力连线** | A1, B1, C1, A2, A3, E2 | ✅ **B1 派发并发与全局预算闸**（`boardDispatchQueue` 限制卡片并发与单日跨 run 预算）；**C1 归档与回收站**（支持软删除、一键清空与撤销恢复）；**A3 看板全量导出与导入备份**；**A2 卡片绑定定时派发 Cron**；**E2 多轮验收历史记录与对比**。(`ef744ce`) |
| **第五批：全流程流转与集成连线** | B2, B3, D2, C3, C2 | ✅ **B2 卡片依赖阻断**（`depends_on`，前置卡未 `done` 阻断派发与恢复）；**B3 断点恢复**（`POST /resume` 提供 interrupted/failed 卡片继续执行）；**D2 入站 Webhook**（支持 GitHub Issue / CI 告警 / 通用 Webhook 自动建卡）；**C3 批量操作**（`bulk-action` 批量改状态/移迭代/归档/删除）；**C2 迭代交付度量**（`/stats` 提供平均交付耗时 `avgCycleTimeHours`、7日吞吐量、阻塞卡片数与验收通过率）。 |

---

## 附 — 功能缺口落地跟踪清单

> 本节记录《功能缺口评估》中各项能力的接线与实现状态：

### A. 能力已建、但没连线（已全部接通）

| # | 缺口 | 状态 | 落地实现 |
|---|---|---|---|
| A1 | **内置知识库参与看板** | ✅ 已接通 | `pipeline.ts` 中 `decomposeCardWithAi` 同时检索内置向量/分块知识库与 MetaRag，知识双向融合 |
| A2 | **cron 与看板打通** | ✅ 已接通 | `cron_schedules` 表支持 `board_id` / `card_id`，定时器触发自动调用 `boardDispatchQueue.enqueueOrDispatch` 自动派发卡片 |
| A3 | **看板导出/备份/导入** | ✅ 已接通 | 提供 `GET /:boardId/export`、`POST /import`、`POST /:boardId/backup`、`POST /:boardId/restore`，完整打包卡片、迭代、检查项与验收历史 |

### B. 执行编排（已全部接通）

| # | 缺口 | 状态 | 落地实现 |
|---|---|---|---|
| B1 | **卡片派发并发/预算闸** | ✅ 已接通 | `BoardDispatchQueueManager` 全局管理卡片派发队列、并发上限控制与单日跨 run 预算门禁，超额或超并发自动排队 |
| B2 | **卡片间依赖关系** | ✅ 已接通 | 卡片支持 `depends_on` 配置；派发与恢复前由 `checkCardDependencies` 自动检查前置卡，未达标直接 409 阻断并返回阻断列表；提供 `/dependencies` 接口 |
| B3 | **interrupted 断点恢复入口** | ✅ 已接通 | 提供 `POST /:boardId/cards/:id/resume` 接口，支持对被中断或失败的卡片保留上下文继续派发执行 |

### C. 迭代管理（已全部接通）

| # | 缺口 | 状态 | 落地实现 |
|---|---|---|---|
| C1 | **归档/回收站与撤销** | ✅ 已接通 | `cards` 表支持 `archived_at` 与 `deleted_at`；提供归档、解归档、放入回收站、撤销恢复及一键清空回收站完整生命周期 |
| C2 | **迭代交付度量** | ✅ 已接通 | `getBoardStats` 增加 `metrics` 输出：平均交付周期耗时 `avgCycleTimeHours`、近 7 日吞吐量 `throughputPast7Days`、受阻卡片数 `blockedCardsCount`、验收通过率 `acceptancePassRate` |
| C3 | **批量卡片操作** | ✅ 已接通 | `bulkUpdateCardsAction` 事务函数及 `POST /:boardId/cards/bulk-action` 接口，支持批量改状态、移迭代、批量归档/解归档、批量软删除与永久物理删除 |

### D. 通知与外部集成

| # | 缺口 | 状态 | 落地实现 |
|---|---|---|---|
| D1 | **通知系统** | ✅ 已接通 | `notify.ts` 支持失败/验收阻断、成功交付待复核、迭代完成复盘与每日晨报摘要；新增全局通知开关与静默时段过滤 (`isWithinQuietHours`) |
| D2 | **入站 Webhook 直通建卡** | ✅ 已接通 | 提供 `POST /:boardId/inbound-webhook` 端点，支持 GitHub Issues、CI 告警、通用 JSON 自动生成看板卡片与标签映射 |
| D3 | **飞书双向闭环** | ⚠️ 待外部授权 | 飞书端权限范围与 scope 待在企业自建应用后台开通（非代码实现缺口） |

### E. 验收与质量的功能面（已全部接通）

| # | 缺口 | 状态 | 落地实现 |
|---|---|---|---|
| E1 | **验收机械判决** | ✅ 已接通 | P1-3 已实现客观验证命令硬阻断：验证命令执行失败时机械直接判定不通过，LLM 无法越权覆盖 |
| E2 | **多轮验收历史对比** | ✅ 已接通 | 建立 `card_acceptance_history` 表，完整记录每次验收的轮次、判定结果、未通过项、总结与逐项明细，支持多轮递进与对比 |

### 已实现、不缺的（核实过，避免误报）

卡片评论（larkCommentService + CardCommentsSection UI）、验收逐条**人工放行**（overridden 字段 + CardDetailModal forcePass UI + 报告标注）、AI 会话双模式、执行中实时日志、拆解知识增强（MetaRag + 项目记忆）、Sprint 状态机与激活事务。

### 功能优先级建议（与架构三批路线并行）

1. **A1 内置 RAG 接入拆解/会话**（接线即可，无需新建能力）
2. **B1 派发队列 + 全局并发/预算闸**（成本安全的硬需求）
3. **C1 归档/回收站**（长期使用的卫生底线）
4. **A2 卡片定时派发**（打通既有 cron）
5. **B2 卡片依赖** → **A3 导出备份** → **D1 通知补全** → **D2 入站 webhook/GitHub 源**

---

*附：四路调研原始报告（后端/安全、前端、数据层、执行管线）的完整证据均在本文各条目的文件:行号中可复核。*
