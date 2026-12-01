// Web/desktop replacement for `expo-secure-store`, wired in by the metro alias.
//
// WHY A REPLACEMENT IS NEEDED AT ALL: the package's web build is literally
// `export default {}`. Every method on it is `undefined`, so the first
// `getItemAsync` throws a TypeError — which happens during the launch gate
// (`lib/auth/session.ts` reads the token while the splash is up), not somewhere
// recoverable.
//
// The storage is the Electron main process's `safeStorage` (DPAPI on Windows),
// reached over IPC. When the bridge is absent — `expo start --web` in a plain
// browser, or a unit test — it degrades to `localStorage` so the web preview
// still runs instead of throwing.
//
// The API surface mirrors `expo-secure-store`'s, because the callers are
// unchanged: `lib/anilist/auth.ts` and `lib/presence/discord.ts`.

const NAMESPACE = 'miori.secret.';

interface SecretBridge {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

function bridge(): SecretBridge | undefined {
  const w = globalThis as { miori?: { secret?: SecretBridge } };
  return w.miori?.secret;
}

function localKey(key: string): string {
  return NAMESPACE + key;
}

function moduleUnavailableError(): never {
  throw new Error('SecureStore is unavailable on this platform.');
}

export async function isAvailableAsync(): Promise<boolean> {
  return true;
}

export async function canUseBiometricAuthentication(): Promise<boolean> {
  return false;
}

export async function getItemAsync(key: string): Promise<string | null> {
  const api = bridge();
  if (api) return api.get(key);
  try {
    return globalThis.localStorage?.getItem(localKey(key)) ?? null;
  } catch {
    return null;
  }
}

export async function setItemAsync(key: string, value: string): Promise<void> {
  const api = bridge();
  if (api) return api.set(key, value);
  try {
    globalThis.localStorage?.setItem(localKey(key), value);
    return;
  } catch {
    // Quota exceeded or storage disabled: a secret that cannot be stored is a
    // signed-out session, which the app already handles. Never throw from here —
    // this runs inside the launch gate.
    return;
  }
}

export async function deleteItemAsync(key: string): Promise<void> {
  const api = bridge();
  if (api) return api.remove(key);
  try {
    globalThis.localStorage?.removeItem(localKey(key));
  } catch {
    /* nothing useful to do */
  }
}

/** The synchronous pair exists in the package for the same keys; kept for parity. */
export function getItem(key: string): string | null {
  if (bridge()) return moduleUnavailableError();
  try {
    return globalThis.localStorage?.getItem(localKey(key)) ?? null;
  } catch {
    return null;
  }
}

export function setItem(key: string, value: string): void {
  if (bridge()) moduleUnavailableError();
  try {
    globalThis.localStorage?.setItem(localKey(key), value);
  } catch {
    /* see setItemAsync */
  }
}

export function deleteItem(key: string): void {
  if (bridge()) moduleUnavailableError();
  try {
    globalThis.localStorage?.removeItem(localKey(key));
  } catch {
    /* nothing useful to do */
  }
}

/** Keychain accessibility constants — accepted and ignored off-native. */
export const AFTER_FIRST_UNLOCK = 'AFTER_FIRST_UNLOCK';
export const AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = 'AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY';
export const WHEN_UNLOCKED = 'WHEN_UNLOCKED';
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 'WHEN_UNLOCKED_THIS_DEVICE_ONLY';
export const ALWAYS = 'ALWAYS';
export const ALWAYS_THIS_DEVICE_ONLY = 'ALWAYS_THIS_DEVICE_ONLY';
