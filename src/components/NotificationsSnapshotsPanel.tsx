import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Camera,
  CheckCheck,
  CheckCircle2,
  Download,
  Info,
  RefreshCw,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest, getAuthToken } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type { AuthUser, BranchRecord } from '../shared/types.ts';

interface AlertItem {
  id: number;
  branchId: number | null;
  branchName: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  category: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

interface AlertCenterResponse {
  alerts: AlertItem[];
  counts: {
    total: number;
    unreadTotal: number;
    criticalUnread: number;
    warningUnread: number;
    infoUnread: number;
  };
  categories: Array<{ category: string; count: number }>;
}

type SnapshotType =
  | 'DAILY_EXECUTIVE'
  | 'WEEKLY_PNL'
  | 'MONTHLY_PNL'
  | 'INVENTORY_HEALTH'
  | 'BRANCH_COMPARISON';

interface SnapshotItem {
  id: number;
  reportType: SnapshotType;
  periodLabel: string;
  dateFrom: string;
  dateTo: string;
  branchId: number | null;
  branchName: string;
  triggerSource: 'MANUAL' | 'SCHEDULED';
  rowCount: number;
  summary: Record<string, number | string>;
  generatedByName: string;
  createdAt: string;
}

interface NotificationsSnapshotsPanelProps {
  mode: 'alerts' | 'snapshots';
  user: AuthUser;
  branches: BranchRecord[];
  selectedBranchId: number | null;
}

function php(val: unknown): string {
  const n = typeof val === 'number' ? val : Number(val ?? 0);
  if (!Number.isFinite(n)) return '₱0.00';
  const sign = n < 0 ? '-' : '';
  return `${sign}₱${Math.abs(n).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function NotificationsSnapshotsPanel({
  mode,
  user,
  branches,
  selectedBranchId,
}: NotificationsSnapshotsPanelProps) {
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Alert Center state
  const [alertData, setAlertData] = useState<AlertCenterResponse | null>(null);
  const [alertLoading, setAlertLoading] = useState(false);
  const [severityFilter, setSeverityFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [readFilter, setReadFilter] = useState<'all' | 'unread' | 'read'>('all');
  const [search, setSearch] = useState('');

  // Snapshots state
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  const [snapLoading, setSnapLoading] = useState(false);
  const [newSnapType, setNewSnapType] = useState<SnapshotType>('DAILY_EXECUTIVE');
  const [newSnapBranch, setNewSnapBranch] = useState<string>(
    selectedBranchId ? String(selectedBranchId) : ''
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const loadAlerts = useCallback(async () => {
    setAlertLoading(true);
    try {
      const params = new URLSearchParams({ status: readFilter });
      if (severityFilter) params.set('severity', severityFilter);
      if (categoryFilter) params.set('category', categoryFilter);
      if (selectedBranchId) params.set('branchId', String(selectedBranchId));
      if (search.trim()) params.set('search', search.trim());
      const res = await apiRequest<AlertCenterResponse>(`/api/alerts/center?${params.toString()}`);
      setAlertData(res);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to load alerts.' });
    } finally {
      setAlertLoading(false);
    }
  }, [readFilter, severityFilter, categoryFilter, selectedBranchId, search]);

  const loadSnapshots = useCallback(async () => {
    setSnapLoading(true);
    try {
      const res = await apiRequest<{ snapshots: SnapshotItem[] }>('/api/reports/snapshots');
      setSnapshots(res.snapshots);
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to load report snapshots.',
      });
    } finally {
      setSnapLoading(false);
    }
  }, []);

  useEffect(() => {
    if (mode === 'alerts') void loadAlerts();
    else void loadSnapshots();
  }, [mode, loadAlerts, loadSnapshots]);

  useLiveSync(['notifications', 'system'], () => {
    if (mode === 'alerts') void loadAlerts();
    else void loadSnapshots();
  });

  async function handleRunAlertScan() {
    setBusy('scan');
    setBanner(null);
    try {
      const res = await apiRequest<{
        failedAutomationAlerts: number;
        calendarAlerts: number;
        permitAlerts: number;
        cashVarianceAlerts: number;
        totalCreated: number;
      }>('/api/alerts/scan', { method: 'POST' });
      setBanner({
        kind: 'ok',
        text:
          res.totalCreated === 0
            ? 'Unified alert scan complete: no new alerts (existing alerts remain deduplicated).'
            : `Created ${res.totalCreated} new alert(s): ${res.failedAutomationAlerts} automation, ${res.calendarAlerts} calendar, ${res.permitAlerts} permit, ${res.cashVarianceAlerts} cash variance.`,
      });
      await loadAlerts();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Scan failed.' });
    } finally {
      setBusy(null);
    }
  }

  async function handleBulkMarkRead(ids?: number[]) {
    setBusy('read');
    setBanner(null);
    try {
      const body: Record<string, unknown> = {};
      if (ids && ids.length > 0) body.ids = ids;
      else {
        if (severityFilter) body.severity = severityFilter;
        if (categoryFilter) body.category = categoryFilter;
        if (selectedBranchId) body.branchId = selectedBranchId;
      }
      const res = await apiRequest<{ updated: number }>('/api/alerts/bulk-read', {
        method: 'POST',
        body,
      });
      if (!ids) {
        setBanner({ kind: 'ok', text: `Marked ${res.updated} alert(s) as read.` });
      }
      await loadAlerts();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Update failed.' });
    } finally {
      setBusy(null);
    }
  }

  async function handleCreateSnapshot() {
    setBusy('snap');
    setBanner(null);
    try {
      const res = await apiRequest<{ snapshot: SnapshotItem }>('/api/reports/snapshots', {
        method: 'POST',
        body: {
          reportType: newSnapType,
          branchId: newSnapBranch ? Number(newSnapBranch) : null,
          triggerSource: 'MANUAL',
        },
      });
      setBanner({
        kind: 'ok',
        text: `Saved snapshot #${res.snapshot.id}: ${res.snapshot.periodLabel} (${res.snapshot.rowCount} rows).`,
      });
      await loadSnapshots();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Snapshot failed.' });
    } finally {
      setBusy(null);
    }
  }

  async function handleDownloadSnapshot(snap: SnapshotItem) {
    setBusy(`dl-${snap.id}`);
    try {
      const token = getAuthToken();
      const resp = await fetch(`/api/reports/snapshots/${snap.id}/download.csv`, {
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!resp.ok) throw new Error('Failed to download snapshot CSV.');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `snapshot-${snap.id}-${snap.reportType.toLowerCase()}-${snap.dateFrom}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Download failed.' });
    } finally {
      setBusy(null);
    }
  }

  async function handleDeleteSnapshot(id: number) {
    setBusy(`del-${id}`);
    setBanner(null);
    try {
      await apiRequest(`/api/reports/snapshots/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setBanner({ kind: 'ok', text: `Deleted snapshot #${id}.` });
      await loadSnapshots();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Delete failed.' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      {banner && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg border text-xs font-medium ${
            banner.kind === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-0.5 rounded hover:bg-black/5 cursor-pointer"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {mode === 'alerts' ? (
        <>
          {/* 4 Clickable Severity KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => {
                setSeverityFilter('');
                setReadFilter(readFilter === 'unread' ? 'all' : 'unread');
              }}
              className={`text-left p-4 rounded-xl border bg-white cursor-pointer ${
                readFilter === 'unread' && !severityFilter
                  ? 'border-teal-500 ring-2 ring-teal-100'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="text-xs font-medium text-slate-500">Unread Alerts</div>
              <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">
                {alertData?.counts.unreadTotal ?? 0}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {alertData?.counts.total ?? 0} total in scope
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setSeverityFilter(severityFilter === 'CRITICAL' ? '' : 'CRITICAL');
                setReadFilter('unread');
              }}
              className={`text-left p-4 rounded-xl border bg-white cursor-pointer ${
                severityFilter === 'CRITICAL'
                  ? 'border-rose-500 ring-2 ring-rose-100'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="text-xs font-medium text-slate-500">Critical Unread</div>
              <div
                className={`text-2xl font-display font-bold mt-1 tabular-nums ${
                  (alertData?.counts.criticalUnread ?? 0) > 0 ? 'text-rose-600' : 'text-slate-900'
                }`}
              >
                {alertData?.counts.criticalUnread ?? 0}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">Immediate attention</div>
            </button>

            <button
              type="button"
              onClick={() => {
                setSeverityFilter(severityFilter === 'WARNING' ? '' : 'WARNING');
                setReadFilter('unread');
              }}
              className={`text-left p-4 rounded-xl border bg-white cursor-pointer ${
                severityFilter === 'WARNING'
                  ? 'border-amber-500 ring-2 ring-amber-100'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="text-xs font-medium text-slate-500">Warnings Unread</div>
              <div
                className={`text-2xl font-display font-bold mt-1 tabular-nums ${
                  (alertData?.counts.warningUnread ?? 0) > 0 ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {alertData?.counts.warningUnread ?? 0}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">Review soon</div>
            </button>

            <button
              type="button"
              onClick={() => {
                setSeverityFilter(severityFilter === 'INFO' ? '' : 'INFO');
                setReadFilter('unread');
              }}
              className={`text-left p-4 rounded-xl border bg-white cursor-pointer ${
                severityFilter === 'INFO'
                  ? 'border-sky-500 ring-2 ring-sky-100'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="text-xs font-medium text-slate-500">Info Unread</div>
              <div className="text-2xl font-display font-bold text-sky-700 mt-1 tabular-nums">
                {alertData?.counts.infoUnread ?? 0}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">Reminders &amp; digests</div>
            </button>
          </div>

          {/* Filters + Actions */}
          <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 flex-1">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search alerts..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                />
              </div>
              <select
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value)}
                className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white"
              >
                <option value="">All severities</option>
                <option value="CRITICAL">Critical</option>
                <option value="WARNING">Warning</option>
                <option value="INFO">Info</option>
              </select>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white"
              >
                <option value="">All categories</option>
                {(alertData?.categories ?? []).map((c) => (
                  <option key={c.category} value={c.category}>
                    {c.category} ({c.count})
                  </option>
                ))}
              </select>
              <select
                value={readFilter}
                onChange={(e) => setReadFilter(e.target.value as 'all' | 'unread' | 'read')}
                className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white"
              >
                <option value="all">All alerts</option>
                <option value="unread">Unread only</option>
                <option value="read">Read only</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleRunAlertScan()}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" />
                {busy === 'scan' ? 'Scanning...' : 'Run Alert Scan'}
              </button>
              <button
                type="button"
                onClick={() => void handleBulkMarkRead()}
                disabled={busy !== null || (alertData?.counts.unreadTotal ?? 0) === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium disabled:opacity-40 cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                Mark Filtered Read
              </button>
              <button
                type="button"
                onClick={() => void loadAlerts()}
                className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                aria-label="Refresh alerts"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${alertLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* Alerts List */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {!alertData || alertData.alerts.length === 0 ? (
              <div className="py-12 text-center text-sm text-slate-500">
                No alerts match your current filters.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {alertData.alerts.map((a) => (
                  <div
                    key={a.id}
                    className={`px-4 py-3 flex items-start justify-between gap-3 ${
                      a.isRead ? 'bg-white opacity-75' : 'bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {a.severity === 'CRITICAL' ? (
                        <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      ) : a.severity === 'WARNING' ? (
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      ) : (
                        <Info className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-semibold text-slate-900">{a.title}</span>
                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                            {a.category}
                          </span>
                          <span className="text-[10px] text-slate-400">{a.branchName}</span>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">{a.message}</p>
                        <div className="text-[10px] text-slate-400 mt-1 tabular-nums">
                          {a.createdAt}
                        </div>
                      </div>
                    </div>
                    {!a.isRead ? (
                      <button
                        type="button"
                        onClick={() => void handleBulkMarkRead([a.id])}
                        disabled={busy !== null}
                        className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 shrink-0 cursor-pointer"
                      >
                        Mark Read
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 shrink-0">
                        <CheckCircle2 className="w-3 h-3" /> Read
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          {/* Generate Snapshot Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Snapshot Type
                </label>
                <select
                  value={newSnapType}
                  onChange={(e) => setNewSnapType(e.target.value as SnapshotType)}
                  className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                >
                  <option value="DAILY_EXECUTIVE">Daily Executive (Today)</option>
                  <option value="WEEKLY_PNL">Weekly P&amp;L (7 Days)</option>
                  <option value="MONTHLY_PNL">Monthly P&amp;L (This Month)</option>
                  <option value="BRANCH_COMPARISON">Branch Comparison (30 Days)</option>
                  <option value="INVENTORY_HEALTH">Inventory Health (Current Stock)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Branch Scope
                </label>
                <select
                  value={newSnapBranch}
                  onChange={(e) => setNewSnapBranch(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                >
                  {(user.role === 'OWNER' || user.canViewConsolidated) && (
                    <option value="">All Branches (Consolidated)</option>
                  )}
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadSnapshots()}
                className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                aria-label="Refresh snapshots"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${snapLoading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => void handleCreateSnapshot()}
                disabled={busy !== null}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                {busy === 'snap' ? 'Generating...' : 'Save Immutable Snapshot'}
              </button>
            </div>
          </div>

          {/* Saved Snapshots Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {snapshots.length === 0 ? (
              <div className="py-12 text-center text-sm text-slate-500">
                No report snapshots saved yet. Click <strong>Save Immutable Snapshot</strong> to
                archive a point-in-time CSV record.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Snapshot</th>
                      <th className="px-3 py-2.5 font-semibold">Scope</th>
                      <th className="px-3 py-2.5 font-semibold">Frozen KPIs</th>
                      <th className="px-3 py-2.5 font-semibold">Created</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {snapshots.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{s.periodLabel}</div>
                          <div className="text-[10px] text-slate-400">
                            #{s.id} · {s.triggerSource} · {s.rowCount} row(s)
                          </div>
                        </td>
                        <td className="px-3 py-3 text-slate-600 whitespace-nowrap">
                          {s.branchName}
                        </td>
                        <td className="px-3 py-3 tabular-nums text-slate-700">
                          {s.reportType === 'INVENTORY_HEALTH' ? (
                            <span>
                              {String(s.summary.totalUnits ?? 0)} units · Value{' '}
                              <strong>{php(s.summary.stockValue)}</strong> ·{' '}
                              {String(s.summary.lowStockSkus ?? 0)} low /{' '}
                              {String(s.summary.outOfStockSkus ?? 0)} out
                            </span>
                          ) : (
                            <span>
                              Rev <strong>{php(s.summary.revenue)}</strong> · Net{' '}
                              <strong
                                className={
                                  Number(s.summary.netProfit ?? 0) < 0
                                    ? 'text-rose-600'
                                    : 'text-emerald-700'
                                }
                              >
                                {php(s.summary.netProfit)}
                              </strong>{' '}
                              · {String(s.summary.plays ?? 0)} play(s)
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap text-slate-500 tabular-nums">
                          <div>{s.createdAt}</div>
                          <div className="text-[10px] text-slate-400">{s.generatedByName}</div>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleDownloadSnapshot(s)}
                              disabled={busy !== null}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-medium cursor-pointer"
                            >
                              <Download className="w-3 h-3" /> CSV
                            </button>
                            {user.role === 'OWNER' &&
                              (confirmDeleteId === s.id ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteSnapshot(s.id)}
                                    className="px-2 py-1 rounded-md bg-rose-600 text-white font-semibold cursor-pointer"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-600 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(s.id)}
                                  className="p-1 rounded-md border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 cursor-pointer"
                                  aria-label={`Delete snapshot ${s.id}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
