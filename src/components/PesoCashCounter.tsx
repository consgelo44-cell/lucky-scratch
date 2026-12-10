import React, { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { formatPeso } from '../lib/api.ts';
import { useLanguage } from '../lib/i18n.tsx';
import {
  calculateDenominationTotal,
  PHILIPPINE_DENOMINATIONS,
} from '../shared/financeHelpers.ts';

interface PesoCashCounterProps {
  sessionId: number;
  onApplyTotal: (total: number) => void;
}

export function PesoCashCounter({ sessionId, onApplyTotal }: PesoCashCounterProps) {
  const { t } = useLanguage();
  const [counts, setCounts] = useState<Record<string, number>>({});
  const total = calculateDenominationTotal(counts);

  function updateCount(key: string, raw: string) {
    const parsed = raw === '' ? 0 : Math.max(0, Math.floor(Number(raw)));
    const next = { ...counts, [key]: Number.isFinite(parsed) ? parsed : 0 };
    setCounts(next);
    onApplyTotal(calculateDenominationTotal(next));
  }

  function handleReset() {
    setCounts({});
    onApplyTotal(0);
  }

  return (
    <div className="pt-3 border-t border-slate-200 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-medium text-slate-700">
          {t('fin.billCounterTitle')}{' '}
          <span className="text-slate-400 font-normal">· {t('fin.billCounterHint')}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-slate-600">
            {t('fin.countedTotal')}:{' '}
            <strong className="font-mono tabular-nums text-teal-700">{formatPeso(total)}</strong>
          </span>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"
          >
            <RotateCcw className="w-3 h-3" />
            <span>{t('fin.clear')}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {PHILIPPINE_DENOMINATIONS.map((denom) => {
          const qty = counts[denom.key] ?? 0;
          const subtotal = qty * denom.value;
          const inputId = `denom-${sessionId}-${denom.key}`;
          return (
            <div key={denom.key} className="space-y-1">
              <label
                htmlFor={inputId}
                className="flex items-center justify-between text-[11px] font-medium text-slate-600"
              >
                <span className="font-mono text-slate-800">{denom.label}</span>
                {qty > 0 && (
                  <span className="font-mono tabular-nums text-slate-400">
                    {formatPeso(subtotal)}
                  </span>
                )}
              </label>
              <input
                id={inputId}
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={qty === 0 ? '' : qty}
                onChange={(e) => updateCount(denom.key, e.target.value)}
                placeholder="0 pcs"
                aria-label={`${denom.label} ${denom.kind} count`}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono tabular-nums bg-white focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
