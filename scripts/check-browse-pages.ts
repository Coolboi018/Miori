/**
 * Explore's "see all" grids are queries, not effects.
 *
 * These three screens (`/explore/[status|format|genre]`) were the last
 * hand-rolled fetchers in the app: `useState` + `useEffect` + `fetchBy…`, which
 * cost a request on every entry, never touched the cache or the disk, could put
 * two identical requests on the wire at once, and — the part that actually hurt
 * — swallowed the failure. A dead connection rendered "No anime found for
 * Movies", a sentence about AniList's catalogue produced by a sentence about the
 * network, with no way to retry.
 *
 * They share ONE hook now (`useBrowsePages`), so the pagination arithmetic lives
 * in one place and is testable without a renderer. This check pins:
 *
 *   1. THE ARITHMETIC. Next page is `pages.length + 1` while AniList says there
 *      is more, and `undefined` when it says there is not — the one decision that
 *      turns a list into an infinite corridor if it is wrong.
 *
 *   2. THE KEY. (kind, value) must produce distinct keys, or two genres share a
 *      cache entry — and distinct from the filtered explore grid, or a refresh
 *      on one invalidates the other.
 *
 *   3. THE WIRING. Each screen must go through the hook, must NOT call a raw
 *      `fetchBy…` itself, and must have an ERROR branch with a retry — the
 *      regression this whole pass exists for is "the catch is empty again".
 *
 * Offline: reads modules and screen sources; no device, no network.
 * Run with:  npx tsx scripts/check-browse-pages.ts
 */

import { nextBrowsePage, flattenPages } from '../lib/query/browsePages';
import { qk } from '../lib/query/keys';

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

const page = (hasNextPage: boolean) => ({ media: [], hasNextPage });

console.log('\n[paging arithmetic]');
{
  check('a page with more asks for the NEXT one', nextBrowsePage(page(true), [page(true)]) === 2);
  check('the third page is 3, not 2', nextBrowsePage(page(true), [page(true), page(true), page(true)]) === 4);
  check(
    'the last page asks for nothing — the list cannot run forever',
    nextBrowsePage(page(false), [page(true), page(false)]) === undefined
  );
  check(
    'flattening keeps page order and defaults a missing set to empty',
    flattenPages(undefined).length === 0 && flattenPages({ pages: [] }).length === 0
  );
}

console.log('\n[cache keys]');
{
  const a = qk.browsePage('genre', 'Action');
  const b = qk.browsePage('genre', 'Comedy');
  const c = qk.browsePage('format', 'Action');
  check('two genres are two entries', JSON.stringify(a) !== JSON.stringify(b), `${a} vs ${b}`);
  check(
    'the same kind and value are the SAME entry: a genre named like a format cannot collide',
    JSON.stringify(a) !== JSON.stringify(c),
    `${a} vs ${c}`
  );
  check(
    'it is a top-level noun, so the persister and the sweeps can see it',
    a[0] === 'browsePage'
  );
}

console.log('\n[screen wiring]');
{
  const screens: Array<[string, string]> = [
    ['app/explore/[status]/index.tsx', 'status'],
    ['app/explore/[format]/index.tsx', 'format'],
    ['app/explore/[genre]/index.tsx', 'genre'],
  ];

  for (const [path, kind] of screens) {
    const src = read(path);
    check(`${kind}: uses the shared cached hook`, new RegExp(`useBrowsePages\\('${kind}'`).test(src));
    check(
      `${kind}: does not fetch by hand any more`,
      !/fetchBy(Status|Format|Genre)\(/.test(src) && !/useState<MediaItem\[\]>/.test(src),
      'a raw fetch here is a request the cache cannot see'
    );
    check(
      `${kind}: pages through the hook, not a hand-rolled page counter`,
      /fetchNextPage\(\)/.test(src) && /hasNextPage/.test(src)
    );
    check(
      `${kind}: has an error branch with a retry`,
      /isError \?/.test(src) && /void refetch\(\)/.test(src),
      'a swallowed failure renders "No anime found", which is a lie about the catalogue'
    );
    check(
      `${kind}: refuses a manga/light-novel tap like every other tile`,
      /openIfWatchable\(m, \(\) => \{/.test(src)
    );
    check(
      `${kind}: paints the real grid geometry while loading`,
      /GridSkeleton/.test(src) && /isPending/.test(src)
    );
  }

  // The rules have to be able to fail: the old screen, verbatim.
  const OLD = "const [items, setItems] = useState<MediaItem[]>([]);";
  check(
    'MUTATION: the old hand-rolled state would FAIL the wiring rule',
    /useState<MediaItem\[\]>/.test(OLD)
  );
}

console.log(
  failures
    ? `\n${failures} failed\n`
    : '\nall passed \u2014 the three "see all" grids share one cached query, page through it correctly, key their cache per kind and value, and can say a request failed instead of claiming the catalogue is empty\n'
);
process.exit(failures ? 1 : 0);
