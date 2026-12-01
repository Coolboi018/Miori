// An hls.js loader that uses `fetch` instead of XHR.
//
// WHY NOT THE DEFAULT LOADER. hls.js ships an XHR-based loader, and XHR to a
// privileged custom scheme (`miori-stream://`) is not reliable: what
// `registerSchemesAsPrivileged` grants is `supportFetchAPI`, which is exactly
// the fetch path and nothing else. So every playlist and segment hls.js asks
// for would fail on a scheme that works fine from `fetch`.
//
// This loader is deliberately simple — fetch the whole resource, then hand it
// to hls.js. Segments are a few seconds of video, and the media proxy already
// streams them; there is no need for the chunked `onProgress` path here.

export interface FetchLoaderStats {
  aborted: boolean;
  loaded: number;
  retry: number;
  total: number;
  chunkCount: number;
  bwEstimate: number;
  loading: { start: number; first: number; end: number };
  parsing: { start: number; end: number };
  buffering: { start: number; first: number; end: number };
}

function emptyStats(): FetchLoaderStats {
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: 0, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  };
}

/**
 * The subset of hls.js's loader contract this implements.
 *
 * Typed structurally rather than importing hls.js's `Loader` interface so this
 * file has no runtime dependency on hls.js at all — it is pure transport.
 */
interface LoaderContext {
  url: string;
  headers?: Record<string, string>;
  responseType?: string;
}

interface LoaderCallbacks {
  onSuccess: (
    response: { url: string; data: string | ArrayBuffer },
    stats: FetchLoaderStats,
    context: LoaderContext,
    networkDetails: Response
  ) => void;
  onError: (
    error: { code: number; text: string },
    context: LoaderContext,
    networkDetails: Response | null,
    stats: FetchLoaderStats
  ) => void;
  onAbort?: (stats: FetchLoaderStats, context: LoaderContext, networkDetails: null) => void;
  onTimeout?: (stats: FetchLoaderStats, context: LoaderContext, networkDetails: null) => void;
}

export class FetchLoader {
  private controller: AbortController | null = null;
  private stats: FetchLoaderStats = emptyStats();

  // hls.js constructs loaders with its own config object; nothing in it is
  // needed here because the proxy already carries the headers the request wants.
  constructor(_config?: unknown) {}

  destroy(): void {
    this.abort();
  }

  abort(): void {
    this.stats.aborted = true;
    this.controller?.abort();
    this.controller = null;
  }

  load(context: LoaderContext, _config: unknown, callbacks: LoaderCallbacks): void {
    const controller = new AbortController();
    this.controller = controller;
    this.stats = emptyStats();
    this.stats.loading.start = Date.now();

    fetch(context.url, { headers: context.headers, signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const wantsText = context.responseType !== 'arraybuffer';
        const data = wantsText ? await response.text() : await response.arrayBuffer();
        this.stats.loading.first = Date.now();
        this.stats.loading.end = Date.now();
        this.stats.loaded = typeof data === 'string' ? data.length : data.byteLength;
        callbacks.onSuccess(
          { url: response.url || context.url, data },
          this.stats,
          context,
          response
        );
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          callbacks.onAbort?.(this.stats, context, null);
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        // code 0 is hls.js's "no HTTP status" bucket, which is what a network
        // failure is — it lets hls.js apply its own retry/backoff policy.
        callbacks.onError({ code: 0, text: message }, context, null, this.stats);
      });
  }
}
