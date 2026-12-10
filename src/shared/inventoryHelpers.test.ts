import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateDailyVelocity,
  calculateDaysOfCover,
  calculateRestockRecommendation,
  calculateStockValue,
  evaluateExpirationStatus,
  validateMovementSign,
} from './inventoryHelpers.ts';

test('calculateDailyVelocity, calculateDaysOfCover, and calculateStockValue handle exact math', () => {
  assert.equal(calculateDailyVelocity(30, 10), 3);
  assert.equal(calculateDailyVelocity(0, 30), 0);
  assert.equal(calculateDaysOfCover(12, 3), 4);
  assert.equal(calculateDaysOfCover(12, 0), null);
  assert.equal(calculateStockValue(3, 0.35), 1.05);
  assert.equal(calculateStockValue(10, 19.99), 199.9);
});

test('calculateRestockRecommendation factors pending obligations and warehouse availability', () => {
  // All 5 on-hand units are reserved by 5 pending claims -> OUT_OF_STOCK
  const reservedOut = calculateRestockRecommendation({
    currentQty: 5,
    pendingObligationQty: 5,
    minimumStockLevel: 10,
    unitsConsumedInWindow: 30,
    lookbackDays: 30,
    targetCoverDays: 14,
    unitCost: 2.5,
    unitsPerPurchaseUnit: 10,
    warehouseAvailableQty: 50,
  });
  assert.equal(reservedOut.urgency, 'OUT_OF_STOCK');
  assert.equal(reservedOut.effectiveAvailableQty, 0);
  assert.equal(reservedOut.targetStock, 20);
  assert.equal(reservedOut.recommendedOrderQty, 20);
  assert.equal(reservedOut.recommendedPurchaseUnits, 2);
  assert.equal(reservedOut.estimatedRestockCost, 50);
  assert.equal(reservedOut.canFulfillFromWarehouse, true);

  // Healthy stock level needs 0 order
  const healthy = calculateRestockRecommendation({
    currentQty: 100,
    pendingObligationQty: 0,
    minimumStockLevel: 10,
    unitsConsumedInWindow: 30,
    lookbackDays: 30,
    targetCoverDays: 14,
    unitCost: 1,
    unitsPerPurchaseUnit: 20,
    warehouseAvailableQty: 0,
  });
  assert.equal(healthy.urgency, 'HEALTHY');
  assert.equal(healthy.recommendedOrderQty, 0);
  assert.equal(healthy.estimatedRestockCost, 0);
});

test('evaluateExpirationStatus classifies EXPIRED, EXPIRING_SOON, OK, and NONE', () => {
  const now = new Date('2026-12-06T12:00:00.000Z');
  assert.equal(evaluateExpirationStatus(null, now).status, 'NONE');
  assert.deepEqual(evaluateExpirationStatus('2026-12-01', now), {
    status: 'EXPIRED',
    daysUntilExpiry: -5,
  });
  assert.deepEqual(evaluateExpirationStatus('2026-12-20', now), {
    status: 'EXPIRING_SOON',
    daysUntilExpiry: 14,
  });
  assert.equal(evaluateExpirationStatus('2027-06-01', now).status, 'OK');
});

test('validateMovementSign prevents inverted inventory movement deltas', () => {
  assert.ok(validateMovementSign('DAMAGED', 5));
  assert.equal(validateMovementSign('DAMAGED', -5), null);
  assert.ok(validateMovementSign('EXPIRED', 2));
  assert.equal(validateMovementSign('EXPIRED', -2), null);
  assert.ok(validateMovementSign('SOLD', 1));
  assert.ok(validateMovementSign('RECEIVED', -10));
  assert.equal(validateMovementSign('RECEIVED', 10), null);
  assert.ok(validateMovementSign('RETURNED', -1));
  assert.equal(validateMovementSign('ADJUSTMENT', -3), null);
  assert.equal(validateMovementSign('ADJUSTMENT', 3), null);
  assert.ok(validateMovementSign('ADJUSTMENT', 0));
});
