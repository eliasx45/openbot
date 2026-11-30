import type { VideoMark, VideoMarkKind, VideoMarkPoint } from "@openbot/contracts/video-comments";

/**
 * Fork (docs/fork/FEATURES.md, "video-comments"): QuickShotX's annotation marks (src/mac/shot.rs `paint`)
 * drawn on a video frame with a 2D canvas: the same 5 colours, S/M/L sizes, arrow head, see-through
 * highlighter, numbered steps and pixelate. Points are 0–1 of the frame; sizes are QuickShotX's points
 * on a 720-pixel-high frame, so a mark looks the same on screen and in the exported PNG.
 */

/** Red, yellow, green, blue, white (QuickShotX `COLORS`). */
export const MARK_COLORS = ["#ff3b30", "#ffcc00", "#34c759", "#0a84ff", "#ffffff"] as const;
const MARK_COLOR_RGB = [
  [255, 59, 48],
  [255, 204, 0],
  [52, 199, 89],
  [10, 132, 255],
  [255, 255, 255],
] as const;
const STROKE = [3, 6, 10] as const;
const TEXT = [18, 28, 44] as const;
const MARKER = [14, 24, 36] as const;
const BLOCK = [8, 14, 22] as const;
const BADGE = [13, 18, 26] as const;
const REFERENCE_HEIGHT = 720;
const MARK_FONT = '700 {size}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif';
const TEXT_LINE_HEIGHT = 1.2;

export type MarkTool = VideoMarkKind | "select";

/** Two-point tools are dragged from one corner or end to the other. */
export const DRAGGED_KINDS: ReadonlySet<VideoMarkKind> = new Set(["rect", "ellipse", "line", "arrow", "pixelate"]);

export interface MarkSurface {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** The frame under the marks, for pixelate. */
  source?: CanvasImageSource | undefined;
  sourceWidth?: number | undefined;
  sourceHeight?: number | undefined;
}

const pick = <T>(values: readonly T[], index: number, fallback: T): T => values[index] ?? fallback;

export function markColor(index: number, alpha = 1): string {
  const [r, g, b] = pick(MARK_COLOR_RGB, index, MARK_COLOR_RGB[0]);
  return alpha >= 1 ? pick(MARK_COLORS, index, MARK_COLORS[0]) : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Pixels per QuickShotX point on a frame `height` pixels high. */
const markScale = (height: number) => height / REFERENCE_HEIGHT;
const strokeWidth = (mark: Pick<VideoMark, "size">, height: number) => pick(STROKE, mark.size, 6) * markScale(height);
export const textSize = (mark: Pick<VideoMark, "size">, height: number) =>
  pick(TEXT, mark.size, 28) * markScale(height);
const badgeRadius = (mark: Pick<VideoMark, "size">, height: number) => pick(BADGE, mark.size, 18) * markScale(height);

const at = (point: VideoMarkPoint | undefined, width: number, height: number): [number, number] => [
  (point?.[0] ?? 0) * width,
  (point?.[1] ?? 0) * height,
];

function box(mark: VideoMark, width: number, height: number) {
  const [x0, y0] = at(mark.points[0], width, height);
  const [x1, y1] = at(mark.points[mark.points.length - 1], width, height);
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

function polyline(ctx: CanvasRenderingContext2D, mark: VideoMark, width: number, height: number): void {
  ctx.beginPath();
  const [fx, fy] = at(mark.points[0], width, height);
  ctx.moveTo(fx, fy);
  for (const point of mark.points.slice(1)) ctx.lineTo(...at(point, width, height));
  if (mark.points.length === 1) ctx.lineTo(fx + 0.1, fy);
}

let pixelCanvas: HTMLCanvasElement | undefined;

function pixelate(surface: MarkSurface, mark: VideoMark): void {
  const { ctx, width, height, source } = surface;
  const sourceWidth = surface.sourceWidth ?? 0;
  const sourceHeight = surface.sourceHeight ?? 0;
  const area = box(mark, width, height);
  if (!source || sourceWidth <= 0 || sourceHeight <= 0 || area.w < 1 || area.h < 1) return;
  const block = Math.max(2, pick(BLOCK, mark.size, 14) * markScale(height));
  const columns = Math.max(1, Math.ceil(area.w / block));
  const rows = Math.max(1, Math.ceil(area.h / block));
  pixelCanvas ??= document.createElement("canvas");
  if (pixelCanvas.width < columns) pixelCanvas.width = columns;
  if (pixelCanvas.height < rows) pixelCanvas.height = rows;
  const tiny = pixelCanvas.getContext("2d");
  if (!tiny) return;
  tiny.imageSmoothingEnabled = true;
  tiny.clearRect(0, 0, columns, rows);
  tiny.drawImage(
    source,
    (area.x / width) * sourceWidth,
    (area.y / height) * sourceHeight,
    (area.w / width) * sourceWidth,
    (area.h / height) * sourceHeight,
    0,
    0,
    columns,
    rows,
  );
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.beginPath();
  ctx.rect(area.x, area.y, area.w, area.h);
  ctx.clip();
  ctx.drawImage(pixelCanvas, 0, 0, columns, rows, area.x, area.y, columns * block, rows * block);
  ctx.restore();
}

function textLines(mark: VideoMark): string[] {
  return (mark.text ?? "").split(/\r?\n/u);
}

/** The size of a text mark in pixels, on a frame `height` pixels high. */
export function measureTextMark(
  ctx: CanvasRenderingContext2D,
  mark: VideoMark,
  height: number,
): { w: number; h: number } {
  const size = textSize(mark, height);
  ctx.font = MARK_FONT.replace("{size}", String(size));
  const lines = textLines(mark);
  return {
    w: Math.max(...lines.map((line) => ctx.measureText(line).width), 0),
    h: lines.length * size * TEXT_LINE_HEIGHT,
  };
}

/** Draws one mark (QuickShotX `paint`). */
export function paintMark(surface: MarkSurface, mark: VideoMark): void {
  const { ctx, width, height } = surface;
  const w = strokeWidth(mark, height);
  const color = markColor(mark.color);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = w;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  switch (mark.kind) {
    case "rect":
    case "ellipse": {
      const area = box(mark, width, height);
      ctx.beginPath();
      if (mark.kind === "rect") ctx.rect(area.x, area.y, area.w, area.h);
      else ctx.ellipse(area.x + area.w / 2, area.y + area.h / 2, area.w / 2, area.h / 2, 0, 0, Math.PI * 2);
      if (mark.fill) ctx.fill();
      ctx.stroke();
      break;
    }
    case "line": {
      ctx.beginPath();
      ctx.moveTo(...at(mark.points[0], width, height));
      ctx.lineTo(...at(mark.points[mark.points.length - 1], width, height));
      ctx.stroke();
      break;
    }
    case "arrow": {
      const [ax, ay] = at(mark.points[0], width, height);
      const [bx, by] = at(mark.points[mark.points.length - 1], width, height);
      const length = Math.hypot(bx - ax, by - ay);
      if (length < 1) break;
      const [ux, uy] = [(bx - ax) / length, (by - ay) / length];
      const head = Math.min(Math.max(w * 3.5, 12 * markScale(height)), length);
      const half = head * 0.55;
      const base = [bx - ux * head, by - uy * head] as const;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      // stop inside the head so the round cap doesn't poke out of its tip
      ctx.lineTo(base[0] + ux * head * 0.3, base[1] + uy * head * 0.3);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(base[0] - uy * half, base[1] + ux * half);
      ctx.lineTo(base[0] + uy * half, base[1] - ux * half);
      ctx.closePath();
      ctx.lineWidth = w * 0.5;
      ctx.fill();
      ctx.stroke();
      break;
    }
    case "pen": {
      polyline(ctx, mark, width, height);
      ctx.stroke();
      break;
    }
    case "highlight": {
      // one stroke, so where it crosses itself it doesn't get darker
      polyline(ctx, mark, width, height);
      ctx.strokeStyle = markColor(mark.color, 0.38);
      ctx.lineWidth = pick(MARKER, mark.size, 24) * markScale(height);
      ctx.stroke();
      break;
    }
    case "text": {
      const size = textSize(mark, height);
      const [x, y] = at(mark.points[0], width, height);
      ctx.font = MARK_FONT.replace("{size}", String(size));
      ctx.textBaseline = "top";
      textLines(mark).forEach((line, index) => {
        ctx.fillText(line, x, y + index * size * TEXT_LINE_HEIGHT);
      });
      break;
    }
    case "step": {
      const r = badgeRadius(mark, height);
      const [x, y] = at(mark.points[0], width, height);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      // a white ring keeps it readable on any background
      ctx.lineWidth = Math.max(r * 0.12, markScale(height));
      ctx.strokeStyle = MARK_COLORS[4];
      ctx.stroke();
      // dark digits on the light colours (yellow, white)
      ctx.fillStyle = mark.color === 1 || mark.color === 4 ? "#000000" : "#ffffff";
      ctx.font = MARK_FONT.replace("{size}", String(r * 1.1));
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(mark.step ?? 1), x, y + r * 0.05);
      break;
    }
    case "pixelate":
      pixelate(surface, mark);
      break;
  }
  ctx.restore();
}

export function paintMarks(surface: MarkSurface, marks: readonly VideoMark[]): void {
  for (const mark of marks) paintMark(surface, mark);
}

function segmentGap(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const span = dx * dx + dy * dy;
  const t = span > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / span)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** The topmost mark under a point (in pixels of a `width`×`height` frame), for the Select tool. */
export function markAt(
  marks: readonly VideoMark[],
  x: number,
  y: number,
  width: number,
  height: number,
  measure?: (mark: VideoMark) => { w: number; h: number },
): number {
  for (let index = marks.length - 1; index >= 0; index -= 1) {
    const mark = marks[index];
    if (!mark) continue;
    const slack = Math.max(6, strokeWidth(mark, height) * 1.5);
    const area = box(mark, width, height);
    const points = mark.points.map((point) => at(point, width, height));
    let hit = false;
    switch (mark.kind) {
      case "rect":
      case "ellipse":
      case "pixelate":
        hit =
          x >= area.x - slack && x <= area.x + area.w + slack && y >= area.y - slack && y <= area.y + area.h + slack;
        break;
      case "step": {
        const [cx, cy] = points[0] ?? [0, 0];
        hit = Math.hypot(x - cx, y - cy) <= badgeRadius(mark, height) + slack / 2;
        break;
      }
      case "text": {
        const [tx, ty] = points[0] ?? [0, 0];
        const size = measure?.(mark) ?? {
          w: textSize(mark, height) * (mark.text?.length ?? 1) * 0.6,
          h: textSize(mark, height),
        };
        hit = x >= tx - slack && x <= tx + size.w + slack && y >= ty - slack && y <= ty + size.h + slack;
        break;
      }
      default: {
        const wide =
          mark.kind === "highlight" ? Math.max(slack, pick(MARKER, mark.size, 24) * markScale(height)) : slack;
        if (points.length === 1) {
          const [cx, cy] = points[0] ?? [0, 0];
          hit = Math.hypot(x - cx, y - cy) <= wide;
        }
        for (let step = 1; step < points.length && !hit; step += 1) {
          const [ax, ay] = points[step - 1] ?? [0, 0];
          const [bx, by] = points[step] ?? [0, 0];
          hit = segmentGap(x, y, ax, ay, bx, by) <= wide;
        }
      }
    }
    if (hit) return index;
  }
  return -1;
}

/** The mark moved by (dx, dy) in 0–1 of the frame. */
export function movedMark(mark: VideoMark, dx: number, dy: number): VideoMark {
  return { ...mark, points: mark.points.map(([x, y]) => [x + dx, y + dy] as const) };
}

/** The mark's box in pixels (text needs `measure`), for the selection outline. */
export function markBounds(
  mark: VideoMark,
  width: number,
  height: number,
  measure?: (mark: VideoMark) => { w: number; h: number },
): { x: number; y: number; w: number; h: number } {
  const points = mark.points.map((point) => at(point, width, height));
  if (mark.kind === "text") {
    const [x, y] = points[0] ?? [0, 0];
    const size = measure?.(mark) ?? { w: 0, h: 0 };
    return { x, y, w: size.w, h: size.h };
  }
  if (mark.kind === "step") {
    const [x, y] = points[0] ?? [0, 0];
    const r = badgeRadius(mark, height);
    return { x: x - r, y: y - r, w: 2 * r, h: 2 * r };
  }
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const pad =
    mark.kind === "highlight" ? (pick(MARKER, mark.size, 24) * markScale(height)) / 2 : strokeWidth(mark, height) / 2;
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
}

/** Undo and redo hold whole mark lists, as in QuickShotX (they're tiny). */
export interface MarkHistory {
  undo: VideoMark[][];
  redo: VideoMark[][];
}

export const emptyHistory = (): MarkHistory => ({ undo: [], redo: [] });

/** Remembers `before` for undo and forgets the redo list (a new change). */
export function checkpoint(history: MarkHistory, before: readonly VideoMark[]): MarkHistory {
  return { undo: [...history.undo.slice(-99), [...before]], redo: [] };
}

export function undoMarks(history: MarkHistory, current: readonly VideoMark[]) {
  const previous = history.undo[history.undo.length - 1];
  if (!previous) return null;
  return { marks: previous, history: { undo: history.undo.slice(0, -1), redo: [...history.redo, [...current]] } };
}

export function redoMarks(history: MarkHistory, current: readonly VideoMark[]) {
  const next = history.redo[history.redo.length - 1];
  if (!next) return null;
  return { marks: next, history: { undo: [...history.undo, [...current]], redo: history.redo.slice(0, -1) } };
}

/** The next step badge's number: one more than the highest so far. */
export function nextStep(marks: readonly VideoMark[]): number {
  return marks.reduce((highest, mark) => (mark.kind === "step" ? Math.max(highest, mark.step ?? 1) : highest), 0) + 1;
}
