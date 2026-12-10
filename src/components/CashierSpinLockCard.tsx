import React, { useEffect, useState } from 'react';
import {
  Lock,
  Unlock,
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  Settings2,
  Clock,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { PaymentMethod, UserRole } from '../shared/types.ts';

export interface ActiveSpinPassRecord {
  id: number;
  passCode: string;
  branchId: number;
  gameId: number | null;
  deviceId: number | null;
  paymentMethod: PaymentMethod;
  approvedSpins: number;
  usedSpins: number;
  remainingSpins: number;
  expiresAt: string;
  createdAt: string;
  authorizedByUserId: number;
  authorizedByName: string;
}

export interface SpinLockStatusRecord {
  branchId: number;
  requireCashierApproval: boolean;
  hasPin: boolean;
  autoLockSeconds: number;
  pinLockedUntil: string | null;
  failedPinCount: number;
  activePass: ActiveSpinPassRecord | null;
  blockedAttempts24h: number;
}

export function formatCountdown(expiresAtIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.ceil((new Date(expiresAtIso).getTime() - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

interface CashierSpinLockCardProps {
  branchId: number;
  gameId: number;
  deviceId: number | null;
  paymentMethod: PaymentMethod;
  userRole: UserRole;
  isOnline: boolean;
  status: SpinLockStatusRecord | null;
  onStatusChange: (next: SpinLockStatusRecord) => void;
}

export function CashierSpinLockCard({
  branchId,
  gameId,
  deviceId,
  paymentMethod,
  userRole,
  isOnline,
  status,
  onStatusChange,
}: CashierSpinLockCardProps) {
  const canConfigure = userRole === 'OWNER' || userRole === 'MANAGER';
  const [showSettings, setShowSettings] = useState(false);
  const [unlockPin, setUnlockPin] = useState('');
  const [approvedSpins, setApprovedSpins] = useState<number>(1);
  const [newPin, setNewPin] = useState('');
  const [autoLockSeconds, setAutoLockSeconds] = useState<number>(status?.autoLockSeconds ?? 180);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (status?.autoLockSeconds) {
      setAutoLockSeconds(status.autoLockSeconds);
    }
  }, [status?.autoLockSeconds]);

  useEffect(() => {
    if (!status?.activePass && !status?.pinLockedUntil) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [status?.activePass?.id, status?.pinLockedUntil]);

  async function handleSaveConfig(nextRequire: boolean) {
    setErr(null);
    setMsg(null);
    const trimmedPin = newPin.trim();
    if (nextRequire && !status?.hasPin && !trimmedPin) {
      setErr('Enter a 4 to 8 digit Cashier PIN first before enabling Spin Lock.');
      setShowSettings(true);
      return;
    }
    if (trimmedPin && !/^\d{4,8}$/.test(trimmedPin)) {
      setErr('Cashier PIN must be 4 to 8 numbers only.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ status: SpinLockStatusRecord }>('/api/play/spin-lock/config', {
        method: 'PUT',
        body: {
          branchId,
          requireCashierApproval: nextRequire,
          ...(trimmedPin ? { pin: trimmedPin } : {}),
          autoLockSeconds,
        },
      });
      onStatusChange(res.status);
      setNewPin('');
      setMsg(
        nextRequire
          ? 'Anti-Cheat Spin Lock is ON. Customers can no longer spin without Cashier PIN.'
          : 'Anti-Cheat Spin Lock turned OFF.'
      );
      setShowSettings(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to save Spin Lock settings.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoteUnlock(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    if (!/^\d{4,8}$/.test(unlockPin.trim())) {
      setErr('Enter your 4 to 8 digit Cashier PIN.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ status: SpinLockStatusRecord }>('/api/play/spin-lock/unlock', {
        method: 'POST',
        body: {
          branchId,
          pin: unlockPin.trim(),
          approvedSpins,
          paymentMethod,
          gameId: gameId > 0 ? gameId : null,
          deviceId,
        },
      });
      onStatusChange(res.status);
      setUnlockPin('');
      setMsg(
        `Unlocked ${approvedSpins} paid spin(s) (${paymentMethod}). Customer tablet is ready now!`
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to unlock spin.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelPass() {
    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ status: SpinLockStatusRecord }>('/api/play/spin-lock/cancel', {
        method: 'POST',
        body: { branchId },
      });
      onStatusChange(res.status);
      setMsg('Wheel re-locked immediately.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to re-lock wheel.');
    } finally {
      setBusy(false);
    }
  }

  const isEnabled = Boolean(status?.requireCashierApproval);
  const activePass = status?.activePass ?? null;
  const passExpired =
    activePass !== null && new Date(activePass.expiresAt).getTime() <= nowMs;

  return (
    <div
      data-testid="cashier-spin-lock-card"
      className={`rounded-xl border p-4 space-y-3 ${
        isEnabled
          ? 'bg-emerald-50/70 border-emerald-200'
          : 'bg-amber-50/60 border-amber-200'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isEnabled ? (
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
          )}
          <div>
            <div className="text-xs font-bold text-slate-900">
              Anti-Cheat Spin Lock:{' '}
              <span className={isEnabled ? 'text-emerald-700' : 'text-amber-700'}>
                {isEnabled ? 'ON (PIN Required)' : 'OFF'}
              </span>
            </div>
            <div className="text-[11px] text-slate-600">
              {isEnabled
                ? 'Customer cannot spin unless cashier verifies payment & unlocks with PIN.'
                : 'Turn ON so customers cannot spin when the cashier is not watching.'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {status && status.blockedAttempts24h > 0 && (
            <span className="px-2 py-0.5 rounded bg-red-100 text-red-800 text-[11px] font-semibold">
              {status.blockedAttempts24h} blocked (24h)
            </span>
          )}
          {canConfigure && (
            <button
              type="button"
              onClick={() => setShowSettings((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>{showSettings ? 'Close' : isEnabled ? 'PIN Settings' : 'Set PIN & Turn ON'}</span>
            </button>
          )}
        </div>
      </div>

      {err && (
        <div role="alert" className="p-2 rounded-lg bg-red-100 border border-red-200 text-red-800 text-xs">
          {err}
        </div>
      )}
      {msg && (
        <div role="status" className="p-2 rounded-lg bg-emerald-100 border border-emerald-200 text-emerald-900 text-xs">
          {msg}
        </div>
      )}

      {/* Owner / Manager PIN & Lock Toggle */}
      {canConfigure && showSettings && (
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="spin-lock-new-pin" className="block text-[11px] font-medium text-slate-700 mb-1">
                {status?.hasPin ? 'Change Cashier PIN (optional)' : 'Set Cashier PIN (4–8 digits)'}
              </label>
              <input
                id="spin-lock-new-pin"
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={8}
                autoComplete="new-password"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                placeholder="e.g. 2580"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm font-mono tracking-widest"
              />
            </div>
            <div>
              <label htmlFor="spin-lock-ttl" className="block text-[11px] font-medium text-slate-700 mb-1">
                Auto-Lock Unused Pass After
              </label>
              <select
                id="spin-lock-ttl"
                value={autoLockSeconds}
                onChange={(e) => setAutoLockSeconds(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm bg-white"
              >
                <option value={60}>1 minute</option>
                <option value={120}>2 minutes</option>
                <option value={180}>3 minutes (recommended)</option>
                <option value={300}>5 minutes</option>
                <option value={600}>10 minutes</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={busy || !isOnline}
              onClick={() => handleSaveConfig(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold disabled:opacity-50"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>{isEnabled ? 'Save & Keep Lock ON' : 'Save PIN & Turn Lock ON'}</span>
            </button>
            {isEnabled && (
              <button
                type="button"
                disabled={busy || !isOnline}
                onClick={() => handleSaveConfig(false)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium disabled:opacity-50"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span>Turn Lock OFF</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Active Unlocked Pass Display */}
      {isEnabled && activePass && !passExpired && (
        <div className="bg-emerald-900 text-white rounded-lg px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs space-y-0.5">
            <div className="font-semibold flex items-center gap-1.5">
              <Unlock className="w-3.5 h-3.5 text-emerald-300" />
              <span>
                Customer Tablet UNLOCKED · {activePass.remainingSpins} spin
                {activePass.remainingSpins === 1 ? '' : 's'} left ({activePass.paymentMethod})
              </span>
            </div>
            <div className="text-[11px] text-emerald-200 flex items-center gap-2">
              <span className="font-mono">{activePass.passCode}</span>
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3 h-3" />
                Auto-locks in {formatCountdown(activePass.expiresAt, nowMs)}
              </span>
            </div>
          </div>
          <button
            type="button"
            disabled={busy || !isOnline}
            onClick={handleCancelPass}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>Lock Now</span>
          </button>
        </div>
      )}

      {/* Quick Remote Unlock Form (syncs instantly to Customer Tablet via SSE) */}
      {isEnabled && (
        <form onSubmit={handleRemoteUnlock} className="bg-white border border-emerald-200 rounded-lg p-3 space-y-2">
          <div className="text-[11px] font-semibold text-slate-700 flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-emerald-700" />
            <span>Approve Paid Spin (Unlocks Customer Tablet Instantly)</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              {[1, 2, 3, 5].map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  onClick={() => setApprovedSpins(cnt)}
                  className={`px-2 py-1.5 rounded text-xs font-semibold border ${
                    approvedSpins === cnt
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {cnt}x
                </button>
              ))}
            </div>
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={8}
              autoComplete="off"
              value={unlockPin}
              onChange={(e) => setUnlockPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder="Cashier PIN"
              aria-label="Cashier PIN to unlock spin"
              className="flex-1 min-w-[110px] px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono tracking-widest"
            />
            <button
              type="submit"
              disabled={busy || !isOnline || unlockPin.length < 4}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold disabled:opacity-50"
            >
              <Unlock className="w-3.5 h-3.5" />
              <span>{busy ? 'Unlocking...' : `Unlock ${approvedSpins} Spin${approvedSpins === 1 ? '' : 's'}`}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
