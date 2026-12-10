import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import type { AppDatabase } from './db.ts';
import {
  assertBranchAccess,
  createAuthMiddleware,
  requireRole,
  type AuthedRequest,
} from './security.ts';
import { buildCsvReport } from '../src/shared/businessLogic.ts';
import { addMoney, roundMoney } from '../src/shared/financeHelpers.ts';
import {
  calculateRestockRecommendation,
  calculateStockValue,
  evaluateExpirationStatus,
  type RestockUrgency,
} from '../src/shared/inventoryHelpers.ts';

const URGENCY_RANK: Record<RestockUrgency, number> = {
  OUT_OF_STOCK: 0,
  CRITICAL: 1,
  LOW: 2,
  HEALTHY: 3,
};

function resolveScope(sqlite: DatabaseSync, req: AuthedRequest) {
  const user = req.authUser!;
  const rawBranchId = req.query.branchId ? Number(req.query.branchId) : null;
  if (rawBranchId !== null) {
    if (!Number.isInteger(rawBranchId) || rawBranchId <= 0) {
      throw Object.assign(new Error('Invalid branchId.'), { statusCode: 400 });
    }
    assertBranchAccess(user, rawBranchId);
    return {
      branchIds: [rawBranchId],
      includeWarehouse: false,
      canSeeWarehouseAvail: user.role === 'OWNER',
    };
  }
  if (user.role === 'OWNER' || user.canViewConsolidated) {
    const all = sqlite.prepare('SELECT id FROM branches ORDER BY id ASC').all() as Array<{ id: number }>;
    return {
      branchIds: all.map((b) => b.id),
      includeWarehouse: user.role === 'OWNER',
      canSeeWarehouseAvail: user.role === 'OWNER',
    };
  }
  return {
    branchIds: [...user.branchIds],
    includeWarehouse: false,
    canSeeWarehouseAvail: false,
  };
}

function buildInventoryIntelligence(
  sqlite: DatabaseSync,
  branchIds: number[],
  includeWarehouse: boolean,
  canSeeWarehouseAvail: boolean,
  lookbackDays: number,
  targetCoverDays: number,
  now: Date = new Date()
) {
  const sinceDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  sinceDate.setUTCDate(sinceDate.getUTCDate() - (lookbackDays - 1));
  const sinceIso = sinceDate.toISOString().slice(0, 10);

  const products = sqlite
    .prepare(
      `SELECT id, sku, name, category, purchase_unit, selling_unit, units_per_purchase_unit,
              unit_cost, minimum_stock_level, supplier_name, expiration_date
       FROM products
       WHERE is_active = 1
       ORDER BY name ASC`
    )
    .all() as Array<{
    id: number;
    sku: string;
    name: string;
    category: string;
    purchase_unit: string;
    selling_unit: string;
    units_per_purchase_unit: number;
    unit_cost: number;
    minimum_stock_level: number;
    supplier_name: string;
    expiration_date: string | null;
  }>;

  const branchNameRows =
    branchIds.length > 0
      ? (sqlite
          .prepare(
            `SELECT id, name, code FROM branches WHERE id IN (${branchIds.map(() => '?').join(', ')})`
          )
          .all(...branchIds) as Array<{ id: number; name: string; code: string }>)
      : [];
  const branchNameMap = new Map(branchNameRows.map((b) => [b.id, `${b.name} (${b.code})`]));

  // Central warehouse stock map by product_id (only visible to OWNER)
  const whRows = canSeeWarehouseAvail
    ? (sqlite
        .prepare(
          `SELECT product_id, COALESCE(SUM(quantity), 0) as qty
           FROM inventory
           WHERE location_type = 'WAREHOUSE'
           GROUP BY product_id`
        )
        .all() as Array<{ product_id: number; qty: number }>)
    : [];
  const whByProduct = new Map(whRows.map((r) => [r.product_id, Number(r.qty)]));

  // Branch inventory rows inside authorized scope
  const branchInvRows =
    branchIds.length > 0
      ? (sqlite
          .prepare(
            `SELECT i.location_id as branch_id, i.product_id, i.quantity
             FROM inventory i
             WHERE i.location_type = 'BRANCH'
               AND i.location_id IN (${branchIds.map(() => '?').join(', ')})`
          )
          .all(...branchIds) as Array<{ branch_id: number; product_id: number; quantity: number }>)
      : [];

  // Recent consumption (`PRIZE_USED` + `SOLD`) per branch + product in lookback window
  const usageRows =
    branchIds.length > 0
      ? (sqlite
          .prepare(
            `SELECT location_id as branch_id, product_id,
                    COALESCE(SUM(ABS(quantity_delta)), 0) as consumed
             FROM inventory_movements
             WHERE location_type = 'BRANCH'
               AND location_id IN (${branchIds.map(() => '?').join(', ')})
               AND movement_type IN ('PRIZE_USED', 'SOLD')
               AND date(created_at) >= ?
             GROUP BY location_id, product_id`
          )
          .all(...branchIds, sinceIso) as Array<{
          branch_id: number;
          product_id: number;
          consumed: number;
        }>)
      : [];
  const usageMap = new Map(
    usageRows.map((r) => [`${r.branch_id}:${r.product_id}`, Number(r.consumed)])
  );

  // Pending unclaimed prize obligations per branch + product
  const pendingRows =
    branchIds.length > 0
      ? (sqlite
          .prepare(
            `SELECT branch_id, product_id, COALESCE(SUM(quantity), 0) as qty
             FROM redemptions
             WHERE status = 'PENDING' AND product_id IS NOT NULL
               AND branch_id IN (${branchIds.map(() => '?').join(', ')})
             GROUP BY branch_id, product_id`
          )
          .all(...branchIds) as Array<{ branch_id: number; product_id: number; qty: number }>)
      : [];
  const pendingMap = new Map(
    pendingRows.map((r) => [`${r.branch_id}:${r.product_id}`, Number(r.qty)])
  );

  // Build valuation & advisory restock recommendations
  const prodMap = new Map(products.map((p) => [p.id, p]));
  let branchInventoryValue = 0;
  let branchUnitsOnHand = 0;
  let pendingRedemptionUnits = 0;
  let pendingRedemptionValue = 0;

  const restockRecommendations: Array<{
    locationType: 'BRANCH';
    branchId: number;
    locationLabel: string;
    productId: number;
    sku: string;
    productName: string;
    category: string;
    supplierName: string;
    purchaseUnit: string;
    sellingUnit: string;
    unitCost: number;
    currentQty: number;
    pendingObligationQty: number;
    effectiveAvailableQty: number;
    minimumStockLevel: number;
    consumedInWindow: number;
    dailyVelocity: number;
    daysOfCover: number | null;
    targetStock: number;
    recommendedOrderQty: number;
    recommendedPurchaseUnits: number;
    estimatedRestockCost: number;
    warehouseAvailableQty: number | null;
    canFulfillFromWarehouse: boolean;
    urgency: RestockUrgency;
    reason: string;
  }> = [];

  for (const row of branchInvRows) {
    const prod = prodMap.get(row.product_id);
    if (!prod) continue;
    const key = `${row.branch_id}:${row.product_id}`;
    const consumed = usageMap.get(key) ?? 0;
    const pendingQty = pendingMap.get(key) ?? 0;
    const whAvail = canSeeWarehouseAvail ? whByProduct.get(row.product_id) ?? 0 : undefined;

    branchUnitsOnHand += row.quantity;
    branchInventoryValue = addMoney(
      branchInventoryValue,
      calculateStockValue(row.quantity, prod.unit_cost)
    );
    pendingRedemptionUnits += pendingQty;
    pendingRedemptionValue = addMoney(
      pendingRedemptionValue,
      calculateStockValue(pendingQty, prod.unit_cost)
    );

    const rec = calculateRestockRecommendation({
      currentQty: row.quantity,
      pendingObligationQty: pendingQty,
      minimumStockLevel: prod.minimum_stock_level,
      unitsConsumedInWindow: consumed,
      lookbackDays,
      targetCoverDays,
      unitCost: prod.unit_cost,
      unitsPerPurchaseUnit: prod.units_per_purchase_unit,
      warehouseAvailableQty: whAvail,
    });

    restockRecommendations.push({
      locationType: 'BRANCH',
      branchId: row.branch_id,
      locationLabel: branchNameMap.get(row.branch_id) ?? `Branch #${row.branch_id}`,
      productId: prod.id,
      sku: prod.sku,
      productName: prod.name,
      category: prod.category,
      supplierName: prod.supplier_name,
      purchaseUnit: prod.purchase_unit,
      sellingUnit: prod.selling_unit,
      unitCost: roundMoney(prod.unit_cost),
      currentQty: row.quantity,
      pendingObligationQty: pendingQty,
      effectiveAvailableQty: rec.effectiveAvailableQty,
      minimumStockLevel: prod.minimum_stock_level,
      consumedInWindow: consumed,
      dailyVelocity: rec.dailyVelocity,
      daysOfCover: rec.daysOfCover,
      targetStock: rec.targetStock,
      recommendedOrderQty: rec.recommendedOrderQty,
      recommendedPurchaseUnits: rec.recommendedPurchaseUnits,
      estimatedRestockCost: rec.estimatedRestockCost,
      warehouseAvailableQty: canSeeWarehouseAvail ? (whAvail ?? 0) : null,
      canFulfillFromWarehouse: rec.canFulfillFromWarehouse,
      urgency: rec.urgency,
      reason: rec.reason,
    });
  }

  restockRecommendations.sort(
    (a, b) =>
      URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency] ||
      (a.daysOfCover ?? 9999) - (b.daysOfCover ?? 9999) ||
      b.estimatedRestockCost - a.estimatedRestockCost
  );

  // Warehouse inventory value (for Owner consolidated scope)
  let warehouseInventoryValue = 0;
  let warehouseUnitsOnHand = 0;
  if (includeWarehouse) {
    for (const [productId, qty] of whByProduct.entries()) {
      const prod = prodMap.get(productId);
      if (!prod) continue;
      warehouseUnitsOnHand += qty;
      warehouseInventoryValue = addMoney(
        warehouseInventoryValue,
        calculateStockValue(qty, prod.unit_cost)
      );
    }
  }

  // Damaged & Expired loss valuation inside lookback window
  const lossWhere =
    includeWarehouse && branchIds.length > 0
      ? `(im.location_type = 'WAREHOUSE' OR (im.location_type = 'BRANCH' AND im.location_id IN (${branchIds.map(() => '?').join(', ')})))`
      : branchIds.length > 0
        ? `(im.location_type = 'BRANCH' AND im.location_id IN (${branchIds.map(() => '?').join(', ')}))`
        : '1 = 0';

  const lossRows =
    branchIds.length > 0 || includeWarehouse
      ? (sqlite
          .prepare(
            `SELECT im.id, im.location_type, im.location_id, im.product_id, im.movement_type,
                    ABS(im.quantity_delta) as units, im.reason, im.reference_id, im.created_at,
                    p.sku, p.name as product_name, p.unit_cost, u.full_name as recorded_by
             FROM inventory_movements im
             JOIN products p ON p.id = im.product_id
             LEFT JOIN users u ON u.id = im.user_id
             WHERE im.movement_type IN ('DAMAGED', 'EXPIRED')
               AND date(im.created_at) >= ?
               AND ${lossWhere}
             ORDER BY im.created_at DESC, im.id DESC
             LIMIT 100`
          )
          .all(sinceIso, ...branchIds) as Array<{
          id: number;
          location_type: string;
          location_id: number;
          product_id: number;
          movement_type: 'DAMAGED' | 'EXPIRED';
          units: number;
          reason: string;
          reference_id: string | null;
          created_at: string;
          sku: string;
          product_name: string;
          unit_cost: number;
          recorded_by: string | null;
        }>)
      : [];

  let damagedUnits = 0;
  let damagedLossValue = 0;
  let expiredUnits = 0;
  let expiredLossValue = 0;

  const lossBreakdown = lossRows.map((r) => {
    const val = calculateStockValue(r.units, r.unit_cost);
    if (r.movement_type === 'DAMAGED') {
      damagedUnits += r.units;
      damagedLossValue = addMoney(damagedLossValue, val);
    } else {
      expiredUnits += r.units;
      expiredLossValue = addMoney(expiredLossValue, val);
    }
    return {
      id: r.id,
      movementType: r.movement_type,
      locationLabel:
        r.location_type === 'WAREHOUSE'
          ? `Central Warehouse #${r.location_id}`
          : branchNameMap.get(r.location_id) ?? `Branch #${r.location_id}`,
      sku: r.sku,
      productName: r.product_name,
      units: Number(r.units),
      unitCost: roundMoney(r.unit_cost),
      lossValue: val,
      reason: r.reason,
      referenceId: r.reference_id || '',
      recordedBy: r.recorded_by || 'System',
      createdAt: r.created_at,
    };
  });

  // Expiring & already-expired on-hand watchlist
  const qtyByProductInScope = new Map<number, number>();
  for (const r of branchInvRows) {
    qtyByProductInScope.set(r.product_id, (qtyByProductInScope.get(r.product_id) ?? 0) + r.quantity);
  }
  if (includeWarehouse) {
    for (const [pid, qty] of whByProduct.entries()) {
      qtyByProductInScope.set(pid, (qtyByProductInScope.get(pid) ?? 0) + qty);
    }
  }

  const expiringProducts: Array<{
    productId: number;
    sku: string;
    productName: string;
    expirationDate: string;
    status: 'EXPIRED' | 'EXPIRING_SOON';
    daysUntilExpiry: number;
    unitsOnHand: number;
    atRiskValue: number;
  }> = [];

  for (const p of products) {
    const evalExp = evaluateExpirationStatus(p.expiration_date, now, 30);
    if (evalExp.status === 'EXPIRED' || evalExp.status === 'EXPIRING_SOON') {
      const units = qtyByProductInScope.get(p.id) ?? 0;
      expiringProducts.push({
        productId: p.id,
        sku: p.sku,
        productName: p.name,
        expirationDate: String(p.expiration_date).slice(0, 10),
        status: evalExp.status,
        daysUntilExpiry: evalExp.daysUntilExpiry ?? 0,
        unitsOnHand: units,
        atRiskValue: calculateStockValue(units, p.unit_cost),
      });
    }
  }
  expiringProducts.sort((a, b) => a.daysUntilExpiry - b.daysUntilExpiry);

  // Reward accounting reconciliation: REDEEMED claims vs PRIZE_USED inventory deductions
  let releasedRewardUnits = 0;
  let releasedRewardValue = 0;
  const rewardReconciliation: Array<{
    productId: number;
    sku: string;
    productName: string;
    redeemedUnits: number;
    deductedMovementUnits: number;
    pendingUnits: number;
    varianceUnits: number;
    releasedValue: number;
  }> = [];

  if (branchIds.length > 0) {
    const ph = branchIds.map(() => '?').join(', ');
    const redRows = sqlite
      .prepare(
        `SELECT r.product_id,
                COALESCE(SUM(CASE WHEN r.status = 'REDEEMED' THEN r.quantity ELSE 0 END), 0) as redeemed_units,
                COALESCE(SUM(CASE WHEN r.status = 'PENDING' THEN r.quantity ELSE 0 END), 0) as pending_units
         FROM redemptions r
         WHERE r.product_id IS NOT NULL
           AND r.branch_id IN (${ph})
           AND date(COALESCE(r.processed_at, r.created_at)) >= ?
         GROUP BY r.product_id`
      )
      .all(...branchIds, sinceIso) as Array<{
      product_id: number;
      redeemed_units: number;
      pending_units: number;
    }>;

    const prizeUsedRows = sqlite
      .prepare(
        `SELECT product_id, COALESCE(SUM(ABS(quantity_delta)), 0) as used_units
         FROM inventory_movements
         WHERE location_type = 'BRANCH'
           AND location_id IN (${ph})
           AND movement_type = 'PRIZE_USED'
           AND date(created_at) >= ?
         GROUP BY product_id`
      )
      .all(...branchIds, sinceIso) as Array<{ product_id: number; used_units: number }>;

    const redMap = new Map(redRows.map((r) => [r.product_id, r]));
    const usedMap = new Map(prizeUsedRows.map((r) => [r.product_id, Number(r.used_units)]));
    const pids = Array.from(new Set([...redMap.keys(), ...usedMap.keys()]));

    for (const pid of pids) {
      const prod = prodMap.get(pid);
      if (!prod) continue;
      const r = redMap.get(pid);
      const redeemed = Number(r?.redeemed_units ?? 0);
      const pending = Number(r?.pending_units ?? 0);
      const deducted = usedMap.get(pid) ?? 0;
      const val = calculateStockValue(redeemed, prod.unit_cost);
      releasedRewardUnits += redeemed;
      releasedRewardValue = addMoney(releasedRewardValue, val);
      rewardReconciliation.push({
        productId: pid,
        sku: prod.sku,
        productName: prod.name,
        redeemedUnits: redeemed,
        deductedMovementUnits: deducted,
        pendingUnits: pending,
        varianceUnits: deducted - redeemed,
        releasedValue: val,
      });
    }
    rewardReconciliation.sort((a, b) => Math.abs(b.varianceUnits) - Math.abs(a.varianceUnits) || b.redeemedUnits - a.redeemedUnits);
  }

  const actionableRecs = restockRecommendations.filter((r) => r.urgency !== 'HEALTHY');
  const estimatedRestockBudget = actionableRecs.reduce(
    (sum, r) => addMoney(sum, r.estimatedRestockCost),
    0
  );

  return {
    lookbackDays,
    targetCoverDays,
    sinceDate: sinceIso,
    summary: {
      totalSkus: products.length,
      totalUnitsOnHand: branchUnitsOnHand + warehouseUnitsOnHand,
      branchUnitsOnHand,
      warehouseUnitsOnHand,
      totalInventoryValue: addMoney(branchInventoryValue, warehouseInventoryValue),
      branchInventoryValue,
      warehouseInventoryValue,
      outOfStockCount: restockRecommendations.filter((r) => r.urgency === 'OUT_OF_STOCK').length,
      criticalStockCount: restockRecommendations.filter((r) => r.urgency === 'CRITICAL').length,
      lowStockCount: restockRecommendations.filter((r) => r.urgency === 'LOW').length,
      expiringSoonCount: expiringProducts.filter((e) => e.status === 'EXPIRING_SOON').length,
      expiredCount: expiringProducts.filter((e) => e.status === 'EXPIRED').length,
      pendingRedemptionUnits,
      pendingRedemptionValue,
      releasedRewardUnits,
      releasedRewardValue,
      damagedUnits,
      damagedLossValue,
      expiredUnits,
      expiredLossValue,
      totalShrinkageValue: addMoney(damagedLossValue, expiredLossValue),
      recommendedRestockCount: actionableRecs.length,
      estimatedRestockBudget,
    },
    restockRecommendations,
    lossBreakdown,
    expiringProducts,
    rewardReconciliation,
    advisoryNote:
      'Restocking suggestions are advisory estimates calculated from recent PRIZE_USED / SOLD velocity and minimum stock levels. Inventory purchases are tracked as assets until released as rewards.',
  };
}

export function registerInventoryIntelligenceRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);

  app.get(
    '/api/inventory/intelligence',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const { branchIds, includeWarehouse, canSeeWarehouseAvail } = resolveScope(sqlite, req);
        const days = Math.min(365, Math.max(7, Number(req.query.days) || 30));
        const targetDays = Math.min(90, Math.max(3, Number(req.query.targetDays) || 14));
        const intelligence = buildInventoryIntelligence(
          sqlite,
          branchIds,
          includeWarehouse,
          canSeeWarehouseAvail,
          days,
          targetDays
        );
        res.json({ intelligence });
      } catch (err) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode && statusCode >= 400 && statusCode < 600) {
          return res.status(statusCode).json({ error: (err as Error).message });
        }
        return res.status(500).json({ error: 'Unable to calculate inventory intelligence.' });
      }
    }
  );

  app.get(
    '/api/inventory/intelligence/export.csv',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const { branchIds, includeWarehouse, canSeeWarehouseAvail } = resolveScope(sqlite, req);
        const days = Math.min(365, Math.max(7, Number(req.query.days) || 30));
        const targetDays = Math.min(90, Math.max(3, Number(req.query.targetDays) || 14));
        const data = buildInventoryIntelligence(
          sqlite,
          branchIds,
          includeWarehouse,
          canSeeWarehouseAvail,
          days,
          targetDays
        );

        const rows: unknown[][] = [];
        for (const r of data.restockRecommendations) {
          rows.push([
            'RESTOCK_ADVISORY',
            r.locationLabel,
            r.sku,
            r.productName,
            r.urgency,
            r.currentQty,
            r.pendingObligationQty,
            r.dailyVelocity.toFixed(2),
            r.daysOfCover !== null ? r.daysOfCover : 'N/A',
            r.recommendedOrderQty,
            r.estimatedRestockCost.toFixed(2),
            r.reason,
          ]);
        }
        for (const l of data.lossBreakdown) {
          rows.push([
            `LOSS_${l.movementType}`,
            l.locationLabel,
            l.sku,
            l.productName,
            l.movementType,
            l.units,
            0,
            '',
            '',
            0,
            l.lossValue.toFixed(2),
            l.reason,
          ]);
        }

        const csv = buildCsvReport(
          [
            'Section',
            'Location',
            'SKU',
            'Product',
            'Status',
            'On Hand / Units',
            'Pending Claims',
            'Daily Velocity',
            'Days of Cover',
            'Suggested Restock Qty',
            'Est. Cost / Loss (PHP)',
            'Notes / Reason',
          ],
          rows
        );
        const dateStr = new Date().toISOString().slice(0, 10);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="roletang_swerte_inventory_intelligence_${dateStr}.csv"`
        );
        res.send(csv);
      } catch (err) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode && statusCode >= 400 && statusCode < 600) {
          return res.status(statusCode).json({ error: (err as Error).message });
        }
        return res.status(500).json({ error: 'Unable to export inventory intelligence CSV.' });
      }
    }
  );
}
