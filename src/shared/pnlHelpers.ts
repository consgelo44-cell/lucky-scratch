import { roundMoney, subtractMoney, toCentavos } from './financeHelpers.ts';

export type PnlPeriod = 'daily' | 'weekly' | 'monthly' | 'annual';

export interface DateWindow {
  dateFrom: string;
  dateTo: string;
  label: string;
}

export interface PeriodDelta {
  current: number;
  previous: number;
  delta: number;
  deltaPercent: number | null;
  trend: 'up' | 'down' | 'flat';
}

export type PnlWarningSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export type PnlWarningCode =
  | 'NEGATIVE_NET_PROFIT'
  | 'HIGH_PAYOUT_RATIO'
  | 'HIGH_REFUND_RATE'
  | 'CASH_DISCREPANCY'
  | 'UNUSUAL_EXPENSE'
  | 'REVENUE_DROP'
  | 'UNCLAIMED_REWARDS';

export interface PnlWarning {
  code: PnlWarningCode;
  severity: PnlWarningSeverity;
  title: string;
  message: string;
  metricValue?: number;
}

export interface PnlWarningInput {
  revenue: number;
  previousRevenue: number;
  rewardCost: number;
  netProfit: number;
  refunds: number;
  refundCount: number;
  cashDiscrepancyCount: number;
  cashDiscrepancyAbsTotal: number;
  unusualExpenseCount: number;
  largestUnusualExpense: number;
  pendingRewardCount: number;
  pendingRewardCost: number;
}

function formatUtcDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addUtcDays(d: Date, days: number): Date {
  const copy = new Date(d.getTime());
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && formatUtcDate(parsed) === value;
}

export function normalizePnlPeriod(raw?: string | null): PnlPeriod {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'daily' || v === 'day' || v === 'today') return 'daily';
  if (v === 'weekly' || v === 'week' || v === '7d') return 'weekly';
  if (v === 'annual' || v === 'year' || v === 'yearly') return 'annual';
  return 'monthly';
}

/**
 * Resolves inclusive UTC date windows for the selected period and its immediate prior period.
 */
export function resolvePnlComparisonWindows(
  period: PnlPeriod,
  now: Date = new Date(),
  customFrom?: string,
  customTo?: string
): { current: DateWindow; previous: DateWindow; isCustom: boolean } {
  if (customFrom && customTo && isValidIsoDate(customFrom) && isValidIsoDate(customTo) && customFrom <= customTo) {
    const start = new Date(`${customFrom}T00:00:00.000Z`);
    const end = new Date(`${customTo}T00:00:00.000Z`);
    const spanDays = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
    const prevEnd = addUtcDays(start, -1);
    const prevStart = addUtcDays(prevEnd, -(spanDays - 1));
    return {
      isCustom: true,
      current: {
        dateFrom: customFrom,
        dateTo: customTo,
        label: customFrom === customTo ? customFrom : `${customFrom} to ${customTo}`,
      },
      previous: {
        dateFrom: formatUtcDate(prevStart),
        dateTo: formatUtcDate(prevEnd),
        label:
          spanDays === 1
            ? formatUtcDate(prevStart)
            : `Prior ${spanDays}d (${formatUtcDate(prevStart)} to ${formatUtcDate(prevEnd)})`,
      },
    };
  }

  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const todayStr = formatUtcDate(today);

  if (period === 'daily') {
    const yesterday = addUtcDays(today, -1);
    const yStr = formatUtcDate(yesterday);
    return {
      isCustom: false,
      current: { dateFrom: todayStr, dateTo: todayStr, label: `Today (${todayStr})` },
      previous: { dateFrom: yStr, dateTo: yStr, label: `Yesterday (${yStr})` },
    };
  }

  if (period === 'weekly') {
    const start = addUtcDays(today, -6);
    const prevEnd = addUtcDays(start, -1);
    const prevStart = addUtcDays(prevEnd, -6);
    return {
      isCustom: false,
      current: {
        dateFrom: formatUtcDate(start),
        dateTo: todayStr,
        label: `Last 7 Days (${formatUtcDate(start)} – ${todayStr})`,
      },
      previous: {
        dateFrom: formatUtcDate(prevStart),
        dateTo: formatUtcDate(prevEnd),
        label: `Prior 7 Days (${formatUtcDate(prevStart)} – ${formatUtcDate(prevEnd)})`,
      },
    };
  }

  if (period === 'annual') {
    const y = today.getUTCFullYear();
    const curStart = `${y}-01-01`;
    const prevStart = `${y - 1}-01-01`;
    const prevEnd = `${y - 1}-12-31`;
    return {
      isCustom: false,
      current: { dateFrom: curStart, dateTo: todayStr, label: `Year to Date (${y})` },
      previous: { dateFrom: prevStart, dateTo: prevEnd, label: `Full Year ${y - 1}` },
    };
  }

  // monthly (default): current calendar month-to-date vs full prior calendar month
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const curStart = formatUtcDate(new Date(Date.UTC(y, m, 1)));
  const prevStart = formatUtcDate(new Date(Date.UTC(y, m - 1, 1)));
  const prevEnd = formatUtcDate(new Date(Date.UTC(y, m, 0)));
  const monthLabel = `${y}-${String(m + 1).padStart(2, '0')}`;
  const prevMonthDate = new Date(Date.UTC(y, m - 1, 1));
  const prevMonthLabel = `${prevMonthDate.getUTCFullYear()}-${String(prevMonthDate.getUTCMonth() + 1).padStart(2, '0')}`;

  return {
    isCustom: false,
    current: { dateFrom: curStart, dateTo: todayStr, label: `This Month (${monthLabel})` },
    previous: { dateFrom: prevStart, dateTo: prevEnd, label: `Last Month (${prevMonthLabel})` },
  };
}

/**
 * Exact centavo-backed period-over-period delta. Returns `deltaPercent: null` when baseline is 0.
 */
export function computePeriodDelta(current: number, previous: number): PeriodDelta {
  const cur = roundMoney(current);
  const prev = roundMoney(previous);
  const delta = subtractMoney(cur, prev);
  const deltaCentavos = toCentavos(delta);
  const prevCentavos = toCentavos(prev);
  const trend: PeriodDelta['trend'] =
    deltaCentavos > 0 ? 'up' : deltaCentavos < 0 ? 'down' : 'flat';

  if (prevCentavos === 0) {
    return { current: cur, previous: prev, delta, deltaPercent: null, trend };
  }
  const pct = roundMoney((deltaCentavos / Math.abs(prevCentavos)) * 100);
  return { current: cur, previous: prev, delta, deltaPercent: pct, trend };
}

export function computeMarginPercent(amount: number, revenue: number): number {
  const revC = toCentavos(revenue);
  if (revC <= 0) return 0;
  return roundMoney((toCentavos(amount) / revC) * 100);
}

/**
 * Rule-based financial warnings derived purely from actual verified database figures.
 */
export function detectPnlWarnings(input: PnlWarningInput): PnlWarning[] {
  const warnings: PnlWarning[] = [];

  if (toCentavos(input.netProfit) < 0) {
    warnings.push({
      code: 'NEGATIVE_NET_PROFIT',
      severity: 'CRITICAL',
      title: 'Operating loss in selected period',
      message: `Total reward costs and operating expenses exceed revenue by ₱${Math.abs(roundMoney(input.netProfit)).toFixed(2)}.`,
      metricValue: roundMoney(input.netProfit),
    });
  }

  if (toCentavos(input.revenue) > 0) {
    const payoutPct = computeMarginPercent(input.rewardCost, input.revenue);
    if (payoutPct >= 85) {
      warnings.push({
        code: 'HIGH_PAYOUT_RATIO',
        severity: 'CRITICAL',
        title: 'Very high prize payout ratio',
        message: `Reward costs reached ${payoutPct.toFixed(1)}% of completed sales. Review prize odds and unit costs.`,
        metricValue: payoutPct,
      });
    } else if (payoutPct >= 65) {
      warnings.push({
        code: 'HIGH_PAYOUT_RATIO',
        severity: 'WARNING',
        title: 'Elevated prize payout ratio',
        message: `Reward costs are ${payoutPct.toFixed(1)}% of completed sales (above the 65% advisory mark).`,
        metricValue: payoutPct,
      });
    }

    const refundPct = computeMarginPercent(input.refunds, input.revenue);
    if (refundPct >= 10 || input.refundCount >= 3) {
      warnings.push({
        code: 'HIGH_REFUND_RATE',
        severity: refundPct >= 20 ? 'CRITICAL' : 'WARNING',
        title: 'Elevated refund activity',
        message: `${input.refundCount} refund(s) totaling ₱${roundMoney(input.refunds).toFixed(2)} (${refundPct.toFixed(1)}% of sales).`,
        metricValue: refundPct,
      });
    }
  } else if (input.refundCount > 0) {
    warnings.push({
      code: 'HIGH_REFUND_RATE',
      severity: 'WARNING',
      title: 'Refunds recorded without completed sales',
      message: `${input.refundCount} refund(s) totaling ₱${roundMoney(input.refunds).toFixed(2)} occurred in this window.`,
      metricValue: roundMoney(input.refunds),
    });
  }

  if (input.cashDiscrepancyCount > 0 && toCentavos(input.cashDiscrepancyAbsTotal) > 0) {
    warnings.push({
      code: 'CASH_DISCREPANCY',
      severity: input.cashDiscrepancyAbsTotal >= 500 ? 'CRITICAL' : 'WARNING',
      title: 'Cash drawer discrepancies detected',
      message: `${input.cashDiscrepancyCount} closed shift(s) had a combined variance of ₱${roundMoney(input.cashDiscrepancyAbsTotal).toFixed(2)}.`,
      metricValue: roundMoney(input.cashDiscrepancyAbsTotal),
    });
  }

  if (input.unusualExpenseCount > 0) {
    warnings.push({
      code: 'UNUSUAL_EXPENSE',
      severity: 'WARNING',
      title: 'Unusually large operating expense(s)',
      message: `${input.unusualExpenseCount} expense(s) exceeded typical thresholds (largest: ₱${roundMoney(input.largestUnusualExpense).toFixed(2)}).`,
      metricValue: roundMoney(input.largestUnusualExpense),
    });
  }

  if (toCentavos(input.previousRevenue) > 0) {
    const revDelta = computePeriodDelta(input.revenue, input.previousRevenue);
    if (revDelta.deltaPercent !== null && revDelta.deltaPercent <= -30) {
      warnings.push({
        code: 'REVENUE_DROP',
        severity: 'WARNING',
        title: 'Revenue down vs. prior period',
        message: `Completed sales fell ${Math.abs(revDelta.deltaPercent).toFixed(1)}% compared to the prior period (₱${roundMoney(input.previousRevenue).toFixed(2)} → ₱${roundMoney(input.revenue).toFixed(2)}).`,
        metricValue: revDelta.deltaPercent,
      });
    }
  }

  if (input.pendingRewardCount > 0 && toCentavos(input.pendingRewardCost) > 0) {
    warnings.push({
      code: 'UNCLAIMED_REWARDS',
      severity: 'INFO',
      title: 'Pending prize redemptions',
      message: `${input.pendingRewardCount} winning spin(s) awaiting claim (₱${roundMoney(input.pendingRewardCost).toFixed(2)} estimated cost).`,
      metricValue: roundMoney(input.pendingRewardCost),
    });
  }

  return warnings;
}
