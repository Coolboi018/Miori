// A deadline that SETTLES, on every platform.
//
// WHY THIS EXISTS AT ALL, given every presence call already passes an
// `AbortController`. React Native's fetch can ignore an abort once the response
// headers have arrived: the body stream stalls and the promise never settles.
// That is not theoretical — it is the bug `lib/media/kitsuEpisodes` was fixed
// for (one hung request froze a whole serial chain for the session), and the
// same shape here is worse in two visible ways:
//
//   - `register` in `presence/art.ts` keeps an in-flight entry per poster, so a
//     request that never answers would wedge that poster for the session;
//   - the OAuth code exchange and the `/users/@me` read are awaited by the
//     login screen, so a hung one spins "Connecting…" forever.
//
// So the timer rejects on its own. The abort is still passed to fetch — it
// frees the socket when it works — but correctness no longer depends on it.
export async function withDeadline<T>(
  work: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
