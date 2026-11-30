import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabShape } from "./TabShape";

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  };
}

interface ResizeCall {
  action: "observe" | "unobserve";
  target: Element;
}

class TrackingResizeObserver implements ResizeObserver {
  static calls: ResizeCall[] = [];
  static instances = new Set<TrackingResizeObserver>();
  readonly observed = new Set<Element>();

  constructor(private readonly callback: ResizeObserverCallback) {}

  static trigger(target: Element): void {
    for (const observer of TrackingResizeObserver.instances) {
      if (!observer.observed.has(target)) continue;
      const bounds = target.getBoundingClientRect();
      const size = [{ inlineSize: bounds.width, blockSize: bounds.height }];
      observer.callback(
        [
          {
            target,
            contentRect: bounds,
            borderBoxSize: size,
            contentBoxSize: size,
            devicePixelContentBoxSize: size,
          },
        ],
        observer,
      );
    }
  }

  observe(target: Element): void {
    TrackingResizeObserver.calls.push({ action: "observe", target });
    this.observed.add(target);
    TrackingResizeObserver.instances.add(this);
  }

  unobserve(target: Element): void {
    TrackingResizeObserver.calls.push({ action: "unobserve", target });
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
    TrackingResizeObserver.instances.delete(this);
  }
}

const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("TabShape", () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
  let dispose: (() => void) | undefined;
  let styleTag: HTMLStyleElement | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    styleTag?.remove();
    styleTag = undefined;
    globalThis.ResizeObserver = originalResizeObserver;
    if (originalOffsetParent) {
      Object.defineProperty(HTMLElement.prototype, "offsetParent", originalOffsetParent);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, "offsetParent");
    }
    TrackingResizeObserver.calls = [];
    TrackingResizeObserver.instances.clear();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  function mountRow() {
    globalThis.ResizeObserver = TrackingResizeObserver;
    styleTag = document.createElement("style");
    styleTag.textContent = ".tab-shape { display: block; transition-duration: 0.18s; transition-delay: 0s; }";
    document.head.append(styleTag);

    const row = document.createElement("header");
    row.className = "conversation-header";
    row.style.position = "relative";
    Object.defineProperty(row, "offsetWidth", { configurable: true, value: 600 });
    Object.defineProperty(row, "clientWidth", { configurable: true, value: 600 });
    Object.defineProperty(row, "clientLeft", { configurable: true, value: 0 });
    Object.defineProperty(row, "clientTop", { configurable: true, value: 0 });
    row.getBoundingClientRect = () => rect(0, 0, 600, 38);

    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get() {
        return row;
      },
    });

    const tabA = document.createElement("button");
    tabA.className = "conversation-title";
    tabA.setAttribute("data-tab", "");
    tabA.setAttribute("data-selected", "");
    tabA.checkVisibility = () => true;
    let tabARect = rect(8, 5, 120, 28);
    tabA.getBoundingClientRect = () => tabARect;

    const avatar = document.createElement("span");
    avatar.className = "agent-avatar agent-avatar-bloub";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    svg.append(group);
    avatar.append(svg);
    tabA.append(avatar);

    const tabB = document.createElement("button");
    tabB.className = "agent-threads-tab";
    tabB.checkVisibility = () => true;
    tabB.getBoundingClientRect = () => rect(140, 5, 100, 28);

    row.append(tabA, tabB);
    document.body.append(row);

    dispose = render(
      () =>
        TabShape({
          selected: '.conversation-title[data-tab][data-selected], .agent-threads-tab[aria-selected="true"]',
          sized: ".conversation-title, .agent-threads-tab",
        }),
      row,
    );
    flush();

    const shape = row.querySelector<HTMLSpanElement>(".tab-shape");
    if (!shape) throw new Error("expected .tab-shape");

    return {
      row,
      tabA,
      tabB,
      avatar,
      svg,
      group,
      shape,
      setTabARect: (next: DOMRect) => {
        tabARect = next;
      },
    };
  }

  it("ignores mutations and animation events inside .agent-avatar and avatar swaps", async () => {
    const { row, tabA, avatar, group, shape } = mountRow();
    expect(shape.dataset.hidden).toBeUndefined();
    expect(shape.style.getPropertyValue("--tab-shape-left")).toBe("8px");

    TrackingResizeObserver.calls = [];
    const shapeRectSpy = vi.spyOn(shape, "getBoundingClientRect");

    // Simulate PlushBot mutating SVG children and style inside .agent-avatar.
    const img = document.createElementNS("http://www.w3.org/2000/svg", "image");
    group.append(img);
    group.setAttribute("style", "transform: scale(0.5)");
    img.remove();
    // Simulate swapping a keyed .agent-avatar inside .conversation-title.
    const nextAvatar = document.createElement("span");
    nextAvatar.className = "agent-avatar agent-avatar-bloub";
    avatar.replaceWith(nextAvatar);
    // Simulate animationend / transitionend bubbling from inside .agent-avatar.
    nextAvatar.dispatchEvent(new Event("animationend", { bubbles: true }));
    nextAvatar.dispatchEvent(new Event("transitionend", { bubbles: true }));

    await flushMicrotasks();
    await new Promise((resolve) => requestAnimationFrame(resolve));

    expect(TrackingResizeObserver.calls).toEqual([]);
    expect(shapeRectSpy).not.toHaveBeenCalled();

    // Non-avatar attribute mutation still re-observes row as expected.
    tabA.setAttribute("data-dragged", "true");
    await flushMicrotasks();
    expect(TrackingResizeObserver.calls).toEqual([
      { action: "unobserve", target: row },
      { action: "observe", target: row },
    ]);
  });

  it("skips forced reflow and style writes when tab bounds are unchanged", () => {
    const { row, shape, setTabARect } = mountRow();
    const shapeRectSpy = vi.spyOn(shape, "getBoundingClientRect");
    const setPropertySpy = vi.spyOn(shape.style, "setProperty");

    // Trigger ResizeObserver with identical geometry -> zero style writes, zero forced reflow.
    TrackingResizeObserver.trigger(row);
    expect(shapeRectSpy).not.toHaveBeenCalled();
    expect(setPropertySpy).not.toHaveBeenCalled();

    // Now change tab width -> updates immediately with instant flush.
    setTabARect(rect(8, 5, 160, 28));
    TrackingResizeObserver.trigger(row);
    expect(shape.style.getPropertyValue("--tab-shape-right")).toBe(`${600 - 8 - 160}px`);
    expect(shapeRectSpy).toHaveBeenCalledTimes(1);
    expect(shape.dataset.instant).toBeUndefined();
  });

  it("slides smoothly when selection moves to a different tab and places immediately on fit changes", async () => {
    const { row, tabA, tabB, shape, setTabARect } = mountRow();
    const shapeRectSpy = vi.spyOn(shape, "getBoundingClientRect");

    tabA.removeAttribute("data-selected");
    tabB.setAttribute("aria-selected", "true");
    TrackingResizeObserver.trigger(row);

    expect(shape.style.getPropertyValue("--tab-shape-left")).toBe("140px");
    expect(shape.style.getPropertyValue("--tab-shape-right")).toBe(`${600 - 140 - 100}px`);
    // Sliding between tabs must NOT force instant snap reflow.
    expect(shapeRectSpy).not.toHaveBeenCalled();

    // Fit attribute change on row places synchronously.
    tabB.removeAttribute("aria-selected");
    tabA.setAttribute("data-selected", "");
    setTabARect(rect(12, 5, 110, 28));
    row.dataset.modelFit = "short";
    await flushMicrotasks();
    expect(shape.style.getPropertyValue("--tab-shape-left")).toBe("12px");
  });
});
