import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import { z, ZodError } from 'zod';
import { runInTransaction, type AppDatabase } from './db.ts';
import { broadcastAppEvent } from './events.ts';
import { runCalendarReminderScan } from './calendarRoutes.ts';
import {
  assertBranchAccess,
  createAuthMiddleware,
  requireRole,
  userCanAccessBranch,
  writeAuditLog,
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
  DEFAULT_BUSINESS_TIMEZONE,
  getTodayIsoInTimezone,
} from '../src/shared/calendarHelpers.ts';

export type SnapshotReportType =
  | 'DAILY_EXECUTIVE'
  | 'WEEKLY_PNL'
  | 'MONTHLY_PNL'
  | 'INVENTORY_HEALTH'
  | 'BRANCH_COMPARISON';

const SNAPSHOT_TYPES: [SnapshotReportType, ...SnapshotReportType[]] = [
  'DAILY_EXECUTIVE',
  'WEEKLY_PNL',
  'MONTHLY_PNL',
  'INVENTORY_HEALTH',
  'BRANCH_COMPARISON',
];

const createSnapshotSchema = z.object({
  reportType: z.enum(SNAPSHOT_TYPES),
  branchId: z.number().int().positive().nullable().optional().default(null),
  snapshotKey: z.string().trim().min(3).max(140).optional(),
  triggerSource: z.enum(['MANUAL', 'SCHEDULED']).optional().default('MANUAL'),
});

const bulkReadSchema = z.object({
  ids: z.array(z.number().int().positive()).max(200).optional(),
  category: z.string().trim().max(64).optional(),
  severity: z.enum(['INFO', 'WARNING', 'CRITICAL']).optional(),
  branchId: z.number().int().positive().optional(),
});

function insertDedupAlert(
  sqlite: DatabaseSync,
  params: {
    branchId: number | null;
    severity: 'INFO' | 'WARNING' | 'CRITICAL';
    category: string;
    dedupKey: string;
    title: string;
    message: string;
  }
): boolean {
  const existing = sqlite
    .prepare(
      `SELECT id FROM notifications
       WHERE dedup_key = ?
         AND created_at >= datetime('now', '-24 hours')
       LIMIT 1`
    )
    .get(params.dedupKey) as { id: number } | undefined;
  if (existing) return false;

  sqlite
    .prepare(
      `INSERT INTO notifications (branch_id, severity, category, dedup_key, title, message)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.branchId,
      params.severity,
      params.category,
      params.dedupKey,
      params.title,
      params.message
    );
  return true;
}

/**
 * Unified, deduplicated alert scan spanning failed automation jobs, calendar deadlines,
 * expiring/expired permits, and recent closed cash drawer discrepancies.
 */
export function runUnifiedAlertScan(
  sqlite: DatabaseSync,
  opts: { isOwner: boolean; branchIds: number[] | null }
): {
  failedAutomationAlerts: number;
  calendarAlerts: number;
  permitAlerts: number;
  cashVarianceAlerts: number;
  totalCreated: number;
} {
  const todayIso = getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE);
  let failedAutomationAlerts = 0;
  let permitAlerts = 0;
  let cashVarianceAlerts = 0;

  // 1. Calendar upcoming & overdue deadlines (reusing Module 5 logic)
  const calRes = runCalendarReminderScan(sqlite, {
    branchIds: opts.isOwner ? null : opts.branchIds,
  });
  const calendarAlerts = calRes.remindersSent;

  runInTransaction(sqlite, () => {
    // 2. Failed automation jobs in last 24h (OWNER global scope only)
    if (opts.isOwner) {
      const failedJobs = sqlite
        .prepare(
          `SELECT aj.id, aj.last_error, aj.attempts, ar.name as rule_name, ar.branch_id
           FROM automation_jobs aj
           JOIN automation_rules ar ON ar.id = aj.rule_id
           WHERE aj.status = 'FAILED'
             AND aj.finished_at >= datetime('now', '-24 hours')`
        )
        .all() as unknown as Array<{
        id: number;
        last_error: string | null;
        attempts: number;
        rule_name: string;
        branch_id: number | null;
      }>;

      for (const j of failedJobs) {
        if (
          insertDedupAlert(sqlite, {
            branchId: j.branch_id,
            severity: 'CRITICAL',
            category: 'AUTOMATION',
            dedupKey: `alert-auto-fail-${j.id}-${todayIso}`,
            title: `Automation Job Failed: ${j.rule_name}`,
            message: `Job #${j.id} failed after ${j.attempts} attempt(s). ${j.last_error ?? 'Inspect Automation Engine logs.'}`,
          })
        ) {
          failedAutomationAlerts += 1;
        }
      }
    }

    // 3. Permit renewals expiring within 30 days or already expired
    const scopedBranches = opts.isOwner ? null : opts.branchIds ?? [];
    if (scopedBranches === null || scopedBranches.length > 0) {
      const pFilter =
        scopedBranches === null
          ? ''
          : ` AND la.branch_id IN (${scopedBranches.map(() => '?').join(',')})`;
      const permits = sqlite
        .prepare(
          `SELECT la.id, la.branch_id, la.title, la.reference_number, la.valid_until,
                  b.name as branch_name
           FROM legal_authorizations la
           LEFT JOIN branches b ON b.id = la.branch_id
           WHERE la.status = 'VERIFIED'
             AND date(la.valid_until) <= date(?, '+30 days')${pFilter}`
        )
        .all(todayIso, ...(scopedBranches ?? [])) as unknown as Array<{
        id: number;
        branch_id: number | null;
        title: string;
        reference_number: string;
        valid_until: string;
        branch_name: string | null;
      }>;

      for (const p of permits) {
        const isExpired = String(p.valid_until).slice(0, 10) < todayIso;
        if (
          insertDedupAlert(sqlite, {
            branchId: p.branch_id,
            severity: isExpired ? 'CRITICAL' : 'WARNING',
            category: 'PERMIT',
            dedupKey: `alert-permit-${p.id}-${todayIso}`,
            title: isExpired ? `Expired Permit: ${p.title}` : `Permit Expiring Soon: ${p.title}`,
            message: `${p.branch_name ?? 'Global'} permit (${p.reference_number}) ${
              isExpired ? 'expired on' : 'expires on'
            } ${String(p.valid_until).slice(0, 10)}.`,
          })
        ) {
          permitAlerts += 1;
        }
      }

      // 4. Closed cash drawer variances in last 7 days
      const cFilter =
        scopedBranches === null
          ? ''
          : ` AND cs.branch_id IN (${scopedBranches.map(() => '?').join(',')})`;
      const variances = sqlite
        .prepare(
          `SELECT cs.id, cs.branch_id, cs.discrepancy_amount, cs.closed_at, b.name as branch_name
           FROM cash_sessions cs
           JOIN branches b ON b.id = cs.branch_id
           WHERE cs.status = 'CLOSED'
             AND ABS(COALESCE(cs.discrepancy_amount, 0)) > 0.009
             AND cs.closed_at >= datetime('now', '-7 days')${cFilter}`
        )
        .all(...(scopedBranches ?? [])) as unknown as Array<{
        id: number;
        branch_id: number;
        discrepancy_amount: number;
        closed_at: string;
        branch_name: string;
      }>;

      for (const v of variances) {
        const abs = Math.abs(roundMoney(v.discrepancy_amount));
        if (
          insertDedupAlert(sqlite, {
            branchId: v.branch_id,
            severity: abs >= 100 ? 'CRITICAL' : 'WARNING',
            category: 'CASH_VARIANCE',
            dedupKey: `alert-cash-var-${v.id}`,
            title: `Cash Drawer Variance (${v.branch_name})`,
            message: `Session #${v.id} closed with ${v.discrepancy_amount < 0 ? 'shortage' : 'overage'} of ₱${abs.toFixed(2)}.`,
          })
        ) {
          cashVarianceAlerts += 1;
        }
      }
    }
  });

  return {
    failedAutomationAlerts,
    calendarAlerts,
    permitAlerts,
    cashVarianceAlerts,
    totalCreated: failedAutomationAlerts + calendarAlerts + permitAlerts + cashVarianceAlerts,
  };
}

function rangeForSnapshotType(reportType: SnapshotReportType): {
  rangeKey: string;
  label: string;
} {
  switch (reportType) {
    case 'DAILY_EXECUTIVE':
      return { rangeKey: 'today', label: 'Daily Executive Snapshot' };
    case 'WEEKLY_PNL':
      return { rangeKey: '7d', label: 'Weekly P&L Snapshot (7D)' };
    case 'MONTHLY_PNL':
      return { rangeKey: 'month', label: 'Monthly P&L Snapshot' };
    case 'INVENTORY_HEALTH':
      return { rangeKey: 'all', label: 'Inventory Health Snapshot' };
    case 'BRANCH_COMPARISON':
      return { rangeKey: '30d', label: 'Branch Comparison Snapshot (30D)' };
  }
}

export function generateAndSaveReportSnapshot(
  sqlite: DatabaseSync,
  params: {
    reportType: SnapshotReportType;
    branchId: number | null;
    allowedBranchIds: number[] | null;
    snapshotKey?: string;
    triggerSource: 'MANUAL' | 'SCHEDULED';
    userId: number | null;
  }
): {
  id: number;
  reportType: SnapshotReportType;
  periodLabel: string;
  dateFrom: string;
  dateTo: string;
  branchId: number | null;
  triggerSource: 'MANUAL' | 'SCHEDULED';
  rowCount: number;
  summary: Record<string, number | string>;
  createdAt: string;
} {
  const { rangeKey, label } = rangeForSnapshotType(params.reportType);
  const bounds = resolveDateRangeBounds(rangeKey);
  const todayIso = getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE);
  const dateFrom = bounds.dateFrom || todayIso;
  const dateTo = bounds.dateTo || todayIso;

  let targetBranches: Array<{ id: number; code: string; name: string; status: string }> = [];
  if (params.branchId !== null) {
    targetBranches = sqlite
      .prepare(`SELECT id, code, name, status FROM branches WHERE id = ?`)
      .all(params.branchId) as unknown as typeof targetBranches;
  } else if (params.allowedBranchIds === null) {
    targetBranches = sqlite
      .prepare(`SELECT id, code, name, status FROM branches ORDER BY id ASC`)
      .all() as unknown as typeof targetBranches;
  } else if (params.allowedBranchIds.length > 0) {
    targetBranches = sqlite
      .prepare(
        `SELECT id, code, name, status FROM branches WHERE id IN (${params.allowedBranchIds.map(() => '?').join(',')}) ORDER BY id ASC`
      )
      .all(...params.allowedBranchIds) as unknown as typeof targetBranches;
  }

  let csvPayload = '';
  let rowCount = 0;
  let summary: Record<string, number | string> = {};

  if (params.reportType === 'INVENTORY_HEALTH') {
    const ids = targetBranches.map((b) => b.id);
    const rows =
      ids.length > 0
        ? (sqlite
            .prepare(
              `SELECT b.name as branch_name, p.sku, p.name as product_name, p.category,
                      i.quantity, p.unit_cost, p.minimum_stock_level, p.expiration_date
               FROM inventory i
               JOIN products p ON p.id = i.product_id
               JOIN branches b ON b.id = i.location_id
               WHERE i.location_type = 'BRANCH'
                 AND i.location_id IN (${ids.map(() => '?').join(',')})
                 AND p.is_active = 1
               ORDER BY b.name ASC, p.name ASC`
            )
            .all(...ids) as unknown as Array<{
            branch_name: string;
            sku: string;
            product_name: string;
            category: string;
            quantity: number;
            unit_cost: number;
            minimum_stock_level: number;
            expiration_date: string | null;
          }>)
        : [];

    let totalUnits = 0;
    let stockValue = 0;
    let lowStockSkus = 0;
    let outOfStockSkus = 0;
    for (const r of rows) {
      totalUnits += r.quantity;
      stockValue = addMoney(stockValue, roundMoney(r.quantity * r.unit_cost));
      if (r.quantity === 0) outOfStockSkus += 1;
      else if (r.quantity <= r.minimum_stock_level) lowStockSkus += 1;
    }

    csvPayload = buildCsvReport(
      ['Branch', 'SKU', 'Product', 'Category', 'Quantity', 'Unit Cost', 'Stock Value', 'Min Stock', 'Expiration'],
      rows.map((r) => [
        r.branch_name,
        r.sku,
        r.product_name,
        r.category,
        r.quantity,
        roundMoney(r.unit_cost).toFixed(2),
        roundMoney(r.quantity * r.unit_cost).toFixed(2),
        r.minimum_stock_level,
        r.expiration_date ?? '',
      ])
    );
    rowCount = rows.length;
    summary = {
      branchCount: targetBranches.length,
      skuCount: rows.length,
      totalUnits,
      stockValue,
      lowStockSkus,
      outOfStockSkus,
    };
  } else {
    const csvRows: unknown[][] = [];
    let totalPlays = 0;
    let totalRevenue = 0;
    let totalRewardCost = 0;
    let totalExpenses = 0;
    let totalRefunds = 0;
    let totalStockValue = 0;

    for (const b of targetBranches) {
      const pay = sqlite
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) as rev, COUNT(*) as cnt
           FROM payments
           WHERE branch_id = ? AND status = 'COMPLETED'
             AND date(created_at) >= ? AND date(created_at) <= ?`
        )
        .get(b.id, dateFrom, dateTo) as { rev: number; cnt: number };

      const ref = sqlite
        .prepare(
          `SELECT COALESCE(SUM(r.amount), 0) as total
           FROM refunds r JOIN payments p ON p.id = r.payment_id
           WHERE p.branch_id = ? AND date(r.created_at) >= ? AND date(r.created_at) <= ?`
        )
        .get(b.id, dateFrom, dateTo) as { total: number };

      const rew = sqlite
        .prepare(
          `SELECT COALESCE(SUM(r.quantity * COALESCE(prod.unit_cost, pr.unit_cost, 0)), 0) as cost
           FROM redemptions r
           LEFT JOIN prizes pr ON pr.id = r.prize_id
           LEFT JOIN products prod ON prod.id = COALESCE(r.product_id, pr.product_id)
           WHERE r.branch_id = ? AND r.status IN ('REDEEMED', 'PENDING')
             AND date(r.created_at) >= ? AND date(r.created_at) <= ?`
        )
        .get(b.id, dateFrom, dateTo) as { cost: number };

      const exp = sqlite
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) as total
           FROM expenses
           WHERE branch_id = ? AND date(created_at) >= ? AND date(created_at) <= ?`
        )
        .get(b.id, dateFrom, dateTo) as { total: number };

      const inv = sqlite
        .prepare(
          `SELECT COALESCE(SUM(i.quantity * p.unit_cost), 0) as val
           FROM inventory i JOIN products p ON p.id = i.product_id
           WHERE i.location_type = 'BRANCH' AND i.location_id = ? AND p.is_active = 1`
        )
        .get(b.id) as { val: number };

      const rev = roundMoney(pay.rev);
      const rCost = roundMoney(rew.cost);
      const opex = roundMoney(exp.total);
      const gross = subtractMoney(rev, rCost);
      const net = subtractMoney(gross, opex);
      const margin = computeMarginPercent(net, rev);
      const sVal = roundMoney(inv.val);

      totalPlays += pay.cnt;
      totalRevenue = addMoney(totalRevenue, rev);
      totalRewardCost = addMoney(totalRewardCost, rCost);
      totalExpenses = addMoney(totalExpenses, opex);
      totalRefunds = addMoney(totalRefunds, roundMoney(ref.total));
      totalStockValue = addMoney(totalStockValue, sVal);

      csvRows.push([
        b.code,
        b.name,
        b.status,
        pay.cnt,
        rev.toFixed(2),
        roundMoney(ref.total).toFixed(2),
        rCost.toFixed(2),
        opex.toFixed(2),
        gross.toFixed(2),
        net.toFixed(2),
        margin.toFixed(1),
        sVal.toFixed(2),
      ]);
    }

    const grossProfit = subtractMoney(totalRevenue, totalRewardCost);
    const netProfit = subtractMoney(grossProfit, totalExpenses);
    csvPayload = buildCsvReport(
      [
        'Code',
        'Branch',
        'Status',
        'Plays',
        'Revenue',
        'Refunds',
        'Reward Cost',
        'Operating Expenses',
        'Gross Profit',
        'Net Profit',
        'Net Margin %',
        'Stock Value',
      ],
      csvRows
    );
    rowCount = csvRows.length;
    summary = {
      branchCount: targetBranches.length,
      plays: totalPlays,
      revenue: totalRevenue,
      refunds: totalRefunds,
      rewardCost: totalRewardCost,
      operatingExpenses: totalExpenses,
      grossProfit,
      netProfit,
      netMarginPct: computeMarginPercent(netProfit, totalRevenue),
      stockValue: totalStockValue,
    };
  }

  const periodLabel = `${label} (${dateFrom === dateTo ? dateFrom : `${dateFrom} to ${dateTo}`})`;
  const id = runInTransaction(sqlite, () => {
    const info = sqlite
      .prepare(
        `INSERT INTO report_snapshots (
           snapshot_key, report_type, period_label, date_from, date_to,
           branch_id, trigger_source, summary_json, csv_payload, row_count, generated_by_user_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.snapshotKey ?? null,
        params.reportType,
        periodLabel,
        dateFrom,
        dateTo,
        params.branchId,
        params.triggerSource,
        JSON.stringify(summary),
        csvPayload,
        rowCount,
        params.userId
      );
    return Number(info.lastInsertRowid);
  });

  const saved = sqlite
    .prepare(`SELECT created_at FROM report_snapshots WHERE id = ?`)
    .get(id) as { created_at: string };

  return {
    id,
    reportType: params.reportType,
    periodLabel,
    dateFrom,
    dateTo,
    branchId: params.branchId,
    triggerSource: params.triggerSource,
    rowCount,
    summary,
    createdAt: saved.created_at,
  };
}

export function registerNotificationsReportingRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);

  // ── Alert Center ────────────────────────────────────────────────────────────
  app.get(
    '/api/alerts/center',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const isOwner = user.role === 'OWNER';
        const severity =
          typeof req.query.severity === 'string' &&
          ['INFO', 'WARNING', 'CRITICAL'].includes(req.query.severity.toUpperCase())
            ? req.query.severity.toUpperCase()
            : null;
        const category =
          typeof req.query.category === 'string' && req.query.category.trim() !== ''
            ? req.query.category.trim().toUpperCase()
            : null;
        const status =
          typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';
        const search =
          typeof req.query.search === 'string' && req.query.search.trim() !== ''
            ? req.query.search.trim().toLowerCase()
            : null;
        const branchId =
          typeof req.query.branchId === 'string' && req.query.branchId.trim() !== ''
            ? Number(req.query.branchId)
            : null;

        if (branchId !== null) {
          if (!Number.isInteger(branchId) || branchId <= 0) {
            return res.status(400).json({ error: 'Invalid branchId.' });
          }
          assertBranchAccess(user, branchId);
        }

        // Scope filter (Managers NEVER see global branch_id IS NULL security/automation alerts)
        const scopeWhere: string[] = [];
        const scopeParams: Array<string | number> = [];
        if (branchId !== null) {
          scopeWhere.push(`n.branch_id = ?`);
          scopeParams.push(branchId);
        } else if (!isOwner) {
          if (user.branchIds.length === 0) {
            return res.json({
              alerts: [],
              counts: { unreadTotal: 0, criticalUnread: 0, warningUnread: 0, infoUnread: 0, total: 0 },
              categories: [],
            });
          }
          scopeWhere.push(`n.branch_id IN (${user.branchIds.map(() => '?').join(',')})`);
          scopeParams.push(...user.branchIds);
        }

        const scopeSql = scopeWhere.length > 0 ? `WHERE ${scopeWhere.join(' AND ')}` : '';
        const countRow = sqlite
          .prepare(
            `SELECT
               COUNT(*) as total,
               COALESCE(SUM(CASE WHEN n.is_read = 0 THEN 1 ELSE 0 END), 0) as unread_total,
               COALESCE(SUM(CASE WHEN n.is_read = 0 AND n.severity = 'CRITICAL' THEN 1 ELSE 0 END), 0) as crit_unread,
               COALESCE(SUM(CASE WHEN n.is_read = 0 AND n.severity = 'WARNING' THEN 1 ELSE 0 END), 0) as warn_unread,
               COALESCE(SUM(CASE WHEN n.is_read = 0 AND n.severity = 'INFO' THEN 1 ELSE 0 END), 0) as info_unread
             FROM notifications n
             ${scopeSql}`
          )
          .get(...scopeParams) as {
          total: number;
          unread_total: number;
          crit_unread: number;
          warn_unread: number;
          info_unread: number;
        };

        const catRows = sqlite
          .prepare(
            `SELECT n.category, COUNT(*) as cnt
             FROM notifications n
             ${scopeSql}
             GROUP BY n.category
             ORDER BY n.category ASC`
          )
          .all(...scopeParams) as unknown as Array<{ category: string; cnt: number }>;

        const where = [...scopeWhere];
        const params = [...scopeParams];
        if (severity) {
          where.push(`n.severity = ?`);
          params.push(severity);
        }
        if (category) {
          where.push(`upper(n.category) = ?`);
          params.push(category);
        }
        if (status === 'unread') {
          where.push(`n.is_read = 0`);
        } else if (status === 'read') {
          where.push(`n.is_read = 1`);
        }
        if (search) {
          where.push(`(lower(n.title) LIKE ? OR lower(n.message) LIKE ?)`);
          params.push(`%${search}%`, `%${search}%`);
        }

        const listSql = `
          SELECT n.id, n.branch_id, b.name as branch_name, n.severity, n.category,
                 n.dedup_key, n.title, n.message, n.is_read, n.created_at
          FROM notifications n
          LEFT JOIN branches b ON b.id = n.branch_id
          ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY n.is_read ASC, n.created_at DESC, n.id DESC
          LIMIT 150
        `;
        const rows = sqlite.prepare(listSql).all(...params) as unknown as Array<{
          id: number;
          branch_id: number | null;
          branch_name: string | null;
          severity: 'INFO' | 'WARNING' | 'CRITICAL';
          category: string;
          dedup_key: string | null;
          title: string;
          message: string;
          is_read: number;
          created_at: string;
        }>;

        return res.json({
          alerts: rows.map((r) => ({
            id: r.id,
            branchId: r.branch_id,
            branchName: r.branch_name ?? 'Global / System',
            severity: r.severity,
            category: r.category,
            title: r.title,
            message: r.message,
            isRead: r.is_read === 1,
            createdAt: r.created_at,
          })),
          counts: {
            total: countRow.total,
            unreadTotal: countRow.unread_total,
            criticalUnread: countRow.crit_unread,
            warningUnread: countRow.warn_unread,
            infoUnread: countRow.info_unread,
          },
          categories: catRows.map((c) => ({ category: c.category, count: c.cnt })),
        });
      } catch (err) {
        const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
        return res.status(status).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/alerts/scan',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const result = runUnifiedAlertScan(sqlite, {
          isOwner: user.role === 'OWNER',
          branchIds: user.role === 'OWNER' ? null : user.branchIds,
        });
        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: user.role === 'OWNER' ? null : user.branchIds[0] ?? null,
          action: 'UNIFIED_ALERT_SCAN',
          entityType: 'notifications',
          details: `Alert scan created ${result.totalCreated} alert(s) (auto=${result.failedAutomationAlerts}, cal=${result.calendarAlerts}, permit=${result.permitAlerts}, cash=${result.cashVarianceAlerts})`,
        });
        if (result.totalCreated > 0) {
          broadcastAppEvent(['notifications'], '/api/alerts/scan');
        }
        return res.json(result);
      } catch (err) {
        return res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/alerts/bulk-read',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const parsed = bulkReadSchema.parse(req.body ?? {});
        const where: string[] = ['is_read = 0'];
        const params: Array<string | number> = [];

        if (user.role !== 'OWNER') {
          if (user.branchIds.length === 0) {
            return res.json({ updated: 0 });
          }
          where.push(`branch_id IN (${user.branchIds.map(() => '?').join(',')})`);
          params.push(...user.branchIds);
        }
        if (parsed.branchId !== undefined) {
          assertBranchAccess(user, parsed.branchId);
          where.push(`branch_id = ?`);
          params.push(parsed.branchId);
        }
        if (parsed.ids && parsed.ids.length > 0) {
          where.push(`id IN (${parsed.ids.map(() => '?').join(',')})`);
          params.push(...parsed.ids);
        }
        if (parsed.category) {
          where.push(`upper(category) = ?`);
          params.push(parsed.category.toUpperCase());
        }
        if (parsed.severity) {
          where.push(`severity = ?`);
          params.push(parsed.severity);
        }

        const info = sqlite
          .prepare(`UPDATE notifications SET is_read = 1 WHERE ${where.join(' AND ')}`)
          .run(...params);
        const updated = Number(info.changes);
        if (updated > 0) {
          broadcastAppEvent(['notifications'], '/api/alerts/bulk-read');
        }
        return res.json({ updated });
      } catch (err) {
        if (err instanceof ZodError) {
          return res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid payload.' });
        }
        const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
        return res.status(status).json({ error: (err as Error).message });
      }
    }
  );

  // ── Persisted Report Snapshots ──────────────────────────────────────────────
  app.get(
    '/api/reports/snapshots',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        let sql = `
          SELECT rs.id, rs.report_type, rs.period_label, rs.date_from, rs.date_to,
                 rs.branch_id, b.name as branch_name, rs.trigger_source, rs.summary_json,
                 rs.row_count, rs.created_at, u.full_name as generated_by_name
          FROM report_snapshots rs
          LEFT JOIN branches b ON b.id = rs.branch_id
          LEFT JOIN users u ON u.id = rs.generated_by_user_id
        `;
        const params: Array<number> = [];
        if (user.role !== 'OWNER' && !user.canViewConsolidated) {
          if (user.branchIds.length === 0) {
            return res.json({ snapshots: [] });
          }
          sql += ` WHERE rs.branch_id IN (${user.branchIds.map(() => '?').join(',')})`;
          params.push(...user.branchIds);
        }
        sql += ` ORDER BY rs.created_at DESC, rs.id DESC LIMIT 60`;

        const rows = sqlite.prepare(sql).all(...params) as unknown as Array<{
          id: number;
          report_type: SnapshotReportType;
          period_label: string;
          date_from: string;
          date_to: string;
          branch_id: number | null;
          branch_name: string | null;
          trigger_source: string;
          summary_json: string;
          row_count: number;
          created_at: string;
          generated_by_name: string | null;
        }>;

        return res.json({
          snapshots: rows.map((r) => {
            let summary: Record<string, number | string> = {};
            try {
              summary = JSON.parse(r.summary_json);
            } catch {
              summary = {};
            }
            return {
              id: r.id,
              reportType: r.report_type,
              periodLabel: r.period_label,
              dateFrom: r.date_from,
              dateTo: r.date_to,
              branchId: r.branch_id,
              branchName: r.branch_name ?? 'All Branches (Consolidated)',
              triggerSource: r.trigger_source,
              rowCount: r.row_count,
              summary,
              generatedByName: r.generated_by_name ?? 'System',
              createdAt: r.created_at,
            };
          }),
        });
      } catch (err) {
        return res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/reports/snapshots',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const parsed = createSnapshotSchema.parse(req.body);

        let targetBranchId = parsed.branchId ?? null;
        if (user.role === 'MANAGER' && !user.canViewConsolidated) {
          if (targetBranchId === null) {
            targetBranchId = user.branchIds[0] ?? null;
          }
          if (targetBranchId === null) {
            return res.status(403).json({ error: 'No branch assigned to your account.' });
          }
          assertBranchAccess(user, targetBranchId);
        } else if (targetBranchId !== null) {
          const exists = sqlite.prepare(`SELECT id FROM branches WHERE id = ?`).get(targetBranchId);
          if (!exists) {
            return res.status(404).json({ error: 'Branch not found.' });
          }
        }

        if (parsed.snapshotKey) {
          const dup = sqlite
            .prepare(`SELECT id FROM report_snapshots WHERE snapshot_key = ?`)
            .get(parsed.snapshotKey) as { id: number } | undefined;
          if (dup) {
            return res.status(409).json({
              error: 'A report snapshot with this snapshotKey already exists.',
              existingId: dup.id,
            });
          }
        }

        const snapshot = generateAndSaveReportSnapshot(sqlite, {
          reportType: parsed.reportType,
          branchId: targetBranchId,
          allowedBranchIds:
            user.role === 'OWNER' || user.canViewConsolidated ? null : user.branchIds,
          snapshotKey: parsed.snapshotKey,
          triggerSource: parsed.triggerSource,
          userId: user.id,
        });

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: targetBranchId,
          action: 'REPORT_SNAPSHOT_CREATED',
          entityType: 'report_snapshots',
          entityId: snapshot.id,
          details: `Generated ${snapshot.reportType} snapshot (${snapshot.rowCount} rows)`,
        });

        broadcastAppEvent(['system'], '/api/reports/snapshots');
        return res.status(201).json({ snapshot });
      } catch (err) {
        if (err instanceof ZodError) {
          return res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid payload.' });
        }
        const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
        return res.status(status).json({ error: (err as Error).message });
      }
    }
  );

  app.get(
    '/api/reports/snapshots/:id/download.csv',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
          return res.status(400).json({ error: 'Invalid snapshot ID.' });
        }

        const row = sqlite
          .prepare(
            `SELECT id, report_type, date_from, date_to, branch_id, csv_payload
             FROM report_snapshots WHERE id = ?`
          )
          .get(id) as
          | {
              id: number;
              report_type: string;
              date_from: string;
              date_to: string;
              branch_id: number | null;
              csv_payload: string;
            }
          | undefined;
        if (!row) {
          return res.status(404).json({ error: 'Report snapshot not found.' });
        }

        if (user.role !== 'OWNER' && !user.canViewConsolidated) {
          if (row.branch_id === null || !userCanAccessBranch(user, row.branch_id)) {
            return res.status(403).json({ error: 'Access denied to this report snapshot.' });
          }
        }

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="snapshot-${row.id}-${row.report_type.toLowerCase()}-${row.date_from}.csv"`
        );
        return res.send(row.csv_payload);
      } catch (err) {
        return res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.delete(
    '/api/reports/snapshots/:id',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
          return res.status(400).json({ error: 'Invalid snapshot ID.' });
        }
        const existing = sqlite
          .prepare(`SELECT id, report_type, branch_id FROM report_snapshots WHERE id = ?`)
          .get(id) as { id: number; report_type: string; branch_id: number | null } | undefined;
        if (!existing) {
          return res.status(404).json({ error: 'Report snapshot not found.' });
        }
        runInTransaction(sqlite, () => {
          sqlite.prepare(`DELETE FROM report_snapshots WHERE id = ?`).run(id);
          writeAuditLog(sqlite, {
            userId: user.id,
            branchId: existing.branch_id,
            action: 'REPORT_SNAPSHOT_DELETED',
            entityType: 'report_snapshots',
            entityId: id,
            details: `Deleted ${existing.report_type} snapshot #${id}`,
          });
        });
        return res.json({ deleted: true, id });
      } catch (err) {
        return res.status(500).json({ error: (err as Error).message });
      }
    }
  );
}
