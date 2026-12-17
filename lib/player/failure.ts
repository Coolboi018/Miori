// Turning a player failure into something a person can act on.
//
// ═══════════════════════════════════════════════════════════════════════════
// WHY THIS IS NOT JUST `String(e.message)`
//
// expo-video's only failure signal is `StatusChangeEventPayload.error`, which
// is a single `{ message: string }` with nothing else — no code, no category,
// no HTTP status. The player was discarding it entirely and rendering one fixed
// sentence for every possible cause:
//
//     if (p.status === 'error') failoverRef.current();
//
// …and if the rounds ran out, "No source could play this episode."
//
// So a 403 from a CDN whose signed URL expired, a DNS failure in a lift, a
// codec the device cannot decode and a server that is simply down were four
// indistinguishable outcomes and one message. That is not a cosmetic problem.
// It is the difference between the viewer choosing "pick another source" and
// "wait for the tunnel", and the difference between a support report that says
// "HTTP 403" and one that says "it didn't work".
//
// The rule this file exists to hold: **the engine's own words always survive.**
// Whatever is guessed is added to the message, never substituted for it. A
// heuristic that silently replaced the raw text would be worse than no
// heuristic at all, because it would replace a fact with a guess and look
// confident doing it.
//
// NO IMPORTS, for the same reason as `health.ts` — `scripts/check-player-health.ts`
// runs this under plain `tsx`.

/** How a failure was classified. `'unknown'` is a normal result, not a failure. */
export type FailureKind =
  /** The request never completed: no route, DNS, timeout, TLS. */
  | 'offline'
  /** The server answered, and the answer was no. */
  | 'rejected'
  /** The URL was signed or time-limited and is no longer valid. */
  | 'expired'
  /** Bytes arrived but the device could not play them. */
  | 'unsupported'
  /** The server sent HTML or an empty body where media was expected. */
  | 'badResponse'
  /** No usable classification. The raw message is all we have. */
  | 'unknown';

export interface FailureReport {
  kind: FailureKind;
  /** One short line, second person, naming the cause. Never empty. */
  headline: string;
  /**
   * The engine's message, verbatim, so the classification above can be checked
   * against the thing it was derived from. Truncated only for display.
   */
  detail: string;
}

/**
 * Classification table.
 *
 * Order matters and is the design: `expired` is tested before `rejected`
 * because an expired signed URL is reported as a 403 and would otherwise be
 * filed as a plain rejection, which sends the viewer to a source that will fail
 * identically. Every entry is an exact token rather than a loose substring, so
 * an unrelated message cannot be swept into a bucket by containing a word.
 */
const RULES: { kind: Exclude<FailureKind, 'unknown'>; tokens: RegExp }[] = [
  {
    kind: 'expired',
    tokens:
      /(\bexpired\b|expir(?:ation|y)|token (?:is )?(?:invalid|expired)|signature (?:mismatch|invalid)|invalid_?token|403\s*forbidden)/i,
  },
  {
    kind: 'offline',
    tokens:
      /(\b(?:offline|no internet|network is unreachable|network ?lost|connection (?:reset|refused|timed? ?out|failed)|unable to (?:resolve|connect)|could not connect|unknownhost|timed out|timeout|ERROR_CODE_IO_NETWORK)\b|\bdns\b|\bETIMEDOUT\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bECONNRESET\b)/i,
  },
  {
    kind: 'rejected',
    tokens:
      /(\b(?:4\d\d|5\d\d)\b|forbidden|not found|access denied|unauthorized|http ?error|status ?code)/i,
  },
  {
    kind: 'unsupported',
    tokens:
      /(\bcodec\b|decoder|decoderinit|mediacodec|unsupported (?:format|type|codec|stream)|decoder failed|ExoPlaybackException.*?(?:audio|video) ?renderer|source error)/i,
  },
  {
    kind: 'badResponse',
    tokens: /(\bhtml\b|<!doctype|empty (?:response|body)|malformed|parse(?:d)? (?:error|exception)|not a valid)/i,
  },
];

/**
 * Long enough to be worth reading on a phone in landscape, short enough that a
 * multi-paragraph native stack trace does not push the Retry button off-screen.
 */
const DETAIL_MAX = 220;

/**
 * Classify and phrase a failure. Never returns an empty headline.
 *
 * An absent or blank message is a normal input, not an edge case: `statusChange`
 * carries `error` as optional, and a media item that simply ends with no error
 * at all reaches here as `undefined`. That case gets the same treatment as an
 * unrecognised one — say plainly that nothing is known, rather than rendering an
 * empty line in the middle of an error card.
 */
export function describeFailure(message?: string | null): FailureReport {
  const raw = typeof message === 'string' ? message.trim() : '';
  const detail = truncate(raw);

  if (!raw) {
    return {
      kind: 'unknown',
      headline: 'Playback stopped without a reason the player could report.',
      detail: 'No further detail was returned by the device.',
    };
  }

  for (const rule of RULES) {
    if (rule.tokens.test(raw)) {
      return { kind: rule.kind, headline: HEADLINES[rule.kind], detail };
    }
  }

  return { kind: 'unknown', headline: HEADLINES.unknown, detail };
}

/**
 * Second person, cause first, remedy where there is an obvious one.
 *
 * These are chosen to be things the viewer can do something about rather than
 * restatements of the classification — "the source failed" helps nobody, "this
 * mirror is offline" tells them the next tap will not help but another will.
 */
const HEADLINES: Record<FailureKind, string> = {
  offline: 'Lost the connection. Waiting for the network — try another source if it does not come back.',
  rejected: 'The server refused this stream. It may be rate-limited, or the link may be restricted in this region.',
  expired: 'This playback link has expired. Picking a source again gets a fresh one.',
  unsupported: 'This device could not decode the stream. A different source usually resolves it.',
  badResponse: 'The server sent something that is not a video. The source is misbehaving.',
  unknown: 'The stream stopped for a reason the player could not identify.',
};

/**
 * WHEN NOT ONE SOURCE COULD BE REACHED, SAY WHY THAT HAPPENS.
 *
 * A network that blocks these hosts — an ISP that shapes video traffic, a
 * filter, a captive portal — fails every request at the same moment, so no
 * source answers and the generic "no source could resolve this episode" sends
 * the viewer to retry a wall. The same symptom on the same hosts in another app
 * is what a VPN fixes, so the sentence names that lever.
 *
 * Lives here, with no imports, so the check scripts can drive the real rule.
 */
export const BLOCKED_NETWORK_MESSAGE =
  'No source could be reached. Your network may be blocking these sites — turn on a VPN or try another connection, then try again.';

/**
 * The parse never finished inside both windows: every source stayed silent.
 *
 * A slow link does this too, so the sentence offers the VPN without claiming to
 * know that a block is the cause.
 */
export const NO_ANSWER_MESSAGE =
  'No source answered in time. A slow connection or a network that blocks these sites can both do this — try a VPN or another connection.';

/**
 * The reasons `shortReason` in `lib/extensions/registry.ts` gives when a request
 * never got a usable answer: it was refused, or it never left the device.
 * Anything else (no mapping, no episodes, an unknown error) means the network
 * reached the host, so the blocking sentence would be a guess.
 */
const BLOCKING_REASONS = new Set(['network blocked', 'blocked']);

/**
 * Pick the sentence for a resolve where NOT ONE extension produced a source.
 *
 * Blocked only when EVERY reason is a refusal or a dead request: one extension
 * that answered "no mapping" is enough to prove the network is not the problem,
 * and then the plain sentence is the honest one.
 */
export function unreachableMessage(reasons: (string | null | undefined)[]): string {
  const list = reasons.filter((r): r is string => typeof r === 'string' && r.trim().length > 0);
  if (list.length && list.every((r) => BLOCKING_REASONS.has(r.trim().toLowerCase()))) {
    return BLOCKED_NETWORK_MESSAGE;
  }
  return 'No extension could resolve this episode';
}

/**
 * One walk down the resolved list, as evidence for the give-up sentence.
 *
 * `total` counts every source the walk gave up on; `network` counts the ones
 * that failed for a network reason — a refusal (`blocked`) or a request that
 * never completed (`offline`). A source that failed for any other reason
 * (expired link, codec, rate limit, no message at all) is real evidence that
 * the network is NOT blocking the site, so it keeps `network` below `total`.
 */
export interface WalkFailureTally {
  total: number;
  network: number;
}

/** A fresh tally: one walk, no failures yet. */
export function emptyWalkTally(): WalkFailureTally {
  return { total: 0, network: 0 };
}

/**
 * EVERY source in the walk was refused or never answered.
 *
 * Only then does the blocking sentence describe the situation. `total > 0`
 * matters: a walk that recorded nothing has no evidence to report.
 */
export function allWalkFailuresWereNetwork(tally: WalkFailureTally): boolean {
  return tally.total > 0 && tally.network === tally.total;
}

/**
 * Keep the first line, clipped.
 *
 * First LINE and not the first N characters: a native message is conventionally
 * `Header: context\n  at frame 1\n  at frame 2`, and the useful part is always
 * the header. Slicing by character count cuts mid-word and throws away the very
 * structure that makes it readable.
 */
function truncate(raw: string): string {
  const firstLine = raw.split('\n')[0].trim() || raw.trim();
  if (firstLine.length <= DETAIL_MAX) return firstLine;
  return `${firstLine.slice(0, DETAIL_MAX - 1).trimEnd()}…`;
}

/**
 * HOW MANY "Change source" TAPS ONE EPISODE GETS.
 *
 * Two, not unlimited. The walk wraps, so before this the button could hop
 * forever through the same handful of dead sources — each hop a resolve plus its
 * 14-second first-frame window — and the card looked the same at the start and
 * the end. After two hops the honest answer is "this will not play here", and
 * the card says so with Try again and an exit instead of one more invitation to
 * repeat itself. Reset by moving to another episode, not by a retry.
 */
export const CHANGE_SOURCE_HOPS = 2;