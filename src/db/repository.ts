import { desc, eq } from 'drizzle-orm';
import type { DatabaseSync } from 'node:sqlite';
import { db, isPostgresConfigured } from './index.ts';
import {
  auditLogs,
  branches,
  capitalMovements,
  expenses,
  loginAudits,
  payments,
  products,
  systemSettings,
  users,
} from './schema.ts';

function toCents(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100);
}

function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export interface UpsertFirebaseUserInput {
  uid: string;
  email: string;
  fullName: string;
  role: 'OWNER' | 'MANAGER' | 'CASHIER';
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
}

/**
 * Concurrency-safe upsert for Firebase Auth users into PostgreSQL.
 * Sanitizes raw database errors before rethrowing.
 */
export async function getOrCreateFirebaseUser(input: UpsertFirebaseUserInput) {
  if (!isPostgresConfigured()) return null;
  const normalizedEmail = input.email.trim().toLowerCase();
  const now = new Date();
  try {
    const result = await db
      .insert(users)
      .values({
        uid: input.uid,
        email: normalizedEmail,
        fullName: input.fullName.trim() || normalizedEmail.split('@')[0] || 'User',
        passwordHash: '',
        role: input.role,
        isActive: true,
        emailVerified: true,
        emailVerifiedAt: now,
        approvalStatus: input.approvalStatus,
        approvedAt: input.approvalStatus === 'APPROVED' ? now : null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: users.email,
        set: {
          uid: input.uid,
          emailVerified: true,
          emailVerifiedAt: now,
          updatedAt: now,
        },
      })
      .returning({
        id: users.id,
        uid: users.uid,
        email: users.email,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
        approvalStatus: users.approvalStatus,
      });

    return result[0] ?? null;
  } catch (error) {
    console.error('PostgreSQL user upsert failed:', error);
    throw new Error('Unable to save user profile right now. Please try again.', { cause: error });
  }
}

export async function getPostgresUserByUid(uid: string) {
  if (!isPostgresConfigured()) return null;
  try {
    const rows = await db
      .select({
        id: users.id,
        uid: users.uid,
        email: users.email,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
        approvalStatus: users.approvalStatus,
      })
      .from(users)
      .where(eq(users.uid, uid))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('PostgreSQL user lookup failed:', error);
    throw new Error('Unable to load user profile right now. Please try again.', { cause: error });
  }
}

export async function recordPostgresAuditLog(entry: {
  userEmail: string | null;
  branchCode: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  details: string;
}) {
  if (!isPostgresConfigured()) return;
  try {
    await db.insert(auditLogs).values({
      userEmail: entry.userEmail,
      branchCode: entry.branchCode,
      action: entry.action.slice(0, 120),
      entityType: entry.entityType.slice(0, 80),
      entityId: entry.entityId ? String(entry.entityId).slice(0, 80) : null,
      details: entry.details.slice(0, 1000),
    });
  } catch (error) {
    console.error('PostgreSQL audit log insert failed:', error);
    throw new Error('Unable to record audit event.', { cause: error });
  }
}

export async function recordPostgresLoginAudit(entry: {
  email: string;
  success: boolean;
  reason: string;
  ipAddress: string;
}) {
  if (!isPostgresConfigured()) return;
  try {
    await db.insert(loginAudits).values({
      email: entry.email.trim().toLowerCase().slice(0, 200),
      success: entry.success,
      reason: entry.reason.slice(0, 160),
      ipAddress: entry.ipAddress.slice(0, 80),
    });
  } catch (error) {
    console.error('PostgreSQL login audit insert failed:', error);
    throw new Error('Unable to record sign-in event.', { cause: error });
  }
}

export async function getPostgresBranches(allowedCodes?: string[]) {
  if (!isPostgresConfigured()) return [];
  try {
    const rows = await db
      .select({
        id: branches.id,
        code: branches.code,
        name: branches.name,
        address: branches.address,
        status: branches.status,
        dailyExpenseBudget: branches.dailyExpenseBudget,
        lowCashThreshold: branches.lowCashThreshold,
        isOnline: branches.isOnline,
        openingDate: branches.openingDate,
      })
      .from(branches)
      .orderBy(branches.code);

    if (!allowedCodes) return rows;
    const allowed = new Set(allowedCodes);
    return rows.filter((b) => allowed.has(b.code));
  } catch (error) {
    console.error('PostgreSQL branch query failed:', error);
    throw new Error('Unable to load branch records right now.', { cause: error });
  }
}

export async function getPostgresAuditLogs(limit = 50) {
  if (!isPostgresConfigured()) return [];
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  try {
    return await db
      .select({
        id: auditLogs.id,
        userEmail: auditLogs.userEmail,
        branchCode: auditLogs.branchCode,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        details: auditLogs.details,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(safeLimit);
  } catch (error) {
    console.error('PostgreSQL audit log query failed:', error);
    throw new Error('Unable to load audit logs right now.', { cause: error });
  }
}

export async function getPostgresFinancialSummary(allowedBranchIds?: number[]) {
  if (!isPostgresConfigured()) {
    return {
      totalRevenue: 0,
      totalRefunds: 0,
      totalExpenses: 0,
      capitalInflow: 0,
      capitalOutflow: 0,
      netOperatingBalance: 0,
      completedPayments: 0,
      expenseEntries: 0,
    };
  }
  try {
    const allowed = allowedBranchIds ? new Set(allowedBranchIds) : null;
    const [paymentRows, expenseRows, capitalRows] = await Promise.all([
      db
        .select({
          branchId: payments.branchId,
          amount: payments.amount,
          status: payments.status,
        })
        .from(payments),
      db
        .select({
          branchId: expenses.branchId,
          amount: expenses.amount,
        })
        .from(expenses),
      db
        .select({
          branchId: capitalMovements.branchId,
          amount: capitalMovements.amount,
          direction: capitalMovements.direction,
        })
        .from(capitalMovements),
    ]);

    let revenueCents = 0;
    let refundCents = 0;
    let completedPayments = 0;
    for (const p of paymentRows) {
      if (allowed && !allowed.has(p.branchId)) continue;
      if (p.status === 'COMPLETED') {
        revenueCents += toCents(p.amount);
        completedPayments += 1;
      } else if (p.status === 'REFUNDED') {
        refundCents += toCents(p.amount);
      }
    }

    let expenseCents = 0;
    let expenseEntries = 0;
    for (const e of expenseRows) {
      if (allowed && !allowed.has(e.branchId)) continue;
      expenseCents += toCents(e.amount);
      expenseEntries += 1;
    }

    let capitalInCents = 0;
    let capitalOutCents = 0;
    for (const c of capitalRows) {
      if (allowed && c.branchId !== null && !allowed.has(c.branchId)) continue;
      if (c.direction === 'INFLOW') {
        capitalInCents += toCents(c.amount);
      } else {
        capitalOutCents += toCents(c.amount);
      }
    }

    return {
      totalRevenue: fromCents(revenueCents),
      totalRefunds: fromCents(refundCents),
      totalExpenses: fromCents(expenseCents),
      capitalInflow: fromCents(capitalInCents),
      capitalOutflow: fromCents(capitalOutCents),
      netOperatingBalance: fromCents(revenueCents - expenseCents),
      completedPayments,
      expenseEntries,
    };
  } catch (error) {
    console.error('PostgreSQL financial summary query failed:', error);
    throw new Error('Unable to compute financial summary right now.', { cause: error });
  }
}

/**
 * Mirrors core operational records from the local transactional store into Cloud SQL PostgreSQL
 * using idempotent Drizzle upserts (no raw SQL).
 */
export async function syncCoreRecordsToPostgres(sqlite: DatabaseSync): Promise<{
  syncedUsers: number;
  syncedBranches: number;
  syncedProducts: number;
  syncedPayments: number;
}> {
  if (!isPostgresConfigured()) {
    throw new Error('Cloud persistence is not configured for this environment.');
  }

  try {
    const settingRows = sqlite
      .prepare('SELECT key, value FROM system_settings')
      .all() as { key: string; value: string }[];

    for (const row of settingRows) {
      await db
        .insert(systemSettings)
        .values({ key: row.key, value: row.value, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: systemSettings.key,
          set: { value: row.value, updatedAt: new Date() },
        });
    }

    const userRows = sqlite
      .prepare(
        `SELECT email, full_name, role, is_active, email_verified, approval_status, can_view_consolidated
         FROM users`
      )
      .all() as {
      email: string;
      full_name: string;
      role: string;
      is_active: number;
      email_verified: number;
      approval_status: string;
      can_view_consolidated: number;
    }[];

    for (const u of userRows) {
      await db
        .insert(users)
        .values({
          email: u.email.trim().toLowerCase(),
          fullName: u.full_name,
          role: u.role,
          isActive: u.is_active === 1,
          emailVerified: u.email_verified === 1,
          approvalStatus: u.approval_status || 'APPROVED',
          canViewConsolidated: u.can_view_consolidated === 1,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: users.email,
          set: {
            fullName: u.full_name,
            role: u.role,
            isActive: u.is_active === 1,
            emailVerified: u.email_verified === 1,
            approvalStatus: u.approval_status || 'APPROVED',
            canViewConsolidated: u.can_view_consolidated === 1,
            updatedAt: new Date(),
          },
        });
    }

    const branchRows = sqlite
      .prepare(
        `SELECT id, code, name, address, contact_phone, opening_date, status, inventory_model,
                daily_expense_budget, low_cash_threshold, is_online
         FROM branches`
      )
      .all() as {
      id: number;
      code: string;
      name: string;
      address: string;
      contact_phone: string;
      opening_date: string;
      status: string;
      inventory_model: string;
      daily_expense_budget: number;
      low_cash_threshold: number;
      is_online: number;
    }[];

    const branchIdMap = new Map<number, number>();
    for (const b of branchRows) {
      const [upserted] = await db
        .insert(branches)
        .values({
          code: b.code,
          name: b.name,
          address: b.address,
          contactPhone: b.contact_phone,
          openingDate: b.opening_date,
          status: b.status,
          inventoryModel: b.inventory_model,
          dailyExpenseBudget: b.daily_expense_budget,
          lowCashThreshold: b.low_cash_threshold,
          isOnline: b.is_online === 1,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: branches.code,
          set: {
            name: b.name,
            address: b.address,
            contactPhone: b.contact_phone,
            status: b.status,
            dailyExpenseBudget: b.daily_expense_budget,
            lowCashThreshold: b.low_cash_threshold,
            isOnline: b.is_online === 1,
            updatedAt: new Date(),
          },
        })
        .returning({ id: branches.id });

      if (upserted) branchIdMap.set(b.id, upserted.id);
    }

    const productRows = sqlite
      .prepare(
        `SELECT sku, name, category, purchase_unit, purchase_quantity, total_purchase_cost,
                selling_unit, units_per_purchase_unit, unit_cost, markup_percent,
                suggested_selling_price, selling_price, minimum_stock_level, supplier_name,
                expiration_date, is_active
         FROM products`
      )
      .all() as {
      sku: string;
      name: string;
      category: string;
      purchase_unit: string;
      purchase_quantity: number;
      total_purchase_cost: number;
      selling_unit: string;
      units_per_purchase_unit: number;
      unit_cost: number;
      markup_percent: number;
      suggested_selling_price: number;
      selling_price: number;
      minimum_stock_level: number;
      supplier_name: string;
      expiration_date: string | null;
      is_active: number;
    }[];

    for (const p of productRows) {
      await db
        .insert(products)
        .values({
          sku: p.sku,
          name: p.name,
          category: p.category,
          purchaseUnit: p.purchase_unit,
          purchaseQuantity: p.purchase_quantity,
          totalPurchaseCost: p.total_purchase_cost,
          sellingUnit: p.selling_unit,
          unitsPerPurchaseUnit: p.units_per_purchase_unit,
          unitCost: p.unit_cost,
          markupPercent: p.markup_percent,
          suggestedSellingPrice: p.suggested_selling_price,
          sellingPrice: p.selling_price,
          minimumStockLevel: p.minimum_stock_level,
          supplierName: p.supplier_name,
          expirationDate: p.expiration_date,
          isActive: p.is_active === 1,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: products.sku,
          set: {
            name: p.name,
            category: p.category,
            unitCost: p.unit_cost,
            markupPercent: p.markup_percent,
            sellingPrice: p.selling_price,
            minimumStockLevel: p.minimum_stock_level,
            isActive: p.is_active === 1,
            updatedAt: new Date(),
          },
        });
    }

    const paymentRows = sqlite
      .prepare(`SELECT transaction_ref, branch_id, amount, payment_method, status FROM payments`)
      .all() as {
      transaction_ref: string;
      branch_id: number;
      amount: number;
      payment_method: string;
      status: string;
    }[];

    let syncedPayments = 0;
    for (const pay of paymentRows) {
      const pgBranchId = branchIdMap.get(pay.branch_id);
      if (!pgBranchId) continue;
      await db
        .insert(payments)
        .values({
          transactionRef: pay.transaction_ref,
          branchId: pgBranchId,
          amount: pay.amount,
          paymentMethod: pay.payment_method,
          status: pay.status,
        })
        .onConflictDoUpdate({
          target: payments.transactionRef,
          set: {
            status: pay.status,
            amount: pay.amount,
          },
        });
      syncedPayments += 1;
    }

    return {
      syncedUsers: userRows.length,
      syncedBranches: branchRows.length,
      syncedProducts: productRows.length,
      syncedPayments,
    };
  } catch (error) {
    console.error('PostgreSQL sync failed:', error);
    throw new Error('Unable to synchronize records right now. Please try again later.', {
      cause: error,
    });
  }
}
