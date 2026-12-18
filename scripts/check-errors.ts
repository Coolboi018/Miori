// Pins the ONE error type and its reactions (gap 3, 18 Dec).
//
//   npx tsx scripts/check-errors.ts
//
// Drives the REAL `lib/player/session/errors.ts` (which joins `failure.ts`,
// the resolve reasons and the offline path). No behavior is changed by this
// step; the rules are pinned before the session machine starts to use them.

import {
  ERROR_REACTIONS,
  classifyFailure,
  classifyOffline,
  classifyResolveFailure,
  isCurrent,
  reactionFor,
  staleError,
  type PlayerErrorKind,
} from '../lib/player/session/errors';

let failures = 0;
function check(name: string, pass: boolean, detail = ''): void {
  if (pass) {
    console.log(`  pass  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const KINDS: PlayerErrorKind[] = [
  'network',
  'source',
  'ratelimit',
  'stream',
  'missing',
  'fatal',
  'stale',
];

// 1. Each kind has exactly one reaction, and the map is complete.
check(
  'every kind has a reaction',
  KINDS.every((k) => typeof ERROR_REACTIONS[k] === 'string' && ERROR_REACTIONS[k].length > 0)
);
check(
  'reactionFor returns the same reaction as the table',
  KINDS.every((k) => reactionFor(k) === ERROR_REACTIONS[k])
);
check(
  'network waits instead of burning budget',
  reactionFor('network') === 'wait'
);
check(
  'a stale result is dropped',
  reactionFor('stale') === 'drop'
);

// 2. Engine failure messages map to the right kind.
const cases: [string, PlayerErrorKind][] = [
  ['DNS resolution failed for cdn.example', 'network'],
  ['Request timed out after 25000ms', 'network'],
  ['HTTP 403 Forbidden', 'source'],
  ['link expired', 'source'],
  ['404 not found', 'source'],
  ['429 Too Many Requests', 'ratelimit'],
  ['server said: rate limit reached', 'ratelimit'],
  ['Decoder failed: no video', 'stream'],
  ['ExoPlaybackException: decoder init error', 'stream'],
  ['<html>captive portal</html>', 'stream'],
  ['something nobody has ever seen', 'stream'],
];
for (const [msg, kind] of cases) {
  const err = classifyFailure(msg);
  check(`"${msg.slice(0, 34)}" -> ${kind}`, err.kind === kind, `got ${err.kind}`);
  check(`  ...and its message is never empty`, err.message.length > 0);
  check(`  ...and the raw text survives`, typeof err.cause === 'string' && err.cause.length > 0);
}

// 3. Blank and absent messages still give a usable error.
for (const blank of [undefined, null, '', '   ']) {
  const err = classifyFailure(blank);
  check(`blank message (${JSON.stringify(blank)}) -> stream with a sentence`, err.kind === 'stream' && err.message.length > 0);
}

// 4. Rate limit keeps Retry-After; other kinds do not get one invented.
const rl = classifyFailure('429 Too Many Requests', { retryAfterMs: 5000, host: 'cdn.example' });
check('a rate limit keeps retryAfterMs', rl.retryAfterMs === 5000);
check('a rate limit keeps the host', rl.host === 'cdn.example');
const src = classifyFailure('HTTP 403 Forbidden', { retryAfterMs: 5000 });
check('a non-rate error drops retryAfterMs', src.retryAfterMs === undefined);

// 5. Offline path.
const off = classifyOffline();
check('classifyOffline -> network', off.kind === 'network' && off.message.length > 0);

// 6. Resolve failure, from the shape NoSourcesError carries.
const absent = classifyResolveFailure('No dub for this episode yet.', ['no dub', 'no dub'], { absent: true });
check('an absent dub -> missing', absent.kind === 'missing');
check('  ...and keeps the clear sentence', absent.message === 'No dub for this episode yet.');
const blocked = classifyResolveFailure('No extension could resolve this episode', ['network blocked', 'blocked']);
check('all providers blocked -> network', blocked.kind === 'network');
const mixed = classifyResolveFailure('No extension could resolve this episode', ['blocked', 'no mapping']);
check('a mix of reasons -> fatal (the network did reach a host)', mixed.kind === 'fatal');
const emptyResolve = classifyResolveFailure(undefined, []);
check('an empty resolve -> fatal with a sentence', emptyResolve.kind === 'fatal' && emptyResolve.message.length > 0);
const rateResolve = classifyResolveFailure('429 Too Many Requests', ['429'], { retryAfterMs: 2500 });
check('a rate-limited resolve -> ratelimit with retryAfterMs', rateResolve.kind === 'ratelimit' && rateResolve.retryAfterMs === 2500);

// 7. Revision fence.
check('the same revision is current', isCurrent(4, 4));
check('an older revision is not current', !isCurrent(3, 4));
check('staleError -> stale', staleError().kind === 'stale');

// ---------------------------------------------------------------------------
console.log(
  failures
    ? `\n${failures} failed\n`
    : '\nall passed — one error type, seven kinds, one reaction each, and a blank\nmessage never produces an empty sentence.\n'
);
process.exit(failures ? 1 : 0);
