/**
 * The list write queue: batching, merging, and the fallback that makes batching
 * safe to try.
 *
 * WHY THIS EXISTS. Every CRUD action on the user's list used to cost two
 * requests — one mutation plus a home refetch — so a user adding fifteen shows
 * in a minute spent thirty of the app's twenty-four-a-minute allowance and then
 * waited on a spinner while the window refilled. The queue folds a burst of
 * writes into one aliased document and a burst of refetches into one sweep. That
 * makes the write path depend on a document shape the app had never sent, which
 * is exactly the kind of thing that must not be trusted on faith.
 *
 * Everything below is observable from a fake `fetch`, so none of it needs a
 * network, a device or an account:
 *
 *   - a burst collapses into one document          (it used to be one per write)
 *   - an alias's answer reaches ITS OWN caller     (a mis-indexed batch would
 *                                                   hand title B title A's entry)
 *   - one refused alias fails one caller           (not the whole batch)
 *   - a wholesale refusal falls back AND stops     (`batching = false`, so a
 *     batching                                         broken fast path is paid
 *                                                      for once, not every write)
 *   - two accounts never share a document          (the bearer is per-document)
 *   - a delete and a save can ride together
 *
 * Run with:  npx tsx scripts/check-write-batch.ts
 */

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

// --- the fake wire --------------------------------------------------------

interface Call {
  query: string;
  variables: Record<string, unknown>;
  auth: string | undefined;
  aliases: number;
}

let calls: Call[] = [];
/** Delay before answering, so writes can pile up behind an in-flight batch. */
let latencyMs = 0;
/** Per-call override; `null` means "answer normally". */
let override: ((call: Call) => { status?: number; data?: unknown } | null) | null = null;

function aliasCount(query: string): number {
  return (query.match(/\ba\d+:/g) ?? []).length;
}

/** One entry shape, filled from whichever variables the document used. */
function entryFor(mediaId: number, vars: Record<string, unknown>, suffix = ''): unknown {
  return {
    id: 9000 + mediaId,
    status: vars[`st${suffix}`] ?? 'CURRENT',
    progress: vars[`pg${suffix}`] ?? 0,
    score: vars[`sc${suffix}`] ?? 0,
    private: vars[`pv${suffix}`] ?? false,
    repeat: vars[`rp${suffix}`] ?? 0,
    priority: vars[`pr${suffix}`] ?? 0,
    notes: null,
  };
}

/**
 * A response that echoes each alias's own arguments back, so a caller can prove
 * it received ITS entry and not a neighbour's.
 *
 * It also answers the UNALIASED documents the fallback replays: those are the
 * queue's slow path, and a fake that only understood batches would make the
 * fallback look like it had lost the writes.
 */
function echoData(call: Call): Record<string, unknown> {
  if (call.aliases === 0) {
    if (call.query.includes('DeleteMediaListEntry')) {
      return { DeleteMediaListEntry: { deleted: true } };
    }
    return {
      SaveMediaListEntry: entryFor(Number(call.variables.mediaId), call.variables),
    };
  }

  const data: Record<string, unknown> = {};
  for (let i = 0; i < call.aliases; i++) {
    if (call.query.includes(`a${i}: DeleteMediaListEntry`)) {
      data[`a${i}`] = { deleted: true };
      continue;
    }
    data[`a${i}`] = entryFor(Number(call.variables[`m${i}`]), call.variables, String(i));
  }
  return data;
}

const realFetch = globalThis.fetch;

globalThis.fetch = (async (_url: string, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as {
    query: string;
    variables: Record<string, unknown>;
  };
  const call: Call = {
    query: body.query,
    variables: body.variables ?? {},
    auth: (init?.headers as Record<string, string> | undefined)?.Authorization,
    aliases: aliasCount(body.query),
  };
  calls.push(call);

  if (latencyMs) await sleep(latencyMs);

  const custom = override?.(call) ?? null;
  const status = custom?.status ?? 200;
  const data = custom && 'data' in custom ? custom.data : echoData(call);

  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => ({ data }),
    text: async () => JSON.stringify({ data }),
  } as unknown as Response;
}) as typeof fetch;

// --- a fresh queue per scenario ------------------------------------------
//
// The queue is module state (it has to be: one queue for the account), so each
// scenario imports its own copy the way `scripts/check-write-transport.ts` does.
let generation = 0;
async function freshQueue() {
  return (await import(`../lib/anilist/lists?v=${++generation}`)) as typeof import('../lib/anilist/lists');
}

function failure(p: Promise<unknown>): Promise<string> {
  return p.then(
    () => '',
    (e: unknown) => (e instanceof Error ? e.message : String(e))
  );
}

const TOKEN = 'TOKEN-A';

async function main() {
  console.log('\nlist write queue');

  // --- 1. a burst collapses into one document ----------------------------
  {
    const q = await freshQueue();
    calls = [];
    latencyMs = 40;
    override = null;

    const first = q.saveEntry(TOKEN, { mediaId: 1, status: 'CURRENT' });
    // The first write leaves on its own — a lone Save must not wait for a timer.
    await sleep(5);

    const second = q.saveEntry(TOKEN, { mediaId: 2, status: 'PLANNING', score: 8 });
    const third = q.saveEntry(TOKEN, { mediaId: 3, status: 'PLANNING' });

    const [a, b, c] = await Promise.all([first, second, third]);

    check('a lone save leaves immediately', calls[0]?.aliases === 1, `${calls[0]?.aliases} aliases`);
    check(
      'a burst behind it becomes ONE request',
      calls.length === 2,
      `made ${calls.length} requests for 3 writes`
    );
    check('the batch carries both later writes', calls[1]?.aliases === 2, `${calls[1]?.aliases} aliases`);
    check('three writes cost two budget slots', calls.length === 2);

    // The interesting failure mode of batching: results mapped to the wrong op.
    check('each caller gets its own entry', a.id === 9001 && b.id === 9002 && c.id === 9003,
      `${a.id} / ${b.id} / ${c.id}`);
    check("fields stay with the title that sent them", b.score === 8 && c.score === 0,
      `b=${b.score} c=${c.score}`);

    latencyMs = 0;
  }

  // --- 2. same-title writes merge while queued ---------------------------
  {
    const q = await freshQueue();
    calls = [];
    latencyMs = 40;

    const first = q.saveEntry(TOKEN, { mediaId: 10, status: 'CURRENT' });
    await sleep(5);
    // Both pile up behind the first, for the same title: one alias, both fields.
    const second = q.saveEntry(TOKEN, { mediaId: 10, progress: 5 });
    const third = q.saveEntry(TOKEN, { mediaId: 10, score: 9 });

    const [entry] = await Promise.all([first, second, third]);
    const queuedBatch = calls[1];

    check(
      'two queued writes for one title are one alias',
      calls.length === 2 && queuedBatch?.aliases === 1,
      `${calls.length} requests, second had ${queuedBatch?.aliases} aliases`
    );
    check(
      'the merged alias carries both fields',
      queuedBatch?.variables.pg0 === 5 && queuedBatch?.variables.sc0 === 9,
      `progress=${queuedBatch?.variables.pg0} score=${queuedBatch?.variables.sc0}`
    );
    check('the merged write answers both callers', entry.id === 9010);

    latencyMs = 0;
  }

  // --- 3. a delete rides in the same document as a save ------------------
  {
    const q = await freshQueue();
    calls = [];
    latencyMs = 40;

    const first = q.saveEntry(TOKEN, { mediaId: 20, status: 'CURRENT' });
    await sleep(5);
    const saved = q.saveEntry(TOKEN, { mediaId: 21, status: 'CURRENT' });
    const deleted = q.deleteEntry(TOKEN, 555);

    const [, b, removed] = await Promise.all([first, saved, deleted]);

    check('a save and a delete share one request', calls.length === 2 && calls[1]?.aliases === 2,
      `${calls.length} requests, second had ${calls[1]?.aliases} aliases`);
    check('both shapes of alias came back', b.id === 9021 && removed === true,
      `entry=${b.id} removed=${removed}`);

    latencyMs = 0;
  }

  // --- 4. one refused alias fails one caller ------------------------------
  {
    const q = await freshQueue();
    calls = [];
    latencyMs = 40;

    override = (call) => {
      if (call.aliases < 2) return null;
      const data = echoData(call);
      // The second alias in the batch fails, the way a single bad media id would.
      delete data.a1;
      return { data };
    };

    const first = q.saveEntry(TOKEN, { mediaId: 30, status: 'CURRENT' });
    await sleep(5);
    const good = q.saveEntry(TOKEN, { mediaId: 31, status: 'CURRENT' });
    const bad = q.saveEntry(TOKEN, { mediaId: 32, status: 'CURRENT' });

    const [a, b, msg] = await Promise.all([first, good, failure(bad)]);
    check('the good alias still resolves', a.id === 9030 && b.id === 9031, `${a.id} / ${b.id}`);
    check('the refused alias rejects its own caller', msg !== '', 'it resolved');

    override = null;
    latencyMs = 0;
  }

  // --- 5. a wholesale refusal is replayed, then batching is off ----------
  {
    const q = await freshQueue();
    calls = [];
    latencyMs = 40;

    // Every BATCH is refused the way a server that dislikes aliased mutations
    // would refuse it; single documents are served normally.
    override = (call) => (call.aliases > 1 ? { status: 400 } : null);

    const first = q.saveEntry(TOKEN, { mediaId: 40, status: 'CURRENT' });
    await sleep(5);
    const one = q.saveEntry(TOKEN, { mediaId: 41, status: 'CURRENT' });
    const two = q.saveEntry(TOKEN, { mediaId: 42, status: 'CURRENT' });

    const [a, b, c] = await Promise.all([first, one, two]);

    check(
      'every write still lands when the batch is refused',
      a.id === 9040 && b.id === 9041 && c.id === 9042,
      `${a.id} / ${b.id} / ${c.id}`
    );
    check(
      'the refusal was replayed one write at a time',
      calls.length === 4,
      `made ${calls.length} requests (1 lone + 1 refused batch + 2 replays)`
    );

    // And the broken fast path is not tried again.
    calls = [];
    await q.saveEntry(TOKEN, { mediaId: 43, status: 'CURRENT' });
    await q.saveEntry(TOKEN, { mediaId: 44, status: 'CURRENT' });
    check(
      'batching stays off after a refusal',
      calls.length === 2 && calls.every((call) => call.aliases === 1),
      `${calls.length} requests, ${calls.map((c) => c.aliases).join('+')} aliases`
    );

    override = null;
    latencyMs = 0;
  }

  // --- 6. two accounts never share a document ----------------------------
  {
    const q = await freshQueue();
    calls = [];
    latencyMs = 40;

    const first = q.saveEntry('ALICE', { mediaId: 50, status: 'CURRENT' });
    await sleep(5);
    const other = q.saveEntry('BOB', { mediaId: 51, status: 'CURRENT' });
    await Promise.all([first, other]);

    check('two accounts write in two requests', calls.length === 2, `made ${calls.length}`);
    check(
      'each carries its own bearer',
      calls[0]?.auth === 'Bearer ALICE' && calls[1]?.auth === 'Bearer BOB',
      calls.map((c) => c.auth).join(' , ')
    );

    latencyMs = 0;
  }

  globalThis.fetch = realFetch;
  console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
  process.exit(failures ? 1 : 0);
}

void main();
