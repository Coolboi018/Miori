// AniList sign-in for the desktop shell.
//
// WHY THIS IS IN THE MAIN PROCESS. The app signs in through AniList's implicit
// grant: the authorize page redirects to a registered custom scheme with the
// token in the URL fragment (`miori://auth#access_token=…`). On Android that is
// the OS handing a deep link back to the app. Windows has no such thing unless
// Miori is installed as the handler for `miori://`, and a page in Chromium
// cannot read the fragment of a cross-origin window's URL either way.
//
// So the shell owns a real BrowserWindow. It loads AniList's own login page
// (the user types their password into anilist.co, never into a form of ours),
// and watches the navigation that leaves for `miori://`. Catching that redirect
// BEFORE Chromium tries to hand the scheme to the OS is what makes this work
// with no installer, no registry entry and no second redirect URI to register.
//
// The token is returned to the renderer over IPC and saved by the app's normal
// `completeSignIn` path — the same one the phone uses — so the desktop session
// lives in `safeStorage` (DPAPI) like every other secret.

import { BrowserWindow, ipcMain } from 'electron';

/**
 * AniList's implicit-grant authorize URL. Mirrors `buildAuthUrl()` in
 * `lib/anilist/auth.ts`; duplicated here because the main process is compiled
 * separately from the app and cannot import from it.
 */
const AUTH_URL =
  'https://anilist.co/api/v2/oauth/authorize?client_id=52154&response_type=token';

/** `#access_token=…` in the fragment, or `?access_token=…` if it lands as a query. */
const TOKEN_RE = /[#?&]access_token=([^&]+)/;

function tokenIn(url: string): string | null {
  const match = TOKEN_RE.exec(url);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Open the login window and resolve the token.
 *
 * Resolves `null` for every non-success path — window closed, user pressed
 * cancel, AniList returned an error instead of a token — because a cancelled
 * sign-in is not an exception, and throwing here would surface a red error
 * string for the most ordinary thing a user can do.
 */
function openLogin(parent: BrowserWindow | null): Promise<string | null> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 520,
      height: 780,
      parent: parent ?? undefined,
      // Not modal: a modal window blocks the main window entirely, and AniList
      // may want to hand off to an email client for a code.
      modal: false,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: '#0b0b10',
      title: 'Sign in to AniList',
      webPreferences: {
        // No preload and no app bridge: this window only ever shows anilist.co,
        // and it has no business reaching `window.miori`.
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });

    let settled = false;
    const finish = (token: string | null): void => {
      if (settled) return;
      settled = true;
      resolve(token);
      if (!win.isDestroyed()) win.close();
    };

    /**
     * Catch the redirect in every event that can carry it.
     *
     * `will-redirect` covers a server 302; `will-navigate` a client-side one.
     * Both `preventDefault()` once the token is found, which is what stops
     * Chromium from asking Windows to open an `miori://` URL (and, in a dev
     * build, from relaunching the app). `did-navigate` is the belt-and-braces
     * case, for a redirect that arrived as a fragment change Chromium did not
     * consider a navigation.
     */
    const inspect = (url: string): boolean => {
      const token = tokenIn(url);
      if (!token) return false;
      finish(token);
      return true;
    };

    win.webContents.on('will-redirect', (event, url) => {
      if (inspect(url)) event.preventDefault();
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (inspect(url)) event.preventDefault();
    });
    win.webContents.on('did-navigate', (_event, url) => {
      inspect(url);
    });

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => finish(null));
    void win.loadURL(AUTH_URL);
  });
}

export function registerAuthIpc(): void {
  ipcMain.handle('auth:anilist', () => openLogin(BrowserWindow.getFocusedWindow()));
}
