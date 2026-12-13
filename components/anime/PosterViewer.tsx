// Full-screen poster viewer for the detail screen.
//
// TAP THE POSTER, GET THE POSTER — the whole poster, uncropped, and zoomable.
//
// ART: AniList's `extraLarge` and nothing else. This screen is where the user
// looks AT the poster, so it must be the same picture the page shows.
//
// WHY THE GESTURES ARE NOT HAND-ROLLED ANY MORE.
//
// The first version used `PanResponder`, on the reasoning that the app has no
// gesture library and one sheet is not worth a dependency. Two things were wrong
// with it. The serious one was a plain bug: a single tap dismissed the sheet, so
// the FIRST tap of a double tap closed the viewer and the second one had nothing
// to zoom. The other was structural — multi-touch had to be re-derived from
// `evt.nativeEvent.touches` by hand, which meant pinch start, focal anchoring and
// the moment a second finger lands were all re-implemented rather than declared.
//
// So the platform's own recognisers do it: `react-native-gesture-handler` (already
// an Expo Go module; `npx expo install` pinned 3.3.0 to this SDK) composed with
// reanimated 4, which the app already uses. Declaring the gestures also means the
// single tap WAITS for the double tap to fail, which is exactly the timing the
// hand-rolled version got wrong.
//
//   pinch        1..4x, anchored on the point between the fingers
//   double tap   2.5x on the tapped point, or back to fit
//   drag         only when zoomed, clamped so an edge cannot leave the frame
//   single tap   dismiss, and only at 1x — a tap while zoomed must not close the
//                sheet, or every attempt to inspect a corner would lose the poster

import { Image } from 'expo-image';
import { useCallback, useEffect, useMemo } from 'react';
import { Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/ui/AppIcon';
import { font, layout, radii, spacing } from '@/lib/ui/tokens';

/** Ceiling for tablets and landscape. A poster drawn wider than this is soft anyway. */
const MAX_WIDTH = 560;
/** Room kept above and below the art for the close button, hint and safe areas. */
const CHROME_H = 148;
const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;
const FIT_EPSILON = 1.01;
const SPRING_BACK = { duration: 180 };

/** `Math.min(clamped)` as a worklet, so the UI thread can use it. */
function clampValue(value: number, low: number, high: number): number {
  'worklet';
  return Math.min(high, Math.max(low, value));
}

/** Keep a translation inside what the scaled frame actually has to show. */
function boundOffset(offset: number, size: number, scale: number): number {
  'worklet';
  const overflow = Math.max(0, (size * scale - size) / 2);
  return clampValue(offset, -overflow, overflow);
}

export function PosterViewer({
  visible,
  uri,
  onClose,
}: {
  visible: boolean;
  uri: string | null | undefined;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();

  const byWidth = Math.min(width - spacing.xl * 2, MAX_WIDTH);
  const byHeight = Math.max(0, height - insets.top - insets.bottom - CHROME_H);
  // Fit the poster's box inside BOTH limits, so it never spills off a short screen.
  const frameW = Math.min(byWidth, byHeight * layout.posterRatio);
  const frameH = frameW / layout.posterRatio;

  const scale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  /** Values captured when a gesture starts, so updates stay absolute. */
  const startScale = useSharedValue(1);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);

  // Re-opening always starts at fit: a zoom left over from the last look would be
  // disorienting on the next title.
  useEffect(() => {
    scale.value = 1;
    translateX.value = 0;
    translateY.value = 0;
  }, [visible, scale, translateX, translateY]);

  const close = useCallback(() => onClose(), [onClose]);

  const gesture = useMemo(() => {
    const pinch = Gesture.Pinch()
      .onStart(() => {
        startScale.value = scale.value;
        startX.value = translateX.value;
        startY.value = translateY.value;
      })
      .onUpdate((e) => {
        const next = clampValue(startScale.value * e.scale, 1, MAX_SCALE);
        // Hold the point between the fingers still: it was at p in frame space,
        // so the new translation puts that same p back under the focal point.
        const originX = width / 2;
        const originY = height / 2;
        const pointX = (e.focalX - originX - startX.value) / startScale.value;
        const pointY = (e.focalY - originY - startY.value) / startScale.value;
        scale.value = next;
        translateX.value = boundOffset(e.focalX - originX - pointX * next, frameW, next);
        translateY.value = boundOffset(e.focalY - originY - pointY * next, frameH, next);
      })
      .onEnd(() => {
        // Below a real zoom, go back to fit rather than leave a sliver of slack.
        if (scale.value <= FIT_EPSILON + 0.04) {
          scale.value = withTiming(1, SPRING_BACK);
          translateX.value = withTiming(0, SPRING_BACK);
          translateY.value = withTiming(0, SPRING_BACK);
        }
      });

    const pan = Gesture.Pan()
      .onStart(() => {
        startX.value = translateX.value;
        startY.value = translateY.value;
      })
      .onUpdate((e) => {
        // At fit the whole poster is already on screen; there is nowhere to drag.
        if (scale.value <= FIT_EPSILON) return;
        translateX.value = boundOffset(startX.value + e.translationX, frameW, scale.value);
        translateY.value = boundOffset(startY.value + e.translationY, frameH, scale.value);
      });

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDelay(260)
      .onEnd((e, success) => {
        if (!success) return;
        if (scale.value > FIT_EPSILON) {
          scale.value = withTiming(1, SPRING_BACK);
          translateX.value = withTiming(0, SPRING_BACK);
          translateY.value = withTiming(0, SPRING_BACK);
          return;
        }
        const pointX = e.x - width / 2;
        const pointY = e.y - height / 2;
        scale.value = withTiming(DOUBLE_TAP_SCALE, SPRING_BACK);
        translateX.value = withTiming(
          boundOffset(-(DOUBLE_TAP_SCALE - 1) * pointX, frameW, DOUBLE_TAP_SCALE),
          SPRING_BACK
        );
        translateY.value = withTiming(
          boundOffset(-(DOUBLE_TAP_SCALE - 1) * pointY, frameH, DOUBLE_TAP_SCALE),
          SPRING_BACK
        );
      });

    // `Exclusive` is the fix for the old bug: this tap only fires once the
    // double tap above has had its chance to win.
    const singleTap = Gesture.Tap()
      .numberOfTaps(1)
      .onEnd((_e, success) => {
        if (!success) return;
        if (scale.value <= FIT_EPSILON) runOnJS(close)();
      });

    return Gesture.Simultaneous(pinch, pan, Gesture.Exclusive(doubleTap, singleTap));
  }, [
    close,
    frameH,
    frameW,
    height,
    scale,
    startScale,
    startX,
    startY,
    translateX,
    translateY,
    width,
  ]);

  const frameStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      {/* REQUIRED INSIDE A MODAL: the modal is its own native window, so the app
          root's gesture host does not reach it. */}
      <GestureHandlerRootView style={styles.root}>
        <GestureDetector gesture={gesture}>
          <View style={styles.backdrop}>
            <Animated.View
              style={[styles.frame, { width: frameW, height: frameH }, frameStyle]}
            >
              {uri ? (
                <Image
                  source={{ uri }}
                  style={StyleSheet.absoluteFill}
                  // `contain`, not `cover`: nothing is cropped in here.
                  contentFit="contain"
                  transition={180}
                  cachePolicy="memory-disk"
                />
              ) : null}
            </Animated.View>
          </View>
        </GestureDetector>

        <Pressable
          onPress={onClose}
          hitSlop={14}
          accessibilityRole="button"
          accessibilityLabel="Close poster"
          style={[styles.close, { top: insets.top + spacing.sm }]}
        >
          <AppIcon name="close" size={20} color="#fff" strokeWidth={2.5} />
        </Pressable>

        <View
          style={[styles.hintWrap, { bottom: insets.bottom + spacing.lg }]}
          pointerEvents="none"
        >
          <Text style={styles.hint}>Pinch or double tap to zoom · tap to close</Text>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // Nearly opaque, not fully: the page still glows faintly behind, which reads as
  // a sheet over the app rather than a different, blacker app.
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(6,6,10,0.94)',
  },
  frame: { borderRadius: radii.lg, overflow: 'hidden' },
  close: {
    position: 'absolute',
    right: spacing.lg,
    width: 40,
    height: 40,
    borderRadius: radii.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  hintWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  hint: {
    fontSize: 11,
    lineHeight: 14,
    fontFamily: font.medium,
    letterSpacing: 0.4,
    color: 'rgba(255,255,255,0.5)',
  },
});
