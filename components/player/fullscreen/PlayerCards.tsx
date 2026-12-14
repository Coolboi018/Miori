// The player's full-screen STATES: a link that is not an episode, and a
// failure with its exits.
//
// WHY THEY ARE OUT HERE. They are the only parts of the player that are pure
// presentation — props in, pixels out, no player, no refs, no timers — and
// inline in a 5,800-line screen the failure path could not be read without
// reading the resolve / failover / subtitle machinery around it. The screen
// decides WHEN a card is up; a card decides WHAT it looks like.
//
// Nothing here imports the player. `headline` and `detail` arrive already
// classified by `lib/player/failure.ts`, and the exits are callbacks the screen
// owns — Retry re-resolves the episode, Change source moves to a source the walk
// has not already refused (see `onChangeSource` in the screen).
//
// ─────────────────────────────────────────────────────────────────────────────
// THE LOOK (14 Dec). This used to be bare text on a flat black sheet.
//
// It is now a CARD, in the same language as the settings panel: one rounded
// surface floating over a scrim, an icon in a tinted well, a kicker, then title,
// reason, evidence and actions in that order of weight. The reason is the same
// one the panel's header gives — a floating surface reads as something the app
// is saying TO you, where a full-bleed sheet reads as the app having ended.
//
// THE ACTIONS ARE HIERARCHICAL NOW, not three identical pills:
//
//   Try again      filled — the one thing that can help without changing
//                  anything the viewer chose. It re-resolves and re-walks.
//   Change source  quiet plate — a different server for the same episode. Only
//                  offered while there is more than one source AND the per-
//                  episode budget allows it (see `changeSourceLeft`).
//   Go back        ghost, with an arrow — always safe, never competing.
//
// WHY CHANGE SOURCE IS BUDGETED. It was a bottomless button: the walk wraps, so
// a viewer could hop forever through the same five dead sources, each hop
// costing a resolve and a 14-second window, with the card looking identical at
// the start and the end. Two hops per episode is where a real player stops
// pretending — after that the honest answer is "this episode will not play
// here", and the card says it with Try again and an exit.
// ─────────────────────────────────────────────────────────────────────────────

import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { AppIcon } from '@/components/ui/AppIcon';
import { RoundedPressable } from '@/components/ui/RoundedPressable';
import { SURFACE } from './playerStyles';
import { font, radii } from '@/lib/ui/tokens';

/**
 * A malformed deep link render NOTHING that could stream.
 *
 * `miori://watch/<id>/<not-a-number>` is reachable: `scheme: "miori"` is in
 * `app.json`. The screen refuses the route before anything reads it; this is
 * only the sentence that explains why.
 */
export const InvalidLinkCard = memo(function InvalidLinkCard({ onBack }: { onBack: () => void }) {
  return (
    <View style={styles.scrim} pointerEvents="auto">
      <Animated.View entering={FadeInDown.duration(200)} style={styles.card}>
        <View style={styles.iconWell}>
          <AppIcon name="alert" size={26} color={DANGER} strokeWidth={2} />
        </View>
        <Text style={styles.kicker}>THIS LINK</Text>
        <Text style={styles.title}>That link is not an episode</Text>
        <Text style={styles.body}>
          Miori could not read an anime and episode number out of this address.
        </Text>
        <View style={styles.actions}>
          <CardButton label="Go back" icon="back" variant="quiet" onPress={onBack} />
        </View>
      </Animated.View>
    </View>
  );
});

export interface PlaybackErrorCardProps {
  /** The offline sentence earns its own title; everything else is a failure. */
  offline: boolean;
  /**
   * THE CAUSE FIRST, IN THE VIEWER'S TERMS.
   *
   * `failure.headline` is `describeFailure`'s verdict on the engine's own
   * message, and it leads because it is the only line that tells anyone what to
   * do. The request-level `error` string is the fallback for the two failures
   * that never come from the player: the resolve deadline, and an AniList or
   * extension request that failed before there was ever a source to play.
   */
  headline: string;
  /**
   * The engine's raw message, kept rather than replaced — it is the only part
   * of this screen a bug report can use, and a classification that discarded it
   * would be substituting a guess for a fact. Null when it adds nothing.
   */
  detail: string | null;
  /**
   * The number of distinct sources in the list.
   *
   * Deliberately SOURCES rather than attempts: the retry budget is three rounds
   * over the same list, so "9 attempts" would describe a mechanism rather than
   * a situation.
   */
  sourceCount: number;
  /**
   * HOW MANY MORE TIMES "Change source" MAY BE OFFERED for this episode.
   *
   * The button is hidden at 0 — see the header. A budget rather than a disabled
   * button on purpose: a greyed control invites a tap that does nothing, and the
   * card has to be able to END. Try again and Go back are always there.
   */
  changeSourceLeft: number;
  onRetry: () => void;
  onChangeSource: () => void;
  onBack: () => void;
}

export const PlaybackErrorCard = memo(function PlaybackErrorCard({
  offline,
  headline,
  detail,
  sourceCount,
  changeSourceLeft,
  onRetry,
  onChangeSource,
  onBack,
}: PlaybackErrorCardProps) {
  // Every number this card prints is guarded: a count that arrives as NaN would
  // otherwise render "Tried all NaN sources" on the one screen a viewer is
  // already unhappy about. A bad count becomes 0, which reads as "no list".
  const count = Number.isFinite(sourceCount) ? Math.max(0, Math.floor(sourceCount)) : 0;
  const left = Number.isFinite(changeSourceLeft) ? Math.max(0, Math.floor(changeSourceLeft)) : 0;

  // No sources at all means there is nothing to change TO — the resolve itself
  // failed, so hops are not an option and Try again is the only useful lever.
  const canChange = !offline && count > 1 && left > 0;

  return (
    <View style={styles.scrim} pointerEvents="auto">
      <Animated.View entering={FadeInDown.duration(200)} style={styles.card}>
        <View style={[styles.iconWell, offline ? styles.iconWellOffline : null]}>
          {/* The app has no wifi glyph, and inventing one for a single card is
              how icon sets drift. Amber alert vs red alert says the same thing:
              this one is your connection, that one is the episode. */}
          <AppIcon name="alert" size={26} color={offline ? WARNING : DANGER} strokeWidth={2} />
        </View>
        <Text style={styles.kicker}>{offline ? 'CONNECTION' : 'PLAYBACK'}</Text>
        <Text style={styles.title}>{offline ? "You're offline" : 'Playback failed'}</Text>
        <Text style={styles.body}>{headline}</Text>

        {detail ? (
          <Text style={styles.detail} numberOfLines={3}>
            {detail}
          </Text>
        ) : null}
        {count > 1 && !offline ? (
          <Text style={styles.detail}>Tried all {count} sources.</Text>
        ) : null}

        <View style={styles.actions}>
          <CardButton label="Try again" icon="refresh" variant="primary" onPress={onRetry} />
          {canChange ? (
            <CardButton
              label="Change source"
              icon="layers"
              variant="quiet"
              onPress={onChangeSource}
            />
          ) : null}
          <CardButton label="Go back" icon="back" variant="ghost" onPress={onBack} />
        </View>

        {/* The budget, said out loud — but only once it is nearly spent, so a
            fresh failure is not told off for something it has not done yet. */}
        {canChange && left === 1 ? (
          <Text style={styles.footnote}>One more source to try after this.</Text>
        ) : null}
      </Animated.View>
    </View>
  );
});

const DANGER = '#FF6B6B';
const WARNING = '#FBBF24';

/**
 * One action on the error card.
 *
 * Press feedback is `RoundedPressable`'s spring (the same one the nav plates
 * use) rather than an opacity dip: this card appears when something has already
 * gone wrong, and a button that merely dims reads as another thing that failed.
 */
function CardButton({
  label,
  icon,
  variant,
  onPress,
}: {
  label: string;
  icon: 'refresh' | 'layers' | 'back';
  variant: 'primary' | 'quiet' | 'ghost';
  onPress: () => void;
}) {
  const primary = variant === 'primary';
  const ghost = variant === 'ghost';

  return (
    <RoundedPressable
      onPress={onPress}
      radius={radii.lg}
      pressScale={0.04}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.btnPress}
    >
      <View
        style={[
          styles.btn,
          primary ? styles.btnPrimary : null,
          ghost ? styles.btnGhost : styles.btnQuiet,
        ]}
      >
        <AppIcon
          name={icon}
          size={15}
          color={primary ? '#101014' : 'rgba(255,255,255,0.86)'}
          strokeWidth={2.2}
        />
        <Text
          style={[
            styles.btnText,
            primary ? styles.btnTextPrimary : null,
            ghost ? styles.btnTextGhost : null,
          ]}
        >
          {label}
        </Text>
      </View>
    </RoundedPressable>
  );
}

const styles = StyleSheet.create({
  /** The scrim: opaque enough to read on any frame, and it takes every touch. */
  scrim: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    backgroundColor: 'rgba(0,0,0,0.72)',
  },
  card: {
    width: '100%',
    maxWidth: 380,
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 20,
    paddingTop: 22,
    paddingBottom: 16,
    borderRadius: radii.xl + 4,
    // The same opaque base the settings panel uses — see its warning about
    // translucent + rounded + elevated cards on Android.
    backgroundColor: SURFACE.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.14)',
    borderTopColor: 'rgba(255,255,255,0.24)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.55,
    shadowRadius: 30,
  },
  iconWell: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,107,107,0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,107,107,0.28)',
    marginBottom: 4,
  },
  iconWellOffline: {
    backgroundColor: 'rgba(251,191,36,0.14)',
    borderColor: 'rgba(251,191,36,0.3)',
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
    fontSize: 18,
    lineHeight: 24,
    textAlign: 'center',
  },
  body: {
    color: 'rgba(255,255,255,0.72)',
    fontFamily: font.regular,
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    maxWidth: 340,
    marginTop: 2,
  },
  /**
   * The engine's own words, and the "tried N sources" count.
   *
   * Dimmer and smaller than the body on purpose: this is evidence, not the
   * headline.
   */
  detail: {
    color: 'rgba(255,255,255,0.38)',
    fontFamily: font.mono,
    fontSize: 11,
    lineHeight: 16,
    textAlign: 'center',
    maxWidth: 340,
  },
  actions: {
    width: '100%',
    gap: 8,
    marginTop: 14,
  },
  btnPress: { width: '100%' },
  btn: {
    height: 46,
    borderRadius: radii.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  btnPrimary: { backgroundColor: '#fff' },
  btnQuiet: { backgroundColor: 'rgba(255,255,255,0.12)' },
  btnGhost: { backgroundColor: 'transparent' },
  btnText: {
    color: '#fff',
    fontFamily: font.semibold,
    fontSize: 14,
    letterSpacing: 0.2,
  },
  btnTextPrimary: { color: '#101014', fontFamily: font.bold },
  btnTextGhost: { color: 'rgba(255,255,255,0.6)', fontFamily: font.medium },
  footnote: {
    color: 'rgba(255,255,255,0.34)',
    fontFamily: font.regular,
    fontSize: 11,
    lineHeight: 15,
    textAlign: 'center',
    marginTop: 8,
  },
});
