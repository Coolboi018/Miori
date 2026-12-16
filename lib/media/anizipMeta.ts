// Pure rules for the ani.zip episode fill-in.
//
// Kept out of `anizipEpisodes.ts` on purpose: that module imports AsyncStorage
// and React Native's fetch, so the parser and the merge rules could not be
// driven under plain tsx. Nothing here touches the network or storage.
//
// What ani.zip gives that Kitsu does not: TVDB episode stills (a 16:9 image per
// episode, in the same shape for every episode), a cleaner title set and the
// show's own mappings. It is a FALLBACK only — Kitsu stays first for art, and
// the source's own poster stays last. A missing or broken ani.zip field must
// never override a row that Kitsu already illustrated.

import type { KitsuEpisodeMeta } from './kitsuEpisodes';

/** Most numbered episodes one title may keep. Far above the longest anime. */
export const ANIZIP_MAX_EPISODES = 2500;

export interface AniZipParse {
  /** Episode number -> the same meta shape Kitsu produces. */
  meta: Record<number, KitsuEpisodeMeta>;
  /** Numeric rows read from the payload. */
  rows: number;
  /** Rows that carried a usable https still. */
  withArt: number;
  /**
   * Series Fanart (a 16:9 key art, usually 1920×1080), when ani.zip has one.
   * Used as the details header banner when AniList has no `bannerImage`.
   */
  fanart: string | null;
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const s = value.replace(/\s+/g, ' ').trim();
  return s ? s : undefined;
}

function pickTitle(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const t = raw as Record<string, unknown>;
  // English is what the app shows; the romaji is the next best fallback, then
  // the first usable language in the map. Anything else is not a name.
  for (const key of ['en', 'x-jat', 'ja']) {
    const s = cleanText(t[key]);
    if (s) return s;
  }
  for (const v of Object.values(t)) {
    const s = cleanText(v);
    if (s) return s;
  }
  return undefined;
}

function pickSynopsis(e: Record<string, unknown>): string | undefined {
  // `summary` is the longer, localized text; `overview` is the fallback.
  // Kitsu's synopsis is plain text, so keep the raw text (newlines included).
  for (const key of ['summary', 'overview']) {
    const v = e[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

function pickStill(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const url = raw.trim();
  // Only https images: an http URL would be blocked on Android 9+ and an
  // unexpected scheme is not an image.
  if (!/^https:\/\/[^\s]+$/i.test(url)) return null;
  return url;
}

function pickLength(e: Record<string, unknown>): number | null {
  for (const key of ['runtime', 'length']) {
    const n = Number(e[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * Series Fanart out of the payload's `images` list.
 *
 * TVDB lists several cover types (Banner 758×140, Poster, Fanart 1920×1080,
 * Clearlogo). Only Fanart is used here: the thin Banner is too low to fill the
 * details header, and a poster there is what the app already falls back to.
 * Match on the cover type case-insensitively; a malformed entry is skipped.
 */
export function pickFanart(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const images = (payload as Record<string, unknown>).images;
  if (!Array.isArray(images)) return null;
  for (const img of images) {
    if (!img || typeof img !== 'object' || Array.isArray(img)) continue;
    const o = img as Record<string, unknown>;
    const type = typeof o.coverType === 'string' ? o.coverType.trim().toLowerCase() : '';
    if (type !== 'fanart') continue;
    const url = pickStill(o.url);
    if (url) return url;
  }
  return null;
}

/**
 * TVDB/ani.zip payload -> episode meta keyed by episode number.
 *
 * Defensive throughout: a non-object payload, a missing `episodes` map or one
 * malformed row must yield an empty/partial result, never a throw. Only
 * positive integer keys are kept — specials come as `S1`, `S2`, … and the
 * source episode rows are numbered, so a special can never decorate one.
 */
export function parseAniZipPayload(payload: unknown): AniZipParse {
  const fanart = pickFanart(payload);
  const empty: AniZipParse = { meta: {}, rows: 0, withArt: 0, fanart };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { meta: {}, rows: 0, withArt: 0, fanart: null };
  const eps = (payload as Record<string, unknown>).episodes;
  if (!eps || typeof eps !== 'object' || Array.isArray(eps)) return empty;

  const meta: Record<number, KitsuEpisodeMeta> = {};
  let rows = 0;
  let withArt = 0;
  for (const [key, raw] of Object.entries(eps as Record<string, unknown>)) {
    const num = Number(key);
    if (!Number.isInteger(num) || num <= 0) continue;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const e = raw as Record<string, unknown>;
    if (rows >= ANIZIP_MAX_EPISODES && !(num in meta)) continue;
    const title = pickTitle(e.title);
    const poster = pickStill(e.image);
    const synopsis = pickSynopsis(e);
    const length = pickLength(e);
    // Only keep rows that actually carry something usable: an empty object
    // would claim the episode is known and block a later refresh's hint.
    if (!title && !poster && !synopsis) continue;
    rows += 1;
    if (poster) withArt += 1;
    meta[num] = { title, poster, synopsis, length };
  }
  return { meta, rows, withArt, fanart };
}

/**
 * Does any of these episodes still have no still from Kitsu?
 *
 * The screens call ani.zip only when this is true. A Kitsu poster is never
 * replaced by ani.zip, and a row that the source itself already decorated is
 * still worth asking about when Kitsu has nothing — ani.zip is the better
 * still, the source's own is only the last resort.
 */
export function needsAniZip(
  episodeNumbers: readonly number[],
  kitsuMeta: Record<number, KitsuEpisodeMeta> | null
): boolean {
  if (!episodeNumbers.length) return false;
  for (const n of episodeNumbers) {
    if (!kitsuMeta || !kitsuMeta[n] || !kitsuMeta[n].poster) return true;
  }
  return false;
}
