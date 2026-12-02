// What this app can actually play, and what to say when it cannot.
//
// AniList is one database covering four media types, and the app browses all of
// them: relations, search results and the "source" of an adaptation all cross
// from anime into MANGA and NOVEL freely. Tapping one of those used to open the
// detail screen, which is an ANIME screen — it asks the extensions for episode
// sources, finds none, and ends in a failure card for a title the app never had
// any intention of playing.
//
// So the format is checked BEFORE the navigation, at the one place every tile,
// row, search result and relation goes through (`lib/media/open.ts`), and the
// answer is a sentence rather than a screen.
//
// NOVEL is "light novel" on AniList, which is the wording people use, and
// ONE_SHOT is manga's single-chapter form. Everything else — TV, TV_SHORT,
// MOVIE, OVA, ONA, SPECIAL, MUSIC, UNKNOWN — is video and stays allowed. An
// unrecognised value is treated as WATCHABLE on purpose: a wrong refusal hides a
// working title, while a wrong allow falls back to the detail screen's own
// source-not-found state, which is the behaviour this app already had.

/** The formats with no video behind them. */
const UNWATCHABLE = new Set(['MANGA', 'NOVEL', 'ONE_SHOT']);

/**
 * Whether a title has something to play.
 *
 * `format` is optional everywhere it arrives from: the field is on `MediaItem`,
 * but a list entry or a deeply-nested relation node can reach a press handler
 * without it, and "unknown" must never mean "refuse".
 */
export function isWatchable(format?: string | null): boolean {
  return format == null || !UNWATCHABLE.has(format);
}

/**
 * What to tell someone who tapped a manga.
 *
 * Names the type they tapped AND what the app is for, because "not supported"
 * alone leaves the obvious question — supported by what? — unanswered.
 */
export function unsupportedMessage(format?: string | null): string {
  if (format === 'NOVEL') return 'Light novels can’t be read in Miori — it only streams anime.';
  if (format === 'ONE_SHOT') return 'One-shots can’t be read in Miori — it only streams anime.';
  if (format === 'MANGA') return 'Manga can’t be read in Miori — it only streams anime.';
  return 'That title isn’t something Miori can play.';
}
