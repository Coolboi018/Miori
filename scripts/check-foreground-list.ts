/**
 * The user's list is the one cache slice a resume may force-refresh — and even
 * it is now gated by AGE (2 Dec).
 *
 * `refetchStaleOnForeground` deliberately sits behind `staleTime`: a resume
 * refetches only what went stale, and not one request more. But the user's LIST
 * is the one slice of the cache another device writes: a rate change made on the
 * web must not wait out five minutes of `staleTime` just because the entries
 * were fetched recently. So it gets a `staleTime`-bypassing refresh, scoped
 * TIGHTLY to the list slice:
 *
 *   - `['home', userId, …]` — the user's own rails.
 *   - `['home', 'anon', …]` — the guest rails are public data. Exactly the case
 *     the sweep's restraint exists for; fetching one of these on every foreground
 *     would re-introduce the forced-request storm with a comment claiming it was
 *     a fix (`scripts/test-transport.ts` covers anon keys elsewhere; this check
 *     covers the foreground rule).
 *   - `['listEntry', id]` — only when it has an OBSERVER. An entry nobody is
 *     looking at must not cost a per-media request; the next mount refetches
 *     under its own rules.
 *   - `['viewer']` — unkeyed, dropped at sign-out, so present ⇒ session.
 *
 * ⚠️ AND "BYPASSES STALETIME" IS NOT "BYPASSES EVERYTHING". The report was "I
 * went to another app and came back and it used six or eight requests", with the
 * list slice the worst offender: it ran on EVERY ring, including a ten-second
 * hop to read a notification, and spent home + viewer + every open entry to
 * re-learn data that was seconds old. So the slice now skips anything whose data
 * arrived within `RESUME_LIST_MIN_AGE_MS` (90s), while a data-less (errored)
 * entry is always eligible. Both halves are pinned below.
 *
 * This runs the REAL `refreshUserListOnForeground` against a real
 * `QueryClient` — the filters being pinned are the kind that silently rot
 * into "refetch everything" or "refetch nothing" without any type error or
 * lint complaint.
 *
 * Run with:  npx tsx scripts/check-foreground-list.ts
 */
import { QueryObserver } from '@tanstack/react-query';

import { queryClient, refreshUserListOnForeground, refetchStaleOnForeground } from '../lib/query/client';

let failures = 0;
function check(name: string, pass: boolean, detail = '') {
  if (pass) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A movable clock, so "this data is two minutes old" is one assignment. */
let clockOffset = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + clockOffset;
const ageEverything = (ms: number) => {
  clockOffset += ms;
};

/** Zeroes the counters between the setup fetches and the decision under test. */
const counts: Record<string, number> = {};

function settle() {
  // Observers settle long before we ask anything of the counters; 30ms is
  // generous for fetchFns that resolve synchronously.
  return sleep(30);
}

async function main() {
  const make = (name: string, key: readonly unknown[], value: string, staleTime: number) => {
    // The observer is kept subscribed for the whole battery (unsubscribed
    // entries have a dedicated case below). staleTime pins the staleness the
    // sweep would apply; `refreshUserListOnForeground` must ignore it — but NOT
    // the data's age.
    const obs = new QueryObserver(queryClient, {
      queryKey: [...key],
      queryFn: () => {
        counts[name] = (counts[name] ?? 0) + 1;
        return value;
      },
      staleTime,
    });
    obs.subscribe(() => undefined);
    return obs;
  };

  const home = make('home', ['home', 42, '10'], 'H', Infinity);
  const anonHome = make('anon', ['home', 'anon', '10'], 'A', Infinity);
  const media = make('media', ['media', 7], 'M', Infinity);
  const entry = make('entry', ['listEntry', 9], 'E', Infinity);
  const viewer = make('viewer', ['viewer'], 'V', Infinity);
  // An entry with an observer that was then REMOVED before the refresh ran —
  // the mount/unmount shape (detail page scrolled past, sheet closed).
  const gone = make('gone', ['listEntry', 11], 'G', Infinity);
  gone.destroy();

  await settle(); // absorbs the subscribe-time first fetches
  Object.keys(counts).forEach((k) => (counts[k] = 0));

  // ---- 1. a list fetched moments ago is NOT worth a burst ------------------
  await refreshUserListOnForeground();
  await settle();
  check(
    'a list fetched seconds ago is not re-fetched on resume',
    !counts.home && !counts.entry && !counts.viewer,
    JSON.stringify(counts) + ' — the resume floor is what stops an app-hop burst'
  );

  // ---- 2. once it is old, the whole list slice still refreshes -------------
  ageEverything(5 * 60_000);
  await refreshUserListOnForeground();
  await settle();

  check(
    'the user-keyed home rails ARE re-fetched once the data is old',
    counts.home === 1,
    `fetched ${counts.home ?? 0}× — the list slice stopped bypassing the age floor`
  );
  check(
    'the guest rails (home/anon) are NOT force-fetched',
    !counts.anon,
    `fetched ${counts.anon ?? 0}× — the forced-refresh re-introduced the forced-request storm`
  );
  check('a mounted listEntry is force-fetched once it is old', counts.entry === 1, `fetched ${counts.entry ?? 0}×`);
  check(
    'an UNMOUNTED listEntry is left alone',
    !counts.gone,
    `fetched ${counts.gone ?? 0}× — a burst of per-media requests on every foreground`
  );
  check('`viewer` is force-fetched once it is old', counts.viewer === 1, `fetched ${counts.viewer ?? 0}×`);
  check(
    'public media detail is NOT part of the list slice',
    !counts.media,
    `fetched ${counts.media ?? 0}× — the slice leaked into generic content`
  );

  // ---- 3. the pairing with the sweep -------------------------------------
  // After the force-refresh everything just re-fetched is FRESH, so the sweep
  // that follows must fetch nothing — the forced refresh renders the sweep a
  // no-op for these keys rather than a doubling of them.
  await refetchStaleOnForeground();
  await settle();
  check(
    'the stale sweep does not re-fetch what the list refresh just covered',
    counts.home === 1 && counts.entry === 1 && counts.viewer === 1,
    JSON.stringify(counts)
  );

  home.destroy();
  anonHome.destroy();
  media.destroy();
  entry.destroy();
  viewer.destroy();
  queryClient.clear();

  console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
  process.exit(failures ? 1 : 0);
}

void main();
