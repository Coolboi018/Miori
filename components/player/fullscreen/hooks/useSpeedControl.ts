// Speed control for the fullscreen player.
//
// Extracted from `PlayerScreen.tsx` (17 Dec) with no behavior change.
//
// ONE state object, ONE writer of `player.playbackRate`.
//
// `speed` is `{committed, boost}`; the engine always gets `effectiveRate(speed)`.
// Nothing else may assign `player.playbackRate` — that single rule is the fix.
// See the header of `lib/player/speed.ts` for the ShonenX bug this prevents.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { VideoPlayer } from 'expo-video';
import {
  beginBoost,
  commitSpeed,
  effectiveRate,
  endBoost,
  formatRate,
  initialSpeed,
  rampBoost,
  type SpeedState,
} from '@/lib/player/speed';
import { readSetting, setSetting } from '@/lib/settings/store';

export function useSpeedControl(player: VideoPlayer, closeMenu: () => void) {
  const [speed, setSpeed] = useState<SpeedState>(() => initialSpeed(1));
  const [customSpeedOpen, setCustomSpeedOpen] = useState(false);
  const [customSpeedText, setCustomSpeedText] = useState('');

  useEffect(() => {
    player.playbackRate = effectiveRate(speed);
  }, [player, speed]);

  // Latest speed for the load path, without putting `speed` in its deps —
  // otherwise every speed change would re-resolve the episode.
  const speedRef = useRef(speed);
  speedRef.current = speed;

  // Restore the saved rate on open. Safe to read synchronously because the root
  // layout AWAITS `hydrateSettings()` before it renders anything, so by the time
  // this mounts the store is already populated — the default-fallback path in
  // `readSetting` cannot hand back a stale 1.
  useEffect(() => {
    const stored = readSetting('player.speed');
    if (typeof stored === 'number' && stored > 0) setSpeed(initialSpeed(stored));
  }, []);

  /**
   * Persist only the COMMITTED rate.
   *
   * Called from the menu path, never from the hold path. A user who long-presses
   * to 2.5x and lets go must not have written 2.5x into their preferences — the
   * gesture is a momentary accelerator, not a choice.
   */
  const persistSpeed = useCallback((s: SpeedState) => {
    setSetting('player.speed', s.committed);
  }, []);

  const onPickSpeed = useCallback(
    (key: string) => {
      if (key === '__custom') {
        setCustomSpeedText(formatRate(speed.committed));
        setCustomSpeedOpen(true);
        closeMenu();
        return;
      }
      const rate = Number(key);
      if (!Number.isFinite(rate)) return;
      setSpeed((prev) => {
        const next = commitSpeed(prev, rate);
        persistSpeed(next);
        return next;
      });
      closeMenu();
    },
    [closeMenu, persistSpeed, speed.committed]
  );

  const applyCustomSpeed = useCallback(() => {
    const rate = Number(customSpeedText.replace(',', '.'));
    if (!Number.isFinite(rate)) {
      setCustomSpeedOpen(false);
      return;
    }
    setSpeed((prev) => {
      const next = commitSpeed(prev, rate);
      persistSpeed(next);
      return next;
    });
    setCustomSpeedOpen(false);
  }, [customSpeedText, persistSpeed]);

  /**
   * Hold-to-boost. `onHoldEnd` ends the OVERRIDE — it does not restore a rate,
   * because there is nothing to restore TO. See `endBoost`.
   */
  const onHoldStart = useCallback(() => {
    setSpeed((prev) => beginBoost(prev));
  }, []);

  const onHoldMove = useCallback((dyPx: number) => {
    setSpeed((prev) => rampBoost(prev, dyPx));
  }, []);

  const onHoldEnd = useCallback(() => {
    setSpeed((prev) => endBoost(prev));
  }, []);

  return {
    speed,
    speedRef,
    customSpeedOpen,
    setCustomSpeedOpen,
    customSpeedText,
    setCustomSpeedText,
    onPickSpeed,
    applyCustomSpeed,
    onHoldStart,
    onHoldMove,
    onHoldEnd,
  };
}
