// Vertical swipe — volume (one half) and brightness (the other).
//
// Extracted from `PlayerScreen.tsx` (17 Dec) with no behavior change.
//
// THE TWO VALUES LIVE IN REFS, NOT STATE, and that is the whole performance
// decision.
//
// A drag emits a value every frame. In `useState` that would re-render the
// entire screen — chrome, timeline, subtitles, episode panel — sixty times a
// second for a number only the HUD shows. So the engine gets the value
// directly, and `lib/player/sideHud.ts` hands it to the one component that
// displays it. Nothing else on the screen moves while a finger drags.
//
// THE TWO HALVES ACT ON DIFFERENT THINGS, deliberately (16 Nov). The volume
// half moves the DEVICE's music stream (`lib/player/volume.ts`) — the same
// thing the hardware volume keys move, so the readout and the phone cannot
// disagree about the level. The brightness half moves only THIS APP'S window
// (`lib/player/brightness.ts`) and is handed back on exit: a screen dimmed
// from inside a video player is a change nobody can trace back to the app that
// made it.

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { VideoPlayer } from 'expo-video';
import { useSetting } from '@/lib/settings/useSetting';
import { clampUnit, sidesFor, type SwipeKind, type SwipeSide } from '../verticalSwipe';
import {
  beginBrightnessSession,
  endBrightnessSession,
  readBrightness,
  setBrightness,
} from '@/lib/player/brightness';
import { scheduleSideHudHide, showSideHud } from '@/lib/player/sideHud';
import {
  beginVolumeSession,
  cancelVolumeWrites,
  commitVolume,
  readVolume,
  setVolume,
  setVolumeFallback,
  usingDeviceVolume,
} from '@/lib/player/volume';

export function useVerticalSwipe(player: VideoPlayer) {
  /**
   * Which half of the screen drives volume and which drives brightness — see
   * `PLAYER_SWIPE_SIDES`. Mapped to the gesture's shape here (once per change)
   * rather than passed as the raw key, so the surface never has to know what a
   * setting is.
   */
  const swipeSideSetting = useSetting('player.swipeSides');
  const swipeSides = useMemo(() => sidesFor(swipeSideSetting), [swipeSideSetting]);

  /**
   * The last level that was actually audible — what unmuting at 0% restores.
   * Kept here rather than in the mute handler so a mute/unmute cycle never needs
   * its own memory of the volume.
   */
  const lastAudibleRef = useRef(1);
  /** Where the current drag started — set on start, cleared on end. */
  const swipeBaseRef = useRef<{
    kind: SwipeKind;
    side: SwipeSide;
    base: number;
  } | null>(null);

  /**
   * ONE BASELINE PER SESSION, AND IT IS GIVEN BACK ON THE WAY OUT.
   *
   * The brightness the player sets is the app/window brightness, and on iOS it
   * outlives the screen — so leaving without restoring would hand the user a dim
   * phone. `beginBrightnessSession` reads what to return to; the cleanup below
   * puts it back for every exit path (back, auto-advance replace, a crash in a
   * child) because it is an effect cleanup rather than a button handler.
   */
  useEffect(() => {
    // The fallback write. Expo Go and web have no device-volume API, so the
    // gesture moves the player's own gain there; see `lib/player/volume.ts`.
    setVolumeFallback((value) => {
      player.volume = value;
    });
    void beginVolumeSession().then(() => {
      // With the DEVICE stream in play our own gain stays at unity — the phone
      // decides how loud the episode is, and mute remains the player's own flag.
      player.volume = usingDeviceVolume() ? 1 : readVolume();
      lastAudibleRef.current = Math.max(0.2, readVolume());
    });
    void beginBrightnessSession();
    return () => {
      void endBrightnessSession();
      // Nothing queued may land on a player that is being torn down.
      cancelVolumeWrites();
    };
  }, [player]);

  const onVerticalStart = useCallback((kind: SwipeKind, side: SwipeSide) => {
    const base = kind === 'volume' ? readVolume() : readBrightness();
    swipeBaseRef.current = { kind, side, base };
    showSideHud(kind, base, side);
  }, []);

  const onVerticalMove = useCallback(
    (fraction: number) => {
      const swipe = swipeBaseRef.current;
      if (!swipe) return;
      const value = clampUnit(swipe.base + fraction);
      if (swipe.kind === 'volume') {
        // Device volume when the native module is in the build, the player's own
        // gain when it is not. Coalesced inside the module.
        setVolume(value);
        if (value > 0) lastAudibleRef.current = value;
        // Raising the volume out of a mute has to unmute: the engine stays muted
        // at any volume, so without this the gesture reads as doing nothing.
        if (value > 0 && player.muted) {
          player.muted = false;
        }
      } else {
        // Throttled and trailing inside the module — a per-frame native write is
        // a window-attribute change on Android.
        setBrightness(value);
      }
      showSideHud(swipe.kind, value, swipe.side);
    },
    [player]
  );

  const onVerticalEnd = useCallback(() => {
    const ended = swipeBaseRef.current;
    swipeBaseRef.current = null;
    // The finger has stopped: land the last volume now rather than on the trailing
    // timer, so the level they stopped on is the level they hear.
    if (ended?.kind === 'volume') commitVolume();
    scheduleSideHudHide();
  }, []);

  return { swipeSides, onVerticalStart, onVerticalMove, onVerticalEnd };
}
