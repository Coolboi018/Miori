// Resume-position store (AsyncStorage). Keyed per anime+episode.
// AniList progress sync lands here later; local resume works from day 1.
import AsyncStorage from '@react-native-async-storage/async-storage';

import { flagStillBlocks } from '@/lib/anilist/progress';

const key = (animeId: number, ep: number) => `miori:pos:${animeId}:${ep}`;

/** Seconds between resume writes. Matches the old page; not worth churning. */
export const SAVE_EVERY = 10;

export async function loadPosition(animeId: number, ep: number): Promise<number> {
  try {
    const raw = await AsyncStorage.getItem(key(animeId, ep));
    const t = raw ? parseFloat(raw) : 0;
    return Number.isFinite(t) && t > 0 ? t : 0;
  } catch {
    return 0;
  }
}

export async function savePosition(
  animeId: number,
  ep: number,
  seconds: number
): Promise<void> {
  try {
    if (seconds > 5) await AsyncStorage.setItem(key(animeId, ep), String(Math.floor(seconds)));
  } catch {
    /* storage full / unavailable — resume just won't persist */
  }
}

export async function clearPosition(animeId: number, ep: number): Promise<void> {
  try {
    await AsyncStorage.removeItem(key(animeId, ep));
  } catch {
    /* ignore */
  }
}

/**
 * Every saved position for one anime, in a single storage read.
 *
 * The detail screen needs this to draw progress on the episode list. Calling
 * `loadPosition` per row would be N native reads for one screen — and rows
 * mount lazily as you scroll, so it would repeat. AsyncStorage has no
 * multi-get, but all the keys share a prefix and `getAllKeys` + `multiGet`
 * resolves them together.
 */
export async function loadPositions(
  animeId: number
): Promise<Record<number, number>> {
  const prefix = `miori:pos:${animeId}:`;
  const out: Record<number, number> = {};
  try {
    const keys = await AsyncStorage.getAllKeys();
    const mine = keys.filter((k) => k.startsWith(prefix));
    if (!mine.length) return out;
    const pairs = await AsyncStorage.multiGet(mine);
    for (const [k, v] of pairs) {
      if (typeof v !== 'string') continue;
      const ep = Number(k.slice(prefix.length));
      const t = parseFloat(v);
      if (Number.isFinite(ep) && Number.isFinite(t) && t > 0) out[ep] = t;
    }
  } catch {
    /* no saved progress — the list just renders as unwatched */
  }
  return out;
}

/**
 * Clear every saved resume position — the "Reset resume positions" setting.
 *
 * DELIBERATELY does not touch the `miori:synced:` flags. Those flags are what
 * keep AniList progress monotonic (a rewatch must never push the account's
 * progress backwards), so clearing them would trade a cosmetic reset for a
 * real data-corruption window. Positions are local convenience; the flags are
 * a correctness mechanism.
 *
 * A reset no longer depends on them either: each flag now stores the value it
 * reported and expires when AniList's own number drops below it (see
 * `flagStillBlocks`), so setting a title back to episode 1 on AniList is
 * enough to make the next watch sync again.
 */
export async function clearAllResume(): Promise<void> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const mine = keys.filter((k) => k.startsWith('miori:pos:'));
    if (mine.length) await AsyncStorage.multiRemove(mine);
  } catch {
    /* ignore — a failed clear just keeps the old positions */
  }
}

const syncedKey = (animeId: number, ep: number) => `miori:synced:${animeId}:${ep}`;

/**
 * Was this episode already reported to AniList, and does that still hold?
 *
 * The stored value is the PROGRESS that was reported (see `flagStillBlocks`
 * for why a bare '1' was wrong). Old flags hold '1' with no value; for those
 * the episode itself is the value, which is exactly what `markSynced` used to
 * mean, so nothing needs migrating.
 *
 * `current` is AniList's number for the title when the caller knows it — the
 * watch screen reads it from the cached list entry. Omitted, the flag is
 * trusted as before.
 */
export async function isSynced(
  animeId: number,
  ep: number,
  current?: number | null
): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(syncedKey(animeId, ep));
    if (raw == null) return false;
    const reported = raw === '1' ? ep : Number(raw);
    return flagStillBlocks(reported, current);
  } catch {
    return false;
  }
}

/** Record that this episode was reported, and at which progress. */
export async function markSynced(
  animeId: number,
  ep: number,
  progress?: number
): Promise<void> {
  try {
    await AsyncStorage.setItem(syncedKey(animeId, ep), String(progress ?? ep));
  } catch {
    /* ignore */
  }
}
