import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer } from '../server.ts';
import { DEV_DEMO_PASSWORD } from './seed.ts';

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
      : await res.text();
    return { status: res.status, data, headers: res.headers };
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
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      appDb.sqlite.close();
    },
  };
}

test('Module 3: POST /api/inventory/adjust enforces movement signs, blocks duplicate referenceId, and logs shrinkage in financial_ledger', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const prod = srv.appDb.sqlite
      .prepare('SELECT id, unit_cost FROM products ORDER BY id ASC LIMIT 1')
      .get() as { id: number; unit_cost: number };

    // Ensure sufficient branch 1 stock
    srv.appDb.sqlite
      .prepare(
        `INSERT INTO inventory (location_type, location_id, product_id, quantity)
         VALUES ('BRANCH', 1, ?, 50)
         ON CONFLICT(location_type, location_id, product_id) DO UPDATE SET quantity = 50`
      )
      .run(prod.id);

    // Inverted sign: positive DAMAGED rejected (400)
    const badPos = await srv.request('/api/inventory/adjust', {
      method: 'POST',
      token: ownerToken,
      body: {
        locationType: 'BRANCH',
        locationId: 1,
        productId: prod.id,
        movementType: 'DAMAGED',
        quantityDelta: 5,
        reason: 'Broken toy',
      },
    });
    assert.equal(badPos.status, 400);

    // Inverted sign: negative RECEIVED rejected (400)
    const badNeg = await srv.request('/api/inventory/adjust', {
      method: 'POST',
      token: ownerToken,
      body: {
        locationType: 'BRANCH',
        locationId: 1,
        productId: prod.id,
        movementType: 'RECEIVED',
        quantityDelta: -5,
        reason: 'Supplier delivery',
      },
    });
    assert.equal(badNeg.status, 400);

    // Valid DAMAGED deduction with referenceId
    const ok = await srv.request('/api/inventory/adjust', {
      method: 'POST',
      token: ownerToken,
      body: {
        locationType: 'BRANCH',
        locationId: 1,
        productId: prod.id,
        movementType: 'DAMAGED',
        quantityDelta: -4,
        reason: 'Water damaged box',
        referenceId: 'DMG-TEST-UNIQUE-01',
      },
    });
    assert.equal(ok.status, 200);

    // Duplicate referenceId blocked (409)
    const dup = await srv.request('/api/inventory/adjust', {
      method: 'POST',
      token: ownerToken,
      body: {
        locationType: 'BRANCH',
        locationId: 1,
        productId: prod.id,
        movementType: 'DAMAGED',
        quantityDelta: -4,
        reason: 'Water damaged box retry',
        referenceId: 'DMG-TEST-UNIQUE-01',
      },
    });
    assert.equal(dup.status, 409);

    // Stock only deducted once (50 - 4 = 46)
    const invAfter = srv.appDb.sqlite
      .prepare(
        `SELECT quantity FROM inventory WHERE location_type = 'BRANCH' AND location_id = 1 AND product_id = ?`
      )
      .get(prod.id) as { quantity: number };
    assert.equal(invAfter.quantity, 46);

    // Shrinkage write-off logged in financial_ledger when unit_cost > 0
    if (prod.unit_cost > 0) {
      const ledger = srv.appDb.sqlite
        .prepare(
          `SELECT account_type, direction, reference_no FROM financial_ledger
           WHERE source_table = 'inventory_movements' AND reference_no = 'DMG-TEST-UNIQUE-01'`
        )
        .get() as { account_type: string; direction: string; reference_no: string } | undefined;
      assert.ok(ledger, 'Expected INVENTORY_ASSET write-off in financial_ledger');
      assert.equal(ledger.account_type, 'INVENTORY_ASSET');
      assert.equal(ledger.direction, 'OUTFLOW');
    }
  } finally {
    await srv.close();
  }
});

test('Module 3: GET /api/inventory/intelligence computes loss valuation, expiration watchlist, RBAC, and CSV export', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const mgrCubaoToken = await srv.login('manager.cubao@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');

    // Cashier blocked (403)
    const cRes = await srv.request('/api/inventory/intelligence', { token: cashierToken });
    assert.equal(cRes.status, 403);

    // Manager blocked from other branch (403)
    const cross = await srv.request('/api/inventory/intelligence?branchId=2', {
      token: mgrCubaoToken,
    });
    assert.equal(cross.status, 403);

    // Set one product expiration date to yesterday to verify watchlist
    const prod = srv.appDb.sqlite
      .prepare('SELECT id, sku FROM products ORDER BY id ASC LIMIT 1')
      .get() as { id: number; sku: string };
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    srv.appDb.sqlite
      .prepare('UPDATE products SET expiration_date = ? WHERE id = ?')
      .run(yesterday, prod.id);

    const res = await srv.request('/api/inventory/intelligence?days=30&targetDays=14', {
      token: ownerToken,
    });
    assert.equal(res.status, 200);
    const intel = res.data.intelligence;
    assert.ok(intel.summary.totalSkus >= 1);
    assert.ok(intel.summary.expiredCount >= 1);
    assert.ok(intel.expiringProducts.some((e: { productId: number; status: string }) => e.productId === prod.id && e.status === 'EXPIRED'));

    // Manager default query hides warehouse stock column
    const mgrRes = await srv.request('/api/inventory/intelligence', { token: mgrCubaoToken });
    assert.equal(mgrRes.status, 200);
    assert.ok(
      mgrRes.data.intelligence.restockRecommendations.every(
        (r: { branchId: number; warehouseAvailableQty: number | null }) =>
          r.branchId === 1 && r.warehouseAvailableQty === null
      )
    );

    // Formula-safe CSV export
    const csvRes = await srv.request('/api/inventory/intelligence/export.csv?days=30', {
      token: ownerToken,
    });
    assert.equal(csvRes.status, 200);
    assert.match(String(csvRes.headers.get('content-type')), /text\/csv/);
    assert.match(String(csvRes.data), /Suggested Restock Qty/);
  } finally {
    await srv.close();
  }
});
