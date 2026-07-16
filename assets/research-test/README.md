# 本地知识库应用

基于 Node.js + Express + SQLite 的知识库系统，支持 Markdown 文档管理、URL 抓取、多模型 AI 路由和 RAG 问答。

## 快速启动

```bash
# 1. 安装依赖
npm install

# 2. 设置 Google AI API Key（免费获取: https://aistudio.google.com/apikey）
export GOOGLE_API_KEY="your-api-key-here"

# 3. 启动服务
npm run dev

# 访问 http://localhost:3100
```

## API 端点

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/docs` | 列出所有文档 |
| GET | `/api/docs/:id` | 获取单个文档 |
| POST | `/api/docs` | 创建文档（JSON body: `{title, content}`） |
| POST | `/api/docs/upload` | 上传 .md 文件（multipart/form-data） |
| DELETE | `/api/docs/:id` | 删除文档 |
| GET | `/api/docs/search?q=...` | 全文搜索 |
| POST | `/api/scrape` | 抓取网页并存储（JSON body: `{url}`） |
| POST | `/api/chat` | RAG 问答（JSON body: `{question}`） |
| GET | `/api/config` | 查看当前配置 |
| GET | `/api/health` | 健康检查 |

## 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `GOOGLE_API_KEY` | *(空)* | Google AI API 密钥（必需） |
| `EMBEDDING_MODEL` | `text-embedding-004` | 嵌入模型 |
| `CHAT_MODEL` | `gemini-2.0-flash` | 聊天模型 |
| `KB_CHUNK_SIZE` | `500` | 文档分块大小 |
| `KB_CHUNK_OVERLAP` | `50` | 分块重叠字符数 |
| `KB_TOP_K` | `5` | 检索返回的最大 chunk 数 |
| `KB_DB_PATH` | `data/knowledge.db` | 数据库路径 |
| `KB_PORT` | `3100` | 服务端口 |

## 项目结构

```
├── src/
│   ├── server.ts      # Express 路由入口
│   ├── config.ts      # 配置管理
│   ├── db.ts          # SQLite 初始化 + 向量扩展
│   ├── knowledge.ts   # 文档 CRUD + 分块逻辑
│   ├── scraper.ts     # URL 抓取 + HTML→MD
│   ├── embedder.ts    # AI 模型适配（嵌入 + 生成）
│   └── rag.ts         # RAG 问答核心逻辑
├── public/
│   └── index.html     # 前端测试页面
├── test/
│   └── knowledge.test.ts  # 单元测试
├── data/              # SQLite 数据库（自动创建）
└── uploads/           # 上传文件暂存（自动创建）
```

## 技术栈

- **后端**: Node.js + Express (ESM)
- **数据库**: SQLite (better-sqlite3) + sqlite-vec 向量搜索
- **嵌入模型**: Google text-embedding-004 (768 维)
- **生成模型**: Google Gemini 2.0 Flash
- **网页抓取**: Node fetch + Turndown (HTML→Markdown)

## 测试

```bash
npm test          # 运行测试
npm run typecheck # TypeScript 编译检查
```
