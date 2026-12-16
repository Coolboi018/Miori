// Per-episode metadata from Kitsu — thumbnails, titles, synopses, runtime.
//
// WHY A SECOND PROVIDER, AND WHY IT IS NOT THE PRIMARY ONE.
//
// The playable sources come from the extensions (FilmU, MegaPlay). Those are
// scrapers of video hosts: they know which episode files exist and roughly what
// they are called, and they have no reason to have illustrated any of them. In
// practice FilmU returns `poster: null` for nearly every episode, which is why
// `EpisodeRow` falls back to a bare number chip for so many titles — the number
// chip is not a loading state, it is the permanent fallback for a thumbnail that
// was never there.
//
// AniList cannot help. Its API has no episode entity at all: `episodes` is a
// COUNT, and there is nothing to select per episode. So the per-episode data has
// to come from somewhere else, and Kitsu has it — measured across five titles,
// every episode returned a thumbnail, a real title and a synopsis.
//
// THIS IS A FILL-IN, NOT A REPLACEMENT. FilmU remains the source of truth for
// WHICH episodes exist, because it is the thing that can actually play them. This
// module only supplies presentation for rows that are already decided. If Kitsu
// disagrees about the count, Kitsu loses — it must never add or remove a row,
// only decorate one.
//
// PAGED AND ON DEMAND — the reason this is not one `fetchAll`.
//
// The first version walked every page of a title on open, and that was wrong in
// two ways that only show up on a long series:
//
//   1. IT TRUNCATED SILENTLY. Kitsu serves 20 episodes per page, so a 1,000
//      episode title is FIFTY pages. The loop was capped at 6 — 120 episodes —
//      which for anything longer than that meant the tail of the list quietly had
//      no artwork and nothing anywhere said so. A cap that hides itself is worse
//      than no cap, because the fallback chip looks like a fact about the title
//      rather than a fact about our request budget.
//   2. IT PAID FOR INVISIBLE EPISODES. The screen shows `EPISODES_PER_PAGE` rows
//      at a time. Fetching 120 episodes to decorate 10 spends twelve requests on
//      artwork nobody is looking at, on the one screen that most needs to open
//      fast.
//
// So the fetch is keyed on the page the user is actually looking at, and nothing
// else. The screen hands over the episode numbers currently rendered and this
// module works out which Kitsu page(s) cover them. Walking the pager fetches one
// more page per step, and never the other forty-nine.
//
// THE ORDERING CONSEQUENCE, because it is not obvious. The default sort is
// `desc`, so page one of a 1,000-episode show is episodes 991-1000 — which live
// on Kitsu page FIFTY, not page one. This module therefore fetches by the
// numbers it is given rather than by "the next unread page", and that is the only
// thing that makes paging work in descending order at all.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { isPlaceholderEpisodeTitle } from '@/lib/anilist/episodes';
import type { EpisodeInfo } from '@/lib/extensions/types';

const KITSU = 'https://kitsu.io/api/edge';
const HEADERS = { Accept: 'application/vnd.api+json' };

/**
 * v2 (12 Dec): the store changed meaning, so it starts empty once.
 *
 * A restored title marks its pages as FETCHED, so the app never asks Kitsu for
 * them again. That is correct while the data was gathered the same way — but this
 * build added the MAL-route mapping, the name fallback and Kitsu-first stills, and
 * a title cached by the old rules would sit artless forever: `lastOutcome` says
 * nothing because no request is made. A new key costs one page per title, once.
 */
const STORE_KEY = 'miori:kitsu-episodes.v2';
const CACHE_MAX = 200;
/** How long a title cools down after a 429 (ms). Global, per-title, in-memory. */
const COOLDOWN_MS = 90_000;
/** anilistId -> timestamp until which requests are suspended. */
const cooldownUntil = new Map<number, number>();

/**
 * ONE BREAKER FOR THE WHOLE PROVIDER, NOT ONE PER TITLE.
 *
 * Kitsu's limit is per IP ADDRESS, so a 429 for one title is a statement about
 * every title: the same address just spent too much, and the next request — for a
 * different anime — is refused for the same reason. The per-title cooldown above
 * was the only stand-down, so opening five detail pages in a row after a 429
 * asked five more times and earned five more 429s.
 *
 * This is the one that stops the provider: while it is set, nothing leaves this
 * module at all, whatever title it would have been for. Checked inside the gate
 * as well as at the call sites, because a pause can begin while a task is queued
 * behind another — and the queued one must not go out when its turn comes.
 */
let pausedUntil = 0;

/** How long a 429 pauses the provider when it carries no `Retry-After`. */
const GLOBAL_PAUSE_MS = 60_000;

/** When the requests that actually went out were sent, for the readout. */
const sentAt: number[] = [];

/**
 * The last thing Kitsu said, in a word.
 *
 * A readout that only counts requests cannot tell "we never asked" apart from
 * "we asked, and it refused" — and those are different bugs. This is the fact the
 * Diagnostics row shows.
 */
let lastOutcome = 'nothing asked yet';

/** The readout's window: the same minute the pacing is measured over. */
const RATE_WINDOW_MS = 60_000;

/** How long the whole provider is paused for, or 0. */
function pauseRemaining(): number {
  return Math.max(0, pausedUntil - Date.now());
}

/** Record a request that is about to go on the wire, for the readout. */
function noteSent(): void {
  const now = Date.now();
  sentAt.push(now);
  const cutoff = now - RATE_WINDOW_MS;
  while (sentAt.length > 0 && sentAt[0] < cutoff) sentAt.shift();
}

/**
 * `Retry-After`, when Kitsu sends one.
 *
 * Kitsu does not document one, so this is best-effort — and it is worth reading
 * because the alternative is a guess. A 60s guess on a response that asked for 5
 * throws away a minute of the user's session, and a 60s guess on one that asked
 * for 300 earns another 429 the moment the pause ends. Capped at two minutes:
 * an app that freezes its own artwork for longer than that has stopped working
 * as far as the person using it is concerned.
 */
function retryAfterOf(res: Response): number {
  const raw = res.headers.get('retry-after');
  if (!raw) return 0;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs > 0) return Math.min(secs * 1000, 120_000);
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.max(0, Math.min(when - Date.now(), 120_000)) : 0;
}

/** A 429: stand the whole provider down, on the response's terms when it gives any. */
function pauseAll(res: Response): void {
  const pause = retryAfterOf(res) || GLOBAL_PAUSE_MS;
  pausedUntil = Math.max(pausedUntil, Date.now() + pause);
}

/**
 * Thrown by the gate while the provider is paused, and caught by every caller.
 *
 * Never reaches a screen: a paused Kitsu means the number chip, which is exactly
 * what the row shows before any artwork arrives.
 */
class KitsuPaused extends Error {
  constructor(ms: number) {
    super(`Kitsu paused for ${Math.ceil(ms / 1000)}s`);
    this.name = 'KitsuPaused';
  }
}

/** Kitsu rejects `page[limit]` above 20 (HTTP 400, code 118 — verified). */
const PAGE_LIMIT = 20;

/**
 * Most pages fetched in one pass.
 *
 * A bound, not a policy: one screen normally needs exactly one. The case it
 * exists for is the episode SEARCH — typing "1" matches episodes 1, 10-19, 21,
 * 31 and so on, scattered across the whole catalogue, and without a ceiling one
 * keystroke would fan out into dozens of requests. When the ceiling bites the
 * rest are simply not fetched until the user narrows the search, which is the
 * right failure: rows show the number chip, and there is nothing broken.
 */
const MAX_PAGES_PER_PASS = 4;

/** One episode's worth of presentation, keyed by episode number. */
export interface KitsuEpisodeMeta {
  title?: string;
  poster?: string | null;
  synopsis?: string | null;
  /** Per-episode runtime in minutes. */
  length?: number | null;
}

/** anilistId -> episode number -> meta. */
const cache = new Map<number, Record<number, KitsuEpisodeMeta>>();
/** anilistId -> Kitsu's own id, once resolved. `null` means there is no mapping. */
const kitsuIds = new Map<number, string | null>();
/** anilistId -> Kitsu page numbers already fetched, so a revisit is free. */
const fetchedPages = new Map<number, Set<number>>();

/**
 * anilistId -> page numbers currently IN FLIGHT.
 *
 * SEPARATE FROM `fetchedPages`, and that separation is the whole point. A page
 * can only be marked fetched once its response has been parsed, which is at least
 * one network round-trip after the request goes out — so between "sent" and
 * "landed" a page is in neither set, and every caller in that window decides to
 * fetch it. Mashing the pager produced exactly that: four taps, four effect runs,
 * and the same page going out up to four times inside a second, against a limit
 * of three.
 *
 * Marking it pending BEFORE the `await` closes the window. The first caller wins
 * and everyone behind it joins that request rather than starting another; the
 * entry is cleared in a `finally`, so a failure releases the page for a retry
 * instead of wedging it as permanently "in progress".
 */
const pendingPages = new Map<number, Set<number>>();

/** Titles whose mapping request is in flight, same reasoning as `pendingPages`. */
const pendingIds = new Set<number>();

let loaded: Promise<void> | null = null;

/**
 * Which Kitsu page holds a given episode.
 *
 * Episodes are served in order, 20 to a page, so a number maps to its page by
 * arithmetic rather than by counting anything the app has seen. That is what
 * makes random access work: page 50 can be fetched without pages 1-49.
 *
 * `?? a.number` in the parser below means a title whose `absoluteNumber` is
 * missing falls back to per-season numbering, which agrees with this for a
 * single-season title and is wrong by a constant offset for a multi-season one.
 * No better option exists without the absolute number, and being off by one page
 * costs a missing thumbnail, never a wrong one.
 */
export function kitsuPageFor(episodeNumber: number): number {
  return Math.ceil(episodeNumber / PAGE_LIMIT);
}

const POLL_MS = 40;

/**
 * THE MINIMUM GAP BETWEEN REQUESTS, and the reason there is one.
 *
 * Kitsu allows roughly three requests a second per IP. Nothing here needs that
 * many: one page of artwork per screenful is the design, and a warm title needs
 * none at all. The gap exists only so that the pathological cases — a user
 * walking the pager quickly, or the episode search fanning out across scattered
 * numbers — cannot add up to a burst that earns a 429.
 *
 * `>= 3/s` is deliberately at the limit rather than under it. `lib/net/gql.ts`
 * runs AniList under its 30/min on the reasoning that a limiter set exactly at a
 * documented limit has no margin for a retry; that argument does not transfer,
 * because there is no retry here. A 429 here costs one screen's artwork, and
 * nothing retries — so the honest trade is speed against a small chance of the
 * number chip, and 340ms keeps a five-page walk inside three requests a second
 * while never making a user wait on a single request they would not have made
 * anyway.
 */
const MIN_GAP_MS = 340;

/**
 * ONE REQUEST'S HARD DEADLINE, headers AND body.
 *
 * The gate below is a serial chain: each task is awaited before the next one
 * runs, so a request that never settles holds every later Kitsu call behind it
 * forever. `fetch(url, { signal })` alone would not be enough — the signal is
 * consulted while the headers are in flight, not while the body is being read —
 * so the caller reads `res.json()` inside `run` and the abort covers both.
 *
 * A timeout rejects like any other failure: the callers already resolve to the
 * number-chip fallback, and `pendingPages`/`pendingIds` are released in their
 * `finally`, so the page is retryable rather than wedged.
 */
const REQUEST_TIMEOUT_MS = 8_000;

/** Serialises every fetch in this module through one gate. */
let chain: Promise<unknown> = Promise.resolve();
let lastAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Run one request — and the body read — under a hard deadline.
 *
 * A RACE, NOT ONLY AN ABORT (12 Dec). React Native's `fetch` does not promise to
 * reject when the signal aborts: once the headers have arrived it can ignore it
 * while the body read waits forever. The abort alone left the promise pending, so
 * the request never settled — and because every Kitsu call runs through ONE
 * serial `gated` chain (below), one such request silenced the whole provider for
 * the rest of the session: no artwork on any title, and `0/min` in Diagnostics,
 * with no pause and no error to show. The deadline now REJECTS on its own, so the
 * caller and the gate always move on.
 */
async function withDeadline<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new Error('Kitsu request timed out'));
    }, REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([run(ctrl.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run `task` after the gate opens, spacing it from whatever ran before.
 *
 * A promise CHAIN rather than a queue of timers, so ordering is guaranteed by
 * construction and a rejected link cannot strand the ones behind it — each link
 * resolves regardless of what the previous did.
 */
function gated<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    // THE PAUSE IS CHECKED HERE, not only before the call site enqueues. A
    // 429 can land while this task is already queued behind another one, and
    // the queued task would otherwise go out the moment its turn came — which
    // is precisely the request the pause exists to stop.
    const pause = pauseRemaining();
    if (pause > 0) throw new KitsuPaused(pause);
    const wait = MIN_GAP_MS - (Date.now() - lastAt);
    if (wait > 0) await sleep(wait);
    noteSent();
    try {
      return await task();
    } finally {
      lastAt = Date.now();
    }
  });
  // Swallow on the CHAIN only: a caller still sees its own rejection, but the
  // gate stays open for the next task. The floor below is belt and braces for a
  // task that never settles at all — the gate then stalls for 20s instead of
  // silencing Kitsu until the app restarts (see `withDeadline`).
  chain = Promise.race([
    run.then(
      () => undefined,
      () => undefined
    ),
    sleep(REQUEST_TIMEOUT_MS * 2.5),
  ]);
  return run;
}

/**
 * Every name an AniList title object carries, for the mapping fallback.
 *
 * Exported so the two screens that ask for episode art build the list the same
 * way — a fallback that searched only the romaji would miss a title Kitsu keeps
 * under its English name.
 */
export function titleNames(
  title:
    | { romaji?: string | null; english?: string | null; native?: string | null }
    | null
    | undefined
): string[] {
  return [title?.romaji, title?.english, title?.native].filter(
    (t): t is string => typeof t === 'string' && t.trim().length > 0
  );
}

/** Fold a title to letters and digits, so punctuation and spacing cannot matter. */
function normalizeTitle(t: string): string {
  return t
    .toLowerCase()
    .replace(/[‘’'`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * SECOND CHANCE: find the title by NAME when AniList's mapping is missing.
 *
 * Some titles have no mapping row at all. Frieren (`anilist 52991`) is one:
 * `/mappings?...` answers 200 with an empty `data`, while Kitsu serves the show
 * as `anime/46474` with full episode artwork. So a missing mapping is not the
 * same fact as "Kitsu does not have this" — the old code treated it as one and
 * that title could never get a still.
 *
 * EXACT MATCH ONLY, on any of the names the caller supplied. A one-character
 * difference is a different show ("…2nd Season" is the next title, not this
 * one), and wrong artwork is worse than the number chip.
 */
async function searchKitsuByTitle(titles: readonly string[]): Promise<string | null> {
  const wanted = new Set(titles.map(normalizeTitle).filter(Boolean));
  if (!wanted.size) return null;
  const q = new URLSearchParams({ 'filter[text]': titles[0], 'page[limit]': '5' });
  try {
    const { res, json } = await gated(() =>
      withDeadline(async (signal) => {
        const res = await fetch(`${KITSU}/anime?${q}`, { headers: HEADERS, signal });
        const json = res.ok
          ? ((await res.json()) as {
              data?: Array<{
                id?: string;
                attributes?: { canonicalTitle?: string; titles?: Record<string, string> };
              }>;
            })
          : null;
        return { res, json };
      })
    );
    if (res.status === 429) {
      pauseAll(res);
      return null;
    }
    if (!res.ok || !json?.data) return null;
    for (const row of json.data) {
      if (!row.id) continue;
      const a = row.attributes ?? {};
      const names = [a.canonicalTitle, ...Object.values(a.titles ?? {})].filter(
        (n): n is string => typeof n === 'string'
      );
      if (names.some((n) => wanted.has(normalizeTitle(n)))) return row.id;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * AniList id -> Kitsu's own id, in ONE request.
 *
 * Kitsu does not accept MAL ids: `/anime/{malId}/episodes` 404s with "Record not
 * found" on a perfectly valid MAL number, because that path is Kitsu's primary
 * key and MAL is a different namespace. The mapping is AniList id -> Kitsu id.
 *
 * `include: 'item'` is what keeps this to one call. Without it the `item`
 * relationship comes back as LINKS ONLY — no `data` — so the Kitsu id does not
 * appear in the response at all and a follow-up request to `links.related` is
 * needed. With it the item is inlined into `included`.
 */
/**
 * Run one Kitsu request inside the shared gate and deadline.
 *
 * Exported so other Kitsu readers (the hero's poster lookup) inherit the same
 * pacing, the same 429 stand-down and the same "a hung request cannot wedge the
 * queue" behaviour — Kitsu's limit is per IP for EVERY endpoint, so a second
 * caller fetching straight to the socket would be spending the same allowance
 * behind the gate's back.
 */
export function kitsuRequest<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return gated(() => withDeadline(task));
}

/**
 * AniList id -> Kitsu anime id, for art that is not episode metadata.
 *
 * Same cache, same cooldowns, same three routes (AniList mapping, MAL mapping,
 * exact name). Exported rather than copied: a second resolver would be a second
 * place for the mapping rules to drift.
 */
export function resolveKitsuAnimeId(
  anilistId: number,
  titles: readonly string[] = [],
  idMal?: number | null
): Promise<string | null> {
  return resolveKitsuId(anilistId, titles, idMal);
}

/** One `/mappings?filter[externalSite]=…` lookup. Gated, bounded, never throws. */
async function mappingLookup(
  site: string,
  externalId: number
): Promise<{ res: Response; id: string | null }> {
  const q = new URLSearchParams({
    'filter[externalSite]': site,
    'filter[externalId]': String(externalId),
  });
  // GATED LIKE EVERY OTHER REQUEST, and that is a fix rather than tidying: this
  // one used to go straight to the socket, so it was the one path in this module
  // that ignored `MIN_GAP_MS`. Five detail pages opened in a row were five
  // mapping requests in a burst — before a single page of artwork was even asked
  // for. A 429 from one of them then stood down only that title, while the other
  // four carried on spending the same address's allowance.
  const { res, json } = await gated(() =>
    withDeadline(async (signal) => {
      const res = await fetch(`${KITSU}/mappings?${q}&include=item`, {
        headers: HEADERS,
        signal,
      });
      // Read the body under the SAME deadline. A fetch that resolves its headers
      // and then stalls mid-body would otherwise sit in the serial gate with
      // nothing to time it out.
      const json = res.ok
        ? ((await res.json()) as {
            data?: Array<{ relationships?: { item?: { data?: { id?: string } | null } } }>;
          })
        : null;
      return { res, json };
    })
  );
  return { res, id: json?.data?.[0]?.relationships?.item?.data?.id ?? null };
}

async function resolveKitsuId(
  anilistId: number,
  titles: readonly string[] = [],
  idMal?: number | null
): Promise<string | null> {
  // Stand-down: a previous 429 means we do not even try until the cooldown ends.
  // The next user action (page, search) re-fires naturally after that.
  const cool = cooldownUntil.get(anilistId) ?? 0;
  if (cool > Date.now()) return null;

  if (kitsuIds.has(anilistId)) return kitsuIds.get(anilistId) ?? null;
  // Someone else is already asking. Waiting rather than firing a second request:
  // by the time this returns, the answer is in `kitsuIds` and the caller proceeds
  // normally.
  if (pendingIds.has(anilistId)) {
    while (pendingIds.has(anilistId)) await sleep(POLL_MS);
    return kitsuIds.get(anilistId) ?? null;
  }
  pendingIds.add(anilistId);

  try {
    /**
     * TWO ID NAMESPACES, THEN THE NAME.
     *
     * AniList's mapping is the preferred route, because that is the id the app
     * identifies a title by — but its table has HOLES: Frieren (anilist 52991)
     * answers 200 with an empty `data` while Kitsu serves the show as 46474.
     * MAL's table is older and far denser, and both screens already hold
     * `media.idMal`, so it is the second try. The name search is the last one,
     * and it only accepts an exact name.
     *
     * Each route is one request, and the answer is cached per title, so a title
     * that needs all three pays for them once in its life.
     */
    const routes: Array<[string, number]> = [['anilist/anime', anilistId]];
    if (idMal && idMal > 0 && idMal !== anilistId) {
      routes.push(['myanimelist/anime', idMal]);
    }

    for (const [site, externalId] of routes) {
      const { res, id } = await mappingLookup(site, externalId);
      if (res.status === 429) {
        // Rate-limited: stand down the whole provider AND this title. The title's
        // own cooldown is kept because it stops one title being re-asked every
        // time its rows mount; do NOT record a permanent "no mapping" (that
        // would make the title unreachable for the whole session).
        pauseAll(res);
        cooldownUntil.set(anilistId, Date.now() + COOLDOWN_MS);
        lastOutcome = 'refused (429)';
        return null;
      }
      if (!res.ok) {
        lastOutcome = `mapping HTTP ${res.status}`;
        continue;
      }
      if (id) {
        kitsuIds.set(anilistId, id);
        lastOutcome = site === 'anilist/anime' ? 'mapped' : 'mapped by MAL id';
        return id;
      }
    }

    const id = await searchKitsuByTitle(titles);
    kitsuIds.set(anilistId, id);
    lastOutcome = id ? 'matched by name' : 'no mapping';
    return id;
  } catch {
    // NOT recorded as "no mapping" — a network failure is not a permanent fact
    // about the title, and caching one would make a title unreachable for the
    // rest of the session by a single dropped connection.
    lastOutcome = 'mapping request failed';
    return null;
  } finally {
    pendingIds.delete(anilistId);
  }
}

/**
 * Kitsu episode attributes, as they ACTUALLY arrive.
 *
 * Two shapes that both read as "no data" if guessed wrong, and both verified
 * against a live response:
 *
 *   thumbnail  NOT `{ large }` the way Kitsu POSTERS are shaped. An episode
 *              thumbnail is `{ original: url }` — one key. Reading `.large`
 *              yields undefined on every episode and makes a fully illustrated
 *              set look empty — which is exactly the wrong answer to give a
 *              fill-in that is supposed to ADD artwork.
 *   title      NOT `title`. It is `titles.{en_us,en_jp,ja_jp}` alongside a
 *              `canonicalTitle` that is already resolved and preferred.
 */
function toMeta(a: Record<string, unknown>): KitsuEpisodeMeta {
  const thumb = (a.thumbnail ?? {}) as { original?: string | null };
  const titles = (a.titles ?? {}) as { en_us?: string; en_jp?: string; ja_jp?: string };
  const title =
    (a.canonicalTitle as string | undefined) ??
    titles.en_us ??
    titles.en_jp ??
    titles.ja_jp ??
    undefined;
  const synopsis = typeof a.synopsis === 'string' && a.synopsis ? a.synopsis : undefined;
  const length = typeof a.length === 'number' ? a.length : null;
  return { title, poster: thumb.original ?? null, synopsis, length };
}

/**
 * ARTWORK ONLY EXISTS FOR THE EARLY EPISODES OF A LONG TITLE.
 *
 * Verified against Fairy Tail (Kitsu `anime/4676`, `meta.count: 175`):
 *
 *   episodes 1-20    12 of 20 have a thumbnail
 *   episodes 21-40    0
 *   episodes 161-175  0
 *
 * Kitsu indexes the whole series but only illustrated the first stretch of it.
 * So on a long title the artwork runs out and the rest of the list falls back to
 * the number chip — which is the CORRECT rendering of "this provider has no
 * image for this episode", not a bug in this module, and not something paging
 * can fix.
 *
 * What paging DOES fix is everything else: titles and synopsies are present for
 * the full run, so a long title's list gets real episode names throughout rather
 * than "Episode 47". Worth knowing before spending more effort here — the ceiling
 * is upstream, and the honest response is to let the chip stand.
 */

/** Fetch ONE page of episodes for a Kitsu title and merge it into the cache. */
async function fetchPage(
  anilistId: number,
  kitsuId: string,
  page: number
): Promise<void> {
  // The provider-wide pause first: a paused module must not claim a page, and it
  // must not record one as failed either — the page is simply still wanted.
  if (pauseRemaining() > 0) return;
  const cool = cooldownUntil.get(anilistId) ?? 0;
  if (cool > Date.now()) return;

  const q = new URLSearchParams({
    'page[limit]': String(PAGE_LIMIT),
    // `page[offset]`, NOT `page[number]`. Both are documented Kitsu params and
    // only one of them works here: `page[number]=2` returns page ONE again, on
    // this endpoint, silently and with a 200 — verified against a 175-episode
    // title, where every page number returned episodes 1-20.
    //
    // That failure is nastier than an error, because the first version of this
    // loop paged with `page[number]` and cached page 1's rows under page 2, 3, 4…
    // So every episode past 20 was marked "fetched" while holding no data, and
    // the list looked permanently un-artworked past the twentieth row with
    // nothing anywhere reporting a problem.
    'page[offset]': String((page - 1) * PAGE_LIMIT),
  });

  // Claim the page BEFORE anything is awaited. Everything after this line can
  // suspend, and a page that is not yet claimed is a page a second caller will
  // also decide to fetch.
  const pending = pendingPages.get(anilistId) ?? new Set<number>();
  if (pending.has(page)) return;
  pending.add(page);
  if (!pendingPages.has(anilistId)) pendingPages.set(anilistId, pending);

  try {
    let res: Response;
    let json: { data?: Array<{ attributes?: Record<string, unknown> }> } | null = null;
    try {
      const result = await gated(() =>
        withDeadline(async (signal) => {
          const res = await fetch(`${KITSU}/anime/${kitsuId}/episodes?${q}`, {
            headers: HEADERS,
            signal,
          });
          // Body inside the deadline — see `withDeadline`.
          const json = res.ok
            ? ((await res.json()) as { data?: Array<{ attributes?: Record<string, unknown> }> })
            : null;
          return { res, json };
        })
      );
      res = result.res;
      json = result.json;
    } catch {
      return;
    }
    if (res.status === 429) {
      pauseAll(res);
      cooldownUntil.set(anilistId, Date.now() + COOLDOWN_MS);
      // The page is RELEASED rather than claimed-and-failed. `finally` does that
      // anyway; returning here only says "nothing landed", which the caller
      // already reads as the number chip.
      lastOutcome = 'refused (429)';
      return;
    }
    if (!res.ok) {
      lastOutcome = `episodes HTTP ${res.status}`;
      return;
    }
    const rows = json?.data ?? [];
    if (!rows.length) {
      lastOutcome = 'episode list is empty';
      return;
    }

    // A NEW object per page, because this is the identity the screen's memo
    // compares against. Mutating in place would leave `mergeKitsuMeta` memoised on
    // an unchanged reference and the rows would never pick the artwork up.
    const merged = { ...(cache.get(anilistId) ?? {}) };
    for (const row of rows) {
      const a = (row.attributes ?? {}) as Record<string, unknown>;
      // `absoluteNumber` is preferred and it is NOT available: verified against a
      // 175-episode title, Kitsu omits it from every episode row even when asked
      // for explicitly via `fields[episode]`. So this falls to `number` in
      // practice.
      //
      // That is correct for a title Kitsu stores as ONE entry — Fairy Tail is
      // `anime/4676` with `meta.count: 175` and `number` running 1..175 unbroken,
      // which is how these long series are modelled. It would be wrong for a
      // title split into seasons, where `number` restarts at 1 and two episodes
      // would collide onto one key. Nothing better is reachable from this API,
      // and the failure is one wrong key rather than a crash.
      const key = Number(a.absoluteNumber ?? a.number);
      if (!Number.isFinite(key) || key <= 0) continue;
      merged[key] = toMeta(a);
    }
    cache.set(anilistId, merged);
    fetchedPages.get(anilistId)?.add(page);
    const withArt = rows.filter((row) =>
      Boolean((row.attributes as Record<string, any> | undefined)?.thumbnail?.original)
    ).length;
    lastOutcome = `ok · page ${page}: ${rows.length} rows, ${withArt} with art`;
    schedulePersist();
  } finally {
    // Released on failure too, so a 429 or a dropped connection leaves the page
    // fetchable again rather than permanently stuck as "in progress".
    pending.delete(page);
  }
}

/**
 * Fetch the Kitsu pages that cover a set of episode numbers.
 *
 * THE SCREEN'S ONLY ENTRY POINT, and it takes episode NUMBERS rather than a page
 * index because the screen knows which rows it rendered and this module knows how
 * they are stored. Deduped, already-fetched pages are skipped, and the whole
 * thing is capped at `MAX_PAGES_PER_PASS`.
 *
 * NEVER rejects. A second provider being unreachable must not be able to break a
 * screen whose primary source already answered — every failure resolves with the
 * rows untouched, which is the number-chip fallback, i.e. exactly what the screen
 * looked like before this existed.
 */
export async function resolveKitsuEpisodes(
  anilistId: number,
  episodeNumbers: readonly number[],
  /** The title's names, used only when neither id mapping has the title. */
  titles: readonly string[] = [],
  /** AniList's MAL id for the title — Kitsu's MAL mapping table is denser. */
  idMal?: number | null
): Promise<void> {
  // BOUNDED, not `await ensureLoaded()`. A storage read that never settles must
  // not hold every later call behind it — and an empty cache is a safe start:
  // the pages are simply fetched again.
  await Promise.race([ensureLoaded(), sleep(2_000)]);
  if (!episodeNumbers.length) return;
  if (pauseRemaining() > 0) return;
  const cool = cooldownUntil.get(anilistId) ?? 0;
  if (cool > Date.now()) return;

  const done = fetchedPages.get(anilistId) ?? new Set<number>();
  if (!fetchedPages.has(anilistId)) fetchedPages.set(anilistId, done);
  const pending = pendingPages.get(anilistId) ?? new Set<number>();
  if (!pendingPages.has(anilistId)) pendingPages.set(anilistId, pending);

  // A page is wanted if it is neither already stored nor already in flight. The
  // in-flight half is what collapses a burst of pager taps into one request.
  const wanted: number[] = [];
  for (const n of episodeNumbers) {
    const page = kitsuPageFor(n);
    if (done.has(page) || pending.has(page)) continue;
    if (!wanted.includes(page)) wanted.push(page);
    if (wanted.length >= MAX_PAGES_PER_PASS) break;
  }
  if (!wanted.length) return;

  const kitsuId = await resolveKitsuId(anilistId, titles, idMal);
  // No mapping is a permanent fact, so it IS recorded — unlike a network failure
  // above. Without it every visit re-asks for a title that will never have one.
  if (!kitsuId) {
    kitsuIds.set(anilistId, null);
    schedulePersist();
    return;
  }

  // Sequential rather than parallel: these are all for one title and the pager
  // only ever needs the first page immediately. Fanning out would put the page
  // the user is LOOKING at behind the three that a broad search also matched.
  for (const page of wanted) {
    try {
      await fetchPage(anilistId, kitsuId, page);
    } catch {
      /* one page failing must not abandon the rest */
    }
  }
}

/**
 * The cached metadata for a title, or `null` if nothing has been fetched.
 *
 * Synchronous by design: the screen reads it during render, exactly like the
 * persisted AniList cache, so a warm title costs no await and no state.
 */
export function peekKitsuEpisodes(anilistId: number): Record<number, KitsuEpisodeMeta> | null {
  const hit = cache.get(anilistId);
  if (!hit) return null;
  return Object.keys(hit).length ? hit : null;
}

/** Bumped whenever a page lands, so a memo keyed on it re-runs. */
export function kitsuEpisodeVersion(anilistId: number): number {
  return cache.get(anilistId) ? (fetchedPages.get(anilistId)?.size ?? 0) : 0;
}

function ensureLoaded(): Promise<void> {
  if (!loaded) {
    loaded = AsyncStorage.getItem(STORE_KEY)
      .then((raw) => {
        if (!raw) return;
        const entries = JSON.parse(raw) as Array<[number, Record<number, KitsuEpisodeMeta>]>;
        for (const [id, meta] of entries) {
          cache.set(id, meta);
          // Restored pages are recorded as fetched so a warm title does not
          // re-request artwork it already has on disk. The page NUMBERS are
          // inferred from the keys rather than stored, which is why they are
          // derived through `kitsuPageFor` rather than trusted.
          const pages = new Set<number>();
          for (const key of Object.keys(meta)) pages.add(kitsuPageFor(Number(key)));
          fetchedPages.set(id, pages);
        }
      })
      .catch(() => {
        /* corrupt or unavailable — the lookups simply happen again */
      });
  }
  return loaded;
}

let writeTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePersist(): void {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    if (cache.size > CACHE_MAX) {
      // Insertion order, and the oldest entry is the least likely to be asked
      // for again — it was resolved long ago.
      const excess = cache.size - CACHE_MAX;
      let dropped = 0;
      for (const key of cache.keys()) {
        cache.delete(key);
        kitsuIds.delete(key);
        fetchedPages.delete(key);
        if (++dropped >= excess) break;
      }
    }
    void AsyncStorage.setItem(STORE_KEY, JSON.stringify([...cache.entries()])).catch(() => {});
  }, 500);
}

/** Wipe the persisted episode metadata. The settings screen's cache reset uses this. */
export async function clearKitsuEpisodeCache(): Promise<void> {
  cache.clear();
  kitsuIds.clear();
  fetchedPages.clear();
  pendingPages.clear();
  pendingIds.clear();
  cooldownUntil.clear();
  // The breaker and the readout's window are part of the cache's state, so
  // "clear everything" has to clear them too — otherwise a paused module would
  // still be paused after the button that promises it is not.
  pausedUntil = 0;
  sentAt.length = 0;
  lastOutcome = 'nothing asked yet';
  await AsyncStorage.removeItem(STORE_KEY).catch(() => {});
}

/**
 * What this module's pacing is doing, for the Diagnostics panel.
 *
 * The numbers are the ones that explain a symptom rather than a log line:
 * `usedInWindow` is what the minute has cost, `nextSlotMs` is why a single row's
 * artwork is a moment late, and `pausedForMs` is why a whole list is showing
 * number chips — the one case where nothing is wrong with the app.
 */
export interface KitsuRateStatus {
  /** Requests that went out in the last minute. */
  usedInWindow: number;
  /** What the gate paces them at, i.e. `1000 / MIN_GAP_MS`, rounded down. */
  perSecond: number;
  /** How long until the gate lets the next one out, or 0 when it is open. */
  nextSlotMs: number;
  /** How long the whole provider is paused for, or 0. */
  pausedForMs: number;
  /** Titles with metadata on disk. */
  titles: number;
  /** Episode rows known, and how many of them carry a still. */
  rows: number;
  withArt: number;
  /** What Kitsu said last: 'mapped', 'no mapping', 'refused (429)', 'ok · page 1: …'. */
  last: string;
}

export function kitsuRateStatus(): KitsuRateStatus {
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;
  while (sentAt.length > 0 && sentAt[0] < cutoff) sentAt.shift();
  // Counted on read rather than tracked on write: a few thousand keys once a
  // second while the Diagnostics page is open is cheaper than keeping a second
  // copy of the truth in step with the cache.
  let rows = 0;
  let withArt = 0;
  for (const meta of cache.values()) {
    for (const row of Object.values(meta)) {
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

/**
 * Merge Kitsu's metadata into rows a source already decided on.
 *
 * `base` is the source's list and it WINS on membership: a Kitsu episode with no
 * counterpart is dropped, and a source episode with no Kitsu counterpart is kept
 * exactly as it is. Only `title`, `poster` and `synopsis` are filled, and only
 * where the source left them empty — a source that supplied a real title keeps
 * it, because it is closer to the video the user is about to watch.
 *
 * `length` is applied when Kitsu has one and the source did not: it is a runtime
 * in minutes that no extension reports.
 *
 * The third argument is the ani.zip fill-in, applied ONLY where Kitsu had
 * nothing. Order for art: Kitsu -> ani.zip -> the source's own poster. Order
 * for text: the source's real title -> Kitsu -> ani.zip. Kitsu stays first for
 * art by rule; ani.zip is the fallback that covers titles Kitsu never
 * illustrated.
 */
export function mergeKitsuMeta(
  base: EpisodeInfo[],
  meta: Record<number, KitsuEpisodeMeta> | null,
  fallback: Record<number, KitsuEpisodeMeta> | null = null
): EpisodeInfo[] {
  if ((!meta || !Object.keys(meta).length) && (!fallback || !Object.keys(fallback).length)) {
    return base;
  }
  const out: EpisodeInfo[] = [];
  for (const e of base) {
    const m = meta?.[e.number];
    const f = fallback?.[e.number];
    if (!m && !f) {
      out.push(e);
      continue;
    }
    // A padding title is not a name and must not outrank Kitsu's. It is truthy,
    // so the old `e.title || m.title` won with "Episode 7" every time the source
    // had not listed the episode — which is precisely the auto-advance case the
    // first-load stage cares about. A REAL source title still wins.
    const own = isPlaceholderEpisodeTitle(e.title, e.number) ? '' : e.title;
    const length = m?.length ?? f?.length ?? null;
    out.push({
      number: e.number,
      title: own || m?.title || f?.title || e.title,
      // KITSU FIRST FOR ART (12 Dec, user rule), ani.zip second, the source
      // only as the last fallback. A scraper's `poster` is a bonus that many of
      // them never send. The TITLE rule above is the opposite on purpose — a
      // source title describes the file it is about to play.
      poster: m?.poster ?? f?.poster ?? e.poster ?? null,
      synopsis: e.synopsis ?? m?.synopsis ?? f?.synopsis ?? null,
      duration: e.duration ?? (length ? length * 60 : null),
    });
  }
  return out;
}