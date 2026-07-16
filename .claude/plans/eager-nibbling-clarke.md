# 模块化拆分 agentRunner.ts

## Context

`src/agentRunner.ts` 当前 4853 行、75 个函数，全部塞在一个文件里。可维护性差，搜索/导航困难。

目标：拆分为 5-6 个逻辑模块，每个 500-1000 行，保持向后兼容。

---

## 拆分方案

### 目标目录结构

```
src/agentRunner/
├── index.ts              # 统一导出，保持原有 import 兼容
├── todo.ts               # To-Do list (~80 行)
├── research.ts           # 在线调研 (~200 行)
├── verification.ts       # 验证相关（tsc、测试、渐进式验证）(~200 行)
├── failureRecovery.ts    # 错误恢复 + 增量学习 (~200 行)
├── codeReview.ts         # 代码审查 + 设计评审 (~200 行)
├── claudeRunner.ts       # Claude 进程管理、连接池 (~300 行)
├── mainLoop.ts           # 主循环 runClaudeRealAgentStep (~600 行)
├── taskAgent.ts          # Task Agent 流程 (~400 行)
├── utils.ts              # 工具函数（compressHistory、safePath 等）(~300 行)
├── metrics.ts            # 指标追踪 (~50 行)
└── llm.ts                # callUnifiedLlm、provider 配置 (~250 行)
```

### 依赖关系

```
index.ts → mainLoop.ts, taskAgent.ts
mainLoop.ts → claudeRunner.ts, verification.ts, codeReview.ts, research.ts, todo.ts, utils.ts
claudeRunner.ts → utils.ts, metrics.ts
verification.ts → utils.ts
codeReview.ts → verification.ts, utils.ts, llm.ts
research.ts → llm.ts, utils.ts, todo.ts
failureRecovery.ts → utils.ts, llm.ts
taskAgent.ts → llm.ts, utils.ts, mcpserver.ts
```

### 拆分步骤

1. 创建 `src/agentRunner/` 目录
2. 按功能边界逐步提取函数（从最独立的开始）
3. 最后创建 `index.ts` 统一导出
4. 更新 `server.ts` 中的 import 路径
5. `tsc --noEmit` 验证编译

### 每个模块内容

| 模块 | 包含函数/类型 | 行数 |
|------|--------------|------|
| **todo.ts** | TodoItem, TodoList, initTodoList, updateTodoItem, getTodoList | ~80 |
| **research.ts** | ResearchProject, ResearchResult, conductOnlineResearch | ~200 |
| **verification.ts** | runTypeScriptCheck, verifySubTaskCompletion | ~200 |
| **failureRecovery.ts** | FailureRecord, recordFailure, analyzeFailureAndSuggest, shouldRetry, getFailureContext, clearFailureRecord, loadHistoricalLessons | ~200 |
| **codeReview.ts** | CodeReviewResult, reviewCodeQuality, DesignReviewResult, reviewDesignQuality | ~250 |
| **claudeRunner.ts** | PersistentClaudeConn, claudeConnectionPool, _spawnOneShotRound, _sendToPersistentConnection, _destroyConnection, shutdownPool, getConnectionPoolStatus, getSessionIdForRun | ~350 |
| **mainLoop.ts** | runClaudeRealAgentStep, runDeveloperAgentStep, decomposePlan | ~700 |
| **taskAgent.ts** | runTaskAgentStep, resumeDeveloperAgentAfterApproval | ~400 |
| **utils.ts** | safePath, safeCopy, compressOldLogs, truncate, safeJsonParse, extractJsonFromLlm, compressHistoryForRun, buildMemoryContextBlock, tryCaptureDesignDoc, getReadySubTasks, concludeRun | ~350 |
| **metrics.ts** | AgentMetrics, metrics, trackApiCall, trackTokens, trackCost, trackRunOutcome, trackPoolHit, trackPoolMiss, trackRoundDuration, getMetrics | ~60 |
| **llm.ts** | selectModelForTask, callUnifiedLlm, PROVIDER_CONFIG, getGenAi, getFallbackProvider | ~250 |

---

## 验证方案

1. 拆分后 `npx tsc --noEmit` 应无错误
2. 启动服务 `npm run dev` 应正常
3. 创建测试 run 应能正常执行完整流程
