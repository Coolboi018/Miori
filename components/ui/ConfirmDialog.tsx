// "Are you sure?" — the dialog a destructive row has to ask through.
//
// WHY NOT `Alert.alert`. Same three reasons `SignInGate` gives, and the same
// reason `lib/ui/notice.ts` exists: a native alert is styled by the OS, so it
// arrives looking like a different app, and on Android it cannot be themed to
// this palette at all. This is a centred card in the house surface colours, so a
// question about THIS app looks like it belongs to it.
//
// WHY THE PRIMARY IS FILLED RED when `danger` is set. The two answers to "clear
// all caches?" are not equal, and a dialog that draws them at the same weight
// makes the wrong one easier to hit. Red is the app's existing danger role — the
// same colour as the button that opened this.
//
// THE PRIMARY ALSO SPINS. These dialogs sit in front of work that touches the
// network and the disk (a sign-out does three round-trips), so the confirm button
// becomes a spinner while `busy` is true and the dialog cannot be dismissed
// twice. Without that, a slow sign-out invites a second tap.
import { useCallback, useEffect } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/lib/ui/useTheme';
import { font, motion, radii, spacing } from '@/lib/ui/tokens';

export function ConfirmDialog({
  visible,
  title,
  body,
  confirmLabel,
  cancelLabel = 'Cancel',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  body?: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Fills the primary with the danger colour. For anything that removes data. */
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { color } = useTheme();
  const insets = useSafeAreaInsets();
  const progress = useSharedValue(0);

  useEffect(() => {
    if (visible) progress.value = withTiming(1, { duration: motion.normal });
  }, [visible, progress]);

  /** Animate out before unmounting, or the card is cut off mid-flight. */
  const dismiss = useCallback(() => {
    if (busy) return;
    progress.value = withTiming(0, { duration: motion.fast }, (finished) => {
      if (finished) runOnJS(onCancel)();
    });
  }, [busy, progress, onCancel]);

  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const cardStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: 0.94 + progress.value * 0.06 }],
  }));

  const confirmFill = danger ? color.status.danger : color.accent.base;
  const confirmInk = danger ? '#ffffff' : color.bg.primary;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={dismiss}
    >
      <View style={styles.root}>
        <Animated.View
          style={[StyleSheet.absoluteFill, { backgroundColor: color.bg.overlay }, scrimStyle]}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={dismiss}
            accessibilityRole="button"
            accessibilityLabel="Dismiss"
          />
        </Animated.View>

        <Animated.View
          accessibilityViewIsModal
          style={[
            styles.card,
            {
              backgroundColor: color.bg.elevated,
              borderColor: color.border.muted,
              marginBottom: insets.bottom,
            },
            cardStyle,
          ]}
        >
          <Text style={[styles.title, { color: color.text.primary }]}>{title}</Text>
          {body ? (
            <Text style={[styles.body, { color: color.text.secondary }]}>{body}</Text>
          ) : null}

          <View style={styles.actions}>
            <Pressable
              onPress={onConfirm}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={confirmLabel}
              accessibilityState={{ disabled: busy, busy }}
              style={({ pressed }) => [
                styles.primary,
                { backgroundColor: confirmFill, opacity: pressed ? 0.85 : 1 },
              ]}
            >
              {busy ? (
                <ActivityIndicator size="small" color={confirmInk} />
              ) : (
                <Text style={[styles.primaryText, { color: confirmInk }]}>{confirmLabel}</Text>
              )}
            </Pressable>

            <Pressable
              onPress={dismiss}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={cancelLabel}
              hitSlop={8}
              style={({ pressed }) => [
                styles.secondary,
                { opacity: pressed || busy ? 0.5 : 1 },
              ]}
            >
              <Text style={[styles.secondaryText, { color: color.text.secondary }]}>
                {cancelLabel}
              </Text>
            </Pressable>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    borderRadius: radii.xl + 4,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xl,
    paddingBottom: spacing.md,
    gap: spacing.md,
  },
  title: {
    fontSize: 18,
    fontFamily: font.semibold,
    lineHeight: 24,
    textAlign: 'center',
  },
  body: {
    fontSize: 13,
    fontFamily: font.regular,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: -spacing.xs,
  },
  actions: { gap: spacing.xs, marginTop: spacing.xs },
  primary: {
    height: 48,
    borderRadius: radii.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: { fontSize: 15, fontFamily: font.bold, letterSpacing: 0.2 },
  secondary: { height: 44, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { fontSize: 14, fontFamily: font.medium },
});
