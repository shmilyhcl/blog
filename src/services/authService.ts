/**
 * Single-user public-access authentication service.
 *
 * Powered by ONE single config variable: `AUTH_TOKEN` (in `.env.local` or env).
 * - When `AUTH_TOKEN` is unset/empty: auth is disabled (local-only mode).
 * - When `AUTH_TOKEN` is set:
 *   1. Browser sessions use a signed `HttpOnly; SameSite=Lax` cookie (`dao_session`),
 *      derived via HMAC-SHA256 from `AUTH_TOKEN` (rotating `AUTH_TOKEN` instantly
 *      revokes all existing sessions; works seamlessly with fetch + EventSource SSE).
 *   2. CLI / webhook / internal callers may pass `Authorization: Bearer <AUTH_TOKEN>`
 *      (or legacy `?token=<AUTH_TOKEN>`).
 *   3. Login endpoint enforces constant-time comparison + per-IP brute-force rate limit.
 */
import crypto from 'crypto';
import type { Request } from 'express';

export const SESSION_COOKIE_NAME = 'dao_session';
const DEFAULT_SESSION_TTL_DAYS = 7;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const LOGIN_MAX_FAILURES = 10;

// Per-IP failed login timestamps (sliding window)
const failedLoginAttempts = new Map<string, number[]>();

export function getConfiguredAuthToken(): string {
  return (process.env.AUTH_TOKEN || '').trim();
}

export function isAuthEnabled(): boolean {
  return getConfiguredAuthToken().length > 0;
}

/**
 * Constant-time string comparison (hashes both inputs first so differing
 * lengths never leak timing information).
 */
export function timingSafeEqualStr(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** Parse a single named cookie from the raw Cookie header. */
export function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

/** Create a signed session token: `<expUnixSec>.<hmacSha256Hex>`. */
export function createSessionToken(secret: string, ttlDays = DEFAULT_SESSION_TTL_DAYS): { token: string; maxAgeSec: number } {
  const maxAgeSec = Math.max(3600, Math.round(ttlDays * 86400));
  const exp = Math.floor(Date.now() / 1000) + maxAgeSec;
  const payload = String(exp);
  const sig = crypto.createHmac('sha256', secret).update(`dao_session:${payload}`).digest('hex');
  return { token: `${payload}.${sig}`, maxAgeSec };
}

/** Verify a signed session token against the active AUTH_TOKEN secret. */
export function verifySessionToken(token: string | null | undefined, secret: string): boolean {
  if (!token || !secret) return false;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return false;
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!/^\d+$/.test(payload) || !/^[a-f0-9]{64}$/i.test(sig)) return false;

  const exp = Number(payload);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;

  const expected = crypto.createHmac('sha256', secret).update(`dao_session:${payload}`).digest('hex');
  return timingSafeEqualStr(sig.toLowerCase(), expected.toLowerCase());
}

/** Build a Set-Cookie header string for the session cookie. */
export function buildSessionCookieHeader(token: string, maxAgeSec: number, isHttps: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(isHttps: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

export function getClientIp(req: Request): string {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || req.ip || req.socket?.remoteAddress || 'unknown';
}

/** Check whether this IP is currently rate-limited for login attempts. */
export function checkLoginRateLimit(ip: string): { allowed: boolean; retryAfterSec?: number; remaining?: number } {
  const now = Date.now();
  const prev = (failedLoginAttempts.get(ip) || []).filter(ts => now - ts < LOGIN_WINDOW_MS);
  if (prev.length === 0) {
    failedLoginAttempts.delete(ip);
    return { allowed: true, remaining: LOGIN_MAX_FAILURES };
  }
  failedLoginAttempts.set(ip, prev);
  if (prev.length >= LOGIN_MAX_FAILURES) {
    const retryAfterSec = Math.max(1, Math.ceil((LOGIN_WINDOW_MS - (now - prev[0])) / 1000));
    return { allowed: false, retryAfterSec, remaining: 0 };
  }
  return { allowed: true, remaining: LOGIN_MAX_FAILURES - prev.length };
}

export function recordLoginFailure(ip: string): void {
  const now = Date.now();
  const prev = (failedLoginAttempts.get(ip) || []).filter(ts => now - ts < LOGIN_WINDOW_MS);
  prev.push(now);
  failedLoginAttempts.set(ip, prev);
}

export function resetLoginFailures(ip: string): void {
  failedLoginAttempts.delete(ip);
}

/** Reset all rate-limit state (for unit tests). */
export function resetAllLoginRateLimits(): void {
  failedLoginAttempts.clear();
}

/**
 * Determine whether an incoming HTTP request is authenticated.
 * Supports: HttpOnly signed session cookie, Authorization Bearer token, or ?token=.
 */
export function isRequestAuthenticated(req: Request): boolean {
  const secret = getConfiguredAuthToken();
  if (!secret) return true;

  // 1. HttpOnly signed session cookie (primary browser & SSE mechanism)
  const cookieToken = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME);
  if (verifySessionToken(cookieToken, secret)) return true;

  // 2. Authorization: Bearer <AUTH_TOKEN> (CLI / webhook / internal calls)
  const authHeader = req.headers.authorization || '';
  if (/^Bearer\s+/i.test(authHeader)) {
    const bearer = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (bearer && timingSafeEqualStr(bearer, secret)) return true;
  }

  // 3. Query fallback (?token=<AUTH_TOKEN>)
  const queryToken = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
  if (queryToken && timingSafeEqualStr(queryToken, secret)) return true;

  return false;
}
