import React, { useState } from 'react';
import { ClipboardCheck, AlertCircle, CheckCircle2 } from 'lucide-react';
import type { AuthUser, BranchRecord, ProductRecord } from '../shared/types.ts';
import { apiRequest } from '../lib/api.ts';

interface InventoryReconcileCardProps {
  user: AuthUser;
  branches: BranchRecord[];
  products: ProductRecord[];
  onReconciled: () => void;
}

export function InventoryReconcileCard({
  user,
  branches,
  products,
  onReconciled,
}: InventoryReconcileCardProps) {
  const [locationType, setLocationType] = useState<'WAREHOUSE' | 'BRANCH'>(
    user.role === 'OWNER' ? 'BRANCH' : 'BRANCH'
  );
  const [locationId, setLocationId] = useState<number>(branches[0]?.id ?? 1);
  const [productId, setProductId] = useState<number>(products[0]?.id ?? 0);
  const [physicalCount, setPhysicalCount] = useState<number>(0);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  if (user.role !== 'OWNER' && user.role !== 'MANAGER') return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const pid = productId || products[0]?.id;
    const lid = locationType === 'WAREHOUSE' ? 1 : locationId || branches[0]?.id || 1;
    if (!pid || reason.trim().length < 3) return;
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        reconciliation: {
          previousQuantity: number;
          physicalCount: number;
          variance: number;
          reservedQuantity: number;
        };
      }>('/api/inventory/reconcile', {
        method: 'POST',
        body: {
          locationType,
          locationId: lid,
          productId: pid,
          physicalCount: Math.max(0, Math.floor(physicalCount)),
          reason: reason.trim(),
        },
      });
      const v = res.reconciliation.variance;
      setFeedback(
        `Count reconciled: ${res.reconciliation.previousQuantity} → ${res.reconciliation.physicalCount} (variance ${v >= 0 ? `+${v}` : v}; ${res.reconciliation.reservedQuantity} reserved).`
      );
      setReason('');
      onReconciled();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reconcile physical count.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-5 pt-5 border-t border-slate-200 dark:border-slate-700 space-y-3">
      <div>
        <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
          <ClipboardCheck className="w-4 h-4 text-teal-600" />
          Physical Count Reconciliation
        </h3>
        <p className="text-[11px] text-slate-500 mt-0.5">
          Set actual counted units on shelf. Cannot drop below reserved batch or bonus claim stock.
        </p>
      </div>

      {error && (
        <div className="p-2.5 rounded-lg border border-rose-200 bg-rose-50 text-rose-800 text-xs flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {feedback && (
        <div className="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-xs flex items-start gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{feedback}</span>
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2.5 text-xs">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="rec-loc-type" className="block font-medium text-slate-700 mb-1">
              Location Type
            </label>
            <select
              id="rec-loc-type"
              value={locationType}
              onChange={(e) => setLocationType(e.target.value as 'WAREHOUSE' | 'BRANCH')}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
            >
              <option value="BRANCH">Branch</option>
              {user.role === 'OWNER' && <option value="WAREHOUSE">Central Warehouse</option>}
            </select>
          </div>
          {locationType === 'BRANCH' && (
            <div>
              <label htmlFor="rec-branch" className="block font-medium text-slate-700 mb-1">
                Branch
              </label>
              <select
                id="rec-branch"
                value={locationId}
                onChange={(e) => setLocationId(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div className="col-span-2">
            <label htmlFor="rec-prod" className="block font-medium text-slate-700 mb-1">
              Product
            </label>
            <select
              id="rec-prod"
              value={productId || products[0]?.id || 0}
              onChange={(e) => setProductId(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="rec-count" className="block font-medium text-slate-700 mb-1">
              Counted Qty
            </label>
            <input
              id="rec-count"
              type="number"
              min={0}
              required
              value={physicalCount}
              onChange={(e) => setPhysicalCount(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
        </div>
        <div>
          <label htmlFor="rec-reason" className="block font-medium text-slate-700 mb-1">
            Audit Note
          </label>
          <input
            id="rec-reason"
            type="text"
            required
            minLength={3}
            placeholder="e.g. End-of-day shelf stock count"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="w-full py-2 px-3 rounded-lg border border-teal-700 text-teal-800 hover:bg-teal-50 font-semibold cursor-pointer disabled:opacity-50"
        >
          {busy ? 'Reconciling…' : 'Record Physical Count'}
        </button>
      </form>
    </div>
  );
}
