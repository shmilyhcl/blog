const express = require('express');
const { requireJwtAuth, generateToken } = require('../middleware/auth');
const crypto = require('crypto');

function createAdminRoutes(db) {
  const router = express.Router();

  // ─── Auth ───────────────────────────────────────────────────────────────
  // Login (public but returns JWT)
  router.post('/auth/login', (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ ok: false, error: '用户名和密码不能为空' });
    }

    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user) {
      return res.status(401).json({ ok: false, error: '账号或密码不正确' });
    }

    // Verify password
    const [salt, hash] = user.password_hash.split(':');
    const testHash = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha256').toString('hex');

    if (hash !== testHash) {
      return res.status(401).json({ ok: false, error: '账号或密码不正确' });
    }

    const token = generateToken({ id: user.id, username: user.username, role: 'admin' });

    // Use transaction for atomicity: delete old session + insert new session
    const sessionTransaction = db.transaction((tk, uname) => {
      db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(tk);
      db.prepare('INSERT INTO admin_sessions (token, username) VALUES (?, ?)').run(tk, uname);
    });

    try {
      sessionTransaction(token, username);
    } catch (e) {
      // Session insert may fail on unique constraint; non-critical, continue
      console.warn('[auth] Session storage warning:', e.message);
    }

    // Set cookie for page-based auth
    res.setHeader('Set-Cookie', `blog_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
    res.json({ ok: true, token, user: { id: user.id, username: user.username } });
  });

  // Logout
  router.post('/auth/logout', requireJwtAuth, (req, res) => {
    const authHeader = req.headers.authorization;
    let token = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7);
    }
    if (token) {
      db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(token);
    }
    res.setHeader('Set-Cookie', 'blog_session=; Path=/; HttpOnly; Max-Age=0');
    res.json({ ok: true });
  });

  // ─── Posts Management (all require JWT) ──────────────────────────────────
  router.post('/posts', requireJwtAuth, (req, res) => {
    const { title, slug, summary, content, category_id, tags, status } = req.body;
    if (!title || !slug || !content) {
      return res.status(400).json({ ok: false, error: '标题、Slug 和正文不能为空' });
    }

    try {
      const stmt = db.prepare(`
        INSERT INTO posts (title, slug, category_id, summary, content, tags, read_time, status, likes, views, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, datetime('now'), datetime('now'))
      `);
      const tagsJson = JSON.stringify(Array.isArray(tags) ? tags : []);
      const readTime = Math.max(1, Math.ceil(content.length / 300));
      const postStatus = ['draft', 'published', 'unpublished'].includes(status) ? status : 'draft';
      const result = stmt.run(title, slug, category_id || null, summary || '', content, tagsJson, readTime, postStatus);
      res.json({ ok: true, id: result.lastInsertRowid });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  router.put('/posts/:id', requireJwtAuth, (req, res) => {
    const { title, slug, summary, content, category_id, tags, status } = req.body;
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ ok: false, error: '文章不存在' });

    try {
      const tagsJson = JSON.stringify(Array.isArray(tags) ? tags : JSON.parse(post.tags || '[]'));
      const readTime = Math.max(1, Math.ceil((content || post.content).length / 300));
      db.prepare(`
        UPDATE posts SET title = ?, slug = ?, category_id = ?, summary = ?, content = ?,
          tags = ?, read_time = ?, status = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(
        title || post.title,
        slug || post.slug,
        category_id !== undefined ? (category_id || null) : post.category_id,
        summary !== undefined ? summary : post.summary,
        content || post.content,
        tagsJson,
        readTime,
        status || post.status,
        req.params.id
      );
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  router.put('/posts/:id/status', requireJwtAuth, (req, res) => {
    const { status } = req.body;
    if (!['published', 'draft', 'unpublished'].includes(status)) {
      return res.status(400).json({ ok: false, error: '非法状态值' });
    }
    try {
      const publishedAt = status === 'published' ? new Date().toISOString() : null;
      db.prepare("UPDATE posts SET status = ?, published_at = COALESCE(?, published_at), updated_at = datetime('now') WHERE id = ?")
        .run(status, publishedAt, req.params.id);
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  router.delete('/posts/:id', requireJwtAuth, (req, res) => {
    try {
      db.prepare('DELETE FROM posts WHERE id = ?').run(req.params.id);
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  // ─── Categories Management (all require JWT) ─────────────────────────────
  router.post('/categories', requireJwtAuth, (req, res) => {
    const { name, slug, description } = req.body;
    if (!name || !slug) {
      return res.status(400).json({ ok: false, error: '分类名称和 Slug 不能为空' });
    }
    try {
      db.prepare('INSERT INTO categories (name, slug, description) VALUES (?, ?, ?)').run(name, slug, description || '');
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  router.put('/categories/:id', requireJwtAuth, (req, res) => {
    const { name, slug, description } = req.body;
    const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
    if (!cat) return res.status(404).json({ ok: false, error: '分类不存在' });

    try {
      db.prepare('UPDATE categories SET name = ?, slug = ?, description = ? WHERE id = ?')
        .run(name || cat.name, slug || cat.slug, description !== undefined ? description : cat.description, req.params.id);
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  router.delete('/categories/:id', requireJwtAuth, (req, res) => {
    try {
      db.prepare('DELETE FROM categories WHERE id = ?').run(req.params.id);
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  // ─── Likes / Comments Management ─────────────────────────────────────────
  router.get('/likes', requireJwtAuth, (req, res) => {
    const likes = db.prepare(`
      SELECT l.*, p.title as post_title FROM likes l
      JOIN posts p ON l.post_id = p.id
      ORDER BY l.created_at DESC LIMIT 100
    `).all();
    res.json({ ok: true, likes });
  });

  router.get('/comments', requireJwtAuth, (req, res) => {
    const comments = db.prepare(`
      SELECT c.*, p.title as post_title FROM comments c
      JOIN posts p ON c.post_id = p.id
      ORDER BY c.created_at DESC LIMIT 100
    `).all();
    res.json({ ok: true, comments });
  });

  router.put('/comments/:id/status', requireJwtAuth, (req, res) => {
    const { status } = req.body;
    if (!['approved', 'rejected', 'pending'].includes(status)) {
      return res.status(400).json({ ok: false, error: '非法状态' });
    }
    try {
      db.prepare('UPDATE comments SET status = ? WHERE id = ?').run(status, req.params.id);
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  router.delete('/comments/:id', requireJwtAuth, (req, res) => {
    try {
      db.prepare('DELETE FROM comments WHERE id = ?').run(req.params.id);
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  });

  // Dashboard stats
  router.get('/stats', requireJwtAuth, (req, res) => {
    const totalPosts = db.prepare('SELECT COUNT(*) as c FROM posts').get().c;
    const published = db.prepare("SELECT COUNT(*) as c FROM posts WHERE status = 'published'").get().c;
    const drafts = db.prepare("SELECT COUNT(*) as c FROM posts WHERE status = 'draft'").get().c;
    const totalLikes = db.prepare('SELECT COALESCE(SUM(likes), 0) as c FROM posts').get().c;
    const totalComments = db.prepare('SELECT COUNT(*) as c FROM comments').get().c;
    const totalCategories = db.prepare('SELECT COUNT(*) as c FROM categories').get().c;

    res.json({
      ok: true,
      stats: { totalPosts, published, drafts, totalLikes, totalComments, totalCategories }
    });
  });

  // ─── Database Health & Backup (admin only) ─────────────────────────────────
  const { healthCheck, backup, getStats } = require('../db/init');

  router.get('/health', requireJwtAuth, (req, res) => {
    const result = healthCheck();
    const statusCode = result.ok ? 200 : 503;
    res.status(statusCode).json(result);
  });

  router.get('/db/stats', requireJwtAuth, (req, res) => {
    const stats = getStats();
    if (!stats) {
      return res.status(503).json({ ok: false, error: 'Database not available' });
    }
    res.json({ ok: true, stats });
  });

  router.post('/db/backup', requireJwtAuth, (req, res) => {
    const result = backup();
    if (!result.ok) {
      return res.status(500).json({ ok: false, error: result.error });
    }
    res.json({ ok: true, backup: result });
  });

  return router;
}

module.exports = createAdminRoutes;
