// Repeats of the same viewer action are dropped inside a short window.
//
// THE GAP (18 Dec): the pick handlers already fence superseded work with tokens
// (`loadGenRef`, `audioTicketRef`, `openInFlightRef`), but a double tap on one
// menu row still STARTED two pieces of work: the second tap arrived before
// React re-rendered, so the refs it compared against had not moved yet. Two
// `replaceAsync` calls on the same item is the native prepare on the main
// thread that the app already knows as the freeze class.
//
// This is a per-key debounce, not a global lock: a viewer who taps 720p and
// then 480p inside the window is making a second choice, and that choice must
// go through (the session already applies the latest). Only the SAME action
// repeated inside `PICK_DEBOUNCE_MS` is dropped — the double tap, the resting
// thumb on Retry, the bounce on a menu row.
//
// No imports: drive it from a check script under plain `tsx` like the rest of
// `lib/player/`.

/** Repeats of one pick action inside this window are ignored. */
export const PICK_DEBOUNCE_MS = 350;

/**
 * Returns `allow(key, now?)`: true when the action may run now, false for a
 * repeat of the same key inside the window. `now` is injected for the check
 * script; the player never passes it.
 */
export function createPickGate(windowMs: number = PICK_DEBOUNCE_MS) {
  const last = new Map<string, number>();
  return function allow(key: string, now: number = Date.now()): boolean {
    const prev = last.get(key);
    if (prev !== undefined && now - prev < windowMs) return false;
    last.set(key, now);
    return true;
  };
}
