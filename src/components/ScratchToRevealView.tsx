import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  Gift,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { apiRequest, downloadAuthorizedFile } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type {
  AuthUser,
  BranchRecord,
  PaymentMethod,
  ScratchConfigProposalRecord,
} from '../shared/types.ts';
import {
  INFEASIBLE_ROIC_MESSAGE,
  type AutoConfigCandidateOption,
  type AutoConfigProposalResult,
  type ScratchBatchStatus,
  type ScratchCategory,
  type ScratchFinancialProjection,
  type ScratchPlayMode,
} from '../shared/scratchHelpers.ts';
import { SantaBonusWheelModal, ScratchCircleCard } from './ScratchCardCanvas.tsx';
import { getScratchPlayStep } from '../shared/friendlyGuides.ts';
import { PrizePhotoUploaderPanel } from './PrizePhotoUploaderPanel.tsx';

interface ProductOption {
  id: number;
  sku: string;
  name: string;
  unit_cost?: number;
  unitCost?: number;
}

interface GameSetItem {
  id: number;
  code: string;
  name: string;
  category: ScratchCategory;
  branchId: number | null;
  description: string;
  themeKey: string;
  minAge: number;
  requiresAgeVerification: boolean;
  legalVerified: boolean;
  legalNotes: string;
  singlePlayEnabled: boolean;
  singlePrice: number;
  package3Enabled: boolean;
  package3Price: number;
  package3LossCandyProductId: number | null;
  package3LossCandyName: string | null;
  package3LossCandyQty: number;
  singleConsolationEnabled: boolean;
  singleConsolationProductId: number | null;
  singleConsolationName: string | null;
  singleConsolationQty: number;
  targetProfitPercent: number;
  maxRewardBudgetPercent: number;
  revealThresholdPercent: number;
  reservationTtlSeconds: number;
  isActive: boolean;
}

interface BatchListItem {
  id: number;
  batchCode: string;
  name: string;
  gameSetId: number;
  gameSetName: string;
  category: ScratchCategory;
  themeKey: string;
  legalVerified: boolean;
  branchId: number;
  branchName: string;
  branchCode: string;
  totalCircles: number;
  status: ScratchBatchStatus;
  singlePlayEnabled: boolean;
  singlePrice: number;
  package3Enabled: boolean;
  package3Price: number;
  package3LossCandyQty: number;
  singleConsolationEnabled: boolean;
  revealThresholdPercent: number;
  santaBonusEnabled: boolean;
  santaTriggerCount: number;
  counts: { available: number; reserved: number; sold: number; revealed: number };
  actualSales: { totalPlays: number; grossSales: number; rewardCost: number };
}

interface BatchDetailResponse {
  batch: {
    id: number;
    batchCode: string;
    name: string;
    gameSetId: number;
    branchId: number;
    configVersion: number;
    totalCircles: number;
    status: ScratchBatchStatus;
    publishedRulesText: string;
    santaBonusEnabled: boolean;
    santaTriggerCount: number;
    counts: { available: number; reserved: number; sold: number; revealed: number };
  };
  gameSet: GameSetItem;
  prizes: Array<{
    id: number;
    poolType: 'MAIN' | 'SANTA_WHEEL';
    productId: number | null;
    name: string;
    colorHex: string;
    unitCost: number;
    totalQuantity: number;
    remainingQuantity: number;
    availableStock: number | null;
  }>;
  projection: ScratchFinancialProjection;
  pagination: { page: number; pageSize: number; totalCircles: number; totalPages: number };
  circles: Array<{
    circleNumber: number;
    status: 'AVAILABLE' | 'RESERVED' | 'SOLD' | 'REVEALED';
    playId: number | null;
  }>;
  auditTrail: Array<{
    id: number;
    action: string;
    from_status: string | null;
    to_status: string | null;
    reason: string;
    actor_name: string | null;
    created_at: string;
  }>;
}

interface PlayItem {
  id: number;
  playCode: string;
  batchId: number;
  category: ScratchCategory;
  playMode: ScratchPlayMode;
  status: 'RESERVED' | 'PAID' | 'REVEALED' | 'CLAIMED' | 'EXPIRED' | 'CANCELLED' | 'REFUNDED';
  customerLabel: string;
  paymentMethod: PaymentMethod;
  price: number;
  selectedCircles: number[];
  outcomeType: 'WIN' | 'SANTA_BONUS' | 'LOSS_CONSOLATION' | 'LOSS_NO_REWARD' | null;
  winningCircleNumber: number | null;
  rewardName: string;
  rewardQuantity: number;
  rewardTotalCost: number;
  rulesSnapshot: string;
  santaBonusStatus: 'NONE' | 'ELIGIBLE' | 'SPUN' | 'CLAIMED';
  santaSpin: {
    id: number;
    spinCode: string;
    prizeId: number | null;
    prizeName: string;
    colorHex: string;
    unitCost: number;
    status: 'SPUN' | 'CLAIMED';
  } | null;
  circles: Array<{
    circleNumber: number;
    status: string;
    scratchProgress: number;
    revealedAt: string | null;
    displayOutcome: 'WIN' | 'SANTA_BONUS' | 'LOSS' | null;
    displayLabel: string;
  }>;
  reservedUntil: string | null;
  createdAt: string;
}

interface ReportSummary {
  totalPlays: number;
  singles: number;
  packages3: number;
  circlesSold: number;
  wins: number;
  santaBonuses: number;
  consolations: number;
  claimed: number;
  actualWinRatePercent: number;
  grossSales: number;
  netRevenue: number;
  rewardCost: number;
  maxRewardBudget60: number;
  rewardRatioPercent: number;
  contributionBeforeOpEx: number;
  contributionMarginPercent: number;
}

interface ScratchToRevealViewProps {
  user: AuthUser;
  branches: BranchRecord[];
  selectedBranchId: number | null;
}

type ScratchTab = 'play' | 'batches' | 'sets' | 'photos' | 'reports';

const ACTIVE_PLAY_STORAGE_KEY = 'rs_active_scratch_play_id';

const STATUS_BADGE: Record<ScratchBatchStatus, string> = {
  DRAFT: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  REVIEW: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  APPROVED: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  ACTIVE: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
  PAUSED: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300',
  COMPLETED: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300',
  ARCHIVED: 'bg-slate-200 text-slate-500 dark:bg-slate-800 dark:text-slate-500',
};

function php(amount: number): string {
  return `₱${Number(amount || 0).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function ScratchToRevealView({
  user,
  branches,
  selectedBranchId,
}: ScratchToRevealViewProps) {
  const isOwner = user.role === 'OWNER';
  const canManage = user.role === 'OWNER' || user.role === 'MANAGER';
  const defaultBranchId = selectedBranchId ?? branches[0]?.id ?? null;

  const [tab, setTab] = useState<ScratchTab>('play');
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Core data
  const [gameSets, setGameSets] = useState<GameSetItem[]>([]);
  const [batches, setBatches] = useState<BatchListItem[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<number | null>(null);
  const [batchDetail, setBatchDetail] = useState<BatchDetailResponse | null>(null);
  const [boardPage, setBoardPage] = useState(1);

  // Play board state
  const [playMode, setPlayMode] = useState<ScratchPlayMode>('PACKAGE_3');
  const [selectedCircles, setSelectedCircles] = useState<number[]>([]);
  const [customerLabel, setCustomerLabel] = useState('');
  const [ageVerified, setAgeVerified] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [activePlay, setActivePlay] = useState<PlayItem | null>(null);
  const [recentPlays, setRecentPlays] = useState<PlayItem[]>([]);
  const [santaModalOpen, setSantaModalOpen] = useState(false);
  const [pinLockEnabled, setPinLockEnabled] = useState(false);
  const [cashierPin, setCashierPin] = useState('');

  // Inline refund state (Owner/Manager)
  const [refundingPlayId, setRefundingPlayId] = useState<number | null>(null);
  const [refundReason, setRefundReason] = useState('Customer requested refund prior to claim');

  // Engine 2 Auto-Config Proposal Generator state
  const [proposals, setProposals] = useState<ScratchConfigProposalRecord[]>([]);
  const [genTargetRoic, setGenTargetRoic] = useState('40');
  const [genInvestedCapital, setGenInvestedCapital] = useState('');
  const [genOpexOverride, setGenOpexOverride] = useState('');
  const [genFeePercent, setGenFeePercent] = useState('1');
  const [selectedOptionByProposal, setSelectedOptionByProposal] = useState<Record<number, string>>({});
  const [editCirclesByProposal, setEditCirclesByProposal] = useState<Record<number, string>>({});
  const [editSantaByProposal, setEditSantaByProposal] = useState<Record<number, string>>({});
  const [reviewNoteByProposal, setReviewNoteByProposal] = useState<Record<number, string>>({});

  // Reports state
  const [reportData, setReportData] = useState<{
    consolidated: ReportSummary;
    byCategory: { ADULT: ReportSummary; YOUTH: ReportSummary };
    recentPlays: Array<{
      playCode: string;
      batchCode: string;
      branchName: string;
      category: ScratchCategory;
      playMode: ScratchPlayMode;
      status: string;
      price: number;
      outcomeType: string | null;
      rewardName: string;
      rewardCost: number;
      createdAt: string;
    }>;
  } | null>(null);

  // New Game Set form
  const [gsName, setGsName] = useState('');
  const [gsCategory, setGsCategory] = useState<ScratchCategory>('ADULT');
  const [gsTheme, setGsTheme] = useState<'classic_gold' | 'festive_santa' | 'youth_arcade' | 'emerald_vip'>('classic_gold');
  const [gsSinglePrice, setGsSinglePrice] = useState('1');
  const [gsPkg3Price, setGsPkg3Price] = useState('5');
  const [gsCandyProdId, setGsCandyProdId] = useState<string>('');
  const [gsCandyQty, setGsCandyQty] = useState('3');
  const [gsSingleConsolEnabled, setGsSingleConsolEnabled] = useState(false);
  const [gsSingleConsolProdId, setGsSingleConsolProdId] = useState<string>('');
  const [gsSingleConsolQty, setGsSingleConsolQty] = useState('1');
  const [gsLegalNotes, setGsLegalNotes] = useState('');

  // New Batch wizard form
  const [bGameSetId, setBGameSetId] = useState<string>('');
  const [bBranchId, setBBranchId] = useState<string>(defaultBranchId ? String(defaultBranchId) : '');
  const [bName, setBName] = useState('');
  const [bTotalCircles, setBTotalCircles] = useState('300');
  const [bPkg3Share, setBPkg3Share] = useState('80');
  const [bOpEx, setBOpEx] = useState('0');
  const [bSantaEnabled, setBSantaEnabled] = useState(true);
  const [bSantaTriggers, setBSantaTriggers] = useState('2');
  const [bPrizes, setBPrizes] = useState<
    Array<{
      poolType: 'MAIN' | 'SANTA_WHEEL';
      productId: number | null;
      name: string;
      unitCost: number;
      totalQuantity: number;
      colorHex: string;
    }>
  >([]);
  const [simMessage, setSimMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!bBranchId && defaultBranchId) setBBranchId(String(defaultBranchId));
  }, [bBranchId, defaultBranchId]);

  const effectiveLockBranchId = batchDetail?.batch.branchId ?? defaultBranchId;

  useEffect(() => {
    if (!effectiveLockBranchId) return;
    let cancelled = false;
    apiRequest<{ status: { requireCashierApproval: boolean } }>(
      `/api/play/spin-lock/status?branchId=${effectiveLockBranchId}`
    )
      .then((res) => {
        if (!cancelled) setPinLockEnabled(Boolean(res.status?.requireCashierApproval));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [effectiveLockBranchId, activePlay?.id]);

  const loadOverview = useCallback(async () => {
    try {
      const bq = selectedBranchId ? `?branchId=${selectedBranchId}` : '';
      const [setsRes, batchRes, playsRes] = await Promise.all([
        apiRequest<{ gameSets: GameSetItem[] }>(`/api/scratch/game-sets${bq}`),
        apiRequest<{ batches: BatchListItem[] }>(`/api/scratch/batches${bq}`),
        apiRequest<{ plays: PlayItem[] }>(`/api/scratch/plays?limit=15${selectedBranchId ? `&branchId=${selectedBranchId}` : ''}`),
      ]);
      setGameSets(setsRes.gameSets);
      setBatches(batchRes.batches);
      setRecentPlays(playsRes.plays);

      if (!bGameSetId && setsRes.gameSets[0]) {
        setBGameSetId(String(setsRes.gameSets[0].id));
      }

      setSelectedBatchId((prev) => {
        if (prev && batchRes.batches.some((b) => b.id === prev)) return prev;
        const active = batchRes.batches.find((b) => b.status === 'ACTIVE');
        return active?.id ?? batchRes.batches[0]?.id ?? null;
      });
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    }
  }, [selectedBranchId, bGameSetId]);

  const loadProducts = useCallback(async () => {
    if (!canManage) return;
    try {
      const res = await apiRequest<{ products: ProductOption[] }>('/api/products');
      setProducts(res.products ?? []);
    } catch {
      // Optional for cashiers
    }
  }, [canManage]);

  const loadBatchDetail = useCallback(async (id: number, page = 1) => {
    try {
      const res = await apiRequest<BatchDetailResponse>(
        `/api/scratch/batches/${id}?page=${page}&pageSize=100`
      );
      setBatchDetail(res);
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    }
  }, []);

  const loadProposals = useCallback(async () => {
    if (!canManage) return;
    try {
      const q = selectedBranchId ? `?branchId=${selectedBranchId}` : '';
      const res = await apiRequest<{ proposals: ScratchConfigProposalRecord[] }>(
        `/api/scratch/proposals${q}`
      );
      setProposals(res.proposals ?? []);
    } catch {
      // Optional during initial load
    }
  }, [canManage, selectedBranchId]);

  const loadReports = useCallback(async () => {
    if (!canManage) return;
    try {
      const q = selectedBranchId ? `?branchId=${selectedBranchId}` : '';
      const res = await apiRequest<typeof reportData>(`/api/scratch/reports${q}`);
      setReportData(res);
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    }
  }, [canManage, selectedBranchId]);

  // Recover interrupted game after page refresh (including un-spun Santa Bonus)
  useEffect(() => {
    const savedId = typeof window !== 'undefined' ? window.sessionStorage.getItem(ACTIVE_PLAY_STORAGE_KEY) : null;
    if (savedId && Number(savedId) > 0) {
      apiRequest<{ play: PlayItem }>(`/api/scratch/plays/${savedId}`)
        .then((res) => {
          if (res?.play && ['RESERVED', 'PAID', 'REVEALED'].includes(res.play.status)) {
            setActivePlay(res.play);
            if (res.play.batchId) setSelectedBatchId(res.play.batchId);
            if (
              res.play.outcomeType === 'SANTA_BONUS' &&
              res.play.santaBonusStatus === 'ELIGIBLE'
            ) {
              setSantaModalOpen(true);
            }
          } else {
            window.sessionStorage.removeItem(ACTIVE_PLAY_STORAGE_KEY);
          }
        })
        .catch(() => {
          window.sessionStorage.removeItem(ACTIVE_PLAY_STORAGE_KEY);
        });
    }
  }, []);

  useEffect(() => {
    void loadOverview();
    void loadProducts();
    void loadProposals();
  }, [loadOverview, loadProducts, loadProposals]);

  useEffect(() => {
    if (selectedBatchId) {
      void loadBatchDetail(selectedBatchId, boardPage);
    } else {
      setBatchDetail(null);
    }
  }, [selectedBatchId, boardPage, loadBatchDetail]);

  useEffect(() => {
    if (tab === 'reports') void loadReports();
    if (tab === 'batches') void loadProposals();
  }, [tab, loadReports, loadProposals]);

  useLiveSync(['games', 'inventory'], () => {
    void loadOverview();
    if (selectedBatchId) void loadBatchDetail(selectedBatchId, boardPage);
  });

  const activeBatches = useMemo(
    () => batches.filter((b) => b.status === 'ACTIVE'),
    [batches]
  );

  const requiredSelectionCount = playMode === 'PACKAGE_3' ? 3 : 1;

  const quickPick = () => {
    if (!batchDetail) return;
    const avail = batchDetail.circles
      .filter((c) => c.status === 'AVAILABLE')
      .map((c) => c.circleNumber);
    if (avail.length < requiredSelectionCount) {
      setBanner({
        type: 'err',
        text: `Need ${requiredSelectionCount} available circles on this page. Switch pages to find more.`,
      });
      return;
    }
    const pool = [...avail];
    const picked: number[] = [];
    for (let i = 0; i < requiredSelectionCount; i += 1) {
      const idx = Math.floor(Math.random() * pool.length);
      picked.push(pool.splice(idx, 1)[0]);
    }
    setSelectedCircles(picked.sort((a, b) => a - b));
  };

  const handleReserve = async () => {
    if (!batchDetail) return;
    setBusy(true);
    setBanner(null);
    try {
      const idemKey = `sr-${batchDetail.batch.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await apiRequest<{ play: PlayItem }>(
        `/api/scratch/batches/${batchDetail.batch.id}/reserve`,
        {
          method: 'POST',
          body: {
            playMode,
            selectedCircles,
            customerLabel: customerLabel.trim(),
            ageVerified,
            paymentMethod,
            idempotencyKey: idemKey,
          },
        }
      );
      setActivePlay(res.play);
      window.sessionStorage.setItem(ACTIVE_PLAY_STORAGE_KEY, String(res.play.id));
      setSelectedCircles([]);
      setBanner({
        type: 'ok',
        text: `Reserved circles ${res.play.selectedCircles.map((n) => `#${n}`).join(', ')}. Collect ${php(res.play.price)} and click Confirm Payment.`,
      });
      await loadBatchDetail(batchDetail.batch.id, boardPage);
      await loadOverview();
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleCancelReservation = async () => {
    if (!activePlay) return;
    setBusy(true);
    setBanner(null);
    try {
      await apiRequest(`/api/scratch/plays/${activePlay.id}/cancel`, { method: 'POST' });
      window.sessionStorage.removeItem(ACTIVE_PLAY_STORAGE_KEY);
      setActivePlay(null);
      setBanner({ type: 'ok', text: 'Reservation cancelled and circles released.' });
      if (selectedBatchId) await loadBatchDetail(selectedBatchId, boardPage);
      await loadOverview();
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPayment = async () => {
    if (!activePlay) return;
    const cleanPin = cashierPin.trim();
    if (pinLockEnabled && !/^\d{4,8}$/.test(cleanPin)) {
      setBanner({
        type: 'err',
        text: 'Cashier PIN required. Ask the cashier to enter their 4–8 digit PIN to unlock this scratch play.',
      });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      const res = await apiRequest<{ play: PlayItem }>(
        `/api/scratch/plays/${activePlay.id}/confirm-payment`,
        {
          method: 'POST',
          body: {
            paymentMethod,
            ...(cleanPin ? { cashierPin: cleanPin } : {}),
          },
        }
      );
      setCashierPin('');
      setActivePlay(res.play);
      setBanner({
        type: 'ok',
        text: `Payment confirmed (${php(res.play.price)} ${res.play.paymentMethod}). Scratch the circle(s) below to reveal the server-verified outcome!`,
      });
      if (selectedBatchId) await loadBatchDetail(selectedBatchId, boardPage);
      await loadOverview();
    } catch (err) {
      setCashierPin('');
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleRevealCommit = useCallback(
    async (circleNumber: number, progress: number, forceReveal?: boolean) => {
      if (!activePlay) return;
      try {
        const res = await apiRequest<{ play: PlayItem }>(
          `/api/scratch/plays/${activePlay.id}/reveal`,
          {
            method: 'POST',
            body: { circleNumber, progress, forceReveal },
          }
        );
        setActivePlay(res.play);
        if (res.play.santaBonusStatus === 'ELIGIBLE') {
          setSantaModalOpen(true);
        }
      } catch (err) {
        setBanner({ type: 'err', text: (err as Error).message });
      }
    },
    [activePlay]
  );

  const handleClaimReward = async () => {
    if (!activePlay) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await apiRequest<{ play: PlayItem }>(
        `/api/scratch/plays/${activePlay.id}/claim`,
        { method: 'POST' }
      );
      setActivePlay(res.play);
      window.sessionStorage.removeItem(ACTIVE_PLAY_STORAGE_KEY);
      setBanner({
        type: 'ok',
        text: `Reward released & recorded: ${res.play.rewardName}. Inventory & financial ledger updated.`,
      });
      await loadOverview();
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleSantaSpin = async () => {
    if (!activePlay) return null;
    setBusy(true);
    setBanner(null);
    try {
      const res = await apiRequest<{ play: PlayItem; alreadySpun: boolean }>(
        `/api/scratch/plays/${activePlay.id}/santa-spin`,
        { method: 'POST' }
      );
      setActivePlay(res.play);
      return res.play.santaSpin
        ? {
            id: res.play.santaSpin.id,
            prizeId: res.play.santaSpin.prizeId,
            prizeName: res.play.santaSpin.prizeName,
          }
        : null;
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleClaimSantaBonus = async (spinId: number) => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await apiRequest<{ play: PlayItem }>(
        `/api/scratch/santa-spins/${spinId}/claim`,
        { method: 'POST' }
      );
      setActivePlay(res.play);
      window.sessionStorage.removeItem(ACTIVE_PLAY_STORAGE_KEY);
      setBanner({ type: 'ok', text: `Santa Bonus Prize claimed & logged!` });
      await loadOverview();
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleRefundPlay = async (playId: number) => {
    const reason = refundReason.trim();
    if (reason.length < 3) {
      setBanner({ type: 'err', text: 'Please enter a short refund reason (at least 3 characters).' });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      await apiRequest(`/api/scratch/plays/${playId}/refund`, {
        method: 'POST',
        body: { reason },
      });
      if (activePlay?.id === playId) {
        window.sessionStorage.removeItem(ACTIVE_PLAY_STORAGE_KEY);
        setActivePlay(null);
        setSantaModalOpen(false);
      }
      setRefundingPlayId(null);
      setBanner({
        type: 'ok',
        text: 'Play refunded atomically. Payment reversed, prize pool restored, and unscratched circles returned to board.',
      });
      if (selectedBatchId) await loadBatchDetail(selectedBatchId, boardPage);
      await loadOverview();
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateProposals = async () => {
    const branchIdNum = Number(bBranchId || defaultBranchId);
    const gameSetIdNum = Number(bGameSetId || gameSets[0]?.id);
    if (!branchIdNum || !gameSetIdNum) {
      setBanner({ type: 'err', text: 'Select a Game Set and Branch first to generate configuration proposals.' });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      const body: Record<string, unknown> = {
        branchId: branchIdNum,
        gameSetId: gameSetIdNum,
        targetRoicPercent: Number(genTargetRoic) || 40,
        expectedPackage3SharePercent: Number(bPkg3Share) || 80,
        estimatedPaymentFeePercent: Number(genFeePercent) || 1,
        santaBonusEnabled: bSantaEnabled,
      };
      if (genInvestedCapital.trim() && Number(genInvestedCapital) > 0) {
        body.investedCapitalOverride = Number(genInvestedCapital);
      }
      if (genOpexOverride.trim() && Number(genOpexOverride) >= 0) {
        body.allocatedOpexOverride = Number(genOpexOverride);
      }

      const res = await apiRequest<{ proposal: ScratchConfigProposalRecord }>(
        '/api/scratch/proposals/generate',
        { method: 'POST', body }
      );
      setBanner({
        type: res.proposal.feasible ? 'ok' : 'err',
        text: res.proposal.feasibilityMessage,
      });
      await loadProposals();
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleApproveProposal = async (proposal: ScratchConfigProposalRecord) => {
    setBusy(true);
    setBanner(null);
    try {
      const generated = proposal.proposal as unknown as Partial<AutoConfigProposalResult>;
      const chosenCode =
        selectedOptionByProposal[proposal.id] ?? generated.selectedOption?.optionCode;
      const circlesOverride = Number(editCirclesByProposal[proposal.id]);
      const santaOverride = editSantaByProposal[proposal.id];

      const res = await apiRequest<{ ok: boolean; batchId: number | null }>(
        `/api/scratch/proposals/${proposal.id}/approve`,
        {
          method: 'POST',
          body: {
            optionCode: chosenCode,
            adminNotes: reviewNoteByProposal[proposal.id] ?? '',
            createDraftBatch: true,
            ...((circlesOverride >= 3 && circlesOverride <= 1000) || santaOverride !== undefined
              ? {
                  editedOverrides: {
                    ...(circlesOverride >= 3 && circlesOverride <= 1000
                      ? { totalCircles: circlesOverride }
                      : {}),
                    ...(santaOverride !== undefined && santaOverride !== ''
                      ? { santaTriggerCount: Math.max(0, Number(santaOverride) || 0) }
                      : {}),
                  },
                }
              : {}),
          },
        }
      );
      setBanner({
        type: 'ok',
        text: res.batchId
          ? `Proposal #${proposal.id} approved and created APPROVED Scratch Batch #${res.batchId}. Review financial checks below before activating.`
          : `Proposal #${proposal.id} approved.`,
      });
      if (res.batchId) {
        setSelectedBatchId(res.batchId);
      }
      await Promise.all([loadProposals(), loadOverview()]);
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleRejectProposal = async (proposalId: number) => {
    const note = (reviewNoteByProposal[proposalId] ?? '').trim() || 'Rejected after Super Admin review';
    setBusy(true);
    setBanner(null);
    try {
      await apiRequest(`/api/scratch/proposals/${proposalId}/reject`, {
        method: 'POST',
        body: { adminNotes: note },
      });
      setBanner({ type: 'ok', text: `Proposal #${proposalId} marked as rejected.` });
      await loadProposals();
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  // Admin: Create Game Set
  const handleCreateGameSet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gsName.trim()) return;
    setBusy(true);
    setBanner(null);
    try {
      await apiRequest('/api/scratch/game-sets', {
        method: 'POST',
        body: {
          name: gsName.trim(),
          category: gsCategory,
          themeKey: gsTheme,
          singlePrice: Number(gsSinglePrice) || 1,
          package3Price: Number(gsPkg3Price) || 5,
          package3LossCandyProductId: gsCandyProdId ? Number(gsCandyProdId) : null,
          package3LossCandyQty: Number(gsCandyQty) || 3,
          singleConsolationEnabled: gsSingleConsolEnabled,
          singleConsolationProductId: gsSingleConsolProdId ? Number(gsSingleConsolProdId) : null,
          singleConsolationQty: Number(gsSingleConsolQty) || 1,
          legalNotes: gsLegalNotes.trim(),
          legalVerified: gsCategory === 'ADULT', // Youth always starts locked until explicitly verified
          isActive: gsCategory === 'ADULT',
        },
      });
      setGsName('');
      setGsLegalNotes('');
      setBanner({
        type: 'ok',
        text:
          gsCategory === 'YOUTH'
            ? 'Youth Game Set created (locked pending explicit legal/permit verification).'
            : 'Adult Game Set created and ready for batches.',
      });
      await loadOverview();
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleYouthLegal = async (gs: GameSetItem) => {
    setBusy(true);
    setBanner(null);
    try {
      await apiRequest(`/api/scratch/game-sets/${gs.id}`, {
        method: 'PATCH',
        body: {
          legalVerified: !gs.legalVerified,
          isActive: !gs.legalVerified,
        },
      });
      setBanner({
        type: 'ok',
        text: !gs.legalVerified
          ? `Legal & age eligibility verified for "${gs.name}".`
          : `Legal lock re-enabled for "${gs.name}".`,
      });
      await loadOverview();
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  // Admin: Run deterministic prize distribution simulator
  const handleRunSimulator = async () => {
    const gs = gameSets.find((g) => g.id === Number(bGameSetId));
    if (!bBranchId) {
      setBanner({ type: 'err', text: 'Select a branch first to simulate with real inventory costs.' });
      return;
    }
    setBusy(true);
    setSimMessage(null);
    try {
      const res = await apiRequest<{
        recommendation: {
          feasible: boolean;
          reason: string;
          recommendedPrizes: Array<{
            productId: number;
            name: string;
            unitCostCentavos: number;
            recommendedQuantity: number;
            colorHex: string;
          }>;
        };
      }>('/api/scratch/simulate', {
        method: 'POST',
        body: {
          branchId: Number(bBranchId),
          totalCircles: Number(bTotalCircles) || 300,
          package3Enabled: gs?.package3Enabled ?? true,
          package3Price: gs?.package3Price ?? 5,
          singlePlayEnabled: gs?.singlePlayEnabled ?? true,
          singlePrice: gs?.singlePrice ?? 1,
          expectedPackage3SharePercent: Number(bPkg3Share) || 80,
          maxRewardBudgetPercent: gs?.maxRewardBudgetPercent ?? 60,
          candyProductId: gs?.package3LossCandyProductId ?? null,
          package3LossCandyQty: gs?.package3LossCandyQty ?? 3,
          singleConsolationEnabled: gs?.singleConsolationEnabled ?? false,
          singleConsolationProductId: gs?.singleConsolationProductId ?? null,
          singleConsolationQty: gs?.singleConsolationQty ?? 1,
          santaBonusEnabled: bSantaEnabled,
          santaTriggerCount: bSantaEnabled ? Number(bSantaTriggers) || 0 : 0,
          avgSantaPrizeCost: 25,
        },
      });
      setSimMessage(res.recommendation.reason);
      if (res.recommendation.recommendedPrizes.length > 0) {
        const keepSanta = bPrizes.filter((p) => p.poolType === 'SANTA_WHEEL');
        setBPrizes([
          ...res.recommendation.recommendedPrizes.map((rp) => ({
            poolType: 'MAIN' as const,
            productId: rp.productId,
            name: rp.name,
            unitCost: rp.unitCostCentavos / 100,
            totalQuantity: rp.recommendedQuantity,
            colorHex: rp.colorHex,
          })),
          ...keepSanta,
        ]);
      }
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  // Admin: Create Batch
  const handleCreateBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bGameSetId || !bBranchId || !bName.trim()) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await apiRequest<{ batchId: number; batchCode: string }>('/api/scratch/batches', {
        method: 'POST',
        body: {
          gameSetId: Number(bGameSetId),
          branchId: Number(bBranchId),
          name: bName.trim(),
          totalCircles: Math.min(1000, Math.max(3, Number(bTotalCircles) || 300)),
          expectedPackage3SharePercent: Number(bPkg3Share) || 80,
          estimatedOperatingExpenses: Number(bOpEx) || 0,
          santaBonusEnabled: bSantaEnabled,
          santaTriggerCount: bSantaEnabled ? Number(bSantaTriggers) || 0 : 0,
          prizes: bPrizes,
        },
      });
      setBName('');
      setBPrizes([]);
      setSimMessage(null);
      setSelectedBatchId(res.batchId);
      setBoardPage(1);
      setBanner({
        type: 'ok',
        text: `Draft batch ${res.batchCode} created. Review projections below, then transition DRAFT → REVIEW → APPROVED → ACTIVE.`,
      });
      await loadOverview();
      await loadBatchDetail(res.batchId, 1);
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleTransition = async (batchId: number, targetStatus: ScratchBatchStatus) => {
    setBusy(true);
    setBanner(null);
    try {
      await apiRequest(`/api/scratch/batches/${batchId}/transition`, {
        method: 'POST',
        body: { targetStatus },
      });
      setBanner({ type: 'ok', text: `Batch transitioned to ${targetStatus}.` });
      await loadOverview();
      await loadBatchDetail(batchId, boardPage);
    } catch (err) {
      setBanner({ type: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const santaSlices = useMemo(
    () =>
      (batchDetail?.prizes ?? [])
        .filter((p) => p.poolType === 'SANTA_WHEEL')
        .map((p) => ({
          id: p.id,
          name: p.name,
          colorHex: p.colorHex,
          remainingQuantity: p.remainingQuantity,
        })),
    [batchDetail]
  );

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-amber-500" />
            Scratch Cards
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Pick 1 circle (₱1) or 3 circles (₱5 — get 3 candies if no prize wins), pay the cashier, and scratch to win!
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 bg-slate-100 dark:bg-slate-800/80 p-1 rounded-xl">
          <button
            type="button"
            onClick={() => setTab('play')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap cursor-pointer ${
              tab === 'play'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Play
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => setTab('batches')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                tab === 'batches'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Boards &amp; Costs
            </button>
          )}
          {isOwner && (
            <button
              type="button"
              onClick={() => setTab('sets')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                tab === 'sets'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Youth &amp; Adult
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => setTab('photos')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                tab === 'photos'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Prize Photos
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => setTab('reports')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                tab === 'reports'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Reports
            </button>
          )}
        </div>
      </div>

      {/* Live 4-Step Scratch Flow Indicator */}
      {tab === 'play' && (() => {
        const currentStep = getScratchPlayStep(
          activePlay?.status,
          selectedCircles.length,
          activePlay?.santaBonusStatus
        );
        const steps = [
          { num: 1 as const, title: 'Pick Circles', desc: 'Tap 1 (₱1) or 3 (₱5)' },
          { num: 2 as const, title: 'Pay Cashier', desc: 'Cash or GCash + PIN' },
          { num: 3 as const, title: 'Scratch Card', desc: 'Reveal your result' },
          { num: 4 as const, title: 'Give Prize', desc: 'Hand item & tap Claim' },
        ];
        return (
          <ol aria-label="Scratch Card 4-step flow" className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            {steps.map((step) => {
              const isCurrent = currentStep === step.num;
              const isDone = currentStep > step.num;
              return (
                <li
                  key={step.num}
                  className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border transition-colors ${
                    isCurrent
                      ? 'border-teal-500 bg-teal-50/70 dark:bg-teal-950/40'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                  }`}
                >
                  <span
                    className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 tabular-nums ${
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
                    <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {step.title}
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
                      {step.desc}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        );
      })()}

      {banner && (
        <div
          className={`flex items-start gap-2.5 p-3.5 rounded-xl border text-sm font-medium ${
            banner.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-200'
              : 'bg-red-50 border-red-200 text-red-800 dark:bg-red-950/40 dark:border-red-800 dark:text-red-200'
          }`}
        >
          {banner.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          )}
          <span className="flex-1">{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: PLAY BOARD (MOBILE-FIRST CUSTOMER / CASHIER WORKFLOW)      */}
      {/* ================================================================= */}
      {tab === 'play' && (
        <div className="space-y-5">
          {/* Active Batch Selector */}
          <div className="flex flex-col md:flex-row md:items-center gap-3 p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="flex-1">
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">
                Active Scratch Batch
              </label>
              <select
                value={selectedBatchId ?? ''}
                onChange={(e) => {
                  setSelectedBatchId(Number(e.target.value) || null);
                  setBoardPage(1);
                  setSelectedCircles([]);
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm font-semibold text-slate-900 dark:text-white"
              >
                {activeBatches.length === 0 && (
                  <option value="">No ACTIVE batches yet — activate one in Batches tab</option>
                )}
                {activeBatches.map((b) => (
                  <option key={b.id} value={b.id}>
                    [{b.category}] {b.name} ({b.batchCode}) — {b.counts.available}/{b.totalCircles} circles left
                  </option>
                ))}
              </select>
            </div>

            {batchDetail && (
              <div className="flex flex-wrap gap-2">
                {batchDetail.gameSet.package3Enabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setPlayMode('PACKAGE_3');
                      setSelectedCircles([]);
                    }}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition ${
                      playMode === 'PACKAGE_3'
                        ? 'bg-amber-500 text-white border-amber-600 shadow-sm'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    3-Circle Package · {php(batchDetail.gameSet.package3Price)}
                  </button>
                )}
                {batchDetail.gameSet.singlePlayEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setPlayMode('SINGLE');
                      setSelectedCircles([]);
                    }}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition ${
                      playMode === 'SINGLE'
                        ? 'bg-teal-600 text-white border-teal-700 shadow-sm'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    Single Circle · {php(batchDetail.gameSet.singlePrice)}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Transparent Pre-Payment Rule & Probability Disclosure */}
          {batchDetail && batchDetail.batch.status === 'ACTIVE' && (
            <div className="p-4 rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-950 dark:text-amber-100 space-y-2">
              <div className="font-bold flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-amber-600" />
                Fair Play Rules &amp; Package-Based Assignment (Config v{batchDetail.batch.configVersion})
              </div>
              <p className="leading-relaxed">{batchDetail.batch.publishedRulesText}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                {batchDetail.projection.probabilities.map((p, idx) => (
                  <span
                    key={idx}
                    className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-slate-900/60 border border-amber-200 dark:border-amber-800 font-semibold"
                  >
                    {p.label}: {p.probabilityPercent}% ({p.quantity})
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Active Reserved / Paid / Scratching Play Deck */}
          {activePlay && (
            <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border-2 border-amber-400 dark:border-amber-500 shadow-lg space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                    {activePlay.status === 'RESERVED'
                      ? 'Step 2 — Awaiting Payment Confirmation'
                      : activePlay.status === 'CLAIMED'
                        ? 'Completed & Claimed'
                        : 'Step 3 — Scratch to Reveal!'}
                  </span>
                  <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
                    {activePlay.playCode} ·{' '}
                    {activePlay.playMode === 'PACKAGE_3' ? '3-Circle Package' : 'Single Circle'} (
                    {php(activePlay.price)})
                  </h2>
                </div>
                <div className="flex flex-wrap gap-2">
                  {activePlay.status === 'RESERVED' && (
                    <>
                      {pinLockEnabled && (
                        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-600/70">
                          <Lock className="w-3.5 h-3.5 text-amber-700 dark:text-amber-300 shrink-0" />
                          <input
                            type="password"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            maxLength={8}
                            autoComplete="off"
                            value={cashierPin}
                            onChange={(e) => setCashierPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                            placeholder="Cashier PIN"
                            aria-label="Cashier PIN to confirm scratch payment"
                            data-testid="scratch-cashier-pin-input"
                            className="w-24 bg-transparent text-xs font-mono tracking-widest text-slate-900 dark:text-white placeholder:text-amber-700/70 dark:placeholder:text-amber-300/70 focus:outline-none"
                          />
                        </div>
                      )}
                      <button
                        type="button"
                        disabled={busy || (pinLockEnabled && cashierPin.trim().length < 4)}
                        onClick={() => void handleConfirmPayment()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm disabled:opacity-50"
                      >
                        {pinLockEnabled && <Lock className="w-3.5 h-3.5" />}
                        <span>
                          {busy
                            ? 'Confirming...'
                            : pinLockEnabled
                              ? `Unlock & Confirm ${php(activePlay.price)}`
                              : `Confirm ${php(activePlay.price)} Payment`}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setCashierPin('');
                          void handleCancelReservation();
                        }}
                        className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                  {['REVEALED', 'CLAIMED'].includes(activePlay.status) && (
                    <button
                      type="button"
                      onClick={() => {
                        window.sessionStorage.removeItem(ACTIVE_PLAY_STORAGE_KEY);
                        setActivePlay(null);
                      }}
                      className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
                    >
                      Start Next Customer
                    </button>
                  )}
                  {canManage && ['PAID', 'REVEALED'].includes(activePlay.status) && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        setRefundingPlayId(refundingPlayId === activePlay.id ? null : activePlay.id)
                      }
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-rose-300 dark:border-rose-700 text-xs font-bold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" /> Refund Play
                    </button>
                  )}
                </div>
              </div>

              {canManage && refundingPlayId === activePlay.id && (
                <div className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <input
                    type="text"
                    value={refundReason}
                    onChange={(e) => setRefundReason(e.target.value)}
                    placeholder="Reason for refund (required)"
                    className="flex-1 rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-900 dark:text-white"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRefundPlay(activePlay.id)}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      Confirm Refund ({php(activePlay.price)})
                    </button>
                    <button
                      type="button"
                      onClick={() => setRefundingPlayId(null)}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {['PAID', 'REVEALED', 'CLAIMED'].includes(activePlay.status) && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 justify-items-center">
                    {activePlay.circles.map((c) => (
                      <ScratchCircleCard
                        key={c.circleNumber}
                        circleNumber={c.circleNumber}
                        displayOutcome={c.displayOutcome}
                        displayLabel={c.displayLabel}
                        initialProgress={c.scratchProgress}
                        isRevealed={c.status === 'REVEALED'}
                        revealThresholdPercent={batchDetail?.gameSet.revealThresholdPercent ?? 55}
                        themeKey={batchDetail?.gameSet.themeKey ?? 'classic_gold'}
                        onProgressCommit={(num, prog, force) =>
                          void handleRevealCommit(num, prog, force)
                        }
                      />
                    ))}
                  </div>

                  {/* Summary & Reward Release Bar */}
                  {(activePlay.status === 'REVEALED' || activePlay.santaBonusStatus !== 'NONE') && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                      <div>
                        <div className="text-xs font-bold uppercase text-slate-500">
                          Verified Package Outcome ({activePlay.outcomeType})
                        </div>
                        <div className="text-base font-extrabold text-slate-900 dark:text-white">
                          {activePlay.rewardName}
                        </div>
                      </div>

                      {activePlay.outcomeType === 'SANTA_BONUS' && (
                        <button
                          type="button"
                          onClick={() => setSantaModalOpen(true)}
                          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow cursor-pointer"
                        >
                          <Gift className="w-4 h-4" />
                          {activePlay.santaSpin
                            ? activePlay.santaSpin.status === 'CLAIMED'
                              ? 'View Claimed Santa Prize'
                              : 'Claim Santa Bonus Prize'
                            : 'Open Santa Bonus Wheel'}
                        </button>
                      )}

                      {activePlay.outcomeType !== 'SANTA_BONUS' &&
                        activePlay.rewardQuantity > 0 &&
                        activePlay.status !== 'CLAIMED' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleClaimReward()}
                            className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow disabled:opacity-50 cursor-pointer"
                          >
                            {busy ? 'Releasing...' : 'Release & Claim Reward'}
                          </button>
                        )}

                      {activePlay.status === 'CLAIMED' && (
                        <span className="inline-flex items-center gap-1.5 text-sm font-bold text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="w-4 h-4" /> Claimed
                        </span>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Paginated Circle Selector Board (supports up to 1,000 circles cleanly) */}
          {batchDetail && batchDetail.batch.status === 'ACTIVE' && (
            <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Select {requiredSelectionCount} Circle{requiredSelectionCount > 1 ? 's' : ''}{' '}
                    ({selectedCircles.length}/{requiredSelectionCount} chosen)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Available: {batchDetail.batch.counts.available} · Reserved:{' '}
                    {batchDetail.batch.counts.reserved} · Sold/Revealed:{' '}
                    {batchDetail.batch.counts.sold + batchDetail.batch.counts.revealed}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={quickPick}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    <Shuffle className="w-3.5 h-3.5" /> Quick Pick
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadBatchDetail(batchDetail.batch.id, boardPage)}
                    className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                    aria-label="Refresh board"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Page Selector for 1,000-circle batches */}
              {batchDetail.pagination.totalPages > 1 && (
                <div className="flex flex-wrap gap-1">
                  {Array.from({ length: batchDetail.pagination.totalPages }, (_, i) => i + 1).map(
                    (p) => {
                      const start = (p - 1) * 100 + 1;
                      const end = Math.min(batchDetail.batch.totalCircles, p * 100);
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setBoardPage(p)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                            boardPage === p
                              ? 'bg-slate-900 text-white dark:bg-amber-500 dark:text-slate-950'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {start}–{end}
                        </button>
                      );
                    }
                  )}
                </div>
              )}

              {/* Circle Grid */}
              <div className="grid grid-cols-5 sm:grid-cols-10 gap-2">
                {batchDetail.circles.map((c) => {
                  const isPicked = selectedCircles.includes(c.circleNumber);
                  const isAvail = c.status === 'AVAILABLE';
                  return (
                    <button
                      key={c.circleNumber}
                      type="button"
                      disabled={!isAvail || Boolean(activePlay && activePlay.status === 'RESERVED')}
                      onClick={() => {
                        setSelectedCircles((prev) => {
                          if (prev.includes(c.circleNumber)) return prev.filter((x) => x !== c.circleNumber);
                          if (prev.length >= requiredSelectionCount) {
                            return [...prev.slice(1), c.circleNumber];
                          }
                          return [...prev, c.circleNumber];
                        });
                      }}
                      className={`w-11 h-11 mx-auto rounded-full text-xs font-extrabold transition flex items-center justify-center border cursor-pointer ${
                        isPicked
                          ? 'bg-amber-500 text-white border-amber-600 scale-105 shadow-md'
                          : isAvail
                            ? 'bg-amber-50 dark:bg-slate-800 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-slate-600 hover:bg-amber-100'
                            : c.status === 'RESERVED'
                              ? 'bg-blue-100 dark:bg-blue-950 text-blue-500 border-blue-200 dark:border-blue-800 cursor-not-allowed'
                              : 'bg-slate-100 dark:bg-slate-800/40 text-slate-400 border-slate-200 dark:border-slate-800 line-through cursor-not-allowed'
                      }`}
                    >
                      {c.circleNumber}
                    </button>
                  );
                })}
              </div>

              {/* Checkout Controls */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-3 border-t border-slate-200 dark:border-slate-800 items-end">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    Customer Name / Note (optional)
                  </label>
                  <input
                    type="text"
                    value={customerLabel}
                    onChange={(e) => setCustomerLabel(e.target.value)}
                    placeholder="Walk-in customer"
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    Payment Method
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm font-semibold"
                  >
                    <option value="CASH">Cash</option>
                    <option value="GCASH">GCash</option>
                    <option value="OTHER">Other Digital</option>
                  </select>
                </div>
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ageVerified}
                    onChange={(e) => setAgeVerified(e.target.checked)}
                    className="rounded border-slate-300 w-4 h-4 accent-amber-600"
                  />
                  Age eligible ({batchDetail.gameSet.minAge}+ yrs) verified
                </label>
                <button
                  type="button"
                  disabled={
                    busy ||
                    selectedCircles.length !== requiredSelectionCount ||
                    (batchDetail.gameSet.requiresAgeVerification && !ageVerified)
                  }
                  onClick={() => void handleReserve()}
                  className="w-full py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-bold shadow disabled:opacity-40"
                >
                  Reserve {selectedCircles.length}/{requiredSelectionCount} (
                  {php(
                    playMode === 'PACKAGE_3'
                      ? batchDetail.gameSet.package3Price
                      : batchDetail.gameSet.singlePrice
                  )}
                  )
                </button>
              </div>
            </div>
          )}

          {/* Interrupted Game Recovery / Recent Plays */}
          {recentPlays.length > 0 && (
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Recent Plays &amp; Interrupted Game Recovery
              </h3>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {recentPlays.slice(0, 8).map((p) => (
                  <div key={p.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-mono font-bold text-slate-900 dark:text-white">
                        {p.playCode}
                      </span>{' '}
                      <span className="text-slate-500">
                        · {p.playMode === 'PACKAGE_3' ? '3-Pkg' : '1-Play'} · Circles{' '}
                        {p.selectedCircles.map((n) => `#${n}`).join(', ')} · {php(p.price)}
                      </span>
                      {p.rewardName && (
                        <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                          {p.rewardName}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 font-bold">
                        {p.status}
                      </span>
                      {['RESERVED', 'PAID', 'REVEALED'].includes(p.status) && (
                        <button
                          type="button"
                          onClick={() => {
                            setActivePlay(p);
                            if (p.batchId) setSelectedBatchId(p.batchId);
                            window.sessionStorage.setItem(ACTIVE_PLAY_STORAGE_KEY, String(p.id));
                            if (p.outcomeType === 'SANTA_BONUS' && p.santaBonusStatus === 'ELIGIBLE') {
                              setSantaModalOpen(true);
                            }
                          }}
                          className="text-amber-600 dark:text-amber-400 font-bold hover:underline cursor-pointer"
                        >
                          Resume
                        </button>
                      )}
                      {canManage && ['PAID', 'REVEALED'].includes(p.status) && (
                        <button
                          type="button"
                          onClick={() => {
                            setActivePlay(p);
                            setRefundingPlayId(p.id);
                          }}
                          className="text-rose-600 dark:text-rose-400 font-bold hover:underline cursor-pointer"
                        >
                          Refund
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: AUTO-CONFIG GENERATOR, BATCH BUILDER & LIFECYCLE           */}
      {/* ================================================================= */}
      {tab === 'batches' && canManage && (
        <div className="space-y-5">
          {/* Engine 2 — Automatic Game Configuration Generator (40% ROIC Target) */}
          <section className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-teal-600" />
                  Automatic Game Configuration Engine (40% Target ROIC)
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Reads live branch invested capital, warehouse/branch prize costs, and allocated operating expenses to propose realistic Scratch configurations for Super Admin approval.
                </p>
              </div>
              <button
                type="button"
                disabled={busy || !bGameSetId}
                onClick={() => void handleGenerateProposals()}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold shadow-sm disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                <Wand2 className="w-4 h-4" />
                {busy ? 'Evaluating Capital & Costs...' : 'Generate Auto-Config Proposals'}
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                  Target ROIC %
                </label>
                <input
                  type="number"
                  min={5}
                  max={150}
                  value={genTargetRoic}
                  onChange={(e) => setGenTargetRoic(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                  Capital Base Override (₱)
                </label>
                <input
                  type="number"
                  min={0}
                  step="10"
                  value={genInvestedCapital}
                  onChange={(e) => setGenInvestedCapital(e.target.value)}
                  placeholder="Auto from branch capital"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                  OpEx Allocation Override (₱)
                </label>
                <input
                  type="number"
                  min={0}
                  step="10"
                  value={genOpexOverride}
                  onChange={(e) => setGenOpexOverride(e.target.value)}
                  placeholder="Auto from Cost Intelligence"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                  Payment Fee Assumed (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={25}
                  step="0.5"
                  value={genFeePercent}
                  onChange={(e) => setGenFeePercent(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold tabular-nums"
                />
              </div>
            </div>

            {proposals.length > 0 && (
              <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Generated Configuration Proposals ({proposals.length})
                </div>
                {proposals.slice(0, 3).map((prop) => {
                  const gen = prop.proposal as unknown as Partial<AutoConfigProposalResult>;
                  const candidateOptions: AutoConfigCandidateOption[] = gen.options ?? [];
                  const chosenCode =
                    selectedOptionByProposal[prop.id] ?? gen.selectedOption?.optionCode ?? candidateOptions[0]?.optionCode;
                  const activeOption =
                    candidateOptions.find((o) => o.optionCode === chosenCode) ?? candidateOptions[0];

                  return (
                    <div
                      key={prop.id}
                      className={`p-4 rounded-xl border space-y-3 ${
                        prop.feasible
                          ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20'
                          : 'border-rose-300 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/25'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                            Proposal #{prop.id} · {prop.gameSetName ?? `Set #${prop.gameSetId}`} ({prop.branchName ?? `Branch #${prop.branchId}`})
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums mt-0.5">
                            Invested Capital: {php(prop.investedCapital)} · Allocated OpEx: {php(prop.allocatedOpex)} · Target ROIC: {prop.targetRoicPercent}% · Status: <strong>{prop.status}</strong>
                          </div>
                        </div>
                        <div className="text-right tabular-nums">
                          <div className="text-xs font-bold text-slate-900 dark:text-white">
                            ROIC: {prop.projectedRoicPercent}% · Net Margin: {prop.projectedMarginPercent}%
                          </div>
                          {activeOption && (
                            <div className="text-[11px] text-slate-500">
                              Break-even: {activeOption.breakEvenPlayUnits.toLocaleString()} play units
                            </div>
                          )}
                        </div>
                      </div>

                      {!prop.feasible ? (
                        <div
                          role="alert"
                          className="p-3 rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-900 text-xs text-rose-800 dark:text-rose-200 space-y-1"
                        >
                          <div className="font-extrabold flex items-center gap-1.5">
                            <AlertTriangle className="w-4 h-4 shrink-0" />
                            <span>{prop.feasibilityMessage || INFEASIBLE_ROIC_MESSAGE}</span>
                          </div>
                          {(gen.diagnosticNotes ?? []).map((note, idx) => (
                            <p key={idx} className="text-[11px] text-slate-700 dark:text-slate-300">
                              {note}
                            </p>
                          ))}
                        </div>
                      ) : (
                        <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                          {prop.feasibilityMessage}
                        </div>
                      )}

                      {candidateOptions.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {candidateOptions.map((opt) => {
                            const selected = opt.optionCode === activeOption?.optionCode;
                            return (
                              <button
                                key={opt.optionCode}
                                type="button"
                                onClick={() =>
                                  setSelectedOptionByProposal((prev) => ({
                                    ...prev,
                                    [prop.id]: opt.optionCode,
                                  }))
                                }
                                className={`text-left p-3 rounded-lg border text-xs transition cursor-pointer ${
                                  selected
                                    ? 'border-teal-600 bg-white dark:bg-slate-900 ring-1 ring-teal-500'
                                    : 'border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-900/60'
                                }`}
                              >
                                <div className="font-bold text-slate-900 dark:text-white leading-snug">
                                  {opt.label}
                                </div>
                                <div className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums mt-1">
                                  Sales: {php(opt.expectedGrossSales)} · Rewards: {php(opt.totalRewardLiability)}
                                </div>
                                <div className="text-[11px] font-semibold tabular-nums mt-0.5 text-slate-800 dark:text-slate-200">
                                  ROIC: {opt.projectedRoicPercent}% · Margin: {opt.projectedNetMarginPercent}%
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {isOwner && prop.status === 'PENDING_REVIEW' && (
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800 items-end">
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                              Edit Circles
                            </label>
                            <input
                              type="number"
                              min={3}
                              max={1000}
                              value={editCirclesByProposal[prop.id] ?? String(activeOption?.totalCircles ?? 1000)}
                              onChange={(e) =>
                                setEditCirclesByProposal((prev) => ({
                                  ...prev,
                                  [prop.id]: e.target.value,
                                }))
                              }
                              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs tabular-nums"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                              Santa Triggers
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={editSantaByProposal[prop.id] ?? String(activeOption?.santaTriggerCount ?? 0)}
                              onChange={(e) =>
                                setEditSantaByProposal((prev) => ({
                                  ...prev,
                                  [prop.id]: e.target.value,
                                }))
                              }
                              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs tabular-nums"
                            />
                          </div>
                          <div className="sm:col-span-4">
                            <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                              Super Admin Review Note
                            </label>
                            <input
                              type="text"
                              value={reviewNoteByProposal[prop.id] ?? ''}
                              onChange={(e) =>
                                setReviewNoteByProposal((prev) => ({
                                  ...prev,
                                  [prop.id]: e.target.value,
                                }))
                              }
                              placeholder="Optional note or rejection reason"
                              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
                            />
                          </div>
                          <div className="sm:col-span-4 flex items-center gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleApproveProposal(prop)}
                              className="flex-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-40"
                            >
                              Approve &amp; Build Batch
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRejectProposal(prop.id)}
                              className="px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 text-xs font-bold hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer disabled:opacity-40"
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Create Batch Form (Owner only) */}
          {isOwner && (
            <form
              onSubmit={(e) => void handleCreateBatch(e)}
              className="lg:col-span-5 p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 h-fit"
            >
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-amber-500" /> New Scratch Batch (Up to 1,000 Circles)
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">Game Set</label>
                  <select
                    required
                    value={bGameSetId}
                    onChange={(e) => setBGameSetId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-2 text-xs font-semibold"
                  >
                    <option value="">Select Game Set...</option>
                    {gameSets.map((g) => (
                      <option key={g.id} value={g.id}>
                        [{g.category}] {g.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">Branch</label>
                  <select
                    required
                    value={bBranchId}
                    onChange={(e) => setBBranchId(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-2 text-xs font-semibold"
                  >
                    {branches.map((br) => (
                      <option key={br.id} value={br.id}>
                        {br.name} ({br.code})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Batch Name</label>
                <input
                  required
                  type="text"
                  value={bName}
                  onChange={(e) => setBName(e.target.value)}
                  placeholder="December Christmas Board #1"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                    Circles (3–1000)
                  </label>
                  <input
                    type="number"
                    min={3}
                    max={1000}
                    value={bTotalCircles}
                    onChange={(e) => setBTotalCircles(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                    Est. 3-Pkg %
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={bPkg3Share}
                    onChange={(e) => setBPkg3Share(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                    Est. OpEx (₱)
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={bOpEx}
                    onChange={(e) => setBOpEx(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-red-50/70 dark:bg-red-950/30 border border-red-200 dark:border-red-900">
                <label className="flex items-center gap-2 text-xs font-bold text-red-800 dark:text-red-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bSantaEnabled}
                    onChange={(e) => setBSantaEnabled(e.target.checked)}
                    className="accent-red-600"
                  />
                  Santa Bonus Wheel
                </label>
                {bSantaEnabled && (
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="text-red-700 dark:text-red-300">Triggers:</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={bSantaTriggers}
                      onChange={(e) => setBSantaTriggers(e.target.value)}
                      className="w-16 rounded-lg border border-red-300 dark:border-red-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-bold"
                    />
                  </div>
                )}
              </div>

              {/* Deterministic Prize Distribution Simulator */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    Prize Pool ({bPrizes.length})
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRunSimulator()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold"
                  >
                    <Wand2 className="w-3 h-3" /> Auto-Recommend (60% Cap)
                  </button>
                </div>

                {simMessage && (
                  <p className="text-[11px] p-2 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800">
                    {simMessage}
                  </p>
                )}

                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {bPrizes.map((pr, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-12 gap-1 items-center p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px]"
                    >
                      <select
                        value={pr.poolType}
                        onChange={(e) =>
                          setBPrizes((prev) =>
                            prev.map((x, i) =>
                              i === idx
                                ? { ...x, poolType: e.target.value as 'MAIN' | 'SANTA_WHEEL' }
                                : x
                            )
                          )
                        }
                        className="col-span-3 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-1 py-1 font-bold"
                      >
                        <option value="MAIN">MAIN</option>
                        <option value="SANTA_WHEEL">SANTA</option>
                      </select>
                      <input
                        type="text"
                        value={pr.name}
                        onChange={(e) =>
                          setBPrizes((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x))
                          )
                        }
                        placeholder="Prize name"
                        className="col-span-4 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-1.5 py-1"
                      />
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={pr.unitCost}
                        onChange={(e) =>
                          setBPrizes((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, unitCost: Number(e.target.value) || 0 } : x
                            )
                          )
                        }
                        title="Unit cost (PHP)"
                        className="col-span-2 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-1 py-1"
                      />
                      <input
                        type="number"
                        min={1}
                        value={pr.totalQuantity}
                        onChange={(e) =>
                          setBPrizes((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, totalQuantity: Number(e.target.value) || 1 } : x
                            )
                          )
                        }
                        title="Quantity"
                        className="col-span-2 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-1 py-1 font-bold"
                      />
                      <button
                        type="button"
                        onClick={() => setBPrizes((prev) => prev.filter((_, i) => i !== idx))}
                        className="col-span-1 text-red-500 flex justify-center"
                        aria-label="Remove prize"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setBPrizes((prev) => [
                        ...prev,
                        {
                          poolType: 'MAIN',
                          productId: null,
                          name: 'Main Prize',
                          unitCost: 15,
                          totalQuantity: 5,
                          colorHex: '#0D9488',
                        },
                      ])
                    }
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-lg border border-dashed border-slate-300 dark:border-slate-600 text-xs font-bold text-slate-600 dark:text-slate-300"
                  >
                    <Plus className="w-3.5 h-3.5" /> Main Prize
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setBPrizes((prev) => [
                        ...prev,
                        {
                          poolType: 'SANTA_WHEEL',
                          productId: null,
                          name: 'Santa Special',
                          unitCost: 30,
                          totalQuantity: 2,
                          colorHex: '#DC2626',
                        },
                      ])
                    }
                    className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-lg border border-dashed border-red-300 dark:border-red-700 text-xs font-bold text-red-600 dark:text-red-300"
                  >
                    <Plus className="w-3.5 h-3.5" /> Santa Slice
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={busy || !bGameSetId}
                className="w-full py-2.5 rounded-xl bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-bold shadow disabled:opacity-40"
              >
                {busy ? 'Creating...' : 'Create Draft Batch'}
              </button>
            </form>
          )}

          {/* Batch List & Live Financial Protection Detail */}
          <div className={`${isOwner ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-4`}>
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                All Scratch Batches ({batches.length})
              </h2>
              {batches.length === 0 ? (
                <p className="text-xs text-slate-500 py-4">
                  No batches yet. Create a Youth or Adult Game Set first, then build your first batch.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {batches.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => {
                        setSelectedBatchId(b.id);
                        setBoardPage(1);
                      }}
                      className={`w-full text-left py-2.5 px-2 rounded-lg flex items-center justify-between gap-2 transition ${
                        selectedBatchId === b.id
                          ? 'bg-amber-50 dark:bg-amber-950/30'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <div>
                        <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                          [{b.category}] {b.name}{' '}
                          <span className="font-mono font-normal text-slate-400">({b.batchCode})</span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {b.branchName} · {b.counts.available}/{b.totalCircles} left · Sales:{' '}
                          {php(b.actualSales.grossSales)}
                        </div>
                      </div>
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${STATUS_BADGE[b.status]}`}>
                        {b.status}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {batchDetail && (
              <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                      {batchDetail.batch.name} ({batchDetail.batch.batchCode})
                    </h3>
                    <p className="text-xs text-slate-500">
                      Config v{batchDetail.batch.configVersion} · {batchDetail.batch.totalCircles} circles ·{' '}
                      {batchDetail.gameSet.category} Set
                    </p>
                  </div>
                  <span className={`px-2.5 py-1 rounded-lg text-xs font-bold ${STATUS_BADGE[batchDetail.batch.status]}`}>
                    {batchDetail.batch.status}
                  </span>
                </div>

                {/* 4 Financial Projection KPIs */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800">
                    <div className="text-[10px] font-bold uppercase text-slate-500">Expected Sales</div>
                    <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                      {php(batchDetail.projection.expectedGrossSales)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800">
                    <div className="text-[10px] font-bold uppercase text-slate-500">
                      Reward Liability ({batchDetail.projection.rewardBudgetUtilizationPercent}% of cap)
                    </div>
                    <div
                      className={`text-sm font-extrabold ${
                        batchDetail.projection.withinRewardBudget
                          ? 'text-emerald-600'
                          : 'text-red-600'
                      }`}
                    >
                      {php(batchDetail.projection.totalRewardLiability)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800">
                    <div className="text-[10px] font-bold uppercase text-slate-500">
                      60% Budget Cap
                    </div>
                    <div className="text-sm font-extrabold text-slate-900 dark:text-white">
                      {php(batchDetail.projection.maxRewardBudget)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800">
                    <div className="text-[10px] font-bold uppercase text-slate-500">
                      Proj. Net Margin
                    </div>
                    <div
                      className={`text-sm font-extrabold ${
                        batchDetail.projection.meetsProfitTarget
                          ? 'text-emerald-600'
                          : 'text-amber-600'
                      }`}
                    >
                      {batchDetail.projection.projectedNetMarginPercent}% (target{' '}
                      {batchDetail.projection.targetProfitPercent}%)
                    </div>
                  </div>
                </div>

                {/* Activation Protection Checklist */}
                <div className="space-y-1.5">
                  <div className="text-xs font-bold uppercase text-slate-500">
                    Automatic Financial, Inventory &amp; Legal Checks
                  </div>
                  {batchDetail.projection.activationChecks.map((c, idx) => (
                    <div
                      key={idx}
                      className={`text-xs px-3 py-2 rounded-lg flex items-center gap-2 ${
                        c.passed
                          ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                          : c.severity === 'BLOCKER'
                            ? 'bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200 font-semibold'
                            : 'bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                      }`}
                    >
                      {c.passed ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{c.message}</span>
                    </div>
                  ))}
                </div>

                {/* Lifecycle Buttons (Owner only) */}
                {isOwner && (
                  <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                    {batchDetail.batch.status === 'DRAFT' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleTransition(batchDetail.batch.id, 'REVIEW')}
                        className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold"
                      >
                        Submit for Review
                      </button>
                    )}
                    {batchDetail.batch.status === 'REVIEW' && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleTransition(batchDetail.batch.id, 'APPROVED')}
                          className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold"
                        >
                          Approve Batch
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleTransition(batchDetail.batch.id, 'DRAFT')}
                          className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold"
                        >
                          Return to Draft
                        </button>
                      </>
                    )}
                    {batchDetail.batch.status === 'APPROVED' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleTransition(batchDetail.batch.id, 'ACTIVE')}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold"
                      >
                        Activate Live Batch
                      </button>
                    )}
                    {batchDetail.batch.status === 'ACTIVE' && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleTransition(batchDetail.batch.id, 'PAUSED')}
                          className="px-3 py-1.5 rounded-lg bg-orange-500 text-white text-xs font-bold"
                        >
                          Pause
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleTransition(batchDetail.batch.id, 'COMPLETED')}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold"
                        >
                          Complete Batch
                        </button>
                      </>
                    )}
                    {batchDetail.batch.status === 'PAUSED' && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleTransition(batchDetail.batch.id, 'ACTIVE')}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold"
                        >
                          Resume Active
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleTransition(batchDetail.batch.id, 'COMPLETED')}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold"
                        >
                          Complete Batch
                        </button>
                      </>
                    )}
                    {batchDetail.batch.status === 'COMPLETED' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleTransition(batchDetail.batch.id, 'ARCHIVED')}
                        className="px-3 py-1.5 rounded-lg bg-slate-700 text-white text-xs font-bold"
                      >
                        Archive Batch
                      </button>
                    )}
                  </div>
                )}

                <p className="text-[11px] text-slate-400 italic">
                  {batchDetail.projection.disclaimer}
                </p>
              </div>
            )}
          </div>
        </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: YOUTH & ADULT GAME SETS (OWNER CENTRAL CONFIG)             */}
      {/* ================================================================= */}
      {tab === 'sets' && isOwner && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form
            onSubmit={(e) => void handleCreateGameSet(e)}
            className="lg:col-span-5 p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 h-fit"
          >
            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
              Create Youth or Adult Game Set
            </h2>
            <p className="text-xs text-slate-500">
              Both categories share one core engine with independent pricing, candy/consolation rewards, themes, and legal eligibility controls.
            </p>
            <input
              required
              type="text"
              value={gsName}
              onChange={(e) => setGsName(e.target.value)}
              placeholder="e.g. Adult Classic Scratch Set"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={gsCategory}
                onChange={(e) => setGsCategory(e.target.value as ScratchCategory)}
                className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-2 text-xs font-bold"
              >
                <option value="ADULT">ADULT (18+)</option>
                <option value="YOUTH">YOUTH (Legal Gate Locked)</option>
              </select>
              <select
                value={gsTheme}
                onChange={(e) =>
                  setGsTheme(
                    e.target.value as
                      | 'classic_gold'
                      | 'festive_santa'
                      | 'youth_arcade'
                      | 'emerald_vip'
                  )
                }
                className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-2 text-xs font-semibold"
              >
                <option value="classic_gold">Classic Gold</option>
                <option value="festive_santa">Festive Santa</option>
                <option value="youth_arcade">Youth Arcade</option>
                <option value="emerald_vip">Emerald VIP</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                  Single-Circle Price (₱)
                </label>
                <input
                  type="number"
                  min={0.5}
                  step="0.5"
                  value={gsSinglePrice}
                  onChange={(e) => setGsSinglePrice(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                  3-Circle Package Price (₱)
                </label>
                <input
                  type="number"
                  min={1}
                  step="0.5"
                  value={gsPkg3Price}
                  onChange={(e) => setGsPkg3Price(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold"
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                  3-Pkg Loss Candy Product
                </label>
                <select
                  value={gsCandyProdId}
                  onChange={(e) => setGsCandyProdId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-xs"
                >
                  <option value="">Unlinked generic candy</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.sku})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                  Candy Qty
                </label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={gsCandyQty}
                  onChange={(e) => setGsCandyQty(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1.5 text-xs font-bold"
                />
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 space-y-2">
              <label className="flex items-center gap-2 text-xs font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={gsSingleConsolEnabled}
                  onChange={(e) => setGsSingleConsolEnabled(e.target.checked)}
                />
                Enable ₱1 Single-Circle Consolation Reward
              </label>
              {gsSingleConsolEnabled && (
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={gsSingleConsolProdId}
                    onChange={(e) => setGsSingleConsolProdId(e.target.value)}
                    className="col-span-2 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
                  >
                    <option value="">Select inventory item...</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={gsSingleConsolQty}
                    onChange={(e) => setGsSingleConsolQty(e.target.value)}
                    className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2 py-1 text-xs font-bold"
                  />
                </div>
              )}
            </div>

            <input
              type="text"
              value={gsLegalNotes}
              onChange={(e) => setGsLegalNotes(e.target.value)}
              placeholder="Permit / legal compliance notes (optional)"
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 rounded-xl bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-bold"
            >
              Save Game Set
            </button>
          </form>

          <div className="lg:col-span-7 space-y-3">
            {gameSets.map((gs) => (
              <div
                key={gs.id}
                className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold ${
                        gs.category === 'YOUTH'
                          ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200'
                      }`}
                    >
                      {gs.category}
                    </span>
                    <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                      {gs.name}
                    </span>
                    <span className="text-[11px] font-mono text-slate-400">{gs.code}</span>
                  </div>
                  <div className="text-xs text-slate-500">
                    Single: {php(gs.singlePrice)} (consolation:{' '}
                    {gs.singleConsolationEnabled ? `${gs.singleConsolationQty}×` : 'off'}) · 3-Pkg:{' '}
                    {php(gs.package3Price)} (loss: {gs.package3LossCandyQty} candies) · Target:{' '}
                    {gs.targetProfitPercent}% profit / {gs.maxRewardBudgetPercent}% max budget
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleToggleYouthLegal(gs)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border ${
                    gs.legalVerified
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-700 dark:text-emerald-300'
                      : 'bg-red-50 border-red-300 text-red-700 dark:bg-red-950/40 dark:border-red-700 dark:text-red-300'
                  }`}
                >
                  {gs.legalVerified ? (
                    <>
                      <ShieldCheck className="w-3.5 h-3.5" /> Legal Verified
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5" /> Locked — Verify Permit
                    </>
                  )}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: SEPARATE YOUTH, ADULT & CONSOLIDATED REPORTS               */}
      {/* ================================================================= */}
      {tab === 'reports' && canManage && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
              <BarChart3 className="w-4 h-4 text-amber-500" />
              Actual Database Scratch Reports
            </h2>
            <button
              type="button"
              onClick={() => {
                void downloadAuthorizedFile(
                  `/api/scratch/reports/export.csv${selectedBranchId ? `?branchId=${selectedBranchId}` : ''}`,
                  `scratch_report_${selectedBranchId ?? 'all'}.csv`
                ).catch((err) => setBanner({ type: 'err', text: (err as Error).message }));
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white text-xs font-bold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
          </div>

          {reportData && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {(
                [
                  ['Consolidated', reportData.consolidated],
                  ['Adult Game Sets', reportData.byCategory.ADULT],
                  ['Youth Game Sets', reportData.byCategory.YOUTH],
                ] as const
              ).map(([title, s]) => (
                <div
                  key={title}
                  className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2"
                >
                  <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                    {title}
                  </div>
                  <div className="text-2xl font-extrabold text-slate-900 dark:text-white">
                    {php(s.netRevenue)}
                  </div>
                  <div className="text-xs text-slate-500 space-y-0.5">
                    <div>
                      Plays: <strong>{s.totalPlays}</strong> ({s.packages3} 3-pkg / {s.singles}{' '}
                      single · {s.circlesSold} circles)
                    </div>
                    <div>
                      Wins: <strong>{s.wins}</strong> · Santa: <strong>{s.santaBonuses}</strong> ·
                      Win Rate: <strong>{s.actualWinRatePercent}%</strong>
                    </div>
                    <div>
                      Reward Cost: <strong>{php(s.rewardCost)}</strong> ({s.rewardRatioPercent}% of
                      rev)
                    </div>
                    <div>
                      Contribution (before OpEx):{' '}
                      <strong className="text-emerald-600">
                        {php(s.contributionBeforeOpEx)} ({s.contributionMarginPercent}%)
                      </strong>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'photos' && canManage && (
        <PrizePhotoUploaderPanel branches={branches} selectedBranchId={selectedBranchId} />
      )}

      {/* Santa Bonus Prize Wheel Modal */}
      {santaModalOpen && activePlay && activePlay.outcomeType === 'SANTA_BONUS' && (
        <SantaBonusWheelModal
          playCode={activePlay.playCode}
          slices={santaSlices}
          existingSpin={activePlay.santaSpin}
          busy={busy}
          onRequestServerSpin={handleSantaSpin}
          onClaimBonusPrize={handleClaimSantaBonus}
          onClose={() => setSantaModalOpen(false)}
        />
      )}
    </div>
  );
}
