import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { isPostgresConfigured } from '../src/db/index.ts';
import {
  getOrCreateFirebaseUser,
  getPostgresAuditLogs,
  getPostgresBranches,
  getPostgresFinancialSummary,
  recordPostgresAuditLog,
  recordPostgresLoginAudit,
  syncCoreRecordsToPostgres,
} from '../src/db/repository.ts';
import { requireFirebaseAuth, type FirebaseAuthRequest } from '../src/middleware/auth.ts';
import type { AppDatabase } from './db.ts';
import { verifyAndSendTestEmail } from './mailer.ts';
import {
  createAuthMiddleware,
  createPersistentRateLimiter,
  createRateLimiter,
  createSessionToken,
  hashPassword,
  loadAuthUserById,
  requireRole,
  setSessionCookie,
  writeAuditLog,
  type AuthedRequest,
} from './security.ts';

const INITIAL_SUPER_ADMIN_EMAIL = 'consgelo44@gmail.com';

const googleSignInBodySchema = z
  .object({
    requestedRole: z.literal('MANAGER').optional(),
    branchId: z.number().int().positive().optional(),
  })
  .optional();

/**
 * Applies defensive HTTP security headers without breaking AI Studio iframe preview
 * (intentionally omits X-Frame-Options) or Google Sign-In popups.
 */
export function applySecurityHeaders(app: Express): void {
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('X-XSS-Protection', '0');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');

    const forwardedProto = req.headers['x-forwarded-proto'];
    if (req.secure || forwardedProto === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    if (req.path.startsWith('/api/')) {
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      if (req.path !== '/api/events') {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        res.setHeader('Pragma', 'no-cache');
      }
    }

    next();
  });
}

/**
 * Registers Firebase Auth (Google Sign-In) exchange and protected PostgreSQL-backed API routes,
 * plus non-blocking PostgreSQL audit mirroring for authenticated write operations.
 */
export function registerCloudAndSecurityRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);
  const googleAuthLimiter = createPersistentRateLimiter(sqlite, 'auth_google', 20, 5 * 60 * 1000);
  const cloudSyncLimiter = createRateLimiter(12, 60 * 1000);

  // Non-blocking audit mirror to PostgreSQL for successful authenticated mutations
  app.use('/api', (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (
      !isPostgresConfigured() ||
      !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ||
      req.path === '/auth/google'
    ) {
      return next();
    }

    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 400 && req.authUser) {
        void recordPostgresAuditLog({
          userEmail: req.authUser.email,
          branchCode: null,
          action: `${req.method} ${req.path}`,
          entityType: 'API_MUTATION',
          details: `Authorized ${req.authUser.role} action completed (${res.statusCode}).`,
        }).catch(() => {
          // Non-blocking audit mirror; error already logged in repository layer
        });
      }
    });

    next();
  });

  // Exchange a verified Firebase Google ID token for a role-checked session
  app.post(
    '/api/auth/google',
    googleAuthLimiter,
    requireFirebaseAuth,
    async (req: FirebaseAuthRequest, res: Response) => {
      const decoded = req.firebaseUser;
      const email = decoded?.email?.trim().toLowerCase();
      if (!decoded || !email) {
        return res.status(400).json({ error: 'Google account must include a verified email address.' });
      }

      if (decoded.email_verified === false) {
        return res.status(403).json({ error: 'Please verify your Google email address before signing in.' });
      }

      const parsedBody = googleSignInBodySchema.safeParse(req.body);
      const requestedRole: 'MANAGER' = 'MANAGER';
      const requestedBranchId = parsedBody.success ? parsedBody.data?.branchId : undefined;
      const displayName =
        (typeof decoded.name === 'string' && decoded.name.trim()) ||
        email.split('@')[0] ||
        'Staff User';
      const ipAddress = req.ip || 'unknown';

      try {
        const existing = sqlite
          .prepare(
            `SELECT id, email, full_name, role, is_active, approval_status, email_verified
             FROM users WHERE lower(email) = lower(?)`
          )
          .get(email) as
          | {
              id: number;
              email: string;
              full_name: string;
              role: 'OWNER' | 'MANAGER' | 'CASHIER';
              is_active: number;
              approval_status: 'PENDING' | 'APPROVED' | 'REJECTED';
              email_verified: number;
            }
          | undefined;

        let userId: number;
        let role: 'OWNER' | 'MANAGER' | 'CASHIER';
        let approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';

        if (existing) {
          if (existing.is_active !== 1) {
            void recordPostgresLoginAudit({
              email,
              success: false,
              reason: 'GOOGLE_ACCOUNT_INACTIVE',
              ipAddress,
            }).catch(() => {});
            return res.status(403).json({ error: 'This account has been deactivated by the Super Admin.' });
          }

          if (existing.email_verified !== 1) {
            sqlite
              .prepare(
                `UPDATE users SET email_verified = 1, email_verified_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
              )
              .run(existing.id);
          }

          userId = existing.id;
          role = existing.role;
          approvalStatus = existing.approval_status || 'APPROVED';

          if (
            email === INITIAL_SUPER_ADMIN_EMAIL &&
            (role !== 'OWNER' || approvalStatus !== 'APPROVED')
          ) {
            const activeOwnerCnt = sqlite
              .prepare(
                `SELECT COUNT(*) AS cnt FROM users
                 WHERE role = 'OWNER' AND is_active = 1 AND approval_status = 'APPROVED'`
              )
              .get() as { cnt: number };
            if (activeOwnerCnt.cnt === 0) {
              sqlite
                .prepare(
                  `UPDATE users
                   SET role = 'OWNER',
                       approval_status = 'APPROVED',
                       approved_at = COALESCE(approved_at, ?),
                       can_view_consolidated = 1,
                       updated_at = datetime('now')
                   WHERE id = ?`
                )
                .run(new Date().toISOString(), existing.id);
              role = 'OWNER';
              approvalStatus = 'APPROVED';
              writeAuditLog(sqlite, {
                userId: existing.id,
                branchId: null,
                action: 'INITIAL_OWNER_RECOVERED',
                entityType: 'USER',
                entityId: existing.id,
                details: `Designated Super Admin ${email} promoted to approved OWNER via verified Google Sign-In (no active OWNER existed).`,
              });
            }
          }
        } else {
          const ownerCountRow = sqlite
            .prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'OWNER' AND is_active = 1`)
            .get() as { cnt: number };
          const isDesignatedSuperAdmin =
            email === INITIAL_SUPER_ADMIN_EMAIL || ownerCountRow.cnt === 0;

          role = isDesignatedSuperAdmin ? 'OWNER' : requestedRole;
          approvalStatus = isDesignatedSuperAdmin ? 'APPROVED' : 'PENDING';
          const randomPlaceholderHash = hashPassword(crypto.randomBytes(24).toString('hex'));

          const inserted = sqlite
            .prepare(
              `INSERT INTO users (
                 email, full_name, password_hash, role, is_active,
                 email_verified, email_verified_at, approval_status,
                 approved_at, must_change_password, can_view_consolidated
               ) VALUES (?, ?, ?, ?, 1, 1, datetime('now'), ?, ?, 0, ?)`
            )
            .run(
              email,
              displayName,
              randomPlaceholderHash,
              role,
              approvalStatus,
              approvalStatus === 'APPROVED' ? new Date().toISOString() : null,
              role === 'OWNER' ? 1 : 0
            );

          userId = Number(inserted.lastInsertRowid);

          if (requestedBranchId && role !== 'OWNER') {
            const branchExists = sqlite
              .prepare('SELECT id FROM branches WHERE id = ?')
              .get(requestedBranchId) as { id: number } | undefined;
            if (branchExists) {
              sqlite
                .prepare('INSERT OR IGNORE INTO user_branches (user_id, branch_id) VALUES (?, ?)')
                .run(userId, branchExists.id);
            }
          }

          writeAuditLog(sqlite, {
            userId,
            branchId: requestedBranchId ?? null,
            action: 'USER_GOOGLE_REGISTERED',
            entityType: 'USER',
            entityId: userId,
            details: `Google account ${email} registered as ${role} (${approvalStatus}).`,
          });
        }

        // Sync Firebase UID link to Cloud SQL PostgreSQL (when configured)
        if (isPostgresConfigured()) {
          await getOrCreateFirebaseUser({
            uid: decoded.uid,
            email,
            fullName: displayName,
            role,
            approvalStatus,
          });
        }

        if (approvalStatus === 'PENDING') {
          void recordPostgresLoginAudit({
            email,
            success: false,
            reason: 'GOOGLE_PENDING_APPROVAL',
            ipAddress,
          }).catch(() => {});
          return res.status(200).json({
            pendingApproval: true,
            email,
            role,
            message:
              'Your Google account is verified and awaiting Super Admin approval before you can access the system.',
          });
        }

        if (approvalStatus === 'REJECTED') {
          void recordPostgresLoginAudit({
            email,
            success: false,
            reason: 'GOOGLE_APPROVAL_REJECTED',
            ipAddress,
          }).catch(() => {});
          return res.status(403).json({
            error: 'Your account request was declined. Please contact the Super Admin.',
          });
        }

        const authUser = loadAuthUserById(sqlite, userId);
        if (!authUser) {
          return res.status(401).json({ error: 'Unable to load authorized user profile.' });
        }

        // Prune expired sessions for this user on sign-in
        sqlite
          .prepare(`DELETE FROM sessions WHERE user_id = ? AND expires_at <= datetime('now')`)
          .run(userId);

        sqlite
          .prepare(
            `UPDATE users
             SET last_login_at = datetime('now'),
                 failed_login_count = 0,
                 locked_until = NULL
             WHERE id = ?`
          )
          .run(userId);

        const session = createSessionToken(sqlite, userId, {
          userAgent: String(req.headers['user-agent'] || ''),
          ipAddress,
        });
        setSessionCookie(req, res, session.token, session.ttlMs);

        sqlite
          .prepare(
            `INSERT INTO login_audits (email, user_id, success, reason, ip_address)
             VALUES (?, ?, 1, 'GOOGLE_SIGN_IN', ?)`
          )
          .run(email, userId, ipAddress);

        void recordPostgresLoginAudit({
          email,
          success: true,
          reason: 'GOOGLE_SIGN_IN',
          ipAddress,
        }).catch(() => {});

        return res.json({
          token: session.token,
          expiresAt: session.expiresAt,
          user: authUser,
        });
      } catch (error) {
        console.error('Google sign-in exchange failed:', error);
        return res.status(500).json({
          error: 'Unable to complete Google sign-in right now. Please try again.',
        });
      }
    }
  );

  // Super Admin on-demand sync to PostgreSQL
  app.post(
    '/api/cloud/sync',
    cloudSyncLimiter,
    requireAuth,
    requireRole('OWNER'),
    async (req: AuthedRequest, res: Response) => {
      try {
        const result = await syncCoreRecordsToPostgres(sqlite);
        writeAuditLog(sqlite, {
          userId: req.authUser!.id,
          branchId: null,
          action: 'CLOUD_LEDGER_SYNC',
          entityType: 'SYSTEM',
          details: `Synced ${result.syncedBranches} branches, ${result.syncedUsers} users, ${result.syncedProducts} products, ${result.syncedPayments} payments.`,
        });
        return res.json({ ok: true, ...result });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to synchronize records right now.';
        return res.status(503).json({ error: message });
      }
    }
  );

  // Branch-scoped PostgreSQL branch list
  app.get(
    '/api/cloud/branches',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthedRequest, res: Response) => {
      try {
        let allowedCodes: string[] | undefined;
        if (req.authUser!.role !== 'OWNER' && !req.authUser!.canViewConsolidated) {
          const ids = req.authUser!.branchIds;
          if (ids.length === 0) return res.json({ branches: [] });
          const placeholders = ids.map(() => '?').join(', ');
          const rows = sqlite
            .prepare(`SELECT code FROM branches WHERE id IN (${placeholders})`)
            .all(...ids) as { code: string }[];
          allowedCodes = rows.map((r) => r.code);
        }
        const rows = await getPostgresBranches(allowedCodes);
        return res.json({ branches: rows });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load branch records.';
        return res.status(500).json({ error: message });
      }
    }
  );

  // Branch-scoped integer-cent financial summary from PostgreSQL
  app.get(
    '/api/cloud/financial-summary',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthedRequest, res: Response) => {
      try {
        let allowedPgBranchIds: number[] | undefined;
        if (req.authUser!.role !== 'OWNER' && !req.authUser!.canViewConsolidated) {
          const ids = req.authUser!.branchIds;
          if (ids.length === 0) {
            return res.json({
              summary: {
                totalRevenue: 0,
                totalRefunds: 0,
                totalExpenses: 0,
                capitalInflow: 0,
                capitalOutflow: 0,
                netOperatingBalance: 0,
                completedPayments: 0,
                expenseEntries: 0,
              },
            });
          }
          const placeholders = ids.map(() => '?').join(', ');
          const localRows = sqlite
            .prepare(`SELECT code FROM branches WHERE id IN (${placeholders})`)
            .all(...ids) as { code: string }[];
          const pgBranches = await getPostgresBranches(localRows.map((r) => r.code));
          allowedPgBranchIds = pgBranches.map((b) => b.id);
        }
        const summary = await getPostgresFinancialSummary(allowedPgBranchIds);
        return res.json({ summary });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to compute financial summary.';
        return res.status(500).json({ error: message });
      }
    }
  );

  // Super Admin Gmail/SMTP live delivery test
  app.post(
    '/api/admin/email/test',
    cloudSyncLimiter,
    requireAuth,
    requireRole('OWNER'),
    async (req: AuthedRequest, res: Response) => {
      const schema = z
        .object({
          to: z.string().trim().email('Please provide a valid recipient email.').optional(),
        })
        .optional();
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Please provide a valid recipient email address.' });
      }
      const targetEmail = parsed.data?.to || req.authUser!.email;
      const businessRow = sqlite
        .prepare(`SELECT value FROM system_settings WHERE key = 'business_name'`)
        .get() as { value: string } | undefined;
      const businessName = businessRow?.value || 'Roletang Swerte';

      const result = await verifyAndSendTestEmail({ to: targetEmail, businessName });
      writeAuditLog(sqlite, {
        userId: req.authUser!.id,
        branchId: null,
        action: 'EMAIL_DELIVERY_TEST',
        entityType: 'SYSTEM',
        details: `Email delivery test to ${targetEmail}: ${result.ok ? 'SUCCESS' : result.mode}`,
      });
      return res.status(result.ok ? 200 : 400).json(result);
    }
  );

  // Super Admin PostgreSQL audit trail
  app.get(
    '/api/cloud/audit-logs',
    requireAuth,
    requireRole('OWNER'),
    async (req: AuthedRequest, res: Response) => {
      try {
        const rawLimit = Number(req.query.limit ?? 50);
        const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
        const logs = await getPostgresAuditLogs(limit);
        return res.json({ logs });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unable to load audit logs.';
        return res.status(500).json({ error: message });
      }
    }
  );
}
