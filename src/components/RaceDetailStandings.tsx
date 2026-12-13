import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ZwiftProfile } from '../api/zwiftCore';
import { useFavorites } from '../lib/FavoritesContext';
import { ordinal } from '../lib/rideHistory';
import type {
  ExpectedPositionMode,
  PenOption,
  PenSystem,
  SplitPair,
  UnifiedStandingRow,
} from '../lib/raceStandings';
import { formatDurationMs, formatWeight } from '../lib/units';
import type { UnitSystem } from '../lib/units';

type RowFilter = 'all' | 'zp' | 'hidden' | 'tracked';
type SplitsUnit = 'w' | 'wkg';

const COLUMN_DEFS = [
  { id: 'expectedPosition', label: 'Est. #' },
  { id: 'riderCategory', label: 'Rider Cat' },
  { id: 'zrs', label: 'ZRS' },
  { id: 'velo', label: 'vELO' },
  { id: 'phenotype', label: 'Phenotype' },
  { id: 'team', label: 'Team' },
  { id: 'time', label: 'Time' },
  { id: 'gap', label: 'Gap' },
  { id: 'avgW', label: 'Avg W' },
  { id: 'np', label: 'NP' },
  { id: 'avgWkg', label: 'Avg W/kg' },
  { id: 'splits', label: '5s / 1m / 5m / 20m' },
  { id: 'hr', label: 'HR (Avg / Max)' },
  { id: 'speed', label: 'Speed (Avg / Max)' },
  { id: 'weight', label: 'Weight' },
  { id: 'status', label: 'Status' },
] as const;

type ColumnId = (typeof COLUMN_DEFS)[number]['id'];
type ColumnVisibility = Record<ColumnId, boolean>;

const STANDINGS_COLS_PREF = 'zv.raceDetail.standingsCols.v6';
const SPLITS_UNIT_STORAGE_KEY = 'zv.raceDetail.splitsUnit';
const PAGE_SIZE_STORAGE_KEY = 'zv.raceDetail.pageSize';
const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;
type PageSize = (typeof PAGE_SIZE_OPTIONS)[number];

const DEFAULT_COLUMNS: ColumnVisibility = {
  expectedPosition: true,
  riderCategory: true,
  zrs: true,
  velo: true,
  phenotype: true,
  team: false,
  time: true,
  gap: true,
  avgW: true,
  np: true,
  avgWkg: true,
  splits: true,
  hr: true,
  speed: false,
  weight: true,
  status: false,
};

function loadColumns(): ColumnVisibility {
  try {
    const raw = localStorage.getItem(STANDINGS_COLS_PREF);
    if (!raw) return DEFAULT_COLUMNS;
    const parsed = JSON.parse(raw) as Partial<Record<ColumnId, unknown>>;
    const next = { ...DEFAULT_COLUMNS };
    for (const def of COLUMN_DEFS) {
      if (typeof parsed[def.id] === 'boolean') next[def.id] = parsed[def.id] as boolean;
    }
    return next;
  } catch {
    return DEFAULT_COLUMNS;
  }
}

function loadSplitsUnit(): SplitsUnit {
  try {
    return localStorage.getItem(SPLITS_UNIT_STORAGE_KEY) === 'wkg' ? 'wkg' : 'w';
  } catch {
    return 'w';
  }
}

function loadPageSize(): PageSize {
  try {
    const raw = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    return (PAGE_SIZE_OPTIONS as readonly number[]).includes(raw) ? (raw as PageSize) : 25;
  } catch {
    return 25;
  }
}

function getVisiblePageNumbers(currentPage: number, totalPages: number): Array<number | 'ellipsis'> {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = new Set<number>([1, totalPages, currentPage]);
  if (currentPage > 1) pages.add(currentPage - 1);
  if (currentPage < totalPages) pages.add(currentPage + 1);
  if (currentPage <= 3) {
    pages.add(2);
    pages.add(3);
  }
  if (currentPage >= totalPages - 2) {
    pages.add(totalPages - 2);
    pages.add(totalPages - 1);
  }
  const sorted = Array.from(pages)
    .filter((p) => p >= 1 && p <= totalPages)
    .sort((a, b) => a - b);
  const result: Array<number | 'ellipsis'> = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) result.push('ellipsis');
    result.push(sorted[i]);
  }
  return result;
}

function formatSplit(split: SplitPair, unit: SplitsUnit): string {
  if (unit === 'w') return split.w != null ? `${Math.round(split.w)}` : '—';
  return split.wkg != null ? split.wkg.toFixed(1) : '—';
}

function formatRowGap(gapSec: number | undefined): string {
  if (gapSec == null || !Number.isFinite(gapSec)) return '—';
  if (gapSec <= 0.05) return '0.0s';
  if (gapSec < 60) return `+${gapSec.toFixed(1)}s`;
  return `+${formatDurationMs(gapSec * 1000)}`;
}

function formatRowSpeed(
  avgMps: number | undefined,
  maxMps: number | undefined,
  units: UnitSystem,
): string {
  if (avgMps == null && maxMps == null) return '—';
  const factor = units === 'metric' ? 3.6 : 2.23694;
  const suffix = units === 'metric' ? 'km/h' : 'mph';
  if (avgMps != null && maxMps != null) {
    return `${(avgMps * factor).toFixed(1)} / ${(maxMps * factor).toFixed(1)} ${suffix}`;
  }
  if (avgMps != null) return `${(avgMps * factor).toFixed(1)} ${suffix}`;
  return `— / ${(maxMps! * factor).toFixed(1)} ${suffix}`;
}

function penSystemBadge(system: PenSystem): { label: string; title: string } {
  switch (system) {
    case 'zrs':
      return {
        label: 'Racing Score (ZRS)',
        title: 'Pens assigned using Zwift Racing Score thresholds',
      };
    case 'category_enforcement':
      return {
        label: 'Category Enforcement',
        title: 'Pens assigned using Zwift Category Enforcement boundaries',
      };
    default:
      return {
        label: 'Category',
        title: 'Standard category pens',
      };
  }
}

export default function RaceDetailStandings({
  raceKey,
  targetRiderId,
  loggedInProfile,
  penSystem,
  pens,
  activePen,
  combinedRows,
  anyLoading,
  zpViewLoaded,
  onSelectPen,
  expectedMode,
  onToggleExpectedMode,
  onVisibleCandidateKeyChange,
  units,
}: {
  raceKey: string;
  targetRiderId: number;
  loggedInProfile?: ZwiftProfile | null;
  penSystem: PenSystem;
  pens: PenOption[];
  activePen: PenOption | null;
  combinedRows: UnifiedStandingRow[];
  anyLoading: boolean;
  zpViewLoaded: boolean;
  onSelectPen: (pen: PenOption) => void;
  expectedMode: ExpectedPositionMode;
  onToggleExpectedMode: () => void;
  onVisibleCandidateKeyChange?: (candidateKey: string) => void;
  units: UnitSystem;
}) {
  const { isFavorite } = useFavorites();
  const [rowFilter, setRowFilter] = useState<RowFilter>('all');
  const [splitsUnit, setSplitsUnit] = useState<SplitsUnit>(loadSplitsUnit);
  const [columns, setColumns] = useState<ColumnVisibility>(loadColumns);
  const [showColumnPicker, setShowColumnPicker] = useState(false);
  const [pageSize, setPageSize] = useState<PageSize>(loadPageSize);

  const scopeKey = `${raceKey}:${activePen?.key ?? ''}:${rowFilter}:${pageSize}`;
  const [pageState, setPageState] = useState<{ scopeKey: string; page: number }>({
    scopeKey,
    page: 1,
  });

  const loggedInId = loggedInProfile?.id;
  const favoritedInPen = useMemo(
    () => combinedRows.filter((r) => r.riderId > 0 && isFavorite(r.riderId)),
    [combinedRows, isFavorite],
  );

  const zpCount = useMemo(
    () => combinedRows.filter((r) => r.sources.zpView).length,
    [combinedRows],
  );
  const hiddenCount = useMemo(
    () => combinedRows.filter((r) => r.hiddenOnZp).length,
    [combinedRows],
  );
  const trackedCount = useMemo(
    () =>
      combinedRows.filter(
        (r) => r.riderId === targetRiderId || r.riderId === loggedInId || isFavorite(r.riderId),
      ).length,
    [combinedRows, targetRiderId, loggedInId, isFavorite],
  );

  const visibleRows = useMemo(() => {
    switch (rowFilter) {
      case 'zp':
        return combinedRows.filter((r) => r.sources.zpView);
      case 'hidden':
        return combinedRows.filter((r) => r.hiddenOnZp);
      case 'tracked':
        return combinedRows.filter(
          (r) => r.riderId === targetRiderId || r.riderId === loggedInId || isFavorite(r.riderId),
        );
      default:
        return combinedRows;
    }
  }, [combinedRows, rowFilter, targetRiderId, loggedInId, isFavorite]);

  const totalPages = Math.max(1, Math.ceil(visibleRows.length / pageSize));
  const rawPage = pageState.scopeKey === scopeKey ? pageState.page : 1;
  const currentPage = Math.min(Math.max(1, rawPage), totalPages);
  const startIdx = (currentPage - 1) * pageSize;
  const pagedRows = useMemo(
    () => visibleRows.slice(startIdx, startIdx + pageSize),
    [visibleRows, startIdx, pageSize],
  );

  const targetRowIndex = useMemo(
    () => visibleRows.findIndex((r) => r.riderId === targetRiderId),
    [visibleRows, targetRiderId],
  );
  const targetRiderPage =
    targetRowIndex >= 0 ? Math.floor(targetRowIndex / pageSize) + 1 : null;

  const visibleCandidateKey = useMemo(() => {
    const ids: number[] = [];
    for (const row of pagedRows) {
      const needsCategory =
        row.categorySource !== 'zp' &&
        row.categorySource !== 'core' &&
        row.categorySource !== 'profile';
      const needsWeight = row.weightGrams == null;
      if (row.riderId > 0 && (needsCategory || needsWeight)) {
        ids.push(row.riderId);
      }
    }
    return ids.join(',');
  }, [pagedRows]);

  useEffect(() => {
    onVisibleCandidateKeyChange?.(visibleCandidateKey);
  }, [visibleCandidateKey, onVisibleCandidateKeyChange]);

  function setPage(nextPage: number) {
    const clamped = Math.min(Math.max(1, nextPage), totalPages);
    setPageState({ scopeKey, page: clamped });
  }

  function handlePageSize(nextSize: PageSize) {
    setPageSize(nextSize);
    try {
      localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(nextSize));
    } catch {
      // Ignore storage errors
    }
  }

  function toggleColumn(id: ColumnId) {
    setColumns((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem(STANDINGS_COLS_PREF, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

  function resetColumns() {
    setColumns(DEFAULT_COLUMNS);
    try {
      localStorage.setItem(STANDINGS_COLS_PREF, JSON.stringify(DEFAULT_COLUMNS));
    } catch {
      // Ignore storage errors
    }
  }

  function handleSplitsUnit(next: SplitsUnit) {
    setSplitsUnit(next);
    try {
      localStorage.setItem(SPLITS_UNIT_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }

  const enabledColCount = COLUMN_DEFS.filter((d) => columns[d.id]).length;
  const systemBadge = penSystemBadge(penSystem);

  return (
    <section
      key={raceKey}
      className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-8 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold">Combined Event Standings</h2>
            <span
              title={systemBadge.title}
              className="rounded-full bg-slate-800 border border-slate-700 px-2.5 py-0.5 text-[11px] font-medium text-slate-300"
            >
              {systemBadge.label}
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Unified standings merging Zwift Core unfiltered finishers, ZwiftRacing.app vELO &amp;
            phenotypes, and ZwiftPower filtered/raw metrics.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          <div
            role="group"
            aria-label="Power splits unit"
            className="inline-flex rounded-lg border border-slate-700 p-0.5 bg-slate-950"
          >
            {(['w', 'wkg'] as const).map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => handleSplitsUnit(u)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  splitsUnit === u ? 'bg-accent text-accent-foreground' : 'text-slate-300 hover:text-white'
                }`}
              >
                {u === 'w' ? 'W' : 'W/kg'}
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-expanded={showColumnPicker}
            onClick={() => setShowColumnPicker((v) => !v)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            Fields ({enabledColCount}/{COLUMN_DEFS.length})
          </button>
        </div>
      </div>

      {showColumnPicker && (
        <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-300">Visible standings columns</p>
            <button
              type="button"
              onClick={resetColumns}
              className="text-xs text-accent-text hover:underline"
            >
              Reset defaults
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2 text-xs">
            {COLUMN_DEFS.map((col) => (
              <label
                key={col.id}
                className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300 select-none"
              >
                <input
                  type="checkbox"
                  checked={columns[col.id]}
                  onChange={() => toggleColumn(col.id)}
                  className="accent-[var(--zv-accent)] rounded"
                />
                <span>{col.label}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      {pens.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-slate-400 mr-1">
            {penSystem === 'zrs' ? 'Pen:' : 'Category:'}
          </span>
          {pens.map((pen) => {
            const isActive = activePen?.key === pen.key;
            return (
              <button
                key={pen.key}
                type="button"
                onClick={() => onSelectPen(pen)}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                  isActive
                    ? 'bg-accent border-accent text-accent-foreground'
                    : 'bg-slate-950 border-slate-700 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {pen.label}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: `All (${combinedRows.length})`, show: true },
              { id: 'zp', label: `ZwiftPower (${zpCount})`, show: zpViewLoaded && zpCount > 0 },
              { id: 'hidden', label: `Hidden on ZP (${hiddenCount})`, show: hiddenCount > 0 },
              { id: 'tracked', label: `Rider & Favorites (${trackedCount})`, show: trackedCount > 0 },
            ] as const
          )
            .filter((f) => f.show)
            .map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setRowFilter(f.id)}
                className={`rounded-full border px-2.5 py-0.5 text-xs transition ${
                  rowFilter === f.id
                    ? 'bg-slate-200 border-slate-200 text-slate-950 font-semibold'
                    : 'bg-slate-950 border-slate-700 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {f.label}
              </button>
            ))}
        </div>

        {anyLoading && <span className="text-xs text-slate-400">Syncing race sources…</span>}
      </div>

      {favoritedInPen.length > 0 && (
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-3.5 py-2.5 text-xs flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold text-amber-300">★ Favorited in this pen:</span>
          {favoritedInPen.map((fav) => (
            <Link
              key={fav.key}
              to={`/riders/${fav.riderId}`}
              className="text-amber-200 hover:text-amber-100 hover:underline font-medium"
            >
              {fav.name}
              {fav.rank != null ? ` (${ordinal(fav.rank)})` : ''}
            </Link>
          ))}
        </div>
      )}

      {visibleRows.length === 0 ? (
        <p className="text-sm text-slate-400">
          {anyLoading
            ? 'Loading combined event standings…'
            : 'No finishers matched this pen across the available APIs.'}
        </p>
      ) : (
        <>
          <div className="max-h-[70dvh] overflow-auto rounded-xl border border-slate-800/80">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="sticky top-0 z-20 bg-slate-900 shadow-[0_1px_0_var(--color-slate-800)]">
              <tr className="border-b border-slate-800 text-slate-400 uppercase tracking-wide align-bottom bg-slate-900">
                <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pl-2.5 pr-3 whitespace-nowrap">#</th>
                {columns.expectedPosition && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={onToggleExpectedMode}
                      title={
                        expectedMode === 'route'
                          ? 'Showing Route (course-weighted) expected finish. Click to switch to Overall.'
                          : 'Showing Overall expected finish. Click to switch to Route (course-weighted).'
                      }
                      className="text-left uppercase tracking-wide group cursor-pointer rounded focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                    >
                      <span className="group-hover:text-slate-200 transition-colors">Est. #</span>
                      <span className="block text-[9px] font-normal normal-case tracking-normal text-accent-text group-hover:underline">
                        {expectedMode === 'route' ? 'Route ⇄' : 'Overall ⇄'}
                      </span>
                    </button>
                  </th>
                )}
                <th className="sticky top-0 left-0 z-30 bg-slate-900 py-2.5 pl-2.5 pr-3 whitespace-nowrap border-r border-slate-800/80">
                  Rider
                </th>
                {columns.riderCategory && (
                  <th
                    className="sticky top-0 z-20 bg-slate-900 py-2.5 pl-3 pr-3 whitespace-nowrap"
                    title="Rider's actual Zwift category (not event pen)"
                  >
                    Rider Cat
                  </th>
                )}
                {columns.zrs && (
                  <th
                    className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap"
                    title="Zwift Racing Score"
                  >
                    <span>ZRS</span>
                    <span className="block text-[9px] font-normal normal-case tracking-normal text-slate-500">
                      Score ±Δ
                    </span>
                  </th>
                )}
                {columns.velo && (
                  <th
                    className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap"
                    title="ZwiftRacing.app vELO"
                  >
                    <span>vELO</span>
                    <span className="block text-[9px] font-normal normal-case tracking-normal text-slate-500">
                      Rating ±Δ
                    </span>
                  </th>
                )}
                {columns.phenotype && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap">
                    Phenotype
                  </th>
                )}
                {columns.team && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap">
                    Team
                  </th>
                )}
                {columns.time && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap">
                    Time
                  </th>
                )}
                {columns.gap && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap">
                    Gap
                  </th>
                )}
                {columns.avgW && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap">
                    Avg W
                  </th>
                )}
                {columns.np && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap">
                    NP
                  </th>
                )}
                {columns.avgWkg && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap">
                    W/kg
                  </th>
                )}
                {columns.splits && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap">
                    <span>Splits ({splitsUnit === 'w' ? 'W' : 'W/kg'})</span>
                    <span className="block text-[9px] font-normal normal-case tracking-normal text-slate-500">
                      5s / 1m / 5m / 20m
                    </span>
                  </th>
                )}
                {columns.hr && (
                  <th
                    className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap"
                    title="Average / Max heart rate in bpm"
                  >
                    <span>HR</span>
                    <span className="block text-[9px] font-normal normal-case tracking-normal text-slate-500">
                      Avg / Max
                    </span>
                  </th>
                )}
                {columns.speed && (
                  <th
                    className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap"
                    title="Average / Max speed (Max speed available for active rider's matched activity)"
                  >
                    <span>Speed</span>
                    <span className="block text-[9px] font-normal normal-case tracking-normal text-slate-500">
                      Avg / Max
                    </span>
                  </th>
                )}
                {columns.weight && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-3 whitespace-nowrap">
                    Weight
                  </th>
                )}
                {columns.status && (
                  <th className="sticky top-0 z-20 bg-slate-900 py-2.5 pr-2.5 whitespace-nowrap">
                    Status
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {pagedRows.map((row) => {
                const isTarget = row.riderId === targetRiderId;
                const isYou = loggedInId != null && row.riderId === loggedInId;
                const isFav = row.riderId > 0 && isFavorite(row.riderId);

                const rowBg =
                  isTarget || isYou
                    ? 'bg-accent/15'
                    : isFav
                      ? 'bg-amber-400/15'
                      : 'hover:bg-slate-900/50';
                const stickyCellBg =
                  isTarget || isYou
                    ? 'bg-[color-mix(in_srgb,var(--zv-accent)_16%,var(--color-slate-900))]'
                    : isFav
                      ? 'bg-[color-mix(in_srgb,#fbbf24_15%,var(--color-slate-900))]'
                      : 'bg-slate-900';
                const nameTone =
                  isTarget || isYou
                    ? 'text-accent-text font-bold'
                    : isFav
                      ? 'text-amber-300 font-bold'
                      : 'font-medium';

                const rankDisplay = row.didNotFinish
                  ? 'DNF'
                  : row.disqualified
                    ? 'DQ'
                    : row.rank != null
                      ? String(row.rank)
                      : '—';

                const splitsStr = [
                  formatSplit(row.splits.s5, splitsUnit),
                  formatSplit(row.splits.m1, splitsUnit),
                  formatSplit(row.splits.m5, splitsUnit),
                  formatSplit(row.splits.m20, splitsUnit),
                ].join(' / ');

                return (
                  <tr key={row.key} className={rowBg}>
                    <td
                      className="py-2 pl-2.5 pr-3 font-semibold whitespace-nowrap"
                      title={
                        !row.didNotFinish &&
                        !row.disqualified &&
                        row.rank != null &&
                        row.zpPlace != null &&
                        row.zpPlace !== row.rank
                          ? `True pen rank #${row.rank} (ZwiftPower filtered #${row.zpPlace})`
                          : undefined
                      }
                    >
                      {rankDisplay}
                    </td>

                    {columns.expectedPosition && (
                      <td className="py-2 pr-3 font-mono whitespace-nowrap">
                        {(() => {
                          const activeExpected =
                            expectedMode === 'route'
                              ? (row.routeExpectedPosition ??
                                row.overallExpectedPosition ??
                                row.expectedPosition)
                              : (row.overallExpectedPosition ??
                                row.routeExpectedPosition ??
                                row.expectedPosition);
                          if (activeExpected == null) {
                            return <span className="text-slate-500">—</span>;
                          }
                          const estRounded = Math.round(activeExpected);
                          const beat =
                            !row.didNotFinish && !row.disqualified && row.rank != null
                              ? estRounded - row.rank
                              : null;
                          const range = row.expectedPlaceRange;
                          const parts: string[] = [];
                          if (row.routeExpectedPosition != null) {
                            parts.push(
                              `Route (course-weighted) Est. ${row.routeExpectedPosition.toFixed(1)}`,
                            );
                          }
                          if (row.overallExpectedPosition != null) {
                            parts.push(
                              `Overall Est. ${row.overallExpectedPosition.toFixed(1)}`,
                            );
                          }
                          if (range?.low != null && range?.high != null) {
                            parts.push(`(range ${range.low}–${range.high})`);
                          }
                          if (row.seedExpectedPosition != null) {
                            parts.push(`Power-seed Est. ${row.seedExpectedPosition.toFixed(1)}`);
                          }
                          parts.push(
                            expectedMode === 'route'
                              ? 'Click to switch to Overall'
                              : 'Click to switch to Route',
                          );
                          const titleText = parts.join(' · ');
                          return (
                            <button
                              type="button"
                              onClick={onToggleExpectedMode}
                              title={titleText}
                              className="inline-flex items-baseline text-left cursor-pointer rounded text-slate-300 hover:text-white focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                            >
                              <span>{estRounded}</span>
                              {beat !== null && beat !== 0 && (
                                <span
                                  className={`ml-1 text-[10px] ${
                                    beat > 0 ? 'text-emerald-400' : 'text-red-400'
                                  }`}
                                >
                                  {beat > 0 ? `+${beat}` : beat}
                                </span>
                              )}
                            </button>
                          );
                        })()}
                      </td>
                    )}

                    <td
                      className={`sticky left-0 z-10 ${stickyCellBg} py-2 pl-2.5 pr-3 whitespace-nowrap border-r border-slate-800/80 max-w-[11rem] sm:max-w-[16rem]`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        {row.riderId > 0 ? (
                          <Link
                            to={`/riders/${row.riderId}`}
                            title={row.name}
                            className={`truncate hover:underline ${
                              isFav && !isTarget && !isYou
                                ? 'hover:text-amber-200'
                                : 'hover:text-accent-text'
                            } ${nameTone}`}
                          >
                            {row.name}
                          </Link>
                        ) : (
                          <span className={`truncate ${nameTone}`} title={row.name}>
                            {row.name}
                          </span>
                        )}
                        {isYou && (
                          <span className="shrink-0 rounded bg-accent/25 px-1.5 py-0.5 text-[10px] font-semibold text-accent-text">
                            You
                          </span>
                        )}
                        {isTarget && !isYou && (
                          <span className="shrink-0 rounded bg-accent/20 px-1.5 py-0.5 text-[10px] font-semibold text-accent-text">
                            Rider
                          </span>
                        )}
                        {isFav && (
                          <span
                            aria-label="Favorited rider"
                            title="Favorited rider"
                            className="shrink-0 text-amber-300 text-xs"
                          >
                            ★
                          </span>
                        )}
                      </div>
                    </td>

                    {columns.riderCategory && (
                      <td className="py-2 pl-3 pr-3 whitespace-nowrap">
                        {row.riderCategory ? (
                          <span className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 text-[11px] font-semibold text-slate-200">
                            {row.riderCategory}
                          </span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                    )}

                    {columns.zrs && (
                      <td className="py-2 pr-3 font-mono whitespace-nowrap">
                        {row.zrsScore != null ? (
                          <span>
                            {Math.round(row.zrsScore)}
                            {row.zrsDelta != null && Math.abs(row.zrsDelta) >= 0.05 && (
                              <span
                                className={`ml-1 text-[10px] ${
                                  row.zrsDelta > 0 ? 'text-emerald-400' : 'text-red-400'
                                }`}
                              >
                                {row.zrsDelta > 0 ? '+' : ''}
                                {Math.abs(row.zrsDelta) < 1
                                  ? row.zrsDelta.toFixed(1)
                                  : Math.round(row.zrsDelta)}
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                    )}

                    {columns.velo && (
                      <td className="py-2 pr-3 font-mono whitespace-nowrap">
                        {row.velo != null ? (
                          <span>
                            {row.velo.toFixed(0)}
                            {row.veloDelta != null && Math.abs(row.veloDelta) >= 0.05 && (
                              <span
                                className={`ml-1 text-[10px] ${
                                  row.veloDelta >= 0 ? 'text-emerald-400' : 'text-red-400'
                                }`}
                              >
                                {row.veloDelta >= 0 ? '+' : ''}
                                {row.veloDelta.toFixed(1)}
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                    )}

                    {columns.phenotype && (
                      <td className="py-2 pr-3 text-slate-300 whitespace-nowrap">
                        {row.phenotype ?? '—'}
                      </td>
                    )}

                    {columns.team && (
                      <td className="py-2 pr-3 text-slate-400 whitespace-nowrap">
                        {row.team ?? '—'}
                      </td>
                    )}

                    {columns.time && (
                      <td className="py-2 pr-3 font-mono whitespace-nowrap">
                        {row.timeSec != null ? formatDurationMs(row.timeSec * 1000) : '—'}
                      </td>
                    )}

                    {columns.gap && (
                      <td className="py-2 pr-3 font-mono whitespace-nowrap">
                        {formatRowGap(row.gapSec)}
                      </td>
                    )}

                    {columns.avgW && (
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {row.avgWatts != null ? `${Math.round(row.avgWatts)} W` : '—'}
                      </td>
                    )}

                    {columns.np && (
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {row.np != null ? `${Math.round(row.np)} W` : '—'}
                      </td>
                    )}

                    {columns.avgWkg && (
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {row.avgWkg != null ? row.avgWkg.toFixed(2) : '—'}
                      </td>
                    )}

                    {columns.splits && (
                      <td className="py-2 pr-3 font-mono whitespace-nowrap">{splitsStr}</td>
                    )}

                    {columns.hr && (
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {row.avgHr != null || row.maxHr != null
                          ? `${row.avgHr != null ? Math.round(row.avgHr) : '—'} / ${
                              row.maxHr != null ? Math.round(row.maxHr) : '—'
                            }`
                          : '—'}
                      </td>
                    )}

                    {columns.speed && (
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {formatRowSpeed(row.avgSpeedMps, row.maxSpeedMps, units)}
                      </td>
                    )}

                    {columns.weight && (
                      <td
                        className="py-2 pr-3 whitespace-nowrap"
                        title={
                          row.weightGrams != null && row.weightSource === 'profile'
                            ? 'Current Zwift profile weight (race-time weight unavailable)'
                            : undefined
                        }
                      >
                        {formatWeight(row.weightGrams, units)}
                      </td>
                    )}

                    {columns.status && (
                      <td className="py-2 whitespace-nowrap">
                        <div className="flex items-center gap-1">
                          {row.hiddenOnZp && (
                            <span
                              className="rounded-full bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[10px] text-amber-300"
                              title="Not present in ZwiftPower filtered results (_view.json)"
                            >
                              Hidden on ZP
                            </span>
                          )}
                          {row.penalty && (
                            <span className="rounded-full bg-red-500/20 border border-red-500/40 px-2 py-0.5 text-[10px] font-semibold text-red-300">
                              {row.penalty}
                            </span>
                          )}
                          {row.upg && row.penalty?.trim().toUpperCase() !== 'UPG' && (
                            <span className="rounded-full bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                              UPG
                            </span>
                          )}
                          {row.flaggedCheating && (
                            <span className="rounded-full bg-red-500/20 border border-red-500/40 px-2 py-0.5 text-[10px] text-red-300">
                              Flagged
                            </span>
                          )}
                          {row.flaggedSandbagging && (
                            <span className="rounded-full bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] text-amber-300">
                              Sandbag
                            </span>
                          )}
                          {!row.hiddenOnZp &&
                            !row.penalty &&
                            !row.upg &&
                            !row.flaggedCheating &&
                            !row.flaggedSandbagging && <span className="text-slate-500">—</span>}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
              </tbody>
            </table>
          </div>

          {visibleRows.length > PAGE_SIZE_OPTIONS[0] && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80 text-xs text-slate-400">
              <div className="flex flex-wrap items-center gap-2">
                <span>
                  Showing <strong className="text-slate-200">{startIdx + 1}</strong>–
                  <strong className="text-slate-200">
                    {Math.min(startIdx + pageSize, visibleRows.length)}
                  </strong>{' '}
                  of <strong className="text-slate-200">{visibleRows.length}</strong>
                </span>
                {targetRiderPage != null && targetRiderPage !== currentPage && (
                  <button
                    type="button"
                    onClick={() => setPage(targetRiderPage)}
                    className="rounded-full border border-accent/50 bg-accent/15 px-2.5 py-0.5 text-[11px] font-semibold text-accent-text hover:bg-accent/25 transition"
                  >
                    Jump to rider (Page {targetRiderPage})
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1">
                  <span>Rows:</span>
                  <div
                    role="group"
                    aria-label="Rows per page"
                    className="inline-flex rounded-lg border border-slate-700 p-0.5 bg-slate-950"
                  >
                    {PAGE_SIZE_OPTIONS.map((size) => (
                      <button
                        key={size}
                        type="button"
                        onClick={() => handlePageSize(size)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                          pageSize === size
                            ? 'bg-accent text-accent-foreground'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {size}
                      </button>
                    ))}
                  </div>
                </div>

                {totalPages > 1 && (
                  <nav aria-label="Standings pages" className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      disabled={currentPage <= 1}
                      onClick={() => setPage(currentPage - 1)}
                      className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Prev
                    </button>
                    {getVisiblePageNumbers(currentPage, totalPages).map((item, idx) =>
                      item === 'ellipsis' ? (
                        <span key={`ellipsis-${idx}`} className="px-1 text-slate-500">
                          …
                        </span>
                      ) : (
                        <button
                          key={item}
                          type="button"
                          aria-current={item === currentPage ? 'page' : undefined}
                          onClick={() => setPage(item)}
                          className={`min-w-[26px] rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                            item === currentPage
                              ? 'bg-accent border-accent text-accent-foreground'
                              : 'border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
                          }`}
                        >
                          {item}
                        </button>
                      ),
                    )}
                    <button
                      type="button"
                      disabled={currentPage >= totalPages}
                      onClick={() => setPage(currentPage + 1)}
                      className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Next
                    </button>
                  </nav>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
