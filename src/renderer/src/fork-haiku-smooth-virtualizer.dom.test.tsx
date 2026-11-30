import { createChatVirtualizer } from "@openbot/ui/features/conversation/createChatVirtualizer";
import { render } from "@solidjs/testing-library";
import { createSignal, For, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ROW = 100;
const VIEW = 800;

async function settle(): Promise<void> {
  for (let turn = 0; turn < 6; turn += 1) {
    await Promise.resolve();
    flush();
  }
}

function mount(placesView: (element: HTMLDivElement) => boolean) {
  const [count, setCount] = createSignal(2);
  let scroller: HTMLDivElement | undefined;
  let list: HTMLDivElement | undefined;
  let top = 0;
  const writes: number[] = [];
  const sizes = new Map<number, number>();
  render(() => {
    const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
      count,
      getScrollElement: () => scroller ?? null,
      estimateSize: () => ROW,
      getItemKey: (index) => `row-${index}`,
      scrollMargin: () => 0,
      stickToLatest: () => false,
      placesView,
    });
    return (
      <div
        ref={(element) => {
          scroller = element;
          const max = () => Math.max(0, Number.parseFloat(list?.style.height ?? "0") - VIEW);
          const write = (value: number) => {
            top = Math.max(0, Math.min(value, max()));
            writes.push(top);
          };
          Object.defineProperty(element, "clientHeight", { get: () => VIEW });
          Object.defineProperty(element, "clientWidth", { get: () => 400 });
          Object.defineProperty(element, "scrollHeight", { get: () => max() + VIEW });
          Object.defineProperty(element, "scrollTop", { get: () => top, set: write });
          Object.defineProperty(element, "scrollTo", { value: (o: ScrollToOptions) => write(o.top ?? top) });
        }}
      >
        <div ref={(element) => (list = element)} style={{ height: `${virtualizer.getTotalSize()}px` }}>
          <For each={virtualizer.getVirtualItems()}>
            {(item) => (
              <div
                data-index={item.index}
                ref={(element) => {
                  const size = sizes.get(item.index) ?? ROW;
                  element.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 400, height: size });
                  virtualizer.measureElement(element);
                }}
              />
            )}
          </For>
        </div>
      </div>
    );
  });
  return {
    setCount,
    sizes,
    writes,
    scroller: () => scroller,
    top: () => top,
    setTop: (value: number) => (top = value),
  };
}

describe("a reply the chat placed itself is not moved back by a kept-view restore", () => {
  beforeEach(() => {
    // Report each observed row's size once, like the browser's first resize observation.
    // Report each observed row's size once, like the browser's first resize observation.
    class FirstSizeObserver implements ResizeObserver {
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
    vi.stubGlobal("ResizeObserver", FirstSizeObserver);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("lets the chat place the view again instead of restoring the virtualizer's offset", async () => {
    const placed: number[] = [];
    const view = mount((element) => {
      placed.push(element.scrollTop);
      element.scrollTop = 300; // the reply's start
      return true;
    });
    await settle();
    // A tall reply is drawn in the upper half of the view and measured for the first time.
    view.sizes.set(2, 1400);
    view.setCount(3);
    flush();
    await settle();
    expect(placed.length).toBeGreaterThan(0);
    expect(view.top()).toBe(300);
  });
});
