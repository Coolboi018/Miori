// One action at a time, with a name, so the row that started it can spin.
//
// WHY A HOOK. Every action on the settings screens used to fire on the first tap
// and look exactly the same while it ran, which made a second tap possible — and
// on a sign-out a second tap is a second round of network calls racing the first.
// `busyKey` says WHICH action is running, so only that button spins and the rest
// stay live; `run` refuses to start a second until the first settles.
//
// WHY A REF AS WELL AS STATE. Two taps in the same frame both read the old
// `useState` value, so a guard on state alone lets both through. The ref is set
// synchronously; the state exists only to re-render the button.
import { useCallback, useRef, useState } from 'react';

export function useBusyAction() {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const running = useRef(false);

  const run = useCallback(async (key: string, work: () => Promise<void> | void) => {
    if (running.current) return;
    running.current = true;
    setBusyKey(key);
    try {
      await work();
    } catch (e) {
      // A HANDLER THAT THROWS MUST NOT END THE APP. This is a press handler, so
      // nothing above it catches: React guards render, not callbacks. A keyboard
      // refusal, a storage error or a bug in one action would otherwise take the
      // whole screen down over a preference. The failure is kept visible in
      // development; in release the worst outcome is a button that did nothing.
      if (__DEV__) console.warn(`[action] ${key} failed:`, e);
    } finally {
      running.current = false;
      setBusyKey(null);
    }
  }, []);

  return { busyKey, run };
}
