// The pill that draws `showToast`'s sentence.
//
// Mounted ONCE in the root layout, above the Stack, so a toast raised from a
// press handler on any screen — and a route change a frame later — cannot strand
// it. Same posture as `NetworkBanner`: `pointerEvents="none"`, because this
// reports a fact and must never eat the tap the user is already making.
//
// ABOVE THE TAB BAR, NOT AT THE EDGE. `bottom` is the safe-area inset plus the
// bar's height, so the pill sits in the gap between the tab bar and the content
// instead of on top of the tab labels. It is a static offset rather than a
// measured bar height on purpose: the bar is a fixed, tokenised height, and a
// measurement here would be a second source of truth for it.

import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useToast } from '@/lib/ui/toast';
import { font, radii } from '@/lib/ui/tokens';

/** Tab bar height + a margin. Matches the bar's own token. */
const ABOVE_TAB_BAR = 84;

export function ToastHost() {
  const toast = useToast();
  const insets = useSafeAreaInsets();

  if (!toast) return null;

  return (
    <View
      pointerEvents="none"
      style={[styles.wrap, { bottom: insets.bottom + ABOVE_TAB_BAR }]}
    >
      {/* `key` on the id: a second toast has to remount, or Reanimated keeps the
          first one's entering animation and the text swaps with no motion. */}
      <Animated.View
        key={toast.id}
        entering={FadeIn.duration(180)}
        exiting={FadeOut.duration(160)}
        style={styles.pill}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        <Text style={styles.text} numberOfLines={2}>
          {toast.message}
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 20,
    right: 20,
    alignItems: 'center',
    zIndex: 1001,
    elevation: 1001,
  },
  pill: {
    maxWidth: '100%',
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: radii.full,
    // The same near-black as the offline pill, so the two read as one family
    // and neither depends on the light/dark palette underneath.
    backgroundColor: 'rgba(20, 20, 24, 0.96)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
  text: {
    color: '#F2F3F8',
    fontFamily: font.medium,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
  },
});
