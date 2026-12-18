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
//   - the resume time, inline in the body: the playhead where the buffer ran
//     out, or the plain "starts automatically" line when nothing has played;
//   - one row of actions: Retry (white) and Change source (only when there is
//     more than one source and the per-episode hop budget allows it), with
//     Go back as a quiet text link below — three stacked 46dp buttons made
//     the card taller than a landscape phone. Tapping Retry while still
//     offline says so under the buttons for a moment, because the screen's
//     offline branch is otherwise a no-op and the tap looked ignored;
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
import { RoundedPressable } from '@/components/ui/RoundedPressable';
import { CardButton } from './PlayerCards';
import { SURFACE } from './playerStyles';
import { CLOCK_FONT, formatClock } from '@/lib/player/format';
import { isOffline } from '@/lib/net/connectivity';
import { font, radii } from '@/lib/ui/tokens';

const FADE_IN_MS = 180;
const FADE_OUT_MS = 240;
const PULSE_MS = 1100;
const NOTICE_MS = 2400;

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
  const [notice, setNotice] = useState(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Latch the words while the card fades out: reconnect clears the error and
  // the resume value in the same commit, and a card on its way out must not
  // change its sentence.
  const latchRef = useRef({ resumeAt, sourceCount, changeSourceLeft });
  if (visible) latchRef.current = { resumeAt, sourceCount, changeSourceLeft };

  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    },
    []
  );
  useEffect(() => {
    if (!visible) setNotice(false);
  }, [visible]);

  /**
   * Retry while the device is still offline is a guaranteed no-op in the
   * screen (it re-asserts the same error), so acknowledge the tap here:
   * a short "Still offline" line under the buttons.
   */
  const handleRetry = () => {
    const blocked = isOffline();
    onRetry();
    if (!blocked) return;
    setNotice(true);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(false), NOTICE_MS);
  };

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
        <View style={styles.header}>
          <Animated.View style={[styles.iconRing, ringStyle]}>
            <AppIcon name="wifiOff" size={24} color={AMBER} strokeWidth={2} />
          </Animated.View>
          <View style={styles.copy}>
            <Text style={styles.kicker}>CONNECTION</Text>
            <Text style={styles.title}>{"You're offline"}</Text>
            <Text style={styles.body}>
              {resume > 0 ? (
                <>
                  Playback resumes from{' '}
                  <Text style={styles.resumeTime}>{formatClock(resume)}</Text> when the
                  connection returns.
                </>
              ) : (
                'Playback will start automatically when the connection returns.'
              )}
            </Text>
          </View>
        </View>

        <View style={styles.actions}>
          <View style={styles.actionSlot}>
            <CardButton label="Retry" icon="refresh" variant="primary" onPress={handleRetry} />
          </View>
          {canChange ? (
            <View style={styles.actionSlot}>
              <CardButton
                label="Change source"
                icon="layers"
                variant="quiet"
                onPress={onChangeSource}
              />
            </View>
          ) : null}
        </View>

        {notice ? (
          <Text style={styles.notice} accessibilityLiveRegion="polite">
            Still offline — check your connection.
          </Text>
        ) : null}

        <RoundedPressable
          onPress={onBack}
          radius={radii.md}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          style={styles.backPress}
        >
          <View style={styles.back}>
            <AppIcon name="back" size={14} color="rgba(255,255,255,0.6)" strokeWidth={2.2} />
            <Text style={styles.backText}>Go back</Text>
          </View>
        </RoundedPressable>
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
    maxWidth: 440,
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 10,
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
  /** Icon beside the words, not above them: three stacked buttons plus a
   *  centred glyph was taller than a landscape phone. */
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    width: '100%',
  },
  /** The pulsing wifi-off ring. */
  iconRing: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(251,191,36,0.12)',
    borderWidth: 1.5,
    borderColor: 'rgba(251,191,36,0.45)',
  },
  copy: {
    flex: 1,
    gap: 2,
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
    fontSize: 17,
    lineHeight: 22,
  },
  body: {
    color: 'rgba(255,255,255,0.72)',
    fontFamily: font.regular,
    fontSize: 13,
    lineHeight: 18,
  },
  resumeTime: {
    ...CLOCK_FONT,
    color: '#fff',
    fontSize: 13,
  },
  actions: {
    width: '100%',
    flexDirection: 'row',
    gap: 8,
  },
  /** One equal half of the action row; `CardButton` keeps its own full width. */
  actionSlot: {
    flex: 1,
  },
  notice: {
    color: AMBER,
    fontFamily: font.medium,
    fontSize: 12,
    lineHeight: 16,
    textAlign: 'center',
  },
  backPress: {
    alignSelf: 'center',
    borderRadius: radii.md,
  },
  back: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 32,
    paddingHorizontal: 12,
  },
  backText: {
    color: 'rgba(255,255,255,0.6)',
    fontFamily: font.medium,
    fontSize: 13,
  },
});
