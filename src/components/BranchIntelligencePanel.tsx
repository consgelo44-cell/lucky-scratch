import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Download,
  Package,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { apiRequest, getAuthToken } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type {
  BranchHealthGrade,
  BranchRankMetric,
  IsolationCheckItem,
} from '../shared/branchIntelligenceHelpers.ts';

interface BranchCardDto {
  branchId: number;
  code: string;
  name: string;
  status: string;
  inventoryModel: string;
  managerName: string | null;
  plays: number;
  revenue: number;
  refunds: number;
  rewardCost: number;
  releasedRewardCost: number;
  pendingRewardCost: number;
  pendingRewardCount: number;
  operatingExpenses: number;
  grossProfit: number;
  netProfit: number;
  netMarginPct: number;
  payoutRatioPct: number;
  revenueSharePct: number;
  openDrawersCount: number;
  closedSessionsCount: number;
  discrepancyNet: number;
  discrepancyAbsTotal: number;
  skuCount: number;
  totalUnits: number;
  stockValue: number;
  lowStockCount: number;
  outOfStockCount: number;
  activeStaffCount: number;
  activeDeviceCount: number;
  validPermitCount: number;
  expiringPermitCount: number;
  overdueTaskCount: number;
  unreadAlertCount: number;
  fundTransfersIn: number;
  fundTransfersOut: number;
  netFundTransfers: number;
  stockTransfersPendingCount: number;
  staleStockTransferCount: number;
  health: {
    score: number;
    grade: BranchHealthGrade;
    flags: string[];
  };
}

interface FundTransferRow {
  id: number;
  referenceNo: string;
  transferKind: string;
  fromBranchName: string;
  toBranchName: string;
  paymentChannel: string;
  amount: number;
  notes: string;
  recordedByName: string | null;
  createdAt: string;
}

interface StockTransferRow {
  id: number;
  referenceNo: string;
  sourceLabel: string;
  destinationBranchName: string;
  status: string;
  itemCount: number;
  totalQty: number;
  ageDays: number;
  createdAt: string;
}

interface IntelligenceResponse {
  range: string;
  dateFrom: string;
  dateTo: string;
  todayIso: string;
  sortBy: BranchRankMetric;
  consolidated: {
    branchCount: number;
    activeBranchCount: number;
    healthyCount: number;
    watchCount: number;
    atRiskCount: number;
    plays: number;
    revenue: number;
    refunds: number;
    rewardCost: number;
    operatingExpenses: number;
    grossProfit: number;
    netProfit: number;
    netMarginPct: number;
    stockValue: number;
    totalUnits: number;
    discrepancyAbsTotal: number;
    fundTransfersVolume: number;
  };
  branches: BranchCardDto[];
  recentFundTransfers: FundTransferRow[];
  pendingStockTransfers: StockTransferRow[];
  isolationChecks: IsolationCheckItem[];
}

const RANGE_OPTIONS = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7 Days' },
  { id: '30d', label: '30 Days' },
  { id: 'month', label: 'This Month' },
  { id: 'year', label: 'This Year' },
  { id: 'all', label: 'All Time' },
];

const GRADE_STYLES: Record<BranchHealthGrade, string> = {
  HEALTHY: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  WATCH: 'bg-amber-50 text-amber-800 border-amber-200',
  AT_RISK: 'bg-rose-50 text-rose-700 border-rose-200',
};

function php(n: number): string {
  const sign = n < 0 ? '-' : '';
  return `${sign}₱${Math.abs(n).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function BranchIntelligencePanel() {
  const [range, setRange] = useState('30d');
  const [sortBy, setSortBy] = useState<BranchRankMetric>('netProfit');
  const [data, setData] = useState<IntelligenceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<IntelligenceResponse>(
        `/api/branches/intelligence?range=${encodeURIComponent(range)}&sortBy=${encodeURIComponent(sortBy)}`
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load branch intelligence.');
    } finally {
      setLoading(false);
    }
  }, [range, sortBy]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useLiveSync(['branches', 'finance', 'inventory', 'play', 'legal', 'system'], () => {
    void loadData();
  });

  async function handleExportCsv() {
    setExporting(true);
    try {
      const token = getAuthToken();
      const resp = await fetch(
        `/api/branches/intelligence/export.csv?range=${encodeURIComponent(range)}&sortBy=${encodeURIComponent(sortBy)}`,
        {
          credentials: 'include',
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        }
      );
      if (!resp.ok) throw new Error('Could not export CSV.');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `roletang-swerte-branch-intelligence-${range}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  }

  const passChecks = data?.isolationChecks.filter((c) => c.status === 'PASS').length ?? 0;
  const totalChecks = data?.isolationChecks.length ?? 0;
  const failChecks = data?.isolationChecks.filter((c) => c.status === 'FAIL').length ?? 0;

  return (
    <div className="space-y-5">
      {/* Controls Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setRange(opt.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                range === opt.id
                  ? 'bg-teal-600 text-white'
                  : 'bg-slate-50 text-slate-600 hover:bg-slate-100 border border-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-slate-500">Rank by:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as BranchRankMetric)}
              className="border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white text-slate-700 text-xs focus:outline-none focus:ring-2 focus:ring-teal-500"
            >
              <option value="netProfit">Net Profit</option>
              <option value="revenue">Revenue</option>
              <option value="healthScore">Health Score</option>
              <option value="plays">Total Plays</option>
            </select>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleExportCsv()}
            disabled={exporting || !data}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-medium disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting ? 'Exporting...' : 'Export CSV'}
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-rose-800 text-xs">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          Loading branch intelligence...
        </div>
      ) : !data || data.branches.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          No branches available yet. Create a branch in the Management &amp; Devices tab to start
          comparing performance.
        </div>
      ) : (
        <>
          {/* Consolidated KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-teal-600" />
                Branches Monitored
              </div>
              <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">
                {data.consolidated.branchCount}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                <span className="text-emerald-700 font-medium">
                  {data.consolidated.healthyCount} healthy
                </span>
                {' · '}
                <span className="text-amber-700 font-medium">
                  {data.consolidated.watchCount} watch
                </span>
                {data.consolidated.atRiskCount > 0 && (
                  <>
                    {' · '}
                    <span className="text-rose-600 font-medium">
                      {data.consolidated.atRiskCount} at risk
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
                Consolidated Net Profit
              </div>
              <div
                className={`text-2xl font-display font-bold mt-1 tabular-nums ${
                  data.consolidated.netProfit < 0 ? 'text-rose-600' : 'text-emerald-700'
                }`}
              >
                {php(data.consolidated.netProfit)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                Rev {php(data.consolidated.revenue)} · {data.consolidated.netMarginPct.toFixed(1)}%
                margin
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                <Package className="w-3.5 h-3.5 text-sky-600" />
                Branch Stock Value
              </div>
              <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">
                {php(data.consolidated.stockValue)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                {data.consolidated.totalUnits.toLocaleString()} unit(s) on hand
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                {failChecks > 0 ? (
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                )}
                Isolation Integrity
              </div>
              <div
                className={`text-2xl font-display font-bold mt-1 tabular-nums ${
                  failChecks > 0
                    ? 'text-rose-600'
                    : passChecks === totalChecks
                    ? 'text-emerald-700'
                    : 'text-amber-700'
                }`}
              >
                {passChecks}/{totalChecks} Pass
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                Transfers volume: {php(data.consolidated.fundTransfersVolume)}
              </div>
            </div>
          </div>

          {/* Branch Health Cards */}
          <div className="space-y-2.5">
            <h2 className="text-sm font-display font-semibold text-slate-900">
              Branch Health Cards
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {data.branches.map((b, idx) => (
                <div
                  key={b.branchId}
                  className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 flex flex-col justify-between"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono font-semibold text-slate-400">
                            #{idx + 1}
                          </span>
                          <h3 className="font-display font-bold text-sm text-slate-900 truncate">
                            {b.name}
                          </h3>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                          {b.code} · {b.status}
                          {b.managerName ? ` · Mgr: ${b.managerName}` : ''}
                        </div>
                      </div>
                      <div
                        className={`px-2.5 py-1 rounded-lg border text-xs font-bold tabular-nums shrink-0 ${GRADE_STYLES[b.health.grade]}`}
                      >
                        {b.health.score}/100 · {b.health.grade.replace('_', ' ')}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 text-xs">
                      <div>
                        <div className="text-[10px] text-slate-400 uppercase">Revenue</div>
                        <div className="font-semibold text-slate-900 tabular-nums">
                          {php(b.revenue)}
                        </div>
                        <div className="text-[10px] text-slate-400 tabular-nums">
                          {b.plays} play(s)
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400 uppercase">Net Profit</div>
                        <div
                          className={`font-semibold tabular-nums ${
                            b.netProfit < 0 ? 'text-rose-600' : 'text-emerald-700'
                          }`}
                        >
                          {php(b.netProfit)}
                        </div>
                        <div className="text-[10px] text-slate-400 tabular-nums">
                          {b.netMarginPct.toFixed(1)}% margin
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400 uppercase">Payout</div>
                        <div className="font-semibold text-slate-900 tabular-nums">
                          {b.payoutRatioPct.toFixed(1)}%
                        </div>
                        <div className="text-[10px] text-slate-400 tabular-nums">
                          {b.pendingRewardCount} pending
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 text-[11px] bg-slate-50 rounded-lg p-2 border border-slate-100">
                      <div>
                        <div className="text-slate-400">Stock</div>
                        <div className="font-semibold text-slate-800 tabular-nums">
                          {b.totalUnits}u
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">Drawers</div>
                        <div className="font-semibold text-slate-800 tabular-nums">
                          {b.openDrawersCount} open
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">Permits</div>
                        <div
                          className={`font-semibold tabular-nums ${
                            b.validPermitCount === 0 ? 'text-rose-600' : 'text-emerald-700'
                          }`}
                        >
                          {b.validPermitCount} valid
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">Devices</div>
                        <div className="font-semibold text-slate-800 tabular-nums">
                          {b.activeDeviceCount} on
                        </div>
                      </div>
                    </div>
                  </div>

                  {b.health.flags.length === 0 ? (
                    <div className="text-[11px] text-emerald-700 flex items-center gap-1.5 pt-1">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      All operational &amp; compliance checks clear.
                    </div>
                  ) : (
                    <ul className="space-y-1 pt-1 border-t border-slate-100">
                      {b.health.flags.map((flag) => (
                        <li
                          key={flag}
                          className="text-[11px] text-amber-800 flex items-start gap-1.5"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                          <span>{flag}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Side-by-Side Branch P&L Comparison Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-display font-semibold text-slate-900">
                Side-by-Side Branch P&amp;L Comparison
              </h2>
              <span className="text-[11px] text-slate-500">
                Inter-branch transfers are excluded from consolidated revenue.
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Branch</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Plays</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Revenue</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Share</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Reward Cost</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Expenses</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Net Profit</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Margin</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Variance (Abs)</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Net Transfers</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {data.branches.map((b) => (
                    <tr key={b.branchId} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                        {b.name}{' '}
                        <span className="text-[10px] text-slate-400 font-normal">({b.code})</span>
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-700">{b.plays}</td>
                      <td className="px-3 py-2.5 text-right font-medium text-slate-900">
                        {php(b.revenue)}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-600">
                        <div className="inline-flex items-center gap-1.5">
                          <svg
                            viewBox="0 0 48 6"
                            className="w-10 h-1.5 rounded bg-slate-100 overflow-hidden"
                            aria-hidden="true"
                          >
                            <rect
                              x="0"
                              y="0"
                              width={Math.max(0, Math.min(48, (b.revenueSharePct / 100) * 48))}
                              height="6"
                              fill="#0D9488"
                            />
                          </svg>
                          <span>{b.revenueSharePct.toFixed(1)}%</span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-700">
                        {php(b.rewardCost)}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-700">
                        {php(b.operatingExpenses)}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-semibold ${
                          b.netProfit < 0 ? 'text-rose-600' : 'text-emerald-700'
                        }`}
                      >
                        {php(b.netProfit)}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-700">
                        {b.netMarginPct.toFixed(1)}%
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right ${
                          b.discrepancyAbsTotal > 0 ? 'text-amber-700 font-medium' : 'text-slate-400'
                        }`}
                      >
                        {php(b.discrepancyAbsTotal)}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-600">
                        {php(b.netFundTransfers)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-50 border-t border-slate-200 font-semibold text-slate-900 tabular-nums">
                  <tr>
                    <td className="px-4 py-2.5">Consolidated Total</td>
                    <td className="px-3 py-2.5 text-right">{data.consolidated.plays}</td>
                    <td className="px-3 py-2.5 text-right">{php(data.consolidated.revenue)}</td>
                    <td className="px-3 py-2.5 text-right">
                      {data.consolidated.revenue > 0 ? '100.0%' : '0.0%'}
                    </td>
                    <td className="px-3 py-2.5 text-right">{php(data.consolidated.rewardCost)}</td>
                    <td className="px-3 py-2.5 text-right">
                      {php(data.consolidated.operatingExpenses)}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right ${
                        data.consolidated.netProfit < 0 ? 'text-rose-600' : 'text-emerald-700'
                      }`}
                    >
                      {php(data.consolidated.netProfit)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {data.consolidated.netMarginPct.toFixed(1)}%
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {php(data.consolidated.discrepancyAbsTotal)}
                    </td>
                    <td className="px-3 py-2.5 text-right text-slate-400">Non-Rev</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {/* Transfer Accountability & Isolation Checks */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Isolation Integrity Checks */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-teal-600" />
                <h2 className="text-sm font-display font-semibold text-slate-900">
                  Cash &amp; Inventory Isolation Checks
                </h2>
              </div>
              <div className="divide-y divide-slate-100">
                {data.isolationChecks.map((chk) => (
                  <div key={chk.key} className="px-4 py-3 flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      {chk.status === 'PASS' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      ) : chk.status === 'WARN' ? (
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900">{chk.label}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{chk.detail}</div>
                      </div>
                    </div>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded border shrink-0 ${
                        chk.status === 'PASS'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : chk.status === 'WARN'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-rose-50 text-rose-700 border-rose-200'
                      }`}
                    >
                      {chk.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Branch Transfer Accountability */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2">
                <ArrowRightLeft className="w-4 h-4 text-teal-600" />
                <h2 className="text-sm font-display font-semibold text-slate-900">
                  Branch Transfer Accountability
                </h2>
              </div>

              <div className="p-4 space-y-4 text-xs flex-1">
                <div>
                  <div className="text-[11px] font-semibold uppercase text-slate-500 mb-2">
                    Pending / In-Transit Stock Transfers ({data.pendingStockTransfers.length})
                  </div>
                  {data.pendingStockTransfers.length === 0 ? (
                    <div className="text-slate-400 italic py-2">
                      No pending stock transfers.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {data.pendingStockTransfers.slice(0, 5).map((st) => (
                        <div
                          key={st.id}
                          className="p-2.5 rounded-lg border border-slate-100 bg-slate-50 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-800 truncate">
                              {st.referenceNo} · {st.sourceLabel} → {st.destinationBranchName}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {st.itemCount} item(s) ({st.totalQty} units) · {st.ageDays}d old
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded border shrink-0 ${
                              st.status === 'DISPATCHED' && st.ageDays >= 7
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : 'bg-white text-slate-700 border-slate-200'
                            }`}
                          >
                            {st.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100">
                  <div className="text-[11px] font-semibold uppercase text-slate-500 mb-2">
                    Recent Fund Transfers ({data.recentFundTransfers.length})
                  </div>
                  {data.recentFundTransfers.length === 0 ? (
                    <div className="text-slate-400 italic py-2">
                      No fund transfers recorded in this period.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {data.recentFundTransfers.slice(0, 6).map((ft) => (
                        <div
                          key={ft.id}
                          className="p-2.5 rounded-lg border border-slate-100 bg-slate-50 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-800 truncate">
                              {ft.fromBranchName} → {ft.toBranchName}
                            </div>
                            <div className="text-[10px] text-slate-500 truncate">
                              {ft.referenceNo} · {ft.transferKind.replace('_', ' ')} ·{' '}
                              {ft.paymentChannel}
                              {ft.recordedByName ? ` · by ${ft.recordedByName}` : ''}
                            </div>
                          </div>
                          <span className="font-bold text-slate-900 tabular-nums shrink-0">
                            {php(ft.amount)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
