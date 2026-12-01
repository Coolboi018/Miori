// ANILIST SIGN-IN — web and desktop.
//
// WHY THIS FILE EXISTS. `app/login.tsx` is the phone screen: it imports
// `react-native-webview` at module scope, and that package has no web build. On
// the desktop export the route would throw before it rendered a single view, so
// signing in was the one thing the PC app could not do. Expo Router prefers
// `login.web.tsx` on web, which means the phone never sees this file and its
// WebView path is untouched.
//
// TWO WAYS IN, because the two environments genuinely differ:
//
//   1. In the desktop shell — a real Electron window driven by the main process
//      (`desktop/src/auth.ts`). It loads anilist.co, watches for the
//      `miori://auth#access_token=…` redirect and hands the token back over IPC.
//      The password is typed on AniList's own page, never into a field of ours.
//
//   2. In a plain browser — there is no way for a custom-scheme redirect to come
//      back to a page, so the user pastes the URL their browser stops on. That is
//      the same manual fallback the phone has always offered, and it needs no
//      bridge to work.
//
// Both end in `completeSignIn`, so the session, the account cache drop and the
// "tell the app who is signed in" step are the same code as every other path.

import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';

import { buildAuthUrl, extractToken } from '@/lib/anilist/auth';
import { completeSignIn } from '@/lib/auth/actions';
import { AppIcon } from '@/components/ui/AppIcon';
import { font, radii, spacing } from '@/lib/ui/tokens';
import { useTheme } from '@/lib/ui/useTheme';
import { useDesktop } from '@/lib/ui/desktop';

/** The one bridge method this screen needs, mirrored from `desktop/src/preload.ts`. */
interface AuthBridge {
  anilist: () => Promise<string | null>;
}

function authBridge(): AuthBridge | undefined {
  const w = globalThis as { miori?: { auth?: AuthBridge } };
  return w.miori?.auth;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function LoginScreenWeb() {
  const router = useRouter();
  const { color } = useTheme();
  const { isDesktop } = useDesktop();

  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');

  const bridge = authBridge();

  const finish = useCallback(
    async (token: string) => {
      const viewer = await completeSignIn(token);
      setStatus(`Signed in as ${viewer.name}`);
      // Long enough to read the confirmation, short enough not to feel stuck.
      setTimeout(() => router.back(), 800);
    },
    [router]
  );

  const signIn = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      const token = await bridge!.anilist();
      if (!token) {
        setError('The sign-in window closed before AniList sent a token.');
        return;
      }
      setStatus('Saving…');
      await finish(token);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }, [bridge, finish]);

  const submitPasted = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      const token = extractToken(pasted);
      setStatus('Saving…');
      await finish(token);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }, [finish, pasted]);

  return (
    <View style={[styles.container, { backgroundColor: color.bg.primary }]}>
      <View style={[styles.card, isDesktop && styles.cardDesktop, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}>
        <Text style={[styles.kicker, { color: color.text.muted }]}>ANILIST ACCOUNT</Text>
        <Text style={[styles.title, isDesktop && styles.titleDesktop, { color: color.text.primary }]}>
          Sign in to Miori
        </Text>
        <Text style={[styles.body, { color: color.text.secondary }]}>
          Your list, Continue Watching and Planning rails all come from your AniList account.
          {bridge
            ? ' Sign-in opens in its own window and closes itself when it is done.'
            : ' Sign in on anilist.co, then paste the address the browser lands on below.'}
        </Text>

        {bridge ? (
          <Pressable
            onPress={signIn}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Sign in with AniList"
            accessibilityState={{ disabled: busy, busy }}
            style={({ pressed }) => [
              styles.primary,
              {
                backgroundColor: color.accent.base,
                opacity: busy ? 0.6 : pressed ? 0.85 : 1,
              },
            ]}
          >
            {busy ? (
              <ActivityIndicator size="small" color={color.bg.primary} />
            ) : (
              <>
                <AppIcon name="account" size={16} color={color.bg.primary} strokeWidth={2.2} />
                <Text style={[styles.primaryText, { color: color.bg.primary }]}>
                  Continue with AniList
                </Text>
              </>
            )}
          </Pressable>
        ) : (
          <>
            <Pressable
              onPress={() => void Linking.openURL(buildAuthUrl())}
              accessibilityRole="link"
              accessibilityLabel="Open AniList sign-in"
              style={({ pressed }) => [
                styles.primary,
                { backgroundColor: color.accent.base, opacity: pressed ? 0.85 : 1 },
              ]}
            >
              <Text style={[styles.primaryText, { color: color.bg.primary }]}>
                Open AniList sign-in
              </Text>
            </Pressable>

            <Text style={[styles.label, { color: color.text.muted }]}>
              Redirect URL or token
            </Text>
            <View style={[styles.pasteRow, { borderColor: color.border.muted, backgroundColor: color.bg.elevated }]}>
              <TextInput
                value={pasted}
                onChangeText={setPasted}
                placeholder="miori://auth#access_token=…"
                placeholderTextColor={color.text.muted}
                autoCapitalize="none"
                autoCorrect={false}
                onSubmitEditing={() => void submitPasted()}
                accessibilityLabel="Paste the AniList redirect URL"
                style={[styles.input, { color: color.text.primary }]}
              />
            </View>
            <Pressable
              onPress={() => void submitPasted()}
              disabled={busy || pasted.trim().length === 0}
              accessibilityRole="button"
              accessibilityLabel="Save pasted token"
              accessibilityState={{ disabled: busy || pasted.trim().length === 0 }}
              style={({ pressed }) => [
                styles.secondary,
                {
                  borderColor: color.border.strong,
                  opacity: busy || pasted.trim().length === 0 ? 0.4 : pressed ? 0.7 : 1,
                },
              ]}
            >
              <Text style={[styles.secondaryText, { color: color.text.primary }]}>
                {busy ? 'Saving…' : 'Save token'}
              </Text>
            </Pressable>
          </>
        )}

        {status ? <Text style={[styles.ok, { color: color.status.success }]}>{status}</Text> : null}
        {error ? (
          <Text style={[styles.err, { color: color.status.danger }]} numberOfLines={4}>
            {error}
          </Text>
        ) : null}

        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={({ pressed }) => [styles.close, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Text style={[styles.closeText, { color: color.text.muted }]}>Not now</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.xl,
    gap: spacing.md,
  },
  // On a monitor the card is a panel, not a page: a little more air, and it sits
  // high enough to read as a dialog rather than a floating island.
  cardDesktop: {
    maxWidth: 460,
    padding: spacing.xxl,
    gap: spacing.lg,
  },
  kicker: {
    fontSize: 10,
    lineHeight: 13,
    fontFamily: font.bold,
    letterSpacing: 1.8,
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
    fontFamily: font.bold,
    letterSpacing: -0.4,
  },
  titleDesktop: {
    fontSize: 26,
    lineHeight: 32,
  },
  body: {
    fontSize: 13,
    lineHeight: 20,
    fontFamily: font.regular,
  },
  primary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    height: 46,
    borderRadius: radii.full,
    marginTop: spacing.xs,
  },
  primaryText: {
    fontSize: 14,
    lineHeight: 18,
    fontFamily: font.semibold,
    letterSpacing: 0.2,
  },
  label: {
    fontSize: 10.5,
    lineHeight: 14,
    fontFamily: font.bold,
    letterSpacing: 1.2,
    marginTop: spacing.sm,
  },
  pasteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 42,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
  },
  input: {
    flex: 1,
    fontSize: 13,
    fontFamily: font.regular,
    paddingVertical: 0,
  },
  secondary: {
    alignItems: 'center',
    justifyContent: 'center',
    height: 40,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  secondaryText: {
    fontSize: 13,
    lineHeight: 17,
    fontFamily: font.semibold,
  },
  ok: {
    fontSize: 12.5,
    lineHeight: 17,
    fontFamily: font.medium,
  },
  err: {
    fontSize: 12.5,
    lineHeight: 17,
    fontFamily: font.medium,
  },
  close: {
    alignSelf: 'center',
    paddingVertical: spacing.sm,
    marginTop: spacing.xs,
  },
  closeText: {
    fontSize: 12.5,
    lineHeight: 16,
    fontFamily: font.medium,
  },
});
