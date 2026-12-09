const express = require('express');
const { rateLimitAction } = require('../middleware/rateLimit');

function createPublicRoutes(db) {
  const router = express.Router();

  // ─── Public Posts ────────────────────────────────────────────────────────
  router.get('/posts', (req, res) => {
    const { category, q, tag, page = 1, limit = 20 } = req.query;
    const offset = (Math.max(1, parseInt(page)) - 1) * parseInt(limit);

    let sql = `
      SELECT p.id, p.title, p.slug, p.summary, p.tags, p.likes, p.views,
             p.read_time, p.published_at, p.created_at,
             c.name as category_name, c.slug as category_slug
      FROM posts p
      LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.status = 'published'
    `;
    const params = [];

    if (category) {
      sql += ` AND (c.slug = ? OR c.name = ?)`;
      params.push(category, category);
    }
    if (q) {
      sql += ` AND (p.title LIKE ? OR p.summary LIKE ? OR p.content LIKE ?)`;
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (tag) {
      sql += ` AND p.tags LIKE ?`;
      params.push(`%${tag}%`);
    }

    // Count total for pagination
    const whereClause = sql.substring(sql.indexOf('WHERE'));
    const countSql = 'SELECT COUNT(*) as total FROM posts p LEFT JOIN categories c ON p.category_id = c.id ' + whereClause;
    const countRow = db.prepare(countSql).get(...params);
    const total = countRow ? countRow.total : 0;

    sql += ` ORDER BY p.published_at DESC, p.created_at DESC LIMIT ? OFFSET ?`;
    params.push(parseInt(limit), offset);

    const posts = db.prepare(sql).all(...params);

    // Parse tags JSON for each post
    const parsed = posts.map(p => {
      let tags = [];
      try { tags = JSON.parse(p.tags || '[]'); } catch {}
      return { ...p, tags };
    });

    res.json({
      ok: true,
      posts: parsed,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        totalPages: Math.ceil(total / parseInt(limit))
      }
    });
  });

  // Single post by slug
  router.get('/posts/:slug', (req, res) => {
    const post = db.prepare(`
      SELECT p.*, c.name as category_name, c.slug as category_slug
      FROM posts p
      LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.slug = ? AND p.status = 'published'
    `).get(req.params.slug);

    if (!post) {
      return res.status(404).json({ ok: false, error: '文章不存在或未发布' });
    }

    // Increment views
    db.prepare('UPDATE posts SET views = views + 1 WHERE id = ?').run(post.id);

    let tags = [];
    try { tags = JSON.parse(post.tags || '[]'); } catch {}

    // Get approved comments
    const comments = db.prepare(`
      SELECT id, author_name, content, created_at FROM comments
      WHERE post_id = ? AND status = 'approved'
      ORDER BY created_at ASC
    `).all(post.id);

    res.json({
      ok: true,
      post: { ...post, tags, views: post.views + 1, comments }
    });
  });

  // ─── Public Categories ───────────────────────────────────────────────────
  router.get('/categories', (req, res) => {
    const categories = db.prepare(`
      SELECT c.id, c.name, c.slug, c.description,
             COUNT(CASE WHEN p.status = 'published' THEN 1 END) as post_count
      FROM categories c
      LEFT JOIN posts p ON c.id = p.category_id
      GROUP BY c.id
      ORDER BY c.id ASC
    `).all();

    res.json({ ok: true, categories });
  });

  // ─── Like a Post (rate limited, transactional) ────────────────────────────
  router.post('/posts/:id/like', rateLimitAction('like'), (req, res) => {
    const postId = parseInt(req.params.id);
    const post = db.prepare("SELECT id FROM posts WHERE id = ? AND status = 'published'").get(postId);
    if (!post) {
      return res.status(404).json({ ok: false, error: '文章不存在或未发布' });
    }

    const fingerprint = req.headers['x-fingerprint'] || req.headers['user-agent'] || 'unknown';
    const ip = req.ip || req.connection?.remoteAddress || '127.0.0.1';

    // Use transaction for atomicity: INSERT like + UPDATE count must be all-or-nothing
    const likeTransaction = db.transaction((pId, fp, ipAddr) => {
      try {
        db.prepare('INSERT INTO likes (post_id, fingerprint, ip) VALUES (?, ?, ?)').run(pId, fp, ipAddr);
        db.prepare('UPDATE posts SET likes = likes + 1 WHERE id = ?').run(pId);
        return { ok: true, isDuplicate: false };
      } catch (e) {
        if (e.message.includes('UNIQUE')) {
          // Same fingerprint already liked — return current count without incrementing
          return { ok: true, isDuplicate: true };
        }
        throw e;
      }
    });

    try {
      const result = likeTransaction(postId, fingerprint, ip);
      const updated = db.prepare('SELECT likes FROM posts WHERE id = ?').get(postId);

      if (result.isDuplicate) {
        return res.json({ ok: true, likes: updated.likes, duplicate: true });
      }
      res.json({ ok: true, likes: updated.likes });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ─── Comment on a Post (rate limited) ────────────────────────────────────
  router.post('/posts/:id/comments', rateLimitAction('comment'), (req, res) => {
    const postId = parseInt(req.params.id);
    const post = db.prepare("SELECT id FROM posts WHERE id = ? AND status = 'published'").get(postId);
    if (!post) {
      return res.status(404).json({ ok: false, error: '文章不存在或未发布' });
    }

    const { author_name, content } = req.body;
    if (!content || !content.trim()) {
      return res.status(400).json({ ok: false, error: '评论内容不能为空' });
    }

    const fingerprint = req.headers['x-fingerprint'] || req.headers['user-agent'] || 'unknown';
    const ip = req.ip || req.connection?.remoteAddress || '127.0.0.1';

    try {
      const insertComment = db.transaction((pId, fp, ipAddr, author, body) => {
        return db.prepare(`
          INSERT INTO comments (post_id, fingerprint, ip, author_name, content)
          VALUES (?, ?, ?, ?, ?)
        `).run(pId, fp, ipAddr, author, body);
      });

      const result = insertComment(postId, fingerprint, ip, author_name || '匿名', content.trim());
      res.json({ ok: true, comment_id: result.lastInsertRowid });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // Get comments for a post (public, approved only)
  router.get('/posts/:id/comments', (req, res) => {
    const postId = parseInt(req.params.id);
    const comments = db.prepare(`
      SELECT id, author_name, content, created_at FROM comments
      WHERE post_id = ? AND status = 'approved'
      ORDER BY created_at ASC
    `).all(postId);

    res.json({ ok: true, comments });
  });

  return router;
}

module.exports = createPublicRoutes;
