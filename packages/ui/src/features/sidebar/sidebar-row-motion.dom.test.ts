// Fork (docs/fork/FEATURES.md, "Sidebar rows slide between groups"): a chat that left the Unread group
// jumped to its folder. Rows in the Unread and Waiting groups had no motion key, and the badge and time
// updates that follow every reorder cancelled the slide of the rows that did have one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSidebarRowMotion } from "./sidebar-row-motion";

const ROW_HEIGHT = 50;

interface FakeAnimation {
  keyframes: Keyframe[] | PropertyIndexedKeyframes;
  cancel: ReturnType<typeof vi.fn>;
  onfinish: (() => void) | null;
}

let animations: Map<HTMLElement, FakeAnimation[]>;

function row(id: string, options: { dragTarget: boolean }): HTMLElement {
  const element = document.createElement("div");
  element.className = "sidebar-agent-item";
  element.dataset.sidebarMotionId = id;
  if (options.dragTarget) element.dataset.chatId = id;
  element.textContent = id;
  return element;
}

/** Lays the rows out top to bottom in document order, as the browser would. */
function layOut(list: HTMLElement): void {
  const rows = [...list.querySelectorAll<HTMLElement>("[data-sidebar-motion-id], [data-section-id]")];
  rows.forEach((element, index) => {
    element.getBoundingClientRect = () => new DOMRect(0, index * ROW_HEIGHT, 100, ROW_HEIGHT);
  });
}

beforeEach(() => {
  animations = new Map();
  HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[] | PropertyIndexedKeyframes) {
    const animation: FakeAnimation = { keyframes, cancel: vi.fn(), onfinish: null };
    animations.set(this, [...(animations.get(this) ?? []), animation]);
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: the fake has only the members the row motion uses.
    return animation as unknown as Animation;
  };
});

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  document.body.replaceChildren();
});

async function mutationsSettle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("sidebar rows that leave the Unread group", () => {
  it("slide to their folder instead of jumping", async () => {
    const list = document.createElement("nav");
    list.getBoundingClientRect = () => new DOMRect(0, 0, 100, 600);
    const unread = document.createElement("section");
    const folder = document.createElement("section");
    unread.append(row("notes", { dragTarget: false }), row("charts", { dragTarget: false }));
    folder.append(row("launch", { dragTarget: true }));
    list.append(unread, folder);
    document.body.append(list);
    layOut(list);
    const motion = createSidebarRowMotion();
    motion.attach(list);

    // Both chats were read: the Unread group goes, and they land in the folder in its own order.
    unread.remove();
    folder.replaceChildren(
      row("charts", { dragTarget: true }),
      row("notes", { dragTarget: true }),
      row("launch", { dragTarget: true }),
    );
    layOut(list);
    await mutationsSettle();

    const slides = [...folder.querySelectorAll<HTMLElement>(":scope > *")].map((element) => {
      const keyframes = animations.get(element)?.[0]?.keyframes;
      return Array.isArray(keyframes) ? keyframes[0] : undefined;
    });
    // charts was second (50), is first (0); notes was first (0), is second (50); launch was third (100) and stays.
    expect(slides[0]).toEqual({ transform: "translate3d(0, 50px, 0)" });
    expect(slides[1]).toEqual({ transform: "translate3d(0, -50px, 0)" });
    expect(slides[2]).toBeUndefined();
    motion.detach();
  });

  it("keep sliding when a badge or a time changes right after the move", async () => {
    const list = document.createElement("nav");
    list.getBoundingClientRect = () => new DOMRect(0, 0, 100, 600);
    const a = row("a", { dragTarget: true });
    const b = row("b", { dragTarget: true });
    list.append(a, b);
    document.body.append(list);
    layOut(list);
    const motion = createSidebarRowMotion();
    motion.attach(list);

    list.append(a);
    layOut(list);
    await mutationsSettle();
    const slide = animations.get(a)?.[0];
    expect(slide).toBeDefined();

    // The unread badge goes a moment later: no row is added or removed.
    b.textContent = "b, read";
    await mutationsSettle();
    expect(slide?.cancel).not.toHaveBeenCalled();
    motion.detach();
  });

  it("skips re-measuring rows when only content inside chat rows mutates (e.g. chat switch)", async () => {
    const list = document.createElement("nav");
    const listRectSpy = vi.fn(() => new DOMRect(0, 0, 100, 600));
    list.getBoundingClientRect = listRectSpy;
    const a = row("a", { dragTarget: true });
    const b = row("b", { dragTarget: true });
    const badge = document.createElement("span");
    badge.className = "unread-badge";
    badge.textContent = "1";
    b.append(badge);
    list.append(a, b);
    document.body.append(list);
    layOut(list);
    const rowRectSpy = vi.spyOn(a, "getBoundingClientRect");

    const motion = createSidebarRowMotion();
    motion.attach(list);
    // Attach measures once, hoisting list.getBoundingClientRect() once per pass (not per row).
    expect(listRectSpy).toHaveBeenCalledTimes(1);
    listRectSpy.mockClear();
    rowRectSpy.mockClear();

    // Clicking a chat removes its unread badge inside the row without adding/removing any row.
    badge.remove();
    await mutationsSettle();
    await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));

    expect(listRectSpy).not.toHaveBeenCalled();
    expect(rowRectSpy).not.toHaveBeenCalled();
    motion.detach();
  });

  it("defers non-row structural mutations outside chat rows to the next animation frame", async () => {
    const list = document.createElement("nav");
    const listRectSpy = vi.fn(() => new DOMRect(0, 0, 100, 600));
    list.getBoundingClientRect = listRectSpy;
    const section = document.createElement("section");
    section.dataset.sectionId = "folder-1";
    const header = document.createElement("header");
    const a = row("a", { dragTarget: true });
    section.append(header, a);
    list.append(section);
    document.body.append(list);
    layOut(list);

    const motion = createSidebarRowMotion();
    motion.attach(list);
    listRectSpy.mockClear();

    // Mutate folder header (outside any chat row, no rows added/removed).
    const count = document.createElement("span");
    count.textContent = "2";
    header.append(count);
    await mutationsSettle();
    // Must not force a synchronous layout in the MutationObserver microtask.
    expect(listRectSpy).not.toHaveBeenCalled();

    // Deferred remeasure runs cleanly in the next animation frame.
    await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
    expect(listRectSpy).toHaveBeenCalledTimes(1);
    motion.detach();
  });
});

// Fork (docs/fork/FEATURES.md, "Sidebar updates cost near zero while bots stream"): every transition that
// ended in the list (a row's hover fill, a badge color) measured all rows, a forced layout per hovered row.
describe("sidebar row positions after a transition", () => {
  function transitionEnd(list: HTMLElement, propertyName: string) {
    let reads = 0;
    for (const element of list.querySelectorAll<HTMLElement>("[data-sidebar-motion-id]")) {
      const rect = element.getBoundingClientRect;
      element.getBoundingClientRect = () => {
        reads += 1;
        return rect.call(element);
      };
    }
    const event = new Event("transitionend", { bubbles: true });
    Object.defineProperty(event, "propertyName", { value: propertyName });
    list.querySelector("[data-sidebar-motion-id]")?.dispatchEvent(event);
    return reads;
  }

  it("are measured again only after a transition that can move a row", () => {
    const list = document.createElement("nav");
    list.getBoundingClientRect = () => new DOMRect(0, 0, 100, 600);
    list.append(row("notes", { dragTarget: true }), row("charts", { dragTarget: true }));
    document.body.append(list);
    layOut(list);
    const motion = createSidebarRowMotion();
    motion.attach(list);
    expect(transitionEnd(list, "background-color")).toBe(0);
    expect(transitionEnd(list, "opacity")).toBe(0);
    expect(transitionEnd(list, "grid-template-rows")).toBe(2);
    motion.detach();
  });
});
