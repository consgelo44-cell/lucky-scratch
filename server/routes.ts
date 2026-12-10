import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  buildCsvReport,
  calculateExpectedClosingCash,
  calculateUnitEconomics,
  canStartPaidPlay,
  evaluateCashReconciliation,
  roundCurrency,
  selectWeightedPrize,
} from '../src/shared/businessLogic.ts';
import type {
  BranchRecord,
  LegalAuthorizationRecord,
  PrizeConfigRecord,
  UserRole,
} from '../src/shared/types.ts';
import {
  exportDatabaseSnapshot,
  restoreDatabaseSnapshot,
  runInTransaction,
  type AppDatabase,
} from './db.ts';
import {
  broadcastAppEvent,
  registerSseClient,
  resolveTopicsForMutationPath,
} from './events.ts';
import {
  addMoney,
  resolveDateRangeBounds,
  subtractMoney,
} from '../src/shared/financeHelpers.ts';
import {
  calculateStockValue,
  validateMovementSign,
} from '../src/shared/inventoryHelpers.ts';
import {
  mapCapitalTypeToLedger,
  mapExpenseSourceToAccount,
  mapPaymentMethodToAccount,
  postLedgerEntry,
} from './financeLedger.ts';
import { isSmtpConfigured, sendPasswordResetEmail, sendVerificationEmail } from './mailer.ts';
import { buildPdfReportBuffer } from './pdf.ts';
import {
  consumeSpinAuthorizationOrThrow,
  recordBlockedSpinAttempt,
} from './spinLock.ts';
import {
  assertBranchAccess,
  buildSafeAppOrigin,
  clearSessionCookie,
  createAuthMiddleware,
  createPersistentRateLimiter,
  createRateLimiter,
  createSessionToken,
  createSmartNotification,
  generateResetToken,
  generateVerificationCode,
  hashPassword,
  hashResetToken,
  hashVerificationCode,
  loadAuthUserById,
  needsPasswordRehash,
  parseCookieHeader,
  requireRole,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  userCanAccessBranch,
  verifyPassword,
  verifySessionTokenFormat,
  verifyVerificationCode,
  writeAuditLog,
  type AuthedRequest,
} from './security.ts';
import { clearAndResetForProduction, isDemoModeEnabled, seedDevelopmentDemoData } from './seed.ts';

function getSetting(appDb: AppDatabase, key: string, fallback = ''): string {
  const row = appDb.sqlite
    .prepare('SELECT value FROM system_settings WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row ? row.value : fallback;
}

const AUTO_SLICE_PALETTE = [
  '#0F766E',
  '#0369A1',
  '#B45309',
  '#7C3AED',
  '#BE123C',
  '#15803D',
  '#C2410C',
  '#0E7490',
  '#4338CA',
  '#A21CAF',
];

const MAX_WHEEL_SLICES = 24;

interface WheelAutoAddConfig {
  enabled: boolean;
  targetGameId: number | null;
  defaultProbability: number;
  applyOnNewProduct: boolean;
  applyOnStockReceive: boolean;
  applyOnTransferReceive: boolean;
}

function getWheelAutoAddSettings(sqlite: AppDatabase['sqlite']): WheelAutoAddConfig {
  const read = (key: string, fallback: string) => {
    const row = sqlite
      .prepare('SELECT value FROM system_settings WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row ? row.value : fallback;
  };
  const rawTarget = read('wheel_auto_add_target_game_id', '');
  const parsedTarget = rawTarget ? Number(rawTarget) : null;
  const rawProb = Number(read('wheel_auto_add_probability', '5'));
  const defaultProbability =
    Number.isFinite(rawProb) && rawProb > 0 && rawProb <= 50 ? roundCurrency(rawProb) : 5;

  return {
    enabled: read('wheel_auto_add_enabled', 'true') === 'true',
    targetGameId:
      parsedTarget && Number.isInteger(parsedTarget) && parsedTarget > 0 ? parsedTarget : null,
    defaultProbability,
    applyOnNewProduct: read('wheel_auto_add_on_new_product', 'true') === 'true',
    applyOnStockReceive: read('wheel_auto_add_on_stock_receive', 'true') === 'true',
    applyOnTransferReceive: read('wheel_auto_add_on_transfer_receive', 'true') === 'true',
  };
}

function saveWheelAutoAddSettings(
  sqlite: AppDatabase['sqlite'],
  next: WheelAutoAddConfig
): void {
  const upsert = sqlite.prepare(
    `INSERT OR REPLACE INTO system_settings (key, value) VALUES (?, ?)`
  );
  upsert.run('wheel_auto_add_enabled', next.enabled ? 'true' : 'false');
  upsert.run('wheel_auto_add_target_game_id', next.targetGameId ? String(next.targetGameId) : '');
  upsert.run('wheel_auto_add_probability', String(roundCurrency(next.defaultProbability)));
  upsert.run('wheel_auto_add_on_new_product', next.applyOnNewProduct ? 'true' : 'false');
  upsert.run('wheel_auto_add_on_stock_receive', next.applyOnStockReceive ? 'true' : 'false');
  upsert.run('wheel_auto_add_on_transfer_receive', next.applyOnTransferReceive ? 'true' : 'false');
}

function pickNextSliceColor(existingColors: string[]): string {
  const counts = new Map<string, number>();
  for (const hex of AUTO_SLICE_PALETTE) counts.set(hex, 0);
  for (const c of existingColors) {
    const key = c.toUpperCase();
    if (counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const lastColor = existingColors[existingColors.length - 1]?.toUpperCase() ?? '';
  let best = AUTO_SLICE_PALETTE[0];
  let bestCount = Number.POSITIVE_INFINITY;
  for (const hex of AUTO_SLICE_PALETTE) {
    const count = counts.get(hex) ?? 0;
    const penalty = hex === lastColor ? 0.5 : 0;
    if (count + penalty < bestCount) {
      bestCount = count + penalty;
      best = hex;
    }
  }
  return best;
}

function ensureProductOnWheel(
  sqlite: AppDatabase['sqlite'],
  opts: {
    gameId: number;
    productId: number;
    name: string;
    category: string;
    unitCost: number;
    probabilityPercent: number;
    colorHex?: string;
    isConsolation?: boolean;
    userId: number;
    triggerLabel: string;
  }
): { added: boolean; gameName: string } {
  const targetGame = sqlite
    .prepare('SELECT id, branch_id, name FROM games WHERE id = ?')
    .get(opts.gameId) as { id: number; branch_id: number | null; name: string } | undefined;
  if (!targetGame) {
    throw Object.assign(new Error('Target Roleta game not found.'), { statusCode: 404 });
  }

  const existingPrizes = sqlite
    .prepare(
      `SELECT * FROM prizes
       WHERE game_id = ? AND is_active = 1
       ORDER BY sort_order ASC, id ASC`
    )
    .all(targetGame.id) as Record<string, unknown>[];

  // Never duplicate a product that already has an active slice on this wheel
  if (existingPrizes.some((p) => p.product_id !== null && Number(p.product_id) === opts.productId)) {
    return { added: false, gameName: targetGame.name };
  }
  if (existingPrizes.length >= MAX_WHEEL_SLICES) {
    return { added: false, gameName: targetGame.name };
  }

  const newSliceProb = Math.min(95, Math.max(0.5, roundCurrency(opts.probabilityPercent)));
  const rebalancedExisting = existingPrizes.map((p) => ({
    productId: p.product_id === null ? null : Number(p.product_id),
    name: String(p.name),
    category: String(p.category),
    colorHex: String(p.color_hex),
    unitCost: Number(p.unit_cost),
    probabilityPercent: Number(p.probability_percent),
    isConsolation: Number(p.is_consolation) === 1,
  }));

  if (rebalancedExisting.length > 0) {
    let largestIdx = 0;
    for (let i = 1; i < rebalancedExisting.length; i++) {
      if (rebalancedExisting[i].probabilityPercent > rebalancedExisting[largestIdx].probabilityPercent) {
        largestIdx = i;
      }
    }
    const currentSum = roundCurrency(
      rebalancedExisting.reduce((acc, s) => acc + s.probabilityPercent, 0)
    );
    const targetRemaining = roundCurrency(100 - newSliceProb);

    if (
      rebalancedExisting[largestIdx].probabilityPercent >= newSliceProb + 1 &&
      Math.abs(currentSum - 100) <= 0.05
    ) {
      rebalancedExisting[largestIdx].probabilityPercent = roundCurrency(
        rebalancedExisting[largestIdx].probabilityPercent - newSliceProb
      );
    } else if (currentSum > 0) {
      const factor = targetRemaining / currentSum;
      let scaledSum = 0;
      rebalancedExisting.forEach((s) => {
        s.probabilityPercent = Math.max(0.5, roundCurrency(s.probabilityPercent * factor));
        scaledSum = roundCurrency(scaledSum + s.probabilityPercent);
      });
      const diff = roundCurrency(targetRemaining - scaledSum);
      rebalancedExisting[largestIdx].probabilityPercent = Math.max(
        0.5,
        roundCurrency(rebalancedExisting[largestIdx].probabilityPercent + diff)
      );
      // Final safety pass if clamping left a tiny rounding delta
      const postSum = roundCurrency(
        rebalancedExisting.reduce((acc, s) => acc + s.probabilityPercent, 0)
      );
      const postDiff = roundCurrency(targetRemaining - postSum);
      if (Math.abs(postDiff) > 0.001) {
        rebalancedExisting[largestIdx].probabilityPercent = roundCurrency(
          rebalancedExisting[largestIdx].probabilityPercent + postDiff
        );
      }
    }
  }

  const chosenColor =
    opts.colorHex ?? pickNextSliceColor(rebalancedExisting.map((s) => s.colorHex));
  const chosenConsolation =
    opts.isConsolation !== undefined
      ? opts.isConsolation
      : opts.category.toLowerCase().includes('consolation');

  sqlite.prepare('UPDATE prizes SET is_active = 0 WHERE game_id = ?').run(targetGame.id);

  const insPrize = sqlite.prepare(
    `INSERT INTO prizes (game_id, product_id, name, category, color_hex, unit_cost, probability_percent, is_consolation, is_active, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  );

  rebalancedExisting.forEach((s, idx) => {
    insPrize.run(
      targetGame.id,
      s.productId,
      s.name,
      s.category,
      s.colorHex,
      s.unitCost,
      s.probabilityPercent,
      s.isConsolation ? 1 : 0,
      idx + 1
    );
  });

  const newSliceProbFinal = rebalancedExisting.length === 0 ? 100 : newSliceProb;

  insPrize.run(
    targetGame.id,
    opts.productId,
    opts.name.trim(),
    opts.category.trim(),
    chosenColor,
    roundCurrency(opts.unitCost),
    newSliceProbFinal,
    chosenConsolation ? 1 : 0,
    rebalancedExisting.length + 1
  );

  writeAuditLog(sqlite, {
    userId: opts.userId,
    branchId: targetGame.branch_id,
    action: 'PRIZE_AUTO_ADDED',
    entityType: 'GAME',
    entityId: targetGame.id,
    details: `${opts.triggerLabel}: Auto-added "${opts.name.trim()}" (${newSliceProbFinal}%) to "${targetGame.name}" and rebalanced slices to 100.00%`,
  });

  return { added: true, gameName: targetGame.name };
}

function resolveAutoAddTargetGameIds(
  sqlite: AppDatabase['sqlite'],
  cfg: WheelAutoAddConfig,
  locationType?: 'WAREHOUSE' | 'BRANCH',
  locationId?: number
): number[] {
  if (cfg.targetGameId) {
    const exists = sqlite
      .prepare('SELECT id FROM games WHERE id = ? AND is_active = 1')
      .get(cfg.targetGameId) as { id: number } | undefined;
    return exists ? [exists.id] : [];
  }
  if (locationType === 'BRANCH' && locationId) {
    const rows = sqlite
      .prepare(
        `SELECT id FROM games WHERE is_active = 1 AND (branch_id = ? OR branch_id IS NULL) ORDER BY id ASC`
      )
      .all(locationId) as { id: number }[];
    return rows.map((r) => r.id);
  }
  // Warehouse or unspecified location: sync into all active Roleta wheels
  const rows = sqlite
    .prepare(`SELECT id FROM games WHERE is_active = 1 ORDER BY id ASC`)
    .all() as { id: number }[];
  return rows.map((r) => r.id);
}

function autoAddProductByRule(
  sqlite: AppDatabase['sqlite'],
  opts: {
    trigger: 'new_product' | 'stock_receive' | 'transfer_receive';
    productId: number;
    locationType?: 'WAREHOUSE' | 'BRANCH';
    locationId?: number;
    userId: number;
    skipGameIds?: number[];
  }
): string[] {
  const cfg = getWheelAutoAddSettings(sqlite);
  if (!cfg.enabled) return [];
  if (opts.trigger === 'new_product' && !cfg.applyOnNewProduct) return [];
  if (opts.trigger === 'stock_receive' && !cfg.applyOnStockReceive) return [];
  if (opts.trigger === 'transfer_receive' && !cfg.applyOnTransferReceive) return [];

  const prod = sqlite
    .prepare('SELECT id, name, category, unit_cost, is_active FROM products WHERE id = ?')
    .get(opts.productId) as
    | { id: number; name: string; category: string; unit_cost: number; is_active: number }
    | undefined;
  if (!prod || prod.is_active !== 1) return [];

  const targetIds = resolveAutoAddTargetGameIds(sqlite, cfg, opts.locationType, opts.locationId);
  const skip = new Set(opts.skipGameIds ?? []);
  const addedNames: string[] = [];
  const labelMap = {
    new_product: 'New inventory item',
    stock_receive: 'Stock received',
    transfer_receive: 'Transfer received',
  };

  for (const gameId of targetIds) {
    if (skip.has(gameId)) continue;
    const res = ensureProductOnWheel(sqlite, {
      gameId,
      productId: prod.id,
      name: prod.name,
      category: prod.category,
      unitCost: prod.unit_cost,
      probabilityPercent: cfg.defaultProbability,
      userId: opts.userId,
      triggerLabel: labelMap[opts.trigger],
    });
    if (res.added) addedNames.push(res.gameName);
  }
  return addedNames;
}

function handleRouteError(res: Response, err: unknown) {
  if (err instanceof z.ZodError) {
    return res.status(400).json({
      error: err.issues[0]?.message || 'Invalid request data.',
      issues: err.issues,
    });
  }
  const status = (err as { statusCode?: number }).statusCode || 400;
  const code = (err as { code?: string }).code;
  const message = err instanceof Error ? err.message : 'Unexpected server error.';
  return res.status(status).json(code ? { error: message, code } : { error: message });
}

function getLatestLegalForBranch(
  appDb: AppDatabase,
  branchId: number
): LegalAuthorizationRecord | null {
  const row = appDb.sqlite
    .prepare(
      `SELECT l.*, b.name as branch_name, u.full_name as verified_by_name
       FROM legal_authorizations l
       LEFT JOIN branches b ON b.id = l.branch_id
       LEFT JOIN users u ON u.id = l.verified_by_user_id
       WHERE l.branch_id = ? OR l.branch_id IS NULL
       ORDER BY CASE WHEN l.branch_id = ? THEN 0 ELSE 1 END,
                CASE WHEN l.status = 'VERIFIED' THEN 0 ELSE 1 END,
                l.id DESC
       LIMIT 1`
    )
    .get(branchId, branchId) as Record<string, unknown> | undefined;

  if (!row) return null;
  return {
    id: Number(row.id),
    branchId: row.branch_id === null ? null : Number(row.branch_id),
    branchName: (row.branch_name as string | null) ?? 'All Branches',
    title: String(row.title),
    issuingAuthority: String(row.issuing_authority),
    referenceNumber: String(row.reference_number),
    validFrom: String(row.valid_from),
    validUntil: String(row.valid_until),
    approvedRulesSummary: String(row.approved_rules_summary),
    documentNotes: String(row.document_notes),
    status: row.status as LegalAuthorizationRecord['status'],
    verifiedByUserId: row.verified_by_user_id === null ? null : Number(row.verified_by_user_id),
    verifiedByName: (row.verified_by_name as string | null) ?? null,
    verifiedAt: (row.verified_at as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

function loadPrizesForGame(
  appDb: AppDatabase,
  gameId: number,
  branchId: number | null
): PrizeConfigRecord[] {
  const rows = appDb.sqlite
    .prepare(
      `SELECT p.*, pr.name as product_name,
              COALESCE(i.quantity, 0) as available_stock
       FROM prizes p
       LEFT JOIN products pr ON pr.id = p.product_id
       LEFT JOIN inventory i
         ON i.product_id = p.product_id
        AND i.location_type = 'BRANCH'
        AND i.location_id = ?
       WHERE p.game_id = ?
       ORDER BY p.sort_order ASC, p.id ASC`
    )
    .all(branchId ?? -1, gameId) as Record<string, unknown>[];

  return rows.map((r) => ({
    id: Number(r.id),
    gameId: Number(r.game_id),
    productId: r.product_id === null ? null : Number(r.product_id),
    productName: (r.product_name as string | null) ?? null,
    name: String(r.name),
    category: String(r.category),
    colorHex: String(r.color_hex),
    unitCost: Number(r.unit_cost),
    probabilityPercent: Number(r.probability_percent),
    isConsolation: Number(r.is_consolation) === 1,
    isActive: Number(r.is_active) === 1,
    availableStock: Number(r.available_stock ?? 0),
    sortOrder: Number(r.sort_order),
  }));
}

function loadBranchById(appDb: AppDatabase, branchId: number): BranchRecord | null {
  const row = appDb.sqlite
    .prepare(
      `SELECT b.*, u.full_name as manager_name
       FROM branches b
       LEFT JOIN users u ON u.id = b.manager_user_id
       WHERE b.id = ?`
    )
    .get(branchId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: Number(row.id),
    code: String(row.code),
    name: String(row.name),
    address: String(row.address),
    contactPhone: String(row.contact_phone),
    managerUserId: row.manager_user_id === null ? null : Number(row.manager_user_id),
    managerName: (row.manager_name as string | null) ?? null,
    openingDate: String(row.opening_date),
    status: row.status as BranchRecord['status'],
    inventoryModel: row.inventory_model as BranchRecord['inventoryModel'],
    dailyExpenseBudget: Number(row.daily_expense_budget),
    lowCashThreshold: Number(row.low_cash_threshold),
    isOnline: Number(row.is_online) === 1,
    lastHeartbeatAt: (row.last_heartbeat_at as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

function getCashSessionTotals(appDb: AppDatabase, sessionId: number) {
  const payRow = appDb.sqlite
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN payment_method = 'CASH' AND status != 'FAILED' THEN amount ELSE 0 END), 0) as cash_payments,
         COALESCE(SUM(CASE WHEN payment_method = 'GCASH' AND status = 'COMPLETED' THEN amount ELSE 0 END), 0) as gcash_payments,
         COALESCE(SUM(CASE WHEN payment_method = 'OTHER' AND status = 'COMPLETED' THEN amount ELSE 0 END), 0) as other_payments
       FROM payments
       WHERE cash_session_id = ?`
    )
    .get(sessionId) as {
    cash_payments: number;
    gcash_payments: number;
    other_payments: number;
  };

  const session = appDb.sqlite
    .prepare('SELECT branch_id, opening_cash, opened_at, closed_at FROM cash_sessions WHERE id = ?')
    .get(sessionId) as {
    branch_id: number;
    opening_cash: number;
    opened_at: string;
    closed_at: string | null;
  };

  const endTime = session.closed_at ?? new Date().toISOString();

  const expRow = appDb.sqlite
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as total
       FROM expenses
       WHERE branch_id = ? AND payment_source = 'CASH_DRAWER'
         AND created_at >= ? AND created_at <= ?`
    )
    .get(session.branch_id, session.opened_at, endTime) as { total: number };

  const refRow = appDb.sqlite
    .prepare(
      `SELECT COALESCE(SUM(r.amount), 0) as total
       FROM refunds r
       JOIN payments p ON p.id = r.payment_id
       WHERE p.cash_session_id = ? AND p.payment_method = 'CASH'`
    )
    .get(sessionId) as { total: number };

  const handRow = appDb.sqlite
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as total
       FROM cash_handovers
       WHERE cash_session_id = ?`
    )
    .get(sessionId) as { total: number };

  const expectedClosingCash = calculateExpectedClosingCash({
    openingCash: Number(session.opening_cash),
    cashPaymentsTotal: Number(payRow.cash_payments),
    cashExpensesTotal: Number(expRow.total),
    cashRefundsTotal: Number(refRow.total),
    cashHandoversTotal: Number(handRow.total),
  });

  return {
    cashPaymentsTotal: roundCurrency(Number(payRow.cash_payments)),
    gcashPaymentsTotal: roundCurrency(Number(payRow.gcash_payments)),
    otherPaymentsTotal: roundCurrency(Number(payRow.other_payments)),
    cashExpensesTotal: roundCurrency(Number(expRow.total)),
    cashRefundsTotal: roundCurrency(Number(refRow.total)),
    cashHandoversTotal: roundCurrency(Number(handRow.total)),
    expectedClosingCash,
  };
}

export function registerApiRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);
  const authRateLimit = createPersistentRateLimiter(sqlite, 'auth_public', 30, 60_000);
  const spinRateLimit = createRateLimiter(120, 60_000);

  app.use('/api', express.json({ limit: '5mb' }));

  // Automatically broadcast live-sync events across all connected dashboards/tablets on every successful mutation
  app.use('/api', (req: Request, res: Response, next) => {
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE') {
      const fullPath = req.originalUrl.split('?')[0];
      res.on('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          const topics = resolveTopicsForMutationPath(fullPath);
          if (topics.length > 0) {
            broadcastAppEvent(topics, fullPath);
          }
        }
      });
    }
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, serverTime: new Date().toISOString() });
  });

  app.get('/api/events', requireAuth, (req: AuthedRequest, res: Response) => {
    registerSseClient(res, req.authUser!.id);
  });

  // ---------------------------------------------------------------------------
  // AUTHENTICATION, EMAIL VERIFICATION & BOOTSTRAP
  // ---------------------------------------------------------------------------
  const EMAIL_VERIFICATION_TTL_MINUTES = 10;
  const PASSWORD_RESET_TTL_MINUTES = 15;
  const EMAIL_VERIFICATION_MAX_ATTEMPTS = 5;

  async function issueEmailVerificationCode(params: {
    userId: number;
    email: string;
    fullName: string;
    role: UserRole;
  }) {
    const normalizedEmail = params.email.trim().toLowerCase();
    const code = generateVerificationCode();
    const codeHash = hashVerificationCode(code);
    const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TTL_MINUTES * 60 * 1000).toISOString();

    runInTransaction(sqlite, () => {
      sqlite
        .prepare(
          `UPDATE email_verification_codes
           SET used_at = datetime('now')
           WHERE user_id = ? AND used_at IS NULL`
        )
        .run(params.userId);
      sqlite
        .prepare(
          `INSERT INTO email_verification_codes (user_id, email, code_hash, expires_at)
           VALUES (?, ?, ?, ?)`
        )
        .run(params.userId, normalizedEmail, codeHash, expiresAt);
    });

    const businessName = getSetting(appDb, 'business_name', 'Roletang Swerte');
    const delivery = await sendVerificationEmail({
      to: normalizedEmail,
      fullName: params.fullName,
      role: params.role,
      code,
      businessName,
      expiresMinutes: EMAIL_VERIFICATION_TTL_MINUTES,
    });

    return {
      email: normalizedEmail,
      role: params.role,
      expiresAt,
      delivered: delivery.delivered,
      deliveryMode: delivery.deliveryMode,
      ...(delivery.warning ? { warning: delivery.warning } : {}),
    };
  }

  app.get('/api/auth/status', (req: Request, res: Response) => {
    const cnt = sqlite.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
    const demoMode = isDemoModeEnabled();
    const publicBranches = sqlite
      .prepare(`SELECT id, code, name FROM branches WHERE status != 'CLOSED' ORDER BY id ASC`)
      .all() as { id: number; code: string; name: string }[];

    let hasActiveSession = false;
    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME]?.trim() || '';
    if (cookieToken && verifySessionTokenFormat(cookieToken)) {
      const tokenHash = crypto.createHash('sha256').update(cookieToken).digest('hex');
      const activeRow = sqlite
        .prepare(
          `SELECT s.id FROM sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.is_active = 1
           LIMIT 1`
        )
        .get(tokenHash);
      hasActiveSession = Boolean(activeRow);
    }

    res.json({
      needsOwnerBootstrap: cnt.cnt === 0,
      demoModeEnabled: demoMode,
      isDemoData: getSetting(appDb, 'is_demo_data') === 'true',
      businessName: getSetting(appDb, 'business_name', 'Roletang Swerte'),
      smtpConfigured: isSmtpConfigured(),
      hasActiveSession,
      publicBranches,
    });
  });

  app.post('/api/auth/register', authRateLimit, async (req: Request, res: Response) => {
    try {
      if (req.body && typeof req.body === 'object' && req.body.role === 'CASHIER') {
        return res.status(400).json({
          error:
            'Cashier accounts cannot self-register. Please ask your Branch Manager or Super Admin to create your credentials.',
        });
      }
      const schema = z.object({
        fullName: z.string().trim().min(2, 'Full name is required.').max(120),
        email: z.string().trim().email('Please enter a valid email address.'),
        password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
        role: z.literal('MANAGER', {
          error: 'Only Branch Manager accounts can register on the login page.',
        }).default('MANAGER'),
        branchId: z.number().int().positive('Please select a branch.'),
      });
      const data = schema.parse(req.body);
      const normalizedEmail = data.email.toLowerCase();

      const branchRow = sqlite
        .prepare(`SELECT id, name, status FROM branches WHERE id = ? AND status != 'CLOSED'`)
        .get(data.branchId) as { id: number; name: string; status: string } | undefined;
      if (!branchRow) {
        return res.status(400).json({ error: 'Selected branch is not available for registration.' });
      }

      const existingUser = sqlite
        .prepare('SELECT id FROM users WHERE email = ?')
        .get(normalizedEmail) as { id: number } | undefined;
      if (existingUser) {
        return res.status(409).json({ error: 'An account with this email address already exists.' });
      }

      const createdUserId = runInTransaction(sqlite, () => {
        const pwHash = hashPassword(data.password);
        const id = Number(
          sqlite
            .prepare(
              `INSERT INTO users (email, full_name, password_hash, role, is_active, email_verified, approval_status, can_view_consolidated)
               VALUES (?, ?, ?, ?, 1, 0, 'PENDING', 0)`
            )
            .run(normalizedEmail, data.fullName, pwHash, data.role).lastInsertRowid
        );

        sqlite
          .prepare('INSERT OR IGNORE INTO user_branches (user_id, branch_id) VALUES (?, ?)')
          .run(id, branchRow.id);

        createSmartNotification(sqlite, {
          branchId: branchRow.id,
          severity: 'WARNING',
          category: 'APPROVAL',
          dedupKey: `user-approval-${id}`,
          title: 'New Account Awaiting Approval',
          message: `${data.fullName} (${data.role}) registered for ${branchRow.name} and needs Super Admin approval.`,
        });

        writeAuditLog(sqlite, {
          userId: id,
          branchId: branchRow.id,
          action: 'USER_REGISTERED',
          entityType: 'USER',
          entityId: id,
          details: `Self-registered ${data.role} account (${normalizedEmail}) for ${branchRow.name} (pending email verification & Super Admin approval)`,
        });

        return id;
      });

      const verification = await issueEmailVerificationCode({
        userId: createdUserId,
        email: normalizedEmail,
        fullName: data.fullName,
        role: data.role,
      });

      res.status(201).json({
        requiresEmailVerification: true,
        pendingApproval: true,
        message:
          'Account registered! Enter the 6-digit verification code next. Super Admin approval is required before signing in.',
        ...verification,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/auth/bootstrap-owner', authRateLimit, async (req: Request, res: Response) => {
    try {
      const schema = z.object({
        email: z.string().email(),
        fullName: z.string().min(2).max(120),
        password: z.string().min(8).max(128),
        businessName: z.string().min(2).max(120).optional(),
      });
      const data = schema.parse(req.body);
      const normalizedEmail = data.email.trim().toLowerCase();
      const trimmedName = data.fullName.trim();

      const ownerId = runInTransaction(sqlite, () => {
        const cnt = sqlite.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
        if (cnt.cnt > 0) {
          throw Object.assign(new Error('Owner account already initialized.'), { statusCode: 409 });
        }
        const pwHash = hashPassword(data.password);
        const createdId = Number(
          sqlite
            .prepare(
              `INSERT INTO users (email, full_name, password_hash, role, is_active, email_verified, can_view_consolidated)
               VALUES (?, ?, ?, 'OWNER', 1, 0, 1)`
            )
            .run(normalizedEmail, trimmedName, pwHash).lastInsertRowid
        );

        sqlite
          .prepare(
            `INSERT OR IGNORE INTO warehouses (code, name, address) VALUES ('WH-CENTRAL', 'Central Warehouse', '')`
          )
          .run();

        if (data.businessName) {
          sqlite
            .prepare(`INSERT OR REPLACE INTO system_settings (key, value) VALUES ('business_name', ?)`)
            .run(data.businessName.trim());
        }

        writeAuditLog(sqlite, {
          userId: createdId,
          branchId: null,
          action: 'OWNER_BOOTSTRAP',
          entityType: 'USER',
          entityId: createdId,
          details: `Initial Owner account claimed by ${normalizedEmail} (pending email verification)`,
        });

        return createdId;
      });

      const verification = await issueEmailVerificationCode({
        userId: ownerId,
        email: normalizedEmail,
        fullName: trimmedName,
        role: 'OWNER',
      });

      res.status(201).json({
        requiresEmailVerification: true,
        message: 'Owner account created. Enter the 6-digit verification code sent to your email.',
        ...verification,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/auth/seed-demo', authRateLimit, (_req: Request, res: Response) => {
    try {
      if (!isDemoModeEnabled()) {
        return res.status(403).json({ error: 'Demo seeding is disabled in production mode.' });
      }
      const seeded = seedDevelopmentDemoData(sqlite);
      res.json({ seeded });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  const LOGIN_MAX_FAILED_ATTEMPTS = 5;
  const LOGIN_LOCKOUT_MINUTES = 15;

  function resolveAppOrigin(req: Request): string {
    return buildSafeAppOrigin(req);
  }

  async function issuePasswordResetCode(params: {
    userId: number;
    email: string;
    fullName: string;
    role: UserRole;
    appOrigin?: string;
  }) {
    const normalizedEmail = params.email.trim().toLowerCase();
    const code = generateVerificationCode();
    const codeHash = hashVerificationCode(code);
    const resetToken = generateResetToken();
    const tokenHash = hashResetToken(resetToken);
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000).toISOString();

    runInTransaction(sqlite, () => {
      sqlite
        .prepare(
          `UPDATE password_reset_codes
           SET used_at = datetime('now')
           WHERE user_id = ? AND used_at IS NULL`
        )
        .run(params.userId);
      sqlite
        .prepare(
          `INSERT INTO password_reset_codes (user_id, email, code_hash, token_hash, expires_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(params.userId, normalizedEmail, codeHash, tokenHash, expiresAt);
    });

    const resetUrl = params.appOrigin
      ? `${params.appOrigin.replace(/\/+$/, '')}/reset-password?token=${encodeURIComponent(resetToken)}&email=${encodeURIComponent(normalizedEmail)}`
      : undefined;

    const businessName = getSetting(appDb, 'business_name', 'Roletang Swerte');
    const delivery = await sendPasswordResetEmail({
      to: normalizedEmail,
      fullName: params.fullName,
      role: params.role,
      code,
      resetUrl,
      resetToken,
      businessName,
      expiresMinutes: PASSWORD_RESET_TTL_MINUTES,
    });

    return {
      email: normalizedEmail,
      role: params.role,
      expiresAt,
      delivered: delivery.delivered,
      deliveryMode: delivery.deliveryMode,
      ...(delivery.warning ? { warning: delivery.warning } : {}),
    };
  }

  app.post('/api/auth/login', authRateLimit, async (req: Request, res: Response) => {
    try {
      const schema = z.object({
        email: z.string().trim().email('Please enter a valid email address.'),
        password: z.string().min(1),
        rememberMe: z.boolean().optional(),
      });
      const { email, password, rememberMe } = schema.parse(req.body);
      const normalizedEmail = email.trim().toLowerCase();
      const ip = req.ip || 'unknown';
      const userAgent = req.get('user-agent') || '';

      const row = sqlite
        .prepare(
          `SELECT id, full_name, role, password_hash, is_active, email_verified,
                  approval_status, failed_login_count, locked_until
           FROM users WHERE email = ?`
        )
        .get(normalizedEmail) as
        | {
            id: number;
            full_name: string;
            role: UserRole;
            password_hash: string;
            is_active: number;
            email_verified: number;
            approval_status: 'PENDING' | 'APPROVED' | 'REJECTED';
            failed_login_count: number;
            locked_until: string | null;
          }
        | undefined;

      if (row && row.locked_until) {
        const lockedUntilMs = new Date(row.locked_until).getTime();
        if (lockedUntilMs > Date.now()) {
          const retryAfterSeconds = Math.max(1, Math.ceil((lockedUntilMs - Date.now()) / 1000));
          sqlite
            .prepare(
              `INSERT INTO login_audits (email, user_id, success, reason, ip_address)
               VALUES (?, ?, 0, 'ACCOUNT_LOCKED', ?)`
            )
            .run(normalizedEmail, row.id, ip);
          return res.status(423).json({
            error: `Account temporarily locked after repeated failed sign-in attempts. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s) or reset your password.`,
            accountLocked: true,
            lockedUntil: row.locked_until,
            retryAfterSeconds,
          });
        }
        // Lock expired -> reset counters
        sqlite
          .prepare('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ?')
          .run(row.id);
        row.failed_login_count = 0;
        row.locked_until = null;
      }

      if (!row || !verifyPassword(password, row.password_hash)) {
        sqlite
          .prepare(
            `INSERT INTO login_audits (email, user_id, success, reason, ip_address)
             VALUES (?, ?, 0, 'INVALID_CREDENTIALS', ?)`
          )
          .run(normalizedEmail, row?.id ?? null, ip);

        const maxFailedAttempts = Math.min(
          20,
          Math.max(
            3,
            Number(getSetting(appDb, 'lockout_max_attempts', String(LOGIN_MAX_FAILED_ATTEMPTS))) ||
              LOGIN_MAX_FAILED_ATTEMPTS
          )
        );
        const lockoutMinutes = Math.min(
          1440,
          Math.max(
            5,
            Number(getSetting(appDb, 'lockout_duration_minutes', String(LOGIN_LOCKOUT_MINUTES))) ||
              LOGIN_LOCKOUT_MINUTES
          )
        );
        const genericInvalidMsg =
          'Invalid email or password. If you signed up with Google, click "Continue with Google" or use "Forgot password?" to set a password.';

        if (row) {
          const nextFailCount = (row.failed_login_count || 0) + 1;
          if (nextFailCount >= maxFailedAttempts) {
            const lockedUntil = new Date(Date.now() + lockoutMinutes * 60 * 1000).toISOString();
            sqlite
              .prepare(
                `UPDATE users
                 SET failed_login_count = ?, locked_until = ?, updated_at = datetime('now')
                 WHERE id = ?`
              )
              .run(nextFailCount, lockedUntil, row.id);

            createSmartNotification(sqlite, {
              branchId: null,
              severity: 'CRITICAL',
              category: 'SECURITY',
              dedupKey: `account-locked-${normalizedEmail}`,
              title: 'Account Temporarily Locked',
              message: `${normalizedEmail} was locked for ${lockoutMinutes} minutes after ${maxFailedAttempts} failed login attempts from ${ip}.`,
            });

            writeAuditLog(sqlite, {
              userId: row.id,
              branchId: null,
              action: 'ACCOUNT_LOCKED',
              entityType: 'USER',
              entityId: row.id,
              details: `Locked ${normalizedEmail} for ${lockoutMinutes}m after ${nextFailCount} failed attempts from ${ip}`,
            });

            return res.status(423).json({
              error: `Too many failed sign-in attempts. Account temporarily locked for ${lockoutMinutes} minutes. Use "Forgot password?" or "Continue with Google" to regain access.`,
              accountLocked: true,
              lockedUntil,
              retryAfterSeconds: lockoutMinutes * 60,
            });
          }

          sqlite
            .prepare('UPDATE users SET failed_login_count = ? WHERE id = ?')
            .run(nextFailCount, row.id);

          if (nextFailCount >= 3) {
            createSmartNotification(sqlite, {
              branchId: null,
              severity: 'CRITICAL',
              category: 'SECURITY',
              dedupKey: `failed-login-${normalizedEmail}`,
              title: 'Repeated Failed Login Attempts',
              message: `Multiple failed sign-in attempts detected for ${normalizedEmail} from ${ip}.`,
            });
          }
        }

        return res.status(401).json({ error: genericInvalidMsg });
      }

      if (row.is_active !== 1) {
        sqlite
          .prepare(
            `INSERT INTO login_audits (email, user_id, success, reason, ip_address)
             VALUES (?, ?, 0, 'ACCOUNT_INACTIVE', ?)`
          )
          .run(normalizedEmail, row.id, ip);
        return res.status(403).json({ error: 'This user account has been deactivated.' });
      }

      if (row.failed_login_count > 0 || row.locked_until) {
        sqlite
          .prepare('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ?')
          .run(row.id);
      }

      if (row.email_verified !== 1) {
        sqlite
          .prepare(
            `INSERT INTO login_audits (email, user_id, success, reason, ip_address)
             VALUES (?, ?, 0, 'EMAIL_UNVERIFIED', ?)`
          )
          .run(normalizedEmail, row.id, ip);

        const verification = await issueEmailVerificationCode({
          userId: row.id,
          email: normalizedEmail,
          fullName: row.full_name,
          role: row.role,
        });

        return res.status(403).json({
          error: 'Please verify your email address before signing in.',
          requiresEmailVerification: true,
          ...verification,
        });
      }

      if (row.approval_status === 'PENDING') {
        sqlite
          .prepare(
            `INSERT INTO login_audits (email, user_id, success, reason, ip_address)
             VALUES (?, ?, 0, 'APPROVAL_PENDING', ?)`
          )
          .run(normalizedEmail, row.id, ip);
        return res.status(403).json({
          error: 'Your account is waiting for Super Admin approval before you can sign in.',
          pendingApproval: true,
          email: normalizedEmail,
          role: row.role,
        });
      }

      if (row.approval_status === 'REJECTED') {
        sqlite
          .prepare(
            `INSERT INTO login_audits (email, user_id, success, reason, ip_address)
             VALUES (?, ?, 0, 'APPROVAL_REJECTED', ?)`
          )
          .run(normalizedEmail, row.id, ip);
        return res.status(403).json({
          error: 'Your account registration was declined by the Super Admin.',
        });
      }

      // Transparently upgrade legacy scrypt hashes to bcrypt after verification
      if (needsPasswordRehash(row.password_hash)) {
        const upgradedHash = hashPassword(password);
        sqlite
          .prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`)
          .run(upgradedHash, row.id);
      }

      sqlite
        .prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`)
        .run(row.id);

      // Regenerate a fresh server-side session token on every successful login
      const session = createSessionToken(sqlite, row.id, {
        userAgent,
        ipAddress: ip,
        rememberMe: Boolean(rememberMe),
      });
      setSessionCookie(req, res, session.token, session.ttlMs);
      const user = loadAuthUserById(sqlite, row.id);

      sqlite
        .prepare(
          `INSERT INTO login_audits (email, user_id, success, reason, ip_address)
           VALUES (?, ?, 1, 'SUCCESS', ?)`
        )
        .run(normalizedEmail, row.id, ip);

      writeAuditLog(sqlite, {
        userId: row.id,
        branchId: user?.branchIds[0] ?? null,
        action: 'USER_LOGIN',
        entityType: 'USER',
        entityId: row.id,
        details: `Signed in (${user?.role}${rememberMe ? ', extended session' : ''})`,
      });

      res.json({ token: session.token, expiresAt: session.expiresAt, user });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/auth/verify-email', authRateLimit, (req: Request, res: Response) => {
    try {
      const schema = z.object({
        email: z.string().trim().email('Please enter a valid email address.'),
        code: z.string().trim().regex(/^\d{6}$/, 'Verification code must be 6 digits.'),
      });
      const { email, code } = schema.parse(req.body);
      const normalizedEmail = email.trim().toLowerCase();
      const ip = req.ip || 'unknown';

      const userRow = sqlite
        .prepare(
          'SELECT id, role, is_active, email_verified, approval_status FROM users WHERE email = ?'
        )
        .get(normalizedEmail) as
        | {
            id: number;
            role: UserRole;
            is_active: number;
            email_verified: number;
            approval_status: 'PENDING' | 'APPROVED' | 'REJECTED';
          }
        | undefined;

      if (!userRow || userRow.is_active !== 1) {
        return res.status(400).json({ error: 'Invalid or expired verification code.' });
      }

      if (userRow.email_verified === 1) {
        return res.status(400).json({ error: 'This email address is already verified. Please sign in.' });
      }

      const codeRow = sqlite
        .prepare(
          `SELECT id, code_hash, expires_at, attempts
           FROM email_verification_codes
           WHERE user_id = ? AND email = ? AND used_at IS NULL
           ORDER BY id DESC LIMIT 1`
        )
        .get(userRow.id, normalizedEmail) as
        | { id: number; code_hash: string; expires_at: string; attempts: number }
        | undefined;

      if (!codeRow) {
        return res.status(400).json({ error: 'No active verification code found. Request a new code.' });
      }

      if (new Date(codeRow.expires_at).getTime() <= Date.now()) {
        sqlite
          .prepare(`UPDATE email_verification_codes SET used_at = datetime('now') WHERE id = ?`)
          .run(codeRow.id);
        return res.status(400).json({ error: 'Verification code has expired. Please request a new code.' });
      }

      if (codeRow.attempts >= EMAIL_VERIFICATION_MAX_ATTEMPTS) {
        return res.status(429).json({
          error: 'Too many invalid code attempts. Please request a new verification code.',
        });
      }

      if (!verifyVerificationCode(code, codeRow.code_hash)) {
        const nextAttempts = codeRow.attempts + 1;
        sqlite
          .prepare('UPDATE email_verification_codes SET attempts = ? WHERE id = ?')
          .run(nextAttempts, codeRow.id);
        const remaining = Math.max(0, EMAIL_VERIFICATION_MAX_ATTEMPTS - nextAttempts);
        return res.status(400).json({
          error:
            remaining > 0
              ? `Invalid verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
              : 'Invalid verification code. Please request a new code.',
        });
      }

      const result = runInTransaction(sqlite, () => {
        sqlite
          .prepare(
            `UPDATE email_verification_codes
             SET used_at = datetime('now')
             WHERE user_id = ? AND used_at IS NULL`
          )
          .run(userRow.id);

        sqlite
          .prepare(
            `UPDATE users
             SET email_verified = 1, email_verified_at = datetime('now'),
                 failed_login_count = 0, locked_until = NULL,
                 updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(userRow.id);

        const loadedUser = loadAuthUserById(sqlite, userRow.id)!;

        writeAuditLog(sqlite, {
          userId: userRow.id,
          branchId: loadedUser.branchIds[0] ?? null,
          action: 'EMAIL_VERIFIED',
          entityType: 'USER',
          entityId: userRow.id,
          details: `Verified email address for ${normalizedEmail} (${loadedUser.role})`,
        });

        if (userRow.approval_status !== 'APPROVED') {
          return { pendingApproval: true as const, status: userRow.approval_status, user: loadedUser };
        }

        const createdSession = createSessionToken(sqlite, userRow.id, {
          userAgent: req.get('user-agent') || '',
          ipAddress: ip,
        });

        sqlite
          .prepare(
            `INSERT INTO login_audits (email, user_id, success, reason, ip_address)
             VALUES (?, ?, 1, 'EMAIL_VERIFIED_LOGIN', ?)`
          )
          .run(normalizedEmail, userRow.id, ip);

        return { pendingApproval: false as const, session: createdSession, user: loadedUser };
      });

      if (result.pendingApproval) {
        if (result.status === 'REJECTED') {
          return res.status(403).json({
            error: 'Email verified, but this account request was declined by the Super Admin.',
          });
        }
        return res.json({
          pendingApproval: true,
          email: normalizedEmail,
          role: userRow.role,
          message:
            'Email verified! Your account is now waiting for Super Admin approval before you can sign in.',
        });
      }

      sqlite
        .prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`)
        .run(userRow.id);
      setSessionCookie(req, res, result.session.token, result.session.ttlMs);
      res.json({
        token: result.session.token,
        expiresAt: result.session.expiresAt,
        user: result.user,
        message: 'Email verified successfully.',
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/auth/resend-verification', authRateLimit, async (req: Request, res: Response) => {
    try {
      const schema = z.object({
        email: z.string().trim().email('Please enter a valid email address.'),
      });
      const { email } = schema.parse(req.body);
      const normalizedEmail = email.trim().toLowerCase();
      const genericMessage =
        'If an unverified account matches that email, a fresh 6-digit verification code has been sent.';

      const userRow = sqlite
        .prepare(
          'SELECT id, full_name, role, is_active, email_verified FROM users WHERE email = ?'
        )
        .get(normalizedEmail) as
        | {
            id: number;
            full_name: string;
            role: UserRole;
            is_active: number;
            email_verified: number;
          }
        | undefined;

      if (!userRow || userRow.is_active !== 1 || userRow.email_verified === 1) {
        return res.json({ ok: true, message: genericMessage });
      }

      const verification = await issueEmailVerificationCode({
        userId: userRow.id,
        email: normalizedEmail,
        fullName: userRow.full_name,
        role: userRow.role,
      });

      writeAuditLog(sqlite, {
        userId: userRow.id,
        branchId: null,
        action: 'EMAIL_VERIFICATION_SENT',
        entityType: 'USER',
        entityId: userRow.id,
        details: `Resent email verification code to ${normalizedEmail} (${verification.deliveryMode})`,
      });

      res.json({
        ok: true,
        message: genericMessage,
        delivered: verification.delivered,
        deliveryMode: verification.deliveryMode,
        expiresAt: verification.expiresAt,
        ...(verification.warning ? { warning: verification.warning } : {}),
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/auth/forgot-password', authRateLimit, async (req: Request, res: Response) => {
    try {
      const schema = z.object({
        email: z.string().trim().email('Please enter a valid email address.'),
      });
      const { email } = schema.parse(req.body);
      const normalizedEmail = email.trim().toLowerCase();
      const genericMessage =
        'If an active account matches that email, a password reset link and 6-digit code have been sent.';

      const userRow = sqlite
        .prepare('SELECT id, full_name, role, is_active FROM users WHERE email = ?')
        .get(normalizedEmail) as
        | { id: number; full_name: string; role: UserRole; is_active: number }
        | undefined;

      if (!userRow || userRow.is_active !== 1) {
        return res.json({ ok: true, message: genericMessage });
      }

      const reset = await issuePasswordResetCode({
        userId: userRow.id,
        email: normalizedEmail,
        fullName: userRow.full_name,
        role: userRow.role,
        appOrigin: resolveAppOrigin(req),
      });

      writeAuditLog(sqlite, {
        userId: userRow.id,
        branchId: null,
        action: 'PASSWORD_RESET_REQUESTED',
        entityType: 'USER',
        entityId: userRow.id,
        details: `Issued password reset link & code for ${normalizedEmail} (${reset.deliveryMode})`,
      });

      res.json({
        ok: true,
        message: genericMessage,
        delivered: reset.delivered,
        deliveryMode: reset.deliveryMode,
        expiresAt: reset.expiresAt,
        ...(reset.warning ? { warning: reset.warning } : {}),
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/auth/reset-password', authRateLimit, (req: Request, res: Response) => {
    try {
      const tokenSchema = z.object({
        token: z.string().trim().min(32, 'Invalid or incomplete password reset link token.').max(256),
        newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(128),
      });
      const codeSchema = z.object({
        email: z.string().trim().email('Please enter a valid email address.'),
        code: z.string().trim().regex(/^\d{6}$/, 'Reset code must be 6 digits.'),
        newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(128),
      });

      const isTokenFlow = typeof req.body?.token === 'string' && req.body.token.trim().length > 0;

      let targetUser:
        | { id: number; email: string; role: UserRole; is_active: number; password_hash: string }
        | undefined;
      let newPassword = '';
      let resetMethod: 'link_token' | 'otp_code' = 'otp_code';

      if (isTokenFlow) {
        const parsed = tokenSchema.parse(req.body);
        newPassword = parsed.newPassword;
        resetMethod = 'link_token';
        const tokenHash = hashResetToken(parsed.token);

        const tokenRow = sqlite
          .prepare(
            `SELECT id, user_id, email, expires_at, used_at
             FROM password_reset_codes
             WHERE token_hash = ?
             ORDER BY id DESC LIMIT 1`
          )
          .get(tokenHash) as
          | { id: number; user_id: number; email: string; expires_at: string; used_at: string | null }
          | undefined;

        if (!tokenRow || tokenRow.used_at !== null) {
          return res.status(400).json({
            error: 'This password reset link is invalid or has already been used. Please request a new one.',
          });
        }

        if (new Date(tokenRow.expires_at).getTime() <= Date.now()) {
          sqlite
            .prepare(`UPDATE password_reset_codes SET used_at = datetime('now') WHERE id = ?`)
            .run(tokenRow.id);
          return res.status(400).json({
            error: 'This password reset link has expired. Please request a new one.',
          });
        }

        targetUser = sqlite
          .prepare('SELECT id, email, role, is_active, password_hash FROM users WHERE id = ?')
          .get(tokenRow.user_id) as
          | { id: number; email: string; role: UserRole; is_active: number; password_hash: string }
          | undefined;

        if (!targetUser || targetUser.is_active !== 1) {
          return res.status(400).json({ error: 'Invalid or expired reset link.' });
        }
      } else {
        const parsed = codeSchema.parse(req.body);
        newPassword = parsed.newPassword;
        const normalizedEmail = parsed.email.trim().toLowerCase();

        targetUser = sqlite
          .prepare('SELECT id, email, role, is_active, password_hash FROM users WHERE email = ?')
          .get(normalizedEmail) as
          | { id: number; email: string; role: UserRole; is_active: number; password_hash: string }
          | undefined;

        if (!targetUser || targetUser.is_active !== 1) {
          return res.status(400).json({ error: 'Invalid or expired reset code.' });
        }

        const codeRow = sqlite
          .prepare(
            `SELECT id, code_hash, expires_at, attempts
             FROM password_reset_codes
             WHERE user_id = ? AND email = ? AND used_at IS NULL
             ORDER BY id DESC LIMIT 1`
          )
          .get(targetUser.id, normalizedEmail) as
          | { id: number; code_hash: string; expires_at: string; attempts: number }
          | undefined;

        if (!codeRow) {
          return res.status(400).json({ error: 'No active reset code found. Request a new code.' });
        }

        if (new Date(codeRow.expires_at).getTime() <= Date.now()) {
          sqlite
            .prepare(`UPDATE password_reset_codes SET used_at = datetime('now') WHERE id = ?`)
            .run(codeRow.id);
          return res.status(400).json({ error: 'Reset code has expired. Please request a new code.' });
        }

        if (codeRow.attempts >= EMAIL_VERIFICATION_MAX_ATTEMPTS) {
          return res.status(429).json({
            error: 'Too many invalid reset attempts. Please request a new code.',
          });
        }

        if (!verifyVerificationCode(parsed.code, codeRow.code_hash)) {
          const nextAttempts = codeRow.attempts + 1;
          sqlite
            .prepare('UPDATE password_reset_codes SET attempts = ? WHERE id = ?')
            .run(nextAttempts, codeRow.id);
          const remaining = Math.max(0, EMAIL_VERIFICATION_MAX_ATTEMPTS - nextAttempts);
          return res.status(400).json({
            error:
              remaining > 0
                ? `Invalid reset code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
                : 'Invalid reset code. Please request a new code.',
          });
        }
      }

      if (verifyPassword(newPassword, targetUser.password_hash)) {
        return res
          .status(400)
          .json({ error: 'Please choose a new password different from your previous password.' });
      }

      const resolvedUser = targetUser;
      runInTransaction(sqlite, () => {
        const nextHash = hashPassword(newPassword);
        sqlite
          .prepare(
            `UPDATE password_reset_codes
             SET used_at = datetime('now')
             WHERE user_id = ? AND used_at IS NULL`
          )
          .run(resolvedUser.id);
        sqlite
          .prepare(
            `UPDATE users
             SET password_hash = ?,
                 email_verified = 1,
                 email_verified_at = COALESCE(email_verified_at, datetime('now')),
                 must_change_password = 0,
                 failed_login_count = 0,
                 locked_until = NULL,
                 updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(nextHash, resolvedUser.id);
        // Revoke all existing sessions for security
        sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(resolvedUser.id);
        writeAuditLog(sqlite, {
          userId: resolvedUser.id,
          branchId: null,
          action: 'PASSWORD_RESET',
          entityType: 'USER',
          entityId: resolvedUser.id,
          details: `Completed password reset via ${resetMethod} for ${resolvedUser.email}; revoked all prior sessions`,
        });
      });

      clearSessionCookie(req, res);
      res.json({
        ok: true,
        message: 'Password updated successfully. Please sign in with your new password.',
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/auth/change-password', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        currentPassword: z.string().optional(),
        newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(128),
      });
      const { currentPassword, newPassword } = schema.parse(req.body);
      const actor = req.authUser!;

      const row = sqlite
        .prepare('SELECT id, password_hash, must_change_password FROM users WHERE id = ?')
        .get(actor.id) as
        | { id: number; password_hash: string; must_change_password: number }
        | undefined;
      if (!row) return res.status(404).json({ error: 'Account not found.' });

      if (row.must_change_password !== 1) {
        if (!currentPassword || !verifyPassword(currentPassword, row.password_hash)) {
          return res.status(400).json({ error: 'Current password is incorrect.' });
        }
      }

      if (verifyPassword(newPassword, row.password_hash)) {
        return res
          .status(400)
          .json({ error: 'New password must be different from your temporary or current password.' });
      }

      const currentTokenHash = req.authToken
        ? crypto.createHash('sha256').update(req.authToken).digest('hex')
        : '';

      runInTransaction(sqlite, () => {
        sqlite
          .prepare(
            `UPDATE users
             SET password_hash = ?, must_change_password = 0, updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(hashPassword(newPassword), actor.id);
        if (currentTokenHash) {
          sqlite
            .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
            .run(actor.id, currentTokenHash);
        }
        writeAuditLog(sqlite, {
          userId: actor.id,
          branchId: actor.branchIds[0] ?? null,
          action: 'PASSWORD_CHANGED',
          entityType: 'USER',
          entityId: actor.id,
          details:
            row.must_change_password === 1
              ? 'Completed required first-login password change'
              : 'Updated account password',
        });
      });

      res.json({ ok: true, user: loadAuthUserById(sqlite, actor.id) });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/auth/sessions', requireAuth, (req: AuthedRequest, res: Response) => {
    const actor = req.authUser!;
    const includeAll = actor.role === 'OWNER' && req.query.scope === 'all';
    const currentHash = req.authToken
      ? crypto.createHash('sha256').update(req.authToken).digest('hex')
      : '';

    const rows = (
      includeAll
        ? sqlite
            .prepare(
              `SELECT s.id, s.token_hash, s.user_id, s.user_agent, s.ip_address,
                      s.last_active_at, s.created_at, s.expires_at,
                      u.email, u.full_name, u.role
               FROM sessions s
               JOIN users u ON u.id = s.user_id
               WHERE s.expires_at > ?
               ORDER BY s.last_active_at DESC`
            )
            .all(new Date().toISOString())
        : sqlite
            .prepare(
              `SELECT s.id, s.token_hash, s.user_id, s.user_agent, s.ip_address,
                      s.last_active_at, s.created_at, s.expires_at,
                      u.email, u.full_name, u.role
               FROM sessions s
               JOIN users u ON u.id = s.user_id
               WHERE s.user_id = ? AND s.expires_at > ?
               ORDER BY s.last_active_at DESC`
            )
            .all(actor.id, new Date().toISOString())
    ) as Record<string, unknown>[];

    const sessions = rows.map((r) => ({
      id: Number(r.id),
      userId: Number(r.user_id),
      userEmail: String(r.email),
      userFullName: String(r.full_name),
      userRole: String(r.role) as UserRole,
      userAgent: String(r.user_agent || ''),
      ipAddress: String(r.ip_address || ''),
      lastActiveAt: String(r.last_active_at || r.created_at),
      createdAt: String(r.created_at),
      expiresAt: String(r.expires_at),
      isCurrent: String(r.token_hash) === currentHash,
    }));

    res.json({ sessions });
  });

  app.delete('/api/auth/sessions/:id', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const sessionId = Number(req.params.id);
      const target = sqlite
        .prepare('SELECT id, user_id FROM sessions WHERE id = ?')
        .get(sessionId) as { id: number; user_id: number } | undefined;
      if (!target) return res.status(404).json({ error: 'Session not found.' });
      if (actor.role !== 'OWNER' && target.user_id !== actor.id) {
        return res.status(403).json({ error: 'You can only revoke your own sessions.' });
      }
      sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
      writeAuditLog(sqlite, {
        userId: actor.id,
        branchId: null,
        action: 'SESSION_REVOKED',
        entityType: 'SESSION',
        entityId: sessionId,
        details: `Revoked active web session #${sessionId} for user #${target.user_id}`,
      });
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/auth/logout-all', requireAuth, (req: AuthedRequest, res: Response) => {
    const actor = req.authUser!;
    const includeCurrent = Boolean(req.body?.includeCurrent);
    const currentHash = req.authToken
      ? crypto.createHash('sha256').update(req.authToken).digest('hex')
      : '';

    const result =
      includeCurrent || !currentHash
        ? sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(actor.id)
        : sqlite
            .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?')
            .run(actor.id, currentHash);

    writeAuditLog(sqlite, {
      userId: actor.id,
      branchId: null,
      action: 'SESSIONS_LOGOUT_ALL',
      entityType: 'USER',
      entityId: actor.id,
      details: `Signed out ${Number(result.changes)} active session(s)`,
    });

    if (includeCurrent || !currentHash) {
      clearSessionCookie(req, res);
    }

    res.json({ ok: true, revokedCount: Number(result.changes) });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res: Response) => {
    const actor = req.authUser!;
    if (req.authToken) {
      const tokenHash = crypto.createHash('sha256').update(req.authToken).digest('hex');
      sqlite.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    }
    clearSessionCookie(req, res);
    writeAuditLog(sqlite, {
      userId: actor.id,
      branchId: actor.branchIds[0] ?? null,
      action: 'USER_LOGOUT',
      entityType: 'USER',
      entityId: actor.id,
      details: `Signed out (${actor.role})`,
    });
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json({ user: req.authUser });
  });

  app.patch('/api/auth/profile-picture', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        profilePictureUrl: z
          .string()
          .regex(/^data:image\/(jpeg|png|webp);base64,/)
          .max(600_000)
          .nullable(),
      });
      const data = schema.parse(req.body);
      const actor = req.authUser!;

      sqlite
        .prepare('UPDATE users SET profile_picture = ?, updated_at = datetime(\'now\') WHERE id = ?')
        .run(data.profilePictureUrl, actor.id);

      const updated = loadAuthUserById(sqlite, actor.id);
      if (!updated) {
        res.status(404).json({ error: 'User profile not found.' });
        return;
      }

      res.json({ user: updated });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // ---------------------------------------------------------------------------
  // BRANCHES, STAFF ACCOUNTS & REGISTERED TABLET DEVICES
  // ---------------------------------------------------------------------------
  app.get('/api/branches', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    const rows = sqlite
      .prepare(
        `SELECT b.*, u.full_name as manager_name
         FROM branches b
         LEFT JOIN users u ON u.id = b.manager_user_id
         ORDER BY b.id ASC`
      )
      .all() as Record<string, unknown>[];

    const branches = rows
      .filter((r) => user.role === 'OWNER' || user.canViewConsolidated || user.branchIds.includes(Number(r.id)))
      .map((row) => ({
        id: Number(row.id),
        code: String(row.code),
        name: String(row.name),
        address: String(row.address),
        contactPhone: String(row.contact_phone),
        managerUserId: row.manager_user_id === null ? null : Number(row.manager_user_id),
        managerName: (row.manager_name as string | null) ?? null,
        openingDate: String(row.opening_date),
        status: row.status,
        inventoryModel: row.inventory_model,
        dailyExpenseBudget: Number(row.daily_expense_budget),
        lowCashThreshold: Number(row.low_cash_threshold),
        isOnline: Number(row.is_online) === 1,
        lastHeartbeatAt: row.last_heartbeat_at ?? null,
        createdAt: String(row.created_at),
      }));

    res.json({ branches });
  });

  app.post('/api/branches', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        code: z.string().min(2).max(24),
        name: z.string().min(2).max(120),
        address: z.string().min(2).max(240),
        contactPhone: z.string().max(40).default(''),
        managerUserId: z.number().int().positive().nullable().optional(),
        openingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        inventoryModel: z.enum(['CENTRAL_AND_BRANCH', 'BRANCH_ONLY']).default('CENTRAL_AND_BRANCH'),
        dailyExpenseBudget: z.number().min(0).default(500),
        lowCashThreshold: z.number().min(0).default(500),
      });
      const data = schema.parse(req.body);

      const branchId = runInTransaction(sqlite, () => {
        const id = Number(
          sqlite
            .prepare(
              `INSERT INTO branches (code, name, address, contact_phone, manager_user_id, opening_date, status, inventory_model, daily_expense_budget, low_cash_threshold, is_online, last_heartbeat_at)
               VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, 1, datetime('now'))`
            )
            .run(
              data.code.trim().toUpperCase(),
              data.name.trim(),
              data.address.trim(),
              data.contactPhone.trim(),
              data.managerUserId ?? null,
              data.openingDate,
              data.inventoryModel,
              data.dailyExpenseBudget,
              data.lowCashThreshold
            ).lastInsertRowid
        );

        if (data.managerUserId) {
          sqlite
            .prepare('INSERT OR IGNORE INTO user_branches (user_id, branch_id) VALUES (?, ?)')
            .run(data.managerUserId, id);
        }

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: id,
          action: 'BRANCH_CREATED',
          entityType: 'BRANCH',
          entityId: id,
          details: `Created branch ${data.name} (${data.code})`,
        });

        return id;
      });

      res.status(201).json({ branch: loadBranchById(appDb, branchId) });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.patch('/api/branches/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const branchId = Number(req.params.id);
      const existing = loadBranchById(appDb, branchId);
      if (!existing) return res.status(404).json({ error: 'Branch not found.' });

      const schema = z.object({
        code: z.string().trim().min(2).max(24).optional(),
        name: z.string().trim().min(2).max(120).optional(),
        address: z.string().trim().min(2).max(240).optional(),
        contactPhone: z.string().trim().max(40).optional(),
        managerUserId: z.number().int().positive().nullable().optional(),
        status: z.enum(['ACTIVE', 'PAUSED', 'CLOSED']).optional(),
        inventoryModel: z.enum(['CENTRAL_AND_BRANCH', 'BRANCH_ONLY']).optional(),
        dailyExpenseBudget: z.number().min(0).optional(),
        lowCashThreshold: z.number().min(0).optional(),
      });
      const data = schema.parse(req.body);
      const nextCode = data.code ? data.code.toUpperCase() : existing.code;

      if (nextCode !== existing.code) {
        const dup = sqlite
          .prepare('SELECT id FROM branches WHERE upper(code) = upper(?) AND id != ?')
          .get(nextCode, branchId);
        if (dup) {
          return res.status(409).json({ error: `Branch code "${nextCode}" is already in use.` });
        }
      }

      if (data.managerUserId) {
        const mgr = sqlite
          .prepare('SELECT id FROM users WHERE id = ? AND is_active = 1')
          .get(data.managerUserId);
        if (!mgr) {
          return res.status(400).json({ error: 'Selected branch manager does not exist or is inactive.' });
        }
      }

      runInTransaction(sqlite, () => {
        sqlite
          .prepare(
            `UPDATE branches
             SET code = ?, name = ?, address = ?, contact_phone = ?, manager_user_id = ?,
                 status = ?, inventory_model = ?, daily_expense_budget = ?,
                 low_cash_threshold = ?, updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(
            nextCode,
            data.name ?? existing.name,
            data.address ?? existing.address,
            data.contactPhone ?? existing.contactPhone,
            data.managerUserId !== undefined ? data.managerUserId : existing.managerUserId,
            data.status ?? existing.status,
            data.inventoryModel ?? existing.inventoryModel,
            data.dailyExpenseBudget ?? existing.dailyExpenseBudget,
            data.lowCashThreshold ?? existing.lowCashThreshold,
            branchId
          );

        if (data.managerUserId) {
          sqlite
            .prepare('INSERT OR IGNORE INTO user_branches (user_id, branch_id) VALUES (?, ?)')
            .run(data.managerUserId, branchId);
        }

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId,
          action: 'BRANCH_UPDATED',
          entityType: 'BRANCH',
          entityId: branchId,
          details: `Updated branch ${data.name ?? existing.name} (${nextCode})`,
        });
      });

      res.json({ branch: loadBranchById(appDb, branchId) });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/branches/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const branchId = Number(req.params.id);
      const force = req.query.force === 'true';
      const existing = loadBranchById(appDb, branchId);
      if (!existing) return res.status(404).json({ error: 'Branch not found.' });

      let backupFile: string | null = null;
      if (force) {
        const backup = savePreDeleteBackup(appDb, `branch_${existing.code || branchId}`);
        backupFile = backup.backupFile;
      }

      const mode = runInTransaction(sqlite, () => {
        if (force) {
          const gameIds = sqlite
            .prepare('SELECT id FROM games WHERE branch_id = ?')
            .all(branchId) as { id: number }[];
          const gameIdSet = new Set(gameIds.map((g) => g.id));

          sqlite.prepare('DELETE FROM redemptions WHERE branch_id = ?').run(branchId);
          sqlite
            .prepare(
              'DELETE FROM game_outcomes WHERE game_session_id IN (SELECT id FROM game_sessions WHERE branch_id = ?)'
            )
            .run(branchId);
          sqlite.prepare('DELETE FROM game_sessions WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM refunds WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM payments WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM cash_handovers WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM cash_sessions WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM expenses WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM capital_movements WHERE branch_id = ?').run(branchId);
          sqlite
            .prepare(
              `DELETE FROM stock_transfer_items
               WHERE transfer_id IN (
                 SELECT id FROM stock_transfers
                 WHERE destination_branch_id = ? OR (source_type = 'BRANCH' AND source_id = ?)
               )`
            )
            .run(branchId, branchId);
          sqlite
            .prepare(
              `DELETE FROM stock_transfers
               WHERE destination_branch_id = ? OR (source_type = 'BRANCH' AND source_id = ?)`
            )
            .run(branchId, branchId);
          sqlite
            .prepare(`DELETE FROM inventory_movements WHERE location_type = 'BRANCH' AND location_id = ?`)
            .run(branchId);
          sqlite
            .prepare(`DELETE FROM inventory WHERE location_type = 'BRANCH' AND location_id = ?`)
            .run(branchId);

          const autoTarget = getWheelAutoAddSettings(sqlite);
          if (autoTarget.targetGameId !== null && gameIdSet.has(autoTarget.targetGameId)) {
            saveWheelAutoAddSettings(sqlite, { ...autoTarget, targetGameId: null });
          }

          for (const g of gameIds) {
            sqlite.prepare('DELETE FROM prizes WHERE game_id = ?').run(g.id);
          }
          sqlite.prepare('DELETE FROM games WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM legal_authorizations WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM branch_devices WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM notifications WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM user_branches WHERE branch_id = ?').run(branchId);
          sqlite.prepare('UPDATE audit_logs SET branch_id = NULL WHERE branch_id = ?').run(branchId);
          sqlite.prepare('DELETE FROM branches WHERE id = ?').run(branchId);

          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: null,
            action: 'BRANCH_FORCE_DELETED',
            entityType: 'BRANCH',
            entityId: branchId,
            details: `Force-deleted branch ${existing.name} (${existing.code}) and all its branch history.${backupFile ? ` Auto-backup: ${backupFile}` : ''}`,
          });
          return 'force_deleted' as const;
        }

        const hasHistory =
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM game_sessions WHERE branch_id = ?').get(branchId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM payments WHERE branch_id = ?').get(branchId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM refunds WHERE branch_id = ?').get(branchId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM redemptions WHERE branch_id = ?').get(branchId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM expenses WHERE branch_id = ?').get(branchId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM capital_movements WHERE branch_id = ?').get(branchId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM cash_sessions WHERE branch_id = ?').get(branchId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM cash_handovers WHERE branch_id = ?').get(branchId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM stock_transfers WHERE destination_branch_id = ? OR (source_type = \'BRANCH\' AND source_id = ?)').get(branchId, branchId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM inventory_movements WHERE location_type = \'BRANCH\' AND location_id = ?').get(branchId) as { c: number }).c) > 0;

        if (hasHistory) {
          sqlite
            .prepare(`UPDATE branches SET status = 'PAUSED', updated_at = datetime('now') WHERE id = ?`)
            .run(branchId);
          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId,
            action: 'BRANCH_ARCHIVED',
            entityType: 'BRANCH',
            entityId: branchId,
            details: `Paused branch ${existing.name} (${existing.code}) because historical records exist`,
          });
          return 'paused' as const;
        }

        const gameIds = sqlite
          .prepare('SELECT id FROM games WHERE branch_id = ?')
          .all(branchId) as { id: number }[];
        const gameIdSet = new Set(gameIds.map((g) => g.id));
        const autoTarget = getWheelAutoAddSettings(sqlite);
        if (autoTarget.targetGameId !== null && gameIdSet.has(autoTarget.targetGameId)) {
          saveWheelAutoAddSettings(sqlite, { ...autoTarget, targetGameId: null });
        }
        for (const g of gameIds) {
          sqlite.prepare('DELETE FROM prizes WHERE game_id = ?').run(g.id);
        }
        sqlite.prepare('DELETE FROM games WHERE branch_id = ?').run(branchId);
        sqlite.prepare('DELETE FROM legal_authorizations WHERE branch_id = ?').run(branchId);
        sqlite.prepare('DELETE FROM branch_devices WHERE branch_id = ?').run(branchId);
        sqlite.prepare(`DELETE FROM inventory WHERE location_type = 'BRANCH' AND location_id = ?`).run(branchId);
        sqlite.prepare('DELETE FROM notifications WHERE branch_id = ?').run(branchId);
        sqlite.prepare('DELETE FROM user_branches WHERE branch_id = ?').run(branchId);
        sqlite.prepare('UPDATE audit_logs SET branch_id = NULL WHERE branch_id = ?').run(branchId);
        sqlite.prepare('DELETE FROM branches WHERE id = ?').run(branchId);

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: null,
          action: 'BRANCH_DELETED',
          entityType: 'BRANCH',
          entityId: branchId,
          details: `Deleted branch ${existing.name} (${existing.code})`,
        });
        return 'deleted' as const;
      });

      res.json({
        ok: true,
        mode,
        backupFile,
        message:
          mode === 'force_deleted'
            ? `${existing.name} and its store history were permanently deleted. An automatic backup snapshot was saved first.`
            : mode === 'paused'
              ? `${existing.name} has historical records, so it was paused instead of deleted.`
              : `${existing.name} deleted permanently.`,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/users', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    const actor = req.authUser!;
    const rows = sqlite
      .prepare(
        `SELECT id, email, full_name, role, is_active, email_verified, email_verified_at,
                approval_status, approved_at, must_change_password, can_view_consolidated, created_at
         FROM users ORDER BY CASE WHEN approval_status = 'PENDING' THEN 0 ELSE 1 END, id ASC`
      )
      .all() as Record<string, unknown>[];

    const branchMappings = sqlite
      .prepare('SELECT user_id, branch_id FROM user_branches')
      .all() as { user_id: number; branch_id: number }[];

    const users = rows
      .map((r) => ({
        id: Number(r.id),
        email: String(r.email),
        fullName: String(r.full_name),
        role: String(r.role),
        isActive: Number(r.is_active) === 1,
        emailVerified: Number(r.email_verified) === 1,
        emailVerifiedAt: r.email_verified_at ? String(r.email_verified_at) : null,
        approvalStatus: String(r.approval_status || 'APPROVED'),
        approvedAt: r.approved_at ? String(r.approved_at) : null,
        mustChangePassword: Number(r.must_change_password) === 1,
        canViewConsolidated: Number(r.can_view_consolidated) === 1,
        branchIds: branchMappings.filter((m) => m.user_id === Number(r.id)).map((m) => m.branch_id),
        createdAt: String(r.created_at),
      }))
      .filter((u) => {
        if (actor.role === 'OWNER') return true;
        return u.branchIds.some((bid) => actor.branchIds.includes(bid));
      });

    res.json({ users });
  });

  app.post('/api/users', requireAuth, requireRole('OWNER', 'MANAGER'), async (req: AuthedRequest, res: Response) => {
    try {
      const actor = req.authUser!;
      const schema = z.object({
        email: z.string().trim().email('Please enter a valid email address.'),
        fullName: z.string().trim().min(2, 'Full name is required.').max(120),
        password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
        role: z.enum(['OWNER', 'MANAGER', 'CASHIER']),
        canViewConsolidated: z.boolean().default(false),
        requirePasswordChange: z.boolean().default(false),
        branchIds: z.array(z.number().int().positive()).default([]),
      });
      const data = schema.parse(req.body);

      if (actor.role === 'MANAGER') {
        if (data.role !== 'CASHIER' && data.role !== 'MANAGER') {
          return res
            .status(403)
            .json({ error: 'Managers can only create Manager and Cashier accounts.' });
        }
        if (data.branchIds.length === 0 || data.branchIds.some((id) => !actor.branchIds.includes(id))) {
          return res
            .status(403)
            .json({ error: 'Managers can only assign accounts to their own branches.' });
        }
      }

      const normalizedEmail = data.email.trim().toLowerCase();
      const existingStaff = sqlite
        .prepare('SELECT id FROM users WHERE email = ?')
        .get(normalizedEmail) as { id: number } | undefined;
      if (existingStaff) {
        return res.status(409).json({ error: 'An account with this email address already exists.' });
      }
      const trimmedName = data.fullName.trim();
      const approvalStatus = actor.role === 'OWNER' ? 'APPROVED' : 'PENDING';

      const newUserId = runInTransaction(sqlite, () => {
        const pwHash = hashPassword(data.password);
        const id = Number(
          sqlite
            .prepare(
              `INSERT INTO users (
                 email, full_name, password_hash, role, is_active,
                 email_verified, approval_status, approved_by_user_id, approved_at,
                 must_change_password, can_view_consolidated
               )
               VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?)`
            )
            .run(
              normalizedEmail,
              trimmedName,
              pwHash,
              data.role,
              approvalStatus,
              actor.role === 'OWNER' ? actor.id : null,
              actor.role === 'OWNER' ? new Date().toISOString() : null,
              data.requirePasswordChange ? 1 : 0,
              actor.role === 'OWNER' && data.canViewConsolidated ? 1 : 0
            ).lastInsertRowid
        );

        for (const bid of data.branchIds) {
          sqlite
            .prepare('INSERT OR IGNORE INTO user_branches (user_id, branch_id) VALUES (?, ?)')
            .run(id, bid);
        }

        if (approvalStatus === 'PENDING') {
          createSmartNotification(sqlite, {
            branchId: data.branchIds[0] ?? null,
            severity: 'WARNING',
            category: 'APPROVAL',
            dedupKey: `user-approval-${id}`,
            title: 'Manager Created Account Pending Approval',
            message: `${actor.fullName} created a ${data.role} account for ${trimmedName} (${normalizedEmail}). Super Admin approval is required.`,
          });
        }

        writeAuditLog(sqlite, {
          userId: actor.id,
          branchId: data.branchIds[0] ?? null,
          action: 'USER_CREATED',
          entityType: 'USER',
          entityId: id,
          details:
            approvalStatus === 'PENDING'
              ? `Created ${data.role} account for ${normalizedEmail} (pending email verification & Super Admin approval)`
              : `Created ${data.role} account for ${normalizedEmail} (approved by Super Admin, pending email verification)`,
        });

        return id;
      });

      const emailVerification = await issueEmailVerificationCode({
        userId: newUserId,
        email: normalizedEmail,
        fullName: trimmedName,
        role: data.role,
      });

      res.status(201).json({
        user: loadAuthUserById(sqlite, newUserId),
        emailVerification,
        pendingApproval: approvalStatus === 'PENDING',
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.patch('/api/users/:id', requireAuth, requireRole('OWNER'), async (req: AuthedRequest, res: Response) => {
    try {
      const targetId = Number(req.params.id);
      const existing = loadAuthUserById(sqlite, targetId);
      const rawRow = sqlite
        .prepare('SELECT id, email, full_name, is_active, role, can_view_consolidated FROM users WHERE id = ?')
        .get(targetId) as
        | {
            id: number;
            email: string;
            full_name: string;
            is_active: number;
            role: UserRole;
            can_view_consolidated: number;
          }
        | undefined;
      if (!rawRow) return res.status(404).json({ error: 'User not found.' });

      const schema = z.object({
        email: z.string().email().optional(),
        fullName: z.string().min(2).max(120).optional(),
        password: z.string().min(8).max(128).optional(),
        requirePasswordChange: z.boolean().optional(),
        isActive: z.boolean().optional(),
        role: z.enum(['OWNER', 'MANAGER', 'CASHIER']).optional(),
        canViewConsolidated: z.boolean().optional(),
        branchIds: z.array(z.number().int().positive()).optional(),
      });
      const data = schema.parse(req.body);
      const nextEmail = data.email ? data.email.trim().toLowerCase() : rawRow.email.toLowerCase();
      const emailChanged = nextEmail !== rawRow.email.toLowerCase();
      const nextName = data.fullName ? data.fullName.trim() : rawRow.full_name;
      const nextRole = data.role ?? rawRow.role;
      const nextIsActive = data.isActive !== undefined ? (data.isActive ? 1 : 0) : rawRow.is_active;
      const roleChanged = nextRole !== rawRow.role;
      const statusChanged = nextIsActive !== rawRow.is_active;
      const passwordChanged = Boolean(data.password);
      const nextPasswordHash = passwordChanged ? hashPassword(data.password!) : null;

      // Guardrail 1: Prevent self-deactivation or self-demotion
      if (targetId === req.authUser!.id && (nextIsActive === 0 || nextRole !== 'OWNER')) {
        return res.status(400).json({
          error: 'You cannot deactivate or demote your own active Super Admin account.',
        });
      }

      // Guardrail 2: Protect the last active Super Admin from deactivation or demotion
      if (rawRow.role === 'OWNER' && rawRow.is_active === 1 && (nextIsActive === 0 || nextRole !== 'OWNER')) {
        const activeOwnerCount = Number(
          (
            sqlite
              .prepare(
                `SELECT COUNT(*) as c FROM users WHERE role = 'OWNER' AND is_active = 1 AND approval_status = 'APPROVED'`
              )
              .get() as { c: number }
          ).c
        );
        if (activeOwnerCount <= 1) {
          return res.status(400).json({
            error: 'Cannot deactivate or demote the last active Super Admin account.',
          });
        }
      }

      if (emailChanged) {
        const dupEmail = sqlite
          .prepare('SELECT id FROM users WHERE lower(email) = lower(?) AND id != ?')
          .get(nextEmail, targetId);
        if (dupEmail) {
          return res.status(409).json({ error: `Email "${nextEmail}" is already assigned to another account.` });
        }
      }

      if (data.branchIds && data.branchIds.length > 0) {
        const uniqueIds = Array.from(new Set(data.branchIds));
        const ph = uniqueIds.map(() => '?').join(', ');
        const foundCount = Number(
          (
            sqlite
              .prepare(`SELECT COUNT(*) as c FROM branches WHERE id IN (${ph})`)
              .get(...uniqueIds) as { c: number }
          ).c
        );
        if (foundCount !== uniqueIds.length) {
          return res.status(400).json({ error: 'One or more assigned branches do not exist.' });
        }
      }

      runInTransaction(sqlite, () => {
        sqlite
          .prepare(
            `UPDATE users
             SET email = ?, full_name = ?, is_active = ?, role = ?, can_view_consolidated = ?,
                 email_verified = CASE WHEN ? = 1 THEN 0 ELSE email_verified END,
                 email_verified_at = CASE WHEN ? = 1 THEN NULL ELSE email_verified_at END,
                 password_hash = CASE WHEN ? = 1 THEN ? ELSE password_hash END,
                 must_change_password = CASE WHEN ? IS NOT NULL THEN ? ELSE must_change_password END,
                 failed_login_count = CASE WHEN ? = 1 THEN 0 ELSE failed_login_count END,
                 locked_until = CASE WHEN ? = 1 THEN NULL ELSE locked_until END,
                 updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(
            nextEmail,
            nextName,
            nextIsActive,
            nextRole,
            data.canViewConsolidated !== undefined
              ? data.canViewConsolidated
                ? 1
                : 0
              : rawRow.can_view_consolidated,
            emailChanged ? 1 : 0,
            emailChanged ? 1 : 0,
            passwordChanged ? 1 : 0,
            nextPasswordHash,
            data.requirePasswordChange !== undefined ? 1 : null,
            data.requirePasswordChange !== undefined ? (data.requirePasswordChange ? 1 : 0) : null,
            passwordChanged ? 1 : 0,
            passwordChanged ? 1 : 0,
            targetId
          );

        if (data.branchIds !== undefined) {
          sqlite.prepare('DELETE FROM user_branches WHERE user_id = ?').run(targetId);
          for (const bid of data.branchIds) {
            sqlite
              .prepare('INSERT OR IGNORE INTO user_branches (user_id, branch_id) VALUES (?, ?)')
              .run(targetId, bid);
          }
        }

        if (nextIsActive === 0 || emailChanged || passwordChanged || roleChanged) {
          sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
        }

        const changes: string[] = [];
        if (emailChanged) changes.push(`email: ${rawRow.email} -> ${nextEmail}`);
        if (roleChanged) changes.push(`role: ${rawRow.role} -> ${nextRole}`);
        if (statusChanged) {
          changes.push(`status: ${rawRow.is_active === 1 ? 'ACTIVE' : 'INACTIVE'} -> ${nextIsActive === 1 ? 'ACTIVE' : 'INACTIVE'}`);
        }
        if (passwordChanged) changes.push('password reset by Super Admin');
        if (data.branchIds !== undefined) changes.push(`branches: [${data.branchIds.join(', ')}]`);

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: existing?.branchIds[0] ?? null,
          action: 'USER_UPDATED',
          entityType: 'USER',
          entityId: targetId,
          details:
            changes.length > 0
              ? `Updated user #${targetId} (${changes.join('; ')})`
              : `Updated user #${targetId} profile`,
        });
      });

      const emailVerification = emailChanged
        ? await issueEmailVerificationCode({
            userId: targetId,
            email: nextEmail,
            fullName: nextName,
            role: nextRole,
          })
        : undefined;

      const updated = sqlite
        .prepare(
          'SELECT id, email, full_name, role, is_active, email_verified, email_verified_at, can_view_consolidated, created_at FROM users WHERE id = ?'
        )
        .get(targetId) as Record<string, unknown>;
      const branchRows = sqlite
        .prepare('SELECT branch_id FROM user_branches WHERE user_id = ?')
        .all(targetId) as { branch_id: number }[];

      res.json({
        user: {
          id: Number(updated.id),
          email: String(updated.email),
          fullName: String(updated.full_name),
          role: String(updated.role),
          isActive: Number(updated.is_active) === 1,
          emailVerified: Number(updated.email_verified) === 1,
          emailVerifiedAt: updated.email_verified_at ? String(updated.email_verified_at) : null,
          canViewConsolidated: Number(updated.can_view_consolidated) === 1,
          branchIds: branchRows.map((b) => b.branch_id),
          createdAt: String(updated.created_at),
        },
        ...(emailVerification ? { emailVerification } : {}),
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post(
    '/api/users/:id/send-verification',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthedRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const targetId = Number(req.params.id);
        const target = sqlite
          .prepare(
            'SELECT id, email, full_name, role, is_active, email_verified FROM users WHERE id = ?'
          )
          .get(targetId) as
          | {
              id: number;
              email: string;
              full_name: string;
              role: UserRole;
              is_active: number;
              email_verified: number;
            }
          | undefined;

        if (!target) return res.status(404).json({ error: 'Staff account not found.' });
        if (target.is_active !== 1) {
          return res.status(400).json({ error: 'Cannot send verification email to a deactivated account.' });
        }
        if (target.email_verified === 1) {
          return res.status(400).json({ error: 'This email address is already verified.' });
        }

        const targetBranches = (
          sqlite.prepare('SELECT branch_id FROM user_branches WHERE user_id = ?').all(targetId) as {
            branch_id: number;
          }[]
        ).map((b) => b.branch_id);

        if (actor.role === 'MANAGER') {
          if (
            target.role === 'OWNER' ||
            !targetBranches.some((bid) => actor.branchIds.includes(bid))
          ) {
            return res.status(403).json({
              error: 'Managers can only resend verification codes for staff in their own branch.',
            });
          }
        }

        const emailVerification = await issueEmailVerificationCode({
          userId: target.id,
          email: target.email,
          fullName: target.full_name,
          role: target.role,
        });

        writeAuditLog(sqlite, {
          userId: actor.id,
          branchId: targetBranches[0] ?? null,
          action: 'EMAIL_VERIFICATION_SENT',
          entityType: 'USER',
          entityId: target.id,
          details: `Sent verification code to ${target.email} (${emailVerification.deliveryMode})`,
        });

        res.json({ ok: true, emailVerification });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.post(
    '/api/users/:id/approve',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const targetId = Number(req.params.id);
        const alsoVerifyEmail = Boolean(req.body?.alsoVerifyEmail);
        const target = sqlite
          .prepare('SELECT id, email, full_name, role, approval_status, email_verified FROM users WHERE id = ?')
          .get(targetId) as
          | {
              id: number;
              email: string;
              full_name: string;
              role: UserRole;
              approval_status: string;
              email_verified: number;
            }
          | undefined;
        if (!target) return res.status(404).json({ error: 'Staff account not found.' });

        runInTransaction(sqlite, () => {
          sqlite
            .prepare(
              `UPDATE users
               SET approval_status = 'APPROVED',
                   approved_by_user_id = ?,
                   approved_at = datetime('now'),
                   is_active = 1,
                   email_verified = CASE WHEN ? = 1 THEN 1 ELSE email_verified END,
                   email_verified_at = CASE WHEN ? = 1 THEN COALESCE(email_verified_at, datetime('now')) ELSE email_verified_at END,
                   updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(
              req.authUser!.id,
              alsoVerifyEmail ? 1 : 0,
              alsoVerifyEmail ? 1 : 0,
              targetId
            );
          if (alsoVerifyEmail) {
            sqlite
              .prepare(
                `UPDATE email_verification_codes SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL`
              )
              .run(targetId);
          }
          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: null,
            action: 'USER_APPROVED',
            entityType: 'USER',
            entityId: targetId,
            details: alsoVerifyEmail
              ? `Super Admin approved and verified ${target.role} account ${target.full_name} (${target.email})`
              : `Super Admin approved ${target.role} account ${target.full_name} (${target.email})`,
          });
        });

        res.json({ ok: true, user: loadAuthUserById(sqlite, targetId) });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.post(
    '/api/users/:id/reject',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const targetId = Number(req.params.id);
        const target = sqlite
          .prepare('SELECT id, email, full_name, role FROM users WHERE id = ?')
          .get(targetId) as { id: number; email: string; full_name: string; role: UserRole } | undefined;
        if (!target) return res.status(404).json({ error: 'Staff account not found.' });
        if (target.role === 'OWNER') {
          return res.status(403).json({ error: 'Super Admin accounts cannot be rejected.' });
        }

        runInTransaction(sqlite, () => {
          sqlite
            .prepare(
              `UPDATE users
               SET approval_status = 'REJECTED', is_active = 0, updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(targetId);
          sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
          sqlite
            .prepare(
              `UPDATE email_verification_codes SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL`
            )
            .run(targetId);
          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: null,
            action: 'USER_REJECTED',
            entityType: 'USER',
            entityId: targetId,
            details: `Super Admin rejected ${target.role} account request for ${target.full_name} (${target.email})`,
          });
        });

        res.json({ ok: true });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.post(
    '/api/users/:id/verify-email',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const targetId = Number(req.params.id);
        const target = sqlite
          .prepare('SELECT id, email, full_name, role, email_verified FROM users WHERE id = ?')
          .get(targetId) as
          | { id: number; email: string; full_name: string; role: UserRole; email_verified: number }
          | undefined;
        if (!target) return res.status(404).json({ error: 'Staff account not found.' });

        if (target.email_verified !== 1) {
          runInTransaction(sqlite, () => {
            sqlite
              .prepare(
                `UPDATE email_verification_codes
                 SET used_at = datetime('now')
                 WHERE user_id = ? AND used_at IS NULL`
              )
              .run(targetId);
            sqlite
              .prepare(
                `UPDATE users
                 SET email_verified = 1, email_verified_at = datetime('now'), updated_at = datetime('now')
                 WHERE id = ?`
              )
              .run(targetId);
            writeAuditLog(sqlite, {
              userId: req.authUser!.id,
              branchId: null,
              action: 'EMAIL_VERIFIED_MANUAL',
              entityType: 'USER',
              entityId: targetId,
              details: `Owner manually verified email for ${target.full_name} (${target.email})`,
            });
          });
        }

        const updated = sqlite
          .prepare(
            'SELECT id, email, full_name, role, is_active, email_verified, email_verified_at, can_view_consolidated, created_at FROM users WHERE id = ?'
          )
          .get(targetId) as Record<string, unknown>;
        const branchRows = sqlite
          .prepare('SELECT branch_id FROM user_branches WHERE user_id = ?')
          .all(targetId) as { branch_id: number }[];

        res.json({
          ok: true,
          user: {
            id: Number(updated.id),
            email: String(updated.email),
            fullName: String(updated.full_name),
            role: String(updated.role),
            isActive: Number(updated.is_active) === 1,
            emailVerified: Number(updated.email_verified) === 1,
            emailVerifiedAt: updated.email_verified_at ? String(updated.email_verified_at) : null,
            canViewConsolidated: Number(updated.can_view_consolidated) === 1,
            branchIds: branchRows.map((b) => b.branch_id),
            createdAt: String(updated.created_at),
          },
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.delete('/api/users/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const targetId = Number(req.params.id);
      const force = req.query.force === 'true';
      if (targetId === req.authUser!.id) {
        return res.status(400).json({ error: 'You cannot delete your own active account.' });
      }
      const existing = sqlite
        .prepare('SELECT id, email, full_name, role FROM users WHERE id = ?')
        .get(targetId) as { id: number; email: string; full_name: string; role: string } | undefined;
      if (!existing) return res.status(404).json({ error: 'Staff account not found.' });
      if (existing.role === 'OWNER') {
        return res.status(403).json({ error: 'Owner accounts cannot be deleted.' });
      }

      let backupFile: string | null = null;
      if (force) {
        const backup = savePreDeleteBackup(appDb, `staff_${existing.email.split('@')[0] || targetId}`);
        backupFile = backup.backupFile;
      }

      const actorId = req.authUser!.id;
      const mode = runInTransaction(sqlite, () => {
        sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);

        if (force) {
          // Nullify nullable references
          sqlite.prepare('UPDATE branches SET manager_user_id = NULL WHERE manager_user_id = ?').run(targetId);
          sqlite.prepare('UPDATE users SET approved_by_user_id = NULL WHERE approved_by_user_id = ?').run(targetId);
          sqlite
            .prepare('UPDATE legal_authorizations SET verified_by_user_id = NULL WHERE verified_by_user_id = ?')
            .run(targetId);
          sqlite
            .prepare('UPDATE redemptions SET processed_by_user_id = NULL WHERE processed_by_user_id = ?')
            .run(targetId);
          sqlite
            .prepare('UPDATE cash_sessions SET closed_by_user_id = NULL WHERE closed_by_user_id = ?')
            .run(targetId);
          sqlite
            .prepare('UPDATE stock_transfers SET approved_by_user_id = NULL WHERE approved_by_user_id = ?')
            .run(targetId);
          sqlite.prepare('UPDATE audit_logs SET user_id = NULL WHERE user_id = ?').run(targetId);

          // Reassign NOT NULL ledger references to the executing Super Admin so active store financials stay intact
          sqlite
            .prepare('UPDATE game_sessions SET cashier_user_id = ? WHERE cashier_user_id = ?')
            .run(actorId, targetId);
          sqlite
            .prepare('UPDATE payments SET cashier_user_id = ? WHERE cashier_user_id = ?')
            .run(actorId, targetId);
          sqlite
            .prepare('UPDATE refunds SET approved_by_user_id = ? WHERE approved_by_user_id = ?')
            .run(actorId, targetId);
          sqlite
            .prepare('UPDATE cash_sessions SET opened_by_user_id = ? WHERE opened_by_user_id = ?')
            .run(actorId, targetId);
          sqlite
            .prepare('UPDATE cash_handovers SET recorded_by_user_id = ? WHERE recorded_by_user_id = ?')
            .run(actorId, targetId);
          sqlite
            .prepare('UPDATE expenses SET recorded_by_user_id = ? WHERE recorded_by_user_id = ?')
            .run(actorId, targetId);
          sqlite
            .prepare('UPDATE capital_movements SET recorded_by_user_id = ? WHERE recorded_by_user_id = ?')
            .run(actorId, targetId);
          sqlite
            .prepare('UPDATE inventory_movements SET user_id = ? WHERE user_id = ?')
            .run(actorId, targetId);
          sqlite
            .prepare('UPDATE stock_transfers SET requested_by_user_id = ? WHERE requested_by_user_id = ?')
            .run(actorId, targetId);

          sqlite.prepare('DELETE FROM email_verification_codes WHERE user_id = ?').run(targetId);
          sqlite.prepare('DELETE FROM password_reset_codes WHERE user_id = ?').run(targetId);
          sqlite.prepare('DELETE FROM login_audits WHERE user_id = ?').run(targetId);
          sqlite.prepare('DELETE FROM user_branches WHERE user_id = ?').run(targetId);
          sqlite.prepare('DELETE FROM users WHERE id = ?').run(targetId);

          writeAuditLog(sqlite, {
            userId: actorId,
            branchId: null,
            action: 'USER_FORCE_DELETED',
            entityType: 'USER',
            entityId: targetId,
            details: `Force-deleted staff account ${existing.full_name} (${existing.email}). Historical store totals preserved.${backupFile ? ` Auto-backup: ${backupFile}` : ''}`,
          });
          return 'force_deleted' as const;
        }

        const hasHistory =
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM game_sessions WHERE cashier_user_id = ?').get(targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM payments WHERE cashier_user_id = ?').get(targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM refunds WHERE approved_by_user_id = ?').get(targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM redemptions WHERE processed_by_user_id = ?').get(targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM cash_sessions WHERE opened_by_user_id = ? OR closed_by_user_id = ?').get(targetId, targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM cash_handovers WHERE recorded_by_user_id = ?').get(targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM expenses WHERE recorded_by_user_id = ?').get(targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM capital_movements WHERE recorded_by_user_id = ?').get(targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM inventory_movements WHERE user_id = ?').get(targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM stock_transfers WHERE requested_by_user_id = ? OR approved_by_user_id = ?').get(targetId, targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM legal_authorizations WHERE verified_by_user_id = ?').get(targetId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM audit_logs WHERE user_id = ?').get(targetId) as { c: number }).c) > 0;

        if (hasHistory) {
          sqlite
            .prepare(`UPDATE users SET is_active = 0, updated_at = datetime('now') WHERE id = ?`)
            .run(targetId);
          writeAuditLog(sqlite, {
            userId: actorId,
            branchId: null,
            action: 'USER_DISABLED',
            entityType: 'USER',
            entityId: targetId,
            details: `Disabled staff account ${existing.full_name} (${existing.email}) to preserve audit records`,
          });
          return 'disabled' as const;
        }

        sqlite.prepare('UPDATE branches SET manager_user_id = NULL WHERE manager_user_id = ?').run(targetId);
        sqlite.prepare('UPDATE users SET approved_by_user_id = NULL WHERE approved_by_user_id = ?').run(targetId);
        sqlite.prepare('DELETE FROM email_verification_codes WHERE user_id = ?').run(targetId);
        sqlite.prepare('DELETE FROM password_reset_codes WHERE user_id = ?').run(targetId);
        sqlite.prepare('DELETE FROM login_audits WHERE user_id = ?').run(targetId);
        sqlite.prepare('DELETE FROM user_branches WHERE user_id = ?').run(targetId);
        sqlite.prepare('DELETE FROM users WHERE id = ?').run(targetId);

        writeAuditLog(sqlite, {
          userId: actorId,
          branchId: null,
          action: 'USER_DELETED',
          entityType: 'USER',
          entityId: targetId,
          details: `Deleted staff account ${existing.full_name} (${existing.email})`,
        });
        return 'deleted' as const;
      });

      res.json({
        ok: true,
        mode,
        backupFile,
        message:
          mode === 'force_deleted'
            ? `${existing.full_name} was permanently deleted (store sales totals preserved). An automatic backup snapshot was saved first.`
            : mode === 'disabled'
              ? `${existing.full_name} has activity history and was disabled to preserve audit records.`
              : `${existing.full_name} removed permanently.`,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post(
    '/api/users/:id/revoke-sessions',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const targetId = Number(req.params.id);
        const target = sqlite
          .prepare('SELECT id, email, full_name FROM users WHERE id = ?')
          .get(targetId) as { id: number; email: string; full_name: string } | undefined;
        if (!target) return res.status(404).json({ error: 'User not found.' });

        const result = sqlite.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
        const revokedCount = Number(result.changes);

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: null,
          action: 'ADMIN_REVOKED_USER_SESSIONS',
          entityType: 'USER',
          entityId: targetId,
          details: `Revoked ${revokedCount} active session(s) for ${target.full_name} (${target.email})`,
        });

        res.json({ ok: true, revokedCount });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.get('/api/devices', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    const rows = sqlite
      .prepare(
        `SELECT d.*, b.name as branch_name
         FROM branch_devices d
         JOIN branches b ON b.id = d.branch_id
         ORDER BY d.id ASC`
      )
      .all() as Record<string, unknown>[];

    const devices = rows
      .filter((r) => userCanAccessBranch(user, Number(r.branch_id)))
      .map((r) => ({
        id: Number(r.id),
        branchId: Number(r.branch_id),
        branchName: String(r.branch_name),
        deviceCode: String(r.device_code),
        deviceName: String(r.device_name),
        status: String(r.status),
        lastOnlineAt: (r.last_online_at as string | null) ?? null,
        lastActivity: (r.last_activity as string | null) ?? null,
        createdAt: String(r.created_at),
      }));

    res.json({ devices });
  });

  app.post('/api/devices', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        branchId: z.number().int().positive(),
        deviceCode: z.string().min(3).max(40),
        deviceName: z.string().min(2).max(120),
      });
      const data = schema.parse(req.body);
      assertBranchAccess(req.authUser!, data.branchId);

      const id = Number(
        sqlite
          .prepare(
            `INSERT INTO branch_devices (branch_id, device_code, device_name, status, last_online_at, last_activity)
             VALUES (?, ?, ?, 'ACTIVE', datetime('now'), 'Device registered')`
          )
          .run(data.branchId, data.deviceCode.trim().toUpperCase(), data.deviceName.trim())
          .lastInsertRowid
      );

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: data.branchId,
        action: 'DEVICE_REGISTERED',
        entityType: 'DEVICE',
        entityId: id,
        details: `Registered tablet ${data.deviceCode} (${data.deviceName})`,
      });

      res.status(201).json({ id });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.patch('/api/devices/:id/status', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const deviceId = Number(req.params.id);
      const schema = z.object({ status: z.enum(['ACTIVE', 'INACTIVE', 'REVOKED']) });
      const { status } = schema.parse(req.body);

      const existing = sqlite
        .prepare('SELECT id, branch_id, device_code FROM branch_devices WHERE id = ?')
        .get(deviceId) as { id: number; branch_id: number; device_code: string } | undefined;
      if (!existing) return res.status(404).json({ error: 'Device not found.' });

      sqlite
        .prepare(
          `UPDATE branch_devices SET status = ?, last_activity = ?, updated_at = datetime('now') WHERE id = ?`
        )
        .run(status, `Status changed to ${status} by Owner`, deviceId);

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: existing.branch_id,
        action: 'DEVICE_STATUS_CHANGED',
        entityType: 'DEVICE',
        entityId: deviceId,
        details: `Tablet ${existing.device_code} marked ${status}`,
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.patch('/api/devices/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const deviceId = Number(req.params.id);
      const schema = z.object({
        branchId: z.number().int().positive().optional(),
        deviceCode: z.string().min(2).max(40).optional(),
        deviceName: z.string().min(2).max(100).optional(),
        status: z.enum(['ACTIVE', 'REVOKED']).optional(),
      });
      const data = schema.parse(req.body ?? {});

      const existing = sqlite
        .prepare('SELECT id, branch_id, device_code, device_name, status FROM branch_devices WHERE id = ?')
        .get(deviceId) as
        | { id: number; branch_id: number; device_code: string; device_name: string; status: string }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Device not found.' });

      const nextBranchId = data.branchId ?? existing.branch_id;
      const nextCode = data.deviceCode ? data.deviceCode.trim().toUpperCase() : existing.device_code;
      const nextName = data.deviceName ? data.deviceName.trim() : existing.device_name;
      const nextStatus = data.status ?? existing.status;

      sqlite
        .prepare(
          `UPDATE branch_devices
           SET branch_id = ?, device_code = ?, device_name = ?, status = ?
           WHERE id = ?`
        )
        .run(nextBranchId, nextCode, nextName, nextStatus, deviceId);

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: nextBranchId,
        action: 'DEVICE_UPDATED',
        entityType: 'DEVICE',
        entityId: deviceId,
        details: `Updated tablet ${nextName} (${nextCode})`,
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/devices/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const deviceId = Number(req.params.id);
      const existing = sqlite
        .prepare('SELECT id, branch_id, device_code, device_name FROM branch_devices WHERE id = ?')
        .get(deviceId) as
        | { id: number; branch_id: number; device_code: string; device_name: string }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Device not found.' });

      const mode = runInTransaction(sqlite, () => {
        const usedCount = (
          sqlite.prepare('SELECT COUNT(*) as c FROM game_sessions WHERE device_id = ?').get(deviceId) as {
            c: number;
          }
        ).c;
        if (usedCount > 0) {
          sqlite.prepare(`UPDATE branch_devices SET status = 'REVOKED' WHERE id = ?`).run(deviceId);
          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: existing.branch_id,
            action: 'DEVICE_REVOKED',
            entityType: 'DEVICE',
            entityId: deviceId,
            details: `Revoked tablet ${existing.device_code} (linked to ${usedCount} sessions)`,
          });
          return 'revoked' as const;
        }

        sqlite.prepare('DELETE FROM branch_devices WHERE id = ?').run(deviceId);
        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: existing.branch_id,
          action: 'DEVICE_DELETED',
          entityType: 'DEVICE',
          entityId: deviceId,
          details: `Deleted tablet ${existing.device_name} (${existing.device_code})`,
        });
        return 'deleted' as const;
      });

      res.json({
        ok: true,
        mode,
        message:
          mode === 'revoked'
            ? `${existing.device_name} has recorded sessions and was revoked instead of deleted.`
            : `${existing.device_name} deleted permanently.`,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/devices/:id/heartbeat', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const deviceId = Number(req.params.id);
      const schema = z.object({ activity: z.string().max(160).default('Tablet active') });
      const { activity } = schema.parse(req.body ?? {});

      const existing = sqlite
        .prepare('SELECT id, branch_id, status FROM branch_devices WHERE id = ?')
        .get(deviceId) as { id: number; branch_id: number; status: string } | undefined;
      if (!existing) return res.status(404).json({ error: 'Device not found.' });
      assertBranchAccess(req.authUser!, existing.branch_id);

      sqlite
        .prepare(
          `UPDATE branch_devices SET last_online_at = datetime('now'), last_activity = ?, updated_at = datetime('now') WHERE id = ?`
        )
        .run(activity, deviceId);
      sqlite
        .prepare(`UPDATE branches SET is_online = 1, last_heartbeat_at = datetime('now') WHERE id = ?`)
        .run(existing.branch_id);

      res.json({ ok: true, status: existing.status });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // ---------------------------------------------------------------------------
  // WAREHOUSES, PRODUCTS, INVENTORY & STOCK TRANSFERS
  // ---------------------------------------------------------------------------
  app.get('/api/warehouses', requireAuth, (_req: AuthedRequest, res: Response) => {
    const warehouses = sqlite.prepare('SELECT * FROM warehouses ORDER BY id ASC').all();
    res.json({ warehouses });
  });

  app.get('/api/products', requireAuth, (req: AuthedRequest, res: Response) => {
    const includeArchived = req.query.includeArchived === '1';
    const rows = sqlite
      .prepare(
        includeArchived
          ? 'SELECT * FROM products ORDER BY is_active DESC, id ASC'
          : 'SELECT * FROM products WHERE is_active = 1 ORDER BY id ASC'
      )
      .all() as Record<string, unknown>[];
    const products = rows.map((r) => ({
      id: Number(r.id),
      sku: String(r.sku),
      name: String(r.name),
      category: String(r.category),
      purchaseUnit: String(r.purchase_unit),
      purchaseQuantity: Number(r.purchase_quantity),
      totalPurchaseCost: Number(r.total_purchase_cost),
      sellingUnit: String(r.selling_unit),
      unitsPerPurchaseUnit: Number(r.units_per_purchase_unit),
      unitCost: Number(r.unit_cost),
      markupPercent: Number(r.markup_percent),
      suggestedSellingPrice: Number(r.suggested_selling_price),
      sellingPrice: Number(r.selling_price),
      minimumStockLevel: Number(r.minimum_stock_level),
      supplierName: String(r.supplier_name),
      lastPurchaseDate: (r.last_purchase_date as string | null) ?? null,
      expirationDate: (r.expiration_date as string | null) ?? null,
      isActive: Number(r.is_active) === 1,
      createdAt: String(r.created_at),
    }));
    res.json({ products });
  });

  app.post('/api/products', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        sku: z.string().min(2).max(40),
        name: z.string().min(2).max(120),
        category: z.string().min(2).max(60),
        purchaseUnit: z.string().min(1).max(30),
        purchaseQuantity: z.number().positive(),
        totalPurchaseCost: z.number().min(0),
        sellingUnit: z.string().min(1).max(30),
        unitsPerPurchaseUnit: z.number().positive(),
        markupPercent: z.number().min(0).default(30),
        sellingPrice: z.number().min(0).optional(),
        minimumStockLevel: z.number().int().min(0).default(10),
        supplierName: z.string().max(120).default(''),
        purchaseDate: z.string().max(32).optional(),
        expirationDate: z.string().nullable().optional(),
        initialLocationType: z.enum(['WAREHOUSE', 'BRANCH']).optional(),
        initialLocationId: z.number().int().positive().optional(),
        autoAddToWheel: z
          .object({
            gameId: z.number().int().positive(),
            probabilityPercent: z.number().positive().max(95),
            colorHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#0F766E'),
            isConsolation: z.boolean().default(false),
          })
          .optional(),
      });
      const data = schema.parse(req.body);
      if (data.initialLocationType === 'BRANCH' && data.initialLocationId) {
        assertBranchAccess(req.authUser!, data.initialLocationId);
      }
      if (data.autoAddToWheel && req.authUser!.role !== 'OWNER') {
        return res.status(403).json({
          error: 'Only the Business Owner can add items directly to a Roleta wheel.',
        });
      }

      const econ = calculateUnitEconomics({
        purchaseQuantity: data.purchaseQuantity,
        unitsPerPurchaseUnit: data.unitsPerPurchaseUnit,
        totalPurchaseCost: data.totalPurchaseCost,
        markupPercent: data.markupPercent,
      });

      const finalSellingPrice =
        data.sellingPrice !== undefined ? roundCurrency(data.sellingPrice) : econ.suggestedSellingPrice;
      const purchaseDate = data.purchaseDate?.trim() || new Date().toISOString().slice(0, 10);

      const outcome = runInTransaction(sqlite, () => {
        const id = Number(
          sqlite
            .prepare(
              `INSERT INTO products (sku, name, category, purchase_unit, purchase_quantity, total_purchase_cost, selling_unit, units_per_purchase_unit, unit_cost, markup_percent, suggested_selling_price, selling_price, minimum_stock_level, supplier_name, last_purchase_date, expiration_date)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              data.sku.trim().toUpperCase(),
              data.name.trim(),
              data.category.trim(),
              data.purchaseUnit.trim(),
              data.purchaseQuantity,
              data.totalPurchaseCost,
              data.sellingUnit.trim(),
              data.unitsPerPurchaseUnit,
              econ.costPerSellingUnit,
              data.markupPercent,
              econ.suggestedSellingPrice,
              finalSellingPrice,
              data.minimumStockLevel,
              data.supplierName.trim(),
              purchaseDate,
              data.expirationDate ?? null
            ).lastInsertRowid
        );

        sqlite
          .prepare(
            `INSERT INTO product_cost_history (
               product_id, supplier_name, purchase_unit, purchase_quantity,
               total_purchase_cost, unit_cost, purchase_date, notes, recorded_by_user_id
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id,
            data.supplierName.trim(),
            data.purchaseUnit.trim(),
            data.purchaseQuantity,
            data.totalPurchaseCost,
            econ.costPerSellingUnit,
            purchaseDate,
            'Initial product acquisition cost baseline',
            req.authUser!.id
          );

        if (data.initialLocationType && data.initialLocationId) {
          const initialQty = Math.floor(econ.totalSellingUnits);
          sqlite
            .prepare(
              `INSERT INTO inventory (location_type, location_id, product_id, quantity)
               VALUES (?, ?, ?, ?)`
            )
            .run(data.initialLocationType, data.initialLocationId, id, initialQty);

          sqlite
            .prepare(
              `INSERT INTO inventory_movements (location_type, location_id, product_id, movement_type, quantity_delta, reason, reference_id, user_id)
               VALUES (?, ?, ?, 'RECEIVED', ?, ?, ?, ?)`
            )
            .run(
              data.initialLocationType,
              data.initialLocationId,
              id,
              initialQty,
              `Initial purchase receipt (${data.purchaseQuantity} ${data.purchaseUnit})`,
              `INIT-${data.sku.trim().toUpperCase()}`,
              req.authUser!.id
            );
        }

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: data.initialLocationType === 'BRANCH' ? (data.initialLocationId ?? null) : null,
          action: 'PRODUCT_CREATED',
          entityType: 'PRODUCT',
          entityId: id,
          details: `Created product ${data.name} (${data.sku}) @ unit cost ₱${econ.costPerSellingUnit}`,
        });

        const addedToGames: string[] = [];
        if (data.autoAddToWheel) {
          const added = ensureProductOnWheel(sqlite, {
            gameId: data.autoAddToWheel.gameId,
            productId: id,
            name: data.name.trim(),
            category: data.category.trim(),
            unitCost: econ.costPerSellingUnit,
            probabilityPercent: data.autoAddToWheel.probabilityPercent,
            colorHex: data.autoAddToWheel.colorHex,
            isConsolation: data.autoAddToWheel.isConsolation,
            userId: req.authUser!.id,
            triggerLabel: 'New product (custom wheel option)',
          });
          if (added.added) addedToGames.push(added.gameName);
        } else {
          // Apply persisted Owner-configured Spin Wheel Automation rule automatically
          const ruleAdded = autoAddProductByRule(sqlite, {
            trigger: 'new_product',
            productId: id,
            locationType: data.initialLocationType,
            locationId: data.initialLocationId,
            userId: req.authUser!.id,
          });
          addedToGames.push(...ruleAdded);
        }

        return {
          id,
          addedToGameName: addedToGames[0] ?? null,
          addedToGames,
        };
      });

      res.status(201).json({
        id: outcome.id,
        unitEconomics: econ,
        addedToGameName: outcome.addedToGameName,
        addedToGames: outcome.addedToGames,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.patch('/api/products/:id', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const productId = Number(req.params.id);
      const schema = z.object({
        sku: z.string().min(2).max(40).optional(),
        name: z.string().min(2).max(120).optional(),
        category: z.string().min(2).max(60).optional(),
        sellingUnit: z.string().min(1).max(30).optional(),
        unitCost: z.number().nonnegative().optional(),
        markupPercent: z.number().min(0).max(500).optional(),
        sellingPrice: z.number().nonnegative().optional(),
        minimumStockLevel: z.number().int().min(0).optional(),
        supplierName: z.string().max(120).optional(),
        purchaseDate: z.string().max(32).optional(),
        costChangeNotes: z.string().max(240).optional(),
        expirationDate: z.string().nullable().optional(),
        isActive: z.boolean().optional(),
      });
      const data = schema.parse(req.body ?? {});

      const existing = sqlite.prepare('SELECT * FROM products WHERE id = ?').get(productId) as
        | Record<string, unknown>
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Product not found.' });

      const nextSku = data.sku ? data.sku.trim().toUpperCase() : String(existing.sku);
      const nextName = data.name ? data.name.trim() : String(existing.name);
      const nextCategory = data.category ? data.category.trim() : String(existing.category);
      const nextSellingUnit = data.sellingUnit ? data.sellingUnit.trim() : String(existing.selling_unit);
      const prevUnitCost = Number(existing.unit_cost);
      const nextUnitCost =
        data.unitCost !== undefined ? roundCurrency(data.unitCost) : prevUnitCost;
      const nextMarkup =
        data.markupPercent !== undefined
          ? roundCurrency(data.markupPercent)
          : Number(existing.markup_percent);
      const nextSuggested = roundCurrency(nextUnitCost * (1 + nextMarkup / 100));
      const nextSellingPrice =
        data.sellingPrice !== undefined
          ? roundCurrency(data.sellingPrice)
          : data.unitCost !== undefined || data.markupPercent !== undefined
          ? nextSuggested
          : Number(existing.selling_price);
      const nextMinStock =
        data.minimumStockLevel !== undefined
          ? data.minimumStockLevel
          : Number(existing.minimum_stock_level);
      const prevSupplier = String(existing.supplier_name);
      const nextSupplier =
        data.supplierName !== undefined ? data.supplierName.trim() : prevSupplier;
      const nextPurchaseDate =
        data.purchaseDate?.trim() ||
        (data.unitCost !== undefined || data.supplierName !== undefined
          ? new Date().toISOString().slice(0, 10)
          : ((existing.last_purchase_date as string | null) ?? null));
      const nextExpiry =
        data.expirationDate !== undefined
          ? data.expirationDate
          : ((existing.expiration_date as string | null) ?? null);
      const nextActive =
        data.isActive !== undefined ? (data.isActive ? 1 : 0) : Number(existing.is_active);

      runInTransaction(sqlite, () => {
        sqlite
          .prepare(
            `UPDATE products
             SET sku = ?, name = ?, category = ?, selling_unit = ?, unit_cost = ?,
                 markup_percent = ?, suggested_selling_price = ?, selling_price = ?,
                 minimum_stock_level = ?, supplier_name = ?, last_purchase_date = ?, expiration_date = ?, is_active = ?
             WHERE id = ?`
          )
          .run(
            nextSku,
            nextName,
            nextCategory,
            nextSellingUnit,
            nextUnitCost,
            nextMarkup,
            nextSuggested,
            nextSellingPrice,
            nextMinStock,
            nextSupplier,
            nextPurchaseDate,
            nextExpiry,
            nextActive,
            productId
          );

        if (nextUnitCost !== prevUnitCost || nextSupplier !== prevSupplier || data.purchaseDate) {
          sqlite
            .prepare(
              `INSERT INTO product_cost_history (
                 product_id, supplier_name, purchase_unit, purchase_quantity,
                 total_purchase_cost, unit_cost, purchase_date, notes, recorded_by_user_id
               )
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              productId,
              nextSupplier,
              String(existing.purchase_unit),
              Number(existing.purchase_quantity || 1),
              roundCurrency(
                nextUnitCost *
                  Number(existing.units_per_purchase_unit || 1) *
                  Number(existing.purchase_quantity || 1)
              ),
              nextUnitCost,
              nextPurchaseDate || new Date().toISOString().slice(0, 10),
              data.costChangeNotes?.trim() ||
                `Cost update from ₱${prevUnitCost.toFixed(2)} to ₱${nextUnitCost.toFixed(2)}`,
              req.authUser!.id
            );
        }

        // Keep active linked Roleta wheel slices automatically in sync
        sqlite
          .prepare(
            `UPDATE prizes
             SET name = ?, category = ?, unit_cost = ?
             WHERE product_id = ? AND is_active = 1`
          )
          .run(nextName, nextCategory, nextUnitCost, productId);

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: null,
          action: 'PRODUCT_UPDATED',
          entityType: 'PRODUCT',
          entityId: productId,
          details: `Updated product ${nextName} (${nextSku}) @ unit cost ₱${nextUnitCost}`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/products/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const productId = Number(req.params.id);
      const existing = sqlite
        .prepare('SELECT id, sku, name FROM products WHERE id = ?')
        .get(productId) as { id: number; sku: string; name: string } | undefined;
      if (!existing) return res.status(404).json({ error: 'Product not found.' });

      const result = runInTransaction(sqlite, () => {
        // Remove product from any active Roleta wheels and rebalance remaining slices to 100.00%
        const affectedGames = sqlite
          .prepare(`SELECT DISTINCT game_id FROM prizes WHERE product_id = ? AND is_active = 1`)
          .all(productId) as { game_id: number }[];

        for (const { game_id } of affectedGames) {
          const remaining = sqlite
            .prepare(
              `SELECT id, probability_percent FROM prizes
               WHERE game_id = ? AND is_active = 1 AND (product_id IS NULL OR product_id != ?)
               ORDER BY sort_order ASC, id ASC`
            )
            .all(game_id, productId) as { id: number; probability_percent: number }[];

          sqlite
            .prepare(`UPDATE prizes SET is_active = 0 WHERE game_id = ? AND product_id = ? AND is_active = 1`)
            .run(game_id, productId);

          if (remaining.length > 0) {
            const sum = roundCurrency(
              remaining.reduce((acc, s) => acc + Number(s.probability_percent), 0)
            );
            const delta = roundCurrency(100 - sum);
            if (Math.abs(delta) > 0.001) {
              // Add freed probability to the largest remaining slice (usually consolation)
              let largest = remaining[0];
              for (const r of remaining) {
                if (r.probability_percent > largest.probability_percent) largest = r;
              }
              sqlite
                .prepare(`UPDATE prizes SET probability_percent = ? WHERE id = ?`)
                .run(roundCurrency(Number(largest.probability_percent) + delta), largest.id);
            }
          }
        }

        const hasHistory =
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM redemptions WHERE product_id = ?').get(productId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM stock_transfer_items WHERE product_id = ?').get(productId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM inventory_movements WHERE product_id = ?').get(productId) as { c: number }).c) > 0 ||
          Number((sqlite.prepare('SELECT COUNT(*) as c FROM prizes p JOIN game_outcomes o ON o.prize_id = p.id WHERE p.product_id = ?').get(productId) as { c: number }).c) > 0;

        if (hasHistory) {
          sqlite.prepare('UPDATE products SET is_active = 0 WHERE id = ?').run(productId);
          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: null,
            action: 'PRODUCT_ARCHIVED',
            entityType: 'PRODUCT',
            entityId: productId,
            details: `Archived product ${existing.name} (${existing.sku}) and rebalanced ${affectedGames.length} wheel(s)`,
          });
          return 'archived' as const;
        }

        sqlite.prepare('DELETE FROM prizes WHERE product_id = ?').run(productId);
        sqlite.prepare('DELETE FROM inventory WHERE product_id = ?').run(productId);
        sqlite.prepare('DELETE FROM products WHERE id = ?').run(productId);
        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: null,
          action: 'PRODUCT_DELETED',
          entityType: 'PRODUCT',
          entityId: productId,
          details: `Deleted product ${existing.name} (${existing.sku})`,
        });
        return 'deleted' as const;
      });

      res.json({
        ok: true,
        mode: result,
        message:
          result === 'archived'
            ? `${existing.name} archived from catalog & removed from active wheels (audit history preserved).`
            : `${existing.name} deleted permanently.`,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/inventory', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const locationType = req.query.locationType as 'WAREHOUSE' | 'BRANCH' | undefined;
      const locationId = req.query.locationId ? Number(req.query.locationId) : undefined;

      if (locationType === 'BRANCH' && locationId) {
        assertBranchAccess(user, locationId);
      }

      const rows = sqlite
        .prepare(
          `SELECT i.id, i.location_type, i.location_id, i.product_id, i.quantity, i.updated_at,
                  p.sku, p.name as product_name, p.category, p.selling_unit, p.unit_cost, p.minimum_stock_level, p.expiration_date,
                  CASE WHEN i.location_type = 'WAREHOUSE' THEN w.name ELSE b.name END as location_name
           FROM inventory i
           JOIN products p ON p.id = i.product_id
           LEFT JOIN warehouses w ON i.location_type = 'WAREHOUSE' AND w.id = i.location_id
           LEFT JOIN branches b ON i.location_type = 'BRANCH' AND b.id = i.location_id
           WHERE p.is_active = 1
           ORDER BY i.location_type DESC, i.location_id ASC, p.name ASC`
        )
        .all() as Record<string, unknown>[];

      const inventory = rows
        .filter((r) => {
          const lt = String(r.location_type);
          const lid = Number(r.location_id);
          if (locationType && lt !== locationType) return false;
          if (locationId && lid !== locationId) return false;
          if (lt === 'BRANCH') return userCanAccessBranch(user, lid);
          // Warehouse visibility for Owner & Managers
          return user.role === 'OWNER' || user.role === 'MANAGER';
        })
        .map((r) => ({
          id: Number(r.id),
          locationType: String(r.location_type),
          locationId: Number(r.location_id),
          locationName: String(r.location_name ?? 'Unknown'),
          productId: Number(r.product_id),
          sku: String(r.sku),
          productName: String(r.product_name),
          category: String(r.category),
          sellingUnit: String(r.selling_unit),
          unitCost: Number(r.unit_cost),
          quantity: Number(r.quantity),
          minimumStockLevel: Number(r.minimum_stock_level),
          expirationDate: (r.expiration_date as string | null) ?? null,
          updatedAt: String(r.updated_at),
        }));

      res.json({ inventory });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/inventory/movements', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    const rows = sqlite
      .prepare(
        `SELECT m.*, p.name as product_name, u.full_name as user_name,
                CASE WHEN m.location_type = 'WAREHOUSE' THEN w.name ELSE b.name END as location_name
         FROM inventory_movements m
         JOIN products p ON p.id = m.product_id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN warehouses w ON m.location_type = 'WAREHOUSE' AND w.id = m.location_id
         LEFT JOIN branches b ON m.location_type = 'BRANCH' AND b.id = m.location_id
         ORDER BY m.id DESC
         LIMIT 200`
      )
      .all() as Record<string, unknown>[];

    const movements = rows
      .filter((r) => {
        if (String(r.location_type) === 'BRANCH') {
          return userCanAccessBranch(user, Number(r.location_id));
        }
        return user.role === 'OWNER' || user.role === 'MANAGER';
      })
      .map((r) => ({
        id: Number(r.id),
        locationType: String(r.location_type),
        locationId: Number(r.location_id),
        locationName: String(r.location_name ?? 'Location'),
        productId: Number(r.product_id),
        productName: String(r.product_name),
        movementType: String(r.movement_type),
        quantityDelta: Number(r.quantity_delta),
        reason: String(r.reason),
        referenceId: (r.reference_id as string | null) ?? null,
        userId: Number(r.user_id),
        userName: String(r.user_name),
        createdAt: String(r.created_at),
      }));

    res.json({ movements });
  });

  app.post('/api/inventory/adjust', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const schema = z.object({
        locationType: z.enum(['WAREHOUSE', 'BRANCH']),
        locationId: z.number().int().positive(),
        productId: z.number().int().positive(),
        movementType: z.enum(['RECEIVED', 'SOLD', 'DAMAGED', 'EXPIRED', 'ADJUSTMENT', 'RETURNED']),
        quantityDelta: z.number().int().refine((n) => n !== 0, 'Quantity change cannot be zero.'),
        reason: z.string().min(3).max(240),
        referenceId: z.string().max(60).optional(),
      });
      const data = schema.parse(req.body);

      const signError = validateMovementSign(data.movementType, data.quantityDelta);
      if (signError) {
        return res.status(400).json({ error: signError });
      }

      if (data.locationType === 'WAREHOUSE' && user.role !== 'OWNER') {
        return res.status(403).json({ error: 'Only Owner can adjust central warehouse inventory.' });
      }
      if (data.locationType === 'BRANCH') {
        assertBranchAccess(user, data.locationId);
        if (user.role === 'CASHIER' && !['DAMAGED', 'RETURNED'].includes(data.movementType)) {
          return res.status(403).json({ error: 'Cashiers can only record damaged or returned items.' });
        }
      }

      const cleanRef = data.referenceId?.trim() || null;

      const newQty = runInTransaction(sqlite, () => {
        if (cleanRef) {
          const dup = sqlite
            .prepare(
              `SELECT id FROM inventory_movements
               WHERE location_type = ? AND location_id = ? AND product_id = ?
                 AND movement_type = ? AND reference_id = ?`
            )
            .get(data.locationType, data.locationId, data.productId, data.movementType, cleanRef) as
            | { id: number }
            | undefined;
          if (dup) {
            throw Object.assign(
              new Error(`Duplicate inventory adjustment blocked for reference "${cleanRef}".`),
              { statusCode: 409 }
            );
          }
        }

        const inv = sqlite
          .prepare(
            `SELECT id, quantity FROM inventory WHERE location_type = ? AND location_id = ? AND product_id = ?`
          )
          .get(data.locationType, data.locationId, data.productId) as
          | { id: number; quantity: number }
          | undefined;

        const currentQty = inv ? inv.quantity : 0;
        const nextQty = currentQty + data.quantityDelta;
        if (nextQty < 0) {
          throw new Error(`Insufficient stock: current quantity is ${currentQty}.`);
        }

        if (inv) {
          sqlite
            .prepare(`UPDATE inventory SET quantity = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(nextQty, inv.id);
        } else {
          sqlite
            .prepare(
              `INSERT INTO inventory (location_type, location_id, product_id, quantity) VALUES (?, ?, ?, ?)`
            )
            .run(data.locationType, data.locationId, data.productId, nextQty);
        }

        const movementId = Number(
          sqlite
            .prepare(
              `INSERT INTO inventory_movements (location_type, location_id, product_id, movement_type, quantity_delta, reason, reference_id, user_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              data.locationType,
              data.locationId,
              data.productId,
              data.movementType,
              data.quantityDelta,
              data.reason.trim(),
              cleanRef,
              user.id
            ).lastInsertRowid
        );

        const prod = sqlite
          .prepare('SELECT name, unit_cost, minimum_stock_level FROM products WHERE id = ?')
          .get(data.productId) as { name: string; unit_cost: number; minimum_stock_level: number };

        // Record damaged/expired inventory write-off value in the immutable financial ledger
        if (data.movementType === 'DAMAGED' || data.movementType === 'EXPIRED') {
          const lossVal = calculateStockValue(Math.abs(data.quantityDelta), prod.unit_cost);
          if (lossVal > 0) {
            postLedgerEntry(sqlite, {
              idempotencyKey: `inv-loss:${movementId}`,
              entryType: 'ADJUSTMENT',
              accountType: 'INVENTORY_ASSET',
              direction: 'OUTFLOW',
              amount: lossVal,
              branchId: data.locationType === 'BRANCH' ? data.locationId : null,
              referenceNo: cleanRef || `LOSS-${movementId}`,
              sourceTable: 'inventory_movements',
              sourceId: movementId,
              description: `${data.movementType} write-off: ${Math.abs(data.quantityDelta)}× ${prod.name} (${data.reason.trim()})`,
              recordedByUserId: user.id,
            });
          }
        }

        if (nextQty <= prod.minimum_stock_level) {
          createSmartNotification(sqlite, {
            branchId: data.locationType === 'BRANCH' ? data.locationId : null,
            severity: nextQty === 0 ? 'CRITICAL' : 'WARNING',
            category: 'LOW_INVENTORY',
            dedupKey: `low-stock-${data.locationType}-${data.locationId}-${data.productId}`,
            title: nextQty === 0 ? 'Prize Stock Depleted' : 'Low Prize Stock Warning',
            message: `${prod.name} is at ${nextQty} units (minimum: ${prod.minimum_stock_level}).`,
          });
        }

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: data.locationType === 'BRANCH' ? data.locationId : null,
          action: 'INVENTORY_ADJUSTMENT',
          entityType: 'INVENTORY',
          entityId: data.productId,
          details: `${data.movementType} (${data.quantityDelta > 0 ? '+' : ''}${data.quantityDelta}) for product #${data.productId}: ${data.reason}`,
        });

        const addedToGames =
          data.movementType === 'RECEIVED' && data.quantityDelta > 0
            ? autoAddProductByRule(sqlite, {
                trigger: 'stock_receive',
                productId: data.productId,
                locationType: data.locationType,
                locationId: data.locationId,
                userId: user.id,
              })
            : [];

        return { nextQty, addedToGames };
      });

      res.json({ ok: true, quantity: newQty.nextQty, addedToGames: newQty.addedToGames });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Stock Transfers
  app.get('/api/transfers', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    const rows = sqlite
      .prepare(
        `SELECT t.*,
                CASE WHEN t.source_type = 'WAREHOUSE' THEN w.name ELSE sb.name END as source_name,
                db.name as destination_branch_name,
                ru.full_name as requested_by_name,
                au.full_name as approved_by_name
         FROM stock_transfers t
         LEFT JOIN warehouses w ON t.source_type = 'WAREHOUSE' AND w.id = t.source_id
         LEFT JOIN branches sb ON t.source_type = 'BRANCH' AND sb.id = t.source_id
         JOIN branches db ON db.id = t.destination_branch_id
         JOIN users ru ON ru.id = t.requested_by_user_id
         LEFT JOIN users au ON au.id = t.approved_by_user_id
         ORDER BY t.id DESC`
      )
      .all() as Record<string, unknown>[];

    const itemsStmt = sqlite.prepare(
      `SELECT sti.*, p.name as product_name, p.sku
       FROM stock_transfer_items sti
       JOIN products p ON p.id = sti.product_id
       WHERE sti.transfer_id = ?`
    );

    const transfers = rows
      .filter((r) => {
        if (user.role === 'OWNER' || user.canViewConsolidated) return true;
        const destMatch = user.branchIds.includes(Number(r.destination_branch_id));
        const srcMatch =
          String(r.source_type) === 'BRANCH' && user.branchIds.includes(Number(r.source_id));
        return destMatch || srcMatch;
      })
      .map((r) => {
        const items = itemsStmt.all(Number(r.id)) as Record<string, unknown>[];
        return {
          id: Number(r.id),
          referenceNo: String(r.reference_no),
          sourceType: String(r.source_type),
          sourceId: Number(r.source_id),
          sourceName: String(r.source_name ?? 'Source'),
          destinationBranchId: Number(r.destination_branch_id),
          destinationBranchName: String(r.destination_branch_name),
          status: String(r.status),
          notes: String(r.notes),
          requestedByUserId: Number(r.requested_by_user_id),
          requestedByName: String(r.requested_by_name),
          approvedByUserId: r.approved_by_user_id === null ? null : Number(r.approved_by_user_id),
          approvedByName: (r.approved_by_name as string | null) ?? null,
          dispatchedAt: (r.dispatched_at as string | null) ?? null,
          receivedAt: (r.received_at as string | null) ?? null,
          createdAt: String(r.created_at),
          items: items.map((i) => ({
            id: Number(i.id),
            productId: Number(i.product_id),
            productName: String(i.product_name),
            sku: String(i.sku),
            quantity: Number(i.quantity),
            receivedQuantity: i.received_quantity === null ? null : Number(i.received_quantity),
          })),
        };
      });

    res.json({ transfers });
  });

  app.post('/api/transfers', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const schema = z.object({
        sourceType: z.enum(['WAREHOUSE', 'BRANCH']),
        sourceId: z.number().int().min(0),
        destinationBranchId: z.number().int().positive(),
        notes: z.string().max(240).default(''),
        items: z
          .array(
            z.object({
              productId: z.number().int().positive(),
              quantity: z.number().int().positive(),
            })
          )
          .min(1),
      });
      const parsed = schema.parse(req.body);
      const data = {
        ...parsed,
        sourceId: parsed.sourceType === 'WAREHOUSE' && parsed.sourceId === 0 ? 1 : parsed.sourceId,
      };
      if (data.sourceType === 'BRANCH' && data.sourceId <= 0) {
        return res.status(400).json({ error: 'Valid source branch ID is required.' });
      }
      if (data.sourceType === 'BRANCH' && data.sourceId === data.destinationBranchId) {
        return res.status(400).json({ error: 'Source and destination branch cannot be the same.' });
      }
      if (user.role === 'MANAGER') {
        assertBranchAccess(user, data.destinationBranchId);
      }

      const refNo = `TRF-${Date.now().toString(36).toUpperCase()}`;
      const transferId = runInTransaction(sqlite, () => {
        const id = Number(
          sqlite
            .prepare(
              `INSERT INTO stock_transfers (reference_no, source_type, source_id, destination_branch_id, status, notes, requested_by_user_id)
               VALUES (?, ?, ?, ?, 'REQUESTED', ?, ?)`
            )
            .run(
              refNo,
              data.sourceType,
              data.sourceId,
              data.destinationBranchId,
              data.notes.trim(),
              user.id
            ).lastInsertRowid
        );

        const itemStmt = sqlite.prepare(
          `INSERT INTO stock_transfer_items (transfer_id, product_id, quantity) VALUES (?, ?, ?)`
        );
        for (const item of data.items) {
          itemStmt.run(id, item.productId, item.quantity);
        }

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: data.destinationBranchId,
          action: 'TRANSFER_REQUESTED',
          entityType: 'STOCK_TRANSFER',
          entityId: id,
          details: `Requested stock transfer ${refNo} (${data.items.length} line items)`,
        });
        return id;
      });

      res.status(201).json({ id: transferId, referenceNo: refNo });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/transfers/:id/approve', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const schema = z.object({ approve: z.boolean().default(true) });
      const { approve } = schema.parse(req.body ?? {});

      runInTransaction(sqlite, () => {
        const trf = sqlite.prepare('SELECT * FROM stock_transfers WHERE id = ?').get(id) as
          | Record<string, unknown>
          | undefined;
        if (!trf) throw Object.assign(new Error('Transfer not found.'), { statusCode: 404 });
        if (trf.status !== 'REQUESTED') {
          throw new Error(`Cannot approve/reject transfer in ${trf.status} status.`);
        }
        const nextStatus = approve ? 'APPROVED' : 'REJECTED';
        sqlite
          .prepare(
            `UPDATE stock_transfers SET status = ?, approved_by_user_id = ?, updated_at = datetime('now') WHERE id = ?`
          )
          .run(nextStatus, req.authUser!.id, id);

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: Number(trf.destination_branch_id),
          action: approve ? 'TRANSFER_APPROVED' : 'TRANSFER_REJECTED',
          entityType: 'STOCK_TRANSFER',
          entityId: id,
          details: `${nextStatus} transfer ${trf.reference_no}`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/transfers/:id/dispatch', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const user = req.authUser!;

      runInTransaction(sqlite, () => {
        const trf = sqlite.prepare('SELECT * FROM stock_transfers WHERE id = ?').get(id) as
          | Record<string, unknown>
          | undefined;
        if (!trf) throw Object.assign(new Error('Transfer not found.'), { statusCode: 404 });
        if (trf.status !== 'APPROVED') {
          throw new Error('Transfer must be APPROVED before dispatch.');
        }
        if (String(trf.source_type) === 'WAREHOUSE' && user.role !== 'OWNER') {
          throw Object.assign(new Error('Only Owner can dispatch from Central Warehouse.'), {
            statusCode: 403,
          });
        }
        if (String(trf.source_type) === 'BRANCH') {
          assertBranchAccess(user, Number(trf.source_id));
        }

        const items = sqlite
          .prepare('SELECT * FROM stock_transfer_items WHERE transfer_id = ?')
          .all(id) as { id: number; product_id: number; quantity: number }[];

        for (const item of items) {
          const inv = sqlite
            .prepare(
              `SELECT id, quantity FROM inventory WHERE location_type = ? AND location_id = ? AND product_id = ?`
            )
            .get(String(trf.source_type), Number(trf.source_id), item.product_id) as
            | { id: number; quantity: number }
            | undefined;

          if (!inv || inv.quantity < item.quantity) {
            throw new Error(
              `Insufficient source stock for product #${item.product_id} (available: ${inv?.quantity ?? 0}, requested: ${item.quantity}).`
            );
          }

          sqlite
            .prepare(`UPDATE inventory SET quantity = quantity - ?, updated_at = datetime('now') WHERE id = ?`)
            .run(item.quantity, inv.id);

          sqlite
            .prepare(
              `INSERT INTO inventory_movements (location_type, location_id, product_id, movement_type, quantity_delta, reason, reference_id, user_id)
               VALUES (?, ?, ?, 'TRANSFERRED_OUT', ?, ?, ?, ?)`
            )
            .run(
              String(trf.source_type),
              Number(trf.source_id),
              item.product_id,
              -item.quantity,
              `Stock transfer dispatch to branch #${trf.destination_branch_id}`,
              String(trf.reference_no),
              user.id
            );
        }

        sqlite
          .prepare(
            `UPDATE stock_transfers SET status = 'DISPATCHED', dispatched_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
          )
          .run(id);

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: Number(trf.destination_branch_id),
          action: 'TRANSFER_DISPATCHED',
          entityType: 'STOCK_TRANSFER',
          entityId: id,
          details: `Dispatched transfer ${trf.reference_no}`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/transfers/:id/receive', requireAuth, requireRole('OWNER', 'MANAGER', 'CASHIER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const user = req.authUser!;
      const schema = z.object({
        receivedItems: z
          .array(
            z.object({
              itemId: z.number().int().positive(),
              receivedQuantity: z.number().int().min(0),
            })
          )
          .optional(),
      });
      const body = schema.parse(req.body ?? {});

      const addedToGames = runInTransaction(sqlite, () => {
        const trf = sqlite.prepare('SELECT * FROM stock_transfers WHERE id = ?').get(id) as
          | Record<string, unknown>
          | undefined;
        if (!trf) throw Object.assign(new Error('Transfer not found.'), { statusCode: 404 });
        if (trf.status !== 'DISPATCHED') {
          throw new Error('Transfer must be DISPATCHED before receiving.');
        }

        const destBranchId = Number(trf.destination_branch_id);
        assertBranchAccess(user, destBranchId);

        const items = sqlite
          .prepare('SELECT * FROM stock_transfer_items WHERE transfer_id = ?')
          .all(id) as { id: number; product_id: number; quantity: number }[];

        let hasShortage = false;
        for (const item of items) {
          const override = body.receivedItems?.find((x) => x.itemId === item.id);
          const qtyReceived = override ? override.receivedQuantity : item.quantity;
          if (qtyReceived !== item.quantity) hasShortage = true;

          sqlite
            .prepare('UPDATE stock_transfer_items SET received_quantity = ? WHERE id = ?')
            .run(qtyReceived, item.id);

          if (qtyReceived > 0) {
            const destInv = sqlite
              .prepare(
                `SELECT id FROM inventory WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
              )
              .get(destBranchId, item.product_id) as { id: number } | undefined;

            if (destInv) {
              sqlite
                .prepare(`UPDATE inventory SET quantity = quantity + ?, updated_at = datetime('now') WHERE id = ?`)
                .run(qtyReceived, destInv.id);
            } else {
              sqlite
                .prepare(
                  `INSERT INTO inventory (location_type, location_id, product_id, quantity) VALUES ('BRANCH', ?, ?, ?)`
                )
                .run(destBranchId, item.product_id, qtyReceived);
            }

            sqlite
              .prepare(
                `INSERT INTO inventory_movements (location_type, location_id, product_id, movement_type, quantity_delta, reason, reference_id, user_id)
                 VALUES ('BRANCH', ?, ?, 'TRANSFERRED_IN', ?, ?, ?, ?)`
              )
              .run(
                destBranchId,
                item.product_id,
                qtyReceived,
                `Received stock transfer ${trf.reference_no}`,
                String(trf.reference_no),
                user.id
              );
          }
        }

        sqlite
          .prepare(
            `UPDATE stock_transfers SET status = 'RECEIVED', received_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
          )
          .run(id);

        if (hasShortage) {
          createSmartNotification(sqlite, {
            branchId: destBranchId,
            severity: 'WARNING',
            category: 'TRANSFER_DISCREPANCY',
            dedupKey: `transfer-diff-${id}`,
            title: 'Stock Transfer Quantity Discrepancy',
            message: `Transfer ${trf.reference_no} received with quantity differences against dispatched manifest.`,
          });
        }

        const autoAddedGames = new Set<string>();
        for (const item of items) {
          const override = body.receivedItems?.find((x) => x.itemId === item.id);
          const qtyReceived = override ? override.receivedQuantity : item.quantity;
          if (qtyReceived > 0) {
            const added = autoAddProductByRule(sqlite, {
              trigger: 'transfer_receive',
              productId: item.product_id,
              locationType: 'BRANCH',
              locationId: destBranchId,
              userId: user.id,
            });
            added.forEach((g) => autoAddedGames.add(g));
          }
        }

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: destBranchId,
          action: 'TRANSFER_RECEIVED',
          entityType: 'STOCK_TRANSFER',
          entityId: id,
          details: `Confirmed receipt of transfer ${trf.reference_no}`,
        });

        return Array.from(autoAddedGames);
      });

      res.json({ ok: true, addedToGames });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/transfers/:id', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const user = req.authUser!;
      const trf = sqlite.prepare('SELECT * FROM stock_transfers WHERE id = ?').get(id) as
        | { id: number; reference_no: string; status: string; destination_branch_id: number }
        | undefined;
      if (!trf) return res.status(404).json({ error: 'Transfer not found.' });
      assertBranchAccess(user, trf.destination_branch_id);

      if (!['REQUESTED', 'APPROVED', 'REJECTED'].includes(trf.status)) {
        return res.status(409).json({
          error: `Cannot delete transfer ${trf.reference_no} once it is ${trf.status}.`,
        });
      }

      runInTransaction(sqlite, () => {
        sqlite.prepare('DELETE FROM stock_transfer_items WHERE transfer_id = ?').run(id);
        sqlite.prepare('DELETE FROM stock_transfers WHERE id = ?').run(id);
        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: trf.destination_branch_id,
          action: 'TRANSFER_DELETED',
          entityType: 'STOCK_TRANSFER',
          entityId: id,
          details: `Cancelled/deleted pending transfer ${trf.reference_no}`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // ---------------------------------------------------------------------------
  // LEGAL AUTHORIZATION, EMERGENCY PAUSE & GAME CONFIGURATION
  // ---------------------------------------------------------------------------
  app.get('/api/legal', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    const rows = sqlite
      .prepare(
        `SELECT l.*, b.name as branch_name, u.full_name as verified_by_name
         FROM legal_authorizations l
         LEFT JOIN branches b ON b.id = l.branch_id
         LEFT JOIN users u ON u.id = l.verified_by_user_id
         ORDER BY l.id DESC`
      )
      .all() as Record<string, unknown>[];

    const authorizations = rows
      .filter((r) => r.branch_id === null || userCanAccessBranch(user, Number(r.branch_id)))
      .map((r) => ({
        id: Number(r.id),
        branchId: r.branch_id === null ? null : Number(r.branch_id),
        branchName: (r.branch_name as string | null) ?? 'All Branches',
        title: String(r.title),
        issuingAuthority: String(r.issuing_authority),
        referenceNumber: String(r.reference_number),
        validFrom: String(r.valid_from),
        validUntil: String(r.valid_until),
        approvedRulesSummary: String(r.approved_rules_summary),
        documentNotes: String(r.document_notes),
        status: String(r.status),
        verifiedByUserId: r.verified_by_user_id === null ? null : Number(r.verified_by_user_id),
        verifiedByName: (r.verified_by_name as string | null) ?? null,
        verifiedAt: (r.verified_at as string | null) ?? null,
        createdAt: String(r.created_at),
      }));

    res.json({ authorizations });
  });

  app.post('/api/legal', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        branchId: z.number().int().positive().nullable().optional(),
        title: z.string().min(3).max(160),
        issuingAuthority: z.string().min(2).max(160),
        referenceNumber: z.string().min(2).max(80),
        validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        approvedRulesSummary: z.string().min(5).max(500),
        documentNotes: z.string().max(500).default(''),
      });
      const data = schema.parse(req.body);
      if (data.validUntil < data.validFrom) {
        return res.status(400).json({ error: 'Validity end date cannot precede start date.' });
      }

      const id = Number(
        sqlite
          .prepare(
            `INSERT INTO legal_authorizations (branch_id, title, issuing_authority, reference_number, valid_from, valid_until, approved_rules_summary, document_notes, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT')`
          )
          .run(
            data.branchId ?? null,
            data.title.trim(),
            data.issuingAuthority.trim(),
            data.referenceNumber.trim(),
            data.validFrom,
            data.validUntil,
            data.approvedRulesSummary.trim(),
            data.documentNotes.trim()
          ).lastInsertRowid
      );

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: data.branchId ?? null,
        action: 'LEGAL_AUTH_RECORDED',
        entityType: 'LEGAL_AUTHORIZATION',
        entityId: id,
        details: `Recorded permit ${data.referenceNumber} (${data.issuingAuthority}) in DRAFT status`,
      });

      res.status(201).json({ id });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/legal/:id/status', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const schema = z.object({ status: z.enum(['VERIFIED', 'REVOKED', 'EXPIRED', 'DRAFT']) });
      const { status } = schema.parse(req.body);

      const existing = sqlite
        .prepare('SELECT id, branch_id, reference_number FROM legal_authorizations WHERE id = ?')
        .get(id) as { id: number; branch_id: number | null; reference_number: string } | undefined;
      if (!existing) return res.status(404).json({ error: 'Authorization record not found.' });

      sqlite
        .prepare(
          `UPDATE legal_authorizations
           SET status = ?,
               verified_by_user_id = CASE WHEN ? = 'VERIFIED' THEN ? ELSE verified_by_user_id END,
               verified_at = CASE WHEN ? = 'VERIFIED' THEN datetime('now') ELSE verified_at END,
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(status, status, req.authUser!.id, status, id);

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: existing.branch_id,
        action: 'LEGAL_AUTH_STATUS_CHANGED',
        entityType: 'LEGAL_AUTHORIZATION',
        entityId: id,
        details: `Permit ${existing.reference_number} set to ${status}`,
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.patch('/api/legal/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const schema = z.object({
        branchId: z.number().int().positive().nullable().optional(),
        title: z.string().min(3).max(160).optional(),
        issuingAuthority: z.string().min(2).max(160).optional(),
        referenceNumber: z.string().min(2).max(80).optional(),
        validFrom: z.string().min(8).max(20).optional(),
        validUntil: z.string().min(8).max(20).optional(),
        rulesSummary: z.string().max(1000).optional(),
        notes: z.string().max(1000).optional(),
        status: z.enum(['VERIFIED', 'REVOKED', 'EXPIRED', 'DRAFT']).optional(),
      });
      const data = schema.parse(req.body ?? {});
      const existing = sqlite.prepare('SELECT * FROM legal_authorizations WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Authorization record not found.' });

      const nextBranchId =
        data.branchId !== undefined
          ? data.branchId
          : existing.branch_id === null
          ? null
          : Number(existing.branch_id);
      const nextStatus = data.status ?? String(existing.status);

      sqlite
        .prepare(
          `UPDATE legal_authorizations
           SET branch_id = ?, title = ?, issuing_authority = ?, reference_number = ?,
               valid_from = ?, valid_until = ?, approved_rules_summary = ?, document_notes = ?, status = ?,
               updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(
          nextBranchId,
          data.title ? data.title.trim() : String(existing.title),
          data.issuingAuthority ? data.issuingAuthority.trim() : String(existing.issuing_authority),
          data.referenceNumber ? data.referenceNumber.trim() : String(existing.reference_number),
          data.validFrom ?? String(existing.valid_from),
          data.validUntil ?? String(existing.valid_until),
          data.rulesSummary !== undefined
            ? data.rulesSummary.trim()
            : String(existing.approved_rules_summary),
          data.notes !== undefined ? data.notes.trim() : String(existing.document_notes),
          nextStatus,
          id
        );

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: nextBranchId,
        action: 'LEGAL_AUTH_UPDATED',
        entityType: 'LEGAL_AUTHORIZATION',
        entityId: id,
        details: `Updated permit ${data.referenceNumber ?? existing.reference_number}`,
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/legal/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const existing = sqlite
        .prepare('SELECT id, branch_id, title, reference_number FROM legal_authorizations WHERE id = ?')
        .get(id) as
        | { id: number; branch_id: number | null; title: string; reference_number: string }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Authorization record not found.' });

      sqlite.prepare('DELETE FROM legal_authorizations WHERE id = ?').run(id);
      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: existing.branch_id,
        action: 'LEGAL_AUTH_DELETED',
        entityType: 'LEGAL_AUTHORIZATION',
        entityId: id,
        details: `Deleted permit ${existing.title} (${existing.reference_number})`,
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/system/pause-state', requireAuth, (_req: AuthedRequest, res: Response) => {
    res.json({
      emergencyPaused: getSetting(appDb, 'emergency_paused') === 'true',
      emergencyPauseReason: getSetting(appDb, 'emergency_pause_reason', ''),
      businessName: getSetting(appDb, 'business_name', 'Roletang Swerte'),
      isDemoData: getSetting(appDb, 'is_demo_data') === 'true',
    });
  });

  app.post('/api/system/emergency-pause', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        paused: z.boolean(),
        reason: z.string().max(240).default(''),
      });
      const data = schema.parse(req.body);
      if (data.paused && data.reason.trim().length < 3) {
        return res.status(400).json({ error: 'Please specify a reason for pausing paid play.' });
      }

      runInTransaction(sqlite, () => {
        sqlite
          .prepare(`INSERT OR REPLACE INTO system_settings (key, value) VALUES ('emergency_paused', ?)`)
          .run(data.paused ? 'true' : 'false');
        sqlite
          .prepare(`INSERT OR REPLACE INTO system_settings (key, value) VALUES ('emergency_pause_reason', ?)`)
          .run(data.paused ? data.reason.trim() : '');

        createSmartNotification(sqlite, {
          branchId: null,
          severity: data.paused ? 'CRITICAL' : 'INFO',
          category: 'OPERATIONS_CONTROL',
          title: data.paused ? 'Emergency Paid-Play Pause Activated' : 'Authorized Operations Resumed',
          message: data.paused
            ? `Owner paused all paid Roleta sessions: ${data.reason.trim()}`
            : 'Owner resumed authorized Roleta operations across verified branches.',
        });

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: null,
          action: data.paused ? 'EMERGENCY_PAUSE_ON' : 'EMERGENCY_PAUSE_OFF',
          entityType: 'SYSTEM',
          details: data.paused ? `Paused: ${data.reason.trim()}` : 'Resumed authorized play',
        });
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/games/auto-add-settings', requireAuth, (_req: AuthedRequest, res: Response) => {
    try {
      const settings = getWheelAutoAddSettings(sqlite);
      res.json({ settings });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.patch(
    '/api/games/auto-add-settings',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const schema = z.object({
          enabled: z.boolean().optional(),
          targetGameId: z.number().int().positive().nullable().optional(),
          defaultProbability: z.number().min(0.5).max(50).optional(),
          applyOnNewProduct: z.boolean().optional(),
          applyOnStockReceive: z.boolean().optional(),
          applyOnTransferReceive: z.boolean().optional(),
        });
        const patch = schema.parse(req.body ?? {});
        const current = getWheelAutoAddSettings(sqlite);
        const next: WheelAutoAddConfig = {
          enabled: patch.enabled ?? current.enabled,
          targetGameId:
            patch.targetGameId !== undefined ? patch.targetGameId : current.targetGameId,
          defaultProbability:
            patch.defaultProbability !== undefined
              ? roundCurrency(patch.defaultProbability)
              : current.defaultProbability,
          applyOnNewProduct: patch.applyOnNewProduct ?? current.applyOnNewProduct,
          applyOnStockReceive: patch.applyOnStockReceive ?? current.applyOnStockReceive,
          applyOnTransferReceive: patch.applyOnTransferReceive ?? current.applyOnTransferReceive,
        };

        if (next.targetGameId !== null) {
          const exists = sqlite
            .prepare('SELECT id FROM games WHERE id = ?')
            .get(next.targetGameId);
          if (!exists) {
            return res.status(404).json({ error: 'Selected target Roleta wheel was not found.' });
          }
        }

        runInTransaction(sqlite, () => {
          saveWheelAutoAddSettings(sqlite, next);
          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: null,
            action: 'WHEEL_AUTO_ADD_UPDATED',
            entityType: 'SYSTEM',
            entityId: 0,
            details: `Spin wheel auto-add ${next.enabled ? 'ENABLED' : 'PAUSED'} (default ${next.defaultProbability}%, target: ${next.targetGameId ? `game #${next.targetGameId}` : 'matching active wheels'})`,
          });
        });

        res.json({ settings: next });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.post(
    '/api/games/auto-add-sync',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const schema = z.object({
          productId: z.number().int().positive().optional(),
          gameId: z.number().int().positive().optional(),
          probabilityPercent: z.number().min(0.5).max(50).optional(),
        });
        const body = schema.parse(req.body ?? {});
        const cfg = getWheelAutoAddSettings(sqlite);
        const prob = body.probabilityPercent ?? cfg.defaultProbability;

        const summary = runInTransaction(sqlite, () => {
          const productsToSync = body.productId
            ? (sqlite
                .prepare(
                  `SELECT id, name, category, unit_cost FROM products WHERE id = ? AND is_active = 1`
                )
                .all(body.productId) as Array<{
                id: number;
                name: string;
                category: string;
                unit_cost: number;
              }>)
            : (sqlite
                .prepare(
                  `SELECT DISTINCT p.id, p.name, p.category, p.unit_cost
                   FROM products p
                   JOIN inventory i ON i.product_id = p.id
                   WHERE p.is_active = 1 AND i.quantity > 0
                   ORDER BY p.id ASC`
                )
                .all() as Array<{
                id: number;
                name: string;
                category: string;
                unit_cost: number;
              }>);

          let addedCount = 0;
          const touchedGames = new Set<string>();

          for (const prod of productsToSync) {
            let targetIds: number[];
            if (body.gameId) {
              targetIds = [body.gameId];
            } else if (cfg.targetGameId) {
              targetIds = [cfg.targetGameId];
            } else {
              // Match branch wheels where this product is stocked; if in warehouse, all active wheels
              const invLocs = sqlite
                .prepare(
                  `SELECT location_type, location_id FROM inventory WHERE product_id = ? AND quantity > 0`
                )
                .all(prod.id) as Array<{ location_type: 'WAREHOUSE' | 'BRANCH'; location_id: number }>;
              const matched = new Set<number>();
              for (const loc of invLocs) {
                for (const gid of resolveAutoAddTargetGameIds(
                  sqlite,
                  cfg,
                  loc.location_type,
                  loc.location_id
                )) {
                  matched.add(gid);
                }
              }
              if (matched.size === 0) {
                for (const gid of resolveAutoAddTargetGameIds(sqlite, cfg)) {
                  matched.add(gid);
                }
              }
              targetIds = Array.from(matched);
            }

            for (const gid of targetIds) {
              const resAdd = ensureProductOnWheel(sqlite, {
                gameId: gid,
                productId: prod.id,
                name: prod.name,
                category: prod.category,
                unitCost: prod.unit_cost,
                probabilityPercent: prob,
                userId: req.authUser!.id,
                triggerLabel: body.productId ? '1-click add to wheel' : 'Inventory wheel sync',
              });
              if (resAdd.added) {
                addedCount += 1;
                touchedGames.add(resAdd.gameName);
              }
            }
          }

          return { addedCount, touchedGames: Array.from(touchedGames) };
        });

        res.json(summary);
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.get('/api/games', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const filterBranchId = req.query.branchId ? Number(req.query.branchId) : null;
      if (filterBranchId) assertBranchAccess(user, filterBranchId);

      const rows = sqlite
        .prepare(
          `SELECT g.*, b.name as branch_name
           FROM games g
           LEFT JOIN branches b ON b.id = g.branch_id
           ORDER BY g.id ASC`
        )
        .all() as Record<string, unknown>[];

      const games = rows
        .filter((r) => {
          const bid = r.branch_id === null ? null : Number(r.branch_id);
          if (filterBranchId && bid !== null && bid !== filterBranchId) return false;
          if (bid === null) return true;
          return userCanAccessBranch(user, bid);
        })
        .map((r) => {
          const gameId = Number(r.id);
          const effectiveBranchId = filterBranchId ?? (r.branch_id === null ? null : Number(r.branch_id));
          return {
            id: gameId,
            branchId: r.branch_id === null ? null : Number(r.branch_id),
            branchName: (r.branch_name as string | null) ?? 'All Branches',
            name: String(r.name),
            description: String(r.description),
            playPrice: Number(r.play_price),
            effectiveDate: String(r.effective_date),
            rulesText: String(r.rules_text),
            isActive: Number(r.is_active) === 1,
            prizes: loadPrizesForGame(appDb, gameId, effectiveBranchId),
          };
        });

      res.json({ games });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/games', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const prizeInputSchema = z.object({
        productId: z.number().int().positive().nullable().optional(),
        name: z.string().min(1).max(100),
        category: z.string().min(1).max(60),
        colorHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#0F766E'),
        unitCost: z.number().min(0),
        probabilityPercent: z.number().positive().max(100),
        isConsolation: z.boolean().default(false),
        isActive: z.boolean().default(true),
      });

      const schema = z.object({
        branchId: z.number().int().positive().nullable().optional(),
        name: z.string().min(2).max(120),
        description: z.string().max(300).default(''),
        playPrice: z.number().positive(),
        effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        rulesText: z.string().min(5).max(800),
        prizes: z.array(prizeInputSchema).min(2).optional(),
      });
      const data = schema.parse(req.body);

      if (data.prizes) {
        const activeSum = roundCurrency(
          data.prizes.filter((p) => p.isActive).reduce((acc, p) => acc + p.probabilityPercent, 0)
        );
        if (Math.abs(activeSum - 100) > 0.01) {
          return res.status(400).json({
            error: `Active prize probabilities must total 100.00% (currently ${activeSum.toFixed(2)}%).`,
          });
        }
      }

      const id = runInTransaction(sqlite, () => {
        const gameId = Number(
          sqlite
            .prepare(
              `INSERT INTO games (branch_id, name, description, play_price, effective_date, rules_text, is_active)
               VALUES (?, ?, ?, ?, ?, ?, 1)`
            )
            .run(
              data.branchId ?? null,
              data.name.trim(),
              data.description.trim(),
              roundCurrency(data.playPrice),
              data.effectiveDate,
              data.rulesText.trim()
            ).lastInsertRowid
        );

        if (data.prizes) {
          const ins = sqlite.prepare(
            `INSERT INTO prizes (game_id, product_id, name, category, color_hex, unit_cost, probability_percent, is_consolation, is_active, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          data.prizes.forEach((p, idx) => {
            ins.run(
              gameId,
              p.productId ?? null,
              p.name.trim(),
              p.category.trim(),
              p.colorHex,
              roundCurrency(p.unitCost),
              p.probabilityPercent,
              p.isConsolation ? 1 : 0,
              p.isActive ? 1 : 0,
              idx + 1
            );
          });
        }

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: data.branchId ?? null,
          action: 'GAME_CREATED',
          entityType: 'GAME',
          entityId: gameId,
          details: `Created game "${data.name}" at ₱${data.playPrice}${
            data.prizes ? ` with ${data.prizes.length} slices` : ''
          }`,
        });

        return gameId;
      });

      res.status(201).json({ id });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.patch('/api/games/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const gameId = Number(req.params.id);
      const existing = sqlite.prepare('SELECT * FROM games WHERE id = ?').get(gameId) as
        | Record<string, unknown>
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Game configuration not found.' });

      const schema = z.object({
        branchId: z.number().int().positive().nullable().optional(),
        name: z.string().min(2).max(120).optional(),
        description: z.string().max(300).optional(),
        playPrice: z.number().positive().optional(),
        effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        rulesText: z.string().min(5).max(800).optional(),
        isActive: z.boolean().optional(),
      });
      const data = schema.parse(req.body);

      const nextBranchId =
        data.branchId !== undefined
          ? data.branchId
          : existing.branch_id === null
          ? null
          : Number(existing.branch_id);

      sqlite
        .prepare(
          `UPDATE games
           SET branch_id = ?, name = ?, description = ?, play_price = ?, effective_date = ?, rules_text = ?, is_active = ?, updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(
          nextBranchId,
          String(data.name ?? existing.name).trim(),
          String(data.description ?? existing.description).trim(),
          data.playPrice !== undefined ? roundCurrency(data.playPrice) : Number(existing.play_price),
          String(data.effectiveDate ?? existing.effective_date),
          String(data.rulesText ?? existing.rules_text).trim(),
          data.isActive !== undefined ? (data.isActive ? 1 : 0) : Number(existing.is_active),
          gameId
        );

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: nextBranchId,
        action: 'GAME_UPDATED',
        entityType: 'GAME',
        entityId: gameId,
        details: `Updated game config #${gameId}`,
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/games/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const gameId = Number(req.params.id);
      const existing = sqlite
        .prepare('SELECT id, branch_id, name FROM games WHERE id = ?')
        .get(gameId) as { id: number; branch_id: number | null; name: string } | undefined;
      if (!existing) return res.status(404).json({ error: 'Roleta game not found.' });

      const mode = runInTransaction(sqlite, () => {
        const autoTarget = getWheelAutoAddSettings(sqlite);
        if (autoTarget.targetGameId === gameId) {
          saveWheelAutoAddSettings(sqlite, { ...autoTarget, targetGameId: null });
        }

        const sessionCount = (
          sqlite.prepare('SELECT COUNT(*) as c FROM game_sessions WHERE game_id = ?').get(gameId) as {
            c: number;
          }
        ).c;

        if (sessionCount > 0) {
          sqlite
            .prepare(`UPDATE games SET is_active = 0, updated_at = datetime('now') WHERE id = ?`)
            .run(gameId);
          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: existing.branch_id,
            action: 'GAME_ARCHIVED',
            entityType: 'GAME',
            entityId: gameId,
            details: `Deactivated Roleta wheel "${existing.name}" (${sessionCount} recorded spins preserved)`,
          });
          return 'archived' as const;
        }

        sqlite.prepare('DELETE FROM prizes WHERE game_id = ?').run(gameId);
        sqlite.prepare('DELETE FROM games WHERE id = ?').run(gameId);
        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: existing.branch_id,
          action: 'GAME_DELETED',
          entityType: 'GAME',
          entityId: gameId,
          details: `Deleted Roleta wheel "${existing.name}"`,
        });
        return 'deleted' as const;
      });

      res.json({
        ok: true,
        mode,
        message:
          mode === 'archived'
            ? `"${existing.name}" has spin history and was deactivated to preserve audit records.`
            : `"${existing.name}" deleted permanently.`,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.put('/api/games/:id/prizes', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const gameId = Number(req.params.id);
      const existingGame = sqlite.prepare('SELECT id, branch_id FROM games WHERE id = ?').get(gameId) as
        | { id: number; branch_id: number | null }
        | undefined;
      if (!existingGame) return res.status(404).json({ error: 'Game not found.' });

      const schema = z.object({
        prizes: z
          .array(
            z.object({
              productId: z.number().int().positive().nullable().optional(),
              name: z.string().min(1).max(100),
              category: z.string().min(1).max(60),
              colorHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#0F766E'),
              unitCost: z.number().min(0),
              probabilityPercent: z.number().positive().max(100),
              isConsolation: z.boolean().default(false),
              isActive: z.boolean().default(true),
            })
          )
          .min(2),
      });
      const data = schema.parse(req.body);

      const activeSum = roundCurrency(
        data.prizes
          .filter((p) => p.isActive)
          .reduce((acc, p) => acc + p.probabilityPercent, 0)
      );
      if (Math.abs(activeSum - 100) > 0.01) {
        return res.status(400).json({
          error: `Active prize probabilities must total 100.00% (currently ${activeSum.toFixed(2)}%).`,
        });
      }

      runInTransaction(sqlite, () => {
        // Deactivate old prizes rather than deleting if referenced by historical game_outcomes
        sqlite.prepare('UPDATE prizes SET is_active = 0 WHERE game_id = ?').run(gameId);

        const ins = sqlite.prepare(
          `INSERT INTO prizes (game_id, product_id, name, category, color_hex, unit_cost, probability_percent, is_consolation, is_active, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        data.prizes.forEach((p, idx) => {
          ins.run(
            gameId,
            p.productId ?? null,
            p.name.trim(),
            p.category.trim(),
            p.colorHex,
            roundCurrency(p.unitCost),
            p.probabilityPercent,
            p.isConsolation ? 1 : 0,
            p.isActive ? 1 : 0,
            idx + 1
          );
        });

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: existingGame.branch_id,
          action: 'PRIZE_CONFIG_UPDATED',
          entityType: 'GAME',
          entityId: gameId,
          details: `Updated ${data.prizes.length} prize tiers (active sum: ${activeSum}%)`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // ---------------------------------------------------------------------------
  // BACKEND-AUTHORITATIVE ROLETA PLAY, REDEMPTIONS & REFUNDS
  // ---------------------------------------------------------------------------
  app.get('/api/play/status', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const branchId = Number(req.query.branchId);
      const gameId = Number(req.query.gameId);
      const deviceId = req.query.deviceId ? Number(req.query.deviceId) : null;
      if (!branchId || !gameId) {
        return res.status(400).json({ error: 'branchId and gameId are required.' });
      }
      assertBranchAccess(req.authUser!, branchId);

      const branch = loadBranchById(appDb, branchId);
      if (!branch) return res.status(404).json({ error: 'Branch not found.' });

      const game = sqlite.prepare('SELECT * FROM games WHERE id = ?').get(gameId) as
        | Record<string, unknown>
        | undefined;
      if (!game) return res.status(404).json({ error: 'Game not found.' });

      let deviceStatus: 'ACTIVE' | 'INACTIVE' | 'REVOKED' | null = null;
      if (deviceId) {
        const dev = sqlite
          .prepare('SELECT status, branch_id FROM branch_devices WHERE id = ?')
          .get(deviceId) as { status: 'ACTIVE' | 'INACTIVE' | 'REVOKED'; branch_id: number } | undefined;
        if (!dev || dev.branch_id !== branchId) {
          deviceStatus = 'REVOKED';
        } else {
          deviceStatus = dev.status;
        }
      }

      const prizes = loadPrizesForGame(appDb, gameId, branchId).filter((p) => p.isActive);
      const legalAuth = getLatestLegalForBranch(appDb, branchId);
      const emergencyPaused = getSetting(appDb, 'emergency_paused') === 'true';
      const emergencyPauseReason = getSetting(appDb, 'emergency_pause_reason', '');

      const eligibility = canStartPaidPlay({
        isOnline: true,
        emergencyPaused,
        emergencyPauseReason,
        branchStatus: branch.status,
        deviceStatus,
        legalAuthorization: legalAuth,
        gameActive: Number(game.is_active) === 1,
        playPrice: Number(game.play_price),
        prizes,
        nowIso: new Date().toISOString(),
      });

      res.json({
        eligibility,
        legalAuthorization: legalAuth,
        prizes,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/play/spin', spinRateLimit, requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const schema = z.object({
        idempotencyKey: z.string().min(8).max(120),
        branchId: z.number().int().positive(),
        gameId: z.number().int().positive(),
        deviceId: z.number().int().positive().nullable().optional(),
        paymentMethod: z.enum(['CASH', 'GCASH', 'OTHER']),
        autoRedeemConsolation: z.boolean().optional().default(false),
        authorizationId: z.number().int().positive().nullable().optional(),
      });
      const data = schema.parse(req.body);
      assertBranchAccess(user, data.branchId);
      const reqIp = String(req.ip || req.socket.remoteAddress || 'unknown');

      let result;
      try {
        result = runInTransaction(sqlite, () => {
        // 1. Idempotency check: prevent duplicate charges & double spins
        const existingSession = sqlite
          .prepare(
            `SELECT gs.*, go.prize_id, go.prize_name_snapshot, go.prize_cost_snapshot,
                    go.is_consolation_snapshot, go.slice_index,
                    p.payment_method, p.status as payment_status,
                    r.id as redemption_id, r.status as redemption_status,
                    b.name as branch_name, g.name as game_name, u.full_name as cashier_name
             FROM game_sessions gs
             JOIN game_outcomes go ON go.game_session_id = gs.id
             JOIN payments p ON p.id = gs.payment_id
             JOIN redemptions r ON r.game_session_id = gs.id
             JOIN branches b ON b.id = gs.branch_id
             JOIN games g ON g.id = gs.game_id
             JOIN users u ON u.id = gs.cashier_user_id
             WHERE gs.idempotency_key = ?`
          )
          .get(data.idempotencyKey) as Record<string, unknown> | undefined;

        if (existingSession) {
          return {
            idempotentReplay: true,
            session: {
              id: Number(existingSession.id),
              sessionCode: String(existingSession.session_code),
              idempotencyKey: String(existingSession.idempotency_key),
              branchId: Number(existingSession.branch_id),
              branchName: String(existingSession.branch_name),
              deviceId: existingSession.device_id === null ? null : Number(existingSession.device_id),
              cashierUserId: Number(existingSession.cashier_user_id),
              cashierName: String(existingSession.cashier_name),
              gameId: Number(existingSession.game_id),
              gameName: String(existingSession.game_name),
              playPrice: Number(existingSession.play_price_snapshot),
              paymentId: Number(existingSession.payment_id),
              paymentMethod: String(existingSession.payment_method),
              paymentStatus: String(existingSession.payment_status),
              prizeId: Number(existingSession.prize_id),
              prizeName: String(existingSession.prize_name_snapshot),
              prizeUnitCost: Number(existingSession.prize_cost_snapshot),
              isConsolation: Number(existingSession.is_consolation_snapshot) === 1,
              sliceIndex: Number(existingSession.slice_index),
              redemptionId: Number(existingSession.redemption_id),
              redemptionStatus: String(existingSession.redemption_status),
              createdAt: String(existingSession.created_at),
            },
          };
        }

        // 2. Verify branch, device, legal authorization, emergency pause, and stock locks
        const branch = loadBranchById(appDb, data.branchId);
        if (!branch) throw Object.assign(new Error('Branch not found.'), { statusCode: 404 });

        const game = sqlite.prepare('SELECT * FROM games WHERE id = ?').get(data.gameId) as
          | Record<string, unknown>
          | undefined;
        if (!game) throw Object.assign(new Error('Game configuration not found.'), { statusCode: 404 });
        if (game.branch_id !== null && Number(game.branch_id) !== data.branchId) {
          throw Object.assign(new Error('Selected game does not belong to this branch.'), { statusCode: 403 });
        }

        let deviceStatus: 'ACTIVE' | 'INACTIVE' | 'REVOKED' | null = null;
        if (data.deviceId) {
          const dev = sqlite
            .prepare('SELECT id, branch_id, status FROM branch_devices WHERE id = ?')
            .get(data.deviceId) as
            | { id: number; branch_id: number; status: 'ACTIVE' | 'INACTIVE' | 'REVOKED' }
            | undefined;
          if (!dev || dev.branch_id !== data.branchId) {
            throw Object.assign(new Error('Unregistered or mismatched branch tablet device.'), {
              statusCode: 403,
            });
          }
          deviceStatus = dev.status;
        }

        const activePrizes = loadPrizesForGame(appDb, data.gameId, data.branchId).filter((p) => p.isActive);
        const legalAuth = getLatestLegalForBranch(appDb, data.branchId);
        const emergencyPaused = getSetting(appDb, 'emergency_paused') === 'true';
        const emergencyPauseReason = getSetting(appDb, 'emergency_pause_reason', '');

        const eligibility = canStartPaidPlay({
          isOnline: true,
          emergencyPaused,
          emergencyPauseReason,
          branchStatus: branch.status,
          deviceStatus,
          legalAuthorization: legalAuth,
          gameActive: Number(game.is_active) === 1,
          playPrice: Number(game.play_price),
          prizes: activePrizes,
          nowIso: new Date().toISOString(),
        });

        if (!eligibility.allowed) {
          createSmartNotification(sqlite, {
            branchId: data.branchId,
            severity: 'WARNING',
            category: 'BLOCKED_GAME_ATTEMPT',
            dedupKey: `blocked-play-${data.branchId}-${data.gameId}`,
            title: 'Blocked Paid Play Attempt',
            message: eligibility.reasons[0],
          });
          throw Object.assign(new Error(eligibility.reasons.join(' ')), { statusCode: 409 });
        }

        // 3. Cryptographic server-side outcome selection BEFORE sending result to tablet
        const randomFraction = crypto.randomInt(0, 1_000_000) / 1_000_000;
        const consumedAuth = consumeSpinAuthorizationOrThrow(sqlite, {
          branchId: data.branchId,
          gameId: data.gameId,
          deviceId: data.deviceId ?? null,
          authorizationId: data.authorizationId ?? null,
          userId: user.id,
          ip: reqIp,
        });
        if (consumedAuth) {
          // Enforce the cashier-approved payment method recorded on the spin pass
          data.paymentMethod = consumedAuth.paymentMethod;
        }

        const { prize, sliceIndex } = selectWeightedPrize(activePrizes, randomFraction);

        let openCashSession = sqlite
          .prepare(`SELECT id FROM cash_sessions WHERE branch_id = ? AND status = 'OPEN' ORDER BY id DESC LIMIT 1`)
          .get(data.branchId) as { id: number } | undefined;

        // Auto-open daily cash drawer on first paid play so no sales are ever orphaned
        if (!openCashSession) {
          const carryForward = getLastClosedCashForBranch(sqlite, data.branchId);
          const autoSessionId = Number(
            sqlite
              .prepare(
                `INSERT INTO cash_sessions (branch_id, opened_by_user_id, opening_cash, status)
                 VALUES (?, ?, ?, 'OPEN')`
              )
              .run(data.branchId, user.id, roundCurrency(carryForward)).lastInsertRowid
          );
          writeAuditLog(sqlite, {
            userId: user.id,
            branchId: data.branchId,
            action: 'CASH_SESSION_AUTO_OPENED',
            entityType: 'CASH_SESSION',
            entityId: autoSessionId,
            details: `Auto-opened cash drawer on first paid play (carried forward ₱${carryForward.toFixed(2)})`,
          });
          openCashSession = { id: autoSessionId };
        }

        const playPrice = roundCurrency(Number(game.play_price));
        const txnRef = `TXN-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const sessionCode = `GS-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

        const paymentId = Number(
          sqlite
            .prepare(
              `INSERT INTO payments (transaction_ref, branch_id, cashier_user_id, cash_session_id, amount, payment_method, status)
               VALUES (?, ?, ?, ?, ?, ?, 'COMPLETED')`
            )
            .run(
              txnRef,
              data.branchId,
              user.id,
              openCashSession?.id ?? null,
              playPrice,
              data.paymentMethod
            ).lastInsertRowid
        );

        const gameSessionId = Number(
          sqlite
            .prepare(
              `INSERT INTO game_sessions (session_code, idempotency_key, branch_id, device_id, cashier_user_id, game_id, payment_id, play_price_snapshot, rules_snapshot)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              sessionCode,
              data.idempotencyKey,
              data.branchId,
              data.deviceId ?? null,
              user.id,
              data.gameId,
              paymentId,
              playPrice,
              String(game.rules_text)
            ).lastInsertRowid
        );

        sqlite
          .prepare(
            `INSERT INTO game_outcomes (game_session_id, prize_id, prize_name_snapshot, prize_cost_snapshot, probability_snapshot, is_consolation_snapshot, slice_index)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            gameSessionId,
            prize.id,
            prize.name,
            prize.unitCost,
            prize.probabilityPercent,
            prize.isConsolation ? 1 : 0,
            sliceIndex
          );

        const shouldAutoRedeem = Boolean(data.autoRedeemConsolation && prize.isConsolation);
        const initialRedemptionStatus = shouldAutoRedeem ? 'REDEEMED' : 'PENDING';

        const redemptionId = Number(
          sqlite
            .prepare(
              `INSERT INTO redemptions (game_session_id, branch_id, prize_id, product_id, quantity, status, processed_by_user_id, processed_at)
               VALUES (?, ?, ?, ?, 1, ?, ?, ?)`
            )
            .run(
              gameSessionId,
              data.branchId,
              prize.id,
              prize.productId,
              initialRedemptionStatus,
              shouldAutoRedeem ? user.id : null,
              shouldAutoRedeem ? new Date().toISOString() : null
            )
            .lastInsertRowid
        );

        postLedgerEntry(sqlite, {
          idempotencyKey: `payment:${paymentId}`,
          entryType: 'REVENUE',
          accountType: mapPaymentMethodToAccount(data.paymentMethod),
          direction: 'INFLOW',
          amount: playPrice,
          branchId: data.branchId,
          referenceNo: txnRef,
          sourceTable: 'payments',
          sourceId: paymentId,
          description: `Paid play (${data.paymentMethod}) — ${game.name}`,
          metadata: { paymentMethod: data.paymentMethod, gameSessionId },
          recordedByUserId: user.id,
        });

        if (shouldAutoRedeem && prize.unitCost > 0) {
          postLedgerEntry(sqlite, {
            idempotencyKey: `redemption:${redemptionId}`,
            entryType: 'REWARD_COST',
            accountType: 'REWARD_COGS',
            direction: 'OUTFLOW',
            amount: prize.unitCost,
            branchId: data.branchId,
            referenceNo: `RED-${redemptionId}`,
            sourceTable: 'redemptions',
            sourceId: redemptionId,
            description: `Auto-released reward: ${prize.name}`,
            recordedByUserId: user.id,
          });
        }

        if (shouldAutoRedeem && prize.productId !== null) {
          const inv = sqlite
            .prepare(
              `SELECT id, quantity FROM inventory WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
            )
            .get(data.branchId, prize.productId) as { id: number; quantity: number } | undefined;

          if (!inv || inv.quantity < 1) {
            throw new Error('Branch consolation inventory is insufficient for auto-redemption.');
          }

          const remaining = inv.quantity - 1;
          sqlite
            .prepare(`UPDATE inventory SET quantity = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(remaining, inv.id);

          sqlite
            .prepare(
              `INSERT INTO inventory_movements (location_type, location_id, product_id, movement_type, quantity_delta, reason, reference_id, user_id)
               VALUES ('BRANCH', ?, ?, 'PRIZE_USED', -1, ?, ?, ?)`
            )
            .run(
              data.branchId,
              prize.productId,
              `Auto-claimed consolation #${redemptionId}`,
              `RED-${redemptionId}`,
              user.id
            );

          const prod = sqlite
            .prepare('SELECT name, minimum_stock_level FROM products WHERE id = ?')
            .get(prize.productId) as { name: string; minimum_stock_level: number } | undefined;

          if (prod && remaining <= prod.minimum_stock_level) {
            createSmartNotification(sqlite, {
              branchId: data.branchId,
              severity: remaining === 0 ? 'CRITICAL' : 'WARNING',
              category: 'LOW_INVENTORY',
              dedupKey: `low-stock-BRANCH-${data.branchId}-${prize.productId}`,
              title: remaining === 0 ? 'Prize Stock Depleted — Game Paused' : 'Low Prize Stock Warning',
              message: `${prod.name} reached ${remaining} units at branch #${data.branchId}.`,
            });
          }
        }

        if (data.deviceId) {
          sqlite
            .prepare(
              `UPDATE branch_devices SET last_online_at = datetime('now'), last_activity = ? WHERE id = ?`
            )
            .run(`Recorded play ${sessionCode}`, data.deviceId);
        }

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: data.branchId,
          action: shouldAutoRedeem ? 'GAME_PLAY_AUTO_REDEEMED' : 'GAME_PLAY_RECORDED',
          entityType: 'GAME_SESSION',
          entityId: gameSessionId,
          details: `${sessionCode} (${data.paymentMethod} ₱${playPrice}) -> ${prize.name}${
            shouldAutoRedeem ? ' [auto-redeemed]' : ''
          }`,
        });

        return {
          idempotentReplay: false,
          spinPass: consumedAuth,
          session: {
            id: gameSessionId,
            sessionCode,
            idempotencyKey: data.idempotencyKey,
            branchId: data.branchId,
            branchName: branch.name,
            deviceId: data.deviceId ?? null,
            cashierUserId: user.id,
            cashierName: user.fullName,
            gameId: data.gameId,
            gameName: String(game.name),
            playPrice,
            paymentId,
            paymentMethod: data.paymentMethod,
            paymentStatus: 'COMPLETED',
            prizeId: prize.id,
            prizeName: prize.name,
            prizeUnitCost: prize.unitCost,
            isConsolation: prize.isConsolation,
            sliceIndex,
            redemptionId,
            redemptionStatus: initialRedemptionStatus,
            createdAt: new Date().toISOString(),
          },
        };
        });
      } catch (txErr) {
        if ((txErr as { code?: string })?.code === 'SPIN_LOCKED') {
          recordBlockedSpinAttempt(sqlite, {
            branchId: data.branchId,
            gameId: data.gameId,
            userId: user.id,
            ip: reqIp,
          });
        }
        throw txErr;
      }

      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/play/sessions', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const branchId = req.query.branchId ? Number(req.query.branchId) : null;
      const status = req.query.redemptionStatus as string | undefined;
      if (branchId) assertBranchAccess(user, branchId);

      const rows = sqlite
        .prepare(
          `SELECT gs.*, go.prize_id, go.prize_name_snapshot, go.prize_cost_snapshot,
                  go.is_consolation_snapshot, go.slice_index,
                  p.payment_method, p.status as payment_status, p.transaction_ref,
                  r.id as redemption_id, r.status as redemption_status, r.processed_at as redeemed_at,
                  ru.full_name as redeemed_by_name,
                  b.name as branch_name, g.name as game_name,
                  cu.full_name as cashier_name, d.device_name
           FROM game_sessions gs
           JOIN game_outcomes go ON go.game_session_id = gs.id
           JOIN payments p ON p.id = gs.payment_id
           JOIN redemptions r ON r.game_session_id = gs.id
           JOIN branches b ON b.id = gs.branch_id
           JOIN games g ON g.id = gs.game_id
           JOIN users cu ON cu.id = gs.cashier_user_id
           LEFT JOIN users ru ON ru.id = r.processed_by_user_id
           LEFT JOIN branch_devices d ON d.id = gs.device_id
           ORDER BY gs.id DESC
           LIMIT 150`
        )
        .all() as Record<string, unknown>[];

      const sessions = rows
        .filter((r) => {
          const bid = Number(r.branch_id);
          if (branchId && bid !== branchId) return false;
          if (!userCanAccessBranch(user, bid)) return false;
          if (user.role === 'CASHIER' && req.query.mineOnly === 'true' && Number(r.cashier_user_id) !== user.id) {
            return false;
          }
          if (status && String(r.redemption_status) !== status) return false;
          return true;
        })
        .map((r) => ({
          id: Number(r.id),
          sessionCode: String(r.session_code),
          idempotencyKey: String(r.idempotency_key),
          branchId: Number(r.branch_id),
          branchName: String(r.branch_name),
          deviceId: r.device_id === null ? null : Number(r.device_id),
          deviceName: (r.device_name as string | null) ?? null,
          cashierUserId: Number(r.cashier_user_id),
          cashierName: String(r.cashier_name),
          gameId: Number(r.game_id),
          gameName: String(r.game_name),
          playPrice: Number(r.play_price_snapshot),
          paymentId: Number(r.payment_id),
          transactionRef: String(r.transaction_ref),
          paymentMethod: String(r.payment_method),
          paymentStatus: String(r.payment_status),
          prizeId: Number(r.prize_id),
          prizeName: String(r.prize_name_snapshot),
          prizeUnitCost: Number(r.prize_cost_snapshot),
          isConsolation: Number(r.is_consolation_snapshot) === 1,
          sliceIndex: Number(r.slice_index),
          redemptionId: Number(r.redemption_id),
          redemptionStatus: String(r.redemption_status),
          redeemedAt: (r.redeemed_at as string | null) ?? null,
          redeemedByName: (r.redeemed_by_name as string | null) ?? null,
          createdAt: String(r.created_at),
        }));

      res.json({ sessions });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/redemptions/:id/redeem', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const redemptionId = Number(req.params.id);
      const user = req.authUser!;

      const result = runInTransaction(sqlite, () => {
        const red = sqlite.prepare('SELECT * FROM redemptions WHERE id = ?').get(redemptionId) as
          | Record<string, unknown>
          | undefined;
        if (!red) throw Object.assign(new Error('Redemption record not found.'), { statusCode: 404 });

        const branchId = Number(red.branch_id);
        assertBranchAccess(user, branchId);

        if (red.status !== 'PENDING') {
          throw Object.assign(
            new Error(`Prize obligation already processed (status: ${red.status}). Duplicate deduction blocked.`),
            { statusCode: 409 }
          );
        }

        // Guarded update ensures only 1 concurrent request can claim PENDING -> REDEEMED
        const updateRes = sqlite
          .prepare(
            `UPDATE redemptions
             SET status = 'REDEEMED', processed_by_user_id = ?, processed_at = datetime('now')
             WHERE id = ? AND status = 'PENDING'`
          )
          .run(user.id, redemptionId);

        if (updateRes.changes !== 1) {
          throw Object.assign(new Error('Prize already redeemed.'), { statusCode: 409 });
        }

        if (red.product_id !== null) {
          const productId = Number(red.product_id);
          const qty = Number(red.quantity);
          const inv = sqlite
            .prepare(
              `SELECT id, quantity FROM inventory WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
            )
            .get(branchId, productId) as { id: number; quantity: number } | undefined;

          if (!inv || inv.quantity < qty) {
            throw new Error('Branch prize inventory is insufficient to fulfill redemption.');
          }

          const remaining = inv.quantity - qty;
          sqlite
            .prepare(`UPDATE inventory SET quantity = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(remaining, inv.id);

          sqlite
            .prepare(
              `INSERT INTO inventory_movements (location_type, location_id, product_id, movement_type, quantity_delta, reason, reference_id, user_id)
               VALUES ('BRANCH', ?, ?, 'PRIZE_USED', ?, ?, ?, ?)`
            )
            .run(
              branchId,
              productId,
              -qty,
              `Prize redemption #${redemptionId}`,
              `RED-${redemptionId}`,
              user.id
            );

          const prod = sqlite
            .prepare('SELECT name, minimum_stock_level FROM products WHERE id = ?')
            .get(productId) as { name: string; minimum_stock_level: number };

          if (remaining <= prod.minimum_stock_level) {
            createSmartNotification(sqlite, {
              branchId,
              severity: remaining === 0 ? 'CRITICAL' : 'WARNING',
              category: 'LOW_INVENTORY',
              dedupKey: `low-stock-BRANCH-${branchId}-${productId}`,
              title: remaining === 0 ? 'Prize Stock Depleted — Game Paused' : 'Low Prize Stock Warning',
              message: `${prod.name} reached ${remaining} units at branch #${branchId}.`,
            });
          }
        }

        const outcomeSnap = sqlite
          .prepare(
            `SELECT prize_name_snapshot, prize_cost_snapshot
             FROM game_outcomes WHERE game_session_id = ?`
          )
          .get(Number(red.game_session_id)) as
          | { prize_name_snapshot: string; prize_cost_snapshot: number }
          | undefined;

        if (outcomeSnap && Number(outcomeSnap.prize_cost_snapshot) > 0) {
          postLedgerEntry(sqlite, {
            idempotencyKey: `redemption:${redemptionId}`,
            entryType: 'REWARD_COST',
            accountType: 'REWARD_COGS',
            direction: 'OUTFLOW',
            amount: Number(outcomeSnap.prize_cost_snapshot),
            branchId,
            referenceNo: `RED-${redemptionId}`,
            sourceTable: 'redemptions',
            sourceId: redemptionId,
            description: `Reward released: ${outcomeSnap.prize_name_snapshot}`,
            recordedByUserId: user.id,
          });
        }

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId,
          action: 'PRIZE_REDEEMED',
          entityType: 'REDEMPTION',
          entityId: redemptionId,
          details: `Redeemed prize obligation #${redemptionId}`,
        });

        return { ok: true, status: 'REDEEMED' };
      });

      res.json(result);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/redemptions/:id/cancel', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const redemptionId = Number(req.params.id);
      const schema = z.object({ reason: z.string().min(4).max(240) });
      const { reason } = schema.parse(req.body);

      runInTransaction(sqlite, () => {
        const red = sqlite.prepare('SELECT * FROM redemptions WHERE id = ?').get(redemptionId) as
          | Record<string, unknown>
          | undefined;
        if (!red) throw Object.assign(new Error('Redemption not found.'), { statusCode: 404 });
        assertBranchAccess(req.authUser!, Number(red.branch_id));
        if (red.status !== 'PENDING') {
          throw new Error(`Cannot cancel redemption in ${red.status} status.`);
        }

        sqlite
          .prepare(
            `UPDATE redemptions
             SET status = 'CANCELLED', cancel_reason = ?, processed_by_user_id = ?, processed_at = datetime('now')
             WHERE id = ?`
          )
          .run(reason.trim(), req.authUser!.id, redemptionId);

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: Number(red.branch_id),
          action: 'REDEMPTION_CANCELLED',
          entityType: 'REDEMPTION',
          entityId: redemptionId,
          details: `Cancelled redemption #${redemptionId}: ${reason.trim()}`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/payments/:id/refund', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const paymentId = Number(req.params.id);
      const schema = z.object({ reason: z.string().min(5).max(240) });
      const { reason } = schema.parse(req.body);

      runInTransaction(sqlite, () => {
        const payment = sqlite.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId) as
          | Record<string, unknown>
          | undefined;
        if (!payment) throw Object.assign(new Error('Payment not found.'), { statusCode: 404 });
        const branchId = Number(payment.branch_id);
        assertBranchAccess(req.authUser!, branchId);
        if (payment.status !== 'COMPLETED') {
          throw new Error(`Payment already ${payment.status}.`);
        }

        sqlite.prepare(`UPDATE payments SET status = 'REFUNDED' WHERE id = ?`).run(paymentId);
        const refundId = Number(
          sqlite
            .prepare(
              `INSERT INTO refunds (payment_id, branch_id, amount, reason, approved_by_user_id)
               VALUES (?, ?, ?, ?, ?)`
            )
            .run(paymentId, branchId, Number(payment.amount), reason.trim(), req.authUser!.id)
            .lastInsertRowid
        );

        // Automatically cancel any linked PENDING prize redemption so a refunded spin cannot be claimed
        const cancelledRed = sqlite
          .prepare(
            `UPDATE redemptions
             SET status = 'CANCELLED',
                 cancel_reason = ?,
                 processed_by_user_id = ?,
                 processed_at = datetime('now')
             WHERE game_session_id IN (SELECT id FROM game_sessions WHERE payment_id = ?)
               AND status = 'PENDING'`
          )
          .run(`Payment refunded: ${reason.trim()}`, req.authUser!.id, paymentId);

        postLedgerEntry(sqlite, {
          idempotencyKey: `refund:${refundId}`,
          entryType: 'REFUND',
          accountType: mapPaymentMethodToAccount(String(payment.payment_method)),
          direction: 'OUTFLOW',
          amount: Number(payment.amount),
          branchId,
          referenceNo: `REF-${String(payment.transaction_ref)}`,
          sourceTable: 'refunds',
          sourceId: refundId,
          description: `Refund: ${reason.trim()}`,
          metadata: {
            paymentId,
            paymentMethod: String(payment.payment_method),
            cancelledPendingRedemptions: cancelledRed.changes,
          },
          recordedByUserId: req.authUser!.id,
        });

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId,
          action: 'PAYMENT_REFUNDED',
          entityType: 'PAYMENT',
          entityId: paymentId,
          details: `Refunded ₱${payment.amount} (${payment.transaction_ref}): ${reason.trim()}${
            cancelledRed.changes > 0 ? ' (cancelled linked pending prize redemption)' : ''
          }`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // ---------------------------------------------------------------------------
  // FINANCIAL MANAGEMENT, CAPITAL, EXPENSES & CASH SESSIONS
  // ---------------------------------------------------------------------------
  app.get('/api/finance/summary', requireAuth, (req: AuthedRequest, res: Response) => {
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

      const placeholders = allowedBranches.length > 0 ? allowedBranches.map(() => '?').join(', ') : '-1';
      const args: Array<number | string> = allowedBranches.length > 0 ? [...allowedBranches] : [];

      const rawRange = typeof req.query.range === 'string' ? req.query.range.trim() : '';
      const rangeBounds = resolveDateRangeBounds(rawRange);
      const rawDateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
      const rawDateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
      const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawDateFrom) ? rawDateFrom : rangeBounds.dateFrom;
      const dateTo = /^\d{4}-\d{2}-\d{2}$/.test(rawDateTo) ? rawDateTo : rangeBounds.dateTo;

      const payDateClauses: string[] = [];
      const payArgs: Array<number | string> = [...args];
      if (dateFrom) {
        payDateClauses.push(`date(created_at) >= ?`);
        payArgs.push(dateFrom);
      }
      if (dateTo) {
        payDateClauses.push(`date(created_at) <= ?`);
        payArgs.push(dateTo);
      }
      const payDateSql = payDateClauses.length ? ` AND ${payDateClauses.join(' AND ')}` : '';

      const payAgg = sqlite
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN amount ELSE 0 END), 0) as total_revenue,
             COALESCE(SUM(CASE WHEN status = 'REFUNDED' THEN amount ELSE 0 END), 0) as total_refunds,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' AND payment_method = 'CASH' THEN amount ELSE 0 END), 0) as cash_revenue,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' AND payment_method = 'GCASH' THEN amount ELSE 0 END), 0) as gcash_revenue,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' AND payment_method = 'OTHER' THEN amount ELSE 0 END), 0) as other_revenue,
             COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) as completed_plays
           FROM payments
           WHERE branch_id IN (${placeholders})${payDateSql}`
        )
        .get(...payArgs) as Record<string, number>;

      const prizeDateClauses: string[] = [];
      const prizeArgs: Array<number | string> = [...args];
      if (dateFrom) {
        prizeDateClauses.push(`date(p.created_at) >= ?`);
        prizeArgs.push(dateFrom);
      }
      if (dateTo) {
        prizeDateClauses.push(`date(p.created_at) <= ?`);
        prizeArgs.push(dateTo);
      }
      const prizeDateSql = prizeDateClauses.length ? ` AND ${prizeDateClauses.join(' AND ')}` : '';

      // Exclude CANCELLED redemptions from reward cost; separate released (REDEEMED) vs pending liabilities
      const prizeAgg = sqlite
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN COALESCE(r.status, 'REDEEMED') != 'CANCELLED' THEN go.prize_cost_snapshot ELSE 0 END), 0) as prize_cost,
             COALESCE(SUM(CASE WHEN COALESCE(r.status, 'REDEEMED') = 'REDEEMED' THEN go.prize_cost_snapshot ELSE 0 END), 0) as released_prize_cost,
             COALESCE(SUM(CASE WHEN r.status = 'PENDING' THEN go.prize_cost_snapshot ELSE 0 END), 0) as pending_prize_cost,
             COALESCE(SUM(CASE WHEN COALESCE(r.status, 'REDEEMED') != 'CANCELLED' AND go.is_consolation_snapshot = 0 THEN go.prize_cost_snapshot ELSE 0 END), 0) as major_prize_cost,
             COALESCE(SUM(CASE WHEN COALESCE(r.status, 'REDEEMED') != 'CANCELLED' AND go.is_consolation_snapshot = 1 THEN go.prize_cost_snapshot ELSE 0 END), 0) as consolation_prize_cost
           FROM game_outcomes go
           JOIN game_sessions gs ON gs.id = go.game_session_id
           JOIN payments p ON p.id = gs.payment_id
           LEFT JOIN redemptions r ON r.game_session_id = gs.id
           WHERE gs.branch_id IN (${placeholders}) AND p.status = 'COMPLETED'${prizeDateSql}`
        )
        .get(...prizeArgs) as {
        prize_cost: number;
        released_prize_cost: number;
        pending_prize_cost: number;
        major_prize_cost: number;
        consolation_prize_cost: number;
      };

      const scratchPrizeAgg = sqlite
        .prepare(
          `SELECT
             COALESCE(SUM(sp.reward_total_cost_centavos), 0) / 100.0 as prize_cost,
             COALESCE(SUM(CASE WHEN sp.status = 'CLAIMED' THEN sp.reward_total_cost_centavos ELSE 0 END), 0) / 100.0 as released_prize_cost,
             COALESCE(SUM(CASE WHEN sp.status IN ('PAID', 'REVEALED') THEN sp.reward_total_cost_centavos ELSE 0 END), 0) / 100.0 as pending_prize_cost,
             COALESCE(SUM(CASE WHEN sp.outcome_type = 'WIN' THEN sp.reward_total_cost_centavos ELSE 0 END), 0) / 100.0 as major_prize_cost,
             COALESCE(SUM(CASE WHEN sp.outcome_type = 'LOSS_CONSOLATION' THEN sp.reward_total_cost_centavos ELSE 0 END), 0) / 100.0 as consolation_prize_cost
           FROM scratch_plays sp
           JOIN payments p ON p.id = sp.payment_id
           WHERE sp.branch_id IN (${placeholders})
             AND p.status = 'COMPLETED'
             AND sp.status IN ('PAID', 'REVEALED', 'CLAIMED')
             AND COALESCE(sp.outcome_type, '') != 'SANTA_BONUS'${prizeDateSql}`
        )
        .get(...prizeArgs) as {
        prize_cost: number;
        released_prize_cost: number;
        pending_prize_cost: number;
        major_prize_cost: number;
        consolation_prize_cost: number;
      };

      const santaPrizeAgg = sqlite
        .prepare(
          `SELECT
             COALESCE(SUM(sss.unit_cost_centavos), 0) / 100.0 as prize_cost,
             COALESCE(SUM(CASE WHEN sss.status = 'CLAIMED' THEN sss.unit_cost_centavos ELSE 0 END), 0) / 100.0 as released_prize_cost,
             COALESCE(SUM(CASE WHEN sss.status = 'SPUN' THEN sss.unit_cost_centavos ELSE 0 END), 0) / 100.0 as pending_prize_cost
           FROM scratch_santa_spins sss
           JOIN scratch_plays sp ON sp.id = sss.scratch_play_id
           JOIN payments p ON p.id = sp.payment_id
           WHERE sss.branch_id IN (${placeholders})
             AND p.status = 'COMPLETED'
             AND sp.status IN ('PAID', 'REVEALED', 'CLAIMED')${prizeDateSql}`
        )
        .get(...prizeArgs) as {
        prize_cost: number;
        released_prize_cost: number;
        pending_prize_cost: number;
      };

      const expDateClauses: string[] = [];
      const expArgs: Array<number | string> = [...args];
      if (dateFrom) {
        expDateClauses.push(`date(created_at) >= ?`);
        expArgs.push(dateFrom);
      }
      if (dateTo) {
        expDateClauses.push(`date(created_at) <= ?`);
        expArgs.push(dateTo);
      }
      const expDateSql = expDateClauses.length ? ` AND ${expDateClauses.join(' AND ')}` : '';

      const expAgg = sqlite
        .prepare(
          `SELECT
             COALESCE(SUM(amount), 0) as total_expenses,
             COALESCE(SUM(CASE WHEN payment_source = 'CASH_DRAWER' THEN amount ELSE 0 END), 0) as cash_expenses,
             COALESCE(SUM(CASE WHEN payment_source = 'GCASH' THEN amount ELSE 0 END), 0) as gcash_expenses,
             COALESCE(SUM(CASE WHEN payment_source = 'OWNER_DIRECT' THEN amount ELSE 0 END), 0) as owner_direct_expenses
           FROM expenses
           WHERE branch_id IN (${placeholders})${expDateSql}`
        )
        .get(...expArgs) as {
        total_expenses: number;
        cash_expenses: number;
        gcash_expenses: number;
        owner_direct_expenses: number;
      };

      const lowStockThreshold = Math.max(
        1,
        Number(getSetting(appDb, 'low_stock_threshold', '10')) || 10
      );

      const invAgg = sqlite
        .prepare(
          `SELECT
             COALESCE(SUM(i.quantity * p.unit_cost), 0) as branch_inv_value,
             COALESCE(SUM(i.quantity), 0) as branch_inv_units,
             COUNT(CASE WHEN i.quantity <= COALESCE(p.minimum_stock_level, ?) THEN 1 END) as low_stock_count
           FROM inventory i
           JOIN products p ON p.id = i.product_id
           WHERE i.location_type = 'BRANCH' AND i.location_id IN (${placeholders})`
        )
        .get(lowStockThreshold, ...args) as {
        branch_inv_value: number;
        branch_inv_units: number;
        low_stock_count: number;
      };

      let warehouseInventoryValue = 0;
      let warehouseUnits = 0;
      if (user.role === 'OWNER' && !branchId) {
        const whAgg = sqlite
          .prepare(
            `SELECT COALESCE(SUM(i.quantity * p.unit_cost), 0) as wh_value,
                    COALESCE(SUM(i.quantity), 0) as wh_units
             FROM inventory i
             JOIN products p ON p.id = i.product_id
             WHERE i.location_type = 'WAREHOUSE'`
          )
          .get() as { wh_value: number; wh_units: number };
        warehouseInventoryValue = roundCurrency(whAgg.wh_value);
        warehouseUnits = Number(whAgg.wh_units || 0);
      }

      const obligationsAgg = sqlite
        .prepare(
          `SELECT COUNT(*) as pending_count,
                  COALESCE(SUM(go.prize_cost_snapshot), 0) as pending_cost
           FROM redemptions r
           JOIN game_outcomes go ON go.game_session_id = r.game_session_id
           WHERE r.branch_id IN (${placeholders}) AND r.status = 'PENDING'`
        )
        .get(...args) as { pending_count: number; pending_cost: number };

      const openCashAgg = sqlite
        .prepare(
          `SELECT id, opening_cash FROM cash_sessions WHERE branch_id IN (${placeholders}) AND status = 'OPEN'`
        )
        .all(...args) as { id: number; opening_cash: number }[];

      let activeBranchCashDrawer = 0;
      for (const cs of openCashAgg) {
        activeBranchCashDrawer += getCashSessionTotals(appDb, cs.id).expectedClosingCash;
      }

      const capRow =
        user.role === 'OWNER'
          ? branchId
            ? (sqlite
                .prepare(
                  `SELECT
                     COALESCE(SUM(CASE WHEN direction = 'INFLOW' THEN amount ELSE 0 END), 0) as inflows,
                     COALESCE(SUM(CASE WHEN direction = 'OUTFLOW' THEN amount ELSE 0 END), 0) as outflows,
                     COALESCE(SUM(CASE WHEN movement_type IN ('INITIAL_CAPITAL', 'OWNER_INVESTMENT') AND direction = 'INFLOW' THEN amount ELSE 0 END), 0) as contributions,
                     COALESCE(SUM(CASE WHEN movement_type = 'OWNER_WITHDRAWAL' THEN amount ELSE 0 END), 0) as withdrawals,
                     COALESCE(SUM(CASE WHEN movement_type = 'INVENTORY_PURCHASE' THEN amount ELSE 0 END), 0) as inventory_purchases
                   FROM capital_movements
                   WHERE branch_id = ?`
                )
                .get(branchId) as Record<string, number>)
            : (sqlite
                .prepare(
                  `SELECT
                     COALESCE(SUM(CASE WHEN direction = 'INFLOW' THEN amount ELSE 0 END), 0) as inflows,
                     COALESCE(SUM(CASE WHEN direction = 'OUTFLOW' THEN amount ELSE 0 END), 0) as outflows,
                     COALESCE(SUM(CASE WHEN movement_type IN ('INITIAL_CAPITAL', 'OWNER_INVESTMENT') AND direction = 'INFLOW' THEN amount ELSE 0 END), 0) as contributions,
                     COALESCE(SUM(CASE WHEN movement_type = 'OWNER_WITHDRAWAL' THEN amount ELSE 0 END), 0) as withdrawals,
                     COALESCE(SUM(CASE WHEN movement_type = 'INVENTORY_PURCHASE' THEN amount ELSE 0 END), 0) as inventory_purchases
                   FROM capital_movements`
                )
                .get() as Record<string, number>)
          : { inflows: 0, outflows: 0, contributions: 0, withdrawals: 0, inventory_purchases: 0 };

      // Branch fund transfers & allocations (STRICTLY non-revenue; net to 0 across consolidated branches)
      const transferAgg = sqlite
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN to_branch_id IN (${placeholders}) THEN amount_centavos ELSE 0 END), 0) as transfers_in_c,
             COALESCE(SUM(CASE WHEN from_branch_id IN (${placeholders}) THEN amount_centavos ELSE 0 END), 0) as transfers_out_c,
             COALESCE(SUM(CASE WHEN payment_channel = 'GCASH' AND to_branch_id IN (${placeholders}) THEN amount_centavos ELSE 0 END), 0) as gcash_in_c,
             COALESCE(SUM(CASE WHEN payment_channel = 'GCASH' AND from_branch_id IN (${placeholders}) THEN amount_centavos ELSE 0 END), 0) as gcash_out_c
           FROM branch_fund_transfers`
        )
        .get(...args, ...args, ...args, ...args) as {
        transfers_in_c: number;
        transfers_out_c: number;
        gcash_in_c: number;
        gcash_out_c: number;
      };

      // Branch & User executive counts (scoped safely)
      const branchCounts = sqlite
        .prepare(
          `SELECT
             COUNT(*) as total,
             SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) as active,
             SUM(CASE WHEN status != 'ACTIVE' THEN 1 ELSE 0 END) as inactive
           FROM branches WHERE id IN (${placeholders})`
        )
        .get(...args) as { total: number; active: number | null; inactive: number | null };

      const userCounts =
        user.role === 'OWNER' && !branchId
          ? (sqlite
              .prepare(
                `SELECT
                   COUNT(*) as total,
                   SUM(CASE WHEN role = 'OWNER' THEN 1 ELSE 0 END) as owners,
                   SUM(CASE WHEN role = 'MANAGER' THEN 1 ELSE 0 END) as managers,
                   SUM(CASE WHEN role = 'CASHIER' THEN 1 ELSE 0 END) as cashiers,
                   SUM(CASE WHEN approval_status = 'PENDING' AND is_active = 1 THEN 1 ELSE 0 END) as pending_approvals
                 FROM users`
              )
              .get() as Record<string, number | null>)
          : (sqlite
              .prepare(
                `SELECT
                   COUNT(DISTINCT u.id) as total,
                   SUM(CASE WHEN u.role = 'OWNER' THEN 1 ELSE 0 END) as owners,
                   SUM(CASE WHEN u.role = 'MANAGER' THEN 1 ELSE 0 END) as managers,
                   SUM(CASE WHEN u.role = 'CASHIER' THEN 1 ELSE 0 END) as cashiers,
                   SUM(CASE WHEN u.approval_status = 'PENDING' AND u.is_active = 1 THEN 1 ELSE 0 END) as pending_approvals
                 FROM users u
                 JOIN user_branches ub ON ub.user_id = u.id
                 WHERE ub.branch_id IN (${placeholders})`
              )
              .get(...args) as Record<string, number | null>);

      // Daily revenue / prize cost / expense trend from verified DB records (up to 14 days)
      const dailyPayRows = sqlite
        .prepare(
          `SELECT date(created_at) as day,
                  COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN amount ELSE 0 END), 0) as revenue,
                  COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) as plays
           FROM payments
           WHERE branch_id IN (${placeholders})${payDateSql}
           GROUP BY date(created_at)
           ORDER BY day DESC
           LIMIT 14`
        )
        .all(...payArgs) as { day: string; revenue: number; plays: number }[];

      const dailyPrizeRows = sqlite
        .prepare(
          `SELECT date(p.created_at) as day,
                  COALESCE(SUM(go.prize_cost_snapshot), 0) as prize_cost
           FROM game_outcomes go
           JOIN game_sessions gs ON gs.id = go.game_session_id
           JOIN payments p ON p.id = gs.payment_id
           LEFT JOIN redemptions r ON r.game_session_id = gs.id
           WHERE gs.branch_id IN (${placeholders}) AND p.status = 'COMPLETED'
             AND COALESCE(r.status, 'REDEEMED') != 'CANCELLED'${prizeDateSql}
           GROUP BY date(p.created_at)`
        )
        .all(...prizeArgs) as { day: string; prize_cost: number }[];

      const dailyScratchPrizeRows = sqlite
        .prepare(
          `SELECT date(p.created_at) as day,
                  COALESCE(SUM(sp.reward_total_cost_centavos), 0) / 100.0 as prize_cost
           FROM scratch_plays sp
           JOIN payments p ON p.id = sp.payment_id
           WHERE sp.branch_id IN (${placeholders})
             AND p.status = 'COMPLETED'
             AND sp.status IN ('PAID', 'REVEALED', 'CLAIMED')
             AND COALESCE(sp.outcome_type, '') != 'SANTA_BONUS'${prizeDateSql}
           GROUP BY date(p.created_at)`
        )
        .all(...prizeArgs) as { day: string; prize_cost: number }[];

      const dailySantaPrizeRows = sqlite
        .prepare(
          `SELECT date(p.created_at) as day,
                  COALESCE(SUM(sss.unit_cost_centavos), 0) / 100.0 as prize_cost
           FROM scratch_santa_spins sss
           JOIN scratch_plays sp ON sp.id = sss.scratch_play_id
           JOIN payments p ON p.id = sp.payment_id
           WHERE sss.branch_id IN (${placeholders})
             AND p.status = 'COMPLETED'
             AND sp.status IN ('PAID', 'REVEALED', 'CLAIMED')${prizeDateSql}
           GROUP BY date(p.created_at)`
        )
        .all(...prizeArgs) as { day: string; prize_cost: number }[];

      const dailyExpRows = sqlite
        .prepare(
          `SELECT date(created_at) as day, COALESCE(SUM(amount), 0) as expenses
           FROM expenses
           WHERE branch_id IN (${placeholders})${expDateSql}
           GROUP BY date(created_at)`
        )
        .all(...expArgs) as { day: string; expenses: number }[];

      const prizeByDay = new Map<string, number>();
      for (const r of [...dailyPrizeRows, ...dailyScratchPrizeRows, ...dailySantaPrizeRows]) {
        prizeByDay.set(r.day, addMoney(prizeByDay.get(r.day) ?? 0, roundCurrency(r.prize_cost)));
      }
      const expByDay = new Map(dailyExpRows.map((r) => [r.day, roundCurrency(r.expenses)]));
      const daySet = new Set<string>([
        ...dailyPayRows.map((r) => r.day),
        ...dailyExpRows.slice(-14).map((r) => r.day),
      ]);
      const payByDay = new Map(dailyPayRows.map((r) => [r.day, r]));
      const dailyTrend = Array.from(daySet)
        .sort()
        .slice(-14)
        .map((day) => {
          const p = payByDay.get(day);
          const revenue = roundCurrency(p?.revenue ?? 0);
          const prizeCost = prizeByDay.get(day) ?? 0;
          const expenses = expByDay.get(day) ?? 0;
          return {
            date: day,
            plays: Number(p?.plays ?? 0),
            revenue,
            prizeCost,
            expenses,
            netProfit: roundCurrency(revenue - prizeCost - expenses),
          };
        });

      const totalRevenue = roundCurrency(payAgg.total_revenue);
      const majorPrizeCost = addMoney(
        addMoney(roundCurrency(prizeAgg.major_prize_cost), roundCurrency(scratchPrizeAgg.major_prize_cost)),
        roundCurrency(santaPrizeAgg.prize_cost)
      );
      const consolationPrizeCost = addMoney(
        roundCurrency(prizeAgg.consolation_prize_cost),
        roundCurrency(scratchPrizeAgg.consolation_prize_cost)
      );
      const releasedPrizeCost = addMoney(
        addMoney(roundCurrency(prizeAgg.released_prize_cost), roundCurrency(scratchPrizeAgg.released_prize_cost)),
        roundCurrency(santaPrizeAgg.released_prize_cost)
      );
      const pendingPrizeCost = addMoney(
        addMoney(roundCurrency(prizeAgg.pending_prize_cost), roundCurrency(scratchPrizeAgg.pending_prize_cost)),
        roundCurrency(santaPrizeAgg.pending_prize_cost)
      );
      const totalPrizeCost = addMoney(
        addMoney(roundCurrency(prizeAgg.prize_cost), roundCurrency(scratchPrizeAgg.prize_cost)),
        roundCurrency(santaPrizeAgg.prize_cost)
      );
      const totalExpenses = roundCurrency(expAgg.total_expenses);
      const gcashExpenses = roundCurrency(expAgg.gcash_expenses);
      const grossProfit = subtractMoney(totalRevenue, totalPrizeCost);
      const netProfit = subtractMoney(grossProfit, totalExpenses);
      const inventoryValue = addMoney(invAgg.branch_inv_value, warehouseInventoryValue);
      const netCapitalBalance = subtractMoney(capRow.inflows, capRow.outflows);
      const capitalContributions = roundCurrency(capRow.contributions || 0);
      const ownerWithdrawals = roundCurrency(capRow.withdrawals || 0);
      const inventoryPurchases = roundCurrency(capRow.inventory_purchases || 0);
      // Owner's Equity = Paid-in Capital - Owner Withdrawals + Retained Net Operating Profit
      const ownersEquity = addMoney(subtractMoney(capitalContributions, ownerWithdrawals), netProfit);
      const branchTransfersIn = roundCurrency((transferAgg.transfers_in_c || 0) / 100);
      const branchTransfersOut = roundCurrency((transferAgg.transfers_out_c || 0) / 100);
      const gcashTransfersNet = roundCurrency(
        ((transferAgg.gcash_in_c || 0) - (transferAgg.gcash_out_c || 0)) / 100
      );
      // Net GCash Balance = GCash Revenue - GCash Expenses + Net GCash Transfers
      const gcashBalance = addMoney(subtractMoney(payAgg.gcash_revenue, gcashExpenses), gcashTransfersNet);

      res.json({
        summary: {
          totalRevenue,
          totalRefunds: roundCurrency(payAgg.total_refunds),
          completedPlays: payAgg.completed_plays,
          majorPrizeCost,
          consolationPrizeCost,
          releasedPrizeCost,
          pendingPrizeCost,
          totalPrizeCost,
          totalExpenses,
          gcashExpenses,
          grossProfit,
          netProfit,
          cashRevenue: roundCurrency(payAgg.cash_revenue),
          gcashRevenue: roundCurrency(payAgg.gcash_revenue),
          gcashBalance,
          otherElectronicBalance: roundCurrency(payAgg.other_revenue),
          availableBranchCash: roundCurrency(activeBranchCashDrawer),
          inventoryValue,
          branchInventoryValue: roundCurrency(invAgg.branch_inv_value),
          warehouseInventoryValue,
          totalInventoryUnits: Number(invAgg.branch_inv_units || 0) + warehouseUnits,
          lowStockCount: Number(invAgg.low_stock_count || 0),
          outstandingObligationsCount: obligationsAgg.pending_count,
          outstandingObligationsCost: roundCurrency(obligationsAgg.pending_cost),
          capitalInflows: roundCurrency(capRow.inflows),
          capitalOutflows: roundCurrency(capRow.outflows),
          capitalContributions,
          ownerWithdrawals,
          inventoryPurchases,
          netCapitalBalance,
          ownersEquity,
          branchTransfersIn,
          branchTransfersOut,
          totalBranches: Number(branchCounts.total || 0),
          activeBranches: Number(branchCounts.active || 0),
          inactiveBranches: Number(branchCounts.inactive || 0),
          totalUsers: Number(userCounts.total || 0),
          ownerCount: Number(userCounts.owners || 0),
          managerCount: Number(userCounts.managers || 0),
          cashierCount: Number(userCounts.cashiers || 0),
          pendingApprovalsCount: Number(userCounts.pending_approvals || 0),
          dateFrom: dateFrom || null,
          dateTo: dateTo || null,
          dailyTrend,
        },
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/finance/capital', requireAuth, requireRole('OWNER'), (_req: AuthedRequest, res: Response) => {
    const rows = sqlite
      .prepare(
        `SELECT cm.*, b.name as branch_name, u.full_name as recorded_by_name
         FROM capital_movements cm
         LEFT JOIN branches b ON b.id = cm.branch_id
         JOIN users u ON u.id = cm.recorded_by_user_id
         ORDER BY cm.id DESC`
      )
      .all() as Record<string, unknown>[];

    const movements = rows.map((r) => ({
      id: Number(r.id),
      movementType: String(r.movement_type),
      branchId: r.branch_id === null ? null : Number(r.branch_id),
      branchName: (r.branch_name as string | null) ?? 'Company-Wide',
      amount: Number(r.amount),
      direction: String(r.direction),
      referenceNo: String(r.reference_no),
      notes: String(r.notes),
      recordedByUserId: Number(r.recorded_by_user_id),
      recordedByName: String(r.recorded_by_name),
      createdAt: String(r.created_at),
    }));

    res.json({ movements });
  });

  app.post('/api/finance/capital', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        movementType: z.enum([
          'INITIAL_CAPITAL',
          'OWNER_INVESTMENT',
          'LOAN_PROCEEDS',
          'INVENTORY_PURCHASE',
          'OWNER_WITHDRAWAL',
          'OTHER_MOVEMENT',
        ]),
        branchId: z.number().int().positive().nullable().optional(),
        amount: z.number().positive(),
        direction: z.enum(['INFLOW', 'OUTFLOW']),
        referenceNo: z.string().max(60).optional().default(''),
        notes: z.string().max(300).default(''),
      });
      const data = schema.parse(req.body);
      const cleanRef =
        data.referenceNo.trim().length >= 2
          ? data.referenceNo.trim()
          : `CAP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto
              .randomBytes(2)
              .toString('hex')
              .toUpperCase()}`;

      const id = runInTransaction(sqlite, () => {
        const capId = Number(
          sqlite
            .prepare(
              `INSERT INTO capital_movements (movement_type, branch_id, amount, direction, reference_no, notes, recorded_by_user_id)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              data.movementType,
              data.branchId ?? null,
              roundCurrency(data.amount),
              data.direction,
              cleanRef,
              data.notes.trim(),
              req.authUser!.id
            ).lastInsertRowid
        );

        const mapped = mapCapitalTypeToLedger(data.movementType);
        postLedgerEntry(sqlite, {
          idempotencyKey: `capital:${capId}`,
          entryType: mapped.entryType,
          accountType: mapped.accountType,
          direction: data.direction,
          amount: data.amount,
          branchId: data.branchId ?? null,
          referenceNo: cleanRef,
          sourceTable: 'capital_movements',
          sourceId: capId,
          description: data.notes.trim() || `${data.movementType} (${data.direction})`,
          metadata: { movementType: data.movementType },
          recordedByUserId: req.authUser!.id,
        });

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: data.branchId ?? null,
          action: 'CAPITAL_MOVEMENT_RECORDED',
          entityType: 'CAPITAL',
          entityId: capId,
          details: `${data.movementType} (${data.direction} ₱${data.amount}) ref ${cleanRef}`,
        });

        return capId;
      });

      res.status(201).json({ id, referenceNo: cleanRef });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.patch('/api/finance/capital/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const schema = z.object({
        branchId: z.number().int().positive().nullable().optional(),
        movementType: z
          .enum([
            'INITIAL_CAPITAL',
            'OWNER_INVESTMENT',
            'LOAN_PROCEEDS',
            'INVENTORY_PURCHASE',
            'OWNER_WITHDRAWAL',
            'OTHER_MOVEMENT',
          ])
          .optional(),
        direction: z.enum(['INFLOW', 'OUTFLOW']).optional(),
        amount: z.number().positive().optional(),
        referenceNo: z.string().max(60).optional(),
        notes: z.string().max(400).optional(),
      });
      const data = schema.parse(req.body ?? {});
      const existing = sqlite.prepare('SELECT * FROM capital_movements WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Capital movement not found.' });

      const nextBranchId =
        data.branchId !== undefined
          ? data.branchId
          : existing.branch_id === null
          ? null
          : Number(existing.branch_id);
      const nextAmount =
        data.amount !== undefined ? roundCurrency(data.amount) : Number(existing.amount);

      sqlite
        .prepare(
          `UPDATE capital_movements
           SET branch_id = ?, movement_type = ?, direction = ?, amount = ?, reference_no = ?, notes = ?
           WHERE id = ?`
        )
        .run(
          nextBranchId,
          data.movementType ?? String(existing.movement_type),
          data.direction ?? String(existing.direction),
          nextAmount,
          data.referenceNo !== undefined ? data.referenceNo.trim() : String(existing.reference_no),
          data.notes !== undefined ? data.notes.trim() : String(existing.notes),
          id
        );

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: nextBranchId,
        action: 'CAPITAL_MOVEMENT_UPDATED',
        entityType: 'CAPITAL',
        entityId: id,
        details: `Updated capital movement #${id} (₱${nextAmount})`,
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/finance/capital/:id', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const existing = sqlite
        .prepare('SELECT id, branch_id, movement_type, amount, reference_no FROM capital_movements WHERE id = ?')
        .get(id) as
        | { id: number; branch_id: number | null; movement_type: string; amount: number; reference_no: string }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Capital movement not found.' });

      sqlite.prepare('DELETE FROM capital_movements WHERE id = ?').run(id);
      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: existing.branch_id,
        action: 'CAPITAL_MOVEMENT_DELETED',
        entityType: 'CAPITAL',
        entityId: id,
        details: `Deleted capital movement ${existing.movement_type} ₱${existing.amount} (${existing.reference_no})`,
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/finance/expenses', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    const rows = sqlite
      .prepare(
        `SELECT e.*, b.name as branch_name, u.full_name as recorded_by_name
         FROM expenses e
         JOIN branches b ON b.id = e.branch_id
         JOIN users u ON u.id = e.recorded_by_user_id
         ORDER BY e.id DESC`
      )
      .all() as Record<string, unknown>[];

    const expenses = rows
      .filter((r) => userCanAccessBranch(user, Number(r.branch_id)))
      .map((r) => ({
        id: Number(r.id),
        branchId: Number(r.branch_id),
        branchName: String(r.branch_name),
        category: String(r.category),
        expenseType: (String(r.expense_type || 'VARIABLE') as 'ONE_TIME' | 'RECURRING' | 'VARIABLE'),
        allocationScope: (String(r.allocation_scope || 'BRANCH') as 'BRANCH' | 'SHARED'),
        recurrenceInterval: (String(r.recurrence_interval || 'NONE') as
          | 'NONE'
          | 'DAILY'
          | 'WEEKLY'
          | 'MONTHLY'
          | 'YEARLY'),
        effectiveMonth: (r.effective_month as string | null) ?? null,
        description: String(r.description),
        amount: Number(r.amount),
        paymentSource: String(r.payment_source),
        referenceNo: String(r.reference_no),
        recordedByUserId: Number(r.recorded_by_user_id),
        recordedByName: String(r.recorded_by_name),
        createdAt: String(r.created_at),
      }));

    res.json({ expenses });
  });

  app.post('/api/finance/expenses', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        branchId: z.number().int().positive(),
        category: z.string().min(2).max(60),
        expenseType: z.enum(['ONE_TIME', 'RECURRING', 'VARIABLE']).default('VARIABLE'),
        allocationScope: z.enum(['BRANCH', 'SHARED']).default('BRANCH'),
        recurrenceInterval: z.enum(['NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']).default('NONE'),
        effectiveMonth: z.string().max(10).nullable().optional(),
        description: z.string().min(3).max(240),
        amount: z.number().positive(),
        paymentSource: z.enum(['CASH_DRAWER', 'GCASH', 'OWNER_DIRECT']),
        referenceNo: z.string().max(60).default(''),
      });
      const data = schema.parse(req.body);
      assertBranchAccess(req.authUser!, data.branchId);

      const id = runInTransaction(sqlite, () => {
        const expId = Number(
          sqlite
            .prepare(
              `INSERT INTO expenses (branch_id, category, expense_type, allocation_scope, recurrence_interval, effective_month, description, amount, payment_source, reference_no, recorded_by_user_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              data.branchId,
              data.category.trim(),
              data.expenseType,
              data.allocationScope,
              data.recurrenceInterval,
              data.effectiveMonth ?? null,
              data.description.trim(),
              roundCurrency(data.amount),
              data.paymentSource,
              data.referenceNo.trim(),
              req.authUser!.id
            ).lastInsertRowid
        );

        const branch = loadBranchById(appDb, data.branchId)!;
        const todayExp = sqlite
          .prepare(
            `SELECT COALESCE(SUM(amount), 0) as total
             FROM expenses
             WHERE branch_id = ? AND date(created_at) = date('now')`
          )
          .get(data.branchId) as { total: number };

        if (branch.dailyExpenseBudget > 0 && todayExp.total > branch.dailyExpenseBudget) {
          createSmartNotification(sqlite, {
            branchId: data.branchId,
            severity: 'WARNING',
            category: 'EXPENSE_BUDGET',
            dedupKey: `budget-exceeded-${data.branchId}-${new Date().toISOString().slice(0, 10)}`,
            title: 'Branch Daily Expense Budget Exceeded',
            message: `${branch.name} daily expenses reached ₱${todayExp.total.toFixed(2)} (budget: ₱${branch.dailyExpenseBudget.toFixed(2)}).`,
          });
        }

        postLedgerEntry(sqlite, {
          idempotencyKey: `expense:${expId}`,
          entryType: 'OPERATING_EXPENSE',
          accountType: mapExpenseSourceToAccount(data.paymentSource),
          direction: 'OUTFLOW',
          amount: data.amount,
          branchId: data.branchId,
          referenceNo: data.referenceNo.trim() || `EXP-${expId}`,
          sourceTable: 'expenses',
          sourceId: expId,
          description: `${data.category.trim()}: ${data.description.trim()}`,
          metadata: { category: data.category.trim(), paymentSource: data.paymentSource },
          recordedByUserId: req.authUser!.id,
        });

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: data.branchId,
          action: 'EXPENSE_RECORDED',
          entityType: 'EXPENSE',
          entityId: expId,
          details: `${data.category} ₱${data.amount} (${data.paymentSource}): ${data.description}`,
        });

        return expId;
      });

      res.status(201).json({ id });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.patch('/api/finance/expenses/:id', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const schema = z.object({
        branchId: z.number().int().positive().optional(),
        category: z.string().min(2).max(60).optional(),
        expenseType: z.enum(['ONE_TIME', 'RECURRING', 'VARIABLE']).optional(),
        allocationScope: z.enum(['BRANCH', 'SHARED']).optional(),
        recurrenceInterval: z.enum(['NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']).optional(),
        effectiveMonth: z.string().max(10).nullable().optional(),
        description: z.string().min(3).max(240).optional(),
        amount: z.number().positive().optional(),
        paymentSource: z.enum(['CASH_DRAWER', 'GCASH', 'OWNER_DIRECT']).optional(),
        referenceNo: z.string().max(60).optional(),
      });
      const data = schema.parse(req.body ?? {});
      const existing = sqlite.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Expense not found.' });

      const currentBranchId = Number(existing.branch_id);
      const nextBranchId = data.branchId ?? currentBranchId;
      assertBranchAccess(req.authUser!, currentBranchId);
      assertBranchAccess(req.authUser!, nextBranchId);

      const nextAmount =
        data.amount !== undefined ? roundCurrency(data.amount) : Number(existing.amount);

      sqlite
        .prepare(
          `UPDATE expenses
           SET branch_id = ?, category = ?, expense_type = ?, allocation_scope = ?, recurrence_interval = ?, effective_month = ?, description = ?, amount = ?, payment_source = ?, reference_no = ?
           WHERE id = ?`
        )
        .run(
          nextBranchId,
          data.category ? data.category.trim() : String(existing.category),
          data.expenseType ?? String(existing.expense_type || 'VARIABLE'),
          data.allocationScope ?? String(existing.allocation_scope || 'BRANCH'),
          data.recurrenceInterval ?? String(existing.recurrence_interval || 'NONE'),
          data.effectiveMonth !== undefined ? data.effectiveMonth : ((existing.effective_month as string | null) ?? null),
          data.description ? data.description.trim() : String(existing.description),
          nextAmount,
          data.paymentSource ?? String(existing.payment_source),
          data.referenceNo !== undefined ? data.referenceNo.trim() : String(existing.reference_no),
          id
        );

      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: nextBranchId,
        action: 'EXPENSE_UPDATED',
        entityType: 'EXPENSE',
        entityId: id,
        details: `Updated expense #${id}: ${data.category ?? existing.category} ₱${nextAmount}`,
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/finance/expenses/:id', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const existing = sqlite
        .prepare('SELECT id, branch_id, category, amount, description FROM expenses WHERE id = ?')
        .get(id) as
        | { id: number; branch_id: number; category: string; amount: number; description: string }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Expense not found.' });
      assertBranchAccess(req.authUser!, existing.branch_id);

      sqlite.prepare('DELETE FROM expenses WHERE id = ?').run(id);
      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: existing.branch_id,
        action: 'EXPENSE_DELETED',
        entityType: 'EXPENSE',
        entityId: id,
        details: `Deleted expense ${existing.category} ₱${existing.amount}: ${existing.description}`,
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/finance/cash-sessions', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    const rows = sqlite
      .prepare(
        `SELECT cs.*, b.name as branch_name, ou.full_name as opened_by_name, cu.full_name as closed_by_name
         FROM cash_sessions cs
         JOIN branches b ON b.id = cs.branch_id
         JOIN users ou ON ou.id = cs.opened_by_user_id
         LEFT JOIN users cu ON cu.id = cs.closed_by_user_id
         ORDER BY cs.id DESC`
      )
      .all() as Record<string, unknown>[];

    const sessions = rows
      .filter((r) => userCanAccessBranch(user, Number(r.branch_id)))
      .map((r) => {
        const totals = getCashSessionTotals(appDb, Number(r.id));
        return {
          id: Number(r.id),
          branchId: Number(r.branch_id),
          branchName: String(r.branch_name),
          openedByUserId: Number(r.opened_by_user_id),
          openedByName: String(r.opened_by_name),
          closedByUserId: r.closed_by_user_id === null ? null : Number(r.closed_by_user_id),
          closedByName: (r.closed_by_name as string | null) ?? null,
          openingCash: Number(r.opening_cash),
          ...totals,
          expectedClosingCash:
            r.expected_closing_cash !== null
              ? Number(r.expected_closing_cash)
              : totals.expectedClosingCash,
          actualClosingCash: r.actual_closing_cash === null ? null : Number(r.actual_closing_cash),
          discrepancyAmount: r.discrepancy_amount === null ? null : Number(r.discrepancy_amount),
          discrepancyReason: (r.discrepancy_reason as string | null) ?? null,
          status: String(r.status),
          openedAt: String(r.opened_at),
          closedAt: (r.closed_at as string | null) ?? null,
        };
      });

    res.json({ cashSessions: sessions });
  });

  app.get('/api/finance/cash-sessions/suggestions', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    const branchRows = sqlite
      .prepare(`SELECT id, name, code, status FROM branches ORDER BY id ASC`)
      .all() as Array<{ id: number; name: string; code: string; status: string }>;

    const suggestions = branchRows
      .filter((b) => userCanAccessBranch(user, b.id))
      .map((b) => {
        const openRow = sqlite
          .prepare(`SELECT id, opened_at FROM cash_sessions WHERE branch_id = ? AND status = 'OPEN' ORDER BY id DESC LIMIT 1`)
          .get(b.id) as { id: number; opened_at: string } | undefined;
        const lastClosed = sqlite
          .prepare(
            `SELECT actual_closing_cash, closed_at FROM cash_sessions
             WHERE branch_id = ? AND status = 'CLOSED'
             ORDER BY id DESC LIMIT 1`
          )
          .get(b.id) as { actual_closing_cash: number | null; closed_at: string | null } | undefined;

        const lastClosedCash =
          lastClosed && lastClosed.actual_closing_cash !== null
            ? roundCurrency(Number(lastClosed.actual_closing_cash))
            : null;
        return {
          branchId: b.id,
          branchName: b.name,
          branchCode: b.code,
          branchStatus: b.status,
          hasOpenSession: Boolean(openRow),
          openSessionId: openRow?.id ?? null,
          lastClosedCash,
          lastClosedAt: lastClosed?.closed_at ?? null,
          suggestedOpeningCash: lastClosedCash !== null ? lastClosedCash : 500,
        };
      });

    res.json({ suggestions });
  });

  app.post(
    '/api/finance/cash-sessions/auto-open-all',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const schema = z.object({
          defaultOpeningCash: z.number().min(0).optional().default(500),
          branchIds: z.array(z.number().int().positive()).optional(),
        });
        const data = schema.parse(req.body ?? {});
        const user = req.authUser!;

        const opened = runInTransaction(sqlite, () => {
          const allActive = sqlite
            .prepare(`SELECT id, name FROM branches WHERE status = 'ACTIVE' ORDER BY id ASC`)
            .all() as Array<{ id: number; name: string }>;

          const filterSet = data.branchIds ? new Set(data.branchIds) : null;
          const results: Array<{ branchId: number; branchName: string; sessionId: number; openingCash: number }> = [];

          for (const b of allActive) {
            if (!userCanAccessBranch(user, b.id)) continue;
            if (filterSet && !filterSet.has(b.id)) continue;

            const existingOpen = sqlite
              .prepare(`SELECT id FROM cash_sessions WHERE branch_id = ? AND status = 'OPEN' LIMIT 1`)
              .get(b.id) as { id: number } | undefined;
            if (existingOpen) continue;

            const lastClosed = sqlite
              .prepare(
                `SELECT actual_closing_cash FROM cash_sessions
                 WHERE branch_id = ? AND status = 'CLOSED'
                 ORDER BY id DESC LIMIT 1`
              )
              .get(b.id) as { actual_closing_cash: number | null } | undefined;

            const openingCash =
              lastClosed && lastClosed.actual_closing_cash !== null
                ? roundCurrency(Number(lastClosed.actual_closing_cash))
                : roundCurrency(data.defaultOpeningCash);

            const sessionId = Number(
              sqlite
                .prepare(
                  `INSERT INTO cash_sessions (branch_id, opened_by_user_id, opening_cash, status)
                   VALUES (?, ?, ?, 'OPEN')`
                )
                .run(b.id, user.id, openingCash).lastInsertRowid
            );

            writeAuditLog(sqlite, {
              userId: user.id,
              branchId: b.id,
              action: 'CASH_SESSION_AUTO_OPENED',
              entityType: 'CASH_SESSION',
              entityId: sessionId,
              details: `Batch auto-opened drawer for ${b.name} with ₱${openingCash.toFixed(2)}`,
            });

            results.push({ branchId: b.id, branchName: b.name, sessionId, openingCash });
          }

          return results;
        });

        res.json({
          ok: true,
          openedCount: opened.length,
          opened,
          message:
            opened.length > 0
              ? `Opened ${opened.length} cash drawer${opened.length === 1 ? '' : 's'} automatically.`
              : 'All active branches already have open cash drawers.',
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.post('/api/finance/cash-sessions/open', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        branchId: z.number().int().positive(),
        openingCash: z.number().min(0),
      });
      const data = schema.parse(req.body);
      assertBranchAccess(req.authUser!, data.branchId);

      const id = runInTransaction(sqlite, () => {
        const existingOpen = sqlite
          .prepare(`SELECT id FROM cash_sessions WHERE branch_id = ? AND status = 'OPEN'`)
          .get(data.branchId) as { id: number } | undefined;
        if (existingOpen) {
          throw Object.assign(new Error('This branch already has an OPEN daily cash session.'), {
            statusCode: 409,
          });
        }

        const sessionId = Number(
          sqlite
            .prepare(
              `INSERT INTO cash_sessions (branch_id, opened_by_user_id, opening_cash, status)
               VALUES (?, ?, ?, 'OPEN')`
            )
            .run(data.branchId, req.authUser!.id, roundCurrency(data.openingCash)).lastInsertRowid
        );

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: data.branchId,
          action: 'CASH_SESSION_OPENED',
          entityType: 'CASH_SESSION',
          entityId: sessionId,
          details: `Opened cash drawer with ₱${data.openingCash.toFixed(2)}`,
        });

        return sessionId;
      });

      res.status(201).json({ id });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/finance/cash-sessions/:id/handover', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const sessionId = Number(req.params.id);
      const schema = z.object({
        amount: z.number().positive(),
        notes: z.string().min(2).max(240),
      });
      const data = schema.parse(req.body);

      runInTransaction(sqlite, () => {
        const cs = sqlite.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(sessionId) as
          | Record<string, unknown>
          | undefined;
        if (!cs) throw Object.assign(new Error('Cash session not found.'), { statusCode: 404 });
        const branchId = Number(cs.branch_id);
        assertBranchAccess(req.authUser!, branchId);
        if (cs.status !== 'OPEN') throw new Error('Cannot record handover on a closed cash session.');

        const hoId = Number(
          sqlite
            .prepare(
              `INSERT INTO cash_handovers (cash_session_id, branch_id, amount, notes, recorded_by_user_id)
               VALUES (?, ?, ?, ?, ?)`
            )
            .run(sessionId, branchId, roundCurrency(data.amount), data.notes.trim(), req.authUser!.id)
            .lastInsertRowid
        );

        postLedgerEntry(sqlite, {
          idempotencyKey: `handover:${hoId}`,
          entryType: 'CASH_HANDOVER',
          accountType: 'SAFE_BANK',
          direction: 'OUTFLOW',
          amount: data.amount,
          branchId,
          referenceNo: `HO-${sessionId}-${hoId}`,
          sourceTable: 'cash_handovers',
          sourceId: hoId,
          description: data.notes.trim(),
          metadata: { cashSessionId: sessionId },
          recordedByUserId: req.authUser!.id,
        });

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId,
          action: 'CASH_HANDOVER',
          entityType: 'CASH_SESSION',
          entityId: sessionId,
          details: `Cash handover ₱${data.amount.toFixed(2)}: ${data.notes.trim()}`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/finance/cash-sessions/:id/close', requireAuth, requireRole('OWNER', 'MANAGER'), (req: AuthedRequest, res: Response) => {
    try {
      const sessionId = Number(req.params.id);
      const schema = z.object({
        actualClosingCash: z.number().min(0),
        discrepancyReason: z.string().max(300).optional(),
      });
      const data = schema.parse(req.body);

      const reconciliation = runInTransaction(sqlite, () => {
        const cs = sqlite.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(sessionId) as
          | Record<string, unknown>
          | undefined;
        if (!cs) throw Object.assign(new Error('Cash session not found.'), { statusCode: 404 });
        const branchId = Number(cs.branch_id);
        assertBranchAccess(req.authUser!, branchId);
        if (cs.status !== 'OPEN') {
          throw Object.assign(new Error('Cash session is already closed.'), { statusCode: 409 });
        }

        const totals = getCashSessionTotals(appDb, sessionId);
        const rec = evaluateCashReconciliation(totals.expectedClosingCash, data.actualClosingCash);
        if (rec.hasDiscrepancy && (!data.discrepancyReason || data.discrepancyReason.trim().length < 4)) {
          throw new Error(
            `Cash discrepancy of ₱${rec.discrepancyAmount.toFixed(2)} detected. A clear explanation is required.`
          );
        }

        sqlite
          .prepare(
            `UPDATE cash_sessions
             SET closed_by_user_id = ?, expected_closing_cash = ?, actual_closing_cash = ?,
                 discrepancy_amount = ?, discrepancy_reason = ?, status = 'CLOSED', closed_at = datetime('now')
             WHERE id = ?`
          )
          .run(
            req.authUser!.id,
            rec.expectedClosingCash,
            rec.actualClosingCash,
            rec.discrepancyAmount,
            rec.hasDiscrepancy ? data.discrepancyReason!.trim() : null,
            sessionId
          );

        if (rec.hasDiscrepancy) {
          postLedgerEntry(sqlite, {
            idempotencyKey: `discrepancy:${sessionId}`,
            entryType: 'DISCREPANCY',
            accountType: 'CASH_DRAWER',
            direction: rec.discrepancyAmount > 0 ? 'INFLOW' : 'OUTFLOW',
            amount: Math.abs(rec.discrepancyAmount),
            branchId,
            referenceNo: `DISC-CS-${sessionId}`,
            sourceTable: 'cash_sessions',
            sourceId: sessionId,
            description: data.discrepancyReason!.trim(),
            recordedByUserId: req.authUser!.id,
          });
          const branch = loadBranchById(appDb, branchId)!;
          createSmartNotification(sqlite, {
            branchId,
            severity: 'CRITICAL',
            category: 'CASH_DISCREPANCY',
            dedupKey: `cash-discrepancy-${sessionId}`,
            title: `Cash Closing Discrepancy — ${branch.name}`,
            message: `Expected ₱${rec.expectedClosingCash.toFixed(2)}, counted ₱${rec.actualClosingCash.toFixed(2)} (diff ₱${rec.discrepancyAmount.toFixed(2)}). Reason: ${data.discrepancyReason!.trim()}`,
          });
        }

        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId,
          action: 'CASH_SESSION_CLOSED',
          entityType: 'CASH_SESSION',
          entityId: sessionId,
          details: `Closed cash session #${sessionId}: expected ₱${rec.expectedClosingCash}, actual ₱${rec.actualClosingCash}, diff ₱${rec.discrepancyAmount}`,
        });

        return rec;
      });

      res.json({ ok: true, reconciliation });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // ---------------------------------------------------------------------------
  // REMOTE MONITORING, NOTIFICATIONS & AUDIT LOGS
  // ---------------------------------------------------------------------------
  app.get('/api/monitoring/overview', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role !== 'OWNER' && !user.canViewConsolidated) {
      return res.status(403).json({ error: 'Consolidated monitoring requires Owner or authorized Manager access.' });
    }

    const branches = sqlite
      .prepare('SELECT id, code, name, status, is_online, last_heartbeat_at FROM branches ORDER BY id ASC')
      .all() as {
      id: number;
      code: string;
      name: string;
      status: string;
      is_online: number;
      last_heartbeat_at: string | null;
    }[];

    const comparison = branches.map((b) => {
      const rev = sqlite
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) as total, COUNT(*) as plays
           FROM payments WHERE branch_id = ? AND status = 'COMPLETED'`
        )
        .get(b.id) as { total: number; plays: number };
      const prize = sqlite
        .prepare(
          `SELECT COALESCE(SUM(go.prize_cost_snapshot), 0) as cost
           FROM game_outcomes go
           JOIN game_sessions gs ON gs.id = go.game_session_id
           JOIN payments p ON p.id = gs.payment_id
           WHERE gs.branch_id = ? AND p.status = 'COMPLETED'`
        )
        .get(b.id) as { cost: number };
      const exp = sqlite
        .prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM expenses WHERE branch_id = ?`)
        .get(b.id) as { total: number };
      const inv = sqlite
        .prepare(
          `SELECT COALESCE(SUM(i.quantity * p.unit_cost), 0) as val
           FROM inventory i JOIN products p ON p.id = i.product_id
           WHERE i.location_type = 'BRANCH' AND i.location_id = ?`
        )
        .get(b.id) as { val: number };
      const dev = sqlite
        .prepare(`SELECT COUNT(*) as total, SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) as active FROM branch_devices WHERE branch_id = ?`)
        .get(b.id) as { total: number; active: number | null };

      const revenue = roundCurrency(rev.total);
      const prizeCost = roundCurrency(prize.cost);
      const expenses = roundCurrency(exp.total);
      const netProfit = roundCurrency(revenue - prizeCost - expenses);
      const legal = getLatestLegalForBranch(appDb, b.id);

      return {
        branchId: b.id,
        branchCode: b.code,
        branchName: b.name,
        status: b.status,
        isOnline: b.is_online === 1,
        lastHeartbeatAt: b.last_heartbeat_at,
        plays: rev.plays,
        revenue,
        prizeCost,
        expenses,
        netProfit,
        inventoryValue: roundCurrency(inv.val),
        activeDevices: dev.active ?? 0,
        totalDevices: dev.total,
        legalStatus: legal?.status ?? 'NONE',
      };
    });

    res.json({ comparison });
  });

  app.get('/api/notifications', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    const rows = sqlite
      .prepare(
        `SELECT n.*, b.name as branch_name
         FROM notifications n
         LEFT JOIN branches b ON b.id = n.branch_id
         ORDER BY n.is_read ASC, n.id DESC
         LIMIT 100`
      )
      .all() as Record<string, unknown>[];

    const notifications = rows
      .filter((r) => {
        if (r.branch_id === null) {
          // Global security alerts (lockouts, IPs) are strictly Super Admin only
          if (String(r.category) === 'SECURITY') return user.role === 'OWNER';
          return user.role === 'OWNER' || user.canViewConsolidated;
        }
        return userCanAccessBranch(user, Number(r.branch_id));
      })
      .map((r) => ({
        id: Number(r.id),
        branchId: r.branch_id === null ? null : Number(r.branch_id),
        branchName: (r.branch_name as string | null) ?? 'All Branches',
        severity: String(r.severity),
        category: String(r.category),
        title: String(r.title),
        message: String(r.message),
        isRead: Number(r.is_read) === 1,
        createdAt: String(r.created_at),
      }));

    res.json({ notifications });
  });

  app.post('/api/notifications/:id/read', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const notifId = Number(req.params.id);
      if (!Number.isInteger(notifId) || notifId <= 0) {
        return res.status(400).json({ error: 'Invalid notification ID.' });
      }
      const existing = sqlite
        .prepare('SELECT id, branch_id, category FROM notifications WHERE id = ?')
        .get(notifId) as { id: number; branch_id: number | null; category: string } | undefined;
      if (!existing) {
        return res.status(404).json({ error: 'Notification not found.' });
      }
      if (existing.branch_id === null) {
        if (existing.category === 'SECURITY' && user.role !== 'OWNER') {
          return res.status(403).json({ error: 'Only Super Admin can dismiss global security alerts.' });
        }
        if (user.role !== 'OWNER' && !user.canViewConsolidated) {
          return res.status(403).json({ error: 'Not authorized to update global notifications.' });
        }
      } else {
        assertBranchAccess(user, existing.branch_id);
      }

      sqlite.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(notifId);
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/notifications/read-all', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.authUser!;
    if (user.role === 'OWNER') {
      sqlite.prepare('UPDATE notifications SET is_read = 1').run();
      return res.json({ ok: true });
    }
    if (user.branchIds.length > 0) {
      const ph = user.branchIds.map(() => '?').join(', ');
      sqlite
        .prepare(`UPDATE notifications SET is_read = 1 WHERE branch_id IN (${ph})`)
        .run(...user.branchIds);
    }
    if (user.canViewConsolidated) {
      sqlite
        .prepare(`UPDATE notifications SET is_read = 1 WHERE branch_id IS NULL AND category != 'SECURITY'`)
        .run();
    }
    res.json({ ok: true });
  });

  app.get('/api/audit-logs', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const actionFilter = typeof req.query.action === 'string' ? req.query.action.trim() : '';
    const branchId = req.query.branchId ? Number(req.query.branchId) : null;
    const rawFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
    const rawTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
    const page = Math.max(1, Number(req.query.page || 1) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize || 100) || 100));
    const offset = (page - 1) * pageSize;

    const where: string[] = [];
    const params: Array<string | number> = [];

    if (search) {
      const like = `%${search}%`;
      where.push(`(lower(a.action) LIKE ? OR lower(a.details) LIKE ? OR lower(a.entity_type) LIKE ? OR lower(COALESCE(u.full_name, '')) LIKE ? OR lower(COALESCE(u.email, '')) LIKE ?)`);
      params.push(like, like, like, like, like);
    }
    if (actionFilter) {
      where.push('a.action = ?');
      params.push(actionFilter);
    }
    if (branchId && Number.isInteger(branchId) && branchId > 0) {
      where.push('a.branch_id = ?');
      params.push(branchId);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawFrom)) {
      where.push('date(a.created_at) >= ?');
      params.push(rawFrom);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawTo)) {
      where.push('date(a.created_at) <= ?');
      params.push(rawTo);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const totalRow = sqlite
      .prepare(
        `SELECT COUNT(*) as total
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
         ${whereSql}`
      )
      .get(...params) as { total: number };

    const rows = sqlite
      .prepare(
        `SELECT a.*, u.full_name as user_name, u.role as user_role, b.name as branch_name
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
         LEFT JOIN branches b ON b.id = a.branch_id
         ${whereSql}
         ORDER BY a.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as Record<string, unknown>[];

    const logs = rows.map((r) => ({
      id: Number(r.id),
      userId: r.user_id === null ? null : Number(r.user_id),
      userName: (r.user_name as string | null) ?? 'System',
      userRole: (r.user_role as string | null) ?? 'SYSTEM',
      branchId: r.branch_id === null ? null : Number(r.branch_id),
      branchName: (r.branch_name as string | null) ?? 'Global',
      action: String(r.action),
      entityType: String(r.entity_type),
      entityId: (r.entity_id as string | null) ?? null,
      details: String(r.details),
      createdAt: String(r.created_at),
    }));

    res.json({ logs, total: Number(totalRow.total || 0), page, pageSize });
  });

  // ---------------------------------------------------------------------------
  // SUPER ADMIN TRANSACTIONS, LOGIN AUDITS & SYSTEM SETTINGS
  // ---------------------------------------------------------------------------
  app.get(
    '/api/admin/transactions',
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

        if (allowedBranches.length === 0) {
          return res.json({ transactions: [], total: 0, page: 1, pageSize: 25 });
        }

        const ph = allowedBranches.map(() => '?').join(', ');
        const where: string[] = [`gs.branch_id IN (${ph})`];
        const params: Array<string | number> = [...allowedBranches];

        const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
        if (search) {
          const like = `%${search}%`;
          where.push(
            `(lower(p.transaction_ref) LIKE ? OR lower(gs.session_code) LIKE ? OR lower(go.prize_name_snapshot) LIKE ? OR lower(cu.full_name) LIKE ? OR lower(b.name) LIKE ?)`
          );
          params.push(like, like, like, like, like);
        }

        const paymentStatus = typeof req.query.paymentStatus === 'string' ? req.query.paymentStatus.trim() : '';
        if (['COMPLETED', 'REFUNDED', 'PENDING', 'FAILED', 'CANCELLED'].includes(paymentStatus)) {
          where.push('p.status = ?');
          params.push(paymentStatus);
        }

        const redemptionStatus =
          typeof req.query.redemptionStatus === 'string' ? req.query.redemptionStatus.trim() : '';
        if (['PENDING', 'REDEEMED', 'CANCELLED'].includes(redemptionStatus)) {
          where.push('r.status = ?');
          params.push(redemptionStatus);
        }

        const paymentMethod = typeof req.query.paymentMethod === 'string' ? req.query.paymentMethod.trim() : '';
        if (['CASH', 'GCASH', 'OTHER'].includes(paymentMethod)) {
          where.push('p.payment_method = ?');
          params.push(paymentMethod);
        }

        const rawFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
        const rawTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(rawFrom)) {
          where.push('date(gs.created_at) >= ?');
          params.push(rawFrom);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(rawTo)) {
          where.push('date(gs.created_at) <= ?');
          params.push(rawTo);
        }

        const page = Math.max(1, Number(req.query.page || 1) || 1);
        const pageSize = Math.min(100, Math.max(10, Number(req.query.pageSize || 25) || 25));
        const offset = (page - 1) * pageSize;
        const whereSql = `WHERE ${where.join(' AND ')}`;

        const countRow = sqlite
          .prepare(
            `SELECT COUNT(*) as total
             FROM game_sessions gs
             JOIN game_outcomes go ON go.game_session_id = gs.id
             JOIN payments p ON p.id = gs.payment_id
             JOIN redemptions r ON r.game_session_id = gs.id
             JOIN branches b ON b.id = gs.branch_id
             JOIN users cu ON cu.id = gs.cashier_user_id
             ${whereSql}`
          )
          .get(...params) as { total: number };

        const rows = sqlite
          .prepare(
            `SELECT gs.id, gs.session_code, gs.branch_id, gs.play_price_snapshot, gs.payment_id, gs.created_at,
                    b.name as branch_name, b.code as branch_code,
                    g.name as game_name,
                    cu.full_name as cashier_name,
                    p.transaction_ref, p.payment_method, p.status as payment_status, p.amount as payment_amount,
                    go.prize_name_snapshot, go.prize_cost_snapshot, go.is_consolation_snapshot,
                    r.id as redemption_id, r.status as redemption_status, r.processed_at as redeemed_at,
                    rf.reason as refund_reason, rf.created_at as refunded_at
             FROM game_sessions gs
             JOIN game_outcomes go ON go.game_session_id = gs.id
             JOIN payments p ON p.id = gs.payment_id
             JOIN redemptions r ON r.game_session_id = gs.id
             JOIN branches b ON b.id = gs.branch_id
             JOIN games g ON g.id = gs.game_id
             JOIN users cu ON cu.id = gs.cashier_user_id
             LEFT JOIN refunds rf ON rf.payment_id = p.id
             ${whereSql}
             ORDER BY gs.id DESC
             LIMIT ? OFFSET ?`
          )
          .all(...params, pageSize, offset) as Record<string, unknown>[];

        const transactions = rows.map((r) => ({
          id: Number(r.id),
          sessionCode: String(r.session_code),
          paymentId: Number(r.payment_id),
          transactionRef: String(r.transaction_ref),
          branchId: Number(r.branch_id),
          branchCode: String(r.branch_code),
          branchName: String(r.branch_name),
          gameName: String(r.game_name),
          cashierName: String(r.cashier_name),
          amount: roundCurrency(Number(r.payment_amount)),
          paymentMethod: String(r.payment_method),
          paymentStatus: String(r.payment_status),
          prizeName: String(r.prize_name_snapshot),
          prizeCost: roundCurrency(Number(r.prize_cost_snapshot)),
          isConsolation: Number(r.is_consolation_snapshot) === 1,
          redemptionId: Number(r.redemption_id),
          redemptionStatus: String(r.redemption_status),
          redeemedAt: (r.redeemed_at as string | null) ?? null,
          refundReason: (r.refund_reason as string | null) ?? null,
          refundedAt: (r.refunded_at as string | null) ?? null,
          createdAt: String(r.created_at),
        }));

        res.json({
          transactions,
          total: Number(countRow.total || 0),
          page,
          pageSize,
        });
      } catch (err) {
        handleRouteError(res, err);
      }
    }
  );

  app.get(
    '/api/admin/login-audits',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const successParam = typeof req.query.success === 'string' ? req.query.success : '';
      const page = Math.max(1, Number(req.query.page || 1) || 1);
      const pageSize = Math.min(100, Math.max(10, Number(req.query.pageSize || 30) || 30));
      const offset = (page - 1) * pageSize;

      const where: string[] = [];
      const params: Array<string | number> = [];
      if (search) {
        const like = `%${search}%`;
        where.push('(lower(email) LIKE ? OR lower(ip_address) LIKE ? OR lower(reason) LIKE ?)');
        params.push(like, like, like);
      }
      if (successParam === '1' || successParam === '0') {
        where.push('success = ?');
        params.push(Number(successParam));
      }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

      const totalRow = sqlite
        .prepare(`SELECT COUNT(*) as total FROM login_audits ${whereSql}`)
        .get(...params) as { total: number };
      const failed24hRow = sqlite
        .prepare(
          `SELECT COUNT(*) as c FROM login_audits WHERE success = 0 AND created_at >= datetime('now', '-24 hours')`
        )
        .get() as { c: number };

      const rows = sqlite
        .prepare(
          `SELECT id, email, user_id, success, reason, ip_address, created_at
           FROM login_audits
           ${whereSql}
           ORDER BY id DESC
           LIMIT ? OFFSET ?`
        )
        .all(...params, pageSize, offset) as Record<string, unknown>[];

      res.json({
        audits: rows.map((r) => ({
          id: Number(r.id),
          email: String(r.email),
          userId: r.user_id === null ? null : Number(r.user_id),
          success: Number(r.success) === 1,
          reason: String(r.reason),
          ipAddress: String(r.ip_address || ''),
          createdAt: String(r.created_at),
        })),
        total: Number(totalRow.total || 0),
        failedLast24h: Number(failed24hRow.c || 0),
        page,
        pageSize,
      });
    }
  );

  app.get('/api/admin/settings', requireAuth, requireRole('OWNER'), (_req: AuthedRequest, res: Response) => {
    res.json({
      settings: {
        businessName: getSetting(appDb, 'business_name', 'Roletang Swerte'),
        currencyCode: getSetting(appDb, 'currency_code', 'PHP'),
        timezone: getSetting(appDb, 'timezone', 'Asia/Manila'),
        defaultSpinPrice: Number(getSetting(appDb, 'default_spin_price', '1')) || 1,
        lowStockThreshold: Number(getSetting(appDb, 'low_stock_threshold', '10')) || 10,
        passwordMinLength: Number(getSetting(appDb, 'password_min_length', '8')) || 8,
        sessionTimeoutHours: Number(getSetting(appDb, 'session_timeout_hours', '12')) || 12,
        lockoutMaxAttempts: Number(getSetting(appDb, 'lockout_max_attempts', '5')) || 5,
        lockoutDurationMinutes: Number(getSetting(appDb, 'lockout_duration_minutes', '15')) || 15,
        supportEmail: getSetting(appDb, 'support_email', ''),
        supportPhone: getSetting(appDb, 'support_phone', ''),
        smtpConfigured: isSmtpConfigured(),
        emergencyPaused: getSetting(appDb, 'emergency_paused', 'false') === 'true',
        emergencyPauseReason: getSetting(appDb, 'emergency_pause_reason', ''),
      },
    });
  });

  app.patch('/api/admin/settings', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        businessName: z.string().trim().min(2).max(120).optional(),
        currencyCode: z.enum(['PHP', 'USD', 'SGD', 'EUR']).optional(),
        timezone: z.string().trim().min(3).max(60).optional(),
        defaultSpinPrice: z.number().min(1).max(10000).optional(),
        lowStockThreshold: z.number().int().min(1).max(10000).optional(),
        passwordMinLength: z.number().int().min(8).max(64).optional(),
        sessionTimeoutHours: z.number().int().min(1).max(168).optional(),
        lockoutMaxAttempts: z.number().int().min(3).max(20).optional(),
        lockoutDurationMinutes: z.number().int().min(5).max(1440).optional(),
        supportEmail: z.union([z.literal(''), z.string().trim().email().max(160)]).optional(),
        supportPhone: z.string().trim().max(40).optional(),
        reason: z.string().trim().max(240).optional(),
      });
      const data = schema.parse(req.body ?? {});

      const fieldMap: Array<[string, string | undefined]> = [
        ['business_name', data.businessName],
        ['currency_code', data.currencyCode],
        ['timezone', data.timezone],
        ['default_spin_price', data.defaultSpinPrice !== undefined ? String(roundCurrency(data.defaultSpinPrice)) : undefined],
        ['low_stock_threshold', data.lowStockThreshold !== undefined ? String(data.lowStockThreshold) : undefined],
        ['password_min_length', data.passwordMinLength !== undefined ? String(data.passwordMinLength) : undefined],
        ['session_timeout_hours', data.sessionTimeoutHours !== undefined ? String(data.sessionTimeoutHours) : undefined],
        ['lockout_max_attempts', data.lockoutMaxAttempts !== undefined ? String(data.lockoutMaxAttempts) : undefined],
        ['lockout_duration_minutes', data.lockoutDurationMinutes !== undefined ? String(data.lockoutDurationMinutes) : undefined],
        ['support_email', data.supportEmail],
        ['support_phone', data.supportPhone],
      ];

      const diffs: string[] = [];
      runInTransaction(sqlite, () => {
        const upsert = sqlite.prepare(
          `INSERT INTO system_settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        );
        for (const [key, nextVal] of fieldMap) {
          if (nextVal === undefined) continue;
          const prevVal = getSetting(appDb, key, '');
          if (prevVal !== nextVal) {
            upsert.run(key, nextVal);
            diffs.push(`${key}: "${prevVal}" -> "${nextVal}"`);
          }
        }
        if (diffs.length > 0) {
          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: null,
            action: 'SYSTEM_SETTINGS_UPDATED',
            entityType: 'SYSTEM_SETTINGS',
            entityId: 'global',
            details: `${diffs.join('; ')}${data.reason ? ` (Reason: ${data.reason})` : ''}`,
          });
        }
      });

      res.json({
        ok: true,
        updatedCount: diffs.length,
        settings: {
          businessName: getSetting(appDb, 'business_name', 'Roletang Swerte'),
          currencyCode: getSetting(appDb, 'currency_code', 'PHP'),
          timezone: getSetting(appDb, 'timezone', 'Asia/Manila'),
          defaultSpinPrice: Number(getSetting(appDb, 'default_spin_price', '1')) || 1,
          lowStockThreshold: Number(getSetting(appDb, 'low_stock_threshold', '10')) || 10,
          passwordMinLength: Number(getSetting(appDb, 'password_min_length', '8')) || 8,
          sessionTimeoutHours: Number(getSetting(appDb, 'session_timeout_hours', '12')) || 12,
          lockoutMaxAttempts: Number(getSetting(appDb, 'lockout_max_attempts', '5')) || 5,
          lockoutDurationMinutes: Number(getSetting(appDb, 'lockout_duration_minutes', '15')) || 15,
          supportEmail: getSetting(appDb, 'support_email', ''),
          supportPhone: getSetting(appDb, 'support_phone', ''),
          smtpConfigured: isSmtpConfigured(),
          emergencyPaused: getSetting(appDb, 'emergency_paused', 'false') === 'true',
          emergencyPauseReason: getSetting(appDb, 'emergency_pause_reason', ''),
        },
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // ---------------------------------------------------------------------------
  // REPORTS, CSV / PDF EXPORTS & DATABASE BACKUP / RESTORE
  // ---------------------------------------------------------------------------
  function buildReportDataset(
    user: NonNullable<AuthedRequest['authUser']>,
    query: Record<string, unknown>
  ): { title: string; headers: string[]; rows: unknown[][] } {
    const reportType = String(query.type || 'SALES');
    const branchId = query.branchId ? Number(query.branchId) : null;
    if (branchId) assertBranchAccess(user, branchId);
    const paymentMethod = query.paymentMethod ? String(query.paymentMethod) : null;
    const dateFrom = query.dateFrom ? String(query.dateFrom) : null;
    const dateTo = query.dateTo ? String(query.dateTo) : null;

    const allowedBranches =
      user.role === 'OWNER' || user.canViewConsolidated
        ? branchId
          ? [branchId]
          : (sqlite.prepare('SELECT id FROM branches').all() as { id: number }[]).map((b) => b.id)
        : branchId
        ? [branchId]
        : user.branchIds;

    const placeholders = allowedBranches.length > 0 ? allowedBranches.map(() => '?').join(', ') : '-1';

    if (reportType === 'SALES' || reportType === 'GAME_SESSIONS') {
      const rows = sqlite
        .prepare(
          `SELECT gs.session_code, b.name as branch_name, u.full_name as cashier_name,
                  p.payment_method, p.amount, p.status as payment_status,
                  go.prize_name_snapshot, go.prize_cost_snapshot, r.status as redemption_status,
                  gs.created_at
           FROM game_sessions gs
           JOIN branches b ON b.id = gs.branch_id
           JOIN users u ON u.id = gs.cashier_user_id
           JOIN payments p ON p.id = gs.payment_id
           JOIN game_outcomes go ON go.game_session_id = gs.id
           JOIN redemptions r ON r.game_session_id = gs.id
           WHERE gs.branch_id IN (${placeholders})
           ORDER BY gs.id DESC`
        )
        .all(...allowedBranches) as Record<string, unknown>[];

      const filtered = rows.filter((r) => {
        if (paymentMethod && String(r.payment_method) !== paymentMethod) return false;
        const d = String(r.created_at).slice(0, 10);
        if (dateFrom && d < dateFrom) return false;
        if (dateTo && d > dateTo) return false;
        return true;
      });

      return {
        title: 'Sales & Game Sessions Report',
        headers: ['Session', 'Branch', 'Cashier', 'Method', 'Amount', 'Pay Status', 'Prize', 'Cost', 'Redemption', 'Timestamp'],
        rows: filtered.map((r) => [
          r.session_code,
          r.branch_name,
          r.cashier_name,
          r.payment_method,
          `₱${Number(r.amount).toFixed(2)}`,
          r.payment_status,
          r.prize_name_snapshot,
          `₱${Number(r.prize_cost_snapshot).toFixed(2)}`,
          r.redemption_status,
          r.created_at,
        ]),
      };
    }

    if (reportType === 'INVENTORY') {
      const rows = sqlite
        .prepare(
          `SELECT i.location_type,
                  CASE WHEN i.location_type = 'WAREHOUSE' THEN w.name ELSE b.name END as location_name,
                  p.sku, p.name as product_name, p.category, i.quantity, p.selling_unit, p.unit_cost,
                  (i.quantity * p.unit_cost) as total_value
           FROM inventory i
           JOIN products p ON p.id = i.product_id
           LEFT JOIN warehouses w ON i.location_type = 'WAREHOUSE' AND w.id = i.location_id
           LEFT JOIN branches b ON i.location_type = 'BRANCH' AND b.id = i.location_id
           ORDER BY location_type DESC, location_name ASC`
        )
        .all() as Record<string, unknown>[];

      return {
        title: 'Inventory Valuation Report',
        headers: ['Type', 'Location', 'SKU', 'Product', 'Category', 'Qty', 'Unit', 'Unit Cost', 'Total Value'],
        rows: rows.map((r) => [
          r.location_type,
          r.location_name,
          r.sku,
          r.product_name,
          r.category,
          r.quantity,
          r.selling_unit,
          `₱${Number(r.unit_cost).toFixed(2)}`,
          `₱${Number(r.total_value).toFixed(2)}`,
        ]),
      };
    }

    if (reportType === 'EXPENSES') {
      const rows = sqlite
        .prepare(
          `SELECT b.name as branch_name, e.category, e.description, e.amount, e.payment_source, e.reference_no, u.full_name as recorded_by, e.created_at
           FROM expenses e
           JOIN branches b ON b.id = e.branch_id
           JOIN users u ON u.id = e.recorded_by_user_id
           WHERE e.branch_id IN (${placeholders})
           ORDER BY e.id DESC`
        )
        .all(...allowedBranches) as Record<string, unknown>[];

      return {
        title: 'Branch Expenses Report',
        headers: ['Branch', 'Category', 'Description', 'Amount', 'Source', 'Ref', 'Recorded By', 'Date'],
        rows: rows.map((r) => [
          r.branch_name,
          r.category,
          r.description,
          `₱${Number(r.amount).toFixed(2)}`,
          r.payment_source,
          r.reference_no,
          r.recorded_by,
          r.created_at,
        ]),
      };
    }

    if (reportType === 'CASH_RECONCILIATION') {
      const rows = sqlite
        .prepare(
          `SELECT cs.id, b.name as branch_name, cs.opening_cash, cs.expected_closing_cash,
                  cs.actual_closing_cash, cs.discrepancy_amount, cs.discrepancy_reason, cs.status, cs.opened_at, cs.closed_at
           FROM cash_sessions cs
           JOIN branches b ON b.id = cs.branch_id
           WHERE cs.branch_id IN (${placeholders})
           ORDER BY cs.id DESC`
        )
        .all(...allowedBranches) as Record<string, unknown>[];

      return {
        title: 'Cash Reconciliation Report',
        headers: ['ID', 'Branch', 'Opening', 'Expected', 'Actual', 'Diff', 'Reason', 'Status', 'Opened', 'Closed'],
        rows: rows.map((r) => [
          r.id,
          r.branch_name,
          `₱${Number(r.opening_cash).toFixed(2)}`,
          r.expected_closing_cash !== null ? `₱${Number(r.expected_closing_cash).toFixed(2)}` : 'Open',
          r.actual_closing_cash !== null ? `₱${Number(r.actual_closing_cash).toFixed(2)}` : 'Open',
          r.discrepancy_amount !== null ? `₱${Number(r.discrepancy_amount).toFixed(2)}` : '—',
          r.discrepancy_reason ?? '—',
          r.status,
          r.opened_at,
          r.closed_at ?? '—',
        ]),
      };
    }

    // Default: Profit & Loss by Branch
    const branches = sqlite
      .prepare(`SELECT id, name FROM branches WHERE id IN (${placeholders}) ORDER BY id ASC`)
      .all(...allowedBranches) as { id: number; name: string }[];

    const pnlRows = branches.map((b) => {
      const rev = (
        sqlite
          .prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE branch_id = ? AND status = 'COMPLETED'`)
          .get(b.id) as { total: number }
      ).total;
      const prize = (
        sqlite
          .prepare(
            `SELECT COALESCE(SUM(go.prize_cost_snapshot), 0) as cost
             FROM game_outcomes go
             JOIN game_sessions gs ON gs.id = go.game_session_id
             JOIN payments p ON p.id = gs.payment_id
             WHERE gs.branch_id = ? AND p.status = 'COMPLETED'`
          )
          .get(b.id) as { cost: number }
      ).cost;
      const exp = (
        sqlite
          .prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM expenses WHERE branch_id = ?`)
          .get(b.id) as { total: number }
      ).total;
      const gross = roundCurrency(rev - prize);
      const net = roundCurrency(gross - exp);
      return [
        b.name,
        `₱${roundCurrency(rev).toFixed(2)}`,
        `₱${roundCurrency(prize).toFixed(2)}`,
        `₱${gross.toFixed(2)}`,
        `₱${roundCurrency(exp).toFixed(2)}`,
        `₱${net.toFixed(2)}`,
      ];
    });

    return {
      title: 'Branch Profit & Loss Report',
      headers: ['Branch', 'Revenue', 'Prize Cost', 'Gross Profit', 'Expenses', 'Net P&L'],
      rows: pnlRows,
    };
  }

  app.get('/api/reports/data', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const dataset = buildReportDataset(req.authUser!, req.query);
      res.json(dataset);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/reports/export.csv', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const dataset = buildReportDataset(req.authUser!, req.query);
      const csv = buildCsvReport(dataset.headers, dataset.rows);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="roletang_swerte_report.csv"`);
      res.send(csv);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/reports/export.pdf', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const dataset = buildReportDataset(req.authUser!, req.query);
      const pdfBuf = buildPdfReportBuffer({
        title: `Roletang Swerte - ${dataset.title}`,
        subtitle: `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
        headers: dataset.headers,
        rows: dataset.rows,
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="roletang_swerte_report.pdf"`);
      res.send(pdfBuf);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/system/backup.json', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    const snapshot = exportDatabaseSnapshot(sqlite);
    writeAuditLog(sqlite, {
      userId: req.authUser!.id,
      branchId: null,
      action: 'DATABASE_BACKUP_EXPORTED',
      entityType: 'SYSTEM',
      details: 'Exported JSON database backup snapshot.',
    });
    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="roletang_swerte_backup_${new Date().toISOString().slice(0, 10)}.json"`
    );
    res.send(JSON.stringify(snapshot, null, 2));
  });

  app.get('/api/system/backup.db', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    if (appDb.dbPath === ':memory:') {
      return res.status(400).json({ error: 'Raw SQLite file download is unavailable for in-memory database.' });
    }
    sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    writeAuditLog(sqlite, {
      userId: req.authUser!.id,
      branchId: null,
      action: 'SQLITE_FILE_BACKUP_EXPORTED',
      entityType: 'SYSTEM',
      details: 'Downloaded raw SQLite database backup.',
    });
    const fileBuf = fs.readFileSync(appDb.dbPath);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="roletang_swerte_${new Date().toISOString().slice(0, 10)}.db"`
    );
    res.send(fileBuf);
  });

  app.post('/api/system/restore', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        version: z.number().int().positive(),
        tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
      });
      const snapshot = schema.parse(req.body);
      restoreDatabaseSnapshot(sqlite, snapshot);
      res.json({ ok: true, message: 'Database snapshot restored cleanly. Please sign in again.' });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/system/auto-backups', requireAuth, requireRole('OWNER'), (_req: AuthedRequest, res: Response) => {
    const dir = getAutoBackupDir(appDb);
    if (!dir || !fs.existsSync(dir)) {
      return res.json({ backups: [] });
    }
    const files = fs
      .readdirSync(dir)
      .filter((name) => AUTO_BACKUP_FILE_RE.test(name))
      .map((filename) => {
        const stat = fs.statSync(path.join(dir, filename));
        return {
          filename,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    res.json({ backups: files });
  });

  app.get(
    '/api/system/auto-backups/:filename',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      const filename = String(req.params.filename || '');
      if (!AUTO_BACKUP_FILE_RE.test(filename)) {
        return res.status(400).json({ error: 'Invalid backup filename.' });
      }
      const dir = getAutoBackupDir(appDb);
      if (!dir) {
        return res.status(404).json({ error: 'Auto-backup file not found.' });
      }
      const resolvedDir = path.resolve(dir);
      const targetPath = path.resolve(resolvedDir, filename);
      if (!targetPath.startsWith(resolvedDir + path.sep) || !fs.existsSync(targetPath)) {
        return res.status(404).json({ error: 'Auto-backup file not found.' });
      }
      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: null,
        action: 'AUTO_BACKUP_DOWNLOADED',
        entityType: 'SYSTEM',
        details: `Downloaded pre-delete backup snapshot: ${filename}`,
      });
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(fs.readFileSync(targetPath));
    }
  );

  app.post('/api/system/reset-production', requireAuth, requireRole('OWNER'), (req: AuthedRequest, res: Response) => {
    try {
      const schema = z.object({
        email: z.string().email(),
        fullName: z.string().min(2).max(120),
        password: z.string().min(8).max(128),
      });
      const data = schema.parse(req.body);
      const newOwnerId = clearAndResetForProduction(sqlite, {
        email: data.email.trim().toLowerCase(),
        fullName: data.fullName.trim(),
        password: data.password,
      });
      const session = createSessionToken(sqlite, newOwnerId);
      const user = loadAuthUserById(sqlite, newOwnerId);
      res.json({ ok: true, token: session.token, user });
    } catch (err) {
      handleRouteError(res, err);
    }
  });
}

const AUTO_BACKUP_FILE_RE = /^pre_delete_[a-zA-Z0-9_-]+\.json$/;
const MAX_AUTO_BACKUPS = 30;

function getAutoBackupDir(appDb: AppDatabase): string | null {
  if (!appDb.dbPath || appDb.dbPath === ':memory:') return null;
  return path.join(path.dirname(path.resolve(appDb.dbPath)), 'backups');
}

function savePreDeleteBackup(
  appDb: AppDatabase,
  label: string
): { backupFile: string | null; backupCreated: boolean } {
  const snapshot = exportDatabaseSnapshot(appDb.sqlite);
  const dir = getAutoBackupDir(appDb);
  if (!dir) {
    return { backupFile: null, backupCreated: true };
  }
  fs.mkdirSync(dir, { recursive: true });
  const safeLabel =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'snapshot';
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(2).toString('hex');
  const filename = `pre_delete_${safeLabel}_${ts}_${suffix}.json`;
  const fullPath = path.join(dir, filename);
  fs.writeFileSync(fullPath, JSON.stringify(snapshot, null, 2), 'utf8');

  // Keep only the most recent MAX_AUTO_BACKUPS snapshots
  const existing = fs
    .readdirSync(dir)
    .filter((name) => AUTO_BACKUP_FILE_RE.test(name))
    .map((name) => ({ name, mtimeMs: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const old of existing.slice(MAX_AUTO_BACKUPS)) {
    try {
      fs.unlinkSync(path.join(dir, old.name));
    } catch {
      // Ignore best-effort cleanup errors
    }
  }
  return { backupFile: filename, backupCreated: true };
}

function getLastClosedCashForBranch(sqlite: AppDatabase['sqlite'], branchId: number): number {
  const row = sqlite
    .prepare(
      `SELECT actual_closing_cash FROM cash_sessions
       WHERE branch_id = ? AND status = 'CLOSED'
       ORDER BY id DESC LIMIT 1`
    )
    .get(branchId) as { actual_closing_cash: number | null } | undefined;
  return row && row.actual_closing_cash !== null ? roundCurrency(Number(row.actual_closing_cash)) : 0;
}
