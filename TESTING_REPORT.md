# Testing Report — Roletang Swerte

## Baseline (Pre-Module 1, 2026-12-06)
- `NODE_ENV=test npm test`: **37 / 37 passed** (0 failed)
- `npm run lint` (`tsc --noEmit`): **0 errors**
- `npm run build` (`vite build`): **Succeeded**
- Browser verification (`playwright-cli` on `http://localhost:3000`): Verified `en` / `tl` / `ceb` switching + reload persistence, **0 console errors, 0 warnings**.

## Module 1 — Financial Data Integrity & Capital Management (2026-12-06)
- `NODE_ENV=test npm test`: **46 / 46 passed** (0 failed; +3 unit tests in `src/shared/financeHelpers.test.ts`, +6 integration tests in `server/financeLedger.test.ts`)
  - Covered: `?range=today` date filtering (`FIN-01`), GCash expense deduction (`FIN-02`), refund auto-cancelling `PENDING` redemption + `REFUND` ledger entry (`FIN-03`/`FIN-04`), non-revenue paired branch transfers + idempotency + same-branch rejection, manual adjustments RBAC (`403` for `MANAGER`) + reason validation + audit log, `MANAGER` branch isolation on ledger queries, idempotent historical backfill (`0` inserted on 2nd run), integer-centavo precision (`0.1 + 0.2 === 0.3`), `'Prize Restock'` exclusion (`FIN-05`).
- `npm run lint` (`tsc --noEmit`): **0 errors**
- `npm run build` (`vite build`): **Succeeded**
- Live SQLite DB (`data/roletang_swerte.db`): Confirmed **1 user preserved** (`consgelo44@gmail.com`) and both additive tables (`branch_fund_transfers`, `financial_ledger`) created automatically.
- Browser verification (`playwright-cli` on `http://localhost:3000`): Page loaded cleanly, **0 console errors, 0 warnings**.

## Module 2 — Automated Profit & Loss Monitoring (2026-12-06)
- `NODE_ENV=test npm test`: **53 / 53 passed** (0 failed; +4 unit tests in `src/shared/pnlHelpers.test.ts`, +3 integration tests in `server/pnlEngine.test.ts`)
  - Covered: daily/weekly/monthly/annual/custom comparison windows, exact centavo deltas & zero-baseline `null` percent, rule-based anomaly detection, capital & branch transfer exclusion from revenue, refunded payment exclusion, large expense & closed drawer discrepancy flagging, `CASHIER` `403`, `MANAGER` branch isolation, and formula-safe CSV export.
- `npm run lint` (`tsc --noEmit`): **0 errors**
- `npm run build` (`vite build`): **Succeeded**
- Live endpoint & DB check: `GET /api/finance/pnl` returns `401` unauthenticated; `data/roletang_swerte.db` preserved (`1` user: `consgelo44@gmail.com`).
- Browser verification (`playwright-cli` on `http://localhost:3000`): Page loaded cleanly, **0 console errors, 0 warnings**.

## Module 3 — Inventory & Reward Accounting (2026-12-06)
- `NODE_ENV=test npm test`: **59 / 59 passed** (0 failed; +4 unit tests in `src/shared/inventoryHelpers.test.ts`, +2 integration tests in `server/inventoryIntelligence.test.ts`)
  - Covered: velocity & days-of-cover math, pending claim reservation in restock advisories, expiration classification, movement sign validation, duplicate `referenceId` blocking (`409`), `DAMAGED`/`EXPIRED` ledger write-off posting, `CASHIER` `403`, `MANAGER` branch isolation & HQ stock hiding, and formula-safe CSV export.
- `npm run lint` (`tsc --noEmit`): **0 errors**
- `npm run build` (`vite build`): **Succeeded**
- Live endpoint & DB check: `GET /api/inventory/intelligence` returns `401` unauthenticated; `data/roletang_swerte.db` preserved (`1` user: `consgelo44@gmail.com`).
- Browser verification (`playwright-cli` on `http://localhost:3000`): Page loaded cleanly, **0 console errors, 0 warnings**.

## Module 4 — Centralized Automation Engine (2026-12-06)
- `NODE_ENV=test npm test`: **61 / 61 passed** (0 failed; +2 integration tests in `server/automationEngine.test.ts`)
  - Covered: 8 built-in rules seeded via `INSERT OR IGNORE`, OWNER-only RBAC (`403` for `MANAGER`), manual execution + `idempotencyKey` deduplication, built-in rule delete protection (`400`), custom rule CRUD, scheduler tick, stale `RUNNING` lock recovery (requeue vs fail), job cancel, and job retry.
- `npm run lint` (`tsc --noEmit`): **0 errors** (fixed 1 strict cast in `server/automationEngine.ts`).
- `npm run build` (`vite build`): **Succeeded**.
- Live endpoint & DB check: `GET /api/automation/overview` returns `401` unauthenticated; `data/roletang_swerte.db` preserved (`1` user: `consgelo44@gmail.com`), 3 new tables (`automation_jobs`, `automation_rules`, `automation_runs`), and `8` built-in rules seeded automatically.
- Browser verification (`playwright-cli` on `http://localhost:3000`): Page loaded cleanly, **0 console errors, 0 warnings**.

## Module 5 — Advanced Business Calendar (2026-12-06)
- `NODE_ENV=test npm test`: **68 / 68 passed** (0 failed; +4 unit tests in `src/shared/calendarHelpers.test.ts`, +3 integration tests in `server/calendarRoutes.test.ts`)
  - Covered: strict date/time/timezone validation, UTC+8 Manila date rollover, month-end clamped recurrence expansion without duplicates, multi-day spans, Day/Week/Month/Year/Agenda view ranges & 42-cell grid, CRUD + `occurrenceKey` duplicate `409`, single-occurrence materialization & completion without duplicating series rows, cascading delete, idempotent permit renewal sync, deduplicated overdue & upcoming reminder notifications, RBAC branch isolation (`MANAGER` `403` cross-branch, `CASHIER` `403` create/rename, allowed assigned-task status update), and formula-injection-safe CSV export.
- `npm run lint` (`tsc --noEmit`): **0 errors**.
- `npm run build` (`vite build`): **Succeeded**.
- Live endpoint & DB check: `GET /api/calendar/events` returns `401` unauthenticated; `data/roletang_swerte.db` preserved (`1` user: `consgelo44@gmail.com`), additive `calendar_events` table and indexes (`idx_calendar_events_dates`, `idx_calendar_events_branch`) created automatically.
- Browser verification (`playwright-cli` on `http://localhost:3000`): Page loaded cleanly, **0 console errors, 0 warnings**.

## Module 6 — Multi-Branch Intelligence (2026-12-06)
- `NODE_ENV=test npm test`: **73 / 73 passed** (0 failed; +3 unit tests in `src/shared/branchIntelligenceHelpers.test.ts`, +2 integration tests in `server/branchIntelligence.test.ts`)
  - Covered: `HEALTHY`/`WATCH`/`AT_RISK` deterministic health scoring & flags, exact revenue share %, ranking by `netProfit`/`revenue`/`healthScore`/`plays`, 5-point isolation check statuses, RBAC (`401` unauth, `403` `CASHIER`, branch-isolated `MANAGER`, consolidated `OWNER`), inter-branch transfer exclusion from consolidated revenue + net-zero pairing check, and formula-safe CSV export.
- `npm run lint` (`tsc --noEmit`): **0 errors**.
- `npm run build` (`vite build`): **Succeeded**.
- Live endpoint & DB check: `GET /api/branches/intelligence` returns `401` unauthenticated; `data/roletang_swerte.db` preserved (`1` user: `consgelo44@gmail.com`). No schema changes required.
- Browser verification (`playwright-cli` on `http://localhost:3000`): Page loaded cleanly, **0 console errors, 0 warnings**.

## Module 7 — Notifications & Reporting (2026-12-06)
- `NODE_ENV=test npm test`: **76 / 76 passed** (0 failed; +3 integration tests in `server/notificationsReporting.test.ts`)
  - Covered: unified deduplicated alert scan (0 duplicates on re-run), failed automation job alert (OWNER global scope hidden from `MANAGER`), calendar overdue alert reuse, bulk-read mutation, immutable report snapshot creation + duplicate `snapshotKey` `409`, frozen CSV download, cross-branch manager `403`, owner-only delete (`403` for `MANAGER`), and `401`/`403` guards for unauthenticated & `CASHIER` callers.
- `npm run lint` (`tsc --noEmit`): **0 errors**.
- `npm run build` (`vite build`): **Succeeded**.
- Live endpoint & DB check: `GET /api/alerts/center` and `GET /api/reports/snapshots` both return `401` unauthenticated; `data/roletang_swerte.db` preserved (`1` user: `consgelo44@gmail.com`) and additive `report_snapshots` table confirmed.
- Browser verification (`playwright-cli` on `http://localhost:3000`): Page loaded cleanly, **0 console errors, 0 warnings**.

## Module 8 — Super Admin Dashboard & Categorized Navigation (2026-12-06)
- `NODE_ENV=test npm test`: **76 / 76 passed** (0 failed; includes `src/shared/translations.test.ts` verifying all 5 new `nav.group.*` keys exist and are non-empty across `en`, `tl`, and `ceb`).
- `npm run lint` (`tsc --noEmit`): **0 errors**.
- `npm run build` (`vite build`): **Succeeded**.
- Live SQLite DB check: `data/roletang_swerte.db` has all **37 tables** intact (no schema changes required for Module 8; current preview container initialized a fresh DB with `0` users on container restart — Super Admin can re-register or sign in via Google / first-run setup).
- Browser verification (`playwright-cli` on `http://localhost:3000`): Page loaded cleanly, **0 console errors, 0 warnings**.

## Module 9 — Security Hardening (2026-12-06)
- `NODE_ENV=test npm test`: **81 / 81 passed** (0 failed; +5 new tests in `server/securityHardening.test.ts`).
  - Covered: origin protocol/host sanitization (blocking spoofed hosts, CRLF, and non-HTTP schemes), SQLite-backed persistent rate limiter surviving fresh middleware instantiation (restart simulation) + `X-RateLimit-*` / `Retry-After` headers, `pruneExpiredSessions` cleaning expired sessions & unused reset codes while retaining active sessions, `restoreDatabaseSnapshot` rejecting unexpected columns not in `PRAGMA table_info`, live HTTP security headers (`X-Content-Type-Options`, `Cross-Origin-Resource-Policy`, `Cache-Control`, no `X-Powered-By`), JSON `404` on unknown `/api/*`, clean JSON `400` on malformed JSON (no stack trace), and `403` cross-site CSRF rejection on cookie-authenticated `POST`.
- `npm run lint` (`tsc --noEmit`): **0 errors**.
- `npm run build` (`vite build`): **Succeeded** (Vite 8 `__dirname` warning eliminated).
- Dependency check (`bun audit`): Flagged 2 nested transitive copies (`drizzle-kit > esbuild@0.18.20` dev-only, `firebase > @grpc/grpc-js@1.9.16`); direct `esbuild@0.28.2` and `firebase-admin > @grpc/grpc-js@1.14.7` are patched.
- Live server & DB check: Confirmed `rate_limit_hits` table created automatically (`38` total SQLite tables), verified live security headers & JSON `404` on `http://localhost:3000`, and `playwright-cli` loaded cleanly with **0 console errors, 0 warnings**.

## Module 10 — Final System Validation & QA (2026-12-06)
- `NODE_ENV=test npm test`: **84 / 84 passed** (0 failed; +3 end-to-end tests in `server/e2eValidation.test.ts` across 18 test files).
  - Covered: full cross-module accounting reconciliation (idempotent ledger backfill, net-zero paired branch transfers in centavos, excluded from consolidated P&L revenue), file-backed restart recovery (stale `RUNNING` automation lock recovery, boot-time expired session pruning, deduped 8 built-in rules, persistent `rate_limit_hits`), full JSON backup/restore round-trip with `PRAGMA foreign_key_check`, and cross-role RBAC matrix (`401` unauth, `403` `CASHIER`, `403` `MANAGER` on automation, `200` `OWNER`).
- Defect caught & fixed during QA: `recoverStaleAutomationJobs()` in `server/automationEngine.ts` normalized `locked_at` with SQLite `datetime(locked_at)` so ISO-8601 timestamps recover consistently alongside SQLite timestamps.
- `npm run lint` (`tsc --noEmit`): **0 errors**.
- `npm run build` (`vite build`): **Succeeded** (clean Vite 8 build).
- Live SQLite integrity: `PRAGMA integrity_check` → `ok`, `PRAGMA foreign_key_check` → `[]` (0 violations), `38` tables, `8` built-in automation rules.
- Live endpoint auth sweep: All 8 module API endpoints return `401` when unauthenticated.
- Browser verification (`playwright-cli` at `1440×900` on `http://localhost:3000`): Page loaded cleanly with **0 console errors, 0 warnings**.

---
## Multi-Game Upgrade — Scratch-to-Reveal, Youth/Adult Sets & Santa Bonus Wheel (2026-12-07)
- `NODE_ENV=test npm test`: **91 / 91 passed** (0 failed across 20 test files; +4 unit tests in `src/shared/scratchHelpers.test.ts`, +3 integration tests in `server/scratchEngine.test.ts`).
  - Covered: batch lifecycle transitions, 1,000-circle batch creation & pagination, 60% reward-budget activation blocker + recommendations, Youth legal/age-eligibility gate, locked edits on `ACTIVE` batches (`409`), unpurchased/unpaid outcome hiding, Option A ₱5 three-circle package (max 1 win invariant, exactly 3 candies on loss), ₱1 single-circle play with configurable consolation, concurrent circle double-reserve blocking (`409`), idempotent payment confirmation, refresh recovery, duplicate reward claim blocking (`409`), Santa Bonus reveal-before-spin (`409`), single-spin lock (`alreadySpun: true`), reservation expiry sweep, deterministic simulator, separate Youth/Adult/consolidated reports, formula-safe CSV export, and cross-branch RBAC (`403`).
- Defect caught & fixed during QA: corrected `inventory_movements` column name (`user_id` instead of `recorded_by_user_id`) in `releaseReservedBranchInventory()`.
- `npm run lint` (`tsc --noEmit`): **0 errors**.
- `npm run build` (`vite build`): **Succeeded** (clean Vite 8 build).
- **Final Verdict**: **91 / 91 automated tests passing**, existing standalone Spin Wheel preserved & green, Scratch-to-Reveal fully integrated and verified.
