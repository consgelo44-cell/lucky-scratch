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
    return { status: res.status, data, headers: res.headers };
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
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      appDb.sqlite.close();
    },
  };
}

test('Module 2: P&L computes period comparisons accurately and excludes capital & branch transfers from revenue', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const ownerRow = srv.appDb.sqlite
      .prepare('SELECT id FROM users WHERE email = ?')
      .get('owner@roletangswerte.local') as { id: number };

    // Use isolated future window 2027-05-10 (current) vs 2027-05-09 (previous) so seed data cannot interfere
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO payments (transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at)
         VALUES ('PNL-PREV-1', 1, ?, 200.00, 'CASH', 'COMPLETED', '2027-05-09 10:00:00')`
      )
      .run(ownerRow.id);
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO payments (transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at)
         VALUES ('PNL-CUR-1', 1, ?, 350.50, 'CASH', 'COMPLETED', '2027-05-10 10:00:00')`
      )
      .run(ownerRow.id);
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO payments (transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at)
         VALUES ('PNL-CUR-2', 1, ?, 149.50, 'GCASH', 'COMPLETED', '2027-05-10 11:00:00')`
      )
      .run(ownerRow.id);
    // Refunded payment MUST NOT count as completed revenue
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO payments (transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at)
         VALUES ('PNL-CUR-RF', 1, ?, 999.00, 'CASH', 'REFUNDED', '2027-05-10 12:00:00')`
      )
      .run(ownerRow.id);

    // Operating expense ₱120.25 on 2027-05-10
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO expenses (branch_id, category, description, amount, payment_source, reference_no, recorded_by_user_id, created_at)
         VALUES (1, 'Supplies', 'Paper rolls', 120.25, 'CASH_DRAWER', 'EXP-PNL-1', ?, '2027-05-10 13:00:00')`
      )
      .run(ownerRow.id);

    // Non-operating capital inflow ₱10,000 + branch transfer ₱2,500 on 2027-05-10 (must NOT inflate revenue)
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO capital_movements (movement_type, branch_id, amount, direction, reference_no, notes, recorded_by_user_id, created_at)
         VALUES ('OWNER_INVESTMENT', 1, 10000.00, 'INFLOW', 'CAP-PNL-1', 'Capital injection', ?, '2027-05-10 09:00:00')`
      )
      .run(ownerRow.id);
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO branch_fund_transfers (reference_no, transfer_kind, from_branch_id, to_branch_id, payment_channel, amount_centavos, amount, notes, recorded_by_user_id, created_at)
         VALUES ('TRF-PNL-1', 'BRANCH_TRANSFER', 2, 1, 'GCASH', 250000, 2500.00, 'Float move', ?, '2027-05-10 09:30:00')`
      )
      .run(ownerRow.id);

    const res = await srv.request('/api/finance/pnl?period=daily&branchId=1&date=2027-05-10', {
      token: ownerToken,
    });
    assert.equal(res.status, 200);
    const pnl = res.data.pnl;

    assert.equal(pnl.current.revenue, 500);
    assert.equal(pnl.current.cashRevenue, 350.5);
    assert.equal(pnl.current.gcashRevenue, 149.5);
    assert.equal(pnl.current.plays, 2);
    assert.equal(pnl.current.operatingExpenses, 120.25);
    assert.equal(pnl.current.netProfit, 379.75);
    assert.equal(pnl.current.capitalInflows, 10000);
    assert.equal(pnl.current.branchTransfersIn, 2500);

    // Prior day comparison
    assert.equal(pnl.previous.revenue, 200);
    assert.equal(pnl.comparison.revenue.delta, 300);
    assert.equal(pnl.comparison.revenue.deltaPercent, 150);

    // 4 quickRollups always returned
    assert.equal(pnl.quickRollups.length, 4);
    assert.deepEqual(
      pnl.quickRollups.map((r: { period: string }) => r.period),
      ['daily', 'weekly', 'monthly', 'annual']
    );
  } finally {
    await srv.close();
  }
});

test('Module 2: P&L flags unusual expenses and closed cash drawer discrepancies accurately', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const ownerRow = srv.appDb.sqlite
      .prepare('SELECT id FROM users WHERE email = ?')
      .get('owner@roletangswerte.local') as { id: number };

    // Large single expense (₱3,500 >= ₱2,000 threshold) -> triggers UNUSUAL_EXPENSE + NEGATIVE_NET_PROFIT
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO expenses (branch_id, category, description, amount, payment_source, reference_no, recorded_by_user_id, created_at)
         VALUES (1, 'Maintenance & Repair', 'Emergency wheel motor', 3500.00, 'OWNER_DIRECT', 'EXP-BIG-1', ?, '2027-06-15 10:00:00')`
      )
      .run(ownerRow.id);

    // Closed cash session with -₱120 shortage -> triggers CASH_DISCREPANCY
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO cash_sessions (
           branch_id, opened_by_user_id, closed_by_user_id, opening_cash,
           expected_closing_cash, actual_closing_cash, discrepancy_amount,
           discrepancy_reason, status, opened_at, closed_at
         ) VALUES (1, ?, ?, 500, 500, 380, -120, 'Short on bills', 'CLOSED', '2027-06-15 08:00:00', '2027-06-15 20:00:00')`
      )
      .run(ownerRow.id, ownerRow.id);

    const res = await srv.request(
      '/api/finance/pnl?period=daily&branchId=1&date=2027-06-15',
      { token: ownerToken }
    );
    assert.equal(res.status, 200);
    const codes = new Set(res.data.pnl.warnings.map((w: { code: string }) => w.code));
    assert.ok(codes.has('UNUSUAL_EXPENSE'));
    assert.ok(codes.has('CASH_DISCREPANCY'));
    assert.ok(codes.has('NEGATIVE_NET_PROFIT'));

    const kinds = new Set(
      res.data.pnl.unusualTransactions.map((u: { kind: string }) => u.kind)
    );
    assert.ok(kinds.has('EXPENSE'));
    assert.ok(kinds.has('DISCREPANCY'));
  } finally {
    await srv.close();
  }
});

test('Module 2: P&L enforces RBAC (CASHIER blocked, MANAGER branch-isolated) and exports CSV safely', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const mgrCubaoToken = await srv.login('manager.cubao@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');

    // Cashier blocked
    const cRes = await srv.request('/api/finance/pnl?period=monthly', { token: cashierToken });
    assert.equal(cRes.status, 403);

    // Manager blocked from other branch (branch 2)
    const crossRes = await srv.request('/api/finance/pnl?period=monthly&branchId=2', {
      token: mgrCubaoToken,
    });
    assert.equal(crossRes.status, 403);

    // Manager allowed for own branch (branch 1) and default query only returns branch 1
    const ownRes = await srv.request('/api/finance/pnl?period=monthly', {
      token: mgrCubaoToken,
    });
    assert.equal(ownRes.status, 200);
    assert.equal(ownRes.data.pnl.branchBreakdown.length, 1);
    assert.equal(ownRes.data.pnl.branchBreakdown[0].branchId, 1);

    // Formula-safe CSV export
    const csvRes = await srv.request('/api/finance/pnl/export.csv?period=annual', {
      token: ownerToken,
    });
    assert.equal(csvRes.status, 200);
    assert.match(String(csvRes.headers.get('content-type')), /text\/csv/);
    assert.match(String(csvRes.data), /Completed Revenue \(PHP\)/);
    assert.match(String(csvRes.data), /Net Operating Profit \(PHP\)/);
    assert.match(String(csvRes.data), /BRANCH_PNL/);
  } finally {
    await srv.close();
  }
});

test('Module 2: P&L includes Scratch-to-Reveal main rewards, consolation candies, and Santa Bonus spins', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const ownerRow = srv.appDb.sqlite
      .prepare('SELECT id FROM users WHERE email = ?')
      .get('owner@roletangswerte.local') as { id: number };
    const batchRow = srv.appDb.sqlite
      .prepare('SELECT id, game_set_id FROM scratch_batches WHERE branch_id = 1 LIMIT 1')
      .get() as { id: number; game_set_id: number };

    // Two ₱5.00 Scratch payments on isolated date 2027-07-20 -> ₱10.00 revenue
    const p1 = srv.appDb.sqlite
      .prepare(
        `INSERT INTO payments (transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at)
         VALUES ('SCR-PNL-1', 1, ?, 5.00, 'CASH', 'COMPLETED', '2027-07-20 10:00:00')`
      )
      .run(ownerRow.id).lastInsertRowid as number;
    const p2 = srv.appDb.sqlite
      .prepare(
        `INSERT INTO payments (transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at)
         VALUES ('SCR-PNL-2', 1, ?, 5.00, 'GCASH', 'COMPLETED', '2027-07-20 10:05:00')`
      )
      .run(ownerRow.id).lastInsertRowid as number;

    // Play 1: CLAIMED consolation candy (3 × ₱0.35 = ₱1.05)
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO scratch_plays (
           play_code, idempotency_key, batch_id, game_set_id, branch_id,
           category_snapshot, play_mode, status, cashier_user_id, payment_id,
           payment_method, price_centavos, outcome_type, reward_name_snapshot,
           reward_quantity, reward_unit_cost_centavos, reward_total_cost_centavos
         ) VALUES ('SP-PNL-1', 'idk-sp-pnl-1', ?, ?, 1, 'ADULT', 'PACKAGE_3', 'CLAIMED', ?, ?, 'CASH', 500, 'LOSS_CONSOLATION', 'Fruit Candy', 3, 35, 105)`
      )
      .run(batchRow.id, batchRow.game_set_id, ownerRow.id, p1);

    // Play 2: REVEALED Santa Bonus (scratchEngine mirrors spin cost 300 into scratch_plays — must NOT double-count with scratch_santa_spins)
    const play2Id = srv.appDb.sqlite
      .prepare(
        `INSERT INTO scratch_plays (
           play_code, idempotency_key, batch_id, game_set_id, branch_id,
           category_snapshot, play_mode, status, cashier_user_id, payment_id,
           payment_method, price_centavos, outcome_type, reward_name_snapshot,
           reward_quantity, reward_unit_cost_centavos, reward_total_cost_centavos,
           santa_bonus_status
         ) VALUES ('SP-PNL-2', 'idk-sp-pnl-2', ?, ?, 1, 'ADULT', 'PACKAGE_3', 'REVEALED', ?, ?, 'GCASH', 500, 'SANTA_BONUS', 'Mini Toy Car', 1, 300, 300, 'SPUN')`
      )
      .run(batchRow.id, batchRow.game_set_id, ownerRow.id, p2).lastInsertRowid as number;

    srv.appDb.sqlite
      .prepare(
        `INSERT INTO scratch_santa_spins (
           scratch_play_id, batch_id, branch_id, spin_code,
           prize_name_snapshot, unit_cost_centavos, status, spun_by_user_id
         ) VALUES (?, ?, 1, 'SANTA-PNL-1', 'Mini Toy Car', 300, 'SPUN', ?)`
      )
      .run(play2Id, batchRow.id, ownerRow.id);

    const res = await srv.request('/api/finance/pnl?period=daily&branchId=1&date=2027-07-20', {
      token: ownerToken,
    });
    assert.equal(res.status, 200);
    const { current, series } = res.data.pnl;
    assert.equal(current.revenue, 10);
    assert.equal(current.rewardCost, 4.05);
    assert.equal(current.releasedRewardCost, 1.05);
    assert.equal(current.pendingRewardCost, 3);
    assert.equal(current.pendingRewardCount, 1);
    assert.equal(current.grossProfit, 5.95);
    assert.equal(current.netProfit, 5.95);
    assert.equal(current.netMarginPct, 59.5);
    assert.equal(current.payoutRatioPct, 40.5);

    const dayBucket = series.find((s: { bucket: string }) => s.bucket === '2027-07-20');
    assert.ok(dayBucket);
    assert.equal(dayBucket.rewardCost, 4.05);
    assert.equal(dayBucket.netProfit, 5.95);
  } finally {
    await srv.close();
  }
});

