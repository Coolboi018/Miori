// The 404 route, in the app's own chrome.
//
// THIS WAS THE TEMPLATE'S SCREEN, and it was the last thing keeping
// `components/Themed.tsx` — a light/dark pair — in the bundle. This app's
// chrome is hardcoded dark in both colour schemes, so on a phone in light mode
// the template's page was a white screen over a near-black app, with a stock
// blue link under it. A 404 is rare, but it is not unreachable: a stale link,
// a deep link into a title that has been deleted, or a route that a rename
// dropped all land here.
//
// Nothing is themed by a wrapper any more. `useTheme` is what every other
// screen reads, and this draws the same background as the stack's own
// `contentStyle` so the page cannot flash a different colour on its way in.
//
// `router.replace` rather than `Link`: this screen should not stay in the
// history, because a back gesture from home would return to the 404.
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '@/components/ui/AppIcon';
import { font, radii, spacing } from '@/lib/ui/tokens';
import { useTheme } from '@/lib/ui/useTheme';

export default function NotFoundScreen() {
  const { color } = useTheme();

  return (
    <View style={[styles.root, { backgroundColor: color.bg.primary }]}>
      <AppIcon name="alert" size={32} color={color.text.muted} strokeWidth={2} />
      <Text style={[styles.title, { color: color.text.primary }]}>
        This screen does not exist
      </Text>
      <Text style={[styles.body, { color: color.text.muted }]}>
        The link may be out of date. Everything you were watching is still on your
        list.
      </Text>
      <Pressable
        onPress={() => router.replace('/(tabs)')}
        accessibilityRole="button"
        accessibilityLabel="Go home"
        style={({ pressed }) => [
          styles.btn,
          { backgroundColor: color.accent.base, opacity: pressed ? 0.85 : 1 },
        ]}
      >
        <Text style={[styles.btnText, { color: color.bg.primary }]}>Go home</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xxl,
  },
  title: {
    fontSize: 19,
    fontFamily: font.bold,
    textAlign: 'center',
    marginTop: spacing.sm,
  },
  body: {
    fontSize: 13,
    fontFamily: font.regular,
    lineHeight: 19,
    textAlign: 'center',
    maxWidth: 320,
  },
  btn: {
    marginTop: spacing.lg,
    minHeight: 44,
    paddingHorizontal: spacing.xl,
    justifyContent: 'center',
    borderRadius: radii.full,
  },
  btnText: {
    fontSize: 15,
    fontFamily: font.semibold,
  },
});
