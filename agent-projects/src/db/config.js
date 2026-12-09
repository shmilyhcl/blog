/**
 * Database Configuration Module
 *
 * Centralizes all database-related configuration with environment variable
 * overrides. Supports different profiles for development, test, and production.
 *
 * Environment variables:
 *   DB_PATH          — Override database file path (default: data/blog.db)
 *   DB_BUSY_TIMEOUT  — Lock wait timeout in ms (default: 5000)
 *   DB_CACHE_SIZE    — Cache size in KB, negative = KB (default: -64000 = 64MB)
 *   DB_WAL_ENABLED   — Enable WAL mode (default: true)
 *   DB_FOREIGN_KEYS  — Enable foreign keys (default: true)
 *   DB_SYNCHRONOUS   — Synchronous pragma (default: NORMAL)
 */

const path = require('path');
const fs = require('fs');

// Resolve data directory
const DATA_DIR = process.env.DB_DATA_DIR || path.join(__dirname, '..', '..', 'data');

/**
 * Build database configuration from environment and defaults.
 * @param {object} [overrides] — Optional programmatic overrides
 * @returns {object} Resolved configuration
 */
function resolveConfig(overrides = {}) {
  const isTest = process.env.NODE_ENV === 'test';

  const dbPath = overrides.dbPath
    || process.env.DB_PATH
    || (isTest ? ':memory:' : path.join(DATA_DIR, 'blog.db'));

  return {
    // Core paths
    dataDir: DATA_DIR,
    dbPath,
    isMemory: dbPath === ':memory:',
    isTest,

    // SQLite pragmas
    walEnabled: parseBool(overrides.walEnabled ?? process.env.DB_WAL_ENABLED, true),
    foreignKeys: parseBool(overrides.foreignKeys ?? process.env.DB_FOREIGN_KEYS, true),
    synchronous: overrides.synchronous ?? process.env.DB_SYNCHRONOUS ?? 'NORMAL',
    busyTimeout: parseInt(overrides.busyTimeout ?? process.env.DB_BUSY_TIMEOUT ?? '5000', 10),
    cacheSize: parseInt(overrides.cacheSize ?? process.env.DB_CACHE_SIZE ?? '-64000', 10),

    // Operational settings
    backupDir: overrides.backupDir ?? process.env.DB_BACKUP_DIR ?? path.join(DATA_DIR, 'backups'),
    healthCheckIntervalMs: parseInt(overrides.healthCheckIntervalMs ?? process.env.DB_HEALTH_CHECK_INTERVAL ?? '30000', 10),
  };
}

/**
 * Parse a boolean value from various representations.
 * @param {*} value — The value to parse
 * @param {boolean} defaultValue — Default if value is undefined/null
 * @returns {boolean}
 */
function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.toLowerCase().trim();
    if (['true', '1', 'yes', 'on'].includes(lower)) return true;
    if (['false', '0', 'no', 'off'].includes(lower)) return false;
  }
  return defaultValue;
}

/**
 * Ensure required directories exist.
 * @param {object} config — Resolved configuration
 */
function ensureDirectories(config) {
  if (!config.isMemory) {
    if (!fs.existsSync(config.dataDir)) {
      fs.mkdirSync(config.dataDir, { recursive: true });
    }
  }
  // Backup directory is created on demand (only when backup is called)
}

/**
 * Get the pragma statements to apply based on configuration.
 * @param {object} config — Resolved configuration
 * @returns {string[]} Array of pragma statements
 */
function getPragmaStatements(config) {
  const pragmas = [];

  if (config.walEnabled && !config.isMemory) {
    pragmas.push('journal_mode = WAL');
  }
  if (config.foreignKeys) {
    pragmas.push('foreign_keys = ON');
  }
  pragmas.push(`busy_timeout = ${config.busyTimeout}`);
  if (!config.isMemory) {
    pragmas.push(`synchronous = ${config.synchronous}`);
    pragmas.push(`cache_size = ${config.cacheSize}`);
  }

  return pragmas;
}

module.exports = {
  resolveConfig,
  ensureDirectories,
  getPragmaStatements,
  parseBool,
  DATA_DIR,
};
