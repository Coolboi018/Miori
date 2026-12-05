// Warming data the user is already going to.
//
// THE RULE THIS FILE EXISTS TO KEEP: **nothing here fetches a screen the user
// has not opened.**
//
// It was being broken at every launch. The query provider's restore callback
// ran `startWarmup`, which fired three AniList requests — explore's curated
// sections, today's airing schedule and the default browse grid — for three
// screens nobody had touched yet, on every cold start, against a rate limit the
// rest of this app is careful about. All three are gone (29 Nov), together with
// `warmHome` and the explore/schedule slots in `lib/ui/usePreloadTabs.ts`:
// preloading a tab is only free when the tab fetches nothing, and these three
// fetch the moment they mount.
//
// What remains is one moment, and it is not speculative:
//
//   ON A CARD TAP. prefetchAnime. The card is being tapped, so the user is
//   already going to that screen: this is their own request started a frame
//   earlier. The detail screen is the heaviest in the app — one query returning
//   a banner, a poster, 25 recommendations, every relation and eight characters
//   — so it is the one place where arriving with the data already there is
//   worth a request.
//
// Everything else belongs to the screen that owns it: explore fetches when it
// mounts, schedule fetches the day it shows, home fetches its rails. A screen
// that has not been opened costs nothing.
//
// NOTHING AT LAUNCH, NOTHING ON A TIMER, NOTHING ON SCROLL, NOTHING ON FOCUS.
// A background refresh loop is how apps get rate limited, and it spends the
// radio while the user is watching a video.
//
// WHAT IS NOT PREFETCHED, AND WHY:
//
//   - SEARCH. Keyed on a string the user has not typed. Guessing spends a
//     request on a query nobody asked for, and the landing state is entirely
//     local: recent searches plus a curated set that costs zero requests.
//
//   - SCHEDULE DAYS. Seven requests to make one of them faster, with six of
//     them ahead of today's list in the transport's queue, on the tab whose
//     whole design is "today paints first, the rest stream in behind it". The
//     screen warms the others itself, one at a time and only while it is on
//     screen — see the trickle in `app/(tabs)/schedule.tsx`.
//
//   - IMAGES, ENTIRELY. expo-image's prefetch in this SDK has no priority
//     option, only a cache policy, so a prefetched bitmap competes with — and
//     can beat — one the user is actually looking at. Every mounted rail
//     already asks for its own visible covers at the right priority and they
//     land in the disk cache, so the second view is already a hit. Warming by
//     hand only helps off-screen tiles, and these rails are plain ScrollViews
//     that render everything. An earlier pass fired eighteen of these on every
//     tab blur; it was a measurable loss.
import { qk } from './keys';
import { queryClient } from './client';

/**
 * Warm the episode list for one anime, on the way into its detail screen.
 *
 * The same argument as `prefetchAnime`, one layer down: a card press means the
 * user is already going to this title, so fetching its episode list now is
 * their request started ~150ms early rather than a speculative one. That head
 * start is worth more here than for the AniList payload, because the episode
 * list is the slowest thing on the screen and the one with no cached copy to
 * fall back on.
 *
 * A no-op today: episodes come from the repo-loaded extension and the details
 * screen fetches them. Kept so the callers' contract does not change.
 */
export function prefetchEpisodes(_id: number): void {
  // Nothing to warm: the details page fetches the episode list itself.
}

/**
 * Warm a specific anime's detail payload.
 *
 * Called from a poster card's press handler, before the navigation happens. See
 * the note at the top of this file for why this one is worth a request and the
 * launch warmers were not.
 */
export function prefetchAnime(id: number): void {
  void queryClient
    .prefetchQuery({
      queryKey: qk.media(id),
      queryFn: () => import('@/lib/anilist').then((m) => m.fetchMedia(id)),
      staleTime: 5 * 60_000,
    })
    .catch(() => {});
}
