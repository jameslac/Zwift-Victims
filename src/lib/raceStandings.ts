import type {
  ZwiftActivityDetail,
  ZwiftCompetitionMetrics,
  ZwiftEventSubgroup,
  ZwiftProfile,
  ZwiftPublicEvent,
  ZwiftRaceResultEntry,
} from '../api/zwiftCore';
import type { ZwiftPowerRaceEntry } from '../api/zwiftPower';
import type {
  ZwiftRacingEventPen,
  ZwiftRacingEventResponse,
  ZwiftRacingEventRider,
  ZwiftRacingRaceEntry,
} from '../api/zwiftRacing';
import {
  decodeHtmlEntities,
  extractCoreZrs,
  formatZpRiderCategory,
  subgroupCategoryLabel,
  zpNum,
} from './rideHistory';

export type PenSystem = 'zrs' | 'category_enforcement' | 'category';
export type ExpectedPositionMode = 'route' | 'overall';
export type WeightSource = 'zp' | 'zr' | 'core' | 'profile';

export interface PenOption {
  key: string;
  subgroupId: number | null;
  category?: string;
  label: string;
  rangeLabel?: string;
}

export interface SplitPair {
  w?: number;
  wkg?: number;
}

export const POWER_CURVE_INTERVALS = [
  { key: 's5', label: '5s' },
  { key: 's15', label: '15s' },
  { key: 's30', label: '30s' },
  { key: 'm1', label: '1m' },
  { key: 'm2', label: '2m' },
  { key: 'm5', label: '5m' },
  { key: 'm20', label: '20m' },
] as const;

export type PowerCurveKey = (typeof POWER_CURVE_INTERVALS)[number]['key'];
export type PowerCurveSplits = Record<PowerCurveKey, SplitPair>;

export interface UnifiedStandingRow {
  key: string;
  riderId: number;
  name: string;
  team?: string;
  rank?: number;
  zpPlace?: number;
  zpOverallPlace?: number;
  riderCategory?: string;
  categorySource?: 'zp' | 'core' | 'profile';
  zrsScore?: number;
  zrsDelta?: number;
  velo?: number;
  veloDelta?: number;
  expectedPosition?: number;
  routeExpectedPosition?: number;
  overallExpectedPosition?: number;
  seedExpectedPosition?: number;
  expectedPlaceRange?: { low?: number; high?: number };
  phenotype?: string;
  weightGrams?: number;
  weightSource?: WeightSource;
  timeSec?: number;
  gapSec?: number;
  avgWatts?: number;
  np?: number;
  avgWkg?: number;
  avgHr?: number;
  maxHr?: number;
  avgSpeedMps?: number;
  maxSpeedMps?: number;
  splits: PowerCurveSplits;
  didNotFinish: boolean;
  disqualified: boolean;
  penalty?: string;
  upg: boolean;
  flaggedCheating: boolean;
  flaggedSandbagging: boolean;
  hiddenOnZp: boolean;
  sources: {
    core: boolean;
    zr: boolean;
    zpView: boolean;
    zpZwift: boolean;
  };
}

const LABEL_TO_CAT: Record<string, string> = {
  '1': 'A',
  '2': 'B',
  '3': 'C',
  '4': 'D',
  '5': 'E',
};

const CAT_TO_LABEL: Record<string, string> = {
  A: '1',
  'A+': '1',
  B: '2',
  C: '3',
  D: '4',
  E: '5',
};

const PHENOTYPE_LABELS: Record<string, string> = {
  allrounder: 'All-Rounder',
  timetrialist: 'Time Trialist',
  tt: 'Time Trialist',
  sprinter: 'Sprinter',
  puncheur: 'Puncheur',
  pursuiter: 'Pursuiter',
  climber: 'Climber',
};

export function formatPhenotype(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  return PHENOTYPE_LABELS[key] ?? raw;
}

function hasZrsBounds(text: string | null | undefined): boolean {
  if (!text) return false;
  const nums = text.match(/\d+/g);
  return Boolean(nums?.some((n) => Number(n) >= 50));
}

function normalizeRangeText(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\s*\bMax\b\s*$/i, '').replace(/\s*-\s*/g, '–').trim();
  return cleaned || undefined;
}

function formatPaceRange(sg: ZwiftEventSubgroup | undefined, penSystem: PenSystem): string | undefined {
  if (!sg || penSystem === 'zrs') return undefined;
  const from = typeof sg.fromPaceValue === 'number' ? sg.fromPaceValue : 0;
  const to = typeof sg.toPaceValue === 'number' ? sg.toPaceValue : 0;
  if (to <= 0 || to > 10) return undefined;
  return from > 0 ? `${from.toFixed(1)}–${to.toFixed(1)} W/kg` : `≤${to.toFixed(1)} W/kg`;
}

export function detectPenSystem(
  publicEvent?: ZwiftPublicEvent,
  zrEvent?: ZwiftRacingEventResponse | null,
): PenSystem {
  if (
    typeof publicEvent?.accessExpression === 'string' &&
    /scoring\./i.test(publicEvent.accessExpression)
  ) {
    return 'zrs';
  }
  if (hasZrsBounds(publicEvent?.rangeAccessLabel)) return 'zrs';
  if (publicEvent?.eventSubgroups?.some((sg) => hasZrsBounds(sg.rangeAccessLabel))) return 'zrs';
  if (zrEvent?.pens?.some((p) => hasZrsBounds(p.rangeLabel))) return 'zrs';
  if (publicEvent?.categoryEnforcement) return 'category_enforcement';
  return 'category';
}

function findMatchingZrPen(
  zrEvent: ZwiftRacingEventResponse | null | undefined,
  subgroupId: number | null,
  category: string | undefined,
): ZwiftRacingEventPen | undefined {
  const pens = zrEvent?.pens;
  if (!pens || pens.length === 0) return undefined;
  if (subgroupId != null) {
    const byId = pens.find((p) => Number(p.id) === subgroupId);
    if (byId) return byId;
  }
  if (category) {
    const base = category.trim().toUpperCase().replace(/\+$/, '');
    const byName = pens.find((p) => p.name?.trim().toUpperCase() === base);
    if (byName) return byName;
  }
  return undefined;
}

export function buildPenOptions(
  publicEvent?: ZwiftPublicEvent,
  zrEvent?: ZwiftRacingEventResponse | null,
  zpViewResults: ZwiftPowerRaceEntry[] = [],
  zpZwiftResults: ZwiftPowerRaceEntry[] = [],
): { penSystem: PenSystem; pens: PenOption[] } {
  const penSystem = detectPenSystem(publicEvent, zrEvent);
  const subgroups = publicEvent?.eventSubgroups ?? [];

  if (subgroups.length > 0) {
    const pens: PenOption[] = subgroups.map((sg) => {
      const cat = subgroupCategoryLabel(sg);
      const zrPen = findMatchingZrPen(zrEvent, sg.id, cat);
      const rangeLabel =
        normalizeRangeText(sg.rangeAccessLabel) ??
        normalizeRangeText(zrPen?.rangeLabel) ??
        formatPaceRange(sg, penSystem);
      const baseName = cat ? (penSystem === 'zrs' ? `Pen ${cat}` : `Cat ${cat}`) : sg.name || `Pen ${sg.id}`;
      return {
        key: `sg-${sg.id}`,
        subgroupId: sg.id,
        category: cat,
        label: rangeLabel ? `${baseName} · ${rangeLabel}` : baseName,
        rangeLabel,
      };
    });
    return { penSystem, pens };
  }

  const zrPens = zrEvent?.pens ?? [];
  if (zrPens.length > 0) {
    const pens: PenOption[] = zrPens.map((pen, idx) => {
      const cat = pen.name?.trim().toUpperCase() || undefined;
      const subgroupId = pen.id && /^\d+$/.test(String(pen.id)) ? Number(pen.id) : null;
      const rangeLabel = normalizeRangeText(pen.rangeLabel);
      const baseName = cat ? (penSystem === 'zrs' ? `Pen ${cat}` : `Cat ${cat}`) : `Pen ${idx + 1}`;
      return {
        key: `zr-${pen.id ?? cat ?? idx}`,
        subgroupId,
        category: cat,
        label: rangeLabel ? `${baseName} · ${rangeLabel}` : baseName,
        rangeLabel,
      };
    });
    return { penSystem, pens };
  }

  const fallbackCats = new Set<string>();
  for (const entry of zpViewResults) {
    const cat = entry.category?.trim().toUpperCase().replace(/\+$/, '');
    if (cat) fallbackCats.add(cat);
  }
  for (const entry of zpZwiftResults) {
    const lbl = entry.label != null ? LABEL_TO_CAT[String(entry.label).trim()] : undefined;
    if (lbl) fallbackCats.add(lbl);
  }

  const pens: PenOption[] = Array.from(fallbackCats)
    .sort()
    .map((cat) => ({
      key: `cat-${cat}`,
      subgroupId: null,
      category: cat,
      label: penSystem === 'zrs' ? `Pen ${cat}` : `Cat ${cat}`,
    }));
  return { penSystem, pens };
}

function extractZpUidSubgroupId(uid: unknown): number | undefined {
  if (typeof uid !== 'string') return undefined;
  const match = uid.trim().match(/^(\d+)_/);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function matchesZpViewPen(
  entry: ZwiftPowerRaceEntry,
  pen: PenOption | null,
  totalPens: number,
): boolean {
  if (!pen) return true;
  if (pen.subgroupId != null) {
    const uidSg = extractZpUidSubgroupId(entry.uid);
    if (uidSg != null) return uidSg === pen.subgroupId;
    if (typeof entry.uid === 'string' && entry.uid.trim() === String(pen.subgroupId)) {
      return true;
    }
  }
  const penCat = pen.category?.trim().toUpperCase().replace(/\+$/, '');
  if (penCat && typeof entry.category === 'string' && entry.category.trim()) {
    return entry.category.trim().toUpperCase().replace(/\+$/, '') === penCat;
  }
  const expectedLbl = penCat ? CAT_TO_LABEL[penCat] : undefined;
  if (expectedLbl && entry.label != null && String(entry.label).trim() !== '') {
    return String(entry.label).trim() === expectedLbl;
  }
  return totalPens <= 1;
}

function matchesZpZwiftPen(
  entry: ZwiftPowerRaceEntry,
  pen: PenOption | null,
  totalPens: number,
): boolean {
  if (!pen) return true;
  if (pen.subgroupId != null) {
    const uidSg = extractZpUidSubgroupId(entry.uid);
    if (uidSg != null) return uidSg === pen.subgroupId;
  }
  const penCat = pen.category?.trim().toUpperCase().replace(/\+$/, '');
  const expectedLbl = penCat ? CAT_TO_LABEL[penCat] : undefined;
  if (expectedLbl && entry.label != null && String(entry.label).trim() !== '') {
    return String(entry.label).trim() === expectedLbl;
  }
  if (penCat && typeof entry.category === 'string' && entry.category.trim()) {
    return entry.category.trim().toUpperCase().replace(/\+$/, '') === penCat;
  }
  return totalPens <= 1;
}

function finiteNum(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function positiveNum(v: unknown): number | undefined {
  const n = finiteNum(v);
  return n !== undefined && n > 0 ? n : undefined;
}

function positiveZpNum(v: unknown): number | undefined {
  const n = zpNum(v);
  return n !== undefined && n > 0 ? n : undefined;
}

function nonEmptyDecoded(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const decoded = decodeHtmlEntities(raw).trim();
  return decoded || undefined;
}

interface RawSplitInputs {
  rawW?: number;
  rawWkg?: number;
}

function resolveSplitFromCanonicalWeight(
  input: RawSplitInputs,
  weightKg: number | undefined,
): SplitPair {
  const validWeightKg = positiveNum(weightKg);
  const { rawW, rawWkg } = input;
  const w =
    rawW !== undefined
      ? Math.round(rawW)
      : rawWkg !== undefined && validWeightKg !== undefined
        ? Math.round(rawWkg * validWeightKg)
        : undefined;
  const wkg =
    rawW !== undefined && validWeightKg !== undefined
      ? Math.round(rawW) / validWeightKg
      : rawWkg !== undefined
        ? rawWkg
        : w !== undefined && validWeightKg !== undefined
          ? w / validWeightKg
          : undefined;
  return { w, wkg };
}

export function makeSplit(
  zpWatts: unknown,
  zpWkg: unknown,
  zrWkg: number | undefined,
  coreWatts: number | undefined,
  weightKg: number | undefined,
  zrWatts?: number,
): SplitPair {
  return resolveSplitFromCanonicalWeight(
    {
      rawW: positiveZpNum(zpWatts) ?? positiveNum(coreWatts) ?? positiveNum(zrWatts),
      rawWkg: positiveNum(zrWkg) ?? positiveZpNum(zpWkg),
    },
    weightKg,
  );
}

function profileActualCategory(
  metrics: ZwiftCompetitionMetrics | null | undefined,
  isFemale: boolean,
): string | undefined {
  if (!metrics) return undefined;
  const open = metrics.category?.trim() || undefined;
  const women = metrics.categoryWomen?.trim() || undefined;
  if (isFemale && women) {
    return open && open !== women ? `${women} (W) / ${open}` : `${women} (W)`;
  }
  return open ?? women;
}

export function mergePenStandings(opts: {
  selectedPen: PenOption | null;
  totalPensCount: number;
  coreResults: ZwiftRaceResultEntry[];
  zrEvent?: ZwiftRacingEventResponse | null;
  zpViewResults: ZwiftPowerRaceEntry[];
  zpZwiftResults: ZwiftPowerRaceEntry[];
  zpViewLoaded: boolean;
  targetRiderId: number;
  targetProfile?: ZwiftProfile;
  loggedInProfile?: ZwiftProfile | null;
  riderProfiles?: ReadonlyMap<number, ZwiftProfile>;
  eventDistanceMeters?: number;
  targetActivityDetail?: ZwiftActivityDetail;
  targetZpEntry?: ZwiftPowerRaceEntry;
  targetZrEntry?: ZwiftRacingRaceEntry;
}): UnifiedStandingRow[] {
  const {
    selectedPen,
    totalPensCount,
    coreResults,
    zrEvent,
    zpViewResults,
    zpZwiftResults,
    zpViewLoaded,
    targetRiderId,
    targetProfile,
    loggedInProfile,
    riderProfiles,
    eventDistanceMeters,
    targetActivityDetail,
    targetZpEntry,
    targetZrEntry,
  } = opts;

  const zrPen = findMatchingZrPen(
    zrEvent,
    selectedPen?.subgroupId ?? null,
    selectedPen?.category,
  );
  const zrRiders = zrPen?.riders ?? [];
  const zpViewPen = zpViewResults.filter((e) => matchesZpViewPen(e, selectedPen, totalPensCount));
  const zpZwiftPen = zpZwiftResults.filter((e) => matchesZpZwiftPen(e, selectedPen, totalPensCount));
  const zpViewHasData = zpViewLoaded && zpViewResults.length > 0;

  interface Bundle {
    riderId: number;
    core?: ZwiftRaceResultEntry;
    zr?: ZwiftRacingEventRider;
    zpView?: ZwiftPowerRaceEntry;
    zpZwift?: ZwiftPowerRaceEntry;
  }

  const byRider = new Map<number, Bundle>();
  let syntheticId = -1;

  function ensure(idVal: unknown): Bundle {
    const parsed = Number(idVal);
    const id = Number.isFinite(parsed) && parsed > 0 ? parsed : syntheticId--;
    let b = byRider.get(id);
    if (!b) {
      b = { riderId: id };
      byRider.set(id, b);
    }
    return b;
  }

  for (const core of coreResults) ensure(core.profileId).core = core;
  for (const zr of zrRiders) ensure(zr.riderId).zr = zr;
  for (const zpView of zpViewPen) ensure(zpView.zwid).zpView = zpView;
  for (const zpZwift of zpZwiftPen) ensure(zpZwift.zwid).zpZwift = zpZwift;

  // Phase 1: Per-row canonical attribute resolution via explicit source hierarchies.
  interface BaseStandingRow {
    row: UnifiedStandingRow;
    unfilteredPenRank?: number;
    rawAvgWatts?: number;
    rawAvgWkg?: number;
    rawSplits: Record<PowerCurveKey, RawSplitInputs>;
    rowDistanceMeters?: number;
    rawAvgSpeedMps?: number;
    rawUpstreamGapSec?: number;
  }

  const baseRows: BaseStandingRow[] = [];

  for (const bundle of byRider.values()) {
    const { riderId, core, zr, zpView, zpZwift } = bundle;
    const zpZwiftRec = zpZwift as Record<string, unknown> | undefined;
    const isTarget = riderId > 0 && riderId === targetRiderId;
    const ownZp = isTarget ? targetZpEntry : undefined;
    const ownZr = isTarget ? targetZrEntry : undefined;
    const ownActivity = isTarget ? targetActivityDetail : undefined;

    const resolvedProfile =
      (riderId > 0 ? riderProfiles?.get(riderId) : undefined) ??
      (isTarget ? targetProfile : undefined) ??
      (riderId > 0 && riderId === loggedInProfile?.id ? (loggedInProfile ?? undefined) : undefined);

    const coreName = [core?.profileData?.firstName, core?.profileData?.lastName]
      .filter(Boolean)
      .join(' ')
      .trim();
    const profileName = [resolvedProfile?.firstName, resolvedProfile?.lastName]
      .filter(Boolean)
      .join(' ')
      .trim();
    const name =
      nonEmptyDecoded(coreName) ??
      nonEmptyDecoded(profileName) ??
      nonEmptyDecoded(zpView?.name) ??
      nonEmptyDecoded(zr?.name) ??
      nonEmptyDecoded(zpZwift?.name) ??
      nonEmptyDecoded(ownZp?.name) ??
      (riderId > 0 ? `Rider ${riderId}` : 'Unknown rider');

    const team =
      nonEmptyDecoded(zpView?.tname) ??
      nonEmptyDecoded(zr?.club?.name) ??
      nonEmptyDecoded(zpZwift?.tname) ??
      nonEmptyDecoded(ownZp?.tname);

    const zpZwiftDq =
      typeof zpZwiftRec?.dq_cat === 'string' && zpZwiftRec.dq_cat.trim() !== ''
        ? zpZwiftRec.dq_cat.trim()
        : undefined;
    const penalty =
      zpView?.penalty?.trim() || zpZwiftDq || ownZp?.penalty?.trim() || undefined;
    const didNotFinish = Boolean(zr?.didNotFinish ?? ownZr?.place?.didNotFinish);
    const disqualified = Boolean(
      zr?.disqualified ||
        ownZr?.place?.disqualified ||
        (penalty && /\b(dq|wkg|hr|upg)\b/i.test(penalty)),
    );

    const coreRank = !didNotFinish && !disqualified ? positiveNum(core?.rank) : undefined;
    const zrRank =
      !didNotFinish && !disqualified
        ? (positiveNum(zr?.position) ?? positiveNum(ownZr?.place?.positionInCategory))
        : undefined;
    const unfilteredPenRank = coreRank ?? zrRank;

    const zpPlace =
      positiveNum(zpView?.position_in_cat) ?? positiveNum(ownZp?.position_in_cat);
    const zpZwiftPos = positiveNum(zpZwift?.pos);
    const zpOverallPlace = positiveNum(zpView?.pos) ?? zpZwiftPos ?? positiveNum(ownZp?.pos);

    // Weight hierarchy (all strictly > 0, normalized to grams):
    // 1. ZwiftPower race weight -> 2. ZwiftRacing race weight -> 3. Zwift Core race-entry weight -> 4. Zwift Core profile weight
    const zpWeightKg =
      positiveZpNum(zpView?.weight) ??
      positiveZpNum(zpZwift?.weight) ??
      positiveZpNum(ownZp?.weight);
    const zrWeightKg = positiveNum(zr?.weight) ?? positiveNum(ownZr?.race?.weight);
    const coreWeightGrams = positiveNum(core?.profileData?.weightInGrams);
    const profileWeightGrams = positiveNum(resolvedProfile?.weight);

    let weightGrams: number | undefined;
    let weightSource: WeightSource | undefined;
    if (zpWeightKg !== undefined) {
      weightGrams = Math.round(zpWeightKg * 1000);
      weightSource = 'zp';
    } else if (zrWeightKg !== undefined) {
      weightGrams = Math.round(zrWeightKg * 1000);
      weightSource = 'zr';
    } else if (coreWeightGrams !== undefined) {
      weightGrams = Math.round(coreWeightGrams);
      weightSource = 'core';
    } else if (profileWeightGrams !== undefined) {
      weightGrams = Math.round(profileWeightGrams);
      weightSource = 'profile';
    }

    // Time hierarchy (all strictly > 0, in seconds)
    const coreDurationMs = positiveNum(core?.activityData?.durationInMilliseconds);
    const coreTimeSec = coreDurationMs !== undefined ? coreDurationMs / 1000 : undefined;
    const timeSec =
      coreTimeSec ??
      positiveZpNum(zpView?.time) ??
      positiveNum(zr?.time) ??
      positiveZpNum(zpZwiftRec?.race_time) ??
      positiveZpNum(ownZp?.time) ??
      positiveNum(ownZr?.race?.time);

    // Raw upstream gap kept strictly as fallback when timeSec or pen leaderTime is missing
    const zpZwiftGap =
      typeof zpZwiftRec?.time_diff === 'number' &&
      Number.isFinite(zpZwiftRec.time_diff) &&
      zpZwiftRec.time_diff >= 0
        ? zpZwiftRec.time_diff
        : undefined;
    const rawUpstreamGapSec =
      (typeof zr?.gap === 'number' && Number.isFinite(zr.gap) && zr.gap >= 0 ? zr.gap : undefined) ??
      zpZwiftGap ??
      (typeof zpView?.gap === 'number' && Number.isFinite(zpView.gap) && zpView.gap >= 0
        ? zpView.gap
        : undefined);

    // Raw power, W/kg, NP, and HR hierarchies (all strictly > 0)
    const rawAvgWatts =
      positiveZpNum(zpView?.avg_power) ??
      positiveNum(core?.sensorData?.avgWatts) ??
      positiveZpNum(zpZwiftRec?.watts) ??
      positiveZpNum(ownZp?.avg_power) ??
      positiveNum(ownActivity?.avgWatts);

    const rawAvgWkg =
      positiveNum(zr?.wkgAvg) ??
      positiveZpNum(zpView?.avg_wkg) ??
      positiveZpNum(zpZwiftRec?.wkg) ??
      positiveNum(ownZr?.race?.wkgAvg) ??
      positiveZpNum(ownZp?.avg_wkg);

    const rawNp =
      positiveZpNum(zpView?.np) ??
      positiveNum(zr?.np) ??
      positiveZpNum(ownZp?.np) ??
      positiveNum(ownActivity?.normalizedPower);
    const np = rawNp !== undefined ? Math.round(rawNp) : undefined;

    const rawAvgHr =
      positiveZpNum(zpView?.avg_hr) ??
      positiveNum(core?.sensorData?.heartRateData?.avgHeartRate) ??
      positiveZpNum(zpZwiftRec?.bpm) ??
      positiveZpNum(ownZp?.avg_hr) ??
      positiveNum(ownActivity?.avgHeartRate);
    const rawMaxHr =
      positiveZpNum(zpView?.max_hr) ??
      positiveNum(core?.sensorData?.heartRateData?.maxHeartRate) ??
      positiveZpNum(ownZp?.max_hr) ??
      positiveNum(ownActivity?.maxHeartRate);
    const avgHr = rawAvgHr !== undefined ? Math.round(rawAvgHr) : undefined;
    const maxHr =
      rawMaxHr !== undefined && (avgHr === undefined || Math.round(rawMaxHr) >= avgHr)
        ? Math.round(rawMaxHr)
        : undefined;

    // Row distance (meters) & raw speed fallback (m/s)
    const coreDistCm = positiveNum(core?.activityData?.segmentDistanceInCentimeters);
    const zrDistKm = positiveNum(zr?.distance) ?? positiveNum(ownZr?.race?.distance);
    const zpDistKm = positiveNum(zpView?.distance) ?? positiveNum(ownZp?.distance);
    const candidateDistM =
      (coreDistCm !== undefined ? coreDistCm / 100 : undefined) ??
      (zrDistKm !== undefined ? zrDistKm * 1000 : undefined) ??
      (zpDistKm !== undefined ? zpDistKm * 1000 : undefined);
    const rowDistanceMeters =
      candidateDistM !== undefined && candidateDistM > 100 ? candidateDistM : undefined;

    const zrSpeedKmh = positiveNum(zr?.avgSpeed);
    const rawAvgSpeedMps =
      (zrSpeedKmh !== undefined ? zrSpeedKmh / 3.6 : undefined) ??
      positiveNum(ownActivity?.avgSpeedInMetersPerSecond);
    const maxSpeedMps = positiveNum(ownActivity?.maxSpeedInMetersPerSecond);

    const isFemale =
      resolvedProfile?.male === false ||
      zpView?.male === 0 ||
      zpZwift?.male === 0 ||
      zr?.male === false ||
      /^f(emale)?$/i.test(core?.profileData?.gender ?? '');

    const coreZrs = extractCoreZrs(core);
    const zrsScore =
      coreZrs.score ?? positiveNum(resolvedProfile?.competitionMetrics?.racingScore);

    const zpCat = formatZpRiderCategory(
      positiveNum(zpView?.div) ?? positiveNum(zpZwift?.div) ?? positiveNum(ownZp?.div),
      positiveNum(zpView?.divw) ?? positiveNum(zpZwift?.divw) ?? positiveNum(ownZp?.divw),
      zpView?.male ?? zpZwift?.male ?? ownZp?.male ?? (isFemale ? 0 : undefined),
    );
    const coreCat = profileActualCategory(
      core?.competitionMetrics ?? core?.profileData?.competitionMetrics,
      isFemale,
    );
    const profileCat = profileActualCategory(resolvedProfile?.competitionMetrics, isFemale);
    const riderCategory = zpCat ?? coreCat ?? profileCat;
    const categorySource: UnifiedStandingRow['categorySource'] = zpCat
      ? 'zp'
      : coreCat
        ? 'core'
        : profileCat
          ? 'profile'
          : undefined;

    const veloAfter =
      positiveNum(zr?.velo?.elo?.after) ??
      positiveNum(ownZr?.velo?.elo?.after) ??
      positiveNum(zr?.riderVelo?.race);
    const veloBefore =
      positiveNum(zr?.velo?.elo?.before) ?? positiveNum(ownZr?.velo?.elo?.before);
    const veloDelta =
      (veloAfter != null && veloBefore != null ? veloAfter - veloBefore : undefined) ??
      finiteNum(zr?.velo?.elo?.adjustedChange) ??
      finiteNum(ownZr?.velo?.elo?.adjustedChange);

    const eventExpectedPos =
      positiveNum(zr?.velo?.elo?.expectedPosition) ??
      positiveNum(ownZr?.velo?.elo?.expectedPosition);
    const overallExpectedPos = positiveNum(zr?.expectedPosition);
    const seedExpectedPos =
      positiveNum(zr?.velo?.seed?.expectedPosition) ??
      positiveNum(ownZr?.velo?.seed?.expectedPosition);

    const hiddenOnZp =
      zpViewHasData && !zpView && (Boolean(core) || Boolean(zr) || Boolean(zpZwift));

    const zrPower = zr?.power;
    const ownZrRace = ownZr?.race;
    const rawSplits: Record<PowerCurveKey, RawSplitInputs> = {
      s5: {
        rawW:
          positiveZpNum(zpView?.w5) ??
          positiveNum(zrPower?.w5) ??
          positiveZpNum(ownZp?.w5),
        rawWkg:
          positiveNum(zr?.wkg5) ??
          positiveZpNum(zpView?.wkg5) ??
          positiveNum(ownZrRace?.wkg5) ??
          positiveZpNum(ownZp?.wkg5),
      },
      s15: {
        rawW:
          positiveZpNum(zpView?.w15) ??
          positiveNum(core?.criticalP?.criticalP15Seconds) ??
          positiveNum(zrPower?.w15) ??
          positiveZpNum(ownZp?.w15),
        rawWkg:
          positiveNum(zr?.wkg15) ??
          positiveZpNum(zpView?.wkg15) ??
          positiveNum(ownZrRace?.wkg15) ??
          positiveZpNum(ownZp?.wkg15),
      },
      s30: {
        rawW:
          positiveZpNum(zpView?.w30) ??
          positiveNum(zrPower?.w30) ??
          positiveZpNum(ownZp?.w30),
        rawWkg:
          positiveNum(zr?.wkg30) ??
          positiveZpNum(zpView?.wkg30) ??
          positiveNum(ownZrRace?.wkg30) ??
          positiveZpNum(ownZp?.wkg30),
      },
      m1: {
        rawW:
          positiveZpNum(zpView?.w60) ??
          positiveNum(core?.criticalP?.criticalP1Minute) ??
          positiveNum(zrPower?.w60) ??
          positiveZpNum(ownZp?.w60),
        rawWkg:
          positiveNum(zr?.wkg60) ??
          positiveZpNum(zpView?.wkg60) ??
          positiveNum(ownZrRace?.wkg60) ??
          positiveZpNum(ownZp?.wkg60),
      },
      m2: {
        rawW:
          positiveZpNum(zpView?.w120) ??
          positiveNum(zrPower?.w120) ??
          positiveZpNum(ownZp?.w120),
        rawWkg:
          positiveNum(zr?.wkg120) ??
          positiveZpNum(zpView?.wkg120) ??
          positiveNum(ownZrRace?.wkg120) ??
          positiveZpNum(ownZp?.wkg120),
      },
      m5: {
        rawW:
          positiveZpNum(zpView?.w300) ??
          positiveNum(core?.criticalP?.criticalP5Minutes) ??
          positiveNum(zrPower?.w300) ??
          positiveZpNum(ownZp?.w300),
        rawWkg:
          positiveNum(zr?.wkg300) ??
          positiveZpNum(zpView?.wkg300) ??
          positiveNum(ownZrRace?.wkg300) ??
          positiveZpNum(ownZp?.wkg300),
      },
      m20: {
        rawW:
          positiveZpNum(zpView?.w1200) ??
          positiveNum(core?.criticalP?.criticalP20Minutes) ??
          positiveNum(zrPower?.w1200) ??
          positiveZpNum(ownZp?.w1200),
        rawWkg:
          positiveNum(zr?.wkg1200) ??
          positiveZpNum(zpView?.wkg1200) ??
          positiveNum(ownZrRace?.wkg1200) ??
          positiveZpNum(ownZp?.wkg1200),
      },
    };

    const emptySplits: PowerCurveSplits = {
      s5: {},
      s15: {},
      s30: {},
      m1: {},
      m2: {},
      m5: {},
      m20: {},
    };

    baseRows.push({
      unfilteredPenRank,
      rawAvgWatts,
      rawAvgWkg,
      rawSplits,
      rowDistanceMeters,
      rawAvgSpeedMps,
      rawUpstreamGapSec,
      row: {
        key: `rider-${riderId}`,
        riderId,
        name,
        team,
        rank: undefined,
        zpPlace,
        zpOverallPlace,
        riderCategory,
        categorySource,
        zrsScore,
        zrsDelta: coreZrs.delta,
        velo: veloAfter,
        veloDelta,
        expectedPosition: eventExpectedPos ?? overallExpectedPos,
        routeExpectedPosition: eventExpectedPos,
        overallExpectedPosition: overallExpectedPos,
        seedExpectedPosition: seedExpectedPos,
        expectedPlaceRange: zr?.expectedPlaceRange,
        phenotype: formatPhenotype(zr?.phenotype?.label),
        weightGrams,
        weightSource,
        timeSec,
        gapSec: undefined,
        avgWatts: undefined,
        np,
        avgWkg: undefined,
        avgHr,
        maxHr,
        avgSpeedMps: undefined,
        maxSpeedMps,
        splits: emptySplits,
        didNotFinish,
        disqualified,
        penalty,
        upg: zpView?.upg === 1 || ownZp?.upg === 1,
        flaggedCheating: Boolean(core?.flaggedCheating),
        flaggedSandbagging: Boolean(core?.flaggedSandbagging),
        hiddenOnZp,
        sources: {
          core: Boolean(core),
          zr: Boolean(zr),
          zpView: Boolean(zpView),
          zpZwift: Boolean(zpZwift),
        },
      },
    });
  }

  // Phase 2: Source-agnostic table calculations operating strictly on canonical Phase 1 values.

  // 2a. Consensus course distance across active finishers (for rows missing per-rider distance).
  const finisherDistances = baseRows
    .filter((b) => !b.row.didNotFinish && !b.row.disqualified && b.rowDistanceMeters != null)
    .map((b) => b.rowDistanceMeters!)
    .sort((a, b) => a - b);
  const medianFinisherDistance =
    finisherDistances.length > 0
      ? finisherDistances[Math.floor(finisherDistances.length / 2)]
      : undefined;
  const consensusDistanceMeters =
    medianFinisherDistance ??
    (eventDistanceMeters != null && eventDistanceMeters > 100 ? eventDistanceMeters : undefined);

  // 2b. Intra-row derivations from canonical weightGrams, timeSec, and distance.
  for (const item of baseRows) {
    const { row, rawAvgWatts, rawAvgWkg, rawSplits, rowDistanceMeters, rawAvgSpeedMps } = item;
    const weightKg =
      row.weightGrams != null && row.weightGrams > 0 ? row.weightGrams / 1000 : undefined;

    const avgWatts =
      rawAvgWatts !== undefined
        ? Math.round(rawAvgWatts)
        : rawAvgWkg !== undefined && weightKg !== undefined
          ? Math.round(rawAvgWkg * weightKg)
          : undefined;
    const avgWkg =
      rawAvgWatts !== undefined && weightKg !== undefined
        ? Math.round(rawAvgWatts) / weightKg
        : rawAvgWkg !== undefined
          ? rawAvgWkg
          : avgWatts !== undefined && weightKg !== undefined
            ? avgWatts / weightKg
            : undefined;

    row.avgWatts = avgWatts;
    row.avgWkg = avgWkg;
    row.splits = {
      s5: resolveSplitFromCanonicalWeight(rawSplits.s5, weightKg),
      s15: resolveSplitFromCanonicalWeight(rawSplits.s15, weightKg),
      s30: resolveSplitFromCanonicalWeight(rawSplits.s30, weightKg),
      m1: resolveSplitFromCanonicalWeight(rawSplits.m1, weightKg),
      m2: resolveSplitFromCanonicalWeight(rawSplits.m2, weightKg),
      m5: resolveSplitFromCanonicalWeight(rawSplits.m5, weightKg),
      m20: resolveSplitFromCanonicalWeight(rawSplits.m20, weightKg),
    };

    const effectiveDistanceMeters = rowDistanceMeters ?? consensusDistanceMeters;
    let computedSpeedMps: number | undefined;
    if (
      !row.didNotFinish &&
      row.timeSec != null &&
      row.timeSec > 30 &&
      effectiveDistanceMeters != null &&
      effectiveDistanceMeters > 100
    ) {
      const mps = effectiveDistanceMeters / row.timeSec;
      if (mps > 0 && mps < 35) computedSpeedMps = mps;
    }
    row.avgSpeedMps = computedSpeedMps ?? rawAvgSpeedMps;
  }

  // 2c. Cross-row sorting & within-pen rank normalization (never mixing filtered ZP rank with overall all-pen ZP rank).
  const activeFinishers = baseRows.filter((b) => !b.row.didNotFinish && !b.row.disqualified);
  const hasUnfilteredRanks = activeFinishers.some((b) => b.unfilteredPenRank != null);
  const allActiveHaveZpPlace =
    activeFinishers.length > 0 && activeFinishers.every((b) => b.row.zpPlace != null);

  baseRows.sort((a, b) => {
    const aOut = a.row.didNotFinish || a.row.disqualified ? 1 : 0;
    const bOut = b.row.didNotFinish || b.row.disqualified ? 1 : 0;
    if (aOut !== bOut) return aOut - bOut;

    if (hasUnfilteredRanks) {
      const aRank = a.unfilteredPenRank ?? Number.MAX_SAFE_INTEGER;
      const bRank = b.unfilteredPenRank ?? Number.MAX_SAFE_INTEGER;
      if (aRank !== bRank) return aRank - bRank;
    } else if (allActiveHaveZpPlace) {
      const aZp = a.row.zpPlace ?? Number.MAX_SAFE_INTEGER;
      const bZp = b.row.zpPlace ?? Number.MAX_SAFE_INTEGER;
      if (aZp !== bZp) return aZp - bZp;
    }

    const aTime = a.row.timeSec ?? Number.MAX_SAFE_INTEGER;
    const bTime = b.row.timeSec ?? Number.MAX_SAFE_INTEGER;
    if (aTime !== bTime) return aTime - bTime;

    const aOverall = a.row.zpOverallPlace ?? Number.MAX_SAFE_INTEGER;
    const bOverall = b.row.zpOverallPlace ?? Number.MAX_SAFE_INTEGER;
    if (aOverall !== bOverall) return aOverall - bOverall;

    const aZp = a.row.zpPlace ?? Number.MAX_SAFE_INTEGER;
    const bZp = b.row.zpPlace ?? Number.MAX_SAFE_INTEGER;
    if (aZp !== bZp) return aZp - bZp;

    return a.row.name.localeCompare(b.row.name);
  });

  let nextFallbackPenRank = 1;
  for (const item of baseRows) {
    const { row } = item;
    if (row.didNotFinish || row.disqualified) {
      row.rank = undefined;
      continue;
    }
    if (hasUnfilteredRanks) {
      row.rank = item.unfilteredPenRank;
    } else if (allActiveHaveZpPlace) {
      row.rank = row.zpPlace;
    } else {
      row.rank = nextFallbackPenRank++;
    }
  }

  // 2d. Cross-row leader-relative time gap calculation strictly from canonical table timeSec.
  const leaderTimeSec = baseRows
    .filter(
      (b) =>
        !b.row.didNotFinish &&
        !b.row.disqualified &&
        b.row.timeSec != null &&
        b.row.timeSec > 0,
    )
    .reduce<number | undefined>(
      (min, b) => (min == null || b.row.timeSec! < min ? b.row.timeSec! : min),
      undefined,
    );

  for (const item of baseRows) {
    const { row, rawUpstreamGapSec } = item;
    if (row.didNotFinish || row.disqualified) {
      row.gapSec = undefined;
      continue;
    }
    if (leaderTimeSec != null && row.timeSec != null) {
      row.gapSec = Math.max(0, row.timeSec - leaderTimeSec);
    } else {
      row.gapSec = rawUpstreamGapSec;
    }
  }

  return baseRows.map((b) => b.row);
}
