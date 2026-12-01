// Fork (docs/fork/FEATURES.md, "Sidebar and side panel slides never re-wrap the chat mid-slide"): Elias,
// 1 Dec 2026, on a 600 fps recording of the side panel toggle next to Antigravity's: the chat's text
// flickered and re-flowed while the panel slid. The side panel animated the chat's width, so every line,
// table and diagram re-wrapped on every frame and the rows above the latest one moved up and down; the
// sidebar re-wrapped the chat in the click's frame (a 50-80 ms frame) and rebuilt every sidebar row;
// a reader scrolled up lost their place by hundreds of pixels. These checks keep the fixed contract.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createChatVirtualizer } from "@openbot/ui/features/conversation/createChatVirtualizer";
import { render } from "@solidjs/testing-library";
import { createSignal, For, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SidebarRowTooltip } from "../../../packages/ui/src/features/sidebar/SidebarRowTooltip";
import { slideSidebar } from "./sidebar-slide";

const sidePanelCss = readFileSync(
  resolve(__dirname, "../../../packages/ui/src/features/conversation/styles/side-panel.css"),
  "utf8",
);
const windowCss = readFileSync(resolve(__dirname, "features/window/window.css"), "utf8");
const shellCss = readFileSync(resolve(__dirname, "styles/app-shell.css"), "utf8");

function keyframes(css: string, name: string): string {
  const start = css.indexOf(`@keyframes ${name} {`);
  if (start < 0) throw new Error(`no @keyframes ${name}`);
  let depth = 0;
  for (let index = css.indexOf("{", start); index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    if (css[index] === "}" && --depth === 0) return css.slice(start, index + 1);
  }
  throw new Error(`unterminated @keyframes ${name}`);
}

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const match = new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match?.[2]) throw new Error(`no rule ${selector}`);
  return match[2];
}

describe("the side panel slide keeps the chat's text column still", () => {
  for (const [state, chat, scroll] of [
    ["opening", "side-dock-in-chat", "side-dock-in-scroll"],
    ["closing", "side-dock-out-chat", "side-dock-out-scroll"],
  ] as const) {
    it(`${state}: the scroll's end margin is the complement of the chat's end padding, on the same clock`, () => {
      const chatRule = ruleBody(
        sidePanelCss,
        `.conversation-panel[data-side-dock="${state}"]:not(.side-panel-maximized)`,
      );
      const scrollRule = ruleBody(
        sidePanelCss,
        `.conversation-panel[data-side-dock="${state}"]:not(.side-panel-maximized) > .conversation-scroll`,
      );
      // Same duration and curve: padding + margin = the panel's width in every frame.
      expect(scrollRule.replace(scroll, "NAME")).toBe(chatRule.replace(chat, "NAME"));
      const padding = keyframes(sidePanelCss, chat);
      const margin = keyframes(sidePanelCss, scroll);
      const fromPadding = /from\s*\{\s*padding-inline-end:\s*([^;]+);/.exec(padding)?.[1];
      const fromMargin = /from\s*\{\s*margin-inline-end:\s*([^;]+);/.exec(margin)?.[1];
      const toPadding = /to\s*\{\s*padding-inline-end:\s*([^;]+);/.exec(padding)?.[1];
      const toMargin = /to\s*\{\s*margin-inline-end:\s*([^;]+);/.exec(margin)?.[1];
      expect(new Set([fromPadding, fromMargin])).toEqual(new Set(["0", "var(--side-dock-cover)"]));
      expect(new Set([toPadding, toMargin])).toEqual(new Set(["0", "var(--side-dock-cover)"]));
      // The dock settles on the first of its animations to end: the names keep its prefix.
      expect(scroll.startsWith(state === "opening" ? "side-dock-in" : "side-dock-out")).toBe(true);
    });
  }
});

interface Played {
  element: Element;
  keyframes: Keyframe[];
}

function recordAnimations() {
  const played: Played[] = [];
  const animate = vi.fn(function (this: Element, keyframes: Keyframe[]) {
    played.push({ element: this, keyframes });
    return { cancel: vi.fn(), finished: new Promise<Animation>(() => {}) };
  });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
  return played;
}

function frameWithChat(columnCloses: boolean) {
  const frame = document.createElement("div");
  frame.innerHTML =
    '<aside class="sidebar"><div class="sidebar-topbar"></div><div class="sidebar-list"></div></aside>' +
    '<div class="app-frame-panes"><main class="conversation-panel"><div class="conversation-scroll"></div></main></div>';
  if (columnCloses) frame.style.setProperty("--app-frame-sidebar-column-closes", "1");
  document.body.append(frame);
  const sidebar = frame.querySelector<HTMLElement>(".sidebar");
  const layoutReads = vi.fn(() => DOMRect.fromRect({ width: 280, height: 100 }));
  if (sidebar) sidebar.getBoundingClientRect = layoutReads;
  const find = (selector: string) => {
    const element = frame.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`no ${selector}`);
    return element;
  };
  return {
    frame,
    panes: find(".app-frame-panes"),
    chat: find(".conversation-panel"),
    scroll: find(".conversation-scroll"),
    sidebar: find(".sidebar"),
    layoutReads,
  };
}

const margins = (played: Played[], element: Element) =>
  played.find((item) => item.element === element)?.keyframes.map((frame) => frame.marginInlineEnd);

describe("the sidebar slide keeps the chat's text column still", () => {
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, "animate");
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("closing: the chat's end edge stays put and its text column keeps its old width until the end", () => {
    const played = recordAnimations();
    const { frame, chat, scroll, layoutReads } = frameWithChat(true);
    slideSidebar(frame, true, 280);
    // The chat's margin shrinks as the panes come in; the scroll's grows by as much.
    expect(margins(played, chat)).toEqual(["280px", "0px"]);
    expect(margins(played, scroll)).toEqual(["0px", "280px"]);
    // The styles said the column goes away: no layout read in the click's task.
    expect(layoutReads).not.toHaveBeenCalled();
  });

  it("opening: the text column takes its new width at once and the chat's end edge stays put", () => {
    const played = recordAnimations();
    const { frame, panes, chat, scroll, sidebar } = frameWithChat(true);
    const stop = slideSidebar(frame, false, 280);
    expect(panes.style.marginInlineEnd).toBe("-280px");
    expect(margins(played, chat)).toEqual(["0px", "280px"]);
    expect(margins(played, scroll)).toEqual(["280px", "0px"]);
    expect(sidebar.hasAttribute("data-sidebar-sliding")).toBe(true);
    stop();
    expect(sidebar.hasAttribute("data-sidebar-sliding")).toBe(false);
    expect(panes.style.marginInlineEnd).toBe("");
  });

  it("a toggle mid-slide goes back from where the panes are", () => {
    const played = recordAnimations();
    // jsdom has no DOMMatrix: read the inline translateX.
    vi.stubGlobal(
      "DOMMatrixReadOnly",
      class {
        m41: number;
        constructor(transform: string) {
          this.m41 = Number(/translateX\((-?[\d.]+)px\)/.exec(transform)?.[1] ?? 0);
        }
      },
    );
    const { frame, panes } = frameWithChat(true);
    const stop = slideSidebar(frame, true, 280);
    // 100 px left to go when the sidebar is opened again.
    panes.style.transform = "translateX(100px)";
    stop();
    panes.style.removeProperty("transform");
    slideSidebar(frame, false, 280);
    const slides = played.filter((item) => item.element === panes);
    expect(slides.at(-1)?.keyframes[0]?.transform).toBe("translateX(-180px)");
  });

  it("does nothing where the sidebar's column stays", () => {
    const played = recordAnimations();
    const { frame } = frameWithChat(false);
    frame.style.setProperty("--app-frame-sidebar-column-closes", "0");
    slideSidebar(frame, true, 280);
    expect(played).toHaveLength(0);
  });

  it("the styles say where the column closes, and the compact morph waits out a slide", () => {
    expect(windowCss).toMatch(/--app-frame-sidebar-column-closes:\s*1;/);
    expect(windowCss).toMatch(/@property --app-frame-sidebar-column-closes \{[^}]*inherits:\s*false;/);
    expect(shellCss).toMatch(
      /\.sidebar\[data-sidebar-sliding\] :is\(\.sidebar-chat-group, \.sidebar-chat-group > header\) \{\s*transition: none;/,
    );
  });
});

describe("a sidebar row is built once", () => {
  afterEach(() => document.body.replaceChildren());

  it("moves the same row into and out of its tooltip when the sidebar closes and opens", () => {
    const [enabled, setEnabled] = createSignal(false);
    const builds = vi.fn();
    const view = render(() => (
      <SidebarRowTooltip enabled={enabled()} openDelay={0} class="tip" content="Atlas">
        {(() => {
          builds();
          return <button type="button">Atlas</button>;
        })()}
      </SidebarRowTooltip>
    ));
    const row = view.getByRole("button", { name: "Atlas" });
    setEnabled(true);
    flush();
    expect(view.getByRole("button", { name: "Atlas" })).toBe(row);
    setEnabled(false);
    flush();
    expect(view.getByRole("button", { name: "Atlas" })).toBe(row);
    expect(builds).toHaveBeenCalledTimes(1);
  });
});

describe("a width change keeps the rows' measured heights", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("does not drop the rows above the view to their estimates (the view would jump)", async () => {
    const observers: { callback: ResizeObserverCallback; targets: Element[]; observer: ResizeObserver }[] = [];
    class RecordingObserver implements ResizeObserver {
      record: { callback: ResizeObserverCallback; targets: Element[]; observer: ResizeObserver };
      constructor(callback: ResizeObserverCallback) {
        this.record = { callback, targets: [], observer: this };
        observers.push(this.record);
      }
      observe(target: Element) {
        this.record.targets.push(target);
        const { height, width } = target.getBoundingClientRect();
        const box: ResizeObserverSize = { blockSize: height, inlineSize: width };
        const entry: ResizeObserverEntry = {
          target,
          contentRect: DOMRect.fromRect({ width, height }),
          borderBoxSize: [box],
          contentBoxSize: [box],
          devicePixelContentBoxSize: [],
        };
        queueMicrotask(() => this.record.callback([entry], this));
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", RecordingObserver);
    let width = 600;
    let scroller: HTMLDivElement | undefined;
    let total = () => 0;
    render(() => {
      const virtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
        count: () => 12,
        getScrollElement: () => scroller ?? null,
        estimateSize: () => 100,
        getItemKey: (index) => `row-${index}`,
        scrollMargin: () => 0,
        stickToLatest: () => false,
      });
      total = () => virtualizer.getTotalSize();
      return (
        <div
          ref={(element) => {
            scroller = element;
            element.getBoundingClientRect = () => DOMRect.fromRect({ width, height: 4000 });
            Object.defineProperty(element, "clientHeight", { get: () => 4000 });
            Object.defineProperty(element, "clientWidth", { get: () => width });
            Object.defineProperty(element, "offsetWidth", { get: () => width });
            Object.defineProperty(element, "offsetHeight", { get: () => 4000 });
          }}
        >
          <For each={virtualizer.getVirtualItems()}>
            {(item) => (
              <div
                data-index={item.index}
                ref={(element) => {
                  element.getBoundingClientRect = () => DOMRect.fromRect({ width, height: 300 });
                  virtualizer.measureElement(element);
                }}
              />
            )}
          </For>
        </div>
      );
    });
    for (let turn = 0; turn < 8; turn += 1) {
      await Promise.resolve();
      flush();
    }
    const measured = total();
    expect(measured).toBeGreaterThan(12 * 100);
    // The sidebar closes: the chat is wider. Its scroll element reports the new width.
    width = 880;
    const scrollObserver = observers.find((observer) => scroller && observer.targets.includes(scroller));
    // Watch for the rows' measured heights being dropped (a Map of row keys emptied).
    const clear = Map.prototype.clear;
    const dropped: number[] = [];
    const spy = vi.spyOn(Map.prototype, "clear").mockImplementation(function (this: Map<unknown, unknown>) {
      if (this.has("row-0")) dropped.push(this.size);
      clear.call(this);
    });
    if (scrollObserver) scrollObserver.callback([], scrollObserver.observer);
    for (let turn = 0; turn < 8; turn += 1) {
      await Promise.resolve();
      flush();
    }
    spy.mockRestore();
    expect(scrollObserver).toBeDefined();
    expect(dropped).toEqual([]);
    expect(total()).toBe(measured);
  });
});
