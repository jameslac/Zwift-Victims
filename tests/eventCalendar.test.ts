import assert from 'node:assert/strict';
import test from 'node:test';
import type { FavoriteRider } from '../src/lib/FavoritesContext';
import {
  DEFAULT_CALENDAR_FILTERS,
  addDaysToLocalDayKey,
  buildMonthCalendarGrid,
  filterAndSortCalendarEvents,
  formatLocalDayCompact,
  getLocalDayKey,
  parseLocalDayKey,
  summarizeEventsByLocalDay,
  toLocalDayKeyFromDate,
} from '../src/lib/eventCalendar';
import type { CalendarEvent, VictimInEvent } from '../src/lib/eventCalendar';

function localSec(year: number, monthIndex: number, day: number, hour = 10, minute = 0): number {
  return Math.floor(new Date(year, monthIndex, day, hour, minute, 0, 0).getTime() / 1000);
}

function makeEvent(overrides: Partial<CalendarEvent> & { eventId: string; startSec: number }): CalendarEvent {
  return {
    title: `Event ${overrides.eventId}`,
    eventType: 'race',
    eventTypeLabel: 'Race',
    pens: [
      { label: 'A', signups: 5 },
      { label: 'B', signups: 12 },
    ],
    totalSignups: 17,
    staggeredStart: false,
    womensOnly: false,
    badges: [],
    hasZwiftRacing: true,
    hasZwiftPower: true,
    ...overrides,
  };
}

test('parseLocalDayKey and toLocalDayKeyFromDate parse valid local dates and reject invalid ones', () => {
  const dec20 = parseLocalDayKey('2026-12-20');
  assert.ok(dec20 instanceof Date);
  assert.equal(dec20.getFullYear(), 2026);
  assert.equal(dec20.getMonth(), 11);
  assert.equal(dec20.getDate(), 20);
  assert.equal(toLocalDayKeyFromDate(dec20), '2026-12-20');

  // Valid leap day
  const leap = parseLocalDayKey('2028-02-29');
  assert.ok(leap instanceof Date);
  assert.equal(toLocalDayKeyFromDate(leap), '2028-02-29');

  // Invalid calendar dates & malformed strings must be rejected (no JS Date rollover)
  assert.equal(parseLocalDayKey('2026-02-29'), null);
  assert.equal(parseLocalDayKey('2026-02-30'), null);
  assert.equal(parseLocalDayKey('2026-13-01'), null);
  assert.equal(parseLocalDayKey('2026-00-10'), null);
  assert.equal(parseLocalDayKey('2026-12-1'), null);
  assert.equal(parseLocalDayKey('not-a-date'), null);
});

test('addDaysToLocalDayKey handles normal stepping, month/year rollovers, and leap years', () => {
  assert.equal(addDaysToLocalDayKey('2026-12-14', 6), '2026-12-20');
  assert.equal(addDaysToLocalDayKey('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysToLocalDayKey('2027-01-01', -1), '2026-12-31');
  assert.equal(addDaysToLocalDayKey('2028-02-28', 1), '2028-02-29');
  assert.equal(addDaysToLocalDayKey('2026-02-28', 1), '2026-03-01');
  assert.equal(addDaysToLocalDayKey('invalid', 1), null);
});

test('buildMonthCalendarGrid produces exact Sun-Sat weeks for 4-, 5-, and 6-row months', () => {
  // February 2026 starts on Sunday (28 days -> exactly 28 cells)
  const feb2026 = buildMonthCalendarGrid(2026, 1);
  assert.equal(feb2026.length, 28);
  assert.equal(feb2026[0]?.dayKey, '2026-02-01');
  assert.equal(feb2026[27]?.dayKey, '2026-02-28');
  assert.equal(feb2026.every((c) => c.inCurrentMonth), true);

  // December 2026 starts on Tuesday (31 days -> 35 cells: Sun Nov 29 .. Sat Jan 2)
  const dec2026 = buildMonthCalendarGrid(2026, 11);
  assert.equal(dec2026.length, 35);
  assert.deepEqual(dec2026[0], { dayKey: '2026-11-29', dayNumber: 29, inCurrentMonth: false });
  assert.deepEqual(dec2026[1], { dayKey: '2026-11-30', dayNumber: 30, inCurrentMonth: false });
  assert.deepEqual(dec2026[2], { dayKey: '2026-12-01', dayNumber: 1, inCurrentMonth: true });
  assert.deepEqual(dec2026[32], { dayKey: '2026-12-31', dayNumber: 31, inCurrentMonth: true });
  assert.deepEqual(dec2026[33], { dayKey: '2027-01-01', dayNumber: 1, inCurrentMonth: false });
  assert.deepEqual(dec2026[34], { dayKey: '2027-01-02', dayNumber: 2, inCurrentMonth: false });

  // August 2026 starts on Saturday (31 days -> 42 cells: 6 rows)
  const aug2026 = buildMonthCalendarGrid(2026, 7);
  assert.equal(aug2026.length, 42);
  assert.deepEqual(aug2026[0], { dayKey: '2026-07-26', dayNumber: 26, inCurrentMonth: false });
  assert.deepEqual(aug2026[6], { dayKey: '2026-08-01', dayNumber: 1, inCurrentMonth: true });
  assert.deepEqual(aug2026[36], { dayKey: '2026-08-31', dayNumber: 31, inCurrentMonth: true });
  assert.deepEqual(aug2026[41], { dayKey: '2026-09-05', dayNumber: 5, inCurrentMonth: false });
});

test('filterAndSortCalendarEvents filters strictly to selectedDate and combines with other filters', () => {
  const rival: FavoriteRider = { id: 999, name: 'Rival Rider' };
  const events: CalendarEvent[] = [
    makeEvent({ eventId: '1', startSec: localSec(2026, 11, 14, 18, 0), title: 'Monday Crit' }),
    makeEvent({
      eventId: '2',
      startSec: localSec(2026, 11, 20, 8, 30),
      title: 'Sunday Fondo',
      eventType: 'ride',
      eventTypeLabel: 'Group Ride',
    }),
    makeEvent({
      eventId: '3',
      startSec: localSec(2026, 11, 20, 10, 0),
      title: 'Sunday Championship Race',
      eventType: 'race',
    }),
    makeEvent({
      eventId: '4',
      startSec: localSec(2026, 11, 20, 19, 0),
      title: 'Sunday Evening Race',
      eventType: 'race',
    }),
  ];

  const victimsByEventId = new Map<string, VictimInEvent[]>([
    ['3', [{ rider: rival, pen: 'B' }]],
  ]);
  const mySignedUpEventIds = new Set<string>(['4']);
  const context = { victimsByEventId, mySignedUpEventIds };

  // All dates (null) returns all 4
  const all = filterAndSortCalendarEvents(events, DEFAULT_CALENDAR_FILTERS, context);
  assert.deepEqual(
    all.map((e) => e.eventId),
    ['1', '2', '3', '4'],
  );

  // Picking Sunday Dec 20 isolates only the 3 Sunday events
  const sundayOnly = filterAndSortCalendarEvents(
    events,
    { ...DEFAULT_CALENDAR_FILTERS, selectedDate: '2026-12-20' },
    context,
  );
  assert.deepEqual(
    sundayOnly.map((e) => e.eventId),
    ['2', '3', '4'],
  );

  // Combined with eventType, timeOfDay, and query
  const sundayMorningRace = filterAndSortCalendarEvents(
    events,
    {
      ...DEFAULT_CALENDAR_FILTERS,
      selectedDate: '2026-12-20',
      type: 'race',
      timeOfDay: 'morning',
      query: 'championship',
    },
    context,
  );
  assert.deepEqual(
    sundayMorningRace.map((e) => e.eventId),
    ['3'],
  );

  // Combined with victimsOnly and mySignupsOnly
  const sundayVictims = filterAndSortCalendarEvents(
    events,
    { ...DEFAULT_CALENDAR_FILTERS, selectedDate: '2026-12-20', victimsOnly: true },
    context,
  );
  assert.deepEqual(
    sundayVictims.map((e) => e.eventId),
    ['3'],
  );

  const sundayMySignups = filterAndSortCalendarEvents(
    events,
    { ...DEFAULT_CALENDAR_FILTERS, selectedDate: '2026-12-20', mySignupsOnly: true },
    context,
  );
  assert.deepEqual(
    sundayMySignups.map((e) => e.eventId),
    ['4'],
  );
});

test('summarizeEventsByLocalDay aggregates total, matching, victim, and signup counts by local day', () => {
  const rival: FavoriteRider = { id: 999, name: 'Rival Rider' };
  const events: CalendarEvent[] = [
    makeEvent({ eventId: '10', startSec: localSec(2026, 11, 20, 9, 0), eventType: 'race' }),
    makeEvent({ eventId: '11', startSec: localSec(2026, 11, 20, 14, 0), eventType: 'ride' }),
    makeEvent({ eventId: '12', startSec: localSec(2026, 11, 14, 17, 0), eventType: 'race' }),
    makeEvent({ eventId: '13', startSec: localSec(2026, 11, 21, 11, 0), eventType: 'workout' }),
  ];

  const victimsByEventId = new Map<string, VictimInEvent[]>([
    ['10', [{ rider: rival, pen: 'A' }]],
    ['11', [{ rider: rival, pen: 'B' }]],
  ]);
  const mySignedUpEventIds = new Set<string>(['11', '12']);
  const context = { victimsByEventId, mySignedUpEventIds };

  const matchingRaces = filterAndSortCalendarEvents(
    events,
    { ...DEFAULT_CALENDAR_FILTERS, type: 'race' },
    context,
  );

  const summary = summarizeEventsByLocalDay(events, matchingRaces, context);

  assert.deepEqual(summary.availableDayKeys, ['2026-12-14', '2026-12-20', '2026-12-21']);
  assert.equal(summary.minDayKey, '2026-12-14');
  assert.equal(summary.maxDayKey, '2026-12-21');

  assert.deepEqual(summary.byDay.get('2026-12-14'), {
    dayKey: '2026-12-14',
    totalCount: 1,
    matchingCount: 1,
    victimEventCount: 0,
    mySignupCount: 1,
  });
  assert.deepEqual(summary.byDay.get('2026-12-20'), {
    dayKey: '2026-12-20',
    totalCount: 2,
    matchingCount: 1,
    victimEventCount: 2,
    mySignupCount: 1,
  });
  assert.deepEqual(summary.byDay.get('2026-12-21'), {
    dayKey: '2026-12-21',
    totalCount: 1,
    matchingCount: 0,
    victimEventCount: 0,
    mySignupCount: 0,
  });

  // Sanity check formatLocalDayCompact & getLocalDayKey consistency
  const nowMs = new Date(2026, 11, 14, 7, 30).getTime();
  assert.ok(formatLocalDayCompact('2026-12-14', nowMs).startsWith('Today, '));
  assert.equal(getLocalDayKey(events[0].startSec), '2026-12-20');
});
