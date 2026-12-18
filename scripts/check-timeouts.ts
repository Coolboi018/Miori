// Pins the ONE stage-timeout table (gap 2, 18 Dec).
//
//   npx tsx scripts/check-timeouts.ts
//
// The table is only worth having if every row has a limit AND a next step, and
// if the numbers are the ones the player really uses. So this script:
//   1. drives the real `STAGE_TIMEOUTS` table from `lib/player/session/timeouts.ts`;
//   2. asserts each limit equals the constant imported from its owner module;
//   3. reads the two MIRROR literals at their source (extension fetch defaults,
//      subtitle fetch budget), so a silent change there fails here.
//
// No behavior is tested here — the owners' own checks test the rules.

import {
  STAGE_TIMEOUTS,
  PROVIDER_PROBE_MS,
  SUBTITLE_FETCH_MS,
} from '../lib/player/session/timeouts';
import { SEEK_STALL_MS, STALL_MS } from '../lib/player/health';
import { FIRST_FRAME_TIMEOUT, FRAME_RECOVERY_TIMEOUT, MAX_FAILOVER_WALL_MS } from '../lib/player/failover';
import { DOWNLOADING_PATIENCE_MS, OFFLINE_CARD_AFTER_MS, RECONNECT_SETTLE_MS } from '../lib/player/recovery';
import { RESOLVE_GRACE_MS, RESOLVE_HANDOFF_MS } from '../lib/player/resolveWindow';
import { DUB_RETRY_COOLDOWN_MS } from '../lib/player/resolveCache';
import { QUALITY_HANDOFF_TIMEOUT_MS } from '../lib/player/rung';
import { NO_AUDIO_GRACE_MS, NO_AUDIO_RECHECK_MS } from '../lib/player/silence';
import { PICK_DEBOUNCE_MS } from '../lib/player/pickGate';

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

const REQUIRED = [
  'provider-probe',
  'resolve',
  'first-frame',
  'stall',
  'seek',
  'no-audio',
  'offline-spinner',
  'reconnect',
  'failover-budget',
];

const byStage = new Map(STAGE_TIMEOUTS.map((r) => [r.stage, r]));

// 1. Every row is complete: a stage, a label, a positive limit, a next step,
//    and an owner. A timeout without a reaction is a spinner that never ends.
check('the table is not empty', STAGE_TIMEOUTS.length > 0);
check(
  'every row has a stage, label, limit, next step and owner',
  STAGE_TIMEOUTS.every(
    (r) =>
      r.stage.length > 0 &&
      r.label.length > 0 &&
      Number.isFinite(r.limitMs) &&
      r.limitMs > 0 &&
      r.onTimeout.length > 0 &&
      r.owner.length > 0
  )
);
check(
  'no stage appears twice',
  byStage.size === STAGE_TIMEOUTS.length,
  'two rows for one stage means one of them will drift'
);
check(
  'every required stage has a row',
  REQUIRED.every((s) => byStage.has(s as never)),
  `missing: ${REQUIRED.filter((s) => !byStage.has(s as never)).join(', ')}`
);

// 2. The numbers ARE the owner constants (not copies that can drift).
const OWNED: [string, number][] = [
  ['resolve', RESOLVE_GRACE_MS],
  ['resolve-handoff', RESOLVE_HANDOFF_MS],
  ['first-frame', FIRST_FRAME_TIMEOUT],
  ['frame-recovery', FRAME_RECOVERY_TIMEOUT],
  ['stall', STALL_MS],
  ['stall-downloading', DOWNLOADING_PATIENCE_MS],
  ['seek', SEEK_STALL_MS],
  ['quality-handoff', QUALITY_HANDOFF_TIMEOUT_MS],
  ['no-audio', NO_AUDIO_GRACE_MS],
  ['no-audio-recheck', NO_AUDIO_RECHECK_MS],
  ['offline-spinner', OFFLINE_CARD_AFTER_MS],
  ['reconnect', RECONNECT_SETTLE_MS],
  ['failover-budget', MAX_FAILOVER_WALL_MS],
  ['dub-cooldown', DUB_RETRY_COOLDOWN_MS],
  ['pick-debounce', PICK_DEBOUNCE_MS],
];
for (const [stage, value] of OWNED) {
  check(`${stage} limit is its owner constant (${value} ms)`, byStage.get(stage as never)?.limitMs === value);
}

// 3. Mirrored literals: two modules the plain-tsx battery cannot import.
//    Read the source and fail if the number moved without this table.
const fetchSrc = readFileSync('lib/extensions/fetch.ts', 'utf8');
const subsSrc = readFileSync('components/player/fullscreen/hooks/usePlayerSubtitles.ts', 'utf8');
check(
  `provider probe mirror matches fetch.ts (${PROVIDER_PROBE_MS} ms)`,
  (fetchSrc.match(/ms = 8000/g) ?? []).length >= 2,
  'probeSource and probeHls both default to 8000 ms'
);
check(
  `subtitle fetch mirror matches the hook (${SUBTITLE_FETCH_MS} ms)`,
  /fetchText\(t\.url, 10_000/.test(subsSrc),
  'usePlayerSubtitles fetches with a 10 s budget'
);

// ---------------------------------------------------------------------------
console.log(
  failures
    ? `\n${failures} failed\n`
    : '\nall passed — every wait in the player has a limit, a next step, and the\nsame number the owner module uses.\n'
);
process.exit(failures ? 1 : 0);
