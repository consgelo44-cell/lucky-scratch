import crypto from 'node:crypto';
import type { Express, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { AppDatabase } from './db.ts';
import { broadcastAppEvent } from './events.ts';
import {
  assertBranchAccess,
  createAuthMiddleware,
  createPersistentRateLimiter,
  createSmartNotification,
  hashPassword,
  requireRole,
  verifyPassword,
  writeAuditLog,
  type AuthedRequest,
} from './security.ts';

function resolveClientIp(req: AuthedRequest): string {
  return String(req.ip || req.socket.remoteAddress || 'unknown');
}

const MAX_FAILED_PIN_ATTEMPTS = 5;
const PIN_LOCKOUT_MINUTES = 5;
const DEFAULT_AUTO_LOCK_SECONDS = 180;

export interface ActiveSpinPass {
  id: number;
  passCode: string;
  branchId: number;
  gameId: number | null;
  deviceId: number | null;
  paymentMethod: 'CASH' | 'GCASH' | 'OTHER';
  approvedSpins: number;
  usedSpins: number;
  remainingSpins: number;
  expiresAt: string;
  createdAt: string;
  authorizedByUserId: number;
  authorizedByName: string;
}

export interface SpinLockStatus {
  branchId: number;
  requireCashierApproval: boolean;
  hasPin: boolean;
  autoLockSeconds: number;
  pinLockedUntil: string | null;
  failedPinCount: number;
  activePass: ActiveSpinPass | null;
  blockedAttempts24h: number;
}

interface BranchLockRow {
  branch_id: number;
  require_cashier_approval: number;
  pin_hash: string | null;
  auto_lock_seconds: number;
  failed_pin_count: number;
  pin_locked_until: string | null;
  updated_by_user_id: number | null;
  updated_at: string;
}

function generatePassCode(): string {
  const num = crypto.randomInt(1000, 9999);
  const alpha = crypto.randomBytes(1).toString('hex').toUpperCase();
  return `SP-${num}${alpha}`;
}

function recordBlockedAlert(
  sqlite: DatabaseSync,
  branchId: number,
  title: string,
  message: string,
  dedupKey: string
): void {
  try {
    createSmartNotification(sqlite, {
      branchId,
      severity: 'CRITICAL',
      category: 'SECURITY_ALERT',
      dedupKey,
      title,
      message,
    });
  } catch {
    // Non-blocking alert insert
  }
}

export function recordBlockedSpinAttempt(
  sqlite: DatabaseSync,
  params: { branchId: number; gameId: number; userId: number; ip: string }
): void {
  writeAuditLog(sqlite, {
    userId: params.userId,
    branchId: params.branchId,
    action: 'SPIN_BLOCKED_LOCKED',
    entityType: 'branch_spin_lock',
    entityId: String(params.branchId),
    details: `Blocked unapproved spin attempt on branch #${params.branchId} (game #${params.gameId}) from ${params.ip}`,
  });
  recordBlockedAlert(
    sqlite,
    params.branchId,
    'Unapproved Spin Blocked',
    `Someone attempted to spin the Roleta on branch #${params.branchId} without cashier PIN approval.`,
    `spin-blocked-${params.branchId}`
  );
  broadcastAppEvent(['notifications'], '/api/play/spin');
}

export function expireStaleSpinAuthorizations(sqlite: DatabaseSync): number {
  const info = sqlite
    .prepare(
      `UPDATE spin_authorizations
       SET status = 'EXPIRED'
       WHERE status = 'ACTIVE' AND datetime(expires_at) <= datetime('now')`
    )
    .run();
  return Number(info.changes ?? 0);
}

function getBranchLockRow(sqlite: DatabaseSync, branchId: number): BranchLockRow | undefined {
  return sqlite
    .prepare('SELECT * FROM branch_spin_locks WHERE branch_id = ?')
    .get(branchId) as BranchLockRow | undefined;
}

function loadActiveSpinPass(
  sqlite: DatabaseSync,
  branchId: number,
  gameId?: number | null
): ActiveSpinPass | null {
  expireStaleSpinAuthorizations(sqlite);
  const row = sqlite
    .prepare(
      `SELECT sa.*, u.full_name as authorized_by_name
       FROM spin_authorizations sa
       JOIN users u ON u.id = sa.authorized_by_user_id
       WHERE sa.branch_id = ?
         AND sa.status = 'ACTIVE'
         AND sa.used_spins < sa.approved_spins
         AND datetime(sa.expires_at) > datetime('now')
         AND (? IS NULL OR sa.game_id IS NULL OR sa.game_id = ?)
       ORDER BY sa.id ASC
       LIMIT 1`
    )
    .get(branchId, gameId ?? null, gameId ?? null) as Record<string, unknown> | undefined;

  if (!row) return null;
  const approved = Number(row.approved_spins);
  const used = Number(row.used_spins);
  return {
    id: Number(row.id),
    passCode: String(row.pass_code),
    branchId: Number(row.branch_id),
    gameId: row.game_id === null ? null : Number(row.game_id),
    deviceId: row.device_id === null ? null : Number(row.device_id),
    paymentMethod: String(row.payment_method) as 'CASH' | 'GCASH' | 'OTHER',
    approvedSpins: approved,
    usedSpins: used,
    remainingSpins: Math.max(0, approved - used),
    expiresAt: String(row.expires_at),
    createdAt: String(row.created_at),
    authorizedByUserId: Number(row.authorized_by_user_id),
    authorizedByName: String(row.authorized_by_name),
  };
}

export function getSpinLockStatus(
  sqlite: DatabaseSync,
  branchId: number,
  gameId?: number | null
): SpinLockStatus {
  const row = getBranchLockRow(sqlite, branchId);
  const activePass = loadActiveSpinPass(sqlite, branchId, gameId);
  const blockedRow = sqlite
    .prepare(
      `SELECT COUNT(*) as cnt FROM audit_logs
       WHERE action IN ('SPIN_BLOCKED_LOCKED', 'SPIN_PIN_FAILED', 'SPIN_PIN_LOCKOUT')
         AND entity_id = ?
         AND datetime(created_at) >= datetime('now', '-24 hours')`
    )
    .get(String(branchId)) as { cnt: number } | undefined;

  const lockedUntil =
    row?.pin_locked_until && new Date(row.pin_locked_until).getTime() > Date.now()
      ? row.pin_locked_until
      : null;

  return {
    branchId,
    requireCashierApproval: Number(row?.require_cashier_approval ?? 0) === 1,
    hasPin: Boolean(row?.pin_hash),
    autoLockSeconds: Number(row?.auto_lock_seconds ?? DEFAULT_AUTO_LOCK_SECONDS),
    pinLockedUntil: lockedUntil,
    failedPinCount: lockedUntil ? Number(row?.failed_pin_count ?? 0) : 0,
    activePass,
    blockedAttempts24h: Number(blockedRow?.cnt ?? 0),
  };
}

export interface ConsumedSpinAuthorization {
  passId: number;
  passCode: string;
  approvedSpins: number;
  usedSpins: number;
  remainingSpins: number;
  paymentMethod: 'CASH' | 'GCASH' | 'OTHER';
}

/**
 * Enforces server-side Cashier Spin Lock inside the /api/play/spin transaction.
 * Returns null if Cashier Spin Lock is disabled for the branch (default = off).
 * Throws a 403 error with code 'SPIN_LOCKED' if enabled and no valid active pass exists.
 */
export function consumeSpinAuthorizationOrThrow(
  sqlite: DatabaseSync,
  params: {
    branchId: number;
    gameId: number;
    deviceId?: number | null;
    authorizationId?: number | null;
    userId: number;
    ip: string;
  }
): ConsumedSpinAuthorization | null {
  const lockRow = getBranchLockRow(sqlite, params.branchId);
  if (!lockRow || Number(lockRow.require_cashier_approval) !== 1) {
    return null;
  }

  expireStaleSpinAuthorizations(sqlite);

  const row = (
    params.authorizationId
      ? sqlite
          .prepare(
            `SELECT * FROM spin_authorizations
             WHERE id = ?
               AND branch_id = ?
               AND status = 'ACTIVE'
               AND used_spins < approved_spins
               AND datetime(expires_at) > datetime('now')
               AND (game_id IS NULL OR game_id = ?)
             LIMIT 1`
          )
          .get(params.authorizationId, params.branchId, params.gameId)
      : sqlite
          .prepare(
            `SELECT * FROM spin_authorizations
             WHERE branch_id = ?
               AND status = 'ACTIVE'
               AND used_spins < approved_spins
               AND datetime(expires_at) > datetime('now')
               AND (game_id IS NULL OR game_id = ?)
             ORDER BY id ASC
             LIMIT 1`
          )
          .get(params.branchId, params.gameId)
  ) as Record<string, unknown> | undefined;

  if (!row) {
    throw Object.assign(
      new Error(
        'Wheel is locked. Please ask the cashier to verify payment and unlock your spin with their PIN.'
      ),
      { statusCode: 403, code: 'SPIN_LOCKED' }
    );
  }

  const passId = Number(row.id);
  const approvedSpins = Number(row.approved_spins);
  const nextUsed = Number(row.used_spins) + 1;
  const isNowConsumed = nextUsed >= approvedSpins;

  const updateInfo = sqlite
    .prepare(
      `UPDATE spin_authorizations
       SET used_spins = used_spins + 1,
           status = CASE WHEN used_spins + 1 >= approved_spins THEN 'CONSUMED' ELSE 'ACTIVE' END,
           consumed_at = CASE WHEN used_spins + 1 >= approved_spins THEN datetime('now') ELSE consumed_at END
       WHERE id = ? AND status = 'ACTIVE' AND used_spins < approved_spins`
    )
    .run(passId);

  if (Number(updateInfo.changes ?? 0) === 0) {
    throw Object.assign(
      new Error('Spin pass was already used. Ask the cashier to unlock another paid spin.'),
      { statusCode: 403, code: 'SPIN_LOCKED' }
    );
  }

  return {
    passId,
    passCode: String(row.pass_code),
    approvedSpins,
    usedSpins: nextUsed,
    remainingSpins: isNowConsumed ? 0 : Math.max(0, approvedSpins - nextUsed),
    paymentMethod: String(row.payment_method) as 'CASH' | 'GCASH' | 'OTHER',
  };
}

function verifyBranchPinOrThrow(
  sqlite: DatabaseSync,
  branchId: number,
  pin: string,
  userId: number,
  ip: string
): BranchLockRow {
  const row = getBranchLockRow(sqlite, branchId);
  if (!row || !row.pin_hash) {
    throw Object.assign(
      new Error('No Cashier PIN is set for this branch yet. Ask a Manager or Owner to set one.'),
      { statusCode: 400 }
    );
  }

  if (row.pin_locked_until) {
    const lockedUntilMs = new Date(row.pin_locked_until).getTime();
    if (lockedUntilMs > Date.now()) {
      const waitMin = Math.max(1, Math.ceil((lockedUntilMs - Date.now()) / 60_000));
      throw Object.assign(
        new Error(
          `Cashier PIN temporarily locked after ${MAX_FAILED_PIN_ATTEMPTS} wrong tries. Try again in ${waitMin} minute(s).`
        ),
        { statusCode: 429, code: 'PIN_LOCKED', lockedUntil: row.pin_locked_until }
      );
    }
    sqlite
      .prepare(
        `UPDATE branch_spin_locks
         SET failed_pin_count = 0, pin_locked_until = NULL, updated_at = datetime('now')
         WHERE branch_id = ?`
      )
      .run(branchId);
    row.failed_pin_count = 0;
    row.pin_locked_until = null;
  }

  const ok = verifyPassword(pin, row.pin_hash);
  if (!ok) {
    const nextFail = Number(row.failed_pin_count ?? 0) + 1;
    if (nextFail >= MAX_FAILED_PIN_ATTEMPTS) {
      const lockUntilIso = new Date(Date.now() + PIN_LOCKOUT_MINUTES * 60_000).toISOString();
      sqlite
        .prepare(
          `UPDATE branch_spin_locks
           SET failed_pin_count = ?, pin_locked_until = ?, updated_at = datetime('now')
           WHERE branch_id = ?`
        )
        .run(nextFail, lockUntilIso, branchId);
      writeAuditLog(sqlite, {
        userId,
        branchId,
        action: 'SPIN_PIN_LOCKOUT',
        entityType: 'branch_spin_lock',
        entityId: String(branchId),
        details: `Cashier PIN locked for ${PIN_LOCKOUT_MINUTES}m on branch #${branchId} after ${nextFail} wrong PIN attempts from ${ip}`,
      });
      recordBlockedAlert(
        sqlite,
        branchId,
        'Repeated Wrong Cashier PIN Alert',
        `Cashier Spin Lock PIN was entered incorrectly ${nextFail} times on branch #${branchId}. Locked for ${PIN_LOCKOUT_MINUTES} minutes.`,
        `spin-pin-lockout-${branchId}`
      );
      broadcastAppEvent(['notifications', 'play'], '/api/play/spin-lock/unlock');
      throw Object.assign(
        new Error(
          `Too many wrong PIN tries. Locked for ${PIN_LOCKOUT_MINUTES} minutes for security.`
        ),
        { statusCode: 429, code: 'PIN_LOCKED', lockedUntil: lockUntilIso }
      );
    }

    sqlite
      .prepare(
        `UPDATE branch_spin_locks
         SET failed_pin_count = ?, updated_at = datetime('now')
         WHERE branch_id = ?`
      )
      .run(nextFail, branchId);
    writeAuditLog(sqlite, {
      userId,
      branchId,
      action: 'SPIN_PIN_FAILED',
      entityType: 'branch_spin_lock',
      entityId: String(branchId),
      details: `Wrong Cashier PIN attempt (${nextFail}/${MAX_FAILED_PIN_ATTEMPTS}) on branch #${branchId} from ${ip}`,
    });
    const remaining = MAX_FAILED_PIN_ATTEMPTS - nextFail;
    throw Object.assign(
      new Error(`Incorrect Cashier PIN. ${remaining} attempt(s) left before 5-minute lock.`),
      { statusCode: 403, code: 'INVALID_PIN' }
    );
  }

  if (Number(row.failed_pin_count ?? 0) > 0 || row.pin_locked_until) {
    sqlite
      .prepare(
        `UPDATE branch_spin_locks
         SET failed_pin_count = 0, pin_locked_until = NULL, updated_at = datetime('now')
         WHERE branch_id = ?`
      )
      .run(branchId);
  }
  return row;
}

/**
 * Shared guard for Scratch-to-Reveal (both ₱1 Single Circle and ₱5 3-Circle Package)
 * when the branch's Anti-Cheat Cashier Spin Lock is turned ON.
 * Call OUTSIDE a SQLite transaction so failed PIN counts & blocked-attempt alerts persist.
 */
export function assertBranchCashierPinIfLocked(
  sqlite: DatabaseSync,
  params: {
    branchId: number;
    pin?: string | null;
    userId: number;
    ip: string;
    actionLabel: string;
  }
): void {
  const row = getBranchLockRow(sqlite, params.branchId);
  if (!row || Number(row.require_cashier_approval) !== 1) {
    return;
  }
  const cleanPin = (params.pin ?? '').trim();
  if (!cleanPin) {
    writeAuditLog(sqlite, {
      userId: params.userId,
      branchId: params.branchId,
      action: 'SPIN_BLOCKED_LOCKED',
      entityType: 'branch_spin_lock',
      entityId: String(params.branchId),
      details: `Blocked unapproved ${params.actionLabel} on branch #${params.branchId} (missing Cashier PIN) from ${params.ip}`,
    });
    recordBlockedAlert(
      sqlite,
      params.branchId,
      'Unapproved Scratch Payment Blocked',
      `Someone tried to confirm ${params.actionLabel} on branch #${params.branchId} without entering the Cashier PIN.`,
      `scratch-blocked-${params.branchId}`
    );
    broadcastAppEvent(['notifications'], '/api/scratch/plays/confirm-payment');
    throw Object.assign(
      new Error(
        'Cashier PIN required. Please pay at the counter and ask the cashier to enter their PIN to confirm.'
      ),
      { statusCode: 403, code: 'CASHIER_PIN_REQUIRED' }
    );
  }
  verifyBranchPinOrThrow(sqlite, params.branchId, cleanPin, params.userId, params.ip);
}

export function registerSpinLockRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);
  const pinRateLimiter = createPersistentRateLimiter(sqlite, 'spin_lock_pin', 30, 5 * 60 * 1000);

  // GET /api/play/spin-lock/status?branchId=1&gameId=2
  app.get('/api/play/spin-lock/status', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const branchId = Number(req.query.branchId);
      if (!Number.isInteger(branchId) || branchId <= 0) {
        return res.status(400).json({ error: 'Valid branchId is required.' });
      }
      assertBranchAccess(user, branchId);
      const rawGameId = req.query.gameId ? Number(req.query.gameId) : null;
      const gameId = rawGameId && Number.isInteger(rawGameId) && rawGameId > 0 ? rawGameId : null;
      const status = getSpinLockStatus(sqlite, branchId, gameId);
      return res.json({ status });
    } catch (err) {
      const statusCode = (err as { statusCode?: number })?.statusCode ?? 500;
      return res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Unable to load spin lock status.',
      });
    }
  });

  // PUT /api/play/spin-lock/config (OWNER or MANAGER only)
  app.put(
    '/api/play/spin-lock/config',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const schema = z.object({
          branchId: z.number().int().positive(),
          requireCashierApproval: z.boolean(),
          pin: z
            .string()
            .regex(/^\d{4,8}$/, 'Cashier PIN must be 4 to 8 digits (numbers only).')
            .optional(),
          autoLockSeconds: z.number().int().min(30).max(900).optional(),
        });
        const data = schema.parse(req.body);
        assertBranchAccess(user, data.branchId);

        const branchExists = sqlite
          .prepare('SELECT id FROM branches WHERE id = ?')
          .get(data.branchId);
        if (!branchExists) {
          return res.status(404).json({ error: 'Branch not found.' });
        }

        const existing = getBranchLockRow(sqlite, data.branchId);
        const nextPinHash = data.pin ? hashPassword(data.pin) : existing?.pin_hash ?? null;
        if (data.requireCashierApproval && !nextPinHash) {
          return res.status(400).json({
            error: 'Please set a 4 to 8 digit Cashier PIN before turning on Cashier Spin Lock.',
          });
        }
        const nextAutoLock =
          data.autoLockSeconds ?? existing?.auto_lock_seconds ?? DEFAULT_AUTO_LOCK_SECONDS;

        sqlite
          .prepare(
            `INSERT INTO branch_spin_locks (
               branch_id, require_cashier_approval, pin_hash, auto_lock_seconds,
               failed_pin_count, pin_locked_until, updated_by_user_id, updated_at
             )
             VALUES (?, ?, ?, ?, 0, NULL, ?, datetime('now'))
             ON CONFLICT(branch_id) DO UPDATE SET
               require_cashier_approval = excluded.require_cashier_approval,
               pin_hash = excluded.pin_hash,
               auto_lock_seconds = excluded.auto_lock_seconds,
               failed_pin_count = CASE WHEN ? = 1 THEN 0 ELSE branch_spin_locks.failed_pin_count END,
               pin_locked_until = CASE WHEN ? = 1 THEN NULL ELSE branch_spin_locks.pin_locked_until END,
               updated_by_user_id = excluded.updated_by_user_id,
               updated_at = datetime('now')`
          )
          .run(
            data.branchId,
            data.requireCashierApproval ? 1 : 0,
            nextPinHash,
            nextAutoLock,
            user.id,
            data.pin ? 1 : 0,
            data.pin ? 1 : 0
          );

        if (!data.requireCashierApproval) {
          // Cancel leftover active passes cleanly when turning off lock
          sqlite
            .prepare(
              `UPDATE spin_authorizations
               SET status = 'CANCELLED'
               WHERE branch_id = ? AND status = 'ACTIVE'`
            )
            .run(data.branchId);
        }

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: data.branchId,
          action: 'SPIN_LOCK_CONFIG_UPDATED',
          entityType: 'branch_spin_lock',
          entityId: String(data.branchId),
          details: `Cashier Spin Lock ${data.requireCashierApproval ? 'ENABLED' : 'DISABLED'} on branch #${data.branchId} (auto-lock ${nextAutoLock}s${data.pin ? ', PIN updated' : ''}) from ${resolveClientIp(req)}`,
        });

        broadcastAppEvent(['play', 'system'], '/api/play/spin-lock/config');
        return res.json({ status: getSpinLockStatus(sqlite, data.branchId) });
      } catch (err) {
        if (err instanceof z.ZodError) {
          return res.status(400).json({ error: err.issues[0]?.message || 'Invalid settings.' });
        }
        const statusCode = (err as { statusCode?: number })?.statusCode ?? 500;
        return res.status(statusCode).json({
          error: err instanceof Error ? err.message : 'Unable to update spin lock settings.',
        });
      }
    }
  );

  // POST /api/play/spin-lock/unlock — Cashier enters PIN to unlock 1..20 paid spins
  app.post(
    '/api/play/spin-lock/unlock',
    pinRateLimiter,
    requireAuth,
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const schema = z.object({
          branchId: z.number().int().positive(),
          pin: z.string().min(4).max(8),
          approvedSpins: z.number().int().min(1).max(20).default(1),
          paymentMethod: z.enum(['CASH', 'GCASH', 'OTHER']).default('CASH'),
          gameId: z.number().int().positive().nullable().optional(),
          deviceId: z.number().int().positive().nullable().optional(),
        });
        const data = schema.parse(req.body);
        assertBranchAccess(user, data.branchId);

        const ip = resolveClientIp(req);
        const lockRow = verifyBranchPinOrThrow(sqlite, data.branchId, data.pin, user.id, ip);

        expireStaleSpinAuthorizations(sqlite);

        // Cancel any previous unused pass so spins don't silently pile up
        sqlite
          .prepare(
            `UPDATE spin_authorizations
             SET status = 'CANCELLED'
             WHERE branch_id = ? AND status = 'ACTIVE'`
          )
          .run(data.branchId);

        const ttlSec = Math.max(30, Math.min(900, Number(lockRow.auto_lock_seconds || DEFAULT_AUTO_LOCK_SECONDS)));
        const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString();
        const passCode = generatePassCode();

        sqlite
          .prepare(
            `INSERT INTO spin_authorizations (
               pass_code, branch_id, game_id, device_id, payment_method,
               approved_spins, used_spins, authorized_by_user_id, status, expires_at
             )
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'ACTIVE', ?)`
          )
          .run(
            passCode,
            data.branchId,
            data.gameId ?? null,
            data.deviceId ?? null,
            data.paymentMethod,
            data.approvedSpins,
            user.id,
            expiresAt
          );

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: data.branchId,
          action: 'SPIN_PASS_ISSUED',
          entityType: 'branch_spin_lock',
          entityId: String(data.branchId),
          details: `Issued spin pass ${passCode} for ${data.approvedSpins} paid spin(s) (${data.paymentMethod}, expires in ${ttlSec}s) on branch #${data.branchId} from ${ip}`,
        });

        broadcastAppEvent(['play'], '/api/play/spin-lock/unlock');
        return res.status(201).json({
          status: getSpinLockStatus(sqlite, data.branchId, data.gameId ?? null),
        });
      } catch (err) {
        if (err instanceof z.ZodError) {
          return res.status(400).json({ error: err.issues[0]?.message || 'Invalid unlock request.' });
        }
        const typedErr = err as { statusCode?: number; code?: string; lockedUntil?: string };
        return res.status(typedErr?.statusCode ?? 500).json({
          error: err instanceof Error ? err.message : 'Unable to unlock spin.',
          ...(typedErr?.code ? { code: typedErr.code } : {}),
          ...(typedErr?.lockedUntil ? { lockedUntil: typedErr.lockedUntil } : {}),
        });
      }
    }
  );

  // POST /api/play/spin-lock/verify-pin — verifies Cashier PIN (e.g., to safely exit Customer Kiosk mode)
  app.post(
    '/api/play/spin-lock/verify-pin',
    pinRateLimiter,
    requireAuth,
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const schema = z.object({
          branchId: z.number().int().positive(),
          pin: z.string().min(4).max(8),
        });
        const data = schema.parse(req.body);
        assertBranchAccess(user, data.branchId);
        verifyBranchPinOrThrow(sqlite, data.branchId, data.pin, user.id, resolveClientIp(req));
        return res.json({ verified: true });
      } catch (err) {
        if (err instanceof z.ZodError) {
          return res.status(400).json({ error: 'Enter a valid 4 to 8 digit PIN.' });
        }
        const typedErr = err as { statusCode?: number; code?: string; lockedUntil?: string };
        return res.status(typedErr?.statusCode ?? 500).json({
          error: err instanceof Error ? err.message : 'PIN verification failed.',
          ...(typedErr?.code ? { code: typedErr.code } : {}),
        });
      }
    }
  );

  // POST /api/play/spin-lock/cancel — immediately re-locks the wheel (cancels unused spins)
  app.post('/api/play/spin-lock/cancel', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const schema = z.object({
        branchId: z.number().int().positive(),
      });
      const data = schema.parse(req.body);
      assertBranchAccess(user, data.branchId);

      const info = sqlite
        .prepare(
          `UPDATE spin_authorizations
           SET status = 'CANCELLED'
           WHERE branch_id = ? AND status = 'ACTIVE'`
        )
        .run(data.branchId);

      if (Number(info.changes ?? 0) > 0) {
        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: data.branchId,
          action: 'SPIN_PASS_CANCELLED',
          entityType: 'branch_spin_lock',
          entityId: String(data.branchId),
          details: `Re-locked Roleta wheel on branch #${data.branchId} (${info.changes} active pass cancelled) from ${resolveClientIp(req)}`,
        });
        broadcastAppEvent(['play'], '/api/play/spin-lock/cancel');
      }

      return res.json({
        cancelled: Number(info.changes ?? 0),
        status: getSpinLockStatus(sqlite, data.branchId),
      });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ error: 'Valid branchId is required.' });
      }
      const statusCode = (err as { statusCode?: number })?.statusCode ?? 500;
      return res.status(statusCode).json({
        error: err instanceof Error ? err.message : 'Unable to lock wheel.',
      });
    }
  });
}
