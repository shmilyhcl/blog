# 使用说明（场景手册）

> 最后更新：2026-10-28 · 面向日常操作，按场景组织；原理见 [architecture.md](architecture.md)，流程细节见 [key-flows.md](key-flows.md)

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

## 10. 免费额度下的实用建议

- 免费档（如 ~1 RPM）下，拆解/验收/评审连环调用容易触发限流排队——已有 429 指数退避，但把不急的重派发错峰做更稳
- 监控指标面板看 token/成本趋势；`board_daily_budget_usd` 可做硬闸
- 知识库重复内容有嵌入缓存，不重复计费

## 11. 快捷键（看板）

`n` 新卡片 · `/` 搜索 · `s` 侧栏 · `t` 时间线 · `?` 帮助 · `Esc` 关弹窗
