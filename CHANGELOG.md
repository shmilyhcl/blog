# Changelog

本项目的重要变更记录于此文件。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
按日期组织（个人项目，未采用语义化版本号）。

## 2026-11-14 — 拆解确认闸（⑥）+ 会话转卡片（⑦）

- **⑥ 拆解确认闸（"不盲目"延伸到拆分质量）**：设置 `kickoff_confirm_decompose=1` 时，启动流水拆解完成后**不派发**——多角色 DAG/单卡均标「🔬 拆解待确认」，飞书摘要提示确认入口；卡片详情新增「确认拆解并派发」按钮（`POST .../cards/:id/dispatch-children`）：就绪子卡立即派发、DAG 依赖挡住的（qa/deploy）留给事件驱动自动推进，父卡摘要与 fleet 事件同步更新。默认关（自动流保持）
- **⑦ 会话转卡片**：AI 会话抽屉新增「转任务卡片」按钮——标题取最后一条用户消息、描述携带最近 6 条对话摘要，确认后建卡（tags: from-chat），进入就绪门→拆分→派发的标准流水；就绪门会先评估上下文是否足够
- 测试 +1 例（确认闸两态：门开不派发+标记、确认后派发），全量 **487/487**，tsc+build 绿

## 2026-11-13 — 真环境验证 + 结算互斥锁 + K0 定时触发 + 部署审批卡片 + 舰队事件流

- **真环境全链验证（最重要）**：注册真实 SSH 节点（172.30.0.137）→ 真实卡片跨机派发。抓到并修复 4 个 mock 永远抓不到的问题：① 目标机无 Node.js 导致 claude 脚本无法执行（改用官方原生安装器，自包含二进制）；② E8 危险拦截误判（失败 run 的 claude_text 日志恒为 isSafe=false，改为精确匹配「危险操作标记」消息）；③ macOS probe 对绝对路径的 `which` 误报（改 `command -v`，实测在线 274ms）；④ 派发 run 默认 120s 超时对真实远程执行太短（dispatch 补 maxTime: 600）。最终阻塞=目标机 glm-5 凭据过期（401），已在卡片写明处置路径，凭据属用户域
- **结算互斥锁**：gitTreeMutex（每工作目录 FIFO promise 链）——task-context 自动补、联调 merge、脏工作区提交三处全部持锁，消除并发结算切换分支互相踩踏的隐患
- **K0 定时触发（主动性最后一环）**：`kickoff_auto_enabled/kickoff_auto_time/kickoff_auto_boards` 三设置项，fleet 定时器内到点自动跑启动流水（当日一次，先标记后异步执行防重触发）
- **部署审批卡片自动发**：验收通过且审批门开 → createReleaseApproval 自动推飞书审批卡片 + 卡片评论「待审批」+ fleet 事件；执行入口仍为看板按钮（webhook 机器人收不到按钮回调——已知边界，需飞书应用回调服务器才能闭环，已标注）
- **舰队事件流（自主行为审计）**：fleet_events 表；E8 重试/Watchdog 停滞/就绪门 等待/解除/K0 流水/部署结果/记忆提炼 7 个决策点写入；`GET /api/fleet-events`；发行中心顶部可折叠事件列表（分类着色，30s 自动刷新）
- 全量 483/483，tsc+build 绿

## 2026-11-12 — M5 舰队批次：Watchdog/换机重试/真实额度/分角色画像/定时心跳

- **Watchdog 卡死检测（E6）**：watchdogService 每 5min 扫 running runs，无日志增长超 `watchdog_stall_minutes`（默认 15）→ 卡片标「疑似停滞」+ 飞书推送；同一 run 每小时最多提醒一次（通知纪律），绝不自动终止（终止权在人）
- **E8 断供自动换机重试（上限 1 次）**：settle 失败路径检查 runs.card_id 失败计数——首次失败且非危险拦截时，selectBestNodeForCard 新增 excludeNodeIds 排除刚失败的节点自动重派；危险标记 run 绝不重试；二次失败等待人工
- **真实额度回流**：usageSyncService 在节点机执行 ccusage（installed 优先/npx 回退），括号配平扫描器解析 `{daily:[…],totals}` 任意包裹形状（period 字段、agent=all 聚合行、本地时区今日），真实 tokens/cost 覆盖估算（GLM 等未定价模型 cost=0 时保留估算）；节点操作栏「⟳↓ 同步真实额度」按钮 + `POST /api/agent-nodes/:id/usage-sync` + 心跳期 `usage_sync_auto=1` 自动模式
- **分角色画像**：node_role_stats 表（node×role：成功/失败/均时/tokens）；runAgentNodeStep 终态 + settle（深度流水线路径）按 card.agent_role 累计；selectBestNodeForCard 评分改用「该角色成功率+速度」替代全局成功率（无历史回退）；GET /agent-nodes 暴露 role_stats；发行中心角色徽章显示胜率百分比（悬停看 成/败/均时）
- **runs.card_id 迁移**：派发透传 cardId 入 runs——E8 计数与画像的数据底座
- **定时心跳**：startFleetTimers（server 启动钩）双定时器 watchdog 300s / heartbeat 300s（SSH 节点探活刷新状态），设置项 watchdog_interval_sec / heartbeat_interval_sec
- 测试 +7 例（停滞通知去重/新鲜 run 不误报/画像评分+E8 排除/ccusage 解析两态/E8 重试一次+危险不重试），全量 **483/483**，tsc+build 绿，live 冒烟：本机真实额度回流 2.72 亿 tokens/$0.83、fleet 定时器启动确认

## 2026-11-12 — 发行中心提示与排障引导完善

- **M-C6 记忆治理**：①账本追加前 bigram-Dice 去重（阈值 0.6，同类教训不再重复膨胀）；②「整理账本」手动按钮（memoryConsolidation：LLM 合并重复/退役被推翻决策并标注取代来源，代码确定性重建格式，.bak 备份，LLM 失败 fail-closed 原样保留）；③活动栏「🧠 项目记忆」面板（L3 全局记忆编辑 + L2 双账本只读 + SOP 索引；`GET/PUT /api/boards/:id/memory*`、`POST .../memory/consolidate`）；④结算校验卡分支 task-context.md：Worker 忘写时由代码从卡片+提炼自动生成/追加并 commit（先切卡分支完成后恢复工作树），跨机接力前情不再依赖模型自觉；⑤决策注入标注「新旧冲突以最新为准」。测试 +4 例（去重/整理三态/settle 全链含分支自动补），全量 **476/476**
- 发行中心扫描区新增**「接入新机器？三步接入 + 常见报错排查」折叠指引**：裸机到舰队的标准路径（开 SSH → ssh-copy-id 免密 → 扫描/安装/注册）+ 8 类真实踩坑对照（Connection refused/Permission denied/Host key/timed out/扫描为空/npm not found/EACCES/404）
- **安装端点失败返回分类建议**（`hint` 字段）：公钥未授权/EACCES npm 权限/目标机无 Node/SSH 未开/指纹冲突/镜像源缺包，UI toast 直接带「建议：…」
- **probe 消息可行动化**：「本机未检测到可执行文件 X」→ 追加「可到发现区一键安装」；远端缺命令 → 指向扫描远程安装；SSH 连接失败按类别追加处置建议（公钥/服务未开/指纹/网络）
- 全量 472/472，tsc 绿

## 2026-11-11 — 三层记忆体系（M-C1~C5 全量落地）

对标 DSH（预算+淘汰哲学/Inline&Spill）、Manus（五诫）、Hermes（有界分层记忆/经验习得）、Letta（两级记忆）的设计，见 [context-memory-design.md](docs/context-memory-design.md)：

- **L1 任务记忆上分支**：Worker 硬性协议在卡分支维护 `task-context.md`（需求要点/关键决定/遗留问题/验证方式 + 结束前追加轮次记忆）；派发时 `readTaskContextFromBranch`（origin tip 优先/本地兜底，自包含 git show）自动读回注入——跨机接力恢复前情零分发
- **L2 项目账本**：board 工作目录 `memory/DECISIONS.md`（定了的事，卡兹克模式）+ `memory/LESSONS.md`（踩坑账本，append-only 保留 wrong turns）；**judgeAcceptance 同调用提炼** memory_notes（recap 模式，失败轮次也提炼），settle 落账本 + RAG 入库（category `memory/<board>`，归档层可检索）；decompose/buildTargetGoal 双注入（预算 tail 取最近条目）
- **L3 全局记忆**：设置项 `memory_user_md`（用户铁律/偏好），所有派发与拆解 prompt 的最前缀稳定段
- **M-C3 预算纪律**：buildTargetGoal 分段预算（记忆 2.8k/描述 4k/清单 2k/任务记忆 2k/验收 4k），超限段经 onSpill 落卡片评论（零丢失）+ 截断标记；稳定段前/变化段后
- **M-C4 重述目标**：agentRunner 续跑轮次开头注入一行 `[目标重述]`（防 lost-in-the-middle）
- **M-C5 经验习得**：验收成功且流程可复用 → 自动沉淀 `memory/skills/<SOP>.md`（hermes 式，重名跳过），拆解时注入 SOP 索引
- 测试 +7 例（账本读写/tail 预算/SOP/分支任务记忆真实 git/记忆前缀与 spill/settle 全链提炼落盘），全量 **472/472**，tsc+build 绿

## 2026-11-11 — 流程审计补洞：异常推送全覆盖 + Antigravity 收编

- **发行中心安装协助**（发现→安装→注册闭环）：DISCOVERY_CANDIDATES 带已核实的官方安装命令（claude/codex/gemini/qwen/dsh/codebuddy/antigravity 的 npm 包名 + hermes 官方脚本，均经检索核实）；`POST /api/agent-discovery/install` 本机/远程执行白名单安装命令（spawn 异步 5 分钟超时，绝不阻塞事件循环；远程走 SSH+PATH 增强）；远程扫描响应新增 `missing` 列表（未发现的 CLI 可直接点装）；UI 候选卡与远程缺失区均有安装按钮+确认框。冒烟实测：本机一键装上 codex 0.167.1（`added 2 packages in 18s`）

- **就绪门（主动、智能、不盲目）**（`readinessGate` + K0 接入）：启动流水拆分前**一次批量 LLM 调用**评估全部候选「上下文是否足够开工」（目标/在哪做/约束/怎么验收，从严判断）——不清晰的卡置 `clarify_state='waiting'`、具体问题写卡片评论 + 飞书汇总、**绝不派发**；上下文随评论渐进积累，下轮流水自动复核 ready 即自动解除并继续；卡片详情新增「重新评估上下文」按钮（`POST .../cards/:id/clarify`）带全部评论即时复评；门禁自身失败 fail-open 不成为新单点故障。`cards.clarify_state/clarify_questions` 迁移 + PATCH 白名单；测试 +6 例（gate 解析/fail-open/复评两态/流水门禁/渐进续跑），全量 459/459
- **飞书评论自动回流**（`feishuCommentFlow`）：飞书任务讨论区回复自动进入卡片评论（就绪门的上下文通道）——通道①任务源同步后拉取 task-v2 评论（需 `FEISHU_APP_TOKEN`/`LARK_ACCESS_TOKEN`，best-effort 无 token 静默跳过）；通道②`POST /api/feishu/comments` 接收端点（card_id/external_ref/task_guid 三种寻卡，author+content 去重）；等待中的卡收到补充只更新摘要提示（额度纪律：绝不自动烧 LLM）；测试 +6 例，全量 465/465
- **K0 项目启动流水**（`projectKickoffService` + `sprintService`）：活动栏「🚀 项目启动流水」一键跑完 ①拉取飞书待办（syncAllBoardSources，失败不阻塞）→ ②Sprint 归置（ensureActiveSprint：活跃→激活最早 planned→新建日期 Sprint）→ ③就绪门 → ④逐卡拆分（auto 规则：跨端信号走多角色 DAG，否则单卡拆解；候选过滤保证母卡/子卡永不重复拆）→ ⑤就绪任务派发 Worker（节点池=本项目启用节点）→ ⑥监督结算全自动 → ⑦Sprint 内全部 done 自动完结+飞书播报（maybeCompleteSprint 挂结算钩）→ ⑧飞书汇总。护栏：串行拆分防 1 RPM 限流、`kickoff_max_decompose` 每轮上限（默认 5）
- **任务管理八段流程审计**（分析/增强/拆分/负载均衡执行/轮询/异常推送/验收/成功推送）：7.5 段已有实现，异常推送存在两处静默失败——补齐：① watcher 级终局异常（run 中断/被删/6h 超时兜底）原 `finishDispatch` 只改卡片状态不通知，现失败时推飞书；② 排队卡片派发启动失败（节点全满/路由错误）原只置 review，现推飞书（`boardDispatchQueue.processNextInQueue`）
- **Antigravity 收编进发现目录**：官方 CLI 命令名 `agy`，有正式无头模式 `agy -p`（[headless 文档](https://antigravity.google/docs/cli/headless)）；本机已装 v1.1.25（~/.local/bin/agy），`DISCOVERY_CANDIDATES` 新增 antigravity 条目（binary `agy`，headless `-p`），发行中心扫描即可发现注册
- 全量 450/450 测试 + tsc 保持绿

## 2026-11-10 — 多机舰队四连：跨机接力 / 统一发现注册 / 联调编排 / 部署矩阵

对标 DeepSeek《Super-agent 设计探索》评估后的第一个实施批次（计划见 `docs/fleet-orchestration-plan.md`）：

### ① M1 跨机接力「分支即上下文」（修真 bug）
- **修复 SSH 节点跨机丢提交**：远端开跑命令原为 `git checkout -B <分支>`（只 fetch 不指定起点），上一台推到远端分支的新提交下一台拿不到——改为 `checkout -B <分支> origin/<分支>` 优先远端 tip，分支不存在才新建
- **硬性 commit/push 协议**进派发目标提示（结束前 add→commit→push，跨机接力与下游联调依赖远端最新）
- **结算前自动补提交**（`ensureCleanWorktreeCommitted`）：脏工作区自动 add/commit/push 后再走验收，杜绝"验收读到旧代码/下一台拉不到改动"

### ② M2 发现/注册 vs 使用分层
- **统一注册表**：`DISCOVERY_CANDIDATES`（claude/codex/gemini/qwen/dsh/codebuddy/zcode/trae/hermes/pi/kimi 的无头参数与配置目录）+ `getExecutorDefaultArgs` 单一事实源，`agentFleetService` 硬编码 flags 移除
- **发现端点**：`GET /api/integrations/agent-discovery/local`（本机 PATH+配置目录扫描、版本、已注册排除）、`POST /agent-discovery/remote`（SSH 扫描远端装了哪些 CLI）、`GET /ssh-hosts`（~/.ssh/config 主机建议）
- **发行中心 UI**：新增「发现新 Agent」区（本机候选一键注册 / 远程扫描逐个注册）、执行器下拉改动态目录
- **删除死组件 AgentFleetModal.tsx（-595 行）**：共享元数据迁至 `fleetMeta.ts`；项目侧唯一入口 BoardAgentBindingModal 本就是只读选用，分层边界从此清晰

### ③ M3 联调编排器（merge 是代码的事，模型只修问题）
- 新 `src/services/integrationOrchestrator.ts`：qa/deploy 卡派发前确定性执行 fetch → 检出联调分支（远端 tip 优先）→ 逐个 `merge --no-ff` 上游卡分支 → push
- **冲突**：`merge --abort` 回滚 + 卡片置 review + 飞书通知 + 拦截派发（模型不再即兴发挥合并策略）
- 合并摘要注入 targetGoal【联调合并状态】，明确告知模型勿重复合并；挂载点为 `executeCardDispatch` 唯一漏斗（手动派发/自动推进/排队补发全覆盖）

### ④ M4 部署矩阵
- `cards.deploy_targets`（JSON：[{node_id, working_dir, command}]）+ 迁移 + 卡片 CRUD 透传
- 新 `src/services/deployMatrixService.ts`：逐台执行（SSH: `cd <目录>; (<命令>)`；本机: `sh -c`），结果写卡片评论 + 飞书汇总，纯命令零 LLM
- `POST /api/boards/:b/cards/:id/deploy` 手动触发；验收通过自动执行仅当 `deploy_requires_approval=0`（默认审批门开）
- 卡片详情新增部署矩阵编辑器（节点/目录/命令行编辑 +「执行部署矩阵」按钮）

### 测试
- 新增 10 例：SSH checkout 远端 tip 断言、注册表参数解析（gemini→`-p`）、commit/push 协议注入、**真实 git 仓库**的联调合并/冲突回滚（工作区必须干净）、部署矩阵成功与异常路径（节点缺失降级）
- 顺带修复晨报日期炸弹：`sendTrendingDigest` 记账改用调度 tick 时间（原用真实时钟，写测试次日必红）
- 全量 450/450 通过，tsc 严格模式零错误

## 2026-10-28 — 个人场景三连：信息源定时晨报 / 小说连续性账本 / 验收自动 PR

按个人使用优先级（信息获取 → 写作 → 开发）补齐的三组能力：

### ① 数据获取：定时晨报 + 收藏入库闭环
- **信息源定时晨报**（新 `src/services/dailyDigestService.ts`）：每日到点自动抓取全部热点平台 → 跨源去重（标题 bigram Dice 相似度 > 0.6 判重）→ 关键词过滤（命中过少自动补充其他热点）→ 按平台分组推送飞书（复用静默时段逻辑）；每分钟 tick、每日最多一次、失败记当日防重试风暴。设置项 `trending_digest_enabled/time/keywords/platforms/per_platform`，热点中心弹窗新增 🔔 晨报设置面板（开关/时间/关键词/立即发送），`POST /api/trending/digest/send` 手动触发（冒烟实测 9 平台去重 24 条推送成功）
- **看板晨报同时可调度**：`board_digest_enabled/board_digest_time` 到点对全部看板推送每日摘要（与手动 `POST /:boardId/daily-digest` 同一实现，路由改为复用 `sendBoardDailyDigest`）；顺带修复「今日已交付」按 UTC 日统计的语义错误（卡片存 UTC ISO、晨报按本地日，`localDayOfIso` 换算）
- **trending 入库补上向量化**：`saveItemToKnowledge` 原来只插行（`hasEmbedding` 恒 0，检索不到！）——补调 `collector.ingestDocument` 完成分块+嵌入，返回 chunks/ingestError
- **采集条目入库**：新 `POST /api/knowledge/from-collected`，数据抓取面板的 collected_items（正文已在库）直接建 RAG 文档并向量化

### ② 写作：章节连续性账本
- **前情摘要 + 伏笔账本**（story.ts）：整本生成的每章由同一次 LLM 调用顺带产出 `recap`（50-100 字本章事件）与 `foreshadowing`（新埋伏笔），写入 `continuity.json`；下一章 prompt 注入**最近 3 章摘要 + 未回收伏笔清单（上限 10 条）**，长篇人设漂移/伏笔丢失有了机械防线；断点恢复自动补账本（旧章节无 recap 也登记占位），纯降级不破坏既有流程
- **save-chapter 改稿保护**：覆盖保存前自动留一份 `.bak`，重写不再丢旧稿

### ③ 开发：验收通过自动建 PR
- **`auto_pr_on_acceptance=1` 后**：卡片验收通过 → 结算链自动 `git push -u origin <head>`（走 runProjectGitCommand 元字符拦截 + argv spawn）→ `gh pr create`（已存在则定位既有 PR）→ PR 链接写进飞书通知与 run 日志；push/gh 失败不阻断结算（卡片照常 done，通知带失败原因）；基线分支可配 `auto_pr_base_branch`（默认 main）

### 测试
- 新增 14 个单测（dailyDigestService 7 / story.continuity 4 / pipeline 自动 PR 3），全量 **440/440** 通过、`tsc --noEmit` 与 `npm run build` 通过、启动冒烟 + 晨报端点实测成功（devServerService 一例并发时序抖动单独重跑通过，与本次改动无关）

### 文档体系
- 新建 `docs/` 五份常驻文档：**architecture.md**（架构设计：模块分层/子系统/数据层/安全模型/已知债）、**deployment.md**（部署：本地/Docker/环境变量全表/备份/安全自查/CI）、**usage.md**（三场景使用手册 + 设置项速查表）、**key-flows.md**（八条关键流程时序，标注源码入口与排障点）、**TODO.md**（待验证清单/P1-P3 路线图/明确不做项）；verification-runbook.md 增补 §7（2026-10-28 新功能验证项）；双语 README 增加文档索引；architecture-review.md 保留为历史审计快照不再更新

## 2026-10-27 — 工程化交付（Docker/CI/双语 README）+ 执行器扩展与隔离 + PR API 化

对标主流开源（vibe-kanban / OpenHands 等）评估后按优先级补齐的四个批次：

### 批次1：工程化交付
- **Docker 部署四件套**：多阶段 `Dockerfile`（构建期 vite+esbuild、运行期仅生产依赖 + git；`INSTALL_AGENT_CLIS=1` 默认预装 claude/codex CLI；非 root 用户、healthcheck）、`.dockerignore`（排除密钥与本地状态）、`docker-compose.yml`（端口默认只绑宿主机 127.0.0.1、`AUTH_TOKEN` 必填校验、data/uploads/agent-projects 命名卷）
- **服务器启动加固**：绑定**任意非环回地址**（不再只识别 0.0.0.0/::）且未设 `AUTH_TOKEN` 时**拒绝启动**，需显式 `ALLOW_INSECURE_BIND=1` 才放行并告警
- **GitHub Actions CI**：push/PR 触发 `tsc --noEmit` + 全量单测 + Docker 镜像构建验证
- **双语 README**：新英文 `README.md`，原中文版迁至 `README.zh-CN.md`，均补充 Docker 部署与扩展性文档
- `.env.example` 补齐 HOST / AUTH_TOKEN / ALLOW_INSECURE_BIND / DISPATCH_DOCKER_* / FEISHU_WEBHOOK

### 批次2：执行器配置化 + PR 真实创建
- **自定义执行器（零代码接入）**：`custom_agent_executors` 设置注册任意 CLI Agent（id 校验 `^[a-z0-9][a-z0-9_-]{0,31}$`、与内置冲突拒收、command 首词为二进制其余为前置参数）；派发链路 4 处硬编码 `['claude','codex','pi']` 校验全部改为 `isRegisteredExecutor`
- **PR 经 gh 真实创建**：`createPullRequestViaGh` 在卡片工作目录 `gh pr create`（argv 传参不进 shell；已存在时经 `gh pr view --json url` 定位既有 PR；未推送分支给出 push 提示）；PR 弹窗新增「gh 直接创建 PR」按钮（保留用户编辑后的标题/正文），成功后显示绿色 PR 链接，失败回落网页 compare 链接

### 批次3：派发可选 Docker 隔离
- **`buildGenericAgentCommand` / `resolveDockerIsolation`**：设置 `dispatch_docker_image`（或 env `DISPATCH_DOCKER_IMAGE`）后，通用执行器派发包裹为 `docker run --rm -i --user <uid>:<gid> -v <workdir>:/workspace -w /workspace [extra] <image> <cli>`；容器环境刻意最小化（密钥经 `dispatch_docker_extra_args` 的 `-e` 显式注入）；Claude 深度监督流水线保持宿主机执行

### 测试
- 新增 `agentExecutors.test.ts`（8 例：自定义解析/注册判定/Docker 包裹/配置解析）与 `pullRequestService.test.ts` gh 创建 5 例；全量 426 单测通过、`tsc --noEmit` 与 `npm run build` 验证通过（Docker 镜像构建由 CI docker-build job 首推验证）

## 2026-09-20 ~ 09-28 — 看板连接层（外部任务源 / Agent 执行器 / 验收管道）+ 全库安全加固

## 2026-09-30（三）— 失败日志直达 + 执行中实时日志 + failover 死锁修复

- **日志入口修复**：卡片「失败/已完成 ✕ 日志」原本链到 `#/console`（系统控制台根本没有运行日志，坏链）——改为直接打开卡片详情弹窗并**自动展开日志区**；执行中态的失效链接移除
- **执行中实时日志**：详情弹窗在 run 执行期间每 3s 拉取日志流内嵌展示（终端风格 + 自动滚底 + 条数提示），跑的十几分钟不再是黑盒；run 结束后日志无缝衔接至完成/失败态折叠区（不重复拉取）
- **LLM failover 死锁修复**（runbook bug A）：供应商失败切换只在**同协议家族**内选已配置备选——不再把 google-gemini（GenAI 协议、依赖 env base_url 与独立模型名体系）当 OpenAI 兼容供应商的兜底，避免切过去后 URL/模型名不自洽 404 且被持久化不自愈；无可用备选时保持当前供应商（失败如实呈现为 429），新增 3 个死锁场景单测

## 2026-09-30（二）— 看板卡片级迭代管理

- **卡片迭代下拉**：画布卡片上的静态 Sprint 徽标升级为就地下拉——Backlog + 全部迭代（启用迭代标 ● 置顶、已完成沉底），选中即保存；徽标按目标迭代状态着色（active=indigo / planned=slate / completed=emerald），未归属显示中性「＋ 迭代」；详情弹窗 Sprint 下拉同步 ● 标记
- **新建卡片默认迭代**：侧栏筛选选中优先 → 兜底看板启用（active）迭代 → 无则留 Backlog（纯函数 `pickDefaultSprintId`，含单测）

## 2026-09-30 — 看板逻辑补全（客观验收 / 状态回流 / 安全网 / 通知）

- **验收门接客观验证**：卡片新增 `verify_command`（AI 拆解自动建议 + 手动可改，`isSafeVerifyCommand` 守卫拒绝链式/重定向/解释器/破坏性形状）；验收时在 run 工作目录真实执行（复用 `runVerification` 5 分钟超时），退出码与输出作为客观证据注入验收员，并在提示词中明确"客观结果优先于 Agent 口头汇报"
- **连接器状态回流**：fetchCommand 输出支持 `status` 字段——外部关闭（done/closed/completed/finished/cancelled/archived）→ 本地卡片自动归档；外部重开 → 重新打开；终态任务导入直达 done
- **同步失败指数退避**：失败计数收敛在 `syncTaskSource`（手动/轮询同一事实源），连续失败使轮询间隔翻倍、上限 30 分钟，成功即清零
- **通用执行器安全网**：codex/pi 无进程内监督，"成功"输出经 `findDangerousMarkers`（复用 safetyRules 危险模式）扫描，命中高危标记判失败等待人工复核
- **验收结果飞书通知**：新 `integrations/notify.ts` 复用 `feishu_webhook_url`，验收未通过 / run 失败时推送卡片
- **AI 会话卡片上下文**：`POST /api/assistant/chat` 支持 `cardId`，注入卡片标题/描述/验收标准/子任务清单
- 看板空态补三步引导文案

### 看板连接层（新增 `src/integrations/`）
- **外部任务数据源**：连接器抽象——`cli` 约定（fetchCommand 输出 `[{ref,title,description,url}]` JSON，updateCommandTemplate 以 `{ref} {status} {summary}` 回写）与 `local` 本地项目记忆（技术栈/约定/上次进度/最近失败 → 候选任务）；手动同步 + 30s 调度轮询自动导入，按 `external_ref` 去重并增量更新已导入卡片
- **飞书一键接入向导**：预设驱动（`sourcePreset_feishu` 可覆盖全部命令模板）——CLI 状态检测 → 一键安装 → 扫码授权（spawn 登录命令流式捕获，提取授权 URL 服务端生成 PNG 二维码）或在线授权一键打开 → 一键建源
- **本地 Agent 执行器**：PATH 扫描 claude/codex/pi（30s 缓存，`agentExecArgs_<id>` 可覆盖参数）；claude 走深度监督流水线，其余走通用 spawn 适配器（stdin 提示词、密钥过滤环境、超时 SIGTERM→SIGKILL）
- **拆解与验收管道**：LLM 把卡片拆为待办清单（写入 checklist）+ 验收标准（MetaRag/项目记忆可选增强）；run 结束后验收员逐条判定，结果持久化到卡片（✓ x/y 徽标），未达标 → review 且下次派发自动注入失败条目；watcher 结算后经连接器回写外部任务源
- **外部知识库 MetaRag 适配器**：`metarag_base_url/api_key/kb_ids` 配置，RAG 问答与拆解可检索外部知识库，失败优雅降级

### 看板交互简化
- 卡片标题/描述**点击即改**（画布就地编辑，Enter/失焦保存）；详情弹窗全部字段**自动保存**（去掉保存/取消按钮与脏确认），清单项点击重命名；新卡片连续录入不关输入框
- 卡片 5s 静默轮询（内容无变化跳过渲染、页面隐藏暂停）+ 数据源同步后即时刷新——导入/执行完成/验收结算即时上墙
- Board 级项目工作目录（创建表单 + 卡片内编辑）；派发兜底链 body → board → `agent-projects` 沙箱，Agent 永不跑在编排器仓库内
- AI 会话双模式（Claude CLI 连续会话 / 模型配置直聊 + 可选知识库接地），回答一键存为卡片；页脚端口不再硬编码

### 安全与可靠性加固（server / agents / tools / db）
- 修复 `/api/project/*` 任意文件读（治理根 + realpath 双重校验）、`/api/settings/kv` 密钥明文（脱敏 + 防回写覆盖）、`/api/provider/models` SSRF 密钥外带、story save-chapter/export 路径穿越
- 恢复派发按 `agentType + agentMode` 双维匹配（修复 simulated 被劫持进 claude-real）；修复 Jest 输出被误判测试失败；task 步骤补 maxTokens 限额
- `llm.ts`：fetch 120s 超时；仅 5xx 重试且带退避（修复 first-500 导致一切错误误重试）；熔断重写为按 provider 计数 + 5min 冷却 + 跳过未配置 key（不再回摆到失败者）
- 子进程：spawn `error` 事件结算 round promise（claude 未安装不再永久挂起）；SIGKILL 升级；删 run 先杀子进程；`sub_tasks` 外键补 ON DELETE CASCADE（含老库重建迁移）；bash 进程组收割 + 环境变量密钥过滤
- mcpserver：Dev.to 重试真实生效（内层吞错修复）且空结果不缓存；HN 抓取超时；错误伪条目不再写入 collected_items
- 安全规则：LLM 兜底评审改 **fail-closed**；bash 白名单移除 `node/python/echo` 等解释器前缀（封编码/内联执行绕过）
- RAG：`initVectorStore` 启动接入 + 惰性兜底表 + sqlite-vec 真正加载（修复 vec0 不支持的 `distance_metric` 选项与 esbuild CJS `import.meta` 问题）；文档删除三表清理
- 并行子任务：`selectNonOverlappingBatch` 文件重叠互斥（通配任务独占批次）+ 合并互斥锁；`git apply` 冲突**响亮失败**（废除后写者胜覆盖）
- `runClaudeRealAgentStep` 拆分为 10 个阶段函数（约 900 → 200 行）；清理死代码群（config.ts、连接池死复用路径、checkLimits、dbTransaction 等）；story 导出任务持久化（重启恢复，续写跳过已生成章节）；e2e 工具数断言更新

## 2026-09-13 ~ 09-19 — Agent 流程优化（五阶段贯通 / 需求确认闭环 / Cron 治理）

基于对全部 Agent 的「流程」专项审查实施（与 beb5a1c 审计提交叠加，无冲突）：

### Developer Agent
- **Simulated 形态接入前置管线（方案 A）**：新增 `runPreliminaryPhases`（在线调研 → 需求分析自动确认 → 架构设计文档 → 任务分解）+ 编排侧 `generateDesignDoc`（claude-real 由 Claude 子进程写 design.md，simulated 无子进程故由 LLM 直接生成并经 `reviewDesignQuality` 评审）；默认形态从裸循环升级为与 claude-real 同语义的五阶段流程，todo 清单同步推进，幂等（`prelim_<runId>` 标记）
- **修复需求确认死循环**（由 tsc TS2367 暴露）：恢复块检查 `run.status === 'awaiting_requirements_confirm'`，但入口守卫已把 status 收窄为 'running'——恢复块在两个 Agent 中都是死代码；claude-real 确认后重入首轮会重新分析未变化的目标并再次暂停（无限确认循环）。修复：确认标记持久化为 `reqConfirmed_<runId>` 设置，两个 Agent 的分析阶段据此跳过重复分析；claude-real 的需求/调研注入移至 prompt 装配点（从 planDoc + `research_<runId>` 设置读取），删除死恢复块

### Task Automation Agent
- **修复确认后卡死**：确认端点此前无条件派发 `runClaudeRealAgentStep`——task-automation run 被送入错误执行器，入口守卫直接 return，run 永远停在 running。现按 `agentType` 派发正确执行器
- 确认后的需求（planDoc）注入决策 prompt（此前仅写日志即丢弃）；首轮分析标记从内存字段改为持久化设置

### Cron 调度
- **限额校准**：`maxTokens 10000→100000 / maxTime 60→300 / maxChats 5→8`——旧值按字符估算时代校准，token 真实化后几轮触顶导致每 30s 一条失败通知
- **并发防护**：tick（30s）短于 run 最长寿命，同一调度最多 2 个并发 run；现在同调度存在 live run 时跳过本次 tick

### 并行子任务 Agent
- 失败自动重试一次（沙箱工作区在 executeSingleAgentTask 内重建，重入安全），二次失败才标记 failed

### Story Agent
- **SSRF 防护补齐**：`/api/story/fetch-url` 服务端抓取任意 URL 此前无内网过滤（Agent 工具面同场景有防护）；新增 `isInternalUrl()` 共享 helper（safetyRules 导出，两处同策略），实测内网 400 / 外网 200
- 大纲生成去重：`execute-project` 与 `export-novel` 共用 `buildOutline()`（原先两份相同 prompt 各自漂移）

### 卫生
- 删除 `awaiting_design_review` 死分支（人审已被自动通过短路，无 setter）；`AgentRun` 类型补 `uiStyle`，status/existingProject/techTemplate/uiStyle 的 `as any` 强转移除
- 评估后跳过 `cronScheduleId` 字段：前缀匹配的并发防护已满足需求，DB 迁移成本不划算

### Tests
- 新增 `isInternalUrl` 11 个用例（内网段/大小写/路径段不误判/子域名过度拦截属 fail-safe）；全套 195 个单元测试通过（含 beb5a1c 审计提交的 6 个新套件）；SSRF 防护经 HTTP 冒烟实测

## 2026-09-13 — 收尾轮（multi-agent 合并管线修复 / 卫生 / 测试补齐）

### Fixed
- **并行子任务合并管线时序 bug（实质缺陷）**：base 提交（`git init` + `add -A` + `commit`）原实现发生在 Claude 子进程运行**之后**，导致随后的 `git diff HEAD` 永远为空——三方合并从未真正触发，所有并行子任务都走「无文件变更」分支直接丢弃产出。修复：base 提交移至复制工作区之后、Claude 运行之前；运行后 `git add -A && git diff --cached HEAD` 生成真实变更 patch 再 `--3way` 合并回主目录。顺带加固：git 提交显式注入身份（`-c user.name/email`，沙箱无全局配置不再失败）、主目录合并前 `ensureGitRepo`、LLM 生成的子任务标题经引号转义后才进入 `git commit -m`（堵住 shell 注入口）

### Changed
- **仓库卫生**：删除根目录遗留的无关 demo `server.js`（users/jwt 应用，`npm run clean` 本就指向它）；`.claude/plans/eager-nibbling-clarke.md` 取消 git 跟踪（文件保留在磁盘，`.gitignore` 早已覆盖该目录）

### Tests
- 补齐 LLM 纯助手函数单测：`extractJsonFromLlm` 六种路径（直接解析 / ```json 代码块 / 散文内嵌对象 / 内嵌数组 / 非 JSON 回退 / 空输入回退）——回应此前评估「LLM 评审角色附属助手不可独立测试」的缺口；全套 155 个单元测试通过

## 2026-09-13 — 前端交互第二轮（日志过滤 / 窗口化 / 状态持久化）

### Added
- **日志流过滤**（开发者面板）：新增过滤栏——角色 chip（全部/思考/操作/安全/结果/系统）+ 全文搜索框，客户端派生即时生效（服务端 `?sender=`/`?q=` 能力此前从未被前端使用；因轮询本就全量拉取日志，客户端过滤无额外请求且响应更快），过滤时显示命中计数
- **长日志窗口化渲染**：默认只渲染最近 120 条，顶部「加载更早日志」按 300 条/次扩展——几百轮的长 run 不再累积上千 DOM 节点导致滚动卡顿；切换 run 时过滤与窗口自动重置
- **审批跨面板角标**：`/api/status` 新增按类型的待审批计数（`awaitingClaudeDev`/`awaitingTasker`），导航「开发者助手」「数据抓取」Tab 上出现脉动红点（hover 显示数量），run 卡在 `awaiting_approval` 时即使用户停留在其他面板也能被提醒

### Changed
- **Tab 位置持久化**：activeTab 同步到 `location.hash`（`#console` 等），刷新后停留在原面板且可直接通过 URL 定位

### Notes
- 交互验证依赖 tsc/构建/冒烟（`/api/status` 新字段已实测返回）；浏览器人工走查清单见交付说明（自动化视觉走查仍不可用：辅助功能权限未授予）

## 2026-09-13 — Agent 专项优化（门禁对称 / 真实用量 / 提示词对齐）

基于对全部 4 类 Agent + 内部评审角色的逐一评估实施：

### Developer Agent
- **Simulated 形态接入质量门禁**：`isTaskFinished` 的 LLM 自述必须先通过 `runQualityGate`（TypeScript 编译 / 测试 / 构建配置检查，评分制）才能 concludeRun——未通过则记录问题并继续循环修复，与 claude-real 形态语义对齐（非代码任务自动跳过门禁）。消除了此前「同一 Agent 两种形态完成可信度完全不同」的最大不对称
- **Run 级 Token 改用真实用量**：`callUnifiedLlm` 新增 `onUsage` 回调（从供应商响应提取真实 usage），主循环优先采用、估算值仅作后备——`maxTokens` 预算限额从此准确（claude-real 形态本就由 CLI 上报）
- 提示词工具枚举补上 `web_search`（此前漏列，调研工具被枚举描述引导忽略）；删除未使用的 `getGenAi()` 死代码

### Task Automation Agent
- 提示词工具枚举补上 `web_search`（抓取型 Agent 最核心的调研工具此前完全不可见）；run 级 token 同步真实化

### 并行子任务 Agent（multi-agent）
- 工作区复制排除 `node_modules` / `.git`：此前每个并行子任务都全量复制依赖树（含 .git），大项目 I/O 代价高；排除后 tmp 内照常重新 `git init` 供 diff 合并使用

### Story Agent
- 整本导出的章节生成失败自动重试一次（2s 退避），瞬时 LLM 故障不再留下永久缺章

### 其他
- 修正 Cron 循环注释漂移（写 15s 实际 30s）
- 未改动项：Task Agent 保持无质量门禁（交付物是库条目而非代码，无构建语义）；Cron 硬编码限额维持（60s/10k tokens/5 轮为合理的后台任务默认）

## 2026-09-13 — 前端架构优化（代码分割 / Console 拆分）

### Changed
- **按面板代码分割**：7 个顶层面板全部 `React.lazy` + Suspense，采用「首次访问才挂载、之后保活（hidden）」策略——首屏只加载默认面板，切过的面板保持挂载以保留状态。**主 chunk 从 744KB 降至 339KB（-54%）**：KnowledgePanel（含 react-markdown 全家桶 187KB）、Console（89KB）等均按需加载
- **Console.tsx 拆分**（2348 → 327 行）：7 个子 Tab 拆为 `src/components/console/` 下自包含组件——TopologyTab（504 行）、ProviderTab（526 行，供应商全部状态随迁）、CronTab（340）、McpTab（290）、ProgressTab（289）、MetricsTab（130）、DatabaseTab（112）；index 仅保留状态卡、Tab 栏与共享数据加载（tools/schedules/collected），Progress/Metrics 通过回调向 Tab 栏上报角标数据
- MCP 拨测面板为无定制表单的工具（web_search/read_file/list_directory 等）补充通用 JSON 参数编辑器，全部 6 个工具均可交互测试
- 顶部导航容器加 `overflow-x-auto`，按钮 `flex-shrink-0 whitespace-nowrap`，窄屏可横向滚动；知识库空状态补「新建文档」行动按钮

### Notes
- 交互行为验证依赖 tsc + 构建 + 服务器冒烟；浏览器内人工复核仍建议进行（本轮自动化视觉走查依旧不可用）

## 2026-09-13 — 前端交互优化（全局反馈层 / 保状态切换）

### Added
- **全局反馈层**（`src/components/feedback.tsx`）：`showToast()` 成功/错误/信息三级 toast（右上角、motion 动画、自动消失、可手动关闭）+ `confirmDialog()` 承诺式确认弹窗（danger 红色样式、遮罩点击取消），免 Context 可在任意组件调用；App 挂载 `<ToastHost />` / `<ConfirmHost />`
- **401 全局提示**：AUTH_TOKEN 模式下 fetch 包装层检测到 401 时弹出节流 toast（30 秒一次，避免轮询刷屏），提示令牌缺失/无效及重置方法——此前取消令牌输入框后所有接口静默失败，用户只看到空列表

### Changed
- **替换全部 9 处原生 `alert`/`confirm`**（删除 run ×3、删除知识库文档、清空采集数据、日志清理 ×2 + 结果 alert ×2）为统一 UI 弹窗 + toast；原生的 `prompt()` 输入框保留（日志清理的天数/Run ID 输入）
- **顶部 Tab 改为保状态切换**：7 个面板全部挂载、CSS `hidden` 切换显示（替换原先条件渲染 + AnimatePresence 销毁/重建）。切换 Tab 不再丢失：正在盯的 run 日志、表单输入、Console 子 Tab、小说画布编辑状态。代价是非活跃面板的轮询继续在后台运行（本地服务器，开销可忽略）
- 关键操作接通反馈：删除/清空/日志清理成功或失败均有 toast，Agent 启动失败从静默 `console.error` 改为可见提示

### Notes
- 原生弹窗替换后 UI 行为验证依赖构建 + tsc（本轮浏览器视觉走查因自动化内核工作目录失效、桌面控制辅助功能权限未授予而未能执行，交互细节可在浏览器中人工复核）

## 2026-09-13 — 功能优化第三轮（调研增强 / 导出后台化 / 鉴权 / 并行安全）

### Added
- **web_search 通用搜索工具**：DuckDuckGo HTML → Bing 双引擎自动降级（解析标题/URL/摘要，解包 DDG 重定向链接，10 分钟缓存），并接入 `conductOnlineResearch`——调研阶段在 GitHub API 之外补充通用网页资料注入分析 Prompt。此前调研仅覆盖技术新闻源，对非热点类需求价值有限
- **AUTH_TOKEN 可选鉴权**：设置环境变量后所有 `/api` 请求需携带 `Authorization: Bearer` 或 `?token=`（`/api/status` 保持公开用于前端探测）；前端 main.tsx 引导——检测 `authRequired` 后一次性询问令牌并存 localStorage，全局为 fetch 附加 header、为 EventSource URL 附加 `?token=`（EventSource 无法发 header）。未设置时行为与之前完全一致
- **小说整本导出后台化**：`POST /api/story/export-novel` 立即返回 `jobId`（202），章节生成在后台逐章执行；新增 `GET /api/story/export-novel/:jobId` 进度查询（totalChapters/generatedChapters/currentChapter）；UI 每 2 秒轮询并实时显示「正在生成第 N 章（已完成 x/y）」。此前整本生成在一个同步 HTTP 请求里跑 10-20 分钟，超时风险高且前端只能干等

### Changed
- **并行子任务防文件重叠**：任务分解提示词新增「并行安全」规则（无依赖子任务并行执行，禁止两个并行子任务写同一文件，共享文件必须 dependsOn 串行化）；分解 schema 增加 `files` 字段，解析后做重叠检测并对被多个子任务认领的文件输出警告日志
- 移除 4 个返回硬编码假结果的 story 死路由（`nodes/:nodeType/execute`、`execute-all`、`execute-node`、`execute-workflow`）——UI 实际使用 parse-attribute/generate/export-novel 等真实现端点，死路由仅会误导后续开发

### Tests
- 新增 6 个测试（web_search DDG 解析与重定向解包、Bing 降级、全引擎失败提示、空查询、safetyRules web_search 放行/缺参），全套 149 个单元测试通过；HTTP 冒烟验证 AUTH_TOKEN 四种情形（公开 status、无 token 401、query token 200、错误 token 401）、小说导出任务全流程（202 → running/进度 → completed + novel.md 落盘）、Bing 降级真实联网返回结果

## 2026-09-13 — 功能优化第二轮（指标接线 / 可移植性 / RAG 成本 / MCP 工具补齐）

### Added
- **指标仪表盘接通**：`trackApiCall`/`trackTokens`/`trackCost`/`trackRoundDuration` 接入 `callUnifiedLlm` 单一咽喉点（Gemini 从 `usageMetadata`、OpenAI 兼容从 `usage.total_tokens` 提取用量），`trackRunOutcome` 接入 `concludeRun`——`/api/metrics` 与 Console 指标页从此显示真实数据（此前 track* 全仓库零调用，面板永远全零）。成本为按供应商的混合估算单价（`BLENDED_COST_PER_1M_USD`），可用设置 `costPer1MUsd_<provider>` 覆盖
- **MCP 工具补齐**：新增 `read_file`（256KB 截断读取）与 `list_directory`（最多 200 条目），均带词法 + symlink 双重路径围栏；`read_file` 拒绝 `.env*`、私钥、`.ssh/.aws/.gnupg` 等敏感文件。此前提示词与白名单引导 agent 使用这两个工具但服务端从未实现，agent 只能退回 `bash cat` 浪费轮次

### Changed
- **可移植性**：`PORT`（默认 3000）与 `ASSETS_DIR`（默认 `./agent-projects`，已加入 .gitignore）环境变量化，移除硬编码的 `/Users/shmily/tmp/assets` 个人路径；`.env.example`、README 同步更新
- **RAG 嵌入批量化 + 去重**：`getEmbeddingsBatch` 改用 OpenAI 兼容多输入端点（≤64 条/请求，此前每分块一次独立 HTTP）；新增 `embedding_cache` 表按「供应商:模型:内容哈希」缓存向量，重复上传/重复内容不再重复计费；批量失败自动降级为逐条请求，最终缺失槽位补零向量保证入库继续
- **DeepSeek embedding 选项移除**：DeepSeek API 不提供 embeddings 端点（配置的 `deepseek-embedding` 模型名不存在），选中时给出明确错误提示而非 404

### Tests
- 新增 18 个测试（llm 用量提取/成本估算、embedding 批量单请求/超批量分片/零向量兜底/DeepSeek 守卫、read_file 与 list_directory 的围栏与敏感文件拒绝），全套 143 个单元测试通过；HTTP 冒烟验证 PORT 环境变量、read_file 正常读取、.env 拒读、`../` 逃逸拦截

## 2026-09-13 — 安全加固 + 死代码收敛 + 路由拆分

### Security
- **write_file 路径逃逸修复**：此前 `write_file` 接受任意绝对路径/`../` 相对路径（且被旧白名单标记为「天然安全」免检），agent 可写系统任意文件。现在执行层强制路径围栏（词法 + symlink 解析双检查，防 `/tmp → /private/tmp` 与沙盒内符号链接逃逸），越界一律 `SAFETY BLOCK`
- **uncertain 判定收敛**：任务 Agent 链路此前对规则引擎返回 `uncertain` 的调用直接放行，现补齐 LLM 兜底评审（复用 `reviewInFlightToolUse`），评审不通过转 `awaiting_approval`；开发 Agent 链路在 LLM 评审前先走确定性规则（block 即挂起、allow 即直调）
- **白名单收紧**：`write_file`/`fetch_webpage` 移出免审白名单，改由规则引擎确定性判定（workingDir 内写入/只读抓取快速放行，敏感路径与越界硬拦截）
- **危险模式大小写不敏感**：`DANGEROUS_PATTERNS` 全部加 `i` 标志，堵住 `RM -RF`/`SUDO`/`/USERS/me/.SSH` 类大小写绕过（macOS 路径本就不区分大小写）
- `/api/mcp/tools/:name/test` 支持传 `workingDir`，手动测试工具时围栏以该目录为基准

### Changed
- **模块收敛（消灭三份漂移副本）**：`callUnifiedLlm`/`selectModelForTask`/`safeJsonParse`/`extractJsonFromLlm`/`getFallbackProvider` 统一到 `src/llm.ts`（agentRunner 内联版与 `src/agent/llm.ts` 漂移副本删除）；`metrics` 统一到 `src/agent/metrics.ts`（此前测试引用的 `src/metrics.ts` 与运行时内联版字段不一致的风险消除）；todo 统一到 `src/agent/todo.ts`；`compressHistory` 统一到 `src/context-manager.ts`（运行时版本，含分层压缩与缓存）；`isDirectlySafeTool` 并入 `src/safetyRules.ts`
- agentRunner 改为 import + re-export 上述规范模块（`server.ts`/`projectTooling.ts` 的导入路径不变），从 5704 行降至 5301 行
- **小说工作流路由拆分**：server.ts 中约 660 行 `story/*` + `tech-templates` 路由连同 multer 上传辅助迁至 `src/routes/story.ts`（express Router），server.ts 从 2085 行降至约 1360 行；handler 内的动态 `import()` 改为静态导入
- 删除死文件：`src/safety.ts`（含指向不存在模块的 `require('./orchestrator')` 地雷）、`src/metrics.ts`、`src/agent/index.ts`、`src/agent/llm.ts`、server.ts 中未使用的 `safeJsonParse`
- 测试修正：删除 4 个「读源码字符串断言」伪测试；`isDirectlySafeTool` 测试对准新白名单语义（write_file/fetch_webpage 不再免审直调）

### Tests
- 新增 17 个安全测试：write_file 沙盒围栏（相对/绝对/symlink 逃逸、symlinked tmpdir 内合法写入、敏感路径）、规则层越界判定、大小写绕过、fetch_webpage 判定；全套 125 个单元测试通过

## 2026-09-12 ~ 09-13 — 仓库卫生 + 依赖升级

### Changed
- **依赖升级**：TypeScript ~5.8 → ~5.9.3、Vite ^6 → ^7.3.6、Vitest → ^4.1.11、esbuild → ^0.28、Tailwind CSS → ^4.3.3、**Express ^4 → ^5.2**（SPA fallback 通配路由改用 `{*splat}` 语法）
- `@types/multer` 移至 devDependencies，`vite` 依赖去重
- README 重写：补全 RAG 知识库、小说创作工作流、TDD、逐项验收等已实现功能的描述，测试数量修正为 111

### Fixed
- **构建修复**：server.ts 中 tech-templates 的 top-level `await import` 改为静态导入，`npm run build` 恢复可用
- `safetyRules` workingDir 支持绝对路径（此前误拼 cwd 导致误判 uncertain）
- Console 控制台「系统指标」标签页 JSX 被误嵌套在进度页内、永远无法渲染
- PDF 解析测试 mock 适配 pdf-parse v2 的 class API
- chokidar v5 改用命名导出 `watch`/`FSWatcher`
- 其余 24 处 TypeScript 类型错误清零

### Removed
- 清理误提交进仓库的生成物（-40,759 行）：`assets/` 下 348 个 Agent 测试项目（已移至仓库外 `/Users/shmily/tmp/assets/`）、`api/` Flask 测试生成物、被跟踪的 `server.js` 编译产物与 `server.ts.bak`、`uploads/` 上传文件、`mcp-test.txt`、`.agent/`
- `.gitignore` 补充 `assets/`、`uploads/`、`*.bak`、`.agent/`、`.zcode/`、`.claude/`，防止复发

## 2026-08-01 ~ 08-03 — Agent 开发流程完善

- 功能清单确认 + 交付后逐项验收
- 架构设计（design.md）、代码质量审查、交付文档自动生成
- 测试驱动开发（TDD）：编码过程中自动编写测试
- 异常处理增强

## 2026-07-23 ~ 07-31 — 调研与 UI 增强

- Agent 自动识别应用类型并补全功能清单
- 调研增强：多关键词搜索、分析开源项目功能清单/设计模式/用户流程
- 技术栈 → UI 风格自动推荐并注入 Prompt
- 安全隔离增强、workingDir 统一绝对路径
- 生成项目统一输出到 `/Users/shmily/tmp/assets/`

## 2026-07-14 ~ 07-22 — Agent 能力三轮增强

- Phase 1：渐进式验证、错误恢复、增量学习
- Phase 2：代码审查、TDD、设计评审
- P0/P1/P2：能力增强、端到端验证、细粒度子任务拆分
- 错误诊断面板、代码 diff 预览、增量开发模式
- 质量门槛量化、上下文增强、监督体系完善、「放行并继续」人工介入
- Git 差异对比报告、流程可视化进度条
- LLM 分场景切换（调研/审查用低价模型，编码用高价模型）
- RAG 知识库与文件上传解析并入主项目

## 2026-07-02 ~ 07-08 — 项目启动与小说工作流

- 双智能体编排器初版：连接池、上下文管理、指标仪表盘
- 需求确认（确定性评分 + UI 面板）、数据抓取 Agent、Cron 定时任务 UI
- 小说创作 Agent：可视化节点编排、逐属性解析、文件上传、章节导出
