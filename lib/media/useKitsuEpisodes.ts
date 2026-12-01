// Asking Kitsu for the episodes a screen is showing — one policy, two screens.
//
// WHY THIS IS A HOOK AND NOT TWO EFFECTS. The details page and the player's
// episode panel want exactly the same pages for exactly the same title, and they
// had two hand-rolled copies of "debounce, then resolve, then bump a version".
// Copies drift: one used `EP_KITSU_DEBOUNCE_MS`, the other a bare `200`, and
// neither could be changed without remembering the other existed. The request
// policy (delay, cancellation, what a landed page means) lives here now, and the
// screens keep only what is genuinely theirs — which rows they are showing, and
// what they merge the answers into.
//
// THE DATA WAS ALREADY SHARED, and it is worth being precise about that because
// it is the part the user actually cares about. `lib/media/kitsuEpisodes.ts`
// holds a module-level cache keyed by AniList id and by page, so a page fetched
// by the details page is in memory for the player seconds later — no request, no
// await. The player asks for the page containing the playing episode and the
// pages its panel has on screen; whichever screen gets there first pays, and the
// in-flight guard means two screens asking at once still pay once.
//
// WHAT THE CALLER OWES: a `numbersKey` that is a STABLE PRIMITIVE (the numbers
// joined with commas) and an `onVersion` that does not change between renders
// (`setState` is stable). A fresh array every render would re-fire the effect on
// every render, which is the churn this pattern exists to avoid.

import { useEffect } from 'react';

import { kitsuEpisodeVersion, resolveKitsuEpisodes } from './kitsuEpisodes';

/**
 * How long the artwork request waits for the visible set to settle.
 *
 * Collapses a run of pager taps, panel scrolls or search keystrokes into one
 * request. The in-flight guard in `kitsuEpisodes.ts` is what actually makes the
 * request COUNT correct; this is what keeps a burst from producing a burst of
 * resolved promises and re-renders. Long enough that four fast taps collapse,
 * short enough that a single deliberate one still feels immediate.
 */
export const KITSU_DEBOUNCE_MS = 200;

export interface KitsuEpisodeFetchOptions {
  /**
   * ONE episode to ask for immediately, undebounced.
   *
   * The player's use for it: the panel only resolves pages from its own visible
   * rows, so an auto-advance into an episode the viewer has not scrolled to would
   * have no name to show while the source is still being scraped. It costs a page
   * that the panel is about to ask for anyway — the cache makes the second ask
   * free — and it makes the playing episode's title arrive with the load instead
   * of after it.
   */
  immediate?: number | null;
  debounceMs?: number;
}

/**
 * Keep one screen's Kitsu metadata up to date.
 *
 * Returns nothing: the caller holds the version counter (it needs it as a memo
 * dependency next to other state), and this reports through `onVersion`. Two
 * effects, because the two requests have genuinely different timing rules — the
 * playing episode is wanted NOW, the visible rows can wait for the scroll to
 * settle.
 *
 * Both effects cancel on unmount, and only the STATE write is cancelled — a
 * response that arrives after the user has paged away is still written to the
 * module cache and is correct for whoever asks next. A `live` flag around the
 * fetch itself would throw away an answer that is still true.
 */
export function useKitsuEpisodeFetch(
  animeId: number,
  numbersKey: string,
  onVersion: (version: number) => void,
  { immediate = null, debounceMs = KITSU_DEBOUNCE_MS }: KitsuEpisodeFetchOptions = {}
): void {
  // The playing episode, as soon as its title could be useful.
  useEffect(() => {
    if (!animeId || !immediate) return;
    let cancelled = false;
    void resolveKitsuEpisodes(animeId, [immediate]).then(() => {
      if (!cancelled) onVersion(kitsuEpisodeVersion(animeId));
    });
    return () => {
      cancelled = true;
    };
  }, [animeId, immediate, onVersion]);

  // Everything the screen currently has on show.
  useEffect(() => {
    if (!animeId || !numbersKey) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void resolveKitsuEpisodes(animeId, numbersKey.split(',').map(Number)).then(() => {
        if (!cancelled) onVersion(kitsuEpisodeVersion(animeId));
      });
    }, debounceMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [animeId, numbersKey, debounceMs, onVersion]);
}
