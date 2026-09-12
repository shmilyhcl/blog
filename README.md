# Dual Agent Orchestrator

双智能体编排系统 — 集成真实网页抓取、多 LLM 供应商、自动架构设计、任务分解、TDD 的 AI 开发助手平台。用户在 Web UI 描述需求，系统自动完成「调研 → 功能清单确认 → 架构设计 → 多 Agent 并行编码 → 逐项验收」的完整交付流程；另含小说创作可视化编排与 RAG 知识库。

## 架构概览

```
┌─────────────────────────────────────────────────────────────┐
│                    React 19 前端 (Vite 7)                    │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐       │
│  │ 数据抓取 │ │ 开发者   │ │ 项目检视 │ │ 控制台   │       │
│  └────┬─────┘ └────┬─────┘ └────┬─────┘ └────┬─────┘       │
│       │   小说创作编排 │ RAG 知识库 │ 知识采集   │             │
└───────┼─────────────┼─────────────┼────────────┼───────────┘
        │             │             │            │
┌───────┴─────────────┴─────────────┴────────────┴───────────┐
│                  Express 5 后端 (tsx)                        │
│  Agent Runner │ MCP Server │ Cron │ Safety Rules │ Uploader │
└─────────┬──────────────────┬─────────────────┬──────────────┘
          │                  │                 │
┌─────────┴──────────────────┴─────────────────┴──────────────┐
│  Gemini │ OpenAI │ DeepSeek │ OpenRouter │ 阿里百炼           │
│  Dev.to API │ Hacker News │ GitHub Trending                  │
│  SQLite (better-sqlite3 + sqlite-vec 向量检索)                │
└─────────────────────────────────────────────────────────────┘
```

## 核心能力

### 双智能体开发流水线

| 功能 | 说明 |
|------|------|
| **真实网页调研** | Dev.to / Hacker News / GitHub Trending 实时抓取，分析开源项目功能清单、设计模式 |
| **应用类型识别** | 自动识别需求类型（Todo/Blog/天气/……）并补全功能清单 |
| **5 家 LLM 供应商** | Gemini / OpenAI / DeepSeek / OpenRouter / 阿里百炼，熔断自动切换 |
| **分场景模型切换** | 调研/审查用低价模型，编码用高价模型 |
| **架构设计阶段** | 编码前自动生成 design.md |
| **任务分解 + 并行** | 自动拆分子任务，无依赖子任务多 Agent 并行执行 |
| **TDD** | 开发过程中自动编写测试 |
| **回归测试保护** | git diff 分析检测可疑变更 |
| **功能清单逐项验收** | 交付前对确认过的清单逐条核对 |
| **异常恢复** | 错误诊断面板、中断后继续执行、人工「放行并继续」 |
| **增量开发模式** | 已有项目上继续迭代 |
| **飞书通知** | 任务完成/失败自动推送 |

### 小说创作工作流

可视化节点编排（属性 → 生成 → 章节连线），支持大纲/人设/世界观逐属性解析、网页内容抓取导入、文件上传解析（PDF/DOCX/TXT/MD）、逐章生成并导出 Markdown。

### RAG 知识库

文档上传解析 → 分块 → 向量化（sqlite-vec）→ 检索问答；支持 URL 采集（HTML → Markdown）与本地目录监听自动入库，按分类组织文档。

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

Agent 生成的项目默认输出到 `/Users/shmily/tmp/assets/`（可用 `workingDir` 覆盖），不会污染本仓库。

## 测试

```bash
npm run lint        # TypeScript 类型检查（tsc --noEmit）
npm run test        # 111 个单元测试
npm run test:e2e    # 端到端测试（需先启动服务器并配置 LLM Key）
npm run build       # 前端 vite build + 后端 esbuild 打包 dist/server.cjs
```

## 项目结构

```
server.ts                 # Express API（路由 + Vite SPA 集成）
src/
├── agentRunner.ts        # 核心编排（双 Agent + 多 Agent + TDD + 验收）
├── agent/                # agentRunner 模块化导出入口
├── mcpserver.ts          # MCP 工具层（真实抓取 + Shell + fetch）
├── safetyRules.ts        # 确定性安全规则（危险命令拦截 / 白名单放行）
├── llm.ts                # 多供应商统一 LLM 适配
├── db/sqlite.ts          # 数据库层（runs/nodes/subtasks/story/knowledge）
├── routes/knowledge.ts   # 知识库 API
├── knowledge/            # URL 采集、文件解析、目录监听
├── rag/                  # 分块、向量化、检索
├── types/                # 类型定义（含小说工作流）
├── components/           # React UI（Agent 面板 / StoryWorkflow / RAG / 知识库）
config/tech-templates.json # 技术栈模板
```

## 许可证

MIT
