// Pins the event log ring buffer (gap 4, 18 Dec).
//
//   npx tsx scripts/check-event-log.ts
//
// Drives the REAL `lib/player/session/eventLog.ts` and reads the overlay source
// to pin that `markLoadReason` writes to it and the overlay shows the recent
// reasons. Memory only: no disk, no network, fixed cap.

import { createEventLog, playerEventLog, EVENT_LOG_CAP, EVENT_TEXT_MAX } from '../lib/player/session/eventLog';

declare const require: (id: string) => {
  readFileSync(path: string, encoding: 'utf8'): string;
};
const { readFileSync } = require('node:fs');

declare const process: { exit(code: number): never };

let failures = 0;
function check(name: string, pass: boolean, detail = ''): void {
  if (pass) {
    console.log(`  pass  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// 1. The ring keeps the newest cap events, in order, and drops the oldest.
const log = createEventLog(3);
for (let i = 1; i <= 5; i++) log.push({ reason: `r${i}`, at: i * 1000 });
check('the log is capped', log.size() === 3 && log.capacity() === 3);
check('the oldest events drop out', log.all().map((e) => e.reason).join(',') === 'r3,r4,r5');
check('recent(n) returns the last n, oldest first', log.recent(2).map((e) => e.reason).join(',') === 'r4,r5');
check('recent() with no count returns all kept events', log.recent().length === 3);
check('recent(0) is empty', log.recent(0).length === 0);
check('recent(99) clamps to what is kept', log.recent(99).length === 3);
check('all() is a copy, not the live list', (() => { const a = log.all(); a.pop(); return log.size() === 3; })());
check('at is kept when given', log.all()[0].at === 3000);
check('at defaults to now', (() => { const l = createEventLog(2); l.push({ reason: 'x' }); return l.all()[0].at > 0; })());

// 2. Optional fields survive; long text is clipped so memory stays small.
log.push({ reason: 'a very long reason '.repeat(20), phase: 'opening->playing', revision: 7, detail: 'host=cdn.example', at: 9000 });
const last = log.recent(1)[0];
check('phase, revision and detail are kept', last.phase === 'opening->playing' && last.revision === 7 && last.detail === 'host=cdn.example');
check(`reason is clipped to ${EVENT_TEXT_MAX} chars`, last.reason.length <= EVENT_TEXT_MAX);
check('the newest event is the last one', last.at === 9000);

// 3. clear empties the log.
log.clear();
check('clear empties the log', log.size() === 0 && log.all().length === 0);

// 4. Default cap is 200.
check('the default cap is 200', EVENT_LOG_CAP === 200);
const big = createEventLog();
for (let i = 0; i < 250; i++) big.push({ reason: `e${i}`, at: i });
check('default log holds the last 200', big.size() === 200 && big.all()[0].reason === 'e50' && big.recent(1)[0].reason === 'e249');
check('the shared log is an event log', playerEventLog.capacity() === EVENT_LOG_CAP && typeof playerEventLog.push === 'function');

// 5. Wiring, read off the source.
const logSrc = readFileSync('lib/player/session/eventLog.ts', 'utf8');
check(
  'the log module is memory only (no disk, no network, no imports)',
  !/^\s*import\s/m.test(logSrc) && !/\bAsyncStorage\b|\breadFileSync\b|\bfetch\s*\(/.test(logSrc)
);
const overlaySrc = readFileSync('components/player/fullscreen/PlayerDebugOverlay.tsx', 'utf8');
check(
  'markLoadReason appends to the shared log (debug gate kept)',
  /if \(PLAYER_DEBUG_ENABLED\) \{\s*ref\.current\.lastLoadReason = reason;\s*playerEventLog\.push\(\{ reason \}\);/.test(overlaySrc)
);
check('the overlay shows the recent reasons', /playerEventLog\s*\.recent\(4\)/.test(overlaySrc) && /log: \{logLine \|\| '-'/.test(overlaySrc));
const screenSrc = readFileSync('components/player/fullscreen/PlayerScreen.tsx', 'utf8');
check('the screen still calls markLoadReason', /markLoadReason\(/.test(screenSrc));

// ---------------------------------------------------------------------------
console.log(
  failures
    ? `\n${failures} failed\n`
    : '\nall passed — the event log keeps the last 200 reasons in memory, drops the\noldest, and the debug overlay shows the last four.\n'
);
process.exit(failures ? 1 : 0);
