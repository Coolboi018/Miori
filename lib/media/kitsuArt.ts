// Kitsu POSTER art for the hero — the app's largest surface.
//
// ─────────────────────────────────────────────────────────────────────────
// OFF AS OF 14 DEC (`KITSU_HERO_POSTERS = false`). Every hero slide draws
// AniList's `extraLarge` again: it is 460 wide on every title, which turned out
// to be good enough, and the swap cost a Kitsu title lookup plus two HEAD/range
// requests per title for an upgrade most slides did not get. Flip the constant
// below to `true` to bring it back exactly as it was — the width gate, the byte
// cap and the disk cache all still work.
// ─────────────────────────────────────────────────────────────────────────
//
// THE PROBLEM. The hero is a full-bleed portrait crop (440dp tall, `cover`), and
// AniList caps covers at 460px wide (`extraLarge` returns a 460-wide file and
// larger tokens 404). So the biggest art in the app is drawn from the smallest
// image either provider offers, and it shows: the slide is upscaled roughly 2.5x
// on a 3x phone.
//
// Kitsu's poster is not capped: measured on three titles, `original` came back
// 460x649 (Frieren), 831x1252 (DanMachi) and 2048x2896 (Dandadan). So the same
// request can be 4x the pixels AniList gives.
//
// WHY THIS WAS REMOVED ONCE, AND WHY IT IS BACK. A previous version resolved all
// eight slides at launch: sixteen requests on a cold start, for art most people
// see for five seconds, plus a persisted mapping store. That cost is gone now:
// `ensureKitsuPoster` is called for the CURRENT slide and the NEXT one only — one
// or two requests per dwell — everything is cached on disk, and AniList art still
// draws first. A Kitsu poster replaces it only when it lands, so the hero never
// shows a hole and a slow Kitsu costs nothing visible.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { kitsuRequest, resolveKitsuAnimeId } from './kitsuEpisodes';
import { imageSize } from './imageSize';

// v2: the swap needs a measured width now (see `choosePosterUrl`). A cache
// written under v1 holds URLs chosen without that test, so those titles would
// keep a soft poster forever. One re-ask per title, once.
/**
 * THE SWITCH. `false` = AniList posters only, and no Kitsu request is made.
 *
 * Why off: the hero was asking Kitsu for a bigger poster, and after the width
 * gate landed the honest answer for many titles was "AniList's 460 is the same
 * as ours" (Frieren 460, One Piece 508) — so the app paid a search, a HEAD and a
 * 64 KB range request to decide NOT to change the picture. AniList already has
 * fine art for every slide; the lookups are unnecessary API usage.
 */
export const KITSU_HERO_POSTERS = false;

const STORE_KEY = 'miori:kitsu-posters.v2';
const HEADERS = { Accept: 'application/vnd.api+json' };
/** Posters kept on disk. One entry is an id and a URL — a few hundred is noise. */
const CACHE_MAX = 300;

/** anilistId -> poster URL, or null when Kitsu has no poster for that title. */
const posters = new Map<number, string | null>();
/** Titles with a lookup in flight, so two heroes do not ask twice. */
const pending = new Set<number>();
const listeners = new Set<() => void>();

let loaded: Promise<void> | null = null;
let writeTimer: ReturnType<typeof setTimeout> | null = null;
/** Bumped whenever a poster lands. A component keys its memo on this. */
let version = 0;

function emit(): void {
  version += 1;
  for (const l of listeners) l();
}

export function subscribeKitsuArt(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function kitsuArtVersion(): number {
  return version;
}

/** The cached poster URL for a title, or null (unknown OR known-missing). */
export function peekKitsuPoster(anilistId: number): string | null {
  return posters.get(anilistId) ?? null;
}

/** Whether that title has been asked about at all. */
export function hasKitsuPosterLookup(anilistId: number): boolean {
  return posters.has(anilistId);
}

function ensureLoaded(): Promise<void> {
  if (!loaded) {
    loaded = AsyncStorage.getItem(STORE_KEY)
      .then((raw) => {
        if (!raw) return;
        const entries = JSON.parse(raw) as Array<[number, string | null]>;
        for (const [id, url] of entries) {
          if (typeof id !== 'number') continue;
          posters.set(id, typeof url === 'string' ? url : null);
        }
      })
      .catch(() => {
        /* unreadable — the lookups simply happen again */
      });
  }
  return loaded;
}

function schedulePersist(): void {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    while (posters.size > CACHE_MAX) {
      const oldest = posters.keys().next();
      if (oldest.done) break;
      posters.delete(oldest.value);
    }
    void AsyncStorage.setItem(STORE_KEY, JSON.stringify([...posters.entries()])).catch(() => {});
  }, 800);
}

/** A Kitsu `posterImage` object: the URLs plus their dimensions. */
interface PosterImage {
  original?: string | null;
  large?: string | null;
  medium?: string | null;
  small?: string | null;
  tiny?: string | null;
  meta?: { dimensions?: Record<string, { width?: number; height?: number }> };
}

/**
 * The biggest poster worth downloading for one hero slide — and ONLY when it is
 * actually better than the AniList cover it replaces.
 *
 * THE REPORT THIS FIXES (14 Dec). "Some of them in Kitsu have low quality." That
 * is per TITLE, not per tier: a show scanned from a small source is small in
 * EVERY tier, `original` included, so the old rule ("original, unless it is
 * heavy") happily swapped in a 300px picture over AniList's 460px one and made
 * the biggest surface in the app softer.
 *
 * SO THE TEST IS A MEASUREMENT. The hero draws AniList's `extraLarge`, which is
 * 460 wide, and anything at or under that is not an upgrade. An original must be
 * at least `MIN_HERO_WIDTH` wide to be used; below it, or when the width cannot
 * be read at all, this returns null and the slide keeps AniList's cover.
 *
 * The width comes from the file's own header bytes (`lib/media/imageSize`), read
 * with a 64 KB ranged request — no picture is downloaded to answer it.
 *
 * SIZE IS STILL CAPPED. `original` is uncapped (Dandadan's is 1.7 MB against a
 * 72 KB `large`), so a poster that is both wide AND heavy uses the 550-wide
 * `large` instead: a downscale of the same good scan is still better than
 * AniList's 460.
 */
const MAX_ORIGINAL_BYTES = 800 * 1024;
/** AniList's `extraLarge` — the width the hero already has. */
const ANILIST_HERO_WIDTH = 460;
/** 1.35x that width: a gain big enough to be worth the extra request. */
const MIN_HERO_WIDTH = Math.round(ANILIST_HERO_WIDTH * 1.35);
/** Enough for a JPEG with an EXIF block, a PNG IHDR or a WebP header. */
const HEAD_BYTES = 64 * 1024;

async function contentLength(url: string): Promise<number | null> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4_000);
    try {
      const res = await fetch(url, { method: 'HEAD', signal: ctrl.signal });
      if (!res.ok) return null;
      const raw = res.headers.get('content-length');
      const bytes = raw ? Number(raw) : NaN;
      return Number.isFinite(bytes) && bytes > 0 ? bytes : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/**
 * The width in an image's leading bytes, or null.
 *
 * A ranged request, so a 2 MB original costs 64 KB to measure. Kitsu answers
 * `206 Partial Content` for this (checked live), so the big originals — Dandadan
 * 1.76 MB, Chainsaw Man 8.8 MB — are never downloaded just to measure them.
 */
async function imageWidth(url: string): Promise<number | null> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6_000);
    try {
      const res = await fetch(url, {
        headers: { Range: `bytes=0-${HEAD_BYTES - 1}` },
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      const bytes = new Uint8Array(await res.arrayBuffer());
      return imageSize(bytes)?.width ?? null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export async function choosePosterUrl(p: PosterImage | null | undefined): Promise<string | null> {
  if (!p) return null;
  let largestKnown: { url: string; width: number } | null = null;
  for (const key of ['large', 'medium', 'small', 'tiny'] as const) {
    const url = p[key];
    if (typeof url !== 'string' || !url) continue;
    const width = p.meta?.dimensions?.[key]?.width ?? 0;
    if (!largestKnown || width > largestKnown.width) largestKnown = { url, width };
  }
  const fallback = largestKnown?.url ?? null;

  const original = typeof p.original === 'string' && p.original ? p.original : null;
  // No original is no evidence of quality: keep the AniList cover rather than
  // swap in a tier whose real size Kitsu does not publish.
  if (!original) return null;

  // WIDTH FIRST, bytes second. Measured on 14 Dec: Frieren 460 wide (no gain
  // over AniList), One Piece 508 (still no gain), DanMachi 831, Dandadan 2048.
  // Kitsu's tiers are fixed (`large` is always 550), so tier choice says nothing
  // about a title's real quality — only the original's width does.
  const width = await imageWidth(original);
  if (width === null || width < MIN_HERO_WIDTH) return null;

  // A good scan, but heavy (Dandadan's original is 1.76 MB against a 72 KB
  // `large`): use the 550-wide tier, which is a downscale of that same scan and
  // still beats AniList's 460.
  const bytes = await contentLength(original);
  if (bytes !== null && bytes > MAX_ORIGINAL_BYTES) return fallback;
  return original;
}

async function fetchPoster(kitsuId: string): Promise<string | null> {
  const res = await kitsuRequest((signal) =>
    fetch(`https://kitsu.io/api/edge/anime/${kitsuId}`, { headers: HEADERS, signal })
  );
  if (!res.ok) return null;
  const json = (await res.json()) as {
    data?: { attributes?: { posterImage?: PosterImage } };
  };
  return choosePosterUrl(json.data?.attributes?.posterImage);
}

/**
 * Ask Kitsu for one title's poster, unless it is already known or in flight.
 *
 * Never throws and never rejects: this is decoration behind a hero that already
 * has AniList art, so every failure is simply "keep what is on screen".
 */
export async function ensureKitsuPoster(
  anilistId: number,
  titles: readonly string[] = [],
  idMal?: number | null
): Promise<void> {
  // The switch, before anything else: no storage read, no search, no request.
  if (!KITSU_HERO_POSTERS) return;
  if (!anilistId) return;
  await Promise.race([ensureLoaded(), new Promise<void>((r) => setTimeout(r, 1_500))]);
  if (posters.has(anilistId) || pending.has(anilistId)) return;
  pending.add(anilistId);
  try {
    const kitsuId = await resolveKitsuAnimeId(anilistId, titles, idMal);
    if (!kitsuId) {
      posters.set(anilistId, null);
      schedulePersist();
      emit();
      return;
    }
    const url = await fetchPoster(kitsuId);
    posters.set(anilistId, url);
    schedulePersist();
    emit();
  } catch {
    /* keep AniList art */
  } finally {
    pending.delete(anilistId);
  }
}

/** Forget everything — the settings screen's "clear caches" button. */
export async function clearKitsuArtCache(): Promise<void> {
  posters.clear();
  pending.clear();
  await AsyncStorage.removeItem(STORE_KEY).catch(() => {});
  emit();
}
