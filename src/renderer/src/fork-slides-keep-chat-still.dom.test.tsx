// Fork (docs/fork/FEATURES.md, "Sidebar and side panel slides keep the chat still"): Elias, 1 Dec 2026. The
// sidebar's content vanished before it slid closed (an empty dark column), the chat jumped and re-wrapped,
// the header's and composer's buttons slid out and popped back, and the side panel re-wrapped the chat's
// text on every frame. These checks keep the contract: the sidebar stays drawn and slides as one strip with
// the chat, the chat's end edge stays put, the text column keeps one width mid-slide, a reader's rows keep
// their measured heights, and a toggle mid-slide reverses from where things are.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createChatVirtualizer } from "@openbot/ui/features/conversation/createChatVirtualizer";
import { render } from "@solidjs/testing-library";
import { createSignal, For, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SidebarRowTooltip } from "../../../packages/ui/src/features/sidebar/SidebarRowTooltip";
import { chatColumnHeld, holdChatColumns } from "./features/conversation/chat-column-hold";
import { shownSidePanelMode } from "./features/conversation/side-dock";
import { prepareSidebarSlide, slideSidebar } from "./sidebar-slide";

const windowCss = readFileSync(resolve(__dirname, "features/window/window.css"), "utf8");
const panelsTsx = readFileSync(resolve(__dirname, "features/conversation/ConversationPanels.tsx"), "utf8");
const shellCss = readFileSync(resolve(__dirname, "styles/app-shell.css"), "utf8");

interface Played {
  element: Element;
  keyframes: Keyframe[];
  cancel: () => void;
  finish: () => void;
}

function recordAnimations() {
  const played: Played[] = [];
  const animate = vi.fn(function (this: Element, keyframes: Keyframe[]) {
    let done: (value: unknown) => void = () => {};
    const finished = new Promise((resolve) => {
      done = resolve;
    });
    const record: Played = { element: this, keyframes, cancel: vi.fn(), finish: () => done(record) };
    played.push(record);
    return { cancel: record.cancel, finished };
  });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
  return played;
}

function box(element: Element, rect: () => { left: number; width: number; top?: number; height?: number }) {
  element.getBoundingClientRect = () => {
    const { left, width, top = 0, height = 30 } = rect();
    return DOMRect.fromRect({ x: left, y: top, width, height });
  };
}

/** A frame with an open 280 px sidebar whose top bar has a toggle at 292 px, and a chat beside it. */
function frameWithSidebar() {
  const frame = document.createElement("div");
  frame.innerHTML = `
    <aside class="sidebar">
      <div class="sidebar-topbar"><div class="sidebar-topbar-actions">
        <button class="sidebar-topbar-search"></button>
        <button class="sidebar-icon-button sidebar-toggle-button"></button>
      </div></div>
      <div class="sidebar-list"></div>
    </aside>
    <div class="app-frame-panes"></div>`;
  document.body.append(frame);
  frame.style.setProperty("--app-frame-sidebar-column-closes", "1");
  const sidebar = frame.querySelector<HTMLElement>(".sidebar");
  const panes = frame.querySelector<HTMLElement>(".app-frame-panes");
  const toggle = frame.querySelector<HTMLElement>(".sidebar-toggle-button");
  const search = frame.querySelector<HTMLElement>(".sidebar-topbar-search");
  if (!sidebar || !panes || !toggle || !search) throw new Error("no frame");
  box(frame, () => ({ left: 0, width: 1200 }));
  box(sidebar, () => ({ left: Number.parseFloat(sidebar.style.marginInlineStart || "0"), width: 280 }));
  box(search, () => ({ left: 24, width: 28 }));
  return { frame, sidebar, panes, toggle };
}

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, "animate");
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("the sidebar slides as one strip with the chat", () => {
  const margins = (item: Played | undefined) => item?.keyframes.map((frame) => frame.marginInlineStart);

  it("closing: stays drawn at its open width and slides out while the chat's start edge follows it", async () => {
    const played = recordAnimations();
    const { frame, sidebar, panes } = frameWithSidebar();
    expect(prepareSidebarSlide(frame, true, 280)).toBe(true);
    const onEnd = vi.fn();
    slideSidebar(frame, true, onEnd);
    expect(sidebar.getAttribute("data-sidebar-sliding")).toBe("closing");
    expect(sidebar.style.width).toBe("280px");
    // The chat's start edge goes from the sidebar's end edge to the window's start; its end edge stays.
    expect(margins(played.find((item) => item.element === panes))).toEqual(["280px", "0px"]);
    expect(margins(played.find((item) => item.element === sidebar))).toEqual(["0px", "-280px"]);
    expect(played.some((item) => item.keyframes.some((key) => "opacity" in key))).toBe(false);
    played[0]?.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(sidebar.hasAttribute("data-sidebar-sliding")).toBe(false);
    expect(sidebar.style.width).toBe("");
  });

  it("opening: slides in from off-screen, the chat's end edge stays, and nothing fades", () => {
    const played = recordAnimations();
    const { frame, sidebar, panes } = frameWithSidebar();
    expect(prepareSidebarSlide(frame, false, 280)).toBe(true);
    slideSidebar(frame, false, () => {});
    expect(margins(played.find((item) => item.element === panes))).toEqual(["-280px", "0px"]);
    expect(margins(played.find((item) => item.element === sidebar))).toEqual(["-280px", "0px"]);
    expect(played.some((item) => item.keyframes.some((key) => "opacity" in key))).toBe(false);
  });

  it("the top bar's buttons that stay glide from their old places to their new ones", () => {
    const played = recordAnimations();
    const { frame, sidebar, toggle } = frameWithSidebar();
    // Compact (closed): the toggle sits at 138 px. Open: at 292 px from the sidebar's start.
    let open = false;
    box(toggle, () => ({
      left: (open ? 292 : 138) + Number.parseFloat(sidebar.style.marginInlineStart || "0"),
      width: 28,
    }));
    prepareSidebarSlide(frame, false, 280);
    open = true;
    sidebar.style.marginInlineStart = "-280px";
    slideSidebar(frame, false, () => {});
    const glide = played.find((item) => item.element === toggle);
    // Starts where it was on screen (138 px) while the sidebar is 280 px out; ends at its own place.
    expect(glide?.keyframes.map((key) => key.transform)).toEqual(["translateX(126px)", "translateX(0px)"]);
  });

  it("a toggle mid-slide reverses from where the chat is, and leaves the look to the next slide", () => {
    const played = recordAnimations();
    const { frame, panes } = frameWithSidebar();
    prepareSidebarSlide(frame, true, 280);
    const firstEnd = vi.fn();
    const stopFirst = slideSidebar(frame, true, firstEnd);
    // 180 px of the close are left when the user clicks again.
    panes.style.marginInlineStart = "180px";
    prepareSidebarSlide(frame, false, 280);
    stopFirst();
    expect(firstEnd).not.toHaveBeenCalled();
    const before = played.length;
    slideSidebar(frame, false, () => {});
    expect(margins(played.slice(before).find((item) => item.element === panes))).toEqual(["-100px", "0px"]);
  });

  it("does nothing where the styles don't say the sidebar's column closes", () => {
    const played = recordAnimations();
    const { frame } = frameWithSidebar();
    frame.style.setProperty("--app-frame-sidebar-column-closes", "0");
    expect(prepareSidebarSlide(frame, true, 280)).toBe(false);
    const onEnd = vi.fn();
    slideSidebar(frame, true, onEnd);
    expect(played).toHaveLength(0);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("the styles keep a sliding sidebar drawn and above the chat, with no list morph behind it", () => {
    expect(windowCss).toMatch(
      /\.app-frame-sidebar-closed\s*>\s*\.sidebar:not\(\[data-sidebar-sliding\]\)\s*>\s*:not\(\.sidebar-topbar\)/,
    );
    expect(windowCss).toMatch(
      /\.app-frame > \.sidebar\[data-sidebar-sliding\] \{[^}]*z-index: 1;[^}]*overflow: visible;/,
    );
    expect(windowCss).toContain("--app-frame-sidebar-column-closes: 1;");
    expect(shellCss).toMatch(
      /:is\(\.sidebar\[data-sidebar-sliding\], \.app-frame-sidebar-closed > \.sidebar\)\s*:is\(\.sidebar-chat-group, \.sidebar-chat-group > header\) \{\s*transition: none;/,
    );
  });
});

/** A chat whose scroll is `room()` px wide inside (12 px padding each side) and whose list is that wide. */
function chat(room: () => number) {
  const panel = document.createElement("div");
  panel.className = "conversation-panel";
  panel.style.setProperty("--conversation-column-width", "1440px");
  panel.innerHTML = `<div class="conversation-scroll" style="padding: 0 12px"><div class="virtual-chat-list"><div class="virtual-chat-row">Hello</div></div></div>`;
  document.body.append(panel);
  const scroll = panel.querySelector<HTMLElement>(".conversation-scroll");
  const list = panel.querySelector<HTMLElement>(".virtual-chat-list");
  const row = panel.querySelector<HTMLElement>(".virtual-chat-row");
  if (!scroll || !list || !row) throw new Error("no chat");
  Object.defineProperty(scroll, "clientWidth", { get: () => room() + 24 });
  box(scroll, () => ({ left: 0, width: room() + 24, height: 700 }));
  box(list, () => ({ left: 12, width: list.style.width ? Number.parseFloat(list.style.width) : room(), height: 700 }));
  box(row, () => ({ left: 12, width: 100, top: 100, height: 40 }));
  return { panel, list };
}

describe("the chat's text column keeps one width while a slide changes its room", () => {
  it("sidebar closing: keeps the narrower (old) width, then takes its own, cross-faded", () => {
    recordAnimations();
    let room = 881;
    const { panel, list } = chat(() => room);
    const release = holdChatColumns(panel, "sidebar", 280, "narrower");
    expect(list.style.width).toBe("881px");
    room = 1161;
    expect(chatColumnHeld(list)).toBe(true);
    release();
    expect(list.style.width).toBe("");
    expect(chatColumnHeld(list)).toBe(false);
    const copy = panel.querySelector("[data-chat-crossfade]");
    expect(copy?.getAttribute("aria-hidden")).toBe("true");
    expect(copy?.querySelector(".virtual-chat-row")?.textContent).toBe("Hello");
  });

  it("sidebar opening: takes the narrower (new) width at once, with no copy over the moving chat", () => {
    recordAnimations();
    const { panel, list } = chat(() => 1161);
    holdChatColumns(panel, "sidebar", -280, "narrower");
    expect(list.style.width).toBe("881px");
    expect(panel.querySelector("[data-chat-crossfade]")).toBeNull();
  });

  it("side panel opening: keeps the wider (closed-panel) width, so the panel covers the lines", () => {
    recordAnimations();
    const { panel, list } = chat(() => 1161);
    holdChatColumns(panel, "side-dock", -380, "wider");
    expect(list.style.width).toBe("1161px");
  });

  it("a reader scrolled up keeps the block they read where it was when the column re-wraps", () => {
    recordAnimations();
    let room = 881;
    const { panel, list } = chat(() => room);
    const scroll = panel.querySelector<HTMLElement>(".conversation-scroll");
    if (!scroll) throw new Error("no scroll");
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, get: () => 5000 });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, get: () => 700 });
    scroll.scrollTop = 1000;
    const read = document.createElement("p");
    list.querySelector(".virtual-chat-row")?.append(read);
    // The paragraph sits 40 px lower once the column is wider (lines above it in its row re-wrapped).
    const width = () => (list.style.width ? Number.parseFloat(list.style.width) : room);
    box(read, () => ({
      left: 12,
      width: 600,
      top: (width() > 1000 ? 340 : 300) - (scroll.scrollTop - 1000),
      height: 40,
    }));
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => read });
    const release = holdChatColumns(panel, "sidebar", 280, "narrower");
    room = 1161;
    release();
    expect(scroll.scrollTop).toBe(1040);
    Reflect.deleteProperty(document, "elementFromPoint");
  });

  it("a slide reversed mid-way keeps the width it held (no re-wrap)", () => {
    recordAnimations();
    let room = 881;
    const { panel, list } = chat(() => room);
    const first = holdChatColumns(panel, "sidebar", 280, "narrower");
    room = 1000;
    const second = holdChatColumns(panel, "sidebar", -280, "narrower");
    first();
    expect(list.style.width).toBe("881px");
    room = 881;
    second();
    expect(list.style.width).toBe("");
    expect(panel.querySelector("[data-chat-crossfade]")).toBeNull();
  });
});

describe("the side panel's terminal stays drawn while the panel slides closed", () => {
  it("is shown from the dock's shown pane, which keeps it through the close", () => {
    const previous = { owner: "atlas", mode: "terminal" as const };
    expect(shownSidePanelMode(previous, "none", "atlas", "closing")).toEqual(previous);
    expect(panelsTsx).toContain('<Show when={shownMode() === "terminal"}>{terminalPane(false)}</Show>');
    expect(panelsTsx).not.toContain('<Show when={activeRightPanel() === "terminal"}>');
  });
});

describe("a sidebar row is built once", () => {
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
  it("does not drop the rows to their estimates (the view would jump on every frame of a slide)", async () => {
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
        const size: ResizeObserverSize = { blockSize: height, inlineSize: width };
        const entry: ResizeObserverEntry = {
          target,
          contentRect: DOMRect.fromRect({ width, height }),
          borderBoxSize: [size],
          contentBoxSize: [size],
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
    // A slide frame: the chat's scroll is wider (its text column is held, so the rows are not).
    width = 880;
    const scrollObserver = observers.find((observer) => scroller && observer.targets.includes(scroller));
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
