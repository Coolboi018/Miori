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
  clearResolveCache,
  dropResolveCache,
  readResolveCache,
  resolveCacheSize,
  writeResolveCache,
} from '../lib/player/resolveCache';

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

console.log(`\n${passed}/${passed + failed} checks passed`);
if (failed) process.exitCode = 1;
