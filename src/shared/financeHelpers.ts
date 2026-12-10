import type { CapitalMovementRecord } from './types.ts';

export interface PesoDenomination {
  value: number;
  key: string;
  label: string;
  kind: 'bill' | 'coin';
}

export const PHILIPPINE_DENOMINATIONS: readonly PesoDenomination[] = [
  { value: 1000, key: '1000', label: '₱1,000', kind: 'bill' },
  { value: 500, key: '500', label: '₱500', kind: 'bill' },
  { value: 200, key: '200', label: '₱200', kind: 'bill' },
  { value: 100, key: '100', label: '₱100', kind: 'bill' },
  { value: 50, key: '50', label: '₱50', kind: 'bill' },
  { value: 20, key: '20', label: '₱20', kind: 'coin' },
  { value: 10, key: '10', label: '₱10', kind: 'coin' },
  { value: 5, key: '5', label: '₱5', kind: 'coin' },
  { value: 1, key: '1', label: '₱1', kind: 'coin' },
  { value: 0.25, key: '0.25', label: '25¢', kind: 'coin' },
] as const;

// Operating expenses ONLY — wholesale prize stock belongs in Capital -> Wholesale Stock Purchase
// and is recognized as reward cost only when prizes/consolations are awarded (prevents double-counting).
export const EXPENSE_CATEGORY_OPTIONS: readonly string[] = [
  'Rent / Stall Fee',
  'Electricity & Utilities',
  'Water',
  'Internet & Communications',
  'Salaries & Allowances',
  'Transportation',
  'Maintenance',
  'Repairs',
  'Payment Fees',
  'Permits & Fees',
  'Taxes',
  'Supplies',
  'Other',
] as const;

export const EXPENSE_CLASSIFICATIONS: ReadonlyArray<{
  value: 'ONE_TIME' | 'RECURRING' | 'VARIABLE';
  label: string;
  description: string;
}> = [
  { value: 'ONE_TIME', label: 'One-Time Setup / Fee', description: 'Permits, deposits, or non-repeating setup expenses.' },
  { value: 'RECURRING', label: 'Recurring Fixed Cost', description: 'Rent, stall fees, salaries, or regular subscriptions.' },
  { value: 'VARIABLE', label: 'Variable Operating Cost', description: 'Utilities, supplies, maintenance, and day-to-day costs.' },
] as const;

export const EXPENSE_ALLOCATION_SCOPES: ReadonlyArray<{
  value: 'BRANCH' | 'SHARED';
  label: string;
}> = [
  { value: 'BRANCH', label: 'Branch-Specific' },
  { value: 'SHARED', label: 'Shared Across Active Branches' },
] as const;

export const EXPENSE_RECURRENCE_OPTIONS: ReadonlyArray<{
  value: 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  label: string;
}> = [
  { value: 'NONE', label: 'No Recurrence' },
  { value: 'DAILY', label: 'Daily' },
  { value: 'WEEKLY', label: 'Weekly' },
  { value: 'MONTHLY', label: 'Monthly' },
  { value: 'YEARLY', label: 'Yearly' },
] as const;

export const CAPITAL_TYPE_OPTIONS: ReadonlyArray<{
  value: CapitalMovementRecord['movementType'];
  label: string;
  defaultDirection: 'INFLOW' | 'OUTFLOW';
}> = [
  { value: 'INITIAL_CAPITAL', label: 'Initial Capital', defaultDirection: 'INFLOW' },
  { value: 'OWNER_INVESTMENT', label: 'Owner Investment', defaultDirection: 'INFLOW' },
  { value: 'LOAN_PROCEEDS', label: 'Loan Proceeds', defaultDirection: 'INFLOW' },
  { value: 'INVENTORY_PURCHASE', label: 'Wholesale Stock Purchase', defaultDirection: 'OUTFLOW' },
  { value: 'OWNER_WITHDRAWAL', label: 'Owner Withdrawal', defaultDirection: 'OUTFLOW' },
  { value: 'OTHER_MOVEMENT', label: 'Other Authorized Movement', defaultDirection: 'INFLOW' },
] as const;

export type LedgerEntryType =
  | 'INITIAL_CAPITAL'
  | 'OWNER_INVESTMENT'
  | 'LOAN_PROCEEDS'
  | 'BRANCH_ALLOCATION'
  | 'BRANCH_TRANSFER_OUT'
  | 'BRANCH_TRANSFER_IN'
  | 'INVENTORY_PURCHASE'
  | 'OWNER_WITHDRAWAL'
  | 'DEPOSIT'
  | 'REVENUE'
  | 'REFUND'
  | 'REWARD_COST'
  | 'OPERATING_EXPENSE'
  | 'CASH_HANDOVER'
  | 'DISCREPANCY'
  | 'ADJUSTMENT';

export type LedgerAccountType =
  | 'CASH_DRAWER'
  | 'GCASH'
  | 'OTHER_DIGITAL'
  | 'SAFE_BANK'
  | 'INVENTORY_ASSET'
  | 'REVENUE'
  | 'REWARD_COGS'
  | 'OPERATING_EXPENSE'
  | 'OWNER_EQUITY'
  | 'LIABILITY'
  | 'ADJUSTMENT';

export type BranchTransferKind =
  | 'BRANCH_ALLOCATION'
  | 'BRANCH_TRANSFER'
  | 'BANK_DEPOSIT'
  | 'SAFE_WITHDRAWAL';

export const TRANSFER_KIND_OPTIONS: ReadonlyArray<{
  value: BranchTransferKind;
  label: string;
  description: string;
}> = [
  {
    value: 'BRANCH_ALLOCATION',
    label: 'Branch Capital Allocation (HQ → Store)',
    description: 'Allocate owner capital to a branch. Not counted as revenue.',
  },
  {
    value: 'BRANCH_TRANSFER',
    label: 'Branch-to-Branch Transfer (Store → Store)',
    description: 'Move funds between two branches. Nets to ₱0 in consolidated revenue.',
  },
  {
    value: 'BANK_DEPOSIT',
    label: 'Bank / Safe Deposit (Store → HQ/Bank)',
    description: 'Deposit branch collections into the owner bank or central safe.',
  },
  {
    value: 'SAFE_WITHDRAWAL',
    label: 'Safe / Bank Withdrawal (HQ/Bank → Store)',
    description: 'Replenish branch change float from the central safe or bank.',
  },
] as const;

export const LEDGER_ENTRY_LABELS: Record<LedgerEntryType, string> = {
  INITIAL_CAPITAL: 'Initial Capital',
  OWNER_INVESTMENT: 'Owner Investment',
  LOAN_PROCEEDS: 'Loan Proceeds',
  BRANCH_ALLOCATION: 'Branch Allocation',
  BRANCH_TRANSFER_OUT: 'Branch Transfer Out',
  BRANCH_TRANSFER_IN: 'Branch Transfer In',
  INVENTORY_PURCHASE: 'Inventory Purchase',
  OWNER_WITHDRAWAL: 'Owner Withdrawal',
  DEPOSIT: 'Bank / Safe Deposit',
  REVENUE: 'Play Revenue',
  REFUND: 'Customer Refund',
  REWARD_COST: 'Reward Released Cost',
  OPERATING_EXPENSE: 'Operating Expense',
  CASH_HANDOVER: 'Drawer Handover',
  DISCREPANCY: 'Cash Discrepancy',
  ADJUSTMENT: 'Financial Adjustment',
};

/**
 * Converts a peso amount into exact integer centavos to avoid IEEE-754 float drift.
 */
export function toCentavos(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Math.sign(value) * Number.EPSILON) * 100);
}

/**
 * Converts integer centavos back to a 2-decimal peso number.
 */
export function fromCentavos(centavos: number): number {
  if (!Number.isFinite(centavos)) return 0;
  return Math.round(centavos) / 100;
}

export function roundMoney(value: number): number {
  return fromCentavos(toCentavos(value));
}

export function addMoney(...values: number[]): number {
  let total = 0;
  for (const v of values) {
    total += toCentavos(v);
  }
  return fromCentavos(total);
}

export function subtractMoney(a: number, b: number): number {
  return fromCentavos(toCentavos(a) - toCentavos(b));
}

function formatUtcDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Resolves a shorthand range preset (`today`, `7d`, `30d`, `month`, `year`, `all`)
 * into inclusive YYYY-MM-DD bounds matching SQLite `date(created_at)` (UTC).
 */
export function resolveDateRangeBounds(
  range?: string | null,
  now: Date = new Date()
): { dateFrom: string; dateTo: string } {
  const normalized = (range ?? '').trim().toLowerCase();
  if (!normalized || normalized === 'all') {
    return { dateFrom: '', dateTo: '' };
  }
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dateTo = formatUtcDate(today);
  if (normalized === 'today') {
    return { dateFrom: dateTo, dateTo };
  }
  if (normalized === 'yesterday') {
    const y = new Date(today);
    y.setUTCDate(y.getUTCDate() - 1);
    const yStr = formatUtcDate(y);
    return { dateFrom: yStr, dateTo: yStr };
  }
  if (normalized === '7d' || normalized === 'week') {
    const start = new Date(today);
    start.setUTCDate(start.getUTCDate() - 6);
    return { dateFrom: formatUtcDate(start), dateTo };
  }
  if (normalized === '30d') {
    const start = new Date(today);
    start.setUTCDate(start.getUTCDate() - 29);
    return { dateFrom: formatUtcDate(start), dateTo };
  }
  if (normalized === 'month') {
    const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    return { dateFrom: formatUtcDate(start), dateTo };
  }
  if (normalized === 'year') {
    const start = new Date(Date.UTC(today.getUTCFullYear(), 0, 1));
    return { dateFrom: formatUtcDate(start), dateTo };
  }
  return { dateFrom: '', dateTo: '' };
}

export function calculateDenominationTotal(counts: Record<string, number>): number {
  let sumCentavos = 0;
  for (const denom of PHILIPPINE_DENOMINATIONS) {
    const qty = Number(counts[denom.key] ?? 0);
    if (Number.isFinite(qty) && qty > 0) {
      sumCentavos += Math.floor(qty) * toCentavos(denom.value);
    }
  }
  return fromCentavos(sumCentavos);
}

export function defaultDirectionForCapitalType(
  movementType: CapitalMovementRecord['movementType']
): 'INFLOW' | 'OUTFLOW' {
  const found = CAPITAL_TYPE_OPTIONS.find((opt) => opt.value === movementType);
  return found ? found.defaultDirection : 'INFLOW';
}

export function formatCapitalTypeLabel(movementType: string): string {
  const found = CAPITAL_TYPE_OPTIONS.find((opt) => opt.value === movementType);
  if (found) return found.label;
  if (movementType in LEDGER_ENTRY_LABELS) {
    return LEDGER_ENTRY_LABELS[movementType as LedgerEntryType];
  }
  return movementType
    .toLowerCase()
    .split('_')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

export function formatPaymentSourceLabel(source: string): string {
  switch (source) {
    case 'CASH_DRAWER':
      return 'Cash Drawer';
    case 'GCASH':
      return 'GCash';
    case 'OTHER_DIGITAL':
      return 'Other Digital';
    case 'SAFE_BANK':
      return 'Safe / Bank';
    case 'OWNER_DIRECT':
      return 'Owner Direct';
    default:
      return source;
  }
}

export function generateAutoReference(
  prefix: 'CAP' | 'EXP' | 'TRF' | 'ADJ',
  now: Date = new Date()
): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const tail = String(Math.floor(1000 + Math.random() * 9000));
  return `${prefix}-${y}${m}${d}-${tail}`;
}

export function calculateSuggestedHandover(
  expectedClosingCash: number,
  openingCash: number
): number {
  const excess = expectedClosingCash - openingCash;
  return excess > 0 ? roundMoney(excess) : 0;
}

export interface RevenueBreakdownPercents {
  prizeCostPct: number;
  expensesPct: number;
  netProfitPct: number;
  isLoss: boolean;
}

export function computeRevenueBreakdownPercents(
  totalRevenue: number,
  totalPrizeCost: number,
  totalExpenses: number
): RevenueBreakdownPercents {
  if (!Number.isFinite(totalRevenue) || totalRevenue <= 0) {
    return { prizeCostPct: 0, expensesPct: 0, netProfitPct: 0, isLoss: false };
  }
  const prize = Math.max(0, totalPrizeCost);
  const exp = Math.max(0, totalExpenses);
  const net = totalRevenue - prize - exp;
  if (net < 0) {
    const totalOut = prize + exp;
    const prizePct = totalOut > 0 ? roundMoney((prize / totalOut) * 100) : 0;
    const expPct = roundMoney(Math.max(0, 100 - prizePct));
    return { prizeCostPct: prizePct, expensesPct: expPct, netProfitPct: 0, isLoss: true };
  }
  const prizeCostPct = Math.min(100, roundMoney((prize / totalRevenue) * 100));
  const expensesPct = Math.min(100 - prizeCostPct, roundMoney((exp / totalRevenue) * 100));
  const netProfitPct = roundMoney(Math.max(0, 100 - prizeCostPct - expensesPct));
  return { prizeCostPct, expensesPct, netProfitPct, isLoss: false };
}
