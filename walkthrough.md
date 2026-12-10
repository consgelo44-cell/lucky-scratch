# Security Summary

A full security review was completed across the Scratch-to-Reveal, Santa Bonus Prize Wheel, Cost Intelligence, Automatic Game Configuration, and Capital Protection subsystems before browser verification.

## Safeguards Verified

| Surface | Safeguard | Verification Result |
| --- | --- | --- |
| Authentication & Role Boundaries | All API routes enforce `requireAuth`, role checks (`OWNER` / `MANAGER` / `CASHIER`), and `assertBranchAccess` on branch-scoped reads and mutations. Owner-only actions (`PUT /api/finance/capital-reserves`, `POST /api/scratch/proposals/:id/approve`, `POST /api/scratch/proposals/:id/reject`, Youth `legalVerified` unlock) return `403` for Managers and Cashiers. | Verified via automated server integration tests (`server/security.test.ts` and `server/capitalProtection.test.ts`). |
| Server-Owned Randomness & Integrity | Outcomes for `₱1 Single-Circle` plays, `₱5 Three-Circle Package` plays, and Santa Bonus Prize Wheel spins are generated server-side with `crypto.randomInt`, persisted inside `runInTransaction` before reveal animation, and never decided or overridden by client code. | Verified via inspection of `server/scratchEngine.ts` and automated gameplay tests. |
| Package & Santa Bonus Atomicity | Package reservations enforce temporary locking and stale expiry, duplicate payment confirmations/claims/refunds return `409 Conflict`, and Santa Bonus Wheel triggers are restricted to a single spin per qualifying Santa reveal (`ELIGIBLE` -> `SPUN` -> `CLAIMED`), immune to page refresh replays. | Verified via automated server integration tests (`server/scratchEngine.test.ts` and `server/capitalProtection.test.ts`). |
| SQL & Input Validation | Every database query in `server/scratchEngine.ts` and `server/capitalProtectionRoutes.ts` uses parameterized SQLite statements (`?`) paired with strict `zod` schemas and positive integer ID validation on proposal actions. | Verified via static grep scan and manual code inspection. |
| Capital Protection Activation Gate | Batch transitions to `ACTIVE` enforce the Capital Protection liquidity gate (`422` block when liquid cash cannot cover pending reward commitments or when cash balance is negative) alongside the 60% reward budget ceiling and stock checks. | Verified via automated test in `server/capitalProtection.test.ts`. |
| Dependency & Client Safety | Zero `dangerouslySetInnerHTML`, `innerHTML`, `eval`, or `window.alert`/`confirm`/`open` calls exist in application code. `bun audit` reported only upstream transitive advisories in dev tooling (`esbuild`) and optional Firebase SDK (`@grpc/grpc-js`), with no direct application runtime exposure. | Verified via static grep scan and `bun audit`. |

## PoC Verification

- **RBAC & Idempotency Enforcement**: Confirmed non-Owner roles receive HTTP `403` on `/api/finance/capital-reserves` and `/api/scratch/plays/:id/refund`, while repeat refund or repeat proposal approval requests fail safely with HTTP `409` inside `server/capitalProtection.test.ts` and `server/capitalProtectionRoutes.ts`.
- **Safe Activation Gate**: Confirmed activating an approved Scratch batch when liquid cash cannot cover reward obligations fails deterministically with HTTP `422` (`Capital Protection`) and leaves batch status unchanged.
