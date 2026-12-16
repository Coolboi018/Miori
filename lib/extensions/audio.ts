// Audio language, in one place.
//
// Sub and dub are the same episode in different streams: different URLs,
// different headers, sometimes different providers entirely. The rules that
// keep them from ever crossing are small but they are the rules the whole
// feature rests on, so they live here as pure functions instead of being
// spread through the registry and the player:
//
//   - ABSENT MEANS SUB. Every extension written before dubs existed omits the
//     field, and that must keep meaning exactly what it meant.
//   - A RESOLVE IS ONE LANGUAGE. Rows are partitioned, never merged: a dub
//     request answered with sub audio is the one failure worse than an empty
//     list, because it plays the wrong thing instead of saying nothing.
//   - "NO DUB" IS AN ANSWER, NOT AN ERROR. Only a failure that a retry could
//     fix should read like one; a show with no dub should put the viewer back
//     on sub politely.
//
// No React Native imports here on purpose: `scripts/check-audio.ts` drives
// these functions under plain tsx.

import type { AudioLanguage, WatchSource } from './types';
import { unreachableMessage } from '../player/failure';

/** Normalize anything a caller or extension hands us to a known language. */
export function audioOf(value: unknown): AudioLanguage {
  return value === 'dub' ? 'dub' : 'sub';
}

export interface AudioPartition {
  /** Rows that belong to the requested language, tagged with it. */
  rows: WatchSource[];
  /** The provider DID return streams, just for the other language. */
  hadOther: boolean;
}

/**
 * Keep only one language's rows, tagging each with the language it was kept
 * for. Tagging matters: an extension that returns untagged rows is saying
 * "sub", and the player must be able to trust `audio` on every row it holds.
 */
export function partitionByAudio(list: WatchSource[], audio: AudioLanguage): AudioPartition {
  const rows: WatchSource[] = [];
  let hadOther = false;
  if (!Array.isArray(list)) return { rows, hadOther };
  for (const source of list) {
    if (!source || typeof source !== 'object') continue;
    if (audioOf(source.audio) === audio) rows.push({ ...source, audio });
    else hadOther = true;
  }
  return { rows, hadOther };
}

/**
 * Reasons that mean "there is nothing here for you", not "try again".
 *
 * These are the registry's own short reasons plus the ones a provider produces
 * when it simply has no such track. Anything else (network blocked, timeout,
 * a 403) is a condition that might pass.
 */
export function isAbsenceReason(reason: string): boolean {
  return (
    reason === 'no dub' ||
    reason === 'no sources' ||
    reason === 'no mapping' ||
    reason === 'no episodes'
  );
}

/**
 * The sentence an empty resolve gets.
 *
 * For sub this is unchanged: the network hint when requests were refused, the
 * usual wording otherwise. For dub it distinguishes the permanent answer
 * ("not dubbed yet") from a retryable failure, which is what lets the player
 * revert to sub without pretending something broke.
 */
export function noSourcesMessage(
  audio: AudioLanguage,
  failed: { id: string; reason: string }[]
): string {
  const reasons = failed.map((f) => f.reason);
  if (audio === 'dub' && failed.every((f) => isAbsenceReason(f.reason))) {
    return 'No dub for this episode yet.';
  }
  return unreachableMessage(reasons);
}
