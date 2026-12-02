// WHAT A QUALITY CHOICE ACTUALLY OPENS — one pure decision (2 Dec).
//
// ═══════════════════════════════════════════════════════════════════════════
// THE REPORT
//
//   "I had 720p as default … sometimes some episode says 'now 360p' beside the
//    720p … then I tapped Auto and the whole app stucked, while the audio was
//    coming, then it crashed."
//
// Both halves come from the same place: a locked rung was being applied as a
// `maxResolution` CEILING on masters that could take the real thing. Android
// documents that property as a hard ceiling, not a track pin — the adaptive
// selector still sits wherever bandwidth allows *under* it. So the sheet said
// 720p while the decoder played 360p, and the honest "now 360p" hint read like
// the pick had been ignored.
//
// The other half is worse. Because the picture was still the MASTER playlist,
// tapping Auto asked for "the master, uncapped" — a URL identical to the one
// already playing — and the screen bumped its reload nonce anyway, issuing a
// full native `replaceAsync` of the same stream mid-playback. `prepare()` runs
// on the Android main thread, so that is the exact shape of the freezes this
// codebase already root-caused twice.
//
// ═══════════════════════════════════════════════════════════════════════════
// THE RULES
//
//   1. A rung that the master can carry is opened AS ITSELF (its own variant
//      playlist). Then the picture IS the rung, the chip cannot disagree with
//      it, and `maxResolution` is not involved at all.
//   2. The ONE master that cannot take a bare variant is one that keeps its
//      audio in a separate rendition — its variant playlists are video-only,
//      so loading one gives a silent picture (the Katana report, 23 Nov). There
//      the rung stays a ceiling, because there is no way to pin a track and
//      keep the audio. That is the only case where a cap may land below the
//      label, and it is a connection fact, not a bug.
//   3. A choice whose URL is ALREADY the one the player was opened with is not
//      a re-open. Auto over an uncapped master, or re-picking the rung that is
//      playing, is a no-op; "the same stream, prepared again" is the freeze.
//
// Pure, and in its own module, because `scripts/check-quality-pipeline.ts`
// drives it under plain `tsx` — the check battery cannot render a component.
import { capFor } from './rung';

export interface RungLike {
  url: string;
  label: string;
  width?: number;
  height?: number;
  /** The master keeps its audio in a separate rendition: this URL is video-only. */
  separateAudio?: boolean;
}

export interface CapSize {
  width: number;
  height: number;
}

/** What the media effect should do with the current quality selection. */
export type QualityOpen =
  /** Auto: the source's own URL, uncapped. */
  | { kind: 'master' }
  /** Open the rung's own playlist — the picture is exactly this rung. */
  | { kind: 'variant'; url: string }
  /** Stay on the source's URL and move only the ABR ceiling. */
  | { kind: 'ceiling'; cap: CapSize | null }
  /** Nothing to open: the player already has exactly what was asked for. */
  | { kind: 'noop' };

/**
 * Decide what a quality selection opens.
 *
 * `playingUrl` is the URL the player was last ASKED to open for this item —
 * `null` when the last open belonged to another episode/source, or when a
 * deliberate reload was requested. In both of those the same-URL shortcut must
 * not apply: a reload of the same URL is the whole point of the recovery
 * ladder's in-place step.
 */
export function planQuality(
  picked: RungLike | null | undefined,
  playingUrl: string | null | undefined
): QualityOpen {
  // Auto — and also "no ladder yet", because a rung cannot be opened on an
  // index nobody has resolved.
  if (!picked) return { kind: 'master' };
  // 🎧 Rule 2: never load a video-only playlist; keep the master and cap it.
  if (picked.separateAudio) return { kind: 'ceiling', cap: capFor(picked) };
  // Rule 3: already this rung. Not a re-open.
  if (playingUrl && playingUrl === picked.url) return { kind: 'noop' };
  // Rule 1: the rung opens as itself.
  return { kind: 'variant', url: picked.url };
}

/**
 * The label a live height is evidence about, or `null` when the playing height
 * is not something the sheet can name.
 *
 * Used for the two honesty rules the screen wires up: the chip never advertises
 * a rung that is not the one playing, and the "not offered here" note only
 * appears once every source's ladder has actually been READ (an unreadable
 * master is "unknown", never "absent").
 */
export function labelForHeight(height: number | null | undefined): string | null {
  return height && height > 0 ? `${height}p` : null;
}

/**
 * Is this label offered by any ladder the gather has produced?
 *
 * `undefined` for a source means "not read", `[]` means "read, nothing on
 * offer" — the distinction the sheet's "not offered here" note depends on.
 */
export function offeredAnywhere(
  ladders: Record<number, { label: string }[] | undefined>,
  label: string
): boolean {
  return Object.values(ladders).some((list) => !!list?.some((v) => v.label === label));
}
