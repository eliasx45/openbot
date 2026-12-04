import { type VideoMark, type VideoMarkPoint, videoTimecode } from "@openbot/contracts/video-comments";
import {
  ArrowUpRight,
  Button,
  ChevronLeft,
  ChevronRight,
  Circle,
  Grid3x3,
  Hash,
  Highlighter,
  MessageSquarePlus,
  MousePointer2,
  Pencil,
  Redo2,
  Slash,
  Square,
  Textarea,
  Type,
  Undo2,
} from "@openbot/ui";
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show, untrack } from "solid-js";
import { useText } from "../../../text";
import { isVolumeSliderKey } from "../video-volume";
import { videoCommentThumb } from "./video-comment-frames";
import {
  DRAGGED_KINDS,
  MARK_COLORS,
  type MarkTool,
  markAt,
  markBounds,
  markColor,
  measureTextMark,
  movedMark,
  nextStep,
  paintMark,
  paintMarks,
  textSize,
} from "./video-marks";
import type { VideoReviewSession } from "./video-review-session";

/**
 * Fork (docs/fork/FEATURES.md, "video-comments"): the review controls of a full-screen chat video. The
 * bar gets frame steps, a frame timecode, comment markers on the seek track and a Comment button; the
 * layer draws on the frame with QuickShotX's tools and holds the note of the comment being written.
 */

type Text = ReturnType<typeof useText>["t"];

const TOOLS: ReadonlyArray<{ tool: MarkTool; key: string; icon: typeof Square }> = [
  { tool: "select", key: "v", icon: MousePointer2 },
  { tool: "rect", key: "r", icon: Square },
  { tool: "ellipse", key: "o", icon: Circle },
  { tool: "line", key: "l", icon: Slash },
  { tool: "arrow", key: "a", icon: ArrowUpRight },
  { tool: "pen", key: "p", icon: Pencil },
  { tool: "highlight", key: "h", icon: Highlighter },
  { tool: "text", key: "t", icon: Type },
  { tool: "step", key: "n", icon: Hash },
  { tool: "pixelate", key: "b", icon: Grid3x3 },
];

function toolLabel(t: Text, tool: MarkTool): string {
  switch (tool) {
    case "select":
      return t("chat.videoReview.tool.select");
    case "rect":
      return t("chat.videoReview.tool.rect");
    case "ellipse":
      return t("chat.videoReview.tool.ellipse");
    case "line":
      return t("chat.videoReview.tool.line");
    case "arrow":
      return t("chat.videoReview.tool.arrow");
    case "pen":
      return t("chat.videoReview.tool.pen");
    case "highlight":
      return t("chat.videoReview.tool.highlight");
    case "text":
      return t("chat.videoReview.tool.text");
    case "step":
      return t("chat.videoReview.tool.step");
    case "pixelate":
      return t("chat.videoReview.tool.pixelate");
  }
}

function colorLabel(t: Text, index: number): string {
  const names = [
    t("chat.videoReview.color.red"),
    t("chat.videoReview.color.yellow"),
    t("chat.videoReview.color.green"),
    t("chat.videoReview.color.blue"),
    t("chat.videoReview.color.white"),
  ];
  return `${names[index] ?? ""} (${index + 1})`;
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/u.test(navigator.platform);

/** ◀ and ▶: one frame (⇧: one second). */
export function VideoReviewSteps(props: { session: VideoReviewSession }) {
  const { t } = useText();
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        type="button"
        class="video-review-step"
        aria-label={t("chat.videoReview.previousFrame")}
        title={t("chat.videoReview.previousFrame")}
        onClick={(event) => (event.shiftKey ? props.session.stepSeconds(-1) : props.session.stepFrames(-1))}
      >
        <ChevronLeft aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        type="button"
        class="video-review-step"
        aria-label={t("chat.videoReview.nextFrame")}
        title={t("chat.videoReview.nextFrame")}
        onClick={(event) => (event.shiftKey ? props.session.stepSeconds(1) : props.session.stepFrames(1))}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
    </>
  );
}

/** "00:12.03 f363": the exact frame on screen. */
export function VideoReviewTimecode(props: { session: VideoReviewSession }) {
  const { t } = useText();
  return (
    <span class="video-review-timecode" title={t("chat.videoReview.timecodeHint")}>
      <span>{videoTimecode(props.session.frame(), props.session.fps())}</span>
      <small>{t("chat.videoReview.frameNumber", { frame: props.session.frame() })}</small>
    </span>
  );
}

/** The Comment button, with the number of this video's waiting comments. */
export function VideoReviewCommentButton(props: { session: VideoReviewSession; onCompose: () => void }) {
  const { t } = useText();
  return (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      class="video-review-comment-button"
      aria-label={t("chat.videoReview.commentHint")}
      title={t("chat.videoReview.commentHint")}
      aria-pressed={props.session.draft() ? "true" : "false"}
      onClick={() => props.onCompose()}
    >
      <MessageSquarePlus aria-hidden="true" />
      <span>{t("chat.videoReview.comment")}</span>
      <Show when={props.session.comments().length}>{(count) => <span class="video-review-count">{count()}</span>}</Show>
    </Button>
  );
}

/** The comments' markers (and ranges) on the seek track. A click opens the comment; it never seeks the slider. */
export function VideoReviewMarkers(props: { session: VideoReviewSession; duration: number }) {
  const { t } = useText();
  const [hovered, setHovered] = createSignal<string | null>(null);
  const percent = (frame: number) => {
    const seconds = frame / props.session.fps();
    return props.duration > 0 ? Math.min(100, Math.max(0, (seconds / props.duration) * 100)) : 0;
  };
  const active = () => props.session.draft()?.id ?? props.session.commentHere()?.id ?? null;
  const pendingRange = () => props.session.range();
  // Kobalte's track seeks on pointerdown: a marker stops it before it gets there.
  // (the listener lives on the marker, so it goes with it)
  const stopSeek = (element: HTMLElement) =>
    element.addEventListener("pointerdown", (event) => event.stopPropagation());

  return (
    <span class="video-review-markers">
      <Show when={pendingRange()}>
        {(range) => (
          <span
            class="video-review-range"
            data-pending=""
            style={{
              left: `${percent(range().in)}%`,
              width: `${Math.max(0.4, percent(range().out ?? range().in) - percent(range().in))}%`,
            }}
          />
        )}
      </Show>
      <For each={props.session.comments()} keyed={(comment) => comment.id}>
        {(comment) => (
          <>
            <Show when={comment().video.range}>
              {(range) => (
                <span
                  class="video-review-range"
                  style={{
                    left: `${percent(range().in)}%`,
                    width: `${Math.max(0.4, percent(range().out) - percent(range().in))}%`,
                  }}
                />
              )}
            </Show>
            <Button
              ref={stopSeek}
              variant="ghost"
              type="button"
              class="video-review-marker"
              data-active={active() === comment().id ? "" : undefined}
              data-new={props.session.lastAdded() === comment().id ? "" : undefined}
              style={{ left: `${percent(comment().video.frame)}%` }}
              aria-label={t("chat.videoReview.marker", {
                timecode: videoTimecode(comment().video.frame, comment().video.fps),
              })}
              onPointerEnter={() => setHovered(comment().id)}
              onPointerLeave={() => setHovered((current) => (current === comment().id ? null : current))}
              onClick={() => props.session.open(comment().id)}
            />
            <Show when={hovered() === comment().id}>
              <span class="video-review-marker-card" style={{ left: `${percent(comment().video.frame)}%` }}>
                <Show when={videoCommentThumb(comment().id)}>{(url) => <img src={url()} alt="" />}</Show>
                <span>
                  <b>{videoTimecode(comment().video.frame, comment().video.fps)}</b>
                  {comment().note || t("chat.videoReview.drawingOnly")}
                </span>
              </span>
            </Show>
          </>
        )}
      </For>
    </span>
  );
}

interface Gesture {
  kind: "drag" | "stroke" | "move";
  mark: VideoMark | null;
  start: VideoMarkPoint;
  last: VideoMarkPoint;
  index: number;
  moved: boolean;
}

/** The drawing canvas over the frame, the tools, and the note of the comment being written. */
export function VideoReviewLayer(props: {
  session: VideoReviewSession;
  video: HTMLVideoElement | undefined;
  playing: boolean;
  /** The full-screen player, which gets the keyboard while the review shows. */
  host: HTMLElement | undefined;
}) {
  const { t } = useText();
  const session = props.session;
  let layer: HTMLDivElement | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let note: HTMLTextAreaElement | undefined;
  let textInput: HTMLTextAreaElement | undefined;
  const [rect, setRect] = createSignal({ x: 0, y: 0, w: 0, h: 0 });
  // the text being typed, read back at once (Enter and the blur that follows must not add it twice)
  type TextEdit = { point: VideoMarkPoint; value: string };
  let typing: TextEdit | null = null;
  const [typed, setTyped] = createSignal(0);
  const textEdit = () => {
    typed();
    return typing;
  };
  const setTextEdit = (next: TextEdit | null) => {
    typing = next;
    setTyped((count) => count + 1);
  };
  let gesture: Gesture | null = null;
  let pending: { start: VideoMarkPoint; x: number; y: number; id: number } | null = null;
  let frameRequest = 0;

  const messages = {
    added: (count: number) => t("chat.videoReview.added", { count }),
    saved: t("chat.videoReview.saved"),
    refused: t("chat.videoReview.refused"),
  };

  /** The frame's box inside the player (the video is contain-fit), in CSS pixels. */
  const measure = () => {
    const video = props.video;
    if (!video || !layer) return;
    const box = video.getBoundingClientRect();
    const host = layer.getBoundingClientRect();
    const ratio = video.videoWidth > 0 && video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 16 / 9;
    let w = box.width;
    let h = w / ratio;
    if (h > box.height) {
      h = box.height;
      w = h * ratio;
    }
    setRect({ x: box.left - host.left + (box.width - w) / 2, y: box.top - host.top + (box.height - h) / 2, w, h });
  };

  const shownMarks = (): readonly VideoMark[] => {
    const draft = session.draft();
    if (props.playing) return [];
    if (draft) return draft.marks;
    return session.commentHere()?.video.marks ?? [];
  };

  const measureText = (mark: VideoMark) => {
    const ctx = canvas?.getContext("2d");
    return ctx ? measureTextMark(ctx, mark, rect().h) : { w: 0, h: 0 };
  };

  function draw(): void {
    frameRequest = 0;
    const ctx = canvas?.getContext("2d");
    const box = rect();
    if (!canvas || !ctx || box.w <= 0) return;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(box.w * ratio);
    const height = Math.round(box.h * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const video = props.video;
    const surface = {
      ctx,
      width: box.w,
      height: box.h,
      source: video,
      sourceWidth: video?.videoWidth,
      sourceHeight: video?.videoHeight,
    };
    const marks = shownMarks();
    paintMarks(surface, marks);
    if (gesture?.mark) paintMark(surface, gesture.mark);
    const selected = session.draft() ? marks[session.selectedMark()] : undefined;
    if (selected) {
      const bounds = markBounds(selected, box.w, box.h, measureText);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = MARK_COLORS[3];
      ctx.strokeRect(bounds.x - 4, bounds.y - 4, bounds.w + 8, bounds.h + 8);
      ctx.restore();
    }
  }

  const scheduleDraw = () => {
    if (!frameRequest) frameRequest = requestAnimationFrame(draw);
  };
  onCleanup(() => cancelAnimationFrame(frameRequest));

  createEffect(
    () => [rect(), shownMarks(), session.selectedMark(), props.playing] as const,
    () => scheduleDraw(),
  );

  const point = (event: PointerEvent): VideoMarkPoint => {
    const box = canvas?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return [0, 0];
    return [
      Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
      Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
    ];
  };

  const focusNote = () => requestAnimationFrame(() => note?.focus({ preventScroll: true }));
  createEffect(session.noteFocus, (count) => {
    if (count > 0) focusNote();
  });

  function begin(at: VideoMarkPoint, event: PointerEvent): void {
    const tool = session.tool();
    const draft = session.draft() ?? session.startDraft();
    const style = { color: session.color(), size: session.size() };
    if (tool === "select") {
      const box = rect();
      const index = markAt(draft.marks, at[0] * box.w, at[1] * box.h, box.w, box.h, measureText);
      session.setSelectedMark(index);
      gesture = index >= 0 ? { kind: "move", mark: null, start: at, last: at, index, moved: false } : null;
      return;
    }
    session.setSelectedMark(-1);
    if (tool === "text") {
      event.preventDefault();
      setTextEdit({ point: at, value: "" });
      return;
    }
    if (tool === "step") {
      session.addMark({ kind: "step", points: [at], ...style, step: nextStep(draft.marks) });
      return;
    }
    const mark: VideoMark = DRAGGED_KINDS.has(tool)
      ? {
          kind: tool,
          points: [at, at],
          ...style,
          ...(session.fill() && (tool === "rect" || tool === "ellipse") ? { fill: true } : {}),
        }
      : { kind: tool, points: [at], ...style };
    gesture = { kind: DRAGGED_KINDS.has(tool) ? "drag" : "stroke", mark, start: at, last: at, index: -1, moved: false };
    scheduleDraw();
  }

  function extend(event: PointerEvent): void {
    if (!gesture) return;
    const at = point(event);
    if (gesture.kind === "move") {
      const draft = session.draft();
      const mark = draft?.marks[gesture.index];
      if (!draft || !mark) return;
      const dx = at[0] - gesture.last[0];
      const dy = at[1] - gesture.last[1];
      if (dx === 0 && dy === 0) return;
      const next = draft.marks.map((item, index) => (index === gesture?.index ? movedMark(item, dx, dy) : item));
      if (!gesture.moved) {
        gesture.moved = true;
        session.changeMarks(() => next);
      } else session.replaceMarks(next);
      gesture.last = at;
      return;
    }
    const mark = gesture.mark;
    if (!mark) return;
    if (gesture.kind === "drag") mark.points = [gesture.start, at];
    else if (mark.kind === "highlight" && event.shiftKey) mark.points = [gesture.start, at];
    else {
      const box = rect();
      const samples = event.getCoalescedEvents?.() ?? [event];
      for (const sample of samples.length ? samples : [event]) {
        const next = point(sample);
        const last = mark.points[mark.points.length - 1] ?? next;
        if (Math.hypot((next[0] - last[0]) * box.w, (next[1] - last[1]) * box.h) >= 1.5) mark.points.push(next);
      }
    }
    scheduleDraw();
  }

  function finish(): void {
    const done = gesture;
    gesture = null;
    if (!done?.mark) {
      scheduleDraw();
      return;
    }
    const box = rect();
    const [a, b] = [done.mark.points[0], done.mark.points[done.mark.points.length - 1]];
    const span = a && b ? Math.hypot((b[0] - a[0]) * box.w, (b[1] - a[1]) * box.h) : 0;
    if (done.kind === "drag" && span < 3) {
      scheduleDraw();
      return;
    }
    // the keyboard stays on the frame, so QuickShotX's tool keys keep working; C or a click types the note
    session.addMark(done.mark);
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !canvas) return;
    canvas.setPointerCapture(event.pointerId);
    const at = point(event);
    if (!session.draft()) {
      // the second click of a doubled Add lands here: it must not start the video
      if (session.locked()) return;
      // a click plays or pauses; a drag on the frame starts a comment there with the current tool
      pending = { start: at, x: event.clientX, y: event.clientY, id: event.pointerId };
      return;
    }
    begin(at, event);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (pending && pending.id === event.pointerId) {
      if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < 4) return;
      const start = pending.start;
      pending = null;
      session.startDraft();
      begin(start, event);
    }
    extend(event);
  };
  const onPointerUp = (event: PointerEvent) => {
    if (pending && pending.id === event.pointerId) {
      pending = null;
      session.togglePlay();
      return;
    }
    finish();
  };

  function commitText(fromKey = false): void {
    const edit = textEdit();
    setTextEdit(null);
    if (!edit?.value.trim()) return;
    session.addMark({
      kind: "text",
      points: [edit.point],
      text: edit.value.replace(/\s+$/u, ""),
      color: session.color(),
      size: session.size(),
    });
    if (fromKey) props.host?.focus({ preventScroll: true });
  }

  function save(): void {
    if (textEdit()) commitText();
    session.save(messages);
    props.host?.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------------ keyboard

  const typingHere = (target: EventTarget | null) =>
    target instanceof HTMLElement &&
    Boolean(layer?.contains(target)) &&
    (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement);

  function onKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing) return;
    // Fork (docs/fork/FEATURES.md #192 "Video volume slider"): a volume slider focused with Tab keeps its
    // arrows; after a click or drag on it, ← → still step frames.
    if (isVolumeSliderKey(event)) return;
    const handled = () => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const command = isMac() ? event.metaKey : event.ctrlKey;
    // keys typed right after a Text click go to the new text, even before its field has the focus
    if (textEdit() && textInput && event.target !== textInput) {
      textInput.focus({ preventScroll: true });
      return;
    }
    if (typingHere(event.target)) {
      // ⌘Z in an empty note undoes the drawing (there is no typing to undo)
      if (event.target === note && command && event.key.toLowerCase() === "z" && !note.value) {
        handled();
        if (event.shiftKey) session.redo();
        else session.undo();
        return;
      }
      if (event.target === note) {
        if (event.key === "Enter" && !event.shiftKey) {
          handled();
          if (!event.repeat) save();
        } else if (event.key === "Escape") {
          handled();
          session.cancel();
          props.host?.focus({ preventScroll: true });
        }
      }
      return;
    }
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (command && key === "z") {
      handled();
      if (event.shiftKey) session.redo();
      else session.undo();
      return;
    }
    if (command && key === "Enter") {
      handled();
      if (!event.repeat) save();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const draft = session.draft();
    if (key === "Escape") {
      if (draft) {
        handled();
        session.cancel();
      }
      return;
    }
    if (key === " ") {
      handled();
      if (!event.repeat) session.togglePlay();
      return;
    }
    if (key === "ArrowLeft" || key === "ArrowRight") {
      handled();
      const direction = key === "ArrowLeft" ? -1 : 1;
      if (event.shiftKey) session.stepSeconds(direction);
      else session.stepFrames(direction);
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown") {
      handled();
      if (!event.repeat) session.openNext(key === "ArrowUp" ? -1 : 1);
      return;
    }
    if (key === "Enter") {
      handled();
      if (event.repeat || session.locked()) return;
      if (draft) save();
      else session.compose();
      return;
    }
    if (key === "c") {
      handled();
      if (event.repeat || session.locked()) return;
      session.compose();
      return;
    }
    if ((key === "Backspace" || key === "Delete") && draft) {
      handled();
      session.deleteSelectedMark();
      return;
    }
    // ⇧O sets the out point (O alone is QuickShotX's ellipse); I sets the in point, X clears the range
    if (key === "o" && event.shiftKey) {
      handled();
      session.markOut();
      return;
    }
    const tool = TOOLS.find((item) => item.key === key);
    if (tool) {
      handled();
      session.setTool(tool.tool);
      session.startDraft();
      return;
    }
    if (key === "f") {
      handled();
      session.toggleFill();
      return;
    }
    if (/^[1-5]$/u.test(key)) {
      handled();
      session.setColor(Number(key) - 1);
      return;
    }
    if (key === "i") {
      handled();
      session.markIn();
      return;
    }
    if (key === "x") {
      handled();
      session.clearRange();
    }
  }

  onSettled(() => {
    window.addEventListener("keydown", onKey, true);
    const video = props.video;
    const observer = new ResizeObserver(() => measure());
    if (video) observer.observe(video);
    window.addEventListener("resize", measure);
    measure();
    untrack(() => props.host)?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", measure);
      observer.disconnect();
    };
  });

  // Video events: exact frames after seeks and pauses; the timecode follows every frame while it plays.
  createEffect(
    () => props.video,
    (video) => {
      if (!video) return;
      session.loadFrameRate();
      session.syncFrame();
      let callback = 0;
      let previous: { time: number; presented: number } | null = null;
      const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
        session.measureFrame(metadata.mediaTime, metadata.presentedFrames, previous);
        previous = { time: metadata.mediaTime, presented: metadata.presentedFrames };
        if (!video.paused) session.syncFrame();
        callback = video.requestVideoFrameCallback(onFrame);
      };
      if ("requestVideoFrameCallback" in video) callback = video.requestVideoFrameCallback(onFrame);
      const seeked = () => session.onSeeked();
      const paused = () => session.onPause();
      const played = () => session.onPlay();
      const metadata = () => {
        measure();
        session.syncFrame();
      };
      video.addEventListener("seeked", seeked);
      video.addEventListener("pause", paused);
      video.addEventListener("play", played);
      video.addEventListener("loadedmetadata", metadata);
      return () => {
        if (callback && "cancelVideoFrameCallback" in video) video.cancelVideoFrameCallback(callback);
        video.removeEventListener("seeked", seeked);
        video.removeEventListener("pause", paused);
        video.removeEventListener("play", played);
        video.removeEventListener("loadedmetadata", metadata);
      };
    },
  );

  /** Where the note box goes: beside the drawing (right of it, else left), else the frame's lower right. */
  const notePlace = createMemo(() => {
    const box = rect();
    const draft = session.draft();
    const width = 300;
    const height = 176;
    const host = layer?.getBoundingClientRect();
    const maxX = (host?.width ?? box.x + box.w) - width - 12;
    const maxY = (host?.height ?? box.y + box.h) - height - 76;
    const marks = draft?.marks ?? [];
    if (marks.length === 0)
      return {
        x: Math.max(12, Math.min(maxX, box.x + box.w - width - 16)),
        y: Math.max(56, Math.min(maxY, box.y + box.h - height - 16)),
      };
    const bounds = marks.map((mark) => markBounds(mark, box.w, box.h, measureText));
    const left = Math.min(...bounds.map((item) => item.x)) + box.x;
    const right = Math.max(...bounds.map((item) => item.x + item.w)) + box.x;
    const top = Math.min(...bounds.map((item) => item.y)) + box.y;
    const x = right + 16 + width <= maxX + width ? right + 16 : left - width - 16;
    return { x: Math.max(12, Math.min(maxX, x)), y: Math.max(56, Math.min(maxY, top)) };
  });

  const textStyle = () => {
    const edit = textEdit();
    const box = rect();
    if (!edit) return {};
    return {
      left: `${box.x + edit.point[0] * box.w}px`,
      top: `${box.y + edit.point[1] * box.h}px`,
      "--video-review-text-size": `${textSize({ size: session.size() }, box.h)}px`,
      "--video-review-ink": markColor(session.color()),
    };
  };

  return (
    <div ref={layer} class="video-review-layer" data-composing={session.draft() ? "" : undefined}>
      <canvas
        ref={canvas}
        class="video-review-canvas"
        data-tool={session.draft() ? session.tool() : undefined}
        style={{
          left: `${rect().x}px`,
          top: `${rect().y}px`,
          width: `${rect().w}px`,
          height: `${rect().h}px`,
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          pending = null;
          gesture = null;
          scheduleDraw();
        }}
      />
      <Show when={textEdit()}>
        <Textarea
          class="video-review-text-input"
          rows={1}
          value={textEdit()?.value ?? ""}
          aria-label={t("chat.videoReview.tool.text")}
          placeholder={t("chat.videoReview.textPlaceholder")}
          style={textStyle()}
          ref={(element: HTMLTextAreaElement) => {
            textInput = element;
            requestAnimationFrame(() => element.focus({ preventScroll: true }));
          }}
          onValueChange={(value) => {
            if (typing) setTextEdit({ ...typing, value });
          }}
          onBlur={() => commitText()}
          onKeyDown={(event) => {
            if (event.isComposing) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              commitText(true);
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setTextEdit(null);
            }
          }}
        />
      </Show>
      <Show when={session.draft()}>
        {(draft) => (
          <>
            <div class="video-review-toolbar" role="toolbar" aria-label={t("chat.videoReview.tools")}>
              <For each={TOOLS}>
                {(item) => {
                  const Icon = item.icon;
                  return (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      type="button"
                      aria-label={toolLabel(t, item.tool)}
                      title={toolLabel(t, item.tool)}
                      aria-pressed={session.tool() === item.tool ? "true" : "false"}
                      onClick={() => session.setTool(item.tool)}
                    >
                      <Icon aria-hidden="true" />
                    </Button>
                  );
                }}
              </For>
              <span class="video-review-toolbar-gap" />
              <For each={MARK_COLORS}>
                {(_, index) => (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    type="button"
                    class="video-review-swatch"
                    style={{ "--video-review-swatch": markColor(index()) }}
                    aria-label={colorLabel(t, index())}
                    title={colorLabel(t, index())}
                    aria-pressed={session.color() === index() ? "true" : "false"}
                    onClick={() => session.setColor(index())}
                  />
                )}
              </For>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                class="video-review-fill"
                aria-label={t("chat.videoReview.fill")}
                title={t("chat.videoReview.fill")}
                aria-pressed={session.fill() ? "true" : "false"}
                onClick={() => session.toggleFill()}
              >
                <Square aria-hidden="true" />
              </Button>
              <span class="video-review-sizes" title={t("chat.videoReview.size")}>
                <For each={["S", "M", "L"]}>
                  {(label, index) => (
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      aria-label={`${t("chat.videoReview.size")} ${label}`}
                      aria-pressed={session.size() === index() ? "true" : "false"}
                      onClick={() => session.setSize(index())}
                    >
                      {label}
                    </Button>
                  )}
                </For>
              </span>
              <span class="video-review-toolbar-gap" />
              <Button
                variant="ghost"
                size="icon-sm"
                type="button"
                aria-label={t("chat.videoReview.undo")}
                title={t("chat.videoReview.undo")}
                disabled={session.history().undo.length === 0}
                onClick={() => session.undo()}
              >
                <Undo2 aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                type="button"
                aria-label={t("chat.videoReview.redo")}
                title={t("chat.videoReview.redo")}
                disabled={session.history().redo.length === 0}
                onClick={() => session.redo()}
              >
                <Redo2 aria-hidden="true" />
              </Button>
            </div>
            <section
              class="video-review-note"
              aria-label={t("chat.videoReview.noteLabel")}
              style={{ transform: `translate(${notePlace().x}px, ${notePlace().y}px)` }}
            >
              <header>
                <b>{videoTimecode(draft().frame, session.fps())}</b>
                <span>{t("chat.videoReview.frameNumber", { frame: draft().frame })}</span>
                <Show when={session.range()?.out != null && session.range()}>
                  {(range) => (
                    <span class="video-review-note-range">
                      {t("chat.videoReview.range", {
                        from: videoTimecode(range().in, session.fps()),
                        to: videoTimecode(range().out ?? range().in, session.fps()),
                      })}
                    </span>
                  )}
                </Show>
              </header>
              <Textarea
                ref={(element: HTMLTextAreaElement) => {
                  note = element;
                }}
                class="video-review-note-text"
                rows={2}
                value={draft().note}
                placeholder={t("chat.videoReview.notePlaceholder")}
                aria-label={t("chat.videoReview.notePlaceholder")}
                onValueChange={(value) => session.setNote(value)}
              />
              <footer>
                <span class="video-review-note-hint">{t("chat.videoReview.addHint")}</span>
                <Show when={draft().id}>
                  {(id) => (
                    <Button
                      variant="destructive-ghost"
                      size="sm"
                      type="button"
                      onClick={() => {
                        session.remove(id());
                        props.host?.focus({ preventScroll: true });
                      }}
                    >
                      {t("chat.videoReview.delete")}
                    </Button>
                  )}
                </Show>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={() => {
                    session.cancel();
                    props.host?.focus({ preventScroll: true });
                  }}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  type="button"
                  class="video-review-save"
                  disabled={!session.canSave()}
                  onClick={save}
                >
                  {draft().id ? t("chat.videoReview.save") : t("chat.videoReview.add")}
                </Button>
              </footer>
            </section>
          </>
        )}
      </Show>
      <For each={session.notice() ? [session.notice()] : []} keyed={(notice) => notice?.key ?? 0}>
        {(notice) => <output class="video-review-notice">{notice()?.text}</output>}
      </For>
    </div>
  );
}
