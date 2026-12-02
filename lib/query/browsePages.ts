// The "see all" grids behind explore's rails — as queries, not effects.
//
// THE THREE SCREENS THIS REPLACES WERE THE LAST HAND-ROLLED FETCHERS IN THE APP,
// and they were all the same file three times: `useState` for items / loading /
// page / hasNextPage, a `useEffect(() => load(1), [load])`, and an `onEndReached`
// that appended the next page by hand. What that cost, in the app's own terms:
//
//   • NO CACHE. Leaving "Airing Now" and coming back was another request for a
//     page that had not changed. The persisted disk cache — the whole reason a
//     cold start paints — could not see them either, so these were the one place
//     a cold open still blocked on the network.
//
//   • NO DE-DUPLICATION. Two mounts of the same grid (a fast back-and-forward, a
//     deep link racing a rail tap) were two requests in flight for one document,
//     while every other screen in the app shared one.
//
//   • NO ERROR STATE, and this is the worst one. `catch {}` with a comment
//     saying "error handled by empty state" meant a failed request rendered "No
//     anime found for Movies" — a sentence about AniList's catalogue that was
//     actually a sentence about the network. The screen could not retry.
//
// `useInfiniteQuery` is the right shape rather than a page counter: the cache
// key is (kind, value), the pages live under it, paging back and forth inside a
// session is free, and a re-entry paints every page that was already loaded
// instead of starting from page one.
//
// ONE HOOK FOR THREE SCREENS because the difference between them is one function
// call. Three copies of the pagination arithmetic is how the fourth copy gets
// written wrong — and the arithmetic (which page is next, when there is no next)
// is exactly what `nextBrowsePage` below is unit-checkable for.

import { useInfiniteQuery, type UseInfiniteQueryResult } from '@tanstack/react-query';

import {
  fetchByFormat,
  fetchByGenre,
  fetchByStatus,
  type MediaFormat,
  type MediaStatus,
  type SeasonalResult,
} from '@/lib/anilist';
import { qk } from './keys';

/** Three full rows of the widest grid these screens ever draw (see `SEARCH_PAGE_SIZE`). */
const PAGE_SIZE = 24;

/**
 * Which "see all" a screen is.
 *
 * `status` and `format` are AniList ENUMS (compiled into the document), `genre`
 * is a string the user's route chose (bound as a variable). The hook takes them
 * as one string and casts at the fetching edge, so the cache key is uniform.
 */
export type BrowsePageKind = 'status' | 'format' | 'genre';

function fetchPage(kind: BrowsePageKind, value: string, page: number): Promise<SeasonalResult> {
  switch (kind) {
    case 'status':
      return fetchByStatus(value as MediaStatus, page, PAGE_SIZE);
    case 'format':
      return fetchByFormat(value as MediaFormat, page, PAGE_SIZE);
    case 'genre':
      return fetchByGenre(value, page, PAGE_SIZE);
  }
}

/**
 * Which page to ask for next, or `undefined` at the end.
 *
 * `pages.length + 1` rather than `lastPageParam + 1`: they agree today, and this
 * one cannot drift if a page is ever seeded or skipped. `hasNextPage` is
 * AniList's own answer and is the only thing trusted here — the screens' old
 * `total`-derived counters guessed.
 */
export function nextBrowsePage(last: SeasonalResult, pages: SeasonalResult[]): number | undefined {
  return last.hasNextPage ? pages.length + 1 : undefined;
}

/**
 * One "see all" grid's pages.
 *
 * `staleTime` is five minutes, longer than the 60s default: these are sorted
 * catalogue pages (popularity, airing, genre) whose contents move on the scale
 * of a day, and every page is 24 posters of work to re-render. The resume sweep
 * still refreshes them once the data is old enough to be worth it.
 *
 * `enabled` is on the VALUE being present: a route with a missing param would
 * otherwise fetch `status: undefined`, which AniList answers with an error the
 * screen would show as an empty catalogue.
 */
export function useBrowsePages(
  kind: BrowsePageKind,
  value: string | undefined
): UseInfiniteQueryResult<{ pages: SeasonalResult[]; pageParams: unknown[] }, Error> {
  const target = value ?? '';
  return useInfiniteQuery({
    queryKey: qk.browsePage(kind, target),
    queryFn: ({ pageParam }) => fetchPage(kind, target, pageParam as number),
    initialPageParam: 1,
    getNextPageParam: nextBrowsePage,
    staleTime: 5 * 60_000,
    enabled: target.length > 0,
  });
}

/** Every loaded page, flattened in order. The grid's `data`. */
export function flattenPages(
  data: { pages: SeasonalResult[] } | undefined
): SeasonalResult['media'] {
  return data ? data.pages.flatMap((page) => page.media) : [];
}
