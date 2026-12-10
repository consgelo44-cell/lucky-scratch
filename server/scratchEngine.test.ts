import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createServer } from '../server.ts';
import { expireStaleScratchReservations } from './scratchEngine.ts';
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
    assert.equal(res.status, 200);
    return res.data.token as string;
  }

  return {
    appDb,
    request,
    login,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          appDb.sqlite.close();
          resolve();
        });
      }),
  };
}

function seedProductWithBranchStock(
  sqlite: import('node:sqlite').DatabaseSync,
  branchId: number,
  sku: string,
  name: string,
  unitCost: number,
  qty: number
): number {
  const ins = sqlite
    .prepare(
      `INSERT INTO products (
         sku, name, category, purchase_unit, purchase_quantity,
         total_purchase_cost, selling_unit, units_per_purchase_unit, unit_cost
       ) VALUES (?, ?, 'Scratch Prize', 'pack', 1, ?, 'piece', 1, ?)`
    )
    .run(sku, name, unitCost * qty, unitCost);
  const productId = Number(ins.lastInsertRowid);
  sqlite
    .prepare(
      `INSERT INTO inventory (location_type, location_id, product_id, quantity, reserved_quantity)
       VALUES ('BRANCH', ?, ?, ?, 0)`
    )
    .run(branchId, productId, qty);
  return productId;
}

test('Youth legal gate blocks unverified activation; 1,000-circle batch enforces 60% cap and locks edits once active', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const branchId = (
      srv.appDb.sqlite.prepare('SELECT id FROM branches ORDER BY id ASC LIMIT 1').get() as {
        id: number;
      }
    ).id;

    // 1. Youth game set starts locked when legalVerified is omitted
    const youthRes = await srv.request('/api/scratch/game-sets', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Youth Holiday Set', category: 'YOUTH' },
    });
    assert.equal(youthRes.status, 201);
    assert.equal(youthRes.data.gameSet.legalVerified, false);
    assert.equal(youthRes.data.gameSet.isActive, false);

    // Trying to activate Youth set without legal verification fails 400
    const badAct = await srv.request(`/api/scratch/game-sets/${youthRes.data.gameSet.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isActive: true },
    });
    assert.equal(badAct.status, 400);

    // Youth batch activation blocked with 422 while unverified
    const yBatch = await srv.request('/api/scratch/batches', {
      method: 'POST',
      token: ownerToken,
      body: {
        gameSetId: youthRes.data.gameSet.id,
        branchId,
        name: 'Youth Test Board',
        totalCircles: 30,
        prizes: [{ poolType: 'MAIN', name: 'Sticker', unitCost: 2, totalQuantity: 2 }],
      },
    });
    assert.equal(yBatch.status, 201);
    await srv.request(`/api/scratch/batches/${yBatch.data.batchId}/transition`, {
      method: 'POST',
      token: ownerToken,
      body: { targetStatus: 'REVIEW' },
    });
    const yApprove = await srv.request(`/api/scratch/batches/${yBatch.data.batchId}/transition`, {
      method: 'POST',
      token: ownerToken,
      body: { targetStatus: 'APPROVED' },
    });
    assert.equal(yApprove.status, 422);

    // 2. Adult 1,000-circle batch with over-budget prize pool blocked with 422
    const candyId = seedProductWithBranchStock(
      srv.appDb.sqlite,
      branchId,
      'SCR-CND-1',
      'Mint Candy',
      0.2,
      2000
    );
    const adultRes = await srv.request('/api/scratch/game-sets', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Adult 1000 Board Set',
        category: 'ADULT',
        singlePrice: 1,
        package3Price: 5,
        package3LossCandyProductId: candyId,
        package3LossCandyQty: 3,
      },
    });
    assert.equal(adultRes.status, 201);

    const overBatch = await srv.request('/api/scratch/batches', {
      method: 'POST',
      token: ownerToken,
      body: {
        gameSetId: adultRes.data.gameSet.id,
        branchId,
        name: 'Full 1000 Circle Board',
        totalCircles: 1000,
        expectedPackage3SharePercent: 100,
        prizes: [{ poolType: 'MAIN', name: 'Luxury Watch', unitCost: 500, totalQuantity: 5 }],
      },
    });
    assert.equal(overBatch.status, 201);
    await srv.request(`/api/scratch/batches/${overBatch.data.batchId}/transition`, {
      method: 'POST',
      token: ownerToken,
      body: { targetStatus: 'REVIEW' },
    });
    const blockedApprove = await srv.request(
      `/api/scratch/batches/${overBatch.data.batchId}/transition`,
      { method: 'POST', token: ownerToken, body: { targetStatus: 'APPROVED' } }
    );
    assert.equal(blockedApprove.status, 422);
    assert.ok(blockedApprove.data.recommendations.length > 0);

    // Fix prize pool inside 60% cap while in REVIEW -> approve -> activate
    const toyId = seedProductWithBranchStock(
      srv.appDb.sqlite,
      branchId,
      'SCR-TOY-1',
      'Plush Bear',
      25,
      20
    );
    const patchOk = await srv.request(`/api/scratch/batches/${overBatch.data.batchId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: {
        prizes: [{ poolType: 'MAIN', productId: toyId, name: 'Plush Bear', unitCost: 25, totalQuantity: 10 }],
      },
    });
    assert.equal(patchOk.status, 200);
    assert.equal(patchOk.data.configVersion, 2);

    const appOk = await srv.request(`/api/scratch/batches/${overBatch.data.batchId}/transition`, {
      method: 'POST',
      token: ownerToken,
      body: { targetStatus: 'APPROVED' },
    });
    assert.equal(appOk.status, 200);
    const actOk = await srv.request(`/api/scratch/batches/${overBatch.data.batchId}/transition`, {
      method: 'POST',
      token: ownerToken,
      body: { targetStatus: 'ACTIVE' },
    });
    assert.equal(actOk.status, 200);

    // Once ACTIVE, editing prize distribution MUST be blocked (409)
    const editBlocked = await srv.request(`/api/scratch/batches/${overBatch.data.batchId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { prizes: [{ poolType: 'MAIN', name: 'Sneaky Swap', unitCost: 1, totalQuantity: 1 }] },
    });
    assert.equal(editBlocked.status, 409);

    // Verify 1,000 circles generated & unpurchased board hides outcomes
    const page10 = await srv.request(
      `/api/scratch/batches/${overBatch.data.batchId}?page=10&pageSize=100`,
      { token: ownerToken }
    );
    assert.equal(page10.status, 200);
    assert.equal(page10.data.pagination.totalCircles, 1000);
    assert.equal(page10.data.circles.length, 100);
    assert.equal(page10.data.circles[99].circleNumber, 1000);
    assert.equal(page10.data.circles[0].displayOutcome, undefined);
  } finally {
    await srv.close();
  }
});

test('Option A ₱5 3-circle package guarantees max 1 win, awards 3 candies on loss, blocks double-reserve & duplicate claims', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');
    const branchId = (
      srv.appDb.sqlite.prepare('SELECT id FROM branches ORDER BY id ASC LIMIT 1').get() as {
        id: number;
      }
    ).id;

    const candyId = seedProductWithBranchStock(
      srv.appDb.sqlite,
      branchId,
      'SCR-CND-2',
      'Fruit Candy',
      0.25,
      100
    );
    const prizeId = seedProductWithBranchStock(
      srv.appDb.sqlite,
      branchId,
      'SCR-CAP-1',
      'Team Cap',
      5,
      10
    );

    const gsRes = await srv.request('/api/scratch/game-sets', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Package Rule Test Set',
        category: 'ADULT',
        singlePrice: 1,
        package3Price: 5,
        package3LossCandyProductId: candyId,
        package3LossCandyQty: 3,
        singleConsolationEnabled: true,
        singleConsolationProductId: candyId,
        singleConsolationQty: 1,
      },
    });
    const batchRes = await srv.request('/api/scratch/batches', {
      method: 'POST',
      token: ownerToken,
      body: {
        gameSetId: gsRes.data.gameSet.id,
        branchId,
        name: 'Small Package Board',
        totalCircles: 18, // 6 packages
        expectedPackage3SharePercent: 100,
        prizes: [
          { poolType: 'MAIN', productId: prizeId, name: 'Team Cap', unitCost: 5, totalQuantity: 2 },
        ],
      },
    });
    const bId = batchRes.data.batchId;
    await srv.request(`/api/scratch/batches/${bId}/transition`, {
      method: 'POST',
      token: ownerToken,
      body: { targetStatus: 'REVIEW' },
    });
    await srv.request(`/api/scratch/batches/${bId}/transition`, {
      method: 'POST',
      token: ownerToken,
      body: { targetStatus: 'APPROVED' },
    });
    await srv.request(`/api/scratch/batches/${bId}/transition`, {
      method: 'POST',
      token: ownerToken,
      body: { targetStatus: 'ACTIVE' },
    });

    // Reserve circles [1, 5, 9]
    const r1 = await srv.request(`/api/scratch/batches/${bId}/reserve`, {
      method: 'POST',
      token: cashierToken,
      body: { playMode: 'PACKAGE_3', selectedCircles: [1, 5, 9], ageVerified: true },
    });
    assert.equal(r1.status, 201);
    // SECURITY: outcomeType MUST be null before payment!
    assert.equal(r1.data.play.outcomeType, null);

    // Concurrent reservation overlapping circle #5 MUST fail 409
    const rConflict = await srv.request(`/api/scratch/batches/${bId}/reserve`, {
      method: 'POST',
      token: cashierToken,
      body: { playMode: 'PACKAGE_3', selectedCircles: [2, 5, 10], ageVerified: true },
    });
    assert.equal(rConflict.status, 409);

    // Confirm payment (plus idempotent duplicate call)
    const pay1 = await srv.request(`/api/scratch/plays/${r1.data.play.id}/confirm-payment`, {
      method: 'POST',
      token: cashierToken,
      body: { paymentMethod: 'CASH' },
    });
    assert.equal(pay1.status, 200);
    const payReplay = await srv.request(`/api/scratch/plays/${r1.data.play.id}/confirm-payment`, {
      method: 'POST',
      token: cashierToken,
      body: { paymentMethod: 'CASH' },
    });
    assert.equal(payReplay.status, 200);
    assert.equal(payReplay.data.alreadyPaid, true);
    assert.equal(payReplay.data.play.outcomeType, pay1.data.play.outcomeType);

    // Check max 1 winning circle in the 3-circle package!
    const winCircles = pay1.data.play.circles.filter(
      (c: { displayOutcome: string }) => c.displayOutcome !== 'LOSS'
    );
    assert.ok(winCircles.length <= 1, 'Package must NEVER have more than 1 winning circle');
    if (pay1.data.play.outcomeType === 'LOSS_CONSOLATION') {
      assert.equal(pay1.data.play.rewardQuantity, 3, 'Losing 3-circle package must award 3 candies');
    }

    // Play out remaining packages & verify max-1-win invariant + 3 candies on loss for ALL
    const triplets = [
      [2, 3, 4],
      [6, 7, 8],
      [10, 11, 12],
      [13, 14, 15],
    ];
    let sawLossWith3Candies = false;
    for (const tri of triplets) {
      const rr = await srv.request(`/api/scratch/batches/${bId}/reserve`, {
        method: 'POST',
        token: cashierToken,
        body: { playMode: 'PACKAGE_3', selectedCircles: tri, ageVerified: true },
      });
      assert.equal(rr.status, 201);
      const pp = await srv.request(`/api/scratch/plays/${rr.data.play.id}/confirm-payment`, {
        method: 'POST',
        token: cashierToken,
        body: { paymentMethod: 'GCASH' },
      });
      assert.equal(pp.status, 200);
      const wc = pp.data.play.circles.filter(
        (c: { displayOutcome: string }) => c.displayOutcome !== 'LOSS'
      );
      assert.ok(wc.length <= 1);
      if (pp.data.play.outcomeType === 'LOSS_CONSOLATION') {
        assert.equal(pp.data.play.rewardQuantity, 3);
        sawLossWith3Candies = true;
      }
    }
    assert.equal(sawLossWith3Candies, true, 'Expected at least one losing package awarding 3 candies');

    // Reveal & claim first play + verify refresh recovery + duplicate claim 409
    for (const num of [1, 5, 9]) {
      await srv.request(`/api/scratch/plays/${r1.data.play.id}/reveal`, {
        method: 'POST',
        token: cashierToken,
        body: { circleNumber: num, progress: 80 },
      });
    }
    const recovered = await srv.request(`/api/scratch/plays/${r1.data.play.id}`, {
      token: cashierToken,
    });
    assert.equal(recovered.data.play.status, 'REVEALED');
    assert.equal(recovered.data.play.outcomeType, pay1.data.play.outcomeType);

    const claim1 = await srv.request(`/api/scratch/plays/${r1.data.play.id}/claim`, {
      method: 'POST',
      token: cashierToken,
    });
    assert.equal(claim1.status, 200);
    assert.equal(claim1.data.play.status, 'CLAIMED');

    const claimDup = await srv.request(`/api/scratch/plays/${r1.data.play.id}/claim`, {
      method: 'POST',
      token: cashierToken,
    });
    assert.equal(claimDup.status, 409);

    // ₱1 Single-circle play on remaining circle #16
    const singleRes = await srv.request(`/api/scratch/batches/${bId}/reserve`, {
      method: 'POST',
      token: cashierToken,
      body: { playMode: 'SINGLE', selectedCircles: [16], ageVerified: true },
    });
    assert.equal(singleRes.status, 201);
    assert.equal(singleRes.data.play.price, 1);
    const singlePay = await srv.request(`/api/scratch/plays/${singleRes.data.play.id}/confirm-payment`, {
      method: 'POST',
      token: cashierToken,
    });
    assert.equal(singlePay.status, 200);
    assert.ok(['WIN', 'LOSS_CONSOLATION'].includes(singlePay.data.play.outcomeType));
  } finally {
    await srv.close();
  }
});

test('Santa Bonus Prize Wheel enforces reveal-before-spin, single spin per play, and RBAC/expiry/reports', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');
    const marikinaMgrToken = await srv.login('manager.marikina@roletangswerte.local');
    const branchId = (
      srv.appDb.sqlite.prepare('SELECT id FROM branches ORDER BY id ASC LIMIT 1').get() as {
        id: number;
      }
    ).id;

    const mugId = seedProductWithBranchStock(
      srv.appDb.sqlite,
      branchId,
      'SCR-MUG-1',
      'Santa Mug',
      2,
      5
    );
    const gsRes = await srv.request('/api/scratch/game-sets', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Santa Guaranteed Set',
        category: 'ADULT',
        singlePlayEnabled: false,
        package3Enabled: true,
        package3Price: 10,
        package3LossCandyQty: 0,
      },
    });
    // 3 circles = 1 package, 1 Santa trigger => 100% deterministic Santa Bonus play!
    const bRes = await srv.request('/api/scratch/batches', {
      method: 'POST',
      token: ownerToken,
      body: {
        gameSetId: gsRes.data.gameSet.id,
        branchId,
        name: 'Santa Batch',
        totalCircles: 3,
        expectedPackage3SharePercent: 100,
        santaBonusEnabled: true,
        santaTriggerCount: 1,
        prizes: [
          {
            poolType: 'SANTA_WHEEL',
            productId: mugId,
            name: 'Santa Mug',
            unitCost: 2,
            totalQuantity: 1,
          },
        ],
      },
    });
    const bId = bRes.data.batchId;
    for (const s of ['REVIEW', 'APPROVED', 'ACTIVE']) {
      const tr = await srv.request(`/api/scratch/batches/${bId}/transition`, {
        method: 'POST',
        token: ownerToken,
        body: { targetStatus: s },
      });
      assert.equal(tr.status, 200);
    }

    // Cross-branch RBAC: Marikina manager cannot access Cubao batch
    const crossBranch = await srv.request(`/api/scratch/batches/${bId}`, {
      token: marikinaMgrToken,
    });
    assert.equal(crossBranch.status, 403);

    // Cashier cannot view scratch financial reports
    const cashierRep = await srv.request('/api/scratch/reports', { token: cashierToken });
    assert.equal(cashierRep.status, 403);

    // Reserve & test stale expiry helper first
    const rExp = await srv.request(`/api/scratch/batches/${bId}/reserve`, {
      method: 'POST',
      token: cashierToken,
      body: { playMode: 'PACKAGE_3', selectedCircles: [1, 2, 3], ageVerified: true },
    });
    assert.equal(rExp.status, 201);
    srv.appDb.sqlite
      .prepare("UPDATE scratch_plays SET reserved_until = '2020-01-01T00:00:00.000Z' WHERE id = ?")
      .run(rExp.data.play.id);
    const expiredCount = expireStaleScratchReservations(srv.appDb.sqlite);
    assert.equal(expiredCount, 1);

    // Reserve again now that circles were freed, confirm payment -> SANTA_BONUS
    const r2 = await srv.request(`/api/scratch/batches/${bId}/reserve`, {
      method: 'POST',
      token: cashierToken,
      body: { playMode: 'PACKAGE_3', selectedCircles: [1, 2, 3], ageVerified: true },
    });
    assert.equal(r2.status, 201);
    const p2 = await srv.request(`/api/scratch/plays/${r2.data.play.id}/confirm-payment`, {
      method: 'POST',
      token: cashierToken,
    });
    assert.equal(p2.status, 200);
    assert.equal(p2.data.play.outcomeType, 'SANTA_BONUS');

    // Attempt Santa spin BEFORE scratching the qualifying circle -> 409!
    const earlySpin = await srv.request(`/api/scratch/plays/${r2.data.play.id}/santa-spin`, {
      method: 'POST',
      token: cashierToken,
    });
    assert.equal(earlySpin.status, 409);

    // Reveal the qualifying circle -> unlocks ELIGIBLE
    const winNum = p2.data.play.winningCircleNumber;
    const rev = await srv.request(`/api/scratch/plays/${r2.data.play.id}/reveal`, {
      method: 'POST',
      token: cashierToken,
      body: { circleNumber: winNum, progress: 100, forceReveal: true },
    });
    assert.equal(rev.data.play.santaBonusStatus, 'ELIGIBLE');

    // Execute authorized Santa spin (first time = 201, repeat = 200 alreadySpun same spinCode!)
    const sp1 = await srv.request(`/api/scratch/plays/${r2.data.play.id}/santa-spin`, {
      method: 'POST',
      token: cashierToken,
    });
    assert.equal(sp1.status, 201);
    assert.equal(sp1.data.alreadySpun, false);
    const spinId = sp1.data.play.santaSpin.id;
    const spinCode = sp1.data.play.santaSpin.spinCode;

    const sp2 = await srv.request(`/api/scratch/plays/${r2.data.play.id}/santa-spin`, {
      method: 'POST',
      token: cashierToken,
    });
    assert.equal(sp2.status, 200);
    assert.equal(sp2.data.alreadySpun, true);
    assert.equal(sp2.data.play.santaSpin.spinCode, spinCode);

    // Claim Santa bonus prize once -> 200; duplicate claim -> 409
    const sc1 = await srv.request(`/api/scratch/santa-spins/${spinId}/claim`, {
      method: 'POST',
      token: cashierToken,
    });
    assert.equal(sc1.status, 200);
    assert.equal(sc1.data.play.santaBonusStatus, 'CLAIMED');

    const sc2 = await srv.request(`/api/scratch/santa-spins/${spinId}/claim`, {
      method: 'POST',
      token: cashierToken,
    });
    assert.equal(sc2.status, 409);

    // Verify simulator, Youth/Adult split reports, and CSV export
    const sim = await srv.request('/api/scratch/simulate', {
      method: 'POST',
      token: ownerToken,
      body: { branchId, totalCircles: 300, package3Price: 5 },
    });
    assert.equal(sim.status, 200);
    assert.equal(typeof sim.data.recommendation.maxRewardBudget, 'number');

    const rep = await srv.request('/api/scratch/reports', { token: ownerToken });
    assert.equal(rep.status, 200);
    assert.equal(rep.data.consolidated.santaBonuses, 1);
    assert.equal(rep.data.byCategory.ADULT.totalPlays, 1);
    assert.equal(rep.data.byCategory.YOUTH.totalPlays, 0);

    const csvRes = await srv.request('/api/scratch/reports/export.csv', { token: ownerToken });
    assert.equal(csvRes.status, 200);
    assert.ok(String(csvRes.data).includes('Play Code,Date,Branch'));
  } finally {
    await srv.close();
  }
});
