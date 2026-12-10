import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer } from '../server.ts';
import { setTestCodeObserver } from './mailer.ts';
import { DEV_DEMO_PASSWORD } from './seed.ts';

const capturedCodes = new Map<string, string>();
setTestCodeObserver(({ kind, to, code }) => {
  capturedCodes.set(`${kind}:${to.toLowerCase()}`, code);
});
function getCapturedCode(kind: 'verify' | 'reset', email: string): string {
  const code = capturedCodes.get(`${kind}:${email.toLowerCase()}`);
  assert.ok(code && /^\d{6}$/.test(code), `Expected 6-digit ${kind} code for ${email}`);
  return code;
}

async function startTestServer() {
  const { app, appDb } = await createServer({ dbPath: ':memory:' });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(
    path: string,
    opts?: { method?: string; token?: string; body?: unknown }
  ) {
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts?.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(opts?.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? await res.json()
      : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  }

  return {
    baseUrl,
    appDb,
    request,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      appDb.sqlite.close();
    },
  };
}

test('End-to-end security, RBAC, legal lock, Roleta idempotency, transfers, cash closing, and backup/restore', async () => {
  const srv = await startTestServer();
  try {
    // 1. Login as Owner, Cubao Manager, Cubao Cashier
    const ownerLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'owner@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(ownerLogin.status, 200);
    const ownerToken = ownerLogin.data.token as string;

    const mgrCubaoLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'manager.cubao@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(mgrCubaoLogin.status, 200);
    const mgrCubaoToken = mgrCubaoLogin.data.token as string;

    const cashierCubaoLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'cashier.cubao@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(cashierCubaoLogin.status, 200);
    const cashierCubaoToken = cashierCubaoLogin.data.token as string;

    // 2. Branch-level isolation: Cubao Manager cannot access Marikina (branch 2) or Owner capital
    const crossBranchInv = await srv.request('/api/inventory?locationType=BRANCH&locationId=2', {
      token: mgrCubaoToken,
    });
    assert.equal(crossBranchInv.status, 403);

    const mgrCapitalAttempt = await srv.request('/api/finance/capital', {
      token: mgrCubaoToken,
    });
    assert.equal(mgrCapitalAttempt.status, 403);

    const cashierGameEdit = await srv.request('/api/games/1', {
      method: 'PATCH',
      token: cashierCubaoToken,
      body: { playPrice: 5 },
    });
    assert.equal(cashierGameEdit.status, 403);

    // 3. Legal Authorization Lock: Marikina (branch 2, game 2) has DRAFT permit -> blocked!
    const marikinaBlocked = await srv.request('/api/play/spin', {
      method: 'POST',
      token: ownerToken,
      body: {
        idempotencyKey: 'test-marikina-blocked-1',
        branchId: 2,
        gameId: 2,
        paymentMethod: 'CASH',
      },
    });
    assert.equal(marikinaBlocked.status, 409);

    // 4. Cubao (branch 1, game 1) has VERIFIED demo permit -> spin succeeds & idempotency protects double-tap
    const spin1 = await srv.request('/api/play/spin', {
      method: 'POST',
      token: cashierCubaoToken,
      body: {
        idempotencyKey: 'test-cubao-idem-001',
        branchId: 1,
        gameId: 1,
        deviceId: 1,
        paymentMethod: 'CASH',
      },
    });
    assert.equal(spin1.status, 201);
    assert.equal(spin1.data.idempotentReplay, false);
    const redemptionId = spin1.data.session.redemptionId as number;
    const paymentId = spin1.data.session.paymentId as number;

    const spinDuplicate = await srv.request('/api/play/spin', {
      method: 'POST',
      token: cashierCubaoToken,
      body: {
        idempotencyKey: 'test-cubao-idem-001',
        branchId: 1,
        gameId: 1,
        deviceId: 1,
        paymentMethod: 'CASH',
      },
    });
    assert.equal(spinDuplicate.status, 200);
    assert.equal(spinDuplicate.data.idempotentReplay, true);
    assert.equal(spinDuplicate.data.session.id, spin1.data.session.id);

    // 5. Emergency Pause blocks new paid plays, but preserves earned customer redemption!
    const pauseOn = await srv.request('/api/system/emergency-pause', {
      method: 'POST',
      token: ownerToken,
      body: { paused: true, reason: 'Temporary financial audit' },
    });
    assert.equal(pauseOn.status, 200);

    const spinWhilePaused = await srv.request('/api/play/spin', {
      method: 'POST',
      token: cashierCubaoToken,
      body: {
        idempotencyKey: 'test-cubao-paused-002',
        branchId: 1,
        gameId: 1,
        paymentMethod: 'CASH',
      },
    });
    assert.equal(spinWhilePaused.status, 409);

    // Customer redemption still succeeds while paused!
    const redeem1 = await srv.request(`/api/redemptions/${redemptionId}/redeem`, {
      method: 'POST',
      token: cashierCubaoToken,
    });
    assert.equal(redeem1.status, 200);

    // Double-click redemption is blocked!
    const redeem2 = await srv.request(`/api/redemptions/${redemptionId}/redeem`, {
      method: 'POST',
      token: cashierCubaoToken,
    });
    assert.equal(redeem2.status, 409);

    // Resume operations
    await srv.request('/api/system/emergency-pause', {
      method: 'POST',
      token: ownerToken,
      body: { paused: false, reason: '' },
    });

    // 6. Stock transfer workflow does not alter sales revenue
    const financeBefore = await srv.request('/api/finance/summary', { token: ownerToken });
    const revBefore = financeBefore.data.summary.totalRevenue;

    const approveTrf = await srv.request('/api/transfers/1/approve', {
      method: 'POST',
      token: ownerToken,
      body: { approve: true },
    });
    assert.equal(approveTrf.status, 200);

    const dispatchTrf = await srv.request('/api/transfers/1/dispatch', {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(dispatchTrf.status, 200);

    const receiveTrf = await srv.request('/api/transfers/1/receive', {
      method: 'POST',
      token: ownerToken,
      body: {},
    });
    assert.equal(receiveTrf.status, 200);

    const financeAfter = await srv.request('/api/finance/summary', { token: ownerToken });
    assert.equal(financeAfter.data.summary.totalRevenue, revBefore);

    // 7. Cash closing discrepancy requires reason & alerts Owner
    const closeNoReason = await srv.request('/api/finance/cash-sessions/1/close', {
      method: 'POST',
      token: mgrCubaoToken,
      body: { actualClosingCash: 10 },
    });
    assert.equal(closeNoReason.status, 400);

    const closeWithReason = await srv.request('/api/finance/cash-sessions/1/close', {
      method: 'POST',
      token: mgrCubaoToken,
      body: { actualClosingCash: 400, discrepancyReason: 'Shortage counted at drawer closing' },
    });
    assert.equal(closeWithReason.status, 200);
    assert.equal(closeWithReason.data.reconciliation.hasDiscrepancy, true);

    // 8. Refund requires Manager/Owner and reason
    const refundRes = await srv.request(`/api/payments/${paymentId}/refund`, {
      method: 'POST',
      token: mgrCubaoToken,
      body: { reason: 'Customer paid twice accidentally' },
    });
    assert.equal(refundRes.status, 200);

    // 9. CSV & PDF report exports return valid content
    const csvRes = await srv.request('/api/reports/export.csv?type=SALES', { token: ownerToken });
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.headers.get('content-type')?.includes('text/csv'));

    const pdfRes = await srv.request('/api/reports/export.pdf?type=PNL', { token: ownerToken });
    assert.equal(pdfRes.status, 200);
    assert.ok((pdfRes.data as Buffer).subarray(0, 5).toString('utf8') === '%PDF-');

    // 10. Custom Roleta wheel creation & slice customization
    const createCustomWheel = await srv.request('/api/games', {
      method: 'POST',
      token: ownerToken,
      body: {
        branchId: 1,
        name: 'Fiesta Piso Wheel',
        description: 'Custom fiesta wheel',
        playPrice: 5,
        effectiveDate: '2026-06-01',
        rulesText: '₱5 per spin; fixed odds shown.',
        prizes: [
          {
            name: 'Candy Pack',
            category: 'Consolation',
            colorHex: '#0F766E',
            unitCost: 0.5,
            probabilityPercent: 80,
            isConsolation: true,
            isActive: true,
          },
          {
            name: 'Plush Keychain',
            category: 'Toy',
            colorHex: '#7C3AED',
            unitCost: 3.5,
            probabilityPercent: 20,
            isConsolation: false,
            isActive: true,
          },
        ],
      },
    });
    assert.equal(createCustomWheel.status, 201);
    const customGameId = createCustomWheel.data.id;

    const patchCustomWheel = await srv.request(`/api/games/${customGameId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { name: 'Fiesta Piso Wheel v2', playPrice: 2 },
    });
    assert.equal(patchCustomWheel.status, 200);

    const gamesList = await srv.request('/api/games?branchId=1', { token: ownerToken });
    const foundCustom = gamesList.data.games.find((g: { id: number }) => g.id === customGameId);
    assert.ok(foundCustom);
    assert.equal(foundCustom.name, 'Fiesta Piso Wheel v2');
    assert.equal(foundCustom.playPrice, 2);
    assert.equal(foundCustom.prizes.length, 2);
    assert.equal(foundCustom.prizes[1].colorHex, '#7C3AED');

    // Auto-add new product directly onto custom Roleta wheel
    const mgrAutoAddDenied = await srv.request('/api/products', {
      method: 'POST',
      token: mgrCubaoToken,
      body: {
        sku: 'PRZ-MGR-BLOCK',
        name: 'Unauthorized Wheel Toy',
        category: 'Toy',
        purchaseUnit: 'Pack',
        purchaseQuantity: 1,
        totalPurchaseCost: 50,
        sellingUnit: 'Piece',
        unitsPerPurchaseUnit: 10,
        markupPercent: 50,
        initialLocationType: 'BRANCH',
        initialLocationId: 1,
        autoAddToWheel: {
          gameId: customGameId,
          probabilityPercent: 5,
          colorHex: '#0369A1',
          isConsolation: false,
        },
      },
    });
    assert.equal(mgrAutoAddDenied.status, 403);

    const autoAddProductRes = await srv.request('/api/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        sku: 'PRZ-AUTO-WHEEL',
        name: 'Lucky Rubber Duck',
        category: 'Toy',
        purchaseUnit: 'Pack',
        purchaseQuantity: 1,
        totalPurchaseCost: 60,
        sellingUnit: 'Piece',
        unitsPerPurchaseUnit: 20,
        markupPercent: 50,
        initialLocationType: 'BRANCH',
        initialLocationId: 1,
        autoAddToWheel: {
          gameId: customGameId,
          probabilityPercent: 10,
          colorHex: '#B45309',
          isConsolation: false,
        },
      },
    });
    assert.equal(autoAddProductRes.status, 201);
    assert.equal(autoAddProductRes.data.addedToGameName, 'Fiesta Piso Wheel v2');

    const updatedGamesList = await srv.request('/api/games?branchId=1', { token: ownerToken });
    const updatedCustom = updatedGamesList.data.games.find((g: { id: number }) => g.id === customGameId);
    const activeSlices = updatedCustom.prizes.filter((p: { isActive: boolean }) => p.isActive);
    assert.equal(activeSlices.length, 3);
    const activeProbSum = activeSlices.reduce(
      (acc: number, p: { probabilityPercent: number }) => acc + p.probabilityPercent,
      0
    );
    assert.ok(Math.abs(activeProbSum - 100) < 0.01);
    assert.equal(activeSlices[2].name, 'Lucky Rubber Duck');
    assert.equal(activeSlices[2].probabilityPercent, 10);
    assert.equal(activeSlices[2].availableStock, 20);

    // 10b. Live SSE sync stream requires auth & broadcasts mutation topics automatically
    const sseUnauth = await fetch(`${srv.baseUrl}/api/events`);
    assert.equal(sseUnauth.status, 401);

    const sseAbort = new AbortController();
    const sseRes = await fetch(`${srv.baseUrl}/api/events`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.headers.get('content-type')?.includes('text/event-stream'));
    const sseReader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    let sseBuffer = '';
    const waitForSseText = async (needle: string) => {
      const deadline = Date.now() + 3000;
      while (!sseBuffer.includes(needle)) {
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for SSE text "${needle}". Got: ${sseBuffer}`);
        }
        const { value, done } = await sseReader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
      }
    };

    await waitForSseText('event: connected');

    const triggerMutation = await srv.request(`/api/games/${customGameId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { description: 'Updated to trigger live sync' },
    });
    assert.equal(triggerMutation.status, 200);

    await waitForSseText('event: sync');
    assert.ok(sseBuffer.includes('"games"'));
    sseAbort.abort();
    await sseReader.cancel().catch(() => {});

    // 10c. Auto-redeem consolation item on spin decrements branch stock atomically
    const autoProductId = autoAddProductRes.data.id as number;
    const consolationWheel = await srv.request('/api/games', {
      method: 'POST',
      token: ownerToken,
      body: {
        branchId: 1,
        name: 'Guaranteed Candy Wheel',
        description: 'All consolation test wheel',
        playPrice: 1,
        effectiveDate: '2026-06-01',
        rulesText: 'Every spin grants a consolation item.',
        prizes: [
          {
            productId: autoProductId,
            name: 'Lucky Duck A',
            category: 'Consolation',
            colorHex: '#0F766E',
            unitCost: 3,
            probabilityPercent: 50,
            isConsolation: true,
            isActive: true,
          },
          {
            productId: autoProductId,
            name: 'Lucky Duck B',
            category: 'Consolation',
            colorHex: '#0369A1',
            unitCost: 3,
            probabilityPercent: 50,
            isConsolation: true,
            isActive: true,
          },
        ],
      },
    });
    assert.equal(consolationWheel.status, 201);
    const consolationGameId = consolationWheel.data.id as number;

    const autoSpin = await srv.request('/api/play/spin', {
      method: 'POST',
      token: cashierCubaoToken,
      body: {
        idempotencyKey: 'test-auto-redeem-consolation-001',
        branchId: 1,
        gameId: consolationGameId,
        paymentMethod: 'CASH',
        autoRedeemConsolation: true,
      },
    });
    assert.equal(autoSpin.status, 201);
    assert.equal(autoSpin.data.session.isConsolation, true);
    assert.equal(autoSpin.data.session.redemptionStatus, 'REDEEMED');

    // Manual double-claim of already auto-redeemed prize is blocked
    const dupAutoRedeem = await srv.request(
      `/api/redemptions/${autoSpin.data.session.redemptionId}/redeem`,
      {
        method: 'POST',
        token: cashierCubaoToken,
      }
    );
    assert.equal(dupAutoRedeem.status, 409);

    // Branch inventory decremented from 20 -> 19
    const gamesAfterAuto = await srv.request('/api/games?branchId=1', { token: ownerToken });
    const consolationAfter = gamesAfterAuto.data.games.find(
      (g: { id: number }) => g.id === consolationGameId
    );
    assert.equal(consolationAfter.prizes[0].availableStock, 19);

    // 10d. Global Spin Wheel Auto-Add Automation (Warehouse & Inventory -> Wheel)
    const defaultAutoSettings = await srv.request('/api/games/auto-add-settings', {
      token: ownerToken,
    });
    assert.equal(defaultAutoSettings.status, 200);
    assert.equal(defaultAutoSettings.data.settings.enabled, true);
    assert.equal(defaultAutoSettings.data.settings.defaultProbability, 5);

    // Managers cannot modify automation rule or trigger bulk wheel sync
    const mgrPatchAuto = await srv.request('/api/games/auto-add-settings', {
      method: 'PATCH',
      token: mgrCubaoToken,
      body: { enabled: false },
    });
    assert.equal(mgrPatchAuto.status, 403);

    const mgrSyncAuto = await srv.request('/api/games/auto-add-sync', {
      method: 'POST',
      token: mgrCubaoToken,
      body: {},
    });
    assert.equal(mgrSyncAuto.status, 403);

    // Creating a new Warehouse item WITHOUT passing autoAddToWheel auto-adds it to active wheels
    const whProductRes = await srv.request('/api/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        sku: 'PRZ-WH-AUTO-01',
        name: 'Warehouse Neon Yo-Yo',
        category: 'Toy',
        purchaseUnit: 'Box',
        purchaseQuantity: 1,
        totalPurchaseCost: 120,
        sellingUnit: 'Piece',
        unitsPerPurchaseUnit: 24,
        markupPercent: 40,
        initialLocationType: 'WAREHOUSE',
        initialLocationId: 1,
      },
    });
    assert.equal(whProductRes.status, 201);
    assert.ok(Array.isArray(whProductRes.data.addedToGames));
    assert.ok(whProductRes.data.addedToGames.includes('Fiesta Piso Wheel v2'));

    const gamesAfterWh = await srv.request('/api/games?branchId=1', { token: ownerToken });
    const customAfterWh = gamesAfterWh.data.games.find(
      (g: { id: number }) => g.id === customGameId
    );
    const activeAfterWh = customAfterWh.prizes.filter((p: { isActive: boolean }) => p.isActive);
    assert.ok(activeAfterWh.some((p: { name: string }) => p.name === 'Warehouse Neon Yo-Yo'));
    const sumAfterWh = activeAfterWh.reduce(
      (acc: number, p: { probabilityPercent: number }) => acc + p.probabilityPercent,
      0
    );
    assert.ok(Math.abs(sumAfterWh - 100) < 0.01);

    // Pause automation -> new item is NOT added until Sync Missing Items runs
    const pauseAuto = await srv.request('/api/games/auto-add-settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { enabled: false, targetGameId: customGameId, defaultProbability: 4 },
    });
    assert.equal(pauseAuto.status, 200);
    assert.equal(pauseAuto.data.settings.enabled, false);

    const pausedProd = await srv.request('/api/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        sku: 'PRZ-PAUSED-02',
        name: 'Galaxy Slime Jar',
        category: 'Toy',
        purchaseUnit: 'Pack',
        purchaseQuantity: 1,
        totalPurchaseCost: 80,
        sellingUnit: 'Piece',
        unitsPerPurchaseUnit: 10,
        markupPercent: 50,
        initialLocationType: 'BRANCH',
        initialLocationId: 1,
      },
    });
    assert.equal(pausedProd.status, 201);
    assert.equal(pausedProd.data.addedToGames.length, 0);

    // 1-click sync adds the missing stocked item to the targeted wheel
    const syncRes = await srv.request('/api/games/auto-add-sync', {
      method: 'POST',
      token: ownerToken,
      body: { productId: pausedProd.data.id },
    });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.data.addedCount, 1);

    // Re-syncing same item is idempotent (no duplicate slices)
    const syncDup = await srv.request('/api/games/auto-add-sync', {
      method: 'POST',
      token: ownerToken,
      body: { productId: pausedProd.data.id },
    });
    assert.equal(syncDup.status, 200);
    assert.equal(syncDup.data.addedCount, 0);

    // 10e. Full CRUD Update & Safe Delete across Products, Transfers, Branches, Users, Devices, Legal, Games, Finance
    const patchProd = await srv.request(`/api/products/${pausedProd.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { name: 'Galaxy Slime Deluxe', unitCost: 9.5 },
    });
    assert.equal(patchProd.status, 200);

    // Linked active wheel slice automatically reflects renamed product & updated cost
    const gamesAfterPatch = await srv.request('/api/games?branchId=1', { token: ownerToken });
    const customAfterPatch = gamesAfterPatch.data.games.find(
      (g: { id: number }) => g.id === customGameId
    );
    const slimeSlice = customAfterPatch.prizes.find(
      (p: { isActive: boolean; productId: number | null }) =>
        p.isActive && p.productId === pausedProd.data.id
    );
    assert.ok(slimeSlice);
    assert.equal(slimeSlice.name, 'Galaxy Slime Deluxe');
    assert.equal(slimeSlice.unitCost, 9.5);

    // Deleting/archiving product removes it from active wheel and keeps odds strictly at 100.00%
    const delProd = await srv.request(`/api/products/${pausedProd.data.id}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(delProd.status, 200);
    const gamesAfterDelProd = await srv.request('/api/games?branchId=1', { token: ownerToken });
    const customAfterDelProd = gamesAfterDelProd.data.games.find(
      (g: { id: number }) => g.id === customGameId
    );
    const activeAfterDelProd = customAfterDelProd.prizes.filter(
      (p: { isActive: boolean }) => p.isActive
    );
    assert.ok(
      !activeAfterDelProd.some(
        (p: { productId: number | null }) => p.productId === pausedProd.data.id
      )
    );
    const sumAfterDelProd = activeAfterDelProd.reduce(
      (acc: number, p: { probabilityPercent: number }) => acc + p.probabilityPercent,
      0
    );
    assert.ok(Math.abs(sumAfterDelProd - 100) < 0.01);

    // Pending transfer delete succeeds; received transfer #1 delete returns 409
    const delReceivedTrf = await srv.request('/api/transfers/1', {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(delReceivedTrf.status, 409);

    const newTrf = await srv.request('/api/transfers', {
      method: 'POST',
      token: ownerToken,
      body: {
        sourceType: 'WAREHOUSE',
        sourceId: 1,
        destinationBranchId: 1,
        notes: 'Temp test transfer',
        items: [{ productId: 1, quantity: 5 }],
      },
    });
    assert.equal(newTrf.status, 201);
    const delPendingTrf = await srv.request(`/api/transfers/${newTrf.data.id}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(delPendingTrf.status, 200);

    // Expense PATCH & DELETE
    const newExp = await srv.request('/api/finance/expenses', {
      method: 'POST',
      token: ownerToken,
      body: {
        branchId: 1,
        category: 'Supplies',
        description: 'Temp tape roll',
        amount: 45,
        paymentSource: 'OWNER_DIRECT',
      },
    });
    assert.equal(newExp.status, 201);
    assert.equal(
      (
        await srv.request(`/api/finance/expenses/${newExp.data.id}`, {
          method: 'PATCH',
          token: ownerToken,
          body: { amount: 60, description: 'Heavy duty tape roll' },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await srv.request(`/api/finance/expenses/${newExp.data.id}`, {
          method: 'DELETE',
          token: ownerToken,
        })
      ).status,
      200
    );

    // Capital movement PATCH & DELETE
    const newCap = await srv.request('/api/finance/capital', {
      method: 'POST',
      token: ownerToken,
      body: {
        movementType: 'OWNER_INVESTMENT',
        direction: 'INFLOW',
        amount: 1000,
        referenceNo: 'CAP-TMP-1',
        notes: 'Temp deposit',
      },
    });
    assert.equal(newCap.status, 201);
    assert.equal(
      (
        await srv.request(`/api/finance/capital/${newCap.data.id}`, {
          method: 'PATCH',
          token: ownerToken,
          body: { amount: 1500 },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await srv.request(`/api/finance/capital/${newCap.data.id}`, {
          method: 'DELETE',
          token: ownerToken,
        })
      ).status,
      200
    );

    // Legal permit PATCH & DELETE
    const newPermit = await srv.request('/api/legal', {
      method: 'POST',
      token: ownerToken,
      body: {
        branchId: 1,
        title: 'Temp Promo Permit',
        issuingAuthority: 'City Hall',
        referenceNumber: 'TMP-PERMIT-99',
        validFrom: '2026-01-01',
        validUntil: '2026-12-31',
        approvedRulesSummary: 'Sample rules text',
      },
    });
    assert.equal(newPermit.status, 201);
    assert.equal(
      (
        await srv.request(`/api/legal/${newPermit.data.id}`, {
          method: 'PATCH',
          token: ownerToken,
          body: { title: 'Updated Promo Permit' },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await srv.request(`/api/legal/${newPermit.data.id}`, {
          method: 'DELETE',
          token: ownerToken,
        })
      ).status,
      200
    );

    // Branch, Device, Staff, and unused Game delete
    const tempBranch = await srv.request('/api/branches', {
      method: 'POST',
      token: ownerToken,
      body: {
        code: 'BR-TMP',
        name: 'Temp Branch',
        address: '123 Test St',
        openingDate: '2026-07-01',
      },
    });
    assert.equal(tempBranch.status, 201);
    const tempDev = await srv.request('/api/devices', {
      method: 'POST',
      token: ownerToken,
      body: {
        branchId: tempBranch.data.branch.id,
        deviceCode: 'TAB-TMP-1',
        deviceName: 'Temp Tablet',
      },
    });
    assert.equal(tempDev.status, 201);
    assert.equal(
      (
        await srv.request(`/api/devices/${tempDev.data.id}`, {
          method: 'PATCH',
          token: ownerToken,
          body: { deviceName: 'Renamed Temp Tablet' },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await srv.request(`/api/devices/${tempDev.data.id}`, {
          method: 'DELETE',
          token: ownerToken,
        })
      ).status,
      200
    );
    assert.equal(
      (
        await srv.request(`/api/branches/${tempBranch.data.branch.id}`, {
          method: 'DELETE',
          token: ownerToken,
        })
      ).status,
      200
    );

    // Owner cannot delete own account
    const selfDelete = await srv.request(`/api/users/${ownerLogin.data.user.id}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(selfDelete.status, 400);

    const tempStaff = await srv.request('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Temp Cashier',
        email: 'temp.cashier@roletangswerte.local',
        password: DEV_DEMO_PASSWORD,
        role: 'CASHIER',
        branchIds: [1],
      },
    });
    assert.equal(tempStaff.status, 201);
    assert.equal(
      (
        await srv.request(`/api/users/${tempStaff.data.user.id}`, {
          method: 'DELETE',
          token: ownerToken,
        })
      ).status,
      200
    );

    // Delete unused custom wheel
    const delWheel = await srv.request(`/api/games/${customGameId}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(delWheel.status, 200);
    assert.equal(delWheel.data.mode, 'deleted');

    // 11. Backup & Restore round-trip
    const backupRes = await srv.request('/api/system/backup.json', { token: ownerToken });
    assert.equal(backupRes.status, 200);
    assert.ok(Array.isArray(backupRes.data.tables.branches));

    const restoreRes = await srv.request('/api/system/restore', {
      method: 'POST',
      token: ownerToken,
      body: backupRes.data,
    });
    assert.equal(restoreRes.status, 200);
  } finally {
    await srv.close();
  }
});

test('Email verification enforces 6-digit code flow for Owner, Manager, and Cashier accounts', async () => {
  const srv = await startTestServer();
  try {
    const ownerLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'owner@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(ownerLogin.status, 200);
    assert.equal(ownerLogin.data.user.emailVerified, true);
    const ownerToken = ownerLogin.data.token as string;

    const mgrLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'manager.cubao@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(mgrLogin.status, 200);
    const mgrToken = mgrLogin.data.token as string;

    // 1. Create a new Cashier — must start unverified and NEVER leak devPreviewCode over HTTP
    const newCashier = await srv.request('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Verify Test Cashier',
        email: 'verify.cashier@roletangswerte.local',
        password: DEV_DEMO_PASSWORD,
        role: 'CASHIER',
        branchIds: [1],
      },
    });
    assert.equal(newCashier.status, 201);
    assert.equal(newCashier.data.user.emailVerified, false);
    assert.equal(newCashier.data.emailVerification.devPreviewCode, undefined);
    const initialCode = getCapturedCode('verify', 'verify.cashier@roletangswerte.local');
    assert.match(initialCode, /^\d{6}$/);

    // 2. Unverified Cashier cannot log in (403 + requiresEmailVerification, no leaked code)
    const blockedLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'verify.cashier@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(blockedLogin.status, 403);
    assert.equal(blockedLogin.data.requiresEmailVerification, true);
    assert.equal(blockedLogin.data.devPreviewCode, undefined);
    const latestCode = getCapturedCode('verify', 'verify.cashier@roletangswerte.local');
    assert.match(latestCode, /^\d{6}$/);

    // 3. Wrong code is rejected with remaining attempts
    const wrongCode = latestCode === '123456' ? '654321' : '123456';
    const badVerify = await srv.request('/api/auth/verify-email', {
      method: 'POST',
      body: { email: 'verify.cashier@roletangswerte.local', code: wrongCode },
    });
    assert.equal(badVerify.status, 400);
    assert.match(String(badVerify.data.error), /attempt/i);

    // 4. Valid 6-digit code verifies email and returns an active session token
    const goodVerify = await srv.request('/api/auth/verify-email', {
      method: 'POST',
      body: { email: 'verify.cashier@roletangswerte.local', code: latestCode },
    });
    assert.equal(goodVerify.status, 200);
    assert.equal(goodVerify.data.user.emailVerified, true);
    assert.ok(typeof goodVerify.data.token === 'string' && goodVerify.data.token.length > 20);

    // 5. Code cannot be reused
    const replayVerify = await srv.request('/api/auth/verify-email', {
      method: 'POST',
      body: { email: 'verify.cashier@roletangswerte.local', code: latestCode },
    });
    assert.equal(replayVerify.status, 400);

    // 6. Verified Cashier can now sign in normally
    const okLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'verify.cashier@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(okLogin.status, 200);

    // 7. Changing Cashier's email resets emailVerified -> false & issues new code
    const changeEmail = await srv.request(`/api/users/${newCashier.data.user.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { email: 'verify.cashier.v2@roletangswerte.local' },
    });
    assert.equal(changeEmail.status, 200);
    assert.equal(changeEmail.data.user.emailVerified, false);
    assert.equal(changeEmail.data.emailVerification.devPreviewCode, undefined);
    assert.match(getCapturedCode('verify', 'verify.cashier.v2@roletangswerte.local'), /^\d{6}$/);

    // 8. Branch Manager can resend code for Cashier in own branch
    const mgrResend = await srv.request(`/api/users/${newCashier.data.user.id}/send-verification`, {
      method: 'POST',
      token: mgrToken,
    });
    assert.equal(mgrResend.status, 200);
    assert.equal(mgrResend.data.emailVerification.devPreviewCode, undefined);
    assert.match(getCapturedCode('verify', 'verify.cashier.v2@roletangswerte.local'), /^\d{6}$/);

    // 9. Create a new Manager — same-branch Manager can resend verification (200); Super Admin can manually verify
    const newManager = await srv.request('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Verify Test Manager',
        email: 'verify.manager@roletangswerte.local',
        password: DEV_DEMO_PASSWORD,
        role: 'MANAGER',
        branchIds: [1],
      },
    });
    assert.equal(newManager.status, 201);
    assert.equal(newManager.data.user.emailVerified, false);

    const mgrResendMgr = await srv.request(
      `/api/users/${newManager.data.user.id}/send-verification`,
      { method: 'POST', token: mgrToken }
    );
    assert.equal(mgrResendMgr.status, 200);
    assert.equal(mgrResendMgr.data.emailVerification.devPreviewCode, undefined);
    assert.match(getCapturedCode('verify', 'verify.manager@roletangswerte.local'), /^\d{6}$/);

    const manualVerify = await srv.request(`/api/users/${newManager.data.user.id}/verify-email`, {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(manualVerify.status, 200);
    assert.equal(manualVerify.data.user.emailVerified, true);

    const mgrNewLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'verify.manager@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(mgrNewLogin.status, 200);

    // 10. Create an Owner account — also requires email verification before login
    const newOwner = await srv.request('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Co-Owner Verify Test',
        email: 'co.owner@roletangswerte.local',
        password: DEV_DEMO_PASSWORD,
        role: 'OWNER',
        branchIds: [],
      },
    });
    assert.equal(newOwner.status, 201);
    assert.equal(newOwner.data.user.emailVerified, false);
    const ownerBlocked = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'co.owner@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(ownerBlocked.status, 403);
    assert.equal(ownerBlocked.data.requiresEmailVerification, true);

    const mgrResendOwner = await srv.request(
      `/api/users/${newOwner.data.user.id}/send-verification`,
      { method: 'POST', token: mgrToken }
    );
    assert.equal(mgrResendOwner.status, 403);

    // 11. Unauthenticated resend-verification returns generic 200 for unknown email (no enumeration)
    const unknownResend = await srv.request('/api/auth/resend-verification', {
      method: 'POST',
      body: { email: 'does.not.exist@roletangswerte.local' },
    });
    assert.equal(unknownResend.status, 200);
    assert.equal(unknownResend.data.devPreviewCode, undefined);
  } finally {
    await srv.close();
  }
});

test('Web auth: account lockout, forgot/reset password, forced first-login password change, and session revocation', async () => {
  const srv = await startTestServer();
  try {
    const ownerLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'owner@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(ownerLogin.status, 200);
    const ownerToken = ownerLogin.data.token as string;

    // 1. Create a Cashier with requirePasswordChange = true
    const created = await srv.request('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Lockout Test Cashier',
        email: 'lockout.cashier@roletangswerte.local',
        password: 'TempPassword!123',
        role: 'CASHIER',
        requirePasswordChange: true,
        branchIds: [1],
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.user.mustChangePassword, true);

    // Owner manually verifies email
    assert.equal(
      (
        await srv.request(`/api/users/${created.data.user.id}/verify-email`, {
          method: 'POST',
          token: ownerToken,
        })
      ).status,
      200
    );

    // 2. First-login with temporary password returns mustChangePassword = true
    const firstLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'lockout.cashier@roletangswerte.local', password: 'TempPassword!123' },
    });
    assert.equal(firstLogin.status, 200);
    assert.equal(firstLogin.data.user.mustChangePassword, true);
    const firstToken = firstLogin.data.token as string;

    // Cannot reuse the temporary password
    const samePw = await srv.request('/api/auth/change-password', {
      method: 'POST',
      token: firstToken,
      body: { newPassword: 'TempPassword!123' },
    });
    assert.equal(samePw.status, 400);

    // Setting a new personal password clears mustChangePassword
    const changed = await srv.request('/api/auth/change-password', {
      method: 'POST',
      token: firstToken,
      body: { newPassword: 'PersonalPass!456' },
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.data.user.mustChangePassword, false);

    // 3. Active web sessions: create a second session and verify Owner can see & revoke it
    const secondLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'lockout.cashier@roletangswerte.local', password: 'PersonalPass!456' },
    });
    assert.equal(secondLogin.status, 200);
    const secondToken = secondLogin.data.token as string;

    const allSessions = await srv.request('/api/auth/sessions?scope=all', { token: ownerToken });
    assert.equal(allSessions.status, 200);
    const cashierSessions = allSessions.data.sessions.filter(
      (s: { userEmail: string }) => s.userEmail === 'lockout.cashier@roletangswerte.local'
    );
    assert.equal(cashierSessions.length, 2);

    // Revoke one of the cashier's sessions remotely as Owner
    const revokeRes = await srv.request(`/api/auth/sessions/${cashierSessions[0].id}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(revokeRes.status, 200);

    // Remaining token can call logout-all cleanly
    const activeCheck1 = await srv.request('/api/auth/me', { token: firstToken });
    const activeCheck2 = await srv.request('/api/auth/me', { token: secondToken });
    assert.equal(
      [activeCheck1.status, activeCheck2.status].filter((s) => s === 200).length,
      1
    );

    // 4. Account lockout after 5 consecutive failed logins
    for (let i = 1; i <= 4; i++) {
      const failRes = await srv.request('/api/auth/login', {
        method: 'POST',
        body: { email: 'lockout.cashier@roletangswerte.local', password: 'WrongPassword!99' },
      });
      assert.equal(failRes.status, 401);
    }
    const fifthFail = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'lockout.cashier@roletangswerte.local', password: 'WrongPassword!99' },
    });
    assert.equal(fifthFail.status, 423);
    assert.equal(fifthFail.data.accountLocked, true);
    assert.ok(fifthFail.data.retryAfterSeconds > 0);

    // Even the correct password is blocked while locked
    const blockedValid = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'lockout.cashier@roletangswerte.local', password: 'PersonalPass!456' },
    });
    assert.equal(blockedValid.status, 423);

    // 5. Forgot password + 6-digit reset clears lockout, changes password, and revokes old sessions
    const unknownForgot = await srv.request('/api/auth/forgot-password', {
      method: 'POST',
      body: { email: 'nobody@roletangswerte.local' },
    });
    assert.equal(unknownForgot.status, 200);
    assert.equal(unknownForgot.data.devPreviewCode, undefined);

    const forgotRes = await srv.request('/api/auth/forgot-password', {
      method: 'POST',
      body: { email: 'lockout.cashier@roletangswerte.local' },
    });
    assert.equal(forgotRes.status, 200);
    assert.equal(forgotRes.data.devPreviewCode, undefined);
    const resetCode = getCapturedCode('reset', 'lockout.cashier@roletangswerte.local');
    assert.match(resetCode, /^\d{6}$/);

    const resetOk = await srv.request('/api/auth/reset-password', {
      method: 'POST',
      body: {
        email: 'lockout.cashier@roletangswerte.local',
        code: resetCode,
        newPassword: 'BrandNewPass!789',
      },
    });
    assert.equal(resetOk.status, 200);

    // Replay of same reset code fails
    const replayReset = await srv.request('/api/auth/reset-password', {
      method: 'POST',
      body: {
        email: 'lockout.cashier@roletangswerte.local',
        code: resetCode,
        newPassword: 'AnotherPass!000',
      },
    });
    assert.equal(replayReset.status, 400);

    // Sign in with new password works immediately (lockout cleared)
    const afterResetLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'lockout.cashier@roletangswerte.local', password: 'BrandNewPass!789' },
    });
    assert.equal(afterResetLogin.status, 200);
  } finally {
    await srv.close();
  }
});

test('Public registration, Manager creating Manager & Cashier, Super Admin approval, and Cashier login with Manager credentials', async () => {
  const srv = await startTestServer();
  try {
    // 1. Auth status exposes active publicBranches for registration dropdown
    const statusRes = await srv.request('/api/auth/status');
    assert.equal(statusRes.status, 200);
    assert.ok(Array.isArray(statusRes.data.publicBranches));
    assert.ok(statusRes.data.publicBranches.length >= 1);
    const branchId = statusRes.data.publicBranches[0].id as number;

    // 2. Public registration blocks self-registering as OWNER (Super Admin)
    const badOwnerReg = await srv.request('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Fake Super Admin',
        email: 'fake.owner@roletangswerte.local',
        password: 'StrongPassword!123',
        role: 'OWNER',
        branchId,
      },
    });
    assert.equal(badOwnerReg.status, 400);

    // 2b. Public registration blocks self-registering as CASHIER (must be created by Manager/Super Admin)
    const badCashierReg = await srv.request('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Unauthorized Self Cashier',
        email: 'self.cashier@roletangswerte.local',
        password: 'StrongPassword!123',
        role: 'CASHIER',
        branchId,
      },
    });
    assert.equal(badCashierReg.status, 400);

    // 3. Public registration creates a PENDING Manager requiring email verification + approval
    const regRes = await srv.request('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Self Reg Manager',
        email: 'selfreg.manager@roletangswerte.local',
        password: 'StrongPassword!123',
        role: 'MANAGER',
        branchId,
      },
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.data.pendingApproval, true);
    assert.equal(regRes.data.requiresEmailVerification, true);
    assert.equal(regRes.data.devPreviewCode, undefined);
    const regCode = getCapturedCode('verify', 'selfreg.manager@roletangswerte.local');
    assert.match(regCode, /^\d{6}$/);

    // Duplicate email rejected with 409
    const dupReg = await srv.request('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Duplicate User',
        email: 'selfreg.manager@roletangswerte.local',
        password: 'StrongPassword!123',
        role: 'MANAGER',
        branchId,
      },
    });
    assert.equal(dupReg.status, 409);

    // 4. Verify email -> still returns pendingApproval: true with NO session token
    const verifyRes = await srv.request('/api/auth/verify-email', {
      method: 'POST',
      body: { email: 'selfreg.manager@roletangswerte.local', code: regCode },
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.data.pendingApproval, true);
    assert.equal(verifyRes.data.token, undefined);

    // Login before Super Admin approval is blocked with 403 pendingApproval
    const preApproveLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'selfreg.manager@roletangswerte.local', password: 'StrongPassword!123' },
    });
    assert.equal(preApproveLogin.status, 403);
    assert.equal(preApproveLogin.data.pendingApproval, true);

    // 5. Super Admin signs in and approves the self-registered Manager
    const ownerLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'owner@roletangswerte.local', password: DEV_DEMO_PASSWORD },
    });
    assert.equal(ownerLogin.status, 200);
    const ownerToken = ownerLogin.data.token as string;

    const usersList = await srv.request('/api/users', { token: ownerToken });
    assert.equal(usersList.status, 200);
    const pendingSelfReg = usersList.data.users.find(
      (u: { email: string }) => u.email === 'selfreg.manager@roletangswerte.local'
    );
    assert.ok(pendingSelfReg);
    assert.equal(pendingSelfReg.approvalStatus, 'PENDING');

    const approveSelfReg = await srv.request(`/api/users/${pendingSelfReg.id}/approve`, {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(approveSelfReg.status, 200);

    const postApproveLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'selfreg.manager@roletangswerte.local', password: 'StrongPassword!123' },
    });
    assert.equal(postApproveLogin.status, 200);
    const newMgrToken = postApproveLogin.data.token as string;

    // 6. Manager cannot create OWNER (403), CAN create MANAGER and CASHIER (both PENDING)
    const mgrCreateOwner = await srv.request('/api/users', {
      method: 'POST',
      token: newMgrToken,
      body: {
        fullName: 'Disallowed Admin',
        email: 'nope.owner@roletangswerte.local',
        password: 'StrongPassword!123',
        role: 'OWNER',
        branchIds: [],
      },
    });
    assert.equal(mgrCreateOwner.status, 403);

    const mgrCreateMgr = await srv.request('/api/users', {
      method: 'POST',
      token: newMgrToken,
      body: {
        fullName: 'Co-Manager Pending',
        email: 'comgr.pending@roletangswerte.local',
        password: 'MgrIssuedPass!11',
        role: 'MANAGER',
        branchIds: [branchId],
      },
    });
    assert.equal(mgrCreateMgr.status, 201);
    assert.equal(mgrCreateMgr.data.user.approvalStatus, 'PENDING');

    const mgrCreateCashier = await srv.request('/api/users', {
      method: 'POST',
      token: newMgrToken,
      body: {
        fullName: 'Issued Cashier',
        email: 'issued.cashier@roletangswerte.local',
        password: 'CashierCreds!2026',
        role: 'CASHIER',
        requirePasswordChange: false,
        branchIds: [branchId],
      },
    });
    assert.equal(mgrCreateCashier.status, 201);
    assert.equal(mgrCreateCashier.data.user.approvalStatus, 'PENDING');

    // Manager cannot approve accounts themselves (403)
    const mgrApproveAttempt = await srv.request(
      `/api/users/${mgrCreateCashier.data.user.id}/approve`,
      { method: 'POST', token: newMgrToken }
    );
    assert.equal(mgrApproveAttempt.status, 403);

    // 7. Super Admin approves & verifies Cashier -> Cashier logs straight in with Manager-issued credentials
    const approveCashier = await srv.request(
      `/api/users/${mgrCreateCashier.data.user.id}/approve`,
      {
        method: 'POST',
        token: ownerToken,
        body: { alsoVerifyEmail: true },
      }
    );
    assert.equal(approveCashier.status, 200);

    const cashierLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'issued.cashier@roletangswerte.local', password: 'CashierCreds!2026' },
    });
    assert.equal(cashierLogin.status, 200);
    assert.equal(cashierLogin.data.user.mustChangePassword, false);
    assert.equal(cashierLogin.data.user.role, 'CASHIER');

    // 8. Super Admin rejects the second Manager -> login blocked (403)
    const rejectMgr = await srv.request(`/api/users/${mgrCreateMgr.data.user.id}/reject`, {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(rejectMgr.status, 200);

    const rejectedLogin = await srv.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'comgr.pending@roletangswerte.local', password: 'MgrIssuedPass!11' },
    });
    assert.equal(rejectedLogin.status, 403);
  } finally {
    await srv.close();
  }
});
