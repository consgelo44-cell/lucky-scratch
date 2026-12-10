import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { apiRequest, formatPeso } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type {
  AuthUser,
  CapitalProtectionReport,
  CostIntelligenceReport,
} from '../shared/types.ts';

interface CapitalProtectionPanelProps {
  user: AuthUser;
  selectedBranchId: number | null;
  onFeedback: (message: string) => void;
  onError: (message: string) => void;
  onRefreshGlobal: () => void;
}

type RangeKey = 'today' | '7d' | '30d' | 'all';

const PERIOD_OPTIONS: ReadonlyArray<{ id: RangeKey; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7 Days' },
  { id: '30d', label: '30 Days' },
  { id: 'all', label: 'All Time' },
];

export function CapitalProtectionPanel({
  user,
  selectedBranchId,
  onFeedback,
  onError,
  onRefreshGlobal,
}: CapitalProtectionPanelProps) {
  const [range, setRange] = useState<RangeKey>('all');
  const [report, setReport] = useState<CapitalProtectionReport | null>(null);
  const [costIntel, setCostIntel] = useState<CostIntelligenceReport | null>(null);
  const [loading, setLoading] = useState(true);

  const [targetRoicInput, setTargetRoicInput] = useState<number>(40);
  const [operatingReserveInput, setOperatingReserveInput] = useState<number>(500);
  const [emergencyReserveInput, setEmergencyReserveInput] = useState<number>(500);
  const [savingPolicy, setSavingPolicy] = useState(false);

  async function loadProtectionData(silent = false) {
    if (!silent) setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (selectedBranchId) qs.set('branchId', String(selectedBranchId));
      qs.set('range', range);
      const query = `?${qs.toString()}`;

      const [capRes, costRes] = await Promise.all([
        apiRequest<{ capitalProtection: CapitalProtectionReport }>(
          `/api/finance/capital-protection${query}`
        ),
        apiRequest<{ costIntelligence: CostIntelligenceReport }>(
          `/api/finance/cost-intelligence${query}`
        ),
      ]);
      setReport(capRes.capitalProtection);
      setCostIntel(costRes.costIntelligence);
      setTargetRoicInput(capRes.capitalProtection.targetRoicPercent);
      setOperatingReserveInput(capRes.capitalProtection.operatingReserve);
      setEmergencyReserveInput(capRes.capitalProtection.emergencyReserve);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load capital protection report.');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    void loadProtectionData();
  }, [selectedBranchId, range]);

  useLiveSync(['finance', 'play', 'games', 'inventory', 'system'], () => {
    void loadProtectionData(true);
  });

  async function handleSaveReserves(e: React.FormEvent) {
    e.preventDefault();
    setSavingPolicy(true);
    try {
      await apiRequest('/api/finance/capital-reserves', {
        method: 'PUT',
        body: {
          targetRoicPercent: targetRoicInput,
          operatingReserve: operatingReserveInput,
          emergencyReserve: emergencyReserveInput,
          reportingPeriod: range === 'all' ? 'all' : range,
        },
      });
      onFeedback('Capital reserve floors and ROIC policy updated.');
      await loadProtectionData(true);
      onRefreshGlobal();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to update reserve policy.');
    } finally {
      setSavingPolicy(false);
    }
  }

  if (loading && !report) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-28 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl animate-pulse"
            />
          ))}
        </div>
      </div>
    );
  }

  if (!report || !costIntel) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center text-sm text-slate-500">
        Capital protection metrics are not available yet.
      </div>
    );
  }

  const riskLabel = !report.canActivateNewBatch
    ? 'Unsafe · Batch Activation Blocked'
    : report.riskStatus === 'HEALTHY'
      ? 'Safe · Capital Protected'
      : report.riskStatus === 'CRITICAL'
        ? 'Liquidity Safe · ROIC Below Target'
        : 'Caution · Margin Watch';

  return (
    <div className="space-y-6">
      {/* Scope & Solvency Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
        <div className="flex items-center gap-3">
          {!report.canActivateNewBatch ? (
            <ShieldAlert className="w-5 h-5 text-red-600 shrink-0" />
          ) : report.riskStatus === 'CRITICAL' || report.riskStatus === 'WATCH' ? (
            <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0" />
          ) : (
            <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
          )}
          <div>
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
              <span>{riskLabel}</span>
              <span aria-hidden="true" className="text-slate-300">
                ·
              </span>
              <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                Period: {report.periodLabel}
              </span>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {report.canActivateNewBatch
                ? 'Active capital reserves and liquidity pass batch activation safety gates.'
                : `Batch activation blocked: ${report.activationBlockReasons.join(' ')}`}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {PERIOD_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setRange(opt.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                range === opt.id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Explicit Separation: ROIC (%) vs Net Profit Margin (%) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Actual ROIC vs {report.targetRoicPercent.toFixed(0)}% Target
          </div>
          <div
            className={`font-mono tabular-nums text-2xl font-bold mt-1.5 ${
              report.meetsRoicTarget
                ? 'text-emerald-700 dark:text-emerald-400'
                : report.actualRoicPercent >= 0
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-red-700 dark:text-red-400'
            }`}
          >
            {report.actualRoicPercent.toFixed(2)}%
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            Formula: Net Profit / Invested Capital ({formatPeso(report.totalInvestedCapital)})
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Net Profit Margin (%)
          </div>
          <div
            className={`font-mono tabular-nums text-2xl font-bold mt-1.5 ${
              report.actualMarginPercent >= 0
                ? 'text-slate-900 dark:text-white'
                : 'text-red-700 dark:text-red-400'
            }`}
          >
            {report.actualMarginPercent.toFixed(2)}%
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            Formula: Net Profit / Net Sales ({formatPeso(report.netRevenue)}) · Distinct from ROIC
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Free Working Capital
          </div>
          <div
            className={`font-mono tabular-nums text-2xl font-bold mt-1.5 ${
              report.freeWorkingCapital >= 0
                ? 'text-teal-700 dark:text-teal-400'
                : 'text-red-700 dark:text-red-400'
            }`}
          >
            {formatPeso(report.freeWorkingCapital)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            Cash after Reserves ({formatPeso(report.operatingReserve + report.emergencyReserve)}) &amp; Claims
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Period Net Profit
          </div>
          <div
            className={`font-mono tabular-nums text-2xl font-bold mt-1.5 ${
              report.netProfit >= 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-700 dark:text-red-400'
            }`}
          >
            {formatPeso(report.netProfit)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            Rewards {formatPeso(report.rewardCost)} · OpEx {formatPeso(report.operatingExpenses)}
          </div>
        </div>
      </div>

      {/* Capital Balance Sheet & Cost Intelligence Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="border-b border-slate-100 dark:border-slate-800 pb-3">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Capital Structure &amp; Protected Reserves
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Tracks invested capital sources separately from cash liquidity, prize inventory assets, and reward commitments.
            </p>
          </div>

          <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            <div className="py-2 flex items-center justify-between gap-2">
              <dt className="text-slate-600 dark:text-slate-400">Starting Capital</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                {formatPeso(report.startingCapital)}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <dt className="text-slate-600 dark:text-slate-400">Additional Investments</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                {formatPeso(report.additionalInvestments)}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <dt className="text-slate-600 dark:text-slate-400">Loan Proceeds</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                {formatPeso(report.loanProceeds)}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-2 font-semibold">
              <dt className="text-slate-900 dark:text-white">Total Invested Capital (ROIC Denominator)</dt>
              <dd className="font-mono tabular-nums text-slate-900 dark:text-white">
                {formatPeso(report.totalInvestedCapital)}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <dt className="text-slate-600 dark:text-slate-400">Owner Withdrawals</dt>
              <dd className="font-mono tabular-nums text-red-700 dark:text-red-400">
                -{formatPeso(report.ownerWithdrawals)}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <dt className="text-slate-600 dark:text-slate-400">Cash Balance</dt>
              <dd className="font-mono tabular-nums font-semibold text-teal-700 dark:text-teal-400">
                {formatPeso(report.cashBalance)}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <dt className="text-slate-600 dark:text-slate-400">Inventory Assets (Valued at Unit Cost)</dt>
              <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                {formatPeso(report.inventoryAssets)}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <dt className="text-slate-600 dark:text-slate-400">Liabilities</dt>
              <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {formatPeso(report.liabilities)}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <dt className="text-slate-600 dark:text-slate-400">Operating Reserve Floor</dt>
              <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                -{formatPeso(report.operatingReserve)}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <dt className="text-slate-600 dark:text-slate-400">Emergency Reserve Floor</dt>
              <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                -{formatPeso(report.emergencyReserve)}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-2">
              <dt className="text-slate-600 dark:text-slate-400">Pending Reward Commitments</dt>
              <dd className="font-mono tabular-nums text-amber-700 dark:text-amber-400">
                -{formatPeso(report.rewardCommitments)}
              </dd>
            </div>
            <div className="py-2.5 flex items-center justify-between gap-2 font-semibold">
              <dt className="text-slate-900 dark:text-white">Free Working Capital</dt>
              <dd
                className={`font-mono tabular-nums ${
                  report.freeWorkingCapital >= 0
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-red-700 dark:text-red-400'
                }`}
              >
                {formatPeso(report.freeWorkingCapital)}
              </dd>
            </div>
          </dl>
        </section>

        <section className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="border-b border-slate-100 dark:border-slate-800 pb-3">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Cost Intelligence &amp; OpEx Allocation
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Allocates shared costs evenly across {costIntel.activeBranchCount} active store
              {costIntel.activeBranchCount === 1 ? '' : 's'} with zero wholesale double-counting.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700">
              <div className="text-slate-500 dark:text-slate-400">One-Time Costs</div>
              <div className="font-mono tabular-nums font-bold text-slate-900 dark:text-white mt-1">
                {formatPeso(costIntel.byClassification.ONE_TIME)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700">
              <div className="text-slate-500 dark:text-slate-400">Recurring Fixed</div>
              <div className="font-mono tabular-nums font-bold text-slate-900 dark:text-white mt-1">
                {formatPeso(costIntel.byClassification.RECURRING)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700">
              <div className="text-slate-500 dark:text-slate-400">Variable OpEx</div>
              <div className="font-mono tabular-nums font-bold text-slate-900 dark:text-white mt-1">
                {formatPeso(costIntel.byClassification.VARIABLE)}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 pt-1">
            <span>
              Branch Direct:{' '}
              <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                {formatPeso(costIntel.branchDirectOpexTotal)}
              </strong>
            </span>
            <span>
              Shared Allocated:{' '}
              <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                {formatPeso(costIntel.sharedOpexAllocatedTotal)}
              </strong>{' '}
              (of {formatPeso(costIntel.sharedOpexRawTotal)} raw)
            </span>
          </div>

          <div className="overflow-x-auto max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300">
                  <th className="py-2 px-3">Category</th>
                  <th className="py-2 px-3 text-right">One-Time</th>
                  <th className="py-2 px-3 text-right">Recurring</th>
                  <th className="py-2 px-3 text-right">Variable</th>
                  <th className="py-2 px-3 text-right">Allocated Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {costIntel.byCategory.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-5 text-center text-slate-500">
                      No operating expenses recorded in this period.
                    </td>
                  </tr>
                ) : (
                  costIntel.byCategory.map((cat) => (
                    <tr key={cat.category}>
                      <td className="py-2 px-3 font-medium text-slate-800 dark:text-slate-200">
                        {cat.category}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {formatPeso(cat.oneTime)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {formatPeso(cat.recurring)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {formatPeso(cat.variable)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                        {formatPeso(cat.total)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-start gap-2 p-3 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-200">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700 dark:text-emerald-400" />
            <span>{costIntel.wholesaleDoubleCountCheck.message}</span>
          </div>
        </section>
      </div>

      {/* Capital Protection Alerts + Owner Reserve Policy */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section
          className={`${
            user.role === 'OWNER' ? 'lg:col-span-7' : 'lg:col-span-12'
          } bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3`}
        >
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Capital Protection Alerts ({report.alerts.length})
          </h2>
          {report.alerts.length === 0 ? (
            <div className="p-4 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
              <span>All reserve coverage, liquidity, and target ROIC guardrails are satisfied.</span>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {report.alerts.map((al) => (
                <div key={al.code} className="py-3 first:pt-1 last:pb-1 flex items-start gap-3">
                  <span
                    className={`text-xs font-semibold shrink-0 ${
                      al.severity === 'CRITICAL'
                        ? 'text-red-700 dark:text-red-400'
                        : al.severity === 'WARNING'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-teal-700 dark:text-teal-400'
                    }`}
                  >
                    {al.severity}
                  </span>
                  <div className="text-xs">
                    <div className="font-semibold text-slate-900 dark:text-white">{al.title}</div>
                    <p className="text-slate-600 dark:text-slate-400 mt-0.5">{al.message}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {user.role === 'OWNER' && (
          <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Reserve Floors &amp; ROIC Policy
              </h2>
            </div>
            <form onSubmit={handleSaveReserves} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label
                    htmlFor="cp-target-roic"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Target ROIC (%)
                  </label>
                  <input
                    id="cp-target-roic"
                    type="number"
                    min={5}
                    max={150}
                    step="0.5"
                    required
                    value={targetRoicInput}
                    onChange={(e) => setTargetRoicInput(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 rounded-lg text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cp-op-res"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Operating Reserve (₱)
                  </label>
                  <input
                    id="cp-op-res"
                    type="number"
                    min={0}
                    step="50"
                    required
                    value={operatingReserveInput}
                    onChange={(e) => setOperatingReserveInput(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 rounded-lg text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cp-em-res"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Emergency Reserve (₱)
                  </label>
                  <input
                    id="cp-em-res"
                    type="number"
                    min={0}
                    step="50"
                    required
                    value={emergencyReserveInput}
                    onChange={(e) => setEmergencyReserveInput(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 rounded-lg text-sm font-mono tabular-nums"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={savingPolicy}
                className="w-full py-2 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold disabled:opacity-50"
              >
                {savingPolicy ? 'Saving Policy...' : 'Update Reserve & ROIC Policy'}
              </button>
            </form>
          </section>
        )}
      </div>

      {/* All 9 Stress Simulations */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
            9-Scenario Capital Stress Simulations
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Tests whether invested capital and reserve floors survive low sales, heavy claims, refunds, expenses, payment fees, and stockouts.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 font-medium">
                <th className="py-2.5 px-4">Scenario</th>
                <th className="py-2.5 px-3 text-right">Gross Sales</th>
                <th className="py-2.5 px-3 text-right">Reward Cost</th>
                <th className="py-2.5 px-3 text-right">OpEx + Fees</th>
                <th className="py-2.5 px-3 text-right">Net Profit</th>
                <th className="py-2.5 px-3 text-right">Net Margin %</th>
                <th className="py-2.5 px-3 text-right">ROIC %</th>
                <th className="py-2.5 px-3 text-right">Ending Cash</th>
                <th className="py-2.5 px-4 text-right">Capital Verdict</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {report.simulations.map((sim) => (
                <tr key={sim.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-3 px-4">
                    <div className="font-semibold text-slate-900 dark:text-white">{sim.label}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {sim.description}
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatPeso(sim.projectedGrossSales)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatPeso(sim.projectedRewardCost)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatPeso(sim.projectedOperatingAndFeeCost)}
                  </td>
                  <td
                    className={`py-3 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                      sim.projectedNetProfit >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {formatPeso(sim.projectedNetProfit)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {sim.projectedMarginPercent.toFixed(1)}%
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                    {sim.projectedRoicPercent.toFixed(1)}%
                  </td>
                  <td className="py-3 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatPeso(sim.endingCashBalance)}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap font-semibold">
                    <span
                      className={
                        !sim.capitalPreserved || sim.riskLevel === 'HIGH'
                          ? 'text-red-700 dark:text-red-400'
                          : sim.riskLevel === 'MODERATE'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                      }
                    >
                      {sim.capitalPreserved ? 'Protected' : 'At Risk'} · {sim.riskLevel}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
