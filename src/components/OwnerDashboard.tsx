import React, { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Bell,
  Calendar,
  CalendarDays,
  Check,
  Cpu,
  Package,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Store,
  Tablet,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { apiRequest, formatPeso } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type { NavSection } from './AppShell.tsx';
import type {
  AuthUser,
  BranchDeviceRecord,
  BranchRecord,
  CapitalProtectionReport,
  GameSessionRecord,
  NotificationRecord,
} from '../shared/types.ts';

interface DailyTrendPoint {
  date: string;
  plays: number;
  revenue: number;
  prizeCost: number;
  expenses: number;
  netProfit: number;
}

interface FinanceSummary {
  totalRevenue: number;
  totalRefunds: number;
  completedPlays: number;
  majorPrizeCost?: number;
  consolationPrizeCost?: number;
  totalPrizeCost: number;
  totalExpenses: number;
  grossProfit: number;
  netProfit: number;
  cashRevenue: number;
  gcashBalance: number;
  otherElectronicBalance: number;
  availableBranchCash: number;
  inventoryValue: number;
  branchInventoryValue: number;
  warehouseInventoryValue: number;
  totalInventoryUnits?: number;
  lowStockCount?: number;
  outstandingObligationsCount: number;
  outstandingObligationsCost: number;
  capitalInflows: number;
  capitalOutflows: number;
  netCapitalBalance: number;
  totalBranches?: number;
  activeBranches?: number;
  inactiveBranches?: number;
  totalUsers?: number;
  ownerCount?: number;
  managerCount?: number;
  cashierCount?: number;
  pendingApprovalsCount?: number;
  dailyTrend?: DailyTrendPoint[];
}

type DatePreset = 'all' | 'today' | 'yesterday' | '7d' | '30d' | 'custom';

function formatIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

interface BranchComparisonRow {
  branchId: number;
  branchCode: string;
  branchName: string;
  status: string;
  isOnline: boolean;
  lastHeartbeatAt: string | null;
  plays: number;
  revenue: number;
  prizeCost: number;
  expenses: number;
  netProfit: number;
  inventoryValue: number;
  activeDevices: number;
  totalDevices: number;
  legalStatus: string;
}

interface OwnerDashboardProps {
  user: AuthUser;
  selectedBranchId: number | null;
  branches: BranchRecord[];
  notifications: NotificationRecord[];
  onRefreshGlobal: () => void;
  onNavigateSection?: (section: NavSection) => void;
}

interface ExecutivePulse {
  healthyBranches: number;
  watchBranches: number;
  atRiskBranches: number;
  isolationPassed: number;
  isolationTotal: number;
  tasksDueToday: number;
  tasksOverdue: number;
  permitsDueSoon: number;
  automationEnabled: number | null;
  automationTotal: number | null;
  automationFailed24h: number | null;
}

export function OwnerDashboard({
  user,
  selectedBranchId,
  branches,
  notifications,
  onRefreshGlobal,
  onNavigateSection,
}: OwnerDashboardProps) {
  const [summary, setSummary] = useState<FinanceSummary | null>(null);
  const [comparison, setComparison] = useState<BranchComparisonRow[]>([]);
  const [devices, setDevices] = useState<BranchDeviceRecord[]>([]);
  const [recentSessions, setRecentSessions] = useState<GameSessionRecord[]>([]);
  const [pulse, setPulse] = useState<ExecutivePulse | null>(null);
  const [capProtection, setCapProtection] = useState<CapitalProtectionReport | null>(null);
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const canConsolidated = user.role === 'OWNER' || user.canViewConsolidated;

  function applyPreset(preset: DatePreset) {
    setDatePreset(preset);
    const now = new Date();
    if (preset === 'all') {
      setDateFrom('');
      setDateTo('');
    } else if (preset === 'today') {
      const today = formatIsoDate(now);
      setDateFrom(today);
      setDateTo(today);
    } else if (preset === 'yesterday') {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const yStr = formatIsoDate(y);
      setDateFrom(yStr);
      setDateTo(yStr);
    } else if (preset === '7d') {
      const start = new Date(now);
      start.setDate(start.getDate() - 6);
      setDateFrom(formatIsoDate(start));
      setDateTo(formatIsoDate(now));
    } else if (preset === '30d') {
      const start = new Date(now);
      start.setDate(start.getDate() - 29);
      setDateFrom(formatIsoDate(start));
      setDateTo(formatIsoDate(now));
    }
  }

  async function loadDashboard(silent = false) {
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const finParams = new URLSearchParams();
      if (selectedBranchId) finParams.set('branchId', String(selectedBranchId));
      if (dateFrom) finParams.set('dateFrom', dateFrom);
      if (dateTo) finParams.set('dateTo', dateTo);
      const finQs = finParams.toString() ? `?${finParams.toString()}` : '';
      const brQs = selectedBranchId ? `?branchId=${selectedBranchId}` : '';

      const [finRes, devRes, sessRes, compRes, biRes, calRes, autoRes, capRes] = await Promise.all([
        apiRequest<{ summary: FinanceSummary }>(`/api/finance/summary${finQs}`),
        apiRequest<{ devices: BranchDeviceRecord[] }>('/api/devices'),
        apiRequest<{ sessions: GameSessionRecord[] }>(`/api/play/sessions${brQs}`),
        canConsolidated
          ? apiRequest<{ comparison: BranchComparisonRow[] }>('/api/monitoring/overview')
          : Promise.resolve({ comparison: [] }),
        apiRequest<{
          consolidated: { healthyCount: number; watchCount: number; atRiskCount: number };
          isolationChecks: Array<{ status: string }>;
        }>('/api/branches/intelligence?range=30d').catch(() => null),
        apiRequest<{
          summary: { dueToday: number; overdue: number; permitsDueSoon: number };
        }>(`/api/calendar/events${brQs}`).catch(() => null),
        user.role === 'OWNER'
          ? apiRequest<{
              stats?: { enabledRules?: number; totalRules?: number; runsFailed24h?: number };
              rules?: Array<{ isEnabled?: boolean }>;
            }>('/api/automation/overview').catch(() => null)
          : Promise.resolve(null),
        user.role !== 'CASHIER'
          ? apiRequest<{ capitalProtection: CapitalProtectionReport }>(
              `/api/finance/capital-protection${finQs ? `${finQs}&range=${datePreset === 'all' ? 'all' : datePreset}` : `?range=${datePreset === 'all' ? 'all' : 'all'}`}`
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      setSummary(finRes.summary);
      setDevices(devRes.devices);
      setRecentSessions(sessRes.sessions.slice(0, 8));
      setComparison(compRes.comparison);
      setCapProtection(capRes?.capitalProtection ?? null);
      setPulse({
        healthyBranches: biRes?.consolidated.healthyCount ?? 0,
        watchBranches: biRes?.consolidated.watchCount ?? 0,
        atRiskBranches: biRes?.consolidated.atRiskCount ?? 0,
        isolationPassed:
          biRes?.isolationChecks.filter((c) => c.status === 'PASS').length ?? 0,
        isolationTotal: biRes?.isolationChecks.length ?? 0,
        tasksDueToday: calRes?.summary.dueToday ?? 0,
        tasksOverdue: calRes?.summary.overdue ?? 0,
        permitsDueSoon: calRes?.summary.permitsDueSoon ?? 0,
        automationEnabled:
          autoRes?.stats?.enabledRules ??
          (autoRes?.rules ? autoRes.rules.filter((r) => r.isEnabled).length : null),
        automationTotal: autoRes?.stats?.totalRules ?? autoRes?.rules?.length ?? null,
        automationFailed24h: autoRes?.stats?.runsFailed24h ?? null,
      });
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Unable to load dashboard metrics.');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void loadDashboard();
  }, [selectedBranchId, dateFrom, dateTo]);

  useLiveSync(
    ['play', 'finance', 'inventory', 'games', 'legal', 'branches', 'notifications', 'system'],
    () => {
      void loadDashboard(true);
    }
  );

  async function markNotificationRead(id: number) {
    await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
    onRefreshGlobal();
  }

  async function markAllRead() {
    await apiRequest('/api/notifications/read-all', { method: 'POST' });
    onRefreshGlobal();
  }

  const activeBranches =
    summary?.activeBranches ?? branches.filter((b) => b.status === 'ACTIVE').length;
  const totalBranches = summary?.totalBranches ?? branches.length;
  const inactiveBranches =
    summary?.inactiveBranches ?? Math.max(0, totalBranches - activeBranches);
  const unreadAlerts = notifications.filter((n) => !n.isRead);
  const trend = summary?.dailyTrend ?? [];
  const maxTrendVal = Math.max(
    1,
    ...trend.map((d) => Math.max(d.revenue, d.prizeCost, Math.abs(d.netProfit)))
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="flex items-start justify-between gap-3 sm:items-center">
        <div className="min-w-0">
          <h1 className="font-display text-xl sm:text-[26px] leading-tight font-bold tracking-tight text-slate-900 dark:text-white truncate">
            {canConsolidated && !selectedBranchId
              ? 'Store Home'
              : branches.find((b) => b.id === selectedBranchId)?.name ?? 'Store Home'}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            {selectedBranchId
              ? `Showing numbers for ${branches.find((b) => b.id === selectedBranchId)?.name ?? 'this store'}`
              : `${activeBranches} of ${totalBranches} stores active · Live sales & prize counts`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadDashboard();
            onRefreshGlobal();
          }}
          className="rs-iphone-control inline-flex shrink-0 items-center gap-2 min-h-10 px-3.5 py-2 rounded-[12px] border hover:border-[#0F766E]/45 hover:bg-[#F6F7F8] dark:hover:bg-slate-800 text-xs font-semibold text-[#34363b] dark:text-slate-200 cursor-pointer transition-all duration-180 active:scale-[0.98]"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Quick Start — 4 simple everyday actions */}
      {onNavigateSection && (
        <section aria-label="Quick Start actions" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 lg:gap-4">
          <motion.button
            type="button"
            onClick={() => onNavigateSection('scratch')}
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="text-left bg-[#0F766E] hover:bg-[#117C73] text-white rounded-[14px] p-4 sm:p-4.5 transition-colors cursor-pointer flex items-start justify-between gap-3 shadow-[0_6px_16px_-14px_rgba(15,118,110,0.50)]"
          >
            <div>
              <div className="text-xs font-medium text-teal-100">1. Play &amp; Sell</div>
              <div className="font-display text-base font-bold mt-0.5">Scratch Cards</div>
              <div className="text-xs text-teal-50/90 mt-1">Pick 1 or 3 circles, pay &amp; scratch</div>
            </div>
            <Sparkles className="w-5 h-5 text-amber-200 shrink-0 mt-0.5" />
          </motion.button>

          <motion.button
            type="button"
            onClick={() => onNavigateSection('cashier')}
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="rs-iphone-card text-left text-[#24262b] dark:text-slate-100 hover:border-[#0F766E]/35 rounded-[14px] p-4 sm:p-4.5 transition-colors cursor-pointer flex items-start justify-between gap-3"
          >
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">2. Counter &amp; Claims</div>
              <div className="font-display text-base font-bold text-slate-900 dark:text-white mt-0.5">Cashier Counter</div>
              <div className="text-xs text-slate-600 dark:text-slate-400 mt-1">Take Cash/GCash &amp; redeem prizes</div>
            </div>
            <Store className="w-5 h-5 text-teal-600 dark:text-teal-400 shrink-0 mt-0.5" />
          </motion.button>

          <motion.button
            type="button"
            onClick={() => onNavigateSection('finance')}
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="rs-iphone-card text-left text-[#24262b] dark:text-slate-100 hover:border-[#0F766E]/35 rounded-[14px] p-4 sm:p-4.5 transition-colors cursor-pointer flex items-start justify-between gap-3"
          >
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">3. Check Earnings</div>
              <div className="font-display text-base font-bold text-slate-900 dark:text-white mt-0.5">Money &amp; Profit</div>
              <div className="text-xs text-slate-600 dark:text-slate-400 mt-1">Sales, cash drawer &amp; real profit</div>
            </div>
            <Wallet className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          </motion.button>

          <motion.button
            type="button"
            onClick={() => onNavigateSection('inventory')}
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="rs-iphone-card text-left text-[#24262b] dark:text-slate-100 hover:border-[#0F766E]/35 rounded-[14px] p-4 sm:p-4.5 transition-colors cursor-pointer flex items-start justify-between gap-3"
          >
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">4. Customize Items</div>
              <div className="font-display text-base font-bold text-slate-900 dark:text-white mt-0.5">Prizes &amp; Stock</div>
              <div className="text-xs text-slate-600 dark:text-slate-400 mt-1">Add candies, toys &amp; check counts</div>
            </div>
            <Package className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          </motion.button>
        </section>
      )}

      {/* Executive Platform Pulse Strip (Modules 4–7 Real DB Data) */}
      {pulse && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => onNavigateSection?.('branches')}
            className="text-left bg-white border border-slate-200 hover:border-teal-400 rounded-xl p-3.5 transition-colors cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Activity className="w-3.5 h-3.5 text-teal-600" />
                Branch Health (30D)
              </span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-teal-600" />
            </div>
            <div className="mt-1.5 text-sm font-display font-bold text-slate-900 tabular-nums">
              <span className="text-emerald-700">{pulse.healthyBranches} Healthy</span>
              {' · '}
              <span className="text-amber-700">{pulse.watchBranches} Watch</span>
              {pulse.atRiskBranches > 0 && (
                <>
                  {' · '}
                  <span className="text-rose-600">{pulse.atRiskBranches} Risk</span>
                </>
              )}
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
              Isolation checks: {pulse.isolationPassed}/{pulse.isolationTotal} pass
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigateSection?.('calendar')}
            className="text-left bg-white border border-slate-200 hover:border-teal-400 rounded-xl p-3.5 transition-colors cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <CalendarDays className="w-3.5 h-3.5 text-sky-600" />
                Calendar &amp; Deadlines
              </span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-teal-600" />
            </div>
            <div className="mt-1.5 text-sm font-display font-bold text-slate-900 tabular-nums">
              <span>{pulse.tasksDueToday} Due Today</span>
              {' · '}
              <span className={pulse.tasksOverdue > 0 ? 'text-rose-600' : 'text-slate-500'}>
                {pulse.tasksOverdue} Overdue
              </span>
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
              {pulse.permitsDueSoon} permit renewal(s) within 30d
            </div>
          </button>

          {user.role === 'OWNER' ? (
            <button
              type="button"
              onClick={() => onNavigateSection?.('settings')}
              className="text-left bg-white border border-slate-200 hover:border-teal-400 rounded-xl p-3.5 transition-colors cursor-pointer group"
            >
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Cpu className="w-3.5 h-3.5 text-indigo-600" />
                  Automation Engine
                </span>
                <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-teal-600" />
              </div>
              <div className="mt-1.5 text-sm font-display font-bold text-slate-900 tabular-nums">
                {pulse.automationEnabled ?? 0}/{pulse.automationTotal ?? 0} Rules Active
              </div>
              <div
                className={`text-[11px] mt-0.5 tabular-nums ${
                  (pulse.automationFailed24h ?? 0) > 0
                    ? 'text-rose-600 font-medium'
                    : 'text-slate-400'
                }`}
              >
                {pulse.automationFailed24h ?? 0} failed run(s) in last 24h
              </div>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onNavigateSection?.('finance')}
              className="text-left bg-white border border-slate-200 hover:border-teal-400 rounded-xl p-3.5 transition-colors cursor-pointer group"
            >
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
                  Branch Cash &amp; P&amp;L
                </span>
                <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-teal-600" />
              </div>
              <div className="mt-1.5 text-sm font-display font-bold text-slate-900 tabular-nums">
                {formatPeso(summary?.availableBranchCash ?? 0)} Cash
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                Net profit: {formatPeso(summary?.netProfit ?? 0)}
              </div>
            </button>
          )}

          <button
            type="button"
            onClick={() => onNavigateSection?.('reports')}
            className="text-left bg-white border border-slate-200 hover:border-teal-400 rounded-xl p-3.5 transition-colors cursor-pointer group"
          >
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Bell className="w-3.5 h-3.5 text-amber-600" />
                Alert Center
              </span>
              <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-teal-600" />
            </div>
            <div className="mt-1.5 text-sm font-display font-bold text-slate-900 tabular-nums">
              <span className={unreadAlerts.length > 0 ? 'text-amber-700' : 'text-emerald-700'}>
                {unreadAlerts.length} Unread Alert{unreadAlerts.length === 1 ? '' : 's'}
              </span>
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
              {unreadAlerts.filter((a) => a.severity === 'CRITICAL').length} critical · Open
              Reports &amp; Alerts
            </div>
          </button>
        </div>
      )}

      {/* Date Range Filter Bar */}
      <div className="rs-premium-card rs-iphone-card p-3 sm:p-4 flex flex-col lg:flex-row items-stretch lg:items-center gap-3 justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          <Calendar className="w-3.5 h-3.5 text-slate-400 mr-1" />
          {(
            [
              { id: 'all', label: 'All Time' },
              { id: 'today', label: 'Today' },
              { id: 'yesterday', label: 'Yesterday' },
              { id: '7d', label: '7 Days' },
              { id: '30d', label: '30 Days' },
            ] as Array<{ id: DatePreset; label: string }>
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className={`min-h-8 px-3 py-1.5 rounded-[9px] text-xs font-semibold transition-colors ${
                datePreset === p.id
                  ? 'bg-teal-700 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs w-full lg:w-auto">
          <label htmlFor="dash-from" className="text-slate-500">
            From
          </label>
          <input
            id="dash-from"
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDatePreset('custom');
              setDateFrom(e.target.value);
            }}
            className="rs-iphone-control min-h-9 px-2.5 py-1.5 border rounded-[9px] text-xs"
          />
          <label htmlFor="dash-to" className="text-slate-500">
            To
          </label>
          <input
            id="dash-to"
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDatePreset('custom');
              setDateTo(e.target.value);
            }}
            className="rs-iphone-control min-h-9 px-2.5 py-1.5 border rounded-[9px] text-xs"
          />
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-[14px] border border-red-200/90 dark:border-red-900/50 bg-red-50/90 dark:bg-red-950/30 text-red-800 dark:text-red-200 text-sm flex items-start gap-2 shadow-[0_8px_24px_-20px_rgba(239,68,68,0.45)]">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Primary KPI Grid — Clear separation of Revenue, Gross Profit, Expenses, Net Profit, Cash, and Inventory */}
      {loading && !summary ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="rs-premium-card rs-skeleton h-28 animate-pulse" />
          ))}
        </div>
      ) : summary ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rs-premium-card p-4 sm:p-5 transition-colors">
              <div className="text-xs font-semibold tracking-[0.01em] text-slate-500">Total Sales Revenue</div>
              <div className="font-display text-2xl sm:text-[28px] leading-tight font-bold text-slate-900 tabular-nums mt-1.5">
                {formatPeso(summary.totalRevenue)}
              </div>
              <div className="text-xs text-slate-500 mt-2 tabular-nums">
                {summary.completedPlays.toLocaleString()} paid plays · Refunds {formatPeso(summary.totalRefunds)}
              </div>
            </div>

            <div className="rs-premium-card p-4 sm:p-5 transition-colors">
              <div className="text-xs font-semibold tracking-[0.01em] text-slate-500">Gross Profit (After Rewards)</div>
              <div
                className={`font-display text-2xl font-bold tabular-nums mt-1 ${
                  summary.grossProfit >= 0 ? 'text-slate-900' : 'text-red-700'
                }`}
              >
                {formatPeso(summary.grossProfit)}
              </div>
              <div className="text-xs text-slate-500 mt-2 tabular-nums">
                Major {formatPeso(summary.majorPrizeCost ?? summary.totalPrizeCost)} · Consolation{' '}
                {formatPeso(summary.consolationPrizeCost ?? 0)}
              </div>
            </div>

            <div className="rs-premium-card p-4 sm:p-5 transition-colors">
              <div className="text-xs font-semibold tracking-[0.01em] text-slate-500">Net Profit / Loss</div>
              <div
                className={`font-display text-2xl font-bold tabular-nums mt-1 ${
                  summary.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {formatPeso(summary.netProfit)}
              </div>
              <div className="text-xs text-slate-500 mt-2 tabular-nums">
                Operating expenses {formatPeso(summary.totalExpenses)}
              </div>
            </div>

            <div className="rs-premium-card p-4 sm:p-5 transition-colors">
              <div className="text-xs font-semibold tracking-[0.01em] text-slate-500">Available Cash &amp; GCash</div>
              <div className="font-display text-2xl font-bold text-slate-900 tabular-nums mt-1">
                {formatPeso(summary.availableBranchCash + summary.gcashBalance)}
              </div>
              <div className="text-xs text-slate-500 mt-2 tabular-nums">
                Drawer {formatPeso(summary.availableBranchCash)} · GCash {formatPeso(summary.gcashBalance)}
              </div>
            </div>
          </div>

          {/* Executive Operations Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rs-premium-card rs-iphone-card px-5 py-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs text-slate-500">Branches</div>
                <div className="text-sm font-semibold text-slate-900 tabular-nums mt-0.5">
                  {activeBranches} Active · {inactiveBranches} Inactive
                </div>
              </div>
              <span className="text-xs font-mono text-slate-400">{totalBranches} total</span>
            </div>

            <div className="rs-premium-card rs-iphone-card px-5 py-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs text-slate-500">Registered Staff</div>
                <div className="text-sm font-semibold text-slate-900 tabular-nums mt-0.5">
                  {summary.ownerCount ?? 0} Owner · {summary.managerCount ?? 0} Mgr ·{' '}
                  {summary.cashierCount ?? 0} Cashier
                </div>
              </div>
              {(summary.pendingApprovalsCount ?? 0) > 0 && (
                <span className="text-xs font-semibold text-amber-700 whitespace-nowrap">
                  {summary.pendingApprovalsCount} pending
                </span>
              )}
            </div>

            <div className="rs-premium-card rs-iphone-card px-5 py-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs text-slate-500">Unsold Inventory</div>
                <div className="text-sm font-semibold text-slate-900 tabular-nums mt-0.5">
                  {formatPeso(summary.inventoryValue)} ({(summary.totalInventoryUnits ?? 0).toLocaleString()} units)
                </div>
              </div>
              <span
                className={`text-xs font-semibold whitespace-nowrap ${
                  (summary.lowStockCount ?? 0) > 0 ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                {summary.lowStockCount ?? 0} low stock
              </span>
            </div>

            <button
              type="button"
              onClick={() => onNavigateSection?.('finance')}
              className="rs-premium-card rs-iphone-card text-left px-5 py-3.5 flex items-center justify-between gap-3 cursor-pointer transition-colors"
            >
              <div>
                <div className="text-xs text-slate-500 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-teal-600" />
                  <span>Capital Protection &amp; ROIC</span>
                </div>
                <div className="text-sm font-semibold text-slate-900 tabular-nums mt-0.5">
                  {capProtection
                    ? `ROIC ${capProtection.actualRoicPercent.toFixed(1)}% / ${capProtection.targetRoicPercent.toFixed(0)}%`
                    : 'View Protection'}
                </div>
                {capProtection && (
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    Net Margin {capProtection.actualMarginPercent.toFixed(1)}%
                  </div>
                )}
              </div>
              <span
                className={`text-xs font-semibold whitespace-nowrap ${
                  capProtection?.riskStatus === 'CRITICAL'
                    ? 'text-red-700'
                    : capProtection?.riskStatus === 'WATCH'
                      ? 'text-amber-700'
                      : 'text-emerald-700'
                }`}
              >
                {capProtection?.riskStatus ?? 'Check'}
              </span>
            </button>
          </div>

          {/* Daily Revenue vs Prize Cost vs Net Profit Trend (verified DB records only) */}
          <section className="rs-premium-card rs-iphone-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-teal-600" />
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    Daily Financial Trend (Last {trend.length} Active Days)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Verified completed spins, reward costs, and net profit per day
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-4 text-[11px] text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-teal-600 inline-block" />
                  Revenue
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" />
                  Prize Cost
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600 inline-block" />
                  Net Profit
                </span>
              </div>
            </div>

            {trend.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                No completed transactions or expenses recorded in this date range yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <svg
                  viewBox={`0 0 ${Math.max(420, trend.length * 64)} 170`}
                  role="img"
                  aria-label="Daily revenue, prize cost, and net profit chart"
                  className="w-full min-w-[420px] h-44"
                >
                  <line x1="0" y1="138" x2={Math.max(420, trend.length * 64)} y2="138" stroke="#E2E8F0" strokeWidth="1" />
                  {trend.map((pt, idx) => {
                    const slotWidth = Math.max(420, trend.length * 64) / trend.length;
                    const cx = idx * slotWidth + slotWidth / 2;
                    const revH = Math.max(2, (pt.revenue / maxTrendVal) * 120);
                    const prizeH = Math.max(pt.prizeCost > 0 ? 2 : 0, (pt.prizeCost / maxTrendVal) * 120);
                    const netH = Math.max(pt.netProfit !== 0 ? 2 : 0, (Math.abs(pt.netProfit) / maxTrendVal) * 120);
                    const tip = `${pt.date} · ${pt.plays} plays · Revenue ${formatPeso(pt.revenue)} · Prizes ${formatPeso(pt.prizeCost)} · Expenses ${formatPeso(pt.expenses)} · Net ${formatPeso(pt.netProfit)}`;
                    return (
                      <g key={pt.date}>
                        <title>{tip}</title>
                        <rect
                          x={cx - 17}
                          y={138 - revH}
                          width="10"
                          height={revH}
                          rx="2"
                          fill="#0D9488"
                        />
                        <rect
                          x={cx - 5}
                          y={138 - prizeH}
                          width="10"
                          height={prizeH}
                          rx="2"
                          fill="#F59E0B"
                        />
                        <rect
                          x={cx + 7}
                          y={138 - netH}
                          width="10"
                          height={netH}
                          rx="2"
                          fill={pt.netProfit >= 0 ? '#059669' : '#DC2626'}
                        />
                        <text
                          x={cx}
                          y="156"
                          textAnchor="middle"
                          fontSize="10"
                          fill="#64748B"
                          fontFamily="ui-monospace, monospace"
                        >
                          {pt.date.slice(5)}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}
          </section>
        </div>
      ) : null}

      {/* Branch Performance Comparison (Owner / Consolidated) */}
      {canConsolidated && comparison.length > 0 && (
        <section className="rs-premium-card rs-iphone-card overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Branch Performance &amp; Live Status
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Revenue, prize costs, expenses, and legal permit status per store
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                  <th className="py-3 px-4">Branch</th>
                  <th className="py-3 px-4">Connectivity</th>
                  <th className="py-3 px-4">Legal Permit</th>
                  <th className="py-3 px-4 text-right">Plays</th>
                  <th className="py-3 px-4 text-right">Revenue</th>
                  <th className="py-3 px-4 text-right">Prize Cost</th>
                  <th className="py-3 px-4 text-right">Expenses</th>
                  <th className="py-3 px-4 text-right">Net P&amp;L</th>
                  <th className="py-3 px-4 text-right">Inventory</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {comparison.map((row) => (
                  <tr key={row.branchId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{row.branchName}</div>
                      <div className="text-xs text-slate-500">
                        {row.branchCode} · {row.status}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <span className={row.isOnline ? 'text-emerald-700 font-medium' : 'text-red-700 font-medium'}>
                        {row.isOnline ? 'Online' : 'Offline'}
                      </span>
                      <span className="text-slate-400"> · {row.activeDevices}/{row.totalDevices} tablets</span>
                    </td>
                    <td className="py-3 px-4 text-xs font-medium">
                      <span
                        className={
                          row.legalStatus === 'VERIFIED'
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                        }
                      >
                        {row.legalStatus === 'VERIFIED' ? 'Verified' : `${row.legalStatus} (Locked)`}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums">{row.plays}</td>
                    <td className="py-3 px-4 text-right tabular-nums font-medium">
                      {formatPeso(row.revenue)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-slate-600">
                      {formatPeso(row.prizeCost)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-slate-600">
                      {formatPeso(row.expenses)}
                    </td>
                    <td
                      className={`py-3 px-4 text-right tabular-nums font-semibold ${
                        row.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {formatPeso(row.netProfit)}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-slate-700">
                      {formatPeso(row.inventoryValue)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Alerts + Registered Tablets Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 rs-premium-card rs-iphone-card overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-slate-500" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Operational &amp; Security Alerts
              </h2>
            </div>
            {unreadAlerts.length > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                className="text-xs font-medium text-teal-700 hover:text-teal-800"
              >
                Mark all read
              </button>
            )}
          </div>
          <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {notifications.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 text-center">
                No active alerts. All branches are operating normally.
              </div>
            ) : (
              notifications.slice(0, 12).map((n) => (
                <div
                  key={n.id}
                  className={`p-4 flex items-start justify-between gap-4 ${
                    n.isRead ? 'opacity-65' : 'bg-white'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span
                        className={`font-semibold ${
                          n.severity === 'CRITICAL'
                            ? 'text-red-700'
                            : n.severity === 'WARNING'
                            ? 'text-amber-700'
                            : 'text-teal-700'
                        }`}
                      >
                        {n.severity}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-500">{n.branchName}</span>
                      <span className="text-slate-300">·</span>
                      <span className="text-slate-400 font-mono">{n.createdAt.slice(0, 16)}</span>
                    </div>
                    <div className="font-medium text-sm text-slate-900 mt-1">{n.title}</div>
                    <p className="text-xs text-slate-600 mt-0.5">{n.message}</p>
                  </div>
                  {!n.isRead && (
                    <button
                      type="button"
                      aria-label={`Mark alert "${n.title}" read`}
                      onClick={() => markNotificationRead(n.id)}
                      className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 shrink-0"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </section>

        <section className="lg:col-span-5 rs-premium-card rs-iphone-card overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
            <Tablet className="w-4 h-4 text-slate-500" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Registered Store Tablets
            </h2>
          </div>
          <div className="divide-y divide-slate-100">
            {devices.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 text-center">
                No tablets registered yet.
              </div>
            ) : (
              devices.map((d) => (
                <div key={d.id} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-sm text-slate-900 truncate">{d.deviceName}</div>
                    <div className="text-xs text-slate-500 mt-0.5 truncate">
                      {d.branchName} · <span className="font-mono">{d.deviceCode}</span>
                    </div>
                    {d.lastActivity && (
                      <div className="text-xs text-slate-400 mt-0.5 truncate">{d.lastActivity}</div>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-xs font-semibold ${
                        d.status === 'ACTIVE'
                          ? 'text-emerald-700'
                          : d.status === 'REVOKED'
                          ? 'text-red-700'
                          : 'text-slate-500'
                      }`}
                    >
                      {d.status}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                      {d.lastOnlineAt ? d.lastOnlineAt.slice(11, 16) : 'Never'}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Recent Transactions */}
      <section className="rs-premium-card rs-iphone-card overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Recent Roleta Sessions &amp; Redemptions
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                <th className="py-2.5 px-4">Session</th>
                <th className="py-2.5 px-4">Branch</th>
                <th className="py-2.5 px-4">Cashier</th>
                <th className="py-2.5 px-4">Method</th>
                <th className="py-2.5 px-4 text-right">Amount</th>
                <th className="py-2.5 px-4">Outcome</th>
                <th className="py-2.5 px-4">Redemption</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recentSessions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-slate-500">
                    No game sessions recorded yet.
                  </td>
                </tr>
              ) : (
                recentSessions.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-700">{s.sessionCode}</td>
                    <td className="py-2.5 px-4 text-slate-700">{s.branchName}</td>
                    <td className="py-2.5 px-4 text-slate-600">{s.cashierName}</td>
                    <td className="py-2.5 px-4 text-xs text-slate-600">{s.paymentMethod}</td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-medium">
                      {formatPeso(s.playPrice)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-900">{s.prizeName}</td>
                    <td className="py-2.5 px-4 text-xs font-medium">
                      <span
                        className={
                          s.redemptionStatus === 'REDEEMED'
                            ? 'text-emerald-700'
                            : s.redemptionStatus === 'PENDING'
                            ? 'text-amber-700'
                            : 'text-red-700'
                        }
                      >
                        {s.redemptionStatus}
                      </span>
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
