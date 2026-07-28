# Weather App V2 - 架构设计文档

## 1. 项目概述

一个功能完善的天气应用，支持多城市收藏、拖拽排序、自动刷新、卡片详情展开、毛玻璃 UI 等现代交互体验，使用 React + TypeScript + Vite 构建。

## 2. 技术选型

| 层面 | 技术 | 理由 |
|------|------|------|
| 框架 | React 18 + TypeScript | 类型安全 + 生态成熟 |
| 构建 | Vite 5 | 快速 HMR + 内置代理 |
| 样式 | CSS Modules + CSS Variables | 主题切换 + 毛玻璃效果 |
| 拖拽 | @dnd-kit/core + @dnd-kit/sortable | 无障碍 + 性能好 |
| 图标 | lucide-react | 轻量 + 统一风格 |
| API | wttr.in (JSON 格式) | 免费 + 无需 key |
| 存储 | localStorage | 持久化城市列表与用户偏好 |

## 3. 文件结构

```
weather-v2/
├── index.html                    # 入口 HTML
├── package.json                  # 依赖与脚本
├── tsconfig.json                 # TypeScript 配置
├── tsconfig.node.json            # Node 端 TS 配置
├── vite.config.ts                # Vite 配置（含代理）
├── src/
│   ├── main.tsx                  # React 入口
│   ├── App.tsx                   # 根组件（主题 + 布局）
│   ├── App.module.css            # 根样式
│   ├── types/
│   │   └── weather.ts            # 类型定义
│   ├── api/
│   │   └── weatherApi.ts         # API 请求封装
│   ├── hooks/
│   │   ├── useWeather.ts         # 天气数据获取 hook
│   │   ├── useCities.ts          # 城市管理 hook
│   │   └── useTheme.ts           # 主题切换 hook
│   ├── context/
│   │   └── AppContext.tsx         # 全局状态 Context
│   ├── components/
│   │   ├── SearchBar/
│   │   │   ├── SearchBar.tsx     # 搜索框 + 建议
│   │   │   └── SearchBar.module.css
│   │   ├── CityCard/
│   │   │   ├── CityCard.tsx      # 天气卡片（支持三种尺寸）
│   │   │   ├── CityCard.module.css
│   │   │   ├── WeatherIcon.tsx   # 天气图标组件
│   │   │   └── WeatherDetails.tsx # 详情展开内容
│   │   ├── CityList/
│   │   │   ├── CityList.tsx      # 可拖拽城市列表
│   │   │   └── CityList.module.css
│   │   ├── RefreshControl/
│   │   │   ├── RefreshControl.tsx # 刷新间隔控制
│   │   │   └── RefreshControl.module.css
│   │   ├── SettingsPanel/
│   │   │   ├── SettingsPanel.tsx  # 设置面板（主题、刷新间隔）
│   │   │   └── SettingsPanel.module.css
│   │   └── ThemeToggle/
│   │       ├── ThemeToggle.tsx    # 明暗切换按钮
│   │       └── ThemeToggle.module.css
│   └── utils/
│       ├── storage.ts            # localStorage 封装
│       ├── formatters.ts         # 数据格式化
│       └── constants.ts          # 常量定义
└── public/
    └── (空)
```

## 4. 模块划分与依赖关系

```
┌─────────────────────────────────────────────────────────┐
│                      App.tsx                            │
│  ┌─────────────┐  ┌──────────────┐  ┌───────────────┐  │
│  │ ThemeToggle  │  │ SearchBar    │  │SettingsPanel  │  │
│  └─────────────┘  └──────────────┘  └───────────────┘  │
│  ┌─────────────────────────────────────────────────────┐│
│  │                  CityList (dnd-kit)                 ││
│  │  ┌──────────┐ ┌──────────┐ ┌──────────┐           ││
│  │  │CityCard  │ │CityCard  │ │CityCard  │  ...       ││
│  │  └──────────┘ └──────────┘ └──────────┘           ││
│  └─────────────────────────────────────────────────────┘│
│  ┌─────────────────┐                                   │
│  │ RefreshControl   │                                   │
│  └─────────────────┘                                   │
└─────────────────────────────────────────────────────────┘
         │                │
         ▼                ▼
   ┌───────────┐   ┌────────────┐
   │AppContext │◄──│ useWeather │
   │(状态层)   │   │ useCities  │
   └───────────┘   │ useTheme   │
         │         └────────────┘
         ▼                │
   ┌───────────┐          ▼
   │ storage   │   ┌────────────┐
   │ (持久化)  │   │ weatherApi │
   └───────────┘   └────────────┘
```

### 通信方式

- **状态流**：AppContext 提供全局状态（城市列表、当前天气、主题、卡片大小）
- **数据流**：useWeather hook 通过 weatherApi 获取数据，更新到 context
- **持久化**：storage 工具统一处理 localStorage 读写，自动序列化/反序列化

## 5. 核心数据结构

```typescript
// 城市配置
interface CityConfig {
  id: string;          // 唯一标识
  name: string;        // 显示名称
  query: string;       // API 查询参数
  pinned?: boolean;    // 是否固定显示
}

// 天气数据
interface WeatherData {
  current: {
    temp: number;
    feelsLike: number;
    humidity: number;
    windSpeed: number;
    description: string;
    icon: string;
  };
  forecast?: ForecastDay[];
  lastUpdated: number;
}

// 用户偏好
interface UserPreferences {
  theme: 'light' | 'dark' | 'auto';
  refreshInterval: 5 | 15 | 30 | 0; // 0 表示手动
  cardSize: 'compact' | 'standard' | 'detailed';
}
```

## 6. 实现步骤

### Step 1: 项目初始化
- 创建 Vite + React + TypeScript 项目
- 安装依赖：@dnd-kit/core, @dnd-kit/sortable, @dnd-kit/utilities, lucide-react
- 配置 vite.config.ts（代理 wttr.in）
- 配置 tsconfig.json
- **验收**：`npm run dev` 能启动，`npm run build` 能构建

### Step 2: 类型与工具模块
- 定义 weather.ts 类型
- 实现 storage.ts（localStorage 封装，含 try-catch）
- 实现 constants.ts（API 端点、默认值）
- 实现 formatters.ts（温度、风速格式化）
- **验收**：TypeScript 编译无错误

### Step 3: API 层
- 实现 weatherApi.ts（fetch + 错误处理 + 重试）
- 配置 Vite 代理（/api -> https://wttr.in）
- **验收**：能成功获取一个城市的天气数据

### Step 4: 状态管理层
- 实现 AppContext + Provider
- 实现 useCities hook（增删改查 + localStorage）
- 实现 useWeather hook（数据获取 + 定时刷新）
- 实现 useTheme hook（主题切换 + 系统偏好）
- **验收**：context 能正确提供状态和 actions

### Step 5: UI 组件 - 基础
- ThemeToggle（明暗切换）
- RefreshControl（刷新间隔选择）
- SearchBar（搜索 + 建议下拉）
- **验收**：组件渲染正常，交互响应

### Step 6: UI 组件 - 核心
- CityCard（三种尺寸 + 详情展开）
- WeatherIcon（根据天气码显示图标）
- WeatherDetails（详情面板）
- CityList（dnd-kit 拖拽排序）
- **验收**：拖拽排序正常，卡片切换正常

### Step 7: 集成与样式
- App.tsx 整合所有组件
- 毛玻璃效果（backdrop-filter）
- 响应式布局（手机/平板/桌面）
- 暗色模式完整适配
- **验收**：所有功能协同工作，UI 美观

### Step 8: 优化与测试
- 添加加载骨架屏
- 添加错误状态 UI
- 空状态引导
- 动画过渡效果
- **验收**：完整用户旅程无卡顿，错误处理完善

## 7. 关键技术点

### 毛玻璃效果
```css
.glass-card {
  background: rgba(255, 255, 255, 0.25);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.18);
}
```

### Vite 代理配置
```typescript
server: {
  proxy: {
    '/api': {
      target: 'https://wttr.in',
      changeOrigin: true,
      rewrite: (path) => path.replace(/^\/api/, ''),
    }
  }
}
```

### 拖拽排序
使用 @dnd-kit/sortable 的 SortableContext + sortableKeyboardCoordinates，
配合 arrayMove 更新城市顺序。

### 定时刷新
使用 useEffect + setInterval，当 refreshInterval 变化时重新设置定时器，
组件卸载时清理。
