// Settings controls. Deliberately generic so adding a preference is a data
// change, not a component change.
//
// THREE ROW SHAPES, ONE ROW:
//
//   <SettingRow label hint />                                  — static text
//   <SettingRow label hint toggle={{ value, onChange }} />      — a SWITCH
//   <SettingRow label hint selected onSelect />                 — a RADIO
//   <SettingRow label hint>{anyControl}</SettingRow>            — custom control
//
// WHY THE SWITCH IS OURS AND NOT REACT NATIVE'S `Switch`. The platform switch is
// two different controls with two different sizes, colours and thumb behaviours
// (Material on Android, Cupertino on iOS), and neither can be themed past
// `trackColor`/`thumbColor` — on this app's near-black palette the Android one
// draws a grey trough beside a grey thumb and reads as disabled. It also animates
// on the native side, so on a cold frame the thumb can arrive before the colour
// does. This one is a Reanimated pill: a track that interpolates its colour and a
// thumb that translates, both on the UI thread, both in the theme's own colours.
//
// WHY THE WHOLE ROW IS THE TARGET. "Tap the label" is the single most common
// miss in a settings screen — the row is the thing that looks like a control, and
// a 46×26 target inside a 60pt-tall row means most of the row does nothing. Every
// row that owns a boolean or a selection therefore handles its OWN press, and the
// control it draws is `pointerEvents="none"` decoration: two hit areas for one
// value is how a tap toggles twice.
//
// WHY THE RADIO ROWS NO LONGER SAY "Use" / "On". A column of two-state words is
// the least scannable possible list: the eye has to read each trailing word to
// find the selected one. A trailing check glyph is a shape, found at a glance, and
// it is what every platform settings app uses. It also removes the "Use" vs "On"
// split, which was two words for one idea and changed depending on whether the row
// was a source or a switch.

import { useEffect, memo, Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { AppIcon } from '@/components/ui/AppIcon';
import { RoundedPressable } from '@/components/ui/RoundedPressable';
import { useTheme } from '@/lib/ui/useTheme';
import { font, radii, spacing } from '@/lib/ui/tokens';

/** Track geometry. The travel is derived, never hand-copied. */
const TRACK_W = 46;
const TRACK_H = 26;
const THUMB = 20;
const PAD = 3;
const TRAVEL = TRACK_W - THUMB - PAD * 2;

/** Off track: a neutral trough that reads as "empty" on the card surface. */
const OFF_TRACK = 'rgba(128,128,128,0.34)';
const OFF_THUMB = '#f2f2f7';

/**
 * The switch itself — VISUAL ONLY.
 *
 * It draws no hit area on purpose: the row it sits in is the control (see the
 * header). Rendering it inside its own `Pressable` as well is the double-toggle
 * bug, and it is why the pressable wrapper below (`SettingSwitch`) exists only for
 * the few call sites that are not a `SettingRow`.
 */
export function SettingToggle({
  value,
  disabled = false,
}: {
  value: boolean;
  disabled?: boolean;
}) {
  const { color } = useTheme();
  const on = useSharedValue(value ? 1 : 0);

  useEffect(() => {
    on.value = withTiming(value ? 1 : 0, {
      // Short enough to feel immediate, long enough to read as movement.
      duration: 170,
      easing: Easing.out(Easing.cubic),
    });
  }, [on, value]);

  const track = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(on.value, [0, 1], [OFF_TRACK, color.accent.base]),
  }));

  /**
   * The thumb INVERTS against the track: white on the trough, near-black on the
   * filled pill. That contrast is what makes "on" legible at a glance without
   * reading the label — a thumb that stayed white would make the on-state look
   * like a slightly brighter off-state.
   */
  const thumb = useAnimatedStyle(() => ({
    transform: [{ translateX: on.value * TRAVEL }],
    backgroundColor: interpolateColor(on.value, [0, 1], [OFF_THUMB, color.bg.primary]),
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.track, { opacity: disabled ? 0.45 : 1 }, track]}
    >
      <Animated.View style={[styles.thumb, thumb]} />
    </Animated.View>
  );
}

/**
 * A switch with its own hit area, for the call sites that are not a `SettingRow`.
 *
 * Kept with its original signature (`value` / `onValueChange`) so every existing
 * usage upgrades to the custom toggle without touching the call site.
 */
export function SettingSwitch({
  value,
  onValueChange,
  disabled = false,
}: {
  value: boolean;
  onValueChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={() => onValueChange(!value)}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      hitSlop={10}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
    >
      <SettingToggle value={value} disabled={disabled} />
    </Pressable>
  );
}

/** A labelled row: text on the left, control on the right. */
export function SettingRow({
  label,
  hint,
  children,
  onPress,
  toggle,
  selected,
  onSelect,
  last,
}: {
  label: string;
  hint?: string;
  children?: ReactNode;
  /** When provided, the whole row becomes tappable (used by custom controls). */
  onPress?: () => void;
  /**
   * A boolean owned by this row. Renders the switch and makes the whole row the
   * switch — see the header for why that is not optional.
   */
  toggle?: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean };
  /** A selection owned by this row: draws a trailing check when true. */
  selected?: boolean;
  /** Makes the row a radio. Required alongside `selected` to be pressable. */
  onSelect?: () => void;
  /**
   * Set by `SettingSection` on its last child, not by call sites.
   *
   * Every row draws its own hairline, which is right for all of them except the
   * last: that line lands INSIDE the card's bottom rounded edge and reads as a
   * seam the card does not have. Suppressed here rather than solved with a
   * separator component, because a separator would be a view per row and this is
   * a boolean.
   */
  last?: boolean;
}) {
  const { color } = useTheme();

  const press =
    onPress ?? (toggle ? () => toggle.onChange(!toggle.value) : onSelect);
  const isSwitch = toggle != null;
  const divider = last
    ? null
    : { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border.muted };

  const content = (
    <>
      <View style={styles.rowText}>
        <Text style={[styles.label, { color: color.text.primary }]}>{label}</Text>
        {hint ? <Text style={[styles.hint, { color: color.text.muted }]}>{hint}</Text> : null}
      </View>
      {toggle ? <SettingToggle value={toggle.value} disabled={toggle.disabled} /> : null}
      {selected !== undefined ? (
        // Fixed slot, so the label does not reflow when the selection moves down
        // the list — a check that pushes its own row's text sideways is the
        // cheapest way to make a settings screen feel unstable.
        <View style={styles.checkSlot}>
          {selected ? (
            <AppIcon name="check" size={18} color={color.accent.base} strokeWidth={2.5} />
          ) : null}
        </View>
      ) : null}
      {children}
    </>
  );

  if (press) {
    return (
      <Pressable
        onPress={press}
        disabled={toggle?.disabled}
        accessibilityRole={isSwitch ? 'switch' : 'radio'}
        accessibilityState={isSwitch ? { checked: toggle.value } : { selected }}
        accessibilityLabel={hint ? `${label}. ${hint}` : label}
        style={({ pressed }) => [styles.row, divider, { opacity: pressed ? 0.62 : 1 }]}
      >
        {content}
      </Pressable>
    );
  }
  return <View style={[styles.row, divider]}>{content}</View>;
}

/**
 * 2–4 option picker. Options are supplied as `[value, label]` tuples and
 * rendered as a row of pills — one tap, no long-press, no dropdown. A dropdown
 * would be the wrong control here: three options fit, and a tap is faster
 * than a menu on a phone.
 */
/**
 * One pill of a segmented control, and it FADES between its two states.
 *
 * It used to swap colour on the same frame, which on a dark card reads as a
 * flicker: a white pill appearing where a grey one was is a step change in the
 * brightest thing on the row. 170ms of colour interpolation — on the UI thread,
 * so the tap never waits for a render — makes the choice look like it moved
 * rather than like the screen redrew.
 *
 * The cost is bounded by the options, not by the screen: these controls have two
 * to four pills each and a settings page carries a handful.
 */
function SegmentOption({
  active,
  label,
  onPress,
  stretch = false,
}: {
  active: boolean;
  label: string;
  onPress: () => void;
  /** Share the track evenly instead of hugging the label. */
  stretch?: boolean;
}) {
  const { color } = useTheme();
  const fill = useSharedValue(active ? 1 : 0);

  useEffect(() => {
    fill.value = withTiming(active ? 1 : 0, {
      duration: 170,
      easing: Easing.out(Easing.cubic),
    });
  }, [active, fill]);

  const background = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      fill.value,
      [0, 1],
      [color.accent.muted, color.accent.base]
    ),
  }));

  // The label inverts WITH the fill, at the same rate — a label that snapped
  // while its pill faded would read as two separate changes.
  const ink = useAnimatedStyle(() => ({
    color: interpolateColor(fill.value, [0, 1], [color.text.secondary, color.bg.primary]),
  }));

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        styles.pillPress,
        { opacity: pressed && !active ? 0.7 : 1 },
        stretch && styles.pillPressStretch,
      ]}
    >
      <Animated.View style={[styles.pill, stretch && styles.pillStretch, background]}>
        {/* A stretched pill gets a fixed share of the card, so a long label
            ("Brightness · Volume") would ellipsize on a narrow phone. Shrinking
            the text to fit keeps the whole word visible, which matters more
            than the two points of size. */}
        <Animated.Text
          style={[styles.pillText, ink]}
          numberOfLines={1}
          adjustsFontSizeToFit={stretch}
          minimumFontScale={0.82}
        >
          {label}
        </Animated.Text>
      </Animated.View>
    </Pressable>
  );
}

export function SettingSegments<T extends string>({
  value,
  options,
  onChange,
  stretch = false,
}: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
  /**
   * Equal-width pills across the card.
   *
   * Off, a pill hugs its label, which is right in a row beside a switch and
   * wrong when the track IS the control: three ragged pills in a 340pt card
   * look like buttons that happen to be there. On, the track reads as one
   * control divided into choices, which is what it is.
   */
  stretch?: boolean;
}) {
  return (
    <View style={styles.segments}>
      {options.map(([v, label]) => (
        <SegmentOption
          key={v}
          active={v === value}
          label={label}
          stretch={stretch}
          onPress={() => onChange(v)}
        />
      ))}
    </View>
  );
}

export function SettingSection({ title, children }: { title: string; children: ReactNode }) {
  const { color } = useTheme();
  // The children are cloned so the last one can drop its divider — see the `last`
  // note on `SettingRow`. `Children.toArray` drops the nulls a `__DEV__` block
  // leaves behind, so "last" means the last row that actually renders.
  const items = Children.toArray(children);

  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: color.text.muted }]}>
        {title.toUpperCase()}
      </Text>
      <View
        style={[
          styles.card,
          { backgroundColor: color.bg.surface, borderColor: color.border.muted },
        ]}
      >
        {items.map((child, i) =>
          isValidElement(child)
            ? cloneElement(child as ReactElement<{ last?: boolean }>, {
                last: i === items.length - 1,
              })
            : child
        )}
      </View>
    </View>
  );
}

/**
 * THE ROW BUTTON — the trailing action of a settings row, as a real button.
 *
 * WHY. Every action on these screens used to be bare coloured text: "Log out",
 * "Clear", "Switch", "Open". Text that happens to be tappable has no edge, no
 * fill and no height, so it does not read as a control next to a switch that
 * clearly is one — and on a row whose label is also a sentence, the eye cannot
 * tell which part to press. The fix is shape, not colour: a pill with a plate.
 *
 * THREE VARIANTS, CHOSEN BY MEANING:
 *   neutral   — the default. A quiet tint plate, primary ink.
 *   danger    — the same plate in red with red ink (Clear, Log out, Reset).
 *   prominent — filled with the accent and inverted ink. For the ONE action the
 *               row exists for when nothing is set up yet: Log in.
 *
 * 32pt tall is deliberate: it sits inside a row without growing it, and the
 * `hitSlop` below gives the finger the 44pt it needs without the plate looking
 * like a banner. The press is `RoundedPressable`'s wash plus a 5% spring — the
 * same feedback the nav plates use, so a tap feels the same everywhere.
 */
export function RowButton({
  label,
  onPress,
  variant = 'neutral',
  disabled = false,
  busy = false,
}: {
  label: string;
  onPress: () => void;
  variant?: 'neutral' | 'danger' | 'prominent';
  disabled?: boolean;
  /**
   * The action is running. The label is replaced by a spinner and the button
   * stops taking taps — a sign-out does three round-trips, and a button that
   * still looks ready invites a second one.
   */
  busy?: boolean;
}) {
  const { color } = useTheme();
  const prominent = variant === 'prominent';
  const danger = variant === 'danger';

  const fill = prominent
    ? color.accent.base
    : danger
      ? 'rgba(248,113,113,0.15)'
      : color.accent.muted;
  const ink = prominent
    ? color.bg.primary
    : danger
      ? color.status.danger
      : color.text.primary;

  return (
    <RoundedPressable
      onPress={onPress}
      disabled={disabled || busy}
      radius={radii.full}
      pressScale={0.05}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      accessibilityLabel={label}
      style={{ opacity: disabled ? 0.45 : 1 }}
    >
      <View style={[styles.rowButton, { backgroundColor: fill }]}>
        {busy ? (
          <ActivityIndicator size="small" color={ink} />
        ) : (
          <Text style={[styles.rowButtonText, { color: ink }]} numberOfLines={1}>
            {label}
          </Text>
        )}
      </View>
    </RoundedPressable>
  );
}

export const SettingRowMemo = memo(SettingRow);

const styles = StyleSheet.create({
  section: {
    marginTop: spacing.xxl,
  },
  sectionTitle: {
    fontSize: 12,
    fontFamily: font.semibold,
    letterSpacing: 0.8,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.sm,
  },
  card: {
    marginHorizontal: spacing.lg,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  rowText: {
    flex: 1,
  },
  label: {
    fontSize: 15,
    fontFamily: font.medium,
  },
  hint: {
    fontFamily: font.regular,
    fontSize: 12,
    lineHeight: 16,
    marginTop: 2,
  },
  track: {
    width: TRACK_W,
    height: TRACK_H,
    borderRadius: TRACK_H / 2,
    padding: PAD,
    justifyContent: 'center',
  },
  thumb: {
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
  },
  checkSlot: {
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segments: {
    flexDirection: 'row',
    gap: 4,
    backgroundColor: 'rgba(128,128,128,0.12)',
    borderRadius: radii.md,
    padding: 3,
  },
  // The hit area is the Pressable, and it is exactly the pill's box — the fill
  // is inside it so the animated colour and the touch target stay one shape.
  pillPress: { alignSelf: 'stretch' },
  pillPressStretch: { flex: 1 },
  pillStretch: { minWidth: 0, paddingHorizontal: spacing.sm },
  pill: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radii.sm,
    minWidth: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillText: {
    fontSize: 13,
    fontFamily: font.semibold,
  },
  // Same width class as the switch (46) and the check slot (18): short labels
  // share one left edge down the column instead of a ragged trailing margin.
  rowButton: {
    height: 32,
    minWidth: 64,
    paddingHorizontal: spacing.md,
    borderRadius: radii.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowButtonText: {
    fontSize: 13,
    fontFamily: font.semibold,
    letterSpacing: 0.2,
  },
});
