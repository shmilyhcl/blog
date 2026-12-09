const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// Use memory DB for testing, file-based for production
const DB_PATH = process.env.NODE_ENV === 'test' ? ':memory:' : path.join(DATA_DIR, 'blog.db');

let db;

function getDb() {
  if (!db) {
    db = new Database(DB_PATH);
    // Performance & safety pragmas
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');   // Wait up to 5s if DB is locked
    db.pragma('synchronous = NORMAL');  // Balanced safety/performance for WAL mode
    db.pragma('cache_size = -64000');   // 64MB cache (negative = KB)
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
  if (db && DB_PATH !== ':memory:') {
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch (e) {
      // Ignore checkpoint errors (e.g., if DB is busy)
      console.warn('[db] WAL checkpoint warning:', e.message);
    }
  }
}

/**
 * Gracefully close the database connection.
 * Performs a final WAL checkpoint before closing.
 */
function closeDb() {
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
  DB_PATH
};
