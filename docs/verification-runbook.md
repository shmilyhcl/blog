# 看板连接层 — 验证运行手册

> 目的：逻辑开发已完成（见 CHANGELOG 2026-09-28/09-30 两条目），本文档固化**待验证项**的前置条件、操作步骤与预期结果。新会话按此逐项验证即可，无需回溯上下文。
>
> 最后更新：2026-09-30 · 对应提交 `6dc55e4` · 单测 291/291 · tsc 零错误

---

## 0. 验证前统一准备

```bash
npm install && npm run build
PORT=3992 node dist/server.cjs        # 或 npm run dev（tsx 热跑）
# 打开 http://127.0.0.1:3992 → 工作看板
```

| 外部条件 | 配置位置 | 状态（2026-09-30 探测） |
|---|---|---|
| LLM API Key（拆解/验收/会话必需） | 设置 → 任一供应商 key | ❌ 未配置 |
| feishu-cli（真实飞书闭环） | 向导「一键安装」或手动装 | ❌ 未安装（默认命令是社区约定猜测，见 §2） |
| MetaRag（知识库接地） | 启动服务 + `metarag_base_url` 等 settings | ❌ 服务未启动（源码在 `/Users/shmily/temp/MetaRag`，`uvicorn metarag.api.main:app --port 9000`） |
| 飞书群机器人 webhook（通知） | settings `feishu_webhook_url` | ❌ 未配置 |

---

## 1. AI 拆解 + 客观验证命令（无需飞书，只需 LLM key）

**覆盖逻辑**：拆解产出待办清单/验收标准/`verifyCommand` 建议（`isSafeVerifyCommand` 守卫）；验收时在 run 工作目录真实执行验证命令，退出码+输出作为客观证据，客观结果优先于 Agent 口头汇报。

步骤：
1. 配好任一 LLM key；
2. 看板建卡片（描述写一个可实现的小任务，如「写一个 Express /health 路由 + 测试」）；
3. 卡片详情 → AI 拆解 → 确认：子任务清单被写入、验收标准出现、拆解结果框显示建议的验证命令；
4. 项目目录填一个真实可跑 `npm test` 的目录 → 发送给 Agent（或画布 ⏵）；
5. run 结束后检查：`agent_summary` 含「验收 x/y 条达标」；若验证命令失败，即使 Agent 声称完成，测试/构建类标准必须判未达成；
6. 画布核对 ✓ x/y 徽标与详情页逐条 ✓/✗ 及原因。

预期红线：验证命令未执行（无工作目录）时，judge prompt 应含「没有工作目录」，相关标准宁可打回。

## 2. 真实飞书闭环（最大待验证项）

**覆盖逻辑**：向导三步（安装→扫码/在线授权→建源）、同步导入、增量更新、**状态回流**（外部关闭→本地归档；外部重开→重新打开；终态导入直达 done）、回写（updateCommandTemplate）、失败指数退避。

⚠️ **前置事实**：默认预设按社区 `feishu-cli` 约定写，**未经真实 CLI 验证**。两条路径二选一：
- **A（CLI 路径）**：确认你实际使用的飞书 CLI，若与默认不同，在 settings 写 `sourcePreset_feishu` 覆盖 `binary/installCommand/authLoginCommand/authStatusCommand/fetchCommandTemplate/updateCommandTemplate`（向导卡有提示文案）；然后走向导：一键安装 → 扫码授权（二维码/在线授权按钮）→ 一键建源 → 立即同步；
- **B（开放平台 API 直连）**：若 CLI 方案不合用，需要新写一个 `feishu` 类型连接器（app_id/app_secret → tenant_access_token → 任务 API），向导 UI 复用——这是代码工作，不是纯验证。

验证要点：
- fetchCommand 输出 `[{ref,title,description,url,status}]` → 卡片出现在画布（⬇导入徽标）；
- 二次同步改标题 → 卡片原地更新（不重复建卡）；
- 外部 `status:"closed"` → 本地卡自动 done；改回 `status:"open"` → 卡片回 todo；
- 派发的卡 run 结束 → updateCommandTemplate 被执行（CLI 侧确认任务状态/备注变更）；
- 断网/错误命令 → toast 报错 + `last_sync_status` 记录 error，轮询间隔翻倍（日志观察两次自动同步间隔拉长）。

## 3. MetaRag 知识库接地

**覆盖逻辑**：`queryExternalKnowledge` → 拆解增强 + AI 会话知识库开关；失败静默降级。

步骤：启动 MetaRag（9000）→ settings 配 `metarag_base_url=http://127.0.0.1:9000`（可选 `metarag_api_key`、`metarag_kb_ids`）→ AI 会话切「模型会话」开「知识库」提问 → 确认回答引用了库内内容（响应 `grounded:true`）；AI 拆解时确认 prompt 注入了【外部知识库参考】。

## 4. 飞书通知

**覆盖逻辑**：`integrations/notify.ts` 复用 `feishu_webhook_url`；验收未通过/run 失败时推送卡片卡片名、达标比、未达成条目。

步骤：配 webhook → 派发一张必然失败/验收不通过的卡片 → 群里应收到 ⚠️ 卡片消息（Run 完成通知走 agentRunner 原有通道，同一配置）。

## 5. 已完成、无需重复验证（本轮实测背书）

- 画布一键派发（⏵ → in_progress → watcher 结算 → review）+ runId 结构错配修复；
- 卡片就地编辑/弹窗自动保存/清单改名/空值防护/预设快捷填入；
- 三步向导（假命令端到端）+ PNG 二维码 + 在线授权按钮；
- 连接器导入/去重/增量更新/退避、危险输出扫描、assistant cardId 通路——均有单测（291/291）。

## 6. 已知边界（有意为之，非缺陷）

- codex/pi 无进程内监督，仅有输出危险标记扫描（启发式事后网）；
- claude 派发消耗真实 token，依赖本机 `~/.claude` 凭据；
- `feishu-cli` 未安装时向导显示"未安装"并禁用后续步骤——正确行为。
