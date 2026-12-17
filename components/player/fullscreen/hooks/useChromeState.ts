// Chrome state for the fullscreen player: visibility, auto-hide timer, lock,
// settings menu and episode panel.
//
// Extracted from `PlayerScreen.tsx` (17 Dec) with no behavior change.

import { useCallback, useEffect, useRef, useState } from 'react';
import { setChromeVisible } from '@/lib/player/chromeVisibility';
import { motion } from '@/lib/ui/tokens';
import type { MenuId } from '../Chrome';

export function useChromeState(setUpNext: (next: number | null) => void) {
  const showControlsRef = useRef(true);
  const [locked, setLocked] = useState(false);
  const lockedRef = useRef(false);
  lockedRef.current = locked;
  const [menu, setMenu] = useState<MenuId>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hideChrome = useCallback(() => {
    showControlsRef.current = false;
    setChromeVisible(false);
  }, []);

  /**
   * Show the chrome AND re-arm the auto-hide window.
   *
   * `pokeNonce` exists because the hide effect fires on STATE CHANGE, and
   * `setShowControls(true)` onto an already-true chrome is a state no-op — so
   * beeping the chrome awake during a burst of double-tap seeks would leave the
   * ORIGINAL countdown running and yank the chrome away mid-burst. The nonce
   * makes every interaction restart the same single countdown the effect owns:
   * "3s of quiet, then hide" — which is the behaviour every real player has and
   * what previously lived in three ad-hoc `hideTimerRef` poke sites (the last
   * of which is why a seek sequence could hide the chrome under the user's
   * thumb).
   */
  const pokeControls = useCallback(() => {
    showControlsRef.current = true;
    setChromeVisible(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    if (menu || panelOpen || locked) return;
    hideTimerRef.current = setTimeout(() => {
      showControlsRef.current = false;
      setChromeVisible(false);
    }, motion.controlsHide);
  }, [menu, panelOpen, locked]);

  const toggleControls = useCallback(() => {
    const s = showControlsRef.current;
    const next = !s;
    if (s) setMenu(null);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    if (next && !menu && !panelOpen && !locked) {
      hideTimerRef.current = setTimeout(() => {
        showControlsRef.current = false;
        setChromeVisible(false);
      }, motion.controlsHide);
    }
    showControlsRef.current = next;
    setChromeVisible(next);
  }, [menu, panelOpen, locked]);

  /**
   * Hold the chrome up with no countdown — used while a finger is on the
   * timeline. The release branch re-arms the countdown through `pokeControls`.
   */
  const holdChrome = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
    showControlsRef.current = true;
    setChromeVisible(true);
  }, []);

  useEffect(() => {
    if (menu || panelOpen || locked) {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, [menu, panelOpen, locked]);

  useEffect(() => {
    if (showControlsRef.current && !menu && !panelOpen && !locked) {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      hideTimerRef.current = setTimeout(() => {
        showControlsRef.current = false;
        setChromeVisible(false);
      }, motion.controlsHide);
    }
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * ⚠️ NO STATE UPDATER DOES WORK IN THIS FILE.
   *
   * React may run a `setState(fn)` updater DURING the render phase. A side
   * effect inside it — a store write, another setter — then updates a different
   * component mid-render, which React reports as "Cannot update a component
   * (`TopBar`) while rendering a different component (`LandscapePlayer`)":
   * `pokeControls` writes the chrome store, and `TopBar` subscribes to it.
   *
   * So the current value is read from state and the next one is computed in a
   * plain handler. The callback is re-made when that state changes; the cost is
   * one new function identity per toggle, against a warning on every lock tap.
   */
  const onToggleLock = useCallback(() => {
    const next = !locked;
    if (locked) {
      // Unlocking brings the chrome back. Leaving it hidden means the user
      // taps "unlock" and then has to tap again to find the controls they
      // just asked to get back.
      pokeControls();
    } else {
      showControlsRef.current = false;
      setChromeVisible(false);
      setMenu(null);
      // A LOCKED FRAME DOES NOT ADVANCE. The lock exists so a phone in a bag
      // cannot pocket-seek; leaving a live "Up next" countdown on that frame
      // lets a pocket do the one thing the lock is for — change the episode
      // with no viewer present. The queue is a decision made now, and locking
      // withdraws it; unlocking does not resurrect it.
      setUpNext(null);
    }
    setLocked(next);
  }, [locked, pokeControls, setUpNext]);

  const onOpenEpisodes = useCallback(() => {
    setMenu(null);
    setPanelOpen(true);
  }, []);
  const onToggleSettingsMenu = useCallback(() => {
    setMenu(menu === 'root' || menu === 'subsSettings' || menu === 'playback' ? null : 'root');
  }, [menu]);
  const onCloseMenu = useCallback(() => setMenu(null), []);
  const onNavigateMenu = useCallback((to: string) => setMenu(to as MenuId), []);
  const onClosePanel = useCallback(() => setPanelOpen(false), []);

  return {
    locked,
    lockedRef,
    menu,
    setMenu,
    panelOpen,
    setPanelOpen,
    hideChrome,
    pokeControls,
    toggleControls,
    holdChrome,
    onToggleLock,
    onOpenEpisodes,
    onToggleSettingsMenu,
    onCloseMenu,
    onNavigateMenu,
    onClosePanel,
  };
}
