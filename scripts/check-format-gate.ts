/**
 * Manga and light novels are refused with a sentence, not a navigation.
 *
 * AniList is one database: relations, search results and "source" links cross
 * from anime into MANGA / NOVEL freely, and the detail screen those taps used to
 * open is an ANIME screen — it asks the extensions for episode sources, gets
 * none, and ends in a failure card for a title this app was never going to play.
 * The report was "clicking manga or light novel should say it is not supported".
 *
 * Two halves have to hold, and neither is visible in a typecheck:
 *
 *   1. THE DECISION. `isWatchable` refuses exactly the three formats with no
 *      video behind them (MANGA, NOVEL, ONE_SHOT) and ALLOWS anything it does
 *      not recognise — unknown must never mean "refuse", because a wrong refusal
 *      hides a working title.
 *
 *   2. THE PLACES IT IS APPLIED. A gate that exists but is bypassed by one card
 *      is worse than none: the tile still navigates, and now the code also
 *      claims it does not. So the cards are read and their press/press-in
 *      handlers are asserted, in both the clean and framed variants.
 *
 * Offline: reads the modules and the component sources, no device, no network.
 * Run with:  npx tsx scripts/check-format-gate.ts
 */

import { isWatchable, unsupportedMessage } from '../lib/media/support';

declare const require: (id: string) => {
  readFileSync(path: string, encoding: 'utf8'): string;
};
const { readFileSync } = require('node:fs');

declare const process: { cwd(): string; exit(code: number): never };

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(`${ROOT}/${rel}`, 'utf8');

let failures = 0;
function check(name: string, pass: boolean, detail = '') {
  if (pass) {
    console.log(`  pass  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` \u2014 ${detail}` : ''}`);
  }
}

console.log('\n[what can be played]');

check('MANGA is refused', isWatchable('MANGA') === false);
check('NOVEL (light novel) is refused', isWatchable('NOVEL') === false);
check('ONE_SHOT is refused', isWatchable('ONE_SHOT') === false);
check(
  'every video format is allowed',
  ['TV', 'TV_SHORT', 'MOVIE', 'OVA', 'ONA', 'SPECIAL', 'MUSIC'].every((f) => isWatchable(f))
);
check(
  'a missing format is allowed: unknown must not mean refuse',
  isWatchable(null) && isWatchable(undefined)
);
check(
  'a format this app has never seen is allowed',
  isWatchable('SOMETHING_NEW') === true
);

console.log('\n[what it says]');
{
  const manga = unsupportedMessage('MANGA');
  const novel = unsupportedMessage('NOVEL');
  check(
    'the manga sentence names what was tapped and what the app does instead',
    /manga/i.test(manga) && /anime/i.test(manga),
    manga
  );
  check(
    'the light novel sentence is its own, not the manga one',
    /light novel/i.test(novel) && novel !== manga,
    novel
  );
  check(
    'there is a fallback sentence for a refusal with no format',
    unsupportedMessage(null).length > 0
  );
}

console.log('\n[where it is applied]');
{
  const card = read('components/anime/PosterCard.tsx');
  const row = read('components/anime/MediaRow.tsx');

  // Both variants of the card (clean and framed) must go through the gate.
  check(
    'the poster card refuses on press, in both of its variants',
    (card.match(/openIfWatchable\(media, \(\) => onPress\(media\)\)/g) ?? []).length === 2,
    `${(card.match(/openIfWatchable\(/g) ?? []).length} gated press handlers`
  );
  check(
    'the poster card warns only for titles it may open',
    (card.match(/warmIfWatchable\(media\)/g) ?? []).length === 2
  );
  check(
    'the poster card no longer prefetches unconditionally',
    !/prefetchAnime\(media\.id\)/.test(card),
    'an unconditional warm spends a request on a title the tap will refuse'
  );
  check('the episode row refuses on press', /openIfWatchable\(media, \(\) => onPress\(media\)\)/.test(row));
  check('the episode row warns only for titles it may open', /warmIfWatchable\(media\)/.test(row));

  const omnibox = read('components/nav/SearchOmnibox.tsx');
  check(
    'a search result is gated, and a refusal leaves the bar open',
    /openIfWatchable\(m, \(\) => \{[\s\S]{0,120}?dismiss\(\)/.test(omnibox),
    'closing the field on a refusal would hide the results being chosen from'
  );

  const sheet = read('components/ui/CharacterSheet.tsx');
  check(
    'a character\u2019s manga role is gated, and a refusal leaves the sheet open',
    /openIfWatchable\(m, \(\) => \{[\s\S]{0,320}?onOpen\(\)/.test(sheet)
  );

  const layout = read('app/_layout.tsx');
  check(
    'the toast host is mounted once, above the Stack',
    /<ToastHost \/>/.test(layout) && /from '@\/components\/ui\/ToastHost'/.test(layout)
  );

  // The rules must be able to fail: the old, ungated press handler.
  const OLD = 'onPress={() => onPress(media)}';
  check(
    'MUTATION: the old unguarded press handler would FAIL the card rule',
    !/openIfWatchable\(media, \(\) => onPress\(media\)\)/.test(OLD)
  );
}

console.log(
  failures
    ? `\n${failures} failed\n`
    : '\nall passed \u2014 manga, light novels and one-shots are refused with an explaining sentence wherever a title can be tapped, unknown formats still open, and no card spends a prefetch on a title it is about to refuse\n'
);
process.exit(failures ? 1 : 0);
