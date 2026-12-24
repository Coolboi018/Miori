// Pins the ONE transition state (`lib/player/transition.ts`) and the shapes both
// player surfaces take from it.
//
//   npx tsx scripts/check-transition.ts
//
// The 5 Dec report: a quality or source change showed the loading UI twice, and
// the centre spinner never showed at all. The double was two opens; the missing
// spinner was the stage owning the whole window, since a resume seek used to be
// a reason to keep the cover up. Both are decisions, not incidents, so they are
// driven here — the module is the shipping one.

import { transitionPhase, type TransitionInput } from '../lib/player/transition';

// Same reader the other source-reading checks use (this repo has no
// `@types/node`): a local declaration and a `require`.
declare const require: (id: string) => {
  readFileSync(path: string, encoding: 'utf8'): string;
};
const { readFileSync } = require('node:fs');
declare const process: { cwd(): string; exit(code: number): never };
declare const console: { log(...args: unknown[]): void; error(...args: unknown[]): void };

let pass = 0;
let fail = 0;

function check(name: string, ok: boolean, detail: string): void {
  if (ok) {
    pass += 1;
  } else {
    fail += 1;
    console.error(`  ✗ ${name} — ${detail}`);
  }
}

const section = (title: string) => console.log(`\n${title}\n`);

/** A quiet input: picture up, nothing in flight. */
const IDLE: TransitionInput = {
  resolving: false,
  switchPending: false,
  pictureUp: true,
  recovering: false,
  resumeSeeking: false,
  seekPending: false,
  awaitingTarget: false,
  error: false,
  offline: false,
};

section('1. nothing is happening');

check(
  'a playing episode is not a transition',
  transitionPhase(IDLE) === 'none',
  'a permanent state would put a cover or a ring over a working episode'
);

section('2. opening — no picture for the item being opened');

check(
  'a scrape is an open',
  transitionPhase({ ...IDLE, pictureUp: false, resolving: true }) === 'opening',
  'the stage is the only surface that can say what is being waited on'
);
check(
  'a re-open with no frame yet is an open, even while the resolve is done',
  transitionPhase({ ...IDLE, pictureUp: false }) === 'opening',
  'a quality or source change replaces the media item, so the picture goes with it'
);
check(
  'an episode switch is an open',
  transitionPhase({ ...IDLE, switchPending: true }) === 'opening',
  'the previous episode\'s last frame is still on the player and must not be described by the chrome'
);
check(
  'a resume seek armed before the first frame stays an open',
  transitionPhase({ ...IDLE, pictureUp: false, resumeSeeking: true }) === 'opening',
  'there is nothing to draw a ring over until a frame exists — the cover is the honest surface'
);
check(
  'a recovery open with no picture is an open',
  transitionPhase({ ...IDLE, pictureUp: false, recovering: true }) === 'opening',
  'a hop leaves the screen with no source attached'
);

section('3. seeking — the picture exists, the playhead does not belong there yet');

check(
  'a re-open\'s resume seek is a seek, not an open (the missing spinner)',
  transitionPhase({ ...IDLE, resumeSeeking: true }) === 'seeking',
  'the frame has landed; the ring is the feedback, and the cover over a rendered frame is what hid it'
);
check(
  'a scrub or skip is a seek',
  transitionPhase({ ...IDLE, seekPending: true }) === 'seeking',
  'the picture stands frozen at the target while the buffer catches up'
);
check(
  'a recovery window with a picture up is a seek',
  transitionPhase({ ...IDLE, recovering: true }) === 'seeking',
  'blanking a frame the viewer can already see is worse than a ring over it'
);
check(
  'a position this item still OWES is a seek, from the moment the frame lands',
  transitionPhase({ ...IDLE, awaitingTarget: true }) === 'seeking',
  'a quality change renders the OPENING frame, then seeks: between the two the picture is black and the ring is the only honest feedback'
);
check(
  '…but never over an item that has not rendered yet (the cover still wins)',
  transitionPhase({ ...IDLE, pictureUp: false, awaitingTarget: true }) === 'opening',
  'there is nothing to draw a ring over until a frame exists'
);

section('4. the cards own their frame');

check(
  'an error is not a transition',
  transitionPhase({ ...IDLE, pictureUp: false, error: true }) === 'none',
  'a stage or ring over an error card claims something is still being waited on'
);
check(
  'offline is not a transition',
  transitionPhase({ ...IDLE, pictureUp: false, offline: true }) === 'none',
  'the offline card is the one voice, and a ring behind it would be a second'
);

section('5. the wiring (read off the source, not modelled)');

const ROOT = process.cwd();
/** Comments stripped, as every source-reading check does. */
// JSX lives in `PlayerScene.tsx` since step 4 (18 Dec); read both files.
const screen = (
  readFileSync(`${ROOT}/components/player/fullscreen/PlayerScreen.tsx`, 'utf8') +
  readFileSync(`${ROOT}/components/player/fullscreen/PlayerScene.tsx`, 'utf8')
)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^[ \t]*\/\/.*$/gm, '');

check(
  'the stage is the one state\'s first half',
  /const transition = transitionPhase\(\{/.test(screen) &&
    /const loadStageUp = transition === 'opening';/.test(screen),
  'two expressions over the same four flags is how the surfaces came to disagree'
);
check(
  'the resume target is part of the transition, not a gap after the first frame',
  /awaitingTarget: seekOwedTo != null/.test(screen) &&
    /const carriedTarget = pendingSeek\.current;/.test(screen) &&
    /setSeekOwedTo\(carriedTarget != null && carriedTarget > 10/.test(screen),
  'the ring used to start at the seek, so the black frame between the opening frame and the target had no feedback at all'
);
check(
  'the owed target ends on POSITION evidence, not on any tick',
  /Math\.abs\(p\.currentTime - owed\) <= TARGET_SETTLE_S/.test(screen),
  'a new item emits ticks at 0:00 while preparing; clearing on one of them is the black gap with no spinner'
);
check(
  'a viewer seek replaces the owed target',
  /resumeSeekAfterFrameRef\.current = null;\s*pendingSeek\.current = null;[\s\S]{0,700}?setSeekOwedTo\(null\)/.test(
    screen
  ),
  'the ring would otherwise wait for a playhead the viewer just left'
);
check(
  'the ring is the one state\'s second half, plus the health monitor\'s own words',
  /\(transition === 'seeking' \|\|[\s\S]{0,140}health\.kind === 'rebuffering'/.test(screen) &&
    /buffering=\{buffering && !loadStageUp\}/.test(screen),
  'the stage masks the ring, and nothing else may hide it — the ring is the only feedback a rendered frame gets'
);
check(
  'the startup gap after the stage drops shows the buffering ring',
  /openInFlightRef\.current = true;[\s\S]{0,400}?setStartingPlayback\(true\);[\s\S]{0,260}?player\.replaceAsync\(source\)/.test(
    screen
  ) &&
    /\(transition === 'seeking' \|\|\s*startingPlayback \|\|\s*health\.kind === 'rebuffering'/.test(screen) &&
    /playbackProgress && !openInFlightRef\.current/.test(screen) &&
    /setTimeout\(\(\) => setStartingPlayback\(false\), FIRST_FRAME_TIMEOUT\)/.test(screen),
  'the load stage covers the replace, but a black frame after it drops needs the same ring as a rebuffer — without treating the previous item\'s stale playing flag as proof or letting a missed event pin it forever'
);
check(
  'native loading shows the ring immediately and hides subtitles over a blank frame',
  /const \[playerLoading, setPlayerLoading\] = useState\(false\)/.test(screen) &&
    /p\.status === 'loading'/.test(screen) &&
    /health\.kind === 'stalled' \|\|\s*playerLoading \|\|\s*qualityPreparing(?:\s*\|\|\s*offlineWaiting)?\)/.test(screen) &&
    /hidden=\{[\s\S]{0,200}?loadStageUp \|\|[\s\S]{0,120}?!pictureUp \|\|[\s\S]{0,120}?startingPlayback \|\|[\s\S]{0,120}?playerLoading \|\|[\s\S]{0,120}?qualityPreparing/.test(
      screen
    ),
  'a loading status that waits for the 1Hz health tick leaves a paused glyph over a black frame, and subtitles over black are the clearest wrong-state signal'
);
const subtitleStage = readFileSync(
  `${ROOT}/components/player/fullscreen/SubtitleStage.tsx`,
  'utf8'
)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^[ \t]*\/\/.*$/gm, '');
check(
  'hidden subtitles stay mounted so their measured position survives a rebuffer',
  /<SubtitleOverlay[\s\S]{0,260}?hidden=\{hidden\}/.test(subtitleStage) &&
    !/if \(hidden\) return null/.test(subtitleStage) &&
    /opacity:\s*0/.test(
      readFileSync(`${ROOT}/components/player/SubtitleOverlay.tsx`, 'utf8')
    ),
  'unmounting the overlay threw away its measured stage, so the next line after a rebuffer painted at the fallback offset and jumped down to its place'
);
check(
  'gapless quality changes own a ring window and stale ticks cannot dismiss it',
  /const \[qualityPreparing, setQualityPreparing\] = useState\(false\)/.test(screen) &&
    /if \(changed\) beginQualityHandoff\(\)/.test(screen) &&
    /qualityHandoffAtRef\.current !== 0 &&[\s\S]{0,180}?QUALITY_HANDOFF_SETTLE_MS/.test(screen) &&
    /if \(p\.currentTime > 0\.5 && !openInFlightRef\.current\)/.test(screen) &&
    /cancelQualityHandoff\(\);\s*\/\/ The stage covers the replace|setStartingPlayback\(true\)/.test(screen) &&
    /QUALITY_HANDOFF_TIMEOUT_MS/.test(screen),
  'a ceiling-only pick never calls replaceAsync, and a same-player quality reload can take the old item\'s tick; without both guards the blank window stays unmarked or the stage drops early'
);
check(
  'tapping the already-selected rung forces a reload instead of being a dead tap',
  /const sameRung =/.test(screen) &&
    /markLoadReason\(debugSnapshotRef, sameRung \? 'quality-retry' : 'quality-ceiling'\)/.test(screen),
  'the ceiling was already written, so a re-tap on 1080p while the row says now 360p did nothing'
);
check(
  'ONE OPEN PER TRANSITION — a rung that arrives on its own never re-opens the attempt',  /const sameSource = committedSourceRef\.current === s;/.test(screen) &&
    /if \(sameAttempt && sameSource\)/.test(screen) &&
    /committedSourceRef\.current = s;/.test(screen),
  'a gather that lands during the pick\'s open called replaceAsync a second time: the second loading UI, and a second native prepare on the UI thread'
);
check(
  'a heightless ladder still gets its variant URL (nothing to cap on)',
  /const heightlessPick =/.test(screen),
  'the ceiling rule needs a height; without one the variant URL is the only way to honour the pick'
);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
