import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import type { AppDatabase } from './db.ts';
import {
  createAuthMiddleware,
  requireRole,
  type AuthedRequest,
} from './security.ts';
import { buildCsvReport } from '../src/shared/businessLogic.ts';
import {
  addMoney,
  resolveDateRangeBounds,
  roundMoney,
  subtractMoney,
} from '../src/shared/financeHelpers.ts';
import { computeMarginPercent } from '../src/shared/pnlHelpers.ts';
import {
  computeBranchHealthScore,
  computeRevenueSharePercent,
  evaluateIsolationChecks,
  rankBranchesByMetric,
  type BranchHealthResult,
  type BranchRankMetric,
  type IsolationCheckItem,
} from '../src/shared/branchIntelligenceHelpers.ts';
import {
  DEFAULT_BUSINESS_TIMEZONE,
  getTodayIsoInTimezone,
} from '../src/shared/calendarHelpers.ts';

export interface BranchIntelligenceCard {
  branchId: number;
  code: string;
  name: string;
  status: string;
  inventoryModel: string;
  managerName: string | null;
  plays: number;
  revenue: number;
  refunds: number;
  rewardCost: number;
  releasedRewardCost: number;
  pendingRewardCost: number;
  pendingRewardCount: number;
  operatingExpenses: number;
  grossProfit: number;
  netProfit: number;
  netMarginPct: number;
  payoutRatioPct: number;
  revenueSharePct: number;
  openDrawersCount: number;
  closedSessionsCount: number;
  discrepancyNet: number;
  discrepancyAbsTotal: number;
  skuCount: number;
  totalUnits: number;
  stockValue: number;
  lowStockCount: number;
  outOfStockCount: number;
  activeStaffCount: number;
  activeDeviceCount: number;
  validPermitCount: number;
  expiringPermitCount: number;
  overdueTaskCount: number;
  unreadAlertCount: number;
  fundTransfersIn: number;
  fundTransfersOut: number;
  netFundTransfers: number;
  stockTransfersPendingCount: number;
  staleStockTransferCount: number;
  health: BranchHealthResult;
}

export interface FundTransferLogRow {
  id: number;
  referenceNo: string;
  transferKind: string;
  fromBranchName: string;
  toBranchName: string;
  paymentChannel: string;
  amount: number;
  notes: string;
  recordedByName: string | null;
  createdAt: string;
}

export interface PendingStockTransferRow {
  id: number;
  referenceNo: string;
  sourceLabel: string;
  destinationBranchName: string;
  status: string;
  itemCount: number;
  totalQty: number;
  ageDays: number;
  createdAt: string;
}

const ALLOWED_RANGES = new Set(['today', '7d', '30d', 'month', 'year', 'all']);
const ALLOWED_SORT = new Set<BranchRankMetric>(['netProfit', 'revenue', 'healthScore', 'plays']);

function buildBranchIntelligencePayload(
  sqlite: DatabaseSync,
  req: AuthedRequest,
  rangeKey: string,
  sortBy: BranchRankMetric
): {
  range: string;
  dateFrom: string;
  dateTo: string;
  todayIso: string;
  sortBy: BranchRankMetric;
  consolidated: {
    branchCount: number;
    activeBranchCount: number;
    healthyCount: number;
    watchCount: number;
    atRiskCount: number;
    plays: number;
    revenue: number;
    refunds: number;
    rewardCost: number;
    operatingExpenses: number;
    grossProfit: number;
    netProfit: number;
    netMarginPct: number;
    stockValue: number;
    totalUnits: number;
    discrepancyAbsTotal: number;
    fundTransfersVolume: number;
  };
  branches: BranchIntelligenceCard[];
  recentFundTransfers: FundTransferLogRow[];
  pendingStockTransfers: PendingStockTransferRow[];
  isolationChecks: IsolationCheckItem[];
} {
  const user = req.authUser!;
  const safeRange = ALLOWED_RANGES.has(rangeKey) ? rangeKey : '30d';
  const bounds = resolveDateRangeBounds(safeRange);
  const dateFrom = bounds.dateFrom;
  const dateTo = bounds.dateTo;
  const hasDateFilter = Boolean(dateFrom && dateTo);
  const todayIso = getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE);

  // Scope visible branches by RBAC
  let branchRows: Array<{
    id: number;
    code: string;
    name: string;
    status: string;
    inventory_model: string;
    manager_name: string | null;
  }> = [];

  if (user.role === 'OWNER' || user.canViewConsolidated) {
    branchRows = sqlite
      .prepare(
        `SELECT b.id, b.code, b.name, b.status, b.inventory_model, u.full_name as manager_name
         FROM branches b
         LEFT JOIN users u ON u.id = b.manager_user_id
         ORDER BY b.id ASC`
      )
      .all() as unknown as typeof branchRows;
  } else if (user.branchIds.length > 0) {
    branchRows = sqlite
      .prepare(
        `SELECT b.id, b.code, b.name, b.status, b.inventory_model, u.full_name as manager_name
         FROM branches b
         LEFT JOIN users u ON u.id = b.manager_user_id
         WHERE b.id IN (${user.branchIds.map(() => '?').join(',')})
         ORDER BY b.id ASC`
      )
      .all(...user.branchIds) as unknown as typeof branchRows;
  }

  const visibleIds = branchRows.map((b) => b.id);
  const dateWhere = (col: string) =>
    hasDateFilter ? ` AND date(${col}) >= ? AND date(${col}) <= ?` : '';
  const dateParams = (): string[] => (hasDateFilter ? [dateFrom, dateTo] : []);

  const cards: BranchIntelligenceCard[] = [];
  let totalRevenue = 0;
  let totalPlays = 0;
  let totalRefunds = 0;
  let totalRewardCost = 0;
  let totalOpex = 0;
  let totalStockValue = 0;
  let totalUnits = 0;
  let totalDiscrepancyAbs = 0;
  let totalDiscrepancySessions = 0;

  for (const br of branchRows) {
    const payRow = sqlite
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as rev, COUNT(*) as cnt
         FROM payments
         WHERE branch_id = ? AND status = 'COMPLETED'${dateWhere('created_at')}`
      )
      .get(br.id, ...dateParams()) as { rev: number; cnt: number };

    const refRow = sqlite
      .prepare(
        `SELECT COALESCE(SUM(r.amount), 0) as total
         FROM refunds r
         JOIN payments p ON p.id = r.payment_id
         WHERE p.branch_id = ?${dateWhere('r.created_at')}`
      )
      .get(br.id, ...dateParams()) as { total: number };

    const rewRow = sqlite
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN r.status = 'REDEEMED' THEN r.quantity * COALESCE(prod.unit_cost, pr.unit_cost, 0) ELSE 0 END), 0) as released_cost,
           COALESCE(SUM(CASE WHEN r.status = 'PENDING' THEN r.quantity * COALESCE(prod.unit_cost, pr.unit_cost, 0) ELSE 0 END), 0) as pending_cost,
           COALESCE(SUM(CASE WHEN r.status = 'PENDING' THEN 1 ELSE 0 END), 0) as pending_cnt
         FROM redemptions r
         LEFT JOIN prizes pr ON pr.id = r.prize_id
         LEFT JOIN products prod ON prod.id = COALESCE(r.product_id, pr.product_id)
         WHERE r.branch_id = ? AND r.status IN ('REDEEMED', 'PENDING')${dateWhere('r.created_at')}`
      )
      .get(br.id, ...dateParams()) as {
      released_cost: number;
      pending_cost: number;
      pending_cnt: number;
    };

    const expRow = sqlite
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as total
         FROM expenses
         WHERE branch_id = ?${dateWhere('created_at')}`
      )
      .get(br.id, ...dateParams()) as { total: number };

    const drawerRow = sqlite
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'OPEN' THEN 1 ELSE 0 END), 0) as open_cnt,
           COALESCE(SUM(CASE WHEN status = 'CLOSED'${hasDateFilter ? ` AND date(closed_at) >= ? AND date(closed_at) <= ?` : ''} THEN 1 ELSE 0 END), 0) as closed_cnt,
           COALESCE(SUM(CASE WHEN status = 'CLOSED'${hasDateFilter ? ` AND date(closed_at) >= ? AND date(closed_at) <= ?` : ''} THEN COALESCE(discrepancy_amount, 0) ELSE 0 END), 0) as disc_net,
           COALESCE(SUM(CASE WHEN status = 'CLOSED'${hasDateFilter ? ` AND date(closed_at) >= ? AND date(closed_at) <= ?` : ''} THEN ABS(COALESCE(discrepancy_amount, 0)) ELSE 0 END), 0) as disc_abs,
           COALESCE(SUM(CASE WHEN status = 'CLOSED' AND ABS(COALESCE(discrepancy_amount, 0)) > 0.009${hasDateFilter ? ` AND date(closed_at) >= ? AND date(closed_at) <= ?` : ''} THEN 1 ELSE 0 END), 0) as disc_sessions
         FROM cash_sessions
         WHERE branch_id = ?`
      )
      .get(
        ...(hasDateFilter
          ? [dateFrom, dateTo, dateFrom, dateTo, dateFrom, dateTo, dateFrom, dateTo, br.id]
          : [br.id])
      ) as {
      open_cnt: number;
      closed_cnt: number;
      disc_net: number;
      disc_abs: number;
      disc_sessions: number;
    };

    const invRow = sqlite
      .prepare(
        `SELECT
           COUNT(*) as sku_cnt,
           COALESCE(SUM(i.quantity), 0) as total_units,
           COALESCE(SUM(i.quantity * COALESCE(p.unit_cost, 0)), 0) as stock_val,
           COALESCE(SUM(CASE WHEN i.quantity = 0 THEN 1 ELSE 0 END), 0) as out_cnt,
           COALESCE(SUM(CASE WHEN i.quantity > 0 AND i.quantity <= COALESCE(p.minimum_stock_level, 10) THEN 1 ELSE 0 END), 0) as low_cnt
         FROM inventory i
         JOIN products p ON p.id = i.product_id
         WHERE i.location_type = 'BRANCH' AND i.location_id = ? AND p.is_active = 1`
      )
      .get(br.id) as {
      sku_cnt: number;
      total_units: number;
      stock_val: number;
      out_cnt: number;
      low_cnt: number;
    };

    const staffRow = sqlite
      .prepare(
        `SELECT COUNT(DISTINCT ub.user_id) as cnt
         FROM user_branches ub
         JOIN users u ON u.id = ub.user_id
         WHERE ub.branch_id = ? AND u.is_active = 1`
      )
      .get(br.id) as { cnt: number };

    const devRow = sqlite
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM branch_devices
         WHERE branch_id = ? AND status = 'ACTIVE'`
      )
      .get(br.id) as { cnt: number };

    const permitRow = sqlite
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'VERIFIED' AND date(valid_until) >= date(?) THEN 1 ELSE 0 END), 0) as valid_cnt,
           COALESCE(SUM(CASE WHEN status = 'VERIFIED' AND date(valid_until) >= date(?) AND date(valid_until) <= date(?, '+30 days') THEN 1 ELSE 0 END), 0) as exp_cnt
         FROM legal_authorizations
         WHERE branch_id = ?`
      )
      .get(todayIso, todayIso, todayIso, br.id) as { valid_cnt: number; exp_cnt: number };

    const taskRow = sqlite
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM calendar_events
         WHERE branch_id = ?
           AND status IN ('SCHEDULED', 'IN_PROGRESS')
           AND end_date < ?`
      )
      .get(br.id, todayIso) as { cnt: number };

    const alertRow = sqlite
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM notifications
         WHERE branch_id = ? AND is_read = 0`
      )
      .get(br.id) as { cnt: number };

    const ftRow = sqlite
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN to_branch_id = ? THEN amount ELSE 0 END), 0) as t_in,
           COALESCE(SUM(CASE WHEN from_branch_id = ? THEN amount ELSE 0 END), 0) as t_out
         FROM branch_fund_transfers
         WHERE (to_branch_id = ? OR from_branch_id = ?)${dateWhere('created_at')}`
      )
      .get(br.id, br.id, br.id, br.id, ...dateParams()) as { t_in: number; t_out: number };

    const stRow = sqlite
      .prepare(
        `SELECT
           COUNT(*) as pending_cnt,
           COALESCE(SUM(CASE WHEN status = 'DISPATCHED' AND dispatched_at <= datetime('now', '-7 days') THEN 1 ELSE 0 END), 0) as stale_cnt
         FROM stock_transfers
         WHERE destination_branch_id = ?
           AND status IN ('REQUESTED', 'APPROVED', 'DISPATCHED')`
      )
      .get(br.id) as { pending_cnt: number; stale_cnt: number };

    const revenue = roundMoney(payRow.rev);
    const refunds = roundMoney(refRow.total);
    const releasedRewardCost = roundMoney(rewRow.released_cost);
    const pendingRewardCost = roundMoney(rewRow.pending_cost);
    const rewardCost = addMoney(releasedRewardCost, pendingRewardCost);
    const operatingExpenses = roundMoney(expRow.total);
    const grossProfit = subtractMoney(revenue, rewardCost);
    const netProfit = subtractMoney(grossProfit, operatingExpenses);
    const netMarginPct = computeMarginPercent(netProfit, revenue);
    const payoutRatioPct = computeMarginPercent(rewardCost, revenue);
    const discrepancyNet = roundMoney(drawerRow.disc_net);
    const discrepancyAbsTotal = roundMoney(drawerRow.disc_abs);
    const stockValue = roundMoney(invRow.stock_val);
    const fundTransfersIn = roundMoney(ftRow.t_in);
    const fundTransfersOut = roundMoney(ftRow.t_out);

    const health = computeBranchHealthScore({
      status: br.status,
      revenue,
      netProfit,
      payoutRatioPct,
      discrepancyAbsTotal,
      outOfStockCount: invRow.out_cnt,
      lowStockCount: invRow.low_cnt,
      validPermitCount: permitRow.valid_cnt,
      overdueTaskCount: taskRow.cnt,
      staleStockTransferCount: stRow.stale_cnt,
    });

    totalRevenue = addMoney(totalRevenue, revenue);
    totalPlays += payRow.cnt;
    totalRefunds = addMoney(totalRefunds, refunds);
    totalRewardCost = addMoney(totalRewardCost, rewardCost);
    totalOpex = addMoney(totalOpex, operatingExpenses);
    totalStockValue = addMoney(totalStockValue, stockValue);
    totalUnits += invRow.total_units;
    totalDiscrepancyAbs = addMoney(totalDiscrepancyAbs, discrepancyAbsTotal);
    totalDiscrepancySessions += drawerRow.disc_sessions;

    cards.push({
      branchId: br.id,
      code: br.code,
      name: br.name,
      status: br.status,
      inventoryModel: br.inventory_model,
      managerName: br.manager_name,
      plays: payRow.cnt,
      revenue,
      refunds,
      rewardCost,
      releasedRewardCost,
      pendingRewardCost,
      pendingRewardCount: rewRow.pending_cnt,
      operatingExpenses,
      grossProfit,
      netProfit,
      netMarginPct,
      payoutRatioPct,
      revenueSharePct: 0,
      openDrawersCount: drawerRow.open_cnt,
      closedSessionsCount: drawerRow.closed_cnt,
      discrepancyNet,
      discrepancyAbsTotal,
      skuCount: invRow.sku_cnt,
      totalUnits: invRow.total_units,
      stockValue,
      lowStockCount: invRow.low_cnt,
      outOfStockCount: invRow.out_cnt,
      activeStaffCount: staffRow.cnt,
      activeDeviceCount: devRow.cnt,
      validPermitCount: permitRow.valid_cnt,
      expiringPermitCount: permitRow.exp_cnt,
      overdueTaskCount: taskRow.cnt,
      unreadAlertCount: alertRow.cnt,
      fundTransfersIn,
      fundTransfersOut,
      netFundTransfers: subtractMoney(fundTransfersIn, fundTransfersOut),
      stockTransfersPendingCount: stRow.pending_cnt,
      staleStockTransferCount: stRow.stale_cnt,
      health,
    });
  }

  for (const c of cards) {
    c.revenueSharePct = computeRevenueSharePercent(c.revenue, totalRevenue);
  }

  const ranked = rankBranchesByMetric(cards, sortBy);

  // Recent fund transfers scoped by visibility
  let recentFundTransfers: FundTransferLogRow[] = [];
  let fundTransfersVolume = 0;
  if (user.role === 'OWNER' || user.canViewConsolidated) {
    const ftRows = sqlite
      .prepare(
        `SELECT bft.id, bft.reference_no, bft.transfer_kind, bft.payment_channel, bft.amount, bft.notes, bft.created_at,
                fb.name as from_name, tb.name as to_name, u.full_name as recorded_by
         FROM branch_fund_transfers bft
         LEFT JOIN branches fb ON fb.id = bft.from_branch_id
         LEFT JOIN branches tb ON tb.id = bft.to_branch_id
         LEFT JOIN users u ON u.id = bft.recorded_by_user_id
         WHERE 1=1${dateWhere('bft.created_at')}
         ORDER BY bft.created_at DESC, bft.id DESC
         LIMIT 20`
      )
      .all(...dateParams()) as unknown as Array<{
      id: number;
      reference_no: string;
      transfer_kind: string;
      payment_channel: string;
      amount: number;
      notes: string;
      created_at: string;
      from_name: string | null;
      to_name: string | null;
      recorded_by: string | null;
    }>;
    recentFundTransfers = ftRows.map((r) => ({
      id: r.id,
      referenceNo: r.reference_no,
      transferKind: r.transfer_kind,
      fromBranchName: r.from_name ?? 'HQ / Central Pool',
      toBranchName: r.to_name ?? 'HQ / Central Pool',
      paymentChannel: r.payment_channel,
      amount: roundMoney(r.amount),
      notes: r.notes,
      recordedByName: r.recorded_by,
      createdAt: r.created_at,
    }));
    const volRow = sqlite
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as vol FROM branch_fund_transfers WHERE 1=1${dateWhere('created_at')}`
      )
      .get(...dateParams()) as { vol: number };
    fundTransfersVolume = roundMoney(volRow.vol);
  } else if (visibleIds.length > 0) {
    const placeholders = visibleIds.map(() => '?').join(',');
    const ftRows = sqlite
      .prepare(
        `SELECT bft.id, bft.reference_no, bft.transfer_kind, bft.payment_channel, bft.amount, bft.notes, bft.created_at,
                fb.name as from_name, tb.name as to_name, u.full_name as recorded_by
         FROM branch_fund_transfers bft
         LEFT JOIN branches fb ON fb.id = bft.from_branch_id
         LEFT JOIN branches tb ON tb.id = bft.to_branch_id
         LEFT JOIN users u ON u.id = bft.recorded_by_user_id
         WHERE (bft.from_branch_id IN (${placeholders}) OR bft.to_branch_id IN (${placeholders}))${dateWhere('bft.created_at')}
         ORDER BY bft.created_at DESC, bft.id DESC
         LIMIT 20`
      )
      .all(...visibleIds, ...visibleIds, ...dateParams()) as unknown as Array<{
      id: number;
      reference_no: string;
      transfer_kind: string;
      payment_channel: string;
      amount: number;
      notes: string;
      created_at: string;
      from_name: string | null;
      to_name: string | null;
      recorded_by: string | null;
    }>;
    recentFundTransfers = ftRows.map((r) => ({
      id: r.id,
      referenceNo: r.reference_no,
      transferKind: r.transfer_kind,
      fromBranchName: r.from_name ?? 'HQ / Central Pool',
      toBranchName: r.to_name ?? 'HQ / Central Pool',
      paymentChannel: r.payment_channel,
      amount: roundMoney(r.amount),
      notes: r.notes,
      recordedByName: r.recorded_by,
      createdAt: r.created_at,
    }));
    fundTransfersVolume = recentFundTransfers.reduce((acc, r) => addMoney(acc, r.amount), 0);
  }

  // Pending / in-transit stock transfers
  let pendingStockTransfers: PendingStockTransferRow[] = [];
  if (visibleIds.length > 0) {
    const placeholders = visibleIds.map(() => '?').join(',');
    const stRows = sqlite
      .prepare(
        `SELECT st.id, st.reference_no, st.source_type, st.source_id, st.status, st.created_at,
                CAST(julianday('now') - julianday(COALESCE(st.dispatched_at, st.created_at)) AS INTEGER) as age_days,
                db.name as dest_name,
                w.name as wh_name,
                sb.name as src_branch_name,
                COUNT(sti.id) as item_cnt,
                COALESCE(SUM(sti.quantity), 0) as total_qty
         FROM stock_transfers st
         JOIN branches db ON db.id = st.destination_branch_id
         LEFT JOIN warehouses w ON st.source_type = 'WAREHOUSE' AND w.id = st.source_id
         LEFT JOIN branches sb ON st.source_type = 'BRANCH' AND sb.id = st.source_id
         LEFT JOIN stock_transfer_items sti ON sti.transfer_id = st.id
         WHERE st.status IN ('REQUESTED', 'APPROVED', 'DISPATCHED')
           AND st.destination_branch_id IN (${placeholders})
         GROUP BY st.id
         ORDER BY st.created_at ASC
         LIMIT 20`
      )
      .all(...visibleIds) as unknown as Array<{
      id: number;
      reference_no: string;
      source_type: string;
      status: string;
      created_at: string;
      age_days: number;
      dest_name: string;
      wh_name: string | null;
      src_branch_name: string | null;
      item_cnt: number;
      total_qty: number;
    }>;
    pendingStockTransfers = stRows.map((r) => ({
      id: r.id,
      referenceNo: r.reference_no,
      sourceLabel:
        r.source_type === 'WAREHOUSE'
          ? r.wh_name ?? 'Central Warehouse'
          : r.src_branch_name ?? 'Branch',
      destinationBranchName: r.dest_name,
      status: r.status,
      itemCount: r.item_cnt,
      totalQty: r.total_qty,
      ageDays: Math.max(0, r.age_days ?? 0),
      createdAt: r.created_at,
    }));
  }

  // Isolation & Integrity checks
  const negInv =
    visibleIds.length > 0
      ? (sqlite
          .prepare(
            `SELECT COUNT(*) as c FROM inventory
             WHERE location_type = 'BRANCH'
               AND location_id IN (${visibleIds.map(() => '?').join(',')})
               AND quantity < 0`
          )
          .get(...visibleIds) as { c: number }).c
      : 0;

  // Global pairing balance check (for OWNER/consolidated) or 0 if single branch
  let transferOutCentavos = 0;
  let transferInCentavos = 0;
  if (user.role === 'OWNER' || user.canViewConsolidated) {
    const pairRow = sqlite
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN entry_type = 'BRANCH_TRANSFER_OUT' THEN amount_centavos ELSE 0 END), 0) as out_c,
           COALESCE(SUM(CASE WHEN entry_type = 'BRANCH_TRANSFER_IN' THEN amount_centavos ELSE 0 END), 0) as in_c
         FROM financial_ledger`
      )
      .get() as { out_c: number; in_c: number };
    transferOutCentavos = pairRow.out_c;
    transferInCentavos = pairRow.in_c;
  }

  const staleDispatched = cards.reduce((acc, c) => acc + c.staleStockTransferCount, 0);
  const activeNoPermit = cards.filter(
    (c) => c.status === 'ACTIVE' && c.validPermitCount === 0
  ).length;

  const isolationChecks = evaluateIsolationChecks({
    negativeInventoryRows: negInv,
    transferOutCentavos,
    transferInCentavos,
    staleDispatchedTransfers: staleDispatched,
    activeBranchesWithoutPermit: activeNoPermit,
    discrepancySessionCount: totalDiscrepancySessions,
    discrepancyAbsTotal: totalDiscrepancyAbs,
  });

  const grossProfit = subtractMoney(totalRevenue, totalRewardCost);
  const netProfit = subtractMoney(grossProfit, totalOpex);

  return {
    range: safeRange,
    dateFrom,
    dateTo,
    todayIso,
    sortBy,
    consolidated: {
      branchCount: cards.length,
      activeBranchCount: cards.filter((c) => c.status === 'ACTIVE').length,
      healthyCount: cards.filter((c) => c.health.grade === 'HEALTHY').length,
      watchCount: cards.filter((c) => c.health.grade === 'WATCH').length,
      atRiskCount: cards.filter((c) => c.health.grade === 'AT_RISK').length,
      plays: totalPlays,
      revenue: totalRevenue,
      refunds: totalRefunds,
      rewardCost: totalRewardCost,
      operatingExpenses: totalOpex,
      grossProfit,
      netProfit,
      netMarginPct: computeMarginPercent(netProfit, totalRevenue),
      stockValue: totalStockValue,
      totalUnits,
      discrepancyAbsTotal: totalDiscrepancyAbs,
      fundTransfersVolume,
    },
    branches: ranked,
    recentFundTransfers,
    pendingStockTransfers,
    isolationChecks,
  };
}

export function registerBranchIntelligenceRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);

  app.get(
    '/api/branches/intelligence',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const range = typeof req.query.range === 'string' ? req.query.range.trim() : '30d';
        const rawSort = typeof req.query.sortBy === 'string' ? req.query.sortBy.trim() : 'netProfit';
        const sortBy: BranchRankMetric = ALLOWED_SORT.has(rawSort as BranchRankMetric)
          ? (rawSort as BranchRankMetric)
          : 'netProfit';

        const payload = buildBranchIntelligencePayload(sqlite, req, range, sortBy);
        return res.json(payload);
      } catch (err) {
        const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
        return res.status(status).json({ error: (err as Error).message });
      }
    }
  );

  app.get(
    '/api/branches/intelligence/export.csv',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const range = typeof req.query.range === 'string' ? req.query.range.trim() : '30d';
        const rawSort = typeof req.query.sortBy === 'string' ? req.query.sortBy.trim() : 'netProfit';
        const sortBy: BranchRankMetric = ALLOWED_SORT.has(rawSort as BranchRankMetric)
          ? (rawSort as BranchRankMetric)
          : 'netProfit';

        const payload = buildBranchIntelligencePayload(sqlite, req, range, sortBy);
        const csv = buildCsvReport(
          [
            'Code',
            'Branch',
            'Status',
            'Health Score',
            'Health Grade',
            'Plays',
            'Revenue (PHP)',
            'Revenue Share %',
            'Reward Cost (PHP)',
            'Operating Expenses (PHP)',
            'Gross Profit (PHP)',
            'Net Profit (PHP)',
            'Net Margin %',
            'Payout Ratio %',
            'Cash Discrepancy Abs (PHP)',
            'Stock Units',
            'Stock Value (PHP)',
            'Low Stock SKUs',
            'Out of Stock SKUs',
            'Valid Permits',
            'Overdue Tasks',
            'Fund Transfers In (PHP)',
            'Fund Transfers Out (PHP)',
            'Flags',
          ],
          payload.branches.map((b) => [
            b.code,
            b.name,
            b.status,
            b.health.score,
            b.health.grade,
            b.plays,
            b.revenue.toFixed(2),
            b.revenueSharePct.toFixed(1),
            b.rewardCost.toFixed(2),
            b.operatingExpenses.toFixed(2),
            b.grossProfit.toFixed(2),
            b.netProfit.toFixed(2),
            b.netMarginPct.toFixed(1),
            b.payoutRatioPct.toFixed(1),
            b.discrepancyAbsTotal.toFixed(2),
            b.totalUnits,
            b.stockValue.toFixed(2),
            b.lowStockCount,
            b.outOfStockCount,
            b.validPermitCount,
            b.overdueTaskCount,
            b.fundTransfersIn.toFixed(2),
            b.fundTransfersOut.toFixed(2),
            b.health.flags.join('; '),
          ])
        );

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="roletang-swerte-branch-intelligence-${payload.range}.csv"`
        );
        return res.send(csv);
      } catch (err) {
        const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
        return res.status(status).json({ error: (err as Error).message });
      }
    }
  );
}
