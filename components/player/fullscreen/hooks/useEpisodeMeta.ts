// Episode list decoration (Kitsu + ani.zip) and the episode title for the
// fullscreen player.
//
// Extracted from `PlayerScreen.tsx` (17 Dec) with no behavior change.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MediaDetail } from '@/lib/anilist';
import { isPlaceholderEpisodeTitle } from '@/lib/anilist/episodes';
import {
  kitsuEpisodeVersion,
  mergeKitsuMeta,
  peekKitsuEpisodes,
  resolveKitsuEpisodes,
  titleNames,
} from '@/lib/media/kitsuEpisodes';
import {
  anizipEpisodeVersion,
  peekAniZipEpisodes,
  resolveAniZipEpisodes,
} from '@/lib/media/anizipEpisodes';
import { needsAniZip } from '@/lib/media/anizipMeta';
import type { EpisodeInfo } from '@/lib/extensions/types';
import type { PanelEpisode } from '../EpisodePanel';

export function useEpisodeMeta({
  animeId,
  epNum,
  mediaDetail,
  sourceEpisodes,
  resumePositions,
  anilistOwnsProgress,
  anilistProgress,
}: {
  animeId: number;
  epNum: number;
  mediaDetail: MediaDetail | null;
  sourceEpisodes: EpisodeInfo[];
  resumePositions: Record<number, number>;
  anilistOwnsProgress: boolean;
  anilistProgress: number;
}) {
  const [kitsuVersion, setKitsuVersion] = useState(0);
  /** ani.zip fallback version — bumped when the fallback title lands. */
  const [anizipVersion, setAnizipVersion] = useState(0);
  const [visibleNums, setVisibleNums] = useState('');

  // Derived panel episodes: source list decorated by Kitsu, keyed on the version
  // counter so a late Kitsu page landing re-merges without re-fetching.
  const episodes = useMemo<PanelEpisode[]>(() => {
    void kitsuVersion;
    void anizipVersion;
    const merged = mergeKitsuMeta(
      sourceEpisodes,
      peekKitsuEpisodes(animeId),
      peekAniZipEpisodes(animeId)
    );
    return merged.map((e) => ({
      number: e.number,
      title: e.title,
      poster: e.poster ?? null,
      duration: e.duration ?? null,
      // A local position is DROPPED, not merged, when AniList tracks the title
      // — same as the details page. It still does its real job (the player
      // seeks with it); it just cannot vote on whether an episode was watched.
      position: anilistOwnsProgress ? 0 : resumePositions[e.number] ?? 0,
      watchedOverride: anilistOwnsProgress && e.number <= anilistProgress,
    }));
  }, [
    sourceEpisodes,
    resumePositions,
    animeId,
    kitsuVersion,
    anizipVersion,
    anilistOwnsProgress,
    anilistProgress,
  ]);

  /**
   * The name of the episode that is coming, from whatever is already known.
   *
   * This used to be STATE, committed only after the SOURCE's episode list
   * returned — the very fetch the scrape is waiting on — so the first-load stage
   * said "Episode 2" and no name for its entire life, then the name appeared
   * once the stage was gone. The panel's list is the right source: source rows
   * decorated by Kitsu, and Kitsu is the side that actually carries episode
   * names. Deriving it means the name paints as soon as either side has it,
   * which on the usual details → play route is at mount (the cache is warm).
   * `isPlaceholderEpisodeTitle` keeps the padding `episodesToShow` inserts from
   * being rendered as if it were a name.
   */
  const episodeTitle = useMemo(() => {
    const found = episodes.find((e) => e.number === epNum)?.title;
    return isPlaceholderEpisodeTitle(found, epNum) ? null : found;
  }, [episodes, epNum]);

  /**
   * The title's names, for Kitsu's mapping fallback (see `titleNames`).
   *
   * `mediaDetail` lands after the first render, so this starts empty and the
   * effects below re-run once it arrives — they are idempotent and cached.
   */
  const kitsuTitles = useMemo(() => titleNames(mediaDetail?.title), [mediaDetail?.title]);

  /**
   * Ask Kitsu for THIS episode's page at load time.
   *
   * The panel only resolves Kitsu pages from its own visible rows, so an
   * auto-advance into an episode the viewer has not scrolled to had no name to
   * show while the source was being scraped. Kitsu is the cheap side of this
   * screen (one page, cached per title), and it does not depend on the video
   * scrape at all, so it is asked in parallel and the name fills in mid-load.
   */
  useEffect(() => {
    if (!animeId || !epNum) return;
    let cancelled = false;
    void resolveKitsuEpisodes(animeId, [epNum], kitsuTitles, mediaDetail?.idMal).then(() => {
      if (cancelled) return;
      setKitsuVersion(kitsuEpisodeVersion(animeId));
      if (!needsAniZip([epNum], peekKitsuEpisodes(animeId))) return;
      void resolveAniZipEpisodes(animeId, [epNum]).then(() => {
        if (!cancelled) setAnizipVersion(anizipEpisodeVersion(animeId));
      });
    });
    return () => {
      cancelled = true;
    };
  }, [animeId, epNum, kitsuTitles, mediaDetail?.idMal]);

  // Kitsu fill-in for the panel. Viewability comes from the EpisodePanel's
  // FlatList (no pager here — the panel is a scrollable list), debounced so a
  // fast scroll collapses into one request. `visibleNums` is a string key so
  // the effect only re-fires when the visible set actually changes.
  useEffect(() => {
    if (!visibleNums || !animeId) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void resolveKitsuEpisodes(
        animeId,
        visibleNums.split(',').map(Number),
        kitsuTitles,
        mediaDetail?.idMal
      ).then(() => {
        if (cancelled) return;
        setKitsuVersion(kitsuEpisodeVersion(animeId));
        const nums = visibleNums.split(',').map(Number);
        if (!needsAniZip(nums, peekKitsuEpisodes(animeId))) return;
        void resolveAniZipEpisodes(animeId, nums).then(() => {
          if (!cancelled) setAnizipVersion(anizipEpisodeVersion(animeId));
        });
      });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [animeId, visibleNums, kitsuTitles, mediaDetail?.idMal]);

  const handleVisibleNumbers = useCallback((nums: number[]) => {
    const key = nums.slice().sort((a, b) => a - b).join(',');
    setVisibleNums((prev) => (prev === key ? prev : key));
  }, []);

  return {
    episodes,
    episodeTitle,
    visibleNums,
    setVisibleNums,
    handleVisibleNumbers,
    setAnizipVersion,
  };
}
