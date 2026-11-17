# 使用说明（场景手册）

> 最后更新：2026-11-17 · 面向日常操作，按场景组织；原理见 [architecture.md](architecture.md)，流程细节见 [key-flows.md](key-flows.md)

## 0. 首次启动

1. 按 [deployment.md](deployment.md) 起服务，打开 `http://127.0.0.1:3000`
2. 控制台 → 供应商：填至少一家 LLM Key（免费档注意限额，见 §10 提示）
3. 想用看板派发：宿主机装好至少一个编码 Agent CLI（`claude` / `codex` / `pi`，或注册自定义执行器 §6）
4. 想收通知：设置 `feishu_webhook_url`（飞书群机器人）

## 1. 开发场景：一张卡片的完整生命周期

**建卡 → 拆解 → 派发 → 验收 → PR → 回写**

1. **建卡**：看板 `n` 快捷键连续录入；或从外部数据源导入（§2）；或热点中心一键推卡（§3）；或 AI 会话回答「存为卡片」
2. **AI 拆解**：卡片菜单「AI 拆解」→ 生成待办清单 + 验收标准 + verify_command 建议（可在弹窗里改）。拆解后卡片进入 todo
3. **派发**：卡片详情选执行器 → 派发。每张卡在独立 git worktree（`.worktrees/<cardId>`）里执行，全局并发默认 2（`board_max_concurrency`）。执行中详情弹窗有实时日志（3s 刷新）
4. **验收**：run 结束自动判定——配置了 verify_command 会真实在工作目录执行，**失败时无视 LLM 口头汇报机械打回**；未达标项自动注入下次重试的派发提示
5. **PR**：PR 弹窗「gh 直接创建 PR」（需 gh 已登录、分支已推送；弹窗按钮同样能一键 push 不了的情况会给出提示回落网页链接）；或开启 §9 的 `auto_pr_on_acceptance` 让验收通过全自动建 PR
6. **回写**：卡片来自外部数据源（如飞书）时，状态自动回写外部系统；本地卡直接 done

配套能力：卡片依赖（未完成前置卡拦截派发）、定时派发、断点恢复（Resume）、批量操作、归档回收站、JSON 全量导入导出、效能度量看板。

## 2. 外部任务数据源（飞书等）

数据源弹窗三步接入飞书（检测 CLI → 一键安装 → 扫码授权 → 建源）；也可手写 `cli` 约定连接器对接任意系统（fetchCommand 输出 `[{ref,title,description,url,status}]` JSON，updateCommandTemplate 回写）。开启轮询后自动增量导入 + 状态回流（外部关闭 → 本地归档）。**前置**：lark-cli 需要有 task 读写 scope（历史卡点，见 verification-runbook §2）。

## 3. 数据获取：热点中心与晨报

- **浏览**：热点中心聚合 GitHub / 掘金 / HN / V2EX / 36氪 / 少数派 / 微博 / 百度 / B站（15 分钟缓存，可强制刷新）
- **消费**：每条热点可 ① 导入看板成卡 ② 派发 Agent 深度调研 ③ 一键入知识库（抓正文 + 分块 + 向量化）
- **晨报**：🔔 铃铛设置面板——开关、推送时间、关键词过滤（逗号分隔，命中太少自动补其他热点）、「立即发送」测试。每天到点推送一次去重后的分组摘要到飞书
- **采集文章入库**：数据抓取面板的采集条目可经 `POST /api/knowledge/from-collected`（body `{itemId}`）直接入 RAG

## 4. 写作场景：小说工作流

1. 属性节点图：上传参考（TXT/MD/PDF/DOCX 或 URL 抓取）→ 逐属性解析（风格/人物/世界观/情节/时间线/地图/设定）
2. 生成大纲（execute-project）→ 输出 `outline.md`
3. 整本导出：后台 job 逐章生成，实时进度；**中断可续**（已有章节自动跳过）
4. **连续性账本**：每章生成时自动产出前情摘要 + 新伏笔（`continuity.json`），后续章节自动带入——长篇不易人设漂移
5. 手动改稿：画布保存章节，旧版自动留 `.bak`；最终产物 `chapters/*.md` + 合并版 `novel.md`

## 5. 知识库与 RAG

上传 / URL / 目录监听 / 热点 / 采集 五通道入库；RAG 问答面板检索（向量 + FTS 混合）；可选挂接外部 MetaRag（`metarag_base_url` 等），卡片拆解与问答会引用外部知识。嵌入有内容哈希缓存，重复内容不重复计费。

## 6. 执行器与隔离

- **内置**：claude（深度监督流水线）/ codex / pi
- **自定义（零代码）**：`POST /api/settings/kv`，key=`custom_agent_executors`：
  ```json
  [{ "id": "gemini", "name": "Gemini CLI", "command": "gemini", "args": "-prompt-stdin" }]
  ```
  注册后即刻出现在派发下拉。按执行器覆盖参数：`agentExecArgs_<id>`
- **Docker 隔离（可选）**：设 `dispatch_docker_image` 后通用执行器在容器内跑（workdir 挂 /workspace、uid 映射）；密钥经 `dispatch_docker_extra_args` 显式 `-e` 注入

## 7. AI 会话

聊天抽屉双模式：开发助手（Claude CLI 连续会话，可带卡片上下文）/ AI 会话（模型直聊，可选 MetaRag 接地）；回答可一键存为看板卡片。

## 8. 通知

飞书推送覆盖：任务完成/失败、验收通过/未通过（含达标 x/y）、每日看板晨报、每日热点晨报、迭代收官。`notifications_quiet_hours`（如 `22:00-08:00`）静默时段内自动跳过。

## 9. 设置项速查（系统设置 KV）

| key | 默认 | 说明 |
|---|---|---|
| `selectedProvider` / `selectedModel` | auto | 主力模型；`embeddingProvider/Model` 控制嵌入 |
| `feishu_webhook_url` | 空 | 飞书群机器人 webhook |
| `notifications_quiet_hours` | 空 | 静默时段 `HH:MM-HH:MM` |
| `trending_digest_enabled` | 空 | `1` 开启热点晨报 |
| `trending_digest_time` | 09:00 | 推送时间（本地时区） |
| `trending_digest_keywords` | 空 | 关键词过滤（逗号分隔） |
| `trending_digest_platforms` / `_per_platform` | 全部 / 3 | 平台白名单 / 每平台条数上限 |
| `board_digest_enabled` / `board_digest_time` | 空 / 09:00 | 看板晨报开关与时间 |
| `board_max_concurrency` | 2 | 全局派发并发 |
| `board_daily_budget_usd` | 0（不限） | 每日派发预算闸 |
| `auto_pr_on_acceptance` | 空 | `1` 验收通过自动 push+建 PR |
| `auto_pr_base_branch` | main | 自动 PR 基线分支 |
| `custom_agent_executors` | 空 | 自定义执行器 JSON 数组（§6） |
| `agentExecArgs_<id>` | 空 | 覆盖某执行器参数 |
| `dispatch_docker_image` / `_extra_args` | 空 | 派发容器隔离 |
| `metarag_base_url` 等 | 空 | 外部知识库 |
| `deploy_requires_approval` | `1` | `0`=验收通过自动执行部署矩阵（默认 `1` 需手动点「执行部署矩阵」） |
| `kickoff_max_decompose` | 5 | 项目启动流水（K0）每轮拆分上限 |
| `kickoff_confirm_decompose` | 空 | `1` 拆解后不自动派发——卡片详情点「确认拆解并派发」 |
| `kickoff_auto_enabled` / `kickoff_auto_time` / `kickoff_auto_boards` | 空 / 09:00 / 空 | K0 流水定时触发：开关 / 时间 / 看板 id 逗号列表 |
| `watchdog_interval_sec` / `heartbeat_interval_sec` | 300 | Watchdog 停滞巡检 / SSH 节点心跳周期（fleetTimers） |
| `watchdog_stall_minutes` | 15 | 判定 run 停滞的日志静默阈值 |
| `usage_sync_auto` | 空 | `1` 心跳期自动回流真实额度（ccusage） |
| `memory_user_md` | 空 | L3 全局记忆（用户铁律/偏好，注入所有派发与拆解 prompt 最前缀） |

## 10. 免费额度下的实用建议

- 免费档（如 ~1 RPM）下，拆解/验收/评审连环调用容易触发限流排队——已有 429 指数退避，但把不急的重派发错峰做更稳
- 监控指标面板看 token/成本趋势；`board_daily_budget_usd` 可做硬闸
- 知识库重复内容有嵌入缓存，不重复计费

## 11. 快捷键（看板）

`n` 新卡片 · `/` 搜索 · `s` 侧栏 · `t` 时间线 · `?` 帮助 · `Esc` 关弹窗

## 12. 多机 Agent 舰队（发现 → 注册 → 项目选用 → 联调 → 部署矩阵）

> 计划与调研背景见 [fleet-orchestration-plan.md](fleet-orchestration-plan.md)。分层原则：**发现/注册/画像只在全局发行中心，项目下纯使用**。

**① 统一发现与注册（全局「Agent 发行中心」页）**
- 「发现新 Agent」区自动扫描本机 PATH 与 `~/.claude`/`~/.codex`/`~/.gemini`/`~/.qwen`/`~/.dsh` 等配置目录，列出未注册候选（Claude Code / Codex / Gemini / Qwen / DeepSeek Harness / CodeBuddy(Work Buddy) / ZCode / Trae / Hermes…），一键注册为 local 节点
- **一键安装**：候选与远程扫描缺失列表均带已核实的官方安装命令（claude/codex/gemini/qwen/dsh/codebuddy/antigravity 的 npm 包名 + hermes 官方脚本）——点「安装」在确认框展示命令后于本机或远程机器执行（白名单命令、5 分钟超时），装完自动重扫
- 输入 SSH 主机（自动建议 `~/.ssh/config` 里的主机）→「扫描该机器」远程探测装了哪些 Agent CLI → 逐个注册为 SSH 节点
- 手动「+ 发行」依旧可用（多账号实例用 command_override 区分）；无头参数由统一注册表解析（`agentExecArgs_<id>` 可覆盖）

**远程接入排障速查**（面板内「接入新机器？三步接入 + 常见报错排查」同款内容）：
- 三步接入：① 目标机开 SSH（Mac：系统设置→通用→共享→远程登录；Linux：`sudo systemctl enable --now sshd`）→ ② 本机免密（`ssh-keygen -t ed25519 -N ''` → `ssh-copy-id user@host`）→ ③ 扫描 → 安装缺失 → 注册
- `Connection refused` = SSH 服务没开（不是端口错）；`Permission denied (publickey,…)` = 公钥未授权（ssh-copy-id）；`Host key verification failed` = 指纹冲突（手动 ssh 一次确认）；`timed out` = 网络/防火墙
- 扫描为空 = 目标机真没装 CLI（在缺失区一键远程装）；安装报 `npm: command not found` = 先装 Node ≥ 20；`EACCES` = npm 全局目录权限（set prefix 或 sudo）
- SSH 节点注册自动锚定扫描到的绝对路径（command_override），派发不受 sshd 精简 PATH 影响；全部 SSH 通道已带 `StrictHostKeyChecking=accept-new`（新指纹自动接受，变更仍拒绝）
- **Watchdog + 心跳（默认开启）**：进程内定时器每 5 分钟两巡——①运行中 run 无日志增长超 `watchdog_stall_minutes`（默认 15）→ 卡片标「疑似停滞」+ 飞书推送（同一 run 每小时最多提醒 1 次，不自动终止）；②SSH 节点自动探活刷新在线状态。设置项 `watchdog_interval_sec`/`heartbeat_interval_sec`
- **分角色画像**：每次结算按卡片角色累计 node_role_stats（成功/失败/均时），路由评分第 4 项用「该角色下的历史表现」替代全局成功率；发行中心节点卡的角色徽章直接显示胜率（如 联调验证 92%），悬停看明细
- **真实额度回流**：节点操作栏 ⟳↓ 按钮 = 在该机跑 ccusage，用**真实**今日 tokens/cost 覆盖估算值（未定价模型如 GLM cost 为 0 时保留估算）；心跳期可开 `usage_sync_auto=1` 自动回流

**② 项目侧只做选用**：项目弹窗（发行中心之外的唯一项目入口）= 只读节点卡 + 勾选启用节点 + 角色→节点绑定矩阵（auto=按角色专长+剩余额度智能匹配，额度耗尽自动故障转移）

**③ 跨机接力协议（分支即上下文）**：SSH 节点开跑前先 `git checkout -B <分支> origin/<分支>` 拿远端最新（上一台的提交不再丢）；派发目标含硬性协议「结束前 add→commit→push」；结算时若发现脏工作区自动补 commit+push 再验收

**④ 联调编排器**：qa/deploy 卡派发前，系统用纯 git 把各上游卡分支 `--no-ff` 合并进联调分支并推送（冲突→回滚、卡片置 review、飞书通知、拦截派发）——合并是代码的事，模型只负责在合并好的树上跑构建与集成验证

**⑤ 部署矩阵**：卡片详情可配 `deploy_targets`（N 行：节点 + 工作目录 + 命令，命令留空回退 Deploy Command）；「执行部署矩阵」按顺序逐台 SSH/本机执行，结果写卡片评论 + 推飞书。默认验收后需手动触发（审批门）；设置 `deploy_requires_approval=0` 改为验收通过自动执行

**新增设置项**：`deploy_requires_approval`（默认 `1`=验收后手动点执行；`0`=验收后自动执行部署矩阵）、`kickoff_max_decompose`（项目启动流水每轮拆分上限，默认 5）

**项目启动流水（K0）**：看板左侧活动栏「🚀 项目启动流水」一键触发（或 `POST /api/boards/:id/kickoff`）——拉取飞书待办 → **就绪门**（批量评估上下文充分性，每轮 1 次调用：不清晰的卡置「等待澄清」、问题写卡片评论并飞书汇总，绝不派发）→ 拆分（前后端协同类自动走多角色 DAG，其余单卡拆解；自动归入活跃 Sprint）→ 就绪任务派发项目 Worker（仅本项目启用节点）→ 监督/验收/联调/部署全自动 → Sprint 全 done 自动完结并播报 → 飞书收到流水汇总。**不盲目原则**：上下文随卡片评论渐进积累，下轮流水自动复核等待中的卡，ready 即自动继续；也可在卡片详情点「重新评估上下文」即时复评。**飞书回流**：飞书任务讨论区的回复自动进入卡片评论——通道①任务源同步后拉取（需 `FEISHU_APP_TOKEN`/`LARK_ACCESS_TOKEN` 环境变量）；通道②`POST /api/feishu/comments` 接收端点（JSON：`{card_id|external_ref|task_guid, author, content}`，按 author+content 去重，配置了 `AUTH_TOKEN` 时需带 Bearer 头），任何飞书侧自动化均可推送。拆分串行限速防 429，每轮上限见 `kickoff_max_decompose`。**拆解确认闸**：设置 `kickoff_confirm_decompose=1` 后，拆解完成不直接派发——到卡片详情点「确认拆解并派发」（qa/deploy 子卡由 DAG 依赖挡住，事件驱动自动推进）。**AI 会话转卡片**：会话抽屉「⇱」按钮把当前对话提炼成待办卡片（标题=最后一条用户消息，描述带对话摘要），自动进入就绪门评估。

**三层记忆（上下文组织）**：详见 [context-memory-design.md](context-memory-design.md)——①**L3 全局**：设置项 `memory_user_md`（用户铁律/偏好，注入所有派发与拆解 prompt 的最前缀）；②**L2 项目账本**：项目工作目录下 `memory/DECISIONS.md`（决策账本）与 `memory/LESSONS.md`（踩坑账本），结算时由验收员同调用提炼自动追加（失败轮次也提炼），同时入库 RAG 可检索；`memory/skills/` 存放结算沉淀的 SOP（经验习得，拆解时注入索引）；③**L1 任务记忆**：Worker 在卡分支维护 `task-context.md`（需求要点/关键决定/遗留问题/验证方式+轮次记忆），跨机接力 checkout 即恢复前情，派发时自动读回注入。所有 prompt 分段有预算，超限段自动外置到卡片评论（零丢失）。**治理**：活动栏「🧠 项目记忆」面板可查看账本/SOP、编辑全局记忆、手动「整理账本」（AI 合并重复+退役旧决策，.bak 备份）；追加自动去重；task-context.md 结算时若 Worker 忘写由系统自动补齐提交。
