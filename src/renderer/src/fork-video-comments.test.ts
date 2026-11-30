// Fork (docs/fork/FEATURES.md, "video-comments"): timecodes, pile entries, the sent message and the
// annotated-frame export of frame comments on chat videos.
import { serializeSelectionNotes } from "@openbot/contracts/selection-instruction";
import {
  decodeVideoCommentFrame,
  type VideoCommentFrame,
  videoCommentImageName,
  videoCommentQuote,
  videoFrameAt,
  videoFrameTime,
  videoTimecode,
} from "@openbot/contracts/video-comments";
import { describe, expect, it } from "vitest";
import {
  frameRateFromMoov,
  readFrameRate,
  standardFrameRate,
  urlRangeReader,
} from "../../../packages/ui/src/features/conversation/video-review/video-frame-rate";
import {
  checkpoint,
  emptyHistory,
  markAt,
  movedMark,
  nextStep,
  redoMarks,
  undoMarks,
} from "../../../packages/ui/src/features/conversation/video-review/video-marks";

const frame = (overrides: Partial<VideoCommentFrame> = {}): VideoCommentFrame => ({
  attachmentId: "att-1",
  name: "compare_v19.mp4",
  fps: 30,
  frame: 363,
  marks: [],
  ...overrides,
});

describe("video timecodes", () => {
  it("names frame 363 at 30 fps 00:12.03, the way Elias writes it", () => {
    expect(videoTimecode(363, 30)).toBe("00:12.03");
    expect(videoTimecode(0, 30)).toBe("00:00.00");
    expect(videoTimecode(29, 30)).toBe("00:00.29");
    expect(videoTimecode(30 * 61 + 7, 30)).toBe("01:01.07");
    expect(videoTimecode(25 * 3_725, 25)).toBe("1:02:05.00");
  });

  it("counts 30 frames a second at 29.97 and 24 at 23.976 (non-drop timecode)", () => {
    expect(videoTimecode(363, 30_000 / 1001)).toBe("00:12.03");
    expect(videoTimecode(48, 24_000 / 1001)).toBe("00:02.00");
  });

  it("seeks to a frame's middle, and reads that time back as the same frame", () => {
    for (const fps of [24_000 / 1001, 25, 30_000 / 1001, 30, 60]) {
      for (const index of [0, 1, 29, 363, 1799]) {
        expect(videoFrameAt(videoFrameTime(index, fps), fps)).toBe(index);
        // the frame's own start shows that frame, not the one before
        expect(videoFrameAt(index / fps, fps)).toBe(index);
      }
    }
    expect(videoFrameAt(Number.NaN, 30)).toBe(0);
  });

  it("snaps a measured rate to the standard one", () => {
    expect(standardFrameRate(29.9701)).toBe(30_000 / 1001);
    expect(standardFrameRate(24.001)).toBe(24);
    expect(standardFrameRate(12.5)).toBe(12.5);
  });
});

describe("video comment entries", () => {
  it("quotes the video, the timecode and the frame", () => {
    expect(videoCommentQuote(frame())).toBe("compare_v19.mp4 @ 00:12.03 (frame 363)");
    expect(videoCommentQuote(frame({ range: { in: 363, out: 430 } }))).toBe(
      "compare_v19.mp4 @ 00:12.03–00:14.10 (frames 363–430)",
    );
  });

  it("names the annotated frame after the video and its timecode", () => {
    expect(videoCommentImageName(frame())).toBe("compare_v19 00-12.03 f363.png");
    expect(videoCommentImageName(frame({ name: "a/b:[c].mov", frame: 5 }))).toBe("a_b_c_ 00-00.05 f5.png");
  });

  it("keeps a stored comment's frame and drawing, and drops what is broken", () => {
    const stored = JSON.parse(
      JSON.stringify(
        frame({
          range: { in: 10, out: 20 },
          marks: [
            {
              kind: "arrow",
              points: [
                [0.1, 0.2],
                [0.5, 0.6],
              ],
              color: 0,
              size: 1,
            },
            { kind: "text", points: [[0.3, 0.3]], color: 4, size: 2, text: "logo" },
            {
              kind: "rect",
              points: [
                [0, 0],
                [1, 1],
              ],
              color: 2,
              size: 0,
              fill: true,
            },
          ],
        }),
      ),
    );
    expect(decodeVideoCommentFrame(stored)).toEqual(stored);
    const broken = {
      ...stored,
      marks: [...stored.marks, { kind: "laser", points: [[0, 0]] }, { kind: "pen", points: [] }],
    };
    expect(decodeVideoCommentFrame(broken)?.marks).toHaveLength(3);
    expect(decodeVideoCommentFrame({ ...stored, fps: 0 })).toBeUndefined();
    expect(decodeVideoCommentFrame({ ...stored, attachmentId: "" })).toBeUndefined();
    expect(decodeVideoCommentFrame("nope")).toBeUndefined();
  });

  it("sends each comment as quote, note and its frame, in pile order, then the typed text", () => {
    const quoteId = "attachment-file:att-1/compare_v19.mp4";
    const notes = [
      { id: "n1", quoteId, quote: "compare_v19.mp4 @ 00:12.03 (frame 363)", note: "logo too big", video: frame() },
      { id: "n2", quoteId: "m1", quote: "some text", note: "shorter" },
      { id: "n3", quoteId, quote: "compare_v19.mp4 @ 00:20.00 (frame 600)", note: "", video: frame({ frame: 600 }) },
    ];
    const images = new Map([
      ["n1", { attachmentId: "d1", name: "compare_v19 00-12.03 f363.png" }],
      ["n3", { attachmentId: "d3", name: "compare_v19 00-20.00 f600.png" }],
    ]);
    expect(serializeSelectionNotes(notes, "  thanks  ", images)).toBe(
      [
        `@[compare_v19.mp4 @ 00:12.03 (frame 363)](quote:${quoteId})`,
        "logo too big",
        "@[compare_v19 00-12.03 f363.png](attachment:d1)",
        "@[some text](quote:m1)",
        "shorter",
        `@[compare_v19.mp4 @ 00:20.00 (frame 600)](quote:${quoteId})`,
        "@[compare_v19 00-20.00 f600.png](attachment:d3)",
        "thanks",
      ].join("\n\n"),
    );
    // without images (an export that failed) the comment still names its frame
    expect(serializeSelectionNotes(notes.slice(0, 1), "")).toBe(
      `@[compare_v19.mp4 @ 00:12.03 (frame 363)](quote:${quoteId})\n\nlogo too big`,
    );
  });
});

describe("the drawing", () => {
  const arrow = { kind: "arrow" as const, points: [[0.1, 0.1] as const, [0.9, 0.9] as const], color: 0, size: 1 };
  const step = { kind: "step" as const, points: [[0.5, 0.2] as const], color: 3, size: 1, step: 2 };

  it("undoes and redoes whole mark lists, like QuickShotX", () => {
    let history = checkpoint(emptyHistory(), []);
    const first = undoMarks(history, [arrow]);
    expect(first?.marks).toEqual([]);
    history = first?.history ?? history;
    expect(undoMarks(history, [])).toBeNull();
    const again = redoMarks(history, []);
    expect(again?.marks).toEqual([arrow]);
    expect(checkpoint(again?.history ?? history, [arrow]).redo).toEqual([]);
  });

  it("numbers steps one past the highest, and finds the topmost mark under the pointer", () => {
    expect(nextStep([])).toBe(1);
    expect(nextStep([arrow, step])).toBe(3);
    expect(markAt([arrow, step], 500, 144, 1000, 720)).toBe(1);
    expect(markAt([arrow, step], 500, 360, 1000, 720)).toBe(0);
    expect(markAt([arrow, step], 900, 100, 1000, 720)).toBe(-1);
    expect(movedMark(step, 0.1, -0.1).points[0]).toEqual([0.6, 0.1]);
  });
});

// ------------------------------------------------------------------ a small MP4 written by hand

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));
const u32 = (value: number) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const box = (type: string, ...content: number[][]) => {
  const body = content.flat();
  return [...u32(body.length + 8), ...ascii(type), ...body];
};
const track = (handler: string, timescale: number, entries: Array<[number, number]>) =>
  box(
    "trak",
    box(
      "mdia",
      box("mdhd", u32(0), u32(0), u32(0), u32(timescale), u32(0), [0, 0, 0, 0]),
      box("hdlr", u32(0), u32(0), ascii(handler), u32(0), u32(0), u32(0), [0]),
      box(
        "minf",
        box("stbl", box("stts", u32(0), u32(entries.length), ...entries.map(([n, d]) => [...u32(n), ...u32(d)]))),
      ),
    ),
  );

function mp4(moovFirst: boolean, mdatBytes = 200_000): Uint8Array {
  const ftyp = box("ftyp", ascii("isom"), u32(512));
  const moov = box(
    "moov",
    track("soun", 48_000, [[100, 1024]]),
    track("vide", 30_000, [
      [1799, 1001],
      [1, 500],
    ]),
  );
  const mdat = box("mdat", new Array(mdatBytes).fill(0));
  return new Uint8Array(moovFirst ? [...ftyp, ...moov, ...mdat] : [...ftyp, ...mdat, ...moov]);
}

function reader(bytes: Uint8Array) {
  const reads: Array<[number, number]> = [];
  return {
    reads,
    read: async (start: number, end: number) => {
      reads.push([start, end]);
      return { bytes: bytes.subarray(start, Math.min(bytes.byteLength, end + 1)), total: bytes.byteLength };
    },
  };
}

describe("the frame rate of a chat video", () => {
  it("reads 29.97 fps and the frame count from the video track (not the audio one)", async () => {
    const file = mp4(true);
    const moovStart = 8 + 8 + 8;
    const moovSize = new DataView(file.buffer).getUint32(16);
    expect(frameRateFromMoov(file.subarray(moovStart, 16 + moovSize))).toEqual({ fps: 30_000 / 1001, frames: 1800 });
    expect(await readFrameRate(reader(file))).toEqual({ fps: 30_000 / 1001, frames: 1800 });
  });

  it("finds a moov at the end with small reads, never reading the media", async () => {
    const source = reader(mp4(false, 5_000_000));
    expect(await readFrameRate(source)).toEqual({ fps: 30_000 / 1001, frames: 1800 });
    expect(source.reads.every(([start, end]) => end - start < 70_000)).toBe(true);
  });

  it("answers null for a file without boxes", async () => {
    expect(await readFrameRate(reader(new Uint8Array(4_000)))).toBeNull();
  });

  it("asks for byte ranges over HTTP and reads the size from Content-Range", async () => {
    const file = mp4(false, 100_000);
    const fetcher: typeof fetch = async (_url, init) => {
      const header = new Headers(init?.headers).get("Range") ?? "";
      const [, start = "0", end = "0"] = /bytes=(\d+)-(\d+)/u.exec(header) ?? [];
      const part = file.subarray(Number(start), Number(end) + 1);
      return new Response(new Blob([part.slice()]), {
        status: 206,
        headers: { "Content-Range": `bytes ${start}-${Number(start) + part.byteLength - 1}/${file.byteLength}` },
      });
    };
    expect(await readFrameRate(urlRangeReader("openbot-attachment://a/b", fetcher))).toEqual({
      fps: 30_000 / 1001,
      frames: 1800,
    });
  });
});
