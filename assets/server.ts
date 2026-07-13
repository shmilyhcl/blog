/**
 * Assets Backend — Express entry point.
 *
 * Boots the SQLite database, mounts API routes, configures CORS and
 * static file serving, then starts the background workers (task queue
 * processor + URL watcher).
 *
 * Usage:
 *   pnpm dev   — starts with tsx (hot reload)
 *   pnpm start — runs the compiled dist/server.cjs
 */

import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';

// ─── Environment ──────────────────────────────────────────────────────────

dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

// ─── Initialise Database ──────────────────────────────────────────────────

import { initDb, getStats } from './src/db/sqlite.js';
import { startTaskProcessor, stopTaskProcessor } from './src/scheduler/taskQueue.js';
import { startUrlWatcher, stopUrlWatcher, getWatcherStatus } from './src/scheduler/urlWatcher.js';

initDb();
console.log('[Boot] Database initialised');

// ─── Express App ──────────────────────────────────────────────────────────

const app = express();
const PORT = Number(process.env.PORT) || 3001;

// CORS — allow frontend and parent server to call in
app.use(cors({
  origin: process.env.CORS_ORIGIN || ['http://localhost:3000', 'http://localhost:5173'],
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// Body parsing
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true }));

// Static files — serve uploaded / generated assets
const ASSETS_DIR = path.resolve(process.cwd(), 'data', 'docs');
if (!fs.existsSync(ASSETS_DIR)) fs.mkdirSync(ASSETS_DIR, { recursive: true });
app.use('/assets', express.static(ASSETS_DIR));

// ─── API Routes ───────────────────────────────────────────────────────────

import docsRouter from './src/routes/docs.js';
import categoriesRouter from './src/routes/categories.js';
import tasksRouter from './src/routes/tasks.js';
import watchesRouter from './src/routes/watches.js';

app.use('/api/docs', docsRouter);
app.use('/api/categories', categoriesRouter);
app.use('/api/tasks', tasksRouter);
app.use('/api/watches', watchesRouter);

// ─── Health & Status ──────────────────────────────────────────────────────

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    db: 'connected',
    stats: getStats(),
    workers: {
      taskQueue: { running: true },
      urlWatcher: getWatcherStatus(),
    },
  });
});

app.get('/api', (_req, res) => {
  res.json({
    service: 'assets-backend',
    version: '1.0.0',
    endpoints: {
      docs: '/api/docs',
      categories: '/api/categories',
      tasks: '/api/tasks',
      watches: '/api/watches',
      health: '/api/health',
      static: '/assets',
    },
  });
});

// ─── Error Handler ────────────────────────────────────────────────────────

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[Error]', err.message);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

// ─── Start Background Workers ────────────────────────────────────────────

async function startWorkers() {
  startTaskProcessor();
  console.log('[Boot] Task queue processor started');

  startUrlWatcher();
  console.log('[Boot] URL watcher started');
}

startWorkers().catch(err => console.error('[Boot] Worker startup failed:', err));

// ─── Launch ───────────────────────────────────────────────────────────────

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🚀 Assets Backend running on http://localhost:${PORT}`);
  console.log(`   API base:  http://localhost:${PORT}/api`);
  console.log(`   Static:    http://localhost:${PORT}/assets\n`);
});

// ─── Graceful Shutdown ────────────────────────────────────────────────────

async function gracefulShutdown(signal: string) {
  console.log(`\n📛 Received ${signal}. Shutting down gracefully...`);
  server.close(async () => {
    try {
      stopTaskProcessor();
      stopUrlWatcher();
      console.log('[Shutdown] Workers stopped');
    } catch { /* ignore */ }
    process.exit(0);
  });
  // Force exit after 5 seconds
  setTimeout(() => process.exit(1), 5000);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

export default app;
