// Explore's loading state — the page's own shape, lit by one travelling band.
//
// WHY IT IS NOT `HomeSkeleton` ANY MORE. Explore used to borrow home's skeleton,
// which is a hero over two poster rails. Explore has no poster rails: below the
// hero it has the Browse form (genre pills, five dropdowns) and then a grid. So
// the borrowed skeleton promised a page that never arrived — plates for rows
// that do not exist, and nothing at all where the filter chrome and the nine
// tiles land. It swept, but it swept the wrong shape.
//
// SO THE GEOMETRY IS COPIED FROM THIS SCREEN, in the same way `DetailSkeleton`
// and `GridSkeleton` copy theirs: the hero from `HeroCarousel`, the headings from
// `SectionHeader`, the pill rows from `PillToggle`/`FilterDropdown`, the count
// line from the real `resultRow`, and the tiles from `MediaGrid`. A number that
// moves in one of those has to move here too.
//
// ONE CLOCK, ONE WAVE, TOP TO BOTTOM. `ShimmerSweep` drives every plate and each
// one takes a slice of that timeline (`at`), so the light crosses the hero, runs
// along the genre row, along the filter row, and then down the grid. Forty-eight
// plates on one animation is cheaper than forty-eight animations, and it reads
// as a page settling rather than as boxes blinking.
//
// IT ONLY EXISTS ON A GENUINELY COLD LAUNCH. `LoadingBoundary` asks for it only
// while the sections request has no data, which the persisted cache makes a
// first-launch event. The view cost below ~150 views is therefore paid once,
// not on every tab switch.

import { StyleSheet, View } from 'react-native';

import { useTheme } from '@/lib/ui/useTheme';
import { layout, radii, spacing } from '@/lib/ui/tokens';
import { Shimmer, ShimmerSweep, sweepAt } from '@/components/ui/Shimmer';
import { gridTileWidth } from './MediaGrid';
import { HERO_HEIGHT } from './HeroCarousel';
import type { TileStyleKey } from '@/lib/settings/store';

/** The hero's own bars — kicker, title, meta, CTA — one step apart. */
const HERO_LEAD = 0.05;

/** Where the Browse header starts, just after the hero's last bar. */
const BROWSE = 0.26;

/** A label bar trails its group by this, and its row of pills by the same again. */
const LABEL_LEAD = 0.05;

/** How far the band travels across one row of pills. */
const PILL_SPAN = 0.22;

/** The Browse grid: three rows, because the page size is nine tiles. */
const GRID_ROWS = 3;
const GRID_COLS = 3;

/** Inside the grid — the same wave `GridSkeleton` uses, so the two agree. */
const ROW_SPAN = 0.55;
const ROW_LEAD = 0.16;
const LINE_LEAD = 0.05;

/**
 * The offsets, derived in one place so the check script and this file cannot
 * drift: genre label, genre pills, filter label, filter pills, count line, grid.
 */
const GENRE_LABEL = BROWSE + LABEL_LEAD;
const GENRE = GENRE_LABEL + LABEL_LEAD;
const FILTER_LABEL = GENRE + PILL_SPAN + LABEL_LEAD * 2;
const FILTER = FILTER_LABEL + LABEL_LEAD;
const COUNT = FILTER + PILL_SPAN + LABEL_LEAD;
const GRID = COUNT + LABEL_LEAD;

/** The cycle, and it has to be the LARGEST offset below — see `ShimmerSweep`. */
const SPAN = GRID + (GRID_ROWS - 1) * ROW_LEAD + ROW_SPAN + LINE_LEAD * 2;

/** Widths that vary on purpose: equal plates would not read as pills. */
const GENRE_W = [76, 92, 68, 104, 84];
const FILTER_W = [92, 96, 84, 110, 86];

export function ExploreSkeleton({
  screenW,
  tileStyle = 'framed',
}: {
  /** The real window width — the grid's tiles are a fraction of it. */
  screenW: number;
  tileStyle?: TileStyleKey;
}) {
  const { color } = useTheme();
  const framed = tileStyle === 'framed';
  const plate = color.bg.elevated;
  const tileW = gridTileWidth(screenW, GRID_COLS);

  return (
    <ShimmerSweep span={SPAN}>
      <View style={styles.page} accessibilityRole="progressbar" accessibilityLabel="Loading">
        {/* The hero, at its real height. One full-bleed plate for the art, then
            the card's furniture where the real card puts it. */}
        <View style={styles.hero}>
          <Shimmer plate={color.bg.surface} radius={0} style={StyleSheet.absoluteFill} at={0} />
          <View style={styles.heroCard}>
            <Shimmer plate={plate} radius={4} style={styles.kicker} at={HERO_LEAD} />
            <Shimmer plate={plate} radius={6} style={styles.heroTitle} at={HERO_LEAD * 2} />
            <Shimmer plate={plate} radius={4} style={styles.heroMeta} at={HERO_LEAD * 3} />
            <Shimmer plate={plate} radius={radii.full} style={styles.heroCta} at={HERO_LEAD * 4} />
          </View>
        </View>

        {/* THE BROWSE HEADER — a title bar and the layout switch's pill. */}
        <View style={styles.section}>
          <View style={styles.headRow}>
            <Shimmer plate={plate} radius={radii.full} style={styles.heading} at={BROWSE} />
            <Shimmer
              plate={plate}
              radius={radii.full}
              style={styles.headPill}
              at={BROWSE + LABEL_LEAD}
            />
          </View>

          {/* THE FILTER FORM. A short label bar over each rail, then the rail. */}
          <Shimmer plate={plate} radius={radii.full} style={styles.label} at={GENRE_LABEL} />
          <View style={styles.pillRow}>
            {GENRE_W.map((w, i) => (
              <Shimmer
                key={`g${i}`}
                plate={plate}
                radius={radii.full}
                style={[styles.pill, { width: w }]}
                at={sweepAt(i, GENRE_W.length, PILL_SPAN, GENRE)}
              />
            ))}
          </View>

          <Shimmer plate={plate} radius={radii.full} style={styles.label} at={FILTER_LABEL} />
          <View style={styles.pillRow}>
            {FILTER_W.map((w, i) => (
              <Shimmer
                key={`f${i}`}
                plate={plate}
                radius={radii.full}
                style={[styles.pill, { width: w }]}
                at={sweepAt(i, FILTER_W.length, PILL_SPAN, FILTER)}
              />
            ))}
          </View>

          {/* The result count line, in the row's own box. */}
          <View style={styles.countRow}>
            <Shimmer plate={plate} radius={4} style={styles.count} at={COUNT} />
          </View>

          {/* THE GRID, at the real tile width, row-major so the wave wraps with
              the grid the way the tiles will. */}
          <View style={styles.grid}>
            {Array.from({ length: GRID_COLS * GRID_ROWS }).map((_, i) => {
              const row = Math.floor(i / GRID_COLS);
              const col = i % GRID_COLS;
              const at = GRID + row * ROW_LEAD + (col / (GRID_COLS - 1)) * ROW_SPAN;
              return (
                <View
                  key={i}
                  style={[
                    styles.tile,
                    {
                      width: tileW,
                      backgroundColor: framed ? color.bg.surface : 'transparent',
                      borderColor: color.border.muted,
                      borderWidth: framed ? StyleSheet.hairlineWidth : 0,
                    },
                  ]}
                >
                  <Shimmer
                    plate={plate}
                    radius={framed ? radii.sm : radii.md}
                    style={styles.art}
                    at={at}
                  />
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
              );
            })}
          </View>
        </View>
      </View>
    </ShimmerSweep>
  );
}

const styles = StyleSheet.create({
  // Clipped: nothing below the fold is worth drawing, and a skeleton taller
  // than the screen must not push the page.
  page: { flex: 1, overflow: 'hidden' },
  // `HeroCarousel`'s box, and `HeroCard`'s own padding.
  hero: { height: HERO_HEIGHT, width: '100%', justifyContent: 'flex-end', overflow: 'hidden' },
  heroCard: {
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.huge,
    gap: spacing.sm,
  },
  kicker: { height: 10, width: 92 },
  heroTitle: { height: 24, width: '72%', marginTop: 2 },
  heroMeta: { height: 12, width: '56%', marginTop: 2, marginBottom: spacing.sm + 2 },
  heroCta: { height: 36, width: 132 },

  // The ONE section gap, same value the real blocks open with.
  section: { marginTop: spacing.xxl },
  // `SectionHeader`: 132-wide title at the gutter, the trailing pill to its right,
  // 12px of air below.
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: layout.gutter,
    marginBottom: spacing.md,
    minHeight: 28,
  },
  heading: { height: 14, width: 132 },
  headPill: { height: 28, width: 62 },

  // `CenterLabel`: a short tracked label under its section, tight above its rail.
  label: {
    height: 9,
    width: 46,
    marginLeft: layout.gutter,
    marginTop: spacing.md,
    marginBottom: spacing.sm,
  },
  // `pillRow`: the real rails' gutter, gap and vertical padding.
  pillRow: {
    flexDirection: 'row',
    gap: spacing.sm - 2,
    paddingHorizontal: layout.gutter,
    paddingVertical: spacing.xs,
  },
  pill: { height: 34 },

  // The real `resultRow`: 12px line, 8 above, 12 below, in a 16-high box.
  countRow: {
    paddingHorizontal: layout.gutter,
    marginTop: spacing.sm,
    marginBottom: spacing.md,
    minHeight: 16,
    justifyContent: 'center',
  },
  count: { height: 12, width: 120 },

  // `MediaGrid`'s own gutters and gap.
  grid: {
    paddingHorizontal: layout.gutter,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  tile: { borderRadius: 10, padding: 4, gap: 6 },
  art: { width: '100%', aspectRatio: 2 / 3 },
  line: { height: 8, borderRadius: 4, width: '86%', marginTop: 2 },
  lineShort: { height: 8, borderRadius: 4, width: '52%' },
});
