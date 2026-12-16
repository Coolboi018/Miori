// Named transforms for the FilmU / Bingr backend: reuse the compiled-in
// extension so there is no duplicate logic — the manifest just references
// 'filmu-flow' / 'filmu-match' by name.

import { createFilmuExtension } from '../filmu';

export async function filmuFlow(anilistId: number, ep: number, idMal?: number | null, hint?: any): Promise<any> {
  const ext = createFilmuExtension();
  // Skip match() entirely: the registry calls resolve() directly, and match()
  // would run the full episode-list fetch (up to 30 chunks × 20s) BEFORE the
  // stream resolve — on a blocked host that doubled the wait for nothing.
  const srcs = await ext.resolve(anilistId, ep, idMal ?? null, hint);
  if (!srcs.length) {
    // An empty dub list is an answer (no dub), not a failure: the engine turns
    // it into "no dub" instead of a retryable rejection.
    if (hint?.audio === 'dub') return [];
    throw new Error('FilmU: no sources');
  }
  return srcs.map((s) => ({
    url: s.url,
    container: s.container,
    headers: s.headers,
    quality: s.quality,
    // The language is a property of the row, not of the request: a mixed list
    // is partitioned by the registry, and dropping the tag here would turn a
    // dub row into an untagged (i.e. sub) one.
    audio: s.audio,
    subtitles: s.subtitles,
    intro: s.intro,
    outro: s.outro,
  }));
}

export async function filmuMatch(anilistId: number, idMal?: number | null, _hint?: any): Promise<boolean> {
  const ext = createFilmuExtension();
  const m = await ext.match(anilistId, idMal ?? null);
  return !!m.available;
}