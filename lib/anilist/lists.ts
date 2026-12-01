// Authenticated AniList mutations — mobile port of
// anime-frontend src/routes/api/list/entry/+server.ts.
// Every field optional, send only what changed.
//
// THE HTTP CALL IS NOT HERE. It is `gql()`, in `lib/net/gql.ts`, and that used to
// be the whole point of this file's comment claiming the opposite: this had its
// own `fetch`, its own `API` constant, its own `sleep`, and its own retry loop —
// none of which had a timeout. React Native's `fetch` has no default timeout, so a
// hung write never settled and the caller waited forever; `lib/auth/queries.ts`
// runs with `retry: false`, so a hung `Viewer` query left the account row spinning
// on every cold start. It also meant writes escaped the 24/min budget, so the real
// ceiling was 24 reads plus an unbounded number of writes, and its `Retry-After`
// handling discarded a long wait (`secs < 60 ? secs * 1000 : 2000`), which turns
// AniList asking for two minutes into a retry after two seconds and a second 429.
//
// What stays here is everything that is genuinely about AniList's *shape*: the
// documents, the field names (`private`, not `isPrivate`), and the one error
// message that tells a user what to do about it.
import { gql, isAuthError } from '../net/gql';
import { isOfflineError } from '../net/connectivity';

/**
 * One authenticated document — the authenticated half of `gql()`.
 *
 * The old fourth parameter (`retries`) is gone rather than kept-and-ignored: no
 * call site passed it, and a knob that silently does nothing is how two retry
 * policies end up disagreeing. The policy is `gql`'s alone now.
 */
export async function authedQuery<T>(
  token: string,
  query: string,
  variables?: Record<string, unknown>
): Promise<T> {
  try {
    return await gql<T>(query, { variables, token });
  } catch (e) {
    // The one behaviour worth preserving across the move. AniList's own text for a
    // 401 is a status code, and this sentence is what sends someone to re-login;
    // the generic `statusError` would leave them staring at "AniList error (401)".
    if (isAuthError(e)) throw new Error('AniList session expired — log in again');
    throw e;
  }
}

/**
 * One AniList list entry, in the shape the sheet edits.
 *
 * `score` is AniList's 0–10 value (they allow 0.5 steps). It is NOT `scoreRaw`,
 * which is the same number ×10 and is the form their web client sends; the
 * mutation below takes `score` and AniList does the conversion, so the app never
 * holds both.
 *
 * `private` rather than `isPrivate` — verified against the live schema. AniList
 * renamed the type from `MediaListEntry` to `MediaList` and the field with it,
 * and asking for `isPrivate` returns "Cannot query field isPrivate on type
 * MediaList. Did you mean private?". The mutation ARG is `private` too.
 */
export interface ListEntry {
  id: number;
  status: MediaListStatus;
  progress: number;
  score: number;
  private: boolean;
  /** How many times rewatched. Only meaningful for REPEATING. */
  repeat: number;
  /** 0 = normal, 1 = high, 2 = medium, 3 = low. */
  priority: number;
  notes: string | null;
}

/**
 * AniList's `MediaListStatus`, minus the legacy `TRENDING` which their API still
 * accepts but which nothing in this app sets or displays.
 */
export type MediaListStatus =
  | 'CURRENT'
  | 'PLANNING'
  | 'COMPLETED'
  | 'DROPPED'
  | 'PAUSED'
  | 'REPEATING';

const ENTRY_QUERY = `
  query ($id: Int) {
    Media(id: $id, type: ANIME) {
      mediaListEntry { id status progress score private repeat priority notes }
    }
  }
`;

/**
 * The one field list, shared by the single document and the batched one below.
 *
 * It is a constant rather than two copies for the obvious reason: a batched
 * mutation whose selection set has drifted from the single one returns a
 * different shape, and the caller that reads `progress` would get undefined on
 * exactly the writes that went through the fast path.
 */
const LIST_ENTRY_FIELDS = 'id status progress score private repeat priority notes';

const SAVE_ENTRY = `
  mutation (
    $mediaId: Int
    $status: MediaListStatus
    $progress: Int
    $score: Float
    $private: Boolean
    $repeat: Int
    $priority: Int
  ) {
    SaveMediaListEntry(
      mediaId: $mediaId
      status: $status
      progress: $progress
      score: $score
      private: $private
      repeat: $repeat
      priority: $priority
    ) {
      ${LIST_ENTRY_FIELDS}
    }
  }
`;

const DELETE_ENTRY = `
  mutation ($id: Int) {
    DeleteMediaListEntry(id: $id) { deleted }
  }
`;

const VIEWER_QUERY = `query { Viewer { id name avatar { medium large } } }`;

export async function fetchEntry(token: string, mediaId: number): Promise<ListEntry | null> {
  const data = await authedQuery<{ Media: { mediaListEntry: ListEntry | null } }>(
    token,
    ENTRY_QUERY,
    { id: mediaId }
  );
  return data.Media.mediaListEntry;
}

/** The fields a save may carry. Every one of them is optional on AniList. */
export interface EntryWriteFields {
  status?: MediaListStatus;
  progress?: number;
  score?: number;
  private?: boolean;
  repeat?: number;
  priority?: number;
}

/**
 * The whole save, as one object type literal.
 *
 * FLAT, and a `type` rather than an `interface`, for a reason that is not
 * cosmetic: `authedQuery` takes `Record<string, unknown>`, and TypeScript only
 * gives an implicit index signature to object type LITERALS. An interface — or
 * an intersection naming one — is not assignable to that parameter, so the flat
 * alias is what lets the document and its variables stay type-checked at the
 * call instead of being cast into place.
 */
export type SaveEntryVars = {
  mediaId: number;
  status?: MediaListStatus;
  progress?: number;
  score?: number;
  private?: boolean;
  repeat?: number;
  priority?: number;
};

// ---------------------------------------------------------------------------
// The write queue
// ---------------------------------------------------------------------------
//
// WHY WRITES ARE QUEUED AT ALL, when the transport already paces them.
//
// The transport answers "may this leave now", one request at a time. It cannot
// answer "is this the same request as four others that have not left yet",
// because by the time it sees them they are separate calls. So a user adding
// fifteen shows from a grid spent thirty requests — fifteen mutations plus
// fifteen home refetches — and then sat on a spinner while a 24/minute window
// refilled. The pacing was correct and the cost was still absurd.
//
// GraphQL's answer is that one DOCUMENT can carry several mutations. AniList
// accepts aliased top-level fields (`a0: SaveMediaListEntry(…), a1: …`) and runs
// them in document order, so a burst of list edits collapses into one request
// with the same guarantees as before: one bearer, one budget slot, one ordering.
//
// THE POLICY, precisely:
//
//   • A write when nothing is in flight leaves IMMEDIATELY. There is no debounce
//     and no timer, so a single Save is exactly as fast as it was.
//   • Writes that pile up WHILE a batch is on the wire go out together as the
//     next document, up to `MAX_BATCH`. That is where a burst collapses, and it
//     costs the caller nothing they were not already paying: they were queued
//     behind the transport's pacing either way.
//   • A save that arrives while an identical one for the same title is still
//     QUEUED merges into it, last field wins. This is a safety net rather than
//     the main path — `useSaveListEntry` scopes its mutations per title, so two
//     saves for one title rarely meet here — but a progress bump and a sheet
//     save landing in the same window are worth one request instead of two.
//   • A batch never mixes accounts. The bearer is per-document, so a second
//     token starts a new document.
//
// AND THE FALLBACK. Aliasing mutations is valid GraphQL and AniList already
// accepts aliases on queries, but this is the one document shape the app had
// never sent, so it is not trusted on faith: if EVERY alias comes back empty —
// which is not several titles failing at once, it is the document being
// refused — the batch is replayed one write at a time and batching is switched
// off for the rest of the session. Correctness first, and the fast path has to
// earn its place.

/** One caller waiting on a write. A merged op has several. */
interface Waiter {
  resolve: (entry: ListEntry | null) => void;
  reject: (e: unknown) => void;
}

/**
 * A write before anyone is waiting on it.
 *
 * Kept separate from `QueuedOp` rather than `Omit`ted from it: `Omit` over a
 * union collapses the discriminant, so `kind: 'save'` would stop narrowing to a
 * shape that has `mediaId` — and the merge check below reads exactly that.
 */
type PendingOp =
  | { kind: 'save'; token: string; mediaId: number; fields: EntryWriteFields }
  | { kind: 'delete'; token: string; entryId: number };

type QueuedOp = PendingOp & { waiters: Waiter[] };

/** Writes waiting to leave. */
const queued: QueuedOp[] = [];

/** A batch is on the wire. While true, arrivals accumulate into the next one. */
let dispatching = false;

/**
 * How many writes may ride in one request.
 *
 * Eight. Small enough that a partial failure costs one title's worth of retry
 * rather than a whole page's, large enough that a burst of edits is one or two
 * requests instead of twenty.
 */
const MAX_BATCH = 8;

/** Cleared the first time an aliased document is refused wholesale. */
let batching = true;

/**
 * Queue one write and resolve when it has landed.
 *
 * Returns `ListEntry | null` — null for a delete, and for a merged op the answer
 * every waiter gets is the last write's, which is the right answer for all of
 * them because the fields were merged.
 */
function enqueue(op: PendingOp): Promise<ListEntry | null> {
  return new Promise<ListEntry | null>((resolve, reject) => {
    const waiter: Waiter = { resolve, reject };
    const last = queued[queued.length - 1];

    if (
      op.kind === 'save' &&
      last?.kind === 'save' &&
      last.mediaId === op.mediaId &&
      last.token === op.token
    ) {
      last.fields = { ...last.fields, ...op.fields };
      last.waiters.push(waiter);
    } else {
      queued.push({ ...op, waiters: [waiter] });
    }

    dispatch();
  });
}

/** Start the next document, if one may start. */
function dispatch(): void {
  if (dispatching || queued.length === 0) return;

  const token = queued[0].token;
  const cap = batching ? MAX_BATCH : 1;
  const batch: QueuedOp[] = [];

  // One document, one bearer — a batch never mixes accounts.
  while (queued.length > 0 && batch.length < cap && queued[0].token === token) {
    batch.push(queued.shift()!);
  }

  dispatching = true;
  void run(batch)
    .catch((e: unknown) => {
      // `run` settles every op itself; this only exists so a bug in here cannot
      // leave a caller's promise pending forever.
      for (const op of batch) settleFail(op, e);
    })
    .finally(() => {
      dispatching = false;
      // Everything that arrived while this document was on the wire goes next,
      // as one request. This is the line that collapses a burst.
      if (queued.length > 0) dispatch();
    });
}

function settleOk(op: QueuedOp, entry: ListEntry | null): void {
  for (const w of op.waiters) w.resolve(entry);
}

function settleFail(op: QueuedOp, e: unknown): void {
  for (const w of op.waiters) w.reject(e);
}

/**
 * Build one document carrying every op as an alias.
 *
 * Variables are declared ONLY for the fields an op actually sets, because
 * AniList rejects a document that declares a variable it never uses. Each op
 * gets its own namespaced variable names (`m3`, `st3`, …) so two saves cannot
 * collide on one value.
 */
function buildDocument(batch: QueuedOp[]): { query: string; variables: Record<string, unknown> } {
  const declarations: string[] = [];
  const aliases: string[] = [];
  const variables: Record<string, unknown> = {};

  batch.forEach((op, i) => {
    if (op.kind === 'delete') {
      declarations.push(`$d${i}: Int`);
      variables[`d${i}`] = op.entryId;
      aliases.push(`  a${i}: DeleteMediaListEntry(id: $d${i}) { deleted }`);
      return;
    }

    const args: string[] = [];
    declarations.push(`$m${i}: Int`);
    variables[`m${i}`] = op.mediaId;
    args.push(`mediaId: $m${i}`);

    const optional: ReadonlyArray<[keyof EntryWriteFields, string, string]> = [
      ['status', 'MediaListStatus', 'st'],
      ['progress', 'Int', 'pg'],
      ['score', 'Float', 'sc'],
      ['private', 'Boolean', 'pv'],
      ['repeat', 'Int', 'rp'],
      ['priority', 'Int', 'pr'],
    ];

    for (const [field, type, prefix] of optional) {
      const value = op.fields[field];
      if (value === undefined) continue;
      declarations.push(`$${prefix}${i}: ${type}`);
      variables[`${prefix}${i}`] = value;
      args.push(`${field}: $${prefix}${i}`);
    }

    aliases.push(`  a${i}: SaveMediaListEntry(${args.join(' ')}) { ${LIST_ENTRY_FIELDS} }`);
  });

  return {
    query: `mutation (${declarations.join(', ')}) {\n${aliases.join('\n')}\n}`,
    variables,
  };
}

/** Send one document and settle every op in it. */
async function run(batch: QueuedOp[]): Promise<void> {
  const token = batch[0].token;
  const { query, variables } = buildDocument(batch);

  let data: Record<string, any> | null = null;
  let failure: unknown = null;

  try {
    data = await authedQuery<Record<string, any>>(token, query, variables);
  } catch (e) {
    failure = e;
  }

  const values = batch.map((_, i) => data?.[`a${i}`]);

  if (batch.length > 1 && values.every((v) => v == null)) {
    // Nothing came back for ANY alias. That is the document being refused, not
    // eight titles failing at once — see the note on `batching`.
    if (failure != null && (isAuthError(failure) || isOfflineError(failure))) {
      // Not a shape problem. Replaying would fail identically, three times over.
      for (const op of batch) settleFail(op, failure);
      return;
    }
    if (failure == null || (failure as { status?: number }).status === 400) batching = false;
    await replaySingly(batch, token);
    return;
  }

  batch.forEach((op, i) => {
    const value = values[i];
    if (value == null) {
      settleFail(
        op,
        failure ??
          new Error(
            op.kind === 'delete'
              ? 'AniList refused to remove this entry'
              : 'AniList refused to save this entry'
          )
      );
      return;
    }
    settleOk(op, op.kind === 'delete' ? null : (value as ListEntry));
  });
}

/** The slow path: one request per write, in order. */
async function replaySingly(batch: QueuedOp[], token: string): Promise<void> {
  for (const op of batch) {
    try {
      if (op.kind === 'delete') {
        await deleteEntryDirect(token, op.entryId);
        settleOk(op, null);
      } else {
        settleOk(op, await saveEntryDirect(token, { mediaId: op.mediaId, ...op.fields }));
      }
    } catch (e) {
      settleFail(op, e);
    }
  }
}

/**
 * Save one entry, possibly alongside other writes in the same request.
 *
 * The signature is unchanged from the days when this was a bare `gql` call: the
 * batching is an implementation detail of the transport below it, and every
 * caller still gets the server's answer for its own title.
 */
export function saveEntry(token: string, vars: SaveEntryVars): Promise<ListEntry> {
  const { mediaId, ...fields } = vars;
  return enqueue({ kind: 'save', token, mediaId, fields }) as Promise<ListEntry>;
}

/**
 * Remove an entry. Takes the ENTRY id, not the media id — the mutation's argument
 * is the list entry's own id, which is a different number, and passing the media
 * id deletes whichever entry happens to have that id on the account.
 */
export function deleteEntry(token: string, entryId: number): Promise<boolean> {
  // The queue resolves `null` for a delete; this keeps the boolean the callers
  // and the docs already promise rather than casting a null into one.
  return enqueue({ kind: 'delete', token, entryId }).then(() => true);
}

// The two direct forms, used only by the fallback above. They are not exported:
// a caller reaching for these would bypass the queue, which is the whole reason
// the queue exists.
async function saveEntryDirect(token: string, vars: SaveEntryVars): Promise<ListEntry> {
  const data = await authedQuery<{ SaveMediaListEntry: ListEntry }>(token, SAVE_ENTRY, vars);
  return data.SaveMediaListEntry;
}

async function deleteEntryDirect(token: string, entryId: number): Promise<boolean> {
  const data = await authedQuery<{ DeleteMediaListEntry: { deleted: boolean | null } }>(
    token,
    DELETE_ENTRY,
    { id: entryId }
  );
  return !!data.DeleteMediaListEntry?.deleted;
}

export interface Viewer {
  id: number;
  name: string;
  avatar: { medium?: string | null; large?: string | null } | null;
}

export async function fetchViewer(token: string): Promise<Viewer> {
  const data = await authedQuery<{ Viewer: Viewer }>(token, VIEWER_QUERY);
  return data.Viewer;
}

// ---- profile ---------------------------------------------------------------

export interface ProfileStats {
  count: number;
  meanScore: number;
  minutesWatched: number;
  episodesWatched: number;
}

export interface FavouriteAnime {
  id: number;
  title: string;
  cover: string | null;
  /** Anime airing status (RELEASING / NOT_YET_RELEASED / FINISHED …) for the status dot. */
  mediaStatus: string | null;
}

export interface FavouriteCharacter {
  id: number;
  name: string;
  image: string | null;
}

export interface ProfileData {
  id: number;
  name: string;
  avatar: string | null;
  banner: string | null;
  stats: ProfileStats;
  favourites: { anime: FavouriteAnime[]; characters: FavouriteCharacter[] };
}

const PROFILE_QUERY = `
  query {
    Viewer {
      id
      name
      avatar { large }
      bannerImage
      statistics { anime { count meanScore minutesWatched episodesWatched } }
      favourites {
        anime { nodes { id title { english romaji } coverImage { large } status } }
        characters { nodes { id name { full } image { large } } }
      }
    }
  }
`;

export async function fetchProfile(token: string): Promise<ProfileData> {
  const data = await authedQuery<{ Viewer: any }>(token, PROFILE_QUERY);
  const v = data.Viewer;
  const stats = v.statistics?.anime ?? {};
  return {
    id: v.id,
    name: v.name,
    avatar: v.avatar?.large ?? null,
    banner: v.bannerImage ?? null,
    stats: {
      count: stats.count ?? 0,
      meanScore: stats.meanScore ?? 0,
      minutesWatched: stats.minutesWatched ?? 0,
      episodesWatched: stats.episodesWatched ?? 0,
    },
    favourites: {
      anime: (v.favourites?.anime?.nodes ?? []).map((a: any) => ({
        id: a.id,
        title: a.title?.english ?? a.title?.romaji ?? '',
        cover: a.coverImage?.large ?? null,
        mediaStatus: a.status ?? null,
      })),
      characters: (v.favourites?.characters?.nodes ?? []).map((c: any) => ({
        id: c.id,
        name: c.name?.full ?? '',
        image: c.image?.large ?? null,
      })),
    },
  };
}

export interface MediaListEntry {
  id: number;
  title: string;
  cover: string | null;
  progress: number;
  episodes: number | null;
  score: number;
  status: string;
  /** Anime airing status (RELEASING / NOT_YET_RELEASED / …) for the status dot. */
  mediaStatus: string | null;
  /** Unix timestamp the entry was created — used to sort newest-first. */
  createdAt?: number;
}

export async function fetchMediaList(token: string, userId: number, status: string): Promise<MediaListEntry[]> {
  const q = `
    query ($userId: Int, $status: MediaListStatus) {
      MediaListCollection(userId: $userId, type: ANIME, status: $status) {
        lists {
          entries {
            id
            progress
            score
            createdAt
            media {
              id
              episodes
              status
              title { english romaji }
              coverImage { large }
            }
          }
        }
      }
    }
  `;
  const data = await authedQuery<any>(token, q, { userId, status });
  const lists = data.MediaListCollection?.lists ?? [];
  const out: MediaListEntry[] = [];
  for (const l of lists) {
    for (const e of l.entries ?? []) {
      out.push({
        id: e.media.id,
        title: e.media.title?.english ?? e.media.title?.romaji ?? '',
        cover: e.media.coverImage?.large ?? null,
        progress: e.progress ?? 0,
        episodes: e.media.episodes ?? null,
        score: e.score ?? 0,
        status,
        mediaStatus: e.media.status ?? null,
        createdAt: e.createdAt ?? undefined,
      });
    }
  }
  // Newest first: people want what they added recently on top, not the oldest
  // entry. Fall back to id descending when createdAt is missing.
  out.sort((a, b) => (b.createdAt ?? b.id) - (a.createdAt ?? a.id));
  return out;
}

// Continue Watching and Planning are no longer fetched here. They are aliased
// fields on the single home query in `lib/anilist.ts`, so the whole home screen
// costs one request — which matters against AniList's ~30 req/min. See
// `fetchHomeSections`.
//
// There was also an `export { getToken }` here, re-exported from `./auth`. Every
// caller already imported it from `./auth` directly, so it had no importers — and
// because `auth.ts` pulls in `expo-secure-store`, that unused re-export was the
// single thing making this file impossible to load from a plain Node script. With
// it gone the write path is testable offline, which is what
// `scripts/check-write-transport.ts` needs.
