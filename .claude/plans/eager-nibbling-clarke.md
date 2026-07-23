# Agent 能力补全计划

## Context

Agent 已有 24+ 项能力，但 22 个维度中仍有 4 个明显缺失：
1. **质量门槛量化** — 评分 >= 50 太宽松，需要可配置阈值
2. **上下文增强** — 项目约定、编码规范需要自动注入
3. **安全隔离** — 文件系统沙箱、网络访问限制
4. **版本兼容** — 破坏性变更检测

## Phase 1: 质量门槛量化

### 问题
- 当前质量门禁评分 >= 50 就通过，太宽松
- 没有可配置的覆盖率阈值
- 没有性能基线

### 方案
1. `src/db/sqlite.ts` — 新增 `quality_thresholds` 表
2. `server.ts` — 新增 GET/POST `/api/settings/quality` 接口
3. `src/agentRunner.ts` — `runQualityGate` 使用可配置阈值
4. `src/components/Agent1Panel.tsx` — UI 增加质量阈值配置

### 阈值项
| 阈值 | 默认 | 说明 |
|------|------|------|
| minQualityScore | 70 | 最低质量评分（当前 50） |
| requireTests | false | 是否必须有测试 |
| minTestCoverage | 0 | 最低测试覆盖率 % |
| requireBuild | true | 是否必须构建成功 |
| maxTodoCount | 5 | 最多允许几个 TODO |
| blockOnCryptoFallback | true | 是否阻止无回退的 crypto |

## Phase 2: 上下文增强

### 问题
- Agent 不知道项目的编码规范
- 每次从零理解项目结构

### 方案
1. 启动时自动扫描项目，提取：
   - 技术栈（package.json / requirements.txt）
   - 编码规范（.editorconfig / eslint / prettier）
   - 已有 CLAUDE.md / README.md
2. 注入到首轮 prompt 中

### 新增函数
- `extractProjectContext(workingDir)` — 扫描项目上下文
- 注入到 `reviewPreauthorization` 之后的 prompt 中

## Phase 3: 安全隔离增强

### 问题
- Claude 可以读写任意路径的文件
- 可以访问任意网络地址

### 方案
1. `src/safetyRules.ts` — 增强路径限制
   - 禁止访问工作目录外的敏感路径
   - 禁止 curl/wget 访问内网地址
2. `src/agentRunner.ts` — spawn Claude 时加网络限制
   - `--permission-mode=bypassPermissions` 已有
   - 增加 `--allowed-tools` 白名单

## Phase 4: 版本兼容检测

### 问题
- Agent 可能破坏已有 API
- 不知道哪些变更是破坏性的

### 方案
1. `runDeliveryGate` 中增加 API 兼容性检查
   - 比对变更前后 API 端点
   - 检测破坏性变更（删除端点、修改参数）
2. 检测到破坏性变更时标记 warning

## 实施顺序

1. **质量门槛量化**（最快，直接改阈值）
2. **上下文增强**（扫描 + 注入）
3. **安全隔离**（规则增强）
4. **版本兼容**（diff 分析）
