import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Gift,
  History,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Ticket,
  Trophy,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type {
  CustomerCircleSlotView,
  CustomerPaymentChannel,
  CustomerPlaySessionView,
  CustomerSelectedStageView,
  PublicBranchGameplayInfo,
} from '../shared/customerGameplay.ts';
import {
  CUSTOMER_LOSING_MESSAGE,
  CUSTOMER_PACKAGE_CIRCLES_COUNT,
} from '../shared/customerGameplay.ts';
import {
  AboveGameShowcaseStrip,
  CustomerHighlightHome,
  ShowreelModal,
} from './CustomerPrizeShowreel.tsx';
import { SantaBonusWheelModal } from './ScratchCardCanvas.tsx';

interface CustomerGameplayPageProps {
  branchCode: string;
}

interface CirclesPageResponse {
  pagination: {
    page: number;
    limit: number;
    totalPages: number;
    totalCircles: number;
    availableCircles: number;
  };
  circles: CustomerCircleSlotView[];
}

interface CustomerHistoryEntry {
  sessionToken: string;
  paymentReference: string;
  state: string;
  outcomeType: string | null;
  rewardName: string | null;
  claimCode: string | null;
  claimedAt: string | null;
  createdAt: string;
}

function readLocalHistory(key: string): CustomerHistoryEntry[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalHistory(key: string, items: CustomerHistoryEntry[]) {
  try {
    localStorage.setItem(key, JSON.stringify(items.slice(0, 20)));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Numberless stage-based Scratch Canvas strictly obeying Stage 1 -> Stage 2 -> Stage 3 order.
 * Displays ONLY Stage label ("Circle 1", "Circle 2", "Circle 3") — NEVER board circle numbers.
 */
function CustomerStageScratchCard({
  slot,
  thresholdPercent,
  busy,
  onCommitScratch,
}: {
  slot: CustomerSelectedStageView;
  thresholdPercent: number;
  busy: boolean;
  onCommitScratch: (slotIndex: number, progress: number, forceReveal?: boolean) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const revealedRef = useRef(slot.isRevealed);
  const strokesRef = useRef(0);
  const [localProgress, setLocalProgress] = useState(
    slot.isRevealed ? 100 : slot.scratchProgress
  );

  useEffect(() => {
    revealedRef.current = slot.isRevealed;
    if (slot.isRevealed) setLocalProgress(100);
  }, [slot.isRevealed]);

  const drawFoil = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const size = canvas.width;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, size, size);

    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#b45309');
    grad.addColorStop(0.45, '#fbbf24');
    grad.addColorStop(1, '#d97706');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 4;
    for (let i = -size; i < size * 2; i += 24) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i - size * 0.4, size);
      ctx.stroke();
    }

    ctx.fillStyle = '#291502';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${Math.round(size * 0.14)}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.fillText(`CIRCLE ${slot.stageNumber}`, size / 2, size * 0.43);
    if (slot.unlocked) {
      ctx.font = `700 ${Math.round(size * 0.085)}px "DM Sans", system-ui, sans-serif`;
      ctx.fillText('SCRATCH HERE', size / 2, size * 0.62);
    }
  }, [slot.stageNumber, slot.unlocked]);

  useEffect(() => {
    if (!slot.isRevealed) drawFoil();
  }, [drawFoil, slot.isRevealed]);

  const measureProgress = useCallback((): number => {
    const canvas = canvasRef.current;
    if (!canvas) return 0;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 0;
    const size = canvas.width;
    const r = size / 2;
    const img = ctx.getImageData(0, 0, size, size).data;
    let totalInside = 0;
    let transparentInside = 0;
    const step = 4;
    for (let y = 0; y < size; y += step) {
      for (let x = 0; x < size; x += step) {
        const dx = x - r;
        const dy = y - r;
        if (dx * dx + dy * dy <= r * r) {
          totalInside += 1;
          if (img[(y * size + x) * 4 + 3] < 40) transparentInside += 1;
        }
      }
    }
    return totalInside > 0 ? Math.min(100, Math.round((transparentInside / totalInside) * 100)) : 0;
  }, []);

  const eraseAt = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas || revealedRef.current || !slot.unlocked || busy) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const x = (clientX - rect.left) * (canvas.width / rect.width);
    const y = (clientY - rect.top) * (canvas.height / rect.height);

    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = canvas.width * 0.19;
    ctx.beginPath();
    if (lastPointRef.current) {
      ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
      ctx.lineTo(x, y);
      ctx.stroke();
    } else {
      ctx.arc(x, y, canvas.width * 0.1, 0, Math.PI * 2);
      ctx.fill();
    }
    lastPointRef.current = { x, y };

    strokesRef.current += 1;
    if (strokesRef.current % 6 === 0) {
      const pct = measureProgress();
      setLocalProgress(pct);
      if (pct >= thresholdPercent && !revealedRef.current) {
        revealedRef.current = true;
        setLocalProgress(100);
        onCommitScratch(slot.slotIndex, 100, true);
      }
    }
  };

  const outcomeBoxClass =
    slot.displayOutcome === 'WIN'
      ? 'bg-emerald-950/75 border-[#4ADE80]/60 text-emerald-50'
      : slot.displayOutcome === 'SANTA_BONUS'
        ? 'bg-rose-950/75 border-rose-500/60 text-rose-50'
        : 'bg-[#161618] border-[#2E2E32] text-zinc-200';

  return (
    <div
      className={`rounded-2xl border p-4 flex flex-col items-center gap-3 transition-colors ${
        slot.unlocked && !slot.isRevealed
          ? 'bg-[#121212] border-amber-400/70'
          : slot.isRevealed
            ? 'bg-[#121212] border-[#4ADE80]/45'
            : 'bg-[#101012] border-[#262626] opacity-70'
      }`}
    >
      <div className="flex items-center justify-between w-full text-xs font-semibold">
        <span className="text-[#FAFAFA]">Circle {slot.stageNumber} of 3</span>
        <span
          className={
            slot.isRevealed
              ? 'text-[#4ADE80]'
              : slot.unlocked
                ? 'text-[#FBBF24] tabular-nums'
                : 'text-[#71717A]'
          }
        >
          {slot.isRevealed ? 'Revealed' : slot.unlocked ? `${localProgress}%` : 'Locked'}
        </span>
      </div>

      <div className="relative w-44 h-44 rounded-full overflow-hidden border border-[#262626] bg-[#161618]">
        {slot.isRevealed ? (
          <div
            className={`absolute inset-0 rounded-full border-2 flex flex-col items-center justify-center p-4 text-center ${outcomeBoxClass}`}
          >
            {slot.displayOutcome === 'WIN' && (
              <>
                <Trophy className="w-8 h-8 text-[#4ADE80] mb-1" />
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#4ADE80]">
                  Winner
                </span>
                <span className="text-sm font-bold leading-tight mt-0.5 line-clamp-3">
                  {slot.displayLabel}
                </span>
              </>
            )}
            {slot.displayOutcome === 'SANTA_BONUS' && (
              <>
                <Gift className="w-8 h-8 text-rose-400 mb-1" />
                <span className="text-[11px] font-bold uppercase tracking-wider text-rose-300">
                  Santa Icon
                </span>
                <span className="text-xs font-semibold leading-tight mt-0.5">
                  Unlocks Santa Bonus Wheel
                </span>
              </>
            )}
            {slot.displayOutcome === 'LOSS' && (
              <>
                <Sparkles className="w-6 h-6 text-zinc-500 mb-1" />
                <span className="text-xs font-bold">No Prize</span>
                <span className="text-[11px] text-[#A1A1AA] mt-0.5">
                  Better luck next circle
                </span>
              </>
            )}
          </div>
        ) : (
          <div className="absolute inset-0 rounded-full bg-[#161618] flex items-center justify-center text-xs font-medium text-[#71717A]">
            Scratching...
          </div>
        )}

        {!slot.isRevealed && (
          <canvas
            ref={canvasRef}
            width={240}
            height={240}
            data-testid={`customer-scratch-canvas-${slot.stageNumber}`}
            onPointerDown={(e) => {
              if (!slot.unlocked || busy || revealedRef.current) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              drawingRef.current = true;
              lastPointRef.current = null;
              eraseAt(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (!drawingRef.current || !slot.unlocked || busy || revealedRef.current) return;
              e.preventDefault();
              eraseAt(e.clientX, e.clientY);
            }}
            onPointerUp={(e) => {
              if (!drawingRef.current) return;
              drawingRef.current = false;
              lastPointRef.current = null;
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // Ignore
              }
              if (!revealedRef.current && slot.unlocked) {
                const pct = measureProgress();
                setLocalProgress(pct);
                if (pct >= thresholdPercent) {
                  revealedRef.current = true;
                  setLocalProgress(100);
                  onCommitScratch(slot.slotIndex, 100, true);
                } else if (pct > slot.scratchProgress) {
                  onCommitScratch(slot.slotIndex, pct, false);
                }
              }
            }}
            className={`absolute inset-0 w-full h-full rounded-full touch-none select-none ${
              slot.unlocked ? 'cursor-crosshair' : 'cursor-not-allowed'
            }`}
          />
        )}

        {!slot.unlocked && !slot.isRevealed && (
          <div className="absolute inset-0 rounded-full bg-[#0A0A0A]/88 flex flex-col items-center justify-center text-zinc-100 p-3 text-center">
            <Lock className="w-6 h-6 mb-1.5 text-amber-400" />
            <span className="text-xs font-semibold leading-snug">
              Finish Circle {slot.stageNumber - 1} First
            </span>
          </div>
        )}
      </div>

      {!slot.isRevealed && slot.unlocked && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            revealedRef.current = true;
            setLocalProgress(100);
            onCommitScratch(slot.slotIndex, 100, true);
          }}
          className="min-h-[44px] w-full py-2 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#0A0A0A] text-sm font-bold transition-colors disabled:opacity-50 cursor-pointer"
        >
          Tap to Reveal Circle {slot.stageNumber}
        </button>
      )}
      {slot.isRevealed && (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#4ADE80]">
          <CheckCircle2 className="w-4 h-4" /> Circle {slot.stageNumber} Revealed
        </span>
      )}
    </div>
  );
}

export function CustomerGameplayPage({ branchCode }: CustomerGameplayPageProps) {
  const normalizedBranch = branchCode.trim().toUpperCase();
  const storageKey = useMemo(
    () => `roleta_cust_session_${normalizedBranch}`,
    [normalizedBranch]
  );
  const historyStorageKey = useMemo(
    () => `roleta_cust_history_${normalizedBranch}`,
    [normalizedBranch]
  );

  const [info, setInfo] = useState<PublicBranchGameplayInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [session, setSession] = useState<CustomerPlaySessionView | null>(null);
  const [circlesPage, setCirclesPage] = useState<CirclesPageResponse | null>(null);
  const [circlePageNum, setCirclePageNum] = useState(1);
  const [selectedTokens, setSelectedTokens] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [santaWheelOpen, setSantaWheelOpen] = useState(false);
  const [showreelOpen, setShowreelOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<CustomerHistoryEntry[]>(() =>
    typeof window !== 'undefined' ? readLocalHistory(`roleta_cust_history_${normalizedBranch}`) : []
  );
  const [refreshingHistory, setRefreshingHistory] = useState(false);
  const [winImgFailed, setWinImgFailed] = useState(false);
  const gridTouchStartX = useRef<number | null>(null);
  const joinSectionRef = useRef<HTMLElement | null>(null);

  const upsertHistoryEntry = useCallback(
    (s: CustomerPlaySessionView) => {
      const nextItem: CustomerHistoryEntry = {
        sessionToken: s.sessionToken,
        paymentReference: s.paymentReference,
        state: s.state,
        outcomeType: s.outcomeSummary?.outcomeType ?? null,
        rewardName: s.outcomeSummary?.rewardName ?? null,
        claimCode: s.outcomeSummary?.claimCode ?? null,
        claimedAt: s.outcomeSummary?.claimedAt ?? null,
        createdAt: s.createdAt,
      };
      setHistory((prev) => {
        const filtered = prev.filter((item) => item.sessionToken !== s.sessionToken);
        const merged = [nextItem, ...filtered].slice(0, 20);
        writeLocalHistory(historyStorageKey, merged);
        return merged;
      });
    },
    [historyStorageKey]
  );

  const loadBranchInfo = useCallback(async () => {
    try {
      const data = await apiRequest<PublicBranchGameplayInfo>(
        `/api/public/branch/${encodeURIComponent(branchCode)}`
      );
      setInfo(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load branch page.');
    } finally {
      setLoadingInfo(false);
    }
  }, [branchCode]);

  const loadSessionByToken = useCallback(
    async (tok: string) => {
      try {
        const res = await apiRequest<{ session: CustomerPlaySessionView }>(
          `/api/public/sessions/${encodeURIComponent(tok)}`
        );
        setSession(res.session);
        setWinImgFailed(false);
        upsertHistoryEntry(res.session);
        if (
          res.session.state === 'EXPIRED' ||
          res.session.state === 'REFUNDED' ||
          res.session.state === 'REVERSED'
        ) {
          sessionStorage.removeItem(storageKey);
        }
      } catch {
        sessionStorage.removeItem(storageKey);
        setSession(null);
      }
    },
    [storageKey, upsertHistoryEntry]
  );

  const loadCirclesPage = useCallback(async (sessToken: string, page: number) => {
    try {
      const res = await apiRequest<CirclesPageResponse>(
        `/api/public/sessions/${encodeURIComponent(sessToken)}/circles?page=${page}&limit=60`
      );
      setCirclesPage(res);
      setCirclePageNum(res.pagination.page);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load mystery circles.');
    }
  }, []);

  useEffect(() => {
    void loadBranchInfo();
    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const urlSession = params?.get('session')?.trim() || '';
    const saved = sessionStorage.getItem(storageKey) || '';
    const initialToken = urlSession || saved;
    if (initialToken) {
      sessionStorage.setItem(storageKey, initialToken);
      void loadSessionByToken(initialToken);
    }
  }, [loadBranchInfo, loadSessionByToken, storageKey]);

  // Poll automatically while awaiting Cashier Counter verification or unclaimed prize claim
  useEffect(() => {
    if (!session) return;
    if (
      session.state === 'PENDING_PAYMENT' ||
      (session.state === 'COMPLETED' &&
        session.outcomeSummary?.claimCode &&
        !session.outcomeSummary.claimedAt)
    ) {
      const id = window.setInterval(() => {
        void loadSessionByToken(session.sessionToken);
      }, 2500);
      return () => window.clearInterval(id);
    }
    return undefined;
  }, [session, loadSessionByToken]);

  useEffect(() => {
    if (session?.state === 'CIRCLE_SELECTION') {
      void loadCirclesPage(session.sessionToken, circlePageNum);
    }
  }, [session?.state, session?.sessionToken, circlePageNum, loadCirclesPage]);

  // Auto-open Santa Bonus Wheel ONLY if Stage 3 completed and backend says pendingSpin === true
  useEffect(() => {
    if (session?.santaBonus.pendingSpin) {
      setSantaWheelOpen(true);
    }
  }, [session?.santaBonus.pendingSpin]);

  // Refresh live statuses of pending/unclaimed history items when drawer opens
  async function handleRefreshHistory() {
    if (refreshingHistory || history.length === 0) return;
    setRefreshingHistory(true);
    try {
      const updates = await Promise.all(
        history.slice(0, 8).map(async (item) => {
          const needsRefresh =
            item.state === 'PENDING_PAYMENT' ||
            item.state === 'CIRCLE_SELECTION' ||
            item.state.startsWith('SCRATCH_STAGE_') ||
            (Boolean(item.claimCode) && !item.claimedAt);
          if (!needsRefresh) return item;
          try {
            const res = await apiRequest<{ session: CustomerPlaySessionView }>(
              `/api/public/sessions/${encodeURIComponent(item.sessionToken)}`
            );
            const s = res.session;
            return {
              sessionToken: s.sessionToken,
              paymentReference: s.paymentReference,
              state: s.state,
              outcomeType: s.outcomeSummary?.outcomeType ?? null,
              rewardName: s.outcomeSummary?.rewardName ?? null,
              claimCode: s.outcomeSummary?.claimCode ?? null,
              claimedAt: s.outcomeSummary?.claimedAt ?? null,
              createdAt: s.createdAt,
            };
          } catch {
            return item;
          }
        })
      );
      setHistory((prev) => {
        const remaining = prev.slice(8);
        const merged = [...updates, ...remaining].slice(0, 20);
        writeLocalHistory(historyStorageKey, merged);
        return merged;
      });
    } finally {
      setRefreshingHistory(false);
    }
  }

  function handleOpenHistory() {
    setHistoryOpen(true);
    void handleRefreshHistory();
  }

  async function handleStartCheckout(channel: CustomerPaymentChannel) {
    if (!info || busy) return;
    setError(null);
    setBusy(true);
    try {
      const nonce =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().slice(0, 12)
          : String(Date.now());
      const res = await apiRequest<{ session: CustomerPlaySessionView }>(
        `/api/public/branch/${encodeURIComponent(info.branch.code)}/checkout`,
        {
          method: 'POST',
          body: {
            channel,
            idempotencyKey: `qr-${info.branch.code}-${Date.now()}-${nonce}`,
          },
        }
      );
      sessionStorage.setItem(storageKey, res.session.sessionToken);
      upsertHistoryEntry(res.session);
      setSelectedTokens([]);
      setSession(res.session);
      if (res.session.providerCheckoutUrl) {
        window.location.href = res.session.providerCheckoutUrl;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start payment.');
    } finally {
      setBusy(false);
    }
  }

  function handleToggleCircleToken(token: string) {
    setError(null);
    setSelectedTokens((prev) => {
      if (prev.includes(token)) {
        return prev.filter((t) => t !== token);
      }
      if (prev.length >= CUSTOMER_PACKAGE_CIRCLES_COUNT) {
        return prev;
      }
      return [...prev, token];
    });
  }

  async function handleConfirmThreeCircles() {
    if (!session || selectedTokens.length !== 3 || busy) return;
    setError(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ session: CustomerPlaySessionView }>(
        `/api/public/sessions/${encodeURIComponent(session.sessionToken)}/select-circles`,
        {
          method: 'POST',
          body: { circleTokens: selectedTokens },
        }
      );
      setSession(res.session);
      upsertHistoryEntry(res.session);
      setSelectedTokens([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to lock circles. Refreshing...');
      if (session) {
        void loadCirclesPage(session.sessionToken, circlePageNum);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCommitScratch(
    slotIndex: number,
    progress: number,
    forceReveal?: boolean
  ) {
    if (!session) return;
    setError(null);
    try {
      const res = await apiRequest<{ session: CustomerPlaySessionView }>(
        `/api/public/sessions/${encodeURIComponent(session.sessionToken)}/scratch`,
        {
          method: 'POST',
          body: { slotIndex, progress, forceReveal },
        }
      );
      setSession(res.session);
      upsertHistoryEntry(res.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record scratch.');
    }
  }

  async function handleRequestSantaSpin() {
    if (!session) return null;
    try {
      const res = await apiRequest<{ session: CustomerPlaySessionView }>(
        `/api/public/sessions/${encodeURIComponent(session.sessionToken)}/santa-spin`,
        { method: 'POST', body: {} }
      );
      setSession(res.session);
      upsertHistoryEntry(res.session);
      const sp = res.session.santaBonus.spin;
      if (!sp) return null;
      return {
        id: sp.id,
        prizeId: sp.prizeId,
        prizeName: sp.prizeName,
      };
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to spin Santa Bonus Wheel.');
      return null;
    }
  }

  function handlePlayAgain() {
    sessionStorage.removeItem(storageKey);
    setSession(null);
    setSelectedTokens([]);
    setSantaWheelOpen(false);
    setError(null);
    void loadBranchInfo();
  }

  async function handleResumeHistorySession(entry: CustomerHistoryEntry) {
    setHistoryOpen(false);
    sessionStorage.setItem(storageKey, entry.sessionToken);
    await loadSessionByToken(entry.sessionToken);
  }

  if (loadingInfo) {
    return (
      <div className="dark min-h-screen bg-[#0A0A0A] text-[#FAFAFA] flex items-center justify-center p-6">
        <div className="text-sm font-medium text-[#A1A1AA] flex items-center gap-2.5">
          <RefreshCw className="w-4 h-4 animate-spin text-[#FBBF24]" />
          <span>Loading branch game experience...</span>
        </div>
      </div>
    );
  }

  if (!info) {
    return (
      <div className="dark min-h-screen bg-[#0A0A0A] text-[#FAFAFA] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#121212] rounded-2xl border border-[#262626] p-6 text-center space-y-2.5">
          <h1 className="font-display text-xl font-bold text-[#FAFAFA]">
            Branch Page Unavailable
          </h1>
          <p className="text-sm text-[#A1A1AA]">
            {error || 'We could not find an active Scratch-to-Reveal page for this QR code.'}
          </p>
        </div>
      </div>
    );
  }

  const stepIndex = !session
    ? 1
    : session.state === 'PENDING_PAYMENT'
      ? 2
      : session.state === 'CIRCLE_SELECTION'
        ? 3
        : 4;

  return (
    <div className="dark min-h-screen bg-[#0A0A0A] text-[#FAFAFA] pb-12">
      {/* Compact Sticky Top Bar (<= 56px height, obeying <= 15% mobile sticky cap) */}
      <header className="sticky top-0 z-30 h-14 bg-[#0A0A0A]/95 border-b border-[#262626]">
        <div className="max-w-5xl mx-auto h-full px-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#FAFAFA] text-[#0A0A0A] font-display font-bold text-xs flex items-center justify-center shrink-0">
              RS
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="font-display text-sm sm:text-base font-bold text-[#FAFAFA] truncate">
                  {info.branch.name}
                </h1>
              </div>
              <div className="text-[11px] text-[#A1A1AA] truncate flex items-center gap-1.5">
                <span className="truncate">{info.businessName}</span>
                <span aria-hidden="true">·</span>
                <span className={info.playable ? 'text-[#4ADE80] font-medium' : 'text-[#FBBF24] font-medium'}>
                  {info.playable ? 'Open to Play' : 'Paused'}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleOpenHistory}
            className="min-h-[40px] px-3 py-1.5 rounded-lg border border-[#262626] bg-[#121212] hover:bg-[#1C1C1E] text-xs font-medium text-[#FAFAFA] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <History className="w-3.5 h-3.5 text-[#FBBF24]" />
            <span>My Plays</span>
            {history.length > 0 && (
              <span className="text-[11px] font-mono text-[#A1A1AA] tabular-nums">
                ({history.length})
              </span>
            )}
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-5 space-y-5">
        {error && (
          <div
            role="alert"
            className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm font-medium"
          >
            {error}
          </div>
        )}

        {/* Active Step Progress Bar */}
        <div
          aria-label="Play progress"
          className="flex items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-[#121212] border border-[#262626] text-xs"
        >
          {[
            { n: 1, label: 'Join ₱5' },
            { n: 2, label: 'Pay' },
            { n: 3, label: 'Pick 3' },
            { n: 4, label: 'Scratch' },
          ].map((s, idx) => {
            const done = stepIndex > s.n;
            const current = stepIndex === s.n;
            return (
              <React.Fragment key={s.n}>
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 tabular-nums ${
                      done
                        ? 'bg-[#4ADE80] text-[#0A0A0A]'
                        : current
                          ? 'bg-[#FBBF24] text-[#0A0A0A]'
                          : 'bg-[#1C1C1E] text-[#71717A] border border-[#262626]'
                    }`}
                  >
                    {done ? <Check className="w-3 h-3" /> : s.n}
                  </span>
                  <span
                    className={`truncate ${
                      current ? 'text-[#FAFAFA] font-semibold' : done ? 'text-[#4ADE80]' : 'text-[#71717A]'
                    }`}
                  >
                    {s.label}
                  </span>
                </div>
                {idx < 3 && (
                  <div className="flex-1 h-px bg-[#262626] max-w-[40px] hidden sm:block" />
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* STAGE 1: Highlight Presentation + GSAP Prize Showcases + Direct Play Panel */}
        {!session && (
          <div className="space-y-6">
            <CustomerHighlightHome
              branchName={info.branch.name}
              availableCircles={info.activeBoard?.availableCircles ?? null}
              santaBonusEnabled={Boolean(info.activeBoard?.santaBonusEnabled)}
              standardPrizes={info.standardPrizes}
              santaBonusPrizes={info.santaBonusPrizes}
              onOpenShowreel={() => setShowreelOpen(true)}
              onJumpToJoin={() =>
                joinSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
              }
            />

            {/* Compact Play & Rules Action Deck */}
            <section
              ref={joinSectionRef}
              id="join-play-panel"
              aria-label="Join ₱5 Package"
              className="bg-[#121212] rounded-2xl border border-[#262626] p-5 sm:p-6 space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-[#FBBF24]">
                    ₱5 Package · 3 Mystery Circles
                  </div>
                  <h2 className="font-display text-xl sm:text-2xl font-bold text-[#FAFAFA] mt-0.5">
                    Start Playing
                  </h2>
                  <div className="text-xs text-[#A1A1AA] mt-0.5">{info.branch.address}</div>
                </div>
                {info.activeBoard && (
                  <div className="text-right tabular-nums shrink-0">
                    <div className="font-display text-xl font-bold text-[#4ADE80]">
                      {info.activeBoard.availableCircles.toLocaleString()}
                    </div>
                    <div className="text-xs text-[#A1A1AA]">circles open</div>
                  </div>
                )}
              </div>

              <ol className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                  { step: 1, title: 'Pay ₱5', detail: 'Counter or online' },
                  { step: 2, title: 'Pick 3 Circles', detail: 'Tap 3 gold tokens' },
                  { step: 3, title: 'Scratch 1 to 3', detail: 'Reveal each circle' },
                  { step: 4, title: 'Claim Prize', detail: 'Show claim code' },
                ].map((item) => (
                  <li
                    key={item.step}
                    className="flex items-start gap-2.5 p-3 rounded-xl bg-[#161618] border border-[#262626]"
                  >
                    <span className="w-6 h-6 rounded-full bg-amber-400/15 border border-amber-400/35 text-[#FBBF24] text-xs font-bold flex items-center justify-center shrink-0 tabular-nums">
                      {item.step}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs sm:text-sm font-semibold text-[#FAFAFA]">{item.title}</div>
                      <div className="text-xs text-[#A1A1AA] truncate">{item.detail}</div>
                    </div>
                  </li>
                ))}
              </ol>

              {/* Verbatim Required Rule Disclosure */}
              <div className="rounded-xl bg-[#161618] border border-amber-500/25 p-3.5 text-xs text-zinc-200 leading-relaxed flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
                <p>{info.disclosureText}</p>
              </div>

              {info.playable ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {info.paymentCapabilities.onlinePaymongoEnabled && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleStartCheckout('ONLINE_PAYMONGO')}
                      className="w-full min-h-[52px] py-3.5 px-5 rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052E16] font-display text-sm sm:text-base font-extrabold flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      <CreditCard className="w-5 h-5" />
                      <span>{busy ? 'Opening...' : 'Pay ₱5 Online'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartCheckout('CASHIER_CASH')}
                    className={`w-full min-h-[52px] py-3.5 px-5 rounded-xl font-display text-sm sm:text-base font-extrabold flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer ${
                      info.paymentCapabilities.onlinePaymongoEnabled
                        ? 'bg-[#FAFAFA] hover:bg-zinc-200 text-[#0A0A0A]'
                        : 'sm:col-span-2 bg-[#FBBF24] hover:bg-amber-300 text-[#0A0A0A]'
                    }`}
                  >
                    <Ticket className="w-5 h-5" />
                    <span>{busy ? 'Creating Code...' : 'Pay ₱5 at Cashier Counter'}</span>
                  </button>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[#161618] border border-[#262626] text-center text-sm font-medium text-[#A1A1AA]">
                  {info.unavailableReason || 'Branch closed'}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ABOVE-GAME SHOWCASE STRIP: Always visible above Stages 2-4 while customer is playing */}
        {session && (
          <AboveGameShowcaseStrip
            standardPrizes={info.standardPrizes}
            santaBonusPrizes={info.santaBonusPrizes}
            santaBonusEnabled={Boolean(info.activeBoard?.santaBonusEnabled)}
            onOpenShowreel={() => setShowreelOpen(true)}
          />
        )}

        {/* STAGE 2: PENDING PAYMENT */}
        {session && session.state === 'PENDING_PAYMENT' && (
          <section className="max-w-xl mx-auto bg-[#121212] rounded-2xl border border-amber-500/40 p-5 sm:p-7 text-center space-y-5">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#FBBF24]">
              <Clock className="w-4 h-4" /> Counter Verification
            </div>
            <h2 className="font-display text-2xl font-bold text-[#FAFAFA]">
              Show Code to Cashier
            </h2>
            <div className="py-4 px-6 rounded-2xl bg-[#0A0A0A] border border-[#262626] inline-block">
              <div className="text-[11px] uppercase tracking-widest text-[#71717A]">
                Reference · ₱5.00
              </div>
              <div className="font-mono text-2xl sm:text-3xl font-bold tracking-wider text-[#FBBF24] mt-1 tabular-nums">
                {session.paymentReference}
              </div>
            </div>
            <div className="text-xs sm:text-sm text-[#A1A1AA]">
              Pay ₱5 at counter · Circles unlock after confirmation
            </div>
            {session.providerCheckoutUrl && (
              <div>
                <a
                  href={session.providerCheckoutUrl}
                  className="inline-flex items-center justify-center min-h-[48px] px-6 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#34D399] text-[#052E16] text-sm font-bold"
                >
                  Open Online Payment
                </a>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => void loadSessionByToken(session.sessionToken)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#262626] bg-[#161618] hover:bg-[#1C1C1E] text-sm font-medium text-[#FAFAFA] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Refresh Status</span>
              </button>
              <button
                type="button"
                onClick={handlePlayAgain}
                className="min-h-[44px] px-4 py-2 rounded-xl text-sm font-medium text-[#A1A1AA] hover:text-[#FAFAFA] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </section>
        )}

        {/* STAGE 3: NUMBERLESS CIRCLE SELECTION */}
        {session && session.state === 'CIRCLE_SELECTION' && (
          <section className="bg-[#121212] rounded-2xl border border-[#262626] p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-[#4ADE80]">
                  Paid · ₱5 Package
                </div>
                <h2 className="font-display text-xl font-bold text-[#FAFAFA] mt-0.5">
                  Pick 3 Mystery Circles
                </h2>
                <div className="text-xs text-[#A1A1AA] mt-0.5">
                  Swipe or use Prev / Next
                </div>
              </div>
              <div className="px-3.5 py-2 rounded-xl bg-[#161618] border border-[#4ADE80]/35 text-[#4ADE80] text-sm font-bold tabular-nums">
                {selectedTokens.length} of 3 selected
              </div>
            </div>

            {circlesPage && (
              <>
                <div className="flex items-center justify-between gap-2 text-xs text-[#A1A1AA] bg-[#161618] rounded-xl px-3 py-2 border border-[#262626]">
                  <button
                    type="button"
                    disabled={circlePageNum <= 1}
                    onClick={() => setCirclePageNum((p) => Math.max(1, p - 1))}
                    className="min-h-[40px] px-3 py-1 rounded-lg border border-[#262626] bg-[#121212] hover:bg-[#1C1C1E] text-[#FAFAFA] font-semibold disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" /> Prev
                  </button>
                  <span className="font-medium tabular-nums text-center">
                    Section {circlesPage.pagination.page} of {circlesPage.pagination.totalPages} ·{' '}
                    {circlesPage.pagination.availableCircles.toLocaleString()} open
                  </span>
                  <button
                    type="button"
                    disabled={circlePageNum >= circlesPage.pagination.totalPages}
                    onClick={() =>
                      setCirclePageNum((p) =>
                        Math.min(circlesPage.pagination.totalPages, p + 1)
                      )
                    }
                    className="min-h-[40px] px-3 py-1 rounded-lg border border-[#262626] bg-[#121212] hover:bg-[#1C1C1E] text-[#FAFAFA] font-semibold disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                  >
                    Next <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                {/* Numberless Swipeable Grid (ZERO numbers or IDs rendered) */}
                <div
                  onTouchStart={(e) => {
                    gridTouchStartX.current = e.touches[0]?.clientX ?? null;
                  }}
                  onTouchEnd={(e) => {
                    const endX = e.changedTouches[0]?.clientX ?? null;
                    if (gridTouchStartX.current !== null && endX !== null) {
                      const dx = endX - gridTouchStartX.current;
                      if (dx < -40 && circlePageNum < circlesPage.pagination.totalPages) {
                        setCirclePageNum((p) => p + 1);
                      } else if (dx > 40 && circlePageNum > 1) {
                        setCirclePageNum((p) => p - 1);
                      }
                    }
                    gridTouchStartX.current = null;
                  }}
                  className="grid grid-cols-5 sm:grid-cols-6 gap-2.5 py-1"
                >
                  {circlesPage.circles.map((circle, idx) => {
                    const isPicked = selectedTokens.includes(circle.circleToken);
                    const isAvailable = circle.status === 'AVAILABLE';
                    const pickOrder = isPicked
                      ? selectedTokens.indexOf(circle.circleToken) + 1
                      : null;
                    return (
                      <button
                        key={circle.circleToken}
                        type="button"
                        disabled={!isAvailable || busy}
                        aria-label={
                          isAvailable
                            ? `Mystery circle slot${isPicked ? ' selected' : ''}`
                            : 'Already scratched circle'
                        }
                        aria-pressed={isPicked}
                        data-testid={`mystery-circle-${idx}`}
                        onClick={() => handleToggleCircleToken(circle.circleToken)}
                        className={`aspect-square min-h-[48px] rounded-full flex items-center justify-center transition-transform select-none cursor-pointer ${
                          !isAvailable
                            ? 'bg-[#18181B] border border-[#262626] text-zinc-600 cursor-not-allowed opacity-45'
                            : isPicked
                              ? 'bg-[#10B981] border-2 border-[#4ADE80] text-[#052E16] scale-105'
                              : 'bg-gradient-to-br from-amber-300 via-amber-400 to-amber-600 border border-amber-300/60 text-amber-950 hover:scale-105 active:scale-95'
                        }`}
                      >
                        {!isAvailable ? (
                          <span className="w-2 h-2 rounded-full bg-zinc-600" />
                        ) : isPicked ? (
                          <CheckCircle2 className="w-6 h-6" aria-label={`Picked ${pickOrder}`} />
                        ) : (
                          <Sparkles className="w-5 h-5 text-amber-950/80" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            <div className="pt-3 border-t border-[#262626] flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="text-xs text-[#A1A1AA]">
                Shuffled circles · Tap 3 to lock
              </div>
              <button
                type="button"
                disabled={selectedTokens.length !== 3 || busy}
                onClick={() => void handleConfirmThreeCircles()}
                className="w-full sm:w-auto min-h-[48px] px-6 py-3 rounded-xl bg-[#4ADE80] hover:bg-emerald-300 text-[#052E16] font-display text-sm sm:text-base font-extrabold disabled:opacity-40 whitespace-nowrap cursor-pointer"
              >
                {busy
                  ? 'Locking Circles...'
                  : selectedTokens.length === 3
                    ? 'Confirm Your Three Circles'
                    : `Select ${3 - selectedTokens.length} More Circle${3 - selectedTokens.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </section>
        )}

        {/* STAGE 4: SEQUENTIAL SCRATCH 1 -> 2 -> 3 */}
        {session &&
          (session.state.startsWith('SCRATCH_STAGE_') ||
            session.state === 'CIRCLE_SELECTION_CONFIRMED' ||
            session.state === 'SANTA_BONUS_PENDING' ||
            session.state === 'SANTA_BONUS_COMPLETED' ||
            session.state === 'COMPLETED') && (
            <section className="space-y-5">
              <div className="bg-[#121212] rounded-2xl border border-[#262626] p-4 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                  <div>
                    <h2 className="font-display text-xl font-bold text-[#FAFAFA]">
                      Scratch Circles 1 to 3
                    </h2>
                    <div className="text-xs text-[#A1A1AA] mt-0.5">
                      Reveal Circle 1 to unlock next
                    </div>
                  </div>
                  <span className="text-xs font-mono font-semibold text-[#71717A] tabular-nums">
                    {session.paymentReference}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {session.selectedSlots.map((slot) => (
                    <CustomerStageScratchCard
                      key={slot.circleToken}
                      slot={slot}
                      thresholdPercent={session.revealThresholdPercent}
                      busy={busy}
                      onCommitScratch={(idx, pct, force) =>
                        void handleCommitScratch(idx, pct, force)
                      }
                    />
                  ))}
                </div>
              </div>

              {/* Conditional Santa Bonus Prompt Button (appears ONLY if pendingSpin === true) */}
              {session.santaBonus.pendingSpin && !santaWheelOpen && (
                <div className="bg-[#181214] border border-rose-500/45 rounded-2xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
                  <div className="text-center sm:text-left">
                    <div className="text-xs font-bold uppercase tracking-wider text-rose-400">
                      Santa Icon Revealed
                    </div>
                    <h3 className="font-display text-xl font-bold text-[#FAFAFA] mt-0.5">
                      You Unlocked 1 Free Santa Bonus Wheel Spin
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSantaWheelOpen(true)}
                    className="min-h-[48px] px-6 py-3 rounded-xl bg-[#FBBF24] hover:bg-amber-300 text-[#0A0A0A] font-display font-extrabold text-sm whitespace-nowrap cursor-pointer"
                  >
                    Open Santa Bonus Wheel
                  </button>
                </div>
              )}

              {/* Final Outcome Summary */}
              {session.outcomeSummary && (
                <section
                  aria-label="Final Scratch Result Summary"
                  className={`rounded-2xl border p-5 sm:p-7 text-center space-y-4 ${
                    session.outcomeSummary.outcomeType === 'LOSS_NO_REWARD'
                      ? 'bg-[#121212] border-[#262626]'
                      : 'bg-[#121212] border-[#4ADE80]/50'
                  }`}
                >
                  {session.outcomeSummary.outcomeType === 'LOSS_NO_REWARD' ? (
                    <>
                      <Sparkles className="w-9 h-9 text-zinc-500 mx-auto" />
                      <h3 className="font-display text-2xl font-bold text-[#FAFAFA]">
                        {CUSTOMER_LOSING_MESSAGE}
                      </h3>
                      <div className="text-sm text-[#A1A1AA]">
                        {info.branch.name} · ₱5 Package · Try again
                      </div>
                    </>
                  ) : (
                    <>
                      {session.outcomeSummary.rewardImageUrl && !winImgFailed && (
                        <img
                          src={session.outcomeSummary.rewardImageUrl}
                          alt={session.outcomeSummary.rewardName ?? 'Won prize'}
                          referrerPolicy="no-referrer"
                          onError={() => setWinImgFailed(true)}
                          className="w-40 h-28 object-cover rounded-xl mx-auto border border-[#4ADE80]/40"
                        />
                      )}
                      <div>
                        <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#4ADE80]">
                          <Trophy className="w-4 h-4" />
                          <span>
                            {session.outcomeSummary.outcomeType === 'SANTA_BONUS'
                              ? 'Santa Bonus Winner'
                              : 'Prize Winner'}
                          </span>
                        </div>
                        <h3 className="font-display text-2xl font-bold text-[#FAFAFA] mt-1.5">
                          {session.outcomeSummary.rewardName}
                        </h3>
                      </div>

                      {session.outcomeSummary.claimCode && (
                        <div className="inline-block px-6 py-3.5 rounded-2xl bg-[#0A0A0A] border border-[#262626]">
                          <div className="text-[11px] uppercase tracking-widest text-[#71717A]">
                            Cashier Claim Code
                          </div>
                          <div className="font-mono text-2xl font-bold text-[#FBBF24] mt-0.5 tabular-nums">
                            {session.outcomeSummary.claimCode}
                          </div>
                        </div>
                      )}

                      <div className="text-sm text-[#A1A1AA] max-w-md mx-auto">
                        {session.outcomeSummary.claimedAt
                          ? 'Prize claimed at counter'
                          : 'Show code to cashier'}
                      </div>
                    </>
                  )}

                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={handlePlayAgain}
                      className="min-h-[48px] px-6 py-3 rounded-xl bg-[#FAFAFA] hover:bg-zinc-200 text-[#0A0A0A] font-display font-bold text-sm sm:text-base cursor-pointer"
                    >
                      Play Another ₱5 Package
                    </button>
                  </div>
                </section>
              )}
            </section>
          )}

        {/* Expired / Refunded State Recovery */}
        {session &&
          (session.state === 'EXPIRED' ||
            session.state === 'REFUNDED' ||
            session.state === 'REVERSED') && (
            <section className="max-w-lg mx-auto bg-[#121212] rounded-2xl border border-[#262626] p-6 text-center space-y-3">
              <h2 className="font-display text-xl font-bold text-[#FAFAFA]">
                Session {session.state.toLowerCase()}
              </h2>
              <div className="text-sm text-[#A1A1AA]">
                Session closed · Start a new ₱5 play
              </div>
              <button
                type="button"
                onClick={handlePlayAgain}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#FAFAFA] hover:bg-zinc-200 text-[#0A0A0A] text-sm font-bold cursor-pointer"
              >
                Start Fresh Session
              </button>
            </section>
          )}
      </main>

      {/* My Play History Drawer / Bottom Sheet */}
      {historyOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="My Play History"
          className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setHistoryOpen(false)}
        >
          <div
            className="w-full sm:max-w-md bg-[#121212] border border-[#262626] rounded-t-2xl sm:rounded-2xl max-h-[82vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[#262626] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="font-display text-base font-bold text-[#FAFAFA]">
                  My Play History
                </h2>
                <div className="text-xs text-[#A1A1AA]">
                  {info.branch.name} · Tap to resume
                </div>
              </div>
              <button
                type="button"
                aria-label="Close play history"
                onClick={() => setHistoryOpen(false)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-zinc-400 hover:bg-[#1C1C1E] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {history.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <Ticket className="w-7 h-7 text-zinc-600 mx-auto" />
                  <div className="text-sm font-medium text-[#FAFAFA]">No plays yet</div>
                  <div className="text-xs text-[#A1A1AA]">
                    Codes and results appear here
                  </div>
                </div>
              ) : (
                history.map((item) => {
                  const isWin =
                    item.outcomeType === 'WIN' || item.outcomeType === 'SANTA_BONUS';
                  return (
                    <button
                      key={item.sessionToken}
                      type="button"
                      onClick={() => void handleResumeHistorySession(item)}
                      className="w-full text-left p-3.5 rounded-xl border border-[#262626] bg-[#161618] hover:bg-[#1C1C1E] transition-colors flex items-center justify-between gap-3 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-xs font-semibold text-[#FBBF24] truncate">
                          {item.paymentReference}
                        </div>
                        <div className="text-sm font-semibold text-[#FAFAFA] truncate mt-0.5">
                          {item.rewardName
                            ? item.rewardName
                            : item.outcomeType === 'LOSS_NO_REWARD'
                              ? 'Completed · No Prize'
                              : item.state.replace(/_/g, ' ')}
                        </div>
                        <div className="text-xs text-[#A1A1AA] mt-0.5 tabular-nums">
                          {item.claimCode
                            ? `Claim: ${item.claimCode} · ${item.claimedAt ? 'Claimed' : 'Ready to Claim'}`
                            : new Date(item.createdAt).toLocaleString()}
                        </div>
                      </div>
                      <span
                        className={`text-xs font-semibold shrink-0 ${
                          isWin
                            ? 'text-[#4ADE80]'
                            : item.state === 'PENDING_PAYMENT'
                              ? 'text-[#FBBF24]'
                              : 'text-[#A1A1AA]'
                        }`}
                      >
                        {item.state === 'COMPLETED' || item.state === 'SANTA_BONUS_COMPLETED'
                          ? isWin
                            ? item.claimedAt
                              ? 'Claimed'
                              : 'Claim'
                            : 'Done'
                          : 'Resume'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Conditional Santa Bonus Wheel Modal — strictly mounted ONLY when Santa icon triggered! */}
      {santaWheelOpen && session && (session.santaBonus.triggered || session.santaBonus.spin) && (
        <SantaBonusWheelModal
          playCode={session.paymentReference}
          slices={info.santaWheelSlices}
          existingSpin={
            session.santaBonus.spin
              ? {
                  id: session.santaBonus.spin.id,
                  spinCode: session.santaBonus.spin.spinCode,
                  prizeId: session.santaBonus.spin.prizeId,
                  prizeName: session.santaBonus.spin.prizeName,
                  colorHex: session.santaBonus.spin.colorHex,
                  unitCost: 0,
                  status: session.santaBonus.spin.status,
                }
              : null
          }
          busy={busy}
          onRequestServerSpin={handleRequestSantaSpin}
          onClaimBonusPrize={async () => {
            setSantaWheelOpen(false);
          }}
          claimButtonLabel="Show Claim Code"
          onClose={() => setSantaWheelOpen(false)}
        />
      )}

      <ShowreelModal
        open={showreelOpen}
        onClose={() => setShowreelOpen(false)}
        standardPrizes={info.standardPrizes}
        santaBonusPrizes={info.santaBonusPrizes}
        branchName={info.branch.name}
      />
    </div>
  );
}
