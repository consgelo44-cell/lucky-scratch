import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Disc,
  ShieldAlert,
  WifiOff,
  CheckCircle2,
  Volume2,
  VolumeX,
  Zap,
  Smile,
  Heart,
  ShieldCheck,
  Lock,
  Unlock,
  KeyRound,
  Clock,
  X,
} from 'lucide-react';
import { apiRequest, formatPeso } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import { getWheelIconForPrize } from '../lib/wheelIcons.ts';
import { formatCountdown, type SpinLockStatusRecord } from './CashierSpinLockCard.tsx';
import { ChristmasToggle } from './ChristmasThemeOverlay.tsx';
import {
  unlockWheelAudio,
  playSpinStartSound,
  playWheelTick,
  playPrizeRevealSound,
} from '../lib/wheelAudio.ts';
import { polarToCartesian, describeSector, evaluateSpinEase } from '../lib/wheelGeometry.ts';
import type {
  BranchDeviceRecord,
  BranchRecord,
  GameConfigRecord,
  GameSessionRecord,
  LegalAuthorizationRecord,
  PaymentMethod,
  PlayEligibilityResult,
} from '../shared/types.ts';

interface CustomerRoletaScreenProps {
  businessName: string;
  branches: BranchRecord[];
  initialBranchId: number | null;
  initialGameId?: number;
  initialDeviceId?: number | null;
  initialPaymentMethod?: PaymentMethod;
  isOnline: boolean;
  christmasEnabled?: boolean;
  onToggleChristmas?: () => void;
  onExitTablet: () => void;
}

export function CustomerRoletaScreen({
  businessName,
  branches,
  initialBranchId,
  initialGameId,
  initialDeviceId,
  initialPaymentMethod = 'CASH',
  isOnline,
  christmasEnabled = false,
  onToggleChristmas,
  onExitTablet,
}: CustomerRoletaScreenProps) {
  const [branchId, setBranchId] = useState<number>(initialBranchId ?? branches[0]?.id ?? 1);
  const [games, setGames] = useState<GameConfigRecord[]>([]);
  const [devices, setDevices] = useState<BranchDeviceRecord[]>([]);
  const [gameId, setGameId] = useState<number>(initialGameId ?? 0);
  const [deviceId, setDeviceId] = useState<number | null>(initialDeviceId ?? null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(initialPaymentMethod);
  const [eligibility, setEligibility] = useState<PlayEligibilityResult | null>(null);
  const [legalAuth, setLegalAuth] = useState<LegalAuthorizationRecord | null>(null);

  const [wheelRotation, setWheelRotation] = useState<number>(0);
  const [spinning, setSpinning] = useState<boolean>(false);
  const [windingUp, setWindingUp] = useState<boolean>(false);
  const [pointerKick, setPointerKick] = useState<number>(0);
  const [lightStep, setLightStep] = useState<number>(0);
  const [celebrationKey, setCelebrationKey] = useState<number>(0);
  const [customerMood, setCustomerMood] = useState<'happy' | 'loved' | null>(null);
  const [pendingResult, setPendingResult] = useState<GameSessionRecord | null>(null);
  const [revealedResult, setRevealedResult] = useState<GameSessionRecord | null>(null);
  const [redeeming, setRedeeming] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [turboSpin, setTurboSpin] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [spinLock, setSpinLock] = useState<SpinLockStatusRecord | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [pinModalMode, setPinModalMode] = useState<'UNLOCK' | 'EXIT' | null>(null);
  const [pinInput, setPinInput] = useState<string>('');
  const [pinSpins, setPinSpins] = useState<number>(1);
  const [pinPaymentMethod, setPinPaymentMethod] = useState<PaymentMethod>(initialPaymentMethod);
  const [pinBusy, setPinBusy] = useState<boolean>(false);
  const [pinError, setPinError] = useState<string | null>(null);

  const soundEnabledRef = useRef<boolean>(true);
  const spinningRef = useRef<boolean>(false);
  const spinTimerRef = useRef<number | null>(null);
  const kickTimerRef = useRef<number | null>(null);
  const windTimerRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const idempotencyRef = useRef<string>(
    `tab-${Date.now()}-${
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().slice(0, 12)
        : 'init'
    }`
  );

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    spinningRef.current = spinning;
  }, [spinning]);

  useEffect(() => {
    const intervalMs = spinning ? 95 : revealedResult ? 180 : 650;
    const id = window.setInterval(() => {
      setLightStep((prev) => (prev + 1) % 24);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [spinning, revealedResult]);

  useEffect(() => {
    if (!spinLock?.activePass) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNowMs(t);
      if (spinLock.activePass && new Date(spinLock.activePass.expiresAt).getTime() <= t) {
        void loadTabletStatus(branchId, gameId || initialGameId);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [spinLock?.activePass?.id, branchId, gameId]);

  useEffect(() => {
    return () => {
      if (spinTimerRef.current !== null) {
        window.clearTimeout(spinTimerRef.current);
      }
      if (kickTimerRef.current !== null) {
        window.clearTimeout(kickTimerRef.current);
      }
      if (windTimerRef.current !== null) {
        window.clearTimeout(windTimerRef.current);
      }
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  async function loadTabletStatus(targetBranchId: number, targetGameId?: number) {
    setError(null);
    try {
      const [gRes, dRes] = await Promise.all([
        apiRequest<{ games: GameConfigRecord[] }>(`/api/games?branchId=${targetBranchId}`),
        apiRequest<{ devices: BranchDeviceRecord[] }>('/api/devices'),
      ]);
      const activeGames = gRes.games.filter((g) => g.isActive);
      setGames(activeGames);
      const branchDevs = dRes.devices.filter((d) => d.branchId === targetBranchId);
      setDevices(branchDevs);

      const resolvedGameId =
        targetGameId && activeGames.some((g) => g.id === targetGameId)
          ? targetGameId
          : activeGames[0]?.id ?? 0;
      setGameId(resolvedGameId);

      const resolvedDevId =
        deviceId && branchDevs.some((d) => d.id === deviceId)
          ? deviceId
          : branchDevs[0]?.id ?? null;
      setDeviceId(resolvedDevId);

      if (resolvedGameId > 0) {
        const [stRes, lockRes] = await Promise.all([
          apiRequest<{
            eligibility: PlayEligibilityResult;
            legalAuthorization: LegalAuthorizationRecord | null;
          }>(
            `/api/play/status?branchId=${targetBranchId}&gameId=${resolvedGameId}${
              resolvedDevId ? `&deviceId=${resolvedDevId}` : ''
            }`
          ),
          apiRequest<{ status: SpinLockStatusRecord }>(
            `/api/play/spin-lock/status?branchId=${targetBranchId}&gameId=${resolvedGameId}`
          ).catch(() => null),
        ]);
        setEligibility(stRes.eligibility);
        setLegalAuth(stRes.legalAuthorization);
        if (lockRes?.status) {
          setSpinLock(lockRes.status);
          if (lockRes.status.activePass) {
            setPaymentMethod(lockRes.status.activePass.paymentMethod);
          }
        }
      } else {
        setEligibility({ allowed: false, reasons: ['No active Roleta game is configured for this branch.'] });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect to server.');
    }
  }

  useEffect(() => {
    loadTabletStatus(branchId, gameId || initialGameId);
  }, [branchId]);

  useLiveSync(['games', 'inventory', 'play', 'legal', 'branches', 'system'], () => {
    if (!spinningRef.current) {
      void loadTabletStatus(branchId, gameId || initialGameId);
    }
  });

  async function handleSelectGame(nextGameId: number) {
    setRevealedResult(null);
    setGameId(nextGameId);
    if (!nextGameId) return;
    try {
      const stRes = await apiRequest<{
        eligibility: PlayEligibilityResult;
        legalAuthorization: LegalAuthorizationRecord | null;
      }>(
        `/api/play/status?branchId=${branchId}&gameId=${nextGameId}${
          deviceId ? `&deviceId=${deviceId}` : ''
        }`
      );
      setEligibility(stRes.eligibility);
      setLegalAuth(stRes.legalAuthorization);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load selected game status.');
    }
  }

  const currentBranch = branches.find((b) => b.id === branchId);
  const currentGame = games.find((g) => g.id === gameId) ?? null;
  const activePrizes = useMemo(
    () =>
      (currentGame?.prizes ?? [])
        .filter((p) => p.isActive)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id),
    [currentGame]
  );

  const isLockEnforced = Boolean(spinLock?.requireCashierApproval);
  const activePass =
    spinLock?.activePass && new Date(spinLock.activePass.expiresAt).getTime() > nowMs
      ? spinLock.activePass
      : null;
  const spinBlockedByLock = isLockEnforced && (!activePass || activePass.remainingSpins <= 0);

  function openPinModal(mode: 'UNLOCK' | 'EXIT') {
    setPinInput('');
    setPinError(null);
    setPinSpins(1);
    setPinPaymentMethod(paymentMethod);
    setPinModalMode(mode);
  }

  async function handlePinModalSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPinError(null);
    if (!/^\d{4,8}$/.test(pinInput.trim())) {
      setPinError('Enter your 4 to 8 digit Cashier PIN.');
      return;
    }
    setPinBusy(true);
    try {
      if (pinModalMode === 'EXIT') {
        await apiRequest<{ verified: boolean }>('/api/play/spin-lock/verify-pin', {
          method: 'POST',
          body: { branchId, pin: pinInput.trim() },
        });
        setPinModalMode(null);
        setPinInput('');
        onExitTablet();
        return;
      }
      const res = await apiRequest<{ status: SpinLockStatusRecord }>('/api/play/spin-lock/unlock', {
        method: 'POST',
        body: {
          branchId,
          pin: pinInput.trim(),
          approvedSpins: pinSpins,
          paymentMethod: pinPaymentMethod,
          gameId: currentGame?.id ?? null,
          deviceId,
        },
      });
      setSpinLock(res.status);
      setPaymentMethod(pinPaymentMethod);
      setError(null);
      setPinModalMode(null);
      setPinInput('');
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Incorrect Cashier PIN.');
    } finally {
      setPinBusy(false);
    }
  }

  async function handleManualRelock() {
    try {
      const res = await apiRequest<{ status: SpinLockStatusRecord }>('/api/play/spin-lock/cancel', {
        method: 'POST',
        body: { branchId },
      });
      setSpinLock(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to lock wheel.');
    }
  }

  async function handleSpinClick() {
    if (!isOnline || spinning || !currentGame) return;
    if (eligibility && !eligibility.allowed) return;
    if (spinBlockedByLock) {
      openPinModal('UNLOCK');
      return;
    }

    if (soundEnabledRef.current) {
      unlockWheelAudio();
    }

    setError(null);
    setRevealedResult(null);
    setCustomerMood(null);
    setWindingUp(true);
    setSpinning(true);

    try {
      const res = await apiRequest<{ session: GameSessionRecord }>('/api/play/spin', {
        method: 'POST',
        body: {
          idempotencyKey: idempotencyRef.current,
          branchId,
          gameId: currentGame.id,
          deviceId,
          paymentMethod: activePass ? activePass.paymentMethod : paymentMethod,
          authorizationId: activePass?.id ?? null,
        },
      });

      const session = res.session;
      setPendingResult(session);

      if (soundEnabledRef.current) {
        playSpinStartSound();
      }

      // Rotate wheel so backend-determined sliceIndex lands cleanly under top pointer (0 deg)
      const count = Math.max(1, activePrizes.length);
      const sliceDeg = 360 / count;
      const sliceCenterDeg = session.sliceIndex * sliceDeg + sliceDeg / 2;
      const targetMod = (360 - sliceCenterDeg) % 360;
      const startRotation = wheelRotation;
      const currentMod = ((startRotation % 360) + 360) % 360;
      const deltaMod = (targetMod - currentMod + 360) % 360;
      const extraTurns = turboSpin ? 5 : 7;
      const nextRotation = startRotation + extraTurns * 360 + deltaMod;

      // Subtle playful pullback anticipation before launching forward
      const windUpMs = turboSpin ? 90 : 180;
      setWheelRotation(startRotation - 14);

      windTimerRef.current = window.setTimeout(() => {
        setWindingUp(false);
        setWheelRotation(nextRotation);

        // Synchronize wooden-peg tick sounds & physical pointer deflection with each peg crossing 0 deg
        if (rafIdRef.current !== null) {
          window.cancelAnimationFrame(rafIdRef.current);
        }
        const durationMs = turboSpin ? 1800 : 4400;
        const startTime = performance.now();
        let lastSliceBoundary = Math.floor(startRotation / sliceDeg);
        let lastTickTime = 0;

        const tickFrame = (now: number) => {
          const elapsed = now - startTime;
          const t = Math.min(1, elapsed / durationMs);
          const eased = evaluateSpinEase(t);
          const currentAngle = startRotation + (nextRotation - startRotation) * eased;
          const currentBoundary = Math.floor(currentAngle / sliceDeg);

          if (currentBoundary > lastSliceBoundary) {
            lastSliceBoundary = currentBoundary;
            if (now - lastTickTime >= 36) {
              lastTickTime = now;
              if (soundEnabledRef.current) {
                playWheelTick(t);
              }
              const kickAngle = t < 0.7 ? -22 : -13;
              setPointerKick(kickAngle);
              if (kickTimerRef.current !== null) {
                window.clearTimeout(kickTimerRef.current);
              }
              kickTimerRef.current = window.setTimeout(() => setPointerKick(0), 65);
            }
          }

          if (t < 1) {
            rafIdRef.current = window.requestAnimationFrame(tickFrame);
          } else {
            rafIdRef.current = null;
            setPointerKick(0);
          }
        };
        rafIdRef.current = window.requestAnimationFrame(tickFrame);

        spinTimerRef.current = window.setTimeout(() => {
          setSpinning(false);
          setPointerKick(0);
          setRevealedResult(session);
          setCelebrationKey((k) => k + 1);
          if (soundEnabledRef.current) {
            playPrizeRevealSound(session.isConsolation);
          }
          loadTabletStatus(branchId, currentGame.id);
        }, durationMs);
      }, windUpMs);

      // Prepare fresh idempotency key for the NEXT play after this spin finishes
      const nextNonce =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().slice(0, 12)
          : String(Date.now());
      idempotencyRef.current = `tab-${branchId}-${Date.now()}-${nextNonce}`;
    } catch (err) {
      setWindingUp(false);
      setSpinning(false);
      setPointerKick(0);
      setError(err instanceof Error ? err.message : 'Unable to start spin.');
    }
  }

  async function handleStaffRedeemFromTablet() {
    if (!revealedResult || revealedResult.redemptionStatus !== 'PENDING' || redeeming) return;
    setRedeeming(true);
    setError(null);
    try {
      await apiRequest(`/api/redemptions/${revealedResult.redemptionId}/redeem`, {
        method: 'POST',
      });
      setRevealedResult({ ...revealedResult, redemptionStatus: 'REDEEMED' });
      loadTabletStatus(branchId, gameId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to redeem prize.');
    } finally {
      setRedeeming(false);
    }
  }

  const sliceCount = Math.max(1, activePrizes.length);
  const sliceDeg = 360 / sliceCount;

  return (
    <div
      className="min-h-screen bg-slate-950 text-slate-100 flex flex-col"
      data-testid="customer-roleta-screen"
      data-spinning={spinning ? 'true' : 'false'}
    >
      {/* Clean Tablet Top Bar */}
      <header className="px-4 sm:px-8 py-4 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-teal-600 flex items-center justify-center font-display font-bold text-white">
            RS
          </div>
          <div>
            <div className="font-display font-bold text-lg text-white leading-tight">
              {businessName}
            </div>
            <div className="text-xs text-slate-400">
              {currentBranch?.name ?? 'Store Branch'} · Official Digital Roleta
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {onToggleChristmas && (
            <ChristmasToggle enabled={christmasEnabled} onToggle={onToggleChristmas} />
          )}
          <button
            type="button"
            aria-pressed={soundEnabled}
            onClick={() => {
              const next = !soundEnabled;
              setSoundEnabled(next);
              if (next) {
                unlockWheelAudio();
                playWheelTick(0.2);
              }
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors ${
              soundEnabled
                ? 'border-teal-700/70 bg-teal-950/60 text-teal-300 hover:bg-teal-900/60'
                : 'border-slate-700 bg-slate-900 text-slate-400 hover:bg-slate-800'
            }`}
          >
            {soundEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            <span>{soundEnabled ? 'Sound On' : 'Muted'}</span>
          </button>

          <button
            type="button"
            aria-pressed={turboSpin}
            disabled={spinning}
            onClick={() => setTurboSpin((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 ${
              turboSpin
                ? 'border-amber-600/70 bg-amber-950/60 text-amber-300 hover:bg-amber-900/60'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            <span>{turboSpin ? 'Turbo 1.8s' : 'Standard 4.2s'}</span>
          </button>

          {games.length > 0 && (
            <>
              <label htmlFor="tab-game" className="sr-only">
                Select Roleta Wheel
              </label>
              <select
                id="tab-game"
                value={gameId}
                disabled={spinning}
                onChange={(e) => handleSelectGame(Number(e.target.value))}
                className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200"
              >
                {games.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({formatPeso(g.playPrice)})
                  </option>
                ))}
              </select>
            </>
          )}

          <label htmlFor="tab-branch" className="sr-only">
            Select Branch
          </label>
          <select
            id="tab-branch"
            value={branchId}
            disabled={spinning}
            onChange={(e) => {
              setRevealedResult(null);
              setBranchId(Number(e.target.value));
            }}
            className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200"
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              if (isLockEnforced) {
                openPinModal('EXIT');
              } else {
                onExitTablet();
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200"
          >
            {isLockEnforced ? <Lock className="w-3.5 h-3.5 text-amber-400" /> : <ArrowLeft className="w-3.5 h-3.5" />}
            <span>{isLockEnforced ? 'Staff Exit (PIN)' : 'Back to Operations'}</span>
          </button>
        </div>
      </header>

      {isLockEnforced && spinBlockedByLock && (
        <div
          role="status"
          data-testid="roleta-locked-banner"
          className="bg-slate-900 border-b border-amber-500/50 text-amber-100 px-4 sm:px-6 py-2.5 text-xs sm:text-sm font-medium flex flex-wrap items-center justify-center gap-3"
        >
          <span className="inline-flex items-center gap-2">
            <Lock className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              <strong>Wheel Locked</strong> — Please pay at the counter and wait for the cashier to unlock your spin.
            </span>
          </span>
          <button
            type="button"
            onClick={() => openPinModal('UNLOCK')}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>Cashier Unlock (PIN)</span>
          </button>
        </div>
      )}

      {isLockEnforced && activePass && !spinBlockedByLock && (
        <div
          role="status"
          data-testid="roleta-unlocked-banner"
          className="bg-emerald-950 border-b border-emerald-500/60 text-emerald-100 px-4 sm:px-6 py-2.5 text-xs sm:text-sm font-medium flex flex-wrap items-center justify-center gap-3"
        >
          <span className="inline-flex items-center gap-2">
            <Unlock className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              <strong>Paid Spin Ready!</strong> {activePass.remainingSpins} spin
              {activePass.remainingSpins === 1 ? '' : 's'} left ({activePass.paymentMethod}) ·{' '}
              <span className="font-mono text-emerald-300">{activePass.passCode}</span>
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-xs text-emerald-300 font-mono">
            <Clock className="w-3.5 h-3.5" />
            {formatCountdown(activePass.expiresAt, nowMs)}
          </span>
          <button
            type="button"
            disabled={spinning}
            onClick={handleManualRelock}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-emerald-500/50 hover:bg-red-950 hover:border-red-500/60 text-xs text-emerald-100"
          >
            <Lock className="w-3 h-3" />
            <span>Lock Now</span>
          </button>
        </div>
      )}

      {!isOnline && (
        <div
          role="alert"
          className="bg-red-700 text-white px-6 py-3 text-sm font-medium flex items-center justify-center gap-2"
        >
          <WifiOff className="w-4 h-4" />
          <span>Tablet Offline — New paid plays are locked until connection is restored.</span>
        </div>
      )}

      {eligibility && !eligibility.allowed && (
        <div
          role="alert"
          className="bg-amber-600 text-white px-6 py-3 text-sm font-medium flex items-center justify-center gap-2 text-center"
        >
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>Paid Play Disabled: {eligibility.reasons[0]}</span>
        </div>
      )}

      {/* Main Tablet Split: Left Wheel Showcase, Right Transparent Rules, Prizes & Spin Control */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-8 py-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        {/* Wheel Column */}
        <div className="lg:col-span-7 flex flex-col items-center justify-center">
          <div className="relative w-[min(86vw,340px)] h-[min(86vw,340px)] sm:w-[468px] sm:h-[468px] flex items-center justify-center">
            {/* Soft ambient spotlight behind wheel */}
            <div
              aria-hidden="true"
              className={`absolute inset-4 rounded-full blur-3xl transition-opacity duration-500 pointer-events-none ${
                spinning
                  ? 'bg-amber-500/25 opacity-100'
                  : revealedResult && !revealedResult.isConsolation
                  ? 'bg-emerald-400/30 opacity-100'
                  : 'bg-teal-500/15 opacity-80'
              }`}
            />

            {/* Celebratory Confetti Burst on Win Reveal */}
            {revealedResult && celebrationKey > 0 && (
              <div
                key={celebrationKey}
                aria-hidden="true"
                className="absolute inset-0 pointer-events-none z-30 overflow-visible"
              >
                {Array.from({ length: revealedResult.isConsolation ? 16 : 28 }).map((_, idx, arr) => {
                  const angle = (idx / arr.length) * Math.PI * 2 + (idx % 3) * 0.12;
                  const distance = (revealedResult.isConsolation ? 130 : 185) + (idx % 4) * 32;
                  const tx = Math.round(Math.cos(angle) * distance);
                  const ty = Math.round(Math.sin(angle) * distance - 40);
                  const rot = (idx % 2 === 0 ? 1 : -1) * (220 + (idx % 5) * 90);
                  const colors = ['#F59E0B', '#14B8A6', '#F43F5E', '#FDE047', '#38BDF8', '#A78BFA'];
                  const color = colors[idx % colors.length];
                  const dur = `${1.05 + (idx % 4) * 0.18}s`;
                  return (
                    <span
                      key={idx}
                      className="roleta-confetti-piece absolute left-1/2 top-1/2 block rounded-sm"
                      style={
                        {
                          width: idx % 3 === 0 ? '10px' : '7px',
                          height: idx % 3 === 0 ? '10px' : '14px',
                          backgroundColor: color,
                          '--tx': `${tx}px`,
                          '--ty': `${ty}px`,
                          '--rot': `${rot}deg`,
                          '--dur': dur,
                        } as React.CSSProperties
                      }
                    />
                  );
                })}
              </div>
            )}

            {/* Outer Marquee Bezel with 24 Chase Bulbs */}
            <div
              aria-hidden="true"
              className="absolute inset-0 rounded-full bg-gradient-to-b from-slate-800 via-slate-900 to-slate-950 border-2 border-amber-400/40 shadow-[0_24px_70px_rgba(0,0,0,0.65)]"
            >
              <svg viewBox="0 0 468 468" className="w-full h-full">
                {Array.from({ length: 24 }).map((_, i) => {
                  const pos = polarToCartesian(234, 234, 222, i * 15);
                  const isLit = spinning
                    ? i % 3 === lightStep % 3
                    : revealedResult
                    ? (i + lightStep) % 2 === 0
                    : (i + lightStep) % 2 === 0;
                  const bulbColor =
                    revealedResult && !revealedResult.isConsolation
                      ? i % 2 === 0
                        ? '#FDE047'
                        : '#2DD4BF'
                      : i % 2 === 0
                      ? '#FBBF24'
                      : '#FDE68A';
                  return (
                    <g key={i}>
                      {isLit && (
                        <circle
                          cx={pos.x}
                          cy={pos.y}
                          r="8.5"
                          fill={bulbColor}
                          opacity="0.28"
                        />
                      )}
                      <circle
                        cx={pos.x}
                        cy={pos.y}
                        r={isLit ? '4.8' : '3.8'}
                        fill={isLit ? bulbColor : '#334155'}
                        stroke="#0F172A"
                        strokeWidth="1.2"
                      />
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Springy Deflecting Top Pointer */}
            <div
              aria-hidden="true"
              className="absolute -top-2.5 left-1/2 z-20 drop-shadow-[0_6px_12px_rgba(0,0,0,0.6)]"
              style={{
                transformOrigin: '50% 10px',
                transform: `translateX(-50%) rotate(${pointerKick}deg)`,
                transition: 'transform 65ms cubic-bezier(0.22, 1.4, 0.36, 1)',
              }}
            >
              <svg width="44" height="50" viewBox="0 0 44 50">
                <defs>
                  <linearGradient id="pointerGold" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#FDE68A" />
                    <stop offset="50%" stopColor="#F59E0B" />
                    <stop offset="100%" stopColor="#B45309" />
                  </linearGradient>
                </defs>
                <path
                  d="M22 47 L6 12 C4 7 8 2 14 2 L30 2 C36 2 40 7 38 12 Z"
                  fill="url(#pointerGold)"
                  stroke="#FFFFFF"
                  strokeWidth="3"
                  strokeLinejoin="round"
                />
                <circle cx="22" cy="12" r="4.5" fill="#0F172A" stroke="#FEF3C7" strokeWidth="1.5" />
              </svg>
            </div>

            {/* Rotating Wheel SVG */}
            <div
              className="relative w-[89%] h-[89%] rounded-full border-4 border-amber-200/30 shadow-inner overflow-hidden bg-slate-900"
              style={{
                transform: `rotate(${wheelRotation}deg)`,
                transition: windingUp
                  ? `transform ${turboSpin ? '90ms' : '180ms'} ease-out`
                  : spinning
                  ? `transform ${turboSpin ? '1.8s' : '4.4s'} cubic-bezier(0.12, 0.85, 0.16, 1)`
                  : 'none',
              }}
            >
              <svg viewBox="0 0 400 400" className="w-full h-full">
                <defs>
                  <radialGradient id="wheelSheen" cx="50%" cy="42%" r="58%">
                    <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.18" />
                    <stop offset="68%" stopColor="#FFFFFF" stopOpacity="0.02" />
                    <stop offset="100%" stopColor="#0F172A" stopOpacity="0.32" />
                  </radialGradient>
                </defs>

                {activePrizes.length === 0 ? (
                  <circle cx="200" cy="200" r="196" fill="#1E293B" />
                ) : (
                  activePrizes.map((prize, i) => {
                    const startAngle = i * sliceDeg;
                    const endAngle = (i + 1) * sliceDeg;
                    const midAngle = startAngle + sliceDeg / 2;
                    const path = describeSector(200, 200, 198, startAngle, endAngle);
                    const iconRadius = activePrizes.length > 8 ? 154 : 150;
                    const textRadius = activePrizes.length > 8 ? 105 : 104;
                    const iconPos = polarToCartesian(200, 200, iconRadius, midAngle);
                    const textPos = polarToCartesian(200, 200, textRadius, midAngle);
                    const pegPos = polarToCartesian(200, 200, 191, startAngle);
                    const icon = getWheelIconForPrize(prize.name, prize.category, prize.isConsolation);
                    const isWinner =
                      !spinning && revealedResult && revealedResult.sliceIndex === i;
                    const medallionR = activePrizes.length > 8 ? 15 : 19;
                    const iconScale = activePrizes.length > 8 ? 0.85 : 1.05;

                    return (
                      <g key={prize.id}>
                        <path
                          d={path}
                          fill={prize.colorHex}
                          stroke={isWinner ? '#FEF08A' : '#0F172A'}
                          strokeWidth={isWinner ? '4.5' : '2.5'}
                        />
                        {isWinner && (
                          <path d={path} fill="#FFFFFF" opacity="0.16" />
                        )}

                        {/* Entertaining Vector Prize Icon Medallion */}
                        <g
                          transform={`translate(${iconPos.x}, ${iconPos.y}) rotate(${midAngle})`}
                        >
                          <circle
                            cx="0"
                            cy="0"
                            r={medallionR}
                            fill="rgba(15, 23, 42, 0.34)"
                            stroke={prize.isConsolation ? 'rgba(255,255,255,0.45)' : '#FDE68A'}
                            strokeWidth="1.6"
                          />
                          <g transform={`scale(${iconScale}) translate(-12, -12)`}>
                            {icon.paths.map((d, pi) => (
                              <path
                                key={pi}
                                d={d}
                                fill="none"
                                stroke={prize.isConsolation ? '#FFFFFF' : '#FEF9C3'}
                                strokeWidth="1.9"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            ))}
                            {icon.circles?.map((c, ci) => (
                              <circle
                                key={ci}
                                cx={c.cx}
                                cy={c.cy}
                                r={c.r}
                                fill={c.fill ?? '#FFFFFF'}
                              />
                            ))}
                          </g>
                        </g>

                        {/* Crisp Slice Label */}
                        <text
                          x={textPos.x}
                          y={textPos.y}
                          fill="#FFFFFF"
                          fontSize={activePrizes.length > 8 ? '9.5' : activePrizes.length > 6 ? '10.5' : '12'}
                          fontWeight="800"
                          textAnchor="middle"
                          dominantBaseline="middle"
                          style={{ textShadow: '0 1px 2px rgba(15,23,42,0.75)' }}
                          transform={`rotate(${midAngle}, ${textPos.x}, ${textPos.y})`}
                        >
                          {prize.name.length > 13
                            ? `${prize.name.slice(0, 12)}…`
                            : prize.name}
                        </text>

                        {/* Brass Rim Peg Pin */}
                        <circle
                          cx={pegPos.x}
                          cy={pegPos.y}
                          r="4.2"
                          fill="#FEF3C7"
                          stroke="#78350F"
                          strokeWidth="1.4"
                        />
                      </g>
                    );
                  })
                )}

                {/* Tactile Radial Gloss Overlay */}
                <circle cx="200" cy="200" r="198" fill="url(#wheelSheen)" pointerEvents="none" />
              </svg>
            </div>

            {/* Interactive Center Hub Spin Button */}
            <button
              type="button"
              aria-label={spinBlockedByLock ? 'Wheel locked — waiting for cashier PIN' : 'Tap center hub to spin Roleta'}
              disabled={
                spinning ||
                !isOnline ||
                !currentGame ||
                spinBlockedByLock ||
                (eligibility ? !eligibility.allowed : true)
              }
              onClick={handleSpinClick}
              className={`absolute z-10 w-[23%] h-[23%] rounded-full bg-gradient-to-b from-slate-800 to-slate-950 border-4 shadow-[0_8px_24px_rgba(0,0,0,0.65)] flex flex-col items-center justify-center text-white transition-transform active:scale-95 disabled:opacity-75 disabled:cursor-not-allowed ${
                spinBlockedByLock
                  ? 'border-slate-600'
                  : 'border-amber-400'
              } ${
                !spinning && !spinBlockedByLock && isOnline && eligibility?.allowed ? 'roleta-hub-ready hover:scale-105 cursor-pointer' : ''
              }`}
            >
              {spinBlockedByLock ? (
                <>
                  <Lock className="w-4 h-4 text-amber-400 mb-0.5" />
                  <span className="font-display font-extrabold text-[9px] sm:text-[10px] tracking-wider text-amber-300 leading-none">
                    LOCKED
                  </span>
                </>
              ) : (
                <>
                  <span className="font-display font-extrabold text-[11px] sm:text-xs tracking-wider text-amber-300 leading-none">
                    {spinning ? 'GOOD' : 'SPIN'}
                  </span>
                  <span className="font-display font-bold text-[9px] sm:text-[10px] tracking-widest text-white/90 mt-1 leading-none">
                    {spinning ? 'LUCK!' : 'SWERTE'}
                  </span>
                </>
              )}
            </button>
          </div>

          {/* Joyful Result Reveal Banner */}
          {revealedResult && (() => {
            const wonSlice = activePrizes[revealedResult.sliceIndex];
            const wonIcon = getWheelIconForPrize(
              revealedResult.prizeName,
              wonSlice?.category,
              revealedResult.isConsolation
            );
            return (
              <div
                role="status"
                data-testid="roleta-result-banner"
                className={`roleta-reveal-pop mt-6 w-full max-w-md rounded-2xl p-5 text-center space-y-2.5 border ${
                  revealedResult.isConsolation
                    ? 'bg-slate-900 border-teal-500/60'
                    : 'bg-gradient-to-b from-slate-900 to-slate-950 border-amber-400/80 shadow-[0_12px_40px_rgba(245,158,11,0.18)]'
                }`}
              >
                <div className="flex items-center justify-center">
                  <div
                    className={`w-12 h-12 rounded-2xl flex items-center justify-center border ${
                      revealedResult.isConsolation
                        ? 'bg-teal-950/90 border-teal-400/50'
                        : 'bg-amber-500/20 border-amber-300/70'
                    }`}
                  >
                    <svg viewBox="0 0 24 24" className="w-7 h-7">
                      {wonIcon.paths.map((d, pi) => (
                        <path
                          key={pi}
                          d={d}
                          fill="none"
                          stroke={revealedResult.isConsolation ? '#5EEAD4' : '#FDE047'}
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ))}
                      {wonIcon.circles?.map((c, ci) => (
                        <circle key={ci} cx={c.cx} cy={c.cy} r={c.r} fill={c.fill ?? '#FDE047'} />
                      ))}
                    </svg>
                  </div>
                </div>
                <div
                  className={`text-xs font-semibold ${
                    revealedResult.isConsolation ? 'text-teal-300' : 'text-amber-300'
                  }`}
                >
                  {revealedResult.isConsolation
                    ? 'Guaranteed Treat — Every Spin Wins!'
                    : 'Congratulations — Featured Prize Winner!'}
                </div>
                <div className="font-display text-2xl font-bold text-white">
                  {revealedResult.prizeName}
                </div>
                <div className="text-xs text-slate-300">
                  Session <span className="font-mono text-white">{revealedResult.sessionCode}</span> ·{' '}
                  {revealedResult.redemptionStatus === 'REDEEMED'
                    ? 'Redeemed at Counter'
                    : 'Show this screen to counter staff to claim your prize.'}
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {revealedResult.redemptionStatus === 'PENDING' && (
                    <button
                      type="button"
                      disabled={redeeming}
                      onClick={handleStaffRedeemFromTablet}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{redeeming ? 'Confirming...' : 'Staff: Mark Claimed'}</span>
                    </button>
                  )}
                </div>

                {/* Friendly Customer Satisfaction Reaction */}
                <div className="pt-2 border-t border-slate-800/80 flex items-center justify-center gap-3 text-xs text-slate-400">
                  {customerMood ? (
                    <span className="text-emerald-300 font-medium">
                      Thank you for spinning with {businessName}!
                    </span>
                  ) : (
                    <>
                      <span>Enjoyed the spin?</span>
                      <button
                        type="button"
                        onClick={() => setCustomerMood('happy')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
                      >
                        <Smile className="w-3.5 h-3.5 text-teal-400" />
                        <span>Fun!</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setCustomerMood('loved')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
                      >
                        <Heart className="w-3.5 h-3.5 text-amber-400" />
                        <span>Loved it!</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })()}
        </div>

        {/* Right Info, Transparent Odds & Spin Control */}
        <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-5">
          <div>
            <div className="text-xs font-medium text-teal-400">
              {currentGame ? `${formatPeso(currentGame.playPrice)} per Play · Every Spin Wins` : 'Game Loading'}
            </div>
            <h1 className="font-display text-2xl font-bold text-white mt-1">
              {currentGame?.name ?? 'Digital Roleta'}
            </h1>
            <p className="text-sm text-slate-300 mt-1">{currentGame?.description}</p>
          </div>

          {/* Transparent Prize & Approved Probability Table with Matching Icons */}
          <div className="border-t border-slate-800 pt-4">
            <div className="flex items-center justify-between mb-2.5">
              <h2 className="text-xs font-semibold text-slate-300">
                Published Prizes &amp; Fixed Probabilities
              </h2>
              <span className="inline-flex items-center gap-1 text-[11px] text-teal-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Fair Draw</span>
              </span>
            </div>
            <div className="space-y-2">
              {activePrizes.map((p) => {
                const icon = getWheelIconForPrize(p.name, p.category, p.isConsolation);
                return (
                  <div
                    key={p.id}
                    className="flex items-center justify-between text-sm py-1.5 border-b border-slate-800/70 last:border-0"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-6 h-6 rounded-md shrink-0 flex items-center justify-center border border-white/15"
                        style={{ backgroundColor: p.colorHex }}
                      >
                        <svg viewBox="0 0 24 24" className="w-3.5 h-3.5">
                          {icon.paths.map((d, pi) => (
                            <path
                              key={pi}
                              d={d}
                              fill="none"
                              stroke="#FFFFFF"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          ))}
                        </svg>
                      </span>
                      <span className="text-slate-100 truncate">{p.name}</span>
                    </div>
                    <div className="font-mono text-xs text-slate-300 tabular-nums shrink-0">
                      {p.probabilityPercent}% · Stock {p.productId ? p.availableStock : '∞'}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Payment Confirmation Method (Staff-Assisted) */}
          <div className="border-t border-slate-800 pt-4 space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Counter Payment Confirmed Via</span>
              <div className="flex items-center gap-1">
                {(['CASH', 'GCASH', 'OTHER'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={spinning || isLockEnforced}
                    onClick={() => setPaymentMethod(m)}
                    className={`px-2.5 py-1 rounded text-xs font-medium disabled:opacity-60 ${
                      paymentMethod === m
                        ? 'bg-teal-600 text-white'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            {error && (
              <div role="alert" className="p-2.5 rounded-lg bg-red-950 border border-red-800 text-red-200 text-xs">
                {error}
              </div>
            )}

            {spinBlockedByLock ? (
              <button
                type="button"
                disabled={!isOnline || !currentGame || (eligibility ? !eligibility.allowed : true)}
                onClick={() => openPinModal('UNLOCK')}
                data-testid="roleta-unlock-pin-btn"
                className="w-full min-h-[56px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-display font-bold text-base transition-colors flex items-center justify-center gap-2 disabled:opacity-40"
              >
                <Lock className="w-5 h-5" />
                <span>Locked — Cashier Unlock (PIN)</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  spinning ||
                  !isOnline ||
                  !currentGame ||
                  (eligibility ? !eligibility.allowed : true)
                }
                onClick={handleSpinClick}
                className="w-full min-h-[56px] rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-display font-bold text-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-40"
              >
                <Disc className={`w-5 h-5 ${spinning ? 'animate-spin' : ''}`} />
                <span>
                  {spinning
                    ? 'Spinning Wheel...'
                    : activePass
                      ? `Spin Roleta (${activePass.remainingSpins} Paid Left)`
                      : `Spin Roleta (${formatPeso(currentGame?.playPrice ?? 1)})`}
                </span>
              </button>
            )}
          </div>

          <div className="border-t border-slate-800 pt-3 text-xs text-slate-400 space-y-1">
            <div>Rules: {currentGame?.rulesText}</div>
            {legalAuth && (
              <div>
                Permit Ref: <span className="font-mono text-slate-300">{legalAuth.referenceNumber}</span> (
                {legalAuth.issuingAuthority})
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Cashier PIN Modal (Unlock Paid Spin or Exit Kiosk) */}
      {pinModalMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={pinModalMode === 'EXIT' ? 'Cashier PIN to Exit Tablet' : 'Cashier PIN to Unlock Spin'}
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <form
            onSubmit={handlePinModalSubmit}
            className="w-full max-w-sm rounded-2xl bg-slate-900 border border-slate-700 p-6 space-y-4 text-slate-100 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-400/50 flex items-center justify-center">
                  <KeyRound className="w-4 h-4 text-amber-300" />
                </div>
                <div>
                  <h2 className="font-display font-bold text-base text-white">
                    {pinModalMode === 'EXIT' ? 'Staff Exit Verification' : 'Cashier Spin Unlock'}
                  </h2>
                  <p className="text-xs text-slate-400">
                    {pinModalMode === 'EXIT'
                      ? 'Enter Cashier PIN to leave customer wheel mode.'
                      : 'Confirm customer paid, then enter Cashier PIN.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPinModalMode(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
                aria-label="Close PIN dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {pinModalMode === 'UNLOCK' && (
              <div className="space-y-3">
                <div>
                  <span className="block text-xs text-slate-300 mb-1.5">Paid Spins to Allow</span>
                  <div className="grid grid-cols-4 gap-2">
                    {[1, 2, 3, 5].map((cnt) => (
                      <button
                        key={cnt}
                        type="button"
                        onClick={() => setPinSpins(cnt)}
                        className={`py-2 rounded-lg text-sm font-bold border ${
                          pinSpins === cnt
                            ? 'bg-amber-500 text-slate-950 border-amber-400'
                            : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
                        }`}
                      >
                        {cnt}x
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <span className="block text-xs text-slate-300 mb-1.5">Payment Received Via</span>
                  <div className="grid grid-cols-3 gap-2">
                    {(['CASH', 'GCASH', 'OTHER'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setPinPaymentMethod(m)}
                        className={`py-1.5 rounded-lg text-xs font-semibold border ${
                          pinPaymentMethod === m
                            ? 'bg-teal-600 text-white border-teal-500'
                            : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div>
              <label htmlFor="kiosk-cashier-pin" className="block text-xs text-slate-300 mb-1.5">
                Cashier PIN (4–8 digits)
              </label>
              <input
                id="kiosk-cashier-pin"
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={8}
                autoFocus
                autoComplete="off"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
                placeholder="••••"
                className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-center text-xl font-mono tracking-[0.5em] text-white focus:outline-none focus:border-amber-400"
              />
            </div>

            {pinError && (
              <div role="alert" className="p-2.5 rounded-lg bg-red-950 border border-red-800 text-red-200 text-xs">
                {pinError}
              </div>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPinModalMode(null)}
                className="flex-1 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={pinBusy || pinInput.length < 4}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold disabled:opacity-50"
              >
                {pinBusy
                  ? 'Checking...'
                  : pinModalMode === 'EXIT'
                    ? 'Exit to Staff'
                    : `Unlock ${pinSpins} Spin${pinSpins === 1 ? '' : 's'}`}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
