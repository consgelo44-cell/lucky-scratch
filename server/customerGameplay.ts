import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { fromCentavos } from '../src/shared/financeHelpers.ts';
import {
  CUSTOMER_DEFAULT_INSTRUCTIONS,
  CUSTOMER_DISCLOSURE_VERBATIM,
  CUSTOMER_LOSING_MESSAGE,
  CUSTOMER_PACKAGE_CIRCLES_COUNT,
  CUSTOMER_PACKAGE_PRICE_CENTAVOS,
  CUSTOMER_PACKAGE_PRICE_PESOS,
  buildPrizeArtworkSvgUri,
  canCustomerTransition,
  validateCustomerScratchStage,
  type CustomerCircleSlotView,
  type CustomerPaymentChannel,
  type CustomerPlaySessionView,
  type CustomerSantaSpinView,
  type CustomerSelectedStageView,
  type CustomerSessionState,
  type PublicBranchGameplayInfo,
  type PublicPrizeShowcaseItem,
} from '../src/shared/customerGameplay.ts';
import { runInTransaction, type AppDatabase } from './db.ts';
import { broadcastAppEvent } from './events.ts';
import { mapPaymentMethodToAccount, postLedgerEntry } from './financeLedger.ts';
import {
  assertBranchAccess,
  createAuthMiddleware,
  createPersistentRateLimiter,
  requireRole,
  writeAuditLog,
  type AuthedRequest,
} from './security.ts';
import { assertBranchCashierPinIfLocked } from './spinLock.ts';

interface CustomerSessionRow {
  id: number;
  session_token: string;
  branch_id: number;
  batch_id: number;
  game_set_id: number;
  state: CustomerSessionState;
  payment_channel: CustomerPaymentChannel;
  payment_reference: string;
  provider_checkout_id: string | null;
  provider_payment_id: string | null;
  provider_checkout_url: string | null;
  idempotency_key: string;
  amount_centavos: number;
  payment_id: number | null;
  authorized_by_user_id: number | null;
  authorized_at: string | null;
  selected_circle_ids_json: string;
  circle_stages_json: string;
  winning_slot_index: number | null;
  outcome_type: 'WIN' | 'SANTA_BONUS' | 'LOSS_NO_REWARD' | null;
  prize_id: number | null;
  reward_product_id: number | null;
  reward_name_snapshot: string;
  reward_image_url_snapshot: string;
  reward_unit_cost_centavos: number;
  stage_completed: number;
  santa_spin_id: number | null;
  claim_code: string | null;
  claimed_at: string | null;
  claimed_by_user_id: number | null;
  expires_at: string;
  refunded_at: string | null;
  created_at: string;
  updated_at: string;
}

const CIRCLE_SESSION_HOLD_SECONDS = 15 * 60;

function getOrInitCircleTokenSecret(sqlite: DatabaseSync): Buffer {
  const envSecret = process.env.CUSTOMER_CIRCLE_TOKEN_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  const existing = sqlite
    .prepare("SELECT value FROM system_settings WHERE key = 'circle_token_secret'")
    .get() as { value: string } | undefined;
  if (existing?.value && existing.value.length >= 32) {
    return crypto.createHash('sha256').update(existing.value).digest();
  }
  const generated = crypto.randomBytes(32).toString('hex');
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO system_settings (key, value) VALUES ('circle_token_secret', ?)`
    )
    .run(generated);
  const row = sqlite
    .prepare("SELECT value FROM system_settings WHERE key = 'circle_token_secret'")
    .get() as { value: string };
  return crypto.createHash('sha256').update(row.value).digest();
}

function sealCircleToken(key: Buffer, batchId: number, circleId: number): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const payload = Buffer.from(`${batchId}:${circleId}`, 'utf8');
  const enc = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64url');
}

function openCircleToken(
  key: Buffer,
  expectedBatchId: number,
  token: string
): number | null {
  try {
    const raw = Buffer.from(token, 'base64url');
    if (raw.length < 29) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const enc = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    const [bStr, cStr] = dec.split(':');
    const bId = Number(bStr);
    const cId = Number(cStr);
    if (!Number.isInteger(bId) || bId !== expectedBatchId || !Number.isInteger(cId) || cId <= 0) {
      return null;
    }
    return cId;
  } catch {
    return null;
  }
}

function getBranchPlayableContext(sqlite: DatabaseSync, branchCodeOrToken: string) {
  const cleanCode = branchCodeOrToken.trim();
  const branch = sqlite
    .prepare(
      `SELECT id, code, name, address, status, qr_token
       FROM branches
       WHERE upper(code) = upper(?) OR upper(qr_token) = upper(?)
       LIMIT 1`
    )
    .get(cleanCode, cleanCode) as
    | {
        id: number;
        code: string;
        name: string;
        address: string;
        status: 'ACTIVE' | 'PAUSED' | 'CLOSED';
        qr_token: string | null;
      }
    | undefined;

  if (!branch) return null;

  const settingsRows = sqlite
    .prepare(
      `SELECT key, value FROM system_settings WHERE key IN ('business_name', 'emergency_paused', 'emergency_pause_reason')`
    )
    .all() as { key: string; value: string }[];
  const settingsMap = new Map(settingsRows.map((s) => [s.key, s.value]));
  const businessName = settingsMap.get('business_name') || 'Roletang Swerte';
  const emergencyPaused = settingsMap.get('emergency_paused') === 'true';
  const emergencyPauseReason = settingsMap.get('emergency_pause_reason') || '';

  const today = new Date().toISOString().slice(0, 10);
  const legalRow = sqlite
    .prepare(
      `SELECT id FROM legal_authorizations
       WHERE status = 'VERIFIED'
         AND valid_from <= ? AND valid_until >= ?
         AND (branch_id = ? OR branch_id IS NULL)
       ORDER BY branch_id DESC, id DESC LIMIT 1`
    )
    .get(today, today, branch.id) as { id: number } | undefined;

  // Prefer ACTIVE ADULT board, or legally verified YOUTH board
  const activeBatches = sqlite
    .prepare(
      `SELECT b.*, gs.category, gs.legal_verified, gs.reveal_threshold_percent, gs.package3_enabled
       FROM scratch_batches b
       JOIN scratch_game_sets gs ON gs.id = b.game_set_id
       WHERE b.branch_id = ? AND b.status = 'ACTIVE' AND gs.package3_enabled = 1
       ORDER BY CASE WHEN gs.category = 'ADULT' THEN 0 ELSE 1 END, b.id DESC`
    )
    .all(branch.id) as Array<{
    id: number;
    game_set_id: number;
    branch_id: number;
    name: string;
    total_circles: number;
    santa_bonus_enabled: number;
    santa_trigger_count: number;
    published_rules_text: string;
    category: 'ADULT' | 'YOUTH';
    legal_verified: number;
    reveal_threshold_percent: number;
    package3_enabled: number;
  }>;

  const usableBatch = activeBatches.find(
    (b) => b.category === 'ADULT' || Number(b.legal_verified) === 1
  );

  let unavailableReason: string | null = null;
  if (emergencyPaused) {
    unavailableReason = emergencyPauseReason || 'Game play is temporarily paused by Super Admin.';
  } else if (branch.status !== 'ACTIVE') {
    unavailableReason = `${branch.name} is currently ${branch.status.toLowerCase()}.`;
  } else if (!legalRow) {
    unavailableReason = 'A verified branch legal authorization permit is required before paid play.';
  } else if (!usableBatch) {
    unavailableReason =
      activeBatches.length > 0
        ? 'The active Youth board requires Super Admin legal verification before customer play.'
        : 'No active Scratch-to-Reveal board is currently open at this branch.';
  }

  let availableCircles = 0;
  let standardPrizes: PublicPrizeShowcaseItem[] = [];
  let santaBonusPrizes: PublicPrizeShowcaseItem[] = [];

  if (usableBatch) {
    const availRow = sqlite
      .prepare(
        `SELECT COUNT(*) as cnt FROM scratch_circles WHERE batch_id = ? AND status = 'AVAILABLE'`
      )
      .get(usableBatch.id) as { cnt: number };
    availableCircles = Number(availRow?.cnt ?? 0);

    if (availableCircles < CUSTOMER_PACKAGE_CIRCLES_COUNT && !unavailableReason) {
      unavailableReason = 'Fewer than 3 mystery circles remain on the current board.';
    }

    const prizeRows = sqlite
      .prepare(
        `SELECT sbp.id, sbp.pool_type, sbp.product_id, sbp.name, sbp.color_hex,
                sbp.image_url as prize_image_url,
                sbp.total_quantity, sbp.remaining_quantity,
                p.description as prod_description, p.image_url as prod_image_url,
                p.category as prod_category, p.is_active as prod_active,
                COALESCE(inv.quantity - inv.reserved_quantity, 0) as branch_avail_stock
         FROM scratch_batch_prizes sbp
         LEFT JOIN products p ON p.id = sbp.product_id
         LEFT JOIN inventory inv
           ON inv.product_id = sbp.product_id
          AND inv.location_type = 'BRANCH'
          AND inv.location_id = ?
         WHERE sbp.batch_id = ?
           AND sbp.remaining_quantity > 0
         ORDER BY sbp.sort_order ASC, sbp.id ASC`
      )
      .all(branch.id, usableBatch.id) as Array<{
      id: number;
      pool_type: 'MAIN' | 'SANTA_WHEEL';
      product_id: number | null;
      name: string;
      color_hex: string;
      prize_image_url: string | null;
      total_quantity: number;
      remaining_quantity: number;
      prod_description: string | null;
      prod_image_url: string | null;
      prod_category: string | null;
      prod_active: number | null;
      branch_avail_stock: number;
    }>;

    for (const pr of prizeRows) {
      // Strictly hide inactive products, consolation products, and out-of-stock products
      if (pr.product_id !== null) {
        if (Number(pr.prod_active ?? 1) !== 1) continue;
        if ((pr.prod_category ?? '').trim().toLowerCase() === 'consolation') continue;
        if (Number(pr.branch_avail_stock) <= 0) continue;
      }

      const isSanta = pr.pool_type === 'SANTA_WHEEL';
      if (isSanta && Number(usableBatch.santa_bonus_enabled) !== 1) continue;

      const fallbackImg = buildPrizeArtworkSvgUri({
        title: pr.name,
        subtitle: isSanta ? 'Santa Bonus Prize' : 'Approved Scratch Prize',
        bgStart: pr.color_hex || (isSanta ? '#DC2626' : '#0D9488'),
        bgEnd: isSanta ? '#991B1B' : '#0F172A',
        badgeText: isSanta ? 'SANTA BONUS' : 'WIN PRIZE',
      });

      const resolvedImage =
        (pr.prize_image_url ?? '').trim() ||
        (pr.prod_image_url ?? '').trim() ||
        fallbackImg;

      const item: PublicPrizeShowcaseItem = {
        id: Number(pr.id),
        productId: pr.product_id ? Number(pr.product_id) : null,
        name: String(pr.name),
        description:
          (pr.prod_description ?? '').trim() ||
          (isSanta
            ? 'Santa icon spin reward.'
            : 'Verified branch prize.'),
        imageUrl: resolvedImage,
        colorHex: String(pr.color_hex || '#0D9488'),
        remainingQuantity: Number(pr.remaining_quantity),
        totalQuantity: Number(pr.total_quantity),
        poolType: pr.pool_type,
      };

      if (isSanta) {
        santaBonusPrizes.push(item);
      } else {
        standardPrizes.push(item);
      }
    }
  }

  return {
    branch,
    businessName,
    emergencyPaused,
    emergencyPauseReason,
    usableBatch: usableBatch ?? null,
    availableCircles,
    unavailableReason,
    standardPrizes,
    santaBonusPrizes,
  };
}

function buildPublicInfoDto(
  ctx: NonNullable<ReturnType<typeof getBranchPlayableContext>>
): PublicBranchGameplayInfo {
  const paymongoConfigured = Boolean(process.env.PAYMONGO_SECRET_KEY?.trim());
  return {
    branch: {
      id: ctx.branch.id,
      code: ctx.branch.code,
      name: ctx.branch.name,
      address: ctx.branch.address,
      status: ctx.branch.status,
    },
    businessName: ctx.businessName,
    emergencyPaused: ctx.emergencyPaused,
    emergencyPauseReason: ctx.emergencyPauseReason,
    playable: ctx.unavailableReason === null && ctx.usableBatch !== null,
    unavailableReason: ctx.unavailableReason,
    activeBoard: ctx.usableBatch
      ? {
          batchId: ctx.usableBatch.id,
          batchName: ctx.usableBatch.name,
          category: ctx.usableBatch.category,
          totalCircles: Number(ctx.usableBatch.total_circles),
          availableCircles: ctx.availableCircles,
          packagePricePesos: CUSTOMER_PACKAGE_PRICE_PESOS,
          circlesPerPackage: CUSTOMER_PACKAGE_CIRCLES_COUNT,
          revealThresholdPercent: Number(ctx.usableBatch.reveal_threshold_percent || 55),
          santaBonusEnabled:
            Number(ctx.usableBatch.santa_bonus_enabled) === 1 &&
            ctx.santaBonusPrizes.length > 0,
          publishedRulesText:
            ctx.usableBatch.published_rules_text || CUSTOMER_DISCLOSURE_VERBATIM,
        }
      : null,
    standardPrizes: ctx.standardPrizes,
    santaBonusPrizes: ctx.santaBonusPrizes,
    santaWheelSlices: ctx.santaBonusPrizes.map((p) => ({
      id: p.id,
      name: p.name,
      colorHex: p.colorHex,
      remainingQuantity: p.remainingQuantity,
      imageUrl: p.imageUrl,
    })),
    disclosureText: CUSTOMER_DISCLOSURE_VERBATIM,
    instructions: CUSTOMER_DEFAULT_INSTRUCTIONS,
    paymentCapabilities: {
      onlinePaymongoEnabled: paymongoConfigured,
      cashierCounterEnabled: true,
    },
  };
}

function formatCustomerSessionDto(
  sqlite: DatabaseSync,
  key: Buffer,
  session: CustomerSessionRow
): CustomerPlaySessionView {
  const branchRow = sqlite
    .prepare('SELECT code, name FROM branches WHERE id = ?')
    .get(session.branch_id) as { code: string; name: string } | undefined;
  const gameSetRow = sqlite
    .prepare('SELECT reveal_threshold_percent FROM scratch_game_sets WHERE id = ?')
    .get(session.game_set_id) as { reveal_threshold_percent: number } | undefined;

  let selectedCircleIds: number[] = [];
  try {
    selectedCircleIds = JSON.parse(session.selected_circle_ids_json || '[]') as number[];
  } catch {
    selectedCircleIds = [];
  }

  const selectedSlots: CustomerSelectedStageView[] = [];
  if (selectedCircleIds.length === CUSTOMER_PACKAGE_CIRCLES_COUNT) {
    const circleRows = sqlite
      .prepare(
        `SELECT id, status, display_outcome, display_label, scratch_progress
         FROM scratch_circles
         WHERE id IN (?, ?, ?) AND customer_session_id = ?`
      )
      .all(
        selectedCircleIds[0],
        selectedCircleIds[1],
        selectedCircleIds[2],
        session.id
      ) as Array<{
      id: number;
      status: string;
      display_outcome: 'WIN' | 'SANTA_BONUS' | 'LOSS' | null;
      display_label: string;
      scratch_progress: number;
    }>;
    const byId = new Map(circleRows.map((c) => [Number(c.id), c]));

    for (let idx = 0; idx < 3; idx++) {
      const cid = selectedCircleIds[idx];
      const cr = byId.get(cid);
      const isRevealed = cr?.status === 'REVEALED' || idx < Number(session.stage_completed);
      const unlocked =
        idx <= Number(session.stage_completed) &&
        !['PENDING_PAYMENT', 'PAYMENT_VERIFIED', 'AUTHORIZED', 'CIRCLE_SELECTION', 'EXPIRED', 'REFUNDED', 'REVERSED'].includes(
          session.state
        );
      // NEVER expose displayOutcome / displayLabel until the specific circle is actually revealed!
      selectedSlots.push({
        slotIndex: idx as 0 | 1 | 2,
        stageNumber: (idx + 1) as 1 | 2 | 3,
        circleToken: sealCircleToken(key, session.batch_id, cid),
        unlocked,
        isRevealed,
        scratchProgress: isRevealed ? 100 : Number(cr?.scratch_progress ?? 0),
        displayOutcome: isRevealed ? (cr?.display_outcome ?? 'LOSS') : null,
        displayLabel: isRevealed ? String(cr?.display_label ?? 'Try Again') : null,
        rewardImageUrl:
          isRevealed && cr?.display_outcome === 'WIN'
            ? session.reward_image_url_snapshot || null
            : null,
      });
    }
  }

  let spinView: CustomerSantaSpinView | null = null;
  if (session.santa_spin_id) {
    const sr = sqlite
      .prepare('SELECT * FROM customer_santa_spins WHERE id = ?')
      .get(session.santa_spin_id) as Record<string, unknown> | undefined;
    if (sr) {
      spinView = {
        id: Number(sr.id),
        spinCode: String(sr.spin_code),
        prizeId: sr.prize_id ? Number(sr.prize_id) : null,
        prizeName: String(sr.prize_name_snapshot),
        prizeImageUrl: String(sr.prize_image_url_snapshot ?? ''),
        colorHex: String(sr.color_hex),
        status: sr.status as 'SPUN' | 'CLAIMED',
        spunAt: String(sr.spun_at),
        claimedAt: sr.claimed_at ? String(sr.claimed_at) : null,
      };
    }
  }

  const allThreeScratched = Number(session.stage_completed) >= 3;
  const isFinalDone =
    session.state === 'COMPLETED' || session.state === 'SANTA_BONUS_COMPLETED';

  let outcomeSummary: CustomerPlaySessionView['outcomeSummary'] = null;
  if (allThreeScratched && isFinalDone) {
    if (session.outcome_type === 'WIN') {
      outcomeSummary = {
        outcomeType: 'WIN',
        rewardName: session.reward_name_snapshot,
        rewardImageUrl: session.reward_image_url_snapshot || null,
        claimCode: session.claim_code,
        claimedAt: session.claimed_at,
        message: `Congratulations! Show your claim code at the ${branchRow?.name ?? 'branch'} counter to receive your ${session.reward_name_snapshot}.`,
      };
    } else if (session.outcome_type === 'SANTA_BONUS') {
      outcomeSummary = {
        outcomeType: 'SANTA_BONUS',
        rewardName: spinView?.prizeName ?? session.reward_name_snapshot,
        rewardImageUrl: spinView?.prizeImageUrl || session.reward_image_url_snapshot || null,
        claimCode: session.claim_code,
        claimedAt: session.claimed_at,
        message: spinView
          ? `Santa Bonus Winner! Show claim code ${session.claim_code ?? spinView.spinCode} at the counter for your ${spinView.prizeName}.`
          : 'You unlocked the Santa Bonus Prize Wheel!',
      };
    } else {
      outcomeSummary = {
        outcomeType: 'LOSS_NO_REWARD',
        rewardName: null,
        rewardImageUrl: null,
        claimCode: null,
        claimedAt: null,
        message: CUSTOMER_LOSING_MESSAGE,
      };
    }
  }

  return {
    sessionToken: session.session_token,
    branchId: Number(session.branch_id),
    branchCode: String(branchRow?.code ?? ''),
    branchName: String(branchRow?.name ?? ''),
    batchId: Number(session.batch_id),
    state: session.state,
    paymentChannel: session.payment_channel,
    paymentReference: session.payment_reference,
    providerCheckoutUrl: session.provider_checkout_url,
    amountPesos: fromCentavos(Number(session.amount_centavos)),
    revealThresholdPercent: Number(gameSetRow?.reveal_threshold_percent ?? 55),
    selectedSlots,
    outcomeSummary,
    santaBonus: {
      triggered: session.outcome_type === 'SANTA_BONUS' && allThreeScratched,
      pendingSpin: session.state === 'SANTA_BONUS_PENDING',
      spin: spinView,
    },
    expiresAt: session.expires_at,
    createdAt: session.created_at,
    updatedAt: session.updated_at,
  };
}

function expireStaleCustomerSessions(sqlite: DatabaseSync): number {
  const nowIso = new Date().toISOString();
  const stale = sqlite
    .prepare(
      `SELECT id FROM customer_play_sessions
       WHERE state IN ('PENDING_PAYMENT', 'PAYMENT_VERIFIED', 'AUTHORIZED', 'CIRCLE_SELECTION')
         AND expires_at < ?`
    )
    .all(nowIso) as { id: number }[];
  if (stale.length === 0) return 0;

  return runInTransaction(sqlite, () => {
    let count = 0;
    const updStmt = sqlite.prepare(
      `UPDATE customer_play_sessions
       SET state = 'EXPIRED', updated_at = datetime('now')
       WHERE id = ? AND state IN ('PENDING_PAYMENT', 'PAYMENT_VERIFIED', 'AUTHORIZED', 'CIRCLE_SELECTION')`
    );
    for (const row of stale) {
      const res = updStmt.run(row.id);
      if (Number(res.changes) > 0) count++;
    }
    return count;
  });
}

function authorizeSessionPaymentTx(
  sqlite: DatabaseSync,
  params: {
    sessionId: number;
    paymentMethod: 'CASH' | 'GCASH' | 'OTHER';
    authorizedByUserId: number | null;
    providerPaymentId?: string | null;
  }
): CustomerSessionRow {
  const s = sqlite
    .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
    .get(params.sessionId) as CustomerSessionRow | undefined;
  if (!s) throw Object.assign(new Error('Customer session not found.'), { statusCode: 404 });

  if (
    s.state === 'CIRCLE_SELECTION' ||
    s.state === 'CIRCLE_SELECTION_CONFIRMED' ||
    s.state.startsWith('SCRATCH_STAGE_') ||
    s.state.startsWith('SANTA_BONUS_') ||
    s.state === 'COMPLETED'
  ) {
    return s;
  }

  if (s.state !== 'PENDING_PAYMENT' && s.state !== 'PAYMENT_VERIFIED' && s.state !== 'AUTHORIZED') {
    throw Object.assign(
      new Error(`Cannot verify payment while session is ${s.state}.`),
      { statusCode: 409 }
    );
  }

  if (!canCustomerTransition(s.state, 'AUTHORIZED') || !canCustomerTransition('AUTHORIZED', 'CIRCLE_SELECTION')) {
    throw Object.assign(new Error('Invalid session payment transition.'), { statusCode: 409 });
  }

  // Re-verify active board still has at least 3 circles available before accepting money
  const batchCheck = sqlite
    .prepare(
      `SELECT status FROM scratch_batches WHERE id = ?`
    )
    .get(s.batch_id) as { status: string } | undefined;
  const availCheck = sqlite
    .prepare(
      `SELECT COUNT(*) as cnt FROM scratch_circles WHERE batch_id = ? AND status = 'AVAILABLE'`
    )
    .get(s.batch_id) as { cnt: number };
  if (!batchCheck || batchCheck.status !== 'ACTIVE' || Number(availCheck?.cnt ?? 0) < 3) {
    throw Object.assign(
      new Error('The branch game board no longer has 3 open circles available.'),
      { statusCode: 409 }
    );
  }

  // Ensure valid actor user ID for payments / financial ledger foreign keys
  let actorUserId = params.authorizedByUserId;
  if (!actorUserId) {
    const fallbackOwner = sqlite
      .prepare("SELECT id FROM users WHERE role = 'OWNER' AND is_active = 1 ORDER BY id ASC LIMIT 1")
      .get() as { id: number } | undefined;
    actorUserId = fallbackOwner?.id ?? 1;
  }

  const openCashSession = sqlite
    .prepare("SELECT id FROM cash_sessions WHERE branch_id = ? AND status = 'OPEN' LIMIT 1")
    .get(s.branch_id) as { id: number } | undefined;

  const amountPesos = fromCentavos(Number(s.amount_centavos));
  const paymentId = Number(
    sqlite
      .prepare(
        `INSERT INTO payments (
           transaction_ref, branch_id, cashier_user_id, cash_session_id,
           amount, payment_method, status
         ) VALUES (?, ?, ?, ?, ?, ?, 'COMPLETED')`
      )
      .run(
        s.payment_reference,
        s.branch_id,
        actorUserId,
        openCashSession?.id ?? null,
        amountPesos,
        params.paymentMethod
      ).lastInsertRowid
  );

  postLedgerEntry(sqlite, {
    idempotencyKey: `cust_rev:${s.id}`,
    branchId: s.branch_id,
    entryType: 'REVENUE',
    accountType: mapPaymentMethodToAccount(params.paymentMethod),
    direction: 'INFLOW',
    amount: amountPesos,
    referenceNo: s.payment_reference,
    sourceTable: 'payments',
    sourceId: paymentId,
    description: `Customer QR ₱5 3-Circle Package (${s.payment_reference})`,
    recordedByUserId: actorUserId,
  });

  const nextExpiry = new Date(Date.now() + CIRCLE_SESSION_HOLD_SECONDS * 1000).toISOString();
  sqlite
    .prepare(
      `UPDATE customer_play_sessions
       SET state = 'CIRCLE_SELECTION',
           payment_id = ?,
           provider_payment_id = COALESCE(?, provider_payment_id),
           authorized_by_user_id = ?,
           authorized_at = datetime('now'),
           expires_at = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    )
    .run(paymentId, params.providerPaymentId ?? null, params.authorizedByUserId, nextExpiry, s.id);

  writeAuditLog(sqlite, {
    userId: params.authorizedByUserId,
    branchId: s.branch_id,
    action: 'CUSTOMER_PAYMENT_VERIFIED',
    entityType: 'CUSTOMER_PLAY_SESSION',
    entityId: s.id,
    details: `Verified ₱${amountPesos.toFixed(2)} via ${params.paymentMethod} (${s.payment_reference})`,
  });

  return sqlite
    .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
    .get(s.id) as unknown as CustomerSessionRow;
}

function refundOrReverseCustomerSessionTx(
  sqlite: DatabaseSync,
  params: {
    sessionId: number;
    actorUserId: number;
    targetState: 'REFUNDED' | 'REVERSED';
    reason: string;
  }
): CustomerSessionRow {
  const s = sqlite
    .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
    .get(params.sessionId) as CustomerSessionRow | undefined;
  if (!s) throw Object.assign(new Error('Customer session not found.'), { statusCode: 404 });

  if (s.state === 'REFUNDED' || s.state === 'REVERSED') {
    return s;
  }
  if (!canCustomerTransition(s.state, params.targetState)) {
    throw Object.assign(new Error(`Cannot mark ${s.state} session as ${params.targetState}.`), {
      statusCode: 409,
    });
  }

  // Release any unrevealed circles back to pool, or release unclaimed prize locks cleanly
  const circles = sqlite
    .prepare('SELECT id, status FROM scratch_circles WHERE customer_session_id = ?')
    .all(s.id) as { id: number; status: string }[];

  if (circles.length > 0 && Number(s.stage_completed) === 0) {
    sqlite
      .prepare(
        `UPDATE scratch_circles
         SET status = 'AVAILABLE',
             customer_session_id = NULL,
             display_outcome = NULL,
             display_label = '',
             scratch_progress = 0,
             revealed_at = NULL,
             updated_at = datetime('now')
         WHERE customer_session_id = ?`
      )
      .run(s.id);

    // Return unrevealed reserved prize quantity
    if (s.outcome_type === 'WIN' && s.prize_id) {
      sqlite
        .prepare(
          `UPDATE scratch_batch_prizes SET remaining_quantity = remaining_quantity + 1 WHERE id = ?`
        )
        .run(s.prize_id);
      if (s.reward_product_id) {
        sqlite
          .prepare(
            `UPDATE inventory
             SET reserved_quantity = MAX(0, reserved_quantity - 1), updated_at = datetime('now')
             WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
          )
          .run(s.branch_id, s.reward_product_id);
      }
    }
  } else if (!s.claimed_at && s.reward_product_id) {
    // Release unclaimed reservation
    sqlite
      .prepare(
        `UPDATE inventory
         SET reserved_quantity = MAX(0, reserved_quantity - 1), updated_at = datetime('now')
         WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
      )
      .run(s.branch_id, s.reward_product_id);
  }

  if (s.payment_id) {
    const payRow = sqlite
      .prepare('SELECT amount, payment_method, status FROM payments WHERE id = ?')
      .get(s.payment_id) as { amount: number; payment_method: string; status: string } | undefined;

    if (payRow && payRow.status === 'COMPLETED') {
      sqlite
        .prepare("UPDATE payments SET status = 'REFUNDED' WHERE id = ?")
        .run(s.payment_id);
      sqlite
        .prepare(
          `INSERT INTO refunds (payment_id, branch_id, amount, reason, approved_by_user_id)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(s.payment_id, s.branch_id, payRow.amount, params.reason, params.actorUserId);

      postLedgerEntry(sqlite, {
        idempotencyKey: `cust_refund:${s.id}`,
        branchId: s.branch_id,
        entryType: 'REFUND',
        accountType: mapPaymentMethodToAccount(payRow.payment_method),
        direction: 'OUTFLOW',
        amount: Math.abs(payRow.amount),
        referenceNo: s.payment_reference,
        sourceTable: 'payments',
        sourceId: s.payment_id,
        description: `${params.targetState} ₱5 QR Package (${s.payment_reference}): ${params.reason}`,
        recordedByUserId: params.actorUserId,
      });
    }
  }

  sqlite
    .prepare(
      `UPDATE customer_play_sessions
       SET state = ?, refunded_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ?`
    )
    .run(params.targetState, s.id);

  writeAuditLog(sqlite, {
    userId: params.actorUserId,
    branchId: s.branch_id,
    action: `CUSTOMER_SESSION_${params.targetState}`,
    entityType: 'CUSTOMER_PLAY_SESSION',
    entityId: s.id,
    details: `${params.targetState} session ${s.payment_reference}: ${params.reason}`,
  });

  return sqlite
    .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
    .get(s.id) as unknown as CustomerSessionRow;
}

export function verifyPaymongoSignatureHeader(params: {
  signatureHeader: string;
  rawBody: string | Buffer;
  webhookSecret: string;
  maxAgeSeconds?: number;
}): boolean {
  if (!params.signatureHeader || !params.webhookSecret) return false;
  const parts = Object.fromEntries(
    params.signatureHeader.split(',').map((kv) => {
      const idx = kv.indexOf('=');
      return idx > 0 ? [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()] : ['', ''];
    })
  );
  const timestamp = parts.t;
  const sig = parts.li || parts.te;
  if (!timestamp || !sig || !/^\d+$/.test(timestamp)) return false;

  if (params.maxAgeSeconds) {
    const tsSec = Number(timestamp);
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsSec) > params.maxAgeSeconds) return false;
  }

  const rawText =
    typeof params.rawBody === 'string'
      ? params.rawBody
      : params.rawBody.toString('utf8');
  const expectedHex = crypto
    .createHmac('sha256', params.webhookSecret)
    .update(`${timestamp}.${rawText}`)
    .digest('hex');

  const a = Buffer.from(sig.toLowerCase(), 'utf8');
  const b = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const checkoutSchema = z.object({
  channel: z.enum(['ONLINE_PAYMONGO', 'CASHIER_CASH']).default('CASHIER_CASH'),
  idempotencyKey: z.string().trim().min(6).max(120),
});

const selectCirclesSchema = z.object({
  circleTokens: z.array(z.string().trim().min(10).max(200)).length(3),
});

const scratchStageSchema = z.object({
  slotIndex: z.number().int().min(0).max(2),
  progress: z.number().min(0).max(100),
  forceReveal: z.boolean().optional(),
});

const redeemCustomerSchema = z.object({
  claimCode: z.string().trim().min(4).max(40),
});

const cashierConfirmSchema = z.object({
  paymentMethod: z.enum(['CASH', 'GCASH', 'OTHER']).default('CASH'),
  cashierPin: z.string().trim().min(4).max(8).optional(),
});

const refundCustomerSchema = z.object({
  reason: z.string().trim().min(3).max(200).default('Authorized counter refund'),
});

export function registerCustomerGameplayRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);
  const publicReadLimiter = createPersistentRateLimiter(sqlite, 'cust_pub_read', 180, 60_000);
  const publicActionLimiter = createPersistentRateLimiter(sqlite, 'cust_pub_act', 45, 60_000);
  const tokenSecretKey = getOrInitCircleTokenSecret(sqlite);

  // 1. Public Branch QR Entry Point
  app.get('/api/public/branch/:branchCode', publicReadLimiter, (req: Request, res: Response) => {
    expireStaleCustomerSessions(sqlite);
    const ctx = getBranchPlayableContext(sqlite, String(req.params.branchCode || ''));
    if (!ctx) {
      return res.status(404).json({ error: 'Branch QR page not found.' });
    }
    return res.json(buildPublicInfoDto(ctx));
  });

  // 2. Initiate ₱5 Package Checkout (Customer -> Online PayMongo OR Counter Payment Code)
  app.post(
    '/api/public/branch/:branchCode/checkout',
    publicActionLimiter,
    async (req: Request, res: Response) => {
      try {
        const data = checkoutSchema.parse(req.body ?? {});
        expireStaleCustomerSessions(sqlite);

        // Idempotent replay lookup
        const existingReplay = sqlite
          .prepare('SELECT * FROM customer_play_sessions WHERE idempotency_key = ?')
          .get(data.idempotencyKey) as CustomerSessionRow | undefined;
        if (existingReplay) {
          return res.status(200).json({
            alreadyCreated: true,
            session: formatCustomerSessionDto(sqlite, tokenSecretKey, existingReplay),
          });
        }

        const ctx = getBranchPlayableContext(sqlite, String(req.params.branchCode || ''));
        if (!ctx) return res.status(404).json({ error: 'Branch not found.' });
        if (ctx.unavailableReason || !ctx.usableBatch) {
          return res.status(409).json({
            error: ctx.unavailableReason || 'Branch game board is currently unavailable.',
          });
        }

        if (data.channel === 'ONLINE_PAYMONGO') {
          const paymongoSecret = process.env.PAYMONGO_SECRET_KEY?.trim();
          if (!paymongoSecret) {
            return res.status(503).json({
              error:
                'Online payment gateway is not configured on this server. Please select "Pay ₱5 at Cashier Counter" instead.',
            });
          }

          const sessionToken = crypto.randomBytes(24).toString('hex');
          const paymentRef = `PAY-${ctx.branch.code}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
          const appUrl =
            (process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`).replace(
              /\/+$/,
              ''
            );
          const returnUrl = `${appUrl}/play/${encodeURIComponent(ctx.branch.code)}?session=${encodeURIComponent(sessionToken)}`;

          const basicAuth = Buffer.from(`${paymongoSecret}:`).toString('base64');
          const pmRes = await fetch('https://api.paymongo.com/v1/checkout_sessions', {
            method: 'POST',
            headers: {
              Authorization: `Basic ${basicAuth}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              data: {
                attributes: {
                  send_email_receipt: false,
                  show_description: true,
                  show_line_items: true,
                  description: `${ctx.branch.name} - ₱5 Three-Circle Scratch Package`,
                  line_items: [
                    {
                      currency: 'PHP',
                      amount: CUSTOMER_PACKAGE_PRICE_CENTAVOS,
                      name: '3-Circle Scratch-to-Reveal Package',
                      quantity: 1,
                    },
                  ],
                  payment_method_types: ['gcash', 'paymaya', 'qrph', 'card'],
                  reference_number: paymentRef,
                  success_url: returnUrl,
                  cancel_url: returnUrl,
                  metadata: {
                    sessionToken,
                    paymentReference: paymentRef,
                    branchId: String(ctx.branch.id),
                    batchId: String(ctx.usableBatch.id),
                  },
                },
              },
            }),
          });

          if (!pmRes.ok) {
            return res.status(502).json({
              error:
                'Unable to reach PayMongo checkout right now. Please try Cashier Counter payment.',
            });
          }

          const pmJson = (await pmRes.json()) as {
            data?: { id?: string; attributes?: { checkout_url?: string } };
          };
          const checkoutId = pmJson.data?.id ?? null;
          const checkoutUrl = pmJson.data?.attributes?.checkout_url ?? null;
          if (!checkoutId || !checkoutUrl) {
            return res.status(502).json({ error: 'Invalid response from PayMongo checkout.' });
          }

          const expiresAt = new Date(
            Date.now() + CIRCLE_SESSION_HOLD_SECONDS * 1000
          ).toISOString();
          const created = runInTransaction(sqlite, () => {
            const sid = Number(
              sqlite
                .prepare(
                  `INSERT INTO customer_play_sessions (
                     session_token, branch_id, batch_id, game_set_id, state,
                     payment_channel, payment_reference, provider_checkout_id, provider_checkout_url,
                     idempotency_key, amount_centavos, expires_at
                   ) VALUES (?, ?, ?, ?, 'PENDING_PAYMENT', 'ONLINE_PAYMONGO', ?, ?, ?, ?, 500, ?)`
                )
                .run(
                  sessionToken,
                  ctx.branch.id,
                  ctx.usableBatch!.id,
                  ctx.usableBatch!.game_set_id,
                  paymentRef,
                  checkoutId,
                  checkoutUrl,
                  data.idempotencyKey,
                  expiresAt
                ).lastInsertRowid
            );
            return sqlite
              .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
              .get(sid) as unknown as CustomerSessionRow;
          });

          broadcastAppEvent(['play'], req.path);
          return res.status(201).json({
            alreadyCreated: false,
            session: formatCustomerSessionDto(sqlite, tokenSecretKey, created),
          });
        }

        // Cashier Cash / Counter Verification Flow (NEVER auto-paid)
        const sessionToken = crypto.randomBytes(24).toString('hex');
        const paymentRef = `PAY-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const expiresAt = new Date(Date.now() + CIRCLE_SESSION_HOLD_SECONDS * 1000).toISOString();

        const created = runInTransaction(sqlite, () => {
          const sid = Number(
            sqlite
              .prepare(
                `INSERT INTO customer_play_sessions (
                   session_token, branch_id, batch_id, game_set_id, state,
                   payment_channel, payment_reference, idempotency_key,
                   amount_centavos, expires_at
                 ) VALUES (?, ?, ?, ?, 'PENDING_PAYMENT', 'CASHIER_CASH', ?, ?, 500, ?)`
              )
              .run(
                sessionToken,
                ctx.branch.id,
                ctx.usableBatch!.id,
                ctx.usableBatch!.game_set_id,
                paymentRef,
                data.idempotencyKey,
                expiresAt
              ).lastInsertRowid
          );
          return sqlite
            .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
            .get(sid) as unknown as CustomerSessionRow;
        });

        broadcastAppEvent(['play'], req.path);
        return res.status(201).json({
          alreadyCreated: false,
          session: formatCustomerSessionDto(sqlite, tokenSecretKey, created),
        });
      } catch (err) {
        if (err instanceof z.ZodError) {
          return res.status(400).json({ error: err.issues[0]?.message || 'Invalid checkout input.' });
        }
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Unable to start customer checkout.',
        });
      }
    }
  );

  // 3. Payment Gateway Webhook (Signed HMAC-SHA256 + Raw Body + Idempotent)
  app.post('/api/payments/webhook', (req: Request & { rawBody?: Buffer }, res: Response) => {
    const webhookSecret = process.env.PAYMONGO_WEBHOOK_SECRET?.trim() ?? '';
    const sigHeader = String(req.headers['paymongo-signature'] ?? '');
    const rawPayload = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');

    const sigValid = verifyPaymongoSignatureHeader({
      signatureHeader: sigHeader,
      rawBody: rawPayload,
      webhookSecret,
      maxAgeSeconds: 300,
    });

    if (!sigValid) {
      return res.status(401).json({ error: 'Invalid or missing webhook signature.' });
    }

    const body = req.body as {
      data?: {
        id?: string;
        attributes?: {
          type?: string;
          data?: {
            id?: string;
            attributes?: {
              reference_number?: string;
              amount?: number;
              currency?: string;
              metadata?: { sessionToken?: string; paymentReference?: string };
            };
          };
        };
      };
    };

    const eventId = String(body?.data?.id || '');
    const eventType = String(body?.data?.attributes?.type || '');
    if (!eventId || !eventType) {
      return res.status(400).json({ error: 'Malformed webhook payload.' });
    }

    const innerObj = body?.data?.attributes?.data;
    const innerAttrs = innerObj?.attributes;
    const metadataReference = innerAttrs?.metadata?.paymentReference || '';
    const providerReference = innerAttrs?.reference_number || '';
    const referenceMismatch =
      Boolean(metadataReference) &&
      Boolean(providerReference) &&
      metadataReference !== providerReference;
    const refNumber = metadataReference || providerReference;
    const checkoutId = innerObj?.id || '';
    const sessionTokenMeta = innerAttrs?.metadata?.sessionToken || '';

    const dup = sqlite
      .prepare('SELECT id FROM payment_webhook_events WHERE event_id = ?')
      .get(eventId);
    if (dup) {
      return res.status(200).json({ ok: true, duplicate: true });
    }

    const result = runInTransaction(sqlite, () => {
      sqlite
        .prepare(
          `INSERT INTO payment_webhook_events (
             provider, event_id, event_type, payment_reference,
             signature_valid, payload_json, processed_status
           ) VALUES ('PAYMONGO', ?, ?, ?, 1, ?, 'PROCESSED')`
        )
        .run(eventId, eventType, refNumber || sessionTokenMeta, rawPayload.toString('utf8'));

      const session =
        refNumber && sessionTokenMeta && !referenceMismatch
          ? (sqlite
              .prepare(
                `SELECT * FROM customer_play_sessions
                 WHERE payment_reference = ? AND session_token = ?
                   AND payment_channel = 'ONLINE_PAYMONGO'
                 LIMIT 1`
              )
              .get(refNumber, sessionTokenMeta) as CustomerSessionRow | undefined)
          : undefined;

      if (!session) {
        return { matched: false };
      }

      if (eventType === 'checkout_session.payment.paid' || eventType === 'payment.paid') {
        if (
          !metadataReference ||
          !providerReference ||
          metadataReference !== providerReference ||
          metadataReference !== session.payment_reference
        ) {
          return { matched: true, status: 'PAYMENT_REFERENCE_MISMATCH' };
        }
        if (
          eventType === 'checkout_session.payment.paid' &&
          (!checkoutId || checkoutId !== session.provider_checkout_id)
        ) {
          return { matched: true, status: 'CHECKOUT_ID_MISMATCH' };
        }
        const paidAmount = Number(innerAttrs?.amount);
        const paidCurrency = String(innerAttrs?.currency ?? '').toUpperCase();
        if (
          !Number.isSafeInteger(paidAmount) ||
          paidAmount !== Number(session.amount_centavos) ||
          paidCurrency !== 'PHP'
        ) {
          return { matched: true, status: 'PAYMENT_DETAILS_MISMATCH' };
        }
        authorizeSessionPaymentTx(sqlite, {
          sessionId: session.id,
          paymentMethod: 'GCASH',
          authorizedByUserId: null,
          providerPaymentId: innerObj?.id ?? null,
        });
        return { matched: true, status: 'AUTHORIZED' };
      }

      if (eventType === 'payment.refunded' || eventType === 'chargeback.created') {
        const ownerRow = sqlite
          .prepare("SELECT id FROM users WHERE role = 'OWNER' AND is_active = 1 ORDER BY id ASC LIMIT 1")
          .get() as { id: number } | undefined;
        refundOrReverseCustomerSessionTx(sqlite, {
          sessionId: session.id,
          actorUserId: ownerRow?.id ?? 1,
          targetState: eventType === 'payment.refunded' ? 'REFUNDED' : 'REVERSED',
          reason: `Gateway webhook ${eventType} (${eventId})`,
        });
        return { matched: true, status: eventType };
      }

      return { matched: true, status: 'IGNORED_EVENT_TYPE' };
    });

    broadcastAppEvent(['play', 'finance'], req.path);
    return res.status(200).json({ ok: true, ...result });
  });

  // 4. Customer Session Read / Recovery
  app.get(
    '/api/public/sessions/:sessionToken',
    publicReadLimiter,
    (req: Request, res: Response) => {
      expireStaleCustomerSessions(sqlite);
      const token = String(req.params.sessionToken || '').trim();
      const row = sqlite
        .prepare('SELECT * FROM customer_play_sessions WHERE session_token = ?')
        .get(token) as CustomerSessionRow | undefined;
      if (!row) {
        return res.status(404).json({ error: 'Customer play session not found.' });
      }
      return res.json({
        session: formatCustomerSessionDto(sqlite, tokenSecretKey, row),
      });
    }
  );

  // 5. Paginated, Numberless 3,000-Circle Mystery Board
  app.get(
    '/api/public/sessions/:sessionToken/circles',
    publicReadLimiter,
    (req: Request, res: Response) => {
      expireStaleCustomerSessions(sqlite);
      const token = String(req.params.sessionToken || '').trim();
      const session = sqlite
        .prepare('SELECT * FROM customer_play_sessions WHERE session_token = ?')
        .get(token) as CustomerSessionRow | undefined;
      if (!session) {
        return res.status(404).json({ error: 'Customer session not found.' });
      }
      if (session.state !== 'CIRCLE_SELECTION') {
        return res.status(403).json({
          error:
            session.state === 'PENDING_PAYMENT'
              ? 'Please complete ₱5 payment before picking circles.'
              : `Circle selection is not active in state ${session.state}.`,
        });
      }

      const page = Math.max(1, Number(req.query.page || 1));
      const limit = Math.max(15, Math.min(120, Number(req.query.limit || 60)));

      const allCircles = sqlite
        .prepare(
          `SELECT id, status FROM scratch_circles WHERE batch_id = ?`
        )
        .all(session.batch_id) as { id: number; status: string }[];

      // Deterministically scramble row order by batch+session-independent hash so circle numbers/DB IDs cannot be inferred
      const scrambled = allCircles
        .map((c) => ({
          id: Number(c.id),
          available: c.status === 'AVAILABLE',
          sortHash: crypto
            .createHmac('sha256', tokenSecretKey)
            .update(`order:${session.batch_id}:${c.id}`)
            .digest('hex'),
        }))
        .sort((a, b) => (a.sortHash < b.sortHash ? -1 : 1));

      const totalCircles = scrambled.length;
      const availableCircles = scrambled.filter((c) => c.available).length;
      const totalPages = Math.max(1, Math.ceil(totalCircles / limit));
      const safePage = Math.min(page, totalPages);
      const start = (safePage - 1) * limit;
      const slice = scrambled.slice(start, start + limit);

      const slots: CustomerCircleSlotView[] = slice.map((c) => ({
        circleToken: sealCircleToken(tokenSecretKey, session.batch_id, c.id),
        status: c.available ? 'AVAILABLE' : 'TAKEN',
      }));

      return res.json({
        pagination: {
          page: safePage,
          limit,
          totalPages,
          totalCircles,
          availableCircles,
        },
        circles: slots,
      });
    }
  );

  // 6. Atomic Circle Selection + Package Outcome Assignment (ZERO outcome leaked yet!)
  app.post(
    '/api/public/sessions/:sessionToken/select-circles',
    publicActionLimiter,
    (req: Request, res: Response) => {
      try {
        const data = selectCirclesSchema.parse(req.body ?? {});
        const token = String(req.params.sessionToken || '').trim();
        expireStaleCustomerSessions(sqlite);

        const preSession = sqlite
          .prepare('SELECT * FROM customer_play_sessions WHERE session_token = ?')
          .get(token) as CustomerSessionRow | undefined;
        if (!preSession) {
          return res.status(404).json({ error: 'Customer session not found.' });
        }
        if (preSession.state === 'SCRATCH_STAGE_1' && preSession.selected_circle_ids_json !== '[]') {
          return res.status(200).json({
            alreadySelected: true,
            session: formatCustomerSessionDto(sqlite, tokenSecretKey, preSession),
          });
        }
        if (preSession.state !== 'CIRCLE_SELECTION') {
          return res.status(409).json({
            error: `Cannot select circles while session is in state ${preSession.state}.`,
          });
        }

        const circleIds: number[] = [];
        const seen = new Set<number>();
        for (const cTok of data.circleTokens) {
          const cid = openCircleToken(tokenSecretKey, preSession.batch_id, cTok);
          if (!cid) {
            return res.status(400).json({ error: 'Invalid or tampered circle token.' });
          }
          if (seen.has(cid)) {
            return res.status(400).json({ error: 'Please select 3 different circles.' });
          }
          seen.add(cid);
          circleIds.push(cid);
        }

        const updatedSession = runInTransaction(sqlite, () => {
          const s = sqlite
            .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
            .get(preSession.id) as unknown as CustomerSessionRow;
          if (s.state !== 'CIRCLE_SELECTION') {
            throw Object.assign(
              new Error(`Cannot select circles while session is ${s.state}.`),
              { statusCode: 409 }
            );
          }

          const batchRow = sqlite
            .prepare(
              `SELECT status, santa_bonus_enabled, santa_trigger_count
               FROM scratch_batches WHERE id = ?`
            )
            .get(s.batch_id) as
            | { status: string; santa_bonus_enabled: number; santa_trigger_count: number }
            | undefined;
          if (!batchRow || batchRow.status !== 'ACTIVE') {
            throw Object.assign(new Error('Board is no longer active.'), { statusCode: 409 });
          }

          const availBeforeRow = sqlite
            .prepare(
              `SELECT COUNT(*) as cnt FROM scratch_circles WHERE batch_id = ? AND status = 'AVAILABLE'`
            )
            .get(s.batch_id) as { cnt: number };
          const availableBefore = Number(availBeforeRow?.cnt ?? 0);
          if (availableBefore < 3) {
            throw Object.assign(new Error('Fewer than 3 circles remain available.'), {
              statusCode: 409,
            });
          }

          // Atomic lock on all 3 selected rows — rolls back cleanly if ANY was taken concurrently!
          const lockStmt = sqlite.prepare(
            `UPDATE scratch_circles
             SET status = 'SOLD',
                 customer_session_id = ?,
                 scratch_progress = 0,
                 updated_at = datetime('now')
             WHERE id = ? AND batch_id = ? AND status = 'AVAILABLE'`
          );
          for (const cid of circleIds) {
            const r = lockStmt.run(s.id, cid, s.batch_id);
            if (Number(r.changes) !== 1) {
              throw Object.assign(
                new Error('One of your selected circles was just picked by another customer. Please choose 3 fresh circles.'),
                { statusCode: 409 }
              );
            }
          }

          // Compute remaining package slots and draw outcome server-side
          const remainingPackageUnits = Math.max(1, Math.floor(availableBefore / 3));

          const eligibleMain = sqlite
            .prepare(
              `SELECT sbp.id, sbp.product_id, sbp.name, sbp.unit_cost_centavos,
                      sbp.remaining_quantity, sbp.weight,
                      COALESCE(NULLIF(sbp.image_url, ''), p.image_url, '') as prod_image_url,
                      COALESCE(p.is_active, 1) as prod_active,
                      LOWER(COALESCE(p.category, '')) as prod_category,
                      COALESCE(inv.quantity - inv.reserved_quantity, 0) as avail_stock
               FROM scratch_batch_prizes sbp
               LEFT JOIN products p ON p.id = sbp.product_id
               LEFT JOIN inventory inv
                 ON inv.product_id = sbp.product_id
                AND inv.location_type = 'BRANCH'
                AND inv.location_id = ?
               WHERE sbp.batch_id = ? AND sbp.pool_type = 'MAIN' AND sbp.remaining_quantity > 0`
            )
            .all(s.branch_id, s.batch_id) as Array<{
            id: number;
            product_id: number | null;
            name: string;
            unit_cost_centavos: number;
            remaining_quantity: number;
            weight: number;
            prod_image_url: string;
            prod_active: number;
            prod_category: string;
            avail_stock: number;
          }>;

          const activeMain = eligibleMain.filter(
            (p) =>
              Number(p.prod_active) === 1 &&
              p.prod_category !== 'consolation' &&
              (p.product_id === null || Number(p.avail_stock) > 0)
          );
          const totalMainRemaining = activeMain.reduce(
            (sum, p) => sum + Number(p.remaining_quantity),
            0
          );

          let remainingSantaTriggers = 0;
          if (Number(batchRow.santa_bonus_enabled) === 1 && Number(batchRow.santa_trigger_count) > 0) {
            const santaWheelAvailable = sqlite
              .prepare(
                `SELECT sbp.id, sbp.product_id,
                        COALESCE(p.is_active, 1) as prod_active,
                        COALESCE(inv.quantity - inv.reserved_quantity, 0) as avail_stock
                 FROM scratch_batch_prizes sbp
                 LEFT JOIN products p ON p.id = sbp.product_id
                 LEFT JOIN inventory inv
                   ON inv.product_id = sbp.product_id
                  AND inv.location_type = 'BRANCH'
                  AND inv.location_id = ?
                 WHERE sbp.batch_id = ? AND sbp.pool_type = 'SANTA_WHEEL' AND sbp.remaining_quantity > 0`
              )
              .all(s.branch_id, s.batch_id) as Array<{
              id: number;
              product_id: number | null;
              prod_active: number;
              avail_stock: number;
            }>;

            const hasValidSantaPrize = santaWheelAvailable.some(
              (p) =>
                Number(p.prod_active) === 1 &&
                (p.product_id === null || Number(p.avail_stock) > 0)
            );

            if (hasValidSantaPrize) {
              const usedStaffSanta = sqlite
                .prepare(
                  `SELECT COUNT(*) as cnt FROM scratch_plays
                   WHERE batch_id = ? AND outcome_type = 'SANTA_BONUS' AND status NOT IN ('EXPIRED','CANCELLED','REFUNDED')`
                )
                .get(s.batch_id) as { cnt: number };
              const usedCustSanta = sqlite
                .prepare(
                  `SELECT COUNT(*) as cnt FROM customer_play_sessions
                   WHERE batch_id = ? AND outcome_type = 'SANTA_BONUS' AND state NOT IN ('EXPIRED','REFUNDED','REVERSED')`
                )
                .get(s.batch_id) as { cnt: number };
              remainingSantaTriggers = Math.max(
                0,
                Number(batchRow.santa_trigger_count) -
                  Number(usedStaffSanta?.cnt ?? 0) -
                  Number(usedCustSanta?.cnt ?? 0)
              );
            }
          }

          const totalPoolSpan = Math.max(
            remainingPackageUnits,
            totalMainRemaining + remainingSantaTriggers
          );
          const draw = crypto.randomInt(0, totalPoolSpan);

          let outcomeType: 'WIN' | 'SANTA_BONUS' | 'LOSS_NO_REWARD' = 'LOSS_NO_REWARD';
          let winningSlotIndex: number | null = null;
          let prizeId: number | null = null;
          let rewardProductId: number | null = null;
          let rewardNameSnapshot = '';
          let rewardImageSnapshot = '';
          let rewardUnitCostCentavos = 0;
          let claimCode: string | null = null;

          if (draw < totalMainRemaining && activeMain.length > 0) {
            // Pick one prize weighted by remaining_quantity
            let cursor = crypto.randomInt(0, totalMainRemaining);
            let chosen = activeMain[0];
            for (const candidate of activeMain) {
              if (cursor < Number(candidate.remaining_quantity)) {
                chosen = candidate;
                break;
              }
              cursor -= Number(candidate.remaining_quantity);
            }
            outcomeType = 'WIN';
            winningSlotIndex = crypto.randomInt(0, 3);
            prizeId = Number(chosen.id);
            rewardProductId = chosen.product_id ? Number(chosen.product_id) : null;
            rewardNameSnapshot = chosen.name;
            rewardImageSnapshot =
              chosen.prod_image_url ||
              buildPrizeArtworkSvgUri({
                title: chosen.name,
                subtitle: 'Scratch Winner!',
                bgStart: '#059669',
                bgEnd: '#065F46',
                badgeText: 'WINNER',
              });
            rewardUnitCostCentavos = Number(chosen.unit_cost_centavos);
            claimCode = `CLM-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

            sqlite
              .prepare(
                `UPDATE scratch_batch_prizes SET remaining_quantity = remaining_quantity - 1 WHERE id = ?`
              )
              .run(prizeId);

            if (rewardProductId) {
              sqlite
                .prepare(
                  `UPDATE inventory
                   SET reserved_quantity = reserved_quantity + 1, updated_at = datetime('now')
                   WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
                )
                .run(s.branch_id, rewardProductId);
            }
          } else if (draw < totalMainRemaining + remainingSantaTriggers) {
            outcomeType = 'SANTA_BONUS';
            winningSlotIndex = crypto.randomInt(0, 3);
            rewardNameSnapshot = 'Santa Bonus Spin';
          } else {
            // Strictly ZERO consolation rewards on loss for customer gameplay
            outcomeType = 'LOSS_NO_REWARD';
          }

          // Persist outcome per circle slot inside DB — maximum 1 winning/santa slot per ₱5 package
          const circleUpd = sqlite.prepare(
            `UPDATE scratch_circles
             SET display_outcome = ?, display_label = ?, updated_at = datetime('now')
             WHERE id = ?`
          );
          for (let i = 0; i < 3; i++) {
            const cid = circleIds[i];
            if (outcomeType === 'WIN' && i === winningSlotIndex) {
              circleUpd.run('WIN', rewardNameSnapshot, cid);
            } else if (outcomeType === 'SANTA_BONUS' && i === winningSlotIndex) {
              circleUpd.run('SANTA_BONUS', 'Santa Bonus Wheel Spin!', cid);
            } else {
              circleUpd.run('LOSS', 'Better luck next time', cid);
            }
          }

          sqlite
            .prepare(
              `UPDATE customer_play_sessions
               SET state = 'SCRATCH_STAGE_1',
                   selected_circle_ids_json = ?,
                   winning_slot_index = ?,
                   outcome_type = ?,
                   prize_id = ?,
                   reward_product_id = ?,
                   reward_name_snapshot = ?,
                   reward_image_url_snapshot = ?,
                   reward_unit_cost_centavos = ?,
                   stage_completed = 0,
                   claim_code = ?,
                   updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(
              JSON.stringify(circleIds),
              winningSlotIndex,
              outcomeType,
              prizeId,
              rewardProductId,
              rewardNameSnapshot,
              rewardImageSnapshot,
              rewardUnitCostCentavos,
              claimCode,
              s.id
            );

          return sqlite
            .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
            .get(s.id) as unknown as CustomerSessionRow;
        });

        broadcastAppEvent(['play', 'inventory'], req.path);
        return res.status(200).json({
          alreadySelected: false,
          session: formatCustomerSessionDto(sqlite, tokenSecretKey, updatedSession),
        });
      } catch (err) {
        const status =
          err instanceof z.ZodError
            ? 400
            : (err as { statusCode?: number }).statusCode || 500;
        const msg =
          err instanceof z.ZodError
            ? err.issues[0]?.message || 'Select exactly 3 distinct valid circles.'
            : err instanceof Error
              ? err.message
              : 'Unable to lock selected circles.';
        return res.status(status).json({ error: msg });
      }
    }
  );

  // 7. Sequential Scratch Stage 1 -> 2 -> 3
  app.post(
    '/api/public/sessions/:sessionToken/scratch',
    publicActionLimiter,
    (req: Request, res: Response) => {
      try {
        const data = scratchStageSchema.parse(req.body ?? {});
        const token = String(req.params.sessionToken || '').trim();

        const updatedSession = runInTransaction(sqlite, () => {
          const s = sqlite
            .prepare('SELECT * FROM customer_play_sessions WHERE session_token = ?')
            .get(token) as CustomerSessionRow | undefined;
          if (!s) {
            throw Object.assign(new Error('Customer session not found.'), { statusCode: 404 });
          }

          const check = validateCustomerScratchStage(s.state, s.stage_completed, data.slotIndex);
          if (!check.ok) {
            const errMsg = 'error' in check ? check.error : 'Invalid scratch stage.';
            const errStatus = 'status' in check ? check.status : 409;
            throw Object.assign(new Error(errMsg), { statusCode: errStatus });
          }
          if (check.isAlreadyRevealedReplay) {
            return s;
          }

          const selectedIds = JSON.parse(s.selected_circle_ids_json || '[]') as number[];
          const circleId = selectedIds[data.slotIndex];
          if (!circleId) {
            throw Object.assign(new Error('Selected circle record missing.'), { statusCode: 409 });
          }

          const gameSetRow = sqlite
            .prepare('SELECT reveal_threshold_percent FROM scratch_game_sets WHERE id = ?')
            .get(s.game_set_id) as { reveal_threshold_percent: number } | undefined;
          const threshold = Number(gameSetRow?.reveal_threshold_percent ?? 55);
          const clampedProgress = Math.max(0, Math.min(100, Math.round(data.progress)));
          const shouldReveal = Boolean(data.forceReveal) || clampedProgress >= threshold;

          if (!shouldReveal) {
            sqlite
              .prepare(
                `UPDATE scratch_circles
                 SET scratch_progress = MAX(scratch_progress, ?), updated_at = datetime('now')
                 WHERE id = ? AND customer_session_id = ?`
              )
              .run(clampedProgress, circleId, s.id);
            return sqlite
              .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
              .get(s.id) as unknown as CustomerSessionRow;
          }

          sqlite
            .prepare(
              `UPDATE scratch_circles
               SET status = 'REVEALED',
                   scratch_progress = 100,
                   revealed_at = datetime('now'),
                   updated_at = datetime('now')
               WHERE id = ? AND customer_session_id = ?`
            )
            .run(circleId, s.id);

          const nextStageCompleted = data.slotIndex + 1;
          let nextState: CustomerSessionState;
          if (nextStageCompleted === 1) {
            nextState = 'SCRATCH_STAGE_2';
          } else if (nextStageCompleted === 2) {
            nextState = 'SCRATCH_STAGE_3';
          } else {
            nextState =
              s.outcome_type === 'SANTA_BONUS' ? 'SANTA_BONUS_PENDING' : 'COMPLETED';
          }

          sqlite
            .prepare(
              `UPDATE customer_play_sessions
               SET state = ?, stage_completed = ?, updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(nextState, nextStageCompleted, s.id);

          return sqlite
            .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
            .get(s.id) as unknown as CustomerSessionRow;
        });

        broadcastAppEvent(['play'], req.path);
        return res.json({
          session: formatCustomerSessionDto(sqlite, tokenSecretKey, updatedSession),
        });
      } catch (err) {
        const status =
          err instanceof z.ZodError
            ? 400
            : (err as { statusCode?: number }).statusCode || 500;
        const msg =
          err instanceof z.ZodError
            ? err.issues[0]?.message || 'Invalid scratch payload.'
            : err instanceof Error
              ? err.message
              : 'Unable to record scratch progress.';
        return res.status(status).json({ error: msg });
      }
    }
  );

  // 8. Conditional 1-Spin Santa Bonus Wheel (ONLY when SANTA_BONUS_PENDING)
  app.post(
    '/api/public/sessions/:sessionToken/santa-spin',
    publicActionLimiter,
    (req: Request, res: Response) => {
      try {
        const token = String(req.params.sessionToken || '').trim();
        let alreadySpun = false;

        const updatedSession = runInTransaction(sqlite, () => {
          const s = sqlite
            .prepare('SELECT * FROM customer_play_sessions WHERE session_token = ?')
            .get(token) as CustomerSessionRow | undefined;
          if (!s) {
            throw Object.assign(new Error('Customer session not found.'), { statusCode: 404 });
          }

          if (s.santa_spin_id) {
            alreadySpun = true;
            return s;
          }

          if (s.outcome_type !== 'SANTA_BONUS' || s.state !== 'SANTA_BONUS_PENDING') {
            throw Object.assign(
              new Error('Santa Bonus Wheel is only available after revealing a qualifying Santa icon.'),
              { statusCode: 409 }
            );
          }

          const candidates = sqlite
            .prepare(
              `SELECT sbp.*, COALESCE(NULLIF(sbp.image_url, ''), p.image_url, '') as prod_image_url,
                      COALESCE(p.is_active, 1) as prod_active,
                      COALESCE(inv.quantity - inv.reserved_quantity, 0) as avail_stock
               FROM scratch_batch_prizes sbp
               LEFT JOIN products p ON p.id = sbp.product_id
               LEFT JOIN inventory inv
                 ON inv.product_id = sbp.product_id
                AND inv.location_type = 'BRANCH'
                AND inv.location_id = ?
               WHERE sbp.batch_id = ? AND sbp.pool_type = 'SANTA_WHEEL' AND sbp.remaining_quantity > 0
               ORDER BY sbp.sort_order ASC, sbp.id ASC`
            )
            .all(s.branch_id, s.batch_id) as Array<{
            id: number;
            product_id: number | null;
            name: string;
            color_hex: string;
            unit_cost_centavos: number;
            remaining_quantity: number;
            weight: number;
            prod_image_url: string;
            prod_active: number;
            avail_stock: number;
          }>;

          const activeSanta = candidates.filter(
            (c) =>
              Number(c.prod_active) === 1 &&
              (c.product_id === null || Number(c.avail_stock) > 0)
          );
          if (activeSanta.length === 0) {
            throw Object.assign(
              new Error('No Santa Bonus Wheel prize inventory is currently available.'),
              { statusCode: 409 }
            );
          }

          const totalWeight = activeSanta.reduce(
            (sum, c) => sum + Math.max(1, Math.round(Number(c.weight) * Number(c.remaining_quantity) * 100)),
            0
          );
          let pick = crypto.randomInt(0, totalWeight);
          let chosen = activeSanta[0];
          for (const c of activeSanta) {
            const w = Math.max(1, Math.round(Number(c.weight) * Number(c.remaining_quantity) * 100));
            if (pick < w) {
              chosen = c;
              break;
            }
            pick -= w;
          }

          sqlite
            .prepare(
              `UPDATE scratch_batch_prizes SET remaining_quantity = remaining_quantity - 1 WHERE id = ?`
            )
            .run(chosen.id);

          if (chosen.product_id) {
            sqlite
              .prepare(
                `UPDATE inventory
                 SET reserved_quantity = reserved_quantity + 1, updated_at = datetime('now')
                 WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
              )
              .run(s.branch_id, chosen.product_id);
          }

          const spinCode = `SANTA-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
          const claimCode = `CLM-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
          const img =
            chosen.prod_image_url ||
            buildPrizeArtworkSvgUri({
              title: chosen.name,
              subtitle: 'Santa Bonus Winner!',
              bgStart: chosen.color_hex || '#DC2626',
              bgEnd: '#991B1B',
              badgeText: 'SANTA BONUS',
            });

          const spinId = Number(
            sqlite
              .prepare(
                `INSERT INTO customer_santa_spins (
                   customer_session_id, batch_id, branch_id, spin_code,
                   prize_id, product_id, prize_name_snapshot, prize_image_url_snapshot,
                   color_hex, unit_cost_centavos, status
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SPUN')`
              )
              .run(
                s.id,
                s.batch_id,
                s.branch_id,
                spinCode,
                chosen.id,
                chosen.product_id,
                chosen.name,
                img,
                chosen.color_hex || '#DC2626',
                Number(chosen.unit_cost_centavos)
              ).lastInsertRowid
          );

          sqlite
            .prepare(
              `UPDATE customer_play_sessions
               SET state = 'COMPLETED',
                   santa_spin_id = ?,
                   reward_product_id = ?,
                   reward_name_snapshot = ?,
                   reward_image_url_snapshot = ?,
                   reward_unit_cost_centavos = ?,
                   claim_code = ?,
                   updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(
              spinId,
              chosen.product_id,
              chosen.name,
              img,
              Number(chosen.unit_cost_centavos),
              claimCode,
              s.id
            );

          return sqlite
            .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
            .get(s.id) as unknown as CustomerSessionRow;
        });

        broadcastAppEvent(['play', 'inventory'], req.path);
        return res.status(alreadySpun ? 200 : 201).json({
          alreadySpun,
          session: formatCustomerSessionDto(sqlite, tokenSecretKey, updatedSession),
        });
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode || 500;
        return res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to execute Santa bonus spin.',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // STAFF / CASHIER COUNTER ROUTES FOR QR CUSTOMER SESSIONS
  // ---------------------------------------------------------------------------
  app.get('/api/customer-sessions', requireAuth, (req: AuthedRequest, res: Response) => {
    expireStaleCustomerSessions(sqlite);
    const user = req.authUser!;
    const branchIdParam = req.query.branchId ? Number(req.query.branchId) : null;
    if (branchIdParam) {
      assertBranchAccess(user, branchIdParam);
    }

    const rows = (
      branchIdParam
        ? sqlite
            .prepare(
              `SELECT cs.*, b.code as branch_code, b.name as branch_name
               FROM customer_play_sessions cs
               JOIN branches b ON b.id = cs.branch_id
               WHERE cs.branch_id = ?
               ORDER BY cs.id DESC LIMIT 60`
            )
            .all(branchIdParam)
        : sqlite
            .prepare(
              `SELECT cs.*, b.code as branch_code, b.name as branch_name
               FROM customer_play_sessions cs
               JOIN branches b ON b.id = cs.branch_id
               ORDER BY cs.id DESC LIMIT 60`
            )
            .all()
    ) as unknown as Array<CustomerSessionRow & { branch_code: string; branch_name: string }>;

    const scoped = rows.filter(
      (r) =>
        user.role === 'OWNER' ||
        user.canViewConsolidated ||
        user.branchIds.includes(Number(r.branch_id))
    );

    res.json({
      sessions: scoped.map((r) => ({
        id: Number(r.id),
        branchId: Number(r.branch_id),
        branchCode: String(r.branch_code),
        branchName: String(r.branch_name),
        state: r.state,
        paymentChannel: r.payment_channel,
        paymentReference: r.payment_reference,
        amountPesos: fromCentavos(Number(r.amount_centavos)),
        stageCompleted: Number(r.stage_completed),
        outcomeType: r.outcome_type,
        rewardName: r.reward_name_snapshot || null,
        claimCode: r.claim_code,
        claimedAt: r.claimed_at,
        expiresAt: r.expires_at,
        createdAt: r.created_at,
      })),
    });
  });

  app.post(
    '/api/customer-sessions/:id/cashier-confirm',
    requireAuth,
    requireRole('OWNER', 'MANAGER', 'CASHIER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const sessionId = Number(req.params.id);
        const data = cashierConfirmSchema.parse(req.body ?? {});
        const session = sqlite
          .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
          .get(sessionId) as CustomerSessionRow | undefined;
        if (!session) return res.status(404).json({ error: 'Customer session not found.' });

        assertBranchAccess(req.authUser!, session.branch_id);
        assertBranchCashierPinIfLocked(sqlite, {
          branchId: session.branch_id,
          userId: req.authUser!.id,
          ip: String(req.ip || req.socket.remoteAddress || 'unknown'),
          actionLabel: 'QR package counter payment',
          pin: data.cashierPin,
        });

        const updated = runInTransaction(sqlite, () =>
          authorizeSessionPaymentTx(sqlite, {
            sessionId,
            paymentMethod: data.paymentMethod,
            authorizedByUserId: req.authUser!.id,
          })
        );

        broadcastAppEvent(['play', 'finance'], req.path);
        return res.json({
          ok: true,
          session: {
            id: updated.id,
            state: updated.state,
            paymentReference: updated.payment_reference,
          },
        });
      } catch (err) {
        const status =
          err instanceof z.ZodError
            ? 400
            : (err as { statusCode?: number }).statusCode || 500;
        return res.status(status).json({
          error:
            err instanceof Error ? err.message : 'Unable to confirm customer cash payment.',
        });
      }
    }
  );

  app.post(
    '/api/customer-sessions/:id/redeem',
    requireAuth,
    requireRole('OWNER', 'MANAGER', 'CASHIER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const sessionId = Number(req.params.id);
        const data = redeemCustomerSchema.parse(req.body ?? {});
        const existing = sqlite
          .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
          .get(sessionId) as unknown as CustomerSessionRow | undefined;
        if (!existing) return res.status(404).json({ error: 'Customer session not found.' });

        assertBranchAccess(req.authUser!, existing.branch_id);

        runInTransaction(sqlite, () => {
          const s = sqlite
            .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
            .get(sessionId) as unknown as CustomerSessionRow;

          if (s.claimed_at) {
            throw Object.assign(new Error('This prize has already been claimed.'), {
              statusCode: 409,
            });
          }
          if (s.state !== 'COMPLETED' && s.state !== 'SANTA_BONUS_COMPLETED') {
            throw Object.assign(
              new Error(`Cannot claim prize before scratch session is completed (${s.state}).`),
              { statusCode: 409 }
            );
          }
          if (s.outcome_type !== 'WIN' && s.outcome_type !== 'SANTA_BONUS') {
            throw Object.assign(new Error('This session did not win a redeemable prize.'), {
              statusCode: 409,
            });
          }
          if (!s.claim_code || s.claim_code.toUpperCase() !== data.claimCode.toUpperCase()) {
            throw Object.assign(new Error('Invalid claim verification code.'), {
              statusCode: 400,
            });
          }

          if (s.reward_product_id) {
            const invUpd = sqlite
              .prepare(
                `UPDATE inventory
                 SET quantity = quantity - 1,
                     reserved_quantity = MAX(0, reserved_quantity - 1),
                     updated_at = datetime('now')
                 WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ? AND quantity >= 1`
              )
              .run(s.branch_id, s.reward_product_id);
            if (Number(invUpd.changes) === 0) {
              throw Object.assign(new Error('Insufficient physical branch stock to dispense prize.'), {
                statusCode: 409,
              });
            }

            sqlite
              .prepare(
                `INSERT INTO inventory_movements (
                   location_type, location_id, product_id, movement_type,
                   quantity_delta, reason, reference_id, user_id
                 ) VALUES ('BRANCH', ?, ?, 'PRIZE_USED', -1, ?, ?, ?)`
              )
              .run(
                s.branch_id,
                s.reward_product_id,
                `QR Scratch Prize Claim: ${s.reward_name_snapshot}`,
                s.claim_code,
                req.authUser!.id
              );
          }

          if (s.reward_unit_cost_centavos > 0) {
            postLedgerEntry(sqlite, {
              idempotencyKey: `cust_reward:${s.id}`,
              branchId: s.branch_id,
              entryType: 'REWARD_COST',
              accountType: 'INVENTORY_ASSET',
              direction: 'OUTFLOW',
              amount: fromCentavos(Number(s.reward_unit_cost_centavos)),
              referenceNo: s.claim_code ?? s.payment_reference,
              sourceTable: 'customer_play_sessions',
              sourceId: s.id,
              description: `Dispensed ${s.reward_name_snapshot} (${s.claim_code})`,
              recordedByUserId: req.authUser!.id,
            });
          }

          if (s.santa_spin_id) {
            sqlite
              .prepare(
                `UPDATE customer_santa_spins
                 SET status = 'CLAIMED', claimed_by_user_id = ?, claimed_at = datetime('now')
                 WHERE id = ?`
              )
              .run(req.authUser!.id, s.santa_spin_id);
          }

          sqlite
            .prepare(
              `UPDATE customer_play_sessions
               SET claimed_at = datetime('now'), claimed_by_user_id = ?, updated_at = datetime('now')
               WHERE id = ?`
            )
            .run(req.authUser!.id, s.id);

          writeAuditLog(sqlite, {
            userId: req.authUser!.id,
            branchId: s.branch_id,
            action: 'CUSTOMER_PRIZE_CLAIMED',
            entityType: 'CUSTOMER_PLAY_SESSION',
            entityId: s.id,
            details: `Released ${s.reward_name_snapshot} for claim code ${s.claim_code}`,
          });
        });

        broadcastAppEvent(['play', 'inventory', 'finance'], req.path);
        return res.json({ ok: true });
      } catch (err) {
        const status =
          err instanceof z.ZodError
            ? 400
            : (err as { statusCode?: number }).statusCode || 500;
        return res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to redeem prize.',
        });
      }
    }
  );

  app.post(
    '/api/customer-sessions/:id/refund',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const sessionId = Number(req.params.id);
        const data = refundCustomerSchema.parse(req.body ?? {});
        const existing = sqlite
          .prepare('SELECT * FROM customer_play_sessions WHERE id = ?')
          .get(sessionId) as CustomerSessionRow | undefined;
        if (!existing) return res.status(404).json({ error: 'Customer session not found.' });

        assertBranchAccess(req.authUser!, existing.branch_id);

        const updated = runInTransaction(sqlite, () =>
          refundOrReverseCustomerSessionTx(sqlite, {
            sessionId,
            actorUserId: req.authUser!.id,
            targetState: 'REFUNDED',
            reason: data.reason,
          })
        );

        broadcastAppEvent(['play', 'inventory', 'finance'], req.path);
        return res.json({ ok: true, state: updated.state });
      } catch (err) {
        const status =
          err instanceof z.ZodError
            ? 400
            : (err as { statusCode?: number }).statusCode || 500;
        return res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to refund session.',
        });
      }
    }
  );
}
