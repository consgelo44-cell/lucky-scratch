import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCsvReport,
  calculateExpectedClosingCash,
  calculateExpectedPrizeCost,
  calculateUnitEconomics,
  canStartPaidPlay,
  evaluateCashReconciliation,
  optimizePrizeOddsForProfit,
  selectWeightedPrize,
} from './businessLogic.ts';
import type { LegalAuthorizationRecord, PrizeConfigRecord } from './types.ts';

test('calculateUnitEconomics computes pack-to-piece conversion and margin accurately', () => {
  const result = calculateUnitEconomics({
    purchaseQuantity: 1,
    unitsPerPurchaseUnit: 20,
    totalPurchaseCost: 100,
    markupPercent: 40,
  });

  assert.equal(result.totalSellingUnits, 20);
  assert.equal(result.costPerSellingUnit, 5);
  assert.equal(result.suggestedSellingPrice, 7);
  assert.equal(result.expectedProfitPerUnit, 2);
  assert.equal(result.expectedMarginPercent, 28.57);
});

test('calculateExpectedPrizeCost flags unsustainable payout and calculates break-even', () => {
  const sustainable = calculateExpectedPrizeCost(
    [
      { name: 'Candy', probabilityPercent: 80, unitCost: 0.4 },
      { name: 'Small Toy', probabilityPercent: 15, unitCost: 1.5 },
      { name: 'Grand Toy', probabilityPercent: 5, unitCost: 4.0 },
    ],
    1.0,
    100
  );

  // 0.8*0.4 + 0.15*1.5 + 0.05*4 = 0.32 + 0.225 + 0.20 = 0.745 -> rounded 0.75
  assert.equal(sustainable.expectedPrizeCostPerPlay, 0.75);
  assert.equal(sustainable.expectedGrossContributionPerPlay, 0.25);
  assert.equal(sustainable.breakEvenPlaysPerDay, 400);

  const unsustainable = calculateExpectedPrizeCost(
    [
      { name: 'Candy', probabilityPercent: 80, unitCost: 0.5 },
      { name: 'Toy', probabilityPercent: 20, unitCost: 4.0 },
    ],
    1.0,
    100
  );
  // 0.40 + 0.80 = 1.20 > 1.00
  assert.equal(unsustainable.expectedPrizeCostPerPlay, 1.2);
  assert.equal(unsustainable.breakEvenPlaysPerDay, null);
  assert.ok(unsustainable.warnings.some((w) => w.includes('unsustainable')));
});

test('cash reconciliation detects discrepancies accurately', () => {
  const expected = calculateExpectedClosingCash({
    openingCash: 500,
    cashPaymentsTotal: 250,
    cashExpensesTotal: 40,
    cashRefundsTotal: 10,
    cashHandoversTotal: 100,
  });
  assert.equal(expected, 600);

  const balanced = evaluateCashReconciliation(expected, 600);
  assert.equal(balanced.hasDiscrepancy, false);
  assert.equal(balanced.discrepancyAmount, 0);

  const short = evaluateCashReconciliation(expected, 585);
  assert.equal(short.hasDiscrepancy, true);
  assert.equal(short.discrepancyAmount, -15);
});

test('selectWeightedPrize maps fractions deterministically and blocks depleted stock', () => {
  const prizes: PrizeConfigRecord[] = [
    {
      id: 1,
      gameId: 1,
      productId: 10,
      productName: 'Candy',
      name: 'Candy Consolation',
      category: 'Consolation',
      colorHex: '#0D9488',
      unitCost: 0.35,
      probabilityPercent: 80,
      isConsolation: true,
      isActive: true,
      availableStock: 50,
      sortOrder: 1,
    },
    {
      id: 2,
      gameId: 1,
      productId: 11,
      productName: 'Toy',
      name: 'Plush Toy',
      category: 'Main Prize',
      colorHex: '#F59E0B',
      unitCost: 3.0,
      probabilityPercent: 20,
      isConsolation: false,
      isActive: true,
      availableStock: 5,
      sortOrder: 2,
    },
  ];

  assert.equal(selectWeightedPrize(prizes, 0.0).prize.id, 1);
  assert.equal(selectWeightedPrize(prizes, 0.799).prize.id, 1);
  assert.equal(selectWeightedPrize(prizes, 0.80).prize.id, 2);
  assert.equal(selectWeightedPrize(prizes, 0.999).prize.id, 2);

  const depletedPrizes = prizes.map((p) => (p.id === 2 ? { ...p, availableStock: 0 } : p));
  assert.throws(() => selectWeightedPrize(depletedPrizes, 0.5), /out of stock/i);
});

test('canStartPaidPlay enforces legal authorization, emergency pause, offline, and stock locks', () => {
  const validAuth: LegalAuthorizationRecord = {
    id: 1,
    branchId: 1,
    branchName: 'Cubao Main',
    title: 'LGU Amusement Permit',
    issuingAuthority: 'Quezon City BPLO',
    referenceNumber: 'QC-2026-001',
    validFrom: '2026-01-01',
    validUntil: '2026-12-31',
    approvedRulesSummary: 'Transparent wheel',
    documentNotes: 'Permit on file',
    status: 'VERIFIED',
    verifiedByUserId: 1,
    verifiedByName: 'Owner',
    verifiedAt: '2026-01-02T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z',
  };

  const validPrizes: PrizeConfigRecord[] = [
    {
      id: 1,
      gameId: 1,
      productId: 1,
      productName: 'Candy',
      name: 'Candy',
      category: 'Consolation',
      colorHex: '#0D9488',
      unitCost: 0.35,
      probabilityPercent: 100,
      isConsolation: true,
      isActive: true,
      availableStock: 10,
      sortOrder: 1,
    },
  ];

  const baseInput = {
    isOnline: true,
    emergencyPaused: false,
    emergencyPauseReason: null,
    branchStatus: 'ACTIVE' as const,
    deviceStatus: 'ACTIVE' as const,
    legalAuthorization: validAuth,
    gameActive: true,
    playPrice: 1,
    prizes: validPrizes,
    nowIso: '2026-06-15T10:00:00Z',
  };

  assert.equal(canStartPaidPlay(baseInput).allowed, true);
  assert.equal(canStartPaidPlay({ ...baseInput, isOnline: false }).allowed, false);
  assert.equal(canStartPaidPlay({ ...baseInput, emergencyPaused: true }).allowed, false);
  assert.equal(
    canStartPaidPlay({
      ...baseInput,
      legalAuthorization: { ...validAuth, status: 'DRAFT' },
    }).allowed,
    false
  );
  assert.equal(
    canStartPaidPlay({
      ...baseInput,
      legalAuthorization: { ...validAuth, validUntil: '2026-05-01' },
    }).allowed,
    false
  );
});

test('buildCsvReport neutralizes formula injection and escapes commas/quotes', () => {
  const csv = buildCsvReport(
    ['Name', 'Amount'],
    [
      ['=SUM(A1:A2)', 100],
      ['Toy, "Large"', 25.5],
    ]
  );
  assert.equal(csv, 'Name,Amount\r\n\'=SUM(A1:A2),100\r\n"Toy, ""Large""",25.5');
});

test('optimizePrizeOddsForProfit hits 40% profit on capital (ROI) while keeping all prizes winnable', () => {
  const prizes = [
    { name: 'Fruit Candy', unitCost: 0.35, isConsolation: true },
    { name: 'Sticker Pack', unitCost: 0.85, isConsolation: false },
    { name: 'Mini Toy Car', unitCost: 2.0, isConsolation: false },
    { name: 'Grand Mystery Box', unitCost: 5.0, isConsolation: false },
  ];

  const roiResult = optimizePrizeOddsForProfit(prizes, 1.0, 40, 'ROI_ON_CAPITAL');
  assert.equal(roiResult.feasible, true);
  const sum = Math.round(roiResult.probabilities.reduce((a, b) => a + b, 0) * 100) / 100;
  assert.equal(sum, 100);
  assert.ok(roiResult.achievedRoiPercent >= 40, `Expected ROI >= 40%, got ${roiResult.achievedRoiPercent}%`);
  assert.ok(roiResult.probabilities.every((p) => p > 0), 'Every prize slice must remain genuinely winnable');
  assert.ok(roiResult.featuredWinRatePercent > 5, 'Should keep featured prizes exciting for customer satisfaction');

  const gmResult = optimizePrizeOddsForProfit(prizes, 1.0, 40, 'GROSS_MARGIN');
  assert.equal(gmResult.feasible, true);
  assert.ok(gmResult.achievedGrossMarginPercent >= 40, `Expected gross margin >= 40%, got ${gmResult.achievedGrossMarginPercent}%`);
  assert.equal(Math.round(gmResult.probabilities.reduce((a, b) => a + b, 0) * 100) / 100, 100);
});

test('optimizePrizeOddsForProfit flags infeasible play price and suggests minimum viable price', () => {
  const expensivePrizes = [
    { name: 'Small Snack', unitCost: 4.0, isConsolation: true },
    { name: 'Plush Toy', unitCost: 15.0, isConsolation: false },
  ];

  const res = optimizePrizeOddsForProfit(expensivePrizes, 5.0, 40, 'ROI_ON_CAPITAL');
  assert.equal(res.feasible, false);
  assert.ok(res.suggestedPlayPrice >= 5.75, `Expected suggested price >= 5.75, got ${res.suggestedPlayPrice}`);
  assert.equal(Math.round(res.probabilities.reduce((a, b) => a + b, 0) * 100) / 100, 100);
});

