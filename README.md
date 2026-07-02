# Dual Agent Orchestrator

双智能体编排系统 — 集成真实网页抓取、多 LLM 供应商、自动架构设计、任务分解的 AI 开发助手平台。

## 架构概览

```
┌─────────────────────────────────────────────────────────────┐
│                    React 前端 (Vite)                        │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐   │
│  │ 数据抓取 │  │ 开发者   │  │ 项目检视 │  │ 控制台   │   │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘  └────┬─────┘   │
└───────┼─────────────┼─────────────┼─────────────┼──────────┘
        │             │             │             │
┌───────┴─────────────┴─────────────┴─────────────┴──────────┐
│                   Express 后端 (tsx)                       │
│  Agent Runner │ MCP Server │ Cron Scheduler │ Safety Rules │
└─────────┬──────────────────┬─────────────────┬──────────────┘
          │                  │                 │
┌─────────┴──────────────────┴─────────────────┴──────────────┐
│  Google Gemini │ OpenAI │ DeepSeek │ Dev.to API │ HN API    │
│  SQLite (better-sqlite3) — runs/logs/settings/items         │
└─────────────────────────────────────────────────────────────┘
```

## 核心能力

| 功能 | 说明 |
|------|------|
| **真实网页抓取** | Dev.to / Hacker News / GitHub Trending，非 mock |
| **5 家 LLM 供应商** | Gemini / OpenAI / DeepSeek / OpenRouter / 阿里百炼 |
| **LLM 熔断** | 连续失败自动切换备用供应商 |
| **架构设计阶段** | 编码前自动生成 design.md |
| **任务分解器** | 自动拆分为可执行子任务 |
| **多 Agent 协作** | 无依赖子任务并行执行 |
| **回归测试保护** | git diff 分析检测可疑变更 |
| **验收报告** | 自动生成验收文档 |
| **飞书通知** | 任务完成/失败自动推送 |
| **继续执行** | 异常中断后一键恢复 |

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

## 测试

```bash
npm run test        # 89 单元测试
npm run test:e2e    # 18 端到端测试（需服务器运行）
```

## 项目结构

```
src/
├── agentRunner.ts     # 核心编排（双 Agent + 多 Agent）
├── mcpserver.ts       # MCP 工具（真实抓取 + Shell）
├── safetyRules.ts     # 安全规则
├── types.ts           # 类型定义
├── db/sqlite.ts       # 数据库层
├── components/        # React UI 组件
server.ts              # Express API
```

## 许可证

MIT
