// The player's OFFLINE card — its own component (18 Dec).
//
// It used to be `PlaybackErrorCard` in its amber variant. Offline is not a
// playback failure: it names the connection, says playback continues by itself
// when the network returns, and shows the time playback will resume from.
//
// WHAT IS HERE:
//   - a dark scrim that takes every touch, so nothing under the card can be
//     pressed while it is up;
//   - a pulsing wifi-off ring — the app's one connection glyph, in amber. The
//     pulse is Reanimated's, on the UI thread, and it stops under reduced
//     motion;
//   - the resume time: the playhead where the buffer ran out, or "Starts from
//     0:00" when nothing has played yet;
//   - Retry, Change source (only when there is more than one source and the
//     per-episode hop budget allows it) and Go back;
//   - a fade-out when the connection returns. The screen clears its error the
//     moment the network is back, so the card latches its words and fades out
//     on its own before it unmounts.
//
// No blur and no new native module: solid scrim, SVG icon, Reanimated opacity
// and scale only.

import { memo, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { AppIcon } from '@/components/ui/AppIcon';
import { CardButton } from './PlayerCards';
import { SURFACE } from './playerStyles';
import { CLOCK_FONT, formatClock } from '@/lib/player/format';
import { font, radii } from '@/lib/ui/tokens';

const FADE_IN_MS = 180;
const FADE_OUT_MS = 240;
const PULSE_MS = 1100;

const AMBER = '#FBBF24';

export interface OfflineCardProps {
  /** True while the player is showing the offline card. */
  visible: boolean;
  /** Seconds where playback will continue, 0 when nothing has played yet. */
  resumeAt: number;
  /** Number of sources in the list. */
  sourceCount: number;
  /** How many more "Change source" hops this episode allows. */
  changeSourceLeft: number;
  onRetry: () => void;
  onChangeSource: () => void;
  onBack: () => void;
}

export const OfflineCard = memo(function OfflineCard({
  visible,
  resumeAt,
  sourceCount,
  changeSourceLeft,
  onRetry,
  onChangeSource,
  onBack,
}: OfflineCardProps) {
  const reduced = useReducedMotion();
  const fade = useSharedValue(0);
  const pulse = useSharedValue(0);
  const [mounted, setMounted] = useState(visible);
  // Latch the words while the card fades out: reconnect clears the error and
  // the resume value in the same commit, and a card on its way out must not
  // change its sentence.
  const latchRef = useRef({ resumeAt, sourceCount, changeSourceLeft });
  if (visible) latchRef.current = { resumeAt, sourceCount, changeSourceLeft };

  useEffect(() => {
    if (visible) {
      setMounted(true);
      fade.value = withTiming(1, { duration: FADE_IN_MS, easing: Easing.out(Easing.quad) });
      return;
    }
    fade.value = withTiming(0, { duration: FADE_OUT_MS, easing: Easing.in(Easing.quad) }, (done) => {
      'worklet';
      if (done) runOnJS(setMounted)(false);
    });
  }, [visible, fade]);

  useEffect(() => {
    if (reduced) return;
    pulse.value = withRepeat(
      withTiming(1, { duration: PULSE_MS, easing: Easing.inOut(Easing.quad) }),
      -1,
      true
    );
    return () => cancelAnimation(pulse);
  }, [reduced, pulse]);

  const fadeStyle = useAnimatedStyle(() => ({ opacity: fade.value }));
  const ringStyle = useAnimatedStyle(() => {
    if (reduced) return { opacity: 1, transform: [{ scale: 1 }] };
    return {
      opacity: 0.62 + pulse.value * 0.38,
      transform: [{ scale: 0.94 + pulse.value * 0.08 }],
    };
  });

  if (!mounted) return null;

  const latch = latchRef.current;
  const resume = Number.isFinite(latch.resumeAt) ? Math.max(0, latch.resumeAt) : 0;
  const count = Number.isFinite(latch.sourceCount) ? Math.max(0, Math.floor(latch.sourceCount)) : 0;
  const left = Number.isFinite(latch.changeSourceLeft)
    ? Math.max(0, Math.floor(latch.changeSourceLeft))
    : 0;
  const canChange = count > 1 && left > 0;

  return (
    <Animated.View style={[styles.scrim, fadeStyle]} pointerEvents={visible ? 'auto' : 'none'}>
      <View style={styles.card}>
        <Animated.View style={[styles.iconRing, ringStyle]}>
          <AppIcon name="wifiOff" size={30} color={AMBER} strokeWidth={2} />
        </Animated.View>
        <Text style={styles.kicker}>CONNECTION</Text>
        <Text style={styles.title}>{"You're offline"}</Text>
        <Text style={styles.body}>
          Playback will start automatically when the connection returns.
        </Text>
        <View style={styles.resumeRow}>
          <Text style={styles.resumeLabel}>{resume > 0 ? 'Resumes from' : 'Starts from'}</Text>
          <Text style={styles.resumeTime}>{formatClock(resume)}</Text>
        </View>
        <View style={styles.actions}>
          <CardButton label="Retry" icon="refresh" variant="primary" onPress={onRetry} />
          {canChange ? (
            <CardButton
              label="Change source"
              icon="layers"
              variant="quiet"
              onPress={onChangeSource}
            />
          ) : null}
          <CardButton label="Go back" icon="back" variant="ghost" onPress={onBack} />
        </View>
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  /** Dark scrim: opaque enough to read on any frame, and it takes every touch. */
  scrim: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    backgroundColor: 'rgba(0,0,0,0.78)',
  },
  card: {
    width: '100%',
    maxWidth: 380,
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 16,
    borderRadius: radii.xl + 4,
    // The opaque base the settings panel and the error card use — see the note
    // in `PlayerCards.tsx` on translucent + rounded + elevated cards on Android.
    backgroundColor: SURFACE.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
    borderTopColor: 'rgba(255,255,255,0.24)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.55,
    shadowRadius: 30,
  },
  /** The pulsing wifi-off ring. */
  iconRing: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(251,191,36,0.12)',
    borderWidth: 1.5,
    borderColor: 'rgba(251,191,36,0.45)',
    marginBottom: 6,
  },
  kicker: {
    color: 'rgba(255,255,255,0.42)',
    fontFamily: font.semibold,
    fontSize: 10,
    letterSpacing: 1.6,
  },
  title: {
    color: '#fff',
    fontFamily: font.bold,
    fontSize: 18,
    lineHeight: 24,
    textAlign: 'center',
  },
  body: {
    color: 'rgba(255,255,255,0.72)',
    fontFamily: font.regular,
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    maxWidth: 340,
    marginTop: 2,
  },
  /** The resume time: the playhead playback continues from. */
  resumeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radii.full,
    backgroundColor: 'rgba(251,191,36,0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(251,191,36,0.32)',
  },
  resumeLabel: {
    color: 'rgba(255,255,255,0.66)',
    fontFamily: font.medium,
    fontSize: 12,
  },
  resumeTime: {
    ...CLOCK_FONT,
    color: '#fff',
    fontSize: 13,
  },
  actions: {
    width: '100%',
    gap: 8,
    marginTop: 14,
  },
});
