import {
  type VideoCommentFrame,
  type VideoMark,
  videoCommentHasContent,
  videoFrameAt,
  videoFrameTime,
} from "@openbot/contracts/video-comments";
import { createMemo, createSignal, untrack } from "solid-js";
import {
  deleteVideoCommentFrames,
  renderAnnotatedFrame,
  saveVideoCommentFrame,
  trackVideoCommentFrame,
} from "./video-comment-frames";
import { standardFrameRate, videoFrameRate } from "./video-frame-rate";
import { checkpoint, emptyHistory, type MarkHistory, type MarkTool, redoMarks, undoMarks } from "./video-marks";
import type { VideoReviewApi, VideoReviewComment, VideoReviewSource } from "./video-review-context";

/**
 * Fork (docs/fork/FEATURES.md, "video-comments"): one full-screen review of a chat video. Frame-exact
 * stepping (seeks are coalesced, so holding → on a 4K video never queues seeks), the comment being
 * written with its drawing, undo/redo, and the add/edit/delete of comments in the chat's comment pile.
 */

const DEFAULT_FPS = 30;
/** After an add, Enter and C wait this long before they open a new comment (a held or doubled key). */
const ADD_LOCK_MS = 600;

/** The drawing settings outlive one review, like QuickShotX keeps its tool and colour. */
const remembered: { tool: MarkTool; color: number; size: number; fill: boolean } = {
  tool: "rect",
  color: 0,
  size: 1,
  fill: false,
};

export interface VideoReviewDraft {
  /** The comment being edited, or null for a new one. */
  id: string | null;
  frame: number;
  marks: VideoMark[];
  note: string;
}

export interface VideoReviewSessionOptions {
  api: () => VideoReviewApi | undefined;
  source: () => VideoReviewSource | undefined;
  src: () => string | undefined;
  video: () => HTMLVideoElement | undefined;
  /** The slider's position while it is dragged, else null. */
  dragged: () => number | null;
  duration: () => number;
  onError?: ((cause: unknown) => void) | undefined;
}

export type VideoReviewSession = ReturnType<typeof createVideoReviewSession>;

/**
 * A value that event handlers read back at once (a Solid signal shows a write only after the flush, so
 * two steps or an add and a second click in one task would read the old value), and that the view tracks.
 */
function live<T>(initial: T): [() => T, (next: T) => void] {
  let value = initial;
  const [version, setVersion] = createSignal(0);
  return [
    () => {
      version();
      return value;
    },
    (next) => {
      value = next;
      setVersion((count) => count + 1);
    },
  ];
}

export function createVideoReviewSession(options: VideoReviewSessionOptions) {
  const [fps, setFps] = live(DEFAULT_FPS);
  const [fpsKnown, setFpsKnown] = live(false);
  const [frameCount, setFrameCount] = live<number | null>(null);
  const [shownFrame, setShownFrame] = live(0);
  const [draft, setDraft] = live<VideoReviewDraft | null>(null);
  const [history, setHistory] = live<MarkHistory>(emptyHistory());
  const [tool, setToolSignal] = live<MarkTool>(remembered.tool);
  const [color, setColorSignal] = live(remembered.color);
  const [size, setSizeSignal] = live(remembered.size);
  const [fill, setFillSignal] = live(remembered.fill);
  const [selectedMark, setSelectedMark] = live(-1);
  const [range, setRange] = live<{ in: number; out: number | null } | null>(null);
  const [notice, setNotice] = createSignal<{ text: string; key: number } | null>(null);
  const [lastAdded, setLastAdded] = createSignal<string | null>(null);
  /** Counts the asks to put the caret in the note (a comment opened by C, Enter, the button or a marker). */
  const [noteFocus, setNoteFocus] = createSignal(0);
  let saving = false;
  let lockUntil = 0;
  let wanted: number | null = null;
  let loadedFor: string | undefined;

  const comments = createMemo<readonly VideoReviewComment[]>(() => {
    const source = options.source();
    const api = options.api();
    return source && api ? api.comments(source.attachmentId) : [];
  });
  const lastFrame = () => {
    const count = frameCount();
    if (count !== null && count > 0) return count - 1;
    return Math.max(0, videoFrameAt(options.duration(), fps()) - 1);
  };
  /** The frame the timecode shows: the slider's while it is dragged, else the one on screen (or asked for). */
  const frame = () => {
    const dragged = options.dragged();
    return dragged === null ? shownFrame() : Math.min(lastFrame(), videoFrameAt(dragged, fps()));
  };
  /** The comment on the frame on screen, whose drawing shows while the video is paused there. */
  const commentHere = () => comments().find((comment) => comment.video.frame === frame());

  /** Reads the frame rate of a new video (once per URL). */
  function loadFrameRate(): void {
    const src = untrack(options.src);
    if (!src || loadedFor === src) return;
    loadedFor = src;
    void videoFrameRate(src).then((rate) => {
      if (loadedFor !== src || !rate) return;
      setFps(rate.fps);
      setFpsKnown(true);
      setFrameCount(rate.frames);
      syncFrame();
    });
  }

  /** A measured rate for a file whose boxes say nothing (a WebM): the median of 12 frame gaps while it plays. */
  const gaps: number[] = [];
  function measureFrame(mediaTime: number, presented: number, previous: { time: number; presented: number } | null) {
    if (fpsKnown() || !previous || presented - previous.presented !== 1) return;
    const gap = mediaTime - previous.time;
    if (gap <= 0 || gap > 0.2) return;
    gaps.push(gap);
    if (gaps.length < 12) return;
    const sorted = [...gaps].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 1 / DEFAULT_FPS;
    setFps(standardFrameRate(1 / median));
    setFpsKnown(true);
  }

  function clampFrame(value: number): number {
    return Math.max(0, Math.min(lastFrame(), Math.round(value)));
  }

  /** The frame of the video's own position. */
  function syncFrame(): void {
    const video = options.video();
    if (!video || wanted !== null) return;
    setShownFrame(Math.min(lastFrame(), videoFrameAt(video.currentTime, fps())));
  }

  function applyWanted(): void {
    const video = options.video();
    if (!video || wanted === null) return;
    const next = wanted;
    wanted = null;
    const time = videoFrameTime(next, fps());
    // the video is `seeking` now: a frame asked for meanwhile waits for this seek's end (onSeeked)
    if (Math.abs(video.currentTime - time) > 1e-4) video.currentTime = time;
  }

  /** Shows frame `value` exactly. Calls made while a seek runs keep only the newest frame. */
  function seekFrame(value: number): void {
    const video = options.video();
    if (!video) return;
    const next = clampFrame(value);
    setShownFrame(next);
    if (!video.paused) video.pause();
    wanted = next;
    if (!video.seeking) applyWanted();
  }

  function stepFrames(count: number): void {
    seekFrame(shownFrame() + count);
  }

  function stepSeconds(count: number): void {
    seekFrame(shownFrame() + Math.round(count * fps()));
  }

  function onSeeked(): void {
    if (wanted !== null) applyWanted();
    else syncFrame();
  }

  /** A pause snaps to the frame on screen, so the timecode and the drawing name that exact frame. */
  function onPause(): void {
    const video = options.video();
    if (!video || wanted !== null || video.seeking) return;
    seekFrame(videoFrameAt(video.currentTime, fps()));
  }

  function onPlay(): void {
    wanted = null;
    const current = draft();
    if (current && !current.id && !videoCommentHasContent(current.note, { marks: current.marks })) cancel();
  }

  /** Waits until frame `value` is on screen (an export reads the picture). */
  function ensureFrame(value: number): Promise<void> {
    const video = options.video();
    if (!video) return Promise.reject(new Error("No video."));
    if (!video.seeking && wanted === null && videoFrameAt(video.currentTime, fps()) === value && video.paused)
      return Promise.resolve();
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(timer);
        video.removeEventListener("seeked", done);
        resolve();
      };
      video.addEventListener("seeked", done);
      timer = setTimeout(done, 4_000);
      seekFrame(value);
    });
  }

  function togglePlay(): void {
    const video = options.video();
    if (!video) return;
    if (video.paused) {
      const current = draft();
      if (current && !current.id && !videoCommentHasContent(current.note, { marks: current.marks })) cancel();
      void video.play().catch(() => undefined);
    } else video.pause();
  }

  // ------------------------------------------------------------------ the comment being written

  function startDraft(at = shownFrame()): VideoReviewDraft {
    const existing = draft();
    if (existing) return existing;
    const video = options.video();
    if (video && !video.paused) video.pause();
    const next: VideoReviewDraft = { id: null, frame: clampFrame(at), marks: [], note: "" };
    setDraft(next);
    setHistory(emptyHistory());
    setSelectedMark(-1);
    return next;
  }

  /** Opens a new comment at the frame on screen (C, Enter or the Comment button). */
  function compose(): boolean {
    if (draft()) {
      setNoteFocus((count) => count + 1);
      return true;
    }
    if (performance.now() < lockUntil) return false;
    startDraft();
    setNoteFocus((count) => count + 1);
    return true;
  }

  /** Opens a waiting comment: its frame, its drawing and its note, to change or delete. */
  function open(id: string): void {
    const comment = comments().find((item) => item.id === id);
    if (!comment) return;
    seekFrame(comment.video.frame);
    setDraft({ id, frame: comment.video.frame, marks: [...comment.video.marks], note: comment.note });
    setHistory(emptyHistory());
    setSelectedMark(-1);
    setRange(comment.video.range ? { ...comment.video.range } : null);
    setNoteFocus((count) => count + 1);
  }

  /** The next (1) or previous (−1) comment from the frame on screen. */
  function openNext(direction: 1 | -1): void {
    const here = draft()?.frame ?? shownFrame();
    const sorted = [...comments()].sort((a, b) => a.video.frame - b.video.frame);
    const next =
      direction > 0
        ? sorted.find((comment) => comment.video.frame > here)
        : sorted.reverse().find((comment) => comment.video.frame < here);
    if (next) open(next.id);
  }

  function cancel(): void {
    const editing = draft()?.id;
    setDraft(null);
    setHistory(emptyHistory());
    setSelectedMark(-1);
    if (editing) setRange(null);
  }

  function setNote(note: string): void {
    const current = draft();
    if (current) setDraft({ ...current, note });
  }

  /** Changes the drawing, with an undo step. */
  function changeMarks(change: (marks: VideoMark[]) => VideoMark[]): void {
    const current = draft() ?? startDraft();
    const marks = change([...current.marks]);
    setHistory(checkpoint(history(), current.marks));
    setDraft({ ...current, marks });
  }

  function addMark(mark: VideoMark): void {
    changeMarks((marks) => [...marks, mark]);
  }

  /** Replaces the drawing without an undo step (a move in progress; its step was taken at the start). */
  function replaceMarks(marks: VideoMark[]): void {
    const current = draft();
    if (current) setDraft({ ...current, marks });
  }

  function deleteSelectedMark(): boolean {
    const index = selectedMark();
    const current = draft();
    if (!current || index < 0 || index >= current.marks.length) return false;
    changeMarks((marks) => marks.filter((_, position) => position !== index));
    setSelectedMark(-1);
    return true;
  }

  function undo(): void {
    const current = draft();
    if (!current) return;
    const result = undoMarks(history(), current.marks);
    if (!result) return;
    setHistory(result.history);
    setDraft({ ...current, marks: result.marks });
    setSelectedMark(-1);
  }

  function redo(): void {
    const current = draft();
    if (!current) return;
    const result = redoMarks(history(), current.marks);
    if (!result) return;
    setHistory(result.history);
    setDraft({ ...current, marks: result.marks });
    setSelectedMark(-1);
  }

  function setTool(next: MarkTool): void {
    remembered.tool = next;
    setToolSignal(next);
    if (next !== "select") setSelectedMark(-1);
  }

  function setColor(next: number): void {
    remembered.color = next;
    setColorSignal(next);
    recolorSelection({ color: next });
  }

  function setSize(next: number): void {
    remembered.size = next;
    setSizeSignal(next);
    recolorSelection({ size: next });
  }

  function toggleFill(): void {
    remembered.fill = !fill();
    setFillSignal(remembered.fill);
    const index = selectedMark();
    const mark = draft()?.marks[index];
    if (mark && (mark.kind === "rect" || mark.kind === "ellipse")) recolorSelection({ fill: remembered.fill });
  }

  /** A colour, size or fill change applies to the selected mark too, as in QuickShotX. */
  function recolorSelection(change: Partial<Pick<VideoMark, "color" | "size" | "fill">>): void {
    const index = selectedMark();
    const current = draft();
    if (!current || index < 0 || !current.marks[index]) return;
    changeMarks((marks) => marks.map((mark, position) => (position === index ? { ...mark, ...change } : mark)));
  }

  function markIn(): void {
    const here = draft()?.frame ?? shownFrame();
    const out = range()?.out ?? null;
    setRange({ in: here, out: out !== null && out > here ? out : null });
  }

  function markOut(): void {
    const here = draft()?.frame ?? shownFrame();
    const start = range()?.in ?? Math.max(0, here - Math.round(fps()));
    setRange(start < here ? { in: start, out: here } : { in: here, out: null });
  }

  function clearRange(): void {
    setRange(null);
  }

  const canSave = () => {
    const current = draft();
    return Boolean(current && videoCommentHasContent(current.note, { marks: current.marks }));
  };

  function showNotice(text: string): void {
    setNotice({ text, key: (notice()?.key ?? 0) + 1 });
  }

  /**
   * Puts the comment in the chat's comment pile (nothing is sent) and exports its frame. A second call
   * while one runs, or right after, does nothing: a doubled click or Enter adds one comment.
   */
  function save(messages: { added: (count: number) => string; saved: string; refused: string }): string | null {
    const current = draft();
    const source = options.source();
    const api = options.api();
    if (!current || !source || !api || saving || !canSave()) return null;
    saving = true;
    try {
      const waiting = comments().filter((comment) => comment.id !== current.id).length;
      const marked = range();
      const video: VideoCommentFrame = {
        attachmentId: source.attachmentId,
        name: source.name,
        fps: fps(),
        frame: current.frame,
        ...(marked && marked.out !== null && marked.out > marked.in
          ? { range: { in: marked.in, out: marked.out } }
          : {}),
        marks: current.marks,
      };
      const input = { note: current.note.trim(), video };
      const id = current.id ? (api.update(current.id, input) ? current.id : null) : api.add(input);
      if (!id) {
        showNotice(messages.refused);
        return null;
      }
      lockUntil = performance.now() + ADD_LOCK_MS;
      exportFrame(id, current.frame, current.marks);
      setDraft(null);
      setHistory(emptyHistory());
      setSelectedMark(-1);
      setRange(null);
      setLastAdded(id);
      showNotice(current.id ? messages.saved : messages.added(waiting + 1));
      return id;
    } finally {
      saving = false;
    }
  }

  function remove(id: string): void {
    options.api()?.remove(id);
    deleteVideoCommentFrames([id]);
    if (draft()?.id === id) cancel();
  }

  function exportFrame(id: string, at: number, marks: readonly VideoMark[]): void {
    const video = options.video();
    if (!video) return;
    trackVideoCommentFrame(
      id,
      ensureFrame(at)
        .then(() => renderAnnotatedFrame(video, marks))
        .then(({ png, thumb }) => saveVideoCommentFrame(id, png, thumb))
        .catch((cause: unknown) => options.onError?.(cause)),
    );
  }

  /** The lock that keeps a held Enter from opening a comment right after an add. */
  const locked = () => performance.now() < lockUntil;

  return {
    fps,
    fpsKnown,
    frame,
    lastFrame,
    comments,
    commentHere,
    draft,
    history,
    tool,
    color,
    size,
    fill,
    selectedMark,
    setSelectedMark,
    range,
    notice,
    lastAdded,
    noteFocus,
    canSave,
    locked,
    loadFrameRate,
    measureFrame,
    syncFrame,
    setShownFrame,
    seekFrame,
    stepFrames,
    stepSeconds,
    onSeeked,
    onPause,
    onPlay,
    togglePlay,
    startDraft,
    compose,
    open,
    openNext,
    cancel,
    setNote,
    addMark,
    changeMarks,
    replaceMarks,
    deleteSelectedMark,
    undo,
    redo,
    setTool,
    setColor,
    setSize,
    toggleFill,
    markIn,
    markOut,
    clearRange,
    save,
    remove,
    showNotice,
  };
}
