import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';
import { useTheme } from '@/lib/ui/useTheme';
import { font, spacing } from '@/lib/ui/tokens';
import { RowButton, SettingRow, SettingSection } from '@/components/ui/settings';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useBusyAction } from '@/lib/ui/useBusyAction';
import { SettingsPage } from '@/components/settings/SettingsPage';
import { gatewayStatus, type GatewayStatus } from '@/lib/presence/discord';
import { clearCache, queryClient } from '@/lib/query/client';
import { removePersistedCache } from '@/lib/query/persister';
import {
  clearKitsuEpisodeCache,
  kitsuRateStatus,
  type KitsuRateStatus,
} from '@/lib/media/kitsuEpisodes';
import { clearKitsuArtCache } from '@/lib/media/kitsuArt';
import { anizipRateStatus, clearAniZipEpisodeCache } from '@/lib/media/anizipEpisodes';
import { clearPresenceArtCache } from '@/lib/presence/art';
import {
  clearCrashJournal,
  readCrashJournal,
  type CrashEntry,
} from '@/lib/diagnostics/crashLog';

import { budgetStatus, type BudgetStatus } from '@/lib/net/gql';

/**
 * One line describing a crash: when, which hook, where, and which build.
 *
 * The build is the part a report needs and the part a user cannot look up:
 * "it crashed" on v1.1.0 and on a preview build are different bugs, and the
 * runtime line is what separates a device-specific decoder failure from a
 * logic error.
 */
const KIND_LABEL: Record<CrashEntry['kind'], string> = {
  render: 'render',
  fatal: 'fatal',
  freeze: 'freeze',
};

function describeCrash(c: CrashEntry): string {
  const at = new Date(c.at);
  const when = `${at.toLocaleDateString()} ${at.toLocaleTimeString()}`;
  const where = c.route ?? 'no route';
  return `${KIND_LABEL[c.kind]} · ${when} · ${where} · v${c.version} · ${c.runtime}`;
}

export default function DataSettings() {
  const { color } = useTheme();
  const [gw, setGw] = useState<GatewayStatus | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [budget, setBudget] = useState<BudgetStatus | null>(null);
  const [kitsu, setKitsu] = useState<KitsuRateStatus | null>(null);
  const [anizip, setAnizip] = useState<KitsuRateStatus | null>(null);
  const [crashes, setCrashes] = useState<CrashEntry[] | null>(null);

  /**
   * The crash journal, read once per focus rather than in the per-second tick
   * beside it: it only changes when something has already gone wrong, and a
   * disk read every second for a list that cannot move is exactly the kind of
   * background cost this screen is written to avoid.
   */
  useFocusEffect(
    useCallback(() => {
      let live = true;
      void readCrashJournal().then((list) => {
        if (live) setCrashes(list);
      });
      return () => {
        live = false;
      };
    }, [])
  );

  const clearCrashes = useCallback(async () => {
    await clearCrashJournal();
    setCrashes([]);
  }, []);

  /**
   * A TRACKER, NOT A SNAPSHOT — and the difference is the whole point of the
   * panel. This used to read the budget once on focus, which meant "24 of 24
   * left" still said 24 while four screens were fetching and one was waiting
   * for a slot. A rolling minute is only meaningful if it moves, so it ticks
   * once a second while the screen is focused and stops the moment it is not:
   * a module-level interval would run in a backgrounded app forever, which is
   * the exact kind of thing this codebase avoids everywhere else.
   *
   * One second is the resolution the window itself has. Both providers are
   * rate-limited per minute, so a finer tick would only redraw the same
   * numbers, and a coarser one would hide the wait that a screen is sitting
   * in.
   */
  useFocusEffect(
    useCallback(() => {
      const tick = () => {
        setGw(gatewayStatus());
        setBudget(budgetStatus());
        setKitsu(kitsuRateStatus());
        setAnizip(anizipRateStatus());
      };
      tick();
      const timer = setInterval(tick, 1000);
      return () => clearInterval(timer);
    }, [])
  );

  async function clearByPrefix(prefix: string, label: string) {
    try {
      const keys = await AsyncStorage.getAllKeys();
      const mine = keys.filter((k) => k.startsWith(prefix));
      if (mine.length) await AsyncStorage.multiRemove(mine);
      setMsg(`${label}: cleared ${mine.length}`);
    } catch {
      setMsg(`${label}: failed`);
    }
  }

  /**
   * CLEAR EVERY CACHE THE APP NOW HAS.
   *
   * Worth being explicit about what this button wipes, because the answer changed
   * when the data layer moved to a persisted query cache. There is now a real
   * cache of AniList responses on disk, so the app's next launch paints from it
   * instantly instead of showing skeletons. Clearing it is the way to answer
   * "is this thing actually broken, or am I looking at a cached response?" —
   * which is a question worth being able to ask.
   *
   * The image caches are included because they are the largest thing on disk and
   * the most likely thing to have gone wrong. AniList's own images are keyed by
   * URL and expiring is AniList's business, so these clear instantly and refill.
   */
  const clearEverything = useCallback(async () => {
    try {
      clearCache();
      await removePersistedCache();
      // `miori:kitsu` (the hero's poster map) is deliberately NOT cleared. The
      // hero no longer resolves Kitsu posters, so nothing reads or writes that
      // key — but installs that ran the old hero still have mappings on disk.
      // They are inert and tiny, and this button is about making the NEXT launch
      // fetch from scratch, so leaving them is the honest behaviour.
      //
      // `miori:kitsu-episodes` IS cleared, because that one is live: it is what
      // fills in episode artwork and titles, so leaving it would mean "clear
      // everything" did not.
      await clearKitsuEpisodeCache();
      // ani.zip is the second episode-art provider; clear it with Kitsu so
      // "everything" really means everything.
      await clearAniZipEpisodeCache();
      // The hero's poster map is the other live Kitsu cache; leaving it would
      // mean "clear everything" kept the largest art on the device.
      await clearKitsuArtCache();
      await clearPresenceArtCache();
      await Promise.all([Image.clearMemoryCache(), Image.clearDiskCache()]);
      setMsg('All caches cleared. Next launch will fetch everything again.');
      setBudget(budgetStatus());
      setKitsu(kitsuRateStatus());
      setAnizip(anizipRateStatus());
    } catch {
      setMsg('Failed to clear caches');
    }
  }, []);

  /**
   * BOTH CLEAR ROWS ASK FIRST. "Clear" here deletes real data — watch positions
   * are the only record of where someone is in an episode, and the cache is what
   * makes the app open instantly. One tap should not undo either, and the row's
   * label is a word away from its neighbour's.
   */
  const { busyKey, run } = useBusyAction();
  const [confirm, setConfirm] = useState<null | {
    title: string;
    body: string;
    label: string;
    action: () => void;
  }>(null);

  const clearResume = () => {
    void run('resume', () => clearByPrefix('miori:pos:', 'Resume'));
  };

  return (
    <SettingsPage title="Storage & Data">
      {/* One section, two things a person can clear: what the phone remembers
          about playback, and what it has downloaded. They used to sit under
          separate headings, which left "Storage" holding a single row after the
          presence-artwork cache was removed. */}
      <SettingSection title="On this phone">
        <SettingRow label="Resume positions" hint="Per-episode watch progress saved on this phone.">
          <RowButton
            label="Clear"
            variant="danger"
            busy={busyKey === 'resume'}
            onPress={() =>
              setConfirm({
                title: 'Clear resume positions?',
                body: 'Every episode goes back to 0:00. Nothing else on the phone is touched.',
                label: 'Clear',
                action: clearResume,
              })
            }
          />
        </SettingRow>
        <SettingRow
          label="Cached data"
          hint="AniList responses, episode artwork and poster bitmaps. Clearing this makes the next launch fetch from scratch instead of painting from disk."
        >
          <RowButton
            label="Clear"
            variant="danger"
            busy={busyKey === 'cached'}
            onPress={() =>
              setConfirm({
                title: 'Clear cached data?',
                body: 'AniList responses, episode artwork and poster images are deleted. The next launch downloads them again, which is slower once.',
                label: 'Clear',
                action: () => void run('cached', clearEverything),
              })
            }
          />
        </SettingRow>
      </SettingSection>

      <SettingSection title="Diagnostics">
        <SettingRow
          label="AniList requests"
          hint={
            budget == null
              ? 'Requests spent in the last minute.'
              : `${budget.used} of ${budget.limit} spent in the last minute · ` +
                (budget.nextSlotMs > 0
                  ? `next slot in ${Math.ceil(budget.nextSlotMs / 1000)}s.`
                  : 'room to send now.') +
                ` ${queryClient.getQueryCache().getAll().length} responses cached.`
          }
        >
          <Text style={{ color: color.text.secondary, fontSize: 15, fontFamily: font.semibold }}>
            {budget == null ? '—' : `${budget.remaining} left`}
          </Text>
        </SettingRow>
        <SettingRow
          label="Kitsu requests"
          hint={
            kitsu == null
              ? 'Episode artwork and titles, paced to Kitsu’s limit.'
              : kitsu.pausedForMs > 0
                ? `Rate limited. Paused for ${Math.ceil(kitsu.pausedForMs / 1000)}s — episode rows show the number chip until then, which is the same thing they show before any artwork arrives.`
                : `${kitsu.usedInWindow} in the last minute. ${kitsu.titles} titles known, ${kitsu.withArt} of ${kitsu.rows} rows have art. Last: ${kitsu.last}.`
          }
        >
          <Text style={{ color: color.text.secondary, fontSize: 15, fontFamily: font.semibold }}>
            {kitsu == null ? '—' : kitsu.pausedForMs > 0 ? 'paused' : `${kitsu.usedInWindow}/min`}
          </Text>
        </SettingRow>
        <SettingRow
          label="ani.zip requests"
          hint={
            anizip == null
              ? 'Episode still fallback when Kitsu has none, cached for a day.'
              : anizip.pausedForMs > 0
                ? `Rate limited. Paused for ${Math.ceil(anizip.pausedForMs / 1000)}s — rows keep the Kitsu art or the number chip until then.`
                : `${anizip.usedInWindow} in the last minute. ${anizip.titles} titles known, ${anizip.withArt} of ${anizip.rows} rows have art. Last: ${anizip.last}.`
          }
        >
          <Text style={{ color: color.text.secondary, fontSize: 15, fontFamily: font.semibold }}>
            {anizip == null ? '—' : anizip.pausedForMs > 0 ? 'paused' : `${anizip.usedInWindow}/min`}
          </Text>
        </SettingRow>
        <SettingRow
          label="Last crash"
          hint={
            crashes == null
              ? 'Unexpected errors recorded on this phone.'
              : crashes.length === 0
                ? 'Nothing recorded. An error a screen threw, a freeze of the drawing thread, and a player call that never returned are all written here — a native crash or a hardware decoder failure is not JavaScript, so those only show in adb logcat.'
                : `${describeCrash(crashes[0])}. Written by the app itself, so it is readable without a cable — and the stack is below.`
          }
        >
          <RowButton
            label={crashes && crashes.length > 0 ? 'Clear' : 'None'}
            variant="danger"
            disabled={!crashes || crashes.length === 0}
            busy={busyKey === 'crashes'}
            onPress={() => void run('crashes', clearCrashes)}
          />
        </SettingRow>
        {crashes && crashes.length > 0 ? (
          <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.md }}>
            {/* The newest failure only, and only its own message and stack:
                a list of ten stacks is a wall of text, and the one that
                matters is the one that just happened. */}
            <Text
              style={{ color: color.text.primary, fontSize: 12, fontFamily: font.medium, lineHeight: 16 }}
            >
              {`${crashes[0].kind === 'render' ? 'Render error' : crashes[0].kind === 'freeze' ? 'Freeze' : 'App error'}: ${crashes[0].message}`}
            </Text>
            {crashes[0].stack ? (
              <Text
                numberOfLines={12}
                style={{
                  color: color.text.muted,
                  fontSize: 10,
                  lineHeight: 14,
                  fontFamily: font.mono,
                  marginTop: spacing.xs,
                }}
              >
                {crashes[0].stack}
              </Text>
            ) : null}
            {crashes.length > 1 ? (
              <Text style={{ color: color.text.muted, fontSize: 11, fontFamily: font.medium, marginTop: spacing.xs }}>
                {`${crashes.length - 1} earlier ${crashes.length === 2 ? 'failure' : 'failures'} on this phone.`}
              </Text>
            ) : null}
          </View>
        ) : null}
        <SettingRow
          label={gw?.ready ? 'Socket online' : `Socket ${gw?.phase ?? 'idle'}`}
          hint={
            gw?.lastCode != null
              ? `code ${gw.lastCode}${gw.lastError ? ` ${gw.lastError}` : ''}`
              : 'Presence socket state.'
          }
        >
          <RowButton
            label="Test"
            variant="neutral"
            onPress={() => {
              void (async () => {
                const { updateBrowsing } = await import('@/lib/presence/discord');
                await updateBrowsing('Presence self-test');
                setTimeout(() => setGw(gatewayStatus()), 3000);
              })();
            }}
          />
        </SettingRow>
      </SettingSection>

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
          <Text style={{ color: color.text.muted, fontSize: 13, fontFamily: font.medium }}>{msg}</Text>
        </View>
      ) : null}
    </SettingsPage>
  );
}
