import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';

interface OAuthClientInfoResponse {
  configured: boolean;
  clientId?: string;
  clientName?: string;
  redirectUri?: string;
  redirectOrigin?: string;
  scope?: string;
  resource?: string;
  state?: string;
  error?: string;
  message?: string;
}

export default function OAuthAuthorizePage() {
  const [searchParams] = useSearchParams();
  const queryString = searchParams.toString();
  const { loading: authLoading, profile, login, logout, getTokenSet } = useAuth();

  const [checkingClient, setCheckingClient] = useState(true);
  const [clientInfo, setClientInfo] = useState<{
    clientId: string;
    clientName: string;
    redirectUri: string;
    redirectOrigin: string;
    scope: string;
    resource: string;
    state?: string;
  } | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [approveBusy, setApproveBusy] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/mcp/oauth/client-info?${queryString}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as OAuthClientInfoResponse | null;
        if (cancelled) return;
        if (
          res.ok &&
          data?.configured &&
          data.clientId &&
          data.clientName &&
          data.redirectUri &&
          data.redirectOrigin &&
          data.scope &&
          data.resource
        ) {
          setClientInfo({
            clientId: data.clientId,
            clientName: data.clientName,
            redirectUri: data.redirectUri,
            redirectOrigin: data.redirectOrigin,
            scope: data.scope,
            resource: data.resource,
            state: data.state,
          });
          setClientError(null);
        } else {
          setClientInfo(null);
          setClientError(
            data?.message ?? 'Invalid or incomplete OAuth authorization request.',
          );
        }
      })
      .catch(() => {
        if (cancelled) return;
        setClientInfo(null);
        setClientError('Unable to validate this OAuth authorization request.');
      })
      .finally(() => {
        if (!cancelled) setCheckingClient(false);
      });

    return () => {
      cancelled = true;
    };
  }, [queryString]);

  async function handleZwiftLogin(e: FormEvent) {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      await login(email.trim(), password);
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleApprove() {
    if (!clientInfo) return;
    setApproveBusy(true);
    setApproveError(null);
    try {
      const tokenSet = await getTokenSet();
      const res = await fetch('/api/mcp/oauth/approve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenSet.accessToken}`,
        },
        body: JSON.stringify({
          refreshToken: tokenSet.refreshToken,
          expiresAt: tokenSet.expiresAt,
          clientId: clientInfo.clientId,
          redirectUri: clientInfo.redirectUri,
          codeChallenge: searchParams.get('code_challenge'),
          codeChallengeMethod: searchParams.get('code_challenge_method'),
          scope: clientInfo.scope,
          state: clientInfo.state,
          resource: clientInfo.resource,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        redirectTo?: string;
        message?: string;
      } | null;
      if (!res.ok || !data?.redirectTo) {
        throw new Error(data?.message ?? 'Failed to approve MCP authorization.');
      }
      window.location.assign(data.redirectTo);
    } catch (err) {
      setApproveError(
        err instanceof Error ? err.message : 'Failed to complete authorization.',
      );
      setApproveBusy(false);
    }
  }

  function handleDeny() {
    if (!clientInfo) return;
    const url = new URL(clientInfo.redirectUri);
    url.searchParams.set('error', 'access_denied');
    url.searchParams.set('error_description', 'User denied authorization.');
    url.searchParams.set('iss', window.location.origin);
    if (clientInfo.state) {
      url.searchParams.set('state', clientInfo.state);
    }
    window.location.assign(url.toString());
  }

  const riderDisplayName = profile
    ? [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim() ||
      `Rider ${profile.id}`
    : '';

  const inputClass =
    'w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-base text-slate-100 focus:outline-none focus:border-accent';

  return (
    <main className="min-h-dvh flex items-center justify-center p-4 bg-slate-950 text-slate-100">
      <div className="w-full max-w-md space-y-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7 shadow-2xl space-y-5">
          <div className="space-y-1">
            <p className="text-[11px] font-bold uppercase tracking-wider text-accent-text">
              Zwift Victims MCP · OAuth 2.1
            </p>
            <h1 className="text-xl sm:text-2xl font-extrabold text-white">
              Authorize AI Client
            </h1>
          </div>

          {checkingClient || authLoading ? (
            <div className="py-6 text-center space-y-2">
              <p className="text-sm text-slate-300">Validating authorization request…</p>
            </div>
          ) : clientError || !clientInfo ? (
            <div className="space-y-4">
              <div
                role="alert"
                className="rounded-xl border border-red-500/40 bg-red-500/10 p-3.5 text-sm text-red-200 leading-relaxed"
              >
                {clientError ?? 'Invalid OAuth authorization request.'}
              </div>
              <Link
                to="/"
                className="inline-flex w-full items-center justify-center rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-bold text-slate-200 hover:border-accent/60 hover:text-accent-text transition-colors"
              >
                Return to Zwift Victims
              </Link>
            </div>
          ) : !profile ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3.5 space-y-1">
                <p className="text-xs font-bold text-slate-200 break-words">
                  {clientInfo.clientName}
                </p>
                <p className="text-[11px] text-slate-400 break-all">
                  Callback: <code className="text-slate-300">{clientInfo.redirectOrigin}</code>
                </p>
                <p className="text-xs text-slate-300 pt-1">
                  Sign in with your Zwift account to review and approve read-only MCP access.
                </p>
              </div>

              <form onSubmit={handleZwiftLogin} className="space-y-3.5">
                <label className="block space-y-1 text-sm text-slate-300">
                  Zwift email
                  <input
                    className={inputClass}
                    type="email"
                    autoComplete="username"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
                <label className="block space-y-1 text-sm text-slate-300">
                  Password
                  <input
                    className={inputClass}
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
                {loginError && (
                  <p role="alert" className="text-sm text-red-400">
                    {loginError}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={loginBusy}
                  className="w-full rounded-xl bg-accent hover:bg-accent-hover transition-colors py-2.5 text-sm font-extrabold text-accent-foreground disabled:opacity-60"
                >
                  {loginBusy ? 'Signing in…' : 'Sign in to Continue'}
                </button>
              </form>

              <button
                type="button"
                onClick={handleDeny}
                className="w-full rounded-xl border border-slate-700 bg-slate-950/80 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
              >
                Cancel &amp; Return to {clientInfo.clientName}
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-3.5 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Requesting App
                    </p>
                    <p className="text-base font-extrabold text-white break-words">
                      {clientInfo.clientName}
                    </p>
                    <p className="text-[11px] text-slate-400 break-all">
                      Redirects to <code className="text-slate-300">{clientInfo.redirectOrigin}</code>
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full border border-accent/40 bg-accent/15 px-2.5 py-0.5 text-[11px] font-bold text-accent-text">
                    {clientInfo.scope}
                  </span>
                </div>

                <div className="border-t border-slate-800 pt-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] text-slate-400">Signed in as</p>
                    <p className="text-xs font-bold text-slate-100 truncate">
                      {riderDisplayName} <span className="text-slate-400">#{profile.id}</span>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={logout}
                    className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:text-white"
                  >
                    Switch account
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3.5 space-y-2 text-xs text-slate-300">
                <p className="font-bold text-slate-100">Read-only access granted:</p>
                <ul className="list-disc list-inside space-y-1 text-slate-300">
                  <li>Your Zwift activities, metadata, and race results</li>
                  <li>Resampled / per-second FIT &amp; telemetry streams</li>
                  <li>Power curve, ZwiftRacing rankings, and intervals</li>
                </ul>
                <p className="text-[11px] text-slate-400 pt-1 leading-relaxed">
                  Your Zwift session is stored encrypted on this app&apos;s server so the connected
                  client can query Zwift on your behalf. Revoke access anytime under{' '}
                  <strong className="text-slate-200">Connect AI / MCP</strong>.
                </p>
              </div>

              {approveError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200"
                >
                  {approveError}
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={approveBusy}
                  onClick={() => void handleApprove()}
                  className="flex-1 rounded-xl bg-accent hover:bg-accent-hover transition-colors px-4 py-2.5 text-sm font-extrabold text-accent-foreground disabled:opacity-60"
                >
                  {approveBusy ? 'Authorizing…' : 'Approve & Connect'}
                </button>
                <button
                  type="button"
                  disabled={approveBusy}
                  onClick={handleDeny}
                  className="sm:w-32 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-bold text-slate-300 hover:bg-slate-800 disabled:opacity-60"
                >
                  Deny
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
