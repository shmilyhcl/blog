# Dual Agent Orchestrator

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
└─────────────────────────────────────────────────────────────┘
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
| **功能清单逐项验收** | 交付前对确认过的清单逐条核对 |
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
3. **可选鉴权**：设置 `AUTH_TOKEN` 环境变量后所有 `/api` 请求需携带令牌（`Authorization: Bearer` 或 `?token=`），前端首次访问时引导输入

### 小说创作工作流

可视化节点编排（属性 → 生成 → 章节连线），支持大纲/人设/世界观逐属性解析、网页内容抓取导入、文件上传解析（PDF/DOCX/TXT/MD）、逐章生成并导出 Markdown。整本导出为后台任务：提交后立即返回任务 ID，逐章生成并实时显示进度（已完成 x/y），支持断点续写（已有章节自动跳过）。

### RAG 知识库

文档上传解析 → 分块 → 向量化（sqlite-vec）→ 检索问答；嵌入采用批量请求（每 64 块一次调用）并通过内容哈希缓存去重，重复内容不再重复计费；支持 URL 采集（HTML → Markdown）与本地目录监听自动入库，按分类组织文档。

### 工作看板（Board）

多项目（Board）看板 + Sprint 进度追踪。定位是**连接与增强层**：把外部待办接进看板，经 AI 拆解与验收门后派发本地编码 Agent，结果再回写外部系统。

- **拖拽式卡片 + 就地编辑** — react-grid-layout 自由布局，拖拽/缩放/布局持久化；卡片标题与描述**点击即改**（Enter/点击空白保存），详情弹窗所有字段**自动保存**（无保存按钮），子任务清单点击重命名；新卡片输入框保持焦点可连续录入
- **Sprint 管理** — planned → active → completed 状态机，事务激活（自动把其他 Sprint 改回 planned）；卡片上**迭代下拉就地切换归属**（启用迭代标 ● 置顶，未归属显示「＋ 迭代」）；新建卡片默认入迭代：侧栏筛选优先 → 兜底启用迭代 → 无则 Backlog；纯 SVG 甘特图（月份刻度 + 进度条 + 今日虚线）
- **外部任务数据源** — 连接器抽象（`cli` 命令约定 / `local` 本地项目记忆），手动同步 + 定时轮询自动导入（失败指数退避，上限 30 分钟）；按 `external_ref` 去重并**增量更新**已导入卡片；支持**状态回流**（fetchCommand 输出可带 `status`：外部关闭 → 本地自动归档，外部重开 → 重新打开，终态导入直达 done）；完成后经 `updateCommandTemplate` 回写外部系统
- **飞书一键接入向导** — 数据源弹窗内三步完成：检测 CLI → **一键安装** → **扫码授权**（服务端从授权链接生成二维码）或**在线授权一键打开** → 一键创建数据源；全部命令模板可经 `sourcePreset_feishu` 设置覆盖以适配你的 CLI
- **AI 拆解** — 一键把卡片拆为待办清单（写入子任务 checklist）+ 验收标准；可结合 MetaRag 外部知识库与本地项目记忆增强
- **Agent 派发** — 自动扫描本机编码 Agent（Claude Code / Codex / PI，未安装项禁用可选）；派发目标自动携带待办清单 + 验收标准 + **上轮未达标项**；Board 级项目工作目录（缺省回落 `agent-projects` 沙箱，Agent 永不跑在编排器仓库内）
- **验收门 + 状态闭环** — run 结束后由验收员逐条判定验收标准：支持**客观验证命令**（卡片可配 `verify_command`，AI 拆解会自动建议如 `npm test`，验收时在工作目录真实执行、退出码与输出作为客观证据）；通过 → done；未达标 → review（✓ x/y 徽标 + 逐条原因持久化），重试派发自动带上失败条目；验收未通过/运行失败可推送飞书 webhook 通知
- **画布实时化** — 卡片 5s 静默轮询（页面隐藏时暂停）：数据源导入、执行完成、验收结算即时上墙
- **AI 会话** — 聊天抽屉双模式：开发助手（Claude CLI 连续会话，带工具执行）/ AI 会话（模型配置直聊，可选 MetaRag 知识库接地）；回答可**一键存为看板卡片**
- **推送回看板 / 快捷键** — Agent 运行结果可一键推为卡片；`n` 新卡片、`/` 搜索、`s` 侧栏、`t` 时间线、`?` 帮助、`Esc` 关弹窗

外部知识库（MetaRag）：在「知识库 → 设置」配置 `metarag_base_url`（可选 `metarag_api_key`、`metarag_kb_ids`）后，RAG 问答与卡片拆解将检索外部知识库；连接器 CLI 约定见数据源弹窗内说明（fetchCommand 输出 `[{ref,title,description,url,status}]` JSON）。

**验证指南**：各环节（LLM 拆解/验收、真实飞书、MetaRag、通知）的前置条件、操作步骤与预期结果见 [`docs/verification-runbook.md`](docs/verification-runbook.md)。

## 快速开始

```bash
npm install
cp .env.example .env.local   # 配置 API Keys
npm run dev                  # http://localhost:3000
```

### 环境变量

| 变量 | 说明 |
|------|------|
| `GEMINI_API_KEY` | Google Gemini API Key |
| `OPENAI_API_KEY` | OpenAI API Key |
| `DEEPSEEK_API_KEY` | DeepSeek API Key |
| `OPENROUTER_API_KEY` | OpenRouter API Key |
| `DASHSCOPE_API_KEY` | 阿里百炼 API Key |
| `FEISHU_WEBHOOK` | 飞书通知 webhook（可选） |
| `PORT` | 服务器端口（默认 3000） |
| `ASSETS_DIR` | Agent 生成项目的根目录（默认 `./agent-projects`） |
| `AUTH_TOKEN` | 可选访问令牌：设置后所有 `/api` 请求需携带（前端会引导输入一次） |

Agent 生成的项目默认输出到 `./agent-projects/`（已加入 .gitignore，可用 `ASSETS_DIR` 覆盖），相对 `workingDir` 输入也相对该目录解析，不会污染本仓库。

## 测试

```bash
npm run lint        # TypeScript 类型检查（tsc --noEmit）
npm run test        # 281 个单元测试
npm run test:e2e    # 端到端测试（需先启动服务器并配置 LLM Key）
npm run build       # 前端 vite build + 后端 esbuild 打包 dist/server.cjs
```

## 项目结构

```
server.ts                 # Express API（双 Agent / MCP / Cron / 设置路由 + Vite SPA 集成）
src/
├── agentRunner.ts        # 核心编排（双 Agent + 多 Agent + TDD + 验收）
├── agent/                # 规范子模块：metrics（指标）、todo（执行阶段清单）
├── mcpserver.ts          # MCP 工具层（抓取 / 搜索 / 读写文件 / 列目录 / Shell，读写均带路径围栏）
├── safetyRules.ts        # 确定性安全规则（危险命令拦截 / 路径围栏 / 直调白名单）
├── llm.ts                # 多供应商统一 LLM 适配（5 家供应商 + JSON 解析助手 + 指标埋点）
├── context-manager.ts    # 上下文压缩（分层压缩 + 按运行缓存）
├── db/sqlite.ts          # 数据库层（runs/nodes/subtasks/story/knowledge/boards/task_sources）
├── integrations/         # 看板连接层：任务源连接器、Agent 执行器、拆解与验收管道、MetaRag 适配器、飞书预设向导
├── routes/               # 拆分路由：knowledge（知识库）、story（小说）、board（看板）、integrations（数据源/执行器/AI 会话）
├── knowledge/            # URL 采集、文件解析、目录监听
├── rag/                  # 分块、批量嵌入（内容去重缓存）、向量检索
├── types/                # 类型定义（含小说工作流）
├── components/           # React UI
│   ├── console/          # 控制台 7 个子 Tab 模块（拓扑/Cron/MCP/数据库/供应商/进度/指标）
│   └── feedback.tsx      # 全局反馈层（toast + 确认弹窗）
config/tech-templates.json # 技术栈模板
```

前端采用按面板代码分割（React.lazy，首次访问加载、之后保活），主 chunk 约 339KB。

## 许可证

MIT
