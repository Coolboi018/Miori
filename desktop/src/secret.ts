// Secret storage: an encrypted JSON file in the app's userData directory.
//
// `expo-secure-store`'s web build is literally `export default {}` — every
// method is undefined, so calling it throws. This is what the renderer's
// `expo-secure-store` alias talks to instead, and `safeStorage` is the desktop
// equivalent of the Android keystore: DPAPI on Windows, per-OS elsewhere.
//
// Values are stored base64-encoded either way; `enc: false` is recorded so a
// machine with no encryption backend degrades to plaintext deliberately rather
// than pretending, and the flag is visible in the file.

import { app, ipcMain, safeStorage } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';

interface Entry {
  value: string;
  enc: boolean;
}

type Store = Record<string, Entry>;

function storePath(): string {
  return path.join(app.getPath('userData'), 'secrets.json');
}

function readStore(): Store {
  try {
    return JSON.parse(fs.readFileSync(storePath(), 'utf8')) as Store;
  } catch {
    return {};
  }
}

function writeStore(store: Store): void {
  const file = storePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(store), 'utf8');
}

export function registerSecretIpc(): void {
  // The ASYNC safeStorage calls, because Electron 45 deprecated the synchronous
  // pair (`encryptString` / `decryptString`) and prints a warning for every use —
  // twice per launch, in the terminal the user is looking at. They are the same
  // DPAPI work; the async form just does not block the main process while the OS
  // keyring is queried, which is the better behaviour anyway on a cold start.
  ipcMain.handle('secret:get', async (_event, key: string): Promise<string | null> => {
    const entry = readStore()[key];
    if (!entry) return null;
    if (!entry.enc) return Buffer.from(entry.value, 'base64').toString('utf8');
    try {
      // The async form resolves an OBJECT (`{ result, shouldReEncrypt }`) while
      // the deprecated sync one returned the string directly — easy to miss and
      // it would have stored a `[object Object]` token.
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
        Buffer.from(entry.value, 'base64')
      );
      // The OS keyring was rotated and this blob is readable only through the
      // old key. Re-encrypting now means the next launch is a plain decrypt
      // instead of another upgrade path — best effort, and a failure here must
      // not cost the user their session.
      if (shouldReEncrypt) {
        try {
          const store = readStore();
          store[key] = {
            value: (await safeStorage.encryptStringAsync(result)).toString('base64'),
            enc: true,
          };
          writeStore(store);
        } catch {
          /* the value is still correct; only the upgrade was skipped */
        }
      }
      return result;
    } catch {
      // Undecryptable means the OS keyring changed or the file was copied from
      // another machine. Returning null is "not signed in", which the app
      // already handles; throwing here would break the launch gate.
      return null;
    }
  });

  ipcMain.handle('secret:set', async (_event, key: string, value: string): Promise<void> => {
    const store = readStore();
    if (safeStorage.isEncryptionAvailable()) {
      store[key] = {
        value: (await safeStorage.encryptStringAsync(value)).toString('base64'),
        enc: true,
      };
    } else {
      store[key] = { value: Buffer.from(value, 'utf8').toString('base64'), enc: false };
    }
    writeStore(store);
  });

  ipcMain.handle('secret:remove', (_event, key: string): void => {
    const store = readStore();
    delete store[key];
    writeStore(store);
  });
}
