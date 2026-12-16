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
  if (!srcs.length) throw new Error('gotaku: no sources');
  return srcs.map((s) => ({
    url: s.url,
    container: s.container,
    headers: s.headers,
    quality: s.quality,
    subtitles: s.subtitles,
    intro: s.intro,
    outro: s.outro,
  }));
}
