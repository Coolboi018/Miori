// Per-repository manifest cache.
//
// A record holds EVERY validated manifest its repository shipped. The app now
// talks to one fixed repository (see `OFFICIAL_REPO_URL`), but keeping the
// cache keyed by URL is what lets `loadCachedExtensions` recognise the official
// record and drop anything an older build cached from a repository the user
// pasted themselves.

import AsyncStorage from '@react-native-async-storage/async-storage';

export interface StoredRepo {
  /** The base URL that actually served `index.json` (may be a subfolder). */
  base: string;
  /** The repo's `index.json` version. */
  version: number;
  changelog?: string;
  /** Wall-clock ms of the last successful fetch. */
  fetchedAt: number;
  /** Manifest id -> raw, already-validated manifest JSON. */
  manifests: Record<string, unknown>;
}

const KEY = 'miori:ext:repos.v1';

export async function readRepos(): Promise<Record<string, StoredRepo>> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, StoredRepo> = {};
    for (const [url, value] of Object.entries(parsed as Record<string, unknown>)) {
      const r = value as Partial<StoredRepo> | null;
      if (!r || typeof r !== 'object') continue;
      if (!r.manifests || typeof r.manifests !== 'object') continue;
      out[url] = {
        base: typeof r.base === 'string' ? r.base : '',
        version: typeof r.version === 'number' && Number.isFinite(r.version) ? r.version : 0,
        changelog: typeof r.changelog === 'string' ? r.changelog : undefined,
        fetchedAt: typeof r.fetchedAt === 'number' && Number.isFinite(r.fetchedAt) ? r.fetchedAt : 0,
        manifests: r.manifests as Record<string, unknown>,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export async function writeRepos(map: Record<string, StoredRepo>): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    /* best effort — a failed write costs a warm start, never a session */
  }
}
