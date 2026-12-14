// Discord OAuth2 (authorization code + PKCE) — the sanctioned replacement for
// the old "paste your account token" flow.
//
// Discord's Social SDK presence scope (`sdk.social_layer_presence`) includes
// `gateway.connect` + `identify` + `activities.write`, so this token can open
// the gateway and set the activity exactly like the self-bot path did — but it
// is a scoped grant the user approves in Discord and can revoke at any time.
//
// No client secret is involved: the Discord application is a PUBLIC client and
// the code exchange is protected by PKCE. Nothing here talks to a server of
// ours; the token only ever lives in SecureStore on the device.
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { DISCORD_APP_ID } from './config';
import { withDeadline } from './deadline';

// Required on Android for `openAuthSessionAsync` to resolve when the browser
// redirects back into the app. Harmless on iOS/web.
WebBrowser.maybeCompleteAuthSession();

const SESSION_KEY = 'miori_discord_oauth';
const AUTH_ENDPOINT = 'https://discord.com/oauth2/authorize';
const TOKEN_ENDPOINT = 'https://discord.com/api/oauth2/token';
const USER_ENDPOINT = 'https://discord.com/api/v10/users/@me';

/** Must match the redirect registered in the Discord Developer Portal, exactly
 * — single colon, no `//`, and the app's own ID in the scheme. */
export const OAUTH_REDIRECT_URI = `discord-${DISCORD_APP_ID}:/authorize/callback`;

/** Discord's Social SDK "default presence scopes". `identify` is already part
 * of `sdk.social_layer_presence`, but listing it is explicit and harmless. */
const SCOPES = ['openid', 'identify', 'sdk.social_layer_presence'];

const REQ_TIMEOUT = 12000;
const REFRESH_SKEW_MS = 60_000;

/** How long to wait for the browser to come back before saying so. Without
 * this the screen spun forever: a redirect that no installed app owns (Expo
 * Go, or a build whose scheme intent filter is missing) never settles
 * `openAuthSessionAsync`, and the user is left on "Connecting…" with no way
 * out but closing the whole screen. */
const AUTH_WAIT_MS = 180_000;

/** 64 symbols, so `byte & 63` is uniform (256 is divisible by 64). */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export interface OAuthSession {
  accessToken: string;
  refreshToken: string | null;
  /** Epoch ms. 0 means "unknown lifetime" — use it until a request says 401. */
  expiresAt: number;
}

export interface OAuthDiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

function randomString(length: number): string {
  const bytes = Crypto.getRandomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i] & 63];
  return out;
}

async function sha256Base64Url(value: string): Promise<string> {
  const b64 = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value, {
    encoding: Crypto.CryptoEncoding.BASE64,
  });
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Read `code`/`state`/`error` out of the redirect without trusting a URL
 * parser with the app's unusual `scheme:/path` form. */
function parseQuery(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  const q = url.indexOf('?');
  if (q < 0) return out;
  const hash = url.indexOf('#', q);
  const query = url.slice(q + 1, hash < 0 ? undefined : hash);
  for (const part of query.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const key = eq < 0 ? part : part.slice(0, eq);
    const value = eq < 0 ? '' : part.slice(eq + 1);
    try {
      out[decodeURIComponent(key)] = decodeURIComponent(value.replace(/\+/g, ' '));
    } catch {
      /* ignore a malformed pair */
    }
  }
  return out;
}

/** A token-endpoint refusal with the status kept, so the caller can tell a
 * dead grant (400/401 `invalid_grant`) from a transient one (network, 429,
 * 5xx). The body is never kept: a failed exchange can echo request details. */
class TokenHttpError extends Error {
  status: number;
  retryAfterMs: number;
  constructor(status: number, retryAfterMs = 0) {
    super(`Discord token request failed (${status})`);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

async function postForm(endpoint: string, params: Record<string, string>): Promise<any> {
  const body = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQ_TIMEOUT);
  try {
    // Raced, not only aborted: a stalled body after the headers would otherwise
    // leave the login screen on "Connecting…" for good. See `withDeadline`.
    const res = await withDeadline(
      fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body,
        signal: ctrl.signal,
      }),
      REQ_TIMEOUT,
      'Discord token request'
    );
    const text = await withDeadline(res.text(), REQ_TIMEOUT, 'Discord token request');
    if (!res.ok) {
      // Honour Discord's own wait when it sends one (429). `Retry-After` is in
      // seconds; the JSON body's `retry_after` is too, and is more precise.
      let retryAfterMs = 0;
      const header = res.headers.get('retry-after');
      if (header) retryAfterMs = Math.round(Number(header) * 1000) || 0;
      try {
        const body = JSON.parse(text);
        if (typeof body?.retry_after === 'number') {
          retryAfterMs = Math.round(body.retry_after * 1000);
        }
      } catch {
        /* no JSON body */
      }
      // Never log the body: a failed token exchange can echo request details.
      throw new TokenHttpError(res.status, retryAfterMs);
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

function toSession(body: any, fallbackRefresh: string | null = null): OAuthSession {
  const accessToken = String(body?.access_token ?? '');
  if (!accessToken) throw new Error('Discord did not return an access token');
  const expiresIn = Number(body?.expires_in ?? 0);
  return {
    accessToken,
    refreshToken: body?.refresh_token ? String(body.refresh_token) : fallbackRefresh,
    expiresAt: expiresIn > 0 ? Date.now() + expiresIn * 1000 : 0,
  };
}

// `undefined` = not read yet; `null` = read, nothing stored.
let memo: OAuthSession | null | undefined;

export async function getOAuthSession(): Promise<OAuthSession | null> {
  if (memo !== undefined) return memo;
  try {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    const parsed = raw ? (JSON.parse(raw) as OAuthSession) : null;
    memo =
      parsed && parsed.accessToken && typeof parsed.expiresAt === 'number' ? parsed : null;
  } catch {
    memo = null;
  }
  return memo;
}

export async function hasOAuthSession(): Promise<boolean> {
  return (await getOAuthSession()) !== null;
}

export async function saveOAuthSession(session: OAuthSession): Promise<void> {
  // A saved session is a working credential: forget the previous refusal.
  refreshDead = false;
  refreshRetryAt = 0;
  memo = session;
  try {
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
  } catch {
    /* the in-memory copy still works for this session */
  }
}

export async function clearOAuthSession(): Promise<void> {
  refreshDead = false;
  refreshRetryAt = 0;
  memo = null;
  try {
    await SecureStore.deleteItemAsync(SESSION_KEY);
  } catch {
    /* best-effort */
  }
}

// One refresh at a time. Presence frames can land in a burst, and without this
// every frame that saw an expired token would start its own refresh request.
let refreshing: Promise<string | null> | null = null;

/** Discord refused the refresh token outright (400/401 `invalid_grant`): the
 * grant is gone and only a new login can fix it. Without this flag every
 * presence frame re-POSTed to the token endpoint — a request storm that also
 * makes the 4004 the gateway reports harder to reach. */
let refreshDead = false;
/** Transient failure (network, 429, 5xx): the next attempt may run after this.
 * Longer for a 429 that names its own wait, capped so a day-long backoff from
 * a wrong header cannot freeze presence for the session. */
let refreshRetryAt = 0;
const REFRESH_BACKOFF_MS = 60_000;
const MAX_REFRESH_BACKOFF_MS = 5 * 60_000;

export async function getOAuthAccessToken(): Promise<string | null> {
  const session = await getOAuthSession();
  if (!session) return null;
  const stillFresh =
    session.expiresAt === 0 || session.expiresAt - REFRESH_SKEW_MS > Date.now();
  if (stillFresh) return session.accessToken;
  if (!session.refreshToken) return session.accessToken;

  // Both guards return the stale token instead of nothing: the caller then
  // makes its request, Discord answers 401/4004, and the UI names the cause.
  // Returning null here would blank presence with no explanation.
  if (refreshDead) return session.accessToken;
  if (Date.now() < refreshRetryAt) return session.accessToken;

  if (!refreshing) {
    const refreshToken = session.refreshToken;
    refreshing = (async () => {
      try {
        const body = await postForm(TOKEN_ENDPOINT, {
          client_id: DISCORD_APP_ID,
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        });
        const next = toSession(body, refreshToken);
        await saveOAuthSession(next);
        return next.accessToken;
      } catch (e) {
        const err = e as { status?: number; retryAfterMs?: number };
        if (err?.status === 400 || err?.status === 401) {
          // `invalid_grant`: the refresh token is revoked, used, or expired.
          refreshDead = true;
        } else {
          refreshRetryAt =
            Date.now() +
            Math.min(
              MAX_REFRESH_BACKOFF_MS,
              Math.max(REFRESH_BACKOFF_MS, err?.retryAfterMs ?? 0)
            );
        }
        // Keep the expired token: the caller's request will 401 and the UI can
        // ask the user to reconnect. Rejecting here would silently blank
        // presence instead of surfacing "log in again".
        return session.accessToken;
      } finally {
        refreshing = null;
      }
    })();
  }
  return refreshing;
}

export async function fetchOAuthUser(accessToken: string): Promise<OAuthDiscordUser> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQ_TIMEOUT);
  try {
    const res = await withDeadline(
      fetch(USER_ENDPOINT, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        signal: ctrl.signal,
      }),
      REQ_TIMEOUT,
      'Discord user request'
    );
    if (res.status === 401) throw new Error('Discord authorization expired — connect again');
    if (res.status === 429) throw new Error('Discord rate limit — try again in a moment');
    if (!res.ok) throw new Error(`Discord user request failed (${res.status})`);
    const json = (await res.json()) as OAuthDiscordUser;
    if (!json?.id) throw new Error('Discord did not return a user');
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The full "Connect Discord" flow: open the authorization page in the browser
 * (or the Discord app), wait for the redirect, verify state, exchange the code,
 * and return the authorized user. The session is persisted before returning.
 */
export async function connectDiscordOAuth(): Promise<OAuthDiscordUser> {
  const verifier = randomString(64);
  const state = randomString(32);
  const challenge = await sha256Base64Url(verifier);

  const url =
    `${AUTH_ENDPOINT}?client_id=${encodeURIComponent(DISCORD_APP_ID)}` +
    `&response_type=code` +
    `&redirect_uri=${encodeURIComponent(OAUTH_REDIRECT_URI)}` +
    `&scope=${encodeURIComponent(SCOPES.join(' '))}` +
    `&state=${encodeURIComponent(state)}` +
    `&code_challenge=${encodeURIComponent(challenge)}` +
    `&code_challenge_method=S256` +
    // Always show the consent screen, so "switch account" actually gives the
    // user the account picker instead of silently reusing the last grant.
    `&prompt=consent`;

  let timer: ReturnType<typeof setTimeout> | null = null;
  const waitLimit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error('Discord did not send you back to Miori. Close the browser and try again.')
        ),
      AUTH_WAIT_MS
    );
  });
  let result: Awaited<ReturnType<typeof WebBrowser.openAuthSessionAsync>>;
  try {
    result = await Promise.race([
      WebBrowser.openAuthSessionAsync(url, OAUTH_REDIRECT_URI),
      waitLimit,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (result.type !== 'success' || !result.url) {
    throw new Error('Discord sign-in was cancelled');
  }

  const params = parseQuery(result.url);
  if (params.error) {
    throw new Error(params.error_description || params.error);
  }
  if (params.state !== state) {
    throw new Error('Discord sign-in state mismatch — try again');
  }
  const code = params.code;
  if (!code) throw new Error('Discord did not return an authorization code');

  const body = await postForm(TOKEN_ENDPOINT, {
    client_id: DISCORD_APP_ID,
    grant_type: 'authorization_code',
    code,
    redirect_uri: OAUTH_REDIRECT_URI,
    code_verifier: verifier,
  });

  const session = toSession(body);
  await saveOAuthSession(session);
  return fetchOAuthUser(session.accessToken);
}

/**
 * Give the grant back to Discord. Revoking the refresh token is what actually
 * kills the authorization (the access token alone would just expire); the
 * access token is revoked too so nothing can use the copy still in memory.
 * Best-effort: local state is cleared by the caller regardless.
 */
export async function revokeOAuthSession(): Promise<void> {
  const session = await getOAuthSession();
  if (!session) return;
  const revoke = (token: string, hint: string) =>
    postForm('https://discord.com/api/oauth2/token/revoke', {
      client_id: DISCORD_APP_ID,
      token,
      token_type_hint: hint,
    }).catch(() => undefined);
  if (session.refreshToken) await revoke(session.refreshToken, 'refresh_token');
  await revoke(session.accessToken, 'access_token');
}
