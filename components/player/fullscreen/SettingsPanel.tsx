// The player's SETTINGS PANEL — the floating sibling of the episode panel.
//
// DESIGN (14 Nov, second pass; polished 19 Dec — OLED + tactile feedback).
// The first right panel read as a big flat dark slab: no hierarchy, no icons,
// rows floating like loose pills, every edge glued to the screen. This is a
// floating CARD with an inset-grouped list, which is the shape every serious
// settings UI converges on:
//
//  - THE CARD FLOATS. It docks to the right edge but keeps breathing room
//    (10pt clear of the notch, top and bottom), rounded on ALL corners, a
//    bright top hairline (light catching the edge), and a deep shadow — a
//    surface lifted off the video, not a wall bolted to it. The base is a
//    near-black OLED glass (slightly translucent, with a quiet top-left sheen
//    and a directional backdrop) so the frame still reads behind it without
//    washing out the rows.
//  - ROWS LIVE IN GROUPS. One rounded container per group, hairline dividers
//    between rows, a micro-caps label with a trailing rule above it. The root
//    view groups by domain ("Playback", "Subtitles"); every row carries its
//    value on the right. This is what makes five rows glanceable instead of a
//    wall.
//  - ICONS, IN TILES. Each root row opens with its icon in a soft rounded
//    tile — the scannability that was missing.
//  - TOUCH ANSWERS BACK. Header buttons, rows and speed chips dip on press
//    with a short spring; chips and segments lift into a white plate when
//    chosen; the selection band is an inset pill with a white spine that
//    slides between rows. Every press has a visible, immediate receipt.
//  - The content is still the YouTube-style DRILL-IN: the panel opens on the
//    root list, a tap slides that section in over it, the header's back
//    chevron returns. The bottom-bar trigger chips open the panel directly
//    AT their section; the settings chip opens at the root, where
//    "Subtitle settings" lives (size/position/style, mid-episode).
//
// WHY A RIGHT PANEL AND NOT A BOTTOM SHEET: same reason the episode panel is
// one (see its header) — a landscape sheet eats the bottom half of a ~400pt
// window; a panel takes the right third and leaves the playhead visible.
//
// MOTION, all Reanimated (UI thread):
//  - the card springs in on translateX (off-screen right → seated) with a
//    slight 0.97→1 scale, opacity on its own timing value so the spring
//    overshoot never overshoots the fade;
//  - every list staggers its rows in ~35ms apart;
//  - ONE selection band sits behind the selected row inside its group and
//    springs to it — selection is a place, not a per-row paint (snaps on
//    first placement);
//  - the check icon pops with its own spring; speed chips fill white and
//    lift slightly on selection;
//  - a drill-in slides the new view in from the right with a short fade;
//  - the card follows a swipe RIGHT from the header 1:1 and dismisses past
//    ~120pt or on a fling. The drag lives on the HEADER only — a whole-card
//    responder would fight the subtitle sliders (both horizontal) and the
//    list scroll. Backdrop tap and the X cover the rest.
//
// ALWAYS MOUNTED, driven by `visible`: a pick sets the view to null while the
// card must still animate out, and the open content is latched because the
// screen's prop ternaries fall through to the subtitles rows once `visible`
// is null.
//
// Expo-Go-safe: no gesture-handler, no blur — scrim only, per the house rule.

import { memo, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import {
  ActivityIndicator,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';

import { AppIcon } from '@/components/ui/AppIcon';
import { Slider } from '@/components/ui/Slider';
import type { EdgeInsets } from 'react-native-safe-area-context';
import { font } from '@/lib/ui/tokens';
import type { MenuRow } from './Menu';
import {
  SUBTITLE_BACKGROUNDS,
  SUBTITLE_COLORS,
  SUBTITLE_DELAY_MARKS,
  SUBTITLE_DELAY_MAX,
  SUBTITLE_DELAY_MIN,
  SUBTITLE_DELAY_STEP,
  SUBTITLE_POSITIONS,
  SUBTITLE_SIZES,
  type SubtitleBackgroundKey,
  type SubtitleColorKey,
  type SubtitlePositionKey,
  type SubtitleSizeKey,
} from '@/lib/settings/store';
import { useSetting, useSetSetting } from '@/lib/settings/useSetting';
import { SettingToggle } from '@/components/ui/settings';
import { PLAYER_DEBUG_ENABLED } from './PlayerDebugOverlay';
import { SUBTITLE_TYPEGRAPHY } from '@/lib/subtitles/style';
import { formatSubtitleDelay } from '@/lib/subtitles/vtt';

/** The views the panel can show. The screen's `menu` state is this union. */
export type PanelView =
  | 'root'
  | 'speed'
  | 'quality'
  | 'source'
  | 'subs'
  | 'audio'
  | 'subsSettings'
  | 'playback';

export interface SubsStyleValue {
  size: SubtitleSizeKey;
  position: SubtitlePositionKey;
  positionFrac: number;
  background: SubtitleBackgroundKey;
  color: SubtitleColorKey;
  /** Sync correction, ms. Positive = later, negative = earlier. See `cueAtSync`. */
  delayMs: number;
}

/** The custom-value row the screen appends to the speed rows. */
const CUSTOM_SPEED_KEY = '__custom';

const EXIT_MS = 220;
const DISMISS_DRAG = 120;
/** Upper bound on the card width — the entrance travel, a CONSTANT. The card
 *  floats ~10pt clear of the right edge, so anything past its own width plus
 *  the margin is fully off-screen; a constant means the interpolation never
 *  has to be rebuilt mid-flight when the first layout arrives. */
const PANEL_W = 420;

const ENTER_SPRING = { damping: 24, stiffness: 300, mass: 0.9 };
const BAND_SPRING = { damping: 26, stiffness: 380, mass: 0.8 };
const CHECK_SPRING = { damping: 16, stiffness: 320, mass: 0.6 };

/** Mount-time stagger: row i waits i*28ms, capped so long lists never crawl. */
const stagger = (index: number) => Math.min(index * 28, 224);

/** Icons for the root drill-in rows, keyed by row key. */
const ROOT_ICONS: Record<
  string,
  'speed' | 'quality' | 'layers' | 'subtitles' | 'filters' | 'volumeOn'
> = {
  speed: 'speed',
  quality: 'quality',
  source: 'layers',
  subs: 'subtitles',
  audio: 'volumeOn',
  subsSettings: 'filters',
};

/**
 * A TACTILE PRESS. One shared held-value plus handlers, so a row, chip or
 * button can combine its own motion (entrance, selection lift) with the press
 * dip in a single transform — assigning two animated `transform` styles in an
 * array would replace the first one instead of composing them. Under reduce
 * motion the value stays at rest: the state change still happens, the bounce
 * does not.
 */
function useTactilePress() {
  const reduced = useReducedMotion();
  const held = useSharedValue(0);
  const onPressIn = useCallback(() => {
    if (!reduced) held.value = withTiming(1, { duration: 90, easing: Easing.out(Easing.quad) });
  }, [held, reduced]);
  const onPressOut = useCallback(() => {
    if (!reduced) held.value = withSpring(0, { damping: 18, stiffness: 320, mass: 0.6 });
  }, [held, reduced]);
  return { held, onPressIn, onPressOut };
}

/**
 * The one shared entrance every animated child rides. Runs ONCE per mount —
 * rows are keyed, so prop updates re-render but never replay the stagger.
 *
 * ⚠️ TRANSLATE ONLY — opacity is NEVER gated here. The empty-card bug on
 * device (see `styles.panel`) taught the rule: an entrance whose resting
 * state is `opacity: 0` turns any animation hiccup into a card that draws
 * with nothing inside it. A translate-lift at full opacity can only ever
 * look slightly different, never MISSING — if the animation never runs the
 * rows just sit a few points low, still readable.
 */
function useEnter(index: number) {
  const reduced = useReducedMotion();
  const enter = useSharedValue(0);
  useEffect(() => {
    if (reduced) {
      enter.value = 1;
      return;
    }
    enter.value = withDelay(
      stagger(index),
      withTiming(1, { duration: 220, easing: Easing.out(Easing.cubic) })
    );
  }, [enter, index, reduced]);
  return enter;
}

const SheetRow = memo(function SheetRow({
  row,
  index,
  onPick,
  onNavigate,
  onMeasure,
  divider = false,
  showIcon = false,
}: {
  row: MenuRow;
  index: number;
  onPick: (key: string) => void;
  onNavigate: (to: string) => void;
  onMeasure: (key: string, y: number, height: number) => void;
  /** Hairline under this row — every row in a group but its last. */
  divider?: boolean;
  /** Draw the icon tile (root drill-in rows only). */
  showIcon?: boolean;
}) {
  const enter = useEnter(index);
  const { held, onPressIn, onPressOut } = useTactilePress();
  const motion = useAnimatedStyle(() => ({
    transform: [
      { translateY: (1 - enter.value) * 10 },
      { scale: 1 - held.value * 0.015 },
    ],
  }));
  // Starts at 0 unconditionally so the check POPS (spring from 0) on mount for
  // already-selected rows — a static checkmark reads as dead chrome.
  const check = useSharedValue(0);
  useEffect(() => {
    check.value = row.selected
      ? withSpring(1, CHECK_SPRING)
      : withTiming(0, { duration: 130 });
  }, [check, row.selected]);
  const checkStyle = useAnimatedStyle(() => ({
    transform: [{ scale: check.value }],
    opacity: check.value,
  }));
  const navigates = row.to != null;
  const icon = showIcon ? ROOT_ICONS[row.key] : undefined;

  return (
    // The wrapper carries the stagger, tactile dip AND the layout report:
    // `onLayout` here reads y relative to the group container — exactly the
    // space the selection band is positioned in (the Pressable inside would
    // report y=0).
    <Animated.View
      style={motion}
      onLayout={(e) =>
        onMeasure(row.key, e.nativeEvent.layout.y, e.nativeEvent.layout.height)
      }
    >
      <Pressable
        onPress={() => {
          if (row.disabled) return;
          if (navigates && row.to) onNavigate(row.to);
          else onPick(row.key);
        }}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        disabled={row.disabled}
        accessibilityRole={navigates ? 'button' : 'menuitem'}
        accessibilityState={{ selected: !!row.selected, disabled: !!row.disabled }}
        style={({ pressed }) => [
          styles.item,
          divider ? styles.itemDivider : null,
          row.selected && !navigates ? styles.itemSelected : null,
          pressed && !row.disabled ? styles.itemPressed : null,
          row.disabled ? styles.itemDisabled : null,
        ]}
      >
        {icon ? (
          <View style={styles.iconTile}>
            <AppIcon
              name={icon}
              size={16}
              color="rgba(255,255,255,0.92)"
              strokeWidth={2.1}
            />
          </View>
        ) : null}
        <Text
          style={[
            styles.itemLabel,
            row.selected && !navigates ? styles.itemLabelSelected : null,
            row.disabled || row.muted ? styles.disabled : null,
          ]}
          numberOfLines={1}
        >
          {row.label}
        </Text>
        {row.hint ? (
          <Text
            style={[styles.itemHint, row.disabled || row.muted ? styles.disabled : null]}
            numberOfLines={1}
          >
            {row.hint}
          </Text>
        ) : null}
        {row.busy ? (
          // THE ROW'S OWN PROGRESS — a refresh is a wait that happens IN this
          // list, so the spinner sits on the row that started it rather than
          // somewhere on the video. Native, so it costs no JS thread while the
          // resolve is out. (5 Dec)
          <ActivityIndicator size="small" color="rgba(255,255,255,0.66)" />
        ) : navigates ? (
          <AppIcon name="chevron" size={16} color="rgba(255,255,255,0.38)" strokeWidth={2.25} />
        ) : row.selected ? (
          <Animated.View style={checkStyle}>
            <AppIcon name="check" size={16} color="#fff" strokeWidth={2.75} />
          </Animated.View>
        ) : null}
      </Pressable>
    </Animated.View>
  );
});

const SpeedChip = memo(function SpeedChip({
  row,
  index,
  onPick,
}: {
  row: MenuRow;
  index: number;
  onPick: (key: string) => void;
}) {
  const enter = useEnter(index);
  const { held, onPressIn, onPressOut } = useTactilePress();
  const sel = useSharedValue(0);
  useEffect(() => {
    sel.value = row.selected
      ? withSpring(1, CHECK_SPRING)
      : withTiming(0, { duration: 130 });
  }, [sel, row.selected]);
  // The selected chip lifts slightly — a filled chip at 1.04× reads as
  // "pressed in and live", and the spring gives the tap a tactile settle.
  // The press dip composes into the same transform so the two never fight.
  const lift = useAnimatedStyle(() => ({
    transform: [
      { translateY: (1 - enter.value) * 10 },
      { scale: 1 + sel.value * 0.04 - held.value * 0.03 },
    ],
  }));

  return (
    // The wrapper carries the combined motion: Pressable's style callback
    // does not accept Reanimated handles, so the motion lives on the parent
    // View and the press/selection paints stay plain.
    <Animated.View style={[lift, styles.chipCell]}>
      <Pressable
        onPress={() => {
          if (!row.disabled) onPick(row.key);
        }}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        disabled={row.disabled}
        accessibilityRole="radio"
        accessibilityState={{ selected: !!row.selected, disabled: !!row.disabled }}
        style={({ pressed }) => [
          styles.chip,
          row.selected ? styles.chipSelected : null,
          pressed && !row.disabled ? styles.chipPressed : null,
        ]}
      >
        <Text
          style={[styles.chipLabel, row.selected ? styles.chipLabelSelected : null]}
          numberOfLines={1}
        >
          {row.label}
        </Text>
      </Pressable>
    </Animated.View>
  );
});

/**
 * A SWITCH ROW, in the panel's own language.
 *
 * The panel's rows are "choose one" rows; these two are booleans, and a boolean
 * drawn as a tick in a list of ticks reads as "this one is chosen" instead of
 * "this is on". The control is therefore the app's own `SettingToggle` — the
 * same switch the Settings page draws — so a viewer who learned one screen
 * already knows the other. The row owns the hit area and the switch is inert on
 * purpose (see `components/ui/settings.tsx`): two targets for one value is how
 * a tap toggles twice.
 */
const HeaderButton = memo(function HeaderButton({
  icon,
  label,
  onPress,
}: {
  icon: 'back' | 'close';
  label: string;
  onPress: () => void;
}) {
  const { held, onPressIn, onPressOut } = useTactilePress();
  const motion = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - held.value * 0.06 }],
  }));
  return (
    <Animated.View style={motion}>
      <Pressable
        onPress={onPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={({ pressed }) => [
          styles.headerBtn,
          pressed ? styles.headerBtnPressed : null,
        ]}
      >
        <AppIcon name={icon} size={18} color="rgba(255,255,255,0.92)" strokeWidth={2.25} />
      </Pressable>
    </Animated.View>
  );
});

function ToggleRow({
  label,
  hint,
  value,
  onChange,
  divider = false,
}: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (v: boolean) => void;
  divider?: boolean;
}) {
  const { held, onPressIn, onPressOut } = useTactilePress();
  const motion = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - held.value * 0.012 }],
  }));
  return (
    <Animated.View style={motion}>
      <Pressable
        onPress={() => onChange(!value)}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        accessibilityRole="switch"
        accessibilityState={{ checked: value }}
        accessibilityLabel={hint ? `${label}. ${hint}` : label}
        style={({ pressed }) => [
          styles.item,
          divider ? styles.itemDivider : null,
          pressed ? styles.itemPressed : null,
        ]}
      >
        <View style={styles.toggleText}>
          <Text style={styles.itemLabel} numberOfLines={1}>
            {label}
          </Text>
          <Text style={styles.toggleHint} numberOfLines={2}>
            {hint}
          </Text>
        </View>
        <SettingToggle value={value} />
      </Pressable>
    </Animated.View>
  );
}

/** A captioned group box — the unit every list on the card is built from. */
function Group({
  label,
  children,
}: {
  label?: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.groupWrap}>
      {label ? (
        <View style={styles.groupLabelRow}>
          <Text style={styles.groupLabel}>{label}</Text>
          <View style={styles.groupLabelRule} />
        </View>
      ) : null}
      <View style={styles.group}>{children}</View>
    </View>
  );
}

/** One slider block inside a group box. */
function SliderBlock({
  label,
  accessory,
  children,
}: {
  label: string;
  /** Optional control pinned to the right of the label row — a Reset, today. */
  accessory?: ReactNode;
  children: ReactNode;
}) {
  return (
    <View style={styles.sliderBlock}>
      <View style={styles.sliderLabelRow}>
        <Text style={styles.sliderLabel} numberOfLines={1}>
          {label}
        </Text>
        {accessory}
      </View>
      {children}
    </View>
  );
}

/** What stays on screen through the exit frame, frozen from the last open render. */
interface Latch {
  view: PanelView;
  title: string;
  rows: MenuRow[];
  onPick: (key: string) => void;
  onNavigate: (to: string) => void;
  subsStyle: SubsStyleValue | null;
}

export const SettingsPanel = memo(function SettingsPanel({
  visible,
  title,
  rows,
  onPick,
  onNavigate,
  onClose,
  insets,
  subsStyle = null,
  debugOverlay = false,
  onDebugOverlay,
  onSubsSize,
  onSubsPosition,
  onSubsPositionFrac,
  onSubsBackground,
  onSubsColor,
  onSubsDelay,
}: {
  /** The open view, or null. ALWAYS MOUNTED — see the header comment. */
  visible: PanelView | null;
  title: string;
  rows: MenuRow[];
  onPick: (key: string) => void;
  onNavigate: (to: string) => void;
  onClose: () => void;
  insets: EdgeInsets;
  subsStyle: SubsStyleValue | null;
  debugOverlay?: boolean;
  onDebugOverlay?: (v: boolean) => void;
  onSubsSize: (key: SubtitleSizeKey) => void;
  onSubsPosition: (key: SubtitlePositionKey) => void;
  onSubsPositionFrac: (frac: number) => void;
  onSubsBackground: (key: SubtitleBackgroundKey) => void;
  onSubsColor: (key: SubtitleColorKey) => void;
  onSubsDelay: (ms: number) => void;
}) {
  // Latch the open content: while `visible` is non-null the card renders the
  // live props; once it goes null the screen's prop ternaries fall through,
  // so the exit renders the frozen last-open bundle instead.
  const latchRef = useRef<Latch | null>(null);
  useEffect(() => {
    if (visible) {
      latchRef.current = { view: visible, title, rows, onPick, onNavigate, subsStyle };
    }
  });

  const shown: Latch | null = visible
    ? { view: visible, title, rows, onPick, onNavigate, subsStyle }
    : latchRef.current;

  const onDismissRef = useRef(onClose);
  useEffect(() => {
    onDismissRef.current = onClose;
  });

  const motionSv = useSharedValue(0); // entrance translate/scale
  const fadeSv = useSharedValue(0); // opacity, its own timing so the spring
  // overshoot on translate never overshoots the fade
  const dragX = useSharedValue(0);

  const backdropAnim = useAnimatedStyle(() => ({
    // The dim tracks the drag so the layer feels lifted with the card.
    opacity: fadeSv.value * Math.max(0, 1 - dragX.value / 420),
  }));
  const cardAnim = useAnimatedStyle(() => ({
    opacity: fadeSv.value,
    transform: [
      { translateX: (1 - motionSv.value) * (PANEL_W + 80) + dragX.value },
      { scale: 0.97 + 0.03 * motionSv.value },
    ],
  }));

  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const beginExit = useCallback(() => {
    if (exitTimer.current) return; // already leaving — never stack a second timer
    motionSv.value = withTiming(0, { duration: EXIT_MS, easing: Easing.in(Easing.cubic) });
    fadeSv.value = withTiming(0, { duration: EXIT_MS, easing: Easing.in(Easing.quad) });
    exitTimer.current = setTimeout(() => {
      exitTimer.current = null;
      onDismissRef.current();
    }, EXIT_MS + 30);
  }, [motionSv, fadeSv]);

  useEffect(() => {
    if (visible) {
      // A quick re-open during the exit must win: kill the pending unmount
      // and spring back in from wherever the card currently sits.
      if (exitTimer.current) {
        clearTimeout(exitTimer.current);
        exitTimer.current = null;
      }
      dragX.value = 0;
      motionSv.value = withSpring(1, ENTER_SPRING);
      fadeSv.value = withTiming(1, { duration: 180, easing: Easing.out(Easing.quad) });
    } else if (latchRef.current) {
      beginExit();
    }
  }, [visible, beginExit, motionSv, fadeSv, dragX]);

  // Swipe RIGHT from the header dismisses. Header-only on purpose: a
  // whole-card responder would fight the subtitle sliders (horizontal) and
  // the list scroll for the same gesture.
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, gs) =>
        Math.abs(gs.dx) > Math.abs(gs.dy) && gs.dx > 6,
      onPanResponderMove: (_e, gs) => {
        dragX.value = Math.max(0, gs.dx);
      },
      onPanResponderRelease: (_e, gs) => {
        if (gs.dx > DISMISS_DRAG || gs.vx > 0.5) {
          dragX.value = 0; // the exit animation owns the travel from here
          beginExit();
        } else {
          dragX.value = withSpring(0, BAND_SPRING);
        }
      },
      onPanResponderTerminate: () => {
        dragX.value = withSpring(0, BAND_SPRING);
      },
    })
  ).current;

  // -------------------------------------------------------------------------
  // The selection band (option-list views)
  // -------------------------------------------------------------------------
  const bandY = useSharedValue(0);
  const bandH = useSharedValue(52);
  const bandOn = useSharedValue(0);
  const placed = useRef(false);
  const rowPos = useRef(new Map<string, { y: number; h: number }>()).current;
  // The section list's scroll position — reset on a view change so a new
  // section never opens mid-way through the previous one's scroll.
  const scrollOffsetRef = useRef(0);

  const view = shown?.view ?? null;
  const isSpeed = view === 'speed';
  const isSubsSettings = view === 'subsSettings';
  const isRoot = view === 'root';
  const isPlayback = view === 'playback';
  /**
   * MID-EPISODE SKIP SWITCHES.
   *
   * "I am at the opening and I do not want it" is a decision people make WHILE
   * watching, and until now the only way to act on it was to leave the player,
   * open Settings, find Player, scroll — by which time the intro is over. These
   * read and write `player.autoSkipIntro` / `player.autoSkipOutro` through the
   * same store as the settings page, so a change here IS the app default, and a
   * change on the settings page shows up here on the next frame. No copy of the
   * value lives in this panel.
   */
  const setSetting = useSetSetting();
  const autoSkipIntro = useSetting('player.autoSkipIntro');
  const autoSkipOutro = useSetting('player.autoSkipOutro');
  const selectedKey =
    shown && !isSpeed && !isRoot && !isSubsSettings
      ? (shown.rows.find((r) => r.selected && !r.disabled)?.key ?? null)
      : null;
  const selectedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    selectedKeyRef.current = selectedKey;
  });

  const applySelection = useCallback(
    (snap: boolean) => {
      const key = selectedKeyRef.current;
      if (!key) {
        bandOn.value = withTiming(0, { duration: 140 });
        return;
      }
      const pos = rowPos.get(key);
      if (!pos) return; // the row has not laid out yet; its measure will place it
      if (snap || !placed.current) {
        // First placement snaps — a band flying in from y=0 on open is noise.
        bandY.value = pos.y;
        bandH.value = pos.h;
        placed.current = true;
        bandOn.value = withTiming(1, { duration: 180 });
      } else {
        bandY.value = withSpring(pos.y, BAND_SPRING);
        bandH.value = pos.h;
      }
    },
    [rowPos, bandY, bandH, bandOn]
  );

  const measureRow = useCallback(
    (key: string, y: number, h: number) => {
      rowPos.set(key, { y, h });
      if (key === selectedKeyRef.current) applySelection(true);
    },
    [rowPos, applySelection]
  );

  // A view change means a different list — the old measurements are lies.
  // Declared BEFORE the selection effect so the re-place wins the same pass.
  const shownView = shown?.view ?? null;
  useEffect(() => {
    rowPos.clear();
    placed.current = false;
    bandOn.value = 0;
    scrollOffsetRef.current = 0;
  }, [shownView, rowPos, bandOn]);

  useEffect(() => {
    applySelection(false);
  }, [selectedKey, applySelection]);

  const bandAnim = useAnimatedStyle(() => ({
    opacity: bandOn.value,
    top: bandY.value + 4,
    height: Math.max(0, bandH.value - 8),
  }));

  // Drill-in motion: every view change re-runs a short slide so moving
  // root → section and back feels like a page turn, not a hard swap.
  // TRANSLATE ONLY (see `useEnter`) — the body is never opacity-gated, so a
  // stalled animation can blur the entrance but never blank the view.
  const drillSv = useSharedValue(0);
  useEffect(() => {
    if (visible) {
      drillSv.value = 0;
      drillSv.value = withTiming(1, { duration: 220, easing: Easing.out(Easing.cubic) });
    }
  }, [shownView, visible, drillSv]);
  const drillAnim = useAnimatedStyle(() => ({
    transform: [{ translateX: (1 - drillSv.value) * 24 }],
  }));

  // -------------------------------------------------------------------------
  // Geometry
  // -------------------------------------------------------------------------
  const { width: winW } = useWindowDimensions();
  // ~42% of the frame, clamped: narrow enough to leave the episode readable,
  // wide enough for chip rows of three and the subtitle sliders.
  const cardW = Math.min(400, Math.max(320, winW * 0.42));

  const isSpeedShown = shown?.view === 'speed';
  const presetRows = isSpeedShown
    ? (shown?.rows ?? []).filter((r) => r.key !== CUSTOM_SPEED_KEY)
    : [];
  const customRow = isSpeedShown
    ? (shown?.rows ?? []).find((r) => r.key === CUSTOM_SPEED_KEY)
    : undefined;
  const listRows =
    shown && shown.view !== 'speed' && shown.view !== 'subsSettings'
      ? shown.rows
      : [];
  const chipGroups: MenuRow[][] = [];
  for (let i = 0; i < presetRows.length; i += 3) chipGroups.push(presetRows.slice(i, i + 3));

  // Root rows arrive in domain order; consecutive rows sharing a `group`
  // render as one captioned box (the screen owns the order, the panel owns
  // the boxes).
  const rootChunks: { label?: string; rows: MenuRow[] }[] = [];
  if (isRoot) {
    for (const row of shown?.rows ?? []) {
      const last = rootChunks[rootChunks.length - 1];
      if (last && last.label === row.group) last.rows.push(row);
      else rootChunks.push({ label: row.group, rows: [row] });
    }
  }

  const style = shown?.subsStyle ?? null;
  let staggerI = 0;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={visible ? 'auto' : 'none'}>
      <Animated.View style={[styles.backdrop, backdropAnim]}>
        {/* Directional scrim: lifts on the left where the video is still
            watched, settles darker under the card on the right. */}
        <LinearGradient
          colors={['rgba(0,0,0,0.26)', 'rgba(0,0,0,0.62)']}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={beginExit}
          accessibilityRole="button"
          accessibilityLabel="Close settings"
        />
      </Animated.View>
      {shown ? (
        <Animated.View
          style={[
            styles.panel,
            cardAnim,
            {
              width: cardW,
              top: insets.top + 10,
              bottom: insets.bottom + 10,
              marginRight: insets.right + 10,
            },
          ]}
        >
          {/* OLED SHEEN: a barely-there top-left light and a darker lower
              edge, drawn behind the content. The panel base stays slightly
              translucent so the frame reads through; this layer just gives
              the near-black some depth instead of a flat fill. */}
          <LinearGradient
            colors={['rgba(255,255,255,0.055)', 'rgba(255,255,255,0.012)', 'rgba(0,0,0,0.14)']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.panelSheen}
            pointerEvents="none"
          />
          <View style={styles.header} {...pan.panHandlers}>
            {shown.view !== 'root' ? (
              <HeaderButton
                icon="back"
                label="Back to settings"
                onPress={() => shown.onNavigate('root')}
              />
            ) : (
              <View style={[styles.headerBtn, styles.headerBtnGhost]} />
            )}
            <Text style={styles.title} numberOfLines={1}>
              {shown.title}
            </Text>
            <HeaderButton icon="close" label="Close settings" onPress={beginExit} />
          </View>

          <Animated.View style={[styles.body, drillAnim]}>
            {isSpeedShown ? (
              <ScrollView
                style={styles.list}
                contentContainerStyle={styles.content}
                bounces={false}
                showsVerticalScrollIndicator={false}
                onScroll={(e) => {
                  scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
                }}
                scrollEventThrottle={16}
              >
                <Group>
                  <View style={styles.chipWrap}>
                    {chipGroups.map((group, gi) => (
                      <View key={gi} style={styles.chipRow}>
                        {group.map((row, ri) => (
                          <SpeedChip
                            key={row.key}
                            row={row}
                            index={gi * 3 + ri}
                            onPick={shown.onPick}
                          />
                        ))}
                      </View>
                    ))}
                  </View>
                </Group>
                {customRow ? (
                  <Group>
                    <SheetRow
                      row={customRow}
                      index={presetRows.length}
                      onPick={shown.onPick}
                      onNavigate={shown.onNavigate}
                      onMeasure={measureRow}
                    />
                  </Group>
                ) : null}
              </ScrollView>
            ) : isSubsSettings && style ? (
              <ScrollView
                style={styles.list}
                contentContainerStyle={styles.content}
                bounces={false}
                showsVerticalScrollIndicator={false}
                onScroll={(e) => {
                  scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
                }}
                scrollEventThrottle={16}
              >
                <Group label="Text size">
                  <View style={styles.padBox}>
                    <SliderBlock
                      label={`${SUBTITLE_SIZES.find((s) => s.key === style.size)?.label ?? ''} · ${SUBTITLE_TYPEGRAPHY[style.size].fontSize}pt`}
                    >
                      <Slider
                        value={SUBTITLE_SIZES.findIndex((s) => s.key === style.size)}
                        onValueChange={(v) => {
                          const opt = SUBTITLE_SIZES[Math.round(v)];
                          if (opt) onSubsSize(opt.key);
                        }}
                        minimumValue={0}
                        maximumValue={SUBTITLE_SIZES.length - 1}
                        step={1}
                        marks={SUBTITLE_SIZES.map((s, i) => ({
                          frac: i / (SUBTITLE_SIZES.length - 1),
                          label: String(SUBTITLE_TYPEGRAPHY[s.key].fontSize),
                        }))}
                      />
                    </SliderBlock>
                  </View>
                </Group>

                <Group label="Position">
                  <View style={styles.padBox}>
                    <View style={styles.segRow}>
                      {SUBTITLE_POSITIONS.map((p) => (
                        <Pressable
                          key={p.key}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: style.position === p.key }}
                          onPress={() => onSubsPosition(p.key)}
                          style={({ pressed }) => [
                            styles.seg,
                            style.position === p.key ? styles.segSelected : null,
                            pressed && style.position !== p.key ? styles.chipPressed : null,
                          ]}
                        >
                          <Text
                            style={[
                              styles.segLabel,
                              style.position === p.key ? styles.segLabelSelected : null,
                            ]}
                            numberOfLines={1}
                          >
                            {p.label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    <SliderBlock
                      label={
                        style.position === 'default'
                          ? 'Default — near the bottom edge'
                          : `${Math.round(style.positionFrac * 100)}% from bottom`
                      }
                    >
                      <Slider
                        value={style.positionFrac}
                        onValueChange={onSubsPositionFrac}
                        minimumValue={0}
                        maximumValue={1}
                        step={0.01}
                      />
                    </SliderBlock>
                  </View>
                </Group>

                <Group label="Behind the text">
                  <View style={styles.padBox}>
                    <View style={styles.segRow}>
                      {SUBTITLE_BACKGROUNDS.map((b) => (
                        <Pressable
                          key={b.key}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: style.background === b.key }}
                          onPress={() => onSubsBackground(b.key)}
                          style={({ pressed }) => [
                            styles.seg,
                            style.background === b.key ? styles.segSelected : null,
                            pressed && style.background !== b.key ? styles.chipPressed : null,
                          ]}
                        >
                          <Text
                            style={[
                              styles.segLabel,
                              style.background === b.key ? styles.segLabelSelected : null,
                            ]}
                            numberOfLines={1}
                          >
                            {b.label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                </Group>

                <Group label="Text colour">
                  <View style={styles.padBox}>
                    <View style={styles.segRow}>
                      {SUBTITLE_COLORS.map((c) => (
                        <Pressable
                          key={c.key}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: style.color === c.key }}
                          onPress={() => onSubsColor(c.key)}
                          style={({ pressed }) => [
                            styles.seg,
                            style.color === c.key ? styles.segSelected : null,
                            pressed && style.color !== c.key ? styles.chipPressed : null,
                          ]}
                        >
                          <Text
                            style={[
                              styles.segLabel,
                              style.color === c.key ? styles.segLabelSelected : null,
                            ]}
                            numberOfLines={1}
                          >
                            {c.label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                </Group>

                {/* Sync lives HERE, in the player, because it is the one
                    subtitle setting that cannot be judged from a preview: you
                    have to hear the line and see it land. The label spells out
                    which WAY the correction points — a bare "−500" would make
                    the viewer guess — and the Reset is there because the
                    slider's middle is a fraction of a degree wide on a phone. */}
                <Group label="Sync">
                  <View style={styles.padBox}>
                    <SliderBlock
                      label={formatSubtitleDelay(style.delayMs)}
                      accessory={
                        style.delayMs !== 0 ? (
                          <Pressable
                            onPress={() => onSubsDelay(0)}
                            hitSlop={8}
                            accessibilityRole="button"
                            accessibilityLabel="Reset subtitle sync"
                            style={({ pressed }) => [
                              styles.resetBtn,
                              pressed ? styles.chipPressed : null,
                            ]}
                          >
                            <Text style={styles.resetLabel}>Reset</Text>
                          </Pressable>
                        ) : null
                      }
                    >
                      <Slider
                        value={style.delayMs}
                        onValueChange={onSubsDelay}
                        minimumValue={SUBTITLE_DELAY_MIN}
                        maximumValue={SUBTITLE_DELAY_MAX}
                        step={SUBTITLE_DELAY_STEP}
                        marks={SUBTITLE_DELAY_MARKS}
                      />
                    </SliderBlock>
                    <Text style={styles.syncHint}>
                      Slide left to bring the subtitles earlier, right to push them later.
                    </Text>
                  </View>
                </Group>
              </ScrollView>
            ) : isPlayback ? (
              <ScrollView
                style={styles.list}
                contentContainerStyle={styles.content}
                bounces={false}
                showsVerticalScrollIndicator={false}
              >
                <Group label="While watching">
                  <ToggleRow
                    label="Auto-skip intro"
                    value={autoSkipIntro}
                    onChange={(v) => setSetting('player.autoSkipIntro', v)}
                    hint={
                      autoSkipIntro
                        ? 'Jumps past the opening once per episode'
                        : 'Openings play in full; Skip still works'
                    }
                    divider
                  />
                  <ToggleRow
                    label="Auto-skip outro"
                    value={autoSkipOutro}
                    onChange={(v) => setSetting('player.autoSkipOutro', v)}
                    hint={
                      autoSkipOutro
                        ? 'Jumps past the ending when it starts'
                        : 'Endings play in full; Skip still works'
                    }
                  />
                </Group>
                <Text style={styles.toggleNote}>
                  These are the same switches as Settings › Player, so changing them here is
                  the default for every episode.
                </Text>
                {PLAYER_DEBUG_ENABLED && onDebugOverlay ? (
                  <Group label="Debug">
                    <ToggleRow
                      label="Debug overlay"
                      value={debugOverlay}
                      onChange={onDebugOverlay}
                      hint={
                        debugOverlay
                          ? 'Shows live player values on screen'
                          : 'Hidden — turn on to inspect the player'
                      }
                    />
                  </Group>
                ) : null}
              </ScrollView>
            ) : isRoot ? (
              <ScrollView
                style={styles.list}
                contentContainerStyle={styles.content}
                bounces={false}
                showsVerticalScrollIndicator={false}
                onScroll={(e) => {
                  scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
                }}
                scrollEventThrottle={16}
              >
                {rootChunks.map((chunk, ci) => (
                  <Group key={ci} label={chunk.label}>
                    {chunk.rows.map((row, ri) => (
                      <SheetRow
                        key={row.key}
                        row={row}
                        index={staggerI++}
                        onPick={shown.onPick}
                        onNavigate={shown.onNavigate}
                        onMeasure={measureRow}
                        divider={ri < chunk.rows.length - 1}
                        showIcon
                      />
                    ))}
                  </Group>
                ))}
              </ScrollView>
            ) : (
              <ScrollView
                style={styles.list}
                contentContainerStyle={styles.content}
                bounces={false}
                showsVerticalScrollIndicator={false}
                onScroll={(e) => {
                  scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
                }}
                scrollEventThrottle={16}
              >
                <Group>
                  <Animated.View style={[styles.band, bandAnim]} pointerEvents="none">
                    <View style={styles.bandSpine} />
                  </Animated.View>
                  {listRows.map((row, i) => (
                    <SheetRow
                      key={row.key}
                      row={row}
                      index={i}
                      onPick={shown.onPick}
                      onNavigate={shown.onNavigate}
                      onMeasure={measureRow}
                      divider={i < listRows.length - 1}
                    />
                  ))}
                </Group>
              </ScrollView>
            )}
          </Animated.View>
        </Animated.View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFill,
  },
  // A floating OLED-glass card: rounded on ALL corners, ~10pt clear of the
  // screen edges (the insets are applied at the mount site), deep shadow, and
  // a bright top hairline that reads as light catching the top edge. The base
  // is a near-black translucent surface so the video stays faintly present
  // behind it, the same idea as the held-speed pill, without washing the rows.
  //
  // ⚠️ NO `overflow: 'hidden'`, NO `elevation`, and NO blur. This exact
  // combination shipped twice with EMPTY cards on device (the two "not
  // looking good" verdicts were both this): Android clips an elevated,
  // overflow-hidden, rounded, translucent view's CHILDREN to the elevation
  // outline and culls them — the card draws, everything inside vanishes. The
  // episode panel uses none of those either. Nothing here needs the clip:
  // children are inset ≥10pt from every edge, and the group boxes clip
  // themselves. iOS shadow props stay (no-ops on Android).
  panel: {
    position: 'absolute',
    // THE ANCHOR — without this the card is unanchored and Yoga seats it at
    // the parent's START, i.e. the LEFT edge (shipped and seen on device).
    // `marginRight` at the mount site only means anything once the card is
    // pinned here: margin then pushes it 10pt clear of the edge it is
    // anchored to, which is the floating gap.
    right: 0,
    backgroundColor: 'rgba(7,7,11,0.9)',
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.26)',
    borderLeftColor: 'rgba(255,255,255,0.14)',
    borderRightColor: 'rgba(255,255,255,0.14)',
    borderBottomColor: 'rgba(255,255,255,0.1)',
    shadowColor: '#000',
    shadowOffset: { width: -8, height: 14 },
    shadowOpacity: 0.6,
    shadowRadius: 36,
  },
  // The sheen is a sibling layer behind the content, matching the card radius.
  // It is not clipped by the parent (see the empty-card warning above).
  panelSheen: {
    ...StyleSheet.absoluteFill,
    borderRadius: 26,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.075)',
  },
  // A rounded square, matching the player chrome's utility-button shape. The
  // circle stays reserved for transport; a settings button is not transport.
  headerBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.11)',
  },
  headerBtnPressed: {
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderColor: 'rgba(255,255,255,0.2)',
  },
  // The root view has no back to go to — the slot stays so the title holds
  // its place between two equal buttons.
  headerBtnGhost: {
    backgroundColor: 'transparent',
    borderColor: 'transparent',
  },
  title: {
    flex: 1,
    color: 'rgba(255,255,255,0.96)',
    fontFamily: font.semibold,
    fontSize: 16,
    lineHeight: 21,
    letterSpacing: 0.25,
    textAlign: 'center',
  },
  body: {
    flex: 1,
  },
  // THE SCROLL RULE, in PlayerSheet's proven two-layer shape: the body above
  // (`flex: 1`, definite height) owns the space; the ScrollView is CONTENT-
  // SIZED (no flex basis) and only SHRINKS when its content overflows it.
  //
  // ⚠️ `flex: 1` ON THE SCROLLER ITSELF IS THE EMPTY-CARD BUG (shipped twice,
  // seen on device): the shorthand sets flexBasis 0, and with `flexGrow: 0`
  // in the same object the scroller resolves to zero height — header shows,
  // nothing inside. Never combine them.
  list: {
    flexGrow: 0,
    flexShrink: 1,
  },
  content: {
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 18,
    gap: 16,
  },
  groupWrap: {
    gap: 8,
  },
  groupLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
  },
  groupLabel: {
    color: 'rgba(255,255,255,0.42)',
    fontFamily: font.semibold,
    fontSize: 10,
    lineHeight: 14,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
  },
  groupLabelRule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  // One rounded surface per group; rows live INSIDE it with dividers, which
  // is what makes a list of five look organised instead of scattered. The
  // hairline edge keeps the card defined over bright and dark video frames.
  group: {
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.045)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.075)',
    overflow: 'hidden',
  },
  // The selection band — an inset pill that slides behind whichever row is
  // selected. The white spine on its leading edge turns "a lighter row" into
  // "the row the highlight is ON" without relying on the fill alone.
  band: {
    position: 'absolute',
    left: 4,
    right: 4,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  bandSpine: {
    position: 'absolute',
    left: 3,
    top: 10,
    bottom: 10,
    width: 2.5,
    borderRadius: 2,
    backgroundColor: '#fff',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    height: 56,
    // 18 rather than 16: the selection spine sits at x≈7, so the label keeps
    // a comfortable ~8pt breathing gap instead of hugging the white strip.
    paddingHorizontal: 18,
  },
  itemDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.055)',
  },
  itemSelected: {
    backgroundColor: 'transparent',
  },
  itemPressed: {
    backgroundColor: 'rgba(255,255,255,0.07)',
  },
  itemDisabled: {
    opacity: 0.4,
  },
  iconTile: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  itemLabel: {
    flexShrink: 1,
    color: 'rgba(255,255,255,0.9)',
    fontFamily: font.medium,
    fontSize: 15,
    lineHeight: 19,
    minWidth: 0,
  },
  itemLabelSelected: {
    fontFamily: font.semibold,
    color: '#fff',
  },
  toggleText: { flex: 1, minWidth: 0, gap: 2 },
  toggleHint: {
    color: 'rgba(255,255,255,0.46)',
    fontFamily: font.regular,
    fontSize: 12,
    lineHeight: 16,
  },
  toggleNote: {
    color: 'rgba(255,255,255,0.4)',
    fontFamily: font.regular,
    fontSize: 11,
    lineHeight: 15,
    paddingHorizontal: 8,
  },
  itemHint: {
    flexShrink: 1,
    color: 'rgba(255,255,255,0.48)',
    fontFamily: font.regular,
    fontSize: 12,
    lineHeight: 16,
    maxWidth: '46%',
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  disabled: {
    opacity: 0.4,
  },
  chipWrap: {
    padding: 12,
    gap: 10,
  },
  chipRow: {
    flexDirection: 'row',
    gap: 10,
  },
  chipCell: {
    flex: 1,
  },
  chip: {
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.065)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.11)',
  },
  chipSelected: {
    backgroundColor: '#fff',
    borderColor: '#fff',
    shadowColor: '#fff',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.22,
    shadowRadius: 10,
  },
  chipPressed: {
    opacity: 0.82,
  },
  chipLabel: {
    color: 'rgba(255,255,255,0.9)',
    fontFamily: font.medium,
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: 0.1,
    fontVariant: ['tabular-nums'],
  },
  chipLabelSelected: {
    color: '#0B0C12',
    fontFamily: font.semibold,
  },
  padBox: {
    padding: 12,
    gap: 10,
  },
  // The segment track is a recessed well, not another pill: the white selected
  // tile then reads as sitting IN the control instead of floating beside it.
  segRow: {
    flexDirection: 'row',
    gap: 4,
    backgroundColor: 'rgba(0,0,0,0.22)',
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.08)',
    padding: 4,
  },
  seg: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segSelected: {
    backgroundColor: '#fff',
    shadowColor: '#fff',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
  },
  segLabel: {
    color: 'rgba(255,255,255,0.68)',
    fontFamily: font.medium,
    fontSize: 13,
    lineHeight: 17,
  },
  segLabelSelected: {
    color: '#0B0C12',
    fontFamily: font.semibold,
  },
  sliderBlock: {
    gap: 6,
  },
  // The label row: the value on the left, an optional Reset pinned right. The
  // label shrinks so a long phrase ("0.75s earlier") never pushes the button
  // off the card.
  sliderLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sliderLabel: {
    flexShrink: 1,
    color: 'rgba(255,255,255,0.7)',
    fontFamily: font.regular,
    fontSize: 12,
    lineHeight: 16,
  },
  // Deliberately quiet: a tinted chip, not a button. Returning to zero is a
  // correction, not an action, and it must not compete with the slider it sits
  // above.
  resetBtn: {
    paddingHorizontal: 12,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  resetLabel: {
    color: 'rgba(255,255,255,0.88)',
    fontFamily: font.semibold,
    fontSize: 11,
    lineHeight: 14,
  },
  syncHint: {
    color: 'rgba(255,255,255,0.44)',
    fontFamily: font.regular,
    fontSize: 11,
    lineHeight: 15,
  },
});
