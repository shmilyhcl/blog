# Changelog

本项目的重要变更记录于此文件。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
按日期组织（个人项目，未采用语义化版本号）。

## 2026-09-12 ~ 09-13 — 仓库卫生 + 依赖升级

### Changed
- **依赖升级**：TypeScript ~5.8 → ~5.9.3、Vite ^6 → ^7.3.6、Vitest → ^4.1.11、esbuild → ^0.28、Tailwind CSS → ^4.3.3、**Express ^4 → ^5.2**（SPA fallback 通配路由改用 `{*splat}` 语法）
- `@types/multer` 移至 devDependencies，`vite` 依赖去重
- README 重写：补全 RAG 知识库、小说创作工作流、TDD、逐项验收等已实现功能的描述，测试数量修正为 111

### Fixed
- **构建修复**：server.ts 中 tech-templates 的 top-level `await import` 改为静态导入，`npm run build` 恢复可用
- `safetyRules` workingDir 支持绝对路径（此前误拼 cwd 导致误判 uncertain）
- Console 控制台「系统指标」标签页 JSX 被误嵌套在进度页内、永远无法渲染
- PDF 解析测试 mock 适配 pdf-parse v2 的 class API
- chokidar v5 改用命名导出 `watch`/`FSWatcher`
- 其余 24 处 TypeScript 类型错误清零

### Removed
- 清理误提交进仓库的生成物（-40,759 行）：`assets/` 下 348 个 Agent 测试项目（已移至仓库外 `/Users/shmily/tmp/assets/`）、`api/` Flask 测试生成物、被跟踪的 `server.js` 编译产物与 `server.ts.bak`、`uploads/` 上传文件、`mcp-test.txt`、`.agent/`
- `.gitignore` 补充 `assets/`、`uploads/`、`*.bak`、`.agent/`、`.zcode/`、`.claude/`，防止复发

## 2026-08-01 ~ 08-03 — Agent 开发流程完善

- 功能清单确认 + 交付后逐项验收
- 架构设计（design.md）、代码质量审查、交付文档自动生成
- 测试驱动开发（TDD）：编码过程中自动编写测试
- 异常处理增强

## 2026-07-23 ~ 07-31 — 调研与 UI 增强

- Agent 自动识别应用类型并补全功能清单
- 调研增强：多关键词搜索、分析开源项目功能清单/设计模式/用户流程
- 技术栈 → UI 风格自动推荐并注入 Prompt
- 安全隔离增强、workingDir 统一绝对路径
- 生成项目统一输出到 `/Users/shmily/tmp/assets/`

## 2026-07-14 ~ 07-22 — Agent 能力三轮增强

- Phase 1：渐进式验证、错误恢复、增量学习
- Phase 2：代码审查、TDD、设计评审
- P0/P1/P2：能力增强、端到端验证、细粒度子任务拆分
- 错误诊断面板、代码 diff 预览、增量开发模式
- 质量门槛量化、上下文增强、监督体系完善、「放行并继续」人工介入
- Git 差异对比报告、流程可视化进度条
- LLM 分场景切换（调研/审查用低价模型，编码用高价模型）
- RAG 知识库与文件上传解析并入主项目

## 2026-07-02 ~ 07-08 — 项目启动与小说工作流

- 双智能体编排器初版：连接池、上下文管理、指标仪表盘
- 需求确认（确定性评分 + UI 面板）、数据抓取 Agent、Cron 定时任务 UI
- 小说创作 Agent：可视化节点编排、逐属性解析、文件上传、章节导出
