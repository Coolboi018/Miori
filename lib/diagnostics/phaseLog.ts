// Phases, and the UI-thread wedge detector.
//
// THE SYMPTOM THIS IS FOR, described exactly: something in the player wedges
// the app for a few seconds — if audio is playing it keeps playing, if it is not
// the screen is simply stuck — and then the app closes by itself. That is not a
// JavaScript error, so `crashLog`'s handlers cannot see it, and it is not a
// native crash either, because a crash kills the process instantly instead of
// freezing it for seconds first.
//
// WHAT IT ACTUALLY IS, and the audio is the clue that proves it. `expo-video`
// runs `prepare()` on the Android MAIN queue — the UI thread — and with the
// cache enabled `prepare()` builds the cache data source, which takes the
// cache index's `@Synchronized` lock (`lib/player/failover.ts` records the
// same chain). So a second `replaceAsync` while the first prepare is still
// holding that lock blocks the UI thread, Android raises no JavaScript error,
// and after ~5s of unhandled input the ACTIVITY MANAGER kills the app for an
// ANR. The decoder is a different thread entirely, which is why audio keeps
// playing through all of it — the video pipeline is fine and the thing that is
// dead is the thread that draws.
//
// SO IT IS CATCHABLE, and this module is how:
//
//   'freeze'  The JS thread is NOT the blocked one, so a JavaScript timer still
//             ticks while the UI is wedged. A `requestAnimationFrame` does not,
//             because it is driven by the UI thread's choreographer — so the
//             gap between two frames, measured while a phase is open, is a
//             direct reading of the UI thread. That is the detector below: one
//             interval, only while a risky call is in flight, checking that
//             frames are still being produced. When it sees the gap it records
//             the freeze WHILE THE APP IS STILL FROZEN, with the phase that
//             caused it.
//
//   phases    The other half, for the case where the JS thread itself is what
//             blocks — then no timer runs and nothing can be recorded. A phase
//             is written BEFORE the risky call and cleared after it, so the
//             next launch reads an unfinished phase and records "this call
//             never returned" with the route and the timestamp. One disk write
//             before and one after, no polling, no timers, and nothing at all
//             while no phase is open.
//
// WHAT A PHASE MUST NOT BE. Not every function call — a breadcrumb on every
// statement is a write per statement and a log nobody can read. A phase is the
// handful of native calls that can block: a `replaceAsync`, a cache size
// change, a media switch. Those are the lines `lib/player/failover.ts` already
// documents as running on the main queue.
//
// NOTHING HERE THROWS, and nothing here awaits the caller. This runs beside
// the thing that is about to wedge the app.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';

import { recordCrash } from './crashLog';

const PHASE_KEY = 'miori:phase';

/**
 * How long between frames is a wedge.
 *
 * Android's ANR window is 5s, and the app was reported as closing "after a few
 * seconds" — so the interesting reading is before the kill, not after it.
 * 1200ms is short enough to record a 5s freeze while it is happening and long
 * enough that a slow first frame, a tab-switch jank or a garbage collection
 * pause is not reported as one.
 */
const FRAME_GAP_MS = 1200;

/** How often the detector samples while a phase is open. */
const SAMPLE_MS = 400;

interface PhaseRecord {
  name: string;
  detail: string | null;
  route: string | null;
  /** When the phase opened. */
  startedAt: number;
  /** The last frame seen while it was open, so a kill mid-freeze can say how long. */
  lastFrameAt: number;
}

let open: PhaseRecord | null = null;
let route: string | null = null;
let writing: Promise<void> = Promise.resolve();

let sampler: ReturnType<typeof setInterval> | null = null;
let lastFrameAt = 0;
let rafId: number | null = null;
let reported = false;

/** Tell the phase log where the app is, so a record can say it. */
export function notePhaseRoute(pathname: string | null): void {
  route = pathname;
}

function persist(record: PhaseRecord | null): void {
  const body = record == null ? '' : JSON.stringify(record);
  writing = writing
    .then(() =>
      body
        ? AsyncStorage.setItem(PHASE_KEY, body)
        : AsyncStorage.removeItem(PHASE_KEY)
    )
    .catch(() => {
      /* a breadcrumb that cannot be written is a breadcrumb that was not needed */
    });
}

/** Schedule the next frame, so the sampler can tell whether frames are landing. */
function armFrame(): void {
  if (rafId != null) return;
  rafId = requestAnimationFrame(() => {
    rafId = null;
    lastFrameAt = Date.now();
    if (open) armFrame();
  });
}

function stopSampler(): void {
  if (sampler) clearInterval(sampler);
  sampler = null;
  if (rafId != null) cancelAnimationFrame(rafId);
  rafId = null;
}

/**
 * Sample while a phase is open: frames landing, or the UI thread wedged.
 *
 * Gated on `AppState` being active, because a backgrounded app produces no
 * frames at all — that is not a freeze, and reporting it would turn every
 * trip to the home screen into a crash line.
 */
function startSampler(): void {
  stopSampler();
  lastFrameAt = Date.now();
  reported = false;
  armFrame();
  sampler = setInterval(() => {
    if (!open || reported) return;
    if (AppState.currentState !== 'active') {
      // No frames while backgrounded is the correct behaviour; move the
      // reference forward rather than measuring a gap that is not one.
      lastFrameAt = Date.now();
      return;
    }
    const gap = Date.now() - lastFrameAt;
    if (gap < FRAME_GAP_MS) return;
    reported = true;
    recordCrash(
      new Error(
        `UI thread wedged for ${Math.round(gap / 1000)}s in phase "${open.name}"${
          open.detail ? ` (${open.detail})` : ''
        }`
      ),
      'freeze'
    );
  }, SAMPLE_MS);
}

/**
 * Mark the start of a call that can block the UI thread.
 *
 * Written immediately rather than debounced: this is the breadcrumb that has to
 * survive the app being killed, and a debounce would drop exactly the write
 * that matters. A nested phase keeps the OUTER name, because the interesting
 * question is which entry point never returned — the inner call is its detail.
 */
export function beginPhase(name: string, detail?: string): void {
  open = {
    name,
    detail: detail ?? null,
    route,
    startedAt: Date.now(),
    lastFrameAt: Date.now(),
  };
  persist(open);
  startSampler();
}

/** Mark the end of a phase, and stop the sampler with it. */
export function endPhase(): void {
  if (!open) return;
  open = null;
  stopSampler();
  persist(null);
}

/**
 * Did a phase outlive the process?
 *
 * Called once at startup, before anything can open a new phase. An unfinished
 * record means the app died inside that call — which is the JS-blocked case the
 * detector above cannot see, and also what an ANR kill leaves behind when
 * nobody was sampling.
 */
export async function recoverUnfinishedPhase(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(PHASE_KEY);
    if (!raw) return;
    const record = JSON.parse(raw) as PhaseRecord;
    if (!record?.name) return;
    recordCrash(
      new Error(
        `did not finish "${record.name}"${record.detail ? ` (${record.detail})` : ''} — opened at ${
          new Date(record.startedAt).toLocaleTimeString()
        }, last frame after ${Math.max(
          0,
          Math.round((record.lastFrameAt - record.startedAt) / 1000)
        )}s. The app was killed inside this call.`
      ),
      'freeze'
    );
    await AsyncStorage.removeItem(PHASE_KEY).catch(() => {});
  } catch {
    /* a corrupt breadcrumb is dropped rather than surfaced as a crash */
  }
}
