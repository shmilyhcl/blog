# 关键流程说明

> 最后更新：2026-11-17 · 按执行顺序描述各核心链路，标注关键源码入口，便于排障与改动

## 1. 卡片派发闭环（board → agent → 结算）

```
POST /api/boards/:id/cards/:id/dispatch（board.ts）
  ├─ 校验：卡片状态、依赖未阻断（B2）、执行器 isRegisteredExecutor
  └─ boardDispatchQueue.enqueueOrDispatch
       ├─ 并发闸：active < board_max_concurrency(默认2) 且未超 board_daily_budget_usd → 立即执行
       │   （超限则排队，槽位释放时自动补位）
       └─ executeCardDispatch（board.ts）
            ├─ buildTargetGoal：卡片描述 + 待办清单 + 验收标准 + 上轮未达标项
            ├─ workdir 解析：显式指定 → board.working_dir → agent-projects 根
            └─ 自调用 POST /api/agent/runs（带 AUTH_TOKEN）创建 run
                 ├─ executor='claude' → agentRunner 深度监督流水线（流式安全评审/轮次评估/交付门）
                 └─ 其他 → runGenericAgentStep（agentExecutors.ts）
                      ├─ 可选 Docker 包裹：buildGenericAgentCommand（--rm -i /workspace / uid 映射）
                      ├─ stdin 提示词；密钥类环境变量剥离
                      └─ 退出码 0 + 危险标记扫描通过 → completed；否则 failed
startDispatchWatcher（board.ts）：2s 轮询 run 状态
  └─ 终态 → settleDispatchedCard（pipeline.ts，见 §2）
```

排障入口：run 日志（卡片详情弹窗实时拉取）；`/api/boards/:id/dispatch-queue` 看队列与并发占用。

## 2. 验收门（judgeAcceptance → settleDispatchedCard）

```
settleDispatchedCard(cardId, runId)
  ├─ run 非 completed → 卡片 review + 失败通知，结束
  ├─ judgeAcceptance：
  │    ├─ 无验收标准但有 verify_command → 真实执行，失败直接返回 fail（机械）
  │    ├─ 有验收标准 →
  │    │    ① 客观验证先行：run 工作目录执行 verify_command（isSafeVerifyCommand 守卫形状）
  │    │    ② LLM 逐条判定（提示词注入客观结果：失败"必须判未达成"）
  │    │    ③ 机械覆盖：客观验证失败 → 无视 LLM 结论强制 fail（pipeline.ts「Mechanical override」）
  │    └─ LLM 无有效输出 → fail closed（人工复核）
  ├─ 结果持久化：acceptance_results（✓ x/y 徽标）+ 验收历史（多轮可回看）
  ├─ passed → 卡片 done →（可选）自动 PR（§3）→ 回写外部源 → 通知
  └─ failed → 卡片 review + 未达标清单 → 重试派发自动注入失败项
```

## 3. 自动 PR（auto_pr_on_acceptance=1，pipeline.ts 结算尾部）

```
验收通过
  └─ generatePullRequestDetails（标题/正文/分支/compare URL）
       ├─ 无远端（compareUrl 空）→ 记「跳过」
       └─ runProjectGitCommand("push -u origin <head>")   ← 元字符拦截 + argv spawn
            └─ gh pr create --title --body --base --head（pullRequestService）
                 ├─ 成功 → PR URL 进飞书通知 + run 日志
                 ├─ already exists → gh pr view 定位既有 PR 链接
                 └─ 任一步失败 → 原因进通知/日志，【不阻断结算，卡片照常 done】
```

## 4. 每日晨报调度（dailyDigestService.ts）

```
每分钟 tick（server.ts 启动时挂载，unref）
  └─ checkAndRunDueDigests
       ├─ 热点晨报：enabled=1 且 本地时间 ≥ trending_digest_time 且 今日未发
       │    → getTrendingItems（15 分钟缓存，可 force）
       │    → 跨源去重（标题 bigram Dice > 0.6）
       │    → 关键词过滤（命中 <5 条自动补其他热点）
       │    → 每平台上限 per_platform(3)、总量 ≤24 → 按平台分组
       │    → notifyFeishu（静默时段内跳过）
       │    → 记 trending_digest_last_sent（失败也记，防故障日每分钟重试）
       └─ 看板晨报：board_digest_enabled → 全部看板各推一条当日统计
手动触发：POST /api/trending/digest/send（忽略开关，仍受静默时段约束）
```

## 5. 入库与向量化（两条通道，殊途同归）

```
trending 条目：saveItemToKnowledge
  fetchUrl 抓正文 → createKnowledgeDoc（插行）→ collector.ingestDocument
数据抓取采集条目：POST /api/knowledge/from-collected
  正文已在库 → createKnowledgeDoc → collector.ingestDocument
上传/URL/目录监听：routes/knowledge.ts → 同上
ingestDocument：分块 → 批量嵌入（64/批，内容哈希缓存去重）→ sqlite-vec 向量 + FTS
```

> 注意：`createKnowledgeDoc` 只插行（`hasEmbedding=0`），**任何新入库通道必须跟 `ingestDocument`**——trending 通道曾因漏掉这步导致文档检索不到（2026-10-28 修复）。

## 6. 小说整本生成 + 连续性账本（routes/story.ts）

```
POST /api/story/export-novel → 建 job（202 Accepted，settings novelJob_<id> 持久化，重启恢复）
runNovelExport（异步）：
  载入 continuity.json（无则空账本）
  无大纲 → 先 buildOutline → 写 outline.md
  逐章循环：
    已存在章节 → 跳过（断点恢复）；账本缺该章 → 补占位条目
    生成 → 同一次调用要求 { content, recap, foreshadowing[] }
      prompt = 静态设定 + 【最近3章 recap】+【未回收伏笔 ≤10】+ 本章大纲
    写 chapter_NN.md → 账本登记 → 落盘 continuity.json（每章持久化）
    单章失败自动重试 1 次，再失败跳过继续（不毁全书）
  合并输出 novel.md → job completed
```

## 7. LLM 调用与 failover（llm.ts）

统一入口 `callUnifiedLlm`：按任务类型选模型（review=低价 / coding=主力）→ 429/500/503 指数退避重试（尊重 Retry-After，封顶 15s）→ 持续失败达阈值熔断切换备选（**仅同协议家族**，避免切到不兼容协议死锁）→ 无可用备选保持现状如实报错。指标埋点进仪表盘（次数/token/成本/成功率）。

## 8. 外部任务状态回流（taskSources.ts）

```
轮询 fetchCommand（失败指数退避，上限 30 分钟）
  → 输出 [{ref,title,description,url,status}] JSON
  → 按 external_ref 去重：新任务建卡；存量增量更新
  → status 终态（done/closed/…）→ 本地卡自动归档；重开 → 恢复
卡片结算后 → updateCommandTemplate({ref,status,summary,report}) 回写外部
```

## 9. 多机舰队：跨机接力 → 联调编排 → 部署矩阵（2026-11-10）

**跨机接力（分支即上下文，agentFleetService.ts / pipeline.ts）**
```
节点开跑（SSH）→ git fetch → checkout -B <分支> origin/<分支>（拿远端最新，分支不存在才新建）
Agent 结束 → 按硬性协议 add/commit/push → 若漏做：结算前 ensureCleanWorktreeCommitted 自动补
→ 验收读到的、下一台机器拉到的都是分支最新提交（额度耗尽 failover 换机不丢代码）
```

**联调编排器（integrationOrchestrator.ts，挂 executeCardDispatch 唯一漏斗）**
```
qa/deploy 卡 + 有上游分支 → fetch → 检出 int/* 分支（远端 tip 优先）
→ 逐个 merge --no-ff 上游分支 → 冲突: merge --abort + 卡片置 review + 飞书通知 + 拦截派发
→ 成功: push + 合并摘要注入 targetGoal【联调合并状态】（模型被明确告知勿重复合并）
```

**部署矩阵（deployMatrixService.ts）**
```
cards.deploy_targets = [{node_id, working_dir, command}]（UI: 卡片详情）
手动: POST /api/boards/:b/cards/:id/deploy ｜ 自动: 验收通过且 deploy_requires_approval=0
→ 逐台执行（SSH: cd <目录>; (<命令>)；本机: sh -c）→ 结果写卡片评论 + 飞书汇总
```

## 10. K0 项目启动流水（projectKickoffService + readinessGate + sprintService）

```
活动栏「🚀 项目启动流水」/ POST /api/boards/:id/kickoff ｜ 定时: fleetTimers 内 kickoff_auto_*
  ├─ ① syncAllBoardSources（拉飞书待办，失败不阻塞本地待办）
  ├─ ② ensureActiveSprint（活跃 → 激活最早 planned → 新建日期 Sprint）
  ├─ ③ readinessGate（就绪门，主动但不盲目）：
  │      一次批量 LLM 调用评估全部候选卡「上下文是否足够开工」
  │      ├─ 不清晰 → clarify_state='waiting' + 问题写卡片评论 + 飞书汇总【绝不派发】
  │      ├─ 上下文随评论渐进积累（飞书讨论区回复自动回流），下轮流水自动复核
  │      └─ 门禁自身失败 → fail-open 原样执行（不成为新单点故障）
  ├─ ④ 逐卡拆分（串行防 429；每轮上限 kickoff_max_decompose；跨端信号 → 多角色 DAG，否则单卡拆解）
  ├─ ⑤ 就绪子卡派发（kickoff_confirm_decompose=1 → 改标「🔬 拆解待确认」，卡片详情人工点「确认拆解并派发」）
  └─ ⑥⑦⑧ 监督结算全自动 → 结算钩 maybeCompleteSprint（Sprint 全 done 自动完结+播报）→ 流水汇总推飞书
```

## 11. E8 换机重试与结算互斥（pipeline.ts settle 路径）

```
run failed（且非危险标记拦截）
  ├─ 按 runs.card_id 统计失败次数
  │    ├─ 首次 → selectBestNodeForCard(excludeNodeIds=[失败节点]) 自动换机重派
  │    └─ 二次 / 危险拦截 run → 等人工（通知纪律：每卡自动重试上限 1 次，宁可等人不烧额度）
  └─ 整条结算链持 gitTreeMutex（每工作目录 FIFO promise 链）
       └─ task-context 自动补写 / 联调 merge / 脏工作区补提交 串行化，消除并发结算切换分支互踩
```
