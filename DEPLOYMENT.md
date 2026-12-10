# Roletang Swerte — Deployment, Backup & Operations Guide

## 1. Architecture Summary
- **Frontend**: React 19 + TypeScript + Tailwind CSS v4 + Vite
- **Backend**: Express 4 + Zod validation + `node:sqlite` (Node 22 built-in SQLite in WAL mode with foreign keys and `BEGIN IMMEDIATE` transactions)
- **Authentication**: Salted `scrypt` password hashing + HMAC-SHA256 signed session tokens stored in the `sessions` table and held in client memory

## 2. Environment Variables
Configure the following in production (never commit secrets):

- `PORT`: `3000`
- `NODE_ENV`: `production`
- `ENABLE_DEMO_MODE`: `false` (disables demo seeding and dev quick-login panel)
- `SESSION_SECRET`: Strong random 32+ byte secret for signing session tokens
- `DB_PATH`: Persistent disk path for the SQLite file (e.g. `/var/data/roletang_swerte.db`)

## 3. Build & Run
```bash
npm install
npm run test
npm run build
npm start
```

## 4. Production Onboarding Checklist
1. Open the app in production (`NODE_ENV=production`) and complete the **First-Run Owner Account Setup** form (or use **Reports & Backups -> Reset to Clean Production State** if migrating from staging).
2. Create all store **Branches** and register each counter tablet's **Device ID** under **Branches & Staff**.
3. Create individual **Manager** and **Cashier** accounts (never share passwords).
4. Add prize **Products** using the Purchase Unit Cost & Profit Calculator, receive stock into Central Warehouse / Branches, and link prizes to your **Games**.
5. Record and **Verify** your regulatory permits under **Legal & Roleta Rules** — paid play remains locked until a verified, unexpired authorization is active.

## 5. Database Backup & Restore
- **Daily Backup**: In **Reports & Backups -> Backup & Restore**, download either the portable JSON snapshot (`roletang_swerte_backup.json`) or the checkpointed raw SQLite file (`roletang_swerte.db`). Store copies off-site.
- **Restore**: Upload or paste a JSON snapshot in **Backup & Restore**; the server replaces tables inside an atomic transaction and runs `PRAGMA foreign_key_check` before committing.
- **CLI Backup**: You can also use SQLite's online `.backup` command or copy the `.db` file while the server is stopped.
