// One phase, one view (plan section 3).
//
// Every visible fact (spinner, cover, play icon, transport bars, error card,
// offline card) comes from here, so two widgets cannot disagree about what the
// player is doing. Pure functions: state in, value out.
//
// No imports except types, so this module runs under plain `tsx`.

import type { AudioLanguage, SessionSource } from './actions';
import type { SessionPhase, SessionState } from './machine';

export interface SessionView {
  phase: SessionPhase;
  /** A loading ring is shown. */
  spinner: boolean;
  /** The cover image fills the screen (nothing has rendered yet). */
  cover: boolean;
  /** The play icon is shown instead of the pause icon. */
  playIcon: boolean;
  /** Progress bar and transport controls are shown over the picture. */
  transport: boolean;
  /** The error card is shown, with Retry and Change source. */
  errorCard: boolean;
  /** The offline card is shown. */
  offlineCard: boolean;
  /** A recovery walk is running. */
  recovering: boolean;
  /** A visible notice from the last resolve, e.g. "No dub for this episode yet." */
  notice: string | null;
  /** The error card's sentence, or null. */
  errorText: string | null;
  canRetry: boolean;
  canChangeSource: boolean;
}

const SPIN_PHASES: readonly SessionPhase[] = [
  'resolving',
  'opening',
  'buffering',
  'recovering',
  'offline',
];

export function selectView(state: SessionState): SessionView {
  const phase = state.phase;
  const failure =
    phase === 'failed' && state.error != null && state.error.kind !== 'stale' ? state.error : null;
  const spinner = SPIN_PHASES.includes(phase);
  return {
    phase,
    spinner,
    cover: phase === 'idle' && !state.playback.firstFrame,
    playIcon: phase === 'paused',
    transport:
      state.playback.firstFrame &&
      (phase === 'playing' || phase === 'paused' || phase === 'buffering'),
    errorCard: failure != null,
    offlineCard: phase === 'offline',
    recovering: state.recovering,
    notice: state.resolved.notice,
    errorText: failure ? failure.message : null,
    canRetry: failure != null || phase === 'offline',
    canChangeSource: failure != null,
  };
}

/** Where the engine must seek after the next first frame, or null. */
export function selectSeekTarget(state: SessionState): number | null {
  return state.pendingSeek;
}

/** The source row that is loading or playing now. */
export function selectActiveSource(state: SessionState): SessionSource | null {
  return state.resolved.sources[state.resolved.srcIndex] ?? null;
}

/** The language of the stream that is actually loaded. */
export function selectActiveAudio(state: SessionState): AudioLanguage {
  return state.resolved.audio;
}

/** The language the viewer asked for. Differs from active while a switch runs. */
export function selectRequestedAudio(state: SessionState): AudioLanguage {
  return state.intent.audio;
}

export function selectPhase(state: SessionState): SessionPhase {
  return state.phase;
}

export function selectRevision(state: SessionState): number {
  return state.revision;
}

/** True when a result tagged `revision` still belongs to the current request. */
export function selectIsCurrent(state: SessionState, revision: number): boolean {
  return revision === state.revision;
}

export function selectSourceCount(state: SessionState): number {
  return state.resolved.sources.length;
}
