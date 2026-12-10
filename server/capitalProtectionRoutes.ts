import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import { z } from 'zod';
import {
  computeCapitalProtectionReport,
  computeCostIntelligenceRollup,
} from '../src/shared/capitalProtection.ts';
import {
  fromCentavos,
  resolveDateRangeBounds,
  toCentavos,
} from '../src/shared/financeHelpers.ts';
import {
  computeScratchFinancialProjection,
  generateScratchConfigProposals,
  type ScratchCategory,
  type ScratchPrizeInput,
} from '../src/shared/scratchHelpers.ts';
import type {
  CapitalProtectionReport,
  ExpenseAllocationScope,
  ExpenseType,
  ProductCostHistoryRecord,
  ScratchConfigProposalRecord,
} from '../src/shared/types.ts';
import { runInTransaction, type AppDatabase } from './db.ts';
import {
  assertBranchAccess,
  createAuthMiddleware,
  requireRole,
  writeAuditLog,
  type AuthedRequest,
} from './security.ts';

function handleRouteError(res: Response, err: unknown): void {
  const e = err as Error & { statusCode?: number };
  if (e?.statusCode && e.statusCode >= 400 && e.statusCode < 600) {
    res.status(e.statusCode).json({ error: e.message });
    return;
  }
  res.status(400).json({ error: e?.message || 'Unable to process capital protection request.' });
}

function getSystemSettingNumber(sqlite: DatabaseSync, key: string, fallback: number): number {
  const row = sqlite.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  const parsed = Number(row?.value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function loadRecentCostHistory(
  sqlite: DatabaseSync,
  productId?: number
): ProductCostHistoryRecord[] {
  const sql = productId
    ? `SELECT h.*, p.name as product_name, p.sku, p.category, u.full_name as recorded_by_name
       FROM product_cost_history h
       JOIN products p ON p.id = h.product_id
       LEFT JOIN users u ON u.id = h.recorded_by_user_id
       WHERE h.product_id = ?
       ORDER BY h.purchase_date DESC, h.id DESC
       LIMIT 60`
    : `SELECT h.*, p.name as product_name, p.sku, p.category, u.full_name as recorded_by_name
       FROM product_cost_history h
       JOIN products p ON p.id = h.product_id
       LEFT JOIN users u ON u.id = h.recorded_by_user_id
       ORDER BY h.id DESC
       LIMIT 50`;

  const rows = (productId
    ? sqlite.prepare(sql).all(productId)
    : sqlite.prepare(sql).all()) as Record<string, unknown>[];

  // Calculate deltas by comparing chronologically against previous entry per product
  const byProd = new Map<number, Record<string, unknown>[]>();
  for (const r of rows) {
    const pid = Number(r.product_id);
    const list = byProd.get(pid) ?? [];
    list.push(r);
    byProd.set(pid, list);
  }

  const prevCostMap = new Map<number, number | null>();
  for (const list of byProd.values()) {
    // list is newest first
    for (let i = 0; i < list.length; i++) {
      const curr = list[i];
      const older = list[i + 1];
      prevCostMap.set(Number(curr.id), older ? Number(older.unit_cost) : null);
    }
  }

  return rows.map((r) => {
    const id = Number(r.id);
    const unitCost = Number(r.unit_cost);
    const prev = prevCostMap.get(id) ?? null;
    const costDelta = prev !== null ? Math.round((unitCost - prev) * 100) / 100 : 0;
    const costDeltaPercent =
      prev !== null && prev > 0 ? Math.round(((unitCost - prev) / prev) * 10000) / 100 : 0;
    return {
      id,
      productId: Number(r.product_id),
      productName: String(r.product_name ?? ''),
      sku: String(r.sku ?? ''),
      category: String(r.category ?? ''),
      supplierName: String(r.supplier_name ?? ''),
      purchaseUnit: String(r.purchase_unit ?? ''),
      purchaseQuantity: Number(r.purchase_quantity ?? 1),
      totalPurchaseCost: Number(r.total_purchase_cost ?? 0),
      unitCost,
      previousUnitCost: prev,
      costDelta,
      costDeltaPercent,
      purchaseDate: String(r.purchase_date ?? ''),
      notes: String(r.notes ?? ''),
      recordedByUserId: r.recorded_by_user_id ? Number(r.recorded_by_user_id) : null,
      recordedByName: r.recorded_by_name ? String(r.recorded_by_name) : null,
      createdAt: String(r.created_at),
    };
  });
}

export function buildCostIntelligenceForScope(
  sqlite: DatabaseSync,
  params: {
    branchId: number | null;
    allowedBranches: number[];
    dateFrom: string;
    dateTo: string;
  }
) {
  const activeBranchRow = sqlite
    .prepare(`SELECT COUNT(*) as cnt FROM branches WHERE status = 'ACTIVE'`)
    .get() as { cnt: number };
  const activeBranchCount = Math.max(1, Number(activeBranchRow?.cnt || 1));

  const dateClauses: string[] = [];
  const expArgs: Array<string | number> = [];
  if (params.dateFrom) {
    dateClauses.push('date(e.created_at) >= ?');
    expArgs.push(params.dateFrom);
  }
  if (params.dateTo) {
    dateClauses.push('date(e.created_at) <= ?');
    expArgs.push(params.dateTo);
  }
  const dateSql = dateClauses.length ? `WHERE ${dateClauses.join(' AND ')}` : '';

  const expRows = sqlite
    .prepare(
      `SELECT e.branch_id, e.category, e.expense_type, e.allocation_scope, e.amount
       FROM expenses e
       ${dateSql}`
    )
    .all(...expArgs) as Array<{
    branch_id: number;
    category: string;
    expense_type: ExpenseType;
    allocation_scope: ExpenseAllocationScope;
    amount: number;
  }>;

  const allowedSet = new Set(params.allowedBranches);
  const scopedExpenses = expRows
    .filter((r) => r.allocation_scope === 'SHARED' || allowedSet.has(Number(r.branch_id)))
    .map((r) => ({
      branchId: Number(r.branch_id),
      category: String(r.category),
      expenseType: (r.expense_type || 'VARIABLE') as ExpenseType,
      allocationScope: (r.allocation_scope || 'BRANCH') as ExpenseAllocationScope,
      amountCentavos: toCentavos(Number(r.amount || 0)),
    }));

  // Inventory Asset Valuation (branch-scoped or total)
  let invAssetVal = 0;
  if (params.branchId) {
    const row = sqlite
      .prepare(
        `SELECT COALESCE(SUM(i.quantity * p.unit_cost), 0) as val
         FROM inventory i
         JOIN products p ON p.id = i.product_id
         WHERE i.location_type = 'BRANCH' AND i.location_id = ?`
      )
      .get(params.branchId) as { val: number };
    invAssetVal = Number(row?.val || 0);
  } else {
    const row = sqlite
      .prepare(
        `SELECT COALESCE(SUM(i.quantity * p.unit_cost), 0) as val
         FROM inventory i
         JOIN products p ON p.id = i.product_id`
      )
      .get() as { val: number };
    invAssetVal = Number(row?.val || 0);
  }

  return computeCostIntelligenceRollup({
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    branchId: params.branchId,
    activeBranchCount,
    expenses: scopedExpenses,
    inventoryAssetCentavos: toCentavos(invAssetVal),
    recentCostChanges: loadRecentCostHistory(sqlite).slice(0, 20),
  });
}

export function buildCapitalProtectionReportForScope(
  sqlite: DatabaseSync,
  params: {
    branchId: number | null;
    allowedBranches: number[];
    range?: string;
    dateFrom?: string;
    dateTo?: string;
  }
): CapitalProtectionReport {
  const defaultPeriod =
    (
      sqlite
        .prepare(`SELECT value FROM system_settings WHERE key = 'capital_reporting_period'`)
        .get() as { value: string } | undefined
    )?.value ?? '30d';
  const effectiveRange = (params.range ?? '').trim() || defaultPeriod;
  const rangeBounds = resolveDateRangeBounds(effectiveRange);
  const dateFrom =
    params.dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(params.dateFrom)
      ? params.dateFrom
      : rangeBounds.dateFrom;
  const dateTo =
    params.dateTo && /^\d{4}-\d{2}-\d{2}$/.test(params.dateTo)
      ? params.dateTo
      : rangeBounds.dateTo;

  const periodLabel =
    dateFrom && dateTo ? `${dateFrom} to ${dateTo}` : effectiveRange.toUpperCase() || 'ALL TIME';

  const placeholders =
    params.allowedBranches.length > 0 ? params.allowedBranches.map(() => '?').join(', ') : '-1';
  const branchArgs: number[] = [...params.allowedBranches];

  const targetRoicPercent = getSystemSettingNumber(sqlite, 'target_roic_percent', 40);
  const operatingReserveCentavos = getSystemSettingNumber(
    sqlite,
    'operating_reserve_centavos',
    50000
  );
  const emergencyReserveCentavos = getSystemSettingNumber(
    sqlite,
    'emergency_reserve_centavos',
    50000
  );

  // Capital Movements (Branch-scoped if branchId selected; HQ+branch consolidated otherwise)
  const capWhere = params.branchId
    ? 'WHERE (branch_id = ? OR branch_id IS NULL)'
    : '';
  const capArgs = params.branchId ? [params.branchId] : [];
  const capAgg = sqlite
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN movement_type = 'INITIAL_CAPITAL' AND direction = 'INFLOW' THEN amount ELSE 0 END), 0) as starting_cap,
         COALESCE(SUM(CASE WHEN movement_type IN ('OWNER_INVESTMENT', 'OTHER_MOVEMENT') AND direction = 'INFLOW' THEN amount ELSE 0 END), 0) as additional_inv,
         COALESCE(SUM(CASE WHEN movement_type = 'LOAN_PROCEEDS' AND direction = 'INFLOW' THEN amount ELSE 0 END), 0) as loan_proceeds,
         COALESCE(SUM(CASE WHEN movement_type = 'OWNER_WITHDRAWAL' AND direction = 'OUTFLOW' THEN amount ELSE 0 END), 0) as withdrawals,
         COALESCE(SUM(CASE WHEN movement_type = 'INVENTORY_PURCHASE' AND direction = 'OUTFLOW' THEN amount ELSE 0 END), 0) as inv_purchase_out,
         COALESCE(SUM(CASE WHEN direction = 'INFLOW' THEN amount ELSE -amount END), 0) as net_capital_cash
       FROM capital_movements
       ${capWhere}`
    )
    .get(...capArgs) as Record<string, number>;

  // Period Payments & Refunds
  const payClauses: string[] = [];
  const payArgs: Array<number | string> = [...branchArgs];
  if (dateFrom) {
    payClauses.push('date(created_at) >= ?');
    payArgs.push(dateFrom);
  }
  if (dateTo) {
    payClauses.push('date(created_at) <= ?');
    payArgs.push(dateTo);
  }
  const payDateSql = payClauses.length ? ` AND ${payClauses.join(' AND ')}` : '';

  const payAgg = sqlite
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN amount ELSE 0 END), 0) as completed_rev,
         COALESCE(SUM(CASE WHEN status = 'REFUNDED' THEN amount ELSE 0 END), 0) as refunded_amt
       FROM payments
       WHERE branch_id IN (${placeholders})${payDateSql}`
    )
    .get(...payArgs) as { completed_rev: number; refunded_amt: number };

  // Lifetime Cash Balance = Net Capital Cash + All Completed Payments - All Expenses
  const lifetimePay = sqlite
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN amount ELSE 0 END), 0) as lifetime_rev
       FROM payments
       WHERE branch_id IN (${placeholders})`
    )
    .get(...branchArgs) as { lifetime_rev: number };

  const lifetimeExp = sqlite
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as lifetime_exp
       FROM expenses
       WHERE branch_id IN (${placeholders})`
    )
    .get(...branchArgs) as { lifetime_exp: number };

  const cashBalanceCentavos =
    toCentavos(Number(capAgg.net_capital_cash || 0)) +
    toCentavos(Number(lifetimePay.lifetime_rev || 0)) -
    toCentavos(Number(lifetimeExp.lifetime_exp || 0));

  // Period Reward Costs (Legacy wheel + Scratch plays + Santa Bonus spins, excluding refunded/cancelled)
  const prizeDateClauses: string[] = [];
  const prizeArgs: Array<number | string> = [...branchArgs];
  if (dateFrom) {
    prizeDateClauses.push('date(p.created_at) >= ?');
    prizeArgs.push(dateFrom);
  }
  if (dateTo) {
    prizeDateClauses.push('date(p.created_at) <= ?');
    prizeArgs.push(dateTo);
  }
  const prizeDateSql = prizeDateClauses.length ? ` AND ${prizeDateClauses.join(' AND ')}` : '';

  const wheelCostRow = sqlite
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN COALESCE(r.status, 'REDEEMED') != 'CANCELLED' THEN go.prize_cost_snapshot ELSE 0 END), 0) as cost
       FROM game_outcomes go
       JOIN game_sessions gs ON gs.id = go.game_session_id
       JOIN payments p ON p.id = gs.payment_id
       LEFT JOIN redemptions r ON r.game_session_id = gs.id
       WHERE gs.branch_id IN (${placeholders}) AND p.status = 'COMPLETED'${prizeDateSql}`
    )
    .get(...prizeArgs) as { cost: number };

  const scratchCostRow = sqlite
    .prepare(
      `SELECT COALESCE(SUM(sp.reward_total_cost_centavos), 0) as cost_centavos
       FROM scratch_plays sp
       JOIN payments p ON p.id = sp.payment_id
       WHERE sp.branch_id IN (${placeholders})
         AND p.status = 'COMPLETED'
         AND sp.status IN ('PAID', 'REVEALED', 'CLAIMED')
         AND COALESCE(sp.outcome_type, '') != 'SANTA_BONUS'${prizeDateSql}`
    )
    .get(...prizeArgs) as { cost_centavos: number };

  const santaDateClauses: string[] = [];
  const santaArgs: Array<number | string> = [...branchArgs];
  if (dateFrom) {
    santaDateClauses.push('date(ss.spun_at) >= ?');
    santaArgs.push(dateFrom);
  }
  if (dateTo) {
    santaDateClauses.push('date(ss.spun_at) <= ?');
    santaArgs.push(dateTo);
  }
  const santaDateSql = santaDateClauses.length ? ` AND ${santaDateClauses.join(' AND ')}` : '';

  const santaCostRow = sqlite
    .prepare(
      `SELECT COALESCE(SUM(ss.unit_cost_centavos), 0) as cost_centavos
       FROM scratch_santa_spins ss
       JOIN scratch_plays sp ON sp.id = ss.scratch_play_id
       WHERE ss.branch_id IN (${placeholders})
         AND sp.status != 'REFUNDED'${santaDateSql}`
    )
    .get(...santaArgs) as { cost_centavos: number };

  const totalPeriodRewardCostCentavos =
    toCentavos(Number(wheelCostRow.cost || 0)) +
    Math.round(Number(scratchCostRow.cost_centavos || 0)) +
    Math.round(Number(santaCostRow.cost_centavos || 0));

  // Pending Reward Commitments across active unredeemed Scratch plays & Santa spins & Legacy redemptions
  const pendingWheel = sqlite
    .prepare(
      `SELECT COALESCE(SUM(go.prize_cost_snapshot), 0) as cost
       FROM redemptions r
       JOIN game_outcomes go ON go.game_session_id = r.game_session_id
       WHERE r.branch_id IN (${placeholders}) AND r.status = 'PENDING'`
    )
    .get(...branchArgs) as { cost: number };

  const pendingScratch = sqlite
    .prepare(
      `SELECT COALESCE(SUM(reward_total_cost_centavos), 0) as cost_centavos
       FROM scratch_plays
       WHERE branch_id IN (${placeholders}) AND status IN ('PAID', 'REVEALED')`
    )
    .get(...branchArgs) as { cost_centavos: number };

  const pendingSanta = sqlite
    .prepare(
      `SELECT COALESCE(SUM(unit_cost_centavos), 0) as cost_centavos
       FROM scratch_santa_spins
       WHERE branch_id IN (${placeholders}) AND status = 'SPUN'`
    )
    .get(...branchArgs) as { cost_centavos: number };

  const rewardCommitmentsCentavos =
    toCentavos(Number(pendingWheel.cost || 0)) +
    Math.round(Number(pendingScratch.cost_centavos || 0)) +
    Math.round(Number(pendingSanta.cost_centavos || 0));

  // Cost Intelligence OpEx allocation
  const costIntel = buildCostIntelligenceForScope(sqlite, {
    branchId: params.branchId,
    allowedBranches: params.allowedBranches,
    dateFrom,
    dateTo,
  });

  // Check active batch forecast for stress testing baseline & low-stock alerts
  const activeBatchRow = sqlite
    .prepare(
      `SELECT projection_json
       FROM scratch_batches
       WHERE branch_id IN (${placeholders}) AND status = 'ACTIVE'
       ORDER BY id DESC LIMIT 1`
    )
    .get(...branchArgs) as { projection_json: string } | undefined;

  let baselineGrossSalesCentavos: number | undefined;
  let baselineMainPrizeCostCentavos: number | undefined;
  let baselineConsolationCostCentavos: number | undefined;
  if (activeBatchRow?.projection_json) {
    try {
      const p = JSON.parse(activeBatchRow.projection_json);
      if (typeof p.expectedGrossSalesCentavos === 'number') {
        baselineGrossSalesCentavos = p.expectedGrossSalesCentavos;
      }
      if (typeof p.mainPrizeLiabilityCentavos === 'number') {
        baselineMainPrizeCostCentavos =
          Number(p.mainPrizeLiabilityCentavos || 0) + Number(p.santaBonusLiabilityCentavos || 0);
      }
      if (typeof p.packageCandyLiabilityCentavos === 'number') {
        baselineConsolationCostCentavos =
          Number(p.packageCandyLiabilityCentavos || 0) +
          Number(p.singleConsolationLiabilityCentavos || 0);
      }
    } catch {
      // Ignore malformed projection JSON
    }
  }

  const lowStockCountRow = sqlite
    .prepare(
      `SELECT COUNT(*) as cnt
       FROM inventory i
       JOIN products p ON p.id = i.product_id
       WHERE i.location_type = 'BRANCH'
         AND i.location_id IN (${placeholders})
         AND p.is_active = 1
         AND (i.quantity - COALESCE(i.reserved_quantity, 0)) < p.minimum_stock_level`
    )
    .get(...branchArgs) as { cnt: number };

  return computeCapitalProtectionReport({
    periodLabel,
    dateFrom,
    dateTo,
    branchId: params.branchId,
    targetRoicPercent,
    startingCapitalCentavos: toCentavos(Number(capAgg.starting_cap || 0)),
    additionalInvestmentsCentavos: toCentavos(Number(capAgg.additional_inv || 0)),
    loanProceedsCentavos: toCentavos(Number(capAgg.loan_proceeds || 0)),
    ownerWithdrawalsCentavos: toCentavos(Number(capAgg.withdrawals || 0)),
    cashBalanceCentavos,
    inventoryAssetsCentavos: toCentavos(costIntel.inventoryAssetValue),
    liabilitiesCentavos: 0,
    operatingReserveCentavos,
    emergencyReserveCentavos,
    rewardCommitmentsCentavos,
    grossRevenueCentavos:
      toCentavos(Number(payAgg.completed_rev || 0)) + toCentavos(Number(payAgg.refunded_amt || 0)),
    refundsTotalCentavos: toCentavos(Number(payAgg.refunded_amt || 0)),
    rewardCostCentavos: totalPeriodRewardCostCentavos,
    operatingExpensesCentavos: toCentavos(costIntel.allocatedOpexTotal),
    baselineGrossSalesCentavos,
    baselineMainPrizeCostCentavos,
    baselineConsolationCostCentavos,
    hasCriticalStockShortage: Number(lowStockCountRow?.cnt || 0) > 0,
  });
}

function hydrateProposalRow(r: Record<string, unknown>): ScratchConfigProposalRecord {
  let proposalObj: Record<string, unknown> = {};
  try {
    proposalObj = JSON.parse(String(r.proposal_json || '{}'));
  } catch {
    proposalObj = {};
  }
  return {
    id: Number(r.id),
    branchId: Number(r.branch_id),
    branchName: r.branch_name ? String(r.branch_name) : undefined,
    gameSetId: Number(r.game_set_id),
    gameSetName: r.game_set_name ? String(r.game_set_name) : undefined,
    batchId: r.batch_id ? Number(r.batch_id) : null,
    status: String(r.status) as ScratchConfigProposalRecord['status'],
    feasible: Number(r.feasible) === 1,
    targetRoicPercent: Number(r.target_roic_percent),
    projectedRoicPercent: Number(r.projected_roic_percent),
    projectedMarginPercent: Number(r.projected_margin_percent),
    investedCapital: fromCentavos(Number(r.invested_capital_centavos || 0)),
    allocatedOpex: fromCentavos(Number(r.allocated_opex_centavos || 0)),
    feasibilityMessage: String(r.feasibility_message || ''),
    proposal: proposalObj,
    adminNotes: String(r.admin_notes || ''),
    createdByUserId: r.created_by_user_id ? Number(r.created_by_user_id) : null,
    reviewedByUserId: r.reviewed_by_user_id ? Number(r.reviewed_by_user_id) : null,
    reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
    createdAt: String(r.created_at),
  };
}

export function registerCapitalProtectionRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);

  app.get(
    '/api/products/:id/cost-history',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const productId = Number(req.params.id);
        if (!Number.isInteger(productId) || productId <= 0) {
          return res.status(400).json({ error: 'Invalid product ID.' });
        }
        const history = loadRecentCostHistory(sqlite, productId);
        res.json({ history });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.get(
    '/api/inventory/cost-intelligence',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (_req: AuthedRequest, res: Response) => {
      try {
        const history = loadRecentCostHistory(sqlite);
        res.json({ history });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.get('/api/finance/cost-intelligence', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const branchId = req.query.branchId ? Number(req.query.branchId) : null;
      if (branchId) assertBranchAccess(user, branchId);

      const allowedBranches =
        user.role === 'OWNER' || user.canViewConsolidated
          ? branchId
            ? [branchId]
            : (sqlite.prepare('SELECT id FROM branches').all() as { id: number }[]).map((b) => b.id)
          : branchId
          ? [branchId]
          : user.branchIds;

      const rawRange = typeof req.query.range === 'string' ? req.query.range.trim() : '';
      const bounds = resolveDateRangeBounds(rawRange);
      const rawFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
      const rawTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
      const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : bounds.dateFrom;
      const dateTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : bounds.dateTo;

      const report = buildCostIntelligenceForScope(sqlite, {
        branchId,
        allowedBranches,
        dateFrom,
        dateTo,
      });

      res.json({ costIntelligence: report });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get(
    '/api/finance/capital-protection',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const branchId = req.query.branchId ? Number(req.query.branchId) : null;
        if (branchId) assertBranchAccess(user, branchId);

        const allowedBranches =
          user.role === 'OWNER' || user.canViewConsolidated
            ? branchId
              ? [branchId]
              : (sqlite.prepare('SELECT id FROM branches').all() as { id: number }[]).map((b) => b.id)
            : branchId
            ? [branchId]
            : user.branchIds;

        const report = buildCapitalProtectionReportForScope(sqlite, {
          branchId,
          allowedBranches,
          range: typeof req.query.range === 'string' ? req.query.range : undefined,
          dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
          dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        });

        res.json({ capitalProtection: report });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.put(
    '/api/finance/capital-reserves',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const schema = z.object({
          targetRoicPercent: z.number().min(5).max(150).optional(),
          operatingReserve: z.number().min(0).max(10000000).optional(),
          emergencyReserve: z.number().min(0).max(10000000).optional(),
          reportingPeriod: z.enum(['today', '7d', '30d', 'month', 'year', 'all']).optional(),
        });
        const data = schema.parse(req.body ?? {});

        runInTransaction(sqlite, () => {
          const upsert = sqlite.prepare(
            `INSERT INTO system_settings (key, value, updated_at)
             VALUES (?, ?, datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
          );
          if (data.targetRoicPercent !== undefined) {
            upsert.run('target_roic_percent', String(data.targetRoicPercent));
          }
          if (data.operatingReserve !== undefined) {
            upsert.run('operating_reserve_centavos', String(toCentavos(data.operatingReserve)));
          }
          if (data.emergencyReserve !== undefined) {
            upsert.run('emergency_reserve_centavos', String(toCentavos(data.emergencyReserve)));
          }
          if (data.reportingPeriod !== undefined) {
            upsert.run('capital_reporting_period', data.reportingPeriod);
          }

          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: null,
            action: 'CAPITAL_RESERVES_UPDATED',
            entityType: 'SYSTEM_SETTINGS',
            details: `Updated Capital Protection parameters (ROIC target=${data.targetRoicPercent ?? 'unchanged'}%, Operating Reserve=₱${data.operatingReserve ?? 'unchanged'}, Emergency Reserve=₱${data.emergencyReserve ?? 'unchanged'})`,
          });
        });

        res.json({ ok: true });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.get(
    '/api/scratch/proposals',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const branchId = req.query.branchId ? Number(req.query.branchId) : null;
        if (branchId) assertBranchAccess(user, branchId);

        const rows = sqlite
          .prepare(
            `SELECT p.*, b.name as branch_name, g.name as game_set_name
             FROM scratch_config_proposals p
             JOIN branches b ON b.id = p.branch_id
             JOIN scratch_game_sets g ON g.id = p.game_set_id
             ORDER BY p.id DESC
             LIMIT 40`
          )
          .all() as Record<string, unknown>[];

        const allowed = new Set(user.branchIds);
        const filtered = rows.filter((r) => {
          const bId = Number(r.branch_id);
          if (branchId && bId !== branchId) return false;
          return user.role === 'OWNER' || user.canViewConsolidated || allowed.has(bId);
        });

        res.json({ proposals: filtered.map(hydrateProposalRow) });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.post(
    '/api/scratch/proposals/generate',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const schema = z.object({
          branchId: z.number().int().positive(),
          gameSetId: z.number().int().positive(),
          investedCapitalOverride: z.number().positive().optional(),
          allocatedOpexOverride: z.number().min(0).optional(),
          targetRoicPercent: z.number().min(5).max(150).default(40),
          expectedPackage3SharePercent: z.number().min(0).max(100).default(80),
          estimatedPaymentFeePercent: z.number().min(0).max(25).default(1),
          santaBonusEnabled: z.boolean().default(true),
        });
        const data = schema.parse(req.body ?? {});
        assertBranchAccess(req.authUser!, data.branchId);

        const setRow = sqlite
          .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
          .get(data.gameSetId) as Record<string, unknown> | undefined;
        if (!setRow) {
          return res.status(404).json({ error: 'Scratch Game Set not found.' });
        }

        // Pull branch protection inputs automatically when not overridden
        const capReport = buildCapitalProtectionReportForScope(sqlite, {
          branchId: data.branchId,
          allowedBranches: [data.branchId],
          range: '30d',
        });

        const investedCapitalCentavos =
          data.investedCapitalOverride !== undefined
            ? toCentavos(data.investedCapitalOverride)
            : Math.max(100000, toCentavos(capReport.totalInvestedCapital));

        const allocatedOpexCentavos =
          data.allocatedOpexOverride !== undefined
            ? toCentavos(data.allocatedOpexOverride)
            : toCentavos(capReport.operatingExpenses);

        // Fetch in-stock branch inventory items
        const invRows = sqlite
          .prepare(
            `SELECT p.id as product_id, p.name, p.unit_cost, p.category,
                    (i.quantity - COALESCE(i.reserved_quantity, 0)) as available_stock
             FROM inventory i
             JOIN products p ON p.id = i.product_id
             WHERE i.location_type = 'BRANCH'
               AND i.location_id = ?
               AND p.is_active = 1
               AND (i.quantity - COALESCE(i.reserved_quantity, 0)) > 0
             ORDER BY p.unit_cost ASC`
          )
          .all(data.branchId) as Array<{
          product_id: number;
          name: string;
          unit_cost: number;
          category: string;
          available_stock: number;
        }>;

        const candyProdId = setRow.package3_loss_candy_product_id
          ? Number(setRow.package3_loss_candy_product_id)
          : null;
        const candyRow = candyProdId
          ? invRows.find((r) => r.product_id === candyProdId)
          : invRows.find((r) => r.category.toLowerCase().includes('consolation'));

        const candyUnitCostCentavos = candyRow ? toCentavos(candyRow.unit_cost) : 35;
        const candyAvailableStock = candyRow ? candyRow.available_stock : 0;

        const candidates = invRows
          .filter((r) => !candyRow || r.product_id !== candyRow.product_id)
          .map((r) => ({
            productId: r.product_id,
            name: r.name,
            unitCost: r.unit_cost,
            availableStock: r.available_stock,
          }));

        const generated = generateScratchConfigProposals({
          category: String(setRow.category) as ScratchCategory,
          legalVerified: Number(setRow.legal_verified) === 1,
          investedCapitalCentavos,
          allocatedOpexCentavos,
          targetRoicPercent: data.targetRoicPercent,
          maxRewardBudgetPercent: Number(setRow.max_reward_budget_percent || 60),
          estimatedPaymentFeePercent: data.estimatedPaymentFeePercent,
          expectedPackage3SharePercent: data.expectedPackage3SharePercent,
          candyUnitCostCentavos,
          candyAvailableStock,
          package3LossCandyQty: Number(setRow.package3_loss_candy_qty ?? 3),
          singleConsolationEnabled: Number(setRow.single_consolation_enabled) === 1,
          santaBonusEnabled: data.santaBonusEnabled,
          candidates,
        });

        const selected = generated.selectedOption;
        const insertedId = runInTransaction(sqlite, () => {
          const id = Number(
            sqlite
              .prepare(
                `INSERT INTO scratch_config_proposals (
                   branch_id, game_set_id, status, feasible, target_roic_percent,
                   projected_roic_percent, projected_margin_percent,
                   invested_capital_centavos, allocated_opex_centavos,
                   feasibility_message, proposal_json, created_by_user_id
                 )
                 VALUES (?, ?, 'PENDING_REVIEW', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .run(
                data.branchId,
                data.gameSetId,
                generated.feasible ? 1 : 0,
                generated.targetRoicPercent,
                selected?.projectedRoicPercent ?? 0,
                selected?.projectedNetMarginPercent ?? 0,
                investedCapitalCentavos,
                allocatedOpexCentavos,
                generated.feasibilityMessage,
                JSON.stringify(generated),
                req.authUser!.id
              ).lastInsertRowid
          );

          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: data.branchId,
            action: 'SCRATCH_PROPOSAL_GENERATED',
            entityType: 'SCRATCH_PROPOSAL',
            entityId: id,
            details: `Generated Scratch Auto-Config proposal #${id}: ${generated.feasibilityMessage}`,
          });

          return id;
        });

        const row = sqlite
          .prepare(
            `SELECT p.*, b.name as branch_name, g.name as game_set_name
             FROM scratch_config_proposals p
             JOIN branches b ON b.id = p.branch_id
             JOIN scratch_game_sets g ON g.id = p.game_set_id
             WHERE p.id = ?`
          )
          .get(insertedId) as Record<string, unknown>;

        res.status(201).json({
          proposal: hydrateProposalRow(row),
          generated,
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.post(
    '/api/scratch/proposals/:id/approve',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const proposalId = Number(req.params.id);
        if (!Number.isInteger(proposalId) || proposalId <= 0) {
          return res.status(400).json({ error: 'Invalid proposal ID.' });
        }
        const schema = z.object({
          optionCode: z.string().optional(),
          batchName: z.string().min(2).max(120).optional(),
          adminNotes: z.string().max(400).default(''),
          createDraftBatch: z.boolean().default(true),
          editedOverrides: z
            .object({
              totalCircles: z.number().int().min(3).max(1000).optional(),
              santaTriggerCount: z.number().int().min(0).max(200).optional(),
            })
            .optional(),
        });
        const data = schema.parse(req.body ?? {});

        const existing = sqlite
          .prepare('SELECT * FROM scratch_config_proposals WHERE id = ?')
          .get(proposalId) as Record<string, unknown> | undefined;
        if (!existing) {
          return res.status(404).json({ error: 'Configuration proposal not found.' });
        }
        if (String(existing.status) === 'REJECTED') {
          return res.status(400).json({ error: 'Rejected proposals cannot be approved.' });
        }
        if (
          String(existing.status) === 'APPROVED' ||
          String(existing.status) === 'EDITED_APPROVED'
        ) {
          return res.status(409).json({ error: 'This proposal has already been approved.' });
        }

        const parsed = JSON.parse(String(existing.proposal_json || '{}')) as {
          options?: Array<{
            optionCode: string;
            label: string;
            totalCircles: number;
            santaTriggerCount: number;
            recommendedPrizes: Array<{
              productId: number;
              name: string;
              unitCostCentavos: number;
              recommendedQuantity: number;
              colorHex: string;
            }>;
            santaWheelPrizes: Array<{
              productId: number;
              name: string;
              unitCostCentavos: number;
              totalQuantity: number;
              colorHex: string;
              weight: number;
            }>;
          }>;
        };

        const chosen =
          (data.optionCode
            ? parsed.options?.find((o) => o.optionCode === data.optionCode)
            : parsed.options?.[0]) ?? parsed.options?.[0];

        if (!chosen) {
          return res.status(400).json({ error: 'No candidate configuration found inside proposal.' });
        }

        const gameSetId = Number(existing.game_set_id);
        const branchId = Number(existing.branch_id);
        const setRow = sqlite
          .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
          .get(gameSetId) as Record<string, unknown>;

        const totalCircles = data.editedOverrides?.totalCircles ?? chosen.totalCircles;
        const santaTriggerCount = data.editedOverrides?.santaTriggerCount ?? chosen.santaTriggerCount;
        const isEdited = Boolean(
          data.editedOverrides?.totalCircles !== undefined ||
            data.editedOverrides?.santaTriggerCount !== undefined
        );

        const result = runInTransaction(sqlite, () => {
          let createdBatchId: number | null = existing.batch_id ? Number(existing.batch_id) : null;

          if (data.createDraftBatch && !createdBatchId) {
            const batchCode = `SCR-AUTO-${Date.now().toString(36).toUpperCase()}-${crypto
              .randomBytes(2)
              .toString('hex')
              .toUpperCase()}`;
            const batchName = data.batchName?.trim() || `${chosen.label}`;

            const prizeInputs: ScratchPrizeInput[] = [
              ...(chosen.recommendedPrizes ?? []).map((p) => ({
                productId: p.productId,
                name: p.name,
                poolType: 'MAIN' as const,
                unitCostCentavos: p.unitCostCentavos,
                totalQuantity: p.recommendedQuantity,
              })),
              ...(chosen.santaWheelPrizes ?? []).map((sp) => ({
                productId: sp.productId,
                name: sp.name,
                poolType: 'SANTA_WHEEL' as const,
                unitCostCentavos: sp.unitCostCentavos,
                totalQuantity: sp.totalQuantity,
                weight: sp.weight,
              })),
            ];

            const projection = computeScratchFinancialProjection({
              totalCircles,
              singlePlayEnabled: Number(setRow.single_play_enabled) === 1,
              singlePriceCentavos: Number(setRow.single_price_centavos || 100),
              package3Enabled: Number(setRow.package3_enabled) === 1,
              package3PriceCentavos: Number(setRow.package3_price_centavos || 500),
              expectedPackage3SharePercent: 80,
              package3LossCandyQty: Number(setRow.package3_loss_candy_qty ?? 3),
              candyUnitCostCentavos: 35,
              singleConsolationEnabled: Number(setRow.single_consolation_enabled) === 1,
              singleConsolationQty: Number(setRow.single_consolation_qty ?? 1),
              singleConsolationUnitCostCentavos: 35,
              santaBonusEnabled: santaTriggerCount > 0,
              santaTriggerCount,
              prizes: prizeInputs,
              targetProfitPercent: Number(setRow.target_profit_percent || 40),
              maxRewardBudgetPercent: Number(setRow.max_reward_budget_percent || 60),
              estimatedOperatingExpensesCentavos: Number(existing.allocated_opex_centavos || 0),
              estimatedPaymentFeePercent: 1,
              category: String(setRow.category) as ScratchCategory,
              legalVerified: Number(setRow.legal_verified) === 1,
            });

            createdBatchId = Number(
              sqlite
                .prepare(
                  `INSERT INTO scratch_batches (
                     game_set_id, branch_id, batch_code, name, config_version,
                     total_circles, status, assignment_mode, expected_package3_share_percent,
                     estimated_operating_expenses_centavos, estimated_payment_fee_percent,
                     santa_bonus_enabled, santa_trigger_count, published_rules_text,
                     projection_json, probabilities_json,
                     created_by_user_id, approved_by_user_id, approved_at
                   )
                   VALUES (?, ?, ?, ?, 1, ?, 'APPROVED', 'PACKAGE_BASED', 80, ?, 1, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
                )
                .run(
                  gameSetId,
                  branchId,
                  batchCode,
                  batchName,
                  totalCircles,
                  Number(existing.allocated_opex_centavos || 0),
                  santaTriggerCount > 0 ? 1 : 0,
                  santaTriggerCount,
                  `Pick 1 circle (₱${fromCentavos(Number(setRow.single_price_centavos || 100)).toFixed(0)}) or 3 circles (₱${fromCentavos(Number(setRow.package3_price_centavos || 500)).toFixed(0)} package — max 1 win, ${Number(setRow.package3_loss_candy_qty ?? 3)} candies on loss). Reveal Santa to unlock 1 Bonus Wheel spin!`,
                  JSON.stringify(projection),
                  JSON.stringify(projection.probabilities),
                  req.authUser!.id,
                  req.authUser!.id
                ).lastInsertRowid
            );

            const insertPrize = sqlite.prepare(
              `INSERT INTO scratch_batch_prizes (
                 batch_id, pool_type, product_id, name, color_hex,
                 unit_cost_centavos, total_quantity, remaining_quantity, weight, sort_order
               )
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            );
            let order = 1;
            for (const rp of chosen.recommendedPrizes ?? []) {
              insertPrize.run(
                createdBatchId,
                'MAIN',
                rp.productId,
                rp.name,
                rp.colorHex,
                rp.unitCostCentavos,
                rp.recommendedQuantity,
                rp.recommendedQuantity,
                1,
                order++
              );
            }
            for (const sp of chosen.santaWheelPrizes ?? []) {
              insertPrize.run(
                createdBatchId,
                'SANTA_WHEEL',
                sp.productId,
                sp.name,
                sp.colorHex,
                sp.unitCostCentavos,
                sp.totalQuantity,
                sp.totalQuantity,
                sp.weight,
                order++
              );
            }

            const circleStmt = sqlite.prepare(
              `INSERT INTO scratch_circles (batch_id, circle_number, status) VALUES (?, ?, 'AVAILABLE')`
            );
            for (let n = 1; n <= totalCircles; n++) {
              circleStmt.run(createdBatchId, n);
            }
          }

          sqlite
            .prepare(
              `UPDATE scratch_config_proposals
               SET status = ?,
                   batch_id = COALESCE(?, batch_id),
                   admin_notes = ?,
                   reviewed_by_user_id = ?,
                   reviewed_at = datetime('now')
               WHERE id = ?`
            )
            .run(
              isEdited ? 'EDITED_APPROVED' : 'APPROVED',
              createdBatchId,
              data.adminNotes.trim(),
              req.authUser!.id,
              proposalId
            );

          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId,
            action: 'SCRATCH_PROPOSAL_APPROVED',
            entityType: 'SCRATCH_PROPOSAL',
            entityId: proposalId,
            details: `Super Admin approved proposal #${proposalId}${createdBatchId ? ` and generated APPROVED batch #${createdBatchId}` : ''}`,
          });

          return { createdBatchId };
        });

        res.json({ ok: true, batchId: result.createdBatchId });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.post(
    '/api/scratch/proposals/:id/reject',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const proposalId = Number(req.params.id);
        if (!Number.isInteger(proposalId) || proposalId <= 0) {
          return res.status(400).json({ error: 'Invalid proposal ID.' });
        }
        const schema = z.object({
          adminNotes: z.string().min(2).max(400),
        });
        const data = schema.parse(req.body ?? {});
        const existing = sqlite
          .prepare('SELECT id, branch_id FROM scratch_config_proposals WHERE id = ?')
          .get(proposalId) as { id: number; branch_id: number } | undefined;
        if (!existing) {
          return res.status(404).json({ error: 'Proposal not found.' });
        }

        runInTransaction(sqlite, () => {
          sqlite
            .prepare(
              `UPDATE scratch_config_proposals
               SET status = 'REJECTED',
                   admin_notes = ?,
                   reviewed_by_user_id = ?,
                   reviewed_at = datetime('now')
               WHERE id = ?`
            )
            .run(data.adminNotes.trim(), req.authUser!.id, proposalId);

          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: existing.branch_id,
            action: 'SCRATCH_PROPOSAL_REJECTED',
            entityType: 'SCRATCH_PROPOSAL',
            entityId: proposalId,
            details: `Super Admin rejected proposal #${proposalId}: ${data.adminNotes.trim()}`,
          });
        });

        res.json({ ok: true });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );
}
