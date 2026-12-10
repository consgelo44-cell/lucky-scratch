import React, { useEffect, useState } from 'react';
import { Sparkles, CheckCircle2, ShieldAlert, RotateCcw, Banknote, Smartphone, Zap } from 'lucide-react';
import { apiRequest, formatPeso } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import {
  CashierSpinLockCard,
  type SpinLockStatusRecord,
} from './CashierSpinLockCard.tsx';
import { getCashierFlowStep } from '../shared/friendlyGuides.ts';
import type {
  AuthUser,
  BranchDeviceRecord,
  BranchRecord,
  GameConfigRecord,
  GameSessionRecord,
  PaymentMethod,
  PlayEligibilityResult,
} from '../shared/types.ts';

interface CashierPosViewProps {
  user: AuthUser;
  branches: BranchRecord[];
  selectedBranchId: number | null;
  isOnline: boolean;
  onOpenScratchBoard: () => void;
}

export function CashierPosView({
  user,
  branches,
  selectedBranchId,
  isOnline,
  onOpenScratchBoard,
}: CashierPosViewProps) {
  const activeBranchId = selectedBranchId ?? branches[0]?.id ?? 1;
  const [games, setGames] = useState<GameConfigRecord[]>([]);
  const [devices, setDevices] = useState<BranchDeviceRecord[]>([]);
  const [selectedGameId, setSelectedGameId] = useState<number>(0);
  const [selectedDeviceId, setSelectedDeviceId] = useState<number | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [eligibility, setEligibility] = useState<PlayEligibilityResult | null>(null);
  const [sessions, setSessions] = useState<GameSessionRecord[]>([]);
  const [busyPlay, setBusyPlay] = useState(false);
  const [busyRedeemId, setBusyRedeemId] = useState<number | null>(null);
  const [busyBatchRedeem, setBusyBatchRedeem] = useState(false);
  const [autoRedeemConsolation, setAutoRedeemConsolation] = useState(true);
  const [lastSpinResult, setLastSpinResult] = useState<GameSessionRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [spinLockStatus, setSpinLockStatus] = useState<SpinLockStatusRecord | null>(null);

  async function loadPosData() {
    setError(null);
    try {
      const [gRes, dRes, sRes] = await Promise.all([
        apiRequest<{ games: GameConfigRecord[] }>(`/api/games?branchId=${activeBranchId}`),
        apiRequest<{ devices: BranchDeviceRecord[] }>('/api/devices'),
        apiRequest<{ sessions: GameSessionRecord[] }>(`/api/play/sessions?branchId=${activeBranchId}`),
      ]);
      const activeGames = gRes.games.filter((g) => g.isActive);
      setGames(activeGames);
      const branchDevs = dRes.devices.filter((d) => d.branchId === activeBranchId);
      setDevices(branchDevs);
      setSessions(sRes.sessions);

      const nextGameId =
        activeGames.some((g) => g.id === selectedGameId) && selectedGameId > 0
          ? selectedGameId
          : activeGames[0]?.id ?? 0;
      setSelectedGameId(nextGameId);

      const nextDevId =
        branchDevs.some((d) => d.id === selectedDeviceId) && selectedDeviceId !== null
          ? selectedDeviceId
          : branchDevs[0]?.id ?? null;
      setSelectedDeviceId(nextDevId);

      const lockPromise = apiRequest<{ status: SpinLockStatusRecord }>(
        `/api/play/spin-lock/status?branchId=${activeBranchId}${
          nextGameId > 0 ? `&gameId=${nextGameId}` : ''
        }`
      ).catch(() => null);

      if (nextGameId > 0) {
        const [stRes, lockRes] = await Promise.all([
          apiRequest<{ eligibility: PlayEligibilityResult }>(
            `/api/play/status?branchId=${activeBranchId}&gameId=${nextGameId}${
              nextDevId ? `&deviceId=${nextDevId}` : ''
            }`
          ),
          lockPromise,
        ]);
        setEligibility(stRes.eligibility);
        if (lockRes?.status) setSpinLockStatus(lockRes.status);
      } else {
        const lockRes = await lockPromise;
        if (lockRes?.status) setSpinLockStatus(lockRes.status);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load cashier POS.');
    }
  }

  useEffect(() => {
    loadPosData();
  }, [activeBranchId]);

  useLiveSync(['play', 'games', 'inventory', 'legal', 'branches', 'system'], () => {
    void loadPosData();
  });

  useEffect(() => {
    if (!selectedGameId) return;
    apiRequest<{ eligibility: PlayEligibilityResult }>(
      `/api/play/status?branchId=${activeBranchId}&gameId=${selectedGameId}${
        selectedDeviceId ? `&deviceId=${selectedDeviceId}` : ''
      }`
    )
      .then((res) => setEligibility(res.eligibility))
      .catch(() => {});
  }, [selectedGameId, selectedDeviceId, activeBranchId]);

  async function handleRecordAndPlay() {
    if (!isOnline) {
      setError('Cannot start paid play while offline.');
      return;
    }
    if (!selectedGameId || busyPlay) return;
    setError(null);
    setFeedback(null);
    setBusyPlay(true);
    try {
      const nonce =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().slice(0, 12)
          : String(Date.now());
      const idempotencyKey = `pos-${activeBranchId}-${Date.now()}-${nonce}`;
      const res = await apiRequest<{ session: GameSessionRecord }>('/api/play/spin', {
        method: 'POST',
        body: {
          idempotencyKey,
          branchId: activeBranchId,
          gameId: selectedGameId,
          deviceId: selectedDeviceId,
          paymentMethod: spinLockStatus?.activePass?.paymentMethod ?? paymentMethod,
          autoRedeemConsolation,
          authorizationId: spinLockStatus?.activePass?.id ?? null,
        },
      });
      setLastSpinResult(res.session);
      setFeedback(
        res.session.redemptionStatus === 'REDEEMED'
          ? `Session ${res.session.sessionCode} recorded (${res.session.paymentMethod}). Result: ${res.session.prizeName} — auto-claimed & stock deducted.`
          : `Session ${res.session.sessionCode} recorded (${res.session.paymentMethod}). Result: ${res.session.prizeName}`
      );
      loadPosData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process play.');
    } finally {
      setBusyPlay(false);
    }
  }

  async function handleClaimAllPending() {
    if (busyBatchRedeem) return;
    const queue = sessions.filter((s) => s.redemptionStatus === 'PENDING');
    if (queue.length === 0) return;
    setError(null);
    setFeedback(null);
    setBusyBatchRedeem(true);
    let redeemedCount = 0;
    try {
      for (const item of queue) {
        await apiRequest(`/api/redemptions/${item.redemptionId}/redeem`, { method: 'POST' });
        redeemedCount++;
      }
      setFeedback(`Automatically marked ${redeemedCount} pending prize(s) as redeemed.`);
      loadPosData();
    } catch (err) {
      setError(
        err instanceof Error
          ? `Claimed ${redeemedCount}/${queue.length} before error: ${err.message}`
          : 'Unable to complete batch redemption.'
      );
      loadPosData();
    } finally {
      setBusyBatchRedeem(false);
    }
  }

  async function handleRedeem(redemptionId: number) {
    if (busyRedeemId === redemptionId) return;
    setError(null);
    setFeedback(null);
    setBusyRedeemId(redemptionId);
    try {
      await apiRequest(`/api/redemptions/${redemptionId}/redeem`, { method: 'POST' });
      setFeedback(`Prize obligation #${redemptionId} redeemed and inventory updated.`);
      loadPosData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to redeem prize.');
    } finally {
      setBusyRedeemId(null);
    }
  }

  async function handleRefund(paymentId: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/payments/${paymentId}/refund`, {
        method: 'POST',
        body: { reason: 'Authorized counter refund / correction' },
      });
      setFeedback(`Payment #${paymentId} refunded with audit record.`);
      loadPosData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to refund payment.');
    }
  }

  const selectedGame = games.find((g) => g.id === selectedGameId) ?? null;
  const pendingRedemptions = sessions.filter((s) => s.redemptionStatus === 'PENDING');
  const activeStep = getCashierFlowStep(
    Boolean(selectedGame),
    pendingRedemptions.length,
    Boolean(lastSpinResult)
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Cashier Counter
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            Take payment, start a game, and hand out prizes in 3 easy steps.
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenScratchBoard}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 dark:bg-teal-600 hover:bg-slate-800 dark:hover:bg-teal-500 text-white text-sm font-medium whitespace-nowrap cursor-pointer"
        >
          <Sparkles className="w-4 h-4 text-amber-300" />
          <span>Open Scratch Cards</span>
        </button>
      </div>

      {/* Clear 1-2-3 Step Guide Bar */}
      <ol
        aria-label="Cashier 3-step flow"
        className="grid grid-cols-1 sm:grid-cols-3 gap-2.5"
      >
        {[
          { num: 1 as const, title: 'Pick a Game', desc: 'Select Scratch Cards or counter entry' },
          { num: 2 as const, title: 'Take Payment', desc: 'Select Cash or GCash & spin' },
          { num: 3 as const, title: 'Give Prize', desc: pendingRedemptions.length > 0 ? `${pendingRedemptions.length} prize waiting to claim` : 'Tap Claimed after handing out' },
        ].map((step) => {
          const isCurrent = activeStep === step.num;
          const isDone = activeStep > step.num;
          return (
            <li
              key={step.num}
              className={`flex items-center gap-3 px-4 py-3 rounded-xl border transition-colors ${
                isCurrent
                  ? 'border-teal-500 bg-teal-50/70 dark:bg-teal-950/40'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
              }`}
            >
              <span
                className={`w-7 h-7 rounded-full text-xs font-bold flex items-center justify-center shrink-0 tabular-nums ${
                  isCurrent
                    ? 'bg-teal-600 text-white'
                    : isDone
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                }`}
              >
                {step.num}
              </span>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  {step.title}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400 truncate">
                  {step.desc}
                </div>
              </div>
            </li>
          );
        })}
      </ol>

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

      <CashierSpinLockCard
        branchId={activeBranchId}
        gameId={selectedGameId}
        deviceId={selectedDeviceId}
        paymentMethod={paymentMethod}
        userRole={user.role}
        isOnline={isOnline}
        status={spinLockStatus}
        onStatusChange={setSpinLockStatus}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Payment & Spin Intake */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <h2 className="font-display text-base font-semibold text-slate-900">
            1. Record Payment &amp; Start Session
          </h2>

          <div className="space-y-3">
            <div>
              <label htmlFor="pos-game" className="block text-xs font-medium text-slate-700 mb-1">
                Authorized Game
              </label>
              <select
                id="pos-game"
                value={selectedGameId}
                onChange={(e) => setSelectedGameId(Number(e.target.value))}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
              >
                {games.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} — {formatPeso(g.playPrice)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pos-device" className="block text-xs font-medium text-slate-700 mb-1">
                Counter Tablet Device
              </label>
              <select
                id="pos-device"
                value={selectedDeviceId ?? ''}
                onChange={(e) => setSelectedDeviceId(e.target.value ? Number(e.target.value) : null)}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-sm bg-white"
              >
                <option value="">No specific tablet</option>
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.deviceName} ({d.deviceCode}) — {d.status}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 mb-1.5">Payment Method</span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'CASH', label: 'Cash', icon: Banknote },
                    { id: 'GCASH', label: 'GCash', icon: Smartphone },
                    { id: 'OTHER', label: 'Other', icon: CheckCircle2 },
                  ] as const
                ).map((m) => {
                  const Icon = m.icon;
                  const active = paymentMethod === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setPaymentMethod(m.id)}
                      className={`min-h-[44px] flex items-center justify-center gap-1.5 rounded-lg border text-sm font-medium transition-colors ${
                        active
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{m.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {eligibility && !eligibility.allowed && (
            <div className="p-3.5 rounded-lg border border-red-200 bg-red-50 text-red-900 text-xs space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-red-700" />
                <span>Paid Play Locked</span>
              </div>
              {eligibility.reasons.map((r, i) => (
                <p key={i}>{r}</p>
              ))}
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 cursor-pointer">
            <input
              type="checkbox"
              checked={autoRedeemConsolation}
              onChange={(e) => setAutoRedeemConsolation(e.target.checked)}
            />
            <Zap className="w-3.5 h-3.5 text-teal-700 shrink-0" />
            <span>Auto-claim consolation items immediately (1-click fast counter flow)</span>
          </label>

          <button
            type="button"
            disabled={busyPlay || !isOnline || (eligibility ? !eligibility.allowed : false)}
            onClick={handleRecordAndPlay}
            className="w-full min-h-[48px] py-3 px-4 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-display font-semibold text-base transition-colors disabled:opacity-50"
          >
            {busyPlay
              ? 'Recording Session...'
              : `Receive ${formatPeso(selectedGame?.playPrice ?? 1)} & Generate Result`}
          </button>

          {lastSpinResult && (
            <div className="p-4 rounded-xl bg-slate-900 text-white space-y-1">
              <div className="text-xs text-slate-400">
                Recorded Session <span className="font-mono">{lastSpinResult.sessionCode}</span>
              </div>
              <div className="font-display text-lg font-bold text-teal-400">
                Won: {lastSpinResult.prizeName}
              </div>
              <div className="text-xs text-slate-300">
                Verify and redeem in the queue on the right to dispense the item.
              </div>
            </div>
          )}
        </section>

        {/* Right: Pending Redemptions + Recent Shift History */}
        <section className="lg:col-span-7 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-slate-900">
                2. Pending Customer Prize Redemptions ({pendingRedemptions.length})
              </h2>
              {pendingRedemptions.length > 1 && (
                <button
                  type="button"
                  disabled={busyBatchRedeem}
                  onClick={handleClaimAllPending}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium disabled:opacity-50"
                >
                  {busyBatchRedeem
                    ? 'Claiming All...'
                    : `Claim All (${pendingRedemptions.length})`}
                </button>
              )}
            </div>
            <div className="divide-y divide-slate-100">
              {pendingRedemptions.length === 0 ? (
                <div className="p-6 text-sm text-slate-500 text-center">
                  All recorded prize obligations have been fulfilled.
                </div>
              ) : (
                pendingRedemptions.map((s) => (
                  <div
                    key={s.id}
                    className="p-4 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div>
                      <div className="font-medium text-slate-900">
                        {s.prizeName}{' '}
                        <span className="text-xs text-slate-500">
                          ({s.isConsolation ? 'Consolation' : 'Main Prize'})
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        Session <span className="font-mono">{s.sessionCode}</span> · Paid{' '}
                        {formatPeso(s.playPrice)} via {s.paymentMethod}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyRedeemId === s.redemptionId}
                      onClick={() => handleRedeem(s.redemptionId)}
                      className="min-h-[44px] px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium whitespace-nowrap disabled:opacity-50"
                    >
                      {busyRedeemId === s.redemptionId
                        ? 'Processing...'
                        : `Redeem Prize #${s.redemptionId}`}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Recent Branch Sessions
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                    <th className="py-2.5 px-4">Session</th>
                    <th className="py-2.5 px-4">Method</th>
                    <th className="py-2.5 px-4">Prize</th>
                    <th className="py-2.5 px-4">Redemption</th>
                    {user.role !== 'CASHIER' && <th className="py-2.5 px-4 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sessions.slice(0, 10).map((s) => (
                    <tr key={s.id}>
                      <td className="py-2.5 px-4 font-mono text-slate-700">{s.sessionCode}</td>
                      <td className="py-2.5 px-4 text-slate-600">
                        {s.paymentMethod} · {s.paymentStatus}
                      </td>
                      <td className="py-2.5 px-4 text-slate-900">{s.prizeName}</td>
                      <td className="py-2.5 px-4 font-medium">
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
                      {user.role !== 'CASHIER' && (
                        <td className="py-2.5 px-4 text-right">
                          {s.paymentStatus === 'COMPLETED' && (
                            <button
                              type="button"
                              onClick={() => handleRefund(s.paymentId)}
                              className="inline-flex items-center gap-1 text-red-700 hover:underline"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Refund</span>
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
