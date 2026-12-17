/**
 * ani.zip episode fallback — pure parser rules and static wiring guards.
 *
 * The parser is driven directly (`lib/media/anizipMeta.ts` has no RN imports).
 * The cache module imports AsyncStorage, so its protections are pinned by
 * reading the source, the same way `check-audio.ts` pins its static rules.
 */
import { ANIZIP_MAX_EPISODES, needsAniZip, parseAniZipPayload } from '../lib/media/anizipMeta';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');

let passed = 0;
let failed = 0;

function check(name: string, got: unknown, want: unknown): void {
  if (JSON.stringify(got) === JSON.stringify(want)) {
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

section('1. Parser keeps numbered episodes and the fields the app draws');

{
  const parsed = parseAniZipPayload({
    titles: { en: 'Frieren' },
    images: [
      { coverType: 'Poster', url: 'https://example.test/poster.jpg' },
      { coverType: 'Fanart', url: 'https://example.test/fanart.jpg' },
      { coverType: 'Banner', url: 'https://example.test/banner.jpg' },
    ],
    episodes: {
      '1': {
        title: { ja: '冒険の終わり', en: 'The Journey`s End', 'x-jat': 'Bouken no Owari' },
        image: 'https://artworks.thetvdb.com/banners/ep1.jpg',
        summary: 'First summary',
        overview: 'Overview text',
        runtime: 26,
        length: 30,
      },
      '2': {
        title: { 'x-jat': 'Only Romaji' },
        image: 'http://insecure.example.test/ep2.jpg',
        overview: 'Overview only',
        length: 24,
      },
      S29: { title: { en: 'Special' }, image: 'https://artworks.thetvdb.com/banners/s29.jpg' },
    },
  });
  check('numeric episodes kept, specials skipped', Object.keys(parsed.meta), ['1', '2']);
  check('rows / withArt counts', [parsed.rows, parsed.withArt], [2, 1]);
  check('English title preferred', parsed.meta[1].title, 'The Journey`s End');
  check('romaji fallback title', parsed.meta[2].title, 'Only Romaji');
  check('https still kept', parsed.meta[1].poster, 'https://artworks.thetvdb.com/banners/ep1.jpg');
  check('http still rejected', parsed.meta[2].poster, null);
  check('summary before overview', parsed.meta[1].synopsis, 'First summary');
  check('overview used when no summary', parsed.meta[2].synopsis, 'Overview only');
  check('runtime kept in minutes', parsed.meta[1].length, 26);
  check('length fallback when no runtime', parsed.meta[2].length, 24);
  check('fanart extracted from images', parsed.fanart, 'https://example.test/fanart.jpg');
  check('no fanart is null', parseAniZipPayload({ images: [{ coverType: 'Poster', url: 'https://x/p.jpg' }] }).fanart, null);
  check('http fanart rejected', parseAniZipPayload({ images: [{ coverType: 'Fanart', url: 'http://x/f.jpg' }] }).fanart, null);
}

section('2. Malformed payloads never throw and never invent rows');

{
  check('null', parseAniZipPayload(null).rows, 0);
  check('array', parseAniZipPayload([]).rows, 0);
  check('no episodes map', parseAniZipPayload({ titles: {} }).rows, 0);
  check('episodes is an array', parseAniZipPayload({ episodes: [] }).rows, 0);
  check(
    'bad rows skipped',
    parseAniZipPayload({ episodes: { '0': {}, x: 'nope', '3': null, '4': {} } }).rows,
    0
  );
  check('non-object entries ignored in meta', parseAniZipPayload({ episodes: { '1': {}, '2': { title: { en: 'Two' } } } }).meta[1], undefined);
  const huge: Record<string, unknown> = {};
  for (let i = 1; i <= ANIZIP_MAX_EPISODES + 50; i++) huge[String(i)] = { title: { en: `Ep ${i}` } };
  check('episode count is capped', Object.keys(parseAniZipPayload({ episodes: huge }).meta).length <= ANIZIP_MAX_EPISODES, true);
}

section('3. The fallback is asked for only where Kitsu has no still');

{
  check('no numbers means nothing to ask', needsAniZip([], null), false);
  check('Kitsu total miss asks', needsAniZip([1, 2], null), true);
  check(
    'all visible rows have Kitsu art',
    needsAniZip([1, 2], { 1: { poster: 'https://k/1.jpg' }, 2: { poster: 'https://k/2.jpg' } }),
    false
  );
  check(
    'one visible row without Kitsu art asks',
    needsAniZip([1, 2], { 1: { poster: 'https://k/1.jpg' }, 2: { poster: null } }),
    true
  );
  check(
    'a row Kitsu does not know at all asks',
    needsAniZip([3], { 1: { poster: 'https://k/1.jpg' } }),
    true
  );
}

section('4. Protections and wiring (static)');

{
  const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
  const mod = src('lib/media/anizipEpisodes.ts');
  const kitsu = src('lib/media/kitsuEpisodes.ts');
  const detail = src('app/anime/[id].tsx');
  const player =
    src('components/player/fullscreen/PlayerScreen.tsx') +
    src('components/player/fullscreen/hooks/useEpisodeMeta.ts');
  const data = src('app/settings/data.tsx');
  const ok = (name: string, pass: boolean) => check(name, pass, true);

  ok('one request per title is cached for a day', /TTL_MS = 24 \* 60 \* 60_000/.test(mod));
  ok('requests are spaced by a minimum gap', /MIN_GAP_MS = 1_200/.test(mod) && /const wait = MIN_GAP_MS/.test(mod));
  ok('single flight per title', /inflight\.get\(anilistId\)/.test(mod) && /inflight\.set\(anilistId, job\)/.test(mod));
  ok('hard deadline rejects on its own', /Promise\.race\(\[run\(ctrl\.signal\), deadline\]\)/.test(mod));
  ok('body size ceiling before parse', /MAX_BODY_CHARS/.test(mod) && /text\.length > MAX_BODY_CHARS/.test(mod));
  ok('429 and 503 pause the provider', /res\.status === 429 \|\| res\.status === 503/.test(mod) && /pauseAll\(res\)/.test(mod));
  ok('Retry-After is capped', /MAX_PAUSE_MS = 5 \* 60_000/.test(mod) && /Math\.min\(secs \* 1000, MAX_PAUSE_MS\)/.test(mod));
  ok('a failed title cools down', /TITLE_COOLDOWN_MS = 60_000/.test(mod) && /cooldownUntil\.set\(anilistId/.test(mod));
  ok('404 is remembered without wiping old art', /res\.status === 404/.test(mod) && /!cache\.has\(anilistId\)/.test(mod));
  ok('disk cap evicts oldest first', /CACHE_MAX = 120/.test(mod) && /cache\.size > CACHE_MAX/.test(mod));
  ok('clear button wipes ani.zip too', /clearAniZipEpisodeCache/.test(data));
  ok('merge order is Kitsu then ani.zip then source', /m\?\.poster \?\? f\?\.poster \?\? e\.poster \?\? null/.test(kitsu));
  ok('details page merges ani.zip as third arg', /peekAniZipEpisodes\(animeId\)/.test(detail) && /mergeKitsuMeta\(shown, peekKitsuEpisodes\(animeId\), peekAniZipEpisodes\(animeId\)\)/.test(detail));
  ok('details page asks only after Kitsu and only when needed', /needsAniZip\(nums, peekKitsuEpisodes\(animeId\)\)/.test(detail));
  ok('player merges ani.zip as third arg', /peekAniZipEpisodes\(animeId\)/.test(player));
  ok('player visible list asks only when needed', /needsAniZip\(nums, peekKitsuEpisodes\(animeId\)\)/.test(player));
  ok('rate status is exported and counts requests', /export function anizipRateStatus\(\): KitsuRateStatus/.test(mod) && /noteSent\(\)/.test(mod));
  ok('last outcome records success and failures', /lastOutcome = `ok · \$\{parsed\.rows\}/.test(mod) && /lastOutcome = 'request failed'/.test(mod));
  ok('data screen shows the ani.zip row', /label="ani\.zip requests"/.test(data) && /setAnizip\(anizipRateStatus\(\)\)/.test(data));
  ok('artwork is cached with the title', /peekAniZipArt/.test(mod) && /art: \{ fanart: parsed\.fanart \}/.test(mod) && /art: e\.art/.test(mod));
  ok('details header falls back banner -> fanart -> poster', /media\.bannerImage \|\| peekAniZipArt\(animeId\)\?\.fanart \|\| media\.coverImage\?\.extraLarge/.test(detail));
  ok(
    'details asks ani.zip for missing banner art',
    /needsBannerArt/.test(detail) &&
      /headerBannerMissing && !peekAniZipArt\(animeId\)\?\.fanart/.test(detail) &&
      /media != null && !media\.bannerImage/.test(detail)
  );
}

console.log(`\n${passed}/${passed + failed} checks passed`);
if (failed) process.exitCode = 1;
