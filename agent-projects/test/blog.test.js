const request = require('supertest');

// Set test environment BEFORE requiring the app
process.env.NODE_ENV = 'test';

const { app, db } = require('../src/server');
const { resetRateLimitStore } = require('../src/middleware/rateLimit');

let authToken;
let testPostId;
let testCategoryId;

beforeAll(() => {
  // Reset rate limiter between tests
  resetRateLimitStore();
});

afterAll(() => {
  if (db) {
    try { db.close(); } catch {}
  }
});

// ─── Auth Tests ─────────────────────────────────────────────────────────────

describe('Authentication', () => {
  test('should reject /api/admin/stats without JWT (401)', async () => {
    const res = await request(app).get('/api/stats');
    expect(res.status).toBe(401);
    expect(res.body.ok).toBe(false);
  });

  test('should login with correct credentials and return JWT', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.token).toBeTruthy();
    authToken = res.body.token;
  });

  test('should reject login with wrong password', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'wrong' });
    expect(res.status).toBe(401);
    expect(res.body.ok).toBe(false);
  });

  test('should access /api/stats with valid JWT', async () => {
    const res = await request(app)
      .get('/api/stats')
      .set('Authorization', `Bearer ${authToken}`);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.stats).toBeDefined();
  });
});

// ─── Category CRUD Tests ────────────────────────────────────────────────────

describe('Category Management', () => {
  test('should create a category', async () => {
    const res = await request(app)
      .post('/api/categories')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ name: '技术', slug: 'tech', description: '技术文章' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  test('should list categories', async () => {
    const res = await request(app).get('/api/categories');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(Array.isArray(res.body.categories)).toBe(true);
    expect(res.body.categories.length).toBeGreaterThanOrEqual(1);
    testCategoryId = res.body.categories[0].id;
  });

  test('should update a category', async () => {
    const res = await request(app)
      .put(`/api/categories/${testCategoryId}`)
      .set('Authorization', `Bearer ${authToken}`)
      .send({ name: '技术分享', description: '技术分享文章' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  test('should delete a category', async () => {
    // Create a temp category to delete
    const createRes = await request(app)
      .post('/api/categories')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ name: '临时分类', slug: 'temp', description: '' });
    expect(createRes.body.ok).toBe(true);

    const cats = await request(app).get('/api/categories');
    const tempCat = cats.body.categories.find(c => c.slug === 'temp');
    expect(tempCat).toBeTruthy();

    const res = await request(app)
      .delete(`/api/categories/${tempCat.id}`)
      .set('Authorization', `Bearer ${authToken}`);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

// ─── Blog Post CRUD & Status Machine Tests ──────────────────────────────────

describe('Blog Post Lifecycle', () => {
  test('should create a draft post', async () => {
    const res = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        title: '测试文章',
        slug: 'test-post',
        content: '这是测试内容',
        summary: '测试摘要',
        category_id: testCategoryId,
        tags: ['test', 'blog'],
        status: 'draft'
      });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    testPostId = res.body.id;
  });

  test('draft post should NOT appear in public API', async () => {
    const res = await request(app).get('/api/posts');
    expect(res.status).toBe(200);
    const slugs = res.body.posts.map(p => p.slug);
    expect(slugs).not.toContain('test-post');
  });

  test('draft post should NOT be visible on detail page', async () => {
    const res = await request(app).get('/api/posts/test-post');
    expect(res.status).toBe(404);
  });

  test('should publish the post', async () => {
    const res = await request(app)
      .put(`/api/posts/${testPostId}/status`)
      .set('Authorization', `Bearer ${authToken}`)
      .send({ status: 'published' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  test('published post SHOULD appear in public API', async () => {
    const res = await request(app).get('/api/posts');
    expect(res.status).toBe(200);
    const slugs = res.body.posts.map(p => p.slug);
    expect(slugs).toContain('test-post');
  });

  test('published post SHOULD be visible on detail page', async () => {
    const res = await request(app).get('/api/posts/test-post');
    expect(res.status).toBe(200);
    expect(res.body.post.title).toBe('测试文章');
  });

  test('should filter published posts by category', async () => {
    const res = await request(app).get('/api/posts?category=tech');
    expect(res.status).toBe(200);
    const slugs = res.body.posts.map(p => p.slug);
    expect(slugs).toContain('test-post');
  });

  test('should not return posts for non-existent category', async () => {
    const res = await request(app).get('/api/posts?category=nonexistent');
    expect(res.status).toBe(200);
    expect(res.body.posts.length).toBe(0);
  });

  test('should unpublish (unpublished status) the post', async () => {
    const res = await request(app)
      .put(`/api/posts/${testPostId}/status`)
      .set('Authorization', `Bearer ${authToken}`)
      .send({ status: 'unpublished' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  test('unpublished post should NOT appear in public API', async () => {
    const res = await request(app).get('/api/posts');
    expect(res.status).toBe(200);
    const slugs = res.body.posts.map(p => p.slug);
    expect(slugs).not.toContain('test-post');
  });

  test('unpublished post detail should return 404', async () => {
    const res = await request(app).get('/api/posts/test-post');
    expect(res.status).toBe(404);
  });

  test('should re-publish the post', async () => {
    const res = await request(app)
      .put(`/api/posts/${testPostId}/status`)
      .set('Authorization', `Bearer ${authToken}`)
      .send({ status: 'published' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    // Verify it's visible again
    const pubRes = await request(app).get('/api/posts');
    const slugs = pubRes.body.posts.map(p => p.slug);
    expect(slugs).toContain('test-post');
  });
});

// ─── Like & Comment Tests (with Rate Limiting) ──────────────────────────────

describe('Likes & Comments with Rate Limiting', () => {
  beforeAll(() => {
    resetRateLimitStore();
  });

  test('should like a post (1st time)', async () => {
    const res = await request(app)
      .post(`/api/posts/${testPostId}/like`)
      .set('x-fingerprint', 'test-fp-1');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.likes).toBeGreaterThanOrEqual(1);
  });

  test('should like a post (2nd time)', async () => {
    const res = await request(app)
      .post(`/api/posts/${testPostId}/like`)
      .set('x-fingerprint', 'test-fp-1');
    expect(res.status).toBe(200);
  });

  test('should like a post (3rd time)', async () => {
    const res = await request(app)
      .post(`/api/posts/${testPostId}/like`)
      .set('x-fingerprint', 'test-fp-1');
    expect(res.status).toBe(200);
  });

  test('should reject 4th like within 60s with 429', async () => {
    const res = await request(app)
      .post(`/api/posts/${testPostId}/like`)
      .set('x-fingerprint', 'test-fp-1');
    expect(res.status).toBe(429);
    expect(res.body.ok).toBe(false);
    expect(res.body.retryAfter).toBeDefined();
  });

  test('should allow like from different fingerprint', async () => {
    const res = await request(app)
      .post(`/api/posts/${testPostId}/like`)
      .set('x-fingerprint', 'test-fp-2');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  test('should submit a comment (1st)', async () => {
    const res = await request(app)
      .post(`/api/posts/${testPostId}/comments`)
      .set('x-fingerprint', 'test-fp-comment')
      .send({ author_name: '读者A', content: '很棒的文章！' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.comment_id).toBeDefined();
  });

  test('should submit a comment (2nd)', async () => {
    const res = await request(app)
      .post(`/api/posts/${testPostId}/comments`)
      .set('x-fingerprint', 'test-fp-comment')
      .send({ author_name: '读者B', content: '学到了很多' });
    expect(res.status).toBe(200);
  });

  test('should submit a comment (3rd)', async () => {
    const res = await request(app)
      .post(`/api/posts/${testPostId}/comments`)
      .set('x-fingerprint', 'test-fp-comment')
      .send({ author_name: '读者C', content: '期待下一篇' });
    expect(res.status).toBe(200);
  });

  test('should reject 4th comment within 60s with 429', async () => {
    const res = await request(app)
      .post(`/api/posts/${testPostId}/comments`)
      .set('x-fingerprint', 'test-fp-comment')
      .send({ author_name: '读者D', content: ' too many comments' });
    expect(res.status).toBe(429);
  });

  test('should not show pending comments in public API', async () => {
    const res = await request(app).get(`/api/posts/${testPostId}/comments`);
    expect(res.status).toBe(200);
    // Comments are pending by default, should not appear in approved list
    expect(res.body.comments.length).toBe(0);
  });

  test('should approve a comment and then it appears', async () => {
    // Get comments from admin endpoint
    const adminComments = await request(app)
      .get('/api/comments')
      .set('Authorization', `Bearer ${authToken}`);
    expect(adminComments.body.ok).toBe(true);
    expect(adminComments.body.comments.length).toBeGreaterThan(0);

    const commentId = adminComments.body.comments[0].id;
    const res = await request(app)
      .put(`/api/comments/${commentId}/status`)
      .set('Authorization', `Bearer ${authToken}`)
      .send({ status: 'approved' });
    expect(res.status).toBe(200);

    // Now check public endpoint
    const pubRes = await request(app).get(`/api/posts/${testPostId}/comments`);
    expect(pubRes.body.comments.length).toBeGreaterThanOrEqual(1);
  });
});

// ─── Post Detail Page Tests ─────────────────────────────────────────────────

describe('Post Detail Page', () => {
  test('should return 404 for non-existent slug', async () => {
    const res = await request(app).get('/posts/non-existent-slug');
    expect(res.status).toBe(404);
  });

  test('should render published post detail page', async () => {
    const res = await request(app).get('/posts/test-post');
    expect(res.status).toBe(200);
    expect(res.text).toContain('测试文章');
  });

  test('should not render draft post detail page', async () => {
    // Create a draft
    const createRes = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        title: '纯草稿',
        slug: 'pure-draft',
        content: '草稿内容',
        status: 'draft'
      });
    expect(createRes.body.ok).toBe(true);

    const res = await request(app).get('/posts/pure-draft');
    expect(res.status).toBe(404);
  });
});

// ─── Admin Page Access Tests ────────────────────────────────────────────────

describe('Admin Page Access', () => {
  test('should redirect unauthenticated user to /login', async () => {
    const res = await request(app).get('/admin');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/login');
  });

  test('should allow authenticated user to access /admin', async () => {
    // First login to get cookie
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' });
    const cookies = loginRes.headers['set-cookie'];
    expect(cookies).toBeTruthy();
    // set-cookie can be array or string
    const cookieStr = Array.isArray(cookies) ? cookies[0] : cookies;

    const res = await request(app)
      .get('/admin')
      .set('Cookie', cookieStr);
    expect(res.status).toBe(200);
    expect(res.text).toContain('创作与控制中心');
  });
});

// ─── Full Integration Flow Test ─────────────────────────────────────────────

describe('Full Integration Flow', () => {
  test('complete lifecycle: login → create draft → publish → view → like → comment → unpublish → invisible', async () => {
    resetRateLimitStore();
    const uniqueSuffix = Date.now();

    // 1. Login
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' });
    expect(loginRes.body.ok).toBe(true);
    const token = loginRes.body.token;

    // 2. Create category
    const catRes = await request(app)
      .post('/api/categories')
      .set('Authorization', 'Bearer ' + token)
      .send({ name: '集成测试', slug: 'integration-test-' + uniqueSuffix, description: '' });
    expect(catRes.body.ok).toBe(true);

    // 3. Create draft
    const draftRes = await request(app)
      .post('/api/posts')
      .set('Authorization', 'Bearer ' + token)
      .send({
        title: '集成测试文章',
        slug: 'integration-test-post-' + uniqueSuffix,
        content: '集成测试正文内容',
        summary: '集成测试摘要',
        tags: ['integration'],
        status: 'draft'
      });
    expect(draftRes.body.ok).toBe(true);
    const postId = draftRes.body.id;
    const slug = 'integration-test-post-' + uniqueSuffix;

    // 4. Verify draft not visible publicly
    const pubBefore = await request(app).get('/api/posts');
    expect(pubBefore.body.posts.map(p => p.slug)).not.toContain(slug);

    // 5. Publish
    const publishRes = await request(app)
      .put('/api/posts/' + postId + '/status')
      .set('Authorization', 'Bearer ' + token)
      .send({ status: 'published' });
    expect(publishRes.body.ok).toBe(true);

    // 6. Verify visible publicly
    const pubAfter = await request(app).get('/api/posts');
    expect(pubAfter.body.posts.map(p => p.slug)).toContain(slug);

    // 7. View detail
    const detailRes = await request(app).get('/api/posts/' + slug);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.post.title).toBe('集成测试文章');

    // 8. Like
    const likeRes = await request(app)
      .post('/api/posts/' + postId + '/like')
      .set('x-fingerprint', 'integration-fp');
    expect(likeRes.body.ok).toBe(true);

    // 9. Comment
    const commentRes = await request(app)
      .post('/api/posts/' + postId + '/comments')
      .set('x-fingerprint', 'integration-fp')
      .send({ author_name: '测试员', content: '集成测试留言' });
    expect(commentRes.body.ok).toBe(true);

    // 10. Unpublish
    const unpublishRes = await request(app)
      .put('/api/posts/' + postId + '/status')
      .set('Authorization', 'Bearer ' + token)
      .send({ status: 'unpublished' });
    expect(unpublishRes.body.ok).toBe(true);

    // 11. Verify not visible after unpublish
    const pubFinal = await request(app).get('/api/posts');
    expect(pubFinal.body.posts.map(p => p.slug)).not.toContain(slug);

    const detailFinal = await request(app).get('/api/posts/' + slug);
    expect(detailFinal.status).toBe(404);

    // Cleanup
    await request(app)
      .delete('/api/posts/' + postId)
      .set('Authorization', 'Bearer ' + token);
  });
});
