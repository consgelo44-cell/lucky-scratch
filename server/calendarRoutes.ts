import type { DatabaseSync } from 'node:sqlite';
import type { Express, Response } from 'express';
import { z, ZodError } from 'zod';
import { runInTransaction, type AppDatabase } from './db.ts';
import { broadcastAppEvent } from './events.ts';
import {
  assertBranchAccess,
  createAuthMiddleware,
  requireRole,
  userCanAccessBranch,
  writeAuditLog,
  type AuthedRequest,
} from './security.ts';
import { buildCsvReport } from '../src/shared/businessLogic.ts';
import {
  addDaysIso,
  buildOccurrenceKey,
  buildPermitOccurrenceKey,
  CALENDAR_CATEGORIES,
  CALENDAR_PRIORITIES,
  CALENDAR_RECURRENCE_RULES,
  CALENDAR_STATUSES,
  classifyEventDueState,
  DEFAULT_BUSINESS_TIMEZONE,
  diffDaysIso,
  expandRecurrenceDates,
  getTodayIsoInTimezone,
  isValidIsoDate,
  isValidTimeHHMM,
  isValidTimezone,
  type CalendarCategory,
  type CalendarDueState,
  type CalendarPriority,
  type CalendarRecurrenceRule,
  type CalendarStatus,
} from '../src/shared/calendarHelpers.ts';

interface CalendarEventRow {
  id: number;
  title: string;
  description: string;
  category: CalendarCategory;
  priority: CalendarPriority;
  status: CalendarStatus;
  branch_id: number | null;
  branch_name: string | null;
  assigned_user_id: number | null;
  assigned_user_name: string | null;
  start_date: string;
  end_date: string;
  start_time: string | null;
  end_time: string | null;
  all_day: number;
  timezone: string;
  recurrence_rule: CalendarRecurrenceRule;
  recurrence_interval: number;
  recurrence_until: string | null;
  parent_event_id: number | null;
  occurrence_key: string | null;
  source_table: string | null;
  source_id: number | null;
  reminder_minutes_before: number;
  reminder_sent_at: string | null;
  completed_at: string | null;
  completed_by_user_id: number | null;
  created_by_user_id: number | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface CalendarEventDto {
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
  occurrenceKey: string | null;
  sourceTable: string | null;
  sourceId: number | null;
  reminderMinutesBefore: number;
  reminderSentAt: string | null;
  completedAt: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

const categoryEnum = z.enum(CALENDAR_CATEGORIES as [CalendarCategory, ...CalendarCategory[]]);
const priorityEnum = z.enum(CALENDAR_PRIORITIES as [CalendarPriority, ...CalendarPriority[]]);
const statusEnum = z.enum(CALENDAR_STATUSES as [CalendarStatus, ...CalendarStatus[]]);
const recurrenceEnum = z.enum(
  CALENDAR_RECURRENCE_RULES as [CalendarRecurrenceRule, ...CalendarRecurrenceRule[]]
);

const createEventSchema = z
  .object({
    title: z.string().trim().min(2, 'Title must be at least 2 characters.').max(160),
    description: z.string().trim().max(2000).optional().default(''),
    category: categoryEnum.optional().default('OPERATION'),
    priority: priorityEnum.optional().default('MEDIUM'),
    status: statusEnum.optional().default('SCHEDULED'),
    branchId: z.number().int().positive().nullable().optional().default(null),
    assignedUserId: z.number().int().positive().nullable().optional().default(null),
    startDate: z.string().refine(isValidIsoDate, 'Invalid start date (YYYY-MM-DD).'),
    endDate: z.string().refine(isValidIsoDate, 'Invalid end date (YYYY-MM-DD).').optional(),
    startTime: z
      .string()
      .nullable()
      .optional()
      .refine((v) => !v || isValidTimeHHMM(v), 'Invalid start time (HH:MM).'),
    endTime: z
      .string()
      .nullable()
      .optional()
      .refine((v) => !v || isValidTimeHHMM(v), 'Invalid end time (HH:MM).'),
    allDay: z.boolean().optional().default(true),
    timezone: z
      .string()
      .trim()
      .optional()
      .default(DEFAULT_BUSINESS_TIMEZONE)
      .refine(isValidTimezone, 'Invalid IANA timezone.'),
    recurrenceRule: recurrenceEnum.optional().default('NONE'),
    recurrenceInterval: z.number().int().min(1).max(365).optional().default(1),
    recurrenceUntil: z
      .string()
      .nullable()
      .optional()
      .refine((v) => !v || isValidIsoDate(v), 'Invalid recurrence end date (YYYY-MM-DD).'),
    reminderMinutesBefore: z.number().int().min(0).max(43200).optional().default(1440),
    occurrenceKey: z.string().trim().min(3).max(160).optional(),
  })
  .refine((d) => !d.endDate || d.endDate >= d.startDate, {
    message: 'End date cannot be earlier than start date.',
    path: ['endDate'],
  })
  .refine((d) => !d.recurrenceUntil || d.recurrenceUntil >= d.startDate, {
    message: 'Recurrence end date cannot be earlier than start date.',
    path: ['recurrenceUntil'],
  });

const updateEventSchema = z
  .object({
    title: z.string().trim().min(2).max(160).optional(),
    description: z.string().trim().max(2000).optional(),
    category: categoryEnum.optional(),
    priority: priorityEnum.optional(),
    status: statusEnum.optional(),
    branchId: z.number().int().positive().nullable().optional(),
    assignedUserId: z.number().int().positive().nullable().optional(),
    startDate: z.string().refine(isValidIsoDate, 'Invalid start date.').optional(),
    endDate: z.string().refine(isValidIsoDate, 'Invalid end date.').optional(),
    startTime: z
      .string()
      .nullable()
      .optional()
      .refine((v) => !v || isValidTimeHHMM(v), 'Invalid start time (HH:MM).'),
    endTime: z
      .string()
      .nullable()
      .optional()
      .refine((v) => !v || isValidTimeHHMM(v), 'Invalid end time (HH:MM).'),
    allDay: z.boolean().optional(),
    timezone: z
      .string()
      .trim()
      .refine(isValidTimezone, 'Invalid IANA timezone.')
      .optional(),
    recurrenceRule: recurrenceEnum.optional(),
    recurrenceInterval: z.number().int().min(1).max(365).optional(),
    recurrenceUntil: z
      .string()
      .nullable()
      .optional()
      .refine((v) => !v || isValidIsoDate(v), 'Invalid recurrence end date.'),
    reminderMinutesBefore: z.number().int().min(0).max(43200).optional(),
  })
  .refine((d) => !(d.startDate && d.endDate) || d.endDate >= d.startDate, {
    message: 'End date cannot be earlier than start date.',
    path: ['endDate'],
  });

const completeOccurrenceSchema = z.object({
  occurrenceDate: z.string().refine(isValidIsoDate, 'Invalid occurrenceDate (YYYY-MM-DD).'),
  status: statusEnum.optional().default('COMPLETED'),
});

function formatZodError(err: ZodError): string {
  const first = err.issues[0];
  return first ? first.message : 'Invalid request payload.';
}

function mapRowToDto(
  row: CalendarEventRow,
  todayIso: string,
  override?: { startDate: string; endDate: string; isVirtual: boolean }
): CalendarEventDto {
  const startDate = override ? override.startDate : row.start_date;
  const endDate = override ? override.endDate : row.end_date;
  const isVirtual = override ? override.isVirtual : false;
  const effectiveStatus: CalendarStatus = isVirtual ? 'SCHEDULED' : row.status;
  return {
    id: row.id,
    occurrenceId: isVirtual ? `${row.id}:${startDate}` : String(row.id),
    isVirtual,
    seriesEventId: row.parent_event_id ?? row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    priority: row.priority,
    status: effectiveStatus,
    dueState: classifyEventDueState(effectiveStatus, startDate, endDate, todayIso),
    branchId: row.branch_id,
    branchName: row.branch_name,
    assignedUserId: row.assigned_user_id,
    assignedUserName: row.assigned_user_name,
    startDate,
    endDate,
    startTime: row.start_time,
    endTime: row.end_time,
    allDay: row.all_day === 1,
    timezone: row.timezone || DEFAULT_BUSINESS_TIMEZONE,
    recurrenceRule: row.recurrence_rule,
    recurrenceInterval: row.recurrence_interval,
    recurrenceUntil: row.recurrence_until,
    parentEventId: row.parent_event_id,
    occurrenceKey: row.occurrence_key,
    sourceTable: row.source_table,
    sourceId: row.source_id,
    reminderMinutesBefore: row.reminder_minutes_before,
    reminderSentAt: row.reminder_sent_at,
    completedAt: isVirtual ? null : row.completed_at,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function insertDedupNotification(
  sqlite: DatabaseSync,
  params: {
    branchId: number | null;
    severity: 'INFO' | 'WARNING' | 'CRITICAL';
    category: string;
    dedupKey: string;
    title: string;
    message: string;
  }
): boolean {
  const existing = sqlite
    .prepare(
      `SELECT id FROM notifications
       WHERE dedup_key = ?
         AND created_at >= datetime('now', '-24 hours')
       LIMIT 1`
    )
    .get(params.dedupKey) as { id: number } | undefined;
  if (existing) return false;

  sqlite
    .prepare(
      `INSERT INTO notifications (branch_id, severity, category, dedup_key, title, message)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.branchId,
      params.severity,
      params.category,
      params.dedupKey,
      params.title,
      params.message
    );
  return true;
}

/**
 * Idempotently syncs legal permit expirations from `legal_authorizations` into `calendar_events`.
 * Uses deterministic `occurrence_key = permit_renewal:<id>:<valid_until>` so duplicates are impossible.
 */
export function syncPermitRenewalsToCalendar(
  sqlite: DatabaseSync,
  opts?: { branchIds?: number[] | null; actorUserId?: number | null }
): { scanned: number; created: number; skipped: number } {
  let sql = `
    SELECT la.id, la.branch_id, la.title, la.issuing_authority, la.reference_number, la.valid_until, la.status,
           b.name as branch_name
    FROM legal_authorizations la
    LEFT JOIN branches b ON b.id = la.branch_id
    WHERE la.status IN ('VERIFIED', 'DRAFT')
      AND la.valid_until IS NOT NULL
      AND length(trim(la.valid_until)) >= 10
  `;
  const params: Array<number | string> = [];
  if (opts?.branchIds && opts.branchIds.length > 0) {
    sql += ` AND la.branch_id IN (${opts.branchIds.map(() => '?').join(',')})`;
    params.push(...opts.branchIds);
  }

  const permits = sqlite.prepare(sql).all(...params) as unknown as Array<{
    id: number;
    branch_id: number | null;
    title: string;
    issuing_authority: string;
    reference_number: string;
    valid_until: string;
    status: string;
    branch_name: string | null;
  }>;

  let created = 0;
  let skipped = 0;

  runInTransaction(sqlite, () => {
    const insertStmt = sqlite.prepare(`
      INSERT OR IGNORE INTO calendar_events (
        title, description, category, priority, status, branch_id,
        start_date, end_date, all_day, timezone,
        recurrence_rule, recurrence_interval, occurrence_key,
        source_table, source_id, reminder_minutes_before, created_by_user_id
      ) VALUES (?, ?, 'PERMIT', ?, 'SCHEDULED', ?, ?, ?, 1, ?, 'NONE', 1, ?, 'legal_authorizations', ?, 10080, ?)
    `);

    const todayIso = getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE);
    for (const p of permits) {
      const validUntilIso = String(p.valid_until).slice(0, 10);
      if (!isValidIsoDate(validUntilIso)) {
        skipped += 1;
        continue;
      }
      const key = buildPermitOccurrenceKey(p.id, validUntilIso);
      const daysLeft = diffDaysIso(todayIso, validUntilIso);
      const priority: CalendarPriority =
        daysLeft <= 7 ? 'URGENT' : daysLeft <= 30 ? 'HIGH' : 'MEDIUM';
      const title = `Permit Renewal: ${p.title}`;
      const desc = `Authority: ${p.issuing_authority} | Ref: ${p.reference_number}${
        p.branch_name ? ` | Branch: ${p.branch_name}` : ''
      }. Automatically synced from Legal Authorizations.`;

      const res = insertStmt.run(
        title,
        desc,
        priority,
        p.branch_id,
        validUntilIso,
        validUntilIso,
        DEFAULT_BUSINESS_TIMEZONE,
        key,
        p.id,
        opts?.actorUserId ?? null
      );
      if (Number(res.changes) > 0) {
        created += 1;
      } else {
        skipped += 1;
      }
    }
  });

  return { scanned: permits.length, created, skipped };
}

/**
 * Scans upcoming and overdue incomplete calendar events and emits deduplicated notifications.
 */
export function runCalendarReminderScan(
  sqlite: DatabaseSync,
  opts?: { branchIds?: number[] | null; now?: Date }
): { scanned: number; remindersSent: number; overdueAlerted: number } {
  const now = opts?.now ?? new Date();
  const todayIso = getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE, now);
  const horizonIso = addDaysIso(todayIso, 30);

  let sql = `
    SELECT ce.id, ce.title, ce.category, ce.priority, ce.status, ce.branch_id,
           ce.start_date, ce.end_date, ce.reminder_minutes_before, ce.reminder_sent_at,
           b.name as branch_name, u.full_name as assigned_user_name
    FROM calendar_events ce
    LEFT JOIN branches b ON b.id = ce.branch_id
    LEFT JOIN users u ON u.id = ce.assigned_user_id
    WHERE ce.status IN ('SCHEDULED', 'IN_PROGRESS')
      AND ce.start_date <= ?
  `;
  const params: Array<string | number> = [horizonIso];
  if (opts?.branchIds && opts.branchIds.length > 0) {
    sql += ` AND ce.branch_id IN (${opts.branchIds.map(() => '?').join(',')})`;
    params.push(...opts.branchIds);
  }

  const rows = sqlite.prepare(sql).all(...params) as unknown as Array<{
    id: number;
    title: string;
    category: CalendarCategory;
    priority: CalendarPriority;
    status: CalendarStatus;
    branch_id: number | null;
    start_date: string;
    end_date: string;
    reminder_minutes_before: number;
    reminder_sent_at: string | null;
    branch_name: string | null;
    assigned_user_name: string | null;
  }>;

  let remindersSent = 0;
  let overdueAlerted = 0;
  const markSentStmt = sqlite.prepare(
    `UPDATE calendar_events SET reminder_sent_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
  );

  runInTransaction(sqlite, () => {
    for (const ev of rows) {
      const dueState = classifyEventDueState(ev.status, ev.start_date, ev.end_date, todayIso);
      const assigneeNote = ev.assigned_user_name ? ` (Assigned: ${ev.assigned_user_name})` : '';
      const branchNote = ev.branch_name ? ` [${ev.branch_name}]` : ' [All Branches]';

      if (dueState === 'OVERDUE') {
        const inserted = insertDedupNotification(sqlite, {
          branchId: ev.branch_id,
          severity: ev.priority === 'URGENT' || ev.category === 'PERMIT' ? 'CRITICAL' : 'WARNING',
          category: 'CALENDAR',
          dedupKey: `cal_overdue:${ev.id}:${todayIso}`,
          title: `Overdue Task: ${ev.title}`,
          message: `Scheduled for ${ev.start_date}${branchNote}${assigneeNote}. Mark completed or reschedule.`,
        });
        if (inserted) {
          overdueAlerted += 1;
          remindersSent += 1;
          markSentStmt.run(ev.id);
        }
        continue;
      }

      if (ev.reminder_minutes_before <= 0) continue;
      const leadDays = Math.max(0, Math.ceil(ev.reminder_minutes_before / 1440));
      const daysUntil = diffDaysIso(todayIso, ev.start_date);
      if (daysUntil <= leadDays && !ev.reminder_sent_at) {
        const whenText =
          daysUntil === 0
            ? 'due today'
            : daysUntil === 1
            ? 'due tomorrow'
            : `due in ${daysUntil} days (${ev.start_date})`;
        const inserted = insertDedupNotification(sqlite, {
          branchId: ev.branch_id,
          severity: ev.category === 'PERMIT' || ev.priority === 'URGENT' ? 'WARNING' : 'INFO',
          category: 'CALENDAR',
          dedupKey: `cal_rem:${ev.id}:${ev.start_date}`,
          title: `Upcoming Reminder: ${ev.title}`,
          message: `${ev.category} task is ${whenText}${branchNote}${assigneeNote}.`,
        });
        if (inserted) {
          remindersSent += 1;
          markSentStmt.run(ev.id);
        }
      }
    }
  });

  return { scanned: rows.length, remindersSent, overdueAlerted };
}

function queryVisibleCalendarEvents(
  sqlite: DatabaseSync,
  req: AuthedRequest,
  opts: {
    startDate: string;
    endDate: string;
    branchIdFilter: number | null;
    categoryFilter: string | null;
    statusFilter: string | null;
    priorityFilter: string | null;
    assignedUserIdFilter: number | null;
    searchFilter: string | null;
    expand: boolean;
  }
): {
  events: CalendarEventDto[];
  todayIso: string;
  summary: {
    total: number;
    scheduled: number;
    inProgress: number;
    completed: number;
    cancelled: number;
    overdue: number;
    dueToday: number;
    permitsDueSoon: number;
  };
} {
  const user = req.authUser!;
  const todayIso = getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE);
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (opts.branchIdFilter !== null) {
    assertBranchAccess(user, opts.branchIdFilter);
    where.push(`ce.branch_id = ?`);
    params.push(opts.branchIdFilter);
  } else if (user.role !== 'OWNER' && !user.canViewConsolidated) {
    if (user.branchIds.length > 0) {
      where.push(
        `(ce.branch_id IN (${user.branchIds.map(() => '?').join(',')}) OR ce.assigned_user_id = ?)`
      );
      params.push(...user.branchIds, user.id);
    } else {
      where.push(`ce.assigned_user_id = ?`);
      params.push(user.id);
    }
  }

  // Include either events overlapping [startDate, endDate] OR recurring parent rules starting on/before endDate
  where.push(
    `((ce.end_date >= ? AND ce.start_date <= ?) OR (ce.recurrence_rule != 'NONE' AND ce.start_date <= ? AND (ce.recurrence_until IS NULL OR ce.recurrence_until >= ?)))`
  );
  params.push(opts.startDate, opts.endDate, opts.endDate, opts.startDate);

  if (opts.categoryFilter && CALENDAR_CATEGORIES.includes(opts.categoryFilter as CalendarCategory)) {
    where.push(`ce.category = ?`);
    params.push(opts.categoryFilter);
  }
  if (opts.priorityFilter && CALENDAR_PRIORITIES.includes(opts.priorityFilter as CalendarPriority)) {
    where.push(`ce.priority = ?`);
    params.push(opts.priorityFilter);
  }
  if (opts.assignedUserIdFilter !== null) {
    where.push(`ce.assigned_user_id = ?`);
    params.push(opts.assignedUserIdFilter);
  }
  if (opts.searchFilter) {
    const like = `%${opts.searchFilter.toLowerCase()}%`;
    where.push(`(lower(ce.title) LIKE ? OR lower(ce.description) LIKE ?)`);
    params.push(like, like);
  }

  const sql = `
    SELECT ce.*,
           b.name as branch_name,
           au.full_name as assigned_user_name,
           cu.full_name as created_by_name
    FROM calendar_events ce
    LEFT JOIN branches b ON b.id = ce.branch_id
    LEFT JOIN users au ON au.id = ce.assigned_user_id
    LEFT JOIN users cu ON cu.id = ce.created_by_user_id
    WHERE ${where.join(' AND ')}
    ORDER BY ce.start_date ASC, COALESCE(ce.start_time, '00:00') ASC, ce.id ASC
  `;

  const rows = sqlite.prepare(sql).all(...params) as unknown as CalendarEventRow[];

  // Track materialized child occurrences so we never emit a duplicate virtual occurrence
  const materializedKeys = new Set<string>();
  for (const r of rows) {
    if (r.occurrence_key) {
      materializedKeys.add(r.occurrence_key);
    }
  }

  const expanded: CalendarEventDto[] = [];
  for (const row of rows) {
    if (!opts.expand || row.recurrence_rule === 'NONE' || row.parent_event_id !== null) {
      if (row.end_date >= opts.startDate && row.start_date <= opts.endDate) {
        expanded.push(mapRowToDto(row, todayIso));
      }
      continue;
    }

    const spans = expandRecurrenceDates({
      startDate: row.start_date,
      endDate: row.end_date,
      recurrenceRule: row.recurrence_rule,
      recurrenceInterval: row.recurrence_interval,
      recurrenceUntil: row.recurrence_until,
      rangeStart: opts.startDate,
      rangeEnd: opts.endDate,
    });

    for (const span of spans) {
      if (span.isVirtual) {
        const key = buildOccurrenceKey(row.id, span.startDate);
        if (materializedKeys.has(key)) continue;
      }
      expanded.push(mapRowToDto(row, todayIso, span));
    }
  }

  // Sort chronologically after expansion
  expanded.sort((a, b) => {
    if (a.startDate !== b.startDate) return a.startDate.localeCompare(b.startDate);
    const ta = a.startTime ?? '00:00';
    const tb = b.startTime ?? '00:00';
    if (ta !== tb) return ta.localeCompare(tb);
    return a.id - b.id;
  });

  // Compute summary over all events matching non-status filters
  const summary = {
    total: expanded.length,
    scheduled: 0,
    inProgress: 0,
    completed: 0,
    cancelled: 0,
    overdue: 0,
    dueToday: 0,
    permitsDueSoon: 0,
  };
  const permitHorizon = addDaysIso(todayIso, 30);

  for (const ev of expanded) {
    if (ev.status === 'SCHEDULED') summary.scheduled += 1;
    else if (ev.status === 'IN_PROGRESS') summary.inProgress += 1;
    else if (ev.status === 'COMPLETED') summary.completed += 1;
    else if (ev.status === 'CANCELLED') summary.cancelled += 1;

    if (ev.dueState === 'OVERDUE') summary.overdue += 1;
    if (ev.dueState === 'TODAY') summary.dueToday += 1;
    if (
      ev.category === 'PERMIT' &&
      ev.status !== 'COMPLETED' &&
      ev.status !== 'CANCELLED' &&
      ev.startDate <= permitHorizon
    ) {
      summary.permitsDueSoon += 1;
    }
  }

  let finalEvents = expanded;
  if (opts.statusFilter === 'OVERDUE') {
    finalEvents = expanded.filter((e) => e.dueState === 'OVERDUE');
  } else if (opts.statusFilter === 'TODAY') {
    finalEvents = expanded.filter((e) => e.dueState === 'TODAY');
  } else if (opts.statusFilter && CALENDAR_STATUSES.includes(opts.statusFilter as CalendarStatus)) {
    finalEvents = expanded.filter((e) => e.status === opts.statusFilter);
  }

  return { events: finalEvents, todayIso, summary };
}

export function registerCalendarRoutes(app: Express, appDb: AppDatabase): void {
  const { sqlite } = appDb;
  const requireAuth = createAuthMiddleware(sqlite);

  app.get('/api/calendar/events', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const todayIso = getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE);
      const rawStart = typeof req.query.startDate === 'string' ? req.query.startDate.trim() : '';
      const rawEnd = typeof req.query.endDate === 'string' ? req.query.endDate.trim() : '';
      const startDate = isValidIsoDate(rawStart) ? rawStart : addDaysIso(todayIso, -30);
      const endDate = isValidIsoDate(rawEnd) ? rawEnd : addDaysIso(todayIso, 60);

      if (endDate < startDate) {
        return res.status(400).json({ error: 'endDate cannot be earlier than startDate.' });
      }
      if (diffDaysIso(startDate, endDate) > 420) {
        return res.status(400).json({ error: 'Date range cannot exceed 420 days.' });
      }

      const branchIdFilter =
        typeof req.query.branchId === 'string' && req.query.branchId.trim() !== ''
          ? Number(req.query.branchId)
          : null;
      if (branchIdFilter !== null && (!Number.isInteger(branchIdFilter) || branchIdFilter <= 0)) {
        return res.status(400).json({ error: 'Invalid branchId parameter.' });
      }

      const assignedUserIdFilter =
        typeof req.query.assignedUserId === 'string' && req.query.assignedUserId.trim() !== ''
          ? Number(req.query.assignedUserId)
          : null;
      if (
        assignedUserIdFilter !== null &&
        (!Number.isInteger(assignedUserIdFilter) || assignedUserIdFilter <= 0)
      ) {
        return res.status(400).json({ error: 'Invalid assignedUserId parameter.' });
      }

      const expand = req.query.expand !== 'false';
      const result = queryVisibleCalendarEvents(sqlite, req, {
        startDate,
        endDate,
        branchIdFilter,
        categoryFilter:
          typeof req.query.category === 'string' && req.query.category.trim() !== ''
            ? req.query.category.trim().toUpperCase()
            : null,
        statusFilter:
          typeof req.query.status === 'string' && req.query.status.trim() !== ''
            ? req.query.status.trim().toUpperCase()
            : null,
        priorityFilter:
          typeof req.query.priority === 'string' && req.query.priority.trim() !== ''
            ? req.query.priority.trim().toUpperCase()
            : null,
        assignedUserIdFilter,
        searchFilter:
          typeof req.query.search === 'string' && req.query.search.trim() !== ''
            ? req.query.search.trim()
            : null,
        expand,
      });

      // Return assignable active users scoped by caller role
      let assignableUsers: Array<{ id: number; fullName: string; role: string; email: string }> = [];
      if (user.role === 'OWNER') {
        assignableUsers = sqlite
          .prepare(
            `SELECT id, full_name as fullName, role, email
             FROM users
             WHERE is_active = 1
             ORDER BY role ASC, full_name ASC`
          )
          .all() as unknown as Array<{ id: number; fullName: string; role: string; email: string }>;
      } else if (user.role === 'MANAGER' && user.branchIds.length > 0) {
        assignableUsers = sqlite
          .prepare(
            `SELECT DISTINCT u.id, u.full_name as fullName, u.role, u.email
             FROM users u
             LEFT JOIN user_branches ub ON ub.user_id = u.id
             WHERE u.is_active = 1
               AND (u.id = ? OR ub.branch_id IN (${user.branchIds.map(() => '?').join(',')}))
             ORDER BY u.full_name ASC`
          )
          .all(user.id, ...user.branchIds) as unknown as Array<{
          id: number;
          fullName: string;
          role: string;
          email: string;
        }>;
      }

      return res.json({
        startDate,
        endDate,
        todayIso: result.todayIso,
        timezone: DEFAULT_BUSINESS_TIMEZONE,
        summary: result.summary,
        events: result.events,
        assignableUsers,
      });
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
      return res.status(status).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/calendar/events',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const parsed = createEventSchema.parse(req.body);
        const endDate = parsed.endDate ?? parsed.startDate;

        // Branch scoping: MANAGER must assign one of their branches
        let targetBranchId = parsed.branchId ?? null;
        if (user.role === 'MANAGER') {
          if (targetBranchId === null) {
            targetBranchId = user.branchIds[0] ?? null;
          }
          if (targetBranchId === null) {
            return res.status(403).json({ error: 'No branch assigned to your account.' });
          }
          assertBranchAccess(user, targetBranchId);
        } else if (targetBranchId !== null) {
          const br = sqlite.prepare(`SELECT id FROM branches WHERE id = ?`).get(targetBranchId);
          if (!br) {
            return res.status(404).json({ error: 'Branch not found.' });
          }
        }

        if (parsed.assignedUserId !== null) {
          const assignee = sqlite
            .prepare(`SELECT id, is_active FROM users WHERE id = ?`)
            .get(parsed.assignedUserId) as { id: number; is_active: number } | undefined;
          if (!assignee || assignee.is_active !== 1) {
            return res.status(400).json({ error: 'Assigned user not found or inactive.' });
          }
        }

        if (parsed.occurrenceKey) {
          const dup = sqlite
            .prepare(`SELECT id FROM calendar_events WHERE occurrence_key = ?`)
            .get(parsed.occurrenceKey) as { id: number } | undefined;
          if (dup) {
            return res.status(409).json({
              error: 'A calendar event with this occurrenceKey already exists.',
              existingId: dup.id,
            });
          }
        }

        const startTime = parsed.allDay ? null : parsed.startTime ?? null;
        const endTime = parsed.allDay ? null : parsed.endTime ?? null;
        const completedAt = parsed.status === 'COMPLETED' ? new Date().toISOString() : null;
        const completedBy = parsed.status === 'COMPLETED' ? user.id : null;

        const createdId = runInTransaction(sqlite, () => {
          const info = sqlite
            .prepare(
              `INSERT INTO calendar_events (
                title, description, category, priority, status,
                branch_id, assigned_user_id,
                start_date, end_date, start_time, end_time, all_day, timezone,
                recurrence_rule, recurrence_interval, recurrence_until,
                occurrence_key, reminder_minutes_before,
                completed_at, completed_by_user_id, created_by_user_id
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              parsed.title,
              parsed.description,
              parsed.category,
              parsed.priority,
              parsed.status,
              targetBranchId,
              parsed.assignedUserId ?? null,
              parsed.startDate,
              endDate,
              startTime,
              endTime,
              parsed.allDay ? 1 : 0,
              parsed.timezone,
              parsed.recurrenceRule,
              parsed.recurrenceInterval,
              parsed.recurrenceRule === 'NONE' ? null : parsed.recurrenceUntil ?? null,
              parsed.occurrenceKey ?? null,
              parsed.reminderMinutesBefore,
              completedAt,
              completedBy,
              user.id
            );

          const id = Number(info.lastInsertRowid);
          writeAuditLog(sqlite, {
            userId: user.id,
            branchId: targetBranchId,
            action: 'CALENDAR_EVENT_CREATED',
            entityType: 'calendar_events',
            entityId: id,
            details: `Created ${parsed.category} event "${parsed.title}" (${parsed.startDate}, recurrence=${parsed.recurrenceRule})`,
          });
          return id;
        });

        const row = sqlite
          .prepare(
            `SELECT ce.*, b.name as branch_name, au.full_name as assigned_user_name, cu.full_name as created_by_name
             FROM calendar_events ce
             LEFT JOIN branches b ON b.id = ce.branch_id
             LEFT JOIN users au ON au.id = ce.assigned_user_id
             LEFT JOIN users cu ON cu.id = ce.created_by_user_id
             WHERE ce.id = ?`
          )
          .get(createdId) as unknown as CalendarEventRow;

        broadcastAppEvent(['system'], '/api/calendar/events');
        return res.status(201).json({
          event: mapRowToDto(row, getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE)),
        });
      } catch (err) {
        if (err instanceof ZodError) {
          return res.status(400).json({ error: formatZodError(err) });
        }
        const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
        return res.status(status).json({ error: (err as Error).message });
      }
    }
  );

  app.patch('/api/calendar/events/:id', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const user = req.authUser!;
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid event ID.' });
      }

      const existing = sqlite
        .prepare(`SELECT * FROM calendar_events WHERE id = ?`)
        .get(id) as unknown as CalendarEventRow | undefined;
      if (!existing) {
        return res.status(404).json({ error: 'Calendar event not found.' });
      }

      const parsed = updateEventSchema.parse(req.body);

      if (user.role === 'CASHIER') {
        if (existing.assigned_user_id !== user.id) {
          return res
            .status(403)
            .json({ error: 'Cashiers can only update status on tasks assigned to them.' });
        }
        const allowedKeys = Object.keys(parsed).filter(
          (k) => parsed[k as keyof typeof parsed] !== undefined
        );
        if (allowedKeys.some((k) => k !== 'status')) {
          return res.status(403).json({ error: 'Cashiers can only change task status.' });
        }
      } else if (user.role === 'MANAGER') {
        if (existing.branch_id === null || !userCanAccessBranch(user, existing.branch_id)) {
          if (existing.assigned_user_id !== user.id) {
            return res
              .status(403)
              .json({ error: 'Access denied: event belongs to another branch.' });
          }
        }
        if (parsed.branchId !== undefined) {
          if (parsed.branchId === null) {
            return res.status(403).json({ error: 'Managers cannot move events to HQ scope.' });
          }
          assertBranchAccess(user, parsed.branchId);
        }
      }

      const nextStart = parsed.startDate ?? existing.start_date;
      const nextEnd = parsed.endDate ?? existing.end_date;
      if (nextEnd < nextStart) {
        return res.status(400).json({ error: 'End date cannot be earlier than start date.' });
      }

      const nextAllDay = parsed.allDay !== undefined ? parsed.allDay : existing.all_day === 1;
      const nextStatus = parsed.status ?? existing.status;
      const nextRecRule = parsed.recurrenceRule ?? existing.recurrence_rule;
      const nextRecUntil =
        nextRecRule === 'NONE'
          ? null
          : parsed.recurrenceUntil !== undefined
          ? parsed.recurrenceUntil
          : existing.recurrence_until;

      const completedAt =
        nextStatus === 'COMPLETED'
          ? existing.completed_at ?? new Date().toISOString()
          : null;
      const completedBy =
        nextStatus === 'COMPLETED'
          ? existing.completed_by_user_id ?? user.id
          : null;

      runInTransaction(sqlite, () => {
        sqlite
          .prepare(
            `UPDATE calendar_events
             SET title = ?,
                 description = ?,
                 category = ?,
                 priority = ?,
                 status = ?,
                 branch_id = ?,
                 assigned_user_id = ?,
                 start_date = ?,
                 end_date = ?,
                 start_time = ?,
                 end_time = ?,
                 all_day = ?,
                 timezone = ?,
                 recurrence_rule = ?,
                 recurrence_interval = ?,
                 recurrence_until = ?,
                 reminder_minutes_before = ?,
                 completed_at = ?,
                 completed_by_user_id = ?,
                 updated_at = datetime('now')
             WHERE id = ?`
          )
          .run(
            parsed.title ?? existing.title,
            parsed.description ?? existing.description,
            parsed.category ?? existing.category,
            parsed.priority ?? existing.priority,
            nextStatus,
            parsed.branchId !== undefined ? parsed.branchId : existing.branch_id,
            parsed.assignedUserId !== undefined ? parsed.assignedUserId : existing.assigned_user_id,
            nextStart,
            nextEnd,
            nextAllDay ? null : parsed.startTime !== undefined ? parsed.startTime : existing.start_time,
            nextAllDay ? null : parsed.endTime !== undefined ? parsed.endTime : existing.end_time,
            nextAllDay ? 1 : 0,
            parsed.timezone ?? existing.timezone,
            nextRecRule,
            parsed.recurrenceInterval ?? existing.recurrence_interval,
            nextRecUntil,
            parsed.reminderMinutesBefore ?? existing.reminder_minutes_before,
            completedAt,
            completedBy,
            id
          );

        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: parsed.branchId !== undefined ? parsed.branchId : existing.branch_id,
          action: 'CALENDAR_EVENT_UPDATED',
          entityType: 'calendar_events',
          entityId: id,
          details: `Updated event "${parsed.title ?? existing.title}" (status=${nextStatus})`,
        });
      });

      const updated = sqlite
        .prepare(
          `SELECT ce.*, b.name as branch_name, au.full_name as assigned_user_name, cu.full_name as created_by_name
           FROM calendar_events ce
           LEFT JOIN branches b ON b.id = ce.branch_id
           LEFT JOIN users au ON au.id = ce.assigned_user_id
           LEFT JOIN users cu ON cu.id = ce.created_by_user_id
           WHERE ce.id = ?`
        )
        .get(id) as unknown as CalendarEventRow;

      broadcastAppEvent(['system'], '/api/calendar/events');
      return res.json({
        event: mapRowToDto(updated, getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE)),
      });
    } catch (err) {
      if (err instanceof ZodError) {
        return res.status(400).json({ error: formatZodError(err) });
      }
      const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
      return res.status(status).json({ error: (err as Error).message });
    }
  });

  /**
   * Materializes & updates a single occurrence of a recurring event using a deterministic unique `occurrence_key`
   * so completing one occurrence never duplicates rows or alters the rest of the recurring series.
   */
  app.post(
    '/api/calendar/events/:id/complete-occurrence',
    requireAuth,
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const parentId = Number(req.params.id);
        if (!Number.isInteger(parentId) || parentId <= 0) {
          return res.status(400).json({ error: 'Invalid event ID.' });
        }

        const parent = sqlite
          .prepare(`SELECT * FROM calendar_events WHERE id = ?`)
          .get(parentId) as unknown as CalendarEventRow | undefined;
        if (!parent) {
          return res.status(404).json({ error: 'Parent calendar event not found.' });
        }

        if (user.role === 'CASHIER' && parent.assigned_user_id !== user.id) {
          return res.status(403).json({ error: 'Access denied.' });
        }
        if (
          user.role === 'MANAGER' &&
          (parent.branch_id === null || !userCanAccessBranch(user, parent.branch_id)) &&
          parent.assigned_user_id !== user.id
        ) {
          return res.status(403).json({ error: 'Access denied.' });
        }

        const parsed = completeOccurrenceSchema.parse(req.body);
        const occKey = buildOccurrenceKey(parent.id, parsed.occurrenceDate);
        const durationDays = Math.max(0, diffDaysIso(parent.start_date, parent.end_date));
        const occEndDate =
          durationDays > 0 ? addDaysIso(parsed.occurrenceDate, durationDays) : parsed.occurrenceDate;
        const completedAt = parsed.status === 'COMPLETED' ? new Date().toISOString() : null;
        const completedBy = parsed.status === 'COMPLETED' ? user.id : null;

        const targetId = runInTransaction(sqlite, () => {
          const existing = sqlite
            .prepare(`SELECT id FROM calendar_events WHERE occurrence_key = ?`)
            .get(occKey) as { id: number } | undefined;

          if (existing) {
            sqlite
              .prepare(
                `UPDATE calendar_events
                 SET status = ?, completed_at = ?, completed_by_user_id = ?, updated_at = datetime('now')
                 WHERE id = ?`
              )
              .run(parsed.status, completedAt, completedBy, existing.id);
            return existing.id;
          }

          const info = sqlite
            .prepare(
              `INSERT INTO calendar_events (
                title, description, category, priority, status,
                branch_id, assigned_user_id,
                start_date, end_date, start_time, end_time, all_day, timezone,
                recurrence_rule, recurrence_interval, parent_event_id, occurrence_key,
                reminder_minutes_before, completed_at, completed_by_user_id, created_by_user_id
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NONE', 1, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              parent.title,
              parent.description,
              parent.category,
              parent.priority,
              parsed.status,
              parent.branch_id,
              parent.assigned_user_id,
              parsed.occurrenceDate,
              occEndDate,
              parent.start_time,
              parent.end_time,
              parent.all_day,
              parent.timezone,
              parent.id,
              occKey,
              parent.reminder_minutes_before,
              completedAt,
              completedBy,
              user.id
            );

          const newId = Number(info.lastInsertRowid);
          writeAuditLog(sqlite, {
            userId: user.id,
            branchId: parent.branch_id,
            action: 'CALENDAR_OCCURRENCE_UPDATED',
            entityType: 'calendar_events',
            entityId: newId,
            details: `Marked occurrence ${parsed.occurrenceDate} of "${parent.title}" as ${parsed.status}`,
          });
          return newId;
        });

        const row = sqlite
          .prepare(
            `SELECT ce.*, b.name as branch_name, au.full_name as assigned_user_name, cu.full_name as created_by_name
             FROM calendar_events ce
             LEFT JOIN branches b ON b.id = ce.branch_id
             LEFT JOIN users au ON au.id = ce.assigned_user_id
             LEFT JOIN users cu ON cu.id = ce.created_by_user_id
             WHERE ce.id = ?`
          )
          .get(targetId) as unknown as CalendarEventRow;

        broadcastAppEvent(['system'], '/api/calendar/events');
        return res.json({
          event: mapRowToDto(row, getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE)),
        });
      } catch (err) {
        if (err instanceof ZodError) {
          return res.status(400).json({ error: formatZodError(err) });
        }
        const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
        return res.status(status).json({ error: (err as Error).message });
      }
    }
  );

  app.delete(
    '/api/calendar/events/:id',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
          return res.status(400).json({ error: 'Invalid event ID.' });
        }

        const existing = sqlite
          .prepare(`SELECT id, title, branch_id FROM calendar_events WHERE id = ?`)
          .get(id) as { id: number; title: string; branch_id: number | null } | undefined;
        if (!existing) {
          return res.status(404).json({ error: 'Calendar event not found.' });
        }

        if (user.role === 'MANAGER') {
          if (existing.branch_id === null || !userCanAccessBranch(user, existing.branch_id)) {
            return res
              .status(403)
              .json({ error: 'Access denied: cannot delete events outside your branch.' });
          }
        }

        runInTransaction(sqlite, () => {
          sqlite.prepare(`DELETE FROM calendar_events WHERE id = ?`).run(id);
          writeAuditLog(sqlite, {
            userId: user.id,
            branchId: existing.branch_id,
            action: 'CALENDAR_EVENT_DELETED',
            entityType: 'calendar_events',
            entityId: id,
            details: `Deleted calendar event "${existing.title}"`,
          });
        });

        broadcastAppEvent(['system'], '/api/calendar/events');
        return res.json({ deleted: true, id });
      } catch (err) {
        const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
        return res.status(status).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/calendar/sync-permits',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const branchIds = user.role === 'OWNER' ? null : user.branchIds;
        const result = syncPermitRenewalsToCalendar(sqlite, {
          branchIds,
          actorUserId: user.id,
        });
        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: branchIds?.[0] ?? null,
          action: 'CALENDAR_PERMITS_SYNCED',
          entityType: 'calendar_events',
          details: `Synced permit renewals: scanned=${result.scanned}, created=${result.created}, skipped=${result.skipped}`,
        });
        broadcastAppEvent(['system'], '/api/calendar/sync-permits');
        return res.json(result);
      } catch (err) {
        return res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.post(
    '/api/calendar/reminders/run',
    requireAuth,
    requireRole('OWNER', 'MANAGER'),
    (req: AuthedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const branchIds = user.role === 'OWNER' ? null : user.branchIds;
        const result = runCalendarReminderScan(sqlite, { branchIds });
        writeAuditLog(sqlite, {
          userId: user.id,
          branchId: branchIds?.[0] ?? null,
          action: 'CALENDAR_REMINDERS_RUN',
          entityType: 'calendar_events',
          details: `Ran calendar reminder scan: scanned=${result.scanned}, sent=${result.remindersSent}, overdue=${result.overdueAlerted}`,
        });
        if (result.remindersSent > 0) {
          broadcastAppEvent(['notifications', 'system'], '/api/calendar/reminders/run');
        }
        return res.json(result);
      } catch (err) {
        return res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.get('/api/calendar/export.csv', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const todayIso = getTodayIsoInTimezone(DEFAULT_BUSINESS_TIMEZONE);
      const rawStart = typeof req.query.startDate === 'string' ? req.query.startDate.trim() : '';
      const rawEnd = typeof req.query.endDate === 'string' ? req.query.endDate.trim() : '';
      const startDate = isValidIsoDate(rawStart) ? rawStart : addDaysIso(todayIso, -30);
      const endDate = isValidIsoDate(rawEnd) ? rawEnd : addDaysIso(todayIso, 60);
      const branchIdFilter =
        typeof req.query.branchId === 'string' && req.query.branchId.trim() !== ''
          ? Number(req.query.branchId)
          : null;

      const { events } = queryVisibleCalendarEvents(sqlite, req, {
        startDate,
        endDate,
        branchIdFilter:
          branchIdFilter !== null && Number.isInteger(branchIdFilter) && branchIdFilter > 0
            ? branchIdFilter
            : null,
        categoryFilter:
          typeof req.query.category === 'string' && req.query.category.trim() !== ''
            ? req.query.category.trim().toUpperCase()
            : null,
        statusFilter:
          typeof req.query.status === 'string' && req.query.status.trim() !== ''
            ? req.query.status.trim().toUpperCase()
            : null,
        priorityFilter:
          typeof req.query.priority === 'string' && req.query.priority.trim() !== ''
            ? req.query.priority.trim().toUpperCase()
            : null,
        assignedUserIdFilter: null,
        searchFilter:
          typeof req.query.search === 'string' && req.query.search.trim() !== ''
            ? req.query.search.trim()
            : null,
        expand: true,
      });

      const csv = buildCsvReport(
        [
          'Title',
          'Category',
          'Priority',
          'Status',
          'Due State',
          'Branch',
          'Assigned To',
          'Start Date',
          'End Date',
          'Start Time',
          'End Time',
          'Timezone',
          'Recurrence',
          'Description',
        ],
        events.map((e) => [
          e.title,
          e.category,
          e.priority,
          e.status,
          e.dueState,
          e.branchName ?? 'All Branches / HQ',
          e.assignedUserName ?? 'Unassigned',
          e.startDate,
          e.endDate,
          e.allDay ? 'All Day' : e.startTime ?? '',
          e.allDay ? 'All Day' : e.endTime ?? '',
          e.timezone,
          e.recurrenceRule,
          e.description,
        ])
      );

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="roletang-swerte-calendar-${startDate}-to-${endDate}.csv"`
      );
      return res.send(csv);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 500;
      return res.status(status).json({ error: (err as Error).message });
    }
  });
}
