const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const { resolveConfig, ensureDirectories, getPragmaStatements } = require('./config');

// Resolve configuration (supports env var overrides)
const config = resolveConfig();
ensureDirectories(config);

const DB_PATH = config.dbPath;

let db;
let healthCheckInterval = null;

function getDb() {
  if (!db) {
    db = new Database(DB_PATH);
    // Apply pragmas from configuration
    const pragmas = getPragmaStatements(config);
    for (const pragma of pragmas) {
      db.pragma(pragma);
    }
    initializeSchema(db);
  }
  return db;
}

function initializeSchema(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admin_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token TEXT UNIQUE NOT NULL,
      username TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      description TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      summary TEXT DEFAULT '',
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      tags TEXT DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','unpublished')),
      likes INTEGER DEFAULT 0,
      views INTEGER DEFAULT 0,
      read_time INTEGER DEFAULT 1,
      published_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS likes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL,
      ip TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(post_id, fingerprint)
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL,
      ip TEXT NOT NULL,
      author_name TEXT NOT NULL DEFAULT '匿名',
      content TEXT NOT NULL,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_comments_post_fingerprint ON comments(post_id, fingerprint);
    CREATE INDEX IF NOT EXISTS idx_posts_status ON posts(status);
    CREATE INDEX IF NOT EXISTS idx_posts_slug ON posts(slug);
  `);

  // Idempotent column migrations for existing blog.db instances
  const postCols = database.prepare('PRAGMA table_info(posts)').all().map(c => c.name);
  if (!postCols.includes('published_at')) {
    database.exec('ALTER TABLE posts ADD COLUMN published_at TEXT');
    database.exec("UPDATE posts SET published_at = created_at WHERE status = 'published' AND published_at IS NULL");
  }

  // Migration: Add UNIQUE constraint on likes(post_id, fingerprint) for existing databases
  // SQLite doesn't support ALTER TABLE to add constraints, so we recreate the table if needed
  migrateLikesUniqueConstraint(database);
}

/**
 * Migrate likes table to have UNIQUE(post_id, fingerprint) constraint.
 * Drops the old non-unique index and recreates the table with the constraint if missing.
 */
function migrateLikesUniqueConstraint(database) {
  // Check if the UNIQUE constraint already exists by querying table info
  const indexList = database.prepare('PRAGMA index_list(likes)').all();
  const hasUniqueConstraint = indexList.some(idx => {
    if (!idx.unique) return false;
    const columns = database.prepare(`PRAGMA index_info(${idx.name})`).all();
    const colNames = columns.map(c => c.name).sort();
    return colNames.length === 2 && colNames[0] === 'fingerprint' && colNames[1] === 'post_id';
  });

  if (hasUniqueConstraint) return;

  // Drop the old non-unique index
  database.exec('DROP INDEX IF EXISTS idx_likes_post_fingerprint');

  // Recreate likes table with UNIQUE constraint, preserving existing data
  database.exec(`
    CREATE TABLE IF NOT EXISTS likes_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL,
      ip TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(post_id, fingerprint)
    );
  `);

  // Copy data, deduplicating by (post_id, fingerprint) — keep the earliest record
  database.exec(`
    INSERT INTO likes_new (id, post_id, fingerprint, ip, created_at)
    SELECT MIN(id), post_id, fingerprint, ip, MIN(created_at)
    FROM likes
    GROUP BY post_id, fingerprint
  `);

  // Swap tables
  database.exec('DROP TABLE likes');
  database.exec('ALTER TABLE likes_new RENAME TO likes');

  // Recreate useful index (now on the new table)
  database.exec('CREATE INDEX IF NOT EXISTS idx_likes_post ON likes(post_id)');

  // Recalculate likes count on posts to match the deduplicated data
  database.exec(`
    UPDATE posts SET likes = COALESCE(
      (SELECT COUNT(*) FROM likes WHERE likes.post_id = posts.id), 0
    )
  `);
}

function seedDefaultAdmin(database) {
  const crypto = require('crypto');
  const userCount = database.prepare('SELECT COUNT(*) as c FROM users').get().c;
  if (userCount === 0) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.pbkdf2Sync('admin123', salt, 10000, 64, 'sha256').toString('hex');
    database.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run('admin', `${salt}:${hash}`);
    console.log('[db] Seeded default admin user: admin / admin123');
  }
}

/**
 * Perform a WAL checkpoint to flush WAL data into the main database file.
 * Call this periodically or before shutdown to prevent WAL file growth.
 */
function checkpoint() {
  if (db && !config.isMemory) {
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch (e) {
      // Ignore checkpoint errors (e.g., if DB is busy)
      console.warn('[db] WAL checkpoint warning:', e.message);
    }
  }
}

/**
 * Health check: verify the database connection is operational.
 * Checks: connection alive, schema tables exist, can execute read/write.
 *
 * @returns {{ ok: boolean, details: object }} Health status
 */
function healthCheck() {
  const details = {
    timestamp: new Date().toISOString(),
    dbPath: DB_PATH,
    isMemory: config.isMemory,
    connection: false,
    schema: false,
    readWrite: false,
    errors: [],
  };

  try {
    if (!db) {
      details.errors.push('Database connection is null');
      return { ok: false, details };
    }

    // Check 1: Connection alive — execute a simple query
    db.prepare('SELECT 1').get();
    details.connection = true;

    // Check 2: Schema integrity — verify core tables exist
    const requiredTables = ['users', 'posts', 'categories', 'likes', 'comments', 'admin_sessions'];
    const existingTables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'"
    ).all().map(r => r.name);

    const missingTables = requiredTables.filter(t => !existingTables.includes(t));
    if (missingTables.length > 0) {
      details.errors.push(`Missing tables: ${missingTables.join(', ')}`);
    } else {
      details.schema = true;
    }

    // Check 3: Read/write capability — write a test value and read it back
    // Use a transaction to ensure atomicity
    const healthTestTable = '_health_check';
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ${healthTestTable} (key TEXT PRIMARY KEY, value TEXT);
      `);
      db.transaction(() => {
        db.prepare(`INSERT OR REPLACE INTO ${healthTestTable} (key, value) VALUES ('last_check', ?)`)
          .run(new Date().toISOString());
        const row = db.prepare(`SELECT value FROM ${healthTestTable} WHERE key = 'last_check'`).get();
        if (!row || !row.value) {
          throw new Error('Health check read-back failed');
        }
      })();
      details.readWrite = true;
      // Clean up: drop the health check table
      db.exec(`DROP TABLE IF EXISTS ${healthTestTable}`);
    } catch (rwErr) {
      details.errors.push(`Read/write check failed: ${rwErr.message}`);
      db.exec(`DROP TABLE IF EXISTS ${healthTestTable}`);
    }

    // Check 4: Integrity check (lightweight)
    try {
      const integrityResult = db.prepare('PRAGMA quick_check(10)').all();
      const isOk = integrityResult.length === 1 && integrityResult[0].quick_check === 'ok';
      if (!isOk) {
        details.errors.push('Integrity check failed');
      }
    } catch (integrityErr) {
      details.errors.push(`Integrity check error: ${integrityErr.message}`);
    }

  } catch (e) {
    details.errors.push(`General health check error: ${e.message}`);
  }

  const ok = details.connection && details.schema && details.readWrite && details.errors.length === 0;
  return { ok, details };
}

/**
 * Start periodic health checks.
 * @param {number} [intervalMs] — Check interval (defaults to config value)
 * @param {function} [onUnhealthy] — Callback when health check fails
 * @returns {function} Stop function to cancel the interval
 */
function startHealthChecks(intervalMs, onUnhealthy) {
  const interval = intervalMs || config.healthCheckIntervalMs;

  if (healthCheckInterval) {
    clearInterval(healthCheckInterval);
  }

  healthCheckInterval = setInterval(() => {
    const result = healthCheck();
    if (!result.ok && onUnhealthy) {
      onUnhealthy(result);
    }
  }, interval);

  return () => {
    if (healthCheckInterval) {
      clearInterval(healthCheckInterval);
      healthCheckInterval = null;
    }
  };
}

/**
 * Create a backup of the database using SQLite's VACUUM INTO.
 * This is an online backup — it doesn't block normal read/write operations.
 *
 * @param {string} [backupPath] — Destination path (defaults to timestamped file in backup dir)
 * @returns {{ ok: boolean, path: string, size: number, error?: string }}
 */
function backup(backupPath) {
  if (config.isMemory) {
    return { ok: false, path: '', size: 0, error: 'Cannot backup in-memory database' };
  }

  if (!db) {
    return { ok: false, path: '', size: 0, error: 'Database connection is not open' };
  }

  // Generate backup path if not provided
  const destPath = backupPath || (() => {
    const backupDir = config.backupDir;
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    return path.join(backupDir, `blog-${timestamp}.db`);
  })();

  try {
    // Ensure backup directory exists
    const destDir = path.dirname(destPath);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }

    // Use VACUUM INTO for online backup (non-blocking)
    db.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);

    const stats = fs.statSync(destPath);
    return {
      ok: true,
      path: destPath,
      size: stats.size,
      timestamp: new Date().toISOString(),
    };
  } catch (e) {
    // Clean up partial backup file
    try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch {}
    return { ok: false, path: destPath, size: 0, error: e.message };
  }
}

/**
 * Get database statistics (file sizes, record counts, etc.)
 * @returns {object} Database statistics
 */
function getStats() {
  if (!db) return null;

  const stats = {
    dbPath: DB_PATH,
    isMemory: config.isMemory,
  };

  if (!config.isMemory) {
    try {
      const dbStats = fs.statSync(DB_PATH);
      stats.fileSize = dbStats.size;

      // WAL file size
      const walPath = DB_PATH + '-wal';
      if (fs.existsSync(walPath)) {
        stats.walSize = fs.statSync(walPath).size;
      }
    } catch {}
  }

  // Record counts
  try {
    stats.tables = {
      users: db.prepare('SELECT COUNT(*) as c FROM users').get().c,
      posts: db.prepare('SELECT COUNT(*) as c FROM posts').get().c,
      categories: db.prepare('SELECT COUNT(*) as c FROM categories').get().c,
      likes: db.prepare('SELECT COUNT(*) as c FROM likes').get().c,
      comments: db.prepare('SELECT COUNT(*) as c FROM comments').get().c,
      admin_sessions: db.prepare('SELECT COUNT(*) as c FROM admin_sessions').get().c,
    };
  } catch {}

  return stats;
}

/**
 * Gracefully close the database connection.
 * Stops health checks, performs a final WAL checkpoint, then closes.
 */
function closeDb() {
  // Stop periodic health checks
  if (healthCheckInterval) {
    clearInterval(healthCheckInterval);
    healthCheckInterval = null;
  }

  if (db) {
    checkpoint();
    db.close();
    db = null;
  }
}

// Alias for backward compatibility
function resetDb() {
  closeDb();
}

// Register graceful shutdown handlers (only for non-test environments)
if (process.env.NODE_ENV !== 'test') {
  const shutdown = (signal) => {
    console.log(`[db] Received ${signal}, closing database...`);
    closeDb();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // Catch uncaught exceptions to ensure DB is closed
  process.on('uncaughtException', (err) => {
    console.error('[db] Uncaught exception, closing database:', err);
    closeDb();
    process.exit(1);
  });
}

module.exports = {
  getDb,
  seedDefaultAdmin,
  closeDb,
  resetDb,
  checkpoint,
  healthCheck,
  startHealthChecks,
  backup,
  getStats,
  DB_PATH,
  config,
};
