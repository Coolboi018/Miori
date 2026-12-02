/**
 * The two sheets cost one request when open and NOTHING when closed — and the
 * detail page's relations and cast cost none at all.
 *
 * Both sheet hosts are mounted at the root for the whole session (`ListSheetHost`,
 * `CharacterSheetHost`), which is what makes them cheap to use from anywhere and
 * expensive to get wrong: a query that is enabled unconditionally there is a
 * request per app lifetime, per title long-pressed, per portrait tapped. The
 * gating is one boolean in each and it is invisible in review.
 *
 * The other half is the detail page, where the expensive-looking things are free:
 * `relations` and the eight `characters` are aliases INSIDE `DETAIL_QUERY`, so
 * opening the Relations or Cast tab is a render, not a fetch. The one thing that
 * does cost a request — a portrait opening the character sheet — is gated in
 * `CharacterSheet` and consolidated to ONE document for signed-in visitors
 * (`characterMe` carries the flag), not two.
 *
 * Offline: reads the sources. Run with:  npx tsx scripts/check-sheet-requests.ts
 */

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

console.log('\n[the character sheet]');
{
  const sheet = read('components/ui/CharacterSheet.tsx');
  const host = read('components/ui/CharacterSheetHost.tsx');

  check(
    'a closed sheet fires nothing: the public query is gated on `visible`',
    /enabled: visible && target != null && !signedIn/.test(sheet)
  );
  check(
    '…and so is the signed-in one',
    /enabled: visible && target != null && signedIn/.test(sheet)
  );
  check(
    'the host mounts it with `visible={target != null}`, so "closed" is real',
    /visible=\{target != null\}/.test(host)
  );
  check(
    'a signed-in sheet is ONE request (detail + favourite together), not two',
    /useCharacterSignedIn\(/.test(sheet) && !/useCharacterFavourite\(/.test(sheet),
    'a second flag query would double the cost of the most-tapped surface'
  );
  check(
    'the signed-in payload ages like the public one',
    /staleTime: 10 \* 60_000/.test(read('lib/query/characterFavourites.ts')),
    'a shorter window re-requested text that cannot change'
  );

  // The rule must be able to fail: the ungated call.
  const UNGATED = 'const publicChar = useCharacter(target?.id ?? 0);';
  check(
    'MUTATION: an ungated `useCharacter` would FAIL the first rule',
    !/enabled: visible && target != null && !signedIn/.test(UNGATED)
  );
}

console.log('\n[the list sheet]');
{
  const host = read('components/ui/ListSheetHost.tsx');
  check(
    'the entry query is off with no target and no account',
    /useListEntry\(id, target != null && signedIn\)/.test(host),
    'a signed-out long-press must not fire a 401 per press'
  );
  check(
    "it shares the detail page's key, so opening the sheet on a title already on screen costs nothing",
    /useListEntry\(id,/.test(host) && /qk\.listEntry\(id\)/.test(read('lib/query/listEntries.ts'))
  );
}

console.log('\n[the detail page: relations and cast]');
{
  const detail = read('app/anime/[id].tsx');
  const rail = read('components/anime/MediaRail.tsx');

  check(
    'relations come from the ONE detail payload, not a fetch of their own',
    /media\.relations\.map\(\(r\) => r\.media\)/.test(detail) &&
      !/fetchRelations|fetchRelationMedia/.test(detail)
  );
  check(
    'the cast strip comes from the same payload',
    !/fetchCharacters\(/.test(detail),
    'a per-tab cast request would be a second document for data already in hand'
  );
  check(
    'the only two AniList reads on the page are the detail and the list entry',
    (detail.match(/useMediaDetail\(|useListEntry\(/g) ?? []).length === 2
  );
  check(
    'the relations rail draws PosterCard, so a manga relation is refused on tap',
    /<PosterCard/.test(rail) && /openIfWatchable/.test(read('components/anime/PosterCard.tsx'))
  );
  check(
    'the full cast page is a query, with its own longer window',
    /useCharacters\(/.test(read('app/anime/[id]/characters.tsx')) &&
      /staleTime: 10 \* 60_000/.test(read('lib/query/hooks.ts'))
  );
}

console.log(
  failures
    ? `\n${failures} failed\n`
    : '\nall passed \u2014 both sheets are free when closed, the character sheet is one request when open, the list sheet shares the detail page\u2019s entry key, and the detail page\u2019s relations and cast cost no request at all\n'
);
process.exit(failures ? 1 : 0);
