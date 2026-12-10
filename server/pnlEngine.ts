import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import type { AppDatabase } from './db.ts';
import {
  assertBranchAccess,
  createAuthMiddleware,
  requireRole,
  type AuthedRequest,
} from './security.ts';
import { buildCsvReport } from '../src/shared/businessLogic.ts';
import { addMoney, roundMoney, subtractMoney } from '../src/shared/financeHelpers.ts';
import {
  computeMarginPercent,
  computePeriodDelta,
  detectPnlWarnings,
  isValidIsoDate,
  normalizePnlPeriod,
  resolvePnlComparisonWindows,
  type PnlPeriod,
} from '../src/shared/pnlHelpers.ts';

export interface PnlSnapshot {
  revenue: number;
  cashRevenue: number;
  gcashRevenue: number;
  otherRevenue: number;
  plays: number;
  refunds: number;
  refundCount: number;
  rewardCost: number;
  releasedRewardCost: number;
  pendingRewardCost: number;
  pendingRewardCount: number;
  grossProfit: number;
  grossMarginPct: number;
  operatingExpenses: number;
  netProfit: number;
  netMarginPct: number;
  payoutRatioPct: number;
  operatingCashFlow: number;
  cashDiscrepancyNet: number;
  cashDiscrepancyAbsTotal: number;
  cashDiscrepancyCount: number;
  capitalInflows: number;
  capitalOutflows: number;
  branchTransfersIn: number;
  branchTransfersOut: number;
}

export interface BranchPnlRow {
  branchId: number;
  branchName: string;
  branchCode: string;
  branchStatus: string;
  plays: number;
  revenue: number;
  refunds: number;
  rewardCost: number;
  releasedRewardCost: number;
  pendingRewardCost: number;
  operatingExpenses: number;
  grossProfit: number;
  netProfit: number;
  netMarginPct: number;
  payoutRatioPct: number;
  cashDiscrepancyNet: number;
}

export interface UnusualTransactionItem {
  kind: 'EXPENSE' | 'REFUND' | 'DISCREPANCY';
  id: number;
  branchId: number;
  branchName: string;
  referenceNo: string;
  description: string;
  amount: number;
  reasonFlag: string;
  createdAt: string;
}

const HIGH_SINGLE_EXPENSE_THRESHOLD = 2000;

function emptySnapshot(): PnlSnapshot {
  return {
    revenue: 0,
    cashRevenue: 0,
    gcashRevenue: 0,
    otherRevenue: 0,
    plays: 0,
    refunds: 0,
    refundCount: 0,
    rewardCost: 0,
    releasedRewardCost: 0,
    pendingRewardCost: 0,
    pendingRewardCount: 0,
    grossProfit: 0,
    grossMarginPct: 0,
    operatingExpenses: 0,
    netProfit: 0,
    netMarginPct: 0,
    payoutRatioPct: 0,
    operatingCashFlow: 0,
    cashDiscrepancyNet: 0,
    cashDiscrepancyAbsTotal: 0,
    cashDiscrepancyCount: 0,
    capitalInflows: 0,
    capitalOutflows: 0,
    branchTransfersIn: 0,
    branchTransfersOut: 0,
  };
}

function queryWindowSnapshot(
  sqlite: DatabaseSync,
  branchIds: number[],
  dateFrom: string,
  dateTo: string,
  includeHqCapital: boolean
): PnlSnapshot {
  if (branchIds.length === 0) return emptySnapshot();
  const ph = branchIds.map(() => '?').join(', ');

  // Only valid, paid, COMPLETED transactions count as revenue
  const payRow = sqlite
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN amount ELSE 0 END), 0) as revenue,
         COALESCE(SUM(CASE WHEN status = 'COMPLETED' AND payment_method = 'CASH' THEN amount ELSE 0 END), 0) as cash_rev,
         COALESCE(SUM(CASE WHEN status = 'COMPLETED' AND payment_method = 'GCASH' THEN amount ELSE 0 END), 0) as gcash_rev,
         COALESCE(SUM(CASE WHEN status = 'COMPLETED' AND payment_method = 'OTHER' THEN amount ELSE 0 END), 0) as other_rev,
         COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) as plays
       FROM payments
       WHERE branch_id IN (${ph})
         AND date(created_at) >= ? AND date(created_at) <= ?`
    )
    .get(...branchIds, dateFrom, dateTo) as Record<string, number>;

  const refRow = sqlite
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as total_refunds, COUNT(*) as refund_count
       FROM refunds
       WHERE branch_id IN (${ph})
         AND date(created_at) >= ? AND date(created_at) <= ?`
    )
    .get(...branchIds, dateFrom, dateTo) as { total_refunds: number; refund_count: number };

  // Reward cost excludes CANCELLED redemptions and separates REDEEMED vs PENDING
  const prizeRow = sqlite
    .prepare(
      `SELECT
         COALESCE(SUM(go.prize_cost_snapshot), 0) as total_cost,
         COALESCE(SUM(CASE WHEN COALESCE(r.status, 'REDEEMED') = 'REDEEMED' THEN go.prize_cost_snapshot ELSE 0 END), 0) as released_cost,
         COALESCE(SUM(CASE WHEN r.status = 'PENDING' THEN go.prize_cost_snapshot ELSE 0 END), 0) as pending_cost,
         COUNT(CASE WHEN r.status = 'PENDING' THEN 1 END) as pending_count
       FROM game_outcomes go
       JOIN game_sessions gs ON gs.id = go.game_session_id
       JOIN payments p ON p.id = gs.payment_id
       LEFT JOIN redemptions r ON r.game_session_id = gs.id
       WHERE gs.branch_id IN (${ph})
         AND p.status = 'COMPLETED'
         AND COALESCE(r.status, 'REDEEMED') != 'CANCELLED'
         AND date(p.created_at) >= ? AND date(p.created_at) <= ?`
    )
        .get(...branchIds, dateFrom, dateTo) as Record<string, number>;

  // Scratch-to-Reveal main prize & consolation candy reward costs (aligned to payment date)
  const scratchPrizeRow = sqlite
    .prepare(
      `SELECT
         COALESCE(SUM(sp.reward_total_cost_centavos), 0) / 100.0 as total_cost,
         COALESCE(SUM(CASE WHEN sp.status = 'CLAIMED' THEN sp.reward_total_cost_centavos ELSE 0 END), 0) / 100.0 as released_cost,
         COALESCE(SUM(CASE WHEN sp.status IN ('PAID', 'REVEALED') AND sp.reward_total_cost_centavos > 0 THEN sp.reward_total_cost_centavos ELSE 0 END), 0) / 100.0 as pending_cost,
         COUNT(CASE WHEN sp.status IN ('PAID', 'REVEALED') AND sp.reward_total_cost_centavos > 0 THEN 1 END) as pending_count
       FROM scratch_plays sp
       JOIN payments p ON p.id = sp.payment_id
       WHERE sp.branch_id IN (${ph})
         AND p.status = 'COMPLETED'
         AND sp.status IN ('PAID', 'REVEALED', 'CLAIMED')
         AND COALESCE(sp.outcome_type, '') != 'SANTA_BONUS'
         AND date(p.created_at) >= ? AND date(p.created_at) <= ?`
    )
    .get(...branchIds, dateFrom, dateTo) as Record<string, number>;

  // Scratch-to-Reveal Santa Bonus Prize Wheel reward costs
  const santaPrizeRow = sqlite
    .prepare(
      `SELECT
         COALESCE(SUM(sss.unit_cost_centavos), 0) / 100.0 as total_cost,
         COALESCE(SUM(CASE WHEN sss.status = 'CLAIMED' THEN sss.unit_cost_centavos ELSE 0 END), 0) / 100.0 as released_cost,
         COALESCE(SUM(CASE WHEN sss.status = 'SPUN' AND sss.unit_cost_centavos > 0 THEN sss.unit_cost_centavos ELSE 0 END), 0) / 100.0 as pending_cost,
         COUNT(CASE WHEN sss.status = 'SPUN' AND sss.unit_cost_centavos > 0 THEN 1 END) as pending_count
       FROM scratch_santa_spins sss
       JOIN scratch_plays sp ON sp.id = sss.scratch_play_id
       JOIN payments p ON p.id = sp.payment_id
       WHERE sss.branch_id IN (${ph})
         AND p.status = 'COMPLETED'
         AND sp.status IN ('PAID', 'REVEALED', 'CLAIMED')
         AND date(p.created_at) >= ? AND date(p.created_at) <= ?`
    )
    .get(...branchIds, dateFrom, dateTo) as Record<string, number>;

  const expRow = sqlite
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as total_expenses
       FROM expenses
       WHERE branch_id IN (${ph})
         AND date(created_at) >= ? AND date(created_at) <= ?`
    )
    .get(...branchIds, dateFrom, dateTo) as { total_expenses: number };

  const discRow = sqlite
    .prepare(
      `SELECT
         COALESCE(SUM(discrepancy_amount), 0) as net_disc,
         COALESCE(SUM(ABS(discrepancy_amount)), 0) as abs_disc,
         COUNT(*) as disc_count
       FROM cash_sessions
       WHERE branch_id IN (${ph})
         AND status = 'CLOSED'
         AND discrepancy_amount IS NOT NULL
         AND ABS(discrepancy_amount) >= 0.01
         AND date(COALESCE(closed_at, opened_at)) >= ?
         AND date(COALESCE(closed_at, opened_at)) <= ?`
    )
    .get(...branchIds, dateFrom, dateTo) as {
    net_disc: number;
    abs_disc: number;
    disc_count: number;
  };

  // Non-operating flows: capital movements (never revenue)
  const capSql = includeHqCapital
    ? `SELECT
         COALESCE(SUM(CASE WHEN direction = 'INFLOW' THEN amount ELSE 0 END), 0) as inflows,
         COALESCE(SUM(CASE WHEN direction = 'OUTFLOW' THEN amount ELSE 0 END), 0) as outflows
       FROM capital_movements
       WHERE (branch_id IS NULL OR branch_id IN (${ph}))
         AND date(created_at) >= ? AND date(created_at) <= ?`
    : `SELECT
         COALESCE(SUM(CASE WHEN direction = 'INFLOW' THEN amount ELSE 0 END), 0) as inflows,
         COALESCE(SUM(CASE WHEN direction = 'OUTFLOW' THEN amount ELSE 0 END), 0) as outflows
       FROM capital_movements
       WHERE branch_id IN (${ph})
         AND date(created_at) >= ? AND date(created_at) <= ?`;

  const capRow = sqlite
    .prepare(capSql)
    .get(...branchIds, dateFrom, dateTo) as { inflows: number; outflows: number };

  // Non-revenue branch fund transfers
  const trfRow = sqlite
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN to_branch_id IN (${ph}) THEN amount ELSE 0 END), 0) as trf_in,
         COALESCE(SUM(CASE WHEN from_branch_id IN (${ph}) THEN amount ELSE 0 END), 0) as trf_out
       FROM branch_fund_transfers
       WHERE date(created_at) >= ? AND date(created_at) <= ?`
    )
    .get(...branchIds, ...branchIds, dateFrom, dateTo) as {
    trf_in: number;
    trf_out: number;
  };

  const revenue = roundMoney(payRow.revenue ?? 0);
  const cashRevenue = roundMoney(payRow.cash_rev ?? 0);
  const gcashRevenue = roundMoney(payRow.gcash_rev ?? 0);
  const otherRevenue = roundMoney(payRow.other_rev ?? 0);
  const plays = Number(payRow.plays ?? 0);
  const refunds = roundMoney(refRow.total_refunds ?? 0);
  const refundCount = Number(refRow.refund_count ?? 0);
  const rewardCost = addMoney(
    addMoney(roundMoney(prizeRow.total_cost ?? 0), roundMoney(scratchPrizeRow.total_cost ?? 0)),
    roundMoney(santaPrizeRow.total_cost ?? 0)
  );
  const releasedRewardCost = addMoney(
    addMoney(roundMoney(prizeRow.released_cost ?? 0), roundMoney(scratchPrizeRow.released_cost ?? 0)),
    roundMoney(santaPrizeRow.released_cost ?? 0)
  );
  const pendingRewardCost = addMoney(
    addMoney(roundMoney(prizeRow.pending_cost ?? 0), roundMoney(scratchPrizeRow.pending_cost ?? 0)),
    roundMoney(santaPrizeRow.pending_cost ?? 0)
  );
  const pendingRewardCount =
    Number(prizeRow.pending_count ?? 0) +
    Number(scratchPrizeRow.pending_count ?? 0) +
    Number(santaPrizeRow.pending_count ?? 0);
  const operatingExpenses = roundMoney(expRow.total_expenses ?? 0);

  const grossProfit = subtractMoney(revenue, rewardCost);
  const netProfit = subtractMoney(grossProfit, operatingExpenses);
  // Operating cash flow = Cash collected (revenue) - refunds issued - operating expenses paid
  const operatingCashFlow = subtractMoney(subtractMoney(revenue, refunds), operatingExpenses);

  return {
    revenue,
    cashRevenue,
    gcashRevenue,
    otherRevenue,
    plays,
    refunds,
    refundCount,
    rewardCost,
    releasedRewardCost,
    pendingRewardCost,
    pendingRewardCount,
    grossProfit,
    grossMarginPct: computeMarginPercent(grossProfit, revenue),
    operatingExpenses,
    netProfit,
    netMarginPct: computeMarginPercent(netProfit, revenue),
    payoutRatioPct: computeMarginPercent(rewardCost, revenue),
    operatingCashFlow,
    cashDiscrepancyNet: roundMoney(discRow.net_disc ?? 0),
    cashDiscrepancyAbsTotal: roundMoney(discRow.abs_disc ?? 0),
    cashDiscrepancyCount: Number(discRow.disc_count ?? 0),
    capitalInflows: roundMoney(capRow.inflows ?? 0),
    capitalOutflows: roundMoney(capRow.outflows ?? 0),
    branchTransfersIn: roundMoney(trfRow.trf_in ?? 0),
    branchTransfersOut: roundMoney(trfRow.trf_out ?? 0),
  };
}

function queryTimeSeries(
  sqlite: DatabaseSync,
  branchIds: number[],
  period: PnlPeriod,
  dateFrom: string,
  dateTo: string,
  isCustom: boolean
) {
  if (branchIds.length === 0) return [];
  const ph = branchIds.map(() => '?').join(', ');

  // Bucket granularity: monthly buckets for annual, daily buckets for daily/weekly/monthly/custom
  const bucketExpr =
    !isCustom && period === 'annual' ? `strftime('%Y-%m', created_at)` : `date(created_at)`;
  const prizeBucketExpr =
    !isCustom && period === 'annual' ? `strftime('%Y-%m', p.created_at)` : `date(p.created_at)`;

  // For 'daily' show the trailing 14 days so the owner sees context around today
  let seriesFrom = dateFrom;
  if (!isCustom && period === 'daily') {
    const end = new Date(`${dateTo}T00:00:00.000Z`);
    end.setUTCDate(end.getUTCDate() - 13);
    seriesFrom = end.toISOString().slice(0, 10);
  }

  const payRows = sqlite
    .prepare(
      `SELECT ${bucketExpr} as bucket,
              COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN amount ELSE 0 END), 0) as revenue,
              COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) as plays
       FROM payments
       WHERE branch_id IN (${ph})
         AND date(created_at) >= ? AND date(created_at) <= ?
       GROUP BY bucket
       ORDER BY bucket ASC`
    )
    .all(...branchIds, seriesFrom, dateTo) as Array<{
    bucket: string;
    revenue: number;
    plays: number;
  }>;

  const prizeRows = sqlite
    .prepare(
      `SELECT ${prizeBucketExpr} as bucket,
              COALESCE(SUM(go.prize_cost_snapshot), 0) as reward_cost
       FROM game_outcomes go
       JOIN game_sessions gs ON gs.id = go.game_session_id
       JOIN payments p ON p.id = gs.payment_id
       LEFT JOIN redemptions r ON r.game_session_id = gs.id
       WHERE gs.branch_id IN (${ph})
         AND p.status = 'COMPLETED'
         AND COALESCE(r.status, 'REDEEMED') != 'CANCELLED'
         AND date(p.created_at) >= ? AND date(p.created_at) <= ?
       GROUP BY bucket
       ORDER BY bucket ASC`
    )
    .all(...branchIds, seriesFrom, dateTo) as Array<{ bucket: string; reward_cost: number }>;

  const scratchPrizeRows = sqlite
    .prepare(
      `SELECT ${prizeBucketExpr} as bucket,
              COALESCE(SUM(sp.reward_total_cost_centavos), 0) / 100.0 as reward_cost
       FROM scratch_plays sp
       JOIN payments p ON p.id = sp.payment_id
       WHERE sp.branch_id IN (${ph})
         AND p.status = 'COMPLETED'
         AND sp.status IN ('PAID', 'REVEALED', 'CLAIMED')
         AND COALESCE(sp.outcome_type, '') != 'SANTA_BONUS'
         AND date(p.created_at) >= ? AND date(p.created_at) <= ?
       GROUP BY bucket
       ORDER BY bucket ASC`
    )
    .all(...branchIds, seriesFrom, dateTo) as Array<{ bucket: string; reward_cost: number }>;

  const santaPrizeRows = sqlite
    .prepare(
      `SELECT ${prizeBucketExpr} as bucket,
              COALESCE(SUM(sss.unit_cost_centavos), 0) / 100.0 as reward_cost
       FROM scratch_santa_spins sss
       JOIN scratch_plays sp ON sp.id = sss.scratch_play_id
       JOIN payments p ON p.id = sp.payment_id
       WHERE sss.branch_id IN (${ph})
         AND p.status = 'COMPLETED'
         AND sp.status IN ('PAID', 'REVEALED', 'CLAIMED')
         AND date(p.created_at) >= ? AND date(p.created_at) <= ?
       GROUP BY bucket
       ORDER BY bucket ASC`
    )
    .all(...branchIds, seriesFrom, dateTo) as Array<{ bucket: string; reward_cost: number }>;

  const expRows = sqlite
    .prepare(
      `SELECT ${bucketExpr} as bucket,
              COALESCE(SUM(amount), 0) as expenses
       FROM expenses
       WHERE branch_id IN (${ph})
         AND date(created_at) >= ? AND date(created_at) <= ?
       GROUP BY bucket
       ORDER BY bucket ASC`
    )
    .all(...branchIds, seriesFrom, dateTo) as Array<{ bucket: string; expenses: number }>;

  const payMap = new Map(payRows.map((r) => [r.bucket, r]));
  const prizeMap = new Map<string, number>();
  for (const r of [...prizeRows, ...scratchPrizeRows, ...santaPrizeRows]) {
    prizeMap.set(r.bucket, addMoney(prizeMap.get(r.bucket) ?? 0, roundMoney(r.reward_cost)));
  }
  const expMap = new Map(expRows.map((r) => [r.bucket, roundMoney(r.expenses)]));

  const buckets = Array.from(
    new Set([...payMap.keys(), ...prizeMap.keys(), ...expMap.keys()])
  ).sort();

  return buckets.map((bucket) => {
    const p = payMap.get(bucket);
    const revenue = roundMoney(p?.revenue ?? 0);
    const rewardCost = prizeMap.get(bucket) ?? 0;
    const operatingExpenses = expMap.get(bucket) ?? 0;
    const grossProfit = subtractMoney(revenue, rewardCost);
    const netProfit = subtractMoney(grossProfit, operatingExpenses);
    return {
      bucket,
      plays: Number(p?.plays ?? 0),
      revenue,
      rewardCost,
      operatingExpenses,
      grossProfit,
      netProfit,
    };
  });
}

function queryBranchBreakdown(
  sqlite: DatabaseSync,
  branchIds: number[],
  dateFrom: string,
  dateTo: string
): BranchPnlRow[] {
  if (branchIds.length === 0) return [];
  const ph = branchIds.map(() => '?').join(', ');

  const branches = sqlite
    .prepare(
      `SELECT id, name, code, status FROM branches WHERE id IN (${ph}) ORDER BY name ASC`
    )
    .all(...branchIds) as Array<{ id: number; name: string; code: string; status: string }>;

  const rows: BranchPnlRow[] = branches.map((b) => {
    const snap = queryWindowSnapshot(sqlite, [b.id], dateFrom, dateTo, false);
    return {
      branchId: b.id,
      branchName: b.name,
      branchCode: b.code,
      branchStatus: b.status,
      plays: snap.plays,
      revenue: snap.revenue,
      refunds: snap.refunds,
      rewardCost: snap.rewardCost,
      releasedRewardCost: snap.releasedRewardCost,
      pendingRewardCost: snap.pendingRewardCost,
      operatingExpenses: snap.operatingExpenses,
      grossProfit: snap.grossProfit,
      netProfit: snap.netProfit,
      netMarginPct: snap.netMarginPct,
      payoutRatioPct: snap.payoutRatioPct,
      cashDiscrepancyNet: snap.cashDiscrepancyNet,
    };
  });

  return rows.sort((a, b) => b.netProfit - a.netProfit || b.revenue - a.revenue);
}

function queryExpenseCategories(
  sqlite: DatabaseSync,
  branchIds: number[],
  dateFrom: string,
  dateTo: string,
  totalExpenses: number
) {
  if (branchIds.length === 0) return [];
  const ph = branchIds.map(() => '?').join(', ');

  const rows = sqlite
    .prepare(
      `SELECT category, COALESCE(SUM(amount), 0) as total, COUNT(*) as entry_count
       FROM expenses
       WHERE branch_id IN (${ph})
         AND date(created_at) >= ? AND date(created_at) <= ?
       GROUP BY category
       ORDER BY total DESC`
    )
    .all(...branchIds, dateFrom, dateTo) as Array<{
    category: string;
    total: number;
    entry_count: number;
  }>;

  return rows.map((r) => {
    const amount = roundMoney(r.total);
    return {
      category: r.category,
      amount,
      count: Number(r.entry_count),
      sharePct: totalExpenses > 0 ? roundMoney((amount / totalExpenses) * 100) : 0,
    };
  });
}

function queryUnusualTransactions(
  sqlite: DatabaseSync,
  branchIds: number[],
  dateFrom: string,
  dateTo: string
): {
  items: UnusualTransactionItem[];
  unusualExpenseCount: number;
  largestUnusualExpense: number;
} {
  if (branchIds.length === 0) {
    return { items: [], unusualExpenseCount: 0, largestUnusualExpense: 0 };
  }
  const ph = branchIds.map(() => '?').join(', ');

  // Historical average expense per branch for relative outlier detection
  const avgRows = sqlite
    .prepare(
      `SELECT branch_id, AVG(amount) as avg_amt, COUNT(*) as cnt
       FROM expenses
       WHERE branch_id IN (${ph})
       GROUP BY branch_id`
    )
    .all(...branchIds) as Array<{ branch_id: number; avg_amt: number; cnt: number }>;
  const avgByBranch = new Map(avgRows.map((r) => [r.branch_id, { avg: r.avg_amt, cnt: r.cnt }]));

  const expRows = sqlite
    .prepare(
      `SELECT e.id, e.branch_id, b.name as branch_name, e.reference_no, e.category,
              e.description, e.amount, e.created_at
       FROM expenses e
       JOIN branches b ON b.id = e.branch_id
       WHERE e.branch_id IN (${ph})
         AND date(e.created_at) >= ? AND date(e.created_at) <= ?
       ORDER BY e.amount DESC
       LIMIT 100`
    )
    .all(...branchIds, dateFrom, dateTo) as Array<{
    id: number;
    branch_id: number;
    branch_name: string;
    reference_no: string;
    category: string;
    description: string;
    amount: number;
    created_at: string;
  }>;

  const items: UnusualTransactionItem[] = [];
  let unusualExpenseCount = 0;
  let largestUnusualExpense = 0;

  for (const e of expRows) {
    const stats = avgByBranch.get(e.branch_id);
    const isAbsoluteHigh = e.amount >= HIGH_SINGLE_EXPENSE_THRESHOLD;
    const isRelativeSpike = Boolean(stats && stats.cnt >= 3 && e.amount > stats.avg * 3);
    if (isAbsoluteHigh || isRelativeSpike) {
      unusualExpenseCount += 1;
      if (e.amount > largestUnusualExpense) largestUnusualExpense = roundMoney(e.amount);
      items.push({
        kind: 'EXPENSE',
        id: e.id,
        branchId: e.branch_id,
        branchName: e.branch_name,
        referenceNo: e.reference_no || `EXP-${e.id}`,
        description: `${e.category}: ${e.description}`,
        amount: roundMoney(e.amount),
        reasonFlag: isAbsoluteHigh
          ? `Single expense ≥ ₱${HIGH_SINGLE_EXPENSE_THRESHOLD.toLocaleString()}`
          : `> 3× branch average (₱${roundMoney(stats!.avg).toFixed(2)})`,
        createdAt: e.created_at,
      });
    }
  }

  // Closed cash drawer discrepancies
  const discRows = sqlite
    .prepare(
      `SELECT cs.id, cs.branch_id, b.name as branch_name, cs.discrepancy_amount,
              cs.discrepancy_reason, COALESCE(cs.closed_at, cs.opened_at) as ts
       FROM cash_sessions cs
       JOIN branches b ON b.id = cs.branch_id
       WHERE cs.branch_id IN (${ph})
         AND cs.status = 'CLOSED'
         AND cs.discrepancy_amount IS NOT NULL
         AND ABS(cs.discrepancy_amount) >= 0.01
         AND date(COALESCE(cs.closed_at, cs.opened_at)) >= ?
         AND date(COALESCE(cs.closed_at, cs.opened_at)) <= ?
       ORDER BY ABS(cs.discrepancy_amount) DESC
       LIMIT 50`
    )
    .all(...branchIds, dateFrom, dateTo) as Array<{
    id: number;
    branch_id: number;
    branch_name: string;
    discrepancy_amount: number;
    discrepancy_reason: string | null;
    ts: string;
  }>;

  for (const d of discRows) {
    items.push({
      kind: 'DISCREPANCY',
      id: d.id,
      branchId: d.branch_id,
      branchName: d.branch_name,
      referenceNo: `CS-${d.id}`,
      description: d.discrepancy_reason || `Cash session #${d.id} closing variance`,
      amount: roundMoney(d.discrepancy_amount),
      reasonFlag: d.discrepancy_amount < 0 ? 'Cash drawer shortage' : 'Cash drawer overage',
      createdAt: d.ts,
    });
  }

  // Refunds in window
  const refRows = sqlite
    .prepare(
      `SELECT r.id, r.branch_id, b.name as branch_name, p.transaction_ref, r.reason, r.amount, r.created_at
       FROM refunds r
       JOIN payments p ON p.id = r.payment_id
       JOIN branches b ON b.id = r.branch_id
       WHERE r.branch_id IN (${ph})
         AND date(r.created_at) >= ? AND date(r.created_at) <= ?
       ORDER BY r.amount DESC
       LIMIT 50`
    )
    .all(...branchIds, dateFrom, dateTo) as Array<{
    id: number;
    branch_id: number;
    branch_name: string;
    transaction_ref: string;
    reason: string;
    amount: number;
    created_at: string;
  }>;

  for (const r of refRows) {
    items.push({
      kind: 'REFUND',
      id: r.id,
      branchId: r.branch_id,
      branchName: r.branch_name,
      referenceNo: `REF-${r.transaction_ref}`,
      description: r.reason,
      amount: roundMoney(r.amount),
      reasonFlag: 'Customer refund recorded',
      createdAt: r.created_at,
    });
  }

  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { items, unusualExpenseCount, largestUnusualExpense };
}

function buildPnlReport(
  sqlite: DatabaseSync,
  branchIds: number[],
  period: PnlPeriod,
  includeHqCapital: boolean,
  customFrom?: string,
  customTo?: string,
  now: Date = new Date()
) {
  const { current: curWin, previous: prevWin, isCustom } = resolvePnlComparisonWindows(
    period,
    now,
    customFrom,
    customTo
  );

  const current = queryWindowSnapshot(sqlite, branchIds, curWin.dateFrom, curWin.dateTo, includeHqCapital);
  const previous = queryWindowSnapshot(sqlite, branchIds, prevWin.dateFrom, prevWin.dateTo, includeHqCapital);

  const comparison = {
    revenue: computePeriodDelta(current.revenue, previous.revenue),
    rewardCost: computePeriodDelta(current.rewardCost, previous.rewardCost),
    operatingExpenses: computePeriodDelta(current.operatingExpenses, previous.operatingExpenses),
    grossProfit: computePeriodDelta(current.grossProfit, previous.grossProfit),
    netProfit: computePeriodDelta(current.netProfit, previous.netProfit),
    plays: computePeriodDelta(current.plays, previous.plays),
    refunds: computePeriodDelta(current.refunds, previous.refunds),
  };

  // Always include live 4-period headline rollups (Daily / Weekly / Monthly / Annual)
  const quickRollups = (['daily', 'weekly', 'monthly', 'annual'] as const).map((p) => {
    const win = resolvePnlComparisonWindows(p, now).current;
    const snap = queryWindowSnapshot(sqlite, branchIds, win.dateFrom, win.dateTo, includeHqCapital);
    return {
      period: p,
      label:
        p === 'daily'
          ? 'Today'
          : p === 'weekly'
            ? 'Last 7 Days'
            : p === 'monthly'
              ? 'This Month'
              : 'Year to Date',
      dateFrom: win.dateFrom,
      dateTo: win.dateTo,
      revenue: snap.revenue,
      rewardCost: snap.rewardCost,
      operatingExpenses: snap.operatingExpenses,
      netProfit: snap.netProfit,
      netMarginPct: snap.netMarginPct,
      plays: snap.plays,
    };
  });

  const series = queryTimeSeries(sqlite, branchIds, period, curWin.dateFrom, curWin.dateTo, isCustom);
  const branchBreakdown = queryBranchBreakdown(sqlite, branchIds, curWin.dateFrom, curWin.dateTo);
  const expenseByCategory = queryExpenseCategories(
    sqlite,
    branchIds,
    curWin.dateFrom,
    curWin.dateTo,
    current.operatingExpenses
  );
  const unusual = queryUnusualTransactions(sqlite, branchIds, curWin.dateFrom, curWin.dateTo);

  const warnings = detectPnlWarnings({
    revenue: current.revenue,
    previousRevenue: previous.revenue,
    rewardCost: current.rewardCost,
    netProfit: current.netProfit,
    refunds: current.refunds,
    refundCount: current.refundCount,
    cashDiscrepancyCount: current.cashDiscrepancyCount,
    cashDiscrepancyAbsTotal: current.cashDiscrepancyAbsTotal,
    unusualExpenseCount: unusual.unusualExpenseCount,
    largestUnusualExpense: unusual.largestUnusualExpense,
    pendingRewardCount: current.pendingRewardCount,
    pendingRewardCost: current.pendingRewardCost,
  });

  const totalCosts = addMoney(current.rewardCost, current.operatingExpenses);

  return {
    period,
    isCustom,
    window: curWin,
    previousWindow: prevWin,
    totalCosts,
    current,
    previous,
    comparison,
    quickRollups,
    series,
    expenseByCategory,
    branchBreakdown,
    warnings,
    unusualTransactions: unusual.items,
    accountingNote:
      'Reports verified database records only. Capital contributions and branch fund transfers are excluded from operating revenue. Reward costs reflect released & pending valid wins (cancelled redemptions excluded).',
  };
}

function resolveAuthorizedBranchScope(
  sqlite: DatabaseSync,
  req: AuthedRequest
): { branchIds: number[]; includeHqCapital: boolean } {
  const user = req.authUser!;
  const rawBranchId = req.query.branchId ? Number(req.query.branchId) : null;
  if (rawBranchId !== null) {
    if (!Number.isInteger(rawBranchId) || rawBranchId <= 0) {
      throw Object.assign(new Error('Invalid branchId.'), { statusCode: 400 });
    }
    assertBranchAccess(user, rawBranchId);
    return { branchIds: [rawBranchId], includeHqCapital: false };
  }

  if (user.role === 'OWNER' || user.canViewConsolidated) {
    const allBranches = sqlite
      .prepare('SELECT id FROM branches ORDER BY id ASC')
      .all() as Array<{ id: number }>;
    return { branchIds: allBranches.map((b) => b.id), includeHqCapital: user.role === 'OWNER' };
  }

  return { branchIds: [...user.branchIds], includeHqCapital: false };
}

export function registerPnlRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);

  // -------------------------------------------------------------------------
  // GET /api/finance/pnl — Automated Profit & Loss monitoring statement
  // -------------------------------------------------------------------------
  app.get(
    '/api/finance/pnl',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const { branchIds, includeHqCapital } = resolveAuthorizedBranchScope(sqlite, req);
        const period = normalizePnlPeriod(
          typeof req.query.period === 'string' ? req.query.period : 'monthly'
        );
        const customFrom =
          typeof req.query.dateFrom === 'string' && isValidIsoDate(req.query.dateFrom.trim())
            ? req.query.dateFrom.trim()
            : undefined;
        const customTo =
          typeof req.query.dateTo === 'string' && isValidIsoDate(req.query.dateTo.trim())
            ? req.query.dateTo.trim()
            : undefined;

        const refDate =
          typeof req.query.date === 'string' && isValidIsoDate(req.query.date.trim())
            ? new Date(`${req.query.date.trim()}T12:00:00.000Z`)
            : new Date();

        const report = buildPnlReport(
          sqlite,
          branchIds,
          period,
          includeHqCapital,
          customFrom,
          customTo,
          refDate
        );
        res.json({ pnl: report });
      } catch (err) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode && statusCode >= 400 && statusCode < 600) {
          return res.status(statusCode).json({ error: (err as Error).message });
        }
        return res.status(500).json({ error: 'Unable to calculate Profit & Loss report.' });
      }
    }
  );

  // -------------------------------------------------------------------------
  // GET /api/finance/pnl/export.csv — Formula-safe P&L CSV export
  // -------------------------------------------------------------------------
  app.get(
    '/api/finance/pnl/export.csv',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const { branchIds, includeHqCapital } = resolveAuthorizedBranchScope(sqlite, req);
        const period = normalizePnlPeriod(
          typeof req.query.period === 'string' ? req.query.period : 'monthly'
        );
        const customFrom =
          typeof req.query.dateFrom === 'string' && isValidIsoDate(req.query.dateFrom.trim())
            ? req.query.dateFrom.trim()
            : undefined;
        const customTo =
          typeof req.query.dateTo === 'string' && isValidIsoDate(req.query.dateTo.trim())
            ? req.query.dateTo.trim()
            : undefined;

        const report = buildPnlReport(
          sqlite,
          branchIds,
          period,
          includeHqCapital,
          customFrom,
          customTo
        );

        const rows: unknown[][] = [
          ['SUMMARY', 'Period', report.window.label, report.previousWindow.label, 'Delta', 'Delta %'],
          [
            'SUMMARY',
            'Completed Revenue (PHP)',
            report.current.revenue.toFixed(2),
            report.previous.revenue.toFixed(2),
            report.comparison.revenue.delta.toFixed(2),
            report.comparison.revenue.deltaPercent !== null
              ? `${report.comparison.revenue.deltaPercent.toFixed(2)}%`
              : 'N/A',
          ],
          [
            'SUMMARY',
            'Completed Plays',
            report.current.plays,
            report.previous.plays,
            report.comparison.plays.delta,
            report.comparison.plays.deltaPercent !== null
              ? `${report.comparison.plays.deltaPercent.toFixed(2)}%`
              : 'N/A',
          ],
          [
            'SUMMARY',
            'Reward Cost - Total (PHP)',
            report.current.rewardCost.toFixed(2),
            report.previous.rewardCost.toFixed(2),
            report.comparison.rewardCost.delta.toFixed(2),
            report.comparison.rewardCost.deltaPercent !== null
              ? `${report.comparison.rewardCost.deltaPercent.toFixed(2)}%`
              : 'N/A',
          ],
          [
            'SUMMARY',
            'Reward Cost - Released / Pending (PHP)',
            report.current.releasedRewardCost.toFixed(2),
            report.current.pendingRewardCost.toFixed(2),
            '',
            '',
          ],
          [
            'SUMMARY',
            'Gross Profit (PHP)',
            report.current.grossProfit.toFixed(2),
            report.previous.grossProfit.toFixed(2),
            report.comparison.grossProfit.delta.toFixed(2),
            report.comparison.grossProfit.deltaPercent !== null
              ? `${report.comparison.grossProfit.deltaPercent.toFixed(2)}%`
              : 'N/A',
          ],
          [
            'SUMMARY',
            'Operating Expenses (PHP)',
            report.current.operatingExpenses.toFixed(2),
            report.previous.operatingExpenses.toFixed(2),
            report.comparison.operatingExpenses.delta.toFixed(2),
            report.comparison.operatingExpenses.deltaPercent !== null
              ? `${report.comparison.operatingExpenses.deltaPercent.toFixed(2)}%`
              : 'N/A',
          ],
          [
            'SUMMARY',
            'Net Operating Profit (PHP)',
            report.current.netProfit.toFixed(2),
            report.previous.netProfit.toFixed(2),
            report.comparison.netProfit.delta.toFixed(2),
            report.comparison.netProfit.deltaPercent !== null
              ? `${report.comparison.netProfit.deltaPercent.toFixed(2)}%`
              : 'N/A',
          ],
          [
            'SUMMARY',
            'Operating Cash Flow (PHP)',
            report.current.operatingCashFlow.toFixed(2),
            report.previous.operatingCashFlow.toFixed(2),
            '',
            '',
          ],
          [
            'SUMMARY',
            'Refunds Issued (PHP)',
            report.current.refunds.toFixed(2),
            report.previous.refunds.toFixed(2),
            '',
            '',
          ],
          [
            'NON_OPERATING',
            'Capital Inflows / Outflows (Not Revenue)',
            report.current.capitalInflows.toFixed(2),
            report.current.capitalOutflows.toFixed(2),
            '',
            '',
          ],
          [
            'NON_OPERATING',
            'Branch Transfers In / Out (Not Revenue)',
            report.current.branchTransfersIn.toFixed(2),
            report.current.branchTransfersOut.toFixed(2),
            '',
            '',
          ],
        ];

        for (const b of report.branchBreakdown) {
          rows.push([
            'BRANCH_PNL',
            `${b.branchName} (${b.branchCode})`,
            b.revenue.toFixed(2),
            b.rewardCost.toFixed(2),
            b.operatingExpenses.toFixed(2),
            b.netProfit.toFixed(2),
          ]);
        }

        for (const c of report.expenseByCategory) {
          rows.push([
            'EXPENSE_CATEGORY',
            c.category,
            c.amount.toFixed(2),
            c.count,
            `${c.sharePct.toFixed(1)}%`,
            '',
          ]);
        }

        for (const s of report.series) {
          rows.push([
            'TIME_SERIES',
            s.bucket,
            s.revenue.toFixed(2),
            s.rewardCost.toFixed(2),
            s.operatingExpenses.toFixed(2),
            s.netProfit.toFixed(2),
          ]);
        }

        const csv = buildCsvReport(
          ['Section', 'Item / Label', 'Col A (Current / Revenue)', 'Col B (Previous / Reward Cost)', 'Col C (Delta / Expenses)', 'Col D (Delta % / Net Profit)'],
          rows
        );
        const filename = `roletang_swerte_pnl_${report.period}_${report.window.dateFrom}_to_${report.window.dateTo}.csv`;
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(csv);
      } catch (err) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode && statusCode >= 400 && statusCode < 600) {
          return res.status(statusCode).json({ error: (err as Error).message });
        }
        return res.status(500).json({ error: 'Unable to export P&L CSV report.' });
      }
    }
  );
}
