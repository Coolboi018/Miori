// Player settings — stream defaults, skip, buffer, cache.
//
// This screen was deliberately TRIMMED. It used to also offer Playback speed,
// Seeking precision, Audio mixing and Video surface; those were removed on
// 14 Nov not because they stopped working but because none of them is a
// setting most viewers should ever touch. The keys all still exist in
// `lib/settings/store.ts` and still run at their defaults — the best value of
// each was already the default (speed 1× is chosen in the player's own
// overlay; `seekPrecision` exact; `audioMixing` auto; `engine` auto) — they
// are just no longer offered as knobs, because a screen full of technical
// radios buries the two things viewers actually ask for: WHICH source plays,
// and WHICH quality. A removed setting that still works at its default is
// also the cheap rollback: restoring a section is a copy-paste from git.
//
// Every remaining option still maps to a property that EXISTS in the SDK 57
// expo-video player and is read somewhere. That rule is stated here because
// this screen used to break it: "Engine" once offered a `compat` preset that
// differed from `auto` in no field at all, and "Decoder" offered Hardware /
// Software / Auto, all three of which produced a byte-identical
// `PlayerTuning`. `scripts/check-player-scrub.ts` pins the absence.

import { Platform, StyleSheet, Text, View } from 'react-native';
import { clearVideoCacheAsync, setVideoCacheSizeAsync } from 'expo-video';
import { useMemo, useState } from 'react';
import { useTheme } from '@/lib/ui/useTheme';
import { font, radii, spacing } from '@/lib/ui/tokens';
import {
  PLAYER_BUFFERS,
  PLAYER_CACHES,
  PLAYER_DEFAULT_QUALITIES,
  PLAYER_ENGINES,
  PLAYER_SWIPE_SIDES,
  PLAYER_TRIGGER_IDS,
  type PlayerBufferKey,
  type PlayerCacheKey,
} from '@/lib/settings/store';
import { useSetting, useSetSetting } from '@/lib/settings/useSetting';
import { SettingsPage } from '@/components/settings/SettingsPage';
import { RowButton, SettingRow, SettingSection, SettingSegments } from '@/components/ui/settings';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useBusyAction } from '@/lib/ui/useBusyAction';
import { clearAllResume } from '@/lib/progress';
import { createRegistry } from '@/lib/extensions/registry';

/** Words for the hideable bottom-bar chips, keyed by `PLAYER_TRIGGER_IDS`. */
const TRIGGER_WORDS: Record<(typeof PLAYER_TRIGGER_IDS)[number], { label: string; hint: string }> = {
  speed: { label: 'Speed chip', hint: 'Playback speed in the bottom bar' },
  quality: { label: 'Quality chip', hint: 'Resolution picker in the bottom bar' },
  source: { label: 'Source chip', hint: 'Stream source switcher' },
  subs: { label: 'Subtitles chip', hint: 'Subtitle track picker' },
  audio: { label: 'Audio chip', hint: 'Sub/dub picker in the bottom bar' },
};

export default function PlayerSettings() {
  const { color } = useTheme();
  const setSetting = useSetSetting();
  /** "Clear" on resume positions deletes real progress, so it asks and spins. */
  const { busyKey, run } = useBusyAction();
  const [resetting, setResetting] = useState(false);
  const buffer = useSetting('player.buffer');
  const autoSkipIntro = useSetting('player.autoSkipIntro');
  const autoSkipOutro = useSetting('player.autoSkipOutro');
  const cache = useSetting('player.cache');
  const defaultSource = useSetting('player.defaultSource');
  const defaultQuality = useSetting('player.defaultQuality');
  const audio = useSetting('player.audio');
  const hiddenControls = useSetting('player.hiddenControls');
  const swipeSides = useSetting('player.swipeSides');
  const engine = useSetting('player.engine');
  const surfaceHintDismissed = useSetting('player.surfaceHintDismissed');

  /** The hidden chip ids, parsed — the store's validator guarantees the shape. */
  const hiddenIds = useMemo(() => {
    try {
      const parsed: unknown = JSON.parse(hiddenControls);
      return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
    } catch {
      return new Set<string>();
    }
  }, [hiddenControls]);
  const toggleHidden = (id: string) => {
    const next = new Set(hiddenIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSetting('player.hiddenControls', JSON.stringify([...next]));
  };

  // The source picker's options are the extensions that would ACTUALLY be
  // in the player's registry — built-ins plus whatever repos the user has
  // loaded. The factories are cheap object constructors (no network), so
  // building them here is free. A repo added mid-session shows up next time
  // this screen mounts.
  const sourceOptions = useMemo(
    () => createRegistry().map((e) => ({ id: e.id, label: e.label })),
    []
  );

  return (
    <SettingsPage title="Player">
      {!surfaceHintDismissed ? (
        <View style={[styles.hintCard, { backgroundColor: color.bg.surface, borderColor: color.border.muted }]}>
          <Text style={[styles.hintTitle, { color: color.text.primary }]}>
            Low-end device? Try Native surface
          </Text>
          <Text style={[styles.hintBody, { color: color.text.muted }]}>
            Native surface (SurfaceView) can be smoother on weak hardware. If you see
            subtitle/chrome glitches or wrong layering afterwards, switch back to Auto here.
          </Text>
          {/* The two answers are real buttons now, not a filled box beside bare
              text: "Try it" is the action this card exists for, and the other
              answer has to look like a choice rather than like a caption. */}
          <View style={styles.hintActions}>
            <RowButton
              label="Try it"
              variant="prominent"
              onPress={() => {
                setSetting('player.engine', 'native');
                setSetting('player.surfaceHintDismissed', true);
              }}
            />
            <RowButton
              label="Don’t show again"
              variant="neutral"
              onPress={() => setSetting('player.surfaceHintDismissed', true)}
            />
          </View>
        </View>
      ) : null}

      {/* The two settings viewers actually ask for, in their own sections like
          Buffer below. Both are preferences, not requirements: a source that
          does not answer this episode, or a rung the episode does not offer,
          falls back to exactly the auto walk the player has always done — a
          default must never cost a watchable episode. */}
      <SettingSection title="Default source">
        <Text style={[styles.bufferHint, { color: color.text.muted }]}>
          Where every episode starts. Auto follows the source that just played, remembers where you watched each anime, and skips providers that failed earlier this session — so a blocked or rate-limited source is not retried on every episode.
        </Text>
        <SettingRow
          label="Auto"
          hint="Follow the source that just played, then where you watched this anime (default)"
          selected={defaultSource === 'auto'}
          onSelect={() => setSetting('player.defaultSource', 'auto')}
        />
        {sourceOptions.map((s) => (
          <SettingRow
            key={s.id}
            label={s.label}
            hint={`Start every episode on ${s.label} when it has one`}
            selected={defaultSource === s.id}
            onSelect={() => setSetting('player.defaultSource', s.id)}
          />
        ))}
      </SettingSection>

      {/*
        PILLS, NOT A CHECK COLUMN.

        Quality, buffer, cache, swipe sides and the video surface are all the same
        shape of question: a short, closed set, one answer. Drawn as rows with a
        trailing check, that shape cost a full row per option — five rows here for
        a setting most people touch once — and the answer was readable only by
        scanning down a column of glyphs. A segmented track says "pick one of
        these" in the space of one row, shows the choice where the finger is, and
        matches the segmented controls already in this app's settings.

        The check rows stay where they earn their space: the SOURCE list, whose
        options are a variable number with long names.
      */}
      <SettingSection title="Audio language">
        <View style={styles.choice}>
          <SettingSegments
            stretch
            value={audio}
            options={[
              ['sub', 'Sub'],
              ['dub', 'Dub'],
            ] as const}
            onChange={(v) => setSetting('player.audio', v)}
          />
          <Text style={[styles.choiceHint, { color: color.text.muted }]}>
            Sub is the original audio with subtitles. Dub plays the localized track when the
            source has one; an episode without a dub falls back to sub and says so. The
            in-player Audio menu switches the current episode too.
          </Text>
        </View>
      </SettingSection>

      <SettingSection title="Default quality">
        <View style={styles.choice}>
          <SettingSegments
            stretch
            // The stored value is a free string (a provider may ship 1440p), so
            // it is narrowed for the track only.
            value={defaultQuality as (typeof PLAYER_DEFAULT_QUALITIES)[number]['key']}
            options={PLAYER_DEFAULT_QUALITIES.map((q) => [q.key, q.label] as const)}
            onChange={(v) => setSetting('player.defaultQuality', v)}
          />
          <Text style={[styles.choiceHint, { color: color.text.muted }]}>
            {PLAYER_DEFAULT_QUALITIES.find((q) => q.key === defaultQuality)?.hint ??
              'Locked when a source offers it; otherwise the player stays in Auto.'}
          </Text>
        </View>
      </SettingSection>

      <SettingSection title="Skip">
        <SettingRow
          label="Auto-skip intro"
          hint={
            autoSkipIntro
              ? 'Jumps past the opening once per episode. Turn off to watch every intro.'
              : 'Openings play in full. The manual Skip button still works.'
          }
          toggle={{
            value: autoSkipIntro,
            onChange: (v) => setSetting('player.autoSkipIntro', v),
          }}
        />
        <SettingRow
          label="Auto-skip outro"
          hint={
            autoSkipOutro
              ? 'Jumps past the ending when it starts. Watch out for post-credits tags.'
              : 'Endings play in full. The manual Skip button still works.'
          }
          toggle={{
            value: autoSkipOutro,
            onChange: (v) => setSetting('player.autoSkipOutro', v),
          }}
        />
      </SettingSection>

      <SettingSection title="Buffer">
        <View style={styles.choice}>
          <SettingSegments
            stretch
            value={buffer}
            options={PLAYER_BUFFERS.map((b) => [b.key, b.label] as const)}
            onChange={(v) => setSetting('player.buffer', v as PlayerBufferKey)}
          />
          <Text style={[styles.choiceHint, { color: color.text.muted }]}>
            Video held ahead of the playhead. {PLAYER_BUFFERS.find((b) => b.key === buffer)?.hint}.
          </Text>
        </View>
      </SettingSection>

      {Platform.OS === 'android' ? (
        <SettingSection title="Episode cache">
          <View style={styles.choice}>
            <SettingSegments
              stretch
              value={cache}
              options={PLAYER_CACHES.map((p) => [p.key, p.label] as const)}
              onChange={(key) => {
                setSetting('player.cache', key as PlayerCacheKey);
                const profile = PLAYER_CACHES.find((p) => p.key === key);
                if (!profile) return;
                if (profile.key === 'off') {
                  // There is no size to set here: the player simply stops
                  // writing. Reclaim whatever an earlier profile left behind.
                  void clearVideoCacheAsync().catch(() => {
                    // A live player refuses the clear; the setting still takes
                    // effect on the next load, and the files stay until then.
                  });
                  return;
                }
                void setVideoCacheSizeAsync(profile.bytes).catch(() => {
                  // An existing player prevents changing Expo's global cache
                  // limit; the selected value is applied on the next launch.
                });
              }}
            />
            <Text style={[styles.choiceHint, { color: color.text.muted }]}>
              {`Stream data kept for rewinds and replays. ${
                PLAYER_CACHES.find((p) => p.key === cache)?.hint ?? 'Nothing is written to disk.'
              }. Changes apply the next time the player loads.`}
            </Text>
          </View>
        </SettingSection>
      ) : null}

      {/* The gesture's own preference, kept next to the chips because both are
          "how the player behaves under my thumb". Two rows, not a swap switch:
          a switch says "the other one" without ever naming either half. */}
      <SettingSection title="Swipe sides">
        <View style={styles.choice}>
          <SettingSegments
            stretch
            value={swipeSides}
            options={PLAYER_SWIPE_SIDES.map((s) => [s.key, s.label] as const)}
            onChange={(v) => setSetting('player.swipeSides', v)}
          />
          <Text style={[styles.choiceHint, { color: color.text.muted }]}>
            Slide up or down on the video: one half is volume (the phone’s own media volume),
            the other is brightness (this player only). Swiping up always raises.
          </Text>
        </View>
      </SettingSection>

      <SettingSection title="Player controls">
        <Text style={[styles.bufferHint, { color: color.text.muted }]}>
          Hide the bottom-bar chips you never use. Hidden chips come back the moment you turn them on — nothing is removed from the player itself.
        </Text>
        {PLAYER_TRIGGER_IDS.map((id) => (
          <SettingRow
            key={id}
            label={TRIGGER_WORDS[id].label}
            hint={TRIGGER_WORDS[id].hint}
            // The stored value is the list of HIDDEN ids, so the switch reads the
            // inverse — "on" means the chip is shown, which is what the row says.
            toggle={{ value: !hiddenIds.has(id), onChange: () => toggleHidden(id) }}
          />
        ))}
      </SettingSection>

      <SettingSection title="Video surface">
        <View style={styles.choice}>
          <SettingSegments
            stretch
            value={engine}
            options={PLAYER_ENGINES.map((e) => [e.key, e.label] as const)}
            onChange={(v) => setSetting('player.engine', v)}
          />
          <Text style={[styles.choiceHint, { color: color.text.muted }]}>
            {PLAYER_ENGINES.find((e) => e.key === engine)?.hint}.
          </Text>
        </View>
      </SettingSection>

      <SettingSection title="Playback data">
        <SettingRow label="Reset resume positions" hint="Forget where you left off in every anime.">
          <RowButton
            label="Clear"
            variant="danger"
            busy={busyKey === 'resume'}
            onPress={() => setResetting(true)}
          />
        </SettingRow>
      </SettingSection>

      <ConfirmDialog
        visible={resetting}
        danger
        title="Reset resume positions?"
        body="Every anime goes back to the start. Your AniList progress and downloads are not touched."
        confirmLabel="Clear"
        busy={busyKey === 'resume'}
        onConfirm={() => {
          setResetting(false);
          void run('resume', clearAllResume);
        }}
        onCancel={() => setResetting(false)}
      />
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  // The note under a section title. Padding matches the rows' `lg` so the
  // paragraph starts on the same left edge as the label below it — at `md` it
  // sat 4pt in and read as slightly indented.
  bufferHint: {
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  /** A segmented control as the whole row, with its chosen option explained. */
  choice: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  choiceHint: {
    fontSize: 12,
    lineHeight: 17,
    paddingHorizontal: spacing.xs,
  },
  // Same card language as `SettingSection`: the page's card radius and a
  // hairline, not this screen's own 12/1px pair.
  hintCard: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.xxl,
    padding: spacing.lg,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    gap: spacing.xs,
  },
  hintTitle: { fontFamily: font.semibold, fontSize: 15 },
  hintBody: { fontSize: 12, lineHeight: 17, marginTop: 2 },
  hintActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
});
