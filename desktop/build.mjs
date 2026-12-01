// Builds the Electron main + preload bundles.
//
// WHY ESBUILD AND NOT TSC. `tsc` would emit one .js per .ts and require the
// relative imports to line up at runtime; esbuild emits two self-contained CJS
// files and is a single prebuilt binary. That matters here: the whole point of
// this port is that it needs no Rust, no C++ and no Visual Studio build tools.
//
// `electron` stays external because it is provided by the runtime, not bundled.

import { build } from 'esbuild';

const packaged = process.env.MIORI_PACKAGE === '1';

await build({
  entryPoints: ['src/main.ts', 'src/preload.ts'],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  // CJS, because a sandboxless preload must be CommonJS and Electron's main
  // process entry in package.json is loaded as CJS.
  format: 'cjs',
  external: ['electron'],
  // Source maps are a dev aid and would ship inside the installer otherwise.
  sourcemap: !packaged,
  logLevel: 'info',
});

// The playback probe is built only on demand (`MIORI_PROBE=1 node build.mjs`).
// It bundles hls.js and the fetch loader into one script the smoke run injects,
// so the REAL loader and the REAL proxy are exercised, not a stand-in.
if (process.env.MIORI_PROBE === '1') {
  await build({
    entryPoints: ['probe/entry.ts'],
    outfile: 'web/_probe.js',
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
    logLevel: 'info',
  });
}
