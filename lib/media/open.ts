// The gate every title tap goes through.
//
// Two jobs, both about NOT spending something on a title this app cannot play:
//
//   openIfWatchable  a manga or light novel gets one sentence instead of a
//                    detail screen that asks the extensions for episodes and
//                    fails on a title it was never meant to play.
//
//   warmIfWatchable  the press-in prefetch. Warming a detail payload for a
//                    title we are about to refuse is the cheapest possible
//                    AniList request to waste, and on a rail of adaptations it
//                    is not one request — it is one per cancelled touch.
//
// Both take the media object rather than an id because the FORMAT is the thing
// being decided, and it only exists on the object the card is already holding.
// A caller that has no format (an id from a list entry) still works: `undefined`
// means unknown, and unknown opens, which is the detail screen's own behaviour.

import { openAnime } from '@/lib/nav/pushOnce';
import { prefetchAnime, prefetchEpisodes } from '@/lib/query/prefetch';
import { showToast } from '@/lib/ui/toast';
import { isWatchable, unsupportedMessage } from './support';

interface TitleLike {
  id: number;
  format?: string | null;
}

/**
 * Run the card's press handler, unless this title is not watchable — in which
 * case say so and stop. Wrapped rather than returning a boolean so a call site
 * cannot accidentally navigate on the refusal path.
 */
export function openIfWatchable(media: TitleLike, open: () => void): void {
  if (!isWatchable(media.format)) {
    showToast(unsupportedMessage(media.format));
    return;
  }
  open();
}

/**
 * Warm the detail payload on touch-down — only for titles the tap can actually
 * open. See the note at the top: this is the redundant request, not the useful
 * one.
 */
export function warmIfWatchable(media: TitleLike): void {
  if (!isWatchable(media.format)) return;
  prefetchAnime(media.id);
  prefetchEpisodes(media.id);
}

/** Open a title directly, with the same refusal. For callers with no wrapper. */
export function openTitle(media: TitleLike): void {
  openIfWatchable(media, () => openAnime(media.id));
}
