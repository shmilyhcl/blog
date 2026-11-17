# 部署说明

> 最后更新：2026-11-17 · 面向个人单机使用（本地直跑或 Docker 任选）

## 1. 本地运行（推荐日常使用方式）

要求 Node 22+。

```bash
npm install
cp .env.example .env        # 填 LLM API Key（至少一家）；建议设 AUTH_TOKEN
npm run dev                 # 开发模式（tsx），http://127.0.0.1:3000
```

生产模式：

```bash
npm run build               # vite build（SPA → dist/）+ esbuild（dist/server.cjs）
node dist/server.cjs
```

数据落点（均在仓库目录内，注意备份）：

| 路径 | 内容 |
|---|---|
| `data.db`（+ `-wal`/`-shm`） | 全部业务数据与设置（**含明文 API Key，勿外发/勿提交**） |
| `uploads/` | 上传文件暂存 |
| `agent-projects/` | Agent 生成的项目与卡片 worktrees（可用 `ASSETS_DIR` 改址） |
| `assets/` | 小说导出工程（chapters/、continuity.json、novel.md） |

多机舰队（SSH 节点派发）的目标机前置：开 SSH → 免密（`ssh-copy-id`）→ Node ≥ 20（Agent CLI 运行时）；三步接入与 8 类常见报错对照见 [usage.md §12](usage.md)。

## 2. Docker 部署

```bash
cp .env.example .env        # 填 LLM Keys + AUTH_TOKEN（Docker 模式必填，缺失起不来）
docker compose up -d        # http://127.0.0.1:3000
```

要点：

- **端口只绑宿主机 127.0.0.1**（compose 默认）。要局域网访问，把 `127.0.0.1:3000:3000` 改成 `3000:3000`——服务端仍强制 AUTH_TOKEN。
- **数据在命名卷**：`app-data`（data.db）、`app-uploads`、`agent-projects`。升级：`git pull && docker compose up -d --build`，数据不动。
- **Agent/CLI 在容器内执行**：镜像默认预装 `claude` / `codex` CLI（`INSTALL_AGENT_CLIS=1`）。依赖宿主机工具的连接器（如 lark-cli 的飞书数据源）需要自定义镜像把工具装进去；纯 LLM 功能（拆解/验收/小说/RAG/晨报）开箱即用。
- 想要更小镜像：`docker build --build-arg INSTALL_AGENT_CLIS=0 .`
- 派发 Docker 隔离（`dispatch_docker_image`）要求容器内可用 docker（挂载 docker.sock 或 docker-outside-of-docker 方案），个人单机通常用不上——本地直跑模式才有意义。

## 3. 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `GEMINI_API_KEY` / `OPENAI_API_KEY` / `DEEPSEEK_API_KEY` / `OPENROUTER_API_KEY` / `DASHSCOPE_API_KEY` | — | LLM 供应商 Key（至少配一家；`*_API_URL` 可覆盖 endpoint，兼容代理/中转） |
| `PORT` | 3000 | 监听端口 |
| `HOST` | 127.0.0.1 | 绑定地址；**非环回 + 无 AUTH_TOKEN 会拒绝启动** |
| `AUTH_TOKEN` | 空 | `/api` 访问令牌（`Authorization: Bearer` 或 `?token=`）；Docker 模式必填 |
| `ALLOW_INSECURE_BIND` | — | `=1` 才允许「非环回 + 无 token」启动（危险，仅本机调试用） |
| `ASSETS_DIR` | ./agent-projects | Agent 生成项目根目录 |
| `DISPATCH_DOCKER_IMAGE` / `DISPATCH_DOCKER_EXTRA_ARGS` | 空 | 通用执行器派发的容器隔离（见 usage.md §6） |
| `FEISHU_WEBHOOK` | — | 飞书群机器人 webhook（也可在设置页配 `feishu_webhook_url`，二者取其一） |
| `FEISHU_APP_TOKEN` / `LARK_ACCESS_TOKEN` | 空 | 飞书**评论回流通道①**（任务源同步后拉取 task-v2 讨论区评论进卡片评论）；无则静默跳过，通道② `POST /api/feishu/comments` 接收端点不依赖 |
| `DB_PATH` | ./data.db | 数据库路径（测试用） |

> 运行时可调的配置（模型选择、晨报、自动 PR、自定义执行器等）都在**系统设置**里（见 [usage.md](usage.md) §9 设置速查），不在环境变量。

## 4. 安全清单（上线前 30 秒自查）

- [ ] 默认绑定 `127.0.0.1`，只在需要时改 HOST 且必须配 AUTH_TOKEN
- [ ] `data.db` 含明文密钥——不要提交、不要放进共享网盘
- [ ] Docker 模式：compose 已强制 AUTH_TOKEN，宿主端口默认仅本机
- [ ] 数据源 fetchCommand/updateCommand 模板只写自己信任的命令（该通道是受信配置，不是攻击面，但也别乱抄）

## 5. 备份与恢复

```bash
# 热备（WAL 模式下安全）
sqlite3 data.db ".backup '/path/to/backup-$(date +%F).db'"
# 或直接停服后拷贝三件套
cp data.db data.db-wal data.db-shm /path/to/backup/
```

恢复 = 拷回原位重启。Agent 项目与小说工程在 `agent-projects/`、`assets/`，单独按需备份。

## 6. CI

`.github/workflows/ci.yml`：push/PR 触发两个 job——`test`（`tsc --noEmit` + 全量单测）与 `docker-build`（构建镜像不推送）。本地无 docker 时，Dockerfile 正确性由 CI 首推验证。

## 7. 常见问题

- **启动报 `Refusing to start`**：按提示设 `AUTH_TOKEN` 或保持 `HOST=127.0.0.1`，确需裸奔加 `ALLOW_INSECURE_BIND=1`。
- **容器里看不到宿主机的 claude/codex**：正常——容器内跑的是镜像里预装的 CLI；要宿主机 Agent 就用本地直跑模式。
- **端口被占**：改 `PORT`。看板派发队列回调用 `http://127.0.0.1:${PORT}` 自调用，改 PORT 无需其他配置。
