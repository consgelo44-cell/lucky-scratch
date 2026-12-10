import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer } from '../server.ts';
import { DEV_DEMO_PASSWORD } from './seed.ts';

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

test('Branch Intelligence enforces RBAC (401 unauth, 403 cashier, branch-isolated manager, full owner)', async () => {
  const srv = await startTestServer();
  try {
    const unauth = await srv.request('/api/branches/intelligence');
    assert.equal(unauth.status, 401);

    const ownerToken = await srv.login('owner@roletangswerte.local');
    const managerToken = await srv.login('manager.cubao@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');

    const cashierRes = await srv.request('/api/branches/intelligence', { token: cashierToken });
    assert.equal(cashierRes.status, 403);

    const cashierCsv = await srv.request('/api/branches/intelligence/export.csv', {
      token: cashierToken,
    });
    assert.equal(cashierCsv.status, 403);

    const ownerRes = await srv.request('/api/branches/intelligence?range=all&sortBy=revenue', {
      token: ownerToken,
    });
    assert.equal(ownerRes.status, 200);
    assert.ok(ownerRes.data.branches.length >= 2);
    assert.equal(ownerRes.data.isolationChecks.length, 5);

    // Manager only sees their assigned branch (Cubao)
    const mgrRes = await srv.request('/api/branches/intelligence?range=all', {
      token: managerToken,
    });
    assert.equal(mgrRes.status, 200);
    assert.equal(mgrRes.data.branches.length, 1);
    assert.ok(mgrRes.data.branches[0].name.toLowerCase().includes('cubao'));
  } finally {
    await srv.close();
  }
});

test('Branch Intelligence excludes inter-branch transfers from consolidated revenue and exports formula-safe CSV', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');

    const before = await srv.request('/api/branches/intelligence?range=30d', {
      token: ownerToken,
    });
    assert.equal(before.status, 200);
    const revBefore = before.data.consolidated.revenue as number;

    const branches = srv.appDb.sqlite
      .prepare(`SELECT id FROM branches ORDER BY id ASC`)
      .all() as unknown as Array<{ id: number }>;
    assert.ok(branches.length >= 2);

    // Record an inter-branch fund transfer via real Module 1 API
    const transferRes = await srv.request('/api/finance/branch-transfers', {
      method: 'POST',
      token: ownerToken,
      body: {
        transferKind: 'BRANCH_TRANSFER',
        fromBranchId: branches[0].id,
        toBranchId: branches[1].id,
        paymentChannel: 'CASH_DRAWER',
        amount: 2500,
        notes: 'Float rebalance test',
        idempotencyKey: 'bi-test-transfer-001',
      },
    });
    assert.equal(transferRes.status, 201);

    const after = await srv.request('/api/branches/intelligence?range=30d', {
      token: ownerToken,
    });
    assert.equal(after.status, 200);
    assert.equal(after.data.consolidated.revenue, revBefore); // Must NOT inflate revenue
    assert.ok(after.data.consolidated.fundTransfersVolume >= 2500);
    assert.ok(after.data.recentFundTransfers.length >= 1);

    const pairingCheck = after.data.isolationChecks.find(
      (c: { key: string }) => c.key === 'branch_transfer_pairing'
    );
    assert.equal(pairingCheck.status, 'PASS');

    // CSV export succeeds with proper headers
    const csvRes = await srv.request('/api/branches/intelligence/export.csv?range=30d', {
      token: ownerToken,
    });
    assert.equal(csvRes.status, 200);
    assert.ok(typeof csvRes.data === 'string');
    assert.ok(csvRes.data.includes('Health Score'));
    assert.ok(csvRes.data.includes('Fund Transfers In (PHP)'));
  } finally {
    await srv.close();
  }
});
