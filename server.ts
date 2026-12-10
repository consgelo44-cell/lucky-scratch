import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applySecurityHeaders, registerCloudAndSecurityRoutes } from './server/cloudRoutes.ts';
import { openDatabase, type AppDatabase } from './server/db.ts';
import { registerAutomationEngine } from './server/automationEngine.ts';
import { registerBranchIntelligenceRoutes } from './server/branchIntelligence.ts';
import { registerCalendarRoutes } from './server/calendarRoutes.ts';
import { registerFinanceLedgerRoutes } from './server/financeLedger.ts';
import { registerInventoryIntelligenceRoutes } from './server/inventoryIntelligence.ts';
import { registerNotificationsReportingRoutes } from './server/notificationsReporting.ts';
import { registerPnlRoutes } from './server/pnlEngine.ts';
import { registerCapitalProtectionRoutes } from './server/capitalProtectionRoutes.ts';
import { registerApiRoutes } from './server/routes.ts';
import {
  expireStaleScratchReservations,
  registerScratchEngineRoutes,
} from './server/scratchEngine.ts';
import {
  expireStaleSpinAuthorizations,
  registerSpinLockRoutes,
} from './server/spinLock.ts';
import { pruneExpiredSessions } from './server/security.ts';
import { seedDevelopmentDemoData } from './server/seed.ts';

export async function createServer(options?: { dbPath?: string }) {
  const app = express();
  applySecurityHeaders(app);
  app.use('/api', express.json({ limit: '2mb' }));

  const appDb: AppDatabase = openDatabase(options?.dbPath ?? process.env.DB_PATH);

  // Seed development demo data automatically only in non-production when empty
  seedDevelopmentDemoData(appDb.sqlite);
  pruneExpiredSessions(appDb.sqlite);
  expireStaleScratchReservations(appDb.sqlite);
  expireStaleSpinAuthorizations(appDb.sqlite);

  registerCloudAndSecurityRoutes(app, appDb);
  registerFinanceLedgerRoutes(app, appDb);
  registerPnlRoutes(app, appDb);
  registerInventoryIntelligenceRoutes(app, appDb);
  registerAutomationEngine(app, appDb, {
    enableBackgroundTicker: process.env.NODE_ENV !== 'test' && options?.dbPath !== ':memory:',
  });
  registerCalendarRoutes(app, appDb);
  registerBranchIntelligenceRoutes(app, appDb);
  registerNotificationsReportingRoutes(app, appDb);
  registerScratchEngineRoutes(app, appDb);
  registerCapitalProtectionRoutes(app, appDb);
  registerSpinLockRoutes(app, appDb);
  registerApiRoutes(app, appDb);

  // Return JSON 404 for unmatched /api/* routes instead of falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Safe global error handler — prevents leaking stack traces on malformed JSON or runtime errors
  app.use(
    (
      err: Error & { status?: number; statusCode?: number; type?: string },
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (res.headersSent) return next(err);
      if (err?.type === 'entity.too.large' || err?.status === 413) {
        return res.status(413).json({ error: 'Request payload is too large (limit: 2MB).' });
      }
      if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err?.status === 400)) {
        return res.status(400).json({ error: 'Invalid JSON request body.' });
      }
      if (req.path.startsWith('/api')) {
        const status = err?.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
        return res.status(status).json({
          error: status === 500 ? 'Internal server error.' : err.message || 'Request failed.',
        });
      }
      return res.status(500).send('Internal server error.');
    }
  );

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd && process.env.VITEST === undefined && options?.dbPath === undefined) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  return { app, appDb };
}

const isMainModule = (() => {
  if (typeof process === 'undefined' || !process.argv[1] || !import.meta.filename) {
    return false;
  }
  const argvPath = path.resolve(process.argv[1]);
  const metaPath = path.resolve(import.meta.filename);
  return process.platform === 'win32'
    ? argvPath.toLowerCase() === metaPath.toLowerCase()
    : argvPath === metaPath;
})();

if (isMainModule) {
  const port = Number(process.env.PORT || 3000);
  createServer()
    .then(({ app }) => {
      app.listen(port, '0.0.0.0', () => {
        console.log(`Roletang Swerte server listening on http://localhost:${port}`);
        const ifaces = os.networkInterfaces();
        for (const entries of Object.values(ifaces)) {
          for (const info of entries ?? []) {
            if (info.family === 'IPv4' && !info.internal) {
              console.log(`  Phone / Tablet (same Wi-Fi): http://${info.address}:${port}`);
            }
          }
        }
      });
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}
