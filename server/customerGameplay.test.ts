import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createServer } from '../server.ts';
import { openDatabase } from './db.ts';
import { DEV_DEMO_PASSWORD } from './seed.ts';
import {
  CUSTOMER_DISCLOSURE_VERBATIM,
  CUSTOMER_LOSING_MESSAGE,
} from '../src/shared/customerGameplay.ts';

async function startTestServer() {
  const { app, appDb } = await createServer({ dbPath: ':memory:' });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(
    reqPath: string,
    opts?: {
      method?: string;
      token?: string;
      body?: unknown;
      headers?: Record<string, string>;
      rawBody?: string;
    }
  ) {
    const bodyText =
      opts?.rawBody !== undefined
        ? opts.rawBody
        : opts?.body !== undefined
          ? JSON.stringify(opts.body)
          : undefined;
    const res = await fetch(`${baseUrl}${reqPath}`, {
      method: opts?.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(opts?.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.headers ?? {}),
      },
      body: bodyText,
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

function signPaymongoPayload(secret: string, rawBody: string, tsSec = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${tsSec}.${rawBody}`).digest('hex');
  return `t=${tsSec},te=${sig},li=${sig}`;
}

test('Public branch QR page hides admin data, separates showcases, excludes consolation items, and shows verbatim disclosure', async () => {
  const srv = await startTestServer();
  try {
    const res = await srv.request('/api/public/branch/BR-CUBAO');
    assert.equal(res.status, 200);
    assert.equal(res.data.branch.code, 'BR-CUBAO');
    assert.equal(res.data.playable, true);
    assert.equal(res.data.disclosureText, CUSTOMER_DISCLOSURE_VERBATIM);

    // Zero admin/owner financial/cost leakage
    const serialized = JSON.stringify(res.data);
    assert.equal(serialized.includes('unitCost'), false);
    assert.equal(serialized.includes('passwordHash'), false);

    // Strictly separate showcases & zero consolation candies shown
    assert.ok(Array.isArray(res.data.standardPrizes) && res.data.standardPrizes.length >= 1);
    assert.ok(Array.isArray(res.data.santaBonusPrizes) && res.data.santaBonusPrizes.length >= 1);
    for (const p of res.data.standardPrizes) {
      assert.equal(p.poolType, 'MAIN');
      assert.equal(p.name.toLowerCase().includes('candy'), false);
      assert.ok(p.imageUrl);
      assert.ok(p.description);
    }
    for (const p of res.data.santaBonusPrizes) {
      assert.equal(p.poolType, 'SANTA_WHEEL');
    }
  } finally {
    await srv.close();
  }
});

test('Payment enforcement: online gateway returns 503 if unconfigured, unpaid checkout stays PENDING_PAYMENT and blocks circles/scratch, signed webhook unlocks cleanly & prevents replay', async () => {
  const srv = await startTestServer();
  const prevSecret = process.env.PAYMONGO_SECRET_KEY;
  const prevWebhookSecret = process.env.PAYMONGO_WEBHOOK_SECRET;
  const originalFetch = globalThis.fetch;
  delete process.env.PAYMONGO_SECRET_KEY;
  process.env.PAYMONGO_WEBHOOK_SECRET = 'whsec_test_roleta_secret_key';

  try {
    // 1. Unconfigured PayMongo returns 503 (never simulates a paid transaction)
    const noGwRes = await srv.request('/api/public/branch/BR-CUBAO/checkout', {
      method: 'POST',
      body: { channel: 'ONLINE_PAYMONGO', idempotencyKey: 'test-nogw-001' },
    });
    assert.equal(noGwRes.status, 503);

    // 2. Counter checkout creates a pending session and never auto-authorizes cash.
    const cashCheckout = await srv.request('/api/public/branch/BR-CUBAO/checkout', {
      method: 'POST',
      body: { channel: 'CASHIER_CASH', idempotencyKey: 'test-cash-001' },
    });
    assert.equal(cashCheckout.status, 201);
    assert.equal(cashCheckout.data.session.state, 'PENDING_PAYMENT');
    assert.equal(cashCheckout.data.session.amountPesos, 5);

    process.env.PAYMONGO_SECRET_KEY = 'sk_test_paymongo';
    globalThis.fetch = async (input, init) => {
      if (String(input) === 'https://api.paymongo.com/v1/checkout_sessions') {
        return new Response(
          JSON.stringify({
            data: {
              id: 'cs_test_001',
              attributes: { checkout_url: 'https://checkout.test/cs_test_001' },
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(input, init);
    };

    const onlineCheckout = await srv.request('/api/public/branch/BR-CUBAO/checkout', {
      method: 'POST',
      body: { channel: 'ONLINE_PAYMONGO', idempotencyKey: 'test-online-001' },
    });
    assert.equal(onlineCheckout.status, 201);
    const sessionToken = onlineCheckout.data.session.sessionToken as string;
    const paymentRef = onlineCheckout.data.session.paymentReference as string;

    // 3. Cannot fetch circles or scratch before payment is verified
    const blockedCircles = await srv.request(`/api/public/sessions/${sessionToken}/circles`);
    assert.equal(blockedCircles.status, 403);

    const blockedScratch = await srv.request(`/api/public/sessions/${sessionToken}/scratch`, {
      method: 'POST',
      body: { slotIndex: 0, progress: 100, forceReveal: true },
    });
    assert.equal(blockedScratch.status, 403);

    // 4. Forged webhook signature is rejected (401)
    const webhookBodyObj = {
      data: {
        id: 'evt_test_001',
        attributes: {
          type: 'checkout_session.payment.paid',
          data: {
            id: 'cs_test_001',
            attributes: {
              reference_number: paymentRef,
              amount: 500,
              currency: 'PHP',
              metadata: { sessionToken, paymentReference: paymentRef },
            },
          },
        },
      },
    };
    const rawWebhookBody = JSON.stringify(webhookBodyObj);
    const badSigRes = await srv.request('/api/payments/webhook', {
      method: 'POST',
      headers: { 'paymongo-signature': 't=1700000000,li=deadbeef' },
      rawBody: rawWebhookBody,
    });
    assert.equal(badSigRes.status, 401);

    const mismatchedAmountPayload = JSON.stringify({
      data: {
        id: 'evt_test_wrong_amount',
        attributes: {
          type: 'checkout_session.payment.paid',
          data: {
            id: 'cs_test_001',
            attributes: {
              reference_number: paymentRef,
              amount: 501,
              currency: 'PHP',
              metadata: { sessionToken, paymentReference: paymentRef },
            },
          },
        },
      },
    });
    const wrongAmountWebhook = await srv.request('/api/payments/webhook', {
      method: 'POST',
      headers: {
        'paymongo-signature': signPaymongoPayload(
          process.env.PAYMONGO_WEBHOOK_SECRET,
          mismatchedAmountPayload
        ),
      },
      rawBody: mismatchedAmountPayload,
    });
    assert.equal(wrongAmountWebhook.status, 200);
    assert.equal(wrongAmountWebhook.data.status, 'PAYMENT_DETAILS_MISMATCH');

    const afterWrongAmount = await srv.request(`/api/public/sessions/${sessionToken}`);
    assert.equal(afterWrongAmount.data.session.state, 'PENDING_PAYMENT');

    const wrongCurrencyPayload = JSON.stringify({
      data: {
        id: 'evt_test_wrong_currency',
        attributes: {
          type: 'checkout_session.payment.paid',
          data: {
            id: 'cs_test_001',
            attributes: {
              reference_number: paymentRef,
              amount: 500,
              currency: 'USD',
              metadata: { sessionToken, paymentReference: paymentRef },
            },
          },
        },
      },
    });
    const wrongCurrencyWebhook = await srv.request('/api/payments/webhook', {
      method: 'POST',
      headers: {
        'paymongo-signature': signPaymongoPayload(
          process.env.PAYMONGO_WEBHOOK_SECRET,
          wrongCurrencyPayload
        ),
      },
      rawBody: wrongCurrencyPayload,
    });
    assert.equal(wrongCurrencyWebhook.data.status, 'PAYMENT_DETAILS_MISMATCH');

    for (const [eventId, amountFields] of [
      ['evt_test_underpaid', { amount: 499, currency: 'PHP' }],
      ['evt_test_missing_amount', { currency: 'PHP' }],
    ] as const) {
      const payload = JSON.stringify({
        data: {
          id: eventId,
          attributes: {
            type: 'checkout_session.payment.paid',
            data: {
              id: 'cs_test_001',
              attributes: {
                ...amountFields,
                reference_number: paymentRef,
                metadata: { sessionToken, paymentReference: paymentRef },
              },
            },
          },
        },
      });
      const invalidPayment = await srv.request('/api/payments/webhook', {
        method: 'POST',
        headers: {
          'paymongo-signature': signPaymongoPayload(
            process.env.PAYMONGO_WEBHOOK_SECRET,
            payload
          ),
        },
        rawBody: payload,
      });
      assert.equal(invalidPayment.data.status, 'PAYMENT_DETAILS_MISMATCH');
    }

    const wrongReferencePayload = JSON.stringify({
      data: {
        id: 'evt_test_wrong_reference',
        attributes: {
          type: 'checkout_session.payment.paid',
          data: {
            id: 'cs_test_001',
            attributes: {
              reference_number: `${paymentRef}-wrong`,
              amount: 500,
              currency: 'PHP',
              metadata: { sessionToken, paymentReference: `${paymentRef}-wrong` },
            },
          },
        },
      },
    });
    const wrongReferenceWebhook = await srv.request('/api/payments/webhook', {
      method: 'POST',
      headers: {
        'paymongo-signature': signPaymongoPayload(
          process.env.PAYMONGO_WEBHOOK_SECRET,
          wrongReferencePayload
        ),
      },
      rawBody: wrongReferencePayload,
    });
    assert.equal(wrongReferenceWebhook.data.matched, false);

    const conflictingReferencePayload = JSON.stringify({
      data: {
        id: 'evt_test_conflicting_reference',
        attributes: {
          type: 'checkout_session.payment.paid',
          data: {
            id: 'cs_test_001',
            attributes: {
              reference_number: `${paymentRef}-wrong`,
              amount: 500,
              currency: 'PHP',
              metadata: { sessionToken, paymentReference: paymentRef },
            },
          },
        },
      },
    });
    const conflictingReferenceWebhook = await srv.request('/api/payments/webhook', {
      method: 'POST',
      headers: {
        'paymongo-signature': signPaymongoPayload(
          process.env.PAYMONGO_WEBHOOK_SECRET,
          conflictingReferencePayload
        ),
      },
      rawBody: conflictingReferencePayload,
    });
    assert.equal(conflictingReferenceWebhook.data.matched, false);

    // 5. Valid HMAC-SHA256 webhook unlocks CIRCLE_SELECTION & records ledger revenue
    const validSig = signPaymongoPayload(process.env.PAYMONGO_WEBHOOK_SECRET, rawWebhookBody);
    const okWebhook = await srv.request('/api/payments/webhook', {
      method: 'POST',
      headers: { 'paymongo-signature': validSig },
      rawBody: rawWebhookBody,
    });
    assert.equal(okWebhook.status, 200, JSON.stringify(okWebhook.data));
    assert.equal(okWebhook.data.status, 'AUTHORIZED');

    // Duplicate webhook delivery must be cleanly deduped
    const dupWebhook = await srv.request('/api/payments/webhook', {
      method: 'POST',
      headers: { 'paymongo-signature': validSig },
      rawBody: rawWebhookBody,
    });
    assert.equal(dupWebhook.status, 200);
    assert.equal(dupWebhook.data.duplicate, true);

    // Verify session is now in CIRCLE_SELECTION
    const afterPay = await srv.request(`/api/public/sessions/${sessionToken}`);
    assert.equal(afterPay.status, 200);
    assert.equal(afterPay.data.session.state, 'CIRCLE_SELECTION');
    const cashSessionAfterWebhook = await srv.request(
      `/api/public/sessions/${cashCheckout.data.session.sessionToken}`
    );
    assert.equal(cashSessionAfterWebhook.data.session.state, 'PENDING_PAYMENT');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevSecret !== undefined) process.env.PAYMONGO_SECRET_KEY = prevSecret;
    else delete process.env.PAYMONGO_SECRET_KEY;
    if (prevWebhookSecret !== undefined) process.env.PAYMONGO_WEBHOOK_SECRET = prevWebhookSecret;
    else delete process.env.PAYMONGO_WEBHOOK_SECRET;
    await srv.close();
  }
});

test('3,000-circle board creation, numberless scrambled pagination, concurrent race protection, Stage 1->2->3 reveal, reload recovery, and zero-consolation loss', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');

    // Retire seeded batch so we can activate a fresh 3,000-circle batch at BR-CUBAO
    const branchId = (
      srv.appDb.sqlite.prepare("SELECT id FROM branches WHERE code = 'BR-CUBAO'").get() as {
        id: number;
      }
    ).id;
    srv.appDb.sqlite
      .prepare("UPDATE scratch_batches SET status = 'COMPLETED' WHERE branch_id = ?")
      .run(branchId);

    const gsRes = await srv.request('/api/scratch/game-sets', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'QR 3000 Zero-Consolation Adult Set',
        category: 'ADULT',
        branchId,
      },
    });
    assert.equal(gsRes.status, 201, JSON.stringify(gsRes.data));
    const gameSetId = Number(gsRes.data.gameSet.id);
    const prizeProduct = srv.appDb.sqlite
      .prepare("SELECT id, unit_cost FROM products WHERE sku = 'PRZ-CAR-03'")
      .get() as { id: number; unit_cost: number };

    // Ensure enough inventory for batch prize pool
    srv.appDb.sqlite
      .prepare(
        `UPDATE inventory SET quantity = 100 WHERE location_type = 'BRANCH' AND location_id = ? AND product_id = ?`
      )
      .run(branchId, prizeProduct.id);

    const create3k = await srv.request('/api/scratch/batches', {
      method: 'POST',
      token: ownerToken,
      body: {
        gameSetId,
        branchId,
        name: '3000-Circle Jumbo Board',
        totalCircles: 3000,
        santaBonusEnabled: false,
        santaTriggerCount: 0,
        expectedPackage3SharePercent: 100,
        prizes: [
          {
            poolType: 'MAIN',
            productId: prizeProduct.id,
            name: 'Diecast Toy Car',
            colorHex: '#059669',
            unitCost: prizeProduct.unit_cost,
            totalQuantity: 10,
            weight: 1,
          },
        ],
      },
    });
    assert.equal(create3k.status, 201, JSON.stringify(create3k.data));
    const batchId = Number(create3k.data.batchId);

    for (const targetStatus of ['REVIEW', 'APPROVED', 'ACTIVE']) {
      const tr = await srv.request(`/api/scratch/batches/${batchId}/transition`, {
        method: 'POST',
        token: ownerToken,
        body: { targetStatus, reason: 'Automated 3000-circle integration test' },
      });
      assert.equal(tr.status, 200, `${targetStatus}: ${JSON.stringify(tr.data)}`);
    }

    // Create two customer sessions & confirm both at Cashier counter
    const c1 = await srv.request('/api/public/branch/BR-CUBAO/checkout', {
      method: 'POST',
      body: { channel: 'CASHIER_CASH', idempotencyKey: 'race-cust-1' },
    });
    const c2 = await srv.request('/api/public/branch/BR-CUBAO/checkout', {
      method: 'POST',
      body: { channel: 'CASHIER_CASH', idempotencyKey: 'race-cust-2' },
    });
    const tok1 = c1.data.session.sessionToken as string;
    const tok2 = c2.data.session.sessionToken as string;

    const listRes = await srv.request('/api/customer-sessions', { token: cashierToken });
    assert.equal(listRes.status, 200);
    const sessRows = listRes.data.sessions as Array<{ id: number; paymentReference: string }>;
    const id1 = sessRows.find((r) => r.paymentReference === c1.data.session.paymentReference)!.id;
    const id2 = sessRows.find((r) => r.paymentReference === c2.data.session.paymentReference)!.id;

    // Confirm both ₱5 payments via Cashier role
    assert.equal(
      (
        await srv.request(`/api/customer-sessions/${id1}/cashier-confirm`, {
          method: 'POST',
          token: cashierToken,
          body: { paymentMethod: 'CASH' },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await srv.request(`/api/customer-sessions/${id2}/cashier-confirm`, {
          method: 'POST',
          token: cashierToken,
          body: { paymentMethod: 'CASH' },
        })
      ).status,
      200
    );

    // Verify 3,000-circle pagination & ZERO circleNumber/id exposure
    const p1 = await srv.request(`/api/public/sessions/${tok1}/circles?page=1&limit=60`);
    assert.equal(p1.status, 200);
    assert.equal(p1.data.pagination.totalCircles, 3000);
    assert.equal(p1.data.pagination.totalPages, 50);
    assert.equal(p1.data.circles.length, 60);
    const p1Serialized = JSON.stringify(p1.data.circles);
    assert.equal(p1Serialized.includes('circleNumber'), false);
    assert.equal(p1Serialized.includes('"id":'), false);

    // Concurrent race test: both customers attempt to pick the EXACT same 3 tokens simultaneously
    const pickedTokens = [
      p1.data.circles[0].circleToken as string,
      p1.data.circles[1].circleToken as string,
      p1.data.circles[2].circleToken as string,
    ];
    const [race1, race2] = await Promise.all([
      srv.request(`/api/public/sessions/${tok1}/select-circles`, {
        method: 'POST',
        body: { circleTokens: pickedTokens },
      }),
      srv.request(`/api/public/sessions/${tok2}/select-circles`, {
        method: 'POST',
        body: { circleTokens: pickedTokens },
      }),
    ]);

    const statuses = [race1.status, race2.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    const winnerToken = race1.status === 200 ? tok1 : tok2;
    const winnerResp = race1.status === 200 ? race1.data.session : race2.data.session;
    assert.equal(winnerResp.state, 'SCRATCH_STAGE_1');
    // Unrevealed slots MUST NEVER leak outcomes before scratching!
    for (const slot of winnerResp.selectedSlots) {
      assert.equal(slot.displayOutcome, null);
      assert.equal(slot.isRevealed, false);
    }

    // Strict sequential Stage 1 -> Stage 2 -> Stage 3 check
    const skipToStage2 = await srv.request(`/api/public/sessions/${winnerToken}/scratch`, {
      method: 'POST',
      body: { slotIndex: 1, progress: 100, forceReveal: true },
    });
    assert.equal(skipToStage2.status, 409);

    const s1 = await srv.request(`/api/public/sessions/${winnerToken}/scratch`, {
      method: 'POST',
      body: { slotIndex: 0, progress: 100, forceReveal: true },
    });
    assert.equal(s1.status, 200);
    assert.equal(s1.data.session.state, 'SCRATCH_STAGE_2');
    assert.equal(s1.data.session.selectedSlots[0].isRevealed, true);
    assert.equal(s1.data.session.selectedSlots[1].isRevealed, false);

    // Refresh recovery mid-play returns exact same SCRATCH_STAGE_2 state without losing slot 1
    const recoverMid = await srv.request(`/api/public/sessions/${winnerToken}`);
    assert.equal(recoverMid.status, 200);
    assert.equal(recoverMid.data.session.state, 'SCRATCH_STAGE_2');
    assert.equal(recoverMid.data.session.selectedSlots[0].isRevealed, true);

    const s2 = await srv.request(`/api/public/sessions/${winnerToken}/scratch`, {
      method: 'POST',
      body: { slotIndex: 1, progress: 100, forceReveal: true },
    });
    assert.equal(s2.status, 200);
    assert.equal(s2.data.session.state, 'SCRATCH_STAGE_3');

    const candyBefore = (
      srv.appDb.sqlite
        .prepare(
          `SELECT COALESCE(quantity, 0) as qty FROM inventory i
           JOIN products p ON p.id = i.product_id
           WHERE p.category = 'Consolation' AND i.location_type = 'BRANCH' AND i.location_id = ?`
        )
        .get(branchId) as { qty: number } | undefined
    )?.qty ?? 0;

    const s3 = await srv.request(`/api/public/sessions/${winnerToken}/scratch`, {
      method: 'POST',
      body: { slotIndex: 2, progress: 100, forceReveal: true },
    });
    assert.equal(s3.status, 200);
    assert.equal(s3.data.session.state, 'COMPLETED');

    // If outcome is a loss, verify exact losing message & untouched consolation stock
    if (s3.data.session.outcomeSummary.outcomeType === 'LOSS_NO_REWARD') {
      assert.equal(s3.data.session.outcomeSummary.message, CUSTOMER_LOSING_MESSAGE);
      const candyAfter = (
        srv.appDb.sqlite
          .prepare(
            `SELECT COALESCE(quantity, 0) as qty FROM inventory i
             JOIN products p ON p.id = i.product_id
             WHERE p.category = 'Consolation' AND i.location_type = 'BRANCH' AND i.location_id = ?`
          )
          .get(branchId) as { qty: number } | undefined
      )?.qty ?? 0;
      assert.equal(candyAfter, candyBefore);
    }

    // Cannot spin Santa wheel on a non-Santa completed session
    const illegalSanta = await srv.request(`/api/public/sessions/${winnerToken}/santa-spin`, {
      method: 'POST',
      body: {},
    });
    assert.equal(illegalSanta.status, 409);
  } finally {
    await srv.close();
  }
});

test('Conditional Santa Bonus Wheel opens strictly on qualifying Santa reveal, blocks replay/refresh extra spins, and supports Claim & Refund Reversal', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');
    const branchId = (
      srv.appDb.sqlite.prepare("SELECT id FROM branches WHERE code = 'BR-CUBAO'").get() as {
        id: number;
      }
    ).id;

    // Force deterministic Santa trigger for testing by clearing MAIN prizes on active batch so only Santa triggers
    const activeBatch = srv.appDb.sqlite
      .prepare("SELECT id FROM scratch_batches WHERE branch_id = ? AND status = 'ACTIVE'")
      .get(branchId) as { id: number };
    srv.appDb.sqlite
      .prepare("UPDATE scratch_batch_prizes SET remaining_quantity = 0 WHERE batch_id = ? AND pool_type = 'MAIN'")
      .run(activeBatch.id);
    srv.appDb.sqlite
      .prepare("UPDATE scratch_batches SET santa_trigger_count = 1000 WHERE id = ?")
      .run(activeBatch.id);

    const co = await srv.request('/api/public/branch/BR-CUBAO/checkout', {
      method: 'POST',
      body: { channel: 'CASHIER_CASH', idempotencyKey: 'santa-cust-001' },
    });
    const sessionToken = co.data.session.sessionToken as string;
    const sessList = await srv.request('/api/customer-sessions', { token: cashierToken });
    const sessionId = sessList.data.sessions.find(
      (s: { paymentReference: string }) => s.paymentReference === co.data.session.paymentReference
    ).id as number;

    const confSanta = await srv.request(`/api/customer-sessions/${sessionId}/cashier-confirm`, {
      method: 'POST',
      token: cashierToken,
      body: { paymentMethod: 'CASH' },
    });
    assert.equal(confSanta.status, 200, JSON.stringify(confSanta.data));

    const board = await srv.request(`/api/public/sessions/${sessionToken}/circles`);
    assert.equal(board.status, 200, JSON.stringify(board.data));
    const picked = board.data.circles.slice(0, 3).map((c: { circleToken: string }) => c.circleToken);
    await srv.request(`/api/public/sessions/${sessionToken}/select-circles`, {
      method: 'POST',
      body: { circleTokens: picked },
    });

    // Cannot spin BEFORE Stage 3 completes
    const earlySpin = await srv.request(`/api/public/sessions/${sessionToken}/santa-spin`, {
      method: 'POST',
      body: {},
    });
    assert.equal(earlySpin.status, 409);

    // Scratch Stage 1 -> 2 -> 3
    for (let idx = 0; idx < 3; idx++) {
      const r = await srv.request(`/api/public/sessions/${sessionToken}/scratch`, {
        method: 'POST',
        body: { slotIndex: idx, progress: 100, forceReveal: true },
      });
      assert.equal(r.status, 200);
    }

    const preSpin = await srv.request(`/api/public/sessions/${sessionToken}`);
    assert.equal(preSpin.data.session.state, 'SANTA_BONUS_PENDING');
    assert.equal(preSpin.data.session.santaBonus.pendingSpin, true);

    // Execute authorized 1st Santa spin
    const spin1 = await srv.request(`/api/public/sessions/${sessionToken}/santa-spin`, {
      method: 'POST',
      body: {},
    });
    assert.equal(spin1.status, 201);
    assert.equal(spin1.data.alreadySpun, false);
    assert.equal(spin1.data.session.state, 'COMPLETED');
    const claimCode = spin1.data.session.outcomeSummary.claimCode as string;
    assert.ok(claimCode.startsWith('CLM-'));

    // Anti-replay: repeating santa-spin after reload returns same spin without creating a second spin
    const spin2 = await srv.request(`/api/public/sessions/${sessionToken}/santa-spin`, {
      method: 'POST',
      body: {},
    });
    assert.equal(spin2.status, 200);
    assert.equal(spin2.data.alreadySpun, true);
    assert.equal(spin2.data.session.santaBonus.spin.id, spin1.data.session.santaBonus.spin.id);

    // Claim prize at cashier counter: invalid claim code rejected, valid accepted once
    const wrongClaim = await srv.request(`/api/customer-sessions/${sessionId}/redeem`, {
      method: 'POST',
      token: cashierToken,
      body: { claimCode: 'CLM-WRONG' },
    });
    assert.equal(wrongClaim.status, 400);

    const okClaim = await srv.request(`/api/customer-sessions/${sessionId}/redeem`, {
      method: 'POST',
      token: cashierToken,
      body: { claimCode },
    });
    assert.equal(okClaim.status, 200);

    const dupClaim = await srv.request(`/api/customer-sessions/${sessionId}/redeem`, {
      method: 'POST',
      token: cashierToken,
      body: { claimCode },
    });
    assert.equal(dupClaim.status, 409);

    // Refund reversal test on a fresh paid session before scratching
    const coRef = await srv.request('/api/public/branch/BR-CUBAO/checkout', {
      method: 'POST',
      body: { channel: 'CASHIER_CASH', idempotencyKey: 'refund-cust-001' },
    });
    const sessList2 = await srv.request('/api/customer-sessions', { token: ownerToken });
    const refSessId = sessList2.data.sessions.find(
      (s: { paymentReference: string }) => s.paymentReference === coRef.data.session.paymentReference
    ).id as number;

    await srv.request(`/api/customer-sessions/${refSessId}/cashier-confirm`, {
      method: 'POST',
      token: cashierToken,
      body: { paymentMethod: 'CASH' },
    });

    const refRes = await srv.request(`/api/customer-sessions/${refSessId}/refund`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'Customer cancelled before play' },
    });
    assert.equal(refRes.status, 200);
    assert.equal(refRes.data.state, 'REFUNDED');
  } finally {
    await srv.close();
  }
});

test('Safe DB migration upgrades legacy <=1000 SQLite CHECK constraint cleanly to <=3000 while preserving rows', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'roleta-mig-test-'));
  const dbPath = path.join(dir, 'legacy.db');

  try {
    // Seed a synthetic legacy DB with CHECK(total_circles <= 1000)
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE branches (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, address TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'ACTIVE', is_headquarters INTEGER NOT NULL DEFAULT 0, qr_token TEXT);
      INSERT INTO branches (code, name) VALUES ('BR-OLD', 'Old Branch');
      CREATE TABLE scratch_game_sets (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT NOT NULL, branch_id INTEGER, is_active INTEGER NOT NULL DEFAULT 1, legal_verified INTEGER NOT NULL DEFAULT 1);
      INSERT INTO scratch_game_sets (name, category) VALUES ('Adult Standard', 'ADULT');
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL);
      INSERT INTO users (email) VALUES ('owner@test.local');
      CREATE TABLE scratch_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        game_set_id INTEGER NOT NULL REFERENCES scratch_game_sets(id),
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        name TEXT NOT NULL,
        total_circles INTEGER NOT NULL CHECK (total_circles BETWEEN 1 AND 1000),
        circle_price REAL NOT NULL DEFAULT 1,
        package3_price REAL NOT NULL DEFAULT 5,
        santa_bonus_enabled INTEGER NOT NULL DEFAULT 1,
        santa_trigger_count INTEGER NOT NULL DEFAULT 3,
        consolation_enabled INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'DRAFT',
        created_by_user_id INTEGER NOT NULL REFERENCES users(id),
        published_rules_text TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        activated_at TEXT
      );
      INSERT INTO scratch_batches (game_set_id, branch_id, name, total_circles, created_by_user_id)
      VALUES (1, 1, 'Legacy 1000 Board', 1000, 1);
      CREATE TABLE scratch_circles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        batch_id INTEGER NOT NULL REFERENCES scratch_batches(id),
        play_id INTEGER,
        circle_number INTEGER NOT NULL CHECK (circle_number BETWEEN 1 AND 1000),
        status TEXT NOT NULL DEFAULT 'AVAILABLE',
        UNIQUE(batch_id, circle_number)
      );
      INSERT INTO scratch_circles (batch_id, circle_number) VALUES (1, 1000);
      CREATE TABLE game_config_proposals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        game_set_id INTEGER REFERENCES scratch_game_sets(id),
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        proposed_by_user_id INTEGER NOT NULL REFERENCES users(id),
        title TEXT NOT NULL,
        circle_price REAL NOT NULL DEFAULT 1,
        package3_price REAL NOT NULL DEFAULT 5,
        total_circles INTEGER NOT NULL DEFAULT 1000 CHECK (total_circles BETWEEN 1 AND 1000),
        status TEXT NOT NULL DEFAULT 'PENDING',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    raw.close();

    // Open with openDatabase -> triggers automatic backup + migration to 3000
    const appDb = openDatabase(dbPath);
    const preserved = appDb.sqlite
      .prepare("SELECT name, total_circles FROM scratch_batches WHERE name = 'Legacy 1000 Board'")
      .get() as { name: string; total_circles: number };
    assert.equal(preserved.total_circles, 1000);

    // Now inserting 3,000 circles must succeed!
    appDb.sqlite
      .prepare(
        `INSERT INTO scratch_batches (game_set_id, branch_id, name, total_circles, created_by_user_id)
         VALUES (1, 1, 'Upgraded 3000 Board', 3000, 1)`
      )
      .run();
    appDb.sqlite
      .prepare(`INSERT INTO scratch_circles (batch_id, circle_number) VALUES (2, 3000)`)
      .run();
    appDb.sqlite.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Separate prize photo upload updates Lucky Scratch vs Santa Bonus Wheel independently and rejects unsafe URLs', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');

    // Cashier is denied photo upload management
    const denied = await srv.request('/api/scratch/prize-photos', { token: cashierToken });
    assert.equal(denied.status, 403);

    const listRes = await srv.request('/api/scratch/prize-photos', { token: ownerToken });
    assert.equal(listRes.status, 200);
    assert.ok(Array.isArray(listRes.data.luckyScratch) && listRes.data.luckyScratch.length >= 1);
    assert.ok(Array.isArray(listRes.data.santaWheel) && listRes.data.santaWheel.length >= 1);

    const luckyItem = listRes.data.luckyScratch[0] as { prizeId: number; name: string };
    const santaItem = listRes.data.santaWheel[0] as { prizeId: number; name: string };

    // XSS vector blocked
    const xssRes = await srv.request(`/api/scratch/prize-photos/${luckyItem.prizeId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { imageUrl: 'javascript:alert(1)' },
    });
    assert.equal(xssRes.status, 400);

    // Distinct uploads for Lucky Scratch vs Santa Bonus Wheel
    const luckyUrl = 'https://cdn.example.com/lucky-car-photo.png';
    const santaUrl = 'https://cdn.example.com/santa-premium-photo.png';

    const upLucky = await srv.request(`/api/scratch/prize-photos/${luckyItem.prizeId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { imageUrl: luckyUrl },
    });
    assert.equal(upLucky.status, 200);

    const upSanta = await srv.request(`/api/scratch/prize-photos/${santaItem.prizeId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { imageUrl: santaUrl },
    });
    assert.equal(upSanta.status, 200);

    // Verify public branch endpoint exposes separate images in standardPrizes vs santaBonusPrizes
    const pubRes = await srv.request('/api/public/branch/BR-CUBAO');
    assert.equal(pubRes.status, 200);
    const stdMatch = (pubRes.data.standardPrizes as Array<{ id: number; imageUrl: string }>).find(
      (p) => p.id === luckyItem.prizeId
    );
    const santaMatch = (pubRes.data.santaBonusPrizes as Array<{ id: number; imageUrl: string }>).find(
      (p) => p.id === santaItem.prizeId
    );
    assert.equal(stdMatch?.imageUrl, luckyUrl);
    assert.equal(santaMatch?.imageUrl, santaUrl);
  } finally {
    await srv.close();
  }
});

