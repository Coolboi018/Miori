// The signed-in account's profile and status lists, as queries.
//
// WHAT THIS REPLACES, AND WHY IT MATTERED.
//
// `app/profile.tsx` used to do two things outside the query layer:
//
//   1. `fetchProfile` in a `useEffect` with its own `loading`/`error` state. So
//      every mount was a request (returning to the screen after seeing a title
//      fetched it again), the header showed a full-screen spinner even when the
//      data was one minute old, and the same `id`/`name`/`avatar` were asked for
//      a second time while the `viewer` query already held them.
//
//   2. status lists through `lib/profile/listCache.ts`, a hand-rolled 2-minute
//      Map. That cache was correct but it was a second cache with second rules:
//      nothing else could see it, a sign-out could not clear it, and it had no
//      way to page.
//
// Both are queries now, which is the same shape every other read in the app
// already has — dedupe, retry, restore, one place to invalidate — plus two
// things the old pair could not do:
//
//   PAGING. `useMediaList` is an infinite query over the one paging this
//   connection supports (`chunk` / `perChunk`). The screen appends a page when
//   the grid reaches the end; it no longer receives the whole status in one
//   response and mounts every tile.
//
//   A CHEAP TAB SWITCH. The pager keeps page 1 under one key, so flicking
//   Watching → Planning → Watching inside `LIST_STALE_MS` costs the requests it
//   did before (one per tab, the first time) and paints the rest from cache.
//
//   RECENT FIRST, ACROSS PAGES. The request asks AniList itself to order the
//   list (`sort: [UPDATED_TIME_DESC]` in `fetchMediaList`), so every appended
//   page continues where the last one stopped. That sort is a constant, which is
//   why it is not part of the query key: the key is still one entry per account
//   and status.
//
// ACCOUNT-SCOPED. Both keys live in `ACCOUNT_SCOPED_KEYS` (`lib/auth/actions.ts`)
// and in `NO_RESTORE` (`lib/query/persister.ts`): a list is somebody's viewing
// history, and a profile is their numbers. `cmd/completeSignOut` removes them,
// and nothing here ever reaches disk.

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getToken } from '@/lib/anilist/auth';
import {
  fetchMediaList,
  fetchProfile,
  type MediaListEntry,
  type ProfileData,
} from '@/lib/anilist/lists';
import { isAuthError } from '@/lib/net/gql';
import { useUserId } from '@/lib/auth/session';
import { qk } from './keys';

/**
 * Five minutes, like `viewer`.
 *
 * Stats and favourites move when the user watches something or favourites a
 * title on another device — not fast enough to be worth re-asking on every
 * visit, fast enough to catch up within a session. A list write invalidates
 * home, not this; the profile catches up on the next mount after this window.
 */
const PROFILE_STALE_MS = 5 * 60_000;

/**
 * Two minutes, the same window the old `listCache` used, and for the same two
 * reasons: long enough that browsing tabs costs nothing, short enough that a
 * list edited on the website turns up without a restart.
 */
const LIST_STALE_MS = 2 * 60_000;

/** One page of a status list. 50 covers three screens of a 3-column grid. */
export const LIST_PAGE_SIZE = 50;

/**
 * The account's profile.
 *
 * `null` is SIGNED OUT, not an error — the same contract as `useViewer`, and
 * `queryFn` checks the token before asking because an unauthenticated `Viewer`
 * is a 401, which would render as "AniList is down" on the one screen where
 * that message is least welcome.
 *
 * `enabled` waits for the session read for the same reason the home query does:
 * asking on a guess spends a request on an answer `getToken` already has.
 */
export function useProfile(): {
  profile: ProfileData | null | undefined;
  loading: boolean;
  error: string | null;
  /** True while the error is a rejected token rather than a network failure. */
  expired: boolean;
  refetch: () => void;
} {
  const userId = useUserId();

  const query = useQuery({
    queryKey: qk.profile(),
    queryFn: async (): Promise<ProfileData | null> => {
      const token = await getToken();
      if (!token) return null;
      return fetchProfile(token);
    },
    enabled: userId !== undefined,
    staleTime: PROFILE_STALE_MS,
    // No retry: the likely cause of a failure here is a rejected token, and a
    // retry of an auth failure spends a second request to be told the same thing.
    retry: false,
  });

  return {
    profile: query.data,
    // `isPending` includes the window before the session is known, which is
    // what the screen wants: a spinner until the answer, never a "not logged in"
    // screen that flickers at a signed-in user on a cold open.
    loading: query.isPending,
    error: query.error ? (query.error as Error).message : null,
    expired: query.error ? isAuthError(query.error) : false,
    refetch: () => void query.refetch(),
  };
}

/**
 * One status list, a page at a time.
 *
 * `enabled` is false for `overview` (which reads the profile payload) and while
 * the profile id is unknown, so opening the screen costs one request rather
 * than one plus the tab that happens to be selected.
 */
export function useMediaList(
  userId: number | null,
  status: string,
  { enabled = true }: { enabled?: boolean } = {}
): {
  entries: MediaListEntry[];
  loading: boolean;
  error: string | null;
  hasNextPage: boolean;
  loadingMore: boolean;
  loadMore: () => void;
} {
  const query = useInfiniteQuery({
    queryKey: qk.mediaList(userId ?? 0, status),
    queryFn: async ({ pageParam }) => {
      const token = await getToken();
      if (!token) throw new Error('Not logged in');
      return fetchMediaList(token, userId ?? 0, status, pageParam, LIST_PAGE_SIZE);
    },
    initialPageParam: 1,
    // A full page means "possibly more" — see `MediaListPage` for why this is
    // inferred rather than requested.
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    enabled: enabled && userId != null,
    staleTime: LIST_STALE_MS,
  });

  const entries = query.data ? query.data.pages.flatMap((p) => p.entries) : [];

  return {
    entries,
    loading: query.isPending && enabled && userId != null,
    error: query.error ? (query.error as Error).message : null,
    hasNextPage: query.hasNextPage === true,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => {
      // Guarded here rather than only at the call site: `onEndReached` fires
      // more than once per page on Android, and a second call while the first
      // is in flight would be swallowed by the pager — but it would also be a
      // second chance to fire after the list is exhausted.
      if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
  };
}
