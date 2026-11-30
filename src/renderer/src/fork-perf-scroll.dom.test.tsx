import { CHAT_ROW_CONTENT_EVENT, noteChatRowContent } from "@openbot/ui/features/conversation/chat-row-content";
import {
  type ChatRowSizeCache,
  chatHistoryBoundaryReached,
  createChatRowSizeCache,
  createChatVirtualizer,
} from "@openbot/ui/features/conversation/createChatVirtualizer";
import { setMermaidRenderHost } from "@openbot/ui/features/conversation/mermaid-diagram";
import { prefetchMermaidDiagrams } from "@openbot/ui/features/conversation/mermaid-prefetch";
import { render } from "@solidjs/testing-library";
import { createSignal, For, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fork (docs/fork/FEATURES.md, "perf-scroll"): scrolling a long chat back keeps the view still while rows that
// were never measured come in, older pages load ahead, diagrams are drawn ahead, and the latest button jumps.

const ROW = 100;
const VIEW = 600;
const WIDTH = 400;

let frames: FrameRequestCallback[] = [];
let observers: FakeResizeObserver[] = [];

class FakeResizeObserver implements ResizeObserver {
  readonly observed = new Set<Element>();
  constructor(readonly callback: ResizeObserverCallback) {
    observers.push(this);
  }
  observe(element: Element): void {
    this.observed.add(element);
  }
  unobserve(element: Element): void {
    this.observed.delete(element);
  }
  disconnect(): void {
    this.observed.clear();
  }
}

/** One ResizeObserver delivery for these rows (index → height), as a frame reports the rows it laid out. */
function resizeRows(sizes: Record<number, number>): void {
  for (const observer of observers) {
    const entries = [...observer.observed].flatMap((target): ResizeObserverEntry[] => {
      const size = target instanceof HTMLElement ? sizes[Number(target.dataset.index)] : undefined;
      if (size === undefined) return [];
      const box = [{ blockSize: size, inlineSize: WIDTH }];
      return [
        {
          target,
          borderBoxSize: box,
          contentBoxSize: box,
          devicePixelContentBoxSize: box,
          contentRect: DOMRectReadOnly.fromRect({ x: 0, y: 0, width: WIDTH, height: size }),
        },
      ];
    });
    if (entries.length > 0) observer.callback(entries, observer);
  }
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
  // A browser sends the scroll event later (with the next frame), not inside the write.
  let eventQueued = false;
  const write = (value: number) => {
    top = Math.max(0, Math.min(value, max()));
    if (eventQueued) return;
    eventQueued = true;
    queueMicrotask(() => {
      eventQueued = false;
      scroller.dispatchEvent(new Event("scroll"));
    });
  };
  Object.defineProperty(scroller, "clientHeight", { get: () => VIEW });
  Object.defineProperty(scroller, "clientWidth", { get: () => WIDTH });
  Object.defineProperty(scroller, "offsetHeight", { get: () => VIEW });
  Object.defineProperty(scroller, "offsetWidth", { get: () => WIDTH });
  Object.defineProperty(scroller, "scrollHeight", { get: () => max() + VIEW });
  Object.defineProperty(scroller, "scrollTop", { get: () => top, set: write });
  Object.defineProperty(scroller, "scrollTo", { value: (options: ScrollToOptions) => write(options.top ?? top) });
  scroller.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: WIDTH, height: VIEW });
}

function mountChat(options: { count: number; sizeCache?: ChatRowSizeCache; stickToLatest?: () => boolean }) {
  const [count, setCount] = createSignal(options.count);
  const [first, setFirst] = createSignal(1000);
  let scroller: HTMLDivElement | undefined;
  let list: HTMLDivElement | undefined;
  let api: ReturnType<typeof createChatVirtualizer<HTMLDivElement, HTMLDivElement>> | undefined;
  const view = render(() => {
    const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
      count,
      getScrollElement: () => scroller ?? null,
      estimateSize: () => ROW,
      getItemKey: (index) => `message-${first() + index}`,
      scrollMargin: () => 0,
      ...(options.sizeCache ? { sizeCache: options.sizeCache } : {}),
      stickToLatest: options.stickToLatest ?? (() => false),
      followLatest: (element) => {
        element.scrollTop = element.scrollHeight - element.clientHeight;
      },
    });
    api = virtualizer;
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
  const scrollerOf = () => {
    if (!scroller) throw new Error("The chat has no scroller.");
    return scroller;
  };
  return {
    view,
    scroller: scrollerOf,
    virtualizer: () => {
      if (!api) throw new Error("No virtualizer.");
      return api;
    },
    drawn: () =>
      [...view.container.querySelectorAll<HTMLElement>("[data-key]")].map((row) => Number(row.dataset.index)),
    row: (index: number) => view.container.querySelector<HTMLElement>(`[data-index="${index}"]`),
    prepend: (rows: number) => {
      setFirst((value) => value - rows);
      setCount((value) => value + rows);
      flush();
    },
  };
}

beforeEach(() => {
  frames = [];
  observers = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setMermaidRenderHost(undefined);
  document.body.replaceChildren();
});

describe("rows measured for the first time while reading back", () => {
  it("keeps the view still for every row above its middle measured in one resize batch, with a size cache", async () => {
    const chat = mountChat({ count: 60, sizeCache: createChatRowSizeCache() });
    await settle();
    chat.scroller().scrollTop = 3_000;
    await settle();
    expect(chat.drawn()).toContain(30);
    expect(chat.drawn()).toContain(31);

    // Rows 30 and 31 start above the view's middle (3,300): both corrections keep the view where it is.
    resizeRows({ 30: 40, 31: 300 });
    await settle();

    expect(chat.scroller().scrollTop).toBe(3_000 + (40 - ROW) + (300 - ROW));
  });
});

describe("an older page", () => {
  it("keeps the view when its former first row changes height several frames after the page came", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const chat = mountChat({ count: 30 });
    await settle();
    chat.scroller().scrollTop = 0;
    await settle();
    // The first row was measured (1,000 px: its day header and a long reply); the reader is 100 px into it.
    resizeRows({ 0: 1_000 });
    await settle();
    chat.scroller().scrollTop = 100;
    await settle();
    chat.prepend(20);
    await settle();
    const top = chat.scroller().scrollTop;
    expect(top).toBe(100 + 20 * ROW);

    // Three frames later (25 ms at 120 Hz) it loses its day header (48 px, at its top) to the new row above it.
    for (let frame = 0; frame < 3; frame += 1) {
      const due = frames;
      frames = [];
      for (const callback of due) callback(performance.now());
    }
    vi.advanceTimersByTime(25);
    resizeRows({ 20: 952 });
    await settle();

    expect(chat.scroller().scrollTop).toBe(top - 48);
  });
});

describe("a diagram drawn in a row reaching above the view", () => {
  it("keeps the view when the diagram that replaced its placeholder is above the view's middle", async () => {
    const chat = mountChat({ count: 60 });
    await settle();
    chat.scroller().scrollTop = 3_050;
    await settle();
    // Row 30 is measured with a tall "Drawing…" box (900 px), then the reader is 100 px into it: it reaches from
    // above the view to below its middle.
    resizeRows({ 30: 900 });
    await settle();
    chat.scroller().scrollTop = 3_100;
    await settle();
    const row = chat.row(30);
    if (!row) throw new Error("row 30 is not drawn");
    const diagram = document.createElement("div");
    diagram.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 40, width: 300, height: 400 });
    row.append(diagram);
    noteChatRowContent(diagram);
    await Promise.resolve();
    // The drawn diagram is 340 px shorter than its box: the text under it stays where it is.
    resizeRows({ 30: 560 });
    await settle();

    expect(chat.scroller().scrollTop).toBe(3_100 - 340);
  });

  it("announces the new content once it is in the document", async () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const seen: Event[] = [];
    parent.addEventListener(CHAT_ROW_CONTENT_EVENT, (event) => seen.push(event));
    const child = document.createElement("div");
    noteChatRowContent(child);
    parent.append(child);
    await Promise.resolve();
    expect(seen).toHaveLength(1);
  });
});

describe("the latest button far above the latest", () => {
  it("places the view at the latest with its rows drawn in the click's task", async () => {
    let stick = false;
    const chat = mountChat({ count: 300, stickToLatest: () => stick });
    await settle();
    chat.scroller().scrollTop = 2_000;
    await settle();

    stick = true;
    expect(chat.virtualizer().jumpToLatest()).toBe(true);

    const bottom = chat.scroller().scrollHeight - VIEW;
    expect(chat.scroller().scrollTop).toBe(bottom);
    expect(chat.drawn()).toContain(299);
    expect(chat.drawn()).toContain(300 - VIEW / ROW);
  });

  it("leaves a near latest to the smooth scroll", async () => {
    let stick = false;
    const chat = mountChat({ count: 300, stickToLatest: () => stick });
    await settle();
    chat.scroller().scrollTop = 300 * ROW - VIEW - 500;
    await settle();
    stick = true;
    expect(chat.virtualizer().jumpToLatest()).toBe(false);
  });
});

describe("older pages while reading back", () => {
  function scroller(top: number, height = 20_000): HTMLElement {
    const element = document.createElement("div");
    Object.defineProperty(element, "clientHeight", { get: () => VIEW });
    Object.defineProperty(element, "scrollHeight", { get: () => height });
    Object.defineProperty(element, "scrollTop", { get: () => top });
    return element;
  }

  it("asks for the older page three views before the top, not at the top", () => {
    expect(chatHistoryBoundaryReached(scroller(3 * VIEW - 10), 10)).toBe(true);
    expect(chatHistoryBoundaryReached(scroller(3 * VIEW + 10), 10)).toBe(false);
    expect(chatHistoryBoundaryReached(scroller(100), 40)).toBe(false);
  });

  it("reads no layout when the virtualizer gives its scroll position, and waits for the top during a thumb drag", () => {
    let reads = 0;
    const element = document.createElement("div");
    for (const name of ["clientHeight", "scrollHeight", "scrollTop"])
      Object.defineProperty(element, name, {
        get: () => {
          reads += 1;
          return name === "scrollTop" ? 1_000 : VIEW;
        },
      });
    expect(chatHistoryBoundaryReached(element, 10, false, true, { top: 1_000, height: VIEW })).toBe(true);
    expect(reads).toBe(0);
    expect(chatHistoryBoundaryReached(element, 3, false, false)).toBe(false);
  });

  it("still loads a following chat's older page only when its rows fit the view", () => {
    expect(chatHistoryBoundaryReached(scroller(0, 1_000), 2, true)).toBe(false);
    expect(chatHistoryBoundaryReached(scroller(0, VIEW + 50), 2, true)).toBe(true);
  });
});

describe("diagrams of rows next to the view", () => {
  it("are drawn ahead, at background priority, only off the main thread and never with remote content", async () => {
    const drawn: string[] = [];
    prefetchMermaidDiagrams(["```mermaid\ngraph TD; A-->B\n```"]);
    expect(drawn).toHaveLength(0);

    setMermaidRenderHost(async (request) => {
      drawn.push(request.source);
      return { status: "ready", svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>' };
    });
    prefetchMermaidDiagrams([
      "Intro\n\n```mermaid\ngraph TD; C-->D\n```\n",
      '```mermaid\ngraph TD; E-->F\nclick E href "https://example.com"\n```',
      "no diagram here",
    ]);
    for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(drawn).toEqual(["graph TD; C-->D"]);
  });
});
