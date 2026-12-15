// Gotaku crypto — pure JS, runs under Hermes and Node.
//
// Four contexts (reverse-engineered live + Kotlin reference):
//  1. API ?k=N responses: AES-GCM under HKDF-SHA256(seed, "", "api-seal|v1"),
//     wire = [versionByte][12B IV][ct||tag], plaintext = zlib(JSON).
//  2. Manifest request: AES-GCM under raw MANIFEST_SEED of compact
//     JSON {nonce, stamp}; base64url(IV||ct) goes into the URL path.
//  3. Manifest/caption response: AES-GCM under
//     HKDF-SHA256(MANIFEST_SEED, nonce, "manifest-resp|v1" / "captions-resp|v1").
//  4. Playlists: AES-GCM under HKDF-SHA256(keySeed, token, "pl|v1").
//     Segments/caption files: AES-CTR keystream over the first `segmentBytes`
//     bytes only; counter = sha256(urlId)[0..8] || 8 zero bytes.
//
// Everything here is synchronous on purpose (no WebCrypto): Hermes has no
// crypto.subtle and no zlib, and the check scripts import this module on Node.

import { gcm, ctr } from '@noble/ciphers/aes.js';
import { gunzipSync, unzlibSync } from 'fflate';
import { hmacSha256, sha256Bytes, utf8Bytes } from './sha256';

export { utf8Bytes } from './sha256';

export const GOTAKU_MANIFEST_SEED = hexToBytes(
  '458e5403c40a73332706df406193dd6b040a2ea97a6bb59b52b294a61006e6ef'
);

const MANIFEST_INFO = 'manifest-resp|v1';
const CAPTIONS_INFO = 'captions-resp|v1';
const API_SEAL_INFO = 'api-seal|v1';
const PLAYLIST_INFO = 'pl|v1';

export function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0) {
      out += String.fromCharCode(
        ((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)
      );
      i += 3;
    } else {
      const cp =
        ((b0 & 0x07) << 18) |
        ((bytes[i + 1] & 0x3f) << 12) |
        ((bytes[i + 2] & 0x3f) << 6) |
        (bytes[i + 3] & 0x3f);
      const v = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
      i += 4;
    }
  }
  return out;
}

export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const B64U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function b64UrlEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64U[b0 >> 2];
    out += B64U[((b0 & 3) << 4) | (b1 >> 4)];
    if (i + 1 < bytes.length) out += B64U[((b1 & 15) << 2) | (b2 >> 6)];
    if (i + 2 < bytes.length) out += B64U[b2 & 63];
  }
  return out;
}

/** Lenient base64url/base64 decode (padding optional, either alphabet). */
export function b64UrlDecode(text: string): Uint8Array {
  const cleaned = String(text || '')
    .trim()
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .replace(/=+$/g, '');
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const v = B64U.indexOf(cleaned[i]) >= 0 ? B64U.indexOf(cleaned[i]) : B64_INDEX(cleaned[i]);
    if (v < 0) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

function B64_INDEX(ch: string): number {
  // Standard alphabet positions for the two chars base64url remaps.
  if (ch === '+') return 62;
  if (ch === '/') return 63;
  const std = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return std.indexOf(ch);
}

/** Cryptographically strong bytes when available; Math.random fallback (Hermes). */
export function gotakuRandomBytes(n: number): Uint8Array {
  const g = globalThis as any;
  try {
    const c = g.crypto;
    if (c && typeof c.getRandomValues === 'function') {
      const out = new Uint8Array(n);
      c.getRandomValues(out);
      return out;
    }
  } catch {
    /* fall through */
  }
  const out = new Uint8Array(n);
  try {
    const ec = require('expo-crypto');
    if (ec && typeof ec.getRandomBytes === 'function') {
      const bytes: Uint8Array = ec.getRandomBytes(n);
      if (bytes && bytes.length === n) return bytes;
    }
  } catch {
    /* not on Node / not linked */
  }
  for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
  return out;
}

export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string,
  length = 32
): Uint8Array {
  const prk = hmacSha256(salt.length ? salt : new Uint8Array(32), ikm);
  const infoBytes = utf8Bytes(info);
  const out = new Uint8Array(length);
  let t: Uint8Array = new Uint8Array(0);
  let offset = 0;
  let block = 1;
  while (offset < length) {
    const msg = new Uint8Array(t.length + infoBytes.length + 1);
    msg.set(t, 0);
    msg.set(infoBytes, t.length);
    msg[t.length + infoBytes.length] = block;
    t = hmacSha256(prk, msg);
    const take = Math.min(t.length, length - offset);
    out.set(t.subarray(0, take), offset);
    offset += take;
    block++;
  }
  return out;
}

export function aesGcmEncrypt(key: Uint8Array, iv: Uint8Array, plain: Uint8Array): Uint8Array {
  return gcm(key, iv).encrypt(plain);
}

export function aesGcmDecrypt(
  key: Uint8Array,
  iv: Uint8Array,
  ciphertextWithTag: Uint8Array
): Uint8Array {
  return gcm(key, iv).decrypt(ciphertextWithTag);
}

/** zlib or gzip inflate when wrapped; returns raw bytes for plaintext payloads. */
export function inflateIfNeeded(bytes: Uint8Array): Uint8Array {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      return gunzipSync(bytes);
    } catch {
      /* fall through */
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0x78) {
    try {
      return unzlibSync(bytes);
    } catch {
      /* fall through */
    }
  }
  return bytes;
}

export interface GotakuCredentials {
  version: string;
  seed: Uint8Array;
}

/** Extract [version, seed] from the site's main JS bundle. Seed is ie1 XOR ie2. */
export function extractApiCredentials(mainJs: string): GotakuCredentials | null {
  // Minified shape: var ie=[11,[87,...],[162,...]],ae=ie[0],oe=`api-seal|v1`
  const m =
    /\[\s*(\d+)\s*,\s*\[\s*((?:\d+\s*,\s*){31}\d+)\s*\]\s*,\s*\[\s*((?:\d+\s*,\s*){31}\d+)\s*\]\s*\]/.exec(
      mainJs
    );
  if (!m) return null;
  const version = m[1];
  const a = m[2].split(',').map((v) => parseInt(v, 10));
  const b = m[3].split(',').map((v) => parseInt(v, 10));
  if (a.length !== 32 || b.length !== 32) return null;
  const seed = new Uint8Array(32);
  for (let i = 0; i < 32; i++) seed[i] = (b[i] ^ a[i]) & 0xff;
  return { version, seed };
}

export function deriveApiKey(seed: Uint8Array, info = API_SEAL_INFO): Uint8Array {
  return hkdfSha256(seed, new Uint8Array(0), info, 32);
}

/** Decrypts a sealed ?k=N API body into its parsed JSON value. */
export function unsealApiBody<T = any>(
  body: Uint8Array,
  creds: GotakuCredentials,
  info = API_SEAL_INFO
): T {
  let blob = body;
  const versionByte = Number(creds.version) & 0xff;
  if (!blob.length || blob[0] !== versionByte) {
    // Defensive base64-text variant (proxy re-encoded body).
    try {
      blob = b64UrlDecode(utf8Decode(body));
    } catch {
      /* keep raw */
    }
  }
  if (blob.length <= 29 || blob[0] !== versionByte) {
    throw new Error('gotaku: bad sealed envelope');
  }
  const key = deriveApiKey(creds.seed, info);
  const iv = blob.subarray(1, 13);
  const ct = blob.subarray(13);
  const plain = aesGcmDecrypt(key, iv, ct);
  const inflated = inflateIfNeeded(plain);
  return JSON.parse(utf8Decode(inflated));
}

// ---- URL helpers (no `new URL`: Hermes' URL is partial) ----

export interface ParsedUrl {
  scheme: string;
  origin: string;
  host: string;
  path: string;
  query: string;
}

export function parseUrl(raw: string): ParsedUrl {
  const s = String(raw || '').trim();
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]+)([^?#]*)(?:\?([^#]*))?/.exec(s);
  if (!m) {
    const q = s.indexOf('?');
    const path = q >= 0 ? s.slice(0, q) : s;
    return { scheme: '', origin: '', host: '', path: path || '/', query: q >= 0 ? s.slice(q + 1) : '' };
  }
  const scheme = m[1].toLowerCase();
  const hostPort = m[2];
  const host = hostPort.replace(/:\d+$/, '');
  return {
    scheme,
    host,
    origin: `${scheme}://${hostPort}`,
    path: m[3] || '/',
    query: m[4] || '',
  };
}

export function queryParam(url: string, name: string): string | null {
  const { query } = parseUrl(url);
  if (!query) return null;
  for (const part of query.split('&')) {
    const eq = part.indexOf('=');
    const k = eq >= 0 ? part.slice(0, eq) : part;
    if (decodeURIComponent(k) === name) {
      return eq >= 0 ? decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' ')) : '';
    }
  }
  return null;
}

export function resolveUrl(base: string, rel: string): string {
  const r = String(rel || '').trim();
  if (/^https?:\/\//i.test(r)) return r;
  if (r.startsWith('//')) return `${parseUrl(base).scheme}:${r}`;
  const b = parseUrl(base);
  if (r.startsWith('/')) return `${b.origin}${r}`;
  if (r.startsWith('?')) return `${b.origin}${b.path}${r}`;
  const baseDir = b.path.slice(0, b.path.lastIndexOf('/') + 1) || '/';
  return `${b.origin}${baseDir}${r}`;
}

export function pathSegments(url: string): string[] {
  return parseUrl(url)
    .path.split('/')
    .filter(Boolean);
}

export function replaceHost(url: string, newOrigin: string): string {
  const u = parseUrl(url);
  const origin = newOrigin.replace(/\/+$/, '');
  return `${origin}${u.path}${u.query ? `?${u.query}` : ''}`;
}

// ---- Manifest handshake ----

export interface ManifestHandshake {
  nonce: Uint8Array;
  requestPath: string;
}

export function manifestHandshake(stamp: string): ManifestHandshake {
  const nonce = gotakuRandomBytes(16);
  return { nonce, requestPath: encryptManifestRequest(stamp, nonce) };
}

export function encryptManifestRequest(stamp: string, nonce: Uint8Array): string {
  // Key order and compact form match the site's JSON.stringify.
  const payload = `{"nonce":${JSON.stringify(b64UrlEncode(nonce))},"stamp":${JSON.stringify(
    stamp
  )}}`;
  const iv = gotakuRandomBytes(12);
  const ct = aesGcmEncrypt(GOTAKU_MANIFEST_SEED, iv, utf8Bytes(payload));
  return b64UrlEncode(concatBytes(iv, ct));
}

export function decryptManifestResponse(bodyText: string, nonce: Uint8Array): any {
  const blob = b64UrlDecode(bodyText);
  if (blob.length < 28) throw new Error('gotaku: short manifest response');
  const iv = blob.subarray(0, 12);
  const ct = blob.subarray(12);
  const key = hkdfSha256(GOTAKU_MANIFEST_SEED, nonce, MANIFEST_INFO, 32);
  const plain = aesGcmDecrypt(key, iv, ct);
  return JSON.parse(utf8Decode(plain));
}

// ---- Playlists ----

export function parseKeySeed(keySeedB64: string | null | undefined): Uint8Array | null {
  const s = String(keySeedB64 || '').trim();
  if (!s) return null;
  try {
    const bytes = b64UrlDecode(s);
    return bytes.length ? bytes : null;
  } catch {
    return null;
  }
}

export function decryptPlaylistText(
  body: Uint8Array,
  url: string,
  keySeedB64?: string | null
): string {
  const keySeed = parseKeySeed(keySeedB64);
  if (!keySeed) return utf8Decode(body);
  const token = queryParam(url, 'token') || pathSegments(url)[3] || '';
  const key = hkdfSha256(keySeed, utf8Bytes(token), PLAYLIST_INFO, 32);
  try {
    if (body.length < 28) throw new Error('short');
    return utf8Decode(aesGcmDecrypt(key, body.subarray(0, 12), body.subarray(12)));
  } catch (e) {
    const asText = utf8Decode(body).replace(/^\uFEFF/, '');
    if (asText.trimStart().startsWith('#EXTM3U')) return asText;
    throw e;
  }
}

export function isPlaylist(text: string): boolean {
  return text.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U');
}

// ---- Segments / captions ----

/** Candidate URL ids used by the site's keystream counter, in try order. */
export function segmentUrlIds(url: string): string[] {
  const segs = pathSegments(url);
  const stripExt = (s: string) => s.replace(/\.[^./]+$/, '');
  const drop2 = stripExt(segs.slice(2).join('/'));
  const full = stripExt(segs.join('/'));
  return drop2 && full && drop2 !== full ? [drop2, full] : [drop2 || full];
}

export function segmentCounterForUrl(url: string, fullPath = false): Uint8Array {
  const segs = pathSegments(url);
  const stripExt = (s: string) => s.replace(/\.[^./]+$/, '');
  const urlId = fullPath ? stripExt(segs.join('/')) : stripExt(segs.slice(2).join('/'));
  const digest = sha256Bytes(utf8Bytes(urlId));
  const ctrBlock = new Uint8Array(16);
  ctrBlock.set(digest.subarray(0, 8), 0);
  return ctrBlock;
}

function addCounterBlocks(counter: Uint8Array, blocks: number): Uint8Array {
  const out = counter.slice();
  if (!blocks) return out;
  let carry = blocks;
  for (let i = 15; i >= 8 && carry > 0; i--) {
    const sum = out[i] + (carry & 0xff);
    out[i] = sum & 0xff;
    carry = Math.floor(carry / 256) + (sum > 0xff ? 1 : 0);
  }
  return out;
}

/**
 * XOR the obfuscated prefix with the AES-CTR keystream. `rangeStart` is the
 * byte offset of `data` inside the full segment/file (0 for a full fetch).
 */
export function decryptSegmentPrefix(
  data: Uint8Array,
  key: Uint8Array,
  counter: Uint8Array,
  segmentBytes: number,
  rangeStart = 0
): Uint8Array {
  if (!segmentBytes || rangeStart >= segmentBytes || !data.length) return data;
  const encryptedLen = Math.min(data.length, segmentBytes - rangeStart);
  const blockOffset = Math.floor(rangeStart / 16);
  const skip = rangeStart % 16;
  const counterAtStart = addCounterBlocks(counter, blockOffset);
  const keystreamFull = ctr(key, counterAtStart).encrypt(new Uint8Array(skip + encryptedLen));
  const out = data.slice();
  for (let i = 0; i < encryptedLen; i++) out[i] ^= keystreamFull[skip + i];
  return out;
}

/**
 * Decrypt a segment/body, trying the URL-id candidates when the first byte is
 * not a TS sync byte (the site's `drop(2)` boundary has been ambiguous across
 * builds). Returns `fullPath` choice used.
 */
export function decryptObfuscatedBytes(
  data: Uint8Array,
  url: string,
  keySeedB64: string | null | undefined,
  segmentBytes: number,
  rangeStart = 0
): { data: Uint8Array; fullPath: boolean } {
  const key = parseKeySeed(keySeedB64);
  if (!key || !segmentBytes || rangeStart >= segmentBytes) {
    return { data, fullPath: false };
  }
  // Plaintext segments pass through untouched (TS sync byte at offset 0).
  if (rangeStart === 0 && data.length && data[0] === 0x47) {
    return { data, fullPath: false };
  }
  const ids = segmentUrlIds(url);
  let first: Uint8Array | null = null;
  for (let i = 0; i < ids.length; i++) {
    const fullPath = i > 0;
    const keySeed = key;
    const digest = sha256Bytes(utf8Bytes(ids[i]));
    const counter = new Uint8Array(16);
    counter.set(digest.subarray(0, 8), 0);
    const out = decryptSegmentPrefix(data, keySeed, counter, segmentBytes, rangeStart);
    if (!first) first = out;
    if (looksLikeMedia(out, rangeStart)) return { data: out, fullPath };
  }
  return { data: first ?? data, fullPath: false };
}

export function looksLikeMedia(bytes: Uint8Array, rangeStart = 0): boolean {
  if (!bytes.length) return false;
  // TS sync byte at the start of a full segment or at packet boundaries.
  if (rangeStart === 0) {
    if (bytes[0] === 0x47) return true;
    if (bytes.length > 189 && bytes[188] === 0x47 && bytes[0] === 0x47) return true;
    return false;
  }
  return false;
}

export function isRealSubtitleText(text: string): boolean {
  if (text.length < 6) return false;
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (/^WEBVTT/i.test(trimmed)) return true;
  if (/^\[Script Info\]/i.test(trimmed)) return true;
  if (/^\{\\rtf/i.test(trimmed)) return true;
  const sample = trimmed.slice(0, 300);
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) return false;
  }
  return sample.includes(' --> ') || (sample.includes(':') && sample.includes(','));
}

export function formatSubtitleText(raw: string): string {
  const trimmed = String(raw || '')
    .replace(/^\uFEFF/, '')
    .trim();
  if (/^WEBVTT/i.test(trimmed) || /^\[Script Info\]/i.test(trimmed) || /^\{\\rtf/i.test(trimmed)) {
    return trimmed;
  }
  const body = trimmed
    .split('\n')
    .map((line) => (line.includes('-->') ? line.replace(/,/g, '.') : line))
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

/** Decrypt a manifest caption entry that has its own `src` URL. */
export function decryptCaptionSrc(
  body: Uint8Array,
  url: string,
  keySeedB64: string | null | undefined,
  segmentBytes: number
): string | null {
  let processed = body;
  if (parseKeySeed(keySeedB64) && segmentBytes > 0) {
    processed = decryptObfuscatedBytes(body, url, keySeedB64, segmentBytes, 0).data;
  }
  const inflated = inflateIfNeeded(processed);
  const text = utf8Decode(inflated).replace(/^\uFEFF/, '').trim();
  if (isRealSubtitleText(text)) return formatSubtitleText(text);
  // Some caption payloads are JSON.
  try {
    const obj = JSON.parse(text);
    const vtt = obj?.vtt ?? obj?.subtitle ?? obj?.content;
    if (typeof vtt === 'string' && vtt.trim()) return formatSubtitleText(vtt);
  } catch {
    /* not JSON */
  }
  return null;
}

/** Decrypt a nonce-sealed generated caption response. */
export function decryptCaptionSealed(bodyText: string, nonce: Uint8Array): string | null {
  let blob: Uint8Array;
  try {
    blob = b64UrlDecode(bodyText);
  } catch {
    return null;
  }
  if (blob.length < 28) return null;
  for (const info of [CAPTIONS_INFO, MANIFEST_INFO]) {
    try {
      const key = hkdfSha256(GOTAKU_MANIFEST_SEED, nonce, info, 32);
      const plain = aesGcmDecrypt(key, blob.subarray(0, 12), blob.subarray(12));
      let text = utf8Decode(inflateIfNeeded(plain)).replace(/^\uFEFF/, '').trim();
      try {
        const obj = JSON.parse(text);
        if (obj && typeof obj.vtt === 'string') text = obj.vtt;
      } catch {
        /* raw subtitle text */
      }
      if (text) return formatSubtitleText(text);
    } catch {
      /* try next info */
    }
  }
  return null;
}
