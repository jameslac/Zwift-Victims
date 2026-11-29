import type {
  ZwiftRacingBreakdownAward,
  ZwiftRacingCompetitionBreakdown,
  ZwiftRacingCompetitionId,
  ZwiftRacingLadderPosition,
  ZwiftRacingOverview,
  ZwiftRacingRider,
  ZwiftRacingRiderRankingsData,
  ZwiftRacingScoringPoint,
  ZwiftRacingTierRank,
} from '../api/zwiftRacing';
import { ordinal } from './headToHead';

export interface RankingCompetitionMeta {
  id: ZwiftRacingCompetitionId;
  label: string;
  fullLabel: string;
  color: string;
  borderColor: string;
  softBg: string;
}

export const RANKING_COMPETITIONS: readonly RankingCompetitionMeta[] = [
  {
    id: 'gc',
    label: 'GC',
    fullLabel: 'General Classification',
    color: '#fc6719',
    borderColor: 'rgba(252, 103, 25, 0.45)',
    softBg: 'rgba(252, 103, 25, 0.14)',
  },
  {
    id: 'sprint',
    label: 'Sprint',
    fullLabel: 'Sprint',
    color: '#6ea84f',
    borderColor: 'rgba(110, 168, 79, 0.45)',
    softBg: 'rgba(110, 168, 79, 0.14)',
  },
  {
    id: 'climb',
    label: 'KQOM',
    fullLabel: 'King / Queen of the Mountains',
    color: '#d94848',
    borderColor: 'rgba(217, 72, 72, 0.45)',
    softBg: 'rgba(217, 72, 72, 0.14)',
  },
  {
    id: 'tt',
    label: 'TT',
    fullLabel: 'Time Trial',
    color: '#8a70d6',
    borderColor: 'rgba(138, 112, 214, 0.45)',
    softBg: 'rgba(138, 112, 214, 0.14)',
  },
];

export function getCompetitionMeta(id: ZwiftRacingCompetitionId): RankingCompetitionMeta {
  return RANKING_COMPETITIONS.find((c) => c.id === id) ?? RANKING_COMPETITIONS[0];
}

export interface RankTierMeta {
  tier: number;
  name: string;
  material: 'iron' | 'bronze' | 'silver' | 'gold' | 'champion' | 'legend';
  fill: string;
  stroke: string;
  textColor: string;
}

export const RANK_TIER_META: Record<number, RankTierMeta> = {
  1: {
    tier: 1,
    name: 'Rookie',
    material: 'iron',
    fill: '#5d636c',
    stroke: '#9ca3af',
    textColor: '#ffffff',
  },
  2: {
    tier: 2,
    name: 'Amateur',
    material: 'bronze',
    fill: '#b07340',
    stroke: '#d69e6e',
    textColor: '#1c140d',
  },
  3: {
    tier: 3,
    name: 'Elite',
    material: 'silver',
    fill: '#c2c7d0',
    stroke: '#e5e7eb',
    textColor: '#181b20',
  },
  4: {
    tier: 4,
    name: 'Pro',
    material: 'gold',
    fill: '#d9ad3b',
    stroke: '#facc15',
    textColor: '#1b1507',
  },
  5: {
    tier: 5,
    name: 'Champion',
    material: 'champion',
    fill: '#eab93a',
    stroke: '#fde047',
    textColor: '#1a1304',
  },
  6: {
    tier: 6,
    name: 'Legend',
    material: 'legend',
    fill: '#2563eb',
    stroke: '#60a5fa',
    textColor: '#ffffff',
  },
};

export function getTierMeta(tier: number | undefined): RankTierMeta {
  if (typeof tier === 'number' && tier in RANK_TIER_META) {
    return RANK_TIER_META[tier];
  }
  return RANK_TIER_META[1];
}

export function formatTierName(
  rank: Pick<ZwiftRacingTierRank, 'tier' | 'division'> | null | undefined,
): string {
  if (!rank || typeof rank.tier !== 'number' || !(rank.tier in RANK_TIER_META)) {
    return 'Unranked';
  }
  const tierName = RANK_TIER_META[rank.tier].name;
  if (rank.tier === 6 || rank.division == null) return tierName;
  return `${tierName} ${rank.division}`;
}

export function getNextTierRank(
  rank: Pick<ZwiftRacingTierRank, 'tier' | 'division'> | null | undefined,
): { tier: number; division: number | null } | null {
  if (!rank || typeof rank.tier !== 'number' || rank.tier >= 6) return null;
  if (typeof rank.division === 'number' && rank.division > 1) {
    return { tier: rank.tier, division: rank.division - 1 };
  }
  if (rank.tier === 5) {
    return { tier: 6, division: null };
  }
  return { tier: rank.tier + 1, division: 3 };
}

export function tierRankValue(
  rank: Pick<ZwiftRacingTierRank, 'tier' | 'division'> | null | undefined,
): number {
  if (!rank || typeof rank.tier !== 'number' || !Number.isFinite(rank.tier)) return -1;
  if (rank.tier === 6 || rank.division == null) return rank.tier * 4;
  return rank.tier * 4 - rank.division;
}

export function getDivisionSegmentFill(
  position: Pick<ZwiftRacingLadderPosition, 'tier' | 'division' | 'progress'> | null | undefined,
  segment: 1 | 2 | 3,
): number {
  if (!position || typeof position.tier !== 'number') return 0;
  if (position.tier >= 6 || position.division == null) return 1;
  const activeSegment = 4 - position.division;
  if (segment < activeSegment) return 1;
  if (segment > activeSegment) return 0;
  const prog =
    typeof position.progress === 'number' && Number.isFinite(position.progress)
      ? position.progress
      : 0;
  return Math.min(1, Math.max(0, prog));
}

export function formatPoints(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val) || val <= 0) return '—';
  return Math.round(val).toLocaleString('en-US');
}

export function formatAwardPoints(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val) || val <= 0) return '—';
  if (val >= 9.95) return Math.round(val).toLocaleString('en-US');
  const oneDec = val.toFixed(1);
  return oneDec === '0.0' ? '<0.1' : oneDec.replace(/\.0$/, '');
}

export function formatSharePct(share: number | null | undefined): string {
  if (share == null || !Number.isFinite(share)) return '—';
  if (share <= 0) return '0%';
  const pct = share * 100;
  return pct < 0.1 ? '<0.1%' : `${pct.toFixed(1)}%`;
}

export function buildZwiftRacingRankingsUrl(
  riderId: number,
  jersey?: ZwiftRacingCompetitionId,
): string {
  const base = `https://zwiftracing.app/riders/${riderId}/rankings`;
  return jersey && jersey !== 'gc' ? `${base}?jersey=${jersey}` : base;
}

export function roundProportional(values: number[], target: number): number[] {
  const sum = values.reduce((acc, v) => acc + v, 0);
  if (values.length === 0 || !Number.isFinite(sum) || Math.abs(sum - target) > 0.5) {
    return values.map((v) => Math.round(v));
  }
  const floors = values.map((v) => Math.floor(v));
  let remainder = Math.round(target) - floors.reduce((acc, v) => acc + v, 0);
  const byRem = values
    .map((v, idx) => ({ idx, rem: v - Math.floor(v) }))
    .sort((a, b) => b.rem - a.rem || a.idx - b.idx);
  const result = [...floors];
  for (const item of byRem) {
    if (remainder <= 0) break;
    result[item.idx] += 1;
    remainder -= 1;
  }
  return result;
}

export interface PointsBreakdownCountedRow {
  kind: 'counted';
  key: string;
  eventId: string;
  title: string;
  time?: number;
  expiresAt?: number;
  resultSummary: string;
  whyNote?: string;
  isSmallField: boolean;
  awarded: number;
  earned: number;
  counts: number;
  share: number;
}

export interface PointsBreakdownTailRow {
  kind: 'tail';
  key: 'tail';
  count: number;
  expiresAt?: number;
  counts: number;
  share: number;
}

export interface PointsBreakdownNotCountedRow {
  kind: 'notCounted';
  key: string;
  eventId: string;
  title: string;
  time?: number;
  earned: number;
  reasonLabel: string;
}

export interface PointsBreakdownTotalRow {
  kind: 'total';
  key: 'total';
  counts: number;
}

export type PointsBreakdownRow =
  | PointsBreakdownCountedRow
  | PointsBreakdownTailRow
  | PointsBreakdownNotCountedRow
  | PointsBreakdownTotalRow;

export interface NextToLeaveSummary {
  title: string | null;
  count: number;
  expiresAt: number;
  counts: number;
}

export interface PointsBreakdownSummary {
  rows: PointsBreakdownRow[];
  totalPoints: number;
  nextToLeave: NextToLeaveSummary | null;
  hasRows: boolean;
}

function formatAwardResult(award: ZwiftRacingBreakdownAward): string {
  if (typeof award.position !== 'number' || !Number.isFinite(award.position)) return '—';
  const pos = ordinal(Math.round(award.position));
  const pen = award.penLabel?.trim() ? ` in ${award.penLabel.trim()}` : '';
  const finishers =
    typeof award.finishers === 'number' && Number.isFinite(award.finishers)
      ? ` of ${Math.round(award.finishers)}`
      : '';
  return `${pos}${pen}${finishers}`;
}

export function buildPointsBreakdown(
  breakdown: ZwiftRacingCompetitionBreakdown | null | undefined,
): PointsBreakdownSummary {
  if (!breakdown) {
    return { rows: [], totalPoints: 0, nextToLeave: null, hasRows: false };
  }

  const counted = Array.isArray(breakdown.counted) ? breakdown.counted : [];
  const tail =
    breakdown.tail && typeof breakdown.tail.count === 'number' && breakdown.tail.count > 0
      ? breakdown.tail
      : null;
  const notCounted = Array.isArray(breakdown.notCounted) ? breakdown.notCounted : [];

  if (counted.length === 0 && !tail && notCounted.length === 0) {
    return { rows: [], totalPoints: 0, nextToLeave: null, hasRows: false };
  }

  const rawAdds: number[] = [
    ...counted.map((a) => (typeof a.adds === 'number' && Number.isFinite(a.adds) ? a.adds : 0)),
    ...(tail ? [typeof tail.adds === 'number' && Number.isFinite(tail.adds) ? tail.adds : 0] : []),
  ];
  const rawTotal = rawAdds.reduce((sum, v) => sum + v, 0);
  const totalPoints =
    typeof breakdown.points === 'number' && Number.isFinite(breakdown.points)
      ? breakdown.points
      : rawTotal;
  const itemizedTarget = Math.abs(rawTotal - totalPoints) <= 0.5 ? totalPoints : rawTotal;

  const roundedCounts = roundProportional(rawAdds, itemizedTarget);
  const roundedShares = roundProportional(
    rawAdds.map((v) => (itemizedTarget > 0 ? (v / itemizedTarget) * 100 : 0)),
    100,
  );

  const rows: PointsBreakdownRow[] = [];

  counted.forEach((award, idx) => {
    const rawValue = typeof award.value === 'number' && Number.isFinite(award.value) ? award.value : 0;
    const penFactor =
      typeof award.penFactor === 'number' && Number.isFinite(award.penFactor)
        ? award.penFactor
        : 1;
    const isSmallField = penFactor < 1;
    const earned = rawValue * penFactor;
    const strongerCount =
      typeof award.why?.aheadOfStronger === 'number' && award.why.aheadOfStronger > 0
        ? Math.round(award.why.aheadOfStronger)
        : 0;

    rows.push({
      kind: 'counted',
      key: `c-${award.eventId ?? idx}-${award.time ?? idx}`,
      eventId: String(award.eventId ?? ''),
      title: award.title?.trim() || 'Untitled race',
      time: typeof award.time === 'number' && Number.isFinite(award.time) ? award.time : undefined,
      expiresAt:
        typeof award.expiresAt === 'number' && Number.isFinite(award.expiresAt)
          ? award.expiresAt
          : undefined,
      resultSummary: formatAwardResult(award),
      whyNote: strongerCount > 0 ? `Beat ${strongerCount} higher-ranked` : undefined,
      isSmallField,
      awarded: rawValue,
      earned,
      counts: roundedCounts[idx] ?? 0,
      share: roundedShares[idx] ?? 0,
    });
  });

  if (tail) {
    const tailIdx = counted.length;
    rows.push({
      kind: 'tail',
      key: 'tail',
      count: Math.round(tail.count ?? 0),
      expiresAt:
        typeof tail.expiresAt === 'number' && Number.isFinite(tail.expiresAt)
          ? tail.expiresAt
          : undefined,
      counts: roundedCounts[tailIdx] ?? 0,
      share: roundedShares[tailIdx] ?? 0,
    });
  }

  notCounted.forEach((entry, idx) => {
    rows.push({
      kind: 'notCounted',
      key: `n-${entry.eventId ?? idx}-${entry.time ?? idx}`,
      eventId: String(entry.eventId ?? ''),
      title: entry.title?.trim() || 'Untitled race',
      time: typeof entry.time === 'number' && Number.isFinite(entry.time) ? entry.time : undefined,
      earned: typeof entry.value === 'number' && Number.isFinite(entry.value) ? entry.value : 0,
      reasonLabel:
        entry.reason === 'better-race-that-day'
          ? 'Not counted: better race that day'
          : entry.reason || 'Not counted',
    });
  });

  const countedSum = roundedCounts.reduce((sum, v) => sum + v, 0);
  rows.push({
    kind: 'total',
    key: 'total',
    counts: countedSum,
  });

  let nextToLeave: NextToLeaveSummary | null = null;
  for (const award of counted) {
    if (typeof award.expiresAt !== 'number' || !Number.isFinite(award.expiresAt)) continue;
    if (!nextToLeave || award.expiresAt < nextToLeave.expiresAt) {
      nextToLeave = {
        title: award.title?.trim() || 'Untitled race',
        count: 1,
        expiresAt: award.expiresAt,
        counts: typeof award.adds === 'number' && Number.isFinite(award.adds) ? award.adds : 0,
      };
    }
  }
  if (tail && typeof tail.expiresAt === 'number' && Number.isFinite(tail.expiresAt)) {
    if (!nextToLeave || tail.expiresAt < nextToLeave.expiresAt) {
      nextToLeave = {
        title: null,
        count: Math.round(tail.count ?? 0),
        expiresAt: tail.expiresAt,
        counts: typeof tail.adds === 'number' && Number.isFinite(tail.adds) ? tail.adds : 0,
      };
    }
  }

  return {
    rows,
    totalPoints: Math.round(totalPoints),
    nextToLeave,
    hasRows: true,
  };
}

export interface PointsTimelinePoint {
  key: string;
  time: number;
  eventId: string;
  title: string;
  kind: 'race' | 'expiry' | 'today';
  totalPoints: number | null;
  racePoints: number | null;
  rank: ZwiftRacingTierRank | null;
  isCounted: boolean;
  isNotCountedToday: boolean;
}

export interface PointsTimelineResult {
  points: PointsTimelinePoint[];
  minT: number;
  maxT: number;
  xTicks: number[];
  totalMax: number;
  totalTicks: number[];
  barMax: number | null;
  barTicks: number[];
}

function niceAxisScale(rawMax: number, segments = 4): { max: number; ticks: number[] } {
  const safeMax = Math.max(10, rawMax);
  const rawStep = safeMax / segments;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const residual = rawStep / magnitude;
  const niceMult = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 2.5 ? 2.5 : residual <= 5 ? 5 : 10;
  const step = Math.max(1, niceMult * magnitude);
  const max = Math.ceil(safeMax / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= max + 0.001; v += step) {
    ticks.push(Math.round(v));
  }
  return { max, ticks };
}

export function buildPointsTimeline(
  scoring: ZwiftRacingScoringPoint[] | null | undefined,
  competition: ZwiftRacingCompetitionId,
  currentLadder: ZwiftRacingLadderPosition | null | undefined,
  nowSec: number = Math.floor(Date.now() / 1000),
): PointsTimelineResult {
  const rawList = Array.isArray(scoring) ? scoring : [];
  const points: PointsTimelinePoint[] = [];

  rawList.forEach((item, idx) => {
    if (typeof item.time !== 'number' || !Number.isFinite(item.time)) return;
    const rankObj = item[competition] ?? null;
    const totalPoints =
      rankObj && typeof rankObj.points === 'number' && Number.isFinite(rankObj.points)
        ? rankObj.points
        : null;
    const rawBar = item.points?.[competition];
    const racePoints =
      item.kind !== 'expiry' && typeof rawBar === 'number' && Number.isFinite(rawBar) && rawBar > 0
        ? rawBar
        : null;

    if (totalPoints === null && racePoints === null) return;

    const kind: PointsTimelinePoint['kind'] = item.kind === 'expiry' ? 'expiry' : 'race';
    const isCounted = kind === 'race' && item.counted?.[competition] === true;
    const isNotCountedToday =
      kind === 'race' && !isCounted && item.awarded?.[competition] === true;

    points.push({
      key: `${kind}-${item.eventId ?? idx}-${item.time}-${idx}`,
      time: item.time,
      eventId: String(item.eventId ?? ''),
      title: item.title?.trim() || 'Untitled race',
      kind,
      totalPoints,
      racePoints,
      rank: rankObj,
      isCounted,
      isNotCountedToday,
    });
  });

  points.sort((a, b) => a.time - b.time);

  const curPoints =
    currentLadder && typeof currentLadder.points === 'number' && currentLadder.points > 0
      ? currentLadder.points
      : null;
  if (curPoints !== null && points.length > 0) {
    const todayDay = Math.floor(nowSec / 86400);
    const hasTodayPoint = points.some((pt) => Math.floor(pt.time / 86400) === todayDay);
    if (!hasTodayPoint) {
      points.push({
        key: 'today',
        time: nowSec,
        eventId: '',
        title: 'Current points',
        kind: 'today',
        totalPoints: curPoints,
        racePoints: null,
        rank: {
          tier: currentLadder?.tier,
          division: currentLadder?.division,
          points: curPoints,
        },
        isCounted: false,
        isNotCountedToday: false,
      });
    }
  }

  if (points.length === 0) {
    return {
      points: [],
      minT: nowSec - 90 * 86400,
      maxT: nowSec,
      xTicks: [],
      totalMax: 100,
      totalTicks: [0, 25, 50, 75, 100],
      barMax: null,
      barTicks: [],
    };
  }

  const firstT = points[0].time;
  const lastT = points[points.length - 1].time;
  const span = Math.max(86400, lastT - firstT);
  const minT = firstT - span * 0.02;
  const maxT = lastT + span * 0.02;

  const xTicks =
    points.length === 1
      ? [firstT]
      : [0, 1 / 3, 2 / 3, 1].map((frac) => Math.round(firstT + (lastT - firstT) * frac));

  const totalValues = points
    .map((pt) => pt.totalPoints)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const rawTotalMax = totalValues.length > 0 ? Math.max(...totalValues) * 1.1 : 100;
  const totalScale = niceAxisScale(rawTotalMax, 4);

  const barValues = points
    .map((pt) => pt.racePoints)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const barScale = barValues.length > 0 ? niceAxisScale(Math.max(...barValues) * 1.15, 4) : null;

  return {
    points,
    minT,
    maxT,
    xTicks: [...new Set(xTicks)],
    totalMax: totalScale.max,
    totalTicks: totalScale.ticks,
    barMax: barScale?.max ?? null,
    barTicks: barScale?.ticks ?? [],
  };
}

export interface JerseyOverviewCard {
  id: ZwiftRacingCompetitionId;
  label: string;
  fullLabel: string;
  color: string;
  borderColor: string;
  softBg: string;
  ladder: ZwiftRacingLadderPosition | null;
  pointsDelta7d: number | null;
  categoryPlace: { place: number; total: number; category?: number } | null;
  overallPlace: { rank: number; total: number } | null;
  isRanked: boolean;
}

export function buildJerseyOverviewCards(
  rider: ZwiftRacingRider | null,
  overview: ZwiftRacingOverview | null,
  rankingsData: ZwiftRacingRiderRankingsData | null,
  ladderMode: 'open' | 'women',
): JerseyOverviewCard[] {
  return RANKING_COMPETITIONS.map((meta) => {
    const overviewEntry = overview?.rankings?.[meta.id];
    const compDetail = rankingsData?.competitions?.[meta.id];
    const riderLadder = rider?.ladder?.[meta.id] ?? null;
    const overviewLadder = overviewEntry?.ladder ?? null;
    const ladder = riderLadder ?? overviewLadder;

    const pointsDelta7d =
      typeof overviewEntry?.pointsDelta7d === 'number' && Number.isFinite(overviewEntry.pointsDelta7d)
        ? Math.round(overviewEntry.pointsDelta7d)
        : typeof overviewEntry?.delta7d === 'number' && Number.isFinite(overviewEntry.delta7d)
          ? Math.round(overviewEntry.delta7d)
          : null;

    let categoryPlace: JerseyOverviewCard['categoryPlace'] = null;
    if (ladderMode === 'women') {
      const wLadder = ladder?.places?.women;
      const wOverview = overviewEntry?.women;
      if (wLadder && typeof wLadder.place === 'number' && typeof wLadder.total === 'number') {
        categoryPlace = { place: wLadder.place, total: wLadder.total };
      } else if (
        wOverview &&
        typeof wOverview.place === 'number' &&
        typeof wOverview.total === 'number'
      ) {
        categoryPlace = {
          place: wOverview.place,
          total: wOverview.total,
          category: typeof wOverview.category === 'number' ? wOverview.category : undefined,
        };
      }
    } else {
      const cLadder = ladder?.places?.category;
      const cOverview = overviewEntry?.open;
      const cDetail = compDetail?.places?.category;
      if (cLadder && typeof cLadder.place === 'number' && typeof cLadder.total === 'number') {
        categoryPlace = {
          place: cLadder.place,
          total: cLadder.total,
          category: typeof cLadder.category === 'number' ? cLadder.category : undefined,
        };
      } else if (
        cOverview &&
        typeof cOverview.place === 'number' &&
        typeof cOverview.total === 'number'
      ) {
        categoryPlace = {
          place: cOverview.place,
          total: cOverview.total,
          category: typeof cOverview.category === 'number' ? cOverview.category : undefined,
        };
      } else if (cDetail && typeof cDetail.rank === 'number' && typeof cDetail.total === 'number') {
        categoryPlace = { place: cDetail.rank, total: cDetail.total };
      }
    }

    const rawOverall = ladder?.places?.overall ?? compDetail?.places?.overall;
    const overallPlace =
      rawOverall && typeof rawOverall.rank === 'number' && typeof rawOverall.total === 'number'
        ? { rank: rawOverall.rank, total: rawOverall.total }
        : null;

    return {
      ...meta,
      ladder,
      pointsDelta7d,
      categoryPlace,
      overallPlace,
      isRanked: ladder != null && typeof ladder.tier === 'number',
    };
  });
}
