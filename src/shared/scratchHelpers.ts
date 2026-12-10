import { fromCentavos, toCentavos } from './financeHelpers.ts';

export type ScratchCategory = 'YOUTH' | 'ADULT';
export type ScratchPlayMode = 'SINGLE' | 'PACKAGE_3';
export type ScratchBatchStatus =
  | 'DRAFT'
  | 'REVIEW'
  | 'APPROVED'
  | 'ACTIVE'
  | 'PAUSED'
  | 'COMPLETED'
  | 'ARCHIVED';
export type ScratchPoolType = 'MAIN' | 'SANTA_WHEEL';

export const ALLOWED_BATCH_TRANSITIONS: Record<ScratchBatchStatus, ScratchBatchStatus[]> = {
  DRAFT: ['REVIEW'],
  REVIEW: ['DRAFT', 'APPROVED'],
  APPROVED: ['REVIEW', 'ACTIVE'],
  ACTIVE: ['PAUSED', 'COMPLETED'],
  PAUSED: ['ACTIVE', 'COMPLETED'],
  COMPLETED: ['ARCHIVED'],
  ARCHIVED: [],
};

export function canTransitionBatchStatus(
  from: ScratchBatchStatus,
  to: ScratchBatchStatus
): boolean {
  return ALLOWED_BATCH_TRANSITIONS[from]?.includes(to) ?? false;
}

export interface ScratchPrizeInput {
  id?: number;
  productId?: number | null;
  name: string;
  poolType: ScratchPoolType;
  unitCostCentavos: number;
  totalQuantity: number;
  remainingQuantity?: number;
  weight?: number;
  availableStock?: number | null;
}

export interface ScratchProjectionInput {
  totalCircles: number;
  singlePlayEnabled: boolean;
  singlePriceCentavos: number;
  package3Enabled: boolean;
  package3PriceCentavos: number;
  expectedPackage3SharePercent: number;
  package3LossCandyQty: number;
  candyUnitCostCentavos: number;
  candyAvailableStock?: number | null;
  singleConsolationEnabled: boolean;
  singleConsolationQty: number;
  singleConsolationUnitCostCentavos: number;
  singleConsolationAvailableStock?: number | null;
  santaBonusEnabled: boolean;
  santaTriggerCount: number;
  prizes: ScratchPrizeInput[];
  targetProfitPercent: number;
  maxRewardBudgetPercent: number;
  estimatedOperatingExpensesCentavos: number;
  estimatedPaymentFeePercent: number;
  category: ScratchCategory;
  legalVerified: boolean;
  sellThroughPercent?: number;
}

export interface ScratchActivationCheck {
  code: string;
  passed: boolean;
  severity: 'BLOCKER' | 'WARNING';
  message: string;
}

export interface ScratchProbabilityRow {
  label: string;
  poolType: 'MAIN' | 'SANTA_TRIGGER' | 'LOSS_CONSOLATION' | 'LOSS_NO_REWARD';
  quantity: number;
  probabilityPercent: number;
  unitCost: number;
}

export interface ScratchScenarioSummary {
  sellThroughPercent: number;
  circlesSold: number;
  expectedPackages3: number;
  expectedSingles: number;
  grossRevenue: number;
  totalRewardCost: number;
  operatingAndFeeCosts: number;
  projectedNetProfit: number;
  projectedNetMarginPercent: number;
}

export interface ScratchFinancialProjection {
  totalCircles: number;
  totalPlayUnits: number;
  expectedPackages3: number;
  expectedSingles: number;
  leftoverCircles: number;
  expectedGrossSalesCentavos: number;
  expectedGrossSales: number;
  estimatedPaymentFeesCentavos: number;
  estimatedPaymentFees: number;
  expectedNetRevenueCentavos: number;
  expectedNetRevenue: number;
  maxRewardBudgetPercent: number;
  maxRewardBudgetCentavos: number;
  maxRewardBudget: number;
  targetProfitPercent: number;
  targetContributionCentavos: number;
  targetContribution: number;
  mainPrizeCount: number;
  mainPrizeLiabilityCentavos: number;
  mainPrizeLiability: number;
  santaTriggerCount: number;
  avgSantaPrizeCostCentavos: number;
  santaBonusLiabilityCentavos: number;
  santaBonusLiability: number;
  worstCaseSantaLiabilityCentavos: number;
  expectedLosingPackages3: number;
  packageCandyLiabilityCentavos: number;
  packageCandyLiability: number;
  expectedLosingSingles: number;
  singleConsolationLiabilityCentavos: number;
  singleConsolationLiability: number;
  totalRewardLiabilityCentavos: number;
  totalRewardLiability: number;
  rewardBudgetUtilizationPercent: number;
  estimatedOperatingExpensesCentavos: number;
  estimatedOperatingExpenses: number;
  projectedNetProfitCentavos: number;
  projectedNetProfit: number;
  projectedNetMarginPercent: number;
  meetsProfitTarget: boolean;
  withinRewardBudget: boolean;
  canActivate: boolean;
  activationChecks: ScratchActivationCheck[];
  recommendations: string[];
  probabilities: ScratchProbabilityRow[];
  scenarios: ScratchScenarioSummary[];
  disclaimer: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Pure, deterministic, integer-centavo financial projection & activation protection engine
 * for Scratch-to-Reveal batches (Option A: Package-Based Result Assignment).
 */
export function computeScratchFinancialProjection(
  input: ScratchProjectionInput
): ScratchFinancialProjection {
  const totalCircles = Math.max(0, Math.min(1000, Math.floor(input.totalCircles)));
  const sellThrough = Math.max(1, Math.min(100, input.sellThroughPercent ?? 100));
  const activeCircles = Math.floor((totalCircles * sellThrough) / 100);

  let sharePct = input.expectedPackage3SharePercent;
  if (input.package3Enabled && !input.singlePlayEnabled) sharePct = 100;
  else if (!input.package3Enabled && input.singlePlayEnabled) sharePct = 0;
  else sharePct = Math.max(0, Math.min(100, sharePct));

  const targetPkgCircles = Math.round((activeCircles * sharePct) / 100);
  const expectedPackages3 = input.package3Enabled ? Math.floor(targetPkgCircles / 3) : 0;
  const remainingCircles = activeCircles - expectedPackages3 * 3;
  const expectedSingles = input.singlePlayEnabled ? remainingCircles : 0;
  const leftoverCircles = activeCircles - expectedPackages3 * 3 - expectedSingles;
  const totalPlayUnits = expectedPackages3 + expectedSingles;

  const grossPkgCentavos = expectedPackages3 * Math.max(0, Math.round(input.package3PriceCentavos));
  const grossSingleCentavos = expectedSingles * Math.max(0, Math.round(input.singlePriceCentavos));
  const expectedGrossSalesCentavos = grossPkgCentavos + grossSingleCentavos;

  const feePct = Math.max(0, Math.min(25, input.estimatedPaymentFeePercent || 0));
  const estimatedPaymentFeesCentavos = Math.round((expectedGrossSalesCentavos * feePct) / 100);
  const expectedNetRevenueCentavos = expectedGrossSalesCentavos; // Before fees; fees deducted in Net Profit

  const maxRewardBudgetPercent = Math.max(1, Math.min(100, input.maxRewardBudgetPercent || 60));
  const targetProfitPercent = Math.max(0, Math.min(95, input.targetProfitPercent || 40));
  const maxRewardBudgetCentavos = Math.round(
    (expectedNetRevenueCentavos * maxRewardBudgetPercent) / 100
  );
  const targetContributionCentavos = Math.round(
    (expectedNetRevenueCentavos * targetProfitPercent) / 100
  );

  const mainPrizes = input.prizes.filter((p) => p.poolType === 'MAIN' && p.totalQuantity > 0);
  const santaWheelPrizes = input.prizes.filter(
    (p) => p.poolType === 'SANTA_WHEEL' && p.totalQuantity > 0
  );

  const mainPrizeCount = mainPrizes.reduce((acc, p) => acc + Math.floor(p.totalQuantity), 0);
  const mainPrizeLiabilityCentavos = mainPrizes.reduce(
    (acc, p) => acc + Math.floor(p.totalQuantity) * Math.max(0, Math.round(p.unitCostCentavos)),
    0
  );

  const santaTriggerCount = input.santaBonusEnabled
    ? Math.max(0, Math.floor(input.santaTriggerCount))
    : 0;

  let avgSantaPrizeCostCentavos = 0;
  let maxSantaPrizeCostCentavos = 0;
  const santaTotalQty = santaWheelPrizes.reduce((acc, p) => acc + Math.floor(p.totalQuantity), 0);
  if (santaWheelPrizes.length > 0 && santaTotalQty > 0) {
    const totalWeight = santaWheelPrizes.reduce(
      (acc, p) => acc + Math.max(0.0001, (p.weight ?? 1) * Math.floor(p.totalQuantity)),
      0
    );
    const weightedCost = santaWheelPrizes.reduce(
      (acc, p) =>
        acc +
        Math.max(0.0001, (p.weight ?? 1) * Math.floor(p.totalQuantity)) *
          Math.max(0, Math.round(p.unitCostCentavos)),
      0
    );
    avgSantaPrizeCostCentavos = Math.round(weightedCost / totalWeight);
    maxSantaPrizeCostCentavos = Math.max(
      ...santaWheelPrizes.map((p) => Math.max(0, Math.round(p.unitCostCentavos)))
    );
  }

  const santaBonusLiabilityCentavos = santaTriggerCount * avgSantaPrizeCostCentavos;
  const worstCaseSantaLiabilityCentavos = santaTriggerCount * maxSantaPrizeCostCentavos;

  const totalWinningUnits = mainPrizeCount + santaTriggerCount;
  const losingUnits = Math.max(0, totalPlayUnits - totalWinningUnits);
  const winRate = totalPlayUnits > 0 ? Math.min(1, totalWinningUnits / totalPlayUnits) : 0;

  const expectedLosingPackages3 = Math.max(
    0,
    Math.round(expectedPackages3 * (1 - winRate))
  );
  const expectedLosingSingles = Math.max(0, losingUnits - expectedLosingPackages3);

  const candyQtyPerLossPkg = Math.max(0, Math.floor(input.package3LossCandyQty));
  const packageCandyLiabilityCentavos =
    expectedLosingPackages3 *
    candyQtyPerLossPkg *
    Math.max(0, Math.round(input.candyUnitCostCentavos));

  const singleConsolQty = input.singleConsolationEnabled
    ? Math.max(0, Math.floor(input.singleConsolationQty))
    : 0;
  const singleConsolationLiabilityCentavos =
    expectedLosingSingles *
    singleConsolQty *
    Math.max(0, Math.round(input.singleConsolationUnitCostCentavos));

  const totalRewardLiabilityCentavos =
    mainPrizeLiabilityCentavos +
    santaBonusLiabilityCentavos +
    packageCandyLiabilityCentavos +
    singleConsolationLiabilityCentavos;

  const estimatedOperatingExpensesCentavos = Math.max(
    0,
    Math.round(input.estimatedOperatingExpensesCentavos || 0)
  );

  const projectedNetProfitCentavos =
    expectedNetRevenueCentavos -
    totalRewardLiabilityCentavos -
    estimatedOperatingExpensesCentavos -
    estimatedPaymentFeesCentavos;

  const projectedNetMarginPercent =
    expectedNetRevenueCentavos > 0
      ? round2((projectedNetProfitCentavos / expectedNetRevenueCentavos) * 100)
      : 0;

  const rewardBudgetUtilizationPercent =
    maxRewardBudgetCentavos > 0
      ? round2((totalRewardLiabilityCentavos / maxRewardBudgetCentavos) * 100)
      : totalRewardLiabilityCentavos > 0
        ? 999
        : 0;

  const withinRewardBudget = totalRewardLiabilityCentavos <= maxRewardBudgetCentavos;
  const meetsProfitTarget = projectedNetMarginPercent >= targetProfitPercent;

  // Deterministic activation checks
  const checks: ScratchActivationCheck[] = [];
  const recommendations: string[] = [];

  if (totalCircles < 3 || totalCircles > 1000) {
    checks.push({
      code: 'CIRCLE_COUNT_INVALID',
      passed: false,
      severity: 'BLOCKER',
      message: 'Batch must contain between 3 and 1,000 circles.',
    });
  } else {
    checks.push({
      code: 'CIRCLE_COUNT_VALID',
      passed: true,
      severity: 'BLOCKER',
      message: `Circle count (${totalCircles}) is within the 3–1,000 limit.`,
    });
  }

  if (!input.singlePlayEnabled && !input.package3Enabled) {
    checks.push({
      code: 'NO_PLAY_MODE_ENABLED',
      passed: false,
      severity: 'BLOCKER',
      message: 'At least one pricing mode (₱1 Single or ₱5 Three-Circle Package) must be enabled.',
    });
  }

  if (input.category === 'YOUTH' && !input.legalVerified) {
    checks.push({
      code: 'YOUTH_LEGAL_GATE',
      passed: false,
      severity: 'BLOCKER',
      message:
        'Youth Game Set requires explicit Super Admin legal/permit & age-eligibility verification before paid activation.',
    });
    recommendations.push(
      'Verify Philippine legal permits and age-eligibility rules in the Youth Game Set settings before activating.'
    );
  } else {
    checks.push({
      code: 'LEGAL_GATE_OK',
      passed: true,
      severity: 'BLOCKER',
      message:
        input.category === 'YOUTH'
          ? 'Youth Game Set legal & age-eligibility verification is recorded.'
          : 'Adult Game Set eligibility gate configured.',
    });
  }

  if (totalPlayUnits > 0 && totalWinningUnits > totalPlayUnits) {
    checks.push({
      code: 'WINNERS_EXCEED_PLAY_UNITS',
      passed: false,
      severity: 'BLOCKER',
      message: `Total winning outcomes (${totalWinningUnits}) exceed expected play units (${totalPlayUnits}).`,
    });
    recommendations.push(
      `Reduce total main prizes + Santa triggers by at least ${totalWinningUnits - totalPlayUnits} so winners fit within ${totalPlayUnits} play units.`
    );
  } else {
    checks.push({
      code: 'WINNERS_WITHIN_CAPACITY',
      passed: true,
      severity: 'BLOCKER',
      message: `Winning outcomes (${totalWinningUnits}) fit within expected play units (${totalPlayUnits}).`,
    });
  }

  if (input.santaBonusEnabled && santaTriggerCount > 0 && santaTotalQty < santaTriggerCount) {
    checks.push({
      code: 'SANTA_POOL_SHORTAGE',
      passed: false,
      severity: 'BLOCKER',
      message: `Santa Bonus Wheel stock (${santaTotalQty}) is lower than configured Santa triggers (${santaTriggerCount}).`,
    });
    recommendations.push(
      `Add at least ${santaTriggerCount - santaTotalQty} more Santa Bonus Wheel prize unit(s) or lower Santa triggers.`
    );
  }

  // Stock availability checks for linked inventory products
  for (const p of [...mainPrizes, ...santaWheelPrizes]) {
    if (p.productId && typeof p.availableStock === 'number' && p.availableStock < p.totalQuantity) {
      checks.push({
        code: `STOCK_SHORT_${p.productId}`,
        passed: false,
        severity: 'BLOCKER',
        message: `Insufficient branch stock for "${p.name}": need ${p.totalQuantity}, available ${p.availableStock}.`,
      });
      recommendations.push(
        `Restock "${p.name}" by ${p.totalQuantity - p.availableStock} unit(s) or reduce its batch quantity.`
      );
    }
  }

  const requiredCandies = expectedLosingPackages3 * candyQtyPerLossPkg;
  if (
    input.package3Enabled &&
    requiredCandies > 0 &&
    typeof input.candyAvailableStock === 'number' &&
    input.candyAvailableStock < requiredCandies
  ) {
    checks.push({
      code: 'CANDY_STOCK_SHORT',
      passed: false,
      severity: 'BLOCKER',
      message: `Insufficient candy stock for losing ₱5 packages: estimated need ${requiredCandies}, available ${input.candyAvailableStock}.`,
    });
    recommendations.push(
      `Transfer or receive at least ${requiredCandies - input.candyAvailableStock} more consolation candies before activation.`
    );
  }

  const requiredSingleConsol = expectedLosingSingles * singleConsolQty;
  if (
    input.singlePlayEnabled &&
    input.singleConsolationEnabled &&
    requiredSingleConsol > 0 &&
    typeof input.singleConsolationAvailableStock === 'number' &&
    input.singleConsolationAvailableStock < requiredSingleConsol
  ) {
    checks.push({
      code: 'SINGLE_CONSOLATION_STOCK_SHORT',
      passed: false,
      severity: 'BLOCKER',
      message: `Insufficient single-play consolation stock: estimated need ${requiredSingleConsol}, available ${input.singleConsolationAvailableStock}.`,
    });
    recommendations.push(
      `Restock single-play consolation item by ${requiredSingleConsol - input.singleConsolationAvailableStock} unit(s) or disable single-play consolation.`
    );
  }

  if (!withinRewardBudget) {
    const overCentavos = totalRewardLiabilityCentavos - maxRewardBudgetCentavos;
    checks.push({
      code: 'REWARD_BUDGET_EXCEEDED',
      passed: false,
      severity: 'BLOCKER',
      message: `Total reward liability (₱${fromCentavos(totalRewardLiabilityCentavos).toFixed(2)}) exceeds the ${maxRewardBudgetPercent}% reward budget ceiling (₱${fromCentavos(maxRewardBudgetCentavos).toFixed(2)}) by ₱${fromCentavos(overCentavos).toFixed(2)}.`,
    });
    recommendations.push(
      `Cut total reward costs by ₱${fromCentavos(overCentavos).toFixed(2)} (reduce high-cost prize quantities, lower candy unit cost, or raise future package price).`
    );
  } else {
    checks.push({
      code: 'REWARD_BUDGET_OK',
      passed: true,
      severity: 'BLOCKER',
      message: `Reward liability is within the ${maxRewardBudgetPercent}% budget ceiling (${rewardBudgetUtilizationPercent}% used).`,
    });
  }

  if (!meetsProfitTarget) {
    const gapCentavos = targetContributionCentavos - projectedNetProfitCentavos;
    checks.push({
      code: 'PROFIT_TARGET_BELOW',
      passed: false,
      severity: 'WARNING',
      message: `Projected net margin (${projectedNetMarginPercent}%) is below the ${targetProfitPercent}% business target by ₱${fromCentavos(gapCentavos).toFixed(2)} after operating expenses & fees.`,
    });
    recommendations.push(
      `To reach the ${targetProfitPercent}% net-profit target, trim ₱${fromCentavos(gapCentavos).toFixed(2)} from prizes or operating expenses, or increase future package pricing.`
    );
  } else {
    checks.push({
      code: 'PROFIT_TARGET_ON_TRACK',
      passed: true,
      severity: 'WARNING',
      message: `Projected net margin (${projectedNetMarginPercent}%) meets the ${targetProfitPercent}% target (estimate only — not guaranteed).`,
    });
  }

  if (leftoverCircles > 0) {
    checks.push({
      code: 'LEFTOVER_CIRCLES_NOTE',
      passed: true,
      severity: 'WARNING',
      message: `${leftoverCircles} circle(s) cannot form a 3-circle package when single-circle play is disabled.`,
    });
  }

  // Disclosed package-level probabilities
  const probabilities: ScratchProbabilityRow[] = [];
  if (totalPlayUnits > 0) {
    for (const p of mainPrizes) {
      probabilities.push({
        label: p.name,
        poolType: 'MAIN',
        quantity: Math.floor(p.totalQuantity),
        probabilityPercent: round2((Math.floor(p.totalQuantity) / totalPlayUnits) * 100),
        unitCost: fromCentavos(Math.round(p.unitCostCentavos)),
      });
    }
    if (santaTriggerCount > 0) {
      probabilities.push({
        label: 'Santa Bonus Prize Wheel Trigger',
        poolType: 'SANTA_TRIGGER',
        quantity: santaTriggerCount,
        probabilityPercent: round2((santaTriggerCount / totalPlayUnits) * 100),
        unitCost: fromCentavos(avgSantaPrizeCostCentavos),
      });
    }
    const lossProb = Math.max(
      0,
      round2(100 - probabilities.reduce((acc, r) => acc + r.probabilityPercent, 0))
    );
    if (losingUnits > 0) {
      const hasConsol =
        (input.package3Enabled && candyQtyPerLossPkg > 0) ||
        (input.singlePlayEnabled && input.singleConsolationEnabled && singleConsolQty > 0);
      probabilities.push({
        label: hasConsol
          ? 'No Main Prize (Consolation Applies)'
          : 'No Prize (Standard Loss)',
        poolType: hasConsol ? 'LOSS_CONSOLATION' : 'LOSS_NO_REWARD',
        quantity: losingUnits,
        probabilityPercent: lossProb,
        unitCost:
          expectedLosingPackages3 > 0
            ? fromCentavos(candyQtyPerLossPkg * Math.round(input.candyUnitCostCentavos))
            : 0,
      });
    }
  }

  // Multi sell-through scenarios (50%, 75%, 100%)
  const scenarios: ScratchScenarioSummary[] = [50, 75, 100].map((pct) => {
    const cSold = Math.floor((totalCircles * pct) / 100);
    const p3 = input.package3Enabled ? Math.floor(Math.round((cSold * sharePct) / 100) / 3) : 0;
    const s1 = input.singlePlayEnabled ? cSold - p3 * 3 : 0;
    const revC =
      p3 * Math.max(0, Math.round(input.package3PriceCentavos)) +
      s1 * Math.max(0, Math.round(input.singlePriceCentavos));
    const scale = totalCircles > 0 ? cSold / totalCircles : 0;
    const rewC = Math.round(totalRewardLiabilityCentavos * scale);
    const opsFeeC = estimatedOperatingExpensesCentavos + Math.round((revC * feePct) / 100);
    const netC = revC - rewC - opsFeeC;
    return {
      sellThroughPercent: pct,
      circlesSold: cSold,
      expectedPackages3: p3,
      expectedSingles: s1,
      grossRevenue: fromCentavos(revC),
      totalRewardCost: fromCentavos(rewC),
      operatingAndFeeCosts: fromCentavos(opsFeeC),
      projectedNetProfit: fromCentavos(netC),
      projectedNetMarginPercent: revC > 0 ? round2((netC / revC) * 100) : 0,
    };
  });

  const canActivate = checks.every((c) => c.severity !== 'BLOCKER' || c.passed);

  return {
    totalCircles,
    totalPlayUnits,
    expectedPackages3,
    expectedSingles,
    leftoverCircles,
    expectedGrossSalesCentavos,
    expectedGrossSales: fromCentavos(expectedGrossSalesCentavos),
    estimatedPaymentFeesCentavos,
    estimatedPaymentFees: fromCentavos(estimatedPaymentFeesCentavos),
    expectedNetRevenueCentavos,
    expectedNetRevenue: fromCentavos(expectedNetRevenueCentavos),
    maxRewardBudgetPercent,
    maxRewardBudgetCentavos,
    maxRewardBudget: fromCentavos(maxRewardBudgetCentavos),
    targetProfitPercent,
    targetContributionCentavos,
    targetContribution: fromCentavos(targetContributionCentavos),
    mainPrizeCount,
    mainPrizeLiabilityCentavos,
    mainPrizeLiability: fromCentavos(mainPrizeLiabilityCentavos),
    santaTriggerCount,
    avgSantaPrizeCostCentavos,
    santaBonusLiabilityCentavos,
    santaBonusLiability: fromCentavos(santaBonusLiabilityCentavos),
    worstCaseSantaLiabilityCentavos,
    expectedLosingPackages3,
    packageCandyLiabilityCentavos,
    packageCandyLiability: fromCentavos(packageCandyLiabilityCentavos),
    expectedLosingSingles,
    singleConsolationLiabilityCentavos,
    singleConsolationLiability: fromCentavos(singleConsolationLiabilityCentavos),
    totalRewardLiabilityCentavos,
    totalRewardLiability: fromCentavos(totalRewardLiabilityCentavos),
    rewardBudgetUtilizationPercent,
    estimatedOperatingExpensesCentavos,
    estimatedOperatingExpenses: fromCentavos(estimatedOperatingExpensesCentavos),
    projectedNetProfitCentavos,
    projectedNetProfit: fromCentavos(projectedNetProfitCentavos),
    projectedNetMarginPercent,
    meetsProfitTarget,
    withinRewardBudget,
    canActivate,
    activationChecks: checks,
    recommendations,
    probabilities,
    scenarios,
    disclaimer:
      'Projections are deterministic mathematical estimates based on actual acquisition costs and assumed sell-through. The 40% net-profit figure is a planning target, never a guarantee. Outcomes are never manipulated during an active batch.',
  };
}

export interface SimulatorCandidateProduct {
  productId: number;
  name: string;
  unitCost: number;
  availableStock: number;
  colorHex?: string;
}

export interface RecommendedPrizeRow {
  productId: number;
  name: string;
  unitCostCentavos: number;
  recommendedQuantity: number;
  totalCost: number;
  colorHex: string;
  probabilityPercent: number;
}

export interface SimulatorRecommendationResult {
  feasible: boolean;
  reason: string;
  maxRewardBudget: number;
  reservedCandyAndConsolationBudget: number;
  reservedSantaBudget: number;
  availableMainPrizeBudget: number;
  allocatedMainPrizeCost: number;
  remainingBuffer: number;
  recommendedPrizes: RecommendedPrizeRow[];
}

const DEFAULT_SLICE_PALETTE = [
  '#0D9488',
  '#2563EB',
  '#D97706',
  '#7C3AED',
  '#DC2626',
  '#059669',
  '#DB2777',
  '#4F46E5',
];

/**
 * Deterministic, mathematically verifiable prize-distribution recommender.
 * Never alters active batches — only suggests draft quantities within the approved 60% budget ceiling.
 */
export function recommendScratchDistribution(params: {
  totalCircles: number;
  package3Enabled: boolean;
  package3Price: number;
  singlePlayEnabled: boolean;
  singlePrice: number;
  expectedPackage3SharePercent: number;
  maxRewardBudgetPercent: number;
  candyUnitCost: number;
  package3LossCandyQty: number;
  singleConsolationEnabled: boolean;
  singleConsolationUnitCost: number;
  singleConsolationQty: number;
  santaBonusEnabled: boolean;
  santaTriggerCount: number;
  avgSantaPrizeCost: number;
  candidates: SimulatorCandidateProduct[];
}): SimulatorRecommendationResult {
  const totalCircles = Math.max(3, Math.min(1000, Math.floor(params.totalCircles)));
  let sharePct = params.expectedPackage3SharePercent;
  if (params.package3Enabled && !params.singlePlayEnabled) sharePct = 100;
  else if (!params.package3Enabled && params.singlePlayEnabled) sharePct = 0;

  const pkg3 = params.package3Enabled ? Math.floor(Math.round((totalCircles * sharePct) / 100) / 3) : 0;
  const singles = params.singlePlayEnabled ? totalCircles - pkg3 * 3 : 0;
  const totalPlayUnits = pkg3 + singles;

  const grossRevC = pkg3 * toCentavos(params.package3Price) + singles * toCentavos(params.singlePrice);
  const maxBudgetC = Math.round((grossRevC * Math.min(100, Math.max(1, params.maxRewardBudgetPercent))) / 100);

  // Conservative baseline: reserve candy/consolation cost assuming up to 85% losing plays
  const estLossPkg = Math.ceil(pkg3 * 0.85);
  const estLossSingle = Math.ceil(singles * 0.85);
  const candyReserveC =
    estLossPkg * Math.max(0, Math.floor(params.package3LossCandyQty)) * toCentavos(params.candyUnitCost) +
    (params.singleConsolationEnabled
      ? estLossSingle *
        Math.max(0, Math.floor(params.singleConsolationQty)) *
        toCentavos(params.singleConsolationUnitCost)
      : 0);

  const santaTriggers = params.santaBonusEnabled ? Math.max(0, Math.floor(params.santaTriggerCount)) : 0;
  const santaReserveC = santaTriggers * toCentavos(params.avgSantaPrizeCost);
  const availableMainC = maxBudgetC - candyReserveC - santaReserveC;

  if (availableMainC <= 0) {
    return {
      feasible: false,
      reason: `Consolation + Santa reserves (₱${fromCentavos(candyReserveC + santaReserveC).toFixed(2)}) already consume the entire ${params.maxRewardBudgetPercent}% reward budget (₱${fromCentavos(maxBudgetC).toFixed(2)}). Lower candy unit cost, reduce Santa triggers, or raise package price.`,
      maxRewardBudget: fromCentavos(maxBudgetC),
      reservedCandyAndConsolationBudget: fromCentavos(candyReserveC),
      reservedSantaBudget: fromCentavos(santaReserveC),
      availableMainPrizeBudget: 0,
      allocatedMainPrizeCost: 0,
      remainingBuffer: fromCentavos(availableMainC),
      recommendedPrizes: [],
    };
  }

  const valid = params.candidates
    .filter((c) => c.unitCost > 0 && c.availableStock > 0)
    .sort((a, b) => a.unitCost - b.unitCost);

  if (valid.length === 0) {
    return {
      feasible: false,
      reason: 'No in-stock candidate products with positive unit cost were provided.',
      maxRewardBudget: fromCentavos(maxBudgetC),
      reservedCandyAndConsolationBudget: fromCentavos(candyReserveC),
      reservedSantaBudget: fromCentavos(santaReserveC),
      availableMainPrizeBudget: fromCentavos(availableMainC),
      allocatedMainPrizeCost: 0,
      remainingBuffer: fromCentavos(availableMainC),
      recommendedPrizes: [],
    };
  }

  // Round-robin balanced allocation favoring affordable frequent wins + fewer premium grand prizes
  const counts = new Map<number, number>();
  let spentC = 0;
  let totalAllocatedQty = 0;
  const maxMainWins = Math.max(1, Math.floor(totalPlayUnits * 0.25) - santaTriggers);

  // Pass 1: try to include at least 1 of each candidate that fits (so grand prizes are winnable)
  for (const c of [...valid].reverse()) {
    const costC = toCentavos(c.unitCost);
    if (costC <= availableMainC - spentC && totalAllocatedQty < maxMainWins) {
      counts.set(c.productId, 1);
      spentC += costC;
      totalAllocatedQty += 1;
    }
  }

  // Pass 2: fill remaining budget with lower-cost prizes first for enjoyable hit rate
  let progress = true;
  while (progress && totalAllocatedQty < maxMainWins) {
    progress = false;
    for (const c of valid) {
      const currentQty = counts.get(c.productId) ?? 0;
      const costC = toCentavos(c.unitCost);
      if (
        currentQty < c.availableStock &&
        costC <= availableMainC - spentC &&
        totalAllocatedQty < maxMainWins
      ) {
        counts.set(c.productId, currentQty + 1);
        spentC += costC;
        totalAllocatedQty += 1;
        progress = true;
      }
    }
  }

  const recommendedPrizes: RecommendedPrizeRow[] = valid
    .map((c, idx) => {
      const qty = counts.get(c.productId) ?? 0;
      const costC = toCentavos(c.unitCost);
      return {
        productId: c.productId,
        name: c.name,
        unitCostCentavos: costC,
        recommendedQuantity: qty,
        totalCost: fromCentavos(qty * costC),
        colorHex: c.colorHex || DEFAULT_SLICE_PALETTE[idx % DEFAULT_SLICE_PALETTE.length],
        probabilityPercent: totalPlayUnits > 0 ? round2((qty / totalPlayUnits) * 100) : 0,
      };
    })
    .filter((r) => r.recommendedQuantity > 0);

  return {
    feasible: recommendedPrizes.length > 0,
    reason:
      recommendedPrizes.length > 0
        ? `Allocated ${totalAllocatedQty} winning prize(s) within the ${params.maxRewardBudgetPercent}% reward budget ceiling, leaving a ₱${fromCentavos(availableMainC - spentC).toFixed(2)} safety buffer.`
        : 'Candidate products are all more expensive than the available main prize budget.',
    maxRewardBudget: fromCentavos(maxBudgetC),
    reservedCandyAndConsolationBudget: fromCentavos(candyReserveC),
    reservedSantaBudget: fromCentavos(santaReserveC),
    availableMainPrizeBudget: fromCentavos(availableMainC),
    allocatedMainPrizeCost: fromCentavos(spentC),
    remainingBuffer: fromCentavos(availableMainC - spentC),
    recommendedPrizes,
  };
}

export function validateCircleSelectionNumbers(
  selectedNumbers: number[],
  totalCircles: number,
  mode: ScratchPlayMode
): { ok: true; normalized: number[] } | { ok: false; error: string } {
  const requiredCount = mode === 'PACKAGE_3' ? 3 : 1;
  if (!Array.isArray(selectedNumbers) || selectedNumbers.length !== requiredCount) {
    return {
      ok: false,
      error:
        mode === 'PACKAGE_3'
          ? 'Three-Circle Package requires selecting exactly 3 circles.'
          : 'Single-Circle Play requires selecting exactly 1 circle.',
    };
  }
  const seen = new Set<number>();
  const normalized: number[] = [];
  for (const raw of selectedNumbers) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > totalCircles) {
      return {
        ok: false,
        error: `Circle number must be an integer between 1 and ${totalCircles}.`,
      };
    }
    if (seen.has(n)) {
      return { ok: false, error: 'Duplicate circle numbers cannot be selected in the same play.' };
    }
    seen.add(n);
    normalized.push(n);
  }
  normalized.sort((a, b) => a - b);
  return { ok: true, normalized };
}

export const INFEASIBLE_ROIC_MESSAGE = '40% TARGET NOT FEASIBLE UNDER CURRENT INPUTS.';

export interface AutoConfigRequestInput {
  category: ScratchCategory;
  legalVerified: boolean;
  investedCapitalCentavos: number;
  allocatedOpexCentavos: number;
  targetRoicPercent?: number;
  maxRewardBudgetPercent?: number;
  estimatedPaymentFeePercent?: number;
  expectedPackage3SharePercent?: number;
  candyUnitCostCentavos: number;
  candyAvailableStock?: number | null;
  package3LossCandyQty?: number;
  singleConsolationEnabled?: boolean;
  singleConsolationUnitCostCentavos?: number;
  singleConsolationAvailableStock?: number | null;
  santaBonusEnabled?: boolean;
  candidates: SimulatorCandidateProduct[];
}

export interface AutoConfigCandidateOption {
  optionCode: string;
  label: string;
  totalCircles: number;
  singlePrice: number;
  package3Price: number;
  santaTriggerCount: number;
  expectedGrossSales: number;
  totalRewardLiability: number;
  allocatedOpex: number;
  estimatedFees: number;
  projectedNetProfit: number;
  projectedNetMarginPercent: number;
  projectedRoicPercent: number;
  breakEvenPlayUnits: number;
  feasibleForRoicTarget: boolean;
  canActivateNow: boolean;
  recommendedPrizes: RecommendedPrizeRow[];
  santaWheelPrizes: Array<{
    productId: number;
    name: string;
    unitCostCentavos: number;
    totalQuantity: number;
    colorHex: string;
    weight: number;
  }>;
  projection: ScratchFinancialProjection;
}

export interface AutoConfigProposalResult {
  feasible: boolean;
  targetRoicPercent: number;
  feasibilityMessage: string;
  investedCapital: number;
  allocatedOpex: number;
  requiredNetProfit: number;
  diagnosticNotes: string[];
  selectedOption: AutoConfigCandidateOption | null;
  options: AutoConfigCandidateOption[];
}

/**
 * Engine 2 — Automatic Game Configuration Engine
 * Evaluates multiple circle counts and pricing structures against real invested capital,
 * in-stock prize costs, Santa Bonus pool, and allocated operating expenses.
 * Explicitly returns "40% TARGET NOT FEASIBLE UNDER CURRENT INPUTS." if unattainable.
 */
export function generateScratchConfigProposals(
  input: AutoConfigRequestInput
): AutoConfigProposalResult {
  const targetRoicPercent = Math.max(1, Math.min(200, Number(input.targetRoicPercent ?? 40)));
  const maxRewardBudgetPercent = Math.max(
    10,
    Math.min(80, Number(input.maxRewardBudgetPercent ?? 60))
  );
  const feePct = Math.max(0, Math.min(25, Number(input.estimatedPaymentFeePercent ?? 0)));
  const sharePct = Math.max(0, Math.min(100, Number(input.expectedPackage3SharePercent ?? 80)));
  const investedCapitalC = Math.max(0, Math.round(input.investedCapitalCentavos || 0));
  const opexC = Math.max(0, Math.round(input.allocatedOpexCentavos || 0));
  const lossCandyQty = Math.max(0, Math.floor(input.package3LossCandyQty ?? 3));

  const requiredNetProfitC =
    investedCapitalC > 0 ? Math.round((investedCapitalC * targetRoicPercent) / 100) : 0;

  const validCandidates = input.candidates
    .filter((c) => c.unitCost > 0 && c.availableStock > 0)
    .sort((a, b) => a.unitCost - b.unitCost);

  const presets: Array<{
    optionCode: string;
    label: string;
    totalCircles: number;
    singlePriceCentavos: number;
    package3PriceCentavos: number;
    santaTriggerCount: number;
  }> =
    input.category === 'YOUTH'
      ? [
          {
            optionCode: 'YOUTH_STD_600',
            label: 'Youth Standard (600 circles · ₱1 / ₱5)',
            totalCircles: 600,
            singlePriceCentavos: 100,
            package3PriceCentavos: 500,
            santaTriggerCount: input.santaBonusEnabled === false ? 0 : 4,
          },
          {
            optionCode: 'YOUTH_MAX_1000',
            label: 'Youth Full Board (1,000 circles · ₱1 / ₱5)',
            totalCircles: 1000,
            singlePriceCentavos: 100,
            package3PriceCentavos: 500,
            santaTriggerCount: input.santaBonusEnabled === false ? 0 : 6,
          },
          {
            optionCode: 'YOUTH_BOOST_1000',
            label: 'Youth Value Tier (1,000 circles · ₱2 / ₱8)',
            totalCircles: 1000,
            singlePriceCentavos: 200,
            package3PriceCentavos: 800,
            santaTriggerCount: input.santaBonusEnabled === false ? 0 : 6,
          },
        ]
      : [
          {
            optionCode: 'ADULT_COMPACT_600',
            label: 'Balanced Board (600 circles · ₱1 / ₱5)',
            totalCircles: 600,
            singlePriceCentavos: 100,
            package3PriceCentavos: 500,
            santaTriggerCount: input.santaBonusEnabled === false ? 0 : 5,
          },
          {
            optionCode: 'ADULT_FULL_1000',
            label: 'Official 1,000-Circle Board (₱1 / ₱5)',
            totalCircles: 1000,
            singlePriceCentavos: 100,
            package3PriceCentavos: 500,
            santaTriggerCount: input.santaBonusEnabled === false ? 0 : 8,
          },
          {
            optionCode: 'ADULT_HIGH_YIELD_1000',
            label: 'High-Capital Board (1,000 circles · ₱2 / ₱8)',
            totalCircles: 1000,
            singlePriceCentavos: 200,
            package3PriceCentavos: 800,
            santaTriggerCount: input.santaBonusEnabled === false ? 0 : 8,
          },
          {
            optionCode: 'ADULT_PREMIUM_1000',
            label: 'Premium Capital Board (1,000 circles · ₱2 / ₱10)',
            totalCircles: 1000,
            singlePriceCentavos: 200,
            package3PriceCentavos: 1000,
            santaTriggerCount: input.santaBonusEnabled === false ? 0 : 10,
          },
        ];

  const options: AutoConfigCandidateOption[] = presets.map((preset) => {
    const santaEnabled = input.santaBonusEnabled !== false && preset.santaTriggerCount > 0;
    // Pick up to 3 in-stock items for Santa Bonus Wheel (if enabled & stock allows)
    const santaWheelPrizes: AutoConfigCandidateOption['santaWheelPrizes'] = [];
    if (santaEnabled && validCandidates.length > 0) {
      const topChoices = [...validCandidates].slice(-3);
      let remainingTriggers = preset.santaTriggerCount;
      topChoices.forEach((cand, idx) => {
        if (remainingTriggers <= 0) return;
        const alloc =
          idx === topChoices.length - 1
            ? Math.min(cand.availableStock, Math.max(1, remainingTriggers))
            : Math.min(cand.availableStock, Math.max(1, Math.floor(preset.santaTriggerCount / topChoices.length)));
        if (alloc > 0) {
          santaWheelPrizes.push({
            productId: cand.productId,
            name: `Santa ${cand.name}`,
            unitCostCentavos: toCentavos(cand.unitCost),
            totalQuantity: alloc,
            colorHex: cand.colorHex || DEFAULT_SLICE_PALETTE[(idx + 3) % DEFAULT_SLICE_PALETTE.length],
            weight: Math.max(1, topChoices.length - idx),
          });
          remainingTriggers -= alloc;
        }
      });
    }

    const santaQty = santaWheelPrizes.reduce((s, p) => s + p.totalQuantity, 0);
    const effectiveSantaTriggers = santaQty > 0 ? Math.min(preset.santaTriggerCount, santaQty) : 0;
    const avgSantaCost =
      santaQty > 0
        ? fromCentavos(
            Math.round(
              santaWheelPrizes.reduce((s, p) => s + p.unitCostCentavos * p.totalQuantity, 0) /
                santaQty
            )
          )
        : 0;

    // Reserve stock already allocated to Santa wheel before main prize distribution
    const santaUsedByProd = new Map<number, number>();
    for (const sp of santaWheelPrizes) {
      santaUsedByProd.set(sp.productId, (santaUsedByProd.get(sp.productId) ?? 0) + sp.totalQuantity);
    }

    const mainCandidates = validCandidates
      .map((c) => ({
        ...c,
        availableStock: Math.max(0, c.availableStock - (santaUsedByProd.get(c.productId) ?? 0)),
      }))
      .filter((c) => c.availableStock > 0);

    const dist = recommendScratchDistribution({
      totalCircles: preset.totalCircles,
      package3Enabled: true,
      package3Price: fromCentavos(preset.package3PriceCentavos),
      singlePlayEnabled: true,
      singlePrice: fromCentavos(preset.singlePriceCentavos),
      expectedPackage3SharePercent: sharePct,
      maxRewardBudgetPercent,
      candyUnitCost: fromCentavos(input.candyUnitCostCentavos),
      package3LossCandyQty: lossCandyQty,
      singleConsolationEnabled: Boolean(input.singleConsolationEnabled),
      singleConsolationUnitCost: fromCentavos(input.singleConsolationUnitCostCentavos ?? 0),
      singleConsolationQty: 1,
      santaBonusEnabled: effectiveSantaTriggers > 0,
      santaTriggerCount: effectiveSantaTriggers,
      avgSantaPrizeCost: avgSantaCost,
      candidates: mainCandidates,
    });

    const prizeInputs: ScratchPrizeInput[] = [
      ...dist.recommendedPrizes.map((rp) => {
        const match = validCandidates.find((c) => c.productId === rp.productId);
        return {
          productId: rp.productId,
          name: rp.name,
          poolType: 'MAIN' as const,
          unitCostCentavos: rp.unitCostCentavos,
          totalQuantity: rp.recommendedQuantity,
          availableStock: match?.availableStock ?? rp.recommendedQuantity,
        };
      }),
      ...santaWheelPrizes.map((sp) => {
        const match = validCandidates.find((c) => c.productId === sp.productId);
        return {
          productId: sp.productId,
          name: sp.name,
          poolType: 'SANTA_WHEEL' as const,
          unitCostCentavos: sp.unitCostCentavos,
          totalQuantity: sp.totalQuantity,
          weight: sp.weight,
          availableStock: match?.availableStock ?? sp.totalQuantity,
        };
      }),
    ];

    const projection = computeScratchFinancialProjection({
      totalCircles: preset.totalCircles,
      singlePlayEnabled: true,
      singlePriceCentavos: preset.singlePriceCentavos,
      package3Enabled: true,
      package3PriceCentavos: preset.package3PriceCentavos,
      expectedPackage3SharePercent: sharePct,
      package3LossCandyQty: lossCandyQty,
      candyUnitCostCentavos: input.candyUnitCostCentavos,
      candyAvailableStock: input.candyAvailableStock,
      singleConsolationEnabled: Boolean(input.singleConsolationEnabled),
      singleConsolationQty: 1,
      singleConsolationUnitCostCentavos: input.singleConsolationUnitCostCentavos ?? 0,
      singleConsolationAvailableStock: input.singleConsolationAvailableStock,
      santaBonusEnabled: effectiveSantaTriggers > 0,
      santaTriggerCount: effectiveSantaTriggers,
      prizes: prizeInputs,
      targetProfitPercent: targetRoicPercent,
      maxRewardBudgetPercent,
      estimatedOperatingExpensesCentavos: opexC,
      estimatedPaymentFeePercent: feePct,
      category: input.category,
      legalVerified: input.legalVerified,
    });

    const projectedRoicPercent =
      investedCapitalC > 0
        ? round2((projection.projectedNetProfitCentavos / investedCapitalC) * 100)
        : projection.projectedNetMarginPercent;

    // Break-even play units based on average revenue per unit minus variable reward cost per unit
    const avgRevPerUnitC =
      projection.totalPlayUnits > 0
        ? Math.round(projection.expectedGrossSalesCentavos / projection.totalPlayUnits)
        : 0;
    const avgRewardPerUnitC =
      projection.totalPlayUnits > 0
        ? Math.round(projection.totalRewardLiabilityCentavos / projection.totalPlayUnits)
        : 0;
    const unitContributionC = Math.max(1, avgRevPerUnitC - avgRewardPerUnitC);
    const fixedCostsC = opexC + projection.estimatedPaymentFeesCentavos;
    const breakEvenPlayUnits =
      avgRevPerUnitC > avgRewardPerUnitC ? Math.ceil(fixedCostsC / unitContributionC) : 999999;

    const feasibleForRoicTarget =
      dist.feasible &&
      projection.withinRewardBudget &&
      projection.projectedNetProfitCentavos > 0 &&
      (investedCapitalC > 0
        ? projectedRoicPercent >= targetRoicPercent
        : projection.projectedNetMarginPercent >= targetRoicPercent);

    return {
      optionCode: preset.optionCode,
      label: preset.label,
      totalCircles: preset.totalCircles,
      singlePrice: fromCentavos(preset.singlePriceCentavos),
      package3Price: fromCentavos(preset.package3PriceCentavos),
      santaTriggerCount: effectiveSantaTriggers,
      expectedGrossSales: projection.expectedGrossSales,
      totalRewardLiability: projection.totalRewardLiability,
      allocatedOpex: fromCentavos(opexC),
      estimatedFees: projection.estimatedPaymentFees,
      projectedNetProfit: projection.projectedNetProfit,
      projectedNetMarginPercent: projection.projectedNetMarginPercent,
      projectedRoicPercent,
      breakEvenPlayUnits,
      feasibleForRoicTarget,
      canActivateNow: projection.canActivate && feasibleForRoicTarget,
      recommendedPrizes: dist.recommendedPrizes,
      santaWheelPrizes,
      projection,
    };
  });

  // Prefer the first standard ₱1/₱5 feasible option; fallback to highest feasible ROIC option
  const feasibleOptions = options.filter((o) => o.feasibleForRoicTarget);
  const selectedOption =
    feasibleOptions[0] ??
    [...options].sort((a, b) => b.projectedRoicPercent - a.projectedRoicPercent)[0] ??
    null;

  const diagnosticNotes: string[] = [];
  if (validCandidates.length === 0) {
    diagnosticNotes.push('No in-stock branch prize inventory with positive cost is available.');
  }
  if (feasibleOptions.length === 0 && selectedOption) {
    const gapC = Math.max(0, requiredNetProfitC - toCentavos(selectedOption.projectedNetProfit));
    diagnosticNotes.push(
      `Best mathematical candidate (${selectedOption.label}) yields ₱${selectedOption.projectedNetProfit.toFixed(2)} net profit (${selectedOption.projectedRoicPercent}% ROIC vs ${targetRoicPercent}% target, shortfall ₱${fromCentavos(gapC).toFixed(2)}).`
    );
    if (opexC > 0) {
      diagnosticNotes.push(
        `Allocated operating expenses total ₱${fromCentavos(opexC).toFixed(2)} and invested capital base is ₱${fromCentavos(investedCapitalC).toFixed(2)}.`
      );
    }
    diagnosticNotes.push(
      'Options: reduce operating costs, negotiate lower supplier prize costs, adjust batch pricing before activation, or run additional boards without falsifying probabilities.'
    );
  }

  return {
    feasible: feasibleOptions.length > 0,
    targetRoicPercent,
    feasibilityMessage:
      feasibleOptions.length > 0 && selectedOption
        ? `Generated ${feasibleOptions.length} compliant Scratch-to-Reveal option(s) meeting the ${targetRoicPercent}% ROIC target (${selectedOption.projectedRoicPercent}% projected ROIC · ${selectedOption.projectedNetMarginPercent}% net margin).`
        : INFEASIBLE_ROIC_MESSAGE,
    investedCapital: fromCentavos(investedCapitalC),
    allocatedOpex: fromCentavos(opexC),
    requiredNetProfit: fromCentavos(requiredNetProfitC),
    diagnosticNotes,
    selectedOption,
    options,
  };
}
