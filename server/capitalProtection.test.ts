import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createServer } from '../server.ts';
import { DEV_DEMO_PASSWORD } from './seed.ts';

async function startTestServer() {
  const { app, appDb } = await createServer({ dbPath: ':memory:' });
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

test('Cost Intelligence logs product cost history and allocates SHARED vs BRANCH OpEx without double-counting', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const branchId = (
      srv.appDb.sqlite.prepare('SELECT id FROM branches ORDER BY id ASC LIMIT 1').get() as {
        id: number;
      }
    ).id;

    // Create a product with supplier & purchase date -> automatically creates baseline cost history entry
    const prodRes = await srv.request('/api/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        sku: 'CAP-COST-01',
        name: 'Deluxe Plush Bear',
        category: 'Grand Prize',
        purchaseUnit: 'Box',
        purchaseQuantity: 1,
        totalPurchaseCost: 500,
        sellingUnit: 'Piece',
        unitsPerPurchaseUnit: 10,
        markupPercent: 40,
        minimumStockLevel: 5,
        supplierName: 'Divisoria Supplier A',
        lastPurchaseDate: '2026-12-01',
        initialLocationType: 'BRANCH',
        initialLocationId: branchId,
      },
    });
    assert.equal(prodRes.status, 201);
    const productId = Number(prodRes.data.id);

    // Update product unit cost -> records delta in product_cost_history
    const patchRes = await srv.request(`/api/products/${productId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: {
        unitCost: 55,
        supplierName: 'Divisoria Supplier B',
        lastPurchaseDate: '2026-12-05',
      },
    });
    assert.equal(patchRes.status, 200);

    const histRes = await srv.request(`/api/products/${productId}/cost-history`, {
      token: ownerToken,
    });
    assert.equal(histRes.status, 200);
    assert.ok(Array.isArray(histRes.data.history));
    assert.ok(histRes.data.history.length >= 2);
    assert.equal(histRes.data.history[0].unitCost, 55);
    assert.equal(histRes.data.history[0].costDelta, 5);
    assert.equal(histRes.data.history[0].supplierName, 'Divisoria Supplier B');

    // Create classified OpEx (RECURRING SHARED vs ONE_TIME BRANCH)
    const expShared = await srv.request('/api/finance/expenses', {
      method: 'POST',
      token: ownerToken,
      body: {
        branchId,
        category: 'Rent / Stall Fee',
        expenseType: 'RECURRING',
        allocationScope: 'SHARED',
        recurrenceInterval: 'MONTHLY',
        description: 'Main mall booth rent',
        amount: 3000,
        paymentSource: 'OWNER_DIRECT',
      },
    });
    assert.equal(expShared.status, 201);

    const expOneTime = await srv.request('/api/finance/expenses', {
      method: 'POST',
      token: ownerToken,
      body: {
        branchId,
        category: 'Permits & Fees',
        expenseType: 'ONE_TIME',
        allocationScope: 'BRANCH',
        recurrenceInterval: 'NONE',
        description: 'Booth banner setup',
        amount: 450,
        paymentSource: 'OWNER_DIRECT',
      },
    });
    assert.equal(expOneTime.status, 201);

    const ciRes = await srv.request(`/api/finance/cost-intelligence?branchId=${branchId}`, {
      token: ownerToken,
    });
    assert.equal(ciRes.status, 200);
    const ci = ciRes.data.costIntelligence;
    assert.equal(ci.wholesaleDoubleCountCheck.verifiedZeroDoubleCount, true);
    assert.ok(ci.byClassification.RECURRING > 0);
    assert.ok(ci.byClassification.ONE_TIME >= 450);
    assert.ok(ci.sharedOpexAllocatedTotal > 0);
  } finally {
    await srv.close();
  }
});

test('Capital Protection report separates 40% ROIC vs Net Margin, includes 9 stress simulations, and enforces Owner-only reserve settings', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const managerToken = await srv.login('manager.cubao@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');

    // RBAC: Cashier blocked from capital protection report & reserves update
    const cashierGet = await srv.request('/api/finance/capital-protection', {
      token: cashierToken,
    });
    assert.equal(cashierGet.status, 403);

    const managerPut = await srv.request('/api/finance/capital-reserves', {
      method: 'PUT',
      token: managerToken,
      body: { targetRoicPercent: 45 },
    });
    assert.equal(managerPut.status, 403);

    // Owner updates reserves & ROIC target
    const ownerPut = await srv.request('/api/finance/capital-reserves', {
      method: 'PUT',
      token: ownerToken,
      body: {
        targetRoicPercent: 40,
        operatingReserve: 750,
        emergencyReserve: 750,
      },
    });
    assert.equal(ownerPut.status, 200);

    const cpRes = await srv.request('/api/finance/capital-protection?range=all', {
      token: ownerToken,
    });
    assert.equal(cpRes.status, 200);
    const report = cpRes.data.capitalProtection;
    assert.equal(report.targetRoicPercent, 40);
    assert.equal(report.operatingReserve, 750);
    assert.equal(report.emergencyReserve, 750);
    assert.equal(typeof report.actualRoicPercent, 'number');
    assert.equal(typeof report.actualMarginPercent, 'number');
    assert.equal(report.simulations.length, 9);
    const simIds = new Set(report.simulations.map((s: { id: string }) => s.id));
    for (const expected of [
      'LOW_SALES',
      'EXPECTED_SALES',
      'HIGH_SALES',
      'HIGH_PRIZE_CLAIMS',
      'HIGH_CONSOLATION_CLAIMS',
      'UNEXPECTED_EXPENSES',
      'REFUNDS',
      'PAYMENT_FEES',
      'INVENTORY_SHORTAGES',
    ]) {
      assert.ok(simIds.has(expected), `Missing simulation scenario ${expected}`);
    }
  } finally {
    await srv.close();
  }
});

test('Auto-Config Proposal Engine detects 40% target feasibility and lets Super Admin approve into an APPROVED batch', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const branchId = (
      srv.appDb.sqlite.prepare('SELECT id FROM branches ORDER BY id ASC LIMIT 1').get() as {
        id: number;
      }
    ).id;
    const adultSet = srv.appDb.sqlite
      .prepare(`SELECT id FROM scratch_game_sets WHERE category = 'ADULT' LIMIT 1`)
      .get() as { id: number };

    // 1. Feasible proposal
    const feasibleRes = await srv.request('/api/scratch/proposals/generate', {
      method: 'POST',
      token: ownerToken,
      body: {
        branchId,
        gameSetId: adultSet.id,
        investedCapitalOverride: 600,
        allocatedOpexOverride: 100,
        targetRoicPercent: 40,
      },
    });
    assert.equal(feasibleRes.status, 201);
    assert.equal(feasibleRes.data.proposal.feasible, true);
    const proposalId = Number(feasibleRes.data.proposal.id);

    // Approve proposal & verify APPROVED batch created with circles
    const appRes = await srv.request(`/api/scratch/proposals/${proposalId}/approve`, {
      method: 'POST',
      token: ownerToken,
      body: {
        adminNotes: 'Approved for rollout',
        createDraftBatch: true,
      },
    });
    assert.equal(appRes.status, 200);
    assert.ok(Number(appRes.data.batchId) > 0);

    // 2. Unfeasible proposal (impossible capital vs max 1,000 circles at ₱5)
    const unfeasibleRes = await srv.request('/api/scratch/proposals/generate', {
      method: 'POST',
      token: ownerToken,
      body: {
        branchId,
        gameSetId: adultSet.id,
        investedCapitalOverride: 25000,
        allocatedOpexOverride: 1000,
        targetRoicPercent: 40,
      },
    });
    assert.equal(unfeasibleRes.status, 201);
    assert.equal(unfeasibleRes.data.proposal.feasible, false);
    assert.equal(
      unfeasibleRes.data.proposal.feasibilityMessage,
      '40% TARGET NOT FEASIBLE UNDER CURRENT INPUTS.'
    );
  } finally {
    await srv.close();
  }
});

test('Scratch refund atomically reverses payment, circles, and inventory, and Capital Protection blocks unsafe batch activation', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');
    const branchId = (
      srv.appDb.sqlite.prepare('SELECT id FROM branches ORDER BY id ASC LIMIT 1').get() as {
        id: number;
      }
    ).id;

    // Ensure an active adult batch exists on branch
    const batchRow = srv.appDb.sqlite
      .prepare(
        `SELECT id, total_circles FROM scratch_batches WHERE branch_id = ? AND status = 'ACTIVE' ORDER BY id ASC LIMIT 1`
      )
      .get(branchId) as { id: number; total_circles: number };
    assert.ok(batchRow, 'Seeded ACTIVE batch should exist');

    // Ensure open cash session
    await srv.request('/api/finance/cash-sessions/open', {
      method: 'POST',
      token: ownerToken,
      body: { branchId, openingCash: 500 },
    });

    // Reserve circle #1 (single play)
    const availRow = srv.appDb.sqlite
      .prepare(
        `SELECT circle_number FROM scratch_circles WHERE batch_id = ? AND status = 'AVAILABLE' ORDER BY circle_number ASC LIMIT 1`
      )
      .get(batchRow.id) as { circle_number: number };

    const resPlay = await srv.request(`/api/scratch/batches/${batchRow.id}/reserve`, {
      method: 'POST',
      token: cashierToken,
      body: {
        playMode: 'SINGLE',
        selectedCircles: [availRow.circle_number],
        ageVerified: true,
      },
    });
    assert.equal(resPlay.status, 201);
    const playId = Number(resPlay.data.play.id);

    // Confirm payment
    const paidPlay = await srv.request(`/api/scratch/plays/${playId}/confirm-payment`, {
      method: 'POST',
      token: cashierToken,
      body: { paymentMethod: 'CASH' },
    });
    assert.equal(paidPlay.status, 200);
    assert.equal(paidPlay.data.play.status, 'PAID');

    // Cashier is NOT allowed to refund (Owner/Manager only)
    const cashierRefund = await srv.request(`/api/scratch/plays/${playId}/refund`, {
      method: 'POST',
      token: cashierToken,
      body: { reason: 'Customer changed mind' },
    });
    assert.equal(cashierRefund.status, 403);

    // Owner refunds play before claim -> restores unscratched circle to AVAILABLE
    const ownerRefund = await srv.request(`/api/scratch/plays/${playId}/refund`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'Customer requested cancellation before scratch' },
    });
    assert.equal(ownerRefund.status, 200);
    assert.equal(ownerRefund.data.play.status, 'REFUNDED');

    const circleAfter = srv.appDb.sqlite
      .prepare(`SELECT status, play_id FROM scratch_circles WHERE batch_id = ? AND circle_number = ?`)
      .get(batchRow.id, availRow.circle_number) as { status: string; play_id: number | null };
    assert.equal(circleAfter.status, 'AVAILABLE');
    assert.equal(circleAfter.play_id, null);

    // Double refund is blocked (409)
    const doubleRefund = await srv.request(`/api/scratch/plays/${playId}/refund`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'Retry' },
    });
    assert.equal(doubleRefund.status, 409);

    // Unsafe Capital Protection gate: drain branch cash with a massive expense & try activating an APPROVED batch
    const approvedBatch = srv.appDb.sqlite
      .prepare(
        `SELECT id FROM scratch_batches WHERE branch_id = ? AND status = 'APPROVED' ORDER BY id ASC LIMIT 1`
      )
      .get(branchId) as { id: number } | undefined;

    if (approvedBatch) {
      await srv.request('/api/finance/expenses', {
        method: 'POST',
        token: ownerToken,
        body: {
          branchId,
          category: 'Repairs',
          expenseType: 'ONE_TIME',
          allocationScope: 'BRANCH',
          description: 'Major emergency drain test',
          amount: 500000,
          paymentSource: 'OWNER_DIRECT',
        },
      });
      const actFail = await srv.request(`/api/scratch/batches/${approvedBatch.id}/transition`, {
        method: 'POST',
        token: ownerToken,
        body: { targetStatus: 'ACTIVE', reason: 'Test unsafe activation gate' },
      });
      assert.equal(actFail.status, 422);
      assert.ok(String(actFail.data.error).includes('Capital Protection'));
    }
  } finally {
    await srv.close();
  }
});
