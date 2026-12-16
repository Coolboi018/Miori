// Named transforms for the ani.pm backend: reuse the compiled-in extension so
// there is no duplicate logic — the manifest just references these by name.

import { createAnipmExtension } from '../anipm';

export async function anipmMatch(anilistId: number, idMal?: number | null): Promise<boolean> {
  const ext = createAnipmExtension();
  const m = await ext.match(anilistId, idMal ?? null);
  return !!m.available;
}

export async function anipmEpisodes(anilistId: number, idMal?: number | null): Promise<any> {
  const ext = createAnipmExtension();
  const eps = await ext.episodes(anilistId, idMal ?? null);
  return eps;
}

export async function anipmFlow(
  anilistId: number,
  ep: number,
  idMal?: number | null,
  hint?: any
): Promise<any> {
  const ext = createAnipmExtension();
  // Skip match(): resolve() does the real work and the registry handles failures.
  const srcs = await ext.resolve(anilistId, ep, idMal ?? null, hint);
  if (!srcs.length) throw new Error('ani.pm: no sources');
  // `refresh` is dropped and re-provided by the engine (`signed: true`), the
  // same way the zoko transform does it.
  return srcs.map((s) => ({
    url: s.url,
    container: s.container,
    headers: s.headers,
    quality: s.quality,
    audio: s.audio,
    subtitles: s.subtitles,
    intro: s.intro,
    outro: s.outro,
  }));
}
