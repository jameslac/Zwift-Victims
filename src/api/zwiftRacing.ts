import { AuthError } from './zwiftCore';

export type ZwiftRacingCompetitionId = 'gc' | 'sprint' | 'climb' | 'tt';

export interface ZwiftRacingTierRank {
  tier?: number;
  division?: number | null;
  points?: number;
  [key: string]: unknown;
}

export interface ZwiftRacingLegendNeighbor {
  riderId?: number;
  name?: string;
  points?: number;
  gap?: number;
  [key: string]: unknown;
}

export interface ZwiftRacingLadderPosition {
  tier?: number;
  division?: number | null;
  points?: number;
  floor?: number;
  next?: number | null;
  progress?: number | null;
  pointsToNext?: number | null;
  cutoffsVersion?: number;
  peak?: {
    tier?: number;
    division?: number | null;
    reachedAt?: number;
    cutoffsVersion?: number;
    [key: string]: unknown;
  } | null;
  places?: {
    overall?: { rank?: number; total?: number } | null;
    category?: { category?: number; place?: number; total?: number } | null;
    women?: { place?: number; total?: number } | null;
    [key: string]: unknown;
  } | null;
  legend?: {
    place?: number;
    above?: ZwiftRacingLegendNeighbor | null;
    below?: ZwiftRacingLegendNeighbor | null;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

export interface ZwiftRacingRider {
  riderId?: number;
  name?: string;
  imageSrc?: string;
  country?: string;
  male?: boolean;
  age?: string;
  height?: number;
  weight?: number;
  zpCategory?: string;
  zpFTP?: number;
  visibility?: string;
  banned?: boolean;
  optOut?: boolean;
  club?: {
    clubId?: number;
    name?: string;
    backgroundColor?: string;
    textColor?: string;
    borderColor?: string;
    [key: string]: unknown;
  } | null;
  velo?: {
    race?: number;
    timeTrial?: number;
    handicap?: number;
    max30?: number;
    max90?: number;
    factors?: Record<string, number>;
    skill?: Record<string, number>;
    [key: string]: unknown;
  };
  seed?: {
    race?: number;
    factors?: Record<string, number>;
    [key: string]: unknown;
  };
  points?: Record<string, unknown>;
  power?: {
    CP?: number;
    AWC?: number;
    compoundScore?: number;
    powerRating?: number;
    w5?: number;
    w15?: number;
    w30?: number;
    w60?: number;
    w120?: number;
    w300?: number;
    w1200?: number;
    wkg5?: number;
    wkg15?: number;
    wkg30?: number;
    wkg60?: number;
    wkg120?: number;
    wkg300?: number;
    wkg1200?: number;
    [key: string]: unknown;
  };
  race?: {
    finishes?: number;
    wins?: number;
    podiums?: number;
    dnfs?: number;
    [key: string]: unknown;
  };
  phenotype?: {
    version?: number;
    label?: string;
    value?: number;
    bias?: number;
    confidence?: number;
    scores?: Record<string, number>;
    windowDays?: number;
    [key: string]: unknown;
  };
  ladder?: Partial<Record<ZwiftRacingCompetitionId, ZwiftRacingLadderPosition | null>> | null;
  gcSummary?: {
    points?: number;
    categoryPlace?: { rank?: number; total?: number; category?: string } | null;
    overallPlace?: { rank?: number; total?: number } | null;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

export interface ZwiftRacingRaceEntry {
  event?: {
    eventId?: string;
    time?: number;
    title?: string;
    type?: string;
    subType?: string;
    imageUrl?: string;
    subgroupId?: string;
    distance?: number;
    elevation?: number;
    numLaps?: number;
    routeName?: string;
    scoringEnabled?: boolean;
    resultsFinalized?: boolean;
    [key: string]: unknown;
  };
  place?: {
    positionInCategory?: number;
    penTotal?: number;
    didNotFinish?: boolean;
    disqualified?: boolean;
    [key: string]: unknown;
  };
  race?: {
    time?: number;
    gap?: number;
    source?: string;
    weight?: number;
    height?: number;
    age?: string;
    distance?: number;
    wkgAvg?: number;
    wkg5?: number;
    wkg15?: number;
    wkg30?: number;
    wkg60?: number;
    wkg120?: number;
    wkg300?: number;
    wkg1200?: number;
    [key: string]: unknown;
  };
  sensor?: {
    powerType?: string;
    steering?: boolean;
    trainerDifficulty?: number;
    heartRateMonitor?: boolean;
    [key: string]: unknown;
  };
  velo?: {
    intensity?: number;
    seed?: {
      before?: number;
      after?: number;
      eventRating?: number;
      expectedPosition?: number;
      confidence?: number;
      factors?: Record<string, unknown>;
      [key: string]: unknown;
    };
    elo?: {
      before?: number;
      after?: number;
      eventRating?: number;
      expectedPosition?: number;
      adjustedChange?: number;
      rawChange?: number;
      factors?: Record<string, unknown>;
      [key: string]: unknown;
    };
    points?: {
      value?: number | null;
      gc?: number | null;
      sprint?: number | null;
      climb?: number | null;
      tt?: number | null;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  legacy?: {
    rating?: number;
    ratingBefore?: number;
    ratingDelta?: number;
    eventRating?: number;
    [key: string]: unknown;
  };
  pointsStatus?: string;
  classement?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ZwiftRacingCategoryRank {
  category?: number;
  place?: number;
  total?: number;
  [key: string]: unknown;
}

export interface ZwiftRacingRankingEntry {
  ranking?: number | null;
  open?: ZwiftRacingCategoryRank | null;
  women?: ZwiftRacingCategoryRank | null;
  delta7d?: number | null;
  ladder?: ZwiftRacingLadderPosition | null;
  pointsDelta7d?: number | null;
  [key: string]: unknown;
}

export interface ZwiftRacingScoringPoint {
  time?: number;
  eventId?: string;
  title?: string;
  kind?: string;
  gc?: ZwiftRacingTierRank | null;
  sprint?: ZwiftRacingTierRank | null;
  climb?: ZwiftRacingTierRank | null;
  tt?: ZwiftRacingTierRank | null;
  awarded?: Partial<Record<ZwiftRacingCompetitionId, boolean>>;
  points?: Partial<Record<ZwiftRacingCompetitionId, number>>;
  counted?: Partial<Record<ZwiftRacingCompetitionId, boolean>>;
  [key: string]: unknown;
}

export interface ZwiftRacingRankings {
  gc?: ZwiftRacingRankingEntry;
  sprint?: ZwiftRacingRankingEntry;
  climb?: ZwiftRacingRankingEntry;
  tt?: ZwiftRacingRankingEntry;
  [key: string]: unknown;
}

export interface ZwiftRacingLegacyHistoryEntry {
  event?: {
    eventId?: string;
    time?: number;
    title?: string;
    [key: string]: unknown;
  };
  rating?: number;
  archived?: boolean;
  [key: string]: unknown;
}

export interface ZwiftRacingOverview {
  riderId?: number;
  days?: number;
  latest?: ZwiftRacingRaceEntry[];
  history?: ZwiftRacingRaceEntry[];
  scoring?: ZwiftRacingScoringPoint[];
  rankings?: ZwiftRacingRankings;
  gcOverallPlace?: { rank?: number; total?: number } | number | null;
  legacyRatings?: {
    live?: number | null;
    max30?: number | null;
    max90?: number | null;
    max30Expires?: number | null;
    max90Expires?: number | null;
    [key: string]: unknown;
  };
  legacyHistory?: ZwiftRacingLegacyHistoryEntry[];
  [key: string]: unknown;
}

export interface ZwiftRacingRiderResponse {
  rider: ZwiftRacingRider | null;
  overview: ZwiftRacingOverview | null;
}

export interface ZwiftRacingEventRider {
  riderId?: number;
  position?: number;
  expectedPosition?: number;
  expectedPlaceRange?: { low?: number; high?: number };
  source?: string;
  name?: string;
  club?: {
    clubId?: number;
    name?: string;
    backgroundColor?: string;
    textColor?: string;
    borderColor?: string;
    [key: string]: unknown;
  } | null;
  weight?: number;
  height?: number;
  age?: string;
  male?: boolean;
  country?: string;
  imageSrc?: string;
  category?: string;
  visibility?: string;
  didNotFinish?: boolean;
  disqualified?: boolean;
  time?: number;
  gap?: number;
  distance?: number;
  avgSpeed?: number;
  np?: number | null;
  wkgAvg?: number;
  wkg5?: number;
  wkg15?: number;
  wkg30?: number;
  wkg60?: number;
  wkg120?: number;
  wkg300?: number;
  wkg1200?: number;
  eventRating?: number;
  ratingBefore?: number;
  ratingDelta?: number;
  rating?: number;
  zrCS?: number;
  power?: Record<string, number>;
  race?: {
    rating?: number;
    finishes?: number;
    wins?: number;
    podiums?: number;
    dnfs?: number;
    [key: string]: unknown;
  };
  phenotype?: {
    version?: number;
    label?: string;
    confidence?: number;
    scores?: Record<string, number>;
    [key: string]: unknown;
  };
  velo?: {
    intensity?: number;
    seed?: {
      before?: number;
      after?: number;
      eventRating?: number;
      expectedPosition?: number;
      confidence?: number;
      factors?: Record<string, unknown>;
      [key: string]: unknown;
    };
    elo?: {
      before?: number;
      after?: number;
      eventRating?: number;
      expectedPosition?: number;
      adjustedChange?: number;
      rawChange?: number;
      factors?: Record<string, unknown>;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  riderVelo?: {
    race?: number;
    factors?: Record<string, number>;
    [key: string]: unknown;
  };
  riderSeed?: {
    race?: number;
    factors?: Record<string, number>;
    [key: string]: unknown;
  };
  sensor?: {
    powerType?: string;
    steering?: boolean;
    trainerDifficulty?: number;
    heartRateMonitor?: boolean;
    [key: string]: unknown;
  };
  pointsStatus?: string;
  classement?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ZwiftRacingEventPen {
  id?: string;
  order?: number;
  name?: string;
  rangeLabel?: string;
  avgRating?: number;
  ratedRiders?: number;
  results?: {
    count?: number;
    averageRating?: number;
    [key: string]: unknown;
  };
  points?: {
    total?: number;
    average?: number;
    sof?: number;
    winningTime?: number;
    avgSpeed?: number;
    [key: string]: unknown;
  };
  velo?: Record<string, unknown>;
  riders?: ZwiftRacingEventRider[];
  [key: string]: unknown;
}

export interface ZwiftRacingEventResponse {
  eventId?: string;
  time?: number;
  distance?: number;
  elevation?: number;
  title?: string;
  type?: string;
  subType?: string;
  staggeredStart?: boolean;
  numLaps?: number;
  source?: string;
  tags?: string[];
  rules?: {
    powerMeterRequired?: boolean;
    powerupsAllowed?: boolean;
    draftingDisabled?: boolean;
    [key: string]: unknown;
  };
  velo?: Record<string, unknown>;
  route?: {
    routeId?: string;
    world?: string;
    name?: string;
    url?: string;
    [key: string]: unknown;
  };
  imageUrl?: string;
  ladderId?: string | null;
  courseProfile?: {
    points?: Array<{ distanceKm?: number; elevationM?: number }>;
    [key: string]: unknown;
  };
  mode?: string;
  hasPoints?: boolean;
  hasRankPoints?: boolean;
  resultsFinalized?: boolean;
  pens?: ZwiftRacingEventPen[];
  [key: string]: unknown;
}

export async function fetchZwiftRacingRider(
  accessToken: string,
  riderId: number,
): Promise<ZwiftRacingRiderResponse> {
  const res = await fetch(`/api/zwiftracing/riders/${riderId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) throw new AuthError('Session expired.');
  if (res.status === 404) return { rider: null, overview: null };
  if (!res.ok) throw new Error(`Failed to load ZwiftRacing.app data (${res.status}).`);
  return (await res.json()) as ZwiftRacingRiderResponse;
}

export interface ZwiftRacingUpcomingEvent {
  eventId?: string;
  time?: number;
  title?: string;
  routeId?: string;
  distance?: number;
  elevation?: number;
  numLaps?: string | number;
  type?: string;
  subType?: string;
  staggeredStart?: boolean;
  categories?: string;
  signups?: string;
  imageUrl?: string;
  route?: {
    routeId?: string;
    world?: string;
    name?: string;
    [key: string]: unknown;
  };
  velo?: {
    factorWeights?: Record<string, unknown>;
    version?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface ZwiftRacingRiderSignup extends ZwiftRacingUpcomingEvent {
  penId?: string;
  penName?: string;
  rating?: number;
  hasEventPage?: boolean;
  isPrivate?: boolean;
}

export interface ZwiftRacingRiderRacesResponse {
  rider: ZwiftRacingRider | null;
  days: number | null;
  results: ZwiftRacingRaceEntry[];
  truncated: boolean;
  signups: ZwiftRacingRiderSignup[];
}

export async function fetchZwiftRacingEvent(
  accessToken: string,
  eventId: string | number,
): Promise<ZwiftRacingEventResponse | null> {
  const res = await fetch(`/api/zwiftracing/events/${encodeURIComponent(String(eventId))}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) throw new AuthError('Session expired.');
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Failed to load ZwiftRacing.app event (${res.status}).`);
  return (await res.json()) as ZwiftRacingEventResponse;
}

export interface ZwiftRacingBreakdownWhy {
  award?: number;
  usual?: number;
  aheadOf?: number;
  aheadOfStronger?: number;
  behind?: number;
  behindStronger?: number;
  tags?: string[];
  [key: string]: unknown;
}

export interface ZwiftRacingBreakdownAward {
  eventId?: string;
  title?: string;
  time?: number;
  value?: number;
  penFactor?: number;
  weight?: number;
  adds?: number;
  expiresAt?: number;
  position?: number;
  finishers?: number;
  penLabel?: string;
  why?: ZwiftRacingBreakdownWhy;
  [key: string]: unknown;
}

export interface ZwiftRacingBreakdownTail {
  count?: number;
  adds?: number;
  expiresAt?: number;
  [key: string]: unknown;
}

export interface ZwiftRacingBreakdownNotCounted {
  eventId?: string;
  title?: string;
  time?: number;
  value?: number;
  reason?: string;
  [key: string]: unknown;
}

export interface ZwiftRacingCompetitionBreakdown {
  points?: number;
  counted?: ZwiftRacingBreakdownAward[];
  tail?: ZwiftRacingBreakdownTail | null;
  notCounted?: ZwiftRacingBreakdownNotCounted[];
  [key: string]: unknown;
}

export interface ZwiftRacingPlaceRank {
  rank?: number;
  total?: number;
  [key: string]: unknown;
}

export interface ZwiftRacingCompetitionPlaces {
  overall?: ZwiftRacingPlaceRank | null;
  category?: ZwiftRacingPlaceRank | null;
  age?: ZwiftRacingPlaceRank | null;
  gender?: ZwiftRacingPlaceRank | null;
  [key: string]: unknown;
}

export interface ZwiftRacingCompetitionDetail {
  places?: ZwiftRacingCompetitionPlaces | null;
  breakdown?: ZwiftRacingCompetitionBreakdown | null;
  [key: string]: unknown;
}

export interface ZwiftRacingRiderRankingsData {
  riderId?: number;
  days?: number;
  scoring?: ZwiftRacingScoringPoint[];
  competitions?: Partial<Record<ZwiftRacingCompetitionId, ZwiftRacingCompetitionDetail | null>>;
  [key: string]: unknown;
}

export interface ZwiftRacingRiderRankingsResponse {
  rider: ZwiftRacingRider | null;
  rankings: ZwiftRacingRiderRankingsData | null;
}

export interface ZwiftRacingTierPopulationRow {
  tier?: number;
  division?: number | null;
  floor?: number;
  count?: number;
  share?: number;
  globalShare?: number;
  [key: string]: unknown;
}

export interface ZwiftRacingTierPopulationResponse {
  jersey?: ZwiftRacingCompetitionId | string;
  cutoffsVersion?: number;
  activeRacers?: number;
  suppressed?: boolean;
  ranks?: ZwiftRacingTierPopulationRow[];
  [key: string]: unknown;
}

const riderRacesCache = new Map<number, ZwiftRacingRiderRacesResponse>();
const riderRacesInFlight = new Map<number, Promise<ZwiftRacingRiderRacesResponse>>();

const riderRankingsCache = new Map<number, ZwiftRacingRiderRankingsResponse | null>();
const riderRankingsInFlight = new Map<number, Promise<ZwiftRacingRiderRankingsResponse | null>>();

const tierPopulationCache = new Map<
  ZwiftRacingCompetitionId,
  ZwiftRacingTierPopulationResponse | null
>();
const tierPopulationInFlight = new Map<
  ZwiftRacingCompetitionId,
  Promise<ZwiftRacingTierPopulationResponse | null>
>();

export function getCachedZwiftRacingRiderRaces(
  riderId: number,
): ZwiftRacingRiderRacesResponse | undefined {
  return riderRacesCache.get(riderId);
}

export function clearZwiftRacingCaches(): void {
  riderRacesCache.clear();
  riderRankingsCache.clear();
  tierPopulationCache.clear();
}

export async function fetchZwiftRacingRiderRaces(
  accessToken: string,
  riderId: number,
  options: { forceRefresh?: boolean } = {},
): Promise<ZwiftRacingRiderRacesResponse> {
  if (!options.forceRefresh) {
    const cached = riderRacesCache.get(riderId);
    if (cached) return cached;
    const existing = riderRacesInFlight.get(riderId);
    if (existing) return existing;
  }

  const req = (async () => {
    const res = await fetch(`/api/zwiftracing/riders/${riderId}/races`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 401) throw new AuthError('Session expired.');
    if (res.status === 404) {
      const empty: ZwiftRacingRiderRacesResponse = {
        rider: null,
        days: null,
        results: [],
        truncated: false,
        signups: [],
      };
      riderRacesCache.set(riderId, empty);
      return empty;
    }
    if (!res.ok) throw new Error(`Failed to load ZwiftRacing.app race history (${res.status}).`);
    const payload = (await res.json()) as Partial<ZwiftRacingRiderRacesResponse>;
    const normalized: ZwiftRacingRiderRacesResponse = {
      rider: payload.rider ?? null,
      days: typeof payload.days === 'number' ? payload.days : null,
      results: Array.isArray(payload.results) ? payload.results : [],
      truncated: payload.truncated === true,
      signups: Array.isArray(payload.signups) ? payload.signups : [],
    };
    riderRacesCache.set(riderId, normalized);
    return normalized;
  })().finally(() => {
    if (riderRacesInFlight.get(riderId) === req) {
      riderRacesInFlight.delete(riderId);
    }
  });

  riderRacesInFlight.set(riderId, req);
  return req;
}

async function fetchNullableCached<K, V>(
  key: K,
  cache: Map<K, V | null>,
  inFlight: Map<K, Promise<V | null>>,
  fetcher: () => Promise<V | null>,
): Promise<V | null> {
  if (cache.has(key)) return cache.get(key) ?? null;
  const existing = inFlight.get(key);
  if (existing) return existing;

  const req = fetcher()
    .then((data) => {
      cache.set(key, data);
      return data;
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, req);
  return req;
}

export function getCachedZwiftRacingRiderRankings(
  riderId: number,
): ZwiftRacingRiderRankingsResponse | null | undefined {
  return riderRankingsCache.has(riderId) ? riderRankingsCache.get(riderId) : undefined;
}

export function fetchZwiftRacingRiderRankings(
  accessToken: string,
  riderId: number,
): Promise<ZwiftRacingRiderRankingsResponse | null> {
  return fetchNullableCached(riderId, riderRankingsCache, riderRankingsInFlight, async () => {
    const res = await fetch(`/api/zwiftracing/riders/${riderId}/rankings`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 401) throw new AuthError('Session expired.');
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Failed to load ZwiftRacing.app rankings (${res.status}).`);
    return (await res.json()) as ZwiftRacingRiderRankingsResponse;
  });
}

export function getCachedZwiftRacingTierPopulation(
  jersey: ZwiftRacingCompetitionId,
): ZwiftRacingTierPopulationResponse | null | undefined {
  return tierPopulationCache.has(jersey) ? tierPopulationCache.get(jersey) : undefined;
}

export function fetchZwiftRacingTierPopulation(
  accessToken: string,
  jersey: ZwiftRacingCompetitionId,
): Promise<ZwiftRacingTierPopulationResponse | null> {
  return fetchNullableCached(jersey, tierPopulationCache, tierPopulationInFlight, async () => {
    const res = await fetch(
      `/api/zwiftracing/reference/ranks?jersey=${encodeURIComponent(jersey)}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    if (res.status === 401) throw new AuthError('Session expired.');
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Failed to load ZwiftRacing.app tier ladder (${res.status}).`);
    return (await res.json()) as ZwiftRacingTierPopulationResponse;
  });
}

export async function fetchZwiftRacingUpcomingEvents(
  accessToken: string,
): Promise<ZwiftRacingUpcomingEvent[]> {
  const res = await fetch('/api/zwiftracing/events', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 401) throw new AuthError('Session expired.');
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`Failed to load ZwiftRacing.app upcoming events (${res.status}).`);
  const payload = (await res.json()) as { events?: ZwiftRacingUpcomingEvent[] };
  return Array.isArray(payload?.events) ? payload.events : [];
}
