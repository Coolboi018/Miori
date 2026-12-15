// Offline checks for the Anigato extension, plus `--live` end-to-end checks
// against https://anigato.lol.

import { createAnigatoExtension } from '../lib/extensions/anigato';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ok    ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function section(name: string) {
  console.log(`\n${name}`);
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function jsonResponse(status: number, body: any): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

const MOCK_CATALOG = {
  id: 111,
  idMal: 2222,
  title: { romaji: 'Test Anime', english: 'Test Anime', userPreferred: 'Test Anime' },
  episodes: 2,
  duration: 24,
};

const MOCK_EPISODES = {
  success: true,
  episodes: [
    { id: 'anigato-111-2', number: 2, title: ' Second ', thumbnail: 'https://img.test/2.jpg', description: ' Two ' },
    { id: 'anigato-111-0', number: 0, title: 'Special', thumbnail: 'https://img.test/0.jpg', description: 'Zero' },
    { id: 'anigato-111-1', number: 1, title: 'First', thumbnail: 'https://img.test/1.jpg', description: 'One' },
    { id: 'anigato-111-1b', number: 1, title: 'Duplicate', thumbnail: 'https://img.test/dup.jpg', description: 'Dup' },
  ],
};

const SUBTITLES = [
  { url: '/api/sub.ass?d=eng-ass', lang: 'en', label: 'English', default: true, format: 'ass' },
  { url: '/api/sub.vtt?url=ar', lang: 'Arabic', label: 'Arabic' },
  { url: '/api/sub.vtt?url=en', lang: 'English', label: 'English' },
  { url: '/api/sub.vtt?url=en', lang: 'English', label: 'English duplicate' },
  { url: '/api/sub-translate.vtt?url=nl', lang: 'nl', label: 'Nederlands', machine: true },
];

const MOCK_SUB_WATCH = {
  success: true,
  streams: [
    {
      serverName: 'Server 2',
      name: 'Self',
      quality: 'auto',
      type: 'sub',
      isM3U8: true,
      url: 'https://anigato.lol/111/1/sub/master.m3u8?w=1&t=self',
      subtitles: SUBTITLES,
    },
    {
      serverName: 'Server 3',
      name: 'Vault',
      quality: 'auto',
      type: 'sub',
      isM3U8: true,
      url: 'https://anigato.lol/111/1/sub/vault/index.m3u8?w=1&t=vault',
      subtitles: [{ url: '/api/sub.vtt?url=en', lang: 'English', label: 'English' }],
    },
    {
      serverName: 'Server 5',
      name: 'Main (Fastest)',
      quality: 'auto',
      type: 'sub',
      isM3U8: true,
      url: '/api/stream/proxy?url=s1.tok',
      subtitles: [],
    },
    {
      serverName: 'Server 4',
      name: 'Self 2',
      quality: 'auto',
      type: 'sub',
      isM3U8: true,
      url: 'https://anigato.lol/m3/111/1/sub/master.m3u8?w=1&t=self2',
      subtitles: [],
    },
    {
      serverName: 'Server 7',
      name: 'node',
      quality: '1080p',
      type: 'sub',
      isM3U8: true,
      url: 'https://anigato.lol/m3/111/1/sub/n1/index.m3u8?w=1&t=node',
      subtitles: [],
    },
    {
      serverName: 'Server 1',
      name: '1',
      quality: 'auto',
      type: 'sub',
      isM3U8: true,
      url: 'https://cdn.test/v/1/lib/111/1/sub/master.m3u8',
      subtitles: [],
    },
    {
      serverName: 'Server 1',
      name: '1',
      quality: 'auto',
      type: 'sub',
      isM3U8: true,
      url: 'https://cdn.test/v/1/lib/111/1/sub/master.m3u8',
      subtitles: [],
    },
  ],
};

const MOCK_DUB_WATCH = {
  success: true,
  streams: [
    {
      serverName: 'Server 1',
      name: '1',
      quality: 'auto',
      type: 'dub',
      isM3U8: true,
      url: 'https://cdn.test/v/1/lib/111/1/dub/master.m3u8',
      subtitles: SUBTITLES,
    },
  ],
};

function mockFetch(seen: Array<{ url: string; headers: Record<string, string> }>): typeof fetch {
  return (async (input: any, init?: any) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === 'object') {
      for (const [k, v] of Object.entries(init.headers)) headers[k.toLowerCase()] = String(v);
    }
    seen.push({ url, headers });
    if (url === 'https://anigato.lol/api/catalog/anime/111') return jsonResponse(200, MOCK_CATALOG);
    if (url === 'https://anigato.lol/api/catalog/anime/999') return jsonResponse(404, { error: 'Not found' });
    if (url === 'https://anigato.lol/api/episodes/111?title=') return jsonResponse(200, MOCK_EPISODES);
    if (url === 'https://anigato.lol/api/episodes/500?title=') {
      return jsonResponse(200, { success: true, episodes: [] });
    }
    if (url.startsWith('https://anigato.lol/api/watch/111/sub/1?')) {
      return jsonResponse(200, MOCK_SUB_WATCH);
    }
    if (url.startsWith('https://anigato.lol/api/watch/111/dub/1?')) {
      return jsonResponse(200, MOCK_DUB_WATCH);
    }
    if (url.startsWith('https://anigato.lol/api/skip-times/2222/1?')) {
      return jsonResponse(200, {
        success: true,
        malId: 2222,
        episode: 1,
        segments: [
          { kind: 'intro', start: 10, end: 100 },
          { kind: 'outro', start: 1300, end: 1390 },
        ],
      });
    }
    if (url.startsWith('https://anigato.lol/api/watch/112/sub/1?') || url.startsWith('https://anigato.lol/api/watch/112/dub/1?')) {
      return jsonResponse(200, {
        success: true,
        streams: [
          {
            serverName: 'Server 2',
            name: 'Self',
            url: 'https://anigato.lol/112/1/sub/master.m3u8?w=1&t=x',
            isM3U8: true,
            subtitles: [],
          },
        ],
      });
    }
    if (url.startsWith('https://anigato.lol/api/watch/113/sub/1?')) {
      return jsonResponse(200, {
        success: true,
        streams: [
          {
            serverName: 'Server 3',
            name: 'Vault',
            url: 'https://anigato.lol/113/1/sub/vault/index.m3u8?w=1&t=x',
            isM3U8: true,
            subtitles: [],
          },
        ],
      });
    }
    if (url.startsWith('https://anigato.lol/api/watch/113/dub/1?')) return jsonResponse(404, { error: 'No dub' });
    return jsonResponse(404, { error: 'Not found' });
  }) as typeof fetch;
}

async function offlineTests() {
  section('offline (mocked Anigato API)');
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const ext = createAnigatoExtension({ fetchImpl: mockFetch(seen) });

  check('match accepts a catalog AniList id', (await ext.match(111)).available === true);
  check('match rejects a missing id', (await ext.match(999)).available === false);
  const catReq = seen.find((r) => r.url.includes('/api/catalog/anime/111'));
  check(
    'API requests carry browser headers',
    !!catReq &&
      catReq.headers.referer === 'https://anigato.lol/' &&
      catReq.headers.origin === 'https://anigato.lol' &&
      catReq.headers['user-agent'] === UA
  );

  const eps = await ext.episodes(111);
  check('episodes sorted, zero and duplicate dropped', eps.length === 2 && eps[0].number === 1 && eps[1].number === 2);
  check(
    'episode fields mapped',
    eps[0].title === 'First' &&
      eps[0].poster === 'https://img.test/1.jpg' &&
      eps[0].synopsis === 'One' &&
      eps[0].duration === null
  );
  let emptyThrew = false;
  try {
    await ext.episodes(500);
  } catch {
    emptyThrew = true;
  }
  check('empty episode list throws', emptyThrew);

  const sources = await ext.resolve(111, 1, 3333);
  const labels = sources.map((s) => s.quality);
  check('resolve keeps plain HLS servers only', sources.length === 4, labels.join(', '));
  check('resolve skips Self and Self 2 encrypted playlists', !sources.some((s) => /anigato\.lol\/(?:m3\/)?111\/1\/sub\/master\.m3u8/.test(s.url)), sources.map((s) => s.url).join(' | '));
  check('resolve deduplicates by URL', sources.filter((s) => s.url.includes('cdn.test') && (s.quality ?? '').startsWith('Sub')).length === 1);
  check(
    'resolve offers sub rows only (no dub rows)',
    labels[0] === 'Sub · Server 3 Vault' &&
      labels.includes('Sub · Server 5 Main (Fastest)') &&
      labels.includes('Sub · Server 7 node') &&
      labels.includes('Sub · Server 1') &&
      labels.every((label) => (label ?? '').startsWith('Sub · ')) &&
      !labels.some((label) => /dub/i.test(label ?? '')),
    labels.join(' | ')
  );
  check(
    'relative proxy URL is made absolute',
    sources.some((s) => s.url === 'https://anigato.lol/api/stream/proxy?url=s1.tok')
  );
  const first = sources[0];
  check(
    'stream headers carry UA, Referer and Origin',
    first.headers?.['User-Agent'] === UA &&
      first.headers?.Referer === 'https://anigato.lol/' &&
      first.headers?.Origin === 'https://anigato.lol'
  );
  const subs = first.subtitles ?? [];
  check(
    'subtitles: ASS skipped, duplicates dropped, VTT only, absolute',
    subs.length === 3 &&
      subs.every((s) => s.url.startsWith('https://anigato.lol/api/') && !s.url.includes('sub.ass')),
    subs.map((s) => `${s.label}:${s.url}`).join(' | ')
  );
  check('English subtitle is first, machine translation last', /^English/i.test(subs[0]?.label ?? '') && subs[subs.length - 1]?.lang === 'nl');
  check('subtitle tracks carry fetch headers', subs.every((s) => s.headers?.Referer === 'https://anigato.lol/'));
  check(
    'skip markers attached to every source',
    sources.every(
      (s) => s.intro?.start === 10 && s.intro?.end === 100 && s.outro?.start === 1300 && s.outro?.end === 1390
    )
  );
  const skipReq = seen.find((r) => r.url.includes('/api/skip-times/2222/1'));
  check('skip-times uses MAL id and catalog duration in seconds', !!skipReq && skipReq.url.includes('length=1440'), skipReq?.url);
  check(
    'watch requests use fast=1 and never request dub',
    seen.some((r) => r.url.includes('/api/watch/111/sub/1?title=&fast=1')) &&
      !seen.some((r) => r.url.includes('/api/watch/111/dub/'))
  );

  let unsupportedThrew = false;
  try {
    await ext.resolve(112, 1);
  } catch {
    unsupportedThrew = true;
  }
  check('no playable servers throws', unsupportedThrew);

  const subOnly = await ext.resolve(113, 1);
  check('sub-only title resolves with one source and no skip markers', subOnly.length === 1 && !subOnly[0].intro && !subOnly[0].outro);
}

async function fetchPlaylist(url: string, headers: Record<string, string>): Promise<{ ok: boolean; status: number; text: string }> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

function firstPlaylistUri(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) return trimmed;
  }
  return null;
}

async function liveTests() {
  section('live Anigato end-to-end (--live)');
  const ext = createAnigatoExtension();

  const match = await ext.match(21);
  check('live match One Piece (21)', match.available === true);
  check('live match missing title false', (await ext.match(99999999)).available === false);

  const onePiece = await ext.episodes(21);
  check('live One Piece has >= 1100 episodes', onePiece.length >= 1100, `got ${onePiece.length}`);
  const dandadan = await ext.episodes(171018);
  check('live Dandadan has 12 episodes', dandadan.length === 12 && dandadan[0].number === 1, `got ${dandadan.length}`);

  const sources = await ext.resolve(171018, 1, 57334);
  console.log(`    sources: ${sources.map((s) => s.quality).join(', ')}`);
  check(
    'live resolve returns sub sources only',
    sources.length >= 1 &&
      sources.every((s) => (s.quality ?? '').startsWith('Sub')) &&
      !sources.some((s) => /dub/i.test(s.quality ?? '')),
    `got ${sources.length}`
  );
  check(
    'live sources carry browser headers',
    sources.every((s) => s.headers?.Referer === 'https://anigato.lol/' && s.headers?.Origin === 'https://anigato.lol' && !!s.headers?.['User-Agent'])
  );
  const firstSub = sources.find((s) => (s.quality ?? '').startsWith('Sub'))!;
  check('live resolve has WEBVTT subtitles', (firstSub.subtitles?.length ?? 0) > 0 && firstSub.subtitles!.every((s) => s.url.startsWith('https://') && !s.url.includes('sub.ass')));
  check('live Dandadan ep 1 has skip markers', !!firstSub.intro || !!firstSub.outro, JSON.stringify({ intro: firstSub.intro, outro: firstSub.outro }));

  // Probe master + first variant for the first sub source.
  const toProbe = [firstSub].filter(Boolean);
  let masterOk = 0;
  let variantOk = 0;
  for (const src of toProbe) {
    try {
      const master = await fetchPlaylist(src.url, src.headers ?? {});
      if (master.ok && master.text.trimStart().startsWith('#EXTM3U')) masterOk++;
      const uri = firstPlaylistUri(master.text);
      if (uri) {
        const variantUrl = new URL(uri, src.url).toString();
        const variant = await fetchPlaylist(variantUrl, src.headers ?? {});
        if (variant.ok && variant.text.trimStart().startsWith('#EXTM3U')) variantOk++;
      }
    } catch (e: any) {
      console.log(`    probe failed for ${src.quality}: ${e?.message ?? e}`);
    }
  }
  check('live master playlists are HLS', masterOk === toProbe.length, `${masterOk}/${toProbe.length}`);
  check('live variant playlists are HLS', variantOk === toProbe.length, `${variantOk}/${toProbe.length}`);

  // First segment of the first sub source (small range request).
  try {
    const master = await fetchPlaylist(firstSub.url, firstSub.headers ?? {});
    const variantUrl = new URL(firstPlaylistUri(master.text)!, firstSub.url).toString();
    const variant = await fetchPlaylist(variantUrl, firstSub.headers ?? {});
    const segUri = firstPlaylistUri(variant.text);
    if (segUri) {
      const segUrl = new URL(segUri, variantUrl).toString();
      const seg = await fetch(segUrl, {
        headers: { ...(firstSub.headers ?? {}), Range: 'bytes=0-2047' },
        signal: AbortSignal.timeout(20000),
      });
      const bytes = new Uint8Array(await seg.arrayBuffer());
      check('live first segment fetches', seg.ok && bytes.length > 0, `status=${seg.status} len=${bytes.length} head=${Array.from(bytes.slice(0, 4)).map((b) => b.toString(16)).join(' ')}`);
    } else {
      check('live first segment fetches', false, 'no segment URI in variant');
    }
  } catch (e: any) {
    check('live first segment fetches', false, e?.message ?? String(e));
  }

  // English VTT from the first source.
  const english = firstSub.subtitles?.find((s) => /^english$/i.test(s.label) || s.lang === 'en');
  if (english) {
    try {
      const res = await fetch(english.url, { headers: english.headers, signal: AbortSignal.timeout(20000) });
      const text = await res.text();
      check('live subtitle fetches as WEBVTT', res.ok && text.trimStart().startsWith('WEBVTT'), text.slice(0, 100));
    } catch (e: any) {
      check('live subtitle fetches as WEBVTT', false, e?.message ?? String(e));
    }
  } else {
    check('live subtitle fetches as WEBVTT', false, 'no English subtitle track');
  }
}

void (async () => {
  await offlineTests();
  if (process.argv.includes('--live')) await liveTests();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
