// The surface that says "this app does not play that".
//
// MOUNTED ONCE, AT THE ROOT, over everything — see `lib/ui/notice.ts` for why
// this is a module-scope notice rather than per-screen state, and why it is not
// a native `Alert`.
//
// THE LOOK. A quiet pill near the bottom: the app's own elevated surface, a
// hairline border, one line of text, no icon, no button. It is an
// acknowledgement, so it has to be legible in a glance and then gone. Nothing
// animates but opacity and an 8dp rise, and both run on the native driver — a
// refusal is not an occasion to spend the JS thread on a spring.
//
// THE TIMING is 2.4s visible + 180ms fade. Long enough to read a sentence of
// this length twice, short enough that a second tap is not made to wait behind
// it. A newer notice resets both the timer and the id, so the sentence on
// screen always belongs to the last tap.
//
// IT DOES NOT STEAL TOUCHES. `pointerEvents="none"` means a notice over a rail
// cannot turn the next tap into a dismissal — the user's next action stays the
// action they meant.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { font, radii, spacing } from '@/lib/ui/tokens';
import { useTheme } from '@/lib/ui/useTheme';
import { dismissNotice, getNotice, subscribeNotice } from '@/lib/ui/notice';

const SHOW_MS = 2400;
const FADE_IN_MS = 160;
const FADE_OUT_MS = 180;
const RISE_PX = 8;

export function NoticeHost() {
  const { color } = useTheme();
  const insets = useSafeAreaInsets();
  const notice = useSyncExternalStore(subscribeNotice, getNotice, getNotice);

  /**
   * The text is LOCAL state, not read straight off the store, and that is what
   * makes the exit animate: the store clears the moment the timer fires, so a
   * surface that rendered `notice.text` would vanish in one frame and skip the
   * fade. `text` keeps the last sentence mounted until the fade finishes.
   */
  const [text, setText] = useState<string | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;
  const lift = useRef(new Animated.Value(RISE_PX)).current;

  useEffect(() => {
    if (notice == null) return;
    setText(notice.text);
    opacity.setValue(0);
    lift.setValue(RISE_PX);
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: FADE_IN_MS,
        useNativeDriver: true,
      }),
      Animated.timing(lift, {
        toValue: 0,
        duration: FADE_IN_MS + 40,
        useNativeDriver: true,
      }),
    ]).start();

    const timer = setTimeout(() => {
      Animated.timing(opacity, {
        toValue: 0,
        duration: FADE_OUT_MS,
        useNativeDriver: true,
      }).start(({ finished }) => {
        // Only the notice this effect started for may clear the surface. A
        // second refusal arrived mid-fade would otherwise disappear early.
        if (finished) {
          setText(null);
          dismissNotice(notice.id);
        }
      });
    }, SHOW_MS);

    return () => clearTimeout(timer);
  }, [notice, opacity, lift]);

  if (text == null) return null;

  return (
    <View
      pointerEvents="none"
      style={[styles.wrap, { bottom: insets.bottom + 72 }]}
    >
      <Animated.View
        style={[
          styles.pill,
          {
            backgroundColor: color.bg.elevated,
            borderColor: color.border.muted,
            opacity,
            transform: [{ translateY: lift }],
          },
        ]}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        <Text style={[styles.text, { color: color.text.primary }]}>{text}</Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    zIndex: 1000,
    elevation: 12,
  },
  pill: {
    maxWidth: 420,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  text: {
    fontSize: 13,
    fontFamily: font.medium,
    textAlign: 'center',
    lineHeight: 18,
  },
});
