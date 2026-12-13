// Home's loading state — the page's real geometry, lit by one travelling band.
//
// WHY IT SWEEPS RATHER THAN BREATHES. This used to be a single opacity pulse over
// every plate: one shared value, cheapest motion there is. It looked calm and it
// told the eye almost nothing, because a whole page dimming in unison has no
// direction and no progress in it — at 1.1s a cycle it read as a screen waiting,
// not as a page arriving. The detail page and the profile use a band of light
// that crosses the plate (`components/ui/Shimmer.tsx`), and that is what this
// file now does too: one `ShimmerSweep`, one UI-thread translate, and each plate
// takes its own slice of that timeline so the wave walks down the page.
//
// THE COST DOES NOT GROW IN THE WAY IT LOOKS LIKE IT DOES. A plate is three
// views (clip box, band, gradient) instead of one plain view, so ~37 plates is
// ~110 views rather than ~37. It is paid only while `LoadingBoundary` says
// loading — with the persisted cache that is a genuinely cold first launch —
// and the animation itself stays on the compositor, which is the point: the JS
// thread is busy parsing the very response this skeleton stands in for.
//
// IT IS SMALL ON PURPOSE. Hero + two rails is everything that fits above the
// fold of a phone; rails below it are never seen before real content replaces
// them, so they are not drawn. Fewer plates alive during the handover means the
// frame where real content replaces this costs less, which is where any hitch
// would come from.
//
// GEOMETRY IS COPIED, NOT IMPORTED, from `HeroCarousel`, `MediaRail`,
// `SectionHeader` and `PosterCard` — same policy as `DetailSkeleton`. The
// numbers are commented with their source so a change to a real component that
// moves a block is a change that has to be made here too.

import { StyleSheet, View } from 'react-native';

import { useTheme } from '@/lib/ui/useTheme';
import { layout, radii, spacing } from '@/lib/ui/tokens';
import { Shimmer, ShimmerSweep } from '@/components/ui/Shimmer';
import { HERO_HEIGHT } from './HeroCarousel';
import type { TileStyleKey } from '@/lib/settings/store';

/** `PosterCard`'s own tile width — the rails' real geometry. */
const TILE_W = 124;

/** Plates across one rail — as many as fit a phone's width, like `MediaRail`'s
 *  `initialNumToRender`. */
const TILES = 5;

/** How many rails to draw: what sits above the fold, no more. */
const RAILS = 2;

/**
 * THE WAVE, IN CLOCK UNITS.
 *
 * `RAIL_SPAN` is how far the band travels across one row of tiles and
 * `RAIL_LEAD` is how far each rail trails the one above it, so the light walks
 * down the page instead of flaring every plate on the same frame. `LINE_LEAD` is
 * the caption trailing the art it belongs to: a title plate that lights up with
 * its poster reads as one object, and one that lights up after it reads as a
 * caption arriving.
 *
 * These are asserted in `scripts/check-sweep-spans.ts` — keep the two in step.
 */
const RAIL_SPAN = 0.62;
const RAIL_LEAD = 0.13;
const LINE_LEAD = 0.06;

/** The hero's own text bars, before the rails start. */
const HERO_LEAD = 0.05;

/**
 * The cycle, and it has to be the LARGEST offset anything below asks for — see
 * `ShimmerSweep`. A `span` short of that does not look wrong; it looks like the
 * bottom of the page never lights up, because the last plate's window opens
 * after the clock has already looped.
 */
const span = (rails: number) =>
  Math.max(
    HERO_LEAD * 4,
    (rails - 1) * RAIL_LEAD + RAIL_SPAN + LINE_LEAD * 2
  );

export function HomeSkeleton({
  tileStyle = 'framed',
  rails = RAILS,
}: {
  tileStyle?: TileStyleKey;
  /** Rails above the fold. Home's real count is irrelevant past two — nothing
      below the fold is ever seen before content replaces it. */
  rails?: number;
}) {
  const { color } = useTheme();
  const framed = tileStyle === 'framed';
  const plate = color.bg.elevated;

  return (
    <ShimmerSweep span={span(rails)}>
      <View style={styles.page} accessibilityRole="progressbar" accessibilityLabel="Loading">
        {/*
          The hero, at its real height, so nothing moves when content lands.
          The art is one full-bleed plate; the card's own furniture — the kicker,
          the title, the meta line and the CTA — is drawn where the real card
          puts it, so the page's shape is readable before a single poster loads.
        */}
        <View style={styles.hero}>
          <Shimmer plate={color.bg.surface} radius={0} style={StyleSheet.absoluteFill} at={0} />
          <View style={styles.heroCard}>
            <Shimmer plate={plate} radius={4} style={styles.kicker} at={HERO_LEAD} />
            <Shimmer plate={plate} radius={6} style={styles.heroTitle} at={HERO_LEAD * 2} />
            <Shimmer plate={plate} radius={4} style={styles.heroMeta} at={HERO_LEAD * 3} />
            <Shimmer plate={plate} radius={radii.full} style={styles.heroCta} at={HERO_LEAD * 4} />
          </View>
        </View>

        {Array.from({ length: rails }, (_, r) => {
          const base = r * RAIL_LEAD;
          return (
            <View key={r} style={styles.section}>
              {/* The heading, as a bar: a skeleton is a shape, not text. */}
              <Shimmer plate={plate} radius={radii.full} style={styles.heading} at={base} />
              <View style={styles.rail}>
                {Array.from({ length: TILES }, (_, j) => {
                  const at = base + (j / (TILES - 1)) * RAIL_SPAN;
                  return (
                    <View
                      key={j}
                      style={[
                        styles.tile,
                        framed
                          ? {
                              backgroundColor: color.bg.surface,
                              borderColor: color.border.muted,
                            }
                          : null,
                      ]}
                    >
                      <Shimmer
                        plate={plate}
                        radius={framed ? radii.sm : radii.lg}
                        style={styles.art}
                        at={at}
                      />
                      <View style={styles.caption}>
                        <Shimmer
                          plate={plate}
                          radius={4}
                          style={styles.line}
                          at={at + LINE_LEAD}
                        />
                        <Shimmer
                          plate={plate}
                          radius={4}
                          style={styles.lineShort}
                          at={at + LINE_LEAD * 2}
                        />
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          );
        })}
      </View>
    </ShimmerSweep>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  // `HeroCarousel`'s own box: full width, HERO_HEIGHT tall, and its card sits at
  // the bottom.
  hero: {
    height: HERO_HEIGHT,
    width: '100%',
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  // `HeroCard`'s card: the page gutter horizontally, `spacing.huge` off the
  // bottom to clear the pagination dots, and `spacing.sm` between its parts.
  heroCard: {
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.huge,
    gap: spacing.sm,
  },
  // `HeroCarousel` → kicker: 10px tracked caps.
  kicker: { height: 10, width: 92 },
  // `HeroCarousel` → GradientText: fontSize 23, one line.
  heroTitle: { height: 24, width: '72%', marginTop: 2 },
  // `HeroCarousel` → metaRow: a 7px dot and one 12px line.
  heroMeta: { height: 12, width: '56%', marginTop: 2, marginBottom: spacing.sm + 2 },
  // `HeroCarousel` → cta: 10pt of padding over a 16px line.
  heroCta: { height: 36, width: 132 },
  // `MediaRail`'s own top margin, so the first rail starts where it will really
  // start rather than jumping down when data lands.
  section: { marginTop: spacing.xxl },
  // `SectionHeader` → title: 132 wide, at the page gutter, 12px above the rail.
  heading: {
    height: 14,
    width: 132,
    marginLeft: layout.gutter,
    marginBottom: spacing.md,
  },
  // `MediaRail`'s rail padding and gap, verbatim — same gutters as the real
  // rows, so the plates line up with where the tiles will be.
  rail: { paddingHorizontal: spacing.lg, gap: spacing.md, flexDirection: 'row' },
  tile: {
    width: TILE_W,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 4,
  },
  art: { width: '100%', aspectRatio: layout.posterRatio },
  // `PosterCard`'s caption box, so the tile's height is the real tile's height.
  caption: { paddingHorizontal: 9, paddingTop: 7, paddingBottom: 9 },
  line: { height: 16, width: '88%' },
  lineShort: { height: 16, width: '54%', marginTop: 4 },
});
