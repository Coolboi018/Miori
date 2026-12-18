// THE SESSION MACHINE — pure. State in, action in, next state out (step 5a).
//
// One phase at a time, one revision per request, one rule per error kind, one
// timeout table. It joins:
//   - `actions.ts`       what can happen (viewer picks, engine facts, time)
//   - `errors.ts`        what an error kind means and its one reaction
//   - `timeouts.ts`      what a stage deadline does
//   - `failover.ts`      the walk budget and the stability rule
//   - `eventLog.ts`      where each phase change is recorded
//
// NOT WIRED YET (step 5a): the screen does not import this module. Step 5b
// wires it through `usePlayerSession` and deletes the mirrored refs. Until
// then there is no behavior change in the app.
//
// RULES:
//   - Pure. Same state + same action = same next state. No clock read, no
//     storage, no network, no player. Time comes in through `action.at`.
//   - A result or fact with an old `revision` is dropped at the top.
//   - Picking what is already active does nothing (returns the same state).
//   - The playhead is NOT in the reducer. It lives in the playhead store
//     (section 3); `SEEK_BY` does nothing here.
//   - No silent sub/dub switch. `resolved.audio` changes only on `RESOLVE_OK`;
//     a failed switch keeps the old stream and shows a notice.
//   - Recovery gets fewer actors. A stall while already recovering is ignored.
//
// Imports only pure modules, so this runs under plain `tsx`.

import { classifyOffline, reactionFor, type PlayerError } from './errors';
import {
  freshBudget,
  noteFailure,
  provesStable,
  spendRound,
  wrapVerdict,
  type FailBudget,
} from '../failover';
import type {
  AudioLanguage,
  FailedSourceNote,
  SessionAction,
  SessionSource,
} from './actions';
import type { EventLog } from './eventLog';

/** The phase diagram from plan section 3. */
export type SessionPhase =
  | 'idle'
  | 'resolving'
  | 'opening'
  | 'buffering'
  | 'playing'
  | 'paused'
  | 'recovering'
  | 'failed'
  | 'offline';

export interface SessionIntent {
  animeId: number;
  ep: number;
  /** The language the viewer asked for. */
  audio: AudioLanguage;
  /** The quality label the viewer asked for, or null for Auto. */
  qualityPref: string | null;
}

export interface ResolvedList {
  sources: SessionSource[];
  failed: FailedSourceNote[];
  srcIndex: number;
  /** The language actually loaded. It changes only on a successful resolve. */
  audio: AudioLanguage;
  qualityLabel: string | null;
  /** Visible notice from the last resolve or switch, or null. */
  notice: string | null;
}

export interface PlaybackFacts {
  firstFrame: boolean;
  buffering: boolean;
  playing: boolean;
  duration: number;
}

/** One phase change, kept for the event log. */
export interface PhaseTransition {
  from: SessionPhase;
  to: SessionPhase;
  /** The action type that caused it. */
  action: SessionAction['type'];
  reason: string;
  revision: number;
  /** Time spent in `from`, ms. 0 for the first transition. */
  ms: number;
}

export interface SessionState {
  phase: SessionPhase;
  /** Time the current phase began, ms. 0 before the first transition. */
  phaseSince: number;
  /** Bumped by every decision that starts a new request. */
  revision: number;
  intent: SessionIntent;
  resolved: ResolvedList;
  playback: PlaybackFacts;
  budget: FailBudget;
  error: PlayerError | null;
  /** Position to seek to after the next first frame. null = nothing owed. */
  pendingSeek: number | null;
  recovering: boolean;
  offlineWaiting: boolean;
  online: boolean;
  appActive: boolean;
  /** The last phase change, or null before the first one. */
  transition: PhaseTransition | null;
}

export function initialState(input: {
  animeId: number;
  ep: number;
  audio: AudioLanguage;
}): SessionState {
  return {
    phase: 'idle',
    phaseSince: 0,
    revision: 0,
    intent: {
      animeId: input.animeId,
      ep: input.ep,
      audio: input.audio,
      qualityPref: null,
    },
    resolved: {
      sources: [],
      failed: [],
      srcIndex: 0,
      audio: input.audio,
      qualityLabel: null,
      notice: null,
    },
    playback: { firstFrame: false, buffering: false, playing: false, duration: 0 },
    budget: freshBudget(),
    error: null,
    pendingSeek: null,
    recovering: false,
    offlineWaiting: false,
    online: true,
    appActive: true,
    transition: null,
  };
}

function exhaustive(value: never): never {
  throw new Error(`session machine: unknown value ${JSON.stringify(value)}`);
}

function noAnswerError(): PlayerError {
  return { kind: 'fatal', message: 'No source answered in time.' };
}

function allTriedError(): PlayerError {
  return { kind: 'fatal', message: 'Playback failed. Every source was tried.' };
}

/**
 * Arm the seek target a switch must come back to.
 *
 * A target that is already waiting wins (a reconnect position belongs to the
 * connection that dropped). Otherwise the LIVE playhead wins when it is valid:
 * the viewer may have seeked back since the position was last saved, and the
 * saved value is then ahead of where they are. The saved value is a fallback
 * only — for a failed replace that reset `player.currentTime` to 0, or for a
 * live value that is not a usable number.
 */
function usablePosition(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function armPosition(prev: number | null, live?: number, saved?: number): number | null {
  if (prev != null) return prev;
  return usablePosition(live) ?? usablePosition(saved);
}

function move(
  state: SessionState,
  action: SessionAction,
  at: number,
  reason: string,
  patch: Partial<SessionState>
): SessionState {
  const phase = patch.phase ?? state.phase;
  const revision = patch.revision ?? state.revision;
  const ms = state.phaseSince > 0 ? Math.max(0, at - state.phaseSince) : 0;
  return {
    ...state,
    ...patch,
    phase,
    phaseSince: phase !== state.phase ? at : state.phaseSince,
    transition: {
      from: state.phase,
      to: phase,
      action: action.type,
      reason,
      revision,
      ms,
    },
  };
}

/**
 * The failover walk: try the next source, or wrap (re-resolve), or give up.
 *
 * A hop keeps the walk budget and bumps the revision. A wrap spends one round
 * and re-resolves with the budget kept. Giving up shows the error card. The
 * position to restore rides along in every case.
 */
function hopOrWrap(
  state: SessionState,
  action: SessionAction,
  at: number,
  live?: number,
  saved?: number
): SessionState {
  const nextIndex = state.resolved.srcIndex + 1;
  const pendingSeek = armPosition(state.pendingSeek, live, saved);
  let budget = noteFailure(state.budget, at);

  if (nextIndex < state.resolved.sources.length) {
    return move(state, action, at, `hop to source ${nextIndex + 1}`, {
      revision: state.revision + 1,
      resolved: { ...state.resolved, srcIndex: nextIndex },
      budget,
      pendingSeek,
      phase: 'opening',
      recovering: true,
      offlineWaiting: false,
      error: null,
      playback: { ...state.playback, firstFrame: false, buffering: true, playing: false },
    });
  }

  const verdict = wrapVerdict(budget.rounds, budget.sinceMs, at);
  if (verdict === 'reload') {
    budget = spendRound(budget);
    return move(state, action, at, 'walk wrapped: re-resolve', {
      revision: state.revision + 1,
      resolved: { ...state.resolved, srcIndex: 0 },
      budget,
      pendingSeek,
      phase: 'resolving',
      recovering: true,
      offlineWaiting: false,
      error: null,
      playback: { ...state.playback, firstFrame: false, buffering: false, playing: false },
    });
  }

  const trigger = state.error && state.error.kind !== 'stale' ? state.error : null;
  return move(state, action, at, 'failover budget spent', {
    budget,
    pendingSeek,
    phase: 'failed',
    recovering: false,
    offlineWaiting: false,
    error: trigger ? { ...trigger, kind: 'fatal' } : allTriedError(),
    playback: { ...state.playback, buffering: false, playing: false },
  });
}

export function reduce(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    // -----------------------------------------------------------------------
    // Open
    // -----------------------------------------------------------------------
    case 'OPEN_EPISODE': {
      const sameAnime = action.animeId === state.intent.animeId;
      return move(state, action, action.at, `open episode ${action.ep}`, {
        revision: state.revision + 1,
        intent: {
          animeId: action.animeId,
          ep: action.ep,
          audio: action.audio,
          qualityPref: sameAnime ? state.intent.qualityPref : null,
        },
        resolved: {
          sources: [],
          failed: [],
          srcIndex: 0,
          audio: action.audio,
          qualityLabel: null,
          notice: null,
        },
        budget: freshBudget(),
        error: null,
        pendingSeek: null,
        phase: 'resolving',
        recovering: false,
        offlineWaiting: false,
        playback: { firstFrame: false, buffering: false, playing: false, duration: 0 },
      });
    }

    case 'LOAD_REQUESTED': {
      // A load of the current intent is starting. It bumps the request number
      // so every result of the previous one is dropped. Phase and list stay
      // with the caller until the slice that owns them moves in.
      return move(state, action, action.at, 'load requested', {
        revision: state.revision + 1,
      });
    }

    case 'LOAD_STARTED': {
      if (action.revision !== state.revision) return state;
      if (state.phase === 'opening') return state;
      return move(state, action, action.at, 'load started', {
        phase: 'opening',
        recovering: false,
        offlineWaiting: false,
        error: null,
        playback: { ...state.playback, firstFrame: false, buffering: true, playing: false },
      });
    }

    case 'RESOLVE_OK': {
      if (action.revision !== state.revision) return state;
      if (state.offlineWaiting) return state;
      const count = action.sources.length;
      if (count === 0) return state;
      const want = action.startIndex ?? 0;
      const srcIndex = want >= 0 && want < count ? want : 0;
      // A waiting seek target is kept: the switch still owes it after the
      // new stream's first frame.
      return move(state, action, action.at, `resolved ${count} source(s)`, {
        phase: 'opening',
        recovering: false,
        error: null,
        resolved: {
          sources: action.sources.slice(),
          failed: (action.failed ?? []).slice(),
          srcIndex,
          audio: action.audio,
          qualityLabel: state.intent.qualityPref,
          notice: action.notice ?? null,
        },
        playback: { ...state.playback, firstFrame: false, buffering: true, playing: false },
      });
    }

    case 'RESOLVE_FAILED': {
      if (action.revision !== state.revision) return state;
      if (action.error.kind === 'stale') return state;

      // A switch the viewer asked for (sub -> dub) failed. Never switch
      // silently: keep the old stream, revert the request, show the notice.
      const switchingAudio = state.intent.audio !== state.resolved.audio;
      const canKeepOldStream =
        switchingAudio && state.playback.firstFrame && state.resolved.sources.length > 0;
      if (canKeepOldStream) {
        return move(state, action, action.at, `audio switch failed: ${action.error.kind}`, {
          phase: state.playback.playing ? 'playing' : 'paused',
          intent: { ...state.intent, audio: state.resolved.audio },
          resolved: { ...state.resolved, notice: action.error.message },
          error: null,
          // Nothing was replaced, so no seek is owed; the old stream plays on.
          pendingSeek: null,
          recovering: false,
          offlineWaiting: false,
        });
      }

      if (action.error.kind === 'network') {
        return move(state, action, action.at, 'resolve failed: network', {
          phase: 'offline',
          offlineWaiting: true,
          recovering: false,
          error: action.error,
        });
      }
      return move(state, action, action.at, `resolve failed: ${action.error.kind}`, {
        phase: 'failed',
        recovering: false,
        offlineWaiting: false,
        error: action.error,
      });
    }

    case 'LOAD_ABANDONED': {
      if (action.revision !== state.revision) return state;
      return move(state, action, action.at, 'load abandoned', {
        revision: state.revision + 1,
        phase: 'idle',
        error: null,
        pendingSeek: null,
        recovering: false,
        offlineWaiting: false,
        playback: { ...state.playback, firstFrame: false, buffering: false, playing: false },
      });
    }

    // -----------------------------------------------------------------------
    // Viewer
    // -----------------------------------------------------------------------
    case 'PICK_SOURCE': {
      const count = state.resolved.sources.length;
      if (action.index < 0 || action.index >= count) return state;
      if (action.index === state.resolved.srcIndex) return state;
      const pendingSeek = armPosition(state.pendingSeek, action.liveTime, action.savedTime);
      return move(state, action, action.at, `pick source ${action.index + 1}`, {
        revision: state.revision + 1,
        resolved: { ...state.resolved, srcIndex: action.index, notice: null },
        budget: freshBudget(),
        error: null,
        pendingSeek,
        phase: 'opening',
        recovering: false,
        offlineWaiting: false,
        playback: { ...state.playback, firstFrame: false, buffering: true, playing: false },
      });
    }

    case 'PICK_QUALITY': {
      if (state.resolved.sources.length === 0) return state;
      if (action.label === state.resolved.qualityLabel) return state;
      const pendingSeek = armPosition(state.pendingSeek, action.liveTime, action.savedTime);
      return move(
        state,
        action,
        action.at,
        action.label ? `pick quality ${action.label}` : 'pick quality Auto',
        {
          revision: state.revision + 1,
          intent: { ...state.intent, qualityPref: action.label },
          resolved: { ...state.resolved, qualityLabel: action.label, notice: null },
          budget: freshBudget(),
          error: null,
          pendingSeek,
          phase: 'opening',
          recovering: false,
          offlineWaiting: false,
          playback: { ...state.playback, firstFrame: false, buffering: true, playing: false },
        }
      );
    }

    case 'PICK_AUDIO': {
      if (action.audio === state.intent.audio) return state;
      const pendingSeek = armPosition(state.pendingSeek, action.liveTime, action.savedTime);
      // The old stream stays listed and playing until a resolve lands.
      return move(state, action, action.at, `pick audio ${action.audio}`, {
        revision: state.revision + 1,
        intent: { ...state.intent, audio: action.audio },
        resolved: { ...state.resolved, notice: null },
        budget: freshBudget(),
        error: null,
        pendingSeek,
        phase: 'resolving',
        recovering: false,
        offlineWaiting: false,
      });
    }

    case 'RETRY': {
      if (state.phase !== 'failed' && state.phase !== 'offline') return state;
      const pendingSeek = armPosition(state.pendingSeek, action.liveTime, action.savedTime);
      return move(state, action, action.at, 'retry', {
        revision: state.revision + 1,
        resolved: {
          ...state.resolved,
          sources: [],
          failed: [],
          srcIndex: 0,
          qualityLabel: state.intent.qualityPref,
          notice: null,
        },
        budget: freshBudget(),
        error: null,
        pendingSeek,
        phase: 'resolving',
        recovering: false,
        offlineWaiting: false,
        playback: { ...state.playback, firstFrame: false, buffering: false, playing: false },
      });
    }

    case 'CHANGE_SOURCE': {
      if (state.phase === 'idle') return state;
      const pendingSeek = armPosition(state.pendingSeek, action.liveTime, action.savedTime);
      return move(state, action, action.at, 'change source', {
        revision: state.revision + 1,
        resolved: {
          ...state.resolved,
          sources: [],
          failed: [],
          srcIndex: 0,
          qualityLabel: state.intent.qualityPref,
          notice: null,
        },
        budget: freshBudget(),
        error: null,
        pendingSeek,
        phase: 'resolving',
        recovering: false,
        offlineWaiting: false,
        playback: { ...state.playback, firstFrame: false, buffering: false, playing: false },
      });
    }

    case 'REFRESH_SOURCES': {
      if (state.phase === 'idle') return state;
      const pendingSeek = armPosition(state.pendingSeek, action.liveTime, action.savedTime);
      return move(state, action, action.at, 'refresh sources', {
        revision: state.revision + 1,
        resolved: { ...state.resolved, sources: [], failed: [], srcIndex: 0, notice: null },
        budget: freshBudget(),
        error: null,
        pendingSeek,
        phase: 'resolving',
        recovering: false,
        offlineWaiting: false,
        playback: { ...state.playback, firstFrame: false, buffering: false, playing: false },
      });
    }

    case 'NEXT_EPISODE': {
      if (action.ep === state.intent.ep) return state;
      return move(state, action, action.at, `next episode ${action.ep}`, {
        revision: state.revision + 1,
        intent: { ...state.intent, ep: action.ep },
        resolved: {
          sources: [],
          failed: [],
          srcIndex: 0,
          audio: state.intent.audio,
          qualityLabel: state.intent.qualityPref,
          notice: null,
        },
        budget: freshBudget(),
        error: null,
        // A new episode reads its own stored resume position; nothing is owed
        // from the old one.
        pendingSeek: null,
        phase: 'resolving',
        recovering: false,
        offlineWaiting: false,
        playback: { firstFrame: false, buffering: false, playing: false, duration: 0 },
      });
    }

    // The playhead lives in the playhead store, outside the reducer.
    case 'SEEK_BY':
      return state;

    // -----------------------------------------------------------------------
    // Engine facts
    // -----------------------------------------------------------------------
    case 'ENGINE_STATUS': {
      if (action.revision !== state.revision) return state;
      switch (action.status) {
        case 'loading': {
          if (
            state.phase === 'failed' ||
            state.phase === 'offline' ||
            state.phase === 'resolving' ||
            state.phase === 'idle'
          ) {
            return state;
          }
          if (state.phase === 'buffering' && state.playback.buffering) return state;
          return move(state, action, action.at, 'engine loading', {
            phase: 'buffering',
            playback: { ...state.playback, buffering: true, playing: false },
          });
        }
        case 'ready':
          return state;
        case 'playing': {
          if (state.phase === 'playing' && state.playback.playing) return state;
          return move(state, action, action.at, 'engine playing', {
            phase: 'playing',
            playback: { ...state.playback, playing: true, buffering: false, firstFrame: true },
          });
        }
        case 'paused': {
          if (!state.playback.playing && state.phase !== 'playing') return state;
          return move(state, action, action.at, 'engine paused', {
            phase: state.playback.firstFrame ? 'paused' : state.phase,
            playback: { ...state.playback, playing: false },
          });
        }
        default:
          return exhaustive(action.status);
      }
    }

    case 'ENGINE_FRAME': {
      if (action.revision !== state.revision) return state;
      // Repeated frames in a healthy stream change nothing.
      if (
        (state.phase === 'playing' || state.phase === 'paused') &&
        state.playback.firstFrame &&
        state.error == null &&
        !state.recovering &&
        !state.offlineWaiting
      ) {
        return state;
      }
      const paused = state.phase === 'paused';
      // A frame heals a standing error: if the frame was late, the card was
      // a lie (see `healOnFrame` in failure rules). It does not forgive budget;
      // STABLE does that.
      return move(state, action, action.at, paused ? 'frame while paused' : 'first frame', {
        phase: paused ? 'paused' : 'playing',
        recovering: false,
        offlineWaiting: false,
        error: null,
        playback: {
          firstFrame: true,
          buffering: false,
          playing: !paused,
          duration:
            action.duration != null && action.duration > 0
              ? action.duration
              : state.playback.duration,
        },
      });
    }

    case 'ENGINE_ENDED': {
      if (action.revision !== state.revision) return state;
      if (state.phase === 'idle') return state;
      return move(state, action, action.at, 'playback ended', {
        phase: 'idle',
        recovering: false,
        error: null,
        playback: { ...state.playback, buffering: false, playing: false },
      });
    }

    case 'ENGINE_ERROR': {
      if (action.revision !== state.revision) return state;
      if (action.error.kind === 'stale') return state;
      const reaction = reactionFor(action.error.kind);
      switch (reaction) {
        case 'wait':
          // Network: wait. Do not spend failover budget.
          return move(state, action, action.at, 'engine error: network', {
            phase: 'offline',
            offlineWaiting: true,
            recovering: false,
            error: action.error,
            playback: { ...state.playback, buffering: false, playing: false },
          });
        case 'backoff-same':
          // Rate limit: wait on the same source; no round is spent.
          return move(state, action, action.at, 'engine error: rate limit', {
            phase: 'recovering',
            recovering: true,
            offlineWaiting: false,
            error: action.error,
            budget: noteFailure(state.budget, action.at),
            playback: { ...state.playback, buffering: false, playing: false },
          });
        case 'next-source':
        case 'refresh-then-next':
          return hopOrWrap(
            { ...state, error: action.error },
            action,
            action.at,
            action.liveTime,
            action.savedTime
          );
        case 'version-fallback':
        case 'error-card':
          return move(state, action, action.at, `engine error: ${action.error.kind}`, {
            phase: 'failed',
            recovering: false,
            offlineWaiting: false,
            error: action.error,
            playback: { ...state.playback, buffering: false, playing: false },
          });
        case 'drop':
          return state;
        default:
          return exhaustive(reaction);
      }
    }

    case 'RESUME_APPLIED': {
      if (action.revision !== state.revision) return state;
      if (state.pendingSeek == null) return state;
      return move(state, action, action.at, 'resume seek applied', { pendingSeek: null });
    }

    // -----------------------------------------------------------------------
    // Health and time
    // -----------------------------------------------------------------------
    case 'HEALTH_VERDICT': {
      if (action.revision !== state.revision) return state;
      if (action.verdict === 'ok' || action.verdict === 'stale') return state;
      if (
        state.phase === 'paused' ||
        state.phase === 'failed' ||
        state.phase === 'offline' ||
        state.phase === 'idle'
      ) {
        return state;
      }
      // One recovery walk at a time. A stall while already recovering adds no
      // actor (design rule 6).
      if (state.recovering) return state;
      return move(state, action, action.at, `health: ${action.verdict}`, {
        phase: 'recovering',
        recovering: true,
        offlineWaiting: false,
        budget: noteFailure(state.budget, action.at),
        playback: { ...state.playback, buffering: false, playing: false },
      });
    }

    case 'TIMEOUT': {
      if (action.revision !== state.revision) return state;
      switch (action.stage) {
        case 'resolve': {
          if (state.phase !== 'resolving') return state;
          return move(state, action, action.at, 'resolve deadline', {
            phase: 'failed',
            recovering: false,
            offlineWaiting: false,
            error: noAnswerError(),
          });
        }
        case 'failover-budget':
          return move(state, action, action.at, 'failover budget deadline', {
            phase: 'failed',
            recovering: false,
            offlineWaiting: false,
            error: allTriedError(),
            playback: { ...state.playback, buffering: false, playing: false },
          });
        case 'offline-spinner':
          return move(state, action, action.at, 'offline card', {
            phase: 'offline',
            offlineWaiting: true,
            recovering: false,
            error: state.error ?? classifyOffline(),
            playback: { ...state.playback, buffering: false, playing: false },
          });
        case 'first-frame':
        case 'frame-recovery':
          // The controller may issue its one soft reload for this revision
          // first; a second deadline is a failed attempt and hops.
          return hopOrWrap(state, action, action.at);
        case 'stall':
        case 'stall-downloading':
        case 'seek': {
          if (state.recovering) return state;
          return move(state, action, action.at, `stage timeout: ${action.stage}`, {
            phase: 'recovering',
            recovering: true,
            offlineWaiting: false,
            budget: noteFailure(state.budget, action.at),
            playback: { ...state.playback, buffering: false, playing: false },
          });
        }
        // These timers are owned by the layer that runs them. They are not a
        // session phase change.
        case 'provider-probe':
        case 'resolve-handoff':
        case 'quality-handoff':
        case 'no-audio':
        case 'no-audio-recheck':
        case 'reconnect':
        case 'dub-cooldown':
        case 'pick-debounce':
        case 'subtitle-fetch':
          return state;
        default:
          return exhaustive(action.stage);
      }
    }

    case 'RECOVERY_DONE': {
      if (action.revision !== state.revision) return state;
      if (!action.ok) {
        return hopOrWrap(state, action, action.at, action.liveTime, action.savedTime);
      }
      const pendingSeek = armPosition(state.pendingSeek, action.liveTime, action.savedTime);
      return move(state, action, action.at, 'recovery reload', {
        phase: 'opening',
        recovering: true,
        offlineWaiting: false,
        error: null,
        pendingSeek,
        playback: { ...state.playback, firstFrame: false, buffering: true, playing: false },
      });
    }

    case 'STABLE': {
      if (action.revision !== state.revision) return state;
      if (!provesStable(action.playedSec, action.sinceStallMs)) return state;
      if (state.budget.rounds === 0 && state.budget.sinceMs === 0 && !state.recovering) return state;
      return move(state, action, action.at, 'stream proven stable', {
        budget: freshBudget(),
        recovering: false,
      });
    }

    case 'APP_STATE': {
      const active = action.state === 'active';
      if (state.appActive === active) return state;
      return move(state, action, action.at, active ? 'app foreground' : 'app background', {
        appActive: active,
      });
    }

    case 'NETWORK_STATE': {
      if (action.online) {
        if (state.online && state.phase !== 'offline') return state;
        if (state.phase === 'offline') {
          // Start the request again on a new revision. A waiting seek target
          // is kept.
          return move(state, action, action.at, 'network back', {
            online: true,
            offlineWaiting: false,
            error: null,
            recovering: false,
            revision: state.revision + 1,
            phase: 'resolving',
            playback: { ...state.playback, firstFrame: false, buffering: false, playing: false },
          });
        }
        return move(state, action, action.at, 'network back', { online: true });
      }

      const inLoad =
        state.phase === 'resolving' ||
        state.phase === 'opening' ||
        state.phase === 'buffering' ||
        state.phase === 'recovering';
      if (inLoad) {
        // A drop during a load waits for the network; no budget is spent.
        return move(state, action, action.at, 'network lost during load', {
          online: false,
          phase: 'offline',
          offlineWaiting: true,
          recovering: false,
          error: classifyOffline(),
          playback: { ...state.playback, buffering: false, playing: false },
        });
      }
      if (!state.online) return state;
      // A drop during playback is the health layer's to judge.
      return move(state, action, action.at, 'network lost', { online: false });
    }

    default:
      return exhaustive(action);
  }
}

/**
 * `reduce`, plus one event-log row for every phase change.
 *
 * The log is passed in, so the reducer itself stays pure. Step 5b calls this
 * from `usePlayerSession` with the shared `playerEventLog`.
 */
export function reduceWithLog(
  state: SessionState,
  action: SessionAction,
  log: EventLog
): SessionState {
  const next = reduce(state, action);
  if (next !== state && next.transition != null && next.transition !== state.transition) {
    const t = next.transition;
    log.push({
      at: action.at,
      reason: t.action,
      phase: `${t.from}->${t.to}`,
      revision: t.revision,
      detail: `${t.reason} (${t.ms} ms)`,
    });
  }
  return next;
}
