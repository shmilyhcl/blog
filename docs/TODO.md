# 待办与路线图（TODO）

> 最后更新：2026-11-17 · 定位：**单用户、本地优先的个人 AI 开发助手**（不做平台化，见文末「明确不做」）
> 功能历史见 [CHANGELOG](../CHANGELOG.md)，当前质量基线：487 单测 / tsc 严格通过 / CI 守门

## 待验证清单（功能已实现，缺真环境确认）

- [x] **目标机凭据 401**（2026-11-21 实测恢复：跨机派发 → 远程 claude 3 个 run 真实产出系统报告，见 [verification-runbook §8](verification-runbook.md)）
- [ ] **舰队结算验收闭环（剩余最后一步）**：远程执行已 ✓；验收员 LLM 双双不可用——agnes 免费档对 judge 大 prompt 429、env `GEMINI_API_KEY` 失效（`google_api_key` 设置为空走 env 回落）；配任一有效 key 后重派 `card_mwdvuuyg_m26qn` 即闭环
- [ ] **飞书数据源真实闭环**（lark-cli 授权 task scope 后按 [verification-runbook §2](verification-runbook.md) 顺序：fetch 字段校准 → 导入 → 增量 → 状态回流 → 回写）
- [ ] Docker 镜像构建（本机无 docker，等 CI `docker-build` job 首推）
- [ ] `gh pr create` 真实建 PR（需 gh 登录 + 已推送分支的真实仓库；单测已覆盖全部分支逻辑）
- [ ] 小说连续性真实生成效果（下次整本导出时检查 `continuity.json` 的 recap/foreshadowing 质量）
- [ ] 晨报每日定时触发（开着服务跑一天，确认 `trending_digest_last_sent` 正确记账、到点推送）
- [ ] 派发 Docker 隔离真实容器跑通（可选，配 `dispatch_docker_image` 后用一个自定义执行器试）
- [x] 晨报手动触发（2026-10-28 实测：9 平台 → 去重 24 条 → 飞书推送成功）

## 多机舰队专项（2026-11-10 立项）

- [ ] **多机 Agent 舰队编排**：完整计划见 [fleet-orchestration-plan.md](fleet-orchestration-plan.md)
  - [x] M1 跨机分支交接修复（checkout -B origin/<branch> + 硬性 commit/push 协议 + 结算前自动补提交）（2026-11-10）
  - [x] M2 发现/注册 vs 使用分层（executor 统一注册表 + 本机/SSH 扫描发现端点 + 发行中心候选区 + 删除项目内死组件 AgentFleetModal）（2026-11-10）
  - [x] M3 联调编排器（integrationOrchestrator：派发前确定性 merge 上游分支，冲突拦截+飞书）（2026-11-10）
  - [x] M4 部署矩阵（deploy_targets 字段 + deployMatrixService 逐机执行 + deploy_requires_approval 审批门 + 卡片详情 UI）（2026-11-10）
  - [x] 顺手度包+⑥⑦（2026-11-14）：队列优先级消费 / E8 凭据类失败不换机重试 / 部署后健康检查（check 字段）/ 人工终审驳回一键重派 / 晨报舰队日报 / 拆解确认闸（kickoff_confirm_decompose）/ AI 会话转卡片；测试 487/487
  - [x] M5.5 收尾批（2026-11-13）：真环境验证（4 个真问题修复：Node 缺失/E8 误判/probe/超时；阻塞=目标机凭据 401 待用户重登）/ 结算互斥锁 gitTreeMutex / K0 定时触发（kickoff_auto_*）/ 部署审批卡片自动发（回调闭环需飞书应用回调服务器=已知边界）/ 舰队事件流 fleet_events+UI（自主行为审计）
  - [x] M5 心跳/真实额度回流（ccusage+usage-sync 端点+auto 开关）/ 分角色画像 node_role_stats（评分+徽章胜率）/ Watchdog 巡检（停滞检测+换机重试上限1次）（2026-11-12，测试 483/483）
  - [ ] M6 可选：进行中卡片追加消息下轮注入；内网机器轮询接单脚本
  - [ ] **飞书应用回调服务器（决策项）**：部署审批卡片按钮回调闭环的前提——webhook 机器人收不到按钮回调（当前已知边界，执行入口仍在看板按钮）；做不做、用长连接还是回调服务器，待拍板
  - [ ] **非 claude 节点真实额度读取**：usageSync 仅实现 ccusage 形状（claude）；codex/dsh 等用量命令注册表仍标「待验证」，当前额度为估算；另 **ccusage 需远端 Node**——2026-11-21 实测 137 机无 Node（11-13 有意用 claude 自包含安装器替代），usage-sync 报 `npx: command not found`，可选出路：远端装 Node 或本地解析远端 `~/.claude` JSONL
  - [x] K0 项目启动流水成链（2026-11-11）：拉飞书待办 → 就绪门 → 拆分（Sprint 归置）→ 派发 → 自动监督 → Sprint 自动完结 → 回写飞书；`projectKickoffService`+`sprintService`+活动栏按钮，护栏=串行拆分+每轮上限
  - [x] 就绪门「主动但不盲目」（2026-11-11）：批量评估上下文→不清晰置 waiting+问题写评论+飞书、绝不派发；评论渐进积累、下轮自动复核 ready 自动继续；卡片详情「重新评估上下文」；fail-open；`readinessGate` 测试 +6 例
  - [x] 飞书评论自动回流（2026-11-11）：同步后拉取 task-v2 评论 + `POST /api/feishu/comments` 接收端点，author+content 去重，waiting 卡收补充只提示不烧 LLM；`feishuCommentFlow` 测试 +6 例（全量 465/465）
  - [x] 上下文/记忆体系设计成文（docs/context-memory-design.md）：调研 DSH/Manus/Hermes/Letta → 三层记忆（L1 任务记忆放卡分支 / L2 决策+踩坑账本 / L3 USER.md）+ 预算 Spill + 结算提炼；分期 M-C1~C5 待实施
  - [x] M-C6 记忆治理（2026-11-12）：账本 Dice 去重 / 整理账本（.bak+fail-closed）/ 项目记忆面板 / task-context 结算自动补 / 决策「以最新为准」；测试 476/476
  - [x] M-C1~C5 全量实施（2026-11-11）：task-context.md 上分支+读回注入；DECISIONS/LESSONS 账本+同调用提炼+RAG 入库；memory_user_md 全局记忆；分段预算+onSpill 评论外置；agentRunner 重述目标；SOP 经验习得；测试 +7 例（全量 472/472）
  - [x] 角色分工·生命周期·异常处置矩阵成文（docs/agent-lifecycle-roles.md）：三主体（开发助手/Worker/代码编排层）× 十阶段 × 23 类异常（17 类已实现，E6/E8 等 M5 项待建）；E11 补齐 push 失败飞书提醒（2026-11-11）
  - 调研表（claude/codex/gemini/qwen/dsh/codebuddy/hermes/trae 无头调用与额度读取）见计划文档 §0

## P1 体验增强（低成本、日常感知强）

- [ ] **结算自动补提交的仓库边界（2026-11-21 实证 bug）**：卡片 workingDir 兜底到 agent-projects（在编排器仓库内部）时，`ensureCleanWorktreeCommitted` 的 `git add -A` 会向上吞掉**编排器仓库自身**的未提交改动（实证：`bc98969` 把当时工作区的 llm.ts 修复卷进了卡片自动提交）。修法方向：auto-commit 前校验 `git rev-parse --show-toplevel` === workingDir（workingDir 必须自身是独立仓库根），否则跳过并注记；顺带审视该路径对敏感文件的暴露面
- [x] **`.env.example` 补 `FEISHU_APP_TOKEN` / `LARK_ACCESS_TOKEN`**（2026-11-17）：飞书评论回流通道①的配置入口已入示例
- [ ] **review 场景主动节流**：免费档 ~1 RPM 下「拆解 + 验收 + 评审」连环调用仍会排队等 429 退避；给 review 类调用加每分钟 ≤N 次的主动限速（预防优于退避）
- [ ] **卡片模板**：同类任务（修 bug / 加小功能）反复建卡；把 E1 验收模板库推广为卡片级模板（描述 + checklist + verify_command 一键套用）
- [ ] **晨报附加写作统计**：看板/热点晨报尾部加「本周写作 X 字」（小说章节字数统计已有落点）
- [ ] **采集面板入库按钮**：`POST /api/knowledge/from-collected` 端点已有，补数据抓取面板 UI 按钮
- [ ] **热点批量入库**：热点中心勾选多条一键入库（现逐条）

## P2 功能补全（按需再做）

- [ ] **epub/docx 导出**：整本合并 `novel.md` 已有；可选 pandoc 外挂（检测到 pandoc 才显示按钮，零新依赖）
- [ ] **GitHub preset 数据源**：复用 sourcePreset 机制 + gh CLI（list/create issues 映射连接器约定），补齐唯一还明显弱于 vibe-kanban 的点（按需，个人优先级低）
- [ ] **命令面收口**：MCP `execute_bash_command`、dev-server 命令复用 `buildGenericAgentCommand` 的容器包裹思路（有需要再动，个人单机风险可控）
- [ ] Claude 子进程成本纳入指标仪表盘（P2 治理批未覆盖项，影响成本观测完整性）
- [ ] **记忆命中统计回路**（[context-memory-design.md](context-memory-design.md) M-C6 未做项）：注入指纹 → 结算标注实际用到 → 零命中降权

## P3 工程质量（自审 roadmap 残留，**只在要改对应区域时顺手做，不为拆而拆**）

- [ ] agentRunner 三条监督循环模式统一（限流/重试/超时/SIGKILL 升级路径一致性）
- [ ] server.ts 内联端点迁移到 `src/routes/`（51 → 剩余部分）
- [ ] sqlite.ts 拆分 + 迁移版本表（`PRAGMA user_version`，替代 try/catch ALTER 探测）
- [ ] CardDetailModal（~2.2k 行）按日志/清单/评审/PR/广播/评论拆子组件
- [ ] 前端全局状态层（仅当轮询治理再次吃力时引入 react-query 级方案）
- [x] 仓库根卫生（2026-11-17）：已删 `.env.example_副本`、根目录 `data-*-test.db-*` 测试残留、空 `test/` 目录

## 明确不做（定位决定，评估时不再列为缺口）

多用户 / RBAC / 团队协作语义、UI 国际化、插件市场、商业化与社区运营、通用可视化工作流平台化（Dify 方向）。

## 里程碑速览

| 时间 | 内容 |
|---|---|
| 2026-07 ~ 09 | 双 Agent 流水线、看板连接层、安全加固、架构自审 |
| 2026-10 上旬 | P0/P1/P2 三批治理（安全止血 → 正确性事务化 → 渲染/轮询/成本） |
| 2026-10-27 | 对标补齐：Docker/CI/双语 README、执行器配置化、gh PR、派发容器隔离 |
| 2026-10-28 | 个人场景三连：定时晨报、小说连续性账本、验收自动 PR |
| 2026-11-10 | 多机舰队立项：M1-M4 落地（跨机交接协议 / 发现注册分层 / 联调编排器 / 部署矩阵）+ CLI 调研表 |
| 2026-11-11 | K0 启动流水 + 就绪门「主动但不盲目」+ 飞书评论回流 + 三层记忆 M-C1~C5 |
| 2026-11-12 | M5 心跳 / 真实额度回流 / 分角色画像 / Watchdog + M-C6 记忆治理 + 接入排障引导 |
| 2026-11-13 | 真环境验证修复 4 真问题 + 结算互斥锁 + K0 定时触发 + 部署审批卡片 + 舰队事件流（M5.5） |
| 2026-11-14 | 顺手度包 + 拆解确认闸⑥ + 会话转卡片⑦ |
