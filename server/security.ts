import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { NextFunction, Request, Response } from 'express';
import type { AuthUser, UserRole } from '../src/shared/types.ts';

const IN_MEMORY_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
export const SESSION_COOKIE_NAME = 'rs_session';
export const DEFAULT_SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours
export const REMEMBER_ME_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

function getBcryptCost(): number {
  return process.env.NODE_ENV === 'test' || process.env.VITEST ? 8 : 12;
}

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : IN_MEMORY_SESSION_SECRET;
}

/**
 * Hashes passwords using bcrypt (cost 12 in production/dev).
 */
export function hashPassword(password: string): string {
  return bcrypt.hashSync(password, getBcryptCost());
}

/**
 * Verifies both bcrypt ($2a$/$2b$/$2y$) and legacy salted scrypt hashes so existing
 * user records remain valid without forcing password resets.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || typeof storedHash !== 'string') return false;
  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$')) {
    try {
      return bcrypt.compareSync(password, storedHash);
    } catch {
      return false;
    }
  }
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Returns true if an account still stores a legacy scrypt hash and should be
 * transparently upgraded to bcrypt after a successful sign-in.
 */
export function needsPasswordRehash(storedHash: string): boolean {
  return !(
    storedHash.startsWith('$2a$') ||
    storedHash.startsWith('$2b$') ||
    storedHash.startsWith('$2y$')
  );
}

export function generateVerificationCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function hashVerificationCode(code: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.createHmac('sha256', salt).update(code.trim()).digest('hex');
  return `${salt}:${digest}`;
}

export function verifyVerificationCode(code: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;
  const derived = crypto.createHmac('sha256', salt).update(code.trim()).digest();
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Generates a cryptographically secure 256-bit (64 hex chars) password reset token.
 */
export function generateResetToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Returns a SHA-256 hex digest of a raw password reset token for safe DB storage.
 */
export function hashResetToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

export function isHttpsRequest(req: Request): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return Boolean(req.secure || forwardedProto === 'https');
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

/**
 * Sets an HttpOnly session cookie compatible with both HTTPS iframe previews
 * (SameSite=None; Secure; Partitioned) and local HTTP localhost development.
 */
export function setSessionCookie(
  req: Request,
  res: Response,
  token: string,
  ttlMs: number = DEFAULT_SESSION_TTL_MS
): void {
  const maxAgeSec = Math.max(60, Math.floor(ttlMs / 1000));
  const https = isHttpsRequest(req) || process.env.NODE_ENV === 'production';
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
  ];
  if (https) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const https = isHttpsRequest(req) || process.env.NODE_ENV === 'production';
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
  ];
  if (https) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.append('Set-Cookie', parts.join('; '));
}

function passesCsrfCheck(req: Request): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') return true;
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      return originHost.toLowerCase() === host.toLowerCase();
    } catch {
      return false;
    }
  }
  return false;
}

export function createSessionToken(
  sqlite: DatabaseSync,
  userId: number,
  meta?: { userAgent?: string; ipAddress?: string; rememberMe?: boolean }
): {
  token: string;
  expiresAt: string;
  ttlMs: number;
} {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const signature = crypto
    .createHmac('sha256', getSessionSecret())
    .update(rawToken)
    .digest('hex');
  const token = `${rawToken}.${signature}`;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const ttlMs = meta?.rememberMe ? REMEMBER_ME_SESSION_TTL_MS : DEFAULT_SESSION_TTL_MS;
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const userAgent = (meta?.userAgent ?? '').slice(0, 240);
  const ipAddress = (meta?.ipAddress ?? '').slice(0, 80);

  sqlite
    .prepare(
      `INSERT INTO sessions (token_hash, user_id, user_agent, ip_address, last_active_at, expires_at)
       VALUES (?, ?, ?, ?, datetime('now'), ?)`
    )
    .run(tokenHash, userId, userAgent, ipAddress, expiresAt);

  return { token, expiresAt, ttlMs };
}

export function verifySessionTokenFormat(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [rawToken, signature] = parts;
  if (!rawToken || !signature) return false;
  if (!/^[0-9a-f]{64}$/i.test(rawToken) || !/^[0-9a-f]{64}$/i.test(signature)) {
    return false;
  }
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(rawToken)
    .digest('hex');
  const a = Buffer.from(signature, 'hex');
  const b = Buffer.from(expectedSig, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function loadAuthUserById(sqlite: DatabaseSync, userId: number): AuthUser | null {
  const row = sqlite
    .prepare(
      `SELECT id, email, full_name, role, is_active, email_verified, email_verified_at,
              approval_status, approved_at, must_change_password, can_view_consolidated, profile_picture, created_at
       FROM users WHERE id = ?`
    )
    .get(userId) as
    | {
        id: number;
        email: string;
        full_name: string;
        role: UserRole;
        is_active: number;
        email_verified: number;
        email_verified_at: string | null;
        approval_status: 'PENDING' | 'APPROVED' | 'REJECTED';
        approved_at: string | null;
        must_change_password: number;
        can_view_consolidated: number;
        profile_picture: string | null;
        created_at: string;
      }
    | undefined;

  if (!row || row.is_active !== 1) return null;

  const branchRows = sqlite
    .prepare('SELECT branch_id FROM user_branches WHERE user_id = ?')
    .all(row.id) as { branch_id: number }[];

  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    isActive: row.is_active === 1,
    emailVerified: row.email_verified === 1,
    emailVerifiedAt: row.email_verified_at,
    approvalStatus: row.approval_status || 'APPROVED',
    approvedAt: row.approved_at,
    mustChangePassword: row.must_change_password === 1,
    canViewConsolidated: row.can_view_consolidated === 1,
    profilePictureUrl: row.profile_picture || null,
    branchIds: branchRows.map((b) => b.branch_id),
    createdAt: row.created_at,
  };
}

export interface AuthedRequest extends Request {
  authUser?: AuthUser;
  authToken?: string;
}

export function createAuthMiddleware(sqlite: DatabaseSync) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    let token = '';
    let viaCookie = false;

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice('Bearer '.length).trim();
    } else {
      const cookies = parseCookieHeader(req.headers.cookie);
      if (cookies[SESSION_COOKIE_NAME]) {
        token = cookies[SESSION_COOKIE_NAME].trim();
        viaCookie = true;
      }
    }

    if (!token) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    if (viaCookie && !passesCsrfCheck(req)) {
      return res.status(403).json({ error: 'CSRF validation failed.' });
    }

    if (!verifySessionTokenFormat(token)) {
      return res.status(401).json({ error: 'Invalid session token.' });
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const sessionRow = sqlite
      .prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?')
      .get(tokenHash) as { user_id: number; expires_at: string } | undefined;

    if (!sessionRow) {
      return res.status(401).json({ error: 'Session expired or revoked.' });
    }

    if (new Date(sessionRow.expires_at).getTime() <= Date.now()) {
      sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }

    const user = loadAuthUserById(sqlite, sessionRow.user_id);
    if (!user) {
      return res.status(401).json({ error: 'User account is inactive or missing.' });
    }

    sqlite
      .prepare(`UPDATE sessions SET last_active_at = datetime('now') WHERE token_hash = ?`)
      .run(tokenHash);

    req.authUser = user;
    req.authToken = token;
    next();
  };
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.authUser) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!roles.includes(req.authUser.role)) {
      return res.status(403).json({
        error: `Access denied. Required role: ${roles.join(' or ')}.`,
      });
    }
    next();
  };
}

export function userCanAccessBranch(user: AuthUser, branchId: number): boolean {
  if (user.role === 'OWNER') return true;
  return user.branchIds.includes(branchId);
}

export function assertBranchAccess(user: AuthUser, branchId: number): void {
  if (!userCanAccessBranch(user, branchId)) {
    const err = new Error('Access denied: you are not assigned to this branch.');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }
}

export function writeAuditLog(
  sqlite: DatabaseSync,
  params: {
    userId: number | null;
    branchId: number | null;
    action: string;
    entityType: string;
    entityId?: string | number | null;
    details: string;
  }
): void {
  sqlite
    .prepare(
      `INSERT INTO audit_logs (user_id, branch_id, action, entity_type, entity_id, details)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.userId,
      params.branchId,
      params.action,
      params.entityType,
      params.entityId !== undefined && params.entityId !== null ? String(params.entityId) : null,
      params.details
    );
}

export function createSmartNotification(
  sqlite: DatabaseSync,
  params: {
    branchId: number | null;
    severity: 'INFO' | 'WARNING' | 'CRITICAL';
    category: string;
    dedupKey?: string;
    title: string;
    message: string;
  }
): void {
  // Prevent spammy duplicate unread notifications within 30 minutes
  if (params.dedupKey) {
    const existing = sqlite
      .prepare(
        `SELECT id FROM notifications
         WHERE dedup_key = ? AND is_read = 0
         AND created_at >= datetime('now', '-30 minutes')`
      )
      .get(params.dedupKey) as { id: number } | undefined;
    if (existing) return;
  }

  sqlite
    .prepare(
      `INSERT INTO notifications (branch_id, severity, category, dedup_key, title, message)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.branchId,
      params.severity,
      params.category,
      params.dedupKey ?? null,
      params.title,
      params.message
    );
}

export function sanitizeOriginProto(rawProto: unknown, isSecureFallback: boolean): 'http' | 'https' {
  if (typeof rawProto === 'string') {
    const first = rawProto.split(',')[0].trim().toLowerCase();
    if (first === 'https' || first === 'http') return first;
  }
  return isSecureFallback ? 'https' : 'http';
}

export function sanitizeOriginHost(rawHost: unknown, fallback = 'localhost:3000'): string {
  if (typeof rawHost === 'string') {
    const first = rawHost.split(',')[0].trim();
    const isValidHostname = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::\d{1,5})?$/i.test(first);
    const isValidIpv6 = /^\[[0-9a-f:]+\](?::\d{1,5})?$/i.test(first);
    if (first.length > 0 && first.length <= 255 && (isValidHostname || isValidIpv6)) {
      return first;
    }
  }
  return fallback;
}

/**
 * Safely resolves the public application origin for password-reset and verification links,
 * preferring configured APP_URL and strictly validating proxy headers against host injection.
 */
export function buildSafeAppOrigin(req: Request, configuredAppUrl?: string): string {
  const configured = (configuredAppUrl ?? process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  if (configured && !configured.includes('yourbusiness')) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      // Ignore malformed APP_URL and fall back to validated request headers
    }
  }
  const proto = sanitizeOriginProto(req.headers['x-forwarded-proto'], Boolean(req.secure));
  const host = sanitizeOriginHost(req.headers['x-forwarded-host'] || req.get('host'));
  return `${proto}://${host}`;
}

/**
 * Deletes expired rows from sessions, verification codes, and password reset codes.
 */
export function pruneExpiredSessions(sqlite: DatabaseSync): {
  sessionsRemoved: number;
  verificationCodesRemoved: number;
  resetCodesRemoved: number;
} {
  const nowIso = new Date().toISOString();
  const s = sqlite.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
  const v = sqlite
    .prepare('DELETE FROM email_verification_codes WHERE expires_at <= ? AND used_at IS NULL')
    .run(nowIso);
  const r = sqlite
    .prepare('DELETE FROM password_reset_codes WHERE expires_at <= ? AND used_at IS NULL')
    .run(nowIso);
  return {
    sessionsRemoved: Number(s.changes ?? 0),
    verificationCodesRemoved: Number(v.changes ?? 0),
    resetCodesRemoved: Number(r.changes ?? 0),
  };
}

export function createRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  const MAX_TRACKED_KEYS = 5000;

  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.ip || 'local'}:${req.path}`;
    const now = Date.now();
    const windowStart = now - windowMs;

    if (hits.size > MAX_TRACKED_KEYS) {
      for (const [trackedKey, timestamps] of hits.entries()) {
        const active = timestamps.filter((t) => t > windowStart);
        if (active.length === 0) {
          hits.delete(trackedKey);
        } else {
          hits.set(trackedKey, active);
        }
      }
      if (hits.size > MAX_TRACKED_KEYS) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey !== undefined) hits.delete(oldestKey);
      }
    }

    const recent = (hits.get(key) ?? []).filter((t) => t > windowStart);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    if (recent.length >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }
    recent.push(now);
    hits.set(key, recent);
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxRequests - recent.length)));
    next();
  };
}

/**
 * SQLite-backed sliding-window rate limiter so auth/security limits survive server restarts.
 * Automatically prunes expired window entries to stay bounded.
 */
export function createPersistentRateLimiter(
  sqlite: DatabaseSync,
  bucket: string,
  maxRequests: number,
  windowMs: number
) {
  let requestCounter = 0;

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = String(req.ip || 'local').slice(0, 80);
    const routePath = String(req.path || '/').slice(0, 120);
    const bucketKey = `${bucket}:${ip}:${routePath}`;
    const now = Date.now();
    const windowStart = now - windowMs;

    try {
      requestCounter += 1;
      if (requestCounter % 50 === 0) {
        sqlite.prepare('DELETE FROM rate_limit_hits WHERE created_at_ms <= ?').run(windowStart);
      } else {
        sqlite
          .prepare('DELETE FROM rate_limit_hits WHERE bucket_key = ? AND created_at_ms <= ?')
          .run(bucketKey, windowStart);
      }

      const stats = sqlite
        .prepare(
          `SELECT COUNT(*) AS cnt, MIN(created_at_ms) AS oldest
           FROM rate_limit_hits
           WHERE bucket_key = ? AND created_at_ms > ?`
        )
        .get(bucketKey, windowStart) as unknown as { cnt: number; oldest: number | null };

      const count = Number(stats?.cnt ?? 0);
      res.setHeader('X-RateLimit-Limit', String(maxRequests));

      if (count >= maxRequests) {
        const oldest = Number(stats?.oldest ?? now);
        const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
        res.setHeader('X-RateLimit-Remaining', '0');
        res.setHeader('Retry-After', String(retryAfterSec));
        return res.status(429).json({ error: 'Too many requests. Please slow down.' });
      }

      sqlite
        .prepare('INSERT INTO rate_limit_hits (bucket_key, created_at_ms) VALUES (?, ?)')
        .run(bucketKey, now);

      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, maxRequests - count - 1)));
      next();
    } catch {
      // Fail open rather than locking out users if rate_limit_hits is transiently unavailable
      next();
    }
  };
}
