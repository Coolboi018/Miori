// Named transforms for the Gotaku backend (see lib/extensions/gotaku).

import { createGotakuExtension } from '../gotaku';

export async function gotakuMatch(
  anilistId: number,
  idMal?: number | null,
  hint?: any
): Promise<boolean> {
  const ext = createGotakuExtension();
  const m = await ext.match(anilistId, idMal ?? null, hint);
  return !!m.available;
}

export async function gotakuEpisodes(
  anilistId: number,
  idMal?: number | null,
  hint?: any
): Promise<any> {
  const ext = createGotakuExtension();
  return ext.episodes(anilistId, idMal ?? null, hint);
}

export async function gotakuFlow(
  anilistId: number,
  ep: number,
  idMal?: number | null,
  hint?: any
): Promise<any> {
  const ext = createGotakuExtension();
  const srcs = await ext.resolve(anilistId, ep, idMal ?? null, hint);
  // An empty list is an answer (no dub for this episode). The engine turns it
  // into "no dub" for a dub request and into an error for sub. Never throw it
  // here: a thrown error would read as a retryable failure.
  return srcs.map((s) => ({
    url: s.url,
    container: s.container,
    headers: s.headers,
    quality: s.quality,
    // The language must survive the mapping. Dropping it here tagged every
    // Gotaku row as sub in the engine and hid real dub streams.
    audio: s.audio,
    subtitles: s.subtitles,
    intro: s.intro,
    outro: s.outro,
  }));
}
