# Security Audit Summary — Roletang Swerte Multi-Game Platform

**Last Verified**: 2026-12-07  
**Scope**: Full-stack Express 4 + React 19 + Node 22 `node:sqlite` + optional Cloud SQL PostgreSQL + Firebase Auth + Nodemailer.

## 1. Verified Safeguards
- **Authentication & Sessions**:
  - Passwords hashed server-side with `bcryptjs` (cost 12 in dev/production; legacy salted `scrypt` transparently verified and upgraded).
  - Signed `HttpOnly` session cookies (`Secure; SameSite=None; Partitioned` over HTTPS) and server-side SHA-256 hashed session records in `sessions`.
  - Automatic startup cleanup of expired sessions and unused verification/reset codes (`pruneExpiredSessions()`).
  - Email verification OTP codes and password-reset tokens stored as cryptographic hashes with attempt/expiration limits.
- **Persistent Rate Limiting**:
  - SQLite-backed sliding-window rate limiter (`rate_limit_hits`) protects all public auth routes and Google sign-in exchange across server restarts, returning `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `Retry-After` headers.
- **Authorization & Multi-Branch Isolation**:
  - Server-side `createAuthMiddleware`, `requireRole`, and `assertBranchAccess` enforced on every protected `/api/*` endpoint.
  - Cross-branch access attempts by managers return `403`. Cashiers are blocked (`403`) from executive reports, financial P&L, inventory intelligence, automation engine, and game-set/batch management.
- **Scratch-to-Reveal & Spin Wheel Game Integrity**:
  - All outcomes generated exclusively on the server using `crypto.randomInt` — the frontend never generates or alters results.
  - Unpurchased and unpaid (`RESERVED`) circles **never** return assigned outcomes to the client.
  - Atomic database transactions claim selected circles (`409` on double-reserve or concurrency collision).
  - Idempotent payment confirmation (`confirm-payment`) and reward claims (`409` on duplicate claim).
  - **Option A (Package-Based Result Assignment)**: ₱5 three-circle packages draw exactly 1 outcome (max 1 win per package; 3 candies on loss).
  - **Santa Bonus Prize Wheel**: Enforced `UNIQUE(scratch_play_id)` constraint; bonus spin unlocks only **after** revealing the qualifying Santa circle; server stores outcome **before** animation; repeat requests return the same stored spin (`alreadySpun: true`).
  - **Published Odds Lock**: Batch editing (`PATCH /api/scratch/batches/:id`) is blocked (`409`) once a batch moves past `REVIEW` into `APPROVED`/`ACTIVE`.
  - **Youth / Minor Legal Gate**: Youth game sets default to `legal_verified = 0` and `is_active = 0`, blocking paid activation until explicit Super Admin verification.
- **API, Header & Database Defenses**:
  - Parameterized SQL statements across all route modules.
  - `restoreDatabaseSnapshot()` validates backup tables against `BACKUP_TABLE_ORDER` and every column against live `PRAGMA table_info`.
  - Safe proxy origin validation (`buildSafeAppOrigin`) prevents spoofed host/protocol links in password-reset emails.
  - Defensive response headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy: same-origin` on `/api/*`, `Cache-Control: no-store` on `/api/*`, `X-Powered-By` disabled).
  - Explicit JSON `404` for unknown `/api/*` paths and safe global error handler (`400` invalid JSON, `413` oversized payload, generic `500` without stack trace disclosure).
  - Formula-injection neutralization in all CSV exports (`buildCsvReport`).

## 2. Residual Risks & Recommendations
- **Privileged MFA**: Consider adding optional TOTP or email-OTP step-up confirmation for Super Admin batch activation and permanent force-delete actions in production.
- **Transitive Dependencies (`DEP-01`)**: `bun audit` flags two nested transitive copies (`drizzle-kit > esbuild@0.18.20` dev tool and `firebase > @grpc/grpc-js@1.9.16`). Direct `esbuild@0.28.2` and `firebase-admin > @grpc/grpc-js@1.14.7` are patched.
- **Production Secrets**: Always configure a strong `SESSION_SECRET` (32+ random chars), `APP_URL`, `ENABLE_DEMO_MODE=false`, and SMTP credentials via environment variables — never commit `.env`.
- **Legal Compliance**: Operators must maintain valid local Philippine permits and age-verification practices before enabling paid Youth or Adult games.
