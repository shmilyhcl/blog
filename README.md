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

多项目（Board）看板 + Sprint 进度追踪 + Agent 一键派发：

- **拖拽式卡片** — react-grid-layout 自由布局，拖拽/缩放，布局持久化
- **Sprint 管理** — planned → active → completed 状态机，事务激活（自动把其他 Sprint 改回 planned）；卡片可绑定 Sprint，按完成数/总数显示进度 + 剩余天数
- **Card Detail** — Markdown 描述（编辑/预览切换）+ 子任务 checklist（勾选/删除/新增）
- **Agent Dispatch** — 一键发送卡片到当前 Board 的 Agent（loopback HTTP 调用 `/api/agent/runs`）；后端 2s 轮询 watcher 监听 run 完成，把摘要回写到卡片
- **甘特图** — 纯 SVG Sprint 时间线：月份刻度 + 进度条 + 今日红色虚线
- **筛选 / 搜索** — 标题搜索 + 状态/优先级/标签过滤（client-side）
- **推送回看板** — Agent 运行结束后，可从 Agent 面板一键把 run 结果作为 done 卡片推到任一 Board/Sprint
- **快捷键** — `n` 新卡片、`/` 搜索、`s` 切侧栏、`t` 切时间线、`Esc` 关 Modal

详细设计见 [`docs/superpowers/specs/2026-09-20-board-design.md`](docs/superpowers/specs/2026-09-20-board-design.md)。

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
npm run test        # 149 个单元测试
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
├── db/sqlite.ts          # 数据库层（runs/nodes/subtasks/story/knowledge）
├── routes/               # 拆分路由：knowledge（知识库）、story（小说工作流 + 后台导出任务）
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
