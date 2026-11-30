import { createChatVirtualizer } from "@openbot/ui/features/conversation/createChatVirtualizer";
import { playRowExit } from "@openbot/ui/features/conversation/row-exit";
import { render } from "@solidjs/testing-library";
import { createSignal, For, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createComposerRowsResize } from "../../../packages/ui/src/features/conversation/createComposerRowsResize";
import { captureScrollAnchor, scrollAnchorShift } from "./features/conversation/chat-scroll-anchor";

const ROW = 100;
const VIEW = 600;

async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve();
    flush();
  }
}

function stubReducedMotion(reduced: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduced && query.includes("reduce"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
  window.matchMedia = globalThis.matchMedia;
}

describe("hyper-smooth scroll anchoring and bottom-follow", () => {
  beforeEach(() => {
    stubReducedMotion(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
    document.body.replaceChildren();
  });

  it("defers followLatest until virtualRoot DOM height updates so above-viewport resizes never bounce", async () => {
    const [count, setCount] = createSignal(20);
    let scroller: HTMLDivElement | undefined;
    let list: HTMLDivElement | undefined;
    const followSnapshots: { listHeight: number; totalSize: number; scrollTop: number }[] = [];
    let getTotalSize = () => 0;

    let top = 0;
    const view = render(() => {
      const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
        count,
        getScrollElement: () => scroller ?? null,
        estimateSize: () => ROW,
        getItemKey: (index) => `row-${index}`,
        scrollMargin: () => 0,
        stickToLatest: () => true,
        followLatest: (element) => {
          const listHeight = Number.parseFloat(list?.style.height ?? "0");
          const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
          element.scrollTop = bottom;
          followSnapshots.push({ listHeight, totalSize: virtualizer.getTotalSize(), scrollTop: element.scrollTop });
        },
      });
      getTotalSize = virtualizer.getTotalSize;
      return (
        <div
          ref={(element) => {
            scroller = element;
            const max = () => Math.max(0, Number.parseFloat(list?.style.height ?? "0") - VIEW);
            const write = (value: number) => {
              top = Math.max(0, Math.min(value, max()));
              element.dispatchEvent(new Event("scroll"));
            };
            Object.defineProperty(element, "clientHeight", { get: () => VIEW });
            Object.defineProperty(element, "clientWidth", { get: () => 400 });
            Object.defineProperty(element, "scrollHeight", { get: () => max() + VIEW });
            Object.defineProperty(element, "scrollTop", { get: () => top, set: write });
            Object.defineProperty(element, "scrollTo", {
              value: (options: ScrollToOptions) => write(options.top ?? top),
            });
          }}
        >
          <div ref={(element) => (list = element)} style={{ height: `${virtualizer.getTotalSize()}px` }}>
            <For each={virtualizer.getVirtualItems()}>
              {(item) => (
                <div
                  data-key={String(item.key)}
                  data-index={item.index}
                  ref={(el) => {
                    virtualizer.measureElement(el);
                  }}
                />
              )}
            </For>
          </div>
        </div>
      );
    });

    await settle();
    if (!scroller || !list) throw new Error("missing elements");
    scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
    await settle();
    followSnapshots.length = 0;

    // Simulate a row near the top of the rendered window shrinking by 61px (like an estimate -> measured swap).
    const firstRendered = view.container.querySelector<HTMLElement>("[data-index]");
    expect(firstRendered).not.toBeNull();
    if (!firstRendered) return;
    const originalGetBoundingClientRect = firstRendered.getBoundingClientRect;
    firstRendered.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 39 });

    // Trigger ResizeObserver / re-measure via new row count change or direct measure cycle.
    setCount(21);
    flush();
    await settle();

    // Every followLatest invocation saw DOM listHeight ALREADY equal to virtualizer.getTotalSize().
    for (const snap of followSnapshots) {
      expect(snap.listHeight).toBe(snap.totalSize);
      expect(snap.scrollTop).toBe(Math.max(0, snap.listHeight - VIEW));
    }
    expect(getTotalSize()).toBeGreaterThan(0);
    firstRendered.getBoundingClientRect = originalGetBoundingClientRect;
  });

  it("keeps virtualizer.scrollMargin() in sync with virtual items when scrollMargin changes", async () => {
    const [margin, setMargin] = createSignal(20);
    let scroller: HTMLDivElement | undefined;
    let list: HTMLDivElement | undefined;
    let virtualizerApi: ReturnType<typeof createChatVirtualizer<HTMLDivElement, HTMLDivElement>> | undefined;

    render(() => {
      const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
        count: () => 10,
        getScrollElement: () => scroller ?? null,
        estimateSize: () => ROW,
        getItemKey: (index) => `m-${index}`,
        scrollMargin: margin,
        stickToLatest: () => true,
      });
      virtualizerApi = virtualizer;
      return (
        <div
          ref={(element) => {
            scroller = element;
            Object.defineProperty(element, "clientHeight", { get: () => VIEW });
            Object.defineProperty(element, "clientWidth", { get: () => 400 });
            Object.defineProperty(element, "scrollHeight", { get: () => 1200 });
            Object.defineProperty(element, "scrollTop", { get: () => 600, set: () => undefined });
          }}
        >
          <div ref={(element) => (list = element)} style={{ height: `${virtualizer.getTotalSize()}px` }}>
            <For each={virtualizer.getVirtualItems()}>
              {(item) => <div data-index={item.index} ref={virtualizer.measureElement} />}
            </For>
          </div>
        </div>
      );
    });

    await settle();
    if (!virtualizerApi || !list) throw new Error("missing virtualizer");

    const beforeOffsets = virtualizerApi
      .getVirtualItems()
      .map((item) => item.start - (virtualizerApi?.scrollMargin() ?? 0));

    // Change scrollMargin synchronously (as updateVirtualScrollMargin does on header resize):
    // before the microtask refresh runs, item.start - virtualizer.scrollMargin() must NOT jump!
    setMargin(81);
    const immediateOffsets = virtualizerApi
      .getVirtualItems()
      .map((item) => item.start - (virtualizerApi?.scrollMargin() ?? 0));
    expect(immediateOffsets).toEqual(beforeOffsets);

    await settle();
    const afterOffsets = virtualizerApi
      .getVirtualItems()
      .map((item) => item.start - (virtualizerApi?.scrollMargin() ?? 0));
    expect(afterOffsets).toEqual(beforeOffsets);
    expect(virtualizerApi.scrollMargin()).toBe(81);
    expect(virtualizerApi.itemOffset(0)).toBe(0);
    expect(virtualizerApi.itemOffset(3)).toBe(300);
  });

  it("keeps scrolled-up content rock-steady in content mode without fighting virtualizer scroll adjustments", () => {
    const scroller = document.createElement("div");
    const list = document.createElement("div");
    scroller.append(list);
    document.body.append(scroller);

    const sizes = [100, 100, 100, 100, 100, 100];
    let scrollTop = 250;
    Object.defineProperty(scroller, "scrollTop", {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    Object.defineProperty(scroller, "clientHeight", { get: () => 300 });
    scroller.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 300 });

    const offset = (index: number) => sizes.slice(0, index).reduce((sum, size) => sum + size, 0);
    const rows: HTMLElement[] = sizes.map((_, index) => {
      const row = document.createElement("div");
      Object.defineProperty(row, "offsetHeight", { get: () => sizes[index] ?? 0 });
      row.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 0, y: offset(index) - scrollTop, width: 400, height: sizes[index] ?? 0 });
      list.append(row);
      return row;
    });
    const contentTop = (row: HTMLElement) => offset(rows.indexOf(row));

    const anchor = captureScrollAnchor(scroller, list.children, contentTop);
    expect(anchor?.element).toBe(rows[2]);

    // Streaming growth below the viewport moves nothing.
    sizes[5] = 420;
    expect(scrollAnchorShift(scroller, anchor, contentTop, "content")).toBe(0);

    // If the virtualizer already adjusted scrollTop for an above-viewport resize, content mode returns 0 (no double-adjust).
    sizes[0] = 180;
    scrollTop = 330;
    expect(scrollAnchorShift(scroller, anchor, contentTop, "content")).toBe(0);
  });

  it("cancels prior row-exit slide animations on rapid removals and detects scrolled replacements", async () => {
    let cancelled = 0;
    const animations: { element: Element; keyframes: Keyframe[]; finish: () => void }[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
    HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[] | PropertyIndexedKeyframes) {
      let finish = () => {};
      const finished = new Promise<Animation>((done) => {
        finish = () => done(animation);
      });
      const cancel = () => {
        cancelled += 1;
      };
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal Animation test double.
      const animation = { finished, cancel } as unknown as Animation;
      animations.push({ element: this, keyframes: Array.isArray(keyframes) ? keyframes : [], finish });
      return animation;
    };

    const scroller = document.createElement("div");
    let currentScrollTop = 100;
    Object.defineProperty(scroller, "scrollTop", {
      get: () => currentScrollTop,
      set: (value: number) => {
        currentScrollTop = value;
      },
    });
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    const list = document.createElement("div");
    scroller.append(list);
    document.body.append(scroller);

    const makeRow = (name: string, top: number) => {
      const row = document.createElement("div");
      row.textContent = name;
      row.getBoundingClientRect = () => new DOMRect(0, top, 400, 50);
      list.append(row);
      return row;
    };

    const first = makeRow("first", 0);
    const second = makeRow("second", 50);
    const tail = makeRow("tail", 100);

    // Rapid two-row exit: second exit cancels the first in-flight slide on `tail` so they never stack.
    expect(playRowExit(first, scroller, list)).toBe(true);
    first.remove();
    second.getBoundingClientRect = () => new DOMRect(0, 0, 400, 50);
    tail.getBoundingClientRect = () => new DOMRect(0, 50, 400, 50);
    await new Promise((done) => setTimeout(done, 0));

    expect(playRowExit(second, scroller, list)).toBe(true);
    second.remove();
    tail.getBoundingClientRect = () => new DOMRect(0, 0, 400, 50);
    await new Promise((done) => setTimeout(done, 0));
    expect(cancelled).toBe(1);

    // Replacement while scrollTop moved by +40px in the same frame: ghost is dropped with no slide bounce.
    animations.length = 0;
    const optimistic = makeRow("optimistic", 100);
    expect(playRowExit(optimistic, scroller, list)).toBe(true);
    currentScrollTop = 140;
    const serverRow = document.createElement("div");
    serverRow.getBoundingClientRect = () => new DOMRect(0, 60, 400, 50);
    optimistic.replaceWith(serverRow);
    await new Promise((done) => setTimeout(done, 0));
    expect(animations).toHaveLength(0);
  });

  it("clears data-rows-resizing when createComposerRowsResize unmounts mid-animation", () => {
    let observeCb: ResizeObserverCallback | undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          observeCb = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    let cancelled = false;
    HTMLElement.prototype.animate = () => {
      const animation = {
        cancel: () => {
          cancelled = true;
        },
        addEventListener: () => undefined,
      };
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal Animation test double.
      return animation as unknown as Animation;
    };

    let formEl: HTMLDivElement | undefined;
    let currentHeight = 40;
    const view = render(() => {
      const resize = createComposerRowsResize(() => "chat-1");
      return (
        <div
          ref={(el) => {
            formEl = el;
            el.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 400, height: currentHeight });
            resize.form(el);
          }}
        >
          <div ref={resize.label} />
        </div>
      );
    });

    if (!formEl || !observeCb) throw new Error("missing form or observer");
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal ResizeObserver test double.
    const fakeObserver = {} as ResizeObserver;
    const resizeEntry = (height: number): ResizeObserverEntry =>
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal ResizeObserverEntry test double.
      ({ contentRect: { height } }) as ResizeObserverEntry;
    // First observation records baseline height (40px).
    observeCb([resizeEntry(24)], fakeObserver);
    // Second observation grows to 80px and starts WAAPI height animation.
    currentHeight = 80;
    observeCb([resizeEntry(64)], fakeObserver);
    expect(formEl.hasAttribute("data-rows-resizing")).toBe(true);

    view.unmount();
    expect(cancelled).toBe(true);
    expect(formEl.hasAttribute("data-rows-resizing")).toBe(false);
  });
});
