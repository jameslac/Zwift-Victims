import { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { AppHeader } from '../components/AppShell';
import EventCalendarCard from '../components/EventCalendarCard';
import EventDateCalendar from '../components/EventDateCalendar';
import InfoTooltip from '../components/InfoTooltip';
import { useFavorites } from '../lib/FavoritesContext';
import { useUnits } from '../lib/UnitsContext';
import {
  DEFAULT_CALENDAR_FILTERS,
  MAX_CALENDAR_LOOKAHEAD_DAYS,
  addDaysToLocalDayKey,
  countDaysInRange,
  filterAndSortCalendarEvents,
  formatDateRangeCompact,
  formatLocalDayHeading,
  getLocalDayKey,
  summarizeEventsByLocalDay,
} from '../lib/eventCalendar';
import type {
  CalendarDateRange,
  CalendarEvent,
  CalendarEventType,
  CalendarFilters,
  CalendarSortKey,
  CalendarTerrain,
  DistanceBucket,
  TimeOfDayBucket,
} from '../lib/eventCalendar';
import { useEventCalendar } from '../lib/useEventCalendar';
import { useVictimSignups } from '../lib/useVictimSignups';

const PAGE_STEP = 40;

type EventTypeTab = 'all' | CalendarEventType;

function CalendarIcon() {
  return (
    <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M5.75 2a.75.75 0 01.75.75V4h7V2.75a.75.75 0 011.5 0V4h.25A2.75 2.75 0 0118 6.75v8.5A2.75 2.75 0 0115.25 18H4.75A2.75 2.75 0 012 15.25v-8.5A2.75 2.75 0 014.75 4H5V2.75A.75.75 0 015.75 2zm-1 5.5c-.69 0-1.25.56-1.25 1.25v6.5c0 .69.56 1.25 1.25 1.25h10.5c.69 0 1.25-.56 1.25-1.25v-6.5c0-.69-.56-1.25-1.25-1.25H4.75z"
        clipRule="evenodd"
      />
    </svg>
  );
}

export default function EventsCalendarPage() {
  const { loading: authLoading, profile, logout } = useAuth();
  const { units, setUnits } = useUnits(profile?.useMetric === false ? 'imperial' : 'metric');
  const { favorites } = useFavorites();

  const [filters, setFilters] = useState<CalendarFilters>(DEFAULT_CALENDAR_FILTERS);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!calendarOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCalendarOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [calendarOpen]);

  const {
    state: calendarState,
    events,
    baseMaxStartSec,
    fetchedExtendedDayKeys,
    coveredExtendedRanges,
    extendedState,
    loadExtendedRange,
    cancelExtendedLoad,
    liveRouteMap,
    zpError,
    zrError,
    usedCoreFallback,
    lastUpdatedAt,
    refresh: refreshCalendar,
  } = useEventCalendar(7);

  const {
    victimsByEventId,
    mySignedUpEventIds,
    loading: signupsLoading,
    errorCount: signupsErrorCount,
    refresh: refreshSignups,
  } = useVictimSignups(profile?.id ?? 0, favorites, liveRouteMap);

  const todayKey = useMemo(() => getLocalDayKey(Math.floor(nowMs / 1000)), [nowMs]);
  const maxSelectableDayKey = useMemo(
    () => addDaysToLocalDayKey(todayKey, MAX_CALENDAR_LOOKAHEAD_DAYS) ?? todayKey,
    [todayKey],
  );

  const selectedRange = filters.selectedDateRange;
  const isSingleDaySelected = selectedRange !== null && selectedRange.start === selectedRange.end;

  const dateScopedEvents = useMemo(
    () =>
      selectedRange
        ? events.filter((ev) => {
            const dk = getLocalDayKey(ev.startSec);
            return dk >= selectedRange.start && dk <= selectedRange.end;
          })
        : events,
    [events, selectedRange],
  );

  const typeCounts = useMemo(() => {
    const counts: Record<EventTypeTab, number> = {
      all: dateScopedEvents.length,
      race: 0,
      tt: 0,
      ride: 0,
      workout: 0,
      run: 0,
    };
    for (const ev of dateScopedEvents) {
      counts[ev.eventType] += 1;
    }
    return counts;
  }, [dateScopedEvents]);

  const availableWorlds = useMemo(() => {
    const worlds = new Set<string>();
    for (const ev of events) {
      if (ev.world) worlds.add(ev.world);
    }
    return Array.from(worlds).sort((a, b) => a.localeCompare(b));
  }, [events]);

  const victimsGoingEventsCount = useMemo(
    () =>
      dateScopedEvents.filter((ev) => (victimsByEventId.get(ev.eventId)?.length ?? 0) > 0).length,
    [dateScopedEvents, victimsByEventId],
  );

  const mySignupsCount = useMemo(
    () => dateScopedEvents.filter((ev) => mySignedUpEventIds.has(ev.eventId)).length,
    [dateScopedEvents, mySignedUpEventIds],
  );

  const filteredEvents = useMemo(
    () =>
      filterAndSortCalendarEvents(events, filters, {
        victimsByEventId,
        mySignedUpEventIds,
      }),
    [events, filters, victimsByEventId, mySignedUpEventIds],
  );

  const matchingNonDateEvents = useMemo(
    () =>
      selectedRange === null
        ? filteredEvents
        : filterAndSortCalendarEvents(
            events,
            { ...filters, selectedDateRange: null },
            { victimsByEventId, mySignedUpEventIds },
          ),
    [events, filters, selectedRange, filteredEvents, victimsByEventId, mySignedUpEventIds],
  );

  const daySummaryData = useMemo(
    () =>
      summarizeEventsByLocalDay(events, matchingNonDateEvents, {
        victimsByEventId,
        mySignedUpEventIds,
      }),
    [events, matchingNonDateEvents, victimsByEventId, mySignedUpEventIds],
  );

  const { prevSelectableDay, nextSelectableDay } = useMemo(() => {
    if (!selectedRange || selectedRange.start !== selectedRange.end) {
      return { prevSelectableDay: null as string | null, nextSelectableDay: null as string | null };
    }
    const prev = addDaysToLocalDayKey(selectedRange.start, -1);
    const next = addDaysToLocalDayKey(selectedRange.start, 1);
    return {
      prevSelectableDay: prev && prev >= todayKey ? prev : null,
      nextSelectableDay: next && next <= maxSelectableDayKey ? next : null,
    };
  }, [selectedRange, todayKey, maxSelectableDayKey]);

  const baseMaxDayKey = useMemo(
    () => (baseMaxStartSec !== null ? getLocalDayKey(baseMaxStartSec) : null),
    [baseMaxStartSec],
  );

  const visibleEvents = useMemo(
    () => filteredEvents.slice(0, visibleLimit),
    [filteredEvents, visibleLimit],
  );

  const dayGroups = useMemo(() => {
    if (filters.sortBy !== 'start') {
      return [
        {
          dayKey: 'sorted',
          heading: null as string | null,
          events: visibleEvents,
        },
      ];
    }

    const groups: Array<{ dayKey: string; heading: string; events: CalendarEvent[] }> = [];
    const byDay = new Map<string, CalendarEvent[]>();

    for (const ev of visibleEvents) {
      const dayKey = getLocalDayKey(ev.startSec);
      const list = byDay.get(dayKey);
      if (list) {
        list.push(ev);
      } else {
        const nextList = [ev];
        byDay.set(dayKey, nextList);
        groups.push({
          dayKey,
          heading: formatLocalDayHeading(dayKey, nowMs),
          events: nextList,
        });
      }
    }
    return groups;
  }, [visibleEvents, filters.sortBy, nowMs]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters.type !== 'all') count += 1;
    if (filters.victimsOnly) count += 1;
    if (filters.mySignupsOnly) count += 1;
    if (filters.womensOnly) count += 1;
    if (filters.minSignups > 0) count += 1;
    if (filters.world !== 'all') count += 1;
    if (filters.terrain !== 'all') count += 1;
    if (filters.categoryPen !== 'all') count += 1;
    if (filters.distanceBucket !== 'all') count += 1;
    if (filters.timeOfDay !== 'all') count += 1;
    if (filters.sortBy !== 'start') count += 1;
    return count;
  }, [filters]);

  const hasOtherFilters =
    filters.query.trim() !== '' ||
    filters.type !== 'all' ||
    filters.victimsOnly ||
    filters.mySignupsOnly ||
    filters.womensOnly ||
    filters.minSignups > 0 ||
    filters.world !== 'all' ||
    filters.terrain !== 'all' ||
    filters.categoryPen !== 'all' ||
    filters.distanceBucket !== 'all' ||
    filters.timeOfDay !== 'all';

  const hasActiveFilter =
    filters.query.trim() !== '' || selectedRange !== null || activeFilterCount > 0;

  function updateFilters(patch: Partial<CalendarFilters>) {
    setFilters((prev) => ({ ...prev, ...patch }));
    setVisibleLimit(PAGE_STEP);
  }

  function resetFilters() {
    cancelExtendedLoad();
    setFilters(DEFAULT_CALENDAR_FILTERS);
    setVisibleLimit(PAGE_STEP);
  }

  function handleSaveDateRange(range: CalendarDateRange | null) {
    updateFilters({ selectedDateRange: range });
    setCalendarOpen(false);
    if (range) {
      void loadExtendedRange(range);
    } else {
      cancelExtendedLoad();
    }
  }

  function handleStepSingleDay(targetDayKey: string) {
    handleSaveDateRange({ start: targetDayKey, end: targetDayKey });
  }

  function toggleCalendar() {
    setCalendarOpen((prev) => {
      const next = !prev;
      if (next) setFiltersOpen(false);
      return next;
    });
  }

  function toggleFilters() {
    setFiltersOpen((prev) => {
      const next = !prev;
      if (next) setCalendarOpen(false);
      return next;
    });
  }

  function handleRefreshAll() {
    refreshCalendar();
    refreshSignups();
  }

  if (authLoading) {
    return (
      <main className="min-h-dvh flex items-center justify-center text-slate-400">Loading…</main>
    );
  }

  if (!profile) {
    return <Navigate to="/" replace />;
  }

  const typeTabs: Array<{ id: EventTypeTab; label: string; count: number }> = [
    { id: 'all', label: 'All', count: typeCounts.all },
    { id: 'race', label: 'Races', count: typeCounts.race },
    { id: 'tt', label: 'Time Trials', count: typeCounts.tt },
    { id: 'ride', label: 'Group Rides', count: typeCounts.ride },
    { id: 'workout', label: 'Workouts', count: typeCounts.workout },
    { id: 'run', label: 'Runs', count: typeCounts.run },
  ];

  const remainingCount = Math.max(0, filteredEvents.length - visibleEvents.length);

  return (
    <main className="min-h-dvh max-w-5xl mx-auto p-4 sm:p-8 pb-24 md:pb-12 space-y-6">
      <AppHeader
        isOwnProfile
        units={units}
        onUnitsChange={setUnits}
        onLogout={logout}
        activeTab="events"
      />

      {/* Hero Header */}
      <section className="rounded-2xl bg-slate-900 border border-slate-800 p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-100 tracking-tight">
              Zwift Event Calendar
            </h1>
            <InfoTooltip
              label="About Zwift Event Calendar"
              text="Preloads 7 days of Zwift events up front. Pick any single date or date range (click two dates or drag on desktop) and click Save to jump straight there — dates past 7 days load on demand from Zwift. Tap Open in Companion on any event to join."
            />
            {calendarState.status === 'loaded' && (
              <span className="rounded-full bg-accent/15 border border-accent/40 px-2.5 py-0.5 text-xs font-bold text-accent-text tabular-nums">
                {events.length.toLocaleString()} upcoming
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={calendarState.status === 'loading'}
            className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-accent/60 hover:text-accent-text disabled:opacity-50 transition-colors shrink-0"
          >
            {calendarState.status === 'loading' ? 'Loading…' : 'Refresh'}
          </button>
        </div>

        {(usedCoreFallback || zrError || signupsErrorCount > 0) && (
          <div className="space-y-1 text-xs text-amber-400">
            {usedCoreFallback && (
              <p role="alert">
                ZwiftPower calendar unavailable ({zpError}); showing Zwift Core upcoming events
                fallback (~24–48h window).
              </p>
            )}
            {zrError && (
              <p role="alert">
                ZwiftRacing.app upcoming metadata unavailable ({zrError}); using ZwiftPower &amp;
                static route details.
              </p>
            )}
            {signupsErrorCount > 0 && (
              <p role="alert">
                Some victim signup feeds failed to load ({signupsErrorCount} failed).
              </p>
            )}
          </div>
        )}
      </section>

      {/* Search & Collapsible Calendar / Filters */}
      <section className="rounded-2xl bg-slate-900 border border-slate-800 p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <input
              type="search"
              value={filters.query}
              onChange={(e) => updateFilters({ query: e.target.value })}
              placeholder="Search title, route, world, organizer, event ID, or victim…"
              aria-label="Search upcoming Zwift events"
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-accent"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {selectedRange !== null && isSingleDaySelected ? (
              <div
                role="group"
                aria-label="Selected event date"
                className="inline-flex items-center rounded-xl border border-accent bg-accent/15 text-accent-text"
              >
                <button
                  type="button"
                  disabled={!prevSelectableDay}
                  onClick={() => prevSelectableDay && handleStepSingleDay(prevSelectableDay)}
                  aria-label="Previous day"
                  className="px-2 py-2 text-xs font-bold hover:bg-accent/20 rounded-l-[11px] disabled:opacity-35 disabled:pointer-events-none transition-colors"
                >
                  <svg className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path
                      fillRule="evenodd"
                      d="M12.79 5.23a.75.75 0 01-.02 1.06L8.832 10l3.938 3.71a.75.75 0 11-1.04 1.08l-4.5-4.25a.75.75 0 010-1.08l4.5-4.25a.75.75 0 011.06.02z"
                      clipRule="evenodd"
                    />
                  </svg>
                </button>

                <button
                  type="button"
                  aria-expanded={calendarOpen}
                  onClick={toggleCalendar}
                  className="inline-flex items-center gap-1.5 px-2 py-2 text-xs font-bold hover:bg-accent/20 transition-colors"
                >
                  <CalendarIcon />
                  <span>{formatDateRangeCompact(selectedRange, nowMs)}</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSaveDateRange(null)}
                  aria-label="Clear selected date"
                  className="px-1.5 py-2 text-xs font-bold hover:bg-accent/20 transition-colors"
                >
                  <svg className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
                  </svg>
                </button>

                <button
                  type="button"
                  disabled={!nextSelectableDay}
                  onClick={() => nextSelectableDay && handleStepSingleDay(nextSelectableDay)}
                  aria-label="Next day"
                  className="px-2 py-2 text-xs font-bold hover:bg-accent/20 rounded-r-[11px] disabled:opacity-35 disabled:pointer-events-none transition-colors"
                >
                  <svg className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path
                      fillRule="evenodd"
                      d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
                      clipRule="evenodd"
                    />
                  </svg>
                </button>
              </div>
            ) : selectedRange !== null ? (
              <div
                role="group"
                aria-label="Selected event date range"
                className="inline-flex items-center rounded-xl border border-accent bg-accent/15 text-accent-text"
              >
                <button
                  type="button"
                  aria-expanded={calendarOpen}
                  onClick={toggleCalendar}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold hover:bg-accent/20 rounded-l-[11px] transition-colors"
                >
                  <CalendarIcon />
                  <span>
                    {formatDateRangeCompact(selectedRange, nowMs)} ({countDaysInRange(selectedRange)}d)
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSaveDateRange(null)}
                  aria-label="Clear selected date range"
                  className="px-2 py-2 text-xs font-bold hover:bg-accent/20 rounded-r-[11px] transition-colors"
                >
                  <svg className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
                  </svg>
                </button>
              </div>
            ) : (
              <button
                type="button"
                aria-expanded={calendarOpen}
                onClick={toggleCalendar}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                  calendarOpen
                    ? 'border-accent bg-accent/15 text-accent-text'
                    : 'border-slate-700 bg-slate-950 text-slate-200 hover:border-slate-600'
                }`}
              >
                <CalendarIcon />
                <span>All Dates</span>
                <svg
                  className={`w-3.5 h-3.5 transition-transform ${calendarOpen ? 'rotate-180' : ''}`}
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path
                    fillRule="evenodd"
                    d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
                    clipRule="evenodd"
                  />
                </svg>
              </button>
            )}

            <button
              type="button"
              aria-expanded={filtersOpen}
              onClick={toggleFilters}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                filtersOpen || activeFilterCount > 0
                  ? 'border-accent bg-accent/15 text-accent-text'
                  : 'border-slate-700 bg-slate-950 text-slate-200 hover:border-slate-600'
              }`}
            >
              <span>Filters</span>
              {activeFilterCount > 0 && (
                <span className="rounded-full bg-accent px-1.5 py-0 text-[10px] font-extrabold text-accent-foreground tabular-nums">
                  {activeFilterCount}
                </span>
              )}
              <svg
                className={`w-3.5 h-3.5 transition-transform ${filtersOpen ? 'rotate-180' : ''}`}
                viewBox="0 0 20 20"
                fill="currentColor"
                aria-hidden="true"
              >
                <path
                  fillRule="evenodd"
                  d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
                  clipRule="evenodd"
                />
              </svg>
            </button>

            {hasActiveFilter && (
              <button
                type="button"
                onClick={resetFilters}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-300 hover:text-white transition-colors"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Calendar Date Picker */}
        {calendarOpen && (
          <div className="border-t border-slate-800 pt-3.5">
            <EventDateCalendar
              selectedDateRange={selectedRange}
              onSaveDateRange={handleSaveDateRange}
              onCancel={() => setCalendarOpen(false)}
              daySummaries={daySummaryData.byDay}
              fetchedExtendedDayKeys={fetchedExtendedDayKeys}
              baseMaxStartSec={baseMaxStartSec}
              coveredExtendedRanges={coveredExtendedRanges}
              todayKey={todayKey}
              maxSelectableDayKey={maxSelectableDayKey}
              nowMs={nowMs}
              hasOtherFilters={hasOtherFilters}
              usedCoreFallback={usedCoreFallback}
              loading={calendarState.status === 'loading'}
            />
          </div>
        )}

        {/* Collapsible Filters Panel */}
        {filtersOpen && (
          <div className="space-y-3.5 border-t border-slate-800 pt-3.5">

            {/* Event Type Tabs */}
            <div className="space-y-1.5">
              <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Event Type
              </span>
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="group"
                aria-label="Filter by event type"
              >
                {typeTabs.map((tab) => {
                  const active = filters.type === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateFilters({ type: tab.id })}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                        active
                          ? 'bg-accent border-accent text-accent-foreground'
                          : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-600 hover:text-white'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.2 text-[11px] tabular-nums ${
                          active
                            ? 'bg-black/20 text-accent-foreground'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quick Toggle Chips */}
            <div className="space-y-1.5">
              <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Quick Filters
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={filters.victimsOnly}
                  onClick={() => updateFilters({ victimsOnly: !filters.victimsOnly })}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold transition-colors ${
                    filters.victimsOnly
                      ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                      : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-amber-400/50 hover:text-amber-300'
                  }`}
                >
                  <span aria-hidden="true">★</span>
                  <span>Victims Going ({victimsGoingEventsCount})</span>
                </button>

                <button
                  type="button"
                  aria-pressed={filters.mySignupsOnly}
                  onClick={() => updateFilters({ mySignupsOnly: !filters.mySignupsOnly })}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold transition-colors ${
                    filters.mySignupsOnly
                      ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                      : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-emerald-400/50 hover:text-emerald-300'
                  }`}
                >
                  <span>✓ My Signups ({mySignupsCount})</span>
                </button>

                <button
                  type="button"
                  aria-pressed={filters.minSignups === 5}
                  onClick={() =>
                    updateFilters({ minSignups: filters.minSignups === 5 ? 0 : 5 })
                  }
                  className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                    filters.minSignups === 5
                      ? 'bg-accent/20 border-accent text-accent-text'
                      : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  5+ Riders
                </button>

                <button
                  type="button"
                  aria-pressed={filters.minSignups === 20}
                  onClick={() =>
                    updateFilters({ minSignups: filters.minSignups === 20 ? 0 : 20 })
                  }
                  className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                    filters.minSignups === 20
                      ? 'bg-accent/20 border-accent text-accent-text'
                      : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  20+ Riders
                </button>

                <button
                  type="button"
                  aria-pressed={filters.womensOnly}
                  onClick={() => updateFilters({ womensOnly: !filters.womensOnly })}
                  className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                    filters.womensOnly
                      ? 'bg-accent/20 border-accent text-accent-text'
                      : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  Women Only
                </button>
              </div>
            </div>

            {/* Detailed Dropdown Filters */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 border-t border-slate-800/80 pt-3.5 text-xs">
              <label className="space-y-1">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  World
                </span>
                <select
                  value={filters.world}
                  onChange={(e) => updateFilters({ world: e.target.value })}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-accent"
                >
                  <option value="all">All Worlds</option>
                  {availableWorlds.map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Terrain
                </span>
                <select
                  value={filters.terrain}
                  onChange={(e) =>
                    updateFilters({ terrain: e.target.value as 'all' | CalendarTerrain })
                  }
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-accent"
                >
                  <option value="all">Any Terrain</option>
                  <option value="flat">Flat</option>
                  <option value="hilly">Hilly</option>
                  <option value="mountain">Mountain</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Category Pen
                </span>
                <select
                  value={filters.categoryPen}
                  onChange={(e) => updateFilters({ categoryPen: e.target.value })}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-accent"
                >
                  <option value="all">Any Category</option>
                  <option value="A">Cat A</option>
                  <option value="B">Cat B</option>
                  <option value="C">Cat C</option>
                  <option value="D">Cat D</option>
                  <option value="E">Cat E</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Distance / Format
                </span>
                <select
                  value={filters.distanceBucket}
                  onChange={(e) =>
                    updateFilters({ distanceBucket: e.target.value as DistanceBucket })
                  }
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-accent"
                >
                  <option value="all">Any Distance</option>
                  <option value="short">Short (&lt; 20 km / 12 mi)</option>
                  <option value="medium">Medium (20–40 km / 12–25 mi)</option>
                  <option value="long">Long (&gt; 40 km / 25 mi)</option>
                  <option value="timed">Time-Based</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Local Time of Day
                </span>
                <select
                  value={filters.timeOfDay}
                  onChange={(e) => updateFilters({ timeOfDay: e.target.value as TimeOfDayBucket })}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-accent"
                >
                  <option value="all">Any Time</option>
                  <option value="morning">Morning (5am–12pm)</option>
                  <option value="afternoon">Afternoon (12pm–5pm)</option>
                  <option value="evening">Evening (5pm–10pm)</option>
                  <option value="late_night">Late Night (10pm–5am)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Sort By
                </span>
                <select
                  value={filters.sortBy}
                  onChange={(e) => updateFilters({ sortBy: e.target.value as CalendarSortKey })}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-accent"
                >
                  <option value="start">Soonest Start Time</option>
                  <option value="signups">Most Signed Up</option>
                  <option value="shortest">Shortest Distance</option>
                  <option value="longest">Longest Distance</option>
                  <option value="climbing">Most Elevation Gain</option>
                </select>
              </label>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 border-t border-slate-800/80 pt-2">
          <span>
            {selectedRange ? (
              <>
                Showing <strong className="text-slate-200">{filteredEvents.length}</strong> of{' '}
                <strong className="text-slate-200">{dateScopedEvents.length}</strong> events{' '}
                {isSingleDaySelected ? 'on ' : 'for '}
                <strong className="text-accent-text">
                  {formatDateRangeCompact(selectedRange, nowMs)}
                </strong>
              </>
            ) : (
              <>
                Showing <strong className="text-slate-200">{filteredEvents.length}</strong> of{' '}
                <strong className="text-slate-200">{events.length}</strong> upcoming events (
                {usedCoreFallback ? 'fallback' : '7d+'}
                )
              </>
            )}
          </span>
          <span className="text-[11px] text-slate-500">
            {signupsLoading
              ? 'Checking victim signups…'
              : lastUpdatedAt
                ? `Updated ${new Date(lastUpdatedAt).toLocaleTimeString(undefined, {
                    timeStyle: 'short',
                  })}`
                : null}
          </span>
        </div>
      </section>

      {/* Extended Date Range Fetch Status */}
      {extendedState.status === 'loading' && (
        <section
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-accent/40 bg-accent/10 px-4 py-3 text-xs text-slate-100"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="h-3.5 w-3.5 rounded-full border-2 border-accent border-t-transparent animate-spin shrink-0"
              aria-hidden="true"
            />
            <span>
              Fetching Zwift events for{' '}
              <strong className="text-accent-text">
                {formatDateRangeCompact(extendedState.range, nowMs)}
              </strong>
              …{' '}
              <span className="text-slate-300 tabular-nums">
                (page {extendedState.pagesFetched}, {extendedState.eventsFetched} events)
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={cancelExtendedLoad}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:border-slate-500 hover:text-white transition-colors shrink-0"
          >
            Cancel
          </button>
        </section>
      )}

      {extendedState.status === 'error' && (
        <section
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-500/40 bg-slate-900 px-4 py-3 text-xs text-red-300"
        >
          <span>
            Failed to load extended events for{' '}
            <strong>{formatDateRangeCompact(extendedState.range, nowMs)}</strong>:{' '}
            {extendedState.message}
          </span>
          <button
            type="button"
            onClick={() => void loadExtendedRange(extendedState.range)}
            className="rounded-lg bg-accent px-3 py-1 text-xs font-bold text-accent-foreground shrink-0"
          >
            Retry
          </button>
        </section>
      )}

      {extendedState.status === 'truncated' && (
        <section
          role="status"
          className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200"
        >
          Loaded {extendedState.eventsFetched.toLocaleString()} events through{' '}
          <strong>
            {new Date(extendedState.loadedThroughSec * 1000).toLocaleString(undefined, {
              weekday: 'short',
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            })}
          </strong>{' '}
          (request page limit reached). Pick a narrower date range to view later events.
        </section>
      )}

      {/* Results List */}
      {calendarState.status === 'loading' ? (
        <section className="rounded-2xl bg-slate-900 border border-slate-800 p-8 text-center">
          <p className="text-sm text-slate-400">Loading upcoming Zwift events…</p>
        </section>
      ) : calendarState.status === 'error' ? (
        <section className="rounded-2xl bg-slate-900 border border-red-500/40 p-6 text-center space-y-3">
          <p role="alert" className="text-sm font-semibold text-red-300">
            {calendarState.message}
          </p>
          <button
            type="button"
            onClick={handleRefreshAll}
            className="rounded-xl bg-accent px-4 py-2 text-xs font-bold text-accent-foreground"
          >
            Try Again
          </button>
        </section>
      ) : filteredEvents.length === 0 && extendedState.status === 'loading' ? (
        <section className="rounded-2xl bg-slate-900 border border-slate-800 p-8 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-200">
            Loading Zwift events for{' '}
            {formatDateRangeCompact(extendedState.range, nowMs)}…
          </p>
          <p className="text-xs text-slate-400 tabular-nums">
            Page {extendedState.pagesFetched} · {extendedState.eventsFetched} events fetched so far
          </p>
        </section>
      ) : filteredEvents.length === 0 ? (
        <section className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/60 p-8 text-center space-y-3">
          <p className="text-sm font-bold text-slate-200">
            {events.length === 0
              ? 'No upcoming events found in this window.'
              : selectedRange !== null && dateScopedEvents.length === 0
                ? isSingleDaySelected
                  ? `No events scheduled on ${formatDateRangeCompact(selectedRange, nowMs)}.`
                  : `No events scheduled for ${formatDateRangeCompact(selectedRange, nowMs)}.`
                : selectedRange !== null
                  ? `No events ${isSingleDaySelected ? 'on' : 'for'} ${formatDateRangeCompact(selectedRange, nowMs)} match your active filters.`
                  : 'No events match your active filters.'}
          </p>
          {selectedRange !== null &&
            dateScopedEvents.length === 0 &&
            baseMaxDayKey !== null &&
            selectedRange.end > baseMaxDayKey && (
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Most weekly Zwift community rides are posted 5–7 days in advance, while major series
                appear further ahead.
              </p>
            )}
          {hasActiveFilter && events.length > 0 && (
            <div className="flex flex-wrap items-center justify-center gap-3">
              {selectedRange !== null &&
                dateScopedEvents.length > 0 &&
                (activeFilterCount > 0 || filters.query.trim() !== '') && (
                  <button
                    type="button"
                    onClick={() => {
                      setFilters((prev) => ({
                        ...DEFAULT_CALENDAR_FILTERS,
                        selectedDateRange: prev.selectedDateRange,
                      }));
                      setVisibleLimit(PAGE_STEP);
                    }}
                    className="text-xs font-bold text-accent-text hover:underline"
                  >
                    Clear filters {isSingleDaySelected ? 'on' : 'for'}{' '}
                    {formatDateRangeCompact(selectedRange, nowMs)}
                  </button>
                )}
              {selectedRange !== null ? (
                <button
                  type="button"
                  onClick={() => handleSaveDateRange(null)}
                  className="text-xs font-bold text-accent-text hover:underline"
                >
                  Show all upcoming dates ({events.length})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="text-xs font-bold text-accent-text hover:underline"
                >
                  Clear filters to show all {events.length} events
                </button>
              )}
            </div>
          )}
        </section>
      ) : (
        <div className="space-y-6">
          {dayGroups.map((group) => (
            <section key={group.dayKey} className="space-y-3">
              {group.heading && (
                <div className="flex items-center justify-between gap-2 px-1">
                  <h2 className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-accent-text">
                    {group.heading}
                  </h2>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {group.events.length} shown
                  </span>
                </div>
              )}

              <div className="space-y-3.5">
                {group.events.map((ev) => (
                  <EventCalendarCard
                    key={ev.eventId}
                    event={ev}
                    units={units}
                    victims={victimsByEventId.get(ev.eventId) ?? []}
                    userSignedUp={mySignedUpEventIds.has(ev.eventId)}
                    nowMs={nowMs}
                  />
                ))}
              </div>
            </section>
          ))}

          {remainingCount > 0 && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => setVisibleLimit((prev) => prev + PAGE_STEP)}
                className="rounded-xl border border-slate-700 bg-slate-900 px-5 py-2.5 text-xs font-bold text-slate-200 hover:border-accent/60 hover:text-accent-text transition-colors"
              >
                Show {Math.min(PAGE_STEP, remainingCount)} more ({remainingCount} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </main>
  );
}
