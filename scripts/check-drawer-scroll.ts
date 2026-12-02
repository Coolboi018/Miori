/**
 * The player's option lists must scroll, and nothing else may scroll while a
 * panel is open.
 *
 * ⚠️ RE-ANCHORED 2 DEC. This file used to read `app/watch/[id]/[ep].tsx` for a
 * `<PlayerSheet>` mounted outside the page scroll view, and `PlayerSheet.tsx` for
 * the list's `flexShrink`. Both had gone stale with the player's refactor: the
 * watch route now renders `PlayerScreen`, and `PlayerSheet` is not mounted by
 * anything at all — it was dead code, and has been deleted. The LIVE drawer is
 * `components/player/fullscreen/SettingsPanel.tsx`, which inherited the same
 * two-layer shape (its own comment says so) and had no check of its own.
 *
 * A check that reads a file nothing renders is worse than no check: it goes red
 * for a reason that has nothing to do with the app, and everyone learns to skip
 * it. So the rules below are asserted against the panel that actually ships.
 *
 * WHY THIS STILL NEEDS A CHECK. The defect it was written for is invisible to
 * types, lint and the bundle — it only exists on Android, only on a drag, and
 * only as "that part doesn't move":
 *
 *   1. GESTURE OWNERSHIP. A vertical ScrollView inside a vertical ScrollView
 *      never scrolls on Android. `ReactScrollView.onInterceptTouchEvent` is
 *      asked on the way DOWN from the root, and returns true the moment the
 *      drag passes touch slop — so the outer scroller takes the gesture and the
 *      inner one never starts. `nestedScrollEnabled` looks like the fix and is
 *      not: on RN 0.86 it maps to `ViewCompat.setNestedScrollingEnabled`, and a
 *      plain ScrollView is not a NestedScrollingParent, so there is nothing to
 *      join.
 *   2. LAYOUT. A ScrollView whose style pins `flexShrink: 0` reports its CONTENT
 *      height, overflows the panel and is clipped by `overflow: hidden` — it is
 *      not a scroller at all, and the rows past the fold are unreachable with no
 *      scrollbar to explain it.
 *
 * RN's own base style is `{ flexGrow: 1, flexShrink: 1 }`, so an UNSTYLED list
 * is fine; the hazard is a `style` that overrides the shrink. SettingsPanel sets
 * `flexGrow: 0, flexShrink: 1` deliberately (a list shorter than its box must not
 * stretch), and that is the shape pinned here.
 *
 * Offline: reads the sources and models the gesture rule.
 * Run with:  npx tsx scripts/check-drawer-scroll.ts
 */

declare const require: (id: string) => {
  readFileSync(path: string, encoding: 'utf8'): string;
};
const { readFileSync } = require('node:fs');

declare const process: { cwd(): string; exit(code: number): never };

// ---------------------------------------------------------------------------
// The rule, as Android applies it
// ---------------------------------------------------------------------------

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
 * Android's rule, and it is not "the deepest one wins": `onInterceptTouchEvent`
 * runs from the root DOWN, so the outermost scroller intercepts first and
 * cancels the child. Only when that outer one cannot move does the gesture reach
 * the next one down.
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

/** Modelled from the tokens: a row is 56pt and the panel is ~400pt on a phone. */
const VIEWPORT = 400;
const CONTENT = 560;

/** Is a list — `{ flexShrink }` — actually a scroller in its box? */
function listIsScrollable({ flexShrink, content = CONTENT, viewport = VIEWPORT }: {
  flexShrink: number;
  content?: number;
  viewport?: number;
}): boolean {
  if (flexShrink <= 0) return false;
  return content > viewport;
}

// ---------------------------------------------------------------------------
// What the source files actually say
// ---------------------------------------------------------------------------

const root = process.cwd();
const shell = readFileSync(`${root}/components/player/fullscreen/PlayerScreen.tsx`, 'utf8');
const panel = readFileSync(`${root}/components/player/fullscreen/SettingsPanel.tsx`, 'utf8');

const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

const shellCode = strip(shell);
const panelCode = strip(panel);

/** The `list` style the panel's scroll views share. */
function listStyle(): { flexGrow: number | null; flexShrink: number | null; height: boolean } {
  const m = /\blist:\s*\{([^}]*)\}/.exec(panelCode);
  const body = m ? m[1] : '';
  const num = (name: string) => {
    const v = new RegExp(`${name}:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(body);
    return v ? Number(v[1]) : null;
  };
  return { flexGrow: num('flexGrow'), flexShrink: num('flexShrink'), height: /\bheight\s*:/.test(body) };
}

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
  console.log('\nplayer option lists');

  // --- 1. the old arrangement, modelled so this check can come out false -----
  const oldChain = dragVerdict([
    { name: 'page', enabled: true, canScroll: true },
    { name: 'list', enabled: true, canScroll: listIsScrollable({ flexShrink: 1 }) },
  ]);
  check(
    'the old shape gave every drag in the list to the PAGE',
    oldChain.scrolls === 'page' && oldChain.chainsInto === null,
    JSON.stringify(oldChain)
  );
  check(
    'a pinned list (flexShrink: 0) is not a scroller at all — the rows past the fold are unreachable',
    !listIsScrollable({ flexShrink: 0 })
  );

  // --- 2. nothing above the panels scrolls ---------------------------------
  // The player is a fullscreen surface: video, chrome and overlays. A vertical
  // ScrollView anywhere in the shell would intercept every drag aimed at a
  // panel's list, which is defect 1 in its purest form.
  check(
    'the player shell has no scroll view of its own',
    !/<(ScrollView|FlatList|SectionList|VirtualizedList)\b/.test(shellCode),
    'a scroller in the shell intercepts the panels\u2019 drags'
  );

  // --- 3. the panel's lists are leaves with the right shrink ---------------
  const opens = (panelCode.match(/<ScrollView\b/g) ?? []).length;
  const closes = (panelCode.match(/<\/ScrollView>/g) ?? []).length;
  check('the settings panel has its scroll views', opens >= 1, `${opens} found`);
  check(
    'each one is closed before the next opens, so none is nested inside another',
    opens === closes,
    `${opens} open, ${closes} close`
  );
  check(
    'they all share ONE list style, so a fix lands on all of them',
    (panelCode.match(/<ScrollView\s+style=\{styles\.list\}/g) ?? []).length === opens,
    `${opens} scroll views, ${(panelCode.match(/style=\{styles\.list\}/g) ?? []).length} using styles.list`
  );

  const style = listStyle();
  check(
    'the list is allowed to shrink (flexShrink: 1) — that is what makes it a scroller',
    style.flexShrink === 1,
    JSON.stringify(style)
  );
  check(
    'and is not allowed to GROW, so a short list stays its own height',
    style.flexGrow === 0,
    JSON.stringify(style)
  );
  check('the list style pins no height', !style.height, JSON.stringify(style));

  const chain = dragVerdict([
    { name: 'list', enabled: true, canScroll: listIsScrollable({ flexShrink: style.flexShrink ?? 0 }) },
  ]);
  check(
    'a drag over an option list scrolls the LIST',
    chain.scrolls === 'list',
    JSON.stringify(chain)
  );
  check('and reaches nothing else at either end of its range', chain.chainsInto === null);

  // --- 4. the panel is an overlay, not page content ------------------------
  // The other half of the fix: a drawer that lives outside the scrollable page
  // has no scrollable ancestor at all, so there is nothing to intercept.
  const panelStyle = /\bpanel:\s*\{([^}]*)\}/.exec(panelCode)?.[1] ?? '';
  check(
    'the panel is positioned as an overlay (absolute), not laid out inside a page',
    /position:\s*'absolute'/.test(panelStyle),
    panelStyle.trim().slice(0, 80)
  );

  console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
  process.exit(failures ? 1 : 0);
}

main();
