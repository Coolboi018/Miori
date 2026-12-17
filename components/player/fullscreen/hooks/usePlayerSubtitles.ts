// Subtitle tracks, selected track and the cue list for the fullscreen player.
//
// Extracted from `PlayerScreen.tsx` (17 Dec) with no behavior change.
//
// The cue fetch lives with the track state because the two are one handover:
// every source reload, quality switch, failover and reconnect hands over a
// fresh `tracks` array, and that must re-resolve the cues for the selected
// track without re-downloading the same .vtt (see `cueLoad`).

import { useEffect, useMemo, useState } from 'react';
import type { SubtitleTrack } from '@/lib/extensions/types';
import { parseVTT, type Cue } from '@/lib/subtitles/vtt';
import { cueLoad } from '@/lib/subtitles/cueCache';
import { pickTrack } from '@/lib/subtitles/select';
import { fetchText } from '@/lib/extensions/fetch';

export function usePlayerSubtitles(subsLanguage: string) {
  const [tracks, setTracks] = useState<SubtitleTrack[]>([]);
  const [trackIndex, setTrackIndex] = useState(0);
  const [cues, setCues] = useState<Cue[]>([]);

  useEffect(() => {
    const t = tracks[trackIndex];
    if (!t) {
      setCues([]);
      return;
    }
    let live = true;
    /**
     * `fetchText`, NOT a bare `fetch`.
     *
     * A bare `fetch` with no signal has no deadline at all: a subtitle host that
     * accepts the connection and then stalls holds the request open forever, the
     * `.catch` below never runs, and the viewer gets silence with no spinner, no
     * message and no retry — indistinguishable from a source that ships no
     * subtitles at all. That is the same hang `fetchTimed` was written to close
     * for the extension client, arriving through a door nobody checked.
     *
     * It also cannot be aborted mid-flight; `live` only suppresses the state
     * write, so switching tracks stacked one open request per tap.
     */
    // THROUGH THE CUE CACHE. A source reload, a quality switch, a failover and
    // a reconnect all hand over a fresh `tracks` array and re-run this effect
    // — and every one of them used to re-download and re-parse the same .vtt,
    // leaving the screen wordless for the length of that round trip. The cache
    // (and its in-flight map, so two rapid switches share one download) makes
    // the handover instant; `fetchText` is still the only network edge, with
    // its deadline, because the parse is not allowed to own a URL's lifetime.
    void cueLoad(t.url, () =>
      fetchText(t.url, 10_000, { headers: t.headers }, 'Subtitles').then(parseVTT)
    )
      .then((list) => {
        if (live) setCues(list);
      })
      .catch(() => {
        // Empty cues is the right failure value — the overlay renders nothing —
        // but it must not be the ONLY signal, which is why the row is greyed
        // rather than hidden. See the `subsLabel` comment below.
        if (live) setCues([]);
      });
    return () => {
      live = false;
    };
  }, [tracks, trackIndex]);

  /**
   * Which track plays, derived — never stored as an index the user has to be
   * right about.
   *
   * The previous version was two effects: one reset the index to `0` on every
   * source load, and another pushed it to the first English track. That second
   * effect fired whenever the `tracks` ARRAY changed identity, and a source load
   * hands over a fresh array — so switching quality, or failing over to another
   * CDN, silently threw the viewer's choice away and put English back. Nothing
   * errored; the pick was just gone.
   *
   * One derived index, recomputed from the stored LANGUAGE, is what makes the
   * choice survive a reload. `pickTrack` holds the precedence — honour the
   * preference, else English, else the first track — and
   * `scripts/check-subtitles.ts` pins it.
   */
  const wantedTrack = useMemo(() => pickTrack(tracks, subsLanguage), [tracks, subsLanguage]);

  useEffect(() => {
    setTrackIndex(wantedTrack);
  }, [wantedTrack]);

  return { tracks, setTracks, trackIndex, setTrackIndex, cues, setCues };
}
