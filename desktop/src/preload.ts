// The preload shim: `window.fetch` and `window.miori`.
//
// THIS FILE PATCHES THE PAGE'S OWN `window.fetch`, which is why the window is
// created with `contextIsolation: false`. With isolation on, a preload runs in a
// separate JavaScript world and its `window.fetch` is invisible to the app — the
// patch would silently do nothing and every scraper would 403. `nodeIntegration`
// stays FALSE, so page code still has no `require` and no Node access; the only
// privileged surface is the explicit `miori` object below.
//
// Only http(s) is proxied. `app://`, `data:`, `blob:` and the media proxy scheme
// go straight to Chromium's real fetch, which is what lets `<video>` stream from
// `miori-stream://` with Range support.

import { ipcRenderer } from 'electron';

import { installDesktopPointer } from './pointer';

interface NetRequest {
  id: string;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  binary?: boolean;
}

interface NetResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * A failure travels as data (see `NetResult` in net.ts) so Electron does not print
 * a stack trace for every dead source host. It is turned back into a rejected
 * fetch below, which is what every caller in the app already handles.
 */
interface NetFailure {
  ok: false;
  code: string | null;
  message: string;
}

type NetResult = ({ ok: true } & NetResponse) | NetFailure;

const api = {
  net: {
    fetch: (req: NetRequest): Promise<NetResult> => ipcRenderer.invoke('net:fetch', req),
    abort: (id: string): void => ipcRenderer.send('net:abort', id),
  },
  secret: {
    get: (key: string): Promise<string | null> => ipcRenderer.invoke('secret:get', key),
    set: (key: string, value: string): Promise<void> =>
      ipcRenderer.invoke('secret:set', key, value),
    remove: (key: string): Promise<void> => ipcRenderer.invoke('secret:remove', key),
  },
  auth: {
    /**
     * AniList sign-in, in a real Electron window owned by the main process.
     * Resolves the access token, or `null` if the window was closed first.
     * See `desktop/src/auth.ts` for why the shell has to drive this.
     */
    anilist: (): Promise<string | null> => ipcRenderer.invoke('auth:anilist'),
  },
  stream: {
    /**
     * Register the headers a media URL needs, and get the proxy URL back.
     * The headers never go in the URL — a token indexes them in the main process.
     */
    proxify: (url: string, headers: Record<string, string>): Promise<string> =>
      ipcRenderer.invoke('stream:proxify', url, headers),
    /**
     * The synchronous form, for the player.
     *
     * `replace(source)` in expo-video's API is synchronous, so the media URL has
     * to be known before it returns. The work is a map insert in the main
     * process, so the blocking cost is a message round trip, not a network call.
     */
    proxifySync: (url: string, headers: Record<string, string>): string =>
      ipcRenderer.sendSync('stream:proxify-sync', url, headers) as string,
  },
  platform: 'desktop' as const,
  /** `MIORI_DIAG=1`: the player logs its attach/status/error path. */
  diag: process.env.MIORI_DIAG === '1',
};

declare global {
  interface Window {
    miori?: typeof api;
  }
}

window.miori = api;

// Mouse-only affordances (no drag ghosting, rails scroll on drag). See pointer.ts.
installDesktopPointer();

/** Statuses where the Response constructor refuses a body. */
const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

const realFetch = window.fetch.bind(window);

function headerEntries(init: RequestInit | undefined, input: RequestInfo | URL): Array<[string, string]> {
  const fromInit = init?.headers;
  const source = fromInit ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined);
  if (!source) return [];
  if (source instanceof Headers) return Array.from(source.entries());
  if (Array.isArray(source)) return source.map(([k, v]) => [String(k), String(v)] as [string, string]);
  return Object.entries(source as Record<string, string>).map(([k, v]) => [k, String(v)] as [string, string]);
}

window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

  // Everything that is not http(s) is Chromium's business: local app files, and
  // the media proxy scheme that needs real Range/stream semantics.
  if (!/^https?:/i.test(url)) return realFetch(input, init);

  const id = crypto.randomUUID();
  const method = (
    init?.method ??
    (typeof input === 'object' && 'method' in input ? input.method : 'GET')
  ).toUpperCase();

  const send = (): Promise<NetResult> =>
    (window.miori as typeof api).net.fetch({
      id,
      url,
      method,
      headers: Object.fromEntries(headerEntries(init, input)),
      body: typeof init?.body === 'string' ? init.body : undefined,
    });

  let aborted = false;
  const onAbort = (): void => {
    aborted = true;
    (window.miori as typeof api).net.abort(id);
  };
  init?.signal?.addEventListener('abort', onAbort);

  try {
    const r = await send();
    if (!r.ok) {
      // Rebuilt as the rejection Node's own fetch would have thrown: same name,
      // same message shape, and `code`/`cause.code` where the app's failover looks
      // for it. From here on nothing knows the difference.
      const error = new TypeError(r.message);
      (error as unknown as { code: string | null }).code = r.code;
      (error as unknown as { cause: unknown }).cause = { code: r.code, message: r.message };
      throw error;
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(r.headers)) {
      try {
        headers.set(key, value);
      } catch {
        /* a header the browser refuses to expose — nothing to do with the body */
      }
    }
    const body = NULL_BODY_STATUS.has(r.status) ? null : r.body;
    return new Response(body, { status: r.status, statusText: r.statusText, headers });
  } catch (error) {
    // A cancelled request must reject the way the caller's AbortController
    // expects, not with the IPC error that cancellation produces.
    if (aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    throw error;
  } finally {
    init?.signal?.removeEventListener('abort', onAbort);
  }
};
