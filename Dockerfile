# syntax=docker/dockerfile:1

# ── Build stage: install all deps, build the frontend + server bundle ──────
FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build          # vite build → dist/ (SPA) + esbuild → dist/server.cjs

# ── Runtime stage: prod deps only + git (card worktrees / commits need it) ─
FROM node:22-bookworm-slim AS runtime
WORKDIR /app

# git is required for per-card worktrees, commit bookkeeping and PR generation;
# ca-certificates for any https calls from inside the container.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Optional: preinstall common coding-agent CLIs so board dispatch can run
# agents inside the container (claude / codex are npm-installable).
# Build with --build-arg INSTALL_AGENT_CLIS=0 for a slimmer image.
ARG INSTALL_AGENT_CLIS=1
RUN if [ "$INSTALL_AGENT_CLIS" = "1" ]; then npm install -g @anthropic-ai/claude-code @openai/codex; fi

COPY --from=build /app/dist ./dist

# Container must bind 0.0.0.0 to be reachable through the port mapping; the
# server therefore REQUIRES AUTH_TOKEN in Docker mode (compose enforces it).
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

RUN mkdir -p data uploads agent-projects && chown -R node:node /app
USER node

VOLUME ["/app/data", "/app/uploads", "/app/agent-projects"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server.cjs"]
