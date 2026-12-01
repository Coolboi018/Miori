// The media proxy: `miori-stream://media/<base64url(upstream)>?t=<token>`.
//
// WHY A PROXY AT ALL. `<video>` and hls.js issue their own requests, which carry
// none of the headers a real CDN demands (Referer, Origin, a source-specific UA)
// — and a renderer cannot set them. So the player points at this scheme and the
// main process makes the real request with the headers the source registered.
//
// The headers never appear in the URL: the token indexes a Map in THIS process,
// so a URL that ends up in a log or a screenshot carries no secrets.

import { protocol, ipcMain } from 'electron';

export const STREAM_SCHEME = 'miori-stream';

/** token -> headers the upstream request needs. */
const headerTokens = new Map<string, Record<string, string>>();

/** Token the renderer should use for a given header set. Reuses one per shape. */
function tokenFor(headers: Record<string, string>): string {
  const key = JSON.stringify(headers ?? {});
  for (const [token, existing] of headerTokens) {
    if (JSON.stringify(existing) === key) return token;
  }
  const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
  headerTokens.set(token, headers ?? {});
  return token;
}

function encodeTarget(url: string): string {
  return Buffer.from(url, 'utf8').toString('base64url');
}

function decodeTarget(encoded: string): string {
  return Buffer.from(encoded, 'base64url').toString('utf8');
}

/** The proxy URL for an upstream media URL. */
export function proxyUrl(url: string, token: string): string {
  return `${STREAM_SCHEME}://media/${encodeTarget(url)}?t=${encodeURIComponent(token)}`;
}

/**
 * Rewrite every URI in a playlist so it comes back through the proxy.
 *
 * THIS IS WHERE NAIVE PROXIES BREAK, and it is worth being explicit about why.
 * A master playlist's URIs may be absolute, root-relative (`/p/token`) or
 * relative (`seg1.ts`). Once the playlist itself lives at an opaque proxy path,
 * a relative URI resolves against THAT path and requests a segment that does not
 * exist. Every URI is therefore resolved against the real upstream URL first,
 * and only then proxified.
 *
 * Covered: plain URI lines, `#EXT-X-STREAM-INF` successors (they are plain URI
 * lines), `#EXT-X-KEY:URI=`, `#EXT-X-MAP:URI=`, `#EXT-X-MEDIA:URI=` (the
 * separate-audio renditions `lib/player/rung.ts` already reasons about) and
 * `#EXT-X-I-FRAME-STREAM-INF:URI=`.
 */
export function rewritePlaylist(text: string, baseUrl: string, token: string): string {
  const proxify = (uri: string): string => {
    try {
      return proxyUrl(new URL(uri, baseUrl).toString(), token);
    } catch {
      return uri; // unparseable — leave it, a broken URI beats a mangled one
    }
  };

  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed === '') return line;
      if (trimmed.startsWith('#')) {
        // `URI="..."` appears on KEY / MAP / MEDIA / I-FRAME-STREAM-INF.
        return line.replace(/URI="([^"]*)"/g, (_match, uri: string) => `URI="${proxify(uri)}"`);
      }
      // A bare URI line: a variant, a segment, or a discontinuity target.
      return proxify(trimmed);
    })
    .join('\n');
}


export function registerStreamProtocol(): void {
  protocol.handle(STREAM_SCHEME, async (request) => {
    const url = new URL(request.url);
    const encoded = url.pathname.replace(/^\//, '');
    const token = url.searchParams.get('t') ?? '';
    let target: string;
    try {
      target = decodeTarget(encoded);
    } catch {
      return new Response('Bad media target', { status: 400 });
    }

    const headers: Record<string, string> = { ...(headerTokens.get(token) ?? {}) };
    // Range passthrough is what makes seeking work on a plain mp4.
    const range = request.headers.get('range');
    if (range) headers['range'] = range;
    const ifRange = request.headers.get('if-range');
    if (ifRange) headers['if-range'] = ifRange;

    const send = (): Promise<Response> =>
      fetch(target, { method: 'GET', headers, redirect: 'follow' });
    let upstream: Response;
    try {
      try {
        upstream = await send();
      } catch {
        // A reset keep-alive socket is not a dead stream, and hls.js answers a
        // failed segment by escalating to a fatal level error — which the screen
        // then answers by changing source. One retry keeps that story straight.
        upstream = await send();
      }
    } catch (error) {
      return new Response(`Upstream failed: ${(error as Error).message}`, { status: 502 });
    }

    const contentType = upstream.headers.get('content-type');
    const isHlsExtension = /\.m3u8(\?|$)/i.test(target);
    const declaredPlaylist = isHlsExtension || /mpegurl/i.test(contentType ?? '');

    /**
     * ⚠️ A `text/*` CONTENT-TYPE IS NOT A LICENCE TO DECODE THE BODY.
     *
     * This branch used to read any `text/*` response as a UTF-8 string. Plenty
     * of CDNs label their MPEG-TS segments `text/plain` (and some label them
     * nothing at all), so every segment came back with each invalid byte
     * replaced by U+FFFD — a body that is the right LENGTH and total garbage.
     * hls.js parses it, fails, and reports `fragParsingError`, which is fatal:
     * the player writes the source off, the screen walks to the next one, and
     * the next source's segments are mangled the same way. That is the whole
     * "every source works but it keeps changing source" report.
     *
     * So the body is read as BYTES and only decoded when it really is a
     * playlist — and "really" is the `#EXTM3U` marker on the wire, not the
     * label. Anything else is handed back exactly as it arrived.
     */
    if (declaredPlaylist || contentType?.startsWith('text/')) {
      const bytes = Buffer.from(await upstream.arrayBuffer());
      const head = bytes.subarray(0, 32).toString('latin1').replace(/^\uFEFF/, '').trimStart();
      if (declaredPlaylist || head.startsWith('#EXTM3U')) {
        const rewritten = rewritePlaylist(bytes.toString('utf8'), target, token);
        return new Response(rewritten, {
          status: upstream.status,
          headers: {
            'content-type': 'application/vnd.apple.mpegurl',
            // A playlist is generated per request and must never be cached by
            // the browser without a revalidation — a live window would freeze.
            'cache-control': 'no-cache',
            'access-control-allow-origin': '*',
          },
        });
      }
      return new Response(bytes, {
        status: upstream.status,
        headers: {
          'content-type': contentType ?? 'application/octet-stream',
          'access-control-allow-origin': '*',
        },
      });
    }

    // Everything else (segments, mp4 bodies) streams straight through. The
    // status and the range headers are preserved so 206 keeps working.
    const passthroughHeaders = new Headers();
    for (const name of [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'last-modified',
      'etag',
    ]) {
      const value = upstream.headers.get(name);
      if (value) passthroughHeaders.set(name, value);
    }
    passthroughHeaders.set('access-control-allow-origin', '*');
    return new Response(upstream.body, { status: upstream.status, headers: passthroughHeaders });
  });
}

export function registerStreamIpc(): void {
  ipcMain.handle('stream:proxify', (_event, url: string, headers: Record<string, string>) => {
    return proxyUrl(url, tokenFor(headers));
  });

  // The player's path: expo-video's `replace(source)` is synchronous, so the
  // renderer needs the proxy URL before it returns. `sendSync` is a map insert
  // and a message — no network — so the block is microseconds.
  ipcMain.on('stream:proxify-sync', (event, url: string, headers: Record<string, string>) => {
    event.returnValue = proxyUrl(url, tokenFor(headers));
  });
}
