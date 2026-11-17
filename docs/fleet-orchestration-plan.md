# 多机 Agent 舰队编排 · 完整实施计划

> 最后更新：2026-11-10 · 定位：**个人多机算力池**（延续「不做平台化」口径，见 [TODO](TODO.md) 文末）
> 背景：对标 DeepSeek《Super-agent 设计探索》（2026-10-31，[开源原型](https://github.com/deepseek-ai/dsh-superagent-prototype)）评估结论 + 用户场景——多台电脑、多个 Agent CLI、每机每日额度不同，需要统一管理 / 任务拆分分配 / 联调验收 / 跨机部署。

## 0. 调研结论：常用编程 Agent 发现适配表

统一范式已成型：`claude -p` / `codex exec` / `codebuddy -p` / `dsh --profile headless` 全部是「prompt 进、最终答案出」的一次性无头调用。**本机实扫（2026-11-10）**：claude 2.1.322 ✓、gemini ✓、qwen ✓、hermes ✓、trae ✓；codex / dsh 有配置目录（`~/.codex`、`~/.dsh`）但二进制不在 PATH。

| CLI | 来源 | 本机发现 | 无头调用（一次性） | 续跑 | 额度/用量读取 | 接入建议 |
|---|---|---|---|---|---|---|
| claude | Anthropic | `which claude` + `~/.claude` | `claude -p "task" [--output-format json]` | `--resume <session-id>` | `ccusage`（读 `~/.claude` JSONL）；订阅 5h 窗口 | **一等公民**（现有深度监督流水线） |
| codex | OpenAI | `which codex` + `~/.codex` | `codex exec [prompt]`（stdin 可入） | `codex exec resume` | 解析 `~/.codex` 会话账本（待验证） | 一等公民（已接通用适配器） |
| gemini | Google | `which gemini` + `~/.gemini` | `gemini -p "task"` | session 续跑（弱） | 免费档计数（`~/.gemini/tmp`，估算） | 新增注册表项，通用适配器 |
| qwen | 阿里 | `which qwen` + `~/.qwen` | `qwen -p "task"`（gemini 分支） | 同 gemini | OAuth 免费档 ~2000 请求/日 | 同上 |
| antigravity | Google | `which agy` + `~/.antigravity` | `agy -p "task"`（官方 headless，本机已装 1.1.25） | session 续跑 | 待验证 | 注册表已收编（2026-11-11 实装） |
| zcode | 本工具桌面端 | 桌面端内置，PATH 未暴露 | 同 claude 系 `-p` 范式（以 command_override 兜底验证） | 同 claude 系 | 同 claude 系 | 预留注册表项，用户实测后启用 |
| codebuddy（Work Buddy） | 腾讯 | `which codebuddy` | `codebuddy -p "task" -y` | daemon/ACP 模式 | 待验证 | 注册表项（需实装验证） |
| dsh | DeepSeek Harness | `which dsh` + `~/.dsh` | `dsh --profile headless "task"`（无流式输出，日志在 `~/.dsh/sessions/`） | persisted session | `~/.dsh/sessions` 日志 | 注册表项（stdout 静默，需容忍长等待） |
| hermes | NousResearch | `which hermes` + `~/.hermes` | **无 `-p` 模式**；ACP JSON-RPC 模式为 [feature request #569](https://github.com/NousResearch/hermes-agent/issues/569)；子命令 chat/cron/webhook/insights | `--resume SESSION`、`--worktree`、`--yolo` | `hermes insights`（待验证） | **发现支持、派发暂缓**（等 ACP 落地或走 cron 通道） |
| trae | 字节 | `which trae` | 待验证（command_override 兜底） | — | — | 仅发现，参数用户实测 |
| pi | badlogic | `which pi` | prompt 走 stdin（现状默认） | — | — | 已支持，迁入注册表 |
| kimi | 月之暗面 | `which kimi` | 待验证 | — | — | 预留 |

**工程落点**：新建 `src/services/executorRegistry.ts` 单一事实源（发现命令 / 版本命令 / 无头模板 / stdin 模式 / resume 参数 / 用量命令），`agentFleetService.ts` 的 `defaultFlags` 硬编码与 probe 探测改为读注册表；`command_override` 仍是用户级最终兜底。

## 1. 分层原则（用户明确）

**发现 / 注册 / 画像只在全局「Agent 发行中心」；项目下纯使用。**
- 全局（AgentFleetPanel）：扫描发现 → 一键注册 → 额度/画像/探活唯一维护点。
- 项目（看板）：只读节点卡 + 启用勾选 + 角色绑定 + 卡片级指定；不提供建删表单。

## 2. 实施阶段

### M1 · P0-1 跨机交接协议「分支即上下文」（0.5 天，修真 bug）
| 项 | 内容 |
|---|---|
| 问题 | SSH 远端 `git checkout -B <branch>`（agentFleetService.ts:375）只 fetch 不 pull，上一台推到远端分支的提交下一台拿不到 |
| 改动 | ① 命令改 `git checkout -B <branch> origin/<branch> 2>/dev/null || git checkout -B <branch>`；② `buildTargetGoal` 增加硬性约定：结束前 `git add -A && git commit && git push origin <branch>`；③ `settleDispatchedCard` 验收前检查 `git status --porcelain`，脏工作区自动补 commit+push 再验收 |
| 测试 | agentFleetService.test.ts：checkout 构造含 origin 起点；脏工作区结算路径 |
| 验收 | 两台机器接力跑同一张卡，代码零丢失 |

### M2 · P0-2 分层重构：发现/注册 vs 使用（1~1.5 天）
| 项 | 内容 |
|---|---|
| 后端 | ① executorRegistry（见 §0）；② `GET /api/integrations/agent-discovery/local`：扫 PATH 候选 CLI + 版本 + 配置目录，排除已注册节点；③ `POST /agent-nodes/:id/remote-scan`：probe 扩展为远端多候选 `which` 扫描；④ `GET /api/integrations/ssh-hosts`：读 `~/.ssh/config` 给主机建议 |
| 前端 | ① AgentFleetPanel 加「未注册候选」区（一键注册，默认 roles=general/并发 1/额度不限）；② **合并 AgentFleetModal + BoardAgentBindingModal → BoardAgentPicker**：只读节点卡（额度条/角色徽标/在线态）+ enabled_node_ids 勾选 + role_node_bindings 矩阵 + 「去发行中心」跳转；删除项目内建删表单（约 -300 行） |
| 测试 | discovery 扫描（mock execSync）；Picker 保存回写 |

### M3 · P0-3 联调编排器（1 天）——merge 用代码做，模型只修问题
| 项 | 内容 |
|---|---|
| 后端 | 新建 `src/services/integrationOrchestrator.ts`：qa/deploy 卡被 `advanceDependentCards` 解锁、派发**之前**，确定性执行：`git fetch` → 依次 `merge --no-ff` 各上游卡分支（feat/xx-be、feat/xx-fe）进 `int/xx-qa` → **冲突：卡片置 blocked + 飞书通知（或派 architect 节点）**；成功：merge 结果摘要注入 targetGoal |
| 复用 | dev-server 端点起服务（board.ts:1094-1143）；verify_command 跑集成验证 |
| 测试 | merge 成功 / 冲突两路径；解锁即编排的事件顺序 |

### M4 · P0-4 部署矩阵（1 天）
| 项 | 内容 |
|---|---|
| 数据 | `cards.deploy_targets` JSON 字段（沿用 try/catch ALTER 迁移模式）：`[{node_id, working_dir, command}]` |
| 流程 | 验收通过 → `release-approval` 审批门（board.ts:1355）→ 按 targets 顺序逐机 SSH 执行（复用 buildNodeExecutionCommand 的 deployCommand 通道）→ 每目标记录执行结果 → 飞书汇总 |
| 前端 | CardDetailModal 增「部署目标」编辑器（节点多选 + working_dir + 命令模板） |
| 测试 | 目标解析与顺序执行；未审批拦截 |

### M5 · P1 三件套（1~1.5 天）
1. **心跳 + 真实额度**：server.ts 定时（默认 5min，仅 ssh 节点）`probeAgentNode`；`POST /agent-nodes/:id/usage-sync` 按注册表 `usageCmd` 远端拉真实用量（claude→ccusage、dsh→sessions 日志），回填 `used_*_today`——「每机每日限额」从估算变真实。
2. **分角色画像**：`node_role_stats(node_id, role, completed, failed, avg_seconds, avg_tokens)` 表；`recordAgentNodeUsage` 按卡角色累计；`selectBestNodeForCard` 评分第 4 项从全局成功率换成分角色成功率+速度；FleetPanel 每节点六角色小胜率条——「看板了解每个 AGENT 适合做哪些」落地。
3. **Watchdog**：watchdogService 每 5min 扫 running runs：无日志增长超阈值 → 标 stalled + 飞书；failed → 剩额度允许时自动换机重试 1 次，否则等待人工。复用 CronSchedule 思想但走进程内定时器。

### M6 · P2 按需（明确排期外）
- 卡片进行中追加评论 → `pending_context` 标记，下轮 resume 注入（订阅直通的个人化简化版）。
- `scripts/node-agent.sh`：SSH 打不通的内网机用 30s 轮询接单脚本（对应 Super-agent「端侧轻量 daemon」）。
- **明确不做**：常驻 Router LLM 会话（贵且个人决策量小，代码即 Router）、主动观察接活（方向相反）、平台化。

## 3. 里程碑总览

| 里程碑 | 内容 | 工作量 | 依赖 |
|---|---|---|---|
| M1 | 跨机分支交接修复 | 0.5d | 无 |
| M2 | 发现/注册 vs 使用分层 | 1~1.5d | executorRegistry |
| M3 | 联调编排器 | 1d | M1（分支协议） |
| M4 | 部署矩阵 | 1d | M1 + release-approval |
| M5 | 心跳额度 / 画像 / Watchdog | 1~1.5d | M2（注册表） |
| M6 | P2 可选 | 按需 | — |

> **执行状态（2026-11-17）**：M1-M4（11-10）、M5+M5.5（11-12/13）、顺手度包与⑥⑦（11-14）已全部落地；M6 仍按需。完成态明细以 [TODO.md](TODO.md) 多机舰队专项与 [CHANGELOG](../CHANGELOG.md) 为准，本文档保留计划与 CLI 调研原貌。一处实施偏差：计划的独立 `executorRegistry.ts` 落位为 `agentExecutors.ts` 内的 `DISCOVERY_CANDIDATES` 注册表。

每阶段交付：代码 + vitest 单测 + 文档同步（usage.md / key-flows.md / TODO.md 勾选）。
