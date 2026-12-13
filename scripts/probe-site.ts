// THE CHEAP GATE — can this site become an extension, before we build one?
//
// Reading a site properly takes an hour. Answering "is there anything here" takes
// one request, and it is the difference between spending that hour on a source we
// can use and spending it on a source that only embeds a player we already have.
//
// It looks at the WATCH PAGE, because that is the page the user opens and the page
// whose network calls do the real work. What it reports is evidence, not a promise:
//
//   ids        anilist / mal numbers already in the HTML -> match() is a field read
//   streams    .m3u8 / .mp4 urls already in the HTML      -> resolve() is near-free
//   embeds     iframe / player hosts the page loads       -> one more hop, but JSON
//   api        paths like /api/... in the HTML            -> there is a real endpoint
//   js shell   a tiny HTML page + a JS bundle             -> the work is client-side,
//                                                          so the API has to be read
//                                                          out of the bundle
//
// Verdicts are a rough rank, so we spend an hour on the promising ones:
//
//   STREAMS-IN-HTML  everything is in the page          -> EASIEST
//   ID + EMBED       ids known, one player hop to read  -> EASY
//   API IN PAGE      endpoint named, shape unknown      -> MEDIUM
//   JS SHELL         API lives in a bundle              -> HARDER
//   NOTHING          dead page, captcha, or a login     -> STOP
//
// It also flags a CDN we already cover, because re-playing the same rip through a
// second domain adds a failure row to the picker and no library.
//
// Usage:
//   npx tsx scripts/probe-site.ts <watchUrl> [<watchUrl> ...]
//   npx tsx scripts/probe-site.ts --referer=https://ume.to/ <watchUrl>

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/** Hosts our extensions already play from. A new site on one of these adds no
 *  library and no fallback — see the route-convergence note in scrapper.md. */
const COVERED = [
  // mega
  'megaplay.buzz',
  // filmu (bingr)
  'bingr.one',
  'hikari.streamrip.fun',
  // zoko
  'zokoanime.video',
  'dramahot.top',
  // the anikoto family
  'anikoto.cz',
  'animesogo.to',
  'anichi.cz',
];

/**
 * 30s, not 10: two of the sites in our own list answer curl in 2s and refuse
 * Node/undici entirely (a TLS-fingerprint gate — the same class of gate that
 * makes `test-extensions` red on this machine, see scrapper.md). A short deadline
 * turns that into "dead", which is the one answer this script must not give
 * wrongly. A no-answer row says so and asks for a curl retry instead.
 */
const TIMEOUT_MS = 30_000;

interface Findings {
  url: string;
  status: number;
  bytes: number;
  anilist: string[];
  mal: string[];
  streams: string[];
  embeds: string[];
  api: string[];
  framework: string[];
  covered: string[];
}

function uniq(list: string[]): string[] {
  return [...new Set(list)];
}

function matchAll(text: string, re: RegExp, group = 1, limit = 4): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(re)) {
    const v = m[group];
    if (v) out.push(v);
    if (out.length >= limit) break;
  }
  return uniq(out);
}

async function probe(url: string, referer?: string): Promise<Findings> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let html = '';
  let status = 0;
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml',
        ...(referer ? { Referer: referer } : {}),
      },
    });
    status = res.status;
    html = await res.text();
  } catch {
    clearTimeout(t);
    return {
      url,
      status: 0,
      bytes: 0,
      anilist: [],
      mal: [],
      streams: [],
      embeds: [],
      api: [],
      framework: [],
      covered: [],
    };
  }
  clearTimeout(t);

  // AniList ids in a page are 5-7 digits next to a key. A bare "anilist" mention
  // without a number is not a mapping, so the number is what is captured.
  const anilist = uniq([
    ...matchAll(html, /anilist(?:Id|_id|ID)?["'\s:=]+(\d{3,8})/gi),
    // An embed url often carries the id in its own path: `/embed/ani/205909`.
    // That is a mapping we get for free, so it counts as an id in the page.
    ...matchAll(html, /\/(?:embed|watch)\/(?:ani|anilist)\/(\d{3,8})/gi),
  ]);
  const mal = matchAll(html, /(?:malId|mal_id|id_mal|myanimelist)["'\s:=]+(\d{1,7})/gi);
  const streams = matchAll(html, /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)[^\s"'<>\\]*/gi, 0, 6);
  const embeds = matchAll(
    html,
    /https?:\/\/[^\s"'<>\\]*(?:embed|player)\/[^\s"'<>\\]*/gi,
    0,
    6
  );
  const api = matchAll(html, /["'](\/api\/[a-z0-9/_-]{2,40})["']/gi, 1, 8);
  const framework = [
    html.includes('__NEXT_DATA__') ? 'next' : '',
    html.includes('__NUXT__') ? 'nuxt' : '',
    /\/build\/[a-z0-9]+\/assets\//i.test(html) ? 'vite-build' : '',
    html.length < 8000 && /<script[^>]+src=/i.test(html) ? 'js-shell' : '',
  ].filter(Boolean);

  const haystack = [...streams, ...embeds, ...api, url].join(' ').toLowerCase();
  const covered = COVERED.filter((host) => haystack.includes(host));

  return {
    url,
    status,
    bytes: html.length,
    anilist,
    mal,
    streams,
    embeds,
    api,
    framework: uniq(framework),
    covered,
  };
}

function verdict(f: Findings): string {
  if (!f.status) return 'NO ANSWER — blocked here or dead. Retry with curl before deciding.';
  if (f.covered.length && !f.streams.length) {
    return `STOP — ${f.covered.join(', ')} is a CDN we already play from`;
  }
  if (f.streams.length) return 'STREAMS-IN-HTML — easiest possible source';
  if ((f.anilist.length || f.mal.length) && f.embeds.length) {
    return 'ID + EMBED — mapping is free, one player hop to read';
  }
  if (f.api.length) return 'API IN PAGE — endpoint named, shape unknown';
  if (f.framework.length) return 'JS SHELL — the API lives in the bundle';
  return 'NOTHING — no ids, no streams, no embed in the HTML';
}

async function main() {
  const args = process.argv.slice(2);
  const referer = args.find((a: string) => a.startsWith('--referer='))?.slice('--referer='.length);
  const urls = args.filter((a: string) => !a.startsWith('--'));
  if (!urls.length) {
    console.error('usage: npx tsx scripts/probe-site.ts [--referer=URL] <watchUrl> [...]');
    process.exit(2);
  }

  const rows: Findings[] = [];
  for (const url of urls) rows.push(await probe(url, referer));

  for (const f of rows) {
    console.log(`\n=== ${f.url}`);
    console.log(`  status ${f.status}  html ${f.bytes} bytes`);
    if (f.anilist.length) console.log(`  anilist   ${f.anilist.join(' ')}`);
    if (f.mal.length) console.log(`  mal       ${f.mal.join(' ')}`);
    if (f.streams.length) console.log(`  streams   ${f.streams.join('\n            ')}`);
    if (f.embeds.length) console.log(`  embeds    ${f.embeds.join('\n            ')}`);
    if (f.api.length) console.log(`  api       ${f.api.join(' ')}`);
    if (f.framework.length) console.log(`  shell     ${f.framework.join(' ')}`);
    console.log(`  VERDICT   ${verdict(f)}`);
  }
}

void main();
