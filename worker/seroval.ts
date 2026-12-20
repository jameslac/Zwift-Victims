/**
 * Safe recursive-descent parser for the TanStack Router SSR `$_TSR.router`
 * seroval payload embedded in ZwiftRacing.app HTML responses (no eval).
 */

const MAX_SEROVAL_DEPTH = 64;
const MAX_SEROVAL_REF_INDEX = 100_000;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseSeroval(src: string): unknown {
  const refs = new Map<number, unknown>();
  let i = 0;
  const n = src.length;

  function skipWs(): void {
    while (i < n && src.charCodeAt(i) <= 32) i++;
  }

  function parseString(): string {
    i++; // opening quote
    let out = '';
    while (i < n && src[i] !== '"') {
      if (src[i] === '\\') {
        i++;
        if (i >= n) break;
        const esc = src[i++];
        if (esc === 'n') out += '\n';
        else if (esc === 'r') out += '\r';
        else if (esc === 't') out += '\t';
        else if (esc === 'x') {
          out += String.fromCharCode(parseInt(src.slice(i, i + 2), 16));
          i += 2;
        } else if (esc === 'u') {
          out += String.fromCharCode(parseInt(src.slice(i, i + 4), 16));
          i += 4;
        } else {
          out += esc;
        }
      } else {
        out += src[i++];
      }
    }
    if (i < n && src[i] === '"') i++; // closing quote
    return out;
  }

  function parseValue(depth: number): unknown {
    if (depth > MAX_SEROVAL_DEPTH) {
      throw new RangeError('Seroval nesting depth exceeded');
    }
    skipWs();
    if (i >= n) return undefined;

    if (src.startsWith('$R[', i)) {
      i += 3;
      const start = i;
      while (i < n && src[i] !== ']') i++;
      const idx = Number(src.slice(start, i));
      if (i < n && src[i] === ']') i++;
      const validIdx = Number.isInteger(idx) && idx >= 0 && idx < MAX_SEROVAL_REF_INDEX;
      skipWs();
      if (i < n && src[i] === '=') {
        i++;
        const val = parseValue(depth + 1);
        if (validIdx) refs.set(idx, val);
        return val;
      }
      return validIdx ? refs.get(idx) : undefined;
    }

    const ch = src[i];
    if (ch === '{') {
      i++;
      const obj: Record<string, unknown> = {};
      skipWs();
      while (i < n && src[i] !== '}') {
        const before = i;
        let key: string;
        if (src[i] === '"') {
          key = parseString();
        } else {
          const start = i;
          while (i < n && src[i] !== ':' && src[i] !== '}') i++;
          key = src.slice(start, i).trim();
        }
        skipWs();
        if (i < n && src[i] === ':') i++;
        const val = parseValue(depth + 1);
        if (key && !FORBIDDEN_OBJECT_KEYS.has(key)) obj[key] = val;
        skipWs();
        if (i < n && src[i] === ',') i++;
        skipWs();
        if (i === before) break;
      }
      if (i < n && src[i] === '}') i++;
      return obj;
    }

    if (ch === '[') {
      i++;
      const arr: unknown[] = [];
      skipWs();
      while (i < n && src[i] !== ']') {
        const before = i;
        arr.push(parseValue(depth + 1));
        skipWs();
        if (i < n && src[i] === ',') i++;
        skipWs();
        if (i === before) break;
      }
      if (i < n && src[i] === ']') i++;
      return arr;
    }

    if (ch === '"') return parseString();
    if (ch === '!') {
      i++;
      return src[i++] === '0';
    }

    const start = i;
    while (i < n && src[i] !== ',' && src[i] !== '}' && src[i] !== ']') i++;
    const raw = src.slice(start, i).trim();
    if (raw === 'null') return null;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    if (raw === 'void 0' || raw === 'undefined') return undefined;
    return Number(raw);
  }

  try {
    return parseValue(0);
  } catch {
    return null;
  }
}

function parseTsrMatches(html: string): unknown[] {
  const match = html.match(/\$_TSR\.router\s*=\s*\(\$R\s*=>\s*([\s\S]*?)\)\(\$R\[["']tsr["']\]\)/);
  if (!match?.[1]) return [];

  const root = parseSeroval(match[1]);
  if (!root || typeof root !== 'object') return [];

  const matches = (root as { matches?: unknown }).matches;
  return Array.isArray(matches) ? matches : [];
}

const SKIPPED_MONGOOSE_KEYS = new Set(['$__', '$__parent', '$isNew', '_doc']);

function stripMongooseInternals(value: unknown, ancestors = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (ancestors.has(value)) return undefined;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => stripMongooseInternals(item, ancestors));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SKIPPED_MONGOOSE_KEYS.has(k) || k.startsWith('$__')) continue;
      const cleaned = stripMongooseInternals(v, ancestors);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

export interface ZwiftRacingExtracted {
  rider: Record<string, unknown> | null;
  overview: Record<string, unknown> | null;
}

export function extractZwiftRacingData(html: string): ZwiftRacingExtracted {
  const matches = parseTsrMatches(html);

  let rider: Record<string, unknown> | null = null;
  let overview: Record<string, unknown> | null = null;

  for (const item of matches) {
    if (!item || typeof item !== 'object') continue;
    const loaderData = (item as { l?: unknown }).l;
    if (!loaderData || typeof loaderData !== 'object') continue;
    const rec = loaderData as Record<string, unknown>;
    if ('riderId' in rec && 'velo' in rec) rider = rec;
    if ('riderId' in rec && 'history' in rec) overview = rec;
  }

  return { rider, overview };
}

export function extractZwiftRacingEventData(html: string): Record<string, unknown> | null {
  const matches = parseTsrMatches(html);

  for (const item of matches) {
    if (!item || typeof item !== 'object') continue;
    const loaderData = (item as { l?: unknown }).l;
    if (!loaderData || typeof loaderData !== 'object') continue;
    const rec = loaderData as Record<string, unknown>;
    if ('eventId' in rec && 'pens' in rec) {
      return stripMongooseInternals(rec) as Record<string, unknown>;
    }
  }

  return null;
}

const UPCOMING_EVENT_FIELDS = [
  'eventId',
  'time',
  'title',
  'routeId',
  'distance',
  'elevation',
  'numLaps',
  'type',
  'subType',
  'staggeredStart',
  'categories',
  'signups',
  'imageUrl',
  'route',
  'velo',
] as const;

export function extractZwiftRacingUpcomingEvents(html: string): Record<string, unknown>[] {
  const matches = parseTsrMatches(html);
  let fallbackEvents: unknown[] | null = null;
  let upcomingEvents: unknown[] | null = null;

  for (const item of matches) {
    if (!item || typeof item !== 'object') continue;
    const loaderData = (item as { l?: unknown }).l;
    if (!loaderData || typeof loaderData !== 'object') continue;
    const rec = loaderData as Record<string, unknown>;
    if (!Array.isArray(rec.events)) continue;
    if (rec.tab === 'upcoming') {
      upcomingEvents = rec.events;
      break;
    }
    if (!fallbackEvents) {
      fallbackEvents = rec.events;
    }
  }

  const rawList = upcomingEvents ?? fallbackEvents;
  if (!rawList) return [];

  const result: Record<string, unknown>[] = [];
  for (const rawItem of rawList) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const cleaned = stripMongooseInternals(rawItem);
    if (!cleaned || typeof cleaned !== 'object') continue;
    const rec = cleaned as Record<string, unknown>;
    const compact: Record<string, unknown> = {};
    for (const key of UPCOMING_EVENT_FIELDS) {
      if (rec[key] !== undefined) compact[key] = rec[key];
    }
    if (compact.eventId !== undefined || compact.title !== undefined) {
      result.push(compact);
    }
  }

  return result;
}

export interface ZwiftRacingRiderRankingsExtracted {
  rider: Record<string, unknown> | null;
  rankings: Record<string, unknown> | null;
}

export function extractZwiftRacingRiderRankings(html: string): ZwiftRacingRiderRankingsExtracted {
  const matches = parseTsrMatches(html);

  let rider: Record<string, unknown> | null = null;
  let rankings: Record<string, unknown> | null = null;

  for (const item of matches) {
    if (!item || typeof item !== 'object') continue;
    const loaderData = (item as { l?: unknown }).l;
    if (!loaderData || typeof loaderData !== 'object') continue;
    const rec = loaderData as Record<string, unknown>;
    if ('riderId' in rec && 'velo' in rec) {
      rider = stripMongooseInternals(rec) as Record<string, unknown>;
    }
    if ('riderId' in rec && 'competitions' in rec) {
      rankings = stripMongooseInternals(rec) as Record<string, unknown>;
    }
  }

  return { rider, rankings };
}

export function extractZwiftRacingTierPopulation(html: string): Record<string, unknown> | null {
  const matches = parseTsrMatches(html);

  for (const item of matches) {
    if (!item || typeof item !== 'object') continue;
    const loaderData = (item as { l?: unknown }).l;
    if (!loaderData || typeof loaderData !== 'object') continue;
    const rec = loaderData as Record<string, unknown>;
    if ('jersey' in rec && Array.isArray(rec.ranks)) {
      return stripMongooseInternals(rec) as Record<string, unknown>;
    }
  }

  return null;
}

export interface ZwiftRacingRiderRacesExtracted {
  rider: Record<string, unknown> | null;
  days: number | null;
  results: Record<string, unknown>[];
  truncated: boolean;
  signups: Record<string, unknown>[];
}

function compactRaceEntry(raw: unknown): Record<string, unknown> | null {
  const cleaned = stripMongooseInternals(raw);
  if (!cleaned || typeof cleaned !== 'object' || Array.isArray(cleaned)) return null;
  const rec = cleaned as Record<string, unknown>;
  if (Array.isArray(rec.places)) {
    delete rec.places;
  }
  if (
    rec.legacy &&
    typeof rec.legacy === 'object' &&
    !Array.isArray(rec.legacy) &&
    Array.isArray((rec.legacy as Record<string, unknown>).places)
  ) {
    delete (rec.legacy as Record<string, unknown>).places;
  }
  return rec;
}

export function extractZwiftRacingRiderRaces(html: string): ZwiftRacingRiderRacesExtracted {
  const matches = parseTsrMatches(html);

  let rider: Record<string, unknown> | null = null;
  let days: number | null = null;
  let results: Record<string, unknown>[] = [];
  let truncated = false;
  let signups: Record<string, unknown>[] = [];

  for (const item of matches) {
    if (!item || typeof item !== 'object') continue;
    const loaderData = (item as { l?: unknown }).l;
    if (!loaderData || typeof loaderData !== 'object') continue;
    const rec = loaderData as Record<string, unknown>;

    if ('riderId' in rec && 'velo' in rec) {
      rider = stripMongooseInternals(rec) as Record<string, unknown>;
    }

    if ('results' in rec || 'signups' in rec) {
      const rawResultsField = rec.results;
      let rawList: unknown[] | null = null;
      if (Array.isArray(rawResultsField)) {
        rawList = rawResultsField;
        if (typeof rec.days === 'number' && Number.isFinite(rec.days)) days = rec.days;
        if (rec.truncated === true) truncated = true;
      } else if (rawResultsField && typeof rawResultsField === 'object') {
        const resObj = rawResultsField as Record<string, unknown>;
        if (typeof resObj.days === 'number' && Number.isFinite(resObj.days)) {
          days = resObj.days;
        }
        if (resObj.truncated === true) {
          truncated = true;
        }
        if (Array.isArray(resObj.results)) {
          rawList = resObj.results;
        }
      }

      if (rawList) {
        results = rawList
          .map((entry) => compactRaceEntry(entry))
          .filter((entry): entry is Record<string, unknown> => entry !== null);
      }

      if (Array.isArray(rec.signups)) {
        signups = rec.signups
          .map((su) => stripMongooseInternals(su))
          .filter(
            (su): su is Record<string, unknown> =>
              su !== null && typeof su === 'object' && !Array.isArray(su),
          );
      }
    }
  }

  return { rider, days, results, truncated, signups };
}

