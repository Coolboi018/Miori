// DEV-ONLY playback probe. Not part of the shipped app.
//
// The media proxy and the hls.js backend are two halves that can each look
// correct while the pair does not play: the playlist can rewrite perfectly and
// still fail at MediaSource, or hls.js can attach and every fragment can fail
// in the custom loader. The only way to know is to actually play something.
//
// main.ts injects this as a `<script>` during MIORI_SMOKE and calls
// `window.__mioriProbe(url)` against a public test master.

import Hls from 'hls.js';

import { FetchLoader } from '../../lib/player/web/hlsLoader';

declare global {
  interface Window {
    __mioriProbe?: (url: string) => Promise<Record<string, unknown>>;
  }
}

window.__mioriProbe = (url: string) =>
  new Promise<Record<string, unknown>>((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.style.position = 'fixed';
    video.style.width = '2px';
    video.style.height = '2px';
    video.style.opacity = '0.01';
    document.body.appendChild(video);

    const heights: number[] = [];
    let fragments = 0;
    let settled = false;
    /**
     * The two inputs the silence guard's answer is built from.
     *
     * `PlayerScreen` fails a source over when `availableAudioTracks` is empty,
     * and the web player never fills that list — so on desktop every source was
     * judged silent. The accessor reports the master's renditions when hls.js
     * has them, and otherwise proves muxed audio by Chromium's own decoded-byte
     * counter. This reports both, on a stream that is really playing, so the
     * read has evidence behind it rather than an assumption.
     */
    const audioProbe = () => ({
      audioDecoded: (video as unknown as { webkitAudioDecodedByteCount?: number })
        .webkitAudioDecodedByteCount,
      audioRenditions: hls.audioTracks.length,
      videoWidth: video.videoWidth,
    });

    const finish = (extra: Record<string, unknown>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const buffered = video.buffered;
      resolve({
        heights,
        fragments,
        duration: Number.isFinite(video.duration) ? video.duration : -1,
        readyState: video.readyState,
        currentTime: Math.round(video.currentTime * 100) / 100,
        bufferedEnd: buffered.length ? Math.round(buffered.end(buffered.length - 1) * 100) / 100 : 0,
        ...extra,
      });
      video.remove();
    };

    const hls = new Hls({ loader: FetchLoader as never, enableWorker: true });

    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      heights.push(...hls.levels.map((level) => Math.round(level.height ?? 0)));
      void video.play().catch(() => undefined);
    });

    hls.on(Hls.Events.FRAG_LOADED, () => {
      fragments += 1;
      // A couple of segments plus a moving playhead is real playback; the
      // buffered range alone can be satisfied by the first fragment.
      if (fragments >= 2 && video.currentTime > 0.2)
        setTimeout(() => finish({ played: true, ...audioProbe() }), 1200);
    });

    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      finish({ played: false, error: `${data.type}: ${data.details}` });
    });

    const timer = setTimeout(() => finish({ played: false, error: 'timeout' }), 14000);

    hls.loadSource(url);
    hls.attachMedia(video);
  });
