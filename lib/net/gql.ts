// The one place in the app that talks to AniList.
//
// Everything the app knows about the network lives here: the endpoint, the
// timeout, the retry policy, what a rate limit looks like, and - the part that
// actually protects the app - a gate that keeps the whole process under
// AniList's documented limit no matter how many screens ask at once.
//
// AND THE WRITES TOO, which is the sentence that used to be false.
// `lib/anilist/lists.ts` opened its own socket with none of what is below: no
// timeout, no budget, no `Retry-After` parsing, and a flat 2s retry loop. So a
// hung `SaveMediaListEntry` never settled — React Native's `fetch` has no default
// timeout — and the list sheet spun forever on every attempt. Writes also escaped
// the allowance entirely, making the real ceiling 24 reads plus an unbounded
// number of writes. Both go through `authedQuery` here now; the 401 case is
// translated back into the "log in again" sentence at the boundary.
//
// WHY A SINGLE CLIENT. There were five independent `fetch` + TTL + in-flight
// call sites (home, explore, browse grid, schedule, search) plus a sixth and
// seventh in the detail and character paths. Each had its own timeout that did
// not exist, its own idea of what a 429 meant, and its own de-duplication map
// that only knew about itself — so two screens asking the same question in the
// same frame both went to the wire. One client makes de-duplication GLOBAL,
// which is the only place it can do any good: the key is the query text plus
// its variables, so the schedule's day-zero request and a prefetch of the same
// day are the same request, whoever asked.
//
// THE GATE, AND WHY IT IS NO LONGER A CLOCK. The first version of this was a
// sliding window of 24 per minute and a queue — an OPEN LOOP. It assumed the app
// was the only thing spending the allowance, which is false in two directions:
// AniList's published ceiling has moved (it degraded from 90 to 30 while this
// app was being written), and the app's own traffic is bursty in a way a flat
// window cannot see. What it produced was a number in Settings reading "0 of 24
// left" a few screens into a session, because twenty-four requests had genuinely
// gone out and the window had not started to slide yet. Correct arithmetic, and
// the wrong system: nothing was over the limit and everything still felt
// throttled.
//
// So the gate now has five rules, and each one is a bug that was observed:
//
//   1. A CEILING UNDER THE PUBLISHED LIMIT. 24 per minute against AniList's 30.
//      A limiter set exactly at the published number spends the whole allowance
//      and fails on the next call, and a failure costs more than the request —
//      a retry, a backoff, a spinner.
//
//   2. PACING. At least 300ms between departures. AniList runs a separate burst
//      limiter from the per-minute one, so "24 inside the window" is not the
//      same as "24 spread across it": seven queued requests leaving in one tick
//      is the burst, and the burst is what earns the 429. Spacing is also free
//      to add, because the app rarely wants more than a handful at once.
//
//   3. A CLOSED LOOP ON ANILIST'S OWN HEADERS. Every response carries
//      `X-RateLimit-Remaining` and `X-RateLimit-Reset`. They are read and the
//      gate closes itself before AniList has to: if the server says two are
//      left, nothing else goes out until the window resets. This is the rule
//      that makes the app correct when the published number changes again, and
//      it is the difference between guessing at a limit and measuring one.
//
//   4. ONE BREAKER FOR THE WHOLE APP. A 429 is not one request's problem. The
//      old code retried that request after `Retry-After` while every other
//      screen carried on spending, which turns one refusal into a minute of
//      refusals. A 429 now stops ALL traffic until the window resets, and the
//      request that earned it does not sleep twice.
//
//   5. PRIORITY, WITH SLOTS HELD BACK. Interactive work (a screen the user is
//      looking at) outranks prefetch, which outranks background, and background
//      may not spend the last six slots of the window — so the thing that
//      happens when someone taps a poster is never queued behind the speculative
//      warming that started at launch.
//
//      The reserve is deliberately NOT applied to prefetch. A prefetch of a
//      poster's detail payload is the screen the user is opening, and React
//      Query makes that screen JOIN the in-flight request rather than start its
//      own — so delaying the prefetch behind the reserve would delay the very
//      screen the reserve exists to protect. Background warming has no such
//      follower: it is the only traffic that can be postponed for free.
//
// RETRIES. Interactive work gets two retries with real backoff; prefetch gets
// one; background gets none. Only failures that could plausibly succeed on a
// second attempt are retried: a network error, a timeout, a 5xx, or a 429. A 4xx
// that is not a 429 is AniList telling us the query is wrong, and repeating it
// would just burn budget to arrive at the same answer. Speculative traffic is
// deliberately not retried at all: it was optional when it started, and the next
// screen that genuinely needs it will ask again.

import {
  isOffline,
  isOfflineError,
  offlineError,
} from '../net/connectivity';

const API = 'https://graphql.anilist.co';

/**
 * How long a single request may take before it is abandoned.
 *
 * Twelve seconds is long enough for a phone on a bad connection to succeed and
 * short enough that a genuinely dead socket does not leave a screen spinning
 * until the OS gives up. React Native's `fetch` has no default timeout, which
 * is why this is not optional.
 */
const REQUEST_TIMEOUT_MS = 12_000;

/** First backoff step. Doubles each attempt: 600ms, 1200ms. */
const RETRY_BASE_MS = 600;

// ---------------------------------------------------------------------------
// Who is asking
// ---------------------------------------------------------------------------

/**
 * How much a request matters, which decides the order it leaves in and how many
 * times it is worth retrying.
 *
 * THREE, not five. More tiers would be a taxonomy nobody maintains; these three
 * are the only distinctions the app actually has: a person is waiting, a tab is
 * about to be opened, or the app is being helpful on its own.
 *
 *   interactive  the user is looking at the result — a screen's own fetch, a
 *                sheet opening, a write. May spend the whole window.
 *   prefetch     a card was tapped, or a day is about to scroll into view. Two
 *                tries, and ordered behind anything a person is waiting on.
 *   background   warming at launch, for a screen nobody has opened. One try,
 *                and it may not take the last six slots of the window.
 */
export type RequestPriority = 'interactive' | 'prefetch' | 'background';

/** Lower rank leaves first. Ties are FIFO, so equal work stays in order. */
const RANK: Record<RequestPriority, number> = {
  interactive: 0,
  prefetch: 1,
  background: 2,
};

/**
 * Total attempts per priority: one request plus its retries.
 *
 * Background is ONE on purpose. It was optional when it started, so a failure
 * is not worth a second round trip — the next screen that genuinely needs the
 * data will ask for it again with a reason.
 */
const ATTEMPTS: Record<RequestPriority, number> = {
  interactive: 3,
  prefetch: 2,
  background: 1,
};

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

/**
 * THE CEILING: at most `APP_CEILING` requests per `WINDOW_MS`.
 *
 * Deliberately under AniList's documented 30/minute. See rule 1 in the header.
 */
const APP_CEILING = 24;
const WINDOW_MS = 60_000;

/**
 * Slots BACKGROUND traffic may not touch.
 *
 * Six is a quarter of the window, which is enough to cover the tap that follows
 * a launch (detail payload, its list entry, a cast page) without ever letting
 * the launch warm-up take the last of the allowance from a screen the user is
 * waiting on.
 */
const INTERACTIVE_RESERVE = 6;

/**
 * The floor between two departures, whatever the window says.
 *
 * AniList runs a burst limiter on top of the per-minute one, so the shape of the
 * traffic matters as much as its volume. 300ms caps a burst at roughly three
 * requests in a second, which no genuine interaction in this app needs to beat.
 */
const MIN_GAP_MS = 300;

/** Headroom kept against AniList's own reported remaining. See rule 3. */
const SERVER_MARGIN = 2;

/** No single breaker wait is longer than the window it is waiting for. */
const MAX_BREAKER_MS = 65_000;

/**
 * Departures actually on the wire, as timestamps.
 *
 * Pruned to the window on every admission check rather than by a timer — a
 * module-level interval that runs forever in a backgrounded app is exactly the
 * kind of thing this codebase already avoids elsewhere.
 */
const sentAt: number[] = [];

/** When the last request left, for the pacing floor. */
let lastSentAt = 0;

/** AniList's last word on its own allowance. Null until a response says. */
let serverRemaining: number | null = null;

/** Ms epoch at which AniList says that number refills. */
let serverResetAt = 0;

/** Requests sent since that sample, because the header is a snapshot. */
let spentSinceSample = 0;

/** Ms epoch before which nothing may leave at all — the 429 circuit breaker. */
let blockedUntil = 0;

function prune(now: number): void {
  while (sentAt.length > 0 && now - sentAt[0] >= WINDOW_MS) sentAt.shift();
}

/** Slots this app's own window still allows, ignoring AniList's report. */
function windowSlots(now: number): number {
  prune(now);
  return Math.max(0, APP_CEILING - sentAt.length);
}

/**
 * How long until `need` slots are free in our own window.
 *
 * Entries age out oldest-first, so the `short`th oldest leaving is what frees
 * the last one needed. The 25ms margin is so the retry is unambiguously outside
 * the window rather than landing on its edge.
 */
function slotWait(need: number, now: number): number {
  prune(now);
  const free = APP_CEILING - sentAt.length;
  if (free >= need) return 0;
  const short = need - free;
  const idx = Math.min(short - 1, sentAt.length - 1);
  if (idx < 0) return 0;
  return Math.max(0, sentAt[idx] + WINDOW_MS - now + 25);
}

/**
 * Slots AniList says are left, net of what we have spent since it told us.
 *
 * Null when there is no usable sample — before the first response, or once the
 * reset time it came with has passed and the number is stale.
 */
function serverSlots(now: number): number | null {
  if (serverRemaining == null || now >= serverResetAt) return null;
  return Math.max(0, serverRemaining - spentSinceSample - SERVER_MARGIN);
}

function breakerWait(now: number): number {
  return now < blockedUntil ? blockedUntil - now : 0;
}

/**
 * How long a request of this priority must wait before it may leave.
 *
 * A pure function of the clock and the ledger, which is what makes the pump
 * below simple: ask, sleep for the answer, ask again. Re-asking matters because
 * a 429 can land while a request is sleeping out a window.
 */
function delayFor(priority: RequestPriority, now: number): number {
  const gate = breakerWait(now);
  if (gate > 0) return gate;

  // The reserve is a floor on the slots that must remain, and only BACKGROUND
  // traffic sees it — see rule 5 in the header for why prefetch is exempt.
  const need = priority === 'background' ? INTERACTIVE_RESERVE + 1 : 1;

  const gap = Math.max(0, lastSentAt + MIN_GAP_MS - now);
  const local = slotWait(need, now);

  const server = serverSlots(now);
  const remote = server != null && server < need ? Math.max(0, serverResetAt - now) : 0;

  return Math.max(gap, local, remote);
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

interface Waiter {
  rank: number;
  priority: RequestPriority;
  seq: number;
  resolve: () => void;
  reject: (e: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

/**
 * Waiting requests, drained by one pump.
 *
 * A list rather than one promise chain per caller, because a chain is FIFO by
 * construction and FIFO is exactly the policy that put a tapped poster behind
 * seven prefetched schedule days. Sorting at pick time (rather than inserting in
 * order) is fine: the queue is bounded by the window and always short.
 */
const waiters: Waiter[] = [];
let nextSeq = 0;
let pumping = false;

/**
 * Interrupt the pump's current sleep.
 *
 * Without this a background request waiting out a nearly-full window would sit
 * there for up to a minute even after an interactive one arrived, because the
 * loop would only re-sort when its sleep ended. Waking it costs one comparison.
 */
let wakePump: (() => void) | null = null;

function pause(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      wakePump = null;
      resolve();
    }, ms);
    wakePump = () => {
      clearTimeout(timer);
      wakePump = null;
      resolve();
    };
  });
}

/** Record that a request is leaving. Called only after it is actually admitted. */
function noteDeparture(): void {
  const now = Date.now();
  lastSentAt = now;
  prune(now);
  sentAt.push(now);
  spentSinceSample++;
}

function pump(): void {
  if (pumping) return;
  pumping = true;
  void (async () => {
    try {
      while (waiters.length > 0) {
        waiters.sort((a, b) => a.rank - b.rank || a.seq - b.seq);
        const next = waiters[0];
        const wait = delayFor(next.priority, Date.now());
        if (wait > 0) {
          await pause(wait);
          continue;
        }
        waiters.shift();
        if (next.signal && next.onAbort) {
          next.signal.removeEventListener('abort', next.onAbort);
        }
        noteDeparture();
        next.resolve();
      }
    } finally {
      pumping = false;
      // A waiter can arrive between the empty check and `pumping = false`.
      if (waiters.length > 0) pump();
    }
  })();
}

function abortError(): Error {
  return Object.assign(new Error('aborted'), { name: 'AbortError' });
}

/**
 * Join the queue and resolve when this request may leave.
 *
 * The caller's signal is honoured WHILE QUEUED. A screen that unmounts is not
 * just cancelling its own fetch — it is giving up its place, and holding a slot
 * for work nobody wants is how a queue becomes a leak.
 */
function admit(priority: RequestPriority, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());

  return new Promise<void>((resolve, reject) => {
    const waiter: Waiter = {
      rank: RANK[priority],
      priority,
      seq: nextSeq++,
      resolve,
      reject,
      signal,
    };

    if (signal) {
      waiter.onAbort = () => {
        const i = waiters.indexOf(waiter);
        if (i >= 0) waiters.splice(i, 1);
        reject(abortError());
        wakePump?.();
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
    }

    waiters.push(waiter);
    // If the pump is asleep, this may be a better request than the one it is
    // sleeping for.
    wakePump?.();
    pump();
  });
}

// ---------------------------------------------------------------------------
// De-duplication
// ---------------------------------------------------------------------------

/**
 * In-flight requests, keyed by query text plus variables.
 *
 * GLOBAL on purpose. Every screen's own cache used to de-duplicate only against
 * itself, so a pull-to-refresh on explore racing the prefetch of explore's own
 * sections was two requests, and the schedule's prefetch racing a focus refresh
 * was another two. Here the second caller awaits the first one's promise and the
 * pair costs one.
 */
const inflight = new Map<string, Promise<unknown>>();

/**
 * A short, stable stand-in for a bearer token, for use in a cache key.
 *
 * NOT a prefix. A JWT is base64 of `{"alg":"HS256",…}`, so every token AniList
 * issues starts with the same eight characters — `eyJhbGci` — and a prefix would
 * make all accounts collide on one key, which is precisely the cross-account
 * de-duplication this is meant to prevent. Hash the whole thing instead, and mix
 * in the length so two tokens cannot collide on a weak hash alone.
 *
 * Deliberately not cryptographic. It is not defending the token, only keeping it
 * out of a long-lived structure; a full copy would live there for the life of the
 * request, which is the only thing this avoids.
 */
function fingerprint(token: string): string {
  // djb2, 32-bit. Cheap, no dependency, and fine for distinguishing two accounts.
  let h = 5381;
  for (let i = 0; i < token.length; i++) h = ((h * 33) ^ token.charCodeAt(i)) >>> 0;
  return `${h.toString(36)}.${token.length}`;
}

function keyFor(
  query: string,
  variables?: Record<string, unknown>,
  token?: string
): string {
  // Variables are sorted so key order in the caller cannot produce two keys for
  // one request. Cheap because there are never more than a handful of them.
  const stable = variables
    ? JSON.stringify(variables, Object.keys(variables).sort())
    : '';
  // The token is part of the key because a de-duplicated write would otherwise
  // hand one account's response to another: the same document and variables mean
  // different things to different bearers.
  const who = token ? fingerprint(token) : '-';
  return `${query}\u0000${stable}\u0000${who}`;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Tagged, not subclassed — see `lib/presence/discord.ts` for why. */
export interface GqlError extends Error {
  /** Present when AniList refused for quota rather than for the query. */
  retryAfterMs?: number;
  /** HTTP status, when there was a response at all. */
  status?: number;
}

/** A refusal for quota, narrowed to the one field the retry loop reads. */
export interface RateLimited {
  retryAfterMs: number;
}

/** A rate limit, typed so `isRetryable` can see the wait without a cast. */
function rateLimited(ms: number): GqlError & RateLimited {
  const e = new Error(
    `AniList rate limited — retrying in ${Math.max(1, Math.round(ms / 1000))}s`
  ) as GqlError & RateLimited;
  e.retryAfterMs = ms;
  return e;
}

function statusError(status: number, body?: string): GqlError {
  const e = new Error(`AniList error (${status})${body ? `: ${body}` : ''}`) as GqlError;
  e.status = status;
  return e;
}

/** Tagged rather than thrown as a subclass — see above. */
interface TimedOut {
  timedOut?: boolean;
}

export function isTimeout(e: unknown): boolean {
  return !!(e as TimedOut | null)?.timedOut;
}

function timedOut(): GqlError {
  const e = new Error('AniList did not answer in time') as GqlError & TimedOut;
  e.timedOut = true;
  return e;
}

/** One numeric header, or null. Guards `Number(null) === 0`. */
function headerNumber(res: Response, name: string): number | null {
  const raw = res.headers.get(name);
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * How long AniList asked us to wait, in ms.
 *
 * Three headers, in order of directness: `Retry-After` is the instruction,
 * `X-RateLimit-Reset` is the absolute moment the window refills, and
 * `X-RateLimit-ResetAfter` is the relative form some edges send instead. All are
 * clamped to one window, because a wait longer than that is not a wait this app
 * can usefully take.
 */
function retryAfterOf(res: Response): number {
  const clamp = (ms: number) => Math.max(0, Math.min(ms, MAX_BREAKER_MS));

  const raw = res.headers.get('retry-after') ?? res.headers.get('x-ratelimit-reset-after');
  if (raw) {
    // AniList sends seconds as a float; some edges send an HTTP date.
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs > 0) return clamp(secs * 1000);
    const when = Date.parse(raw);
    if (Number.isFinite(when)) return clamp(when - Date.now());
  }

  const reset = headerNumber(res, 'x-ratelimit-reset');
  if (reset != null && reset > 0) return clamp(reset * 1000 - Date.now());
  return 0;
}

/**
 * Learn AniList's position from a response, and trip the breaker if refused.
 *
 * This is rule 3 and rule 4 in one place. Every response is an opportunity to
 * find out how close the limit is, so asking is free; and a 429 is information
 * about EVERY request, not just this one, so it closes the gate for all of them.
 */
function observe(res: Response): void {
  const now = Date.now();
  const remaining = headerNumber(res, 'x-ratelimit-remaining');

  if (res.status === 429) {
    const wait = retryAfterOf(res) || 2_000;
    blockedUntil = Math.max(blockedUntil, now + wait);
    serverRemaining = 0;
    serverResetAt = blockedUntil;
    spentSinceSample = 0;
    return;
  }

  if (remaining != null) {
    serverRemaining = remaining;
    spentSinceSample = 0;
    const reset = headerNumber(res, 'x-ratelimit-reset');
    serverResetAt = reset != null && reset > 0 ? reset * 1000 : now + WINDOW_MS;
  }
}

/**
 * AniList rejected the TOKEN rather than the query.
 *
 * Kept as a distinct signal because the caller's response to it is specific and
 * unrecoverable by retrying: the user has to sign in again. The generic
 * `statusError` message would say "AniList error (401)" and leave a person
 * guessing, so `lib/anilist/lists.ts` maps this to a sentence that tells them what
 * to do.
 */
export function isAuthError(e: unknown): boolean {
  return (e as GqlError | null)?.status === 401;
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

interface GqlOptions {
  variables?: Record<string, unknown>;
  signal?: AbortSignal;
  /**
   * A short name for the caller, used in the error message and by nothing else.
   *
   * It exists because "AniList did not answer in time" from an anonymous
   * prefetch is a sentence with no owner, and the first question anyone asks is
   * which screen it came from.
   */
  label?: string;
  /**
   * How much this request matters. See `RequestPriority`.
   *
   * Defaults to `interactive`, so a call site that says nothing is treated as
   * something a person is waiting on. That default is deliberate: under-prioritising
   * a screen is a bug the user sees, and over-prioritising nothing but prefetch
   * code is a bug nobody does.
   */
  priority?: RequestPriority;
  /**
   * Bearer token. Absent for reads, which AniList serves from its public API.
   *
   * Present for every WRITE, which is why this client is now the only place in
   * the app that talks to AniList at all. `lib/anilist/lists.ts` used to open its
   * own socket with none of what is below — no timeout, no budget, flat 2s
   * retries — so a hung `SaveMediaListEntry` never settled and the list sheet
   * spun forever on every attempt.
   */
  token?: string;
}

/**
 * POST one GraphQL document and return its `data`.
 *
 * `errors` alongside a partial `data` is AniList's normal shape when one alias
 * of a many-alias query fails, and it is deliberately NOT thrown: the home and
 * explore queries are built out of seven aliases each precisely so that one
 * failing section degrades to an empty rail instead of a blank screen. The
 * normalisers downstream already treat a missing key as `[]`.
 */
async function attempt<T>(query: string, options: GqlOptions): Promise<T> {
  // FAIL FAST WHILE OFFLINE. This is checked BEFORE the gate: waiting for a slot
  // on an allowance that cannot be spent is a spinner with no possible outcome,
  // and on a phone the wait can be tens of seconds. The tagged error is what
  // tells React Query and the screens not to retry.
  if (isOffline()) throw offlineError();

  await admit(options.priority ?? 'interactive', options.signal);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  // An external abort (a screen unmounting, a query cancelled) has to reach the
  // socket too, and `fetch` only takes one signal — so both are bridged onto
  // the controller this request actually uses.
  const onExternalAbort = () => ctrl.abort();
  options.signal?.addEventListener('abort', onExternalAbort);

  try {
    const res = await fetch(API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : null),
      },
      body: JSON.stringify({ query, variables: options.variables ?? {} }),
      signal: ctrl.signal,
    });

    // Before the status is interpreted: a 429's headers are the only thing that
    // says how long the whole app has to hold still.
    observe(res);

    if (res.status === 429) {
      throw rateLimited(retryAfterOf(res) || 2000);
    }
    if (!res.ok) {
      // The body is only read for 4xx — a 5xx page is AniList's HTML error
      // screen, and putting it in an error message helps nobody.
      const body = res.status >= 500 ? undefined : await res.text().catch(() => undefined);
      throw statusError(res.status, body?.slice(0, 160));
    }

    const json = (await res.json()) as { data?: T };
    if (json.data == null) throw statusError(res.status || 200, 'empty response');
    return json.data;
  } catch (e) {
    // `abort()` surfaces as an AbortError, which is indistinguishable from the
    // timeout unless the timer is the reason. The timer variable tells us.
    if (ctrl.signal.aborted && !options.signal?.aborted) throw timedOut();
    throw e;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Whether the caller cancelled, as opposed to the request failing. Retrying a
 * cancellation would keep a dead screen's work alive on the wire.
 */
function isAbort(e: unknown): boolean {
  return (e as { name?: string })?.name === 'AbortError';
}

/** Whether this failure could plausibly become a success on another attempt. */
function isRetryable(e: unknown): boolean {
  if (isAbort(e)) return false;
  // No network is not a transient transport failure: every retry would fail
  // the same way and only delay the moment the screen can say so.
  if (isOfflineError(e)) return false;
  if (isTimeout(e)) return true;
  if ((e as GqlError)?.retryAfterMs != null) return true;
  const status = (e as GqlError)?.status;
  if (status != null) return status >= 500;
  // A bare network failure has no status at all. TypeError is what RN's fetch
  // throws when the socket never opened.
  return e instanceof TypeError;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onTheAbort);
      resolve();
    }, ms);
    function onTheAbort() {
      clearTimeout(t);
      reject(abortError());
    }
    signal?.addEventListener('abort', onTheAbort, { once: true });
  });

/**
 * One AniList document. De-duplicated, gated, timed, retried.
 *
 * @example
 * const data = await gql<{ Page: { media: MediaItem[] } }>(QUERY, { variables: { id } });
 */
export async function gql<T>(
  query: string,
  { variables, signal, token, label, priority = 'interactive' }: GqlOptions = {}
): Promise<T> {
  const key = keyFor(query, variables, token);
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;

  const run = (async () => {
    const max = ATTEMPTS[priority];
    let lastError: unknown;

    for (let attempt_ = 1; attempt_ <= max; attempt_++) {
      try {
        return await attempt<T>(query, { variables, signal, token, label, priority });
      } catch (e) {
        lastError = e;
        if (attempt_ === max || !isRetryable(e)) throw e;
        // The radio can disappear between attempts. Do not spend a backoff
        // sleeping on a connection that is already known to be gone.
        if (isOffline()) throw offlineError();

        // A rate limit is NOT slept out here. The gate already knows about the
        // breaker and will hold this request (and every other one) until it
        // expires, so sleeping here too would make a 429 cost twice what
        // AniList asked for — which is how a limit turns into a ban.
        if ((e as GqlError).retryAfterMs != null) continue;

        await sleep(RETRY_BASE_MS * 2 ** (attempt_ - 1), signal);
      }
    }
    throw lastError;
  })();

  inflight.set(key, run);
  try {
    return await run;
  } finally {
    if (inflight.get(key) === run) inflight.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

/** A snapshot of the gate, for the developer panel in Settings. */
export interface RateLimitStatus {
  /** Requests this client may still admit in the current minute, interactively. */
  remaining: number;
  /** The app's own ceiling, deliberately under AniList's published one. */
  ceiling: number;
  windowMs: number;
  /** What AniList last said was left, or null if it has not said. */
  serverRemaining: number | null;
  /** Non-zero while the 429 breaker is holding everything. */
  blockedForMs: number;
  /** Requests currently waiting for a slot. */
  queued: number;
  /** Slots background warming may not touch. */
  reserve: number;
}

/**
 * The gate's current position.
 *
 * Read by Settings → Storage & Data only. It reports the LOCAL window and, when
 * there is one, AniList's own count beside it — the pair is the useful thing,
 * because a large gap between them is the only evidence a person has that the
 * pacing or the reserve is doing its job.
 */
export function rateLimitStatus(): RateLimitStatus {
  const now = Date.now();
  return {
    remaining: windowSlots(now),
    ceiling: APP_CEILING,
    windowMs: WINDOW_MS,
    serverRemaining:
      serverSlots(now) == null ? null : Math.max(0, (serverRemaining ?? 0) - spentSinceSample),
    blockedForMs: breakerWait(now),
    queued: waiters.length,
    reserve: INTERACTIVE_RESERVE,
  };
}

/**
 * How much of the minute's allowance is left, at interactive priority.
 *
 * Kept as a number as well as the snapshot above because two check scripts read
 * it, and because "how many are left" is the question someone actually asks.
 */
export function budgetRemaining(): number {
  return windowSlots(Date.now());
}
