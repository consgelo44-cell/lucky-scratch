# Database Changes & Migrations — Roletang Swerte

All migrations are **additive, idempotent (`CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`)**, and preserve existing data. No production tables are dropped or truncated.

## 2026-12-06 — Module 1: Financial Ledger & Branch Fund Transfers (SQLite)

### New Table: `financial_ledger`
Immutable, centavo-precision ledger (`amount_centavos INTEGER`) recording every financial event with idempotency protection (`idempotency_key TEXT UNIQUE`).
- **Columns**: `id`, `idempotency_key`, `entry_type`, `account_type`, `direction` (`INFLOW`/`OUTFLOW`), `amount_centavos`, `amount`, `branch_id` (`ON DELETE SET NULL`), `counterparty_branch_id` (`ON DELETE SET NULL`), `reference_no`, `source_table`, `source_id`, `description`, `metadata_json`, `recorded_by_user_id` (`ON DELETE SET NULL`), `created_at`.
- **Entry Types**: `INITIAL_CAPITAL`, `OWNER_INVESTMENT`, `LOAN_PROCEEDS`, `BRANCH_ALLOCATION`, `BRANCH_TRANSFER_OUT`, `BRANCH_TRANSFER_IN`, `INVENTORY_PURCHASE`, `OWNER_WITHDRAWAL`, `DEPOSIT`, `REVENUE`, `REFUND`, `REWARD_COST`, `OPERATING_EXPENSE`, `CASH_HANDOVER`, `DISCREPANCY`, `ADJUSTMENT`.
- **Indexes**: `idx_fin_ledger_branch_date`, `idx_fin_ledger_type`, `idx_fin_ledger_source`.

### New Table: `branch_fund_transfers`
Tracks HQ-to-branch capital allocations, branch-to-branch transfers, bank deposits, and safe withdrawals. Excluded from consolidated revenue.
- **Columns**: `id`, `reference_no` (`UNIQUE`), `idempotency_key` (`UNIQUE`), `transfer_kind` (`BRANCH_ALLOCATION`, `BRANCH_TRANSFER`, `BANK_DEPOSIT`, `SAFE_WITHDRAWAL`), `from_branch_id` (`ON DELETE SET NULL`), `to_branch_id` (`ON DELETE SET NULL`), `payment_channel` (`CASH_DRAWER`, `GCASH`, `OTHER_DIGITAL`, `SAFE_BANK`), `amount_centavos`, `amount`, `notes`, `recorded_by_user_id`, `created_at`.
- **Index**: `idx_branch_transfers_date`.

### Backup / Restore Compatibility
- Added `branch_fund_transfers` and `financial_ledger` to `BACKUP_TABLE_ORDER` in `server/db.ts`.
- Pre-Module-1 JSON backups restore cleanly because `restoreDatabaseSnapshot` skips absent/empty tables.

### Rollback Plan
Because both tables are additive and all existing tables (`payments`, `refunds`, `expenses`, `capital_movements`, `cash_sessions`) remain intact, rollback requires only stopping writes to the new tables or restoring a pre-migration JSON snapshot via `POST /api/system/restore`.

## 2026-12-06 — Module 4: Centralized Automation Engine (SQLite)

### New Table: `automation_rules`
Stores built-in and custom event-based, scheduled, or conditional automation rules. 8 built-in rules (`financial_ledger_sync`, `pnl_anomaly_watch`, `cash_variance_watch`, `low_stock_restock_scan`, `product_expiry_scan`, `stale_cash_drawer_scan`, `permit_renewal_scan`, `daily_pnl_snapshot`) are seeded idempotently via `INSERT OR IGNORE` on startup.
- Built-in rules are protected from deletion (`is_system` / rule key guard); custom rules support full CRUD.

### New Table: `automation_jobs`
Persistent job queue with atomic DB-locked claiming (`status = 'PENDING' -> 'RUNNING'`), duplicate execution prevention (`idempotency_key TEXT UNIQUE`), retry tracking (`attempts`, `max_attempts`, exponential backoff capped at 120 minutes), and restart lock recovery on server boot.
- **Index**: `idx_auto_jobs_status_sched`

### New Table: `automation_runs`
Execution history and failure log per rule/job for Super Admin auditing and monitoring.
- **Index**: `idx_auto_runs_rule_date`

### Backup / Restore Compatibility
- Appended `automation_rules`, `automation_jobs`, and `automation_runs` to `BACKUP_TABLE_ORDER` in `server/db.ts`.
- Pre-Module-4 JSON backups restore cleanly because `restoreDatabaseSnapshot` skips absent/empty tables.

### Rollback Plan
All three tables are additive and independent of core transaction tables. Disabling the background ticker or restoring a pre-migration JSON snapshot safely reverts without affecting business or financial records.

## 2026-12-06 — Module 5: Advanced Business Calendar (SQLite)

### New Table: `calendar_events`
Stores branch-scoped and HQ operational events, recurring task definitions, materialized single-occurrence completions, and synced legal permit renewal reminders.
- **Columns**: `id`, `title`, `description`, `category` (`OPERATION`, `FINANCE`, `INVENTORY`, `PERMIT`, `MAINTENANCE`, `MEETING`, `REMINDER`), `priority` (`LOW`, `MEDIUM`, `HIGH`, `URGENT`), `status` (`SCHEDULED`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`), `branch_id` (`ON DELETE SET NULL`), `assigned_user_id` (`ON DELETE SET NULL`), `start_date`, `end_date`, `start_time`, `end_time`, `all_day`, `timezone` (default `'Asia/Manila'`), `recurrence_rule` (`NONE`, `DAILY`, `WEEKLY`, `BIWEEKLY`, `MONTHLY`, `YEARLY`), `recurrence_interval`, `recurrence_until`, `parent_event_id` (`ON DELETE CASCADE`), `occurrence_key` (`TEXT UNIQUE`), `source_table`, `source_id`, `reminder_minutes_before`, `reminder_sent_at`, `completed_at`, `completed_by_user_id`, `created_by_user_id`, `created_at`, `updated_at`.
- **Indexes**: `idx_calendar_events_dates`, `idx_calendar_events_branch`.

### Backup / Restore Compatibility
- Appended `calendar_events` to `BACKUP_TABLE_ORDER` in `server/db.ts`.
- Pre-Module-5 JSON backups restore cleanly because `restoreDatabaseSnapshot` skips absent/empty tables.

### Rollback Plan
`calendar_events` is additive and isolated from financial/inventory tables; reverting requires only removing writes or restoring a pre-migration snapshot via `POST /api/system/restore`.

## 2026-12-06 — Module 7: Notifications & Reporting (SQLite)

### New Table: `report_snapshots`
Stores immutable point-in-time executive, P&L, branch comparison, and inventory health report snapshots with frozen KPI summaries and CSV payloads.
- **Columns**: `id`, `snapshot_key` (`TEXT UNIQUE` for idempotency), `report_type` (`DAILY_EXECUTIVE`, `WEEKLY_PNL`, `MONTHLY_PNL`, `INVENTORY_HEALTH`, `BRANCH_COMPARISON`), `period_label`, `date_from`, `date_to`, `branch_id` (`ON DELETE SET NULL`), `trigger_source` (`MANUAL`, `SCHEDULED`), `summary_json`, `csv_payload`, `row_count`, `generated_by_user_id` (`ON DELETE SET NULL`), `created_at`.
- **Index**: `idx_report_snapshots_date`.

### Backup / Restore Compatibility
- Appended `report_snapshots` to `BACKUP_TABLE_ORDER` in `server/db.ts`.
- Pre-Module-7 JSON backups restore cleanly because `restoreDatabaseSnapshot` skips absent/empty tables.

### Rollback Plan
`report_snapshots` is additive and independent of transactional tables; reverting requires only stopping writes or restoring a pre-migration JSON snapshot.

## 2026-12-06 — Module 9: Persistent Auth Rate Limiting (SQLite)

### New Table: `rate_limit_hits`
Stores ephemeral sliding-window timestamps for authentication rate-limit buckets so login, registration, OTP verification, password reset, and Google sign-in rate limits persist across server restarts and prune automatically.
- **Columns**: `id`, `bucket_key` (`TEXT NOT NULL`), `created_at_ms` (`INTEGER NOT NULL`).
- **Index**: `idx_rate_limit_hits_key_time` on `(bucket_key, created_at_ms)`.

### Backup / Restore Notes
- Intentionally excluded from `BACKUP_TABLE_ORDER` because rate-limit counters are ephemeral operational telemetry rather than business records.
- Hardened `restoreDatabaseSnapshot()` in `server/db.ts` to verify every backup JSON column name against live `PRAGMA table_info(<table>)` columns before preparing inserts.

### Rollback Plan
Additive table only; no existing business tables are modified. Falling back to in-memory `createRateLimiter()` requires zero data migration.

## 2026-12-07 — Multi-Game Upgrade: Scratch-to-Reveal & Santa Bonus Wheel (SQLite)

### New Additive Tables (7)
1. `scratch_game_sets` — Shared engine config for `YOUTH` and `ADULT` game sets (themes, ₱1 single & ₱5 3-circle pricing in centavos, candy & single-play consolation settings, 40% target / 60% max reward budget cap, reveal threshold, reservation TTL, legal & age-eligibility gate).
2. `scratch_batches` — Batch records (3–1,000 circles), `config_version`, lifecycle (`DRAFT` → `REVIEW` → `APPROVED` → `ACTIVE` → `PAUSED` → `COMPLETED` → `ARCHIVED`), `assignment_mode = 'PACKAGE_BASED'`, Santa bonus config, projection & published probability snapshots.
3. `scratch_batch_prizes` — `MAIN` and `SANTA_WHEEL` prize pools with `unit_cost_centavos`, `total_quantity`, `remaining_quantity`, and optional `product_id` link.
4. `scratch_plays` — One row per reservation/paid transaction (`SINGLE` or `PACKAGE_3`), `idempotency_key UNIQUE`, `payment_id UNIQUE`, immutable outcome snapshot (`WIN`, `SANTA_BONUS`, `LOSS_CONSOLATION`, `LOSS_NO_REWARD`), reward cost in centavos, `santa_bonus_status`.
5. `scratch_circles` — `1..total_circles` slots (`UNIQUE(batch_id, circle_number)`), status (`AVAILABLE`, `RESERVED`, `SOLD`, `REVEALED`), `scratch_progress`, display outcome snapshot (populated only after verified payment).
6. `scratch_santa_spins` — `UNIQUE(scratch_play_id)` enforcing strictly 1 bonus wheel spin per qualifying Santa reveal, stored before animation.
7. `scratch_batch_audit` — Immutable before/after audit trail for batch creation, draft edits, blocked activations, and lifecycle transitions.

### Additive Column Migration
- `inventory.reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0)` (safe guarded `ALTER TABLE` if missing).

### Backup / Restore Compatibility
- All 7 new tables appended to `BACKUP_TABLE_ORDER` in `server/db.ts`. Pre-upgrade JSON backups restore cleanly because absent/empty tables are skipped.
