/**
 * The player's settings drawer must scroll on its own, and no page scroller may
 * sit above it.
 *
 * RE-ANCHORED 5 DEC. This file used to read `app/watch/[id]/[ep].tsx` and
 * `components/player/PlayerSheet.tsx` — the old watch page and its bottom sheet.
 * Both are gone: the route is now a six-line stub that renders the fullscreen
 * `PlayerScreen`, the drawer is `SettingsPanel`, and `PlayerSheet` is dead (no
 * import anywhere). The old anchors made every check below report "not found",
 * which is a stale test, not a broken app.
 *
 * WHY THIS STILL NEEDS A CHECK. The defect it pins is invisible to types, lint
 * and the bundler:
 *
 *   1. GESTURE OWNERSHIP. A vertical ScrollView inside a vertical ScrollView
 *      never scrolls on Android. `ReactScrollView.onInterceptTouchEvent` runs
 *      from the root down and intercepts at touch slop, so the page takes the
 *      drag and the option list never starts. The fullscreen player has NO page
 *      scroll view at all, which is what makes the drawer safe.
 *   2. LAYOUT. A ScrollView defaults to `flexShrink: 0`, so under a definite
 *      height it reports its CONTENT height, overflows the card and is clipped.
 *      `styles.list` must shrink to its box (`flexShrink: 1`) — and must NOT use
 *      the `flex: 1` shorthand, which sets `flexBasis: 0` with `flexGrow: 0` and
 *      resolves the scroller to zero height (the empty-card bug, shipped twice).
 *
 * Run with:  npx tsx scripts/check-drawer-scroll.ts
 */

// This project does not carry `@types/node`, so the one filesystem call this
// script needs is declared here rather than by adding a dev dependency to a
// project that never ships one.
declare const require: (id: string) => {
  readFileSync(path: string, encoding: 'utf8'): string;
};
const { readFileSync } = require('node:fs');

// ---------------------------------------------------------------------------
// The rules, as the platform applies them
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
  /** What the drag is actually scrolling. */
  scrolls: string | null;
  /** What the leftover drag reaches when the first one hits its end. */
  chainsInto: string | null;
}

/**
 * Who owns a vertical drag that starts inside the innermost scroller.
 *
 * Android's rule, and it is not "the deepest one wins": `onInterceptTouchEvent`
 * runs from the root down, so the OUTERMOST scroller intercepts first and
 * cancels the child. Only when that outer one cannot move does the gesture
 * reach the next one down. Nothing above the outermost ever gets a look, which
 * is why the player having no page scroller is what fixes this.
 */
function dragVerdict(chain: Scroller[]): Verdict {
  for (let i = 0; i < chain.length; i++) {
    const s = chain[i];
    if (s.enabled && s.canScroll) {
      const outer = chain.slice(0, i).find((c) => c.enabled && c.canScroll);
      return { scrolls: s.name, chainsInto: outer?.name ?? null };
    }
  }
  return { scrolls: null, chainsInto: null };
}

/**
 * Does the list act as a scroller at all?
 *
 * `flexShrink` is the whole question. With 0 the ScrollView is sized by its
 * content, so the box it sits in never has a range to scroll — it just paints
 * past the bottom of the card and gets clipped.
 */
function listIsScrollable(opts: {
  viewport: number;
  content: number;
  flexShrink: number;
}): boolean {
  if (opts.flexShrink <= 0) return false;
  return opts.content > opts.viewport;
}

/** The drawer is only as tall as the card; both halves of the report. */
const VIEWPORT = 139; // a landscape card, minus the drawer header
const CONTENT = 264; // "Off" + a handful of subtitle tracks

// ---------------------------------------------------------------------------
// What the source files actually say
// ---------------------------------------------------------------------------

const root = process.cwd();
// JSX lives in `PlayerScene.tsx` since step 4 (18 Dec); read both files.
const player =
  readFileSync(`${root}/components/player/fullscreen/PlayerScreen.tsx`, 'utf8') +
  readFileSync(`${root}/components/player/fullscreen/PlayerScene.tsx`, 'utf8');
const panel = readFileSync(`${root}/components/player/fullscreen/SettingsPanel.tsx`, 'utf8');

/** The source with comments removed — this file documents what it forbids. */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

const playerCode = code(player);
const panelCode = code(panel);

/** The body of one style block from the panel's `StyleSheet`. */
function styleBody(name: string): string {
  const m = new RegExp(`\\b${name}:\\s*\\{([^}]*)\\}`).exec(panelCode);
  return m ? m[1] : '';
}

/** Is the drawer's list ScrollView allowed to shrink to its box? */
function shrinkFromSource(): number {
  const v = /flexShrink:\s*(\d+(?:\.\d+)?)/.exec(styleBody('list'));
  return v ? Number(v[1]) : 0;
}

/** The `flexShrink` the list ScrollView is actually rendered with. */
function shrinkAppliedToList(): number {
  // Here the style is a shared object on every branch, so "declared" is
  // "applied" unless a branch builds its own inline style — which none does.
  const branches = panelCode.split('<ScrollView').slice(1);
  const allUseList = branches.length > 0 && branches.every((b) => /^\s*style=\{styles\.list\}/.test(b));
  return allUseList ? shrinkFromSource() : 0;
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
  console.log('\nplayer settings drawer');

  // --- 1. gesture ownership, old shape vs the one on disk -----------------
  // The OLD arrangement: the drawer mounted inside a page scroll view. Modelled
  // here so this check can come out false.
  const oldChain = dragVerdict([
    { name: 'page', enabled: true, canScroll: true },
    { name: 'list', enabled: true, canScroll: listIsScrollable({ viewport: VIEWPORT, content: CONTENT, flexShrink: 1 }) },
  ]);
  check(
    'the old shape gave every drag in the list to the PAGE',
    oldChain.scrolls === 'page' && oldChain.chainsInto === null,
    JSON.stringify(oldChain)
  );

  check(
    'the fullscreen player has no page scroller above the drawer',
    !/<ScrollView\b/.test(playerCode),
    'a page ScrollView would intercept the list drag on Android'
  );
  check(
    'the player mounts the drawer',
    /<SettingsPanel\b/.test(playerCode),
    'SettingsPanel is the one drawer'
  );
  check(
    'the retired PlayerSheet is not imported',
    !/\bPlayerSheet\b/.test(playerCode),
    'the old bottom sheet is dead code'
  );

  // The chain as the source actually builds it: a drawer outside a page has no
  // scrollable ancestor, so there is nothing to intercept and nothing to chain
  // into.
  const newChain = dragVerdict([
    { name: 'list', enabled: true, canScroll: listIsScrollable({ viewport: VIEWPORT, content: CONTENT, flexShrink: shrinkAppliedToList() }) },
  ]);
  check(
    'a drag over the option list scrolls the LIST',
    newChain.scrolls === 'list',
    JSON.stringify(newChain)
  );
  check(
    'and reaches nothing else at either end of its range',
    newChain.chainsInto === null,
    JSON.stringify(newChain)
  );

  // --- 2. the list has to be allowed to shrink ----------------------------
  check(
    'every option list is the same shrinking scroller (flexShrink: 1)',
    shrinkFromSource() === 1 && shrinkAppliedToList() === 1,
    `styles.list flexShrink ${shrinkFromSource()}, applied ${shrinkAppliedToList()}`
  );
  check(
    'which is what makes it a scroller at all',
    listIsScrollable({ viewport: VIEWPORT, content: CONTENT, flexShrink: shrinkAppliedToList() }),
    'the list still reports its content height and is clipped by the card'
  );
  // ...and the shrink must not be a magic number that only works because the
  // list is short: a list that fits must stay put.
  check(
    'a list shorter than its box is not made scrollable by the shrink',
    !listIsScrollable({ viewport: 300, content: 90, flexShrink: shrinkAppliedToList() })
  );
  check(
    'the list is never given the flex:1 shorthand (zero-height bug)',
    !/\bflex\s*:\s*1\b/.test(styleBody('list')),
    styleBody('list').trim()
  );

  // --- 3. the drawer must not block the video while closed ----------------
  check(
    'the drawer does not block the video while closed',
    /pointerEvents=\{visible \? 'auto' : 'none'\}/.test(panelCode)
  );

  console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
  process.exit(failures ? 1 : 0);
}

main();
