# Zwift-Victims: Architecture & Design Decisions

## 1. Project Vision & Goals
**Zwift-Victims** is an evolving, modular Progressive Web App (PWA) hosted on **Cloudflare Workers (with Static Assets)** for a group of friends who race and ride on Zwift.

The project begins with solving a specific pain point—**accurate pairwise Head-to-Head Win/Loss records against friends** (which ZwiftPower frequently miscalculates or omits)—and is architected so new Zwift tools and analytics (historical race deep-dives, bike/wheel equipment analysis, telemetry & `.fit` file inspection, route/segment comparisons, etc.) can be added incrementally without locking into a single API or data source.

### Core Requirements
- **All-in-One Cloudflare Hosting (`wrangler.jsonc`):** Both the React PWA static frontend (`./dist`) and the `/api/*` serverless relay (`worker/index.ts`) run on a single Cloudflare Worker deployment connected directly to this GitHub repository.
- **Installable PWA (iOS, Android, Desktop):** Uses a Web App Manifest and Service Worker (`vite-plugin-pwa`) so users can "Add to Home Screen" on iOS and Android for a native-like full-screen app experience.
- **User-Owned Authentication (No Shared/Hardcoded Credentials):** Users log in with their own Zwift credentials. Credentials are never stored on a server; session tokens live strictly on the user's own device (`localStorage` / `IndexedDB`).
- **Multi-Source API Architecture:** Built with a clean service abstraction layer so any feature/ticket can pull from **Zwift Core API**, **ZwiftPower**, **ZwiftRacing.app**, or **Static Game Data (Bikes/Frames/Wheels/Routes)** as needed.

---

## 2. System Architecture

### Why All-in-One Cloudflare (Static Assets + `/api/*` Worker)?
When a web browser attempts to call `secure.zwift.com`, `us-or-rly101.zwift.com`, or `zwiftpower.com` directly from client-side JavaScript, the browser blocks the response due to **CORS (Cross-Origin Resource Sharing)** restrictions and prevents JavaScript from reading cross-domain `Set-Cookie` headers required by ZwiftPower.

By hosting both our React PWA and our stateless API Worker on **Cloudflare** under the **same domain**:
1. **Zero Cross-Origin / CORS Hassle:** The frontend calls `/api/...` on its own origin (`same-origin`).
2. **Automatic GitHub CI/CD + Preview URLs:** Pushing to `main` deploys production automatically, and every Pull Request gets its own isolated preview URL. When a PR is closed/merged or its branch is deleted, [`.github/workflows/cleanup-preview.yml`](../.github/workflows/cleanup-preview.yml) automatically removes the branch's Worker Preview via `wrangler preview delete` (requiring `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` GitHub Actions secrets).
3. **Stateless Cookie & Token Relay:** `worker/index.ts` intercepts `/api/*` requests, forwards them server-to-server to Zwift/ZwiftPower/ZwiftRacing, translates cookies/headers as needed, and serves static React assets (`env.ASSETS`) for all other routes.

```mermaid
flowchart LR
    subgraph Client ["User Device (Browser / iOS & Android PWA)"]
        UI["React + TS UI"]
        Store["Local Storage / IndexedDB\n(User Tokens & Cached Stats)"]
        Services["API Service Layer\n(Zwift / ZP / ZR / GameData)"]
        UI <--> Services
        Services <--> Store
    end

    subgraph Cloudflare ["Cloudflare Worker (Single Deployment)"]
        Assets["Static PWA Assets (./dist)"]
        Worker["/api/* Stateless Relay\n(worker/index.ts)"]
    end

    subgraph Upstream ["Upstream Unofficial APIs"]
        ZwiftAuth["secure.zwift.com\n(OAuth / OIDC Token)"]
        ZwiftCore["us-or-rly101.zwift.com\n(Core / Mobile API)"]
        ZwiftPower["zwiftpower.com\n(Race Results / Rankings)"]
        ZwiftRacing["zwiftracing.app\n(vELO / Compound Score)"]
    end

    UI <-->|"Same-Origin HTTPS"| Assets
    Services <-->|"Same-Origin /api/*"| Worker
    Worker <--> ZwiftAuth
    Worker <--> ZwiftCore
    Worker <--> ZwiftPower
    Worker <--> ZwiftRacing
```

---

## 3. Tech Stack Decisions

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **Frontend Framework** | **React 19 + TypeScript + Vite 6** | Fast build times, strong typing for complex API payloads, easy modular expansion. |
| **Styling** | **Tailwind CSS v4** | Rapid responsive design optimized for both mobile (iOS/Android) and desktop dashboards. |
| **PWA Support** | **`vite-plugin-pwa`** | Auto-generates `manifest.webmanifest`, service workers, offline caching, and iOS/Android install metadata. |
| **Local Data Caching** | **`IndexedDB` / `localStorage`** | Prevents re-fetching historical races on every page load; avoids rate-limiting against Zwift/ZwiftPower. |
| **Hosting & API Relay** | **Cloudflare Workers with Static Assets (`wrangler.jsonc`)** | Unified hosting + 100,000 free API requests/day, zero cold-start latency, automatic GitHub deployments. |

---

## 4. Repository Structure

```text
Zwift-Victims/
├── docs/
│   ├── ARCHITECTURE.md       # System design, tech stack, and domain rules (this file)
│   └── API_REFERENCE.md      # Comprehensive guide to Zwift, ZwiftPower, ZwiftRacing & Game Data APIs
├── worker/
│   ├── index.ts              # Cloudflare Worker handling /api/*, /oauth/*, /.well-known/* & /mcp + SPA fallback
│   ├── mcp.ts                # Stateless Streamable HTTP JSON-RPC 2.0 transport (/mcp)
│   ├── mcpAuth.ts            # Split-key AES-256-GCM MCP token vault (MCP_TOKENS KV), OAuth token pairs & /api/mcp/tokens CRUD
│   ├── mcpOAuth.ts           # MCP OAuth 2.1 authorization server (PRM, AS metadata, DCR, CIMD, PKCE S256, token/revoke)
│   ├── mcpTools.ts           # 7 read-only MCP tools with rider-ownership enforcement
│   ├── security.ts           # HTTP security headers (CSP, clickjacking, HSTS) & per-IP sliding-window rate limits
│   ├── zwiftUpstream.ts      # Shared Zwift Core / ZwiftPower / ZwiftRacing / S3 FIT fetchers
│   └── seroval.ts            # Safe depth-bounded recursive-descent parser for ZwiftRacing SSR payloads
├── src/                      # Frontend PWA source code
│   ├── api/                  # Modular API clients (Zwift Core, ZP, ZR, MCP token management)
│   ├── auth/                 # AuthContext (session tokens & Zwift authentication state)
│   ├── components/           # Shared UI shell (AppShell), Connect AI/MCP modal & feature sections
│   ├── lib/                  # Domain logic, shared telemetryCore.ts, hooks, and theme/layout/favorites contexts
│   ├── pages/                # Route views (HomePage [wrapper for "/" & "/riders/:riderId" → ProfilePage], ProfilePage, RideHistoryPage, EventsCalendarPage, VictimsPage, RaceDetailPage, ActivityDetailPage, LoginPage, OAuthAuthorizePage)
│   ├── App.tsx               # React Router route definitions & global providers
│   └── main.tsx
├── wrangler.jsonc            # Unified Cloudflare Worker + Static Assets configuration
├── vite.config.ts            # Vite + React + Tailwind + PWA configuration
└── package.json
```

---

## 5. Core Domain Rules

### Feature 1: Head-to-Head (Win/Loss) Engine ("Zwift Victims")
ZwiftPower's native head-to-head and win-loss statistics often fail to count races accurately or misattribute wins. Our Head-to-Head engine enforces explicit, transparent rules:

1. **Pairwise Comparison (`1v1` Matrix within Multi-Friend Races):**
   - Whenever 2 or more tracked friends participate in the same race, **every pair of friends** generates a `1-0` / `0-1` result based on finishing order.
   - *Example:* In a race where **Friend B finishes 4th**, **Friend A finishes 5th**, and **User finishes 6th**:
     - **Friend B** goes `1-0` vs. Friend A, and `1-0` vs. User (`2-0` total from that event).
     - **Friend A** goes `0-1` vs. Friend B, and `1-0` vs. User (`1-1` total from that event).
     - **User** goes `0-1` vs. Friend B, and `0-1` vs. Friend A (`0-2` total from that event).
2. **Race Exclusions & Filters (Team Races, TTTs, Group Rides):**
   - **Team Events (e.g., ZRL / WTRL Team Time Trials or Points Races where friends ride as teammates):** Can be excluded automatically via event title/type tags (e.g. matching `ZRL`, `WTRL`, `TTT`) or toggled off via a manual "Exclude Race / Team Event" list.
   - **Category / Subgroup Options:** Support toggling whether comparisons apply only when racing in the **same category/subgroup** or across **overall event time**.
3. **Mid-Race DNF, Double-DNF, and DQ Rules (`src/lib/headToHead.ts`):**
   - **Disqualifications Excluded:** Races where either rider is disqualified (`zr.place.disqualified` or a non-empty `zp.penalty`, such as missing a stage in a multi-race Tiny Race series) are excluded from Head-to-Head counts.
   - **25% Mid-Race DNF Threshold (`DEFAULT_DNF_MIN_COMPLETION_RATIO = 0.25`):** When one rider finishes cleanly in the same category and the other has `zr.place.didNotFinish === true`, the finisher is awarded a win (`DNF (XX%)`) only if the DNF rider completed at least **25%** of the race (`race.distance` vs. event/finisher distance, with `race.time` fallback when distance is unavailable; time-limited events use the finisher's distance when `<90%` of the nominal course distance). Early quits/mechanicals below 25% and double-DNFs are excluded.

### Feature 2: Ride History (At-a-Glance) vs. Event Detail (Click-In)

1. **Provider Roles for Ride History:**
   - **ZwiftPower (`/cache3/profile/{id}_all.json`) — Primary Event Log:** Fast single fetch returning multi-year race and event history (`TYPE_RACE`, `TYPE_TT`, `TYPE_RIDE`, `TYPE_WORKOUT`) with power (`avg_power`, `np`), heart rate (`avg_hr`, `max_hr`), sprint/interval power (`w5`–`w1200`, `wkg5`–`wkg1200`), team (`tname`), `upg`, and penalties. Requires an authenticated user CloudFront/phpBB session captured via 3-leg Zwift SSO at login (`zv_zp_session` `HttpOnly` cookie); when missing or expired, the Worker returns `503 zwiftpower_auth_required` so callers degrade gracefully and warn users rather than treating the outage as empty history. *Caveat:* Drops private/non-ZwiftPower riders from standings, inflating category placings (`position_in_cat`) and sometimes reporting false podiums.
   - **ZwiftRacing.app (`zwiftracing.app/riders/{id}/races` SSR) — Standings & Rating Enrichment (365-Day History):** Preserves private riders in `place.positionInCategory` and `place.penTotal`, and adds course metadata (`routeName`, `elevation`, `subType`), vELO metrics (`before`, `after`, `expectedPosition`, `eventRating` SOF, 6-factor breakdown), and finish status (`didNotFinish`, `disqualified`), plus upcoming race signups (`signups[]` with `penId`/`penName`). Covers roughly the past **~365 days (up to 500 races)**, serving as the primary fallback when ZwiftPower is unavailable (while `zwiftracing.app/riders/{id}` overview/rankings remain ~90 days).
   - **Zwift Core (`/api/profiles/{id}/activities`, `/api/activities/{id_str}`, `/api/public/events/{id}`, `/api/race-results/entries`) — Full Activity Feed & Click-In Event Detail:** Paginated `/api/profiles/{id}/activities` fetches (`start`/`limit` pages of 50, initially 100 activities with on-demand older paging) resolve 64-bit `id_str` links on ZwiftPower/ZwiftRacing events and surface standalone solo activities (free rides, workouts, pacer/group rides, runs) via `mergeActivities`, while `mergeRaces` keeps Head-to-Head (`ZwiftVictimsSection`) and `summarize()` strictly scoped to races. On the Race Detail view (`/riders/:riderId/races/:eventId` & `/races/:eventId`), Zwift Core supplies full activity details, `.fit` references (`fitFileBucket`/`fitFileKey`), screenshots (`primaryImageUrl`), calories, and **unfiltered finisher lists (`/api/race-results/entries?event_subgroup_id=...`) so races older than ZwiftRacing's ~365-day / 500-race window still resolve true placings**.

2. **Attribute Tiers:**
   - **Tier 1 — At-a-Glance Ride History Card + Quick Filter Bar:**
     - *Quick Filtering:* Type pills (`All` default, `Races`, `Group Rides`, `Workouts`, `Free Rides`) with counts and instant keyword search across title, route, category, team, event ID, and activity ID.
     - *Activity Classification & Placing Integrity:* Type pill (`Race`, `Time Trial`, `TTT`, `Group Ride`, `Workout`, `Free Ride`, `Run`), top-right Placing Badge (`truePlace / fieldSize` from ZwiftRacing when available; muted `zpPlace (ZP*)` fallback when unscored or >365 days old; `DNF`/`DQ`/penalty states), hidden-rider inflation callout (`ZP shows X — N better than reality`), and >365-day disclaimer.
     - *Identity & Subtitle:* `event_title` / `event.title` / `activity.name`, date (`event_date` / `event.time` / `activity.startDate`), `Cat {category}` (`subgroupId`), `subType`, `routeName` / world (`formatZwiftWorld`), `tname` (`Team`), `eventId` / `activityId`, `UPG`.
     - *Core Metrics Grid:* 12-tile race/event grid (`Time`, `Gap`, `Distance`, `Elevation`, `Avg Power`, `NP`, `Avg W/kg`, `Avg / Max HR`, `5s Sprint`, `vELO`, `Expected Pos`, `SOF`) or focused 6-tile standalone activity grid (`Time`, `Distance`, `Elevation`, `Avg Power`, `Avg W/kg`, `Avg / Max HR` or `Calories`).
     - *External Footer Links:* Footer icon links opening in a new window/tab when their required identifiers exist on the activity — ZwiftPower event (`zid`), ZwiftRacing.app event (`eventId` + `subgroup`), ZwifterBikes route (`routeName` slug), Zwift activity (`id_str`), ZwiftTools Bike Comparison (`?activity=<id_str>`), and ZwiftTools Race Replay (`?activity_id=<id_str>`).
   - **Tier 2 — Click-In Activity Detail Page (`/riders/:riderId/activities/:activityId` & `/activities/:activityId`):**
     - *Hero Summary, Gallery & Links:* `<ActivityTypeBadge />`, labeled external tool links (`RaceExternalLinks`), cross-link to `/riders/:riderId/races/:eventId` when `eventInfo` is present, activity description, snapshot photo gallery (`extractActivityPhotos`), and 12-tile `MetricGrid` (`Moving Time`, `Elapsed Time`, `Distance`, `Elevation`, `Avg Power`, `Max Power`, `Avg W/kg`, `Avg / Max Speed`, `Avg / Max HR`, `Avg / Max Cadence`, `Calories`, `Work`).
     - *Effort & Physiology Breakdown:* Power & FTP intensity zone progress bar (`% FTP`, Normalized Power, Activity FTP), Heart Rate & Aerobic Efficiency (`% Max HR`, `W/bpm`), and Pace & Climbing Density (`m/km` or `ft/mi`, `VAM`).
     - *Metadata & Event Context:* World, sport, timestamps, privacy, Ride Ons, comments, rider weight at activity time, and linked event context.
   - **Tier 2 — Click-In Race Detail Page (`/riders/:riderId/races/:eventId` & `/races/:eventId`):**
     - *Hero Summary, External Tool Links & Media:* Combined `PlacingBadge` + hidden-rider inflation callout (without the separate 3-box placing grid), labeled external tool links (`RaceExternalLinks` shared with Tier 1 via `RaceUi.tsx` for ZwiftPower, ZwiftRacing, ZwifterBikes, Zwift Activity, Bike Compare, and Race Replay), photo gallery (`primaryImageUrl`, `activitySnapshots`, `snapshots`, event banner), and a 12-tile summary `MetricGrid` (`Time`, `Gap`, `Distance`, `Elevation`, `Avg / NP`, `Max Power`, `Avg W/kg`, `Race FTP`, `Avg / Max Cadence`, `Race Weight`, `Calories`, `Moving Time`).
     - *Combined Event Standings:* One unified leaderboard per pen merging Zwift Core `/api/race-results/entries`, ZwiftRacing.app `/events/{eventId}` (`vELO`, `Δ`, course-weighted `Est. #`, `phenotype`, `avgSpeed`), and ZwiftPower `_view` & `_zwift` event results via a two-phase canonical pipeline (`mergePenStandings`: Phase 1 resolves each row's base attributes through strict `> 0`-guarded source hierarchies, including progressive cached Zwift Core `/api/profiles/{riderId}` fallback for visible rows missing race-time category or weight; Phase 2 derives all cross-row and intra-row calculations—leader-relative `gapSec`, 2-decimal `avgWkg`, interval `W ↔ W/kg` splits, consensus-distance `avgSpeedMps`, and within-pen fallback `rank`—strictly from the canonical table attributes) — highlighting the active rider, logged-in user, and favorited riders (`FavoritesContext`, gold shading + `★`), displaying ZRS vs. Category Enforcement pen ranges without buggy entrant counts, showing actual rider categories (`div`/`divw` + `competitionMetrics`) + ZRS scores, `Est. #` displaying a compact single-line estimate with click-to-toggle `Overall ⇄ Route` mode (persisted in `localStorage`, defaulting to Overall `expectedPosition` with beat delta and both Route/Overall/seed details in tooltip), `Speed` (Avg across field via consensus distance÷time, Avg/Max for matched activity), self-explanatory two-line headers for dual-value/delta columns (`Est. #`, `ZRS`, `vELO`, `Splits`, `HR`, `Speed`), offering a `W | W/kg` splits toggle for `5s/1m/5m/20m`, pagination (`25 / 50 / 100` rows per page with a jump-to-rider shortcut), and persisting custom column visibility (`localStorage`, with `Team`, `Speed`, and `Status` defaulted off and `ZP #` / `Power Src` / `Cadence` omitted).
     - *Interactive Power Curve (`RacePowerCurve`):* Multi-rider SVG power curve (`5s`, `15s`, `30s`, `1m`, `2m`, `5m`, `20m`) with `W/kg | W` toggle, rider comparison selector (pen riders, Winner, Favorites, Pen Avg dashed reference), hover crosshair deltas, HR efficiency header badge, and interval comparison table.
     - *Ratings & Performance Impact (`RaceRatingsSection`):* Before → After movement cards for ZwiftRacing vELO, Zwift Racing Score (ZRS, with explicit ranked-event delta/no-delta messaging), ZwiftPower Race Ranking (with lower-is-better green/red direction), and vELO Legacy (v1), plus humanized terrain/skill factor adjustments (`factors.*`), click-to-toggle `Overall ⇄ Route` Expected vs. Actual finish (shared with standings `Est. #`, defaulting to `Overall`, with seed/range details in tooltip), true pen-averaged **Strength of Field (SOF)** with `Stronger` / `Average` / `Weaker` comparison badge, Intensity, and 1-decimal rounded ZwiftRacing leaderboard points (`value`, `gc`, `sprint`, `climb`, `tt`) / ZwiftPower league points.

### Feature 3: Activity Telemetry Export for Gemini / Claude
- **Multi-Activity Selection (`RideHistoryPage`) & Single-Activity Export (`ActivityDetailPage`, `RaceDetailPage`):** Users can toggle **Select & Export** on the Ride History feed to select multiple activities with a Zwift Core `activityId` (or launch export directly from any Activity Detail or matched Race Detail hero) via the shared [ActivityExportModal](../src/components/ActivityExportModal.tsx).
- **Telemetry Relay & Fallback (`worker/index.ts` → `src/lib/fitTelemetry.ts` & `src/lib/telemetryCore.ts`):** The Worker resolves authoritative `fitFileBucket`/`fitFileKey` or `fitnessData.fullDataUrl` coordinates from Zwift Core without trusting client-supplied URLs and without leaking OIDC Bearer tokens to S3/CloudFront. Pure FIT decoding (`@garmin/fitsdk`), `fitnessData` parsing, and resampling live in shared [telemetryCore.ts](../src/lib/telemetryCore.ts) (used by both browser exports and the remote MCP Worker). The browser packages RFC-4180 CSVs, combined multi-activity CSVs, raw `.fit` files, `fflate`-compressed `.zip` archives with `activities_summary.csv`, Web Share handoffs, and `Copy AI Context` Markdown summaries.

### Feature 4: Zwift Event Calendar & Victim Signups
- **Dedicated Event Calendar Page (`/events` → `EventsCalendarPage` + `EventDateCalendar` + `EventCalendarCard`):** Added to the top-level 4-tab hybrid navigation (`Profile`, `History`, `Events`, `Victims` in [AppShell.tsx](../src/components/AppShell.tsx)). Preloads ZwiftPower's 7-day event list (`/cache3/lists/0_zwift_event_list_7.json`, with `1`/`3` still allowlisted) merged with ZwiftRacing.app's `/events` SSR stream (live route names, elevation, race subTypes, and GPX terrain weights), offline route fallback ([src/lib/zwiftRoutes.ts](../src/lib/zwiftRoutes.ts)), and Zwift Core `/api/public/events/upcoming` fallback. Features an interactive collapsible month calendar (`EventDateCalendar`) supporting single-date and inclusive date-range selection ("Dates between" via click-two-dates or desktop click-and-drag) with explicit **Save / Cancel**, per-day event counts, victim-going/user-signup indicator dots, and `‹` / `›` single-day steppers. Saving a date or range past the preloaded 7-day feed (up to +90 days ahead; max 14-day fetch span) lazily walks Zwift Core's authenticated `GET /api/event-feed` (`limit=50`, cursor-paginated, 5-min cached, abortable). Also supports instant keyword search (including victim names), event type tabs, quick filter chips (`Victims Going`, `My Signups`, min riders, `Women Only`), advanced filters (World, Terrain, Category Pen, Distance/Format, Local Time of Day, Sort), lazy-loaded inline event details (`/api/public/events/{id}` + `{eventId}_signups.json`), and one-tap **Open in Companion** links (`https://www.zwift.com/events/view/{eventId}`).
- **Victim Signups Integration (`VictimsPage`, `ZwiftVictimsSection`, `VictimSignupsPanel`, `useVictimSignups`):** Fetches upcoming signups across all favorited rivals (`/cache3/profile/{riderId}_signups.json`) and enriches up to 10 upcoming events with `{eventId}_signups.json` to resolve each rival's exact category pen. Displays each rival's upcoming signups directly inside their `VictimRow` card (with 1-tap `Join ↗` Companion links) and adds a dedicated **Upcoming Signups** sub-tab on `/victims` listing all rival signups chronologically.

### Feature 5: Remote MCP Server (`/mcp`) & OAuth 2.1
- **Stateless Streamable HTTP (`worker/mcp.ts`):** Exposes 7 read-only MCP tools (`get_activities`, `get_activity_detail`, `get_activity_stream`, `get_power_curve`, `get_race_results`, `get_rankings`, `get_intervals`) over `/mcp` so any MCP client (Gemini web, claude.ai, Antigravity, Claude Code, Claude Desktop via `mcp-remote`) can query the signed-in rider's Zwift data on demand.
- **Phase 1 — Per-User Split-Key KV Keystore & OAuth 2.1 (`worker/mcpAuth.ts`, `worker/mcpOAuth.ts`, `OAuthAuthorizePage.tsx`):** Designed for a small trusted group. Supports both manual personal Bearer tokens (`zv_mcp_<tokenId>.<secret>` minted from **Connect AI / MCP**) and full **MCP OAuth 2.1** (RFC 9728 Protected Resource Metadata, RFC 8414 Authorization Server Metadata, RFC 7591 Dynamic Client Registration, Client ID Metadata Documents, mandatory PKCE `S256`, RFC 8707 `resource` audience binding, rotating 90-day refresh tokens `zv_rt_...`, and RFC 7009 revocation) sharing the same `MCP_TOKENS` Cloudflare KV vault. Zwift OIDC tokens remain AES-256-GCM encrypted at rest keyed by the client-held secret.
- **Planned Phase 2 — Two-Tier Public vs. Enhanced Mode:** Future follow-up to support a no-login **Public mode** (Rider ID only via `/mcp?riderId=<id>` and public web views backed by ZwiftPower + ZwiftRacing, with short edge caching and Cloudflare rate limiting) alongside **Enhanced mode** (logged-in Zwift Core + KV tokens unlocking solo rides, `.fit` streams, `zFTP`/`zMAP`/`VO2max`, and intervals) on the same `/mcp` endpoint via dynamic `tools/list`.

---

## 6. UX & Platform Decisions

### Long Screenshots & Shareable Views (In-App Share Feature)
Native OS scrolling screenshots (Android Pixel **"Capture more"** and iOS **Full Page** screenshots) do not work reliably for this app across mobile browsers (Chrome on Android) or installed Home Screen PWAs (`standalone` and `minimal-ui` display modes).

- **Decision:** Keep the PWA in `display: 'standalone'` mode so the installed app retains its native-like full-screen feel, and **build a dedicated in-app Share / Snapshot feature** once the core views (Head-to-Head tables, race comparisons, equipment summaries) are fleshed out.
- **Planned Implementation:** Render purpose-built, formatted summary cards or full-view images on-device (client-side DOM/Canvas-to-PNG export paired with the mobile Web Share API `navigator.share` / image download) so users can share clean snapshots to group chats from both iOS and Android, whether in a browser tab or the installed PWA.
