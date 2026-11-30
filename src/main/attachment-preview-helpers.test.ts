// @vitest-environment node

import { describe, expect, it } from "vitest";
import { attachmentCacheControl, hasClearPixels, pngMayHaveAlpha } from "./attachment-preview-helpers";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, data: Buffer = Buffer.alloc(0)): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "latin1");
  data.copy(out, 8);
  return out;
}

function makePng(colorType: number, extraChunks: Array<{ type: string; data?: Buffer }> = []): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(64, 0);
  ihdr.writeUInt32BE(64, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  return Buffer.concat([
    PNG_SIG,
    pngChunk("IHDR", ihdr),
    ...extraChunks.map((chunk) => pngChunk(chunk.type, chunk.data)),
    pngChunk("IDAT", Buffer.from([0x78, 0x9c])),
    pngChunk("IEND"),
  ]);
}

function opaqueBitmap(pixelCount: number): Buffer {
  const buffer = Buffer.alloc(pixelCount * 4);
  for (let index = 0; index < pixelCount; index += 1) {
    buffer[index * 4] = index & 0xff;
    buffer[index * 4 + 1] = 0x80;
    buffer[index * 4 + 2] = 0x40;
    buffer[index * 4 + 3] = 0xff;
  }
  return buffer;
}

describe("pngMayHaveAlpha", () => {
  it("returns false for opaque grayscale, RGB, and palette PNGs without tRNS", () => {
    expect(pngMayHaveAlpha(makePng(0))).toBe(false);
    expect(pngMayHaveAlpha(makePng(2))).toBe(false);
    expect(pngMayHaveAlpha(makePng(2, [{ type: "pHYs", data: Buffer.alloc(9) }]))).toBe(false);
    expect(pngMayHaveAlpha(makePng(3, [{ type: "PLTE", data: Buffer.alloc(6) }]))).toBe(false);
  });

  it("returns true for alpha color types or PNGs containing a tRNS chunk before IDAT", () => {
    expect(pngMayHaveAlpha(makePng(4))).toBe(true);
    expect(pngMayHaveAlpha(makePng(6))).toBe(true);
    expect(pngMayHaveAlpha(makePng(0, [{ type: "tRNS", data: Buffer.alloc(2) }]))).toBe(true);
    expect(pngMayHaveAlpha(makePng(2, [{ type: "tRNS", data: Buffer.alloc(6) }]))).toBe(true);
    expect(
      pngMayHaveAlpha(
        makePng(3, [
          { type: "PLTE", data: Buffer.alloc(6) },
          { type: "tRNS", data: Buffer.from([0]) },
        ]),
      ),
    ).toBe(true);
  });

  it("falls back to true on non-PNG or malformed buffers", () => {
    expect(pngMayHaveAlpha(Buffer.from([0xff, 0xd8, 0xff]))).toBe(true);
    expect(pngMayHaveAlpha(PNG_SIG)).toBe(true);
    const truncated = makePng(2).subarray(0, 30);
    expect(pngMayHaveAlpha(truncated)).toBe(true);
  });
});

describe("hasClearPixels", () => {
  it("returns false when every pixel has alpha 255 across aligned and tail lengths", () => {
    for (const count of [0, 1, 2, 3, 4, 5, 7, 16, 19]) {
      expect(hasClearPixels(opaqueBitmap(count))).toBe(false);
    }
  });

  it("detects transparent pixels at any position, including tail and unaligned slices", () => {
    for (const count of [1, 3, 4, 7, 17]) {
      for (const target of [0, Math.floor(count / 2), count - 1]) {
        const bitmap = opaqueBitmap(count);
        bitmap[target * 4 + 3] = 254;
        expect(hasClearPixels(bitmap)).toBe(true);
      }
    }
    // Unaligned byteOffset (offset = 1) exercises the byte fallback path.
    const padded = Buffer.alloc(1 + 5 * 4, 0xff);
    const unalignedOpaque = padded.subarray(1);
    expect(hasClearPixels(unalignedOpaque)).toBe(false);
    unalignedOpaque[4 * 4 + 3] = 0;
    expect(hasClearPixels(unalignedOpaque)).toBe(true);
  });
});

describe("attachmentCacheControl", () => {
  it("allows caching for image previews and full images while keeping non-images no-store", () => {
    expect(attachmentCacheControl("image/jpeg", true)).toBe("private, max-age=31536000, immutable");
    expect(attachmentCacheControl("image/png", true)).toBe("private, max-age=31536000, immutable");
    expect(attachmentCacheControl("image/png", false)).toBe("private, max-age=300");
    expect(attachmentCacheControl("video/mp4", false)).toBe("no-store");
    expect(attachmentCacheControl("application/pdf", false)).toBe("no-store");
    expect(attachmentCacheControl("application/pdf", true)).toBe("no-store");
  });
});
