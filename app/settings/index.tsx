// Settings index — vertical category list like a real settings app.
//
// The profile row + grouped category rows push to sub-pages; every control
// lives on a sub-page so this screen renders almost nothing dynamic and stays
// instant to open. Row data is a flat array; adding a category is one entry.
//
// HOW IT IS BUILT, AND WHY IT COSTS NOTHING TO LOOK LIKE THIS. There is no
// animation on this screen and no blur (presses answer with a fill, not a fade). What makes it read as designed is
// stacking: a static gradient glow behind the header, cards with a real
// hairline and a larger radius, icon tiles with a lit top edge, and a type
// scale where the title, the row label and the row hint are three clearly
// different sizes. All of it is static views — the screen opens on the same
// frame with or without the polish, which is the point on a page people open
// often and never look at while it loads.

import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useFocusEffect } from 'expo-router';
import { pushOnce } from '@/lib/nav/pushOnce';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/lib/ui/useTheme';
import { font, layout, radii, shadows, spacing } from '@/lib/ui/tokens';
import { AppIcon, type AppIconName } from '@/components/ui/AppIcon';
import { BackPlate } from '@/components/settings/BackPlate';
import { useViewer } from '@/lib/auth/queries';
import { getDiscordToken, fetchDiscordUser, type DiscordUser, updateBrowsing } from '@/lib/presence/discord';
import { checkForUpdate, installedVersion, openUpdatePrompt } from '@/lib/updates/store';
import { updateActionLabel, updateStatusLine } from '@/lib/updates/statusLine';
import { useUpdateState } from '@/lib/updates/useUpdate';

interface Category {
  key: string;
  title: string;
  /** Grey status line under the title, like iOS settings subtitles. */
  hint: string;
  icon: AppIconName;
  /** iOS settings icon tiles are saturated, literal colours — kept literal. */
  tile: string;
  /**
   * A row that DOES something instead of pushing a page.
   *
   * Only the update check qualifies: everything else here opens a screen of its
   * own, and a control that lives on the list it is already on has nowhere to
   * push. Kept as one optional field rather than a `onPress` per entry so the
   * array stays plain data.
   */
  action?: 'checkUpdates';
}

interface Section {
  title: string;
  items: Category[];
}

const SECTIONS: Section[] = [
  {
    title: 'Preferences',
    items: [
      { key: 'appearance', title: 'Appearance', hint: 'Theme · tile design · tab bar', icon: 'settings', tile: '#5e5ce6' },
      { key: 'player', title: 'Player', hint: 'Speed · seeking · audio · buffer', icon: 'play', tile: '#0a84ff' },
      { key: 'subtitles', title: 'Subtitles', hint: 'Language · size · position', icon: 'subtitles', tile: '#bf5af2' },
      { key: 'extensions', title: 'Extensions', hint: 'Official source catalogue', icon: 'database', tile: '#ff6b6b' },
    ],
  },
  {
    title: 'Account',
    items: [
      { key: 'accounts', title: 'Accounts', hint: 'AniList · Discord', icon: 'account', tile: '#30d158' },
    ],
  },
  {
    title: 'Storage',
    items: [
      { key: 'data', title: 'Storage & Data', hint: 'Cache · diagnostics', icon: 'database', tile: '#ff9f0a' },
    ],
  },
  {
    title: 'About',
    items: [
      // First, because it is the only row here that ACTS — the rest open pages,
      // and this is the one people come to Settings for after a release.
      {
        key: 'updates',
        title: 'Check for updates',
        // Replaced at render time from the updater's own state; the array stays
        // static so ordering never depends on a network result.
        hint: '',
        icon: 'reset',
        tile: '#5e5ce6',
        action: 'checkUpdates',
      },
      { key: 'about', title: 'About', hint: 'Version · reset', icon: 'info', tile: '#8e8e93' },
      // Last on purpose: it is the page you read once, not a setting.
      { key: 'developer', title: 'Developer', hint: 'CoolBoi018 · extension repo · how it is made', icon: 'sparkles', tile: '#ff375f' },
    ],
  },
];

export default function SettingsIndex() {
  const { color } = useTheme();
  const insets = useSafeAreaInsets();
  const [duser, setDuser] = useState<DiscordUser | null>(null);
  // Subscribed once for the whole list: the row's hint and its right-hand word
  // both come from this, and neither should be a second subscription.
  const update = useUpdateState();

  /**
   * The one row on this screen that runs something. A known update re-opens the
   * card (the same host the launch check uses) instead of re-asking GitHub; a
   * fresh check fires the request and lets the updater decide whether to open
   * it.
   */
  const onCategoryPress = (cat: Category) => {
    if (cat.action === 'checkUpdates') {
      if (update.status === 'available') openUpdatePrompt();
      else void checkForUpdate();
      return;
    }
    pushOnce(`/settings/${cat.key}`);
  };

  // The shared entry, not a fetch of its own. Three screens were each calling
  // `fetchViewer` on mount for one answer, and none of them would notice an account
  // changing while it was open.
  const { viewer } = useViewer();

  // Only the Discord half needs a request, so it is the only half left in here. The
  // profile row is what reads both.
  const refresh = useCallback(async () => {
    try {
      const dtoken = await getDiscordToken();
      setDuser(dtoken ? await fetchDiscordUser(dtoken).catch(() => null) : null);
    } catch {
      setDuser(null);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      updateBrowsing('Settings');
    }, [refresh])
  );

  const profileSub = viewer
    ? duser
      ? 'AniList · Discord connected'
      : 'AniList connected'
    : 'Log in to sync progress';

  return (
    <View style={[styles.container, { backgroundColor: color.bg.primary }]}>
      {/* The glow. One static gradient behind the header and the profile card —
          it gives the top of the page depth without a blur (see the note about
          `expo-blur` in `NavBar`; the tint path is the low-end killer). It is
          drawn once, never animated, and it sits behind content it cannot
          intercept: `pointerEvents="none"`. */}
      <LinearGradient
        pointerEvents="none"
        colors={[color.accent.muted, 'transparent']}
        start={{ x: 0.1, y: 0 }}
        end={{ x: 0.9, y: 1 }}
        style={styles.glow}
      />

      <View style={[styles.header, { paddingTop: insets.top + spacing.lg }]}>
        {/* The default press is the guarded `goBack` — landing on the tabs when
            this page was reached without history (see `lib/nav/back.ts`). */}
        <BackPlate label="Back to home" />
        <Text style={[styles.title, { color: color.text.primary }]}>Settings</Text>
      </View>

      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.giant }}>
        {/* Profile card — the Apple-ID row at the top of iOS settings, lifted by
            its own quiet gradient and a ring around the avatar. */}
        <Pressable
          onPress={() => pushOnce('/settings/accounts')}
          accessibilityRole="button"
          accessibilityLabel="Open accounts"
          style={({ pressed }) => [
            styles.profile,
            {
              borderColor: color.border.muted,
              // Same idea as the rows, quieter: the card already carries a
              // gradient and a shadow, so it only dips enough to answer.
              opacity: pressed ? 0.9 : 1,
            },
          ]}
        >
          <LinearGradient
            colors={[color.bg.surfaceHover, color.bg.surface]}
            start={{ x: 0, y: 0 }}
            end={{ x: 0.7, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <View
            style={[
              styles.avatarRing,
              { borderColor: color.border.muted, backgroundColor: color.accent.muted },
            ]}
          >
            {viewer?.avatar?.large ? (
              <Image
                source={{ uri: viewer.avatar.large }}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                cachePolicy="memory-disk"
              />
            ) : (
              <AppIcon name="user" size={26} color={color.text.secondary} />
            )}
          </View>
          <View style={styles.profileText}>
            <Text style={[styles.profileName, { color: color.text.primary }]} numberOfLines={1}>
              {viewer ? viewer.name : 'Guest'}
            </Text>
            <Text style={[styles.profileSub, { color: color.text.muted }]} numberOfLines={1}>
              {profileSub}
            </Text>
          </View>
          <AppIcon name="chevron" size={16} color={color.text.muted} />
        </Pressable>

        {SECTIONS.map((section) => (
          <View key={section.title} style={styles.section}>
            <Text style={[styles.sectionTitle, { color: color.text.muted }]}>
              {section.title.toUpperCase()}
            </Text>
            <View
              style={[
                styles.card,
                { backgroundColor: color.bg.surface, borderColor: color.border.muted },
              ]}
            >
              {section.items.map((cat, i) => (
                <Pressable
                  key={cat.key}
                  onPress={() => onCategoryPress(cat)}
                  accessibilityRole="button"
                  accessibilityLabel={cat.title}
                  style={({ pressed }) => [
                    styles.row,
                    i < section.items.length - 1 && {
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      borderBottomColor: color.border.muted,
                    },
                    // A PRESSED ROW LIGHTS, it does not fade. Dimming the whole
                    // row to 65% took the text with it, so the row read as
                    // disabled for as long as the finger was down — the one
                    // moment its label has to stay readable. A fill under the
                    // text says "picked" and leaves the words alone. The card
                    // clips it, so the first and last rows follow its corners.
                    pressed && { backgroundColor: color.bg.surfaceHover },
                  ]}
                >
                  {/* The icon tile is the row's colour, so it gets the light too:
                      a white wash from its top-left corner, one gradient per row,
                      static. Flat saturated squares read as stickers next to a
                      card that has depth; these read as part of it. */}
                  <View style={[styles.tile, { backgroundColor: cat.tile }]}>
                    <LinearGradient
                      pointerEvents="none"
                      colors={['rgba(255,255,255,0.30)', 'rgba(255,255,255,0)']}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 0.75, y: 1 }}
                      style={StyleSheet.absoluteFill}
                    />
                    <AppIcon name={cat.icon} size={17} color="#fff" />
                  </View>
                  <View style={styles.rowText}>
                    <Text style={[styles.rowTitle, { color: color.text.primary }]}>{cat.title}</Text>
                    <Text style={[styles.rowHint, { color: color.text.muted }]} numberOfLines={2}>
                      {cat.action === 'checkUpdates' ? updateStatusLine(update) : cat.hint}
                    </Text>
                  </View>
                  {/* The action row says what a tap will do, and stops saying
                      "Check" the moment there is something to install. The
                      others keep the disclosure chevron. */}
                  {cat.action === 'checkUpdates' ? (
                    <Text
                      style={[
                        styles.rowAction,
                        {
                          color:
                            update.status === 'available'
                              ? color.accent.base
                              : color.text.muted,
                        },
                      ]}
                    >
                      {updateActionLabel(update)}
                    </Text>
                  ) : (
                    <AppIcon name="chevron" size={15} color={color.text.muted} />
                  )}
                </Pressable>
              ))}
            </View>
          </View>
        ))}

        {/* The end of the list, said out loud. It is the only place on this
            screen that names the build, and it stops the last card from looking
            like the page was cut off. */}
        <Text style={[styles.footer, { color: color.text.muted }]}>
          Miori v{installedVersion()} · settings stay on this device
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  // Tall enough to sit under the header and the profile card, and out of the
  // scroll view's way — it is a wash on the page, not part of the list.
  glow: { position: 'absolute', top: 0, left: 0, right: 0, height: 300 },
  header: { paddingHorizontal: layout.gutter, paddingBottom: spacing.sm },
  title: { fontSize: 34, fontFamily: font.bold, letterSpacing: -0.8, marginTop: spacing.sm },

  profile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginHorizontal: layout.gutter,
    marginTop: spacing.lg,
    padding: spacing.md,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    // Clipped so the gradient follows the corners; the shadow is still the
    // card's, which is why it lives on this box and not on an inner view.
    overflow: 'hidden',
    ...shadows.sm,
  },
  // The ring is a 1px border around a 56pt avatar — the same device the profile
  // screen's hero uses, at the size a list row can carry.
  avatarRing: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileText: { flex: 1, minWidth: 0 },
  profileName: { fontSize: 19, fontFamily: font.semibold, letterSpacing: -0.2 },
  profileSub: { fontFamily: font.regular, fontSize: 12.5, marginTop: 3 },

  section: { marginTop: spacing.xxl },
  // Aligned to the card's edge plus the row's own inset, so the label, the card
  // and the text inside it share one left edge.
  sectionTitle: {
    fontSize: 11,
    fontFamily: font.bold,
    letterSpacing: 1.4,
    marginHorizontal: layout.gutter + 4,
    marginBottom: spacing.sm,
  },
  card: {
    marginHorizontal: layout.gutter,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md + 1,
  },
  tile: {
    width: 32,
    height: 32,
    borderRadius: 9,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15.5, fontFamily: font.medium, letterSpacing: -0.1 },
  rowHint: { fontFamily: font.regular, fontSize: 12, lineHeight: 16, marginTop: 2 },
  rowAction: { fontSize: 13, fontFamily: font.semibold },

  footer: {
    marginTop: spacing.xxxl,
    marginHorizontal: layout.gutter,
    textAlign: 'center',
    fontSize: 11,
    fontFamily: font.medium,
    letterSpacing: 0.2,
  },
});
