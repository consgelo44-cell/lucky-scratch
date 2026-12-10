import React, { useEffect, useState } from 'react';
import {
  Scale,
  PauseCircle,
  PlayCircle,
  ShieldAlert,
  CheckCircle2,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Pencil,
  X,
  Calculator,
} from 'lucide-react';
import { apiRequest, formatPeso } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import { getWheelIconForPrize } from '../lib/wheelIcons.ts';
import {
  calculateExpectedPrizeCost,
  optimizePrizeOddsForProfit,
  type ProfitTargetMode,
} from '../shared/businessLogic.ts';
import type {
  AuthUser,
  BranchRecord,
  GameConfigRecord,
  LegalAuthorizationRecord,
  ProductRecord,
} from '../shared/types.ts';

interface LegalGameConfigViewProps {
  user: AuthUser;
  branches: BranchRecord[];
  emergencyPaused: boolean;
  emergencyPauseReason: string;
  onRefreshGlobal: () => void;
}

interface EditablePrizeSlice {
  productId: number | null;
  name: string;
  category: string;
  colorHex: string;
  unitCost: number;
  probabilityPercent: number;
  isConsolation: boolean;
  isActive: boolean;
}

const SLICE_PALETTE = [
  '#0F766E',
  '#0369A1',
  '#B45309',
  '#7C3AED',
  '#BE123C',
  '#15803D',
  '#C2410C',
  '#334155',
];

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeSector(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number
) {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
  return [
    'M',
    cx,
    cy,
    'L',
    start.x,
    start.y,
    'A',
    r,
    r,
    0,
    largeArc,
    0,
    end.x,
    end.y,
    'Z',
  ].join(' ');
}

export function LegalGameConfigView({
  user,
  branches,
  emergencyPaused,
  emergencyPauseReason,
  onRefreshGlobal,
}: LegalGameConfigViewProps) {
  const [authorizations, setAuthorizations] = useState<LegalAuthorizationRecord[]>([]);
  const [games, setGames] = useState<GameConfigRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [pauseReasonInput, setPauseReasonInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Legal Permit Form
  const [permBranchId, setPermBranchId] = useState<string>('');
  const [permTitle, setPermTitle] = useState('');
  const [permAuthority, setPermAuthority] = useState('');
  const [permRef, setPermRef] = useState('');
  const [permFrom, setPermFrom] = useState('2026-01-01');
  const [permUntil, setPermUntil] = useState('2027-12-31');
  const [permRules, setPermRules] = useState('');
  const [permNotes, setPermNotes] = useState('');

  // Roleta Game & Slice Customizer
  const [selectedGameId, setSelectedGameId] = useState<number | null>(null);
  const [creatingNewGame, setCreatingNewGame] = useState(false);
  const [savingGame, setSavingGame] = useState(false);
  const [confirmDeleteGame, setConfirmDeleteGame] = useState(false);
  const [editingPermit, setEditingPermit] = useState<{
    id: number;
    branchId: string;
    title: string;
    issuingAuthority: string;
    referenceNumber: string;
    validFrom: string;
    validUntil: string;
    rulesSummary: string;
    notes: string;
  } | null>(null);
  const [confirmDeletePermitId, setConfirmDeletePermitId] = useState<number | null>(null);

  const [editableName, setEditableName] = useState('');
  const [editableBranchId, setEditableBranchId] = useState<string>('');
  const [editableDescription, setEditableDescription] = useState('');
  const [editableRulesText, setEditableRulesText] = useState('');
  const [editablePrice, setEditablePrice] = useState<number>(1);
  const [editableIsActive, setEditableIsActive] = useState<boolean>(true);
  const [editablePrizes, setEditablePrizes] = useState<EditablePrizeSlice[]>([]);
  const [targetProfitPercent, setTargetProfitPercent] = useState<number>(40);
  const [profitTargetMode, setProfitTargetMode] = useState<ProfitTargetMode>('ROI_ON_CAPITAL');
  const [optimizerNote, setOptimizerNote] = useState<{
    feasible: boolean;
    message: string;
    suggestedPlayPrice: number;
  } | null>(null);

  function populateEditorFromGame(g: GameConfigRecord) {
    setCreatingNewGame(false);
    setConfirmDeleteGame(false);
    setSelectedGameId(g.id);
    setEditableName(g.name);
    setEditableBranchId(g.branchId ? String(g.branchId) : '');
    setEditableDescription(g.description);
    setEditableRulesText(g.rulesText);
    setEditablePrice(g.playPrice);
    setEditableIsActive(g.isActive);
    setEditablePrizes(
      g.prizes
        .filter((p) => p.isActive)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
        .map((p) => ({
          productId: p.productId,
          name: p.name,
          category: p.category,
          colorHex: p.colorHex,
          unitCost: p.unitCost,
          probabilityPercent: p.probabilityPercent,
          isConsolation: p.isConsolation,
          isActive: true,
        }))
    );
  }

  function startNewGameEditor() {
    const defaultCandy = products.find((p) => p.category.toLowerCase().includes('consolation')) ?? products[0] ?? null;
    const defaultToy = products.find((p) => p.id !== defaultCandy?.id) ?? null;

    setCreatingNewGame(true);
    setSelectedGameId(null);
    setError(null);
    setFeedback(null);
    setEditableName('');
    setEditableBranchId('');
    setEditableDescription('Customizable branch Roleta wheel with transparent fixed probabilities.');
    setEditableRulesText('Fixed probabilities displayed prior to spin. Guaranteed prize or consolation item.');
    setEditablePrice(1);
    setEditableIsActive(true);
    setEditablePrizes([
      {
        productId: defaultCandy?.id ?? null,
        name: defaultCandy ? defaultCandy.name : 'Fruit Candy (Consolation)',
        category: defaultCandy?.category ?? 'Consolation',
        colorHex: SLICE_PALETTE[0],
        unitCost: defaultCandy?.unitCost ?? 0.35,
        probabilityPercent: 75,
        isConsolation: true,
        isActive: true,
      },
      {
        productId: defaultToy?.id ?? null,
        name: defaultToy ? defaultToy.name : 'Mini Toy Prize',
        category: defaultToy?.category ?? 'Toy',
        colorHex: SLICE_PALETTE[1],
        unitCost: defaultToy?.unitCost ?? 1.5,
        probabilityPercent: 25,
        isConsolation: false,
        isActive: true,
      },
    ]);
  }

  async function loadAll(preferredGameId?: number, silent = false) {
    if (!silent) {
      setError(null);
    }
    try {
      const [legRes, gameRes, prodRes] = await Promise.all([
        apiRequest<{ authorizations: LegalAuthorizationRecord[] }>('/api/legal'),
        apiRequest<{ games: GameConfigRecord[] }>('/api/games'),
        apiRequest<{ products: ProductRecord[] }>('/api/products'),
      ]);
      setAuthorizations(legRes.authorizations);
      setGames(gameRes.games);
      setProducts(prodRes.products);

      if (!silent) {
        const targetId = preferredGameId ?? selectedGameId;
        const matched =
          (targetId ? gameRes.games.find((g) => g.id === targetId) : null) ??
          gameRes.games[0] ??
          null;
        if (matched && !creatingNewGame) {
          populateEditorFromGame(matched);
        }
      }
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Unable to load legal and game rules.');
      }
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  useLiveSync(['legal', 'games', 'inventory', 'system'], () => {
    void loadAll(undefined, true);
  });

  async function handleSavePermitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingPermit) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/legal/${editingPermit.id}`, {
        method: 'PATCH',
        body: {
          branchId: editingPermit.branchId ? Number(editingPermit.branchId) : null,
          title: editingPermit.title,
          issuingAuthority: editingPermit.issuingAuthority,
          referenceNumber: editingPermit.referenceNumber,
          validFrom: editingPermit.validFrom,
          validUntil: editingPermit.validUntil,
          rulesSummary: editingPermit.rulesSummary,
          notes: editingPermit.notes,
        },
      });
      setEditingPermit(null);
      setFeedback('Legal authorization permit updated.');
      onRefreshGlobal();
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update permit.');
    }
  }

  async function handleDeletePermit(id: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/legal/${id}`, { method: 'DELETE' });
      setConfirmDeletePermitId(null);
      setFeedback('Legal authorization permit deleted.');
      onRefreshGlobal();
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete permit.');
    }
  }

  async function handleDeleteSelectedGame() {
    if (!selectedGameId) return;
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; message?: string }>(
        `/api/games/${selectedGameId}`,
        { method: 'DELETE' }
      );
      setConfirmDeleteGame(false);
      setSelectedGameId(null);
      setFeedback(res.message || 'Roleta wheel removed.');
      onRefreshGlobal();
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete Roleta wheel.');
    }
  }

  async function handleToggleEmergencyPause() {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/system/emergency-pause', {
        method: 'POST',
        body: {
          paused: !emergencyPaused,
          reason: !emergencyPaused ? pauseReasonInput || 'Owner operational review' : '',
        },
      });
      setPauseReasonInput('');
      setFeedback(!emergencyPaused ? 'Emergency paid-play pause activated.' : 'Authorized paid play resumed.');
      onRefreshGlobal();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change pause state.');
    }
  }

  async function handleRecordPermit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/legal', {
        method: 'POST',
        body: {
          branchId: permBranchId ? Number(permBranchId) : null,
          title: permTitle,
          issuingAuthority: permAuthority,
          referenceNumber: permRef,
          validFrom: permFrom,
          validUntil: permUntil,
          approvedRulesSummary: permRules,
          documentNotes: permNotes,
        },
      });
      setPermTitle('');
      setPermAuthority('');
      setPermRef('');
      setPermRules('');
      setPermNotes('');
      setFeedback('Authorization permit recorded in DRAFT status. Verify it to enable paid play.');
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record authorization.');
    }
  }

  async function handlePermitStatus(id: number, status: 'VERIFIED' | 'REVOKED') {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/legal/${id}/status`, {
        method: 'POST',
        body: { status },
      });
      setFeedback(`Authorization #${id} marked ${status}.`);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update permit status.');
    }
  }

  function handleAddSlice() {
    const nextColor = SLICE_PALETTE[editablePrizes.length % SLICE_PALETTE.length];
    const remaining = Math.max(0, Number((100 - probSum).toFixed(2)));
    setEditablePrizes((prev) => [
      ...prev,
      {
        productId: null,
        name: `Prize Slice ${prev.length + 1}`,
        category: 'Toy',
        colorHex: nextColor,
        unitCost: 1,
        probabilityPercent: remaining > 0 ? remaining : 5,
        isConsolation: false,
        isActive: true,
      },
    ]);
  }

  function handleRemoveSlice(idx: number) {
    if (editablePrizes.length <= 2) return;
    setEditablePrizes((prev) => prev.filter((_, i) => i !== idx));
  }

  function handleMoveSlice(idx: number, direction: -1 | 1) {
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= editablePrizes.length) return;
    setEditablePrizes((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(targetIdx, 0, item);
      return next;
    });
  }

  function handleBalanceLastSlice() {
    if (editablePrizes.length === 0) return;
    const lastIdx = editablePrizes.length - 1;
    const otherSum = editablePrizes
      .slice(0, lastIdx)
      .reduce((acc, p) => acc + (Number.isFinite(p.probabilityPercent) ? p.probabilityPercent : 0), 0);
    const remainder = Number((100 - otherSum).toFixed(2));
    if (remainder <= 0) {
      setError('Other slices already total 100% or more. Lower another slice first to auto-balance.');
      return;
    }
    setError(null);
    setEditablePrizes((prev) =>
      prev.map((p, i) => (i === lastIdx ? { ...p, probabilityPercent: remainder } : p))
    );
  }

  function handleEqualSplitOdds() {
    const count = editablePrizes.length;
    if (count === 0) return;
    const base = Math.floor((100 / count) * 100) / 100;
    const last = Number((100 - base * (count - 1)).toFixed(2));
    setError(null);
    setEditablePrizes((prev) =>
      prev.map((p, i) => ({
        ...p,
        probabilityPercent: i === count - 1 ? last : base,
      }))
    );
  }

  function handleOptimizeOddsForProfit() {
    if (editablePrizes.length < 2) {
      setError('Add at least 2 active prize slices to optimize odds.');
      return;
    }
    const result = optimizePrizeOddsForProfit(
      editablePrizes.map((p) => ({
        name: p.name,
        unitCost: Number.isFinite(p.unitCost) ? p.unitCost : 0,
        isConsolation: p.isConsolation,
      })),
      editablePrice > 0 ? editablePrice : 1,
      Number.isFinite(targetProfitPercent) ? targetProfitPercent : 40,
      profitTargetMode
    );
    setError(null);
    setOptimizerNote({
      feasible: result.feasible,
      message: result.message,
      suggestedPlayPrice: result.suggestedPlayPrice,
    });
    if (result.probabilities.length === editablePrizes.length) {
      setEditablePrizes((prev) =>
        prev.map((p, i) => ({
          ...p,
          probabilityPercent: result.probabilities[i],
        }))
      );
    }
    if (result.feasible) {
      setFeedback(
        `Applied transparent odds for ${targetProfitPercent}% ${
          profitTargetMode === 'ROI_ON_CAPITAL' ? 'profit on capital (ROI)' : 'gross margin'
        }. Click "Save Customized Roleta" to publish.`
      );
    }
  }

  async function handleSaveGameConfig() {
    setError(null);
    setFeedback(null);

    if (editableName.trim().length < 2) {
      setError('Roleta game name must be at least 2 characters.');
      return;
    }
    if (editableRulesText.trim().length < 5) {
      setError('Customer rules summary must be at least 5 characters.');
      return;
    }
    if (editablePrizes.length < 2) {
      setError('A Roleta wheel must have at least 2 active prize slices.');
      return;
    }
    if (Math.abs(probSum - 100) > 0.01) {
      setError(`Active prize probabilities must total 100.00% (currently ${probSum.toFixed(2)}%).`);
      return;
    }

    setSavingGame(true);
    try {
      if (creatingNewGame) {
        const created = await apiRequest<{ id: number }>('/api/games', {
          method: 'POST',
          body: {
            branchId: editableBranchId ? Number(editableBranchId) : null,
            name: editableName.trim(),
            description: editableDescription.trim(),
            playPrice: editablePrice,
            effectiveDate: new Date().toISOString().slice(0, 10),
            rulesText: editableRulesText.trim(),
            prizes: editablePrizes,
          },
        });
        setCreatingNewGame(false);
        setFeedback(`Created custom Roleta wheel "${editableName.trim()}" with ${editablePrizes.length} slices.`);
        await loadAll(created.id);
      } else if (selectedGameId) {
        await apiRequest(`/api/games/${selectedGameId}`, {
          method: 'PATCH',
          body: {
            branchId: editableBranchId ? Number(editableBranchId) : null,
            name: editableName.trim(),
            description: editableDescription.trim(),
            playPrice: editablePrice,
            rulesText: editableRulesText.trim(),
            isActive: editableIsActive,
          },
        });
        await apiRequest(`/api/games/${selectedGameId}/prizes`, {
          method: 'PUT',
          body: { prizes: editablePrizes },
        });
        setFeedback('Customized Roleta wheel, rules, colors, and fixed probabilities saved.');
        await loadAll(selectedGameId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save game rules.');
    } finally {
      setSavingGame(false);
    }
  }

  const probSum = editablePrizes
    .filter((p) => p.isActive)
    .reduce((acc, p) => acc + (Number.isFinite(p.probabilityPercent) ? p.probabilityPercent : 0), 0);

  const previewEconomics = calculateExpectedPrizeCost(
    editablePrizes.map((p) => ({
      name: p.name,
      probabilityPercent: Number.isFinite(p.probabilityPercent) ? p.probabilityPercent : 0,
      unitCost: Number.isFinite(p.unitCost) ? p.unitCost : 0,
    })),
    editablePrice > 0 ? editablePrice : 1,
    0
  );

  const previewRoiPercent =
    previewEconomics.expectedPrizeCostPerPlay > 0
      ? ((previewEconomics.revenuePerPlay - previewEconomics.expectedPrizeCostPerPlay) /
          previewEconomics.expectedPrizeCostPerPlay) *
        100
      : 0;
  const previewGrossMarginPercent =
    previewEconomics.revenuePerPlay > 0
      ? (previewEconomics.expectedGrossContributionPerPlay / previewEconomics.revenuePerPlay) * 100
      : 0;
  const previewFeaturedWinRate = editablePrizes
    .filter((p) => p.isActive && !p.isConsolation)
    .reduce((acc, p) => acc + (Number.isFinite(p.probabilityPercent) ? p.probabilityPercent : 0), 0);

  const sliceCount = Math.max(1, editablePrizes.length);
  const sliceDeg = 360 / sliceCount;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Legal Authorization &amp; Roleta Customizer
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Verify regulatory permits and customize wheel slices, colors, prize links, and fixed probabilities.
          </p>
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

      {/* Disclaimer & Owner Emergency Pause Control */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-2xl">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <ShieldAlert className="w-4 h-4 text-amber-600" />
            <span>Regulatory Compliance &amp; Emergency Pause</span>
          </div>
          <p className="text-xs text-slate-600 mt-1">
            This software records permits and enforces operational locks; it does not grant legal
            permission under Philippine laws. Emergency pause halts all new paid sessions while
            preserving already-earned customer prizes.
          </p>
          {emergencyPaused && (
            <p className="text-xs font-medium text-red-700 mt-1">
              Current Pause Reason: {emergencyPauseReason}
            </p>
          )}
        </div>

        {user.role === 'OWNER' && (
          <div className="flex flex-wrap items-center gap-2">
            {!emergencyPaused && (
              <input
                aria-label="Reason for emergency pause"
                value={pauseReasonInput}
                onChange={(e) => setPauseReasonInput(e.target.value)}
                placeholder="Pause reason (e.g., Audit)"
                className="w-60 px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            )}
            <button
              type="button"
              onClick={handleToggleEmergencyPause}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white whitespace-nowrap ${
                emergencyPaused
                  ? 'bg-emerald-700 hover:bg-emerald-800'
                  : 'bg-red-700 hover:bg-red-800'
              }`}
            >
              {emergencyPaused ? (
                <>
                  <PlayCircle className="w-4 h-4" />
                  <span>Resume Authorized Operations</span>
                </>
              ) : (
                <>
                  <PauseCircle className="w-4 h-4" />
                  <span>Pause Paid Play</span>
                </>
              )}
            </button>
          </div>
        )}
      </section>

      {/* Legal Authorizations Registry */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
            <Scale className="w-4 h-4 text-slate-500" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Recorded Permits &amp; Authorizations
            </h2>
          </div>
          <div className="divide-y divide-slate-100">
            {authorizations.map((a) => (
              <div key={a.id} className="p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-slate-900">{a.title}</div>
                    <div className="text-xs text-slate-500">
                      {a.branchName} · Ref <span className="font-mono">{a.referenceNumber}</span> ·{' '}
                      {a.issuingAuthority}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-semibold ${
                        a.status === 'VERIFIED'
                          ? 'text-emerald-700'
                          : a.status === 'DRAFT'
                          ? 'text-amber-700'
                          : 'text-red-700'
                      }`}
                    >
                      {a.status}
                    </span>
                    {user.role === 'OWNER' && a.status !== 'VERIFIED' && (
                      <button
                        type="button"
                        onClick={() => handlePermitStatus(a.id, 'VERIFIED')}
                        className="px-2.5 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium"
                      >
                        Verify Permit
                      </button>
                    )}
                    {user.role === 'OWNER' && a.status === 'VERIFIED' && (
                      <button
                        type="button"
                        onClick={() => handlePermitStatus(a.id, 'REVOKED')}
                        className="px-2.5 py-1 rounded border border-red-200 text-red-700 hover:bg-red-50 text-xs font-medium"
                      >
                        Revoke
                      </button>
                    )}
                    {user.role === 'OWNER' && (
                      <>
                        <button
                          type="button"
                          aria-label={`Edit permit ${a.referenceNumber}`}
                          title="Edit permit"
                          onClick={() =>
                            setEditingPermit({
                              id: a.id,
                              branchId: a.branchId ? String(a.branchId) : '',
                              title: a.title,
                              issuingAuthority: a.issuingAuthority,
                              referenceNumber: a.referenceNumber,
                              validFrom: a.validFrom,
                              validUntil: a.validUntil,
                              rulesSummary: a.approvedRulesSummary || '',
                              notes: a.documentNotes || '',
                            })
                          }
                          className="p-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-600"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        {confirmDeletePermitId === a.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleDeletePermit(a.id)}
                              className="px-2 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              aria-label="Cancel permit delete"
                              onClick={() => setConfirmDeletePermitId(null)}
                              className="p-1 rounded border border-slate-200 text-slate-600"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            aria-label={`Delete permit ${a.referenceNumber}`}
                            title="Delete permit"
                            onClick={() => setConfirmDeletePermitId(a.id)}
                            className="p-1 rounded border border-slate-200 hover:bg-red-50 hover:border-red-200 text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
                <div className="text-xs text-slate-600">
                  Valid: <span className="font-mono">{a.validFrom}</span> to{' '}
                  <span className="font-mono">{a.validUntil}</span> · Rules: {a.approvedRulesSummary}
                </div>
              </div>
            ))}
          </div>
        </section>

        {user.role === 'OWNER' && (
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="font-display text-base font-semibold text-slate-900 mb-4">
              Record New Authorization Permit
            </h2>
            <form onSubmit={handleRecordPermit} className="space-y-3">
              <div>
                <label htmlFor="leg-br" className="block text-xs font-medium text-slate-700 mb-1">
                  Applies To Branch
                </label>
                <select
                  id="leg-br"
                  value={permBranchId}
                  onChange={(e) => setPermBranchId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  <option value="">All Branches (Company-wide)</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="leg-title" className="block text-xs font-medium text-slate-700 mb-1">
                  Permit Title
                </label>
                <input
                  id="leg-title"
                  required
                  value={permTitle}
                  onChange={(e) => setPermTitle(e.target.value)}
                  placeholder="LGU Promotional Raffle / Amusement Permit"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="leg-auth" className="block text-xs font-medium text-slate-700 mb-1">
                    Issuing Authority
                  </label>
                  <input
                    id="leg-auth"
                    required
                    value={permAuthority}
                    onChange={(e) => setPermAuthority(e.target.value)}
                    placeholder="City BPLO / DTI"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="leg-ref" className="block text-xs font-medium text-slate-700 mb-1">
                    Reference Number
                  </label>
                  <input
                    id="leg-ref"
                    required
                    value={permRef}
                    onChange={(e) => setPermRef(e.target.value)}
                    placeholder="BPLO-2026-884"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="leg-from" className="block text-xs font-medium text-slate-700 mb-1">
                    Valid From
                  </label>
                  <input
                    id="leg-from"
                    type="date"
                    required
                    value={permFrom}
                    onChange={(e) => setPermFrom(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="leg-until" className="block text-xs font-medium text-slate-700 mb-1">
                    Valid Until
                  </label>
                  <input
                    id="leg-until"
                    type="date"
                    required
                    value={permUntil}
                    onChange={(e) => setPermUntil(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="leg-rules" className="block text-xs font-medium text-slate-700 mb-1">
                  Approved Rules Summary
                </label>
                <textarea
                  id="leg-rules"
                  required
                  rows={2}
                  value={permRules}
                  onChange={(e) => setPermRules(e.target.value)}
                  placeholder="₱1 per spin; guaranteed candy consolation or toy prize; fixed probabilities."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label htmlFor="leg-notes" className="block text-xs font-medium text-slate-700 mb-1">
                  Supporting Document Reference / Notes
                </label>
                <input
                  id="leg-notes"
                  value={permNotes}
                  onChange={(e) => setPermNotes(e.target.value)}
                  placeholder="Scanned permit folder #2, signed receipt"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium"
              >
                Save Draft Authorization
              </button>
            </form>
          </section>
        )}
      </div>

      {/* Full Roleta Wheel & Game Customizer */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Roleta Wheel Customizer &amp; Approved Prize Odds
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Customize slices, colors, titles, rules, and fixed transparent probabilities (must total 100%).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {games.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => populateEditorFromGame(g)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                  !creatingNewGame && selectedGameId === g.id
                    ? 'bg-teal-700 text-white border-teal-700'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {g.name}
                {!g.isActive ? ' (Inactive)' : ''}
              </button>
            ))}
            {user.role === 'OWNER' && (
              <button
                type="button"
                onClick={startNewGameEditor}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border ${
                  creatingNewGame
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Roleta Wheel</span>
              </button>
            )}
          </div>
        </div>

        {(selectedGameId || creatingNewGame) && (
          <div className="space-y-6">
            {/* Live Wheel Preview + Metadata Editor */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Live SVG Wheel Preview */}
              <div className="lg:col-span-4 flex flex-col items-center p-4 rounded-xl bg-slate-950 text-slate-100">
                <div className="text-xs font-medium text-teal-400 mb-3">
                  Live Wheel Preview ({editablePrizes.length} slices)
                </div>
                <div className="relative w-56 h-56 flex items-center justify-center">
                  <div aria-hidden="true" className="absolute -top-2 left-1/2 -translate-x-1/2 z-10">
                    <svg width="24" height="26" viewBox="0 0 36 40">
                      <polygon points="18,38 3,6 33,6" fill="#F59E0B" stroke="#FFFFFF" strokeWidth="3" />
                    </svg>
                  </div>
                  <svg viewBox="0 0 400 400" className="w-full h-full rounded-full border-4 border-amber-400/50 shadow-xl">
                    {editablePrizes.map((prize, i) => {
                      const startAngle = i * sliceDeg;
                      const endAngle = (i + 1) * sliceDeg;
                      const midAngle = startAngle + sliceDeg / 2;
                      const path = describeSector(200, 200, 198, startAngle, endAngle);
                      const iconPos = polarToCartesian(200, 200, 150, midAngle);
                      const textPos = polarToCartesian(200, 200, 102, midAngle);
                      const pegPos = polarToCartesian(200, 200, 191, startAngle);
                      const icon = getWheelIconForPrize(prize.name, prize.category, prize.isConsolation);

                      return (
                        <g key={i}>
                          <path d={path} fill={prize.colorHex} stroke="#0F172A" strokeWidth="2.5" />
                          <g transform={`translate(${iconPos.x}, ${iconPos.y}) rotate(${midAngle})`}>
                            <circle
                              cx="0"
                              cy="0"
                              r={editablePrizes.length > 8 ? 14 : 18}
                              fill="rgba(15, 23, 42, 0.36)"
                              stroke={prize.isConsolation ? 'rgba(255,255,255,0.45)' : '#FDE68A'}
                              strokeWidth="1.5"
                            />
                            <g transform={`scale(${editablePrizes.length > 8 ? 0.8 : 0.95}) translate(-12, -12)`}>
                              {icon.paths.map((d, pi) => (
                                <path
                                  key={pi}
                                  d={d}
                                  fill="none"
                                  stroke={prize.isConsolation ? '#FFFFFF' : '#FEF9C3'}
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              ))}
                            </g>
                          </g>
                          <text
                            x={textPos.x}
                            y={textPos.y}
                            fill="#FFFFFF"
                            fontSize={editablePrizes.length > 6 ? '10' : '11.5'}
                            fontWeight="800"
                            textAnchor="middle"
                            dominantBaseline="middle"
                            transform={`rotate(${midAngle}, ${textPos.x}, ${textPos.y})`}
                          >
                            {prize.name.length > 13 ? `${prize.name.slice(0, 12)}…` : prize.name}
                          </text>
                          <circle cx={pegPos.x} cy={pegPos.y} r="4" fill="#FEF3C7" stroke="#78350F" strokeWidth="1.2" />
                        </g>
                      );
                    })}
                    <circle cx="200" cy="200" r="34" fill="#0F172A" stroke="#FBBF24" strokeWidth="4" />
                    <text
                      x="200"
                      y="200"
                      fill="#FDE68A"
                      fontSize="10.5"
                      fontWeight="800"
                      textAnchor="middle"
                      dominantBaseline="middle"
                    >
                      SWERTE
                    </text>
                  </svg>
                </div>

                <div className="w-full mt-4 pt-3 border-t border-slate-800 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Play Price</span>
                    <span className="font-mono font-semibold tabular-nums">{formatPeso(editablePrice)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Expected Cost / Spin</span>
                    <span className="font-mono font-semibold tabular-nums">
                      {formatPeso(previewEconomics.expectedPrizeCostPerPlay)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Est. Profit / Spin</span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        previewEconomics.expectedGrossContributionPerPlay >= 0
                          ? 'text-emerald-400'
                          : 'text-red-400'
                      }`}
                    >
                      {formatPeso(previewEconomics.expectedGrossContributionPerPlay)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Profit on Capital (ROI)</span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        previewRoiPercent >= targetProfitPercent
                          ? 'text-emerald-400'
                          : previewRoiPercent > 0
                          ? 'text-amber-300'
                          : 'text-red-400'
                      }`}
                    >
                      {previewRoiPercent.toFixed(1)}%
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Gross Margin</span>
                    <span className="font-mono font-semibold tabular-nums text-slate-200">
                      {previewGrossMarginPercent.toFixed(1)}%
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Featured Prize Win Rate</span>
                    <span className="font-mono font-semibold tabular-nums text-teal-300">
                      {previewFeaturedWinRate.toFixed(1)}%
                    </span>
                  </div>
                </div>
              </div>

              {/* Game Settings Inputs */}
              <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="gm-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Roleta Wheel Name
                  </label>
                  <input
                    id="gm-name"
                    disabled={user.role !== 'OWNER'}
                    value={editableName}
                    onChange={(e) => setEditableName(e.target.value)}
                    placeholder="e.g., Fiesta Piso Roleta"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>

                <div>
                  <label htmlFor="gm-branch" className="block text-xs font-medium text-slate-700 mb-1">
                    Branch Scope
                  </label>
                  <select
                    id="gm-branch"
                    disabled={user.role !== 'OWNER'}
                    value={editableBranchId}
                    onChange={(e) => setEditableBranchId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    <option value="">All Branches (Shared Wheel)</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} Only
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="gm-price" className="block text-xs font-medium text-slate-700 mb-1">
                    Authorized Play Price (₱)
                  </label>
                  <input
                    id="gm-price"
                    type="number"
                    step="0.25"
                    min={0.25}
                    disabled={user.role !== 'OWNER'}
                    value={editablePrice}
                    onChange={(e) => setEditablePrice(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>

                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={user.role !== 'OWNER' || creatingNewGame}
                      checked={editableIsActive}
                      onChange={(e) => setEditableIsActive(e.target.checked)}
                    />
                    <span>Active on Customer Tablet &amp; Cashier POS</span>
                  </label>
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="gm-desc" className="block text-xs font-medium text-slate-700 mb-1">
                    Short Description (shown on customer tablet)
                  </label>
                  <input
                    id="gm-desc"
                    disabled={user.role !== 'OWNER'}
                    value={editableDescription}
                    onChange={(e) => setEditableDescription(e.target.value)}
                    placeholder="Spin the wheel for ₱1 to win a toy prize or guaranteed candy."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="gm-rules" className="block text-xs font-medium text-slate-700 mb-1">
                    Published Customer Rules
                  </label>
                  <textarea
                    id="gm-rules"
                    rows={2}
                    disabled={user.role !== 'OWNER'}
                    value={editableRulesText}
                    onChange={(e) => setEditableRulesText(e.target.value)}
                    placeholder="Displayed openly to customers prior to play."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              </div>
            </div>

            {/* Transparent Target-Profit Odds Optimizer */}
            {user.role === 'OWNER' && (
              <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      <Calculator className="w-4 h-4 text-teal-700" />
                      <span>Target Profit &amp; Fair Odds Optimizer</span>
                    </div>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Calculates transparent, fixed published probabilities to hit your profit target while keeping every prize winnable and exciting. Individual spins always stay genuinely random.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex items-center rounded-lg bg-white border border-slate-200 p-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setProfitTargetMode('ROI_ON_CAPITAL')}
                        className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                          profitTargetMode === 'ROI_ON_CAPITAL'
                            ? 'bg-teal-700 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Capital ROI
                      </button>
                      <button
                        type="button"
                        onClick={() => setProfitTargetMode('GROSS_MARGIN')}
                        className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                          profitTargetMode === 'GROSS_MARGIN'
                            ? 'bg-teal-700 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Gross Margin
                      </button>
                    </div>

                    <div className="inline-flex items-center gap-1 bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-xs">
                      <label htmlFor="target-profit-pct" className="text-slate-600">
                        Target
                      </label>
                      <input
                        id="target-profit-pct"
                        type="number"
                        min={5}
                        max={profitTargetMode === 'GROSS_MARGIN' ? 90 : 300}
                        step={5}
                        value={targetProfitPercent}
                        onChange={(e) => setTargetProfitPercent(Number(e.target.value))}
                        className="w-12 text-right font-mono font-semibold text-slate-900 focus:outline-none tabular-nums"
                      />
                      <span className="text-slate-500">%</span>
                    </div>

                    <button
                      type="button"
                      onClick={handleOptimizeOddsForProfit}
                      className="px-3.5 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                    >
                      Optimize for {targetProfitPercent}% Profit
                    </button>
                  </div>
                </div>

                {optimizerNote && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 text-xs px-3 py-2 rounded-lg border ${
                      optimizerNote.feasible
                        ? 'bg-white border-emerald-200 text-emerald-800'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    <span>{optimizerNote.message}</span>
                    {!optimizerNote.feasible && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditablePrice(optimizerNote.suggestedPlayPrice);
                          setOptimizerNote(null);
                        }}
                        className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-medium whitespace-nowrap"
                      >
                        Use {formatPeso(optimizerNote.suggestedPlayPrice)} Play Price
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Slice Editor Controls */}
            <div className="pt-4 border-t border-slate-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600">
                  Active Probability Total:{' '}
                  <strong
                    className={`font-mono tabular-nums ${
                      Math.abs(probSum - 100) <= 0.01 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {probSum.toFixed(2)}%
                  </strong>{' '}
                  (must equal 100.00%)
                </div>

                {user.role === 'OWNER' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleEqualSplitOdds}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700"
                    >
                      Equal Split Odds
                    </button>
                    <button
                      type="button"
                      onClick={handleBalanceLastSlice}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700"
                    >
                      Auto-Balance Last Slice
                    </button>
                    <button
                      type="button"
                      onClick={handleAddSlice}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Wheel Slice</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600">
                      {user.role === 'OWNER' && <th className="py-2 pr-2">Order</th>}
                      <th className="py-2 px-2">Color</th>
                      <th className="py-2 px-2">Slice / Prize Label</th>
                      <th className="py-2 px-2">Linked Inventory Item</th>
                      <th className="py-2 px-2">Category</th>
                      <th className="py-2 px-2">Unit Cost (₱)</th>
                      <th className="py-2 px-2">Probability (%)</th>
                      <th className="py-2 px-2">Consolation?</th>
                      {user.role === 'OWNER' && <th className="py-2 pl-2 text-right">Remove</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {editablePrizes.map((p, idx) => (
                      <tr key={idx}>
                        {user.role === 'OWNER' && (
                          <td className="py-2 pr-2 whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                aria-label={`Move slice ${idx + 1} up`}
                                disabled={idx === 0}
                                onClick={() => handleMoveSlice(idx, -1)}
                                className="p-1 rounded border border-slate-200 hover:bg-slate-50 disabled:opacity-30"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Move slice ${idx + 1} down`}
                                disabled={idx === editablePrizes.length - 1}
                                onClick={() => handleMoveSlice(idx, 1)}
                                className="p-1 rounded border border-slate-200 hover:bg-slate-50 disabled:opacity-30"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                            </div>
                          </td>
                        )}
                        <td className="py-2 px-2">
                          <input
                            aria-label={`Prize ${idx + 1} slice color`}
                            type="color"
                            disabled={user.role !== 'OWNER'}
                            value={p.colorHex}
                            onChange={(e) =>
                              setEditablePrizes((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, colorHex: e.target.value } : x))
                              )
                            }
                            className="w-9 h-7 p-0.5 border border-slate-300 rounded cursor-pointer bg-white"
                          />
                        </td>
                        <td className="py-2 px-2 min-w-[160px]">
                          <input
                            aria-label={`Prize ${idx + 1} label`}
                            disabled={user.role !== 'OWNER'}
                            value={p.name}
                            onChange={(e) =>
                              setEditablePrizes((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x))
                              )
                            }
                            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md"
                          />
                        </td>
                        <td className="py-2 px-2 min-w-[180px]">
                          <select
                            aria-label={`Prize ${idx + 1} linked product`}
                            disabled={user.role !== 'OWNER'}
                            value={p.productId ?? ''}
                            onChange={(e) => {
                              const pid = e.target.value ? Number(e.target.value) : null;
                              const prod = products.find((pr) => pr.id === pid);
                              setEditablePrizes((prev) =>
                                prev.map((x, i) =>
                                  i === idx
                                    ? {
                                        ...x,
                                        productId: pid,
                                        unitCost: prod ? prod.unitCost : x.unitCost,
                                      }
                                    : x
                                )
                              );
                            }}
                            className="w-full px-2 py-1.5 border border-slate-300 rounded-md bg-white"
                          >
                            <option value="">Unlinked (Manual Cost)</option>
                            {products.map((pr) => (
                              <option key={pr.id} value={pr.id}>
                                {pr.name} ({formatPeso(pr.unitCost)})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-2 px-2">
                          <input
                            aria-label={`Prize ${idx + 1} category`}
                            disabled={user.role !== 'OWNER'}
                            value={p.category}
                            onChange={(e) =>
                              setEditablePrizes((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, category: e.target.value } : x
                                )
                              )
                            }
                            className="w-28 px-2 py-1.5 border border-slate-300 rounded-md"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            aria-label={`Prize ${idx + 1} unit cost`}
                            type="number"
                            step="0.01"
                            min={0}
                            disabled={user.role !== 'OWNER'}
                            value={p.unitCost}
                            onChange={(e) =>
                              setEditablePrizes((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, unitCost: Number(e.target.value) } : x
                                )
                              )
                            }
                            className="w-20 px-2 py-1.5 border border-slate-300 rounded-md tabular-nums"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            aria-label={`Prize ${idx + 1} probability`}
                            type="number"
                            step="0.5"
                            min={0.1}
                            max={100}
                            disabled={user.role !== 'OWNER'}
                            value={p.probabilityPercent}
                            onChange={(e) =>
                              setEditablePrizes((prev) =>
                                prev.map((x, i) =>
                                  i === idx
                                    ? { ...x, probabilityPercent: Number(e.target.value) }
                                    : x
                                )
                              )
                            }
                            className="w-20 px-2 py-1.5 border border-slate-300 rounded-md tabular-nums"
                          />
                        </td>
                        <td className="py-2 px-2 text-center">
                          <input
                            aria-label={`Prize ${idx + 1} consolation flag`}
                            type="checkbox"
                            disabled={user.role !== 'OWNER'}
                            checked={p.isConsolation}
                            onChange={(e) =>
                              setEditablePrizes((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, isConsolation: e.target.checked } : x
                                )
                              )
                            }
                          />
                        </td>
                        {user.role === 'OWNER' && (
                          <td className="py-2 pl-2 text-right">
                            <button
                              type="button"
                              aria-label={`Remove slice ${idx + 1}`}
                              disabled={editablePrizes.length <= 2}
                              onClick={() => handleRemoveSlice(idx)}
                              className="p-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-30"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {user.role === 'OWNER' && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <div>
                    {!creatingNewGame && selectedGameId && (
                      confirmDeleteGame ? (
                        <div className="inline-flex items-center gap-2">
                          <span className="text-xs text-red-700 font-medium">
                            Remove this wheel?
                          </span>
                          <button
                            type="button"
                            onClick={handleDeleteSelectedGame}
                            className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteGame(false)}
                            className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteGame(true)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 text-xs font-medium"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete Wheel</span>
                        </button>
                      )
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {creatingNewGame && games.length > 0 && (
                      <button
                        type="button"
                        onClick={() => populateEditorFromGame(games[0])}
                        className="px-4 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700"
                      >
                        Cancel New Wheel
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={savingGame}
                      onClick={handleSaveGameConfig}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        {savingGame
                          ? 'Saving...'
                          : creatingNewGame
                          ? 'Create Custom Roleta Wheel'
                          : 'Save Customized Roleta'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {editingPermit && (
        <div role="dialog" aria-modal="true" aria-label="Edit Legal Permit" className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="rs-premium-card rs-iphone-card w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Edit Authorization Permit
              </h3>
              <button type="button" onClick={() => setEditingPermit(null)} className="p-1 rounded text-slate-500 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSavePermitEdit} className="space-y-3">
              <div>
                <label htmlFor="el-br" className="block text-xs font-medium text-slate-700 mb-1">Applies To Branch</label>
                <select id="el-br" value={editingPermit.branchId} onChange={(e) => setEditingPermit({ ...editingPermit, branchId: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                  <option value="">All Branches (Company-Wide)</option>
                  {branches.map((b) => (
                    <option key={b.id} value={String(b.id)}>{b.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="el-title" className="block text-xs font-medium text-slate-700 mb-1">Permit Title</label>
                <input id="el-title" required value={editingPermit.title} onChange={(e) => setEditingPermit({ ...editingPermit, title: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="el-auth" className="block text-xs font-medium text-slate-700 mb-1">Issuing Authority</label>
                  <input id="el-auth" required value={editingPermit.issuingAuthority} onChange={(e) => setEditingPermit({ ...editingPermit, issuingAuthority: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
                </div>
                <div>
                  <label htmlFor="el-ref" className="block text-xs font-medium text-slate-700 mb-1">Reference No.</label>
                  <input id="el-ref" required value={editingPermit.referenceNumber} onChange={(e) => setEditingPermit({ ...editingPermit, referenceNumber: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="el-from" className="block text-xs font-medium text-slate-700 mb-1">Valid From</label>
                  <input id="el-from" type="date" required value={editingPermit.validFrom} onChange={(e) => setEditingPermit({ ...editingPermit, validFrom: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
                </div>
                <div>
                  <label htmlFor="el-until" className="block text-xs font-medium text-slate-700 mb-1">Valid Until</label>
                  <input id="el-until" type="date" required value={editingPermit.validUntil} onChange={(e) => setEditingPermit({ ...editingPermit, validUntil: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
                </div>
              </div>
              <div>
                <label htmlFor="el-rules" className="block text-xs font-medium text-slate-700 mb-1">Approved Rules Summary</label>
                <textarea id="el-rules" rows={2} value={editingPermit.rulesSummary} onChange={(e) => setEditingPermit({ ...editingPermit, rulesSummary: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setEditingPermit(null)} className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700">Cancel</button>
                <button type="submit" className="px-4 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium">Save Permit</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
