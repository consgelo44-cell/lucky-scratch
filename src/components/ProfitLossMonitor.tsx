import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Download,
  Info,
  Minus,
  Printer,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { apiRequest, downloadAuthorizedFile, formatPeso } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type { PeriodDelta, PnlPeriod, PnlWarning } from '../shared/pnlHelpers.ts';

interface PnlSnapshot {
  revenue: number;
  cashRevenue: number;
  gcashRevenue: number;
  otherRevenue: number;
  plays: number;
  refunds: number;
  refundCount: number;
  rewardCost: number;
  releasedRewardCost: number;
  pendingRewardCost: number;
  pendingRewardCount: number;
  grossProfit: number;
  grossMarginPct: number;
  operatingExpenses: number;
  netProfit: number;
  netMarginPct: number;
  payoutRatioPct: number;
  operatingCashFlow: number;
  cashDiscrepancyNet: number;
  cashDiscrepancyAbsTotal: number;
  cashDiscrepancyCount: number;
  capitalInflows: number;
  capitalOutflows: number;
  branchTransfersIn: number;
  branchTransfersOut: number;
}

interface QuickRollup {
  period: PnlPeriod;
  label: string;
  dateFrom: string;
  dateTo: string;
  revenue: number;
  rewardCost: number;
  operatingExpenses: number;
  netProfit: number;
  netMarginPct: number;
  plays: number;
}

interface SeriesPoint {
  bucket: string;
  plays: number;
  revenue: number;
  rewardCost: number;
  operatingExpenses: number;
  grossProfit: number;
  netProfit: number;
}

interface ExpenseCategoryItem {
  category: string;
  amount: number;
  count: number;
  sharePct: number;
}

interface BranchPnlRow {
  branchId: number;
  branchName: string;
  branchCode: string;
  branchStatus: string;
  plays: number;
  revenue: number;
  refunds: number;
  rewardCost: number;
  releasedRewardCost: number;
  pendingRewardCost: number;
  operatingExpenses: number;
  grossProfit: number;
  netProfit: number;
  netMarginPct: number;
  payoutRatioPct: number;
  cashDiscrepancyNet: number;
}

interface UnusualItem {
  kind: 'EXPENSE' | 'REFUND' | 'DISCREPANCY';
  id: number;
  branchId: number;
  branchName: string;
  referenceNo: string;
  description: string;
  amount: number;
  reasonFlag: string;
  createdAt: string;
}

interface PnlReportPayload {
  period: PnlPeriod;
  isCustom: boolean;
  window: { dateFrom: string; dateTo: string; label: string };
  previousWindow: { dateFrom: string; dateTo: string; label: string };
  totalCosts: number;
  current: PnlSnapshot;
  previous: PnlSnapshot;
  comparison: {
    revenue: PeriodDelta;
    rewardCost: PeriodDelta;
    operatingExpenses: PeriodDelta;
    grossProfit: PeriodDelta;
    netProfit: PeriodDelta;
    plays: PeriodDelta;
    refunds: PeriodDelta;
  };
  quickRollups: QuickRollup[];
  series: SeriesPoint[];
  expenseByCategory: ExpenseCategoryItem[];
  branchBreakdown: BranchPnlRow[];
  warnings: PnlWarning[];
  unusualTransactions: UnusualItem[];
  accountingNote: string;
}

interface ProfitLossMonitorProps {
  selectedBranchId: number | null;
  onError: (msg: string) => void;
}

const PERIOD_OPTIONS: ReadonlyArray<{ id: PnlPeriod; label: string }> = [
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly (7d)' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'annual', label: 'Annual (YTD)' },
];

function DeltaCell({
  delta,
  invertGood = false,
  isCount = false,
}: {
  delta: PeriodDelta;
  invertGood?: boolean;
  isCount?: boolean;
}) {
  const isPositive = delta.delta > 0;
  const isNegative = delta.delta < 0;
  const isGood = invertGood ? isNegative : isPositive;
  const isBad = invertGood ? isPositive : isNegative;

  const colorClass = isGood
    ? 'text-emerald-700'
    : isBad
      ? 'text-red-700'
      : 'text-slate-500';

  const Icon = isPositive ? ArrowUpRight : isNegative ? ArrowDownRight : Minus;
  const formattedDelta = isCount
    ? `${isPositive ? '+' : ''}${delta.delta.toLocaleString()}`
    : `${isPositive ? '+' : ''}${formatPeso(delta.delta)}`;

  return (
    <span className={`inline-flex items-center justify-end gap-1 font-mono tabular-nums text-xs font-medium ${colorClass}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{formattedDelta}</span>
      {delta.deltaPercent !== null && (
        <span className="text-[11px] opacity-80">
          ({delta.deltaPercent > 0 ? '+' : ''}
          {delta.deltaPercent.toFixed(1)}%)
        </span>
      )}
    </span>
  );
}

export function ProfitLossMonitor({ selectedBranchId, onError }: ProfitLossMonitorProps) {
  const [period, setPeriod] = useState<PnlPeriod>('monthly');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [appliedCustom, setAppliedCustom] = useState<{ from: string; to: string } | null>(null);
  const [report, setReport] = useState<PnlReportPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const buildQuery = useCallback(() => {
    const params = new URLSearchParams();
    params.set('period', period);
    if (selectedBranchId) params.set('branchId', String(selectedBranchId));
    if (appliedCustom?.from && appliedCustom?.to) {
      params.set('dateFrom', appliedCustom.from);
      params.set('dateTo', appliedCustom.to);
    }
    return params.toString();
  }, [period, selectedBranchId, appliedCustom]);

  const loadPnl = useCallback(async () => {
    setLoading(true);
    try {
      const qs = buildQuery();
      const res = await apiRequest<{ pnl: PnlReportPayload }>(`/api/finance/pnl?${qs}`);
      setReport(res.pnl);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load Profit & Loss monitor.');
    } finally {
      setLoading(false);
    }
  }, [buildQuery, onError]);

  useEffect(() => {
    void loadPnl();
  }, [loadPnl]);

  useLiveSync(['finance', 'play', 'inventory', 'system'], () => {
    void loadPnl();
  });

  function handleSelectPeriod(next: PnlPeriod) {
    setPeriod(next);
    setAppliedCustom(null);
    setDateFrom('');
    setDateTo('');
  }

  function handleApplyCustomRange(e: React.FormEvent) {
    e.preventDefault();
    if (!dateFrom || !dateTo) {
      onError('Select both start and end dates for a custom P&L window.');
      return;
    }
    if (dateFrom > dateTo) {
      onError('Start date must be on or before the end date.');
      return;
    }
    setAppliedCustom({ from: dateFrom, to: dateTo });
  }

  async function handleExportCsv() {
    setExporting(true);
    try {
      const qs = buildQuery();
      const labelDate = report
        ? `${report.window.dateFrom}_to_${report.window.dateTo}`
        : new Date().toISOString().slice(0, 10);
      await downloadAuthorizedFile(
        `/api/finance/pnl/export.csv?${qs}`,
        `roletang_swerte_pnl_${period}_${labelDate}.csv`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to export P&L CSV.');
    } finally {
      setExporting(false);
    }
  }

  if (loading && !report) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
        Calculating live Profit &amp; Loss statement from database records...
      </div>
    );
  }

  if (!report) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
        <p className="text-sm text-slate-600">Unable to display Profit &amp; Loss data right now.</p>
        <button
          type="button"
          onClick={() => void loadPnl()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  const maxSeriesValue = report.series.reduce(
    (max, pt) => Math.max(max, pt.revenue, pt.rewardCost + pt.operatingExpenses),
    1
  );

  return (
    <div className="space-y-6">
      {/* Live 4-Period Headline Rollups (Daily / Weekly / Monthly / Annual) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {report.quickRollups.map((item) => {
          const isActive = !report.isCustom && report.period === item.period;
          return (
            <button
              key={item.period}
              type="button"
              onClick={() => handleSelectPeriod(item.period)}
              className={`text-left rounded-xl p-4 border transition-colors ${
                isActive
                  ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                  : 'bg-white text-slate-900 border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs">
                <span className={isActive ? 'text-slate-300 font-medium' : 'text-slate-500 font-medium'}>
                  {item.label}
                </span>
                <span className={`font-mono tabular-nums ${isActive ? 'text-slate-400' : 'text-slate-400'}`}>
                  {item.plays.toLocaleString()} plays
                </span>
              </div>
              <div className="mt-2 font-mono tabular-nums text-xl font-bold">
                {formatPeso(item.revenue)}
              </div>
              <div className="mt-1.5 flex items-center justify-between text-xs">
                <span className={isActive ? 'text-slate-300' : 'text-slate-600'}>Net profit</span>
                <span
                  className={`font-mono tabular-nums font-semibold ${
                    item.netProfit >= 0
                      ? isActive
                        ? 'text-emerald-300'
                        : 'text-emerald-700'
                      : isActive
                        ? 'text-rose-300'
                        : 'text-red-700'
                  }`}
                >
                  {formatPeso(item.netProfit)}
                  {item.revenue > 0 ? ` (${item.netMarginPct.toFixed(1)}%)` : ''}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Controls Bar: Period Switcher + Custom Date Window + Export / Print */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
            {PERIOD_OPTIONS.map((opt) => {
              const active = !report.isCustom && period === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleSelectPeriod(opt.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-slate-500">
            Showing <strong className="text-slate-800">{report.window.label}</strong> vs.{' '}
            <span>{report.previousWindow.label}</span>
          </p>
        </div>

        <form onSubmit={handleApplyCustomRange} className="flex flex-wrap items-end gap-2">
          <div>
            <label htmlFor="pnl-from" className="block text-[11px] font-medium text-slate-600 mb-1">
              From
            </label>
            <input
              id="pnl-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono"
            />
          </div>
          <div>
            <label htmlFor="pnl-to" className="block text-[11px] font-medium text-slate-600 mb-1">
              To
            </label>
            <input
              id="pnl-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono"
            />
          </div>
          <button
            type="submit"
            className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
          >
            Apply
          </button>
          {appliedCustom && (
            <button
              type="button"
              onClick={() => handleSelectPeriod(period)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-slate-50"
            >
              Reset
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadPnl()}
            disabled={loading}
            aria-label="Refresh P&L"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exporting ? 'Exporting...' : 'Export CSV'}</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 print:hidden"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print</span>
          </button>
        </form>
      </div>

      {/* Automated Financial Warnings & Discrepancy Alerts */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-sm font-semibold text-slate-900">
            Automated Financial Health &amp; Anomaly Checks
          </h2>
          <span className="text-xs text-slate-500">
            {report.warnings.length === 0
              ? 'All clear'
              : `${report.warnings.length} alert${report.warnings.length === 1 ? '' : 's'}`}
          </span>
        </div>

        {report.warnings.length === 0 ? (
          <div className="flex items-center gap-2.5 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>
              No operating losses, cash drawer discrepancies, elevated refund spikes, or unusual expenses detected in this period.
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {report.warnings.map((w) => {
              const isCrit = w.severity === 'CRITICAL';
              const isWarn = w.severity === 'WARNING';
              const boxClass = isCrit
                ? 'bg-red-50 border-red-200 text-red-900'
                : isWarn
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-slate-50 border-slate-200 text-slate-800';
              const Icon = isCrit ? ShieldAlert : isWarn ? AlertTriangle : Info;
              return (
                <div key={w.code} className={`p-3 rounded-lg border flex items-start gap-2.5 text-xs ${boxClass}`}>
                  <Icon className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">{w.title}</div>
                    <p className="mt-0.5 opacity-90">{w.message}</p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Comparative P&L Statement + Expense Category Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Profit &amp; Loss Statement (Period Comparison)
              </h2>
              <p className="text-xs text-slate-500">
                Computed automatically from completed payments, valid rewards, and operating expenses.
              </p>
            </div>
            <span className="text-xs font-mono text-slate-500">
              Payout Ratio: <strong className="text-slate-900">{report.current.payoutRatioPct.toFixed(1)}%</strong>
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                  <th className="py-2.5 px-5">Line Item</th>
                  <th className="py-2.5 px-4 text-right">Current</th>
                  <th className="py-2.5 px-4 text-right">Previous</th>
                  <th className="py-2.5 px-5 text-right">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-2.5 px-5 font-medium text-slate-900">
                    Completed Sales Revenue
                    <div className="text-[11px] font-normal text-slate-500">
                      Cash {formatPeso(report.current.cashRevenue)} · GCash {formatPeso(report.current.gcashRevenue)}
                      {report.current.otherRevenue > 0 ? ` · Other ${formatPeso(report.current.otherRevenue)}` : ''}
                    </div>
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {formatPeso(report.current.revenue)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                    {formatPeso(report.previous.revenue)}
                  </td>
                  <td className="py-2.5 px-5 text-right">
                    <DeltaCell delta={report.comparison.revenue} />
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-5 text-xs text-slate-600">Completed Paid Spins</td>
                  <td className="py-2 px-4 text-right font-mono tabular-nums text-xs text-slate-800">
                    {report.current.plays.toLocaleString()}
                  </td>
                  <td className="py-2 px-4 text-right font-mono tabular-nums text-xs text-slate-500">
                    {report.previous.plays.toLocaleString()}
                  </td>
                  <td className="py-2 px-5 text-right">
                    <DeltaCell delta={report.comparison.plays} isCount />
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-5 text-slate-700">
                    Less: Reward Costs (COGS)
                    <div className="text-[11px] text-slate-500">
                      Released {formatPeso(report.current.releasedRewardCost)} · Pending {formatPeso(report.current.pendingRewardCost)}
                    </div>
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-red-700">
                    -{formatPeso(report.current.rewardCost)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                    -{formatPeso(report.previous.rewardCost)}
                  </td>
                  <td className="py-2.5 px-5 text-right">
                    <DeltaCell delta={report.comparison.rewardCost} invertGood />
                  </td>
                </tr>
                <tr className="bg-slate-50/60">
                  <td className="py-2.5 px-5 font-semibold text-slate-900">
                    Gross Profit
                    <span className="ml-2 text-xs font-normal text-slate-500">
                      ({report.current.grossMarginPct.toFixed(1)}% margin)
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {formatPeso(report.current.grossProfit)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                    {formatPeso(report.previous.grossProfit)}
                  </td>
                  <td className="py-2.5 px-5 text-right">
                    <DeltaCell delta={report.comparison.grossProfit} />
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-5 text-slate-700">Less: Operating Expenses</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-red-700">
                    -{formatPeso(report.current.operatingExpenses)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                    -{formatPeso(report.previous.operatingExpenses)}
                  </td>
                  <td className="py-2.5 px-5 text-right">
                    <DeltaCell delta={report.comparison.operatingExpenses} invertGood />
                  </td>
                </tr>
                <tr className="bg-slate-900/5 border-t-2 border-slate-200">
                  <td className="py-3 px-5 font-bold text-slate-900">
                    Net Operating Profit
                    <span className="ml-2 text-xs font-medium text-slate-600">
                      ({report.current.netMarginPct.toFixed(1)}% margin)
                    </span>
                  </td>
                  <td
                    className={`py-3 px-4 text-right font-mono tabular-nums text-base font-bold ${
                      report.current.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {formatPeso(report.current.netProfit)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                    {formatPeso(report.previous.netProfit)}
                  </td>
                  <td className="py-3 px-5 text-right">
                    <DeltaCell delta={report.comparison.netProfit} />
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-5 text-xs text-slate-600">
                    Operating Cash Flow (Sales − Refunds − Expenses)
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs font-semibold text-teal-800">
                    {formatPeso(report.current.operatingCashFlow)}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs text-slate-500">
                    {formatPeso(report.previous.operatingCashFlow)}
                  </td>
                  <td className="py-2.5 px-5 text-right text-[11px] text-slate-400">Cash basis</td>
                </tr>
                <tr>
                  <td className="py-2 px-5 text-xs text-slate-600">
                    Refunds Issued ({report.current.refundCount})
                  </td>
                  <td className="py-2 px-4 text-right font-mono tabular-nums text-xs text-amber-700">
                    {formatPeso(report.current.refunds)}
                  </td>
                  <td className="py-2 px-4 text-right font-mono tabular-nums text-xs text-slate-500">
                    {formatPeso(report.previous.refunds)}
                  </td>
                  <td className="py-2 px-5 text-right">
                    <DeltaCell delta={report.comparison.refunds} invertGood />
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-5 text-xs text-slate-500">
                    Non-Operating: Capital Movements (In / Out · Not Revenue)
                  </td>
                  <td colSpan={3} className="py-2 px-5 text-right font-mono tabular-nums text-xs text-slate-600">
                    +{formatPeso(report.current.capitalInflows)} / -{formatPeso(report.current.capitalOutflows)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-5 text-xs text-slate-500">
                    Non-Operating: Branch Transfers (In / Out · Not Revenue)
                  </td>
                  <td colSpan={3} className="py-2 px-5 text-right font-mono tabular-nums text-xs text-slate-600">
                    +{formatPeso(report.current.branchTransfersIn)} / -{formatPeso(report.current.branchTransfersOut)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="px-5 py-3 bg-slate-50 border-t border-slate-100 text-[11px] text-slate-500">
            {report.accountingNote}
          </div>
        </section>

        {/* Operating Expense Breakdown */}
        <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Expenses by Category
            </h2>
            <p className="text-xs text-slate-500">
              Total:{' '}
              <strong className="font-mono tabular-nums text-slate-900">
                {formatPeso(report.current.operatingExpenses)}
              </strong>
            </p>
          </div>
          {report.expenseByCategory.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              No operating expenses logged in this period.
            </p>
          ) : (
            <div className="space-y-3">
              {report.expenseByCategory.map((cat) => (
                <div key={cat.category} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-800 truncate pr-2">
                      {cat.category}{' '}
                      <span className="text-slate-400 font-normal">({cat.count})</span>
                    </span>
                    <span className="font-mono tabular-nums text-slate-900 shrink-0">
                      {formatPeso(cat.amount)}{' '}
                      <span className="text-slate-400">({cat.sharePct.toFixed(0)}%)</span>
                    </span>
                  </div>
                  <svg viewBox="0 0 100 4" preserveAspectRatio="none" className="w-full h-2 rounded bg-slate-100" aria-hidden="true">
                    <rect
                      x={0}
                      y={0}
                      width={Math.min(100, Math.max(1, cat.sharePct))}
                      height={4}
                      className="fill-rose-500"
                    />
                  </svg>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Period Trend Chart (SVG grouped bars) */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Revenue vs. Total Costs Trend
            </h2>
            <p className="text-xs text-slate-500">
              {!report.isCustom && report.period === 'annual'
                ? 'Monthly buckets for year to date'
                : !report.isCustom && report.period === 'daily'
                  ? 'Trailing 14 days for daily context'
                  : 'Daily buckets for selected window'}
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-teal-600 inline-block" aria-hidden="true" />
              Revenue
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" aria-hidden="true" />
              Reward Cost
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block" aria-hidden="true" />
              Expenses
            </span>
          </div>
        </div>

        {report.series.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
            No completed revenue or expense records in this date window yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <div className="min-w-[520px]">
              <svg
                viewBox={`0 0 ${Math.max(report.series.length * 44, 300)} 150`}
                className="w-full h-44"
                role="img"
                aria-label="Grouped bar chart comparing revenue against reward cost and operating expenses"
              >
                <line x1={0} y1={120} x2={Math.max(report.series.length * 44, 300)} y2={120} className="stroke-slate-200" strokeWidth={1} />
                {report.series.map((pt, idx) => {
                  const x = idx * 44 + 8;
                  const revH = (pt.revenue / maxSeriesValue) * 108;
                  const rewardH = (pt.rewardCost / maxSeriesValue) * 108;
                  const expH = (pt.operatingExpenses / maxSeriesValue) * 108;
                  const shortLabel = pt.bucket.length === 10 ? pt.bucket.slice(5) : pt.bucket;
                  return (
                    <g key={pt.bucket}>
                      <rect x={x} y={120 - revH} width={12} height={Math.max(revH, 0)} rx={1.5} className="fill-teal-600">
                        <title>{`${pt.bucket} · Revenue: ${formatPeso(pt.revenue)} · Net: ${formatPeso(pt.netProfit)}`}</title>
                      </rect>
                      <rect x={x + 14} y={120 - rewardH} width={12} height={Math.max(rewardH, 0)} rx={1.5} className="fill-amber-500">
                        <title>{`${pt.bucket} · Reward Cost: ${formatPeso(pt.rewardCost)}`}</title>
                      </rect>
                      <rect x={x + 14} y={120 - rewardH - expH} width={12} height={Math.max(expH, 0)} rx={1.5} className="fill-rose-500">
                        <title>{`${pt.bucket} · Expenses: ${formatPeso(pt.operatingExpenses)}`}</title>
                      </rect>
                      <text x={x + 13} y={136} textAnchor="middle" className="fill-slate-500 text-[9px] font-mono">
                        {shortLabel}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
        )}
      </section>

      {/* Branch-Level P&L Breakdown */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Branch Profit &amp; Loss Breakdown ({report.branchBreakdown.length})
          </h2>
          <p className="text-xs text-slate-500">
            Ranked by net operating profit for {report.window.label}.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                <th className="py-2.5 px-4">Branch</th>
                <th className="py-2.5 px-3 text-right">Plays</th>
                <th className="py-2.5 px-3 text-right">Revenue</th>
                <th className="py-2.5 px-3 text-right">Reward Cost</th>
                <th className="py-2.5 px-3 text-right">Expenses</th>
                <th className="py-2.5 px-3 text-right">Gross Profit</th>
                <th className="py-2.5 px-3 text-right">Net Profit</th>
                <th className="py-2.5 px-3 text-right">Margin</th>
                <th className="py-2.5 px-4 text-right">Cash Variance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report.branchBreakdown.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 px-4 text-center text-xs text-slate-500">
                    No branches available for your account scope.
                  </td>
                </tr>
              ) : (
                report.branchBreakdown.map((b) => (
                  <tr key={b.branchId}>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900">{b.branchName}</div>
                      <div className="text-[11px] font-mono text-slate-400">{b.branchCode}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-xs text-slate-700">
                      {b.plays.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatPeso(b.revenue)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {formatPeso(b.rewardCost)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {formatPeso(b.operatingExpenses)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">
                      {formatPeso(b.grossProfit)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                        b.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {formatPeso(b.netProfit)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-xs text-slate-600">
                      {b.revenue > 0 ? `${b.netMarginPct.toFixed(1)}%` : '—'}
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono tabular-nums text-xs ${
                        Math.abs(b.cashDiscrepancyNet) >= 0.01 ? 'text-red-700 font-semibold' : 'text-slate-400'
                      }`}
                    >
                      {Math.abs(b.cashDiscrepancyNet) >= 0.01 ? formatPeso(b.cashDiscrepancyNet) : '₱0.00'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Flagged Unusual Transactions, Refunds & Cash Discrepancies */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Flagged Transactions &amp; Cash Discrepancies ({report.unusualTransactions.length})
          </h2>
          <p className="text-xs text-slate-500">
            High-value expenses (≥ ₱2,000 or &gt; 3× branch average), refunds, and closed drawer variances.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                <th className="py-2.5 px-4">Type</th>
                <th className="py-2.5 px-4">Branch</th>
                <th className="py-2.5 px-4">Reference</th>
                <th className="py-2.5 px-4">Description</th>
                <th className="py-2.5 px-4">Flag Reason</th>
                <th className="py-2.5 px-4 text-right">Amount</th>
                <th className="py-2.5 px-4">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report.unusualTransactions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 px-4 text-center text-xs text-slate-500">
                    No flagged expenses, refunds, or cash discrepancies in this period.
                  </td>
                </tr>
              ) : (
                report.unusualTransactions.map((item) => (
                  <tr key={`${item.kind}-${item.id}`}>
                    <td className="py-2.5 px-4 text-xs font-semibold text-slate-700">
                      {item.kind === 'DISCREPANCY'
                        ? 'Drawer Variance'
                        : item.kind === 'REFUND'
                          ? 'Refund'
                          : 'Large Expense'}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-700">{item.branchName}</td>
                    <td className="py-2.5 px-4 text-xs font-mono text-slate-600">{item.referenceNo}</td>
                    <td className="py-2.5 px-4 text-xs text-slate-900">{item.description}</td>
                    <td className="py-2.5 px-4 text-xs text-amber-800">{item.reasonFlag}</td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-xs ${
                        item.kind === 'DISCREPANCY' && item.amount > 0 ? 'text-amber-700' : 'text-red-700'
                      }`}
                    >
                      {formatPeso(item.amount)}
                    </td>
                    <td className="py-2.5 px-4 text-xs font-mono text-slate-500">
                      {item.createdAt.slice(0, 10)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
