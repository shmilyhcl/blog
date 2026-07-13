# 计划：让开发助手产出生产可用代码

## Context

当前开发助手（claude-real agent）能产出 1900+ 行代码、14 个文件的完整后端脚手架。但审计发现 34 个 bug，包括运行时语法错误、FTS5 查询失败、Embedding 为空等关键问题。

目标：**增强 Agent 质量保障机制** + **修复当前产出的 bug**，使其产出可用、可靠的代码。

---

## 方案：两层增强

### 第一层：Agent 增强（`src/agentRunner.ts`）

在 `runClaudeRealAgentStep` 流程中加入**自验证循环**，让 Claude 写完代码后自动检查：

#### 1.1 编译验证（关键增强）
每轮 Claude 完成后、进入下一轮之前：
- 运行 `npx tsc --noEmit` 检查类型错误
- 如果编译失败 → 将错误信息注入下一轮 prompt，要求修复
- 最多重试 2 次自动修复

#### 1.2 设计文档质量增强
当前的 design directive 要求 Claude 输出 design.md，但没有验收标准。增强：
- 要求 design.md 必须包含：文件清单（带职责说明）、模块依赖图、实现步骤
- Claude 完成后自动检查 design.md 长度（< 200 字视为不合格）
- 不合格 → 重新生成

#### 1.3 子任务验收标准
每个子任务完成后：
- 验证文件是否真实创建（不只是声称完成）
- 验证 import/export 是否匹配
- 验证 TypeScript 是否通过编译

#### 1.4 系统 Prompt 增强
`--append-system-prompt` 当前只有一句"请聚焦用户目标"。增强为：
```
你正在被一个上层 AGENT 监督执行。
要求：
1. 先设计，再编码
2. 每次创建文件后，确认 import/export 与已有代码一致
3. 不要写 TODO 占位符 — 要写完整实现
4. 使用正确的 SDK API（如 @google/generative-ai 的正确用法）
5. async 函数中才能使用 await
6. 创建代码后立即运行 `npx tsc --noEmit` 自检
```

### 第二层：修复当前产出的 34 个 bug

按优先级分为三批：

#### P0：阻止启动的 bug（必须先修）
1. `assets/server.ts:67` — async/await 在同步函数中 → 改为 `async (_req, res) =>`
2. `assets/server.ts:99` — TypeScript 类型注解在运行时 → 移除或保留（tsx 支持）
3. `assets/src/db/sqlite.ts:383` — embedding `? null : null` → 始终为 null
4. `assets/src/db/sqlite.ts:592-600` — FTS5 查询引用不存在的列
5. `assets/src/llm/adapter.ts:130` — `@google/genai` 应为 `@google/generative-ai`
6. `assets/src/llm/adapter.ts:140-146` — Google SDK API 用法错误

#### P1：影响核心功能的 bug
7. `assets/src/routes/docs.ts:21` — 导入 `ParseNovelResult` 不存在，应为 `NovelParseResult`
8. `assets/src/scheduler/urlWatcher.ts:87-105` — fetchAndUpdate 不创建/更新文档
9. `assets/src/scheduler/taskQueue.ts:246-249` — Embedding handler 是 stub
10. `assets/src/routes/watches.ts:97-99` — 动态导入写法错误
11. `assets/package.json` — 缺少 `@google/generative-ai` 依赖，多出未使用的 `chokidar`

#### P2：代码质量改进
12. 去重 `slugify()` 函数（3 个文件重复）→ 提取到 `src/utils/slugify.ts`
13. 去重 `TurndownService` 实例化（3 个文件重复）→ 提取到 `src/utils/htmlToMarkdown.ts`
14. `server.ts` — 缺少优雅关闭（graceful shutdown）
15. `urlWatcher.ts` — 重复任务检测
16. `taskQueue.ts` — chunk 切片重叠（提升 RAG 质量）
17. `db/sqlite.ts` — wordCount 用字符数而非词数

---

## 执行顺序

**Step 1**: Agent 增强（修改 `src/agentRunner.ts` 和提示词）
**Step 2**: P0 bug 修复（让 assets/ 能启动）
**Step 3**: P1 bug 修复（让核心功能可用）
**Step 4**: P2 代码质量改进

---

## 验证方案

1. **编译验证**：`cd assets && npx tsc --noEmit` 应无错误
2. **启动验证**：`cd assets && node --import tsx server.ts` 应能启动，`/api/health` 返回 200
3. **API 验证**：
   - `POST /api/docs` → 创建文档
   - `GET /api/docs` → 列出文档
   - `GET /api/docs/:id` → 获取详情
4. **LLM 验证**：配置 API key 后测试多模型调用

---

## 涉及的关键文件

| 文件 | 改动类型 |
|------|----------|
| `src/agentRunner.ts` | Agent 增强（自验证循环、系统 prompt） |
| `assets/server.ts` | P0 修复 |
| `assets/src/db/sqlite.ts` | P0 + P2 修复 |
| `assets/src/llm/adapter.ts` | P0 修复（SDK 用法） |
| `assets/src/routes/docs.ts` | P1 修复 |
| `assets/src/routes/watches.ts` | P1 修复 |
| `assets/src/scheduler/taskQueue.ts` | P1 + P2 修复 |
| `assets/src/scheduler/urlWatcher.ts` | P1 修复 |
| `assets/package.json` | P1 修复（依赖） |
| `assets/src/utils/` (新) | P2 新增共享工具模块 |
