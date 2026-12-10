import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBranchHealthScore,
  computeRevenueSharePercent,
  evaluateIsolationChecks,
  rankBranchesByMetric,
} from './branchIntelligenceHelpers.ts';

test('computeBranchHealthScore classifies HEALTHY, WATCH, and AT_RISK with explicit flags', () => {
  const healthy = computeBranchHealthScore({
    status: 'ACTIVE',
    revenue: 10000,
    netProfit: 4500,
    payoutRatioPct: 35,
    discrepancyAbsTotal: 0,
    outOfStockCount: 0,
    lowStockCount: 0,
    validPermitCount: 1,
    overdueTaskCount: 0,
    staleStockTransferCount: 0,
  });
  assert.equal(healthy.score, 100);
  assert.equal(healthy.grade, 'HEALTHY');
  assert.equal(healthy.flags.length, 0);

  const watch = computeBranchHealthScore({
    status: 'ACTIVE',
    revenue: 5000,
    netProfit: 1200,
    payoutRatioPct: 40,
    discrepancyAbsTotal: 50,
    outOfStockCount: 0,
    lowStockCount: 2,
    validPermitCount: 0,
    overdueTaskCount: 0,
    staleStockTransferCount: 0,
  });
  assert.equal(watch.score, 66);
  assert.equal(watch.grade, 'WATCH');
  assert.equal(watch.flags.length, 3);

  const atRisk = computeBranchHealthScore({
    status: 'ACTIVE',
    revenue: 5000,
    netProfit: -800,
    payoutRatioPct: 72,
    discrepancyAbsTotal: 250,
    outOfStockCount: 3,
    lowStockCount: 1,
    validPermitCount: 0,
    overdueTaskCount: 2,
    staleStockTransferCount: 1,
  });
  assert.equal(atRisk.score, 0);
  assert.equal(atRisk.grade, 'AT_RISK');
  assert.ok(atRisk.flags.length >= 6);
});

test('computeRevenueSharePercent and rankBranchesByMetric compute exact shares and deterministic order', () => {
  assert.equal(computeRevenueSharePercent(0, 0), 0);
  assert.equal(computeRevenueSharePercent(250, 1000), 25);
  assert.equal(computeRevenueSharePercent(333.33, 1000), 33.33);

  const rows = [
    { branchId: 1, revenue: 1000, netProfit: 200, plays: 50, health: { score: 90 } },
    { branchId: 2, revenue: 1500, netProfit: 100, plays: 80, health: { score: 65 } },
    { branchId: 3, revenue: 800, netProfit: 450, plays: 40, health: { score: 95 } },
  ];

  assert.deepEqual(
    rankBranchesByMetric(rows, 'netProfit').map((r) => r.branchId),
    [3, 1, 2]
  );
  assert.deepEqual(
    rankBranchesByMetric(rows, 'revenue').map((r) => r.branchId),
    [2, 1, 3]
  );
  assert.deepEqual(
    rankBranchesByMetric(rows, 'healthScore').map((r) => r.branchId),
    [3, 1, 2]
  );
  assert.deepEqual(
    rankBranchesByMetric(rows, 'plays').map((r) => r.branchId),
    [2, 1, 3]
  );
});

test('evaluateIsolationChecks flags negative inventory, unbalanced transfers, stale dispatches, missing permits, and variances', () => {
  const clean = evaluateIsolationChecks({
    negativeInventoryRows: 0,
    transferOutCentavos: 50000,
    transferInCentavos: 50000,
    staleDispatchedTransfers: 0,
    activeBranchesWithoutPermit: 0,
    discrepancySessionCount: 0,
    discrepancyAbsTotal: 0,
  });
  assert.equal(clean.every((c) => c.status === 'PASS'), true);

  const dirty = evaluateIsolationChecks({
    negativeInventoryRows: 1,
    transferOutCentavos: 50000,
    transferInCentavos: 40000,
    staleDispatchedTransfers: 2,
    activeBranchesWithoutPermit: 1,
    discrepancySessionCount: 1,
    discrepancyAbsTotal: 150,
  });
  const byKey = Object.fromEntries(dirty.map((c) => [c.key, c.status]));
  assert.equal(byKey.non_negative_inventory, 'FAIL');
  assert.equal(byKey.branch_transfer_pairing, 'FAIL');
  assert.equal(byKey.stale_stock_transfers, 'WARN');
  assert.equal(byKey.permit_compliance, 'WARN');
  assert.equal(byKey.cash_discrepancies, 'FAIL');
});
