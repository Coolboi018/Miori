// The network bridge.
//
// WHY THIS EXISTS. Chromium's `fetch` silently DROPS `Referer`, `Origin` and
// `User-Agent` — they are forbidden headers in a renderer, and no amount of
// `headers:` in the init will get them onto the wire. Every source in this app
// sets at least one of them (`anikoto/index.ts` PAGE_HEADERS/STREAM_HEADERS,
// MEGA_UA, MEGA_REFERER, filmu, zoko), so without a bridge in the main process
// every source answers 403 and the port is dead on arrival.
//
// Node's fetch (undici, running in the main process) has no forbidden-header
// list, so the headers arrive exactly as the caller wrote them.

import { ipcMain } from 'electron';

export interface NetRequest {
  /** Renderer-generated id, so an abort can name the request it cancels. */
  id: string;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Return the body as base64 instead of UTF-8 text. */
  binary?: boolean;
}

export interface NetResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** UTF-8 text, or base64 when `binary` was requested. */
  body: string;
}

/**
 * What the IPC channel actually carries.
 *
 * A FAILED REQUEST IS A VALUE, NOT A REJECTION.
 *
 * `ipcMain.handle` rejecting makes Electron print `Error occurred in handler for
 * 'net:fetch'` plus the whole undici stack — for every failed request. This app
 * fails requests on purpose: a source resolve probes a list of hosts and expects
 * some of them to be dead, so a terminal full of stack traces for expected
 * behaviour buries the one error that matters (and it is the reported symptom:
 * three pages of `ECONNRESET` and no way to tell which host or why).
 *
 * The renderer never saw the difference anyway — `preload.ts` turns this back
 * into the rejected fetch it already expects, with the code attached.
 */
export type NetResult =
  | ({ ok: true } & NetResponse)
  | { ok: false; code: string | null; message: string };

/** Live requests, so `net:abort` can cancel the right one. */
const controllers = new Map<string, AbortController>();

/** Statuses where a body is not allowed, so `new Response(body, ...)` would throw. */
const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

async function handleFetch(req: NetRequest): Promise<NetResponse> {
  const ctrl = new AbortController();
  controllers.set(req.id, ctrl);
  const method = (req.method ?? 'GET').toUpperCase();
  const send = (): Promise<Response> =>
    fetch(req.url, {
      method,
      headers: req.headers,
      // A body on GET/HEAD is a TypeError in undici, and no caller sends one.
      body: method === 'GET' || method === 'HEAD' ? undefined : req.body,
      signal: ctrl.signal,
      redirect: 'follow',
    });
  try {
    let res: Response;
    try {
      res = await send();
    } catch (error) {
      /**
       * ONE RETRY, FOR A SOCKET THE CDN ALREADY CLOSED.
       *
       * The reported failure is `read ECONNRESET` on the TLS socket: undici's
       * keep-alive pool still believes in a connection the server dropped, and
       * the request fails before it is ever sent. The request never reached the
       * origin, so a GET is safe to repeat — and it has to be repeated here,
       * because the renderer cannot tell this apart from a source that is dead,
       * and answers a dead source by walking to the next one.
       */
      if (ctrl.signal.aborted) throw error;
      if (method !== 'GET' && method !== 'HEAD') throw error;
      /**
       * ONLY A DEAD SOCKET IS WORTH REPEATING.
       *
       * The retry was written for `read ECONNRESET` (a pooled keep-alive
       * connection the CDN already dropped, before the request was sent). A
       * CONNECT TIMEOUT is not that: repeating it doubles a wait the user has
       * already spent, and the reported symptom was a source resolve sitting on
       * `bingr.one:443` for two ten-second attempts before failing over. A
       * timeout, a DNS failure and a TLS failure are verdicts — pass them straight
       * through so failover can move on.
       */
      const code = errorCode(error);
      const transient = code
        ? /^(ECONNRESET|EPIPE|UND_ERR_SOCKET|UND_ERR_CLOSED|ECONNABORTED)$/.test(code)
        : /socket hang up/i.test(String(error));
      if (!transient) throw error;
      /**
       * TWO RETRIES, NOT ONE, AND THE SECOND IS DELAYED.
       *
       * Undici hands out a keep-alive socket it believes in; when a CDN drops the
       * whole pool at once (every request the player fires in parallel), the first
       * retry can draw ANOTHER dead socket from the same pool and fail the same
       * way. The pause is what lets the pool discard them; an immediate second
       * retry mostly reproduces the failure, which is exactly the run of
       * `ECONNRESET` in the terminal.
       */
      res = await send().catch(async (retryError: unknown) => {
        if (errorCode(retryError) !== code) throw retryError;
        await new Promise((resolve) => setTimeout(resolve, 90));
        return send();
      });
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key] = value;
    });
    return {
      status: res.status,
      statusText: res.statusText,
      headers,
      body: req.binary ? buffer.toString('base64') : buffer.toString('utf8'),
    };
  } finally {
    controllers.delete(req.id);
  }
}

/** The undici/Node error code, wherever this version of undici parked it. */
function errorCode(error: unknown): string | null {
  const direct = (error as { code?: unknown })?.code;
  if (typeof direct === 'string') return direct;
  const cause = (error as { cause?: { code?: unknown } })?.cause;
  return typeof cause?.code === 'string' ? cause.code : null;
}

/** Host only — the path can carry a signed token that must not be logged. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 60);
  }
}

export function registerNetIpc(): void {
  ipcMain.handle('net:fetch', async (_event, req: NetRequest): Promise<NetResult> => {
    try {
      return { ok: true, ...(await handleFetch(req)) };
    } catch (error) {
      const code = errorCode(error);
      // ONE line per failure, with the host and the cause. This is the only place
      // the reason a request died survives: the renderer treats it as an ordinary
      // fetch rejection and the app's own logs are stripped from a release build.
      console.log(
        `[net] ${(req.method ?? 'GET').toUpperCase()} ${hostOf(req.url)} failed: ${code ?? String(error)}`
      );
      return {
        ok: false,
        code,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  });
  ipcMain.on('net:abort', (_event, id: string) => {
    controllers.get(id)?.abort();
    controllers.delete(id);
  });
}

export { NULL_BODY_STATUS };
