// The actions the session machine accepts, and one creator per action.
//
// Every action is a plain object with a `type` and a time `at` (ms). The time
// is passed in by the caller so the reducer stays pure: the same state and the
// same action always give the same next state, and the check script can
// compress seconds into milliseconds.
//
// Actions with a `revision` field are results or facts about one request. The
// reducer drops them when the revision is not the current one (plan section 3).
// Actions without a `revision` are viewer decisions; the reducer bumps the
// revision itself.
//
// No imports except types, so this module runs under plain `tsx`.

import type { PlayerError } from './errors';
import type { TimeoutStage } from './timeouts';

/** The audio language the viewer watches. */
export type AudioLanguage = 'sub' | 'dub';

/** One source row, as the session keeps it. No URLs: state stays small. */
export interface SessionSource {
  id: string;
  extId?: string;
}

/** A provider that failed a resolve, and the reason it gave. */
export interface FailedSourceNote {
  id: string;
  reason: string;
}

/** A raw fact from the playback engine about its own status. */
export type EngineStatus = 'loading' | 'ready' | 'playing' | 'paused';

/** A verdict from the health layer. It takes no action itself. */
export type HealthVerdict = 'ok' | 'stall' | 'seek-stall' | 'stale';

/** Position inputs read at the moment of a switch (see `armPosition`). */
export interface PositionInput {
  /** The live playhead, `player.currentTime`, in seconds. */
  liveTime?: number;
  /** The mirrored or saved position, in seconds. */
  savedTime?: number;
}

export type SessionAction =
  // Open.
  | { type: 'OPEN_EPISODE'; animeId: number; ep: number; audio: AudioLanguage; at: number }
  | { type: 'LOAD_REQUESTED'; at: number }
  | { type: 'LOAD_STARTED'; revision: number; at: number }
  | {
      type: 'RESOLVE_OK';
      revision: number;
      sources: SessionSource[];
      failed?: FailedSourceNote[];
      audio: AudioLanguage;
      startIndex?: number;
      notice?: string | null;
      at: number;
    }
  | { type: 'RESOLVE_FAILED'; revision: number; error: PlayerError; at: number }
  | { type: 'LOAD_ABANDONED'; revision: number; at: number }
  // Viewer.
  | ({ type: 'PICK_SOURCE'; index: number; at: number } & PositionInput)
  | ({ type: 'PICK_QUALITY'; label: string | null; at: number } & PositionInput)
  | ({ type: 'PICK_AUDIO'; audio: AudioLanguage; at: number } & PositionInput)
  | ({ type: 'RETRY'; at: number } & PositionInput)
  | ({ type: 'CHANGE_SOURCE'; at: number } & PositionInput)
  | ({ type: 'REFRESH_SOURCES'; at: number } & PositionInput)
  | { type: 'NEXT_EPISODE'; ep: number; at: number }
  | { type: 'SEEK_BY'; deltaSec: number; at: number }
  // Engine facts.
  | { type: 'ENGINE_STATUS'; revision: number; status: EngineStatus; at: number }
  | { type: 'ENGINE_FRAME'; revision: number; duration?: number; at: number }
  | { type: 'ENGINE_ENDED'; revision: number; at: number }
  | ({ type: 'ENGINE_ERROR'; revision: number; error: PlayerError; at: number } & PositionInput)
  | { type: 'RESUME_APPLIED'; revision: number; at: number }
  // Health and time.
  | { type: 'HEALTH_VERDICT'; revision: number; verdict: HealthVerdict; at: number }
  | { type: 'TIMEOUT'; revision: number; stage: TimeoutStage; at: number }
  | ({ type: 'RECOVERY_DONE'; revision: number; ok: boolean; at: number } & PositionInput)
  | { type: 'STABLE'; revision: number; playedSec: number; sinceStallMs: number; at: number }
  | { type: 'APP_STATE'; state: 'active' | 'background'; at: number }
  | { type: 'NETWORK_STATE'; online: boolean; at: number };

export function openEpisode(input: {
  animeId: number;
  ep: number;
  audio: AudioLanguage;
  at: number;
}): SessionAction {
  return { type: 'OPEN_EPISODE', ...input };
}

export function loadRequested(input: { at: number }): SessionAction {
  return { type: 'LOAD_REQUESTED', ...input };
}

export function loadStarted(input: { revision: number; at: number }): SessionAction {
  return { type: 'LOAD_STARTED', ...input };
}

export function resolveOk(input: {
  revision: number;
  sources: SessionSource[];
  failed?: FailedSourceNote[];
  audio: AudioLanguage;
  startIndex?: number;
  notice?: string | null;
  at: number;
}): SessionAction {
  return { type: 'RESOLVE_OK', ...input };
}

export function resolveFailed(input: {
  revision: number;
  error: PlayerError;
  at: number;
}): SessionAction {
  return { type: 'RESOLVE_FAILED', ...input };
}

export function loadAbandoned(input: { revision: number; at: number }): SessionAction {
  return { type: 'LOAD_ABANDONED', ...input };
}

export function pickSource(input: { index: number } & PositionInput & { at: number }): SessionAction {
  return { type: 'PICK_SOURCE', ...input };
}

export function pickQuality(input: { label: string | null } & PositionInput & { at: number }): SessionAction {
  return { type: 'PICK_QUALITY', ...input };
}

export function pickAudio(input: { audio: AudioLanguage } & PositionInput & { at: number }): SessionAction {
  return { type: 'PICK_AUDIO', ...input };
}

export function retry(input: PositionInput & { at: number }): SessionAction {
  return { type: 'RETRY', ...input };
}

export function changeSource(input: PositionInput & { at: number }): SessionAction {
  return { type: 'CHANGE_SOURCE', ...input };
}

export function refreshSources(input: PositionInput & { at: number }): SessionAction {
  return { type: 'REFRESH_SOURCES', ...input };
}

export function nextEpisode(input: { ep: number; at: number }): SessionAction {
  return { type: 'NEXT_EPISODE', ...input };
}

export function seekBy(input: { deltaSec: number; at: number }): SessionAction {
  return { type: 'SEEK_BY', ...input };
}

export function engineStatus(input: {
  revision: number;
  status: EngineStatus;
  at: number;
}): SessionAction {
  return { type: 'ENGINE_STATUS', ...input };
}

export function engineFrame(input: {
  revision: number;
  duration?: number;
  at: number;
}): SessionAction {
  return { type: 'ENGINE_FRAME', ...input };
}

export function engineEnded(input: { revision: number; at: number }): SessionAction {
  return { type: 'ENGINE_ENDED', ...input };
}

export function engineError(input: {
  revision: number;
  error: PlayerError;
} & PositionInput & { at: number }): SessionAction {
  return { type: 'ENGINE_ERROR', ...input };
}

export function resumeApplied(input: { revision: number; at: number }): SessionAction {
  return { type: 'RESUME_APPLIED', ...input };
}

export function healthVerdict(input: {
  revision: number;
  verdict: HealthVerdict;
  at: number;
}): SessionAction {
  return { type: 'HEALTH_VERDICT', ...input };
}

export function timeout(input: {
  revision: number;
  stage: TimeoutStage;
  at: number;
}): SessionAction {
  return { type: 'TIMEOUT', ...input };
}

export function recoveryDone(input: {
  revision: number;
  ok: boolean;
} & PositionInput & { at: number }): SessionAction {
  return { type: 'RECOVERY_DONE', ...input };
}

export function stable(input: {
  revision: number;
  playedSec: number;
  sinceStallMs: number;
  at: number;
}): SessionAction {
  return { type: 'STABLE', ...input };
}

export function appState(input: { state: 'active' | 'background'; at: number }): SessionAction {
  return { type: 'APP_STATE', ...input };
}

export function networkState(input: { online: boolean; at: number }): SessionAction {
  return { type: 'NETWORK_STATE', ...input };
}
