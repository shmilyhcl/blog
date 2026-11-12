# 上下文组织与记忆体系 · 设计

> 最后更新：2026-11-11 · 上游：[fleet-orchestration-plan.md](fleet-orchestration-plan.md) / [agent-lifecycle-roles.md](agent-lifecycle-roles.md)
> 定位：多机舰队闭环（M1-K0-就绪门）之后的**下一个能力底座**——"上下文怎么组织、记忆怎么沉淀"决定这套系统的长期智能水平。

## 0. 调研结论：值得抄的与不值得抄的

| 项目 | 核心机制 | 对本项目的取舍 |
|---|---|---|
| **DeepSeek Harness / dsh-superagent** | 追加式事件日志；session-persistence 包（会话日志持久/恢复）；会话内上下文 + 压缩摘要持久化 + `search_local_memory` 工具按需取回；**64KB 预算 + 明确的淘汰顺序**就是全部持久化策略；插件可直写系统提示词；super-agent 的 **Inline & Spill + 链式召回**（Trigger/Thread/Worker 编号成引用图，沿 ID 一跳回捞） | ✅ 抄「预算+淘汰顺序」的极简哲学、Inline & Spill、卡片 DAG 本身就是引用图。❌ 不抄插件生态——DSH 生态已碎裂出 ~59 个记忆插件各干各的，个人系统要一个内置方案 |
| **Manus（上下文工程五诫）** | ①KV-cache 命中率优先（前缀稳定、时间戳放尾部）②上下文**仅追加** ③**保留错误**（失败的尝试不清除，模型才不重犯）④**重述目标**（todo.md 周期性复述对抗 lost-in-the-middle）⑤工具定义固定不动 | ✅ 全部采纳为注入纪律：目标提示分段预算+稳定段在前；评论流本就 append-only（保持）；结算提炼"教训"而非"成绩单"（保留 wrong turns）；长任务轮次开头重述目标行 |
| **NousResearch hermes-agent** | **有界的、经整理的持久记忆**（MEMORY.md / USER.md 分层）；memory add/replace 工具让 Agent 在有限容量内自我治理质量；**经验习得技能**（解决问题后自主沉淀成 Markdown 技能文件，越用越好）；记忆提供者可插拔 | ✅ 抽分层思想（USER/PROJECT/任务三层）与"有界+整理"；结算顺带提炼决策/教训（同小说 recap 的既有机制）。⏸ 技能自学习列为 P2 |
| **Letta（MemGPT）** | 两级记忆：**在上下文的核心记忆块**（agent 用 core_memory_append/replace 自编辑）+ **离上下文的归档记忆**（向量检索）；"把记忆当操作系统管" | ✅ 两级对应：任务/项目记忆=核心块（进 prompt），RAG 知识库=归档（按需检索）。❌ 不引入独立记忆服务（mem0/Zep）——个人口径，自建薄层 |
| **Claude Code / 卡兹克实践** | CLAUDE.md 层级记忆；《定了的事》决策账本 + 《定了不做》拒绝账本（防重复打扰） | ✅ 决策账本直接对标；"定了的事不问第二遍"并入账本语义 |
| **Aider / Cline** | repo map（tree-sitter 排序）；Memory Bank 纯 markdown 文件记忆 | 参考：任务记忆用纯 markdown 文件（分支携带），不上数据库 |

## 1. 现状盘点（已有资产 → 归位）

| 已有 | 归入 |
|---|---|
| `knowledge_docs/doc_chunks` + 向量检索（分类、嵌入缓存） | **归档记忆**（Letta archival 层）——已达标 |
| `projects` 表（techStack/progress）+ buildMemoryContext 注入拆解 | 项目记忆雏形——升级为账本 |
| `runs.claudeSessionId`（claude --resume 跨轮会话） | 会话连续性——已达标 |
| 卡片评论流（append-only + 飞书回流）+ clarify_questions | 任务上下文积累通道——已达标，缺"提炼" |
| acceptance_history + 未达标项回注 + 交付报告 | 结算记忆半成品——缺"教训/决定"维度 |
| buildTargetGoal 组装（角色指令/清单/验收/契约/联调注记） | 上下文组装器——缺预算与外置 |

## 2. 设计：三层记忆 + 两个机制

### 2.1 L1 任务工作记忆（per card，**放在卡分支上**）
- `task-context.md` 提交在卡片 git 分支——**分支即上下文的记忆延伸**：跨机接力/failover 时 checkout 分支自动带回全部前情（不需要中心库分发，符合"环境留原地"）。
- 内容四节：**需求要点 / 关键决定（含原因）/ 遗留问题 / 验证方式**；由就绪门通过后创建，结算时由代码追加"轮次记忆"（本轮做了什么、踩了什么坑、下轮注意什么——**保留 wrong turns**）。
- 派发组装时：分支上存在该文件 → 摘要注入 targetGoal，全文作为 spill 外置（prompt 里只留路径引用）。

### 2.2 L2 项目记忆（per project/board，仓库内 `memory/` 目录）
- `memory/DECISIONS.md`：决策账本——"定了的事+原话+日期"（卡兹克模式），定了的不问第二遍；用户可改，结算提炼也可追加。
- `memory/LESSONS.md`：踩坑账本——结算提炼的教训（build 失败根因、错误接口约定、环境坑），**带日期与卡片引用**，append-only。
- 注入点：decompose prompt 与 buildTargetGoal 头部各注入**索引行**（每条一行、预算内取最近 N 条）；项目记忆同时 `ingestDocument` 进 RAG（category `memory/<project>`）→ 归档层可检索。
- 等价物说明：这就是给舰队 Worker 的 "CLAUDE.md"——本机与远程节点 checkout 后同文件可见，无需额外分发。

### 2.3 L3 全局恒久记忆（user 级）
- `memory/USER.md`：偏好与铁律（如"不做平台化""周一不派发大任务""PR 必须先 CI"），系统设置面板可编辑（KV：`memory_user_md`）。
- 注入：所有 targetGoal / 拆解 prompt 的**最前缀**（稳定段，KV-cache 友好），预算 ~1KB。

### 2.4 机制一：预算与 Spill（Inline & Spill 个人版）
- buildTargetGoal 分段预算：全局 1KB / 项目记忆 1.5KB / 任务记忆摘要 2KB / 需求与验收 4KB / 其余（清单、联调注记）2KB；**超限外置**：全文写 task-context.md，prompt 内留一行引用 `[完整版见分支 task-context.md]`。
- 稳定段在前（角色指令/全局记忆），变化段在后（本轮验收结果等）——KV-cache 友好。

### 2.5 机制二：结算提炼（记忆写入纪律）
- 结算通过时，judgeAcceptance 的同一次 LLM 调用顺带产出（**复用小说 recap 的既有机制**）：
  - 轮次记忆（追加 task-context.md）；
  - 0~2 条 LESSONS / 0~1 条 DECISIONS 候选（带卡片引用）→ 追加账本 + RAG 入库；
  - 失败结算也提炼（保留 wrong turns 是原则，不是可选）。
- 账本有界：LESSONS 每项目上限 ~50 条，超出合并最旧条目（Hermes 式"整理"由人工+定期触发，个人口径不自动删除）。

### 2.6 明确不做
独立记忆数据库/外部服务（mem0/Zep）、DSH 式记忆插件生态、自动删除记忆、跨项目记忆图（个人场景一条链足够）。

## 3. 落地分期（✅ 全部实施于 2026-11-11）

| 里程碑 | 内容 | 状态 |
|---|---|---|
| **M-C1** | L1 任务记忆：Worker 按硬性协议在卡分支维护 task-context.md（四节+轮次记忆）；`readTaskContextFromBranch` 派发时读回注入（远端 tip 优先、本地分支兜底，自包含 git show 不拖重依赖） | ✅ |
| **M-C2** | L2/L3 账本：memory/DECISIONS.md + LESSONS.md（board 工作目录下，append-only 带日期+卡引用）+ USER.md（KV `memory_user_md`）；judgeAcceptance **同调用提炼** memory_notes（recap 模式，失败轮次也提炼）；settle 落账本 + RAG 入库（category memory/<board>）；decompose/buildTargetGoal 注入 | ✅ |
| **M-C3** | buildTargetGoal 分段预算（记忆 2.8k/描述 4k/清单 2k/任务记忆 2k/验收 4k）+ onSpill → 超限段落卡片评论（零丢失）+ 稳定段前缀排序（KV-cache 友好） | ✅ |
| **M-C4** | agentRunner 续跑轮次开头注入一行 `[目标重述]`（Manus recite，防 lost-in-the-middle） | ✅ |
| **M-C5** | 经验习得：验收成功且模型判定流程可复用时，沉淀 memory/skills/<SOP>.md（重名跳过）；decompose 注入 SOP 索引 | ✅ |

**实施偏差说明**：L2 账本落位为 **board 工作目录下的本地文件**（不强制 commit 进用户仓库——Workers 通过 prompt 注入获取摘录，无需 git 分发）；L1 task-context.md 仍按原设计由分支携带。测试 14 例（contextMemory 4 / 目标组装 2 / settle 全链 1 / 既有回归），全量 472/472。

## 3.5 M-C6 记忆治理（✅ 2026-11-12 实施）

| 项 | 内容 | 状态 |
|---|---|---|
| 账本去重 | appendMemoryLedger 追加前 bigram-Dice 相似度去重（阈值 0.6，同晨报判重算法）——同类教训不再重复膨胀 | ✅ |
| 整理账本 | 「整理账本」手动按钮（活动栏「项目记忆」面板）：LLM 合并重复/高相似条目、退役被推翻决策（标注"取代 xxx"），格式由代码确定性重建，原文件留 .bak；LLM 失败 fail-closed 原样保留 | ✅ |
| 记忆可见 | 活动栏「🧠 项目记忆」面板：L3 全局记忆编辑（memory_user_md）+ L2 双账本只读（含条数）+ SOP 索引 + L1 说明 | ✅ |
| task-context 保障 | 结算校验分支上 task-context.md：缺失→从卡片+提炼自动生成四节骨架；存在但无本轮轮次记忆→追加；在卡分支上 commit（先切卡分支，完成后恢复工作树原分支），push 尽力而为 | ✅ |
| 决策反转语义 | 注入头部标注「新旧条目冲突时以时间最新的一条为准」；整理时退役旧决策 | ✅ |
| 未做（P2） | 记忆命中统计回路（注入指纹→结算标注实际用到→零命中降权） | ⏸ |

## 4. 与舰队其它机制的关系
- 就绪门的"渐进完善"评论流 = 记忆的**输入**；L1/L2 账本 = 记忆的**沉淀**；M-C3 预算 = 记忆的**出口纪律**。
- 联调编排器 merge 时 task-context.md 在各自分支上——合并冲突时该文件也一并解决（极小冲突面）。
- Watchdog（M5）巡检时可校验"派发目标是否引用了存在的 task-context.md"作为上下文完整性检查。
