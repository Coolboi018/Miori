// Player chrome atoms.
//
// This file used to carry the whole settings popover; the popover has grown up
// into the full right-hand settings panel (`SettingsPanel.tsx`, the episode
// panel's sibling) — what stays here is the shared vocabulary the chrome and
// the panel both speak:
//
//  - `MenuRow` — one option row. `hint` is the right-side annotation (a
//    resolution, a source index, the current value of a drill-in entry), `to`
//    marks a NAVIGATION row (drill into that panel view), `selected`/
//    `disabled` are the row states the panel paints.
//  - `Trigger` — the bottom-bar chip. Its width is its own business and never
//    the row's (see Chrome.tsx's four-slots comment for why the column, not
//    the chip, owns geometry).

import { memo, useCallback } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { AppIcon } from '@/components/ui/AppIcon';
import { font, radii } from '@/lib/ui/tokens';
import { SURFACE } from './playerStyles';

export interface MenuRow {
  key: string;
  label: string;
  /** Right-side annotation, e.g. "(current)" or a resolution hint. */
  hint?: string;
  /** A drill-in target — pressing this row opens that panel view. */
  to?: string;
  /**
   * Domain caption for the root drill-in list — consecutive rows sharing a
   * `group` render as one captioned box ("Playback", "Subtitles").
   */
  group?: string;
  selected?: boolean;
  disabled?: boolean;
  /**
   * Faded but still actionable.
   *
   * `disabled` means "pressing this does nothing", which is right for a provider
   * that did not answer this resolve. A source the SESSION is skipping is a
   * different state: the app will not route to it by itself, but a tap is a
   * legitimate "try it once now" (see the source picker's handler). Disabling it
   * would strand a provider that has recovered but has not played a frame yet.
   */
  muted?: boolean;
  /**
   * WORK IS HAPPENING FOR THIS ROW.
   *
   * The trailing slot (check / chevron) becomes a spinner. Used by the source
   * sheet's "Refresh sources…" while the providers are being re-asked: the wait
   * belongs to the list the viewer is looking at, not to the video behind it.
   */
  busy?: boolean;
}

export const Trigger = memo(function Trigger({
  icon,
  label,
  active,
  disabled,
  onPress,
}: {
  icon: 'speed' | 'quality' | 'layers' | 'subtitles' | 'subtitlesOff' | 'audio' | 'volumeOn' | 'volumeOff';
  label: string;
  active?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  /**
   * THE CHIP NODS.
   *
   * The fill already changes while held, which is the state; this adds the
   * physical answer — a 4% dip with a spring back. Small on purpose: these chips
   * sit in a fixed-width column, and a chip that visibly shrinks away from its
   * neighbours reads as a wobble in the bar rather than as feedback.
   */
  const reduced = useReducedMotion();
  const held = useSharedValue(0);
  const motion = useAnimatedStyle(() => ({ transform: [{ scale: 1 - held.value * 0.04 }] }));
  const onPressIn = useCallback(() => {
    if (!reduced) held.value = withTiming(1, { duration: 90, easing: Easing.out(Easing.quad) });
  }, [held, reduced]);
  const onPressOut = useCallback(() => {
    if (!reduced) held.value = withSpring(0, { damping: 18, stiffness: 320, mass: 0.6 });
  }, [held, reduced]);

  return (
    <Pressable
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      hitSlop={6}
      style={({ pressed }) => [
        styles.trigger,
        active ? styles.triggerActive : null,
        disabled ? styles.triggerDisabled : null,
        pressed && !disabled ? styles.triggerPressed : null,
      ]}
    >
      <Animated.View style={[styles.triggerInner, motion]}>
        <AppIcon
          name={icon}
          size={18}
          color={disabled ? 'rgba(255,255,255,0.35)' : '#fff'}
          strokeWidth={2}
        />
        <Text style={styles.triggerLabel} numberOfLines={1}>
          {label}
        </Text>
      </Animated.View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    // A CHIP, not a pill. See `Chrome.tsx`'s shape hierarchy: circles are for
    // transport only, so a chip is a soft-cornered box like every other piece of
    // chrome in the player. Full-round pills here made the bottom bar look like
    // a second row of buttons.
    borderRadius: radii.lg,
    backgroundColor: SURFACE.fill,
    // The edge is the whole point: a flat 10% white fill is invisible over a
    // pale sky, and the chip then reads as a label floating on the video. Same
    // 0.14 the tab pill and the settings card use.
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: SURFACE.edge,
    maxWidth: '100%',
    alignSelf: 'center',
  },
  // The content only: the scale must not move the chip's outer box, or the
  // neighbour gaps breathe while the finger is down.
  triggerInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minWidth: 0,
  },
  triggerActive: {
    backgroundColor: SURFACE.fillActive,
    borderColor: 'rgba(255,255,255,0.24)',
  },
  triggerDisabled: {
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderColor: SURFACE.edgeSoft,
  },
  triggerPressed: {
    backgroundColor: SURFACE.fillPressed,
  },
  triggerLabel: {
    flexShrink: 1,
    color: '#fff',
    fontFamily: font.semibold,
    fontSize: 13,
    lineHeight: 16,
    letterSpacing: 0.3,
  },
});
