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

## 建议优化路线（三批，未动手）

| 批次 | 内容 | 预估 |
|---|---|---|
| **1. 安全止血** | 默认绑 127.0.0.1；git commit 改无 shell spawn；`isSafeVerifyCommand` 接到交付门 + `runVerification` 过滤环境密钥；`*_api_url` 写入校验 | ~半天 |
| **2. 正确性** | 迁移重建补事务 + files 列；拆解/结算/deleteSprint/deleteKnowledgeDoc 包事务；verify 失败对测试/构建类标准机械判不过；interrupted 卡片即时结算；pipeline 写 run 日志；FTS 接线或删除 | ~1 天 |
| **3. 体验与债（渐进）** | hash 恢复项目选中；轮询统一到 SSE 广播 + 消灭重复实例；App 时钟下沉 + 关键组件 memo；错误中间件 + zod + PATCH 白名单；429 指数退避；Claude 成本进 metrics；execSync 异步化；巨石文件按职责拆分（最后做） | 按需 |

---

## 附 — 功能缺口评估（只调研）

> 前文聚焦架构/安全/质量；本节从**产品功能**视角补缺。每条均已核实（标注证据）；已实现的能力不列入（见节末"不缺清单"）。

### A. 能力已建、但没连线（接线成本最低、收益最高）

| # | 缺口 | 证据 |
|---|---|---|
| A1 | **内置知识库不参与看板**：AI 拆解与会话接地只走 MetaRag + 项目记忆，而自建知识库（knowledge_docs/doc_chunks/vec_chunks + `/api/knowledge/rag/search` 完整检索 API）**与看板零打通**——用户自己沉淀的文档反而不被拆解引用。两套 RAG 并存、互不相通 | pipeline.ts:67 只调 queryExternalKnowledge；knowledge.ts:157-173 有完整内置检索 API |
| A2 | **cron 与看板不通**：cron 只服务抓取任务（targetTask 模板），卡片不能配置定时派发、迭代不能配置定时开启/收尾 | cron_schedules 表无 board/card 字段 |
| A3 | **看板无导出/备份/导入**：卡片、迭代、验收历史锁死在 data.db；知识库有 export，看板没有；换机器/分享/归档无通路 | board.ts 63 端点无 export/backup |

### B. 执行编排

| # | 缺口 | 证据 |
|---|---|---|
| B1 | **卡片级派发无队列/并发闸**：run 内子任务有 maxParallel=3，但多卡同时派发 = N 个 claude 并行——无全局并发上限、无排队、无跨 run 全局预算（$ 预算仅单 run 维度），连点几张卡即真实成本失控 | board dispatch 路径无并发检查；预算参数仅单 run |
| B2 | **无卡片间依赖**：运行级子任务有 dependsOn 串行化，但看板卡片之间没有阻塞关系（"A 完成才可派 B"） | cards 表无 depends_on/blocked_by |
| B3 | **interrupted 无恢复入口**：run 层有 interrupted 状态与恢复语义，但卡片被打断后没有"从断点继续"按钮，靠 6h watcher 兜底判失败 | board.ts:70-74（架构 P1-7 的功能面） |

### C. 迭代管理

| # | 缺口 | 证据 |
|---|---|---|
| C1 | **无归档/回收站**：done 卡永久堆在板上（可过滤但无归档区）；删除仅 confirm 无 undo | cards 表无 archived/deleted_at |
| C2 | **无迭代度量**：有甘特图与 0%·x/y 进度，但无周期时间（cycle time）、吞吐量、燃尽图——迭代结束无法复盘 | getBoardStats 仅 total/done/progress/remaining_days |
| C3 | **无批量操作**：不能多选卡片批量改状态/移迭代/删除 | 前端无多选交互 |

### D. 通知与外部集成

| # | 缺口 | 证据 |
|---|---|---|
| D1 | **通知单向且只报忧**：仅失败/验收未通过推飞书；成功待复核、迭代完成、每日摘要均无；无通知开关/静默时段配置 | notify.ts 仅两处调用（pipeline.ts:255、283） |
| D2 | **无入站触发**：除 lark 事件监听外，没有 webhook API 让外部系统（GitHub issue、CI 失败、表单）直接建卡；连接器抽象只有 cli/local 两个实现，GitHub/GitLab/Jira 源未做 | taskSources.ts CONNECTORS 仅两项 |
| D3 | **飞书双向闭环未完成**：task scope 未授权，回写/状态回流未实测（runbook §2 遗留） | runbook 2026-09-30 记录 |

### E. 验收与质量的功能面

| # | 缺口 | 证据 |
|---|---|---|
| E1 | **验收无机械模式与模板**：无验收标准自动通过、verify 失败可被 LLM 判定无视（架构 P1-3 的功能面）；验收标准每次拆解重造，无模板库（tech_templates 有技术模板、无验收模板） | pipeline.ts:157-193 |
| E2 | **无验收历史**：卡片只存最近一次 acceptance_results，重试后上一轮判定被覆盖，无法看逐轮改进 | cards 表单值字段 |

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
