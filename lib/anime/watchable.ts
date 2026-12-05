// What this app can open: ANIME, and nothing else.
//
// Miori streams anime. AniList's `Media` is a union of two types — ANIME and
// MANGA — and a light novel is a MANGA whose `format` is NOVEL. Two places in
// this app can hand you one of those by accident, because they are not filtered
// by type on the wire:
//
//   - a detail page's RECOMMENDATIONS (AniList recommends manga for anime and
//     vice versa, and the recommendation node does not carry a type unless you
//     ask for one),
//   - a detail page's RELATIONS (a manga adaptation of an anime is a perfectly
//     normal relation).
//
// Tapping one of those used to open `/anime/<manga id>`, whose query is
// `Media(id:, type: ANIME)` — which answers `null` for a manga id. So the
// screen landed on its error card with "Anime not found", and a long-press
// could open the list editor and write a manga into the user's ANIME list
// through a mutation aimed at an id that is not an anime.
//
// The rule is deliberately one-sided: an allowed item is anything whose type is
// ANIME **or unknown**. A tile whose payload simply lacks the field must not be
// blocked — a false refusal is a broken tile, and every screen that can show
// one of these is server-filtered to ANIME anyway, so the unknown case is only
// reachable from a payload older than this file.
//
// Pure, so the rule can be tested without React Native. The notice is a
// separate call at the edge (`blockUnlessAnime`), because a decision module
// that renders UI is a decision module you cannot test.

/** The one media type this app plays. Everything else is refused. */
const PLAYABLE_TYPE = 'ANIME';

/** Light novels are MANGA + format NOVEL; refuse on either signal. */
const NOVEL_FORMAT = 'NOVEL';

export type MaybeMedia = {
  type?: string | null;
  format?: string | null;
} | null | undefined;

/**
 * Can this app open this media?
 *
 * Unknown type → yes. That is the safe direction: the app's own queries all ask
 * for `type: ANIME`, so a missing field means the payload predates the guard,
 * not that the item is a manga.
 */
export function isWatchable(media: MaybeMedia): boolean {
  if (media == null) return true;
  const type = media.type ?? null;
  if (type != null && type !== PLAYABLE_TYPE) return false;
  if (media.format === NOVEL_FORMAT) return false;
  return true;
}

/**
 * The one sentence a refusal says.
 *
 * Short enough to read at a glance, specific enough to explain the tap, and it
 * never blames the user or the provider: this is a product boundary, not an
 * error. Same wording for manga and light novels because on AniList they are
 * the same type, and splitting the sentence by `format` would produce two
 * strings for one rule.
 */
export const ANIME_ONLY_NOTICE =
  'Anime only — manga and light novels aren’t supported here.';
