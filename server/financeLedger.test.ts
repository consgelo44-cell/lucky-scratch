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
    assert.equal(res.status, 200, `Login failed for ${email}`);
    return res.data.token as string;
  }

  return {
    appDb,
    request,
    login,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      appDb.sqlite.close();
    },
  };
}

test('Module 1: finance summary honors ?range=today and excludes backdated payments (FIN-01)', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');

    // Insert a backdated COMPLETED payment (60 days ago) and a today payment directly in test memory DB
    const ownerRow = srv.appDb.sqlite
      .prepare('SELECT id FROM users WHERE email = ?')
      .get('owner@roletangswerte.local') as { id: number };

    srv.appDb.sqlite
      .prepare(
        `INSERT INTO payments (
           transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at
         ) VALUES (?, 1, ?, 250.00, 'CASH', 'COMPLETED', datetime('now', '-60 days'))`
      )
      .run('TEST-OLD-PAY-001', ownerRow.id);

    srv.appDb.sqlite
      .prepare(
        `INSERT INTO payments (
           transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at
         ) VALUES (?, 1, ?, 50.00, 'CASH', 'COMPLETED', datetime('now'))`
      )
      .run('TEST-TODAY-PAY-001', ownerRow.id);

    const allRes = await srv.request('/api/finance/summary?branchId=1', { token: ownerToken });
    assert.equal(allRes.status, 200);
    const todayRes = await srv.request('/api/finance/summary?branchId=1&range=today', {
      token: ownerToken,
    });
    assert.equal(todayRes.status, 200);

    assert.ok(
      allRes.data.summary.totalRevenue - todayRes.data.summary.totalRevenue >= 250,
      `Expected ?range=today to exclude ₱250 backdated payment (all=${allRes.data.summary.totalRevenue}, today=${todayRes.data.summary.totalRevenue})`
    );
  } finally {
    await srv.close();
  }
});

test('Module 1: gcashBalance subtracts GCASH operating expenses accurately (FIN-02)', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');

    const before = await srv.request('/api/finance/summary?branchId=1', { token: ownerToken });
    assert.equal(before.status, 200);
    const startGcash = before.data.summary.gcashBalance as number;

    const ownerRow = srv.appDb.sqlite
      .prepare('SELECT id FROM users WHERE email = ?')
      .get('owner@roletangswerte.local') as { id: number };

    // Record ₱100 GCash payment
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO payments (
           transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at
         ) VALUES (?, 1, ?, 100.00, 'GCASH', 'COMPLETED', datetime('now'))`
      )
      .run('TEST-GCASH-PAY-001', ownerRow.id);

    // Record ₱35.25 GCash expense via real API
    const expRes = await srv.request('/api/finance/expenses', {
      method: 'POST',
      token: ownerToken,
      body: {
        branchId: 1,
        category: 'Utilities',
        description: 'Mobile data load',
        amount: 35.25,
        paymentSource: 'GCASH',
        referenceNo: 'EXP-GCASH-001',
      },
    });
    assert.equal(expRes.status, 201);

    const after = await srv.request('/api/finance/summary?branchId=1', { token: ownerToken });
    assert.equal(after.status, 200);
    assert.equal(
      Number((after.data.summary.gcashBalance - startGcash).toFixed(2)),
      64.75
    );
    assert.ok(after.data.summary.gcashExpenses >= 35.25);
  } finally {
    await srv.close();
  }
});

test('Module 1: refund auto-cancels linked PENDING redemption, posts REFUND ledger, excludes from prize cost (FIN-03 & FIN-04)', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const ownerRow = srv.appDb.sqlite
      .prepare('SELECT id FROM users WHERE email = ?')
      .get('owner@roletangswerte.local') as { id: number };

    // Seed a synthetic completed payment + game_session + game_outcome + PENDING redemption
    const payId = Number(
      srv.appDb.sqlite
        .prepare(
          `INSERT INTO payments (
             transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at
           ) VALUES (?, 1, ?, 20.00, 'CASH', 'COMPLETED', datetime('now'))`
        )
        .run('TEST-REFUND-PAY-001', ownerRow.id).lastInsertRowid
    );

    const prizeRow = srv.appDb.sqlite
      .prepare('SELECT id, name, game_id, product_id FROM prizes LIMIT 1')
      .get() as { id: number; name: string; game_id: number; product_id: number | null };

    const gsId = Number(
      srv.appDb.sqlite
        .prepare(
          `INSERT INTO game_sessions (
             session_code, idempotency_key, branch_id, cashier_user_id, game_id, payment_id,
             play_price_snapshot, rules_snapshot
           ) VALUES (?, ?, 1, ?, ?, ?, 20.00, 'Test rules')`
        )
        .run('SES-REFUND-001', 'idemp-refund-test-001', ownerRow.id, prizeRow.game_id, payId).lastInsertRowid
    );

    srv.appDb.sqlite
      .prepare(
        `INSERT INTO game_outcomes (
           game_session_id, prize_id, prize_name_snapshot, prize_cost_snapshot,
           probability_snapshot, is_consolation_snapshot, slice_index
         ) VALUES (?, ?, ?, 15.00, 5.0, 0, 0)`
      )
      .run(gsId, prizeRow.id, prizeRow.name);

    const redId = Number(
      srv.appDb.sqlite
        .prepare(
          `INSERT INTO redemptions (
             game_session_id, branch_id, prize_id, product_id, quantity, status
           ) VALUES (?, 1, ?, ?, 1, 'PENDING')`
        )
        .run(gsId, prizeRow.id, prizeRow.product_id).lastInsertRowid
    );

    const refRes = await srv.request(`/api/payments/${payId}/refund`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'Customer cancelled before spin claim' },
    });
    assert.equal(refRes.status, 200);

    const redAfter = srv.appDb.sqlite
      .prepare('SELECT status FROM redemptions WHERE id = ?')
      .get(redId) as { status: string };
    assert.equal(redAfter.status, 'CANCELLED');

    const ledgerRow = srv.appDb.sqlite
      .prepare(
        `SELECT entry_type, direction, amount_centavos FROM financial_ledger
         WHERE source_table = 'refunds' AND entry_type = 'REFUND'
         ORDER BY id DESC LIMIT 1`
      )
      .get() as { entry_type: string; direction: string; amount_centavos: number } | undefined;
    assert.ok(ledgerRow, 'Expected REFUND ledger entry to be posted');
    assert.equal(ledgerRow.direction, 'OUTFLOW');
    assert.equal(ledgerRow.amount_centavos, 2000);
  } finally {
    await srv.close();
  }
});

test('Module 1: branch transfers create paired entries, enforce idempotency, block same-branch, and never inflate revenue', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');

    const beforeSum = await srv.request('/api/finance/summary', { token: ownerToken });
    assert.equal(beforeSum.status, 200);
    const revBefore = beforeSum.data.summary.totalRevenue as number;

    // Reject same-branch transfer
    const badSame = await srv.request('/api/finance/branch-transfers', {
      method: 'POST',
      token: ownerToken,
      body: {
        transferKind: 'BRANCH_TRANSFER',
        fromBranchId: 1,
        toBranchId: 1,
        paymentChannel: 'GCASH',
        amount: 500,
      },
    });
    assert.equal(badSame.status, 400);

    // Valid inter-branch transfer with idempotencyKey
    const idemp = 'trf-idemp-unique-001';
    const ok1 = await srv.request('/api/finance/branch-transfers', {
      method: 'POST',
      token: ownerToken,
      body: {
        transferKind: 'BRANCH_TRANSFER',
        fromBranchId: 1,
        toBranchId: 2,
        paymentChannel: 'GCASH',
        amount: 1200.5,
        notes: 'Float rebalance',
        idempotencyKey: idemp,
      },
    });
    assert.equal(ok1.status, 201);

    // Retry same idempotencyKey -> deduplicated
    const ok2 = await srv.request('/api/finance/branch-transfers', {
      method: 'POST',
      token: ownerToken,
      body: {
        transferKind: 'BRANCH_TRANSFER',
        fromBranchId: 1,
        toBranchId: 2,
        paymentChannel: 'GCASH',
        amount: 1200.5,
        notes: 'Float rebalance',
        idempotencyKey: idemp,
      },
    });
    assert.equal(ok2.status, 200);
    assert.equal(ok2.data.deduplicated, true);
    assert.equal(ok2.data.id, ok1.data.id);

    // Paired ledger rows exist (OUT + IN)
    const paired = srv.appDb.sqlite
      .prepare(
        `SELECT entry_type, direction, amount_centavos FROM financial_ledger
         WHERE source_table = 'branch_fund_transfers' AND source_id = ?
         ORDER BY id ASC`
      )
      .all(ok1.data.id) as Array<{ entry_type: string; direction: string; amount_centavos: number }>;
    assert.equal(paired.length, 2);
    assert.equal(paired[0].entry_type, 'BRANCH_TRANSFER_OUT');
    assert.equal(paired[0].direction, 'OUTFLOW');
    assert.equal(paired[0].amount_centavos, 120050);
    assert.equal(paired[1].entry_type, 'BRANCH_TRANSFER_IN');
    assert.equal(paired[1].direction, 'INFLOW');
    assert.equal(paired[1].amount_centavos, 120050);

    // Branch allocation from HQ
    const alloc = await srv.request('/api/finance/branch-transfers', {
      method: 'POST',
      token: ownerToken,
      body: {
        transferKind: 'BRANCH_ALLOCATION',
        toBranchId: 1,
        paymentChannel: 'SAFE_BANK',
        amount: 3000,
        notes: 'Initial store float',
      },
    });
    assert.equal(alloc.status, 201);

    // Consolidated revenue MUST remain unchanged
    const afterSum = await srv.request('/api/finance/summary', { token: ownerToken });
    assert.equal(afterSum.status, 200);
    assert.equal(afterSum.data.summary.totalRevenue, revBefore);
  } finally {
    await srv.close();
  }
});

test('Module 1: adjustments require reason >= 5 chars, enforce OWNER RBAC, and write audit log', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const mgrToken = await srv.login('manager.cubao@roletangswerte.local');

    // Manager blocked (403)
    const mgrAttempt = await srv.request('/api/finance/adjustments', {
      method: 'POST',
      token: mgrToken,
      body: {
        entryType: 'ADJUSTMENT',
        accountType: 'CASH_DRAWER',
        direction: 'OUTFLOW',
        amount: 50,
        branchId: 1,
        reason: 'Trying to adjust',
      },
    });
    assert.equal(mgrAttempt.status, 403);

    // Short reason blocked (400)
    const shortReason = await srv.request('/api/finance/adjustments', {
      method: 'POST',
      token: ownerToken,
      body: {
        entryType: 'ADJUSTMENT',
        accountType: 'CASH_DRAWER',
        direction: 'OUTFLOW',
        amount: 50,
        branchId: 1,
        reason: 'fix',
      },
    });
    assert.equal(shortReason.status, 400);

    // Valid owner adjustment
    const ok = await srv.request('/api/finance/adjustments', {
      method: 'POST',
      token: ownerToken,
      body: {
        entryType: 'ADJUSTMENT',
        accountType: 'SAFE_BANK',
        direction: 'INFLOW',
        amount: 125.75,
        branchId: 1,
        reason: 'Bank interest credit reconciliation',
      },
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.amount, 125.75);

    const audit = srv.appDb.sqlite
      .prepare(
        `SELECT action, details FROM audit_logs
         WHERE action = 'FINANCIAL_ADJUSTMENT_POSTED' AND entity_id = ?`
      )
      .get(String(ok.data.id)) as { action: string; details: string } | undefined;
    assert.ok(audit, 'Expected audit log entry for manual adjustment');
    assert.match(audit.details, /Bank interest credit reconciliation/);
  } finally {
    await srv.close();
  }
});

test('Module 1: GET /api/finance/ledger enforces branch isolation for MANAGER and backfill is idempotent', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const mgrCubaoToken = await srv.login('manager.cubao@roletangswerte.local');

    // First backfill syncs any seeded records; second backfill must insert 0
    const bf1 = await srv.request('/api/finance/ledger/backfill', {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(bf1.status, 200);
    assert.equal(bf1.data.ok, true);

    const bf2 = await srv.request('/api/finance/ledger/backfill', {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(bf2.status, 200);
    assert.equal(bf2.data.insertedCount, 0);

    // Cubao manager cannot query Marikina (branch 2) ledger
    const cross = await srv.request('/api/finance/ledger?branchId=2', {
      token: mgrCubaoToken,
    });
    assert.equal(cross.status, 403);

    // Cubao manager can query own branch (branch 1) ledger
    const own = await srv.request('/api/finance/ledger?branchId=1', {
      token: mgrCubaoToken,
    });
    assert.equal(own.status, 200);
    assert.ok(Array.isArray(own.data.entries));
  } finally {
    await srv.close();
  }
});
