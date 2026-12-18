import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EVENT_FEED_MAX_LIMIT,
  fetchEventFeedPage,
  fetchUpcomingPublicEvents,
} from '../api/zwiftCore';
import type { ZwiftPublicEvent } from '../api/zwiftCore';
import { fetchZwiftPowerEventList } from '../api/zwiftPower';
import type { ZwiftPowerEventListItem } from '../api/zwiftPower';
import { fetchZwiftRacingUpcomingEvents } from '../api/zwiftRacing';
import type { ZwiftRacingUpcomingEvent } from '../api/zwiftRacing';
import { useAuth } from '../auth/AuthContext';
import {
  addDaysToLocalDayKey,
  buildLiveRouteMap,
  localDayRangeToEpochMs,
  mergeCalendarEvents,
  mergeExtendedCoreEvents,
  normalizeCoreUpcomingEvents,
  planExtendedFetch,
  toLocalDayKeyFromDate,
} from './eventCalendar';
import type { CalendarDateRange, CalendarEvent, EventWindowDays } from './eventCalendar';
import type { AsyncState } from './rideHistory';

const CACHE_TTL_MS = 5 * 60_000;
const MAX_EXTENDED_PAGES = 35;

interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
}

interface CoveredExtendedRange {
  fromMs: number;
  toMs: number;
  fetchedAt: number;
}

export interface CalendarPayload {
  events: CalendarEvent[];
  zrEvents: ZwiftRacingUpcomingEvent[];
  liveRouteMap: Map<string, { name: string; world?: string }>;
  zpError: string | null;
  zrError: string | null;
  usedCoreFallback: boolean;
  fetchedAt: number;
}

export type ExtendedLoadState =
  | { status: 'idle' }
  | { status: 'loading'; range: CalendarDateRange; pagesFetched: number; eventsFetched: number }
  | { status: 'error'; range: CalendarDateRange; message: string }
  | {
      status: 'truncated';
      range: CalendarDateRange;
      loadedThroughSec: number;
      eventsFetched: number;
    };

interface ExtendedSnapshot {
  coreEvents: ZwiftPublicEvent[];
  coveredRanges: Array<{ fromMs: number; toMs: number }>;
  fetchedDayKeys: Set<string>;
}

const zpListCache = new Map<EventWindowDays, CacheEntry<ZwiftPowerEventListItem[]>>();
let zrUpcomingCache: CacheEntry<ZwiftRacingUpcomingEvent[]> | null = null;
let coreUpcomingCache: CacheEntry<ZwiftPublicEvent[]> | null = null;
let sharedLiveRouteMap = new Map<string, { name: string; world?: string }>();

const extendedCoreEventsById = new Map<string, ZwiftPublicEvent>();
let extendedCoveredRanges: CoveredExtendedRange[] = [];
const extendedFetchedDayTimestamps = new Map<string, number>();

const inFlightByKey = new Map<string, Promise<CalendarPayload>>();

function isFresh<T>(
  entry: CacheEntry<T> | undefined | null,
  now = Date.now(),
): entry is CacheEntry<T> {
  return Boolean(entry && now - entry.fetchedAt < CACHE_TTL_MS);
}

function pruneExtendedCaches(now = Date.now()): void {
  extendedCoveredRanges = extendedCoveredRanges.filter((r) => now - r.fetchedAt < CACHE_TTL_MS);
  if (extendedCoveredRanges.length === 0) {
    extendedCoreEventsById.clear();
  }
  for (const [dayKey, ts] of extendedFetchedDayTimestamps.entries()) {
    if (now - ts >= CACHE_TTL_MS) {
      extendedFetchedDayTimestamps.delete(dayKey);
    }
  }
}

function readExtendedSnapshot(now = Date.now()): ExtendedSnapshot {
  pruneExtendedCaches(now);
  return {
    coreEvents: Array.from(extendedCoreEventsById.values()),
    coveredRanges: extendedCoveredRanges.map(({ fromMs, toMs }) => ({ fromMs, toMs })),
    fetchedDayKeys: new Set(extendedFetchedDayTimestamps.keys()),
  };
}

function markCoveredDayKeys(
  fetchFromMs: number,
  coveredToMs: number,
  baseMaxStartSec: number | null,
  fetchedAt: number,
): void {
  const startKey = toLocalDayKeyFromDate(new Date(fetchFromMs));
  const endKey = toLocalDayKeyFromDate(new Date(coveredToMs));
  let cur: string | null = startKey;
  let guard = 0;
  while (cur && cur <= endKey && guard < 120) {
    const bounds = localDayRangeToEpochMs({ start: cur, end: cur });
    if (bounds) {
      const coversStart =
        bounds.fromMs >= fetchFromMs - 1000 ||
        (baseMaxStartSec !== null && bounds.fromMs <= baseMaxStartSec * 1000);
      const coversEnd = bounds.toMs <= coveredToMs + 1000;
      if (coversStart && coversEnd) {
        extendedFetchedDayTimestamps.set(cur, fetchedAt);
      }
    }
    cur = addDaysToLocalDayKey(cur, 1);
    guard += 1;
  }
}

function parseEventStartMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw > 1e12) return raw;
    if (raw > 0) return raw * 1000;
    return null;
  }
  if (typeof raw === 'string') {
    const ms = Date.parse(raw.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/** Exposes any already-loaded live ZwiftRacing route names for cross-page reuse. */
export function getCachedLiveRouteMap(): Map<string, { name: string; world?: string }> {
  return sharedLiveRouteMap;
}

async function fetchCoreUpcomingFallback(token: string): Promise<ZwiftPublicEvent[]> {
  if (isFresh(coreUpcomingCache)) return coreUpcomingCache.data;
  const pages = await Promise.all([
    fetchUpcomingPublicEvents(token, { start: 0, limit: 200 }),
    fetchUpcomingPublicEvents(token, { start: 200, limit: 200 }).catch(
      () => [] as ZwiftPublicEvent[],
    ),
    fetchUpcomingPublicEvents(token, { start: 400, limit: 200 }).catch(
      () => [] as ZwiftPublicEvent[],
    ),
  ]);
  const combined = pages.flat();
  coreUpcomingCache = { data: combined, fetchedAt: Date.now() };
  return combined;
}

function buildPayloadFromCaches(days: EventWindowDays): CalendarPayload | null {
  const zpEntry = zpListCache.get(days);
  if (!isFresh(zpEntry)) return null;
  const zrEvents = isFresh(zrUpcomingCache) ? zrUpcomingCache.data : [];
  const liveRouteMap = buildLiveRouteMap(zrEvents);
  if (liveRouteMap.size > 0) sharedLiveRouteMap = liveRouteMap;
  return {
    events: mergeCalendarEvents(zpEntry.data, zrEvents),
    zrEvents,
    liveRouteMap,
    zpError: null,
    zrError: null,
    usedCoreFallback: false,
    fetchedAt: zpEntry.fetchedAt,
  };
}

async function loadCalendarData(
  days: EventWindowDays,
  reloadNonce: number,
  getAccessToken: () => Promise<string>,
): Promise<CalendarPayload> {
  const cachedImmediate = buildPayloadFromCaches(days);
  if (cachedImmediate && isFresh(zrUpcomingCache)) {
    return cachedImmediate;
  }

  const inflightKey = `${days}:${reloadNonce}`;
  const existing = inFlightByKey.get(inflightKey);
  if (existing) return existing;

  const req = (async (): Promise<CalendarPayload> => {
    const token = await getAccessToken();
    const cachedZp = zpListCache.get(days);
    const zpPromise = isFresh(cachedZp)
      ? Promise.resolve(cachedZp.data)
      : fetchZwiftPowerEventList(token, days).then((data) => {
          zpListCache.set(days, { data, fetchedAt: Date.now() });
          return data;
        });

    const zrPromise = isFresh(zrUpcomingCache)
      ? Promise.resolve(zrUpcomingCache.data)
      : fetchZwiftRacingUpcomingEvents(token).then((data) => {
          zrUpcomingCache = { data, fetchedAt: Date.now() };
          return data;
        });

    const [zpRes, zrRes] = await Promise.allSettled([zpPromise, zrPromise]);

    const zrEvents = zrRes.status === 'fulfilled' ? zrRes.value : [];
    const zrError =
      zrRes.status === 'rejected'
        ? zrRes.reason instanceof Error
          ? zrRes.reason.message
          : 'ZwiftRacing.app upcoming feed unavailable.'
        : null;

    const liveRouteMap = buildLiveRouteMap(zrEvents);
    if (liveRouteMap.size > 0) sharedLiveRouteMap = liveRouteMap;

    if (zpRes.status === 'fulfilled') {
      return {
        events: mergeCalendarEvents(zpRes.value, zrEvents),
        zrEvents,
        liveRouteMap,
        zpError: null,
        zrError,
        usedCoreFallback: false,
        fetchedAt: Date.now(),
      };
    }

    const zpError =
      zpRes.reason instanceof Error
        ? zpRes.reason.message
        : 'ZwiftPower event list unavailable.';

    const coreEvents = await fetchCoreUpcomingFallback(token);
    return {
      events: normalizeCoreUpcomingEvents(coreEvents, zrEvents),
      zrEvents,
      liveRouteMap,
      zpError,
      zrError,
      usedCoreFallback: true,
      fetchedAt: Date.now(),
    };
  })().finally(() => {
    inFlightByKey.delete(inflightKey);
  });

  inFlightByKey.set(inflightKey, req);
  return req;
}

const LOADING_STATE: AsyncState<CalendarPayload> = { status: 'loading' };
const IDLE_EXTENDED_STATE: ExtendedLoadState = { status: 'idle' };

export function useEventCalendar(days: EventWindowDays = 7) {
  const { getAccessToken } = useAuth();
  const [reloadNonce, setReloadNonce] = useState(0);
  const requestKey = `${days}:${reloadNonce}`;

  const [entry, setEntry] = useState<{ key: string; state: AsyncState<CalendarPayload> }>(() => {
    const cached = buildPayloadFromCaches(days);
    return {
      key: requestKey,
      state: cached ? { status: 'loaded', data: cached } : LOADING_STATE,
    };
  });

  const [extendedSnapshot, setExtendedSnapshot] = useState<ExtendedSnapshot>(() =>
    readExtendedSnapshot(),
  );
  const [extendedState, setExtendedState] = useState<ExtendedLoadState>(IDLE_EXTENDED_STATE);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadCalendarData(days, reloadNonce, getAccessToken)
      .then((data) => {
        if (!cancelled) {
          setEntry({ key: requestKey, state: { status: 'loaded', data } });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setEntry({
            key: requestKey,
            state: {
              status: 'error',
              message: err instanceof Error ? err.message : 'Failed to load upcoming events.',
            },
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [days, reloadNonce, requestKey, getAccessToken]);

  const state = useMemo<AsyncState<CalendarPayload>>(() => {
    if (entry.key === requestKey) return entry.state;
    return LOADING_STATE;
  }, [entry, requestKey]);

  const loaded = state.status === 'loaded' ? state.data : null;

  const baseMaxStartSec = useMemo<number | null>(() => {
    if (!loaded || loaded.events.length === 0) return null;
    let maxSec = loaded.events[0].startSec;
    for (let i = 1; i < loaded.events.length; i += 1) {
      if (loaded.events[i].startSec > maxSec) maxSec = loaded.events[i].startSec;
    }
    return maxSec;
  }, [loaded]);

  const events = useMemo<CalendarEvent[]>(() => {
    if (!loaded) return [];
    if (extendedSnapshot.coreEvents.length === 0) return loaded.events;
    return mergeExtendedCoreEvents(
      loaded.events,
      extendedSnapshot.coreEvents,
      loaded.zrEvents,
      loaded.fetchedAt,
    );
  }, [loaded, extendedSnapshot.coreEvents]);

  const cancelExtendedLoad = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setExtendedState(IDLE_EXTENDED_STATE);
  }, []);

  const loadExtendedRange = useCallback(
    async (range: CalendarDateRange): Promise<void> => {
      const now = Date.now();
      pruneExtendedCaches(now);
      const freshCovered = extendedCoveredRanges.map(({ fromMs, toMs }) => ({ fromMs, toMs }));
      const plan = planExtendedFetch(range, baseMaxStartSec, freshCovered);
      if (!plan || !plan.needed) {
        setExtendedSnapshot(readExtendedSnapshot(now));
        setExtendedState(IDLE_EXTENDED_STATE);
        return;
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setExtendedState({
        status: 'loading',
        range,
        pagesFetched: 0,
        eventsFetched: 0,
      });

      const seenIds = new Set<string>();
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      let pagesFetched = 0;
      let latestStartMs: number | null = null;
      let truncated = false;
      let completedCleanly = false;

      try {
        const token = await getAccessToken();

        while (pagesFetched < MAX_EXTENDED_PAGES) {
          if (controller.signal.aborted) return;

          const page = await fetchEventFeedPage(token, {
            from: plan.fetchFromMs,
            to: plan.fetchToMs,
            limit: EVENT_FEED_MAX_LIMIT,
            cursor,
            signal: controller.signal,
          });

          if (controller.signal.aborted) return;

          pagesFetched += 1;
          const beforeSize = seenIds.size;
          let pageLatestStartMs: number | null = null;

          for (const ev of page.events) {
            if (typeof ev.id !== 'number' || !Number.isFinite(ev.id)) continue;
            const idStr = String(ev.id);
            const startMs = parseEventStartMs(ev.eventStart);
            if (startMs !== null) {
              if (latestStartMs === null || startMs > latestStartMs) latestStartMs = startMs;
              if (pageLatestStartMs === null || startMs > pageLatestStartMs) {
                pageLatestStartMs = startMs;
              }
            }
            if (!seenIds.has(idStr)) {
              seenIds.add(idStr);
              extendedCoreEventsById.set(idStr, ev);
            }
          }

          setExtendedState({
            status: 'loading',
            range,
            pagesFetched,
            eventsFetched: seenIds.size,
          });

          if (page.events.length === 0 || !page.cursor) {
            completedCleanly = true;
            break;
          }

          if (pageLatestStartMs !== null && pageLatestStartMs >= plan.fetchToMs) {
            completedCleanly = true;
            break;
          }

          if (seenCursors.has(page.cursor) || seenIds.size === beforeSize) {
            truncated = latestStartMs === null || latestStartMs < plan.fetchToMs;
            completedCleanly = !truncated;
            break;
          }

          seenCursors.add(page.cursor);
          cursor = page.cursor;
        }

        if (!completedCleanly && !truncated) {
          truncated = true;
        }

        if (controller.signal.aborted) return;

        const finishedAt = Date.now();
        const coveredToMs = completedCleanly
          ? plan.fetchToMs
          : latestStartMs !== null
            ? Math.min(plan.fetchToMs, latestStartMs)
            : null;

        if (coveredToMs !== null && coveredToMs >= plan.fetchFromMs) {
          extendedCoveredRanges.push({
            fromMs: plan.fetchFromMs,
            toMs: coveredToMs,
            fetchedAt: finishedAt,
          });
          markCoveredDayKeys(plan.fetchFromMs, coveredToMs, baseMaxStartSec, finishedAt);
        }

        setExtendedSnapshot(readExtendedSnapshot(finishedAt));

        if (truncated) {
          setExtendedState({
            status: 'truncated',
            range,
            loadedThroughSec: Math.floor((latestStartMs ?? plan.fetchFromMs) / 1000),
            eventsFetched: seenIds.size,
          });
        } else {
          setExtendedState(IDLE_EXTENDED_STATE);
        }
      } catch (err: unknown) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          return;
        }
        setExtendedState({
          status: 'error',
          range,
          message:
            err instanceof Error ? err.message : 'Failed to load extended Zwift events.',
        });
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [baseMaxStartSec, getAccessToken],
  );

  const refresh = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    zpListCache.delete(days);
    zrUpcomingCache = null;
    coreUpcomingCache = null;
    extendedCoreEventsById.clear();
    extendedCoveredRanges = [];
    extendedFetchedDayTimestamps.clear();
    setExtendedSnapshot({
      coreEvents: [],
      coveredRanges: [],
      fetchedDayKeys: new Set(),
    });
    setExtendedState(IDLE_EXTENDED_STATE);
    setReloadNonce((n) => n + 1);
  }, [days]);

  return {
    state,
    events,
    baseMaxStartSec,
    fetchedExtendedDayKeys: extendedSnapshot.fetchedDayKeys,
    coveredExtendedRanges: extendedSnapshot.coveredRanges,
    extendedState,
    loadExtendedRange,
    cancelExtendedLoad,
    liveRouteMap: loaded?.liveRouteMap ?? sharedLiveRouteMap,
    zpError: loaded?.zpError ?? null,
    zrError: loaded?.zrError ?? null,
    usedCoreFallback: loaded?.usedCoreFallback ?? false,
    lastUpdatedAt: loaded?.fetchedAt ?? null,
    refresh,
  };
}
