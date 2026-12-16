// Manifest -> Extension interpreter (Phase 3, simple sources).
//
// Supports single-fetch episode lists, HTML episode lists and `steps` chains
// (see `./steps`). A flow that needs compiled code — signing, encryption, a
// bespoke API — still lives in the toolbox as a `transform`; a manifest needing
// an unknown transform is skipped at load time rather than crashing.

import type { EpisodeInfo, Extension, ExtensionMatch, SubtitleTrack, WatchSource } from '../types';
import { fetchJson, fetchText, fetchTimed } from '../fetch';
import { getTool, hasTool, renderTemplate } from '../tools';
import { validateManifest } from './schema';
import { base64ToText, htmlEpisodes, runSteps, type ManifestHtml, type ManifestStep } from './steps';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface MfHeaders { [k: string]: string }

interface MfEpisode {
  url?: string;
  transform?: string;
  headers?: MfHeaders;
  method?: 'GET';
  /** Multi-request chain; its last body is the page the map/html reads. */
  steps?: ManifestStep[];
  /** Page rows read with regex instead of JSON. */
  html?: ManifestHtml;
  // paging
  paging?: { param: string; start?: number; stopWhen?: string; cap?: number };
  map?: {
    number: string;
    title?: string;
    poster?: string | { path: string; transform?: string };
    synopsis?: string;
    duration?: string;
  };
  dedupeBy?: 'number';
  emptyIsFailure?: boolean;
}

interface MfResolve {
  url?: string;
  transform?: string;
  headers?: MfHeaders;
  /** Multi-request chain; `stream` reads its last body. */
  steps?: ManifestStep[];
  stream?: { jsonPath?: string; regex?: string; /** The value is base64 of the
   *  real URL (HiAnime's `data-hash`) — decode it before use. */ decode?: 'base64' };
  /** The `stream` value is an EMBED page, not a file: expand it with this tool
   *  (e.g. "mega-embed") into url + subtitles + skip markers. */
  embed?: string;
  container?: 'hls' | 'mp4' | 'auto';
  quality?: string;
  subtitles?: { path: string; url: string; label?: string; lang?: string; headers?: MfHeaders };
  intro?: string;
  outro?: string;
  signed?: boolean;
  /** This manifest honours `{audio}` in its steps, so rows it mints may be
   *  tagged with the requested language. Without this flag an embedded result
   *  stays sub — a manifest that ignores `{audio}` must never play sub audio
   *  under the dub tab. */
  audioFromRequest?: boolean;
}

interface MfManifest {
  contractVersion: number;
  id: string;
  label: string;
  version: string;
  capabilities?: Record<string, boolean>;
  match?: { probe?: 'episodes' | 'url'; url?: string; headers?: MfHeaders; minItems?: number; transform?: string };
  episodes?: MfEpisode;
  resolve?: MfResolve;
}

function renderHeaders(h: MfHeaders | undefined, vars: Record<string, string | number>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  for (const [k, v] of Object.entries(h)) out[k] = renderTemplate(v, vars);
  return out;
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The variables every manifest can use.
 *
 * `{title}` and `{titleRaw}` come from the resolve hint, which is what makes a
 * search step possible: `https://site/search?q={title}`. `{title}` is encoded
 * because it is meant for a URL; `{titleRaw}` is the plain string, for a body
 * or a header.
 */
function baseVars(
  anilistId: number,
  idMal?: number | null,
  hint?: any
): Record<string, string | number> {
  const titles: string[] = Array.isArray(hint?.titles)
    ? hint.titles.filter((t: unknown) => typeof t === 'string' && t.trim())
    : [];
  const title = titles[0] ?? '';
  const audio = hint?.audio === 'dub' ? 'dub' : 'sub';
  return {
    ua: UA,
    anilistId,
    idMal: idMal ?? anilistId,
    title: encodeURIComponent(title),
    titleRaw: title,
    // Every known name, unit-separator joined. A search result is picked by the
    // best of these, not by the first: an anime whose only match is its English
    // name would otherwise lose to a mini-anime with the romaji.
    titleList: titles.join('\u0001'),
    // The requested language, for manifests that build separate sub/dub URLs.
    audio,
  };
}

function pathOrTransform(raw: any, spec: string | { path: string; transform?: string } | undefined, vars: any): any {
  if (!spec) return undefined;
  if (typeof spec === 'string') {
    // support "regex:/pattern/" prefix
    if (spec.startsWith('regex:')) {
      const pat = spec.slice(6);
      const m = new RegExp(pat).exec(String(raw ?? ''));
      return m ? (m[1] ?? m[0]) : undefined;
    }
    // jsonpath-ish via tools
    const tool = getTool('json-path');
    return tool ? tool(raw, spec) : undefined;
  }
  const tool = getTool('json-path');
  let val = spec.path.startsWith('regex:') ? null : (tool ? tool(raw, spec.path) : undefined);
  if (spec.path.startsWith('regex:')) {
    const m = new RegExp(spec.path.slice(6)).exec(String(raw ?? ''));
    val = m ? (m[1] ?? m[0]) : undefined;
  }
  if (spec.transform === 'tmdb-w500' && typeof val === 'string') {
    val = val.replace('/t/p/original/', '/t/p/w500/');
  }
  return val;
}

function stopPaging(obj: any, stopWhen: string | undefined, items: any[]): boolean {
  if (!stopWhen) return items.length === 0;
  if (stopWhen === 'has_next_page==false') return obj?.has_next_page !== true;
  if (stopWhen.endsWith('==0') || stopWhen.includes('.length==0')) {
    const key = stopWhen.split('.')[0];
    const arr = obj?.[key];
    return !Array.isArray(arr) || arr.length === 0;
  }
  return items.length === 0;
}

export function manifestToExtension(mf: MfManifest, _repoUrl: string): Extension {
  const id = mf.id;
  const vars0 = { ua: UA };

  async function fetchEpisodes(anilistId: number, idMal?: number | null, hint?: any): Promise<EpisodeInfo[]> {
    const ep = mf.episodes;
    if (!ep) return [];
    // Transform-based episodes (multi-step / search-based backends).
    if (ep.transform) {
      const tool = getTool(ep.transform);
      if (!tool) throw new Error(`${id}: unknown transform ${ep.transform}`);
      const data = await tool(anilistId, idMal ?? null, hint);
      if (!Array.isArray(data)) throw new Error(`${id}: episodes transform returned no array`);
      return data as EpisodeInfo[];
    }
    if (!ep.url && !ep.steps?.length) return [];
    const out: EpisodeInfo[] = [];
    const seen = new Set<number>();
    const start = ep.paging?.start ?? 0;
    const cap = ep.paging?.cap ?? 30;
    const param = ep.paging?.param ?? 'chunk';
    const stopWhen = ep.paging?.stopWhen;
    const pageVars = baseVars(anilistId, idMal, hint);

    const push = (
      num: number,
      title: string,
      poster: string | null,
      synopsis: string | null,
      duration: number | null
    ) => {
      if (!Number.isFinite(num) || num <= 0) return;
      if (ep.dedupeBy === 'number' && seen.has(num)) return;
      seen.add(num);
      out.push({ number: num, title, poster, synopsis, duration });
    };

    for (let i = start; i < start + cap; i++) {
      const vars = { ...pageVars, [param]: i, chunk: i, page: i };
      let text = '';
      let data: any = null;
      try {
        if (ep.steps?.length) {
          const stepped = await runSteps(ep.steps, vars, `${id} episodes`);
          text = stepped.text;
          data = stepped.json;
        } else {
          const url = renderTemplate(ep.url!, vars);
          const headers = renderHeaders(ep.headers, vars);
          text = await fetchText(url, 20000, { headers }, `${id} episodes`);
          data = parseJson(text);
        }
      } catch {
        break;
      }

      // HTML page: no JSON at all, the rows are read with regex.
      if (ep.html) {
        const rows = htmlEpisodes(text, ep.html);
        for (const row of rows) push(row.number, row.title, null, null, null);
        if (!rows.length) break;
        continue;
      }

      const itemsRaw = Array.isArray(data?.episodes) ? data.episodes
        : Array.isArray(data) ? data : (data?.items ?? data?.results ?? []);
      const items = Array.isArray(itemsRaw) ? itemsRaw : [];
      const map = ep.map ?? { number: 'number' };
      for (const it of items) {
        const num = Number(pathOrTransform(it, map.number, it));
        const posterSpec = map.poster;
        const poster = posterSpec ? pathOrTransform(it, posterSpec, it) : undefined;
        push(
          num,
          map.title ? String(pathOrTransform(it, map.title, it) ?? `Episode ${num}`) : `Episode ${num}`,
          typeof poster === 'string' ? poster : null,
          map.synopsis ? (pathOrTransform(it, map.synopsis, it) ?? null) : null,
          map.duration ? (Number(pathOrTransform(it, map.duration, it)) || null) : null
        );
      }
      if (stopPaging(data, stopWhen, items)) break;
      if (items.length === 0) break;
    }
    if (ep.emptyIsFailure !== false && out.length === 0) {
      throw new Error(`${id}: returned no episodes`);
    }
    return out.sort((a, b) => a.number - b.number);
  }

  async function resolveOne(anilistId: number, ep: number, idMal?: number | null, hint?: any): Promise<WatchSource[]> {
    const r = mf.resolve;
    if (!r) return [];
    const vars: Record<string, string | number> = {
      ...vars0,
      ...baseVars(anilistId, idMal, hint),
      ep,
      episode: ep,
    };

    // Transform-based resolve (multi-step flows live in the toolbox).
    // A transform may return a SINGLE descriptor OR an ARRAY of descriptors
    // (filmu's ranked mirrors, anikoto's megaplay flavors). All are probed;
    // the survivors are returned as independent sources.
    if (r.transform) {
      const tool = getTool(r.transform);
      if (!tool) throw new Error(`${id}: unknown transform ${r.transform}`);
      const raw: any = await tool(anilistId, ep, idMal ?? null, hint);
      const specs: any[] = Array.isArray(raw) ? raw
        : (raw && Array.isArray(raw.sources)) ? raw.sources
        : (raw && raw.url) ? [raw] : [];
      if (!specs.length) {
        // Empty dub is an answer (not dubbed), not a failure.
        if (vars.audio === 'dub') return [];
        throw new Error(`${id}: transform returned no sources`);
      }
      const { probeSource } = await import('../fetch');
      const out: WatchSource[] = [];
      for (const data of specs) {
        if (!data || !data.url) continue;
        const src: WatchSource = {
          url: data.url,
          container: data.container ?? 'hls',
          quality: data.quality ?? id,
          // The tool tags what it minted; an untagged row is sub, exactly as
          // the contract has always meant. Never infer dub from the request:
          // a manifest that ignores `{audio}` would then play sub audio under
          // the dub tab.
          audio: data.audio === 'dub' ? 'dub' : 'sub',
          headers: data.headers,
          subtitles: data.subtitles,
          intro: data.intro ?? null,
          outro: data.outro ?? null,
        };
        if (r.signed) {
          src.refresh = async () => {
            try {
              const fresh = await resolveOne(anilistId, ep, idMal, hint);
              return fresh.find((s) => s.quality === src.quality) ?? fresh[0] ?? null;
            } catch {
              return null;
            }
          };
        }
        try {
          const probe = await probeSource(src.url, src.container, src.headers ?? {});
          if (probe.alive) out.push(src);
        } catch { /* dead */ }
      }
      if (!out.length) throw new Error(`${id}: all streams dead`);
      return out;
    }

    if (!r.url && !r.steps?.length) {
      throw new Error(`${id}: resolve needs url, steps or transform`);
    }
    let text: string;
    if (r.steps?.length) {
      // The chain's last body is the one `stream` reads. Saved values were
      // already substituted into the step URLs that needed them.
      const stepped = await runSteps(r.steps, vars, `${id} resolve`);
      if (stepped.emptySection) {
        // The manifest looked for this language's bucket and it was absent.
        if (vars.audio === 'dub') return [];
        throw new Error(`${id}: no ${vars.audio} servers`);
      }
      text = stepped.text;
    } else {
      const url = renderTemplate(r.url!, vars);
      const headers = renderHeaders(r.headers, vars);
      text = await fetchText(url, 20000, { headers }, `${id} resolve`);
    }
    // Try JSON first; fall back to raw text for regex.
    const json = parseJson(text);
    const root = json ?? text;

    // stream url
    let streamUrl: string | undefined;
    if (r.stream?.jsonPath) {
      streamUrl = pathOrTransform(root, r.stream.jsonPath, root);
    } else if (r.stream?.regex) {
      const m = new RegExp(r.stream.regex).exec(text);
      streamUrl = m ? (m[1] ?? m[0]) : undefined;
    }
    if (typeof streamUrl !== 'string' || !streamUrl) {
      throw new Error(`${id}: no stream url`);
    }
    if (r.stream?.decode === 'base64') {
      streamUrl = base64ToText(streamUrl);
      if (!streamUrl) throw new Error(`${id}: bad base64 stream`);
    }
    // Embed: the url above is a player page, and one compiled-in tool knows how
    // to turn it into a file. Anonymous source descriptor, same shape as a
    // `transform` result, so the probe and the player see no difference.
    if (r.embed) {
      const tool = getTool(r.embed);
      if (!tool) throw new Error(`${id}: unknown tool ${r.embed}`);
      const raw: any = await tool(streamUrl);
      const specs: any[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
      if (!specs.length) {
        // Same rule as the transform path: an empty dub answer is an absence,
        // not a broken stream.
        if (vars.audio === 'dub') return [];
        throw new Error(`${id}: embed returned no sources`);
      }
      const { probeSource } = await import('../fetch');
      const out: WatchSource[] = [];
      for (const data of specs) {
        if (!data?.url) continue;
        const src: WatchSource = {
          url: data.url,
          container: data.container ?? 'hls',
          quality: r.quality ?? data.quality ?? id,
          // Same rule as the transform path: the tool is the authority.
          // Only a manifest that declares `audioFromRequest` may pass the
          // requested language through an embed it selected with `{audio}`.
          audio:
            data.audio === 'dub' || (r.audioFromRequest && vars.audio === 'dub')
              ? 'dub'
              : 'sub',
          headers: data.headers ?? { 'User-Agent': UA },
          subtitles: data.subtitles?.length ? data.subtitles : undefined,
          intro: data.intro ?? null,
          outro: data.outro ?? null,
        };
        try {
          if ((await probeSource(src.url, src.container, src.headers ?? {})).alive) out.push(src);
        } catch { /* dead */ }
      }
      if (!out.length) throw new Error(`${id}: all streams dead`);
      return out;
    }
    // container
    let container: 'hls' | 'mp4' = 'hls';
    if (r.container === 'mp4') container = 'mp4';
    else if (r.container === 'hls') container = 'hls';
    else if (r.container === 'auto') {
      const u = streamUrl.toLowerCase();
      container = u.includes('.mp4') ? 'mp4' : 'hls';
    }

    // subtitles
    let subtitles: SubtitleTrack[] | undefined;
    if (r.subtitles?.path) {
      const arr = pathOrTransform(root, r.subtitles.path, root);
      if (Array.isArray(arr)) {
        subtitles = arr.map((t: any) => ({
          label: r.subtitles!.label ? String(pathOrTransform(t, r.subtitles!.label, t) ?? 'Sub') : (t.label ?? t.lang ?? 'Sub'),
          lang: r.subtitles!.lang ? String(pathOrTransform(t, r.subtitles!.lang, t)) : t.lang,
          url: String(pathOrTransform(t, r.subtitles!.url, t)),
          headers: r.subtitles!.headers ? renderHeaders(r.subtitles!.headers, vars) : undefined,
        })).filter((t) => !!t.url);
      }
    }

    // intro/outro
    let intro: { start: number; end: number } | null = null;
    let outro: { start: number; end: number } | null = null;
    if (r.intro) {
      const v = pathOrTransform(root, r.intro, root);
      if (v && typeof v === 'object') intro = { start: Number(v.start ?? v[0]), end: Number(v.end ?? v[1]) };
    }
    if (r.outro) {
      const v = pathOrTransform(root, r.outro, root);
      if (v && typeof v === 'object') outro = { start: Number(v.start ?? v[0]), end: Number(v.end ?? v[1]) };
    }

    const h = r.headers ? renderHeaders(r.headers, vars) : { 'User-Agent': UA };
    const src: WatchSource = {
      url: streamUrl,
      container,
      quality: r.quality ?? id,
      // `{audio}` in a template is no proof the upstream honoured it — only a
      // manifest that explicitly declares `audioFromRequest` gets its dub rows
      // tagged dub; every other manifest stays sub.
      audio: r.audioFromRequest && vars.audio === 'dub' ? 'dub' : 'sub',
      headers: h,
      subtitles: subtitles && subtitles.length ? subtitles : undefined,
      intro,
      outro,
    };
    if (r.signed) {
      src.refresh = async () => {
        try {
          const fresh = await resolveOne(anilistId, ep, idMal, hint);
          return fresh[0] ?? null;
        } catch {
          return null;
        }
      };
    }
    // probe
    const probe = await (async () => {
      const { probeSource } = await import('../fetch');
      return probeSource(src.url, src.container, src.headers ?? {});
    })();
    if (!probe.alive) throw new Error(`${id}: stream dead`);
    return [src];
  }

  async function match(anilistId: number, idMal?: number | null, hint?: any): Promise<ExtensionMatch> {
    if (mf.match?.transform) {
      const tool = getTool(mf.match.transform);
      if (!tool) return { available: false };
      try {
        const ok = await tool(anilistId, idMal ?? null, hint);
        return { available: !!ok };
      } catch {
        return { available: false };
      }
    }
    if (mf.match?.probe === 'url' && mf.match.url) {
      try {
        const vars = { ...vars0, anilistId, idMal: idMal ?? anilistId };
        const url = renderTemplate(mf.match.url, vars);
        const headers = renderHeaders(mf.match.headers, vars);
        await fetchText(url, 15000, { headers }, `${id} match`);
        return { available: true };
      } catch {
        return { available: false };
      }
    }
    // default: probe episodes
    try {
      // The hint matters here: a search-based source needs the title, and a
      // match without one would report the source as missing.
      const eps = await fetchEpisodes(anilistId, idMal, hint);
      const min = mf.match?.minItems ?? 1;
      return { available: eps.length >= min };
    } catch {
      return { available: false };
    }
  }

  return {
    id,
    label: mf.label,
    version: mf.version,
    contractVersion: mf.contractVersion ?? 1,
    capabilities: mf.capabilities as any,
    match: (aid, mal, h) => match(aid, mal, h),
    episodes: (aid, mal, h) => fetchEpisodes(aid, mal, h),
    resolve: (aid, ep, mal, h) => resolveOne(aid, ep, mal, h),
  };
}

export function manifestToExtensionSafe(raw: unknown, repoUrl: string): Extension | null {
  const v = validateManifest(raw);
  if (!v.ok || !v.manifest) return null;
  try {
    return manifestToExtension(v.manifest as unknown as MfManifest, repoUrl);
  } catch {
    return null;
  }
}