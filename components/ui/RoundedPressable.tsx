// A Pressable whose press highlight is ROUNDED BY CONSTRUCTION.
//
// THE PROBLEM THIS SOLVES. `android_ripple` draws inside the view's rectangle
// and only follows the corner radius when the platform decides to clip its
// outline. This app has been adding `overflow: 'hidden'` to rounded buttons to
// get that clip, and it works in some places and not others — the navbar's
// plates, the pill rows and the search field's clear button were all reported
// as square highlights on a rounded control. Betting on a clipping rule that
// holds in one component and not the next is not a design, it is a lottery.
//
// So this does not rely on the platform at all: while the finger is down it
// paints ONE absolutely-positioned view with the same radius as the button,
// above the content. It is a rounded wash on every platform, including iOS,
// where a ripple does not exist and these controls used to have no press
// feedback at all.
//
// WHY THE WASH SITS ON TOP rather than behind the content: an avatar's image
// fills its plate, so a highlight painted underneath would be invisible on
// exactly the button that needs one most.
//
// The trade against a ripple is deliberate. A ripple is a moving circle that
// grows from the finger and can outrun a small control; a wash is the whole
// control acknowledging the touch at once, which on 40px chrome reads as
// crisper.
//
// OPTIONAL PRESS SPRING (`pressScale`), AND WHY IT IS OPT-IN.
//
// The wash is flat on purpose: it costs nothing and it is enough on a control
// you are already looking at. A small scale-down on touch adds the one thing a
// flat wash cannot say — that the thing you are pressing is a physical part of
// the screen — and it runs on the UI thread, so a press never waits on the JS
// thread that is busy loading the screen under it.
//
// It is a prop, defaulted OFF, for a measured reason: `PosterCard`, `MediaRow`,
// `MediaBannerCard` and the schedule rows all use this component, and a home
// screen mounts 80 of those at once. A shared value and an animated style per
// tile is 80 idle animations to hold, on the one screen that already carries
// the most views. So the tiles keep the free version, and the chrome that
// appears a handful of times per screen — nav plates, section links, chips,
// retry — opts in with `pressScale={0.05}`.
//
// No hooks run on the plain path: the scaled variant is a SEPARATE component,
// so a tile that does not ask for the spring pays nothing for it, not even an
// unused shared value.

import type { ReactNode } from 'react';
import {
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

interface Props extends Omit<PressableProps, 'style' | 'children'> {
  children: ReactNode;
  /** Corner radius of the wash. Keep it equal to the container's own radius. */
  radius?: number;
  /**
   * Wash colour. The default is a neutral grey that reads as "pressed" on both
   * themes: it lightens a dark plate and darkens a white one.
   */
  tint?: string;
  style?: StyleProp<ViewStyle>;
  /**
   * How far to shrink while held, as a fraction. `0.05` is 5% — the most that
   * still reads as pressure rather than as movement. Leave it off on anything
   * rendered in a list of more than a handful.
   */
  pressScale?: number;
}

const DEFAULT_TINT = 'rgba(140,140,140,0.26)';

/** Short and shallow: the finger is already down, so this is confirmation. */
const PRESS_IN_MS = 90;

/** The release is a spring, so it settles instead of snapping back. */
const RELEASE_SPRING = { damping: 18, stiffness: 320, mass: 0.6 };

export function RoundedPressable({ pressScale = 0, ...rest }: Props) {
  // Dispatch with no hooks of its own, so the plain path allocates nothing.
  if (pressScale > 0) return <ScaledPressable {...rest} pressScale={pressScale} />;
  return <WashedPressable {...rest} />;
}

/** The original: a rounded wash, no animation, no extra cost. */
function WashedPressable({
  children,
  style,
  radius = 9999,
  tint = DEFAULT_TINT,
  disabled,
  onPressIn,
  onPressOut,
  ...rest
}: Props) {
  return (
    <Pressable
      {...rest}
      disabled={disabled}
      style={style}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
    >
      {({ pressed }) => (
        <>
          {children}
          {pressed && !disabled ? (
            <View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, { borderRadius: radius, backgroundColor: tint }]}
            />
          ) : null}
        </>
      )}
    </Pressable>
  );
}

/**
 * The same control with a spring on it.
 *
 * The animated view sits OUTSIDE the `Pressable` rather than inside it, so the
 * caller's own style — padding, flex direction, fixed size — still applies to
 * the box the press handlers belong to, and the transform is one layer over it.
 * Wrapping the CHILDREN instead would have meant every call site's layout
 * flags had to be repeated on the wrapper.
 */
function ScaledPressable({
  children,
  style,
  radius = 9999,
  tint = DEFAULT_TINT,
  disabled,
  pressScale,
  onPressIn,
  onPressOut,
  ...rest
}: Props) {
  const reduced = useReducedMotion();
  const held = useSharedValue(0);

  const scale = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - held.value * (pressScale ?? 0) }],
  }));

  const handleIn = (e: GestureResponderEvent) => {
    if (!reduced) {
      held.value = withTiming(1, { duration: PRESS_IN_MS, easing: Easing.out(Easing.quad) });
    }
    onPressIn?.(e);
  };

  const handleOut = (e: GestureResponderEvent) => {
    if (!reduced) held.value = withSpring(0, RELEASE_SPRING);
    onPressOut?.(e);
  };

  return (
    <Animated.View style={reduced ? null : scale}>
      <WashedPressable
        {...rest}
        disabled={disabled}
        style={style}
        radius={radius}
        tint={tint}
        onPressIn={handleIn}
        onPressOut={handleOut}
      >
        {children}
      </WashedPressable>
    </Animated.View>
  );
}
