// The fullscreen player's JSX, split out of PlayerScreen (step 4, 18 Dec).
//
// Same markup, same comments, same handlers, no behavior change. PlayerScreen
// still owns every value and callback; this file only draws them so the screen's
// session logic can be read without scrolling past the layout.
//
// Props are typed from the child components' own prop types where the value is
// passed straight through, so a child prop change fails here first.

import type { ComponentProps, RefObject } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { NavigationBar } from 'expo-navigation-bar';
import { VideoView, type VideoPlayer } from 'expo-video';

import { BottomBar, CenterTransport, TopBar } from './Chrome';
import { CustomSpeedCard } from './CustomSpeedCard';
import { EpisodePanel } from './EpisodePanel';
import { GestureSurface } from './GestureSurface';
import { LoadingStage } from './LoadingStage';
import { AUTO_ADVANCE_SECONDS, NextEpisodeCard } from './NextEpisodeCard';
import { InvalidLinkCard, PlaybackErrorCard } from './PlayerCards';
import { OfflineCard } from './OfflineCard';
import PlayerDebugOverlay, { PLAYER_DEBUG_ENABLED, type PlayerDebugSnapshot } from './PlayerDebugOverlay';
import { Scrim, SkipButtonHost, UnlockAffordance } from './PlayerOverlays';
import { SettingsPanel } from './SettingsPanel';
import { SubtitleStage } from './SubtitleStage';
import { ABOVE_BAR_GAP } from './playerLayout';
import { styles } from './playerStyles';
import { menuTitle } from './usePlayerMenuRows';
import { effectiveRate, formatRate, type SpeedState } from '@/lib/player/speed';
import { CHANGE_SOURCE_HOPS, type FailureReport } from '@/lib/player/failure';
import { OFFLINE_MESSAGE } from '@/lib/net/connectivity';
import { shouldAutoEnterPip } from '@/lib/player/pip';
import type { AudioLanguage, WatchSource } from '@/lib/extensions/types';

type TopBarP = ComponentProps<typeof TopBar>;
type CenterP = ComponentProps<typeof CenterTransport>;
type BottomP = ComponentProps<typeof BottomBar>;
type GestureP = ComponentProps<typeof GestureSurface>;
type StageP = ComponentProps<typeof LoadingStage>;
type SkipP = ComponentProps<typeof SkipButtonHost>;
type NextP = ComponentProps<typeof NextEpisodeCard>;
type SettingsP = ComponentProps<typeof SettingsPanel>;
type EpisodeP = ComponentProps<typeof EpisodePanel>;
type SubtitleP = ComponentProps<typeof SubtitleStage>;
type VideoP = ComponentProps<typeof VideoView>;
type DebugP = ComponentProps<typeof PlayerDebugOverlay>;

export interface PlayerSceneProps {
  linkOk: boolean;
  onBack: TopBarP['onBack'];

  // Player surface
  player: VideoPlayer;
  videoViewRef: RefObject<VideoView | null>;
  videoViewRevision: number;
  pipSupported: boolean;
  playing: boolean;
  onPipStart: () => void;
  onPipStop: () => void;
  surfaceType: VideoP['surfaceType'];
  onFirstFrame: VideoP['onFirstFrameRender'];

  // Subtitles and layout
  subtitleStyle: SubtitleP['style'];
  barHeight: number;
  chromeTop: number;
  sideInset: number;

  // Stage / transition terms
  loadStageUp: boolean;
  pictureUp: boolean;
  startingPlayback: boolean;
  playerLoading: boolean;
  qualityPreparing: boolean;
  desiredPlayingRef: { current: boolean };

  // Chrome
  locked: boolean;
  panelOpen: boolean;
  menu: SettingsP['visible'];
  scrubActive: boolean;
  controlsOff: boolean;
  switching: boolean;
  pipOn: boolean;
  stageUp: boolean;
  insets: TopBarP['insets'];

  // Loading stage
  art: StageP['art'];
  epNum: number;
  episodeTitle: StageP['episodeTitle'];
  resolving: boolean;
  recovering: boolean;

  // Gestures
  swipeSides: GestureP['swipeSides'];
  boostRate: GestureP['boostRate'];
  gestureHandlers: GestureP['handlers'];

  // Top bar
  title: TopBarP['title'];
  onOpenEpisodes: TopBarP['onEpisodes'];
  onToggleLock: TopBarP['onLock'];
  onToggleSettingsMenu: TopBarP['onSettings'];
  onPip: TopBarP['onPip'];

  // Transport
  buffering: boolean;
  offlineWaiting: boolean;
  nextAired: number | null;
  onPlayPause: CenterP['onPlayPause'];
  onPrev: CenterP['onPrev'];
  onNext: CenterP['onNext'];
  transportCovered: boolean;

  // Bottom bar
  skipWindow: BottomP['skip'];
  seekTo: BottomP['onSeek'];
  positionSV: BottomP['position'];
  resumeSettled: BottomP['positionKnown'];
  onScrubActive: BottomP['onScrubActive'];
  speed: SpeedState;
  qualityLabel: BottomP['qualityLabel'];
  sources: WatchSource[];
  srcIndex: number;
  subsLabel: BottomP['subsLabel'];
  tracks: readonly unknown[];
  audio: AudioLanguage;
  setMenu: BottomP['onMenu'];
  onBarMeasure: BottomP['onMeasure'];
  initialTrackWidth: BottomP['initialTrackWidth'];
  onTrackWidth: BottomP['onTrackWidth'];

  // Skip button
  activeSkip: SkipP['activeSkip'];
  seekWithGrace: SkipP['seekWithGrace'];
  durationRef: SkipP['durationRef'];
  positionRef: SkipP['positionRef'];

  // Next episode card
  upNext: NextP['number'];
  sourceEpisodes: readonly { number: number; title?: string | null }[];
  onAdvance: NextP['onAdvance'];
  onCancelAdvance: NextP['onCancel'];

  // Settings panel
  rootRows: SettingsP['rows'];
  speedRows: SettingsP['rows'];
  qualityRows: SettingsP['rows'];
  sourceRows: SettingsP['rows'];
  subRows: SettingsP['rows'];
  audioRows: SettingsP['rows'];
  onPickSpeed: SettingsP['onPick'];
  onPickQuality: SettingsP['onPick'];
  onPickSource: SettingsP['onPick'];
  onPickAudio: SettingsP['onPick'];
  onPickSubs: SettingsP['onPick'];
  onNavigateMenu: SettingsP['onNavigate'];
  onCloseMenu: SettingsP['onClose'];
  subsStyleProp: SettingsP['subsStyle'];
  onSubsSize: SettingsP['onSubsSize'];
  onSubsPosition: SettingsP['onSubsPosition'];
  onSubsPositionFrac: SettingsP['onSubsPositionFrac'];
  onSubsBackground: SettingsP['onSubsBackground'];
  onSubsColor: SettingsP['onSubsColor'];
  onSubsDelay: SettingsP['onSubsDelay'];
  debugOverlay: SettingsP['debugOverlay'];
  setDebugOverlay: SettingsP['onDebugOverlay'];

  // Custom speed card
  customSpeedOpen: boolean;
  customSpeedText: string;
  setCustomSpeedText: (t: string) => void;
  applyCustomSpeed: () => void;
  setCustomSpeedOpen: (open: boolean) => void;

  // Episode panel
  episodes: EpisodeP['episodes'];
  onPickEpisode: EpisodeP['onPick'];
  onClosePanel: EpisodeP['onClose'];
  handleVisibleNumbers: EpisodeP['onVisibleNumbers'];

  // Debug overlay
  debugSnapshotRef: RefObject<PlayerDebugSnapshot>;
  playerRef: DebugP['playerRef'];

  // Error card
  error: string | null;
  failure: FailureReport | null;
  /** True while the device has no connection (see `net.kind === 'offline'`). */
  offline: boolean;
  sourceHops: number;
  /** Seconds where playback will resume after the connection returns. */
  offlineResumeAt: number;
  onRetry: () => void;
  onChangeSource: () => void;
}

export function PlayerScene(props: PlayerSceneProps) {
  const {
    linkOk,
    onBack,
    player,
    videoViewRef,
    videoViewRevision,
    pipSupported,
    playing,
    onPipStart,
    onPipStop,
    surfaceType,
    onFirstFrame,
    subtitleStyle,
    barHeight,
    chromeTop,
    sideInset,
    loadStageUp,
    pictureUp,
    startingPlayback,
    playerLoading,
    qualityPreparing,
    desiredPlayingRef,
    locked,
    panelOpen,
    menu,
    scrubActive,
    controlsOff,
    switching,
    pipOn,
    stageUp,
    insets,
    art,
    epNum,
    episodeTitle,
    resolving,
    recovering,
    swipeSides,
    boostRate,
    gestureHandlers,
    title,
    onOpenEpisodes,
    onToggleLock,
    onToggleSettingsMenu,
    onPip,
    buffering,
    offlineWaiting,
    nextAired,
    onPlayPause,
    onPrev,
    onNext,
    transportCovered,
    skipWindow,
    seekTo,
    positionSV,
    resumeSettled,
    onScrubActive,
    speed,
    qualityLabel,
    sources,
    srcIndex,
    subsLabel,
    tracks,
    audio,
    setMenu,
    onBarMeasure,
    initialTrackWidth,
    onTrackWidth,
    activeSkip,
    seekWithGrace,
    durationRef,
    positionRef,
    upNext,
    sourceEpisodes,
    onAdvance,
    onCancelAdvance,
    rootRows,
    speedRows,
    qualityRows,
    sourceRows,
    subRows,
    audioRows,
    onPickSpeed,
    onPickQuality,
    onPickSource,
    onPickAudio,
    onPickSubs,
    onNavigateMenu,
    onCloseMenu,
    subsStyleProp,
    onSubsSize,
    onSubsPosition,
    onSubsPositionFrac,
    onSubsBackground,
    onSubsColor,
    onSubsDelay,
    debugOverlay,
    setDebugOverlay,
    customSpeedOpen,
    customSpeedText,
    setCustomSpeedText,
    applyCustomSpeed,
    setCustomSpeedOpen,
    episodes,
    onPickEpisode,
    onClosePanel,
    handleVisibleNumbers,
    debugSnapshotRef,
    playerRef,
    error,
    failure,
    offline,
    sourceHops,
    offlineResumeAt,
    onRetry,
    onChangeSource,
  } = props;

  if (!linkOk) {
    return (
      <View style={styles.root}>
        <StatusBar hidden />
        <InvalidLinkCard onBack={onBack} />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      {Platform.OS === 'android' ? <NavigationBar hidden /> : null}

      <VideoView
        key={videoViewRevision}
        ref={videoViewRef}
        player={player}
        style={StyleSheet.absoluteFill}
        nativeControls={false}
        contentFit="contain"
        allowsPictureInPicture={pipSupported}
        // LEAVING THE APP WHILE PLAYING HAND THE VIDEO TO THE SYSTEM. Android 12+
        // and iOS enter PiP on their own here; older Android ignores the prop and
        // the background rule above pauses instead, which is the correct
        // fallback rather than a silent audio stream behind a locked screen.
        startsPictureInPictureAutomatically={shouldAutoEnterPip(pipSupported, playing)}
        onPictureInPictureStart={onPipStart}
        onPictureInPictureStop={onPipStop}
        surfaceType={surfaceType}
        onFirstFrameRender={onFirstFrame}
      />

      <SubtitleStage
        style={subtitleStyle}
        bottomOffset={barHeight}
        topOffset={chromeTop}
        sideInset={sideInset}
        // Subtitles belong to a picture. While the stage covers the frame, or
        // the new item has no frame yet, or the pipeline is preparing, they
        // must not draw over black/paused video.
        hidden={
          loadStageUp ||
          !pictureUp ||
          startingPlayback ||
          playerLoading ||
          (qualityPreparing && desiredPlayingRef.current)
        }
      />

      {/* A scrim only while the chrome is up, so the title and timeline stay
          readable over a bright frame without dimming the video at rest. */}
      {/* No scrim behind the stage: its gradients exist to keep the title and
          the timeline readable over a live frame, and during a load there is
          neither — they would just dim the art the stage is already dimming. */}
      {loadStageUp ? null : (
        <Scrim locked={locked} panelOpen={panelOpen} menu={menu} scrubActive={scrubActive} />
      )}

      {loadStageUp ? (
        <LoadingStage
          // Banner first: it is the widest art AniList has, and at 50% opacity
          // behind a 74% wash only the colour field survives anyway.
          art={art}
          episode={epNum}
          episodeTitle={episodeTitle}
          // The order is the order things actually happen; `resolving` is the
          // scrape, and it outranks a stale `recovering` from the previous item.
          phase={resolving ? 'resolving' : recovering ? 'recovering' : 'loading'}
        />
      ) : null}

      <GestureSurface
        // NOT `!locked`. The gesture surface has to stay live while the controls
        // are locked, because a tap on the locked frame is what wakes the unlock
        // affordance — disabling it here would make the small unlock button the
        // ONLY exit, which is exactly the accidental-pocket-unlock trap the lock
        // exists to avoid. `locked` is handled inside the handlers instead.
        // The switch gate rides along with the panels, and it takes the WHOLE
        // surface: a double-tap seek would land on the item being replaced, and
        // a single tap would only raise an overlay that describes that item. The
        // exit during a transition is the back arrow `TopBar` keeps in its
        // `off` mode, not a tap.
        // PiP disables the surface as well: a tap in a 200dp window must land
        // on the one control in it, not raise a full-size chrome scaled down.
        // THE STAGE TAKES IT TOO. There is nothing on this frame to seek or to
        // pause while the episode is being scraped, so a tap can only raise a
        // chrome that would be wrong about every value on it. The exit during a
        // load is the back arrow, exactly as it is during a transition.
        enabled={!menu && !panelOpen && !switching && !pipOn && !stageUp}
        locked={locked}
        swipeSides={swipeSides}
        boostRate={boostRate}
        handlers={gestureHandlers}
      />

      <TopBar
        title={title}
        episode={epNum}
        episodeLabel={episodeTitle}
        onBack={onBack}
        onEpisodes={onOpenEpisodes}
        onLock={onToggleLock}
        onSettings={onToggleSettingsMenu}
        settingsActive={menu === 'root' || menu === 'subsSettings' || menu === 'playback'}
        onPip={onPip}
        pipAvailable={pipSupported}
        locked={locked}
        off={controlsOff}
        insets={insets}
      />

      <CenterTransport
        playing={playing}
        // `seekPending` closes the gap the health monitor structurally
        // cannot: right after a seek (or a source/quality replace) the buffer
        // readout is unknowable, which `observeHealth` answers with
        // `unknown` — a verdict that produces no ring. But the picture IS
        // frozen, and "frozen with a pause icon" is the one state a player
        // must not show without a word. The seek's own issue is the honest
        // signal; the ring clears from the `timeUpdate` listener the moment
        // frames resume.
        buffering={buffering && !loadStageUp}
        bufferingLabel={offlineWaiting ? 'Waiting for network' : null}
        hasPrev={epNum > 1}
        // Aired, not the season total: ⏭ must dim on the last RELEASED episode
        // of an airing show, exactly where the countdown declines to fire.
        hasNext={nextAired != null}
        onPlayPause={onPlayPause}
        onPrev={onPrev}
        onNext={onNext}
        // NOT `controlsOff`: a paused load keeps the cover up but the transport
        // has to stay reachable, or ▶ is missing from the one state that needs
        // it.
        off={switching || stageUp || transportCovered}
      />

      <BottomBar
        player={player}
        skip={skipWindow}
        onSeek={seekTo}
        position={positionSV}
        positionKnown={resumeSettled}
        onScrubActive={onScrubActive}
        activeMenu={menu}
        // `x`, not `×`. The multiplication sign was here three times over-encoded
        // and the button rendered `Ãƒâ€\"`. Plain ASCII also matches every other
        // speed readout in the app — the menu (`${formatRate(s)}x`), the boost
        // pill, and the player settings page.
        speedLabel={`${formatRate(effectiveRate(speed))}x`}
        qualityLabel={qualityLabel}
        sourceLabel={sources.length > 1 ? `${srcIndex + 1}/${sources.length}` : 'Source'}
        subsLabel={subsLabel}
        hasSubs={tracks.length > 0}
        audioLabel={audio === 'dub' ? 'Dub' : 'Sub'}
        onMenu={setMenu}
        insets={insets}
        onMeasure={onBarMeasure}
        initialTrackWidth={initialTrackWidth}
        onTrackWidth={onTrackWidth}
        off={controlsOff}
      />

      {/**
       * The skip button, AT SCREEN LEVEL — outside the chrome, so a marker's
       * button survives the chrome hiding (see `skipButton` above for the
       * two-jobs-one-seat design). `barHeight`-anchored (measured): the
       * offset is measured, not hardcoded, so the button sits just above the
       * bar in every state and does not move when the chrome hides. Mounted
       * after the gesture surface, so the button — not the double-tap zone —
       * wins the touch that lands on it.
       */}
      <SkipButtonHost
        activeSkip={activeSkip}
        locked={locked}
        panelOpen={panelOpen}
        scrubActive={scrubActive}
        barHeight={barHeight}
        // A skip button floating over the loading art is the same two-layers
        // problem as the bar: it names a moment in an episode with no picture.
        switching={controlsOff}
        insets={insets}
        seekWithGrace={seekWithGrace}
        player={player}
        durationRef={durationRef}
        positionRef={positionRef}
      />

      {/* Bottom-LEFT: the skip button owns the right edge above the bar, and
          an outro marker is exactly when both are on screen together. */}
      <NextEpisodeCard
        number={locked ? null : upNext}
        title={
          upNext == null
            ? null
            : (sourceEpisodes.find((e) => e.number === upNext)?.title ?? null)
        }
        seconds={AUTO_ADVANCE_SECONDS}
        bottom={barHeight + ABOVE_BAR_GAP}
        left={insets.left + 20}
        onAdvance={onAdvance}
        onCancel={onCancelAdvance}
      />

      {locked ? <UnlockAffordance onUnlock={onToggleLock} insets={insets} /> : null}

      {/* ALWAYS MOUNTED, driven by `visible`: a pick sets the view to null
          while the panel must still animate out — a conditional mount here
          would cut the exit frame dead. The panel latches its own content for
          the exit and calls `onClose` when it finishes leaving. Opens at the
          section the trigger names; the settings chip opens at the root. */}
      <SettingsPanel
        visible={menu}
        title={menuTitle(menu, audio)}
        rows={
          menu === 'root'
            ? rootRows
            : menu === 'speed'
              ? speedRows
              : menu === 'quality'
                ? qualityRows
                : menu === 'source'
                  ? sourceRows
                  : menu === 'subs'
                    ? subRows
                    : menu === 'audio'
                      ? audioRows
                      : []
        }
        onPick={
          menu === 'speed'
            ? onPickSpeed
            : menu === 'quality'
              ? onPickQuality
              : menu === 'source'
                ? onPickSource
                : menu === 'audio'
                  ? onPickAudio
                  : onPickSubs
        }
        onNavigate={onNavigateMenu}
        onClose={onCloseMenu}
        insets={insets}
        // Subtitle settings live IN the panel (the drill-in's last entry), so
        // size/position/style are adjustable mid-episode — the same keys and
        // semantics the settings page writes, not a second copy of them.
        subsStyle={subsStyleProp}
        onSubsSize={onSubsSize}
        onSubsPosition={onSubsPosition}
        onSubsPositionFrac={onSubsPositionFrac}
        onSubsBackground={onSubsBackground}
        onSubsColor={onSubsColor}
        onSubsDelay={onSubsDelay}
        debugOverlay={debugOverlay}
        onDebugOverlay={setDebugOverlay}
      />

      <CustomSpeedCard
        visible={customSpeedOpen}
        text={customSpeedText}
        onChangeText={setCustomSpeedText}
        onApply={applyCustomSpeed}
        onClose={() => setCustomSpeedOpen(false)}
      />

      <EpisodePanel
        visible={panelOpen}
        episodes={episodes}
        loading={resolving}
        current={epNum}
        onPick={onPickEpisode}
        onClose={onClosePanel}
        insets={insets}
        onVisibleNumbers={handleVisibleNumbers}
      />

      {PLAYER_DEBUG_ENABLED && debugOverlay ? (
        <PlayerDebugOverlay debugRef={debugSnapshotRef} playerRef={playerRef} />
      ) : null}

      {/* ALWAYS MOUNTED, driven by `visible`: a reconnect clears the error at
          once, and the offline card fades out on its own before it unmounts. */}
      <OfflineCard
        visible={error === OFFLINE_MESSAGE}
        resumeAt={offlineResumeAt}
        sourceCount={sources.length}
        changeSourceLeft={CHANGE_SOURCE_HOPS - sourceHops}
        onRetry={onRetry}
        onChangeSource={onChangeSource}
        onBack={onBack}
      />

      {error && error !== OFFLINE_MESSAGE ? (
        <PlaybackErrorCard
          headline={failure ? failure.headline : error}
          detail={
            failure &&
            !offline &&
            failure.kind !== 'offline' &&
            failure.detail !== failure.headline
              ? failure.detail
              : null
          }
          sourceCount={sources.length}
          changeSourceLeft={CHANGE_SOURCE_HOPS - sourceHops}
          onRetry={onRetry}
          onChangeSource={onChangeSource}
          onBack={onBack}
        />
      ) : null}
    </View>
  );
}
