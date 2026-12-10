import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../server.ts';
import { exportDatabaseSnapshot, restoreDatabaseSnapshot } from './db.ts';
import { DEV_DEMO_PASSWORD } from './seed.ts';

async function startServer(dbPath: string) {
  const { app, appDb } = await createServer({ dbPath });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(
    reqPath: string,
    opts?: { method?: string; token?: string; body?: unknown }
  ) {
    const res = await fetch(`${baseUrl}${reqPath}`, {
      method: opts?.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(opts?.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, data };
  }

  async function login(email: string) {
    const res = await request('/api/auth/login', {
      method: 'POST',
      body: { email, password: DEV_DEMO_PASSWORD },
    });
    assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
    return res.data.token as string;
  }

  return {
    appDb,
    baseUrl,
    request,
    login,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          appDb.sqlite.close();
          resolve();
        });
      }),
  };
}

test('E2E Module 1-7 accounting reconciliation: ledger, branch transfers, P&L, branch intelligence, and report snapshot', async () => {
  const srv = await startServer(':memory:');
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');

    // Identify two seeded branches
    const branches = srv.appDb.sqlite
      .prepare('SELECT id, code FROM branches ORDER BY id ASC LIMIT 2')
      .all() as unknown as Array<{ id: number; code: string }>;
    assert.equal(branches.length, 2, 'Expected at least 2 seeded demo branches');

    // Backfill ledger twice to verify idempotency
    const bf1 = await srv.request('/api/finance/ledger/backfill', {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(bf1.status, 200);
    const bf2 = await srv.request('/api/finance/ledger/backfill', {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(bf2.status, 200);
    assert.equal(bf2.data.insertedCount, 0, 'Second ledger backfill must insert 0 duplicate rows');

    // Capture P&L gross revenue BEFORE inter-branch fund transfer
    const pnlBefore = await srv.request('/api/finance/pnl?period=monthly', { token: ownerToken });
    assert.equal(pnlBefore.status, 200);
    const revBefore = Number(pnlBefore.data.pnl.current.revenue);

    // Record inter-branch fund transfer (must NOT inflate consolidated revenue)
    const transferRes = await srv.request('/api/finance/branch-transfers', {
      method: 'POST',
      token: ownerToken,
      body: {
        transferKind: 'BRANCH_TRANSFER',
        fromBranchId: branches[0].id,
        toBranchId: branches[1].id,
        paymentChannel: 'CASH_DRAWER',
        amount: 1500,
        notes: 'Module 10 E2E reconciliation test transfer',
        idempotencyKey: 'e2e-m10-transfer-001',
      },
    });
    assert.equal(transferRes.status, 201);

    // Verify P&L revenue is unchanged after internal transfer
    const pnlAfter = await srv.request('/api/finance/pnl?period=monthly', { token: ownerToken });
    assert.equal(pnlAfter.status, 200);
    assert.equal(
      Number(pnlAfter.data.pnl.current.revenue),
      revBefore,
      'Inter-branch fund transfer must not be counted as consolidated revenue'
    );

    // Verify paired transfer ledger entries sum to net zero in integer centavos
    const transferBalance = srv.appDb.sqlite
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'INFLOW' THEN amount_centavos ELSE -amount_centavos END), 0) AS net
         FROM financial_ledger
         WHERE entry_type IN ('BRANCH_TRANSFER_IN', 'BRANCH_TRANSFER_OUT')`
      )
      .get() as unknown as { net: number };
    assert.equal(transferBalance.net, 0, 'Paired branch transfer entries must net to 0 centavos');

    // Verify Branch Intelligence, Inventory Intelligence, Alert Center scan, and Report Snapshot all succeed
    const biRes = await srv.request('/api/branches/intelligence?range=30d', { token: ownerToken });
    assert.equal(biRes.status, 200);
    assert.ok(Array.isArray(biRes.data.branches) && biRes.data.branches.length >= 2);

    const invRes = await srv.request('/api/inventory/intelligence', { token: ownerToken });
    assert.equal(invRes.status, 200);

    const scanRes = await srv.request('/api/alerts/scan', { method: 'POST', token: ownerToken });
    assert.equal(scanRes.status, 200);

    const snapRes = await srv.request('/api/reports/snapshots', {
      method: 'POST',
      token: ownerToken,
      body: {
        reportType: 'DAILY_EXECUTIVE',
        snapshotKey: 'e2e-m10-daily-snap-1',
        dateFrom: '2026-12-01',
        dateTo: '2026-12-06',
      },
    });
    assert.equal(snapRes.status, 201);
    assert.ok(snapRes.data.snapshot?.id);
  } finally {
    await srv.close();
  }
});

test('E2E restart recovery: file-backed SQLite recovers stale automation lock, prunes expired sessions, keeps rate limits & deduped rules', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roleta-e2e-'));
  const dbFile = path.join(tmpDir, 'restart_test.db');

  try {
    // Boot #1
    const srv1 = await startServer(dbFile);
    const rule = srv1.appDb.sqlite
      .prepare('SELECT id FROM automation_rules ORDER BY id ASC LIMIT 1')
      .get() as unknown as { id: number };
    const owner = srv1.appDb.sqlite
      .prepare("SELECT id FROM users WHERE role = 'OWNER' LIMIT 1")
      .get() as unknown as { id: number };

    // Insert a stale RUNNING automation job (locked 2 hours ago)
    const staleLockTime = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const jobInsert = srv1.appDb.sqlite
      .prepare(
        `INSERT INTO automation_jobs (rule_id, status, attempts, max_retries, locked_at, scheduled_for)
         VALUES (?, 'RUNNING', 1, 3, ?, ?)`
      )
      .run(rule.id, staleLockTime, staleLockTime);
    const staleJobId = Number(jobInsert.lastInsertRowid);

    // Insert an expired session
    const expiredIso = new Date(Date.now() - 60_000).toISOString();
    srv1.appDb.sqlite
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run('stale_e2e_session_hash', owner.id, expiredIso);

    // Trigger 1 auth request so persistent rate_limit_hits records a row
    await srv1.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'owner@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    const hitsBefore = (
      srv1.appDb.sqlite.prepare('SELECT COUNT(*) AS cnt FROM rate_limit_hits').get() as unknown as {
        cnt: number;
      }
    ).cnt;
    assert.ok(hitsBefore >= 1, 'Expected persistent rate-limit hit recorded before restart');
    await srv1.close();

    // Boot #2 (simulated process restart over the exact same file)
    const srv2 = await startServer(dbFile);
    try {
      // Stale RUNNING job should be recovered (no longer stuck in RUNNING)
      const recoveredJob = srv2.appDb.sqlite
        .prepare('SELECT status FROM automation_jobs WHERE id = ?')
        .get(staleJobId) as unknown as { status: string };
      assert.notEqual(
        recoveredJob.status,
        'RUNNING',
        'Stale RUNNING automation job must be recovered on restart'
      );

      // Expired session should be pruned on boot
      const expiredSession = srv2.appDb.sqlite
        .prepare('SELECT id FROM sessions WHERE token_hash = ?')
        .get('stale_e2e_session_hash');
      assert.equal(expiredSession, undefined, 'Expired session must be pruned on server boot');

      // Built-in automation rules must stay deduplicated (8, not 16)
      const ruleCount = (
        srv2.appDb.sqlite
          .prepare('SELECT COUNT(*) AS cnt FROM automation_rules')
          .get() as unknown as { cnt: number }
      ).cnt;
      assert.equal(ruleCount, 8, 'Built-in automation rules must not duplicate across restarts');

      // Rate limit hits persist across restarts
      const hitsAfter = (
        srv2.appDb.sqlite.prepare('SELECT COUNT(*) AS cnt FROM rate_limit_hits').get() as unknown as {
          cnt: number;
        }
      ).cnt;
      assert.ok(hitsAfter >= hitsBefore, 'Persistent rate-limit hits must survive server restart');
    } finally {
      await srv2.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('E2E backup/restore round-trip & cross-branch RBAC matrix across Modules 1-9', async () => {
  const srv = await startServer(':memory:');
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const managerCubaoToken = await srv.login('manager.cubao@roletangswerte.local');
    const cashierCubaoToken = await srv.login('cashier.cubao@roletangswerte.local');

    // Cross-branch / role RBAC matrix checks
    const protectedEndpointsForCashier = [
      '/api/finance/pnl?period=monthly',
      '/api/inventory/intelligence',
      '/api/automation/overview',
      '/api/branches/intelligence?range=30d',
      '/api/alerts/center',
      '/api/reports/snapshots',
    ];
    for (const ep of protectedEndpointsForCashier) {
      const unauth = await srv.request(ep);
      assert.equal(unauth.status, 401, `Expected 401 unauthenticated for ${ep}`);
      const cashier = await srv.request(ep, { token: cashierCubaoToken });
      assert.equal(cashier.status, 403, `Expected 403 CASHIER for ${ep}`);
    }

    // MANAGER cannot access OWNER-only automation overview
    const mgrAuto = await srv.request('/api/automation/overview', { token: managerCubaoToken });
    assert.equal(mgrAuto.status, 403);

    // OWNER can access all endpoints
    const ownerAuto = await srv.request('/api/automation/overview', { token: ownerToken });
    assert.equal(ownerAuto.status, 200);

    // Full backup snapshot export includes all new upgrade tables & restores cleanly with 0 FK errors
    const snapshot = exportDatabaseSnapshot(srv.appDb.sqlite);
    for (const requiredTable of [
      'financial_ledger',
      'branch_fund_transfers',
      'automation_rules',
      'automation_jobs',
      'automation_runs',
      'calendar_events',
      'report_snapshots',
    ]) {
      assert.ok(
        Array.isArray(snapshot.tables[requiredTable]),
        `Snapshot missing table: ${requiredTable}`
      );
    }

    const userCountBefore = snapshot.tables.users.length;
    restoreDatabaseSnapshot(srv.appDb.sqlite, snapshot);
    const userCountAfter = (
      srv.appDb.sqlite.prepare('SELECT COUNT(*) AS cnt FROM users').get() as unknown as {
        cnt: number;
      }
    ).cnt;
    assert.equal(userCountAfter, userCountBefore);

    const fkErrors = srv.appDb.sqlite.prepare('PRAGMA foreign_key_check').all();
    assert.equal(fkErrors.length, 0, 'Expected 0 foreign-key errors after restore round-trip');
  } finally {
    await srv.close();
  }
});
