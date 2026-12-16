// Extension loader — repo bundles.
//
// Fetches a repo's `index.json`, downloads every manifest it lists, validates
// them and returns ONE bundle. Nothing is persisted here: `repoStore` owns the
// cache and `registry` owns the policy (which sources are installed).
//
// A manifest that fails validation is skipped with a reason — never a crash,
// and never a partial apply.
//
// Every request goes through `fetchTimed`, which reads the BODY inside the
// deadline. A CDN that answers headers and stalls mid-body is the common
// failure, and a plain `fetch` + `res.json()` here would hang forever.

import { fetchText } from '../fetch';
import { validateIndex, validateManifest } from './schema';
import { missingTools, newerAppReason } from './tools';

export interface RepoBundle {
  /** The base URL that actually served `index.json` (may be a subfolder). */
  base: string;
  version: number;
  changelog?: string;
  /** Manifest id -> raw, validated manifest JSON. */
  manifests: Record<string, unknown>;
  skipped: Array<{ file: string; reason: string }>;
}

/** Turn a pasted GitHub URL into a raw-content base URL (root of repo/branch).
 *  - https://github.com/o/r/tree/branch/path -> https://raw.githubusercontent.com/o/r/branch/path
 *  - https://github.com/o/r (no tree)        -> https://raw.githubusercontent.com/o/r/main
 *  Anything else is returned trimmed (assumed to already be a raw base). */
export function normalizeRepoUrl(input: string): string {
  const url = input.trim().replace(/\/+$/, '');
  const m = url.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)(?:\/tree\/([^/]+)(?:\/(.*))?)?$/i);
  if (m) {
    const owner = m[1];
    const repo = m[2];
    const branch = m[3] || 'main';
    const path = m[4] || '';
    return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}${path ? '/' + path : ''}`;
  }
  return url;
}

/** Candidate subfolders to probe when the root has no index.json. */
const INDEX_CANDIDATES = ['', 'extensions', 'extensions-repo', 'manifests'];
const INDEX_TIMEOUT_MS = 12000;
const MANIFEST_TIMEOUT_MS = 12000;

/**
 * Network-shape guards for the one repository the app fetches on its own.
 *
 * The catalogue is under the project's control, but the app should never let a
 * malformed `index.json` turn one refresh into an unbounded burst:
 *  - MAX_MANIFESTS caps how many files a single index can ask for.
 *  - MANIFEST_CONCURRENCY keeps the burst as wide as a normal page load
 *    instead of "one request per file, all at once".
 * Files past the cap are reported as skipped, not silently ignored.
 */
const MAX_MANIFESTS = 40;
const MANIFEST_CONCURRENCY = 6;

/** Run `run` over `items`, at most `limit` at a time. */
async function eachLimited<T>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;
      await run(item);
    }
  });
  await Promise.all(workers);
}

interface JsonRead {
  json: unknown;
  /** Why it failed, kept short enough for a settings row. */
  error?: string;
}

/** The failure in the few words a row can show. */
function shortReason(e: unknown): string {
  const msg = (e instanceof Error ? e.message : String(e ?? '')).toLowerCase();
  if (msg.includes('timed out')) return 'timed out';
  const http = msg.match(/http (\d{3})/);
  if (http) return `HTTP ${http[1]}`;
  if (msg.includes('offline')) return 'offline';
  return 'fetch failed';
}

/** Monotonic, so two reads in one millisecond still get different keys. */
let cacheBust = 0;

/** A URL that no HTTP cache can answer from an old copy.
 *
 * raw.githubusercontent.com ships `Cache-Control: max-age=300`, and React
 * Native's fetch (OkHttp) honours it. So a repository fixed one minute ago
 * still handed the app its OLD `index.json` — which listed a file the owner had
 * already deleted — and the page kept saying "could not be read (HTTP 404)"
 * while the refresh button did its job. The query string is part of the cache
 * key, so a fresh nonce asks the origin.
 */
function freshUrl(url: string): string {
  cacheBust += 1;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}miori=${Date.now()}-${cacheBust}`;
}

/** No cached body, and no revalidation either. */
const NO_CACHE: Record<string, string> = {
  'Cache-Control': 'no-cache, no-store',
  Pragma: 'no-cache',
};

/**
 * One timed GET + parse, WITH THE RETRIES `fetchText` gives.
 *
 * This used to be a single `fetchTimed` attempt. A repository is fetched as
 * many parallel files, and on a slow or lossy link exactly ONE of them losing
 * its connection is the normal failure — nine manifests in, one "could not be
 * read", and the source it carried dropped out of the app. Three attempts
 * inside the same 12s budget turn that into a slow success.
 *
 * A non-2xx or unparseable body is data, not a throw: these are probes, where
 * "no answer here" is an ordinary outcome — but the REASON is now kept, so the
 * page can say `HTTP 404` or `timed out` instead of a flat "failed".
 *
 * EVERY read is cache-busted. A repository is a file the owner edits, and a
 * manual refresh that returns the response from five minutes ago is not a
 * refresh — see `freshUrl`.
 */
async function readJson(url: string, ms: number, label: string): Promise<JsonRead> {
  let text: string;
  try {
    text = await fetchText(freshUrl(url), ms, { headers: NO_CACHE }, label);
  } catch (e) {
    return { json: null, error: shortReason(e) };
  }
  try {
    return { json: JSON.parse(text) as unknown };
  } catch {
    return { json: null, error: 'invalid JSON' };
  }
}

/** Resolve the base URL that actually serves a valid index.json.
 *  Tries the root, then common subfolders. Returns null if none work. */
export async function resolveBase(repoUrl: string): Promise<string | null> {
  const root = normalizeRepoUrl(repoUrl);
  for (const sub of INDEX_CANDIDATES) {
    const base = sub ? `${root}/${sub}` : root;
    const read = await readJson(`${base}/index.json`, INDEX_TIMEOUT_MS, 'extension index');
    if (validateIndex(read.json)) return base;
  }
  return null;
}

export async function fetchIndex(
  repoUrl: string
): Promise<{ version: number; manifests: string[]; changelog?: string } | null> {
  const base = await resolveBase(repoUrl);
  if (!base) return null;
  const read = await readJson(`${base}/index.json`, INDEX_TIMEOUT_MS, 'extension index');
  return validateIndex(read.json);
}

/**
 * Download a whole repository. Parallel per manifest — the manifests are
 * independent files, and a serial walk made a five-source repo cost five
 * round-trips of latency in a row.
 *
 * `knownBase` skips the `resolveBase` probe walk. A cached record already holds
 * the exact base that served its index, and re-probing five candidate folders
 * on every manual refresh is up to five deadlines spent on a repo we already
 * know the address of.
 */
/**
 * One download per repository, JOINED by every caller.
 *
 * The launch sweep (`registry.checkForUpdates`) and the Extensions page's manual
 * refresh are independent entry points into the same files, and they overlap in
 * practice: the sweep waits EXTENSION_SYNC_DELAY_MS after launch, so opening
 * Settings inside that window sent a second full walk of the same repository at
 * the same moment. That is double the requests against a raw-file host — the
 * limit this app is most likely to hit — and two writers racing on one cache,
 * where the OLDER answer can land last and win.
 *
 * Joining is safe because a bundle is read-only data: whoever asks second gets
 * the same bytes without another trip and sees the same result, not a stale one.
 *
 * Keyed by URL ONLY. `knownBase` is an optimisation (skip the probe walk), not a
 * different resource, so a joiner may inherit another caller's base and still
 * receive the identical catalogue. The entry is cleared on settle, so a retry
 * after a failure probes afresh instead of replaying a cached `null` — which is
 * exactly what `refreshRepo`'s "index moved" fallback depends on.
 */
const inFlight = new Map<string, Promise<RepoBundle | null>>();

export function fetchRepo(repoUrl: string, knownBase?: string): Promise<RepoBundle | null> {
  const running = inFlight.get(repoUrl);
  if (running) return running;
  // Deleted unconditionally: a second fetch can only start after this one has
  // settled and cleared the key, so there is no newer entry to protect.
  const run = loadRepo(repoUrl, knownBase).finally(() => {
    inFlight.delete(repoUrl);
  });
  inFlight.set(repoUrl, run);
  return run;
}

async function loadRepo(repoUrl: string, knownBase?: string): Promise<RepoBundle | null> {
  const base = knownBase ?? (await resolveBase(repoUrl));
  if (!base) return null;
  const indexRead = await readJson(`${base}/index.json`, INDEX_TIMEOUT_MS, 'extension index');
  const index = validateIndex(indexRead.json);
  if (!index) return null;

  const skipped: RepoBundle['skipped'] = [];
  const manifests: Record<string, unknown> = {};
  // Dedupe first: an index that repeats a file must not cost two requests.
  const files = [...new Set(index.manifests)];
  const allowed = files.slice(0, MAX_MANIFESTS);
  for (const file of files.slice(MAX_MANIFESTS)) {
    skipped.push({
      file,
      reason: `ignored (catalogue lists more than ${MAX_MANIFESTS} files)`,
    });
  }
  await eachLimited(allowed, MANIFEST_CONCURRENCY, async (file) => {
    const read = await readJson(`${base}/${file}`, MANIFEST_TIMEOUT_MS, `manifest ${file}`);
    if (read.error) {
      skipped.push({ file, reason: read.error });
      return;
    }
    const json = read.json;
    const v = validateManifest(json);
    if (!v.ok || !v.manifest) {
      skipped.push({ file, reason: v.reason ?? 'invalid' });
      return;
    }
    // The manifest is fine, this BUILD is too old for it. Keep the manifest so
    // the catalogue can show it as "needs a newer app" (and a future build can
    // run it from cache), but report it as skipped and let `rebuild` leave it
    // out of the running set.
    const missing = missingTools(json);
    if (missing.length) skipped.push({ file, reason: newerAppReason(missing) });
    manifests[v.manifest.id] = json;
  });

  return { base, version: index.version, changelog: index.changelog, manifests, skipped };
}

export { validateIndex, validateManifest };
