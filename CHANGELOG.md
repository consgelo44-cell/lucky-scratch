# Changelog — Roletang Swerte

## [Unreleased] — 2026-12-07

### Multi-Game Upgrade — Scratch-to-Reveal, Youth/Adult Game Sets & Santa Bonus Wheel
- Added 7 additive SQLite tables (`scratch_game_sets`, `scratch_batches`, `scratch_batch_prizes`, `scratch_plays`, `scratch_circles`, `scratch_santa_spins`, `scratch_batch_audit`), 8 indexes, safe `inventory.reserved_quantity` migration, and updated `BACKUP_TABLE_ORDER` in `server/db.ts`.
- Created pure deterministic financial math & simulator engine `src/shared/scratchHelpers.ts` (integer-centavo projections, 40% net-profit target & 60% max reward budget ceiling, automatic activation blockers for budget/stock/Youth-legal checks, 50%/75%/100% sell-through scenarios, improvement recommendations, `recommendScratchDistribution()`).
- Created modular backend engine `server/scratchEngine.ts` (mounted in `server.ts`) implementing:
  - Shared-engine **Youth & Adult Game Sets** (Youth sets default to `legal_verified = false` and blocked from paid activation until Super Admin verification).
  - **Batch lifecycle** (`DRAFT → REVIEW → APPROVED → ACTIVE → PAUSED → COMPLETED → ARCHIVED`) supporting up to **1,000 circles**, locked edits once approved/active (`409`), and immutable `scratch_batch_audit` records.
  - **Option A: Package-Based Result Assignment** — atomic circle reservation (`409` on conflict) with auto-expiry (`expireStaleScratchReservations`), idempotent payment confirmation (auto-opens cash drawer & posts `REVENUE` to `financial_ledger`), `crypto.randomInt` draw (max 1 win per ₱5 3-circle package; 3 candies on loss; configurable ₱1 single-circle consolation), inventory reservation & atomic claim (`409` on duplicate claim), and refresh recovery (`GET /api/scratch/plays/:id`).
  - **Santa Bonus Prize Wheel** — unlocks only after revealing the qualifying Santa circle, enforced `UNIQUE(scratch_play_id)` 1-spin lock, outcome stored before animation, idempotent claim.
  - **Separate Youth, Adult & Consolidated Reports** + formula-safe CSV export (`GET /api/scratch/reports/export.csv`).
- Built mobile-first touch/pointer HTML5 Canvas `<ScratchCircleCard />` (`touch-none` scroll lock, auto-reveal threshold) and `<SantaBonusWheelModal />` in `src/components/ScratchCardCanvas.tsx`.
- Built unified role-aware `<ScratchToRevealView />` (Play Board with paginated 1,000-circle grid & interrupted-game recovery, Batches & 40%/60% Simulator, Youth & Adult Sets, Reports), wired into `AppShell.tsx`, `App.tsx`, and `translations.ts` (`en`/`tl`/`ceb`).
- Added `SECURITY_AUDIT.md` and `DEPLOYMENT_GUIDE.md`.
- Added 7 new automated tests (`4` unit in `src/shared/scratchHelpers.test.ts`, `3` comprehensive integration in `server/scratchEngine.test.ts`; **91 / 91** total passing).

### Module 10 — Final System Validation & QA
- Added end-to-end validation suite `server/e2eValidation.test.ts` (3 comprehensive cross-module tests registered in `package.json`):
  - **Accounting reconciliation**: idempotent double ledger backfill (`insertedCount === 0` on 2nd run), inter-branch fund transfer excluded from consolidated P&L revenue, paired transfer ledger entries summing to exact `0` centavos, plus live Branch Intelligence, Inventory Intelligence, Alert Center scan, and immutable Report Snapshot verification.
  - **File-backed restart recovery**: verified across two sequential `createServer()` instances over the same SQLite file that stale `RUNNING` automation jobs recover, expired sessions prune on boot, built-in automation rules remain deduplicated (`8`), and persistent `rate_limit_hits` survive restarts.
  - **Backup/restore round-trip & RBAC matrix**: verified `exportDatabaseSnapshot()` includes all upgrade tables, `restoreDatabaseSnapshot()` restores with `0` foreign-key errors, and unauthenticated (`401`), `CASHIER` (`403`), `MANAGER` (`403` on automation), and `OWNER` (`200`) boundaries hold across all new modules.
- Hardened `recoverStaleAutomationJobs()` in `server/automationEngine.ts` to normalize `locked_at` via `datetime(locked_at)` so both SQLite `YYYY-MM-DD HH:MM:SS` and ISO-8601 `T...Z` timestamps recover reliably after a crash/restart.
- Final verification complete: **84 / 84** tests passing, `0` TypeScript errors, clean Vite 8 production build, SQLite integrity & FK checks passed, **0** browser console errors/warnings.

### Module 9 — Security Hardening
- Replaced `__dirname` with `import.meta.dirname` in `vite.config.ts` to eliminate the Vite 8 native config loader deprecation warning (`TOOL-01`).
- Added additive SQLite table `rate_limit_hits` (`idx_rate_limit_hits_key_time`) and `createPersistentRateLimiter()` in `server/security.ts` with automatic stale-entry pruning and standard `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `Retry-After` headers; upgraded public auth routes (`server/routes.ts`) and Google sign-in exchange (`server/cloudRoutes.ts`) to use persistent rate limiting.
- Added strict proxy header validation (`sanitizeOriginProto`, `sanitizeOriginHost`, `buildSafeAppOrigin`) in `server/security.ts` and wired it into `resolveAppOrigin()` (`server/routes.ts`) to prevent spoofed host/protocol links in password-reset emails.
- Added `pruneExpiredSessions()` in `server/security.ts` and executed it automatically on server boot (`server.ts`) to clear expired sessions and unused verification/reset codes.
- Hardened `restoreDatabaseSnapshot()` in `server/db.ts` to allowlist every backup JSON column against actual `PRAGMA table_info(<table>)` columns.
- Added `Cross-Origin-Resource-Policy: same-origin` on `/api/*` responses in `server/cloudRoutes.ts`.
- Added an explicit JSON `404` handler for unmatched `/api/*` routes and a safe global Express error handler (`400` malformed JSON, `413` oversized payload, generic `500` without stack traces) in `server.ts`.
- Completed static route & sink audit (verified all protected `/api/*` routes enforce server-side auth, parameterized SQL, zero unsafe DOM injection sinks, zero hardcoded secrets) and registered 5 new tests in `server/securityHardening.test.ts` (**81/81** total passing).

### Module 8 — Super Admin Dashboard & Categorized Navigation
- Added 5 sidebar category translation keys (`nav.group.executive`, `nav.group.operations`, `nav.group.finance`, `nav.group.inventory`, `nav.group.admin`) across English (`en`), Tagalog (`tl`), and Cebuano (`ceb`) in `src/shared/translations.ts` with parity verified by `translations.test.ts`.
- Grouped `NAV_ITEMS` in `src/components/AppShell.tsx` into 5 role-aware logical categories rendered in both the desktop sidebar and mobile drawer (empty categories auto-hidden by role), and added a subtle unread alert count badge on the `reports` nav item when `unreadNotifications > 0`.
- Wired `onNavigateSection` from `src/App.tsx` into `src/components/OwnerDashboard.tsx`.
- Added the live 4-card clickable **Executive Platform Pulse** drill-down strip inside `OwnerDashboard.tsx` backed by real endpoints with graceful error fallbacks:
  - **Branch Health (30D)** (`GET /api/branches/intelligence?range=30d`) → `healthy / watch / risk` counts & isolation audit pass count → opens `branches`.
  - **Calendar & Deadlines** (`GET /api/calendar/events`) → `dueToday` / `overdue` & 30-day permit renewals → opens `calendar`.
  - **Automation Engine** (`GET /api/automation/overview` for `OWNER` only; `MANAGER` sees **Branch Cash & P&L** card) → active/total rules & 24h failed runs → opens `settings` (or `finance`).
  - **Alert Center** (live `notifications` prop) → unread & critical alert counts → opens `reports`.

### Module 7 — Notifications & Reporting
- Added additive, idempotent SQLite table `report_snapshots` (`snapshot_key TEXT UNIQUE`) with index `idx_report_snapshots_date` and appended it to `BACKUP_TABLE_ORDER` in `server/db.ts`.
- Created modular `server/notificationsReporting.ts` (mounted in `server.ts`) exposing:
  - **Alert Center**: `GET /api/alerts/center` (severity/category/read/search filters + unread KPI counts; strict isolation hiding global `branch_id IS NULL` alerts from `MANAGER`), `POST /api/alerts/scan` (unified deduplicated scan across failed automation jobs, calendar deadlines, expiring/expired permits, and recent closed cash drawer variances), and `POST /api/alerts/bulk-read`.
  - **Report Snapshots**: `GET/POST /api/reports/snapshots` (idempotent `snapshotKey` `409`, immutable frozen KPI JSON + formula-safe CSV payload), `GET /api/reports/snapshots/:id/download.csv`, and `DELETE /api/reports/snapshots/:id` (`OWNER` only).
- Built `<NotificationsSnapshotsPanel />` and wired **Snapshots** and **Alert Center** tabs directly into `ReportsBackupView.tsx`.
- Added 3 integration tests in `server/notificationsReporting.test.ts` (**76/76** total passing).

### Module 6 — Multi-Branch Intelligence
- Added pure branch health scoring, revenue share, deterministic ranking, and 5-point isolation audit evaluation helpers (`src/shared/branchIntelligenceHelpers.ts`).
- Created modular `server/branchIntelligence.ts` (mounted in `server.ts`) exposing `GET /api/branches/intelligence` (`?range=` & `?sortBy=`) and formula-safe `GET /api/branches/intelligence/export.csv` with strict RBAC (`OWNER` consolidated, `MANAGER` branch-isolated, `CASHIER` blocked `403`).
- Computed real-database side-by-side branch P&L (explicitly excluding inter-branch fund transfers from consolidated revenue), branch health cards (`HEALTHY`/`WATCH`/`AT_RISK`), recent fund & pending/in-transit stock transfer accountability logs, and 5 live SQL isolation checks (non-negative inventory, net-zero paired branch transfer ledger entries, stale dispatched stock transfers > 7d, active branch permit coverage, cash drawer discrepancies).
- Built `<BranchIntelligencePanel />` and mounted it as the **Branch Intelligence** tab inside `BranchesDevicesView.tsx` alongside the preserved **Management & Devices** CRUD tab.
- Added 5 new automated tests (`3` unit in `src/shared/branchIntelligenceHelpers.test.ts`, `2` integration in `server/branchIntelligence.test.ts`; **73/73** total passing).

### Module 5 — Advanced Business Calendar
- Added additive, idempotent SQLite table `calendar_events` (`occurrence_key TEXT UNIQUE` for duplicate-free recurring occurrences and permit sync) with indexes `idx_calendar_events_dates` and `idx_calendar_events_branch`, and appended it to `BACKUP_TABLE_ORDER` in `server/db.ts`.
- Created pure timezone-safe calendar module `src/shared/calendarHelpers.ts` (strict ISO date/time/IANA timezone validation, month-end & leap-year safe recurrence expansion, Day/Week/Month/Year/Agenda range resolvers, 42-cell month grid builder, due-state classification).
- Created modular `server/calendarRoutes.ts` (mounted in `server.ts`) exposing `GET/POST/PATCH/DELETE /api/calendar/events`, `POST /api/calendar/events/:id/complete-occurrence`, idempotent `POST /api/calendar/sync-permits`, deduplicated `POST /api/calendar/reminders/run`, and formula-safe `GET /api/calendar/export.csv` with full RBAC (`OWNER` global, `MANAGER` branch-isolated, `CASHIER` read + status-only on assigned tasks).
- Built `<BusinessCalendarView />` with Day/Week/Month/Year/Agenda views, 4 clickable KPI cards, search/category/priority/status filters, New/Edit Event modal, single-occurrence completion, inline delete confirmation, Sync Permits, Send Reminders, and CSV export. Wired into `AppShell.tsx`, `App.tsx`, and `src/shared/translations.ts` (`en`/`tl`/`ceb`).
- Added 7 new automated tests (`4` unit in `src/shared/calendarHelpers.test.ts`, `3` integration in `server/calendarRoutes.test.ts`; **68/68** total passing).

### Module 4 — Centralized Automation Engine
- Added 3 additive, idempotent SQLite tables (`automation_rules`, `automation_jobs`, `automation_runs`) with indexes (`idx_auto_jobs_status_sched`, `idx_auto_runs_rule_date`) and appended them to `BACKUP_TABLE_ORDER` in `server/db.ts`.
- Created modular `server/automationEngine.ts` (mounted in `server.ts`) with 8 idempotently seeded built-in rules (`financial_ledger_sync`, `pnl_anomaly_watch`, `cash_variance_watch`, `low_stock_restock_scan`, `product_expiry_scan`, `stale_cash_drawer_scan`, `permit_renewal_scan`, `daily_pnl_snapshot`), atomic DB-locked job claiming, `idempotency_key` deduplication, exponential retry backoff (capped at 120m), stale `RUNNING` lock recovery on boot, and a `.unref()` 60s background ticker disabled in tests.
- Added OWNER-only REST endpoints: `GET /api/automation/overview`, `POST/PATCH/DELETE /api/automation/rules`, `POST /api/automation/rules/:id/run`, `POST /api/automation/jobs/:id/retry`, `POST /api/automation/jobs/:id/cancel`, and `POST /api/automation/tick`.
- Built `<AutomationEnginePanel />` and wired it as the **Automation Engine** tab inside `AdminControlView.tsx` Settings (4 KPIs, Rules / Job Queue / Run History sub-tabs, New Custom Rule modal, Run Now, Run Due Jobs, pause/enable toggle, retry, cancel, delete custom rule).
- Added 2 comprehensive integration tests in `server/automationEngine.test.ts` (61/61 total passing).

### Module 3 — Inventory & Reward Accounting
- Added pure inventory velocity, days-of-cover, exact centavo stock valuation, advisory restock recommendation, expiration status, and movement sign guard helpers (`src/shared/inventoryHelpers.ts`).
- Created modular `server/inventoryIntelligence.ts` (mounted in `server.ts`) exposing `GET /api/inventory/intelligence` and formula-safe `GET /api/inventory/intelligence/export.csv` with strict RBAC (`OWNER`/`MANAGER`, branch-isolated, HQ stock hidden from managers, `CASHIER` blocked `403`).
- Hardened `POST /api/inventory/adjust` in `server/routes.ts` to enforce movement signs (`DAMAGED`/`EXPIRED`/`SOLD` must be negative; `RECEIVED`/`RETURNED` positive), block duplicate `referenceId` adjustments (`409`), and post `DAMAGED`/`EXPIRED` shrinkage write-offs to `financial_ledger` (`account_type: 'INVENTORY_ASSET'`).
- Added `<InventoryIntelligencePanel />` as the **Intelligence & Loss** tab inside `InventoryWarehouseView.tsx` (advisory restock advisor, damaged/expired loss valuation, 30-day expiration watchlist, reward deduction reconciliation, live sync, CSV export).
- Added 6 new automated tests (`4` unit in `src/shared/inventoryHelpers.test.ts`, `2` integration in `server/inventoryIntelligence.test.ts`).

### Module 2 — Automated Profit & Loss Monitoring
- Added pure P&L calculation & anomaly detection module (`src/shared/pnlHelpers.ts`) with exact centavo deltas, zero-baseline protection, period comparison window resolvers (`daily`, `weekly`, `monthly`, `annual`, custom), and rule-based warning detection (`NEGATIVE_NET_PROFIT`, `HIGH_PAYOUT_RATIO`, `HIGH_REFUND_RATE`, `CASH_DISCREPANCY`, `UNUSUAL_EXPENSE`, `REVENUE_DROP`, `UNCLAIMED_REWARDS`).
- Created modular `server/pnlEngine.ts` (mounted in `server.ts`) exposing `GET /api/finance/pnl` and formula-injection-safe `GET /api/finance/pnl/export.csv` with strict RBAC (`OWNER`/`MANAGER`, branch-isolated, `CASHIER` blocked).
- Built `<ProfitLossMonitor />` and mounted it as the **P&L Monitor** tab inside `FinanceCapitalView.tsx` (4 live clickable headline cards, comparative P&L table separating non-operating capital & branch transfers, SVG trend chart, expense categories, branch-level P&L matrix, flagged transactions table, CSV export, print view, live sync).
- Added 7 new automated tests (`4` unit in `src/shared/pnlHelpers.test.ts`, `3` integration in `server/pnlEngine.test.ts`).

### Module 1 — Financial Data Integrity & Capital Management
- Added additive SQLite tables `financial_ledger` and `branch_fund_transfers` (`amount_centavos INTEGER`, `idempotency_key TEXT UNIQUE`, `ON DELETE SET NULL` FKs) and included both in `BACKUP_TABLE_ORDER`.
- Added integer-centavo arithmetic helpers (`toCentavos`, `fromCentavos`, `roundMoney`, `addMoney`, `subtractMoney`) and `resolveDateRangeBounds()` in `src/shared/financeHelpers.ts`.
- Created modular `server/financeLedger.ts` with `GET /api/finance/ledger`, `GET/POST /api/finance/branch-transfers`, `POST /api/finance/adjustments`, and idempotent `POST /api/finance/ledger/backfill`.
- Wired atomic ledger posting hooks into spin payments, redemptions, refunds, expenses, capital movements, cash handovers, and cash session closing discrepancies.
- Fixed accounting bugs `FIN-01` (`?range=` filtering), `FIN-02` (GCash expense deduction), `FIN-03` (refund auto-cancels linked `PENDING` redemption), `FIN-04` (exclude `CANCELLED` redemptions from prize cost & daily trend; separate `REDEEMED` vs `PENDING`), and `FIN-05` (removed `'Prize Restock'` from operating expense categories to prevent double-counting).
- Added `<FinancialLedgerPanel />` and Owner's Equity / branch transfer / reward release breakdowns inside `FinanceCapitalView.tsx`.
- Added 9 new automated tests (`3` unit in `src/shared/financeHelpers.test.ts`, `6` integration in `server/financeLedger.test.ts`).

### Stage 1 & Stage 2
- Completed full read-only codebase and schema audit.
- Initialized project documentation suite (`DEVELOPMENT_ROADMAP.md`, `IMPLEMENTATION_STATUS.md`, `DATABASE_CHANGES.md`, `CHANGELOG.md`, `TESTING_REPORT.md`, `KNOWN_ISSUES.md`).

### Earlier Verified Releases (Preserved)
- Added English (`en`), Tagalog (`tl`), and Cebuano (`ceb`) multi-language support with `localStorage` persistence.
- Automated cash drawer opening on first paid play with carry-forward suggestions, bulk auto-open, and `PesoCashCounter`.
- Added Super Admin Permanent Force Delete with automatic pre-delete JSON backup snapshots.
- Fixed Windows `git pull` invalid path (`DB_PATH=.`) and sanitized `resolveDatabasePath()`.
