# 技术栈 + 风格选择器

## Context

用户希望在创建项目时选择技术栈和 UI 风格，而不是每次都手动描述。

## 方案

### 1. 扩展技术栈模板（后端已有 tech_templates 表）

| ID | 名称 | 技术栈 |
|----|------|--------|
| react-vite | React + Vite + TypeScript | react + typescript + vite + tailwind |
| vue-nuxt | Vue 3 + Nuxt + TypeScript | vue + nuxt + typescript + tailwind |
| nextjs | Next.js 14 App Router | next.js + typescript + tailwind + prisma |
| express-sqlite | Express + SQLite + TypeScript | express + better-sqlite3 + typescript |
| flask-python | Flask + SQLite + Python | flask + sqlalchemy + python |
| spring-java | Spring Boot + MySQL + Java | spring-boot + mysql + java |

### 2. 新增 UI 风格模板（前端选择器）

| ID | 名称 | 风格描述 |
|----|------|---------|
| minimal | 极简风 | 白底黑字、细边框、无装饰、大量留白 |
| glassmorphism | 毛玻璃 | backdrop-filter blur、渐变背景、半透明卡片 |
| neomorphism | 新拟态 | 柔和阴影、内凹/外凸效果、圆角大 |
| brutalism | 粗野主义 | 粗边框、高对比、无圆角、大胆色彩 |
| enterprise | 企业风 | 标准布局、侧边导航、数据表格、保守配色 |
| playful | 活泼风 | 圆角大、emoji 图标、渐变色、动画多 |

### 3. 前端 UI 改动

**Agent1Panel.tsx** — 启动表单增加两个选择器：
```
🛠️ 技术路线: [React + Vite ▼]
🎨 UI 风格:   [毛玻璃 ▼]
```

### 4. 注入 Prompt

启动时将选择的技术栈和风格注入系统 prompt：
```
【技术路线】React 18 + TypeScript + Vite + TailwindCSS + Express + SQLite
【UI 风格】毛玻璃风格：backdrop-filter blur 效果、渐变背景、半透明卡片、柔和阴影
```

## 涉及文件
- `server.ts` — 接收 styleTemplate 参数，注入 prompt
- `src/components/Agent1Panel.tsx` — 新增 UI 风格选择器
- `src/agentRunner.ts` — 将风格描述注入 Claude prompt
