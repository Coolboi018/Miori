// The profile screen's data, as queries.
//
// WHY. `app/profile.tsx` was the last screen in the app still fetching by hand:
// `fetchProfile` from an effect keyed on the session, `fetchMediaList` from an
// effect keyed on the tab. Both are AUTHENTICATED and both are heavy — the profile
// is Viewer + statistics + two favourite lists in one document, and a list tab is a
// whole `MediaListCollection` — and neither had a cache. So:
//
//   • leaving the profile and coming back was always another profile request;
//   • watching → planning → watching was three list requests, one of them for rows
//     already on screen a second earlier;
//   • and the list effect had no cancellation, so a slow "Watching" response could
//     land after "Planning" and paint the wrong rows under the wrong tab.
//
// All three are policy, not bugs to patch at the call site, so they live here with
// the rest of the fetching policy.
//
// RETRY IS OFF, deliberately. AniList answers a missing or expired token with a
// 401, and the query client's default retry would ask twice to be told the same
// thing — two requests spent learning that nobody is signed in. Offline errors are
// paused by the client's own rule and resumed on reconnect, which is the retry that
// is worth having.

import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { getToken } from '@/lib/anilist/auth';
import { fetchMediaList, fetchProfile, type MediaListEntry, type ProfileData } from '@/lib/anilist/lists';
import { qk } from './keys';

/**
 * The signed-in account's profile.
 *
 * `userId` is used for the KEY, not as a gate. Two reasons, and they pull in
 * opposite directions on purpose:
 *
 *   - the key has to change when the account does, or a fast sign-out/sign-in
 *     would serve the previous account's name, stats and favourites;
 *   - the query must NOT wait for the session store, because on a slow launch the
 *     published id can arrive very late and the screen then sits on a spinner with
 *     a perfectly good token in the keychain.
 *
 * So it fetches immediately (the token decides who), and re-keys if the store
 * later disagrees. Sign-in and sign-out also REMOVE this entry (see
 * `lib/auth/actions.ts`), which is the part that makes one entry per account safe
 * rather than merely likely.
 */
export function useProfile(userId: number | null | undefined): UseQueryResult<ProfileData, Error> {
  return useQuery({
    queryKey: qk.profile(userId ?? 'anon'),
    queryFn: async (): Promise<ProfileData> => {
      const token = await getToken();
      // Signed out is `null`, not an error: `import { getToken }` returns null for
      // "no credential", and the screen renders its sign-in state. It is thrown
      // here only because a `ProfileData` cannot represent it — the screen reads
      // the message, exactly as it did when this was an effect.
      if (!token) throw new Error('Not logged in');
      return fetchProfile(token);
    },
    staleTime: 2 * 60_000,
    retry: false,
  });
}

/**
 * One status tab of the signed-in account's list.
 *
 * `enabled` is separate from the key so the OVERVIEW tab — which has no list —
 * does not leave an entry behind for a status nobody selected. Five minutes is
 * enough for a list that only changes when this user edits it, and the edit path
 * does not need to invalidate this: the next deliberate visit re-reads it.
 */
export function useProfileList(
  userId: number | null | undefined,
  status: string,
  enabled: boolean
): UseQueryResult<MediaListEntry[], Error> {
  return useQuery({
    queryKey: qk.profileList(userId ?? 0, status),
    queryFn: async (): Promise<MediaListEntry[]> => {
      const token = await getToken();
      if (!token || userId == null) throw new Error('Not logged in');
      return fetchMediaList(token, userId, status);
    },
    enabled: enabled && userId != null,
    staleTime: 5 * 60_000,
    retry: false,
  });
}
