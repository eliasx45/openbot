const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[3] === 0x01;

/**
 * Cache-Control policy for `openbot-attachment://` and `openbot-remote-attachment://`.
 *
 * Attachment IDs are immutable once stored. Allowing Blink's MemoryCache (and HTTP cache) to
 * reuse image responses eliminates redundant protocol IPC and full image re-decoding when
 * switching back to a previously visited chat, while keeping non-image files (videos, PDFs,
 * downloads) `no-store` so large blobs never bloat the cache.
 */
export function attachmentCacheControl(
  mimeType: string,
  isPreview: boolean,
): "no-store" | "private, max-age=31536000, immutable" | "private, max-age=300" {
  if (!mimeType.startsWith("image/")) return "no-store";
  return isPreview ? "private, max-age=31536000, immutable" : "private, max-age=300";
}

/**
 * Returns `false` when the PNG header guarantees no pixel can be transparent (color types
 * 0 = grayscale, 2 = RGB, 3 = indexed palette with no `tRNS` chunk before `IDAT`).
 * Returns `true` for alpha color types (4, 6), any `tRNS` chunk, or malformed headers so
 * the caller safely falls back to scanning the decoded bitmap.
 */
export function pngMayHaveAlpha(file: Buffer): boolean {
  if (file.length < 26 || !file.subarray(0, 8).equals(PNG_SIGNATURE)) return true;
  if (file.readUInt32BE(8) < 13 || file.toString("latin1", 12, 16) !== "IHDR") return true;
  const colorType = file[25];
  if (colorType === 4 || colorType === 6) return true;
  if (colorType !== 0 && colorType !== 2 && colorType !== 3) return true;
  let offset = 8;
  while (offset + 12 <= file.length) {
    const length = file.readUInt32BE(offset);
    const type = file.toString("latin1", offset + 4, offset + 8);
    if (type === "tRNS") return true;
    if (type === "IDAT" || type === "IEND") return false;
    const next = offset + 12 + length;
    if (next <= offset || next > file.length) return true;
    offset = next;
  }
  return true;
}

/**
 * Checks whether an RGBA/BGRA 32-bit-per-pixel bitmap contains any pixel with alpha < 255.
 * Uses 4-pixel-unrolled 32-bit reads on little-endian aligned buffers.
 */
export function hasClearPixels(bitmap: Buffer): boolean {
  const pixelCount = bitmap.byteLength >>> 2;
  if (IS_LITTLE_ENDIAN && (bitmap.byteOffset & 3) === 0) {
    const pixels = new Uint32Array(bitmap.buffer, bitmap.byteOffset, pixelCount);
    let index = 0;
    const limit = pixelCount - 3;
    for (; index < limit; index += 4) {
      const p0 = pixels[index] ?? 0xffffffff;
      const p1 = pixels[index + 1] ?? 0xffffffff;
      const p2 = pixels[index + 2] ?? 0xffffffff;
      const p3 = pixels[index + 3] ?? 0xffffffff;
      if ((p0 & p1 & p2 & p3) >>> 24 !== 0xff) return true;
    }
    for (; index < pixelCount; index += 1) {
      if ((pixels[index] ?? 0xffffffff) >>> 24 !== 0xff) return true;
    }
    return false;
  }
  for (let index = 3; index < bitmap.length; index += 4) {
    if ((bitmap[index] ?? 255) < 255) return true;
  }
  return false;
}
