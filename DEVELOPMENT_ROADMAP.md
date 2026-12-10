# Development Roadmap — Roletang Swerte Platform Upgrade

**Base System**: Multi-Branch Digital Roleta & Business Management Platform (React 19, TypeScript, Tailwind CSS v4, Vite 8, Express 4, Zod v4, Node 22 `node:sqlite`, Cloud SQL PostgreSQL via Drizzle ORM).

## Execution Order (Stage 3 Modules)

| Priority | Module | Existing Foundation | Key Upgrades | Status |
|---|---|---|---|---|
| 1 | **Financial Data Integrity & Capital Management** | `capital_movements`, `expenses`, `payments`, `refunds`, `cash_sessions`, `FinanceCapitalView.tsx` | Integer-centavo math (`toCentavos`/`fromCentavos`), immutable `financial_ledger` table with idempotency keys, `branch_fund_transfers` (excluded from consolidated revenue), fix `range` filter bug, fix `gcashBalance` expense deduction, cancel `PENDING` redemption on refund, separate Cash vs. Net Profit vs. Owner's Equity, remove `'Prize Restock'` double-count expense option | **Completed** |
| 2 | **Automated Profit & Loss Monitoring** | `GET /api/finance/summary` | Daily / Weekly / Monthly / Annual P&L rollups, period-over-period comparisons, branch P&L matrix, unusual transaction & cash variance warnings, CSV/PDF export parity | **Completed** |
| 3 | **Inventory & Reward Accounting** | `products`, `inventory`, `inventory_movements`, `stock_transfers`, `redemptions` | Velocity-based restocking recommendations (advisory only), damaged/expired loss valuation, strict non-negative & anti-duplicate deduction guards | **Completed** |
| 4 | **Centralized Automation Engine** | Inline notifications + auto-open drawer on first spin | Persisted `automation_rules`, `automation_jobs`, `automation_runs` with DB lock, idempotency keys, retries, failure tracking, restart recovery, Super Admin monitor | **Completed** |
| 5 | **Advanced Business Calendar** | None | `calendar_events` + recurrence without duplicates; Daily / Weekly / Monthly / Yearly / Agenda views; task assignment, branch scoping, timezone-aware dates, permit renewal sync & reminders | **Completed** |
| 6 | **Multi-Branch Intelligence** | `GET /api/monitoring/overview`, `BranchesDevicesView.tsx` | Branch health cards, side-by-side branch P&L, cash/inventory isolation checks, branch transfer accountability | **Completed** |
| 7 | **Notifications & Reporting** | `notifications` (`createSmartNotification`), `ReportsBackupView.tsx` | Deduplicated alerts for anomalies, failed automation jobs, calendar deadlines, permit renewals; scheduled report snapshots | **Completed** |
| 8 | **Super Admin Dashboard & Navigation** | `AppShell.tsx`, `OwnerDashboard.tsx` | Categorized sidebar (*Executive*, *Operations*, *Finance*, *Inventory & Rules*, *Admin*), executive KPI clarity, live Executive Platform Pulse drill-down cards, unread alert badge, full `en`/`tl`/`ceb` i18n coverage | **Completed** |
| 9 | **Security Hardening** | `server/security.ts`, `audit_logs`, rate limiter | Endpoint audit, SQLite persistent auth rate limiter (`rate_limit_hits`), proxy host/proto sanitization for reset links, expired session pruning on boot, backup column allowlisting (`PRAGMA table_info`), JSON 404 + safe error handler, `Cross-Origin-Resource-Policy: same-origin` on `/api/*`, Vite 8 `import.meta.dirname` fix | **Completed** |
| 10 | **Final System Validation & QA** | `node:test` suite + `playwright-cli` | Full end-to-end verification, accounting reconciliation check, file-backed restart recovery test (also fixed ISO-8601 `datetime(locked_at)` recovery in `automationEngine.ts`), backup/restore round-trip, cross-branch RBAC matrix | **Completed** |
| 11 | **Multi-Game Scratch-to-Reveal Upgrade** | `inventory`, `cash_sessions`, `financial_ledger`, `AppShell.tsx`, Spin Wheel engine | 7 additive `scratch_*` tables + `inventory.reserved_quantity`, shared Youth & Adult game sets (Youth legal lock gate), up to 1,000 circles per batch, ₱1 single play & ₱5 3-circle Option A package (`crypto.randomInt`), Santa Bonus Prize Wheel (1-spin lock, outcome stored before animation), deterministic 40% net-profit / 60% reward-budget simulator with automatic activation blocks, interactive HTML5 Canvas scratcher, Consolidated/Adult/Youth reports & CSV export | **Completed** |

## Architecture Strategy
- **Zero rebuilds, zero duplicate pages/tables.** Reuse existing components and routes.
- **Modularize new backend features** into dedicated files (`server/financeLedger.ts`, `server/pnlEngine.ts`, `server/automationEngine.ts`, `server/calendarRoutes.ts`, `server/scratchEngine.ts`) rather than growing the 7,567-line `server/routes.ts` monolith.
- **Additive, safe migrations only.** Preserve live `data/roletang_swerte.db` records (`consgelo44@gmail.com`). Never drop or truncate production tables.
