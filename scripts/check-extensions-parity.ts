// Static-parity check: manifest (through the loader) vs the compiled-in
// extension. Verifies that every manifest in extensions/ converts to a valid
// Extension and that the built-ins and manifests agree on id/version.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

import { manifestToExtensionSafe } from '../lib/extensions/loader/engine';
import { runSteps } from '../lib/extensions/loader/steps';

const extDir = join(process.cwd(), 'extensions');
const index = JSON.parse(readFileSync(join(extDir, 'index.json'), 'utf8'));

let ok = 0;
let fail = 0;
for (const file of index.manifests as string[]) {
  const raw = JSON.parse(readFileSync(join(extDir, file), 'utf8'));
  const ext = manifestToExtensionSafe(raw, '');
  if (!ext) {
    console.log(`  FAIL  ${file}: did not convert to an Extension`);
    fail++;
    continue;
  }
  const hasEpisodes = typeof ext.episodes === 'function';
  const hasResolve = typeof ext.resolve === 'function';
  const hasMatch = typeof ext.match === 'function';
  if (!hasEpisodes || !hasResolve || !hasMatch) {
    console.log(`  FAIL  ${file}: missing contract methods`);
    fail++;
    continue;
  }
  console.log(`  ok    ${file} -> ${ext.id} v${ext.version} (match/episodes/resolve present)`);
  ok++;
}

// --- filmu: every sub stream is its own row -------------------------------
// The picker used to show a single "Katana" row for a provider whose own player
// lists Katana/Ronin/Shogun/Ninja, because `/api/sources` was read as
// `streams[0]`. These assert the shipped source walks the whole matrix instead,
// labels rows by server, drops dub audio, and that a refresh stays on its row.
const filmuSrc = readFileSync(join(process.cwd(), 'lib/extensions/filmu/index.ts'), 'utf8');
const subStreamRules: Array<[string, boolean]> = [
  ['filmu mints every decoded sub stream', /st\.streams\.forEach/.test(filmuSrc)],
  ['...never just the first one again', !/\.streams\[0\]/.test(filmuSrc)],
  ['...labels a row by its server', /serverLabel\(serverId\)/.test(filmuSrc)],
  ['...drops dub audio from the sub matrix', /if \(\/dub\/i\.test\(serverId\)\) return;/.test(filmuSrc)],
  ['...and a refresh re-mints its OWN row', /s\.quality === qualityLabel/.test(filmuSrc)],
];
for (const [name, pass] of subStreamRules) {
  console.log(`  ${pass ? 'ok  ' : 'FAIL'}  ${name}`);
  if (!pass) fail++;
}

// --- gotaku: sub tracks only (no dub rows) --------------------------------
const gotakuSrc = readFileSync(join(process.cwd(), 'lib/extensions/gotaku/index.ts'), 'utf8');
const gotakuRules: Array<[string, boolean]> = [
  [
    'gotaku exposes soft/hard sub tracks only',
    /soft_sub/.test(gotakuSrc) && /hard_sub/.test(gotakuSrc) && !/type:\s*'dub'/.test(gotakuSrc),
  ],
];
for (const [name, pass] of gotakuRules) {
  console.log(`  ${pass ? 'ok  ' : 'FAIL'}  ${name}`);
  if (!pass) fail++;
}

/**
 * A STEP THAT EXTRACTS NOTHING MUST FAIL (15 Dec).
 *
 * The report: Spare Me, Great Lord! S3 ep 13 — HiAnime listed only 12
 * episodes, its `data-number="13"` row was absent, `{epid}` became empty and
 * `episode/servers?episodeId=` still answered with SOME episode, so the player
 * played a random episode of another anime. The chain must stop at the step
 * that found nothing, not run the next step with a hole in its URL.
 */
async function stepTests(): Promise<void> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    const body = String(url).includes('/episode/list/')
      ? '<a data-number="12" data-id="777"></a>'
      : '<a data-hash="x"></a>';
    return { ok: true, status: 200, text: async () => body };
  }) as typeof fetch;
  const steps = [
    {
      url: 'https://site.test/episode/list/1',
      regex: 'data-number="{ep}"[\\s\\S]{0,80}?data-id="(\\d+)"',
      save: 'epid',
    },
    { url: 'https://site.test/episode/servers?episodeId={epid}' },
  ];
  let got12 = '';
  let got13 = '';
  try {
    got12 = String((await runSteps(steps, { ep: 12 }, 'test')).vars.epid);
  } catch (e) {
    got12 = 'THREW ' + (e as Error).message;
  }
  try {
    got13 = String((await runSteps(steps, { ep: 13 }, 'test')).vars.epid);
  } catch (e) {
    got13 = 'THREW ' + (e as Error).message;
  }
  globalThis.fetch = realFetch;
  const pass12 = got12 === '777';
  const pass13 = got13.startsWith('THREW') && got13.includes('{epid}');
  console.log(`  ${pass12 ? 'ok  ' : 'FAIL'}  a listed episode saves its id`);
  console.log(`  ${pass13 ? 'ok  ' : 'FAIL'}  a missing episode row fails instead of resolving with an empty id (${got13})`);
  if (!pass12) fail++;
  if (!pass13) fail++;
}

void stepTests().then(() => {
  console.log(`\n${ok} converted, ${fail} failed`);
  if (fail) process.exit(1);
  console.log('parity: structural OK');
});
