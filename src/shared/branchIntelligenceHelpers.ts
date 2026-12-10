import { roundMoney, toCentavos } from './financeHelpers.ts';

export type BranchHealthGrade = 'HEALTHY' | 'WATCH' | 'AT_RISK';

export type BranchRankMetric = 'netProfit' | 'revenue' | 'healthScore' | 'plays';

export type IsolationCheckStatus = 'PASS' | 'WARN' | 'FAIL';

export interface BranchHealthInput {
  status: string;
  revenue: number;
  netProfit: number;
  payoutRatioPct: number;
  discrepancyAbsTotal: number;
  outOfStockCount: number;
  lowStockCount: number;
  validPermitCount: number;
  overdueTaskCount: number;
  staleStockTransferCount: number;
}

export interface BranchHealthResult {
  score: number;
  grade: BranchHealthGrade;
  flags: string[];
}

/**
 * Deterministic, auditable 0–100 branch health score derived purely from real operational metrics.
 */
export function computeBranchHealthScore(input: BranchHealthInput): BranchHealthResult {
  let score = 100;
  const flags: string[] = [];

  if (input.status !== 'ACTIVE') {
    score -= 25;
    flags.push(`Branch is ${input.status}`);
  }

  if (input.revenue > 0 && input.netProfit < 0) {
    score -= 20;
    flags.push('Negative net profit in selected period');
  }

  if (input.revenue > 0 && input.payoutRatioPct > 65) {
    score -= 15;
    flags.push(`High prize payout ratio (${roundMoney(input.payoutRatioPct).toFixed(1)}%)`);
  }

  if (input.discrepancyAbsTotal >= 100) {
    score -= 15;
    flags.push(`Cash discrepancy ₱${roundMoney(input.discrepancyAbsTotal).toFixed(2)}`);
  } else if (input.discrepancyAbsTotal > 0) {
    score -= 8;
    flags.push(`Minor cash variance ₱${roundMoney(input.discrepancyAbsTotal).toFixed(2)}`);
  }

  if (input.outOfStockCount > 0) {
    score -= 12;
    flags.push(`${input.outOfStockCount} out-of-stock SKU(s)`);
  } else if (input.lowStockCount > 0) {
    score -= 6;
    flags.push(`${input.lowStockCount} low-stock SKU(s)`);
  }

  if (input.status === 'ACTIVE' && input.validPermitCount === 0) {
    score -= 20;
    flags.push('No active verified legal permit');
  }

  if (input.overdueTaskCount > 0) {
    score -= 10;
    flags.push(`${input.overdueTaskCount} overdue calendar task(s)`);
  }

  if (input.staleStockTransferCount > 0) {
    score -= 8;
    flags.push(`${input.staleStockTransferCount} stale in-transit stock transfer(s)`);
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const grade: BranchHealthGrade =
    clamped >= 80 ? 'HEALTHY' : clamped >= 55 ? 'WATCH' : 'AT_RISK';

  return { score: clamped, grade, flags };
}

export function computeRevenueSharePercent(branchRevenue: number, totalRevenue: number): number {
  const totalC = toCentavos(totalRevenue);
  if (totalC <= 0) return 0;
  const branchC = Math.max(0, toCentavos(branchRevenue));
  return roundMoney((branchC / totalC) * 100);
}

export function rankBranchesByMetric<
  T extends {
    branchId: number;
    revenue: number;
    netProfit: number;
    plays: number;
    health: { score: number };
  },
>(rows: readonly T[], metric: BranchRankMetric): T[] {
  return [...rows].sort((a, b) => {
    const diff =
      metric === 'revenue'
        ? b.revenue - a.revenue
        : metric === 'healthScore'
        ? b.health.score - a.health.score
        : metric === 'plays'
        ? b.plays - a.plays
        : b.netProfit - a.netProfit;
    if (diff !== 0) return diff;
    return a.branchId - b.branchId;
  });
}

export interface IsolationAuditInput {
  negativeInventoryRows: number;
  transferOutCentavos: number;
  transferInCentavos: number;
  staleDispatchedTransfers: number;
  activeBranchesWithoutPermit: number;
  discrepancySessionCount: number;
  discrepancyAbsTotal: number;
}

export interface IsolationCheckItem {
  key: string;
  label: string;
  status: IsolationCheckStatus;
  count: number;
  detail: string;
}

export function evaluateIsolationChecks(input: IsolationAuditInput): IsolationCheckItem[] {
  const transferImbalanceCentavos = Math.abs(input.transferOutCentavos - input.transferInCentavos);

  return [
    {
      key: 'non_negative_inventory',
      label: 'Branch Inventory Non-Negative Guard',
      status: input.negativeInventoryRows === 0 ? 'PASS' : 'FAIL',
      count: input.negativeInventoryRows,
      detail:
        input.negativeInventoryRows === 0
          ? 'All visible branch stock balances are zero or positive.'
          : `${input.negativeInventoryRows} branch inventory record(s) have negative quantity.`,
    },
    {
      key: 'branch_transfer_pairing',
      label: 'Inter-Branch Transfer Net-Zero Pairing',
      status: transferImbalanceCentavos === 0 ? 'PASS' : 'FAIL',
      count: transferImbalanceCentavos,
      detail:
        transferImbalanceCentavos === 0
          ? 'Paired branch transfers balance to ₱0.00 net consolidated revenue.'
          : `Unbalanced inter-branch transfer ledger entries differ by ₱${(transferImbalanceCentavos / 100).toFixed(2)}.`,
    },
    {
      key: 'stale_stock_transfers',
      label: 'In-Transit Stock Transfer Accountability',
      status: input.staleDispatchedTransfers === 0 ? 'PASS' : 'WARN',
      count: input.staleDispatchedTransfers,
      detail:
        input.staleDispatchedTransfers === 0
          ? 'No dispatched stock transfers stuck in transit over 7 days.'
          : `${input.staleDispatchedTransfers} dispatched transfer(s) awaiting receipt for over 7 days.`,
    },
    {
      key: 'permit_compliance',
      label: 'Active Branch Legal Permit Coverage',
      status: input.activeBranchesWithoutPermit === 0 ? 'PASS' : 'WARN',
      count: input.activeBranchesWithoutPermit,
      detail:
        input.activeBranchesWithoutPermit === 0
          ? 'Every active monitored branch has a valid verified permit.'
          : `${input.activeBranchesWithoutPermit} active branch(es) lack a valid verified permit.`,
    },
    {
      key: 'cash_discrepancies',
      label: 'Cash Drawer Reconciliation',
      status:
        input.discrepancySessionCount === 0
          ? 'PASS'
          : input.discrepancyAbsTotal >= 100
          ? 'FAIL'
          : 'WARN',
      count: input.discrepancySessionCount,
      detail:
        input.discrepancySessionCount === 0
          ? 'No closed cash drawer variances in the selected period.'
          : `${input.discrepancySessionCount} closed session(s) recorded ₱${roundMoney(input.discrepancyAbsTotal).toFixed(2)} total absolute variance.`,
    },
  ];
}
