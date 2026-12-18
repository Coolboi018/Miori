// THE STAGE TIMEOUT TABLE — one place that lists every wait in the player and
// what happens when it runs out.
//
// WHY ONE TABLE (gap 2, 18 Dec): the numbers exist and are tested, but they
// live in eight files (health, recovery, failover, resolveWindow, rung,
// silence, resolveCache, pickGate). Nothing brings them together, so a reader
// who asks "how long can the spinner stay up, and then what?" has to grep, and
// a new timer can ship with no next step.
//
// NO BEHAVIOR CHANGE: every limit below is the SAME constant the player already
// uses, imported from its owner — not copied. Two rows are marked as mirrors:
// their number lives in a module that imports expo-network / React, which the
// plain-tsx check battery cannot load. `scripts/check-timeouts.ts` reads those
// two literals at the owner instead, so a changed value fails the check.
//
// A wait not in this table is not allowed. Adding a timer means adding a row,
// with its next step.

import { SEEK_STALL_MS, STALL_MS } from '../health';
import { MAX_FAILOVER_WALL_MS, FIRST_FRAME_TIMEOUT, FRAME_RECOVERY_TIMEOUT } from '../failover';
import {
  DOWNLOADING_PATIENCE_MS,
  OFFLINE_CARD_AFTER_MS,
  RECONNECT_SETTLE_MS,
} from '../recovery';
import { RESOLVE_GRACE_MS, RESOLVE_HANDOFF_MS } from '../resolveWindow';
import { DUB_RETRY_COOLDOWN_MS } from '../resolveCache';
import { QUALITY_HANDOFF_TIMEOUT_MS } from '../rung';
import { NO_AUDIO_GRACE_MS, NO_AUDIO_RECHECK_MS } from '../silence';
import { PICK_DEBOUNCE_MS } from '../pickGate';

export type TimeoutStage =
  | 'provider-probe'
  | 'resolve'
  | 'resolve-handoff'
  | 'first-frame'
  | 'frame-recovery'
  | 'stall'
  | 'stall-downloading'
  | 'seek'
  | 'quality-handoff'
  | 'no-audio'
  | 'no-audio-recheck'
  | 'offline-spinner'
  | 'reconnect'
  | 'failover-budget'
  | 'dub-cooldown'
  | 'pick-debounce'
  | 'subtitle-fetch';

export interface TimeoutRule {
  readonly stage: TimeoutStage;
  readonly label: string;
  /** The deadline in milliseconds. Same value the player uses. */
  readonly limitMs: number;
  /** What the player does when the deadline passes. One sentence. */
  readonly onTimeout: string;
  /** File that defines the number. "mirror" = pinned at its owner by the check. */
  readonly owner: string;
}

/** Mirror of `probeSource` / `probeHls` default in `lib/extensions/fetch.ts`. */
export const PROVIDER_PROBE_MS = 8000;

/** Mirror of the subtitle fetch budget in `hooks/usePlayerSubtitles.ts`. */
export const SUBTITLE_FETCH_MS = 10_000;

export const STAGE_TIMEOUTS: readonly TimeoutRule[] = [
  {
    stage: 'provider-probe',
    label: 'One provider stream probe (HLS / file)',
    limitMs: PROVIDER_PROBE_MS,
    onTimeout: 'Mark the source dead and try the next source.',
    owner: 'mirror of lib/extensions/fetch.ts (probeSource, probeHls)',
  },
  {
    stage: 'resolve',
    label: 'Whole episode resolve',
    limitMs: RESOLVE_GRACE_MS,
    onTimeout: 'Error card with Retry; a late answer inside the handoff window still counts.',
    owner: 'lib/player/resolveWindow.ts',
  },
  {
    stage: 'resolve-handoff',
    label: 'Late resolve answer handoff',
    limitMs: RESOLVE_HANDOFF_MS,
    onTimeout: 'Show the list that is ready; the late answer no longer replaces it.',
    owner: 'lib/player/resolveWindow.ts',
  },
  {
    stage: 'first-frame',
    label: 'First rendered frame after a replace',
    limitMs: FIRST_FRAME_TIMEOUT,
    onTimeout: 'Soft reload once, then next source.',
    owner: 'lib/player/failover.ts',
  },
  {
    stage: 'frame-recovery',
    label: 'Frame after a recovery reload',
    limitMs: FRAME_RECOVERY_TIMEOUT,
    onTimeout: 'Keep the recovery walk going to its next step.',
    owner: 'lib/player/failover.ts',
  },
  {
    stage: 'stall',
    label: 'Frozen playhead mid-playback',
    limitMs: STALL_MS,
    onTimeout: 'Recovery ladder: reload, then next source.',
    owner: 'lib/player/health.ts',
  },
  {
    stage: 'stall-downloading',
    label: 'Frozen playhead while bytes still arrive',
    limitMs: DOWNLOADING_PATIENCE_MS,
    onTimeout: 'Recovery ladder, with longer patience while downloading.',
    owner: 'lib/player/recovery.ts',
  },
  {
    stage: 'seek',
    label: 'Seek that never renders',
    limitMs: SEEK_STALL_MS,
    onTimeout: 'Recovery ladder; a still-fetching seek is not a stall before this.',
    owner: 'lib/player/health.ts',
  },
  {
    stage: 'quality-handoff',
    label: 'Ceiling change on a separate-audio master',
    limitMs: QUALITY_HANDOFF_TIMEOUT_MS,
    onTimeout: 'Settle to the new ceiling and clear the ring.',
    owner: 'lib/player/rung.ts',
  },
  {
    stage: 'no-audio',
    label: 'Picture without sound (first window)',
    limitMs: NO_AUDIO_GRACE_MS,
    onTimeout: 'Re-check after NO_AUDIO_RECHECK_MS, then hop once per URL.',
    owner: 'lib/player/silence.ts',
  },
  {
    stage: 'no-audio-recheck',
    label: 'Picture without sound (second window)',
    limitMs: NO_AUDIO_RECHECK_MS,
    onTimeout: 'Write off this URL and try another source.',
    owner: 'lib/player/silence.ts',
  },
  {
    stage: 'offline-spinner',
    label: 'Offline with an empty buffer',
    limitMs: OFFLINE_CARD_AFTER_MS,
    onTimeout: 'Show the offline card; wait for the network.',
    owner: 'lib/player/recovery.ts',
  },
  {
    stage: 'reconnect',
    label: 'Network back after a drop',
    limitMs: RECONNECT_SETTLE_MS,
    onTimeout: 'Reload only if the player is stuck.',
    owner: 'lib/player/recovery.ts',
  },
  {
    stage: 'failover-budget',
    label: 'Failover budget wall clock',
    limitMs: MAX_FAILOVER_WALL_MS,
    onTimeout: 'Error card; also capped at MAX_FAILOVER_ROUNDS walks.',
    owner: 'lib/player/failover.ts',
  },
  {
    stage: 'dub-cooldown',
    label: 'Repeat tap on an unavailable dub',
    limitMs: DUB_RETRY_COOLDOWN_MS,
    onTimeout: 'Ignore the repeat; the row stays as it is.',
    owner: 'lib/player/resolveCache.ts',
  },
  {
    stage: 'pick-debounce',
    label: 'Repeat of the same pick action',
    limitMs: PICK_DEBOUNCE_MS,
    onTimeout: 'Drop the repeat; the first tap already ran.',
    owner: 'lib/player/pickGate.ts',
  },
  {
    stage: 'subtitle-fetch',
    label: 'One subtitle file fetch',
    limitMs: SUBTITLE_FETCH_MS,
    onTimeout: 'Play without that subtitle track.',
    owner: 'mirror of hooks/usePlayerSubtitles.ts',
  },
];
