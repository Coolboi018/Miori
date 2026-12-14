import { useCallback, useEffect, useState } from 'react';
import { font, spacing } from '@/lib/ui/tokens';
import { ActivityIndicator, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { pushOnce } from '@/lib/nav/pushOnce';
import { useTheme } from '@/lib/ui/useTheme';
import { RowButton, SettingRow, SettingSection } from '@/components/ui/settings';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useBusyAction } from '@/lib/ui/useBusyAction';
import Animated, {
  FadeIn,
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { SettingsPage } from '@/components/settings/SettingsPage';
import { completeSignOut } from '@/lib/auth/actions';
import { gatewayBadge, gatewayHint, gatewayStatus, subscribeGatewayStatus } from '@/lib/presence/gateway';

import { useViewer } from '@/lib/auth/queries';
import {
  clearPresence,
  disconnectDiscord,
  fetchDiscordUser,
  getDiscordToken,
  isOAuthPresence,
  isPresenceEnabled,
  readPresenceChoice,
  setPresenceEnabled,
  type DiscordUser,
} from '@/lib/presence/discord';

export default function AccountsSettings() {
  const { color } = useTheme();
  const reduced = useReducedMotion();

  const [duser, setDuser] = useState<DiscordUser | null>(null);
  const [presenceOn, setPresenceOn] = useState(false);
  const [oauth, setOauth] = useState(false);
  const [checking, setChecking] = useState(true);
  const [gw, setGw] = useState(() => gatewayStatus());
  const gwBadge = gatewayBadge(gw);
  const gwTone = gwBadge.tone;
  /**
   * Why a sign-out did not happen.
   *
   * Required, not polish. `completeSignOut` throws when the keychain refuses to
   * drop the token — deliberately, so it cannot announce a sign-out that did not
   * occur — which means this screen now owns the failure. Without a `catch` here
   * it would surface as an unhandled rejection: no message, no state change, and
   * a tap that looks like it did nothing. Rejection is the one outcome worse than
   * the silent success it replaced.
   */
  const [msg, setMsg] = useState<string | null>(null);

  /**
   * CONFIRM FIRST, WORK SECOND.
   *
   * Signing out is one tap away and cannot be undone from here: the token is
   * gone and presence stops until the browser round-trip is done again. That is
   * worth one question. `busyKey` then names the action while it runs, so the
   * button spins and a second tap cannot start a second sign-out.
   */
  const { busyKey, run } = useBusyAction();
  const [confirm, setConfirm] = useState<null | {
    title: string;
    body: string;
    label: string;
    action: () => void;
  }>(null);

  const signOutAniList = useCallback(() => {
    void run('anilist-out', async () => {
      // No local `setViewer(null)`. `completeSignOut` drops the cache key and
      // publishes the change, so this screen's `useViewer` returns null on the
      // next render — which is also what makes every OTHER screen showing this
      // account update.
      try {
        await completeSignOut();
        setMsg(null);
      } catch (e) {
        // Still signed in, and saying so is the whole point: the token is on the
        // device whatever this screen's state says.
        setMsg(e instanceof Error ? e.message : 'Sign out failed');
      }
    });
  }, [run]);

  const signOutDiscord = useCallback(() => {
    void run('discord-out', async () => {
      // The neutral presence frame is best-effort. It USED to be awaited
      // unguarded, so a Discord hiccup on that one network call threw,
      // `clearDiscordToken` never ran, and the screen reported nothing while the
      // user sat there still "logged in". A stale presence is cosmetic; holding
      // a token is not.
      await clearPresence(true).catch(() => {});
      await disconnectDiscord();
      await setPresenceEnabled(false);
      setDuser(null);
      setPresenceOn(false);
      setOauth(false);
      setMsg(null);
    });
  }, [run]);

  const switchDiscord = useCallback(() => {
    void run('discord-switch', async () => {
      await clearPresence(true).catch(() => {});
      await disconnectDiscord();
      await setPresenceEnabled(false);
      setDuser(null);
      setPresenceOn(false);
      setOauth(false);
      setMsg(null);
      pushOnce('/discord-login', { fresh: '1' });
    });
  }, [run]);

  // The shared entry. This screen used to hold its own `viewer` state and fetch it on
  // mount, which meant opening it straight after the account modal fired a second
  // request for a name that modal had just fetched — and a sign-out performed here
  // could not be seen by anything else that was already open.
  const { viewer } = useViewer();

  const refresh = useCallback(async () => {
    setChecking(true);
    try {
      const dtoken = await getDiscordToken();
      setDuser(dtoken ? await fetchDiscordUser(dtoken).catch(() => null) : null);
      setOauth(dtoken ? await isOAuthPresence() : false);
      if (dtoken) {
        // The same rule as the gateway host: a stored CHOICE wins, and only a
        // session with no choice at all is migrated to on. (`isPresenceEnabled`
        // alone cannot tell that apart — see `readPresenceChoice`.)
        if ((await readPresenceChoice()) === null) await setPresenceEnabled(true);
        setPresenceOn(await isPresenceEnabled());
      } else {
        setPresenceOn(false);
      }
    } catch {
      setDuser(null);
    } finally {
      setChecking(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh])
  );

  useEffect(() => {
    const unsub = subscribeGatewayStatus(setGw);
    return () => unsub();
  }, []);

  return (
    <SettingsPage title="Accounts">
      <SettingSection title="AniList">
        <SettingRow
          label={checking ? 'Checking…' : viewer ? viewer.name : 'Not logged in'}
          hint={viewer ? `ID ${viewer.id} — progress syncs to your list` : 'Log in to sync episode progress.'}
        >
          {/* The label already says "Checking…"; this is the same fact in the
              place the eye goes for the answer — the trailing column, where the
              button will be. */}
          {checking ? (
            <ActivityIndicator size="small" color={color.text.muted} />
          ) : viewer ? (
            <RowButton
              label="Log out"
              variant="danger"
              busy={busyKey === 'anilist-out'}
              onPress={() =>
                setConfirm({
                  title: 'Log out of AniList?',
                  body: 'Your list stays on AniList. This phone forgets the token and stops syncing until you log in again.',
                  label: 'Log out',
                  action: signOutAniList,
                })
              }
            />
          ) : (
            <RowButton
              label="Log in"
              variant="prominent"
              onPress={() => pushOnce('/login')}
            />
          )}
        </SettingRow>
      </SettingSection>

      <SettingSection title="Discord">
        <SettingRow
          label={duser ? (duser.global_name ?? duser.username) : 'Not logged in'}
          hint={duser ? 'Shows Watching status while you play.' : 'Log in to show what you watch.'}
        >
          {duser ? (
            <RowButton
              label="Log out"
              variant="danger"
              busy={busyKey === 'discord-out'}
              onPress={() =>
                setConfirm({
                  title: 'Log out of Discord?',
                  body: 'Miori removes the token from this phone and stops showing your status. Your Discord account is not changed.',
                  label: 'Log out',
                  action: signOutDiscord,
                })
              }
            />
          ) : (
            <RowButton
              label="Log in"
              variant="prominent"
              onPress={() => pushOnce('/discord-login')}
            />
          )}
        </SettingRow>
        {oauth && gw.authState === 'expired' && !duser ? (
          // The grant is dead (gateway 4004). There is nothing to toggle here,
          // so offer the one action that can help. Looks like a plain row so it
          // matches its neighbours.
          <SettingRow
            label="Discord sign-in expired"
            hint="Log in again to show your status."
          >
            <RowButton
              label="Log in again"
              variant="prominent"
              onPress={() => pushOnce('/discord-login')}
            />
          </SettingRow>
        ) : null}
        {/*
          THE ROWS ARRIVE, they do not blink in.

          The Discord token and the user behind it come from storage and then
          from the network on focus, so everything below the account row mounts
          a beat AFTER the screen is on display. Whoever is looking has already
          taken in a two-row card by then, so the extra rows would otherwise
          appear mid-glance — a jump in the one place the eye is resting. 180 ms
          of opacity costs nothing and reads as "that loaded" rather than "the
          screen redrew".
        */}
        {duser ? (
          <Animated.View entering={reduced ? undefined : FadeIn.duration(180)}>
            <>
            <SettingRow
              label="Rich presence"
              hint="Update Discord while watching."
              // The ROW owns the switch, so the whole tile toggles — see
              // `components/ui/settings.tsx`.
              toggle={{
                value: presenceOn,
                onChange: (on) => {
                  setPresenceOn(on);
                  void (async () => {
                    await setPresenceEnabled(on);
                    if (!on) await clearPresence(true);
                  })();
                },
              }}
            />
            {/*
              NO STATUS ROW (14 Dec).

              The selector only ever did one useful thing: write the account's
              own status through `PATCH /users/@me/settings-proto`. That write
              needs a user-settings scope the OAuth presence grant does not
              carry, so under the sanctioned login it could only ever move THIS
              session's dot — a control that looks account-wide and is not.
              The token path that could do it is off (see `LEGACY_TOKEN_LOGIN`),
              so the row is gone rather than left lying.

              The code is kept: `lib/presence/accountStatus.ts`,
              `gatewaySetStatus` and the `presence.status` setting all still
              exist, and the gateway still reads that setting for its OP3. Put
              this row back beside the Rich presence row once the token path
              returns, and the account-wide PATCH resumes with it.
            */}
            <SettingRow label="Gateway" hint={gatewayHint(gw)}>
              <GatewayBadge tone={gwTone} label={gwBadge.label} />
            </SettingRow>
            {/* `last` is set by hand here: this block is one child of
                `SettingSection`, so its clone reaches the WRAPPER, not the
                rows — without this the row under "Switch account" drew a
                hairline right on the card's bottom edge. */}
            <SettingRow
              label="Switch account"
              hint="Wipe this account and log in as someone else."
              last
            >
              <RowButton
                label="Switch"
                variant="neutral"
                busy={busyKey === 'discord-switch'}
                onPress={() =>
                  setConfirm({
                    title: 'Switch Discord account?',
                    body: 'The current account is disconnected first, then Discord opens to connect another one.',
                    label: 'Switch',
                    action: switchDiscord,
                  })
                }
              />
            </SettingRow>
            </>
          </Animated.View>
        ) : null}
      </SettingSection>

      {/* A FAILURE, so it is drawn as one. This line used to be muted grey — the
          same colour as every hint on the page — which made the one sentence
          that matters ("still signed in") the easiest thing on the screen to
          miss. The plate says "something did not happen" before the words do. */}
      {confirm ? (
        <ConfirmDialog
          visible
          danger
          title={confirm.title}
          body={confirm.body}
          confirmLabel={confirm.label}
          busy={busyKey != null}
          onConfirm={() => {
            const action = confirm.action;
            setConfirm(null);
            action();
          }}
          onCancel={() => setConfirm(null)}
        />
      ) : null}

      {msg ? (
        <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.sm }}>
          <View
            style={{
              backgroundColor: 'rgba(248,113,113,0.12)',
              borderRadius: 12,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
            }}
          >
            <Text style={{ color: color.status.danger, fontSize: 13, fontFamily: font.medium }}>
              {msg}
            </Text>
          </View>
        </View>
      ) : null}
    </SettingsPage>
  );
}

/**
 * The Gateway state word, with its colour CROSSFADED between states.
 *
 * The badge used to swap red → amber → green on the frame the status changed,
 * which is a step change in the brightest thing on the row and reads as a flash
 * on an otherwise quiet screen. 220 ms of colour interpolation on the UI thread
 * makes the connection look like it MOVED between states rather than like the
 * screen redrew. Same reasoning, and the same rate, as `SegmentOption` in
 * `components/ui/settings`.
 *
 * The index is the tone, so the fade always travels in the same direction: red
 * (off) → amber (connecting) → green (ready).
 */
function GatewayBadge({
  tone,
  label,
}: {
  tone: 'off' | 'connecting' | 'ready';
  label: string;
}) {
  const index = tone === 'ready' ? 2 : tone === 'connecting' ? 1 : 0;
  const at = useSharedValue(index);

  useEffect(() => {
    at.value = withTiming(index, { duration: 220 });
  }, [index, at]);

  const ink = useAnimatedStyle(() => ({
    color: interpolateColor(at.value, [0, 1, 2], ['#f87171', '#fbbf24', '#4ade80']),
  }));

  return (
    <Animated.Text style={[{ fontSize: 13, fontFamily: font.semibold }, ink]}>
      {label}
    </Animated.Text>
  );
}
