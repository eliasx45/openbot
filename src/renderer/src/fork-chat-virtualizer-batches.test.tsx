import {
  type ChatRowSizeCache,
  chatHistoryBoundaryReached,
  createChatRowSizeCache,
  createChatVirtualizer,
} from "@openbot/ui/features/conversation/createChatVirtualizer";
import { render } from "@solidjs/testing-library";
import { createSignal, For, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fork (docs/fork/FEATURES.md, "Long chats are always virtual"): a long chat draws only the rows around the view, the
// rows in view at once and the rest in later frames, and keeps the rows in view in place when an older
// page arrives above them.

const ROW = 100;
const VIEW = 600;

let frames: FrameRequestCallback[] = [];

function nextFrame(frameStart = performance.now()): void {
  const due = frames;
  frames = [];
  for (const callback of due) callback(frameStart);
  flush();
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve();
    flush();
  }
}

function fakeScroller(scroller: HTMLDivElement, list: () => HTMLElement | undefined): void {
  let top = 0;
  const max = () => Math.max(0, Number.parseFloat(list()?.style.height ?? "0") - VIEW);
  const write = (value: number) => {
    top = Math.max(0, Math.min(value, max()));
    scroller.dispatchEvent(new Event("scroll"));
  };
  Object.defineProperty(scroller, "clientHeight", { get: () => VIEW });
  Object.defineProperty(scroller, "clientWidth", { get: () => 400 });
  Object.defineProperty(scroller, "scrollHeight", { get: () => max() + VIEW });
  Object.defineProperty(scroller, "scrollTop", { get: () => top, set: write });
  Object.defineProperty(scroller, "scrollTo", { value: (options: ScrollToOptions) => write(options.top ?? top) });
}

function mountChat(initialCount: number, firstKey: number) {
  const [count, setCount] = createSignal(initialCount);
  const [first, setFirst] = createSignal(firstKey);
  let scroller: HTMLDivElement | undefined;
  let list: HTMLDivElement | undefined;
  const view = render(() => {
    const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
      count,
      getScrollElement: () => scroller ?? null,
      estimateSize: () => ROW,
      getItemKey: (index) => `message-${first() + index}`,
      scrollMargin: () => 0,
      stickToLatest: () => false,
    });
    return (
      <div
        ref={(element) => {
          scroller = element;
          fakeScroller(element, () => list);
        }}
      >
        <div ref={(element) => (list = element)} style={{ height: `${virtualizer.getTotalSize()}px` }}>
          <For each={virtualizer.getVirtualItems()}>
            {(item) => <div data-key={String(item.key)} data-index={item.index} ref={virtualizer.measureElement} />}
          </For>
        </div>
      </div>
    );
  });
  const drawn = () => [...view.container.querySelectorAll<HTMLElement>("[data-key]")].map((row) => row.dataset.key);
  return {
    drawn,
    scroller: () => {
      if (!scroller) throw new Error("The chat has no scroller.");
      return scroller;
    },
    prepend: (rows: number) => {
      setFirst((value) => value - rows);
      setCount((value) => value + rows);
      flush();
    },
  };
}

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a long chat", () => {
  it("draws only the rows around the view, the ones in view first", async () => {
    const chat = mountChat(300, 1000);
    await settle();
    chat.scroller().scrollTop = 20_000;
    await settle();
    const inView = Array.from({ length: VIEW / ROW }, (_, offset) => `message-${1200 + offset}`);
    expect(chat.drawn()).toEqual(inView);

    nextFrame();
    await settle();
    expect(chat.drawn()).toContain("message-1199");
    expect(chat.drawn().length).toBeLessThanOrEqual(inView.length + 2);
  });

  it("keeps the rows in view in place when an older page arrives above them", async () => {
    const chat = mountChat(300, 1000);
    await settle();
    chat.scroller().scrollTop = 20_000;
    await settle();
    nextFrame();
    await settle();
    const before = chat.drawn();

    chat.prepend(50);
    await settle();

    expect(chat.scroller().scrollTop).toBe(20_000 + 50 * ROW);
    expect(chat.drawn()).toEqual(before);
  });

  it("draws an older page only as the reader scrolls into it, a few rows at a time", async () => {
    const chat = mountChat(300, 1000);
    await settle();
    chat.scroller().scrollTop = 1_000;
    await settle();
    chat.prepend(50);
    await settle();
    chat.scroller().scrollTop = 2_000;
    await settle();
    expect(chat.drawn().length).toBeLessThanOrEqual(VIEW / ROW + 3);
    expect(chat.drawn()).toContain("message-970");
  });

  // Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): the frame after the click shows
  // the switched-to chat's rows where they stay, so they are drawn and measured in the switch's own task.
  it("draws and measures every row in view of a switched-to chat in the switch's task, at its latest", async () => {
    const [chatName, setChatName] = createSignal("alpha");
    const [count, setCount] = createSignal(20);
    const [opening, setOpening] = createSignal(false);
    const opened: number[] = [];
    let scroller: HTMLDivElement | undefined;
    let list: HTMLDivElement | undefined;
    const realHeight = 150;

    const view = render(() => {
      const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
        count,
        getScrollElement: () => scroller ?? null,
        estimateSize: () => ROW,
        getItemKey: (index) => `${chatName()}-${index}`,
        scrollMargin: () => 0,
        stickToLatest: () => true,
        opening,
        openedAt: () => opened.push(scroller?.scrollTop ?? -1),
      });
      return (
        <div
          ref={(element) => {
            scroller = element;
            fakeScroller(element, () => list);
          }}
        >
          <div ref={(element) => (list = element)} style={{ height: `${virtualizer.getTotalSize()}px` }}>
            <For each={virtualizer.getVirtualItems()}>
              {(item) => (
                <div
                  data-key={String(item.key)}
                  data-index={item.index}
                  ref={(element) => {
                    element.getBoundingClientRect = () =>
                      DOMRect.fromRect({ x: 0, y: 0, width: 400, height: realHeight });
                    virtualizer.measureElement(element);
                  }}
                />
              )}
            </For>
          </div>
        </div>
      );
    });
    const drawn = () => [...view.container.querySelectorAll<HTMLElement>("[data-key]")].map((row) => row.dataset.key);
    await settle();
    nextFrame();
    await settle();
    opened.length = 0;

    // Switching from a 20-row chat to a 200-row chat: no frame runs in between.
    setOpening(true);
    setChatName("beta");
    setCount(200);
    flush();
    await settle();

    const bottom = Number.parseFloat(list?.style.height ?? "0") - VIEW;
    expect(scroller?.scrollTop).toBe(bottom);
    expect(opened).toEqual([bottom]);
    const inView = Array.from({ length: VIEW / realHeight }, (_, offset) => `beta-${200 - VIEW / realHeight + offset}`);
    for (const key of inView) expect(drawn()).toContain(key);
    // The rows in view were measured at their real height (not the estimate) before any frame.
    expect(bottom + VIEW).toBeGreaterThanOrEqual((200 - inView.length) * ROW + inView.length * realHeight);
  });

  // Fork (docs/fork/FEATURES.md #165): a chat left higher up opens there as fast as one at its latest.
  it("opens a switched-to chat at its remembered row, its rows in view drawn at their known heights in the same task", async () => {
    const sizeCache: ChatRowSizeCache = createChatRowSizeCache(1024);
    const height = (index: number) => 150 + (index % 3) * 50;
    for (let index = 0; index < 200; index += 1) sizeCache.set(`beta-${index}`, 400, height(index));
    const [chatName, setChatName] = createSignal("alpha");
    const [count, setCount] = createSignal(20);
    let openAt: { index: number; offset: number } | undefined;
    const opened: number[] = [];
    let scroller: HTMLDivElement | undefined;
    let list: HTMLDivElement | undefined;

    const view = render(() => {
      const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
        count,
        getScrollElement: () => scroller ?? null,
        estimateSize: () => ROW,
        getItemKey: (index) => `${chatName()}-${index}`,
        scrollMargin: () => 0,
        sizeCache,
        stickToLatest: () => openAt === undefined,
        opening: () => true,
        openAt: () => openAt,
        openedAt: () => opened.push(scroller?.scrollTop ?? -1),
      });
      return (
        <div
          ref={(element) => {
            scroller = element;
            fakeScroller(element, () => list);
          }}
        >
          <div ref={(element) => (list = element)} style={{ height: `${virtualizer.getTotalSize()}px` }}>
            <For each={virtualizer.getVirtualItems()}>
              {(item) => <div data-key={String(item.key)} data-index={item.index} ref={virtualizer.measureElement} />}
            </For>
          </div>
        </div>
      );
    });
    const drawn = () => [...view.container.querySelectorAll<HTMLElement>("[data-key]")].map((row) => row.dataset.key);
    await settle();
    nextFrame();
    nextFrame(performance.now() - 25);
    await settle();
    opened.length = 0;

    // Beta was left 30 px into its row 120: the switch draws the rows of that view, no frame in between.
    openAt = { index: 120, offset: 30 };
    setChatName("beta");
    setCount(200);
    flush();
    await settle();

    let start = 0;
    for (let index = 0; index < 120; index += 1) start += height(index);
    const top = start + 30;
    const inView: string[] = [];
    for (let index = 0, rowTop = 0; index < 200; rowTop += height(index), index += 1) {
      if (rowTop + height(index) > top && rowTop < top + VIEW) inView.push(`beta-${index}`);
    }
    expect(scroller?.scrollTop).toBe(top);
    expect(opened).toEqual([top]);
    expect(drawn()).toEqual(inView);
  });

  it("opens a switched-to chat at its latest, its rows in view drawn, when its remembered row is not loaded", async () => {
    const [chatName, setChatName] = createSignal("alpha");
    const [count, setCount] = createSignal(20);
    const opened: number[] = [];
    let scroller: HTMLDivElement | undefined;
    let list: HTMLDivElement | undefined;
    const view = render(() => {
      const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
        count,
        getScrollElement: () => scroller ?? null,
        estimateSize: () => ROW,
        getItemKey: (index) => `${chatName()}-${index}`,
        scrollMargin: () => 0,
        stickToLatest: () => true,
        opening: () => true,
        openAt: () => undefined,
        openedAt: () => opened.push(1),
      });
      return (
        <div
          ref={(element) => {
            scroller = element;
            fakeScroller(element, () => list);
          }}
        >
          <div ref={(element) => (list = element)} style={{ height: `${virtualizer.getTotalSize()}px` }}>
            <For each={virtualizer.getVirtualItems()}>
              {(item) => <div data-key={String(item.key)} data-index={item.index} ref={virtualizer.measureElement} />}
            </For>
          </div>
        </div>
      );
    });
    const drawn = () => [...view.container.querySelectorAll<HTMLElement>("[data-key]")].map((row) => row.dataset.key);
    await settle();
    opened.length = 0;
    setChatName("beta");
    setCount(200);
    flush();
    await settle();
    expect(drawn()).toEqual(Array.from({ length: VIEW / ROW }, (_, offset) => `beta-${194 + offset}`));
    expect(opened).toEqual([1]);
  });

  it("reuses cached row heights across remounts at the same width", async () => {
    const sizeCache: ChatRowSizeCache = createChatRowSizeCache(32);
    sizeCache.set("chat-0", 400, 220);
    sizeCache.set("chat-1", 400, 180);
    sizeCache.set("chat-2", 400, 260);
    let scroller: HTMLDivElement | undefined;
    let list: HTMLDivElement | undefined;
    let totalSize = () => 0;

    render(() => {
      const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
        count: () => 3,
        getScrollElement: () => scroller ?? null,
        estimateSize: () => ROW,
        getItemKey: (index) => `chat-${index}`,
        scrollMargin: () => 0,
        sizeCache,
        stickToLatest: () => true,
      });
      totalSize = virtualizer.getTotalSize;
      return (
        <div
          ref={(element) => {
            scroller = element;
            fakeScroller(element, () => list);
          }}
        >
          <div ref={(element) => (list = element)} style={{ height: `${virtualizer.getTotalSize()}px` }}>
            <For each={virtualizer.getVirtualItems()}>
              {(item) => <div data-key={String(item.key)} data-index={item.index} ref={virtualizer.measureElement} />}
            </For>
          </div>
        </div>
      );
    });

    await settle();
    expect(totalSize()).toBe(220 + 180 + 260);
  });

  it("short-circuits chatHistoryBoundaryReached without reading layout far from the start", () => {
    const scroller = document.createElement("div");
    let layoutReads = 0;
    Object.defineProperty(scroller, "scrollHeight", {
      get: () => {
        layoutReads += 1;
        return 1000;
      },
    });
    Object.defineProperty(scroller, "clientHeight", {
      get: () => {
        layoutReads += 1;
        return 600;
      },
    });
    expect(chatHistoryBoundaryReached(scroller, 20, true)).toBe(false);
    expect(layoutReads).toBe(0);
    expect(chatHistoryBoundaryReached(scroller, 2, true)).toBe(false);
    expect(layoutReads).toBeGreaterThan(0);
  });
});
