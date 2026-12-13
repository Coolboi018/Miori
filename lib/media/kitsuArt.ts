// Kitsu POSTER art for the hero — the app's largest surface.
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

const STORE_KEY = 'miori:kitsu-posters.v1';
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
 * The biggest poster worth downloading for one hero slide.
 *
 * `original` IS THE ONLY TIER THAT CAN BEAT `large` (550 wide, the size Kitsu
 * publishes dimensions for), and it is the whole point of this module: measured
 * originals are 460x649 (Frieren), 831x1252 (DanMachi) and 2048x2896 (Dandadan).
 *
 * BUT IT IS UNCAPPED, so one title can be an 18x download: Dandadan's original is
 * 1.7 MB against its 72 KB `large`. On a phone that is a real cost for art shown
 * for five seconds, so the size is checked with a HEAD first — headers only, no
 * body — and anything over the cap falls back to `large`.
 *
 * A HEAD that fails counts as "unknown", and unknown takes the cap's side: a
 * missing poster is a worse outcome than a slightly soft one.
 */
const MAX_ORIGINAL_BYTES = 800 * 1024;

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
  if (!original) return fallback;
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
