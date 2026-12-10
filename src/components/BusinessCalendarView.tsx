import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Calendar as CalendarIcon,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, getAuthToken } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type { AuthUser, BranchRecord } from '../shared/types.ts';
import {
  addDaysIso,
  buildMonthGridDays,
  CALENDAR_CATEGORIES,
  CALENDAR_PRIORITIES,
  CALENDAR_RECURRENCE_RULES,
  DEFAULT_BUSINESS_TIMEZONE,
  formatCategoryLabel,
  formatRecurrenceLabel,
  getCalendarViewRange,
  getTodayIsoInTimezone,
  stepCalendarAnchor,
  type CalendarCategory,
  type CalendarDueState,
  type CalendarPriority,
  type CalendarRecurrenceRule,
  type CalendarStatus,
  type CalendarViewMode,
} from '../shared/calendarHelpers.ts';

interface CalendarEventItem {
  id: number;
  occurrenceId: string;
  isVirtual: boolean;
  seriesEventId: number;
  title: string;
  description: string;
  category: CalendarCategory;
  priority: CalendarPriority;
  status: CalendarStatus;
  dueState: CalendarDueState;
  branchId: number | null;
  branchName: string | null;
  assignedUserId: number | null;
  assignedUserName: string | null;
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  allDay: boolean;
  timezone: string;
  recurrenceRule: CalendarRecurrenceRule;
  recurrenceInterval: number;
  recurrenceUntil: string | null;
  parentEventId: number | null;
  sourceTable: string | null;
  reminderMinutesBefore: number;
  reminderSentAt: string | null;
  completedAt: string | null;
  createdByName: string | null;
}

interface AssignableUser {
  id: number;
  fullName: string;
  role: string;
  email: string;
}

interface CalendarSummary {
  total: number;
  scheduled: number;
  inProgress: number;
  completed: number;
  cancelled: number;
  overdue: number;
  dueToday: number;
  permitsDueSoon: number;
}

interface CalendarResponse {
  startDate: string;
  endDate: string;
  todayIso: string;
  timezone: string;
  summary: CalendarSummary;
  events: CalendarEventItem[];
  assignableUsers: AssignableUser[];
}

interface BusinessCalendarViewProps {
  user: AuthUser;
  branches: BranchRecord[];
  selectedBranchId: number | null;
  onRefreshGlobal: () => void;
}

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const CATEGORY_STYLES: Record<CalendarCategory, string> = {
  OPERATION: 'bg-teal-50 text-teal-800 border-teal-200',
  FINANCE: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  INVENTORY: 'bg-sky-50 text-sky-800 border-sky-200',
  PERMIT: 'bg-amber-50 text-amber-800 border-amber-200',
  MAINTENANCE: 'bg-orange-50 text-orange-800 border-orange-200',
  MEETING: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  REMINDER: 'bg-slate-100 text-slate-700 border-slate-200',
};

const PRIORITY_DOT: Record<CalendarPriority, string> = {
  LOW: 'bg-slate-400',
  MEDIUM: 'bg-teal-500',
  HIGH: 'bg-amber-500',
  URGENT: 'bg-rose-600',
};

const STATUS_BADGE: Record<CalendarStatus, string> = {
  SCHEDULED: 'bg-slate-100 text-slate-700 border-slate-200',
  IN_PROGRESS: 'bg-sky-50 text-sky-700 border-sky-200',
  COMPLETED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  CANCELLED: 'bg-rose-50 text-rose-700 border-rose-200',
};

const REMINDER_OPTIONS = [
  { value: 0, label: 'No reminder' },
  { value: 60, label: '1 hour before' },
  { value: 1440, label: '1 day before' },
  { value: 4320, label: '3 days before' },
  { value: 10080, label: '7 days before' },
  { value: 20160, label: '14 days before' },
];

const TIMEZONE_OPTIONS = [
  'Asia/Manila',
  'Asia/Singapore',
  'Asia/Tokyo',
  'UTC',
  'America/Los_Angeles',
  'America/New_York',
];

interface EventFormState {
  title: string;
  description: string;
  category: CalendarCategory;
  priority: CalendarPriority;
  status: CalendarStatus;
  branchId: string;
  assignedUserId: string;
  startDate: string;
  endDate: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  timezone: string;
  recurrenceRule: CalendarRecurrenceRule;
  recurrenceInterval: number;
  recurrenceUntil: string;
  reminderMinutesBefore: number;
}

function emptyForm(defaultDate: string, defaultBranchId: number | null): EventFormState {
  return {
    title: '',
    description: '',
    category: 'OPERATION',
    priority: 'MEDIUM',
    status: 'SCHEDULED',
    branchId: defaultBranchId ? String(defaultBranchId) : '',
    assignedUserId: '',
    startDate: defaultDate,
    endDate: defaultDate,
    allDay: true,
    startTime: '09:00',
    endTime: '10:00',
    timezone: DEFAULT_BUSINESS_TIMEZONE,
    recurrenceRule: 'NONE',
    recurrenceInterval: 1,
    recurrenceUntil: '',
    reminderMinutesBefore: 1440,
  };
}

export function BusinessCalendarView({
  user,
  branches,
  selectedBranchId,
  onRefreshGlobal,
}: BusinessCalendarViewProps) {
  const canManage = user.role === 'OWNER' || user.role === 'MANAGER';
  const [viewMode, setViewMode] = useState<CalendarViewMode>('month');
  const [anchorDate, setAnchorDate] = useState<string>(() =>
    getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE)
  );
  const [todayIso, setTodayIso] = useState<string>(() =>
    getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE)
  );

  // Filters
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Data state
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [summary, setSummary] = useState<CalendarSummary>({
    total: 0,
    scheduled: 0,
    inProgress: 0,
    completed: 0,
    cancelled: 0,
    overdue: 0,
    dueToday: 0,
    permitsDueSoon: 0,
  });
  const [assignableUsers, setAssignableUsers] = useState<AssignableUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Modals
  const [selectedEvent, setSelectedEvent] = useState<CalendarEventItem | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<EventFormState>(() =>
    emptyForm(getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE), selectedBranchId)
  );

  const viewRange = useMemo(
    () => getCalendarViewRange(viewMode, anchorDate),
    [viewMode, anchorDate]
  );

  const loadCalendar = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        startDate: viewRange.startDate,
        endDate: viewRange.endDate,
      });
      if (selectedBranchId) params.set('branchId', String(selectedBranchId));
      if (categoryFilter) params.set('category', categoryFilter);
      if (priorityFilter) params.set('priority', priorityFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (search.trim()) params.set('search', search.trim());

      const res = await apiRequest<CalendarResponse>(`/api/calendar/events?${params.toString()}`);
      setEvents(res.events);
      setSummary(res.summary);
      setTodayIso(res.todayIso);
      setAssignableUsers(res.assignableUsers);
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message || 'Failed to load calendar.' });
    } finally {
      setLoading(false);
    }
  }, [
    viewRange.startDate,
    viewRange.endDate,
    selectedBranchId,
    categoryFilter,
    priorityFilter,
    statusFilter,
    search,
  ]);

  useEffect(() => {
    void loadCalendar();
  }, [loadCalendar]);

  useLiveSync(['system', 'legal', 'branches'], () => {
    void loadCalendar();
  });

  // Index events by ISO date for fast Day / Week / Month / Year rendering
  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of events) {
      let cur = ev.startDate < viewRange.startDate ? viewRange.startDate : ev.startDate;
      const last = ev.endDate > viewRange.endDate ? viewRange.endDate : ev.endDate;
      let guard = 0;
      while (cur <= last && guard < 90) {
        const list = map.get(cur) ?? [];
        list.push(ev);
        map.set(cur, list);
        cur = addDaysIso(cur, 1);
        guard += 1;
      }
    }
    return map;
  }, [events, viewRange.startDate, viewRange.endDate]);

  const monthCells = useMemo(() => buildMonthGridDays(anchorDate), [anchorDate]);

  const weekDays = useMemo(() => {
    const r = getCalendarViewRange('week', anchorDate);
    return Array.from({ length: 7 }, (_, i) => addDaysIso(r.startDate, i));
  }, [anchorDate]);

  const yearIndex = useMemo(() => Number(anchorDate.slice(0, 4)), [anchorDate]);

  function openNewEvent(dateIso?: string) {
    if (!canManage) return;
    const defaultBranch =
      selectedBranchId ?? (user.role === 'MANAGER' ? branches[0]?.id ?? null : null);
    setEditingId(null);
    setForm(emptyForm(dateIso ?? anchorDate, defaultBranch));
    setEditorOpen(true);
    setBanner(null);
  }

  function openEditEvent(ev: CalendarEventItem) {
    if (!canManage) return;
    setEditingId(ev.seriesEventId);
    setForm({
      title: ev.title,
      description: ev.description,
      category: ev.category,
      priority: ev.priority,
      status: ev.status,
      branchId: ev.branchId ? String(ev.branchId) : '',
      assignedUserId: ev.assignedUserId ? String(ev.assignedUserId) : '',
      startDate: ev.startDate,
      endDate: ev.endDate,
      allDay: ev.allDay,
      startTime: ev.startTime ?? '09:00',
      endTime: ev.endTime ?? '10:00',
      timezone: ev.timezone || DEFAULT_BUSINESS_TIMEZONE,
      recurrenceRule: ev.recurrenceRule,
      recurrenceInterval: ev.recurrenceInterval || 1,
      recurrenceUntil: ev.recurrenceUntil ?? '',
      reminderMinutesBefore: ev.reminderMinutesBefore,
    });
    setSelectedEvent(null);
    setEditorOpen(true);
  }

  async function handleSaveEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim()) {
      setBanner({ kind: 'err', text: 'Please enter an event title.' });
      return;
    }
    setBusyAction('save');
    setBanner(null);
    try {
      const payload = {
        title: form.title.trim(),
        description: form.description.trim(),
        category: form.category,
        priority: form.priority,
        status: form.status,
        branchId: form.branchId ? Number(form.branchId) : null,
        assignedUserId: form.assignedUserId ? Number(form.assignedUserId) : null,
        startDate: form.startDate,
        endDate: form.endDate || form.startDate,
        allDay: form.allDay,
        startTime: form.allDay ? null : form.startTime || null,
        endTime: form.allDay ? null : form.endTime || null,
        timezone: form.timezone || DEFAULT_BUSINESS_TIMEZONE,
        recurrenceRule: form.recurrenceRule,
        recurrenceInterval: Math.max(1, Number(form.recurrenceInterval) || 1),
        recurrenceUntil:
          form.recurrenceRule === 'NONE' ? null : form.recurrenceUntil.trim() || null,
        reminderMinutesBefore: Number(form.reminderMinutesBefore) || 0,
      };

      if (editingId) {
        await apiRequest(`/api/calendar/events/${editingId}`, {
          method: 'PATCH',
          body: payload,
        });
        setBanner({ kind: 'ok', text: `Updated "${payload.title}".` });
      } else {
        await apiRequest('/api/calendar/events', {
          method: 'POST',
          body: payload,
        });
        setBanner({ kind: 'ok', text: `Scheduled "${payload.title}".` });
      }
      setEditorOpen(false);
      await loadCalendar();
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStatusChange(ev: CalendarEventItem, nextStatus: CalendarStatus) {
    setBusyAction(`status-${ev.occurrenceId}`);
    setBanner(null);
    try {
      if (ev.isVirtual) {
        await apiRequest(`/api/calendar/events/${ev.seriesEventId}/complete-occurrence`, {
          method: 'POST',
          body: {
            occurrenceDate: ev.startDate,
            status: nextStatus,
          },
        });
      } else {
        await apiRequest(`/api/calendar/events/${ev.id}`, {
          method: 'PATCH',
          body: { status: nextStatus },
        });
      }
      setSelectedEvent(null);
      setBanner({
        kind: 'ok',
        text: `Marked "${ev.title}" (${ev.startDate}) as ${nextStatus.replace('_', ' ')}.`,
      });
      await loadCalendar();
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteEvent(id: number) {
    setBusyAction(`del-${id}`);
    setBanner(null);
    try {
      await apiRequest(`/api/calendar/events/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setSelectedEvent(null);
      setBanner({ kind: 'ok', text: 'Calendar event deleted.' });
      await loadCalendar();
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSyncPermits() {
    setBusyAction('sync-permits');
    setBanner(null);
    try {
      const res = await apiRequest<{ scanned: number; created: number; skipped: number }>(
        '/api/calendar/sync-permits',
        { method: 'POST' }
      );
      setBanner({
        kind: 'ok',
        text: `Permit sync done: ${res.created} added, ${res.skipped} already synced (${res.scanned} scanned).`,
      });
      await loadCalendar();
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRunReminders() {
    setBusyAction('reminders');
    setBanner(null);
    try {
      const res = await apiRequest<{
        scanned: number;
        remindersSent: number;
        overdueAlerted: number;
      }>('/api/calendar/reminders/run', { method: 'POST' });
      setBanner({
        kind: 'ok',
        text: `Reminders checked: ${res.remindersSent} sent (${res.overdueAlerted} overdue alerts) from ${res.scanned} active task(s).`,
      });
      onRefreshGlobal();
      await loadCalendar();
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExportCsv() {
    setBusyAction('export');
    try {
      const params = new URLSearchParams({
        startDate: viewRange.startDate,
        endDate: viewRange.endDate,
      });
      if (selectedBranchId) params.set('branchId', String(selectedBranchId));
      if (categoryFilter) params.set('category', categoryFilter);
      if (priorityFilter) params.set('priority', priorityFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (search.trim()) params.set('search', search.trim());

      const token = getAuthToken();
      const resp = await fetch(`/api/calendar/export.csv?${params.toString()}`, {
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!resp.ok) throw new Error('Could not export calendar CSV.');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `roletang-swerte-calendar-${viewRange.startDate}-to-${viewRange.endDate}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setBanner({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  }

  const canUpdateEventStatus = (ev: CalendarEventItem) =>
    canManage || ev.assignedUserId === user.id;

  return (
    <div className="space-y-5">
      {/* Header & primary actions */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h1 className="text-xl font-display font-bold text-slate-900">Business Calendar</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Schedule branch operations, recurring tasks, staff assignments, and permit renewal
            reminders ({DEFAULT_BUSINESS_TIMEZONE}).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <>
              <button
                type="button"
                onClick={handleSyncPermits}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-amber-600" />
                {busyAction === 'sync-permits' ? 'Syncing...' : 'Sync Permits'}
              </button>
              <button
                type="button"
                onClick={handleRunReminders}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5 text-teal-600" />
                {busyAction === 'reminders' ? 'Checking...' : 'Send Reminders'}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={busyAction !== null}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => openNewEvent(anchorDate)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-teal-600 text-white hover:bg-teal-700 shadow-sm cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              New Event
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg border text-xs font-medium ${
            banner.kind === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-0.5 rounded hover:bg-black/5 cursor-pointer"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 4 Clickable KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'SCHEDULED' ? '' : 'SCHEDULED')}
          className={`text-left p-4 rounded-xl border bg-white transition-all cursor-pointer ${
            statusFilter === 'SCHEDULED'
              ? 'border-teal-500 ring-2 ring-teal-100'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="text-xs font-medium text-slate-500">Scheduled in View</div>
          <div className="text-2xl font-display font-bold text-slate-900 mt-1 tabular-nums">
            {summary.scheduled + summary.inProgress}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {summary.inProgress} in progress · {summary.permitsDueSoon} permit(s) soon
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'TODAY' ? '' : 'TODAY')}
          className={`text-left p-4 rounded-xl border bg-white transition-all cursor-pointer ${
            statusFilter === 'TODAY'
              ? 'border-sky-500 ring-2 ring-sky-100'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="text-xs font-medium text-slate-500">Due Today</div>
          <div className="text-2xl font-display font-bold text-sky-700 mt-1 tabular-nums">
            {summary.dueToday}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">{todayIso}</div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'OVERDUE' ? '' : 'OVERDUE')}
          className={`text-left p-4 rounded-xl border bg-white transition-all cursor-pointer ${
            statusFilter === 'OVERDUE'
              ? 'border-rose-500 ring-2 ring-rose-100'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="text-xs font-medium text-slate-500">Overdue</div>
          <div
            className={`text-2xl font-display font-bold mt-1 tabular-nums ${
              summary.overdue > 0 ? 'text-rose-600' : 'text-slate-900'
            }`}
          >
            {summary.overdue}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Incomplete past due date</div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'COMPLETED' ? '' : 'COMPLETED')}
          className={`text-left p-4 rounded-xl border bg-white transition-all cursor-pointer ${
            statusFilter === 'COMPLETED'
              ? 'border-emerald-500 ring-2 ring-emerald-100'
              : 'border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="text-xs font-medium text-slate-500">Completed</div>
          <div className="text-2xl font-display font-bold text-emerald-700 mt-1 tabular-nums">
            {summary.completed}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">of {summary.total} total</div>
        </button>
      </div>

      {/* Navigation & Filters Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          {/* Date navigation */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAnchorDate(stepCalendarAnchor(viewMode, anchorDate, -1))}
              className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 cursor-pointer"
              aria-label="Previous period"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate(todayIso)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => setAnchorDate(stepCalendarAnchor(viewMode, anchorDate, 1))}
              className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 cursor-pointer"
              aria-label="Next period"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <h2 className="text-sm sm:text-base font-display font-semibold text-slate-900 ml-1">
              {viewRange.label}
            </h2>
            <button
              type="button"
              onClick={() => void loadCalendar()}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              aria-label="Refresh calendar"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* 5 View Modes */}
          <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 self-start md:self-auto">
            {(['day', 'week', 'month', 'year', 'agenda'] as CalendarViewMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer ${
                  viewMode === m
                    ? 'bg-white text-teal-700 shadow-xs border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* Filter Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-2 border-t border-slate-100">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title or notes..."
              className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500"
          >
            <option value="">All categories</option>
            {CALENDAR_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {formatCategoryLabel(c)}
              </option>
            ))}
          </select>

          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            aria-label="Filter by priority"
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500"
          >
            <option value="">All priorities</option>
            {CALENDAR_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500"
          >
            <option value="">All statuses</option>
            <option value="TODAY">Due Today</option>
            <option value="OVERDUE">Overdue</option>
            <option value="SCHEDULED">Scheduled</option>
            <option value="IN_PROGRESS">In Progress</option>
            <option value="COMPLETED">Completed</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>
      </div>

      {/* Main Calendar Canvas */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {viewMode === 'month' && (
          <div>
            <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50">
              {WEEKDAY_LABELS.map((d) => (
                <div
                  key={d}
                  className="px-2 py-2 text-[11px] font-semibold text-slate-500 uppercase tracking-wide text-center"
                >
                  {d}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 divide-x divide-y divide-slate-100">
              {monthCells.map((cell) => {
                const dayEvents = eventsByDate.get(cell.dateIso) ?? [];
                const isToday = cell.dateIso === todayIso;
                return (
                  <div
                    key={cell.dateIso}
                    className={`min-h-[104px] p-1.5 flex flex-col gap-1 transition-colors ${
                      cell.inCurrentMonth ? 'bg-white' : 'bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => {
                          setAnchorDate(cell.dateIso);
                          setViewMode('day');
                        }}
                        className={`text-xs font-semibold w-6 h-6 rounded-md flex items-center justify-center cursor-pointer ${
                          isToday
                            ? 'bg-teal-600 text-white'
                            : cell.inCurrentMonth
                            ? 'text-slate-800 hover:bg-slate-100'
                            : 'text-slate-400 hover:bg-slate-100'
                        }`}
                      >
                        {cell.dayNumber}
                      </button>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => openNewEvent(cell.dateIso)}
                          className="text-slate-300 hover:text-teal-600 p-0.5 rounded cursor-pointer"
                          aria-label={`Add event on ${cell.dateIso}`}
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    <div className="space-y-1 overflow-hidden">
                      {dayEvents.slice(0, 3).map((ev) => (
                        <button
                          key={ev.occurrenceId}
                          type="button"
                          onClick={() => setSelectedEvent(ev)}
                          className={`w-full text-left px-1.5 py-0.5 rounded border text-[11px] font-medium truncate flex items-center gap-1 cursor-pointer ${
                            ev.status === 'COMPLETED'
                              ? 'bg-slate-50 text-slate-400 border-slate-200 line-through'
                              : ev.dueState === 'OVERDUE'
                              ? 'bg-rose-50 text-rose-800 border-rose-200'
                              : CATEGORY_STYLES[ev.category]
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${PRIORITY_DOT[ev.priority]}`}
                          />
                          <span className="truncate">{ev.title}</span>
                        </button>
                      ))}
                      {dayEvents.length > 3 && (
                        <button
                          type="button"
                          onClick={() => {
                            setAnchorDate(cell.dateIso);
                            setViewMode('day');
                          }}
                          className="text-[10px] font-medium text-teal-700 hover:underline px-1 cursor-pointer"
                        >
                          +{dayEvents.length - 3} more
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {viewMode === 'week' && (
          <div className="grid grid-cols-1 md:grid-cols-7 divide-y md:divide-y-0 md:divide-x divide-slate-200">
            {weekDays.map((iso, idx) => {
              const dayEvents = eventsByDate.get(iso) ?? [];
              const isToday = iso === todayIso;
              return (
                <div key={iso} className="min-h-[260px] flex flex-col">
                  <div
                    className={`px-3 py-2.5 border-b border-slate-200 flex items-center justify-between ${
                      isToday ? 'bg-teal-50' : 'bg-slate-50'
                    }`}
                  >
                    <div>
                      <div className="text-[11px] font-semibold uppercase text-slate-500">
                        {WEEKDAY_LABELS[idx]}
                      </div>
                      <div
                        className={`text-sm font-display font-bold ${
                          isToday ? 'text-teal-700' : 'text-slate-900'
                        }`}
                      >
                        {iso.slice(5)}
                      </div>
                    </div>
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => openNewEvent(iso)}
                        className="p-1 rounded-md text-slate-400 hover:text-teal-700 hover:bg-white cursor-pointer"
                        aria-label={`Add event on ${iso}`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="p-2 space-y-2 flex-1">
                    {dayEvents.length === 0 ? (
                      <div className="text-[11px] text-slate-400 italic py-4 text-center">
                        No events
                      </div>
                    ) : (
                      dayEvents.map((ev) => (
                        <button
                          key={ev.occurrenceId}
                          type="button"
                          onClick={() => setSelectedEvent(ev)}
                          className={`w-full text-left p-2 rounded-lg border text-xs space-y-1 cursor-pointer ${
                            ev.status === 'COMPLETED'
                              ? 'bg-slate-50 text-slate-400 border-slate-200'
                              : ev.dueState === 'OVERDUE'
                              ? 'bg-rose-50 text-rose-800 border-rose-200'
                              : CATEGORY_STYLES[ev.category]
                          }`}
                        >
                          <div className="font-semibold truncate">{ev.title}</div>
                          <div className="text-[10px] opacity-80 flex items-center justify-between gap-1">
                            <span>{ev.allDay ? 'All day' : ev.startTime ?? ''}</span>
                            {ev.recurrenceRule !== 'NONE' && <Repeat className="w-3 h-3" />}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {viewMode === 'day' && (
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="text-xs text-slate-500">
                {(eventsByDate.get(anchorDate) ?? []).length} event(s) on {anchorDate}
              </div>
              {canManage && (
                <button
                  type="button"
                  onClick={() => openNewEvent(anchorDate)}
                  className="text-xs font-medium text-teal-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add event for this day
                </button>
              )}
            </div>
            {(eventsByDate.get(anchorDate) ?? []).length === 0 ? (
              <div className="py-12 text-center text-sm text-slate-500">
                No tasks or events scheduled for {viewRange.label}.
              </div>
            ) : (
              <div className="space-y-2">
                {(eventsByDate.get(anchorDate) ?? []).map((ev) => (
                  <div
                    key={ev.occurrenceId}
                    onClick={() => setSelectedEvent(ev)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') setSelectedEvent(ev);
                    }}
                    className="p-3.5 rounded-xl border border-slate-200 hover:border-teal-300 bg-white flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${PRIORITY_DOT[ev.priority]}`}
                        />
                        <span
                          className={`font-semibold text-sm ${
                            ev.status === 'COMPLETED'
                              ? 'line-through text-slate-400'
                              : 'text-slate-900'
                          }`}
                        >
                          {ev.title}
                        </span>
                        <span
                          className={`text-[10px] font-medium px-2 py-0.5 rounded border ${CATEGORY_STYLES[ev.category]}`}
                        >
                          {formatCategoryLabel(ev.category)}
                        </span>
                        {ev.recurrenceRule !== 'NONE' && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-slate-500">
                            <Repeat className="w-3 h-3" />
                            {formatRecurrenceLabel(ev.recurrenceRule, ev.recurrenceInterval)}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 flex flex-wrap items-center gap-3">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {ev.allDay
                            ? 'All day'
                            : `${ev.startTime ?? '--:--'} – ${ev.endTime ?? '--:--'}`}
                        </span>
                        <span>{ev.branchName ?? 'All Branches / HQ'}</span>
                        {ev.assignedUserName && <span>Assigned: {ev.assignedUserName}</span>}
                      </div>
                    </div>
                    <span
                      className={`text-[11px] font-medium px-2.5 py-1 rounded-md border self-start sm:self-center ${
                        ev.dueState === 'OVERDUE'
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : STATUS_BADGE[ev.status]
                      }`}
                    >
                      {ev.dueState === 'OVERDUE' ? 'OVERDUE' : ev.status.replace('_', ' ')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {viewMode === 'year' && (
          <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {MONTH_NAMES.map((mName, mIdx) => {
              const prefix = `${yearIndex}-${String(mIdx + 1).padStart(2, '0')}`;
              const monthEvents = events.filter(
                (e) => e.startDate.startsWith(prefix) || e.endDate.startsWith(prefix)
              );
              const overdueCount = monthEvents.filter((e) => e.dueState === 'OVERDUE').length;
              const permitCount = monthEvents.filter((e) => e.category === 'PERMIT').length;
              return (
                <button
                  key={mName}
                  type="button"
                  onClick={() => {
                    setAnchorDate(`${prefix}-01`);
                    setViewMode('month');
                  }}
                  className="text-left p-3.5 rounded-xl border border-slate-200 hover:border-teal-400 hover:bg-teal-50/20 transition-all cursor-pointer space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-display font-semibold text-sm text-slate-900">
                      {mName}
                    </span>
                    <span className="text-xs font-semibold text-teal-700 tabular-nums">
                      {monthEvents.length}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 flex items-center gap-3">
                    {overdueCount > 0 && (
                      <span className="text-rose-600 font-medium">{overdueCount} overdue</span>
                    )}
                    {permitCount > 0 && (
                      <span className="text-amber-700 font-medium">{permitCount} permit(s)</span>
                    )}
                    {overdueCount === 0 && permitCount === 0 && (
                      <span>{monthEvents.length === 0 ? 'Clear' : 'On track'}</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {viewMode === 'agenda' && (
          <div className="overflow-x-auto">
            {events.length === 0 ? (
              <div className="py-14 text-center text-sm text-slate-500 flex flex-col items-center gap-2">
                <CalendarIcon className="w-8 h-8 text-slate-300" />
                <span>No events found for the selected range and filters.</span>
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Date</th>
                    <th className="px-4 py-2.5 font-semibold">Event / Task</th>
                    <th className="px-4 py-2.5 font-semibold">Category</th>
                    <th className="px-4 py-2.5 font-semibold">Branch</th>
                    <th className="px-4 py-2.5 font-semibold">Assigned To</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {events.map((ev) => (
                    <tr
                      key={ev.occurrenceId}
                      onClick={() => setSelectedEvent(ev)}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-700">
                        <div className="font-medium">{ev.startDate}</div>
                        <div className="text-[10px] text-slate-400">
                          {ev.allDay ? 'All day' : `${ev.startTime ?? ''} ${ev.endTime ? `– ${ev.endTime}` : ''}`}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${PRIORITY_DOT[ev.priority]}`}
                          />
                          <span
                            className={`font-semibold ${
                              ev.status === 'COMPLETED'
                                ? 'line-through text-slate-400'
                                : 'text-slate-900'
                            }`}
                          >
                            {ev.title}
                          </span>
                          {ev.recurrenceRule !== 'NONE' && (
                            <Repeat className="w-3 h-3 text-slate-400 shrink-0" />
                          )}
                        </div>
                        {ev.description && (
                          <div className="text-[11px] text-slate-500 truncate max-w-md mt-0.5">
                            {ev.description}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`text-[10px] font-medium px-2 py-0.5 rounded border ${CATEGORY_STYLES[ev.category]}`}
                        >
                          {formatCategoryLabel(ev.category)}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                        {ev.branchName ?? 'All Branches / HQ'}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                        {ev.assignedUserName ?? 'Unassigned'}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`text-[10px] font-medium px-2 py-0.5 rounded border ${
                            ev.dueState === 'OVERDUE'
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : STATUS_BADGE[ev.status]
                          }`}
                        >
                          {ev.dueState === 'OVERDUE' ? 'OVERDUE' : ev.status.replace('_', ' ')}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      {/* Event Detail Modal */}
      {selectedEvent && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${CATEGORY_STYLES[selectedEvent.category]}`}
                  >
                    {formatCategoryLabel(selectedEvent.category)}
                  </span>
                  <span
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded border ${
                      selectedEvent.dueState === 'OVERDUE'
                        ? 'bg-rose-50 text-rose-700 border-rose-200'
                        : STATUS_BADGE[selectedEvent.status]
                    }`}
                  >
                    {selectedEvent.dueState === 'OVERDUE'
                      ? 'OVERDUE'
                      : selectedEvent.status.replace('_', ' ')}
                  </span>
                  {selectedEvent.isVirtual && (
                    <span className="text-[10px] text-slate-500">Recurring occurrence</span>
                  )}
                </div>
                <h3 className="text-base font-display font-bold text-slate-900 mt-1.5">
                  {selectedEvent.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedEvent(null);
                  setConfirmDeleteId(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs text-slate-600">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="text-[11px] text-slate-400">Schedule</div>
                  <div className="font-medium text-slate-900 mt-0.5">
                    {selectedEvent.startDate}
                    {selectedEvent.endDate !== selectedEvent.startDate
                      ? ` → ${selectedEvent.endDate}`
                      : ''}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {selectedEvent.allDay
                      ? 'All day'
                      : `${selectedEvent.startTime ?? '--:--'} – ${selectedEvent.endTime ?? '--:--'}`}{' '}
                    ({selectedEvent.timezone})
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Priority & Repeat</div>
                  <div className="font-medium text-slate-900 mt-0.5 flex items-center gap-1.5">
                    <span
                      className={`w-2 h-2 rounded-full ${PRIORITY_DOT[selectedEvent.priority]}`}
                    />
                    {selectedEvent.priority}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {formatRecurrenceLabel(
                      selectedEvent.recurrenceRule,
                      selectedEvent.recurrenceInterval
                    )}
                    {selectedEvent.recurrenceUntil
                      ? ` until ${selectedEvent.recurrenceUntil}`
                      : ''}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Branch Scope</div>
                  <div className="font-medium text-slate-900 mt-0.5">
                    {selectedEvent.branchName ?? 'All Branches / HQ'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Assigned To</div>
                  <div className="font-medium text-slate-900 mt-0.5">
                    {selectedEvent.assignedUserName ?? 'Unassigned'}
                  </div>
                </div>
              </div>

              {selectedEvent.description && (
                <div className="pt-2 border-t border-slate-100">
                  <div className="text-[11px] text-slate-400 mb-1">Notes</div>
                  <p className="text-slate-700 whitespace-pre-wrap leading-relaxed">
                    {selectedEvent.description}
                  </p>
                </div>
              )}

              {confirmDeleteId === selectedEvent.seriesEventId && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-between gap-2">
                  <span className="text-rose-800 font-medium">
                    {selectedEvent.recurrenceRule !== 'NONE'
                      ? 'Delete this entire recurring series?'
                      : 'Delete this event permanently?'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-2.5 py-1 rounded border border-slate-200 bg-white text-slate-700 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteEvent(selectedEvent.seriesEventId)}
                      disabled={busyAction !== null}
                      className="px-2.5 py-1 rounded bg-rose-600 text-white font-semibold hover:bg-rose-700 cursor-pointer"
                    >
                      Confirm Delete
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {canUpdateEventStatus(selectedEvent) && selectedEvent.status !== 'COMPLETED' && (
                  <button
                    type="button"
                    onClick={() => void handleStatusChange(selectedEvent, 'COMPLETED')}
                    disabled={busyAction !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {selectedEvent.isVirtual ? 'Complete This Date' : 'Mark Completed'}
                  </button>
                )}
                {canUpdateEventStatus(selectedEvent) && selectedEvent.status === 'SCHEDULED' && (
                  <button
                    type="button"
                    onClick={() => void handleStatusChange(selectedEvent, 'IN_PROGRESS')}
                    disabled={busyAction !== null}
                    className="px-3 py-1.5 rounded-lg border border-sky-200 bg-sky-50 text-sky-700 text-xs font-medium hover:bg-sky-100 cursor-pointer"
                  >
                    Start Task
                  </button>
                )}
                {canUpdateEventStatus(selectedEvent) && selectedEvent.status === 'COMPLETED' && (
                  <button
                    type="button"
                    onClick={() => void handleStatusChange(selectedEvent, 'SCHEDULED')}
                    disabled={busyAction !== null}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium hover:bg-slate-100 cursor-pointer"
                  >
                    Reopen
                  </button>
                )}
              </div>

              {canManage && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openEditEvent(selectedEvent)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium hover:bg-slate-100 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(selectedEvent.seriesEventId)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white text-rose-700 text-xs font-medium hover:bg-rose-50 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Event Modal */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveEvent}
            className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-xl my-8 overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-display font-bold text-slate-900">
                {editingId ? 'Edit Calendar Event' : 'New Calendar Event'}
              </h3>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
                aria-label="Close form"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5 text-xs max-h-[72vh] overflow-y-auto">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Title *</label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={160}
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="e.g. Monthly Stock Count, LGU Permit Renewal"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Category</label>
                  <select
                    value={form.category}
                    onChange={(e) =>
                      setForm({ ...form, category: e.target.value as CalendarCategory })
                    }
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg bg-white"
                  >
                    {CALENDAR_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {formatCategoryLabel(c)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Priority</label>
                  <select
                    value={form.priority}
                    onChange={(e) =>
                      setForm({ ...form, priority: e.target.value as CalendarPriority })
                    }
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg bg-white"
                  >
                    {CALENDAR_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Reminder</label>
                  <select
                    value={form.reminderMinutesBefore}
                    onChange={(e) =>
                      setForm({ ...form, reminderMinutesBefore: Number(e.target.value) })
                    }
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg bg-white"
                  >
                    {REMINDER_OPTIONS.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Branch</label>
                  <select
                    value={form.branchId}
                    onChange={(e) => setForm({ ...form, branchId: e.target.value })}
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg bg-white"
                  >
                    {user.role === 'OWNER' && <option value="">All Branches / HQ</option>}
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Assign Staff</label>
                  <select
                    value={form.assignedUserId}
                    onChange={(e) => setForm({ ...form, assignedUserId: e.target.value })}
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {assignableUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName} ({u.role})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Start Date *</label>
                  <input
                    type="date"
                    required
                    value={form.startDate}
                    onChange={(e) => {
                      const next = e.target.value;
                      setForm({
                        ...form,
                        startDate: next,
                        endDate: form.endDate < next ? next : form.endDate,
                      });
                    }}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">End Date *</label>
                  <input
                    type="date"
                    required
                    min={form.startDate}
                    value={form.endDate}
                    onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.allDay}
                    onChange={(e) => setForm({ ...form, allDay: e.target.checked })}
                    className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                  All-day event
                </label>

                <div className="flex items-center gap-2">
                  <span className="text-slate-500">Timezone:</span>
                  <select
                    value={form.timezone}
                    onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                    className="px-2 py-1 border border-slate-200 rounded-md bg-white text-xs"
                  >
                    {TIMEZONE_OPTIONS.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {!form.allDay && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Start Time</label>
                    <input
                      type="time"
                      value={form.startTime}
                      onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">End Time</label>
                    <input
                      type="time"
                      value={form.endTime}
                      onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Repeat</label>
                  <select
                    value={form.recurrenceRule}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        recurrenceRule: e.target.value as CalendarRecurrenceRule,
                      })
                    }
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg bg-white"
                  >
                    {CALENDAR_RECURRENCE_RULES.map((r) => (
                      <option key={r} value={r}>
                        {formatRecurrenceLabel(r, 1)}
                      </option>
                    ))}
                  </select>
                </div>
                {form.recurrenceRule !== 'NONE' && (
                  <>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Every (N)</label>
                      <input
                        type="number"
                        min={1}
                        max={365}
                        value={form.recurrenceInterval}
                        onChange={(e) =>
                          setForm({ ...form, recurrenceInterval: Number(e.target.value) || 1 })
                        }
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Until Date</label>
                      <input
                        type="date"
                        min={form.startDate}
                        value={form.recurrenceUntil}
                        onChange={(e) => setForm({ ...form, recurrenceUntil: e.target.value })}
                        className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                      />
                    </div>
                  </>
                )}
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Notes / Checklist</label>
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Optional instructions, documents needed, or follow-up steps..."
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === 'save'}
                className="px-4 py-2 rounded-lg bg-teal-600 text-white text-xs font-semibold hover:bg-teal-700 disabled:opacity-50 cursor-pointer"
              >
                {busyAction === 'save'
                  ? 'Saving...'
                  : editingId
                  ? 'Save Changes'
                  : 'Create Event'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
