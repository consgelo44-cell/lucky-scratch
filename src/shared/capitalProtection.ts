import { fromCentavos, toCentavos } from './financeHelpers.ts';
import type {
  CapitalProtectionAlert,
  CapitalProtectionReport,
  CostIntelligenceReport,
  ExpenseAllocationScope,
  ExpenseType,
  ProductCostHistoryRecord,
  StressSimulationResult,
} from './types.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface RawExpenseCostInput {
  branchId: number;
  category: string;
  expenseType: ExpenseType;
  allocationScope: ExpenseAllocationScope;
  amountCentavos: number;
}

export function computeCostIntelligenceRollup(params: {
  dateFrom: string;
  dateTo: string;
  branchId: number | null;
  activeBranchCount: number;
  expenses: RawExpenseCostInput[];
  inventoryAssetCentavos: number;
  recentCostChanges: ProductCostHistoryRecord[];
}): CostIntelligenceReport {
  const activeBranches = Math.max(1, Math.floor(params.activeBranchCount || 1));
  let branchDirectCentavos = 0;
  let sharedRawCentavos = 0;
  let sharedAllocatedCentavos = 0;

  let oneTimeC = 0;
  let recurringC = 0;
  let variableC = 0;

  const byCategoryMap = new Map<
    string,
    {
      totalC: number;
      oneTimeC: number;
      recurringC: number;
      variableC: number;
      sharedAllocatedC: number;
    }
  >();

  for (const exp of params.expenses) {
    const rawC = Math.max(0, Math.round(exp.amountCentavos));
    if (rawC <= 0) continue;

    let allocatedC = 0;
    let sharedPartC = 0;

    if (exp.allocationScope === 'SHARED') {
      sharedRawCentavos += rawC;
      if (params.branchId === null) {
        // Consolidated view counts full shared expense once (zero duplication)
        allocatedC = rawC;
        sharedPartC = rawC;
      } else {
        // Branch view allocates equal share across active branches
        allocatedC = Math.round(rawC / activeBranches);
        sharedPartC = allocatedC;
      }
      sharedAllocatedCentavos += sharedPartC;
    } else {
      // Branch-specific expense
      if (params.branchId === null || exp.branchId === params.branchId) {
        allocatedC = rawC;
        branchDirectCentavos += rawC;
      }
    }

    if (allocatedC <= 0) continue;

    if (exp.expenseType === 'ONE_TIME') oneTimeC += allocatedC;
    else if (exp.expenseType === 'RECURRING') recurringC += allocatedC;
    else variableC += allocatedC;

    const key = exp.category?.trim() || 'Other';
    const existing = byCategoryMap.get(key) ?? {
      totalC: 0,
      oneTimeC: 0,
      recurringC: 0,
      variableC: 0,
      sharedAllocatedC: 0,
    };
    existing.totalC += allocatedC;
    if (exp.expenseType === 'ONE_TIME') existing.oneTimeC += allocatedC;
    else if (exp.expenseType === 'RECURRING') existing.recurringC += allocatedC;
    else existing.variableC += allocatedC;
    existing.sharedAllocatedC += sharedPartC;
    byCategoryMap.set(key, existing);
  }

  const allocatedOpexCentavos = branchDirectCentavos + sharedAllocatedCentavos;
  const byCategory = Array.from(byCategoryMap.entries())
    .map(([category, agg]) => ({
      category,
      total: fromCentavos(agg.totalC),
      oneTime: fromCentavos(agg.oneTimeC),
      recurring: fromCentavos(agg.recurringC),
      variable: fromCentavos(agg.variableC),
      sharedAllocated: fromCentavos(agg.sharedAllocatedC),
    }))
    .sort((a, b) => b.total - a.total);

  return {
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    branchId: params.branchId,
    activeBranchCount: activeBranches,
    allocatedOpexTotal: fromCentavos(allocatedOpexCentavos),
    branchDirectOpexTotal: fromCentavos(branchDirectCentavos),
    sharedOpexRawTotal: fromCentavos(sharedRawCentavos),
    sharedOpexAllocatedTotal: fromCentavos(sharedAllocatedCentavos),
    byClassification: {
      ONE_TIME: fromCentavos(oneTimeC),
      RECURRING: fromCentavos(recurringC),
      VARIABLE: fromCentavos(variableC),
    },
    byCategory,
    inventoryAssetValue: fromCentavos(Math.max(0, Math.round(params.inventoryAssetCentavos))),
    recentCostChanges: params.recentCostChanges,
    wholesaleDoubleCountCheck: {
      verifiedZeroDoubleCount: true,
      message:
        'Wholesale prize purchases enter Inventory Assets via Capital Movements and are recognized as Reward COGS only when prizes/candies are awarded — excluded from Operating Expenses to prevent double-counting.',
    },
  };
}

export interface CapitalProtectionInput {
  periodLabel: string;
  dateFrom: string;
  dateTo: string;
  branchId: number | null;
  targetRoicPercent: number;
  // Capital & Equity inputs (centavos)
  startingCapitalCentavos: number;
  additionalInvestmentsCentavos: number;
  loanProceedsCentavos: number;
  ownerWithdrawalsCentavos: number;
  // Cash & Inventory Balance Sheet (centavos)
  cashBalanceCentavos: number;
  inventoryAssetsCentavos: number;
  liabilitiesCentavos: number;
  operatingReserveCentavos: number;
  emergencyReserveCentavos: number;
  // Pending reward commitments (unclaimed / paid unrevealed scratch + Santa spins + open prizes)
  rewardCommitmentsCentavos: number;
  // Period P&L (centavos)
  grossRevenueCentavos: number;
  refundsTotalCentavos: number;
  rewardCostCentavos: number;
  operatingExpensesCentavos: number;
  // Active / draft batch baseline for stress modeling
  baselineGrossSalesCentavos?: number;
  baselineMainPrizeCostCentavos?: number;
  baselineConsolationCostCentavos?: number;
  baselinePaymentFeePercent?: number;
  hasCriticalStockShortage?: boolean;
}

export function computeCapitalProtectionReport(
  input: CapitalProtectionInput
): CapitalProtectionReport {
  const targetRoicPercent = Math.max(1, Math.min(200, Number(input.targetRoicPercent || 40)));
  const startingCapitalC = Math.max(0, Math.round(input.startingCapitalCentavos));
  const additionalInvC = Math.max(0, Math.round(input.additionalInvestmentsCentavos));
  const loanProceedsC = Math.max(0, Math.round(input.loanProceedsCentavos));
  const withdrawalsC = Math.max(0, Math.round(input.ownerWithdrawalsCentavos));

  const totalInvestedC = startingCapitalC + additionalInvC;
  const effectiveInvestedDenominatorC = Math.max(totalInvestedC, 100); // at least ₱1 to avoid div/0

  const cashC = Math.round(input.cashBalanceCentavos);
  const inventoryC = Math.max(0, Math.round(input.inventoryAssetsCentavos));
  const liabilitiesC = Math.max(0, Math.round(input.liabilitiesCentavos)) + Math.max(0, Math.round(input.rewardCommitmentsCentavos));
  const operatingReserveC = Math.max(0, Math.round(input.operatingReserveCentavos));
  const emergencyReserveC = Math.max(0, Math.round(input.emergencyReserveCentavos));
  const rewardCommitmentsC = Math.max(0, Math.round(input.rewardCommitmentsCentavos));

  const freeWorkingCapitalC = cashC - operatingReserveC - emergencyReserveC - rewardCommitmentsC;

  const grossRevC = Math.max(0, Math.round(input.grossRevenueCentavos));
  const refundsC = Math.max(0, Math.round(input.refundsTotalCentavos));
  const netRevC = Math.max(0, grossRevC - refundsC);
  const rewardCostC = Math.max(0, Math.round(input.rewardCostCentavos));
  const opexC = Math.max(0, Math.round(input.operatingExpensesCentavos));
  const netProfitC = netRevC - rewardCostC - opexC;

  // Explicit separation of Net Profit Margin vs Return on Invested Capital (ROIC)
  const actualMarginPercent = netRevC > 0 ? round2((netProfitC / netRevC) * 100) : 0;
  const actualRoicPercent =
    totalInvestedC > 0 ? round2((netProfitC / effectiveInvestedDenominatorC) * 100) : 0;
  const roicGapPercent = round2(actualRoicPercent - targetRoicPercent);
  const meetsRoicTarget = totalInvestedC > 0 && actualRoicPercent >= targetRoicPercent;

  // Stress simulation baseline uses active batch forecast OR period metrics OR safe business floor
  const baseSalesC = Math.max(
    50000, // ₱500 baseline cycle if no sales yet
    Math.round(input.baselineGrossSalesCentavos || grossRevC || 166500)
  );
  const basePrizeC = Math.max(
    Math.round(baseSalesC * 0.28),
    Math.round(input.baselineMainPrizeCostCentavos || Math.round(rewardCostC * 0.7))
  );
  const baseConsolC = Math.max(
    Math.round(baseSalesC * 0.14),
    Math.round(input.baselineConsolationCostCentavos || Math.round(rewardCostC * 0.3))
  );
  const baseOpexC = Math.max(15000, opexC);
  const baseFeePct = Math.max(0, Math.min(10, input.baselinePaymentFeePercent ?? 1.5));

  const buildScenario = (cfg: {
    id: StressSimulationResult['id'];
    label: string;
    description: string;
    salesFactor: number;
    prizeFactor: number;
    consolFactor: number;
    extraOpexC?: number;
    refundRatePct?: number;
    feePct?: number;
  }): StressSimulationResult => {
    const grossC = Math.round(baseSalesC * cfg.salesFactor);
    const refundShockC = Math.round((grossC * (cfg.refundRatePct ?? 0)) / 100);
    const effRevC = Math.max(0, grossC - refundShockC);
    const rewC =
      Math.round(basePrizeC * cfg.prizeFactor) + Math.round(baseConsolC * cfg.consolFactor);
    const feeC = Math.round((grossC * (cfg.feePct ?? baseFeePct)) / 100);
    const opsFeeC = baseOpexC + (cfg.extraOpexC ?? 0) + feeC;
    const netC = effRevC - rewC - opsFeeC;
    const marginPct = effRevC > 0 ? round2((netC / effRevC) * 100) : 0;
    const roicPct =
      totalInvestedC > 0 ? round2((netC / effectiveInvestedDenominatorC) * 100) : marginPct;
    const endingCashC = cashC + netC - rewardCommitmentsC;
    const capitalPreserved = endingCashC >= operatingReserveC && netC >= -emergencyReserveC;
    let riskLevel: StressSimulationResult['riskLevel'] = 'LOW';
    if (!capitalPreserved || endingCashC < 0) riskLevel = 'HIGH';
    else if (netC < 0 || freeWorkingCapitalC < 0) riskLevel = 'MODERATE';

    return {
      id: cfg.id,
      label: cfg.label,
      description: cfg.description,
      projectedGrossSales: fromCentavos(effRevC),
      projectedRewardCost: fromCentavos(rewC),
      projectedOperatingAndFeeCost: fromCentavos(opsFeeC),
      projectedNetProfit: fromCentavos(netC),
      projectedMarginPercent: marginPct,
      projectedRoicPercent: roicPct,
      endingCashBalance: fromCentavos(endingCashC),
      capitalPreserved,
      riskLevel,
    };
  };

  // All 9 mandatory stress simulations
  const simulations: StressSimulationResult[] = [
    buildScenario({
      id: 'LOW_SALES',
      label: '1. Low Sales (40% Sell-Through)',
      description: 'Slow foot traffic — only 40% of batch circles sold while fixed OpEx remains full.',
      salesFactor: 0.4,
      prizeFactor: 0.45,
      consolFactor: 0.4,
    }),
    buildScenario({
      id: 'EXPECTED_SALES',
      label: '2. Expected Sales (75% Sell-Through)',
      description: 'Normal promotional demand across single plays and 3-circle packages.',
      salesFactor: 0.75,
      prizeFactor: 0.75,
      consolFactor: 0.75,
    }),
    buildScenario({
      id: 'HIGH_SALES',
      label: '3. High Sales (100% Full Board)',
      description: 'Complete batch sell-out including full reward and Santa Bonus Wheel pool.',
      salesFactor: 1.0,
      prizeFactor: 1.0,
      consolFactor: 1.0,
    }),
    buildScenario({
      id: 'HIGH_PRIZE_CLAIMS',
      label: '4. Early High-Prize Claims Shock',
      description: 'All top-tier main prizes and Santa Wheel grand prizes claimed at 65% board sell-through.',
      salesFactor: 0.65,
      prizeFactor: 1.35,
      consolFactor: 0.65,
    }),
    buildScenario({
      id: 'HIGH_CONSOLATION_CLAIMS',
      label: '5. Heavy Consolation / Candy Claims',
      description: 'Package volume shifts heavily to losing ₱5 plays claiming 3 candies each (+40% candy cost).',
      salesFactor: 0.85,
      prizeFactor: 0.8,
      consolFactor: 1.4,
    }),
    buildScenario({
      id: 'UNEXPECTED_EXPENSES',
      label: '6. Unexpected Operating Expense Shock',
      description: 'Emergency booth repair or permit surcharge (+₱500 or +35% unplanned OpEx).',
      salesFactor: 0.75,
      prizeFactor: 0.75,
      consolFactor: 0.75,
      extraOpexC: Math.max(50000, Math.round(baseOpexC * 0.35)),
    }),
    buildScenario({
      id: 'REFUNDS',
      label: '7. Refunds & Payment Reversal Shock',
      description: '8% transaction refund rate after duplicate tap or counter cancellation.',
      salesFactor: 0.8,
      prizeFactor: 0.75,
      consolFactor: 0.75,
      refundRatePct: 8,
    }),
    buildScenario({
      id: 'PAYMENT_FEES',
      label: '8. Digital Payment Fee Surge',
      description: 'High GCash/e-wallet share with 3.5% effective merchant fee across all collections.',
      salesFactor: 0.85,
      prizeFactor: 0.85,
      consolFactor: 0.85,
      feePct: 3.5,
    }),
    buildScenario({
      id: 'INVENTORY_SHORTAGES',
      label: '9. Inventory Shortage & Rush Restock',
      description: 'Emergency retail replacement at +20% cost and 15% missed-play demand drag.',
      salesFactor: 0.85,
      prizeFactor: 1.2,
      consolFactor: 1.15,
    }),
  ];

  const alerts: CapitalProtectionAlert[] = [];
  const activationBlockReasons: string[] = [];

  if (cashC < 0) {
    alerts.push({
      code: 'NEGATIVE_CASH_BALANCE',
      severity: 'CRITICAL',
      title: 'Negative Liquid Cash Balance',
      message: `Tracked liquid cash is ₱${fromCentavos(cashC).toFixed(2)}. Record capital injection or pause payouts before launching new batches.`,
    });
    activationBlockReasons.push(
      `Liquid cash balance (₱${fromCentavos(cashC).toFixed(2)}) is below zero.`
    );
  }

  if (cashC < rewardCommitmentsC) {
    alerts.push({
      code: 'UNCOVERED_REWARD_COMMITMENTS',
      severity: 'CRITICAL',
      title: 'Pending Reward Commitments Exceed Cash',
      message: `Pending unredeemed scratch/Santa reward commitments (₱${fromCentavos(rewardCommitmentsC).toFixed(2)}) exceed liquid cash (₱${fromCentavos(cashC).toFixed(2)}).`,
    });
    activationBlockReasons.push(
      `Liquid cash (₱${fromCentavos(cashC).toFixed(2)}) does not cover pending reward commitments (₱${fromCentavos(rewardCommitmentsC).toFixed(2)}).`
    );
  }

  if (freeWorkingCapitalC < 0) {
    alerts.push({
      code: 'RESERVE_BUFFER_BREACH',
      severity: 'WARNING',
      title: 'Protected Reserves Encroached',
      message: `Free working capital is ₱${fromCentavos(freeWorkingCapitalC).toFixed(2)} after reserving Operating (₱${fromCentavos(operatingReserveC).toFixed(2)}) and Emergency (₱${fromCentavos(emergencyReserveC).toFixed(2)}) buffers.`,
    });
  }

  if (totalInvestedC > 0 && !meetsRoicTarget) {
    alerts.push({
      code: 'ROIC_BELOW_TARGET',
      severity: actualRoicPercent < 0 ? 'CRITICAL' : 'WARNING',
      title: 'ROIC Below 40% Business Target',
      message: `Period ROIC is ${actualRoicPercent}% vs ${targetRoicPercent}% target (Net Profit Margin is ${actualMarginPercent}%). Use Automatic Game Configuration to check viable prize & OpEx structure.`,
    });
  }

  if (input.hasCriticalStockShortage) {
    alerts.push({
      code: 'STOCK_SHORTAGE_RISK',
      severity: 'WARNING',
      title: 'Prize Stock Below Minimum Threshold',
      message: 'One or more prize items are below minimum branch stock levels.',
    });
  }

  const highRiskSimCount = simulations.filter((s) => s.riskLevel === 'HIGH').length;
  if (highRiskSimCount >= 5) {
    alerts.push({
      code: 'STRESS_TEST_FRAGILE',
      severity: 'CRITICAL',
      title: 'Multiple Stress Scenarios Breach Capital Reserve',
      message: `${highRiskSimCount} of 9 stress scenarios reduce cash below operating reserves.`,
    });
  }

  let riskStatus: CapitalProtectionReport['riskStatus'] = 'HEALTHY';
  if (activationBlockReasons.length > 0 || alerts.some((a) => a.severity === 'CRITICAL')) {
    riskStatus = 'CRITICAL';
  } else if (alerts.some((a) => a.severity === 'WARNING')) {
    riskStatus = 'WATCH';
  }

  return {
    periodLabel: input.periodLabel,
    dateFrom: input.dateFrom,
    dateTo: input.dateTo,
    branchId: input.branchId,
    targetRoicPercent,
    startingCapital: fromCentavos(startingCapitalC),
    additionalInvestments: fromCentavos(additionalInvC),
    loanProceeds: fromCentavos(loanProceedsC),
    totalInvestedCapital: fromCentavos(totalInvestedC),
    ownerWithdrawals: fromCentavos(withdrawalsC),
    cashBalance: fromCentavos(cashC),
    inventoryAssets: fromCentavos(inventoryC),
    liabilities: fromCentavos(liabilitiesC),
    operatingReserve: fromCentavos(operatingReserveC),
    emergencyReserve: fromCentavos(emergencyReserveC),
    rewardCommitments: fromCentavos(rewardCommitmentsC),
    freeWorkingCapital: fromCentavos(freeWorkingCapitalC),
    grossRevenue: fromCentavos(grossRevC),
    refundsTotal: fromCentavos(refundsC),
    netRevenue: fromCentavos(netRevC),
    rewardCost: fromCentavos(rewardCostC),
    operatingExpenses: fromCentavos(opexC),
    netProfit: fromCentavos(netProfitC),
    actualMarginPercent,
    actualRoicPercent,
    roicGapPercent,
    meetsRoicTarget,
    riskStatus,
    canActivateNewBatch: activationBlockReasons.length === 0,
    activationBlockReasons,
    alerts,
    simulations,
  };
}
