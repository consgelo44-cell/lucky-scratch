import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import { z, ZodError } from 'zod';
import { runInTransaction, type AppDatabase } from './db.ts';
import { broadcastAppEvent } from './events.ts';
import {
  assertBranchAccess,
  createAuthMiddleware,
  requireRole,
  writeAuditLog,
  type AuthedRequest,
} from './security.ts';
import {
  fromCentavos,
  resolveDateRangeBounds,
  toCentavos,
  type LedgerAccountType,
  type LedgerEntryType,
} from '../src/shared/financeHelpers.ts';

export interface PostLedgerEntryParams {
  idempotencyKey?: string | null;
  entryType: LedgerEntryType;
  accountType: LedgerAccountType;
  direction: 'INFLOW' | 'OUTFLOW';
  amount: number;
  branchId?: number | null;
  counterpartyBranchId?: number | null;
  referenceNo: string;
  sourceTable?: string | null;
  sourceId?: number | null;
  description: string;
  metadata?: Record<string, unknown>;
  recordedByUserId?: number | null;
  createdAt?: string | null;
}

/**
 * Inserts an immutable, centavo-precision entry into `financial_ledger`.
 * Uses `INSERT OR IGNORE` on `idempotency_key` so retries/backfills never create duplicates.
 */
export function postLedgerEntry(
  sqlite: DatabaseSync,
  params: PostLedgerEntryParams
): { inserted: boolean; id: number | null; amountCentavos: number } {
  const amountCentavos = toCentavos(Math.abs(params.amount));
  if (amountCentavos <= 0) {
    return { inserted: false, id: null, amountCentavos: 0 };
  }
  const amount = fromCentavos(amountCentavos);
  const metadataJson = JSON.stringify(params.metadata ?? {});
  const key = params.idempotencyKey?.trim() || null;

  const stmt = params.createdAt
    ? sqlite.prepare(
        `INSERT OR IGNORE INTO financial_ledger (
           idempotency_key, entry_type, account_type, direction,
           amount_centavos, amount, branch_id, counterparty_branch_id,
           reference_no, source_table, source_id, description,
           metadata_json, recorded_by_user_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
    : sqlite.prepare(
        `INSERT OR IGNORE INTO financial_ledger (
           idempotency_key, entry_type, account_type, direction,
           amount_centavos, amount, branch_id, counterparty_branch_id,
           reference_no, source_table, source_id, description,
           metadata_json, recorded_by_user_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

  const args: Array<string | number | null> = [
    key,
    params.entryType,
    params.accountType,
    params.direction,
    amountCentavos,
    amount,
    params.branchId ?? null,
    params.counterpartyBranchId ?? null,
    params.referenceNo.trim(),
    params.sourceTable ?? null,
    params.sourceId ?? null,
    params.description.trim(),
    metadataJson,
    params.recordedByUserId ?? null,
  ];
  if (params.createdAt) args.push(params.createdAt);

  const info = stmt.run(...args);
  if (info.changes === 0) {
    return { inserted: false, id: null, amountCentavos };
  }
  return { inserted: true, id: Number(info.lastInsertRowid), amountCentavos };
}

export function mapPaymentMethodToAccount(method: string): LedgerAccountType {
  if (method === 'GCASH') return 'GCASH';
  if (method === 'OTHER') return 'OTHER_DIGITAL';
  return 'CASH_DRAWER';
}

export function mapExpenseSourceToAccount(source: string): LedgerAccountType {
  if (source === 'GCASH') return 'GCASH';
  if (source === 'OWNER_DIRECT') return 'SAFE_BANK';
  return 'CASH_DRAWER';
}

export function mapCapitalTypeToLedger(
  movementType: string
): { entryType: LedgerEntryType; accountType: LedgerAccountType } {
  switch (movementType) {
    case 'INITIAL_CAPITAL':
      return { entryType: 'INITIAL_CAPITAL', accountType: 'OWNER_EQUITY' };
    case 'OWNER_INVESTMENT':
      return { entryType: 'OWNER_INVESTMENT', accountType: 'OWNER_EQUITY' };
    case 'LOAN_PROCEEDS':
      return { entryType: 'LOAN_PROCEEDS', accountType: 'LIABILITY' };
    case 'INVENTORY_PURCHASE':
      return { entryType: 'INVENTORY_PURCHASE', accountType: 'INVENTORY_ASSET' };
    case 'OWNER_WITHDRAWAL':
      return { entryType: 'OWNER_WITHDRAWAL', accountType: 'OWNER_EQUITY' };
    default:
      return { entryType: 'ADJUSTMENT', accountType: 'ADJUSTMENT' };
  }
}

/**
 * Idempotently backfills existing historical financial rows into `financial_ledger`
 * without duplicating any entries already posted.
 */
export function backfillFinancialLedger(sqlite: DatabaseSync): {
  insertedCount: number;
  bySource: Record<string, number>;
} {
  const bySource: Record<string, number> = {
    payments: 0,
    refunds: 0,
    redemptions: 0,
    expenses: 0,
    capital_movements: 0,
    cash_handovers: 0,
    cash_discrepancies: 0,
  };

  runInTransaction(sqlite, () => {
    const payments = sqlite
      .prepare(
        `SELECT id, transaction_ref, branch_id, cashier_user_id, amount, payment_method, status, created_at
         FROM payments WHERE status IN ('COMPLETED', 'REFUNDED')`
      )
      .all() as Array<{
      id: number;
      transaction_ref: string;
      branch_id: number;
      cashier_user_id: number;
      amount: number;
      payment_method: string;
      status: string;
      created_at: string;
    }>;

    for (const p of payments) {
      const res = postLedgerEntry(sqlite, {
        idempotencyKey: `payment:${p.id}`,
        entryType: 'REVENUE',
        accountType: mapPaymentMethodToAccount(p.payment_method),
        direction: 'INFLOW',
        amount: p.amount,
        branchId: p.branch_id,
        referenceNo: p.transaction_ref,
        sourceTable: 'payments',
        sourceId: p.id,
        description: `Paid play (${p.payment_method})`,
        metadata: { paymentMethod: p.payment_method },
        recordedByUserId: p.cashier_user_id,
        createdAt: p.created_at,
      });
      if (res.inserted) bySource.payments += 1;
    }

    const refunds = sqlite
      .prepare(
        `SELECT r.id, r.payment_id, r.branch_id, r.amount, r.reason, r.approved_by_user_id, r.created_at,
                p.transaction_ref, p.payment_method
         FROM refunds r
         JOIN payments p ON p.id = r.payment_id`
      )
      .all() as Array<{
      id: number;
      payment_id: number;
      branch_id: number;
      amount: number;
      reason: string;
      approved_by_user_id: number;
      created_at: string;
      transaction_ref: string;
      payment_method: string;
    }>;

    for (const r of refunds) {
      const res = postLedgerEntry(sqlite, {
        idempotencyKey: `refund:${r.id}`,
        entryType: 'REFUND',
        accountType: mapPaymentMethodToAccount(r.payment_method),
        direction: 'OUTFLOW',
        amount: r.amount,
        branchId: r.branch_id,
        referenceNo: `REF-${r.transaction_ref}`,
        sourceTable: 'refunds',
        sourceId: r.id,
        description: `Refund: ${r.reason}`,
        metadata: { paymentId: r.payment_id, paymentMethod: r.payment_method },
        recordedByUserId: r.approved_by_user_id,
        createdAt: r.created_at,
      });
      if (res.inserted) bySource.refunds += 1;
    }

    const redemptions = sqlite
      .prepare(
        `SELECT r.id, r.branch_id, r.processed_by_user_id, COALESCE(r.processed_at, r.created_at) as ts,
                go.prize_name_snapshot, go.prize_cost_snapshot
         FROM redemptions r
         JOIN game_outcomes go ON go.game_session_id = r.game_session_id
         WHERE r.status = 'REDEEMED' AND go.prize_cost_snapshot > 0`
      )
      .all() as Array<{
      id: number;
      branch_id: number;
      processed_by_user_id: number | null;
      ts: string;
      prize_name_snapshot: string;
      prize_cost_snapshot: number;
    }>;

    for (const red of redemptions) {
      const res = postLedgerEntry(sqlite, {
        idempotencyKey: `redemption:${red.id}`,
        entryType: 'REWARD_COST',
        accountType: 'REWARD_COGS',
        direction: 'OUTFLOW',
        amount: red.prize_cost_snapshot,
        branchId: red.branch_id,
        referenceNo: `RED-${red.id}`,
        sourceTable: 'redemptions',
        sourceId: red.id,
        description: `Reward released: ${red.prize_name_snapshot}`,
        recordedByUserId: red.processed_by_user_id,
        createdAt: red.ts,
      });
      if (res.inserted) bySource.redemptions += 1;
    }

    const expenses = sqlite
      .prepare(
        `SELECT id, branch_id, category, description, amount, payment_source, reference_no, recorded_by_user_id, created_at
         FROM expenses`
      )
      .all() as Array<{
      id: number;
      branch_id: number;
      category: string;
      description: string;
      amount: number;
      payment_source: string;
      reference_no: string;
      recorded_by_user_id: number;
      created_at: string;
    }>;

    for (const exp of expenses) {
      const res = postLedgerEntry(sqlite, {
        idempotencyKey: `expense:${exp.id}`,
        entryType: 'OPERATING_EXPENSE',
        accountType: mapExpenseSourceToAccount(exp.payment_source),
        direction: 'OUTFLOW',
        amount: exp.amount,
        branchId: exp.branch_id,
        referenceNo: exp.reference_no || `EXP-${exp.id}`,
        sourceTable: 'expenses',
        sourceId: exp.id,
        description: `${exp.category}: ${exp.description}`,
        metadata: { category: exp.category, paymentSource: exp.payment_source },
        recordedByUserId: exp.recorded_by_user_id,
        createdAt: exp.created_at,
      });
      if (res.inserted) bySource.expenses += 1;
    }

    const caps = sqlite
      .prepare(
        `SELECT id, movement_type, branch_id, amount, direction, reference_no, notes, recorded_by_user_id, created_at
         FROM capital_movements`
      )
      .all() as Array<{
      id: number;
      movement_type: string;
      branch_id: number | null;
      amount: number;
      direction: 'INFLOW' | 'OUTFLOW';
      reference_no: string;
      notes: string;
      recorded_by_user_id: number;
      created_at: string;
    }>;

    for (const cap of caps) {
      const mapped = mapCapitalTypeToLedger(cap.movement_type);
      const res = postLedgerEntry(sqlite, {
        idempotencyKey: `capital:${cap.id}`,
        entryType: mapped.entryType,
        accountType: mapped.accountType,
        direction: cap.direction,
        amount: cap.amount,
        branchId: cap.branch_id,
        referenceNo: cap.reference_no || `CAP-${cap.id}`,
        sourceTable: 'capital_movements',
        sourceId: cap.id,
        description: cap.notes || `${cap.movement_type} (${cap.direction})`,
        metadata: { movementType: cap.movement_type },
        recordedByUserId: cap.recorded_by_user_id,
        createdAt: cap.created_at,
      });
      if (res.inserted) bySource.capital_movements += 1;
    }

    const handovers = sqlite
      .prepare(
        `SELECT id, cash_session_id, branch_id, amount, notes, recorded_by_user_id, created_at
         FROM cash_handovers`
      )
      .all() as Array<{
      id: number;
      cash_session_id: number;
      branch_id: number;
      amount: number;
      notes: string;
      recorded_by_user_id: number;
      created_at: string;
    }>;

    for (const ho of handovers) {
      const res = postLedgerEntry(sqlite, {
        idempotencyKey: `handover:${ho.id}`,
        entryType: 'CASH_HANDOVER',
        accountType: 'SAFE_BANK',
        direction: 'OUTFLOW',
        amount: ho.amount,
        branchId: ho.branch_id,
        referenceNo: `HO-${ho.cash_session_id}-${ho.id}`,
        sourceTable: 'cash_handovers',
        sourceId: ho.id,
        description: ho.notes || `Cash handover from session #${ho.cash_session_id}`,
        metadata: { cashSessionId: ho.cash_session_id },
        recordedByUserId: ho.recorded_by_user_id,
        createdAt: ho.created_at,
      });
      if (res.inserted) bySource.cash_handovers += 1;
    }

    const discrepancies = sqlite
      .prepare(
        `SELECT id, branch_id, discrepancy_amount, discrepancy_reason, closed_by_user_id, closed_at
         FROM cash_sessions
         WHERE status = 'CLOSED' AND discrepancy_amount IS NOT NULL AND ABS(discrepancy_amount) >= 0.01`
      )
      .all() as Array<{
      id: number;
      branch_id: number;
      discrepancy_amount: number;
      discrepancy_reason: string | null;
      closed_by_user_id: number | null;
      closed_at: string | null;
    }>;

    for (const cs of discrepancies) {
      const res = postLedgerEntry(sqlite, {
        idempotencyKey: `discrepancy:${cs.id}`,
        entryType: 'DISCREPANCY',
        accountType: 'CASH_DRAWER',
        direction: cs.discrepancy_amount > 0 ? 'INFLOW' : 'OUTFLOW',
        amount: Math.abs(cs.discrepancy_amount),
        branchId: cs.branch_id,
        referenceNo: `DISC-CS-${cs.id}`,
        sourceTable: 'cash_sessions',
        sourceId: cs.id,
        description:
          cs.discrepancy_reason ||
          `Cash session #${cs.id} ${cs.discrepancy_amount > 0 ? 'overage' : 'shortage'}`,
        recordedByUserId: cs.closed_by_user_id,
        createdAt: cs.closed_at,
      });
      if (res.inserted) bySource.cash_discrepancies += 1;
    }
  });

  const insertedCount = Object.values(bySource).reduce((sum, n) => sum + n, 0);
  return { insertedCount, bySource };
}

function handleError(res: Response, err: unknown) {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid request payload.' });
  }
  const statusCode = (err as { statusCode?: number })?.statusCode;
  if (statusCode && statusCode >= 400 && statusCode < 600) {
    return res.status(statusCode).json({ error: (err as Error).message });
  }
  if (err instanceof Error) {
    if (err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({ error: 'Duplicate financial reference or idempotency key.' });
    }
    return res.status(400).json({ error: err.message });
  }
  return res.status(500).json({ error: 'Unexpected financial ledger error.' });
}

export function registerFinanceLedgerRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);

  // -------------------------------------------------------------------------
  // GET /api/finance/ledger — Filterable, branch-isolated immutable ledger
  // -------------------------------------------------------------------------
  app.get('/api/finance/ledger', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const branchId = req.query.branchId ? Number(req.query.branchId) : null;
      if (branchId && (!Number.isInteger(branchId) || branchId <= 0)) {
        return res.status(400).json({ error: 'Invalid branchId.' });
      }
      if (branchId) assertBranchAccess(user, branchId);

      const entryType = typeof req.query.entryType === 'string' ? req.query.entryType.trim() : '';
      const accountType = typeof req.query.accountType === 'string' ? req.query.accountType.trim() : '';
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const limit = Math.min(250, Math.max(10, Number(req.query.limit) || 100));

      const rawRange = typeof req.query.range === 'string' ? req.query.range.trim() : '';
      const bounds = resolveDateRangeBounds(rawRange);
      const rawFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
      const rawTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
      const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : bounds.dateFrom;
      const dateTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : bounds.dateTo;

      const clauses: string[] = [];
      const args: Array<string | number> = [];

      if (branchId) {
        clauses.push('(fl.branch_id = ? OR fl.counterparty_branch_id = ?)');
        args.push(branchId, branchId);
      } else if (user.role !== 'OWNER' && !user.canViewConsolidated) {
        if (user.branchIds.length === 0) {
          return res.json({ entries: [], totals: { inflow: 0, outflow: 0, net: 0 } });
        }
        const ph = user.branchIds.map(() => '?').join(', ');
        clauses.push(`fl.branch_id IN (${ph})`);
        args.push(...user.branchIds);
      }

      if (entryType) {
        clauses.push('fl.entry_type = ?');
        args.push(entryType);
      }
      if (accountType) {
        clauses.push('fl.account_type = ?');
        args.push(accountType);
      }
      if (dateFrom) {
        clauses.push('date(fl.created_at) >= ?');
        args.push(dateFrom);
      }
      if (dateTo) {
        clauses.push('date(fl.created_at) <= ?');
        args.push(dateTo);
      }
      if (search) {
        clauses.push('(LOWER(fl.description) LIKE ? OR LOWER(fl.reference_no) LIKE ?)');
        const like = `%${search}%`;
        args.push(like, like);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

      const rows = sqlite
        .prepare(
          `SELECT fl.id, fl.entry_type, fl.account_type, fl.direction,
                  fl.amount_centavos, fl.amount, fl.branch_id, fl.counterparty_branch_id,
                  fl.reference_no, fl.source_table, fl.source_id, fl.description,
                  fl.recorded_by_user_id, fl.created_at,
                  b.name as branch_name, cb.name as counterparty_branch_name,
                  u.full_name as recorded_by_name
           FROM financial_ledger fl
           LEFT JOIN branches b ON b.id = fl.branch_id
           LEFT JOIN branches cb ON cb.id = fl.counterparty_branch_id
           LEFT JOIN users u ON u.id = fl.recorded_by_user_id
           ${whereSql}
           ORDER BY fl.created_at DESC, fl.id DESC
           LIMIT ?`
        )
        .all(...args, limit) as Array<Record<string, unknown>>;

      const agg = sqlite
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN fl.direction = 'INFLOW' THEN fl.amount_centavos ELSE 0 END), 0) as inflow_c,
             COALESCE(SUM(CASE WHEN fl.direction = 'OUTFLOW' THEN fl.amount_centavos ELSE 0 END), 0) as outflow_c
           FROM financial_ledger fl
           ${whereSql}`
        )
        .get(...args) as { inflow_c: number; outflow_c: number };

      res.json({
        entries: rows.map((r) => ({
          id: Number(r.id),
          entryType: String(r.entry_type),
          accountType: String(r.account_type),
          direction: String(r.direction),
          amountCentavos: Number(r.amount_centavos),
          amount: fromCentavos(Number(r.amount_centavos)),
          branchId: r.branch_id !== null ? Number(r.branch_id) : null,
          branchName: r.branch_name ? String(r.branch_name) : 'HQ / Consolidated',
          counterpartyBranchId:
            r.counterparty_branch_id !== null ? Number(r.counterparty_branch_id) : null,
          counterpartyBranchName: r.counterparty_branch_name
            ? String(r.counterparty_branch_name)
            : null,
          referenceNo: String(r.reference_no),
          sourceTable: r.source_table ? String(r.source_table) : null,
          sourceId: r.source_id !== null ? Number(r.source_id) : null,
          description: String(r.description),
          recordedByName: r.recorded_by_name ? String(r.recorded_by_name) : 'System',
          createdAt: String(r.created_at),
        })),
        totals: {
          inflow: fromCentavos(Number(agg.inflow_c || 0)),
          outflow: fromCentavos(Number(agg.outflow_c || 0)),
          net: fromCentavos(Number(agg.inflow_c || 0) - Number(agg.outflow_c || 0)),
        },
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // -------------------------------------------------------------------------
  // GET /api/finance/branch-transfers — List branch allocations & transfers
  // -------------------------------------------------------------------------
  app.get('/api/finance/branch-transfers', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const branchId = req.query.branchId ? Number(req.query.branchId) : null;
      if (branchId) assertBranchAccess(user, branchId);

      const clauses: string[] = [];
      const args: number[] = [];

      if (branchId) {
        clauses.push('(t.from_branch_id = ? OR t.to_branch_id = ?)');
        args.push(branchId, branchId);
      } else if (user.role !== 'OWNER' && !user.canViewConsolidated) {
        if (user.branchIds.length === 0) return res.json({ transfers: [] });
        const ph = user.branchIds.map(() => '?').join(', ');
        clauses.push(`(t.from_branch_id IN (${ph}) OR t.to_branch_id IN (${ph}))`);
        args.push(...user.branchIds, ...user.branchIds);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = sqlite
        .prepare(
          `SELECT t.*, fb.name as from_branch_name, tb.name as to_branch_name, u.full_name as recorded_by_name
           FROM branch_fund_transfers t
           LEFT JOIN branches fb ON fb.id = t.from_branch_id
           LEFT JOIN branches tb ON tb.id = t.to_branch_id
           JOIN users u ON u.id = t.recorded_by_user_id
           ${whereSql}
           ORDER BY t.created_at DESC, t.id DESC
           LIMIT 100`
        )
        .all(...args) as Array<Record<string, unknown>>;

      res.json({
        transfers: rows.map((r) => ({
          id: Number(r.id),
          referenceNo: String(r.reference_no),
          transferKind: String(r.transfer_kind),
          fromBranchId: r.from_branch_id !== null ? Number(r.from_branch_id) : null,
          fromBranchName: r.from_branch_name ? String(r.from_branch_name) : 'HQ / Central Pool',
          toBranchId: r.to_branch_id !== null ? Number(r.to_branch_id) : null,
          toBranchName: r.to_branch_name ? String(r.to_branch_name) : 'HQ / Bank Safe',
          paymentChannel: String(r.payment_channel),
          amountCentavos: Number(r.amount_centavos),
          amount: fromCentavos(Number(r.amount_centavos)),
          notes: String(r.notes || ''),
          recordedByName: String(r.recorded_by_name),
          createdAt: String(r.created_at),
        })),
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // -------------------------------------------------------------------------
  // POST /api/finance/branch-transfers — Atomic non-revenue fund transfer
  // -------------------------------------------------------------------------
  app.post('/api/finance/branch-transfers', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        transferKind: z.enum([
          'BRANCH_ALLOCATION',
          'BRANCH_TRANSFER',
          'BANK_DEPOSIT',
          'SAFE_WITHDRAWAL',
        ]),
        fromBranchId: z.number().int().positive().nullable().optional(),
        toBranchId: z.number().int().positive().nullable().optional(),
        paymentChannel: z.enum(['CASH_DRAWER', 'GCASH', 'OTHER_DIGITAL', 'SAFE_BANK']),
        amount: z.number().positive(),
        referenceNo: z.string().max(60).optional().default(''),
        notes: z.string().max(300).optional().default(''),
        idempotencyKey: z.string().max(120).optional(),
      });
      const data = schema.parse(req.body);
      const fromId = data.fromBranchId ?? null;
      const toId = data.toBranchId ?? null;

      if (data.transferKind === 'BRANCH_ALLOCATION' && !toId) {
        return res.status(400).json({ error: 'Select a destination branch for capital allocation.' });
      }
      if (data.transferKind === 'BRANCH_TRANSFER') {
        if (!fromId || !toId) {
          return res.status(400).json({ error: 'Select both source and destination branches.' });
        }
        if (fromId === toId) {
          return res.status(400).json({ error: 'Source and destination branches must be different.' });
        }
      }
      if (data.transferKind === 'BANK_DEPOSIT' && !fromId) {
        return res.status(400).json({ error: 'Select the source branch for this bank/safe deposit.' });
      }
      if (data.transferKind === 'SAFE_WITHDRAWAL' && !toId) {
        return res.status(400).json({ error: 'Select the destination branch receiving the float.' });
      }

      const amountCentavos = toCentavos(data.amount);
      if (amountCentavos <= 0) {
        return res.status(400).json({ error: 'Transfer amount must be greater than ₱0.00.' });
      }
      const amount = fromCentavos(amountCentavos);
      const cleanRef =
        data.referenceNo.trim().length >= 2
          ? data.referenceNo.trim()
          : `TRF-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto
              .randomBytes(2)
              .toString('hex')
              .toUpperCase()}`;
      const idempKey = data.idempotencyKey?.trim() || null;

      // Return existing transfer cleanly if same idempotencyKey is retried
      if (idempKey) {
        const existing = sqlite
          .prepare('SELECT id, reference_no FROM branch_fund_transfers WHERE idempotency_key = ?')
          .get(idempKey) as { id: number; reference_no: string } | undefined;
        if (existing) {
          return res.json({
            id: existing.id,
            referenceNo: existing.reference_no,
            deduplicated: true,
          });
        }
      }

      const created = runInTransaction(sqlite, () => {
        if (fromId) {
          const exists = sqlite.prepare('SELECT id FROM branches WHERE id = ?').get(fromId);
          if (!exists) throw Object.assign(new Error('Source branch not found.'), { statusCode: 404 });
        }
        if (toId) {
          const exists = sqlite.prepare('SELECT id FROM branches WHERE id = ?').get(toId);
          if (!exists) throw Object.assign(new Error('Destination branch not found.'), { statusCode: 404 });
        }

        const transferId = Number(
          sqlite
            .prepare(
              `INSERT INTO branch_fund_transfers (
                 reference_no, idempotency_key, transfer_kind, from_branch_id, to_branch_id,
                 payment_channel, amount_centavos, amount, notes, recorded_by_user_id
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              cleanRef,
              idempKey,
              data.transferKind,
              fromId,
              toId,
              data.paymentChannel,
              amountCentavos,
              amount,
              data.notes.trim(),
              req.authUser!.id
            ).lastInsertRowid
        );

        const descSuffix = data.notes.trim() ? ` — ${data.notes.trim()}` : '';

        if (data.transferKind === 'BRANCH_TRANSFER') {
          // Paired entries: net zero across consolidated business, never revenue
          postLedgerEntry(sqlite, {
            idempotencyKey: `transfer:${transferId}:out`,
            entryType: 'BRANCH_TRANSFER_OUT',
            accountType: data.paymentChannel,
            direction: 'OUTFLOW',
            amount,
            branchId: fromId,
            counterpartyBranchId: toId,
            referenceNo: cleanRef,
            sourceTable: 'branch_fund_transfers',
            sourceId: transferId,
            description: `Transfer out to branch #${toId}${descSuffix}`,
            recordedByUserId: req.authUser!.id,
          });
          postLedgerEntry(sqlite, {
            idempotencyKey: `transfer:${transferId}:in`,
            entryType: 'BRANCH_TRANSFER_IN',
            accountType: data.paymentChannel,
            direction: 'INFLOW',
            amount,
            branchId: toId,
            counterpartyBranchId: fromId,
            referenceNo: cleanRef,
            sourceTable: 'branch_fund_transfers',
            sourceId: transferId,
            description: `Transfer in from branch #${fromId}${descSuffix}`,
            recordedByUserId: req.authUser!.id,
          });
        } else if (data.transferKind === 'BRANCH_ALLOCATION') {
          postLedgerEntry(sqlite, {
            idempotencyKey: `transfer:${transferId}:alloc`,
            entryType: 'BRANCH_ALLOCATION',
            accountType: data.paymentChannel,
            direction: 'INFLOW',
            amount,
            branchId: toId,
            referenceNo: cleanRef,
            sourceTable: 'branch_fund_transfers',
            sourceId: transferId,
            description: `Capital allocated from HQ to branch #${toId}${descSuffix}`,
            recordedByUserId: req.authUser!.id,
          });
        } else if (data.transferKind === 'BANK_DEPOSIT') {
          postLedgerEntry(sqlite, {
            idempotencyKey: `transfer:${transferId}:dep`,
            entryType: 'DEPOSIT',
            accountType: 'SAFE_BANK',
            direction: 'OUTFLOW',
            amount,
            branchId: fromId,
            referenceNo: cleanRef,
            sourceTable: 'branch_fund_transfers',
            sourceId: transferId,
            description: `Bank / Safe deposit from branch #${fromId}${descSuffix}`,
            recordedByUserId: req.authUser!.id,
          });
        } else {
          postLedgerEntry(sqlite, {
            idempotencyKey: `transfer:${transferId}:wd`,
            entryType: 'BRANCH_ALLOCATION',
            accountType: data.paymentChannel,
            direction: 'INFLOW',
            amount,
            branchId: toId,
            referenceNo: cleanRef,
            sourceTable: 'branch_fund_transfers',
            sourceId: transferId,
            description: `Safe / Bank replenishment to branch #${toId}${descSuffix}`,
            recordedByUserId: req.authUser!.id,
          });
        }

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: toId ?? fromId,
          action: 'BRANCH_FUND_TRANSFER',
          entityType: 'BRANCH_FUND_TRANSFER',
          entityId: transferId,
          details: `${data.transferKind} ₱${amount.toFixed(2)} via ${data.paymentChannel} (ref ${cleanRef}) — excluded from consolidated revenue`,
        });

        return { id: transferId, referenceNo: cleanRef };
      });

      broadcastAppEvent(['finance', 'notifications'], '/api/finance/branch-transfers');
      res.status(201).json(created);
    } catch (err) {
      handleError(res, err);
    }
  });

  // -------------------------------------------------------------------------
  // POST /api/finance/adjustments — Auditable manual financial adjustment
  // -------------------------------------------------------------------------
  app.post('/api/finance/adjustments', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        entryType: z.enum(['ADJUSTMENT', 'DISCREPANCY']).default('ADJUSTMENT'),
        accountType: z.enum([
          'CASH_DRAWER',
          'GCASH',
          'OTHER_DIGITAL',
          'SAFE_BANK',
          'OWNER_EQUITY',
          'ADJUSTMENT',
        ]),
        direction: z.enum(['INFLOW', 'OUTFLOW']),
        amount: z.number().positive(),
        branchId: z.number().int().positive().nullable().optional(),
        reason: z.string().min(5, 'Provide a clear reason (at least 5 characters).').max(300),
        referenceNo: z.string().max(60).optional().default(''),
        idempotencyKey: z.string().max(120).optional(),
      });
      const data = schema.parse(req.body);

      const cleanRef =
        data.referenceNo.trim().length >= 2
          ? data.referenceNo.trim()
          : `ADJ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto
              .randomBytes(2)
              .toString('hex')
              .toUpperCase()}`;

      const result = runInTransaction(sqlite, () => {
        if (data.branchId) {
          const exists = sqlite.prepare('SELECT id FROM branches WHERE id = ?').get(data.branchId);
          if (!exists) throw Object.assign(new Error('Branch not found.'), { statusCode: 404 });
        }

        const posted = postLedgerEntry(sqlite, {
          idempotencyKey: data.idempotencyKey?.trim() || null,
          entryType: data.entryType,
          accountType: data.accountType,
          direction: data.direction,
          amount: data.amount,
          branchId: data.branchId ?? null,
          referenceNo: cleanRef,
          sourceTable: 'manual_adjustment',
          description: data.reason.trim(),
          recordedByUserId: req.authUser!.id,
        });

        if (posted.inserted) {
          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: data.branchId ?? null,
            action: 'FINANCIAL_ADJUSTMENT_POSTED',
            entityType: 'FINANCIAL_LEDGER',
            entityId: posted.id,
            details: `${data.entryType} (${data.direction} ₱${fromCentavos(posted.amountCentavos).toFixed(2)} · ${data.accountType}) ref ${cleanRef}: ${data.reason.trim()}`,
          });
        }

        return {
          id: posted.id,
          referenceNo: cleanRef,
          deduplicated: !posted.inserted,
          amount: fromCentavos(posted.amountCentavos),
        };
      });

      broadcastAppEvent(['finance'], '/api/finance/adjustments');
      res.status(result.deduplicated ? 200 : 201).json(result);
    } catch (err) {
      handleError(res, err);
    }
  });

  // -------------------------------------------------------------------------
  // POST /api/finance/ledger/backfill — Idempotent historical ledger sync
  // -------------------------------------------------------------------------
  app.post('/api/finance/ledger/backfill', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const stats = backfillFinancialLedger(sqlite);
      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: null,
        action: 'FINANCIAL_LEDGER_BACKFILLED',
        entityType: 'FINANCIAL_LEDGER',
        details: `Synced ${stats.insertedCount} historical records into immutable financial_ledger.`,
      });
      res.json({ ok: true, ...stats });
    } catch (err) {
      handleError(res, err);
    }
  });
}
