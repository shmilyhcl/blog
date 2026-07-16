# Blog System — 技术方案

> 日期: 2026-07-14
> 位置: assets/blog-test/

## 1. 项目概述

使用 Next.js + TailwindCSS 构建一个静态博客系统，支持 Markdown 文章展示、标签/分类导航、评论系统和 RSS 订阅源生成。

## 2. 技术选型

| 层面 | 选型 | 理由 |
|---|---|---|
| 框架 | Next.js 15 (App Router) | 官方推荐，内置 MDX/SSG 支持 |
| 样式 | TailwindCSS 4 | 原子化 CSS，快速迭代 |
| Markdown 解析 | `gray-matter` + `remark` + `remark-html` | 提取 frontmatter + 安全渲染 HTML |
| RSS 生成 | `rss` npm 包 | 成熟稳定，XML 输出 |
| 评论系统 | 本地状态管理（模拟） | 演示目的，无需外部服务 |
| 语法高亮 | `highlight.js` | 轻量，支持多语言 |
| 构建 | Next.js 静态导出 (`output: 'export'`) | 纯静态部署友好 |

## 3. 文件结构

```
assets/blog-test/
├── package.json                    # 项目依赖与脚本
├── next.config.ts                  # Next.js 配置（静态导出）
├── tailwind.config.ts              # TailwindCSS 配置
├── postcss.config.mjs              # PostCSS 配置
├── tsconfig.json                   # TypeScript 配置
├── .agent/design.md                # 本文件
│
├── content/                        # Markdown 文章源
│   └── posts/
│       ├── getting-started.md
│       ├── building-with-nextjs.md
│       └── tailwind-css-tips.md
│
├── src/
│   ├── lib/
│   │   ├── posts.ts                # Markdown 文件读取与解析
│   │   └── rss.ts                  # RSS XML 生成逻辑
│   │
│   ├── components/
│   │   ├── Layout.tsx              # 全站布局（Header/Footer）
│   │   ├── Header.tsx              # 顶部导航栏
│   │   ├── Footer.tsx              # 底部信息
│   │   ├── PostCard.tsx            # 文章卡片（列表页用）
│   │   ├── PostContent.tsx         # 文章正文渲染
│   │   ├── TagFilter.tsx           # 标签过滤组件
│   │   ├── CategoryNav.tsx         # 分类导航组件
│   │   └── CommentSection.tsx      # 评论系统 UI
│   │
│   ├── app/
│   │   ├── layout.tsx              # 根布局
│   │   ├── page.tsx                # 首页（文章列表）
│   │   ├── rss.xml/route.ts        # RSS 源 API 路由
│   │   ├── posts/
│   │   │   └── [slug]/
│   │   │       └── page.tsx        # 文章详情页
│   │   ├── tags/
│   │   │   ├── page.tsx            # 标签云页
│   │   │   └── [tag]/
│   │   │       └── page.tsx        # 按标签过滤的文章列表
│   │   └── categories/
│   │       ├── page.tsx            # 分类列表页
│   │       └── [category]/
│   │           └── page.tsx        # 按分类过滤的文章列表
│   │
│   └── types/
│       └── index.ts                # 共享类型定义
│
└── public/                         # 静态资源
```

## 4. 模块划分与依赖

```
┌─────────────────────────────────────────────────┐
│                   Next.js App Router               │
│                                                    │
│  page.tsx  ──┐                                     │
│  tags/[tag]  ├─► src/lib/posts.ts ◄── content/     │
│  categories  │       │ (gray-matter + remark)      │
│  posts/[slug]┘       │                              │
│  rss.xml/route ──────┤                              │
│                      ▼                              │
│              src/lib/rss.ts  ──► RSS XML             │
└──────────────┬─────────────────────────────────────┘
               │ 渲染
               ▼
┌─────────────────────────────────────────────────┐
│                  Components Layer                  │
│                                                    │
│  Layout (Header + Footer)                          │
│    ├── PostCard        → 列表项展示                 │
│    ├── PostContent     → Markdown HTML 渲染         │
│    ├── TagFilter       → 标签过滤 UI               │
│    ├── CategoryNav     → 分类导航 UI               │
│    └── CommentSection  → 本地评论状态管理           │
└─────────────────────────────────────────────────┘
```

### 依赖关系

```
posts.ts ────────────► gray-matter, remark, fs
rss.ts ──────────────► posts.ts, rss (npm)
app routes ─────────► posts.ts, components/*
components ─────────► types/index.ts
```

## 5. 实现步骤

### Step 1: 项目初始化
- 创建 `package.json`、`next.config.ts`、`tailwind.config.ts`、`tsconfig.json`
- 安装依赖
- 验收: `npx tsc --noEmit` 通过，`npm run build` 成功

### Step 2: 类型定义与工具库
- `src/types/index.ts` — Post, Tag, Category 类型
- `src/lib/posts.ts` — 读取 content/posts/*.md，解析 frontmatter
- 验收: 能解析出文章元数据

### Step 3: 示例文章
- 创建 3 篇不同分类/标签的 Markdown 示例文章
- 验收: `posts.ts` 能正确读取并解析

### Step 4: 布局与基础组件
- `Layout`, `Header`, `Footer`, `PostCard`
- 验收: 首页能展示文章卡片列表

### Step 5: 文章详情页
- `posts/[slug]/page.tsx` + `PostContent`
- 验收: 点击卡片能跳转到带 Markdown 渲染的详情页

### Step 6: 标签与分类
- `TagFilter`, `CategoryNav`
- 路由: `tags/`, `tags/[tag]`, `categories/`, `categories/[category]`
- 验收: 能按标签/分类过滤文章

### Step 7: 评论系统
- `CommentSection` — 本地 state 管理，支持添加/显示评论
- 验收: 能在文章页添加和查看评论

### Step 8: RSS 源
- `rss.xml/route.ts` + `src/lib/rss.ts`
- 验收: 访问 `/rss.xml` 返回合法 RSS XML

### Step 9: 最终验证
- `npm run build` 通过
- 项目可正常运行

## 6. 实施状态

| Step | 模块 | 状态 | 备注 |
|---|---|---|---|
| 1 | 项目初始化 | ✅ 完成 | 5 个配置文件 + 依赖安装 |
| 2 | 类型定义与工具库 | ✅ 完成 | `types/index.ts` + `lib/posts.ts` |
| 3 | 示例文章 | ✅ 完成 | 3 篇文章（Tutorial/Development/Design） |
| 4 | 布局与基础组件 | ✅ 完成 | Layout + PostCard（Header/Footer 合并到 Layout） |
| 5 | 文章详情页 | ✅ 完成 | `posts/[slug]` 动态路由 + `generateStaticParams` |
| 6 | 标签与分类 | ✅ 完成 | 4 个路由 + TagFilter + CategoryNav |
| 7 | 评论系统 | ✅ 完成 | CommentSection（localStorage 持久化） |
| 8 | RSS 源 | ✅ 完成 | `/rss.xml` Route Handler |
| 9 | 最终验证 | ✅ 完成 | `npm run build` 通过，21 页静态生成 |

### 额外创建的文件
- `src/app/not-found.tsx` — 自定义 404 页面
- `src/app/error.tsx` — 全局错误边界
- `src/app/globals.css` — TailwindCSS 全局样式导入

### 实际文件列表（共 21 个源文件）
```
package.json
next.config.ts
tailwind.config.ts
postcss.config.mjs
tsconfig.json
content/posts/getting-started.md
content/posts/building-with-nextjs.md
content/posts/tailwind-css-tips.md
src/types/index.ts
src/lib/posts.ts
src/lib/rss.ts
src/components/Layout.tsx
src/components/PostCard.tsx
src/components/PostContent.tsx
src/components/TagFilter.tsx
src/components/CategoryNav.tsx
src/components/CommentSection.tsx
src/app/layout.tsx
src/app/globals.css
src/app/page.tsx
src/app/not-found.tsx
src/app/error.tsx
src/app/posts/[slug]/page.tsx
src/app/tags/page.tsx
src/app/tags/[tag]/page.tsx
src/app/categories/page.tsx
src/app/categories/[category]/page.tsx
src/app/rss.xml/route.ts
```
