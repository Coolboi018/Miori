// Rich-presence artwork.
//
// WHY A RAW URL IS NOT ENOUGH (14 Dec, device report: "the card shows the app
// logo on home and is blank on every screen that sets a poster").
//
// `assets.large_image` needs a DISCORD asset, not a picture URL. The gateway
// will echo back whatever string you send, but the clients only draw a value
// that is one of:
//   - an uploaded app asset key (`goofy-icon`), or
//   - a media-proxy asset, `mp:<path>`.
// A bare `https://…` URL is neither, so Discord keeps the slot empty (or shows
// the application icon when there is no slot at all). Nothing errors anywhere,
// which is why this looked like a build problem.
//
// The documented way to turn a URL into a media-proxy asset is
// `POST /applications/<app id>/external-assets` with `{ urls: [url] }`. It
// answers `{ url, external_asset_path }` per URL, and `mp:` + that path is the
// `large_image` value the clients render. This is what the older build did.
// It was removed when the login became an OAuth grant, on the theory that the
// endpoint needs the APPLICATION's credential — it does not: a user grant's
// `Bearer` token is accepted (the same call is how other RPC apps show
// dynamic art), and the legacy account token works too.
//
// Cost control, because this now costs one request per NEW poster:
//   - every resolved URL is cached on disk for good (200 entries), so a poster
//     is registered once across launches;
//   - a refused URL is remembered in memory for ten minutes, so a card that
//     updates every few seconds cannot turn a refusal into a request storm;
//   - `https` only, and at most 256 characters, which is the endpoint's own
//     limit. `http://` is upgraded rather than dropped.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { DISCORD_APP_ID } from './config';
import { withDeadline } from './deadline';

const STORE_KEY = 'miori:presence-art.v2';
const CACHE_MAX = 200;
/** The endpoint's documented URL limit. Longer values are refused unread. */
const URL_MAX = 256;
const REQ_TIMEOUT = 8000;
/** How long a refused URL is skipped before asking again. */
const REFUSED_TTL = 10 * 60 * 1000;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/** `https` // URL -> `mp:<path>` asset key. */
const assets = new Map<string, string>();
/** URL -> the moment Discord refused it. In memory only. */
const refused = new Map<string, number>();

let loaded: Promise<void> | null = null;
let writeTimer: ReturnType<typeof setTimeout> | null = null;

function ensureLoaded(): Promise<void> {
  if (!loaded) {
    loaded = AsyncStorage.getItem(STORE_KEY)
      .then((raw) => {
        if (!raw) return;
        const entries = JSON.parse(raw) as Array<[string, string]>;
        for (const [url, key] of entries) {
          if (typeof url === 'string' && typeof key === 'string') assets.set(url, key);
        }
      })
      .catch(() => {
        /* unreadable — every poster is simply registered again */
      });
  }
  return loaded;
}

function schedulePersist(): void {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    while (assets.size > CACHE_MAX) {
      const oldest = assets.keys().next();
      if (oldest.done) break;
      assets.delete(oldest.value);
    }
    void AsyncStorage.setItem(STORE_KEY, JSON.stringify([...assets.entries()])).catch(() => {});
  }, 800);
}

/** Forget everything — Settings → Data → clear everything. */
export async function clearPresenceArtCache(): Promise<void> {
  assets.clear();
  refused.clear();
  await AsyncStorage.removeItem(STORE_KEY).catch(() => {});
}

/**
 * `https` only, upgraded from `http` where a host serves both. Anything else is
 * not a picture URL and is refused.
 */
function normalize(remoteUrl?: string): string | null {
  if (!remoteUrl) return null;
  const url = remoteUrl.startsWith('http://')
    ? `https://${remoteUrl.slice('http://'.length)}`
    : remoteUrl;
  if (!url.startsWith('https://')) return null;
  if (url.length > URL_MAX) return null;
  return url;
}

/**
 * What one registration attempt produced.
 *
 * `refused` and `error` are NOT the same thing, and conflating them was a bug
 * in the first cut of this file: a phone that was briefly offline (or behind a
 * captive portal) had its poster written off for ten minutes, so the art stayed
 * missing long after the network came back. Only a REFUSAL is remembered;
 * a failed request simply does not resolve and the next frame tries again.
 */
type RegisterResult = { key: string } | 'refused' | 'error';

/** One attempt per URL at a time — two screens can ask for the same poster. */
const inflight = new Map<string, Promise<string | null>>();

/**
 * THE ENDPOINT IS NOT DOCUMENTED WITH A BUDGET, so behave as if it has one.
 *
 * Two guards, both about not being the app Discord throttles:
 *  - at least 750 ms between two registrations, so a fast walk through details
 *    pages is a trickle rather than a burst;
 *  - a 429 stops ALL registrations for the wait Discord names (default 60 s,
 *    capped at 5 min). Frames just go out without art meanwhile, which is
 *    cheaper than a token that gets refused for longer.
 */
const MIN_REGISTER_GAP = 750;
const MAX_RATE_BACKOFF = 5 * 60_000;
let lastRegisterAt = 0;
let rateLimitedUntil = 0;

async function spaceOut(): Promise<void> {
  const wait = MIN_REGISTER_GAP - (Date.now() - lastRegisterAt);
  if (wait > 0) await new Promise<void>((r) => setTimeout(r, wait));
  lastRegisterAt = Date.now();
}

async function register(url: string, auth: string): Promise<RegisterResult> {
  await spaceOut();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQ_TIMEOUT);
  try {
    // The abort frees the socket; the race guarantees this SETTLES even if the
    // body stream stalls after the headers (see `withDeadline`). Without it a
    // wedged request would hold this poster's in-flight entry for the session.
    const res = await withDeadline(fetch(
      `https://discord.com/api/v9/applications/${DISCORD_APP_ID}/external-assets`,
      {
        method: 'POST',
        headers: {
          Authorization: auth,
          'Content-Type': 'application/json',
          'User-Agent': UA,
        },
        body: JSON.stringify({ urls: [url] }),
        signal: ctrl.signal,
      }),
      REQ_TIMEOUT,
      'Discord artwork request'
    );
    // 429 IS NOT A REFUSAL. A throttle means "come back later", so the URL is
    // not written off — and every registration waits for the window Discord
    // names. A 5xx is the same story (their side, not the URL).
    if (res.status === 429) {
      let waitMs = 60_000;
      try {
        const body = (await res.json()) as { retry_after?: number };
        if (typeof body?.retry_after === 'number') waitMs = body.retry_after * 1000;
      } catch {
        /* no body, no hint — 60 s */
      }
      rateLimitedUntil = Date.now() + Math.min(MAX_RATE_BACKOFF, Math.max(30_000, waitMs));
      return 'error';
    }
    if (res.status >= 500) return 'error';
    if (!res.ok) return 'refused';
    const json = (await res.json()) as unknown;
    // Both shapes are in the wild: a bare array, and `{ external_assets: [] }`.
    const list = Array.isArray(json)
      ? (json as Array<{ url?: string; external_asset_path?: string }>)
      : ((json as { external_assets?: Array<{ url?: string; external_asset_path?: string }> })
          ?.external_assets ?? []);
    const row = list.find((r) => r?.external_asset_path) ?? null;
    if (!row?.external_asset_path) return 'refused';
    const path = row.external_asset_path;
    return { key: path.startsWith('mp:') ? path : `mp:${path}` };
  } catch {
    return 'error';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The `large_image` value for a poster URL: a cached `mp:` key when we have one,
 * otherwise the freshly registered one.
 *
 * Returns the plain URL if the registration did not answer at all (no network,
 * no credential), because a card with a URL is no worse than it was, and it
 * starts working the moment a later frame registers it. A URL Discord
 * REFUSED returns null instead: an empty slot falls back to the app icon, which
 * is honest, where an unresolved URL leaves a hole.
 *
 * `auth` is the `Authorization` value the gateway uses (`Bearer <access>` for
 * the OAuth grant, the bare account token for the legacy path). Omitted, this
 * degrades to the URL-only behaviour.
 */
export async function resolveArt(
  remoteUrl?: string,
  auth?: string | null
): Promise<string | null> {
  const url = normalize(remoteUrl);
  if (!url) return null;
  await Promise.race([ensureLoaded(), new Promise<void>((r) => setTimeout(r, 1500))]);

  const cached = assets.get(url);
  if (cached) return cached;

  const deniedAt = refused.get(url);
  if (deniedAt && Date.now() - deniedAt < REFUSED_TTL) return null;

  if (!auth) return url;
  // Discord asked us to wait. The card keeps its text; only the picture waits.
  if (Date.now() < rateLimitedUntil) return url;

  const running = inflight.get(url);
  if (running) return running;

  const attempt = (async (): Promise<string | null> => {
    const result = await register(url, auth);
    if (result === 'refused') {
      refused.set(url, Date.now());
      return null;
    }
    if (result === 'error') return url;
    assets.set(url, result.key);
    refused.delete(url);
    schedulePersist();
    return result.key;
  })();
  inflight.set(url, attempt);
  try {
    return await attempt;
  } finally {
    inflight.delete(url);
  }
}
