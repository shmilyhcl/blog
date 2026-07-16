# 本地知识库 + RAG 问答 — 技术方案

> 日期: 2026-07-14
> 状态: 补全实施

## 1. 项目概述

在现有的 dual-agent-orchestrator 项目基础上，补全 **文件上传解析 → Markdown 入库 → 向量化 → RAG 问答** 的完整链路，
使本地知识库支持 Markdown 文档管理、URL 抓取、文件上传（PDF/DOCX）解析，以及基于混合检索的 RAG 问答。

## 2. 技术选型

| 层面 | 选型 | 理由 |
|---|---|---|
| 运行时 | Node.js 22+ (ESM) | 已有项目基础 |
| Web 框架 | Express 4 | 已有，路由挂载在 `/api/knowledge` |
| 数据库 | better-sqlite3 + FTS5 | 同步 API，零配置；FTS5 提供关键词搜索 |
| 向量检索 | sqlite-vec (优先) → JSON 回退 | sqlite-vec 提供原生 KNN；回退到 JS 余弦相似度 |
| LLM 对话 | Google Gemini SDK (`@google/genai`) + OpenAI 协议 | 已有多提供商支持 |
| Embedding | OpenAI 协议兼容 (百炼/DeepSeek/OpenRouter) | `src/rag/embedding.ts` 已实现 |
| 文档解析 | `pdf-parse` + `mammoth` | PDF/DOCX → 文本 → Markdown |
| 分块 | 自定义递归分割 | `src/rag/chunker.ts` 已实现 |
| 前端 | React 19 + TailwindCSS + Lucide | 已有 KnowledgePanel / RagChatPanel |
| 测试 | vitest | 已有配置 |

## 3. 现状分析（已有哪些 vs 缺什么）

### ✅ 已实现
- SQLite 数据库 + 知识库表结构（`knowledge_docs`, `doc_chunks`, `embedding_cache`, FTS5）
- 文档 CRUD（`src/db/sqlite.ts` + `src/knowledge/docManager.ts`）
- URL 抓取 → Markdown（`src/knowledge/collector.ts`）
- Embedding 多提供商（`src/rag/embedding.ts`）
- 向量存储与 KNN 检索（`src/rag/vectorStore.ts`）
- 文档分块（`src/rag/chunker.ts`）
- RAG 检索 + 问答编排（`src/rag/retriever.ts`）
- API 路由（`src/routes/knowledge.ts`）
- 前端 UI（`KnowledgePanel`, `RagChatPanel`, `DocViewer`）
- LLM 多提供商调用（`src/llm.ts`）
- 文件监听自动入库（chokidar）

### ❌ 缺失 / 需补全
| # | 模块 | 问题 | 计划 |
|---|---|---|---|
| 1 | **文件上传解析** | 没有 `/api/knowledge/upload` 路由；PDF/DOCX 未解析为 Markdown | 新增 `src/knowledge/fileParser.ts` + 路由 |
| 2 | **Settings 路由** | 前端调 `/api/settings` 但 server.ts 未挂载 | 在 server.ts 补充 `/api/settings` 路由 |
| 3 | **Embedding 去重** | `cosineSimilarity` 在 `embedding.ts` 和 `vectorStore.ts` 重复 | 提取到 `src/rag/utils.ts` |
| 4 | **向量维度自适应** | `vec_chunks` 硬编码 1536 维，不同模型维度不同 | 从 embedding_cache 读取实际维度 |
| 5 | **`llm.ts` API 调用** | `ai.models.generateContent()` 不是 `@google/genai` 的正确 API | 修正为 `ai.getGenerativeModel().generateContent()` |
| 6 | **单元测试** | RAG 管线无测试（chunker 可测，embedding 可 mock） | 新增测试文件 |

## 4. 文件结构（新增 / 修改）

```
src/
├── db/
│   └── sqlite.ts              # 修改：vector dimension 自适应
├── knowledge/
│   ├── docManager.ts          # 现有，不变
│   ├── collector.ts           # 现有，不变
│   ├── htmlToMd.ts            # 现有，不变
│   └── fileParser.ts          # 新增：PDF/DOCX/TXT → Markdown 解析
├── rag/
│   ├── embedding.ts           # 修改：cosineSimilarity → utils 导入
│   ├── vectorStore.ts         # 修改：cosineSimilarity → utils 导入
│   ├── chunker.ts             # 现有，不变
│   ├── retriever.ts           # 现有，不变
│   └── utils.ts               # 新增：共享数学函数
├── routes/
│   └── knowledge.ts           # 修改：增加文件上传路由
├── types.ts                   # 现有，不变
├── llm.ts                     # 修改：修正 Gemini SDK 调用
server.ts                      # 修改：补充 /api/settings 路由
test/
├── chunker.test.ts            # 新增：分块算法单元测试
└── fileParser.test.ts         # 新增：文件解析单元测试
.agent/
└── design.md                  # 本文件
```

## 5. 模块依赖关系

```
┌─────────────────────────────────────────────────────┐
│                    前端 (React)                       │
│  KnowledgePanel → RagChatPanel → DocViewer           │
└────────────────────────┬────────────────────────────┘
                         │ HTTP /api/*
                         ▼
┌─────────────────────────────────────────────────────┐
│              Express Router (knowledge.ts)            │
│  GET/POST /docs  │  POST /upload  │  POST /rag/chat  │
└───────┬─────────┴────────┬─────────┴────────┬────────┘
        │                  │                  │
        ▼                  ▼                  ▼
┌──────────────┐  ┌───────────────┐  ┌───────────────┐
│  docManager  │  │  fileParser   │  │   retriever   │
│  (CRUD)      │  │  (PDF/DOCX)   │  │   (RAG)       │
└──────┬───────┘  └───────┬───────┘  └───────┬───────┘
       │                  │                  │
       ▼                  │                  ▼
┌──────────────┐          │          ┌───────────────┐
│   sqlite     │◄─────────┤          │  vectorStore  │
│   (DB)       │          │          │  (KNN)        │
└──────┬───────┘          │          └───────┬───────┘
       │                  │                  │
       │           ┌──────┴───────┐    ┌─────┴──────┐
       │           │  chunker     │    │ embedding  │
       │           │  (split)     │    │  (API)     │
       │           └──────────────┘    └─────┬──────┘
       │                                     │
       ▼                                     ▼
┌──────────────┐                    ┌───────────────┐
│  FTS5 index  │                    │     llm.ts    │
│  (keyword)   │                    │  (Gemini等)   │
└──────────────┘                    └───────────────┘
```

## 6. 实现步骤

### Step 1: 修正 `llm.ts` Gemini SDK 调用
- 修正 `ai.models.generateContent()` → `ai.getGenerativeModel({model}).generateContent()`
- 验收: `npx tsc --noEmit` 通过

### Step 2: 创建 `src/rag/utils.ts` — 共享数学函数
- 提取 `cosineSimilarity` 到独立模块
- `embedding.ts` 和 `vectorStore.ts` 改为从此导入
- 验收: 编译通过，逻辑不变

### Step 3: 创建 `src/knowledge/fileParser.ts` — 文件上传解析
- PDF → 文本 (pdf-parse) → Markdown 结构
- DOCX → Markdown (mammoth)
- TXT → 直接读取
- 自动提取标题（第一个 heading 或文件名）
- 验收: 单元测试通过

### Step 4: 补充文件上传路由
- 在 `src/routes/knowledge.ts` 增加 `POST /upload`
- 使用 multer 处理 multipart 上传
- 解析 → 创建文档 → 自动分块 + 嵌入
- 验收: curl 上传 PDF 后能在 `/api/knowledge/docs` 看到结果

### Step 5: 补充 `/api/settings` 路由
- 在 server.ts 增加 GET/POST `/api/settings`
- 验收: 前端 Settings Tab 正常工作

### Step 6: 向量维度自适应
- `initVectorStore` 从 `getEmbeddingConfig` 读取维度
- 动态创建 `vec0(embedding float[N])` 而非硬编码 1536
- 验收: 切换 embedding 模型后能正常工作

### Step 7: 单元测试
- `src/rag/chunker.test.ts` — 分块算法测试
- `src/knowledge/fileParser.test.ts` — 文件解析测试
- `src/rag/utils.test.ts` — cosineSimilarity 测试
- 验收: `npm test` 全部通过

## 7. 风险与对策

| 风险 | 对策 |
|---|---|
| pdf-parse 在 ESM 下 require 报错 | 使用 `import('pdf-parse')` 动态导入 |
| sqlite-vec 未编译导致向量表创建失败 | 已有 JSON 回退机制，保持不变 |
| Gemini SDK API 变更 | 测试后确认 `ai.getGenerativeModel()` 用法 |
| 大文件内存溢出 | 分块后逐个 embedding，不一次性加载全部 |

---

# Python + Flask REST API — 用户管理

> 日期: 2026-07-14
> 状态: 待实施

## 1. 项目概述

构建一个基于 Python + Flask 的 RESTful 用户管理 API，支持用户的增删改查、分页、过滤，数据持久化到 SQLite。

## 2. 技术选型

| 层面 | 选型 | 理由 |
|---|---|---|
| 语言 | Python 3.12+ | 项目指定 |
| Web 框架 | Flask 3.x | 轻量、简单、REST API 够用 |
| ORM | SQLAlchemy 2.0+ | 类型安全、迁移方便 |
| 数据库 | SQLite | 零配置，适合原型 |
| 迁移 | Flask-Migrate (Alembic) | 数据库版本管理 |
| 序列化/校验 | Marshmallow | 请求校验 + 响应序列化 |
| 认证 | JWT (PyJWT + Flask-JWT-Extended) | 无状态认证 |
| 测试 | pytest + pytest-flask | Python 生态标准 |
| 密码哈希 | Werkzeug (Flask 内置) | 不需要额外依赖 |

## 3. 文件结构

```
api/
├── app.py                      # Flask 应用入口 (create_app factory)
├── config.py                   # 配置 (Development/Production/Testing)
├── extensions.py               # Flask 扩展初始化 (db, migrate, jwt, ma)
├── requirements.txt            # Python 依赖
├── models/
│   └── user.py                 # User ORM 模型
├── schemas/
│   └── user.py                 # Marshmallow 序列化/校验 Schema
├── routes/
│   ├── __init__.py             # Blueprint 注册
│   ├── auth.py                 # 认证路由 (login, register, refresh)
│   └── users.py                # 用户 CRUD 路由
├── services/
│   └── user_service.py         # 用户业务逻辑层
├── middleware/
│   └── error_handlers.py       # 全局错误处理
├── tests/
│   ├── conftest.py             # pytest fixtures (app, client, db)
│   ├── test_auth.py            # 认证接口测试
│   └── test_users.py           # 用户 CRUD 测试
└── .agent/
    └── design.md               # 本文件（已在根目录 .agent/ 下）
```

## 4. 模块依赖关系

```
┌─────────────────────────────────────────────────┐
│                  HTTP Client                      │
└────────────────────┬────────────────────────────┘
                     │ HTTP /api/v1/*
                     ▼
┌─────────────────────────────────────────────────┐
│               Flask App (app.py)                  │
│  JWT Middleware │ Error Handlers │ CORS          │
└───────┬──────────────────────┬───────────────────┘
        │                      │
        ▼                      ▼
┌───────────────┐    ┌──────────────────┐
│  routes/auth  │    │  routes/users    │
│  POST /login  │    │  CRUD + list     │
│  POST /register│   │                  │
└───────┬───────┘    └────────┬─────────┘
        │                     │
        ▼                     ▼
┌───────────────────────────────────────────────┐
│            services/user_service.py             │
│   create_user │ get_user │ update │ delete      │
│   authenticate │ paginate │ filter              │
└──────────────────────┬──────────────────────────┘
                       │
        ┌──────────────┼──────────────┐
        ▼              ▼              ▼
┌─────────────┐ ┌────────────┐ ┌──────────────┐
│ models/user │ │  schemas   │ │  extensions  │
│   (SQLA)    │ │ (Marshmal) │ │ (db, jwt, ma)│
└─────────────┘ └────────────┘ └──────────────┘
                       │
                       ▼
                ┌──────────────┐
                │  SQLite DB   │
                │  (users表)   │
                └──────────────┘
```

## 5. API 端点设计

| Method | Path | Description | Auth |
|--------|------|-------------|------|
| POST | `/api/v1/auth/register` | 注册新用户 | 无 |
| POST | `/api/v1/auth/login` | 登录获取 JWT | 无 |
| POST | `/api/v1/auth/refresh` | 刷新 Token | Refresh Token |
| GET | `/api/v1/users` | 分页查询用户列表 | Bearer Token |
| GET | `/api/v1/users/<id>` | 获取单个用户详情 | Bearer Token |
| POST | `/api/v1/users` | 创建用户 | Bearer Token |
| PUT | `/api/v1/users/<id>` | 更新用户 | Bearer Token |
| DELETE | `/api/v1/users/<id>` | 删除用户 | Bearer Token |

### 请求/响应示例

**POST /api/v1/auth/register**
```json
// Request
{ "username": "alice", "email": "alice@example.com", "password": "secure123" }

// Response 201
{ "id": 1, "username": "alice", "email": "alice@example.com", "created_at": "..." }
```

**GET /api/v1/users?page=1&per_page=10&search=ali**
```json
// Response 200
{
  "users": [{ "id": 1, "username": "alice", "email": "alice@example.com", "created_at": "...", "is_active": true }],
  "total": 1,
  "page": 1,
  "per_page": 10
}
```

## 6. 数据模型

### User 表

| 字段 | 类型 | 约束 |
|---|---|---|
| id | INTEGER | PRIMARY KEY AUTOINCREMENT |
| username | VARCHAR(80) | UNIQUE, NOT NULL |
| email | VARCHAR(120) | UNIQUE, NOT NULL |
| password_hash | VARCHAR(256) | NOT NULL |
| is_active | BOOLEAN | DEFAULT true |
| created_at | DATETIME | DEFAULT NOW |
| updated_at | DATETIME | DEFAULT NOW, ON UPDATE NOW |

## 7. 实现步骤

### Step 1: 项目骨架 + 依赖 + 配置
- 创建 `api/` 目录结构
- `requirements.txt` — Flask, SQLAlchemy, Marshmallow, JWT, pytest
- `config.py` — 三环境配置
- `extensions.py` — db, migrate, jwt, ma 初始化
- 验收: `python -c "from api.app import create_app; print('OK')"`

### Step 2: User 模型 + Schema
- `models/user.py` — SQLAlchemy User 模型
- `schemas/user.py` — Marshmallow 序列化/反序列化
- 验收: 模型可导入，schema 可序列化

### Step 3: 用户业务逻辑层
- `services/user_service.py` — CRUD + 认证 + 分页
- 验收: 纯逻辑层，无 HTTP 依赖

### Step 4: 路由层
- `routes/auth.py` — 注册/登录/刷新
- `routes/users.py` — CRUD + 列表
- 验收: 用 curl/Postman 可调用

### Step 5: 全局错误处理 + 中间件
- `middleware/error_handlers.py` — 404/500/400 统一格式
- 验收: 错误返回 JSON `{"error": "..."}`

### Step 6: 测试
- `tests/conftest.py` — fixtures
- `tests/test_auth.py` / `tests/test_users.py`
- 验收: `pytest` 全部通过

### Step 7: 入口文件 + README
- `api/app.py` — create_app factory
- `api/requirements.txt` — 依赖列表
- 验收: `flask run` 可启动
