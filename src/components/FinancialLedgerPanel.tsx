import React, { useEffect, useState } from 'react';
import { ArrowLeftRight, BookOpen, RefreshCw, Scale, Search, ShieldCheck } from 'lucide-react';
import { apiRequest, formatPeso } from '../lib/api.ts';
import {
  formatCapitalTypeLabel,
  formatPaymentSourceLabel,
  generateAutoReference,
  LEDGER_ENTRY_LABELS,
  TRANSFER_KIND_OPTIONS,
  type BranchTransferKind,
  type LedgerEntryType,
} from '../shared/financeHelpers.ts';
import type { AuthUser, BranchRecord } from '../shared/types.ts';

interface LedgerRow {
  id: number;
  entryType: string;
  accountType: string;
  direction: 'INFLOW' | 'OUTFLOW';
  amount: number;
  branchId: number | null;
  branchName: string;
  counterpartyBranchName: string | null;
  referenceNo: string;
  description: string;
  recordedByName: string;
  createdAt: string;
}

interface BranchTransferRow {
  id: number;
  referenceNo: string;
  transferKind: BranchTransferKind;
  fromBranchName: string;
  toBranchName: string;
  paymentChannel: string;
  amount: number;
  notes: string;
  recordedByName: string;
  createdAt: string;
}

interface FinancialLedgerPanelProps {
  user: AuthUser;
  branches: BranchRecord[];
  selectedBranchId: number | null;
  onChanged: () => void;
  onFeedback: (msg: string) => void;
  onError: (msg: string) => void;
}

export function FinancialLedgerPanel({
  user,
  branches,
  selectedBranchId,
  onChanged,
  onFeedback,
  onError,
}: FinancialLedgerPanelProps) {
  const isOwner = user.role === 'OWNER';

  const [ledgerRows, setLedgerRows] = useState<LedgerRow[]>([]);
  const [ledgerTotals, setLedgerTotals] = useState({ inflow: 0, outflow: 0, net: 0 });
  const [transfers, setTransfers] = useState<BranchTransferRow[]>([]);
  const [filterType, setFilterType] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [backfilling, setBackfilling] = useState(false);

  // Branch Allocation / Fund Transfer Form
  const [transferKind, setTransferKind] = useState<BranchTransferKind>('BRANCH_ALLOCATION');
  const [fromBranchId, setFromBranchId] = useState<string>(branches[0]?.id ? String(branches[0].id) : '');
  const [toBranchId, setToBranchId] = useState<string>(
    branches[1]?.id ? String(branches[1].id) : branches[0]?.id ? String(branches[0].id) : ''
  );
  const [channel, setChannel] = useState<'CASH_DRAWER' | 'GCASH' | 'OTHER_DIGITAL' | 'SAFE_BANK'>(
    'CASH_DRAWER'
  );
  const [trfAmount, setTrfAmount] = useState<number>(1000);
  const [trfRef, setTrfRef] = useState(() => generateAutoReference('TRF'));
  const [trfNotes, setTrfNotes] = useState('');
  const [savingTransfer, setSavingTransfer] = useState(false);

  // Manual Adjustment Form
  const [adjType, setAdjType] = useState<'ADJUSTMENT' | 'DISCREPANCY'>('ADJUSTMENT');
  const [adjAccount, setAdjAccount] = useState<
    'CASH_DRAWER' | 'GCASH' | 'OTHER_DIGITAL' | 'SAFE_BANK' | 'OWNER_EQUITY' | 'ADJUSTMENT'
  >('CASH_DRAWER');
  const [adjDir, setAdjDir] = useState<'INFLOW' | 'OUTFLOW'>('INFLOW');
  const [adjBranchId, setAdjBranchId] = useState<string>(
    selectedBranchId ? String(selectedBranchId) : ''
  );
  const [adjAmount, setAdjAmount] = useState<number>(100);
  const [adjReason, setAdjReason] = useState('');
  const [savingAdj, setSavingAdj] = useState(false);

  async function loadData() {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (selectedBranchId) qs.set('branchId', String(selectedBranchId));
      if (filterType) qs.set('entryType', filterType);
      if (search.trim()) qs.set('search', search.trim());
      qs.set('limit', '100');

      const trfQs = selectedBranchId ? `?branchId=${selectedBranchId}` : '';

      const [ledRes, trfRes] = await Promise.all([
        apiRequest<{ entries: LedgerRow[]; totals: { inflow: number; outflow: number; net: number } }>(
          `/api/finance/ledger?${qs.toString()}`
        ),
        apiRequest<{ transfers: BranchTransferRow[] }>(`/api/finance/branch-transfers${trfQs}`),
      ]);
      setLedgerRows(ledRes.entries);
      setLedgerTotals(ledRes.totals);
      setTransfers(trfRes.transfers);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load financial ledger.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, [selectedBranchId, filterType]);

  async function handleCreateTransfer(e: React.FormEvent) {
    e.preventDefault();
    setSavingTransfer(true);
    try {
      const needsFrom = transferKind === 'BRANCH_TRANSFER' || transferKind === 'BANK_DEPOSIT';
      const needsTo =
        transferKind === 'BRANCH_ALLOCATION' ||
        transferKind === 'BRANCH_TRANSFER' ||
        transferKind === 'SAFE_WITHDRAWAL';

      const res = await apiRequest<{ id: number; referenceNo: string }>(
        '/api/finance/branch-transfers',
        {
          method: 'POST',
          body: {
            transferKind,
            fromBranchId: needsFrom && fromBranchId ? Number(fromBranchId) : null,
            toBranchId: needsTo && toBranchId ? Number(toBranchId) : null,
            paymentChannel: channel,
            amount: trfAmount,
            referenceNo: trfRef.trim(),
            notes: trfNotes.trim(),
            idempotencyKey: `ui-trf-${trfRef.trim() || Date.now()}`,
          },
        }
      );
      setTrfRef(generateAutoReference('TRF'));
      setTrfNotes('');
      onFeedback(
        `Saved fund transfer (${res.referenceNo}). Recorded in immutable ledger and excluded from consolidated revenue.`
      );
      await loadData();
      onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to record branch transfer.');
    } finally {
      setSavingTransfer(false);
    }
  }

  async function handleCreateAdjustment(e: React.FormEvent) {
    e.preventDefault();
    setSavingAdj(true);
    try {
      const ref = generateAutoReference('ADJ');
      const res = await apiRequest<{ referenceNo: string }>('/api/finance/adjustments', {
        method: 'POST',
        body: {
          entryType: adjType,
          accountType: adjAccount,
          direction: adjDir,
          branchId: adjBranchId ? Number(adjBranchId) : null,
          amount: adjAmount,
          reason: adjReason.trim(),
          referenceNo: ref,
          idempotencyKey: `ui-adj-${ref}`,
        },
      });
      setAdjReason('');
      onFeedback(`Posted auditable ${adjType.toLowerCase()} (${res.referenceNo}).`);
      await loadData();
      onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to post financial adjustment.');
    } finally {
      setSavingAdj(false);
    }
  }

  async function handleBackfill() {
    setBackfilling(true);
    try {
      const res = await apiRequest<{ insertedCount: number }>('/api/finance/ledger/backfill', {
        method: 'POST',
      });
      onFeedback(
        res.insertedCount > 0
          ? `Synced ${res.insertedCount} earlier financial record(s) into the ledger with zero duplicates.`
          : 'Financial ledger is already completely up to date.'
      );
      await loadData();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to sync historical records.');
    } finally {
      setBackfilling(false);
    }
  }

  const activeKindMeta = TRANSFER_KIND_OPTIONS.find((k) => k.value === transferKind);
  const showFrom = transferKind === 'BRANCH_TRANSFER' || transferKind === 'BANK_DEPOSIT';
  const showTo =
    transferKind === 'BRANCH_ALLOCATION' ||
    transferKind === 'BRANCH_TRANSFER' ||
    transferKind === 'SAFE_WITHDRAWAL';

  return (
    <div className="space-y-6 pt-2">
      {/* Owner-Only: Branch Capital Allocations / Transfers & Manual Adjustments */}
      {isOwner && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-start gap-2.5">
              <ArrowLeftRight className="w-4 h-4 text-teal-700 mt-1 shrink-0" />
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Branch Capital Allocations &amp; Fund Transfers
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Move capital between HQ/Bank and stores without inflating consolidated sales revenue.
                </p>
              </div>
            </div>

            <form onSubmit={handleCreateTransfer} className="space-y-3">
              <div>
                <label htmlFor="trf-kind" className="block text-xs font-medium text-slate-700 mb-1">
                  Transfer Type
                </label>
                <select
                  id="trf-kind"
                  value={transferKind}
                  onChange={(e) => setTransferKind(e.target.value as BranchTransferKind)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {TRANSFER_KIND_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {activeKindMeta && (
                  <p className="text-[11px] text-slate-500 mt-1">{activeKindMeta.description}</p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {showFrom && (
                  <div>
                    <label htmlFor="trf-from" className="block text-xs font-medium text-slate-700 mb-1">
                      From Branch
                    </label>
                    <select
                      id="trf-from"
                      required
                      value={fromBranchId}
                      onChange={(e) => setFromBranchId(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                    >
                      <option value="">Select branch...</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {showTo && (
                  <div>
                    <label htmlFor="trf-to" className="block text-xs font-medium text-slate-700 mb-1">
                      To Branch
                    </label>
                    <select
                      id="trf-to"
                      required
                      value={toBranchId}
                      onChange={(e) => setToBranchId(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                    >
                      <option value="">Select branch...</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label htmlFor="trf-channel" className="block text-xs font-medium text-slate-700 mb-1">
                    Channel
                  </label>
                  <select
                    id="trf-channel"
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as typeof channel)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    <option value="CASH_DRAWER">Cash Drawer</option>
                    <option value="GCASH">GCash</option>
                    <option value="OTHER_DIGITAL">Other Digital</option>
                    <option value="SAFE_BANK">Safe / Bank</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="trf-amt" className="block text-xs font-medium text-slate-700 mb-1">
                    Amount (₱)
                  </label>
                  <input
                    id="trf-amt"
                    type="number"
                    step="0.01"
                    min={0.01}
                    required
                    value={trfAmount}
                    onChange={(e) => setTrfAmount(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="trf-ref" className="block text-xs font-medium text-slate-700 mb-1">
                    Reference No.
                  </label>
                  <input
                    id="trf-ref"
                    value={trfRef}
                    onChange={(e) => setTrfRef(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="trf-notes" className="block text-xs font-medium text-slate-700 mb-1">
                    Notes (Optional)
                  </label>
                  <input
                    id="trf-notes"
                    value={trfNotes}
                    onChange={(e) => setTrfNotes(e.target.value)}
                    placeholder="e.g. Change float replenishment"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingTransfer || branches.length === 0}
                className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold disabled:opacity-40"
              >
                {savingTransfer ? 'Saving Transfer...' : 'Record Non-Revenue Transfer'}
              </button>
            </form>

            {transfers.length > 0 && (
              <div className="pt-3 border-t border-slate-100">
                <div className="text-xs font-semibold text-slate-700 mb-2">
                  Recent Transfers ({transfers.length})
                </div>
                <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto text-xs">
                  {transfers.slice(0, 8).map((tr) => (
                    <div key={tr.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-medium text-slate-900">
                          {tr.fromBranchName} → {tr.toBranchName}
                        </span>
                        <span className="text-slate-500 ml-2 font-mono">{tr.referenceNo}</span>
                        <div className="text-[11px] text-slate-500">
                          {formatCapitalTypeLabel(tr.transferKind)} · {formatPaymentSourceLabel(tr.paymentChannel)}
                          {tr.notes ? ` · ${tr.notes}` : ''}
                        </div>
                      </div>
                      <span className="font-mono tabular-nums font-semibold text-slate-900">
                        {formatPeso(tr.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4 h-fit">
            <div className="flex items-start gap-2.5">
              <Scale className="w-4 h-4 text-amber-700 mt-1 shrink-0" />
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Post Financial Adjustment
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Never silently edit history. Record corrections or discrepancies with a mandatory reason.
                </p>
              </div>
            </div>

            <form onSubmit={handleCreateAdjustment} className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="adj-type" className="block text-xs font-medium text-slate-700 mb-1">
                    Type
                  </label>
                  <select
                    id="adj-type"
                    value={adjType}
                    onChange={(e) => setAdjType(e.target.value as 'ADJUSTMENT' | 'DISCREPANCY')}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    <option value="ADJUSTMENT">Adjustment</option>
                    <option value="DISCREPANCY">Discrepancy</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="adj-dir" className="block text-xs font-medium text-slate-700 mb-1">
                    Direction
                  </label>
                  <select
                    id="adj-dir"
                    value={adjDir}
                    onChange={(e) => setAdjDir(e.target.value as 'INFLOW' | 'OUTFLOW')}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    <option value="INFLOW">Inflow (+)</option>
                    <option value="OUTFLOW">Outflow (-)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="adj-acc" className="block text-xs font-medium text-slate-700 mb-1">
                    Account
                  </label>
                  <select
                    id="adj-acc"
                    value={adjAccount}
                    onChange={(e) => setAdjAccount(e.target.value as typeof adjAccount)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    <option value="CASH_DRAWER">Cash Drawer</option>
                    <option value="GCASH">GCash</option>
                    <option value="OTHER_DIGITAL">Other Digital</option>
                    <option value="SAFE_BANK">Safe / Bank</option>
                    <option value="OWNER_EQUITY">Owner Equity</option>
                    <option value="ADJUSTMENT">General Adjustment</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="adj-amt" className="block text-xs font-medium text-slate-700 mb-1">
                    Amount (₱)
                  </label>
                  <input
                    id="adj-amt"
                    type="number"
                    step="0.01"
                    min={0.01}
                    required
                    value={adjAmount}
                    onChange={(e) => setAdjAmount(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="adj-branch" className="block text-xs font-medium text-slate-700 mb-1">
                  Branch (Optional — leave blank for HQ)
                </label>
                <select
                  id="adj-branch"
                  value={adjBranchId}
                  onChange={(e) => setAdjBranchId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  <option value="">HQ / Consolidated</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="adj-reason" className="block text-xs font-medium text-slate-700 mb-1">
                  Reason (Required, min 5 chars)
                </label>
                <input
                  id="adj-reason"
                  required
                  minLength={5}
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder="e.g. Bank fee correction on GCash cash-out"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={savingAdj}
                className="w-full py-2 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-40"
              >
                {savingAdj ? 'Posting...' : 'Post Auditable Adjustment'}
              </button>
            </form>
          </section>
        </div>
      )}

      {/* Immutable Centavo-Precision Ledger Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <BookOpen className="w-4 h-4 text-teal-700 mt-1 shrink-0" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Immutable Financial Ledger ({ledgerRows.length})
              </h2>
              <p className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                <span>
                  Exact centavo storage · Inflows{' '}
                  <strong className="font-mono text-emerald-700">+{formatPeso(ledgerTotals.inflow)}</strong> ·
                  Outflows{' '}
                  <strong className="font-mono text-red-700">-{formatPeso(ledgerTotals.outflow)}</strong>
                </span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter ledger by entry type"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
            >
              <option value="">All entry types</option>
              {(Object.keys(LEDGER_ENTRY_LABELS) as LedgerEntryType[]).map((key) => (
                <option key={key} value={key}>
                  {LEDGER_ENTRY_LABELS[key]}
                </option>
              ))}
            </select>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void loadData();
                }}
                placeholder="Search ref or note..."
                className="pl-8 pr-2.5 py-1.5 border border-slate-200 rounded-lg text-xs w-44"
              />
            </div>
            <button
              type="button"
              onClick={() => void loadData()}
              className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600"
              title="Refresh ledger"
              aria-label="Refresh ledger"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            {isOwner && (
              <button
                type="button"
                disabled={backfilling}
                onClick={handleBackfill}
                className="px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50 hover:bg-teal-100 text-teal-800 text-xs font-medium disabled:opacity-50"
              >
                {backfilling ? 'Syncing...' : 'Sync History'}
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600 font-medium">
                <th className="py-2.5 px-4">Date</th>
                <th className="py-2.5 px-4">Type</th>
                <th className="py-2.5 px-4">Branch</th>
                <th className="py-2.5 px-4">Account</th>
                <th className="py-2.5 px-4">Reference &amp; Description</th>
                <th className="py-2.5 px-4 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {ledgerRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                    No ledger entries yet. Every new spin, redemption, refund, expense, capital entry, and transfer is recorded here automatically.
                  </td>
                </tr>
              ) : (
                ledgerRows.map((row) => (
                  <tr key={row.id}>
                    <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                      {row.createdAt.slice(0, 16).replace('T', ' ')}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-800 whitespace-nowrap">
                      {formatCapitalTypeLabel(row.entryType)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">
                      {row.branchName}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                      {formatPaymentSourceLabel(row.accountType)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">
                      <span className="font-mono text-[11px] text-slate-500 mr-1.5">
                        {row.referenceNo}
                      </span>
                      <span>{row.description}</span>
                    </td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                        row.direction === 'INFLOW' ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {row.direction === 'INFLOW' ? '+' : '-'}
                      {formatPeso(row.amount)}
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
