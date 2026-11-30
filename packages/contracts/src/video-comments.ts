import { isDynamicRecord, isString } from "./runtime-values";

/**
 * Fork (docs/fork/FEATURES.md, "video-comments"): a comment on one frame of a chat video. It waits in the
 * composer's comment pile like a selection note; the message that sends it names the video, the frame's
 * timecode and frame number, the note, and attaches the frame with its drawing as a PNG.
 */

/** QuickShotX's tools, without Crop (a video frame is not cropped). */
export const VIDEO_MARK_KINDS = [
  "rect",
  "ellipse",
  "line",
  "arrow",
  "pen",
  "highlight",
  "text",
  "step",
  "pixelate",
] as const;
export type VideoMarkKind = (typeof VIDEO_MARK_KINDS)[number];

/** A point in 0–1 of the frame's width and height, so a mark keeps its place at any size. */
export type VideoMarkPoint = readonly [number, number];

export interface VideoMark {
  kind: VideoMarkKind;
  /** Rect, ellipse, line, arrow, pixelate: two corners or ends. Pen, highlight: the stroke. Text, step: one point. */
  points: VideoMarkPoint[];
  /** Index in the 5 colours (red, yellow, green, blue, white). */
  color: number;
  /** S, M or L (0, 1, 2). */
  size: number;
  /** A rectangle or ellipse filled in. */
  fill?: boolean | undefined;
  text?: string | undefined;
  /** The number of a step badge. */
  step?: number | undefined;
}

export interface VideoCommentFrame {
  /** The chat attachment that holds the video. */
  attachmentId: string;
  /** The video's file name. */
  name: string;
  fps: number;
  /** The frame the comment is on (0 is the first frame). */
  frame: number;
  /** An optional part of the video the comment is about, in frames (in ≤ out). */
  range?: { in: number; out: number } | undefined;
  marks: VideoMark[];
}

export const VIDEO_COMMENT_MARK_LIMIT = 200;
const POINT_LIMIT = 4_000;

/** Frames per second as a whole number for timecodes (29.97 counts 30 frames a second, like non-drop timecode). */
function timecodeBase(fps: number): number {
  return Math.max(1, Math.round(fps));
}

/** `MM:SS.FF` (`H:MM:SS.FF` past an hour): FF is the frame within its second, like `00:12.03` for frame 363 at 30 fps. */
export function videoTimecode(frame: number, fps: number): string {
  const base = timecodeBase(fps);
  const whole = Math.max(0, Math.floor(frame));
  const seconds = Math.floor(whole / base);
  const pad = (value: number) => String(value).padStart(2, "0");
  const clock =
    seconds >= 3600
      ? `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
      : `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
  return `${clock}.${pad(whole % base)}`;
}

/** The frame shown at `seconds` (frame n covers n/fps up to (n+1)/fps). */
export function videoFrameAt(seconds: number, fps: number): number {
  if (!Number.isFinite(seconds) || !(fps > 0)) return 0;
  return Math.max(0, Math.floor(seconds * fps + 1e-6));
}

/** The time to seek to for frame n: its middle, so rounding never shows the frame before. */
export function videoFrameTime(frame: number, fps: number): number {
  return fps > 0 ? (Math.max(0, frame) + 0.5) / fps : 0;
}

/** "compare_v19.mp4 @ 00:12.03 (frame 363)", or with a range "… @ 00:12.03–00:14.10 (frames 363–430)". */
export function videoCommentQuote(frame: Pick<VideoCommentFrame, "name" | "fps" | "frame" | "range">): string {
  const range = frame.range;
  if (range && range.out > range.in)
    return `${frame.name} @ ${videoTimecode(range.in, frame.fps)}–${videoTimecode(range.out, frame.fps)} (frames ${range.in}–${range.out})`;
  return `${frame.name} @ ${videoTimecode(frame.frame, frame.fps)} (frame ${frame.frame})`;
}

/** The annotated frame's file name: "compare_v19 00-12.03 f363.png". */
export function videoCommentImageName(frame: Pick<VideoCommentFrame, "name" | "fps" | "frame">): string {
  const stem = frame.name.replace(/\.[^.]+$/u, "").replace(/[\\/:*?"<>|[\]()\r\n]+/gu, "_") || "video";
  return `${stem} ${videoTimecode(frame.frame, frame.fps).replaceAll(":", "-")} f${frame.frame}.png`;
}

/** Whether the comment says something: a note or a drawing. */
export function videoCommentHasContent(note: string, frame: Pick<VideoCommentFrame, "marks">): boolean {
  return note.trim().length > 0 || frame.marks.length > 0;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function decodePoint(value: unknown): VideoMarkPoint | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [x, y] = value;
  return finite(x) && finite(y) ? [x, y] : null;
}

function decodeMark(value: unknown): VideoMark | null {
  if (!isDynamicRecord(value)) return null;
  const kind = VIDEO_MARK_KINDS.find((candidate) => candidate === value.kind);
  if (!kind || !Array.isArray(value.points) || value.points.length === 0 || value.points.length > POINT_LIMIT)
    return null;
  const points = value.points.map(decodePoint);
  if (points.some((point) => point === null)) return null;
  const color = finite(value.color) ? Math.min(4, Math.max(0, Math.round(value.color))) : 0;
  const size = finite(value.size) ? Math.min(2, Math.max(0, Math.round(value.size))) : 1;
  return {
    kind,
    points: points.filter((point): point is VideoMarkPoint => point !== null),
    color,
    size,
    ...(value.fill === true ? { fill: true } : {}),
    ...(isString(value.text) ? { text: value.text } : {}),
    ...(finite(value.step) ? { step: Math.max(1, Math.round(value.step)) } : {}),
  };
}

/** A stored video comment, or undefined when it is not one (a draft from an older or newer build). */
export function decodeVideoCommentFrame(value: unknown): VideoCommentFrame | undefined {
  if (!isDynamicRecord(value)) return undefined;
  const { attachmentId, name, fps, frame } = value;
  if (!isString(attachmentId) || !attachmentId || !isString(name) || !finite(fps) || fps <= 0 || !finite(frame))
    return undefined;
  const marks = Array.isArray(value.marks)
    ? value.marks
        .slice(0, VIDEO_COMMENT_MARK_LIMIT)
        .map(decodeMark)
        .filter((mark): mark is VideoMark => mark !== null)
    : [];
  const range = isDynamicRecord(value.range) ? value.range : undefined;
  return {
    attachmentId,
    name,
    fps,
    frame: Math.max(0, Math.round(frame)),
    ...(range && finite(range.in) && finite(range.out) && range.out > range.in
      ? { range: { in: Math.max(0, Math.round(range.in)), out: Math.round(range.out) } }
      : {}),
    marks,
  };
}
