// The `expo-video` backend for web/desktop, resolved in by a Metro alias.
//
// WHY THIS FILE EXISTS. `expo-video`'s web build is a real `VideoPlayer`
// implementation over a bare `<video>` element — but it has NO HLS support
// (verified: zero `hls`/`m3u8` references in `VideoPlayer.web.js`). Chrome does
// not play `.m3u8` natively, so every source in this app would fail on desktop.
//
// WHY IT EXTENDS INSTEAD OF REIMPLEMENTING. The real web build already supplies
// the whole surface `PlayerScreen` touches — `playingChange`/`timeUpdate`/
// `statusChange`/`playToEnd` events, `bufferedPosition`, `seekBy`, volume,
// playback rate, `preservesPitch`, and the multiple-mounted-videos
// synchronisation. Reimplementing that would be reimplementing a working player
// to add one missing format. So this subclasses it and overrides only what HLS
// changes:
//
//   mountVideoView / unmountVideoView   attach and tear down hls.js
//   replace                             route the source through hls.js
//   maxResolution                       pin a rung via `autoLevelCapping`
//   videoTrack                          report the live level's height
//
// THE ONE RULE IT HONOURS FROM ANDROID (`lib/player/rung.ts`): a quality choice
// pins the ABR ceiling, it does NOT swap the variant URL. Swapping the URL on a
// separate-audio master desynchronises the audio rendition, which is exactly the
// class of bug the native player already paid for.

import {
  useReleasingSharedObjectWithLifecycle,
  type SharedObject,
} from 'expo-modules-core';
import Hls from 'hls.js';
import { createElement, forwardRef, useMemo, useState, type ComponentType } from 'react';
import { StyleSheet } from 'react-native';

import VideoPlayerWeb, {
  getSourceUri,
} from 'expo-video/build/VideoPlayer.web';
import type { AudioTrack, VideoSource, VideoTrack } from 'expo-video/build/VideoPlayer.types';
import WebVideoView from 'expo-video/build/VideoView.web';
import type { VideoViewProps } from 'expo-video/build/VideoView.types';

import { FetchLoader } from './hlsLoader';

export type * from 'expo-video/build/VideoPlayer.types';

interface SourceWithHeaders {
  uri?: string;
  headers?: Record<string, string>;
  contentType?: string | null;
  assetId?: number;
}

interface VideoSizeLike {
  width: number;
  height: number;
}

interface StreamBridge {
  proxifySync(url: string, headers: Record<string, string>): string;
}

/**
 * Diagnostics. Off unless the shell was started with `MIORI_DIAG=1` (which makes
 * the preload expose `window.miori.diag`), so a shipped build pays nothing.
 */
const diagOn = (): boolean =>
  (globalThis as { miori?: { diag?: boolean } }).miori?.diag === true;

function diag(...args: unknown[]): void {
  if (diagOn()) console.log('[miori:player]', ...args);
}

function streamBridge(): StreamBridge | undefined {
  const w = globalThis as { miori?: { stream?: StreamBridge } };
  return w.miori?.stream;
}

/** True when this source is an HLS playlist rather than a progressive file. */
function isHlsSource(source: VideoSource | null, uri: string | null): boolean {
  const declared = (source as SourceWithHeaders | null)?.contentType;
  if (declared === 'hls') return true;
  if (declared === 'progressive') return false;
  // 'auto' (or unlabelled): the URL is the only evidence there is.
  return !!uri && /\.m3u8(\?|$)/i.test(uri);
}

/**
 * The URI the `<video>`/hls.js should actually request.
 *
 * Sources carry headers the CDN demands (`Referer`, `Origin`, a specific UA) and
 * a renderer cannot set them — Chromium strips them. So any source with headers
 * is routed through the media proxy, which makes the request in the main process
 * with those headers attached. A sourceless/CDN that needs nothing is left alone.
 */
function resolveMediaUri(source: VideoSource | null): string | null {
  const uri = getSourceUri(source as never);
  if (!uri) return null;
  const headers = (source as SourceWithHeaders | null)?.headers;
  if (!headers || Object.keys(headers).length === 0) return uri;
  const bridge = streamBridge();
  if (!bridge) return uri; // plain browser: no proxy available, try the URL as-is
  try {
    return bridge.proxifySync(uri, headers);
  } catch {
    return uri;
  }
}

export class HlsVideoPlayerWeb extends VideoPlayerWeb {
  private _hlsByVideo = new Map<HTMLVideoElement, Hls>();
  private _maxResolution: VideoSizeLike | null = null;
  private _currentWidth = 0;
  private _currentHeight = 0;
  /**
   * THE VIEWER'S PLAY INTENT, as this player has to keep it for itself.
   *
   * `play()` is only a REQUEST. On Android `replaceAsync` resolves after the
   * native item is prepared, so a `play()` right behind it always lands. Here it
   * is called against a `<video>` whose MediaSource hls.js is still opening —
   * Chromium answers `play()` on a source-less element by leaving it PAUSED, and
   * nothing ever asks again. The stream then sits at 0:00 (or at a resumed
   * position), no `timeUpdate` ever fires, and the screen keeps its cover up
   * forever: exactly the "picture behind a permanent Loading…" report.
   *
   * So the request is REMEMBERED and re-issued the moment the element can honour
   * it (`loadeddata`/`canplay`). `pause()` is the only thing that clears it.
   */
  private _wantsPlay = true;

  constructor(source: VideoSource | null) {
    super(source as never);

    // `maxResolution` and `videoTrack` are declared as PLAIN FIELDS on the
    // parent, and a field creates an own DATA property on the instance. An
    // accessor declared in the class body cannot replace it (and TypeScript
    // rejects the override outright), so the accessors are installed here,
    // where they redefine the own property directly.
    //
    // Without this, quality pinning would assign to a field nothing reads and
    // the quality menu would silently do nothing.
    Object.defineProperty(this, 'maxResolution', {
      configurable: true,
      enumerable: true,
      get: () => this._maxResolution,
      set: (value: VideoSizeLike | null) => {
        this._maxResolution = value ?? null;
        for (const hls of this._hlsByVideo.values()) this._applyLevelCap(hls);
      },
    });

    Object.defineProperty(this, 'videoTrack', {
      configurable: true,
      enumerable: true,
      get: () => this._videoTrackInfo(),
    });

    // Same reason as above (`availableAudioTracks` is an own field on the
    // parent), and the stakes are higher: this list is the ONLY thing the
    // screen's silence guard reads.
    Object.defineProperty(this, 'availableAudioTracks', {
      configurable: true,
      enumerable: true,
      get: () => this._audioTrackList(),
    });
  }

  // ── audio ──────────────────────────────────────────────────────────────────

  /**
   * What the silence guard sees, and why this is not cosmetic.
   *
   * `PlayerScreen` treats a zero-length `availableAudioTracks` as "this stream
   * has a picture and no sound" and FAILS OVER: an HLS master with a separate
   * audio rendition, opened as a bare variant URL, plays forever in silence
   * without raising anything, so that read is the only evidence there is.
   *
   * The stock web player leaves this array empty for its whole life — it has no
   * audio-track support at all — so on desktop EVERY source was judged silent a
   * few seconds after its first frame, hopped away, and the stable heartbeat
   * handed the allowance back twenty seconds later. That is the source walk with
   * no cause in it: hop, hop, hop, for as long as the episode is open.
   *
   * Chromium counts the audio bytes it has actually DECODED, which is the one
   * honest answer on this platform: `hls.audioTracks` lists a master's separate
   * renditions and says nothing about a muxed variant, and a `length > 0` built
   * out of that would hide the exact silence this read exists to catch.
   */
  private _audioTrackList(): AudioTrack[] {
    const video = [...(this._mountedVideos as Set<HTMLVideoElement>)][0];
    const decoded = (video as unknown as { webkitAudioDecodedByteCount?: number } | undefined)
      ?.webkitAudioDecodedByteCount;
    // Only a PLAYING element is evidence: a paused one has decoded nothing, and
    // the guard's timer does not wait for the viewer to press play.
    const judgeable = video != null && !video.paused && video.currentTime > 0.5;
    if (judgeable && typeof decoded === 'number' && decoded <= 0) return [];

    const renditions = [...this._hlsByVideo.values()][0]?.audioTracks ?? [];
    if (renditions.length > 0) {
      return renditions.map((track, index) => ({
        id: track.name || track.lang || `audio-${index}`,
        language: track.lang ?? '',
        title: track.name || track.lang || `Audio ${index + 1}`,
        isDefault: track.default === true,
      })) as unknown as AudioTrack[];
    }
    // Muxed audio (the ordinary case): one unnamed track, which is what it is.
    return [{ id: 'default', language: '', title: 'Default', isDefault: true } as unknown as AudioTrack];
  }

  // ── quality ────────────────────────────────────────────────────────────────

  /**
   * The ladder hls.js actually parsed, in the app's `HlsVariant` shape.
   *
   * The quality sheet normally learns the rungs by fetching the master a second
   * time (`listVariants`). On desktop that is a needless network dependency: the
   * player has already downloaded and parsed the same master, so a slow or
   * blocked CDN could leave a perfectly adaptive stream with an EMPTY quality
   * list. `PlayerScreen` asks for this first and only falls back to the extra
   * fetch when there is nothing here yet (e.g. the menu opened before the
   * manifest landed).
   *
   * `separateAudio: true` is deliberate: a desktop pick is always applied as a
   * `maxResolution` ceiling, never as a variant-URL swap (see `_applyLevelCap`).
   */
  getHlsVariants(): Array<{
    url: string;
    bandwidth: number;
    width?: number;
    height?: number;
    label: string;
    separateAudio: boolean;
  }> {
    const hls = [...this._hlsByVideo.values()][0];
    if (!hls?.levels?.length) return [];
    const seen = new Set<string>();
    const out: Array<{
      url: string;
      bandwidth: number;
      width?: number;
      height?: number;
      label: string;
      separateAudio: boolean;
    }> = [];
    for (const level of hls.levels) {
      const height = Math.round(level.height ?? 0);
      if (!height) continue;
      const label = `${height}p`;
      if (seen.has(label)) continue;
      seen.add(label);
      out.push({
        url: level.url?.[0] ?? '',
        bandwidth: level.bitrate ?? 0,
        width: level.width ? Math.round(level.width) : undefined,
        height,
        label,
        separateAudio: true,
      });
    }
    return out.sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
  }

  /**
   * What the quality chip reads, in expo-video's `VideoTrack` shape.
   *
   * `size` is the live level's dimensions, not the container's — that is what
   * makes the "now 540p" label tell the truth instead of repeating what was
   * asked for.
   */
  private _videoTrackInfo(): VideoTrack | null {
    if (!this._currentHeight) return null;
    return {
      id: `${this._currentHeight}p`,
      url: '',
      size: { width: this._currentWidth, height: this._currentHeight },
      mimeType: 'video/mp2t',
      bitrate: 0,
      averageBitrate: 0,
      peakBitrate: 0,
      frameRate: 0,
      codec: '',
      language: '',
      isDefault: false,
      type: 'video',
    } as unknown as VideoTrack;
  }

  /**
   * Cap the ABR ladder at the requested height, or lift the cap.
   *
   * `autoLevelCapping` is the highest level hls.js may auto-select — so this is
   * a ceiling, not an immediate switch, which is what makes it safe to apply
   * mid-playback. -1 lifts it entirely.
   */
  private _applyLevelCap(hls: Hls): void {
    const wanted = this._maxResolution?.height ?? 0;
    if (!wanted) {
      hls.autoLevelCapping = -1;
      return;
    }
    let best = -1;
    hls.levels.forEach((level, index) => {
      const height = level.height ?? 0;
      if (height > wanted) return;
      if (best === -1 || height > (hls.levels[best].height ?? 0)) best = index;
    });
    // No level under the cap means the source does not offer that rung at all;
    // leaving the cap lifted keeps the episode watchable instead of blank.
    hls.autoLevelCapping = best;
  }

  // ── hls lifecycle ──────────────────────────────────────────────────────────

  /** Start playback if the viewer asked for it and the element can do it now. */
  private _playIfWanted(video: HTMLVideoElement): void {
    if (!this._wantsPlay || !video.paused) return;
    void video.play().catch((error: unknown) => {
      // Still not playable (another segment is being appended) — the next
      // `canplay` tries again; a rejection is not an error to report.
      diag('play-rejected', error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    });
  }

  /** The intent, not the pipeline: `super.play()` alone cannot be retried. */
  play(): void {
    this._wantsPlay = true;
    super.play();
    for (const video of this._mountedVideos as Set<HTMLVideoElement>) this._playIfWanted(video);
  }

  pause(): void {
    this._wantsPlay = false;
    super.pause();
  }

  mountVideoView(video: HTMLVideoElement): void {
    super.mountVideoView(video);
    const uri = resolveMediaUri(this.src as VideoSource | null);
    if (uri) this._attach(video, uri);
  }

  unmountVideoView(video: HTMLVideoElement): void {
    this._hlsByVideo.get(video)?.destroy();
    this._hlsByVideo.delete(video);
    super.unmountVideoView(video);
  }

  replace(source: VideoSource): void {
    const uri = resolveMediaUri(source);
    diag('replace', isHlsSource(source, getSourceUri(source as never)) ? 'hls' : 'progressive', uri?.slice(0, 96));
    if (!uri || !isHlsSource(source, getSourceUri(source as never))) {
      // Progressive (mp4/webm) is exactly what the parent already does, and
      // Chromium plays it natively — including Range seeking through the proxy.
      for (const hls of this._hlsByVideo.values()) hls.destroy();
      this._hlsByVideo.clear();
      super.replace(source as never);
      return;
    }

    for (const video of this._mountedVideos as Set<HTMLVideoElement>) {
      try {
        video.pause();
      } catch {
        /* a detached element cannot be paused — the attach below still applies */
      }
      this._attach(video, uri);
      this._playIfWanted(video);
    }

    this.previousSrc = this.src as never;
    this.src = source as never;
    this.playing = true;
  }

  async replaceAsync(source: VideoSource): Promise<void> {
    this.replace(source);
  }

  private _attach(video: HTMLVideoElement, uri: string): void {
    this._hlsByVideo.get(video)?.destroy();
    this._hlsByVideo.delete(video);

    // A native `src` must not survive into the attach below. Assigning one
    // starts a load of the RAW URL (which Chromium cannot play as HLS) and
    // races the MediaSource hls.js is about to create on this element.
    if (video.hasAttribute('src')) video.removeAttribute('src');

    if (!Hls.isSupported()) {
      // Safari/Firefox can play HLS natively; use that rather than failing.
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = uri;
        return;
      }
      this._setStatus('error');
      return;
    }

    const hls = new Hls({
      // Everything hls.js asks for is fetched through the media proxy, and the
      // proxy scheme only grants `supportFetchAPI` — hence the custom loader.
      loader: FetchLoader as never,
      enableWorker: true,
      // The app owns subtitle rendering entirely (lib/subtitles + cueStore), so
      // hls.js must not try to publish its own text tracks.
      subtitleTrackController: undefined,
    });

    diag('attach', 'mounted=' + this._mountedVideos.size, uri.slice(0, 96));

    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      diag('manifest', 'levels=' + hls.levels.length);
      this._applyLevelCap(hls);
      this._setStatus('readyToPlay');
    });

    hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
      const level = hls.levels[data.level];
      if (!level) return;
      const previousHeight = this._currentHeight;
      this._currentHeight = Math.round(level.height ?? 0);
      this._currentWidth = Math.round(level.width ?? 0);
      if (previousHeight !== this._currentHeight) {
        this._emitTrackChange();
      }
    });

    hls.on(Hls.Events.ERROR, (_event, data) => {
      // Only a fatal error is a verdict. A single 404 on a segment is something
      // hls.js retries and recovers from, and reporting it would trip the
      // screen's failover for a source that is fine.
      if (!data.fatal) return;
      diag('hls-fatal', data.type, data.details, 'mediaErr=' + (video.error?.code ?? 0));
      this._setError(`HLS ${data.type}: ${data.details}`);
    });

    if (diagOn()) {
      for (const name of ['loadstart', 'loadeddata', 'canplay', 'playing', 'pause', 'waiting'] as const) {
        video.addEventListener(name, () =>
          diag('video:' + name, 'rs=' + video.readyState, 't=' + video.currentTime.toFixed(2))
        );
      }
      const sampler = setInterval(() => {
        if (!this._hlsByVideo.has(video)) {
          clearInterval(sampler);
          return;
        }
        diag(
          'sample',
          'status=' + this.status,
          't=' + video.currentTime.toFixed(2),
          'paused=' + video.paused,
          'rs=' + video.readyState,
          'audio=' + this.availableAudioTracks.length,
          'playing=' + this.playing
        );
      }, 3000);
    }

    this._hlsByVideo.set(video, hls);
    hls.loadSource(uri);
    hls.attachMedia(video);
    this._applyLevelCap(hls);

    // THE RETRY THE API DOES NOT GIVE US. `play()` before the MediaSource has
    // data is dropped, so the request is re-issued every time the element says
    // it can play until one of them takes. `once: false` deliberately: a rebuffer
    // also fires `canplay`, and a viewer who unpaused during it deserves the
    // same treatment. `_playIfWanted` is a no-op when already playing.
    const kick = (): void => this._playIfWanted(video);
    video.addEventListener('loadeddata', kick);
    video.addEventListener('canplay', kick);
    video.addEventListener('loadedmetadata', kick);
    kick();
  }

  private _emitTrackChange(): void {
    this.emit('videoTrackChange', {
      videoTrack: this._videoTrackInfo() as never,
      oldVideoTrack: null as never,
    });
  }

  /** The parent's `status` setter is private; this is the only route to it. */
  private _setStatus(value: 'idle' | 'loading' | 'readyToPlay' | 'error'): void {
    diag('status', value);
    (this as unknown as { status: string }).status = value;
  }

  private _setError(message: string): void {
    diag('status-error', message);
    (this as unknown as { _error: { message: string } })._error = { message };
    this._setStatus('error');
  }

  /**
   * Buffer head, measured on the video element.
   *
   * The Android lesson applies: "0 while buffering" is not "no buffer". If the
   * playhead sits in a hole between buffered ranges, the end of the LAST range
   * is returned rather than 0, because a progress bar that collapses to zero
   * mid-episode reads as a broken stream.
   */
  get bufferedPosition(): number {
    const video = [...(this._mountedVideos as Set<HTMLVideoElement>)][0];
    if (!video) return 0;
    const { buffered, currentTime } = video;
    for (let i = 0; i < buffered.length; i += 1) {
      if (currentTime >= buffered.start(i) - 0.1 && currentTime <= buffered.end(i)) {
        return buffered.end(i);
      }
    }
    return buffered.length ? buffered.end(buffered.length - 1) : 0;
  }
}

// ── the <video> element, without the raw source ─────────────────────────────
//
// WHY THIS WRAPPER EXISTS. `VideoView.web` binds the element's `src` straight to
// the player's source URI:
//
//   <video src={getSourceUri(props.player?.src)} />
//
// On Android that prop is inert. Here it is the exact bug that made playback
// start once and then reload instantly, forever: the URL is the RAW upstream
// (an `.m3u8`, without the CDN headers that route it through `miori-stream://`),
// Chromium cannot play it, and — decisively — assigning `src` on a media element
// fed by a MediaSource DETACHES that source. So the sequence was: hls.js
// attaches and plays, the next render re-commits the attribute, the
// MediaSource detaches, the element errors, the screen fails over, the failover
// replace re-renders, the attribute is set again — a full reload every few
// hundred milliseconds.
//
// So the element is never told a source. hls.js gives it a MediaSource, and the
// progressive (mp4/webm) path sets `src` imperatively in `super.replace`. The
// player keeps its own `src`; only this DOM binding is hidden.

/** One facade per player, so the `player` prop stays referentially stable. */
const viewFacades = new WeakMap<object, object>();

function playerForView<T extends object>(player: T | null | undefined): T | null | undefined {
  if (!player) return player;
  const cached = viewFacades.get(player);
  if (cached) return cached as T;
  // A Proxy rather than a hand-written stub: the members `VideoView` reads today
  // (`mountVideoView`, `unmountVideoView`, the audio-node pair) must stay BOUND
  // to the real player — an unbound call loses `_mountedVideos` and silently
  // attaches nothing — and anything it reads tomorrow keeps working too.
  const facade = new Proxy(player, {
    get(target, property) {
      if (property === 'src') return null;
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, property, value) {
      return Reflect.set(target, property, value, target);
    },
  });
  viewFacades.set(player, facade);
  return facade as T;
}

/**
 * The element fills its box, whatever React Native style the caller passed.
 *
 * `VideoView.web` hands `style` to a DOM `<video>` verbatim
 * (`mapStyles` is only `StyleSheet.flatten`) — and React Native layout keys mean
 * nothing to CSS. The player is laid out with `flex: 1`, which a `<video>`
 * ignores, so the element collapsed to its intrinsic size in the top-left
 * corner of a black box: exactly the reported picture, and it survives a
 * quality switch because it is the element's box, not the stream, that is wrong.
 *
 * The caller's style still wins wherever it actually names a box; this only
 * supplies the fill the flex layout was meant to produce.
 */
const FILL_STYLE = {
  position: 'absolute',
  top: 0,
  left: 0,
  width: '100%',
  height: '100%',
  backgroundColor: '#000',
} as const;

const WebView = WebVideoView as unknown as ComponentType<Record<string, unknown>>;

export const VideoView = forwardRef<unknown, VideoViewProps>((props, ref) => {
  const player = useMemo(() => playerForView(props.player ?? null), [props.player]);
  const style = useMemo(
    () => [FILL_STYLE, StyleSheet.flatten(props.style as never)],
    [props.style]
  );
  return createElement(WebView, { ...props, player, style, ref });
});
VideoView.displayName = 'MioriVideoView';

// ── the module's public surface — exactly what the app imports ───────────────

export function useVideoPlayer(
  source: VideoSource | null,
  setup?: (player: HlsVideoPlayerWeb) => void,
  _playerBuilderOptions?: unknown
): HlsVideoPlayerWeb {
  const parsedSource = typeof source === 'string' ? { uri: source } : source;
  const [forceRecreateCount, setForceRecreateCount] = useState(0);

  // Same lifecycle as the package's web hook (recreate only when a replace has
  // failed), so a source change is a `replaceAsync` rather than a teardown.
  return useReleasingSharedObjectWithLifecycle(
    {
      factory: () => {
        const player = new HlsVideoPlayerWeb(parsedSource as VideoSource | null);
        setup?.(player);
        return player;
      },
      shouldRecreate: (_player, { previousDependencies, dependencies }) =>
        previousDependencies[1] !== dependencies[1],
      update: (player) =>
        player.replaceAsync(parsedSource as VideoSource).catch(() => {
          setForceRecreateCount((count) => count + 1);
        }),
    },
    [JSON.stringify(source), forceRecreateCount]
  ) as unknown as HlsVideoPlayerWeb & SharedObject;
}

export function createVideoPlayer(source: VideoSource | null): HlsVideoPlayerWeb {
  return new HlsVideoPlayerWeb(source);
}

export function isPictureInPictureSupported(): boolean {
  return typeof document !== 'undefined' && document.pictureInPictureEnabled === true;
}

/** Desktop keeps no video on disk — the Android disk cache is a native-only concern. */
export async function clearVideoCacheAsync(): Promise<void> {}

export async function setVideoCacheSizeAsync(_size: number): Promise<void> {}

export async function getCurrentVideoCacheSize(): Promise<number> {
  return 0;
}
