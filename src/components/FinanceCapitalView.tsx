import React, { useEffect, useMemo, useState } from 'react';
import {
  Wallet,
  Calculator,
  Receipt,
  PiggyBank,
  AlertTriangle,
  Pencil,
  Trash2,
  X,
  CheckCircle2,
  Coins,
  RefreshCw,
  Download,
  Zap,
  Search,
  ArrowRight,
  BarChart3,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest, downloadAuthorizedFile, formatPeso } from '../lib/api.ts';
import { useLanguage } from '../lib/i18n.tsx';
import { useLiveSync } from '../lib/liveSync.ts';
import { calculateExpectedPrizeCost } from '../shared/businessLogic.ts';
import {
  calculateSuggestedHandover,
  CAPITAL_TYPE_OPTIONS,
  computeRevenueBreakdownPercents,
  defaultDirectionForCapitalType,
  EXPENSE_ALLOCATION_SCOPES,
  EXPENSE_CATEGORY_OPTIONS,
  EXPENSE_CLASSIFICATIONS,
  EXPENSE_RECURRENCE_OPTIONS,
  formatCapitalTypeLabel,
  formatPaymentSourceLabel,
  generateAutoReference,
  roundMoney,
} from '../shared/financeHelpers.ts';
import type {
  AuthUser,
  BranchRecord,
  CapitalMovementRecord,
  CashSessionRecord,
  ExpenseAllocationScope,
  ExpenseRecurrenceInterval,
  ExpenseRecord,
  ExpenseType,
  GameConfigRecord,
} from '../shared/types.ts';
import { PesoCashCounter } from './PesoCashCounter.tsx';
import { FinancialLedgerPanel } from './FinancialLedgerPanel.tsx';
import { ProfitLossMonitor } from './ProfitLossMonitor.tsx';
import { CapitalProtectionPanel } from './CapitalProtectionPanel.tsx';

interface FinanceSummary {
  totalRevenue: number;
  totalRefunds: number;
  completedPlays: number;
  totalPrizeCost: number;
  majorPrizeCost?: number;
  consolationPrizeCost?: number;
  releasedPrizeCost?: number;
  pendingPrizeCost?: number;
  totalExpenses: number;
  grossProfit: number;
  netProfit: number;
  cashRevenue: number;
  gcashRevenue?: number;
  gcashExpenses?: number;
  gcashBalance: number;
  otherElectronicBalance: number;
  availableBranchCash: number;
  inventoryValue: number;
  branchInventoryValue: number;
  warehouseInventoryValue: number;
  outstandingObligationsCount: number;
  outstandingObligationsCost: number;
  capitalInflows: number;
  capitalOutflows: number;
  netCapitalBalance: number;
  capitalContributions?: number;
  ownerWithdrawals?: number;
  inventoryPurchases?: number;
  ownersEquity?: number;
  branchTransfersIn?: number;
  branchTransfersOut?: number;
}

interface BranchDrawerSuggestion {
  branchId: number;
  branchName: string;
  branchCode: string;
  branchStatus: string;
  hasOpenSession: boolean;
  openSessionId: number | null;
  lastClosedCash: number | null;
  lastClosedAt: string | null;
  suggestedOpeningCash: number;
}

type DateRangePreset = 'today' | '7d' | '30d' | 'all';

interface FinanceCapitalViewProps {
  user: AuthUser;
  branches: BranchRecord[];
  selectedBranchId: number | null;
  onRefreshGlobal: () => void;
}

const DATE_RANGE_OPTIONS: ReadonlyArray<{
  id: DateRangePreset;
  labelKey: 'common.today' | 'common.7d' | 'common.30d' | 'common.allTime';
}> = [
  { id: 'today', labelKey: 'common.today' },
  { id: '7d', labelKey: 'common.7d' },
  { id: '30d', labelKey: 'common.30d' },
  { id: 'all', labelKey: 'common.allTime' },
];

const QUICK_OPENING_FLOATS = [0, 500, 1000, 2000];
const QUICK_EXPENSE_AMOUNTS = [50, 100, 200, 500, 1000];
const QUICK_HANDOVER_AMOUNTS = [100, 500, 1000];

export function FinanceCapitalView({
  user,
  branches,
  selectedBranchId,
  onRefreshGlobal,
}: FinanceCapitalViewProps) {
  const { t } = useLanguage();
  const [tab, setTab] = useState<
    'overview' | 'pnl' | 'protection' | 'cash' | 'expenses' | 'simulator' | 'capital'
  >(user.role === 'CASHIER' ? 'cash' : 'overview');
  const [dateRange, setDateRange] = useState<DateRangePreset>('all');
  const [summary, setSummary] = useState<FinanceSummary | null>(null);
  const [cashSessions, setCashSessions] = useState<CashSessionRecord[]>([]);
  const [suggestions, setSuggestions] = useState<BranchDrawerSuggestion[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [capitalMovements, setCapitalMovements] = useState<CapitalMovementRecord[]>([]);
  const [games, setGames] = useState<GameConfigRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [autoOpeningAll, setAutoOpeningAll] = useState(false);

  // Cash Session Controls (per-session state avoids shared input confusion)
  const [openBranchId, setOpenBranchId] = useState<number>(
    selectedBranchId ?? branches[0]?.id ?? 1
  );
  const [openingCash, setOpeningCash] = useState<number>(500);
  const [openingCashTouched, setOpeningCashTouched] = useState(false);
  const [sessionFilter, setSessionFilter] = useState<'all' | 'OPEN' | 'CLOSED'>('all');
  const [handoverAmounts, setHandoverAmounts] = useState<Record<number, string>>({});
  const [handoverNotes, setHandoverNotes] = useState<Record<number, string>>({});
  const [closeActualCash, setCloseActualCash] = useState<Record<number, string>>({});
  const [closeReason, setCloseReason] = useState<Record<number, string>>({});
  const [openCounterIds, setOpenCounterIds] = useState<Record<number, boolean>>({});

  // Expense Form
  const [expBranchId, setExpBranchId] = useState<number>(
    selectedBranchId ?? branches[0]?.id ?? 1
  );
  const [expCategory, setExpCategory] = useState<string>(EXPENSE_CATEGORY_OPTIONS[0]);
  const [expType, setExpType] = useState<ExpenseType>('VARIABLE');
  const [expScope, setExpScope] = useState<ExpenseAllocationScope>('BRANCH');
  const [expRecurrence, setExpRecurrence] = useState<ExpenseRecurrenceInterval>('NONE');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState<number>(100);
  const [expSource, setExpSource] = useState<'CASH_DRAWER' | 'GCASH' | 'OWNER_DIRECT'>(
    'CASH_DRAWER'
  );
  const [expRef, setExpRef] = useState(() => generateAutoReference('EXP'));
  const [expSearch, setExpSearch] = useState('');

  // Capital Form (Owner)
  const [capType, setCapType] = useState<CapitalMovementRecord['movementType']>('OWNER_INVESTMENT');
  const [capDirection, setCapDirection] = useState<'INFLOW' | 'OUTFLOW'>('INFLOW');
  const [capAmount, setCapAmount] = useState<number>(5000);
  const [capRef, setCapRef] = useState(() => generateAutoReference('CAP'));
  const [capNotes, setCapNotes] = useState('');

  // Edit / Delete CRUD State
  const [editingExpense, setEditingExpense] = useState<{
    id: number;
    branchId: number;
    category: string;
    expenseType: ExpenseType;
    allocationScope: ExpenseAllocationScope;
    recurrenceInterval: ExpenseRecurrenceInterval;
    description: string;
    amount: number;
    paymentSource: 'CASH_DRAWER' | 'GCASH' | 'OWNER_DIRECT';
    referenceNo: string;
  } | null>(null);
  const [confirmDeleteExpenseId, setConfirmDeleteExpenseId] = useState<number | null>(null);

  const [editingCapital, setEditingCapital] = useState<{
    id: number;
    branchId: number | null;
    movementType: CapitalMovementRecord['movementType'];
    direction: 'INFLOW' | 'OUTFLOW';
    amount: number;
    referenceNo: string;
    notes: string;
  } | null>(null);
  const [confirmDeleteCapitalId, setConfirmDeleteCapitalId] = useState<number | null>(null);

  // Simulator State
  const [simGameId, setSimGameId] = useState<number | ''>('');
  const [simPlayPrice, setSimPlayPrice] = useState<number>(1);
  const [simDailyOpEx, setSimDailyOpEx] = useState<number>(150);
  const [simPrizes, setSimPrizes] = useState([
    { name: 'Candy Consolation', probabilityPercent: 76, unitCost: 0.35 },
    { name: 'Sticker Pack', probabilityPercent: 15, unitCost: 1.0 },
    { name: 'Mini Toy Car', probabilityPercent: 7, unitCost: 3.0 },
    { name: 'Plush Keychain', probabilityPercent: 2, unitCost: 12.0 },
  ]);

  // Keep selected branch selectors in sync with global filter / available branches
  useEffect(() => {
    if (branches.length === 0) return;
    if (selectedBranchId && branches.some((b) => b.id === selectedBranchId)) {
      setOpenBranchId(selectedBranchId);
      setExpBranchId(selectedBranchId);
      setOpeningCashTouched(false);
      return;
    }
    if (!branches.some((b) => b.id === openBranchId)) {
      setOpenBranchId(branches[0].id);
      setOpeningCashTouched(false);
    }
    if (!branches.some((b) => b.id === expBranchId)) {
      setExpBranchId(branches[0].id);
    }
  }, [branches, selectedBranchId]);

  // Auto-fill opening cash from selected branch's last closed drawer balance
  const activeSuggestion = useMemo(
    () => suggestions.find((s) => s.branchId === openBranchId) ?? null,
    [suggestions, openBranchId]
  );

  useEffect(() => {
    if (activeSuggestion && !openingCashTouched) {
      setOpeningCash(activeSuggestion.suggestedOpeningCash);
    }
  }, [activeSuggestion, openingCashTouched]);

  useLiveSync(['finance', 'play', 'inventory', 'games', 'system'], () => {
    void loadFinance();
  });

  async function loadFinance() {
    setError(null);
    try {
      const sumParams = new URLSearchParams();
      if (selectedBranchId) sumParams.set('branchId', String(selectedBranchId));
      if (dateRange !== 'all') sumParams.set('range', dateRange);
      const sumQs = sumParams.toString() ? `?${sumParams.toString()}` : '';
      const branchQs = selectedBranchId ? `?branchId=${selectedBranchId}` : '';

      const [sumRes, csRes, sugRes, expRes, gameRes, capRes] = await Promise.all([
        apiRequest<{ summary: FinanceSummary }>(`/api/finance/summary${sumQs}`),
        apiRequest<{ cashSessions: CashSessionRecord[] }>('/api/finance/cash-sessions'),
        apiRequest<{ suggestions: BranchDrawerSuggestion[] }>('/api/finance/cash-sessions/suggestions'),
        apiRequest<{ expenses: ExpenseRecord[] }>('/api/finance/expenses'),
        apiRequest<{ games: GameConfigRecord[] }>(`/api/games${branchQs}`),
        user.role === 'OWNER'
          ? apiRequest<{ movements: CapitalMovementRecord[] }>('/api/finance/capital')
          : Promise.resolve({ movements: [] }),
      ]);
      setSummary(sumRes.summary);
      setCashSessions(csRes.cashSessions);
      setSuggestions(sugRes.suggestions);
      setExpenses(expRes.expenses);
      setGames(gameRes.games);
      setCapitalMovements(capRes.movements);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load financial data.');
    }
  }

  useEffect(() => {
    void loadFinance();
  }, [selectedBranchId, dateRange]);

  useEffect(() => {
    if (simGameId !== '') {
      const g = games.find((x) => x.id === Number(simGameId));
      if (g) {
        setSimPlayPrice(g.playPrice);
        setSimPrizes(
          g.prizes
            .filter((p) => p.isActive)
            .map((p) => ({
              name: p.name,
              probabilityPercent: p.probabilityPercent,
              unitCost: p.unitCost,
            }))
        );
      }
    }
  }, [simGameId, games]);

  const simResult = useMemo(
    () => calculateExpectedPrizeCost(simPrizes, simPlayPrice, simDailyOpEx),
    [simPrizes, simPlayPrice, simDailyOpEx]
  );

  const unopenedActiveBranches = useMemo(
    () => suggestions.filter((s) => s.branchStatus === 'ACTIVE' && !s.hasOpenSession),
    [suggestions]
  );

  const filteredCashSessions = useMemo(() => {
    return cashSessions.filter((cs) => {
      if (selectedBranchId && cs.branchId !== selectedBranchId) return false;
      if (sessionFilter !== 'all' && cs.status !== sessionFilter) return false;
      return true;
    });
  }, [cashSessions, selectedBranchId, sessionFilter]);

  const openSessionCount = useMemo(
    () => cashSessions.filter((cs) => cs.status === 'OPEN' && (!selectedBranchId || cs.branchId === selectedBranchId)).length,
    [cashSessions, selectedBranchId]
  );

  const filteredExpenses = useMemo(() => {
    const q = expSearch.trim().toLowerCase();
    return expenses.filter((e) => {
      if (selectedBranchId && e.branchId !== selectedBranchId) return false;
      if (!q) return true;
      return (
        e.description.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q) ||
        e.branchName.toLowerCase().includes(q) ||
        (e.referenceNo || '').toLowerCase().includes(q)
      );
    });
  }, [expenses, selectedBranchId, expSearch]);

  const filteredExpensesTotal = useMemo(
    () => roundMoney(filteredExpenses.reduce((sum, e) => sum + e.amount, 0)),
    [filteredExpenses]
  );

  const capitalTotals = useMemo(() => {
    let inflows = 0;
    let outflows = 0;
    for (const m of capitalMovements) {
      if (m.direction === 'INFLOW') inflows += m.amount;
      else outflows += m.amount;
    }
    return {
      inflows: roundMoney(inflows),
      outflows: roundMoney(outflows),
      net: roundMoney(inflows - outflows),
    };
  }, [capitalMovements]);

  const breakdown = useMemo(
    () =>
      summary
        ? computeRevenueBreakdownPercents(
            summary.totalRevenue,
            summary.totalPrizeCost,
            summary.totalExpenses
          )
        : null,
    [summary]
  );

  async function handleAutoOpenAllDrawers() {
    setError(null);
    setFeedback(null);
    setAutoOpeningAll(true);
    try {
      const res = await apiRequest<{ ok: boolean; openedCount: number; message: string }>(
        '/api/finance/cash-sessions/auto-open-all',
        {
          method: 'POST',
          body: { defaultOpeningCash: 500 },
        }
      );
      setFeedback(res.message);
      await loadFinance();
      onRefreshGlobal();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to auto-open cash drawers.');
    } finally {
      setAutoOpeningAll(false);
    }
  }

  async function handleOpenCashSession(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/finance/cash-sessions/open', {
        method: 'POST',
        body: { branchId: openBranchId, openingCash },
      });
      setFeedback(`Cash drawer opened with ${formatPeso(openingCash)}.`);
      setOpeningCashTouched(false);
      await loadFinance();
      onRefreshGlobal();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open cash session.');
    }
  }

  async function handleHandover(sessionId: number) {
    setError(null);
    setFeedback(null);
    const rawAmt = handoverAmounts[sessionId];
    const amount = Number(rawAmt);
    if (!rawAmt || !Number.isFinite(amount) || amount <= 0) {
      setError('Enter a cash handover amount greater than ₱0.');
      return;
    }
    try {
      await apiRequest(`/api/finance/cash-sessions/${sessionId}/handover`, {
        method: 'POST',
        body: {
          amount,
          notes: (handoverNotes[sessionId] || '').trim() || 'Shift cash handover to safe',
        },
      });
      setHandoverAmounts((prev) => ({ ...prev, [sessionId]: '' }));
      setHandoverNotes((prev) => ({ ...prev, [sessionId]: '' }));
      setFeedback(`Recorded handover of ${formatPeso(amount)}. Expected drawer balance updated automatically.`);
      await loadFinance();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record cash handover.');
    }
  }

  async function handleCloseCashSession(cs: CashSessionRecord) {
    setError(null);
    setFeedback(null);
    const actualRaw = closeActualCash[cs.id];
    if (actualRaw === undefined || actualRaw.trim() === '') {
      setError('Enter the counted cash, tap "Match Expected", or use the Bill & Coin Counter.');
      return;
    }
    const actualNum = Number(actualRaw);
    const diff = roundMoney(actualNum - cs.expectedClosingCash);
    const reason = (closeReason[cs.id] ?? '').trim();
    if (Math.abs(diff) >= 0.01 && reason.length < 4) {
      setError(
        `Counted cash differs by ${formatPeso(diff)}. Please add a brief explanation before closing.`
      );
      return;
    }
    try {
      const res = await apiRequest<{
        reconciliation: { hasDiscrepancy: boolean; discrepancyAmount: number };
      }>(`/api/finance/cash-sessions/${cs.id}/close`, {
        method: 'POST',
        body: {
          actualClosingCash: actualNum,
          discrepancyReason: reason,
        },
      });
      setOpenCounterIds((prev) => ({ ...prev, [cs.id]: false }));
      setFeedback(
        res.reconciliation.hasDiscrepancy
          ? `Drawer closed with a difference of ${formatPeso(res.reconciliation.discrepancyAmount)} (Super Admin alerted).`
          : `Drawer for ${cs.branchName} closed and balanced cleanly!`
      );
      await loadFinance();
      onRefreshGlobal();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to close cash session.');
    }
  }

  async function handleRecordExpense(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/finance/expenses', {
        method: 'POST',
        body: {
          branchId: expBranchId,
          category: expCategory,
          expenseType: expType,
          allocationScope: expScope,
          recurrenceInterval: expType === 'RECURRING' ? expRecurrence : 'NONE',
          description: expDesc.trim(),
          amount: expAmount,
          paymentSource: expSource,
          referenceNo: expRef.trim() || generateAutoReference('EXP'),
        },
      });
      setExpDesc('');
      setExpRef(generateAutoReference('EXP'));
      setFeedback(
        expSource === 'CASH_DRAWER'
          ? `Saved ${formatPeso(expAmount)} ${expType.toLowerCase()} expense. Open branch cash drawer updated automatically.`
          : `Saved ${formatPeso(expAmount)} ${expType.toLowerCase()} expense (${formatPaymentSourceLabel(expSource)}).`
      );
      await loadFinance();
      onRefreshGlobal();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record expense.');
    }
  }

  async function handleSaveExpenseEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingExpense) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/finance/expenses/${editingExpense.id}`, {
        method: 'PATCH',
        body: {
          branchId: editingExpense.branchId,
          category: editingExpense.category,
          expenseType: editingExpense.expenseType,
          allocationScope: editingExpense.allocationScope,
          recurrenceInterval:
            editingExpense.expenseType === 'RECURRING' ? editingExpense.recurrenceInterval : 'NONE',
          description: editingExpense.description,
          amount: editingExpense.amount,
          paymentSource: editingExpense.paymentSource,
          referenceNo: editingExpense.referenceNo,
        },
      });
      setEditingExpense(null);
      setFeedback('Expense updated.');
      onRefreshGlobal();
      await loadFinance();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update expense.');
    }
  }

  async function handleDeleteExpense(id: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/finance/expenses/${id}`, { method: 'DELETE' });
      setConfirmDeleteExpenseId(null);
      setFeedback('Expense deleted.');
      onRefreshGlobal();
      await loadFinance();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete expense.');
    }
  }

  function handleCapitalTypeChange(nextType: CapitalMovementRecord['movementType']) {
    setCapType(nextType);
    setCapDirection(defaultDirectionForCapitalType(nextType));
  }

  async function handleRecordCapital(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ id: number; referenceNo?: string }>('/api/finance/capital', {
        method: 'POST',
        body: {
          movementType: capType,
          direction: capDirection,
          amount: capAmount,
          referenceNo: capRef.trim(),
          notes: capNotes.trim(),
        },
      });
      setCapRef(generateAutoReference('CAP'));
      setCapNotes('');
      setFeedback(
        `Capital movement recorded (${res.referenceNo || 'auto-ref'}). Kept strictly separate from store sales.`
      );
      await loadFinance();
      onRefreshGlobal();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record capital movement.');
    }
  }

  async function handleSaveCapitalEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingCapital) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/finance/capital/${editingCapital.id}`, {
        method: 'PATCH',
        body: {
          branchId: editingCapital.branchId,
          movementType: editingCapital.movementType,
          direction: editingCapital.direction,
          amount: editingCapital.amount,
          referenceNo: editingCapital.referenceNo,
          notes: editingCapital.notes,
        },
      });
      setEditingCapital(null);
      setFeedback('Capital movement updated.');
      onRefreshGlobal();
      await loadFinance();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update capital movement.');
    }
  }

  async function handleDeleteCapital(id: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/finance/capital/${id}`, { method: 'DELETE' });
      setConfirmDeleteCapitalId(null);
      setFeedback('Capital movement deleted.');
      onRefreshGlobal();
      await loadFinance();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete capital movement.');
    }
  }

  async function handleExportFinancialCsv() {
    setError(null);
    try {
      const dateStr = new Date().toISOString().slice(0, 10);
      await downloadAuthorizedFile(
        `/api/reports/export.csv?type=finance${selectedBranchId ? `&branchId=${selectedBranchId}` : ''}`,
        `roletang_swerte_financials_${dateStr}.csv`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export CSV report.');
    }
  }

  const tabs = [
    ...(user.role !== 'CASHIER'
      ? [
          { id: 'overview', label: t('fin.tabOverview'), icon: Wallet },
          { id: 'pnl', label: 'P&L Monitor', icon: BarChart3 },
          { id: 'protection', label: 'Capital Protection', icon: ShieldCheck },
        ]
      : []),
    { id: 'cash', label: t('fin.tabCash'), icon: Coins },
    ...(user.role !== 'CASHIER'
      ? [
          { id: 'expenses', label: t('fin.tabExpenses'), icon: Receipt },
          { id: 'simulator', label: t('fin.tabSimulator'), icon: Calculator },
        ]
      : []),
    ...(user.role === 'OWNER'
      ? [{ id: 'capital', label: t('fin.tabCapital'), icon: PiggyBank }]
      : []),
  ];

  const totalLiquidFunds = summary
    ? roundMoney(summary.availableBranchCash + summary.gcashBalance + summary.otherElectronicBalance)
    : 0;

  return (
    <div className="space-y-6">
      {/* Header + Segmented Navigation */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            {t('fin.title')}
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            {t('fin.subtitle')}
          </p>
        </div>

        <div
          className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
          role="tablist"
          aria-label="Financial sections"
        >
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id as typeof tab)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" aria-label="Dismiss error" onClick={() => setError(null)} className="text-red-600 hover:text-red-800 p-0.5">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {feedback && (
        <div role="status" className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm flex items-center justify-between gap-2">
          <span>{feedback}</span>
          <button type="button" aria-label="Dismiss message" onClick={() => setFeedback(null)} className="text-emerald-700 hover:text-emerald-900 p-0.5">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* TAB 1: OVERVIEW */}
      {tab === 'overview' && summary && (
        <div className="space-y-6">
          {/* Date Range + Quick Export */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {DATE_RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDateRange(opt.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    dateRange === opt.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t(opt.labelKey)}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {unopenedActiveBranches.length > 0 && (
                <button
                  type="button"
                  disabled={autoOpeningAll}
                  onClick={handleAutoOpenAllDrawers}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium disabled:opacity-50"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>
                    {autoOpeningAll
                      ? 'Opening...'
                      : `Auto-Open ${unopenedActiveBranches.length} Drawer${unopenedActiveBranches.length === 1 ? '' : 's'}`}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={handleExportFinancialCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t('common.exportCsv')}</span>
              </button>
            </div>
          </div>

          {/* 4 Plain-Language KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">{t('fin.kpiNetProfit')}</div>
              <div
                className={`font-mono tabular-nums text-2xl font-bold mt-1.5 ${
                  summary.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {formatPeso(summary.netProfit)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {t('fin.kpiNetProfitHint')}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">{t('fin.kpiMoneyIn')}</div>
              <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 mt-1.5">
                {formatPeso(summary.totalRevenue)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {summary.completedPlays.toLocaleString()} {t('fin.kpiPlays')}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">{t('fin.kpiCashGcash')}</div>
              <div className="font-mono tabular-nums text-2xl font-bold text-teal-700 mt-1.5">
                {formatPeso(totalLiquidFunds)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {formatPeso(summary.availableBranchCash)} · GCash {formatPeso(summary.gcashBalance)}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">{t('fin.kpiStock')}</div>
              <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 mt-1.5">
                {formatPeso(summary.inventoryValue)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {t('fin.kpiStockHint')}
              </div>
            </div>
          </div>

          {/* Visual Revenue Breakdown Bar */}
          {breakdown && summary.totalRevenue > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  {t('fin.pesoTitle')}
                </h2>
                <div className="text-xs text-slate-500">
                  {breakdown.isLoss
                    ? t('fin.pesoLoss')
                    : `${breakdown.netProfitPct.toFixed(1)}% ${t('fin.pesoKept')}`}
                </div>
              </div>
              <svg
                viewBox="0 0 100 6"
                preserveAspectRatio="none"
                className="w-full h-3 rounded-md overflow-hidden bg-slate-100"
                role="img"
                aria-label={`Prize cost ${breakdown.prizeCostPct} percent, operating expenses ${breakdown.expensesPct} percent, net profit ${breakdown.netProfitPct} percent`}
              >
                <rect x={0} y={0} width={breakdown.prizeCostPct} height={6} className="fill-amber-500" />
                <rect
                  x={breakdown.prizeCostPct}
                  y={0}
                  width={breakdown.expensesPct}
                  height={6}
                  className="fill-rose-500"
                />
                {breakdown.netProfitPct > 0 && (
                  <rect
                    x={breakdown.prizeCostPct + breakdown.expensesPct}
                    y={0}
                    width={breakdown.netProfitPct}
                    height={6}
                    className="fill-emerald-600"
                  />
                )}
              </svg>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" aria-hidden="true" />
                  {t('fin.prizeCost')}: <strong className="font-mono tabular-nums text-slate-900">{formatPeso(summary.totalPrizeCost)}</strong> ({breakdown.prizeCostPct.toFixed(1)}%)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block" aria-hidden="true" />
                  {t('fin.expenses')}: <strong className="font-mono tabular-nums text-slate-900">{formatPeso(summary.totalExpenses)}</strong> ({breakdown.expensesPct.toFixed(1)}%)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600 inline-block" aria-hidden="true" />
                  {t('fin.netProfit')}: <strong className={`font-mono tabular-nums ${summary.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>{formatPeso(summary.netProfit)}</strong> ({breakdown.netProfitPct.toFixed(1)}%)
                </span>
              </div>
            </div>
          )}

          {/* Detailed 3-Column Statements */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-semibold text-slate-900">{t('fin.pnlTitle')}</div>
              <div className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-600">{t('fin.completedSales')}</span>
                  <span className="font-mono tabular-nums font-medium">{formatPeso(summary.totalRevenue)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">{t('fin.prizesGiven')}</span>
                  <span className="font-mono tabular-nums text-red-700">-{formatPeso(summary.totalPrizeCost)}</span>
                </div>
                {(summary.releasedPrizeCost !== undefined || summary.pendingPrizeCost !== undefined) &&
                  summary.totalPrizeCost > 0 && (
                    <div className="pl-3 space-y-1 text-xs text-slate-500">
                      <div className="flex justify-between">
                        <span>Released (redeemed)</span>
                        <span className="font-mono tabular-nums">{formatPeso(summary.releasedPrizeCost ?? 0)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span>Pending claim</span>
                        <span className="font-mono tabular-nums text-amber-700">{formatPeso(summary.pendingPrizeCost ?? 0)}</span>
                      </div>
                    </div>
                  )}
                <div className="flex justify-between pt-1.5 border-t border-slate-100">
                  <span className="font-medium text-slate-800">{t('fin.grossProfit')}</span>
                  <span className="font-mono tabular-nums font-semibold">{formatPeso(summary.grossProfit)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">{t('fin.storeExpenses')}</span>
                  <span className="font-mono tabular-nums text-red-700">-{formatPeso(summary.totalExpenses)}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-slate-200 text-base">
                  <span className="font-semibold text-slate-900">{t('fin.netProfit')}</span>
                  <span
                    className={`font-mono tabular-nums font-bold ${
                      summary.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {formatPeso(summary.netProfit)}
                  </span>
                </div>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-semibold text-slate-900">{t('fin.balancesTitle')}</div>
              <div className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-600">{t('fin.openDrawers')}</span>
                  <span className="font-mono tabular-nums font-semibold">
                    {formatPeso(summary.availableBranchCash)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">{t('fin.gcashCollections')}</span>
                  <span className="font-mono tabular-nums font-medium">{formatPeso(summary.gcashBalance)}</span>
                </div>
                {(summary.gcashExpenses ?? 0) > 0 && (
                  <div className="flex justify-between pl-3 text-xs text-slate-500">
                    <span>Less GCash expenses</span>
                    <span className="font-mono tabular-nums text-red-700">-{formatPeso(summary.gcashExpenses ?? 0)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-slate-600">{t('fin.otherDigital')}</span>
                  <span className="font-mono tabular-nums font-medium">
                    {formatPeso(summary.otherElectronicBalance)}
                  </span>
                </div>
                <div className="flex justify-between pt-2 border-t border-slate-200">
                  <span className="text-slate-600">{t('fin.refundsIssued')}</span>
                  <span className="font-mono tabular-nums text-amber-700">{formatPeso(summary.totalRefunds)}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTab('cash')}
                className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800"
              >
                <span>{t('fin.tabCash')} ({openSessionCount})</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-semibold text-slate-900">{t('fin.stockCapitalTitle')}</div>
              <div className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-600">{t('fin.branchStock')}</span>
                  <span className="font-mono tabular-nums font-medium">
                    {formatPeso(summary.branchInventoryValue)}
                  </span>
                </div>
                {user.role === 'OWNER' && (
                  <div className="flex justify-between">
                    <span className="text-slate-600">{t('fin.warehouseStock')}</span>
                    <span className="font-mono tabular-nums font-medium">
                      {formatPeso(summary.warehouseInventoryValue)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between pt-1.5 border-t border-slate-100">
                  <span className="font-medium text-slate-800">{t('fin.unclaimedPrizes')}</span>
                  <span className="font-mono tabular-nums text-amber-700 font-semibold">
                    {summary.outstandingObligationsCount} ({formatPeso(summary.outstandingObligationsCost)})
                  </span>
                </div>
                {user.role === 'OWNER' && (
                  <>
                    <div className="flex justify-between pt-2 border-t border-slate-200">
                      <span className="font-medium text-slate-900">{t('fin.netCapital')}</span>
                      <span className="font-mono tabular-nums font-bold text-slate-900">
                        {formatPeso(summary.netCapitalBalance)}
                      </span>
                    </div>
                    {summary.ownersEquity !== undefined && (
                      <div className="flex justify-between text-xs">
                        <span className="text-slate-600">Owner&apos;s Equity (separate from cash &amp; profit)</span>
                        <span className="font-mono tabular-nums font-semibold text-teal-800">
                          {formatPeso(summary.ownersEquity)}
                        </span>
                      </div>
                    )}
                  </>
                )}
                {((summary.branchTransfersIn ?? 0) > 0 || (summary.branchTransfersOut ?? 0) > 0) && (
                  <div className="pt-1.5 border-t border-slate-100 text-xs text-slate-500 space-y-0.5">
                    <div className="font-medium text-slate-700">Branch Transfers (Non-Revenue)</div>
                    <div className="flex justify-between">
                      <span>In / Out</span>
                      <span className="font-mono tabular-nums">
                        +{formatPeso(summary.branchTransfersIn ?? 0)} / -{formatPeso(summary.branchTransfersOut ?? 0)}
                      </span>
                    </div>
                  </div>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-3">
                {t('fin.kpiStockHint')}
              </p>
            </div>
          </div>

          {/* Live Branch Drawer Automation Status */}
          {suggestions.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    {t('fin.drawerStatusTitle')}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {t('fin.drawerStatusHint')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('cash')}
                  className="text-xs font-medium text-teal-700 hover:text-teal-800"
                >
                  Manage drawers
                </button>
              </div>
              <div className="divide-y divide-slate-100">
                {suggestions.map((s) => (
                  <div key={s.branchId} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm">
                    <div>
                      <span className="font-medium text-slate-900">{s.branchName}</span>
                      <span className="text-xs text-slate-500 ml-2">
                        {s.branchCode}
                        {s.lastClosedCash !== null ? ` · Last close: ${formatPeso(s.lastClosedCash)}` : ''}
                      </span>
                    </div>
                    <span
                      className={`text-xs font-semibold ${
                        s.hasOpenSession ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {s.hasOpenSession ? `Open (Session #${s.openSessionId})` : 'Not opened yet'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 1B: AUTOMATED P&L MONITOR */}
      {tab === 'pnl' && user.role !== 'CASHIER' && (
        <ProfitLossMonitor selectedBranchId={selectedBranchId} onError={setError} />
      )}

      {/* TAB 2: CASH DRAWERS & CLOSING */}
      {tab === 'cash' && (
        <div className="space-y-4">
          {user.role !== 'CASHIER' && unopenedActiveBranches.length > 0 && (
            <div className="bg-teal-50/70 border border-teal-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm text-teal-950">
                <strong>{unopenedActiveBranches.length} active store{unopenedActiveBranches.length === 1 ? '' : 's'}</strong>{' '}
                {unopenedActiveBranches.length === 1 ? 'does' : 'do'} not have an open cash drawer yet.
                <span className="text-xs text-teal-800 block mt-0.5">
                  Each drawer carries forward its last closed balance automatically (or ₱500 if first shift).
                </span>
              </div>
              <button
                type="button"
                disabled={autoOpeningAll}
                onClick={handleAutoOpenAllDrawers}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold shrink-0 disabled:opacity-50"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>{autoOpeningAll ? 'Opening...' : t('fin.autoOpenAll')}</span>
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Open Drawer Form */}
            <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 h-fit space-y-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  {t('fin.openDrawer')}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {t('fin.drawerStatusHint')}
                </p>
              </div>
              <form onSubmit={handleOpenCashSession} className="space-y-3">
                <div>
                  <label htmlFor="cs-branch" className="block text-xs font-medium text-slate-700 mb-1">
                    Store / Branch
                  </label>
                  <select
                    id="cs-branch"
                    value={openBranchId}
                    onChange={(e) => {
                      setOpenBranchId(Number(e.target.value));
                      setOpeningCashTouched(false);
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  {activeSuggestion?.hasOpenSession && (
                    <p className="text-xs text-emerald-700 mt-1">
                      Already open (Session #{activeSuggestion.openSessionId}).
                    </p>
                  )}
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="cs-open-amt" className="text-xs font-medium text-slate-700">
                      {t('fin.startingFloat')}
                    </label>
                    {activeSuggestion && activeSuggestion.lastClosedCash !== null && (
                      <button
                        type="button"
                        onClick={() => {
                          setOpeningCash(activeSuggestion.lastClosedCash!);
                          setOpeningCashTouched(true);
                        }}
                        className="text-[11px] font-medium text-teal-700 hover:underline"
                      >
                        Use last close ({formatPeso(activeSuggestion.lastClosedCash)})
                      </button>
                    )}
                  </div>
                  <input
                    id="cs-open-amt"
                    type="number"
                    step="0.01"
                    min={0}
                    required
                    value={openingCash}
                    onChange={(e) => {
                      setOpeningCash(Number(e.target.value));
                      setOpeningCashTouched(true);
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums"
                  />
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {QUICK_OPENING_FLOATS.map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          setOpeningCash(amt);
                          setOpeningCashTouched(true);
                        }}
                        className="px-2.5 py-1 rounded-md border border-slate-200 hover:bg-slate-50 text-xs font-mono tabular-nums text-slate-700"
                      >
                        ₱{amt.toLocaleString()}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={activeSuggestion?.hasOpenSession || branches.length === 0}
                  className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {activeSuggestion?.hasOpenSession ? t('fin.openNow') : t('fin.openDrawer')}
                </button>
              </form>
            </section>

            {/* Sessions List */}
            <section className="lg:col-span-8 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold text-slate-900">
                  {t('fin.cashSessions')} ({filteredCashSessions.length})
                </div>
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(['all', 'OPEN', 'CLOSED'] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      onClick={() => setSessionFilter(status)}
                      className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                        sessionFilter === status
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {status === 'all' ? t('common.allTime') : status === 'OPEN' ? t('fin.openNow') : t('fin.closed')}
                    </button>
                  ))}
                </div>
              </div>

              {filteredCashSessions.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500 text-center">
                  No cash sessions match this filter. Open a drawer on the left or click Auto-Open above.
                </div>
              ) : (
                filteredCashSessions.map((cs) => {
                  const excessCash = calculateSuggestedHandover(
                    cs.expectedClosingCash,
                    cs.openingCash
                  );
                  const rawCounted = closeActualCash[cs.id] ?? '';
                  const hasCounted = rawCounted.trim() !== '' && Number.isFinite(Number(rawCounted));
                  const liveDiff = hasCounted
                    ? roundMoney(Number(rawCounted) - cs.expectedClosingCash)
                    : null;
                  const isMismatch = liveDiff !== null && Math.abs(liveDiff) >= 0.01;
                  const showCounter = Boolean(openCounterIds[cs.id]);

                  return (
                    <div key={cs.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                        <div>
                          <div className="font-display font-semibold text-slate-900">
                            {cs.branchName} · Session #{cs.id}
                          </div>
                          <div className="text-xs text-slate-500">
                            Opened by {cs.openedByName} · {cs.openedAt.slice(0, 16).replace('T', ' ')}
                            {cs.closedAt ? ` · Closed ${cs.closedAt.slice(0, 16).replace('T', ' ')}` : ''}
                          </div>
                        </div>
                        <span
                          className={`text-xs font-semibold ${
                            cs.status === 'OPEN' ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                        >
                          {cs.status === 'OPEN' ? t('fin.openNow') : t('fin.closed')}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div>
                          <div className="text-slate-500">{t('fin.startingFloat')}</div>
                          <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 mt-0.5">
                            {formatPeso(cs.openingCash)}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">Cash / GCash</div>
                          <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 mt-0.5">
                            {formatPeso(cs.cashPaymentsTotal)}{' '}
                            <span className="text-slate-400 font-normal">/ {formatPeso(cs.gcashPaymentsTotal)}</span>
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">{t('fin.expenses')} / Drops</div>
                          <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 mt-0.5">
                            {formatPeso(cs.cashExpensesTotal)}{' '}
                            <span className="text-slate-400 font-normal">/ {formatPeso(cs.cashHandoversTotal)}</span>
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">{t('fin.expectedDrawer')}</div>
                          <div className="font-mono tabular-nums text-base font-bold text-teal-700 mt-0.5">
                            {formatPeso(cs.expectedClosingCash)}
                          </div>
                        </div>
                      </div>

                      {cs.status === 'OPEN' ? (
                        <div className="pt-3 border-t border-slate-100 space-y-4">
                          {/* Step 1: Mid-shift Cash Drop / Handover */}
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-medium text-slate-700">
                                {t('fin.handoverTitle')}
                              </span>
                              <div className="flex flex-wrap gap-1.5">
                                {QUICK_HANDOVER_AMOUNTS.map((amt) => (
                                  <button
                                    key={amt}
                                    type="button"
                                    onClick={() =>
                                      setHandoverAmounts((prev) => ({ ...prev, [cs.id]: String(amt) }))
                                    }
                                    className="px-2 py-0.5 rounded border border-slate-200 hover:bg-slate-50 text-[11px] font-mono text-slate-700"
                                  >
                                    ₱{amt.toLocaleString()}
                                  </button>
                                ))}
                                {excessCash > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setHandoverAmounts((prev) => ({
                                        ...prev,
                                        [cs.id]: String(excessCash),
                                      }));
                                      setHandoverNotes((prev) => ({
                                        ...prev,
                                        [cs.id]: prev[cs.id] || 'Remitted excess cash above float',
                                      }));
                                    }}
                                    className="px-2 py-0.5 rounded border border-teal-200 bg-teal-50 hover:bg-teal-100 text-[11px] font-medium text-teal-800"
                                  >
                                    All excess ({formatPeso(excessCash)})
                                  </button>
                                )}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-end gap-2">
                              <div>
                                <label htmlFor={`ho-amt-${cs.id}`} className="sr-only">
                                  Handover amount
                                </label>
                                <input
                                  id={`ho-amt-${cs.id}`}
                                  type="number"
                                  step="0.01"
                                  min={1}
                                  value={handoverAmounts[cs.id] ?? ''}
                                  onChange={(e) =>
                                    setHandoverAmounts((prev) => ({ ...prev, [cs.id]: e.target.value }))
                                  }
                                  placeholder="Amount ₱"
                                  className="w-28 px-2.5 py-2 border border-slate-300 rounded-lg text-xs font-mono tabular-nums"
                                />
                              </div>
                              <div className="flex-1 min-w-[160px]">
                                <label htmlFor={`ho-note-${cs.id}`} className="sr-only">
                                  Handover note
                                </label>
                                <input
                                  id={`ho-note-${cs.id}`}
                                  value={handoverNotes[cs.id] ?? ''}
                                  onChange={(e) =>
                                    setHandoverNotes((prev) => ({ ...prev, [cs.id]: e.target.value }))
                                  }
                                  placeholder="Note (e.g. Remitted to safe)"
                                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg text-xs"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => handleHandover(cs.id)}
                                className="px-3.5 py-2 rounded-lg border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-800"
                              >
                                {t('fin.recordHandover')}
                              </button>
                            </div>
                          </div>

                          {/* Step 2: Guided Close & Reconcile (Owner/Manager) */}
                          {user.role !== 'CASHIER' && (
                            <div className="pt-3 border-t border-slate-100 space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-slate-900">
                                  {t('fin.closeTitle')}
                                </span>
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setCloseActualCash((prev) => ({
                                        ...prev,
                                        [cs.id]: cs.expectedClosingCash.toFixed(2),
                                      }))
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-medium"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>{t('fin.matchExpected')} ({formatPeso(cs.expectedClosingCash)})</span>
                                  </button>
                                  <button
                                    type="button"
                                    aria-expanded={showCounter}
                                    onClick={() =>
                                      setOpenCounterIds((prev) => ({ ...prev, [cs.id]: !prev[cs.id] }))
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium"
                                  >
                                    <Coins className="w-3.5 h-3.5" />
                                    <span>{showCounter ? t('fin.hideCounter') : t('fin.countBills')}</span>
                                  </button>
                                </div>
                              </div>

                              {showCounter && (
                                <PesoCashCounter
                                  sessionId={cs.id}
                                  onApplyTotal={(total) =>
                                    setCloseActualCash((prev) => ({
                                      ...prev,
                                      [cs.id]: total.toFixed(2),
                                    }))
                                  }
                                />
                              )}

                              <div className="flex flex-wrap items-end gap-2">
                                <div>
                                  <label
                                    htmlFor={`cl-act-${cs.id}`}
                                    className="block text-[11px] font-medium text-slate-700 mb-1"
                                  >
                                    {t('fin.actualCounted')}
                                  </label>
                                  <input
                                    id={`cl-act-${cs.id}`}
                                    type="number"
                                    step="0.01"
                                    min={0}
                                    value={rawCounted}
                                    onChange={(e) =>
                                      setCloseActualCash((prev) => ({ ...prev, [cs.id]: e.target.value }))
                                    }
                                    placeholder={cs.expectedClosingCash.toFixed(2)}
                                    className="w-40 px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono tabular-nums"
                                  />
                                </div>
                                <div className="flex-1 min-w-[180px]">
                                  <label
                                    htmlFor={`cl-rsn-${cs.id}`}
                                    className={`block text-[11px] font-medium mb-1 ${
                                      isMismatch ? 'text-red-700' : 'text-slate-600'
                                    }`}
                                  >
                                    {isMismatch
                                      ? 'Explanation Required (Cash differs)'
                                      : 'Notes (Optional when balanced)'}
                                  </label>
                                  <input
                                    id={`cl-rsn-${cs.id}`}
                                    value={closeReason[cs.id] ?? ''}
                                    onChange={(e) =>
                                      setCloseReason((prev) => ({ ...prev, [cs.id]: e.target.value }))
                                    }
                                    placeholder={
                                      isMismatch
                                        ? 'Explain shortage or overage...'
                                        : 'Optional closing note'
                                    }
                                    className={`w-full px-3 py-2 border rounded-lg text-xs ${
                                      isMismatch ? 'border-red-300 bg-red-50/40' : 'border-slate-300'
                                    }`}
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleCloseCashSession(cs)}
                                  className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
                                >
                                  {t('fin.closeReconcile')}
                                </button>
                              </div>

                              {liveDiff !== null && (
                                <div
                                  className={`text-xs font-medium ${
                                    Math.abs(liveDiff) < 0.01
                                      ? 'text-emerald-700'
                                      : liveDiff < 0
                                        ? 'text-red-700'
                                        : 'text-amber-700'
                                  }`}
                                >
                                  {Math.abs(liveDiff) < 0.01
                                    ? 'Balanced · Exact match (₱0.00 difference)'
                                    : liveDiff < 0
                                      ? `Short by ${formatPeso(Math.abs(liveDiff))} · Enter a short reason to close`
                                      : `Over by ${formatPeso(liveDiff)} · Enter a short reason to close`}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="pt-2 border-t border-slate-100 text-xs flex flex-wrap justify-between gap-2 text-slate-600">
                          <span>
                            Actual Counted:{' '}
                            <strong className="font-mono tabular-nums text-slate-900">
                              {formatPeso(cs.actualClosingCash ?? 0)}
                            </strong>
                            {cs.closedByName ? ` · Closed by ${cs.closedByName}` : ''}
                          </span>
                          <span
                            className={
                              Math.abs(cs.discrepancyAmount ?? 0) >= 0.01
                                ? 'text-red-700 font-semibold'
                                : 'text-emerald-700 font-semibold'
                            }
                          >
                            {Math.abs(cs.discrepancyAmount ?? 0) < 0.01
                              ? 'Balanced (₱0.00)'
                              : `Difference: ${formatPeso(cs.discrepancyAmount ?? 0)}${
                                  cs.discrepancyReason ? ` · "${cs.discrepancyReason}"` : ''
                                }`}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </section>
          </div>
        </div>
      )}

      {/* TAB 3: EXPENSES */}
      {tab === 'expenses' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 h-fit space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                {t('fin.logExpense')}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Expenses paid from the Cash Drawer or GCash deduct automatically. Log wholesale prize stock under Capital → Wholesale Stock Purchase so inventory is not counted twice.
              </p>
            </div>
            <form onSubmit={handleRecordExpense} className="space-y-3">
              <div>
                <label htmlFor="exp-br" className="block text-xs font-medium text-slate-700 mb-1">
                  Store / Branch
                </label>
                <select
                  id="exp-br"
                  value={expBranchId}
                  onChange={(e) => setExpBranchId(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="exp-cat" className="block text-xs font-medium text-slate-700 mb-1">
                  {t('fin.category')}
                </label>
                <select
                  id="exp-cat"
                  value={expCategory}
                  onChange={(e) => setExpCategory(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {EXPENSE_CATEGORY_OPTIONS.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="exp-type" className="block text-xs font-medium text-slate-700 mb-1">
                    Classification
                  </label>
                  <select
                    id="exp-type"
                    value={expType}
                    onChange={(e) => {
                      const next = e.target.value as ExpenseType;
                      setExpType(next);
                      if (next === 'RECURRING' && expRecurrence === 'NONE') {
                        setExpRecurrence('MONTHLY');
                      }
                    }}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {EXPENSE_CLASSIFICATIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="exp-scope" className="block text-xs font-medium text-slate-700 mb-1">
                    Cost Scope
                  </label>
                  <select
                    id="exp-scope"
                    value={expScope}
                    onChange={(e) => setExpScope(e.target.value as ExpenseAllocationScope)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {EXPENSE_ALLOCATION_SCOPES.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {expType === 'RECURRING' && (
                <div>
                  <label htmlFor="exp-rec" className="block text-xs font-medium text-slate-700 mb-1">
                    Recurrence Schedule
                  </label>
                  <select
                    id="exp-rec"
                    value={expRecurrence}
                    onChange={(e) => setExpRecurrence(e.target.value as ExpenseRecurrenceInterval)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {EXPENSE_RECURRENCE_OPTIONS.filter((r) => r.value !== 'NONE').map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label htmlFor="exp-amt" className="block text-xs font-medium text-slate-700 mb-1">
                  {t('fin.amount')}
                </label>
                <input
                  id="exp-amt"
                  type="number"
                  step="0.01"
                  min={0.01}
                  required
                  value={expAmount}
                  onChange={(e) => setExpAmount(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums"
                />
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {QUICK_EXPENSE_AMOUNTS.map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setExpAmount(amt)}
                      className="px-2 py-1 rounded-md border border-slate-200 hover:bg-slate-50 text-xs font-mono text-slate-700"
                    >
                      ₱{amt.toLocaleString()}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label htmlFor="exp-src" className="block text-xs font-medium text-slate-700 mb-1">
                  {t('fin.paidFrom')}
                </label>
                <select
                  id="exp-src"
                  value={expSource}
                  onChange={(e) => setExpSource(e.target.value as typeof expSource)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  <option value="CASH_DRAWER">Cash Drawer (auto-deducts)</option>
                  <option value="GCASH">GCash</option>
                  <option value="OWNER_DIRECT">Owner Direct</option>
                </select>
              </div>
              <div>
                <label htmlFor="exp-desc" className="block text-xs font-medium text-slate-700 mb-1">
                  {t('fin.whatFor')}
                </label>
                <input
                  id="exp-desc"
                  required
                  value={expDesc}
                  onChange={(e) => setExpDesc(e.target.value)}
                  placeholder="e.g. Electric bill share, tape, plastic bags"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="exp-ref" className="text-xs font-medium text-slate-700">
                    Receipt / Reference No. (Auto-filled)
                  </label>
                  <button
                    type="button"
                    onClick={() => setExpRef(generateAutoReference('EXP'))}
                    className="inline-flex items-center gap-1 text-[11px] text-teal-700 hover:underline"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>New</span>
                  </button>
                </div>
                <input
                  id="exp-ref"
                  value={expRef}
                  onChange={(e) => setExpRef(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                />
              </div>
              <button
                type="submit"
                disabled={branches.length === 0}
                className="w-full py-2.5 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium disabled:opacity-40"
              >
                {t('fin.saveExpense')}
              </button>
            </form>
          </section>

          <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  {t('fin.recordedExpenses')} ({filteredExpenses.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Total:{' '}
                  <strong className="font-mono tabular-nums text-slate-900">
                    {formatPeso(filteredExpensesTotal)}
                  </strong>
                </p>
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  aria-label={t('common.search')}
                  value={expSearch}
                  onChange={(e) => setExpSearch(e.target.value)}
                  placeholder={`${t('common.search')}...`}
                  className="pl-8 pr-3 py-1.5 border border-slate-200 rounded-lg text-xs w-48 sm:w-56"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                    <th className="py-2.5 px-4">Store</th>
                    <th className="py-2.5 px-4">Category</th>
                    <th className="py-2.5 px-4">Description</th>
                    <th className="py-2.5 px-4">Paid From</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                    <th className="py-2.5 px-4">Date</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredExpenses.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 px-4 text-center text-xs text-slate-500">
                        No expenses recorded yet.
                      </td>
                    </tr>
                  ) : (
                    filteredExpenses.map((e) => (
                      <tr key={e.id}>
                        <td className="py-2.5 px-4 text-slate-700">{e.branchName}</td>
                        <td className="py-2.5 px-4 text-xs text-slate-600">
                          <div className="font-medium text-slate-800">{e.category}</div>
                          <div className="text-[11px] text-slate-500">
                            {e.expenseType === 'ONE_TIME'
                              ? 'One-Time'
                              : e.expenseType === 'RECURRING'
                                ? `Recurring (${e.recurrenceInterval})`
                                : 'Variable'}
                            {' · '}
                            {e.allocationScope === 'SHARED' ? 'Shared' : 'Branch'}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-slate-900">
                          <div>{e.description}</div>
                          {e.referenceNo && (
                            <div className="text-[11px] font-mono text-slate-400">{e.referenceNo}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-xs text-slate-600">
                          {formatPaymentSourceLabel(e.paymentSource)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium">
                          {formatPeso(e.amount)}
                        </td>
                        <td className="py-2.5 px-4 text-xs font-mono text-slate-500">
                          {e.createdAt.slice(0, 10)}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {confirmDeleteExpenseId === e.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeleteExpense(e.id)}
                                className="px-2 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                aria-label="Cancel expense delete"
                                onClick={() => setConfirmDeleteExpenseId(null)}
                                className="p-1 rounded border border-slate-200 text-slate-600"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                aria-label={`Edit expense ${e.description}`}
                                onClick={() =>
                                  setEditingExpense({
                                    id: e.id,
                                    branchId: e.branchId,
                                    category: e.category,
                                    expenseType: e.expenseType || 'VARIABLE',
                                    allocationScope: e.allocationScope || 'BRANCH',
                                    recurrenceInterval: e.recurrenceInterval || 'NONE',
                                    description: e.description,
                                    amount: e.amount,
                                    paymentSource: e.paymentSource,
                                    referenceNo: e.referenceNo || '',
                                  })
                                }
                                className="p-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-600"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Delete expense ${e.description}`}
                                onClick={() => setConfirmDeleteExpenseId(e.id)}
                                className="p-1 rounded border border-slate-200 hover:bg-red-50 hover:border-red-200 text-red-600"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: PROFIT & PRIZE COST SIMULATOR */}
      {tab === 'simulator' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Prize Cost &amp; Break-Even Calculator
              </h2>
              <select
                aria-label="Load configuration from existing game"
                value={simGameId}
                onChange={(e) => setSimGameId(e.target.value ? Number(e.target.value) : '')}
                className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white"
              >
                <option value="">Custom Scenario</option>
                {games.map((g) => (
                  <option key={g.id} value={g.id}>
                    Load: {g.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="sim-price" className="block text-xs font-medium text-slate-700 mb-1">
                  Price per Spin (₱)
                </label>
                <input
                  id="sim-price"
                  type="number"
                  step="0.25"
                  min={0.25}
                  value={simPlayPrice}
                  onChange={(e) => setSimPlayPrice(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="sim-opex" className="block text-xs font-medium text-slate-700 mb-1">
                  Daily Store Expenses (₱)
                </label>
                <input
                  id="sim-opex"
                  type="number"
                  step="10"
                  min={0}
                  value={simDailyOpEx}
                  onChange={(e) => setSimDailyOpEx(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-100">
              <div className="grid grid-cols-12 gap-2 text-[11px] font-medium text-slate-500">
                <span className="col-span-6">Prize Name</span>
                <span className="col-span-3">Chance (%)</span>
                <span className="col-span-3">Cost (₱)</span>
              </div>
              {simPrizes.map((p, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    aria-label={`Prize ${idx + 1} name`}
                    value={p.name}
                    onChange={(e) =>
                      setSimPrizes((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x))
                      )
                    }
                    className="col-span-6 px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
                  />
                  <input
                    aria-label={`Prize ${idx + 1} probability %`}
                    type="number"
                    step="0.5"
                    value={p.probabilityPercent}
                    onChange={(e) =>
                      setSimPrizes((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, probabilityPercent: Number(e.target.value) } : x
                        )
                      )
                    }
                    className="col-span-3 px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono tabular-nums"
                  />
                  <input
                    aria-label={`Prize ${idx + 1} unit cost`}
                    type="number"
                    step="0.05"
                    value={p.unitCost}
                    onChange={(e) =>
                      setSimPrizes((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, unitCost: Number(e.target.value) } : x
                        )
                      )
                    }
                    className="col-span-3 px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono tabular-nums"
                  />
                </div>
              ))}
            </div>

            {simResult.warnings.length > 0 && (
              <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-xs space-y-1">
                {simResult.warnings.map((w, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                Estimated Payout &amp; Break-Even
              </h3>
              <p className="text-xs text-slate-500">
                Planning estimate only — actual results vary with real spins.
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-4 border-b border-slate-100 text-xs">
              <div>
                <div className="text-slate-500">Avg. Prize / Spin</div>
                <div className="font-mono tabular-nums text-base font-bold text-slate-900 mt-0.5">
                  {formatPeso(simResult.expectedPrizeCostPerPlay)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Margin / Spin</div>
                <div
                  className={`font-mono tabular-nums text-base font-bold mt-0.5 ${
                    simResult.expectedGrossContributionPerPlay > 0
                      ? 'text-emerald-700'
                      : 'text-red-700'
                  }`}
                >
                  {formatPeso(simResult.expectedGrossContributionPerPlay)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Payout Ratio</div>
                <div className="font-mono tabular-nums text-base font-bold text-slate-900 mt-0.5">
                  {simResult.prizePayoutRatioPercent.toFixed(1)}%
                </div>
              </div>
              <div>
                <div className="text-slate-500">Break-Even / Day</div>
                <div className="font-mono tabular-nums text-base font-bold text-teal-700 mt-0.5">
                  {simResult.breakEvenPlaysPerDay ?? 'Unreachable'}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Daily Spins</th>
                    <th className="py-2 px-3 text-right">Sales</th>
                    <th className="py-2 px-3 text-right">Est. Prize Cost</th>
                    <th className="py-2 pl-3 text-right">Est. Daily Profit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {simResult.projections.map((p) => (
                    <tr key={p.dailyPlays}>
                      <td className="py-2 pr-3 font-mono tabular-nums">{p.dailyPlays} spins</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">
                        {formatPeso(p.dailyRevenue)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                        {formatPeso(p.dailyExpectedPrizeCost)}
                      </td>
                      <td
                        className={`py-2 pl-3 text-right font-mono tabular-nums font-semibold ${
                          p.dailyEstimatedNet >= 0 ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {formatPeso(p.dailyEstimatedNet)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 5: CAPITAL LEDGER (OWNER ONLY) */}
      {tab === 'capital' && user.role === 'OWNER' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">{t('fin.totalAdded')}</div>
              <div className="font-mono tabular-nums text-xl font-bold text-emerald-700 mt-1">
                +{formatPeso(capitalTotals.inflows)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">{t('fin.totalOut')}</div>
              <div className="font-mono tabular-nums text-xl font-bold text-red-700 mt-1">
                -{formatPeso(capitalTotals.outflows)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">{t('fin.netBalance')}</div>
              <div className="font-mono tabular-nums text-xl font-bold text-slate-900 mt-1">
                {formatPeso(capitalTotals.net)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 h-fit space-y-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  {t('fin.addCapital')}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Direction and reference number fill automatically based on the category you pick.
                </p>
              </div>
              <form onSubmit={handleRecordCapital} className="space-y-3">
                <div>
                  <label htmlFor="cap-type" className="block text-xs font-medium text-slate-700 mb-1">
                    {t('fin.category')}
                  </label>
                  <select
                    id="cap-type"
                    value={capType}
                    onChange={(e) =>
                      handleCapitalTypeChange(
                        e.target.value as CapitalMovementRecord['movementType']
                      )
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    {CAPITAL_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="cap-dir" className="block text-xs font-medium text-slate-700 mb-1">
                      Direction
                    </label>
                    <select
                      id="cap-dir"
                      value={capDirection}
                      onChange={(e) => setCapDirection(e.target.value as 'INFLOW' | 'OUTFLOW')}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                    >
                      <option value="INFLOW">{t('fin.moneyInDir')}</option>
                      <option value="OUTFLOW">{t('fin.moneyOutDir')}</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="cap-amt" className="block text-xs font-medium text-slate-700 mb-1">
                      {t('fin.amount')}
                    </label>
                    <input
                      id="cap-amt"
                      type="number"
                      step="0.01"
                      min={0.01}
                      required
                      value={capAmount}
                      onChange={(e) => setCapAmount(Number(e.target.value))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums"
                    />
                  </div>
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="cap-ref" className="text-xs font-medium text-slate-700">
                      Reference No. (Auto-filled)
                    </label>
                    <button
                      type="button"
                      onClick={() => setCapRef(generateAutoReference('CAP'))}
                      className="inline-flex items-center gap-1 text-[11px] text-teal-700 hover:underline"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>New</span>
                    </button>
                  </div>
                  <input
                    id="cap-ref"
                    value={capRef}
                    onChange={(e) => setCapRef(e.target.value)}
                    placeholder="Auto-generated if blank"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="cap-notes" className="block text-xs font-medium text-slate-700 mb-1">
                    Notes (Optional)
                  </label>
                  <input
                    id="cap-notes"
                    value={capNotes}
                    onChange={(e) => setCapNotes(e.target.value)}
                    placeholder="e.g. Opening investment for Cebu store"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full py-2.5 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium"
                >
                  {t('fin.saveCapital')}
                </button>
              </form>
            </section>

            <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200">
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Capital &amp; Equity History ({capitalMovements.length})
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                      <th className="py-2.5 px-4">Reference</th>
                      <th className="py-2.5 px-4">Category</th>
                      <th className="py-2.5 px-4">Notes</th>
                      <th className="py-2.5 px-4 text-right">Amount</th>
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {capitalMovements.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 px-4 text-center text-xs text-slate-500">
                          No capital movements recorded yet.
                        </td>
                      </tr>
                    ) : (
                      capitalMovements.map((c) => (
                        <tr key={c.id}>
                          <td className="py-2.5 px-4 font-mono text-xs text-slate-700">{c.referenceNo}</td>
                          <td className="py-2.5 px-4 text-xs text-slate-800 font-medium">
                            {formatCapitalTypeLabel(c.movementType)}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600">{c.notes || '—'}</td>
                          <td
                            className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold ${
                              c.direction === 'INFLOW' ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {c.direction === 'INFLOW' ? '+' : '-'}
                            {formatPeso(c.amount)}
                          </td>
                          <td className="py-2.5 px-4 text-xs font-mono text-slate-500">
                            {c.createdAt.slice(0, 10)}
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            {confirmDeleteCapitalId === c.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteCapital(c.id)}
                                  className="px-2 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
                                >
                                  Delete
                                </button>
                                <button
                                  type="button"
                                  aria-label="Cancel capital delete"
                                  onClick={() => setConfirmDeleteCapitalId(null)}
                                  className="p-1 rounded border border-slate-200 text-slate-600"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  aria-label={`Edit capital ${c.referenceNo || c.id}`}
                                  onClick={() =>
                                    setEditingCapital({
                                      id: c.id,
                                      branchId: c.branchId,
                                      movementType: c.movementType,
                                      direction: c.direction,
                                      amount: c.amount,
                                      referenceNo: c.referenceNo || '',
                                      notes: c.notes || '',
                                    })
                                  }
                                  className="p-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-600"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Delete capital ${c.referenceNo || c.id}`}
                                  onClick={() => setConfirmDeleteCapitalId(c.id)}
                                  className="p-1 rounded border border-slate-200 hover:bg-red-50 hover:border-red-200 text-red-600"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          <FinancialLedgerPanel
            user={user}
            branches={branches}
            selectedBranchId={selectedBranchId}
            onChanged={() => {
              void loadFinance();
              onRefreshGlobal();
            }}
            onFeedback={setFeedback}
            onError={setError}
          />
        </div>
      )}

      {/* TAB 6: CAPITAL PROTECTION & COST INTELLIGENCE */}
      {tab === 'protection' && user.role !== 'CASHIER' && (
        <CapitalProtectionPanel
          user={user}
          selectedBranchId={selectedBranchId}
          onFeedback={setFeedback}
          onError={setError}
          onRefreshGlobal={() => {
            void loadFinance();
            onRefreshGlobal();
          }}
        />
      )}

      {/* EDIT EXPENSE MODAL */}
      {editingExpense && (
        <div role="dialog" aria-modal="true" aria-label="Edit Expense" className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">Edit Expense</h3>
              <button type="button" aria-label="Close edit expense" onClick={() => setEditingExpense(null)} className="p-1 rounded text-slate-500 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveExpenseEdit} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ee-br" className="block text-xs font-medium text-slate-700 mb-1">Store</label>
                  <select id="ee-br" value={editingExpense.branchId} onChange={(e) => setEditingExpense({ ...editingExpense, branchId: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="ee-cat" className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select id="ee-cat" value={editingExpense.category} onChange={(e) => setEditingExpense({ ...editingExpense, category: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                    {!EXPENSE_CATEGORY_OPTIONS.includes(editingExpense.category) && (
                      <option value={editingExpense.category}>{editingExpense.category}</option>
                    )}
                    {EXPENSE_CATEGORY_OPTIONS.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ee-type" className="block text-xs font-medium text-slate-700 mb-1">Classification</label>
                  <select
                    id="ee-type"
                    value={editingExpense.expenseType}
                    onChange={(e) =>
                      setEditingExpense({
                        ...editingExpense,
                        expenseType: e.target.value as ExpenseType,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {EXPENSE_CLASSIFICATIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="ee-scope" className="block text-xs font-medium text-slate-700 mb-1">Scope</label>
                  <select
                    id="ee-scope"
                    value={editingExpense.allocationScope}
                    onChange={(e) =>
                      setEditingExpense({
                        ...editingExpense,
                        allocationScope: e.target.value as ExpenseAllocationScope,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {EXPENSE_ALLOCATION_SCOPES.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="ee-desc" className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <input id="ee-desc" required value={editingExpense.description} onChange={(e) => setEditingExpense({ ...editingExpense, description: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ee-amt" className="block text-xs font-medium text-slate-700 mb-1">Amount (₱)</label>
                  <input id="ee-amt" type="number" step="0.01" min={0.01} required value={editingExpense.amount} onChange={(e) => setEditingExpense({ ...editingExpense, amount: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums" />
                </div>
                <div>
                  <label htmlFor="ee-src" className="block text-xs font-medium text-slate-700 mb-1">Paid From</label>
                  <select id="ee-src" value={editingExpense.paymentSource} onChange={(e) => setEditingExpense({ ...editingExpense, paymentSource: e.target.value as 'CASH_DRAWER' | 'GCASH' | 'OWNER_DIRECT' })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                    <option value="CASH_DRAWER">Cash Drawer</option>
                    <option value="GCASH">GCash</option>
                    <option value="OWNER_DIRECT">Owner Direct</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="ee-ref" className="block text-xs font-medium text-slate-700 mb-1">Reference No.</label>
                <input id="ee-ref" value={editingExpense.referenceNo} onChange={(e) => setEditingExpense({ ...editingExpense, referenceNo: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono" />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setEditingExpense(null)} className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700">Cancel</button>
                <button type="submit" className="px-4 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium">Save Expense</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT CAPITAL MODAL (matches real DB movement types!) */}
      {editingCapital && (
        <div role="dialog" aria-modal="true" aria-label="Edit Capital Entry" className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">Edit Capital Entry</h3>
              <button type="button" aria-label="Close edit capital" onClick={() => setEditingCapital(null)} className="p-1 rounded text-slate-500 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveCapitalEdit} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ec-type" className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select
                    id="ec-type"
                    value={editingCapital.movementType}
                    onChange={(e) => {
                      const nextType = e.target.value as CapitalMovementRecord['movementType'];
                      setEditingCapital({
                        ...editingCapital,
                        movementType: nextType,
                        direction: defaultDirectionForCapitalType(nextType),
                      });
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    {CAPITAL_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="ec-dir" className="block text-xs font-medium text-slate-700 mb-1">Direction</label>
                  <select id="ec-dir" value={editingCapital.direction} onChange={(e) => setEditingCapital({ ...editingCapital, direction: e.target.value as 'INFLOW' | 'OUTFLOW' })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white">
                    <option value="INFLOW">Money In (+)</option>
                    <option value="OUTFLOW">Money Out (-)</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ec-amt" className="block text-xs font-medium text-slate-700 mb-1">Amount (₱)</label>
                  <input id="ec-amt" type="number" step="0.01" min={0.01} required value={editingCapital.amount} onChange={(e) => setEditingCapital({ ...editingCapital, amount: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums" />
                </div>
                <div>
                  <label htmlFor="ec-ref" className="block text-xs font-medium text-slate-700 mb-1">Reference No.</label>
                  <input id="ec-ref" value={editingCapital.referenceNo} onChange={(e) => setEditingCapital({ ...editingCapital, referenceNo: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono" />
                </div>
              </div>
              <div>
                <label htmlFor="ec-notes" className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <input id="ec-notes" value={editingCapital.notes} onChange={(e) => setEditingCapital({ ...editingCapital, notes: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setEditingCapital(null)} className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700">Cancel</button>
                <button type="submit" className="px-4 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium">Save Entry</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
