// Offline checks for Gotaku crypto + local relay. Run with `--live` to also
// exercise the real extension end-to-end (API -> embed handshake -> local
// relay -> decrypted segment/subtitle) through a Node HTTP adapter.

declare const Buffer: any;
declare const require: any;
const crypto = require('node:crypto');
const http = require('node:http');
const zlib = require('node:zlib');
import {
  b64UrlDecode,
  b64UrlEncode,
  bytesEqual,
  decryptCaptionSealed,
  decryptManifestResponse,
  decryptObfuscatedBytes,
  decryptPlaylistText,
  extractApiCredentials,
  formatSubtitleText,
  GOTAKU_MANIFEST_SEED,
  hkdfSha256,
  manifestHandshake,
  unsealApiBody,
  utf8Bytes,
  utf8Decode,
} from '../lib/crypto/gotaku';
import { GotakuProxy, type GotakuFetchResult } from '../lib/extensions/gotaku/proxy';
import { createGotakuExtension } from '../lib/extensions/gotaku';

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

function nodeGcmEncrypt(key: Uint8Array, iv: Uint8Array, plain: Uint8Array): Uint8Array {
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv));
  return new Uint8Array(Buffer.concat([c.update(Buffer.from(plain)), c.final(), c.getAuthTag()]));
}
function nodeGcmDecrypt(key: Uint8Array, iv: Uint8Array, blob: Uint8Array): Uint8Array {
  const b = Buffer.from(blob);
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key), Buffer.from(iv));
  d.setAuthTag(b.subarray(b.length - 16));
  return new Uint8Array(Buffer.concat([d.update(b.subarray(0, b.length - 16)), d.final()]));
}
function nodeHkdf(ikm: Uint8Array, salt: Uint8Array, info: string): Uint8Array {
  return new Uint8Array(
    crypto.hkdfSync('sha256', Buffer.from(ikm), Buffer.from(salt), Buffer.from(info), 32)
  );
}
function sealPlaylist(text: string, url: string, keySeed: Uint8Array): Uint8Array {
  const token = new URL(url).searchParams.get('token') || new URL(url).pathname.split('/').filter(Boolean)[3] || '';
  const key = nodeHkdf(keySeed, Buffer.from(token), 'pl|v1');
  const iv = crypto.randomBytes(12);
  return new Uint8Array(
    Buffer.concat([iv, nodeGcmEncrypt(key, iv, new Uint8Array(Buffer.from(text, 'utf8')))])
  );
}
function obfuscateMedia(media: Uint8Array, url: string, keySeed: Uint8Array, n = 8192): Uint8Array {
  const segs = new URL(url).pathname.split('/').filter(Boolean);
  const id = segs.slice(2).join('/').replace(/\.[^./]+$/, '');
  const digest = crypto.createHash('sha256').update(id).digest().subarray(0, 8);
  const counter = Buffer.concat([digest, Buffer.alloc(8)]);
  const ks = crypto.createCipheriv('aes-256-ctr', Buffer.from(keySeed), counter).update(Buffer.alloc(Math.min(n, media.length)));
  const out = Buffer.from(media);
  const len = Math.min(n, media.length);
  for (let i = 0; i < len; i++) out[i] ^= ks[i];
  return new Uint8Array(out);
}
function fakeMedia(size = 9000): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 31 + 7) & 0xff;
  b[0] = 0x47;
  if (size > 188) b[188] = 0x47;
  return b;
}

async function offlineTests() {
  section('crypto primitives');
  {
    const ikm = utf8Bytes('ikm');
    const salt = utf8Bytes('salt');
    check('HKDF matches node:crypto', bytesEqual(hkdfSha256(ikm, salt, 'info', 32), nodeHkdf(ikm, salt, 'info')));
    const key = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const plain = utf8Bytes('hello gotaku');
    const nodeCt = nodeGcmEncrypt(new Uint8Array(key), new Uint8Array(iv), plain);
    check('AES-GCM decrypt matches node:crypto', bytesEqual(nodeGcmDecrypt(new Uint8Array(key), new Uint8Array(iv), nodeCt), plain));
  }
  {
    const seed = crypto.randomBytes(32);
    const version = 11;
    const key = nodeHkdf(new Uint8Array(seed), new Uint8Array(0), 'api-seal|v1');
    const iv = crypto.randomBytes(12);
    const json = { data: { hello: 'world' } };
    const ct = nodeGcmEncrypt(key, new Uint8Array(iv), new Uint8Array(zlib.deflateSync(Buffer.from(JSON.stringify(json)))));
    const body = new Uint8Array(Buffer.concat([Buffer.from([version]), iv, Buffer.from(ct)]));
    const out = unsealApiBody(body, { version: '11', seed: new Uint8Array(seed) });
    check('sealed API envelope decrypts', out?.data?.hello === 'world');
  }
  {
    const a = Array.from({ length: 32 }, (_, i) => (i + 1) & 0xff);
    const b = Array.from({ length: 32 }, (_, i) => 0xff - i);
    const js = `var x=1;var ie=[11,[${a.join(',')}],[${b.join(',')}]],ae=ie[0],oe=\`api-seal|v1\`;`;
    const c = extractApiCredentials(js);
    const expected = Uint8Array.from(a.map((v, i) => v ^ b[i]));
    check('bundle credentials extract (version + XOR seed)', c?.version === '11' && !!c && bytesEqual(c.seed, expected));
  }
  {
    const stamp = `123.${b64UrlEncode(crypto.randomBytes(8))}`;
    const hs = manifestHandshake(stamp);
    const reqBlob = b64UrlDecode(hs.requestPath);
    const reqPlain = nodeGcmDecrypt(GOTAKU_MANIFEST_SEED, reqBlob.subarray(0, 12), reqBlob.subarray(12));
    const reqJson = JSON.parse(Buffer.from(reqPlain).toString('utf8'));
    check(
      'manifest request path encrypts {nonce,stamp}',
      reqJson.stamp === stamp && reqJson.nonce === b64UrlEncode(hs.nonce)
    );
    const manifest = { source: 'https://cdn.test/p/1/token/v', keySeed: 'abc' };
    const iv = crypto.randomBytes(12);
    const key = nodeHkdf(GOTAKU_MANIFEST_SEED, hs.nonce, 'manifest-resp|v1');
    const sealed = b64UrlEncode(Buffer.concat([iv, nodeGcmEncrypt(key, new Uint8Array(iv), new Uint8Array(Buffer.from(JSON.stringify(manifest))))]));
    const out = decryptManifestResponse(sealed, hs.nonce);
    check('manifest response decrypts', out?.source === manifest.source);
  }
  {
    const keySeed = crypto.randomBytes(32);
    const keySeedB64 = b64UrlEncode(keySeed);
    const url = 'https://cdn.test/p/1/1700000000/tok/abc/master';
    const text = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://cdn.test/p/1/1700000000/tok/abc/0';
    const body = sealPlaylist(text, url, keySeed);
    check('playlist decrypts (AES-GCM, token from path)', decryptPlaylistText(body, url, keySeedB64) === text);
    check('plaintext playlist passes through', decryptPlaylistText(new Uint8Array(Buffer.from(text)), url, keySeedB64) === text);
    const media = fakeMedia(10000);
    const segUrl = 'https://cdn.test/s/1/SEG123.jpeg';
    const obf = obfuscateMedia(media, segUrl, keySeed, 8192);
    const dec = decryptObfuscatedBytes(obf, segUrl, keySeedB64, 8192, 0).data;
    check('obfuscated segment prefix decrypts (TS sync restored)', bytesEqual(dec, media) && dec[0] === 0x47);
    const plain = decryptObfuscatedBytes(media, segUrl, keySeedB64, 8192, 0).data;
    check('plaintext segment passes through untouched', bytesEqual(plain, media));
  }
  {
    const nonce = crypto.randomBytes(16);
    const vtt = '00:00:01.000 --> 00:00:02.000\nHello Gotaku';
    const key = nodeHkdf(GOTAKU_MANIFEST_SEED, nonce, 'captions-resp|v1');
    const iv = crypto.randomBytes(12);
    const ct = nodeGcmEncrypt(key, new Uint8Array(iv), new Uint8Array(zlib.deflateSync(Buffer.from(JSON.stringify({ vtt })))));
    const sealed = b64UrlEncode(Buffer.concat([iv, ct]));
    const out = decryptCaptionSealed(sealed, new Uint8Array(nonce));
    check('sealed caption decrypts to WEBVTT', !!out && out.startsWith('WEBVTT') && out.includes('Hello Gotaku'));
    check('SRT timestamps converted to VTT', formatSubtitleText('1\n00:00:01,000 --> 00:00:02,000\nHi').includes('00:00:01.000 --> 00:00:02.000'));
  }

  section('local relay (fake upstream, offline)');
  {
    const keySeed = crypto.randomBytes(32);
    const keySeedB64 = b64UrlEncode(keySeed);
    const seg0 = 'https://cdn.alpha.test/s/1/segzero1.ts';
    const seg1 = 'https://cdn.alpha.test/s/1/segone002.ts';
    const var0 = 'https://cdn.alpha.test/p/1/1700000000/tok/abc/v0';
    const masterUrl = 'https://cdn.alpha.test/p/1/1700000000/tok/abc/master';
    const media0 = fakeMedia(9000);
    const media1 = fakeMedia(7000);
    const obf0 = obfuscateMedia(media0, seg0, keySeed, 8192);
    const obf1 = obfuscateMedia(media1, seg1, keySeed, 8192);
    const masterText = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360\n${var0}`;
    const variantText = `#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5.0,\n${seg0}\n#EXTINF:5.0,\n${seg1}\n#EXT-X-ENDLIST`;
    const srcCapUrl = 'https://cdn.alpha.test/s/1/capsrc01.ttf';
    // Plain VTT larger than 8192 bytes so the obfuscated prefix decrypts cleanly.
    const srcVtt =
      'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nSrc caption\n\n' +
      Array.from({ length: 320 }, (_, i) => `00:01:${String(i % 60).padStart(2, '0')}.000 --> 00:01:${String((i % 60) + 1).padStart(2, '0')}.000\nLine ${i}`).join('\n\n');
    const srcBytes = utf8Bytes(srcVtt);
    const capObf = obfuscateMedia(srcBytes, srcCapUrl, keySeed, 8192);
    const sealedNonce = crypto.randomBytes(16);
    const sealedUrl = 'https://play.test/embed/1/captions/path/en';
    const sealedKey = nodeHkdf(GOTAKU_MANIFEST_SEED, sealedNonce, 'captions-resp|v1');
    const sealedIv = crypto.randomBytes(12);
    const sealedBody = b64UrlEncode(
      Buffer.concat([
        sealedIv,
        nodeGcmEncrypt(sealedKey, new Uint8Array(sealedIv), new Uint8Array(zlib.deflateSync(Buffer.from(JSON.stringify({ vtt: 'WEBVTT\n\n00:00:03.000 --> 00:00:04.000\nSealed caption' }))))),
      ])
    );
    let seg0Calls = 0;
    let refreshed = 0;
    const responses: Record<string, GotakuFetchResult | (() => GotakuFetchResult)> = {
      [masterUrl]: () => ({ ok: true, status: 200, bytes: sealPlaylist(masterText, masterUrl, keySeed) }),
      [var0]: () => ({ ok: true, status: 200, bytes: sealPlaylist(variantText, var0, keySeed) }),
      [seg0]: () => {
        seg0Calls++;
        return seg0Calls === 1
          ? { ok: false, status: 403, bytes: new Uint8Array(0) }
          : { ok: true, status: 200, bytes: obf0 };
      },
      [seg1]: () => ({ ok: true, status: 200, bytes: obf1 }),
      [srcCapUrl]: () => ({ ok: true, status: 200, bytes: capObf }),
      [sealedUrl]: () => ({ ok: true, status: 200, bytes: utf8Bytes(sealedBody) }),
    };
    const proxy = new GotakuProxy({
      fetchImpl: async (url) => {
        const item = responses[url];
        if (!item) return { ok: false, status: 404, bytes: new Uint8Array(0) };
        return typeof item === 'function' ? item() : item;
      },
    });
    const streamId = await proxy.addStream({
      manifest: {
        source: masterUrl,
        keySeed: keySeedB64,
        obf: { segmentBytes: 8192 },
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
      },
      captions: [
        { label: 'Src', lang: 'en', kind: 'src', url: srcCapUrl, keySeed: keySeedB64, segmentBytes: 8192 },
        { label: 'Sealed', lang: 'en', kind: 'sealed', url: sealedUrl, nonce: new Uint8Array(sealedNonce) },
      ],
      refresh: async () => {
        refreshed++;
        return {
          manifest: {
            source: masterUrl,
            keySeed: keySeedB64,
            obf: { segmentBytes: 8192 },
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
          },
          captions: [
            { label: 'Src', lang: 'en', kind: 'src', url: srcCapUrl, keySeed: keySeedB64, segmentBytes: 8192 },
            { label: 'Sealed', lang: 'en', kind: 'sealed', url: sealedUrl, nonce: new Uint8Array(sealedNonce) },
          ],
        };
      },
    });
    const master = await proxy.handle('GET', `/s/${streamId}/master.m3u8`);
    const masterOut = utf8Decode(master.body);
    check('relay rewrites master to local variant path', master.status === 200 && masterOut.includes(`/s/${streamId}/v/0`) && !masterOut.includes('cdn.alpha.test'));
    const variant = await proxy.handle('GET', `/s/${streamId}/v/0`);
    const variantOut = utf8Decode(variant.body);
    check('relay rewrites variant to local segment paths', variant.status === 200 && variantOut.includes(`/s/${streamId}/g/0/0`) && variantOut.includes(`/s/${streamId}/g/0/1`));
    const firstSeg = await proxy.handle('GET', `/s/${streamId}/g/0/0`);
    check('403 triggers refresh + retry and segment decrypts', firstSeg.status === 200 && bytesEqual(firstSeg.body, media0) && refreshed === 1, `status=${firstSeg.status} refreshed=${refreshed}`);
    const secondSeg = await proxy.handle('GET', `/s/${streamId}/g/0/1`);
    check('second segment decrypts', secondSeg.status === 200 && bytesEqual(secondSeg.body, media1));
    const ranged = await proxy.handle('GET', `/s/${streamId}/g/0/1`, { Range: 'bytes=100-199' });
    check('range request returns 206 slice of decrypted segment', ranged.status === 206 && ranged.body.length === 100 && bytesEqual(ranged.body, media1.slice(100, 200)) && ranged.headers['Content-Range'] === `bytes 100-199/${media1.length}`);
    const sub0 = await proxy.handle('GET', `/s/${streamId}/subs/0.vtt`);
    check('caption src decrypts to VTT', sub0.status === 200 && utf8Decode(sub0.body).startsWith('WEBVTT') && utf8Decode(sub0.body).includes('Src caption'), utf8Decode(sub0.body).slice(0, 120));
    const sub1 = await proxy.handle('GET', `/s/${streamId}/subs/1.vtt`);
    check('sealed caption decrypts to VTT', sub1.status === 200 && utf8Decode(sub1.body).includes('Sealed caption'), utf8Decode(sub1.body).slice(0, 120));
    const missing = await proxy.handle('GET', `/s/nope/master.m3u8`);
    check('unknown stream answers 404', missing.status === 404);
  }
}

async function liveTests() {
  section('live Gotaku end-to-end (--live)');
  const proxy = new GotakuProxy();
  const server = http.createServer(async (req: any, res: any) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers[k.toLowerCase()] = v;
      else if (Array.isArray(v)) headers[k.toLowerCase()] = v.join(', ');
    }
    const out = await proxy.handle(req.method || 'GET', req.url || '/', headers);
    res.writeHead(out.status, out.headers);
    if ((req.method || 'GET').toUpperCase() === 'HEAD') res.end();
    else res.end(Buffer.from(out.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const origin = `http://127.0.0.1:${port}`;
  const addStream = async (input: any) => {
    const streamId = await proxy.addStream(input);
    return { streamId, masterUrl: `${origin}/s/${streamId}/master.m3u8`, origin };
  };
  try {
    const ext = createGotakuExtension({ addStream });
    const anilistId = 21; // One Piece (has 1180 episodes, soft/hard sub + dub)
    const idMal = 21;
    const hint = { titles: ['One Piece'] };
    const m = await ext.match(anilistId, idMal, hint);
    check('live match(One Piece)', m.available === true, JSON.stringify(m));
    const eps = await ext.episodes(anilistId, idMal, hint);
    check('live episodes (>= 1000)', eps.length >= 1000, `got ${eps.length}`);
    const sources = await ext.resolve(anilistId, 1, idMal, hint);
    check('live resolve returns sources', sources.length > 0, `got ${sources.length}`);
    check('live resolve returns sub tracks only (no dub)', sources.every((s) => s.quality !== 'Dub'), sources.map((s) => s.quality).join(', '));
    console.log(`    sources: ${sources.map((s) => `${s.quality} (subs ${s.subtitles?.length ?? 0}, intro ${s.intro ? 'yes' : 'no'})`).join(', ')}`);
    const src = sources[0];
    const masterRes = await fetch(src.url);
    const masterText = await masterRes.text();
    const variantPath = masterText.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    check('live local master serves #EXTM3U', masterRes.ok && masterText.startsWith('#EXTM3U'), masterText.slice(0, 80));
    check('live master variant is local', !!variantPath && variantPath.startsWith('/s/'), String(variantPath));
    const variantUrl = new URL(variantPath!, src.url).toString();
    const variantText = await (await fetch(variantUrl)).text();
    const segPath = variantText.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    check('live variant playlist has local segments', variantText.startsWith('#EXTM3U') && !!segPath && segPath.startsWith('/s/'), variantText.slice(0, 120));
    const segUrl = new URL(segPath!, variantUrl).toString();
    const segRes = await fetch(segUrl);
    const segBytes = new Uint8Array(await segRes.arrayBuffer());
    check('live decrypted segment is MPEG-TS', segRes.ok && segBytes.length > 1000 && segBytes[0] === 0x47, `status=${segRes.status} len=${segBytes.length} head=${Array.from(segBytes.slice(0, 4)).map((b) => b.toString(16)).join(' ')}`);
    if (src.subtitles?.length) {
      const subUrl = src.subtitles[0].url;
      const subRes = await fetch(subUrl);
      const subText = await subRes.text();
      check('live subtitle serves WEBVTT', subRes.ok && subText.trimStart().startsWith('WEBVTT'), subText.slice(0, 100));
    } else {
      check('live subtitle present', false, 'first source had no subtitles');
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

void (async () => {
  await offlineTests();
  if (process.argv.includes('--live')) await liveTests();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
