/**
 * The fullscreen episode panel must be its own scroller, and the player must
 * not put a page scroller above it.
 *
 * RE-ANCHORED 5 DEC. This file used to read `app/watch/[id]/[ep].tsx` and assert
 * that the episode box was a plain View whose rows the PAGE carried. That page
 * is now a six-line stub that renders `PlayerScreen`; the episode list is
 * `EpisodePanel`'s own FlatList inside a full-height side panel. The old anchors
 * matched nothing, so every check reported "not found" — a stale test, not a
 * broken app.
 *
 * WHY THIS STILL NEEDS A CHECK. Android's `ReactScrollView.onInterceptTouchEvent`
 * runs from the root DOWN, so the OUTERMOST scroller wins. A nested vertical
 * scroller never moves: the page eats the drag and its rows past the fold are
 * unreachable, with no error and no scrollbar. The fullscreen player has no page
 * scroll view at all, which is the arrangement that makes the panel safe; this
 * file pins that arrangement, the panel's list configuration, and the measured
 * open-scroll.
 *
 * Run with:  npx tsx scripts/check-episode-box-scroll.ts
 */

// This project does not carry `@types/node`, so the one filesystem call this
// script needs is declared here rather than by adding a dev dependency to a
// project that never ships one.
declare const require: (id: string) => {
  readFileSync(path: string, encoding: 'utf8'): string;
};
const { readFileSync } = require('node:fs');

// ---------------------------------------------------------------------------
// The rule, as Android applies it
// ---------------------------------------------------------------------------

/** A scrollable in the chain, outermost first. */
interface Scroller {
  name: string;
  /** `scrollEnabled={false}` on Android also stops it INTERCEPTING. */
  enabled: boolean;
  /** Whether its content is larger than its box right now. */
  canScroll: boolean;
}

interface Verdict {
  /** What a drag starting inside the innermost scroller actually scrolls. */
  scrolls: string | null;
  /** What the leftover drag reaches when the first one hits its end. */
  chainsInto: string | null;
}

/**
 * Who owns a vertical drag that starts inside the innermost scroller.
 *
 * ⚠️ THE `boxReachable` COLUMN IS THE WHOLE POINT. A chain of one scroller
 * always scrolls — that is the panel, and it is correct. The defect is not "the
 * drag did nothing", it is "a second scroller existed above and the outer one
 * ate its drags while its rows sat unreachable".
 */
function dragVerdict(chain: Scroller[]): Verdict & { boxReachable: boolean } {
  const boxAt = chain.findIndex((c) => c.name === 'box');
  // The box's rows are only reachable if nothing ABOVE it claims the drag.
  // An outer scroller that cannot move is not a claimant.
  const boxReachable =
    boxAt !== -1 && !chain.slice(0, boxAt).some((c) => c.enabled && c.canScroll);
  for (let i = 0; i < chain.length; i++) {
    const s = chain[i];
    if (s.enabled && s.canScroll) {
      const outer = chain.slice(0, i).find((c) => c.enabled && c.canScroll);
      return { scrolls: s.name, chainsInto: outer?.name ?? null, boxReachable };
    }
  }
  return { scrolls: null, chainsInto: null, boxReachable: false };
}

/**
 * Does a long episode list overflow the panel? 65-80pt rows in a landscape
 * window easily pass the fold, which is why the list has to scroll at all.
 */
function boxOverflows(rows: number): boolean {
  const ROW_MIN = 65;
  const ROW_MAX = 80;
  const VIEWPORT_H = 420;
  return rows * ROW_MIN > VIEWPORT_H || rows * ROW_MAX > VIEWPORT_H;
}

// ---------------------------------------------------------------------------
// What the source files actually say
// ---------------------------------------------------------------------------

const root = process.cwd();
const player = readFileSync(`${root}/components/player/fullscreen/PlayerScreen.tsx`, 'utf8');
const panel = readFileSync(`${root}/components/player/fullscreen/EpisodePanel.tsx`, 'utf8');

/**
 * The source with its comments removed.
 *
 * ⚠️ NOT OPTIONAL. These rules are asserted against source text, and this file
 * *documents* the things it checks — `getItemLayout`, `scrollToIndex`, the word
 * `FlatList`. Matching the prose would make the check red every time someone
 * explains the code well. Strip first, then match.
 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

const playerCode = code(player);
const panelCode = code(panel);

/** The body of one style block from the panel's `StyleSheet`. */
function styleBody(name: string): string {
  const m = new RegExp(`\\b${name}:\\s*\\{([^}]*)\\}`).exec(panelCode);
  return m ? m[1] : '';
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

let failures = 0;
function check(name: string, pass: boolean, detail = '') {
  if (pass) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function main() {
  console.log('\nfullscreen episode panel');

  // --- 1. gesture ownership, old shape vs the one on disk ------------------
  // The OLD arrangement: the box's scroller inside the page's scroller.
  const oldChain = dragVerdict([
    { name: 'page', enabled: true, canScroll: true },
    { name: 'box', enabled: true, canScroll: boxOverflows(10) },
  ]);
  check(
    'the old shape gave every drag on the box to the PAGE',
    oldChain.scrolls === 'page' && oldChain.chainsInto === null,
    JSON.stringify(oldChain)
  );
  check('…and left the rows past the fold unreachable', !oldChain.boxReachable);

  check(
    'the fullscreen player has no page scroller above the panel',
    !/<ScrollView\b/.test(playerCode),
    'a page ScrollView would intercept the panel drag on Android'
  );

  // The shape on disk: the panel's FlatList is the only scroller the drag meets.
  const boxIsScroller = /<FlatList\b/.test(panelCode);
  const newChain = dragVerdict([
    { name: 'box', enabled: boxIsScroller, canScroll: boxOverflows(10) },
  ]);
  check(
    'a drag over the episode rows scrolls the PANEL LIST',
    newChain.scrolls === 'box',
    JSON.stringify(newChain)
  );
  check('and every row in it is reachable', newChain.boxReachable);
  check(
    'the rows are a FlatList, not a plain View',
    boxIsScroller,
    'ten rows do not fit the panel; a non-scroller would clip them'
  );

  // --- 2. the list is configured for a long series ------------------------
  const listProps = [
    ['getItemLayout', /getItemLayout=\{/],
    ['initialScrollIndex', /initialScrollIndex=\{/],
    ['initialNumToRender', /initialNumToRender=\{/],
    ['windowSize', /windowSize=\{/],
    ['removeClippedSubviews', /\bremoveClippedSubviews\b/],
    ['onViewableItemsChanged', /onViewableItemsChanged=\{/],
    ['viewabilityConfig', /viewabilityConfig=\{/],
  ] as const;
  for (const [name, re] of listProps) {
    check(`the list carries ${name}`, re.test(panelCode));
  }

  // --- 3. the panel spans the window (nothing is clipped by a cap) --------
  const panelStyle = styleBody('panel');
  check(
    'the panel spans the full height (top: 0, bottom: 0)',
    /\btop:\s*0\b/.test(panelStyle) && /\bbottom:\s*0\b/.test(panelStyle),
    panelStyle.trim()
  );
  check(
    'the panel does not block the video outside its width',
    /pointerEvents="box-none"/.test(panelCode)
  );

  // --- 4. the open-scroll measures instead of guessing --------------------
  check(
    'rows report their own offset into the list',
    /rowOffsets\.current\.set\(item\.number,\s*y\)/.test(panelCode)
  );
  check(
    'the open-scroll prefers the measured offset',
    /scrollToOffset\(\{\s*offset:\s*Math\.max\(0,\s*y\s*-\s*40\),\s*animated:\s*false\s*\}\)/.test(panelCode),
    'a reveal that ignores measurements scrolls to the wrong row'
  );
  check(
    'and falls back to scrollToIndex while rows are still measuring',
    /scrollToIndex\(\{\s*index:\s*i,\s*viewPosition:\s*0\.3,\s*animated:\s*false\s*\}\)/.test(panelCode)
  );
  check(
    'the offsets are cleared when the panel closes',
    /if\s*\(!visible\)\s*\{[\s\S]{0,200}?rowOffsets\.current\.clear\(\)/.test(panelCode),
    'stale offsets from a previous episode list would scroll to the wrong row'
  );

  // --- 5. the panel unmounts only after its exit animation ----------------
  check(
    'the panel unmounts after the close spring finishes, not before',
    /if \(finished && !visible\) setMounted\(false\)/.test(panelCode),
    'unmounting mid-flight makes the close a hard cut'
  );

  console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
  process.exit(failures ? 1 : 0);
}

main();
