import { describe, it, expect, beforeEach } from 'vitest';
import {
  timingSafeEqualStr,
  createSessionToken,
  verifySessionToken,
  parseCookie,
  checkLoginRateLimit,
  recordLoginFailure,
  resetLoginFailures,
  resetAllLoginRateLimits,
  isRequestAuthenticated,
  SESSION_COOKIE_NAME,
} from './authService';

describe('authService', () => {
  beforeEach(() => {
    resetAllLoginRateLimits();
    delete process.env.AUTH_TOKEN;
  });

  it('compares secrets in constant time', () => {
    expect(timingSafeEqualStr('my-secret-123', 'my-secret-123')).toBe(true);
    expect(timingSafeEqualStr('my-secret-123', 'my-secret-124')).toBe(false);
    expect(timingSafeEqualStr('short', 'much-longer-secret')).toBe(false);
  });

  it('creates and verifies signed session tokens, rejecting tampered or rotated secrets', () => {
    const { token, maxAgeSec } = createSessionToken('super-secret', 7);
    expect(maxAgeSec).toBe(7 * 86400);
    expect(verifySessionToken(token, 'super-secret')).toBe(true);
    // Tampered signature
    expect(verifySessionToken(token.slice(0, -2) + '00', 'super-secret')).toBe(false);
    // Rotated AUTH_TOKEN invalidates all old sessions immediately
    expect(verifySessionToken(token, 'new-rotated-secret')).toBe(false);
    // Expired token
    expect(verifySessionToken('1000000000.' + 'a'.repeat(64), 'super-secret')).toBe(false);
  });

  it('parses cookies cleanly from header', () => {
    expect(parseCookie(`foo=1; ${SESSION_COOKIE_NAME}=abc.123; bar=2`, SESSION_COOKIE_NAME)).toBe('abc.123');
    expect(parseCookie('foo=1', SESSION_COOKIE_NAME)).toBeNull();
  });

  it('enforces brute-force login rate limit per IP and resets on success', () => {
    for (let i = 0; i < 10; i++) {
      expect(checkLoginRateLimit('1.2.3.4').allowed).toBe(true);
      recordLoginFailure('1.2.3.4');
    }
    const blocked = checkLoginRateLimit('1.2.3.4');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    // Other IP is unaffected
    expect(checkLoginRateLimit('5.6.7.8').allowed).toBe(true);
    // Reset on successful login
    resetLoginFailures('1.2.3.4');
    expect(checkLoginRateLimit('1.2.3.4').allowed).toBe(true);
  });

  it('authenticates requests via cookie, Bearer header, or query token when AUTH_TOKEN is set', () => {
    // Disabled when AUTH_TOKEN is empty
    expect(isRequestAuthenticated({ headers: {}, query: {} } as any)).toBe(true);

    process.env.AUTH_TOKEN = 'prod-token-xyz';
    expect(isRequestAuthenticated({ headers: {}, query: {} } as any)).toBe(false);
    expect(isRequestAuthenticated({ headers: { authorization: 'Bearer wrong' }, query: {} } as any)).toBe(false);
    expect(isRequestAuthenticated({ headers: { authorization: 'Bearer prod-token-xyz' }, query: {} } as any)).toBe(true);
    expect(isRequestAuthenticated({ headers: {}, query: { token: 'prod-token-xyz' } } as any)).toBe(true);

    const { token } = createSessionToken('prod-token-xyz', 7);
    expect(isRequestAuthenticated({ headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` }, query: {} } as any)).toBe(true);
  });
});
