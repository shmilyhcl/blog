# 本地知识库应用 — 技术方案

## 1. 项目概述

基于 Node.js + Express + SQLite 的本地知识库系统，支持 Markdown 文档管理、URL 抓取转 Markdown、多模型 AI 路由，以及基于向量检索的 RAG 问答。

## 2. 技术选型

| 层面 | 选型 | 理由 |
|------|------|------|
| 运行时 | Node.js (ESM) | 复用项目已有的 `type: "module"` 配置 |
| Web 框架 | Express | 项目已依赖，路由清晰 |
| 关系数据库 | better-sqlite3 | 同步 API，零配置，项目已有依赖 |
| 向量检索 | sqlite-vec | 纯 SQLite 扩展，项目已有依赖，无需外部服务 |
| HTML→MD | turndown | 项目已有依赖，成熟稳定 |
| URL 抓取 | node fetch (内置) | Node 18+ 原生支持，无需额外依赖 |
| 嵌入模型 | @google/genai (text-embedding-004) | 项目已有依赖，免费额度充足 |
| 启动脚本 | tsx | 项目已有，支持 TypeScript 直接运行 |

## 3. 文件结构

```
assets/research-test/
├── .agent/
│   └── design.md              # 本设计文档
├── src/
│   ├── server.ts              # Express 入口，路由注册
│   ├── db.ts                  # SQLite 初始化 + 表结构 + 向量索引
│   ├── knowledge.ts           # 知识库 CRUD（文档增删改查）
│   ├── scraper.ts             # URL 抓取 + HTML→Markdown 转换
│   ├── embedder.ts            # 嵌入模型适配器（Google AI 接口）
│   ├── rag.ts                 # RAG 问答核心逻辑（检索 + 生成）
│   └── config.ts              # 配置管理（API Key、模型选择）
├── uploads/                   # 上传的 Markdown 文件暂存
├── data/
│   └── knowledge.db           # SQLite 数据库文件（gitignore）
├── public/
│   └── index.html             # 简单的 API 测试页面
├── package.json               # 依赖 + 启动脚本
├── .gitignore                 # 忽略 db、uploads 等
└── README.md                  # 运行说明
```

## 4. 模块划分与依赖关系

```
server.ts (Express 路由层)
  ├── GET/POST /api/docs        → knowledge.ts
  ├── POST /api/scrape          → scraper.ts → knowledge.ts
  ├── POST /api/chat            → rag.ts
  │                                  ├── embedder.ts (生成查询向量)
  │                                  ├── db.ts (向量相似度搜索)
  │                                  └── embedder.ts (调用 AI 生成回答)
  └── GET  /api/config          → config.ts

db.ts ──────────────────────── 数据访问层
  ├── documents 表              (id, title, content, url, created_at)
  ├── chunks 表                 (id, doc_id, text, embedding BLOB, chunk_index)
  └── FTS5 虚拟表               (全文搜索后备)

embedder.ts ────────────────── AI 模型适配层
  ├── embed(text) → number[]    文本转向量
  └── generate(prompt, context) → string  调用 LLM 生成回答

config.ts ──────────────────── 配置层
  ├── GOOGLE_API_KEY            环境变量
  ├── EMBEDDING_MODEL           默认 text-embedding-004
  └── CHAT_MODEL                默认 gemini-2.0-flash
```

## 5. 实现步骤

### Step 1: 基础设施（db.ts + config.ts）
- 创建 SQLite 数据库，初始化 documents/chunks 表
- 配置 sqlite-vec 向量扩展
- 实现配置加载（环境变量 + 默认值）
- **验收**: `npx tsc --noEmit` 通过，数据库可创建

### Step 2: 知识库 CRUD（knowledge.ts）
- 文档的增删改查 API
- 文档分块逻辑（按段落/标题切分，每块 ~500 tokens）
- 调用 embedder 生成向量并存入 chunks 表
- **验收**: 可以 POST 文档，查询返回正确结果

### Step 3: URL 抓取（scraper.ts）
- fetch 网页 HTML
- turndown 转换为 Markdown
- 调用 knowledge.ts 存入知识库
- **验收**: 给定 URL，返回转换后的 Markdown 并存入数据库

### Step 4: 嵌入模型适配（embedder.ts）
- 封装 Google AI SDK 的 embedding 调用
- 封装 Gemini 模型的 chat 生成
- **验收**: 给定文本，返回 768 维向量

### Step 5: RAG 问答（rag.ts）
- 查询文本转向量
- sqlite-vec 余弦相似度检索 top-K chunks
- 组装 prompt（系统提示 + 检索内容 + 用户问题）
- 调用 LLM 生成回答
- **验收**: 问答接口返回带引用的回答

### Step 6: 路由 + 前端页面（server.ts + public/index.html）
- 注册所有 API 路由
- 提供简单的 HTML 测试页面（上传文档、输入 URL、问答界面）
- **验收**: `npm run dev:kb` 启动后可在浏览器操作

### Step 7: 测试
- 为 knowledge.ts 核心逻辑编写单元测试
- **验收**: `npm test` 通过
