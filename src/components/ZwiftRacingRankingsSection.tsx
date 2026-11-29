import { useEffect, useMemo, useState } from 'react';
import type { PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  fetchZwiftRacingRiderRankings,
  fetchZwiftRacingTierPopulation,
  getCachedZwiftRacingRiderRankings,
  getCachedZwiftRacingTierPopulation,
} from '../api/zwiftRacing';
import type {
  ZwiftRacingCompetitionId,
  ZwiftRacingLadderPosition,
  ZwiftRacingOverview,
  ZwiftRacingPlaceRank,
  ZwiftRacingRider,
  ZwiftRacingRiderRankingsResponse,
  ZwiftRacingScoringPoint,
  ZwiftRacingTierPopulationResponse,
  ZwiftRacingTierRank,
} from '../api/zwiftRacing';
import { useAuth } from '../auth/AuthContext';
import { ordinal } from '../lib/headToHead';
import {
  buildJerseyOverviewCards,
  buildPointsBreakdown,
  buildPointsTimeline,
  buildZwiftRacingRankingsUrl,
  formatAwardPoints,
  formatPoints,
  formatSharePct,
  formatTierName,
  getCompetitionMeta,
  getDivisionSegmentFill,
  getNextTierRank,
  getTierMeta,
  tierRankValue,
} from '../lib/zwiftRacingRankings';
import type { JerseyOverviewCard, PointsBreakdownRow } from '../lib/zwiftRacingRankings';

const CHART_WIDTH = 760;
const CHART_HEIGHT = 250;
const CHART_PAD = { top: 18, right: 48, bottom: 32, left: 48 };
const PLOT_W = CHART_WIDTH - CHART_PAD.left - CHART_PAD.right;
const PLOT_H = CHART_HEIGHT - CHART_PAD.top - CHART_PAD.bottom;

function formatShortDate(sec: number | undefined): string {
  if (sec === undefined || !Number.isFinite(sec)) return 'Unknown';
  return new Date(sec * 1000).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatAxisDate(sec: number): string {
  return new Date(sec * 1000).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

function formatTopPercent(rank: number, total: number): string | null {
  if (!Number.isFinite(rank) || !Number.isFinite(total) || rank <= 0 || total <= 0) return null;
  const pct = (rank / total) * 100;
  if (pct < 0.1) return 'Top <0.1%';
  if (pct < 1) return `Top ${pct.toFixed(1)}%`;
  return `Top ${Math.round(pct)}%`;
}

function TierBadgeSvg({
  tier,
  division,
  size = 'md',
  label,
}: {
  tier?: number;
  division?: number | null;
  size?: 'sm' | 'md' | 'lg';
  label?: string;
}) {
  const px = size === 'sm' ? 22 : size === 'lg' ? 42 : 30;
  const meta = getTierMeta(tier);
  const showDiv = tier !== 6 && division != null;

  let shapePath = 'M24 5 L39 10 V24 C39 34 32 40 24 44 C16 40 9 34 9 24 V10 Z';
  if (tier === 2) {
    shapePath = 'M24 4 L40 11 V23 C40 33 33 40 24 44 C15 40 8 33 8 23 V11 Z';
  } else if (tier === 3) {
    shapePath = 'M24 4 L41 12 L38 29 L24 44 L10 29 L7 12 Z';
  } else if (tier === 4) {
    shapePath = 'M24 3 L42 11 L40 28 L24 45 L8 28 L6 11 Z';
  } else if (tier === 5) {
    shapePath = 'M24 3 L34 7 L43 12 L40 29 L24 45 L8 29 L5 12 L14 7 Z';
  } else if (tier === 6) {
    shapePath = 'M24 2 L35 6 L43 13 L41 30 L24 46 L7 30 L5 13 L13 6 Z';
  }

  const ariaLabel = label ?? formatTierName({ tier, division });

  return (
    <svg
      viewBox="0 0 48 48"
      width={px}
      height={px}
      role="img"
      aria-label={ariaLabel}
      className="shrink-0 drop-shadow-sm"
    >
      <title>{ariaLabel}</title>
      <path
        d={shapePath}
        fill={meta.fill}
        stroke={meta.stroke}
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      {tier === 6 ? (
        <path
          d="M24 12 L27.3 19.3 L35.2 20.2 L29.3 25.6 L30.9 33.4 L24 29.5 L17.1 33.4 L18.7 25.6 L12.8 20.2 L20.7 19.3 Z"
          fill="#facc15"
        />
      ) : (
        showDiv && (
          <text
            x="24"
            y="25.5"
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="19"
            fontWeight="800"
            fill={meta.textColor}
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {division}
          </text>
        )
      )}
    </svg>
  );
}

function DivisionProgressSegments({
  position,
  color,
  ariaLabel,
  compact = false,
}: {
  position: ZwiftRacingLadderPosition;
  color: string;
  ariaLabel: string;
  compact?: boolean;
}) {
  const pct = Math.round(
    (position.tier === 6 || position.division == null ? 1 : (position.progress ?? 0)) * 100,
  );
  return (
    <div
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className={`flex w-full gap-1 ${compact ? 'h-1' : 'h-1.5'}`}
    >
      {([1, 2, 3] as const).map((seg) => {
        const fill = getDivisionSegmentFill(position, seg);
        return (
          <span
            key={seg}
            className="h-full flex-1 overflow-hidden rounded-full bg-slate-800"
          >
            <span
              className="block h-full rounded-full transition-all"
              style={{
                width: `${Math.round(fill * 100)}%`,
                backgroundColor: color,
              }}
            />
          </span>
        );
      })}
    </div>
  );
}

function JerseyCard({
  card,
  selected,
  onSelect,
}: {
  card: JerseyOverviewCard;
  selected: boolean;
  onSelect: () => void;
}) {
  const ladder = card.ladder;
  const delta = card.pointsDelta7d;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`text-left rounded-xl border p-3 transition-all flex flex-col justify-between gap-2.5 ${
        selected
          ? 'border-accent bg-accent/10 shadow-sm'
          : 'border-slate-800 bg-slate-950/60 hover:border-slate-700 hover:bg-slate-900/70'
      }`}
    >
      <div className="flex items-center justify-between gap-1.5 w-full">
        <span className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-slate-200">
          <span
            className="h-2.5 w-2.5 rounded-full shrink-0"
            style={{ backgroundColor: card.color }}
            aria-hidden="true"
          />
          <span>{card.label}</span>
        </span>

        {delta !== null && delta !== 0 && (
          <span
            className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
              delta > 0
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                : 'bg-red-500/15 text-red-300 border border-red-500/30'
            }`}
          >
            {delta > 0 ? `+${delta}` : delta} (7d)
          </span>
        )}
      </div>

      <div className="flex items-center gap-2.5 min-w-0">
        {card.isRanked && ladder ? (
          <>
            <TierBadgeSvg tier={ladder.tier} division={ladder.division} size="md" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold text-slate-100 truncate">
                {formatTierName(ladder)}
              </div>
              <div className="text-xs font-semibold text-slate-300 tabular-nums">
                {formatPoints(ladder.points)} pts
              </div>
            </div>
          </>
        ) : (
          <div className="min-w-0 flex-1 py-1">
            <div className="text-sm font-semibold text-slate-400">Unranked</div>
            <div className="text-[11px] text-slate-500">No scored races</div>
          </div>
        )}
      </div>

      {card.isRanked && ladder ? (
        <div className="space-y-1.5 w-full">
          <DivisionProgressSegments
            position={ladder}
            color={card.color}
            ariaLabel={`${card.label} tier progress`}
            compact
          />
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 tabular-nums">
            <span className="truncate">
              {card.categoryPlace
                ? `Cat #${card.categoryPlace.place.toLocaleString()} / ${card.categoryPlace.total.toLocaleString()}`
                : 'Cat —'}
            </span>
            {card.overallPlace && (
              <span className="shrink-0 text-slate-300 font-medium">
                #{card.overallPlace.rank.toLocaleString()}
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="text-[11px] text-slate-500">Tap for history &amp; breakdown</div>
      )}
    </button>
  );
}

function PointsHistoryChart({
  scoring,
  competition,
  currentLadder,
  profileId,
  isOwnProfile,
  nowSec,
}: {
  scoring?: ZwiftRacingScoringPoint[];
  competition: ZwiftRacingCompetitionId;
  currentLadder: ZwiftRacingLadderPosition | null;
  profileId: number;
  isOwnProfile: boolean;
  nowSec: number;
}) {
  const [selectedPointKey, setSelectedPointKey] = useState<string | null>(null);
  const meta = getCompetitionMeta(competition);

  const timeline = useMemo(
    () => buildPointsTimeline(scoring, competition, currentLadder, nowSec),
    [scoring, competition, currentLadder, nowSec],
  );

  const { points, minT, maxT, xTicks, totalMax, totalTicks, barMax, barTicks } = timeline;

  const activeIndex = useMemo(() => {
    if (points.length === 0) return -1;
    if (selectedPointKey) {
      const idx = points.findIndex((p) => p.key === selectedPointKey);
      if (idx !== -1) return idx;
    }
    return points.length - 1;
  }, [points, selectedPointKey]);

  const activePoint = activeIndex >= 0 ? points[activeIndex] : null;

  if (points.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-6 text-center text-xs text-slate-400">
        No 90-day points history recorded for {meta.label} yet.
      </div>
    );
  }

  const timeSpan = Math.max(1, maxT - minT);
  const xFor = (time: number): number => CHART_PAD.left + ((time - minT) / timeSpan) * PLOT_W;
  const yTotalFor = (val: number): number => {
    const clamped = Math.min(totalMax, Math.max(0, val));
    return CHART_PAD.top + PLOT_H - (clamped / totalMax) * PLOT_H;
  };
  const yBarFor = (val: number): number => {
    if (!barMax) return CHART_PAD.top + PLOT_H;
    const clamped = Math.min(barMax, Math.max(0, val));
    return CHART_PAD.top + PLOT_H - (clamped / barMax) * PLOT_H;
  };

  const coords = points.map((pt) => ({
    pt,
    x: xFor(pt.time),
    yTotal: pt.totalPoints !== null ? yTotalFor(pt.totalPoints) : null,
    yBar: pt.racePoints !== null ? yBarFor(pt.racePoints) : null,
  }));

  const lineCoords = coords.filter(
    (c): c is typeof c & { yTotal: number } => c.yTotal !== null,
  );
  let stepPathD = '';
  if (lineCoords.length >= 2) {
    stepPathD = lineCoords
      .map((c, idx) => {
        if (idx === 0) return `M ${c.x.toFixed(1)} ${c.yTotal.toFixed(1)}`;
        const prevY = lineCoords[idx - 1].yTotal;
        return `L ${c.x.toFixed(1)} ${prevY.toFixed(1)} L ${c.x.toFixed(1)} ${c.yTotal.toFixed(1)}`;
      })
      .join(' ');
  }

  const barWidth = Math.max(4, Math.min(12, Math.floor(PLOT_W / Math.max(14, points.length * 1.6))));
  const baselineY = CHART_PAD.top + PLOT_H;

  function handlePointer(e: PointerEvent<SVGRectElement>) {
    if (coords.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = (e.clientX - rect.left) / rect.width;
    const svgX = CHART_PAD.left + Math.max(0, Math.min(1, relX)) * PLOT_W;

    let nearest = coords[0];
    let bestDist = Infinity;
    for (const c of coords) {
      const dist = Math.abs(c.x - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = c;
      }
    }
    if (nearest) setSelectedPointKey(nearest.pt.key);
  }

  const activeCoord = activeIndex >= 0 ? coords[activeIndex] : null;
  const activeEventHref =
    activePoint && activePoint.eventId && /^\d+$/.test(activePoint.eventId)
      ? isOwnProfile
        ? `/races/${encodeURIComponent(activePoint.eventId)}`
        : `/riders/${profileId}/races/${encodeURIComponent(activePoint.eventId)}`
      : null;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <span className="font-semibold uppercase tracking-wide text-slate-300">
          90-Day Points &amp; Race Awards
        </span>
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 bg-slate-100 rounded-full" />
            <span>Total points</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: meta.color }} />
            <span>Counted race</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-sm opacity-35"
              style={{ backgroundColor: meta.color }}
            />
            <span>Other race</span>
          </span>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-2 sm:p-3">
        <svg
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          className="w-full h-auto select-none"
          style={{ touchAction: 'pan-y' }}
          role="img"
          aria-label={`${meta.label} 90-day points progression and per-race points chart`}
        >
          {/* Left Y-axis (Total points) & horizontal gridlines */}
          {totalTicks.map((tick) => {
            const y = yTotalFor(tick);
            return (
              <g key={`yt-${tick}`}>
                <line
                  x1={CHART_PAD.left}
                  y1={y}
                  x2={CHART_PAD.left + PLOT_W}
                  y2={y}
                  stroke="#1e293b"
                  strokeWidth="1"
                />
                <text
                  x={CHART_PAD.left - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fill="#94a3b8"
                  fontSize="10.5"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {/* Right Y-axis (Race points) */}
          {barMax !== null &&
            barTicks.map((tick) => {
              const y = yBarFor(tick);
              return (
                <text
                  key={`yb-${tick}`}
                  x={CHART_PAD.left + PLOT_W + 8}
                  y={y + 3.5}
                  textAnchor="start"
                  fill="#64748b"
                  fontSize="10"
                >
                  {tick}
                </text>
              );
            })}

          {/* X-axis date ticks */}
          {xTicks.map((t) => (
            <text
              key={`xt-${t}`}
              x={xFor(t)}
              y={baselineY + 20}
              textAnchor="middle"
              fill="#94a3b8"
              fontSize="10.5"
            >
              {formatAxisDate(t)}
            </text>
          ))}

          {/* Per-race point bars */}
          {coords.map(({ pt, x, yBar }, idx) => {
            if (yBar === null) return null;
            const h = Math.max(2, baselineY - yBar);
            const isActive = idx === activeIndex;
            const fillOpacity = pt.isCounted ? (isActive ? 1 : 0.86) : isActive ? 0.55 : 0.28;
            return (
              <rect
                key={`bar-${pt.key}`}
                x={x - barWidth / 2}
                y={yBar}
                width={barWidth}
                height={h}
                rx="2"
                fill={meta.color}
                fillOpacity={fillOpacity}
                stroke={isActive ? '#f8fafc' : 'none'}
                strokeWidth={isActive ? 1 : 0}
              />
            );
          })}

          {/* Step line of total points */}
          {stepPathD && (
            <path
              d={stepPathD}
              fill="none"
              stroke="#f1f5f9"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
          )}

          {/* Active vertical crosshair */}
          {activeCoord && (
            <line
              x1={activeCoord.x}
              y1={CHART_PAD.top}
              x2={activeCoord.x}
              y2={baselineY}
              stroke="#64748b"
              strokeDasharray="4 4"
              strokeWidth="1.2"
            />
          )}

          {/* Today diamond marker & active point dot */}
          {coords.map(({ pt, x, yTotal }, idx) => {
            if (yTotal === null) return null;
            const isActive = idx === activeIndex;
            if (pt.kind === 'today') {
              const s = isActive ? 6 : 5;
              return (
                <polygon
                  key={`dot-${pt.key}`}
                  points={`${x},${yTotal - s} ${x + s},${yTotal} ${x},${yTotal + s} ${x - s},${yTotal}`}
                  fill={meta.color}
                  stroke="#f8fafc"
                  strokeWidth="1.5"
                />
              );
            }
            if (!isActive) return null;
            return (
              <g key={`dot-${pt.key}`}>
                <circle cx={x} cy={yTotal} r="7" fill={meta.color} fillOpacity="0.25" />
                <circle cx={x} cy={yTotal} r="4.2" fill="#f8fafc" stroke={meta.color} strokeWidth="2" />
              </g>
            );
          })}

          {/* Pointer scrub overlay */}
          <rect
            x={CHART_PAD.left}
            y={CHART_PAD.top}
            width={PLOT_W}
            height={PLOT_H}
            fill="transparent"
            className="cursor-crosshair"
            onPointerMove={handlePointer}
            onPointerDown={handlePointer}
            onClick={handlePointer}
          />
        </svg>
      </div>

      {/* Pinned readout card */}
      {activePoint && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                <span>
                  {activePoint.kind === 'today' ? 'Today' : formatShortDate(activePoint.time)}
                </span>
                {activePoint.kind === 'expiry' && (
                  <span className="rounded-full bg-slate-800 border border-slate-700 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                    Result aged out
                  </span>
                )}
                {activePoint.isCounted && (
                  <span
                    className="rounded-full border px-2 py-0.5 text-[10px] font-semibold"
                    style={{
                      backgroundColor: meta.softBg,
                      borderColor: meta.borderColor,
                      color: '#f8fafc',
                    }}
                  >
                    Counted
                  </span>
                )}
                {activePoint.isNotCountedToday && (
                  <span className="rounded-full bg-slate-800 border border-slate-700 px-2 py-0.5 text-[10px] font-semibold text-slate-400">
                    Better race that day
                  </span>
                )}
              </div>

              {activeEventHref ? (
                <Link
                  to={activeEventHref}
                  className="block text-sm font-semibold text-slate-100 hover:text-accent-text truncate transition-colors"
                  title={activePoint.title}
                >
                  {activePoint.title}
                </Link>
              ) : (
                <p
                  className="text-sm font-semibold text-slate-100 truncate"
                  title={activePoint.title}
                >
                  {activePoint.title}
                </p>
              )}
            </div>

            {points.length > 1 && (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  aria-label="Previous ranking event"
                  disabled={activeIndex <= 0}
                  onClick={() => activeIndex > 0 && setSelectedPointKey(points[activeIndex - 1].key)}
                  className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-35"
                >
                  ‹
                </button>
                <span className="text-[11px] text-slate-400 tabular-nums px-1">
                  {activeIndex + 1}/{points.length}
                </span>
                <button
                  type="button"
                  aria-label="Next ranking event"
                  disabled={activeIndex >= points.length - 1}
                  onClick={() =>
                    activeIndex < points.length - 1 &&
                    setSelectedPointKey(points[activeIndex + 1].key)
                  }
                  className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-35"
                >
                  ›
                </button>
              </div>
            )}
          </div>

          <dl className="grid grid-cols-3 gap-2 text-xs">
            <div className="rounded-lg bg-slate-900/70 border border-slate-800/80 px-2.5 py-1.5">
              <dt className="text-slate-400">Tier</dt>
              <dd className="font-semibold text-slate-100 truncate">
                {formatTierName(activePoint.rank)}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-900/70 border border-slate-800/80 px-2.5 py-1.5">
              <dt className="text-slate-400">Total Points</dt>
              <dd className="font-semibold text-slate-100 tabular-nums">
                {formatPoints(activePoint.totalPoints)}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-900/70 border border-slate-800/80 px-2.5 py-1.5">
              <dt className="text-slate-400">This Race</dt>
              <dd className="font-semibold text-slate-100 tabular-nums">
                {activePoint.racePoints !== null
                  ? `+${formatAwardPoints(activePoint.racePoints)} pts`
                  : '—'}
              </dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
}

function PlacesGrid({
  places,
  womenCatPlace,
  isLoading,
}: {
  places: {
    overall?: ZwiftRacingPlaceRank | null;
    category?: ZwiftRacingPlaceRank | null;
    age?: ZwiftRacingPlaceRank | null;
    gender?: ZwiftRacingPlaceRank | null;
  } | null;
  womenCatPlace: { place?: number; total?: number } | null | undefined;
  isLoading: boolean;
}) {
  if (isLoading && !places) {
    return (
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5" aria-label="Loading places">
        {['Overall', 'Category', 'Age', 'Gender'].map((label) => (
          <div
            key={label}
            className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2 animate-pulse"
          >
            <div className="text-[11px] uppercase tracking-wide text-slate-500">{label}</div>
            <div className="h-6 w-16 rounded bg-slate-800" />
            <div className="h-3 w-20 rounded bg-slate-800/70" />
          </div>
        ))}
      </div>
    );
  }

  const cards: Array<{ label: string; rank?: number; total?: number }> = [
    { label: 'Overall', rank: places?.overall?.rank, total: places?.overall?.total },
    { label: 'Category', rank: places?.category?.rank, total: places?.category?.total },
    { label: 'Age', rank: places?.age?.rank, total: places?.age?.total },
    { label: 'Gender', rank: places?.gender?.rank, total: places?.gender?.total },
  ];

  if (
    womenCatPlace &&
    typeof womenCatPlace.place === 'number' &&
    typeof womenCatPlace.total === 'number' &&
    womenCatPlace.total > 0
  ) {
    cards.push({
      label: "Women's Cat",
      rank: womenCatPlace.place,
      total: womenCatPlace.total,
    });
  }

  const hasAnyPlace = cards.some(
    (c) => typeof c.rank === 'number' && typeof c.total === 'number' && c.total > 0,
  );
  if (!hasAnyPlace) return null;

  return (
    <div
      className={`grid grid-cols-2 ${
        cards.length > 4 ? 'sm:grid-cols-5' : 'sm:grid-cols-4'
      } gap-2.5`}
    >
      {cards.map((card) => {
        const valid =
          typeof card.rank === 'number' &&
          typeof card.total === 'number' &&
          card.rank > 0 &&
          card.total > 0;
        const topPct = valid ? formatTopPercent(card.rank!, card.total!) : null;
        return (
          <div
            key={card.label}
            className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-1"
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                {card.label}
              </span>
              {topPct && (
                <span className="rounded-full bg-slate-800/90 border border-slate-700 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300 tabular-nums">
                  {topPct}
                </span>
              )}
            </div>
            <div className="text-lg font-extrabold text-slate-100 tabular-nums">
              {valid ? ordinal(card.rank!) : '—'}
            </div>
            <div className="text-[11px] text-slate-400 tabular-nums">
              {valid ? `of ${card.total!.toLocaleString()}` : 'Unranked'}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function BreakdownSection({
  breakdown,
  competition,
  profileId,
  isOwnProfile,
  isLoading,
}: {
  breakdown: ReturnType<typeof buildPointsBreakdown>;
  competition: ZwiftRacingCompetitionId;
  profileId: number;
  isOwnProfile: boolean;
  isLoading: boolean;
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const meta = getCompetitionMeta(competition);

  if (isLoading && !breakdown.hasRows) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3 animate-pulse">
        <div className="h-4 w-48 rounded bg-slate-800" />
        <div className="h-3 w-full rounded-full bg-slate-800" />
        <div className="h-24 w-full rounded-lg bg-slate-900" />
      </div>
    );
  }

  if (!breakdown.hasRows) return null;

  const barRows = breakdown.rows.filter(
    (r): r is Extract<PointsBreakdownRow, { kind: 'counted' | 'tail' }> =>
      r.kind === 'counted' || r.kind === 'tail',
  );

  const raceHref = (eventId: string) =>
    eventId && /^\d+$/.test(eventId)
      ? isOwnProfile
        ? `/races/${encodeURIComponent(eventId)}`
        : `/riders/${profileId}/races/${encodeURIComponent(eventId)}`
      : null;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3.5">
      <div className="space-y-1">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
          Where Your Points Come From
        </h4>
        <p className="text-xs text-slate-400 leading-relaxed">
          Your best race each day counts for 90 days. Races are ranked by points earned, scaled for
          small fields, and each race after your best counts progressively less toward your total.
        </p>
      </div>

      {/* Interactive proportional bar */}
      {barRows.length > 0 && (
        <div
          aria-hidden="true"
          className="flex h-3 w-full gap-px overflow-hidden rounded-full bg-slate-900"
        >
          {barRows.map((row, idx) => {
            const label =
              row.kind === 'counted'
                ? row.title
                : `${row.count} more ${row.count === 1 ? 'race' : 'races'}`;
            const dimmed = hoveredKey !== null && hoveredKey !== row.key;
            return (
              <div
                key={row.key}
                title={`${label}: +${row.counts} (${row.share}%)`}
                onPointerEnter={() => setHoveredKey(row.key)}
                onPointerLeave={() => setHoveredKey(null)}
                className="h-full min-w-[2px] transition-opacity"
                style={{
                  flexGrow: Math.max(row.counts, 0.2),
                  flexBasis: 0,
                  backgroundColor: meta.color,
                  opacity: dimmed ? 0.28 : row.kind === 'tail' ? 0.42 : idx % 2 === 0 ? 1 : 0.78,
                }}
              />
            );
          })}
        </div>
      )}

      {/* Desktop table */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400">
              <th className="py-2 pr-3 text-left font-semibold">Date</th>
              <th className="py-2 pr-3 text-left font-semibold">Race</th>
              <th className="py-2 pr-3 text-left font-semibold">Result</th>
              <th className="py-2 px-2 text-right font-semibold">Earned</th>
              <th className="py-2 px-2 text-right font-semibold">Counts</th>
              <th className="py-2 px-2 text-right font-semibold">Share</th>
              <th className="py-2 pl-2 text-right font-semibold">Expires</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {breakdown.rows.map((row) => {
              const isHighlighted = hoveredKey === row.key;
              if (row.kind === 'counted') {
                const href = raceHref(row.eventId);
                return (
                  <tr
                    key={row.key}
                    onPointerEnter={() => setHoveredKey(row.key)}
                    onPointerLeave={() => setHoveredKey(null)}
                    className={`transition-colors ${
                      isHighlighted ? 'bg-slate-800/50' : 'hover:bg-slate-900/50'
                    }`}
                  >
                    <td className="py-2.5 pr-3 whitespace-nowrap text-slate-400">
                      {formatShortDate(row.time)}
                    </td>
                    <td className="py-2.5 pr-3 max-w-[240px]">
                      {href ? (
                        <Link
                          to={href}
                          className="font-medium text-slate-100 hover:text-accent-text block truncate"
                          title={row.title}
                        >
                          {row.title}
                        </Link>
                      ) : (
                        <span className="font-medium text-slate-100 block truncate" title={row.title}>
                          {row.title}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap text-slate-300">
                      <div>{row.resultSummary}</div>
                      {row.isSmallField && (
                        <div className="text-[11px] text-slate-400">
                          Small field: awarded {formatAwardPoints(row.awarded)}, earned{' '}
                          {formatAwardPoints(row.earned)}
                        </div>
                      )}
                      {row.whyNote && (
                        <div className="text-[11px] text-emerald-300/90">{row.whyNote}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-slate-300">
                      {formatAwardPoints(row.earned)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums font-semibold text-slate-100">
                      +{row.counts}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-slate-300">
                      <span className="inline-flex items-center justify-end gap-2">
                        <span className="h-1.5 w-10 overflow-hidden rounded-full bg-slate-800">
                          <span
                            className="block h-full rounded-full"
                            style={{
                              width: `${Math.min(100, row.share)}%`,
                              backgroundColor: meta.color,
                            }}
                          />
                        </span>
                        <span className="w-8 text-right">{row.share}%</span>
                      </span>
                    </td>
                    <td className="py-2.5 pl-2 text-right whitespace-nowrap text-slate-400">
                      {formatShortDate(row.expiresAt)}
                    </td>
                  </tr>
                );
              }

              if (row.kind === 'tail') {
                return (
                  <tr
                    key={row.key}
                    onPointerEnter={() => setHoveredKey(row.key)}
                    onPointerLeave={() => setHoveredKey(null)}
                    className={`transition-colors ${
                      isHighlighted ? 'bg-slate-800/50' : 'hover:bg-slate-900/50'
                    }`}
                  >
                    <td className="py-2.5 pr-3 text-slate-500">—</td>
                    <td className="py-2.5 pr-3 text-slate-300">
                      {row.count} more {row.count === 1 ? 'race' : 'races'}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-500">—</td>
                    <td className="py-2.5 px-2 text-right text-slate-500">—</td>
                    <td className="py-2.5 px-2 text-right tabular-nums font-semibold text-slate-200">
                      +{row.counts}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-slate-300">
                      {row.share}%
                    </td>
                    <td className="py-2.5 pl-2 text-right whitespace-nowrap text-slate-400">
                      {row.expiresAt ? `from ${formatShortDate(row.expiresAt)}` : '—'}
                    </td>
                  </tr>
                );
              }

              if (row.kind === 'notCounted') {
                const href = raceHref(row.eventId);
                return (
                  <tr key={row.key} className="opacity-65">
                    <td className="py-2.5 pr-3 whitespace-nowrap text-slate-400">
                      {formatShortDate(row.time)}
                    </td>
                    <td className="py-2.5 pr-3 max-w-[240px]" colSpan={2}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {href ? (
                          <Link
                            to={href}
                            className="text-slate-300 hover:text-accent-text truncate max-w-[220px]"
                            title={row.title}
                          >
                            {row.title}
                          </Link>
                        ) : (
                          <span className="text-slate-300 truncate max-w-[220px]" title={row.title}>
                            {row.title}
                          </span>
                        )}
                        <span className="text-slate-400">· {row.reasonLabel}</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-slate-400">
                      {formatAwardPoints(row.earned)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums text-slate-400">0</td>
                    <td className="py-2.5 px-2 text-right text-slate-500">—</td>
                    <td className="py-2.5 pl-2 text-right text-slate-500">—</td>
                  </tr>
                );
              }

              return (
                <tr key={row.key} className="border-t-2 border-slate-700 font-bold text-slate-100">
                  <td className="py-2.5 pr-3" />
                  <td className="py-2.5 pr-3">Total</td>
                  <td className="py-2.5 pr-3" />
                  <td className="py-2.5 px-2" />
                  <td className="py-2.5 px-2 text-right tabular-nums">= {row.counts}</td>
                  <td className="py-2.5 px-2 text-right tabular-nums">100%</td>
                  <td className="py-2.5 pl-2" />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile stacked cards */}
      <div className="md:hidden divide-y divide-slate-800/80">
        {breakdown.rows.map((row) => {
          if (row.kind === 'tail') {
            return (
              <div key={row.key} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-medium text-slate-200">
                    {row.count} more {row.count === 1 ? 'race' : 'races'}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {row.share}% of total
                    {row.expiresAt ? ` · expires from ${formatShortDate(row.expiresAt)}` : ''}
                  </div>
                </div>
                <span className="font-bold text-slate-200 tabular-nums shrink-0">
                  +{row.counts}
                </span>
              </div>
            );
          }

          if (row.kind === 'total') {
            return (
              <div
                key={row.key}
                className="pt-3 flex items-center justify-between gap-2 text-sm font-bold text-slate-100"
              >
                <span>Total</span>
                <span className="tabular-nums">= {row.counts} pts</span>
              </div>
            );
          }

          if (row.kind === 'notCounted') {
            const href = raceHref(row.eventId);
            return (
              <div key={row.key} className="py-2.5 opacity-65 space-y-1 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    {href ? (
                      <Link
                        to={href}
                        className="font-medium text-slate-300 hover:text-accent-text block truncate"
                      >
                        {row.title}
                      </Link>
                    ) : (
                      <span className="font-medium text-slate-300 block truncate">{row.title}</span>
                    )}
                  </div>
                  <span className="text-slate-400 tabular-nums shrink-0">0</span>
                </div>
                <div className="text-[11px] text-slate-400">
                  {[
                    formatShortDate(row.time),
                    row.reasonLabel,
                    `earned ${formatAwardPoints(row.earned)}`,
                  ].join(' · ')}
                </div>
              </div>
            );
          }

          const href = raceHref(row.eventId);
          return (
            <div key={row.key} className="py-2.5 space-y-1 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  {href ? (
                    <Link
                      to={href}
                      className="font-medium text-slate-100 hover:text-accent-text block truncate"
                    >
                      {row.title}
                    </Link>
                  ) : (
                    <span className="font-medium text-slate-100 block truncate">{row.title}</span>
                  )}
                </div>
                <span className="font-bold text-slate-100 tabular-nums shrink-0">
                  +{row.counts}
                </span>
              </div>
              <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span>{formatShortDate(row.time)}</span>
                <span>·</span>
                <span>{row.resultSummary}</span>
                {row.isSmallField && (
                  <>
                    <span>·</span>
                    <span>small field</span>
                  </>
                )}
                <span>·</span>
                <span>earned {formatAwardPoints(row.earned)}</span>
                <span>·</span>
                <span>{row.share}%</span>
                {row.expiresAt && (
                  <>
                    <span>·</span>
                    <span>exp {formatShortDate(row.expiresAt)}</span>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {breakdown.nextToLeave && (
        <p className="text-xs text-slate-400 pt-1 border-t border-slate-800/70">
          {breakdown.nextToLeave.title !== null
            ? `Next to leave: ${breakdown.nextToLeave.title} on ${formatShortDate(
                breakdown.nextToLeave.expiresAt,
              )}, counting ${formatPoints(breakdown.nextToLeave.counts)} pts now.`
            : `Next to leave: oldest of the ${breakdown.nextToLeave.count} ${
                breakdown.nextToLeave.count === 1 ? 'race' : 'races'
              } on ${formatShortDate(breakdown.nextToLeave.expiresAt)}.`}
        </p>
      )}
    </div>
  );
}

function TierLadderDrawer({
  competition,
  currentLadder,
  isOpen,
  onToggle,
  population,
  isLoading,
  error,
}: {
  competition: ZwiftRacingCompetitionId;
  currentLadder: ZwiftRacingLadderPosition | null;
  isOpen: boolean;
  onToggle: () => void;
  population: ZwiftRacingTierPopulationResponse | null;
  isLoading: boolean;
  error: string | null;
}) {
  const meta = getCompetitionMeta(competition);
  const rows = useMemo(() => {
    const raw = Array.isArray(population?.ranks) ? [...population.ranks] : [];
    return raw.sort(
      (a, b) =>
        tierRankValue({ tier: b.tier, division: b.division }) -
        tierRankValue({ tier: a.tier, division: a.division }),
    );
  }, [population]);

  const maxShare = useMemo(() => {
    let best = 0;
    for (const r of rows) {
      if (typeof r.globalShare === 'number' && r.globalShare > best) best = r.globalShare;
    }
    return best > 0 ? best : 0.15;
  }, [rows]);

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/50">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left text-xs font-bold text-slate-200 hover:bg-slate-900/50 rounded-xl transition-colors"
      >
        <span className="inline-flex items-center gap-2">
          <span>{meta.label} Tier Ladder &amp; Cutoffs</span>
          <span className="rounded-full bg-slate-800 border border-slate-700 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-300">
            Beta
          </span>
        </span>
        <span className="text-slate-400 text-xs">{isOpen ? 'Hide ▲' : 'Show ▼'}</span>
      </button>

      {isOpen && (
        <div className="border-t border-slate-800 px-4 py-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>
              Points thresholds and global active-racer share across all 16 ladder steps.
            </span>
            {population?.activeRacers != null && (
              <span className="font-semibold text-slate-300 tabular-nums">
                {population.activeRacers.toLocaleString()} active racers
              </span>
            )}
          </div>

          {isLoading && (
            <div className="space-y-2 animate-pulse">
              {[0, 1, 2, 3, 4].map((n) => (
                <div key={n} className="h-7 rounded bg-slate-900" />
              ))}
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-amber-400">
              Unable to load tier cutoffs ({error}).
            </p>
          )}

          {!isLoading && !error && rows.length > 0 && (
            <div className="space-y-1.5">
              {rows.map((row) => {
                const isCurrent =
                  currentLadder != null &&
                  currentLadder.tier === row.tier &&
                  (currentLadder.division ?? null) === (row.division ?? null);
                const shareVal = typeof row.globalShare === 'number' ? row.globalShare : 0;
                const barWidth = Math.max(2, Math.round((shareVal / maxShare) * 100));

                return (
                  <div
                    key={`${row.tier}-${row.division ?? 0}`}
                    className={`grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[150px_76px_minmax(0,1fr)_58px_68px] items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs ${
                      isCurrent
                        ? 'border border-accent bg-accent/15 text-slate-100'
                        : 'bg-slate-900/50 text-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <TierBadgeSvg tier={row.tier} division={row.division} size="sm" />
                      <span className="font-semibold truncate">
                        {formatTierName({ tier: row.tier, division: row.division })}
                      </span>
                      {isCurrent && (
                        <span className="rounded-full bg-accent text-accent-foreground px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide shrink-0">
                          Current
                        </span>
                      )}
                    </div>

                    <span className="text-right font-mono tabular-nums text-slate-200 font-semibold">
                      {row.floor != null ? `${row.floor.toLocaleString()}+` : '—'}
                    </span>

                    <div className="hidden sm:block h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${barWidth}%`,
                          backgroundColor: isCurrent ? 'var(--zv-accent)' : meta.color,
                          opacity: isCurrent ? 1 : 0.72,
                        }}
                      />
                    </div>

                    <span className="hidden sm:block text-right tabular-nums text-slate-300">
                      {formatSharePct(row.globalShare)}
                    </span>

                    <span className="hidden sm:block text-right tabular-nums text-slate-400">
                      {row.count != null ? row.count.toLocaleString() : '—'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function ZwiftRacingRankingsSection({
  profileId,
  isOwnProfile = false,
  rider,
  overview,
}: {
  profileId: number;
  isOwnProfile?: boolean;
  rider: ZwiftRacingRider | null;
  overview: ZwiftRacingOverview | null;
}) {
  const { getAccessToken } = useAuth();
  const [nowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [selectedJersey, setSelectedJersey] = useState<ZwiftRacingCompetitionId>('gc');
  const [ladderMode, setLadderMode] = useState<'open' | 'women'>(() =>
    rider?.male === false ? 'women' : 'open',
  );
  const [showTierDrawer, setShowTierDrawer] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const [rankingsFetch, setRankingsFetch] = useState<{
    riderId: number;
    status: 'loaded' | 'error';
    data: ZwiftRacingRiderRankingsResponse | null;
    message?: string;
  } | null>(null);

  const [tierPopFetch, setTierPopFetch] = useState<{
    jersey: ZwiftRacingCompetitionId;
    status: 'loaded' | 'error';
    data: ZwiftRacingTierPopulationResponse | null;
    message?: string;
  } | null>(null);

  useEffect(() => {
    if (getCachedZwiftRacingRiderRankings(profileId) !== undefined) return;
    let cancelled = false;
    getAccessToken()
      .then((token) => fetchZwiftRacingRiderRankings(token, profileId))
      .then((data) => {
        if (!cancelled) {
          setRankingsFetch({ riderId: profileId, status: 'loaded', data });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setRankingsFetch({
            riderId: profileId,
            status: 'error',
            data: null,
            message: err instanceof Error ? err.message : 'Failed to load rankings.',
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [profileId, getAccessToken, retryNonce]);

  useEffect(() => {
    if (!showTierDrawer) return;
    if (getCachedZwiftRacingTierPopulation(selectedJersey) !== undefined) return;
    let cancelled = false;
    getAccessToken()
      .then((token) => fetchZwiftRacingTierPopulation(token, selectedJersey))
      .then((data) => {
        if (!cancelled) {
          setTierPopFetch({ jersey: selectedJersey, status: 'loaded', data });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setTierPopFetch({
            jersey: selectedJersey,
            status: 'error',
            data: null,
            message: err instanceof Error ? err.message : 'Failed to load tier ladder.',
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [showTierDrawer, selectedJersey, getAccessToken]);

  const cachedRankings = getCachedZwiftRacingRiderRankings(profileId);
  const rankingsStatus =
    cachedRankings !== undefined
      ? 'loaded'
      : rankingsFetch?.riderId === profileId
        ? rankingsFetch.status
        : 'loading';
  const rankingsPayload =
    cachedRankings !== undefined
      ? cachedRankings
      : rankingsFetch?.riderId === profileId
        ? rankingsFetch.data
        : null;
  const rankingsError =
    rankingsStatus === 'error' && rankingsFetch?.riderId === profileId
      ? (rankingsFetch.message ?? 'Failed to load rankings.')
      : null;

  const cachedTierPop = getCachedZwiftRacingTierPopulation(selectedJersey);
  const tierPopStatus = !showTierDrawer
    ? 'idle'
    : cachedTierPop !== undefined
      ? 'loaded'
      : tierPopFetch?.jersey === selectedJersey
        ? tierPopFetch.status
        : 'loading';
  const tierPopData =
    cachedTierPop !== undefined
      ? cachedTierPop
      : tierPopFetch?.jersey === selectedJersey
        ? tierPopFetch.data
        : null;
  const tierPopError =
    tierPopStatus === 'error' && tierPopFetch?.jersey === selectedJersey
      ? (tierPopFetch.message ?? 'Failed to load tier ladder.')
      : null;

  const effectiveRider = rankingsPayload?.rider ?? rider;
  const rankingsData = rankingsPayload?.rankings ?? null;
  const isWoman = effectiveRider?.male === false;
  const effectiveLadderMode = isWoman ? ladderMode : 'open';

  const jerseyCards = useMemo(
    () => buildJerseyOverviewCards(effectiveRider, overview, rankingsData, effectiveLadderMode),
    [effectiveRider, overview, rankingsData, effectiveLadderMode],
  );

  const selectedCard =
    jerseyCards.find((c) => c.id === selectedJersey) ?? jerseyCards[0];
  const activeLadder = selectedCard.ladder;
  const compDetail = rankingsData?.competitions?.[selectedJersey] ?? null;
  const activeScoring = rankingsData?.scoring ?? overview?.scoring ?? [];

  const breakdown = useMemo(
    () => buildPointsBreakdown(compDetail?.breakdown),
    [compDetail?.breakdown],
  );

  const nextRank = activeLadder ? getNextTierRank(activeLadder) : null;
  const peakRank: ZwiftRacingTierRank | null =
    activeLadder?.peak && typeof activeLadder.peak.tier === 'number'
      ? { tier: activeLadder.peak.tier, division: activeLadder.peak.division }
      : null;
  const showPeakBadge =
    peakRank !== null &&
    activeLadder !== null &&
    tierRankValue(peakRank) > tierRankValue(activeLadder);

  const placesObj = compDetail?.places ?? (activeLadder?.places
    ? {
        overall: activeLadder.places.overall ?? null,
        category: activeLadder.places.category
          ? { rank: activeLadder.places.category.place, total: activeLadder.places.category.total }
          : null,
      }
    : null);

  const isEmptyCompetition =
    rankingsStatus !== 'loading' &&
    !activeLadder &&
    !placesObj &&
    !breakdown.hasRows;

  return (
    <div className="space-y-4">
      {/* Header & Open/Women's Ladder Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            90-Day Points Ladder
          </h3>
          <span className="rounded-full bg-accent/15 border border-accent/40 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent-text">
            Beta
          </span>
        </div>

        {isWoman && (
          <div
            role="group"
            aria-label="Category standings ladder"
            className="inline-flex rounded-lg border border-slate-700 p-0.5 bg-slate-950 shrink-0"
          >
            {(
              [
                { id: 'open', label: 'Open' },
                { id: 'women', label: "Women's" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setLadderMode(opt.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                  effectiveLadderMode === opt.id
                    ? 'bg-accent text-accent-foreground'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 4-Jersey Overview Selector Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        {jerseyCards.map((card) => (
          <JerseyCard
            key={card.id}
            card={card}
            selected={card.id === selectedJersey}
            onSelect={() => setSelectedJersey(card.id)}
          />
        ))}
      </div>

      {rankingsError && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-300"
        >
          <span>Full ranking breakdown unavailable ({rankingsError}).</span>
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className="rounded-lg border border-amber-400/50 bg-amber-500/15 px-2.5 py-1 font-semibold hover:bg-amber-500/25"
          >
            Retry
          </button>
        </div>
      )}

      {/* Selected Jersey Detail Container */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 sm:p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="h-3 w-3 rounded-full shrink-0"
                style={{ backgroundColor: selectedCard.color }}
                aria-hidden="true"
              />
              <h4 className="text-base sm:text-lg font-extrabold text-slate-100">
                {selectedCard.fullLabel}
              </h4>
              <a
                href={buildZwiftRacingRankingsUrl(profileId, selectedJersey)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:border-accent/60 hover:text-accent-text transition-colors"
              >
                <span>zwiftracing.app</span>
                <span aria-hidden="true">↗</span>
              </a>
            </div>
            <p className="text-xs text-slate-400">
              {selectedCard.label} ladder rank earned from scored races over the rolling 90-day
              window.
            </p>
          </div>

          {activeLadder && (
            <div className="flex items-center gap-3 ml-auto">
              <div className="text-right">
                <div className="text-base sm:text-lg font-extrabold text-slate-100 leading-tight">
                  {formatTierName(activeLadder)}
                </div>
                <div className="text-xs font-semibold text-slate-300 tabular-nums">
                  {formatPoints(activeLadder.points)} points
                </div>
                {showPeakBadge && peakRank && (
                  <div className="mt-1 inline-flex items-center rounded-full bg-slate-900 border border-slate-700 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                    90d Peak: {formatTierName(peakRank)}
                  </div>
                )}
              </div>
              <TierBadgeSvg
                tier={activeLadder.tier}
                division={activeLadder.division}
                size="lg"
              />
            </div>
          )}
        </div>

        {/* 3-Segment Ladder Progress */}
        {activeLadder && (
          <div className="space-y-2 rounded-xl border border-slate-800/90 bg-slate-900/50 p-3.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
              <span className="font-bold text-slate-100">
                {selectedCard.label} {formatTierName(activeLadder)}
              </span>
              <span className="text-slate-300 tabular-nums">
                {nextRank && activeLadder.pointsToNext != null
                  ? `${Math.ceil(activeLadder.pointsToNext).toLocaleString()} pts to ${formatTierName(
                      nextRank,
                    )}`
                  : activeLadder.legend?.place
                    ? `Legend #${activeLadder.legend.place.toLocaleString()}`
                    : 'Top tier'}
              </span>
            </div>

            <DivisionProgressSegments
              position={activeLadder}
              color={selectedCard.color}
              ariaLabel={`${selectedCard.label} ${formatTierName(activeLadder)} progress`}
            />

            {activeLadder.legend &&
              (activeLadder.legend.above || activeLadder.legend.below) && (
                <div className="pt-2 border-t border-slate-800/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  {activeLadder.legend.above && activeLadder.legend.above.riderId ? (
                    <span>
                      Ahead:{' '}
                      <Link
                        to={`/riders/${activeLadder.legend.above.riderId}`}
                        className="font-semibold text-slate-200 hover:text-accent-text"
                      >
                        {activeLadder.legend.above.name}
                      </Link>
                      {activeLadder.legend.above.gap != null &&
                        ` (+${activeLadder.legend.above.gap.toFixed(1)} pts)`}
                    </span>
                  ) : (
                    <span className="font-semibold text-amber-300">#1 on Legend Ladder</span>
                  )}

                  {activeLadder.legend.below && activeLadder.legend.below.riderId && (
                    <span>
                      Behind:{' '}
                      <Link
                        to={`/riders/${activeLadder.legend.below.riderId}`}
                        className="font-semibold text-slate-200 hover:text-accent-text"
                      >
                        {activeLadder.legend.below.name}
                      </Link>
                      {activeLadder.legend.below.gap != null &&
                        ` (-${activeLadder.legend.below.gap.toFixed(1)} pts)`}
                    </span>
                  )}
                </div>
              )}
          </div>
        )}

        {isEmptyCompetition ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 p-5 text-center text-xs text-slate-400">
            Not ranked in {selectedCard.fullLabel} yet. Every finished race that scores points moves
            a rider up the ladder.
          </div>
        ) : null}

        {/* 90-Day Points Chart */}
        <PointsHistoryChart
          key={`${profileId}-${selectedJersey}`}
          scoring={activeScoring}
          competition={selectedJersey}
          currentLadder={activeLadder}
          profileId={profileId}
          isOwnProfile={isOwnProfile}
          nowSec={nowSec}
        />

        {/* Standings Places Grid */}
        <PlacesGrid
          places={placesObj}
          womenCatPlace={activeLadder?.places?.women}
          isLoading={rankingsStatus === 'loading'}
        />

        {/* Points Breakdown */}
        <BreakdownSection
          breakdown={breakdown}
          competition={selectedJersey}
          profileId={profileId}
          isOwnProfile={isOwnProfile}
          isLoading={rankingsStatus === 'loading'}
        />

        {/* Collapsible Tier Cutoffs & Distribution */}
        <TierLadderDrawer
          competition={selectedJersey}
          currentLadder={activeLadder}
          isOpen={showTierDrawer}
          onToggle={() => setShowTierDrawer((open) => !open)}
          population={tierPopData}
          isLoading={tierPopStatus === 'loading'}
          error={tierPopError}
        />
      </div>
    </div>
  );
}
