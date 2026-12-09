const request = require('supertest');

// Set test environment BEFORE requiring the app
process.env.NODE_ENV = 'test';

const { app, db } = require('../src/server');
const { resetRateLimitStore } = require('../src/middleware/rateLimit');

let authToken;
let postId;

beforeAll(() => {
  resetRateLimitStore();
});

afterAll(() => {
  // Don't close db here — blog.test.js manages the shared singleton lifecycle
  // Closing it would break blog.test.js when tests run together with --runInBand
});

// ─── Helper: Get auth token ─────────────────────────────────────────────────

async function loginAndGetToken() {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ username: 'admin', password: 'admin123' });
  return res.body.token;
}

// ─── Schema & Pragma Tests ──────────────────────────────────────────────────

describe('Database Schema & Pragmas', () => {
  test('journal mode should be WAL for file-based DB, memory for in-memory DB', () => {
    const result = db.prepare('PRAGMA journal_mode').get();
    // In test env we use :memory: which uses 'memory' journal mode;
    // in production, file-based DBs use WAL
    expect(['wal', 'memory']).toContain(result.journal_mode);
  });

  test('foreign keys should be enabled', () => {
    const result = db.prepare('PRAGMA foreign_keys').get();
    expect(result.foreign_keys).toBe(1);
  });

  test('likes table should have UNIQUE constraint on (post_id, fingerprint)', () => {
    const indexes = db.prepare('PRAGMA index_list(likes)').all();
    const uniqueComposite = indexes.some(idx => {
      if (!idx.unique) return false;
      const cols = db.prepare(`PRAGMA index_info(${idx.name})`).all();
      const colNames = cols.map(c => c.name).sort();
      return colNames.length === 2 && colNames[0] === 'fingerprint' && colNames[1] === 'post_id';
    });
    expect(uniqueComposite).toBe(true);
  });

  test('posts table should have status CHECK constraint', () => {
    const tableInfo = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='posts'").get();
    expect(tableInfo.sql).toContain("CHECK(status IN ('draft','published','unpublished'))");
  });

  test('comments table should have status CHECK constraint', () => {
    const tableInfo = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='comments'").get();
    expect(tableInfo.sql).toContain("CHECK(status IN ('pending','approved','rejected'))");
  });
});

// ─── Transaction Atomicity Tests ────────────────────────────────────────────

describe('Transaction Atomicity', () => {
  beforeAll(async () => {
    authToken = await loginAndGetToken();
    resetRateLimitStore();

    // Create a test post
    const res = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        title: '持久化测试文章',
        slug: 'persistence-test-' + Date.now(),
        content: '持久化测试内容',
        status: 'published'
      });
    postId = res.body.id;
  });

  test('like should be atomic: record inserted and count incremented together', async () => {
    resetRateLimitStore();
    const fp = 'atomic-test-fp-' + Date.now();

    // Get initial state
    const before = db.prepare('SELECT likes FROM posts WHERE id = ?').get(postId);
    const likeCountBefore = db.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ?').get(postId).c;

    // Perform like
    const res = await request(app)
      .post(`/api/posts/${postId}/like`)
      .set('x-fingerprint', fp);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    // Verify both the likes table and the counter updated
    const after = db.prepare('SELECT likes FROM posts WHERE id = ?').get(postId);
    const likeCountAfter = db.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ?').get(postId).c;

    expect(after.likes).toBe(before.likes + 1);
    expect(likeCountAfter).toBe(likeCountBefore + 1);
  });

  test('duplicate like (same fingerprint) should NOT increment count', async () => {
    resetRateLimitStore();
    const fp = 'duplicate-test-fp-' + Date.now();

    // First like
    await request(app)
      .post(`/api/posts/${postId}/like`)
      .set('x-fingerprint', fp);

    const afterFirst = db.prepare('SELECT likes FROM posts WHERE id = ?').get(postId);
    const recordCountFirst = db.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ? AND fingerprint = ?').get(postId, fp).c;

    // Second like (same fingerprint)
    const res = await request(app)
      .post(`/api/posts/${postId}/like`)
      .set('x-fingerprint', fp);
    expect(res.status).toBe(200);
    expect(res.body.duplicate).toBe(true);

    // Count should not have changed
    const afterSecond = db.prepare('SELECT likes FROM posts WHERE id = ?').get(postId);
    const recordCountSecond = db.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ? AND fingerprint = ?').get(postId, fp).c;

    expect(afterSecond.likes).toBe(afterFirst.likes);
    expect(recordCountSecond).toBe(recordCountFirst); // Still 1, not 2
  });

  test('different fingerprints should each create a like record', async () => {
    resetRateLimitStore();
    const fp1 = 'multi-fp-1-' + Date.now();
    const fp2 = 'multi-fp-2-' + Date.now();
    const fp3 = 'multi-fp-3-' + Date.now();

    const before = db.prepare('SELECT likes FROM posts WHERE id = ?').get(postId);

    // Like from 3 different fingerprints
    for (const fp of [fp1, fp2, fp3]) {
      const res = await request(app)
        .post(`/api/posts/${postId}/like`)
        .set('x-fingerprint', fp);
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
    }

    const after = db.prepare('SELECT likes FROM posts WHERE id = ?').get(postId);
    expect(after.likes).toBe(before.likes + 3);

    // Verify 3 separate records exist
    for (const fp of [fp1, fp2, fp3]) {
      const count = db.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ? AND fingerprint = ?').get(postId, fp).c;
      expect(count).toBe(1);
    }
  });
});

// ─── Data Integrity Tests ───────────────────────────────────────────────────

describe('Data Integrity', () => {
  beforeAll(async () => {
    authToken = await loginAndGetToken();
  });

  test('CASCADE DELETE: deleting a post should delete its likes', async () => {
    resetRateLimitStore();
    // Create a post
    const createRes = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        title: '级联删除测试',
        slug: 'cascade-test-' + Date.now(),
        content: '测试级联删除',
        status: 'published'
      });
    const pid = createRes.body.id;

    // Like it
    await request(app)
      .post(`/api/posts/${pid}/like`)
      .set('x-fingerprint', 'cascade-fp');

    // Verify like exists
    const likeCount = db.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ?').get(pid).c;
    expect(likeCount).toBe(1);

    // Delete post
    await request(app)
      .delete(`/api/posts/${pid}`)
      .set('Authorization', `Bearer ${authToken}`);

    // Verify likes were cascade-deleted
    const afterDelete = db.prepare('SELECT COUNT(*) as c FROM likes WHERE post_id = ?').get(pid).c;
    expect(afterDelete).toBe(0);
  });

  test('CASCADE DELETE: deleting a post should delete its comments', async () => {
    resetRateLimitStore();
    // Create a post
    const createRes = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        title: '评论级联删除测试',
        slug: 'comment-cascade-' + Date.now(),
        content: '测试评论级联删除',
        status: 'published'
      });
    const pid = createRes.body.id;

    // Comment on it
    await request(app)
      .post(`/api/posts/${pid}/comments`)
      .set('x-fingerprint', 'cascade-comment-fp')
      .send({ author_name: '测试者', content: '测试留言' });

    // Verify comment exists
    const commentCount = db.prepare('SELECT COUNT(*) as c FROM comments WHERE post_id = ?').get(pid).c;
    expect(commentCount).toBe(1);

    // Delete post
    await request(app)
      .delete(`/api/posts/${pid}`)
      .set('Authorization', `Bearer ${authToken}`);

    // Verify comments were cascade-deleted
    const afterDelete = db.prepare('SELECT COUNT(*) as c FROM comments WHERE post_id = ?').get(pid).c;
    expect(afterDelete).toBe(0);
  });

  test('UNIQUE constraint: duplicate slug should be rejected', async () => {
    const uniqueSlug = 'unique-slug-' + Date.now();

    // Create first post
    const res1 = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ title: '第一个', slug: uniqueSlug, content: '内容', status: 'draft' });
    expect(res1.body.ok).toBe(true);

    // Try to create second post with same slug
    const res2 = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ title: '第二个', slug: uniqueSlug, content: '内容', status: 'draft' });
    expect(res2.body.ok).toBe(false);
    expect(res2.status).toBe(400);

    // Cleanup
    await request(app)
      .delete(`/api/posts/${res1.body.id}`)
      .set('Authorization', `Bearer ${authToken}`);
  });

  test('SET NULL: deleting a category should set posts category_id to NULL', async () => {
    // Create a category
    const catRes = await request(app)
      .post('/api/categories')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ name: '级联测试分类', slug: 'cascade-cat-' + Date.now(), description: '' });
    expect(catRes.body.ok).toBe(true);

    const cats = await request(app).get('/api/categories');
    const cat = cats.body.categories.find(c => c.slug.startsWith('cascade-cat-'));
    expect(cat).toBeTruthy();

    // Create a post with this category
    const postRes = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        title: '分类关联测试',
        slug: 'cat-assoc-' + Date.now(),
        content: '内容',
        category_id: cat.id,
        status: 'draft'
      });
    expect(postRes.body.ok).toBe(true);
    const pid = postRes.body.id;

    // Verify category_id is set
    const beforeDelete = db.prepare('SELECT category_id FROM posts WHERE id = ?').get(pid);
    expect(beforeDelete.category_id).toBe(cat.id);

    // Delete the category
    await request(app)
      .delete(`/api/categories/${cat.id}`)
      .set('Authorization', `Bearer ${authToken}`);

    // Verify post's category_id is now NULL
    const afterDelete = db.prepare('SELECT category_id FROM posts WHERE id = ?').get(pid);
    expect(afterDelete.category_id).toBeNull();

    // Cleanup
    await request(app)
      .delete(`/api/posts/${pid}`)
      .set('Authorization', `Bearer ${authToken}`);
  });
});

// ─── Data Persistence (Disk Write) Tests ────────────────────────────────────

describe('Data Persistence Verification', () => {
  test('data written via API should be readable from DB directly', async () => {
    const token = await loginAndGetToken();
    const uniqueSlug = 'persist-verify-' + Date.now();

    // Create post via API
    const createRes = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: '持久化验证',
        slug: uniqueSlug,
        content: '验证数据真正落盘',
        summary: '持久化摘要',
        tags: ['persist', 'verify'],
        status: 'draft'
      });
    expect(createRes.body.ok).toBe(true);

    // Verify data is in the database directly
    const row = db.prepare('SELECT * FROM posts WHERE slug = ?').get(uniqueSlug);
    expect(row).toBeTruthy();
    expect(row.title).toBe('持久化验证');
    expect(row.content).toBe('验证数据真正落盘');
    expect(row.summary).toBe('持久化摘要');
    expect(row.tags).toBe('["persist","verify"]');
    expect(row.status).toBe('draft');
    expect(row.created_at).toBeTruthy();

    // Cleanup
    await request(app)
      .delete(`/api/posts/${createRes.body.id}`)
      .set('Authorization', `Bearer ${token}`);
  });

  test('admin_sessions should persist login state', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' });
    expect(loginRes.body.ok).toBe(true);
    const token = loginRes.body.token;

    // Verify session exists in DB
    const session = db.prepare('SELECT * FROM admin_sessions WHERE token = ?').get(token);
    expect(session).toBeTruthy();
    expect(session.username).toBe('admin');
  });

  test('view counter should persist across API calls', async () => {
    const token = await loginAndGetToken();
    const uniqueSlug = 'view-persist-' + Date.now();

    // Create and publish a post
    const createRes = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: '浏览量测试',
        slug: uniqueSlug,
        content: '浏览量测试内容',
        status: 'published'
      });
    const pid = createRes.body.id;

    // View it 3 times
    for (let i = 0; i < 3; i++) {
      await request(app).get(`/api/posts/${uniqueSlug}`);
    }

    // Verify views counter in DB
    const row = db.prepare('SELECT views FROM posts WHERE id = ?').get(pid);
    expect(row.views).toBe(3);

    // Cleanup
    await request(app)
      .delete(`/api/posts/${pid}`)
      .set('Authorization', `Bearer ${token}`);
  });
});

// ─── Connection & Export Tests ───────────────────────────────────────────────

describe('Module Exports', () => {
  test('auth middleware should export parseCookies', () => {
    const auth = require('../src/middleware/auth');
    expect(typeof auth.parseCookies).toBe('function');
  });

  test('db init should export closeDb and checkpoint', () => {
    const dbInit = require('../src/db/init');
    expect(typeof dbInit.closeDb).toBe('function');
    expect(typeof dbInit.checkpoint).toBe('function');
    expect(typeof dbInit.resetDb).toBe('function');
  });

  test('parseCookies should correctly parse cookie headers', () => {
    const { parseCookies } = require('../src/middleware/auth');
    const mockReq = { headers: { cookie: 'blog_session=abc123; other=value' } };
    const cookies = parseCookies(mockReq);
    expect(cookies.blog_session).toBe('abc123');
    expect(cookies.other).toBe('value');
  });

  test('parseCookies should handle missing cookie header', () => {
    const { parseCookies } = require('../src/middleware/auth');
    const mockReq = { headers: {} };
    const cookies = parseCookies(mockReq);
    expect(Object.keys(cookies).length).toBe(0);
  });
});
