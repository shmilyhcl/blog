# 天气查询应用 - 技术设计文档

## 1. 项目概述

一个基于 React + Vite 的天气查询单页应用，用户输入城市名称后展示当前天气信息卡片。

## 2. 技术选型

| 层面 | 选择 | 理由 |
|------|------|------|
| 框架 | React 18 + TypeScript | 生态成熟，类型安全 |
| 构建工具 | Vite | 开发体验好，构建快 |
| 天气 API | wttr.in | 免费、无需 API Key、支持 JSON 格式 |
| 样式 | CSS Modules (`.module.css`) | 零配置、组件级隔离、无额外依赖 |
| 数据请求 | fetch (原生) | 无需引入 axios，减少依赖 |

## 3. 文件结构

```
weather-app/
├── .agent/design.md              # 本文档
├── index.html                    # 入口 HTML
├── package.json                  # 依赖与脚本
├── tsconfig.json                 # TypeScript 配置
├── tsconfig.node.json            # Node 端 TS 配置（vite.config）
├── vite.config.ts                # Vite 构建配置
├── public/
│   └── (favicon etc.)
├── src/
│   ├── main.tsx                  # React 入口，挂载 App
│   ├── App.tsx                   # 根组件，组合 Search + WeatherCard
│   ├── App.module.css            # 根组件样式
│   ├── components/
│   │   ├── SearchBar.tsx         # 搜索框组件
│   │   ├── SearchBar.module.css
│   │   ├── WeatherCard.tsx       # 天气卡片组件
│   │   └── WeatherCard.module.css
│   ├── hooks/
│   │   └── useWeather.ts         # 封装天气数据请求逻辑的自定义 Hook
│   ├── services/
│   │   └── weatherApi.ts         # wttr.in API 调用层
│   └── types/
│       └── weather.ts            # 天气数据类型定义
└── .gitignore
```

## 4. 模块划分与依赖

```
main.tsx
  └── App.tsx
        ├── SearchBar.tsx  ──(回调 onSearch)──▶ App.tsx
        └── WeatherCard.tsx ◀── useWeather hook ── weatherApi.ts
                                                   └── types/weather.ts
```

- **App** 负责状态协调：持有 `city` 状态，调用 `useWeather(city)` 获取数据。
- **SearchBar** 受控组件，提交时通过 `onSearch` 回调通知父组件。
- **useWeather** 封装 `loading / error / data` 三态，内部调用 `weatherApi.fetchWeather`。
- **weatherApi** 负责将 wttr.in 的原始响应映射为应用内部的 `WeatherData` 类型。
- **types/weather.ts** 定义 `WeatherData` 接口，所有组件只依赖此接口，不依赖 API 原始结构。

## 5. 实现步骤

### Step 1: 项目脚手架
- 创建 `package.json`、`vite.config.ts`、`tsconfig.json`、`index.html`、`src/main.tsx`
- 验收：`npm install && npm run build` 通过

### Step 2: 类型定义 + API 服务
- 创建 `types/weather.ts`、`services/weatherApi.ts`
- 验收：类型文件无编译错误

### Step 3: 自定义 Hook
- 创建 `hooks/useWeather.ts`
- 验收：Hook 逻辑正确，处理 loading/error/data

### Step 4: UI 组件
- 创建 `SearchBar`、`WeatherCard`、`App`
- 验收：页面可交互，输入城市后展示天气卡片

### Step 5: 最终验证
- `npm install && npm run build` 成功
- 无 TypeScript 错误
