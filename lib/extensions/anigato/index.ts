// Anigato (anigato.lol) extension.
//
// Library: AniList-native catalog. The site keys titles, episode lists and
// streams by the AniList id itself (its catalog detail also carries idMal and
// duration), so matching is a single catalog lookup instead of title search.
//
// Streams: `/api/watch/{anilistId}/sub/{ep}?fast=1` returns several HLS
// servers. Most of them are ordinary HLS playlists (direct CDN, Vault, proxy,
// main2, node/bcdn with standard AES-128 keys) that the native player can play
// with the site's Referer/Origin/User-Agent headers. The "Self" servers return
// a custom `SELFP1.` encrypted playlist, so resolve() skips them. Dub rows are
// not requested or offered: Miori has no audio-language support yet.
//
// Subtitles: per-stream `/api/sub.vtt?...` tracks are plain WEBVTT. ASS tracks
// are skipped because Miori's subtitle parser reads VTT/SRT only.
//
// Skip markers: `/api/skip-times/{malId}/{ep}?length={seconds}` (MAL id, not
// AniList id); length comes from the catalog's per-episode duration in minutes.

import type {
  EpisodeInfo,
  Extension,
  ExtensionMatch,
  SubtitleTrack,
  WatchSource,
} from '../types';

const BASE = 'https://anigato.lol';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT = 20000;
const CATALOG_TTL = 10 * 60 * 1000;
const EPISODES_TTL = 3 * 60 * 1000;

const API_HEADERS: Record<string, string> = {
  'User-Agent': UA,
  Accept: 'application/json',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: `${BASE}/`,
  Origin: BASE,
};
const STREAM_HEADERS: Record<string, string> = {
  'User-Agent': UA,
  Accept: '*/*',
  Referer: `${BASE}/`,
  Origin: BASE,
};

export interface AnigatoCatalogAnime {
  id?: number;
  idMal?: number | null;
  title?: {
    romaji?: string;
    english?: string;
    native?: string;
    userPreferred?: string;
  };
  episodes?: number | null;
  duration?: number | null;
}

interface RawSubtitle {
  url?: string;
  lang?: string;
  label?: string;
  default?: boolean;
  format?: string;
  machine?: boolean;
}

interface RawStream {
  id?: string;
  serverName?: string;
  name?: string;
  type?: string;
  quality?: string;
  url?: string;
  isM3U8?: boolean;
  subtitles?: RawSubtitle[];
}

interface WatchResponse {
  success?: boolean;
  error?: string;
  streams?: RawStream[];
}

interface RawEpisode {
  id?: string;
  number?: number | string;
  title?: string;
  thumbnail?: string;
  description?: string;
}

interface SkipMarker {
  start: number;
  end: number;
}

interface SkipMarkers {
  intro: SkipMarker | null;
  outro: SkipMarker | null;
}

interface ApiResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
}

export interface AnigatoExtensionOptions {
  fetchImpl?: typeof fetch;
}

function absoluteUrl(input: string): string {
  const u = String(input ?? '').trim();
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('//')) return `https:${u}`;
  if (u.startsWith('/')) return `${BASE}${u}`;
  return `${BASE}/${u}`;
}

function hostOf(url: string): string {
  const m = /^https?:\/\/([^/?#]+)/i.exec(url);
  return m ? m[1].toLowerCase().replace(/:\d+$/, '') : '';
}

function pathOf(url: string): string {
  const rest = url.replace(/^https?:\/\/[^/?#]+/i, '');
  return rest || '/';
}

function isUsableStream(stream: RawStream): boolean {
  if (!stream || typeof stream.url !== 'string' || !stream.url.trim()) return false;
  if (stream.isM3U8 === false) return false;
  const abs = absoluteUrl(stream.url);
  const host = hostOf(abs);
  if (!host) return false;
  // The site's own "Self" / "Self 2" servers answer with a custom SELFP1
  // encrypted playlist (`/{id}/{ep}/{audio}/master.m3u8` and the `/m3/...`
  // twin). Every plain HLS playlist from the same host uses another path.
  if (host === 'anigato.lol' || host.endsWith('.anigato.lol')) {
    if (/\/master\.m3u8(?:$|\?)/i.test(pathOf(abs))) return false;
  }
  return true;
}

function serverLabel(stream: RawStream): string {
  const server = String(stream.serverName ?? '').trim() || 'Server';
  const name = String(stream.name ?? '').trim();
  const extra = name && name !== server && !/^\d+$/.test(name) ? ` ${name}` : '';
  return `Sub · ${server}${extra}`;
}

function isAssSubtitle(sub: RawSubtitle): boolean {
  const format = String(sub.format ?? '').toLowerCase();
  if (format === 'ass' || format === 'ssa') return true;
  return /\/api\/sub\.ass(?:\?|$)/i.test(String(sub.url ?? ''));
}

function subtitleScore(sub: RawSubtitle): number {
  let score = 0;
  if (sub.default) score -= 4;
  const label = String(sub.label ?? '').trim().toLowerCase();
  const lang = String(sub.lang ?? '').trim().toLowerCase();
  if (label === 'english' || lang === 'en') score -= 2;
  if (sub.machine) score += 2;
  return score;
}

function collectSubtitles(responses: WatchResponse[]): SubtitleTrack[] {
  const raw: RawSubtitle[] = [];
  const seen = new Set<string>();
  for (const res of responses) {
    for (const stream of res.streams ?? []) {
      for (const sub of stream.subtitles ?? []) {
        if (!sub || typeof sub.url !== 'string' || !sub.url.trim()) continue;
        if (isAssSubtitle(sub)) continue;
        const url = absoluteUrl(sub.url);
        if (seen.has(url)) continue;
        seen.add(url);
        raw.push(sub);
      }
    }
  }
  raw.sort((a, b) => subtitleScore(a) - subtitleScore(b));
  return raw.map((sub) => ({
    label: String(sub.label || sub.lang || 'Subtitle').trim() || 'Subtitle',
    lang: typeof sub.lang === 'string' && sub.lang.trim() ? sub.lang.trim() : undefined,
    url: absoluteUrl(String(sub.url)),
    headers: { ...STREAM_HEADERS },
  }));
}

function parseMarker(raw: any, kind: 'intro' | 'outro'): SkipMarker | null {
  if (!raw || raw.kind !== kind) return null;
  const start = Number(raw.start);
  const end = Number(raw.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return null;
  return { start, end };
}

async function requestJson<T = any>(
  fetchImpl: typeof fetch,
  apiPath: string,
  label: string
): Promise<ApiResult<T>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT);
  try {
    const res = await fetchImpl(`${BASE}${apiPath}`, {
      headers: API_HEADERS,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data: T | null = null;
    if (text) {
      try {
        data = JSON.parse(text) as T;
      } catch {
        data = null;
      }
    }
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error(`anigato: ${label} timed out`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------- catalog / episodes ----------------

const catalogCache = new Map<number, { anime: AnigatoCatalogAnime; at: number }>();
const episodesCache = new Map<number, { episodes: EpisodeInfo[]; at: number }>();

async function loadAnime(
  fetchImpl: typeof fetch,
  anilistId: number
): Promise<AnigatoCatalogAnime | null> {
  const id = Number(anilistId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const cached = catalogCache.get(id);
  if (cached && Date.now() - cached.at < CATALOG_TTL) return cached.anime;
  try {
    const res = await requestJson<AnigatoCatalogAnime>(
      fetchImpl,
      `/api/catalog/anime/${encodeURIComponent(String(id))}`,
      'catalog'
    );
    if (res.status === 404) return null;
    if (!res.ok || !res.data || typeof res.data !== 'object') {
      throw new Error(`anigato: catalog HTTP ${res.status}`);
    }
    catalogCache.set(id, { anime: res.data, at: Date.now() });
    return res.data;
  } catch (e) {
    if (cached) return cached.anime;
    throw e;
  }
}

async function loadEpisodes(fetchImpl: typeof fetch, anilistId: number): Promise<EpisodeInfo[]> {
  const id = Number(anilistId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('anigato: bad anilist id');
  const cached = episodesCache.get(id);
  if (cached && Date.now() - cached.at < EPISODES_TTL) return cached.episodes;
  const res = await requestJson<{ success?: boolean; episodes?: RawEpisode[]; error?: string }>(
    fetchImpl,
    `/api/episodes/${encodeURIComponent(String(id))}?title=`,
    'episodes'
  );
  if (!res.ok) {
    const msg = res.data?.error || `HTTP ${res.status}`;
    throw new Error(`anigato: episodes ${msg}`);
  }
  const raw = Array.isArray(res.data?.episodes) ? res.data!.episodes! : [];
  const seen = new Set<number>();
  const episodes: EpisodeInfo[] = [];
  for (const ep of raw) {
    const num = Number(ep?.number);
    if (!Number.isFinite(num) || num <= 0 || seen.has(num)) continue;
    seen.add(num);
    const title = typeof ep.title === 'string' && ep.title.trim() ? ep.title.trim() : undefined;
    const poster =
      typeof ep.thumbnail === 'string' && ep.thumbnail.trim() ? ep.thumbnail.trim() : null;
    const synopsis =
      typeof ep.description === 'string' && ep.description.trim()
        ? ep.description.trim()
        : null;
    episodes.push({ number: num, title, poster, synopsis, duration: null });
  }
  episodes.sort((a, b) => a.number - b.number);
  if (!episodes.length) throw new Error('anigato: no episodes');
  episodesCache.set(id, { episodes, at: Date.now() });
  return episodes;
}

// ---------------- streams / skip markers ----------------

async function fetchWatch(
  fetchImpl: typeof fetch,
  anilistId: number,
  episode: number
): Promise<WatchResponse | null> {
  try {
    const res = await requestJson<WatchResponse>(
      fetchImpl,
      `/api/watch/${encodeURIComponent(String(anilistId))}/sub/${encodeURIComponent(
        String(episode)
      )}?title=&fast=1`,
      'watch sub'
    );
    if (!res.ok || !res.data || res.data.success === false) return null;
    return res.data;
  } catch {
    return null;
  }
}

async function fetchSkipMarkers(
  fetchImpl: typeof fetch,
  malId: number | null | undefined,
  episode: number,
  durationMinutes: number | null | undefined
): Promise<SkipMarkers> {
  const none: SkipMarkers = { intro: null, outro: null };
  const mal = Number(malId);
  const length = Math.round(Number(durationMinutes ?? 0) * 60);
  if (!Number.isFinite(mal) || mal <= 0) return none;
  if (!Number.isFinite(length) || length <= 0) return none;
  if (!Number.isFinite(episode) || Math.abs(episode - Math.round(episode)) > 1e-6) return none;
  const epInt = Math.round(episode);
  try {
    const res = await requestJson<{ success?: boolean; segments?: any[] }>(
      fetchImpl,
      `/api/skip-times/${encodeURIComponent(String(mal))}/${epInt}?length=${length}`,
      'skip-times'
    );
    if (!res.ok || !res.data || res.data.success === false) return none;
    let intro: SkipMarker | null = null;
    let outro: SkipMarker | null = null;
    for (const seg of Array.isArray(res.data.segments) ? res.data.segments : []) {
      if (!intro) intro = parseMarker(seg, 'intro');
      if (!outro) outro = parseMarker(seg, 'outro');
    }
    return { intro, outro };
  } catch {
    return none;
  }
}

async function resolveSources(
  fetchImpl: typeof fetch,
  anilistId: number,
  episode: number,
  idMal?: number | null
): Promise<WatchSource[]> {
  const epNum = Number(episode);
  if (!Number.isFinite(epNum) || epNum <= 0) throw new Error('anigato: bad episode');

  const [anime, subRes] = await Promise.all([
    loadAnime(fetchImpl, anilistId).catch(() => null),
    fetchWatch(fetchImpl, anilistId, epNum),
  ]);

  if (!subRes) throw new Error('anigato: no playable sources');

  const subtitles = collectSubtitles([subRes]);
  const markers = await fetchSkipMarkers(
    fetchImpl,
    anime?.idMal ?? idMal ?? null,
    epNum,
    anime?.duration ?? null
  );

  const sources: WatchSource[] = [];
  const seen = new Set<string>();
  for (const stream of Array.isArray(subRes.streams) ? subRes.streams : []) {
    if (!isUsableStream(stream)) continue;
    const url = absoluteUrl(String(stream.url));
    if (seen.has(url)) continue;
    seen.add(url);
    sources.push({
      url,
      container: 'hls',
      quality: serverLabel(stream),
      headers: { ...STREAM_HEADERS },
      subtitles: subtitles.length
        ? subtitles.map((track) => ({ ...track, headers: { ...track.headers } }))
        : undefined,
      intro: markers.intro,
      outro: markers.outro,
    });
  }
  if (!sources.length) throw new Error('anigato: no playable sources');
  return sources;
}

// ---------------- extension ----------------

export function createAnigatoExtension(opts?: AnigatoExtensionOptions): Extension {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  return {
    id: 'anigato',
    label: 'Anigato',
    version: '1.0.0',
    contractVersion: 1,
    capabilities: { subtitles: true, skipMarkers: true, thumbnails: false },

    async match(anilistId: number): Promise<ExtensionMatch> {
      try {
        const anime = await loadAnime(fetchImpl, anilistId);
        return anime ? { available: true, externalId: anilistId } : { available: false };
      } catch {
        return { available: false };
      }
    },

    async episodes(anilistId: number): Promise<EpisodeInfo[]> {
      return loadEpisodes(fetchImpl, anilistId);
    },

    async resolve(
      anilistId: number,
      episode: number,
      idMal?: number | null
    ): Promise<WatchSource[]> {
      return resolveSources(fetchImpl, anilistId, episode, idMal);
    },
  };
}
