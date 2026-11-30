/**
 * Fork (docs/fork/FEATURES.md, "video-comments"): the frame rate of a chat video, read from its MP4/MOV
 * boxes (the video track's `mdhd` timescale and `stts` sample durations) with a few small range
 * requests, so a timecode and a frame number name the exact frame. The `moov` box may sit at the end
 * of the file (entry 20): the top-level boxes are walked by their headers, never read whole.
 */

export interface VideoFrameRate {
  fps: number;
  /** Frames in the video track, when the file says. */
  frames: number | null;
}

export interface RangeReader {
  /** Bytes `start` to `end` (inclusive), fewer at the end of the file, and the file's size when known. */
  read(start: number, end: number): Promise<{ bytes: Uint8Array; total: number | null } | null>;
}

const HEAD_BYTES = 64 * 1024;
const MOOV_LIMIT = 64 * 1024 * 1024;
const BOX_LIMIT = 4_096;
const STANDARD_RATES = [24_000 / 1001, 24, 25, 30_000 / 1001, 30, 48, 50, 60_000 / 1001, 60, 120];

/** A rate within 0.01 of a standard one becomes exactly that rate (29.97 → 30000/1001). */
export function standardFrameRate(fps: number): number {
  return STANDARD_RATES.find((rate) => Math.abs(rate - fps) < 0.01) ?? fps;
}

function type(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

interface Box {
  type: string;
  /** Where the box's content starts and ends (exclusive), in the buffer. */
  start: number;
  end: number;
}

function boxAt(view: DataView, bytes: Uint8Array, offset: number, limit: number): Box | null {
  if (offset + 8 > limit) return null;
  let size = view.getUint32(offset);
  let header = 8;
  if (size === 1) {
    if (offset + 16 > limit) return null;
    size = Number(view.getBigUint64(offset + 8));
    header = 16;
  } else if (size === 0) size = limit - offset;
  if (size < header) return null;
  return { type: type(bytes, offset + 4), start: offset + header, end: Math.min(limit, offset + size) };
}

function children(view: DataView, bytes: Uint8Array, parent: Box): Box[] {
  const boxes: Box[] = [];
  let offset = parent.start;
  while (offset < parent.end && boxes.length < BOX_LIMIT) {
    const box = boxAt(view, bytes, offset, parent.end);
    if (!box) break;
    boxes.push(box);
    offset = box.end;
  }
  return boxes;
}

const child = (view: DataView, bytes: Uint8Array, parent: Box | undefined, name: string) =>
  parent ? children(view, bytes, parent).find((box) => box.type === name) : undefined;

/** The video track's frame rate from a whole `moov` box (its content, without the box header). */
export function frameRateFromMoov(moov: Uint8Array): VideoFrameRate | null {
  const view = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const root: Box = { type: "moov", start: 0, end: moov.byteLength };
  for (const trak of children(view, moov, root).filter((box) => box.type === "trak")) {
    const mdia = child(view, moov, trak, "mdia");
    const hdlr = child(view, moov, mdia, "hdlr");
    if (!hdlr || type(moov, hdlr.start + 8) !== "vide") continue;
    const mdhd = child(view, moov, mdia, "mdhd");
    if (!mdhd) continue;
    const version = moov[mdhd.start] ?? 0;
    const timescaleAt = mdhd.start + (version === 1 ? 20 : 12);
    if (timescaleAt + 4 > mdhd.end) continue;
    const timescale = view.getUint32(timescaleAt);
    const stts = child(view, moov, child(view, moov, child(view, moov, mdia, "minf"), "stbl"), "stts");
    if (!stts || timescale <= 0 || stts.start + 8 > stts.end) continue;
    const entries = view.getUint32(stts.start + 4);
    let frames = 0;
    let common = { count: 0, delta: 0 };
    for (let index = 0; index < entries; index += 1) {
      const at = stts.start + 8 + index * 8;
      if (at + 8 > stts.end) break;
      const count = view.getUint32(at);
      const delta = view.getUint32(at + 4);
      frames += count;
      if (delta > 0 && count > common.count) common = { count, delta };
    }
    if (common.delta <= 0) continue;
    return { fps: standardFrameRate(timescale / common.delta), frames: frames > 0 ? frames : null };
  }
  return null;
}

/** Reads the frame rate through `reader`, or null when the file is not an MP4/MOV with a video track. */
export async function readFrameRate(reader: RangeReader): Promise<VideoFrameRate | null> {
  const head = await reader.read(0, HEAD_BYTES - 1);
  if (!head || head.bytes.byteLength < 8) return null;
  const total = head.total;
  let offset = 0;
  for (let step = 0; step < BOX_LIMIT; step += 1) {
    if (total !== null && offset + 8 > total) return null;
    let header = offset + 16 <= head.bytes.byteLength ? head.bytes.subarray(offset, offset + 16) : null;
    if (!header) {
      const read = await reader.read(offset, offset + 15);
      if (!read || read.bytes.byteLength < 8) return null;
      header = read.bytes;
    }
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    const box = boxAt(view, header, 0, header.byteLength);
    if (!box) return null;
    const rawSize = view.getUint32(0);
    const size =
      rawSize === 1 && header.byteLength >= 16
        ? Number(view.getBigUint64(8))
        : rawSize === 0
          ? (total ?? offset + head.bytes.byteLength) - offset
          : rawSize;
    const headerSize = rawSize === 1 ? 16 : 8;
    if (size < headerSize) return null;
    if (box.type === "moov") {
      if (size > MOOV_LIMIT) return null;
      const end = offset + size;
      const moov =
        end <= head.bytes.byteLength
          ? head.bytes.subarray(offset + headerSize, end)
          : (await reader.read(offset + headerSize, end - 1))?.bytes;
      return moov ? frameRateFromMoov(moov) : null;
    }
    offset += size;
  }
  return null;
}

/** Range requests on a URL. A server that ignores Range is read only as far as asked, then left. */
export function urlRangeReader(url: string, fetcher: typeof fetch = fetch): RangeReader {
  return {
    async read(start, end) {
      const response = await fetcher(url, { headers: { Range: `bytes=${start}-${end}` } }).catch(() => null);
      if (!response?.ok || !response.body) return null;
      const range = /\/(\d+)\s*$/u.exec(response.headers.get("Content-Range") ?? "");
      const length = Number(response.headers.get("Content-Length"));
      if (response.status === 206) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        return { bytes, total: range ? Number(range[1]) : null };
      }
      // A whole-file answer: read up to `end`, then stop the download.
      if (start > HEAD_BYTES) {
        await response.body.cancel().catch(() => undefined);
        return null;
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let read = 0;
      while (read <= end) {
        const next = await reader.read();
        if (next.done) break;
        chunks.push(next.value);
        read += next.value.byteLength;
      }
      await reader.cancel().catch(() => undefined);
      const all = new Uint8Array(read);
      let at = 0;
      for (const chunk of chunks) {
        all.set(chunk, at);
        at += chunk.byteLength;
      }
      return { bytes: all.subarray(start, end + 1), total: Number.isFinite(length) && length > 0 ? length : null };
    },
  };
}

const known = new Map<string, Promise<VideoFrameRate | null>>();

/** The frame rate of the video at `url`, read once per URL. */
export function videoFrameRate(url: string): Promise<VideoFrameRate | null> {
  let rate = known.get(url);
  if (!rate) {
    rate = readFrameRate(urlRangeReader(url)).catch(() => null);
    known.set(url, rate);
    if (known.size > 50) known.delete(known.keys().next().value ?? url);
  }
  return rate;
}
