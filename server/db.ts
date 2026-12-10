import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export interface AppDatabase {
  sqlite: DatabaseSync;
  dbPath: string;
}

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'CASHIER')),
  is_active INTEGER NOT NULL DEFAULT 1,
  email_verified INTEGER NOT NULL DEFAULT 0,
  email_verified_at TEXT,
  approval_status TEXT NOT NULL DEFAULT 'APPROVED' CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  approved_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  failed_login_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  can_view_consolidated INTEGER NOT NULL DEFAULT 0,
  profile_picture TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_verification_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS password_reset_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  last_active_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS login_audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  success INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  contact_phone TEXT NOT NULL DEFAULT '',
  manager_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  opening_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'CLOSED')),
  inventory_model TEXT NOT NULL DEFAULT 'CENTRAL_AND_BRANCH' CHECK (inventory_model IN ('CENTRAL_AND_BRANCH', 'BRANCH_ONLY')),
  daily_expense_budget REAL NOT NULL DEFAULT 500,
  low_cash_threshold REAL NOT NULL DEFAULT 500,
  is_online INTEGER NOT NULL DEFAULT 1,
  last_heartbeat_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, branch_id)
);

CREATE TABLE IF NOT EXISTS branch_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  device_code TEXT NOT NULL UNIQUE,
  device_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'REVOKED')),
  last_online_at TEXT,
  last_activity TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS warehouses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  purchase_unit TEXT NOT NULL,
  purchase_quantity REAL NOT NULL CHECK (purchase_quantity > 0),
  total_purchase_cost REAL NOT NULL CHECK (total_purchase_cost >= 0),
  selling_unit TEXT NOT NULL,
  units_per_purchase_unit REAL NOT NULL CHECK (units_per_purchase_unit > 0),
  unit_cost REAL NOT NULL CHECK (unit_cost >= 0),
  markup_percent REAL NOT NULL DEFAULT 30 CHECK (markup_percent >= 0),
  suggested_selling_price REAL NOT NULL DEFAULT 0,
  selling_price REAL NOT NULL DEFAULT 0,
  minimum_stock_level INTEGER NOT NULL DEFAULT 10,
  supplier_name TEXT NOT NULL DEFAULT '',
  expiration_date TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_type TEXT NOT NULL CHECK (location_type IN ('WAREHOUSE', 'BRANCH')),
  location_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(location_type, location_id, product_id)
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_type TEXT NOT NULL CHECK (location_type IN ('WAREHOUSE', 'BRANCH')),
  location_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('RECEIVED', 'TRANSFERRED_OUT', 'TRANSFERRED_IN', 'PRIZE_USED', 'SOLD', 'DAMAGED', 'EXPIRED', 'ADJUSTMENT', 'RETURNED')),
  quantity_delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  reference_id TEXT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stock_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference_no TEXT NOT NULL UNIQUE,
  source_type TEXT NOT NULL CHECK (source_type IN ('WAREHOUSE', 'BRANCH')),
  source_id INTEGER NOT NULL,
  destination_branch_id INTEGER NOT NULL REFERENCES branches(id),
  status TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'APPROVED', 'DISPATCHED', 'RECEIVED', 'REJECTED')),
  notes TEXT NOT NULL DEFAULT '',
  requested_by_user_id INTEGER NOT NULL REFERENCES users(id),
  approved_by_user_id INTEGER REFERENCES users(id),
  dispatched_at TEXT,
  received_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stock_transfer_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transfer_id INTEGER NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  received_quantity INTEGER
);

CREATE TABLE IF NOT EXISTS legal_authorizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  issuing_authority TEXT NOT NULL,
  reference_number TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  approved_rules_summary TEXT NOT NULL,
  document_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'VERIFIED', 'EXPIRED', 'REVOKED')),
  verified_by_user_id INTEGER REFERENCES users(id),
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  play_price REAL NOT NULL CHECK (play_price > 0),
  effective_date TEXT NOT NULL,
  rules_text TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS prizes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#0D9488',
  unit_cost REAL NOT NULL CHECK (unit_cost >= 0),
  probability_percent REAL NOT NULL CHECK (probability_percent > 0 AND probability_percent <= 100),
  is_consolation INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cash_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  opened_by_user_id INTEGER NOT NULL REFERENCES users(id),
  closed_by_user_id INTEGER REFERENCES users(id),
  opening_cash REAL NOT NULL CHECK (opening_cash >= 0),
  actual_closing_cash REAL,
  expected_closing_cash REAL,
  discrepancy_amount REAL,
  discrepancy_reason TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  opened_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS cash_handovers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cash_session_id INTEGER NOT NULL REFERENCES cash_sessions(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  amount REAL NOT NULL CHECK (amount > 0),
  notes TEXT NOT NULL DEFAULT '',
  recorded_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_ref TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  cashier_user_id INTEGER NOT NULL REFERENCES users(id),
  cash_session_id INTEGER REFERENCES cash_sessions(id),
  amount REAL NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'GCASH', 'OTHER')),
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'REFUNDED', 'FAILED')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id),
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  amount REAL NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  approved_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS game_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_code TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  device_id INTEGER REFERENCES branch_devices(id),
  cashier_user_id INTEGER NOT NULL REFERENCES users(id),
  game_id INTEGER NOT NULL REFERENCES games(id),
  payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id),
  play_price_snapshot REAL NOT NULL,
  rules_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS game_outcomes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_session_id INTEGER NOT NULL UNIQUE REFERENCES game_sessions(id) ON DELETE CASCADE,
  prize_id INTEGER NOT NULL REFERENCES prizes(id),
  prize_name_snapshot TEXT NOT NULL,
  prize_cost_snapshot REAL NOT NULL,
  probability_snapshot REAL NOT NULL,
  is_consolation_snapshot INTEGER NOT NULL,
  slice_index INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_session_id INTEGER NOT NULL UNIQUE REFERENCES game_sessions(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  prize_id INTEGER NOT NULL REFERENCES prizes(id),
  product_id INTEGER REFERENCES products(id),
  quantity INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'REDEEMED', 'CANCELLED')),
  cancel_reason TEXT,
  processed_by_user_id INTEGER REFERENCES users(id),
  processed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS product_cost_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  supplier_name TEXT NOT NULL DEFAULT '',
  purchase_unit TEXT NOT NULL,
  purchase_quantity REAL NOT NULL CHECK (purchase_quantity > 0),
  total_purchase_cost REAL NOT NULL CHECK (total_purchase_cost >= 0),
  unit_cost REAL NOT NULL CHECK (unit_cost >= 0),
  purchase_date TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  recorded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id),
  category TEXT NOT NULL,
  expense_type TEXT NOT NULL DEFAULT 'VARIABLE' CHECK (expense_type IN ('ONE_TIME', 'RECURRING', 'VARIABLE')),
  allocation_scope TEXT NOT NULL DEFAULT 'BRANCH' CHECK (allocation_scope IN ('BRANCH', 'SHARED')),
  recurrence_interval TEXT NOT NULL DEFAULT 'NONE' CHECK (recurrence_interval IN ('NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY')),
  effective_month TEXT,
  description TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  payment_source TEXT NOT NULL CHECK (payment_source IN ('CASH_DRAWER', 'GCASH', 'OWNER_DIRECT')),
  reference_no TEXT NOT NULL DEFAULT '',
  recorded_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS capital_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('INITIAL_CAPITAL', 'OWNER_INVESTMENT', 'LOAN_PROCEEDS', 'INVENTORY_PURCHASE', 'OWNER_WITHDRAWAL', 'OTHER_MOVEMENT')),
  branch_id INTEGER REFERENCES branches(id),
  amount REAL NOT NULL CHECK (amount > 0),
  direction TEXT NOT NULL CHECK (direction IN ('INFLOW', 'OUTFLOW')),
  reference_no TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  recorded_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER REFERENCES branches(id),
  severity TEXT NOT NULL CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
  category TEXT NOT NULL,
  dedup_key TEXT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  branch_id INTEGER REFERENCES branches(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS branch_fund_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference_no TEXT NOT NULL UNIQUE,
  idempotency_key TEXT UNIQUE,
  transfer_kind TEXT NOT NULL CHECK (transfer_kind IN ('BRANCH_ALLOCATION', 'BRANCH_TRANSFER', 'BANK_DEPOSIT', 'SAFE_WITHDRAWAL')),
  from_branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  to_branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  payment_channel TEXT NOT NULL CHECK (payment_channel IN ('CASH_DRAWER', 'GCASH', 'OTHER_DIGITAL', 'SAFE_BANK')),
  amount_centavos INTEGER NOT NULL CHECK (amount_centavos > 0),
  amount REAL NOT NULL CHECK (amount > 0),
  notes TEXT NOT NULL DEFAULT '',
  recorded_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS financial_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key TEXT UNIQUE,
  entry_type TEXT NOT NULL CHECK (entry_type IN (
    'INITIAL_CAPITAL', 'OWNER_INVESTMENT', 'LOAN_PROCEEDS',
    'BRANCH_ALLOCATION', 'BRANCH_TRANSFER_OUT', 'BRANCH_TRANSFER_IN',
    'INVENTORY_PURCHASE', 'OWNER_WITHDRAWAL', 'DEPOSIT',
    'REVENUE', 'REFUND', 'REWARD_COST', 'OPERATING_EXPENSE',
    'CASH_HANDOVER', 'DISCREPANCY', 'ADJUSTMENT'
  )),
  account_type TEXT NOT NULL CHECK (account_type IN (
    'CASH_DRAWER', 'GCASH', 'OTHER_DIGITAL', 'SAFE_BANK',
    'INVENTORY_ASSET', 'REVENUE', 'REWARD_COGS', 'OPERATING_EXPENSE',
    'OWNER_EQUITY', 'LIABILITY', 'ADJUSTMENT'
  )),
  direction TEXT NOT NULL CHECK (direction IN ('INFLOW', 'OUTFLOW')),
  amount_centavos INTEGER NOT NULL CHECK (amount_centavos > 0),
  amount REAL NOT NULL CHECK (amount > 0),
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  counterparty_branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  reference_no TEXT NOT NULL,
  source_table TEXT,
  source_id INTEGER,
  description TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  recorded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS automation_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL CHECK (category IN ('FINANCIAL', 'INVENTORY', 'BRANCH', 'COMPLIANCE', 'REPORTING')),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('SCHEDULED', 'EVENT', 'CONDITIONAL', 'MANUAL')),
  event_topic TEXT,
  interval_minutes INTEGER NOT NULL DEFAULT 60 CHECK (interval_minutes >= 5),
  condition_json TEXT NOT NULL DEFAULT '{}',
  action_type TEXT NOT NULL CHECK (action_type IN (
    'LEDGER_SYNC', 'LOW_STOCK_SCAN', 'EXPIRY_SCAN', 'CASH_VARIANCE_SCAN',
    'PNL_ANOMALY_SCAN', 'PERMIT_EXPIRY_SCAN', 'STALE_DRAWER_SCAN', 'DAILY_SUMMARY_SNAPSHOT'
  )),
  branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  max_retries INTEGER NOT NULL DEFAULT 3 CHECK (max_retries >= 0 AND max_retries <= 10),
  last_run_at TEXT,
  next_run_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS automation_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
  idempotency_key TEXT UNIQUE,
  trigger_source TEXT NOT NULL DEFAULT 'SCHEDULER' CHECK (trigger_source IN ('SCHEDULER', 'EVENT', 'MANUAL', 'RETRY')),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  locked_by TEXT,
  locked_at TEXT,
  scheduled_for TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  finished_at TEXT,
  last_error TEXT,
  result_summary TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS automation_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES automation_jobs(id) ON DELETE CASCADE,
  rule_id INTEGER NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
  attempt_no INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED')),
  duration_ms INTEGER NOT NULL DEFAULT 0,
  alerts_created INTEGER NOT NULL DEFAULT 0,
  records_processed INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS calendar_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'OPERATION' CHECK (category IN ('OPERATION', 'FINANCE', 'INVENTORY', 'PERMIT', 'MAINTENANCE', 'MEETING', 'REMINDER')),
  priority TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  start_time TEXT,
  end_time TEXT,
  all_day INTEGER NOT NULL DEFAULT 1,
  timezone TEXT NOT NULL DEFAULT 'Asia/Manila',
  recurrence_rule TEXT NOT NULL DEFAULT 'NONE' CHECK (recurrence_rule IN ('NONE', 'DAILY', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'YEARLY')),
  recurrence_interval INTEGER NOT NULL DEFAULT 1 CHECK (recurrence_interval >= 1 AND recurrence_interval <= 365),
  recurrence_until TEXT,
  parent_event_id INTEGER REFERENCES calendar_events(id) ON DELETE CASCADE,
  occurrence_key TEXT UNIQUE,
  source_table TEXT,
  source_id INTEGER,
  reminder_minutes_before INTEGER NOT NULL DEFAULT 1440 CHECK (reminder_minutes_before >= 0),
  reminder_sent_at TEXT,
  completed_at TEXT,
  completed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS report_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_key TEXT UNIQUE,
  report_type TEXT NOT NULL CHECK (report_type IN ('DAILY_EXECUTIVE', 'WEEKLY_PNL', 'MONTHLY_PNL', 'INVENTORY_HEALTH', 'BRANCH_COMPARISON')),
  period_label TEXT NOT NULL,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  trigger_source TEXT NOT NULL DEFAULT 'MANUAL' CHECK (trigger_source IN ('MANUAL', 'SCHEDULED')),
  summary_json TEXT NOT NULL DEFAULT '{}',
  csv_payload TEXT NOT NULL DEFAULT '',
  row_count INTEGER NOT NULL DEFAULT 0,
  generated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_branches_user ON user_branches(user_id);
CREATE INDEX IF NOT EXISTS idx_inventory_loc_prod ON inventory(location_type, location_id, product_id);
CREATE INDEX IF NOT EXISTS idx_game_sessions_branch_date ON game_sessions(branch_id, created_at);
CREATE INDEX IF NOT EXISTS idx_payments_branch_date ON payments(branch_id, created_at);
CREATE INDEX IF NOT EXISTS idx_redemptions_branch_status ON redemptions(branch_id, status);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(is_read, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_date ON audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_email_verif_user ON email_verification_codes(user_id, used_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_pw_reset_user ON password_reset_codes(user_id, used_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_branch_transfers_date ON branch_fund_transfers(created_at);
CREATE INDEX IF NOT EXISTS idx_fin_ledger_branch_date ON financial_ledger(branch_id, created_at);
CREATE INDEX IF NOT EXISTS idx_fin_ledger_type ON financial_ledger(entry_type, created_at);
CREATE INDEX IF NOT EXISTS idx_fin_ledger_source ON financial_ledger(source_table, source_id);
CREATE INDEX IF NOT EXISTS idx_auto_jobs_status_sched ON automation_jobs(status, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_auto_runs_rule_date ON automation_runs(rule_id, finished_at);
CREATE INDEX IF NOT EXISTS idx_calendar_events_dates ON calendar_events(start_date, end_date, status);
CREATE INDEX IF NOT EXISTS idx_calendar_events_branch ON calendar_events(branch_id, assigned_user_id);
CREATE TABLE IF NOT EXISTS rate_limit_hits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bucket_key TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scratch_game_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('YOUTH', 'ADULT')),
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  description TEXT NOT NULL DEFAULT '',
  theme_key TEXT NOT NULL DEFAULT 'classic_gold',
  min_age INTEGER NOT NULL DEFAULT 18 CHECK (min_age >= 0 AND min_age <= 120),
  requires_age_verification INTEGER NOT NULL DEFAULT 1,
  legal_verified INTEGER NOT NULL DEFAULT 0,
  legal_notes TEXT NOT NULL DEFAULT '',
  legal_verified_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  legal_verified_at TEXT,
  single_play_enabled INTEGER NOT NULL DEFAULT 1,
  single_price_centavos INTEGER NOT NULL DEFAULT 100 CHECK (single_price_centavos > 0),
  package3_enabled INTEGER NOT NULL DEFAULT 1,
  package3_price_centavos INTEGER NOT NULL DEFAULT 500 CHECK (package3_price_centavos > 0),
  package3_loss_candy_product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  package3_loss_candy_qty INTEGER NOT NULL DEFAULT 3 CHECK (package3_loss_candy_qty >= 0),
  single_consolation_enabled INTEGER NOT NULL DEFAULT 0,
  single_consolation_product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  single_consolation_qty INTEGER NOT NULL DEFAULT 1 CHECK (single_consolation_qty >= 0),
  target_profit_percent REAL NOT NULL DEFAULT 40 CHECK (target_profit_percent >= 0 AND target_profit_percent <= 95),
  max_reward_budget_percent REAL NOT NULL DEFAULT 60 CHECK (max_reward_budget_percent > 0 AND max_reward_budget_percent <= 100),
  reveal_threshold_percent INTEGER NOT NULL DEFAULT 55 CHECK (reveal_threshold_percent >= 20 AND reveal_threshold_percent <= 95),
  reservation_ttl_seconds INTEGER NOT NULL DEFAULT 180 CHECK (reservation_ttl_seconds >= 30 AND reservation_ttl_seconds <= 1800),
  campaign_start_date TEXT,
  campaign_end_date TEXT,
  is_active INTEGER NOT NULL DEFAULT 0,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS scratch_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_set_id INTEGER NOT NULL REFERENCES scratch_game_sets(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  batch_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  config_version INTEGER NOT NULL DEFAULT 1,
  total_circles INTEGER NOT NULL CHECK (total_circles >= 3 AND total_circles <= 1000),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'REVIEW', 'APPROVED', 'ACTIVE', 'PAUSED', 'COMPLETED', 'ARCHIVED')),
  assignment_mode TEXT NOT NULL DEFAULT 'PACKAGE_BASED' CHECK (assignment_mode IN ('PACKAGE_BASED')),
  expected_package3_share_percent REAL NOT NULL DEFAULT 70 CHECK (expected_package3_share_percent >= 0 AND expected_package3_share_percent <= 100),
  estimated_operating_expenses_centavos INTEGER NOT NULL DEFAULT 0 CHECK (estimated_operating_expenses_centavos >= 0),
  estimated_payment_fee_percent REAL NOT NULL DEFAULT 0 CHECK (estimated_payment_fee_percent >= 0 AND estimated_payment_fee_percent <= 25),
  santa_bonus_enabled INTEGER NOT NULL DEFAULT 0,
  santa_trigger_count INTEGER NOT NULL DEFAULT 0 CHECK (santa_trigger_count >= 0),
  published_rules_text TEXT NOT NULL DEFAULT '',
  projection_json TEXT NOT NULL DEFAULT '{}',
  probabilities_json TEXT NOT NULL DEFAULT '[]',
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT,
  activated_at TEXT,
  completed_at TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS scratch_batch_prizes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES scratch_batches(id) ON DELETE CASCADE,
  pool_type TEXT NOT NULL CHECK (pool_type IN ('MAIN', 'SANTA_WHEEL')),
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#0D9488',
  image_url TEXT NOT NULL DEFAULT '',
  unit_cost_centavos INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_centavos >= 0),
  total_quantity INTEGER NOT NULL CHECK (total_quantity >= 1),
  remaining_quantity INTEGER NOT NULL CHECK (remaining_quantity >= 0),
  weight REAL NOT NULL DEFAULT 1 CHECK (weight > 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS scratch_plays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  play_code TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  batch_id INTEGER NOT NULL REFERENCES scratch_batches(id) ON DELETE CASCADE,
  game_set_id INTEGER NOT NULL REFERENCES scratch_game_sets(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  category_snapshot TEXT NOT NULL CHECK (category_snapshot IN ('YOUTH', 'ADULT')),
  play_mode TEXT NOT NULL CHECK (play_mode IN ('SINGLE', 'PACKAGE_3')),
  status TEXT NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED', 'PAID', 'REVEALED', 'CLAIMED', 'EXPIRED', 'CANCELLED', 'REFUNDED')),
  cashier_user_id INTEGER NOT NULL REFERENCES users(id),
  customer_label TEXT NOT NULL DEFAULT '',
  age_verified INTEGER NOT NULL DEFAULT 0,
  payment_id INTEGER UNIQUE REFERENCES payments(id) ON DELETE SET NULL,
  payment_method TEXT NOT NULL DEFAULT 'CASH' CHECK (payment_method IN ('CASH', 'GCASH', 'OTHER')),
  price_centavos INTEGER NOT NULL CHECK (price_centavos > 0),
  selected_circles_json TEXT NOT NULL DEFAULT '[]',
  winning_circle_number INTEGER,
  config_version_snapshot INTEGER NOT NULL DEFAULT 1,
  outcome_type TEXT CHECK (outcome_type IN ('WIN', 'SANTA_BONUS', 'LOSS_CONSOLATION', 'LOSS_NO_REWARD')),
  prize_id INTEGER REFERENCES scratch_batch_prizes(id) ON DELETE SET NULL,
  reward_product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  reward_name_snapshot TEXT NOT NULL DEFAULT '',
  reward_quantity INTEGER NOT NULL DEFAULT 0 CHECK (reward_quantity >= 0),
  reward_unit_cost_centavos INTEGER NOT NULL DEFAULT 0 CHECK (reward_unit_cost_centavos >= 0),
  reward_total_cost_centavos INTEGER NOT NULL DEFAULT 0 CHECK (reward_total_cost_centavos >= 0),
  rules_snapshot TEXT NOT NULL DEFAULT '',
  santa_bonus_status TEXT NOT NULL DEFAULT 'NONE' CHECK (santa_bonus_status IN ('NONE', 'ELIGIBLE', 'SPUN', 'CLAIMED')),
  reserved_until TEXT,
  paid_at TEXT,
  revealed_at TEXT,
  claimed_at TEXT,
  claimed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS scratch_circles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES scratch_batches(id) ON DELETE CASCADE,
  circle_number INTEGER NOT NULL CHECK (circle_number >= 1 AND circle_number <= 1000),
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'RESERVED', 'SOLD', 'REVEALED')),
  play_id INTEGER REFERENCES scratch_plays(id) ON DELETE SET NULL,
  reserved_until TEXT,
  display_outcome TEXT CHECK (display_outcome IN ('WIN', 'SANTA_BONUS', 'LOSS')),
  display_label TEXT NOT NULL DEFAULT '',
  scratch_progress INTEGER NOT NULL DEFAULT 0 CHECK (scratch_progress >= 0 AND scratch_progress <= 100),
  revealed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(batch_id, circle_number)
);

CREATE TABLE IF NOT EXISTS scratch_santa_spins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scratch_play_id INTEGER NOT NULL UNIQUE REFERENCES scratch_plays(id) ON DELETE CASCADE,
  batch_id INTEGER NOT NULL REFERENCES scratch_batches(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  spin_code TEXT NOT NULL UNIQUE,
  prize_id INTEGER REFERENCES scratch_batch_prizes(id) ON DELETE SET NULL,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  prize_name_snapshot TEXT NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#DC2626',
  unit_cost_centavos INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_centavos >= 0),
  status TEXT NOT NULL DEFAULT 'SPUN' CHECK (status IN ('SPUN', 'CLAIMED')),
  spun_by_user_id INTEGER NOT NULL REFERENCES users(id),
  claimed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  spun_at TEXT NOT NULL DEFAULT (datetime('now')),
  claimed_at TEXT
);

CREATE TABLE IF NOT EXISTS scratch_batch_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES scratch_batches(id) ON DELETE CASCADE,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  reason TEXT NOT NULL DEFAULT '',
  before_json TEXT NOT NULL DEFAULT '{}',
  after_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS scratch_config_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  game_set_id INTEGER NOT NULL REFERENCES scratch_game_sets(id) ON DELETE CASCADE,
  batch_id INTEGER REFERENCES scratch_batches(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_REVIEW' CHECK (status IN ('PENDING_REVIEW', 'APPROVED', 'EDITED_APPROVED', 'REJECTED', 'ACTIVATED')),
  feasible INTEGER NOT NULL DEFAULT 0,
  target_roic_percent REAL NOT NULL DEFAULT 40,
  projected_roic_percent REAL NOT NULL DEFAULT 0,
  projected_margin_percent REAL NOT NULL DEFAULT 0,
  invested_capital_centavos INTEGER NOT NULL DEFAULT 0,
  allocated_opex_centavos INTEGER NOT NULL DEFAULT 0,
  feasibility_message TEXT NOT NULL DEFAULT '',
  proposal_json TEXT NOT NULL DEFAULT '{}',
  admin_notes TEXT NOT NULL DEFAULT '',
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS branch_spin_locks (
  branch_id INTEGER PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE,
  require_cashier_approval INTEGER NOT NULL DEFAULT 0 CHECK (require_cashier_approval IN (0, 1)),
  pin_hash TEXT,
  auto_lock_seconds INTEGER NOT NULL DEFAULT 180 CHECK (auto_lock_seconds BETWEEN 30 AND 900),
  failed_pin_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_pin_count >= 0),
  pin_locked_until TEXT,
  updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS spin_authorizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pass_code TEXT NOT NULL,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  game_id INTEGER REFERENCES games(id) ON DELETE SET NULL,
  device_id INTEGER REFERENCES branch_devices(id) ON DELETE SET NULL,
  payment_method TEXT NOT NULL DEFAULT 'CASH' CHECK (payment_method IN ('CASH', 'GCASH', 'OTHER')),
  approved_spins INTEGER NOT NULL DEFAULT 1 CHECK (approved_spins BETWEEN 1 AND 20),
  used_spins INTEGER NOT NULL DEFAULT 0 CHECK (used_spins >= 0),
  authorized_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CONSUMED', 'EXPIRED', 'CANCELLED')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  consumed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_report_snapshots_date ON report_snapshots(created_at, report_type);
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_key_time ON rate_limit_hits(bucket_key, created_at_ms);
CREATE INDEX IF NOT EXISTS idx_scratch_sets_cat ON scratch_game_sets(category, branch_id, is_active);
CREATE INDEX IF NOT EXISTS idx_scratch_batches_status ON scratch_batches(branch_id, status, game_set_id);
CREATE INDEX IF NOT EXISTS idx_scratch_prizes_batch ON scratch_batch_prizes(batch_id, pool_type);
CREATE INDEX IF NOT EXISTS idx_scratch_circles_batch_status ON scratch_circles(batch_id, status, circle_number);
CREATE INDEX IF NOT EXISTS idx_scratch_circles_play ON scratch_circles(play_id);
CREATE INDEX IF NOT EXISTS idx_scratch_plays_batch ON scratch_plays(batch_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_scratch_plays_branch ON scratch_plays(branch_id, category_snapshot, created_at);
CREATE INDEX IF NOT EXISTS idx_scratch_audit_batch ON scratch_batch_audit(batch_id, created_at);
CREATE INDEX IF NOT EXISTS idx_spin_auth_branch_status ON spin_authorizations(branch_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_product_cost_history_prod ON product_cost_history(product_id, purchase_date);
CREATE INDEX IF NOT EXISTS idx_scratch_proposals_branch ON scratch_config_proposals(branch_id, status, created_at);
`;

export function resolveDatabasePath(customPath?: string): string {
  const defaultPath = path.resolve(process.cwd(), 'data', 'roletang_swerte.db');
  let trimmed = customPath?.trim() ?? '';
  if (/^DB_PATH\s*=/i.test(trimmed)) {
    trimmed = trimmed.replace(/^DB_PATH\s*=/i, '').trim();
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (!trimmed) return defaultPath;
  if (trimmed === ':memory:') return ':memory:';

  const resolved = path.resolve(trimmed);
  const endsWithSeparator = trimmed.endsWith('/') || trimmed.endsWith('\\');
  const isExistingDir = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
  if (endsWithSeparator || isExistingDir) {
    return path.join(resolved, 'roletang_swerte.db');
  }
  return resolved;
}

export function openDatabase(customPath?: string): AppDatabase {
  const dbPath = resolveDatabasePath(customPath);
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const sqlite = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    sqlite.exec('PRAGMA journal_mode = WAL;');
  }
  sqlite.exec('PRAGMA busy_timeout = 5000;');
  sqlite.exec(SCHEMA_SQL);

  // Safe migration for pre-existing SQLite databases lacking email verification columns
  const userColumns = sqlite.prepare('PRAGMA table_info(users)').all() as { name: string }[];
  const userColNames = new Set(userColumns.map((c) => c.name));
  if (!userColNames.has('email_verified')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;');
    sqlite.exec(
      "ALTER TABLE users ADD COLUMN email_verified_at TEXT;"
    );
    // Mark pre-existing accounts as verified so existing deployments are not locked out
    sqlite.exec(
      "UPDATE users SET email_verified = 1, email_verified_at = datetime('now') WHERE email_verified = 0;"
    );
  } else if (!userColNames.has('email_verified_at')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN email_verified_at TEXT;');
  }
  if (!userColNames.has('must_change_password')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;');
  }
  if (!userColNames.has('failed_login_count')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN failed_login_count INTEGER NOT NULL DEFAULT 0;');
  }
  if (!userColNames.has('locked_until')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN locked_until TEXT;');
  }
  if (!userColNames.has('approval_status')) {
    sqlite.exec(
      "ALTER TABLE users ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'APPROVED' CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED'));"
    );
  }
  if (!userColNames.has('approved_by_user_id')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN approved_by_user_id INTEGER;');
  }
  if (!userColNames.has('approved_at')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN approved_at TEXT;');
    sqlite.exec(
      "UPDATE users SET approved_at = datetime('now') WHERE approval_status = 'APPROVED' AND approved_at IS NULL;"
    );
  }
  if (!userColNames.has('last_login_at')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN last_login_at TEXT;');
  }
  if (!userColNames.has('profile_picture')) {
    sqlite.exec('ALTER TABLE users ADD COLUMN profile_picture TEXT;');
  }

  const pwResetColumns = sqlite
    .prepare('PRAGMA table_info(password_reset_codes)')
    .all() as { name: string }[];
  const pwResetColNames = new Set(pwResetColumns.map((c) => c.name));
  if (!pwResetColNames.has('token_hash')) {
    sqlite.exec('ALTER TABLE password_reset_codes ADD COLUMN token_hash TEXT;');
  }

  // Safe additive migration for reserved_quantity tracking on inventory
  const invColumns = sqlite.prepare('PRAGMA table_info(inventory)').all() as { name: string }[];
  const invColNames = new Set(invColumns.map((c) => c.name));
  if (!invColNames.has('reserved_quantity')) {
    sqlite.exec(
      'ALTER TABLE inventory ADD COLUMN reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0);'
    );
  }
  sqlite.exec(
    'CREATE INDEX IF NOT EXISTS idx_pw_reset_token_hash ON password_reset_codes(token_hash);'
  );

  const sessionColumns = sqlite.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  const sessionColNames = new Set(sessionColumns.map((c) => c.name));
  if (!sessionColNames.has('user_agent')) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';");
  }
  if (!sessionColNames.has('ip_address')) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN ip_address TEXT NOT NULL DEFAULT '';");
  }
  if (!sessionColNames.has('last_active_at')) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN last_active_at TEXT NOT NULL DEFAULT '';");
    sqlite.exec("UPDATE sessions SET last_active_at = created_at WHERE last_active_at = '';");
  }

  // Safe additive migrations for products.last_purchase_date and expenses classification columns
  const prodColumns = sqlite.prepare('PRAGMA table_info(products)').all() as { name: string }[];
  const prodColNames = new Set(prodColumns.map((c) => c.name));
  if (!prodColNames.has('last_purchase_date')) {
    sqlite.exec('ALTER TABLE products ADD COLUMN last_purchase_date TEXT;');
  }

  const expColumns = sqlite.prepare('PRAGMA table_info(expenses)').all() as { name: string }[];
  const expColNames = new Set(expColumns.map((c) => c.name));
  if (!expColNames.has('expense_type')) {
    sqlite.exec(
      "ALTER TABLE expenses ADD COLUMN expense_type TEXT NOT NULL DEFAULT 'VARIABLE' CHECK (expense_type IN ('ONE_TIME', 'RECURRING', 'VARIABLE'));"
    );
  }
  if (!expColNames.has('allocation_scope')) {
    sqlite.exec(
      "ALTER TABLE expenses ADD COLUMN allocation_scope TEXT NOT NULL DEFAULT 'BRANCH' CHECK (allocation_scope IN ('BRANCH', 'SHARED'));"
    );
  }
  if (!expColNames.has('recurrence_interval')) {
    sqlite.exec(
      "ALTER TABLE expenses ADD COLUMN recurrence_interval TEXT NOT NULL DEFAULT 'NONE' CHECK (recurrence_interval IN ('NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'));"
    );
  }
  if (!expColNames.has('effective_month')) {
    sqlite.exec('ALTER TABLE expenses ADD COLUMN effective_month TEXT;');
  }

  // Ensure default emergency_pause, demo flags, and capital protection reserves exist if missing
  sqlite
    .prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES ('emergency_paused', 'false')`)
    .run();
  sqlite
    .prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES ('emergency_pause_reason', '')`)
    .run();
  sqlite
    .prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES ('is_demo_data', 'false')`)
    .run();
  sqlite
    .prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES ('business_name', 'Roletang Swerte')`)
    .run();
  sqlite
    .prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES ('target_roic_percent', '40')`)
    .run();
  sqlite
    .prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES ('operating_reserve_centavos', '50000')`)
    .run();
  sqlite
    .prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES ('emergency_reserve_centavos', '50000')`)
    .run();
  sqlite
    .prepare(`INSERT OR IGNORE INTO system_settings (key, value) VALUES ('capital_reporting_period', '30d')`)
    .run();

  // Additive column migration for dedicated per-pool prize images (Lucky Scratch vs Santa Bonus Wheel)
  const batchPrizeCols = sqlite
    .prepare('PRAGMA table_info(scratch_batch_prizes)')
    .all() as { name: string }[];
  if (!batchPrizeCols.some((c) => c.name === 'image_url')) {
    sqlite.exec(`ALTER TABLE scratch_batch_prizes ADD COLUMN image_url TEXT NOT NULL DEFAULT '';`);
  }

  return { sqlite, dbPath };
}

export function runInTransaction<T>(sqlite: DatabaseSync, fn: () => T): T {
  sqlite.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    sqlite.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      sqlite.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if transaction already closed
    }
    throw err;
  }
}

export const BACKUP_TABLE_ORDER = [
  'system_settings',
  'users',
  'branches',
  'user_branches',
  'branch_devices',
  'warehouses',
  'products',
  'product_cost_history',
  'inventory',
  'inventory_movements',
  'stock_transfers',
  'stock_transfer_items',
  'legal_authorizations',
  'games',
  'prizes',
  'cash_sessions',
  'cash_handovers',
  'payments',
  'refunds',
  'game_sessions',
  'game_outcomes',
  'redemptions',
  'expenses',
  'capital_movements',
  'branch_fund_transfers',
  'financial_ledger',
  'automation_rules',
  'automation_jobs',
  'automation_runs',
  'calendar_events',
  'report_snapshots',
  'scratch_game_sets',
  'scratch_batches',
  'scratch_config_proposals',
  'scratch_batch_prizes',
  'scratch_plays',
  'scratch_circles',
  'scratch_santa_spins',
  'scratch_batch_audit',
  'branch_spin_locks',
  'spin_authorizations',
  'notifications',
  'audit_logs',
] as const;

export function exportDatabaseSnapshot(sqlite: DatabaseSync): {
  exportedAt: string;
  version: number;
  tables: Record<string, Record<string, unknown>[]>;
} {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const table of BACKUP_TABLE_ORDER) {
    tables[table] = sqlite.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
  }
  return {
    exportedAt: new Date().toISOString(),
    version: 1,
    tables,
  };
}

export function restoreDatabaseSnapshot(
  sqlite: DatabaseSync,
  snapshot: { tables: Record<string, Record<string, unknown>[]> }
): void {
  sqlite.exec('PRAGMA foreign_keys = OFF;');
  try {
    runInTransaction(sqlite, () => {
      // Clear tables in reverse dependency order
      for (const table of [...BACKUP_TABLE_ORDER].reverse()) {
        sqlite.prepare(`DELETE FROM ${table}`).run();
      }
      sqlite.prepare('DELETE FROM sessions').run();
      sqlite.prepare('DELETE FROM email_verification_codes').run();
      sqlite.prepare('DELETE FROM password_reset_codes').run();

      for (const table of BACKUP_TABLE_ORDER) {
        const rows = snapshot.tables[table];
        if (!Array.isArray(rows) || rows.length === 0) continue;
        const columns = Object.keys(rows[0]);
        if (columns.length === 0) continue;
        // Validate column names strictly against actual schema columns (blocks unknown or prototype keys)
        const tableInfoRows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
        const allowedColumns = new Set(tableInfoRows.map((info) => info.name));
        for (const col of columns) {
          if (!/^[a-zA-Z0-9_]+$/.test(col) || !allowedColumns.has(col)) {
            throw new Error(`Invalid column identifier in backup: ${table}.${col}`);
          }
        }
        const placeholders = columns.map(() => '?').join(', ');
        const stmt = sqlite.prepare(
          `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`
        );
        for (const row of rows) {
          stmt.run(...columns.map((c) => (row[c] as string | number | null | Uint8Array) ?? null));
        }
      }
    });

    const fkErrors = sqlite.prepare('PRAGMA foreign_key_check').all();
    if (fkErrors.length > 0) {
      throw new Error('Restore integrity verification failed (foreign key mismatch).');
    }
  } finally {
    sqlite.exec('PRAGMA foreign_keys = ON;');
  }
}
