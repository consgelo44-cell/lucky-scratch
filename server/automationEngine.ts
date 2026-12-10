import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import { z, ZodError } from 'zod';
import { runInTransaction, type AppDatabase } from './db.ts';
import { broadcastAppEvent } from './events.ts';
import { backfillFinancialLedger } from './financeLedger.ts';
import {
  createAuthMiddleware,
  requireRole,
  writeAuditLog,
  type AuthedRequest,
} from './security.ts';
import { roundMoney, subtractMoney } from '../src/shared/financeHelpers.ts';
import { evaluateExpirationStatus } from '../src/shared/inventoryHelpers.ts';
import { computeMarginPercent } from '../src/shared/pnlHelpers.ts';

export type AutomationActionType =
  | 'LEDGER_SYNC'
  | 'LOW_STOCK_SCAN'
  | 'EXPIRY_SCAN'
  | 'CASH_VARIANCE_SCAN'
  | 'PNL_ANOMALY_SCAN'
  | 'PERMIT_EXPIRY_SCAN'
  | 'STALE_DRAWER_SCAN'
  | 'DAILY_SUMMARY_SNAPSHOT';

export type AutomationCategory =
  | 'FINANCIAL'
  | 'INVENTORY'
  | 'BRANCH'
  | 'COMPLIANCE'
  | 'REPORTING';

export type AutomationTriggerType = 'SCHEDULED' | 'EVENT' | 'CONDITIONAL' | 'MANUAL';

interface RuleRow {
  id: number;
  rule_key: string;
  name: string;
  description: string;
  category: AutomationCategory;
  trigger_type: AutomationTriggerType;
  event_topic: string | null;
  interval_minutes: number;
  condition_json: string;
  action_type: AutomationActionType;
  branch_id: number | null;
  is_builtin: number;
  is_enabled: number;
  max_retries: number;
  last_run_at: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ActionResult {
  recordsProcessed: number;
  alertsCreated: number;
  summary: string;
}

const BUILTIN_RULES: ReadonlyArray<{
  ruleKey: string;
  name: string;
  description: string;
  category: AutomationCategory;
  triggerType: AutomationTriggerType;
  eventTopic: string | null;
  intervalMinutes: number;
  condition: Record<string, number>;
  actionType: AutomationActionType;
}> = [
  {
    ruleKey: 'financial_ledger_sync',
    name: 'Immutable Financial Ledger Sync',
    description:
      'Idempotently syncs any unposted payments, refunds, redemptions, expenses, capital movements, handovers, and closing discrepancies into financial_ledger.',
    category: 'FINANCIAL',
    triggerType: 'SCHEDULED',
    eventTopic: 'finance',
    intervalMinutes: 60,
    condition: {},
    actionType: 'LEDGER_SYNC',
  },
  {
    ruleKey: 'pnl_anomaly_watch',
    name: 'Profit & Loss Anomaly Monitor',
    description:
      'Monitors daily completed sales vs. reward costs and operating expenses. Flags negative net profit, high payout ratios, and refund spikes.',
    category: 'FINANCIAL',
    triggerType: 'CONDITIONAL',
    eventTopic: 'finance',
    intervalMinutes: 120,
    condition: { payoutRatioWarnPct: 65, refundRateWarnPct: 10 },
    actionType: 'PNL_ANOMALY_SCAN',
  },
  {
    ruleKey: 'cash_variance_watch',
    name: 'Cash Drawer Discrepancy Scanner',
    description:
      'Audits recently closed cash drawers (last 24h) and alerts Super Admin when counted cash differs from expected closing balance.',
    category: 'FINANCIAL',
    triggerType: 'EVENT',
    eventTopic: 'finance',
    intervalMinutes: 60,
    condition: { lookbackHours: 24, minVariancePhp: 1 },
    actionType: 'CASH_VARIANCE_SCAN',
  },
  {
    ruleKey: 'low_stock_restock_scan',
    name: 'Low-Stock & Depletion Scanner',
    description:
      'Checks branch prize stock (net of pending claims) against minimum stock thresholds and generates deduplicated restock warnings.',
    category: 'INVENTORY',
    triggerType: 'SCHEDULED',
    eventTopic: 'inventory',
    intervalMinutes: 60,
    condition: { minStockMultiplier: 1 },
    actionType: 'LOW_STOCK_SCAN',
  },
  {
    ruleKey: 'product_expiry_scan',
    name: 'Product Expiration Watchdog',
    description:
      'Scans active products with expiration dates and alerts on items already expired or expiring within 30 days.',
    category: 'INVENTORY',
    triggerType: 'SCHEDULED',
    eventTopic: 'inventory',
    intervalMinutes: 360,
    condition: { expiryWindowDays: 30 },
    actionType: 'EXPIRY_SCAN',
  },
  {
    ruleKey: 'stale_cash_drawer_scan',
    name: 'Long-Open Cash Drawer Monitor',
    description:
      'Flags branch cash sessions left OPEN longer than 16 hours so managers reconcile shifts on time.',
    category: 'BRANCH',
    triggerType: 'CONDITIONAL',
    eventTopic: 'finance',
    intervalMinutes: 120,
    condition: { maxOpenHours: 16 },
    actionType: 'STALE_DRAWER_SCAN',
  },
  {
    ruleKey: 'permit_renewal_scan',
    name: 'Permit & Legal Authorization Renewal Monitor',
    description:
      'Alerts when verified branch permits are expired or expiring within 30 days.',
    category: 'COMPLIANCE',
    triggerType: 'SCHEDULED',
    eventTopic: null,
    intervalMinutes: 720,
    condition: { renewalWindowDays: 30 },
    actionType: 'PERMIT_EXPIRY_SCAN',
  },
  {
    ruleKey: 'daily_pnl_snapshot',
    name: 'Daily Business Performance Snapshot',
    description:
      'Generates a daily consolidated summary notification of actual revenue, reward costs, expenses, and net operating profit.',
    category: 'REPORTING',
    triggerType: 'SCHEDULED',
    eventTopic: null,
    intervalMinutes: 1440,
    condition: {},
    actionType: 'DAILY_SUMMARY_SNAPSHOT',
  },
];

function createDeduplicatedNotification(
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
       WHERE dedup_key = ? AND is_read = 0 AND date(created_at) = date('now')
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

function parseCondition(json: string): Record<string, number> {
  try {
    const parsed = JSON.parse(json || '{}') as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function ensureDefaultAutomationRules(sqlite: DatabaseSync): void {
  const stmt = sqlite.prepare(
    `INSERT OR IGNORE INTO automation_rules (
       rule_key, name, description, category, trigger_type, event_topic,
       interval_minutes, condition_json, action_type, is_builtin, is_enabled,
       max_retries, next_run_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 3, datetime('now', '+' || ? || ' minutes'))`
  );
  for (const r of BUILTIN_RULES) {
    stmt.run(
      r.ruleKey,
      r.name,
      r.description,
      r.category,
      r.triggerType,
      r.eventTopic,
      r.intervalMinutes,
      JSON.stringify(r.condition),
      r.actionType,
      r.intervalMinutes
    );
  }
}

/**
 * Restart recovery: releases any jobs left stuck in RUNNING past `staleMinutes`.
 */
export function recoverStaleAutomationJobs(
  sqlite: DatabaseSync,
  staleMinutes: number = 10
): { requeued: number; failed: number } {
  const safeMin = Math.max(0, Math.floor(staleMinutes));
  const staleRows = sqlite
    .prepare(
      `SELECT id, rule_id, attempts, max_retries
       FROM automation_jobs
       WHERE status = 'RUNNING'
         AND (locked_at IS NULL OR datetime(locked_at) <= datetime('now', '-' || ? || ' minutes'))`
    )
    .all(safeMin) as Array<{ id: number; rule_id: number; attempts: number; max_retries: number }>;

  let requeued = 0;
  let failed = 0;

  runInTransaction(sqlite, () => {
    for (const row of staleRows) {
      if (row.attempts < row.max_retries) {
        sqlite
          .prepare(
            `UPDATE automation_jobs
             SET status = 'PENDING', locked_by = NULL, locked_at = NULL,
                 scheduled_for = datetime('now'),
                 last_error = 'Recovered after stale lock / server restart; retrying.'
             WHERE id = ? AND status = 'RUNNING'`
          )
          .run(row.id);
        requeued += 1;
      } else {
        sqlite
          .prepare(
            `UPDATE automation_jobs
             SET status = 'FAILED', locked_by = NULL, locked_at = NULL,
                 finished_at = datetime('now'),
                 last_error = 'Job exceeded max retries after unexpected server restart.'
             WHERE id = ? AND status = 'RUNNING'`
          )
          .run(row.id);
        failed += 1;
      }
    }
  });

  return { requeued, failed };
}

function computeSlotIdempotencyKey(rule: RuleRow, now: Date = new Date()): string {
  const intervalMs = Math.max(5, rule.interval_minutes) * 60_000;
  const slot = Math.floor(now.getTime() / intervalMs);
  return `sched:${rule.rule_key}:${slot}`;
}

export function enqueueAutomationJob(
  sqlite: DatabaseSync,
  params: {
    ruleId: number;
    triggerSource: 'SCHEDULER' | 'EVENT' | 'MANUAL' | 'RETRY';
    idempotencyKey?: string | null;
    payload?: Record<string, unknown>;
    createdByUserId?: number | null;
    scheduledFor?: string | null;
  }
): { jobId: number; deduplicated: boolean } {
  const rule = sqlite
    .prepare('SELECT id, max_retries FROM automation_rules WHERE id = ?')
    .get(params.ruleId) as { id: number; max_retries: number } | undefined;
  if (!rule) {
    throw Object.assign(new Error('Automation rule not found.'), { statusCode: 404 });
  }

  const key = params.idempotencyKey?.trim() || null;
  if (key) {
    const existing = sqlite
      .prepare('SELECT id FROM automation_jobs WHERE idempotency_key = ?')
      .get(key) as { id: number } | undefined;
    if (existing) {
      return { jobId: existing.id, deduplicated: true };
    }
  }

  const info = sqlite
    .prepare(
      `INSERT INTO automation_jobs (
         rule_id, idempotency_key, trigger_source, status, max_retries,
         scheduled_for, payload_json, created_by_user_id
       ) VALUES (?, ?, ?, 'PENDING', ?, COALESCE(?, datetime('now')), ?, ?)`
    )
    .run(
      rule.id,
      key,
      params.triggerSource,
      rule.max_retries,
      params.scheduledFor ?? null,
      JSON.stringify(params.payload ?? {}),
      params.createdByUserId ?? null
    );

  return { jobId: Number(info.lastInsertRowid), deduplicated: false };
}

function executeRuleAction(sqlite: DatabaseSync, rule: RuleRow): ActionResult {
  const cond = parseCondition(rule.condition_json);
  const today = new Date().toISOString().slice(0, 10);

  if (rule.action_type === 'LEDGER_SYNC') {
    const stats = backfillFinancialLedger(sqlite);
    return {
      recordsProcessed: stats.insertedCount,
      alertsCreated: 0,
      summary:
        stats.insertedCount > 0
          ? `Synced ${stats.insertedCount} historical record(s) into immutable financial_ledger.`
          : 'Financial ledger already up to date (0 missing entries).',
    };
  }

  if (rule.action_type === 'LOW_STOCK_SCAN') {
    const mult = Math.max(0.5, cond.minStockMultiplier ?? 1);
    const rows = (rule.branch_id
      ? sqlite
          .prepare(
            `SELECT i.location_id as branch_id, b.name as branch_name, p.id as product_id,
                    p.name as product_name, p.minimum_stock_level, i.quantity,
                    COALESCE((SELECT SUM(r.quantity) FROM redemptions r
                              WHERE r.branch_id = i.location_id AND r.product_id = p.id AND r.status = 'PENDING'), 0) as pending_qty
             FROM inventory i
             JOIN products p ON p.id = i.product_id
             JOIN branches b ON b.id = i.location_id
             WHERE i.location_type = 'BRANCH' AND p.is_active = 1 AND i.location_id = ?`
          )
          .all(rule.branch_id)
      : sqlite
          .prepare(
            `SELECT i.location_id as branch_id, b.name as branch_name, p.id as product_id,
                    p.name as product_name, p.minimum_stock_level, i.quantity,
                    COALESCE((SELECT SUM(r.quantity) FROM redemptions r
                              WHERE r.branch_id = i.location_id AND r.product_id = p.id AND r.status = 'PENDING'), 0) as pending_qty
             FROM inventory i
             JOIN products p ON p.id = i.product_id
             JOIN branches b ON b.id = i.location_id
             WHERE i.location_type = 'BRANCH' AND p.is_active = 1`
          )
          .all()) as Array<{
      branch_id: number;
      branch_name: string;
      product_id: number;
      product_name: string;
      minimum_stock_level: number;
      quantity: number;
      pending_qty: number;
    }>;

    let alerts = 0;
    let flagged = 0;
    for (const r of rows) {
      const effective = Math.max(0, r.quantity - r.pending_qty);
      const threshold = Math.ceil(r.minimum_stock_level * mult);
      if (effective <= threshold) {
        flagged += 1;
        const created = createDeduplicatedNotification(sqlite, {
          branchId: r.branch_id,
          severity: effective === 0 ? 'CRITICAL' : 'WARNING',
          category: 'LOW_INVENTORY',
          dedupKey: `auto-low-stock-${r.branch_id}-${r.product_id}-${today}`,
          title: effective === 0 ? `Out of Stock: ${r.product_name}` : `Low Stock: ${r.product_name}`,
          message: `${r.branch_name} has ${effective} available (${r.quantity} on hand, ${r.pending_qty} pending; min ${threshold}).`,
        });
        if (created) alerts += 1;
      }
    }
    return {
      recordsProcessed: rows.length,
      alertsCreated: alerts,
      summary: `Scanned ${rows.length} branch stock row(s); ${flagged} at/below threshold, ${alerts} new alert(s).`,
    };
  }

  if (rule.action_type === 'EXPIRY_SCAN') {
    const windowDays = Math.max(1, Math.floor(cond.expiryWindowDays ?? 30));
    const products = sqlite
      .prepare(
        `SELECT id, sku, name, expiration_date FROM products WHERE is_active = 1 AND expiration_date IS NOT NULL`
      )
      .all() as Array<{ id: number; sku: string; name: string; expiration_date: string }>;

    let alerts = 0;
    let flagged = 0;
    for (const p of products) {
      const ev = evaluateExpirationStatus(p.expiration_date, new Date(), windowDays);
      if (ev.status === 'EXPIRED' || ev.status === 'EXPIRING_SOON') {
        flagged += 1;
        const created = createDeduplicatedNotification(sqlite, {
          branchId: null,
          severity: ev.status === 'EXPIRED' ? 'CRITICAL' : 'WARNING',
          category: 'INVENTORY_EXPIRY',
          dedupKey: `auto-expiry-${p.id}-${ev.status}-${today}`,
          title: ev.status === 'EXPIRED' ? `Expired Product: ${p.name}` : `Expiring Soon: ${p.name}`,
          message:
            ev.status === 'EXPIRED'
              ? `${p.name} (${p.sku}) expired on ${p.expiration_date.slice(0, 10)}.`
              : `${p.name} (${p.sku}) expires in ${ev.daysUntilExpiry} day(s) (${p.expiration_date.slice(0, 10)}).`,
        });
        if (created) alerts += 1;
      }
    }
    return {
      recordsProcessed: products.length,
      alertsCreated: alerts,
      summary: `Checked ${products.length} product(s) with expiry dates; ${flagged} flagged, ${alerts} new alert(s).`,
    };
  }

  if (rule.action_type === 'CASH_VARIANCE_SCAN') {
    const hours = Math.max(1, Math.floor(cond.lookbackHours ?? 24));
    const minVar = Math.max(0.01, cond.minVariancePhp ?? 1);
    const args: Array<string | number> = [hours, minVar];
    const branchClause = rule.branch_id ? ' AND cs.branch_id = ?' : '';
    if (rule.branch_id) args.push(rule.branch_id);

    const rows = sqlite
      .prepare(
        `SELECT cs.id, cs.branch_id, b.name as branch_name, cs.discrepancy_amount, cs.discrepancy_reason
         FROM cash_sessions cs
         JOIN branches b ON b.id = cs.branch_id
         WHERE cs.status = 'CLOSED'
           AND cs.closed_at >= datetime('now', '-' || ? || ' hours')
           AND cs.discrepancy_amount IS NOT NULL
           AND ABS(cs.discrepancy_amount) >= ?${branchClause}`
      )
      .all(...args) as Array<{
      id: number;
      branch_id: number;
      branch_name: string;
      discrepancy_amount: number;
      discrepancy_reason: string | null;
    }>;

    let alerts = 0;
    for (const r of rows) {
      const created = createDeduplicatedNotification(sqlite, {
        branchId: r.branch_id,
        severity: Math.abs(r.discrepancy_amount) >= 500 ? 'CRITICAL' : 'WARNING',
        category: 'CASH_DISCREPANCY',
        dedupKey: `auto-cash-var-${r.id}`,
        title: `Cash Drawer Variance (#${r.id})`,
        message: `${r.branch_name} closed with a ₱${roundMoney(r.discrepancy_amount).toFixed(2)} difference.${r.discrepancy_reason ? ` Note: ${r.discrepancy_reason}` : ''}`,
      });
      if (created) alerts += 1;
    }
    return {
      recordsProcessed: rows.length,
      alertsCreated: alerts,
      summary: `Scanned last ${hours}h closed drawers; ${rows.length} variance(s) found, ${alerts} new alert(s).`,
    };
  }

  if (rule.action_type === 'PNL_ANOMALY_SCAN') {
    const payoutWarn = cond.payoutRatioWarnPct ?? 65;
    const refundWarn = cond.refundRateWarnPct ?? 10;
    const branchArgs: number[] = rule.branch_id ? [rule.branch_id] : [];
    const bFilter = rule.branch_id ? ' AND branch_id = ?' : '';
    const gsFilter = rule.branch_id ? ' AND gs.branch_id = ?' : '';

    const pay = sqlite
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN amount ELSE 0 END), 0) as rev
         FROM payments WHERE date(created_at) = date('now')${bFilter}`
      )
      .get(...branchArgs) as { rev: number };
    const prize = sqlite
      .prepare(
        `SELECT COALESCE(SUM(go.prize_cost_snapshot), 0) as cost
         FROM game_outcomes go
         JOIN game_sessions gs ON gs.id = go.game_session_id
         JOIN payments p ON p.id = gs.payment_id
         LEFT JOIN redemptions r ON r.game_session_id = gs.id
         WHERE p.status = 'COMPLETED' AND COALESCE(r.status, 'REDEEMED') != 'CANCELLED'
           AND date(p.created_at) = date('now')${gsFilter}`
      )
      .get(...branchArgs) as { cost: number };
    const exp = sqlite
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as total
         FROM expenses WHERE date(created_at) = date('now')${bFilter}`
      )
      .get(...branchArgs) as { total: number };
    const ref = sqlite
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as total, COUNT(*) as cnt
         FROM refunds WHERE date(created_at) = date('now')${bFilter}`
      )
      .get(...branchArgs) as { total: number; cnt: number };

    const rev = roundMoney(pay.rev);
    const rewardCost = roundMoney(prize.cost);
    const expenses = roundMoney(exp.total);
    const net = subtractMoney(subtractMoney(rev, rewardCost), expenses);
    const payoutPct = computeMarginPercent(rewardCost, rev);
    const refundPct = computeMarginPercent(ref.total, rev);

    let alerts = 0;
    if (net < 0) {
      if (
        createDeduplicatedNotification(sqlite, {
          branchId: rule.branch_id,
          severity: 'WARNING',
          category: 'FINANCIAL_ANOMALY',
          dedupKey: `auto-pnl-loss-${rule.branch_id ?? 'all'}-${today}`,
          title: 'Daily Operating Loss Detected',
          message: `Today's net operating profit is ₱${net.toFixed(2)} (Revenue ₱${rev.toFixed(2)}, Rewards ₱${rewardCost.toFixed(2)}, Expenses ₱${expenses.toFixed(2)}).`,
        })
      ) {
        alerts += 1;
      }
    }
    if (rev > 0 && payoutPct >= payoutWarn) {
      if (
        createDeduplicatedNotification(sqlite, {
          branchId: rule.branch_id,
          severity: payoutPct >= 85 ? 'CRITICAL' : 'WARNING',
          category: 'FINANCIAL_ANOMALY',
          dedupKey: `auto-pnl-payout-${rule.branch_id ?? 'all'}-${today}`,
          title: 'Elevated Prize Payout Ratio',
          message: `Today's prize payout ratio reached ${payoutPct.toFixed(1)}% (threshold ${payoutWarn}%).`,
        })
      ) {
        alerts += 1;
      }
    }
    if (rev > 0 && (refundPct >= refundWarn || ref.cnt >= 3)) {
      if (
        createDeduplicatedNotification(sqlite, {
          branchId: rule.branch_id,
          severity: 'WARNING',
          category: 'FINANCIAL_ANOMALY',
          dedupKey: `auto-pnl-refund-${rule.branch_id ?? 'all'}-${today}`,
          title: 'Elevated Daily Refunds',
          message: `${ref.cnt} refund(s) today totaling ₱${roundMoney(ref.total).toFixed(2)} (${refundPct.toFixed(1)}% of sales).`,
        })
      ) {
        alerts += 1;
      }
    }

    return {
      recordsProcessed: 1,
      alertsCreated: alerts,
      summary: `Today P&L: Rev ₱${rev.toFixed(2)}, Net ₱${net.toFixed(2)}, Payout ${payoutPct.toFixed(1)}%. ${alerts} alert(s) created.`,
    };
  }

  if (rule.action_type === 'STALE_DRAWER_SCAN') {
    const maxHours = Math.max(1, Math.floor(cond.maxOpenHours ?? 16));
    const args: Array<number> = [maxHours];
    const bFilter = rule.branch_id ? ' AND cs.branch_id = ?' : '';
    if (rule.branch_id) args.push(rule.branch_id);

    const rows = sqlite
      .prepare(
        `SELECT cs.id, cs.branch_id, b.name as branch_name, cs.opened_at
         FROM cash_sessions cs
         JOIN branches b ON b.id = cs.branch_id
         WHERE cs.status = 'OPEN'
           AND cs.opened_at <= datetime('now', '-' || ? || ' hours')${bFilter}`
      )
      .all(...args) as Array<{ id: number; branch_id: number; branch_name: string; opened_at: string }>;

    let alerts = 0;
    for (const r of rows) {
      if (
        createDeduplicatedNotification(sqlite, {
          branchId: r.branch_id,
          severity: 'WARNING',
          category: 'BRANCH_OPERATIONS',
          dedupKey: `auto-stale-drawer-${r.id}-${today}`,
          title: `Cash Drawer Open > ${maxHours}h`,
          message: `${r.branch_name} drawer #${r.id} has been open since ${r.opened_at}. Please count and close the shift.`,
        })
      ) {
        alerts += 1;
      }
    }
    return {
      recordsProcessed: rows.length,
      alertsCreated: alerts,
      summary: `Found ${rows.length} drawer(s) open over ${maxHours}h; ${alerts} alert(s) created.`,
    };
  }

  if (rule.action_type === 'PERMIT_EXPIRY_SCAN') {
    const windowDays = Math.max(1, Math.floor(cond.renewalWindowDays ?? 30));
    const rows = sqlite
      .prepare(
        `SELECT la.id, la.branch_id, b.name as branch_name, la.title, la.valid_until
         FROM legal_authorizations la
         LEFT JOIN branches b ON b.id = la.branch_id
         WHERE la.status = 'VERIFIED'`
      )
      .all() as Array<{
      id: number;
      branch_id: number | null;
      branch_name: string | null;
      title: string;
      valid_until: string;
    }>;

    let alerts = 0;
    let flagged = 0;
    for (const r of rows) {
      const ev = evaluateExpirationStatus(r.valid_until, new Date(), windowDays);
      if (ev.status === 'EXPIRED' || ev.status === 'EXPIRING_SOON') {
        flagged += 1;
        if (
          createDeduplicatedNotification(sqlite, {
            branchId: r.branch_id,
            severity: ev.status === 'EXPIRED' ? 'CRITICAL' : 'WARNING',
            category: 'COMPLIANCE',
            dedupKey: `auto-permit-${r.id}-${ev.status}-${today}`,
            title:
              ev.status === 'EXPIRED'
                ? `Permit Expired: ${r.title}`
                : `Permit Expiring Soon: ${r.title}`,
            message: `${r.branch_name ?? 'All Branches'} — ${r.title} valid until ${r.valid_until.slice(0, 10)}.`,
          })
        ) {
          alerts += 1;
        }
      }
    }
    return {
      recordsProcessed: rows.length,
      alertsCreated: alerts,
      summary: `Checked ${rows.length} verified permit(s); ${flagged} expiring/expired, ${alerts} alert(s).`,
    };
  }

  // DAILY_SUMMARY_SNAPSHOT
  const pay = sqlite
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN amount ELSE 0 END), 0) as rev,
              COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) as plays
       FROM payments WHERE date(created_at) = date('now')`
    )
    .get() as { rev: number; plays: number };
  const exp = sqlite
    .prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM expenses WHERE date(created_at) = date('now')`)
    .get() as { total: number };
  const prize = sqlite
    .prepare(
      `SELECT COALESCE(SUM(go.prize_cost_snapshot), 0) as cost
       FROM game_outcomes go
       JOIN game_sessions gs ON gs.id = go.game_session_id
       JOIN payments p ON p.id = gs.payment_id
       LEFT JOIN redemptions r ON r.game_session_id = gs.id
       WHERE p.status = 'COMPLETED' AND COALESCE(r.status, 'REDEEMED') != 'CANCELLED'
         AND date(p.created_at) = date('now')`
    )
    .get() as { cost: number };

  const rev = roundMoney(pay.rev);
  const rewardCost = roundMoney(prize.cost);
  const expenses = roundMoney(exp.total);
  const net = subtractMoney(subtractMoney(rev, rewardCost), expenses);

  const created = createDeduplicatedNotification(sqlite, {
    branchId: null,
    severity: 'INFO',
    category: 'DAILY_SUMMARY',
    dedupKey: `auto-daily-summary-${today}`,
    title: `Daily Summary (${today})`,
    message: `${pay.plays} paid spin(s) · Revenue ₱${rev.toFixed(2)} · Rewards ₱${rewardCost.toFixed(2)} · Expenses ₱${expenses.toFixed(2)} · Net ₱${net.toFixed(2)}.`,
  });
  return {
    recordsProcessed: pay.plays,
    alertsCreated: created ? 1 : 0,
    summary: `Snapshot ${today}: ${pay.plays} plays, Rev ₱${rev.toFixed(2)}, Net ₱${net.toFixed(2)}.`,
  };
}

/**
 * Claims a single PENDING job with an atomic DB lock and executes it, recording an `automation_runs` row.
 */
export function processAutomationJob(
  sqlite: DatabaseSync,
  jobId: number,
  workerId: string = `worker-${process.pid}`
): { executed: boolean; status?: string; summary?: string; error?: string } {
  const claim = sqlite
    .prepare(
      `UPDATE automation_jobs
       SET status = 'RUNNING',
           locked_by = ?,
           locked_at = datetime('now'),
           started_at = datetime('now'),
           attempts = attempts + 1
       WHERE id = ? AND status = 'PENDING'`
    )
    .run(workerId, jobId);

  if (claim.changes !== 1) {
    return { executed: false };
  }

  const job = sqlite
    .prepare('SELECT id, rule_id, attempts, max_retries FROM automation_jobs WHERE id = ?')
    .get(jobId) as { id: number; rule_id: number; attempts: number; max_retries: number };

  const rule = sqlite
    .prepare('SELECT * FROM automation_rules WHERE id = ?')
    .get(job.rule_id) as RuleRow | undefined;

  const startedIso = new Date().toISOString();
  const t0 = Date.now();

  try {
    if (!rule) throw new Error(`Parent automation rule #${job.rule_id} not found.`);
    const outcome = executeRuleAction(sqlite, rule);
    const durationMs = Math.max(0, Date.now() - t0);

    runInTransaction(sqlite, () => {
      sqlite
        .prepare(
          `UPDATE automation_jobs
           SET status = 'SUCCEEDED', locked_by = NULL, locked_at = NULL,
               finished_at = datetime('now'), last_error = NULL, result_summary = ?
           WHERE id = ?`
        )
        .run(outcome.summary, job.id);

      sqlite
        .prepare(
          `INSERT INTO automation_runs (
             job_id, rule_id, attempt_no, status, duration_ms,
             alerts_created, records_processed, summary, started_at
           ) VALUES (?, ?, ?, 'SUCCEEDED', ?, ?, ?, ?, ?)`
        )
        .run(
          job.id,
          rule.id,
          job.attempts,
          durationMs,
          outcome.alertsCreated,
          outcome.recordsProcessed,
          outcome.summary,
          startedIso
        );

      sqlite
        .prepare(
          `UPDATE automation_rules
           SET last_run_at = datetime('now'),
               next_run_at = datetime('now', '+' || interval_minutes || ' minutes'),
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(rule.id);
    });

    if (outcome.alertsCreated > 0) {
      broadcastAppEvent(['notifications'], '/api/automation/run');
    }
    return { executed: true, status: 'SUCCEEDED', summary: outcome.summary };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - t0);
    const errMsg = err instanceof Error ? err.message : 'Unknown automation execution error.';
    const willRetry = job.attempts < job.max_retries;
    const backoffMinutes = Math.min(120, Math.pow(2, Math.max(0, job.attempts - 1)) * 5);

    runInTransaction(sqlite, () => {
      if (willRetry) {
        sqlite
          .prepare(
            `UPDATE automation_jobs
             SET status = 'PENDING', locked_by = NULL, locked_at = NULL,
                 scheduled_for = datetime('now', '+' || ? || ' minutes'),
                 last_error = ?
             WHERE id = ?`
          )
          .run(backoffMinutes, errMsg, job.id);
      } else {
        sqlite
          .prepare(
            `UPDATE automation_jobs
             SET status = 'FAILED', locked_by = NULL, locked_at = NULL,
                 finished_at = datetime('now'), last_error = ?
             WHERE id = ?`
          )
          .run(errMsg, job.id);

        createDeduplicatedNotification(sqlite, {
          branchId: rule?.branch_id ?? null,
          severity: 'CRITICAL',
          category: 'AUTOMATION_FAILURE',
          dedupKey: `auto-job-failed-${job.id}`,
          title: `Automation Failed: ${rule?.name ?? `Rule #${job.rule_id}`}`,
          message: `Job #${job.id} failed after ${job.attempts} attempt(s): ${errMsg}`,
        });
      }

      sqlite
        .prepare(
          `INSERT INTO automation_runs (
             job_id, rule_id, attempt_no, status, duration_ms,
             alerts_created, records_processed, summary, error_message, started_at
           ) VALUES (?, ?, ?, 'FAILED', ?, 0, 0, ?, ?, ?)`
        )
        .run(
          job.id,
          job.rule_id,
          job.attempts,
          durationMs,
          willRetry ? `Failed; retry scheduled in ${backoffMinutes}m.` : 'Failed permanently.',
          errMsg,
          startedIso
        );
    });

    return { executed: true, status: willRetry ? 'PENDING' : 'FAILED', error: errMsg };
  }
}

/**
 * Runs one centralized scheduler tick: recovers stale locks, enqueues due enabled rules,
 * and processes pending due jobs (max 20 per tick).
 */
export function runAutomationSchedulerTick(sqlite: DatabaseSync): {
  recovered: { requeued: number; failed: number };
  enqueuedCount: number;
  processedCount: number;
} {
  const recovered = recoverStaleAutomationJobs(sqlite, 10);
  const dueRules = sqlite
    .prepare(
      `SELECT * FROM automation_rules
       WHERE is_enabled = 1
         AND trigger_type IN ('SCHEDULED', 'CONDITIONAL')
         AND (next_run_at IS NULL OR next_run_at <= datetime('now'))`
    )
    .all() as unknown as RuleRow[];

  let enqueuedCount = 0;
  const now = new Date();
  for (const rule of dueRules) {
    const res = enqueueAutomationJob(sqlite, {
      ruleId: rule.id,
      triggerSource: 'SCHEDULER',
      idempotencyKey: computeSlotIdempotencyKey(rule, now),
    });
    if (!res.deduplicated) enqueuedCount += 1;
  }

  const pendingJobs = sqlite
    .prepare(
      `SELECT id FROM automation_jobs
       WHERE status = 'PENDING' AND scheduled_for <= datetime('now')
       ORDER BY scheduled_for ASC, id ASC
       LIMIT 20`
    )
    .all() as Array<{ id: number }>;

  let processedCount = 0;
  for (const j of pendingJobs) {
    const res = processAutomationJob(sqlite, j.id);
    if (res.executed) processedCount += 1;
  }

  return { recovered, enqueuedCount, processedCount };
}

function handleError(res: Response, err: unknown) {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid automation payload.' });
  }
  const statusCode = (err as { statusCode?: number })?.statusCode;
  if (statusCode && statusCode >= 400 && statusCode < 600) {
    return res.status(statusCode).json({ error: (err as Error).message });
  }
  if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
    return res.status(409).json({ error: 'Duplicate automation rule key or idempotency key.' });
  }
  return res.status(500).json({ error: err instanceof Error ? err.message : 'Automation engine error.' });
}

export function registerAutomationEngine(
  app: Express,
  appDb: AppDatabase,
  options?: { enableBackgroundTicker?: boolean }
): void {
  const { sqlite } = appDb;
  ensureDefaultAutomationRules(sqlite);
  recoverStaleAutomationJobs(sqlite, 10);

  if (options?.enableBackgroundTicker) {
    const timer = setInterval(() => {
      try {
        runAutomationSchedulerTick(sqlite);
      } catch (err) {
        console.error('[automation] scheduler tick failed:', err);
      }
    }, 60_000);
    timer.unref();
  }

  const requireAuth = createAuthMiddleware(sqlite);

  // GET /api/automation/overview
  app.get('/api/automation/overview', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
      const validStatuses = new Set(['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED']);

      const rules = sqlite
        .prepare(
          `SELECT r.*, b.name as branch_name
           FROM automation_rules r
           LEFT JOIN branches b ON b.id = r.branch_id
           ORDER BY r.is_builtin DESC, r.category ASC, r.name ASC`
        )
        .all() as Array<Record<string, unknown>>;

      const jobClause = validStatuses.has(statusFilter) ? 'WHERE j.status = ?' : '';
      const jobArgs = validStatuses.has(statusFilter) ? [statusFilter] : [];
      const jobs = sqlite
        .prepare(
          `SELECT j.*, r.name as rule_name, r.rule_key, r.action_type, r.category
           FROM automation_jobs j
           JOIN automation_rules r ON r.id = j.rule_id
           ${jobClause}
           ORDER BY j.id DESC
           LIMIT 100`
        )
        .all(...jobArgs) as Array<Record<string, unknown>>;

      const runs = sqlite
        .prepare(
          `SELECT ar.*, r.name as rule_name, r.category
           FROM automation_runs ar
           JOIN automation_rules r ON r.id = ar.rule_id
           ORDER BY ar.id DESC
           LIMIT 100`
        )
        .all() as Array<Record<string, unknown>>;

      const counts = sqlite
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM automation_rules WHERE is_enabled = 1) as enabled_rules,
             (SELECT COUNT(*) FROM automation_rules) as total_rules,
             (SELECT COUNT(*) FROM automation_jobs WHERE status = 'PENDING') as pending_jobs,
             (SELECT COUNT(*) FROM automation_jobs WHERE status = 'RUNNING') as running_jobs,
             (SELECT COUNT(*) FROM automation_jobs WHERE status = 'SUCCEEDED') as succeeded_jobs,
             (SELECT COUNT(*) FROM automation_jobs WHERE status = 'FAILED') as failed_jobs,
             (SELECT COUNT(*) FROM automation_runs WHERE status = 'SUCCEEDED' AND finished_at >= datetime('now', '-24 hours')) as runs_ok_24h,
             (SELECT COUNT(*) FROM automation_runs WHERE status = 'FAILED' AND finished_at >= datetime('now', '-24 hours')) as runs_fail_24h`
        )
        .get() as Record<string, number>;

      res.json({
        stats: {
          enabledRules: Number(counts.enabled_rules ?? 0),
          totalRules: Number(counts.total_rules ?? 0),
          pendingJobs: Number(counts.pending_jobs ?? 0),
          runningJobs: Number(counts.running_jobs ?? 0),
          succeededJobs: Number(counts.succeeded_jobs ?? 0),
          failedJobs: Number(counts.failed_jobs ?? 0),
          runsOk24h: Number(counts.runs_ok_24h ?? 0),
          runsFail24h: Number(counts.runs_fail_24h ?? 0),
        },
        rules: rules.map((r) => ({
          id: Number(r.id),
          ruleKey: String(r.rule_key),
          name: String(r.name),
          description: String(r.description || ''),
          category: String(r.category),
          triggerType: String(r.trigger_type),
          eventTopic: r.event_topic ? String(r.event_topic) : null,
          intervalMinutes: Number(r.interval_minutes),
          condition: parseCondition(String(r.condition_json || '{}')),
          actionType: String(r.action_type),
          branchId: r.branch_id !== null ? Number(r.branch_id) : null,
          branchName: r.branch_name ? String(r.branch_name) : 'All Branches',
          isBuiltin: Boolean(r.is_builtin),
          isEnabled: Boolean(r.is_enabled),
          maxRetries: Number(r.max_retries),
          lastRunAt: r.last_run_at ? String(r.last_run_at) : null,
          nextRunAt: r.next_run_at ? String(r.next_run_at) : null,
        })),
        jobs: jobs.map((j) => ({
          id: Number(j.id),
          ruleId: Number(j.rule_id),
          ruleName: String(j.rule_name),
          category: String(j.category),
          actionType: String(j.action_type),
          idempotencyKey: j.idempotency_key ? String(j.idempotency_key) : null,
          triggerSource: String(j.trigger_source),
          status: String(j.status),
          attempts: Number(j.attempts),
          maxRetries: Number(j.max_retries),
          scheduledFor: String(j.scheduled_for),
          startedAt: j.started_at ? String(j.started_at) : null,
          finishedAt: j.finished_at ? String(j.finished_at) : null,
          lastError: j.last_error ? String(j.last_error) : null,
          resultSummary: j.result_summary ? String(j.result_summary) : null,
          createdAt: String(j.created_at),
        })),
        runs: runs.map((ar) => ({
          id: Number(ar.id),
          jobId: Number(ar.job_id),
          ruleId: Number(ar.rule_id),
          ruleName: String(ar.rule_name),
          category: String(ar.category),
          attemptNo: Number(ar.attempt_no),
          status: String(ar.status),
          durationMs: Number(ar.duration_ms),
          alertsCreated: Number(ar.alerts_created),
          recordsProcessed: Number(ar.records_processed),
          summary: String(ar.summary || ''),
          errorMessage: ar.error_message ? String(ar.error_message) : null,
          finishedAt: String(ar.finished_at),
        })),
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/automation/rules — Create custom rule
  app.post('/api/automation/rules', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        name: z.string().min(3).max(120),
        description: z.string().max(300).optional().default(''),
        category: z.enum(['FINANCIAL', 'INVENTORY', 'BRANCH', 'COMPLIANCE', 'REPORTING']),
        triggerType: z.enum(['SCHEDULED', 'EVENT', 'CONDITIONAL', 'MANUAL']),
        intervalMinutes: z.number().int().min(5).max(10080).default(60),
        actionType: z.enum([
          'LEDGER_SYNC',
          'LOW_STOCK_SCAN',
          'EXPIRY_SCAN',
          'CASH_VARIANCE_SCAN',
          'PNL_ANOMALY_SCAN',
          'PERMIT_EXPIRY_SCAN',
          'STALE_DRAWER_SCAN',
          'DAILY_SUMMARY_SNAPSHOT',
        ]),
        branchId: z.number().int().positive().nullable().optional(),
        maxRetries: z.number().int().min(0).max(10).default(3),
        condition: z.record(z.string(), z.number()).optional().default({}),
      });
      const data = schema.parse(req.body);
      if (data.branchId) {
        const exists = sqlite.prepare('SELECT id FROM branches WHERE id = ?').get(data.branchId);
        if (!exists) return res.status(404).json({ error: 'Selected branch not found.' });
      }
      const slug = `custom_${crypto.randomBytes(4).toString('hex')}`;
      const id = Number(
        sqlite
          .prepare(
            `INSERT INTO automation_rules (
               rule_key, name, description, category, trigger_type, interval_minutes,
               condition_json, action_type, branch_id, is_builtin, is_enabled, max_retries,
               next_run_at, created_by_user_id
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, datetime('now', '+' || ? || ' minutes'), ?)`
          )
          .run(
            slug,
            data.name.trim(),
            data.description.trim(),
            data.category,
            data.triggerType,
            data.intervalMinutes,
            JSON.stringify(data.condition),
            data.actionType,
            data.branchId ?? null,
            data.maxRetries,
            data.intervalMinutes,
            req.authUser!.id
          ).lastInsertRowid
      );

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: data.branchId ?? null,
        action: 'AUTOMATION_RULE_CREATED',
        entityType: 'AUTOMATION_RULE',
        entityId: String(id),
        details: `Created rule "${data.name.trim()}" (${data.actionType}, every ${data.intervalMinutes}m).`,
      });
      res.status(201).json({ id, ruleKey: slug });
    } catch (err) {
      handleError(res, err);
    }
  });

  // PATCH /api/automation/rules/:id
  app.patch('/api/automation/rules/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid rule ID.' });
      }
      const existing = sqlite.prepare('SELECT * FROM automation_rules WHERE id = ?').get(id) as
        | RuleRow
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Automation rule not found.' });

      const schema = z.object({
        name: z.string().min(3).max(120).optional(),
        description: z.string().max(300).optional(),
        isEnabled: z.boolean().optional(),
        intervalMinutes: z.number().int().min(5).max(10080).optional(),
        maxRetries: z.number().int().min(0).max(10).optional(),
        branchId: z.number().int().positive().nullable().optional(),
      });
      const data = schema.parse(req.body);

      const nextName = data.name?.trim() ?? existing.name;
      const nextDesc = data.description?.trim() ?? existing.description;
      const nextEnabled = data.isEnabled !== undefined ? (data.isEnabled ? 1 : 0) : existing.is_enabled;
      const nextInterval = data.intervalMinutes ?? existing.interval_minutes;
      const nextRetries = data.maxRetries ?? existing.max_retries;
      const nextBranch = data.branchId !== undefined ? data.branchId : existing.branch_id;

      sqlite
        .prepare(
          `UPDATE automation_rules
           SET name = ?, description = ?, is_enabled = ?, interval_minutes = ?,
               max_retries = ?, branch_id = ?, updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(nextName, nextDesc, nextEnabled, nextInterval, nextRetries, nextBranch, id);

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: nextBranch,
        action: 'AUTOMATION_RULE_UPDATED',
        entityType: 'AUTOMATION_RULE',
        entityId: String(id),
        details: `Updated rule "${nextName}" (enabled=${Boolean(nextEnabled)}, interval=${nextInterval}m, retries=${nextRetries}).`,
      });
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  });

  // DELETE /api/automation/rules/:id — custom rules only
  app.delete('/api/automation/rules/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const existing = sqlite.prepare('SELECT id, name, is_builtin FROM automation_rules WHERE id = ?').get(id) as
        | { id: number; name: string; is_builtin: number }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Automation rule not found.' });
      if (existing.is_builtin) {
        return res.status(400).json({ error: 'Built-in system rules cannot be deleted. Disable them instead.' });
      }
      sqlite.prepare('DELETE FROM automation_rules WHERE id = ?').run(id);
      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: null,
        action: 'AUTOMATION_RULE_DELETED',
        entityType: 'AUTOMATION_RULE',
        entityId: String(id),
        details: `Deleted custom automation rule "${existing.name}".`,
      });
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/automation/rules/:id/run — Manual run with optional idempotencyKey
  app.post('/api/automation/rules/:id/run', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const body = z
        .object({ idempotencyKey: z.string().max(120).optional() })
        .parse(req.body ?? {});

      const enq = enqueueAutomationJob(sqlite, {
        ruleId: id,
        triggerSource: 'MANUAL',
        idempotencyKey: body.idempotencyKey ?? null,
        createdByUserId: req.authUser!.id,
      });

      if (enq.deduplicated) {
        const existingJob = sqlite
          .prepare('SELECT id, status, result_summary FROM automation_jobs WHERE id = ?')
          .get(enq.jobId) as { id: number; status: string; result_summary: string | null };
        return res.json({
          ok: true,
          deduplicated: true,
          jobId: existingJob.id,
          status: existingJob.status,
          summary: existingJob.result_summary ?? 'Duplicate execution prevented.',
        });
      }

      const execRes = processAutomationJob(sqlite, enq.jobId, `manual-user-${req.authUser!.id}`);
      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: null,
        action: 'AUTOMATION_RULE_EXECUTED',
        entityType: 'AUTOMATION_JOB',
        entityId: String(enq.jobId),
        details: `Manually executed rule #${id} (job #${enq.jobId}, status=${execRes.status}): ${execRes.summary ?? execRes.error ?? ''}`,
      });
      res.json({ ok: true, deduplicated: false, jobId: enq.jobId, ...execRes });
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/automation/jobs/:id/retry
  app.post('/api/automation/jobs/:id/retry', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const job = sqlite
        .prepare('SELECT id, status, rule_id FROM automation_jobs WHERE id = ?')
        .get(id) as { id: number; status: string; rule_id: number } | undefined;
      if (!job) return res.status(404).json({ error: 'Automation job not found.' });
      if (job.status !== 'FAILED' && job.status !== 'CANCELLED') {
        return res.status(400).json({ error: `Only FAILED or CANCELLED jobs can be retried (current: ${job.status}).` });
      }
      sqlite
        .prepare(
          `UPDATE automation_jobs
           SET status = 'PENDING', attempts = 0, locked_by = NULL, locked_at = NULL,
               scheduled_for = datetime('now'), finished_at = NULL, last_error = NULL
           WHERE id = ?`
        )
        .run(id);
      const execRes = processAutomationJob(sqlite, id, `retry-user-${req.authUser!.id}`);
      res.json({ ok: true, jobId: id, ...execRes });
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/automation/jobs/:id/cancel
  app.post('/api/automation/jobs/:id/cancel', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const upd = sqlite
        .prepare(
          `UPDATE automation_jobs
           SET status = 'CANCELLED', finished_at = datetime('now')
           WHERE id = ? AND status = 'PENDING'`
        )
        .run(id);
      if (upd.changes !== 1) {
        return res.status(400).json({ error: 'Only PENDING jobs can be cancelled.' });
      }
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  });

  // POST /api/automation/tick — Execute due scheduled rules now
  app.post('/api/automation/tick', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const result = runAutomationSchedulerTick(sqlite);
      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: null,
        action: 'AUTOMATION_TICK_EXECUTED',
        entityType: 'AUTOMATION_ENGINE',
        entityId: 'scheduler',
        details: `Manual scheduler tick: enqueued=${result.enqueuedCount}, processed=${result.processedCount}, recovered=${result.recovered.requeued}/${result.recovered.failed}.`,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      handleError(res, err);
    }
  });
}
