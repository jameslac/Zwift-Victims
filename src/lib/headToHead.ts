import type { MergedRace } from './rideHistory';

export type HeadToHeadOutcome = 'win' | 'loss' | 'tie';

export const DEFAULT_DNF_MIN_COMPLETION_RATIO = 0.25;

export interface HeadToHeadRace {
  eventId: string;
  date: number | undefined;
  title: string;
  profilePlace?: number;
  friendPlace?: number;
  profileStatus: string;
  friendStatus: string;
  outcome: HeadToHeadOutcome;
  category?: string;
  profileUsedTruePlace: boolean;
  friendUsedTruePlace: boolean;
  usedTimeFallback?: boolean;
  profileDnf?: boolean;
  friendDnf?: boolean;
  dnfCompletionRatio?: number;
}

export interface HeadToHeadSummary {
  wins: number;
  losses: number;
  ties: number;
  races: HeadToHeadRace[];
}

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

interface ResolvedPlacement {
  place?: number;
  status: string;
  usedTruePlace: boolean;
}

export function isDisqualified(race: MergedRace): boolean {
  if (race.zr?.place?.disqualified) return true;
  if (typeof race.zp?.penalty === 'string' && race.zp.penalty.trim() !== '') return true;
  return false;
}

export function isDidNotFinish(race: MergedRace): boolean {
  return Boolean(race.zr?.place?.didNotFinish);
}

export function isDqOrDnf(race: MergedRace): boolean {
  return isDidNotFinish(race) || isDisqualified(race);
}

function positiveNum(value: unknown): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : undefined;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const num = Number(trimmed);
    return Number.isFinite(num) && num > 0 ? num : undefined;
  }
  return undefined;
}

function validPlace(value: unknown): number | undefined {
  return positiveNum(value);
}

function buildResolved(place: number | undefined, usedTruePlace: boolean): ResolvedPlacement {
  if (place != null) {
    return { place, status: ordinal(place), usedTruePlace };
  }
  return { status: '—', usedTruePlace: false };
}

function resolveSinglePlacement(race: MergedRace): ResolvedPlacement {
  const truePlace = validPlace(race.truePlace);
  if (truePlace != null) return buildResolved(truePlace, true);

  const zpPlace = validPlace(race.zpPlace);
  if (zpPlace != null) return buildResolved(zpPlace, false);

  const zpPos = validPlace(race.zp?.pos);
  if (zpPos != null) return buildResolved(zpPos, false);

  return buildResolved(validPlace(race.zp?.display_pos), false);
}

function resolvePairPlacements(
  profileRace: MergedRace,
  friendRace: MergedRace,
): { profile: ResolvedPlacement; friend: ResolvedPlacement } {
  const pTrue = validPlace(profileRace.truePlace);
  const fTrue = validPlace(friendRace.truePlace);
  if (pTrue != null && fTrue != null) {
    return { profile: buildResolved(pTrue, true), friend: buildResolved(fTrue, true) };
  }

  const pZp = validPlace(profileRace.zpPlace);
  const fZp = validPlace(friendRace.zpPlace);
  if (pZp != null && fZp != null) {
    return { profile: buildResolved(pZp, false), friend: buildResolved(fZp, false) };
  }

  const pPos = validPlace(profileRace.zp?.pos);
  const fPos = validPlace(friendRace.zp?.pos);
  if (pPos != null && fPos != null) {
    return { profile: buildResolved(pPos, false), friend: buildResolved(fPos, false) };
  }

  const pDisp = validPlace(profileRace.zp?.display_pos);
  const fDisp = validPlace(friendRace.zp?.display_pos);
  if (pDisp != null && fDisp != null) {
    return { profile: buildResolved(pDisp, false), friend: buildResolved(fDisp, false) };
  }

  return {
    profile: resolveSinglePlacement(profileRace),
    friend: resolveSinglePlacement(friendRace),
  };
}

function extractRaceTimeSec(race: MergedRace): number | undefined {
  return positiveNum(race.zp?.time) ?? positiveNum(race.zr?.race?.time);
}

function resolvePairRaceTimes(
  profileRace: MergedRace,
  friendRace: MergedRace,
): { profileTime: number; friendTime: number } | null {
  const profileTime = extractRaceTimeSec(profileRace);
  const friendTime = extractRaceTimeSec(friendRace);
  if (profileTime != null && friendTime != null) {
    return { profileTime, friendTime };
  }

  const profileGun = positiveNum(profileRace.zp?.time_gun);
  const friendGun = positiveNum(friendRace.zp?.time_gun);
  if (profileGun != null && friendGun != null) {
    return { profileTime: profileGun, friendTime: friendGun };
  }

  return null;
}

function formatCompactRaceTime(sec: number, showTenths = false): string {
  const roundedTenths = showTenths ? Math.round(sec * 10) : Math.round(sec) * 10;
  const whole = Math.floor(roundedTenths / 10);
  const tenths = roundedTenths % 10;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const base =
    hours > 0
      ? `${hours}:${pad2(minutes)}:${pad2(seconds)}`
      : `${minutes}:${pad2(seconds)}`;
  return showTenths ? `${base}.${tenths}` : base;
}

export function computeDnfCompletionRatio(
  dnfRace: MergedRace,
  finisherRace: MergedRace,
): number | undefined {
  const dnfDistanceKm = positiveNum(dnfRace.zr?.race?.distance);
  const eventDistanceKm =
    positiveNum(dnfRace.zr?.event?.distance) ?? positiveNum(finisherRace.zr?.event?.distance);
  const finisherDistanceKm =
    positiveNum(finisherRace.zr?.race?.distance) ?? positiveNum(finisherRace.zp?.distance);

  let targetDistanceKm: number | undefined;
  if (eventDistanceKm != null && finisherDistanceKm != null) {
    targetDistanceKm =
      finisherDistanceKm < eventDistanceKm * 0.9 ? finisherDistanceKm : eventDistanceKm;
  } else {
    targetDistanceKm = eventDistanceKm ?? finisherDistanceKm;
  }

  if (dnfDistanceKm != null && targetDistanceKm != null && targetDistanceKm > 0) {
    return Math.min(1, dnfDistanceKm / targetDistanceKm);
  }

  const dnfTimeSec = positiveNum(dnfRace.zr?.race?.time);
  const finisherTimeSec =
    extractRaceTimeSec(finisherRace) ?? positiveNum(finisherRace.zp?.time_gun);
  if (dnfTimeSec != null && finisherTimeSec != null && finisherTimeSec > 0) {
    return Math.min(1, dnfTimeSec / finisherTimeSec);
  }

  return undefined;
}

function formatDnfStatus(completionRatio: number): string {
  const pct = Math.min(99, Math.max(1, Math.round(completionRatio * 100)));
  return `DNF (${pct}%)`;
}

interface ResolvedFinisherResult {
  place?: number;
  status: string;
  usedTruePlace: boolean;
  usedTimeFallback: boolean;
}

function resolveFinisherResult(race: MergedRace): ResolvedFinisherResult | null {
  const placement = resolveSinglePlacement(race);
  if (placement.place != null) {
    return {
      place: placement.place,
      status: placement.status,
      usedTruePlace: placement.usedTruePlace,
      usedTimeFallback: false,
    };
  }
  const timeSec = extractRaceTimeSec(race) ?? positiveNum(race.zp?.time_gun);
  if (timeSec != null) {
    return {
      place: undefined,
      status: formatCompactRaceTime(timeSec, false),
      usedTruePlace: false,
      usedTimeFallback: true,
    };
  }
  return null;
}

function compareRaceTimes(profileRace: MergedRace, friendRace: MergedRace): HeadToHeadOutcome | null {
  const profileTime = extractRaceTimeSec(profileRace);
  const friendTime = extractRaceTimeSec(friendRace);
  if (profileTime != null && friendTime != null && profileTime !== friendTime) {
    return profileTime < friendTime ? 'win' : 'loss';
  }
  return null;
}

function determineOutcome(
  profileRace: MergedRace,
  profilePlacement: ResolvedPlacement & { place: number },
  friendRace: MergedRace,
  friendPlacement: ResolvedPlacement & { place: number },
): HeadToHeadOutcome {
  if (profilePlacement.usedTruePlace !== friendPlacement.usedTruePlace) {
    const timeOutcome = compareRaceTimes(profileRace, friendRace);
    if (timeOutcome) return timeOutcome;
  }
  if (profilePlacement.place !== friendPlacement.place) {
    return profilePlacement.place < friendPlacement.place ? 'win' : 'loss';
  }
  return compareRaceTimes(profileRace, friendRace) ?? 'tie';
}

export interface HeadToHeadOptions {
  includeTeamEvents?: boolean;
  dnfMinCompletionRatio?: number;
}

const TEAM_TITLE_RE =
  /\b(TTT|WTRL|ZRL|Zwift\s+Racing\s+League|Team\s+Time\s+Trial|Club\s+Ladder|Team\s+Race|Team\s+Series)\b/i;
const TEAM_TYPE_RE = /\b(ttt|team\s*time\s*trial|team)\b/i;

function getRaceTitles(race: MergedRace): string[] {
  return [race.title, race.zp?.event_title, race.zr?.event?.title].filter(
    (t): t is string => typeof t === 'string' && t.trim() !== '',
  );
}

export function isTeamEvent(race: MergedRace): boolean {
  const titles = getRaceTitles(race);
  const subType = race.zr?.event?.subType ?? '';
  const eventType = race.zr?.event?.type ?? '';
  const zpTags = race.zp?.f_t ?? '';

  if (titles.some((t) => TEAM_TITLE_RE.test(t))) return true;
  if (TEAM_TYPE_RE.test(subType) || TEAM_TYPE_RE.test(eventType)) return true;
  if (/\b(TYPE_TTT|TYPE_TEAM|TYPE_TEAM_TIME_TRIAL)\b/i.test(zpTags)) return true;

  return false;
}

function normalizeCategory(value: string | undefined): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

export function isSameCategory(profileRace: MergedRace, friendRace: MergedRace): boolean {
  const profileSubgroup = normalizeCategory(profileRace.zr?.event?.subgroupId);
  const friendSubgroup = normalizeCategory(friendRace.zr?.event?.subgroupId);
  if (profileSubgroup && friendSubgroup) {
    return profileSubgroup === friendSubgroup;
  }

  const profileZpCat = normalizeCategory(profileRace.zp?.category);
  const friendZpCat = normalizeCategory(friendRace.zp?.category);
  if (profileZpCat && friendZpCat) {
    return profileZpCat === friendZpCat;
  }

  const profileCat = profileZpCat || profileSubgroup;
  const friendCat = friendZpCat || friendSubgroup;
  if (Boolean(profileCat) !== Boolean(friendCat)) {
    return false;
  }
  if (profileCat && friendCat) {
    return profileCat === friendCat;
  }

  return true;
}

/**
 * Computes head-to-head race records between the profile rider and a friend
 * by matching shared `eventId` entries in the same category, ordered descending by race date.
 */
export function computeHeadToHead(
  profileRaces: MergedRace[],
  friendRaces: MergedRace[],
  options: HeadToHeadOptions = {},
): HeadToHeadSummary {
  const { includeTeamEvents = false } = options;
  const minRatio =
    typeof options.dnfMinCompletionRatio === 'number' &&
    Number.isFinite(options.dnfMinCompletionRatio) &&
    options.dnfMinCompletionRatio > 0 &&
    options.dnfMinCompletionRatio <= 1
      ? options.dnfMinCompletionRatio
      : DEFAULT_DNF_MIN_COMPLETION_RATIO;

  const friendByEventId = new Map<string, MergedRace>();
  for (const race of friendRaces) {
    if (!race.eventId) continue;
    const existing = friendByEventId.get(race.eventId);
    if (
      !existing ||
      (isDidNotFinish(existing) && !isDidNotFinish(race)) ||
      (existing.truePlace == null && race.truePlace != null && !isDidNotFinish(race))
    ) {
      friendByEventId.set(race.eventId, race);
    }
  }

  const seenEventIds = new Set<string>();
  const matched: HeadToHeadRace[] = [];

  for (const profileRace of profileRaces) {
    const eventId = profileRace.eventId;
    if (!eventId || seenEventIds.has(eventId)) continue;
    const friendRace = friendByEventId.get(eventId);
    if (!friendRace) continue;
    seenEventIds.add(eventId);

    if (!includeTeamEvents && (isTeamEvent(profileRace) || isTeamEvent(friendRace))) {
      continue;
    }
    if (!isSameCategory(profileRace, friendRace)) continue;
    if (isDisqualified(profileRace) || isDisqualified(friendRace)) continue;

    const profileDnf = isDidNotFinish(profileRace);
    const friendDnf = isDidNotFinish(friendRace);
    if (profileDnf && friendDnf) continue;

    const title =
      profileRace.title && profileRace.title !== 'Untitled race'
        ? profileRace.title
        : friendRace.title || 'Untitled race';
    const category = profileRace.zp?.category ?? profileRace.zr?.event?.subgroupId;
    const date = profileRace.date ?? friendRace.date;

    if (friendDnf) {
      const finisher = resolveFinisherResult(profileRace);
      if (!finisher) continue;
      const ratio = computeDnfCompletionRatio(friendRace, profileRace);
      if (ratio == null || ratio < minRatio) continue;

      matched.push({
        eventId,
        date,
        title,
        profilePlace: finisher.place,
        friendPlace: undefined,
        profileStatus: finisher.status,
        friendStatus: formatDnfStatus(ratio),
        outcome: 'win',
        category,
        profileUsedTruePlace: finisher.usedTruePlace,
        friendUsedTruePlace: false,
        usedTimeFallback: finisher.usedTimeFallback,
        profileDnf: false,
        friendDnf: true,
        dnfCompletionRatio: ratio,
      });
      continue;
    }

    if (profileDnf) {
      const finisher = resolveFinisherResult(friendRace);
      if (!finisher) continue;
      const ratio = computeDnfCompletionRatio(profileRace, friendRace);
      if (ratio == null || ratio < minRatio) continue;

      matched.push({
        eventId,
        date,
        title,
        profilePlace: undefined,
        friendPlace: finisher.place,
        profileStatus: formatDnfStatus(ratio),
        friendStatus: finisher.status,
        outcome: 'loss',
        category,
        profileUsedTruePlace: false,
        friendUsedTruePlace: finisher.usedTruePlace,
        usedTimeFallback: finisher.usedTimeFallback,
        profileDnf: true,
        friendDnf: false,
        dnfCompletionRatio: ratio,
      });
      continue;
    }

    const { profile: profilePlacement, friend: friendPlacement } = resolvePairPlacements(
      profileRace,
      friendRace,
    );

    if (profilePlacement.place != null && friendPlacement.place != null) {
      const outcome = determineOutcome(
        profileRace,
        { ...profilePlacement, place: profilePlacement.place },
        friendRace,
        { ...friendPlacement, place: friendPlacement.place },
      );

      matched.push({
        eventId,
        date,
        title,
        profilePlace: profilePlacement.place,
        friendPlace: friendPlacement.place,
        profileStatus: profilePlacement.status,
        friendStatus: friendPlacement.status,
        outcome,
        category,
        profileUsedTruePlace: profilePlacement.usedTruePlace,
        friendUsedTruePlace: friendPlacement.usedTruePlace,
        usedTimeFallback: false,
      });
      continue;
    }

    const pairTimes = resolvePairRaceTimes(profileRace, friendRace);
    if (!pairTimes) continue;

    const outcome: HeadToHeadOutcome =
      pairTimes.profileTime < pairTimes.friendTime
        ? 'win'
        : pairTimes.profileTime > pairTimes.friendTime
          ? 'loss'
          : 'tie';
    const showTenths =
      pairTimes.profileTime !== pairTimes.friendTime &&
      Math.round(pairTimes.profileTime) === Math.round(pairTimes.friendTime);

    matched.push({
      eventId,
      date,
      title,
      profilePlace: undefined,
      friendPlace: undefined,
      profileStatus: formatCompactRaceTime(pairTimes.profileTime, showTenths),
      friendStatus: formatCompactRaceTime(pairTimes.friendTime, showTenths),
      outcome,
      category,
      profileUsedTruePlace: false,
      friendUsedTruePlace: false,
      usedTimeFallback: true,
    });
  }

  matched.sort((a, b) => (b.date ?? 0) - (a.date ?? 0));

  let wins = 0;
  let losses = 0;
  let ties = 0;
  for (const race of matched) {
    if (race.outcome === 'win') wins += 1;
    else if (race.outcome === 'loss') losses += 1;
    else ties += 1;
  }

  return { wins, losses, ties, races: matched };
}
