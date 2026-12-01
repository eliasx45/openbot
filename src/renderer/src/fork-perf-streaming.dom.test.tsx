import { createChatVirtualizer } from "@openbot/ui/features/conversation/createChatVirtualizer";
import type { MessageContentBlock } from "@openbot/ui/features/conversation/DataTable";
import { isPlainInlineText } from "@openbot/ui/features/conversation/MessageRendering";
import {
  createStagedBlocks,
  estimateBlock,
  STAGE_FRAME_COST,
  type StagedBlocks,
} from "@openbot/ui/features/conversation/staged-blocks";
import { render } from "@solidjs/testing-library";
import { createRoot, createSignal, For, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fork (docs/fork/FEATURES.md, perf-streaming): a long reply that arrives whole builds over a few frames, plain
// table cells skip the Markdown path, and a growth slide keeps the rows it shows above the view drawn.

const text = (characters: number): MessageContentBlock => ({ type: "text", text: "word ".repeat(characters / 5) });
const table = (rows: number): MessageContentBlock => ({
  type: "table",
  headers: ["A", "B", "C", "D", "E", "F", "G"],
  alignments: ["left", "left", "left", "left", "left", "left", "left"],
  rows: Array.from({ length: rows }, () => ["a", "b", "c", "d", "e", "f", "g"]),
});
const code = (lines: number, language = "ts"): MessageContentBlock => ({
  type: "code",
  language,
  code: Array.from({ length: lines }, (_, line) => `const x${line} = ${line};`).join("\n"),
});

/** A reply like the fake provider's: text, two tables, code, an HTML chart and two diagrams. */
function longReply(): MessageContentBlock[] {
  return [
    text(600),
    table(17),
    text(200),
    code(16),
    text(300),
    code(30, "mermaid"),
    text(400),
    code(8, "html"),
    text(200),
    table(17),
    code(20, "mermaid"),
    text(500),
    code(12),
    text(300),
  ];
}

function staged(blocks: MessageContentBlock[], enabled: boolean, firstViews?: number) {
  const frames: (() => void)[] = [];
  let done = 0;
  let result: StagedBlocks | undefined;
  const dispose = createRoot((dispose) => {
    result = createStagedBlocks(() => blocks, {
      enabled,
      estimate: estimateBlock,
      viewHeight: () => 900,
      ...(firstViews === undefined ? {} : { firstViews }),
      onDone: () => {
        done += 1;
      },
      requestFrame: (run) => frames.push(run),
      cancelFrame: () => undefined,
    });
    return dispose;
  });
  if (!result) throw new Error("not created");
  return { stage: result, frames, done: () => done, dispose };
}

describe("a long reply that arrives whole builds over a few frames", () => {
  it("builds what fills the view first, then a few blocks per frame, then all", () => {
    const blocks = longReply();
    const { stage, frames, done } = staged(blocks, true);
    const first = stage.count();
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(blocks.length);
    expect(stage.restHeight()).toBeGreaterThan(0);
    let shown = first;
    let steps = 0;
    while (frames.length > 0) {
      frames.shift()?.();
      flush();
      steps += 1;
      const now = stage.count();
      if (Number.isFinite(now)) {
        // Each frame adds at least one block and stays within the frame budget unless one block is bigger.
        const added = blocks.slice(shown, now);
        expect(added.length).toBeGreaterThan(0);
        const cost = added.reduce((sum, block) => sum + estimateBlock(block).cost, 0);
        if (added.length > 1) expect(cost).toBeLessThanOrEqual(STAGE_FRAME_COST);
        shown = now;
      }
    }
    expect(stage.count()).toBe(Number.POSITIVE_INFINITY);
    expect(stage.restHeight()).toBe(0);
    expect(steps).toBeGreaterThan(2);
    expect(done()).toBe(1);
  });

  it("builds nothing in the first frame when the reply slides in from below", () => {
    const { stage, frames } = staged(longReply(), true, 0);
    expect(stage.count()).toBe(0);
    // The spacer holds about the whole reply's height, so the chat places it at its start.
    expect(stage.restHeight()).toBeGreaterThan(2 * 900);
    expect(frames).toHaveLength(1);
  });

  it("builds a short reply, a reply that streamed, or a reopened chat at once", async () => {
    const short = staged([text(300), table(3)], true);
    expect(short.stage.count()).toBe(Number.POSITIVE_INFINITY);
    expect(short.frames).toHaveLength(0);
    await Promise.resolve();
    expect(short.done()).toBe(1);
    const off = staged(longReply(), false);
    expect(off.stage.count()).toBe(Number.POSITIVE_INFINITY);
    expect(off.stage.restHeight()).toBe(0);
    expect(off.frames).toHaveLength(0);
    await Promise.resolve();
    expect(off.done()).toBe(1);
  });

  it("estimates tables, code, diagrams and text by their size", () => {
    expect(estimateBlock(table(17)).height).toBeGreaterThan(estimateBlock(table(3)).height);
    expect(estimateBlock(code(30, "mermaid")).height).toBe(estimateBlock(code(3, "mermaid")).height);
    expect(estimateBlock(code(200)).height).toBe(estimateBlock(code(40)).height);
    expect(estimateBlock(text(1000)).height).toBeGreaterThan(estimateBlock(text(100)).height);
  });
});

describe("plain table cells skip the Markdown path", () => {
  it("takes words, numbers, emoji and simple punctuation as plain", () => {
    for (const cell of ["Atlas", "🆕 new", "796 ms", "50%", "a, b; c", "Grüße", "👨‍👩‍👧 family", "❤️ ok", ""]) {
      expect(isPlainInlineText(cell), cell).toBe(true);
    }
  });

  it("leaves anything Markdown, links, files, tags, math or chips act on to the Markdown path", () => {
    for (const cell of [
      "`deploy-22`",
      "[PR #369](https://example.com/pr/1)",
      "https://example.com",
      "notes.md",
      "src/main.ts",
      "@Atlas",
      "#release",
      "**bold**",
      "_em_",
      "$x^2$",
      "a < b",
      "AT&T",
      "[term](term:x)",
      "1.5 s",
      "a\\|b",
    ]) {
      expect(isPlainInlineText(cell), cell).toBe(false);
    }
  });
});

const ROW = 100;
const VIEW = 800;

async function settle(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) {
    await Promise.resolve();
    flush();
  }
}

describe("a growth slide keeps the rows it shows above the view drawn", () => {
  beforeEach(() => {
    class SizeObserver implements ResizeObserver {
      callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        const { height, width } = target.getBoundingClientRect();
        const box: ResizeObserverSize = { blockSize: height, inlineSize: width };
        const entry: ResizeObserverEntry = {
          target,
          contentRect: DOMRect.fromRect({ width, height }),
          borderBoxSize: [box],
          contentBoxSize: [box],
          devicePixelContentBoxSize: [],
        };
        queueMicrotask(() => this.callback([entry], this));
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", SizeObserver);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  async function scrolledDown(slide: number): Promise<number[]> {
    const [below, setBelow] = createSignal(0);
    let scroller: HTMLDivElement | undefined;
    let list: HTMLDivElement | undefined;
    let top = 0;
    let api: ReturnType<typeof createChatVirtualizer<HTMLDivElement, HTMLDivElement>> | undefined;
    render(() => {
      const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
        count: () => 60,
        getScrollElement: () => scroller ?? null,
        estimateSize: () => ROW,
        getItemKey: (index) => `row-${index}`,
        scrollMargin: () => 0,
        stickToLatest: () => false,
        drawnBelowBy: below,
      });
      api = virtualizer;
      return (
        <div
          ref={(element) => {
            scroller = element;
            Object.defineProperty(element, "clientHeight", { get: () => VIEW });
            Object.defineProperty(element, "clientWidth", { get: () => 400 });
            Object.defineProperty(element, "scrollHeight", { get: () => 60 * ROW });
            Object.defineProperty(element, "scrollTop", {
              get: () => top,
              set: (value: number) => {
                top = value;
              },
            });
            Object.defineProperty(element, "scrollTo", {
              value: (options: ScrollToOptions) => {
                top = options.top ?? top;
              },
            });
          }}
        >
          <div ref={(element) => (list = element)} style={{ height: `${virtualizer.getTotalSize()}px` }}>
            <For each={virtualizer.getVirtualItems()}>
              {(item) => (
                <div
                  data-index={item.index}
                  ref={(element) => {
                    element.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 400, height: ROW });
                    virtualizer.measureElement(element);
                  }}
                />
              )}
            </For>
          </div>
        </div>
      );
    });
    await settle();
    api?.scrollToOffset(2400);
    scroller?.dispatchEvent(new Event("scroll"));
    await settle();
    // A reply placed at its start moves the view 600 px down; a growth slide draws the rows 600 px below their place.
    if (slide > 0) setBelow(slide);
    api?.scrollToOffset(3000);
    if (slide > 0) api?.redrawRows();
    scroller?.dispatchEvent(new Event("scroll"));
    await settle();
    return [...(list?.querySelectorAll("[data-index]") ?? [])].map((row) => Number(row.getAttribute("data-index")));
  }

  it("keeps the rows that the slide shows above the view drawn", async () => {
    const drawn = await scrolledDown(600);
    // The view's top (3000) minus the slide (600): row 24 on are on screen.
    expect(Math.min(...drawn)).toBeLessThanOrEqual(24);
  });

  it("keeps them without a slide too: rows drawn a view above stay drawn (vanishing-text keep band)", async () => {
    // Before the keep band the rows above were dropped here (a blank gap while sliding without `drawnBelowBy`).
    const drawn = await scrolledDown(0);
    expect(Math.min(...drawn)).toBeLessThanOrEqual(24);
  });
});
