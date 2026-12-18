// ONE ERROR TYPE, ONE REACTION (gap 3, 18 Dec).
//
// Today three places classify failure in their own words:
//   - `lib/player/failure.ts` classifies the engine's message (offline, expired,
//     rejected, unsupported, badResponse, unknown) for the error card;
//   - `lib/extensions/registry.ts` returns `NoSourcesError` with per-provider
//     reasons (`network blocked`, `blocked`, `no dub`, `no mapping`, ...);
//   - `lib/net/connectivity.ts` has the offline sentence and `OfflineError`.
//
// Each one is good on its own. Nothing joins them, so the session has no single
// type it can switch on to pick the next step. This module is that join point:
// it turns a failure into `PlayerError` (a small kind + message) and maps each
// kind to one reaction.
//
// NO BEHAVIOR CHANGE YET: the screen still uses its current paths. The session
// state machine (step 5) switches on this type.
//
// Imports only `failure.ts` (which itself has no imports), so this module runs
// under plain `tsx` in the check battery.

import { describeFailure } from '../failure';

/** What sort of failure this is. One reaction per kind. */
export type PlayerErrorKind =
  /** Offline, DNS, timeout. Wait; do not spend failover budget. */
  | 'network'
  /** 403/404, expired link, server refusal. Refresh the link once, then next source. */
  | 'source'
  /** 429 or a rate-limit sentence. Wait with backoff, then retry the same source. */
  | 'ratelimit'
  /** Decode error, no audio, no video, HTML instead of media. Next source. */
  | 'stream'
  /** No dub for this episode, or nothing to play. Language fallback + notice. */
  | 'missing'
  /** Every source failed. Error card, Retry, Change source. */
  | 'fatal'
  /** A result for an old revision. Drop it silently. */
  | 'stale';

/** What the session must do for a kind. Kept as a closed set so a kind without a reaction cannot compile. */
export type ErrorReaction =
  | 'wait'
  | 'refresh-then-next'
  | 'backoff-same'
  | 'next-source'
  | 'version-fallback'
  | 'error-card'
  | 'drop';

export const ERROR_REACTIONS: Record<PlayerErrorKind, ErrorReaction> = {
  network: 'wait',
  source: 'refresh-then-next',
  ratelimit: 'backoff-same',
  stream: 'next-source',
  missing: 'version-fallback',
  fatal: 'error-card',
  stale: 'drop',
};

export interface PlayerError {
  kind: PlayerErrorKind;
  /** Always non-empty. The engine's own words survive when there are any. */
  message: string;
  /** Host only, never a signed URL or a token. */
  host?: string;
  /** The server's Retry-After, in ms, when it gave one (rate limits). */
  retryAfterMs?: number;
  /** The raw classified text this came from, for logs. No URLs. */
  cause?: string;
}

export interface ClassifyOptions {
  host?: string;
  retryAfterMs?: number;
}

/** What the session does for this error. */
export function reactionFor(kind: PlayerErrorKind): ErrorReaction {
  return ERROR_REACTIONS[kind];
}

const RATE_LIMIT = /\b429\b|rate.?limit|too many requests/i;

const EMPTY_STREAM_MESSAGE = 'Playback stopped for a reason the player could not identify.';

/**
 * Classify a player / engine failure message.
 *
 * A blank or absent message is normal (statusChange may carry no error) and
 * still gets a usable sentence, never an empty string.
 */
export function classifyFailure(
  message?: string | null,
  opts: ClassifyOptions = {}
): PlayerError {
  const raw = typeof message === 'string' ? message.trim() : '';
  const report = describeFailure(raw);
  const text = raw || report.detail;
  const base: PlayerError = {
    kind: RATE_LIMIT.test(raw) ? 'ratelimit' : toKind(report.kind),
    message: raw ? `${report.headline} ${text}` : EMPTY_STREAM_MESSAGE,
    ...(opts.host ? { host: opts.host } : {}),
    ...(raw ? { cause: report.detail } : {}),
  };
  if (base.kind === 'ratelimit' && opts.retryAfterMs != null) {
    return { ...base, retryAfterMs: opts.retryAfterMs };
  }
  return base;
}

function toKind(kind: ReturnType<typeof describeFailure>['kind']): PlayerErrorKind {
  switch (kind) {
    case 'offline':
      return 'network';
    case 'expired':
    case 'rejected':
      return 'source';
    case 'unsupported':
    case 'badResponse':
    case 'unknown':
      // A failed engine with no words still means: try the next source.
      return 'stream';
  }
}

/**
 * `'network blocked'` and `'blocked'` are the reasons `lib/extensions/registry.ts`
 * gives when a request never got a usable answer (see `BLOCKING_REASONS` in
 * `failure.ts`). Everything else (`no mapping`, `no episodes`, ...) means the
 * network reached the host.
 */
const BLOCKING_REASONS = new Set(['network blocked', 'blocked']);

/** Classify the offline path itself. */
export function classifyOffline(message?: string | null): PlayerError {
  const text = typeof message === 'string' && message.trim() ? message.trim() : 'You are offline.';
  return { kind: 'network', message: text, cause: 'offline' };
}

/**
 * Classify a resolve that produced nothing, from the shape `NoSourcesError`
 * carries: the message, the per-provider reason list, and `absent`.
 *
 * `absent` means every provider answered "it does not exist" (no dub, no
 * mapping, no episodes) — nothing a retry can fix, so it is `missing`, not
 * `fatal`.
 */
export function classifyResolveFailure(
  message?: string | null,
  failedReasons: readonly string[] = [],
  opts: { absent?: boolean; host?: string; retryAfterMs?: number } = {}
): PlayerError {
  const text = typeof message === 'string' && message.trim() ? message.trim() : 'No source could resolve this episode';
  const reasons = failedReasons.map((r) => r.trim().toLowerCase()).filter(Boolean);
  let kind: PlayerErrorKind = 'fatal';
  if (opts.absent) kind = 'missing';
  else if (reasons.length && reasons.every((r) => BLOCKING_REASONS.has(r))) kind = 'network';
  else if (RATE_LIMIT.test(text)) kind = 'ratelimit';
  return {
    kind,
    message: text,
    ...(opts.host ? { host: opts.host } : {}),
    ...(opts.retryAfterMs != null && kind === 'ratelimit' ? { retryAfterMs: opts.retryAfterMs } : {}),
  };
}

/** A result for an old revision is dropped, not shown. */
export function staleError(): PlayerError {
  return { kind: 'stale', message: 'Result ignored: a newer request replaced this one.' };
}

/** True when `revision` is still the latest one. Old results must be dropped. */
export function isCurrent(revision: number, latest: number): boolean {
  return revision === latest;
}
