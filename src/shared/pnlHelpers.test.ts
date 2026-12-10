import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeMarginPercent,
  computePeriodDelta,
  detectPnlWarnings,
  isValidIsoDate,
  normalizePnlPeriod,
  resolvePnlComparisonWindows,
} from './pnlHelpers.ts';

test('resolvePnlComparisonWindows computes accurate daily, weekly, monthly, annual, and custom windows', () => {
  const ref = new Date('2026-12-06T12:00:00.000Z');

  const daily = resolvePnlComparisonWindows('daily', ref);
  assert.equal(daily.current.dateFrom, '2026-12-06');
  assert.equal(daily.current.dateTo, '2026-12-06');
  assert.equal(daily.previous.dateFrom, '2026-12-05');
  assert.equal(daily.previous.dateTo, '2026-12-05');

  const weekly = resolvePnlComparisonWindows('weekly', ref);
  assert.equal(weekly.current.dateFrom, '2026-11-30');
  assert.equal(weekly.current.dateTo, '2026-12-06');
  assert.equal(weekly.previous.dateFrom, '2026-11-23');
  assert.equal(weekly.previous.dateTo, '2026-11-29');

  const monthly = resolvePnlComparisonWindows('monthly', ref);
  assert.equal(monthly.current.dateFrom, '2026-12-01');
  assert.equal(monthly.current.dateTo, '2026-12-06');
  assert.equal(monthly.previous.dateFrom, '2026-11-01');
  assert.equal(monthly.previous.dateTo, '2026-11-30');

  const annual = resolvePnlComparisonWindows('annual', ref);
  assert.equal(annual.current.dateFrom, '2026-01-01');
  assert.equal(annual.current.dateTo, '2026-12-06');
  assert.equal(annual.previous.dateFrom, '2025-01-01');
  assert.equal(annual.previous.dateTo, '2025-12-31');

  const custom = resolvePnlComparisonWindows('monthly', ref, '2026-10-10', '2026-10-12');
  assert.equal(custom.isCustom, true);
  assert.equal(custom.previous.dateFrom, '2026-10-07');
  assert.equal(custom.previous.dateTo, '2026-10-09');
});

test('computePeriodDelta uses exact centavo subtraction and avoids Infinity on zero baseline', () => {
  const up = computePeriodDelta(150.3, 100.1);
  assert.equal(up.delta, 50.2);
  assert.equal(up.trend, 'up');
  assert.equal(up.deltaPercent, 50.15);

  const fromZero = computePeriodDelta(250, 0);
  assert.equal(fromZero.delta, 250);
  assert.equal(fromZero.deltaPercent, null);
  assert.equal(fromZero.trend, 'up');

  const flat = computePeriodDelta(10, 10);
  assert.equal(flat.delta, 0);
  assert.equal(flat.deltaPercent, 0);
  assert.equal(flat.trend, 'flat');
});

test('computeMarginPercent and validation helpers handle edge cases safely', () => {
  assert.equal(computeMarginPercent(35, 100), 35);
  assert.equal(computeMarginPercent(50, 0), 0);
  assert.equal(isValidIsoDate('2026-02-28'), true);
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('not-a-date'), false);
  assert.equal(normalizePnlPeriod('7d'), 'weekly');
  assert.equal(normalizePnlPeriod('yearly'), 'annual');
  assert.equal(normalizePnlPeriod('unknown'), 'monthly');
});

test('detectPnlWarnings flags losses, high payout, refund spikes, discrepancies, unusual expenses, and drops', () => {
  const clean = detectPnlWarnings({
    revenue: 1000,
    previousRevenue: 950,
    rewardCost: 400,
    netProfit: 450,
    refunds: 0,
    refundCount: 0,
    cashDiscrepancyCount: 0,
    cashDiscrepancyAbsTotal: 0,
    unusualExpenseCount: 0,
    largestUnusualExpense: 0,
    pendingRewardCount: 0,
    pendingRewardCost: 0,
  });
  assert.equal(clean.length, 0);

  const alerts = detectPnlWarnings({
    revenue: 500,
    previousRevenue: 1000,
    rewardCost: 450,
    netProfit: -200,
    refunds: 80,
    refundCount: 3,
    cashDiscrepancyCount: 1,
    cashDiscrepancyAbsTotal: 150,
    unusualExpenseCount: 1,
    largestUnusualExpense: 2500,
    pendingRewardCount: 2,
    pendingRewardCost: 40,
  });
  const codes = new Set(alerts.map((a) => a.code));
  assert.ok(codes.has('NEGATIVE_NET_PROFIT'));
  assert.ok(codes.has('HIGH_PAYOUT_RATIO'));
  assert.ok(codes.has('HIGH_REFUND_RATE'));
  assert.ok(codes.has('CASH_DISCREPANCY'));
  assert.ok(codes.has('UNUSUAL_EXPENSE'));
  assert.ok(codes.has('REVENUE_DROP'));
  assert.ok(codes.has('UNCLAIMED_REWARDS'));
});
