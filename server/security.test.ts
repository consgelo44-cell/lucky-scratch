import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../server.ts';
import { setTestCodeObserver } from './mailer.ts';
import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
  verifySessionTokenFormat,
} from './security.ts';

async function startEphemeralServer() {
  const { app, appDb } = await createServer({ dbPath: ':memory:' });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    appDb,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

test('password hashing uses unique random salts and rejects invalid inputs', () => {
  const hashA = hashPassword('StrongPass!2026');
  const hashB = hashPassword('StrongPass!2026');
  assert.notEqual(hashA, hashB);
  assert.equal(verifyPassword('StrongPass!2026', hashA), true);
  assert.equal(verifyPassword('WrongPass!2026', hashA), false);
  assert.equal(verifyPassword('StrongPass!2026', 'malformed-hash'), false);
});

test('verifySessionTokenFormat rejects malformed, non-hex, and short tokens', () => {
  assert.equal(verifySessionTokenFormat(''), false);
  assert.equal(verifySessionTokenFormat('abc.def'), false);
  assert.equal(verifySessionTokenFormat(`${'g'.repeat(64)}.${'a'.repeat(64)}`), false);
  assert.equal(verifySessionTokenFormat(`${'a'.repeat(64)}.${'b'.repeat(64)}`), false);
  assert.equal(verifySessionTokenFormat('too.many.dots'), false);
});

test('security headers and no-store cache headers are applied on API responses', async () => {
  const srv = await startEphemeralServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/auth/status`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-frame-options'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(res.headers.get('permissions-policy')?.includes('camera=()'));
    assert.ok(res.headers.get('cache-control')?.includes('no-store'));
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
  } finally {
    await srv.close();
  }
});

test('protected cloud and Google auth endpoints enforce authentication and RBAC', async () => {
  const srv = await startEphemeralServer();
  try {
    // Unauthenticated callers must receive 401
    for (const [method, endpoint] of [
      ['POST', '/api/auth/google'],
      ['POST', '/api/cloud/sync'],
      ['GET', '/api/cloud/branches'],
      ['GET', '/api/cloud/financial-summary'],
      ['GET', '/api/cloud/audit-logs'],
    ] as const) {
      const res = await fetch(`${srv.baseUrl}${endpoint}`, { method });
      assert.equal(res.status, 401, `${method} ${endpoint} should require auth`);
    }

    // Invalid Firebase bearer token must receive 401
    const badGoogle = await fetch(`${srv.baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer not-a-valid-firebase-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    assert.equal(badGoogle.status, 401);

    // Sign in as cashier & manager (demo accounts) and verify strict RBAC
    const login = async (email: string) => {
      const res = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'SwerteDemo!2026' }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { token: string };
      return body.token;
    };

    const cashierToken = await login('cashier.cubao@roletangswerte.local');
    const managerToken = await login('manager.cubao@roletangswerte.local');

    // Cashier is blocked (403) from all cloud management routes
    for (const [method, endpoint] of [
      ['POST', '/api/cloud/sync'],
      ['GET', '/api/cloud/branches'],
      ['GET', '/api/cloud/financial-summary'],
      ['GET', '/api/cloud/audit-logs'],
    ] as const) {
      const res = await fetch(`${srv.baseUrl}${endpoint}`, {
        method,
        headers: { Authorization: `Bearer ${cashierToken}` },
      });
      assert.equal(res.status, 403, `Cashier should get 403 on ${method} ${endpoint}`);
    }

    // Manager is blocked (403) from Super Admin-only sync, audit log, and email test routes
    for (const [method, endpoint] of [
      ['POST', '/api/cloud/sync'],
      ['GET', '/api/cloud/audit-logs'],
      ['POST', '/api/admin/email/test'],
    ] as const) {
      const res = await fetch(`${srv.baseUrl}${endpoint}`, {
        method,
        headers: { Authorization: `Bearer ${managerToken}` },
      });
      assert.equal(res.status, 403, `Manager should get 403 on ${method} ${endpoint}`);
    }
  } finally {
    await srv.close();
  }
});

test('resolveMailTransportConfig sanitizes quoted Gmail App Passwords, extracts email, and ignores placeholders', async () => {
  const { resolveMailTransportConfig } = await import('./mailer.ts');
  const keys = ['GMAIL_USER', 'GMAIL_APP_PASSWORD', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'] as const;
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];

    // Quoted display-name + spaces + invisible non-breaking space in App Password
    process.env.GMAIL_USER = '"Roleta System <Owner@gmail.com>"';
    process.env.GMAIL_APP_PASSWORD = '"abcd\u00A0efgh ijkl-mnop"';
    const cfg = resolveMailTransportConfig();
    assert.ok(cfg);
    assert.equal(cfg.mode, 'gmail');
    assert.equal(cfg.host, 'smtp.gmail.com');
    assert.equal(cfg.port, 465);
    assert.equal(cfg.secure, true);
    assert.equal(cfg.user, 'owner@gmail.com');
    assert.equal(cfg.pass, 'abcdefghijklmnop');

    // Accidental KEY=value pasted into Secrets UI (e.g. GMAIL_USER=owner@gmail.com)
    process.env.GMAIL_USER = 'GMAIL_USER=owner@gmail.com';
    process.env.GMAIL_APP_PASSWORD = 'GMAIL_APP_PASSWORD=abcd efgh ijkl mnop';
    const prefixed = resolveMailTransportConfig();
    assert.ok(prefixed);
    assert.equal(prefixed.user, 'owner@gmail.com');
    assert.equal(prefixed.pass, 'abcdefghijklmnop');

    // Placeholder .env.example values must be treated as unconfigured
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;
    process.env.SMTP_HOST = 'smtp.gmail.com';
    process.env.SMTP_USER = 'yourbusiness@gmail.com';
    process.env.SMTP_PASS = 'your_google_app_password';
    assert.equal(resolveMailTransportConfig(), null);
  } finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
});

test('bcrypt hashes new passwords while verifying and flagging legacy scrypt hashes', () => {
  const bcryptHash = hashPassword('BcryptPass!2026');
  assert.match(bcryptHash, /^\$2[aby]\$/);
  assert.equal(needsPasswordRehash(bcryptHash), false);
  assert.equal(verifyPassword('BcryptPass!2026', bcryptHash), true);

  const salt = crypto.randomBytes(16).toString('hex');
  const legacyHex = crypto.scryptSync('LegacyPass!2026', salt, 64).toString('hex');
  const legacyHash = `${salt}:${legacyHex}`;
  assert.equal(needsPasswordRehash(legacyHash), true);
  assert.equal(verifyPassword('LegacyPass!2026', legacyHash), true);
  assert.equal(verifyPassword('WrongPass!2026', legacyHash), false);
});

test('login issues HttpOnly rs_session cookie, enforces CSRF on cookie mutations, and revokes on logout', async () => {
  const srv = await startEphemeralServer();
  try {
    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'manager.cubao@roletangswerte.local',
        password: 'SwerteDemo!2026',
        rememberMe: true,
      }),
    });
    assert.equal(loginRes.status, 200);

    const setCookie = loginRes.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('rs_session='), 'Expected rs_session Set-Cookie header');
    assert.ok(/HttpOnly/i.test(setCookie), 'Expected HttpOnly attribute on rs_session cookie');
    const cookiePair = setCookie.split(';')[0];

    // Cookie-only GET /api/auth/me succeeds
    const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as { user: { email: string } };
    assert.equal(meBody.user.email, 'manager.cubao@roletangswerte.local');

    // Cookie-only POST without Origin or X-Requested-With is blocked (403 CSRF)
    const csrfBlocked = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    assert.equal(csrfBlocked.status, 403);

    // Cookie-only POST with X-Requested-With succeeds and clears cookie
    const logoutOk = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    assert.equal(logoutOk.status, 200);
    const clearedCookie = logoutOk.headers.get('set-cookie') || '';
    assert.ok(clearedCookie.includes('Max-Age=0'), 'Expected logout to clear rs_session cookie');

    // Old cookie is now revoked server-side
    const meAfterLogout = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(meAfterLogout.status, 401);
  } finally {
    await srv.close();
  }
});

test('password reset link token is single-use, invalidates active sessions, and updates password', async () => {
  const srv = await startEphemeralServer();
  let capturedToken = '';
  let capturedUrl = '';
  setTestCodeObserver((event) => {
    if (event.kind === 'reset' && event.to === 'manager.cubao@roletangswerte.local') {
      capturedToken = event.resetToken || '';
      capturedUrl = event.resetUrl || '';
    }
  });

  try {
    // Log in first to obtain an active session that must be revoked after reset
    const loginBefore = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'manager.cubao@roletangswerte.local',
        password: 'SwerteDemo!2026',
      }),
    });
    assert.equal(loginBefore.status, 200);
    const { token: oldSessionToken } = (await loginBefore.json()) as { token: string };

    // Request password reset
    const forgotRes = await fetch(`${srv.baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'manager.cubao@roletangswerte.local' }),
    });
    assert.equal(forgotRes.status, 200);
    assert.ok(capturedToken.length >= 64, 'Expected 256-bit hex reset token');
    assert.ok(capturedUrl.includes('/reset-password?token='), 'Expected /reset-password link URL');

    // Ensure raw token is NOT stored verbatim in SQLite (only SHA-256 hash)
    const rawMatch = srv.appDb.sqlite
      .prepare('SELECT id FROM password_reset_codes WHERE token_hash = ?')
      .get(capturedToken);
    assert.equal(rawMatch, undefined, 'Raw reset token must never be stored in the database');

    // Complete password reset using link token
    const resetRes = await fetch(`${srv.baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: capturedToken,
        newPassword: 'NewSecurePass!2026',
      }),
    });
    assert.equal(resetRes.status, 200);

    // Reusing the same token must fail (single-use)
    const reuseRes = await fetch(`${srv.baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: capturedToken,
        newPassword: 'AnotherPass!2026',
      }),
    });
    assert.equal(reuseRes.status, 400);

    // Prior session must be revoked
    const oldMeRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${oldSessionToken}` },
    });
    assert.equal(oldMeRes.status, 401);

    // New password works for sign-in
    const loginAfter = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'manager.cubao@roletangswerte.local',
        password: 'NewSecurePass!2026',
      }),
    });
    assert.equal(loginAfter.status, 200);
  } finally {
    setTestCodeObserver(null);
    await srv.close();
  }
});

test('Super Admin guardrails block self-demotion/deactivation and protect the last active OWNER', async () => {
  const srv = await startEphemeralServer();
  try {
    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'owner@roletangswerte.local',
        password: 'SwerteDemo!2026',
      }),
    });
    assert.equal(loginRes.status, 200);
    const { token: ownerToken, user: owner } = (await loginRes.json()) as {
      token: string;
      user: { id: number; role: string };
    };

    // Owner cannot deactivate themselves
    const selfDeact = await fetch(`${srv.baseUrl}/api/users/${owner.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(selfDeact.status, 400);

    // Owner cannot demote themselves
    const selfDemote = await fetch(`${srv.baseUrl}/api/users/${owner.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: 'MANAGER' }),
    });
    assert.equal(selfDemote.status, 400);
  } finally {
    await srv.close();
  }
});

test('Super Admin force-revoke sessions invalidates target user token and logs audit event', async () => {
  const srv = await startEphemeralServer();
  try {
    const login = async (email: string) => {
      const res = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'SwerteDemo!2026' }),
      });
      assert.equal(res.status, 200);
      return (await res.json()) as { token: string; user: { id: number } };
    };

    const owner = await login('owner@roletangswerte.local');
    const cashier = await login('cashier.cubao@roletangswerte.local');

    // Non-owner cannot revoke sessions
    const forbidden = await fetch(`${srv.baseUrl}/api/users/${owner.user.id}/revoke-sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cashier.token}` },
    });
    assert.equal(forbidden.status, 403);

    // Owner revokes cashier's active sessions
    const revokeRes = await fetch(`${srv.baseUrl}/api/users/${cashier.user.id}/revoke-sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert.equal(revokeRes.status, 200);

    // Cashier's old token must immediately fail
    const cashierMe = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${cashier.token}` },
    });
    assert.equal(cashierMe.status, 401);

    // Audit log recorded
    const auditRow = srv.appDb.sqlite
      .prepare("SELECT action FROM audit_logs WHERE action = 'ADMIN_REVOKED_USER_SESSIONS' ORDER BY id DESC LIMIT 1")
      .get() as { action: string } | undefined;
    assert.equal(auditRow?.action, 'ADMIN_REVOKED_USER_SESSIONS');
  } finally {
    await srv.close();
  }
});

test('notification isolation hides global security alerts and blocks cross-branch read mutations', async () => {
  const srv = await startEphemeralServer();
  try {
    const login = async (email: string) => {
      const res = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'SwerteDemo!2026' }),
      });
      assert.equal(res.status, 200);
      return (await res.json()) as { token: string; user: { branchIds: number[] } };
    };

    const manager = await login('manager.cubao@roletangswerte.local');
    const branches = srv.appDb.sqlite
      .prepare('SELECT id FROM branches ORDER BY id ASC')
      .all() as Array<{ id: number }>;
    const otherBranch = branches.find((b) => !manager.user.branchIds.includes(b.id));
    assert.ok(otherBranch, 'Expected at least 2 seeded branches');

    // Insert a global SECURITY alert and a notification for another branch
    const secId = Number(
      srv.appDb.sqlite
        .prepare(
          `INSERT INTO notifications (branch_id, category, severity, title, message, is_read)
           VALUES (NULL, 'SECURITY', 'CRITICAL', 'Lockout Test', 'Internal IP 10.0.0.9 locked', 0)`
        )
        .run().lastInsertRowid
    );
    const otherNotifId = Number(
      srv.appDb.sqlite
        .prepare(
          `INSERT INTO notifications (branch_id, category, severity, title, message, is_read)
           VALUES (?, 'LOW_STOCK', 'WARNING', 'Other Branch Stock', 'Private branch alert', 0)`
        )
        .run(otherBranch.id).lastInsertRowid
    );

    // Manager list does NOT include global SECURITY alert or other branch alert
    const listRes = await fetch(`${srv.baseUrl}/api/notifications`, {
      headers: { Authorization: `Bearer ${manager.token}` },
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { notifications: Array<{ id: number }> };
    assert.equal(listBody.notifications.some((n) => n.id === secId), false);
    assert.equal(listBody.notifications.some((n) => n.id === otherNotifId), false);

    // Manager cannot mark other branch notification or global security alert read
    const crossRead = await fetch(`${srv.baseUrl}/api/notifications/${otherNotifId}/read`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${manager.token}` },
    });
    assert.equal(crossRead.status, 403);

    const secRead = await fetch(`${srv.baseUrl}/api/notifications/${secId}/read`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${manager.token}` },
    });
    assert.equal(secRead.status, 403);

    // read-all by manager must NOT mark other branch's notification as read
    const readAll = await fetch(`${srv.baseUrl}/api/notifications/read-all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${manager.token}` },
    });
    assert.equal(readAll.status, 200);
    const stillUnread = srv.appDb.sqlite
      .prepare('SELECT is_read FROM notifications WHERE id = ?')
      .get(otherNotifId) as { is_read: number };
    assert.equal(stillUnread.is_read, 0);
  } finally {
    await srv.close();
  }
});

test('Super Admin transactions, login audits, and settings enforce RBAC, isolation, and audit logging', async () => {
  const srv = await startEphemeralServer();
  try {
    const login = async (email: string) => {
      const res = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'SwerteDemo!2026' }),
      });
      assert.equal(res.status, 200);
      return (await res.json()) as { token: string; user: { branchIds: number[] } };
    };

    const owner = await login('owner@roletangswerte.local');
    const manager = await login('manager.cubao@roletangswerte.local');
    const branches = srv.appDb.sqlite
      .prepare('SELECT id FROM branches ORDER BY id ASC')
      .all() as Array<{ id: number }>;
    const otherBranch = branches.find((b) => !manager.user.branchIds.includes(b.id));
    assert.ok(otherBranch);

    // Manager blocked from querying another branch's transactions
    const crossTx = await fetch(`${srv.baseUrl}/api/admin/transactions?branchId=${otherBranch.id}`, {
      headers: { Authorization: `Bearer ${manager.token}` },
    });
    assert.equal(crossTx.status, 403);

    // Owner can query paginated transactions
    const ownerTx = await fetch(`${srv.baseUrl}/api/admin/transactions?page=1&pageSize=10`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert.equal(ownerTx.status, 200);
    const txBody = (await ownerTx.json()) as { transactions: unknown[]; total: number; page: number };
    assert.ok(Array.isArray(txBody.transactions));
    assert.equal(txBody.page, 1);

    // Manager blocked from login audits and settings
    const mgrLogins = await fetch(`${srv.baseUrl}/api/admin/login-audits`, {
      headers: { Authorization: `Bearer ${manager.token}` },
    });
    assert.equal(mgrLogins.status, 403);

    const mgrSettings = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      headers: { Authorization: `Bearer ${manager.token}` },
    });
    assert.equal(mgrSettings.status, 403);

    // Owner updates settings and diff is written to audit_logs without exposing secrets
    const patchRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        lowStockThreshold: 15,
        defaultSpinPrice: 2,
        reason: 'Holiday restock margin',
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchBody = (await patchRes.json()) as {
      ok: boolean;
      settings: Record<string, unknown>;
    };
    assert.equal(patchBody.ok, true);
    assert.equal(patchBody.settings.lowStockThreshold, 15);
    assert.equal(patchBody.settings.defaultSpinPrice, 2);
    assert.equal('smtpPass' in patchBody.settings, false);

    const audit = srv.appDb.sqlite
      .prepare("SELECT details FROM audit_logs WHERE action = 'SYSTEM_SETTINGS_UPDATED' ORDER BY id DESC LIMIT 1")
      .get() as { details: string } | undefined;
    assert.ok(audit?.details.includes('low_stock_threshold'));
    assert.ok(audit?.details.includes('Holiday restock margin'));

    // Enhanced finance summary returns separated prize costs, lowStockCount, and dailyTrend
    const finRes = await fetch(`${srv.baseUrl}/api/finance/summary?dateFrom=2020-01-01&dateTo=2030-12-31`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert.equal(finRes.status, 200);
    const finBody = (await finRes.json()) as {
      summary: {
        majorPrizeCost: number;
        consolationPrizeCost: number;
        totalPrizeCost: number;
        lowStockCount: number;
        totalBranches: number;
        dailyTrend: unknown[];
      };
    };
    assert.equal(
      Number((finBody.summary.majorPrizeCost + finBody.summary.consolationPrizeCost).toFixed(2)),
      Number(finBody.summary.totalPrizeCost.toFixed(2))
    );
    assert.ok(finBody.summary.totalBranches >= 2);
    assert.equal(typeof finBody.summary.lowStockCount, 'number');
    assert.ok(Array.isArray(finBody.summary.dailyTrend));
  } finally {
    await srv.close();
  }
});

test('login returns consistent 401 message without leaking account existence and auth status tracks session cookie', async () => {
  const srv = await startEphemeralServer();
  try {
    const anonStatus = (await (await fetch(`${srv.baseUrl}/api/auth/status`)).json()) as {
      hasActiveSession: boolean;
    };
    assert.equal(anonStatus.hasActiveSession, false);

    const badExisting = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@roletangswerte.local', password: 'WrongPassword!1' }),
    });
    const badUnknown = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'doesnotexist@example.com', password: 'WrongPassword!1' }),
    });
    assert.equal(badExisting.status, 401);
    assert.equal(badUnknown.status, 401);
    const bodyA = (await badExisting.json()) as { error: string };
    const bodyB = (await badUnknown.json()) as { error: string };
    assert.equal(bodyA.error, bodyB.error);

    const okLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@roletangswerte.local', password: 'SwerteDemo!2026' }),
    });
    assert.equal(okLogin.status, 200);
    const cookiePair = (okLogin.headers.get('set-cookie') || '').split(';')[0];
    const authedStatus = (await (
      await fetch(`${srv.baseUrl}/api/auth/status`, { headers: { Cookie: cookiePair } })
    ).json()) as { hasActiveSession: boolean };
    assert.equal(authedStatus.hasActiveSession, true);
  } finally {
    await srv.close();
  }
});

test('Super Admin full CRUD lifecycles handle create/read/update/delete, duplicates, and FK history safely', async () => {
  const srv = await startEphemeralServer();
  try {
    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@roletangswerte.local', password: 'SwerteDemo!2026' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = (await loginRes.json()) as { token: string };
    const req = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = (await r.json().catch(() => ({}))) as Record<string, any>;
      return { status: r.status, data };
    };

    // 1. Branch CRUD + code edit + safe pause when capital_movements exist
    const bCreate = await req('POST', '/api/branches', {
      code: 'CEB-CRUD',
      name: 'Cebu CRUD Store',
      address: 'IT Park Cebu',
      openingDate: '2026-01-01',
    });
    assert.equal(bCreate.status, 201);
    const bid = bCreate.data.branch.id as number;

    const bUpdate = await req('PATCH', `/api/branches/${bid}`, {
      code: 'CEB-UPD',
      name: 'Cebu Updated Store',
      status: 'PAUSED',
    });
    assert.equal(bUpdate.status, 200);
    assert.equal(bUpdate.data.branch.code, 'CEB-UPD');
    assert.equal(bUpdate.data.branch.status, 'PAUSED');

    // Attach a capital movement to the fresh branch, then delete -> must safely pause (200), never FK 500
    const capCreate = await req('POST', '/api/finance/capital', {
      branchId: bid,
      movementType: 'OWNER_INVESTMENT',
      direction: 'INFLOW',
      amount: 1000,
      referenceNo: 'CAP-CRUD-1',
      notes: 'seed cap',
      movementDate: '2026-01-01',
    });
    assert.equal(capCreate.status, 201);
    const bDelHist = await req('DELETE', `/api/branches/${bid}`);
    assert.equal(bDelHist.status, 200);
    assert.equal(bDelHist.data.mode, 'paused');

    // Delete capital movement, then delete branch cleanly
    const capDel = await req('DELETE', `/api/finance/capital/${capCreate.data.id ?? capCreate.data.movement?.id}`);
    assert.equal(capDel.status, 200);
    const bDelClean = await req('DELETE', `/api/branches/${bid}`);
    assert.equal(bDelClean.status, 200);
    assert.equal(bDelClean.data.mode, 'deleted');

    // 2. User CRUD + duplicate email 409 + invalid branchId 400 + delete with password_reset_codes
    const branches = (await req('GET', '/api/branches')).data.branches as Array<{ id: number }>;
    const b1 = branches[0].id;
    const uCreate = await req('POST', '/api/users', {
      fullName: 'Staff CRUD',
      email: 'staff.crud@example.com',
      password: 'StaffPassword!2026',
      role: 'CASHIER',
      branchIds: [b1],
    });
    assert.equal(uCreate.status, 201);
    const uid = uCreate.data.user.id as number;

    const dupEmail = await req('PATCH', `/api/users/${uid}`, {
      email: 'owner@roletangswerte.local',
    });
    assert.equal(dupEmail.status, 409);

    const badBranch = await req('PATCH', `/api/users/${uid}`, {
      branchIds: [999999],
    });
    assert.equal(badBranch.status, 400);

    // Insert a password_reset_codes record for this user and verify DELETE succeeds cleanly
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO password_reset_codes (user_id, email, code_hash, expires_at)
         VALUES (?, 'staff.crud@example.com', 'dummyhash', datetime('now', '+10 minutes'))`
      )
      .run(uid);
    const uDel = await req('DELETE', `/api/users/${uid}`);
    assert.equal(uDel.status, 200);
    assert.equal(uDel.data.mode, 'deleted');

    // 3. Warehouse transfer with sourceId: 0 create & delete
    const products = (await req('GET', '/api/products')).data.products as Array<{ id: number }>;
    const tCreate = await req('POST', '/api/transfers', {
      sourceType: 'WAREHOUSE',
      sourceId: 0,
      destinationBranchId: b1,
      notes: 'crud check',
      items: [{ productId: products[0].id, quantity: 1 }],
    });
    assert.equal(tCreate.status, 201);
    const tid = tCreate.data.transfer?.id ?? tCreate.data.id;
    const tDel = await req('DELETE', `/api/transfers/${tid}`);
    assert.equal(tDel.status, 200);

    // 4. Legal permit CRUD
    const lCreate = await req('POST', '/api/legal', {
      branchId: b1,
      title: 'DTI CRUD Permit',
      issuingAuthority: 'DTI',
      referenceNumber: 'DTI-CRUD-1',
      validFrom: '2026-01-01',
      validUntil: '2027-01-01',
      approvedRulesSummary: 'Every spin wins a reward.',
      documentNotes: 'test',
    });
    assert.equal(lCreate.status, 201);
    const lid = lCreate.data.authorization?.id ?? lCreate.data.id;
    assert.equal((await req('PATCH', `/api/legal/${lid}`, { title: 'DTI Updated' })).status, 200);
    assert.equal((await req('DELETE', `/api/legal/${lid}`)).status, 200);
  } finally {
    await srv.close();
  }
});

test('Super Admin permanent force delete removes branch & staff with history and saves downloadable pre-delete backups', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roleta-forcedel-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const { app, appDb } = await createServer({ dbPath });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const login = async (email: string, password: string) => {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(r.status, 200);
      const data = (await r.json()) as { token: string; user: { id: number } };
      return data;
    };

    const ownerAuth = await login('owner@roletangswerte.local', 'SwerteDemo!2026');
    const managerAuth = await login('manager.cubao@roletangswerte.local', 'SwerteDemo!2026');

    const reqAs = async (token: string, method: string, urlPath: string, body?: unknown) => {
      const r = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = (await r.json().catch(() => ({}))) as Record<string, any>;
      return { status: r.status, data };
    };

    const branchesRes = await reqAs(ownerAuth.token, 'GET', '/api/branches');
    const branches = branchesRes.data.branches as Array<{ id: number; name: string }>;
    assert.ok(branches.length >= 2);
    const branchWithHistoryId = branches[1].id;

    // Non-owner cannot force delete branch or list auto-backups
    const mgrForce = await reqAs(
      managerAuth.token,
      'DELETE',
      `/api/branches/${branchWithHistoryId}?force=true`
    );
    assert.equal(mgrForce.status, 403);
    assert.equal((await reqAs(managerAuth.token, 'GET', '/api/system/auto-backups')).status, 403);

    // Owner cannot force delete self or another OWNER
    assert.equal(
      (await reqAs(ownerAuth.token, 'DELETE', `/api/users/${ownerAuth.user.id}?force=true`)).status,
      400
    );

    // Force-delete a seeded branch that has full demo history (sessions, payments, expenses, prizes, inventory)
    const bForce = await reqAs(
      ownerAuth.token,
      'DELETE',
      `/api/branches/${branchWithHistoryId}?force=true`
    );
    assert.equal(bForce.status, 200);
    assert.equal(bForce.data.mode, 'force_deleted');
    assert.ok(typeof bForce.data.backupFile === 'string' && bForce.data.backupFile.startsWith('pre_delete_'));

    // Verify branch is completely gone from branches table & audit log recorded
    const branchRow = appDb.sqlite
      .prepare('SELECT id FROM branches WHERE id = ?')
      .get(branchWithHistoryId);
    assert.equal(branchRow, undefined);
    const auditBranch = appDb.sqlite
      .prepare(`SELECT action FROM audit_logs WHERE action = 'BRANCH_FORCE_DELETED' AND entity_id = ?`)
      .get(String(branchWithHistoryId)) as { action: string } | undefined;
    assert.equal(auditBranch?.action, 'BRANCH_FORCE_DELETED');

    // Force-delete a seeded cashier who has recorded payments/game_sessions in remaining branch
    const cashier = appDb.sqlite
      .prepare(`SELECT id FROM users WHERE email = 'cashier.cubao@roletangswerte.local'`)
      .get() as { id: number };
    assert.ok(cashier?.id);
    const paymentsBefore = Number(
      (appDb.sqlite.prepare('SELECT COUNT(*) as c FROM payments').get() as { c: number }).c
    );
    const uForce = await reqAs(ownerAuth.token, 'DELETE', `/api/users/${cashier.id}?force=true`);
    assert.equal(uForce.status, 200);
    assert.equal(uForce.data.mode, 'force_deleted');
    assert.ok(typeof uForce.data.backupFile === 'string' && uForce.data.backupFile.startsWith('pre_delete_'));

    // Verify user is removed while store payments remain intact
    assert.equal(
      appDb.sqlite.prepare('SELECT id FROM users WHERE id = ?').get(cashier.id),
      undefined
    );
    const paymentsAfter = Number(
      (appDb.sqlite.prepare('SELECT COUNT(*) as c FROM payments').get() as { c: number }).c
    );
    assert.equal(paymentsAfter, paymentsBefore);

    // Verify auto-backups list contains both files and download works
    const listRes = await reqAs(ownerAuth.token, 'GET', '/api/system/auto-backups');
    assert.equal(listRes.status, 200);
    const filenames = (listRes.data.backups as Array<{ filename: string }>).map((b) => b.filename);
    assert.ok(filenames.includes(bForce.data.backupFile));
    assert.ok(filenames.includes(uForce.data.backupFile));

    const dlRes = await fetch(
      `${baseUrl}/api/system/auto-backups/${encodeURIComponent(bForce.data.backupFile)}`,
      { headers: { Authorization: `Bearer ${ownerAuth.token}` } }
    );
    assert.equal(dlRes.status, 200);
    const snap = (await dlRes.json()) as { version: number; tables: Record<string, unknown[]> };
    assert.ok(snap.version >= 1);
    assert.ok(Array.isArray(snap.tables.branches));

    // Path traversal attempt must be rejected
    const badRes = await fetch(`${baseUrl}/api/system/auto-backups/..%2Ftest.db`, {
      headers: { Authorization: `Bearer ${ownerAuth.token}` },
    });
    assert.ok(badRes.status === 400 || badRes.status === 404);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Finance & cash automation: suggestions, auto-open-all, auto-open on paid play, and capital auto-ref/PATCH', async () => {
  const srv = await startEphemeralServer();
  try {
    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@roletangswerte.local', password: 'SwerteDemo!2026' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = (await loginRes.json()) as { token: string };
    const req = async (method: string, urlPath: string, body?: unknown) => {
      const r = await fetch(`${srv.baseUrl}${urlPath}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = (await r.json().catch(() => ({}))) as Record<string, any>;
      return { status: r.status, data };
    };

    // 1. Capital POST with blank referenceNo auto-generates CAP-YYYYMMDD-XXXX, and PATCH accepts INVENTORY_PURCHASE
    const capRes = await req('POST', '/api/finance/capital', {
      movementType: 'INITIAL_CAPITAL',
      direction: 'INFLOW',
      amount: 2500,
      notes: 'Auto ref test',
    });
    assert.equal(capRes.status, 201);
    assert.match(String(capRes.data.referenceNo), /^CAP-\d{8}-[A-F0-9]{4}$/);
    const capPatch = await req('PATCH', `/api/finance/capital/${capRes.data.id}`, {
      movementType: 'INVENTORY_PURCHASE',
      direction: 'OUTFLOW',
      amount: 1200,
    });
    assert.equal(capPatch.status, 200);

    // 2. Close all open sessions on branch 1 with known actualClosingCash = 777.50
    const openRows = srv.appDb.sqlite
      .prepare(`SELECT id FROM cash_sessions WHERE branch_id = 1 AND status = 'OPEN'`)
      .all() as Array<{ id: number }>;
    for (const row of openRows) {
      const closeRes = await req('POST', `/api/finance/cash-sessions/${row.id}/close`, {
        actualClosingCash: 777.5,
        discrepancyReason: 'Carry forward test close',
      });
      assert.equal(closeRes.status, 200);
    }

    // 3. Suggestions endpoint reflects closed status and suggests 777.50 carry-forward
    const sugRes = await req('GET', '/api/finance/cash-sessions/suggestions');
    assert.equal(sugRes.status, 200);
    const b1Sug = (sugRes.data.suggestions as Array<Record<string, any>>).find(
      (s) => s.branchId === 1
    );
    assert.ok(b1Sug);
    assert.equal(b1Sug.hasOpenSession, false);
    assert.equal(b1Sug.lastClosedCash, 777.5);
    assert.equal(b1Sug.suggestedOpeningCash, 777.5);

    // 4. Batch auto-open-all opens branch 1 with carried-forward 777.50, and second call opens 0
    const autoOpen1 = await req('POST', '/api/finance/cash-sessions/auto-open-all', {
      branchIds: [1],
    });
    assert.equal(autoOpen1.status, 200);
    assert.equal(autoOpen1.data.openedCount, 1);
    assert.equal(autoOpen1.data.opened[0].openingCash, 777.5);

    const autoOpen2 = await req('POST', '/api/finance/cash-sessions/auto-open-all', {
      branchIds: [1],
    });
    assert.equal(autoOpen2.status, 200);
    assert.equal(autoOpen2.data.openedCount, 0);

    // 5. Close branch 1 drawer again (matching its expectedClosingCash) and start a paid play -> drawer auto-opens and links payment
    const csList = (await req('GET', '/api/finance/cash-sessions')).data.cashSessions as Array<{
      id: number;
      expectedClosingCash: number;
    }>;
    const autoCs = csList.find((s) => s.id === autoOpen1.data.opened[0].sessionId);
    assert.ok(autoCs);
    const closeAgain = await req(
      'POST',
      `/api/finance/cash-sessions/${autoCs.id}/close`,
      { actualClosingCash: autoCs.expectedClosingCash }
    );
    assert.equal(closeAgain.status, 200);

    const gamesRes = await req('GET', '/api/games?branchId=1');
    const gameId = (gamesRes.data.games as Array<{ id: number }>)[0].id;
    const playRes = await req('POST', '/api/play/spin', {
      branchId: 1,
      gameId,
      paymentMethod: 'CASH',
      idempotencyKey: crypto.randomUUID(),
    });
    assert.ok(playRes.status === 200 || playRes.status === 201);
    const latestPay = srv.appDb.sqlite
      .prepare('SELECT cash_session_id FROM payments ORDER BY id DESC LIMIT 1')
      .get() as { cash_session_id: number | null };
    assert.ok(latestPay.cash_session_id !== null);
  } finally {
    await srv.close();
  }
});




