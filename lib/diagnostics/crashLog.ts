// The crash journal: what a release build's failure leaves behind.
//
// THE PROBLEM THIS EXISTS FOR, and it is not a small one. A development build
// has LogBox, a red screen with the message and the stack. A release build does
// not: `RootErrorBoundary` deliberately hides the message outside `__DEV__`,
// because the line a crash prints is also the line most likely to contain
// internals — so on the APK the user gets "Something went wrong", two buttons
// and NOTHING ELSE. There is no `ErrorUtils` hook anywhere in the app either,
// so an error thrown off the render path is not even shown: it goes to the
// native handler, the app is killed or carries on corrupted, and no trace
// reaches anyone. That is exactly why every player change has been "works in
// Expo Go, crashes on the APK" with no way to find out where.
//
// So this records the two failures a phone can actually show us:
//
//   'render'  an error a screen threw while rendering, caught by an expo-router
//             `ErrorBoundary`. This is the one that produced the "red error when
//             tapping back from the player" report, and the release build threw
//             the message away.
//   'fatal'   an error that reached the global handler — outside React's
//             render, or rethrown by it. This is the class that used to be
//             completely silent.
//
// WHAT IT CANNOT CATCH, and this is written down because the distinction
// matters: a genuine native crash or ANR kill (the vivo freeze in the notes)
// never runs JavaScript, so nothing can be recorded from inside it. That one
// still needs `adb logcat -b crash`. What this gives that case is the other
// half: the last route, app version and runtime are in the journal, so a report
// says what to reproduce.
//
// WRITES ARE BEST-EFFORT AND NEVER THROW. This module runs on the way down: an
// exception here would replace a recorded crash with no record at all, and on a
// dying JS thread an `AsyncStorage` write may not complete. It is a trade
// accepted deliberately — most failures (a render error caught by a boundary, a
// handled exception) do complete, and those are the ones nobody could see.
//
// NOT WIPED BY "CLEAR EVERYTHING". That button is about making the next launch
// fetch from scratch; a journal is a diagnostic someone is reading, and wiping
// it there would delete the evidence while they are looking for it. It has its
// own Clear beside it.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

const STORE_KEY = 'miori:crashes';

/**
 * How many failures are kept.
 *
 * Ten is a session's worth of the same bug: a crash that repeats does so on the
 * next launch, and a dozen copies of one stack pushes every other failure out.
 * Newest first, so the cap always keeps the most recent.
 */
const MAX_ENTRIES = 10;

/** How much of a stack is kept. A whole one is kilobytes of noise. */
const MAX_STACK_CHARS = 2000;

/** Where the app was. Set by the root layout, since a route name needs it. */
let route: string | null = null;

/** The journal as last read or written, so a record does not re-read the disk. */
let entries: CrashEntry[] | null = null;
let loading: Promise<void> | null = null;
let writing: Promise<void> | null = null;

/** One recorded failure, in the shape the Diagnostics panel prints. */
export interface CrashEntry {
  /** Epoch ms. */
  at: number;
  /**
   * Which hook recorded it.
   *
   * `'freeze'` is the one that is not an error: it is `lib/diagnostics/phaseLog`
   * reporting that the UI thread stopped drawing, or that a phase never
   * returned. It exists because the player's worst failure is not an exception
   * at all — it is a wedged main thread and an ANR kill, and without its own
   * kind those records would read as ordinary errors.
   */
  kind: 'render' | 'fatal' | 'freeze';
  /** The error's own line. */
  message: string;
  /** The first `MAX_STACK_CHARS` of the stack, or an empty string. */
  stack: string;
  /** The route the app was on, when the navigator had one. */
  route: string | null;
  /** `package.json`'s version, so a report says which build to reproduce. */
  version: string;
  /** Platform and React Native's version, for the same reason. */
  runtime: string;
}

/**
 * `package.json`'s version, read from the runtime rather than imported.
 *
 * `expo-constants` is not a dependency here, and importing `package.json` into
 * a bundle pulls in whatever else resolves through it — this is two fields off
 * the app config, which is already in the bundle, and it cannot fail.
 */
function appVersion(): string {
  // `expo-application` knows the native version, and it is already a dependency
  // for exactly this kind of question.
  try {
    // Required lazily so this module stays importable on web and in a script.
    const app = require('expo-application') as {
      nativeApplicationVersion?: string | null;
    };
    return app.nativeApplicationVersion ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function runtime(): string {
  return `${Platform.OS} ${String(Platform.Version)}`;
}

/** Tell the journal where the app is, so a record can say it. */
export function noteCrashRoute(pathname: string | null): void {
  route = pathname;
}

/**
 * Keep one failure. Never throws, and never blocks the caller.
 *
 * Called from the global handler with the error React Native is about to die
 * on, so it must not assume the thread stays alive: the write is started and
 * the handler returns. `writing` is kept so the next record can wait for the
 * previous write rather than overwriting it with a newer array built from a
 * stale in-memory copy.
 */
export function recordCrash(error: unknown, kind: CrashEntry['kind']): void {
  const e = error as { message?: unknown; stack?: unknown } | null;
  const message =
    typeof e?.message === 'string' && e.message ? e.message : String(error);
  const stack =
    typeof e?.stack === 'string' ? e.stack.slice(0, MAX_STACK_CHARS) : '';

  const entry: CrashEntry = {
    at: Date.now(),
    kind,
    message: message.slice(0, 500),
    stack,
    route,
    version: appVersion(),
    runtime: runtime(),
  };

  const next = [entry, ...(entries ?? [])].slice(0, MAX_ENTRIES);
  entries = next;

  // Chained rather than fired in parallel, because two writes racing can land
  // oldest-last and leave the journal one entry short.
  writing = (writing ?? Promise.resolve())
    .then(() => AsyncStorage.setItem(STORE_KEY, JSON.stringify(next)))
    .catch(() => {
      /* a journal that cannot be written is a journal that does not exist */
    });
}

/**
 * The journal, newest first. Empty when nothing has been recorded.
 *
 * Read once per session and kept in memory: the Diagnostics panel reads it on
 * every focus, and a disk read per focus is a cost for a list that changes
 * only when something goes wrong.
 */
export async function readCrashJournal(): Promise<CrashEntry[]> {
  if (entries) return entries;
  loading = AsyncStorage.getItem(STORE_KEY)
    .then((raw) => {
      if (!raw || entries) return;
      const parsed = JSON.parse(raw) as CrashEntry[];
      entries = Array.isArray(parsed) ? parsed : [];
    })
    .catch(() => {
      // Corrupt or unavailable: an empty journal, which is the state this app
      // ran in before this file existed.
      entries = entries ?? [];
    });
  await loading;
  return entries ?? [];
}

/** Wipe the journal. Settings → Storage & Data has its own button for this. */
export async function clearCrashJournal(): Promise<void> {
  entries = [];
  await writing;
  await AsyncStorage.removeItem(STORE_KEY).catch(() => {});
}

/**
 * Install the global handler, once.
 *
 * `ErrorUtils` is React Native's own global and is absent on web, so this is
 * guarded rather than assumed. The PREVIOUS handler is kept and called after
 * the record: that is LogBox in development and the native red-box/kill path in
 * release, and replacing it instead of chaining would turn a caught crash into
 * a silently swallowed one — a worse outcome than not recording at all.
 *
 * Idempotent, because the root layout evaluates module scope once and a Fast
 * Refresh re-evaluates it: wrapping the wrapped handler twice would record
 * every fatal error twice.
 */
let installed = false;

export function installCrashJournal(): void {
  if (installed) return;
  installed = true;

  const eu = (
    globalThis as {
      ErrorUtils?: {
        getGlobalHandler?: () => (e: unknown, isFatal?: boolean) => void;
        setGlobalHandler?: (h: (e: unknown, isFatal?: boolean) => void) => void;
      };
    }
  ).ErrorUtils;

  const previous = eu?.getGlobalHandler?.();
  if (!eu?.setGlobalHandler) return;

  eu.setGlobalHandler((error, isFatal) => {
    // Only a fatal error is a crash. A non-fatal one is already on its way to
    // LogBox in development, and recording every warning-shaped error would
    // bury the actual crash under noise.
    if (isFatal !== false) recordCrash(error, 'fatal');
    previous?.(error, isFatal);
  });
}
