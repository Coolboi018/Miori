// App-side localhost server for the Gotaku relay.
//
// Uses react-native-nitro-http-server (Rust HTTP server with a Node-like API,
// auto-restart after backgrounding). It is required lazily so check scripts
// and the extensions parity test can import the extension module on Node
// without loading the native module.

import { GotakuProxy, type GotakuStreamInput } from './proxy';

export interface GotakuServerHandle {
  proxy: GotakuProxy;
  port: number;
  origin: string;
}

let handle: GotakuServerHandle | null = null;
let starting: Promise<GotakuServerHandle> | null = null;

async function startServer(): Promise<GotakuServerHandle> {
  const mod = require('react-native-nitro-http-server');
  const HttpServer = mod?.HttpServer;
  if (typeof HttpServer !== 'function') {
    throw new Error('gotaku: local server module unavailable');
  }
  const proxy = new GotakuProxy();
  const server = new HttpServer();
  const port: number = await server.start(
    0,
    async (request: any) => {
      try {
        const method = String(request?.method ?? 'GET').toUpperCase();
        const path = String(request?.path ?? '/');
        const headers =
          request?.headers && typeof request.headers === 'object' ? request.headers : {};
        const out = await proxy.handle(method, path, headers);
        let body: any;
        if (method === 'HEAD' || out.body.length === 0) {
          body = undefined;
        } else {
          // Return an exact ArrayBuffer view for the binary response.
          body = out.body.buffer.slice(
            out.body.byteOffset,
            out.body.byteOffset + out.body.byteLength
          );
        }
        return { statusCode: out.status, headers: out.headers, body };
      } catch (e: any) {
        const text = String(e?.message ?? e ?? 'proxy error');
        return {
          statusCode: 502,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          body: text,
        };
      }
    },
    { host: '127.0.0.1', autoRestart: true }
  );
  if (!port || !(port > 0)) {
    try {
      await server.stop();
    } catch {
      /* ignore */
    }
    throw new Error('gotaku: local server did not start');
  }
  handle = { proxy, port, origin: `http://127.0.0.1:${port}` };
  return handle;
}

export async function ensureGotakuServer(): Promise<GotakuServerHandle> {
  if (handle) return handle;
  if (!starting) {
    starting = startServer()
      .then((h) => {
        starting = null;
        return h;
      })
      .catch((e) => {
        starting = null;
        throw e;
      });
  }
  return starting;
}

/** Register a decrypted stream and return its local HLS master URL. */
export async function addGotakuStream(input: GotakuStreamInput): Promise<{
  streamId: string;
  masterUrl: string;
  origin: string;
}> {
  const h = await ensureGotakuServer();
  const streamId = await h.proxy.addStream(input);
  return { streamId, masterUrl: `${h.origin}/s/${streamId}/master.m3u8`, origin: h.origin };
}

export function gotakuProxyOrigin(): string | null {
  return handle?.origin ?? null;
}

/**
 * Whether this app build can host the local relay.
 *
 * Gotaku streams are served by `react-native-nitro-http-server`, a native
 * module Expo Go does not ship. The manifest tools are registered only when
 * this is true (see `tools/index.ts`), so an Expo Go session SKIPS Gotaku as
 * "needs a newer app" instead of attempting a stream it can never serve.
 *
 * The probe is read-only and lazy:
 *  - `TurboModuleRegistry.get` returns null (it does not throw) when the
 *    native module is absent, which is exactly the Expo Go case.
 *  - The `require` is inside the function because Node check scripts import
 *    this module too; there `react-native` is not loadable and the honest
 *    answer is "no relay".
 */
export function gotakuRelayAvailable(): boolean {
  try {
    const { TurboModuleRegistry } = require('react-native');
    return TurboModuleRegistry?.get?.('NitroModules') != null;
  } catch {
    return false;
  }
}

