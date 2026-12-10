import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer } from '../server.ts';
import { DEV_DEMO_PASSWORD } from './seed.ts';
import { addDaysIso, getTodayIsoInTimezone } from '../src/shared/calendarHelpers.ts';

async function startTestServer() {
  const { app, appDb } = await createServer({ dbPath: ':memory:' });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(
    path: string,
    opts?: { method?: string; token?: string; body?: unknown }
  ) {
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts?.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(opts?.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? await res.json()
      : await res.text();
    return { status: res.status, data };
  }

  async function login(email: string) {
    const res = await request('/api/auth/login', {
      method: 'POST',
      body: { email, password: DEV_DEMO_PASSWORD },
    });
    assert.equal(res.status, 200);
    return res.data.token as string;
  }

  return {
    appDb,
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

test('Alert Center runs deduplicated unified scan, enforces manager isolation, and supports bulk-read', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const managerToken = await srv.login('manager.cubao@roletangswerte.local');
    const todayIso = getTodayIsoInTimezone('Asia/Manila');

    // Insert a failed automation job (global) and an overdue calendar task (branch 1)
    const rule = srv.appDb.sqlite
      .prepare(`SELECT id FROM automation_rules LIMIT 1`)
      .get() as { id: number };
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO automation_jobs (rule_id, status, attempts, max_retries, last_error, finished_at)
         VALUES (?, 'FAILED', 3, 3, 'Simulated timeout', datetime('now'))`
      )
      .run(rule.id);

    const branch1 = (
      srv.appDb.sqlite.prepare(`SELECT id FROM branches ORDER BY id ASC LIMIT 1`).get() as {
        id: number;
      }
    ).id;
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO calendar_events (title, category, priority, status, branch_id, start_date, end_date)
         VALUES ('Overdue Branch Check', 'OPERATION', 'HIGH', 'SCHEDULED', ?, ?, ?)`
      )
      .run(branch1, addDaysIso(todayIso, -1), addDaysIso(todayIso, -1));

    // Run unified alert scan as OWNER -> creates alerts
    const scan1 = await srv.request('/api/alerts/scan', { method: 'POST', token: ownerToken });
    assert.equal(scan1.status, 200);
    assert.ok(scan1.data.failedAutomationAlerts >= 1);
    assert.ok(scan1.data.calendarAlerts >= 1);

    // Re-running immediately creates 0 duplicates
    const scan2 = await srv.request('/api/alerts/scan', { method: 'POST', token: ownerToken });
    assert.equal(scan2.status, 200);
    assert.equal(scan2.data.totalCreated, 0);

    // Manager Alert Center MUST NOT expose global (branch_id IS NULL) automation failure alerts
    const mgrAlerts = await srv.request('/api/alerts/center', { token: managerToken });
    assert.equal(mgrAlerts.status, 200);
    assert.equal(
      mgrAlerts.data.alerts.some((a: { branchId: number | null }) => a.branchId === null),
      false
    );

    // Bulk mark read as manager updates only manager's branch alerts
    const bulkRes = await srv.request('/api/alerts/bulk-read', {
      method: 'POST',
      token: managerToken,
      body: { category: 'CALENDAR' },
    });
    assert.equal(bulkRes.status, 200);
    assert.ok(bulkRes.data.updated >= 1);
  } finally {
    await srv.close();
  }
});

test('Report Snapshots persist frozen KPIs, block duplicate snapshotKey (409), enforce branch RBAC, and download CSV', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const managerToken = await srv.login('manager.cubao@roletangswerte.local');

    // Owner generates consolidated MONTHLY_PNL snapshot
    const snap1 = await srv.request('/api/reports/snapshots', {
      method: 'POST',
      token: ownerToken,
      body: {
        reportType: 'MONTHLY_PNL',
        snapshotKey: 'monthly-pnl-2026-12-test',
      },
    });
    assert.equal(snap1.status, 201);
    const consolidatedId = snap1.data.snapshot.id as number;
    assert.ok(typeof snap1.data.snapshot.summary.revenue === 'number');

    // Duplicate snapshotKey rejected with 409
    const dup = await srv.request('/api/reports/snapshots', {
      method: 'POST',
      token: ownerToken,
      body: {
        reportType: 'MONTHLY_PNL',
        snapshotKey: 'monthly-pnl-2026-12-test',
      },
    });
    assert.equal(dup.status, 409);

    // Manager cannot download OWNER consolidated snapshot (403)
    const mgrDlConsolidated = await srv.request(
      `/api/reports/snapshots/${consolidatedId}/download.csv`,
      { token: managerToken }
    );
    assert.equal(mgrDlConsolidated.status, 403);

    // Manager can generate & download own branch INVENTORY_HEALTH snapshot
    const mgrSnap = await srv.request('/api/reports/snapshots', {
      method: 'POST',
      token: managerToken,
      body: { reportType: 'INVENTORY_HEALTH' },
    });
    assert.equal(mgrSnap.status, 201);

    const mgrCsv = await srv.request(
      `/api/reports/snapshots/${mgrSnap.data.snapshot.id}/download.csv`,
      { token: managerToken }
    );
    assert.equal(mgrCsv.status, 200);
    assert.ok(typeof mgrCsv.data === 'string' && mgrCsv.data.includes('SKU'));

    // Manager cannot delete snapshot (403); Owner can (200)
    const mgrDel = await srv.request(`/api/reports/snapshots/${mgrSnap.data.snapshot.id}`, {
      method: 'DELETE',
      token: managerToken,
    });
    assert.equal(mgrDel.status, 403);

    const ownerDel = await srv.request(`/api/reports/snapshots/${consolidatedId}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(ownerDel.status, 200);
  } finally {
    await srv.close();
  }
});

test('Alert Center and Report Snapshots block unauthenticated (401) and CASHIER (403) callers', async () => {
  const srv = await startTestServer();
  try {
    assert.equal((await srv.request('/api/alerts/center')).status, 401);
    assert.equal((await srv.request('/api/reports/snapshots')).status, 401);

    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');
    assert.equal((await srv.request('/api/alerts/center', { token: cashierToken })).status, 403);
    assert.equal(
      (await srv.request('/api/alerts/scan', { method: 'POST', token: cashierToken })).status,
      403
    );
    assert.equal(
      (await srv.request('/api/reports/snapshots', { token: cashierToken })).status,
      403
    );
    assert.equal(
      (
        await srv.request('/api/reports/snapshots', {
          method: 'POST',
          token: cashierToken,
          body: { reportType: 'DAILY_EXECUTIVE' },
        })
      ).status,
      403
    );
  } finally {
    await srv.close();
  }
});
