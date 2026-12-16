// Extension registry — fixed official catalogue + automatic updates.
//
// The official repository (OFFICIAL_REPO_URL) is the single source of truth.
// There is no add-repo flow, no per-source switch and no remove button: the
// repo owner controls which sources exist, and every manifest the official repo
// ships is active in the build that can run its tools. Launch sync and the
// Extensions page's refresh button both run `refreshRepo`, so new, updated and
// removed manifests land through one path.
//
// PROTECTIONS, because this is the one host the app fetches on its own:
//  - ONE REFRESH AT A TIME. Concurrent callers join the running promise instead
//    of walking the repository twice.
//  - A COOLDOWN. A successful refresh cannot be repeated for
//    REFRESH_COOLDOWN_MS, a failed one for RETRY_AFTER_FAILURE_MS. The manual
//    button reads `refreshCooldownRemaining()` and disables itself; the guard
//    here is the backstop for pull-to-refresh, launch sync and any future caller.
//  - A WHOLE-REFRESH DEADLINE. Per-request timeouts live in the loader; this
//    bounds the complete walk so a stalled host cannot hold the UI forever.
//  - CACHED COPY ON A TRANSIENT MISS. A manifest that times out keeps its cached
//    version; only a file the catalogue no longer lists is removed.
//
// Nothing here talks to a source directly: the player asks the registry, and the
// registry keeps the `extId` tag `resolveEpisode` has always stamped.

import type {
  AudioLanguage,
  Extension,
  ExtensionCapabilities,
  ResolveHint,
  WatchSource,
} from './types';
import { fetchRepo, normalizeRepoUrl, type RepoBundle } from './loader';
import { manifestToExtensionSafe } from './loader/engine';
import { missingTools } from './loader/tools';
import { BUILTIN_MANIFESTS } from './builtin';
import { readRepos, writeRepos, type StoredRepo } from './loader/repoStore';
import { audioOf, isAbsenceReason, noSourcesMessage, partitionByAudio } from './audio';

/** The one repository the app is hard-wired to. */
export const OFFICIAL_REPO_URL = 'https://github.com/Coolboi018/Miori-Extensions';

/**
 * How long after launch the automatic refresh waits when there is already a
 * cached catalogue. A cold start with nothing cached fetches immediately
 * (see `app/_layout.tsx`) because there the fetch is what makes the first
 * episode playable.
 */
export const EXTENSION_SYNC_DELAY_MS = 4000;

/** Minimum gap between successful refreshes (rate-limit protection). */
export const REFRESH_COOLDOWN_MS = 30_000;
/** Shorter gap after a failure, so a blip can be retried without a full wait. */
const RETRY_AFTER_FAILURE_MS = 5_000;
/** Whole-refresh ceiling. Individual requests are 12s; the walk is bounded. */
const REFRESH_DEADLINE_MS = 30_000;

/** The cached official repository record, if any. */
let repo: StoredRepo | null = null;
/** Extensions actually running, in failover order. */
let installed: Extension[] = [];
/** Installed extension id -> the repository URL that supplied it ('' = built in). */
let origins = new Map<string, string>();

interface SourceMeta {
  id: string;
  label: string;
  version: string;
  capabilities: ExtensionCapabilities;
}

/** Read the display fields out of a raw manifest, defensively. */
function sourceMeta(id: string, raw: unknown): SourceMeta {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    id,
    label: typeof o.label === 'string' && o.label.trim() ? o.label : id,
    version: typeof o.version === 'string' && o.version.trim() ? o.version : '0.0.0',
    capabilities: (o.capabilities && typeof o.capabilities === 'object'
      ? o.capabilities
      : {}) as ExtensionCapabilities,
  };
}

function storedFrom(bundle: RepoBundle): StoredRepo {
  return {
    base: bundle.base,
    version: bundle.version,
    changelog: bundle.changelog,
    fetchedAt: Date.now(),
    manifests: bundle.manifests,
  };
}

/** Which cached record belongs to the official repository. */
function isOfficialRecord(url: string, record: StoredRepo): boolean {
  const key = `${url} ${record.base}`.toLowerCase();
  return key.includes('coolboi018/miori-extensions');
}

function pickOfficialRepo(map: Record<string, StoredRepo>): StoredRepo | null {
  if (map[OFFICIAL_REPO_URL]) return map[OFFICIAL_REPO_URL];
  let best: StoredRepo | null = null;
  for (const [url, record] of Object.entries(map)) {
    if (!isOfficialRecord(url, record)) continue;
    if (!best || record.fetchedAt > best.fetchedAt) best = record;
  }
  return best;
}

/**
 * Rebuild the running set from the cached official catalogue.
 *
 * Every manifest the repo ships is active; an unreadable or tool-missing
 * manifest is skipped. The compiled-in filmu/mega/gotaku fallback only appears
 * when there is no cached catalogue at all (first launch before the first
 * fetch).
 */
function rebuild(): void {
  const next: Extension[] = [];
  const nextOrigins = new Map<string, string>();
  const seen = new Set<string>();
  if (repo) {
    for (const [id, raw] of Object.entries(repo.manifests)) {
      if (seen.has(id)) continue;
      if (missingTools(raw).length) continue;
      const ext = manifestToExtensionSafe(raw, OFFICIAL_REPO_URL);
      if (!ext) continue;
      // Dedupe on the PROVIDER id the extension reports, not only the map key.
      if (seen.has(ext.id)) continue;
      seen.add(ext.id);
      next.push(ext);
      nextOrigins.set(ext.id, OFFICIAL_REPO_URL);
    }
  }
  const anyCachedRepo = !!repo && Object.keys(repo.manifests).length > 0;
  if (!anyCachedRepo) {
    for (const [id, raw] of Object.entries(BUILTIN_MANIFESTS)) {
      if (seen.has(id)) continue;
      if (missingTools(raw).length) continue;
      const ext = manifestToExtensionSafe(raw, '');
      if (!ext || seen.has(ext.id)) continue;
      seen.add(ext.id);
      next.push(ext);
      nextOrigins.set(ext.id, '');
    }
  }
  installed = next;
  origins = nextOrigins;
}

// ---------------------------------------------------------------------------
// Reads for the app
// ---------------------------------------------------------------------------

export function getLoadedExtensions(): Extension[] {
  return installed.slice();
}

export function createRegistry(): Extension[] {
  return getLoadedExtensions();
}

export interface InstalledSourceInfo extends SourceMeta {
  /** The repository URL this source was installed from ('' if built in). */
  repoUrl: string;
}

export function getInstalledSources(): InstalledSourceInfo[] {
  return installed.map((ext) => ({
    id: ext.id,
    label: ext.label,
    version: ext.version,
    capabilities: ext.capabilities ?? {},
    repoUrl: origins.get(ext.id) ?? '',
  }));
}

export interface RepoSourceState extends SourceMeta {
  /** True when this build can run the source and it is part of the fixed set. */
  installed: boolean;
  /** Tools this manifest wants that this APP does not have. Non-empty means
   *  the source needs a newer build — the row says so instead of a switch. */
  missing: string[];
}

export interface RepoState {
  url: string;
  /** `owner/repo` for GitHub repos, the host otherwise. */
  name: string;
  base: string;
  version: number;
  fetchedAt: number;
  changelog?: string;
  sources: RepoSourceState[];
}

/** `Coolboi018/Miori-Extensions` for a GitHub base URL, else the host.
 *  Hand-rolled rather than `new URL(...)`: Hermes ships a partial URL and this
 *  runs on every render of the Extensions page. */
export function repoName(baseOrUrl: string): string {
  const clean = baseOrUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const slash = clean.indexOf('/');
  if (slash < 0) return clean || baseOrUrl;
  const host = clean.slice(0, slash);
  const rest = clean.slice(slash + 1).split('/').filter(Boolean);
  if ((host === 'github.com' || host === 'raw.githubusercontent.com') && rest.length >= 2) {
    return `${rest[0]}/${rest[1].replace(/\.git$/i, '')}`;
  }
  return host;
}

export function getRepoStates(): RepoState[] {
  const sources: RepoSourceState[] = Object.entries(repo?.manifests ?? {})
    .map(([id, raw]) => {
      const meta = sourceMeta(id, raw);
      const missing = missingTools(raw);
      return {
        ...meta,
        installed: missing.length === 0,
        missing,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
  return [
    {
      url: OFFICIAL_REPO_URL,
      name: repoName(repo?.base || OFFICIAL_REPO_URL),
      base: repo?.base ?? normalizeRepoUrl(OFFICIAL_REPO_URL),
      version: repo?.version ?? 0,
      fetchedAt: repo?.fetchedAt ?? 0,
      changelog: repo?.changelog,
      sources,
    },
  ];
}

// ---------------------------------------------------------------------------
// Refresh / sync
// ---------------------------------------------------------------------------

/**
 * A download we can try again, as opposed to a manifest this build cannot run
 * (`needs a newer app`) or a file the repository no longer serves (HTTP 404).
 * Only the retryable kind is allowed to fall back to the cached copy.
 */
function transientSkip(reason: string): boolean {
  return /timed out|fetch failed|offline|invalid JSON|HTTP (408|429|5\d\d)/i.test(reason);
}

export interface RepoRefreshResult {
  url: string;
  /** `owner/repo` (or host) for the message the page shows. */
  name: string;
  version: number;
  fetchedAt: number;
  /** Manifest ids the fresh catalogue added. */
  added: string[];
  /** Manifest ids whose content or version changed. */
  updated: string[];
  /** Manifest ids the catalogue no longer serves (deleted upstream). */
  removed: string[];
  /** Manifest files the repo listed but could not serve/validate. */
  skipped: Array<{ file: string; reason: string }>;
  /** True when this answer came from the cooldown guard, not a fresh walk. */
  cooled: boolean;
}

let refreshInFlight: Promise<RepoRefreshResult | null> | null = null;
let lastRefreshAt = 0;
let lastRefreshOk = false;

/**
 * Milliseconds until the manual button may fetch again, or 0 when it may.
 *
 * The Extensions page calls this every second while the value is non-zero, so
 * the button can count down instead of silently doing nothing. The same guard
 * is applied inside `refreshRepo`, which is what makes the protection hold for
 * pull-to-refresh and the launch sweep too.
 */
export function refreshCooldownRemaining(): number {
  if (refreshInFlight) return 0;
  if (lastRefreshAt === 0) return 0;
  const cooldown = lastRefreshOk ? REFRESH_COOLDOWN_MS : RETRY_AFTER_FAILURE_MS;
  return Math.max(0, cooldown - (Date.now() - lastRefreshAt));
}

function quietRefreshResult(): RepoRefreshResult {
  const current = getRepoStates()[0];
  return {
    url: OFFICIAL_REPO_URL,
    name: current?.name ?? 'Miori-Extensions',
    version: current?.version ?? 0,
    fetchedAt: current?.fetchedAt ?? 0,
    added: [],
    updated: [],
    removed: [],
    skipped: [],
    cooled: true,
  };
}

/**
 * Bound the whole-repository promise without leaving an unhandled rejection
 * behind. The underlying fetch keeps its own per-request deadlines and clears
 * its single-flight entry when it settles.
 */
function timedFetch(
  url: string,
  knownBase: string | undefined,
  deadline: number
): Promise<RepoBundle | null> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, remaining);
    fetchRepo(url, knownBase)
      .then((bundle) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(bundle);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      });
  });
}

function manifestIdFromFile(file: string): string {
  return file.replace(/^.*\//, '').replace(/\.json$/i, '');
}

/**
 * Fetch the official repository and commit it now.
 *
 * This is the single refresh path: the launch sweep calls it automatically and
 * the Extensions page's buttons call it on demand. New manifests are active
 * immediately, changed ones replace the cached copy, and manifests the
 * catalogue no longer lists disappear. A transient download failure keeps the
 * cached copy of that source instead of uninstalling it.
 */
export async function refreshRepo(): Promise<RepoRefreshResult | null> {
  if (refreshInFlight) return refreshInFlight;

  const now = Date.now();
  const cooldown = lastRefreshOk ? REFRESH_COOLDOWN_MS : RETRY_AFTER_FAILURE_MS;
  if (lastRefreshAt !== 0 && now - lastRefreshAt < cooldown) {
    return quietRefreshResult();
  }

  lastRefreshAt = now;
  const run = (async (): Promise<RepoRefreshResult | null> => {
    const url = OFFICIAL_REPO_URL;
    const knownBase = repo?.base || undefined;
    const deadline = Date.now() + REFRESH_DEADLINE_MS;
    let bundle = await timedFetch(url, knownBase, deadline);
    // A moved index is rare, but a stale cached base must not turn a working repo
    // into "could not reach" — fall back to the probe walk once.
    if (!bundle && knownBase) bundle = await timedFetch(url, undefined, deadline);
    if (!bundle) return null;

    const before = repo?.manifests ?? {};
    const added: string[] = [];
    const updated: string[] = [];
    for (const [id, raw] of Object.entries(bundle.manifests)) {
      // Only a source this build can RUN is worth announcing. A manifest that
      // needs a newer app still lands in the catalogue (so its row can say so),
      // but "1 new source added" would be a promise the build cannot keep.
      if (missingTools(raw).length) continue;
      if (before[id] === undefined) {
        added.push(id);
      } else if (JSON.stringify(before[id]) !== JSON.stringify(raw)) {
        updated.push(id);
      }
    }

    // A file the index still lists but this run could not download keeps its
    // cached copy. A file the index no longer lists is a real removal.
    const transientIds = new Set(
      bundle.skipped
        .filter((s) => transientSkip(s.reason))
        .map((s) => manifestIdFromFile(s.file))
    );
    const manifests: Record<string, unknown> = { ...bundle.manifests };
    for (const [id, raw] of Object.entries(before)) {
      if (manifests[id] !== undefined) continue;
      if (transientIds.has(id)) manifests[id] = raw;
    }

    const removed = Object.keys(before).filter(
      (id) => manifests[id] === undefined && missingTools(before[id]).length === 0
    );

    repo = { ...storedFrom(bundle), manifests };
    await writeRepos({ [url]: repo });
    rebuild();

    return {
      url,
      name: repoName(bundle.base),
      version: bundle.version,
      fetchedAt: repo.fetchedAt,
      added,
      updated,
      removed,
      skipped: bundle.skipped,
      cooled: false,
    };
  })();

  const tracked = run
    .then((result) => {
      lastRefreshOk = result !== null;
      return result;
    })
    .catch(() => {
      lastRefreshOk = false;
      return null;
    })
    .finally(() => {
      if (refreshInFlight === tracked) refreshInFlight = null;
    });
  refreshInFlight = tracked;
  return tracked;
}

// ---------------------------------------------------------------------------
// Cache load + automatic sync
// ---------------------------------------------------------------------------

/** Load the cached official repository for an offline launch.
 *
 *  Only the official record is kept: a cache written by an older build may hold
 *  records for repositories the user pasted themselves, and this build runs
 *  nothing it did not get from the official catalogue. Those records are dropped
 *  on the next write; the compiled-in fallbacks cover a cold first launch. */
export async function loadCachedExtensions(): Promise<void> {
  try {
    const stored = await readRepos();
    const official = pickOfficialRepo(stored);
    repo = official;
    if (official) {
      const onlyOfficial =
        Object.keys(stored).length === 1 && stored[OFFICIAL_REPO_URL] === official;
      if (!onlyOfficial) await writeRepos({ [OFFICIAL_REPO_URL]: official });
    }
    rebuild();
  } catch {
    /* cache unavailable — an empty registry is the honest state, not a crash */
  }
}

/**
 * The launch sweep: refresh the official catalogue and commit everything.
 * `delayMs` is the slow-start courtesy described on EXTENSION_SYNC_DELAY_MS.
 * `refreshRepo` owns the cooldown, so a launch that overlaps a manual refresh
 * joins it instead of walking the repository twice.
 */
export async function syncExtensions(opts?: {
  delayMs?: number;
}): Promise<{ updates: number; applied: number }> {
  const delay = opts?.delayMs ?? 0;
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  const result = await refreshRepo().catch(() => null);
  if (!result) return { updates: 0, applied: 0 };
  const changes = result.added.length + result.updated.length + result.removed.length;
  return { updates: changes, applied: changes };
}

// ---------------------------------------------------------------------------
// Resolve (unchanged contract)
// ---------------------------------------------------------------------------

export interface FailedSource {
  /** Extension id (e.g. 'filmu', 'mega'). */
  id: string;
  /** Short human reason, suitable for a faded row's hint. */
  reason: string;
}

export interface ResolvedEpisode {
  /** Playable sources across all extensions, alive first. */
  sources: WatchSource[];
  /** Which extensions had this title at all. */
  available: string[];
  /** Extensions that did NOT contribute sources, with a short reason. */
  failed: FailedSource[];
  /** The language every row in `sources` plays. */
  audio: AudioLanguage;
}

/**
 * A resolve that produced nothing, carrying WHY in a form the player can act on.
 *
 * The plain `Error` message was enough while there was one language: any empty
 * resolve was "try again or pick another source". A dub request is different —
 * "this show is not dubbed yet" is a normal, permanent answer that should put
 * the viewer back on sub politely, while a network failure should offer a
 * retry. `audio` and `failed` let the player tell those apart without parsing
 * prose.
 */
export class NoSourcesError extends Error {
  readonly audio: AudioLanguage;
  readonly failed: FailedSource[];
  /**
   * True when every failure was an ABSENCE (no dub, no mapping, no episodes) —
   * nothing a retry could fix. The player uses this to fall back from dub to
   * sub politely instead of raising an error card.
   */
  readonly absent: boolean;
  constructor(message: string, audio: AudioLanguage, failed: FailedSource[]) {
    super(message);
    this.name = 'NoSourcesError';
    this.audio = audio;
    this.failed = failed;
    this.absent = failed.length > 0 && failed.every((f) => isAbsenceReason(f.reason));
  }
}

/** Normalize anything a caller or extension hands us to a known language. */
// `audioOf` lives in ./audio so the check script can drive it without the
// registry's React Native imports; re-exported here for existing callers.
export { audioOf };

/** Resolve one episode across every extension, best first. */
function shortReason(err: unknown): string {
  const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  if (msg.includes('fetch failed') || msg.includes('econnreset') || msg.includes('network') || msg.includes('timeout') || msg.includes('aborted')) {
    return 'network blocked';
  }
  if (msg.includes('403') || msg.includes('forbidden')) return 'blocked';
  if (msg.includes('no dub') || msg.includes('not dubbed')) return 'no dub';
  if (msg.includes('no sources') || msg.includes('no playable sources')) return 'no sources';
  if (msg.includes('404') || msg.includes('not found') || msg.includes('no mapping')) return 'no mapping';
  if (msg.includes('no episodes') || msg.includes('returned no')) return 'no episodes';
  if (msg) return msg.slice(0, 40);
  return 'unavailable';
}

export async function resolveEpisode(
  registry: Extension[],
  anilistId: number,
  ep: number,
  idMal?: number | null,
  hint?: ResolveHint,
  /**
   * Called ONCE, as soon as any provider returns at least one row in the
   * requested language. The full resolve still waits for every provider and
   * returns the complete list — this is only an early "it exists" signal for
   * the player's background dub check, never a list to play from.
   */
  onFirst?: () => void
): Promise<ResolvedEpisode> {
  const sources: WatchSource[] = [];
  const available: string[] = [];
  const failed: FailedSource[] = [];
  // Sub is the default, and an old caller that never heard of audio keeps it.
  const audio = audioOf(hint?.audio);
  const ask: ResolveHint = { ...hint, audio };
  let firstNotified = false;
  const notifyFirst = () => {
    if (firstNotified || !onFirst) return;
    firstNotified = true;
    try {
      onFirst();
    } catch {
      /* a listener bug must never break the resolve */
    }
  };

  const settled = await Promise.allSettled(
    registry.map(async (ext) => {
      const value = await ext.resolve(anilistId, ep, idMal, ask);
      if (Array.isArray(value)) {
        for (const s of value) {
          if (s && typeof s === 'object' && audioOf(s.audio) === audio) {
            notifyFirst();
            break;
          }
        }
      }
      return value;
    })
  );

  // ONE VERDICT PER PROVIDER. A duplicated registration must never reach the
  // picker: its failed rows are keyed by provider, and two `failed-filmu` rows
  // are both a duplicated React key (an ERROR in dev) and a duplicated reason.
  const seenIds = new Set<string>();
  settled.forEach((result, i) => {
    const id = registry[i].id;
    if (seenIds.has(id)) return;
    seenIds.add(id);
    if (result.status === 'rejected') {
      failed.push({ id, reason: shortReason(result.reason) });
      return;
    }
    // TAB PURITY. A provider may hand back both languages (or forget to tag
    // rows at all); the registry is the one gate that decides what this
    // resolve is, so a dub request can never be answered with sub audio.
    // Defensive: a manifest/extension that resolves to something other than a
    // list must cost its own row, not reject the whole resolve for everyone.
    const { rows, hadOther } = partitionByAudio(
      Array.isArray(result.value) ? result.value : [],
      audio
    );
    if (rows.length) {
      available.push(id);
      sources.push(...rows.map((s) => ({ ...s, extId: s.extId ?? id })));
    } else if (hadOther) {
      // It had streams, just not in this language.
      failed.push({ id, reason: audio === 'dub' ? 'no dub' : 'no sources' });
    } else {
      failed.push({ id, reason: 'no sources' });
    }
  });

  if (!sources.length) {
    // Not always "no source has it". When every request was refused or never
    // landed, the network is the suspect and the viewer has one real lever —
    // see `unreachableMessage`. A dub request that simply is not dubbed gets a
    // different sentence, so the player can revert to sub instead of offering
    // a retry that would never help.
    throw new NoSourcesError(noSourcesMessage(audio, failed), audio, failed);
  }
  return { sources, available, failed, audio };
}
