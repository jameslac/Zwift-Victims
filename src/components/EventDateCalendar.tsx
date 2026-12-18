import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  MAX_EXTENDED_RANGE_DAYS,
  buildMonthCalendarGrid,
  countDaysInRange,
  formatDateRangeVerbose,
  formatLocalDayCompact,
  formatLocalDayFull,
  formatMonthHeading,
  normalizeDateRange,
  parseLocalDayKey,
  planExtendedFetch,
} from '../lib/eventCalendar';
import type {
  CalendarDateRange,
  CalendarDaySummary,
  CalendarGridCell,
} from '../lib/eventCalendar';

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

interface EventDateCalendarProps {
  selectedDateRange: CalendarDateRange | null;
  onSaveDateRange: (range: CalendarDateRange | null) => void;
  onCancel: () => void;
  daySummaries: Map<string, CalendarDaySummary>;
  fetchedExtendedDayKeys: ReadonlySet<string>;
  baseMaxStartSec: number | null;
  coveredExtendedRanges: ReadonlyArray<{ fromMs: number; toMs: number }>;
  todayKey: string;
  maxSelectableDayKey: string;
  nowMs: number;
  hasOtherFilters: boolean;
  usedCoreFallback: boolean;
  loading: boolean;
}

export default function EventDateCalendar({
  selectedDateRange,
  onSaveDateRange,
  onCancel,
  daySummaries,
  fetchedExtendedDayKeys,
  baseMaxStartSec,
  coveredExtendedRanges,
  todayKey,
  maxSelectableDayKey,
  nowMs,
  hasOtherFilters,
  usedCoreFallback,
  loading,
}: EventDateCalendarProps) {
  const [viewMonth, setViewMonth] = useState(() => {
    const anchor = selectedDateRange?.start ?? todayKey;
    const anchorDate = parseLocalDayKey(anchor) ?? new Date(nowMs);
    return { year: anchorDate.getFullYear(), monthIndex: anchorDate.getMonth() };
  });

  const [draftRange, setDraftRange] = useState<CalendarDateRange | null>(selectedDateRange);
  const [awaitingRangeEnd, setAwaitingRangeEnd] = useState(false);
  const [hoverDayKey, setHoverDayKey] = useState<string | null>(null);
  const [dragAnchorKey, setDragAnchorKey] = useState<string | null>(null);

  const dragActiveRef = useRef(false);
  const dragMovedRef = useRef(false);
  const dragAnchorRef = useRef<string | null>(null);
  const hoverDayRef = useRef<string | null>(null);
  const suppressNextClickRef = useRef(false);

  useEffect(() => {
    const handlePointerUp = () => {
      if (!dragActiveRef.current) return;
      dragActiveRef.current = false;
      const anchor = dragAnchorRef.current;
      const target = hoverDayRef.current ?? anchor;
      const moved = dragMovedRef.current;
      dragAnchorRef.current = null;
      dragMovedRef.current = false;
      setDragAnchorKey(null);

      if (moved && anchor && target && anchor !== target) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 0);
        setDraftRange(normalizeDateRange(anchor, target));
        setAwaitingRangeEnd(false);
        setHoverDayKey(null);
        hoverDayRef.current = null;
      }
    };

    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, []);

  const { minMonthNum, maxMonthNum } = useMemo(() => {
    const todayDate = parseLocalDayKey(todayKey) ?? new Date(nowMs);
    let minNum = todayDate.getFullYear() * 12 + todayDate.getMonth();
    for (const dayKey of daySummaries.keys()) {
      const parsed = parseLocalDayKey(dayKey);
      if (!parsed) continue;
      minNum = Math.min(minNum, parsed.getFullYear() * 12 + parsed.getMonth());
    }
    const maxDate = parseLocalDayKey(maxSelectableDayKey) ?? todayDate;
    const maxNum = Math.max(minNum, maxDate.getFullYear() * 12 + maxDate.getMonth());
    return { minMonthNum: minNum, maxMonthNum: maxNum };
  }, [daySummaries, todayKey, maxSelectableDayKey, nowMs]);

  const currentMonthNum = viewMonth.year * 12 + viewMonth.monthIndex;
  const canPrevMonth = currentMonthNum > minMonthNum;
  const canNextMonth = currentMonthNum < maxMonthNum;

  const weeks = useMemo(() => {
    const cells = buildMonthCalendarGrid(viewMonth.year, viewMonth.monthIndex);
    const grouped: CalendarGridCell[][] = [];
    for (let i = 0; i < cells.length; i += 7) {
      grouped.push(cells.slice(i, i + 7));
    }
    return grouped;
  }, [viewMonth.year, viewMonth.monthIndex]);

  const { anyVictims, anyMySignups } = useMemo(() => {
    let victims = false;
    let signups = false;
    for (const summary of daySummaries.values()) {
      if (summary.victimEventCount > 0) victims = true;
      if (summary.mySignupCount > 0) signups = true;
      if (victims && signups) break;
    }
    return { anyVictims: victims, anyMySignups: signups };
  }, [daySummaries]);

  const previewRange = useMemo<CalendarDateRange | null>(() => {
    if (dragAnchorKey && hoverDayKey) {
      return normalizeDateRange(dragAnchorKey, hoverDayKey);
    }
    if (awaitingRangeEnd && draftRange && hoverDayKey) {
      return normalizeDateRange(draftRange.start, hoverDayKey);
    }
    return draftRange;
  }, [dragAnchorKey, hoverDayKey, awaitingRangeEnd, draftRange]);

  const draftFetchPlan = useMemo(() => {
    if (!draftRange) return null;
    return planExtendedFetch(draftRange, baseMaxStartSec, coveredExtendedRanges);
  }, [draftRange, baseMaxStartSec, coveredExtendedRanges]);

  const draftNeedsFetch = Boolean(draftFetchPlan?.needed);
  const draftDayCount = draftRange ? countDaysInRange(draftRange) : 0;
  const rangeTooLong = draftNeedsFetch && draftDayCount > MAX_EXTENDED_RANGE_DAYS;

  const baseMaxDayKey = useMemo(() => {
    if (baseMaxStartSec === null) return null;
    const d = new Date(baseMaxStartSec * 1000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }, [baseMaxStartSec]);

  function stepMonth(delta: -1 | 1) {
    const next = new Date(viewMonth.year, viewMonth.monthIndex + delta, 1);
    setViewMonth({ year: next.getFullYear(), monthIndex: next.getMonth() });
  }

  function handleSelectToday() {
    const todayDate = parseLocalDayKey(todayKey) ?? new Date(nowMs);
    setViewMonth({ year: todayDate.getFullYear(), monthIndex: todayDate.getMonth() });
    setDraftRange({ start: todayKey, end: todayKey });
    setAwaitingRangeEnd(false);
    setHoverDayKey(null);
    hoverDayRef.current = null;
  }

  function handleCellPointerDown(dayKey: string, isSelectable: boolean, e: ReactPointerEvent) {
    if (!isSelectable || e.pointerType === 'touch' || e.button !== 0) return;
    dragActiveRef.current = true;
    dragMovedRef.current = false;
    dragAnchorRef.current = dayKey;
    hoverDayRef.current = dayKey;
    setDragAnchorKey(dayKey);
    setHoverDayKey(dayKey);
  }

  function handleCellPointerEnter(dayKey: string, isSelectable: boolean) {
    if (!isSelectable) return;
    if (dragActiveRef.current && dragAnchorRef.current) {
      if (dayKey !== dragAnchorRef.current) dragMovedRef.current = true;
      hoverDayRef.current = dayKey;
      setHoverDayKey(dayKey);
    } else if (awaitingRangeEnd && draftRange) {
      hoverDayRef.current = dayKey;
      setHoverDayKey(dayKey);
    }
  }

  function handleCellClick(dayKey: string, isSelectable: boolean) {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (!isSelectable) return;

    if (awaitingRangeEnd && draftRange) {
      setDraftRange(normalizeDateRange(draftRange.start, dayKey));
      setAwaitingRangeEnd(false);
      setHoverDayKey(null);
      hoverDayRef.current = null;
    } else {
      setDraftRange({ start: dayKey, end: dayKey });
      setAwaitingRangeEnd(true);
      setHoverDayKey(null);
      hoverDayRef.current = null;
    }
  }

  const hintText = rangeTooLong
    ? `Select up to ${MAX_EXTENDED_RANGE_DAYS} days at a time when loading past the 7-day schedule.`
    : draftNeedsFetch
      ? 'Past loaded schedule — will fetch events from Zwift when saved.'
      : awaitingRangeEnd && draftRange
        ? 'Click another date for a range, or Save for a single day.'
        : 'Click two dates or drag across days to select a range.';

  return (
    <div className="rounded-xl bg-slate-950/90 border border-slate-800 p-3 sm:p-4 space-y-3">
      {/* Month Navigation & Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => stepMonth(-1)}
            disabled={!canPrevMonth}
            aria-label="Previous month"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors"
          >
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path
                fillRule="evenodd"
                d="M12.79 5.23a.75.75 0 01-.02 1.06L8.832 10l3.938 3.71a.75.75 0 11-1.04 1.08l-4.5-4.25a.75.75 0 010-1.08l4.5-4.25a.75.75 0 011.06.02z"
                clipRule="evenodd"
              />
            </svg>
          </button>

          <h3 className="min-w-[8.5rem] text-center text-sm font-extrabold text-slate-100 tracking-tight">
            {formatMonthHeading(viewMonth.year, viewMonth.monthIndex)}
          </h3>

          <button
            type="button"
            onClick={() => stepMonth(1)}
            disabled={!canNextMonth}
            aria-label="Next month"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors"
          >
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path
                fillRule="evenodd"
                d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z"
                clipRule="evenodd"
              />
            </svg>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-pressed={draftRange === null}
            onClick={() => onSaveDateRange(null)}
            className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition-colors ${
              draftRange === null
                ? 'bg-accent border-accent text-accent-foreground'
                : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-white'
            }`}
          >
            All Dates
          </button>

          <button
            type="button"
            aria-pressed={draftRange !== null && draftRange.start === todayKey && draftRange.end === todayKey}
            onClick={handleSelectToday}
            className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition-colors ${
              draftRange !== null && draftRange.start === todayKey && draftRange.end === todayKey
                ? 'bg-accent border-accent text-accent-foreground'
                : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-white'
            }`}
          >
            Today
          </button>
        </div>
      </div>

      {/* Calendar Grid */}
      <div
        role="grid"
        aria-label={`Events calendar for ${formatMonthHeading(viewMonth.year, viewMonth.monthIndex)}`}
        className="space-y-1 select-none"
        onPointerLeave={() => {
          if (!dragActiveRef.current && awaitingRangeEnd) {
            setHoverDayKey(null);
            hoverDayRef.current = null;
          }
        }}
      >
        <div role="row" className="grid grid-cols-7 gap-1">
          {WEEKDAY_LABELS.map((label) => (
            <div
              key={label}
              role="columnheader"
              className="py-1 text-center text-[11px] font-bold uppercase tracking-wider text-slate-500"
            >
              {label}
            </div>
          ))}
        </div>

        {weeks.map((week, weekIdx) => (
          <div key={weekIdx} role="row" className="grid grid-cols-7 gap-1">
            {week.map((cell) => {
              const summary = daySummaries.get(cell.dayKey);
              const totalCount = summary?.totalCount ?? 0;
              const isExtendedChecked = fetchedExtendedDayKeys.has(cell.dayKey);
              const isSelectable =
                (cell.dayKey >= todayKey && cell.dayKey <= maxSelectableDayKey) || totalCount > 0;
              const isLoaded = totalCount > 0 || isExtendedChecked;

              const isStart = previewRange !== null && cell.dayKey === previewRange.start;
              const isEnd = previewRange !== null && cell.dayKey === previewRange.end;
              const isEndpoint = isStart || isEnd;
              const isInRange =
                previewRange !== null &&
                cell.dayKey >= previewRange.start &&
                cell.dayKey <= previewRange.end;
              const isToday = cell.dayKey === todayKey;

              const displayCount = summary
                ? hasOtherFilters
                  ? summary.matchingCount
                  : summary.totalCount
                : 0;
              const hasVictims = (summary?.victimEventCount ?? 0) > 0;
              const hasMySignups = (summary?.mySignupCount ?? 0) > 0;

              const fullLabel = formatLocalDayFull(cell.dayKey);
              const ariaParts = [isToday ? `${fullLabel} (Today)` : fullLabel];
              if (isStart && isEnd) {
                ariaParts.push('selected date');
              } else if (isStart) {
                ariaParts.push('start of selected range');
              } else if (isEnd) {
                ariaParts.push('end of selected range');
              } else if (isInRange) {
                ariaParts.push('in selected range');
              }
              if (totalCount > 0 && summary) {
                ariaParts.push(
                  hasOtherFilters
                    ? `${summary.matchingCount} matching of ${summary.totalCount} events`
                    : `${summary.totalCount} events`,
                );
                if (hasVictims) ariaParts.push(`${summary.victimEventCount} with victims`);
                if (hasMySignups) ariaParts.push(`${summary.mySignupCount} signed up`);
              } else if (isExtendedChecked) {
                ariaParts.push('0 scheduled events');
              } else if (isSelectable) {
                ariaParts.push('not loaded yet, select and save to load from Zwift');
              } else {
                ariaParts.push('unavailable');
              }

              return (
                <div key={cell.dayKey} role="gridcell">
                  <button
                    type="button"
                    disabled={!isSelectable}
                    aria-pressed={isInRange}
                    aria-current={isToday ? 'date' : undefined}
                    aria-label={ariaParts.join(', ')}
                    onPointerDown={(e) => handleCellPointerDown(cell.dayKey, isSelectable, e)}
                    onPointerEnter={() => handleCellPointerEnter(cell.dayKey, isSelectable)}
                    onClick={() => handleCellClick(cell.dayKey, isSelectable)}
                    className={`relative flex w-full min-h-[3.25rem] sm:min-h-[3.5rem] flex-col items-center justify-between rounded-lg border px-1 py-1.5 transition-colors ${
                      isEndpoint
                        ? 'bg-accent border-accent text-accent-foreground shadow-sm'
                        : isInRange
                          ? 'bg-accent/20 border-accent/50 text-accent-text hover:bg-accent/30'
                          : isSelectable
                            ? isLoaded
                              ? isToday
                                ? 'bg-slate-900 border-accent/60 text-slate-100 hover:border-accent hover:bg-slate-800/80'
                                : cell.inCurrentMonth
                                  ? 'bg-slate-900/90 border-slate-800 text-slate-100 hover:border-accent/60 hover:bg-slate-800/80'
                                  : 'bg-slate-900/50 border-slate-800/70 text-slate-300 hover:border-accent/50 hover:bg-slate-800/70'
                              : cell.inCurrentMonth
                                ? 'bg-slate-950/60 border-dashed border-slate-700/80 text-slate-300 hover:border-accent/60 hover:bg-slate-900/80'
                                : 'bg-slate-950/40 border-dashed border-slate-800 text-slate-400 hover:border-accent/50 hover:bg-slate-900/60'
                            : cell.inCurrentMonth
                              ? 'bg-slate-950/40 border-transparent text-slate-600 cursor-not-allowed'
                              : 'bg-slate-950/20 border-transparent text-slate-700/70 cursor-not-allowed'
                    }`}
                  >
                    <span
                      className={`text-xs sm:text-sm leading-none tabular-nums ${
                        isEndpoint
                          ? 'font-extrabold'
                          : isInRange
                            ? 'font-extrabold'
                            : isToday
                              ? 'font-extrabold text-accent-text'
                              : isSelectable
                                ? isLoaded
                                  ? 'font-bold'
                                  : 'font-semibold'
                                : 'font-medium'
                      }`}
                    >
                      {cell.dayNumber}
                    </span>

                    {totalCount > 0 ? (
                      <div className="flex flex-col items-center gap-0.5">
                        <span
                          className={`text-[10px] font-semibold leading-none tabular-nums ${
                            isEndpoint
                              ? 'text-accent-foreground/85'
                              : isInRange
                                ? 'text-accent-text/90'
                                : hasOtherFilters && displayCount === 0
                                  ? 'text-slate-500'
                                  : 'text-slate-400'
                          }`}
                        >
                          {displayCount}
                        </span>
                        {(hasVictims || hasMySignups) && (
                          <span className="flex items-center gap-0.5" aria-hidden="true">
                            {hasVictims && (
                              <span className="h-1.5 w-1.5 rounded-full bg-amber-400 ring-1 ring-slate-950/60" />
                            )}
                            {hasMySignups && (
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 ring-1 ring-slate-950/60" />
                            )}
                          </span>
                        )}
                      </div>
                    ) : isExtendedChecked ? (
                      <span
                        className={`text-[10px] font-semibold leading-none tabular-nums ${
                          isEndpoint ? 'text-accent-foreground/80' : 'text-slate-500'
                        }`}
                      >
                        0
                      </span>
                    ) : isSelectable ? (
                      <span
                        aria-hidden="true"
                        className={`text-[10px] font-bold leading-none ${
                          isEndpoint
                            ? 'text-accent-foreground/80'
                            : isInRange
                              ? 'text-accent-text/80'
                              : 'text-slate-500'
                        }`}
                      >
                        ···
                      </span>
                    ) : (
                      <span className="text-[10px] leading-none text-transparent select-none">
                        –
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* Draft Selection Summary + Save / Cancel Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 border-t border-slate-800/80 pt-3">
        <div className="space-y-0.5 min-w-0">
          <p className="text-xs font-bold text-slate-100">
            {draftRange ? (
              <>
                <span className="text-accent-text">
                  {formatDateRangeVerbose(draftRange, nowMs)}
                </span>
              </>
            ) : (
              'All upcoming dates'
            )}
          </p>
          <p
            className={`text-[11px] ${
              rangeTooLong
                ? 'text-amber-400 font-semibold'
                : draftNeedsFetch
                  ? 'text-accent-text/90'
                  : 'text-slate-400'
            }`}
          >
            {hintText}
          </p>
        </div>

        <div className="flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-white transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={rangeTooLong}
            onClick={() => onSaveDateRange(draftRange)}
            className="rounded-lg border border-accent bg-accent px-4 py-1.5 text-xs font-bold text-accent-foreground hover:bg-accent-hover disabled:opacity-40 disabled:pointer-events-none transition-colors"
          >
            Save
          </button>
        </div>
      </div>

      {/* Footer Legend & Horizon Note */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/60 pt-2 text-[11px] text-slate-400">
        <div className="flex flex-wrap items-center gap-3">
          {anyVictims && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-400" aria-hidden="true" />
              <span>Victims going</span>
            </span>
          )}
          {anyMySignups && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
              <span>My signups</span>
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 text-slate-500">
            <span className="font-bold">···</span>
            <span>Load on Save</span>
          </span>
        </div>

        <span className="text-slate-500">
          {loading && !baseMaxDayKey
            ? 'Loading 7-day event schedule…'
            : baseMaxDayKey
              ? usedCoreFallback
                ? `Preloaded through ${formatLocalDayCompact(baseMaxDayKey, nowMs)} (Zwift Core fallback); later dates load on Save.`
                : `Preloaded through ${formatLocalDayCompact(baseMaxDayKey, nowMs)} (7-day ZwiftPower); later dates load on Save.`
              : 'Select a date or range to load events from Zwift.'}
        </span>
      </div>
    </div>
  );
}
