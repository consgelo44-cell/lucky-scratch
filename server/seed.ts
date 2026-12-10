import type { DatabaseSync } from 'node:sqlite';
import { computeScratchFinancialProjection } from '../src/shared/scratchHelpers.ts';
import { runInTransaction } from './db.ts';
import { hashPassword, writeAuditLog } from './security.ts';

export const DEV_DEMO_PASSWORD = 'SwerteDemo!2026';

export function isDemoModeEnabled(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.ENABLE_DEMO_MODE !== 'false';
}

export function seedDevelopmentDemoData(sqlite: DatabaseSync): boolean {
  if (!isDemoModeEnabled()) return false;

  const userCountRow = sqlite.prepare('SELECT COUNT(*) as cnt FROM users').get() as {
    cnt: number;
  };
  if (userCountRow.cnt > 0) return false;

  runInTransaction(sqlite, () => {
    const pwHash = hashPassword(DEV_DEMO_PASSWORD);

    const ownerId = Number(
      sqlite
        .prepare(
          `INSERT INTO users (email, full_name, password_hash, role, is_active, email_verified, email_verified_at, can_view_consolidated)
           VALUES (?, ?, ?, 'OWNER', 1, 1, datetime('now'), 1)`
        )
        .run('owner@roletangswerte.local', 'Elena Mendoza (Super Admin)', pwHash).lastInsertRowid
    );

    const mgrCubaoId = Number(
      sqlite
        .prepare(
          `INSERT INTO users (email, full_name, password_hash, role, is_active, email_verified, email_verified_at, can_view_consolidated)
           VALUES (?, ?, ?, 'MANAGER', 1, 1, datetime('now'), 0)`
        )
        .run('manager.cubao@roletangswerte.local', 'Marco Santos (Cubao Manager)', pwHash)
        .lastInsertRowid
    );

    const cashierCubaoId = Number(
      sqlite
        .prepare(
          `INSERT INTO users (email, full_name, password_hash, role, is_active, email_verified, email_verified_at, can_view_consolidated)
           VALUES (?, ?, ?, 'CASHIER', 1, 1, datetime('now'), 0)`
        )
        .run('cashier.cubao@roletangswerte.local', 'Bea Cruz (Cubao Cashier)', pwHash)
        .lastInsertRowid
    );

    const mgrMarikinaId = Number(
      sqlite
        .prepare(
          `INSERT INTO users (email, full_name, password_hash, role, is_active, email_verified, email_verified_at, can_view_consolidated)
           VALUES (?, ?, ?, 'MANAGER', 1, 1, datetime('now'), 0)`
        )
        .run('manager.marikina@roletangswerte.local', 'Paolo Reyes (Marikina Manager)', pwHash)
        .lastInsertRowid
    );

    const branchCubaoId = Number(
      sqlite
        .prepare(
          `INSERT INTO branches (code, name, address, contact_phone, manager_user_id, opening_date, status, inventory_model, daily_expense_budget, low_cash_threshold, is_online, last_heartbeat_at)
           VALUES ('BR-CUBAO', 'Cubao Main Store', 'Aurora Blvd cor. Araneta, Quezon City', '+63 917 555 0101', ?, '2026-01-15', 'ACTIVE', 'CENTRAL_AND_BRANCH', 400, 400, 1, datetime('now'))`
        )
        .run(mgrCubaoId).lastInsertRowid
    );

    const branchMarikinaId = Number(
      sqlite
        .prepare(
          `INSERT INTO branches (code, name, address, contact_phone, manager_user_id, opening_date, status, inventory_model, daily_expense_budget, low_cash_threshold, is_online, last_heartbeat_at)
           VALUES ('BR-MARIKINA', 'Marikina Bayan Hub', 'J.P. Rizal St, Marikina City', '+63 917 555 0202', ?, '2026-03-01', 'ACTIVE', 'CENTRAL_AND_BRANCH', 350, 350, 1, datetime('now'))`
        )
        .run(mgrMarikinaId).lastInsertRowid
    );

    sqlite
      .prepare('INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)')
      .run(mgrCubaoId, branchCubaoId);
    sqlite
      .prepare('INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)')
      .run(cashierCubaoId, branchCubaoId);
    sqlite
      .prepare('INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)')
      .run(mgrMarikinaId, branchMarikinaId);

    const deviceCubaoId = Number(
      sqlite
        .prepare(
          `INSERT INTO branch_devices (branch_id, device_code, device_name, status, last_online_at, last_activity)
           VALUES (?, 'TAB-CUBAO-01', 'Cubao Counter Tablet 1', 'ACTIVE', datetime('now'), 'Ready for customer play')`
        )
        .run(branchCubaoId).lastInsertRowid
    );

    sqlite
      .prepare(
        `INSERT INTO branch_devices (branch_id, device_code, device_name, status, last_online_at, last_activity)
         VALUES (?, 'TAB-MARIKINA-01', 'Marikina Counter Tablet 1', 'ACTIVE', datetime('now'), 'Awaiting permit verification')`
      )
      .run(branchMarikinaId);

    const warehouseId = Number(
      sqlite
        .prepare(
          `INSERT INTO warehouses (code, name, address)
           VALUES ('WH-CENTRAL', 'Central Prize Warehouse', 'Quezon City Supply Depot')`
        )
        .run().lastInsertRowid
    );

    // Products with unit conversions
    const pCandyId = Number(
      sqlite
        .prepare(
          `INSERT INTO products (sku, name, category, purchase_unit, purchase_quantity, total_purchase_cost, selling_unit, units_per_purchase_unit, unit_cost, markup_percent, suggested_selling_price, selling_price, minimum_stock_level, supplier_name)
           VALUES ('PRZ-CANDY-01', 'Assorted Fruit Candy (Consolation)', 'Consolation', 'Pack', 1, 35, 'Piece', 100, 0.35, 100, 0.70, 0.70, 100, 'Divisoria Sweets Trading')`
        )
        .run().lastInsertRowid
    );

    const pStickerId = Number(
      sqlite
        .prepare(
          `INSERT INTO products (sku, name, category, purchase_unit, purchase_quantity, total_purchase_cost, selling_unit, units_per_purchase_unit, unit_cost, markup_percent, suggested_selling_price, selling_price, minimum_stock_level, supplier_name)
           VALUES ('PRZ-STICKER-02', 'Holographic Sticker Pack', 'Small Prize', 'Bundle', 1, 60, 'Piece', 60, 1.00, 50, 1.50, 1.50, 25, 'Manila Novelty Co.')`
        )
        .run().lastInsertRowid
    );

    const pToyCarId = Number(
      sqlite
        .prepare(
          `INSERT INTO products (sku, name, category, purchase_unit, purchase_quantity, total_purchase_cost, selling_unit, units_per_purchase_unit, unit_cost, markup_percent, suggested_selling_price, selling_price, minimum_stock_level, supplier_name)
           VALUES ('PRZ-CAR-03', 'Pull-Back Mini Toy Car', 'Medium Prize', 'Box', 1, 120, 'Piece', 40, 3.00, 40, 4.20, 4.50, 15, 'Manila Novelty Co.')`
        )
        .run().lastInsertRowid
    );

    const pPlushId = Number(
      sqlite
        .prepare(
          `INSERT INTO products (sku, name, category, purchase_unit, purchase_quantity, total_purchase_cost, selling_unit, units_per_purchase_unit, unit_cost, markup_percent, suggested_selling_price, selling_price, minimum_stock_level, supplier_name)
           VALUES ('PRZ-PLUSH-04', 'Mini Plush Keychain', 'Grand Prize', 'Dozen', 1, 144, 'Piece', 12, 12.00, 40, 16.80, 18.00, 10, 'Metro Toy Imports')`
        )
        .run().lastInsertRowid
    );

    const pGiftId = Number(
      sqlite
        .prepare(
          `INSERT INTO products (sku, name, category, purchase_unit, purchase_quantity, total_purchase_cost, selling_unit, units_per_purchase_unit, unit_cost, markup_percent, suggested_selling_price, selling_price, minimum_stock_level, supplier_name, last_purchase_date)
           VALUES ('PRZ-GIFT-05', 'Santa Grand Gift Pack', 'Santa Grand Prize', 'Pack', 1, 250, 'Piece', 5, 50.00, 40, 70.00, 70.00, 2, 'Metro Toy Imports', '2026-01-15')`
        )
        .run().lastInsertRowid
    );

    const costHistStmt = sqlite.prepare(
      `INSERT INTO product_cost_history (product_id, supplier_name, purchase_unit, purchase_quantity, total_purchase_cost, unit_cost, purchase_date, notes, recorded_by_user_id)
       VALUES (?, ?, ?, 1, ?, ?, '2026-01-15', 'Initial wholesale cost baseline', ?)`
    );
    costHistStmt.run(pCandyId, 'Divisoria Sweets Trading', 'Pack', 35, 0.35, ownerId);
    costHistStmt.run(pStickerId, 'Manila Novelty Co.', 'Bundle', 60, 1.00, ownerId);
    costHistStmt.run(pToyCarId, 'Manila Novelty Co.', 'Box', 120, 3.00, ownerId);
    costHistStmt.run(pPlushId, 'Metro Toy Imports', 'Dozen', 144, 12.00, ownerId);
    costHistStmt.run(pGiftId, 'Metro Toy Imports', 'Pack', 250, 50.00, ownerId);

    // Inventory across Warehouse & Branches
    const invStmt = sqlite.prepare(
      `INSERT INTO inventory (location_type, location_id, product_id, quantity) VALUES (?, ?, ?, ?)`
    );
    invStmt.run('WAREHOUSE', warehouseId, pCandyId, 800);
    invStmt.run('WAREHOUSE', warehouseId, pStickerId, 180);
    invStmt.run('WAREHOUSE', warehouseId, pToyCarId, 80);
    invStmt.run('WAREHOUSE', warehouseId, pPlushId, 36);
    invStmt.run('WAREHOUSE', warehouseId, pGiftId, 5);

    invStmt.run('BRANCH', branchCubaoId, pCandyId, 1000);
    invStmt.run('BRANCH', branchCubaoId, pStickerId, 80);
    invStmt.run('BRANCH', branchCubaoId, pToyCarId, 60);
    invStmt.run('BRANCH', branchCubaoId, pPlushId, 40);
    invStmt.run('BRANCH', branchCubaoId, pGiftId, 3);

    invStmt.run('BRANCH', branchMarikinaId, pCandyId, 120);
    invStmt.run('BRANCH', branchMarikinaId, pStickerId, 30);
    invStmt.run('BRANCH', branchMarikinaId, pToyCarId, 15);
    invStmt.run('BRANCH', branchMarikinaId, pPlushId, 6);

    // Sample transfer request awaiting approval for Marikina
    const transferId = Number(
      sqlite
        .prepare(
          `INSERT INTO stock_transfers (reference_no, source_type, source_id, destination_branch_id, status, notes, requested_by_user_id)
           VALUES ('TRF-DEMO-001', 'WAREHOUSE', ?, ?, 'REQUESTED', 'Weekly prize replenishment for Marikina', ?)`
        )
        .run(warehouseId, branchMarikinaId, mgrMarikinaId).lastInsertRowid
    );
    sqlite
      .prepare(
        `INSERT INTO stock_transfer_items (transfer_id, product_id, quantity) VALUES (?, ?, ?)`
      )
      .run(transferId, pCandyId, 100);
    sqlite
      .prepare(
        `INSERT INTO stock_transfer_items (transfer_id, product_id, quantity) VALUES (?, ?, ?)`
      )
      .run(transferId, pToyCarId, 10);

    // Legal Authorizations: Cubao verified (DEMO), Marikina DRAFT (locked until verified!)
    sqlite
      .prepare(
        `INSERT INTO legal_authorizations (branch_id, title, issuing_authority, reference_number, valid_from, valid_until, approved_rules_summary, document_notes, status, verified_by_user_id, verified_at)
         VALUES (?, 'Store Promotional Wheel Permit (DEV DEMO)', 'LGU Business Permits & Licensing Office (Sample)', 'DEMO-BPLO-2026-001', '2026-01-01', '2027-12-31', 'P1 per spin; guaranteed candy consolation or toy prize; probabilities displayed clearly.', 'Sample development authorization record — replace with actual verified permits before production.', 'VERIFIED', ?, datetime('now'))`
      )
      .run(branchCubaoId, ownerId);

    sqlite
      .prepare(
        `INSERT INTO legal_authorizations (branch_id, title, issuing_authority, reference_number, valid_from, valid_until, approved_rules_summary, document_notes, status)
         VALUES (?, 'Marikina Store Wheel Permit (Pending Verification)', 'Marikina BPLO', 'MRK-PENDING-2026-002', '2026-03-01', '2027-03-01', 'P1 per spin; awaiting Owner document verification before enabling paid play.', 'Uploaded barangay clearance; waiting final LGU stamp verification.', 'DRAFT')`
      )
      .run(branchMarikinaId);

    // Game configurations for Cubao (Active) and Marikina (Active config, but blocked by DRAFT legal permit)
    const cubaoGameId = Number(
      sqlite
        .prepare(
          `INSERT INTO games (branch_id, name, description, play_price, effective_date, rules_text, is_active)
           VALUES (?, 'Roleta ng Bayan (Piso Play)', 'Every spin wins either a guaranteed sweet candy consolation or a toy prize!', 1.00, '2026-01-15', '1. Pay P1.00 at the counter (Cash or GCash). 2. Tap SPIN on the counter tablet. 3. Claim your winning prize or consolation candy immediately at the counter.', 1)`
        )
        .run(branchCubaoId).lastInsertRowid
    );

    const prizeStmt = sqlite.prepare(
      `INSERT INTO prizes (game_id, product_id, name, category, color_hex, unit_cost, probability_percent, is_consolation, is_active, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    );
    prizeStmt.run(cubaoGameId, pCandyId, 'Fruit Candy (Consolation)', 'Consolation', '#0F766E', 0.35, 76, 1, 1);
    prizeStmt.run(cubaoGameId, pStickerId, 'Holo Sticker', 'Small Prize', '#0284C7', 1.00, 15, 0, 2);
    prizeStmt.run(cubaoGameId, pToyCarId, 'Mini Toy Car', 'Medium Prize', '#D97706', 3.00, 7, 0, 3);
    prizeStmt.run(cubaoGameId, pPlushId, 'Plush Keychain', 'Grand Prize', '#DC2626', 12.00, 2, 0, 4);

    const marikinaGameId = Number(
      sqlite
        .prepare(
          `INSERT INTO games (branch_id, name, description, play_price, effective_date, rules_text, is_active)
           VALUES (?, 'Marikina Piso Roleta', 'Standard P1 promotional prize wheel.', 1.00, '2026-03-01', 'Paid play remains disabled until Legal Authorization is verified by the Owner.', 1)`
        )
        .run(branchMarikinaId).lastInsertRowid
    );
    prizeStmt.run(marikinaGameId, pCandyId, 'Fruit Candy (Consolation)', 'Consolation', '#0F766E', 0.35, 76, 1, 1);
    prizeStmt.run(marikinaGameId, pStickerId, 'Holo Sticker', 'Small Prize', '#0284C7', 1.00, 15, 0, 2);
    prizeStmt.run(marikinaGameId, pToyCarId, 'Mini Toy Car', 'Medium Prize', '#D97706', 3.00, 7, 0, 3);
    prizeStmt.run(marikinaGameId, pPlushId, 'Plush Keychain', 'Grand Prize', '#DC2626', 12.00, 2, 0, 4);

    // Capital & Open Cash Sessions
    sqlite
      .prepare(
        `INSERT INTO capital_movements (movement_type, branch_id, amount, direction, reference_no, notes, recorded_by_user_id)
         VALUES ('INITIAL_CAPITAL', NULL, 25000, 'INFLOW', 'CAP-2026-001', 'Initial business capital for multi-branch setup & prize stock', ?)`
      )
      .run(ownerId);

    sqlite
      .prepare(
        `INSERT INTO capital_movements (movement_type, branch_id, amount, direction, reference_no, notes, recorded_by_user_id)
         VALUES ('INVENTORY_PURCHASE', NULL, 4500, 'OUTFLOW', 'PO-2026-001', 'Initial wholesale prize stock purchase', ?)`
      )
      .run(ownerId);

    const cubaoCashSessionId = Number(
      sqlite
        .prepare(
          `INSERT INTO cash_sessions (branch_id, opened_by_user_id, opening_cash, status)
           VALUES (?, ?, 500, 'OPEN')`
        )
        .run(branchCubaoId, cashierCubaoId).lastInsertRowid
    );

    // Seed 3 historical completed demo plays in Cubao so reports and dashboards show real data immediately
    const demoPlays = [
      { ref: 'TXN-DEMO-001', idem: 'demo-idem-001', method: 'CASH', prizeId: 1, productId: pCandyId, prizeName: 'Fruit Candy (Consolation)', cost: 0.35, prob: 76, cons: 1, idx: 0 },
      { ref: 'TXN-DEMO-002', idem: 'demo-idem-002', method: 'GCASH', prizeId: 2, productId: pStickerId, prizeName: 'Holo Sticker', cost: 1.00, prob: 15, cons: 0, idx: 1 },
      { ref: 'TXN-DEMO-003', idem: 'demo-idem-003', method: 'CASH', prizeId: 1, productId: pCandyId, prizeName: 'Fruit Candy (Consolation)', cost: 0.35, prob: 76, cons: 1, idx: 0 },
    ];

    for (const p of demoPlays) {
      const paymentId = Number(
        sqlite
          .prepare(
            `INSERT INTO payments (transaction_ref, branch_id, cashier_user_id, cash_session_id, amount, payment_method, status)
             VALUES (?, ?, ?, ?, 1.00, ?, 'COMPLETED')`
          )
          .run(p.ref, branchCubaoId, cashierCubaoId, cubaoCashSessionId, p.method).lastInsertRowid
      );

      const sessionId = Number(
        sqlite
          .prepare(
            `INSERT INTO game_sessions (session_code, idempotency_key, branch_id, device_id, cashier_user_id, game_id, payment_id, play_price_snapshot, rules_snapshot)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1.00, 'Demo play session')`
          )
          .run(`GS-${p.ref}`, p.idem, branchCubaoId, deviceCubaoId, cashierCubaoId, cubaoGameId, paymentId)
          .lastInsertRowid
      );

      sqlite
        .prepare(
          `INSERT INTO game_outcomes (game_session_id, prize_id, prize_name_snapshot, prize_cost_snapshot, probability_snapshot, is_consolation_snapshot, slice_index)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(sessionId, p.prizeId, p.prizeName, p.cost, p.prob, p.cons, p.idx);

      sqlite
        .prepare(
          `INSERT INTO redemptions (game_session_id, branch_id, prize_id, product_id, quantity, status, processed_by_user_id, processed_at)
           VALUES (?, ?, ?, ?, 1, 'REDEEMED', ?, datetime('now'))`
        )
        .run(sessionId, branchCubaoId, p.prizeId, p.productId, cashierCubaoId);
    }

    sqlite
      .prepare(
        `INSERT INTO expenses (branch_id, category, expense_type, allocation_scope, recurrence_interval, description, amount, payment_source, reference_no, recorded_by_user_id)
         VALUES (?, 'Supplies', 'VARIABLE', 'BRANCH', 'NONE', 'Receipt paper & prize bags', 85, 'CASH_DRAWER', 'EXP-DEMO-001', ?)`
      )
      .run(branchCubaoId, mgrCubaoId);
    sqlite
      .prepare(
        `INSERT INTO expenses (branch_id, category, expense_type, allocation_scope, recurrence_interval, description, amount, payment_source, reference_no, recorded_by_user_id)
         VALUES (?, 'Rent / Stall Fee', 'RECURRING', 'BRANCH', 'MONTHLY', 'Cubao kiosk monthly stall allocation', 150, 'OWNER_DIRECT', 'EXP-DEMO-002', ?)`
      )
      .run(branchCubaoId, ownerId);
    sqlite
      .prepare(
        `INSERT INTO expenses (branch_id, category, expense_type, allocation_scope, recurrence_interval, description, amount, payment_source, reference_no, recorded_by_user_id)
         VALUES (?, 'Electricity & Utilities', 'VARIABLE', 'SHARED', 'MONTHLY', 'Shared kiosk power & internet meter', 90, 'OWNER_DIRECT', 'EXP-DEMO-003', ?)`
      )
      .run(branchCubaoId, ownerId);
    sqlite
      .prepare(
        `INSERT INTO expenses (branch_id, category, expense_type, allocation_scope, recurrence_interval, description, amount, payment_source, reference_no, recorded_by_user_id)
         VALUES (?, 'Permits & Fees', 'ONE_TIME', 'BRANCH', 'NONE', 'Barangay & booth clearance fee', 120, 'OWNER_DIRECT', 'EXP-DEMO-004', ?)`
      )
      .run(branchCubaoId, ownerId);

    sqlite
      .prepare(
        `INSERT INTO notifications (branch_id, severity, category, dedup_key, title, message)
         VALUES (?, 'WARNING', 'LEGAL_AUTHORIZATION', 'demo-marikina-legal', 'Marikina Hub Paid Play Locked', 'Marikina Store Wheel Permit is still in DRAFT status. Paid play remains blocked until verified by the Owner.')`
      )
      .run(branchMarikinaId);

    // Sample Scratch-to-Reveal Game Sets & Active 60-Circle Batch (Cubao Demo)
    // Uses existing seeded demo products so inventory/finance totals stay fully intact.
    const adultSetId = Number(
      sqlite
        .prepare(
          `INSERT INTO scratch_game_sets (
             code, name, category, branch_id, description, theme_key,
             min_age, requires_age_verification, legal_verified, legal_notes,
             legal_verified_by_user_id, legal_verified_at,
             single_play_enabled, single_price_centavos,
             package3_enabled, package3_price_centavos,
             package3_loss_candy_product_id, package3_loss_candy_qty,
             single_consolation_enabled, single_consolation_product_id, single_consolation_qty,
             target_profit_percent, max_reward_budget_percent, reveal_threshold_percent,
             reservation_ttl_seconds, is_active, created_by_user_id
           )
           VALUES (
             'DEMO-ADULT-01', 'Classic Gold Scratch (18+ Demo)', 'ADULT', ?,
             'Ready-to-test demo set: ₱1 single circle or ₱5 3-circle package (max 1 win, 3 candies on loss) with Santa Bonus Wheel.',
             'festive_santa',
             18, 1, 1, 'DEV DEMO authorization — replace with verified permit before live store use.',
             ?, datetime('now'),
             1, 100,
             1, 500,
             ?, 3,
             0, ?, 1,
             40, 60, 55,
             180, 1, ?
           )`
        )
        .run(branchCubaoId, ownerId, pCandyId, pCandyId, ownerId).lastInsertRowid
    );

    // Locked Youth Demo Set (demonstrates default legal verification lock)
    sqlite
      .prepare(
        `INSERT INTO scratch_game_sets (
           code, name, category, branch_id, description, theme_key,
           min_age, requires_age_verification, legal_verified, legal_notes,
           single_play_enabled, single_price_centavos,
           package3_enabled, package3_price_centavos,
           package3_loss_candy_product_id, package3_loss_candy_qty,
           single_consolation_enabled, target_profit_percent, max_reward_budget_percent,
           is_active, created_by_user_id
         )
         VALUES (
           'DEMO-YOUTH-01', 'Youth Arcade Scratch (Locked Demo)', 'YOUTH', ?,
           'Paid Youth set stays locked until Super Admin completes legal verification.',
           'youth_arcade',
           7, 0, 0, 'Pending Super Admin legal compliance verification.',
           1, 100,
           1, 500,
           ?, 3,
           0, 40, 60,
           0, ?
         )`
      )
      .run(branchCubaoId, pCandyId, ownerId);

    const demoScratchPrizes = [
      {
        poolType: 'MAIN' as const,
        productId: pStickerId,
        name: 'Holographic Sticker Pack',
        unitCostCentavos: 100,
        totalQuantity: 45,
        colorHex: '#0284C7',
        weight: 1,
      },
      {
        poolType: 'MAIN' as const,
        productId: pToyCarId,
        name: 'Pull-Back Mini Toy Car',
        unitCostCentavos: 300,
        totalQuantity: 35,
        colorHex: '#D97706',
        weight: 1,
      },
      {
        poolType: 'MAIN' as const,
        productId: pPlushId,
        name: 'Mini Plush Keychain',
        unitCostCentavos: 1200,
        totalQuantity: 25,
        colorHex: '#DC2626',
        weight: 1,
      },
      {
        poolType: 'SANTA_WHEEL' as const,
        productId: pToyCarId,
        name: 'Santa Mini Toy Car',
        unitCostCentavos: 300,
        totalQuantity: 5,
        colorHex: '#0D9488',
        weight: 3,
      },
      {
        poolType: 'SANTA_WHEEL' as const,
        productId: pPlushId,
        name: 'Santa Plush Keychain',
        unitCostCentavos: 1200,
        totalQuantity: 5,
        colorHex: '#DC2626',
        weight: 2,
      },
      {
        poolType: 'SANTA_WHEEL' as const,
        productId: pGiftId,
        name: 'Santa Grand Gift Pack',
        unitCostCentavos: 5000,
        totalQuantity: 2,
        colorHex: '#7C3AED',
        weight: 1,
      },
    ];

    const demoProjection = computeScratchFinancialProjection({
      totalCircles: 1000,
      singlePlayEnabled: true,
      singlePriceCentavos: 100,
      package3Enabled: true,
      package3PriceCentavos: 500,
      expectedPackage3SharePercent: 100,
      package3LossCandyQty: 3,
      candyUnitCostCentavos: 35,
      candyAvailableStock: 1000,
      singleConsolationEnabled: false,
      singleConsolationQty: 1,
      singleConsolationUnitCostCentavos: 35,
      santaBonusEnabled: true,
      santaTriggerCount: 8,
      prizes: demoScratchPrizes,
      targetProfitPercent: 40,
      maxRewardBudgetPercent: 60,
      estimatedOperatingExpensesCentavos: 0,
      estimatedPaymentFeePercent: 0,
      category: 'ADULT',
      legalVerified: true,
    });

    const demoBatchId = Number(
      sqlite
        .prepare(
          `INSERT INTO scratch_batches (
             game_set_id, branch_id, batch_code, name, config_version,
             total_circles, status, assignment_mode, expected_package3_share_percent,
             estimated_operating_expenses_centavos, estimated_payment_fee_percent,
             santa_bonus_enabled, santa_trigger_count, published_rules_text,
             projection_json, probabilities_json,
             created_by_user_id, approved_by_user_id, approved_at, activated_at
           )
           VALUES (
             ?, ?, 'SCR-DEMO-1000', 'Demo Fiesta 1,000-Circle Board', 1,
             1000, 'ACTIVE', 'PACKAGE_BASED', 100,
             0, 0,
             1, 8,
             'Pick 1 circle (₱1) or 3 circles (₱5 package). ₱5 package awards max 1 prize win, or 3 Fruit Candies on loss. Reveal a Santa circle to unlock 1 free Santa Bonus Wheel spin!',
             ?, ?,
             ?, ?, datetime('now'), datetime('now')
           )`
        )
        .run(
          adultSetId,
          branchCubaoId,
          JSON.stringify(demoProjection),
          JSON.stringify(demoProjection.probabilities),
          ownerId,
          ownerId
        ).lastInsertRowid
    );

    const scratchPrizeStmt = sqlite.prepare(
      `INSERT INTO scratch_batch_prizes (
         batch_id, pool_type, product_id, name, color_hex,
         unit_cost_centavos, total_quantity, remaining_quantity, weight, sort_order
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    demoScratchPrizes.forEach((p, idx) => {
      scratchPrizeStmt.run(
        demoBatchId,
        p.poolType,
        p.productId,
        p.name,
        p.colorHex,
        p.unitCostCentavos,
        p.totalQuantity,
        p.totalQuantity,
        p.weight,
        idx + 1
      );
    });

    const circleStmt = sqlite.prepare(
      `INSERT INTO scratch_circles (batch_id, circle_number, status) VALUES (?, ?, 'AVAILABLE')`
    );
    for (let n = 1; n <= 1000; n++) {
      circleStmt.run(demoBatchId, n);
    }

    sqlite
      .prepare(`INSERT OR REPLACE INTO system_settings (key, value) VALUES ('is_demo_data', 'true')`)
      .run();

    writeAuditLog(sqlite, {
      userId: ownerId,
      branchId: null,
      action: 'DEMO_DATA_SEEDED',
      entityType: 'SYSTEM',
      details: 'Initialized clearly labeled development demo dataset.',
    });
  });

  return true;
}

export function clearAndResetForProduction(
  sqlite: DatabaseSync,
  newOwner: { email: string; fullName: string; password: string }
): number {
  const pwHash = hashPassword(newOwner.password);
  return runInTransaction(sqlite, () => {
    const tablesToClear = [
      'scratch_batch_audit',
      'scratch_santa_spins',
      'scratch_circles',
      'scratch_plays',
      'scratch_batch_prizes',
      'scratch_config_proposals',
      'scratch_batches',
      'scratch_game_sets',
      'spin_authorizations',
      'branch_spin_locks',
      'redemptions',
      'game_outcomes',
      'game_sessions',
      'refunds',
      'payments',
      'cash_handovers',
      'cash_sessions',
      'expenses',
      'capital_movements',
      'prizes',
      'games',
      'legal_authorizations',
      'stock_transfer_items',
      'stock_transfers',
      'inventory_movements',
      'inventory',
      'product_cost_history',
      'products',
      'warehouses',
      'branch_devices',
      'user_branches',
      'branches',
      'notifications',
      'audit_logs',
      'login_audits',
      'sessions',
      'users',
    ];
    for (const table of tablesToClear) {
      sqlite.prepare(`DELETE FROM ${table}`).run();
    }

    const ownerId = Number(
      sqlite
        .prepare(
          `INSERT INTO users (email, full_name, password_hash, role, is_active, can_view_consolidated)
           VALUES (?, ?, ?, 'OWNER', 1, 1)`
        )
        .run(newOwner.email, newOwner.fullName, pwHash).lastInsertRowid
    );

    sqlite
      .prepare(
        `INSERT INTO warehouses (code, name, address) VALUES ('WH-CENTRAL', 'Central Warehouse', '')`
      )
      .run();
    sqlite
      .prepare(`INSERT OR REPLACE INTO system_settings (key, value) VALUES ('is_demo_data', 'false')`)
      .run();
    sqlite
      .prepare(`INSERT OR REPLACE INTO system_settings (key, value) VALUES ('emergency_paused', 'false')`)
      .run();
    sqlite
      .prepare(`INSERT OR REPLACE INTO system_settings (key, value) VALUES ('emergency_pause_reason', '')`)
      .run();

    writeAuditLog(sqlite, {
      userId: ownerId,
      branchId: null,
      action: 'PRODUCTION_RESET',
      entityType: 'SYSTEM',
      details: 'Cleared demo records and initialized clean production Owner account.',
    });

    return ownerId;
  });
}
