import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addMoney,
  calculateDenominationTotal,
  calculateSuggestedHandover,
  computeRevenueBreakdownPercents,
  defaultDirectionForCapitalType,
  EXPENSE_CATEGORY_OPTIONS,
  formatCapitalTypeLabel,
  formatPaymentSourceLabel,
  fromCentavos,
  generateAutoReference,
  resolveDateRangeBounds,
  roundMoney,
  subtractMoney,
  toCentavos,
} from './financeHelpers.ts';

test('calculateDenominationTotal tallies Philippine bills and coins accurately', () => {
  assert.equal(calculateDenominationTotal({}), 0);
  assert.equal(
    calculateDenominationTotal({ '1000': 1, '500': 2, '100': 3, '20': 2, '5': 3, '0.25': 4 }),
    2356
  );
  // Ignores negative/NaN quantities and floors fractional counts
  assert.equal(
    calculateDenominationTotal({ '100': 2.9, '50': -3, '10': Number.NaN }),
    200
  );
});

test('defaultDirectionForCapitalType assigns OUTFLOW for withdrawals and stock purchases', () => {
  assert.equal(defaultDirectionForCapitalType('INITIAL_CAPITAL'), 'INFLOW');
  assert.equal(defaultDirectionForCapitalType('OWNER_INVESTMENT'), 'INFLOW');
  assert.equal(defaultDirectionForCapitalType('LOAN_PROCEEDS'), 'INFLOW');
  assert.equal(defaultDirectionForCapitalType('OWNER_WITHDRAWAL'), 'OUTFLOW');
  assert.equal(defaultDirectionForCapitalType('INVENTORY_PURCHASE'), 'OUTFLOW');
});

test('human labels format capital movement types and payment sources cleanly', () => {
  assert.equal(formatCapitalTypeLabel('INVENTORY_PURCHASE'), 'Wholesale Stock Purchase');
  assert.equal(formatPaymentSourceLabel('CASH_DRAWER'), 'Cash Drawer');
  assert.equal(formatPaymentSourceLabel('OWNER_DIRECT'), 'Owner Direct');
});

test('generateAutoReference creates date-stamped reference numbers', () => {
  const fixedDate = new Date(2026, 11, 5); // Dec 5, 2026
  const ref = generateAutoReference('CAP', fixedDate);
  assert.match(ref, /^CAP-20261205-\d{4}$/);
  assert.match(generateAutoReference('TRF', fixedDate), /^TRF-20261205-\d{4}$/);
  assert.match(generateAutoReference('ADJ', fixedDate), /^ADJ-20261205-\d{4}$/);
});

test('calculateSuggestedHandover returns excess above opening float or zero', () => {
  assert.equal(calculateSuggestedHandover(1850.5, 500), 1350.5);
  assert.equal(calculateSuggestedHandover(400, 500), 0);
});

test('computeRevenueBreakdownPercents handles profitable, zero, and loss periods', () => {
  const prof = computeRevenueBreakdownPercents(1000, 400, 250);
  assert.equal(prof.isLoss, false);
  assert.equal(prof.prizeCostPct, 40);
  assert.equal(prof.expensesPct, 25);
  assert.equal(prof.netProfitPct, 35);

  const zero = computeRevenueBreakdownPercents(0, 0, 0);
  assert.equal(zero.prizeCostPct, 0);
  assert.equal(zero.netProfitPct, 0);

  const loss = computeRevenueBreakdownPercents(100, 120, 80);
  assert.equal(loss.isLoss, true);
  assert.equal(loss.prizeCostPct, 60);
  assert.equal(loss.expensesPct, 40);
  assert.equal(loss.netProfitPct, 0);
});

test('integer-centavo arithmetic avoids IEEE-754 floating-point drift', () => {
  assert.equal(toCentavos(0.1), 10);
  assert.equal(toCentavos(0.2), 20);
  assert.equal(fromCentavos(30), 0.3);
  assert.equal(addMoney(0.1, 0.2), 0.3);
  assert.equal(subtractMoney(100.1, 0.2), 99.9);
  assert.equal(roundMoney(1.005), 1.01);
  assert.equal(addMoney(19.99, 0.01, 29.95), 49.95);
});

test('EXPENSE_CATEGORY_OPTIONS excludes Prize Restock to prevent double-counting inventory', () => {
  assert.equal(
    (EXPENSE_CATEGORY_OPTIONS as readonly string[]).includes('Prize Restock'),
    false
  );
});

test('resolveDateRangeBounds computes expected UTC bounds for presets', () => {
  const now = new Date('2026-12-06T12:00:00.000Z');
  const today = resolveDateRangeBounds('today', now);
  assert.equal(today.dateFrom, '2026-12-06');
  assert.equal(today.dateTo, '2026-12-06');

  const sevenDay = resolveDateRangeBounds('7d', now);
  assert.equal(sevenDay.dateFrom, '2026-11-30');
  assert.equal(sevenDay.dateTo, '2026-12-06');

  const all = resolveDateRangeBounds('all', now);
  assert.equal(all.dateFrom, '');
  assert.equal(all.dateTo, '');
});
