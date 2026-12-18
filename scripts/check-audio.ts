/**
 * SUB / DUB, driven as the REAL modules.
 *
 * The feature rests on two promises, and both are cheap to break silently:
 *
 *   1. A resolve is ONE language. A dub request must never be answered with a
 *      sub row (that plays the wrong audio), and an untagged row must keep
 *      meaning sub (every old extension omits the field).
 *   2. The cache is keyed by language too. Sub and dub are different URLs; a
 *      shared cache row would hand the player the wrong stream after a switch.
 *
 * `lib/extensions/audio.ts` holds the pure rules and
 * `lib/player/resolveCache.ts` the store, both importable under tsx.
 */
import type { WatchSource } from '../lib/extensions/types';
import {
  audioOf,
  isAbsenceReason,
  noSourcesMessage,
  partitionByAudio,
} from '../lib/extensions/audio';
import { BLOCKED_NETWORK_MESSAGE } from '../lib/player/failure';
import {
  CACHE_MAX_ENTRIES,
  DUB_ABSENCE_TTL_MS,
  clearResolveCache,
  dropResolveCache,
  readDubAbsence,
  readResolveCache,
  resolveCacheSize,
  writeDubAbsence,
  writeResolveCache,
} from '../lib/player/resolveCache';
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

let passed = 0;
let failed = 0;

function check(name: string, got: unknown, want: unknown): void {
  const same = JSON.stringify(got) === JSON.stringify(want);
  if (same) {
    passed++;
    console.log(`  ok    ${name}`);
  } else {
    failed++;
    console.error(`  ✗ ${name}\n      got:  ${JSON.stringify(got)}\n      want: ${JSON.stringify(want)}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const row = (url: string, audio?: 'sub' | 'dub'): WatchSource => ({
  url,
  container: 'hls',
  ...(audio ? { audio } : {}),
});

const T0 = 1_000_000;

section('1. Absent means sub, forever');

check('nothing at all is sub', audioOf(undefined), 'sub');
check('null is sub', audioOf(null), 'sub');
check('an old row with no tag is sub', audioOf(row('https://a/1.m3u8').audio), 'sub');
check('the dub tag survives', audioOf('dub'), 'dub');
check('junk is sub, not a crash', audioOf({ audio: 'dub' }), 'sub');

section('2. A resolve is one language — rows are partitioned, never merged');

{
  const mixed = [row('https://a/sub.m3u8'), row('https://a/dub.m3u8', 'dub'), row('https://a/s2.m3u8', 'sub')];

  const sub = partitionByAudio(mixed, 'sub');
  check('sub keeps the untagged and the tagged sub rows', sub.rows.map((r) => r.url), [
    'https://a/sub.m3u8',
    'https://a/s2.m3u8',
  ]);
  check('sub saw rows of the other language', sub.hadOther, true);
  check('every kept row is tagged', sub.rows.every((r) => r.audio === 'sub'), true);

  const dub = partitionByAudio(mixed, 'dub');
  check('dub keeps ONLY dub rows', dub.rows.map((r) => r.url), ['https://a/dub.m3u8']);
  check('a dub row is tagged dub', dub.rows[0].audio, 'dub');

  const none = partitionByAudio([row('https://a/sub.m3u8')], 'dub');
  check('no dub rows is an empty list, not a sub row', none.rows, []);
  check('and it says the provider had something else', none.hadOther, true);

  check('the input is not mutated', mixed[0].audio, undefined);
}

section('3. "No dub" is an answer; a blocked network is not');

check('no dub is an absence', isAbsenceReason('no dub'), true);
check('no sources is an absence', isAbsenceReason('no sources'), true);
check('a timeout is not', isAbsenceReason('timeout'), false);
check('a 403 is not', isAbsenceReason('blocked'), false);

check(
  'a show with no dub says so, politely',
  noSourcesMessage('dub', [{ id: 'filmu', reason: 'no dub' }]),
  'No dub for this episode yet.'
);
check(
  'all-absent providers still say not dubbed',
  noSourcesMessage('dub', [
    { id: 'filmu', reason: 'no dub' },
    { id: 'mega', reason: 'no mapping' },
  ]),
  'No dub for this episode yet.'
);
check(
  'a blocked dub request reports the network, not "no dub"',
  noSourcesMessage('dub', [{ id: 'filmu', reason: 'network blocked' }]),
  BLOCKED_NETWORK_MESSAGE
);
check(
  'sub is unchanged: the usual sentence',
  noSourcesMessage('sub', [{ id: 'filmu', reason: 'no sources' }]),
  'No extension could resolve this episode'
);

section('4. The cache is keyed by language');

{
  clearResolveCache();
  writeResolveCache(7, 3, [row('https://a/sub.m3u8')], [], 'sub', T0);
  writeResolveCache(7, 3, [row('https://a/dub.m3u8', 'dub')], [], 'dub', T0);

  check('two languages are two entries', resolveCacheSize(), 2);
  check(
    'sub answers sub',
    readResolveCache(7, 3, 'sub', T0 + 1)?.sources[0].url,
    'https://a/sub.m3u8'
  );
  check(
    'dub answers dub',
    readResolveCache(7, 3, 'dub', T0 + 1)?.sources[0].url,
    'https://a/dub.m3u8'
  );
  check(
    'the default read is sub',
    readResolveCache(7, 3, undefined, T0 + 1)?.sources[0].url,
    'https://a/sub.m3u8'
  );

  writeResolveCache(7, 3, [row('https://a/dub2.m3u8', 'dub')], [], 'dub', T0 + 2);
  check(
    'rewriting dub leaves sub alone',
    readResolveCache(7, 3, 'sub', T0 + 3)?.sources[0].url,
    'https://a/sub.m3u8'
  );
  check(
    'and replaces dub',
    readResolveCache(7, 3, 'dub', T0 + 3)?.sources[0].url,
    'https://a/dub2.m3u8'
  );

  dropResolveCache(7, 3);
  check('a drop forgets EVERY language', resolveCacheSize(), 0);
  check('sub is gone', readResolveCache(7, 3, 'sub', T0 + 4), null);
  check('dub is gone', readResolveCache(7, 3, 'dub', T0 + 4), null);
}

section('5. The LRU still bounds both languages');

{
  clearResolveCache();
  for (let ep = 1; ep <= CACHE_MAX_ENTRIES; ep++) {
    writeResolveCache(1, ep, [row(`https://a/${ep}.m3u8`)], [], ep % 2 ? 'sub' : 'dub', T0 + ep);
  }
  check('the cap counts language variants together', resolveCacheSize(), CACHE_MAX_ENTRIES);
  writeResolveCache(1, 99, [row('https://a/99.m3u8')], [], 'sub', T0 + 100);
  check('one more evicts exactly one', resolveCacheSize(), CACHE_MAX_ENTRIES);
  check('and it was the least recently used', readResolveCache(1, 1, 'sub', T0 + 101), null);
}

section('6. A known "no dub" is remembered, so tapping again cannot spam');

{
  clearResolveCache();
  check('nothing remembered yet', readDubAbsence(7, 3, T0), null);
  writeDubAbsence(7, 3, 'No dub for this episode yet.', T0);
  check('the sentence comes back', readDubAbsence(7, 3, T0 + 1), 'No dub for this episode yet.');
  check('another episode is untouched', readDubAbsence(7, 4, T0 + 1), null);
  check('sub cache is untouched', readResolveCache(7, 3, 'sub', T0 + 1), null);
  check('it expires after the TTL', readDubAbsence(7, 3, T0 + DUB_ABSENCE_TTL_MS + 1), null);

  writeDubAbsence(7, 3, 'No dub for this episode yet.', T0);
  dropResolveCache(7, 3);
  check('dropping the episode forgets it in every language', readDubAbsence(7, 3, T0 + 1), null);

  writeDubAbsence(8, 1, 'No dub for this episode yet.', T0);
  clearResolveCache();
  check('a full clear forgets it too', readDubAbsence(8, 1, T0 + 1), null);
}

section('6b. A positive dub resolve supersedes a remembered "no dub"');

{
  clearResolveCache();
  // The absence is read BEFORE the list cache by the player's load, so a dub
  // that exists but was briefly unreachable would keep answering "no dub" for
  // the whole TTL unless the real list clears it.
  writeDubAbsence(9, 1, 'No dub for this episode yet.', T0);
  writeResolveCache(9, 1, [row('https://a/dub3.m3u8', 'dub')], [], 'dub', T0 + 1);
  check('the list landed', readResolveCache(9, 1, 'dub', T0 + 2)?.sources[0].url, 'https://a/dub3.m3u8');
  check('the stale absence is gone', readDubAbsence(9, 1, T0 + 2), null);

  writeDubAbsence(9, 2, 'No dub for this episode yet.', T0);
  writeResolveCache(9, 2, [row('https://a/sub3.m3u8')], [], 'sub', T0 + 1);
  check('a sub write leaves the absence alone', readDubAbsence(9, 2, T0 + 2), 'No dub for this episode yet.');
}

section('7. Every extension/tool carries the language through (static)');

{
  const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
  const gotakuTool = src('lib/extensions/tools/gotaku.ts');
  const anikotoTool = src('lib/extensions/tools/anikoto.ts');
  const zokoTool = src('lib/extensions/tools/zoko.ts');
  const filmuTool = src('lib/extensions/tools/filmu.ts');
  const filmuExt = src('lib/extensions/filmu/index.ts');
  const toolsIndex = src('lib/extensions/tools/index.ts');
  const zokoExt = src('lib/extensions/zoko/index.ts');
  const engine = src('lib/extensions/loader/engine.ts');
  const steps = src('lib/extensions/loader/steps.ts');
  const chrome = src('components/player/fullscreen/Chrome.tsx');
  const screen = src('components/player/fullscreen/PlayerScreen.tsx');

  const ok = (name: string, pass: boolean) => check(name, pass, true);
  ok('gotaku tool keeps the audio tag', /audio: s\.audio/.test(gotakuTool));
  ok('anikoto tool keeps the audio tag', /audio: s\.audio/.test(anikotoTool));
  ok('zoko tool keeps the audio tag', /audio: s\.audio/.test(zokoTool));
  ok('filmu tool returns an empty dub answer', /hint\?\.audio === 'dub'\) return \[\]/.test(filmuTool));
  ok('filmu refuses a dub lookup with no session', /no session for dub lookup/.test(filmuExt));
  ok('zoko reports an undecodable player page', /parseError/.test(zokoExt));
  ok(
    'engine tags dub outside embed only when the manifest opts in',
    /audio: r\.audioFromRequest && vars\.audio === 'dub'/.test(engine)
  );
  ok('engine treats an empty dub embed as an answer', /embed returned no sources/.test(engine));
  ok(
    'player resets dubState after a retryable failure',
    (screen.match(/setDubState\('unknown'\)/g) ?? []).length >= 3
  );
  ok(
    'player cancels an in-flight audio switch on episode change',
    /audioTicketRef\.current \+= 1/.test(screen)
  );
  ok('anipm-flow wrapper forwards the hint', /anipmFlow\(anilistId, ep, idMal, hint\)/.test(toolsIndex));
  ok('zoko-flow wrapper forwards the hint', /zokoFlow\(anilistId, ep, idMal, hint\)/.test(toolsIndex));
  ok('zoko asks for the dub stream path', /\/\$\{lang\}/.test(zokoExt) && /'dub' : 'sub'/.test(zokoExt));
  ok('engine supports a language section in steps', /emptySection/.test(engine) && /step\.section/.test(steps));
  ok('engine only tags a requested dub when the manifest opts in', /audioFromRequest/.test(engine));
  ok('engine treats an empty dub transform as an answer', /vars\.audio === 'dub'\) return \[\]/.test(engine));
  ok('the bottom bar has no mute button', !/onMute/.test(chrome) && !/accessibilityLabel=\{muted \? 'Unmute' : 'Mute'\}/.test(chrome));
  ok('the audio chip uses the speaker icon', /icon="volumeOn"[\s\S]{0,120}label=\{audioLabel\}/.test(chrome));
  ok('player checks dub lazily with a cooldown', /DUB_RETRY_COOLDOWN_MS/.test(screen) && /LAZY DUB CHECK/.test(screen));
  ok('background dub check asks only dub-capable providers', /capabilities\?\.dub === true/.test(screen));
  ok(
    'dub check label is capped, not stuck',
    /DUB_CHECK_LABEL_MS = 6000/.test(src('lib/player/resolveCache.ts')) && /DUB_CHECK_LABEL_MS/.test(screen)
  );
  ok('dub check and tap share one in-flight resolve', /audioResolvesRef/.test(screen) && /if \(running\) return running/.test(screen));
  ok(
    'in-flight audio resolves are keyed by anime, episode and language',
    /\$\{animeId\}:\$\{targetEp\}:\$\{lang\}/.test(screen)
  );
  ok(
    'an audio switch is fenced like an episode switch',
    /audioSwitchRef\.current = true/.test(screen) &&
      /mediaSwitchRef\.current = true/.test(screen) &&
      /setReloadNonce\(\(n\) => n \+ 1\)/.test(screen)
  );
  ok(
    'the source effect skips the disk cache for an audio switch too',
    /const audioSwitch = audioSwitchRef\.current/.test(screen) && /!audioSwitch &&/.test(screen)
  );
  ok(
    'an audio switch keeps the subtitles the episode already had',
    /audioSwitch && prev\.length/.test(screen)
  );
  ok(
    'tapping the playing language cancels an in-flight switch',
    /audioBusyRef\.current !== next/.test(screen) &&
      /dubCheckTimerRef\.current = null/.test(screen)
  );
  ok(
    'a blocked or cooled-down tap says why instead of dying silently',
    /Still loading this episode/.test(screen) && /Just checked — try again in a moment\./.test(screen)
  );
  ok(
    'the background dub check carries its own ticket and timer',
    /dubCheckTicketRef\.current \+= 1/.test(screen) &&
      /ticket !== dubCheckTicketRef\.current/.test(screen) &&
      /dubCheckTimerRef/.test(screen)
  );
  ok(
    'registry reports the first matching row early without changing the list',
    /notifyFirst/.test(src('lib/extensions/registry.ts')) && /onFirst\?: \(\) => void/.test(src('lib/extensions/registry.ts'))
  );
  for (const id of ['hianime', 'animekai', 'anisuge']) {
    const mf = JSON.parse(src(`extensions/${id}.json`));
    ok(`${id} manifest declares dub`, mf.capabilities?.dub === true);
    ok(
      `${id} manifest slices the requested language bucket`,
      mf.resolve?.steps?.some((s: any) => typeof s.section === 'string') === true
    );
    ok(`${id} manifest opts into audioFromRequest`, mf.resolve?.audioFromRequest === true);
  }
}

console.log(`\n${passed}/${passed + failed} checks passed`);
if (failed) process.exitCode = 1;
