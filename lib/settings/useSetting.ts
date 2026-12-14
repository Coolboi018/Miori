// Hooks over the settings store.
//
// `useSyncExternalStore` rather than a Context provider: components subscribe
// to the one key they care about, so changing the navbar's style doesn't
// re-render the player, the episode list, or anything else. With a provider
// holding the whole object, every consumer re-renders on every write.
//
// The subscribe wrapper is module-scoped so its identity is stable across
// renders — an inline arrow here would resubscribe on every render, which is
// a subtle and very easy performance bug.

import { useCallback, useSyncExternalStore } from 'react';
import {
  readSetting,
  readSettingServer,
  resetSettings,
  setSetting,
  subscribeSettings,
  type SettingKey,
  type SettingValue,
} from './store';

function subscribe(cb: () => void) {
  return subscribeSettings(cb);
}

/** Read one setting. Re-renders only when *that* value changes. */
export function useSetting<K extends SettingKey>(key: K): SettingValue<K> {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => readSetting(key), [key]),
    useCallback(() => readSettingServer(key), [key])
  );
}

/**
 * Write one setting. Identity is stable, so it is safe in a deps array.
 *
 * THE WRITE CANNOT TAKE THE APP DOWN. `setSetting` validates and persists, and a
 * write happens from a press handler — where an exception is not caught by
 * anything, because React only guards RENDER. A rejected key, a storage failure
 * or a validator that throws would therefore end the app over one preference.
 * The honest outcome for that is "the control did nothing", which is what this
 * returns; `__DEV__` keeps the reason visible while developing.
 *
 * A FAILED WRITE IS NOT REPORTED HERE. A caller that needs to say something (a
 * destructive action, a network round-trip) catches around its own work and
 * shows its own message — this is the floor under everything else, not a
 * replacement for that.
 */
export function useSetSetting(): <K extends SettingKey>(
  key: K,
  value: SettingValue<K>
) => void {
  return useCallback(<K extends SettingKey>(key: K, value: SettingValue<K>) => {
    try {
      setSetting(key, value);
    } catch (e) {
      if (__DEV__) console.warn(`[settings] could not write ${String(key)}:`, e);
    }
  }, []);
}

export { resetSettings };
export { hydrateSettings } from './store';
export type { SettingKey, SettingValue } from './store';
