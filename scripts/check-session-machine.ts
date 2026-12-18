// Drives the pure session machine (step 5a, 18 Dec).
//
//   npx tsx scripts/check-session-machine.ts
//
// The machine in `lib/player/session/` is not wired into the screen yet. This
// script pins the rules before step 5b depends on them, with the scenarios
// named in plan section 11 plus the sub/dub switch that carries the live
// position:
//   1. source 1 fails, source 2 times out, source 3 works
//   2. spam quality 10 times
//   3. network drops during resolve
//   4. episode change during resolve
//   5. sub/dub switch carries the live position (and a failed dub stays on sub)
//   6. a dead single source wraps, then gives up at the round cap

import {
  initialState,
  reduce,
  reduceWithLog,
  type SessionState,
} from '../lib/player/session/machine';
import {
  appState,
  changeSource,
  engineEnded,
  engineError,
  engineFrame,
  engineStatus,
  healthVerdict,
  loadAbandoned,
  loadRequested,
  loadStarted,
  networkState,
  nextEpisode,
  openEpisode,
  pickAudio,
  pickQuality,
  pickSource,
  recoveryDone,
  refreshSources,
  resolveFailed,
  resolveOk,
  resumeApplied,
  retry,
  seekBy,
  stable,
  timeout,
  type SessionAction,
  type SessionSource,
} from '../lib/player/session/actions';
import {
  selectActiveAudio,
  selectActiveSource,
  selectIsCurrent,
  selectRequestedAudio,
  selectSeekTarget,
  selectSourceCount,
  selectView,
} from '../lib/player/session/selectors';
import { classifyFailure, classifyOffline, classifyResolveFailure } from '../lib/player/session/errors';
import { createEventLog } from '../lib/player/session/eventLog';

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

const S: SessionSource[] = [
  { id: 's1', extId: 'alpha' },
  { id: 's2', extId: 'beta' },
  { id: 's3', extId: 'gamma' },
];

/** A state that has opened episode `ep`, resolved S, and rendered a frame. */
function openAndPlay(input: { ep?: number; audio?: 'sub' | 'dub' } = {}): SessionState {
  const ep = input.ep ?? 1;
  const audio = input.audio ?? 'sub';
  let t = 1000;
  const tick = () => (t += 10);
  let s = initialState({ animeId: 1, ep, audio });
  s = reduce(s, openEpisode({ animeId: 1, ep, audio, at: tick() }));
  s = reduce(
    s,
    resolveOk({ revision: s.revision, sources: S, audio, startIndex: 0, at: tick() })
  );
  s = reduce(s, loadStarted({ revision: s.revision, at: tick() }));
  s = reduce(s, engineFrame({ revision: s.revision, duration: 1400, at: tick() }));
  return s;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

// ===========================================================================
// 0. Purity and the stale-revision fence
// ===========================================================================
{
  const base = openAndPlay();
  const before = JSON.stringify(base);
  const frozen = deepFreeze(JSON.parse(JSON.stringify(base)) as SessionState);
  const act = pickQuality({ label: '720p', liveTime: 90, savedTime: 80, at: 9000 });
  const a = reduce(frozen, act);
  const b = reduce(deepFreeze(JSON.parse(before) as SessionState), act);
  check('reduce does not mutate its input', JSON.stringify(base) === before);
  check('same state + same action = same next state', JSON.stringify(a) === JSON.stringify(b));
  const noop = reduce(base, seekBy({ deltaSec: 10, at: 9000 }));
  check('SEEK_BY does not touch the reducer state (playhead lives outside)', noop === base);
  check('selectIsCurrent agrees with the revision fence', selectIsCurrent(base, base.revision) && !selectIsCurrent(base, base.revision - 1));
  const stale = reduce(base, engineFrame({ revision: base.revision - 1, at: 9010 }));
  check('a frame with an old revision returns the same state', stale === base);
  const started = reduce(initialState({ animeId: 1, ep: 1, audio: 'sub' }), openEpisode({ animeId: 1, ep: 1, audio: 'sub', at: 100 }));
  check('open starts at revision 1, resolving', started.revision === 1 && started.phase === 'resolving' && selectView(started).spinner && selectView(started).cover === false);
  const idle = initialState({ animeId: 1, ep: 1, audio: 'sub' });
  check('idle shows the cover and no spinner', selectView(idle).cover && !selectView(idle).spinner && selectSourceCount(idle) === 0);
  // The load fence (step 5b, slice 1): a load request bumps the revision and
  // leaves the phase and the list to the caller.
  const req1 = reduce(started, loadRequested({ at: 150 }));
  const req2 = reduce(req1, loadRequested({ at: 160 }));
  check('LOAD_REQUESTED bumps the revision and keeps the phase', req1.revision === 2 && req1.phase === 'resolving' && req2.revision === 3 && req2.phase === 'resolving');
  check('  ...and drops a result for the earlier revision', reduce(req2, resolveOk({ revision: 2, sources: S, audio: 'sub', at: 170 })) === req2);
}

// ===========================================================================
// 1. Source 1 fails, source 2 times out, source 3 works
// ===========================================================================
console.log('\nScenario 1 — source 1 fails, source 2 times out, source 3 works');
{
  const log = createEventLog();
  let t = 2000;
  const tick = () => (t += 10);
  let s = initialState({ animeId: 1, ep: 1, audio: 'sub' });

  s = reduceWithLog(s, openEpisode({ animeId: 1, ep: 1, audio: 'sub', at: tick() }), log);
  s = reduceWithLog(s, resolveOk({ revision: s.revision, sources: S, audio: 'sub', startIndex: 0, at: tick() }), log);
  check('three sources resolved, source 1 active, opening', s.phase === 'opening' && s.revision === 1 && selectActiveSource(s)?.id === 's1');
  s = reduceWithLog(s, loadStarted({ revision: s.revision, at: tick() }), log);

  // Source 1 fails with a 403.
  s = reduceWithLog(s, engineError({ revision: s.revision, error: classifyFailure('HTTP 403 Forbidden'), at: tick() }), log);
  check('source 1 fails -> hop to source 2, revision 2, recovering', s.phase === 'opening' && s.resolved.srcIndex === 1 && s.revision === 2 && s.recovering === true && s.error === null);
  check('  ...the hop does not spend a failover round', s.budget.rounds === 0 && s.budget.sinceMs > 0);
  s = reduceWithLog(s, loadStarted({ revision: s.revision, at: tick() }), log);

  // Source 2 never renders a frame: first-frame timeout hops.
  s = reduceWithLog(s, timeout({ revision: s.revision, stage: 'first-frame', at: tick() }), log);
  check('source 2 times out -> hop to source 3, revision 3', s.phase === 'opening' && s.resolved.srcIndex === 2 && s.revision === 3 && selectActiveSource(s)?.id === 's3');

  // A late frame from the dead source 2 is dropped.
  const beforeLate = s;
  s = reduceWithLog(s, engineFrame({ revision: 2, at: tick() }), log);
  check('a late frame for an old revision is dropped', s === beforeLate);

  // Source 3 renders.
  s = reduceWithLog(s, loadStarted({ revision: s.revision, at: tick() }), log);
  s = reduceWithLog(s, engineFrame({ revision: s.revision, duration: 1400, at: tick() }), log);
  check('source 3 works -> playing, revision 3, no error', s.phase === 'playing' && s.playback.firstFrame && s.playback.playing && s.error === null && s.revision === 3);
  const view = selectView(s);
  check('  ...view: no spinner, transport up, pause icon (playIcon false)', !view.spinner && view.transport && !view.playIcon && !view.errorCard && !view.offlineCard && !view.cover);
  check('  ...the event log recorded the walk', log.all().some((e) => e.reason === 'ENGINE_ERROR' && e.phase === 'opening->opening' && e.revision === 2));
  check('  ...and the timeout hop', log.all().some((e) => e.reason === 'TIMEOUT' && e.phase === 'opening->opening' && e.revision === 3));
  check('  ...every event has a phase pair and a reason', log.all().every((e) => !!e.phase && e.phase.includes('->') && !!e.detail));
  check('  ...every transition carries from, to and an action type', s.transition != null && s.transition.from === 'opening' && s.transition.to === 'playing' && s.transition.action === 'ENGINE_FRAME' && s.transition.revision === 3);
}

// ===========================================================================
// 2. Spam quality 10 times
// ===========================================================================
console.log('\nScenario 2 — spam quality 10 times');
{
  let q = openAndPlay();
  const rev0 = q.revision;
  const labels = ['720p', '480p', '1080p', '360p', '720p', '480p', '1080p', '360p', '720p', '480p'];
  let t = 5000;
  for (const label of labels) {
    q = reduce(q, pickQuality({ label, liveTime: 120, savedTime: 100, at: (t += 40) }));
  }
  check('10 different picks -> 10 revisions, latest label wins', q.revision === rev0 + 10 && q.resolved.qualityLabel === '480p' && q.intent.qualityPref === '480p');
  check('  ...one open is pending, no error', q.phase === 'opening' && q.error === null && selectView(q).spinner);
  check('  ...the live position is carried as the seek target', selectSeekTarget(q) === 120);
  check('  ...the walk budget was not spent', q.budget.rounds === 0);

  const beforeEarly = q;
  q = reduce(q, engineFrame({ revision: q.revision - 1, at: (t += 40) }));
  check('a frame for an earlier quality pick is dropped', q === beforeEarly);

  q = reduce(q, loadStarted({ revision: q.revision, at: (t += 40) }));
  q = reduce(q, engineFrame({ revision: q.revision, duration: 1400, at: (t += 40) }));
  check('the last pick lands and plays, target still owed', q.phase === 'playing' && selectSeekTarget(q) === 120);

  // Repeating the current pick does nothing.
  const auto = openAndPlay();
  check('picking Auto when Auto is active does nothing', reduce(auto, pickQuality({ label: null, liveTime: 50, at: 6000 })) === auto);
  const picked = reduce(auto, pickQuality({ label: '720p', liveTime: 50, at: 6010 }));
  check('the first 720p pick bumps the revision once', picked.revision === auto.revision + 1);
  check('a repeat 720p pick is dropped', reduce(picked, pickQuality({ label: '720p', liveTime: 50, at: 6020 })) === picked);
  // Picking the active source does nothing.
  check('picking the active source does nothing', reduce(auto, pickSource({ index: 0, liveTime: 50, at: 6030 })) === auto);
  // A different source carries the position.
  const hopped = reduce(auto, pickSource({ index: 2, liveTime: 0, savedTime: 75, at: 6040 }));
  check('picking source 3 carries the saved position', hopped.resolved.srcIndex === 2 && selectSeekTarget(hopped) === 75 && hopped.phase === 'opening');
}

// ===========================================================================
// 3. Network drops during resolve
// ===========================================================================
console.log('\nScenario 3 — network drops during resolve');
{
  let t = 3000;
  const tick = () => (t += 10);
  let n = initialState({ animeId: 1, ep: 1, audio: 'sub' });
  n = reduce(n, openEpisode({ animeId: 1, ep: 1, audio: 'sub', at: tick() }));
  const rev = n.revision;
  n = reduce(n, networkState({ online: false, at: tick() }));
  check('a drop during resolve -> offline, waiting, network error', n.phase === 'offline' && n.offlineWaiting && n.error?.kind === 'network' && n.online === false);
  const offlineView = selectView(n);
  check('  ...view: offline card, spinner, retry allowed', offlineView.offlineCard && offlineView.spinner && offlineView.canRetry && !offlineView.errorCard);
  check('  ...no failover budget was spent', n.budget.rounds === 0 && n.budget.sinceMs === 0);

  const whileOffline = n;
  n = reduce(n, resolveOk({ revision: rev, sources: S, audio: 'sub', at: tick() }));
  check('a resolve answer while offline does not open the stream', n === whileOffline);

  n = reduce(n, networkState({ online: true, at: tick() }));
  check('network back -> resolve starts again on a new revision', n.phase === 'resolving' && n.revision === rev + 1 && !n.offlineWaiting && n.error === null);

  const afterReconnect = n;
  n = reduce(n, resolveOk({ revision: rev, sources: S, audio: 'sub', at: tick() }));
  check('the old revision answer is dropped after reconnect', n === afterReconnect);

  n = reduce(n, resolveOk({ revision: n.revision, sources: S, audio: 'sub', at: tick() }));
  n = reduce(n, loadStarted({ revision: n.revision, at: tick() }));
  n = reduce(n, engineFrame({ revision: n.revision, at: tick() }));
  check('  ...and the new resolve plays', n.phase === 'playing' && n.online === true);

  // A drop during playback is the health layer's to judge, not a budget spend.
  const playing = openAndPlay();
  const dropped = reduce(playing, networkState({ online: false, at: 9500 }));
  check('a drop during playback keeps the phase for health to judge', dropped.phase === 'playing' && dropped.online === false && dropped.budget.rounds === 0 && dropped.budget.sinceMs === 0);

  // Offline spinner deadline turns the wait into the offline card.
  const waiting = reduce(playing, networkState({ online: false, at: 9600 }));
  const card = reduce(waiting, timeout({ revision: waiting.revision, stage: 'offline-spinner', at: 9700 }));
  check('offline-spinner timeout shows the offline card', card.phase === 'offline' && card.offlineWaiting && selectView(card).offlineCard);
}

// ===========================================================================
// 4. Episode change during resolve
// ===========================================================================
console.log('\nScenario 4 — episode change during resolve');
{
  let t = 4000;
  const tick = () => (t += 10);
  let e = initialState({ animeId: 1, ep: 1, audio: 'sub' });
  e = reduce(e, openEpisode({ animeId: 1, ep: 1, audio: 'sub', at: tick() }));
  const ep1Rev = e.revision;
  e = reduce(e, nextEpisode({ ep: 2, at: tick() }));
  check('episode change -> new revision, resolving ep 2, nothing owed', e.phase === 'resolving' && e.intent.ep === 2 && e.revision === ep1Rev + 1 && e.pendingSeek === null && e.budget.rounds === 0 && e.error === null);
  const during = e;
  e = reduce(e, resolveOk({ revision: ep1Rev, sources: S, audio: 'sub', at: tick() }));
  check('the old episode resolve is dropped', e === during);
  e = reduce(e, resolveOk({ revision: e.revision, sources: S, audio: 'sub', at: tick() }));
  e = reduce(e, loadStarted({ revision: e.revision, at: tick() }));
  e = reduce(e, engineFrame({ revision: e.revision, at: tick() }));
  check('episode 2 plays from source 1', e.phase === 'playing' && e.intent.ep === 2 && selectActiveSource(e)?.id === 's1');
  check('repeating the same episode number does nothing', reduce(e, nextEpisode({ ep: 2, at: tick() })) === e);

  // A failure on the old revision cannot move the new episode.
  let f = initialState({ animeId: 1, ep: 1, audio: 'sub' });
  f = reduce(f, openEpisode({ animeId: 1, ep: 1, audio: 'sub', at: tick() }));
  const oldRev = f.revision;
  f = reduce(f, nextEpisode({ ep: 2, at: tick() }));
  const atEp2 = f;
  f = reduce(f, resolveFailed({ revision: oldRev, error: classifyResolveFailure('No extension could resolve this episode', []), at: tick() }));
  check('an old episode failure is dropped', f === atEp2);

  // Leaving the player abandons the load and fences late answers.
  const aband = reduce(f, loadAbandoned({ revision: f.revision, at: tick() }));
  check('LOAD_ABANDONED -> idle, revision bumped, nothing owed', aband.phase === 'idle' && aband.revision === atEp2.revision + 1 && aband.pendingSeek === null && selectView(aband).cover);
  check('a result for the abandoned revision is dropped', reduce(aband, resolveOk({ revision: atEp2.revision, sources: S, audio: 'sub', at: tick() })) === aband);
}

// ===========================================================================
// 5. Sub/dub switch carries the live position
// ===========================================================================
console.log('\nScenario 5 — sub/dub switch carries the live position');
{
  const live = 143.5;
  const saved = 140;
  let d = openAndPlay({ audio: 'sub' });
  const rev0 = d.revision;
  d = reduce(d, pickAudio({ audio: 'dub', liveTime: live, savedTime: saved, at: 7000 }));
  check('sub -> dub pick -> resolving, requested dub, active still sub', d.phase === 'resolving' && d.revision === rev0 + 1 && selectRequestedAudio(d) === 'dub' && selectActiveAudio(d) === 'sub');
  check('  ...the live position is the seek target', selectSeekTarget(d) === live && d.pendingSeek === live);
  check('  ...the switch starts a fresh budget and no error', d.error === null && d.budget.rounds === 0);
  check('  ...the old source list stays in place until the resolve lands', selectSourceCount(d) === 3 && selectActiveSource(d)?.id === 's1');

  d = reduce(d, resolveOk({ revision: d.revision, sources: S, audio: 'dub', startIndex: 0, at: 7100 }));
  check('dub resolve ok -> opening, dub active, position still owed', d.phase === 'opening' && selectActiveAudio(d) === 'dub' && selectSeekTarget(d) === live);

  d = reduce(d, loadStarted({ revision: d.revision, at: 7110 }));
  const d2 = reduce(d, engineFrame({ revision: d.revision, duration: 1400, at: 7120 }));
  check('first dub frame plays and still owes the seek', d2.phase === 'playing' && selectSeekTarget(d2) === live);
  const d3 = reduce(d2, resumeApplied({ revision: d2.revision, at: 7130 }));
  check('after the resume seek lands, no target is owed', selectSeekTarget(d3) === null);

  // Seek back, then switch: the saved mirror is still ahead (140), but the
  // viewer is now at 60. The live playhead wins.
  let back = openAndPlay({ audio: 'sub' });
  back = reduce(back, pickAudio({ audio: 'dub', liveTime: 60, savedTime: saved, at: 7150 }));
  check('seek back then switch -> the live position wins over a saved value ahead of it', selectSeekTarget(back) === 60);

  // A failed replace put the live playhead at 0: the saved position wins.
  let d4 = openAndPlay({ audio: 'sub' });
  d4 = reduce(d4, pickAudio({ audio: 'dub', liveTime: 0, savedTime: saved, at: 7200 }));
  check('a reset live playhead falls back to the saved position', selectSeekTarget(d4) === saved);
  let d4b = openAndPlay({ audio: 'sub' });
  d4b = reduce(d4b, pickAudio({ audio: 'dub', liveTime: Number.NaN, savedTime: saved, at: 7210 }));
  check('an unusable live value falls back to the saved position', selectSeekTarget(d4b) === saved);
  let d4c = openAndPlay({ audio: 'sub' });
  d4c = reduce(d4c, pickAudio({ audio: 'dub', liveTime: 0, savedTime: 0, at: 7220 }));
  check('no usable position arms no seek target', selectSeekTarget(d4c) === null);

  // A target that is already waiting is not overwritten.
  let d5 = openAndPlay({ audio: 'sub' });
  d5 = reduce(d5, recoveryDone({ revision: d5.revision, ok: true, liveTime: 50, savedTime: 50, at: 7300 }));
  d5 = reduce(d5, pickAudio({ audio: 'dub', liveTime: 90, savedTime: 80, at: 7310 }));
  check('a waiting target is not overwritten by a later switch', selectSeekTarget(d5) === 50);

  // Same-language pick does nothing.
  check('picking the active language does nothing', reduce(openAndPlay({ audio: 'sub' }), pickAudio({ audio: 'sub', liveTime: 100, at: 7400 })).phase === 'playing');

  // One switch at a time: picking dub twice is one revision bump.
  const base = openAndPlay({ audio: 'sub' });
  const first = reduce(base, pickAudio({ audio: 'dub', liveTime: 100, savedTime: 90, at: 7500 }));
  check('a repeat dub pick while the switch runs is dropped', reduce(first, pickAudio({ audio: 'dub', liveTime: 101, savedTime: 90, at: 7510 })) === first);

  // A dub that does not exist: NO silent switch. The sub stream plays on.
  let d6 = openAndPlay({ audio: 'sub' });
  d6 = reduce(d6, pickAudio({ audio: 'dub', liveTime: 143.5, savedTime: 140, at: 7600 }));
  const missing = classifyResolveFailure('No dub for this episode yet.', ['no dub', 'no dub'], { absent: true });
  d6 = reduce(d6, resolveFailed({ revision: d6.revision, error: missing, at: 7610 }));
  check('a missing dub keeps the sub stream playing', selectActiveAudio(d6) === 'sub' && selectRequestedAudio(d6) === 'sub' && d6.phase === 'playing' && d6.intent.audio === 'sub');
  check('  ...shows the notice and no error card', selectView(d6).notice === 'No dub for this episode yet.' && !selectView(d6).errorCard && d6.error === null);
  check('  ...clears the seek target (nothing was replaced)', selectSeekTarget(d6) === null);
  check('  ...a frame on the old stream heals nothing because nothing broke', reduce(d6, engineFrame({ revision: d6.revision, at: 7620 })) === d6);

  // A network failure during a dub switch is not a verdict on the dub: the
  // sub stream plays on, the request reverts, and the viewer sees the notice.
  let d7 = openAndPlay({ audio: 'sub' });
  d7 = reduce(d7, pickAudio({ audio: 'dub', liveTime: 143.5, savedTime: 140, at: 7700 }));
  d7 = reduce(d7, resolveFailed({ revision: d7.revision, error: classifyOffline(), at: 7710 }));
  check('a network failure during a switch keeps the sub stream and shows the notice', d7.phase === 'playing' && selectActiveAudio(d7) === 'sub' && selectRequestedAudio(d7) === 'sub' && selectView(d7).notice === 'You are offline.' && !selectView(d7).offlineCard);

  // A fresh open that fails offline has no old stream to keep: offline card.
  let d8 = initialState({ animeId: 1, ep: 1, audio: 'sub' });
  d8 = reduce(d8, openEpisode({ animeId: 1, ep: 1, audio: 'sub', at: 7800 }));
  d8 = reduce(d8, resolveFailed({ revision: d8.revision, error: classifyOffline(), at: 7810 }));
  check('a fresh open that fails offline shows the offline card', d8.phase === 'offline' && d8.offlineWaiting && selectView(d8).offlineCard && selectView(d8).canRetry);
}

// ===========================================================================
// 6. A dead single source wraps, then gives up at the round cap
// ===========================================================================
console.log('\nScenario 6 — a dead single source wraps, then gives up');
{
  let t = 8000;
  const tick = () => (t += 10);
  const only: SessionSource[] = [{ id: 'only' }];
  let w = initialState({ animeId: 1, ep: 1, audio: 'sub' });
  w = reduce(w, openEpisode({ animeId: 1, ep: 1, audio: 'sub', at: tick() }));
  w = reduce(w, resolveOk({ revision: w.revision, sources: only, audio: 'sub', at: tick() }));
  w = reduce(w, engineError({ revision: w.revision, error: classifyFailure('HTTP 403 Forbidden'), at: tick() }));
  check('a dead single source wraps to a re-resolve', w.phase === 'resolving' && w.recovering === true && w.budget.rounds === 1);
  for (let round = 0; round < 3; round++) {
    w = reduce(w, resolveOk({ revision: w.revision, sources: only, audio: 'sub', at: tick() }));
    w = reduce(w, engineError({ revision: w.revision, error: classifyFailure('HTTP 403 Forbidden'), at: tick() }));
  }
  check('after three walks the error card shows with a fatal error', w.phase === 'failed' && w.error?.kind === 'fatal' && w.recovering === false && w.budget.rounds === 3);
  const failedView = selectView(w);
  check('  ...view: error card, Retry and Change source, no spinner', failedView.errorCard && failedView.canRetry && failedView.canChangeSource && !failedView.spinner && failedView.errorText != null);
  check('  ...no fourth walk can start on its own', reduce(w, timeout({ revision: w.revision, stage: 'first-frame', at: tick() })).phase === 'failed');

  // Retry after the error card re-resolves fresh with the budget cleared.
  const retryState = reduce(w, retry({ liveTime: 33, savedTime: 30, at: tick() }));
  check('Retry -> resolving, fresh budget, position carried', retryState.phase === 'resolving' && retryState.budget.rounds === 0 && retryState.budget.sinceMs === 0 && retryState.error === null && selectSeekTarget(retryState) === 33);
}

// ===========================================================================
// 7. Error reactions, health, recovery, stability
// ===========================================================================
console.log('\nError reactions, health, recovery, stability');
{
  // Rate limit: wait on the same source, keep Retry-After, spend no round.
  let rl = openAndPlay();
  rl = reduce(rl, engineError({ revision: rl.revision, error: classifyFailure('429 Too Many Requests', { retryAfterMs: 5000 }), liveTime: 30, at: 9000 }));
  check('a rate limit waits on the same source (recovering), keeps the hint', rl.phase === 'recovering' && rl.recovering && rl.resolved.srcIndex === 0 && rl.error?.retryAfterMs === 5000 && rl.budget.rounds === 0);

  // Network error from the engine: wait, no budget.
  let net = openAndPlay();
  net = reduce(net, engineError({ revision: net.revision, error: classifyFailure('DNS resolution failed for cdn.example'), at: 9100 }));
  check('a network engine error -> offline, no budget spent', net.phase === 'offline' && net.offlineWaiting && net.error?.kind === 'network' && net.budget.rounds === 0 && net.budget.sinceMs === 0);

  // Decode error: next source.
  let dec = openAndPlay();
  dec = reduce(dec, engineError({ revision: dec.revision, error: classifyFailure('Decoder failed: no video'), liveTime: 44, savedTime: 40, at: 9200 }));
  check('a stream error hops to the next source and carries the position', dec.resolved.srcIndex === 1 && dec.phase === 'opening' && dec.recovering && selectSeekTarget(dec) === 44);

  // Health: a stall starts one recovery and no second actor while recovering.
  let h = openAndPlay();
  h = reduce(h, healthVerdict({ revision: h.revision, verdict: 'stall', at: 9300 }));
  check('a stall verdict starts recovery, no error card', h.phase === 'recovering' && h.recovering && h.error === null && h.budget.sinceMs === 9300 && selectView(h).spinner);
  const recoveringNow = h;
  h = reduce(h, healthVerdict({ revision: h.revision, verdict: 'stall', at: 9400 }));
  check('a second stall verdict while recovering adds no actor', h === recoveringNow);
  h = reduce(h, timeout({ revision: h.revision, stage: 'stall', at: 9500 }));
  check('a stall timeout while recovering adds no actor', h === recoveringNow);

  // Recovery reload: ok arms the seek; not ok hops.
  let r = openAndPlay();
  r = reduce(r, healthVerdict({ revision: r.revision, verdict: 'stall', at: 9600 }));
  const ok = reduce(r, recoveryDone({ revision: r.revision, ok: true, liveTime: 60, savedTime: 55, at: 9700 }));
  check('a recovery reload opens again and owes the position', ok.phase === 'opening' && ok.recovering && selectSeekTarget(ok) === 60);
  const notOk = reduce(r, recoveryDone({ revision: r.revision, ok: false, liveTime: 60, savedTime: 55, at: 9710 }));
  check('a failed recovery hops to the next source', notOk.resolved.srcIndex === 1 && notOk.phase === 'opening' && selectSeekTarget(notOk) === 60);

  // A frame heals a standing error but does not forgive the budget.
  let healed = openAndPlay();
  healed = reduce(healed, engineError({ revision: healed.revision, error: classifyFailure('HTTP 404 Not Found'), at: 9800 }));
  healed = reduce(healed, engineFrame({ revision: healed.revision, at: 9810 }));
  check('a late frame clears the error and recovers', healed.error === null && healed.phase === 'playing' && !healed.recovering);
  check('  ...but the budget wall clock stays', healed.budget.sinceMs === 9800);

  // Stability resets the budget only when the stream truly held.
  const notStable = reduce(healed, stable({ revision: healed.revision, playedSec: 2, sinceStallMs: 90_000, at: 9900 }));
  check('a short play does not reset the budget', notStable === healed);
  const tooSoon = reduce(healed, stable({ revision: healed.revision, playedSec: 20, sinceStallMs: 5_000, at: 9910 }));
  check('a recent stall blocks the budget reset', tooSoon === healed);
  const proven = reduce(healed, stable({ revision: healed.revision, playedSec: 20, sinceStallMs: 90_000, at: 9920 }));
  check('a proven-stable stream clears the failover budget', proven.budget.rounds === 0 && proven.budget.sinceMs === 0);
  check('  ...and the heartbeat does not record a transition when nothing changed', reduce(proven, stable({ revision: proven.revision, playedSec: 20, sinceStallMs: 90_000, at: 9930 })) === proven);

  // Pause: a stall verdict while paused is not a stall.
  let p = openAndPlay();
  p = reduce(p, engineStatus({ revision: p.revision, status: 'paused', at: 10_000 }));
  check('paused -> phase paused, play icon shown, transport up', p.phase === 'paused' && selectView(p).playIcon && selectView(p).transport && !selectView(p).spinner);
  check('a stall verdict while paused is ignored', reduce(p, healthVerdict({ revision: p.revision, verdict: 'stall', at: 10_100 })) === p);

  // Buffering status and ended.
  let b = openAndPlay();
  b = reduce(b, engineStatus({ revision: b.revision, status: 'loading', at: 10_200 }));
  check('engine loading -> buffering, spinner up', b.phase === 'buffering' && b.playback.buffering && selectView(b).spinner);
  const ended = reduce(b, engineEnded({ revision: b.revision, at: 10_300 }));
  check('engine ended -> idle, kept frame, no cover', ended.phase === 'idle' && ended.playback.firstFrame && !selectView(ended).cover && !ended.playback.playing);

  // Resolve deadline and failover budget deadline.
  let rt = initialState({ animeId: 1, ep: 1, audio: 'sub' });
  rt = reduce(rt, openEpisode({ animeId: 1, ep: 1, audio: 'sub', at: 11_000 }));
  rt = reduce(rt, timeout({ revision: rt.revision, stage: 'resolve', at: 11_500 }));
  check('a resolve deadline shows the error card with Retry', rt.phase === 'failed' && rt.error?.kind === 'fatal' && selectView(rt).errorCard && selectView(rt).canRetry);
  const fb = reduce(openAndPlay(), timeout({ revision: 4, stage: 'failover-budget', at: 12_000 }));
  check('a stale failover-budget timeout is dropped', fb.phase === 'playing');
  let fb2 = openAndPlay();
  fb2 = reduce(fb2, timeout({ revision: fb2.revision, stage: 'failover-budget', at: 12_000 }));
  check('a failover-budget timeout shows the error card', fb2.phase === 'failed' && fb2.error?.kind === 'fatal' && selectView(fb2).errorCard);

  // Change source and refresh start a fresh resolve and carry the position.
  const cs = reduce(openAndPlay(), changeSource({ liveTime: 200, savedTime: 190, at: 12_100 }));
  check('Change source -> resolving, fresh budget, position carried', cs.phase === 'resolving' && cs.error === null && cs.budget.rounds === 0 && selectSeekTarget(cs) === 200);
  const rs = reduce(openAndPlay(), refreshSources({ liveTime: 201, savedTime: 190, at: 12_200 }));
  check('Refresh sources -> resolving, position carried', rs.phase === 'resolving' && selectSeekTarget(rs) === 201);
  const appBg = reduce(openAndPlay(), appState({ state: 'background', at: 12_300 }));
  check('app background records the fact and nothing else', appBg.appActive === false && appBg.phase === 'playing' && reduce(appBg, appState({ state: 'background', at: 12_400 })) === appBg);
}

// ===========================================================================
// 8. Purity and "not wired yet", read off the source
// ===========================================================================
console.log('\nSource rules');
{
  const files = [
    'lib/player/session/actions.ts',
    'lib/player/session/machine.ts',
    'lib/player/session/selectors.ts',
  ];
  const sources = files.map((f) => readFileSync(f, 'utf8'));
  check(
    'the three modules import no React, no Expo, no native module',
    sources.every((src) => !/from\s+['"](react|react-native|expo|@react-native|@\/)/.test(src))
  );
  check(
    'the machine reads no clock, no storage, no network',
    sources.every((src) => !/\bDate\.now\b|\bAsyncStorage\b|\bfetch\s*\(|\bsetTimeout\b/.test(src))
  );
  check(
    'the machine uses the error reactions and the timeout stages it was given',
    /reactionFor\(/.test(sources[1]) && /action\.stage/.test(sources[1]) && /wrapVerdict\(/.test(sources[1]) && /provesStable\(/.test(sources[1])
  );
  const screenSrc = readFileSync('components/player/fullscreen/PlayerScreen.tsx', 'utf8');
  const sceneSrc = readFileSync('components/player/fullscreen/PlayerScene.tsx', 'utf8');
  check(
    'the screen and scene do not import the machine modules directly',
    !/session\/(machine|actions|selectors)/.test(screenSrc + sceneSrc)
  );
  // Step 5b, slice 1: the transition stage and the load fence live in the hook.
  check(
    'slice 1 is wired: the screen uses usePlayerSession and keeps no load fence refs',
    /usePlayerSession\(/.test(screenSrc) && !/loadGenRef|loadBusyRef/.test(screenSrc)
  );
  const hookSrc = readFileSync('components/player/fullscreen/hooks/usePlayerSession.ts', 'utf8');
  check(
    'the session hook drives the real machine revision and stage flags',
    /from '@\/lib\/player\/session\/machine'/.test(hookSrc) &&
      /loadRequested\(/.test(hookSrc) &&
      /useReducer\(/.test(hookSrc)
  );
}

// ---------------------------------------------------------------------------
console.log(
  failures
    ? `\n${failures} failed\n`
    : '\nall passed — one pure session machine: one phase, one revision, one rule per\nerror kind, and the live position rides every switch.\n'
);
process.exit(failures ? 1 : 0);
