// Extensions — repositories as CATALOGUES, sources as INSTALLABLE items.
//
// The model this screen draws, in one line: a repository contributes sources,
// and only the installed ones run. That is why the page is two tabs — what is
// RUNNING (default) and what each repository OFFERS — instead of the old "paste
// a URL, everything appears" behaviour, which made adding a repo an all-or-
// nothing act and left the user unable to see what they had just added.
//
// REFRESH IS FIRST-CLASS. A catalogue changes on someone else's GitHub without
// telling the phone, and the launch sweep is deliberately quiet (auto-update is
// a preference). So the page owns a manual refresh in two places — the header
// plate and the hero button — plus pull-to-refresh on both tabs. All three run
// `refreshRepo`, which fetches AND commits, so a source added upstream is on
// this page when the spinner stops. Install state is not touched: a new
// manifest arrives as available, never silently enabled.
//
// WHY THIS SCREEN DOES NOT USE `SettingsPage`. That wrapper owns one ScrollView,
// which cannot carry a pinned tab strip without leaning on
// `stickyHeaderIndices` (index-fragile, and it shares one scroll offset between
// two lists of very different length — switching from a long Sources list to a
// short Installed one clamps the offset and lands you at the tail of the new
// tab). Owning the layout here gives a strip that never scrolls away and one
// fresh scroll area per tab, which is what makes the switch feel like a page
// change rather than a jump cut.
//
// NOTHING SCROLLS INSIDE THE SCROLLVIEW. The old screen put a maxHeight-limited
// `ScrollView` around the repository list, which on Android is a vertical
// scroller inside a vertical scroller and does not scroll at all
// (`nestedScrollEnabled` is not the fix — see progress.md). Repo cards and the
// preview list are plain maps; the tab's own ScrollView carries them.
//
// THE LOOK IS STATIC STACKING, NOT ANIMATION. One gradient wash behind the
// header, cards with a real hairline and a larger radius, a lit icon tile, and
// a type scale with three clearly different sizes — the same treatment the
// settings index uses (and for the same reason: a page people open often should
// paint on the first frame). Only the refresh spinner animates.

import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/lib/ui/useTheme';
import { font, layout, radii, shadows, spacing } from '@/lib/ui/tokens';
import { SettingRow, SettingSection, SettingSwitch } from '@/components/ui/settings';
import { AppIcon } from '@/components/ui/AppIcon';
import { BackPlate } from '@/components/settings/BackPlate';
import { RoundedPressable } from '@/components/ui/RoundedPressable';
import { useSetting, useSetSetting } from '@/lib/settings/useSetting';
import {
  getInstalledSources,
  getRepoStates,
  installPreview,
  previewRepo,
  refreshRepo,
  removeRepo,
  repoName,
  setRepoSources,
  type InstalledSourceInfo,
  type RepoPreview,
  type RepoSourceState,
  type RepoState,
} from '@/lib/extensions/registry';

type TabKey = 'installed' | 'sources';

/** Capability chips, in the order they are worth reading. */
const CAPS = [
  { key: 'subtitles', label: 'SUBS' },
  { key: 'skipMarkers', label: 'SKIP' },
  { key: 'thumbnails', label: 'ART' },
  { key: 'dub', label: 'DUB' },
] as const;

/** Tile colours for source avatars — the same saturated-literal treatment the
 *  settings index uses for its category tiles. */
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

/** Short, non-ticking relative time. The page re-renders on every action, which
 *  is often enough — a date that updates itself would be a timer on a settings
 *  page for no decision it changes. */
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

/** A rounded, tinted source tile with the same top-left light wash the settings
 *  index gives its category tiles. `size` is 34 in a row, 32 in a repo header. */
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

/** The 40pt refresh plate shared by the header. `busy` swaps the glyph for the
 *  page's only animation; the plate does not grow, so the header never shifts. */
function RefreshPlate({
  busy,
  disabled,
  onPress,
}: {
  busy: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { color } = useTheme();
  return (
    <RoundedPressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel="Refresh source catalogue"
      accessibilityState={{ busy, disabled: disabled || busy }}
      radius={20}
      pressScale={0.06}
      tint="rgba(255,255,255,0.16)"
      hitSlop={8}
      style={[
        styles.refreshPlate,
        {
          backgroundColor: color.accent.muted,
          borderColor: color.border.muted,
          opacity: disabled ? 0.4 : 1,
        },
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

  const repoUrls = useSetting('extensions.repoUrls') ?? [];
  const autoUpdate = useSetting('extensions.autoUpdate');
  const setSetting = useSetSetting();

  const [tab, setTab] = useState<TabKey>('installed');
  const [repos, setRepos] = useState<RepoState[]>(() => getRepoStates());
  const [installed, setInstalled] = useState<InstalledSourceInfo[]>(() => getInstalledSources());
  const [draft, setDraft] = useState('');
  const [preview, setPreview] = useState<RepoPreview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [msgIsError, setMsgIsError] = useState(false);

  const refresh = useCallback(() => {
    setRepos(getRepoStates());
    setInstalled(getInstalledSources());
  }, []);

  // Derived from the repository records, not a page-local clock. A per-repo
  // refresh, a pull-to-refresh and the launch sweep are all one fact — "when did
  // this catalogue last answer" — so the hero cannot say "Not checked yet"
  // above a repo card that says "2m ago".
  const lastCheckedAt = repos.reduce((t, r) => Math.max(t, r.fetchedAt), 0);

  // The launch sweep can finish while this page is open, and a repo added on
  // another screen must appear here too — focus is the natural sync point.
  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh])
  );

  function say(text: string, isError = false) {
    setMsg(text);
    setMsgIsError(isError);
  }

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      say((e as Error)?.message ?? String(e), true);
    } finally {
      setBusy(null);
      refresh();
    }
  }

  // --- Refresh -------------------------------------------------------------

  /** Fetch every repository and COMMIT what came back. Repos are walked one at a
   *  time on purpose: each step writes the cache, and two concurrent writers on
   *  one file is a race for no gain at two or three repositories. */
  async function onRefresh() {
    if (busy) return;
    if (!repoUrls.length) {
      say('Add a repository first — there is nothing to fetch.', true);
      return;
    }
    await run('refresh', async () => {
      let added = 0;
      let updated = 0;
      let removed = 0;
      const failed: string[] = [];
      // Manifests that came back broken are reported here too. The page used to
      // drop them on this path while the per-repo button showed them, so the two
      // refresh buttons gave different answers about the same catalogue.
      const skipped: { file: string; reason: string }[] = [];
      for (const url of repoUrls) {
        try {
          const result = await refreshRepo(url);
          if (!result) {
            failed.push(repoName(url));
            continue;
          }
          added += result.added.length;
          updated += result.updated.length;
          removed += result.removed.length;
          skipped.push(...result.skipped);
        } catch {
          failed.push(repoName(url));
        }
      }
      if (failed.length) {
        say(
          `Could not reach ${failed.join(', ')}.` +
            (added || updated ? ` Saved ${plural(added + updated, 'change')}.` : ''),
          true
        );
      } else if (skipped.length) {
        say(skippedMessage(skipped), true);
      } else if (added || updated || removed) {
        // A new source is installed and running the moment it arrives, so the
        // sentence says so instead of telling the user to go and switch it on.
        const bits: string[] = [];
        if (added) bits.push(`${plural(added, 'new source')} added`);
        if (updated) bits.push(`${plural(updated, 'source')} updated`);
        if (removed) bits.push(`${plural(removed, 'source')} removed`);
        say(`${bits.join(', ')}.`);
      } else {
        say('Catalogue is already up to date.');
      }
    });
  }

  async function onRefreshRepo(repo: RepoState) {
    if (busy) return;
    await run(`refresh:${repo.url}`, async () => {
      const result = await refreshRepo(repo.url);
      if (!result) {
        say(`Could not reach ${repo.name} — no readable catalogue at that address.`, true);
      } else if (result.skipped.length) {
        say(skippedMessage(result.skipped, repo.name), true);
      } else if (result.added.length || result.removed.length) {
        const bits: string[] = [];
        if (result.added.length) bits.push(`${plural(result.added.length, 'new source')} added`);
        if (result.updated.length) bits.push(`${plural(result.updated.length, 'source')} updated`);
        if (result.removed.length) bits.push(`${plural(result.removed.length, 'source')} removed`);
        say(`${bits.join(', ')} in ${repo.name}.`);
      } else if (result.updated.length) {
        say(`${plural(result.updated.length, 'source')} updated in ${repo.name}.`);
      } else {
        say(`${repo.name} is up to date.`);
      }
    });
  }

  // --- Add flow ------------------------------------------------------------

  async function onPreview() {
    const url = draft.trim();
    if (!url) return;
    if (repoUrls.includes(url)) {
      say('That repository is already added — install its other sources below.', true);
      return;
    }
    await run('preview', async () => {
      const p = await previewRepo(url);
      setPreview(p);
      setSelected(p.sources.map((s) => s.id));
      if (!p.sources.length) say('That repository has no readable sources yet.', true);
      else if (p.skipped.length) say(skippedMessage(p.skipped), true);
    });
  }

  async function onInstall(ids: string[]) {
    if (!preview) return;
    const name = repoName(preview.base);
    await run('install', async () => {
      await installPreview(preview, ids);
      say(
        ids.length === 0
          ? `Added ${name} with no sources installed.`
          : `Installed ${plural(ids.length, 'source')} from ${name}.`
      );
      setPreview(null);
      setSelected([]);
      setDraft('');
      // Installing is an outcome worth seeing: land on the list it changed.
      // "Add repository only" stays put, because nothing was installed.
      if (ids.length) setTab('installed');
    });
  }

  function toggleSelected(id: string) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  // --- Install / uninstall on an added repo --------------------------------

  function applyInstalled(url: string, repo: RepoState, id: string, next: boolean) {
    const ids = repo.sources
      .filter((s) => (s.id === id ? next : s.installed))
      .map((s) => s.id);
    setRepoSources(url, ids);
    refresh();
  }

  function setAllForRepo(url: string, repo: RepoState, next: boolean) {
    setRepoSources(url, next ? repo.sources.map((s) => s.id) : []);
    refresh();
  }

  /** The installed list is the cross-repo view, so uninstalling from it has to
   *  resolve the source back to the repo that owns it. */
  function uninstall(source: InstalledSourceInfo) {
    const repo = repos.find((r) => r.url === source.repoUrl);
    if (!repo) return;
    applyInstalled(repo.url, repo, source.id, false);
  }

  const busyAny = busy !== null;
  const refreshing = busy === 'refresh';
  const totalAvailable = repos.reduce((n, r) => n + r.sources.length, 0);

  const tabs: { key: TabKey; label: string; count: number }[] = [
    { key: 'installed', label: 'Installed', count: installed.length },
    { key: 'sources', label: 'Sources', count: totalAvailable },
  ];

  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={() => {
        void onRefresh();
      }}
      enabled={!busyAny}
      tintColor={color.text.secondary}
      colors={[color.accent.base]}
      progressBackgroundColor={color.bg.surface}
    />
  );

  return (
    <View style={[styles.container, { backgroundColor: color.bg.primary }]}>
      {/* One static wash behind the header and hero — depth without a blur (the
          tint path of `expo-blur` is the low-end killer; see NavBar). */}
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
            {installed.length} running · {totalAvailable} in catalogue
          </Text>
        </View>
        <RefreshPlate
          busy={refreshing}
          disabled={busyAny || repoUrls.length === 0}
          onPress={() => {
            void onRefresh();
          }}
        />
      </View>

      {/* The strip. Counts ride the segments so the page answers "how many do I
          run, how many exist" before a single tap. */}
      <View style={styles.tabWrap}>
        <View
          style={[styles.tabs, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}
        >
          {tabs.map((t) => {
            const active = t.key === tab;
            return (
              <Pressable
                key={t.key}
                onPress={() => setTab(t.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.tab,
                  active && { backgroundColor: color.accent.base },
                  { opacity: pressed && !active ? 0.6 : 1 },
                ]}
              >
                <Text
                  style={[styles.tabLabel, { color: active ? color.bg.primary : color.text.secondary }]}
                >
                  {t.label}
                </Text>
                <View
                  style={[
                    styles.tabBadge,
                    active
                      ? { backgroundColor: 'rgba(128,128,128,0.28)' }
                      : { backgroundColor: color.accent.muted },
                  ]}
                >
                  <Text
                    style={[styles.tabBadgeText, { color: active ? color.bg.primary : color.text.muted }]}
                  >
                    {t.count}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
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

      {tab === 'installed' ? (
        <ScrollView
          contentContainerStyle={{ paddingBottom: insets.bottom + spacing.giant }}
          refreshControl={refreshControl}
        >
          {/* Hero — what the tab is about, plus the action that keeps it honest. */}
          <View style={[styles.hero, { borderColor: color.border.muted }]}>
            <LinearGradient
              colors={[color.bg.surfaceHover, color.bg.surface]}
              start={{ x: 0, y: 0 }}
              end={{ x: 0.85, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
            <View style={styles.heroRow}>
              <View style={styles.heroCopy}>
                <Text style={[styles.kicker, { color: color.text.muted }]}>SOURCE LIBRARY</Text>
                <Text style={[styles.heroCount, { color: color.text.primary }]}>
                  {installed.length}
                  <Text style={[styles.heroUnit, { color: color.text.muted }]}> running</Text>
                </Text>
                <Text style={[styles.heroMeta, { color: color.text.secondary }]}>
                  {plural(totalAvailable, 'source')} across {plural(repoUrls.length, 'repository', 'repositories')}
                </Text>
              </View>
              <View style={[styles.heroTile, { backgroundColor: color.accent.muted }]}>
                <AppIcon name="database" size={26} color={color.text.primary} strokeWidth={1.75} />
              </View>
            </View>

            <View style={[styles.heroFoot, { borderTopColor: color.border.muted }]}>
              <Pressable
                onPress={() => {
                  void onRefresh();
                }}
                disabled={busyAny || repoUrls.length === 0}
                accessibilityRole="button"
                accessibilityLabel="Refresh catalogue"
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: color.accent.base,
                    opacity: busyAny || repoUrls.length === 0 ? 0.4 : pressed ? 0.7 : 1,
                  },
                ]}
              >
                {refreshing ? (
                  <ActivityIndicator size="small" color={color.bg.primary} />
                ) : (
                  <AppIcon name="refresh" size={14} color={color.bg.primary} strokeWidth={2.6} />
                )}
                <Text style={[styles.primaryBtnText, { color: color.bg.primary }]}>
                  {refreshing ? 'Refreshing…' : 'Refresh catalogue'}
                </Text>
              </Pressable>
              <Text style={[styles.heroStamp, { color: color.text.muted }]}>
                {lastCheckedAt ? `Checked ${timeAgo(lastCheckedAt)}` : 'Not checked yet'}
              </Text>
            </View>
          </View>

          {installed.length === 0 ? (
            <View style={[styles.card, styles.emptyCard, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}>
              <View style={[styles.emptyIcon, { backgroundColor: color.accent.muted }]}>
                <AppIcon name="database" size={22} color={color.text.secondary} />
              </View>
              <Text style={[styles.emptyTitle, { color: color.text.primary }]}>
                No sources installed
              </Text>
              <Text style={[styles.emptyHint, { color: color.text.muted }]}>
                A repository is a catalogue. Open Sources, pick one, and install what you want —
                only installed sources are used when you play an episode.
              </Text>
              <Pressable
                onPress={() => setTab('sources')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.outlineBtn,
                  { borderColor: color.border.strong, opacity: pressed ? 0.6 : 1 },
                ]}
              >
                <Text style={[styles.outlineBtnText, { color: color.text.secondary }]}>
                  Browse sources
                </Text>
              </Pressable>
            </View>
          ) : (
            <View style={[styles.card, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}>
              {installed.map((s, i) => (
                <View key={s.id} style={[styles.sourceRow, i > 0 && styles.rowBorder]}>
                  <SourceAvatar id={s.id} label={s.label} />
                  <View style={styles.sourceText}>
                    <Text style={[styles.sourceLabel, { color: color.text.primary }]} numberOfLines={1}>
                      {s.label}
                    </Text>
                    <Text style={[styles.sourceMeta, { color: color.text.muted }]} numberOfLines={1}>
                      v{s.version}
                      {s.repoUrl ? ` · ${repoName(s.repoUrl)}` : ' · built in'}
                    </Text>
                    <CapabilityChips capabilities={s.capabilities} />
                  </View>
                  {/* A source with no repository is one of the two the app
                      ships itself. It is always on, so there is nothing to
                      toggle — a switch here would be a dead control. */}
                  {s.repoUrl ? <SettingSwitch value onValueChange={() => uninstall(s)} /> : null}
                </View>
              ))}
            </View>
          )}

          <SettingSection title="Updates">
            <SettingRow
              label="Automatic updates"
              hint="Check a few seconds after launch and install new source versions."
              toggle={{
                value: autoUpdate,
                onChange: (v) => setSetting('extensions.autoUpdate', v),
              }}
            />
          </SettingSection>

          <Text style={[styles.footer, { color: color.text.muted }]}>
            Source recipes are data — the engines that run them ship with the app.
          </Text>
        </ScrollView>
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingBottom: insets.bottom + spacing.giant }}
          refreshControl={refreshControl}
        >
          {/* Add — paste, see what is in it, choose. First, because adding is
              what this tab is for when it is empty. */}
          <SectionTitle>Add repository</SectionTitle>
          <View style={[styles.card, styles.addCard, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}>
            <Text style={[styles.addHint, { color: color.text.muted }]}>
              A GitHub link (or a raw base URL) whose <Text style={styles.mono}>index.json</Text>{' '}
              lists its sources. GitHub links are converted automatically.
            </Text>
            <View style={styles.inputRow}>
              <View
                style={[
                  styles.inputWrap,
                  { backgroundColor: color.bg.elevated, borderColor: color.border.muted },
                ]}
              >
                <AppIcon name="globe" size={15} color={color.text.muted} />
                <TextInput
                  value={draft}
                  onChangeText={setDraft}
                  placeholder="https://github.com/you/your-extensions"
                  placeholderTextColor={color.text.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  editable={busy !== 'preview' && busy !== 'install'}
                  onSubmitEditing={onPreview}
                  returnKeyType="search"
                  style={[styles.input, { color: color.text.primary }]}
                />
              </View>
              <Pressable
                onPress={onPreview}
                disabled={busyAny || !draft.trim()}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: color.accent.base,
                    opacity: busyAny || !draft.trim() ? 0.4 : pressed ? 0.7 : 1,
                  },
                ]}
              >
                {busy === 'preview' ? (
                  <ActivityIndicator size="small" color={color.bg.primary} />
                ) : (
                  <Text style={[styles.primaryBtnText, { color: color.bg.primary }]}>Preview</Text>
                )}
              </Pressable>
            </View>

            {preview ? (
              <View style={[styles.previewCard, { backgroundColor: color.bg.elevated, borderColor: color.border.muted }]}>
                <View style={styles.previewHeader}>
                  <Text style={[styles.previewName, { color: color.text.primary }]} numberOfLines={1}>
                    {repoName(preview.base)}
                  </Text>
                  <View style={[styles.versionTag, { backgroundColor: color.accent.muted }]}>
                    <Text style={[styles.versionTagText, { color: color.text.secondary }]}>
                      v{preview.version}
                    </Text>
                  </View>
                </View>
                {preview.changelog ? (
                  <Text style={[styles.previewChangelog, { color: color.text.muted }]}>
                    {preview.changelog}
                  </Text>
                ) : null}
                <Text style={[styles.previewCount, { color: color.text.muted }]}>
                  {plural(preview.sources.length, 'source')} — tap to choose
                </Text>

                {preview.sources.map((s) => {
                  const on = selected.includes(s.id);
                  return (
                    <Pressable
                      key={s.id}
                      onPress={() => toggleSelected(s.id)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      style={({ pressed }) => [styles.previewRow, { opacity: pressed ? 0.7 : 1 }]}
                    >
                      <View
                        style={[
                          styles.checkCircle,
                          {
                            borderColor: on ? color.accent.base : color.border.strong,
                            backgroundColor: on ? color.accent.base : 'transparent',
                          },
                        ]}
                      >
                        {on ? <AppIcon name="check" size={13} color={color.bg.primary} /> : null}
                      </View>
                      <SourceAvatar id={s.id} label={s.label} size={30} />
                      <View style={styles.sourceText}>
                        <Text style={[styles.sourceLabel, { color: color.text.primary }]} numberOfLines={1}>
                          {s.label}
                        </Text>
                        <Text style={[styles.sourceMeta, { color: color.text.muted }]} numberOfLines={1}>
                          v{s.version}
                        </Text>
                        <CapabilityChips capabilities={s.capabilities} />
                      </View>
                    </Pressable>
                  );
                })}

                <View style={styles.previewActions}>
                  <Pressable
                    onPress={() => onInstall(preview.sources.map((s) => s.id))}
                    disabled={busyAny || preview.sources.length === 0}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.primaryBtn,
                      {
                        backgroundColor: color.accent.base,
                        opacity: busyAny || preview.sources.length === 0 ? 0.4 : pressed ? 0.7 : 1,
                      },
                    ]}
                  >
                    <Text style={[styles.primaryBtnText, { color: color.bg.primary }]}>
                      {busy === 'install' ? 'Installing…' : 'Install all'}
                    </Text>
                  </Pressable>
                  {/* Zero selected is a legitimate choice, not a disabled state:
                      adding a catalogue without running anything from it is how
                      a user parks a repo to read its sources later. */}
                  <Pressable
                    onPress={() => onInstall(selected)}
                    disabled={busyAny || preview.sources.length === 0}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.outlineBtn,
                      { borderColor: color.border.strong, opacity: busyAny || preview.sources.length === 0 ? 0.4 : pressed ? 0.6 : 1 },
                    ]}
                  >
                    <Text style={[styles.outlineBtnText, { color: color.text.secondary }]}>
                      {selected.length ? `Install ${selected.length} selected` : 'Add repository only'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      setPreview(null);
                      setSelected([]);
                    }}
                    accessibilityRole="button"
                    style={({ pressed }) => [styles.textBtn, { opacity: pressed ? 0.5 : 1 }]}
                  >
                    <Text style={[styles.textBtnText, { color: color.text.muted }]}>Cancel</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </View>

          {/* Repositories — each one is a catalogue, not an install switch. */}
          <SectionTitle>Repositories</SectionTitle>
          {repos.length === 0 ? (
            <View style={[styles.card, styles.emptyCard, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}>
              <View style={[styles.emptyIcon, { backgroundColor: color.accent.muted }]}>
                <AppIcon name="globe" size={22} color={color.text.secondary} />
              </View>
              <Text style={[styles.emptyTitle, { color: color.text.primary }]}>No repositories yet</Text>
              <Text style={[styles.emptyHint, { color: color.text.muted }]}>
                Paste a GitHub link above to see what it offers. Nothing is installed until you
                choose it.
              </Text>
            </View>
          ) : (
            repos.map((repo) => {
              const installedHere = repo.sources.filter((s) => s.installed).length;
              const repoBusy = busy === `refresh:${repo.url}`;
              return (
                <View
                  key={repo.url}
                  style={[styles.card, styles.repoCard, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}
                >
                  <View style={styles.repoHeader}>
                    <View style={[styles.repoIcon, { backgroundColor: color.accent.muted }]}>
                      <AppIcon name="database" size={16} color={color.text.primary} />
                    </View>
                    <View style={styles.repoHeaderText}>
                      <Text style={[styles.repoName, { color: color.text.primary }]} numberOfLines={1}>
                        {repo.name}
                      </Text>
                      <Text style={[styles.repoMeta, { color: color.text.muted }]} numberOfLines={1}>
                        v{repo.version} · {timeAgo(repo.fetchedAt)} · {plural(repo.sources.length, 'source')}
                        {' · '}
                        {installedHere} on
                      </Text>
                    </View>
                    <RoundedPressable
                      onPress={() => {
                        void onRefreshRepo(repo);
                      }}
                      disabled={busyAny}
                      accessibilityRole="button"
                      accessibilityLabel={`Refresh ${repo.name}`}
                      radius={16}
                      pressScale={0.06}
                      tint="rgba(255,255,255,0.16)"
                      hitSlop={8}
                      style={[
                        styles.iconBtn,
                        {
                          backgroundColor: color.accent.muted,
                          borderColor: color.border.muted,
                          opacity: busyAny && !repoBusy ? 0.4 : 1,
                        },
                      ]}
                    >
                      {repoBusy ? (
                        <ActivityIndicator size="small" color={color.text.primary} />
                      ) : (
                        <AppIcon name="refresh" size={15} color={color.text.primary} strokeWidth={2.25} />
                      )}
                    </RoundedPressable>
                  </View>

                  {repo.sources.length === 0 ? (
                    <Text style={[styles.repoEmpty, { color: color.text.muted }]}>
                      Cached copy is empty — refresh it to fill it.
                    </Text>
                  ) : (
                    <>
                      <View style={styles.repoToolbar}>
                        <Pressable
                          onPress={() => setAllForRepo(repo.url, repo, true)}
                          accessibilityRole="button"
                          style={({ pressed }) => [
                            styles.outlineBtn,
                            { borderColor: color.border.strong, opacity: pressed ? 0.6 : 1 },
                          ]}
                        >
                          <Text style={[styles.outlineBtnText, { color: color.text.secondary }]}>
                            Install all
                          </Text>
                        </Pressable>
                        <Pressable
                          onPress={() => setAllForRepo(repo.url, repo, false)}
                          accessibilityRole="button"
                          style={({ pressed }) => [
                            styles.outlineBtn,
                            { borderColor: color.border.strong, opacity: pressed ? 0.6 : 1 },
                          ]}
                        >
                          <Text style={[styles.outlineBtnText, { color: color.text.secondary }]}>
                            Install none
                          </Text>
                        </Pressable>
                        <View style={styles.repoToolbarEnd}>
                          <Pressable
                            onPress={() => {
                              void run(`remove:${repo.url}`, async () => {
                                await removeRepo(repo.url);
                                say(`${repo.name} removed.`);
                              });
                            }}
                            disabled={busyAny}
                            accessibilityRole="button"
                            accessibilityLabel={`Remove ${repo.name}`}
                            hitSlop={8}
                            style={({ pressed }) => [styles.textBtn, { opacity: pressed ? 0.5 : 1 }]}
                          >
                            <Text style={[styles.textBtnText, { color: color.status.danger }]}>
                              Remove
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                      {repo.sources.map((s, i) => (
                        <SourceRow
                          key={s.id}
                          source={s}
                          first={i === 0}
                          onToggle={(next) => applyInstalled(repo.url, repo, s.id, next)}
                        />
                      ))}
                    </>
                  )}
                </View>
              );
            })
          )}

          <Text style={[styles.footer, { color: color.text.muted }]}>
            Pull down to refresh, or tap the icon on a repository.
          </Text>
        </ScrollView>
      )}
    </View>
  );
}

/**
 * What to say about manifests a refresh could not take.
 *
 * TWO KINDS, TWO SENTENCES. "Needs a newer app" is not an error the user can fix
 * here: the manifest is fine and a new build of Miori can run it. "Could not be
 * read" is a download that failed, and the cached copy is still in use.
 *
 * The old version appended "Update the app to get the new source" to BOTH, which
 * sent anyone with one failed download to look for an update they did not need.
 */
function skippedMessage(
  skipped: { file: string; reason: string }[],
  repoNameText?: string
): string {
  const where = repoNameText ? ` in ${repoNameText}` : '';
  const newer = skipped.filter((s) => s.reason.startsWith('needs a newer app')).length;
  const unreadable = skipped.length - newer;
  const parts: string[] = [];
  if (newer) {
    parts.push(
      `${plural(newer, 'source')} ${newer === 1 ? 'needs' : 'need'} a newer app build`
    );
  }
  if (unreadable) {
    const broken = skipped.filter((s) => !s.reason.startsWith('needs a newer app'));
    const reasons = [...new Set(broken.map((s) => s.reason))].join(', ');
    // THE FILE NAME, because that is the thing the repository owner has to fix:
    // an index.json that lists a file the repository no longer has answers 404
    // on every refresh, and "1 manifest" alone does not say which one.
    const files = broken.map((s) => s.file).slice(0, 3).join(', ');
    parts.push(`${files || plural(unreadable, 'manifest')}${where} could not be read (${reasons})`);
  }
  let text = `${parts.join(' · ')}.`;
  if (newer) text += ` Update the app to get the new ${newer === 1 ? 'source' : 'sources'}.`;
  if (unreadable) {
    // A 404 cannot be fixed from this phone, and retrying it never helps: the
    // repository still lists a file it no longer has. Say that, instead of
    // sending the user round the refresh button.
    const gone = skipped.some((s) => !s.reason.startsWith('needs a newer app') && s.reason === 'HTTP 404');
    text += gone
      ? ' The repository still lists a file it does not have — remove it from index.json.'
      : ' The cached copy is still in use. Refresh again to retry.';
  }
  return text;
}

function SourceRow({
  source,
  first,
  onToggle,
}: {
  source: RepoSourceState;
  first: boolean;
  onToggle: (next: boolean) => void;
}) {
  const { color } = useTheme();
  const needsApp = source.missing.length > 0;
  return (
    <View style={[styles.sourceRow, !first && styles.rowBorder]}>
      <SourceAvatar id={source.id} label={source.label} />
      <View style={styles.sourceText}>
        <Text style={[styles.sourceLabel, { color: color.text.primary }]} numberOfLines={1}>
          {source.label}
        </Text>
        <Text style={[styles.sourceMeta, { color: color.text.muted }]} numberOfLines={1}>
          v{source.version}
          {needsApp
            ? ' · needs a newer app'
            : source.shadowedBy
              ? ` · also in ${source.shadowedBy}`
              : ''}
        </Text>
        <CapabilityChips capabilities={source.capabilities} />
      </View>
      {needsApp ? (
        <Text style={[styles.sourceMeta, { color: color.text.muted }]}>Update app</Text>
      ) : (
        <SettingSwitch value={source.installed} onValueChange={onToggle} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  // Tall enough to sit under the header and the hero, and out of the scroll
  // view's way — it is a wash on the page, not part of the list.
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

  tabWrap: { paddingHorizontal: layout.gutter, paddingBottom: spacing.sm },
  tabs: {
    flexDirection: 'row',
    gap: 4,
    padding: 4,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  tab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: radii.full,
  },
  tabLabel: { fontSize: 13.5, fontFamily: font.semibold },
  tabBadge: {
    minWidth: 20,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: radii.full,
    alignItems: 'center',
  },
  tabBadgeText: { fontSize: 10.5, fontFamily: font.bold },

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

  outlineBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  outlineBtnText: { fontSize: 12, fontFamily: font.semibold },

  textBtn: { paddingHorizontal: spacing.sm, paddingVertical: 6 },
  textBtnText: { fontSize: 12, fontFamily: font.semibold },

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

  repoCard: { marginBottom: spacing.sm, paddingBottom: spacing.xs },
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
  repoEmpty: {
    fontSize: 12,
    fontFamily: font.regular,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
  },
  iconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  repoToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  repoToolbarEnd: { flex: 1, alignItems: 'flex-end' },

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

  addCard: { padding: spacing.md, gap: spacing.md },
  addHint: { fontSize: 12, fontFamily: font.regular, lineHeight: 18 },
  mono: { fontFamily: font.mono, fontSize: 11 },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  inputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
  },
  input: {
    flex: 1,
    fontFamily: font.regular,
    fontSize: 13,
    paddingVertical: spacing.sm,
  },

  previewCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.md,
    gap: spacing.xs,
  },
  previewHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  previewName: { flex: 1, fontSize: 15, fontFamily: font.semibold },
  versionTag: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  versionTagText: { fontSize: 10, fontFamily: font.bold, letterSpacing: 0.4 },
  previewChangelog: { fontSize: 12, fontFamily: font.regular, lineHeight: 17 },
  previewCount: {
    fontSize: 10,
    fontFamily: font.bold,
    letterSpacing: 0.8,
    marginTop: spacing.xs,
    marginBottom: 2,
  },
  previewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: 8,
  },
  checkCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.sm,
    flexWrap: 'wrap',
  },

  footer: {
    marginTop: spacing.xxxl,
    marginHorizontal: layout.gutter,
    textAlign: 'center',
    fontSize: 11,
    fontFamily: font.medium,
    lineHeight: 16,
    letterSpacing: 0.2,
  },
});
