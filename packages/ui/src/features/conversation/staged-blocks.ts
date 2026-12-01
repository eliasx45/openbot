import { chatPreviewKind } from "@openbot/contracts/chat-preview";
import { createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { MessageContentBlock } from "./DataTable";

/**
 * Fork (docs/fork/FEATURES.md, perf-streaming): a long reply that arrives whole (every Claude reply, and every
 * reply in the "natural" response style) used to build all of its blocks in the frame it arrived: tables, code,
 * charts and text, 60-70 ms for a reply with two tables, code and two diagrams (8 lost frames at 120 Hz). Such a
 * reply opens at its start, so only its first screen shows in that frame. It now builds the blocks that fill
 * about one screen in that frame and the rest in the next frames, a few per frame, below the view. A spacer with
 * the estimated height of the blocks still to come keeps the reply's height close to its final height from the
 * first frame, so the chat places it the same way (at its start) and the scroll bar barely moves.
 */

export interface BlockEstimate {
  /** Rough build cost (about characters of rendered content). */
  cost: number;
  /** Rough height in px at a usual chat width. */
  height: number;
}

/** Characters per line of reply text at a usual chat width (low, so the height errs on the tall side). */
const CHARACTERS_PER_LINE = 90;
const TEXT_LINE_PX = 26;
const PARAGRAPH_GAP_PX = 16;
const TABLE_ROW_PX = 42;
const TABLE_CHROME_PX = 64;
const CODE_LINE_PX = 20;
const CODE_CHROME_PX = 64;
const CODE_MAX_LINES = 40;
const PREVIEW_PX = 320;
const PREVIEW_COST = 2_000;
const CELL_COST = 40;

export function estimateBlock(block: MessageContentBlock): BlockEstimate {
  switch (block.type) {
    case "text": {
      let lines = 0;
      let paragraphs = 0;
      for (const paragraph of block.text.split(/\n{2,}/u)) {
        if (!paragraph.trim()) continue;
        paragraphs += 1;
        for (const line of paragraph.split("\n")) lines += Math.max(1, Math.ceil(line.length / CHARACTERS_PER_LINE));
      }
      return { cost: block.text.length, height: lines * TEXT_LINE_PX + paragraphs * PARAGRAPH_GAP_PX };
    }
    case "table":
    case "comparison-table": {
      const cells = (block.rows.length + 1) * Math.max(1, block.headers.length);
      return { cost: cells * CELL_COST, height: (block.rows.length + 1) * TABLE_ROW_PX + TABLE_CHROME_PX };
    }
    case "code": {
      if (chatPreviewKind(block.language)) return { cost: PREVIEW_COST, height: PREVIEW_PX };
      const lines = block.code.split("\n").length;
      return { cost: block.code.length, height: Math.min(lines, CODE_MAX_LINES) * CODE_LINE_PX + CODE_CHROME_PX };
    }
    default:
      return { cost: 0, height: 0 };
  }
}

export interface StagedBlocksOptions<T> {
  /** Decided once, when the reply's row is built. */
  enabled: boolean;
  estimate: (block: T) => BlockEstimate;
  /** The height of the chat's view, px. */
  viewHeight: () => number;
  /**
   * How many views the first frame fills (default `STAGE_FIRST_VIEWS`). 0 when the chat slides the reply in from
   * below: its first frame draws the rows where they were, so the reply is out of view there and builds from the
   * next frame on, while it slides in.
   */
  firstViews?: number;
  /**
   * Fork (vanishing-text): how many px of the blocks still to come are in the chat's view now (the spacer's part
   * in view). A frame with some in view builds the blocks that fill it, not just a frame's budget: a reply that
   * the chat placed in view without a slide, or that slid in while the page was busy, showed its empty spacer
   * and its text appeared a few blocks per frame.
   */
  restInView?: () => number;
  /** Runs once every block is built (in a microtask when the reply is not staged). */
  onDone?: () => void;
  requestFrame?: (run: () => void) => number;
  cancelFrame?: (frame: number) => void;
}

/** Staging only pays for a reply at least this many views tall (a shorter one is cheap and may fit). */
export const STAGE_MIN_VIEWS = 2;
/** The first frame builds blocks until they fill this many views. */
export const STAGE_FIRST_VIEWS = 1;
/** Build cost per following frame (about 4-6 ms of work). */
export const STAGE_FRAME_COST = 3_000;

export interface StagedBlocks {
  /** How many of the blocks to build now (Infinity: all). */
  count: () => number;
  /** Estimated height of the blocks not built yet, px (0 when all are built). */
  restHeight: () => number;
}

export function createStagedBlocks<T>(blocks: () => readonly T[], options: StagedBlocksOptions<T>): StagedBlocks {
  const requestFrame = options.requestFrame ?? ((run) => requestAnimationFrame(run));
  const cancelFrame = options.cancelFrame ?? ((frame) => cancelAnimationFrame(frame));
  const initial = options.enabled ? untrack(blocks) : [];
  const estimates = initial.map(options.estimate);
  const total = estimates.reduce((sum, estimate) => sum + estimate.height, 0);
  const view = options.enabled ? Math.max(1, untrack(options.viewHeight)) : 1;
  let first = Number.POSITIVE_INFINITY;
  if (options.enabled && initial.length > 1 && total >= view * STAGE_MIN_VIEWS) {
    let height = 0;
    first = 0;
    const fill = view * (options.firstViews ?? STAGE_FIRST_VIEWS);
    while (first < initial.length && height < fill) {
      height += estimates[first]?.height ?? 0;
      first += 1;
    }
    if (first >= initial.length) first = Number.POSITIVE_INFINITY;
  }
  const [count, setCount] = createSignal(first);
  let frame: number | undefined;
  const step = () => {
    frame = undefined;
    const list = untrack(blocks);
    let next = untrack(count);
    let cost = 0;
    let inView = options.restInView?.() ?? 0;
    while (next < list.length) {
      const block = list[next];
      const estimate = block === undefined ? { cost: 0, height: 0 } : options.estimate(block);
      if (inView <= 0 && cost > 0 && cost + estimate.cost > STAGE_FRAME_COST) break;
      inView -= estimate.height;
      cost += estimate.cost;
      next += 1;
    }
    if (next >= list.length) {
      setCount(Number.POSITIVE_INFINITY);
      options.onDone?.();
      return;
    }
    setCount(next);
    frame = requestFrame(step);
  };
  let disposed = false;
  if (Number.isFinite(first)) frame = requestFrame(step);
  // Not in the owner's own scope (Solid forbids writes there): right after it.
  else if (options.onDone) {
    const done = options.onDone;
    queueMicrotask(() => {
      if (!disposed) done();
    });
  }
  onCleanup(() => {
    disposed = true;
    if (frame !== undefined) cancelFrame(frame);
    frame = undefined;
  });
  const restHeight = createMemo(() => {
    const shown = count();
    if (!Number.isFinite(shown)) return 0;
    let height = 0;
    const list = blocks();
    for (let index = shown; index < list.length; index += 1) {
      const block = list[index];
      if (block !== undefined) height += options.estimate(block).height;
    }
    return Math.round(height);
  });
  return { count, restHeight };
}

/** Fork (vanishing-text): how many px of `element` are inside the window's view now (0 when none or not drawn). */
export function partInView(element: Element | undefined): number {
  if (!element?.isConnected) return 0;
  const rect = element.getBoundingClientRect();
  return Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
}
