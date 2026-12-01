// Electron main: window, the `app://` protocol, and IPC wiring.
//
// The renderer is the EXISTING app, exported for web (`npx expo export
// --platform web`). Nothing in app/, components/ or lib/ is copied or rewritten
// — this process only serves those files and answers the four seams.
//
// `app://` rather than `file://` because a file URL gives the page an opaque,
// per-file origin: fetch, localStorage and history routing all behave differently
// from a real origin, and expo-router's client-side navigation needs a stable one.
// No server, no localhost, no network needed to launch.

import { app, BrowserWindow, protocol, net, shell } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { registerAuthIpc } from './auth';
import { registerNetIpc } from './net';
import { registerSecretIpc } from './secret';
import { registerStreamIpc, registerStreamProtocol, STREAM_SCHEME } from './stream';

const APP_SCHEME = 'app';
const APP_HOST = 'miori';

/** Where `expo export --platform web` put the app. Same path in dev and packaged. */
const WEB_ROOT = path.join(app.getAppPath(), 'web');

/** Set to load a dev server instead (HMR). Not used by a packaged build. */
const DEV_URL = process.env.MIORI_DEV_URL;

/** Non-interactive boot check: load, report what rendered, quit. See `runSmokeTest`. */
const SMOKE = process.env.MIORI_SMOKE === '1';

/**
 * `MIORI_DIAG=1`: forward every renderer console line to the terminal.
 *
 * The player's desktop seam logs its own attach/status/error path behind this
 * flag (`lib/player/web/expoVideoWeb.ts`). It is the only way to see WHY a
 * stream was written off — the release export strips the app's `__DEV__` logs,
 * so a failover that has no visible cause leaves no evidence anywhere.
 */
const DIAG = process.env.MIORI_DIAG === '1';

// MUST run before `app.whenReady()`: a scheme registered afterwards is treated
// as an ordinary URL with no fetch/stream privileges.
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: STREAM_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      bypassCSP: true,
    },
  },
]);

/**
 * Serve the static export.
 *
 * `expo export` with `output: "static"` writes one directory per route
 * (`/settings/index.html`), so a trailing slash maps to that index. The final
 * fallback to the root index is what lets an unknown client route hydrate and
 * render expo-router's not-found screen instead of a bare 404 page.
 */
async function handleAppRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  let relative = decodeURIComponent(url.pathname);
  if (relative.endsWith('/')) relative += 'index.html';

  const resolved = path.normalize(path.join(WEB_ROOT, relative));
  // Path traversal guard: a request must stay inside the exported app.
  if (!resolved.startsWith(path.normalize(WEB_ROOT))) {
    return new Response('Forbidden', { status: 403 });
  }

  let target = resolved;
  const exists = (candidate: string): boolean => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  };

  if (!exists(target)) {
    const asIndex = path.join(target, 'index.html');
    if (!path.extname(target) && exists(asIndex)) target = asIndex;
    else if (!path.extname(target) && exists(path.join(WEB_ROOT, 'index.html'))) {
      target = path.join(WEB_ROOT, 'index.html');
    }
  }

  if (!exists(target)) return new Response('Not found', { status: 404 });
  return net.fetch(pathToFileURL(target).toString());
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: '#0b0b10',
    // The app's own chrome is dark in both themes, so the title bar should not
    // flash a light frame before the first paint.
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      // FALSE ON PURPOSE — see preload.ts. The fetch shim has to patch the
      // page's own `window.fetch`, which is impossible from an isolated world.
      // `nodeIntegration` stays false, so page code still has no Node access;
      // the only privileged surface is the explicit `window.miori` object.
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  });

  win.once('ready-to-show', () => win.show());

  // A link that wants a new window is somebody else's site: hand it to the
  // real browser rather than opening a second Chrome window with no preload.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  /**
   * RENDERER ERRORS ARE ALWAYS FORWARDED, warnings only in diagnostics.
   *
   * The release export strips the app's `__DEV__` logs, so a screen that throws
   * leaves the user looking at "Something went wrong" with the reason nowhere —
   * not on screen, not in this terminal. React logs every error a boundary
   * catches through `console.error`, so forwarding error-level messages is the
   * one place the actual stack survives in a packaged build. Warnings (the CSP
   * notice, the Animated native-driver notice) are noise outside DIAG.
   *
   * The event-object form: Electron 45 deprecated the positional
   * `(event, level, line, source)` arguments and prints a warning for them.
   */
  win.webContents.on('console-message', (event) => {
    if (DIAG || event.level === 'warning' || event.level === 'error') {
      console.log(`[renderer:${event.level}] ${event.message}`);
    }
  });
  if (SMOKE) {
    win.webContents.on('did-fail-load', (_event, code, description, url) => {
      console.log(`SMOKE_FAIL_LOAD ${code} ${description} ${url}`);
    });
    win.webContents.once('did-finish-load', () => void runSmokeTest(win));
  }

  // `MIORI_ROUTE=/watch/<id>/<ep>` opens that screen directly, for a
  // diagnostics run — the player only logs something with a player on screen,
  // and clicking through to one is not something this process can do for itself.
  const rawRoute = SMOKE || DIAG ? (process.env.MIORI_ROUTE ?? '') : '';
  // A leading slash is normalised away: Git Bash rewrites `/watch/...` into a
  // Windows path (`C:/watch/...`) before Electron ever sees it, which parses as
  // the host `mioric`.
  const route = rawRoute ? `/${rawRoute.replace(/^[A-Za-z]:/, '').replace(/^\/+/, '')}` : '/';
  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadURL(`${APP_SCHEME}://${APP_HOST}${route}`);

  return win;
}

/**
 * Boot gate, non-interactive.
 *
 * Renders are async: the first paint is the splash, and the home rails arrive
 * after AniList answers. So this waits, then reports what the DOM actually
 * contains — a blank `app://` window and a working one are otherwise identical
 * from the outside, and "the process started" proves nothing.
 */
async function runSmokeTest(win: BrowserWindow): Promise<void> {
  const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    // A diagnostics run watches real playback, which needs the resolve and the
    // first segments — nine seconds is only enough for the home rails.
    await wait(DIAG ? 45_000 : 9_000);

    // `MIORI_SHOT=<path>` saves what the window actually shows. A player that
    // renders a 2cm picture in the corner of a black box is invisible to every
    // DOM assertion in this function.
    const shot = process.env.MIORI_SHOT;
    if (shot) {
      const image = await win.webContents.capturePage();
      fs.writeFileSync(shot, image.toPNG());
      console.log('SMOKE_SHOT ' + shot);
    }
    // `MIORI_EVAL=<file.js>`: run a snippet in the page and print what it saw.
    // A desktop-only seam (images not draggable, rails scrolling on drag) has no
    // network evidence either way, so this is how it gets checked.
    const evalFile = process.env.MIORI_EVAL;
    if (evalFile) {
      const source = fs.readFileSync(evalFile, 'utf8');
      const result = await win.webContents
        .executeJavaScript(source)
        .catch((error: unknown) => ({ error: String(error) }));
      console.log('SMOKE_EVAL ' + JSON.stringify(result));
    }

    const info = await win.webContents.executeJavaScript(`(() => ({
      url: location.href,
      title: document.title,
      textLength: document.body ? document.body.innerText.length : -1,
      text: document.body ? document.body.innerText.replace(/\\s+/g, ' ').slice(0, 700) : '',
      images: document.querySelectorAll('img').length,
      rootChildren: document.getElementById('root') ? document.getElementById('root').childElementCount : -1,
    }))()`);
    console.log('SMOKE_RESULT ' + JSON.stringify(info));
    // The one seam every source depends on: Chromium strips Referer/Origin/UA
    // from a renderer request, so if the bridge is not actually carrying them
    // the app renders beautifully and every scraper 403s. Checked against a
    // host that echoes the request headers back.
    const bridge = await win.webContents.executeJavaScript(`(async () => {
      if (!window.miori) return { ok: false, why: 'no bridge' };
      try {
        const res = await window.fetch('https://httpbin.org/headers', {
          headers: {
            Referer: 'https://probe.example/',
            Origin: 'https://probe.example',
            'User-Agent': 'MioriProbe/1.0',
          },
        });
        const body = await res.text();
        return {
          ok: res.ok,
          status: res.status,
          referer: body.includes('probe.example'),
          userAgent: body.includes('MioriProbe'),
        };
      } catch (e) {
        return { ok: false, error: String(e) };
      }
    })()`);
    console.log('SMOKE_BRIDGE ' + JSON.stringify(bridge));

    // The media proxy: a real HLS master through `miori-stream://`, checking
    // that every URI in it came back rewritten. This is the part of a proxy
    // that breaks silently — the playlist loads fine and then every segment
    // 404s, because a relative URI was resolved against the opaque proxy path.
    // Built as joined lines rather than one template literal: a nested template
    // with escaped newlines is a syntax error waiting to happen, and this runs
    // inside another file's template.
    const proxy = await win.webContents.executeJavaScript(
      [
        '(async () => {',
        '  try {',
        "    const master = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';",
        "    const proxied = await window.miori.stream.proxify(master, { Referer: 'https://mux.dev/' });",
        '    const res = await fetch(proxied);',
        '    const text = await res.text();',
        '    const nl = String.fromCharCode(10);',
        '    const uris = text.split(nl).map(function (l) { return l.trim(); })',
        '      .filter(function (l) { return l.length > 0 && l.charAt(0) !== "#"; });',
        '    const rewritten = uris.filter(function (l) { return l.indexOf("miori-stream://") === 0; });',
        '    return {',
        '      schemeOk: proxied.indexOf("miori-stream://") === 0,',
        '      status: res.status,',
        '      isPlaylist: text.trimStart().indexOf("#EXTM3U") === 0,',
        '      totalUris: uris.length,',
        '      rewrittenUris: rewritten.length,',
        '      sample: rewritten.length > 0 ? rewritten[0].slice(0, 70) : ""',
        '    };',
        '  } catch (e) { return { error: String(e) }; }',
        '})()',
      ].join('\n')
    );
    console.log('SMOKE_PROXY ' + JSON.stringify(proxy));

    // Real playback, through the real loader and the real proxy. Skipped (not
    // faked) when the probe has not been built.
    const probeFile = path.join(WEB_ROOT, '_probe.js');
    if (fs.existsSync(probeFile)) {
      const injected = await win.webContents.executeJavaScript(
        [
          'new Promise(function (resolve) {',
          '  const script = document.createElement("script");',
          '  script.src = "/_probe.js";',
          '  script.onload = function () { resolve(true); };',
          '  script.onerror = function () { resolve(false); };',
          '  document.body.appendChild(script);',
          '})',
        ].join('\n')
      );
      const playback = await win.webContents.executeJavaScript(
        [
          '(async function () {',
          '  if (!window.__mioriProbe) return { error: "probe not loaded" };',
          '  const proxied = await window.miori.stream.proxify(',
          "    'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',",
          "    { Referer: 'https://mux.dev/' }",
          '  );',
          '  return await window.__mioriProbe(proxied);',
          '})()',
        ].join('\n')
      );
      console.log('SMOKE_PLAYBACK ' + JSON.stringify({ injected, playback }));
    }
  } catch (error) {
    console.log('SMOKE_ERROR ' + (error as Error).message);
  } finally {
    app.quit();
  }
}

app.whenReady().then(() => {
  protocol.handle(APP_SCHEME, handleAppRequest);
  registerStreamProtocol();
  registerNetIpc();
  registerSecretIpc();
  registerAuthIpc();
  registerStreamIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  // Windows and Linux convention: closing the last window quits. Kept explicit
  // so the process does not linger after the user closes the window.
  if (process.platform !== 'darwin') app.quit();
});
