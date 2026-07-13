# 本地知识库系统设计方案

## 项目概述
基于 Node.js + SQLite + React 的本地知识库管理系统。

## 技术选型
- 后端：Express + better-sqlite3
- 前端：Vite + React + TailwindCSS
- 向量搜索：sqlite-vec
- AI 模型：OpenAI 兼容 API

## 文件结构
- `backend/server.js` - 主服务
- `backend/routes/api.js` - API 路由
- `frontend/src/App.jsx` - 前端主组件
