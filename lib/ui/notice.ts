// One short sentence, shown over whatever screen is on top.
//
// WHY A MODULE AND NOT LOCAL STATE. The refusal is raised from six components
// (poster tile, rail row, banner card, chart row, list-sheet target) on four
// screens, and the surface that draws it is mounted once at the root — the same
// shape as `lib/list/listSheet.ts` and `lib/auth/session.ts`, and for the same
// reason: the state that has to be shared is shared by construction, not by
// threading a prop through every future rail.
//
// WHY NOT `Alert.alert`. A native alert is a modal with a button, which is the
// wrong register for "this tile is not something we play": it interrupts,
// demands a dismissal, and — on Android — is a second window over the app. This
// is an acknowledgement, not a decision.
//
// ONE NOTICE AT A TIME, and the newest wins. There is nothing to queue: two
// taps on two manga tiles inside a second is one sentence twice, and holding
// the first one would make the second tap look unregistered.

export interface Notice {
  /** Monotonic, so the host can tell a REPEATED sentence from a new one. */
  id: number;
  text: string;
}

let current: Notice | null = null;
let nextId = 1;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function subscribeNotice(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Read through `useSyncExternalStore`, so this must stay pure. */
export function getNotice(): Notice | null {
  return current;
}

export function showNotice(text: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  current = { id: nextId++, text: trimmed };
  emit();
}

/**
 * Hide the notice — but only if it is still the one the caller showed.
 *
 * The id is the whole reason this takes an argument: the host's auto-dismiss
 * timer belongs to the notice it was started for, and a second refusal arriving
 * mid-fade must not be cancelled by the first one's timer landing.
 */
export function dismissNotice(id?: number): void {
  if (current == null) return;
  if (id != null && current.id !== id) return;
  current = null;
  emit();
}
