/**
 * The resolved episode, kept for a few minutes — the return trip.
 *
 * THE REPORT (21 Nov): open an episode, go back to the details page, tap the
 * SAME episode again, and the player paid for the whole resolve a second time —
 * every extension's catalogue lookup, mapping probe, token mint and playlist
 * fetch — for a list that had worked seconds earlier. A navigation is not a
 * fresh attempt, and real players do not treat it as one.
 *
 * WHAT IS CACHED, AND WHY IT IS SAFE. The rows `resolveEpisode` returns are
 * signed URLs, not eternal ones (the Katana/Bingr token class lives about half
 * an hour), so a cache with no expiry would eventually hand the player a dead
 * URL and *look* like a broken app. Two rules bound it:
 *
 *   1. `CACHE_TTL_MS` (15 min) sits comfortably inside the shortest signed-URL
 *      life this app knows about, so a hit is almost always a live URL.
 *   2. A cache is a HINT, never a verdict. Every source keeps its `refresh()`
 *      hook — the failover walk re-mints before it hops — and a walk that runs
 *      out of sources ends in `load({ fresh: true })`, which ignores this cache
 *      and re-resolves from scratch. `dropResolveCache` is called at the same
 *      moment, so the next visit does not resurrect the dead list either.
 *
 * WHY IN MEMORY, NOT ON DISK. AsyncStorage would survive an app restart — and
 * also every extension reload and app update — and a persisted signed URL is
 * exactly the kind of stale state that turns a working app into "the streams
 * are broken today". The win here is the back-and-forth inside one session, and
 * memory is where that belongs. Being import-free also means
 * `scripts/check-replay.ts` drives this exact logic under plain `tsx`.
 *
 * THE UNIT IS THE EPISODE. Episode 3's list answers episode 3; a different
 * episode is a different resolve. The store is a small LRU (a viewer bounces
 * between a handful of episodes, not a season) so it cannot grow with watch
 * history.
 */

import type { AudioLanguage, WatchSource } from '@/lib/extensions/types';
import type { FailedSource } from '@/lib/extensions/registry';

export interface CachedResolve {
  sources: WatchSource[];
  failed: FailedSource[];
  /** When the resolve landed, ms. TTL is measured from here. */
  at: number;
}

/** A hit must be younger than this. 15 min is inside every signed-URL life we know. */
export const CACHE_TTL_MS = 15 * 60_000;

/** Episodes kept at once. More than a bounce-back is not what this is for. */
export const CACHE_MAX_ENTRIES = 8;

const entries = new Map<string, CachedResolve>();

const keyOf = (animeId: number, ep: number, audio: AudioLanguage) =>
  `${animeId}:${ep}:${audio}`;

/**
 * The cached list for this episode in this language, or null.
 *
 * `now` is injected so the check script can age an entry without waiting; the
 * player never passes it. A hit is re-inserted to the newest end of the Map so
 * the eviction order really is least-recently-USED rather than
 * least-recently-written.
 *
 * THE LANGUAGE IS PART OF THE KEY. Sub and dub are different resolves with
 * different URLs; sharing a row would hand the player the wrong audio after a
 * switch, which is the one bug this feature must never have.
 */
export function readResolveCache(
  animeId: number,
  ep: number,
  audio: AudioLanguage = 'sub',
  now: number = Date.now()
): CachedResolve | null {
  if (!Number.isFinite(animeId) || !Number.isFinite(ep)) return null;
  const key = keyOf(animeId, ep, audio);
  const hit = entries.get(key);
  if (!hit) return null;
  if (now - hit.at > CACHE_TTL_MS) {
    entries.delete(key);
    return null;
  }
  entries.delete(key);
  entries.set(key, hit);
  return hit;
}

/**
 * Remember a resolve, replacing whatever this episode/language had.
 *
 * Called from the ONE place every fresh resolve flows through
 * (`applyResolve`), so the cache can never describe a list the player is not
 * actually on.
 */
export function writeResolveCache(
  animeId: number,
  ep: number,
  sources: WatchSource[],
  failed: FailedSource[] = [],
  audio: AudioLanguage = 'sub',
  now: number = Date.now()
): void {
  if (!Number.isFinite(animeId) || !Number.isFinite(ep)) return;
  if (!sources.length) return;
  const key = keyOf(animeId, ep, audio);
  entries.delete(key);
  entries.set(key, { sources, failed, at: now });
  // A POSITIVE DUB RESOLVE SUPERSEDES A STALE ABSENCE. The absence row is
  // written from a failed attempt and read BEFORE this cache (see the player's
  // load), so a dub that exists but was briefly unreachable would keep being
  // answered "no dub" until the TTL expired. A real list is the newer, stronger
  // verdict — forget the negative one. A sub write must not touch it: sub rows
  // say nothing about whether a dub exists.
  if (audio === 'dub') dubAbsences.delete(absenceKey(animeId, ep));
  while (entries.size > CACHE_MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/**
 * A REMEMBERED "NO DUB", so asking again does not re-scrape every provider.
 *
 * The resolve cache only stores lists that exist (`writeResolveCache` ignores an
 * empty list, because an empty sub resolve is a failure, not a fact). A dub
 * that is simply absent IS a fact, and without this memory every tap on Dub —
 * or every re-open of the Audio view — repeated the full multi-provider scrape
 * and got the same answer. Kept for 10 minutes, cleared with the episode like
 * every other cached verdict.
 */
export const DUB_ABSENCE_TTL_MS = 10 * 60_000;
const DUB_ABSENCE_MAX = 32;
const dubAbsences = new Map<string, { message: string; at: number }>();

const absenceKey = (animeId: number, ep: number) => `${animeId}:${ep}`;

/** The sentence for a known-absent dub, or null when nothing is remembered. */
export function readDubAbsence(
  animeId: number,
  ep: number,
  now: number = Date.now()
): string | null {
  if (!Number.isFinite(animeId) || !Number.isFinite(ep)) return null;
  const key = absenceKey(animeId, ep);
  const hit = dubAbsences.get(key);
  if (!hit) return null;
  if (now - hit.at > DUB_ABSENCE_TTL_MS) {
    dubAbsences.delete(key);
    return null;
  }
  dubAbsences.delete(key);
  dubAbsences.set(key, hit);
  return hit.message;
}

/** Remember that this episode has no dub, with the sentence to show. */
export function writeDubAbsence(
  animeId: number,
  ep: number,
  message: string,
  now: number = Date.now()
): void {
  if (!Number.isFinite(animeId) || !Number.isFinite(ep)) return;
  const key = absenceKey(animeId, ep);
  dubAbsences.delete(key);
  dubAbsences.set(key, { message, at: now });
  while (dubAbsences.size > DUB_ABSENCE_MAX) {
    const oldest = dubAbsences.keys().next().value;
    if (oldest === undefined) break;
    dubAbsences.delete(oldest);
  }
}

/**
 * Forget one episode in EVERY language.
 *
 * Called when the list is known bad (failover ran out, a refresh failed), and
 * that verdict is about the episode, not about the tab the viewer happened to
 * be on: keeping the dub row alive after the sub walk died would just make the
 * next language switch pay for the same dead URLs again.
 */
export function dropResolveCache(animeId: number, ep: number): void {
  const prefix = `${animeId}:${ep}:`;
  for (const key of [...entries.keys()]) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
  dubAbsences.delete(absenceKey(animeId, ep));
}

/** Forget everything. Exposed for sign-out and for the check script. */
export function clearResolveCache(): void {
  entries.clear();
  dubAbsences.clear();
}

/** How many episodes are currently held. Diagnostics + the check script. */
export function resolveCacheSize(): number {
  return entries.size;
}

/**
 * Minimum gap between failed dub checks for the same episode. A known-absent
 * dub is remembered for minutes by `readDubAbsence` above; this covers a network
 * failure, where the cache deliberately has no verdict yet.
 */
export const DUB_RETRY_COOLDOWN_MS = 3000;

/**
 * How long the Audio view says "Checking…" before letting the background dub
 * check run quietly. A slow provider must not hold the label hostage; the
 * viewer can tap Dub at any time and join the same in-flight resolve.
 */
export const DUB_CHECK_LABEL_MS = 6000;
