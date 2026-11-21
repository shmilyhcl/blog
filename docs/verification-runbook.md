# 看板连接层 — 验证运行手册

> 目的：逻辑开发已完成（见 CHANGELOG 2026-09-28/09-30 两条目），本文档固化**待验证项**的前置条件、操作步骤与预期结果。新会话按此逐项验证即可，无需回溯上下文。
>
> 最后更新：2026-11-17（补 §8 舰队真环境验证轮）· 对应提交 `6dc55e4`+`31da4ae` 起陆续扩展 · 单测 487/487 ✅
>
> **验证轮结果速览**：§1-§4（2026-09-30）✅/⏸️ 见各节「本轮结果」；§7 个人场景三连（2026-10-28）；**§8 舰队真环境轮（2026-11-13）：4 个真问题当日修复，遗留阻塞=目标机凭据 401 待重登**。详见各节。

---

## 0. 验证前统一准备

```bash
npm install && npm run build
PORT=3992 node dist/server.cjs        # 或 npm run dev（tsx 热跑）
# 打开 http://127.0.0.1:3992 → 工作看板
```

| 外部条件 | 配置位置 | 状态（2026-09-30 下午复测） |
|---|---|---|
| LLM API Key（拆解/验收/会话必需） | 设置 → 任一供应商 key | ⚠️ 已配 openai-api（agnes-2.0-flash），但**免费配额扛不住大 prompt**：拆解可过，run 监督循环（reviewRequirements 等大请求）持续 429 |
| feishu CLI（真实飞书闭环） | 向导「一键安装」或手动装 | ⚠️ 本机实际 CLI 是 **lark-cli v1.0.96**（`/opt/homebrew/bin/lark-cli`），已装已授权基础身份，**缺 `task:task:read/write` scope**（§2 已写好 `sourcePreset_feishu` 覆盖，见下） |
| MetaRag（知识库接地） | 启动服务 + `metarag_base_url` 等 settings | ❌ 仍不可用（`/Users/shmily/temp/MetaRag` 目录不存在，9000 未监听） |
| 飞书群机器人 webhook（通知） | settings `feishu_webhook_url` | ✅ 已配置，实测推送成功（§4） |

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

**本轮结果（2026-09-30）**：
- ✅ **拆解全链路实测通过**：真实卡片「验证：Express /health 路由 + 测试」→ AI 拆解产出**待办 6 项**（写入 card_checklist）+ **验收标准 5 条**（写入 cards.acceptance）+ **verifyCommand=`npm test`**（通过 isSafeVerifyCommand 守卫）；拆解结果框、验收标准列表、项目目录、执行器检测（Claude Code 可用 / Codex、PI 未安装禁用）全部正确渲染。
- ✅ **失败结算路径实测 4 次**：run failed（LLM 429）→ 卡片转 review、agent_summary「Agent 运行未成功（failed）」、画布失败 chip + 日志链接、详情弹窗出现「重试」按钮、webhook 收到「卡片执行失败」卡片（与 §4 同通路）。
- ⏸️ **成功闭环（run 完成 → judgeAcceptance → npm test 真实执行 → 验收 x/y 达标 → done）未达成**：agnes 免费配额对监督循环的大 prompt 持续 429，claude 子进程从未启动。**待配额恢复或换付费 key 后重试**（卡片与拆解结果已就绪，弹窗点「重试」即可）。
- 🐛 **新发现 bug A（高优）**：`llm.ts` 供应商 failover 把 openai-api（429×3）自动切到 `google-gemini`，而 genai 客户端复用 `.env.local` 的 `API_BASE_URL`（agnes OpenAI 网关，带 /v1）+ `selectedModel=agnes-2.0-flash`，拼出 `/v1/v1beta/models/agnes-2.0-flash:generateContent` → **404，且 provider 被持久切换后不再自愈**（需手动改回 settings）。跨协议 failover 应校验目标供应商配置自洽（key/协议/模型名匹配），否则宁可不切。
  **✅ 已修复（2026-09-30 三轮）**：failover 限制在同协议家族内且仅选已配置备选，无备选不切换；含 3 个死锁场景单测。见 CHANGELOG「2026-09-30（三）」。
- 🐛 **新发现 bug B（低优，UI）**：`BoardCard.tsx` 验收未执行（acceptance_results 为空）时徽标显示 `✓ 5`（标准总数），视觉上像"5 条全过"，run 失败场景有误导；应显示如 `● 5 条待验收`。**✅ 已修复（2026-11-17）**：改为灰底「● N 条待验收」+ title 注明「尚未执行验收」。
- 🐛 **新发现 bug C（低优，UI）**：详情弹窗内点「AI 拆解」后，子任务计数与清单不即时刷新（显示 0/0），关闭重开才显示 0/6；拆解成功后应 refetch 或本地合并。**✅ 已修复（2026-11-17）**：`handleDecompose` 成功路径补 `onRefreshBoard()`（多角色拆解路径此前已有）。

## 2. 真实飞书闭环（最大待验证项）

**覆盖逻辑**：向导三步（安装→扫码/在线授权→建源）、同步导入、增量更新、**状态回流**（外部关闭→本地归档；外部重开→重新打开；终态导入直达 done）、回写（updateCommandTemplate）、失败指数退避。

⚠️ **前置事实**：默认预设按社区 `feishu-cli` 约定写，**未经真实 CLI 验证**。两条路径二选一：
- **A（CLI 路径）**：确认你实际使用的飞书 CLI，若与默认不同，在 settings 写 `sourcePreset_feishu` 覆盖 `binary/installCommand/authLoginCommand/authStatusCommand/fetchCommandTemplate/updateCommandTemplate`（向导卡有提示文案）；然后走向导：一键安装 → 扫码授权（二维码/在线授权按钮）→ 一键建源 → 立即同步；
- **B（开放平台 API 直连）**：若 CLI 方案不合用，需要新写一个 `feishu` 类型连接器（app_id/app_secret → tenant_access_token → 任务 API），向导 UI 复用——这是代码工作，不是纯验证。

**本轮结果（2026-09-30，路径 A）**：
- ✅ **`sourcePreset_feishu` 覆盖已写入 system_settings**（lark-cli 版命令模板，可继续用或调整）：
  - `binary=lark-cli`、`authStatusCommand=lark-cli auth status`（exit 0=已授权）、`authLoginCommand=lark-cli auth login --domain task`；
  - `fetchCommandTemplate`：`lark-cli task +get-my-tasks --format json -q '<jq 映射 ref/title/description/url/status>'`（jq 表达式含 completed_at→completed 推断，**字段名待授权后实测校准**——飞书任务字段预期为 id/summary/description/completed_at）；
  - `updateCommandTemplate`：shell 分支——`{status}=completed` → `lark-cli task +complete --task-id <剥前缀ref>`，否则 `+comment` 回写摘要。**注意**：连接器传入的 `{ref}` 是 `sourceId:taskId` 前缀格式（taskSources.ts 有意为之），模板内用 `${ref##*:}` 剥前缀兼容。
- ✅ **向导 UI 实测**：preset 覆盖生效后，向导三步显示「已安装 lark-cli → 已授权 → 一键创建数据源（可用）」；一键建源成功（源出现在列表，fetchCommand 正确，自动导入 300s 勾选）。
- ✅ **错误路径实测**：缺 task scope 时「立即同步」→ toast「同步失败：fetchCommand 退出码 3 …missing required scope(s): task:task:read」+ `last_sync_status` 记录 error + 时间戳。（轮询间隔翻倍需长时观察日志，逻辑已有单测。）
- ⏸️ **真实闭环（导入/增量/状态回流/回写）待用户授权 task scope**：`lark-cli` 当前身份缺 `task:task:read`/`task:task:write`。授权后验证顺序：① 手动跑一次 fetchCommand 校准 jq 字段名 → ② 立即同步 → 卡片出现（⬇导入）→ ③ lark-cli 侧改任务标题再同步 → 原地更新 → ④ lark-cli `task +complete` → 同步 → 本地卡 done；`task +reopen` → 回 todo → ⑤ 派发一张卡 run 结束 → 确认 updateCommandTemplate 回写（+complete 或 +comment）。
- 📌 设计备注（非 bug 但值得知晓）：`{ref}` 带前缀是 `taskSources.test.ts` 固化的契约；若未来改代码，建议 connector 层剥离前缀传原始 id，模板可简化。

验证要点：
- fetchCommand 输出 `[{ref,title,description,url,status}]` → 卡片出现在画布（⬇导入徽标）；
- 二次同步改标题 → 卡片原地更新（不重复建卡）；
- 外部 `status:"closed"` → 本地卡自动 done；改回 `status:"open"` → 卡片回 todo；
- 派发的卡 run 结束 → updateCommandTemplate 被执行（CLI 侧确认任务状态/备注变更）；
- 断网/错误命令 → toast 报错 + `last_sync_status` 记录 error，轮询间隔翻倍（日志观察两次自动同步间隔拉长）。

## 3. MetaRag 知识库接地

**覆盖逻辑**：`queryExternalKnowledge` → 拆解增强 + AI 会话知识库开关；失败静默降级。

步骤：启动 MetaRag（9000）→ settings 配 `metarag_base_url=http://127.0.0.1:9000`（可选 `metarag_api_key`、`metarag_kb_ids`）→ AI 会话切「模型会话」开「知识库」提问 → 确认回答引用了库内内容（响应 `grounded:true`）；AI 拆解时确认 prompt 注入了【外部知识库参考】。

**本轮结果（2026-09-30）**：✅ **全链路验证通过**（含 UI）。环境已在本机搭好并保持运行：

**环境搭建（复现步骤）**：
1. MetaRag 位于 `/Users/shmily/tmp/MetaRag`（用户 clone）；`.venv`（pyenv 3.11.10）已 `pip install -e .` + `sqlalchemy[asyncio]`；
2. embedding 用 **ollama**（`brew install ollama` + `ollama serve` + 已拉 `nomic-embed-text` / `qwen2.5:1.5b`）；LLM 走 MetaRag 内置 **本地 qwen2.5:1.5b**（agnes 免费档 RPM≈1/min 扛不住多调用链路，见坑③）；
3. 模型配置的真源是 `storage/metarag.db` 的 `system_config` 表（**覆盖 config.yaml**，坑②），当前 llm=ollama/qwen2.5:1.5b、embedding=ollama/nomic-embed-text；
4. 启动：`cd /Users/shmily/tmp/MetaRag && .venv/bin/uvicorn metarag.api.main:app --host 127.0.0.1 --port 9000`；测试库 `kb_331d503e83fd`（「看板验证库」，含《星尘号登船指南》虚构文档）；
5. 看板 settings 已配 `metarag_base_url=http://127.0.0.1:9000`。

**验证结果**：
- ✅ `queryExternalKnowledge` 直调：答案 + references + `formatKnowledgeBlock` 注入块（【外部知识库参考】+来源片段）全部正确；
- ✅ AI 会话 UI：「AI 会话（模型配置）」→ 开「知识库」→ 提问 → 回答精确复述库内宠物政策（航空箱、行李架下、大型动物不承运）；错误路径也正确（429 时 UI 明确显示调用失败信息）；
- ✅ **AI 拆解注入（决定性证据）**：卡片「核对星尘号宠物登船须知要点」拆解出的验收标准包含「45分钟/5分钟」「20公斤+随身背包」「15星币/公斤」——星尘号为虚构渡轮，这些数字只能来自知识库文档，证明 pipeline.ts:69 拆解增强注入生效。

**踩坑记录（重要）**：
1. **文档上传的 KB 关联表单字段是 `kb_ids`**，不是 API.md 里写的 `knowledge_base_ids`（用错会被静默忽略，`document_knowledge_bases` 表留空 → 按 KB 检索永远零命中）；
2. **模型配置真源是 DB 不是 config.yaml**：首次启动会把模型配置快照进 `system_config` 表并在之后每次启动覆盖 YAML；改 YAML 不生效，要用 `PUT /api/model/config`（注意它会探活，ollama 会被误判 404 拒绝）或直接改 DB 后重启；
3. **agnes 免费档 RPM≈1/min**：单发请求都通，但「检索+作答」「MetaRag+看板」这类短时双调用必 429——这是配额问题非代码 bug。让 MetaRag 用本地 LLM 后链路只剩 1 次 agnes 调用，即可稳定通过；
4. **MetaRag 上游 bug（已本地修复，未提交）**：`metarag/model_adapter/llm/ollama_llm.py` 把 `/api/generate` 的载荷（`prompt` 字段）发给了 `/api/chat` 端点，ollama 收不到 messages 只返回空 → RAG 答案为空串。修复：两处 URL 改为 `/api/generate`。**建议向上游提 PR**；
5. 已知边界：本地 qwen2.5:1.5b 对措辞敏感（问「带猫」检索不到宠物段，问「宠物」正常）；换正式 DashScope key + text-embedding-v3/qwen-max 可整体提升检索与生成质量。

## 4. 飞书通知

**覆盖逻辑**：`integrations/notify.ts` 复用 `feishu_webhook_url`；验收未通过/run 失败时推送卡片卡片名、达标比、未达成条目。

步骤：配 webhook → 派发一张必然失败/验收不通过的卡片 → 群里应收到 ⚠️ 卡片消息（Run 完成通知走 agentRunner 原有通道，同一配置）。

**本轮结果（2026-09-30）**：✅ 两层实测通过——① `notifyFeishu` 直调真实 webhook 返回成功（⚠️ 卡片格式送达配置群）；② §1 的 4 次 run 失败经 pipeline 触发「卡片执行失败」推送（同一通路）。触发 wiring 另有单测（pipeline.test.ts）。

## 5. 已完成、无需重复验证（本轮实测背书）

- 画布一键派发（⏵ → in_progress → watcher 结算 → review）+ runId 结构错配修复；
- 卡片就地编辑/弹窗自动保存/清单改名/空值防护/预设快捷填入；
- 三步向导（假命令端到端）+ PNG 二维码 + 在线授权按钮；
- 连接器导入/去重/增量更新/退避、危险输出扫描、assistant cardId 通路——均有单测（291/291）。

## 6. 已知边界（有意为之，非缺陷）

- codex/pi 无进程内监督，仅有输出危险标记扫描（启发式事后网）；
- claude 派发消耗真实 token，依赖本机 `~/.claude` 凭据；
- `feishu-cli` 未安装时向导显示"未安装"并禁用后续步骤——正确行为。

## 7. 2026-10-28 新功能验证（晨报 / 自动 PR / 连续性 / 入库 embed）

**覆盖逻辑**：见 [key-flows.md](key-flows.md) §3/§4/§6 与 CHANGELOG 2026-10-28。单测共 14 个已全绿，本节只记真环境待确认项。

| 项 | 前置 | 步骤 | 预期 | 状态 |
|---|---|---|---|---|
| 晨报手动触发 | `feishu_webhook_url` 已配 | 热点中心 🔔 面板「立即发送」，或 `POST /api/trending/digest/send` | `{ok:true,sent:true,itemCount≈20+}`；群内收到按平台分组摘要（跨源重复已合并） | ✅ 2026-10-28 实测（9 平台 / 24 条 / 推送成功） |
| 晨报定时触发 | 开 `trending_digest_enabled` + 时间 | 服务跑过到点时刻 | 到点仅推一次；`GET /api/settings/kv` 可见 `trending_digest_last_sent` 记当日 | ⏸️ 待跑一天确认 |
| 自动 PR | `auto_pr_on_acceptance=1` + gh 已登录 + 卡片分支已推送 + worktree 有远端 | 跑一张能通过验收的卡 | run 日志出现「🎁 自动 PR」；飞书通知含 PR 链接；push/gh 失败时卡片仍 done 且通知带原因 | ⏸️ 单测绿，待真机 |
| trending 入库向量化 | 任意热点条目 | 热点条目「入库」→ RAG 问答检索其标题关键词 | 能检索到（修复前 `hasEmbedding=0` 永远搜不到） | ⏸️ 待抽查 |
| 采集条目入库 | 数据抓取面板有条目 | `POST /api/knowledge/from-collected`（body `{itemId}`，id 见 `GET /api/collected`） | 返回 docId/chunks；RAG 可检索 | ⏸️ 待抽查 |
| 连续性账本 | 整本导出 ≥3 章 | 导出后看工程目录 | `continuity.json` 每章含 recap/foreshadowing；从日志/后续章 prompt 可见「前情摘要」块；中断续跑不丢账本 | ⏸️ 待下次导出 |
| 改稿备份 | 画布保存同一章节两次 | 第二次保存后 | 同目录出现 `chapter_xxx.md.bak`（上一版） | ✅ 代码路径简单，随手可验 |

## 8. 多机舰队真环境验证（2026-11-13 轮 + 遗留）

**覆盖逻辑**：M1-M5.5 舰队全链——SSH 节点注册/probe、跨机派发（分支即上下文）、结算/验收、Watchdog/心跳、真实额度回流。mock 路径已有 483+ 单测覆盖，本节只记真环境结果。

**本轮实测（2026-11-13）**：
- ✅ 注册真实 SSH 节点（172.30.0.137）→ probe 在线（274ms）→ 真实卡片跨机派发发起。
- 🐛 **抓到并当日修复 4 个 mock 永远抓不到的问题**（详见 CHANGELOG 2026-11-13）：
  1. 目标机无 Node.js → claude 脚本无法执行（改用官方原生安装器，自包含二进制）；
  2. E8 危险拦截误判（失败 run 的 claude_text 日志恒为 `isSafe=false` → 改精确匹配「危险操作标记」消息）；
  3. macOS probe 对绝对路径的 `which` 误报（改 `command -v`）；
  4. 派发 run 默认 120s 超时对真实远程执行太短（dispatch 补 `maxTime: 600`）。
- ⏸️ **遗留阻塞（当前唯一待验证项）**：目标机 glm-5 凭据 401——凭据属用户域，重登后重跑跨机全链即可（对应 [TODO.md](TODO.md) 待验证清单第 1 条）。

**复跑步骤（凭据重登后）**：① 发行中心 probe 节点确认在线 → ② 建卡（带验收标准 + verify_command）→ SSH 派发 → ③ 确认 run 日志在目标机执行、分支协议 commit/push 生效 → ④ 结算验收 → 飞书通知 → ⑤ Watchdog/心跳在 fleet_events 留痕 → ⑥ 节点操作栏「⟳↓ 同步真实额度」回填 ccusage 数据。

**复核记录（2026-11-17）**：§1 的 bug B 与 bug C 已当日修复（见各条 ✅ 标注），487/487 测试全绿。

**复跑结果（2026-11-21，目标机凭据恢复后）**：
- ✅ **① probe**：SSH 节点在线（348ms，`/Users/shmily/.local/bin/claude` 绝对路径锚定）。
- ✅ **②③ 派发 → 远程执行（核心验证项）**：4 次派发、3 个 run（`i4tc7d2`/`g4upvs3`/`prfnpzx`）**远程 claude 全部真实执行成功**——完整返回系统报告（Darwin 22.6.0 内核 / 主机名 / df / claude 版本），**glm-5 凭据 401 确认解除**；L3 全局记忆注入 targetGoal 实证（「不做平台化；能用代码判断的不交给模型」出现在派发提示最前缀）。
- ✅ **⑤ fleet 定时器**：日志 `[watchdog] fleet timers started: watchdog 300s, heartbeat 300s`；节点心跳在线态正常刷新；fleet_events 为空 = **正确**（本轮无停滞/重试/门禁触发，7 个决策点本就不含普通派发）。
- 🐛 **抓到并修复 2 个 bug A 家族残留**（`llm.ts`，+3 回归测试，490/490）：
  1. `selectModelForTask` 对 review/research 硬编码 `'agnes-2.0-flash'`——换供应商后模型名不跟随（改为回落 `selectedModel`，`reviewModel` 等 per-task override 仍优先）；
  2. `getGenAi` 盲目把 `API_BASE_URL`（agnes OpenAI 网关，带 /v1）塞给 Google SDK → 拼出 `/v1/v1beta/models/...` 恒 404（bug A 同款 URL 形态；改为仅当 URL 明确指向 Google API 形态时才复用）。
- ⏸️ **④ 结算验收仍未闭环——本地 LLM 双双不可用（用户域凭据）**：验收员对 judge 大 prompt 在 agnes 免费档持续 429（§1 同款边界）；临时切 `google-gemini` 后发现 env `GEMINI_API_KEY` 已失效（`API key not valid`，settings `google_api_key` 为空走 env 回落）。**配任一有效 key（付费 agnes / 有效 gemini）后重按派发即可闭环**——卡 `card_mwdvuuyg_m26qn` 与 4 条验收标准已就绪。
- ⛔ **⑥ usage-sync 新已知边界**：ccusage 需要 Node 运行时，而目标机 11-13 有意不装 Node（claude 原生安装器自包含）→ SSH PATH 仅系统 4 目录、无 node/npm/npx，`usage-sync` 报 `npx: command not found`。要么目标机装 Node（顺带解锁 ccusage），要么未来做「本地解析远端 `~/.claude` JSONL」变体。
- 验证后已恢复日常设置（openai-api / agnes-2.0-flash）并停止验证服务。
