// One transient sentence, for the whole app.
//
// A module store rather than a context: a toast is raised from PRESS HANDLERS
// (a manga tile, a search row), which sit in lists and cards that must not
// re-render because a host somewhere mounted. `useSyncExternalStore` gives the
// one component that draws it a subscription, and everything else calls
// `showToast(...)` and forgets.
//
// Deliberately ONE at a time. A toast is a reply to a tap, and two taps in a row
// mean the second reply replaces the first — a queue would show the user an
// answer to a question they have already moved on from.

import { useSyncExternalStore } from 'react';

export interface ToastState {
  /** Changes per toast, so the host can remount and restart its fade. */
  id: number;
  message: string;
}

/**
 * How long a sentence stays up.
 *
 * Long enough to read a short line twice, short enough that it never becomes
 * furniture. It does not need to be dismissible: it is `pointerEvents="none"`
 * and it covers nothing that matters.
 */
const DURATION_MS = 2600;

let current: ToastState | null = null;
let nextId = 1;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function clearTimer(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

/** Show one line, replacing whatever was there. */
export function showToast(message: string): void {
  clearTimer();
  current = { id: nextId++, message };
  emit();
  timer = setTimeout(() => {
    timer = null;
    current = null;
    emit();
  }, DURATION_MS);
}

/** Take it down early — for a screen that is leaving and would strand it. */
export function hideToast(): void {
  clearTimer();
  if (!current) return;
  current = null;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The live toast, or null. Stable identity between emits, as the hook demands. */
export function useToast(): ToastState | null {
  return useSyncExternalStore(subscribe, () => current, () => current);
}
