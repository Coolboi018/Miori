// Extension registry — fixed official catalogue + automatic updates.
//
// The official repository (OFFICIAL_REPO_URL) is the single source of truth.
// There is no add-repo flow, no per-source switch and no remove button:
// every manifest the official repo ships is active in the build that can run
// its tools. Launch and the manual refresh button both call `refreshRepo`,
// which fetches the catalogue and commits new, updated and removed sources.
// A source that needs a tool this build does not have is skipped until a new
// app build ships that tool.

import type { Extension, ExtensionCapabilities, ResolveHint, WatchSource } from './types';
import { fetchRepo, normalizeRepoUrl, type RepoBundle } from './loader';
import { manifestToExtensionSafe } from './loader/engine';
import { missingTools } from './loader/tools';
import { BUILTIN_MANIFESTS } from './builtin';
import { readLegacyCache, readRepos, writeRepos, type StoredRepo } from './loader/repoStore';
import { unreachableMessage } from '../player/failure';

export const OFFICIAL_REPO_URL = 'https://github.com/Coolboi018/Miori-Extensions';

/**
 * How long after launch the automatic refresh waits when there is already a
 * cached catalogue. A cold start with nothing cached fetches immediately
 * (see `app/_layout.tsx`) because there the fetch is what makes the first
 * episode playable.
 */
export const EXTENSION_SYNC_DELAY_MS = 4000;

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
 * manifest is skipped. The compiled-in filmu/mega fallback only appears when
 * there is no cached catalogue at all (first launch before the first fetch).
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
  /** Retained for screen compatibility; the single official repo never shadows. */
  shadowedBy: string | null;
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
        shadowedBy: null,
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
}

/**
 * Spam protection shared by the launch sweep and every manual refresh.
 *
 * Two taps on the refresh plate, or a manual refresh while the delayed launch
 * sweep is about to run, must not walk the repository twice. Requests join the
 * in-flight refresh; a refresh that lands just after another one returns the
 * quiet "already checked" answer instead of hitting the host again.
 */
export const REFRESH_COOLDOWN_MS = 10_000;
const RETRY_AFTER_FAILURE_MS = 2_000;
/** Whole-refresh ceiling: individual requests are 12s, the walk is bounded. */
const REFRESH_DEADLINE_MS = 30_000;

let refreshInFlight: Promise<RepoRefreshResult | null> | null = null;
let lastRefreshResult: RepoRefreshResult | null = null;
let lastRefreshAt = 0;
let lastRefreshOk = false;

function quietRefreshResult(): RepoRefreshResult | null {
  if (!lastRefreshResult) return null;
  const current = getRepoStates()[0];
  return {
    url: OFFICIAL_REPO_URL,
    name: current?.name ?? lastRefreshResult.name,
    version: current?.version ?? lastRefreshResult.version,
    fetchedAt: current?.fetchedAt ?? lastRefreshResult.fetchedAt,
    added: [],
    updated: [],
    removed: [],
    skipped: [],
  };
}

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
 * This is the single refresh path: the launch sweep calls it automatically
 * and the Extensions page's buttons call it on demand. New manifests are
 * active immediately, changed ones replace the cached copy, and manifests the
 * catalogue no longer lists disappear. A transient download failure keeps the
 * cached copy of that source instead of uninstalling it, and a request that
 * never settles is bounded by the overall refresh deadline.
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
      if (before[id] === undefined) {
        added.push(id);
      } else if (JSON.stringify(before[id]) !== JSON.stringify(raw)) {
        updated.push(id);
      }
    }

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

    const removed = Object.keys(before).filter((id) => manifests[id] === undefined);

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
    };
  })();

  const tracked = run
    .then((result) => {
      lastRefreshOk = result !== null;
      if (result) lastRefreshResult = result;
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

/** Load the cached official repository for an offline launch, seeding from the
 *  old merged cache on the first run after the upgrade if needed. Any old
 *  user-added repo records are dropped: the official repo is fixed. */
export async function loadCachedExtensions(): Promise<void> {
  try {
    const stored = await readRepos();
    let official = pickOfficialRepo(stored);
    if (!official) {
      const legacy = await readLegacyCache();
      if (legacy) {
        official = {
          base: normalizeRepoUrl(OFFICIAL_REPO_URL),
          version: legacy.version,
          fetchedAt: Date.now(),
          manifests: legacy.manifests,
        };
      }
    }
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
}

/** Resolve one episode across every extension, best first. */
function shortReason(err: unknown): string {
  const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  if (msg.includes('fetch failed') || msg.includes('econnreset') || msg.includes('network') || msg.includes('timeout') || msg.includes('aborted')) {
    return 'network blocked';
  }
  if (msg.includes('403') || msg.includes('forbidden')) return 'blocked';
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
  hint?: ResolveHint
): Promise<ResolvedEpisode> {
  const sources: WatchSource[] = [];
  const available: string[] = [];
  const failed: FailedSource[] = [];

  const settled = await Promise.allSettled(
    registry.map((ext) => ext.resolve(anilistId, ep, idMal, hint))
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
    const list = result.value;
    if (list.length) {
      available.push(id);
      sources.push(...list.map((s) => ({ ...s, extId: s.extId ?? id })));
    } else {
      failed.push({ id, reason: 'no sources' });
    }
  });

  if (!sources.length) {
    // Not always "no source has it". When every request was refused or never
    // landed, the network is the suspect and the viewer has one real lever —
    // see `unreachableMessage`.
    throw new Error(unreachableMessage(failed.map((f) => f.reason)));
  }
  return { sources, available, failed };
}
