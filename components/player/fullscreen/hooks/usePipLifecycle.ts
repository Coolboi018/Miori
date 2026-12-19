// PiP lifecycle for the fullscreen player: PiP state, timers and the
// background hold.
//
// Extracted from `PlayerScreen.tsx` (17 Dec) with no behavior change.

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  isPictureInPictureSupported,
  type VideoPlayer,
  type VideoView,
} from 'expo-video';
import {
  PIP_HANDOFF_GRACE_MS,
  PIP_SUBS_SETTLE_MS,
  playbackStage,
  shouldHoldPlayback,
} from '@/lib/player/pip';
import { publishCue } from '@/lib/player/cueStore';
import { savePosition } from '@/lib/progress';

type Ref<T> = { current: T };

export function usePipLifecycle({
  player,
  animeId,
  epNum,
  linkOk,
  mediaSwitchRef,
  positionRef,
  appActiveRef,
  desiredPlayingRef,
  subsHoldUntilRef,
  hideChrome,
  closeMenu,
  showCueAt,
}: {
  player: VideoPlayer;
  animeId: number;
  epNum: number;
  linkOk: boolean;
  mediaSwitchRef: Ref<boolean>;
  positionRef: Ref<number>;
  appActiveRef: Ref<boolean>;
  desiredPlayingRef: Ref<boolean>;
  subsHoldUntilRef: Ref<number>;
  hideChrome: () => void;
  closeMenu: () => void;
  showCueAt: (playhead: number) => void;
}) {
  /**
   * PiP support, read SYNCHRONOUSLY.
   *
   * `isPictureInPictureSupported()` is a plain boolean read of a device
   * capability — there is nothing to await, and it cannot change while the app
   * is running. It used to be read in a mount effect off a `false` initial
   * value, which meant every single time the player opened, it painted the top
   * bar WITHOUT the PiP button and then, one frame later, inserted one. The
   * episode and lock buttons were shoved 42pt to the left at that moment, under
   * the viewer's finger, before they settled. The lazy initialiser has the right
   * value on the very first render, so the top bar is laid out once.
   */
  const [pipSupported] = useState(isPictureInPictureSupported);
  /**
   * WHETHER THE SYSTEM OWNS THE PICTURE RIGHT NOW, as RENDER state.
   *
   * `pipActiveRef` is the same fact held for the transport policy, and a ref
   * cannot gate a render. This gates the GESTURE SURFACE, so a tap aimed at a
   * tiny window cannot raise a full-size chrome.
   */
  const [pipOn, setPipOn] = useState(false);
  /**
   * IS THE VIDEO IN A SYSTEM PIP WINDOW?
   *
   * Needed because `AppState` cannot tell PiP from a locked phone: Android
   * pauses the activity while the PiP window is up, so both report 'background'.
   * Every background rule in this file consults this ref, and it is a ref rather
   * than state because the transport policy reads it from timers and player
   * listeners that must not be rebuilt when PiP toggles.
   */
  const pipActiveRef = useRef(false);
  /** Timer that restores subtitle publishing once the PiP window has settled. */
  const subsRestoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Pending "did a PiP handoff start?" timer. See `PIP_HANDOFF_GRACE_MS`. */
  const pipHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * True once the app has backgrounded with no PiP handoff and playback has been
   * paused. Any `playingChange(true)` while it is set is a remote play (media
   * session) and is undone.
   */
  const backgroundHoldRef = useRef(false);
  /**
   * Pending "was that PiP exit a close or an expand?" check.
   *
   * A close leaves the app backgrounded with no window; an expand returns to
   * 'active' just after the callback. Deferring the decision reads whichever
   * state won. See `onPipStop`.
   */
  const pipExitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * The video surface. Needed because `startPictureInPicture()` is a method on
   * the VIEW — the view owns the native PiP surface, and there is no
   * player-side equivalent to call instead.
   */
  const videoViewRef = useRef<VideoView>(null);

  // The PiP timers cannot outlive the screen — their callbacks touch the player.
  useEffect(
    () => () => {
      if (subsRestoreTimerRef.current) clearTimeout(subsRestoreTimerRef.current);
      subsRestoreTimerRef.current = null;
      if (pipHandoffTimerRef.current) clearTimeout(pipHandoffTimerRef.current);
      pipHandoffTimerRef.current = null;
      if (pipExitTimerRef.current) clearTimeout(pipExitTimerRef.current);
      pipExitTimerRef.current = null;
    },
    []
  );

  /**
   * AWAY WITHOUT PIP MEANS PAUSED.
   *
   * The policy and its reasoning live in `lib/player/pip.ts`; this effect is the
   * wiring. Two details belong here:
   *
   *  • The handoff window. An automatic PiP handoff is not synchronous with the
   *    `AppState` change, so acting on 'background' immediately would pause the
   *    video the OS is about to float. The timer gives the handoff its window
   *    (`PIP_HANDOFF_GRACE_MS`) and does nothing if PiP claimed the player first.
   *  • 'inactive' is not away. On iOS a pulled-down notification shade or control
   *    centre produces it while the player is still on screen; pausing for that
   *    would stop the episode every time the viewer checks the time.
   *
   * The play INTENT is dropped along with the pause. Otherwise a failover, a
   * token refresh or the return to the foreground would each be free to press
   * play again on a decision the viewer never made.
   */
  useEffect(() => {
    const clearHandoff = () => {
      if (pipHandoffTimerRef.current) clearTimeout(pipHandoffTimerRef.current);
      pipHandoffTimerRef.current = null;
    };

    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        backgroundHoldRef.current = false;
        clearHandoff();
        // A pending PiP-exit check belongs to the close case only; coming back
        // to the app answers it the other way.
        if (pipExitTimerRef.current) clearTimeout(pipExitTimerRef.current);
        pipExitTimerRef.current = null;
        return;
      }
      // THE SAVE THAT IS NOT AN UNMOUNT. The periodic checkpoint and the
      // unmount cleanup both assume the process is still alive to run them,
      // and a phone that backgrounds a paused player is precisely the one that
      // gets killed by the OS without ever unmounting this screen. Written on
      // the way out of 'active' (both iOS 'inactive' and Android 'background'),
      // using the live playhead — the real-world flush, not a timer-late one.
      // Same guards as every other write: valid link (no `NaN` key), no switch
      // in flight (that playhead belongs to the outgoing episode), and under
      // five seconds is not worth resuming from.
      if (!pipActiveRef.current) {
        if (linkOk && !mediaSwitchRef.current) {
          let live = 0;
          try {
            live = player.currentTime || 0;
          } catch {
            live = 0;
          }
          const at = Math.max(
            Number.isFinite(live) ? live : 0,
            Number.isFinite(positionRef.current) ? positionRef.current : 0
          );
          if (at > 5) void savePosition(animeId, epNum, at);
        }
      }
      if (next !== 'background' || pipActiveRef.current) return;
      clearHandoff();
      pipHandoffTimerRef.current = setTimeout(() => {
        pipHandoffTimerRef.current = null;
        const stage = playbackStage(appActiveRef.current, pipActiveRef.current);
        if (!shouldHoldPlayback(stage)) return;
        backgroundHoldRef.current = true;
        desiredPlayingRef.current = false;
        player.pause();
      }, PIP_HANDOFF_GRACE_MS);
    });

    return () => {
      clearHandoff();
      if (pipExitTimerRef.current) clearTimeout(pipExitTimerRef.current);
      pipExitTimerRef.current = null;
      sub.remove();
    };
  }, [player, animeId, epNum, linkOk, mediaSwitchRef, positionRef, appActiveRef, desiredPlayingRef]);

  /**
   * A REMOTE PLAY IS NOT THE VIEWER'S PLAY.
   *
   * `expo-video` keeps a media session for the player, so a headset's play
   * button is a `play()` that arrives with no gesture behind it — the device
   * report was an episode starting from a phone with the screen off after one
   * earbud tap. The engine's own background pause cannot stop that, because the
   * remote command is exactly what it is being asked to obey. Once this app has
   * decided to hold (see the effect above), any play that arrives while it is
   * still backgrounded with no PiP window is undone immediately. A real gesture
   * cannot be affected: the app is not on screen to receive one.
   */
  useEffect(() => {
    const sub = player.addListener('playingChange', ({ isPlaying }) => {
      if (!isPlaying || !backgroundHoldRef.current) return;
      if (!shouldHoldPlayback(playbackStage(appActiveRef.current, pipActiveRef.current))) return;
      player.pause();
      desiredPlayingRef.current = false;
    });
    return () => sub.remove();
  }, [player, appActiveRef, desiredPlayingRef]);

  const onPip = useCallback(() => {
    // On the VIEW, not the player — `startPictureInPicture` is a VideoView
    // method. The ref is null for the frame before the view mounts and on web,
    // and both are handled rather than thrown.
    void videoViewRef.current?.startPictureInPicture().catch((e: unknown) => {
      // The button only exists when the platform reports PiP support, so this
      // is a runtime refusal rather than a missing feature. Keep it out of the
      // player's UI: the old toast sat over the video and, on a slow device,
      // could outlive the tap that asked for it.
      if (__DEV__) console.warn('[player] picture in picture unavailable:', e);
    });
  }, []);

  /**
   * PIP START is a handoff, not a screen: the system owns the picture now.
   *
   * The native side hides the app's views while the window is up, so nothing
   * here draws anything — this exists so the transport policy knows playback is
   * allowed to continue, and so the player comes back in its at-rest
   * presentation (no toolbar frozen mid-open) when the viewer expands it again.
   */
  const onPipStart = useCallback(() => {
    pipActiveRef.current = true;
    setPipOn(true);
    if (subsRestoreTimerRef.current) {
      clearTimeout(subsRestoreTimerRef.current);
      subsRestoreTimerRef.current = null;
    }
    backgroundHoldRef.current = false;
    if (pipHandoffTimerRef.current) clearTimeout(pipHandoffTimerRef.current);
    pipHandoffTimerRef.current = null;
    hideChrome();
    closeMenu();
    // NO LINE FROZEN IN THE DRAWER. While the window is up the native side hides
    // every view (see `pipOn`), so the live cue frame would be the last one from
    // before the handoff — and that stale line is the first thing painted when
    // the viewer expands again, over a playhead that has moved on. Cleared here,
    // it cannot be what they come back to.
    publishCue(null);
  }, [hideChrome, closeMenu]);

  /**
   * PIP STOP is either an expand (back to the player) or a close (the window is
   * gone but the app is still away). They look identical here, and the expand's
   * `AppState` change lands AFTER the callback, so the decision is deferred: if
   * the app is still backgrounded a moment later, this was a close and playback
   * has nowhere to be seen.
   */
  const onPipStop = useCallback(() => {
    pipActiveRef.current = false;
    setPipOn(false);
    // Park the subtitles until the window has finished resizing
    // (PIP_SUBS_SETTLE_MS in `lib/player/pip.ts`) — publishing through that
    // layout is the "subs jump when I come back" glitch.
    publishCue(null);
    subsHoldUntilRef.current = Date.now() + PIP_SUBS_SETTLE_MS;
    if (subsRestoreTimerRef.current) clearTimeout(subsRestoreTimerRef.current);
    subsRestoreTimerRef.current = setTimeout(() => {
      subsRestoreTimerRef.current = null;
      subsHoldUntilRef.current = 0;
      try {
        showCueAt(player.currentTime);
      } catch {
        /* player may be released */
      }
    }, PIP_SUBS_SETTLE_MS);
    if (pipExitTimerRef.current) clearTimeout(pipExitTimerRef.current);
    pipExitTimerRef.current = setTimeout(() => {
      pipExitTimerRef.current = null;
      if (!shouldHoldPlayback(playbackStage(AppState.currentState === 'active', pipActiveRef.current))) {
        return;
      }
      backgroundHoldRef.current = true;
      desiredPlayingRef.current = false;
      // Safe bare: the unmount cleanup clears `pipExitTimerRef`, so this cannot
      // fire against a player `useVideoPlayer` has already released.
      player.pause();
      // THE PiP CLOSE IS A STOP. The background save stood down while the PiP
      // window owned the picture, so write the live playhead now — the
      // checkpoint that must survive an OS kill. Same guards as every other
      // write: valid link, no switch in flight, live value first.
      if (linkOk && !mediaSwitchRef.current) {
        let live = 0;
        try {
          live = player.currentTime || 0;
        } catch {
          live = 0;
        }
        const at = Math.max(
          Number.isFinite(live) ? live : 0,
          Number.isFinite(positionRef.current) ? positionRef.current : 0
        );
        if (at > 5) void savePosition(animeId, epNum, at);
      }
    }, PIP_HANDOFF_GRACE_MS);
  }, [
    player,
    showCueAt,
    subsHoldUntilRef,
    desiredPlayingRef,
    linkOk,
    animeId,
    epNum,
    mediaSwitchRef,
    positionRef,
  ]);

  return { pipSupported, pipOn, videoViewRef, onPip, onPipStart, onPipStop };
}
