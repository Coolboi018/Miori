// Temporary debug overlay for the fullscreen player (17 Dec).
//
// Reads ONLY from refs on its own 250 ms timer: it adds no state to
// PlayerScreen and triggers no re-render there, so playback timing is
// unchanged.
//
// Available in development (Expo Go) and in any build with
// EXPO_PUBLIC_PLAYER_DEBUG=1 at bundle time (the `preview` profile in eas.json
// sets it). Release APKs have neither, so they drop the overlay and its toggle.
// The on/off switch lives in the player settings panel under "Auto-skip";
// it starts off every time the player opens.

import { useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import type { RefObject } from 'react';
import { playerEventLog } from '@/lib/player/session/eventLog';

/** Development builds or builds with EXPO_PUBLIC_PLAYER_DEBUG=1. */
export const PLAYER_DEBUG_ENABLED = __DEV__ || process.env.EXPO_PUBLIC_PLAYER_DEBUG === '1';

export type PlayerDebugTerms = {
  desiredPlaying: boolean;
  upNext: boolean;
  startingPlayback: boolean;
  playerLoading: boolean;
  qualityPreparing: boolean;
  seekPending: boolean;
  awaitingTarget: boolean;
  resumeSeeking: boolean;
  recovering: boolean;
  switching: boolean;
  firstFrame: boolean;
  playbackProgress: boolean;
  loadStageUp: boolean;
  offlineWaiting: boolean;
  transportOff: boolean;
};

export type PlayerDebugSnapshot = {
  loadState: 'opening' | 'seeking' | 'none';
  isBuffering: boolean;
  spinnerVisible: boolean;
  lastLoadReason: string;
  terms: Partial<PlayerDebugTerms>;
};

export type DebugPlayer = {
  status?: string;
  playing?: boolean;
};

/**
 * Debug-only write: does nothing unless the overlay is enabled in this build.
 * Also appends to the shared event log (memory only, last 200), so the overlay
 * shows the recent reasons instead of only the newest one.
 */
export function markLoadReason(ref: { current: PlayerDebugSnapshot }, reason: string): void {
  if (PLAYER_DEBUG_ENABLED) {
    ref.current.lastLoadReason = reason;
    playerEventLog.push({ reason });
  }
}

type Props = {
  debugRef: RefObject<PlayerDebugSnapshot>;
  playerRef: RefObject<DebugPlayer | null>;
};

const bit = (v: boolean | undefined) => (v === undefined ? '-' : v ? '1' : '0');

export default function PlayerDebugOverlay({ debugRef, playerRef }: Props) {
  // The overlay re-renders itself; PlayerScreen never subscribes to this.
  const [, setTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setTick((t) => (t + 1) % 1_000_000), 250);
    return () => clearInterval(id);
  }, []);

  let status = 'released';
  let playing = false;
  try {
    const p = playerRef.current;
    status = p?.status ?? 'none';
    playing = p?.playing ?? false;
  } catch {
    // The native player was released between the timer and this read.
  }

  const snap = debugRef.current;
  const t = snap.terms;
  const line1 = `want=${bit(t.desiredPlaying)} upNext=${bit(t.upNext)} start=${bit(t.startingPlayback)} load=${bit(t.playerLoading)} qPrep=${bit(t.qualityPreparing)} seekP=${bit(t.seekPending)}`;
  const line2 = `owed=${bit(t.awaitingTarget)} resumeS=${bit(t.resumeSeeking)} recov=${bit(t.recovering)} switch=${bit(t.switching)} frame=${bit(t.firstFrame)} prog=${bit(t.playbackProgress)}`;
  const line3 = `stage=${bit(t.loadStageUp)} offWait=${bit(t.offlineWaiting)} off=${bit(t.transportOff)}`;
  const logLine = playerEventLog
    .recent(4)
    .map((e) => e.reason)
    .join(' > ');

  return (
    <View style={styles.box} pointerEvents="none">
      <Text style={styles.line}>loadState: {snap.loadState}</Text>
      <Text style={styles.line}>player.status: {status}</Text>
      <Text style={styles.line}>player.playing: {String(playing)}</Text>
      <Text style={styles.line}>isBuffering: {String(snap.isBuffering)}</Text>
      <Text style={styles.line}>spinnerVisible: {String(snap.spinnerVisible)}</Text>
      <Text style={styles.line}>lastLoadReason: {snap.lastLoadReason}</Text>
      <Text style={styles.line}>
        {line1.split(' ').slice(0, 3).join(' ')} {line2.split(' ').slice(0, 3).join(' ')}
      </Text>
      <Text style={styles.line}>
        {line1.split(' ').slice(3).join(' ')} {line2.split(' ').slice(3).join(' ')}
      </Text>
      <Text style={styles.line}>{line3}</Text>
      <Text style={styles.line}>log: {logLine || '-'}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    position: 'absolute',
    top: 48,
    left: 12,
    zIndex: 999,
    elevation: 999,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 6,
    backgroundColor: 'rgba(0,0,0,0.72)',
  },
  line: {
    color: '#8CF5A8',
    fontSize: 11,
    lineHeight: 15,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },
});
