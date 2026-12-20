/**
 * Worker-level security helpers: HTTP response security headers (CSP, clickjacking,
 * MIME sniffing, HSTS, Referrer-Policy, Permissions-Policy) and lightweight
 * per-isolate sliding-window IP rate limiting for unauthenticated endpoints.
 *
 * Note: Per-isolate rate limiting provides immediate burst protection within a
 * Cloudflare Worker isolate and complements global Cloudflare WAF Rate Limiting rules.
 */

export const SPA_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data:",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const API_CONTENT_SECURITY_POLICY = "default-src 'none'; frame-ancestors 'none'";

export const PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

export function isApiOrProtocolPath(pathname: string): boolean {
  return (
    pathname === '/mcp' ||
    pathname === '/mcp/' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/.well-known/') ||
    pathname === '/oauth/register' ||
    pathname === '/oauth/token' ||
    pathname === '/oauth/revoke'
  );
}

/**
 * Clones response headers (safe for immutable `env.ASSETS.fetch` responses) and
 * attaches baseline security headers tailored to API/protocol vs. SPA routes.
 */
export function applySecurityHeaders(response: Response, url: URL): Response {
  const headers = new Headers(response.headers);
  const apiRoute = isApiOrProtocolPath(url.pathname);
  const sensitiveReferrerRoute = apiRoute || url.pathname === '/oauth/authorize';

  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Permissions-Policy', PERMISSIONS_POLICY);
  headers.set(
    'Referrer-Policy',
    sensitiveReferrerRoute ? 'no-referrer' : 'strict-origin-when-cross-origin',
  );

  if (!headers.has('Content-Security-Policy')) {
    headers.set(
      'Content-Security-Policy',
      apiRoute ? API_CONTENT_SECURITY_POLICY : SPA_CONTENT_SECURITY_POLICY,
    );
  }

  if (url.protocol === 'https:') {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export interface RateLimitConfig {
  id: string;
  limit: number;
  windowMs: number;
}

export const RATE_LIMITS = {
  oauthRegister: { id: 'oauth_register', limit: 10, windowMs: 10 * 60_000 },
  oauthClientInfo: { id: 'oauth_client_info', limit: 30, windowMs: 5 * 60_000 },
  oauthToken: { id: 'oauth_token', limit: 60, windowMs: 5 * 60_000 },
  zwiftAuthToken: { id: 'zwift_auth_token', limit: 20, windowMs: 5 * 60_000 },
} as const satisfies Record<string, RateLimitConfig>;

interface RateLimitBucketState {
  timestamps: number[];
  windowMs: number;
}

const MAX_RATE_LIMIT_KEYS = 2000;
const rateLimitStore = new Map<string, RateLimitBucketState>();

function pruneRateLimitStore(now: number): void {
  for (const [key, state] of rateLimitStore) {
    const cutoff = now - state.windowMs;
    const active = state.timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      rateLimitStore.delete(key);
    } else if (active.length !== state.timestamps.length) {
      state.timestamps = active;
    }
  }
  while (rateLimitStore.size >= MAX_RATE_LIMIT_KEYS) {
    const oldestKey = rateLimitStore.keys().next().value;
    if (oldestKey === undefined) break;
    rateLimitStore.delete(oldestKey);
  }
}

export function resetRateLimits(): void {
  rateLimitStore.clear();
}

/**
 * Checks a sliding-window IP rate limit keyed by Cloudflare's non-spoofable
 * `CF-Connecting-IP` header. When absent (local dev / unit tests without IP headers),
 * the request is allowed through.
 */
export function checkRateLimit(
  request: Request,
  config: RateLimitConfig,
  now = Date.now(),
): { allowed: true } | { allowed: false; retryAfterSec: number } {
  const clientIp = request.headers.get('CF-Connecting-IP')?.trim();
  if (!clientIp) return { allowed: true };

  const key = `${config.id}:${clientIp}`;
  const cutoff = now - config.windowMs;
  const existing = rateLimitStore.get(key);
  const active = existing ? existing.timestamps.filter((ts) => ts > cutoff) : [];

  if (active.length >= config.limit) {
    const oldestInWindow = active[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + config.windowMs - now) / 1000));
    if (existing) existing.timestamps = active;
    return { allowed: false, retryAfterSec };
  }

  active.push(now);
  if (existing) {
    rateLimitStore.delete(key);
  } else if (rateLimitStore.size >= MAX_RATE_LIMIT_KEYS) {
    pruneRateLimitStore(now);
  }
  rateLimitStore.set(key, { timestamps: active, windowMs: config.windowMs });
  return { allowed: true };
}
