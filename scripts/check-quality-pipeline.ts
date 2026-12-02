// The quality pipeline — the rules, driven directly.
//
// 2 Dec report, verbatim: "I had 720p as default … sometimes some episode says
// 'now 360p' beside the 720p … then I tapped Auto and the whole app stucked,
// while the audio was coming, then it crashed."
//
// Two defects, one cause: a locked rung was delivered as an ABR CEILING over
// the master playlist (so the picture could sit below the label and the sheet
// said so), and Auto over that master asked for a URL identical to the one
// playing — which the screen answered with a full native `replaceAsync`.
//
// This script drives `lib/player/qualityPlan.ts` for real and reads the screen
// and the sheet for the wiring rules that cannot live in a pure function. Every
// rule names the failure it prevents.
import { labelForHeight, offeredAnywhere, planQuality } from '../lib/player/qualityPlan';

// Same shape as the other source-reading checks: the battery runs under plain
// `tsx`, which has Node, while the app's tsconfig deliberately has no Node types.
declare const require: (id: string) => {
  readFileSync(path: string, encoding: 'utf8'): string;
};
const { readFileSync } = require('node:fs');
declare const process: { cwd(): string; exit(code: number): never };

let pass = 0;
let fail = 0;

function check(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass += 1;
  } else {
    fail += 1;
    console.error(`  ✗ ${name}\n      expected ${e}\n      actual   ${a}`);
  }
}

function verify(name: string, ok: boolean, detail: string): void {
  if (ok) pass += 1;
  else {
    fail += 1;
    console.error(`  ✗ ${name} — ${detail}`);
  }
}

const MASTER = 'https://cdn.test/master.m3u8';
const rung720 = {
  url: 'https://cdn.test/720/index.m3u8',
  label: '720p',
  width: 1280,
  height: 720,
};

console.log('\n1. what a quality choice opens\n');

check('Auto opens the source itself', planQuality(null, MASTER), { kind: 'master' });
check(
  'an unresolved ladder is Auto, never an index nobody resolved',
  planQuality(undefined, null),
  { kind: 'master' }
);
check('a muxed master plays the rung AS ITSELF', planQuality(rung720, MASTER), {
  kind: 'variant',
  url: rung720.url,
});
check(
  'the same rung, already open, is a NO-OP (not a re-prepare)',
  planQuality(rung720, rung720.url),
  { kind: 'noop' }
);
check(
  're-picking the rung already playing cannot re-open the stream',
  planQuality({ ...rung720 }, rung720.url),
  { kind: 'noop' }
);
check(
  'a separate-audio master keeps the URL and moves only the ceiling',
  planQuality({ ...rung720, separateAudio: true }, MASTER),
  { kind: 'ceiling', cap: { width: 1280, height: 720 } }
);
check(
  '…the same ceiling even when that master is the URL already playing',
  planQuality({ ...rung720, separateAudio: true }, MASTER),
  { kind: 'ceiling', cap: { width: 1280, height: 720 } }
);
check(
  'a heightless rung on a video-only master caps nothing (never a 0-pixel ceiling)',
  planQuality({ url: 'https://cdn.test/bandwidth.m3u8', label: '1800k', separateAudio: true }, MASTER),
  { kind: 'ceiling', cap: null }
);
check(
  'a reload passes playingUrl=null, so the same URL still re-opens (the ladder’s in-place step)',
  planQuality(rung720, null),
  { kind: 'variant', url: rung720.url }
);

/**
 * THE RULE ORDER IS THE CONTRACT, not an implementation detail.
 *
 * `separateAudio` MUST be decided before the same-URL shortcut, or a video-only
 * master's rung would try to load a silent playlist; and the same-URL shortcut
 * must come before `variant`, or every re-pick would re-prepare the stream.
 */
{
  const src = readFileSync(`${process.cwd()}/lib/player/qualityPlan.ts`, 'utf8');
  const sep = src.indexOf("if (picked.separateAudio) return { kind: 'ceiling'");
  const same = src.indexOf('if (playingUrl && playingUrl === picked.url) return { kind: \'noop\' }');
  const variant = src.indexOf("return { kind: 'variant', url: picked.url }");
  verify(
    'the plan decides separate-audio → same-URL → variant, in that order',
    sep > 0 && same > sep && variant > same,
    'the silent picture and the pointless re-prepare both come back if the order flips'
  );
}

console.log('\n2. availability — "not offered" is a claim that needs evidence\n');

{
  const ladders = {
    0: [{ label: '1080p' }, { label: '720p' }],
    1: [{ label: '720p' }],
    2: [],
  };
  check('a label one source offers is offered', offeredAnywhere(ladders, '720p'), true);
  check('a label no read ladder offers is absent', offeredAnywhere(ladders, '480p'), false);
  check(
    'an UNREAD source is unknown, not absent',
    offeredAnywhere({ 0: undefined }, '720p'),
    false
  );
  check('a height names its label', labelForHeight(720), '720p');
  check('no height names nothing', labelForHeight(null), null);
}

console.log('\n3. the screen\n');

const screen = readFileSync(`${process.cwd()}/components/player/fullscreen/PlayerScreen.tsx`, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^[ \t]*\/\/.*$/gm, '');
const rows = readFileSync(
  `${process.cwd()}/components/player/fullscreen/usePlayerMenuRows.ts`,
  'utf8'
);
const route = readFileSync(`${process.cwd()}/app/watch/[id]/[ep].tsx`, 'utf8');

verify(
  'every quality open goes through the plan',
  /import \{ planQuality \} from '@\/lib\/player\/qualityPlan'/.test(screen) &&
    /const plan = planQuality\(/.test(screen) &&
    !/ceilingOnly/.test(screen),
  'an inline second rule beside the plan is how the 360p defect grew back the first time'
);
verify(
  'the ceiling has ONE writer, and it cannot throw on a released player',
  /const writeCap = useCallback\(/.test(screen) &&
    /writeCap\(cap\)/.test(screen) &&
    (screen.match(/player\.maxResolution = /g) ?? []).length <= 2,
  'six inline `maxResolution` writes with six different guards is how one of them lands on a released player'
);
verify(
  'a prepare that is already running is waited out, not overlapped',
  /await waitForPrepare\(\)/.test(screen) &&
    /prepareGateRef\.current = preparing\.then/.test(screen) &&
    /prepareBusyRef\.current = false/.test(screen),
  'prepare() runs on the Android main thread: two at once is the documented freeze'
);
verify(
  'a pick never re-prepares the URL already playing',
  /const alreadyOnMaster =/.test(screen) &&
    /pendingSeek\.current = alreadyOnMaster \? null : at/.test(screen),
  'Auto over an uncapped master replaced the master with itself, mid-playback — the reported hang'
);
verify(
  'an automatic rung that arrives late does not re-open a playing item',
  /const pictureUp = firstFrameRef\.current \|\| playbackProgressRef\.current/.test(screen) &&
    /const seatWindowOpen =/.test(screen) &&
    /const maySeat = !pictureUp \|\| seatWindowOpen/.test(screen) &&
    /if \(!maySeat\) return;/.test(screen),
  'the remembered rung landing after the first frame used to re-buffer the episode with nobody touching it'
);
verify(
  '…but the opening seconds still honour the stated quality',
  /QUALITY_SEAT_WINDOW_MS/.test(screen) && /openedAtRef\.current = Date\.now\(\)/.test(screen),
  'a seat window of zero is "the setting is ignored on slow gathers", which is the 360p report again'
);
verify(
  '"not offered anywhere" needs EVERY ladder read',
  /const allRead =/.test(screen) &&
    /variantsRef\.current\[i\] !== undefined/.test(screen) &&
    /setMissingQuality\(allRead \? wanted\[wanted\.length - 1\] : null\)/.test(screen),
  'a timed-out master is unknown, never absent — guessing "not available" is the same lie in the other direction'
);
verify(
  'a pick while offline is refused instead of blanking the picture',
  /if \(offlineRef\.current\) \{\s*setQualityNotice\('You are offline/.test(screen),
  'a replace with no radio throws, the effect returns early on `offlineRef`, and the buffered picture is gone with no card'
);
verify(
  'a failed pick says so instead of throwing',
  /try \{/.test(screen) &&
    /Could not change quality\. Try again\./.test(screen) &&
    /That quality is no longer in the list\./.test(screen),
  'a tap can land while a gather rebuilds the ladder; an unhandled JS error is a crash path'
);
verify(
  'the player route has its own error boundary',
  /export \{ RootErrorBoundary as ErrorBoundary \}/.test(route),
  'a render error in the player should be a screen with a way out, not the app closing'
);

console.log('\n4. the sheet\n');

verify(
  'only Auto carries the live height',
  /qualitySel !== null\s*\?\s*undefined/.test(rows) && /now \$\{liveHeight\}p/.test(rows),
  '"720p (now 360p)" on a checked row is the report, verbatim'
);
verify(
  'a checked rung row never contradicts itself',
  !/liveBelow/.test(rows),
  'the hint beside a selected rung must describe the ROW (own / source N), not a rival height'
);
verify(
  'the chip reports what is playing, not what was asked',
  /if \(asked > 0 && liveHeight != null && liveHeight !== asked\) return `\$\{liveHeight\}p`/.test(rows),
  'a video-only master can sit under its ceiling; the chip must not claim the ceiling'
);
verify(
  'the sheet can render "not offered here" and a failed-pick note',
  /__qmissing/.test(rows) && /__qnotice/.test(rows),
  'a stated default nobody offers must not fall through to Auto in silence'
);
verify(
  '"no selectable qualities" needs a COMPLETED read, not a failed one',
  /qualityPhase === 'empty'\) \{/.test(rows) && !/=== 'empty' \|\|/.test(rows),
  'on a dead connection the sheet said "could not read the list" AND "no selectable qualities" in the same panel'
);
verify(
  'only one row is ever checked in the quality sheet',
  /key: '__current'[\s\S]{0,400}?selected: false/.test(rows),
  'Auto ✓ beside "Playing at 360p" ✓ is two answers to one question'
);
verify(
  'a Refresh tap during a read neither starts a second one nor spends the sheet\u2019s retry',
  /if \(gatheringRef\.current\) return;\s*[\s\S]{0,900}?sheetRetriedRef\.current = true/.test(screen),
  'the tap did nothing and the sheet then sat on a stale list until it was closed'
);
verify(
  'a failed-pick note does not outlive the open that saw it',
  /if \(menu !== 'quality'\)[\s\S]{0,700}setQualityNotice\(null\)/.test(screen),
  'the next open greeted the viewer with a failure from minutes ago'
);

console.log(
  fail
    ? `\n${fail} failed, ${pass} passed\n`
    : `\nall ${pass} passed — a chosen rung is the rung that opens (or the reason it cannot), ` +
        `a choice that changes no URL prepares nothing, and no two native prepares overlap.\n`
);
process.exit(fail ? 1 : 0);
