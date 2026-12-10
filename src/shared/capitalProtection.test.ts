import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeCapitalProtectionReport,
  computeCostIntelligenceRollup,
} from './capitalProtection.ts';

describe('Engine 1: Cost Intelligence Rollup', () => {
  it('allocates SHARED expenses fairly per branch and aggregates total once in consolidated view without double-counting wholesale prizes', () => {
    const expenses = [
      {
        branchId: 1,
        category: 'Rent / Stall Fee',
        expenseType: 'RECURRING' as const,
        allocationScope: 'BRANCH' as const,
        amountCentavos: 15000, // ₱150
      },
      {
        branchId: 1,
        category: 'Electricity & Utilities',
        expenseType: 'VARIABLE' as const,
        allocationScope: 'SHARED' as const,
        amountCentavos: 10000, // ₱100 shared across 2 branches = ₱50 each
      },
      {
        branchId: 2,
        category: 'Permits & Fees',
        expenseType: 'ONE_TIME' as const,
        allocationScope: 'BRANCH' as const,
        amountCentavos: 12000, // ₱120 on branch 2
      },
    ];

    const branch1 = computeCostIntelligenceRollup({
      dateFrom: '2026-01-01',
      dateTo: '2026-12-31',
      branchId: 1,
      activeBranchCount: 2,
      expenses,
      inventoryAssetCentavos: 450000,
      recentCostChanges: [],
    });

    assert.equal(branch1.branchDirectOpexTotal, 150);
    assert.equal(branch1.sharedOpexAllocatedTotal, 50);
    assert.equal(branch1.allocatedOpexTotal, 200);
    assert.equal(branch1.byClassification.RECURRING, 150);
    assert.equal(branch1.byClassification.VARIABLE, 50);
    assert.equal(branch1.byClassification.ONE_TIME, 0);
    assert.equal(branch1.wholesaleDoubleCountCheck.verifiedZeroDoubleCount, true);

    const consolidated = computeCostIntelligenceRollup({
      dateFrom: '2026-01-01',
      dateTo: '2026-12-31',
      branchId: null,
      activeBranchCount: 2,
      expenses,
      inventoryAssetCentavos: 450000,
      recentCostChanges: [],
    });

    // Total must equal 150 + 100 + 120 = 370 (never 150 + 50 + 50 + 120 duplicate)
    assert.equal(consolidated.allocatedOpexTotal, 370);
    assert.equal(consolidated.sharedOpexRawTotal, 100);
    assert.equal(consolidated.byClassification.ONE_TIME, 120);
  });
});

describe('Engine 3: Capital Protection & 9 Stress Simulations', () => {
  it('distinctly separates ROIC % from Net Profit Margin % and generates all 9 simulations', () => {
    const report = computeCapitalProtectionReport({
      periodLabel: 'Last 30 Days',
      dateFrom: '2026-01-01',
      dateTo: '2026-01-30',
      branchId: null,
      targetRoicPercent: 40,
      startingCapitalCentavos: 200000, // ₱2,000 invested
      additionalInvestmentsCentavos: 50000, // ₱500 => total ₱2,500 invested
      loanProceedsCentavos: 0,
      ownerWithdrawalsCentavos: 0,
      cashBalanceCentavos: 240000,
      inventoryAssetsCentavos: 80000,
      liabilitiesCentavos: 0,
      operatingReserveCentavos: 50000,
      emergencyReserveCentavos: 50000,
      rewardCommitmentsCentavos: 10000,
      grossRevenueCentavos: 160000, // ₱1,600
      refundsTotalCentavos: 10000, // ₱100 -> Net Rev ₱1,500
      rewardCostCentavos: 30000, // ₱300
      operatingExpensesCentavos: 15000, // ₱150 -> Net Profit ₱1,050
      baselineGrossSalesCentavos: 166500,
      baselineMainPrizeCostCentavos: 48000,
      baselineConsolationCostCentavos: 21000,
    });

    // Net Profit = 1050; Net Revenue = 1500 -> Net Margin = 70%
    assert.equal(report.netProfit, 1050);
    assert.equal(report.actualMarginPercent, 70);
    // Invested Capital = 2500 -> ROIC = 1050 / 2500 = 42% (different from 70% margin!)
    assert.equal(report.totalInvestedCapital, 2500);
    assert.equal(report.actualRoicPercent, 42);
    assert.equal(report.meetsRoicTarget, true);
    assert.equal(report.canActivateNewBatch, true);

    assert.equal(report.simulations.length, 9);
    const ids = report.simulations.map((s) => s.id);
    assert.deepEqual(ids, [
      'LOW_SALES',
      'EXPECTED_SALES',
      'HIGH_SALES',
      'HIGH_PRIZE_CLAIMS',
      'HIGH_CONSOLATION_CLAIMS',
      'UNEXPECTED_EXPENSES',
      'REFUNDS',
      'PAYMENT_FEES',
      'INVENTORY_SHORTAGES',
    ]);
  });

  it('blocks batch activation when liquid cash cannot cover pending reward commitments or is negative', () => {
    const unsafe = computeCapitalProtectionReport({
      periodLabel: 'Today',
      dateFrom: '2026-01-01',
      dateTo: '2026-01-01',
      branchId: 1,
      targetRoicPercent: 40,
      startingCapitalCentavos: 100000,
      additionalInvestmentsCentavos: 0,
      loanProceedsCentavos: 0,
      ownerWithdrawalsCentavos: 0,
      cashBalanceCentavos: 15000, // ₱150 cash
      inventoryAssetsCentavos: 50000,
      liabilitiesCentavos: 0,
      operatingReserveCentavos: 50000,
      emergencyReserveCentavos: 50000,
      rewardCommitmentsCentavos: 30000, // ₱300 unpaid reward obligations > ₱150 cash
      grossRevenueCentavos: 20000,
      refundsTotalCentavos: 0,
      rewardCostCentavos: 12000,
      operatingExpensesCentavos: 25000,
    });

    assert.equal(unsafe.riskStatus, 'CRITICAL');
    assert.equal(unsafe.canActivateNewBatch, false);
    assert.ok(unsafe.activationBlockReasons.length > 0);
  });
});
