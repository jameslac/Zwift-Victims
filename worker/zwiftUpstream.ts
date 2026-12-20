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
export const ZP_BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

const ZP_BROWSER_HEADERS: Record<string, string> = {
  'User-Agent': ZP_BROWSER_USER_AGENT,
  'Accept-Language': 'en-US,en;q=0.9',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};
const ZP_ALLOWED_HOSTS = ['zwiftpower.com', 'www.zwiftpower.com', 'secure.zwift.com'];
const ALLOWED_ZP_COOKIE_RE =
  /^(CloudFront-(Key-Pair-Id|Policy|Signature)|phpbb3_[a-z0-9_]+|zp_session)$/i;
const CF_AUTH_ERROR_XML_RE =
  /<Code>\s*(MissingKey|InvalidKey|InvalidPolicy|MalformedPolicy|PolicyNotValid|PolicyExpired|InvalidSignature)\s*<\/Code>/i;
const MAX_ZP_COOKIE_BYTES = 2900;

let cachedZpCookies: string | null = null;

export interface ZwiftPowerSsoResult {
  cookies: string | null;
  status: string;
}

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

interface CloudFrontPolicyStatement {
  Condition?: {
    DateLessThan?: { 'AWS:EpochTime'?: unknown };
    IpAddress?: Record<string, unknown>;
  };
}

function parseCloudFrontPolicy(
  cookieHeader: string | null | undefined,
): { Statement?: CloudFrontPolicyStatement[] } | null {
  if (!cookieHeader) return null;
  const rawPolicy = parseCookieHeader(cookieHeader).get('CloudFront-Policy');
  if (!rawPolicy) return null;
  try {
    const standard = rawPolicy.replace(/-/g, '+').replace(/_/g, '=').replace(/~/g, '/');
    const padLength = (4 - (standard.length % 4)) % 4;
    const jsonText = atob(standard + '='.repeat(padLength));
    const parsed = JSON.parse(jsonText) as { Statement?: CloudFrontPolicyStatement[] } | null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function isCloudFrontPolicyExpired(
  cookieHeader: string | null | undefined,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  const parsed = parseCloudFrontPolicy(cookieHeader);
  if (!parsed || !Array.isArray(parsed.Statement)) return false;
  return parsed.Statement.some((stmt) => {
    const epoch = Number(stmt?.Condition?.DateLessThan?.['AWS:EpochTime']);
    return Number.isFinite(epoch) && epoch <= nowSec;
  });
}

export function hasCloudFrontIpCondition(cookieHeader: string | null | undefined): boolean {
  const parsed = parseCloudFrontPolicy(cookieHeader);
  if (!parsed || !Array.isArray(parsed.Statement)) return false;
  return parsed.Statement.some((stmt) => {
    const ipCond = stmt?.Condition?.IpAddress;
    return Boolean(ipCond && typeof ipCond === 'object' && Object.keys(ipCond).length > 0);
  });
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
  if (!raw || raw.length > 4000) return null;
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

function resolveSsoRedirect(
  location: string | null,
  baseUrl: string,
  allowedHosts: string[],
): URL | null {
  if (!location) return null;
  try {
    const decoded = location.replace(/&amp;/g, '&').trim();
    const resolved = new URL(decoded, baseUrl);
    const host = resolved.hostname.toLowerCase();
    if (!allowedHosts.includes(host)) return null;
    if (resolved.protocol === 'http:' && (host === 'zwiftpower.com' || host === 'www.zwiftpower.com')) {
      resolved.protocol = 'https:';
    }
    return resolved.protocol === 'https:' ? resolved : null;
  } catch {
    return null;
  }
}

function extractMetaRefreshUrl(html: string): string | null {
  for (const tagMatch of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = tagMatch[0];
    if (!/\bhttp-equiv\s*=\s*(?:["']refresh["']|refresh(?:\s|>))/i.test(tag)) continue;
    const contentMatch =
      tag.match(/\bcontent\s*=\s*"([^"]*)"/i) ??
      tag.match(/\bcontent\s*=\s*'([^']*)'/i);
    if (!contentMatch?.[1]) continue;
    const urlMatch = contentMatch[1].match(/;\s*url\s*=\s*(.+)$/i);
    if (!urlMatch?.[1]) continue;
    const rawUrl = urlMatch[1].trim().replace(/^['"]|['"]$/g, '').replace(/&amp;/g, '&');
    if (rawUrl) return rawUrl;
  }
  return null;
}

function classifyKeycloak200Html(html: string): string {
  if (/invalid username or password/i.test(html)) return 'invalid_creds';
  if (/g-recaptcha|recaptcha-widget|data-sitekey|captcha-error|hcaptcha|turnstile|cf-challenge/i.test(html)) {
    return 'captcha';
  }
  if (/\b(?:totp|otp)\b|authenticator|verify your email|verification code/i.test(html)) {
    return 'mfa_or_verify';
  }
  if (/<form\b[^>]*\baction=/i.test(html)) return 'form_rerender';
  return 'other';
}

function classifyPathTag(url: URL): string {
  const host = url.hostname.toLowerCase();
  const hostTag =
    host === 'zwiftpower.com' || host === 'www.zwiftpower.com'
      ? 'zp'
      : host === 'secure.zwift.com'
        ? 'kc'
        : 'other';
  const p = url.pathname.toLowerCase();
  let pathTag = 'other';
  if (p.startsWith('/app.php')) pathTag = 'app';
  else if (p === '/ucp.php') pathTag = 'ucp';
  else if (p === '/index.php' || p === '/') pathTag = 'index';
  else if (p === '/events.php') pathTag = 'events';
  else if (p.includes('/login-actions/')) pathTag = 'kc_action';
  else if (p.includes('/protocol/openid-connect/')) pathTag = 'kc_oidc';
  return `${hostTag}_${pathTag}`;
}

function classifyZp200Html(html: string): string {
  if (/unable to sign in with zwift/i.test(html)) return 'zp_unable_signin';
  if (/submitted form was invalid/i.test(html)) return 'zp_invalid_form';
  if (/you have been successfully logged in|ucp\.php\?mode=logout/i.test(html)) {
    return 'zp_logged_in';
  }
  if (/link.*account|connect.*zwift/i.test(html)) return 'zp_link_account';
  if (/window\.location|location\.href|location\.replace/i.test(html)) return 'zp_js_redirect';
  if (/<form\b/i.test(html)) return 'zp_form';
  return 'zp_other';
}

function extractPhpbbSid(jar: Map<string, string>): string {
  const std = jar.get('phpbb3_lswlk_sid');
  if (std) return std;
  for (const [k, v] of jar) {
    if (/^phpbb3_[a-z0-9_]+_sid$/i.test(k) && v) return v;
  }
  return '';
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
): Promise<ZwiftPowerSsoResult> {
  if (!username.trim() || !password) return { cookies: null, status: 'err_empty_creds' };
  const zpJar = new Map<string, string>();
  const authJar = new Map<string, string>();
  const deadline = AbortSignal.timeout(15000);

  try {
    // Leg 0: pre-seed phpBB session cookies on `/` so Leg 1 enters cookie mode and omits `?sid=`
    // from the OAuth `redirect_uri` sent to Keycloak (otherwise Leg 3's cookie-mode token exchange
    // computes `redirect_uri` without `?sid=`, causing Keycloak redirect_uri mismatch).
    const leg0Res = await fetch(`${ZWIFTPOWER_BASE}/`, {
      redirect: 'manual',
      headers: ZP_BROWSER_HEADERS,
      signal: deadline,
    }).catch(() => null);
    if (leg0Res) {
      mergeSetCookies(zpJar, leg0Res.headers);
      await leg0Res.body?.cancel();
    }

    // Leg 1: initiate ZwiftPower OAuth redirect to secure.zwift.com with pre-seeded phpBB cookies
    const leg1Headers: Record<string, string> = {
      ...ZP_BROWSER_HEADERS,
      Referer: `${ZWIFTPOWER_BASE}/`,
    };
    const zpCookie1 = serializeCookieJar(zpJar);
    if (zpCookie1) leg1Headers.Cookie = zpCookie1;
    const leg1Res = await fetch(ZWIFTPOWER_COOKIE_SEED_URL, {
      redirect: 'manual',
      headers: leg1Headers,
      signal: deadline,
    });
    mergeSetCookies(zpJar, leg1Res.headers);
    const leg1Sid = extractPhpbbSid(zpJar);
    const leg1Location = leg1Res.headers.get('Location');
    await leg1Res.body?.cancel();
    if (leg1Res.status < 300 || leg1Res.status >= 400) {
      return { cookies: null, status: `err_leg1_status_${leg1Res.status}` };
    }

    const leg2Url = resolveSsoRedirect(leg1Location, ZWIFTPOWER_COOKIE_SEED_URL, ['secure.zwift.com']);
    if (!leg2Url) return { cookies: null, status: 'err_leg1_bad_loc' };
    const leg1RedirectHasSid = /[?&]sid=/i.test(leg2Url.searchParams.get('redirect_uri') ?? '');

    // Leg 2a: fetch Keycloak HTML login form
    const leg2Headers: Record<string, string> = {
      ...ZP_BROWSER_HEADERS,
      Referer: `${ZWIFTPOWER_BASE}/`,
    };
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
      const rawAction = html.match(/<form\b[^>]*\baction=["']([^"']+)["']/i)?.[1] ?? null;
      const actionUrl = resolveSsoRedirect(rawAction, leg2Url.toString(), ['secure.zwift.com']);
      if (!actionUrl) return { cookies: null, status: 'err_leg2a_no_form' };

      const formHtml = html.match(/<form\b[^>]*>[\s\S]*?<\/form>/i)?.[0] ?? '';
      const formBody = new URLSearchParams();
      for (const inputMatch of formHtml.matchAll(/<input\b[^>]*>/gi)) {
        const tag = inputMatch[0];
        if (!/\btype\s*=\s*(?:["']hidden["']|hidden(?:\s|>))/i.test(tag)) continue;
        const name =
          tag.match(/\bname\s*=\s*"([^"]*)"/i)?.[1] ??
          tag.match(/\bname\s*=\s*'([^']*)'/i)?.[1];
        const value =
          tag.match(/\bvalue\s*=\s*"([^"]*)"/i)?.[1] ??
          tag.match(/\bvalue\s*=\s*'([^']*)'/i)?.[1] ??
          '';
        if (name) {
          formBody.set(name, value.replace(/&amp;/g, '&'));
        }
      }
      formBody.set('username', username);
      formBody.set('password', password);
      formBody.set('rememberMe', 'on');

      const postHeaders: Record<string, string> = {
        ...ZP_BROWSER_HEADERS,
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://secure.zwift.com',
        Referer: leg2Url.toString(),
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
      if (postRes.status < 300 || postRes.status >= 400) {
        if (postRes.status === 200) {
          const postBody = await postRes.text().catch(() => '');
          return {
            cookies: null,
            status: `err_leg2b_status_200_${classifyKeycloak200Html(postBody)}`,
          };
        }
        await postRes.body?.cancel();
        return { cookies: null, status: `err_leg2b_status_${postRes.status}` };
      }
      await postRes.body?.cancel();

      nextUrl = resolveSsoRedirect(postLocation, actionUrl.toString(), ZP_ALLOWED_HOSTS);
      if (!nextUrl) return { cookies: null, status: 'err_leg2b_bad_loc' };
    } else if (leg2Res.status >= 300 && leg2Res.status < 400) {
      const leg2Location = leg2Res.headers.get('Location');
      await leg2Res.body?.cancel();
      nextUrl = resolveSsoRedirect(leg2Location, leg2Url.toString(), ZP_ALLOWED_HOSTS);
      if (!nextUrl) return { cookies: null, status: 'err_leg2a_bad_loc' };
    } else {
      await leg2Res.body?.cancel();
      return { cookies: null, status: `err_leg2a_status_${leg2Res.status}` };
    }

    // Leg 3: follow callback redirects back to zwiftpower.com (strictly isolated jars per host)
    let lastStatus = 0;
    let hopsRun = 0;
    const hopTrace: string[] = [];
    let lastPageTag = 'none';
    for (let hop = 0; hop < 10 && nextUrl; hop++) {
      hopsRun = hop + 1;
      const host = nextUrl.hostname.toLowerCase();
      const isZpHost = host === 'zwiftpower.com' || host === 'www.zwiftpower.com';
      const jar = isZpHost ? zpJar : authJar;
      const hopHeaders: Record<string, string> = { ...ZP_BROWSER_HEADERS };
      const cookieHeader = serializeCookieJar(jar);
      if (cookieHeader) hopHeaders.Cookie = cookieHeader;

      const hopRes = await fetch(nextUrl.toString(), {
        redirect: 'manual',
        headers: hopHeaders,
        signal: deadline,
      });
      mergeSetCookies(jar, hopRes.headers);
      lastStatus = hopRes.status;
      const loc = hopRes.headers.get('Location');
      const locHasSid =
        hopRes.status >= 300 && hopRes.status < 400 && Boolean(loc && /[?&]sid=/i.test(loc));
      hopTrace.push(`${classifyPathTag(nextUrl)}_${hopRes.status}${locHasSid ? '_sidq' : ''}`);

      if (hopRes.status >= 300 && hopRes.status < 400) {
        await hopRes.body?.cancel();
        nextUrl = resolveSsoRedirect(loc, nextUrl.toString(), ZP_ALLOWED_HOSTS);
        continue;
      }
      if (hopRes.status === 200) {
        const body200 = await hopRes.text().catch(() => '');
        if (isZpHost) {
          lastPageTag = classifyZp200Html(body200);
          const metaRaw = extractMetaRefreshUrl(body200);
          const metaUrl = metaRaw
            ? resolveSsoRedirect(metaRaw, nextUrl.toString(), ZP_ALLOWED_HOSTS)
            : null;
          if (metaUrl && metaUrl.toString() !== nextUrl.toString()) {
            nextUrl = metaUrl;
            continue;
          }
        } else {
          lastPageTag = `kc_${classifyKeycloak200Html(body200)}`;
        }
        break;
      }
      await hopRes.body?.cancel();
      break;
    }

    // Ensure CloudFront signed cookies are minted if the callback stopped before hitting index.php
    let serializedZp = serializeCookieJar(zpJar);
    if (!hasCloudFrontCookies(serializedZp) && hasAuthenticatedZpCookie(zpJar, serializedZp)) {
      let ensureUrl: URL | null = new URL(`${ZWIFTPOWER_BASE}/index.php`);
      for (let i = 0; i < 3 && ensureUrl; i++) {
        const ensureRes = await fetch(ensureUrl.toString(), {
          redirect: 'manual',
          headers: {
            ...ZP_BROWSER_HEADERS,
            Cookie: serializedZp,
          },
          signal: deadline,
        });
        mergeSetCookies(zpJar, ensureRes.headers);
        const ensureLoc = ensureRes.headers.get('Location');
        await ensureRes.body?.cancel();
        serializedZp = serializeCookieJar(zpJar);
        if (ensureRes.status >= 300 && ensureRes.status < 400 && ensureLoc) {
          ensureUrl = resolveSsoRedirect(ensureLoc, ensureUrl.toString(), [
            'zwiftpower.com',
            'www.zwiftpower.com',
          ]);
          continue;
        }
        break;
      }

      if (!hasCloudFrontCookies(serializedZp)) {
        const eventsRes = await fetch(`${ZWIFTPOWER_BASE}/events.php`, {
          redirect: 'manual',
          headers: {
            ...ZP_BROWSER_HEADERS,
            Cookie: serializedZp,
          },
          signal: deadline,
        });
        mergeSetCookies(zpJar, eventsRes.headers);
        await eventsRes.body?.cancel();
        serializedZp = serializeCookieJar(zpJar);
      }
    }

    if (hasCloudFrontCookies(serializedZp)) {
      return {
        cookies: serializedZp,
        status: hasCloudFrontIpCondition(serializedZp) ? 'ok_cf_ip_bound' : 'ok_cf',
      };
    }
    if (hasAuthenticatedZpCookie(zpJar, serializedZp)) {
      return { cookies: serializedZp, status: 'ok_uid_no_cf' };
    }
    const finalSid = extractPhpbbSid(zpJar);
    const sidState = !leg1Sid ? 'none' : !finalSid ? 'lost' : finalSid === leg1Sid ? 'same' : 'changed';
    const rawUnauth = `err_leg3_unauth_h${hopsRun}_s${lastStatus}_${hopTrace.join('__')}_sid_${sidState}${leg1RedirectHasSid ? '_ruri_sid' : ''}_p_${lastPageTag}`;
    return {
      cookies: null,
      status: rawUnauth.replace(/[^a-z0-9_]/gi, '_').slice(0, 180),
    };
  } catch (err) {
    return {
      cookies: null,
      status:
        err instanceof Error && err.name === 'TimeoutError'
          ? 'err_timeout'
          : `err_exc_${err instanceof Error ? err.name : 'unknown'}`,
    };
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
    const deadline = AbortSignal.timeout(6000);
    let url: URL | null = new URL(`${ZWIFTPOWER_BASE}/index.php`);
    for (let i = 0; i < 3 && url; i++) {
      const res = await fetch(url.toString(), {
        redirect: 'manual',
        headers: {
          ...ZP_BROWSER_HEADERS,
          Cookie: serializeCookieJar(jar),
        },
        signal: deadline,
      });
      mergeSetCookies(jar, res.headers, ALLOWED_ZP_COOKIE_RE);
      const loc = res.headers.get('Location');
      await res.body?.cancel();
      if (res.status >= 300 && res.status < 400 && loc) {
        url = resolveSsoRedirect(loc, url.toString(), ['zwiftpower.com', 'www.zwiftpower.com']);
        continue;
      }
      break;
    }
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

const UPSTREAM_FETCH_TIMEOUT_MS = 15_000;
const ZWIFTRACING_FETCH_TIMEOUT_MS = 12_000;
const MAX_ZWIFTRACING_HTML_BYTES = 6 * 1024 * 1024;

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
    signal: AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS),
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
  const res = await fetch(ZWIFTPOWER_COOKIE_SEED_URL, {
    redirect: 'manual',
    headers: ZP_BROWSER_HEADERS,
    signal: AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS),
  });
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
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': ZP_BROWSER_USER_AGENT,
    Referer: `${ZWIFTPOWER_BASE}/`,
  };
  if (cookies) headers.Cookie = cookies;
  return fetch(`${ZWIFTPOWER_BASE}${path}`, {
    headers,
    signal: AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS),
  });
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
  let upstream: Response;
  try {
    upstream = await fetch(`${ZWIFTRACING_BASE}${upstreamPath}`, {
      headers: { Accept: 'text/html' },
      signal: AbortSignal.timeout(ZWIFTRACING_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'TimeoutError';
    return jsonResponse(
      { error: isTimeout ? 'zwiftracing_upstream_timeout' : 'zwiftracing_upstream_error' },
      isTimeout ? 504 : 502,
    );
  }
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return jsonResponse({ error: 'zwiftracing_upstream_error', status: upstream.status }, upstream.status);
  }
  const contentLenRaw = upstream.headers.get('Content-Length');
  const contentLen = contentLenRaw ? Number(contentLenRaw) : NaN;
  if (Number.isFinite(contentLen) && contentLen > MAX_ZWIFTRACING_HTML_BYTES) {
    await upstream.body?.cancel();
    return jsonResponse({ error: 'zwiftracing_payload_too_large' }, 502);
  }
  const html = await upstream.text();
  if (html.length > MAX_ZWIFTRACING_HTML_BYTES) {
    return jsonResponse({ error: 'zwiftracing_payload_too_large' }, 502);
  }
  return html;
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
