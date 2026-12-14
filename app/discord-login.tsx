import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  FadeInDown,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AppIcon } from '@/components/ui/AppIcon';
import { font, radii, spacing } from '@/lib/ui/tokens';
import { useTheme } from '@/lib/ui/useTheme';
import { pushOnce } from '@/lib/nav/pushOnce';
import { getLastDiscordUserId, rememberDiscordUserId, setPresenceEnabled } from '@/lib/presence/discord';
import { connectDiscordOAuth } from '@/lib/presence/oauth';
import { LEGACY_TOKEN_LOGIN } from '@/lib/presence/config';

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

  /**
   * THE MOTION ON THIS SCREEN, and why it is only three things.
   *
   * This card is the first thing a new user sees, and it is a mostly-static
   * block of text — so "smooth" here is not more animation, it is the three
   * moments that otherwise read as a jump:
   *
   *   1. the card arriving (fade + 12px rise, 220 ms);
   *   2. the status line CHANGING (a short crossfade instead of text swapping
   *      under a still finger);
   *   3. the primary button answering the finger (a 3% press-in spring).
   *
   * All three are on the UI thread, all three are cheap, and all three are off
   * when the system asks for reduced motion. No blur, no gradient, no per-frame
   * layout work — this screen has to open instantly on a 4 GB phone.
   */
  const reduced = useReducedMotion();
  const press = useSharedValue(0);
  const statusFade = useSharedValue(1);
  const checkPop = useSharedValue(1);

  useEffect(() => {
    statusFade.value = 0;
    statusFade.value = withTiming(1, { duration: 180 });
  }, [status, error, statusFade]);

  useEffect(() => {
    if (!connected || reduced) return;
    checkPop.value = 0.6;
    checkPop.value = withSpring(1, { damping: 9, stiffness: 320 });
  }, [connected, reduced, checkPop]);

  const buttonMotion = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - press.value * 0.03 }],
  }));
  const statusMotion = useAnimatedStyle(() => ({ opacity: statusFade.value }));
  const checkMotion = useAnimatedStyle(() => ({ transform: [{ scale: checkPop.value }] }));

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
        <Animated.View
          entering={
            reduced ? undefined : FadeInDown.duration(220).damping(20).stiffness(200)
          }
          style={[styles.card, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}
        >
          <View style={[styles.pill, { backgroundColor: color.accent.muted }]}>
            <AppIcon name="sparkles" size={12} color={color.text.secondary} />
            <Text style={[styles.pillText, { color: color.text.secondary }]}>RICH PRESENCE</Text>
          </View>

          <Text style={[styles.title, { color: color.text.primary }]}>
            {connected ? 'Discord connected' : fresh ? 'Switch Discord account' : 'Connect Discord'}
          </Text>
          {/*
            THE CONSENT SCREEN IS BIGGER THAN THIS APP (14 Dec).

            `sdk.social_layer_presence` is not a presence-only scope: Discord
            documents it as the "default presence scopes", and the bundle is
            account linking PLUS the friend system and relationships PLUS rich
            presence (and, because invites ride on presence, game invites). So
            Discord's screen lists your friends list, blocked users and invites
            whatever we ask for. There is no narrower scope: `activities.write`
            is not available to apps.

            The old sentence ("It cannot read your messages, friends or servers")
            was therefore false about the PERMISSION, even though it is true
            about this app: nothing in `lib/presence` calls a relationship, friend
            or invite endpoint. Say the true thing instead — the grant is wider
            than the use, and that is Discord's packaging, not a hidden feature.
          */}
          <Text style={[styles.body, { color: color.text.secondary }]}>
            Miori shows the anime you are watching on your Discord profile. Discord also lists
            friends and invites on its permission screen, because rich presence ships inside
            the Discord Social SDK. Miori never uses them, and you can remove it any time.
          </Text>

          <View style={styles.points}>
            {['Updates while you watch', 'Only the watching card is used'].map((line) => (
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
              /* The success tick lands with a small pop; a paused tick for an
                 error is a still icon, so the motion means something. */
              <Animated.View style={error ? undefined : checkMotion}>
                <AppIcon
                  name={error ? 'alert' : 'check'}
                  size={16}
                  color={error ? color.status.danger : color.status.success}
                />
              </Animated.View>
            )}
            <Animated.Text
              style={[
                styles.status,
                { color: error ? color.status.danger : color.text.secondary },
                statusMotion,
              ]}
              numberOfLines={4}
            >
              {error ?? status}
            </Animated.Text>
          </View>

          {!busy && !connected ? (
            <Pressable
              onPress={() => void run()}
              onPressIn={() => {
                press.value = withTiming(1, { duration: 90 });
              }}
              onPressOut={() => {
                press.value = reduced
                  ? withTiming(0, { duration: 120 })
                  : withSpring(0, { damping: 18, stiffness: 220 });
              }}
              accessibilityRole="button"
              accessibilityLabel={error ? 'Try again' : 'Open Discord'}
            >
              <Animated.View
                style={[styles.button, { backgroundColor: color.text.primary }, buttonMotion]}
              >
                <Text style={[styles.buttonText, { color: color.bg.primary }]}>
                  {error ? 'Try again' : 'Open Discord'}
                </Text>
              </Animated.View>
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
        </Animated.View>

        {/*
          THE TOKEN LOGIN IS HIDDEN, NOT DELETED (14 Dec).

          `app/discord-login-legacy.tsx` still exists, its route is still in the
          root stack, and `saveDiscordToken` still works — but nothing reads an
          account token any more (see `LEGACY_TOKEN_LOGIN`), so offering the
          link would only send people to a login that cannot connect. Flip that
          constant and this block comes back by itself.
        */}
        {LEGACY_TOKEN_LOGIN && !busy && !connected ? (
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
