// The pixel size of an image, read from its HEADER BYTES alone.
//
// WHY THIS EXISTS. `lib/media/kitsuArt` replaces the hero's AniList cover
// (460 px wide, hard cap) with Kitsu's poster — but Kitsu's poster quality is
// per TITLE, not per tier: for a show scanned from a small source, EVERY tier
// (including `original`) is a small, soft picture. Swapping those in made the
// app's biggest art surface worse, which is the 14 Dec report.
//
// The only honest test is "how wide is Kitsu's original, actually?". Kitsu
// publishes dimensions for its fixed tiers (`large` 550) but not for
// `original`, and there is no header that carries it — so the answer lives in
// the file's first bytes: JPEG stores it in a SOF segment, PNG in the IHDR
// chunk, WebP in the VP8/VP8X header. These live in the first few kilobytes,
// so a ranged request can answer without downloading the picture.
//
// Pure and dependency-free on purpose: it runs under the Node check scripts.

export interface ImageSize {
  width: number;
  height: number;
}

/** PNG: 8-byte signature, then the IHDR chunk with width/height big-endian. */
function pngSize(b: Uint8Array): ImageSize | null {
  if (b.length < 24) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i++) if (b[i] !== sig[i]) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * JPEG: walk the marker segments to the first Start-Of-Frame.
 *
 * Every SOF marker (0xC0–0xCF) except DHT (0xC4), JPG (0xC8) and DAC (0xCC)
 * carries `precision(1) height(2) width(2)`. Walking to it is required because
 * EXIF and ICC blocks commonly sit between the header and the frame.
 */
function jpegSize(b: Uint8Array): ImageSize | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = b[i + 1];
    // Padding and standalone markers hold no length field.
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return null;
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof) {
      const height = (b[i + 5] << 8) | b[i + 6];
      const width = (b[i + 7] << 8) | b[i + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    // 0xDA (start of scan) means the frame header was skipped somehow.
    if (marker === 0xda) return null;
    i += 2 + len;
  }
  return null;
}

/** WebP: RIFF container. VP8X has a 24-bit canvas size, VP8 a 14-bit one. */
function webpSize(b: Uint8Array): ImageSize | null {
  if (b.length < 30) return null;
  const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return null;
  const chunk = tag(12);
  if (chunk === 'VP8X') {
    const width = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
    const height = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
    return { width, height };
  }
  if (chunk === 'VP8 ') {
    // Lossy: the frame header starts after the 3-byte start code at offset 20.
    const start = 20 + 3;
    if (b[start] !== 0x9d || b[start + 1] !== 0x01 || b[start + 2] !== 0x2a) return null;
    const width = ((b[start + 3] | (b[start + 4] << 8)) & 0x3fff) >>> 1;
    const height = ((b[start + 5] | (b[start + 6] << 8)) & 0x3fff) >>> 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  // VP8L (lossless) packs the size in bit fields; rare for CDN artwork, skipped
  // rather than half-parsed — an unknown size means "keep the AniList cover".
  return null;
}

/** Size of a JPEG, PNG or WebP from its leading bytes, or null. */
export function imageSize(bytes: Uint8Array): ImageSize | null {
  return jpegSize(bytes) ?? pngSize(bytes) ?? webpSize(bytes);
}
