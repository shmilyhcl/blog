# Dual Agent Orchestrator

**English** | [简体中文](README.zh-CN.md)

Dual Agent Orchestrator — a self-hosted AI development hub that closes the loop between your task tracker and local coding agents. Describe what you want in the web UI and the system drives the full delivery flow: **research → feature-list confirmation → architecture design → parallel multi-agent coding → per-item acceptance**. On top of that it ships a novel-writing visual workflow, a work board (Sprint + Agent Dispatch) and a RAG knowledge base — with deep Feishu (Lark) integration.

```text
┌─────────────────────────────────────────────────────────────┐
│                 React 19 frontend (Vite 7)                  │
│  Data scraping │ Developer │ Projects │ Console │ Board     │
│     Novel workflow │ RAG knowledge │ Knowledge ingestion     │
└───────┬─────────────┬─────────────┬────────────┬────────────┘
┌───────┴─────────────┴─────────────┴────────────┴────────────┐
│                Express 5 backend (tsx)                      │
│  Agent Runner │ MCP Server │ Cron │ Safety Rules │ Uploader │
└───────┬──────────────────┬─────────────────┬────────────────┘
┌───────┴──────────────────┴─────────────────┴────────────────┐
│  Gemini │ OpenAI │ DeepSeek │ OpenRouter │ Alibaba DashScope │
│  Dev.to │ Hacker News │ GitHub Trending │ DuckDuckGo/Bing    │
│  SQLite (better-sqlite3 + sqlite-vec vector search)          │
└──────────────────────────────────────────────────────────────┘
```

## Core capabilities

### Dual-agent development pipeline

- **Real web research** — live scraping of Dev.to / Hacker News / GitHub Trending plus general web search (DuckDuckGo → Bing fallback)
- **App-type detection** — identifies the requested app type and completes the feature list
- **5 LLM providers** — Gemini / OpenAI / DeepSeek / OpenRouter / DashScope, with circuit-breaker failover
- **Per-stage model routing** — cheap models for research/review, strong models for coding
- **Architecture-first** — generates a design.md before any code is written
- **Task decomposition + parallel execution** — subtasks without dependencies run in parallel; declared file lists are checked for write conflicts
- **TDD + regression protection** — tests are written alongside the code; git-diff analysis flags suspicious changes
- **Per-item acceptance gate** — every confirmed feature item is verified before delivery; an objective `verify_command` (e.g. `npm test`) runs for real and **mechanically overrides the LLM verdict when it fails**
- **Interruption recovery** — diagnosis panel, resume after interrupt, manual "approve and continue"
- **Live metrics** — API calls / tokens / estimated cost / success rate dashboard
- **Feishu notifications** — task completion/failure pushes

### Board: external tasks → local agents → external write-back

The board is a **connection layer**: pull external todos in, decompose them with AI, dispatch local coding agents behind an acceptance gate, then write results back.

- Kanban canvas (react-grid-layout, drag/resize/persist, inline editing) + Sprint state machine + SVG Gantt timeline
- **Task sources** — connector abstraction (`cli` command convention / `local` project memory), manual + scheduled sync with exponential backoff, dedup by `external_ref`, **status write-back** to the external system; Feishu one-click onboarding wizard (detect CLI → install → QR authorization → create source)
- **AI decomposition** — one click splits a card into a todo checklist + acceptance criteria (enriched by MetaRag / local project memory), auto-suggests an objective verify command
- **Agent dispatch** — scans the host for coding agents (Claude Code / Codex / PI) and runs each card in an **isolated git worktree** under a global concurrency gate; failed acceptance items are re-injected on retry
- **Custom executors, zero code** — register any CLI agent via the `custom_agent_executors` setting and it appears in dispatch immediately (see below)
- **Optional Docker isolation** — set `dispatch_docker_image` and generic executors run inside a container with the working dir mounted at `/workspace` (see below)
- **Acceptance gate closed loop** — objective verification + per-criterion verdicts persisted on the card; pass → done, fail → review with reasons; Feishu webhook on failure
- **Real PR creation** — the PR modal can call `gh pr create` directly (falls back to a prefilled web compare URL when gh is unavailable); with `auto_pr_on_acceptance=1` a passed acceptance gate pushes the branch and opens the PR automatically, PR link included in the Feishu notify
- **Trending hub + scheduled morning digest** — 9+ platform trending aggregation (import to board / dispatch research agent / save to knowledge base); a daily digest dedupes across sources, filters by keywords and pushes a grouped Feishu summary (bell icon in the trending hub)

### Multi-machine agent fleet (2026-11)

A personal compute pool across machines: several computers, several agent CLIs, a different daily quota each — unified discovery / registration / dispatch / integration / deployment. Layering rule: **discovery, registration and profiling live only in the global "Agent Fleet Center"; projects only consume**.

- **Agent Fleet Center** — scans local PATH and `~/.claude`-style config dirs for candidate CLIs; SSH remote scan + one-click install (whitelisted official commands); the single place for quotas, profiles and liveness; a fleet event stream audits autonomous actions
- **Projects only consume** — read-only node cards + enable checkboxes + role→node binding matrix (auto matches by per-role win rate + remaining quota, automatic failover when quota runs out)
- **Cross-machine handoff protocol** — the branch is the context: SSH runs start from the remote branch tip, agents must commit/push before finishing, and settlement auto-commits dirty worktrees — switching machines mid-card loses no code
- **Integration orchestrator** — before qa/deploy cards dispatch, upstream card branches are merged into the integration branch with plain git; conflicts block dispatch + Feishu notify; the model only validates on the merged tree
- **Deploy matrix + approval gate** — cards can carry per-machine deploy targets (node + dir + command), executed over SSH one by one after acceptance, results posted as card comments + Feishu summary
- **Watchdog / heartbeat / real quota** — stall detection + Feishu alert (never auto-kills), 5-min SSH liveness probes, ccusage-based real quota overwrite, per-role win-rate profiles
- **K0 project kickoff pipeline** — one click chains "pull Feishu todos → readiness gate (unclear cards wait, never blind-dispatch) → decomposition → dispatch → Sprint auto-completion → Feishu summary", with scheduled triggering
- **Three-layer memory** — task memory rides the card branch across machines / project decision & lessons ledgers (auto-extracted at settlement, deduped) / global user memory; prompt sections are budgeted and spill outward with zero loss

### MCP tool layer (agent-callable)

| Tool | Notes |
|------|-------|
| `fetch_webpage` | Dev.to / HN / GitHub Trending category scraping, or fetch an URL directly |
| `web_search` | General web search (DuckDuckGo → Bing fallback) |
| `write_file` | Path-fenced writes (lexical + symlink containment) |
| `read_file` / `list_directory` | Same fence; sensitive files rejected, 256KB truncation |
| `execute_bash_command` | Deterministic safety rules (blocklist + whitelist + `uncertain` → LLM review) |

### Security model (three layers)

1. **Deterministic rules** (`src/safetyRules.ts`) — dangerous-command blocklist, direct-call whitelist, hard write-path containment
2. **Execution fence** (`src/mcpserver.ts`) — lexical + symlink-resolved path containment, independent of upper-layer verdicts
3. **Access control** — optional `AUTH_TOKEN` bearer auth for all `/api` routes; the server **refuses to start** when binding a non-loopback address without `AUTH_TOKEN` (override explicitly with `ALLOW_INSECURE_BIND=1`)

Also on board: novel-writing visual workflow (attribute parsing → chapter graph → per-chapter generation with resume; whole-book generation keeps a **continuity ledger** — each chapter produces a recap + new foreshadowing in the same call, injected into later chapter prompts; manual chapter saves keep a `.bak`), RAG knowledge base (chunk → embed → sqlite-vec retrieval, content-hash dedup caching, URL/dir ingestion, trending & collected items ingest with one click), and a trending hub.

## Quick start

### Local (Node 22+)

```bash
npm install
cp .env.example .env        # fill in API keys (AUTH_TOKEN recommended)
npm run dev                 # http://localhost:3000
```

The server binds `127.0.0.1` by default — safe for a single machine. Generated projects land in `./agent-projects/` (gitignored).

### Docker

```bash
cp .env.example .env        # fill in LLM keys + AUTH_TOKEN (required in Docker)
docker compose up -d        # http://127.0.0.1:3000
```

Notes:

- The compose host port binds to `127.0.0.1` only; remove the prefix to expose on LAN (auth is still enforced).
- Data (`data/` SQLite DB, uploads, generated projects) lives in named volumes.
- Coding agents (`claude`, `codex`) are preinstalled inside the image so board dispatch works out of the box — **CLI commands execute inside the container, not on your host**. Other agents need a custom image (`--build-arg INSTALL_AGENT_CLIS=0` builds a slimmer base).
- CI (GitHub Actions) runs type check + the full unit test suite + a Docker image build on every push/PR.

## Extensibility

**Custom agent executors (no code changes).** `POST /api/settings/kv` with key `custom_agent_executors`:

```json
[
  { "id": "gemini", "name": "Gemini CLI", "command": "gemini", "args": "-prompt-stdin" },
  { "id": "opencode", "command": "opencode run" }
]
```

Each entry becomes a dispatchable executor (generic adapter: prompt via stdin, exit code decides outcome). Per-executor flag overrides: `agentExecArgs_<id>`.

**Docker isolation for dispatch.** Set `dispatch_docker_image` (or env `DISPATCH_DOCKER_IMAGE`) and every generic dispatch runs as:

```bash
docker run --rm -i --user <uid>:gid -v <cardWorkdir>:/workspace -w /workspace \
  [DISPATCH_DOCKER_EXTRA_ARGS] <image> <agent-cli> <args>   # prompt via stdin
```

Extra flags (e.g. `-e OPENAI_API_KEY` or `--network=none`) go in `dispatch_docker_extra_args` — the container env is intentionally minimal. The Claude supervised pipeline always runs on the host.

**Real PR creation.** The card PR modal generates a structured title/body/diff summary and either calls `gh pr create` in the card worktree (requires gh installed + logged in, head branch pushed) or hands you a prefilled web compare URL (GitHub/GitLab).

## Environment variables

| Variable | Notes |
|------|------|
| `GEMINI_API_KEY` / `OPENAI_API_KEY` / `DEEPSEEK_API_KEY` / `OPENROUTER_API_KEY` / `DASHSCOPE_API_KEY` | LLM provider keys |
| `FEISHU_WEBHOOK` | Feishu notification webhook (optional) |
| `PORT` | Server port (default 3000) |
| `HOST` | Bind address (default `127.0.0.1`) |
| `AUTH_TOKEN` | Bearer token for all `/api` routes; **required for non-loopback binds and in Docker** |
| `ALLOW_INSECURE_BIND` | Set to `1` to permit a non-loopback bind without AUTH_TOKEN (dangerous) |
| `ASSETS_DIR` | Root for agent-generated projects (default `./agent-projects`) |
| `DISPATCH_DOCKER_IMAGE` / `DISPATCH_DOCKER_EXTRA_ARGS` | Docker isolation for generic dispatch (see above) |

## Docs

| Doc | Contents |
|---|---|
| [docs/architecture.md](docs/architecture.md) | Architecture (modules, key subsystems, data layer, security model, known debt) — Chinese |
| [docs/deployment.md](docs/deployment.md) | Deployment (local / Docker, env vars, backup, security checklist, CI) — Chinese |
| [docs/usage.md](docs/usage.md) | Usage handbook per scenario (dev / data / writing) + settings reference — Chinese |
| [docs/key-flows.md](docs/key-flows.md) | Key flow walkthroughs (dispatch loop, acceptance gate, auto-PR, digest, ingest, novel export, failover) — Chinese |
| [docs/fleet-orchestration-plan.md](docs/fleet-orchestration-plan.md) | Multi-machine fleet plan (CLI survey, layering, M1-M6 milestones) — Chinese |
| [docs/agent-lifecycle-roles.md](docs/agent-lifecycle-roles.md) | Agent roles, project lifecycle & exception handling matrix — Chinese |
| [docs/context-memory-design.md](docs/context-memory-design.md) | Context organization & three-layer memory design — Chinese |
| [docs/TODO.md](docs/TODO.md) | Roadmap & pending verifications — Chinese |
| [docs/verification-runbook.md](docs/verification-runbook.md) | Feature verification runbook — Chinese |

## Testing

```bash
npm run lint        # tsc --noEmit
npm test            # 487 unit tests
npm run test:e2e    # end-to-end (needs a running server + LLM keys)
npm run build       # vite build + esbuild server bundle
```

Per-feature verification steps (LLM decomposition/acceptance, real Feishu, MetaRag, notifications) live in [`docs/verification-runbook.md`](docs/verification-runbook.md) (Chinese).

## License

MIT
