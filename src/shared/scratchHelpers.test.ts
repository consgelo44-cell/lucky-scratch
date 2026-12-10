import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canTransitionBatchStatus,
  computeScratchFinancialProjection,
  recommendScratchDistribution,
  validateCircleSelectionNumbers,
} from './scratchHelpers.ts';

test('Batch lifecycle enforces valid transitions and blocks shortcuts', () => {
  assert.equal(canTransitionBatchStatus('DRAFT', 'REVIEW'), true);
  assert.equal(canTransitionBatchStatus('DRAFT', 'ACTIVE'), false);
  assert.equal(canTransitionBatchStatus('REVIEW', 'APPROVED'), true);
  assert.equal(canTransitionBatchStatus('APPROVED', 'ACTIVE'), true);
  assert.equal(canTransitionBatchStatus('ACTIVE', 'PAUSED'), true);
  assert.equal(canTransitionBatchStatus('PAUSED', 'ACTIVE'), true);
  assert.equal(canTransitionBatchStatus('ACTIVE', 'COMPLETED'), true);
  assert.equal(canTransitionBatchStatus('COMPLETED', 'ARCHIVED'), true);
  assert.equal(canTransitionBatchStatus('ARCHIVED', 'ACTIVE'), false);
});

test('computeScratchFinancialProjection enforces 60% reward budget cap, stock limits, and Youth legal gate', () => {
  // Healthy Adult 1,000-circle batch (333 x ₱5 packages = ₱1,665; 1 x ₱1 single = ₱1; gross = ₱1,666)
  // 60% max reward budget = ₱999.60
  const okProj = computeScratchFinancialProjection({
    totalCircles: 1000,
    singlePlayEnabled: true,
    singlePriceCentavos: 100,
    package3Enabled: true,
    package3PriceCentavos: 500,
    expectedPackage3SharePercent: 100,
    package3LossCandyQty: 3,
    candyUnitCostCentavos: 25, // ₱0.25/candy -> ₱0.75 per losing package
    candyAvailableStock: 1200,
    singleConsolationEnabled: false,
    singleConsolationQty: 0,
    singleConsolationUnitCostCentavos: 0,
    santaBonusEnabled: true,
    santaTriggerCount: 3,
    prizes: [
      {
        productId: 1,
        name: 'Plush Toy',
        poolType: 'MAIN',
        unitCostCentavos: 5000,
        totalQuantity: 5,
        availableStock: 10,
      },
      {
        productId: 2,
        name: 'Mini Keychain',
        poolType: 'MAIN',
        unitCostCentavos: 1000,
        totalQuantity: 20,
        availableStock: 25,
      },
      {
        productId: 3,
        name: 'Santa Mug',
        poolType: 'SANTA_WHEEL',
        unitCostCentavos: 6000,
        totalQuantity: 4,
        availableStock: 5,
      },
    ],
    targetProfitPercent: 40,
    maxRewardBudgetPercent: 60,
    estimatedOperatingExpensesCentavos: 10000,
    estimatedPaymentFeePercent: 0,
    category: 'ADULT',
    legalVerified: true,
  });

  assert.equal(okProj.expectedPackages3, 333);
  assert.equal(okProj.expectedSingles, 1);
  assert.equal(okProj.expectedGrossSales, 1666);
  assert.equal(okProj.withinRewardBudget, true);
  assert.equal(okProj.canActivate, true);
  assert.equal(okProj.scenarios.length, 3);

  // Youth unverified batch must be blocked from activation
  const youthBlocked = computeScratchFinancialProjection({
    totalCircles: 300,
    singlePlayEnabled: false,
    singlePriceCentavos: 100,
    package3Enabled: true,
    package3PriceCentavos: 500,
    expectedPackage3SharePercent: 100,
    package3LossCandyQty: 3,
    candyUnitCostCentavos: 20,
    singleConsolationEnabled: false,
    singleConsolationQty: 0,
    singleConsolationUnitCostCentavos: 0,
    santaBonusEnabled: false,
    santaTriggerCount: 0,
    prizes: [
      { name: 'Sticker Pack', poolType: 'MAIN', unitCostCentavos: 500, totalQuantity: 10 },
    ],
    targetProfitPercent: 40,
    maxRewardBudgetPercent: 60,
    estimatedOperatingExpensesCentavos: 0,
    estimatedPaymentFeePercent: 0,
    category: 'YOUTH',
    legalVerified: false,
  });
  assert.equal(youthBlocked.canActivate, false);
  assert.ok(youthBlocked.activationChecks.some((c) => c.code === 'YOUTH_LEGAL_GATE' && !c.passed));

  // Overspending prize pool (>60% budget) must block activation and generate recommendation
  const overBudget = computeScratchFinancialProjection({
    totalCircles: 300,
    singlePlayEnabled: false,
    singlePriceCentavos: 100,
    package3Enabled: true,
    package3PriceCentavos: 500, // 100 pkg = ₱500 gross; 60% cap = ₱300
    expectedPackage3SharePercent: 100,
    package3LossCandyQty: 3,
    candyUnitCostCentavos: 50,
    singleConsolationEnabled: false,
    singleConsolationQty: 0,
    singleConsolationUnitCostCentavos: 0,
    santaBonusEnabled: false,
    santaTriggerCount: 0,
    prizes: [
      { name: 'Expensive Toy', poolType: 'MAIN', unitCostCentavos: 10000, totalQuantity: 5 }, // ₱500 alone
    ],
    targetProfitPercent: 40,
    maxRewardBudgetPercent: 60,
    estimatedOperatingExpensesCentavos: 0,
    estimatedPaymentFeePercent: 0,
    category: 'ADULT',
    legalVerified: true,
  });
  assert.equal(overBudget.withinRewardBudget, false);
  assert.equal(overBudget.canActivate, false);
  assert.ok(overBudget.recommendations.length > 0);
});

test('recommendScratchDistribution allocates balanced prizes strictly within 60% budget', () => {
  const rec = recommendScratchDistribution({
    totalCircles: 1000,
    package3Enabled: true,
    package3Price: 5,
    singlePlayEnabled: true,
    singlePrice: 1,
    expectedPackage3SharePercent: 100,
    maxRewardBudgetPercent: 60,
    candyUnitCost: 0.25,
    package3LossCandyQty: 3,
    singleConsolationEnabled: false,
    singleConsolationUnitCost: 0,
    singleConsolationQty: 0,
    santaBonusEnabled: true,
    santaTriggerCount: 2,
    avgSantaPrizeCost: 50,
    candidates: [
      { productId: 10, name: 'Sticker', unitCost: 5, availableStock: 50 },
      { productId: 11, name: 'Cap', unitCost: 45, availableStock: 5 },
      { productId: 12, name: 'Jacket', unitCost: 150, availableStock: 2 },
    ],
  });
  assert.equal(rec.feasible, true);
  assert.ok(rec.recommendedPrizes.length >= 2);
  assert.ok(rec.allocatedMainPrizeCost <= rec.availableMainPrizeBudget);
  assert.ok(rec.remainingBuffer >= 0);
});

test('validateCircleSelectionNumbers enforces exact count, bounds, and uniqueness', () => {
  assert.deepEqual(validateCircleSelectionNumbers([15, 2, 99], 1000, 'PACKAGE_3'), {
    ok: true,
    normalized: [2, 15, 99],
  });
  assert.equal(validateCircleSelectionNumbers([2, 2, 5], 1000, 'PACKAGE_3').ok, false);
  assert.equal(validateCircleSelectionNumbers([2, 5], 1000, 'PACKAGE_3').ok, false);
  assert.equal(validateCircleSelectionNumbers([1001], 1000, 'SINGLE').ok, false);
  assert.deepEqual(validateCircleSelectionNumbers([42], 1000, 'SINGLE'), {
    ok: true,
    normalized: [42],
  });
});
