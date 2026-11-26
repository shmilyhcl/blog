// Rate limiter based on browser fingerprint + IP
// Sliding window: 3 actions per 60 seconds

const WINDOW_MS = 60 * 1000; // 60 seconds
const MAX_ACTIONS = 3;

// In-memory store: Map<key, number[]>
const store = new Map();

function getClientKey(req) {
  const fingerprint = req.headers['x-fingerprint'] || req.headers['user-agent'] || 'unknown';
  const ip = req.ip || req.connection?.remoteAddress || '127.0.0.1';
  return `${fingerprint}:${ip}`;
}

function cleanup(key) {
  const now = Date.now();
  const timestamps = store.get(key) || [];
  const valid = timestamps.filter(t => now - t < WINDOW_MS);
  if (valid.length === 0) {
    store.delete(key);
  } else {
    store.set(key, valid);
  }
  return valid;
}

function rateLimitAction(actionType) {
  return (req, res, next) => {
    const key = `${actionType}:${getClientKey(req)}`;
    const valid = cleanup(key);

    if (valid.length >= MAX_ACTIONS) {
      const retryAfter = Math.ceil((WINDOW_MS - (Date.now() - valid[0])) / 1000);
      res.setHeader('Retry-After', retryAfter);
      return res.status(429).json({
        ok: false,
        error: '操作过于频繁，请稍后再试',
        retryAfter
      });
    }

    valid.push(Date.now());
    store.set(key, valid);
    next();
  };
}

// For testing: reset the store
function resetRateLimitStore() {
  store.clear();
}

module.exports = {
  rateLimitAction,
  resetRateLimitStore,
  getClientKey,
  WINDOW_MS,
  MAX_ACTIONS
};
