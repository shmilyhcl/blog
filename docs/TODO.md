# 待办与路线图（TODO）

> 最后更新：2026-10-28 · 定位：**单用户、本地优先的个人 AI 开发助手**（不做平台化，见文末「明确不做」）
> 功能历史见 [CHANGELOG](../CHANGELOG.md)，当前质量基线：440 单测 / tsc 严格通过 / CI 守门

## 待验证清单（功能已实现，缺真环境确认）

- [ ] Docker 镜像构建（本机无 docker，等 CI `docker-build` job 首推）
- [ ] `gh pr create` 真实建 PR（需 gh 登录 + 已推送分支的真实仓库；单测已覆盖全部分支逻辑）
- [ ] 小说连续性真实生成效果（下次整本导出时检查 `continuity.json` 的 recap/foreshadowing 质量）
- [ ] 晨报每日定时触发（开着服务跑一天，确认 `trending_digest_last_sent` 正确记账、到点推送）
- [ ] 派发 Docker 隔离真实容器跑通（可选，配 `dispatch_docker_image` 后用一个自定义执行器试）
- [x] 晨报手动触发（2026-10-28 实测：9 平台 → 去重 24 条 → 飞书推送成功）

## P1 体验增强（低成本、日常感知强）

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

## P3 工程质量（自审 roadmap 残留，**只在要改对应区域时顺手做，不为拆而拆**）

- [ ] agentRunner 三条监督循环模式统一（限流/重试/超时/SIGKILL 升级路径一致性）
- [ ] server.ts 内联端点迁移到 `src/routes/`（51 → 剩余部分）
- [ ] sqlite.ts 拆分 + 迁移版本表（`PRAGMA user_version`，替代 try/catch ALTER 探测）
- [ ] CardDetailModal（~1.6k 行）按日志/清单/评审/PR/广播/评论拆子组件
- [ ] 前端全局状态层（仅当轮询治理再次吃力时引入 react-query 级方案）

## 明确不做（定位决定，评估时不再列为缺口）

多用户 / RBAC / 团队协作语义、UI 国际化、插件市场、商业化与社区运营、通用可视化工作流平台化（Dify 方向）。

## 里程碑速览

| 时间 | 内容 |
|---|---|
| 2026-07 ~ 09 | 双 Agent 流水线、看板连接层、安全加固、架构自审 |
| 2026-10 上旬 | P0/P1/P2 三批治理（安全止血 → 正确性事务化 → 渲染/轮询/成本） |
| 2026-10-27 | 对标补齐：Docker/CI/双语 README、执行器配置化、gh PR、派发容器隔离 |
| 2026-10-28 | 个人场景三连：定时晨报、小说连续性账本、验收自动 PR |
