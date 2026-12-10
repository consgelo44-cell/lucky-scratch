import type {
  LegalAuthorizationRecord,
  PlayEligibilityResult,
  PrizeConfigRecord,
} from './types.ts';

export interface UnitEconomicsInput {
  purchaseQuantity: number;
  unitsPerPurchaseUnit: number;
  totalPurchaseCost: number;
  markupPercent: number;
}

export interface UnitEconomicsResult {
  totalSellingUnits: number;
  costPerSellingUnit: number;
  suggestedSellingPrice: number;
  expectedProfitPerUnit: number;
  expectedMarginPercent: number;
}

export function roundCurrency(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function calculateUnitEconomics(input: UnitEconomicsInput): UnitEconomicsResult {
  if (input.purchaseQuantity <= 0) {
    throw new Error('Purchase quantity must be greater than zero.');
  }
  if (input.unitsPerPurchaseUnit <= 0) {
    throw new Error('Units per purchase unit must be greater than zero.');
  }
  if (input.totalPurchaseCost < 0) {
    throw new Error('Total purchase cost cannot be negative.');
  }
  if (input.markupPercent < 0) {
    throw new Error('Markup percent cannot be negative.');
  }

  const totalSellingUnits = input.purchaseQuantity * input.unitsPerPurchaseUnit;
  const costPerSellingUnit = roundCurrency(input.totalPurchaseCost / totalSellingUnits);
  const suggestedSellingPrice = roundCurrency(
    costPerSellingUnit * (1 + input.markupPercent / 100)
  );
  const expectedProfitPerUnit = roundCurrency(suggestedSellingPrice - costPerSellingUnit);
  const expectedMarginPercent =
    suggestedSellingPrice > 0
      ? roundCurrency((expectedProfitPerUnit / suggestedSellingPrice) * 100)
      : 0;

  return {
    totalSellingUnits,
    costPerSellingUnit,
    suggestedSellingPrice,
    expectedProfitPerUnit,
    expectedMarginPercent,
  };
}

export interface PrizeCostSimulatorItem {
  name: string;
  probabilityPercent: number;
  unitCost: number;
}

export interface VolumeProjection {
  dailyPlays: number;
  dailyRevenue: number;
  dailyExpectedPrizeCost: number;
  dailyGrossContribution: number;
  dailyEstimatedNet: number;
}

export interface ExpectedPrizeCostResult {
  totalProbabilityPercent: number;
  expectedPrizeCostPerPlay: number;
  revenuePerPlay: number;
  expectedGrossContributionPerPlay: number;
  prizePayoutRatioPercent: number;
  breakEvenPlaysPerDay: number | null;
  warnings: string[];
  projections: VolumeProjection[];
}

export function calculateExpectedPrizeCost(
  prizes: PrizeCostSimulatorItem[],
  playPrice: number,
  dailyOperatingExpense: number
): ExpectedPrizeCostResult {
  const totalProbabilityPercent = roundCurrency(
    prizes.reduce((acc, p) => acc + p.probabilityPercent, 0)
  );

  const expectedPrizeCostPerPlay = roundCurrency(
    prizes.reduce((acc, p) => acc + (p.probabilityPercent / 100) * p.unitCost, 0)
  );

  const expectedGrossContributionPerPlay = roundCurrency(playPrice - expectedPrizeCostPerPlay);
  const prizePayoutRatioPercent =
    playPrice > 0 ? roundCurrency((expectedPrizeCostPerPlay / playPrice) * 100) : 0;

  const breakEvenPlaysPerDay =
    expectedGrossContributionPerPlay > 0
      ? Math.ceil(dailyOperatingExpense / expectedGrossContributionPerPlay)
      : null;

  const warnings: string[] = [];
  if (Math.abs(totalProbabilityPercent - 100) > 0.01) {
    warnings.push(
      `Prize probabilities currently total ${totalProbabilityPercent.toFixed(2)}% (must equal 100.00%).`
    );
  }
  if (playPrice <= 0) {
    warnings.push('Play price must be greater than ₱0.00.');
  }
  if (expectedGrossContributionPerPlay <= 0) {
    warnings.push(
      'Financially unsustainable: expected prize cost meets or exceeds the play price per spin.'
    );
  } else if (prizePayoutRatioPercent > 75) {
    warnings.push(
      `High prize payout ratio (${prizePayoutRatioPercent.toFixed(1)}%): margin may be too thin to cover operating expenses.`
    );
  }

  const volumes = [50, 100, 250, 500, 1000];
  const projections: VolumeProjection[] = volumes.map((dailyPlays) => {
    const dailyRevenue = roundCurrency(dailyPlays * playPrice);
    const dailyExpectedPrizeCost = roundCurrency(dailyPlays * expectedPrizeCostPerPlay);
    const dailyGrossContribution = roundCurrency(dailyPlays * expectedGrossContributionPerPlay);
    const dailyEstimatedNet = roundCurrency(dailyGrossContribution - dailyOperatingExpense);
    return {
      dailyPlays,
      dailyRevenue,
      dailyExpectedPrizeCost,
      dailyGrossContribution,
      dailyEstimatedNet,
    };
  });

  return {
    totalProbabilityPercent,
    expectedPrizeCostPerPlay,
    revenuePerPlay: roundCurrency(playPrice),
    expectedGrossContributionPerPlay,
    prizePayoutRatioPercent,
    breakEvenPlaysPerDay,
    warnings,
    projections,
  };
}

export type ProfitTargetMode = 'ROI_ON_CAPITAL' | 'GROSS_MARGIN';

export interface OptimizeOddsPrizeInput {
  name: string;
  unitCost: number;
  isConsolation?: boolean;
}

export interface OptimizeOddsResult {
  feasible: boolean;
  probabilities: number[];
  targetExpectedCost: number;
  expectedPrizeCost: number;
  expectedProfitPerPlay: number;
  achievedRoiPercent: number;
  achievedGrossMarginPercent: number;
  featuredWinRatePercent: number;
  suggestedPlayPrice: number;
  message: string;
}

/**
 * Computes transparent, fixed prize probabilities (summing to 100.00%) that achieve
 * the target profit margin while keeping every active slice genuinely winnable and
 * maximizing mid-tier/featured prize excitement for customer satisfaction.
 *
 * NOTE: This does NOT rig individual spins; spins remain cryptographically random
 * against the published probabilities shown to customers.
 */
export function optimizePrizeOddsForProfit(
  prizes: OptimizeOddsPrizeInput[],
  playPrice: number,
  targetPercent = 40,
  mode: ProfitTargetMode = 'ROI_ON_CAPITAL'
): OptimizeOddsResult {
  const n = prizes.length;
  if (n === 0) {
    return {
      feasible: false,
      probabilities: [],
      targetExpectedCost: 0,
      expectedPrizeCost: 0,
      expectedProfitPerPlay: 0,
      achievedRoiPercent: 0,
      achievedGrossMarginPercent: 0,
      featuredWinRatePercent: 0,
      suggestedPlayPrice: roundCurrency(Math.max(1, playPrice)),
      message: 'Add at least 2 active prize slices to optimize probabilities.',
    };
  }

  const safePrice = playPrice > 0 ? playPrice : 1;
  const clampedTarget =
    mode === 'GROSS_MARGIN'
      ? Math.min(95, Math.max(0, targetPercent))
      : Math.min(500, Math.max(0, targetPercent));

  const targetExpectedCost =
    mode === 'ROI_ON_CAPITAL'
      ? safePrice / (1 + clampedTarget / 100)
      : safePrice * (1 - clampedTarget / 100);

  const costs = prizes.map((p) => (Number.isFinite(p.unitCost) && p.unitCost >= 0 ? p.unitCost : 0));

  if (n === 1) {
    const cost = costs[0];
    const profit = roundCurrency(safePrice - cost);
    const roi = cost > 0 ? roundCurrency((profit / cost) * 100) : 999;
    const gm = roundCurrency((profit / safePrice) * 100);
    const rawSuggested =
      mode === 'ROI_ON_CAPITAL'
        ? cost * (1 + clampedTarget / 100)
        : clampedTarget < 100
        ? cost / (1 - clampedTarget / 100)
        : cost * 2;
    const suggestedPlayPrice = Math.max(0.25, Math.ceil(rawSuggested * 4) / 4);
    const feasible = cost <= targetExpectedCost + 1e-6;
    return {
      feasible,
      probabilities: [100],
      targetExpectedCost: roundCurrency(targetExpectedCost),
      expectedPrizeCost: roundCurrency(cost),
      expectedProfitPerPlay: profit,
      achievedRoiPercent: roi,
      achievedGrossMarginPercent: gm,
      featuredWinRatePercent: prizes[0].isConsolation ? 0 : 100,
      suggestedPlayPrice,
      message: feasible
        ? `Single slice meets the ${clampedTarget}% target.`
        : `Raise play price to at least ₱${suggestedPlayPrice.toFixed(2)} to hit ${clampedTarget}%.`,
    };
  }

  // Prefer the cheapest slice (tie-break: consolation first) as the balancing anchor
  let minIdx = 0;
  for (let i = 1; i < n; i++) {
    if (
      costs[i] < costs[minIdx] ||
      (costs[i] === costs[minIdx] && Boolean(prizes[i].isConsolation) && !prizes[minIdx].isConsolation)
    ) {
      minIdx = i;
    }
  }
  const minCost = costs[minIdx];

  const calcCost = (probs: number[]) =>
    probs.reduce((acc, p, i) => acc + (p / 100) * costs[i], 0);

  // Pick the highest friendly minimum slice probability that still fits inside targetExpectedCost
  const candidateFloors = [2, 1, 0.5, 0.2, 0.1].filter((f) => f * (n - 1) <= 60);
  let chosenFloor = candidateFloors[candidateFloors.length - 1] ?? 0.1;
  let floorDist: number[] = [];
  let minPossibleCost = Infinity;

  for (const floor of candidateFloors) {
    const dist = prizes.map((_, i) =>
      i === minIdx ? roundCurrency(100 - floor * (n - 1)) : floor
    );
    const c = calcCost(dist);
    floorDist = dist;
    minPossibleCost = c;
    chosenFloor = floor;
    if (c <= targetExpectedCost + 1e-6) {
      break;
    }
  }

  const buildMetrics = (probs: number[], feasible: boolean, note?: string): OptimizeOddsResult => {
    const exactCost = calcCost(probs);
    const expectedPrizeCost = roundCurrency(exactCost);
    const expectedProfitPerPlay = roundCurrency(safePrice - exactCost);
    const achievedRoiPercent =
      exactCost > 0 ? roundCurrency(((safePrice - exactCost) / exactCost) * 100) : 999;
    const achievedGrossMarginPercent = roundCurrency(((safePrice - exactCost) / safePrice) * 100);
    const featuredWinRatePercent = roundCurrency(
      probs.reduce((acc, p, i) => acc + (prizes[i].isConsolation ? 0 : p), 0)
    );
    const rawSuggested =
      mode === 'ROI_ON_CAPITAL'
        ? minPossibleCost * (1 + clampedTarget / 100)
        : clampedTarget < 100
        ? minPossibleCost / (1 - clampedTarget / 100)
        : minPossibleCost * 2;
    const suggestedPlayPrice = Math.max(0.25, Math.ceil(rawSuggested * 4) / 4);

    const modeLabel =
      mode === 'ROI_ON_CAPITAL' ? 'profit on capital (ROI)' : 'gross margin on revenue';

    return {
      feasible,
      probabilities: probs,
      targetExpectedCost: roundCurrency(targetExpectedCost),
      expectedPrizeCost,
      expectedProfitPerPlay,
      achievedRoiPercent,
      achievedGrossMarginPercent,
      featuredWinRatePercent,
      suggestedPlayPrice,
      message:
        note ??
        (feasible
          ? `Optimized fixed odds for ${clampedTarget}% ${modeLabel}: est. ${achievedRoiPercent.toFixed(1)}% ROI (${achievedGrossMarginPercent.toFixed(1)}% gross margin) with ${featuredWinRatePercent.toFixed(1)}% featured-prize win chance.`
          : `Lowest-cost prize mix (₱${exactCost.toFixed(2)}/spin) exceeds the ₱${targetExpectedCost.toFixed(2)} budget for ${clampedTarget}% ${modeLabel}. Set play price to ₱${suggestedPlayPrice.toFixed(2)} or lower prize unit costs.`),
    };
  };

  if (minPossibleCost > targetExpectedCost + 1e-6) {
    return buildMetrics(floorDist, false);
  }

  // Customer-satisfaction friendly high-excitement distribution:
  // Keeps all slices rewarding with smooth inverse-cost decay so mid-tier fun prizes hit often.
  const rawWeights = prizes.map((p, i) => {
    const spread = Math.max(0, costs[i] - minCost);
    const scale = Math.max(0.5, safePrice);
    const decay = 1 / Math.pow(1 + spread / scale, 0.9);
    const satisfactionBoost = p.isConsolation ? 0.85 : 1.25;
    return decay * satisfactionBoost;
  });
  const totalWeight = rawWeights.reduce((a, b) => a + b, 0);
  const highSat = rawWeights.map((w) => (w / totalWeight) * 100);
  const highSatCost = calcCost(highSat);

  let blended: number[];
  if (highSatCost <= targetExpectedCost + 1e-6) {
    blended = highSat;
  } else {
    const denom = highSatCost - minPossibleCost;
    const alpha = denom > 1e-9 ? Math.max(0, Math.min(1, (targetExpectedCost - minPossibleCost) / denom)) : 0;
    blended = prizes.map((_, i) => floorDist[i] + alpha * (highSat[i] - floorDist[i]));
  }

  // Round non-anchor slices down to 0.1% precision (keeping >= chosenFloor) so we never
  // overshoot targetExpectedCost due to rounding, and assign exact remainder to minIdx.
  const rounded = blended.map((val, i) => {
    if (i === minIdx) return 0;
    const floored = Math.floor(val * 10) / 10;
    return Math.max(chosenFloor, Number(floored.toFixed(1)));
  });

  const othersSum = roundCurrency(rounded.reduce((acc, p) => acc + p, 0));
  rounded[minIdx] = roundCurrency(100 - othersSum);

  // Safety check: if floating-point floor still slightly exceeded target, shave 0.1% from costliest slice > floor
  let safetyGuard = 0;
  while (calcCost(rounded) > targetExpectedCost + 1e-6 && safetyGuard < 200) {
    safetyGuard++;
    let bestIdx = -1;
    let bestCost = -1;
    for (let i = 0; i < n; i++) {
      if (i !== minIdx && rounded[i] > chosenFloor + 0.05 && costs[i] > bestCost) {
        bestCost = costs[i];
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    rounded[bestIdx] = roundCurrency(rounded[bestIdx] - 0.1);
    rounded[minIdx] = roundCurrency(rounded[minIdx] + 0.1);
  }

  return buildMetrics(rounded, true);
}


export interface CashClosingInput {
  openingCash: number;
  cashPaymentsTotal: number;
  cashExpensesTotal: number;
  cashRefundsTotal: number;
  cashHandoversTotal: number;
}

export function calculateExpectedClosingCash(input: CashClosingInput): number {
  return roundCurrency(
    input.openingCash +
      input.cashPaymentsTotal -
      input.cashExpensesTotal -
      input.cashRefundsTotal -
      input.cashHandoversTotal
  );
}

export interface CashReconciliationResult {
  expectedClosingCash: number;
  actualClosingCash: number;
  discrepancyAmount: number;
  hasDiscrepancy: boolean;
}

export function evaluateCashReconciliation(
  expectedClosingCash: number,
  actualClosingCash: number
): CashReconciliationResult {
  const expected = roundCurrency(expectedClosingCash);
  const actual = roundCurrency(actualClosingCash);
  const discrepancyAmount = roundCurrency(actual - expected);
  return {
    expectedClosingCash: expected,
    actualClosingCash: actual,
    discrepancyAmount,
    hasDiscrepancy: Math.abs(discrepancyAmount) >= 0.01,
  };
}

export function selectWeightedPrize(
  prizes: PrizeConfigRecord[],
  randomFraction: number
): { prize: PrizeConfigRecord; sliceIndex: number } {
  const activePrizes = prizes
    .filter((p) => p.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);

  if (activePrizes.length === 0) {
    throw new Error('No active prizes configured for this game.');
  }

  const totalProbability = roundCurrency(
    activePrizes.reduce((acc, p) => acc + p.probabilityPercent, 0)
  );
  if (Math.abs(totalProbability - 100) > 0.01) {
    throw new Error(
      `Invalid probability configuration (${totalProbability}%). Total active probability must equal 100%.`
    );
  }

  const outOfStock = activePrizes.find((p) => p.productId !== null && p.availableStock <= 0);
  if (outOfStock) {
    throw new Error(
      `Prize "${outOfStock.name}" is out of stock. Game must be paused or restocked rather than substituting prizes.`
    );
  }

  if (randomFraction < 0 || randomFraction >= 1) {
    throw new Error('Random fraction must be in [0, 1).');
  }

  const target = randomFraction * 100;
  let cumulative = 0;
  for (let i = 0; i < activePrizes.length; i++) {
    cumulative += activePrizes[i].probabilityPercent;
    if (target < cumulative || i === activePrizes.length - 1) {
      return { prize: activePrizes[i], sliceIndex: i };
    }
  }

  return { prize: activePrizes[activePrizes.length - 1], sliceIndex: activePrizes.length - 1 };
}

export interface PlayEligibilityInput {
  isOnline: boolean;
  emergencyPaused: boolean;
  emergencyPauseReason: string | null;
  branchStatus: 'ACTIVE' | 'PAUSED' | 'CLOSED';
  deviceStatus: 'ACTIVE' | 'INACTIVE' | 'REVOKED' | null;
  legalAuthorization: LegalAuthorizationRecord | null;
  gameActive: boolean;
  playPrice: number;
  prizes: PrizeConfigRecord[];
  nowIso: string;
}

export function canStartPaidPlay(input: PlayEligibilityInput): PlayEligibilityResult {
  const reasons: string[] = [];

  if (!input.isOnline) {
    reasons.push('Tablet or server connection is offline. Paid play is disabled while offline.');
  }

  if (input.emergencyPaused) {
    reasons.push(
      `Paid play is paused by the Owner${input.emergencyPauseReason ? `: ${input.emergencyPauseReason}` : '.'}`
    );
  }

  if (input.branchStatus !== 'ACTIVE') {
    reasons.push(`Branch operational status is ${input.branchStatus}.`);
  }

  if (input.deviceStatus !== null && input.deviceStatus !== 'ACTIVE') {
    reasons.push(`Registered tablet device is ${input.deviceStatus}.`);
  }

  if (!input.legalAuthorization) {
    reasons.push('No legal authorization permit is recorded for this branch/operation.');
  } else {
    if (input.legalAuthorization.status !== 'VERIFIED') {
      reasons.push(
        `Legal authorization "${input.legalAuthorization.referenceNumber}" is ${input.legalAuthorization.status} (must be VERIFIED).`
      );
    }
    const nowDate = input.nowIso.slice(0, 10);
    if (nowDate < input.legalAuthorization.validFrom) {
      reasons.push(`Legal authorization is not yet valid until ${input.legalAuthorization.validFrom}.`);
    }
    if (nowDate > input.legalAuthorization.validUntil) {
      reasons.push(`Legal authorization expired on ${input.legalAuthorization.validUntil}.`);
    }
  }

  if (!input.gameActive) {
    reasons.push('Selected Roleta game configuration is currently inactive.');
  }

  if (input.playPrice <= 0) {
    reasons.push('Game play price must be greater than zero.');
  }

  const activePrizes = input.prizes.filter((p) => p.isActive);
  if (activePrizes.length === 0) {
    reasons.push('No active prizes configured.');
  } else {
    const probSum = roundCurrency(
      activePrizes.reduce((acc, p) => acc + p.probabilityPercent, 0)
    );
    if (Math.abs(probSum - 100) > 0.01) {
      reasons.push(`Active prize probabilities sum to ${probSum}% instead of 100%.`);
    }
    const depleted = activePrizes.filter((p) => p.productId !== null && p.availableStock <= 0);
    if (depleted.length > 0) {
      reasons.push(
        `Prize stock depleted for: ${depleted.map((d) => d.name).join(', ')}. Restock or update game config before resuming.`
      );
    }
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

export function formatCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Neutralize spreadsheet formula injection characters
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildCsvReport(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map((h) => formatCsvCell(h)).join(',');
  const bodyLines = rows.map((row) => row.map((cell) => formatCsvCell(cell)).join(','));
  return [headerLine, ...bodyLines].join('\r\n');
}
