// Anikoto extension — the anikoto jQuery-template family, MIRRORED.
//
// These sites rotate domains constantly (anikoto.cz died while anikototv.se
// stayed up — the reason "no mapping" appeared). The catalog API publishes an
// `anikoto_domains` list in every response; that is the authoritative live
// mirror set, and it is now adopted instead of the compiled-in host being
// treated as the only address. A dead host is cooled down after one attempt, so
// a stale domain costs a single timeout rather than one per request.
//
// NOTE: anichi.cz / anichi.bz / anichi.moe are the same OPERATOR but a
// DIFFERENT front-end (`/anime/{slug}` + `kuanime` assets, not `/watch/` +
// `/ajax`). They must not be swapped in as mirrors; they need their own
// extension. Only the `/watch/` template belongs here.
//
// Verified contract 12 Nov (scrapper.md Source 4):
//   match   : search (keyword, no vrf) -> /watch/{slug} page `data-id`
//             -> catalog /series/{id} -> `ani_id`/`mal_id` equality.
//   episodes: catalog /series/{id} — number + title (NO stills; the app's
//             Kitsu merge supplies thumbnails — do not "fix" by dropping rows).
//   resolve : ajax/episode/list/{id}?vrf -> `data-ids` (RAW base64 attr —
//             jQuery .data() does NOT decode it; decoded = 500, verified)
//             -> ajax/server/list?servers&vrf -> provider rows (HD-1, HD-2,
//             Vidstream-1, Vidstream-2) -> ajax/server?get={link-id} (NO vrf)
//             -> megaplay.buzz url + skip_data -> existing mega decrypt chain.
//
// The provider labels are megaplay FLAVORS: for the same episode HD-1/HD-2/
// Vidstream-1/2 all land on the same megaplay embed id (only `?s=` CDN-hint
// differs) and decrypt to one identical master. They are emitted as separate
// WatchSources deliberately (user's Option A): four independent rows in the
// source sheet, each with its own refresh path — one breaking doesn't kill
// the others (the Katana/Mega redundancy lesson of 11 Nov).
//
// The nekostream mapper (animepahe/"Kiwi" etc.) is PARKED, not called here:
// its entries are download links behind a Cloudflare challenge (verified),
// not playable streams. scrapper.md Source 4 holds the correction.

import { anikotoVrf } from '../../crypto/anikoto-crypto';
import { decryptMegaEnc } from '../../crypto/mega-crypto';
import type {
  AudioLanguage,
  EpisodeInfo,
  Extension,
  ExtensionMatch,
  ResolveHint,
  WatchSource,
} from '../types';
import { fetchJson, fetchText, probeSource } from '../fetch';
import { fetchMegaSources, MEGA_REFERER, MEGA_ORIGIN, MEGA_UA } from '../mega';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * The official `/watch/`-template domains, in the operator's own order
 * (`anikoto.rest`, the brand index): `anikototv.bz` is primary, `.se` was
 * verified live, then the `.cz` / `.me` / `.net` backups. `anikototv.to` is
 * deliberately absent — it was suspended, which is what surfaced as "no
 * mapping". The catalog's `anikoto_domains` is appended (not prepended) because
 * it can lag behind a suspension; the verified list leads.
 */
const DEFAULT_SITE_BASES = [
  'https://anikototv.bz',
  'https://anikototv.se',
  'https://anikoto.cz',
  'https://anikoto.me',
  'https://anikoto.net',
];

/** Catalog API. One host — the response carries the mirror set for the sites. */
const CATALOG_BASES = ['https://anikotoapi.site'];

/** Budget for one host attempt (applies to the first and to hedged hosts). */
const MIRROR_PRIMARY_MS = 12000;
/** Backup hosts get the same slice; concurrency, not budget, bounds the total. */
const MIRROR_FALLBACK_MS = 12000;
/**
 * How long the active host gets alone before the next mirror is started too.
 *
 * Walking the list SEQUENTIALLY was the actual "it still fails" bug: a
 * stall-prone primary (12s) plus the next host equalled the entire mapping
 * deadline, so a healthy third mirror was never tried even though it answered
 * in ~2.5s. Hedging starts the next host after this delay and lets the first
 * success win, so a dead/slow domain cannot block a live one.
 */
const MIRROR_HEDGE_MS = 3000;
/** Whole failover budget, so one slow host cannot eat the caller's deadline. */
const MIRROR_TOTAL_MS = 28000;
/** A host that just failed is skipped for this long. */
const MIRROR_COOLDOWN_MS = 90 * 1000;
/**
 * Hard cap for one mapping (search → watch pages → series/id). Without it the
 * per-call budgets chain across every keyword and candidate slug, so a fully
 * degraded network can hold `match()` for minutes; on a healthy network this
 * never binds (the whole mapping is a couple of round-trips).
 */
const MAPPING_BUDGET_MS = 25000;
/**
 * The catalog is a single host. Give it only this long before the site-only
 * `data-mal` fallback runs, otherwise a dead catalog consumes the whole mapping
 * deadline and the fallback never gets a chance.
 */
const CATALOG_ATTEMPT_MS = 7000;

let siteBases: string[] = [...DEFAULT_SITE_BASES];
let activeSite: string | null = null;
const siteDownUntil = new Map<string, number>();

/** `anikoto.cz`, `https://anikoto.cz/`, `anikoto.cz/path` -> `https://anikoto.cz`. */
function normalizeBase(raw: string): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return u.host ? `${u.protocol}//${u.host}` : null;
  } catch {
    return null;
  }
}

/**
 * Add the catalog's mirror list. It is APPENDED, not prepended: the catalog can
 * lag a suspension (it still advertised the dead `anikototv.to` after the
 * operator dropped it), so a stale entry must not outrank the verified seed. A
 * genuinely new catalog domain is still tried once the seed's dead hosts have
 * cooled down.
 */
function adoptDomains(domains: unknown): void {
  if (!Array.isArray(domains)) return;
  const fresh: string[] = [];
  for (const d of domains) {
    if (typeof d !== 'string') continue;
    const base = normalizeBase(d);
    if (base && !fresh.includes(base)) fresh.push(base);
  }
  if (!fresh.length) return;
  siteBases = [...siteBases, ...fresh].filter((b, i, a) => a.indexOf(b) === i);
}

function headersFor(base: string, kind: 'ajax' | 'page'): Record<string, string> {
  if (kind === 'page') {
    return {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      Referer: `${base}/`,
    };
  }
  return {
    'User-Agent': UA,
    Accept: 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest',
    Referer: `${base}/`,
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
  };
}

/**
 * A 4xx (other than 408/429) is the RESOURCE failing on a healthy host — e.g. a
 * slug that simply is not on this mirror. It must not cool the host down, or one
 * missing show would blacklist a working domain for every other show.
 */
function isHardClientError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? '');
  const m = msg.match(/HTTP (\d{3})/);
  if (!m) return false;
  const status = Number(m[1]);
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Hedged mirror race. The active host starts immediately; if it has not settled
 * after `MIRROR_HEDGE_MS`, the next host is started too, and so on. The first
 * success wins, so a host that is merely slow no longer costs the healthy ones
 * their turn. Losers that settle after a winner are ignored (and simply cool
 * down if they actually failed). A host that just failed is skipped during its
 * cooldown; if EVERY host is cooling down the full list is tried anyway, because
 * an user retry with nothing to lose should not fail instantly.
 */
interface MirrorOpts {
  coolDownOnClientError?: boolean;
  /** Absolute epoch ms shared by every sub-call of one mapping. */
  deadline?: number;
}

async function tryMirrors<T>(
  attempt: (base: string, ms: number) => Promise<T>,
  label: string,
  opts: MirrorOpts = {}
): Promise<T> {
  const deadline = opts.deadline ?? Date.now() + MIRROR_TOTAL_MS;
  const ordered = activeSite ? [activeSite, ...siteBases] : [...siteBases];
  const unique = ordered.filter((b, i, a) => a.indexOf(b) === i);
  const fresh = unique.filter((b) => (siteDownUntil.get(b) ?? 0) <= Date.now());
  const candidates = fresh.length ? fresh : unique;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let launched = 0;
    let finished = 0;
    let lastErr: unknown = null;
    let hedge: ReturnType<typeof setTimeout> | null = null;

    const clearHedge = () => {
      if (hedge) {
        clearTimeout(hedge);
        hedge = null;
      }
    };

    const fail = () => {
      if (settled) return;
      settled = true;
      clearHedge();
      reject(
        new Error(
          `${label}: every Anikoto mirror failed` +
            (lastErr instanceof Error ? ` — ${lastErr.message}` : '')
        )
      );
    };

    /** Reject only when nothing is in flight and nothing more can start. */
    const maybeFail = () => {
      if (settled) return;
      const moreCanLaunch = launched < candidates.length && Date.now() < deadline;
      if (!moreCanLaunch && finished >= launched) fail();
    };

    const launchNext = () => {
      hedge = null;
      if (settled) return;
      if (launched >= candidates.length || Date.now() >= deadline) {
        maybeFail();
        return;
      }
      const base = candidates[launched];
      const budget = launched === 0 ? MIRROR_PRIMARY_MS : MIRROR_FALLBACK_MS;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        maybeFail();
        return;
      }
      launched += 1;
      attempt(base, Math.min(budget, remaining)).then(
        (value) => {
          if (settled) return;
          settled = true;
          clearHedge();
          activeSite = base;
          resolve(value);
        },
        (e) => {
          if (opts.coolDownOnClientError !== false || !isHardClientError(e)) {
            siteDownUntil.set(base, Date.now() + MIRROR_COOLDOWN_MS);
          }
          if (activeSite === base) activeSite = null;
          lastErr = e;
          finished += 1;
          if (!settled && launched < candidates.length && Date.now() < deadline) {
            // A definitive failure should not sit out the hedge delay.
            clearHedge();
            launchNext();
          } else {
            maybeFail();
          }
        }
      );
      // Do not wait for this one to fail before giving the next a chance.
      if (launched < candidates.length && Date.now() < deadline) {
        hedge = setTimeout(launchNext, MIRROR_HEDGE_MS);
      }
    };

    launchNext();
  });
}

function siteText(
  path: string,
  kind: 'ajax' | 'page',
  label: string,
  opts: MirrorOpts = {}
): Promise<string> {
  return tryMirrors(
    (base, ms) => fetchText(`${base}${path}`, ms, { headers: headersFor(base, kind) }, label),
    label,
    opts
  );
}

function siteJson<T>(
  path: string,
  kind: 'ajax' | 'page',
  label: string,
  opts: MirrorOpts = {}
): Promise<T> {
  return tryMirrors(async (base, ms) => {
    const text = await fetchText(`${base}${path}`, ms, { headers: headersFor(base, kind) }, label);
    return JSON.parse(text) as T;
  }, label, opts);
}

async function catalogJson<T>(path: string, label: string, deadline?: number): Promise<T> {
  let lastErr: unknown = null;
  for (const base of CATALOG_BASES) {
    const budget = deadline ? deadline - Date.now() : 15000;
    if (budget <= 0) break;
    try {
      return await fetchJson<T>(
        `${base}${path}`,
        Math.min(15000, budget),
        { headers: { 'User-Agent': UA, Accept: 'application/json' } },
        label
      );
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${label} failed`);
}

const STREAM_HEADERS: Record<string, string> = {
  Referer: MEGA_REFERER,
  Origin: MEGA_ORIGIN,
  'User-Agent': MEGA_UA,
};

interface AnikotoEpisode {
  id: number;
  title: string;
  jp_title?: string;
  number: number;
  episode_embed_id?: string;
  embed_url?: { sub?: string; dub?: string };
}

interface AnikotoSeries {
  anime: {
    id: number;
    title: string;
    slug: string;
    poster?: string;
    description?: string;
    mal_id?: string;
    ani_id?: string;
    episodes?: number;
  };
  episodes: AnikotoEpisode[];
}

// ---- caches (same discipline as mega: pages long, streams short) ----

const showIdCache = new Map<number, { showId: number; at: number }>();
const slugShowCache = new Map<string, { showId: number; at: number }>();
const seriesCache = new Map<number, { series: AnikotoSeries; at: number }>();
const epListCache = new Map<number, { rows: EpisodeRow[]; at: number }>();
const serverListCache = new Map<string, { html: string; at: number }>();
const serverUrlCache = new Map<string, { url: string; at: number }>();

const SHOW_TTL = 24 * 3600 * 1000;
const SERIES_TTL = 24 * 3600 * 1000;
const EP_LIST_TTL = 60 * 60 * 1000;
const SERVER_LIST_TTL = 10 * 60 * 1000;
const SERVER_URL_TTL = 10 * 60 * 1000;

// ---- mapping: anilist id -> anikoto show id ----

async function fetchSeries(showId: number, deadline?: number): Promise<AnikotoSeries> {
  const hit = seriesCache.get(showId);
  if (hit && Date.now() - hit.at < SERIES_TTL) return hit.series;
  const j = await catalogJson<{
    ok: boolean;
    data: AnikotoSeries;
    /** The family's current `/watch/` domains — authoritative, not a guess. */
    anikoto_domains?: unknown;
  }>(`/series/${showId}`, 'Anikoto catalog', deadline);
  if (!j?.ok || !j?.data?.anime) throw new Error('Anikoto catalog: bad shape');
  adoptDomains(j.anikoto_domains);
  seriesCache.set(showId, { at: Date.now(), series: j.data });
  return j.data;
}

/**
 * Series metadata, with a site-only fallback.
 *
 * The catalog is a SINGLE host while the site has mirrors, so a catalog outage
 * used to surface as "no mapping" even when every mirror was healthy. The
 * episode list already carries `data-mal` on each row, so a candidate can be
 * verified against the MAL id without the catalog; titles are lost on that path,
 * which is why it is the fallback and not the primary read.
 */
async function seriesFor(
  showId: number,
  idMal?: number | null,
  deadline?: number
): Promise<AnikotoSeries> {
  // Give the catalog only a bounded slice of the mapping budget, keeping a
  // reserve for the site-only fallback. A dead catalog (it is one host) would
  // otherwise burn the whole deadline and the fallback would never run.
  const now = Date.now();
  const remaining = deadline ? deadline - now : Number.POSITIVE_INFINITY;
  const catalogSlice = Math.min(CATALOG_ATTEMPT_MS, Math.max(0, remaining - 3000));
  if (catalogSlice > 0) {
    try {
      return await fetchSeries(showId, now + catalogSlice);
    } catch {
      /* fall through to the site-only mapping */
    }
  }
  const rows = await fetchEpisodeRows(showId, deadline);
  const mal = rows[0]?.mal;
  if (!mal && idMal == null) throw new Error('Anikoto: catalog unreachable');
  return {
    anime: { id: showId, title: '', slug: '', mal_id: mal || (idMal != null ? String(idMal) : undefined) },
    episodes: rows.map((r) => ({ id: 0, title: '', number: r.num })),
  };
}

function slugFromHref(href: string): string | null {
  const m = href.match(/\/watch\/([a-z0-9-]+)/i);
  return m ? m[1] : null;
}

async function showIdFromSlug(slug: string, deadline?: number): Promise<number | null> {
  const hit = slugShowCache.get(slug);
  if (hit && Date.now() - hit.at < SHOW_TTL) return hit.showId;
  let html: string;
  try {
    // A 404 for THIS slug is not a broken mirror — return null so the caller
    // tries the next candidate instead of cooling the host down.
    html = await siteText(`/watch/${slug}`, 'page', 'Anikoto watch page', {
      coolDownOnClientError: false,
      deadline,
    });
  } catch (e) {
    if (isHardClientError(e)) return null;
    throw e;
  }
  const m = html.match(/data-id="(\d+)"/);
  if (!m) return null;
  const showId = Number(m[1]);
  slugShowCache.set(slug, { at: Date.now(), showId });
  return showId;
}

/**
 * anilist id -> anikoto show id. Search keywords come from the caller's
 * ResolveHint (additive contract) — the catalog has no ani/mal-keyed lookup
 * route (verified 404s), so keyword search + catalog-id equality is the only
 * mapping. Candidate slugs are verified against the catalog ids (or, when the
 * catalog is down, the site's own `data-mal`), never the search order alone:
 * season variants share title text.
 */
async function ensureShowId(
  anilistId: number,
  idMal: number | null | undefined,
  hint?: ResolveHint
): Promise<{ showId: number; series: AnikotoSeries }> {
  const deadline = Date.now() + MAPPING_BUDGET_MS;
  const hit = showIdCache.get(anilistId);
  if (hit && Date.now() - hit.at < SHOW_TTL) {
    return { showId: hit.showId, series: await seriesFor(hit.showId, idMal, deadline) };
  }

  const titles = (hint?.titles ?? [])
    .map((t) => (t || '').trim())
    .filter((t) => t.length >= 3)
    .filter((t, i, a) => a.indexOf(t) === i)
    .slice(0, 3);

  // Distinguishes "the search never ran" (mirrors unreachable) from "the search
  // ran and nothing matched" (a real no-mapping), so the two are not conflated
  // in the error the user sees again.
  let searchWorked = false;

  for (const kw of titles) {
    if (Date.now() >= deadline) break;
    let slugs: string[] = [];
    try {
      const j = await siteJson<{ status: number; result?: { html?: string } }>(
        `/ajax/anime/search?keyword=${encodeURIComponent(kw)}`,
        'ajax',
        'Anikoto search',
        { deadline }
      );
      searchWorked = true;
      const html = j?.result?.html ?? '';
      const hrefs = html.match(/href="[^"]*\/watch\/[a-z0-9-]+/gi) ?? [];
      slugs = hrefs
        .map(slugFromHref)
        .filter((s): s is string => !!s)
        .filter((s, i, a) => a.indexOf(s) === i)
        .slice(0, 4);
    } catch {
      continue;
    }
    for (const slug of slugs) {
      if (Date.now() >= deadline) break;
      try {
        const showId = await showIdFromSlug(slug, deadline);
        if (!showId) continue;
        const series = await seriesFor(showId, idMal, deadline);
        const ani = String(series.anime.ani_id ?? '');
        const mal = String(series.anime.mal_id ?? '');
        if ((ani && ani === String(anilistId)) || (idMal != null && mal === String(idMal))) {
          showIdCache.set(anilistId, { at: Date.now(), showId });
          return { showId, series };
        }
      } catch {
        /* next candidate */
      }
    }
  }
  if (!searchWorked) throw new Error('Anikoto: all mirrors unreachable — try again');
  throw new Error('Anikoto: no mapping for this title');
}

// ---- site ajax chain ----

interface EpisodeRow {
  num: number;
  ids: string; // RAW data-ids attribute (base64, NOT decoded)
  slug: string;
  mal: string;
  sub: boolean;
  dub: boolean;
}

async function fetchEpisodeRows(showId: number, deadline?: number): Promise<EpisodeRow[]> {
  const hit = epListCache.get(showId);
  if (hit && Date.now() - hit.at < EP_LIST_TTL) return hit.rows;
  const j = await siteJson<{ status: number; result?: string }>(
    `/ajax/episode/list/${showId}?vrf=${encodeURIComponent(anikotoVrf(String(showId)))}`,
    'ajax',
    'Anikoto episode list',
    { deadline }
  );
  if (j?.status !== 200 || !j?.result) throw new Error(`Anikoto episode list HTTP ${j?.status}`);
  const html = j.result;
  const rows: EpisodeRow[] = [];
  const anchors = html.match(/<a [^>]*data-ids="[^"]*"[^>]*>/g) ?? [];
  for (const a of anchors) {
    const get = (n: string) => (a.match(new RegExp(`data-${n}="([^"]*)"`)) || [])[1] ?? '';
    const num = Number(get('num'));
    if (!Number.isFinite(num) || num <= 0) continue;
    rows.push({
      num,
      ids: get('ids'),
      slug: get('slug'),
      mal: get('mal'),
      sub: get('sub') === '1',
      dub: get('dub') === '1',
    });
  }
  if (!rows.length) throw new Error('Anikoto episode list: no rows');
  epListCache.set(showId, { at: Date.now(), rows });
  return rows;
}

/**
 * Provider rows for one episode, in ONE language.
 *
 * The server list is two buckets, `data-type="sub"` and `data-type="dub"`.
 * This used to read the sub bucket only and park dub "with the rest of the
 * language work"; now the caller says which language it is resolving, and the
 * bucket is chosen rather than assumed. Labels are the site's own: HD-1,
 * HD-2, Vidstream-1… Deduped by label — the same `<li>` is served once per
 * rendering pass.
 */
async function fetchProviderRows(
  showId: number,
  ep: number,
  ids: string,
  audio: AudioLanguage = 'sub'
): Promise<Array<{ label: string; linkId: string }>> {
  const key = `${showId}:${ep}`;
  const hit = serverListCache.get(key);
  let html: string;
  if (hit && Date.now() - hit.at < SERVER_LIST_TTL) {
    html = hit.html;
  } else {
    const j = await siteJson<{ status: number; result?: string }>(
      `/ajax/server/list?servers=${encodeURIComponent(ids)}&vrf=${encodeURIComponent(anikotoVrf(ids))}`,
      'ajax',
      'Anikoto server list'
    );
    if (j?.status !== 200 || !j?.result) throw new Error(`Anikoto server list HTTP ${j?.status}`);
    html = j.result;
    serverListCache.set(key, { at: Date.now(), html });
  }

  // One bucket, never a mix. A missing dub bucket is an empty answer; a
  // missing sub bucket keeps the old permissive rule (some renders carry no
  // `data-type` at all, and the whole body was the sub list then).
  const marker = `data-type="${audio}"`;
  const at = html.indexOf(marker);
  const part =
    at < 0
      ? audio === 'sub'
        ? html.split('data-type="dub"')[0]
        : ''
      : (() => {
          const next = html.indexOf('data-type="', at + marker.length);
          return next < 0 ? html.slice(at) : html.slice(at, next);
        })();
  const items = part.match(/<li [^>]*data-link-id="[^"]*"[^>]*>[^<]*</g) ?? [];
  const seen = new Set<string>();
  const out: Array<{ label: string; linkId: string }> = [];
  for (const raw of items) {
    const linkId = (raw.match(/data-link-id="([^"]*)"/) || [])[1];
    const label = ((raw.match(/>([^<]*)</) || [])[1] ?? '').trim();
    if (!linkId || !label || seen.has(label)) continue;
    seen.add(label);
    out.push({ label, linkId });
  }
  return out;
}

async function fetchServerUrl(linkId: string): Promise<string> {
  const hit = serverUrlCache.get(linkId);
  if (hit && Date.now() - hit.at < SERVER_URL_TTL) return hit.url;
  const j = await siteJson<{ status: number; result?: { url?: string } }>(
    `/ajax/server?get=${encodeURIComponent(linkId)}`,
    'ajax',
    'Anikoto server url'
  );
  const url = j?.result?.url;
  if (j?.status !== 200 || !url) throw new Error(`Anikoto server url HTTP ${j?.status}`);
  serverUrlCache.set(linkId, { at: Date.now(), url });
  return url;
}

// ---- extension ----

export function createAnikotoExtension(): Extension {
  async function resolveProviders(
    anilistId: number,
    ep: number,
    idMal: number | null | undefined,
    hint?: ResolveHint
  ): Promise<WatchSource[]> {
    const audio: AudioLanguage = hint?.audio === 'dub' ? 'dub' : 'sub';
    const { showId } = await ensureShowId(anilistId, idMal, hint);
    const rows = await fetchEpisodeRows(showId);
    const row = rows.find((r) => r.num === Math.max(1, Math.floor(ep)));
    if (!row) throw new Error('Anikoto: episode not in list');
    // An episode without the requested language is an ANSWER for dub (the
    // registry words it as "not dubbed yet") and the old error for sub.
    if (audio === 'dub' ? !row.dub : !row.sub) {
      if (audio === 'dub') return [];
      throw new Error('Anikoto: no sub for this episode');
    }

    const providers = await fetchProviderRows(showId, row.num, row.ids, audio);
    if (!providers.length) {
      if (audio === 'dub') return [];
      throw new Error('Anikoto: no provider rows');
    }

    // fan out, label kept — four independent rows (Option A), each probed.
    const settled = await Promise.allSettled(
      providers.map(async (p) => {
        const embedUrl = await fetchServerUrl(p.linkId);
        const src = await fetchMegaSources(embedUrl);
        const probe = await probeSource(src.file, 'hls', STREAM_HEADERS);
        if (!probe.alive) throw new Error('stream dead');
        const src2: WatchSource = {
          url: src.file,
          container: 'hls',
          quality: `Anikoto ${p.label}`,
          audio,
          headers: STREAM_HEADERS,
          subtitles: src.tracks
            .filter((t) => !!t?.file)
            .map((t) => ({
              label: t.label || 'Subtitle',
              url: t.file,
              headers: { Referer: MEGA_REFERER },
            })),
          intro: src.intro,
          outro: src.outro,
        };
        return src2;
      })
    );
    const out = settled
      .filter((s): s is PromiseFulfilledResult<WatchSource> => s.status === 'fulfilled')
      .map((s) => s.value);
    if (!out.length) throw new Error('Anikoto: every provider dead');
    return out;
  }

  return {
    id: 'anikoto',
    label: 'Anikoto',
    version: '1.0.0',
    contractVersion: 1,
    capabilities: { subtitles: true, skipMarkers: true, thumbnails: false, dub: true },

    async match(anilistId, idMal, hint): Promise<ExtensionMatch> {
      try {
        await ensureShowId(anilistId, idMal, hint);
        return { available: true };
      } catch {
        return { available: false };
      }
    },

    async episodes(anilistId, idMal, hint): Promise<EpisodeInfo[]> {
      const { series } = await ensureShowId(anilistId, idMal, hint);
      const seen = new Set<number>();
      const out: EpisodeInfo[] = [];
      for (const e of series.episodes ?? []) {
        const num = Math.floor(Number(e.number));
        if (!Number.isFinite(num) || num <= 0 || seen.has(num)) continue;
        seen.add(num);
        out.push({ number: num, title: e.title || e.jp_title || undefined, poster: null, synopsis: null });
      }
      return out;
    },

    async resolve(anilistId, ep, idMal, hint): Promise<WatchSource[]> {
      return resolveProviders(anilistId, ep, idMal, hint);
    },
  };
}
