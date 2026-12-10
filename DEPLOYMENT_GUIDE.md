# Deployment, Backup & Operations Guide — Roletang Swerte

## 1. Environments
- **Development**: `npm run dev` (runs `tsx server.ts` on `http://localhost:3000` with Vite middleware).
- **Testing**: `NODE_ENV=test npm test` (runs all 20 unit, integration, security, and E2E test suites on isolated in-memory / temporary SQLite databases — never touches live `data/roletang_swerte.db`).
- **Production**:
  ```bash
  npm ci
  npm run build
  NODE_ENV=production ENABLE_DEMO_MODE=false npm start
  ```

## 2. Required Production Environment Variables
Copy `.env.example` to `.env` (never commit `.env`):
- `APP_URL` — Public HTTPS origin (e.g. `https://app.yourdomain.com`), used for password-reset links.
- `SESSION_SECRET` — Strong 32+ character random signing key.
- `DB_PATH` — Path to SQLite database file (default `./data/roletang_swerte.db`).
- `ENABLE_DEMO_MODE=false` — Disables demo seeding in production.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (or `GMAIL_USER` + `GMAIL_APP_PASSWORD`) — Required for OTP verification and password-reset emails.
- Optional Cloud SQL: `DATABASE_URL` (PostgreSQL).

## 3. Health Checks & Monitoring
- **Liveness**: `GET /api/health` → `200 { "ok": true, "serverTime": "..." }`.
- **Alert Center**: Built-in unified scan (`Reports & Backups → Alert Center`) monitors failed automation jobs, overdue calendar deadlines, expiring permits, and closed cash-drawer variances.
- **Automation Engine**: 8 built-in rules run automatically on a 60s background ticker with stale-lock recovery on boot (`Admin Settings → Automation Engine`).

## 4. Database Backup & Restoration
- **Quick File Backup (Windows PowerShell)**:
  ```powershell
  Copy-Item data\roletang_swerte.db "data\backup_$(Get-Date -Format 'yyyyMMdd_HHmmss').db"
  ```
- **In-App JSON Snapshot**: Super Admin → **Reports & Backups** → Download JSON Backup (exports all 37+ business tables in `BACKUP_TABLE_ORDER`, including Scratch-to-Reveal tables).
- **Restore**: Super Admin → **Reports & Backups** → Restore Snapshot. The backend runs an atomic transaction, validates every column against live `PRAGMA table_info`, and runs `PRAGMA foreign_key_check` before committing.

## 5. Safe Migrations & Rollback
- All SQLite schema changes in `server/db.ts` are additive (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, guarded `ALTER TABLE ADD COLUMN`).
- Always back up `data/roletang_swerte.db` before upgrading.
- To roll back a release: stop the server, check out the previous Git tag/commit, restore the pre-upgrade `.db` backup if needed, run `npm install && npm run build`, and restart.

## 6. Local VS Code Sync (Windows PowerShell)
```powershell
cd "C:\Users\ICT Support Cebu\roleta-app"
Copy-Item data\roletang_swerte.db "data\backup_$(Get-Date -Format 'yyyyMMdd_HHmmss').db"
git pull origin main
npm install
npm test
npm run dev
```
