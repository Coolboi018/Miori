// The genre SPOTLIGHT — one feature tile plus a row of portraits.
//
// A section that is only a rail of posters has no hierarchy: everything is the
// same size, so the eye has nothing to land on. The mosaic gives the section a
// front door. One show, big, with its key art at full width; four more beneath
// it as ordinary tiles. It is the magazine spread — a lead image and a strip of
// smaller ones — and it is the reason the explore page does not read as a list
// of rails.
//
// The feature tile is the SAME `MediaBannerCard` the films grid uses, at
// emphasis: one component, two sizes. A bespoke hero component here would be a
// second scrim implementation, a second accent rule and a second set of
// fallbacks to keep in sync.
//
// The four below are `PosterCard` — the app-wide tile, honouring the
// `home.tileStyle` setting like every other grid. Mixing shapes is the point;
// mixing tile STYLES is not, and that is what the setting decides.

import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme } from '@/lib/ui/useTheme';
import { DESKTOP_MAX_WIDTH, useDesktop } from '@/lib/ui/desktop';
import { layout, spacing } from '@/lib/ui/tokens';
import { MediaBannerCard } from './MediaBannerCard';
import { PosterCard } from './PosterCard';
import type { MediaItem } from '@/lib/anilist';
import type { TileStyleKey } from '@/lib/settings/store';

const GAP = spacing.md - 2;
/** The tail's own padding, INSIDE the gutter. */
const PAD = GAP - 1;
/** Tighter than GAP because the tile is already inside a padded plate. */
const TAIL_GAP = GAP - 2;
const TAIL_COLUMNS = 4;

export const FeatureMosaic = memo(function FeatureMosaic({
  items,
  onSelect,
  /** Shown on the feature tile's kicker, in the section's accent. */
  kicker,
  variant = 'framed',
  screenW,
}: {
  /** [feature, ...rest]. Anything past `1 + TAIL_COLUMNS` is not shown. */
  items: MediaItem[];
  onSelect: (media: MediaItem) => void;
  kicker?: string | null;
  variant?: TileStyleKey;
  screenW: number;
}) {
  const { color } = useTheme();
  const { isDesktop } = useDesktop();
  const feature = items[0];
  /**
   * A full-window feature on a monitor would be a 700px-tall banner — bigger
   * than the fold. The mosaic keeps its phone shape but settles into a centred
   * column, and the tail tiles are solved against that same column (not the
   * window) so the plate underneath stays exactly as wide as the feature.
   */
  const boxW = useMemo(
    () => (isDesktop ? Math.min(780, screenW - layout.gutter * 2) : screenW - layout.gutter * 2),
    [isDesktop, screenW]
  );
  /**
   * THE DESKTOP MOSAIC IS A MAGAZINE SPREAD, NOT A CENTRED PHONE COLUMN.
   *
   * What it was: the phone stack — a feature banner, then a plate of four
   * posters beneath — capped at 780px and centred in a 1600px page. That is a
   * phone layout with empty margins, which is exactly what it looked like.
   *
   * What it is: the feature on the left and the four tail posters as a 2x2 to
   * its right, both exactly as tall as each other, filling the page column.
   *
   * The geometry is SOLVED rather than guessed, because the two shapes have
   * different aspect ratios: a poster is 2:3 and a banner is 16:9. Two stacked
   * posters are `3t + gap` tall; the banner is `9F/16` tall. Setting them equal
   * and folding in `F + 2t + 2·gap = W` leaves one unknown:
   *
   *   t = (3W − 34·gap/3) / 22     and     F = W − 2t − 2·gap
   *
   * so the plates line up on both the top and bottom edge at any window width.
   * (At 1600: a 1132px feature beside two columns of 208px posters.)
   */
  const spread = useMemo(() => {
    const W = Math.min(DESKTOP_MAX_WIDTH, screenW) - layout.gutter * 2;
    const t = Math.round((3 * W - (34 / 3) * GAP) / 22);
    return { W, tailW: t, featureW: W - 2 * t - 2 * GAP };
  }, [screenW]);
  const tail = useMemo(
    () => items.slice(1, 1 + TAIL_COLUMNS),
    [items]
  );
  const tailW = useMemo(
    () =>
      // Measured against the plate's CONTENT box, not the screen: the plate
      // has its own padding, so deriving from `screenW` alone makes the four
      // tiles a few pixels wider than the box that holds them and the last one
      // hangs off the right edge.
      Math.floor((boxW - PAD * 2 - TAIL_GAP * (TAIL_COLUMNS - 1)) / TAIL_COLUMNS),
    [boxW]
  );
  const featureW = boxW;

  if (!feature) return null;

  return (
    <View style={[styles.wrap, isDesktop && styles.wrapDesktop]}>
      {isDesktop ? (
        <View style={[styles.spread, { width: spread.W, gap: GAP }]}>
          <MediaBannerCard
            media={feature}
            width={spread.featureW}
            onPress={onSelect}
            kicker={kicker}
            emphasis
          />
          {tail.length ? (
            <View style={[styles.spreadTail, { width: spread.tailW * 2 + GAP, gap: GAP }]}>
              {tail.map((m) => (
                <PosterCard
                  key={m.id}
                  media={m}
                  variant={variant}
                  width={spread.tailW}
                  onPress={onSelect}
                />
              ))}
            </View>
          ) : null}
        </View>
      ) : (
        <>
          <View style={styles.feature}>
            <MediaBannerCard
              media={feature}
              width={featureW}
              onPress={onSelect}
              kicker={kicker}
              emphasis
            />
          </View>

          {tail.length ? (
            <View
              style={[
                styles.tail,
                { backgroundColor: color.bg.surface, borderColor: color.border.muted },
              ]}
            >
              {tail.map((m) => (
                <PosterCard
                  key={m.id}
                  media={m}
                  variant={variant}
                  width={tailW}
                  onPress={onSelect}
                />
              ))}
            </View>
          ) : null}
        </>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  // No top margin: same contract as `SectionHeader` — the SECTION owns the gap
  // above itself, so a mosaic rendered under a heading gets the standard
  // rhythm instead of a heading-sized gap PLUS this one.
  wrap: {},
  // The spread is exactly as wide as the page column, so it centres itself.
  wrapDesktop: { alignItems: 'center' },
  spread: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  // 2x2. `gap` and the width are the values `spread` was solved against.
  spreadTail: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  feature: {
    paddingHorizontal: layout.gutter,
  },
  // A plate behind the strip rather than bare page: four tiles in a row need a
  // container or they read as fragments of the section above. `padding` and
  // `gap` are the values `tailW` was solved against — change one, change both.
  tail: {
    marginTop: GAP,
    marginHorizontal: layout.gutter,
    padding: PAD,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    gap: TAIL_GAP,
  },
});
