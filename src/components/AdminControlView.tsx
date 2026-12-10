import React, { useCallback, useEffect, useState } from 'react';
import {
  Download,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
  MailCheck,
  MailWarning,
  X,
  Zap,
} from 'lucide-react';
import { apiRequest, downloadAuthorizedFile, formatPeso } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type { AuthUser, BranchRecord } from '../shared/types.ts';
import { AutomationEnginePanel } from './AutomationEnginePanel.tsx';

interface AdminTransactionRow {
  id: number;
  sessionCode: string;
  paymentId: number;
  transactionRef: string;
  branchId: number;
  branchCode: string;
  branchName: string;
  gameName: string;
  cashierName: string;
  amount: number;
  paymentMethod: string;
  paymentStatus: string;
  prizeName: string;
  prizeCost: number;
  isConsolation: boolean;
  redemptionId: number;
  redemptionStatus: string;
  redeemedAt: string | null;
  refundReason: string | null;
  refundedAt: string | null;
  createdAt: string;
}

interface LoginAuditRow {
  id: number;
  email: string;
  userId: number | null;
  success: boolean;
  reason: string;
  ipAddress: string;
  createdAt: string;
}

interface AdminSettings {
  businessName: string;
  currencyCode: 'PHP' | 'USD' | 'SGD' | 'EUR';
  timezone: string;
  defaultSpinPrice: number;
  lowStockThreshold: number;
  passwordMinLength: number;
  sessionTimeoutHours: number;
  lockoutMaxAttempts: number;
  lockoutDurationMinutes: number;
  supportEmail: string;
  supportPhone: string;
  smtpConfigured: boolean;
  emergencyPaused: boolean;
  emergencyPauseReason: string;
}

interface AdminControlViewProps {
  mode: 'transactions' | 'settings';
  user: AuthUser;
  branches: BranchRecord[];
  selectedBranchId: number | null;
  onSettingsUpdated?: () => void;
}

export function AdminControlView({
  mode,
  user,
  branches,
  selectedBranchId,
  onSettingsUpdated,
}: AdminControlViewProps) {
  const isOwner = user.role === 'OWNER';
  const canConsolidated = isOwner || user.canViewConsolidated;

  // Transactions state
  const [txRows, setTxRows] = useState<AdminTransactionRow[]>([]);
  const [txTotal, setTxTotal] = useState(0);
  const [txPage, setTxPage] = useState(1);
  const [txSearch, setTxSearch] = useState('');
  const [txBranch, setTxBranch] = useState<string>(selectedBranchId ? String(selectedBranchId) : '');
  const [txPayStatus, setTxPayStatus] = useState('');
  const [txRedStatus, setTxRedStatus] = useState('');
  const [txMethod, setTxMethod] = useState('');
  const [txFrom, setTxFrom] = useState('');
  const [txTo, setTxTo] = useState('');
  const [txLoading, setTxLoading] = useState(false);

  // Refund modal state
  const [refundTarget, setRefundTarget] = useState<AdminTransactionRow | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [refundSubmitting, setRefundSubmitting] = useState(false);

  // Settings state
  const [settingsTab, setSettingsTab] = useState<'general' | 'automation' | 'logins'>('general');
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [changeReason, setChangeReason] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);

  // Login audits state
  const [loginRows, setLoginRows] = useState<LoginAuditRow[]>([]);
  const [loginTotal, setLoginTotal] = useState(0);
  const [failedLast24h, setFailedLast24h] = useState(0);
  const [loginPage, setLoginPage] = useState(1);
  const [loginSearch, setLoginSearch] = useState('');
  const [loginSuccessFilter, setLoginSuccessFilter] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setTxBranch(selectedBranchId ? String(selectedBranchId) : '');
    setTxPage(1);
  }, [selectedBranchId]);

  const loadTransactions = useCallback(async (silent = false) => {
    if (!silent) {
      setTxLoading(true);
      setError(null);
    }
    try {
      const params = new URLSearchParams();
      params.set('page', String(txPage));
      params.set('pageSize', '25');
      if (txSearch.trim()) params.set('search', txSearch.trim());
      if (txBranch) params.set('branchId', txBranch);
      if (txPayStatus) params.set('paymentStatus', txPayStatus);
      if (txRedStatus) params.set('redemptionStatus', txRedStatus);
      if (txMethod) params.set('paymentMethod', txMethod);
      if (txFrom) params.set('dateFrom', txFrom);
      if (txTo) params.set('dateTo', txTo);

      const res = await apiRequest<{
        transactions: AdminTransactionRow[];
        total: number;
        page: number;
      }>(`/api/admin/transactions?${params.toString()}`);
      setTxRows(res.transactions);
      setTxTotal(res.total);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Unable to load transactions.');
      }
    } finally {
      if (!silent) setTxLoading(false);
    }
  }, [txPage, txSearch, txBranch, txPayStatus, txRedStatus, txMethod, txFrom, txTo]);

  const loadSettings = useCallback(async () => {
    if (!isOwner) return;
    setError(null);
    try {
      const res = await apiRequest<{ settings: AdminSettings }>('/api/admin/settings');
      setSettings(res.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load system settings.');
    }
  }, [isOwner]);

  const loadLoginAudits = useCallback(async () => {
    if (!isOwner) return;
    setLoginLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('page', String(loginPage));
      params.set('pageSize', '30');
      if (loginSearch.trim()) params.set('search', loginSearch.trim());
      if (loginSuccessFilter) params.set('success', loginSuccessFilter);
      const res = await apiRequest<{
        audits: LoginAuditRow[];
        total: number;
        failedLast24h: number;
      }>(`/api/admin/login-audits?${params.toString()}`);
      setLoginRows(res.audits);
      setLoginTotal(res.total);
      setFailedLast24h(res.failedLast24h);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load login history.');
    } finally {
      setLoginLoading(false);
    }
  }, [isOwner, loginPage, loginSearch, loginSuccessFilter]);

  useEffect(() => {
    setError(null);
    setFeedback(null);
    if (mode === 'transactions') {
      void loadTransactions();
    } else if (isOwner) {
      void loadSettings();
      if (settingsTab === 'logins') {
        void loadLoginAudits();
      }
    }
  }, [mode, isOwner, settingsTab, loadTransactions, loadSettings, loadLoginAudits]);

  useLiveSync(['play', 'finance', 'system'], () => {
    if (mode === 'transactions') {
      void loadTransactions(true);
    }
  });

  async function handleExportTransactionsCsv() {
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('type', 'SALES');
      if (txBranch) params.set('branchId', txBranch);
      if (txMethod) params.set('paymentMethod', txMethod);
      if (txFrom) params.set('dateFrom', txFrom);
      if (txTo) params.set('dateTo', txTo);
      await downloadAuthorizedFile(
        `/api/reports/export.csv?${params.toString()}`,
        'roletang_swerte_transactions.csv'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export CSV.');
    }
  }

  async function handleConfirmRefund(e: React.FormEvent) {
    e.preventDefault();
    if (!refundTarget) return;
    if (refundReason.trim().length < 5) {
      setError('Please enter a refund reason of at least 5 characters.');
      return;
    }
    setRefundSubmitting(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/payments/${refundTarget.paymentId}/refund`, {
        method: 'POST',
        body: { reason: refundReason.trim() },
      });
      setFeedback(`Refund recorded for ${refundTarget.transactionRef} (${formatPeso(refundTarget.amount)}).`);
      setRefundTarget(null);
      setRefundReason('');
      await loadTransactions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process refund.');
    } finally {
      setRefundSubmitting(false);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setSavingSettings(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; updatedCount: number; settings: AdminSettings }>(
        '/api/admin/settings',
        {
          method: 'PATCH',
          body: {
            businessName: settings.businessName,
            currencyCode: settings.currencyCode,
            timezone: settings.timezone,
            defaultSpinPrice: Number(settings.defaultSpinPrice),
            lowStockThreshold: Number(settings.lowStockThreshold),
            passwordMinLength: Number(settings.passwordMinLength),
            sessionTimeoutHours: Number(settings.sessionTimeoutHours),
            lockoutMaxAttempts: Number(settings.lockoutMaxAttempts),
            lockoutDurationMinutes: Number(settings.lockoutDurationMinutes),
            supportEmail: settings.supportEmail,
            supportPhone: settings.supportPhone,
            reason: changeReason.trim() || undefined,
          },
        }
      );
      setSettings(res.settings);
      setChangeReason('');
      setFeedback(
        res.updatedCount > 0
          ? `Saved ${res.updatedCount} setting ${res.updatedCount === 1 ? 'change' : 'changes'} to the audit log.`
          : 'No changes detected.'
      );
      onSettingsUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSavingSettings(false);
    }
  }

  if (mode === 'transactions') {
    const totalPages = Math.max(1, Math.ceil(txTotal / 25));
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900">
              Transactions &amp; Redemptions
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Search verified paid spins, prize releases, payment statuses, and audited refunds.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadTransactions()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={handleExportTransactionsCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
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

        <section className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="sm:col-span-2">
            <label htmlFor="tx-search" className="block text-xs font-medium text-slate-700 mb-1">
              Search Reference, Session, Prize, Cashier, or Branch
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="tx-search"
                type="text"
                value={txSearch}
                onChange={(e) => {
                  setTxSearch(e.target.value);
                  setTxPage(1);
                }}
                placeholder="e.g. TXN-..., RS-..., Candy, cashier name"
                className="w-full pl-8 pr-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
          </div>

          <div>
            <label htmlFor="tx-branch" className="block text-xs font-medium text-slate-700 mb-1">
              Branch
            </label>
            <select
              id="tx-branch"
              value={txBranch}
              onChange={(e) => {
                setTxBranch(e.target.value);
                setTxPage(1);
              }}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
            >
              {canConsolidated && <option value="">All Branches</option>}
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="tx-method" className="block text-xs font-medium text-slate-700 mb-1">
              Payment Method
            </label>
            <select
              id="tx-method"
              value={txMethod}
              onChange={(e) => {
                setTxMethod(e.target.value);
                setTxPage(1);
              }}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
            >
              <option value="">All Methods</option>
              <option value="CASH">Cash</option>
              <option value="GCASH">GCash</option>
              <option value="OTHER">Other</option>
            </select>
          </div>

          <div>
            <label htmlFor="tx-pstatus" className="block text-xs font-medium text-slate-700 mb-1">
              Payment Status
            </label>
            <select
              id="tx-pstatus"
              value={txPayStatus}
              onChange={(e) => {
                setTxPayStatus(e.target.value);
                setTxPage(1);
              }}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
            >
              <option value="">All Statuses</option>
              <option value="COMPLETED">Completed</option>
              <option value="REFUNDED">Refunded</option>
              <option value="PENDING">Pending</option>
              <option value="FAILED">Failed</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>

          <div>
            <label htmlFor="tx-rstatus" className="block text-xs font-medium text-slate-700 mb-1">
              Redemption Status
            </label>
            <select
              id="tx-rstatus"
              value={txRedStatus}
              onChange={(e) => {
                setTxRedStatus(e.target.value);
                setTxPage(1);
              }}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
            >
              <option value="">All Redemptions</option>
              <option value="PENDING">Pending</option>
              <option value="REDEEMED">Redeemed</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>

          <div>
            <label htmlFor="tx-from" className="block text-xs font-medium text-slate-700 mb-1">
              From Date
            </label>
            <input
              id="tx-from"
              type="date"
              value={txFrom}
              onChange={(e) => {
                setTxFrom(e.target.value);
                setTxPage(1);
              }}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
            />
          </div>

          <div>
            <label htmlFor="tx-to" className="block text-xs font-medium text-slate-700 mb-1">
              To Date
            </label>
            <input
              id="tx-to"
              type="date"
              value={txTo}
              onChange={(e) => {
                setTxTo(e.target.value);
                setTxPage(1);
              }}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
            />
          </div>
        </section>

        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="font-display text-sm font-semibold text-slate-900">
              Ledger Records ({txTotal.toLocaleString()})
            </span>
            <span className="tabular-nums">
              Page {txPage} of {totalPages}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                  <th className="py-2.5 px-4">Date / Ref</th>
                  <th className="py-2.5 px-4">Branch &amp; Cashier</th>
                  <th className="py-2.5 px-4">Game &amp; Reward</th>
                  <th className="py-2.5 px-4 text-right">Amount</th>
                  <th className="py-2.5 px-4 text-right">Prize Cost</th>
                  <th className="py-2.5 px-4">Payment</th>
                  <th className="py-2.5 px-4">Redemption</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {txLoading && txRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      Loading transactions...
                    </td>
                  </tr>
                ) : txRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500">
                      No transactions match your current filters.
                    </td>
                  </tr>
                ) : (
                  txRows.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <div className="font-mono font-medium text-slate-800">{row.transactionRef}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {row.createdAt.slice(0, 16)} · {row.sessionCode}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <div className="font-medium text-slate-800">{row.branchName}</div>
                        <div className="text-[11px] text-slate-500">{row.cashierName}</div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900">
                          {row.prizeName}{' '}
                          <span className="text-[11px] font-normal text-slate-500">
                            ({row.isConsolation ? 'Consolation' : 'Major'})
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500">{row.gameName}</div>
                        {row.refundReason && (
                          <div className="text-[11px] text-red-700 mt-0.5">
                            Refund reason: {row.refundReason}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums font-medium text-slate-900 whitespace-nowrap">
                        {formatPeso(row.amount)}
                      </td>
                      <td className="py-2.5 px-4 text-right tabular-nums text-slate-600 whitespace-nowrap">
                        {formatPeso(row.prizeCost)}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <div
                          className={`font-semibold ${
                            row.paymentStatus === 'COMPLETED'
                              ? 'text-emerald-700'
                              : row.paymentStatus === 'REFUNDED'
                              ? 'text-red-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {row.paymentStatus}
                        </div>
                        <div className="text-[11px] text-slate-500">{row.paymentMethod}</div>
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            row.redemptionStatus === 'REDEEMED'
                              ? 'text-emerald-700'
                              : row.redemptionStatus === 'PENDING'
                              ? 'text-amber-700'
                              : 'text-red-700'
                          }`}
                        >
                          {row.redemptionStatus}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {row.paymentStatus === 'COMPLETED' ? (
                          <button
                            type="button"
                            onClick={() => {
                              setRefundTarget(row);
                              setRefundReason('');
                              setError(null);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-red-200 text-red-700 hover:bg-red-50 text-[11px] font-medium"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Refund</span>
                          </button>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs">
              <button
                type="button"
                disabled={txPage <= 1}
                onClick={() => setTxPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Previous</span>
              </button>
              <span className="text-slate-600 tabular-nums">
                Showing {txRows.length} of {txTotal.toLocaleString()}
              </span>
              <button
                type="button"
                disabled={txPage >= totalPages}
                onClick={() => setTxPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </section>

        {/* Audited Refund Dialog */}
        {refundTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-4">
            <div className="rs-premium-card rs-iphone-card max-w-md w-full p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900">
                    Process Audited Refund
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {refundTarget.transactionRef} · {formatPeso(refundTarget.amount)} ·{' '}
                    {refundTarget.branchName}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close refund dialog"
                  onClick={() => setRefundTarget(null)}
                  className="p-1 rounded-lg text-slate-500 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleConfirmRefund} className="space-y-3">
                <div>
                  <label htmlFor="refund-reason" className="block text-xs font-medium text-slate-700 mb-1">
                    Reason for Refund (recorded in immutable audit log)
                  </label>
                  <textarea
                    id="refund-reason"
                    rows={3}
                    required
                    minLength={5}
                    maxLength={240}
                    value={refundReason}
                    onChange={(e) => setRefundReason(e.target.value)}
                    placeholder="Explain why this payment is being refunded..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setRefundTarget(null)}
                    className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={refundSubmitting}
                    className="px-4 py-2 rounded-lg bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-xs font-medium"
                  >
                    {refundSubmitting ? 'Processing...' : 'Confirm Refund'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Settings & Login Security Mode (OWNER only)
  if (!isOwner) {
    return (
      <div className="p-6 bg-white border border-slate-200 rounded-xl text-sm text-slate-600">
        Only the Super Admin (Owner) can access system settings and login security logs.
      </div>
    );
  }

  const loginTotalPages = Math.max(1, Math.ceil(loginTotal / 30));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Admin Settings &amp; Login Security
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Configure global business rules, security thresholds, and monitor account sign-in activity.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
        >
          <button
            type="button"
            role="tab"
            aria-selected={settingsTab === 'general'}
            onClick={() => setSettingsTab('general')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
              settingsTab === 'general'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Business &amp; Policies</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={settingsTab === 'automation'}
            onClick={() => setSettingsTab('automation')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
              settingsTab === 'automation'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            <span>Automation Engine</span>
          </button>
          <button
            type="button"
            onClick={() => setSettingsTab('logins')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
              settingsTab === 'logins'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Login History</span>
          </button>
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

      {settingsTab === 'automation' && (
        <AutomationEnginePanel
          branches={branches}
          onFeedback={setFeedback}
          onError={setError}
        />
      )}

      {settingsTab === 'general' && settings && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleSaveSettings}
            className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-5 space-y-5"
          >
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Global System Settings
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Every modification records the previous and new values in the immutable audit log.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="set-biz" className="block text-xs font-medium text-slate-700 mb-1">
                  Business Name
                </label>
                <input
                  id="set-biz"
                  required
                  minLength={2}
                  maxLength={120}
                  value={settings.businessName}
                  onChange={(e) => setSettings({ ...settings, businessName: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>

              <div>
                <label htmlFor="set-curr" className="block text-xs font-medium text-slate-700 mb-1">
                  Currency Code
                </label>
                <select
                  id="set-curr"
                  value={settings.currencyCode}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      currencyCode: e.target.value as AdminSettings['currencyCode'],
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  <option value="PHP">PHP (₱ Philippine Peso)</option>
                  <option value="USD">USD ($ US Dollar)</option>
                  <option value="SGD">SGD ($ Singapore Dollar)</option>
                  <option value="EUR">EUR (€ Euro)</option>
                </select>
              </div>

              <div>
                <label htmlFor="set-tz" className="block text-xs font-medium text-slate-700 mb-1">
                  Timezone
                </label>
                <input
                  id="set-tz"
                  required
                  value={settings.timezone}
                  onChange={(e) => setSettings({ ...settings, timezone: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono"
                />
              </div>

              <div>
                <label htmlFor="set-spin" className="block text-xs font-medium text-slate-700 mb-1">
                  Default Spin Price ({settings.currencyCode})
                </label>
                <input
                  id="set-spin"
                  type="number"
                  min={1}
                  max={10000}
                  step="0.01"
                  value={settings.defaultSpinPrice}
                  onChange={(e) =>
                    setSettings({ ...settings, defaultSpinPrice: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="set-low" className="block text-xs font-medium text-slate-700 mb-1">
                  Default Low-Stock Alert Threshold
                </label>
                <input
                  id="set-low"
                  type="number"
                  min={1}
                  max={10000}
                  value={settings.lowStockThreshold}
                  onChange={(e) =>
                    setSettings({ ...settings, lowStockThreshold: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="set-pwlen" className="block text-xs font-medium text-slate-700 mb-1">
                  Minimum Password Length
                </label>
                <input
                  id="set-pwlen"
                  type="number"
                  min={8}
                  max={64}
                  value={settings.passwordMinLength}
                  onChange={(e) =>
                    setSettings({ ...settings, passwordMinLength: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="set-sess" className="block text-xs font-medium text-slate-700 mb-1">
                  Session Timeout (Hours)
                </label>
                <input
                  id="set-sess"
                  type="number"
                  min={1}
                  max={168}
                  value={settings.sessionTimeoutHours}
                  onChange={(e) =>
                    setSettings({ ...settings, sessionTimeoutHours: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="set-lock-att" className="block text-xs font-medium text-slate-700 mb-1">
                  Lockout Max Failed Logins
                </label>
                <input
                  id="set-lock-att"
                  type="number"
                  min={3}
                  max={20}
                  value={settings.lockoutMaxAttempts}
                  onChange={(e) =>
                    setSettings({ ...settings, lockoutMaxAttempts: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="set-lock-min" className="block text-xs font-medium text-slate-700 mb-1">
                  Lockout Duration (Minutes)
                </label>
                <input
                  id="set-lock-min"
                  type="number"
                  min={5}
                  max={1440}
                  value={settings.lockoutDurationMinutes}
                  onChange={(e) =>
                    setSettings({ ...settings, lockoutDurationMinutes: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="set-email" className="block text-xs font-medium text-slate-700 mb-1">
                  Support Email (optional)
                </label>
                <input
                  id="set-email"
                  type="email"
                  value={settings.supportEmail}
                  onChange={(e) => setSettings({ ...settings, supportEmail: e.target.value })}
                  placeholder="support@yourdomain.com"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="set-phone" className="block text-xs font-medium text-slate-700 mb-1">
                  Support Phone (optional)
                </label>
                <input
                  id="set-phone"
                  value={settings.supportPhone}
                  onChange={(e) => setSettings({ ...settings, supportPhone: e.target.value })}
                  placeholder="+63 ..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="set-reason" className="block text-xs font-medium text-slate-700 mb-1">
                  Change Note / Reason (optional, saved to Audit Log)
                </label>
                <input
                  id="set-reason"
                  maxLength={240}
                  value={changeReason}
                  onChange={(e) => setChangeReason(e.target.value)}
                  placeholder="e.g. Updated low-stock threshold for holiday volume"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                type="submit"
                disabled={savingSettings}
                className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-semibold"
              >
                {savingSettings ? 'Saving...' : 'Save Settings'}
              </button>
            </div>
          </form>

          <aside className="lg:col-span-4 space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Email Verification Delivery (SMTP)
              </h3>
              <div className="flex items-start gap-2.5 text-xs">
                {settings.smtpConfigured ? (
                  <>
                    <MailCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-emerald-800">Configured</div>
                      <p className="text-slate-600 mt-0.5">
                        Server email credentials are loaded from environment secrets. Passwords are
                        never exposed to the browser.
                      </p>
                    </div>
                  </>
                ) : (
                  <>
                    <MailWarning className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-amber-800">Not Configured</div>
                      <p className="text-slate-600 mt-0.5">
                        Configure <code className="font-mono bg-slate-100 px-1 rounded">SMTP_USER</code>{' '}
                        and <code className="font-mono bg-slate-100 px-1 rounded">SMTP_PASS</code> in
                        server environment variables to send real 6-digit OTP codes.
                      </p>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Paid-Play Emergency Status
              </h3>
              <div
                className={`text-xs font-semibold ${
                  settings.emergencyPaused ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                {settings.emergencyPaused ? 'Paused Across All Branches' : 'Normal Operations'}
              </div>
              <p className="text-xs text-slate-600">
                {settings.emergencyPaused
                  ? settings.emergencyPauseReason || 'Paused by Owner.'
                  : 'Use Legal & Roleta Rules to pause or resume paid spins immediately.'}
              </p>
            </div>
          </aside>
        </div>
      )}

      {settingsTab === 'logins' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-500">Total Matching Login Events</div>
                <div className="font-display text-2xl font-bold text-slate-900 tabular-nums mt-0.5">
                  {loginTotal.toLocaleString()}
                </div>
              </div>
              <ShieldCheck className="w-6 h-6 text-teal-600" />
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-500">Failed Attempts (Last 24h)</div>
                <div
                  className={`font-display text-2xl font-bold tabular-nums mt-0.5 ${
                    failedLast24h > 0 ? 'text-amber-700' : 'text-emerald-700'
                  }`}
                >
                  {failedLast24h.toLocaleString()}
                </div>
              </div>
              <ShieldAlert
                className={`w-6 h-6 ${failedLast24h > 0 ? 'text-amber-600' : 'text-slate-300'}`}
              />
            </div>
          </div>

          <section className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[220px]">
              <label htmlFor="la-search" className="block text-xs font-medium text-slate-700 mb-1">
                Search Email, IP, or Reason
              </label>
              <input
                id="la-search"
                type="text"
                value={loginSearch}
                onChange={(e) => {
                  setLoginSearch(e.target.value);
                  setLoginPage(1);
                }}
                placeholder="email@domain.com or IP address"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
            <div>
              <label htmlFor="la-outcome" className="block text-xs font-medium text-slate-700 mb-1">
                Outcome
              </label>
              <select
                id="la-outcome"
                value={loginSuccessFilter}
                onChange={(e) => {
                  setLoginSuccessFilter(e.target.value);
                  setLoginPage(1);
                }}
                className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
              >
                <option value="">All Attempts</option>
                <option value="1">Successful</option>
                <option value="0">Failed / Blocked</option>
              </select>
            </div>
            <button
              type="button"
              onClick={() => void loadLoginAudits()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-4">Email</th>
                    <th className="py-2.5 px-4">Result</th>
                    <th className="py-2.5 px-4">Details</th>
                    <th className="py-2.5 px-4">IP Address</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loginLoading && loginRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        Loading login history...
                      </td>
                    </tr>
                  ) : loginRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        No login records found.
                      </td>
                    </tr>
                  ) : (
                    loginRows.map((a) => (
                      <tr key={a.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                          {a.createdAt}
                        </td>
                        <td className="py-2.5 px-4 text-slate-900 font-medium">{a.email}</td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              a.success ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {a.success ? 'SUCCESS' : 'FAILED'}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">{a.reason}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                          {a.ipAddress || '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {loginTotalPages > 1 && (
              <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs">
                <button
                  type="button"
                  disabled={loginPage <= 1}
                  onClick={() => setLoginPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Previous</span>
                </button>
                <span className="text-slate-600 tabular-nums">
                  Page {loginPage} of {loginTotalPages}
                </span>
                <button
                  type="button"
                  disabled={loginPage >= loginTotalPages}
                  onClick={() => setLoginPage((p) => Math.min(loginTotalPages, p + 1))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-slate-50"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
