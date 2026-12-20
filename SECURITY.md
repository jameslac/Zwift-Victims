# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, use **GitHub Private Vulnerability Reporting** on this repository:
- Go to the **Security** tab → **Advisories** → **Report a vulnerability** (`https://github.com/jameslac/Zwift-Victims/security/advisories/new`).

Please include:
- A clear description of the issue and potential impact
- Steps to reproduce or a proof of concept
- Affected endpoints, files, or configurations

We will acknowledge reports as soon as possible and coordinate a fix before public disclosure.

---

## Security Architecture & Trust Model

### Authentication & Credentials
- **No password storage:** Zwift email/password credentials submitted on the login form are forwarded once to Zwift (`secure.zwift.com`) and never logged or stored on the server.
- **Browser session storage:** Zwift OIDC access/refresh tokens live on the user's device in `localStorage` (`zv.tokens`) and are cleared on logout.
- **ZwiftPower session cookie:** When ZwiftPower SSO succeeds at login, only allowlisted CloudFront/phpBB cookies are stored in an `HttpOnly; SameSite=Strict; Secure` cookie (`zv_zp_session`) scoped strictly to `/api/zwiftpower` and cleared on logout.
- **MCP token vault (`MCP_TOKENS` KV):** Personal MCP tokens and OAuth 2.1 grants store the user's Zwift tokens AES-256-GCM encrypted at rest using a split key derived from the client-held bearer secret plus an optional server-side secret (`MCP_TOKEN_PEPPER`).

### Worker Hardening
- Strict allowlists on relayed Zwift Core, ZwiftPower, and ZwiftRacing paths and query parameters.
- Same-origin checks (`Origin` and `Sec-Fetch-Site`) on `/api/*` routes.
- SSRF protections on FIT/fitnessData URLs and OAuth CIMD metadata fetches (HTTPS-only, host allowlists/private-IP blocks, redirect validation, no Bearer token forwarding to S3/CloudFront).
- Baseline HTTP security headers (`Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and `Strict-Transport-Security` over HTTPS) applied to all Worker and static asset responses.
- Per-isolate sliding-window rate limits on unauthenticated endpoints (`/oauth/register`, `/oauth/token`, `/oauth/revoke`, `/api/mcp/oauth/client-info`, `/api/zwift/auth/token`) and strict request body caps.

### Recommended Cloudflare Deployment Hardening (Self-Hosters & Maintainers)
1. **Set `MCP_TOKEN_PEPPER` as a Worker Secret** (never commit to `wrangler.jsonc`):
   ```bash
   npx wrangler secret put MCP_TOKEN_PEPPER
   ```
2. **Add Cloudflare WAF Rate Limiting Rules** in the Cloudflare Dashboard (*Security → WAF → Rate limiting rules*) for global multi-POP enforcement on:
   - `POST /oauth/register` (e.g., 10 req / 10 min per IP)
   - `POST /api/zwift/auth/token` (e.g., 20 req / 5 min per IP)
   - `GET /api/mcp/oauth/client-info` (e.g., 30 req / 5 min per IP)
   - `POST /oauth/token` & `POST /oauth/revoke` (e.g., 60 req / 5 min per IP)
3. **Keep `wrangler` and dependencies updated** via Dependabot and `npm audit`.
