# 本地知识库 Web 应用 — 技术方案设计

## 1. 项目概述

基于现有 dual-agent-orchestrator 项目，在 `assets` 目录下构建一个本地知识库 Web 应用，支持 Markdown 文档管理、URL 内容采集、多模型 AI 集成、RAG 向量检索及前端交互，全部运行在本地、无需登录。

## 2. 技术选型

| 层 | 选型 | 理由 |
|---|---|---|
| **后端框架** | Express.js (已有) | 复用现有 server.ts 架构 |
| **数据库** | better-sqlite3 + **sqlite-vec** | sqlite-vec 是轻量级向量搜索 SQLite 扩展，npm 可直接安装，支持 darwin-arm64 |
| **向量化** | 通过 LLM API 的 embedding 端点 | 兼容 OpenAI 兼容协议（百炼/DeepSeek/OpenRouter），调用各 provider 的 embedding API |
| **前端框架** | React 19 + TailwindCSS 4 (已有) | 复用现有 Vite + React 技术栈 |
| **Markdown 渲染** | react-markdown + remark-gfm | 标准 React Markdown 渲染方案 |
| **文档解析** | WebFetch (已有) + turndown | HTML→MD 转换 |
| **文件监听** | chokidar | 高效的文件系统监听库 |
| **路由** | Express REST API | 与现有 server.ts 路由风格保持一致 |
| **切片策略** | 递归字符切分 + 重叠窗口 | 简单高效，可配置 chunk size / overlap |

### 新增依赖

```bash
npm install sqlite-vec sqlite-vec-darwin-arm64 chokidar react-markdown remark-gfm turndown lucide-react
```

## 3. 文件结构

```
dual-agent-orchestrator/
├── .agent/
│   └── design.md                    # 本设计文档
├── src/
│   ├── db/
│   │   └── sqlite.ts                # [已有] 扩展：新增知识库相关表与 CRUD
│   ├── rag/
│   │   ├── vectorStore.ts           # [新] sqlite-vec 封装：向量 CRUD、相似性检索
│   │   ├── chunker.ts               # [新] 文档切片器：递归字符切分、重叠窗口
│   │   ├── embedding.ts             # [新] Embedding 调用：多 provider embedding API
│   │   └── retriever.ts             # [新] RAG 检索器：策略编排、摘要后匹配
│   ├── knowledge/
│   │   ├── docManager.ts            # [新] 文档管理：MD 读写、分类树、标注、关联
│   │   ├── collector.ts             # [新] 数据采集：URL→MD、文件监听/轮询
│   │   └── htmlToMd.ts              # [新] HTML 转 Markdown 工具
│   ├── llm.ts                       # [已有] 扩展：新增 embedding 调用
│   ├── types.ts                     # [已有] 扩展：新增知识库类型定义
│   └── components/
│       ├── KnowledgePanel.tsx       # [新] 知识库主面板（左侧树 + 右侧内容）
│       ├── DocViewer.tsx            # [新] MD 文档预览器
│       ├── RagChatPanel.tsx         # [新] 基于本地文档的 AI 对话面板
│       ├── AnnotationPanel.tsx      # [新] 标注管理界面
│       ├── CollectorPanel.tsx       # [新] URL 采集 + 文件监听配置
│       └── SettingsPanel.tsx        # [新] AI 模型 + Embedding 配置
├── server.ts                        # [已有] 扩展：新增知识库 REST API 路由
├── assets/
│   └── knowledge/                   # [新] 知识库根目录
│       ├── categories/              # 分类目录（树形结构）
│       └── docs/                    # 文档存储
└── package.json                     # [已有] 扩展：新增依赖
```

## 4. 数据库设计

### 新增表

```sql
-- 文档表
CREATE TABLE knowledge_docs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,          -- assets/knowledge 下的相对路径
  category TEXT,                       -- 分类路径，如 "tech/ai/rag"
  content TEXT NOT NULL,               -- 完整 MD 内容
  wordCount INTEGER DEFAULT 0,
  source TEXT,                         -- 'file' | 'url' | 'manual'
  sourceUrl TEXT,                      -- URL 来源
  tags TEXT,                           -- JSON array
  annotations TEXT,                    -- JSON array of {id, text, note, createdAt}
  relatedDocIds TEXT,                  -- JSON array of related doc IDs
  status TEXT DEFAULT 'active',        -- 'active' | 'archived' | 'draft'
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

-- 向量块表（每个文档切分为多个 chunk）
CREATE TABLE doc_chunks (
  id TEXT PRIMARY KEY,
  docId TEXT NOT NULL,
  chunkIndex INTEGER NOT NULL,
  content TEXT NOT NULL,
  metadata TEXT,                       -- JSON: {docTitle, category, tags, source}
  createdAt TEXT NOT NULL,
  FOREIGN KEY (docId) REFERENCES knowledge_docs(id) ON DELETE CASCADE
);

-- sqlite-vec 向量虚拟表（由 extension 自动管理）
-- 通过 vec0 表存储 embedding 向量，与 doc_chunks 通过 chunk_id 关联

-- 分类表
CREATE TABLE knowledge_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parentPath TEXT,                     -- 父分类路径，NULL 为根分类
  description TEXT,
  sortOrder INTEGER DEFAULT 0,
  createdAt TEXT NOT NULL
);
```

## 5. 模块划分与依赖关系

```
                    ┌─────────────────┐
                    │   Frontend UI   │  React components
                    │  (6 个面板组件)   │
                    └────────┬────────┘
                             │ HTTP REST
                    ┌────────▼────────┐
                    │   Express API   │  server.ts 新增路由
                    │  /api/knowledge │
                    │  /api/rag       │
                    │  /api/collector │
                    └──┬───┬───┬─────┘
                       │   │   │
            ┌──────────▼   │   ▼──────────┐
            │  docManager  │  collector    │
            │  (文档管理)   │  (数据采集)    │
            └──────┬───────┘   └─────┬─────┘
                   │                 │
            ┌──────▼─────────────────▼──────┐
            │        rag/ 模块               │
            │  ┌─────────┐ ┌──────────┐    │
            │  │ chunker │ │retriever │    │
            │  └────┬────┘ └────┬─────┘    │
            │       │           │           │
            │  ┌────▼───────────▼─────┐    │
            │  │   vectorStore        │    │
            │  │   (sqlite-vec)       │    │
            │  └──────────┬───────────┘    │
            │             │                │
            └─────────────┼────────────────┘
                          │ embedding API
                    ┌─────▼──────┐
                    │  llm.ts    │  扩展 embedding 调用
                    │ (多provider)│
                    └────────────┘
                          │
                    ┌─────▼──────┐
                    │ better-    │
                    │ sqlite3 +  │
                    │ sqlite-vec │
                    └────────────┘
```

### 模块职责

| 模块 | 职责 | 依赖 |
|---|---|---|
| **vectorStore** | sqlite-vec 封装，向量 CRUD、KNN 检索 | better-sqlite3, sqlite-vec, embedding |
| **chunker** | 文档切分为 chunks，支持配置 chunkSize/overlap | 无 |
| **embedding** | 调用各 provider 的 embedding API | llm.ts, system_settings |
| **retriever** | RAG 检索策略：多路召回、rerank、上下文组装 | vectorStore, chunker, embedding |
| **docManager** | MD 文件读写、分类树管理、标注、关联 | fs, db/sqlite.ts |
| **collector** | URL→MD 采集、文件监听/轮询 | WebFetch, chokidar, docManager |
| **htmlToMd** | HTML 转 Markdown | turndown |

## 6. API 路由设计

### Knowledge API

| Method | Path | 描述 |
|---|---|---|
| GET | `/api/knowledge/docs` | 获取所有文档列表 |
| GET | `/api/knowledge/docs/:id` | 获取单个文档详情+内容 |
| POST | `/api/knowledge/docs` | 创建/上传文档 |
| PUT | `/api/knowledge/docs/:id` | 更新文档（内容/标注/关联） |
| DELETE | `/api/knowledge/docs/:id` | 删除文档 |
| GET | `/api/knowledge/categories` | 获取分类树 |
| POST | `/api/knowledge/categories` | 创建分类 |
| PUT | `/api/knowledge/categories/:id` | 更新分类 |
| DELETE | `/api/knowledge/categories/:id` | 删除分类 |
| POST | `/api/knowledge/docs/:id/annotate` | 添加标注 |
| POST | `/api/knowledge/docs/:id/relate` | 关联文档 |

### RAG API

| Method | Path | 描述 |
|---|---|---|
| POST | `/api/rag/ingest` | 文档入库（切片→向量化） |
| POST | `/api/rag/search` | 向量检索（query + topK + filters） |
| POST | `/api/rag/chat` | 基于知识库的 AI 对话 |
| GET | `/api/rag/recommend/:docId` | 相似文档推荐 |
| POST | `/api/rag/rebuild` | 重建全部向量索引 |
| GET | `/api/rag/stats` | 向量库统计 |

### Collector API

| Method | Path | 描述 |
|---|---|---|
| POST | `/api/collector/fetch` | URL 采集 → 解析 → 保存为 MD |
| POST | `/api/collector/watch` | 启动/停止文件监听 |
| GET | `/api/collector/watch/status` | 文件监听状态 |
| POST | `/api/collector/scan` | 手动扫描新文档 |

## 7. RAG 策略设计

### 切片策略
- **递归字符切分**：按段落→句子→字符层级递归切分
- **可配置**：chunkSize (默认 500 tokens), overlap (默认 50 tokens)
- **元数据保留**：每个 chunk 携带 docTitle, category, tags, source

### 检索策略
1. **语义检索**：query embedding → sqlite-vec KNN → topK chunks
2. **混合检索**：语义 + FTS5 关键词匹配，加权融合
3. **分类过滤**：按 category/tags 缩小检索范围
4. **自动选择**：AI 对 query 摘要后，自动匹配最佳策略

### 对话流程
```
用户提问 → 生成 query embedding → 检索 topK chunks
  → 组装 context (chunk content + metadata)
  → 构造 prompt (system + context + question)
  → 调用 LLM → 返回答案 + 引用来源
```

## 8. 实现步骤

### Phase 1: 基础设施（依赖安装 + 数据库扩展）
1. 安装新依赖：sqlite-vec, chokidar, react-markdown, turndown
2. 在 `src/db/sqlite.ts` 中扩展新表
3. 在 `src/types.ts` 中扩展类型定义
4. **验收**：`npm run dev` 启动成功，新表创建成功

### Phase 2: 核心 RAG 引擎
1. 实现 `src/rag/embedding.ts` — 多 provider embedding 调用
2. 实现 `src/rag/chunker.ts` — 文档切片器
3. 实现 `src/rag/vectorStore.ts` — sqlite-vec 封装
4. 实现 `src/rag/retriever.ts` — 检索策略编排
5. **验收**：编写单元测试，验证切片→向量化→检索链路

### Phase 3: 文档管理 + 数据采集
1. 实现 `src/knowledge/docManager.ts` — MD 读写、分类、标注
2. 实现 `src/knowledge/htmlToMd.ts` — HTML→MD
3. 实现 `src/knowledge/collector.ts` — URL 采集 + 文件监听
4. **验收**：手动测试文档 CRUD、URL 采集、分类管理

### Phase 4: 后端 API 路由
1. 在 `server.ts` 中添加 Knowledge / RAG / Collector 路由
2. **验收**：curl/Postman 测试所有 API 端点

### Phase 5: 前端组件
1. `KnowledgePanel.tsx` — 知识库主面板
2. `DocViewer.tsx` — MD 预览
3. `RagChatPanel.tsx` — AI 对话
4. `AnnotationPanel.tsx` — 标注管理
5. `CollectorPanel.tsx` — 数据采集
6. `SettingsPanel.tsx` — 配置面板
7. **验收**：所有面板可交互，响应式布局

### Phase 6: 集成测试与文档
1. 编写端到端测试
2. 更新 README
3. **验收**：`npm test` 通过，README 完整

## 9. sqlite-vec 向量存储细节

### vec0 虚拟表
```sql
-- sqlite-vec 自动管理此虚拟表，需指定 embedding 维度
CREATE VIRTUAL TABLE vec_chunks USING vec0(
  chunk_id TEXT,          -- 关联 doc_chunks.id
  embedding FLOAT[1536]   -- OpenAI text-embedding-3-small 默认 1536 维
                          -- 百炼 text-embedding-v3 可配置 1024/1536/768
);
```

### Embedding 缓存
在 `doc_chunks` 表中增加 `hasEmbedding BOOLEAN DEFAULT 0` 标记，避免重复调用。
另建一张 `embedding_cache` 表缓存常见 query 的 embedding，减少 API 调用。

## 10. 自动入库流程（File Watcher → Ingest）

```
chokidar.watch('assets/**/*.md')
  → on('add') / on('change') 触发
  → 读取 MD 文件内容
  → 检查 knowledge_docs 表是否已有记录（按 path 去重）
  → 更新/插入文档记录
  → 调用 chunker 切片
  → 调用 embedding 批量向量化
  → 写入 vec_chunks 虚拟表
  → 标记 hasEmbedding = 1
```

## 11. 长文档分段对话策略

当单文档超过 context window（如 128K tokens）时：
1. 先用 chunker 按标题层级（## 标题）拆分段落
2. 每个段落独立向量化
3. 用户针对某文档提问时，先对该文档内做语义检索，找到相关段落
4. 将相关段落组装为 context，而非全文传入

## 12. 多模型配置

| 设置项 | 说明 | 默认 |
|---|---|---|
| `chatProvider` | 聊天 LLM 提供商 | `selectedProvider` |
| `chatModel` | 聊天模型 | 用户选择 |
| `embeddingProvider` | 向量化提供商 | `selectedProvider` |
| `embeddingModel` | 向量化模型 | provider 默认 |
| `embeddingDimensions` | 向量维度 | 1536 |

前端 SettingsPanel 提供切换。

## 13. 安全约束

- 所有文件操作限制在 `assets/knowledge/` 目录下
- 路径规范化：`path.resolve()` + `startsWith()` 校验
- URL 采集仅允许 HTTP/HTTPS 协议
- 无登录鉴权，仅限 localhost 访问（开发模式）

---

**设计思路**：复用现有项目的基础设施（Express + React + better-sqlite3 + TailwindCSS），通过 `sqlite-vec` 扩展实现向量检索能力，避免引入重型依赖。模块按职责清晰划分，RAG 引擎独立于 UI 和 API，便于后续替换向量存储方案。前端采用面板式布局，与现有项目 UI 风格保持一致。
