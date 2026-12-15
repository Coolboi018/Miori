// Named transforms for the Anigato backend (see lib/extensions/anigato).

import { createAnigatoExtension } from '../anigato';

export async function anigatoMatch(
  anilistId: number,
  idMal?: number | null,
  hint?: any
): Promise<boolean> {
  const ext = createAnigatoExtension();
  const m = await ext.match(anilistId, idMal ?? null, hint);
  return !!m.available;
}

export async function anigatoEpisodes(
  anilistId: number,
  idMal?: number | null,
  hint?: any
): Promise<any> {
  const ext = createAnigatoExtension();
  return ext.episodes(anilistId, idMal ?? null, hint);
}

export async function anigatoFlow(
  anilistId: number,
  ep: number,
  idMal?: number | null,
  hint?: any
): Promise<any> {
  const ext = createAnigatoExtension();
  const srcs = await ext.resolve(anilistId, ep, idMal ?? null, hint);
  if (!srcs.length) throw new Error('anigato: no sources');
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
