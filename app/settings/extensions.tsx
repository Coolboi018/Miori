// Extensions — one fixed official source list, always linked and automatic.
//
// The app talks to the official Miori-Extensions repository only. There is no
// add-repo input, no remove button and no per-source switch: the repo owner
// controls which sources exist, and every source this build can run is active.
// Launch sync and the Refresh button both use `refreshRepo`, so new, updated
// and removed manifests land in one place and the button is a real manual test.

import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/lib/ui/useTheme';
import { font, layout, radii, shadows, spacing } from '@/lib/ui/tokens';
import { AppIcon } from '@/components/ui/AppIcon';
import { BackPlate } from '@/components/settings/BackPlate';
import { RoundedPressable } from '@/components/ui/RoundedPressable';
import {
  getInstalledSources,
  getRepoStates,
  refreshRepo,
  repoName,
  type InstalledSourceInfo,
  type RepoSourceState,
  type RepoState,
} from '@/lib/extensions/registry';

/** Capability chips, in the order they are worth reading. */
const CAPS = [
  { key: 'subtitles', label: 'SUBS' },
  { key: 'skipMarkers', label: 'SKIP' },
  { key: 'thumbnails', label: 'ART' },
] as const;

const TINTS = ['#ff6b6b', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#ec4899', '#06b6d4'];

function tintFor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return TINTS[h % TINTS.length];
}

function initialFor(label: string): string {
  const ch = label.trim().charAt(0);
  return ch ? ch.toUpperCase() : '?';
}

function timeAgo(ts: number): string {
  if (!ts) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function SectionTitle({ children }: { children: string }) {
  const { color } = useTheme();
  return <Text style={[styles.sectionTitle, { color: color.text.muted }]}>{children.toUpperCase()}</Text>;
}

function CapabilityChips({ capabilities }: { capabilities: RepoSourceState['capabilities'] }) {
  const { color } = useTheme();
  const on = CAPS.filter((c) => capabilities?.[c.key]);
  if (!on.length) return null;
  return (
    <View style={styles.chipRow}>
      {on.map((c) => (
        <View
          key={c.key}
          style={[styles.chip, { backgroundColor: color.bg.elevated, borderColor: color.border.muted }]}
        >
          <Text style={[styles.chipText, { color: color.text.secondary }]}>{c.label}</Text>
        </View>
      ))}
    </View>
  );
}

function SourceAvatar({ id, label, size = 34 }: { id: string; label: string; size?: number }) {
  return (
    <View
      style={[
        styles.avatar,
        { width: size, height: size, borderRadius: size / 3.4, backgroundColor: tintFor(id) },
      ]}
    >
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(255,255,255,0.30)', 'rgba(255,255,255,0)']}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.75, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <Text style={[styles.avatarText, { fontSize: size * 0.44 }]}>{initialFor(label)}</Text>
    </View>
  );
}

function RefreshPlate({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  const { color } = useTheme();
  return (
    <RoundedPressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel="Refresh source catalogue"
      accessibilityState={{ busy, disabled: busy }}
      radius={20}
      pressScale={0.06}
      tint="rgba(255,255,255,0.16)"
      hitSlop={8}
      style={[
        styles.refreshPlate,
        { backgroundColor: color.accent.muted, borderColor: color.border.muted },
      ]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={color.text.primary} />
      ) : (
        <AppIcon name="refresh" size={18} color={color.text.primary} strokeWidth={2.25} />
      )}
    </RoundedPressable>
  );
}

export default function ExtensionsSettings() {
  const { color } = useTheme();
  const insets = useSafeAreaInsets();

  const [repos, setRepos] = useState<RepoState[]>(() => getRepoStates());
  const [installed, setInstalled] = useState<InstalledSourceInfo[]>(() => getInstalledSources());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [msgIsError, setMsgIsError] = useState(false);

  const refresh = useCallback(() => {
    setRepos(getRepoStates());
    setInstalled(getInstalledSources());
  }, []);

  // The launch sync can finish while this page is open; focus re-reads it.
  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh])
  );

  function say(text: string, isError = false) {
    setMsg(text);
    setMsgIsError(isError);
  }

  async function onRefresh() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const result = await refreshRepo();
      if (!result) {
        say('Could not reach the official source list. Check your connection and try again.', true);
      } else if (result.skipped.length) {
        say(skippedMessage(result.skipped), true);
      } else if (result.added.length || result.updated.length || result.removed.length) {
        const bits: string[] = [];
        if (result.added.length) bits.push(`${plural(result.added.length, 'new source')} added`);
        if (result.updated.length) bits.push(`${plural(result.updated.length, 'source')} updated`);
        if (result.removed.length) bits.push(`${plural(result.removed.length, 'source')} removed`);
        say(`${bits.join(', ')}.`);
      } else {
        say(`${result.name} is up to date.`);
      }
    } catch (e) {
      say((e as Error)?.message ?? String(e), true);
    } finally {
      setBusy(false);
      refresh();
    }
  }

  const repo = repos[0];
  const sources = repo?.sources ?? [];
  const lastCheckedAt = repo?.fetchedAt ?? 0;
  const runningCount = installed.length;
  const totalAvailable = sources.length;

  const refreshControl = (
    <RefreshControl
      refreshing={busy}
      onRefresh={() => {
        void onRefresh();
      }}
      enabled={!busy}
      tintColor={color.text.secondary}
      colors={[color.accent.base]}
      progressBackgroundColor={color.bg.surface}
    />
  );

  return (
    <View style={[styles.container, { backgroundColor: color.bg.primary }]}>
      <LinearGradient
        pointerEvents="none"
        colors={[color.accent.muted, 'transparent']}
        start={{ x: 0.1, y: 0 }}
        end={{ x: 0.9, y: 1 }}
        style={styles.glow}
      />

      <View style={[styles.header, { paddingTop: insets.top + spacing.lg }]}>
        <BackPlate label="Back to settings" />
        <View style={styles.headerText}>
          <Text style={[styles.title, { color: color.text.primary }]}>Extensions</Text>
          <Text style={[styles.subtitle, { color: color.text.muted }]} numberOfLines={1}>
            {runningCount} running · {totalAvailable} in official list
          </Text>
        </View>
        <RefreshPlate busy={busy} onPress={() => void onRefresh()} />
      </View>

      {msg ? (
        <View
          style={[
            styles.notice,
            {
              backgroundColor: color.bg.surface,
              borderColor: msgIsError ? color.status.danger : color.border.muted,
            },
          ]}
        >
          <View
            style={[
              styles.noticeDot,
              { backgroundColor: msgIsError ? color.status.danger : color.status.success },
            ]}
          />
          <Text
            style={[styles.noticeText, { color: msgIsError ? color.status.danger : color.text.secondary }]}
          >
            {msg}
          </Text>
        </View>
      ) : null}

      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.giant }}
        refreshControl={refreshControl}
      >
        <View style={[styles.hero, { borderColor: color.border.muted }]}>
          <LinearGradient
            colors={[color.bg.surfaceHover, color.bg.surface]}
            start={{ x: 0, y: 0 }}
            end={{ x: 0.85, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <View style={styles.heroRow}>
            <View style={styles.heroCopy}>
              <Text style={[styles.kicker, { color: color.text.muted }]}>OFFICIAL SOURCE LIST</Text>
              <Text style={[styles.heroCount, { color: color.text.primary }]}>
                {runningCount}
                <Text style={[styles.heroUnit, { color: color.text.muted }]}> running</Text>
              </Text>
              <Text style={[styles.heroMeta, { color: color.text.secondary }]}>
                {plural(totalAvailable, 'source')} from {repo?.name ?? 'Miori-Extensions'}
              </Text>
            </View>
            <View style={[styles.heroTile, { backgroundColor: color.accent.muted }]}>
              <AppIcon name="database" size={26} color={color.text.primary} strokeWidth={1.75} />
            </View>
          </View>

          <View style={[styles.heroFoot, { borderTopColor: color.border.muted }]}>
            <Pressable
              onPress={() => void onRefresh()}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="Refresh catalogue"
              style={({ pressed }) => [
                styles.primaryBtn,
                { backgroundColor: color.accent.base, opacity: busy ? 0.4 : pressed ? 0.7 : 1 },
              ]}
            >
              {busy ? (
                <ActivityIndicator size="small" color={color.bg.primary} />
              ) : (
                <AppIcon name="refresh" size={14} color={color.bg.primary} strokeWidth={2.6} />
              )}
              <Text style={[styles.primaryBtnText, { color: color.bg.primary }]}>
                {busy ? 'Refreshing…' : 'Refresh catalogue'}
              </Text>
            </Pressable>
            <Text style={[styles.heroStamp, { color: color.text.muted }]}>
              {lastCheckedAt ? `Checked ${timeAgo(lastCheckedAt)}` : 'Not checked yet'}
            </Text>
          </View>
        </View>

        <Text style={[styles.autoHint, { color: color.text.muted }]}>
          The official list updates automatically at launch. New sources turn on by themselves.
          Pull down or tap Refresh to fetch now.
        </Text>

        <SectionTitle>Official repository</SectionTitle>
        <View style={[styles.card, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}>
          <View style={styles.repoHeader}>
            <View style={[styles.repoIcon, { backgroundColor: color.accent.muted }]}>
              <AppIcon name="database" size={16} color={color.text.primary} />
            </View>
            <View style={styles.repoHeaderText}>
              <Text style={[styles.repoName, { color: color.text.primary }]} numberOfLines={1}>
                {repo?.name ?? repoName('Miori-Extensions')}
              </Text>
              <Text style={[styles.repoMeta, { color: color.text.muted }]} numberOfLines={1}>
                v{repo?.version ?? 0} · {timeAgo(lastCheckedAt)} · {plural(totalAvailable, 'source')}
              </Text>
            </View>
            <View style={[styles.fixedTag, { backgroundColor: color.accent.muted }]}>
              <Text style={[styles.fixedTagText, { color: color.text.secondary }]}>FIXED</Text>
            </View>
          </View>
          {repo?.changelog ? (
            <Text style={[styles.changelog, { color: color.text.muted }]}>{repo.changelog}</Text>
          ) : null}
        </View>

        <SectionTitle>Sources</SectionTitle>
        {sources.length === 0 ? (
          <View
            style={[styles.card, styles.emptyCard, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}
          >
            <View style={[styles.emptyIcon, { backgroundColor: color.accent.muted }]}>
              <AppIcon name="database" size={22} color={color.text.secondary} />
            </View>
            <Text style={[styles.emptyTitle, { color: color.text.primary }]}>No sources cached yet</Text>
            <Text style={[styles.emptyHint, { color: color.text.muted }]}>
              Tap Refresh catalogue to fetch the official list. If this device is offline, connect
              once and refresh again.
            </Text>
          </View>
        ) : (
          <View style={[styles.card, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}>
            {sources.map((s, i) => (
              <View key={s.id} style={[styles.sourceRow, i > 0 && styles.rowBorder]}>
                <SourceAvatar id={s.id} label={s.label} />
                <View style={styles.sourceText}>
                  <Text style={[styles.sourceLabel, { color: color.text.primary }]} numberOfLines={1}>
                    {s.label}
                  </Text>
                  <Text style={[styles.sourceMeta, { color: color.text.muted }]} numberOfLines={1}>
                    v{s.version}
                    {s.missing.length ? ` · needs a newer app` : ' · active'}
                  </Text>
                  <CapabilityChips capabilities={s.capabilities} />
                </View>
                {s.missing.length ? (
                  <Text style={[styles.sourceMeta, { color: color.text.muted }]}>Update app</Text>
                ) : (
                  <AppIcon name="check" size={15} color={color.status.success} strokeWidth={2.4} />
                )}
              </View>
            ))}
          </View>
        )}

        <Text style={[styles.footer, { color: color.text.muted }]}>
          Sources are fixed by the official repository and the app build. You cannot add or remove
          them here.
        </Text>
      </ScrollView>
    </View>
  );
}

function skippedMessage(skipped: { file: string; reason: string }[]): string {
  const newer = skipped.filter((s) => s.reason.startsWith('needs a newer app')).length;
  const unreadable = skipped.length - newer;
  const parts: string[] = [];
  if (newer) {
    parts.push(`${plural(newer, 'source')} ${newer === 1 ? 'needs' : 'need'} a newer app build`);
  }
  if (unreadable) {
    const broken = skipped.filter((s) => !s.reason.startsWith('needs a newer app'));
    const reasons = [...new Set(broken.map((s) => s.reason))].join(', ');
    const files = broken.map((s) => s.file).slice(0, 3).join(', ');
    parts.push(`${files || plural(unreadable, 'manifest')} could not be read (${reasons})`);
  }
  let text = `${parts.join(' · ')}.`;
  if (newer) {
    text += ` Update the app to get the new ${newer === 1 ? 'source' : 'sources'}.`;
  }
  if (unreadable) {
    const gone = skipped.some((s) => !s.reason.startsWith('needs a newer app') && s.reason === 'HTTP 404');
    text += gone
      ? ' The repository still lists a file it does not have — remove it from index.json.'
      : ' The cached copy is still in use. Refresh again to retry.';
  }
  return text;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  glow: { position: 'absolute', top: 0, left: 0, right: 0, height: 320 },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: layout.gutter,
    paddingBottom: spacing.sm,
  },
  headerText: { flex: 1, minWidth: 0 },
  title: { fontSize: 32, fontFamily: font.bold, letterSpacing: -0.8 },
  subtitle: { fontSize: 12, fontFamily: font.regular, marginTop: 1 },
  refreshPlate: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },

  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    marginHorizontal: layout.gutter,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  noticeDot: { width: 6, height: 6, borderRadius: 3, marginTop: 6 },
  noticeText: { flex: 1, fontSize: 12.5, fontFamily: font.medium, lineHeight: 18 },

  hero: {
    marginHorizontal: layout.gutter,
    marginTop: spacing.sm,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    ...shadows.sm,
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.lg,
  },
  heroCopy: { flex: 1, minWidth: 0 },
  kicker: { fontSize: 10, fontFamily: font.bold, letterSpacing: 1.4 },
  heroCount: { fontSize: 40, fontFamily: font.bold, letterSpacing: -1.2, lineHeight: 44, marginTop: 2 },
  heroUnit: { fontSize: 15, fontFamily: font.medium, letterSpacing: -0.2 },
  heroMeta: { fontSize: 12.5, fontFamily: font.regular, marginTop: 2 },
  heroTile: {
    width: 52,
    height: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  heroStamp: { flex: 1, textAlign: 'right', fontSize: 11, fontFamily: font.medium },

  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.full,
    minWidth: 84,
  },
  primaryBtnText: { fontSize: 13, fontFamily: font.semibold },

  autoHint: {
    marginHorizontal: layout.gutter + 4,
    marginTop: spacing.md,
    fontSize: 12,
    lineHeight: 17,
    fontFamily: font.regular,
  },

  sectionTitle: {
    fontSize: 11,
    fontFamily: font.bold,
    letterSpacing: 1.4,
    marginHorizontal: layout.gutter + 4,
    marginTop: spacing.xxl,
    marginBottom: spacing.sm,
  },
  card: {
    marginHorizontal: layout.gutter,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  emptyCard: { padding: spacing.lg, gap: spacing.xs, alignItems: 'flex-start' },
  emptyIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  emptyTitle: { fontSize: 15, fontFamily: font.semibold },
  emptyHint: { fontSize: 13, fontFamily: font.regular, lineHeight: 19 },

  repoHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  repoIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  repoHeaderText: { flex: 1, minWidth: 0 },
  repoName: { fontSize: 15, fontFamily: font.semibold },
  repoMeta: { fontSize: 11, fontFamily: font.medium, marginTop: 2 },
  fixedTag: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
  fixedTagText: { fontSize: 9, fontFamily: font.bold, letterSpacing: 0.8 },
  changelog: {
    fontSize: 12,
    lineHeight: 17,
    fontFamily: font.regular,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
  },

  sourceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  rowBorder: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(128,128,128,0.18)',
  },
  avatar: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarText: { color: '#ffffff', fontFamily: font.bold },
  sourceText: { flex: 1, minWidth: 0 },
  sourceLabel: { fontSize: 14, fontFamily: font.medium },
  sourceMeta: { fontSize: 11, fontFamily: font.regular, marginTop: 1 },

  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4 },
  chip: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: { fontSize: 8, fontFamily: font.bold, letterSpacing: 0.5 },

  footer: {
    fontSize: 11,
    fontFamily: font.regular,
    lineHeight: 16,
    textAlign: 'center',
    marginHorizontal: layout.gutter,
    marginTop: spacing.xl,
  },
});
