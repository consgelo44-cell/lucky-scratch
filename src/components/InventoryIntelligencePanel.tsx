import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
} from 'lucide-react';
import { apiRequest, downloadAuthorizedFile, formatPeso } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type { RestockUrgency } from '../shared/inventoryHelpers.ts';

interface IntelligenceSummary {
  totalSkus: number;
  totalUnitsOnHand: number;
  branchUnitsOnHand: number;
  warehouseUnitsOnHand: number;
  totalInventoryValue: number;
  branchInventoryValue: number;
  warehouseInventoryValue: number;
  outOfStockCount: number;
  criticalStockCount: number;
  lowStockCount: number;
  expiringSoonCount: number;
  expiredCount: number;
  pendingRedemptionUnits: number;
  pendingRedemptionValue: number;
  releasedRewardUnits: number;
  releasedRewardValue: number;
  damagedUnits: number;
  damagedLossValue: number;
  expiredUnits: number;
  expiredLossValue: number;
  totalShrinkageValue: number;
  recommendedRestockCount: number;
  estimatedRestockBudget: number;
}

interface RestockRow {
  branchId: number;
  locationLabel: string;
  productId: number;
  sku: string;
  productName: string;
  category: string;
  supplierName: string;
  purchaseUnit: string;
  sellingUnit: string;
  unitCost: number;
  currentQty: number;
  pendingObligationQty: number;
  effectiveAvailableQty: number;
  minimumStockLevel: number;
  consumedInWindow: number;
  dailyVelocity: number;
  daysOfCover: number | null;
  targetStock: number;
  recommendedOrderQty: number;
  recommendedPurchaseUnits: number;
  estimatedRestockCost: number;
  warehouseAvailableQty: number | null;
  canFulfillFromWarehouse: boolean;
  urgency: RestockUrgency;
  reason: string;
}

interface LossRow {
  id: number;
  movementType: 'DAMAGED' | 'EXPIRED';
  locationLabel: string;
  sku: string;
  productName: string;
  units: number;
  unitCost: number;
  lossValue: number;
  reason: string;
  referenceId: string;
  recordedBy: string;
  createdAt: string;
}

interface ExpiringRow {
  productId: number;
  sku: string;
  productName: string;
  expirationDate: string;
  status: 'EXPIRED' | 'EXPIRING_SOON';
  daysUntilExpiry: number;
  unitsOnHand: number;
  atRiskValue: number;
}

interface ReconRow {
  productId: number;
  sku: string;
  productName: string;
  redeemedUnits: number;
  deductedMovementUnits: number;
  pendingUnits: number;
  varianceUnits: number;
  releasedValue: number;
}

interface IntelligencePayload {
  lookbackDays: number;
  targetCoverDays: number;
  sinceDate: string;
  summary: IntelligenceSummary;
  restockRecommendations: RestockRow[];
  lossBreakdown: LossRow[];
  expiringProducts: ExpiringRow[];
  rewardReconciliation: ReconRow[];
  advisoryNote: string;
}

interface InventoryIntelligencePanelProps {
  selectedBranchId: number | null;
  isOwner: boolean;
  onError: (msg: string) => void;
}

function urgencyClass(u: RestockUrgency): string {
  switch (u) {
    case 'OUT_OF_STOCK':
      return 'text-red-700 font-semibold';
    case 'CRITICAL':
      return 'text-red-600 font-semibold';
    case 'LOW':
      return 'text-amber-700 font-semibold';
    default:
      return 'text-emerald-700 font-medium';
  }
}

function urgencyLabel(u: RestockUrgency): string {
  switch (u) {
    case 'OUT_OF_STOCK':
      return 'Out of Stock';
    case 'CRITICAL':
      return 'Critical';
    case 'LOW':
      return 'Low Stock';
    default:
      return 'Healthy';
  }
}

export function InventoryIntelligencePanel({
  selectedBranchId,
  isOwner,
  onError,
}: InventoryIntelligencePanelProps) {
  const [days, setDays] = useState<number>(30);
  const [targetDays, setTargetDays] = useState<number>(14);
  const [onlyActionable, setOnlyActionable] = useState<boolean>(false);
  const [data, setData] = useState<IntelligencePayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [exporting, setExporting] = useState<boolean>(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('days', String(days));
      params.set('targetDays', String(targetDays));
      if (selectedBranchId) params.set('branchId', String(selectedBranchId));
      const res = await apiRequest<{ intelligence: IntelligencePayload }>(
        `/api/inventory/intelligence?${params.toString()}`
      );
      setData(res.intelligence);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load inventory intelligence.');
    } finally {
      setLoading(false);
    }
  }, [days, targetDays, selectedBranchId, onError]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useLiveSync(['inventory', 'play', 'finance'], () => {
    void loadData();
  });

  async function handleExportCsv() {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      params.set('days', String(days));
      params.set('targetDays', String(targetDays));
      if (selectedBranchId) params.set('branchId', String(selectedBranchId));
      const dateStr = new Date().toISOString().slice(0, 10);
      await downloadAuthorizedFile(
        `/api/inventory/intelligence/export.csv?${params.toString()}`,
        `roletang_swerte_inventory_intelligence_${dateStr}.csv`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to export inventory CSV.');
    } finally {
      setExporting(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
        Calculating stock velocity, restock advisories, and shrinkage valuation...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
        <p className="text-sm text-slate-600">Inventory intelligence could not be loaded.</p>
        <button
          type="button"
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  const visibleRecs = onlyActionable
    ? data.restockRecommendations.filter((r) => r.urgency !== 'HEALTHY')
    : data.restockRecommendations;

  const totalReconMismatch = data.rewardReconciliation.filter((r) => r.varianceUnits !== 0).length;

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
            <span>Usage window</span>
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-900 font-mono"
            >
              <option value={7}>7 days</option>
              <option value={14}>14 days</option>
              <option value={30}>30 days</option>
              <option value={60}>60 days</option>
              <option value={90}>90 days</option>
            </select>
          </label>
          <label className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
            <span>Target stock cover</span>
            <select
              value={targetDays}
              onChange={(e) => setTargetDays(Number(e.target.value))}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-900 font-mono"
            >
              <option value={7}>7 days</option>
              <option value={14}>14 days</option>
              <option value={21}>21 days</option>
              <option value={30}>30 days</option>
            </select>
          </label>
          <span className="text-slate-400">Since {data.sinceDate}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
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
        </div>
      </div>

      {/* 4 Valuation & Health KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Inventory Asset Value</div>
          <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 mt-1.5">
            {formatPeso(data.summary.totalInventoryValue)}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {data.summary.totalUnitsOnHand.toLocaleString()} units across {data.summary.totalSkus} active SKUs
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Rewards Released ({days}d)</div>
          <div className="font-mono tabular-nums text-2xl font-bold text-teal-700 mt-1.5">
            {formatPeso(data.summary.releasedRewardValue)}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {data.summary.releasedRewardUnits} claimed · {data.summary.pendingRedemptionUnits} pending ({formatPeso(data.summary.pendingRedemptionValue)})
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Shrinkage Loss ({days}d)</div>
          <div
            className={`font-mono tabular-nums text-2xl font-bold mt-1.5 ${
              data.summary.totalShrinkageValue > 0 ? 'text-red-700' : 'text-emerald-700'
            }`}
          >
            {formatPeso(data.summary.totalShrinkageValue)}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Damaged {data.summary.damagedUnits} ({formatPeso(data.summary.damagedLossValue)}) · Expired {data.summary.expiredUnits} ({formatPeso(data.summary.expiredLossValue)})
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Advisory Restock Est.</div>
          <div className="font-mono tabular-nums text-2xl font-bold text-amber-700 mt-1.5">
            {formatPeso(data.summary.estimatedRestockBudget)}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {data.summary.recommendedRestockCount} item(s) flagged ({data.summary.outOfStockCount} out, {data.summary.criticalStockCount} critical, {data.summary.lowStockCount} low)
          </div>
        </div>
      </div>

      {/* Velocity-Based Restock Recommendations */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Restock Advisor ({visibleRecs.length})
            </h2>
            <p className="text-xs text-slate-500">
              Advisory only — factors in pending prize claims and {days}-day release velocity.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyActionable}
              onChange={(e) => setOnlyActionable(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Show low / critical only</span>
          </label>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                <th className="py-2.5 px-4">Branch</th>
                <th className="py-2.5 px-3">Product</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">On Hand</th>
                <th className="py-2.5 px-3 text-right">Usage / Day</th>
                <th className="py-2.5 px-3 text-right">Days Left</th>
                {isOwner && <th className="py-2.5 px-3 text-right">HQ Stock</th>}
                <th className="py-2.5 px-3 text-right">Suggested Qty</th>
                <th className="py-2.5 px-4 text-right">Est. Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRecs.length === 0 ? (
                <tr>
                  <td colSpan={isOwner ? 9 : 8} className="py-8 px-4 text-center text-xs text-slate-500">
                    {onlyActionable
                      ? 'All branch inventory items are currently at healthy levels.'
                      : 'No branch stock rows found yet.'}
                  </td>
                </tr>
              ) : (
                visibleRecs.map((r) => (
                  <tr key={`${r.branchId}-${r.productId}`}>
                    <td className="py-2.5 px-4 text-xs text-slate-700">{r.locationLabel}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900 text-xs">{r.productName}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {r.sku} · min {r.minimumStockLevel}
                      </div>
                    </td>
                    <td className={`py-2.5 px-3 text-xs ${urgencyClass(r.urgency)}`}>
                      <div>{urgencyLabel(r.urgency)}</div>
                      <div className="text-[11px] font-normal text-slate-500 max-w-[200px] truncate" title={r.reason}>
                        {r.reason}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-xs">
                      <span className="font-semibold text-slate-900">{r.currentQty}</span>
                      {r.pendingObligationQty > 0 && (
                        <div className="text-[10px] text-amber-700">
                          -{r.pendingObligationQty} pending
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-xs text-slate-700">
                      {r.dailyVelocity.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-xs text-slate-700">
                      {r.daysOfCover !== null ? `${r.daysOfCover}d` : '—'}
                    </td>
                    {isOwner && (
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-xs">
                        <span className={r.canFulfillFromWarehouse ? 'text-teal-700 font-semibold' : 'text-slate-500'}>
                          {r.warehouseAvailableQty ?? 0}
                        </span>
                        {r.canFulfillFromWarehouse && (
                          <div className="text-[10px] text-teal-700">Transfer ready</div>
                        )}
                      </td>
                    )}
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-xs">
                      {r.recommendedOrderQty > 0 ? (
                        <>
                          <span className="font-semibold text-slate-900">
                            +{r.recommendedOrderQty} {r.sellingUnit}
                          </span>
                          <div className="text-[10px] text-slate-500">
                            (~{r.recommendedPurchaseUnits} {r.purchaseUnit})
                          </div>
                        </>
                      ) : (
                        <span className="text-slate-400">0</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs font-medium text-slate-900">
                      {r.estimatedRestockCost > 0 ? formatPeso(r.estimatedRestockCost) : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="px-5 py-2.5 bg-slate-50 border-t border-slate-100 text-[11px] text-slate-500">
          {data.advisoryNote}
        </div>
      </section>

      {/* Loss Valuation + Expiring Watchlist */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingDown className="w-4 h-4 text-red-600" />
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Damaged &amp; Expired Write-Offs ({data.lossBreakdown.length})
              </h2>
            </div>
            <span className="text-xs font-mono font-semibold text-red-700">
              {formatPeso(data.summary.totalShrinkageValue)}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600 font-medium">
                  <th className="py-2 px-4">Type</th>
                  <th className="py-2 px-3">Product / Location</th>
                  <th className="py-2 px-3 text-right">Units</th>
                  <th className="py-2 px-3 text-right">Loss Value</th>
                  <th className="py-2 px-4">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.lossBreakdown.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 px-4 text-center text-slate-500">
                      No damaged or expired write-offs in the last {days} days.
                    </td>
                  </tr>
                ) : (
                  data.lossBreakdown.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 px-4 font-semibold text-red-700">{l.movementType}</td>
                      <td className="py-2 px-3">
                        <div className="font-medium text-slate-900">{l.productName}</div>
                        <div className="text-[11px] text-slate-500">
                          {l.locationLabel} · {l.reason}
                        </div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{l.units}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-red-700">
                        {formatPeso(l.lossValue)}
                      </td>
                      <td className="py-2 px-4 font-mono text-slate-500">{l.createdAt.slice(0, 10)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-amber-600" />
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Expiration Watchlist ({data.expiringProducts.length})
              </h2>
            </div>
            <span className="text-xs text-slate-500">Next 30 days</span>
          </div>
          {data.expiringProducts.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 flex flex-col items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>No active products expired or expiring within 30 days.</span>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.expiringProducts.map((e) => (
                <div key={e.productId} className="px-5 py-3 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-medium text-slate-900">{e.productName}</div>
                    <div className="text-[11px] font-mono text-slate-500">
                      {e.sku} · Exp: {e.expirationDate}
                    </div>
                  </div>
                  <div className="text-right">
                    <div
                      className={`font-semibold ${
                        e.status === 'EXPIRED' ? 'text-red-700' : 'text-amber-700'
                      }`}
                    >
                      {e.status === 'EXPIRED'
                        ? `Expired (${Math.abs(e.daysUntilExpiry)}d ago)`
                        : `${e.daysUntilExpiry}d left`}
                    </div>
                    <div className="font-mono tabular-nums text-[11px] text-slate-600">
                      {e.unitsOnHand} units ({formatPeso(e.atRiskValue)})
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Reward Accounting Reconciliation */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {totalReconMismatch === 0 ? (
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-600" />
            )}
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Reward Deduction Reconciliation ({days}d)
              </h2>
              <p className="text-xs text-slate-500">
                Compares confirmed redeemed prize claims against actual <code>PRIZE_USED</code> stock deductions.
              </p>
            </div>
          </div>
          <span
            className={`text-xs font-semibold ${
              totalReconMismatch === 0 ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {totalReconMismatch === 0
              ? 'All matched (0 variance)'
              : `${totalReconMismatch} SKU variance(s)`}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600 font-medium">
                <th className="py-2 px-4">Product</th>
                <th className="py-2 px-3 text-right">Redeemed Claims</th>
                <th className="py-2 px-3 text-right">Stock Deducted</th>
                <th className="py-2 px-3 text-right">Pending Claims</th>
                <th className="py-2 px-3 text-right">Variance</th>
                <th className="py-2 px-4 text-right">Released Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.rewardReconciliation.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 px-4 text-center text-slate-500">
                    No prize redemptions recorded in the last {days} days.
                  </td>
                </tr>
              ) : (
                data.rewardReconciliation.map((row) => (
                  <tr key={row.productId}>
                    <td className="py-2 px-4">
                      <span className="font-medium text-slate-900">{row.productName}</span>{' '}
                      <span className="font-mono text-slate-400">{row.sku}</span>
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{row.redeemedUnits}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{row.deductedMovementUnits}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-amber-700">{row.pendingUnits}</td>
                    <td
                      className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                        row.varianceUnits === 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {row.varianceUnits === 0 ? '0' : row.varianceUnits > 0 ? `+${row.varianceUnits}` : row.varianceUnits}
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums font-medium">
                      {formatPeso(row.releasedValue)}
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
