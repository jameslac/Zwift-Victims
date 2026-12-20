import {
  canonicalMcpResource,
  decryptJson,
  deriveAesKey,
  encryptJson,
  isMcpStorageConfigured,
  KV_SETUP_NOTE,
  mintOAuthMcpTokenPair,
  normalizeResourceParam,
  randomBase64Url,
  revokeMcpTokenByValue,
  rotateOAuthMcpTokenPair,
  sha256Buffer,
  sha256Hex,
  timingSafeEqualHex,
  toBase64Url,
} from './mcpAuth';
import type { EncryptedZwiftBundle, McpEnv } from './mcpAuth';
import { checkRateLimit, RATE_LIMITS } from './security';
import { extractBearerToken, fetchZwiftMeProfile, jsonResponse } from './zwiftUpstream';

const OAUTH_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version',
};

const OAUTH_CLIENT_TTL_SEC = 180 * 86400; // 180 days
const OAUTH_CODE_TTL_SEC = 300; // 5 minutes
const MAX_REGISTER_BODY_BYTES = 8192;
const MAX_TOKEN_BODY_BYTES = 16384;
const MAX_CIMD_BODY_BYTES = 32768;

const CLIENT_ID_KV_RE = /^zv_cid_[A-Za-z0-9_-]{16,64}$/;
const CODE_VALUE_RE = /^zv_code_([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{32,128})$/;
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;

type TokenEndpointAuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic';

interface StoredOAuthClient {
  version: 1;
  clientId: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  clientSecretHash?: string;
  createdAt: string;
}

interface ResolvedOAuthClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  clientSecretHash?: string;
  isCimd: boolean;
}

interface StoredOAuthCode {
  version: 1;
  codeId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  resource: string;
  scope: string;
  riderId: number;
  riderName: string;
  expiresAt: string;
  keyCheck: string;
  iv: string;
  ciphertext: string;
}

function oauthJsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      ...OAUTH_CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function oauthOptionsResponse(): Response {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}

function oauthError(
  error: string,
  errorDescription: string,
  status = 400,
  extraHeaders?: Record<string, string>,
): Response {
  return oauthJsonResponse(
    {
      error,
      error_description: errorDescription,
    },
    status,
    extraHeaders,
  );
}

function clientKvKey(clientId: string): string {
  return `mcp:oauth:client:${clientId}`;
}

function codeKvKey(codeId: string): string {
  return `mcp:oauth:code:${codeId}`;
}

function codeAad(codeId: string, riderId: number): string {
  return `zv-oauth-code:${codeId}:${riderId}`;
}

function isPrivateOrLoopbackHost(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1'
  ) {
    return true;
  }
  if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function isLoopbackHttpHost(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function validateOAuthRedirectUri(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || trimmed.includes('#')) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.username || url.password || url.hash) return null;
  if (url.protocol === 'https:') {
    if (isPrivateOrLoopbackHost(url.hostname)) return null;
    return trimmed;
  }
  if (url.protocol === 'http:' && isLoopbackHttpHost(url.hostname)) {
    return trimmed;
  }
  return null;
}

function validateCimdUrl(raw: string): URL | null {
  if (raw.length > 512 || raw.includes('#')) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password || url.hash) return null;
  if (!url.pathname || url.pathname === '/') return null;
  if (isPrivateOrLoopbackHost(url.hostname)) return null;
  return url;
}

function sanitizeClientName(raw: unknown, fallback = 'MCP Client'): string {
  if (typeof raw !== 'string') return fallback;
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, 80);
}

async function resolveOAuthClient(
  env: McpEnv,
  clientId: string,
): Promise<ResolvedOAuthClient | null> {
  if (CLIENT_ID_KV_RE.test(clientId)) {
    const kv = env.MCP_TOKENS;
    if (!kv) return null;
    const raw = await kv.get(clientKvKey(clientId), 'text');
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as StoredOAuthClient;
      if (
        parsed &&
        parsed.version === 1 &&
        parsed.clientId === clientId &&
        Array.isArray(parsed.redirectUris) &&
        parsed.redirectUris.length > 0
      ) {
        return {
          clientId: parsed.clientId,
          clientName: sanitizeClientName(parsed.clientName),
          redirectUris: parsed.redirectUris,
          tokenEndpointAuthMethod: parsed.tokenEndpointAuthMethod ?? 'none',
          clientSecretHash: parsed.clientSecretHash,
          isCimd: false,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  if (clientId.startsWith('https://')) {
    const cimdUrl = validateCimdUrl(clientId);
    if (!cimdUrl) return null;

    let res: Response;
    try {
      res = await fetch(cimdUrl.toString(), {
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      return null;
    }

    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }

    const bodyText = await res.text().catch(() => '');
    if (!bodyText || bodyText.length > MAX_CIMD_BODY_BYTES) return null;

    let doc: {
      client_id?: unknown;
      client_name?: unknown;
      redirect_uris?: unknown;
      token_endpoint_auth_method?: unknown;
    };
    try {
      doc = JSON.parse(bodyText);
    } catch {
      return null;
    }

    if (!doc || typeof doc !== 'object' || doc.client_id !== clientId) return null;
    if (
      doc.token_endpoint_auth_method !== undefined &&
      doc.token_endpoint_auth_method !== 'none'
    ) {
      return null;
    }
    if (!Array.isArray(doc.redirect_uris) || doc.redirect_uris.length === 0 || doc.redirect_uris.length > 10) {
      return null;
    }

    const validUris: string[] = [];
    for (const uri of doc.redirect_uris) {
      const validated = validateOAuthRedirectUri(uri);
      if (!validated) return null;
      validUris.push(validated);
    }

    return {
      clientId,
      clientName: sanitizeClientName(doc.client_name, cimdUrl.hostname),
      redirectUris: validUris,
      tokenEndpointAuthMethod: 'none',
      isCimd: true,
    };
  }

  return null;
}

interface AuthRequestParams {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  scope: string;
  state?: string;
  resource: string;
}

function extractAuthRequestParams(
  raw: {
    responseType?: unknown;
    clientId?: unknown;
    redirectUri?: unknown;
    codeChallenge?: unknown;
    codeChallengeMethod?: unknown;
    scope?: unknown;
    state?: unknown;
    resource?: unknown;
  },
  origin: string,
): { ok: true; params: AuthRequestParams } | { ok: false; error: string; message: string } {
  if (raw.responseType !== undefined && raw.responseType !== 'code') {
    return {
      ok: false,
      error: 'unsupported_response_type',
      message: 'Only response_type=code is supported.',
    };
  }

  const clientId = typeof raw.clientId === 'string' ? raw.clientId.trim() : '';
  if (!clientId) {
    return { ok: false, error: 'invalid_request', message: 'client_id is required.' };
  }

  const redirectUri = typeof raw.redirectUri === 'string' ? raw.redirectUri.trim() : '';
  if (!redirectUri) {
    return { ok: false, error: 'invalid_request', message: 'redirect_uri is required.' };
  }

  const codeChallenge = typeof raw.codeChallenge === 'string' ? raw.codeChallenge.trim() : '';
  if (!PKCE_CHALLENGE_RE.test(codeChallenge)) {
    return {
      ok: false,
      error: 'invalid_request',
      message: 'Valid PKCE code_challenge is required.',
    };
  }

  if (raw.codeChallengeMethod !== 'S256') {
    return {
      ok: false,
      error: 'invalid_request',
      message: 'PKCE code_challenge_method=S256 is required.',
    };
  }

  const resourceNorm = normalizeResourceParam(raw.resource, origin);
  if (!resourceNorm.ok) {
    return {
      ok: false,
      error: 'invalid_target',
      message: 'The requested resource does not match this MCP server.',
    };
  }

  const state = typeof raw.state === 'string' && raw.state.length > 0 ? raw.state : undefined;

  return {
    ok: true,
    params: {
      clientId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod: 'S256',
      scope: 'mcp:read',
      state,
      resource: resourceNorm.resource,
    },
  };
}

export function handleProtectedResourceMetadata(request: Request): Response {
  if (request.method === 'OPTIONS') return oauthOptionsResponse();
  if (request.method !== 'GET') {
    return oauthError('method_not_allowed', 'GET required.', 405, { Allow: 'GET, OPTIONS' });
  }

  const origin = new URL(request.url).origin;
  return oauthJsonResponse({
    resource: canonicalMcpResource(origin),
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: ['mcp:read'],
    resource_name: 'Zwift Victims MCP',
  });
}

export function handleAuthorizationServerMetadata(request: Request): Response {
  if (request.method === 'OPTIONS') return oauthOptionsResponse();
  if (request.method !== 'GET') {
    return oauthError('method_not_allowed', 'GET required.', 405, { Allow: 'GET, OPTIONS' });
  }

  const origin = new URL(request.url).origin;
  return oauthJsonResponse({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['mcp:read'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });
}

export async function handleOAuthRegister(request: Request, env: McpEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return oauthOptionsResponse();
  if (request.method !== 'POST') {
    return oauthError('method_not_allowed', 'POST required.', 405, { Allow: 'POST, OPTIONS' });
  }

  const rl = checkRateLimit(request, RATE_LIMITS.oauthRegister);
  if (!rl.allowed) {
    return oauthError(
      'temporarily_unavailable',
      'Too many client registration requests. Please try again shortly.',
      429,
      { 'Retry-After': String(rl.retryAfterSec) },
    );
  }

  const kv = env.MCP_TOKENS;
  if (!kv) {
    return oauthError('temporarily_unavailable', KV_SETUP_NOTE, 503);
  }

  const rawText = await request.text().catch(() => '');
  if (rawText.length > MAX_REGISTER_BODY_BYTES) {
    return oauthError('invalid_client_metadata', 'Registration payload too large.', 413);
  }

  let body: {
    client_name?: unknown;
    redirect_uris?: unknown;
    token_endpoint_auth_method?: unknown;
    grant_types?: unknown;
    response_types?: unknown;
  };
  try {
    body = JSON.parse(rawText);
  } catch {
    return oauthError('invalid_client_metadata', 'Invalid JSON body.');
  }

  if (!body || typeof body !== 'object') {
    return oauthError('invalid_client_metadata', 'JSON object required.');
  }

  if (
    !Array.isArray(body.redirect_uris) ||
    body.redirect_uris.length === 0 ||
    body.redirect_uris.length > 10
  ) {
    return oauthError(
      'invalid_redirect_uri',
      'redirect_uris must be an array of 1 to 10 valid redirect URIs.',
    );
  }

  const validatedUris: string[] = [];
  for (const rawUri of body.redirect_uris) {
    const validated = validateOAuthRedirectUri(rawUri);
    if (!validated) {
      return oauthError(
        'invalid_redirect_uri',
        'Each redirect_uri must use HTTPS (non-private host) or loopback HTTP (localhost/127.0.0.1/[::1]) without fragments.',
      );
    }
    if (!validatedUris.includes(validated)) validatedUris.push(validated);
  }

  const authMethod =
    body.token_endpoint_auth_method === undefined ? 'none' : body.token_endpoint_auth_method;
  if (
    authMethod !== 'none' &&
    authMethod !== 'client_secret_post' &&
    authMethod !== 'client_secret_basic'
  ) {
    return oauthError(
      'invalid_client_metadata',
      'token_endpoint_auth_method must be "none", "client_secret_post", or "client_secret_basic".',
    );
  }

  if (body.grant_types !== undefined) {
    if (!Array.isArray(body.grant_types) || !body.grant_types.includes('authorization_code')) {
      return oauthError(
        'invalid_client_metadata',
        'grant_types must include "authorization_code".',
      );
    }
  }

  if (body.response_types !== undefined) {
    if (!Array.isArray(body.response_types) || !body.response_types.includes('code')) {
      return oauthError('invalid_client_metadata', 'response_types must include "code".');
    }
  }

  const clientId = `zv_cid_${randomBase64Url(16)}`;
  const clientName = sanitizeClientName(body.client_name);
  const nowSec = Math.floor(Date.now() / 1000);

  let clientSecret: string | undefined;
  let clientSecretHash: string | undefined;
  if (authMethod !== 'none') {
    clientSecret = randomBase64Url(32);
    clientSecretHash = await sha256Hex(`zv-oauth-cs-v1:${clientSecret}`);
  }

  const record: StoredOAuthClient = {
    version: 1,
    clientId,
    clientName,
    redirectUris: validatedUris,
    tokenEndpointAuthMethod: authMethod,
    ...(clientSecretHash ? { clientSecretHash } : {}),
    createdAt: new Date(nowSec * 1000).toISOString(),
  };

  await kv.put(clientKvKey(clientId), JSON.stringify(record), {
    expirationTtl: OAUTH_CLIENT_TTL_SEC,
  });
  console.log('[oauth] register', { status: 201, authMethod, redirectCount: validatedUris.length });

  return oauthJsonResponse(
    {
      client_id: clientId,
      client_id_issued_at: nowSec,
      client_name: clientName,
      redirect_uris: validatedUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: authMethod,
      scope: 'mcp:read',
      ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
    },
    201,
  );
}

export async function handleOAuthClientInfoApi(request: Request, env: McpEnv): Promise<Response> {
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'method_not_allowed' }, 405);
  }

  const rl = checkRateLimit(request, RATE_LIMITS.oauthClientInfo);
  if (!rl.allowed) {
    return jsonResponse(
      { error: 'too_many_requests', message: 'Too many client lookup requests. Try again shortly.' },
      429,
      { 'Retry-After': String(rl.retryAfterSec) },
    );
  }

  if (!isMcpStorageConfigured(env)) {
    return jsonResponse(
      {
        configured: false,
        error: 'mcp_kv_not_configured',
        message: KV_SETUP_NOTE,
      },
      503,
    );
  }

  const url = new URL(request.url);
  const q = url.searchParams;
  const parsed = extractAuthRequestParams(
    {
      responseType: q.get('response_type') ?? undefined,
      clientId: q.get('client_id') ?? undefined,
      redirectUri: q.get('redirect_uri') ?? undefined,
      codeChallenge: q.get('code_challenge') ?? undefined,
      codeChallengeMethod: q.get('code_challenge_method') ?? undefined,
      scope: q.get('scope') ?? undefined,
      state: q.get('state') ?? undefined,
      resource: q.get('resource') ?? undefined,
    },
    url.origin,
  );

  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error, message: parsed.message }, 400);
  }

  const client = await resolveOAuthClient(env, parsed.params.clientId);
  if (!client) {
    return jsonResponse(
      {
        error: 'invalid_client',
        message: 'Unknown or invalid OAuth client_id.',
      },
      400,
    );
  }

  if (!client.redirectUris.includes(parsed.params.redirectUri)) {
    return jsonResponse(
      {
        error: 'invalid_redirect_uri',
        message: 'The redirect_uri is not registered for this OAuth client.',
      },
      400,
    );
  }

  return jsonResponse({
    configured: true,
    clientId: client.clientId,
    clientName: client.clientName,
    redirectUri: parsed.params.redirectUri,
    redirectOrigin: new URL(parsed.params.redirectUri).origin,
    scope: parsed.params.scope,
    resource: parsed.params.resource,
    state: parsed.params.state,
  });
}

export async function handleOAuthApproveApi(request: Request, env: McpEnv): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, 405);
  }

  const kv = env.MCP_TOKENS;
  if (!kv) {
    return jsonResponse({ error: 'mcp_kv_not_configured', message: KV_SETUP_NOTE }, 503);
  }

  const zwiftToken = extractBearerToken(request);
  if (!zwiftToken) {
    return jsonResponse({ error: 'unauthorized', message: 'Zwift Bearer token required.' }, 401);
  }

  const me = await fetchZwiftMeProfile(zwiftToken);
  if (!me.ok || !me.profile || typeof me.profile.id !== 'number') {
    if (me.status === 401 || me.status === 403) {
      return jsonResponse({ error: 'unauthorized', message: 'Invalid or expired Zwift session.' }, 401);
    }
    return jsonResponse(
      { error: 'auth_verification_unavailable', message: 'Unable to verify Zwift session.' },
      503,
    );
  }

  const body = (await request.json().catch(() => null)) as {
    refreshToken?: unknown;
    expiresAt?: unknown;
    clientId?: unknown;
    redirectUri?: unknown;
    codeChallenge?: unknown;
    codeChallengeMethod?: unknown;
    scope?: unknown;
    state?: unknown;
    resource?: unknown;
  } | null;

  if (!body || typeof body !== 'object') {
    return jsonResponse({ error: 'invalid_request', message: 'JSON body required.' }, 400);
  }

  const origin = new URL(request.url).origin;
  const parsed = extractAuthRequestParams(
    {
      responseType: 'code',
      clientId: body.clientId,
      redirectUri: body.redirectUri,
      codeChallenge: body.codeChallenge,
      codeChallengeMethod: body.codeChallengeMethod,
      scope: body.scope,
      state: body.state,
      resource: body.resource,
    },
    origin,
  );

  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error, message: parsed.message }, 400);
  }

  const client = await resolveOAuthClient(env, parsed.params.clientId);
  if (!client || !client.redirectUris.includes(parsed.params.redirectUri)) {
    return jsonResponse(
      { error: 'invalid_client', message: 'Unknown client_id or unregistered redirect_uri.' },
      400,
    );
  }

  const riderId = me.profile.id;
  const riderName =
    [me.profile.firstName, me.profile.lastName].filter(Boolean).join(' ').trim() ||
    `Rider ${riderId}`;

  const zwiftRefreshToken =
    typeof body.refreshToken === 'string' && body.refreshToken.trim()
      ? body.refreshToken.trim()
      : undefined;
  const zwiftExpiresAt =
    typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt)
      ? body.expiresAt
      : undefined;

  const codeId = randomBase64Url(16);
  const codeSecret = randomBase64Url(32);
  const keyCheck = await sha256Hex(`zv-oauth-code-chk-v1:${codeSecret}`);
  const aesKey = await deriveAesKey(codeSecret, env.MCP_TOKEN_PEPPER);

  const bundle: EncryptedZwiftBundle = {
    zwiftAccessToken: zwiftToken,
    zwiftRefreshToken,
    zwiftExpiresAt,
  };
  const { iv, ciphertext } = await encryptJson(aesKey, codeAad(codeId, riderId), bundle);

  const storedCode: StoredOAuthCode = {
    version: 1,
    codeId,
    clientId: client.clientId,
    redirectUri: parsed.params.redirectUri,
    codeChallenge: parsed.params.codeChallenge,
    codeChallengeMethod: 'S256',
    resource: parsed.params.resource,
    scope: parsed.params.scope,
    riderId,
    riderName,
    expiresAt: new Date(Date.now() + OAUTH_CODE_TTL_SEC * 1000).toISOString(),
    keyCheck,
    iv,
    ciphertext,
  };

  await kv.put(codeKvKey(codeId), JSON.stringify(storedCode), {
    expirationTtl: OAUTH_CODE_TTL_SEC,
  });
  console.log('[oauth] approve', { status: 200, isCimd: client.isCimd });

  const redirectUrl = new URL(parsed.params.redirectUri);
  redirectUrl.searchParams.set('code', `zv_code_${codeId}.${codeSecret}`);
  redirectUrl.searchParams.set('iss', origin);
  if (parsed.params.state) {
    redirectUrl.searchParams.set('state', parsed.params.state);
  }

  return jsonResponse({ redirectTo: redirectUrl.toString() });
}

function parseBasicAuthHeader(
  header: string | null,
): { ok: true; clientId: string; clientSecret: string } | { ok: false } | null {
  if (!header) return null;
  const match = header.trim().match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!match) return { ok: false };
  try {
    const decoded = atob(match[1]);
    const colonIdx = decoded.indexOf(':');
    if (colonIdx <= 0) return { ok: false };
    const rawUser = decoded.slice(0, colonIdx);
    const rawPass = decoded.slice(colonIdx + 1);
    let clientId: string;
    let clientSecret: string;
    try {
      clientId = decodeURIComponent(rawUser);
      clientSecret = decodeURIComponent(rawPass);
    } catch {
      clientId = rawUser;
      clientSecret = rawPass;
    }
    if (!clientId) return { ok: false };
    return { ok: true, clientId, clientSecret };
  } catch {
    return { ok: false };
  }
}

type ParsedTokenBody =
  | { ok: true; params: Record<string, unknown> }
  | { ok: false; tooLarge: boolean };

async function parseTokenRequestParams(request: Request): Promise<ParsedTokenBody> {
  const contentType = (request.headers.get('Content-Type') ?? '').toLowerCase();
  const text = await request.text().catch(() => '');
  if (text.length > MAX_TOKEN_BODY_BYTES) return { ok: false, tooLarge: true };
  if (!text) return { ok: true, params: {} };
  if (contentType.includes('application/json')) {
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? { ok: true, params: parsed as Record<string, unknown> }
        : { ok: false, tooLarge: false };
    } catch {
      return { ok: false, tooLarge: false };
    }
  }
  const search = new URLSearchParams(text);
  const out: Record<string, unknown> = {};
  for (const [k, v] of search.entries()) {
    out[k] = v;
  }
  return { ok: true, params: out };
}

export async function handleOAuthToken(request: Request, env: McpEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return oauthOptionsResponse();
  if (request.method !== 'POST') {
    return oauthError('method_not_allowed', 'POST required.', 405, { Allow: 'POST, OPTIONS' });
  }

  const rl = checkRateLimit(request, RATE_LIMITS.oauthToken);
  if (!rl.allowed) {
    return oauthError(
      'temporarily_unavailable',
      'Too many token requests. Please try again shortly.',
      429,
      { 'Retry-After': String(rl.retryAfterSec) },
    );
  }

  const kv = env.MCP_TOKENS;
  if (!kv) {
    return oauthError('temporarily_unavailable', KV_SETUP_NOTE, 503);
  }

  const parsedBody = await parseTokenRequestParams(request);
  if (!parsedBody.ok) {
    if (parsedBody.tooLarge) {
      return oauthError('invalid_request', 'Token request payload too large.', 413);
    }
    return oauthError('invalid_request', 'Malformed token request body.');
  }
  const params = parsedBody.params;

  const basic = parseBasicAuthHeader(request.headers.get('Authorization'));
  if (basic && !basic.ok) {
    return oauthError('invalid_client', 'Malformed Basic authentication header.', 401, {
      'WWW-Authenticate': 'Basic realm="zwift-victims-oauth"',
    });
  }

  const bodyClientId = typeof params.client_id === 'string' ? params.client_id.trim() : '';
  const bodyClientSecret = typeof params.client_secret === 'string' ? params.client_secret : '';

  if (basic && bodyClientId && bodyClientId !== basic.clientId) {
    return oauthError(
      'invalid_request',
      'Conflicting client_id values between Basic header and body.',
      400,
    );
  }
  if (basic && bodyClientSecret) {
    return oauthError(
      'invalid_request',
      'Client must not use more than one authentication method.',
      400,
    );
  }

  const clientId = basic ? basic.clientId : bodyClientId;
  const clientSecret = basic ? basic.clientSecret : bodyClientSecret;
  if (!clientId) {
    return oauthError('invalid_client', 'client_id is required.', 401);
  }

  const client = await resolveOAuthClient(env, clientId);
  if (!client) {
    return oauthError('invalid_client', 'Unknown or invalid OAuth client.', 401);
  }

  if (client.clientSecretHash) {
    if (
      (client.tokenEndpointAuthMethod === 'client_secret_basic' && !basic) ||
      (client.tokenEndpointAuthMethod === 'client_secret_post' && Boolean(basic))
    ) {
      return oauthError(
        'invalid_client',
        `Client is configured for ${client.tokenEndpointAuthMethod}.`,
        401,
      );
    }
    if (!clientSecret) {
      return oauthError('invalid_client', 'client_secret is required.', 401);
    }
    const providedHash = await sha256Hex(`zv-oauth-cs-v1:${clientSecret}`);
    if (!timingSafeEqualHex(client.clientSecretHash, providedHash)) {
      return oauthError('invalid_client', 'Invalid client_secret.', 401);
    }
  }

  const origin = new URL(request.url).origin;
  const grantType = typeof params.grant_type === 'string' ? params.grant_type : '';

  if (grantType === 'authorization_code') {
    const rawCode = typeof params.code === 'string' ? params.code.trim() : '';
    const codeMatch = rawCode.match(CODE_VALUE_RE);
    if (!codeMatch) {
      return oauthError('invalid_grant', 'Authorization code is invalid.');
    }
    const [, codeId, codeSecret] = codeMatch;

    const rawStored = await kv.get(codeKvKey(codeId), 'text');
    // Consume immediately to guarantee strict single-use even if checks fail.
    await kv.delete(codeKvKey(codeId));

    if (!rawStored) {
      return oauthError('invalid_grant', 'Authorization code is expired or already used.');
    }

    let codeRecord: StoredOAuthCode;
    try {
      codeRecord = JSON.parse(rawStored) as StoredOAuthCode;
    } catch {
      return oauthError('invalid_grant', 'Corrupt authorization code.');
    }

    if (Date.parse(codeRecord.expiresAt) <= Date.now()) {
      return oauthError('invalid_grant', 'Authorization code has expired.');
    }

    const expectedCheck = await sha256Hex(`zv-oauth-code-chk-v1:${codeSecret}`);
    if (!timingSafeEqualHex(codeRecord.keyCheck, expectedCheck)) {
      return oauthError('invalid_grant', 'Authorization code verification failed.');
    }

    if (codeRecord.clientId !== client.clientId) {
      return oauthError('invalid_grant', 'Authorization code was issued to another client.');
    }

    const redirectUri = typeof params.redirect_uri === 'string' ? params.redirect_uri.trim() : '';
    if (redirectUri !== codeRecord.redirectUri) {
      return oauthError('invalid_grant', 'redirect_uri does not match authorization request.');
    }

    if (params.resource !== undefined && params.resource !== null && params.resource !== '') {
      const resNorm = normalizeResourceParam(params.resource, origin);
      if (!resNorm.ok || resNorm.resource !== codeRecord.resource) {
        return oauthError('invalid_target', 'resource parameter does not match authorization grant.');
      }
    }

    const codeVerifier = typeof params.code_verifier === 'string' ? params.code_verifier.trim() : '';
    if (!PKCE_VERIFIER_RE.test(codeVerifier)) {
      return oauthError('invalid_grant', 'Valid PKCE code_verifier is required.');
    }

    const verifierDigest = await sha256Buffer(codeVerifier);
    const computedChallenge = toBase64Url(new Uint8Array(verifierDigest));
    if (!timingSafeEqualHex(computedChallenge, codeRecord.codeChallenge)) {
      return oauthError('invalid_grant', 'PKCE code_verifier check failed.');
    }

    const codeAesKey = await deriveAesKey(codeSecret, env.MCP_TOKEN_PEPPER);
    const zwiftBundle = await decryptJson<EncryptedZwiftBundle>(
      codeAesKey,
      codeAad(codeRecord.codeId, codeRecord.riderId),
      codeRecord.iv,
      codeRecord.ciphertext,
    );
    if (!zwiftBundle || typeof zwiftBundle.zwiftAccessToken !== 'string') {
      return oauthError('invalid_grant', 'Unable to decrypt authorization grant.');
    }

    const minted = await mintOAuthMcpTokenPair(env, {
      riderId: codeRecord.riderId,
      riderName: codeRecord.riderName,
      zwiftAccessToken: zwiftBundle.zwiftAccessToken,
      zwiftRefreshToken: zwiftBundle.zwiftRefreshToken,
      zwiftExpiresAt: zwiftBundle.zwiftExpiresAt,
      clientId: client.clientId,
      clientName: client.clientName,
      resource: codeRecord.resource,
    });

    if (!minted.ok) {
      console.log('[oauth] token', {
        status: minted.status,
        grantType,
        isCimd: client.isCimd,
        authMethod: client.tokenEndpointAuthMethod,
        error: minted.error,
      });
      return oauthError(
        minted.error === 'token_limit_reached' ? 'access_denied' : minted.error,
        minted.message,
        minted.status,
      );
    }

    console.log('[oauth] token', {
      status: 200,
      grantType,
      isCimd: client.isCimd,
      authMethod: client.tokenEndpointAuthMethod,
    });
    return oauthJsonResponse({
      access_token: minted.accessToken,
      token_type: 'Bearer',
      expires_in: minted.expiresIn,
      refresh_token: minted.refreshToken,
      scope: minted.scope,
    });
  }

  if (grantType === 'refresh_token') {
    const refreshToken = typeof params.refresh_token === 'string' ? params.refresh_token.trim() : '';
    if (!refreshToken) {
      return oauthError('invalid_request', 'refresh_token is required.');
    }

    const rotated = await rotateOAuthMcpTokenPair(env, {
      refreshToken,
      clientId: client.clientId,
      resource: params.resource,
      origin,
    });

    if (!rotated.ok) {
      console.log('[oauth] token', {
        status: 400,
        grantType,
        isCimd: client.isCimd,
        authMethod: client.tokenEndpointAuthMethod,
        error: rotated.error,
      });
      return oauthError(rotated.error, rotated.message, 400);
    }

    console.log('[oauth] token', {
      status: 200,
      grantType,
      isCimd: client.isCimd,
      authMethod: client.tokenEndpointAuthMethod,
    });
    return oauthJsonResponse({
      access_token: rotated.accessToken,
      token_type: 'Bearer',
      expires_in: rotated.expiresIn,
      refresh_token: rotated.refreshToken,
      scope: rotated.scope,
    });
  }

  return oauthError(
    'unsupported_grant_type',
    'Supported grant_types: authorization_code, refresh_token.',
  );
}

export async function handleOAuthRevoke(request: Request, env: McpEnv): Promise<Response> {
  if (request.method === 'OPTIONS') return oauthOptionsResponse();
  if (request.method !== 'POST') {
    return oauthError('method_not_allowed', 'POST required.', 405, { Allow: 'POST, OPTIONS' });
  }

  const rl = checkRateLimit(request, RATE_LIMITS.oauthToken);
  if (!rl.allowed) {
    return oauthError(
      'temporarily_unavailable',
      'Too many revocation requests. Please try again shortly.',
      429,
      { 'Retry-After': String(rl.retryAfterSec) },
    );
  }

  const parsedBody = await parseTokenRequestParams(request);
  if (!parsedBody.ok && parsedBody.tooLarge) {
    return oauthError('invalid_request', 'Revocation request payload too large.', 413);
  }
  const params = parsedBody.ok ? parsedBody.params : null;
  const hasToken = Boolean(params && typeof params.token === 'string' && params.token.trim());
  if (hasToken) {
    await revokeMcpTokenByValue(env, params!.token as string);
  }
  console.log('[oauth] revoke', { status: 200, hasToken });
  return oauthJsonResponse({});
}
