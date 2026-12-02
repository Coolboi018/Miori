/**
 * The watch page's episode list must scroll, and nothing else may.
 *
 * ⚠️ RE-ANCHORED 2 DEC. This file used to read `app/watch/[id]/[ep].tsx` and
 * assert that an inline 480pt episode box was a plain `View` rather than a
 * scroller. That box no longer exists: the episode list is `EpisodePanel`, a
 * full-height overlay that slides in from the right, with its own `FlatList`.
 * The old anchors (`styles.epBoxContent`, `boxY`, `pageRef`) went with it, so the
 * check was failing on a file that had stopped containing the thing it was
 * looking for — red for a reason unrelated to the app, which is how a check stops
 * being read.
 *
 * WHY IT STILL NEEDS A CHECK. The defect it was written for cannot be seen by
 * any tool in this repo — it types, lints and bundles, and it only exists on
 * Android, on a drag, as "that part doesn't move". Three fixes were tried on the
 * old box and two made it worse (`nestedScrollEnabled` on a plain ScrollView;
 * `scrollEnabled={false}`, which hides the bug by deleting the scroller). The
 * rule underneath all of that:
 *
 *   ONE SCROLLER PER SURFACE. `ReactScrollView.onInterceptTouchEvent` runs from
 *   the root DOWN and claims the drag the moment it passes touch slop, so an
 *   outer scroller starves an inner one. The panel therefore has to be an
 *   OVERLAY with exactly one list in it, and the player shell may not scroll at
 *   all — otherwise every drag inside the panel is taken by something above it.
 *
 * RN's ScrollView base style is `{ flexGrow: 1, flexShrink: 1 }`, so an unstyled
 * FlatList is a scroller; what breaks it is a `style` that pins `flexShrink: 0`
 * or a fixed `height`, which makes it report its content height and get clipped
 * by the panel's `overflow: hidden`.
 *
 * Offline: reads the sources and models the gesture rule.
 * Run with:  npx tsx scripts/check-episode-box-scroll.ts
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

function dragVerdict(chain: Scroller[]): { scrolls: string | null; boxReachable: boolean } {
  const owner = chain.find((s) => s.enabled && s.canScroll);
  return {
    scrolls: owner?.name ?? null,
    // The rows are reachable only if the ONLY scroller in the chain is the list
    // they are in — i.e. nothing above it scrolled.
    boxReachable: owner?.name === 'list',
  };
}

/** Modelled from the panel: a 56pt row, ~50 episodes, a ~400pt phone panel. */
const rowOverflows = (rows: number) => rows * 56 > 400;

// ---------------------------------------------------------------------------
// What the source file actually says
// ---------------------------------------------------------------------------

const root = process.cwd();
const src = readFileSync(`${root}/components/player/fullscreen/EpisodePanel.tsx`, 'utf8');
const shell = readFileSync(`${root}/components/player/fullscreen/PlayerScreen.tsx`, 'utf8');

/**
 * The source with its comments removed.
 *
 * NOT OPTIONAL: this file documents the anti-patterns it forbids, so matching
 * the prose would go red every time someone explains the bug well.
 */
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
const shellCode = shell.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

/** The style body for one key in the panel's StyleSheet. */
function styleBody(name: string): string {
  const m = new RegExp(`\\b${name}:\\s*\\{([^}]*)\\}`).exec(code);
  return m ? m[1] : '';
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
  console.log('\nwatch page episode list');

  // --- 1. the old shape, modelled so this check can come out false ----------
  const oldChain = dragVerdict([
    { name: 'page', enabled: true, canScroll: true },
    { name: 'box', enabled: true, canScroll: rowOverflows(50) },
  ]);
  check(
    'the old shape gave every drag on the box to the PAGE',
    oldChain.scrolls === 'page',
    JSON.stringify(oldChain)
  );
  check('…and left the rows past the fold unreachable', !oldChain.boxReachable);

  // --- 2. the shell does not scroll ----------------------------------------
  check(
    'the player shell has no scroll view, so nothing can intercept the panel',
    !/<(ScrollView|FlatList|SectionList|VirtualizedList)\b/.test(shellCode)
  );

  // --- 3. the panel is an overlay ------------------------------------------
  const panel = styleBody('panel');
  check('the panel is positioned absolute (an overlay, not page content)', /position:\s*'absolute'/.test(panel));
  check(
    'the panel pins no height, so it fits the surface whatever the viewport',
    !/\bheight\s*:/.test(panel),
    panel.trim().slice(0, 80)
  );

  // --- 4. exactly ONE scroller, and it is the episode list ------------------
  // `[\s>]` after the tag name, not `\b`: `useRef<FlatList<PanelEpisode>>` is a
  // TYPE, and counting it would report a second scroller that does not exist.
  const scrollers =
    (code.match(/<(ScrollView|FlatList|SectionList|VirtualizedList)[\s>]/g) ?? []).length;
  check(
    'the panel contains exactly one scroller',
    scrollers === 1,
    `${scrollers} found \u2014 a second one is starved by whichever is outer`
  );
  check('and it is the episode FlatList, with a ref', /<FlatList\b[\s\S]{0,80}?ref=\{listRef\}/.test(code));
  check(
    'no ScrollView survives in the panel',
    !/<ScrollView\b/.test(code),
    'the module-level backstop for the two fixes that only silenced the warning'
  );

  // --- 5. the list is a real scroller, not a clipped box -------------------
  // A fixed window from the opening tag rather than "up to the first `/>`": the
  // list's own `renderItem` contains self-closing rows, so the first `/>` can be
  // INSIDE the element and would cut the props before `getItemLayout`.
  const listStart = code.indexOf('<FlatList');
  const listBlock = listStart === -1 ? '' : code.slice(listStart, listStart + 2400);
  check(
    'the list does not pin a height (it would report content height and be clipped)',
    !/\bheight\s*:/.test(listBlock) && !/style=\{\{\s*height/.test(listBlock),
    listBlock.slice(0, 90)
  );
  check(
    'the list does not pin flexShrink: 0',
    !/flexShrink:\s*0\b/.test(listBlock),
    'RN\u2019s ScrollView base is flexShrink: 1; overriding it to 0 stops it scrolling'
  );
  check('rows are laid out by index, so a long list is not measured blind', /getItemLayout=/.test(code));

  // --- 6. it opens AT the current episode ---------------------------------
  check(
    'opening scrolls to the current episode by MEASURED offset',
    /scrollToOffset\(\{\s*offset:\s*Math\.max\(0,\s*y - 40\)/.test(code)
  );
  check(
    '…with an index-based fallback while rows are still being measured',
    /scrollToIndex\(\{\s*index:\s*i/.test(code),
    'a measure race must not leave the panel at the top of a 50-episode list'
  );
  check(
    'the measured offsets are cleared when the panel closes (they move with the data)',
    /rowOffsets\.current\.clear\(\)/.test(code)
  );

  console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
  process.exit(failures ? 1 : 0);
}

main();
