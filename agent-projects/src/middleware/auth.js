const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'blog-jwt-secret-change-in-production';
const JWT_EXPIRES_IN = '24h';

function generateToken(payload) {
  return jwt.sign(
    Object.assign({}, payload, { jti: crypto.randomBytes(8).toString('hex') }),
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
}

function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (err) {
    return null;
  }
}

// Middleware for /api/admin/* routes
function requireJwtAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  let token = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  }

  // Also check cookie as fallback
  if (!token) {
    const cookies = parseCookies(req);
    token = cookies.blog_session;
  }

  if (!token) {
    return res.status(401).json({ ok: false, error: '未授权，请先登录' });
  }

  const decoded = verifyToken(token);
  if (!decoded) {
    return res.status(401).json({ ok: false, error: '令牌无效或已过期' });
  }

  req.user = decoded;
  next();
}

// For page routes - check if user is authenticated
function checkAuth(req) {
  const cookies = parseCookies(req);
  const token = cookies.blog_session;
  if (!token) return false;
  const decoded = verifyToken(token);
  return !!decoded;
}

// For page routes - require auth middleware
function requirePageAuth(req, res, next) {
  if (checkAuth(req)) return next();
  res.redirect('/login');
}

function parseCookies(req) {
  const list = {};
  const rc = req.headers.cookie;
  if (rc) {
    rc.split(';').forEach(cookie => {
      const parts = cookie.split('=');
      list[parts.shift().trim()] = decodeURI(parts.join('='));
    });
  }
  return list;
}

module.exports = {
  generateToken,
  verifyToken,
  requireJwtAuth,
  requirePageAuth,
  checkAuth,
  parseCookies,
  JWT_SECRET
};
