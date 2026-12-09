# 任务上下文：现代化博客系统

## 需求要点
- Express + better-sqlite3 后端，JWT 认证
- 博客 CRUD + 状态机（draft/published/unpublished）
- 分类管理 + 前台分类筛选
- 液态玻璃 UI（深色/浅色双主题，backdrop-filter blur + rgba 半透明）
- 点赞与留言（浏览器指纹+IP，60 秒 3 次限流，429）
- 集成测试覆盖全流程

## 关键决定
- 重构 server.js 为模块化架构：复用 routes/admin.js、routes/public.js、middleware/auth.js、middleware/rateLimit.js
- JWT 添加 jti（随机 ID）防止同秒内重复 token 导致 UNIQUE 约束冲突
- HTML 渲染使用字符串拼接代替嵌套模板字面量，避免解析错误
- SQLite datetime 函数参数用单引号 `datetime('now')` 而非双引号
- 公开 API 分页计数 SQL 使用 WHERE 子句提取法替代不可靠的正则替换
- 前端评论需审核（approved）后才在公开页面显示

## 遗留问题
- 无已知遗留问题

## 验证方式
- `npm test` — 78 个测试全部通过（37 Jest 集成 + 19 持久化 + 22 配置/健康检查）
- 覆盖：认证→创建草稿→发布→前台可见→点赞→留言→下架→前台不可见
- 持久化覆盖：schema 完整性、事务原子性、UNIQUE 约束、CASCADE DELETE、SET NULL、数据落盘
- 配置层覆盖：环境变量覆盖、pragma 配置、健康检查、备份工具、API 端点

---

## 轮次记忆

### 轮次 1（2026-11-26）
- 重构 server.js：从 1268 行单体拆分为模块化架构
- 修复 public.js 分页计数 SQL（正则跨行失败）
- 修复 admin.js status 路由 SQLite 引号问题（"now" → 'now'）
- 修复 auth.js JWT 唯一性（添加 jti 随机声明）
- 编写 37 个集成测试覆盖全流程

### 轮次 2（2026-12-09）— E2E 测试 #5 with Playwright Screenshot Regression
- Playwright 1.65.2 已配置，Chromium 浏览器已安装
- `playwright.config.js` 配置要点：
  - `testDir: './test/e2e'`，独立于 Jest 测试目录
  - `expect.toHaveScreenshot` 启用像素级截图对比（maxDiffPixelRatio=0.05, threshold=0.2）
  - `snapshotPathTemplate` 将截图基线存放在 `test/e2e/screenshots/` 下
  - `webServer` 自动启动 Express 服务（端口 4099，NODE_ENV=e2e）
  - 测试前自动清理 E2E 数据库确保确定性状态
- 13 个 E2E 测试覆盖核心业务流程：
  - Homepage（初始渲染 + 空状态）
  - Login Flow（正确凭证 + 错误密码 + 未认证重定向）
  - Admin Post Creation（模态框创建草稿 + 发布草稿）
  - Public Post Viewing（首页可见 + 详情页 + 点赞 + 留言）
  - Theme Toggle（深色/浅色切换截图对比）
  - Category Filtering（分类筛选 + 截图验证）
  - Full Business Flow（完整生命周期：登录→创建→发布→查看→互动→截图）
- `npm test` 整合 Jest（37 个）+ Playwright（13 个）= 50 个测试全部通过
- 11 张截图基线作为 UI 层客观验证证据，禁止仅依赖口头汇报
- 所有测试逻辑完全由代码断言控制，无模型判断介入

### 轮次 3（2026-12-09）— 任务 #4 数据持久化完善
#### 发现的问题与修复
1. **🐛 Bug: `parseCookies` 未从 auth.js 导出** — server.js 导入了它但运行时为 undefined，访问 `/logout` 会崩溃。已修复导出。
2. **⚠️ 缺少事务包裹** — 点赞（INSERT likes + UPDATE posts count）、登录会话（DELETE + INSERT）等多步操作无原子性保证。已用 `db.transaction()` 包裹。
3. **⚠️ likes 表缺少 UNIQUE(post_id, fingerprint) 约束** — 原代码中有 UNIQUE catch 逻辑但索引非唯一，导致同一指纹可无限点赞。已添加 UNIQUE 约束并提供幂等迁移脚本（重建表 + 去重 + 重新计算 likes 计数）。
4. **⚠️ 缺少优雅关闭** — 进程退出时未关闭数据库连接。已添加 SIGINT/SIGTERM/uncaughtException 处理器。
5. **⚠️ 缺少 WAL checkpoint 策略** — 已添加 `checkpoint()` 函数和 `closeDb()` 中的自动 checkpoint。
6. **🔧 性能优化** — 添加 `busy_timeout=5000`、`synchronous=NORMAL`、`cache_size=-64000` 等 pragma。

#### 新增测试
- `test/persistence.test.js`：19 个专用持久化测试，覆盖 schema 完整性、事务原子性、UNIQUE 约束、CASCADE DELETE、SET NULL、数据落盘验证、模块导出。
- 总计 56 个 Jest 测试全部通过（37 blog + 19 persistence）。

#### 验证结果
- `npx jest --runInBand`：56 个测试全部通过 ✅
- 数据落盘验证：`data/blog.db` 文件生成（69KB），WAL 文件正确存在
- UNIQUE 约束验证：重复指纹点赞正确被拒绝
- 事务原子性验证：INSERT + UPDATE 操作要么全成功要么全回滚

#### 关键决策
- 使用幂等迁移模式处理 schema 变更（`CREATE TABLE IF NOT EXISTS` + 检查 PRAGMA index_list）
- 测试环境使用 `:memory:` 隔离，生产环境使用文件数据库 + WAL 模式
- 优雅关闭仅在非测试环境注册，避免干扰测试清理

### 轮次 4（2026-12-09）— 任务 #4 续：数据库配置层与连接健康管理
- 新增 `src/db/config.js`：独立配置模块，支持环境变量覆盖（DB_PATH, DB_BUSY_TIMEOUT, DB_CACHE_SIZE, DB_WAL_ENABLED, DB_FOREIGN_KEYS, DB_SYNCHRONOUS 等）
- 重构 `src/db/init.js`：使用配置模块驱动 pragma 设置，不再硬编码
- 新增 `healthCheck()`：检查连接存活、schema 完整性、读写能力、PRAGMA quick_check
- 新增 `startHealthChecks()`：定期健康检查 + onUnhealthy 回调
- 新增 `backup()`：使用 SQLite VACUUM INTO 实现在线备份（不阻塞读写）
- 新增 `getStats()`：获取数据库文件/表记录统计信息
- 新增管理 API 端点：`GET /api/health`、`GET /api/db/stats`、`POST /api/db/backup`
- 新增 `test/db-config.test.js`：22 个测试覆盖配置解析、pragma 应用、健康检查、备份、API 端点
- 总计 78 个 Jest 测试全部通过（37 blog + 19 persistence + 22 db-config）
