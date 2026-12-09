const path = require('path');
const fs = require('fs');

// Set test environment BEFORE requiring modules
process.env.NODE_ENV = 'test';

const { resolveConfig, ensureDirectories, getPragmaStatements, parseBool } = require('../src/db/config');
const { getDb, healthCheck, backup, getStats, startHealthChecks, closeDb, DB_PATH } = require('../src/db/init');

// ─── Config Module Tests ────────────────────────────────────────────────────

describe('Database Configuration', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    // Restore environment
    process.env = { ...originalEnv };
  });

  test('resolveConfig should return :memory: for test environment', () => {
    const config = resolveConfig();
    expect(config.dbPath).toBe(':memory:');
    expect(config.isMemory).toBe(true);
    expect(config.isTest).toBe(true);
  });

  test('resolveConfig should support programmatic overrides', () => {
    const config = resolveConfig({
      dbPath: '/custom/path.db',
      busyTimeout: 10000,
      cacheSize: -128000,
    });
    expect(config.dbPath).toBe('/custom/path.db');
    expect(config.isMemory).toBe(false);
    expect(config.busyTimeout).toBe(10000);
    expect(config.cacheSize).toBe(-128000);
  });

  test('resolveConfig should respect environment variables', () => {
    process.env.DB_BUSY_TIMEOUT = '8000';
    process.env.DB_CACHE_SIZE = '-32000';
    process.env.DB_SYNCHRONOUS = 'FULL';

    const config = resolveConfig();
    expect(config.busyTimeout).toBe(8000);
    expect(config.cacheSize).toBe(-32000);
    expect(config.synchronous).toBe('FULL');
  });

  test('resolveConfig should have correct defaults', () => {
    const config = resolveConfig();
    expect(config.walEnabled).toBe(true);
    expect(config.foreignKeys).toBe(true);
    expect(config.busyTimeout).toBe(5000);
    expect(config.cacheSize).toBe(-64000);
    expect(config.synchronous).toBe('NORMAL');
  });

  test('parseBool should handle various inputs', () => {
    expect(parseBool(true, false)).toBe(true);
    expect(parseBool(false, true)).toBe(false);
    expect(parseBool('true', false)).toBe(true);
    expect(parseBool('false', true)).toBe(false);
    expect(parseBool('1', false)).toBe(true);
    expect(parseBool('0', true)).toBe(false);
    expect(parseBool('yes', false)).toBe(true);
    expect(parseBool('no', true)).toBe(false);
    expect(parseBool(undefined, true)).toBe(true);
    expect(parseBool(null, false)).toBe(false);
    expect(parseBool('', true)).toBe(true);
  });

  test('getPragmaStatements should return correct pragmas for file DB', () => {
    const config = resolveConfig({ dbPath: '/tmp/test.db', walEnabled: true, foreignKeys: true });
    const pragmas = getPragmaStatements(config);
    expect(pragmas).toContain('journal_mode = WAL');
    expect(pragmas).toContain('foreign_keys = ON');
    expect(pragmas.some(p => p.includes('busy_timeout'))).toBe(true);
    expect(pragmas.some(p => p.includes('synchronous'))).toBe(true);
    expect(pragmas.some(p => p.includes('cache_size'))).toBe(true);
  });

  test('getPragmaStatements should skip WAL for memory DB', () => {
    const config = resolveConfig({ dbPath: ':memory:' });
    const pragmas = getPragmaStatements(config);
    expect(pragmas).not.toContain('journal_mode = WAL');
    // Memory DB also skips synchronous and cache_size
    expect(pragmas.some(p => p.includes('synchronous'))).toBe(false);
    expect(pragmas.some(p => p.includes('cache_size'))).toBe(false);
  });

  test('ensureDirectories should create data directory for file DBs', () => {
    const testDir = path.join('/tmp', 'db-test-' + Date.now());
    // Override the dataDir to our test directory
    const config = { ...resolveConfig(), dataDir: testDir, isMemory: false };

    try {
      ensureDirectories(config);
      expect(fs.existsSync(testDir)).toBe(true);
    } finally {
      // Cleanup
      try { fs.rmSync(testDir, { recursive: true, force: true }); } catch {}
    }
  });

  test('ensureDirectories should skip for memory DB', () => {
    const config = resolveConfig();
    // Should not throw
    expect(() => ensureDirectories(config)).not.toThrow();
  });
});

// ─── Health Check Tests ─────────────────────────────────────────────────────

describe('Database Health Check', () => {
  test('healthCheck should return ok for healthy database', () => {
    const db = getDb(); // Ensure DB is initialized
    const result = healthCheck();

    expect(result.ok).toBe(true);
    expect(result.details.connection).toBe(true);
    expect(result.details.schema).toBe(true);
    expect(result.details.readWrite).toBe(true);
    expect(result.details.errors).toHaveLength(0);
    expect(result.details.timestamp).toBeTruthy();
  });

  test('healthCheck should report correct DB path', () => {
    const result = healthCheck();
    expect(result.details.dbPath).toBe(DB_PATH);
    expect(result.details.isMemory).toBe(true); // Test env uses :memory:
  });

  test('healthCheck should detect missing connection', () => {
    // Close the DB temporarily
    closeDb();

    const result = healthCheck();
    expect(result.ok).toBe(false);
    expect(result.details.connection).toBe(false);
    expect(result.details.errors.length).toBeGreaterThan(0);

    // Re-open for subsequent tests
    getDb();
  });
});

// ─── Database Stats Tests ───────────────────────────────────────────────────

describe('Database Stats', () => {
  test('getStats should return table counts', () => {
    const db = getDb();
    const stats = getStats();

    expect(stats).toBeTruthy();
    expect(stats.dbPath).toBe(DB_PATH);
    expect(stats.isMemory).toBe(true);
    expect(stats.tables).toBeDefined();
    expect(typeof stats.tables.users).toBe('number');
    expect(typeof stats.tables.posts).toBe('number');
    expect(typeof stats.tables.categories).toBe('number');
    expect(typeof stats.tables.likes).toBe('number');
    expect(typeof stats.tables.comments).toBe('number');
    expect(typeof stats.tables.admin_sessions).toBe('number');
  });

  test('getStats should return null when DB is closed', () => {
    closeDb();
    const stats = getStats();
    expect(stats).toBeNull();

    // Re-open for subsequent tests
    getDb();
  });
});

// ─── Periodic Health Check Tests ────────────────────────────────────────────

describe('Periodic Health Checks', () => {
  test('startHealthChecks should return a stop function', () => {
    const db = getDb();
    const stop = startHealthChecks(60000); // 60s interval
    expect(typeof stop).toBe('function');
    stop(); // Clean up
  });

  test('startHealthChecks should call onUnhealthy when DB is down', (done) => {
    const db = getDb();

    // Close DB to simulate unhealthy state
    closeDb();

    const stop = startHealthChecks(50, (result) => {
      expect(result.ok).toBe(false);
      stop();
      // Re-open for other tests
      getDb();
      done();
    });
  });
});

// ─── Integration: Config + Init ─────────────────────────────────────────────

describe('Config-Init Integration', () => {
  test('getDb should apply configured pragmas', () => {
    const db = getDb();

    // Foreign keys should be enabled (works for both memory and file DBs)
    const fkResult = db.prepare('PRAGMA foreign_keys').get();
    expect(fkResult.foreign_keys).toBe(1);

    // Busy timeout should match config
    const timeoutResult = db.prepare('PRAGMA busy_timeout').get();
    expect(timeoutResult.timeout).toBe(5000);
  });

  test('config should be exported from init module', () => {
    const { config } = require('../src/db/init');
    expect(config).toBeTruthy();
    expect(config.dbPath).toBe(':memory:');
    expect(config.isMemory).toBe(true);
  });
});

// ─── Health & Backup API Endpoint Tests ─────────────────────────────────────

describe('Health & Backup API Endpoints', () => {
  const request = require('supertest');
  let app;
  let authToken;

  beforeAll(async () => {
    // Reset module cache to get fresh app
    const server = require('../src/server');
    app = server.app;

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' });
    authToken = loginRes.body.token;
  });

  test('GET /api/health should return 200 with health details', async () => {
    const res = await request(app)
      .get('/api/health')
      .set('Authorization', `Bearer ${authToken}`);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.details).toBeDefined();
    expect(res.body.details.connection).toBe(true);
    expect(res.body.details.schema).toBe(true);
  });

  test('GET /api/health should reject unauthenticated requests', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(401);
  });

  test('GET /api/db/stats should return database statistics', async () => {
    const res = await request(app)
      .get('/api/db/stats')
      .set('Authorization', `Bearer ${authToken}`);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.stats).toBeDefined();
    expect(res.body.stats.tables).toBeDefined();
  });

  test('POST /api/db/backup should fail for in-memory DB', async () => {
    const res = await request(app)
      .post('/api/db/backup')
      .set('Authorization', `Bearer ${authToken}`);
    // In-memory DB cannot be backed up
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toContain('in-memory');
  });
});
