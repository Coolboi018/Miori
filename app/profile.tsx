import { useCallback, useEffect, useRef, useState } from 'react';
import { Image } from 'expo-image';
import {
  ActivityIndicator,
  Animated,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/lib/ui/useTheme';
import { font, radii, spacing } from '@/lib/ui/tokens';
import { useDesktop } from '@/lib/ui/desktop';
import { AppIcon } from '@/components/ui/AppIcon';

import { useUserId } from '@/lib/auth/session';
import { updateBrowsing } from '@/lib/presence/discord';
import { pushOnce, openAnime as openAnimeNav } from '@/lib/nav/pushOnce';
import { openCharacterSheet } from '@/lib/anime/characterSheet';
import type { FavouriteAnime, FavouriteCharacter } from '@/lib/anilist/lists';
import { useProfile, useProfileList } from '@/lib/query/profile';

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'CURRENT', label: 'Watching' },
  { key: 'PLANNING', label: 'Planning' },
  { key: 'COMPLETED', label: 'Completed' },
  { key: 'PAUSED', label: 'On Hold' },
  { key: 'DROPPED', label: 'Dropped' },
  { key: 'REPEATING', label: 'Rewatching' },
] as const;

type TabKey = (typeof TABS)[number]['key'];

export default function ProfileScreen() {
  const { color } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string }>();
  const initialTab = (params.tab as TabKey) ?? 'overview';

  /**
   * THE SAME PAGE COLUMN HOME AND EXPLORE USE, plus the measurements that follow
   * from it.
   *
   * This screen was drawn entirely for a hand: a 240px hero, an 80px avatar, a
   * three-across list grid of 30% tiles and two rails of 110px favourites. On a
   * 1600px window that is a phone page in a monitor — the grid tiles became 460px
   * posters while the favourites stayed postage stamps, because one was
   * percentage-sized and the other was a constant.
   *
   * Everything here is derived from `pageW` (the centred column) and NOT from the
   * raw window, so a maximised window grows the margins rather than the tiles.
   */
  const { isDesktop } = useDesktop();
  const { width: winW } = useWindowDimensions();
  const pageW = isDesktop ? Math.min(1680, winW) : winW;
  const gridCols = isDesktop
    ? Math.max(3, Math.min(8, Math.floor((pageW - spacing.lg * 4 + spacing.md) / (172 + spacing.md))))
    : 3;

  const [tab, setTab] = useState<TabKey>(initialTab);

  /**
   * THE PROFILE FOLLOWS THE ACCOUNT.
   *
   * This used to be `useEffect(..., [])`: read the token once on mount and never
   * again. Which meant signing in from this screen — the empty state's whole
   * purpose — did nothing, because the component was already mounted and its
   * effect never re-ran. Back from the login screen you were still looking at
   * "You're not logged in", and only leaving the screen and coming back rebuilt
   * it. Silent on a phone, and the first thing that looks broken on a PC.
   *
   * `useUserId()` is the app's published session (`lib/auth/session.ts`), which
   * `completeSignIn` and `completeSignOut` write — so the id belongs in the query
   * key below and a sign-in or sign-out re-keys the profile instead of leaving the
   * previous account on screen.
   */
  const userId = useUserId();

  /**
   * THE PROFILE, AS A QUERY.
   *
   * This was the last screen in the app still fetching by hand, and the cost was
   * visible. `fetchProfile` is the heaviest authenticated document in the app —
   * Viewer, statistics and two favourite lists in one request — and it lived in an
   * effect that threw the answer away on unmount, with no cache of any kind, so
   * leaving the profile and coming back was always another request.
   *
   * `enabled` is deliberately NOT gated on the session id any more. That gate is
   * what left this screen on its spinner forever on a slow launch: the token is
   * the authority for "who is signed in" and is readable on the first frame, while
   * the published id arrives whenever the launch gate gets to it. The id is in the
   * key, so a late one re-keys — it is not a lock.
   *
   * `retry` is off (a 401 is not transient) and the stale window is two minutes:
   * long enough that leaving and coming back is free, short enough that progress
   * is not a session behind.
   */
  const profileQuery = useProfile(userId);
  const profile = profileQuery.data ?? null;
  const loading = profileQuery.isPending;
  // Only fatal when there is nothing to show. A background refresh that fails —
  // offline, a 500 — must not replace a good cached profile with an error page:
  // what is on screen is still this account's real data from a minute ago.
  const error =
    profileQuery.error && !profileQuery.data ? (profileQuery.error as Error).message : null;

  /**
   * REFRESH ON ARRIVAL, NOT ON EVERY RENDER.
   *
   * A tab screen stays mounted, so `staleTime` alone would leave this page showing
   * old statistics for the rest of the session — the tab never re-mounts and
   * nothing else asks again. Coming back to the screen is the moment worth one
   * request, and a focus inside the window costs nothing at all.
   */
  useFocusEffect(
    useCallback(() => {
      if (profileQuery.isStale) void profileQuery.refetch();
    }, [profileQuery])
  );

  // Fade-in for the profile content once it arrives.
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const avatarScale = useRef(new Animated.Value(0.6)).current;
  useEffect(() => {
    if (profile) {
      fadeAnim.setValue(0);
      avatarScale.setValue(0.6);
      Animated.parallel([
        Animated.timing(fadeAnim, { toValue: 1, duration: 450, useNativeDriver: true }),
        Animated.spring(avatarScale, { toValue: 1, friction: 6, tension: 60, useNativeDriver: true }),
      ]).start();
    }
  }, [profile, fadeAnim, avatarScale]);

  // Discord presence: browsing the AniList profile.
  //
  // ONE EFFECT, NOT TWO. This used to be a focus effect plus a plain effect with
  // an identical body, because the focus callback can fire before the profile has
  // loaded and nothing re-ran it. `useFocusEffect` re-runs whenever its callback
  // changes while the screen is focused, so `profile` arriving already re-fires
  // it — the second effect was sending the same card to the presence gateway a
  // second time for nothing.
  //
  // When there is no logged-in account (or the fetch failed) we still assert a
  // card of our own instead of leaving the previous screen's card on the profile
  // — "Profile" with no artwork/button. A stale card lingering over a screen
  // that has its own identity is worse than a generic one.
  useFocusEffect(
    useCallback(() => {
      if (profile) {
        updateBrowsing(profile.name, {
          artKey: `u${profile.id}`,
          artUrl: profile.avatar ?? '',
          pageUrl: `https://anilist.co/user/${profile.name}`,
          buttonLabel: 'View Profile',
        });
      } else if (!loading) {
        updateBrowsing('Profile');
      }
    }, [profile, loading])
  );

  /**
   * ONE TAB AT A TIME, OUT OF THE CACHE.
   *
   * The old loader re-ran on every tab press and had nothing to check it: no
   * cache, so watching → planning → watching was three requests for two answers;
   * and no cancellation, so a slow response for the tab you had left could land
   * after the one you were on and paint its rows under the wrong label. A query
   * keyed on the tab is both — a second visit inside five minutes is free, and a
   * response for a tab that is no longer selected lands in its own entry.
   */
  const listQuery = useProfileList(
    profile?.id ?? null,
    tab === 'overview' ? 'CURRENT' : tab,
    tab !== 'overview'
  );
  const list = listQuery.data ?? [];
  const listLoading = listQuery.isPending;

  const openAnime = useCallback((id: number) => {
    openAnimeNav(id);
  }, []);

  if (loading) {
    return (
      <View
        style={[
          styles.root,
          { backgroundColor: color.bg.primary, paddingTop: insets.top, alignItems: 'center', justifyContent: 'center' },
        ]}
      >
        <ActivityIndicator size="large" color={color.accent.base} />
        <Text style={[styles.loading, { color: color.text.muted, marginTop: spacing.md }]}>Loading profile…</Text>
      </View>
    );
  }

  if (error === 'Not logged in' || (!profile && !error)) {
    // Not-logged-in empty state — make it look like a destination, not a crash.
    return (
      <View style={[styles.root, { backgroundColor: color.bg.primary }]}>
        <View
          style={[
            styles.notLoggedIn,
            isDesktop && styles.notLoggedInDesktop,
            { paddingTop: insets.top + spacing.xxxl },
          ]}
        >
          <Pressable onPress={() => router.back()} style={[styles.backBtn, { top: insets.top + spacing.sm }]}>
            <AppIcon name="back" size={22} color={color.text.primary} strokeWidth={2.5} />
          </Pressable>
          <View style={[styles.notLoggedInAvatar, { backgroundColor: color.accent.muted }]}>
            <AppIcon name="user" size={40} color={color.text.secondary} />
          </View>
          <Text style={[styles.notLoggedInTitle, { color: color.text.primary }]}>
            Your AniList profile
          </Text>
          <Text style={[styles.notLoggedInSub, { color: color.text.muted }]}>
            Log in to see your stats, favourites and lists — everything syncs to your
            AniList account.
          </Text>
          <Pressable
            onPress={() => pushOnce('/login')}
            style={({ pressed }) => [
              styles.notLoggedInBtn,
              { backgroundColor: color.accent.base, opacity: pressed ? 0.85 : 1 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Log in to AniList"
          >
            <AppIcon name="user" size={18} color={color.bg.primary} />
            <Text style={[styles.notLoggedInBtnText, { color: color.bg.primary }]}>
              Log in to AniList
            </Text>
          </Pressable>
          <Pressable
            onPress={() => pushOnce('/settings/accounts')}
            style={({ pressed }) => [styles.notLoggedInSecondary, { opacity: pressed ? 0.6 : 1 }]}
            accessibilityRole="button"
            accessibilityLabel="Open accounts settings"
          >
            <Text style={[styles.notLoggedInSecondaryText, { color: color.text.muted }]}>
              Manage accounts in Settings
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (error || !profile) {
    return (
      <View style={[styles.root, { backgroundColor: color.bg.primary, paddingTop: insets.top }]}>
        <Pressable onPress={() => router.back()} style={styles.backBtn}>
          <AppIcon name="back" size={22} color={color.text.primary} strokeWidth={2.5} />
        </Pressable>
        <Text style={[styles.error, { color: color.status.danger }]}>{error ?? 'No profile'}</Text>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: color.bg.primary }]}>
      <Animated.View style={{ flex: 1, opacity: fadeAnim }}>
      <ScrollView
        contentContainerStyle={{
          paddingBottom: insets.bottom + spacing.giant,
          // A monitor is wider than a page: the whole screen settles into the
          // same centred column home uses, so the hero art and the grids line up
          // instead of each stretching to the window edge.
          ...(isDesktop ? { width: '100%' as const, maxWidth: 1680, alignSelf: 'center' as const } : null),
        }}
      >
        {/* Hero */}
        <View style={[styles.hero, isDesktop && styles.heroDesktop]}>
          {profile.banner ? (
            <Image source={{ uri: profile.banner }} style={styles.banner} contentFit="cover" />
          ) : (
            <View style={[styles.banner, { backgroundColor: color.bg.surface }]} />
          )}
          {/* Bottom fade so the hero blends into the page instead of a hard cut. */}
          <View style={styles.heroFade} pointerEvents="none" />
          <View style={styles.heroOverlay} pointerEvents="none" />
          <Pressable onPress={() => router.back()} style={[styles.backBtn, { top: insets.top + spacing.sm }]}>
            <AppIcon name="back" size={22} color="#fff" strokeWidth={2.5} />
          </Pressable>
          <View style={[styles.heroContent, { paddingTop: insets.top + spacing.xl + spacing.lg }]}>
            {/* The ring carries the theme colour, so it is inline: the styles file
                has no access to the palette. See `avatarRing` for the geometry. */}
            <Animated.View
              style={[
                styles.avatarRing,
                isDesktop && styles.avatarRingDesktop,
                {
                  borderColor: color.accent.base,
                  shadowColor: color.accent.base,
                  transform: [{ scale: avatarScale }],
                },
              ]}
            >
              {profile.avatar ? (
                <Image
                  source={{ uri: profile.avatar }}
                  style={[styles.avatar, isDesktop && styles.avatarDesktop]}
                  contentFit="cover"
                />
              ) : (
                <View
                  style={[
                    styles.avatar,
                    isDesktop && styles.avatarDesktop,
                    { backgroundColor: color.accent.muted, alignItems: 'center', justifyContent: 'center' },
                  ]}
                >
                  <Text style={{ color: color.text.primary, fontSize: 28, fontFamily: font.bold }}>
                    {profile.name.charAt(0).toUpperCase()}
                  </Text>
                </View>
              )}
            </Animated.View>
            <Text style={[styles.name, isDesktop && styles.nameDesktop]}>{profile.name}</Text>
            <Text style={styles.handle}>AniList profile</Text>
          </View>
        </View>

        {/* Stats */}
        <View
          style={[
            styles.statsCard,
            isDesktop && styles.statsCardDesktop,
            { backgroundColor: color.bg.surface },
          ]}
        >
          <Stat icon="tv" label="Anime" value={profile.stats.count} color={color} />
          <Stat icon="play" label="Episodes" value={profile.stats.episodesWatched} color={color} />
          <Stat icon="hourglass" label="Minutes" value={profile.stats.minutesWatched} color={color} />
          <Stat icon="star" label="Mean score" value={profile.stats.meanScore.toFixed(1)} color={color} />
        </View>

        {/* Tabs */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={[styles.tabs, isDesktop && styles.tabsDesktop]}
        >
          {TABS.map((t) => {
            const active = tab === t.key;
            return (
              <Pressable
                key={t.key}
                onPress={() => setTab(t.key)}
                style={[
                  styles.tab,
                  active && {
                    borderBottomColor: color.accent.base,
                    borderBottomWidth: 2,
                    backgroundColor: color.accent.muted,
                    borderRadius: radii.sm,
                  },
                ]}
              >
                <Text style={[styles.tabText, { color: active ? color.text.primary : color.text.muted }]}>
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {tab === 'overview' ? (
          <View style={{ paddingHorizontal: spacing.lg }}>
            <Section title="Favourite anime" color={color}>
              <HorizontalList
                items={profile.favourites.anime}
                onPress={openAnime}
                color={color}
                wide={isDesktop}
              />
            </Section>
            <Section title="Favourite characters" color={color}>
              <CharacterList items={profile.favourites.characters} color={color} wide={isDesktop} />
            </Section>
          </View>
        ) : listLoading ? (
          <View style={{ alignItems: 'center', marginTop: spacing.xl, gap: spacing.sm }}>
            <ActivityIndicator size="small" color={color.accent.base} />
            <Text style={[styles.loading, { color: color.text.muted }]}>Loading…</Text>
          </View>
        ) : list.length === 0 ? (
          <Text style={[styles.loading, { color: color.text.muted, marginTop: spacing.xl }]}>Nothing here yet.</Text>
        ) : (
          <View style={styles.grid}>
            {list.map((e, i) => {
              const dotColor =
                e.mediaStatus === 'RELEASING'
                  ? color.status.success
                  : e.mediaStatus === 'NOT_YET_RELEASED'
                    ? color.status.info
                    : color.text.muted;
              return (
              <Pressable
                key={`${e.id}-${i}`}
                onPress={() => openAnime(e.id)}
                style={({ pressed }) => [
                  styles.gridItem,
                  /**
                   * A CALC, not a pixel number, and that is the fix.
                   *
                   * The width was `floor((window - padding - gaps) / columns)`,
                   * solved against `useWindowDimensions()`. That number is the
                   * WINDOW, while this grid lives inside a ScrollView whose own
                   * scrollbar takes ~10px out of the content box — so every tile
                   * was a few pixels too wide, the row overflowed, and the last
                   * column wrapped onto the next line. Which reads as a gap on the
                   * right exactly one tile wide.
                   *
                   * `calc` is resolved by the browser against the real container,
                   * so the scrollbar, the safe area and rounding cannot make it
                   * wrong. Native keeps the percentage it already used.
                   */
                  {
                    width: isDesktop
                      ? (`calc((100% - ${spacing.md * (gridCols - 1)}px) / ${gridCols})` as unknown as number)
                      : '30%',
                  },
                  { opacity: pressed ? 0.7 : 1 },
                ]}
              >
                {e.cover ? (
                  <Image source={{ uri: e.cover }} style={styles.gridCover} contentFit="cover" />
                ) : (
                  <View style={[styles.gridCover, { backgroundColor: color.bg.surface }]} />
                )}
                <Text style={[styles.gridTitle, { color: color.text.primary }]} numberOfLines={1}>
                  {e.title}
                </Text>
                <View style={styles.gridMetaRow}>
                  <View style={[styles.gridDot, { backgroundColor: dotColor }]} />
                  <Text style={[styles.gridMeta, { color: color.text.muted }]}>
                    {e.progress}
                    {e.episodes ? `/${e.episodes}` : ''} · {e.score ? e.score.toFixed(1) : '—'}
                  </Text>
                </View>
              </Pressable>
              );
            })}
          </View>
        )}
      </ScrollView>
      </Animated.View>
    </View>
  );
}

/**
 * Thousands separators, without `Intl`.
 *
 * `toLocaleString()` groups digits on some Hermes builds and not on others, which
 * is exactly the sort of difference that shows up as "12345 minutes" on one
 * platform and "12,345" on another. A regex has no locale to get wrong.
 *
 * Strings are left alone on purpose: `meanScore` arrives already formatted ("8.4")
 * and must not be re-grouped.
 */
function groupDigits(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function Stat({ icon, label, value, color }: { icon: string; label: string; value: any; color: any }) {
  return (
    <View style={styles.stat}>
      <AppIcon name={icon as any} size={16} color={color.text.muted} />
      <Text style={[styles.statValue, { color: color.text.primary }]}>
        {typeof value === 'number' ? groupDigits(value) : value}
      </Text>
      <Text style={[styles.statLabel, { color: color.text.muted }]}>{label}</Text>
    </View>
  );
}

function Section({ title, color, children }: { title: string; color: any; children: React.ReactNode }) {
  return (
    <View style={{ marginTop: spacing.lg }}>
      <Text style={[styles.sectionTitle, { color: color.text.muted }]}>{title.toUpperCase()}</Text>
      {children}
    </View>
  );
}

function HorizontalList({ items, onPress, color, wide }: { items: FavouriteAnime[]; onPress: (id: number) => void; color: any; wide?: boolean }) {
  if (items.length === 0) {
    return <Text style={[styles.empty, { color: color.text.muted }]}>No favourites yet.</Text>;
  }
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      {items.map((a, i) => {
    const dotColor =
      a.mediaStatus === 'RELEASING'
        ? color.status.success
        : a.mediaStatus === 'NOT_YET_RELEASED'
          ? color.status.info
          : color.text.muted;
    return (
        <Pressable key={`${a.id}-${i}`} onPress={() => onPress(a.id)} style={({ pressed }) => [styles.favCard, wide && styles.favCardWide, { opacity: pressed ? 0.7 : 1 }]}>
          {a.cover ? (
            <Image source={{ uri: a.cover }} style={[styles.favCover, wide && styles.favCoverWide]} contentFit="cover" />
          ) : (
            <View style={[styles.favCover, wide && styles.favCoverWide, { backgroundColor: color.bg.surface }]} />
          )}
          <View style={styles.favTitleRow}>
            <View style={[styles.favDot, { backgroundColor: dotColor }]} />
            <Text style={[styles.favTitle, { color: color.text.primary, flex: 1 }]} numberOfLines={1}>
              {a.title}
            </Text>
          </View>
        </Pressable>
    );
  })}
    </ScrollView>
  );
}

function CharacterList({ items, color, wide }: { items: FavouriteCharacter[]; color: any; wide?: boolean }) {
  if (items.length === 0) {
    return <Text style={[styles.empty, { color: color.text.muted }]}>No favourite characters yet.</Text>;
  }
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      {items.map((c, i) => (
        <Pressable
          key={`${c.id}-${i}`}
          onPress={() => openCharacterSheet({ id: c.id, name: c.name, image: c.image })}
          style={({ pressed }) => [styles.charCard, wide && styles.charCardWide, { opacity: pressed ? 0.7 : 1 }]}
        >
          {c.image ? (
            <Image source={{ uri: c.image }} style={[styles.charImg, wide && styles.charImgWide]} contentFit="cover" />
          ) : (
            <View style={[styles.charImg, wide && styles.charImgWide, { backgroundColor: color.bg.surface }]} />
          )}
          <Text style={[styles.charName, { color: color.text.primary }]} numberOfLines={2}>
            {c.name}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  loading: { textAlign: 'center', marginTop: 120, fontSize: 14, fontFamily: font.medium },
  error: { textAlign: 'center', marginTop: 120, fontSize: 14, fontFamily: font.medium },
  backBtn: {
    position: 'absolute',
    left: spacing.lg,
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
    zIndex: 2,
  },
  hero: { height: 240, position: 'relative' },
  // A wider frame needs a taller one: 240px of banner on a 1680px column reads
  // as a letterbox strip rather than as a profile header.
  heroDesktop: { height: 320 },
  banner: { ...StyleSheet.absoluteFill, opacity: 0.4 },
  heroOverlay: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.55)' },
  heroFade: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 120,
    experimental_backgroundImage: 'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.9) 100%)',
  },
  heroContent: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, alignItems: 'center' },
  /**
   * THE RING — three concentric things, and each earns its place:
   *
   *   the ACCENT ring itself, in the theme's own colour;
   *   a DARK GAP between ring and portrait, which is what makes it read as a ring
   *   rather than as a thick photo border — over a busy banner the two circles
   *   would otherwise merge into one smudge;
   *   the portrait, with a hairline of white so a pale avatar still has an edge
   *   inside the gap.
   *
   * The glow is tinted with the accent rather than black: a black shadow under an
   * avatar over a dark hero is invisible, while a tinted one lifts the avatar off
   * the banner. Shadow for iOS/web, `elevation` for Android.
   *
   * THE NUMBERS HAVE TO MOVE TOGETHER: 94 = 84 portrait + 2×(2 border + 3 gap).
   * `avatarRingDesktop` is the same arithmetic at 116 = 106 + 10.
   */
  avatarRing: {
    width: 94,
    height: 94,
    borderRadius: 47,
    borderWidth: 2,
    padding: 3,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
    marginBottom: spacing.xs,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.55,
    shadowRadius: 14,
    elevation: 12,
  },
  avatarRingDesktop: { width: 116, height: 116, borderRadius: 58 },
  avatar: {
    width: 84,
    height: 84,
    borderRadius: 42,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.35)',
    backgroundColor: 'rgba(255,255,255,0.06)',
    overflow: 'hidden',
  },
  avatarDesktop: { width: 106, height: 106, borderRadius: 53 },
  nameDesktop: { fontSize: 30, letterSpacing: -0.6 },
  name: { color: '#fff', fontSize: 24, fontFamily: font.bold, marginTop: spacing.sm, letterSpacing: -0.3 },
  handle: { color: 'rgba(255,255,255,0.6)', fontSize: 12, fontFamily: font.medium, marginTop: 2, letterSpacing: 0.4, textTransform: 'uppercase' },
  statsCard: {
    flexDirection: 'row',
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    borderRadius: radii.lg,
    padding: spacing.md,
    justifyContent: 'space-around',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
  },
  // A stats bar stretched across 1600px puts four numbers a metre apart.
  statsCardDesktop: { maxWidth: 720, width: '100%', alignSelf: 'center', padding: spacing.lg },
  stat: { alignItems: 'center', gap: 2 },
  statValue: { fontSize: 18, fontFamily: font.bold },
  statLabel: { fontSize: 10, fontFamily: font.medium, letterSpacing: 0.6, textTransform: 'uppercase' },
  tabs: { paddingHorizontal: spacing.lg, marginTop: spacing.lg, gap: spacing.sm },
  // The tab strip is a row of controls, not a scroller on a monitor: centring it
  // under the stats card makes the whole header read as one centred block.
  tabsDesktop: { justifyContent: 'center' },
  tab: { paddingVertical: spacing.sm, paddingHorizontal: spacing.sm, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tabText: { fontSize: 13, fontFamily: font.semibold },
  sectionTitle: { fontSize: 11, fontFamily: font.bold, letterSpacing: 1.2, marginBottom: spacing.sm, marginTop: spacing.md },
  empty: { fontSize: 13, fontFamily: font.regular, marginTop: spacing.sm },
  favCard: { width: 110, marginRight: spacing.md },
  favCardWide: { width: 152 },
  favCover: { width: 110, height: 165, borderRadius: radii.md, marginBottom: spacing.xs },
  favCoverWide: { width: 152, height: 228 },
  favTitle: { fontSize: 12, fontFamily: font.medium, lineHeight: 15 },
  favTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 },
  favDot: { width: 6, height: 6, borderRadius: 3 },
  charCard: { width: 80, marginRight: spacing.md, alignItems: 'center' },
  charCardWide: { width: 104 },
  charImg: { width: 72, height: 72, borderRadius: 36, marginBottom: spacing.xs },
  charImgWide: { width: 96, height: 96, borderRadius: 48 },
  charName: { fontSize: 11, fontFamily: font.medium, textAlign: 'center', lineHeight: 14 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: spacing.lg, gap: spacing.md, marginTop: spacing.md },
  gridItem: { width: '30%' },
  gridCover: { width: '100%', aspectRatio: 2 / 3, borderRadius: radii.md, marginBottom: spacing.xs },
  gridTitle: { fontSize: 12, fontFamily: font.medium, lineHeight: 15 },
  gridMeta: { fontSize: 10, fontFamily: font.regular },
  gridMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 },
  gridDot: { width: 6, height: 6, borderRadius: 3 },
  notLoggedIn: { flex: 1, alignItems: 'center', paddingHorizontal: spacing.xxl },
  notLoggedInDesktop: { maxWidth: 560, width: '100%', alignSelf: 'center' },
  notLoggedInAvatar: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  notLoggedInTitle: { fontSize: 22, fontFamily: font.bold, textAlign: 'center' },
  notLoggedInSub: {
    fontSize: 14,
    fontFamily: font.regular,
    textAlign: 'center',
    lineHeight: 20,
    marginTop: spacing.sm,
    marginBottom: spacing.xl,
    maxWidth: 320,
  },
  notLoggedInBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: radii.full,
  },
  notLoggedInBtnText: { fontSize: 15, fontFamily: font.semibold },
  notLoggedInSecondary: { marginTop: spacing.md, paddingVertical: spacing.sm },
  notLoggedInSecondaryText: { fontSize: 13, fontFamily: font.medium },
});