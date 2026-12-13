import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AppIcon } from '@/components/ui/AppIcon';
import { font, radii, spacing } from '@/lib/ui/tokens';
import { useTheme } from '@/lib/ui/useTheme';
import { pushOnce } from '@/lib/nav/pushOnce';
import { getLastDiscordUserId, rememberDiscordUserId, setPresenceEnabled } from '@/lib/presence/discord';
import { connectDiscordOAuth } from '@/lib/presence/oauth';

// "Connect Discord" via OAuth2 + PKCE.
//
// The old screen loaded discord.com/login in a WebView and sniffed the account
// token out of the app's network calls. That is a self-bot credential: it
// grants the whole account and violates Discord's ToS. This screen instead
// opens Discord's own consent page; the user approves a scoped grant
// (`openid identify sdk.social_layer_presence`) and Discord redirects back via
// `discord-<app id>:/authorize/callback`. No password is ever entered into
// Miori, and the grant can be revoked from Discord → Authorized Apps.
//
// THE SURFACE. This is the one screen a new user sees before anything else
// works, so it says what the permission is for and what it cannot reach, in the
// app's own card language (surface + hairline). No Discord blurple: the palette
// has no third hue, and the accent pill already reads as the primary action.
export default function DiscordLoginScreen() {
  const router = useRouter();
  const { color } = useTheme();
  const params = useLocalSearchParams<{ fresh?: string }>();
  const fresh = params.fresh === '1';

  const [status, setStatus] = useState(fresh ? 'Switching account…' : 'Connecting Discord…');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [connected, setConnected] = useState(false);
  const done = useRef(false);

  const run = useCallback(async () => {
    if (done.current) return;
    setBusy(true);
    setError(null);
    setStatus(fresh ? 'Switching account…' : 'Connecting Discord…');
    try {
      const user = await connectDiscordOAuth();

      // Switch-account mode: if the consent flow comes back on the account we
      // just disconnected, the browser session was still authenticated and the
      // user did not actually switch. Say so instead of silently reconnecting.
      if (fresh) {
        const prev = await getLastDiscordUserId();
        if (prev && prev === user.id) {
          setError(
            `Still connected as ${user.global_name ?? user.username}. Sign out of Discord in your browser (or revoke Miori under Authorized Apps), then try again.`
          );
          setStatus('Switch account');
          setBusy(false);
          return;
        }
      }

      done.current = true;
      await rememberDiscordUserId(user.id);
      // A completed authorization means the user wants presence to work.
      await setPresenceEnabled(true);
      setStatus(`Connected as ${user.global_name ?? user.username}`);
      setBusy(false);
      setConnected(true);
      setTimeout(() => router.back(), 900);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (/cancel/i.test(msg)) {
        // Closing the browser sheet is a normal outcome, not a failure.
        router.back();
        return;
      }
      setError(msg);
      setStatus('Discord sign-in');
      setBusy(false);
    }
  }, [fresh, router]);

  useEffect(() => {
    void run();
  }, [run]);

  return (
    <View style={[styles.container, { backgroundColor: color.bg.primary }]}>
      <Pressable style={styles.close} onPress={() => router.back()} hitSlop={12} accessibilityRole="button">
        <AppIcon name="close" size={20} color={color.text.secondary} />
      </Pressable>

      <View style={styles.center}>
        <View
          style={[styles.card, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}
        >
          <View style={[styles.pill, { backgroundColor: color.accent.muted }]}>
            <AppIcon name="sparkles" size={12} color={color.text.secondary} />
            <Text style={[styles.pillText, { color: color.text.secondary }]}>RICH PRESENCE</Text>
          </View>

          <Text style={[styles.title, { color: color.text.primary }]}>
            {connected ? 'Discord connected' : fresh ? 'Switch Discord account' : 'Connect Discord'}
          </Text>
          <Text style={[styles.body, { color: color.text.secondary }]}>
            Miori shows the anime you are watching on your Discord profile. It cannot read your
            messages, friends or servers.
          </Text>

          <View style={styles.points}>
            {['Updates while you watch', 'Remove it any time in Discord'].map((line) => (
              <View key={line} style={styles.point}>
                <AppIcon name="check" size={14} color={color.status.success} />
                <Text style={[styles.pointText, { color: color.text.secondary }]}>{line}</Text>
              </View>
            ))}
          </View>

          <View style={[styles.divider, { backgroundColor: color.border.muted }]} />

          <View style={styles.statusRow}>
            {busy ? (
              <ActivityIndicator size="small" color={color.text.secondary} />
            ) : (
              <AppIcon
                name={error ? 'alert' : 'check'}
                size={16}
                color={error ? color.status.danger : color.status.success}
              />
            )}
            <Text
              style={[
                styles.status,
                { color: error ? color.status.danger : color.text.secondary },
              ]}
              numberOfLines={4}
            >
              {error ?? status}
            </Text>
          </View>

          {!busy && !connected ? (
            <Pressable
              style={[styles.button, { backgroundColor: color.text.primary }]}
              onPress={() => void run()}
              accessibilityRole="button"
            >
              <Text style={[styles.buttonText, { color: color.bg.primary }]}>
                {error ? 'Try again' : 'Open Discord'}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            style={styles.cancel}
            onPress={() => router.back()}
            accessibilityRole="button"
          >
            <Text style={[styles.cancelText, { color: color.text.muted }]}>
              {connected ? 'Done' : 'Cancel'}
            </Text>
          </Pressable>
        </View>

        {!busy && !connected ? (
          <Pressable
            style={styles.legacy}
            onPress={() => pushOnce('/discord-login-legacy', fresh ? { fresh: '1' } : undefined)}
            accessibilityRole="button"
          >
            <Text style={[styles.legacyText, { color: color.text.muted }]}>
              Cannot connect? Use the old account-token login (unsupported)
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingTop: 44 },
  close: { position: 'absolute', top: 44, right: spacing.lg, padding: spacing.sm, zIndex: 2 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xl },
  card: {
    width: '100%',
    maxWidth: 380,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.xxl,
  },
  pill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
  },
  pillText: { fontFamily: font.semibold, fontSize: 10, letterSpacing: 1.2 },
  title: { fontFamily: font.bold, fontSize: 21, marginTop: spacing.lg },
  body: { fontFamily: font.regular, fontSize: 13, lineHeight: 19, marginTop: spacing.sm },
  points: { marginTop: spacing.lg, gap: spacing.sm },
  point: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pointText: { fontFamily: font.medium, fontSize: 12 },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: spacing.lg },
  statusRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, minHeight: 20 },
  status: { flex: 1, fontFamily: font.medium, fontSize: 12, lineHeight: 18 },
  button: {
    marginTop: spacing.lg,
    borderRadius: radii.full,
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  buttonText: { fontFamily: font.semibold, fontSize: 15 },
  cancel: { marginTop: spacing.md, alignItems: 'center', paddingVertical: spacing.xs },
  cancelText: { fontFamily: font.medium, fontSize: 12 },
  legacy: { marginTop: spacing.xxl, paddingVertical: spacing.sm },
  legacyText: { fontFamily: font.regular, fontSize: 11, textAlign: 'center', lineHeight: 16 },
});
