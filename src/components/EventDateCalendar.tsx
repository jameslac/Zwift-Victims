import { useMemo, useState } from 'react';
import {
  buildMonthCalendarGrid,
  formatLocalDayCompact,
  formatLocalDayFull,
  formatMonthHeading,
  parseLocalDayKey,
} from '../lib/eventCalendar';
import type { CalendarDaySummary, CalendarGridCell } from '../lib/eventCalendar';

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

interface EventDateCalendarProps {
  selectedDate: string | null;
  onSelectDate: (dayKey: string | null) => void;
  daySummaries: Map<string, CalendarDaySummary>;
  availableDayKeys: string[];
  todayKey: string;
  nowMs: number;
  hasOtherFilters: boolean;
  usedCoreFallback: boolean;
  loading: boolean;
}

export default function EventDateCalendar({
  selectedDate,
  onSelectDate,
  daySummaries,
  availableDayKeys,
  todayKey,
  nowMs,
  hasOtherFilters,
  usedCoreFallback,
  loading,
}: EventDateCalendarProps) {
  const anchorKey = selectedDate ?? todayKey;

  const [monthOverride, setMonthOverride] = useState<{
    anchor: string;
    year: number;
    monthIndex: number;
  } | null>(null);

  const viewMonth = useMemo(() => {
    if (monthOverride && monthOverride.anchor === anchorKey) {
      return { year: monthOverride.year, monthIndex: monthOverride.monthIndex };
    }
    const anchorDate = parseLocalDayKey(anchorKey) ?? new Date(nowMs);
    return { year: anchorDate.getFullYear(), monthIndex: anchorDate.getMonth() };
  }, [anchorKey, monthOverride, nowMs]);

  const { minMonthNum, maxMonthNum } = useMemo(() => {
    const todayDate = parseLocalDayKey(todayKey) ?? new Date(nowMs);
    const todayNum = todayDate.getFullYear() * 12 + todayDate.getMonth();
    const firstDate = availableDayKeys.length > 0 ? parseLocalDayKey(availableDayKeys[0]) : null;
    const lastDate =
      availableDayKeys.length > 0
        ? parseLocalDayKey(availableDayKeys[availableDayKeys.length - 1])
        : null;

    const minNum = firstDate
      ? Math.min(todayNum, firstDate.getFullYear() * 12 + firstDate.getMonth())
      : todayNum;
    const maxNum = lastDate
      ? Math.max(todayNum, lastDate.getFullYear() * 12 + lastDate.getMonth())
      : todayNum;
    return { minMonthNum: minNum, maxMonthNum: maxNum };
  }, [availableDayKeys, todayKey, nowMs]);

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

  const maxDayKey = availableDayKeys[availableDayKeys.length - 1] ?? null;
  const todaySelectable = (daySummaries.get(todayKey)?.totalCount ?? 0) > 0;

  function stepMonth(delta: -1 | 1) {
    const next = new Date(viewMonth.year, viewMonth.monthIndex + delta, 1);
    setMonthOverride({
      anchor: anchorKey,
      year: next.getFullYear(),
      monthIndex: next.getMonth(),
    });
  }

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
            aria-pressed={selectedDate === null}
            onClick={() => onSelectDate(null)}
            className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition-colors ${
              selectedDate === null
                ? 'bg-accent border-accent text-accent-foreground'
                : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-white'
            }`}
          >
            All Dates
          </button>

          <button
            type="button"
            disabled={!todaySelectable}
            aria-pressed={selectedDate === todayKey}
            onClick={() => onSelectDate(todayKey)}
            className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition-colors disabled:opacity-40 disabled:pointer-events-none ${
              selectedDate === todayKey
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
        className="space-y-1"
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
              const isSelectable = totalCount > 0;
              const isSelected = selectedDate === cell.dayKey;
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
              if (isSelectable && summary) {
                ariaParts.push(
                  hasOtherFilters
                    ? `${summary.matchingCount} matching of ${summary.totalCount} events`
                    : `${summary.totalCount} events`,
                );
                if (hasVictims) ariaParts.push(`${summary.victimEventCount} with victims`);
                if (hasMySignups) ariaParts.push(`${summary.mySignupCount} signed up`);
              } else {
                ariaParts.push('No scheduled events');
              }

              return (
                <div key={cell.dayKey} role="gridcell">
                  <button
                    type="button"
                    disabled={!isSelectable}
                    aria-pressed={isSelected}
                    aria-current={isToday ? 'date' : undefined}
                    aria-label={ariaParts.join(', ')}
                    onClick={() => onSelectDate(cell.dayKey)}
                    className={`relative flex w-full min-h-[3.25rem] sm:min-h-[3.5rem] flex-col items-center justify-between rounded-lg border px-1 py-1.5 transition-colors ${
                      isSelected
                        ? 'bg-accent border-accent text-accent-foreground shadow-sm'
                        : isSelectable
                          ? isToday
                            ? 'bg-slate-900 border-accent/60 text-slate-100 hover:border-accent hover:bg-slate-800/80'
                            : cell.inCurrentMonth
                              ? 'bg-slate-900/90 border-slate-800 text-slate-100 hover:border-accent/60 hover:bg-slate-800/80'
                              : 'bg-slate-900/50 border-slate-800/70 text-slate-300 hover:border-accent/50 hover:bg-slate-800/70'
                          : cell.inCurrentMonth
                            ? 'bg-slate-950/40 border-transparent text-slate-600 cursor-not-allowed'
                            : 'bg-slate-950/20 border-transparent text-slate-700/70 cursor-not-allowed'
                    }`}
                  >
                    <span
                      className={`text-xs sm:text-sm leading-none tabular-nums ${
                        isSelected
                          ? 'font-extrabold'
                          : isToday
                            ? 'font-extrabold text-accent-text'
                            : isSelectable
                              ? 'font-bold'
                              : 'font-medium'
                      }`}
                    >
                      {cell.dayNumber}
                    </span>

                    {isSelectable ? (
                      <div className="flex flex-col items-center gap-0.5">
                        <span
                          className={`text-[10px] font-semibold leading-none tabular-nums ${
                            isSelected
                              ? 'text-accent-foreground/85'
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

      {/* Footer Legend & Horizon Note */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5 text-[11px] text-slate-400">
        {(anyVictims || anyMySignups) && (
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
          </div>
        )}

        <span className="text-slate-500">
          {loading && availableDayKeys.length === 0
            ? 'Loading 7-day event schedule…'
            : maxDayKey
              ? usedCoreFallback
                ? `Available dates through ${formatLocalDayCompact(maxDayKey, nowMs)} (Zwift Core ~24–48h fallback).`
                : `Available dates through ${formatLocalDayCompact(maxDayKey, nowMs)} (7-day ZwiftPower schedule).`
              : 'No upcoming scheduled events found.'}
        </span>
      </div>
    </div>
  );
}
