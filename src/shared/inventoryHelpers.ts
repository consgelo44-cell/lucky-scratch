import { roundMoney, toCentavos, fromCentavos } from './financeHelpers.ts';

export type RestockUrgency = 'OUT_OF_STOCK' | 'CRITICAL' | 'LOW' | 'HEALTHY';

export interface RestockRecommendationInput {
  currentQty: number;
  pendingObligationQty?: number;
  minimumStockLevel: number;
  unitsConsumedInWindow: number;
  lookbackDays: number;
  targetCoverDays: number;
  unitCost: number;
  unitsPerPurchaseUnit: number;
  warehouseAvailableQty?: number;
}

export interface RestockRecommendation {
  dailyVelocity: number;
  effectiveAvailableQty: number;
  daysOfCover: number | null;
  targetStock: number;
  recommendedOrderQty: number;
  recommendedPurchaseUnits: number;
  estimatedRestockCost: number;
  canFulfillFromWarehouse: boolean;
  urgency: RestockUrgency;
  reason: string;
}

export type ExpirationStatus = 'EXPIRED' | 'EXPIRING_SOON' | 'OK' | 'NONE';

/**
 * Average daily consumption rate over the lookback window (2 decimals).
 */
export function calculateDailyVelocity(unitsConsumed: number, lookbackDays: number): number {
  if (!Number.isFinite(unitsConsumed) || unitsConsumed <= 0) return 0;
  const days = Math.max(1, Math.floor(lookbackDays));
  return roundMoney(unitsConsumed / days);
}

/**
 * Estimated days until stock reaches zero at current velocity (`null` when no recent usage).
 */
export function calculateDaysOfCover(availableQty: number, dailyVelocity: number): number | null {
  if (!Number.isFinite(dailyVelocity) || dailyVelocity <= 0) return null;
  if (availableQty <= 0) return 0;
  return Math.floor(availableQty / dailyVelocity);
}

/**
 * Exact centavo valuation for a stock quantity multiplied by unit cost.
 */
export function calculateStockValue(quantity: number, unitCost: number): number {
  if (!Number.isFinite(quantity) || !Number.isFinite(unitCost) || quantity <= 0 || unitCost <= 0) {
    return 0;
  }
  return fromCentavos(Math.round(quantity * toCentavos(unitCost)));
}

/**
 * Advisory-only velocity-based restocking recommendation.
 * Accounts for pending unclaimed prize obligations so branches don't over-promise stock.
 */
export function calculateRestockRecommendation(
  input: RestockRecommendationInput
): RestockRecommendation {
  const currentQty = Math.max(0, Math.floor(input.currentQty));
  const pending = Math.max(0, Math.floor(input.pendingObligationQty ?? 0));
  const effectiveAvailableQty = Math.max(0, currentQty - pending);
  const minLevel = Math.max(0, Math.floor(input.minimumStockLevel));
  const targetDays = Math.max(1, Math.floor(input.targetCoverDays));
  const perPack = input.unitsPerPurchaseUnit > 0 ? input.unitsPerPurchaseUnit : 1;

  const dailyVelocity = calculateDailyVelocity(input.unitsConsumedInWindow, input.lookbackDays);
  const daysOfCover = calculateDaysOfCover(effectiveAvailableQty, dailyVelocity);

  const velocityTarget = dailyVelocity > 0 ? Math.ceil(dailyVelocity * targetDays) : 0;
  const baselineTarget = minLevel > 0 ? minLevel * 2 : 0;
  const targetStock = Math.max(velocityTarget, baselineTarget);

  let urgency: RestockUrgency = 'HEALTHY';
  let reason = 'Stock comfortably covers minimum level and recent demand.';

  if (effectiveAvailableQty <= 0) {
    urgency = 'OUT_OF_STOCK';
    reason =
      pending > 0 && currentQty > 0
        ? `All ${currentQty} unit(s) reserved by ${pending} pending claim(s).`
        : 'Out of stock — replenish before running spins on this prize.';
  } else if (
    effectiveAvailableQty <= Math.max(1, Math.floor(minLevel * 0.5)) ||
    (daysOfCover !== null && daysOfCover <= 3)
  ) {
    urgency = 'CRITICAL';
    reason =
      daysOfCover !== null && daysOfCover <= 3
        ? `~${daysOfCover} day(s) left at ${dailyVelocity.toFixed(1)}/day usage.`
        : `Critically below minimum stock (${effectiveAvailableQty} / min ${minLevel}).`;
  } else if (
    effectiveAvailableQty <= minLevel ||
    (daysOfCover !== null && daysOfCover <= Math.min(7, targetDays))
  ) {
    urgency = 'LOW';
    reason =
      daysOfCover !== null && daysOfCover <= Math.min(7, targetDays)
        ? `~${daysOfCover} day(s) of cover remaining at ${dailyVelocity.toFixed(1)}/day.`
        : `At or below minimum threshold (${effectiveAvailableQty} / min ${minLevel}).`;
  }

  const needsOrder = urgency !== 'HEALTHY' && targetStock > effectiveAvailableQty;
  const recommendedOrderQty = needsOrder ? targetStock - effectiveAvailableQty : 0;
  const recommendedPurchaseUnits =
    recommendedOrderQty > 0 ? Math.ceil(recommendedOrderQty / perPack) : 0;
  const estimatedRestockCost = calculateStockValue(recommendedOrderQty, input.unitCost);
  const warehouseAvail = Math.max(0, Math.floor(input.warehouseAvailableQty ?? 0));
  const canFulfillFromWarehouse = recommendedOrderQty > 0 && warehouseAvail >= recommendedOrderQty;

  return {
    dailyVelocity,
    effectiveAvailableQty,
    daysOfCover,
    targetStock,
    recommendedOrderQty,
    recommendedPurchaseUnits,
    estimatedRestockCost,
    canFulfillFromWarehouse,
    urgency,
    reason,
  };
}

/**
 * Classifies a product's expiration date relative to `now` (UTC).
 */
export function evaluateExpirationStatus(
  expirationDate: string | null | undefined,
  now: Date = new Date(),
  soonWindowDays: number = 30
): { status: ExpirationStatus; daysUntilExpiry: number | null } {
  const raw = (expirationDate ?? '').trim();
  if (!raw || !/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    return { status: 'NONE', daysUntilExpiry: null };
  }
  const isoDay = raw.slice(0, 10);
  const exp = new Date(`${isoDay}T00:00:00.000Z`);
  if (Number.isNaN(exp.getTime())) {
    return { status: 'NONE', daysUntilExpiry: null };
  }
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const days = Math.round((exp.getTime() - todayUtc.getTime()) / 86_400_000);
  if (days < 0) return { status: 'EXPIRED', daysUntilExpiry: days };
  if (days <= soonWindowDays) return { status: 'EXPIRING_SOON', daysUntilExpiry: days };
  return { status: 'OK', daysUntilExpiry: days };
}

/**
 * Enforces strict sign rules on inventory movement deltas to prevent inverted adjustments.
 */
export function validateMovementSign(
  movementType: 'RECEIVED' | 'SOLD' | 'DAMAGED' | 'EXPIRED' | 'ADJUSTMENT' | 'RETURNED',
  quantityDelta: number
): string | null {
  if (!Number.isInteger(quantityDelta) || quantityDelta === 0) {
    return 'Quantity change must be a non-zero whole number.';
  }
  if ((movementType === 'RECEIVED' || movementType === 'RETURNED') && quantityDelta < 0) {
    return `${movementType} movements must have a positive quantity.`;
  }
  if (
    (movementType === 'SOLD' || movementType === 'DAMAGED' || movementType === 'EXPIRED') &&
    quantityDelta > 0
  ) {
    return `${movementType} movements must deduct stock (use a negative quantity).`;
  }
  return null;
}
