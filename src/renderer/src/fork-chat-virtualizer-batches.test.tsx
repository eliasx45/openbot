import { createChatVirtualizer } from "@openbot/ui/features/conversation/createChatVirtualizer";
import { render } from "@solidjs/testing-library";
import { createSignal, For, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Fork (docs/fork/FEATURES.md, "Long chats are always virtual"): a long chat draws only the rows around the view, the
// rows in view at once and the rest in later frames, and keeps the rows in view in place when an older
// page arrives above them.

const ROW = 100;
const VIEW = 600;

let frames: FrameRequestCallback[] = [];

function nextFrame(): void {
  const due = frames;
  frames = [];
  for (const callback of due) callback(performance.now());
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
});
