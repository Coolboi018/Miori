// Gotaku local stream relay — pure logic (no native imports), shared by the
// app's TCP server and the Node check script.
//
// Gotaku's HLS is AES-GCM encrypted (playlists) and AES-CTR-obfuscated
// (segment prefixes), so expo-video cannot play it straight from the CDN.
// The extension resolves a stream into this registry, and the app serves ONE
// localhost origin that:
//   /s/<id>/master.m3u8       decrypted + rewritten master
//   /s/<id>/v/<n>             decrypted variant playlist (rewritten segments)
//   /s/<id>/g/<n>/<i>         decrypted segment (Range aware)
//   /s/<id>/subs/<i>.vtt      decrypted caption (src-obfuscated or sealed)
//
// Manifest/source URLs expire (~10 min). When a fetch gets 403 or the expiry
// timestamp is near, the stream calls its `refresh` callback once (single
// flight), reloads the master, and retries. The local URLs never change, so
// the player keeps playing through the refresh.

import {
  decryptCaptionSealed,
  decryptCaptionSrc,
  decryptObfuscatedBytes,
  decryptPlaylistText,
  inflateIfNeeded,
  isRealSubtitleText,
  isPlaylist,
  parseUrl,
  replaceHost,
  resolveUrl,
  formatSubtitleText,
  utf8Decode,
  utf8Bytes,
  type ManifestHandshake,
} from '../../crypto/gotaku';

export const GOTAKU_CDN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface GotakuManifest {
  source?: string;
  keySeed?: string;
  obf?: { segmentBytes?: number; version?: number; mode?: string };
  hosts?: string[];
  fallbacks?: string[];
  expiresAt?: number;
  captions?: GotakuRawCaption[];
  thumbnails?: string;
  title?: string;
  [key: string]: any;
}

export interface GotakuRawCaption {
  label?: string;
  name?: string;
  lang?: string;
  language?: string;
  src?: string;
  url?: string;
  file?: string;
}

export interface GotakuCaptionInput {
  label: string;
  lang?: string;
  kind: 'src' | 'sealed';
  url: string;
  keySeed?: string;
  segmentBytes?: number;
  nonce?: Uint8Array;
}

export interface GotakuStreamBundle {
  manifest: GotakuManifest;
  captions: GotakuCaptionInput[];
  embedUrl?: string;
}

export interface GotakuStreamInput extends GotakuStreamBundle {
  /** Page Referer used for caption embed requests (optional). */
  watchReferer?: string;
  /** Re-mint the manifest+captions when tokens expire. */
  refresh?: () => Promise<GotakuStreamBundle | null>;
}

export interface ProxyResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

export interface GotakuFetchResult {
  ok: boolean;
  status: number;
  bytes: Uint8Array;
  headers?: Record<string, string>;
}

export type GotakuFetch = (
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
) => Promise<GotakuFetchResult>;

interface StreamState {
  id: string;
  manifest: GotakuManifest;
  captions: GotakuCaptionInput[];
  embedUrl?: string;
  watchReferer?: string;
  refresh?: () => Promise<GotakuStreamBundle | null>;
  masterText: string;
  variants: string[];
  /** variant index -> segment URL list (latest decrypted variant playlist). */
  segments: Map<number, string[]>;
  playlistTexts: Map<number, string>;
  refreshing: Promise<void> | null;
  lastUsed: number;
  createdAt: number;
}

const TEXT = 'text/plain; charset=utf-8';
const PLAYLIST_TYPE = 'application/vnd.apple.mpegurl';
const VTT_TYPE = 'text/vtt; charset=utf-8';

function emptyResponse(status: number, body = ''): ProxyResponse {
  const bytes = utf8Bytes(body);
  return {
    status,
    headers: {
      'Content-Type': TEXT,
      'Content-Length': String(bytes.length),
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    },
    body: bytes,
  };
}

function bytesResponse(
  status: number,
  body: Uint8Array,
  contentType: string,
  extra?: Record<string, string>
): ProxyResponse {
  return {
    status,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(body.length),
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
      ...(extra ?? {}),
    },
    body,
  };
}

export const defaultGotakuFetch: GotakuFetch = async (url, headers, timeoutMs) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    const ab = await res.arrayBuffer();
    const hdrs: Record<string, string> = {};
    try {
      res.headers.forEach((v, k) => {
        hdrs[k.toLowerCase()] = v;
      });
    } catch {
      /* header iteration unavailable */
    }
    return { ok: res.ok, status: res.status, bytes: new Uint8Array(ab), headers: hdrs };
  } finally {
    clearTimeout(timer);
  }
};

function parseRange(header: string | undefined): { start: number; end: number | null } | null {
  if (!header) return null;
  const m = /bytes=(\d+)-(\d*)/i.exec(header);
  if (!m) return null;
  const start = parseInt(m[1], 10);
  const end = m[2] ? parseInt(m[2], 10) : null;
  if (!Number.isFinite(start) || start < 0) return null;
  if (end !== null && (!Number.isFinite(end) || end < start)) return null;
  return { start, end };
}

export class GotakuProxy {
  private streams = new Map<string, StreamState>();
  private seq = 0;
  private fetchImpl: GotakuFetch;
  private now: () => number;
  private maxStreams: number;
  private siteOrigin: string;

  constructor(opts?: {
    fetchImpl?: GotakuFetch;
    now?: () => number;
    maxStreams?: number;
    siteOrigin?: string;
  }) {
    this.fetchImpl = opts?.fetchImpl ?? defaultGotakuFetch;
    this.now = opts?.now ?? (() => Date.now());
    this.maxStreams = opts?.maxStreams ?? 16;
    this.siteOrigin = (opts?.siteOrigin ?? 'https://gotaku.to').replace(/\/+$/, '');
  }

  setSiteOrigin(origin: string): void {
    this.siteOrigin = origin.replace(/\/+$/, '');
  }

  private cdnHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      'User-Agent': GOTAKU_CDN_UA,
      Accept: '*/*',
      Referer: `${this.siteOrigin}/`,
      Origin: this.siteOrigin,
      ...(extra ?? {}),
    };
  }

  private siteHosts(state: StreamState): string[] {
    const hosts = [
      ...(Array.isArray(state.manifest.hosts) ? state.manifest.hosts : []),
      ...(Array.isArray(state.manifest.fallbacks) ? state.manifest.fallbacks : []),
    ];
    return hosts.filter((h) => typeof h === 'string' && /^https?:\/\//i.test(h));
  }

  /** Fetch an upstream CDN URL, walking the manifest's fallback host pool. */
  private async fetchCdn(
    state: StreamState,
    url: string,
    headers?: Record<string, string>,
    timeoutMs = 20000
  ): Promise<GotakuFetchResult> {
    const baseHeaders = headers ?? this.cdnHeaders();
    const original = parseUrl(url);
    const candidates = [url];
    for (const host of this.siteHosts(state)) {
      try {
        const target = replaceHost(url, host);
        if (target !== url) candidates.push(target);
      } catch {
        /* bad host entry */
      }
    }
    let last: GotakuFetchResult | null = null;
    for (const candidate of candidates) {
      try {
        const res = await this.fetchImpl(candidate, baseHeaders, timeoutMs);
        last = res;
        if (res.ok) return res;
        // 404 on a CDN fallback is worth trying another host; 403 is usually
        // a token expiry, so return it and let the caller refresh.
        if (res.status === 403) return res;
      } catch {
        /* try next host */
      }
    }
    return last ?? { ok: false, status: 502, bytes: new Uint8Array(0) };
  }

  private async fetchRaw(
    url: string,
    headers: Record<string, string>,
    timeoutMs = 20000
  ): Promise<GotakuFetchResult> {
    try {
      return await this.fetchImpl(url, headers, timeoutMs);
    } catch {
      return { ok: false, status: 502, bytes: new Uint8Array(0) };
    }
  }

  /** Add a stream and prefetch its master playlist. Returns the stream id. */
  async addStream(input: GotakuStreamInput): Promise<string> {
    const id = `g${++this.seq}`;
    const state: StreamState = {
      id,
      manifest: input.manifest,
      captions: input.captions ?? [],
      embedUrl: input.embedUrl,
      watchReferer: input.watchReferer,
      refresh: input.refresh,
      masterText: '',
      variants: [],
      segments: new Map(),
      playlistTexts: new Map(),
      refreshing: null,
      lastUsed: this.now(),
      createdAt: this.now(),
    };
    this.streams.set(id, state);
    try {
      await this.loadMaster(state);
    } catch (e) {
      this.streams.delete(id);
      throw e;
    }
    this.evict();
    return id;
  }

  private evict(): void {
    if (this.streams.size <= this.maxStreams) return;
    const list = Array.from(this.streams.values()).sort((a, b) => a.lastUsed - b.lastUsed);
    while (this.streams.size > this.maxStreams && list.length) {
      const victim = list.shift();
      if (victim) this.streams.delete(victim.id);
    }
  }

  private async loadMaster(state: StreamState): Promise<void> {
    const source = state.manifest.source;
    if (!source) throw new Error('gotaku: manifest has no source');
    const res = await this.fetchCdn(state, source);
    if (!res.ok) throw new Error(`gotaku: master HTTP ${res.status}`);
    const text = decryptPlaylistText(res.bytes, source, state.manifest.keySeed);
    if (!isPlaylist(text)) throw new Error('gotaku: master is not a playlist');
    const variants: string[] = [];
    const out: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) {
        out.push(line);
      } else if (trimmed.startsWith('#')) {
        out.push(line);
      } else {
        const idx = variants.length;
        variants.push(resolveUrl(source, trimmed));
        out.push(`/s/${state.id}/v/${idx}`);
      }
    }
    if (!variants.length) throw new Error('gotaku: master has no variants');
    state.variants = variants;
    state.masterText = out.join('\n');
    state.segments.clear();
    state.playlistTexts.clear();
  }

  private expiresSoon(state: StreamState): boolean {
    const exp = Number(state.manifest.expiresAt);
    if (!Number.isFinite(exp) || exp <= 0) return false;
    // expiresAt is seconds; refresh a little ahead of the token edge.
    return this.now() >= exp * 1000 - 20000;
  }

  private async refreshState(state: StreamState): Promise<void> {
    if (!state.refresh) throw new Error('gotaku: no refresh handler');
    if (!state.refreshing) {
      state.refreshing = (async () => {
        const next = await state.refresh!();
        if (!next?.manifest?.source) throw new Error('gotaku: refresh returned no manifest');
        state.manifest = next.manifest;
        state.captions = next.captions ?? [];
        if (next.embedUrl) state.embedUrl = next.embedUrl;
        state.segments.clear();
        state.playlistTexts.clear();
        await this.loadMaster(state);
      })().finally(() => {
        state.refreshing = null;
      });
    }
    await state.refreshing;
  }

  private async ensureFresh(state: StreamState): Promise<void> {
    if (this.expiresSoon(state) && state.refresh) {
      try {
        await this.refreshState(state);
      } catch {
        /* keep old URLs; the next upstream fetch reports the failure */
      }
    }
  }

  private async loadVariant(
    state: StreamState,
    variantIdx: number,
    force = false
  ): Promise<string> {
    if (!force) {
      const cached = state.playlistTexts.get(variantIdx);
      if (cached) return cached;
    }
    const remote = state.variants[variantIdx];
    if (!remote) throw new Error('gotaku: unknown variant');
    let res = await this.fetchCdn(state, remote);
    if (!res.ok && res.status === 403 && state.refresh) {
      await this.refreshState(state);
      return this.loadVariant(state, variantIdx, true);
    }
    if (!res.ok) throw new Error(`gotaku: variant HTTP ${res.status}`);
    let text = decryptPlaylistText(res.bytes, remote, state.manifest.keySeed);
    if (!isPlaylist(text)) throw new Error('gotaku: variant is not a playlist');
    const segments: string[] = [];
    const out: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) {
        out.push(line);
      } else if (trimmed.startsWith('#')) {
        out.push(line);
      } else {
        const idx = segments.length;
        segments.push(resolveUrl(remote, trimmed));
        out.push(`/s/${state.id}/g/${variantIdx}/${idx}`);
      }
    }
    const rewritten = out.join('\n');
    state.segments.set(variantIdx, segments);
    state.playlistTexts.set(variantIdx, rewritten);
    return rewritten;
  }

  private async reloadVariantAfterRefresh(state: StreamState, variantIdx: number): Promise<void> {
    await this.refreshState(state);
    await this.loadVariant(state, variantIdx, true);
  }

  private async serveSegment(
    state: StreamState,
    variantIdx: number,
    segIdx: number,
    rangeHeader?: string
  ): Promise<ProxyResponse> {
    await this.ensureFresh(state);
    let segments = state.segments.get(variantIdx);
    if (!segments) {
      try {
        await this.loadVariant(state, variantIdx);
        segments = state.segments.get(variantIdx);
      } catch {
        segments = undefined;
      }
    }
    let remote = segments?.[segIdx];
    if (!remote) return emptyResponse(404, 'segment missing');
    let res = await this.fetchCdn(state, remote);
    if (!res.ok && state.refresh) {
      try {
        await this.reloadVariantAfterRefresh(state, variantIdx);
        remote = state.segments.get(variantIdx)?.[segIdx];
        if (remote) res = await this.fetchCdn(state, remote);
      } catch {
        /* fall through with the failed response */
      }
    }
    if (!res.ok) return emptyResponse(res.status >= 400 ? res.status : 502, 'segment failed');
    if (!remote) return emptyResponse(404, 'segment missing');
    const segmentBytes = Number(state.manifest.obf?.segmentBytes) || 0;
    const decrypted = decryptObfuscatedBytes(
      res.bytes,
      remote,
      state.manifest.keySeed,
      segmentBytes,
      0
    ).data;
    const range = parseRange(rangeHeader);
    if (range) {
      const total = decrypted.length;
      const start = Math.min(range.start, Math.max(0, total - 1));
      const end = Math.min(range.end ?? total - 1, total - 1);
      if (start > end || total === 0) {
        return {
          status: 416,
          headers: {
            'Content-Range': `bytes */${total}`,
            'Content-Length': '0',
            'Access-Control-Allow-Origin': '*',
          },
          body: new Uint8Array(0),
        };
      }
      const slice = decrypted.slice(start, end + 1);
      return bytesResponse(206, slice, 'video/mp2t', {
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${total}`,
      });
    }
    return bytesResponse(200, decrypted, 'video/mp2t', { 'Accept-Ranges': 'bytes' });
  }

  private async serveCaption(
    state: StreamState,
    captionIdx: number,
    triedRefresh = false
  ): Promise<ProxyResponse> {
    await this.ensureFresh(state);
    const cap = state.captions[captionIdx];
    if (!cap) return emptyResponse(404, 'caption missing');
    let res: GotakuFetchResult;
    if (cap.kind === 'sealed') {
      res = await this.fetchRaw(cap.url, {
        'User-Agent': GOTAKU_CDN_UA,
        Accept: '*/*',
        Referer: state.embedUrl || `${this.siteOrigin}/`,
      });
    } else {
      res = await this.fetchCdn(state, cap.url);
    }
    if (!res.ok && state.refresh && !triedRefresh) {
      try {
        await this.refreshState(state);
        return this.serveCaption(state, captionIdx, true);
      } catch {
        /* fall through */
      }
    }
    if (!res.ok) return emptyResponse(404, 'caption failed');
    let text: string | null = null;
    if (cap.kind === 'sealed') {
      text = decryptCaptionSealed(utf8Decode(res.bytes), cap.nonce ?? new Uint8Array(16));
    } else {
      text = decryptCaptionSrc(res.bytes, cap.url, cap.keySeed, cap.segmentBytes ?? 0);
    }
    if (!text) {
      // Last resort: a plain VTT/SRT payload (already decrypted upstream).
      const raw = utf8Decode(inflateIfNeeded(res.bytes)).replace(/^\uFEFF/, '').trim();
      if (isRealSubtitleText(raw)) text = formatSubtitleText(raw);
    }
    return bytesResponse(200, utf8Bytes(text ?? 'WEBVTT\n'), VTT_TYPE);
  }

  async handle(
    method: string,
    rawPath: string,
    headers?: Record<string, string>
  ): Promise<ProxyResponse> {
    const m = String(method || 'GET').toUpperCase();
    if (m !== 'GET' && m !== 'HEAD') return emptyResponse(405, 'method not allowed');
    const pathOnly = String(rawPath || '/').split('?')[0];
    const parts = pathOnly.split('/').filter(Boolean);
    if (parts[0] !== 's' || !parts[1]) return emptyResponse(404, 'not found');
    const state = this.streams.get(parts[1]);
    if (!state) return emptyResponse(404, 'stream expired');
    state.lastUsed = this.now();

    const lowerHeaders: Record<string, string> = {};
    if (headers) {
      for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = String(v);
    }

    try {
      if (parts[2] === 'master.m3u8') {
        return bytesResponse(200, utf8Bytes(state.masterText), PLAYLIST_TYPE);
      }
      if (parts[2] === 'v' && parts[3] !== undefined) {
        const idx = parseInt(parts[3], 10);
        if (!Number.isFinite(idx)) return emptyResponse(404, 'bad variant');
        const text = await this.loadVariant(state, idx);
        return bytesResponse(200, utf8Bytes(text), PLAYLIST_TYPE);
      }
      if (parts[2] === 'g' && parts[3] !== undefined && parts[4] !== undefined) {
        const vIdx = parseInt(parts[3], 10);
        const sIdx = parseInt(parts[4], 10);
        if (!Number.isFinite(vIdx) || !Number.isFinite(sIdx)) {
          return emptyResponse(404, 'bad segment');
        }
        return await this.serveSegment(state, vIdx, sIdx, lowerHeaders['range']);
      }
      if (parts[2] === 'subs' && parts[3] !== undefined) {
        const idx = parseInt(parts[3].replace(/\.[a-z0-9]+$/i, ''), 10);
        if (!Number.isFinite(idx)) return emptyResponse(404, 'bad caption');
        return await this.serveCaption(state, idx);
      }
      return emptyResponse(404, 'not found');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e ?? 'error');
      return emptyResponse(502, msg);
    }
  }
}

/** Convenience: header rewrite for a caption request path. */
export function gotakuCaptionPath(streamId: string, index: number): string {
  return `/s/${streamId}/subs/${index}.vtt`;
}
