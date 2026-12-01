import {
  createChatVirtualizer,
  isDisjointListSwitch,
  nearRows,
} from "@openbot/ui/features/conversation/createChatVirtualizer";
import type { MessageContentBlock } from "@openbot/ui/features/conversation/DataTable";
import { MessageLink } from "@openbot/ui/features/conversation/RichMessageText";
import { createStagedBlocks, estimateBlock, type StagedBlocks } from "@openbot/ui/features/conversation/staged-blocks";
import { render } from "@solidjs/testing-library";
import { createRoot, For, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARRIVAL_WINDOW_MS, createArrivalClock } from "./features/conversation/arrival-clock";
import { chatOpeningLook } from "./features/conversation/chat-opening-look";

// Fork (docs/fork/FEATURES.md, "vanishing-text"): a long chat draws the rows next to its view ahead, in idle time,
// so a scroll the compositor runs while the page is busy shows rows instead of the empty chat background; rows a
// little out of view stay drawn; a long reply's blocks that are in view are built in that frame.

const ROW = 100;
const VIEW = 800;
const COUNT = 200;

async function settle(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) {
    await Promise.resolve();
    flush();
  }
}

describe("nearRows", () => {
  const rows = Array.from({ length: 50 }, (_, index) => ({ start: index * ROW, end: (index + 1) * ROW }));
  it("finds the rows that reach into the band around the view", () => {
    // View 2000-2800, one view above and below: 1200-3600.
    expect(nearRows(rows, 2000, VIEW, 1)).toEqual({ first: 12, last: 35 });
    expect(nearRows(rows, 2000, VIEW, 0)).toEqual({ first: 20, last: 27 });
  });
  it("stays inside the list at its ends", () => {
    expect(nearRows(rows, 0, VIEW, 2)).toEqual({ first: 0, last: 23 });
    expect(nearRows(rows, 4200, VIEW, 2)).toEqual({ first: 26, last: 49 });
  });
});

describe("isDisjointListSwitch", () => {
  const keys = (from: number, to: number, prefix = "m") =>
    Array.from({ length: to - from }, (_, i) => `${prefix}${from + i}`);
  it("takes another chat's rows for a switch", () => {
    expect(isDisjointListSwitch(keys(0, 40), keys(0, 30, "other"))).toBe(true);
    expect(isDisjointListSwitch([], keys(0, 3))).toBe(true);
  });
  it("does not take an older page plus a changed last row for a switch", () => {
    // An older page of 20 rows above, and the live row at the end left as the reply was stored.
    const before = [...keys(20, 60), "live"];
    const after = [...keys(0, 60), "reply"];
    expect(isDisjointListSwitch(before, after)).toBe(false);
  });
  it("does not take ten new rows at the end plus an older page for a switch", () => {
    expect(isDisjointListSwitch(keys(20, 60), keys(0, 70))).toBe(false);
  });
});

describe("a long chat draws the rows next to its view ahead", () => {
  let idle: IdleRequestCallback[] = [];
  let frames: FrameRequestCallback[] = [];
  beforeEach(() => {
    idle = [];
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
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
    vi.stubGlobal("requestIdleCallback", (run: IdleRequestCallback) => idle.push(run));
    vi.stubGlobal("cancelIdleCallback", () => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  /** Runs the frames, then the idle callbacks, until none are left. */
  async function runIdle(): Promise<void> {
    for (let turn = 0; turn < 60 && (idle.length > 0 || frames.length > 0); turn += 1) {
      for (const run of frames.splice(0)) run(performance.now());
      await settle();
      if (frames.length > 0) continue;
      for (const run of idle.splice(0)) run({ didTimeout: false, timeRemaining: () => 50 });
      await settle();
    }
  }

  async function chat(rowHeight = ROW) {
    const width = 400;
    let scroller: HTMLDivElement | undefined;
    let list: HTMLDivElement | undefined;
    let top = 0;
    let api: ReturnType<typeof createChatVirtualizer<HTMLDivElement, HTMLDivElement>> | undefined;
    render(() => {
      const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
        count: () => COUNT,
        getScrollElement: () => scroller ?? null,
        estimateSize: () => ROW,
        getItemKey: (index) => `row-${index}`,
        scrollMargin: () => 0,
        stickToLatest: () => false,
      });
      api = virtualizer;
      return (
        <div
          ref={(element) => {
            scroller = element;
            element.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width, height: VIEW });
            Object.defineProperty(element, "clientHeight", { get: () => VIEW });
            Object.defineProperty(element, "clientWidth", { get: () => width });
            Object.defineProperty(element, "offsetHeight", { get: () => VIEW });
            Object.defineProperty(element, "offsetWidth", { get: () => width });
            Object.defineProperty(element, "scrollHeight", { get: () => COUNT * ROW });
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
                    element.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width, height: rowHeight });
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
    const drawn = () =>
      [...(list?.querySelectorAll("[data-index]") ?? [])].map((row) => Number(row.getAttribute("data-index")));
    const scrollTo = async (offset: number) => {
      api?.scrollToOffset(offset);
      scroller?.dispatchEvent(new Event("scroll"));
      await settle();
    };
    return { drawn, scrollTo, jumpToStart: () => api?.jumpToStart(), top: () => top };
  }

  it("draws the rows one view above and below once the page is idle, not in the scroll's own task", async () => {
    const { drawn, scrollTo } = await chat();
    await scrollTo(10_000);
    await runIdle();
    // View: rows 100-107. One view (8 rows) above and below are drawn after idle time.
    const rows = drawn();
    expect(Math.min(...rows)).toBeLessThanOrEqual(92);
    expect(Math.max(...rows)).toBeGreaterThanOrEqual(115);
    // Never more than the keep band (two views each side).
    expect(Math.min(...rows)).toBeGreaterThanOrEqual(84);
    expect(Math.max(...rows)).toBeLessThanOrEqual(124);
  });

  it("keeps the rows drawn ahead when the reader scrolls a little, so they are not built again", async () => {
    const { drawn, scrollTo } = await chat();
    await scrollTo(10_000);
    await runIdle();
    expect(drawn()).toContain(115);
    // Up by a view: row 115 is now two views below the view's top, still in the keep band.
    await scrollTo(9_200);
    expect(drawn()).toContain(115);
    expect(drawn()).toContain(92);
  });

  it("Home far below the start draws the first rows in the key's own task, then moves the view there", async () => {
    const { drawn, scrollTo, jumpToStart, top } = await chat();
    await scrollTo(10_000);
    expect(jumpToStart()).toBe(true);
    // No settle: the frame after the key already has them.
    for (let index = 0; index < 8; index += 1) expect(drawn()).toContain(index);
    expect(top()).toBe(0);
  });

  it("Home near the start is left to the browser", async () => {
    const { scrollTo, jumpToStart } = await chat();
    await scrollTo(1_000);
    expect(jumpToStart()).toBe(false);
  });

  it("a jump far away draws the rows in view at once, the ones ahead later", async () => {
    const { drawn, scrollTo } = await chat();
    await scrollTo(5_000);
    const now = drawn();
    for (let index = 50; index < 58; index += 1) expect(now).toContain(index);
    expect(Math.max(...now)).toBeLessThan(66);
    await runIdle();
    expect(Math.max(...drawn())).toBeGreaterThanOrEqual(65);
  });
});

describe("a long reply's blocks that are in view are built in that frame", () => {
  const text = (characters: number): MessageContentBlock => ({ type: "text", text: "word ".repeat(characters / 5) });
  function staged(inView: () => number) {
    const frames: (() => void)[] = [];
    let result: StagedBlocks | undefined;
    const blocks = Array.from({ length: 30 }, () => text(1_500));
    const dispose = createRoot((dispose) => {
      result = createStagedBlocks(() => blocks, {
        enabled: true,
        estimate: estimateBlock,
        viewHeight: () => 900,
        firstViews: 0,
        restInView: inView,
        requestFrame: (run) => frames.push(run),
        cancelFrame: () => undefined,
      });
      return dispose;
    });
    if (!result) throw new Error("not created");
    return { stage: result, frames, dispose };
  }

  it("builds a frame's budget while the rest is out of view", () => {
    const { stage, frames, dispose } = staged(() => 0);
    frames.shift()?.();
    flush();
    // 3,000 characters a frame: two blocks of 1,500.
    expect(stage.count()).toBe(2);
    dispose();
  });

  it("builds what fills the part in view when the rest shows (no empty spacer on screen)", () => {
    const { stage, frames, dispose } = staged(() => 900);
    frames.shift()?.();
    flush();
    const shown = stage.count();
    const height = Array.from({ length: shown }, () => estimateBlock(text(1_500)).height).reduce((a, b) => a + b, 0);
    expect(height).toBeGreaterThanOrEqual(900);
    dispose();
  });
});

describe("a row plays its arrival only when drawn as it arrives", () => {
  it("a row drawn as it arrives is fresh; one drawn later (scrolled to) is not", () => {
    let now = 1_000;
    const clock = createArrivalClock(() => now);
    clock.note(["old-1", "old-2"]);
    now += 60_000;
    clock.note(["old-1", "old-2", "reply"]);
    // Drawn in the same frame: plays its arrival.
    expect(clock.isFresh("reply")).toBe(true);
    // A row not listed yet (drawn in the flush that lists it) counts as arriving.
    expect(clock.isFresh("brand-new")).toBe(true);
    // The reader scrolls to the reply that arrived out of view 5 s ago: drawn at once, no fade from 0.
    now += 5_000;
    expect(clock.isFresh("reply")).toBe(false);
    expect(clock.isFresh("old-1")).toBe(false);
  });
  it("keeps the arrival for the window, under a busy page", () => {
    let now = 0;
    const clock = createArrivalClock(() => now);
    clock.note(["reply"]);
    now += ARRIVAL_WINDOW_MS - 1;
    expect(clock.isFresh("reply")).toBe(true);
  });
});

describe("a link's favicon still loading does not keep an opening chat hidden", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });
  it("the opening look is ready while the favicon of a link in view is on its way", () => {
    const { container, getByRole } = render(() => (
      <MessageLink url="https://example.com/notes/1" favicon onOpenLink={() => undefined}>
        the note
      </MessageLink>
    ));
    expect(getByRole("link", { name: "the note" })).toBeTruthy();
    // Everything sits in the view, and no picture has loaded yet.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 20, width: 400, height: 40 }),
    );
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
    const scroller = document.createElement("div");
    scroller.append(container);
    document.body.append(scroller);
    expect(chatOpeningLook(scroller, scroller.children)).toBeDefined();
  });
});
