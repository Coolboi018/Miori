// Episode fill-in from ani.zip — the second provider, after Kitsu.
//
// ONE REQUEST PER TITLE, AND ONLY WHEN KITSU LEFT A HOLE.
//
// ani.zip's `/mappings?anilist_id=…` answers with the whole episode map for a
// title in one JSON body (title, still, synopsis, runtime, TVDB ids). There is
// no per-episode endpoint to pay for, and no paging: the screens call this only
// when one of the episode rows they are about to draw still has no still after
// Kitsu answered. A title Kitsu fully illustrated costs zero requests here; a
// title ani.zip does not know (404) is remembered for a day so it is not asked
// again every time a page opens.
//
// WHY THIS IS NOT JUST ADDED TO kitsuEpisodes.ts. Kitsu's pacing is per IP and
// tied to its own 20-per-page requests; ani.zip is a different host with a
// different budget (none published) and much larger bodies — One Piece is
// ~1.8 MB. Sharing Kitsu's gate would let a slow ani.zip download hold up
// Kitsu's 8-second requests behind it. So it has its own gate, its own pause
// and its own disk store.
//
// PROTECTIONS (all of them matter on a community API with no documented limit):
//   - ONE REQUEST AT A TIME. A serial promise chain spaces requests by
//     `MIN_GAP_MS` (1.2 s). Nothing here needs to be faster: the answer is a
//     whole title and is cached for a day.
//   - SINGLE FLIGHT PER TITLE. Two screens / two visible-page changes asking
//     for the same title join the same promise.
//   - PER-TITLE COOLDOWN after any failure, so a dead title is not retried on
//     every row render.
//   - PROVIDER-WIDE PAUSE on 429/503, honouring `Retry-After` (capped 5 min),
//     checked inside the gate as well as before queueing.
//   - HARD DEADLINE, headers AND body, that REJECTS on its own (RN fetch can
//     ignore an abort after headers arrive) and a body-size ceiling before
//     parsing. A hung request can never wedge the chain.
//   - NEGATIVE CACHE: a 404 or an empty episode map is stored as an entry with
//     no episodes, so the title is not re-asked while the entry is fresh.
//   - FRESHNESS: entries are fresh for 24 h. Stale entries still draw (peek is
//     synchronous) and a later call refreshes them once; a failed refresh
//     keeps the old copy and does not erase it.
//   - DISK: one AsyncStorage key, trimmed to the fields the app draws (a 1.8 MB
//     One Piece payload becomes a few hundred KB), capped at `CACHE_MAX` titles
//     with oldest-first eviction, written with a 500 ms debounce.
//
// NEVER THROWS to a screen. Every failure resolves to "no ani.zip data", which
// is the number chip that was already there before this module existed.

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { KitsuEpisodeMeta, KitsuRateStatus } from './kitsuEpisodes';
import { parseAniZipPayload, type AniZipParse } from './anizipMeta';

const API = 'https://api.ani.zip/mappings';
const STORE_KEY = 'miori:anizip-episodes.v1';
const CACHE_MAX = 120;
/** A cached title is fresh for a day; after that it is refreshed once. */
export const TTL_MS = 24 * 60 * 60_000;
/** Minimum gap between requests to ani.zip. */
export const MIN_GAP_MS = 1_200;
/** One request's hard deadline, headers and body. */
export const REQUEST_TIMEOUT_MS = 20_000;
/** Body ceiling before JSON.parse (One Piece is ~1.8 MB; this is far above). */
export const MAX_BODY_CHARS = 8_000_000;
/** A failed title cools down for this long. */
const TITLE_COOLDOWN_MS = 60_000;
/** Provider-wide pause on 429/503 when no Retry-After is sent. */
const GLOBAL_PAUSE_MS = 60_000;
/** Retry-After is capped so the app cannot look permanently broken. */
const MAX_PAUSE_MS = 5 * 60_000;

export interface AniZipArtwork {
  /** 16:9 series Fanart, used when AniList has no banner image. */
  fanart: string | null;
}

interface Entry {
  /** When the data was fetched, ms. Freshness + eviction use it. */
  at: number;
  /** Bumped on every write/load so a memo keyed on it re-runs. */
  version: number;
  episodes: Record<number, KitsuEpisodeMeta>;
  art: AniZipArtwork;
}

const cache = new Map<number, Entry>();
/** Titles currently on the wire, so duplicate callers join instead of queueing. */
const inflight = new Map<number, Promise<void>>();
const cooldownUntil = new Map<number, number>();
let pausedUntil = 0;
let nextVersion = 1;

let loaded: Promise<void> | null = null;
let chain: Promise<unknown> = Promise.resolve();
let lastAt = 0;
let writeTimer: ReturnType<typeof setTimeout> | null = null;

/** Requests that actually went on the wire in the last minute + what happened last. */
const RATE_WINDOW_MS = 60_000;
const sentAt: number[] = [];
let lastOutcome = 'nothing asked yet';

function noteSent(): void {
  const now = Date.now();
  sentAt.push(now);
  const cutoff = now - RATE_WINDOW_MS;
  while (sentAt.length > 0 && sentAt[0] < cutoff) sentAt.shift();
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function pauseRemaining(): number {
  return Math.max(0, pausedUntil - Date.now());
}

function retryAfterOf(res: Response): number {
  const raw = res.headers.get('retry-after');
  if (!raw) return 0;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, MAX_PAUSE_MS);
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.max(0, Math.min(when - Date.now(), MAX_PAUSE_MS)) : 0;
}

function pauseAll(res: Response): void {
  const pause = retryAfterOf(res) || GLOBAL_PAUSE_MS;
  pausedUntil = Math.max(pausedUntil, Date.now() + pause);
}

function isFresh(entry: Entry, now = Date.now()): boolean {
  return now - entry.at <= TTL_MS;
}

/**
 * Run one request under a hard deadline that REJECTS on its own.
 *
 * Same lesson as `kitsuEpisodes.ts`: an abort signal alone is not a timeout in
 * React Native, and a body read that never settles would hold the serial gate
 * forever. `Promise.race` makes the caller move on; the abort is still passed
 * so the socket is released when it works.
 */
async function withDeadline<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new Error('ani.zip request timed out'));
    }, REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([run(ctrl.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Serialise every request through one gate with a minimum gap. */
function gated<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const pause = pauseRemaining();
    if (pause > 0) throw new Error(`ani.zip paused for ${Math.ceil(pause / 1000)}s`);
    const wait = MIN_GAP_MS - (Date.now() - lastAt);
    if (wait > 0) await sleep(wait);
    noteSent();
    try {
      return await task();
    } finally {
      lastAt = Date.now();
    }
  });
  chain = Promise.race([
    run.then(
      () => undefined,
      () => undefined
    ),
    sleep(REQUEST_TIMEOUT_MS * 2),
  ]);
  return run;
}

/** Write an entry and bump the version the screens memoise on. */
function commit(anilistId: number, parsed: AniZipParse): void {
  const prev = cache.get(anilistId);
  cache.delete(anilistId);
  cache.set(anilistId, {
    at: Date.now(),
    version: Math.max(nextVersion++, (prev?.version ?? 0) + 1),
    episodes: parsed.meta,
    art: { fanart: parsed.fanart },
  });
  schedulePersist();
}

async function fetchTitle(anilistId: number): Promise<void> {
  if (pauseRemaining() > 0) return;
  const cool = cooldownUntil.get(anilistId) ?? 0;
  if (cool > Date.now()) return;

  try {
    const result = await gated(() =>
      withDeadline(async (signal) => {
        const res = await fetch(`${API}?anilist_id=${encodeURIComponent(String(anilistId))}`, {
          headers: { Accept: 'application/json' },
          signal,
        });
        if (!res.ok) return { res, json: null as unknown, tooBig: false };
        const text = await res.text();
        if (text.length > MAX_BODY_CHARS) {
          return { res, json: null as unknown, tooBig: true };
        }
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        return { res, json, tooBig: false };
      })
    );
    const { res, json, tooBig } = result;

    if (res.status === 429 || res.status === 503) {
      pauseAll(res);
      cooldownUntil.set(anilistId, Date.now() + TITLE_COOLDOWN_MS);
      lastOutcome = `refused (${res.status})`;
      return;
    }
    if (res.status === 404) {
      // The title is not in ani.zip. Remember that for the freshness window
      // instead of asking on every page open; an older entry is left alone so
      // a transient 404 cannot wipe art that already drew.
      if (!cache.has(anilistId)) {
        commit(anilistId, { meta: {}, rows: 0, withArt: 0, fanart: null });
      }
      lastOutcome = 'no entry (404)';
      return;
    }
    if (tooBig) {
      cooldownUntil.set(anilistId, Date.now() + TITLE_COOLDOWN_MS);
      lastOutcome = 'response too large';
      return;
    }
    if (!res.ok) {
      cooldownUntil.set(anilistId, Date.now() + TITLE_COOLDOWN_MS);
      lastOutcome = `HTTP ${res.status}`;
      return;
    }
    if (json == null) {
      cooldownUntil.set(anilistId, Date.now() + TITLE_COOLDOWN_MS);
      lastOutcome = 'invalid JSON';
      return;
    }
    const parsed = parseAniZipPayload(json);
    // An empty parse is still an answer (the title exists in ani.zip but has no
    // usable episodes), remembered for the freshness window. A malformed body
    // on an already-working title keeps the old copy.
    if (!parsed.rows && cache.has(anilistId)) {
      cooldownUntil.set(anilistId, Date.now() + TITLE_COOLDOWN_MS);
      lastOutcome = 'empty episode map';
      return;
    }
    commit(anilistId, parsed);
    lastOutcome = `ok · ${parsed.rows} rows, ${parsed.withArt} with art`;
  } catch {
    // Network error, deadline, pause: cool the title down and keep any stale
    // copy. Never rethrown — callers only ever need "it did not arrive".
    cooldownUntil.set(anilistId, Date.now() + TITLE_COOLDOWN_MS);
    lastOutcome = 'request failed';
  }
}

/**
 * Make sure this title's ani.zip data has been asked for once.
 *
 * Resolves when the title is cached (fresh) or the attempt is over. Never
 * rejects. The episode numbers are accepted for call-site symmetry with Kitsu;
 * ani.zip answers the whole title at once, so the module never asks for a
 * subset or pages through anything.
 */
export async function resolveAniZipEpisodes(
  anilistId: number,
  _episodeNumbers?: readonly number[]
): Promise<void> {
  if (!Number.isFinite(anilistId) || anilistId <= 0) return;
  // Bounded storage read: a hung disk read must not hold a screen's artwork.
  await Promise.race([ensureLoaded(), sleep(2_000)]);
  const hit = cache.get(anilistId);
  if (hit && isFresh(hit)) return;
  if (pauseRemaining() > 0) return;
  const cool = cooldownUntil.get(anilistId) ?? 0;
  if (cool > Date.now()) return;

  const running = inflight.get(anilistId);
  if (running) return running;

  let job: Promise<void>;
  job = fetchTitle(anilistId).finally(() => {
    if (inflight.get(anilistId) === job) inflight.delete(anilistId);
  });
  inflight.set(anilistId, job);
  return job;
}

/** Cached metadata for a title, or null when nothing has been fetched. */
export function peekAniZipEpisodes(
  anilistId: number
): Record<number, KitsuEpisodeMeta> | null {
  const hit = cache.get(anilistId);
  if (!hit) return null;
  return Object.keys(hit.episodes).length ? hit.episodes : null;
}

/** Bumped whenever this title's entry lands or is restored from disk. */
export function anizipEpisodeVersion(anilistId: number): number {
  return cache.get(anilistId)?.version ?? 0;
}

/** Cached series artwork for a title, or null when nothing was fetched. */
export function peekAniZipArt(anilistId: number): AniZipArtwork | null {
  return cache.get(anilistId)?.art ?? null;
}

function ensureLoaded(): Promise<void> {
  if (!loaded) {
    loaded = AsyncStorage.getItem(STORE_KEY)
      .then((raw) => {
        if (!raw) return;
        const entries = JSON.parse(raw) as Array<[
          number,
          { at: number; episodes: Record<number, KitsuEpisodeMeta>; art?: AniZipArtwork }
        ]>;
        if (!Array.isArray(entries)) return;
        for (const item of entries) {
          if (!Array.isArray(item) || item.length < 2) continue;
          const id = Number(item[0]);
          const body = item[1];
          if (!Number.isFinite(id) || id <= 0 || !body || typeof body !== 'object') continue;
          const at = Number(body.at);
          const episodes = body.episodes;
          if (!Number.isFinite(at) || !episodes || typeof episodes !== 'object') continue;
          const fanart =
            body.art && typeof body.art.fanart === 'string' && /^https:\/\//i.test(body.art.fanart)
              ? body.art.fanart
              : null;
          cache.set(id, {
            at,
            version: nextVersion++,
            episodes: episodes as Record<number, KitsuEpisodeMeta>,
            art: { fanart },
          });
        }
      })
      .catch(() => {
        /* corrupt or unavailable — the lookups simply happen again */
      });
  }
  return loaded;
}

function schedulePersist(): void {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    if (cache.size > CACHE_MAX) {
      const excess = cache.size - CACHE_MAX;
      let dropped = 0;
      for (const key of cache.keys()) {
        cache.delete(key);
        if (++dropped >= excess) break;
      }
    }
    const rows = [...cache.entries()].map(([id, e]) => [
      id,
      { at: e.at, episodes: e.episodes, art: e.art },
    ]);
    void AsyncStorage.setItem(STORE_KEY, JSON.stringify(rows)).catch(() => {});
  }, 500);
}

/** Wipe the persisted ani.zip metadata. Settings → Clear everything uses this. */
export async function clearAniZipEpisodeCache(): Promise<void> {
  cache.clear();
  inflight.clear();
  cooldownUntil.clear();
  pausedUntil = 0;
  sentAt.length = 0;
  lastOutcome = 'nothing asked yet';
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  await AsyncStorage.removeItem(STORE_KEY).catch(() => {});
}

/**
 * What the ani.zip fallback is doing, for Settings → Storage & Data → Diagnostics.
 *
 * Same shape as `KitsuRateStatus` so the screen draws both rows the same way.
 */
export function anizipRateStatus(): KitsuRateStatus {
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;
  while (sentAt.length > 0 && sentAt[0] < cutoff) sentAt.shift();
  let rows = 0;
  let withArt = 0;
  for (const entry of cache.values()) {
    for (const row of Object.values(entry.episodes)) {
      rows += 1;
      if (row.poster) withArt += 1;
    }
  }
  return {
    usedInWindow: sentAt.length,
    perSecond: Math.floor(1000 / MIN_GAP_MS),
    nextSlotMs: Math.max(0, MIN_GAP_MS - (now - lastAt)),
    pausedForMs: pauseRemaining(),
    titles: cache.size,
    rows,
    withArt,
    last: lastOutcome,
  };
}
