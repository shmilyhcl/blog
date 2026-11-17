# Dual Agent Orchestrator

[English](README.md) | **简体中文**

双智能体编排系统 — 集成真实网页抓取、多 LLM 供应商、自动架构设计、任务分解、TDD 的 AI 开发助手平台。用户在 Web UI 描述需求，系统自动完成「调研 → 功能清单确认 → 架构设计 → 多 Agent 并行编码 → 逐项验收」的完整交付流程；另含小说创作可视化编排、工作看板（Sprint + Agent Dispatch）与 RAG 知识库。

## 架构概览

```
┌─────────────────────────────────────────────────────────────┐
│                    React 19 前端 (Vite 7)                    │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐       │
│  │ 数据抓取 │ │ 开发者   │ │ 项目检视 │ │ 控制台   │       │
│  └────┬─────┘ └────┬─────┘ └────┬─────┘ └────┬─────┘       │
│       │   小说创作编排 │ RAG 知识库 │ 知识采集   │             │
│       │   工作看板（Sprint + Agent Dispatch）              │
└───────┼─────────────┼─────────────┼────────────┼───────────┘
        │             │             │            │
┌───────┴─────────────┴─────────────┴────────────┴───────────┐
│                  Express 5 后端 (tsx)                        │
│  Agent Runner │ MCP Server │ Cron │ Safety Rules │ Uploader │
└─────────┬──────────────────┬─────────────────┬──────────────┘
          │                  │                 │
┌─────────┴──────────────────┴─────────────────┴──────────────┐
│  Gemini │ OpenAI │ DeepSeek │ OpenRouter │ 阿里百炼           │
│  Dev.to │ Hacker News │ GitHub Trending │ DuckDuckGo/Bing    │
│  SQLite (better-sqlite3 + sqlite-vec 向量检索)                │
└──────────────────────────────────────────────────────────────┘
```

## 核心能力

### 双智能体开发流水线

| 功能 | 说明 |
|------|------|
| **真实网页调研** | Dev.to / Hacker News / GitHub Trending 实时抓取 + DuckDuckGo/Bing 通用网页搜索（自动降级），分析开源项目功能清单、设计模式 |
| **应用类型识别** | 自动识别需求类型（Todo/Blog/天气/……）并补全功能清单 |
| **5 家 LLM 供应商** | Gemini / OpenAI / DeepSeek / OpenRouter / 阿里百炼，熔断自动切换 |
| **分场景模型切换** | 调研/审查用低价模型，编码用高价模型 |
| **架构设计阶段** | 编码前自动生成 design.md |
| **任务分解 + 并行** | 自动拆分子任务，无依赖子任务多 Agent 并行执行；分解时声明文件清单并检测重叠，防并行写冲突 |
| **TDD** | 开发过程中自动编写测试 |
| **回归测试保护** | git diff 分析检测可疑变更 |
| **功能清单逐项验收** | 交付前对确认过的清单逐条核对；卡片可配 `verify_command`（如 `npm test`）真实执行，**失败时机械覆盖 LLM 判定、强制打回** |
| **异常恢复** | 错误诊断面板、中断后继续执行、人工「放行并继续」 |
| **增量开发模式** | 已有项目上继续迭代 |
| **实时指标** | API 调用次数 / Token 消耗 / 估算成本 / 成功率 / Claude 连接池状态仪表盘 |
| **飞书通知** | 任务完成/失败自动推送 |

### MCP 工具集（Agent 可调用）

| 工具 | 说明 |
|------|------|
| `fetch_webpage` | Dev.to / Hacker News / GitHub Trending 分类抓取或直接抓取 URL |
| `web_search` | 通用网页搜索（DuckDuckGo → Bing 自动降级），用于任意主题调研 |
| `write_file` | 写文件，强制路径围栏（词法 + symlink 双重 containment，禁止越界与敏感路径） |
| `read_file` | 读文件（同围栏；拒绝 `.env`、私钥等敏感文件，256KB 截断） |
| `list_directory` | 列目录（同围栏，禁止越界） |
| `execute_bash_command` | Shell 执行，经确定性安全规则判定（危险模式黑名单 + 白名单 + `uncertain` 转 LLM 兜底评审） |

### 安全机制（三层）

1. **确定性规则层**（`src/safetyRules.ts`）：危险命令黑名单（大小写不敏感）、直调白名单、写路径越界硬拦截，三态判定 `allow`/`block`/`uncertain`
2. **执行层围栏**（`src/mcpserver.ts`）：`write_file`/`read_file`/`list_directory` 强制词法 + symlink 解析双重路径 containment，独立于上层判定
3. **访问控制**：设置 `AUTH_TOKEN` 环境变量后所有 `/api` 请求需携带令牌；服务器绑定**非环回地址且未设 AUTH_TOKEN 时默认拒绝启动**（显式设置 `ALLOW_INSECURE_BIND=1` 才放行并告警）

### 小说创作工作流

可视化节点编排（属性 → 生成 → 章节连线），支持大纲/人设/世界观逐属性解析、网页内容抓取导入、文件上传解析（PDF/DOCX/TXT/MD）、逐章生成并导出 Markdown。整本导出为后台任务：提交后立即返回任务 ID，逐章生成并实时显示进度（已完成 x/y），支持断点续写（已有章节自动跳过）。整本生成带**连续性账本**：每章由同一次调用顺带产出前情摘要与新埋伏笔，注入后续章节 prompt（最近 3 章摘要 + 未回收伏笔清单，`continuity.json` 随断点恢复兼容）；手动改稿保存前自动留 `.bak` 备份。

### RAG 知识库

文档上传解析 → 分块 → 向量化（sqlite-vec）→ 检索问答；嵌入采用批量请求（每 64 块一次调用）并通过内容哈希缓存去重，重复内容不再重复计费；支持 URL 采集（HTML → Markdown）与本地目录监听自动入库，按分类组织文档。热点中心条目与数据抓取面板的采集文章均可一键入库并向量化（`/trending/save-to-knowledge` 与 `/api/knowledge/from-collected` 双通道）。

### 工作看板（Board）

多项目（Board）看板 + Sprint 进度追踪。定位是**连接与增强层**：把外部待办接进看板，经 AI 拆解与验收门后派发本地编码 Agent，结果再回写外部系统。

- **拖拽式卡片 + 就地编辑** — react-grid-layout 自由布局，拖拽/缩放/布局持久化；卡片标题与描述**点击即改**，详情弹窗所有字段**自动保存**，子任务清单点击重命名；新卡片输入框保持焦点可连续录入
- **Sprint 管理** — planned → active → completed 状态机，事务激活；卡片上迭代下拉就地切换；纯 SVG 甘特图（月份刻度 + 进度条 + 今日虚线）
- **外部任务数据源** — 连接器抽象（`cli` 命令约定 / `local` 本地项目记忆），手动同步 + 定时轮询自动导入（失败指数退避）；按 `external_ref` 去重并增量更新；支持**状态回流**与完成后 `updateCommandTemplate` 回写
- **飞书一键接入向导** — 检测 CLI → 一键安装 → 扫码授权（服务端生成二维码）→ 一键创建数据源
- **AI 拆解** — 一键把卡片拆为待办清单 + 验收标准 + 客观验证命令建议；可结合 MetaRag 外部知识库与本地项目记忆增强
- **Agent 派发** — 自动扫描本机编码 Agent（Claude Code / Codex / PI），每张卡片在**独立 git worktree** 中执行，全局并发闸控制并行度；派发目标自动携带待办清单 + 验收标准 + 上轮未达标项
- **自定义执行器（零代码）** — 通过 `custom_agent_executors` 设置注册任意 CLI Agent（见下文「扩展性」），派发端点即刻接受
- **可选 Docker 隔离** — 设置 `dispatch_docker_image` 后通用执行器在容器内运行（见下文「扩展性」）
- **验收门 + 状态闭环** — 验收员逐条判定验收标准，支持客观验证命令真实执行（失败机械打回）；通过 → done；未达标 → review（✓ x/y 徽标 + 逐条原因持久化）；飞书 webhook 通知
- **PR 直接创建** — PR 弹窗支持在卡片工作目录 `gh pr create` 真实建 PR（无 gh 或失败时回落预填网页链接）
- **验收通过自动 PR** — 设置 `auto_pr_on_acceptance=1` 后，验收通过自动 push 分支并建 PR，链接进飞书通知（失败不阻断结算）
- **热点中心与每日晨报** — 9+ 平台热榜聚合（可导入看板 / 派发调研 / 入库知识库）；🔔 可设每日定时晨报：跨源去重 + 关键词过滤后按平台分组推送飞书
- **画布实时化 / AI 会话 / 快捷键** — 卡片 5s 静默轮询；聊天抽屉双模式（Claude CLI 连续会话 / 模型直聊），回答可一键存为卡片；`n` 新卡片、`/` 搜索、`s` 侧栏、`t` 时间线、`?` 帮助

### 多机 Agent 舰队（2026-11）

个人多机算力池：多台电脑、多个 Agent CLI、每机每日额度不同——统一发现 / 注册 / 派发 / 联调 / 部署。分层原则：**发现注册画像只在全局「Agent 发行中心」，项目下纯使用**。

- **Agent 发行中心** — 自动扫描本机 PATH 与 `~/.claude` 等配置目录发现候选 CLI，SSH 远端扫描 + 一键安装（官方安装命令白名单）；额度/画像/探活唯一维护点；舰队事件流可审计自主行为
- **项目侧只做选用** — 只读节点卡 + 启用勾选 + 角色→节点绑定矩阵（auto 按分角色胜率+剩余额度智能匹配，额度耗尽自动故障转移）
- **跨机接力协议** — 分支即上下文：SSH 开跑拉远端分支最新，结束前硬性 commit/push，结算发现脏工作区自动补提交——额度耗尽换机不丢代码
- **联调编排器** — qa/deploy 卡派发前用纯 git 把上游卡分支合并进联调分支，冲突拦截 + 飞书通知；模型只负责在合并好的树上跑验证
- **部署矩阵 + 审批门** — 卡片可配多机部署目标（节点+目录+命令），验收后逐台 SSH 执行，结果写卡片评论 + 推飞书
- **Watchdog / 心跳 / 真实额度** — 运行停滞检测 + 飞书提醒（绝不自动终止）、SSH 节点 5min 探活、ccusage 真实额度回流覆盖估算、分角色胜率画像
- **K0 项目启动流水** — 一键串起「拉飞书待办 → 就绪门（上下文不足置等待、绝不盲目派发）→ 拆分 → 派发 → Sprint 自动完结 → 飞书汇总」，支持定时触发
- **三层记忆** — 任务记忆随卡分支跨机携带 / 项目决策·踩坑账本（结算自动提炼去重）/ 全局用户记忆；上下文分段预算，超限外置零丢失

外部知识库（MetaRag）：在「知识库 → 设置」配置 `metarag_base_url` 后，RAG 问答与卡片拆解将检索外部知识库。

**验证指南**：各环节（LLM 拆解/验收、真实飞书、MetaRag、通知）的前置条件、操作步骤与预期结果见 [`docs/verification-runbook.md`](docs/verification-runbook.md)。

## 快速开始

### 本地运行（Node 22+）

```bash
npm install
cp .env.example .env        # 配置 API Keys（建议设置 AUTH_TOKEN）
npm run dev                 # http://localhost:3000
```

默认绑定 `127.0.0.1`，单机使用安全。Agent 生成的项目默认输出到 `./agent-projects/`（已 gitignore）。

### Docker 部署

```bash
cp .env.example .env        # 填入 LLM Keys + AUTH_TOKEN（Docker 模式必填）
docker compose up -d        # http://127.0.0.1:3000
```

说明：

- compose 默认只把端口绑到宿主机 `127.0.0.1`；去掉前缀可暴露到局域网（鉴权仍强制）。
- 数据（SQLite 数据库、上传文件、生成的项目）存放在命名卷中，升级镜像不丢数据。
- 镜像内预装了 `claude` / `codex` CLI，看板派发开箱可用 —— 注意 **Agent 与 CLI 命令在容器内执行而非宿主机**；其他 Agent 需自定义镜像（`--build-arg INSTALL_AGENT_CLIS=0` 可构建更精简的基础镜像）。
- CI（GitHub Actions）在每次 push / PR 上跑类型检查 + 全量单测 + Docker 镜像构建。

## 扩展性

**自定义 Agent 执行器（零代码）。** 调 `POST /api/settings/kv`，key 为 `custom_agent_executors`：

```json
[
  { "id": "gemini", "name": "Gemini CLI", "command": "gemini", "args": "-prompt-stdin" },
  { "id": "opencode", "command": "opencode run" }
]
```

每个条目即刻成为可派发执行器（通用适配器：stdin 提示词、退出码定结果）。按执行器覆盖参数：`agentExecArgs_<id>`。

**派发 Docker 隔离。** 设置 `dispatch_docker_image`（或环境变量 `DISPATCH_DOCKER_IMAGE`）后，通用执行器派发变为：

```bash
docker run --rm -i --user <uid>:<gid> -v <卡片worktree>:/workspace -w /workspace \
  [DISPATCH_DOCKER_EXTRA_ARGS] <镜像> <agent-cli> <参数>   # 提示词经 stdin 传入
```

额外参数（如 `-e OPENAI_API_KEY`、`--network=none`）配在 `dispatch_docker_extra_args` —— 容器内环境刻意保持最小。Claude 深度监督流水线始终在宿主机运行。

**PR 真实创建。** 卡片 PR 弹窗生成结构化标题/正文/改动清单后，可直接在卡片工作目录调用 `gh pr create`（需安装并登录 gh、分支已推送；已存在时自动定位既有 PR），无 gh 时回落 GitHub/GitLab 预填网页链接。

## 环境变量

| 变量 | 说明 |
|------|------|
| `GEMINI_API_KEY` 等 5 家 | 各 LLM 供应商 API Key |
| `FEISHU_WEBHOOK` | 飞书通知 webhook（可选） |
| `PORT` | 服务器端口（默认 3000） |
| `HOST` | 绑定地址（默认 `127.0.0.1`） |
| `AUTH_TOKEN` | `/api` 访问令牌；**非环回绑定与 Docker 模式下必填** |
| `ALLOW_INSECURE_BIND` | 设为 `1` 才允许无 AUTH_TOKEN 的非环回绑定（危险） |
| `ASSETS_DIR` | Agent 生成项目根目录（默认 `./agent-projects`） |
| `DISPATCH_DOCKER_IMAGE` / `DISPATCH_DOCKER_EXTRA_ARGS` | 通用派发的 Docker 隔离配置（见「扩展性」） |

## 文档

| 文档 | 内容 |
|---|---|
| [docs/architecture.md](docs/architecture.md) | 架构设计（模块分层 / 关键子系统 / 数据层 / 安全模型 / 已知债） |
| [docs/deployment.md](docs/deployment.md) | 部署说明（本地 / Docker / 环境变量 / 备份 / 安全清单 / CI） |
| [docs/usage.md](docs/usage.md) | 使用说明（开发 / 数据获取 / 写作三场景手册 + 设置项速查） |
| [docs/key-flows.md](docs/key-flows.md) | 关键流程时序（派发闭环 / 验收门 / 自动 PR / 晨报 / 入库 / 小说生成 / failover） |
| [docs/fleet-orchestration-plan.md](docs/fleet-orchestration-plan.md) | 多机舰队编排（CLI 调研表 / 分层原则 / M1-M6 实施计划） |
| [docs/agent-lifecycle-roles.md](docs/agent-lifecycle-roles.md) | Agent 角色分工 · 项目生命周期 · 异常处置矩阵 |
| [docs/context-memory-design.md](docs/context-memory-design.md) | 上下文组织与三层记忆体系设计 |
| [docs/TODO.md](docs/TODO.md) | 待办与路线图（待验证清单 / P1-P3 / 明确不做） |
| [docs/verification-runbook.md](docs/verification-runbook.md) | 功能验证手册（前置条件 / 步骤 / 预期） |

## 测试

```bash
npm run lint        # TypeScript 类型检查（tsc --noEmit）
npm run test        # 487 个单元测试
npm run test:e2e    # 端到端测试（需先启动服务器并配置 LLM Key）
npm run build       # 前端 vite build + 后端 esbuild 打包 dist/server.cjs
```

## 项目结构

```
server.ts                 # Express API（双 Agent / MCP / Cron / 设置路由 + Vite SPA 集成）
Dockerfile / docker-compose.yml / .github/workflows/ci.yml   # Docker 部署与 CI
src/
├── agentRunner.ts        # 核心编排（双 Agent + 多 Agent + TDD + 验收）
├── mcpserver.ts          # MCP 工具层（抓取 / 搜索 / 读写文件 / Shell，读写均带路径围栏）
├── safetyRules.ts        # 确定性安全规则
├── llm.ts                # 多供应商统一 LLM 适配（5 家 + 熔断 + 指标埋点）
├── integrations/         # 看板连接层：任务源、执行器注册表（发现/安装/用量）、拆解与验收管道、飞书
├── services/             # 舰队编排（跨机接力/联调/部署矩阵/Watchdog/K0/就绪门）、派发队列、三层记忆、晨报、PR
├── routes/               # 拆分路由：knowledge / story / board / integrations
├── rag/                  # 分块、批量嵌入（内容去重缓存）、向量检索
└── components/           # React UI（board/ 为看板模块，console/ 为控制台）
```

前端采用按面板代码分割（React.lazy），主 chunk 约 339KB。

## 许可证

MIT
