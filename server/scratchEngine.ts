import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import { z } from 'zod';
import { buildCsvReport } from '../src/shared/businessLogic.ts';
import { fromCentavos, toCentavos } from '../src/shared/financeHelpers.ts';
import {
  canTransitionBatchStatus,
  computeScratchFinancialProjection,
  recommendScratchDistribution,
  validateCircleSelectionNumbers,
  type ScratchBatchStatus,
  type ScratchCategory,
  type ScratchPlayMode,
  type ScratchPrizeInput,
} from '../src/shared/scratchHelpers.ts';
import { runInTransaction, type AppDatabase } from './db.ts';
import { buildCapitalProtectionReportForScope } from './capitalProtectionRoutes.ts';
import { broadcastAppEvent } from './events.ts';
import { postLedgerEntry } from './financeLedger.ts';
import {
  assertBranchAccess,
  createAuthMiddleware,
  createRateLimiter,
  requireRole,
  writeAuditLog,
  type AuthedRequest,
} from './security.ts';
import { assertBranchCashierPinIfLocked } from './spinLock.ts';
import { validateSafeImageUrl } from '../src/shared/customerGameplay.ts';

interface GameSetRow {
  id: number;
  code: string;
  name: string;
  category: ScratchCategory;
  branch_id: number | null;
  description: string;
  theme_key: string;
  min_age: number;
  requires_age_verification: number;
  legal_verified: number;
  legal_notes: string;
  legal_verified_by_user_id: number | null;
  legal_verified_at: string | null;
  single_play_enabled: number;
  single_price_centavos: number;
  package3_enabled: number;
  package3_price_centavos: number;
  package3_loss_candy_product_id: number | null;
  package3_loss_candy_qty: number;
  single_consolation_enabled: number;
  single_consolation_product_id: number | null;
  single_consolation_qty: number;
  target_profit_percent: number;
  max_reward_budget_percent: number;
  reveal_threshold_percent: number;
  reservation_ttl_seconds: number;
  campaign_start_date: string | null;
  campaign_end_date: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

interface BatchRow {
  id: number;
  game_set_id: number;
  branch_id: number;
  batch_code: string;
  name: string;
  config_version: number;
  total_circles: number;
  status: ScratchBatchStatus;
  assignment_mode: 'PACKAGE_BASED';
  expected_package3_share_percent: number;
  estimated_operating_expenses_centavos: number;
  estimated_payment_fee_percent: number;
  santa_bonus_enabled: number;
  santa_trigger_count: number;
  published_rules_text: string;
  projection_json: string;
  probabilities_json: string;
  approved_by_user_id: number | null;
  approved_at: string | null;
  activated_at: string | null;
  completed_at: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

interface PrizeRow {
  id: number;
  batch_id: number;
  pool_type: 'MAIN' | 'SANTA_WHEEL';
  product_id: number | null;
  name: string;
  color_hex: string;
  image_url: string;
  unit_cost_centavos: number;
  total_quantity: number;
  remaining_quantity: number;
  weight: number;
  sort_order: number;
}

interface PlayRow {
  id: number;
  play_code: string;
  idempotency_key: string;
  batch_id: number;
  game_set_id: number;
  branch_id: number;
  category_snapshot: ScratchCategory;
  play_mode: ScratchPlayMode;
  status: 'RESERVED' | 'PAID' | 'REVEALED' | 'CLAIMED' | 'EXPIRED' | 'CANCELLED' | 'REFUNDED';
  cashier_user_id: number;
  customer_label: string;
  age_verified: number;
  payment_id: number | null;
  payment_method: 'CASH' | 'GCASH' | 'OTHER';
  price_centavos: number;
  selected_circles_json: string;
  winning_circle_number: number | null;
  config_version_snapshot: number;
  outcome_type: 'WIN' | 'SANTA_BONUS' | 'LOSS_CONSOLATION' | 'LOSS_NO_REWARD' | null;
  prize_id: number | null;
  reward_product_id: number | null;
  reward_name_snapshot: string;
  reward_quantity: number;
  reward_unit_cost_centavos: number;
  reward_total_cost_centavos: number;
  rules_snapshot: string;
  santa_bonus_status: 'NONE' | 'ELIGIBLE' | 'SPUN' | 'CLAIMED';
  reserved_until: string | null;
  paid_at: string | null;
  revealed_at: string | null;
  claimed_at: string | null;
  claimed_by_user_id: number | null;
  created_at: string;
  updated_at: string;
}

interface CircleRow {
  id: number;
  batch_id: number;
  circle_number: number;
  status: 'AVAILABLE' | 'RESERVED' | 'SOLD' | 'REVEALED';
  play_id: number | null;
  reserved_until: string | null;
  display_outcome: 'WIN' | 'SANTA_BONUS' | 'LOSS' | null;
  display_label: string;
  scratch_progress: number;
  revealed_at: string | null;
}

interface SantaSpinRow {
  id: number;
  scratch_play_id: number;
  batch_id: number;
  branch_id: number;
  spin_code: string;
  prize_id: number | null;
  product_id: number | null;
  prize_name_snapshot: string;
  color_hex: string;
  unit_cost_centavos: number;
  status: 'SPUN' | 'CLAIMED';
  spun_by_user_id: number;
  claimed_by_user_id: number | null;
  spun_at: string;
  claimed_at: string | null;
}

function handleError(res: Response, err: unknown): void {
  const e = err as Error & { statusCode?: number; code?: string };
  if (e?.statusCode && e.statusCode >= 400 && e.statusCode < 600) {
    res.status(e.statusCode).json(e.code ? { error: e.message, code: e.code } : { error: e.message });
    return;
  }
  const msg = e?.message || 'Scratch engine request failed.';
  if (msg.includes('UNIQUE constraint failed')) {
    res.status(409).json({ error: 'Duplicate code or idempotency conflict.' });
    return;
  }
  res.status(500).json({ error: 'Unable to process Scratch-to-Reveal request.' });
}

function httpError(statusCode: number, message: string): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function getBranchAvailableStock(
  sqlite: DatabaseSync,
  branchId: number,
  productId: number | null
): number | null {
  if (!productId) return null;
  const row = sqlite
    .prepare(
      `SELECT quantity, COALESCE(reserved_quantity, 0) AS reserved_quantity
       FROM inventory
       WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
    )
    .get(branchId, productId) as unknown as
    | { quantity: number; reserved_quantity: number }
    | undefined;
  if (!row) return 0;
  return Math.max(0, Number(row.quantity) - Number(row.reserved_quantity));
}

function getProductCostAndName(
  sqlite: DatabaseSync,
  productId: number | null
): { unitCostCentavos: number; name: string } | null {
  if (!productId) return null;
  const row = sqlite
    .prepare('SELECT name, unit_cost FROM products WHERE id = ?')
    .get(productId) as unknown as { name: string; unit_cost: number } | undefined;
  if (!row) return null;
  return { name: row.name, unitCostCentavos: toCentavos(Number(row.unit_cost || 0)) };
}

function reserveBranchInventory(
  sqlite: DatabaseSync,
  branchId: number,
  productId: number,
  qty: number
): boolean {
  if (qty <= 0) return true;
  const res = sqlite
    .prepare(
      `UPDATE inventory
       SET reserved_quantity = COALESCE(reserved_quantity, 0) + ?,
           updated_at = datetime('now')
       WHERE location_type = 'BRANCH'
         AND location_id = ?
         AND product_id = ?
         AND (quantity - COALESCE(reserved_quantity, 0)) >= ?`
    )
    .run(qty, branchId, productId, qty);
  return Number(res.changes ?? 0) > 0;
}

function releaseReservedBranchInventory(
  sqlite: DatabaseSync,
  params: {
    branchId: number;
    productId: number;
    qty: number;
    reason: string;
    referenceId: string;
    userId: number;
  }
): void {
  if (params.qty <= 0) return;
  const row = sqlite
    .prepare(
      `SELECT quantity, COALESCE(reserved_quantity, 0) AS reserved_quantity
       FROM inventory
       WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
    )
    .get(params.branchId, params.productId) as unknown as
    | { quantity: number; reserved_quantity: number }
    | undefined;
  if (!row || Number(row.quantity) < params.qty) {
    throw httpError(
      409,
      'Insufficient branch inventory to release this reward. Please restock first.'
    );
  }
  const deductReserved = Math.min(Number(row.reserved_quantity), params.qty);
  sqlite
    .prepare(
      `UPDATE inventory
       SET quantity = quantity - ?,
           reserved_quantity = MAX(0, COALESCE(reserved_quantity, 0) - ?),
           updated_at = datetime('now')
       WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
    )
    .run(params.qty, deductReserved, params.branchId, params.productId);

  sqlite
    .prepare(
      `INSERT INTO inventory_movements (
         location_type, location_id, product_id, movement_type,
         quantity_delta, reason, reference_id, user_id
       ) VALUES ('BRANCH', ?, ?, 'PRIZE_USED', ?, ?, ?, ?)`
    )
    .run(
      params.branchId,
      params.productId,
      -params.qty,
      params.reason,
      params.referenceId,
      params.userId
    );
}

/**
 * Releases expired unpaid circle reservations so other customers can pick those circles.
 */
export function expireStaleScratchReservations(sqlite: DatabaseSync): number {
  const nowIso = new Date().toISOString();
  const expiredPlays = sqlite
    .prepare(
      `SELECT id FROM scratch_plays
       WHERE status = 'RESERVED'
         AND reserved_until IS NOT NULL
         AND datetime(reserved_until) <= datetime(?)`
    )
    .all(nowIso) as unknown as Array<{ id: number }>;

  if (expiredPlays.length === 0) return 0;

  runInTransaction(sqlite, () => {
    for (const p of expiredPlays) {
      sqlite
        .prepare(
          `UPDATE scratch_circles
           SET status = 'AVAILABLE', play_id = NULL, reserved_until = NULL, updated_at = datetime('now')
           WHERE play_id = ? AND status = 'RESERVED'`
        )
        .run(p.id);
      sqlite
        .prepare(
          `UPDATE scratch_plays
           SET status = 'EXPIRED', updated_at = datetime('now')
           WHERE id = ? AND status = 'RESERVED'`
        )
        .run(p.id);
    }
  });
  return expiredPlays.length;
}

function getOrAutoOpenCashSession(
  sqlite: DatabaseSync,
  branchId: number,
  cashierUserId: number
): number {
  const open = sqlite
    .prepare(
      `SELECT id FROM cash_sessions
       WHERE branch_id = ? AND status = 'OPEN'
       ORDER BY id DESC LIMIT 1`
    )
    .get(branchId) as unknown as { id: number } | undefined;
  if (open) return open.id;

  const prev = sqlite
    .prepare(
      `SELECT actual_closing_cash FROM cash_sessions
       WHERE branch_id = ? AND status = 'CLOSED' AND actual_closing_cash IS NOT NULL
       ORDER BY id DESC LIMIT 1`
    )
    .get(branchId) as unknown as { actual_closing_cash: number } | undefined;

  const openingCash = prev ? Math.max(0, Number(prev.actual_closing_cash)) : 0;
  const ins = sqlite
    .prepare(
      `INSERT INTO cash_sessions (branch_id, cashier_user_id, opening_cash, status, notes)
       VALUES (?, ?, ?, 'OPEN', 'Auto-opened on first paid Scratch-to-Reveal transaction')`
    )
    .run(branchId, cashierUserId, openingCash);
  return Number(ins.lastInsertRowid);
}

function buildBatchProjectionFromDb(sqlite: DatabaseSync, batch: BatchRow, gameSet: GameSetRow) {
  const prizeRows = sqlite
    .prepare(
      `SELECT * FROM scratch_batch_prizes WHERE batch_id = ? ORDER BY pool_type ASC, sort_order ASC, id ASC`
    )
    .all(batch.id) as unknown as PrizeRow[];

  const prizes: ScratchPrizeInput[] = prizeRows.map((p) => ({
    id: p.id,
    productId: p.product_id,
    name: p.name,
    poolType: p.pool_type,
    unitCostCentavos: p.unit_cost_centavos,
    totalQuantity: p.total_quantity,
    remainingQuantity: p.remaining_quantity,
    weight: p.weight,
    availableStock: getBranchAvailableStock(sqlite, batch.branch_id, p.product_id),
  }));

  const candyInfo = getProductCostAndName(sqlite, gameSet.package3_loss_candy_product_id);
  const singleConsolInfo = getProductCostAndName(sqlite, gameSet.single_consolation_product_id);

  const projection = computeScratchFinancialProjection({
    totalCircles: batch.total_circles,
    singlePlayEnabled: gameSet.single_play_enabled === 1,
    singlePriceCentavos: gameSet.single_price_centavos,
    package3Enabled: gameSet.package3_enabled === 1,
    package3PriceCentavos: gameSet.package3_price_centavos,
    expectedPackage3SharePercent: batch.expected_package3_share_percent,
    package3LossCandyQty: gameSet.package3_loss_candy_qty,
    candyUnitCostCentavos: candyInfo?.unitCostCentavos ?? 0,
    candyAvailableStock: getBranchAvailableStock(
      sqlite,
      batch.branch_id,
      gameSet.package3_loss_candy_product_id
    ),
    singleConsolationEnabled: gameSet.single_consolation_enabled === 1,
    singleConsolationQty: gameSet.single_consolation_qty,
    singleConsolationUnitCostCentavos: singleConsolInfo?.unitCostCentavos ?? 0,
    singleConsolationAvailableStock: getBranchAvailableStock(
      sqlite,
      batch.branch_id,
      gameSet.single_consolation_product_id
    ),
    santaBonusEnabled: batch.santa_bonus_enabled === 1,
    santaTriggerCount: batch.santa_trigger_count,
    prizes,
    targetProfitPercent: gameSet.target_profit_percent,
    maxRewardBudgetPercent: gameSet.max_reward_budget_percent,
    estimatedOperatingExpensesCentavos: batch.estimated_operating_expenses_centavos,
    estimatedPaymentFeePercent: batch.estimated_payment_fee_percent,
    category: gameSet.category,
    legalVerified: gameSet.legal_verified === 1,
  });

  return { prizeRows, projection };
}

function serializeGameSet(sqlite: DatabaseSync, row: GameSetRow) {
  const candy = getProductCostAndName(sqlite, row.package3_loss_candy_product_id);
  const singleConsol = getProductCostAndName(sqlite, row.single_consolation_product_id);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category,
    branchId: row.branch_id,
    description: row.description,
    themeKey: row.theme_key,
    minAge: row.min_age,
    requiresAgeVerification: row.requires_age_verification === 1,
    legalVerified: row.legal_verified === 1,
    legalNotes: row.legal_notes,
    legalVerifiedAt: row.legal_verified_at,
    singlePlayEnabled: row.single_play_enabled === 1,
    singlePrice: fromCentavos(row.single_price_centavos),
    singlePriceCentavos: row.single_price_centavos,
    package3Enabled: row.package3_enabled === 1,
    package3Price: fromCentavos(row.package3_price_centavos),
    package3PriceCentavos: row.package3_price_centavos,
    package3LossCandyProductId: row.package3_loss_candy_product_id,
    package3LossCandyName: candy?.name ?? null,
    package3LossCandyUnitCost: candy ? fromCentavos(candy.unitCostCentavos) : 0,
    package3LossCandyQty: row.package3_loss_candy_qty,
    singleConsolationEnabled: row.single_consolation_enabled === 1,
    singleConsolationProductId: row.single_consolation_product_id,
    singleConsolationName: singleConsol?.name ?? null,
    singleConsolationUnitCost: singleConsol ? fromCentavos(singleConsol.unitCostCentavos) : 0,
    singleConsolationQty: row.single_consolation_qty,
    targetProfitPercent: row.target_profit_percent,
    maxRewardBudgetPercent: row.max_reward_budget_percent,
    revealThresholdPercent: row.reveal_threshold_percent,
    reservationTtlSeconds: row.reservation_ttl_seconds,
    campaignStartDate: row.campaign_start_date,
    campaignEndDate: row.campaign_end_date,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function serializePlay(sqlite: DatabaseSync, play: PlayRow) {
  const circles = sqlite
    .prepare(
      `SELECT * FROM scratch_circles WHERE play_id = ? ORDER BY circle_number ASC`
    )
    .all(play.id) as unknown as CircleRow[];

  const santaSpin = sqlite
    .prepare('SELECT * FROM scratch_santa_spins WHERE scratch_play_id = ?')
    .get(play.id) as unknown as SantaSpinRow | undefined;

  const isPaidOrLater = ['PAID', 'REVEALED', 'CLAIMED', 'REFUNDED'].includes(play.status);
  let selectedCircles: number[] = [];
  try {
    selectedCircles = JSON.parse(play.selected_circles_json);
  } catch {
    selectedCircles = [];
  }

  return {
    id: play.id,
    playCode: play.play_code,
    idempotencyKey: play.idempotency_key,
    batchId: play.batch_id,
    gameSetId: play.game_set_id,
    branchId: play.branch_id,
    category: play.category_snapshot,
    playMode: play.play_mode,
    status: play.status,
    customerLabel: play.customer_label,
    ageVerified: play.age_verified === 1,
    paymentId: play.payment_id,
    paymentMethod: play.payment_method,
    price: fromCentavos(play.price_centavos),
    priceCentavos: play.price_centavos,
    selectedCircles,
    configVersion: play.config_version_snapshot,
    // SECURITY: Never disclose assigned outcome until payment is confirmed!
    outcomeType: isPaidOrLater ? play.outcome_type : null,
    winningCircleNumber: isPaidOrLater ? play.winning_circle_number : null,
    rewardName: isPaidOrLater ? play.reward_name_snapshot : '',
    rewardQuantity: isPaidOrLater ? play.reward_quantity : 0,
    rewardUnitCost: isPaidOrLater ? fromCentavos(play.reward_unit_cost_centavos) : 0,
    rewardTotalCost: isPaidOrLater ? fromCentavos(play.reward_total_cost_centavos) : 0,
    rulesSnapshot: play.rules_snapshot,
    santaBonusStatus: isPaidOrLater ? play.santa_bonus_status : 'NONE',
    santaSpin: santaSpin
      ? {
          id: santaSpin.id,
          spinCode: santaSpin.spin_code,
          prizeId: santaSpin.prize_id,
          productId: santaSpin.product_id,
          prizeName: santaSpin.prize_name_snapshot,
          colorHex: santaSpin.color_hex,
          unitCost: fromCentavos(santaSpin.unit_cost_centavos),
          status: santaSpin.status,
          spunAt: santaSpin.spun_at,
          claimedAt: santaSpin.claimed_at,
        }
      : null,
    circles: circles.map((c) => ({
      circleNumber: c.circle_number,
      status: c.status,
      scratchProgress: c.scratch_progress,
      revealedAt: c.revealed_at,
      // Only expose display outcome after payment is confirmed
      displayOutcome: isPaidOrLater ? c.display_outcome : null,
      displayLabel: isPaidOrLater ? c.display_label : '',
    })),
    reservedUntil: play.reserved_until,
    paidAt: play.paid_at,
    revealedAt: play.revealed_at,
    claimedAt: play.claimed_at,
    createdAt: play.created_at,
  };
}

/**
 * Cryptographically fair random selection from weighted positive integers.
 */
function pickCryptoWeighted<T>(items: Array<{ item: T; weight: number }>): T {
  const scaled = items
    .map((entry) => ({
      item: entry.item,
      w: Math.max(1, Math.round(entry.weight * 1000)),
    }))
    .filter((entry) => entry.w > 0);
  const total = scaled.reduce((acc, e) => acc + e.w, 0);
  const roll = crypto.randomInt(0, total);
  let cursor = 0;
  for (const entry of scaled) {
    cursor += entry.w;
    if (roll < cursor) return entry.item;
  }
  return scaled[scaled.length - 1].item;
}

const createGameSetSchema = z.object({
  name: z.string().trim().min(2).max(120),
  category: z.enum(['YOUTH', 'ADULT']),
  branchId: z.number().int().positive().nullable().optional(),
  description: z.string().trim().max(500).optional(),
  themeKey: z.enum(['classic_gold', 'festive_santa', 'youth_arcade', 'emerald_vip']).optional(),
  minAge: z.number().int().min(0).max(120).optional(),
  requiresAgeVerification: z.boolean().optional(),
  legalVerified: z.boolean().optional(),
  legalNotes: z.string().trim().max(500).optional(),
  singlePlayEnabled: z.boolean().optional(),
  singlePrice: z.number().positive().max(10000).optional(),
  package3Enabled: z.boolean().optional(),
  package3Price: z.number().positive().max(50000).optional(),
  package3LossCandyProductId: z.number().int().positive().nullable().optional(),
  package3LossCandyQty: z.number().int().min(0).max(50).optional(),
  singleConsolationEnabled: z.boolean().optional(),
  singleConsolationProductId: z.number().int().positive().nullable().optional(),
  singleConsolationQty: z.number().int().min(0).max(50).optional(),
  targetProfitPercent: z.number().min(0).max(95).optional(),
  maxRewardBudgetPercent: z.number().min(1).max(100).optional(),
  revealThresholdPercent: z.number().int().min(20).max(95).optional(),
  reservationTtlSeconds: z.number().int().min(30).max(1800).optional(),
  campaignStartDate: z.string().trim().max(30).nullable().optional(),
  campaignEndDate: z.string().trim().max(30).nullable().optional(),
  isActive: z.boolean().optional(),
});

const prizeInputSchema = z.object({
  poolType: z.enum(['MAIN', 'SANTA_WHEEL']),
  productId: z.number().int().positive().nullable().optional(),
  name: z.string().trim().min(1).max(120),
  colorHex: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  unitCost: z.number().min(0).max(1000000).optional(),
  totalQuantity: z.number().int().min(1).max(1000),
  weight: z.number().positive().max(10000).optional(),
});

const createBatchSchema = z.object({
  gameSetId: z.number().int().positive(),
  branchId: z.number().int().positive(),
  name: z.string().trim().min(2).max(140),
  totalCircles: z.number().int().min(3).max(1000),
  expectedPackage3SharePercent: z.number().min(0).max(100).optional(),
  estimatedOperatingExpenses: z.number().min(0).max(10000000).optional(),
  estimatedPaymentFeePercent: z.number().min(0).max(25).optional(),
  santaBonusEnabled: z.boolean().optional(),
  santaTriggerCount: z.number().int().min(0).max(1000).optional(),
  publishedRulesText: z.string().trim().max(4000).optional(),
  prizes: z.array(prizeInputSchema).max(100).default([]),
});

const updateBatchSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  expectedPackage3SharePercent: z.number().min(0).max(100).optional(),
  estimatedOperatingExpenses: z.number().min(0).max(10000000).optional(),
  estimatedPaymentFeePercent: z.number().min(0).max(25).optional(),
  santaBonusEnabled: z.boolean().optional(),
  santaTriggerCount: z.number().int().min(0).max(1000).optional(),
  publishedRulesText: z.string().trim().max(4000).optional(),
  prizes: z.array(prizeInputSchema).max(100).optional(),
  reason: z.string().trim().max(400).optional(),
});

const transitionBatchSchema = z.object({
  targetStatus: z.enum(['DRAFT', 'REVIEW', 'APPROVED', 'ACTIVE', 'PAUSED', 'COMPLETED', 'ARCHIVED']),
  reason: z.string().trim().max(400).optional(),
});

const reserveCirclesSchema = z.object({
  playMode: z.enum(['SINGLE', 'PACKAGE_3']),
  selectedCircles: z.array(z.number().int().min(1).max(1000)).min(1).max(3),
  customerLabel: z.string().trim().max(120).optional(),
  ageVerified: z.boolean().optional(),
  paymentMethod: z.enum(['CASH', 'GCASH', 'OTHER']).optional(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

const confirmPaymentSchema = z.object({
  paymentMethod: z.enum(['CASH', 'GCASH', 'OTHER']).optional(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
  cashierPin: z.string().trim().min(4).max(8).optional(),
});

const revealCircleSchema = z.object({
  circleNumber: z.number().int().min(1).max(1000),
  progress: z.number().min(0).max(100),
  forceReveal: z.boolean().optional(),
});

const simulateSchema = z.object({
  branchId: z.number().int().positive(),
  totalCircles: z.number().int().min(3).max(1000),
  package3Enabled: z.boolean().default(true),
  package3Price: z.number().positive().default(5),
  singlePlayEnabled: z.boolean().default(true),
  singlePrice: z.number().positive().default(1),
  expectedPackage3SharePercent: z.number().min(0).max(100).default(70),
  maxRewardBudgetPercent: z.number().min(1).max(100).default(60),
  candyProductId: z.number().int().positive().nullable().optional(),
  candyUnitCost: z.number().min(0).optional(),
  package3LossCandyQty: z.number().int().min(0).max(50).default(3),
  singleConsolationEnabled: z.boolean().default(false),
  singleConsolationProductId: z.number().int().positive().nullable().optional(),
  singleConsolationUnitCost: z.number().min(0).optional(),
  singleConsolationQty: z.number().int().min(0).max(50).default(1),
  santaBonusEnabled: z.boolean().default(false),
  santaTriggerCount: z.number().int().min(0).max(1000).default(0),
  avgSantaPrizeCost: z.number().min(0).default(0),
  candidateProductIds: z.array(z.number().int().positive()).optional(),
});

export function registerScratchEngineRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);
  const playRateLimit = createRateLimiter(120, 60_000);

  // ---------------------------------------------------------------------------
  // GAME SETS (YOUTH & ADULT — SHARED ENGINE, INDEPENDENT CONFIGS)
  // ---------------------------------------------------------------------------
  app.get('/api/scratch/game-sets', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const category =
        req.query.category === 'YOUTH' || req.query.category === 'ADULT'
          ? req.query.category
          : null;
      const requestedBranchId = req.query.branchId ? Number(req.query.branchId) : null;

      let rows: GameSetRow[];
      if (user.role === 'OWNER') {
        rows = sqlite
          .prepare(
            `SELECT * FROM scratch_game_sets
             WHERE (? IS NULL OR category = ?)
               AND (? IS NULL OR branch_id IS NULL OR branch_id = ?)
             ORDER BY category ASC, id DESC`
          )
          .all(category, category, requestedBranchId, requestedBranchId) as unknown as GameSetRow[];
      } else {
        const branchIds = user.branchIds;
        if (requestedBranchId) assertBranchAccess(user, requestedBranchId);
        const allRows = sqlite
          .prepare(
            `SELECT * FROM scratch_game_sets
             WHERE (? IS NULL OR category = ?)
             ORDER BY category ASC, id DESC`
          )
          .all(category, category) as unknown as GameSetRow[];
        rows = allRows.filter(
          (r) =>
            r.branch_id === null ||
            (requestedBranchId ? r.branch_id === requestedBranchId : branchIds.includes(r.branch_id))
        );
      }

      res.json({ gameSets: rows.map((r) => serializeGameSet(sqlite, r)) });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post(
    '/api/scratch/game-sets',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const parsed = createGameSetSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid game set.' });
        }
        const d = parsed.data;
        const user = req.authUser!;
        // Legal safety: YOUTH game sets default to legal_verified = 0 and is_active = 0 unless explicitly verified
        const legalVerified = d.category === 'YOUTH' ? Boolean(d.legalVerified) : d.legalVerified ?? true;
        const isActive = d.category === 'YOUTH' && !legalVerified ? false : Boolean(d.isActive ?? false);
        const minAge = d.minAge ?? (d.category === 'ADULT' ? 18 : 7);
        const code = `GS-${d.category === 'YOUTH' ? 'YTH' : 'ADL'}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

        const ins = sqlite
          .prepare(
            `INSERT INTO scratch_game_sets (
               code, name, category, branch_id, description, theme_key,
               min_age, requires_age_verification, legal_verified, legal_notes,
               legal_verified_by_user_id, legal_verified_at,
               single_play_enabled, single_price_centavos,
               package3_enabled, package3_price_centavos,
               package3_loss_candy_product_id, package3_loss_candy_qty,
               single_consolation_enabled, single_consolation_product_id, single_consolation_qty,
               target_profit_percent, max_reward_budget_percent,
               reveal_threshold_percent, reservation_ttl_seconds,
               campaign_start_date, campaign_end_date, is_active, created_by_user_id
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            code,
            d.name,
            d.category,
            d.branchId ?? null,
            d.description ?? '',
            d.themeKey ?? (d.category === 'YOUTH' ? 'youth_arcade' : 'classic_gold'),
            minAge,
            d.requiresAgeVerification === false ? 0 : 1,
            legalVerified ? 1 : 0,
            d.legalNotes ?? '',
            legalVerified ? user.id : null,
            legalVerified ? new Date().toISOString() : null,
            d.singlePlayEnabled === false ? 0 : 1,
            toCentavos(d.singlePrice ?? 1),
            d.package3Enabled === false ? 0 : 1,
            toCentavos(d.package3Price ?? 5),
            d.package3LossCandyProductId ?? null,
            d.package3LossCandyQty ?? 3,
            d.singleConsolationEnabled ? 1 : 0,
            d.singleConsolationProductId ?? null,
            d.singleConsolationQty ?? 1,
            d.targetProfitPercent ?? 40,
            d.maxRewardBudgetPercent ?? 60,
            d.revealThresholdPercent ?? 55,
            d.reservationTtlSeconds ?? 180,
            d.campaignStartDate ?? null,
            d.campaignEndDate ?? null,
            isActive ? 1 : 0,
            user.id
          );

        const created = sqlite
          .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
          .get(Number(ins.lastInsertRowid)) as unknown as GameSetRow;

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: created.branch_id,
          action: 'SCRATCH_GAME_SET_CREATED',
          entityType: 'SCRATCH_GAME_SET',
          entityId: created.id,
          details: `Created ${created.category} game set "${created.name}" (${created.code}), legalVerified=${created.legal_verified === 1}.`,
        });
        broadcastAppEvent(['games'], '/api/scratch/game-sets');
        res.status(201).json({ gameSet: serializeGameSet(sqlite, created) });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  app.patch(
    '/api/scratch/game-sets/:id',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const existing = sqlite
          .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
          .get(id) as unknown as GameSetRow | undefined;
        if (!existing) return res.status(404).json({ error: 'Game set not found.' });

        const parsed = createGameSetSchema.partial().safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update.' });
        }
        const d = parsed.data;
        const user = req.authUser!;
        const nextCategory = d.category ?? existing.category;
        const nextLegalVerified =
          d.legalVerified !== undefined ? (d.legalVerified ? 1 : 0) : existing.legal_verified;
        let nextIsActive = d.isActive !== undefined ? (d.isActive ? 1 : 0) : existing.is_active;

        if (nextCategory === 'YOUTH' && nextLegalVerified === 0 && nextIsActive === 1) {
          return res.status(400).json({
            error:
              'Youth Game Set cannot be activated until legal/permit & age-eligibility verification is confirmed.',
          });
        }

        sqlite
          .prepare(
            `UPDATE scratch_game_sets
             SET name = ?,
                 category = ?,
                 branch_id = ?,
                 description = ?,
                 theme_key = ?,
                 min_age = ?,
                 requires_age_verification = ?,
                 legal_verified = ?,
                 legal_notes = ?,
                 legal_verified_by_user_id = ?,
                 legal_verified_at = ?,
                 single_play_enabled = ?,
                 single_price_centavos = ?,
                 package3_enabled = ?,
                 package3_price_centavos = ?,
                 package3_loss_candy_product_id = ?,
                 package3_loss_candy_qty = ?,
                 single_consolation_enabled = ?,
                 single_consolation_product_id = ?,
                 single_consolation_qty = ?,
                 target_profit_percent = ?,
                 max_reward_budget_percent = ?,
                 reveal_threshold_percent = ?,
                 reservation_ttl_seconds = ?,
                 campaign_start_date = ?,
                 campaign_end_date = ?,
                 is_active = ?,
                 updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(
            d.name ?? existing.name,
            nextCategory,
            d.branchId !== undefined ? d.branchId : existing.branch_id,
            d.description ?? existing.description,
            d.themeKey ?? existing.theme_key,
            d.minAge ?? existing.min_age,
            d.requiresAgeVerification !== undefined
              ? d.requiresAgeVerification
                ? 1
                : 0
              : existing.requires_age_verification,
            nextLegalVerified,
            d.legalNotes ?? existing.legal_notes,
            d.legalVerified === true ? user.id : existing.legal_verified_by_user_id,
            d.legalVerified === true ? new Date().toISOString() : existing.legal_verified_at,
            d.singlePlayEnabled !== undefined
              ? d.singlePlayEnabled
                ? 1
                : 0
              : existing.single_play_enabled,
            d.singlePrice !== undefined ? toCentavos(d.singlePrice) : existing.single_price_centavos,
            d.package3Enabled !== undefined
              ? d.package3Enabled
                ? 1
                : 0
              : existing.package3_enabled,
            d.package3Price !== undefined
              ? toCentavos(d.package3Price)
              : existing.package3_price_centavos,
            d.package3LossCandyProductId !== undefined
              ? d.package3LossCandyProductId
              : existing.package3_loss_candy_product_id,
            d.package3LossCandyQty ?? existing.package3_loss_candy_qty,
            d.singleConsolationEnabled !== undefined
              ? d.singleConsolationEnabled
                ? 1
                : 0
              : existing.single_consolation_enabled,
            d.singleConsolationProductId !== undefined
              ? d.singleConsolationProductId
              : existing.single_consolation_product_id,
            d.singleConsolationQty ?? existing.single_consolation_qty,
            d.targetProfitPercent ?? existing.target_profit_percent,
            d.maxRewardBudgetPercent ?? existing.max_reward_budget_percent,
            d.revealThresholdPercent ?? existing.reveal_threshold_percent,
            d.reservationTtlSeconds ?? existing.reservation_ttl_seconds,
            d.campaignStartDate !== undefined ? d.campaignStartDate : existing.campaign_start_date,
            d.campaignEndDate !== undefined ? d.campaignEndDate : existing.campaign_end_date,
            nextIsActive,
            id
          );

        const updated = sqlite
          .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
          .get(id) as unknown as GameSetRow;

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: updated.branch_id,
          action: 'SCRATCH_GAME_SET_UPDATED',
          entityType: 'SCRATCH_GAME_SET',
          entityId: updated.id,
          details: `Updated game set "${updated.name}" (legalVerified=${updated.legal_verified === 1}, isActive=${updated.is_active === 1}).`,
        });
        broadcastAppEvent(['games'], `/api/scratch/game-sets/${id}`);
        res.json({ gameSet: serializeGameSet(sqlite, updated) });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  // ---------------------------------------------------------------------------
  // DETERMINISTIC PRIZE DISTRIBUTION SIMULATOR
  // ---------------------------------------------------------------------------
  app.post(
    '/api/scratch/simulate',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const parsed = simulateSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input.' });
        }
        const d = parsed.data;
        assertBranchAccess(req.authUser!, d.branchId);

        const invRows = sqlite
          .prepare(
            `SELECT p.id AS product_id, p.name, p.unit_cost,
                    MAX(0, i.quantity - COALESCE(i.reserved_quantity, 0)) AS available_stock
             FROM inventory i
             JOIN products p ON p.id = i.product_id
             WHERE i.location_type = 'BRANCH' AND i.location_id = ?
               AND (i.quantity - COALESCE(i.reserved_quantity, 0)) > 0
             ORDER BY p.unit_cost ASC`
          )
          .all(d.branchId) as unknown as Array<{
          product_id: number;
          name: string;
          unit_cost: number;
          available_stock: number;
        }>;

        const filterIds = d.candidateProductIds?.length ? new Set(d.candidateProductIds) : null;
        const excludeIds = new Set<number>();
        if (d.candyProductId) excludeIds.add(d.candyProductId);
        if (d.singleConsolationProductId) excludeIds.add(d.singleConsolationProductId);

        const candidates = invRows
          .filter((r) => (filterIds ? filterIds.has(r.product_id) : !excludeIds.has(r.product_id)))
          .map((r) => ({
            productId: r.product_id,
            name: r.name,
            unitCost: Number(r.unit_cost || 0),
            availableStock: Number(r.available_stock || 0),
          }));

        const candyDb = getProductCostAndName(sqlite, d.candyProductId ?? null);
        const consolDb = getProductCostAndName(sqlite, d.singleConsolationProductId ?? null);

        const recommendation = recommendScratchDistribution({
          totalCircles: d.totalCircles,
          package3Enabled: d.package3Enabled,
          package3Price: d.package3Price,
          singlePlayEnabled: d.singlePlayEnabled,
          singlePrice: d.singlePrice,
          expectedPackage3SharePercent: d.expectedPackage3SharePercent,
          maxRewardBudgetPercent: d.maxRewardBudgetPercent,
          candyUnitCost:
            d.candyUnitCost !== undefined
              ? d.candyUnitCost
              : candyDb
                ? fromCentavos(candyDb.unitCostCentavos)
                : 0,
          package3LossCandyQty: d.package3LossCandyQty,
          singleConsolationEnabled: d.singleConsolationEnabled,
          singleConsolationUnitCost:
            d.singleConsolationUnitCost !== undefined
              ? d.singleConsolationUnitCost
              : consolDb
                ? fromCentavos(consolDb.unitCostCentavos)
                : 0,
          singleConsolationQty: d.singleConsolationQty,
          santaBonusEnabled: d.santaBonusEnabled,
          santaTriggerCount: d.santaTriggerCount,
          avgSantaPrizeCost: d.avgSantaPrizeCost,
          candidates,
        });

        res.json({ recommendation });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  // ---------------------------------------------------------------------------
  // SCRATCH BATCHES (UP TO 1,000 CIRCLES + LIFECYCLE + AUDIT)
  // ---------------------------------------------------------------------------
  app.get('/api/scratch/batches', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      expireStaleScratchReservations(sqlite);
      const user = req.authUser!;
      const branchId = req.query.branchId ? Number(req.query.branchId) : null;
      const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : null;
      const category =
        req.query.category === 'YOUTH' || req.query.category === 'ADULT'
          ? req.query.category
          : null;

      if (branchId) assertBranchAccess(user, branchId);

      const rawRows = sqlite
        .prepare(
          `SELECT b.*, gs.name AS game_set_name, gs.category AS game_set_category,
                  gs.single_play_enabled, gs.single_price_centavos,
                  gs.package3_enabled, gs.package3_price_centavos,
                  gs.package3_loss_candy_qty, gs.single_consolation_enabled,
                  gs.legal_verified, gs.reveal_threshold_percent, gs.theme_key,
                  br.name AS branch_name, br.code AS branch_code
           FROM scratch_batches b
           JOIN scratch_game_sets gs ON gs.id = b.game_set_id
           JOIN branches br ON br.id = b.branch_id
           WHERE (? IS NULL OR b.branch_id = ?)
             AND (? IS NULL OR b.status = ?)
             AND (? IS NULL OR gs.category = ?)
           ORDER BY b.id DESC`
        )
        .all(branchId, branchId, status, status, category, category) as unknown as Array<
        BatchRow & {
          game_set_name: string;
          game_set_category: ScratchCategory;
          single_play_enabled: number;
          single_price_centavos: number;
          package3_enabled: number;
          package3_price_centavos: number;
          package3_loss_candy_qty: number;
          single_consolation_enabled: number;
          legal_verified: number;
          reveal_threshold_percent: number;
          theme_key: string;
          branch_name: string;
          branch_code: string;
        }
      >;

      const scoped =
        user.role === 'OWNER'
          ? rawRows
          : rawRows.filter((r) => user.branchIds.includes(r.branch_id));

      const batches = scoped.map((b) => {
        const counts = sqlite
          .prepare(
            `SELECT
               SUM(CASE WHEN status = 'AVAILABLE' THEN 1 ELSE 0 END) AS available,
               SUM(CASE WHEN status = 'RESERVED' THEN 1 ELSE 0 END) AS reserved,
               SUM(CASE WHEN status = 'SOLD' THEN 1 ELSE 0 END) AS sold,
               SUM(CASE WHEN status = 'REVEALED' THEN 1 ELSE 0 END) AS revealed
             FROM scratch_circles WHERE batch_id = ?`
          )
          .get(b.id) as unknown as {
          available: number;
          reserved: number;
          sold: number;
          revealed: number;
        };

        const sales = sqlite
          .prepare(
            `SELECT
               COUNT(*) AS total_plays,
               COALESCE(SUM(price_centavos), 0) AS gross_sales_centavos,
               COALESCE(SUM(reward_total_cost_centavos), 0) AS reward_cost_centavos
             FROM scratch_plays
             WHERE batch_id = ? AND status IN ('PAID', 'REVEALED', 'CLAIMED')`
          )
          .get(b.id) as unknown as {
          total_plays: number;
          gross_sales_centavos: number;
          reward_cost_centavos: number;
        };

        return {
          id: b.id,
          batchCode: b.batch_code,
          name: b.name,
          gameSetId: b.game_set_id,
          gameSetName: b.game_set_name,
          category: b.game_set_category,
          themeKey: b.theme_key,
          legalVerified: b.legal_verified === 1,
          branchId: b.branch_id,
          branchName: b.branch_name,
          branchCode: b.branch_code,
          configVersion: b.config_version,
          totalCircles: b.total_circles,
          status: b.status,
          assignmentMode: b.assignment_mode,
          singlePlayEnabled: b.single_play_enabled === 1,
          singlePrice: fromCentavos(b.single_price_centavos),
          package3Enabled: b.package3_enabled === 1,
          package3Price: fromCentavos(b.package3_price_centavos),
          package3LossCandyQty: b.package3_loss_candy_qty,
          singleConsolationEnabled: b.single_consolation_enabled === 1,
          revealThresholdPercent: b.reveal_threshold_percent,
          santaBonusEnabled: b.santa_bonus_enabled === 1,
          santaTriggerCount: b.santa_trigger_count,
          expectedPackage3SharePercent: b.expected_package3_share_percent,
          estimatedOperatingExpenses: fromCentavos(b.estimated_operating_expenses_centavos),
          estimatedPaymentFeePercent: b.estimated_payment_fee_percent,
          counts: {
            available: Number(counts?.available ?? 0),
            reserved: Number(counts?.reserved ?? 0),
            sold: Number(counts?.sold ?? 0),
            revealed: Number(counts?.revealed ?? 0),
          },
          actualSales: {
            totalPlays: Number(sales?.total_plays ?? 0),
            grossSales: fromCentavos(Number(sales?.gross_sales_centavos ?? 0)),
            rewardCost: fromCentavos(Number(sales?.reward_cost_centavos ?? 0)),
          },
          approvedAt: b.approved_at,
          activatedAt: b.activated_at,
          completedAt: b.completed_at,
          createdAt: b.created_at,
        };
      });

      res.json({ batches });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.post(
    '/api/scratch/batches',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const parsed = createBatchSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid batch.' });
        }
        const d = parsed.data;
        const user = req.authUser!;

        const gameSet = sqlite
          .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
          .get(d.gameSetId) as unknown as GameSetRow | undefined;
        if (!gameSet) return res.status(404).json({ error: 'Game set not found.' });

        const branch = sqlite
          .prepare('SELECT id, code FROM branches WHERE id = ?')
          .get(d.branchId) as unknown as { id: number; code: string } | undefined;
        if (!branch) return res.status(404).json({ error: 'Branch not found.' });

        const batchCode = `SB-${branch.code}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const defaultRules =
          d.publishedRulesText ||
          `Package-Based Result Assignment: Selecting 3 circles (₱${fromCentavos(gameSet.package3_price_centavos).toFixed(2)}) assigns ONE outcome to the package (max 1 winning prize per package; all losing 3-circle packages receive exactly ${gameSet.package3_loss_candy_qty} candies). Single-circle play (₱${fromCentavos(gameSet.single_price_centavos).toFixed(2)}) assigns 1 outcome per circle.`;

        let batchId = 0;
        runInTransaction(sqlite, () => {
          const ins = sqlite
            .prepare(
              `INSERT INTO scratch_batches (
                 game_set_id, branch_id, batch_code, name, config_version, total_circles,
                 status, assignment_mode, expected_package3_share_percent,
                 estimated_operating_expenses_centavos, estimated_payment_fee_percent,
                 santa_bonus_enabled, santa_trigger_count, published_rules_text, created_by_user_id
               ) VALUES (?, ?, ?, ?, 1, ?, 'DRAFT', 'PACKAGE_BASED', ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              d.gameSetId,
              d.branchId,
              batchCode,
              d.name,
              d.totalCircles,
              d.expectedPackage3SharePercent ?? 70,
              toCentavos(d.estimatedOperatingExpenses ?? 0),
              d.estimatedPaymentFeePercent ?? 0,
              d.santaBonusEnabled ? 1 : 0,
              d.santaTriggerCount ?? 0,
              defaultRules,
              user.id
            );
          batchId = Number(ins.lastInsertRowid);

          // Insert prize pool snapshots using actual inventory acquisition cost when linked to a product
          const prizeStmt = sqlite.prepare(
            `INSERT INTO scratch_batch_prizes (
               batch_id, pool_type, product_id, name, color_hex,
               unit_cost_centavos, total_quantity, remaining_quantity, weight, sort_order
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          d.prizes.forEach((p, idx) => {
            const prod = getProductCostAndName(sqlite, p.productId ?? null);
            const costC =
              prod && p.unitCost === undefined ? prod.unitCostCentavos : toCentavos(p.unitCost ?? 0);
            prizeStmt.run(
              batchId,
              p.poolType,
              p.productId ?? null,
              p.name,
              p.colorHex ?? (p.poolType === 'SANTA_WHEEL' ? '#DC2626' : '#0D9488'),
              costC,
              p.totalQuantity,
              p.totalQuantity,
              p.weight ?? 1,
              idx
            );
          });

          // Generate 1..totalCircles visual board slots atomically (up to 1,000 circles)
          const circleStmt = sqlite.prepare(
            `INSERT INTO scratch_circles (batch_id, circle_number, status) VALUES (?, ?, 'AVAILABLE')`
          );
          for (let n = 1; n <= d.totalCircles; n += 1) {
            circleStmt.run(batchId, n);
          }
        });

        const batch = sqlite
          .prepare('SELECT * FROM scratch_batches WHERE id = ?')
          .get(batchId) as unknown as BatchRow;
        const { projection } = buildBatchProjectionFromDb(sqlite, batch, gameSet);

        sqlite
          .prepare(
            `UPDATE scratch_batches SET projection_json = ?, probabilities_json = ? WHERE id = ?`
          )
          .run(JSON.stringify(projection), JSON.stringify(projection.probabilities), batchId);

        sqlite
          .prepare(
            `INSERT INTO scratch_batch_audit (batch_id, actor_user_id, action, to_status, reason, after_json)
             VALUES (?, ?, 'BATCH_CREATED', 'DRAFT', 'Initial draft created', ?)`
          )
          .run(batchId, user.id, JSON.stringify({ totalCircles: d.totalCircles, prizes: d.prizes.length }));

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: d.branchId,
          action: 'SCRATCH_BATCH_CREATED',
          entityType: 'SCRATCH_BATCH',
          entityId: batchId,
          details: `Created Scratch batch "${d.name}" (${batchCode}) with ${d.totalCircles} circles.`,
        });
        broadcastAppEvent(['games'], '/api/scratch/batches');
        res.status(201).json({ batchId, batchCode, projection });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  app.get('/api/scratch/batches/:id', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      expireStaleScratchReservations(sqlite);
      const id = Number(req.params.id);
      const batch = sqlite
        .prepare('SELECT * FROM scratch_batches WHERE id = ?')
        .get(id) as unknown as BatchRow | undefined;
      if (!batch) return res.status(404).json({ error: 'Scratch batch not found.' });
      assertBranchAccess(req.authUser!, batch.branch_id);

      const gameSet = sqlite
        .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
        .get(batch.game_set_id) as unknown as GameSetRow;

      const { prizeRows, projection } = buildBatchProjectionFromDb(sqlite, batch, gameSet);

      // Pagination for circle board (default 100 per page for snappy rendering of 1,000 circles)
      const page = Math.max(1, Number(req.query.page || 1));
      const pageSize = Math.max(10, Math.min(1000, Number(req.query.pageSize || 100)));
      const offset = (page - 1) * pageSize;

      const circles = sqlite
        .prepare(
          `SELECT circle_number, status, play_id, reserved_until, scratch_progress, revealed_at
           FROM scratch_circles
           WHERE batch_id = ?
           ORDER BY circle_number ASC
           LIMIT ? OFFSET ?`
        )
        .all(id, pageSize, offset) as unknown as Array<{
        circle_number: number;
        status: string;
        play_id: number | null;
        reserved_until: string | null;
        scratch_progress: number;
        revealed_at: string | null;
      }>;

      const counts = sqlite
        .prepare(
          `SELECT
             SUM(CASE WHEN status = 'AVAILABLE' THEN 1 ELSE 0 END) AS available,
             SUM(CASE WHEN status = 'RESERVED' THEN 1 ELSE 0 END) AS reserved,
             SUM(CASE WHEN status = 'SOLD' THEN 1 ELSE 0 END) AS sold,
             SUM(CASE WHEN status = 'REVEALED' THEN 1 ELSE 0 END) AS revealed
           FROM scratch_circles WHERE batch_id = ?`
        )
        .get(id) as unknown as {
        available: number;
        reserved: number;
        sold: number;
        revealed: number;
      };

      const auditTrail = sqlite
        .prepare(
          `SELECT a.id, a.action, a.from_status, a.to_status, a.reason, a.created_at,
                  u.full_name AS actor_name
           FROM scratch_batch_audit a
           LEFT JOIN users u ON u.id = a.actor_user_id
           WHERE a.batch_id = ?
           ORDER BY a.id DESC LIMIT 30`
        )
        .all(id);

      res.json({
        batch: {
          id: batch.id,
          batchCode: batch.batch_code,
          name: batch.name,
          gameSetId: batch.game_set_id,
          branchId: batch.branch_id,
          configVersion: batch.config_version,
          totalCircles: batch.total_circles,
          status: batch.status,
          assignmentMode: batch.assignment_mode,
          expectedPackage3SharePercent: batch.expected_package3_share_percent,
          estimatedOperatingExpenses: fromCentavos(batch.estimated_operating_expenses_centavos),
          estimatedPaymentFeePercent: batch.estimated_payment_fee_percent,
          santaBonusEnabled: batch.santa_bonus_enabled === 1,
          santaTriggerCount: batch.santa_trigger_count,
          publishedRulesText: batch.published_rules_text,
          approvedAt: batch.approved_at,
          activatedAt: batch.activated_at,
          completedAt: batch.completed_at,
          archivedAt: batch.archived_at,
          counts: {
            available: Number(counts?.available ?? 0),
            reserved: Number(counts?.reserved ?? 0),
            sold: Number(counts?.sold ?? 0),
            revealed: Number(counts?.revealed ?? 0),
          },
        },
        gameSet: serializeGameSet(sqlite, gameSet),
        prizes: prizeRows.map((p) => ({
          id: p.id,
          poolType: p.pool_type,
          productId: p.product_id,
          name: p.name,
          colorHex: p.color_hex,
          imageUrl: p.image_url || '',
          unitCost: fromCentavos(p.unit_cost_centavos),
          unitCostCentavos: p.unit_cost_centavos,
          totalQuantity: p.total_quantity,
          remainingQuantity: p.remaining_quantity,
          weight: p.weight,
          availableStock: getBranchAvailableStock(sqlite, batch.branch_id, p.product_id),
        })),
        projection,
        pagination: {
          page,
          pageSize,
          totalCircles: batch.total_circles,
          totalPages: Math.ceil(batch.total_circles / pageSize),
        },
        // SECURITY: Unpurchased circles only expose status/number — NEVER outcome!
        circles: circles.map((c) => ({
          circleNumber: c.circle_number,
          status: c.status,
          playId: c.play_id,
          reservedUntil: c.reserved_until,
          scratchProgress: c.scratch_progress,
          revealedAt: c.revealed_at,
        })),
        auditTrail,
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Update batch (STRICTLY locked to DRAFT or REVIEW — cannot secretly alter ACTIVE/APPROVED odds!)
  app.patch(
    '/api/scratch/batches/:id',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const batch = sqlite
          .prepare('SELECT * FROM scratch_batches WHERE id = ?')
          .get(id) as unknown as BatchRow | undefined;
        if (!batch) return res.status(404).json({ error: 'Batch not found.' });

        if (!['DRAFT', 'REVIEW'].includes(batch.status)) {
          return res.status(409).json({
            error: `Cannot edit outcome distribution while batch is ${batch.status}. Published probabilities are locked once approved/activated.`,
          });
        }

        const parsed = updateBatchSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update.' });
        }
        const d = parsed.data;
        const user = req.authUser!;
        const gameSet = sqlite
          .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
          .get(batch.game_set_id) as unknown as GameSetRow;

        runInTransaction(sqlite, () => {
          sqlite
            .prepare(
              `UPDATE scratch_batches
               SET name = ?,
                   config_version = config_version + 1,
                   expected_package3_share_percent = ?,
                   estimated_operating_expenses_centavos = ?,
                   estimated_payment_fee_percent = ?,
                   santa_bonus_enabled = ?,
                   santa_trigger_count = ?,
                   published_rules_text = ?,
                   updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(
              d.name ?? batch.name,
              d.expectedPackage3SharePercent ?? batch.expected_package3_share_percent,
              d.estimatedOperatingExpenses !== undefined
                ? toCentavos(d.estimatedOperatingExpenses)
                : batch.estimated_operating_expenses_centavos,
              d.estimatedPaymentFeePercent ?? batch.estimated_payment_fee_percent,
              d.santaBonusEnabled !== undefined
                ? d.santaBonusEnabled
                  ? 1
                  : 0
                : batch.santa_bonus_enabled,
              d.santaTriggerCount ?? batch.santa_trigger_count,
              d.publishedRulesText ?? batch.published_rules_text,
              id
            );

          if (d.prizes) {
            sqlite.prepare('DELETE FROM scratch_batch_prizes WHERE batch_id = ?').run(id);
            const prizeStmt = sqlite.prepare(
              `INSERT INTO scratch_batch_prizes (
                 batch_id, pool_type, product_id, name, color_hex,
                 unit_cost_centavos, total_quantity, remaining_quantity, weight, sort_order
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            );
            d.prizes.forEach((p, idx) => {
              const prod = getProductCostAndName(sqlite, p.productId ?? null);
              const costC =
                prod && p.unitCost === undefined ? prod.unitCostCentavos : toCentavos(p.unitCost ?? 0);
              prizeStmt.run(
                id,
                p.poolType,
                p.productId ?? null,
                p.name,
                p.colorHex ?? (p.poolType === 'SANTA_WHEEL' ? '#DC2626' : '#0D9488'),
                costC,
                p.totalQuantity,
                p.totalQuantity,
                p.weight ?? 1,
                idx
              );
            });
          }
        });

        const updated = sqlite
          .prepare('SELECT * FROM scratch_batches WHERE id = ?')
          .get(id) as unknown as BatchRow;
        const { projection } = buildBatchProjectionFromDb(sqlite, updated, gameSet);

        sqlite
          .prepare(
            'UPDATE scratch_batches SET projection_json = ?, probabilities_json = ? WHERE id = ?'
          )
          .run(JSON.stringify(projection), JSON.stringify(projection.probabilities), id);

        sqlite
          .prepare(
            `INSERT INTO scratch_batch_audit (batch_id, actor_user_id, action, from_status, to_status, reason, before_json, after_json)
             VALUES (?, ?, 'BATCH_UPDATED', ?, ?, ?, ?, ?)`
          )
          .run(
            id,
            user.id,
            batch.status,
            updated.status,
            d.reason || 'Draft configuration updated',
            JSON.stringify({ version: batch.config_version, name: batch.name }),
            JSON.stringify({ version: updated.config_version, name: updated.name })
          );

        broadcastAppEvent(['games'], `/api/scratch/batches/${id}`);
        res.json({ ok: true, configVersion: updated.config_version, projection });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  // Lifecycle transition with AUTOMATIC FINANCIAL & LEGAL ACTIVATION PROTECTION
  app.post(
    '/api/scratch/batches/:id/transition',
    requireAuth,
    requireRole('OWNER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const id = Number(req.params.id);
        const batch = sqlite
          .prepare('SELECT * FROM scratch_batches WHERE id = ?')
          .get(id) as unknown as BatchRow | undefined;
        if (!batch) return res.status(404).json({ error: 'Batch not found.' });

        const parsed = transitionBatchSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid transition.' });
        }
        const { targetStatus, reason } = parsed.data;
        const user = req.authUser!;

        if (!canTransitionBatchStatus(batch.status, targetStatus)) {
          return res.status(400).json({
            error: `Invalid lifecycle transition: ${batch.status} → ${targetStatus}.`,
          });
        }

        const gameSet = sqlite
          .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
          .get(batch.game_set_id) as unknown as GameSetRow;
        const { projection } = buildBatchProjectionFromDb(sqlite, batch, gameSet);

        // Enforce financial, stock, and Youth legal activation protection on APPROVED & ACTIVE
        if ((targetStatus === 'APPROVED' || targetStatus === 'ACTIVE') && !projection.canActivate) {
          const blockers = projection.activationChecks
            .filter((c) => c.severity === 'BLOCKER' && !c.passed)
            .map((c) => c.message);
          sqlite
            .prepare(
              `INSERT INTO scratch_batch_audit (batch_id, actor_user_id, action, from_status, to_status, reason, after_json)
               VALUES (?, ?, 'ACTIVATION_BLOCKED', ?, ?, ?, ?)`
            )
            .run(id, user.id, batch.status, targetStatus, blockers.join(' | '), JSON.stringify(projection.recommendations));

          return res.status(422).json({
            error: `Activation blocked by financial/inventory/legal controls: ${blockers[0]}`,
            blockers,
            recommendations: projection.recommendations,
            projection,
          });
        }

        // Enforce Engine 3 Capital Protection liquidity/solvency check before going ACTIVE
        if (targetStatus === 'ACTIVE') {
          const capReport = buildCapitalProtectionReportForScope(sqlite, {
            branchId: batch.branch_id,
            allowedBranches: [batch.branch_id],
          });
          if (!capReport.canActivateNewBatch) {
            const capBlockers = capReport.activationBlockReasons;
            sqlite
              .prepare(
                `INSERT INTO scratch_batch_audit (batch_id, actor_user_id, action, from_status, to_status, reason, after_json)
                 VALUES (?, ?, 'CAPITAL_ACTIVATION_BLOCKED', ?, ?, ?, ?)`
              )
              .run(
                id,
                user.id,
                batch.status,
                targetStatus,
                capBlockers.join(' | '),
                JSON.stringify(capReport.alerts)
              );
            sqlite
              .prepare(
                `INSERT INTO notifications (branch_id, severity, category, dedup_key, title, message)
                 VALUES (?, 'CRITICAL', 'CAPITAL_PROTECTION', ?, 'Unsafe Batch Activation Blocked', ?)`
              )
              .run(
                batch.branch_id,
                `cap-block-batch-${id}`,
                `Batch ${batch.batch_code} activation was blocked: ${capBlockers[0]}`
              );
            return res.status(422).json({
              error: `Activation blocked by Capital Protection Engine: ${capBlockers[0]}`,
              blockers: capBlockers,
              capitalProtection: capReport,
              projection,
            });
          }
        }

        const nowIso = new Date().toISOString();
        sqlite
          .prepare(
            `UPDATE scratch_batches
             SET status = ?,
                 projection_json = ?,
                 probabilities_json = ?,
                 approved_by_user_id = CASE WHEN ? = 'APPROVED' THEN ? ELSE approved_by_user_id END,
                 approved_at = CASE WHEN ? = 'APPROVED' THEN ? ELSE approved_at END,
                 activated_at = CASE WHEN ? = 'ACTIVE' AND activated_at IS NULL THEN ? ELSE activated_at END,
                 completed_at = CASE WHEN ? = 'COMPLETED' THEN ? ELSE completed_at END,
                 archived_at = CASE WHEN ? = 'ARCHIVED' THEN ? ELSE archived_at END,
                 updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(
            targetStatus,
            JSON.stringify(projection),
            JSON.stringify(projection.probabilities),
            targetStatus,
            user.id,
            targetStatus,
            nowIso,
            targetStatus,
            nowIso,
            targetStatus,
            nowIso,
            targetStatus,
            nowIso,
            id
          );

        // If completing or archiving, release any leftover unpaid reservations
        if (targetStatus === 'COMPLETED' || targetStatus === 'ARCHIVED') {
          sqlite
            .prepare(
              `UPDATE scratch_circles
               SET status = 'AVAILABLE', play_id = NULL, reserved_until = NULL
               WHERE batch_id = ? AND status = 'RESERVED'`
            )
            .run(id);
          sqlite
            .prepare(
              `UPDATE scratch_plays
               SET status = 'EXPIRED', updated_at = datetime('now')
               WHERE batch_id = ? AND status = 'RESERVED'`
            )
            .run(id);
        }

        sqlite
          .prepare(
            `INSERT INTO scratch_batch_audit (batch_id, actor_user_id, action, from_status, to_status, reason)
             VALUES (?, ?, 'STATUS_TRANSITION', ?, ?, ?)`
          )
          .run(id, user.id, batch.status, targetStatus, reason || `${batch.status} → ${targetStatus}`);

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: batch.branch_id,
          action: 'SCRATCH_BATCH_STATUS_CHANGED',
          entityType: 'SCRATCH_BATCH',
          entityId: id,
          details: `Batch ${batch.batch_code} transitioned ${batch.status} → ${targetStatus}.${reason ? ` Reason: ${reason}` : ''}`,
        });
        broadcastAppEvent(['games'], `/api/scratch/batches/${id}/transition`);
        res.json({ ok: true, status: targetStatus, projection });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  // ---------------------------------------------------------------------------
  // ATOMIC CIRCLE RESERVATION → PAYMENT CONFIRMATION → PACKAGE-BASED RESULT
  // ---------------------------------------------------------------------------
  app.post(
    '/api/scratch/batches/:id/reserve',
    requireAuth,
    playRateLimit,
    (req: AuthedRequest, res: Response) => {
      try {
        expireStaleScratchReservations(sqlite);
        const batchId = Number(req.params.id);
        const user = req.authUser!;

        const parsed = reserveCirclesSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid selection.' });
        }
        const d = parsed.data;

        const batch = sqlite
          .prepare('SELECT * FROM scratch_batches WHERE id = ?')
          .get(batchId) as unknown as BatchRow | undefined;
        if (!batch) return res.status(404).json({ error: 'Scratch batch not found.' });
        assertBranchAccess(user, batch.branch_id);

        if (batch.status !== 'ACTIVE') {
          return res.status(409).json({
            error: `This batch is currently ${batch.status} and not accepting new selections.`,
          });
        }

        const gameSet = sqlite
          .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
          .get(batch.game_set_id) as unknown as GameSetRow;

        if (gameSet.category === 'YOUTH' && gameSet.legal_verified !== 1) {
          return res.status(403).json({
            error: 'Paid Youth Game Set play is blocked pending legal/permit verification.',
          });
        }
        if (gameSet.requires_age_verification === 1 && d.ageVerified !== true) {
          return res.status(400).json({
            error: `Age eligibility confirmation (${gameSet.min_age}+ years) is required before reserving circles.`,
          });
        }
        if (d.playMode === 'SINGLE' && gameSet.single_play_enabled !== 1) {
          return res.status(400).json({ error: 'Single-circle play is disabled for this game set.' });
        }
        if (d.playMode === 'PACKAGE_3' && gameSet.package3_enabled !== 1) {
          return res.status(400).json({ error: 'Three-circle package is disabled for this game set.' });
        }

        const checkSel = validateCircleSelectionNumbers(
          d.selectedCircles,
          batch.total_circles,
          d.playMode
        );
        if (!checkSel.ok) {
          return res.status(400).json({ error: checkSel.error });
        }
        const selected = checkSel.normalized;
        const idemKey =
          d.idempotencyKey || `sr-${batchId}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;

        // Idempotent replay check
        const existingPlay = sqlite
          .prepare('SELECT * FROM scratch_plays WHERE idempotency_key = ?')
          .get(idemKey) as unknown as PlayRow | undefined;
        if (existingPlay) {
          return res.json({ play: serializePlay(sqlite, existingPlay), replayed: true });
        }

        const priceCentavos =
          d.playMode === 'PACKAGE_3'
            ? gameSet.package3_price_centavos
            : gameSet.single_price_centavos;
        const reservedUntil = new Date(
          Date.now() + gameSet.reservation_ttl_seconds * 1000
        ).toISOString();
        const playCode = `SCR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

        let createdPlayId = 0;
        runInTransaction(sqlite, () => {
          const ins = sqlite
            .prepare(
              `INSERT INTO scratch_plays (
                 play_code, idempotency_key, batch_id, game_set_id, branch_id,
                 category_snapshot, play_mode, status, cashier_user_id,
                 customer_label, age_verified, payment_method, price_centavos,
                 selected_circles_json, config_version_snapshot, rules_snapshot, reserved_until
               ) VALUES (?, ?, ?, ?, ?, ?, ?, 'RESERVED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              playCode,
              idemKey,
              batchId,
              gameSet.id,
              batch.branch_id,
              gameSet.category,
              d.playMode,
              user.id,
              d.customerLabel ?? '',
              d.ageVerified ? 1 : 0,
              d.paymentMethod ?? 'CASH',
              priceCentavos,
              JSON.stringify(selected),
              batch.config_version,
              batch.published_rules_text,
              reservedUntil
            );
          createdPlayId = Number(ins.lastInsertRowid);

          // Atomically claim each selected circle ONLY IF currently AVAILABLE
          const reserveStmt = sqlite.prepare(
            `UPDATE scratch_circles
             SET status = 'RESERVED', play_id = ?, reserved_until = ?, updated_at = datetime('now')
             WHERE batch_id = ? AND circle_number = ? AND status = 'AVAILABLE'`
          );
          for (const num of selected) {
            const r = reserveStmt.run(createdPlayId, reservedUntil, batchId, num);
            if (Number(r.changes ?? 0) !== 1) {
              throw httpError(
                409,
                `Circle #${num} is already reserved or sold. Please choose another available circle.`
              );
            }
          }
        });

        const createdPlay = sqlite
          .prepare('SELECT * FROM scratch_plays WHERE id = ?')
          .get(createdPlayId) as unknown as PlayRow;

        broadcastAppEvent(['games'], `/api/scratch/batches/${batchId}/reserve`);
        res.status(201).json({ play: serializePlay(sqlite, createdPlay) });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  // Cancel unpaid reservation & free circles immediately
  app.post('/api/scratch/plays/:id/cancel', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const playId = Number(req.params.id);
      const play = sqlite
        .prepare('SELECT * FROM scratch_plays WHERE id = ?')
        .get(playId) as unknown as PlayRow | undefined;
      if (!play) return res.status(404).json({ error: 'Play record not found.' });
      assertBranchAccess(req.authUser!, play.branch_id);

      if (play.status !== 'RESERVED') {
        return res.status(409).json({
          error: `Only unpaid RESERVED plays can be cancelled (current status: ${play.status}).`,
        });
      }

      runInTransaction(sqlite, () => {
        sqlite
          .prepare(
            `UPDATE scratch_circles
             SET status = 'AVAILABLE', play_id = NULL, reserved_until = NULL, updated_at = datetime('now')
             WHERE play_id = ? AND status = 'RESERVED'`
          )
          .run(playId);
        sqlite
          .prepare(
            `UPDATE scratch_plays SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ?`
          )
          .run(playId);
      });

      broadcastAppEvent(['games'], `/api/scratch/plays/${playId}/cancel`);
      res.json({ ok: true, status: 'CANCELLED' });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Confirm verified payment & atomically assign ONE immutable server-authoritative outcome
  app.post(
    '/api/scratch/plays/:id/confirm-payment',
    requireAuth,
    playRateLimit,
    (req: AuthedRequest, res: Response) => {
      try {
        expireStaleScratchReservations(sqlite);
        const playId = Number(req.params.id);
        const user = req.authUser!;

        const parsed = confirmPaymentSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          return res.status(400).json({ error: 'Invalid payment confirmation payload.' });
        }

        const play = sqlite
          .prepare('SELECT * FROM scratch_plays WHERE id = ?')
          .get(playId) as unknown as PlayRow | undefined;
        if (!play) return res.status(404).json({ error: 'Play record not found.' });
        assertBranchAccess(user, play.branch_id);

        // Idempotent replay: already paid/revealed/claimed -> return the exact same immutable play!
        if (['PAID', 'REVEALED', 'CLAIMED'].includes(play.status)) {
          return res.json({ play: serializePlay(sqlite, play), alreadyPaid: true });
        }
        if (play.status !== 'RESERVED') {
          return res.status(409).json({
            error: `Reservation is no longer active (status: ${play.status}). Please select circles again.`,
          });
        }

        const batch = sqlite
          .prepare('SELECT * FROM scratch_batches WHERE id = ?')
          .get(play.batch_id) as unknown as BatchRow;
        if (batch.status !== 'ACTIVE') {
          return res.status(409).json({ error: `Batch is ${batch.status}; payment cannot be completed.` });
        }
        const gameSet = sqlite
          .prepare('SELECT * FROM scratch_game_sets WHERE id = ?')
          .get(play.game_set_id) as unknown as GameSetRow;

        const paymentMethod = parsed.data.paymentMethod ?? play.payment_method;
        const selectedCircles: number[] = JSON.parse(play.selected_circles_json);
        const nowIso = new Date().toISOString();

        // Enforce branch Anti-Cheat Cashier PIN (covers both ₱1 Single & ₱5 3-Circle Package)
        assertBranchCashierPinIfLocked(sqlite, {
          branchId: play.branch_id,
          pin: parsed.data.cashierPin,
          userId: user.id,
          ip: String(req.ip || req.socket.remoteAddress || 'unknown'),
          actionLabel:
            play.play_mode === 'PACKAGE_3'
              ? `Scratch 3-Circle Package (${play.play_code})`
              : `Scratch Single Circle (${play.play_code})`,
        });

        runInTransaction(sqlite, () => {
          // Verify all reserved circles still belong to this play
          const ownedCircles = sqlite
            .prepare(
              `SELECT circle_number FROM scratch_circles
               WHERE batch_id = ? AND play_id = ? AND status = 'RESERVED'
               ORDER BY circle_number ASC`
            )
            .all(play.batch_id, playId) as unknown as Array<{ circle_number: number }>;
          if (ownedCircles.length !== selectedCircles.length) {
            throw httpError(409, 'Circle reservation expired or conflicted. Please select again.');
          }

          // Auto-open cash session if closed (matching Spin Wheel behavior)
          const cashSessionId = getOrAutoOpenCashSession(sqlite, play.branch_id, user.id);
          const priceFloat = fromCentavos(play.price_centavos);
          const txRef = `SCRPAY-${play.play_code}`;

          const payIns = sqlite
            .prepare(
              `INSERT INTO payments (
                 transaction_ref, branch_id, cashier_user_id, cash_session_id,
                 amount, payment_method, status
               ) VALUES (?, ?, ?, ?, ?, ?, 'COMPLETED')`
            )
            .run(txRef, play.branch_id, user.id, cashSessionId, priceFloat, paymentMethod);
          const paymentId = Number(payIns.lastInsertRowid);

          // Post REVENUE to immutable financial_ledger (idempotent)
          const accountType =
            paymentMethod === 'CASH'
              ? 'CASH_DRAWER'
              : paymentMethod === 'GCASH'
                ? 'GCASH'
                : 'OTHER_DIGITAL';
          postLedgerEntry(sqlite, {
            idempotencyKey: `scratch_rev:${play.id}`,
            entryType: 'REVENUE',
            accountType,
            direction: 'INFLOW',
            amount: priceFloat,
            branchId: play.branch_id,
            referenceNo: txRef,
            sourceTable: 'scratch_plays',
            sourceId: play.id,
            description: `Scratch-to-Reveal ${play.play_mode === 'PACKAGE_3' ? '3-Circle Package' : 'Single Play'} (${play.category_snapshot}) — ${batch.batch_code}`,
            recordedByUserId: user.id,
            metadata: {
              batchId: batch.id,
              playMode: play.play_mode,
              category: play.category_snapshot,
              circles: selectedCircles,
            },
          });

          // Estimate remaining play units in the batch for fair, unmanipulated pool draw
          const remainingCirclesRow = sqlite
            .prepare(
              `SELECT COUNT(*) AS cnt FROM scratch_circles
               WHERE batch_id = ? AND status IN ('AVAILABLE', 'RESERVED')`
            )
            .get(batch.id) as unknown as { cnt: number };
          const remainingCircles = Math.max(selectedCircles.length, Number(remainingCirclesRow.cnt));
          const remainingUnitDivisor = play.play_mode === 'PACKAGE_3' ? 3 : 1;
          const remainingUnits = Math.max(1, Math.floor(remainingCircles / remainingUnitDivisor));

          // Remaining MAIN prizes with available remaining_quantity
          const mainPool = sqlite
            .prepare(
              `SELECT * FROM scratch_batch_prizes
               WHERE batch_id = ? AND pool_type = 'MAIN' AND remaining_quantity > 0
               ORDER BY id ASC`
            )
            .all(batch.id) as unknown as PrizeRow[];

          // Remaining Santa triggers not yet awarded in this batch
          const usedSanta = (
            sqlite
              .prepare(
                `SELECT COUNT(*) AS cnt FROM scratch_plays
                 WHERE batch_id = ? AND outcome_type = 'SANTA_BONUS'
                   AND status IN ('PAID', 'REVEALED', 'CLAIMED')`
              )
              .get(batch.id) as unknown as { cnt: number }
          ).cnt;
          const santaWheelRemaining = (
            sqlite
              .prepare(
                `SELECT COALESCE(SUM(remaining_quantity), 0) AS cnt FROM scratch_batch_prizes
                 WHERE batch_id = ? AND pool_type = 'SANTA_WHEEL' AND remaining_quantity > 0`
              )
              .get(batch.id) as unknown as { cnt: number }
          ).cnt;
          const remainingSantaTriggers =
            batch.santa_bonus_enabled === 1 && santaWheelRemaining > 0
              ? Math.max(0, batch.santa_trigger_count - Number(usedSanta))
              : 0;

          // Build fair hypergeometric-like draw pool (weights = remaining counts)
          type DrawCandidate =
            | { kind: 'MAIN'; prize: PrizeRow }
            | { kind: 'SANTA' }
            | { kind: 'LOSS' };

          const candidates: Array<{ item: DrawCandidate; weight: number }> = [];
          let totalWinSlots = 0;

          for (const pr of mainPool) {
            // Double-check live branch stock if linked to a product
            if (pr.product_id) {
              const avail = getBranchAvailableStock(sqlite, play.branch_id, pr.product_id) ?? 0;
              if (avail < 1) continue;
            }
            candidates.push({ item: { kind: 'MAIN', prize: pr }, weight: pr.remaining_quantity });
            totalWinSlots += pr.remaining_quantity;
          }

          if (remainingSantaTriggers > 0) {
            candidates.push({ item: { kind: 'SANTA' }, weight: remainingSantaTriggers });
            totalWinSlots += remainingSantaTriggers;
          }

          const lossSlots = Math.max(0, remainingUnits - totalWinSlots);
          if (lossSlots > 0 || candidates.length === 0) {
            candidates.push({ item: { kind: 'LOSS' }, weight: Math.max(1, lossSlots) });
          }

          // Cryptographically secure server-side draw (ONE outcome for the entire play/package!)
          const chosen = pickCryptoWeighted(candidates);

          let outcomeType: 'WIN' | 'SANTA_BONUS' | 'LOSS_CONSOLATION' | 'LOSS_NO_REWARD' =
            'LOSS_NO_REWARD';
          let winningCircleNumber: number | null = null;
          let prizeId: number | null = null;
          let rewardProductId: number | null = null;
          let rewardName = 'No Prize — Better luck next time!';
          let rewardQty = 0;
          let rewardUnitCostCentavos = 0;
          let rewardTotalCostCentavos = 0;

          if (chosen.kind === 'MAIN') {
            const pr = chosen.prize;
            const dec = sqlite
              .prepare(
                `UPDATE scratch_batch_prizes
                 SET remaining_quantity = remaining_quantity - 1
                 WHERE id = ? AND remaining_quantity > 0`
              )
              .run(pr.id);
            if (Number(dec.changes ?? 0) === 1) {
              const stockReserved = pr.product_id
                ? reserveBranchInventory(sqlite, play.branch_id, pr.product_id, 1)
                : true;
              if (stockReserved) {
                outcomeType = 'WIN';
                prizeId = pr.id;
                rewardProductId = pr.product_id;
                rewardName = pr.name;
                rewardQty = 1;
                rewardUnitCostCentavos = pr.unit_cost_centavos;
                rewardTotalCostCentavos = pr.unit_cost_centavos;
                // Choose exactly ONE of the customer's selected circles to display the win
                winningCircleNumber = selectedCircles[crypto.randomInt(0, selectedCircles.length)];
              } else {
                // Roll back remaining_quantity if stock raced to 0
                sqlite
                  .prepare(
                    'UPDATE scratch_batch_prizes SET remaining_quantity = remaining_quantity + 1 WHERE id = ?'
                  )
                  .run(pr.id);
              }
            }
          } else if (chosen.kind === 'SANTA') {
            outcomeType = 'SANTA_BONUS';
            rewardName = 'Santa Bonus Prize Wheel (1 Free Spin)';
            rewardQty = 1;
            winningCircleNumber = selectedCircles[crypto.randomInt(0, selectedCircles.length)];
          }

          // Handle consolation reward on loss
          if (outcomeType === 'LOSS_NO_REWARD') {
            if (play.play_mode === 'PACKAGE_3' && gameSet.package3_loss_candy_qty > 0) {
              const candyInfo = getProductCostAndName(sqlite, gameSet.package3_loss_candy_product_id);
              const qty = gameSet.package3_loss_candy_qty; // default 3 candies!
              if (gameSet.package3_loss_candy_product_id) {
                const ok = reserveBranchInventory(
                  sqlite,
                  play.branch_id,
                  gameSet.package3_loss_candy_product_id,
                  qty
                );
                if (!ok) {
                  throw httpError(
                    409,
                    `Insufficient consolation candy stock (${qty} needed) to guarantee the 3-candy package rule. Restock first.`
                  );
                }
              }
              outcomeType = 'LOSS_CONSOLATION';
              rewardProductId = gameSet.package3_loss_candy_product_id;
              rewardName = candyInfo ? `${qty}× ${candyInfo.name}` : `${qty}× Candies`;
              rewardQty = qty;
              rewardUnitCostCentavos = candyInfo?.unitCostCentavos ?? 0;
              rewardTotalCostCentavos = qty * rewardUnitCostCentavos;
            } else if (
              play.play_mode === 'SINGLE' &&
              gameSet.single_consolation_enabled === 1 &&
              gameSet.single_consolation_qty > 0
            ) {
              const consolInfo = getProductCostAndName(
                sqlite,
                gameSet.single_consolation_product_id
              );
              const qty = gameSet.single_consolation_qty;
              if (gameSet.single_consolation_product_id) {
                const ok = reserveBranchInventory(
                  sqlite,
                  play.branch_id,
                  gameSet.single_consolation_product_id,
                  qty
                );
                if (!ok) {
                  throw httpError(
                    409,
                    `Insufficient single-play consolation stock (${qty} needed). Restock or disable single consolation.`
                  );
                }
              }
              outcomeType = 'LOSS_CONSOLATION';
              rewardProductId = gameSet.single_consolation_product_id;
              rewardName = consolInfo ? `${qty}× ${consolInfo.name}` : `${qty}× Consolation Reward`;
              rewardQty = qty;
              rewardUnitCostCentavos = consolInfo?.unitCostCentavos ?? 0;
              rewardTotalCostCentavos = qty * rewardUnitCostCentavos;
            }
          }

          // Mark selected circles SOLD and store each circle's display snapshot
          const circleUpd = sqlite.prepare(
            `UPDATE scratch_circles
             SET status = 'SOLD',
                 reserved_until = NULL,
                 display_outcome = ?,
                 display_label = ?,
                 updated_at = datetime('now')
             WHERE batch_id = ? AND circle_number = ? AND play_id = ?`
          );
          for (const num of selectedCircles) {
            if (outcomeType === 'WIN' && num === winningCircleNumber) {
              circleUpd.run('WIN', rewardName, batch.id, num, playId);
            } else if (outcomeType === 'SANTA_BONUS' && num === winningCircleNumber) {
              circleUpd.run('SANTA_BONUS', 'SANTA BONUS WHEEL!', batch.id, num, playId);
            } else {
              circleUpd.run('LOSS', 'Try Again', batch.id, num, playId);
            }
          }

          sqlite
            .prepare(
              `UPDATE scratch_plays
               SET status = 'PAID',
                   payment_id = ?,
                   payment_method = ?,
                   winning_circle_number = ?,
                   outcome_type = ?,
                   prize_id = ?,
                   reward_product_id = ?,
                   reward_name_snapshot = ?,
                   reward_quantity = ?,
                   reward_unit_cost_centavos = ?,
                   reward_total_cost_centavos = ?,
                   reserved_until = NULL,
                   paid_at = ?,
                   updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(
              paymentId,
              paymentMethod,
              winningCircleNumber,
              outcomeType,
              prizeId,
              rewardProductId,
              rewardName,
              rewardQty,
              rewardUnitCostCentavos,
              rewardTotalCostCentavos,
              nowIso,
              playId
            );

          // Auto-complete batch if 0 circles remain AVAILABLE or RESERVED
          const leftRow = sqlite
            .prepare(
              `SELECT COUNT(*) AS cnt FROM scratch_circles
               WHERE batch_id = ? AND status IN ('AVAILABLE', 'RESERVED')`
            )
            .get(batch.id) as unknown as { cnt: number };
          if (Number(leftRow.cnt) === 0) {
            sqlite
              .prepare(
                `UPDATE scratch_batches
                 SET status = 'COMPLETED', completed_at = ?, updated_at = datetime('now')
                 WHERE id = ? AND status = 'ACTIVE'`
              )
              .run(nowIso, batch.id);
          }

          writeAuditLog(sqlite, {
            userId: user.id,
            branchId: play.branch_id,
            action: 'SCRATCH_PLAY_PAID',
            entityType: 'SCRATCH_PLAY',
            entityId: play.id,
            details: `${play.play_code} (${play.play_mode}, circles ${selectedCircles.join(',')}, ₱${priceFloat.toFixed(2)} ${paymentMethod}) -> ${outcomeType}: ${rewardName}`,
          });
        });

        const updatedPlay = sqlite
          .prepare('SELECT * FROM scratch_plays WHERE id = ?')
          .get(playId) as unknown as PlayRow;

        broadcastAppEvent(['games', 'finance', 'inventory'], `/api/scratch/plays/${playId}/confirm-payment`);
        res.json({ play: serializePlay(sqlite, updatedPlay) });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  // Record scratch progress & reveal circle (idempotent — preserves exact same result on refresh!)
  app.post('/api/scratch/plays/:id/reveal', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const playId = Number(req.params.id);
      const parsed = revealCircleSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reveal.' });
      }

      const play = sqlite
        .prepare('SELECT * FROM scratch_plays WHERE id = ?')
        .get(playId) as unknown as PlayRow | undefined;
      if (!play) return res.status(404).json({ error: 'Play record not found.' });
      assertBranchAccess(req.authUser!, play.branch_id);

      if (!['PAID', 'REVEALED', 'CLAIMED'].includes(play.status)) {
        return res.status(409).json({
          error: 'Payment must be confirmed before scratching this circle.',
        });
      }

      const gameSet = sqlite
        .prepare('SELECT reveal_threshold_percent FROM scratch_game_sets WHERE id = ?')
        .get(play.game_set_id) as unknown as { reveal_threshold_percent: number };
      const threshold = gameSet?.reveal_threshold_percent ?? 55;
      const progress = Math.min(100, Math.max(0, Math.round(parsed.data.progress)));
      const shouldReveal = parsed.data.forceReveal === true || progress >= threshold;
      const nowIso = new Date().toISOString();

      runInTransaction(sqlite, () => {
        const circle = sqlite
          .prepare(
            `SELECT * FROM scratch_circles WHERE batch_id = ? AND play_id = ? AND circle_number = ?`
          )
          .get(play.batch_id, playId, parsed.data.circleNumber) as unknown as CircleRow | undefined;
        if (!circle) {
          throw httpError(404, 'Selected circle does not belong to this play.');
        }

        const nextProgress = Math.max(circle.scratch_progress, shouldReveal ? 100 : progress);
        const nextStatus = circle.status === 'REVEALED' || shouldReveal ? 'REVEALED' : 'SOLD';
        const revealedAt = circle.revealed_at ?? (nextStatus === 'REVEALED' ? nowIso : null);

        sqlite
          .prepare(
            `UPDATE scratch_circles
             SET status = ?, scratch_progress = ?, revealed_at = ?, updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(nextStatus, nextProgress, revealedAt, circle.id);

        // Unlock Santa Bonus Wheel ONLY AFTER the qualifying Santa circle is revealed!
        if (
          nextStatus === 'REVEALED' &&
          play.outcome_type === 'SANTA_BONUS' &&
          circle.circle_number === play.winning_circle_number &&
          play.santa_bonus_status === 'NONE'
        ) {
          sqlite
            .prepare(
              `UPDATE scratch_plays
               SET santa_bonus_status = 'ELIGIBLE', updated_at = datetime('now')
               WHERE id = ? AND santa_bonus_status = 'NONE'`
            )
            .run(playId);
        }

        const unrevealed = (
          sqlite
            .prepare(
              `SELECT COUNT(*) AS cnt FROM scratch_circles WHERE play_id = ? AND status != 'REVEALED'`
            )
            .get(playId) as unknown as { cnt: number }
        ).cnt;
        if (Number(unrevealed) === 0 && play.status === 'PAID') {
          sqlite
            .prepare(
              `UPDATE scratch_plays
               SET status = 'REVEALED', revealed_at = COALESCE(revealed_at, ?), updated_at = datetime('now')
               WHERE id = ? AND status = 'PAID'`
            )
            .run(nowIso, playId);
        }
      });

      const updated = sqlite
        .prepare('SELECT * FROM scratch_plays WHERE id = ?')
        .get(playId) as unknown as PlayRow;
      res.json({ play: serializePlay(sqlite, updated) });
    } catch (err) {
      handleError(res, err);
    }
  });

  // Atomic idempotent reward claim (main prize or consolation candies)
  app.post('/api/scratch/plays/:id/claim', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const playId = Number(req.params.id);
      const user = req.authUser!;
      const play = sqlite
        .prepare('SELECT * FROM scratch_plays WHERE id = ?')
        .get(playId) as unknown as PlayRow | undefined;
      if (!play) return res.status(404).json({ error: 'Play record not found.' });
      assertBranchAccess(user, play.branch_id);

      if (play.status === 'CLAIMED') {
        return res.status(409).json({
          error: 'Reward has already been claimed (duplicate release prevented).',
          play: serializePlay(sqlite, play),
        });
      }
      if (play.status !== 'REVEALED' && play.status !== 'PAID') {
        return res.status(409).json({ error: `Cannot claim play in status ${play.status}.` });
      }
      if (play.outcome_type === 'SANTA_BONUS') {
        return res.status(400).json({
          error: 'Santa Bonus plays are claimed via the Santa Bonus Prize Wheel after spinning.',
        });
      }
      if (play.outcome_type === 'LOSS_NO_REWARD' || play.reward_quantity <= 0) {
        return res.status(400).json({ error: 'This play has no reward to claim.' });
      }

      const nowIso = new Date().toISOString();
      runInTransaction(sqlite, () => {
        const claimedUpdate = sqlite
          .prepare(
            `UPDATE scratch_plays
             SET status = 'CLAIMED',
                 revealed_at = COALESCE(revealed_at, ?),
                 claimed_at = ?,
                 claimed_by_user_id = ?,
                 updated_at = datetime('now')
             WHERE id = ? AND status IN ('PAID', 'REVEALED')`
          )
          .run(nowIso, nowIso, user.id, playId);
        if (Number(claimedUpdate.changes ?? 0) !== 1) {
          throw httpError(409, 'Reward already claimed.');
        }

        if (play.reward_product_id && play.reward_quantity > 0) {
          releaseReservedBranchInventory(sqlite, {
            branchId: play.branch_id,
            productId: play.reward_product_id,
            qty: play.reward_quantity,
            reason: `Scratch-to-Reveal reward claim (${play.play_code}: ${play.reward_name_snapshot})`,
            referenceId: `scratch_claim:${play.id}`,
            userId: user.id,
          });
        }

        if (play.reward_total_cost_centavos > 0) {
          postLedgerEntry(sqlite, {
            idempotencyKey: `scratch_reward:${play.id}`,
            entryType: 'REWARD_COST',
            accountType: 'INVENTORY_ASSET',
            direction: 'OUTFLOW',
            amount: fromCentavos(play.reward_total_cost_centavos),
            branchId: play.branch_id,
            referenceNo: play.play_code,
            sourceTable: 'scratch_plays',
            sourceId: play.id,
            description: `Scratch reward released: ${play.reward_name_snapshot} (${play.category_snapshot})`,
            recordedByUserId: user.id,
          });
        }

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: play.branch_id,
          action: 'SCRATCH_REWARD_CLAIMED',
          entityType: 'SCRATCH_PLAY',
          entityId: play.id,
          details: `Released ${play.reward_name_snapshot} (qty ${play.reward_quantity}, cost ₱${fromCentavos(play.reward_total_cost_centavos).toFixed(2)}) for ${play.play_code}.`,
        });
      });

      const updated = sqlite
        .prepare('SELECT * FROM scratch_plays WHERE id = ?')
        .get(playId) as unknown as PlayRow;
      broadcastAppEvent(['games', 'inventory', 'finance'], `/api/scratch/plays/${playId}/claim`);
      res.json({ play: serializePlay(sqlite, updated) });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ---------------------------------------------------------------------------
  // SANTA BONUS PRIZE WHEEL (1 QUALIFYING REVEAL = 1 SERVER-AUTHORITATIVE SPIN)
  // ---------------------------------------------------------------------------
  app.post(
    '/api/scratch/plays/:id/santa-spin',
    requireAuth,
    playRateLimit,
    (req: AuthedRequest, res: Response) => {
      try {
        const playId = Number(req.params.id);
        const user = req.authUser!;
        const play = sqlite
          .prepare('SELECT * FROM scratch_plays WHERE id = ?')
          .get(playId) as unknown as PlayRow | undefined;
        if (!play) return res.status(404).json({ error: 'Play record not found.' });
        assertBranchAccess(user, play.branch_id);

        if (play.outcome_type !== 'SANTA_BONUS') {
          return res.status(403).json({
            error: 'This play did not reveal a qualifying Santa Bonus result.',
          });
        }

        // Strict idempotency: if already spun, return the EXACT SAME stored outcome!
        const existingSpin = sqlite
          .prepare('SELECT * FROM scratch_santa_spins WHERE scratch_play_id = ?')
          .get(playId) as unknown as SantaSpinRow | undefined;
        if (existingSpin) {
          return res.json({
            alreadySpun: true,
            play: serializePlay(sqlite, play),
          });
        }

        if (play.santa_bonus_status !== 'ELIGIBLE') {
          return res.status(409).json({
            error: 'Scratch and reveal the qualifying Santa circle first to unlock the bonus spin.',
          });
        }

        runInTransaction(sqlite, () => {
          const wheelPrizes = sqlite
            .prepare(
              `SELECT * FROM scratch_batch_prizes
               WHERE batch_id = ? AND pool_type = 'SANTA_WHEEL' AND remaining_quantity > 0
               ORDER BY sort_order ASC, id ASC`
            )
            .all(play.batch_id) as unknown as PrizeRow[];

          const eligible = wheelPrizes.filter((pr) => {
            if (!pr.product_id) return true;
            const avail = getBranchAvailableStock(sqlite, play.branch_id, pr.product_id) ?? 0;
            return avail >= 1;
          });

          if (eligible.length === 0) {
            throw httpError(
              409,
              'No in-stock Santa Bonus Wheel prizes remain for this batch. Please contact Super Admin.'
            );
          }

          const selected = pickCryptoWeighted(
            eligible.map((pr) => ({ item: pr, weight: pr.weight * pr.remaining_quantity }))
          );

          const dec = sqlite
            .prepare(
              `UPDATE scratch_batch_prizes
               SET remaining_quantity = remaining_quantity - 1
               WHERE id = ? AND remaining_quantity > 0`
            )
            .run(selected.id);
          if (Number(dec.changes ?? 0) !== 1) {
            throw httpError(409, 'Selected Santa prize was just claimed; please retry.');
          }

          if (selected.product_id) {
            const ok = reserveBranchInventory(sqlite, play.branch_id, selected.product_id, 1);
            if (!ok) {
              throw httpError(409, `Insufficient branch stock for Santa prize "${selected.name}".`);
            }
          }

          const spinCode = `SANTA-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
          sqlite
            .prepare(
              `INSERT INTO scratch_santa_spins (
                 scratch_play_id, batch_id, branch_id, spin_code,
                 prize_id, product_id, prize_name_snapshot, color_hex,
                 unit_cost_centavos, status, spun_by_user_id
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SPUN', ?)`
            )
            .run(
              playId,
              play.batch_id,
              play.branch_id,
              spinCode,
              selected.id,
              selected.product_id,
              selected.name,
              selected.color_hex,
              selected.unit_cost_centavos,
              user.id
            );

          sqlite
            .prepare(
              `UPDATE scratch_plays
               SET santa_bonus_status = 'SPUN',
                   reward_name_snapshot = ?,
                   reward_unit_cost_centavos = ?,
                   reward_total_cost_centavos = ?,
                   updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(
              `Santa Bonus: ${selected.name}`,
              selected.unit_cost_centavos,
              selected.unit_cost_centavos,
              playId
            );

          writeAuditLog(sqlite, {
            userId: user.id,
            branchId: play.branch_id,
            action: 'SCRATCH_SANTA_BONUS_SPUN',
            entityType: 'SCRATCH_SANTA_SPIN',
            entityId: spinCode,
            details: `Authorized Santa Bonus spin for ${play.play_code} -> ${selected.name} (₱${fromCentavos(selected.unit_cost_centavos).toFixed(2)}).`,
          });
        });

        const updated = sqlite
          .prepare('SELECT * FROM scratch_plays WHERE id = ?')
          .get(playId) as unknown as PlayRow;
        broadcastAppEvent(['games', 'inventory'], `/api/scratch/plays/${playId}/santa-spin`);
        res.status(201).json({ alreadySpun: false, play: serializePlay(sqlite, updated) });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  app.post(
    '/api/scratch/santa-spins/:id/claim',
    requireAuth,
    (req: AuthedRequest, res: Response) => {
      try {
        const spinId = Number(req.params.id);
        const user = req.authUser!;
        const spin = sqlite
          .prepare('SELECT * FROM scratch_santa_spins WHERE id = ?')
          .get(spinId) as unknown as SantaSpinRow | undefined;
        if (!spin) return res.status(404).json({ error: 'Santa bonus spin not found.' });
        assertBranchAccess(user, spin.branch_id);

        if (spin.status === 'CLAIMED') {
          return res.status(409).json({
            error: 'Santa Bonus prize has already been claimed (duplicate release prevented).',
          });
        }

        const nowIso = new Date().toISOString();
        runInTransaction(sqlite, () => {
          const upd = sqlite
            .prepare(
              `UPDATE scratch_santa_spins
               SET status = 'CLAIMED', claimed_at = ?, claimed_by_user_id = ?
               WHERE id = ? AND status = 'SPUN'`
            )
            .run(nowIso, user.id, spinId);
          if (Number(upd.changes ?? 0) !== 1) {
            throw httpError(409, 'Santa Bonus prize already claimed.');
          }

          sqlite
            .prepare(
              `UPDATE scratch_plays
               SET status = 'CLAIMED', santa_bonus_status = 'CLAIMED',
                   claimed_at = ?, claimed_by_user_id = ?, updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(nowIso, user.id, spin.scratch_play_id);

          if (spin.product_id) {
            releaseReservedBranchInventory(sqlite, {
              branchId: spin.branch_id,
              productId: spin.product_id,
              qty: 1,
              reason: `Santa Bonus Prize Wheel claim (${spin.spin_code}: ${spin.prize_name_snapshot})`,
              referenceId: `santa_claim:${spin.id}`,
              userId: user.id,
            });
          }

          if (spin.unit_cost_centavos > 0) {
            postLedgerEntry(sqlite, {
              idempotencyKey: `santa_reward:${spin.id}`,
              entryType: 'REWARD_COST',
              accountType: 'INVENTORY_ASSET',
              direction: 'OUTFLOW',
              amount: fromCentavos(spin.unit_cost_centavos),
              branchId: spin.branch_id,
              referenceNo: spin.spin_code,
              sourceTable: 'scratch_santa_spins',
              sourceId: spin.id,
              description: `Santa Bonus Wheel reward released: ${spin.prize_name_snapshot}`,
              recordedByUserId: user.id,
            });
          }

          writeAuditLog(sqlite, {
            userId: user.id,
            branchId: spin.branch_id,
            action: 'SCRATCH_SANTA_PRIZE_CLAIMED',
            entityType: 'SCRATCH_SANTA_SPIN',
            entityId: spin.id,
            details: `Claimed Santa Bonus prize "${spin.prize_name_snapshot}" (${spin.spin_code}).`,
          });
        });

        const updatedPlay = sqlite
          .prepare('SELECT * FROM scratch_plays WHERE id = ?')
          .get(spin.scratch_play_id) as unknown as PlayRow;
        broadcastAppEvent(['games', 'inventory', 'finance'], `/api/scratch/santa-spins/${spinId}/claim`);
        res.json({ play: serializePlay(sqlite, updatedPlay) });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  // Atomic Owner/Manager refund for an unclaimed paid Scratch play (prevents double refunds & inventory drift)
  app.post(
    '/api/scratch/plays/:id/refund',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const playId = Number(req.params.id);
        const schema = z.object({
          reason: z.string().min(3).max(240),
        });
        const { reason } = schema.parse(req.body ?? {});
        const user = req.authUser!;

        const play = sqlite
          .prepare('SELECT * FROM scratch_plays WHERE id = ?')
          .get(playId) as unknown as PlayRow | undefined;
        if (!play) return res.status(404).json({ error: 'Play record not found.' });
        assertBranchAccess(user, play.branch_id);

        if (play.status === 'REFUNDED') {
          return res.status(409).json({ error: 'This play has already been refunded.' });
        }
        if (play.status === 'CLAIMED' || play.santa_bonus_status === 'CLAIMED') {
          return res.status(409).json({
            error: 'Cannot refund a play after the physical reward has already been claimed.',
          });
        }
        if (play.status !== 'PAID' && play.status !== 'REVEALED') {
          return res.status(400).json({
            error: `Only paid unclaimed plays can be refunded (current status: ${play.status}).`,
          });
        }
        if (!play.payment_id) {
          return res.status(400).json({ error: 'No verified payment is attached to this play.' });
        }

        const refundAmount = fromCentavos(play.price_centavos);
        const acctType =
          play.payment_method === 'CASH'
            ? 'CASH_DRAWER'
            : play.payment_method === 'GCASH'
              ? 'GCASH'
              : 'OTHER_DIGITAL';

        runInTransaction(sqlite, () => {
          const payUpd = sqlite
            .prepare(
              `UPDATE payments
               SET status = 'REFUNDED'
               WHERE id = ? AND status = 'COMPLETED'`
            )
            .run(play.payment_id);
          if (Number(payUpd.changes ?? 0) !== 1) {
            throw httpError(409, 'Payment was already refunded or is not completed.');
          }

          sqlite
            .prepare(
              `INSERT INTO refunds (payment_id, branch_id, amount, reason, approved_by_user_id)
               VALUES (?, ?, ?, ?, ?)`
            )
            .run(play.payment_id, play.branch_id, refundAmount, reason.trim(), user.id);

          const playUpd = sqlite
            .prepare(
              `UPDATE scratch_plays
               SET status = 'REFUNDED', updated_at = datetime('now')
               WHERE id = ? AND status IN ('PAID', 'REVEALED')`
            )
            .run(playId);
          if (Number(playUpd.changes ?? 0) !== 1) {
            throw httpError(409, 'Play status changed before refund could complete.');
          }

          // Release reserved inventory & prize pool counts if unclaimed
          if (play.reward_product_id && play.reward_quantity > 0 && play.outcome_type !== 'SANTA_BONUS') {
            sqlite
              .prepare(
                `UPDATE inventory
                 SET reserved_quantity = MAX(0, COALESCE(reserved_quantity, 0) - ?),
                     updated_at = datetime('now')
                 WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
              )
              .run(play.reward_quantity, play.branch_id, play.reward_product_id);
          }

          if (play.prize_id && play.outcome_type === 'WIN') {
            sqlite
              .prepare(
                `UPDATE scratch_batch_prizes
                 SET remaining_quantity = MIN(total_quantity, remaining_quantity + 1)
                 WHERE id = ?`
              )
              .run(play.prize_id);
          }

          // If un-claimed Santa spin existed, unreserve its inventory and restore Santa prize pool
          const santaSpin = sqlite
            .prepare(`SELECT * FROM scratch_santa_spins WHERE scratch_play_id = ? AND status = 'SPUN'`)
            .get(playId) as unknown as SantaSpinRow | undefined;
          if (santaSpin) {
            if (santaSpin.product_id) {
              sqlite
                .prepare(
                  `UPDATE inventory
                   SET reserved_quantity = MAX(0, COALESCE(reserved_quantity, 0) - 1),
                       updated_at = datetime('now')
                   WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
                )
                .run(play.branch_id, santaSpin.product_id);
            }
            if (santaSpin.prize_id) {
              sqlite
                .prepare(
                  `UPDATE scratch_batch_prizes
                   SET remaining_quantity = MIN(total_quantity, remaining_quantity + 1)
                   WHERE id = ?`
                )
                .run(santaSpin.prize_id);
            }
          }

          // Unscratched circles return to AVAILABLE; already-revealed circles stay locked so outcomes aren't re-scratched
          sqlite
            .prepare(
              `UPDATE scratch_circles
               SET status = 'AVAILABLE', play_id = NULL, reserved_until = NULL,
                   display_outcome = NULL, display_label = '', scratch_progress = 0, updated_at = datetime('now')
               WHERE play_id = ? AND status = 'SOLD'`
            )
            .run(playId);

          postLedgerEntry(sqlite, {
            idempotencyKey: `scratch_refund:${play.id}`,
            entryType: 'REFUND',
            accountType: acctType,
            direction: 'OUTFLOW',
            amount: refundAmount,
            branchId: play.branch_id,
            referenceNo: play.play_code,
            sourceTable: 'scratch_plays',
            sourceId: play.id,
            description: `Scratch play refund (${play.play_code}): ${reason.trim()}`,
            recordedByUserId: user.id,
          });

          sqlite
            .prepare(
              `INSERT INTO notifications (branch_id, severity, category, title, message)
               VALUES (?, 'WARNING', 'REFUND', 'Scratch Play Refunded', ?)`
            )
            .run(
              play.branch_id,
              `${play.play_code} refunded ₱${refundAmount.toFixed(2)} (${play.payment_method}) by ${user.fullName}: ${reason.trim()}`
            );

          writeAuditLog(sqlite, {
            userId: user.id,
            branchId: play.branch_id,
            action: 'SCRATCH_PLAY_REFUNDED',
            entityType: 'SCRATCH_PLAY',
            entityId: play.id,
            details: `Refunded ₱${refundAmount.toFixed(2)} for ${play.play_code}. Reason: ${reason.trim()}`,
          });
        });

        const updated = sqlite
          .prepare('SELECT * FROM scratch_plays WHERE id = ?')
          .get(playId) as unknown as PlayRow;
        broadcastAppEvent(['games', 'inventory', 'finance'], `/api/scratch/plays/${playId}/refund`);
        res.json({ play: serializePlay(sqlite, updated) });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  // ---------------------------------------------------------------------------
  // PLAY RECOVERY & HISTORY (SURVIVES PAGE REFRESH / RECONNECT)
  // ---------------------------------------------------------------------------
  app.get('/api/scratch/plays', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      expireStaleScratchReservations(sqlite);
      const user = req.authUser!;
      const batchId = req.query.batchId ? Number(req.query.batchId) : null;
      const branchId = req.query.branchId ? Number(req.query.branchId) : null;
      const limit = Math.max(1, Math.min(100, Number(req.query.limit || 25)));
      if (branchId) assertBranchAccess(user, branchId);

      const rows = sqlite
        .prepare(
          `SELECT * FROM scratch_plays
           WHERE (? IS NULL OR batch_id = ?)
             AND (? IS NULL OR branch_id = ?)
           ORDER BY id DESC LIMIT ?`
        )
        .all(batchId, batchId, branchId, branchId, limit) as unknown as PlayRow[];

      const scoped =
        user.role === 'OWNER' ? rows : rows.filter((r) => user.branchIds.includes(r.branch_id));
      res.json({ plays: scoped.map((p) => serializePlay(sqlite, p)) });
    } catch (err) {
      handleError(res, err);
    }
  });

  app.get('/api/scratch/plays/:id', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      expireStaleScratchReservations(sqlite);
      const playId = Number(req.params.id);
      const play = sqlite
        .prepare('SELECT * FROM scratch_plays WHERE id = ?')
        .get(playId) as unknown as PlayRow | undefined;
      if (!play) return res.status(404).json({ error: 'Play record not found.' });
      assertBranchAccess(req.authUser!, play.branch_id);
      res.json({ play: serializePlay(sqlite, play) });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ---------------------------------------------------------------------------
  // YOUTH, ADULT & CONSOLIDATED SCRATCH REPORTS + FORMULA-SAFE CSV
  // ---------------------------------------------------------------------------
  function buildScratchReport(req: AuthedRequest) {
    const user = req.authUser!;
    const branchId = req.query.branchId ? Number(req.query.branchId) : null;
    const category =
      req.query.category === 'YOUTH' || req.query.category === 'ADULT' ? req.query.category : null;
    const dateFrom = typeof req.query.dateFrom === 'string' && req.query.dateFrom ? req.query.dateFrom : null;
    const dateTo = typeof req.query.dateTo === 'string' && req.query.dateTo ? req.query.dateTo : null;

    if (branchId) assertBranchAccess(user, branchId);

    const plays = sqlite
      .prepare(
        `SELECT sp.*, b.batch_code, b.name AS batch_name, br.name AS branch_name
         FROM scratch_plays sp
         JOIN scratch_batches b ON b.id = sp.batch_id
         JOIN branches br ON br.id = sp.branch_id
         WHERE sp.status IN ('PAID', 'REVEALED', 'CLAIMED', 'REFUNDED')
           AND (? IS NULL OR sp.branch_id = ?)
           AND (? IS NULL OR sp.category_snapshot = ?)
           AND (? IS NULL OR substr(sp.created_at, 1, 10) >= ?)
           AND (? IS NULL OR substr(sp.created_at, 1, 10) <= ?)
         ORDER BY sp.id DESC`
      )
      .all(
        branchId,
        branchId,
        category,
        category,
        dateFrom,
        dateFrom,
        dateTo,
        dateTo
      ) as unknown as Array<
      PlayRow & { batch_code: string; batch_name: string; branch_name: string }
    >;

    const scoped =
      user.role === 'OWNER' ? plays : plays.filter((p) => user.branchIds.includes(p.branch_id));

    const summarize = (list: typeof scoped) => {
      let grossC = 0;
      let refundsC = 0;
      let rewardCostC = 0;
      let singles = 0;
      let packages3 = 0;
      let wins = 0;
      let santaBonuses = 0;
      let consolations = 0;
      let lossesNoReward = 0;
      let claimed = 0;

      for (const p of list) {
        if (p.status === 'REFUNDED') {
          refundsC += p.price_centavos;
          continue;
        }
        grossC += p.price_centavos;
        rewardCostC += p.reward_total_cost_centavos;
        if (p.play_mode === 'PACKAGE_3') packages3 += 1;
        else singles += 1;
        if (p.outcome_type === 'WIN') wins += 1;
        else if (p.outcome_type === 'SANTA_BONUS') santaBonuses += 1;
        else if (p.outcome_type === 'LOSS_CONSOLATION') consolations += 1;
        else lossesNoReward += 1;
        if (p.status === 'CLAIMED') claimed += 1;
      }
      const totalPlays = singles + packages3;
      const netRevC = grossC - refundsC;
      const grossContributionC = netRevC - rewardCostC;
      const maxRewardBudgetC = Math.round(netRevC * 0.6);
      const rewardRatioPct = netRevC > 0 ? Math.round((rewardCostC / netRevC) * 10000) / 100 : 0;
      const marginPct =
        netRevC > 0 ? Math.round((grossContributionC / netRevC) * 10000) / 100 : 0;
      const actualWinRatePct =
        totalPlays > 0 ? Math.round(((wins + santaBonuses) / totalPlays) * 10000) / 100 : 0;

      return {
        totalPlays,
        singles,
        packages3,
        circlesSold: singles + packages3 * 3,
        wins,
        santaBonuses,
        consolations,
        lossesNoReward,
        claimed,
        actualWinRatePercent: actualWinRatePct,
        grossSales: fromCentavos(grossC),
        refunds: fromCentavos(refundsC),
        netRevenue: fromCentavos(netRevC),
        rewardCost: fromCentavos(rewardCostC),
        maxRewardBudget60: fromCentavos(maxRewardBudgetC),
        rewardRatioPercent: rewardRatioPct,
        contributionBeforeOpEx: fromCentavos(grossContributionC),
        contributionMarginPercent: marginPct,
      };
    };

    return {
      consolidated: summarize(scoped),
      byCategory: {
        ADULT: summarize(scoped.filter((p) => p.category_snapshot === 'ADULT')),
        YOUTH: summarize(scoped.filter((p) => p.category_snapshot === 'YOUTH')),
      },
      rows: scoped.slice(0, 200),
    };
  }

  app.get(
    '/api/scratch/reports',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const report = buildScratchReport(req);
        res.json({
          consolidated: report.consolidated,
          byCategory: report.byCategory,
          recentPlays: report.rows.slice(0, 50).map((p) => ({
            playCode: p.play_code,
            batchCode: p.batch_code,
            batchName: p.batch_name,
            branchName: p.branch_name,
            category: p.category_snapshot,
            playMode: p.play_mode,
            status: p.status,
            price: fromCentavos(p.price_centavos),
            outcomeType: p.outcome_type,
            rewardName: p.reward_name_snapshot,
            rewardCost: fromCentavos(p.reward_total_cost_centavos),
            createdAt: p.created_at,
          })),
        });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  app.get(
    '/api/scratch/reports/export.csv',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const report = buildScratchReport(req);
        const csv = buildCsvReport(
          [
            'Play Code',
            'Date',
            'Branch',
            'Batch',
            'Category',
            'Mode',
            'Status',
            'Price (PHP)',
            'Outcome',
            'Reward',
            'Reward Cost (PHP)',
          ],
          report.rows.map((p) => [
            p.play_code,
            p.created_at,
            p.branch_name,
            p.batch_code,
            p.category_snapshot,
            p.play_mode,
            p.status,
            fromCentavos(p.price_centavos).toFixed(2),
            p.outcome_type ?? '',
            p.reward_name_snapshot,
            fromCentavos(p.reward_total_cost_centavos).toFixed(2),
          ])
        );
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="scratch-to-reveal-report.csv"');
        res.send(csv);
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  // ---------------------------------------------------------------------------
  // SEPARATE LUCKY SCRATCH & SANTA BONUS WHEEL PRIZE PHOTO MANAGEMENT
  // ---------------------------------------------------------------------------
  app.get(
    '/api/scratch/prize-photos',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const requestedBranchId = req.query.branchId ? Number(req.query.branchId) : null;
        if (requestedBranchId) assertBranchAccess(user, requestedBranchId);

        const rows = sqlite
          .prepare(
            `SELECT sbp.id AS prize_id, sbp.batch_id, sbp.pool_type, sbp.product_id,
                    sbp.name, sbp.color_hex, sbp.image_url AS prize_image_url,
                    sbp.total_quantity, sbp.remaining_quantity,
                    b.name AS batch_name, b.status AS batch_status, b.branch_id,
                    br.name AS branch_name, br.code AS branch_code,
                    COALESCE(p.image_url, '') AS catalog_image_url
             FROM scratch_batch_prizes sbp
             JOIN scratch_batches b ON b.id = sbp.batch_id
             JOIN branches br ON br.id = b.branch_id
             LEFT JOIN products p ON p.id = sbp.product_id
             WHERE b.status IN ('ACTIVE', 'APPROVED', 'REVIEW', 'DRAFT')
               AND (? IS NULL OR b.branch_id = ?)
             ORDER BY CASE b.status WHEN 'ACTIVE' THEN 0 WHEN 'APPROVED' THEN 1 WHEN 'REVIEW' THEN 2 ELSE 3 END,
                      b.id DESC, sbp.sort_order ASC, sbp.id ASC`
          )
          .all(requestedBranchId, requestedBranchId) as unknown as Array<{
          prize_id: number;
          batch_id: number;
          pool_type: 'MAIN' | 'SANTA_WHEEL';
          product_id: number | null;
          name: string;
          color_hex: string;
          prize_image_url: string;
          total_quantity: number;
          remaining_quantity: number;
          batch_name: string;
          batch_status: string;
          branch_id: number;
          branch_name: string;
          branch_code: string;
          catalog_image_url: string;
        }>;

        const scoped =
          user.role === 'OWNER'
            ? rows
            : rows.filter((r) => user.branchIds.includes(r.branch_id));

        const serialize = (r: (typeof scoped)[number]) => ({
          prizeId: r.prize_id,
          batchId: r.batch_id,
          batchName: r.batch_name,
          batchStatus: r.batch_status,
          branchId: r.branch_id,
          branchName: r.branch_name,
          branchCode: r.branch_code,
          poolType: r.pool_type,
          productId: r.product_id,
          name: r.name,
          colorHex: r.color_hex,
          remainingQuantity: r.remaining_quantity,
          totalQuantity: r.total_quantity,
          customImageUrl: r.prize_image_url || '',
          catalogImageUrl: r.catalog_image_url || '',
          effectiveImageUrl: r.prize_image_url || r.catalog_image_url || '',
        });

        res.json({
          luckyScratch: scoped.filter((r) => r.pool_type === 'MAIN').map(serialize),
          santaWheel: scoped.filter((r) => r.pool_type === 'SANTA_WHEEL').map(serialize),
        });
      } catch (err) {
        handleError(res, err);
      }
    }
  );

  const updatePrizePhotoSchema = z.object({
    imageUrl: z.string().max(1_500_000),
  });

  app.patch(
    '/api/scratch/prize-photos/:prizeId',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const prizeId = Number(req.params.prizeId);
        if (!Number.isInteger(prizeId) || prizeId <= 0) {
          return res.status(400).json({ error: 'Invalid prize ID.' });
        }
        const parsed = updatePrizePhotoSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid photo payload.' });
        }

        const imgCheck = validateSafeImageUrl(parsed.data.imageUrl);
        if (!imgCheck.ok) {
          return res.status(400).json({ error: imgCheck.error });
        }

        const existing = sqlite
          .prepare(
            `SELECT sbp.id, sbp.batch_id, sbp.pool_type, sbp.name, b.branch_id
             FROM scratch_batch_prizes sbp
             JOIN scratch_batches b ON b.id = sbp.batch_id
             WHERE sbp.id = ?`
          )
          .get(prizeId) as
          | {
              id: number;
              batch_id: number;
              pool_type: 'MAIN' | 'SANTA_WHEEL';
              name: string;
              branch_id: number;
            }
          | undefined;

        if (!existing) {
          return res.status(404).json({ error: 'Prize item not found.' });
        }

        const user = req.authUser!;
        assertBranchAccess(user, existing.branch_id);

        sqlite
          .prepare('UPDATE scratch_batch_prizes SET image_url = ? WHERE id = ?')
          .run(imgCheck.value, prizeId);

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: existing.branch_id,
          action: 'PRIZE_PHOTO_UPDATED',
          entityType: 'SCRATCH_BATCH_PRIZE',
          entityId: prizeId,
          details: `Updated ${existing.pool_type === 'SANTA_WHEEL' ? 'Santa Bonus Wheel' : 'Lucky Scratch'} photo for "${existing.name}".`,
        });

        broadcastAppEvent(['games', 'inventory'], `/api/scratch/prize-photos/${prizeId}`);
        res.json({
          ok: true,
          prizeId,
          poolType: existing.pool_type,
          imageUrl: imgCheck.value,
        });
      } catch (err) {
        handleError(res, err);
      }
    }
  );
}
