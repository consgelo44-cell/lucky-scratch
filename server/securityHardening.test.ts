import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { Request, Response } from 'express';
import { createServer } from '../server.ts';
import { openDatabase, restoreDatabaseSnapshot } from './db.ts';
import {
  buildSafeAppOrigin,
  createPersistentRateLimiter,
  createSessionToken,
  hashPassword,
  pruneExpiredSessions,
  sanitizeOriginHost,
  sanitizeOriginProto,
  SESSION_COOKIE_NAME,
} from './security.ts';

function createMockReq(headers: Record<string, string>, secure = false): Request {
  const lowerHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    lowerHeaders[k.toLowerCase()] = v;
  }
  return {
    headers: lowerHeaders,
    secure,
    ip: '127.0.0.1',
    path: '/auth/login',
    get(name: string) {
      return lowerHeaders[name.toLowerCase()];
    },
  } as unknown as Request;
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown = undefined;
  const res = {
    setHeader(name: string, val: string) {
      headers[name.toLowerCase()] = String(val);
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
    getHeaders: () => headers,
  };
}

async function startTestServer() {
  const { app, appDb } = await createServer({ dbPath: ':memory:' });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    sqlite: appDb.sqlite,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      appDb.sqlite.close();
    },
  };
}

test('Origin sanitization blocks spoofed host headers, CRLF, and non-http schemes', () => {
  assert.equal(sanitizeOriginProto('https, http', false), 'https');
  assert.equal(sanitizeOriginProto('javascript', false), 'http');
  assert.equal(sanitizeOriginProto('data', true), 'https');

  assert.equal(sanitizeOriginHost('app.example.com:8443'), 'app.example.com:8443');
  assert.equal(sanitizeOriginHost('[::1]:3000'), '[::1]:3000');
  assert.equal(sanitizeOriginHost('evil.com/path?x=1'), 'localhost:3000');
  assert.equal(sanitizeOriginHost('evil.com\r\nX-Injected: 1'), 'localhost:3000');
  assert.equal(sanitizeOriginHost('user@evil.com'), 'localhost:3000');

  const safeReq = createMockReq({
    'x-forwarded-proto': 'javascript',
    'x-forwarded-host': 'evil.com/redirect',
    host: 'roleta.local:3000',
  });
  assert.equal(buildSafeAppOrigin(safeReq, ''), 'http://localhost:3000');
  assert.equal(buildSafeAppOrigin(safeReq, 'https://prod.roleta.ph/'), 'https://prod.roleta.ph');
  assert.equal(buildSafeAppOrigin(safeReq, 'javascript:alert(1)'), 'http://localhost:3000');
});

test('Persistent SQLite rate limiter survives restart (new middleware instance) and sets headers', () => {
  const appDb = openDatabase(':memory:');
  try {
    const limiterBeforeRestart = createPersistentRateLimiter(appDb.sqlite, 'test_auth', 2, 60_000);
    const req = createMockReq({});

    let nextCalls = 0;
    const r1 = createMockRes();
    limiterBeforeRestart(req, r1.res, () => {
      nextCalls += 1;
    });
    assert.equal(nextCalls, 1);
    assert.equal(r1.getHeaders()['x-ratelimit-limit'], '2');
    assert.equal(r1.getHeaders()['x-ratelimit-remaining'], '1');

    // Simulate server restart by constructing a fresh middleware instance over the same DB
    const limiterAfterRestart = createPersistentRateLimiter(appDb.sqlite, 'test_auth', 2, 60_000);
    const r2 = createMockRes();
    limiterAfterRestart(req, r2.res, () => {
      nextCalls += 1;
    });
    assert.equal(nextCalls, 2);
    assert.equal(r2.getHeaders()['x-ratelimit-remaining'], '0');

    const r3 = createMockRes();
    limiterAfterRestart(req, r3.res, () => {
      nextCalls += 1;
    });
    assert.equal(nextCalls, 2);
    assert.equal(r3.getStatus(), 429);
    assert.ok(Number(r3.getHeaders()['retry-after']) >= 1);
  } finally {
    appDb.sqlite.close();
  }
});

test('pruneExpiredSessions removes expired rows while keeping active sessions intact', () => {
  const appDb = openDatabase(':memory:');
  try {
    const userInsert = appDb.sqlite
      .prepare(
        `INSERT INTO users (email, full_name, password_hash, role, is_active, email_verified, approval_status)
         VALUES (?, ?, ?, 'OWNER', 1, 1, 'APPROVED')`
      )
      .run('sec@roleta.local', 'Sec Admin', hashPassword('StrongPass!234'));
    const userId = Number(userInsert.lastInsertRowid);

    const active = createSessionToken(appDb.sqlite, userId);
    assert.ok(active.token.includes('.'));

    // Insert an expired session and expired unused reset code
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    appDb.sqlite
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run('expired_hash_1', userId, pastIso);
    appDb.sqlite
      .prepare(
        'INSERT INTO password_reset_codes (user_id, email, code_hash, expires_at) VALUES (?, ?, ?, ?)'
      )
      .run(userId, 'sec@roleta.local', 'salt:deadbeef', pastIso);

    const pruned = pruneExpiredSessions(appDb.sqlite);
    assert.equal(pruned.sessionsRemoved, 1);
    assert.equal(pruned.resetCodesRemoved, 1);

    const remaining = appDb.sqlite
      .prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE user_id = ?')
      .get(userId) as unknown as { cnt: number };
    assert.equal(remaining.cnt, 1);
  } finally {
    appDb.sqlite.close();
  }
});

test('restoreDatabaseSnapshot rejects unexpected column identifiers not in table schema', () => {
  const appDb = openDatabase(':memory:');
  try {
    assert.throws(
      () =>
        restoreDatabaseSnapshot(appDb.sqlite, {
          tables: {
            system_settings: [
              {
                key: 'site_name',
                value: 'Roleta',
                injected_unknown_col: 'bad',
              },
            ],
          },
        }),
      /Invalid column identifier in backup: system_settings\.injected_unknown_col/
    );
  } finally {
    appDb.sqlite.close();
  }
});

test('HTTP security headers, JSON 404, malformed JSON 400 (no stack), and cookie CSRF protection', async () => {
  const srv = await startTestServer();
  try {
    // 1. Security headers on /api/health
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    assert.ok((healthRes.headers.get('cache-control') || '').includes('no-store'));

    // 2. Unknown /api route returns clean JSON 404
    const notFoundRes = await fetch(`${srv.baseUrl}/api/does-not-exist-xyz`);
    assert.equal(notFoundRes.status, 404);
    const notFoundJson = (await notFoundRes.json()) as { error?: string };
    assert.equal(notFoundJson.error, 'API endpoint not found.');

    // 3. Malformed JSON returns clean JSON 400 without stack traces
    const badJsonRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"email": "broken"',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonText = await badJsonRes.text();
    assert.ok(!badJsonText.includes('at JSON.parse'));
    assert.equal(JSON.parse(badJsonText).error, 'Invalid JSON request body.');

    // 4. Cookie-authenticated POST without matching Origin or X-Requested-With returns 403
    const ownerRow = srv.sqlite
      .prepare('SELECT id FROM users WHERE role = ? LIMIT 1')
      .get('OWNER') as unknown as { id: number } | undefined;
    assert.ok(ownerRow, 'Expected seeded OWNER user in test DB');
    const session = createSessionToken(srv.sqlite, ownerRow.id);
    const csrfRes = await fetch(`${srv.baseUrl}/api/alerts/scan`, {
      method: 'POST',
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(session.token)}`,
        Origin: 'https://evil-cross-site.example',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    assert.equal(csrfRes.status, 403);
  } finally {
    await srv.close();
  }
});
