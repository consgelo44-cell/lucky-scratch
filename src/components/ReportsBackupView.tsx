import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, FileText, Database, ShieldCheck, BookOpen, Bell, Camera } from 'lucide-react';
import { apiRequest, downloadAuthorizedFile, setAuthToken } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type { AuditLogRecord, AuthUser, BranchRecord } from '../shared/types.ts';
import { NotificationsSnapshotsPanel } from './NotificationsSnapshotsPanel.tsx';

interface ReportsBackupViewProps {
  user: AuthUser;
  branches: BranchRecord[];
  selectedBranchId: number | null;
  isDemoData: boolean;
  onAfterProductionReset: (token: string, user: AuthUser) => void;
}

type ReportType = 'SALES' | 'PNL' | 'CASH_RECONCILIATION' | 'INVENTORY' | 'EXPENSES';

export function ReportsBackupView({
  user,
  branches,
  selectedBranchId,
  isDemoData,
  onAfterProductionReset,
}: ReportsBackupViewProps) {
  const [tab, setTab] = useState<'reports' | 'snapshots' | 'alerts' | 'backup' | 'audit' | 'docs'>('reports');
  const [reportType, setReportType] = useState<ReportType>('SALES');
  const [branchFilter, setBranchFilter] = useState<string>(
    selectedBranchId ? String(selectedBranchId) : ''
  );
  const [paymentFilter, setPaymentFilter] = useState<string>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [reportData, setReportData] = useState<{
    title: string;
    headers: string[];
    rows: unknown[][];
  } | null>(null);
  const [auditLogs, setAuditLogs] = useState<
    Array<AuditLogRecord & { userRole?: string; branchName?: string }>
  >([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditPage, setAuditPage] = useState(1);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditBranch, setAuditBranch] = useState('');
  const [restoreJson, setRestoreJson] = useState('');
  const [resetEmail, setResetEmail] = useState('');
  const [resetName, setResetName] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  function buildQueryString() {
    const params = new URLSearchParams();
    params.set('type', reportType);
    if (branchFilter) params.set('branchId', branchFilter);
    if (paymentFilter) params.set('paymentMethod', paymentFilter);
    if (dateFrom) params.set('dateFrom', dateFrom);
    if (dateTo) params.set('dateTo', dateTo);
    return params.toString();
  }

  async function loadReport() {
    setError(null);
    try {
      const res = await apiRequest<{ title: string; headers: string[]; rows: unknown[][] }>(
        `/api/reports/data?${buildQueryString()}`
      );
      setReportData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load report.');
    }
  }

  useEffect(() => {
    loadReport();
  }, [reportType, branchFilter, paymentFilter, dateFrom, dateTo]);

  async function loadAuditLogs() {
    if (user.role !== 'OWNER') return;
    try {
      const params = new URLSearchParams();
      params.set('page', String(auditPage));
      params.set('pageSize', '50');
      if (auditSearch.trim()) params.set('search', auditSearch.trim());
      if (auditBranch) params.set('branchId', auditBranch);
      const res = await apiRequest<{
        logs: Array<AuditLogRecord & { userRole?: string; branchName?: string }>;
        total?: number;
      }>(`/api/audit-logs?${params.toString()}`);
      setAuditLogs(res.logs);
      setAuditTotal(res.total ?? res.logs.length);
    } catch {
      // Ignore transient refresh errors
    }
  }

  useEffect(() => {
    if (tab === 'audit' && user.role === 'OWNER') {
      void loadAuditLogs();
    }
  }, [tab, auditPage, auditSearch, auditBranch]);

  useLiveSync(['play', 'finance', 'inventory', 'legal', 'games', 'branches', 'system'], () => {
    if (tab === 'reports') {
      void loadReport();
    } else if (tab === 'audit' && user.role === 'OWNER') {
      void loadAuditLogs();
    }
  });

  async function handleExport(format: 'csv' | 'pdf') {
    setError(null);
    try {
      await downloadAuthorizedFile(
        `/api/reports/export.${format}?${buildQueryString()}`,
        `roletang_swerte_${reportType.toLowerCase()}.${format}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}.`);
    }
  }

  async function handleRestoreSnapshot(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const parsed = JSON.parse(restoreJson);
      await apiRequest('/api/system/restore', {
        method: 'POST',
        body: parsed,
      });
      setFeedback('Database snapshot restored successfully.');
      setRestoreJson('');
      loadReport();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid backup JSON or restore failed.');
    }
  }

  async function handleProductionReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>(
        '/api/system/reset-production',
        {
          method: 'POST',
          body: { email: resetEmail, fullName: resetName, password: resetPassword },
        }
      );
      setAuthToken(res.token);
      onAfterProductionReset(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset to clean production state.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Reports, Exports &amp; System Backups
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Filter operational reports, export CSV/PDF files, and manage database backups.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Reports sections"
          className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
        >
          {[
            { id: 'reports', label: 'Reports & Exports', icon: FileSpreadsheet },
            { id: 'snapshots', label: 'Snapshots', icon: Camera },
            { id: 'alerts', label: 'Alert Center', icon: Bell },
            ...(user.role === 'OWNER'
              ? [
                  { id: 'backup', label: 'Backup & Restore', icon: Database },
                  { id: 'audit', label: 'Audit Logs', icon: ShieldCheck },
                ]
              : []),
            { id: 'docs', label: 'Deployment & Guide', icon: BookOpen },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id as typeof tab)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm">
          {error}
        </div>
      )}
      {feedback && (
        <div role="status" className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm">
          {feedback}
        </div>
      )}

      {tab === 'snapshots' && (
        <NotificationsSnapshotsPanel
          mode="snapshots"
          user={user}
          branches={branches}
          selectedBranchId={selectedBranchId}
        />
      )}

      {tab === 'alerts' && (
        <NotificationsSnapshotsPanel
          mode="alerts"
          user={user}
          branches={branches}
          selectedBranchId={selectedBranchId}
        />
      )}

      {tab === 'reports' && (
        <div className="space-y-4">
          <section className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="rep-type" className="block text-xs font-medium text-slate-700 mb-1">
                Report Type
              </label>
              <select
                id="rep-type"
                value={reportType}
                onChange={(e) => setReportType(e.target.value as ReportType)}
                className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
              >
                <option value="SALES">Sales &amp; Game Sessions</option>
                <option value="PNL">Profit &amp; Loss by Branch</option>
                <option value="CASH_RECONCILIATION">Cash Reconciliation</option>
                <option value="INVENTORY">Inventory Valuation</option>
                <option value="EXPENSES">Branch Expenses</option>
              </select>
            </div>
            <div>
              <label htmlFor="rep-br" className="block text-xs font-medium text-slate-700 mb-1">
                Branch
              </label>
              <select
                id="rep-br"
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
              >
                {(user.role === 'OWNER' || user.canViewConsolidated) && (
                  <option value="">All Branches</option>
                )}
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="rep-pay" className="block text-xs font-medium text-slate-700 mb-1">
                Payment Method
              </label>
              <select
                id="rep-pay"
                value={paymentFilter}
                onChange={(e) => setPaymentFilter(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
              >
                <option value="">All Methods</option>
                <option value="CASH">Cash</option>
                <option value="GCASH">GCash</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
            <div>
              <label htmlFor="rep-from" className="block text-xs font-medium text-slate-700 mb-1">
                From Date
              </label>
              <input
                id="rep-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
            <div>
              <label htmlFor="rep-to" className="block text-xs font-medium text-slate-700 mb-1">
                To Date
              </label>
              <input
                id="rep-to"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={() => handleExport('csv')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
              <button
                type="button"
                onClick={() => handleExport('pdf')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Export PDF</span>
              </button>
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold text-slate-900">
              {reportData?.title ?? 'Report Preview'} ({reportData?.rows.length ?? 0} rows)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                    {reportData?.headers.map((h, i) => (
                      <th key={i} className="py-2.5 px-4 whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!reportData || reportData.rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={reportData?.headers.length ?? 5}
                        className="py-8 text-center text-slate-500"
                      >
                        No records match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    reportData.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-slate-50/70">
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="py-2.5 px-4 tabular-nums whitespace-nowrap">
                            {cell === null || cell === undefined ? '—' : String(cell)}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {tab === 'backup' && user.role === 'OWNER' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Download Database Backups
            </h2>
            <p className="text-xs text-slate-600">
              Export a full portable JSON snapshot or raw SQLite database file for off-site archival.
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() =>
                  downloadAuthorizedFile('/api/system/backup.json', 'roletang_swerte_backup.json')
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium"
              >
                <Download className="w-4 h-4" />
                <span>Download JSON Snapshot</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadAuthorizedFile('/api/system/backup.db', 'roletang_swerte_backup.db')
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-800"
              >
                <Database className="w-4 h-4" />
                <span>Download SQLite .db File</span>
              </button>
            </div>

            <form onSubmit={handleRestoreSnapshot} className="pt-4 border-t border-slate-200 space-y-3">
              <label htmlFor="restore-json" className="block text-xs font-semibold text-slate-800">
                Restore from JSON Backup Snapshot
              </label>
              <textarea
                id="restore-json"
                rows={5}
                required
                value={restoreJson}
                onChange={(e) => setRestoreJson(e.target.value)}
                placeholder='Paste exported {"version":1,"tables":{...}} backup JSON here...'
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
              >
                Verify &amp; Restore Database
              </button>
            </form>
          </section>

          <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Production Initialization {isDemoData ? '(Demo Data Currently Active)' : ''}
            </h2>
            <p className="text-xs text-slate-600">
              Clear all sample demo transactions and start a clean production database with your own
              Owner credentials. Paid play will start locked until you record and verify your legal permits.
            </p>
            <form onSubmit={handleProductionReset} className="space-y-3">
              <div>
                <label htmlFor="rst-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Production Owner Full Name
                </label>
                <input
                  id="rst-name"
                  required
                  value={resetName}
                  onChange={(e) => setResetName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label htmlFor="rst-email" className="block text-xs font-medium text-slate-700 mb-1">
                  Production Owner Email
                </label>
                <input
                  id="rst-email"
                  type="email"
                  required
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label htmlFor="rst-pw" className="block text-xs font-medium text-slate-700 mb-1">
                  Production Owner Password (min 8 chars)
                </label>
                <input
                  id="rst-pw"
                  type="password"
                  minLength={8}
                  required
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-medium"
              >
                Reset to Clean Production State
              </button>
            </form>
          </section>
        </div>
      )}

      {tab === 'audit' && user.role === 'OWNER' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Immutable Security &amp; Operations Audit Log ({auditTotal.toLocaleString()})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Before/after records of administrative, financial, and account changes
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                aria-label="Search audit logs"
                value={auditSearch}
                onChange={(e) => {
                  setAuditSearch(e.target.value);
                  setAuditPage(1);
                }}
                placeholder="Search action, user, or details..."
                className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs w-56"
              />
              <select
                aria-label="Filter audit logs by branch"
                value={auditBranch}
                onChange={(e) => {
                  setAuditBranch(e.target.value);
                  setAuditPage(1);
                }}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
              >
                <option value="">All Branches</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                  <th className="py-2.5 px-4">Timestamp</th>
                  <th className="py-2.5 px-4">User &amp; Role</th>
                  <th className="py-2.5 px-4">Branch</th>
                  <th className="py-2.5 px-4">Action</th>
                  <th className="py-2.5 px-4">Entity</th>
                  <th className="py-2.5 px-4">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      No audit records match your filters.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((l) => (
                    <tr key={l.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                        {l.createdAt}
                      </td>
                      <td className="py-2.5 px-4 text-slate-800 whitespace-nowrap">
                        <div className="font-medium">{l.userName}</div>
                        {l.userRole && (
                          <div className="text-[10px] font-mono text-slate-500">{l.userRole}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                        {l.branchName ?? 'Global'}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-teal-800 whitespace-nowrap">
                        {l.action}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                        {l.entityType} {l.entityId ? `#${l.entityId}` : ''}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">{l.details}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {auditTotal > 50 && (
            <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs">
              <button
                type="button"
                disabled={auditPage <= 1}
                onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50"
              >
                Previous
              </button>
              <span className="text-slate-600 tabular-nums">
                Page {auditPage} of {Math.max(1, Math.ceil(auditTotal / 50))}
              </span>
              <button
                type="button"
                disabled={auditPage >= Math.ceil(auditTotal / 50)}
                onClick={() => setAuditPage((p) => p + 1)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50"
              >
                Next
              </button>
            </div>
          )}
        </section>
      )}

      {tab === 'docs' && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 text-sm text-slate-700 leading-relaxed">
          <h2 className="font-display text-lg font-bold text-slate-900">
            Deployment, Backup &amp; Multi-Branch Operations Guide
          </h2>
          <div>
            <h3 className="font-semibold text-slate-900">1. Environment Variables</h3>
            <p className="text-xs text-slate-600 mt-1">
              Set <code className="font-mono bg-slate-100 px-1 rounded">SESSION_SECRET</code> (strong random string),{' '}
              <code className="font-mono bg-slate-100 px-1 rounded">NODE_ENV=production</code>,{' '}
              <code className="font-mono bg-slate-100 px-1 rounded">ENABLE_DEMO_MODE=false</code>, and{' '}
              <code className="font-mono bg-slate-100 px-1 rounded">DB_PATH=/var/data/roletang_swerte.db</code> on a persistent volume.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900">2. Production Launch Steps</h3>
            <p className="text-xs text-slate-600 mt-1">
              Run <code className="font-mono bg-slate-100 px-1 rounded">npm run build</code> then{' '}
              <code className="font-mono bg-slate-100 px-1 rounded">npm start</code>. Before enabling paid play at any branch:
              (a) create your Branches &amp; individual Manager/Cashier accounts, (b) add Products &amp; stock levels,
              (c) record and verify your Legal Authorization permits in <strong>Legal &amp; Roleta Rules</strong>, and
              (d) test a Cash Session opening and closing cycle.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900">3. Backup &amp; Restore Routine</h3>
            <p className="text-xs text-slate-600 mt-1">
              Use the <strong>Backup &amp; Restore</strong> tab daily to download either a portable JSON snapshot or
              raw SQLite <code className="font-mono bg-slate-100 px-1 rounded">.db</code> checkpointed copy. Store backups
              off-site. Restoring a JSON snapshot validates all foreign keys before committing.
            </p>
          </div>
        </section>
      )}
    </div>
  );
}
