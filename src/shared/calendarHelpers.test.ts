import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysIso,
  addMonthsIso,
  buildMonthGridDays,
  buildOccurrenceKey,
  buildPermitOccurrenceKey,
  classifyEventDueState,
  expandRecurrenceDates,
  getCalendarViewRange,
  getTodayIsoInTimezone,
  isValidIsoDate,
  isValidTimeHHMM,
  isValidTimezone,
  stepCalendarAnchor,
} from './calendarHelpers.ts';

test('calendar date, time, and timezone validators reject invalid values strictly', () => {
  assert.equal(isValidIsoDate('2026-02-28'), true);
  assert.equal(isValidIsoDate('2026-02-29'), false); // non-leap year
  assert.equal(isValidIsoDate('2024-02-29'), true); // leap year
  assert.equal(isValidIsoDate('2026-13-01'), false);
  assert.equal(isValidIsoDate('12-06-2026'), false);

  assert.equal(isValidTimeHHMM('00:00'), true);
  assert.equal(isValidTimeHHMM('23:59'), true);
  assert.equal(isValidTimeHHMM('24:00'), false);
  assert.equal(isValidTimeHHMM('9:00'), false);

  assert.equal(isValidTimezone('Asia/Manila'), true);
  assert.equal(isValidTimezone('UTC'), true);
  assert.equal(isValidTimezone('Not/A_Timezone'), false);

  const manilaDate = getTodayIsoInTimezone('Asia/Manila', new Date('2026-12-06T18:00:00Z'));
  assert.equal(manilaDate, '2026-12-07'); // UTC+8 crosses midnight
});

test('expandRecurrenceDates handles weekly, monthly month-end clamping, and multi-day spans without duplicates', () => {
  assert.equal(addMonthsIso('2026-01-31', 1), '2026-02-28');
  assert.equal(addDaysIso('2026-12-31', 1), '2027-01-01');

  const monthly = expandRecurrenceDates({
    startDate: '2026-01-31',
    endDate: '2026-01-31',
    recurrenceRule: 'MONTHLY',
    recurrenceInterval: 1,
    recurrenceUntil: '2026-05-01',
    rangeStart: '2026-01-01',
    rangeEnd: '2026-06-30',
  });
  assert.deepEqual(
    monthly.map((m) => m.startDate),
    ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']
  );
  assert.equal(monthly[0].isVirtual, false);
  assert.equal(monthly[1].isVirtual, true);

  const weeklyMultiDay = expandRecurrenceDates({
    startDate: '2026-06-01',
    endDate: '2026-06-03',
    recurrenceRule: 'WEEKLY',
    recurrenceInterval: 1,
    recurrenceUntil: '2026-06-20',
    rangeStart: '2026-06-01',
    rangeEnd: '2026-06-30',
  });
  assert.deepEqual(weeklyMultiDay, [
    { startDate: '2026-06-01', endDate: '2026-06-03', isVirtual: false },
    { startDate: '2026-06-08', endDate: '2026-06-10', isVirtual: true },
    { startDate: '2026-06-15', endDate: '2026-06-17', isVirtual: true },
  ]);
});

test('calendar view ranges, stepping, and 42-cell month grid compute accurately', () => {
  const day = getCalendarViewRange('day', '2026-12-06');
  assert.equal(day.startDate, '2026-12-06');
  assert.equal(day.endDate, '2026-12-06');

  const week = getCalendarViewRange('week', '2026-12-09'); // Wednesday
  assert.equal(week.startDate, '2026-12-06'); // Sunday
  assert.equal(week.endDate, '2026-12-12'); // Saturday

  const year = getCalendarViewRange('year', '2026-05-15');
  assert.equal(year.startDate, '2026-01-01');
  assert.equal(year.endDate, '2026-12-31');

  const grid = buildMonthGridDays('2026-12-06');
  assert.equal(grid.length, 42);
  assert.equal(grid.filter((c) => c.inCurrentMonth).length, 31);

  assert.equal(stepCalendarAnchor('month', '2026-01-31', 1), '2026-02-28');
  assert.equal(stepCalendarAnchor('week', '2026-12-06', -1), '2026-11-29');
});

test('classifyEventDueState and deterministic occurrence keys behave correctly', () => {
  assert.equal(classifyEventDueState('SCHEDULED', '2026-12-01', '2026-12-05', '2026-12-06'), 'OVERDUE');
  assert.equal(classifyEventDueState('SCHEDULED', '2026-12-05', '2026-12-07', '2026-12-06'), 'TODAY');
  assert.equal(classifyEventDueState('SCHEDULED', '2026-12-07', '2026-12-07', '2026-12-06'), 'UPCOMING');
  assert.equal(classifyEventDueState('COMPLETED', '2026-12-01', '2026-12-01', '2026-12-06'), 'COMPLETED');
  assert.equal(classifyEventDueState('CANCELLED', '2026-12-01', '2026-12-01', '2026-12-06'), 'CANCELLED');

  assert.equal(buildOccurrenceKey(42, '2026-12-15'), 'cal_occ:42:2026-12-15');
  assert.equal(buildPermitOccurrenceKey(9, '2027-01-31'), 'permit_renewal:9:2027-01-31');
});
