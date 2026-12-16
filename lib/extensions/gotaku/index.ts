// Gotaku (gotaku.to / gotaku.ch / gotaku.li) extension.
//
// Library: AniList-mapped titles with episode lists that can include episodes
// ahead of airing; soft-sub, hard-sub and dub tracks when the episode has them.
// Sub and dub are resolved separately, one language per call.
//
// Streams: the site's own player (gotakuplay.nl) serves custom AES-GCM
// encrypted HLS with an obfuscated 8 KiB prefix per segment. Miori's native
// player cannot decrypt that itself, so resolve() registers each stream with
// the in-app localhost relay (proxy-server.ts) and returns the local master
// URL. The relay also refreshes the ~10-minute manifest token transparently.
//
// API notes:
//  - Search is `GET /api/v1/titles?q=<title>` (NOT `search=`; the wrong param
//    is ignored and returns trending rows).
//  - Episode list / episode / embed responses are sealed (`?k=<build>`), and
//    the site rotates the build + XOR seed in its main JS bundle. We extract
//    [version, seed] from the bundle once and refresh on HTTP 426.
//  - Embed `type` is soft_sub / hard_sub / dub; `sub` is not valid. A sub
//    resolve exposes the soft/hard tracks, a dub resolve the dub track.

import type {
  AudioLanguage,
  EpisodeInfo,
  Extension,
  ExtensionMatch,
  ResolveHint,
  SubtitleTrack,
  WatchSource,
} from '../types';
import {
  decryptManifestResponse,
  extractApiCredentials,
  manifestHandshake,
  pathSegments,
  resolveUrl,
  unsealApiBody,
  utf8Decode,
  type GotakuCredentials,
} from '../../crypto/gotaku';
import type { GotakuCaptionInput, GotakuStreamBundle } from './proxy';
import { addGotakuStream } from './proxy-server';

export type GotakuAddStream = (input: {
  manifest: any;
  captions: GotakuCaptionInput[];
  embedUrl?: string;
  watchReferer?: string;
  refresh?: () => Promise<GotakuStreamBundle | null>;
}) => Promise<{ streamId: string; masterUrl: string; origin: string }>;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MIRRORS = ['https://gotaku.to', 'https://gotaku.ch', 'https://gotaku.li'];
const TITLE_TTL = 10 * 60 * 1000;
const EPISODES_TTL = 3 * 60 * 1000;
const CREDS_TTL = 30 * 60 * 1000;
const REQUEST_TIMEOUT = 20000;

// Fallback credentials (the live bundle on 15 Dec was build 11). The bundle
// is parsed on every fresh start; this only helps if the bundle shape changes.
const FALLBACK_IE1 = [87,12,28,37,63,235,120,247,97,25,108,174,26,4,202,169,55,25,109,17,210,132,13,189,134,85,50,211,174,187,14,5];
const FALLBACK_IE2 = [162,0,57,232,251,16,239,187,241,179,162,216,158,60,68,243,83,75,124,6,85,255,166,55,178,120,205,220,152,43,39,2];
const FALLBACK_SEED = new Uint8Array(32);
for (let i = 0; i < 32; i++) FALLBACK_SEED[i] = (FALLBACK_IE1[i] ^ FALLBACK_IE2[i]) & 0xff;
const FALLBACK_CREDS: GotakuCredentials = { version: '11', seed: FALLBACK_SEED };

let activeBase: string | null = null;

interface RawResponse {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  bytes: Uint8Array;
}

async function requestBytes(
  url: string,
  headers: Record<string, string>,
  label: string,
  ms = REQUEST_TIMEOUT
): Promise<RawResponse> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    const ab = await res.arrayBuffer();
    const map: Record<string, string> = {};
    try {
      res.headers.forEach((v, k) => {
        map[k.toLowerCase()] = v;
      });
    } catch {
      /* header iteration unavailable */
    }
    return { ok: res.ok, status: res.status, headers: map, bytes: new Uint8Array(ab) };
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error(`${label} timed out after ${ms}ms`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function browserHeaders(accept: string, referer: string, base?: string): Record<string, string> {
  const out: Record<string, string> = {
    'User-Agent': UA,
    Accept: accept,
    'Accept-Language': 'en-US,en;q=0.9',
    Referer: referer,
  };
  if (base) out.Origin = base;
  return out;
}

// ---------------- base mirror + credentials ----------------

const credsCache = new Map<string, { creds: GotakuCredentials; at: number }>();

async function fetchCredentials(base: string, force = false): Promise<GotakuCredentials> {
  const cached = credsCache.get(base);
  if (!force && cached && Date.now() - cached.at < CREDS_TTL) return cached.creds;
  try {
    const page = await requestBytes(
      `${base}/browse`,
      browserHeaders('text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', `${base}/`),
      'gotaku home'
    );
    if (!page.ok) throw new Error(`home HTTP ${page.status}`);
    const html = utf8Decode(page.bytes);
    const m =
      /\/build\/[A-Za-z0-9_-]+\/assets\/main-[A-Za-z0-9_-]+\.js/.exec(html) ??
      /\/assets\/main-[A-Za-z0-9_-]+\.js/.exec(html) ??
      /src="([^"]*main-[A-Za-z0-9_-]+\.js)"/.exec(html);
    if (!m) throw new Error('main bundle not found');
    const mainPath = m[0].replace(/^src="/, '').replace(/"$/, '');
    const jsRes = await requestBytes(
      resolveUrl(`${base}/`, mainPath),
      browserHeaders('*/*', `${base}/`),
      'gotaku bundle'
    );
    if (!jsRes.ok) throw new Error(`bundle HTTP ${jsRes.status}`);
    const extracted = extractApiCredentials(utf8Decode(jsRes.bytes));
    if (!extracted) throw new Error('api credentials not found');
    credsCache.set(base, { creds: extracted, at: Date.now() });
    return extracted;
  } catch (e) {
    if (cached) return cached.creds;
    if (force) throw e;
    credsCache.set(base, { creds: FALLBACK_CREDS, at: Date.now() - CREDS_TTL + 60000 });
    return FALLBACK_CREDS;
  }
}

async function withBase<T>(run: (base: string) => Promise<T>): Promise<T> {
  const order = activeBase
    ? [activeBase, ...MIRRORS.filter((m) => m !== activeBase)]
    : [...MIRRORS];
  let lastError: unknown = null;
  for (const base of order) {
    try {
      const result = await run(base);
      activeBase = base;
      return result;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('gotaku: all mirrors failed');
}

// ---------------- API calls ----------------

interface ApiOptions {
  needsK?: boolean;
  refererPath?: string;
  label: string;
}

async function apiGetOnBase<T = any>(
  base: string,
  apiPath: string,
  opts: ApiOptions
): Promise<T> {
  const needsK = !!opts.needsK;
  let creds: GotakuCredentials | null = needsK ? await fetchCredentials(base) : null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const url =
      `${base}/api/v1${apiPath}` +
      (creds ? `${apiPath.includes('?') ? '&' : '?'}k=${encodeURIComponent(creds.version)}` : '');
    const referer = `${base}${opts.refererPath ?? '/'}`;
    const res = await requestBytes(
      url,
      browserHeaders('application/json', referer, base),
      opts.label
    );
    if (res.status === 426 && needsK && attempt === 0) {
      creds = await fetchCredentials(base, true);
      continue;
    }
    const text = utf8Decode(res.bytes);
    let parsed: any = null;
    let isJson = false;
    try {
      parsed = JSON.parse(text);
      isJson = true;
    } catch {
      isJson = false;
    }
    if (!res.ok) {
      const msg = parsed?.message || parsed?.error || `HTTP ${res.status}`;
      throw new Error(`gotaku: ${opts.label} ${msg}`);
    }
    if (isJson) return parsed as T;
    if (needsK && creds) {
      // Sealed response: first byte is the build number, not '{'.
      return unsealApiBody<T>(res.bytes, creds);
    }
    throw new Error(`gotaku: ${opts.label} unexpected response`);
  }
  throw new Error(`gotaku: ${opts.label} failed`);
}

function apiGet<T = any>(apiPath: string, opts: ApiOptions): Promise<T> {
  return withBase((base) => apiGetOnBase<T>(base, apiPath, opts));
}

function apiGetAtBase<T = any>(base: string, apiPath: string, opts: ApiOptions): Promise<T> {
  return apiGetOnBase<T>(base, apiPath, opts);
}

// ---------------- title matching ----------------

interface SearchItem {
  id?: string;
  name?: string;
  name_romaji?: string;
  poster_url?: string;
  alt_names?: string[];
  episodes?: { latest_sub?: number; latest_dub?: number; total?: number };
  format?: string;
  year?: number;
  is_adult?: boolean;
}

interface TitleEntry {
  base: string;
  slug: string;
  name: string;
  anilistId?: number | null;
  malId?: number | null;
  at: number;
}

const titleCache = new Map<number, TitleEntry>();
const searchCache = new Map<string, { items: SearchItem[]; at: number }>();

function normTitle(input: string): string {
  let s = String(input ?? '').toLowerCase();
  try {
    s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  } catch {
    /* Hermes without normalize */
  }
  return s
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreNames(result: SearchItem, titles: string[]): number {
  const isNorm = titles.map(normTitle).filter(Boolean);
  if (!isNorm.length) return 0;
  const names = [result.name, result.name_romaji]
    .map((s) => normTitle(String(s ?? '')))
    .filter(Boolean);
  if (!names.length) return 0;
  let best = 0;
  for (const name of names) {
    for (const wanted of isNorm) {
      if (name === wanted) best = Math.max(best, 100);
      else if (name.startsWith(wanted) || wanted.startsWith(name)) best = Math.max(best, 82);
      else if (wanted.length >= 4 && (name.includes(wanted) || wanted.includes(name))) {
        best = Math.max(best, 70);
      } else {
        const a = new Set(name.split(' '));
        const b = wanted.split(' ');
        const hit = b.filter((t) => a.has(t)).length;
        best = Math.max(best, Math.round((hit / Math.max(1, b.length)) * 55));
      }
    }
  }
  return best;
}

async function searchOnBase(base: string, query: string): Promise<SearchItem[]> {
  const key = `${base}|${query.toLowerCase()}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.items;
  const res = await apiGetAtBase<{ data?: SearchItem[] }>(
    base,
    `/titles?q=${encodeURIComponent(query)}&limit=28&page=1`,
    { refererPath: `/browse?q=${encodeURIComponent(query)}`, label: 'search' }
  );
  const items = Array.isArray(res?.data) ? (res.data as SearchItem[]) : [];
  searchCache.set(key, { items, at: Date.now() });
  return items;
}

async function searchAnyBase(query: string): Promise<{ base: string; items: SearchItem[] }> {
  return withBase(async (base) => {
    const items = await searchOnBase(base, query);
    return { base, items };
  });
}

function parseIdFromLink(link: unknown, pattern: RegExp): number | null {
  if (typeof link !== 'string') return null;
  const m = pattern.exec(link);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function findTitle(
  anilistId: number,
  idMal?: number | null,
  hint?: ResolveHint
): Promise<TitleEntry | null> {
  const cached = titleCache.get(anilistId);
  if (cached && Date.now() - cached.at < TITLE_TTL) return cached;

  const titles = (Array.isArray(hint?.titles) ? hint!.titles! : [])
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .slice(0, 4);
  if (!titles.length) return null;

  const merged = new Map<string, { base: string; item: SearchItem; score: number }>();
  for (const title of titles.slice(0, 3)) {
    try {
      const { base, items } = await searchAnyBase(title);
      for (const item of items) {
        if (!item?.id || merged.has(item.id)) continue;
        merged.set(item.id, { base, item, score: scoreNames(item, titles) });
      }
    } catch {
      /* try next title */
    }
  }
  const ranked = Array.from(merged.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  let fallback: TitleEntry | null = null;
  for (const cand of ranked) {
    let detail: any;
    try {
      detail = await apiGetAtBase<any>(cand.base, `/titles/${encodeURIComponent(cand.item.id!)}`, {
        refererPath: `/title/${cand.item.id}`,
        label: 'title',
      });
    } catch {
      continue;
    }
    const info = detail?.data?.title ?? detail?.data ?? detail?.title ?? null;
    if (!info) continue;
    const alId =
      Number(info.anilist_id ?? info.anilistId ?? 0) ||
      parseIdFromLink(info.links?.al, /anilist\.co\/anime\/(\d+)/i);
    const malId =
      parseIdFromLink(info.links?.mal, /myanimelist\.net\/anime\/(\d+)/i) ||
      Number(info.id_mal ?? 0) ||
      null;
    const slug = String(info.id ?? info.url ?? cand.item.id);
    const entry: TitleEntry = {
      base: cand.base,
      slug,
      name: String(info.name ?? cand.item.name ?? ''),
      anilistId: alId ?? null,
      malId,
      at: Date.now(),
    };
    if ((alId && alId === anilistId) || (!alId && idMal && malId === idMal)) {
      titleCache.set(anilistId, entry);
      return entry;
    }
    if (!fallback && cand.score >= 90) {
      // No tracker link: only trust a nearly exact name match.
      const detailTitles = [
        info.name,
        info.name_romaji,
        ...(Array.isArray(info.alt_names) ? info.alt_names : []),
      ]
        .filter((s): s is string => typeof s === 'string')
        .map(normTitle);
      const wanted = titles.map(normTitle);
      if (detailTitles.some((n) => n && wanted.includes(n))) fallback = entry;
    }
  }
  if (fallback) {
    titleCache.set(anilistId, fallback);
    return fallback;
  }
  return null;
}

// ---------------- episodes ----------------

interface RawEpisode {
  id: string;
  number?: number;
  label?: string;
  name?: string;
  thumbnail_url?: string;
  aired_at?: string;
  is_filler?: boolean;
  is_canon?: boolean;
  sub?: boolean;
  dub?: boolean;
}

interface EpisodesCacheEntry {
  raw: RawEpisode[];
  mapped: EpisodeInfo[];
  at: number;
}

const episodesCache = new Map<string, EpisodesCacheEntry>();

async function loadEpisodes(entry: TitleEntry): Promise<EpisodesCacheEntry> {
  const hit = episodesCache.get(entry.slug);
  if (hit && Date.now() - hit.at < EPISODES_TTL) return hit;
  const res = await apiGetAtBase<{ data?: RawEpisode[]; meta?: any }>(
    entry.base,
    `/titles/${encodeURIComponent(entry.slug)}/episodes`,
    {
      needsK: true,
      refererPath: `/title/${entry.slug}`,
      label: 'episodes',
    }
  );
  const raw = (Array.isArray(res?.data) ? res.data : [])
    .filter((e): e is RawEpisode => !!e && typeof e.id === 'string' && e.id.length > 0)
    .slice();
  // Keep API order but sort by episode number so fractional/season-cour extras
  // stay in a sensible order for the list.
  raw.sort((a, b) => {
    const na = Number(a.number ?? a.label ?? 0);
    const nb = Number(b.number ?? b.label ?? 0);
    return na - nb;
  });
  const seen = new Set<number>();
  const mapped: EpisodeInfo[] = [];
  for (const e of raw) {
    const num = Number(e.number ?? e.label);
    if (!Number.isFinite(num) || num <= 0 || seen.has(num)) continue;
    seen.add(num);
    const title = typeof e.name === 'string' && e.name.trim() ? e.name.trim() : undefined;
    mapped.push({
      number: num,
      title,
      poster: typeof e.thumbnail_url === 'string' && e.thumbnail_url ? e.thumbnail_url : null,
      duration: null,
    });
  }
  const out: EpisodesCacheEntry = { raw, mapped, at: Date.now() };
  if (raw.length) episodesCache.set(entry.slug, out);
  return out;
}

// ---------------- stream resolution ----------------

interface EmbedData {
  url?: string;
  download_url?: string;
  skip?: {
    intro?: number[];
    outro?: number[];
  } | null;
}

interface EmbedManifestBundle extends GotakuStreamBundle {
  embedUrl: string;
  stamp: string;
  captionsBase?: string;
}

function markerFromArray(arr: unknown): { start: number; end: number } | null {
  if (!Array.isArray(arr) || arr.length < 2) return null;
  const start = Number(arr[0]);
  const end = Number(arr[1]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

function urlOrigin(url: string): string {
  const i = url.indexOf('://');
  if (i < 0) return '';
  const start = i + 3;
  const slash = url.indexOf('/', start);
  return slash < 0 ? url : url.slice(0, slash);
}

function deriveCaptionsBase(manifestBase: string, embedUrl: string): string | null {
  const segs = pathSegments(manifestBase);
  if (segs.length >= 2 && segs[0] === 'embed') {
    return `${urlOrigin(manifestBase)}/embed/${segs[1]}/captions`;
  }
  const eSegs = pathSegments(embedUrl);
  if (eSegs.length >= 2 && eSegs[0] === 'embed') {
    return `${urlOrigin(embedUrl)}/embed/${eSegs[1]}/captions`;
  }
  return null;
}

async function fetchEmbedBundle(
  embedUrl: string,
  watchReferer: string
): Promise<EmbedManifestBundle> {
  const htmlRes = await requestBytes(
    embedUrl,
    browserHeaders('text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', watchReferer),
    'gotaku embed'
  );
  if (!htmlRes.ok) throw new Error(`gotaku: embed HTTP ${htmlRes.status}`);
  const html = utf8Decode(htmlRes.bytes);
  const manifestBase = /data-manifest-base="([^"]+)"/.exec(html)?.[1];
  const stamp = /data-manifest-stamp="([^"]+)"/.exec(html)?.[1];
  const captionsBaseAttr = /data-captions-base="([^"]+)"/.exec(html)?.[1];
  if (!manifestBase || !/^https:\/\//i.test(manifestBase) || !stamp) {
    throw new Error('gotaku: embed page has no manifest attrs');
  }
  const handshake = manifestHandshake(stamp);
  const manifestRes = await requestBytes(
    `${manifestBase.replace(/\/+$/, '')}/${handshake.requestPath}`,
    browserHeaders('text/plain', embedUrl),
    'gotaku manifest'
  );
  if (!manifestRes.ok) throw new Error(`gotaku: manifest HTTP ${manifestRes.status}`);
  let manifest: any;
  try {
    manifest = decryptManifestResponse(utf8Decode(manifestRes.bytes), handshake.nonce);
  } catch {
    throw new Error('gotaku: manifest decrypt failed');
  }
  if (!manifest?.source) throw new Error('gotaku: manifest has no source');
  const keySeed = typeof manifest.keySeed === 'string' ? manifest.keySeed : '';
  const segmentBytes = Number(manifest.obf?.segmentBytes) || 0;
  const captionsBase =
    (captionsBaseAttr && /^https:\/\//i.test(captionsBaseAttr) ? captionsBaseAttr : '') ||
    deriveCaptionsBase(manifestBase, embedUrl) ||
    '';

  const captions: GotakuCaptionInput[] = [];
  const rawCaps = Array.isArray(manifest.captions) ? manifest.captions : [];
  for (const raw of rawCaps) {
    const label = String(raw?.label ?? raw?.name ?? raw?.lang ?? raw?.language ?? 'Subtitle');
    const lang =
      typeof raw?.lang === 'string'
        ? raw.lang
        : typeof raw?.language === 'string'
          ? raw.language
          : undefined;
    const srcRaw =
      (typeof raw?.src === 'string' && raw.src) ||
      (typeof raw?.url === 'string' && raw.url) ||
      (typeof raw?.file === 'string' && raw.file) ||
      '';
    if (srcRaw) {
      captions.push({
        label,
        lang,
        kind: 'src',
        url: resolveUrl(embedUrl, srcRaw),
        keySeed,
        segmentBytes,
      });
    } else if (lang && captionsBase) {
      const h2 = manifestHandshake(stamp);
      captions.push({
        label,
        lang,
        kind: 'sealed',
        url: `${captionsBase.replace(/\/+$/, '')}/${h2.requestPath}/${encodeURIComponent(lang)}`,
        nonce: h2.nonce,
      });
    }
  }
  return {
    manifest: {
      ...manifest,
      keySeed,
      obf: { ...(manifest.obf ?? {}), segmentBytes },
    },
    captions,
    embedUrl,
    stamp,
    captionsBase,
  };
}

interface ServerFlags {
  hard_sub?: boolean;
  soft_sub?: boolean;
  dub?: boolean;
  servers?: number[];
}

const TRACK_TYPES: Array<{ type: string; flag: keyof ServerFlags; label: string }> = [
  { type: 'soft_sub', flag: 'soft_sub', label: 'Soft Sub' },
  { type: 'hard_sub', flag: 'hard_sub', label: 'Hard Sub' },
  // The embed API calls a dub track simply `dub`, and the episode flags say
  // whether one exists. It is its own language, never mixed with the subs.
  { type: 'dub', flag: 'dub', label: 'Dub' },
];

function emptyHeaders(): Record<string, string> {
  return {};
}

async function buildOneSource(
  entry: TitleEntry,
  episodeId: string,
  episodeNumber: number,
  flag: ServerFlags,
  type: string,
  typeLabel: string,
  server: number,
  addStream: GotakuAddStream
): Promise<WatchSource> {
  const embedRes = await apiGetAtBase<{ data?: EmbedData }>(
    entry.base,
    `/episodes/${encodeURIComponent(episodeId)}/embed?type=${encodeURIComponent(type)}&server=${server}`,
    {
      needsK: true,
      refererPath: `/title/${entry.slug}?ep=${encodeURIComponent(String(episodeNumber))}`,
      label: `embed ${typeLabel}`,
    }
  );
  const embed = embedRes?.data;
  if (!embed?.url) throw new Error(`gotaku: no ${typeLabel} embed`);
  const embedUrl = /^https?:\/\//i.test(embed.url) ? embed.url : `${entry.base}${embed.url}`;
  const watchReferer = `${entry.base}/title/${entry.slug}?ep=${encodeURIComponent(
    String(episodeNumber)
  )}`;
  const bundle = await fetchEmbedBundle(embedUrl, watchReferer);

  const refresh = async (): Promise<GotakuStreamBundle | null> => {
    try {
      const freshEmbed = await apiGetAtBase<{ data?: EmbedData }>(
        entry.base,
        `/episodes/${encodeURIComponent(episodeId)}/embed?type=${encodeURIComponent(type)}&server=${server}`,
        {
          needsK: true,
          refererPath: `/title/${entry.slug}?ep=${encodeURIComponent(String(episodeNumber))}`,
          label: `embed refresh ${typeLabel}`,
        }
      );
      const freshUrl = freshEmbed?.data?.url;
      if (!freshUrl) return null;
      const abs = /^https?:\/\//i.test(freshUrl) ? freshUrl : `${entry.base}${freshUrl}`;
      const next = await fetchEmbedBundle(abs, watchReferer);
      return { manifest: next.manifest, captions: next.captions, embedUrl: next.embedUrl };
    } catch {
      return null;
    }
  };

  const { streamId, masterUrl, origin } = await addStream({
    manifest: bundle.manifest,
    captions: bundle.captions,
    embedUrl: bundle.embedUrl,
    watchReferer,
    refresh,
  });

  const subtitles: SubtitleTrack[] = bundle.captions.map((cap, index) => ({
    label: cap.label || cap.lang || 'Subtitle',
    lang: cap.lang,
    url: `${origin}/s/${streamId}/subs/${index}.vtt`,
    headers: emptyHeaders(),
  }));

  const intro = markerFromArray(embed.skip?.intro);
  const outro = markerFromArray(embed.skip?.outro);

  return {
    url: masterUrl,
    container: 'hls',
    // The provider's name belongs in the row: "Soft Sub" alone made a Gotaku
    // stream look like an anonymous source in the picker.
    quality: `Gotaku ${typeLabel}`,
    audio: type === 'dub' ? 'dub' : 'sub',
    headers: emptyHeaders(),
    subtitles: subtitles.length ? subtitles : undefined,
    intro,
    outro,
  };
}

async function resolveSources(
  anilistId: number,
  episode: number,
  idMal?: number | null,
  hint?: ResolveHint,
  addStream: GotakuAddStream = addGotakuStream
): Promise<WatchSource[]> {
  const audio: AudioLanguage = hint?.audio === 'dub' ? 'dub' : 'sub';
  const entry = await findTitle(anilistId, idMal, hint);
  if (!entry) throw new Error('gotaku: title not found');
  const eps = await loadEpisodes(entry);
  if (!eps.raw.length) throw new Error('gotaku: no episodes');
  const epNum = Number.isFinite(episode) ? episode : Number(episode);
  const rawEp =
    eps.raw.find((e) => Math.abs(Number(e.number ?? e.label) - epNum) < 1e-6) ||
    eps.raw.find((e) => Number(e.label) === epNum);
  if (!rawEp) throw new Error(`gotaku: episode ${episode} not found`);

  const epRes = await apiGetAtBase<{ data?: ServerFlags }>(
    entry.base,
    `/episodes/${encodeURIComponent(rawEp.id)}`,
    {
      needsK: true,
      refererPath: `/title/${entry.slug}?ep=${encodeURIComponent(String(epNum))}`,
      label: 'episode info',
    }
  );
  const flags = epRes?.data ?? {};
  const serverList =
    Array.isArray(flags.servers) && flags.servers.length
      ? flags.servers.filter((n) => Number.isFinite(Number(n))).map(Number)
      : [1];
  const server = serverList.includes(1) ? 1 : serverList[0] ?? 1;

  const enabledTracks = TRACK_TYPES.filter(
    (t) =>
      (t.type === 'dub' ? audio === 'dub' : audio === 'sub') && flags[t.flag] === true
  );
  // A language the episode simply does not offer is an answer, not a failure:
  // the registry words it as "not dubbed yet". The sub path keeps its old
  // throw, which the player already surfaces as a provider reason.
  if (!enabledTracks.length && audio === 'dub') return [];
  const jobs = enabledTracks.map(async (t) => {
    try {
      const src = await buildOneSource(
        entry,
        rawEp.id,
        epNum,
        flags,
        t.type,
        t.label,
        server,
        addStream
      );
      return { src, error: '' };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e ?? 'failed');
      return { src: null, error: `${t.label}: ${msg}` };
    }
  });
  const results = await Promise.all(jobs);
  // One row per stream URL. Soft-sub and hard-sub can resolve to the same
  // file on some episodes; two identical rows in the source picker read as a
  // duplicate bug. The first label wins.
  const seenUrls = new Set<string>();
  const sources = results
    .map((r) => r.src)
    .filter((s): s is WatchSource => {
      if (!s || seenUrls.has(s.url)) return false;
      seenUrls.add(s.url);
      return true;
    });
  if (!sources.length) {
    const detail = results
      .map((r) => r.error)
      .filter(Boolean)
      .join('; ');
    throw new Error(`gotaku: no playable sources${detail ? ` (${detail})` : ''}`);
  }
  return sources;
}

// ---------------- extension ----------------

export function createGotakuExtension(opts?: { addStream?: GotakuAddStream }): Extension {
  const addStream = opts?.addStream ?? addGotakuStream;
  return {
    id: 'gotaku',
    label: 'Gotaku',
    version: '1.0.0',
    contractVersion: 1,
    capabilities: { subtitles: true, skipMarkers: true, thumbnails: false, dub: true },

    async match(anilistId: number, idMal?: number | null, hint?: ResolveHint): Promise<ExtensionMatch> {
      try {
        const entry = await findTitle(anilistId, idMal, hint);
        return entry ? { available: true, externalId: entry.slug } : { available: false };
      } catch {
        return { available: false };
      }
    },

    async episodes(anilistId: number, idMal?: number | null, hint?: ResolveHint): Promise<EpisodeInfo[]> {
      const entry = await findTitle(anilistId, idMal, hint);
      if (!entry) throw new Error('gotaku: title not found');
      const eps = await loadEpisodes(entry);
      if (!eps.mapped.length) throw new Error('gotaku: no episodes');
      return eps.mapped;
    },

    async resolve(
      anilistId: number,
      episode: number,
      idMal?: number | null,
      hint?: ResolveHint
    ): Promise<WatchSource[]> {
      return resolveSources(anilistId, episode, idMal, hint, addStream);
    },
  };
}
