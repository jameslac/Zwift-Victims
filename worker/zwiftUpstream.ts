import type { ZwiftCompetitionMetrics, ZwiftProfile } from '../src/api/zwiftCore';
import type {
  ZwiftRacingEventResponse,
  ZwiftRacingRiderRankingsResponse,
  ZwiftRacingRiderResponse,
} from '../src/api/zwiftRacing';
import {
  extractZwiftRacingData,
  extractZwiftRacingEventData,
  extractZwiftRacingRiderRankings,
  extractZwiftRacingRiderRaces,
} from './seroval';
import type { ZwiftRacingRiderRacesExtracted } from './seroval';

export const ZWIFT_AUTH_URL =
  'https://secure.zwift.com/auth/realms/zwift/protocol/openid-connect/token';
export const ZWIFT_API_BASE = 'https://us-or-rly101.zwift.com';
export const ZWIFT_CLIENT_ID = 'Zwift_Mobile_Link';
export const ZWIFTPOWER_BASE = 'https://zwiftpower.com';
export const ZWIFTPOWER_COOKIE_SEED_URL =
  `${ZWIFTPOWER_BASE}/ucp.php?mode=login&login=external&oauth_service=oauthzpsso`;
export const ZWIFTRACING_BASE = 'https://zwiftracing.app';
export const MAX_FIT_BYTES = 12 * 1024 * 1024;
export const ZP_SESSION_COOKIE_NAME = 'zv_zp_session';

const ALLOWED_ZP_COOKIE_RE =
  /^(CloudFront-(Key-Pair-Id|Policy|Signature)|phpbb3_[a-z0-9_]+|zp_session)$/i;
const CF_AUTH_ERROR_XML_RE =
  /<Code>\s*(MissingKey|InvalidKey|InvalidPolicy|MalformedPolicy|PolicyNotValid|PolicyExpired|InvalidSignature)\s*<\/Code>/i;
const MAX_ZP_COOKIE_BYTES = 3200;

let cachedZpCookies: string | null = null;

export function parseCookieHeader(header: string | null): Map<string, string> {
  const jar = new Map<string, string>();
  if (!header) return jar;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (name) jar.set(name, value);
  }
  return jar;
}

export function mergeSetCookies(
  jar: Map<string, string>,
  headers: Headers,
  allowedNameRe?: RegExp,
): void {
  const rawList = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const header of rawList) {
    const semi = header.indexOf(';');
    const pair = (semi >= 0 ? header.slice(0, semi) : header).trim();
    const attrs = semi >= 0 ? header.slice(semi + 1) : '';
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name) continue;

    const isDeleted =
      value === 'deleted' ||
      (/^CloudFront-/i.test(name) && value === '') ||
      /(?:^|;)\s*Max-Age\s*=\s*0(?:\s*;|$)/i.test(attrs) ||
      /(?:^|;)\s*expires\s*=\s*[^;]*\b1970\b/i.test(attrs);

    if (isDeleted) {
      jar.delete(name);
      continue;
    }
    if (allowedNameRe && !allowedNameRe.test(name)) continue;
    // eslint-disable-next-line no-control-regex
    if (/[\r\n;\u0000-\u001f\u007f]/.test(value)) continue;
    jar.set(name, value);
  }
}

export function serializeCookieJar(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export function hasCloudFrontCookies(cookieHeader: string | null | undefined): boolean {
  if (!cookieHeader) return false;
  const jar = parseCookieHeader(cookieHeader);
  return (
    Boolean(jar.get('CloudFront-Key-Pair-Id')) &&
    Boolean(jar.get('CloudFront-Policy')) &&
    Boolean(jar.get('CloudFront-Signature'))
  );
}

export function isCloudFrontAuthErrorXml(xmlBody: string): boolean {
  return CF_AUTH_ERROR_XML_RE.test(xmlBody);
}

export function isCloudFrontPolicyExpired(
  cookieHeader: string | null | undefined,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  if (!cookieHeader) return false;
  const rawPolicy = parseCookieHeader(cookieHeader).get('CloudFront-Policy');
  if (!rawPolicy) return false;
  try {
    const standard = rawPolicy.replace(/-/g, '+').replace(/_/g, '=').replace(/~/g, '/');
    const padLength = (4 - (standard.length % 4)) % 4;
    const jsonText = atob(standard + '='.repeat(padLength));
    const parsed = JSON.parse(jsonText) as {
      Statement?: Array<{
        Condition?: { DateLessThan?: { 'AWS:EpochTime'?: unknown } };
      }>;
    } | null;
    if (!parsed || !Array.isArray(parsed.Statement)) return false;
    return parsed.Statement.some((stmt) => {
      const epoch = Number(stmt?.Condition?.DateLessThan?.['AWS:EpochTime']);
      return Number.isFinite(epoch) && epoch <= nowSec;
    });
  } catch {
    return false;
  }
}

export function encodeZpSessionCookie(cookieHeader: string): string | null {
  const parsed = parseCookieHeader(cookieHeader);
  const filtered = new Map<string, string>();
  for (const [name, value] of parsed) {
    if (!ALLOWED_ZP_COOKIE_RE.test(name)) continue;
    // eslint-disable-next-line no-control-regex
    if (/[\r\n;\u0000-\u001f\u007f]/.test(value)) continue;
    filtered.set(name, value);
  }
  if (filtered.size === 0) return null;
  const serialized = serializeCookieJar(filtered);
  const bytes = new TextEncoder().encode(serialized);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ZP_COOKIE_BYTES) return null;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeZpSessionCookie(request: Request): string | null {
  const outer = parseCookieHeader(request.headers.get('Cookie'));
  const raw = outer.get(ZP_SESSION_COOKIE_NAME);
  if (!raw || raw.length > 4400) return null;
  try {
    const base64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const padLength = (4 - (base64.length % 4)) % 4;
    const binary = atob(base64 + '='.repeat(padLength));
    if (binary.length === 0 || binary.length > MAX_ZP_COOKIE_BYTES) return null;
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    const parsed = parseCookieHeader(decoded);
    const sanitized = new Map<string, string>();
    for (const [name, value] of parsed) {
      if (!ALLOWED_ZP_COOKIE_RE.test(name)) continue;
      // eslint-disable-next-line no-control-regex
      if (/[\r\n;\u0000-\u001f\u007f]/.test(value)) continue;
      sanitized.set(name, value);
    }
    if (sanitized.size === 0) return null;
    const result = serializeCookieJar(sanitized);
    return result.length <= MAX_ZP_COOKIE_BYTES ? result : null;
  } catch {
    return null;
  }
}

export function buildZpSessionSetCookie(encodedValue: string, isHttps: boolean): string {
  return `${ZP_SESSION_COOKIE_NAME}=${encodedValue}; Path=/api/zwiftpower; HttpOnly; SameSite=Strict; Max-Age=2592000${isHttps ? '; Secure' : ''}`;
}

export function buildClearZpSessionSetCookie(isHttps: boolean): string {
  return `${ZP_SESSION_COOKIE_NAME}=; Path=/api/zwiftpower; HttpOnly; SameSite=Strict; Max-Age=0${isHttps ? '; Secure' : ''}`;
}

function resolveHttpsHost(
  location: string | null,
  baseUrl: string,
  allowedHosts: string[],
): URL | null {
  if (!location) return null;
  try {
    const resolved = new URL(location, baseUrl);
    if (resolved.protocol !== 'https:') return null;
    const host = resolved.hostname.toLowerCase();
    return allowedHosts.includes(host) ? resolved : null;
  } catch {
    return null;
  }
}

function hasAuthenticatedZpCookie(jar: Map<string, string>, serialized: string): boolean {
  if (hasCloudFrontCookies(serialized)) return true;
  for (const [name, value] of jar) {
    if (name === 'zp_session' && value) return true;
    if (/^phpbb3_[a-z0-9_]+_u$/i.test(name)) {
      const uid = Number(value);
      if (Number.isFinite(uid) && uid > 1) return true;
    }
  }
  return false;
}

export async function authenticateZwiftPower(
  username: string,
  password: string,
): Promise<string | null> {
  if (!username.trim() || !password) return null;
  const zpJar = new Map<string, string>();
  const authJar = new Map<string, string>();
  const deadline = AbortSignal.timeout(8000);

  try {
    // Leg 1: seed ZwiftPower phpBB session and follow OAuth redirect to secure.zwift.com
    const leg1Res = await fetch(ZWIFTPOWER_COOKIE_SEED_URL, {
      redirect: 'manual',
      signal: deadline,
    });
    mergeSetCookies(zpJar, leg1Res.headers, ALLOWED_ZP_COOKIE_RE);
    const leg1Location = leg1Res.headers.get('Location');
    await leg1Res.body?.cancel();
    if (leg1Res.status < 300 || leg1Res.status >= 400) return null;

    const leg2Url = resolveHttpsHost(leg1Location, ZWIFTPOWER_COOKIE_SEED_URL, ['secure.zwift.com']);
    if (!leg2Url) return null;

    // Leg 2a: fetch Keycloak HTML login form
    const leg2Headers: Record<string, string> = { Accept: 'text/html,application/xhtml+xml' };
    const authCookie2a = serializeCookieJar(authJar);
    if (authCookie2a) leg2Headers.Cookie = authCookie2a;
    const leg2Res = await fetch(leg2Url.toString(), {
      redirect: 'manual',
      headers: leg2Headers,
      signal: deadline,
    });
    mergeSetCookies(authJar, leg2Res.headers);

    // Leg 2b: submit credentials if Keycloak renders the login form
    let nextUrl: URL | null = null;
    if (leg2Res.status === 200) {
      const html = await leg2Res.text();
      const rawAction = html.match(/<form\b[^>]*\baction=["']([^"']+)["']/i)?.[1];
      const decodedAction = rawAction ? rawAction.replace(/&amp;/g, '&') : null;
      const actionUrl = resolveHttpsHost(decodedAction, leg2Url.toString(), ['secure.zwift.com']);
      if (!actionUrl) return null;

      const formBody = new URLSearchParams({
        username,
        password,
        rememberMe: 'on',
      });
      const postHeaders: Record<string, string> = {
        Accept: 'text/html,application/xhtml+xml',
        'Content-Type': 'application/x-www-form-urlencoded',
      };
      const authCookie2b = serializeCookieJar(authJar);
      if (authCookie2b) postHeaders.Cookie = authCookie2b;

      const postRes = await fetch(actionUrl.toString(), {
        method: 'POST',
        redirect: 'manual',
        headers: postHeaders,
        body: formBody,
        signal: deadline,
      });
      mergeSetCookies(authJar, postRes.headers);
      const postLocation = postRes.headers.get('Location');
      await postRes.body?.cancel();
      if (postRes.status < 300 || postRes.status >= 400) return null;

      nextUrl = resolveHttpsHost(postLocation, actionUrl.toString(), [
        'zwiftpower.com',
        'secure.zwift.com',
      ]);
    } else if (leg2Res.status >= 300 && leg2Res.status < 400) {
      const leg2Location = leg2Res.headers.get('Location');
      await leg2Res.body?.cancel();
      nextUrl = resolveHttpsHost(leg2Location, leg2Url.toString(), [
        'zwiftpower.com',
        'secure.zwift.com',
      ]);
    } else {
      await leg2Res.body?.cancel();
      return null;
    }

    if (!nextUrl) return null;

    // Leg 3: follow callback redirects back to zwiftpower.com (strictly isolated jars per host)
    for (let hop = 0; hop < 6 && nextUrl; hop++) {
      const host = nextUrl.hostname.toLowerCase();
      const isZpHost = host === 'zwiftpower.com';
      const jar = isZpHost ? zpJar : authJar;
      const hopHeaders: Record<string, string> = { Accept: 'text/html,application/xhtml+xml' };
      const cookieHeader = serializeCookieJar(jar);
      if (cookieHeader) hopHeaders.Cookie = cookieHeader;

      const hopRes = await fetch(nextUrl.toString(), {
        redirect: 'manual',
        headers: hopHeaders,
        signal: deadline,
      });
      mergeSetCookies(jar, hopRes.headers, isZpHost ? ALLOWED_ZP_COOKIE_RE : undefined);
      const loc = hopRes.headers.get('Location');
      await hopRes.body?.cancel();

      if (hopRes.status >= 300 && hopRes.status < 400) {
        nextUrl = resolveHttpsHost(loc, nextUrl.toString(), ['zwiftpower.com', 'secure.zwift.com']);
        continue;
      }
      break;
    }

    // Ensure CloudFront signed cookies are minted if the callback stopped before hitting index.php
    let serializedZp = serializeCookieJar(zpJar);
    if (!hasCloudFrontCookies(serializedZp) && zpJar.size > 0) {
      const ensureRes = await fetch(`${ZWIFTPOWER_BASE}/index.php`, {
        redirect: 'manual',
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          Cookie: serializedZp,
        },
        signal: deadline,
      });
      mergeSetCookies(zpJar, ensureRes.headers, ALLOWED_ZP_COOKIE_RE);
      await ensureRes.body?.cancel();
      serializedZp = serializeCookieJar(zpJar);
    }

    return hasAuthenticatedZpCookie(zpJar, serializedZp) ? serializedZp : null;
  } catch {
    return null;
  }
}

function cfSignatureKey(jar: Map<string, string>): string {
  return [
    jar.get('CloudFront-Key-Pair-Id') ?? '',
    jar.get('CloudFront-Policy') ?? '',
    jar.get('CloudFront-Signature') ?? '',
  ].join('|');
}

export async function refreshZwiftPowerUserCookies(userCookies: string): Promise<string | null> {
  const jar = parseCookieHeader(userCookies);
  if (jar.size === 0) return null;
  try {
    const prev = serializeCookieJar(jar);
    const cfBefore = cfSignatureKey(jar);
    const res = await fetch(`${ZWIFTPOWER_BASE}/index.php`, {
      redirect: 'manual',
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        Cookie: prev,
      },
      signal: AbortSignal.timeout(6000),
    });
    mergeSetCookies(jar, res.headers, ALLOWED_ZP_COOKIE_RE);
    await res.body?.cancel();
    const next = serializeCookieJar(jar);
    const cfAfter = cfSignatureKey(jar);
    if (!next || next === prev) return null;
    if (
      (hasCloudFrontCookies(next) && cfAfter !== cfBefore) ||
      (hasAuthenticatedZpCookie(jar, next) && !isCloudFrontPolicyExpired(next))
    ) {
      return next;
    }
    return null;
  } catch {
    return null;
  }
}

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

export function isForbiddenCrossOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return true;
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return true;
  return false;
}

export function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get('Authorization');
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+(\S+)$/);
  return match?.[1] ?? null;
}

export interface RefreshedZwiftTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export async function refreshZwiftAccessToken(
  refreshToken: string,
): Promise<RefreshedZwiftTokens | null> {
  if (!refreshToken.trim()) return null;
  const body = new URLSearchParams({
    client_id: ZWIFT_CLIENT_ID,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });

  try {
    const res = await fetch(ZWIFT_AUTH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const payload = (await res.json().catch(() => null)) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_in?: unknown;
    } | null;
    if (!payload || typeof payload.access_token !== 'string' || !payload.access_token) {
      return null;
    }
    const expiresInSec =
      typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in)
        ? payload.expires_in
        : 3600;
    const nextRefresh =
      typeof payload.refresh_token === 'string' && payload.refresh_token
        ? payload.refresh_token
        : refreshToken;
    return {
      accessToken: payload.access_token,
      refreshToken: nextRefresh,
      expiresAt: Date.now() + expiresInSec * 1000,
    };
  } catch {
    return null;
  }
}

export async function fetchZwiftCoreJson<T>(
  accessToken: string,
  path: string,
  query?: Record<string, string>,
): Promise<{ ok: boolean; status: number; data?: T }> {
  const qs = query ? new URLSearchParams(query).toString() : '';
  const targetUrl = `${ZWIFT_API_BASE}${path}${qs ? `?${qs}` : ''}`;
  const res = await fetch(targetUrl, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    await res.body?.cancel();
    return { ok: false, status: res.status };
  }
  const data = (await res.json().catch(() => undefined)) as T | undefined;
  return { ok: data !== undefined, status: res.status, data };
}

function mergeZwiftProfiles(primary: ZwiftProfile, secondary: ZwiftProfile): ZwiftProfile {
  const merged: ZwiftProfile = { ...secondary };
  for (const [key, value] of Object.entries(primary)) {
    if (value !== null && value !== undefined) {
      merged[key] = value;
    }
  }
  if (primary.competitionMetrics || secondary.competitionMetrics) {
    const mergedMetrics: ZwiftCompetitionMetrics = { ...secondary.competitionMetrics };
    if (primary.competitionMetrics) {
      for (const [key, value] of Object.entries(primary.competitionMetrics)) {
        if (value !== null && value !== undefined) {
          mergedMetrics[key] = value;
        }
      }
    }
    merged.competitionMetrics = mergedMetrics;
  }
  return merged;
}

export async function fetchZwiftMeProfile(
  accessToken: string,
): Promise<{ ok: boolean; status: number; profile?: ZwiftProfile }> {
  const meRes = await fetchZwiftCoreJson<ZwiftProfile>(accessToken, '/api/profiles/me');
  if (!meRes.ok || !meRes.data) {
    return { ok: false, status: meRes.status };
  }

  const me = meRes.data;
  const metrics = me.competitionMetrics;
  const missingZrs = metrics?.racingScore == null;
  const missingCat = metrics?.category == null && metrics?.categoryWomen == null;

  if (typeof me.id === 'number' && (missingZrs || missingCat)) {
    const publicRes = await fetchZwiftCoreJson<ZwiftProfile>(
      accessToken,
      `/api/profiles/${me.id}`,
    );
    if (publicRes.ok && publicRes.data) {
      return { ok: true, status: 200, profile: mergeZwiftProfiles(me, publicRes.data) };
    }
  }

  return { ok: true, status: 200, profile: me };
}

export async function getZwiftPowerCookies(forceRefresh = false): Promise<string | null> {
  if (cachedZpCookies && !forceRefresh) return cachedZpCookies;
  const res = await fetch(ZWIFTPOWER_COOKIE_SEED_URL, { redirect: 'manual' });
  await res.body?.cancel();
  const pairs = res.headers
    .getSetCookie()
    .map((header) => header.split(';', 1)[0]?.trim())
    .filter((pair): pair is string => Boolean(pair));
  if (pairs.length === 0) return null;
  cachedZpCookies = pairs.join('; ');
  return cachedZpCookies;
}

export async function fetchZwiftPowerWithCookies(
  path: string,
  forceRefresh = false,
): Promise<Response> {
  const cookies = await getZwiftPowerCookies(forceRefresh);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (cookies) headers.Cookie = cookies;
  return fetch(`${ZWIFTPOWER_BASE}${path}`, { headers });
}

export async function fetchZwiftPowerJson<T>(path: string): Promise<T | null> {
  let upstream = await fetchZwiftPowerWithCookies(path, false);
  if (upstream.status === 403) {
    await upstream.body?.cancel();
    upstream = await fetchZwiftPowerWithCookies(path, true);
  }
  const contentType = upstream.headers.get('Content-Type') ?? 'application/json';
  if (!upstream.ok || upstream.status === 403 || upstream.status === 404 || contentType.includes('xml')) {
    await upstream.body?.cancel();
    return null;
  }
  const parsed = (await upstream.json().catch(() => null)) as T | null;
  return parsed;
}

export async function fetchZwiftRacingHtml(upstreamPath: string): Promise<string | Response> {
  const upstream = await fetch(`${ZWIFTRACING_BASE}${upstreamPath}`, {
    headers: { Accept: 'text/html' },
  });
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return jsonResponse({ error: 'zwiftracing_upstream_error', status: upstream.status }, upstream.status);
  }
  return upstream.text();
}

export async function fetchZwiftRacingRiderData(
  riderId: number,
): Promise<ZwiftRacingRiderResponse> {
  const htmlOrErr = await fetchZwiftRacingHtml(`/riders/${riderId}`);
  if (htmlOrErr instanceof Response) {
    await htmlOrErr.body?.cancel();
    return { rider: null, overview: null };
  }
  const extracted = extractZwiftRacingData(htmlOrErr);
  return extracted as unknown as ZwiftRacingRiderResponse;
}

export async function fetchZwiftRacingRiderRacesData(
  riderId: number,
): Promise<ZwiftRacingRiderRacesExtracted> {
  const htmlOrErr = await fetchZwiftRacingHtml(`/riders/${riderId}/races`);
  if (htmlOrErr instanceof Response) {
    await htmlOrErr.body?.cancel();
    return { rider: null, days: null, results: [], truncated: false, signups: [] };
  }
  return extractZwiftRacingRiderRaces(htmlOrErr);
}

export async function fetchZwiftRacingEventData(
  eventId: string,
): Promise<ZwiftRacingEventResponse | null> {
  const htmlOrErr = await fetchZwiftRacingHtml(`/events/${encodeURIComponent(eventId)}`);
  if (htmlOrErr instanceof Response) {
    await htmlOrErr.body?.cancel();
    return null;
  }
  const extracted = extractZwiftRacingEventData(htmlOrErr);
  return extracted as unknown as ZwiftRacingEventResponse | null;
}

export async function fetchZwiftRacingRankingsData(
  riderId: number,
): Promise<ZwiftRacingRiderRankingsResponse> {
  const htmlOrErr = await fetchZwiftRacingHtml(`/riders/${riderId}/rankings`);
  if (htmlOrErr instanceof Response) {
    await htmlOrErr.body?.cancel();
    return { rider: null, rankings: null };
  }
  return extractZwiftRacingRiderRankings(htmlOrErr) as unknown as ZwiftRacingRiderRankingsResponse;
}

function isAllowedTelemetryHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'zwift.com' ||
    lower.endsWith('.zwift.com') ||
    lower.endsWith('.amazonaws.com') ||
    lower.endsWith('.cloudfront.net')
  );
}

function isZwiftHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'zwift.com' || lower.endsWith('.zwift.com');
}

export function validateExternalHttpsUrl(rawUrl: unknown): URL | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!isAllowedTelemetryHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildTrustedFitS3Url(bucket: unknown, key: unknown): URL | null {
  if (typeof bucket !== 'string' || typeof key !== 'string') return null;
  const cleanBucket = bucket.trim();
  const cleanKey = key.trim();
  if (!cleanBucket || !cleanKey) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f?#\\/]/.test(cleanBucket)) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f?#\\]/.test(cleanKey)) return null;

  const rawSegments = cleanKey.replace(/^\/+/, '').split('/');
  if (rawSegments.length === 0 || rawSegments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return null;
  }
  const encodedKey = rawSegments.map((seg) => encodeURIComponent(seg)).join('/');

  if (cleanBucket.toLowerCase().endsWith('.amazonaws.com')) {
    if (!/^[a-z0-9.-]*zwift[a-z0-9.-]*\.s3([.-][a-z0-9-]+)?\.amazonaws\.com$/i.test(cleanBucket)) {
      return null;
    }
    return validateExternalHttpsUrl(`https://${cleanBucket}/${encodedKey}`);
  }

  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/i.test(cleanBucket) || !/zwift/i.test(cleanBucket)) {
    return null;
  }
  return validateExternalHttpsUrl(`https://${cleanBucket}.s3.amazonaws.com/${encodedKey}`);
}

export async function fetchValidatedExternal(
  initialUrl: URL,
  auth: string | null,
  accept: string,
): Promise<Response | null> {
  let currentUrl: URL | null = initialUrl;
  for (let hop = 0; hop < 4 && currentUrl; hop++) {
    const headers: Record<string, string> = { Accept: accept };
    // Never forward Zwift OIDC Bearer tokens to S3/CloudFront hosts.
    if (auth && isZwiftHost(currentUrl.hostname)) {
      headers.Authorization = auth;
    }
    const res = await fetch(currentUrl.toString(), { headers, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('Location');
      await res.body?.cancel();
      if (!location) return null;
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        return null;
      }
      if (nextUrl.protocol !== 'https:' || !isAllowedTelemetryHost(nextUrl.hostname)) {
        return null;
      }
      currentUrl = nextUrl;
      continue;
    }
    return res;
  }
  return null;
}

export interface ZwiftActivityMetaResult {
  meta?: Record<string, unknown>;
  upstreamStatus?: number;
  errorResponse?: Response;
}

export async function fetchZwiftActivityMeta(
  auth: string,
  activityId: string,
  riderId: string | null,
  opts: { fetchSnapshots?: boolean; fetchEvent?: boolean } = {},
): Promise<ZwiftActivityMetaResult> {
  const qs = new URLSearchParams();
  if (opts.fetchSnapshots) qs.set('fetchSnapshots', 'true');
  if (opts.fetchEvent) qs.set('fetchEvent', 'true');
  const query = qs.toString();
  const primaryUrl = `${ZWIFT_API_BASE}/api/activities/${activityId}${query ? `?${query}` : ''}`;

  const primaryRes = await fetch(primaryUrl, {
    headers: { Authorization: auth, Accept: 'application/json' },
  });

  if (primaryRes.status === 401) {
    await primaryRes.body?.cancel();
    return {
      upstreamStatus: 401,
      errorResponse: jsonResponse({ error: 'unauthorized', message: 'Session expired.' }, 401),
    };
  }

  let merged: Record<string, unknown> | undefined;
  if (primaryRes.ok) {
    const parsed = await primaryRes.json().catch(() => null);
    if (parsed && typeof parsed === 'object') {
      merged = parsed as Record<string, unknown>;
    }
  } else {
    await primaryRes.body?.cancel();
  }

  const hasFitCoords = Boolean(
    merged &&
      ((typeof merged.fitFileBucket === 'string' &&
        merged.fitFileBucket.trim() &&
        typeof merged.fitFileKey === 'string' &&
        merged.fitFileKey.trim()) ||
        typeof merged.fitFileUrl === 'string'),
  );
  const fitnessObj =
    merged?.fitnessData && typeof merged.fitnessData === 'object'
      ? (merged.fitnessData as Record<string, unknown>)
      : undefined;
  const hasFitnessUrls = Boolean(
    fitnessObj &&
      (typeof fitnessObj.fullDataUrl === 'string' || typeof fitnessObj.smallDataUrl === 'string'),
  );

  if ((!merged || !hasFitCoords || !hasFitnessUrls) && riderId && /^\d+$/.test(riderId)) {
    const fallbackUrl = `${ZWIFT_API_BASE}/api/profiles/${riderId}/activities/${activityId}`;
    const fallbackRes = await fetch(fallbackUrl, {
      headers: { Authorization: auth, Accept: 'application/json' },
    });
    if (fallbackRes.status === 401) {
      await fallbackRes.body?.cancel();
      return {
        upstreamStatus: 401,
        errorResponse: jsonResponse({ error: 'unauthorized', message: 'Session expired.' }, 401),
      };
    }
    if (fallbackRes.ok) {
      const parsed = await fallbackRes.json().catch(() => null);
      if (parsed && typeof parsed === 'object') {
        const fallbackObj = parsed as Record<string, unknown>;
        if (!merged) {
          merged = fallbackObj;
        } else {
          for (const key of ['fitFileBucket', 'fitFileKey', 'fitFileUrl', 'fitnessData'] as const) {
            if (merged[key] == null && fallbackObj[key] != null) {
              merged[key] = fallbackObj[key];
            }
          }
        }
      }
    } else {
      await fallbackRes.body?.cancel();
    }
  }

  if (!merged) {
    const status =
      primaryRes.status === 404
        ? 404
        : primaryRes.status >= 400 && primaryRes.status < 500
          ? primaryRes.status
          : 502;
    return {
      upstreamStatus: status,
      errorResponse: jsonResponse(
        {
          error: 'activity_not_found',
          upstreamStatus: primaryRes.status,
          message: `Failed to fetch activity metadata (${primaryRes.status}).`,
        },
        status,
      ),
    };
  }

  return { meta: merged, upstreamStatus: 200 };
}

export function hasValidFitSignature(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 14) return false;
  const bytes = new Uint8Array(buf, 0, 12);
  return bytes[8] === 0x2e && bytes[9] === 0x46 && bytes[10] === 0x49 && bytes[11] === 0x54;
}

export async function downloadActivityFitBuffer(
  auth: string,
  meta: Record<string, unknown>,
): Promise<
  | { ok: true; buffer: ArrayBuffer }
  | { ok: false; status: number; error: string; message: string }
> {
  const s3Url =
    buildTrustedFitS3Url(meta.fitFileBucket, meta.fitFileKey) ??
    validateExternalHttpsUrl(meta.fitFileUrl);
  if (!s3Url) {
    return {
      ok: false,
      status: 404,
      error: 'fit_unavailable',
      message: 'Zwift did not return a downloadable FIT reference for this activity.',
    };
  }

  const upstream = await fetchValidatedExternal(s3Url, auth, 'application/octet-stream,*/*');
  if (!upstream) {
    return {
      ok: false,
      status: 502,
      error: 'fit_upstream_blocked',
      message: 'FIT file download URL failed host validation.',
    };
  }

  if (!upstream.ok) {
    await upstream.body?.cancel();
    const mappedStatus =
      upstream.status === 403 || upstream.status === 404 ? upstream.status : 502;
    const message =
      upstream.status === 403
        ? 'FIT file storage returned 403 Forbidden (private or access-restricted S3 object).'
        : upstream.status === 404
          ? 'FIT file not found in Zwift storage.'
          : `Failed to download FIT file (${upstream.status}).`;
    return {
      ok: false,
      status: mappedStatus,
      error: 'fit_upstream_error',
      message,
    };
  }

  const contentLenRaw = upstream.headers.get('Content-Length');
  const contentLen = contentLenRaw ? Number(contentLenRaw) : NaN;
  if (Number.isFinite(contentLen) && contentLen > MAX_FIT_BYTES) {
    await upstream.body?.cancel();
    return {
      ok: false,
      status: 413,
      error: 'fit_too_large',
      message: `FIT file exceeds ${Math.round(MAX_FIT_BYTES / (1024 * 1024))} MB limit.`,
    };
  }

  const buffer = await upstream.arrayBuffer();
  if (buffer.byteLength > MAX_FIT_BYTES) {
    return {
      ok: false,
      status: 413,
      error: 'fit_too_large',
      message: `FIT file exceeds ${Math.round(MAX_FIT_BYTES / (1024 * 1024))} MB limit.`,
    };
  }

  if (!hasValidFitSignature(buffer)) {
    return {
      ok: false,
      status: 502,
      error: 'invalid_fit_payload',
      message: 'Upstream did not return a valid FIT binary.',
    };
  }

  return { ok: true, buffer };
}

export async function downloadActivityFitnessJson(
  auth: string,
  meta: Record<string, unknown>,
): Promise<
  | { ok: true; data: unknown }
  | { ok: false; status: number; error: string; message: string }
> {
  const fitnessData =
    meta.fitnessData && typeof meta.fitnessData === 'object'
      ? (meta.fitnessData as Record<string, unknown>)
      : undefined;
  const targetUrl =
    validateExternalHttpsUrl(fitnessData?.fullDataUrl) ??
    validateExternalHttpsUrl(fitnessData?.smallDataUrl);

  if (!targetUrl) {
    return {
      ok: false,
      status: 404,
      error: 'fitness_data_unavailable',
      message: 'Zwift did not return a fitnessData stream URL for this activity.',
    };
  }

  const upstream = await fetchValidatedExternal(targetUrl, auth, 'application/json');
  if (!upstream) {
    return {
      ok: false,
      status: 502,
      error: 'fitness_data_upstream_blocked',
      message: 'Fitness stream URL failed host validation.',
    };
  }

  if (!upstream.ok) {
    await upstream.body?.cancel();
    const mappedStatus =
      upstream.status === 401 || upstream.status === 403 || upstream.status === 404
        ? upstream.status
        : 502;
    return {
      ok: false,
      status: mappedStatus,
      error: 'fitness_data_upstream_error',
      message: `Failed to fetch activity fitness stream (${upstream.status}).`,
    };
  }

  const data = await upstream.json().catch(() => null);
  if (!data) {
    return {
      ok: false,
      status: 502,
      error: 'invalid_fitness_payload',
      message: 'Activity fitness stream returned an unexpected non-JSON format.',
    };
  }
  return { ok: true, data };
}
