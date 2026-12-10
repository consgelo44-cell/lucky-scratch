export type CalendarCategory =
  | 'OPERATION'
  | 'FINANCE'
  | 'INVENTORY'
  | 'PERMIT'
  | 'MAINTENANCE'
  | 'MEETING'
  | 'REMINDER';

export type CalendarPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export type CalendarStatus = 'SCHEDULED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

export type CalendarRecurrenceRule =
  | 'NONE'
  | 'DAILY'
  | 'WEEKLY'
  | 'BIWEEKLY'
  | 'MONTHLY'
  | 'YEARLY';

export type CalendarViewMode = 'day' | 'week' | 'month' | 'year' | 'agenda';

export type CalendarDueState = 'OVERDUE' | 'TODAY' | 'UPCOMING' | 'COMPLETED' | 'CANCELLED';

export const DEFAULT_BUSINESS_TIMEZONE = 'Asia/Manila';

export const CALENDAR_CATEGORIES: readonly CalendarCategory[] = [
  'OPERATION',
  'FINANCE',
  'INVENTORY',
  'PERMIT',
  'MAINTENANCE',
  'MEETING',
  'REMINDER',
] as const;

export const CALENDAR_PRIORITIES: readonly CalendarPriority[] = [
  'LOW',
  'MEDIUM',
  'HIGH',
  'URGENT',
] as const;

export const CALENDAR_STATUSES: readonly CalendarStatus[] = [
  'SCHEDULED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;

export const CALENDAR_RECURRENCE_RULES: readonly CalendarRecurrenceRule[] = [
  'NONE',
  'DAILY',
  'WEEKLY',
  'BIWEEKLY',
  'MONTHLY',
  'YEARLY',
] as const;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function isValidTimeHHMM(value: string): boolean {
  return TIME_HHMM_RE.test(value);
}

export function isValidTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string' || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function parseIsoDateUtc(iso: string): Date {
  const match = ISO_DATE_RE.exec(iso);
  if (!match) {
    throw new Error(`Invalid ISO date: ${iso}`);
  }
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

export function formatUtcDateIso(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getTodayIsoInTimezone(
  tz: string = DEFAULT_BUSINESS_TIMEZONE,
  now: Date = new Date()
): string {
  try {
    const safeTz = isValidTimezone(tz) ? tz : DEFAULT_BUSINESS_TIMEZONE;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: safeTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to UTC date
  }
  return formatUtcDateIso(now);
}

export function diffDaysIso(startIso: string, endIso: string): number {
  const a = parseIsoDateUtc(startIso).getTime();
  const b = parseIsoDateUtc(endIso).getTime();
  return Math.round((b - a) / 86_400_000);
}

export function addDaysIso(iso: string, days: number): string {
  const dt = parseIsoDateUtc(iso);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatUtcDateIso(dt);
}

function daysInUtcMonth(year: number, monthIndexZero: number): number {
  return new Date(Date.UTC(year, monthIndexZero + 1, 0)).getUTCDate();
}

export function addMonthsIso(iso: string, months: number): string {
  const dt = parseIsoDateUtc(iso);
  const origDay = dt.getUTCDate();
  const totalMonths = dt.getUTCFullYear() * 12 + dt.getUTCMonth() + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const clampedDay = Math.min(origDay, daysInUtcMonth(targetYear, targetMonth));
  return formatUtcDateIso(new Date(Date.UTC(targetYear, targetMonth, clampedDay)));
}

export function addYearsIso(iso: string, years: number): string {
  return addMonthsIso(iso, years * 12);
}

export function buildOccurrenceKey(parentEventId: number, occurrenceStartDate: string): string {
  return `cal_occ:${parentEventId}:${occurrenceStartDate}`;
}

export function buildPermitOccurrenceKey(permitId: number, validUntilIso: string): string {
  return `permit_renewal:${permitId}:${validUntilIso}`;
}

export interface ExpandRecurrenceParams {
  startDate: string;
  endDate: string;
  recurrenceRule: CalendarRecurrenceRule;
  recurrenceInterval?: number;
  recurrenceUntil?: string | null;
  rangeStart: string;
  rangeEnd: string;
  maxOccurrences?: number;
}

export interface ExpandedOccurrenceSpan {
  startDate: string;
  endDate: string;
  isVirtual: boolean;
}

/**
 * Expands a calendar event within `[rangeStart, rangeEnd]` safely using UTC date-only math.
 * Always preserves the event's original multi-day span and clamps month-end dates (e.g. Jan 31 -> Feb 28).
 */
export function expandRecurrenceDates(params: ExpandRecurrenceParams): ExpandedOccurrenceSpan[] {
  const {
    startDate,
    endDate,
    recurrenceRule,
    recurrenceUntil,
    rangeStart,
    rangeEnd,
    maxOccurrences = 180,
  } = params;

  if (
    !isValidIsoDate(startDate) ||
    !isValidIsoDate(endDate) ||
    !isValidIsoDate(rangeStart) ||
    !isValidIsoDate(rangeEnd) ||
    rangeEnd < rangeStart
  ) {
    return [];
  }

  const durationDays = Math.max(0, diffDaysIso(startDate, endDate));
  const interval = Math.max(1, Math.min(365, Math.floor(params.recurrenceInterval ?? 1)));
  const effectiveEnd =
    recurrenceUntil && isValidIsoDate(recurrenceUntil) && recurrenceUntil < rangeEnd
      ? recurrenceUntil
      : rangeEnd;

  if (recurrenceRule === 'NONE') {
    if (endDate >= rangeStart && startDate <= rangeEnd) {
      return [{ startDate, endDate, isVirtual: false }];
    }
    return [];
  }

  const results: ExpandedOccurrenceSpan[] = [];
  const seen = new Set<string>();
  let step = 0;
  const maxIterations = 2000;

  while (step < maxIterations && results.length < maxOccurrences) {
    let occStart: string;
    if (step === 0) {
      occStart = startDate;
    } else if (recurrenceRule === 'DAILY') {
      occStart = addDaysIso(startDate, step * interval);
    } else if (recurrenceRule === 'WEEKLY') {
      occStart = addDaysIso(startDate, step * 7 * interval);
    } else if (recurrenceRule === 'BIWEEKLY') {
      occStart = addDaysIso(startDate, step * 14 * interval);
    } else if (recurrenceRule === 'MONTHLY') {
      occStart = addMonthsIso(startDate, step * interval);
    } else {
      occStart = addYearsIso(startDate, step * interval);
    }

    if (occStart > effectiveEnd) break;
    const occEnd = durationDays > 0 ? addDaysIso(occStart, durationDays) : occStart;

    if (occEnd >= rangeStart && occStart <= rangeEnd && !seen.has(occStart)) {
      seen.add(occStart);
      results.push({
        startDate: occStart,
        endDate: occEnd,
        isVirtual: step > 0,
      });
    }
    step += 1;
  }

  return results;
}

const MONTH_NAMES_LONG = [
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

const MONTH_NAMES_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function getCalendarViewRange(
  mode: CalendarViewMode,
  anchorIso: string
): { startDate: string; endDate: string; label: string } {
  const safeAnchor = isValidIsoDate(anchorIso) ? anchorIso : getTodayIsoInTimezone();
  const dt = parseIsoDateUtc(safeAnchor);
  const year = dt.getUTCFullYear();
  const month = dt.getUTCMonth();

  if (mode === 'day') {
    const label = `${MONTH_NAMES_LONG[month]} ${dt.getUTCDate()}, ${year}`;
    return { startDate: safeAnchor, endDate: safeAnchor, label };
  }

  if (mode === 'week') {
    const dayOfWeek = dt.getUTCDay(); // 0 = Sun
    const startDate = addDaysIso(safeAnchor, -dayOfWeek);
    const endDate = addDaysIso(startDate, 6);
    const s = parseIsoDateUtc(startDate);
    const e = parseIsoDateUtc(endDate);
    const label =
      s.getUTCMonth() === e.getUTCMonth()
        ? `${MONTH_NAMES_SHORT[s.getUTCMonth()]} ${s.getUTCDate()} – ${e.getUTCDate()}, ${e.getUTCFullYear()}`
        : `${MONTH_NAMES_SHORT[s.getUTCMonth()]} ${s.getUTCDate()} – ${MONTH_NAMES_SHORT[e.getUTCMonth()]} ${e.getUTCDate()}, ${e.getUTCFullYear()}`;
    return { startDate, endDate, label };
  }

  if (mode === 'month') {
    const firstOfMonth = formatUtcDateIso(new Date(Date.UTC(year, month, 1)));
    const firstDow = parseIsoDateUtc(firstOfMonth).getUTCDay();
    const startDate = addDaysIso(firstOfMonth, -firstDow);
    const endDate = addDaysIso(startDate, 41);
    return {
      startDate,
      endDate,
      label: `${MONTH_NAMES_LONG[month]} ${year}`,
    };
  }

  if (mode === 'year') {
    return {
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      label: `${year}`,
    };
  }

  // agenda: anchor through +60 days
  const endDate = addDaysIso(safeAnchor, 60);
  const e = parseIsoDateUtc(endDate);
  return {
    startDate: safeAnchor,
    endDate,
    label: `${MONTH_NAMES_SHORT[month]} ${dt.getUTCDate()} – ${MONTH_NAMES_SHORT[e.getUTCMonth()]} ${e.getUTCDate()}, ${e.getUTCFullYear()}`,
  };
}

export function stepCalendarAnchor(
  mode: CalendarViewMode,
  anchorIso: string,
  direction: -1 | 1
): string {
  const safe = isValidIsoDate(anchorIso) ? anchorIso : getTodayIsoInTimezone();
  if (mode === 'day') return addDaysIso(safe, direction);
  if (mode === 'week') return addDaysIso(safe, direction * 7);
  if (mode === 'month') return addMonthsIso(safe, direction);
  if (mode === 'year') return addYearsIso(safe, direction);
  return addDaysIso(safe, direction * 30);
}

export function buildMonthGridDays(anchorIso: string): Array<{
  dateIso: string;
  dayNumber: number;
  inCurrentMonth: boolean;
}> {
  const safe = isValidIsoDate(anchorIso) ? anchorIso : getTodayIsoInTimezone();
  const dt = parseIsoDateUtc(safe);
  const year = dt.getUTCFullYear();
  const month = dt.getUTCMonth();
  const firstOfMonth = formatUtcDateIso(new Date(Date.UTC(year, month, 1)));
  const firstDow = parseIsoDateUtc(firstOfMonth).getUTCDay();
  const gridStart = addDaysIso(firstOfMonth, -firstDow);

  const cells: Array<{ dateIso: string; dayNumber: number; inCurrentMonth: boolean }> = [];
  for (let i = 0; i < 42; i += 1) {
    const dateIso = addDaysIso(gridStart, i);
    const cellDt = parseIsoDateUtc(dateIso);
    cells.push({
      dateIso,
      dayNumber: cellDt.getUTCDate(),
      inCurrentMonth: cellDt.getUTCMonth() === month && cellDt.getUTCFullYear() === year,
    });
  }
  return cells;
}

export function classifyEventDueState(
  status: CalendarStatus,
  startDate: string,
  endDate: string,
  todayIso: string
): CalendarDueState {
  if (status === 'COMPLETED') return 'COMPLETED';
  if (status === 'CANCELLED') return 'CANCELLED';
  if (endDate < todayIso) return 'OVERDUE';
  if (startDate <= todayIso && endDate >= todayIso) return 'TODAY';
  return 'UPCOMING';
}

export function formatCategoryLabel(category: CalendarCategory): string {
  switch (category) {
    case 'OPERATION':
      return 'Operations';
    case 'FINANCE':
      return 'Finance';
    case 'INVENTORY':
      return 'Inventory';
    case 'PERMIT':
      return 'Permit & Legal';
    case 'MAINTENANCE':
      return 'Maintenance';
    case 'MEETING':
      return 'Meeting';
    case 'REMINDER':
      return 'Reminder';
  }
}

export function formatRecurrenceLabel(rule: CalendarRecurrenceRule, interval = 1): string {
  if (rule === 'NONE') return 'One-time';
  if (interval <= 1) {
    switch (rule) {
      case 'DAILY':
        return 'Daily';
      case 'WEEKLY':
        return 'Weekly';
      case 'BIWEEKLY':
        return 'Every 2 weeks';
      case 'MONTHLY':
        return 'Monthly';
      case 'YEARLY':
        return 'Yearly';
    }
  }
  const unit =
    rule === 'DAILY'
      ? 'days'
      : rule === 'WEEKLY'
      ? 'weeks'
      : rule === 'BIWEEKLY'
      ? 'bi-weeks'
      : rule === 'MONTHLY'
      ? 'months'
      : 'years';
  return `Every ${interval} ${unit}`;
}
