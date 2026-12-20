# Zwift Ecosystem API Reference & Service Catalog

Because Zwift does not offer an open public developer portal for hobbyist web apps, community applications rely on four distinct data sources.

This document serves as our **central reference guide** so that whenever we pick up a new ticket or feature, we immediately know **which service has the data**, **how it authenticates**, **which endpoints & Cloudflare Worker relay routes already exist**, **every attribute those payloads expose**, and **where upstream community documentation lives**.

---

## Quick Decision Matrix: Which Service Should a Ticket Use?

| Feature / Use Case | Primary Service | Secondary Service | Why? |
| :--- | :--- | :--- | :--- |
| **User Login & Token Refresh** | **1. Zwift Core OAuth** | — | Returns standard OIDC JWT (`access_token` + `refresh_token`) used across Zwift services. |
| **User Profile, Avatar, Weight, Height, FTP, Following/Friends List** | **1. Zwift Core API** | **3. ZwiftRacing.app** | Real-time official profile and social graph (`followers` / `followees`); ZwiftRacing adds vELO, CP/AWC, Compound Score, and phenotype. |
| **Power Curve & Personal Bests (5s – 60m), zFTP, zMAP, VO2max** | **1. Zwift Core API** | **2. ZwiftPower API** | Zwift Core `/api/power-curve/power-profile` supplies personal all-time (`cpBestEfforts`) & rolling 90-day (`relevantCpEfforts`) bests across all rides plus `zftp`, `zmap`, and `vo2max`; ZwiftPower supplies all-time race-only splits (`5s`–`20m`) + sustained full-race averages up to `60m`. |
| **Consolidated Ride History List (At-a-Glance)** | **2. ZwiftPower API** + **1. Zwift Core API** | **3. ZwiftRacing.app** | ZwiftPower provides multi-year race/TT/group-ride/workout events with clean race power & HR splits; Zwift Core `/api/profiles/{riderId}/activities` adds free rides, solo workouts, runs, and 64-bit `id_str` links; ZwiftRacing `/riders/{riderId}/races` enriches up to **365 days / 500 races** with true placings, course metadata, and vELO. |
| **Official Unfiltered Event Results & >90-Day Fallback** | **1. Zwift Core API** | **2. ZwiftPower** | Zwift Core `/api/race-results/entries` has EVERY finisher regardless of event age or ZwiftPower opt-in + equipped bike/wheel IDs. |
| **Filtered Race Results, DQs, ZP Categories, 15s/1m/5m/20m W/kg Splits** | **2. ZwiftPower API** | **1. Zwift Core API** | ZwiftPower applies category enforcement/DQ tags (`UPG`, `WKG`, `HR`) and pre-calculates critical power intervals per race. |
| **Equipment Used in a Race (Bike Frame & Wheels)** | **1. Zwift Core API** | **4. Static Game Data** | Zwift Core subgroup results & activity payloads include numeric `frameId` and `wheelId`; Static Game Data maps those IDs to actual bike/wheel names & aero/weight stats. |
| **Activity Telemetry (Second-by-Second Power, HR, Cadence, Altitude, `.fit` file)** | **1. Zwift Core API** | — | Provides S3 bucket/key (`fitFileBucket` / `fitFileKey`) to raw `.fit` files and full activity snapshots. |
| **Rider Skill Rating (vELO), Phenotype (Sprinter/Climber), Race Difficulty** | **3. ZwiftRacing.app** | — | Best source for compound rider ratings (`vELO`), phenotype classification, Strength of Field (`eventRating`), and expected finishing rank. |
| **Upcoming Zwift Event Calendar (Search, Filters, Signups)** | **2. ZwiftPower API** | **3. ZwiftRacing.app** + **1. Zwift Core API** | ZwiftPower `0_zwift_event_list_{1\|3\|7}.json` covers 1/3/7 days across all event types with live pen signup counts (`/events` preloads `7` days by default); ZwiftRacing `/events` adds live route names, exact elevation, subTypes, and GPX terrain factors; Zwift Core `/api/event-feed` (`from`, `to`, `limit <= 50`, `cursor`) loads dates beyond 7 days on demand when saved in the calendar, `/api/public/events/upcoming` provides a fallback, and `/api/public/events/{eventId}` populates per-pen ranges & full descriptions on demand. |
| **Upcoming Rider Signups (Victims / Friends)** | **2. ZwiftPower API** | **3. ZwiftRacing.app** | `/cache3/profile/{riderId}_signups.json` lists upcoming registered events per ZwiftPower-opted-in rider, and `/cache3/results/{eventId}_signups.json` resolves exact category pen (`label` 1–5) and entrant rosters; ZwiftRacing `/riders/{riderId}/races` (`signups[]` with `penId`/`penName`) serves as an automatic fallback when ZwiftPower is unavailable. |

---

## Implemented Worker Relay Routes (`worker/index.ts`) & Client Helpers (`src/api/*`)

All browser calls hit same-origin `/api/*` endpoints exposed by [worker/index.ts](../worker/index.ts), which enforces path/query allowlists, same-origin request checks (`Origin` / `Sec-Fetch-Site` on all routes except `/api/health`), Zwift Bearer token verification (on `/api/zwift/*`, `/api/zwiftpower/*`, and `/api/zwiftracing/*`), and auth/cookie forwarding.

| Worker Route | Query Params Allowed | Upstream Target | Client Helper (`src/api/*`) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `GET /api/health` | — | Local Worker | — | Health check JSON (`{ status, service, timestamp }`). Public (no Bearer token required). |
| `POST /api/zwift/auth/token` | — | `secure.zwift.com/.../token` | `login`, `refresh` (`zwiftCore.ts`) | Same-origin enforced. Relays `password` and `refresh_token` grants using `client_id: Zwift_Mobile_Link`. On `password` login, also runs best-effort ZwiftPower SSO, sets an `HttpOnly` `zv_zp_session` cookie scoped to `/api/zwiftpower`, and emits a non-sensitive `X-ZP-SSO-Status` diagnostic header. |
| `POST /api/zwift/auth/logout` | — | Local Worker | `logout` (`AuthContext.tsx`) | Same-origin enforced. Clears the `HttpOnly` `zv_zp_session` cookie (`Max-Age=0`). |
| `GET /api/zwift/api/profiles/me` | — | `us-or-rly101.zwift.com` | `fetchMyProfile` (`zwiftCore.ts`) | Requires `Authorization: Bearer <token>`. Falls back to `/api/profiles/{id}` and merges when `competitionMetrics` is null/missing. |
| `GET /api/zwift/api/profiles/{riderId}` | — | `us-or-rly101.zwift.com` | `fetchProfileById` (`zwiftCore.ts`) | Public profile lookup for any rider ID (populates `competitionMetrics`). |
| `GET /api/zwift/api/power-curve/power-profile` | — | `us-or-rly101.zwift.com` | `fetchPowerProfile` (`zwiftCore.ts`) | Authenticated user's Zwift Feed power curve (`cpBestEfforts` all-time, `relevantCpEfforts` rolling 90-day across all Zwift activities, `zftp`, `zmap`, `vo2max`). Also allowlists `/api/power-curve/(best-all-time\|all-time\|best)`. |
| `GET /api/zwift/api/competition-metrics/{riderId}` | — | `us-or-rly101.zwift.com` | *Allowlisted in Worker (no UI helper yet)* | Rider competition / category enforcement metrics lookup. |
| `GET /api/zwift/api/profiles/{riderId}/followees` | — | `us-or-rly101.zwift.com` | *Allowlisted in Worker (no UI helper yet)* | Riders followed by `{riderId}`. |
| `GET /api/zwift/api/profiles/{riderId}/followers` | — | `us-or-rly101.zwift.com` | *Allowlisted in Worker (no UI helper yet)* | Riders following `{riderId}`. |
| `GET /api/zwift/api/profiles/{riderId}/activities` | `start`, `limit` | `us-or-rly101.zwift.com` | `fetchRiderActivities` (`zwiftCore.ts`) | Returns activity feed (`ZwiftActivity[]`). |
| `GET /api/zwift/api/profiles/{riderId}/activities/{activityId}` | — | `us-or-rly101.zwift.com` | `fetchRiderActivityDetail` (`zwiftCore.ts`) | Alternate rider-scoped activity detail path (used as fallback on `ActivityDetailPage`). |
| `GET /api/zwift/api/activities/{activityIdStr}` | `fetchSnapshots`, `fetchEvent` | `us-or-rly101.zwift.com` | `fetchActivityDetail` (`zwiftCore.ts`) | Calls with `?fetchSnapshots=true&fetchEvent=true`; always pass `id_str` (64-bit safe). |
| `GET /api/zwift/activities/{activityIdStr}/fit` | `riderId` (optional) | `us-or-rly101.zwift.com` → Zwift S3 bucket | `fetchActivityFitFile` (`zwiftCore.ts`) | Resolves authoritative `fitFileBucket`/`fitFileKey` server-side (with `/api/profiles/{riderId}/activities/{id}` fallback), downloads `.fit` from allowlisted Zwift S3 hosts without forwarding `Authorization` to S3, and verifies the `.FIT` signature. |
| `GET /api/zwift/activities/{activityIdStr}/fitness-data` | `riderId` (optional) | `us-or-rly101.zwift.com` → `fitnessData.fullDataUrl` | `fetchActivityFitnessData` (`zwiftCore.ts`) | Resolves `fitnessData.fullDataUrl` (or `smallDataUrl`) server-side on allowlisted `zwift.com` / `amazonaws.com` / `cloudfront.net` hosts (forwarding `Authorization` only to `*.zwift.com`) as a telemetry JSON fallback. |
| `GET /api/zwift/api/race-results/entries` | `event_subgroup_id` | `us-or-rly101.zwift.com` | `fetchRaceResults` (`zwiftCore.ts`) | Unfiltered finisher entries for a category subgroup. |
| `GET /api/zwift/api/public/events/upcoming` | `start`, `limit` | `us-or-rly101.zwift.com` | `fetchUpcomingPublicEvents` (`zwiftCore.ts`) | Upcoming public events fallback (upstream returns HTTP 400 when `limit > 200`; paginated via `start=0,200,400`). |
| `GET /api/zwift/api/public/events/{eventId}` | — | `us-or-rly101.zwift.com` | `fetchPublicEvent` (`zwiftCore.ts`) | Event details and `eventSubgroups` mapping. |
| `GET /api/zwift/api/event-feed` | `from`, `to`, `limit`, `cursor` | `us-or-rly101.zwift.com` | `fetchEventFeedPage` (`zwiftCore.ts`) | Authenticated date-range event feed (`from`/`to` epoch ms, `limit <= 50`, optional `cursor`). Returns `{ data: [{ event }], cursor? }`; used lazily on `/events` when saving a date or range past the 7-day ZwiftPower feed. |
| `GET /api/zwiftpower/cache3/lists/0_zwift_event_list_{1\|3\|7}.json` | — | `zwiftpower.com` | `fetchZwiftPowerEventList` (`zwiftPower.ts`) | Requires verified `Authorization: Bearer <token>`. 1/3/7-day upcoming Zwift event calendar (`km` field is in **meters**; `/events` requests `7` days by default for the interactive calendar date picker). Returns `503 zwiftpower_auth_required` (with `X-ZP-Proxy-Reason`) if CloudFront rejects cookies. |
| `GET /api/zwiftpower/cache3/profile/{riderId}_all.json` | — | `zwiftpower.com` | `fetchZwiftPowerRaces` (`zwiftPower.ts`) | Requires verified `Authorization: Bearer <token>`. Full rider race history; forwards user `zv_zp_session` cookies, refreshes once via `/index.php` on `403`, and returns `503 zwiftpower_auth_required` (with `X-ZP-Proxy-Reason`) if CloudFront rejects auth. |
| `GET /api/zwiftpower/cache3/profile/{riderId}_signups.json` | — | `zwiftpower.com` | `fetchZwiftPowerRiderSignups` (`zwiftPower.ts`) | Requires verified `Authorization: Bearer <token>`. Rider's upcoming signed-up events on ZwiftPower (empty `[]` if not opted in or no signups). |
| `GET /api/zwiftpower/cache3/results/{eventId}_(view\|zwift).json` | — | `zwiftpower.com` | `fetchZwiftPowerEventResults` (`zwiftPower.ts`) | Requires verified `Authorization: Bearer <token>`. Filtered (`_view`) or unfiltered (`_zwift`) event results on ZwiftPower. |
| `GET /api/zwiftpower/cache3/results/{eventId}_signups.json` | — | `zwiftpower.com` | `fetchZwiftPowerEventSignups` (`zwiftPower.ts`) | Requires verified `Authorization: Bearer <token>`. Pre-race registered entrants for `{eventId}` including pen `label` (`1`–`5`) and team. |
| `GET /api/zwiftracing/events` | — | `zwiftracing.app/events` | `fetchZwiftRacingUpcomingEvents` (`zwiftRacing.ts`) | Requires verified `Authorization: Bearer <token>`. Scrapes SSR HTML via [seroval.ts](../worker/seroval.ts) (`extractZwiftRacingUpcomingEvents`) and returns `{ events }`. |
| `GET /api/zwiftracing/riders/{riderId}` | — | `zwiftracing.app/riders/{riderId}` | `fetchZwiftRacingRider` (`zwiftRacing.ts`) | Requires verified `Authorization: Bearer <token>`. Scrapes SSR HTML via [seroval.ts](../worker/seroval.ts) (`self.$R`) and returns `{ rider, overview }`. |
| `GET /api/zwiftracing/riders/{riderId}/races` | — | `zwiftracing.app/riders/{riderId}/races` | `fetchZwiftRacingRiderRaces` (`zwiftRacing.ts`) | Requires verified `Authorization: Bearer <token>`. Scrapes SSR HTML via [seroval.ts](../worker/seroval.ts) (`extractZwiftRacingRiderRaces`) and returns `{ rider, days, results, truncated, signups }` (365 days / up to 500 races + upcoming signups with `penId`/`penName`). |
| `GET /api/zwiftracing/riders/{riderId}/rankings` | — | `zwiftracing.app/riders/{riderId}/rankings` | `fetchZwiftRacingRiderRankings` (`zwiftRacing.ts`) | Requires verified `Authorization: Bearer <token>`. Scrapes SSR HTML via [seroval.ts](../worker/seroval.ts) (`extractZwiftRacingRiderRankings`) and returns `{ rider, rankings }` with 90-day `scoring[]` timeline and `competitions.{gc\|sprint\|climb\|tt}` places & points breakdowns. |
| `GET /api/zwiftracing/reference/ranks` | `jersey` (`gc\|sprint\|climb\|tt`) | `zwiftracing.app/reference/ranks` | `fetchZwiftRacingTierPopulation` (`zwiftRacing.ts`) | Requires verified `Authorization: Bearer <token>`. Scrapes SSR HTML via [seroval.ts](../worker/seroval.ts) (`extractZwiftRacingTierPopulation`) and returns `{ jersey, cutoffsVersion, activeRacers, suppressed, ranks }`. |
| `GET /api/zwiftracing/events/{eventId}` | — | `zwiftracing.app/events/{eventId}` | `fetchZwiftRacingEvent` (`zwiftRacing.ts`) | Requires verified `Authorization: Bearer <token>`. Scrapes SSR HTML via [seroval.ts](../worker/seroval.ts) and returns event metadata, ZRS pen ranges, and per-pen `riders[]` (with Mongoose `$__` internals stripped). |
| `POST /mcp` (plus `OPTIONS`/`DELETE`) | — | Local Worker MCP Handler ([worker/mcp.ts](../worker/mcp.ts)) | — | Stateless Streamable HTTP JSON-RPC 2.0 MCP endpoint. Authenticated via per-user `Authorization: Bearer zv_mcp_<tokenId>.<secret>` (from `/oauth/token` or `/api/mcp/tokens`) stored encrypted in `MCP_TOKENS` KV. Read-only tools only; returns RFC 9728 `WWW-Authenticate` on `401`. |
| `GET /.well-known/oauth-protected-resource` (+ `/mcp` suffix) | — | Local Worker OAuth ([worker/mcpOAuth.ts](../worker/mcpOAuth.ts)) | — | RFC 9728 OAuth 2.0 Protected Resource Metadata pointing to `<origin>` as Authorization Server and `mcp:read` scope. |
| `GET /.well-known/oauth-authorization-server` (+ `/openid-configuration`) | — | Local Worker OAuth ([worker/mcpOAuth.ts](../worker/mcpOAuth.ts)) | — | RFC 8414 Authorization Server Metadata (DCR, CIMD, PKCE `S256`, `iss` param, `authorization_code` + `refresh_token`). |
| `POST /oauth/register` | — | Local Worker KV (`MCP_TOKENS`) | — | RFC 7591 Dynamic Client Registration. Validates `https:` (non-private) or loopback `http:` redirect URIs and stores client metadata in KV for 180 days. |
| `GET /oauth/authorize` | OAuth 2.1 query params | Static SPA (`OAuthAuthorizePage.tsx`) | — | User consent & optional inline Zwift login UI; calls `/api/mcp/oauth/client-info` and `/api/mcp/oauth/approve`. |
| `GET /api/mcp/oauth/client-info` | OAuth 2.1 query params | Local Worker OAuth ([worker/mcpOAuth.ts](../worker/mcpOAuth.ts)) | `OAuthAuthorizePage` | Same-origin validation of `response_type=code`, PKCE `S256`, `resource`, registered/CIMD `client_id`, and exact `redirect_uri`. |
| `POST /api/mcp/oauth/approve` | — | Local Worker KV (`MCP_TOKENS`) | `OAuthAuthorizePage` | Same-origin + verified Zwift Bearer required. Issues a single-use 5-minute split-key authorization code (`zv_code_...`) and returns callback URL with RFC 9207 `iss`. |
| `POST /oauth/token` | — | Local Worker KV (`MCP_TOKENS`) | — | Exchanges PKCE `S256` `authorization_code` for a 24h access token + 90d rotating refresh token (`zv_rt_...`), or rotates `refresh_token` grants. |
| `POST /oauth/revoke` | — | Local Worker KV (`MCP_TOKENS`) | — | RFC 7009 token revocation for both access (`zv_mcp_`) and refresh (`zv_rt_`) tokens. |
| `GET /api/mcp/tokens` | — | Local Worker KV (`MCP_TOKENS`) | `fetchMcpTokens` (`mcpTokens.ts`) | Same-origin + verified Zwift Bearer required. Lists active MCP tokens (manual and OAuth) for the signed-in rider (`configured: false` if `MCP_TOKENS` KV is not yet bound). |
| `POST /api/mcp/tokens` | — | Local Worker KV (`MCP_TOKENS`) | `createMcpToken` (`mcpTokens.ts`) | Same-origin + verified Zwift Bearer required. Mints a manual split-key AES-256-GCM encrypted MCP token (max 10 active/rider, TTL 1–365 days). |
| `DELETE /api/mcp/tokens` | — | Local Worker KV (`MCP_TOKENS`) | `revokeAllMcpTokens` (`mcpTokens.ts`) | Same-origin + verified Zwift Bearer required. Revokes all MCP tokens owned by the signed-in rider. |
| `DELETE /api/mcp/tokens/{tokenId}` | — | Local Worker KV (`MCP_TOKENS`) | `revokeMcpToken` (`mcpTokens.ts`) | Same-origin + verified Zwift Bearer required. Revokes one owned MCP token immediately. |

---

## Remote MCP Server (`/mcp`)

The Worker exposes a stateless, read-only **Model Context Protocol (MCP)** endpoint at `/mcp` using **Streamable HTTP** (`POST` JSON-RPC 2.0, `OPTIONS` CORS preflight, `DELETE` 204, `GET` 405). No Durable Objects or `nodejs_compat` flags are required.

### Authentication & Split-Key KV Encryption (`worker/mcpAuth.ts` & `worker/mcpOAuth.ts`)
- **Opaque Per-User Token Format:** `zv_mcp_<tokenId>.<secret>` (`tokenId`: 16 random bytes base64url; `secret`: 32 random bytes base64url).
- **Zero-Plaintext Server Storage:** The client retains `secret` (never stored in KV). The Worker stores `keyCheck = SHA-256("zv-mcp-chk-v1:" + secret)` and encrypts `{ zwiftAccessToken, zwiftRefreshToken, zwiftExpiresAt }` using **AES-256-GCM** keyed by `SHA-256("zv-mcp-enc-v1:" + secret + optionalPepper)` with `additionalData = "zv-mcp:<tokenId>:<riderId>"`.
- **MCP OAuth 2.1 Flow (`worker/mcpOAuth.ts`):** Supports RFC 9728 discovery (`/.well-known/oauth-protected-resource`), RFC 8414 metadata (`/.well-known/oauth-authorization-server`), RFC 7591 Dynamic Client Registration (`/oauth/register`), Client ID Metadata Documents (CIMD HTTPS URLs, SSRF-checked), mandatory PKCE `S256`, RFC 8707 `resource` audience binding (`https://<origin>/mcp`), and RFC 9207 `iss` parameter. Authorization codes (`zv_code_<id>.<secret>`) expire in 5 minutes (single-use) and encrypt the Zwift bundle in KV under `secret`. Token exchange issues a **24h access token** (`zv_mcp_...`) + **90d rotating refresh token** (`zv_rt_...`, storing AES-256-GCM encrypted `{ accessSecret }`), appearing in **Active Tokens** alongside manual tokens for immediate revocation.
- **Automatic Zwift Refresh:** When an incoming `/mcp` call sees `zwiftExpiresAt` within 2 minutes of expiry (or receives an upstream `401`), the Worker exchanges `zwiftRefreshToken` with `secure.zwift.com` and re-encrypts the updated token bundle in KV with a fresh 12-byte IV.
- **KV Provisioning (`MCP_TOKENS`):** Phase 1 targets a small trusted group using the KV keystore (a planned Phase 2 will add a no-login **Public mode** by Rider ID alongside **Enhanced mode**). `wrangler.jsonc` binds `MCP_TOKENS` in both top-level `kv_namespaces` (production `id` + `wrangler dev` `preview_id`) and `previews.kv_namespaces` (Cloudflare Worker Previews, since Wrangler v4 does not automatically inherit top-level bindings into `previews`). Keep optional `MCP_TOKEN_PEPPER` as a Cloudflare Worker secret (via Dashboard or `npx wrangler secret put MCP_TOKEN_PEPPER`) for server-side key peppering — never commit secrets to `wrangler.jsonc`.

### Connecting Clients (Verified vs. Unverified)
Web connectors that use MCP OAuth 2.1 only need the endpoint URL (`https://<your-worker>/mcp`, with Client ID and Client Secret left blank); header-based clients use `Authorization: Bearer zv_mcp_...`.

| Client | How to connect | Status |
| :--- | :--- | :--- |
| **Gemini web / claude.ai (OAuth 2.1 custom connectors)** | Paste `https://<your-worker>/mcp`, leave **Client ID** and **Client secret** blank (automatic DCR/CIMD + PKCE `S256`), and approve on `/oauth/authorize`. | Supported via OAuth 2.1 |
| **Antigravity CLI / App / IDE** | `agy mcp add --header "Authorization: Bearer <token>" zwift-victims <url>` or `~/.gemini/config/mcp_config.json` with `serverUrl` + `headers` (`httpUrl` is NOT supported; Streamable HTTP only). | Documented (antigravity.google/docs/mcp) |
| **Claude Code** | `claude mcp add --transport http zwift-victims <url> --header "Authorization: Bearer <token>"` | Documented |
| **Claude Desktop (JSON config)** | JSON config is stdio-only, so bridge with `npx -y mcp-remote <url> --header Authorization:${AUTH_HEADER}` (token in `env`). | Documented bridge |
| **Gemini CLI** | Uses `httpUrl` + `headers`; project direction is toward Antigravity CLI, so no snippet is shipped. | Not targeted |

### Read-Only MCP Tools (`worker/mcpTools.ts`)
All 7 tools declare `annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }` and enforce `riderId` ownership on private activity endpoints.

| Tool | Parameters | Defaults & Caps | Data Sources |
| :--- | :--- | :--- | :--- |
| `get_activities` | `type?` (`all`, `race`, `ride`, `group_ride`, `workout`, `free_ride`), `fromDate?`, `toDate?`, `search?`, `limit?`, `offset?` | `limit: 20` (max `50`), scans up to 200 recent Core activities + full ZP history (365-day / 500-race ZR fallback + `warnings` if ZP unavailable) | Zwift Core + ZwiftPower + ZwiftRacing `/riders/{id}/races` (`mergeActivities`) |
| `get_activity_detail` | `activityId` (required numeric string) | Ownership verified against `session.riderId` | Zwift Core `/api/activities/{id}` + ZP/ZR match |
| `get_activity_stream` | `activityId` (required), `resample?`, `fields?`, `startSec?`, `endSec?`, `maxRows?`, `format?` (`csv` \| `json`) | `resample: 5`s (`1–60`), `maxRows: 720` (hard cap `2000`), `12 MB` FIT cap | Worker FIT decode (`@garmin/fitsdk`) with `fitnessData` JSON fallback (`telemetryCore.ts`) |
| `get_power_curve` | `range?` (`all`, `all_time`, `90d`, `race_best`) | `range: "all"` | Zwift Core `/api/power-curve/power-profile` + ZP + ZR (`buildPowerBests`) |
| `get_race_results` | `eventId` (required), `category?`, `limit?`, `offset?` | Auto-selects user's pen; `limit: 50` (max `100`); includes canonical `weightKg`/`weightSource` and leader-relative `gapSec` | Zwift Core `/api/race-results/entries` + `/api/public/events/{id}` + ZR + ZP (`mergePenStandings`) |
| `get_rankings` | `jersey?` (`all`, `gc`, `sprint`, `climb`, `tt`), `includeBreakdown?` | `jersey: "all"`, top 10 counted races per jersey when breakdown requested | ZwiftRacing.app `/riders/{id}/rankings` SSR (`extractZwiftRacingRiderRankings`) |
| `get_intervals` | `activityId` (required), `mode?` (`auto`, `laps`, `efforts`), `minEffortSec?` | `mode: "auto"`, `minEffortSec: 30`, top 30 detected intervals | FIT `lapMesgs` + 10s rolling power effort detection (`telemetryCore.ts`) |

### Cloudflare Worker Limits & Stream Guardrails
- **Security Headers (`worker/security.ts`):** Every response (API, OAuth, MCP, and static SPA assets) sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Permissions-Policy`, `Referrer-Policy` (`no-referrer` on API/OAuth/MCP and `/oauth/authorize`, `strict-origin-when-cross-origin` on SPA pages), `Content-Security-Policy` (`default-src 'none'; frame-ancestors 'none'` on API/protocol paths; strict `'self'` script policy with `frame-ancestors 'none'` on SPA routes), and `Strict-Transport-Security` over HTTPS.
- **Rate Limiting & Payload Caps:** Unauthenticated endpoints enforce per-isolate sliding-window IP rate limits keyed by `CF-Connecting-IP` (`POST /oauth/register` 10/10m, `GET /api/mcp/oauth/client-info` 30/5m, `POST /oauth/token` & `/oauth/revoke` 60/5m, `POST /api/zwift/auth/token` 20/5m; complements global Cloudflare WAF Rate Limiting rules). Request bodies are capped at `8 KB` (`/oauth/register`), `16 KB` (`/oauth/token`, `/oauth/revoke`), and `256 KB` (`/mcp`), while upstream ZwiftRacing HTML responses are capped at `6 MB` with a `12s` timeout and `64`-level seroval recursion depth guard.
- **FIT Binary Size Cap:** `12 MB` (`MAX_FIT_BYTES`) before decoding to stay comfortably within Worker memory and CPU limits.
- **CPU Budget Considerations:** Resampling defaults to **5s** (`resample: 5`) and **720 rows** (`maxRows: 720`, max `2000`, `startSec`/`endSec` window pagination) so payloads stay compact inside LLM context windows. Decoding large multi-hour FIT binaries (`@garmin/fitsdk`) runs comfortably inside the Cloudflare Workers Paid plan CPU limit (30s default), whereas long >1h FIT files may exceed the 10ms Free plan CPU limit (falling back gracefully to `fitnessData` when FIT is unavailable).

---

## 1. Zwift Core / Mobile API (`secure.zwift.com` & `us-or-rly101.zwift.com`)

The official backend used by the **Zwift Game Client** and **Zwift Companion App**. It supports JSON (`Accept: application/json`) as well as Protocol Buffers (`Accept: application/x-protobuf-lite`). Always pass `Accept: application/json` in our web app unless decoding live world positions, and always prefer string IDs (`id_str`) over 64-bit numeric `id` fields because JS numbers lose precision past `2^53 - 1`.

### Authentication Flow
- **Endpoint:** `POST https://secure.zwift.com/auth/realms/zwift/protocol/openid-connect/token`
- **Headers:** `Content-Type: application/x-www-form-urlencoded`
- **Body Parameters (Login):**
  - `client_id`: `Zwift_Mobile_Link`
  - `grant_type`: `password`
  - `username`: `<user_email>`
  - `password`: `<user_password>`
- **Body Parameters (Refresh Token):**
  - `client_id`: `Zwift_Mobile_Link`
  - `grant_type`: `refresh_token`
  - `refresh_token`: `<refresh_token>`
- **Response:** `{ access_token, refresh_token, expires_in, token_type: "bearer" }`
- **Usage on Subsequent Requests:**
  - Base URL: `https://us-or-rly101.zwift.com`
  - Header: `Authorization: Bearer <access_token>`
  - Header: `Accept: application/json`

### Key Endpoints (`https://us-or-rly101.zwift.com`) & Attribute Notes
| Endpoint | Method | Key Attributes Returned & Caveats |
| :--- | :--- | :--- |
| `/api/profiles/me` | `GET` | `id`, `publicId`, `firstName`, `lastName`, `male`, `imageSrc`, `imageSrcLarge`, `countryAlpha3`, `countryCode`, `useMetric`, `weight` (grams), `height` (mm), `ftp`, `achievementLevel` (`level * 100 + progressPct`), `totalExperiencePoints`, `targetExperiencePoints` (often `0` or equal to `totalExperiencePoints`; resolved via Zwift's cycling level XP curve when `<= totalExperiencePoints`), `totalGold` (Drops), `totalDistance` (meters), `totalDistanceClimbed` (meters), `socialFacts`, `privacy`, `privateAttributes`. **Caveat:** `competitionMetrics` (`racingScore`, `category`, `categoryWomen`) is returned as `null` here; `fetchMyProfile` fetches `/api/profiles/{me.id}` and merges `competitionMetrics` when missing. |
| `/api/profiles/{riderId}` | `GET` | Public profile for any rider ID (same public fields as `/me`, excluding `privateAttributes` and account-private stats, while populating `competitionMetrics`: `racingScore`, `category`, `categoryWomen`). |
| `/api/power-curve/power-profile` | `GET` | Authenticated user's personal power duration curve used by `zwift.com/feed` (`zftp`, `zmap`, `vo2max`, `validPowerProfile`, `cpBestEfforts` all-time, `relevantCpEfforts` rolling 90-day across all Zwift activities with watts, W/kg, and ISO 8601 UTC dates across 5s–40m). |
| `/api/competition-metrics/{riderId}` | `GET` | Competition & category enforcement metrics for `{riderId}` (`zftp`, `zmap`, racing score/category). |
| `/api/profiles/{riderId}/followees` | `GET` | List of riders that `{riderId}` follows (useful for auto-populating friends lists). |
| `/api/profiles/{riderId}/followers` | `GET` | List of riders following `{riderId}`. |
| `/api/profiles/{riderId}/activities?start=0&limit=20` | `GET` | `id_str`, `id`, `profileId`, `worldId`, `name`, `description`, `sport`, `startDate`, `endDate`, `duration`, `movingTimeInMs`, `distanceInMeters`, `totalElevation`, `avgWatts`, `calories`, `primaryImageUrl`, `fitFileBucket`, `fitFileKey`, `activityRideOnCount`, `activityCommentCount`, `privacy`, `utcOffsetMinutes`, nested `profile` snapshot. **Caveat:** `avgWatts` covers the entire recorded activity (including warm-up/cooldown) rather than race-only effort, and no race placing or category is returned here. |
| `/api/activities/{id_str}?fetchSnapshots=true&fetchEvent=true` | `GET` | Detailed single activity: `maxWatts`, `avgHeartRate`, `maxHeartRate`, `avgCadenceInRotationsPerMinute`, `maxCadenceInRotationsPerMinute`, `avgSpeedInMetersPerSecond`, `fitnessData` (`fullDataUrl`, `smallDataUrl`), `eventInfo` (`id`, `eventSubGroupId`, `name`, `laps`, `subgroupTotalEntrantCount`, `eventSubgroups`), `subgroupResults` (`topResults`, `nearPlayerResults`). |
| `/api/public/events/upcoming?start=0&limit=200` | `GET` | Paginated upcoming public events (`ZwiftPublicEvent[]`). **Caveat:** Upstream enforces `limit <= 200` (returning `400` if higher) and caps pagination around ~500 events (~24–48h ahead). |
| `/api/public/events/{eventId}` | `GET` | Event details, route ID, distance/laps, rules, `categoryEnforcement`, `accessExpression` (ZRS expressions use `scoring.max30`), `rangeAccessLabel`, and `eventSubgroups` (`id` = `event_subgroup_id`, `subgroupLabel`, `label` 1–5, `rangeAccessLabel`, `fromPaceValue`, `toPaceValue`; note `totalEntrantCount` is often `0` on completed events). |
| `/api/event-feed?from={ms}&to={ms}&limit=50[&cursor={cursor}]` | `GET` | Authenticated date-range event feed returning `{ data: [{ event: ZwiftPublicEvent }], cursor? }`. **Caveats:** Upstream refuses `limit > 50` (HTTP 400 for `100`/`200`) and may return events slightly past `to` or repeat/skip across cursor boundaries — always deduplicate by `id`, stop when `eventStart >= to`, and guard against repeated cursors or zero-new-ID pages. Weekly community rides typically post 5–7 days ahead while major series appear further out. |
| `/api/race-results/entries?event_subgroup_id={subgroupId}` | `GET` | **Unfiltered subgroup finishers** (crucial fallback for Race Detail & >90-day races outside ZwiftRacing's window): `rank`, `profileId`, `eventSubgroupId`, `profileData` (`firstName`, `lastName`, `gender`, `weightInGrams`, `heightInCentimeters`), `activityData` (`activityId`, `durationInMilliseconds`, `endDate`, `segmentDistanceInCentimeters`, `elevationInCentimeters`, `calories`), `sensorData` (`avgWatts`, `heartRateData`, `powerType`, `pairedSteeringDevice`), `flaggedCheating`, `flaggedSandbagging`, `scoreHistory` (`previousScore`/`newScore` when ZRS-ranked), `criticalP` (`criticalP15Seconds`, `1Minute`, `5Minutes`, `20Minutes`), plus equipped `frameId`/`wheelId`. |

### Community Reference Links for Zwift Core API
- **TypeScript Wrapper & Types:** [`rally25rs/zwift-api-wrapper`](https://github.com/rally25rs/zwift-api-wrapper) (Inspect `src/zwift-api.ts` and `src/types/` for payload schemas).
- **Endpoint Documentation:** [`strukturunion-mmw/zwift-api-documentation`](https://github.com/strukturunion-mmw/zwift-api-documentation)
- **Protobuf & Mobile API Reference:** [`Ogadai/zwift-mobile-api`](https://github.com/Ogadai/zwift-mobile-api)

---

## 2. ZwiftPower API (`zwiftpower.com`)

ZwiftPower is a PHP-based platform backed by cached JSON files (`cache3/`) and dynamic DataTables scripts (`api3.php`). It is our primary race-list source because it returns a rider's full historical race log in a single fast request with clean race-only power, HR, and critical-power splits.

### Cookie & Authentication Flow
- CloudFront sits in front of `zwiftpower.com/cache3/*` and requires valid CloudFront signed cookies (`CloudFront-Key-Pair-Id`, `CloudFront-Policy`, `CloudFront-Signature`) plus authenticated phpBB session cookies (`phpbb3_*`), returning `403 MissingKey` XML for unauthenticated requests.
- On `POST /api/zwift/auth/token` (`grant_type=password`), our Cloudflare Worker ([worker/zwiftUpstream.ts](../worker/zwiftUpstream.ts)) performs a best-effort 3-leg Keycloak HTML SSO handshake (`GET zwiftpower.com/` to pre-seed phpBB cookies so `redirect_uri` omits `?sid=` → `zwiftpower.com/ucp.php?...` → `secure.zwift.com` form POST with hidden inputs + `rememberMe=on` → callback + `<meta http-equiv="refresh">` / `/index.php`) using strictly separated host cookie jars and stores the resulting ZwiftPower cookies in an `HttpOnly; SameSite=Strict` `zv_zp_session` cookie scoped to `/api/zwiftpower` (cleared on `POST /api/zwift/auth/logout`). The response also includes a zero-secret `X-ZP-SSO-Status` header (e.g., `ok_cf`, `ok_cf_ip_bound`, `ok_uid_no_cf`, `err_leg2b_status_200_captcha`, `err_timeout`) for debugging; credentials and cookies are never stored or logged.
- When `zv_zp_session` returns `403`, [`handleZwiftPower`](../worker/index.ts) attempts a single refresh via `GET /index.php`; if CloudFront still rejects the session (or the user signed in before SSO cookies were captured), the Worker returns **`503 zwiftpower_auth_required`** (`code: 'session_expired' | 'missing_session'`, plus `X-ZP-Proxy-Reason`) so the client falls back cleanly to ZwiftRacing.app (365-day window) and displays a partial-results warning instead of silently pretending ZwiftPower history is empty (`404`).

### Key Endpoints (`https://zwiftpower.com`)
| Endpoint | Method | What It Returns |
| :--- | :--- | :--- |
| `/cache3/lists/0_zwift_event_list_{1\|3\|7}.json` | `GET` | `{ data: ZwiftPowerEventListItem[] }` — Upcoming events across 1, 3, or 7 days (`zid`, `t`, `tm` unix sec, `km` **in meters**, `dur` sec, `laps`, `w` / `f_w`, `rt` numeric routeId, `f_r`, `f_t`, `rtype`, `cats`, `signups`, `stag`, `rid`, `f_ru` rule codes `R_1` No Drafting / `R_4` No Power-Ups / `R_7` & `R_8` Cat Enforced). |
| `/cache3/profile/{riderId}_all.json` | `GET` | `{ data: ZwiftPowerRaceEntry[] }` — Rider's entire ZwiftPower race & event history in one JSON response. |
| `/cache3/profile/{riderId}_signups.json` | `GET` | `{ data: ZwiftPowerEventListItem[] }` — Rider's upcoming signed-up events on ZwiftPower (only populated for opted-in ZwiftPower riders; synced periodically). |
| `/cache3/profile/{riderId}_rider.json` | `GET` | Rider's ZP summary profile, team affiliation, category status, and zPoints. |
| `/cache3/results/{eventId}_signups.json` | `GET` | `{ data: ZwiftPowerEventSignupEntry[] }` — Pre-race registered entrants for `{eventId}` with pen `label` (`1`–`5`), `zwid`, `name`, `tname`, `div`/`divw`, and `rank`. |
| `/cache3/results/{eventId}_view.json` | `GET` | Official filtered results for event `{eventId}` (`zid`), with finish times, critical power splits, weight at race time, and DQ/enforcement flags. |
| `/cache3/results/{eventId}_zwift.json` | `GET` | Unfiltered raw finishers list on ZwiftPower for `{eventId}`. |
| `/api3.php?do=event_results&zid={eventId}` | `GET` | Dynamic DataTables fallback when `cache3` static JSON is unavailable or live. |

### Observed Attribute Schema: `/cache3/profile/{riderId}_all.json`
> **Tuple convention:** Many power/HR fields are two-element tuples `[value, flag]` (e.g., `avg_power: [163, 0]`, `avg_wkg: ["2.4", 0]`, `hrmax: [0, 0]`); use element `[0]` when non-empty.
> **Private-rider caveat:** ZwiftPower omits riders who are not opted in or have private profiles, so `position_in_cat` and `pos` can undercount competitors and show false podiums.

- **Event & Filter Classification:** `zid` (event ID), `event_title`, `event_date` (unix seconds), `f_t` (space-delimited type tags: races contain `TYPE_RACE` / `TYPE_TT` / `TYPE_TTT` / `TYPE_TIME_TRIAL` / `TYPE_TEAM_TIME_TRIAL`; group rides/workouts carry `TYPE_RIDE` / `TYPE_WORKOUT` — **caveat:** WTRL Team Time Trials are often stamped `TYPE_RIDE` in ZwiftPower's `f_t` and may omit numeric `position_in_cat`/`pos` while still recording finish `time`), `distance` (km), `laps`, `dur`, `rt`, `reg`, `fl`.
- **Placing & Status:** `pos` (overall filtered ZP place), `position_in_cat` (category filtered ZP place), `display_pos`, `category` (`A+`, `A`, `B`, `C`, `D`, `E`), `upg` (`1` if upgraded), `penalty` (`"DQ"`, `"WKG"`, `"HR"`, `"UPG"`, or `""`), `zada`, `strike`, `info`, `info_notes`, `note`.
- **Timing:** `time` (`[raceTimeSec, flag]`), `time_gun`, `gap` (seconds behind category winner), `lag`, `vtta`, `vttat`.
- **Power, W/kg & Heart Rate Splits:** `avg_power`, `np` (Normalized Power), `avg_wkg`, `ftp`, `wftp`, `wkg_ftp`, `is_guess`, `wkg_guess`, `power_type`, `src`, `avg_hr`, `max_hr`, `hrmax`, `hrm`, `hrr`, `hreff`, and interval pairs `w5`/`wkg5`, `w15`/`wkg15`, `w30`/`wkg30`, `w60`/`wkg60`, `w120`/`wkg120`, `w300`/`wkg300`, `w1200`/`wkg1200`.
- **Team & ZP Ranking Internals:** `tid`, `tname`, `tc`, `tbc`, `tbd`, `div` / `divw` (rider's actual ZP category code: `5` = `A+`, `10` = `A`, `20` = `B`, `30` = `C`, `40` = `D`, `50` = `E`), `skill`, `skill_b`, `skill_gain`, `pts`, `pts_pos`, `cp`, `zeff`.
- **Rider Snapshot at Race Time:** `zwid`, `res_id`, `uid` (prefixed by `event_subgroup_id` in `_view.json`), `name`, `male`, `age`, `flag`, `height`, `weight`, `friend`, `label` (`"1"`–`"5"` pen index), `pt`, `DT_RowId`.
- **Raw `_zwift.json` Schema Caveat:** Unlike `_view.json`, `/cache3/results/{eventId}_zwift.json` uses `watts`, `wkg`, `bpm`, `race_time`, `time_diff`, `dq_cat`, `label` (`"1"`–`"5"`), `pos`, `zwid`, `name`, `power_type`, `wkg_ftp`, and `wkg1200`.

### Community Reference Links for ZwiftPower API
- **TypeScript Implementation:** [`rally25rs/zwift-api-wrapper`](https://github.com/rally25rs/zwift-api-wrapper) (Inspect `src/zwift-power-api.ts` for SSO redirect handling and endpoint patterns).
- **Python ZP Fetcher Reference:** [`puckdoug/zpdatafetch`](https://github.com/puckdoug/zpdatafetch) (Documents `cache3` JSON structures and fields).

---

## 3. ZwiftRacing.app API (`zwiftracing.app` / `api.zwiftracing.app`)

ZwiftRacing.app computes community **vELO ratings** (`v2` and legacy), **Compound Score**, **Power Phenotype**, and **true category standings** (retaining private/hidden Zwift riders that ZwiftPower drops).

### How We Fetch It Currently (`/api/zwiftracing/events`, `/riders/{riderId}`, `/riders/{riderId}/races`, `/riders/{riderId}/rankings`, `/reference/ranks`, `/events/{eventId}`)
- Instead of requiring a developer API token upfront, `worker/index.ts` fetches the SSR HTML pages `https://zwiftracing.app/events`, `https://zwiftracing.app/riders/{riderId}`, `https://zwiftracing.app/riders/{riderId}/races`, `https://zwiftracing.app/riders/{riderId}/rankings`, `https://zwiftracing.app/reference/ranks`, and `https://zwiftracing.app/events/{eventId}` and [worker/seroval.ts](../worker/seroval.ts) parses the embedded `self.$R` seroval hydration stream (stripping Mongoose `$__` / `$isNew` / `_doc` metadata on event, races, and rankings payloads). `/api/zwiftracing/events` extracts upcoming events (`eventId`, `time`, `title`, `routeId`, `route`, `distance`, `elevation`, `numLaps`, `type`, `subType`, `staggeredStart`, `categories`, `signups`, `imageUrl`, `velo.factorWeights`) via `extractZwiftRacingUpcomingEvents`.
- **Window caveat:** `overview.history` on `/riders/{riderId}` covers roughly the last **~90 days** of scored races, whereas **`/riders/{riderId}/races`** returns up to **365 days / 500 races** (`results[]` with `days: 365`, `truncated: boolean`, plus `signups[]` carrying upcoming rider signups with `penId` / `penName` / `route` / `distance` / `elevation` — [`extractZwiftRacingRiderRaces`](../worker/seroval.ts) strips bulky per-race `places[]` probability arrays while keeping `place`). `/events/{eventId}` returns full event details, `pens[]` (with ZRS `rangeLabel`, GPX `velo.factorWeights`, official vELO v2 `points.sof`, and Legacy v1 `results.averageRating`), `rules`, `route`, `courseProfile`, and per-pen `riders[]` (`position`, top-level legacy/overall `expectedPosition` + `expectedPlaceRange`, `velo.elo.expectedPosition` [course-weighted v2], `velo.seed.expectedPosition` [power-seed], `velo.elo.eventRating` [rider's course-weighted vELO — NOT pen SOF], `ratingBefore`, `rating`, `ratingDelta`, `phenotype`, `velo`, `wkg5`–`wkg1200`, `didNotFinish`, `disqualified`). True vELO v2 pen SOF comes from `pen.points.sof` (with `pen.riders[]` pre-race average fallback). Additionally, `/events/{eventId}` retains DNF entries permanently past `overview.history`'s ~90-day window.
- Reference docs for their hosted API: `https://www.zwiftracing.app/reference`.

### Observed Attribute Schema: `rider` (Rider Profile)
*(Visualized in [ZwiftRacingProfileSection.tsx](../src/components/ZwiftRacingProfileSection.tsx); data helpers in [zwiftRacingProfile.ts](../src/lib/zwiftRacingProfile.ts).)*
- **Identity & Status:** `riderId`, `name`, `imageSrc`, `country`, `male`, `age`, `height`, `weight`, `visibility`, `banned`, `optOut`, `club` (`clubId`, `name` [may include HTML numeric entities], `backgroundColor`, `textColor`, `borderColor` — **hex strings omit leading `#`**), plus optional API fields `zpCategory`, `zpFTP`.
- **Ratings & Power Model:**
  - **Scales & Tiers:** Current **vELO v2** uses a `0–1000+` scale (Open cuts: Diamond `880+`, Ruby `800`, Emerald `720`, Sapphire `640`, Amethyst `580`, Platinum `520`, Gold `460`, Silver `400`, Bronze `350`, Copper `0`; Women cuts: `660 / 605 / 555 / 510 / 470 / 430 / 385 / 335 / 285 / 0`). Legacy **vELO1** uses Open `2200 / 1900 / 1650 / 1450 / 1300 / 1150 / 1000 / 850 / 650 / 0` (Women `1450 / 1250 / 1100 / 950 / 850 / 750 / 650 / 550 / 400 / 0`).
  - `velo`: `race` (current v2 vELO), `factors` (`sprint`, `punch`, `pursuit`, `climb`, `timeTrial`, `endurance`), `skill` ("RaceCraft" additive bonus where `velo.factors[k] = seed.factors[k] + velo.skill[k]`). Optional/v1 fields absent from live SSR: `timeTrial`, `handicap`, `max30`, `max90` (v2 30d/90d peaks are derived from `overview.history` when omitted).
  - `seed`: `race`, `factors` (same 6 factor keys).
  - `power`: `wkg5`, `wkg15`, `wkg30`, `wkg60`, `wkg120`, `wkg300`, `wkg1200`. Optional/v1 fields absent from live SSR: `CP`, `AWC`, `compoundScore`, `powerRating`, `w5`–`w1200`.
  - `phenotype`: `version` (`4` on live SSR), `label` (`"sprinter"`, `"puncheur"`, `"pursuiter"`, `"climber"`, `"tt"`, `"allRounder"`), `confidence` (`0..1`). In `version: 4`, `scores`, `value`, and `bias` are omitted on live SSR and the 5 phenotype roles (`sprinter`, `puncheur`, `pursuiter`, `climber`, `tt`) map 1:1 to `seed.factors.{sprint, punch, pursuit, climb, timeTrial}`.
- **90-Day Totals, Series Points & Ladder Tiers:** `race` (`finishes`, `wins`, `podiums` [includes wins], `dnfs` over the 90-day window), `points` (`updatedAt`, `gc`, `sprint`, `climb`, `tt` each with `ranking`, `total`), `ladder` (`gc`, `sprint`, `climb`, `tt` each with `tier` 1–6 [`Rookie`, `Amateur`, `Elite`, `Pro`, `Champion`, `Legend`], `division` `3|2|1|null`, `points`, `floor`, `next`, `progress`, `pointsToNext`, `peak`, `places` `{ overall, category, women }`, and optional `legend` `{ place, above, below }`), and `gcSummary` (`points`, `categoryPlace`, `overallPlace`).

### Observed Attribute Schema: `overview`, `/riders/{riderId}/rankings`, & `/reference/ranks`
- **Top-level `overview`:** `riderId`, `days` (~90), `latest`, `history` (`ZwiftRacingRaceEntry[]`, returned newest-first; `event.title` may have trailing whitespace/tabs), `scoring` (chronological 90-day points timeline entries with `{ time, eventId, title, kind, gc, sprint, climb, tt, awarded, points, counted }`), `rankings` (`gc`, `sprint`, `climb`, `tt` each with `open`/`women` `{ category, place, total }`, `ladder` `{ tier, division, points, floor, next, progress, pointsToNext }`, `pointsDelta7d`, and legacy `ranking`/`delta7d`), `gcOverallPlace` (`{ rank, total } | null`), `legacyRatings` (`live`, `max30`, `max90`, `max30Expires`, `max90Expires` on vELO1 scale), `legacyHistory` (`{ event: { eventId, time, title }, rating, archived }[]`).
- **Rider Rankings Detail (`/riders/{riderId}/rankings`):** Visualized in [ZwiftRacingRankingsSection.tsx](../src/components/ZwiftRacingRankingsSection.tsx) with helpers in [zwiftRacingRankings.ts](../src/lib/zwiftRacingRankings.ts). Returns `{ rider, rankings }` where `rankings` contains `riderId`, `days`, `scoring[]`, and `competitions.{gc|sprint|climb|tt}` with `places` (`overall`, `category`, `age`, `gender`) and `breakdown` (`points`, `counted[]` with `eventId`/`title`/`time`/`value`/`penFactor`/`weight`/`adds`/`expiresAt`/`position`/`finishers`/`penLabel`/`why`, `tail` `{ count, adds, expiresAt }`, and `notCounted[]` `{ eventId, title, time, value, reason }`).
- **Tier Cutoffs & Distribution (`/reference/ranks?jersey=...`):** Returns `{ jersey, cutoffsVersion, activeRacers, suppressed, ranks[] }` with 16 ladder steps (`tier`, `division`, `floor`, `count`, `share`, `globalShare`).
- **Per-race `overview.history[i]`:**
  - `event`: `eventId` (matches ZwiftPower `zid`), `time` (unix seconds), `title`, `type` (`"Race"`, etc.), `subType` (`"Scratch"`, `"Points"`, `"iTT"`, `"TTT"`, etc.), `imageUrl`, `subgroupId` (`A`–`E`), `distance` (km), `elevation` (meters), `numLaps`, `routeName`, `scoringEnabled`, `resultsFinalized`.
  - `place`: `positionInCategory` (true category finish **including private riders**), `penTotal` (total category entrants), `didNotFinish`, `disqualified`. **DNF caveat:** `didNotFinish: true` rows still carry a trailing numeric `positionInCategory` (e.g., `34` behind finishers) alongside `race.source: "LIVE"`, `pointsStatus: "dnf"`, and partial `race.distance` (km) / `race.time` (sec) (while `wkgAvg` and interval splits are often `null`) — always check `didNotFinish` before reading `positionInCategory`.
  - `race`: `time` (sec), `gap` (sec), `source`, `weight`, `height`, `age`, `distance`, `wkgAvg`, `wkg5`, `wkg15`, `wkg30`, `wkg60`, `wkg120`, `wkg300`, `wkg1200`.
  - `sensor`: `powerType`, `steering`, `trainerDifficulty`, `heartRateMonitor`.
  - `velo`: `intensity`, `seed` (`before`, `after`, `eventRating`, `expectedPosition`, `confidence`, `factors`), `elo` (`before`, `after`, `eventRating` [rider's course-weighted vELO], `expectedPosition` [course-weighted vELO v2 estimate], `adjustedChange`, `rawChange`, `factors`), `points` (`value`, `gc`, `sprint`, `climb`, `tt`).
  - `legacy` (`rating`, `ratingBefore`, `ratingDelta`, `eventRating`), `pointsStatus`, `classement`.

---

## 4. Static Game Data & Equipment Lookup (`zwift-data` & `.fit` Files)

When the Zwift Core API returns an activity or race result, it identifies routes, worlds, bike frames, and wheels by **numeric IDs** (e.g., `routeId: 2144768324`, `frameId: ...`). To display human-readable names and analyze equipment performance (e.g., Tron bike vs. S-Works Tarmac SL8 + ENVE SES 4.5 Pro wheels), we map those IDs against community-maintained static datasets:

### Key Community Repositories to Reference / Bundle
1. **[`andipaetzold/zwift-data`](https://github.com/andipaetzold/zwift-data)** (Updated regularly, installable via npm or fetched as JSON):
   - **Worlds & Routes:** Route names, distances, elevation gain, lead-in distance, and Strava segment links. Bundled compactly in [src/lib/zwiftRoutes.ts](../src/lib/zwiftRoutes.ts) (353 numeric `routeId`s) and paired with live route resolution from ZwiftRacing `/events`.
   - **Segments:** Sprint and KOM arches per world.
2. **Zwift Equipment / Frame & Wheel IDs (`bikes` & `wheels` lookup tables):**
   - Game asset dictionaries extracted from `ZwiftApp` log/asset files that map `frameId` and `wheelId` integers to frame/wheel names, star ratings, and community-tested CdA (aero) and weight parameters (similar to ZwiftER / ZwiftInsider speed test data).
3. **`.fit` File Parsing & Telemetry Export (Client-Side in Browser):**
   - Using `@garmin/fitsdk` (official Garmin FIT TypeScript SDK) and `fflate` in [src/lib/fitTelemetry.ts](../src/lib/fitTelemetry.ts) to decode `.fit` files fetched via `/api/zwift/activities/{id}/fit` (with `/api/zwift/activities/{id}/fitness-data` JSON fallback) into per-second/resampled RFC-4180 CSVs, combined multi-activity CSVs, raw `.fit` downloads, ZIP bundles, and Gemini/Claude context summaries.

---

## 5. External Tool & Community Integrations

Community external deep-dive views linked directly from Ride History card footers and the Race Detail Hero (`RaceExternalLinks` in [src/components/RaceUi.tsx](../src/components/RaceUi.tsx), URL builders in [src/lib/rideHistory.ts](../src/lib/rideHistory.ts)) whenever the required fields are available:

| Site / Tool | URL Format | Required Identifier(s) |
| :--- | :--- | :--- |
| **Zwift Companion Event** | `https://www.zwift.com/events/view/{eventId}` | Numeric Zwift `eventId` (Universal Link / App Link opening directly in the Zwift Companion App on mobile) |
| **ZwiftPower Event** | `https://zwiftpower.com/events.php?zid={zid}` | ZwiftPower `zid` (`race.zp.zid`) |
| **ZwiftRacing.app Event** | `https://zwiftracing.app/events/{eventId}/{subgroup}` | ZwiftRacing `event.eventId` + category subgroup (`zr.event.subgroupId` / `zp.category`) |
| **ZwifterBikes Route** | `https://zwifterbikes.web.app/route/{routeSlug}` | Slugified ZwiftRacing `event.routeName` (`slugifyRouteName`) |
| **Zwift Activity** | `https://www.zwift.com/activity/{activityIdStr}` | 64-bit Zwift activity ID (`id_str` from `/api/profiles/{riderId}/activities`) |
| **ZwiftTools Bike Comparison** | `https://zwifttools.azurewebsites.net/bike-comparison?activity={activityIdStr}` | 64-bit Zwift activity ID (`id_str` from `/api/profiles/{riderId}/activities`) |
| **ZwiftTools Race Replay** | `https://zwifttools.azurewebsites.net/race-replay?activity_id={activityIdStr}` | 64-bit Zwift activity ID (`id_str` from `/api/profiles/{riderId}/activities`) |


---

## MCP Parity Checklist (Required for New Features)
Whenever a ticket adds or changes a data feature (new endpoint, ranking, metric, page), explicitly decide whether it belongs in the remote MCP server and record the decision in the PR:
1. Is it read-only data about the signed-in rider (or a public event) that a model could usefully query? If yes, add or extend a tool in [worker/mcpTools.ts](../worker/mcpTools.ts) (reuse the existing `src/lib/*` logic; do not fork it) and add it to `MCP_TOOLS`.
2. Enforce ownership for any per-rider private data and keep it read-only with row/size caps.
3. Add a case to [tests/mcp.test.ts](../tests/mcp.test.ts), update the tool table above and the `TOOL_CATALOG` in `McpConnectModal.tsx`.
4. If it should not be in MCP, note why in the PR (e.g. UI-only, mutates data, needs OAuth).
