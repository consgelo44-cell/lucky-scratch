import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const systemSettings = pgTable('system_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').unique(), // Firebase Auth UID when linked via Google Sign-In
    email: text('email').notNull().unique(),
    fullName: text('full_name').notNull(),
    passwordHash: text('password_hash').notNull().default(''),
    role: text('role').notNull().default('CASHIER'), // 'OWNER' | 'MANAGER' | 'CASHIER'
    isActive: boolean('is_active').notNull().default(true),
    accountStatus: text('account_status').notNull().default('ACTIVE'), // 'ACTIVE' | 'SUSPENDED' | 'PENDING'
    emailVerified: boolean('email_verified').notNull().default(false),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    approvalStatus: text('approval_status').notNull().default('PENDING'), // 'PENDING' | 'APPROVED' | 'REJECTED'
    approvedByUserId: integer('approved_by_user_id'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    canViewConsolidated: boolean('can_view_consolidated').notNull().default(false),
    profilePicture: text('profile_picture'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_users_role_status').on(table.role, table.approvalStatus),
  ]
);

export const emailVerificationTokens = pgTable(
  'email_verification_tokens',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    otpHash: text('otp_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_email_verif_tokens_user').on(table.userId, table.consumedAt)]
);

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_pw_reset_tokens_user').on(table.userId, table.consumedAt)]
);

export const sessions = pgTable(
  'sessions',
  {
    id: serial('id').primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userAgent: text('user_agent').notNull().default(''),
    ipAddress: text('ip_address').notNull().default(''),
    lastActiveAt: timestamp('last_active_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_sessions_user_id').on(table.userId)]
);

export const loginAttempts = pgTable(
  'login_attempts',
  {
    id: serial('id').primaryKey(),
    emailIdentifier: text('email_identifier').notNull(),
    ipAddress: text('ip_address').notNull().default(''),
    success: boolean('success').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_login_attempts_email_date').on(table.emailIdentifier, table.createdAt)]
);

export const branches = pgTable(
  'branches',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    address: text('address').notNull().default(''),
    contactPhone: text('contact_phone').notNull().default(''),
    managerUserId: integer('manager_user_id').references(() => users.id, { onDelete: 'set null' }),
    openingDate: text('opening_date').notNull(),
    status: text('status').notNull().default('ACTIVE'), // 'ACTIVE' | 'PAUSED' | 'CLOSED'
    inventoryModel: text('inventory_model').notNull().default('CENTRAL_AND_BRANCH'),
    dailyExpenseBudget: doublePrecision('daily_expense_budget').notNull().default(500),
    lowCashThreshold: doublePrecision('low_cash_threshold').notNull().default(500),
    isOnline: boolean('is_online').notNull().default(true),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_branches_status').on(table.status)]
);

export const userBranches = pgTable(
  'user_branches',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_user_branches_pair').on(table.userId, table.branchId),
    index('idx_user_branches_user').on(table.userId),
  ]
);

export const branchDevices = pgTable('branch_devices', {
  id: serial('id').primaryKey(),
  branchId: integer('branch_id')
    .notNull()
    .references(() => branches.id, { onDelete: 'cascade' }),
  deviceCode: text('device_code').notNull().unique(),
  deviceName: text('device_name').notNull(),
  status: text('status').notNull().default('ACTIVE'),
  lastOnlineAt: timestamp('last_online_at', { withTimezone: true }),
  lastActivity: text('last_activity'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const warehouses = pgTable('warehouses', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  address: text('address').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const products = pgTable('products', {
  id: serial('id').primaryKey(),
  sku: text('sku').notNull().unique(),
  name: text('name').notNull(),
  category: text('category').notNull(),
  purchaseUnit: text('purchase_unit').notNull(),
  purchaseQuantity: doublePrecision('purchase_quantity').notNull(),
  totalPurchaseCost: doublePrecision('total_purchase_cost').notNull(),
  sellingUnit: text('selling_unit').notNull(),
  unitsPerPurchaseUnit: doublePrecision('units_per_purchase_unit').notNull(),
  unitCost: doublePrecision('unit_cost').notNull(),
  markupPercent: doublePrecision('markup_percent').notNull().default(30),
  suggestedSellingPrice: doublePrecision('suggested_selling_price').notNull().default(0),
  sellingPrice: doublePrecision('selling_price').notNull().default(0),
  minimumStockLevel: integer('minimum_stock_level').notNull().default(10),
  supplierName: text('supplier_name').notNull().default(''),
  lastPurchaseDate: text('last_purchase_date'),
  expirationDate: text('expiration_date'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const productCostHistory = pgTable('product_cost_history', {
  id: serial('id').primaryKey(),
  productId: integer('product_id')
    .notNull()
    .references(() => products.id, { onDelete: 'cascade' }),
  supplierName: text('supplier_name').notNull().default(''),
  purchaseUnit: text('purchase_unit').notNull(),
  purchaseQuantity: doublePrecision('purchase_quantity').notNull(),
  totalPurchaseCost: doublePrecision('total_purchase_cost').notNull(),
  unitCost: doublePrecision('unit_cost').notNull(),
  purchaseDate: text('purchase_date').notNull(),
  notes: text('notes').notNull().default(''),
  recordedByUserId: integer('recorded_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const inventory = pgTable(
  'inventory',
  {
    id: serial('id').primaryKey(),
    locationType: text('location_type').notNull(), // 'WAREHOUSE' | 'BRANCH'
    locationId: integer('location_id').notNull(),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_inventory_loc_prod').on(table.locationType, table.locationId, table.productId),
  ]
);

export const inventoryMovements = pgTable(
  'inventory_movements',
  {
    id: serial('id').primaryKey(),
    locationType: text('location_type').notNull(),
    locationId: integer('location_id').notNull(),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id),
    movementType: text('movement_type').notNull(),
    quantityDelta: integer('quantity_delta').notNull(),
    reason: text('reason').notNull(),
    referenceId: text('reference_id'),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_inv_movements_prod').on(table.productId, table.createdAt)]
);

export const legalAuthorizations = pgTable('legal_authorizations', {
  id: serial('id').primaryKey(),
  branchId: integer('branch_id').references(() => branches.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  issuingAuthority: text('issuing_authority').notNull(),
  referenceNumber: text('reference_number').notNull(),
  validFrom: text('valid_from').notNull(),
  validUntil: text('valid_until').notNull(),
  approvedRulesSummary: text('approved_rules_summary').notNull(),
  documentNotes: text('document_notes').notNull().default(''),
  status: text('status').notNull().default('DRAFT'),
  verifiedByUserId: integer('verified_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const games = pgTable('games', {
  id: serial('id').primaryKey(),
  branchId: integer('branch_id').references(() => branches.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  playPrice: doublePrecision('play_price').notNull(),
  effectiveDate: text('effective_date').notNull(),
  rulesText: text('rules_text').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const prizes = pgTable('prizes', {
  id: serial('id').primaryKey(),
  gameId: integer('game_id')
    .notNull()
    .references(() => games.id, { onDelete: 'cascade' }),
  productId: integer('product_id').references(() => products.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  category: text('category').notNull(),
  colorHex: text('color_hex').notNull().default('#0D9488'),
  unitCost: doublePrecision('unit_cost').notNull(),
  probabilityPercent: doublePrecision('probability_percent').notNull(),
  isConsolation: boolean('is_consolation').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const cashSessions = pgTable(
  'cash_sessions',
  {
    id: serial('id').primaryKey(),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id),
    openedByUserId: integer('opened_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    closedByUserId: integer('closed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    openingCash: doublePrecision('opening_cash').notNull(),
    actualClosingCash: doublePrecision('actual_closing_cash'),
    expectedClosingCash: doublePrecision('expected_closing_cash'),
    discrepancyAmount: doublePrecision('discrepancy_amount'),
    discrepancyReason: text('discrepancy_reason'),
    status: text('status').notNull().default('OPEN'),
    openedAt: timestamp('opened_at', { withTimezone: true }).defaultNow().notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (table) => [index('idx_cash_sessions_branch').on(table.branchId, table.status)]
);

export const payments = pgTable(
  'payments',
  {
    id: serial('id').primaryKey(),
    transactionRef: text('transaction_ref').notNull().unique(),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id),
    cashierUserId: integer('cashier_user_id').references(() => users.id, { onDelete: 'set null' }),
    cashSessionId: integer('cash_session_id').references(() => cashSessions.id, { onDelete: 'set null' }),
    amount: doublePrecision('amount').notNull(),
    paymentMethod: text('payment_method').notNull(), // 'CASH' | 'GCASH' | 'OTHER'
    status: text('status').notNull().default('COMPLETED'), // 'COMPLETED' | 'REFUNDED' | 'FAILED'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_payments_branch_date').on(table.branchId, table.createdAt)]
);

export const refunds = pgTable('refunds', {
  id: serial('id').primaryKey(),
  paymentId: integer('payment_id')
    .notNull()
    .unique()
    .references(() => payments.id),
  branchId: integer('branch_id')
    .notNull()
    .references(() => branches.id),
  amount: doublePrecision('amount').notNull(),
  reason: text('reason').notNull(),
  approvedByUserId: integer('approved_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const gameSessions = pgTable(
  'game_sessions',
  {
    id: serial('id').primaryKey(),
    sessionCode: text('session_code').notNull().unique(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id),
    deviceId: integer('device_id').references(() => branchDevices.id, { onDelete: 'set null' }),
    cashierUserId: integer('cashier_user_id').references(() => users.id, { onDelete: 'set null' }),
    gameId: integer('game_id').references(() => games.id, { onDelete: 'set null' }),
    paymentRef: text('payment_ref').notNull(),
    playPriceSnapshot: doublePrecision('play_price_snapshot').notNull(),
    prizeNameSnapshot: text('prize_name_snapshot').notNull(),
    prizeCostSnapshot: doublePrecision('prize_cost_snapshot').notNull(),
    probabilitySnapshot: doublePrecision('probability_snapshot').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_game_sessions_branch_date').on(table.branchId, table.createdAt)]
);

export const expenses = pgTable(
  'expenses',
  {
    id: serial('id').primaryKey(),
    branchId: integer('branch_id')
      .notNull()
      .references(() => branches.id),
    category: text('category').notNull(),
    expenseType: text('expense_type').notNull().default('VARIABLE'),
    allocationScope: text('allocation_scope').notNull().default('BRANCH'),
    recurrenceInterval: text('recurrence_interval').notNull().default('NONE'),
    effectiveMonth: text('effective_month'),
    description: text('description').notNull(),
    amount: doublePrecision('amount').notNull(),
    paymentSource: text('payment_source').notNull(),
    referenceNo: text('reference_no').notNull().default(''),
    recordedByUserId: integer('recorded_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_expenses_branch_date').on(table.branchId, table.createdAt)]
);

export const capitalMovements = pgTable('capital_movements', {
  id: serial('id').primaryKey(),
  movementType: text('movement_type').notNull(),
  branchId: integer('branch_id').references(() => branches.id, { onDelete: 'set null' }),
  amount: doublePrecision('amount').notNull(),
  direction: text('direction').notNull(), // 'INFLOW' | 'OUTFLOW'
  referenceNo: text('reference_no').notNull(),
  notes: text('notes').notNull().default(''),
  recordedByUserId: integer('recorded_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    userEmail: text('user_email'),
    branchCode: text('branch_code'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    details: text('details').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_audit_logs_created_at').on(table.createdAt)]
);

export const loginAudits = pgTable(
  'login_audits',
  {
    id: serial('id').primaryKey(),
    email: text('email').notNull(),
    success: boolean('success').notNull(),
    reason: text('reason').notNull(),
    ipAddress: text('ip_address').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_login_audits_email_date').on(table.email, table.createdAt)]
);

// Drizzle Relations
export const usersRelations = relations(users, ({ many }) => ({
  branchAssignments: many(userBranches),
  payments: many(payments),
}));

export const branchesRelations = relations(branches, ({ one, many }) => ({
  manager: one(users, {
    fields: [branches.managerUserId],
    references: [users.id],
  }),
  staffAssignments: many(userBranches),
  devices: many(branchDevices),
  games: many(games),
  payments: many(payments),
  expenses: many(expenses),
}));

export const userBranchesRelations = relations(userBranches, ({ one }) => ({
  user: one(users, {
    fields: [userBranches.userId],
    references: [users.id],
  }),
  branch: one(branches, {
    fields: [userBranches.branchId],
    references: [branches.id],
  }),
}));

export const gamesRelations = relations(games, ({ one, many }) => ({
  branch: one(branches, {
    fields: [games.branchId],
    references: [branches.id],
  }),
  prizes: many(prizes),
}));

export const prizesRelations = relations(prizes, ({ one }) => ({
  game: one(games, {
    fields: [prizes.gameId],
    references: [games.id],
  }),
  product: one(products, {
    fields: [prizes.productId],
    references: [products.id],
  }),
}));
