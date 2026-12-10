import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createServer } from '../server.ts';
import { DEV_DEMO_PASSWORD } from './seed.ts';

async function startTestServer() {
  const { app, appDb } = await createServer({ dbPath: ':memory:' });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(
    reqPath: string,
    opts?: { method?: string; token?: string; body?: unknown }
  ) {
    const res = await fetch(`${baseUrl}${reqPath}`, {
      method: opts?.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(opts?.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, data };
  }

  async function login(email: string) {
    const res = await request('/api/auth/login', {
      method: 'POST',
      body: { email, password: DEV_DEMO_PASSWORD },
    });
    assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.data)}`);
    return res.data.token as string;
  }

  return {
    appDb,
    request,
    login,
    async close() {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      appDb.sqlite.close();
    },
  };
}

test('Anti-cheat Cashier Spin Lock blocks unapproved spins, enforces exact approved count, and auto-relocks', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');

    // Unauthenticated status call returns 401
    const unauth = await srv.request('/api/play/spin-lock/status?branchId=1');
    assert.equal(unauth.status, 401);

    // Get an active branch 1 game
    const gRes = await srv.request('/api/games?branchId=1', { token: ownerToken });
    assert.equal(gRes.status, 200);
    const activeGame = (gRes.data.games as Array<{ id: number; isActive: boolean }>).find(
      (g) => g.isActive
    );
    assert.ok(activeGame, 'Expected an active seeded game');

    // Cashier cannot configure PIN / disable lock (403)
    const cashierCfg = await srv.request('/api/play/spin-lock/config', {
      method: 'PUT',
      token: cashierToken,
      body: { branchId: 1, requireCashierApproval: true, pin: '2580' },
    });
    assert.equal(cashierCfg.status, 403);

    // Cannot enable without setting a PIN first
    const noPin = await srv.request('/api/play/spin-lock/config', {
      method: 'PUT',
      token: ownerToken,
      body: { branchId: 1, requireCashierApproval: true },
    });
    assert.equal(noPin.status, 400);

    // Owner sets 4-digit PIN and enables lock
    const enabled = await srv.request('/api/play/spin-lock/config', {
      method: 'PUT',
      token: ownerToken,
      body: { branchId: 1, requireCashierApproval: true, pin: '2580', autoLockSeconds: 180 },
    });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.data.status.requireCashierApproval, true);
    assert.equal(enabled.data.status.hasPin, true);
    assert.equal(enabled.data.status.activePass, null);

    // Verify PIN hash is NOT stored in plain text
    const rawRow = srv.appDb.sqlite
      .prepare('SELECT pin_hash FROM branch_spin_locks WHERE branch_id = 1')
      .get() as { pin_hash: string };
    assert.ok(rawRow.pin_hash && rawRow.pin_hash !== '2580', 'PIN must be hashed');

    // Sneaky customer tries to spin without cashier approval -> blocked 403 SPIN_LOCKED
    const sneakySpin = await srv.request('/api/play/spin', {
      method: 'POST',
      token: cashierToken,
      body: {
        idempotencyKey: 'sneaky-spin-attempt-001',
        branchId: 1,
        gameId: activeGame.id,
        paymentMethod: 'CASH',
      },
    });
    assert.equal(sneakySpin.status, 403);
    assert.equal(sneakySpin.data.code, 'SPIN_LOCKED');

    // Blocked attempt MUST be persisted in audit_logs outside the rolled-back tx
    const auditRow = srv.appDb.sqlite
      .prepare(
        `SELECT COUNT(*) as cnt FROM audit_logs WHERE action = 'SPIN_BLOCKED_LOCKED' AND entity_id = '1'`
      )
      .get() as { cnt: number };
    assert.equal(auditRow.cnt, 1);

    // Cashier unlocks exactly 2 paid GCASH spins with correct PIN
    const unlockRes = await srv.request('/api/play/spin-lock/unlock', {
      method: 'POST',
      token: cashierToken,
      body: {
        branchId: 1,
        pin: '2580',
        approvedSpins: 2,
        paymentMethod: 'GCASH',
        gameId: activeGame.id,
      },
    });
    assert.equal(unlockRes.status, 201);
    const passId = unlockRes.data.status.activePass.id;
    assert.equal(unlockRes.data.status.activePass.remainingSpins, 2);

    // Spin #1 succeeds and enforces cashier-approved GCASH even if client sends OTHER
    const spin1 = await srv.request('/api/play/spin', {
      method: 'POST',
      token: cashierToken,
      body: {
        idempotencyKey: 'approved-spin-attempt-001',
        branchId: 1,
        gameId: activeGame.id,
        paymentMethod: 'OTHER',
        authorizationId: passId,
      },
    });
    assert.equal(spin1.status, 201);
    assert.equal(spin1.data.session.paymentMethod, 'GCASH');
    assert.equal(spin1.data.spinPass.remainingSpins, 1);

    // Spin #2 succeeds and auto-consumes the pass
    const spin2 = await srv.request('/api/play/spin', {
      method: 'POST',
      token: cashierToken,
      body: {
        idempotencyKey: 'approved-spin-attempt-002',
        branchId: 1,
        gameId: activeGame.id,
        paymentMethod: 'GCASH',
        authorizationId: passId,
      },
    });
    assert.equal(spin2.status, 201);
    assert.equal(spin2.data.spinPass.remainingSpins, 0);

    // Spin #3 (extra sneaky spin) -> automatically re-locked! 403 SPIN_LOCKED
    const spin3 = await srv.request('/api/play/spin', {
      method: 'POST',
      token: cashierToken,
      body: {
        idempotencyKey: 'extra-sneaky-spin-003',
        branchId: 1,
        gameId: activeGame.id,
        paymentMethod: 'CASH',
        authorizationId: passId,
      },
    });
    assert.equal(spin3.status, 403);
    assert.equal(spin3.data.code, 'SPIN_LOCKED');

    // Manual cancel immediately re-locks unused pass
    const unlock2 = await srv.request('/api/play/spin-lock/unlock', {
      method: 'POST',
      token: cashierToken,
      body: { branchId: 1, pin: '2580', approvedSpins: 3, paymentMethod: 'CASH' },
    });
    assert.equal(unlock2.status, 201);
    const cancelRes = await srv.request('/api/play/spin-lock/cancel', {
      method: 'POST',
      token: cashierToken,
      body: { branchId: 1 },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.cancelled, 1);
    assert.equal(cancelRes.data.status.activePass, null);
  } finally {
    await srv.close();
  }
});

test('Anti-cheat Cashier Spin Lock enforces 5-strike PIN brute-force lockout & cross-branch isolation', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const marikinaMgrToken = await srv.login('manager.marikina@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');

    // Setup PIN on branch 1 (Cubao)
    const cfg = await srv.request('/api/play/spin-lock/config', {
      method: 'PUT',
      token: ownerToken,
      body: { branchId: 1, requireCashierApproval: true, pin: '4321' },
    });
    assert.equal(cfg.status, 200);

    // Marikina manager cannot configure or unlock Cubao (branch 1)
    const crossCfg = await srv.request('/api/play/spin-lock/config', {
      method: 'PUT',
      token: marikinaMgrToken,
      body: { branchId: 1, requireCashierApproval: false },
    });
    assert.equal(crossCfg.status, 403);

    // Verify-pin endpoint checks PIN cleanly
    const badVerify = await srv.request('/api/play/spin-lock/verify-pin', {
      method: 'POST',
      token: cashierToken,
      body: { branchId: 1, pin: '9999' },
    });
    assert.equal(badVerify.status, 403);
    assert.equal(badVerify.data.code, 'INVALID_PIN');

    // 4 more wrong PIN attempts -> 5th triggers 429 PIN_LOCKED
    for (let i = 0; i < 3; i++) {
      const r = await srv.request('/api/play/spin-lock/unlock', {
        method: 'POST',
        token: cashierToken,
        body: { branchId: 1, pin: '0000' },
      });
      assert.equal(r.status, 403);
    }
    const fifth = await srv.request('/api/play/spin-lock/unlock', {
      method: 'POST',
      token: cashierToken,
      body: { branchId: 1, pin: '0000' },
    });
    assert.equal(fifth.status, 429);
    assert.equal(fifth.data.code, 'PIN_LOCKED');

    // Even the CORRECT PIN is rejected while locked out
    const correctDuringLock = await srv.request('/api/play/spin-lock/unlock', {
      method: 'POST',
      token: cashierToken,
      body: { branchId: 1, pin: '4321' },
    });
    assert.equal(correctDuringLock.status, 429);

    // Owner rotating the PIN clears the lockout immediately
    const resetRes = await srv.request('/api/play/spin-lock/config', {
      method: 'PUT',
      token: ownerToken,
      body: { branchId: 1, requireCashierApproval: true, pin: '7788' },
    });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.data.status.pinLockedUntil, null);

    const goodAfterReset = await srv.request('/api/play/spin-lock/verify-pin', {
      method: 'POST',
      token: cashierToken,
      body: { branchId: 1, pin: '7788' },
    });
    assert.equal(goodAfterReset.status, 200);
    assert.equal(goodAfterReset.data.verified, true);
  } finally {
    await srv.close();
  }
});

test('Anti-cheat Cashier PIN lock protects Scratch-to-Reveal 3-Circle Package (PACKAGE_3) and Single Circle (SINGLE)', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');

    // Reuse a seeded candy product and ensure ample branch 1 stock
    const seededProd = srv.appDb.sqlite
      .prepare('SELECT id FROM products WHERE is_active = 1 ORDER BY unit_cost ASC LIMIT 1')
      .get() as { id: number };
    const candyId = Number(seededProd.id);
    srv.appDb.sqlite
      .prepare(
        `UPDATE inventory SET quantity = 500, reserved_quantity = 0
         WHERE product_id = ? AND location_id = 1 AND location_type = 'BRANCH'`
      )
      .run(candyId);
    srv.appDb.sqlite
      .prepare('UPDATE products SET unit_cost = 0.25 WHERE id = ?')
      .run(candyId);

    // Create Adult Scratch Game Set + Active 30-circle Batch
    const gsRes = await srv.request('/api/scratch/game-sets', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'PIN Lock Adult Set',
        category: 'ADULT',
        branchId: 1,
        singlePlayEnabled: true,
        singlePrice: 1,
        package3Enabled: true,
        package3Price: 5,
        candyProductId: candyId,
        package3LossCandyQty: 3,
      },
    });
    assert.equal(gsRes.status, 201, JSON.stringify(gsRes.data));
    const gameSetId = gsRes.data.gameSet.id as number;

    const batchRes = await srv.request('/api/scratch/batches', {
      method: 'POST',
      token: ownerToken,
      body: {
        gameSetId,
        branchId: 1,
        name: 'PIN Protected Batch',
        totalCircles: 30,
        expectedPackage3SharePercent: 100,
        maxRewardBudgetPercent: 60,
        santaBonusEnabled: false,
        prizes: [
          {
            poolType: 'MAIN',
            productId: candyId,
            name: 'Bonus Candy Pack',
            unitCost: 2,
            totalQuantity: 1,
            colorHex: '#f59e0b',
          },
        ],
      },
    });
    assert.equal(batchRes.status, 201, JSON.stringify(batchRes.data));
    const batchId = batchRes.data.batchId as number;

    for (const targetStatus of ['REVIEW', 'APPROVED', 'ACTIVE']) {
      const tr = await srv.request(`/api/scratch/batches/${batchId}/transition`, {
        method: 'POST',
        token: ownerToken,
        body: { targetStatus },
      });
      assert.equal(tr.status, 200, `Transition to ${targetStatus} failed: ${JSON.stringify(tr.data)}`);
    }

    // Turn ON branch Cashier PIN Lock (PIN: 6543)
    const lockCfg = await srv.request('/api/play/spin-lock/config', {
      method: 'PUT',
      token: ownerToken,
      body: { branchId: 1, requireCashierApproval: true, pin: '6543' },
    });
    assert.equal(lockCfg.status, 200);

    // Reserve a ₱5 3-Circle Package (circles 1, 2, 3)
    const resPkg = await srv.request(`/api/scratch/batches/${batchId}/reserve`, {
      method: 'POST',
      token: cashierToken,
      body: {
        playMode: 'PACKAGE_3',
        selectedCircles: [1, 2, 3],
        ageVerified: true,
        paymentMethod: 'CASH',
      },
    });
    assert.equal(resPkg.status, 201, JSON.stringify(resPkg.data));
    const pkgPlayId = resPkg.data.play.id as number;

    // Sneaky customer tries to confirm payment WITHOUT Cashier PIN -> 403 CASHIER_PIN_REQUIRED
    const noPinConfirm = await srv.request(`/api/scratch/plays/${pkgPlayId}/confirm-payment`, {
      method: 'POST',
      token: cashierToken,
      body: { paymentMethod: 'CASH' },
    });
    assert.equal(noPinConfirm.status, 403);
    assert.equal(noPinConfirm.data.code, 'CASHIER_PIN_REQUIRED');

    // Wrong Cashier PIN -> 403 INVALID_PIN
    const badPinConfirm = await srv.request(`/api/scratch/plays/${pkgPlayId}/confirm-payment`, {
      method: 'POST',
      token: cashierToken,
      body: { paymentMethod: 'CASH', cashierPin: '1111' },
    });
    assert.equal(badPinConfirm.status, 403);
    assert.equal(badPinConfirm.data.code, 'INVALID_PIN');

    // Valid Cashier PIN -> 200 PAID!
    const okPkgConfirm = await srv.request(`/api/scratch/plays/${pkgPlayId}/confirm-payment`, {
      method: 'POST',
      token: cashierToken,
      body: { paymentMethod: 'CASH', cashierPin: '6543' },
    });
    assert.equal(okPkgConfirm.status, 200, JSON.stringify(okPkgConfirm.data));
    assert.equal(okPkgConfirm.data.play.status, 'PAID');

    // Also verify ₱1 Single Circle play is blocked without PIN and unlocked with PIN
    const resSingle = await srv.request(`/api/scratch/batches/${batchId}/reserve`, {
      method: 'POST',
      token: cashierToken,
      body: {
        playMode: 'SINGLE',
        selectedCircles: [4],
        ageVerified: true,
        paymentMethod: 'GCASH',
      },
    });
    assert.equal(resSingle.status, 201);
    const singlePlayId = resSingle.data.play.id as number;

    const singleNoPin = await srv.request(`/api/scratch/plays/${singlePlayId}/confirm-payment`, {
      method: 'POST',
      token: cashierToken,
      body: { paymentMethod: 'GCASH' },
    });
    assert.equal(singleNoPin.status, 403);
    assert.equal(singleNoPin.data.code, 'CASHIER_PIN_REQUIRED');

    const singleOk = await srv.request(`/api/scratch/plays/${singlePlayId}/confirm-payment`, {
      method: 'POST',
      token: cashierToken,
      body: { paymentMethod: 'GCASH', cashierPin: '6543' },
    });
    assert.equal(singleOk.status, 200);
    assert.equal(singleOk.data.play.status, 'PAID');
  } finally {
    await srv.close();
  }
});
