// The sources the app always has.
//
// Every extension is normally a manifest fetched from a repository. That is
// what makes a fix shippable without a new APK — but it also means a fresh
// install with no network has nothing to play with. These two manifests are
// compiled in as the LAST RESORT:
//
//   - a repository that has them wins (its copy is newer and is used instead)
//   - if the user uninstalls one from a cached repository, it stays off
//   - these only appear when no cached repository offers that id at all
//
// The CODE for all of them is already in the app (`tools/filmu.ts`,
// `tools/mega.ts`, `tools/gotaku.ts`), so this file is a few hundred bytes of
// routing, not a second engine. Keep it in sync with `extensions/filmu.json` /
// `extensions/mega.json` / `extensions/gotaku.json` in the repo; the repo copy
// is the one that gets updated.

export const BUILTIN_MANIFESTS: Record<string, unknown> = {
  filmu: {
    contractVersion: 1,
    id: 'filmu',
    label: 'Bingr (Anime)',
    version: '3.2.0',
    capabilities: { subtitles: true, skipMarkers: true, thumbnails: true, dub: true },
    match: { transform: 'filmu-match' },
    episodes: {
      url: 'https://api.bingr.one/api/anime/{anilistId}/episodes?chunk={chunk}',
      headers: { 'User-Agent': '{ua}', Accept: 'application/json' },
      paging: { param: 'chunk', start: 0, stopWhen: 'has_next_page==false', cap: 30 },
      map: {
        number: '$.episode',
        title: '$.title',
        poster: { path: '$.still', transform: 'tmdb-w500' },
        synopsis: '$.overview',
      },
      dedupeBy: 'number',
      emptyIsFailure: true,
    },
    resolve: { transform: 'filmu-flow', signed: true },
  },
  mega: {
    contractVersion: 1,
    id: 'mega',
    label: 'MegaPlay',
    version: '1.0.0',
    capabilities: { subtitles: true, skipMarkers: true, thumbnails: false },
    match: { transform: 'mega-match' },
    episodes: { url: 'https://example.com/none', emptyIsFailure: false },
    resolve: { transform: 'mega-flow', signed: false },
  },
  gotaku: {
    contractVersion: 1,
    id: 'gotaku',
    label: 'Gotaku',
    version: '1.0.0',
    capabilities: { subtitles: true, skipMarkers: true, thumbnails: false, dub: true },
    match: { transform: 'gotaku-match' },
    episodes: { transform: 'gotaku-episodes', emptyIsFailure: true },
    resolve: { transform: 'gotaku-flow' },
  },
};
