// ani.pm extension — the player behind ume.to (called DIRECTLY; ume.to itself
// is not involved).
//
// Verified live 9 Dec (mds/anipm-handoff.md, re-probed 10 Dec):
//   nonce   : GET /embed/ani/{anilistId} -> `#anipm-embed-config` JSON blob.
//             Use `.nonce`. Per page load, ~5 min; a 401 says it expired.
//   episodes: GET /api/partner/v1/player-meta?n={nonce}&id={anilistId}&adult=1
//             -> episodes[] (+ poster / synopsis / format for match()).
//   session : GET /api/partner/v1/session?n={nonce}&id={anilistId}&ep={ep}
//             &lang=sub&hardsub=0&adult=1
//             -> `token` + `skip.op` / `skip.ed` (intro/outro seconds).
//   stream  : GET {playerOrigin}/api/embed/session?t={token}
//             -> `source` = HLS master, `subtitles[]` = VTT.
//
// Traps paid for already (do not re-learn):
//   - the master URL has NO `.m3u8`, so `container` is ASSERTED 'hls'
//     (same trap as Bingr/Katana; `playableContainer()` returns null).
//   - a nonce is not a partner key: it goes in `?n=`, never `?key=`.
//   - `ep=`, never `episode=`; `adult=1` is always sent.
//   - URLs are signed and expire (~30 min), so every source carries refresh().
//   - no Referer is required; a plain browser UA is enough.
//   - the subtitle `url` answers WEBVTT; `assUrl` is not used (our player reads
//     VTT/SRT).
//
// Query strings are hand-rolled on purpose: Hermes ships a partial
// URLSearchParams, and the registry already avoids `new URL` for the same
// reason.

import type {
  AudioLanguage,
  EpisodeInfo,
  Extension,
  ExtensionMatch,
  ResolveHint,
  WatchSource,
} from '../types';
import { fetchJson, fetchText, probeSource } from '../fetch';

const ANIPM_ORIGIN = 'https://ani.pm';
const DEFAULT_PLAYER_ORIGIN = 'https://embed.settlar.io';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Bare fetch is verified; only a browser UA is needed (no Referer). */
const PAGE_HEADERS: Record<string, string> = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const STREAM_HEADERS: Record<string, string> = {
  'User-Agent': UA,
};

// ---- shape of the four responses ----

interface AnipmConfig {
  nonce?: string;
  playerOrigin?: string;
  title?: {
    anilistId?: number;
    malId?: number | null;
  };
}

interface AnipmEpisode {
  number?: number;
  title?: string | null;
  thumbnail?: string | null;
  runtimeSeconds?: number | null;
}

interface AnipmMeta {
  anilistId?: number;
  malId?: number;
  episodes?: AnipmEpisode[];
}

interface SkipMarker {
  start?: number;
  end?: number;
}

interface AnipmSession {
  token?: string;
  skip?: {
    op?: SkipMarker | null;
    ed?: SkipMarker | null;
  } | null;
}

interface AnipmSubtitle {
  url?: string;
  label?: string;
  srclang?: string;
}

interface AnipmStream {
  source?: string;
  kind?: string;
  subtitles?: AnipmSubtitle[];
}

// ---- caches ----

interface CachedConfig {
  nonce: string;
  playerOrigin: string;
  at: number;
}

const configCache = new Map<number, CachedConfig>();
const CONFIG_TTL = 5 * 60 * 1000; // the nonce is per page load, not a long token

const metaCache = new Map<number, { meta: AnipmMeta; at: number }>();
const META_TTL = 5 * 60 * 1000;

// ---- helpers ----

/** Hand-rolled query string (see the Hermes note above). */
function qs(params: Array<[string, string | number]>): string {
  return params
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
}

function clampEp(ep: number): number {
  return Math.max(1, Math.floor(Number.isFinite(ep) ? ep : 1));
}

function marker(m: SkipMarker | null | undefined): { start: number; end: number } | null {
  if (!m) return null;
  const start = Number(m.start);
  const end = Number(m.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

/** The embed page carries the per-load nonce in one JSON blob. */
async function fetchConfig(anilistId: number): Promise<CachedConfig> {
  const hit = configCache.get(anilistId);
  if (hit && Date.now() - hit.at < CONFIG_TTL) return hit;

  const html = await fetchText(
    `${ANIPM_ORIGIN}/embed/ani/${anilistId}`,
    15000,
    { headers: PAGE_HEADERS },
    'ani.pm embed page'
  );
  const m = html.match(
    /<script type="application\/json" id="anipm-embed-config">([\s\S]*?)<\/script>/
  );
  if (!m) throw new Error('ani.pm: no embed config');
  let cfg: AnipmConfig;
  try {
    cfg = JSON.parse(m[1]) as AnipmConfig;
  } catch {
    throw new Error('ani.pm: bad embed config');
  }
  if (!cfg?.nonce) throw new Error('ani.pm: no nonce');
  const fresh: CachedConfig = {
    nonce: cfg.nonce,
    playerOrigin: (cfg.playerOrigin || DEFAULT_PLAYER_ORIGIN).replace(/\/+$/, ''),
    at: Date.now(),
  };
  configCache.set(anilistId, fresh);
  return fresh;
}

/**
 * Run a nonce-scoped request, and re-mint ONCE if the upstream says the nonce
 * expired. The partner API answers `401 {"error":"nonce-expired"}`; a signed
 * stream token can answer 401 too, and re-running the session fixes that as
 * well — which is why the retry wraps both steps.
 */
async function withNonce<T>(
  anilistId: number,
  run: (cfg: CachedConfig) => Promise<T>
): Promise<T> {
  const cfg = await fetchConfig(anilistId);
  try {
    return await run(cfg);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e ?? '');
    if (!/401|nonce|expired/i.test(msg)) throw e;
    configCache.delete(anilistId);
    return run(await fetchConfig(anilistId));
  }
}

async function fetchMeta(anilistId: number): Promise<AnipmMeta> {
  const hit = metaCache.get(anilistId);
  if (hit && Date.now() - hit.at < META_TTL) return hit.meta;

  const meta = await withNonce(anilistId, (cfg) =>
    fetchJson<AnipmMeta>(
      `${ANIPM_ORIGIN}/api/partner/v1/player-meta?` +
        qs([
          ['n', cfg.nonce],
          ['id', anilistId],
          ['adult', 1],
        ]),
      15000,
      { headers: PAGE_HEADERS },
      'ani.pm player-meta'
    )
  );

  const episodes = Array.isArray(meta?.episodes) ? meta.episodes : [];
  // Never cache an empty result: an empty list is a failure, not an answer.
  if (episodes.length) metaCache.set(anilistId, { meta, at: Date.now() });
  return meta;
}

function mapEpisodes(meta: AnipmMeta): EpisodeInfo[] {
  const seen = new Set<number>();
  const out: EpisodeInfo[] = [];
  for (const e of meta?.episodes ?? []) {
    const num = Math.floor(Number(e?.number));
    if (!Number.isFinite(num) || num <= 0 || seen.has(num)) continue;
    seen.add(num);
    out.push({
      number: num,
      title: typeof e.title === 'string' && e.title.trim() ? e.title : undefined,
      poster: typeof e.thumbnail === 'string' && e.thumbnail ? e.thumbnail : null,
      duration:
        typeof e.runtimeSeconds === 'number' && e.runtimeSeconds > 0
          ? e.runtimeSeconds
          : null,
    });
  }
  return out;
}

async function buildSource(
  anilistId: number,
  ep: number,
  audio: AudioLanguage = 'sub'
): Promise<WatchSource> {
  const e = clampEp(ep);
  return withNonce(anilistId, async (cfg) => {
    const session = await fetchJson<AnipmSession>(
      `${ANIPM_ORIGIN}/api/partner/v1/session?` +
        qs([
          ['n', cfg.nonce],
          ['id', anilistId],
          ['ep', e],
          // The partner API takes the language here; sub stays the default.
          ['lang', audio],
          ['hardsub', 0],
          ['adult', 1],
        ]),
      15000,
      { headers: PAGE_HEADERS },
      'ani.pm session'
    );
    if (!session?.token) throw new Error('ani.pm: no session token');

    const stream = await fetchJson<AnipmStream>(
      `${cfg.playerOrigin}/api/embed/session?` + qs([['t', session.token]]),
      15000,
      { headers: STREAM_HEADERS },
      'ani.pm stream'
    );
    const url = stream?.source;
    if (!url) throw new Error('ani.pm: no stream url');

    // The master URL has no extension; assert 'hls' (never derive).
    const probe = await probeSource(url, 'hls', STREAM_HEADERS);
    if (!probe.alive) throw new Error('ani.pm stream dead');

    return {
      url,
      container: 'hls',
      quality: 'ani.pm',
      audio,
      headers: STREAM_HEADERS,
      subtitles: (stream.subtitles ?? [])
        .filter((t) => !!t?.url)
        .map((t) => ({
          label: t.label || t.srclang || 'Subtitle',
          lang: t.srclang,
          url: t.url as string,
          headers: STREAM_HEADERS,
        })),
      intro: marker(session.skip?.op),
      outro: marker(session.skip?.ed),
      // Everything is signed and expires (~30 min): one in-place refresh
      // before the player hops, matching the Katana/Zoko lesson.
      refresh: async () => {
        try {
          return await buildSource(anilistId, e, audio);
        } catch {
          return null;
        }
      },
    };
  });
}

// ---- extension ----

export function createAnipmExtension(): Extension {
  return {
    id: 'anipm',
    label: 'ani.pm',
    version: '1.0.0',
    contractVersion: 1,
    // `dub` is catalog metadata (player-meta reports per-episode dub/sub), and
    // the resolve contract now carries the language: the session is asked for
    // `lang=sub` by default or `lang=dub` when the viewer chose it.
    capabilities: { subtitles: true, skipMarkers: true, thumbnails: false, dub: true },

    async match(anilistId: number): Promise<ExtensionMatch> {
      try {
        const meta = await fetchMeta(anilistId);
        return { available: (meta?.episodes?.length ?? 0) > 0 };
      } catch {
        return { available: false };
      }
    },

    async episodes(anilistId: number): Promise<EpisodeInfo[]> {
      const meta = await fetchMeta(anilistId);
      const list = mapEpisodes(meta);
      // Project rule: an empty episode list is a failure, never an answer.
      if (!list.length) throw new Error('ani.pm: no episodes');
      return list;
    },

    async resolve(
      anilistId: number,
      ep: number,
      _idMal?: number | null,
      hint?: ResolveHint
    ): Promise<WatchSource[]> {
      return [await buildSource(anilistId, ep, hint?.audio === 'dub' ? 'dub' : 'sub')];
    },
  };
}
