# Known Issues & Findings — Roletang Swerte

## Active Findings (From Stage 1 Audit — 2026-12-06)

| ID | Severity | Area | Description | Target Module |
|---|---|---|---|---|
| FIN-01 | High | Financials | `FinanceCapitalView` sends `?range=today\|7d\|30d`, but `GET /api/finance/summary` only reads `dateFrom`/`dateTo`. | **Resolved (Module 1)** |
| FIN-02 | High | Financials | `gcashBalance` in `/api/finance/summary` does not subtract expenses paid from `GCASH`. | **Resolved (Module 1)** |
| FIN-03 | High | Refunds / Inventory | `POST /api/payments/:id/refund` does not cancel linked `PENDING` redemptions. | **Resolved (Module 1)** |
| FIN-04 | Medium | Financials | `prize_cost` does not exclude `CANCELLED` redemptions or separate `REDEEMED` vs `PENDING` reward costs. | **Resolved (Module 1)** |
| FIN-05 | Medium | Financials | `'Prize Restock'` in `EXPENSE_CATEGORY_OPTIONS` risks double-counting wholesale stock purchases. | **Resolved (Module 1)** |
| FIN-06 | Medium | Database | Existing SQLite/Postgres tables store currency as `REAL`/`doublePrecision`. Mitigated via centavo-integer `financial_ledger` (`amount_centavos INTEGER`) and exact `toCentavos`/`fromCentavos`/`addMoney`/`subtractMoney` helpers. | **Mitigated (Module 1)** |
| ARCH-01 | Low | Backend | `server/routes.ts` is 7,567 lines. New modules are extracted into dedicated files (`server/financeLedger.ts`, etc.). | Ongoing |
| UI-01 | Low | Navigation | Sidebar in `AppShell.tsx` is a flat list rather than grouped categories. | **Resolved (Module 8)** |
| I18N-01 | Low | Localization | Navigation & category labels support `en`/`tl`/`ceb`; secondary deep-view body copy remains primarily English. | Ongoing |
| TOOL-01 | Low | Vite Config | `vite.config.ts` uses `__dirname` instead of `import.meta.dirname` (Vite 8 warning). | **Resolved (Module 9)** |
| DEP-01 | Low | Dependencies | `bun audit` flags two nested transitive copies (`drizzle-kit > esbuild@0.18.20` dev-only tool and `firebase > @grpc/grpc-js@1.9.16`); direct `esbuild@0.28.2` and `firebase-admin > @grpc/grpc-js@1.14.7` are already patched. | Monitor upstream |
| PG-01 | Info | Cloud SQL Parity | Core operational tables (24 tables) exist in `src/db/schema.ts` for PostgreSQL sync; newer SQLite-only upgrade tables (`financial_ledger`, `branch_fund_transfers`, `automation_*`, `calendar_events`, `report_snapshots`, `rate_limit_hits`) run natively on SQLite. | Planned (optional) |
