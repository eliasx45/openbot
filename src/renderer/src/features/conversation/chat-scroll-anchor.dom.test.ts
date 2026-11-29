import { describe, expect, it } from "vitest";
import { captureScrollAnchor, followAnchorScroll, scrollAnchorShift } from "./chat-scroll-anchor";

// Fork (docs/fork/FEATURES.md #144): the chat keeps the row in view in place when a row above it changes size.
function chat(heights: number[], viewTop = 100) {
  const scroller = document.createElement("div");
  const list = document.createElement("div");
  scroller.append(list);
  document.body.append(scroller);
  const rows: HTMLElement[] = heights.map(() => {
    const row = document.createElement("div");
    list.append(row);
    return row;
  });
  const sizes = [...heights];
  let scrollTop = 0;
  Object.defineProperty(scroller, "scrollTop", {
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
  Object.defineProperty(scroller, "clientHeight", { get: () => 300 });
  scroller.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: viewTop, width: 400, height: 300 });
  const offset = (index: number) => sizes.slice(0, index).reduce((sum, size) => sum + size, 0);
  rows.forEach((row, index) => {
    Object.defineProperty(row, "offsetHeight", { get: () => sizes[index] ?? 0 });
    row.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 0, y: viewTop + offset(index) - scrollTop, width: 400, height: sizes[index] ?? 0 });
  });
  return {
    scroller,
    rows: list.children,
    top: (row: HTMLElement) => offset(rows.indexOf(row)),
    resize: (index: number, size: number) => {
      sizes[index] = size;
    },
    scrollTo: (value: number) => {
      scrollTop = value;
    },
  };
}

describe("the chat scroll anchor", () => {
  it("takes the row that holds the top edge of the view", () => {
    const view = chat([100, 100, 100, 100, 100, 100]);
    view.scrollTo(250);
    const anchor = captureScrollAnchor(view.scroller, view.rows, view.top);
    expect(anchor?.element).toBe(view.rows[2]);
    expect(anchor?.top).toBe(200);
  });

  it("gives the shift that keeps the view in place when a row above grows", () => {
    const view = chat([100, 100, 100, 100, 100, 100]);
    view.scrollTo(250);
    const anchor = captureScrollAnchor(view.scroller, view.rows, view.top);
    view.resize(0, 340);
    const shift = scrollAnchorShift(view.scroller, anchor, view.top);
    expect(shift).toBe(240);
    view.scrollTo(250 + shift);
    expect(view.rows[2]?.getBoundingClientRect().top).toBe(50);
  });

  it("gives no shift when a row in view or below grows", () => {
    const view = chat([100, 100, 100, 100, 100, 100]);
    view.scrollTo(250);
    const anchor = captureScrollAnchor(view.scroller, view.rows, view.top);
    view.resize(3, 400);
    view.resize(5, 400);
    expect(scrollAnchorShift(view.scroller, anchor, view.top)).toBe(0);
  });

  it("gives no shift after a jump, so a jump is not undone", () => {
    const view = chat([100, 100, 100, 100, 100, 100, 100, 100, 100, 100]);
    view.scrollTo(650);
    const anchor = captureScrollAnchor(view.scroller, view.rows, view.top);
    view.resize(0, 340);
    view.scrollTo(0);
    expect(scrollAnchorShift(view.scroller, anchor, view.top)).toBe(0);
  });

  it("follows its own scrolls while the chat follows the latest", () => {
    const view = chat([100, 100, 100, 100, 100, 100]);
    view.scrollTo(250);
    const anchor = captureScrollAnchor(view.scroller, view.rows, view.top);
    view.scrollTo(270);
    followAnchorScroll(anchor, view.scroller);
    view.resize(0, 160);
    expect(scrollAnchorShift(view.scroller, anchor, view.top, "view")).toBe(60);
  });

  it("counts the browser's clamp to the end when a row above gets shorter at the end of the chat", () => {
    const view = chat([100, 100, 100, 100, 100, 100]);
    view.scrollTo(300);
    const anchor = captureScrollAnchor(view.scroller, view.rows, view.top);
    view.resize(0, 40);
    view.scrollTo(240);
    expect(scrollAnchorShift(view.scroller, anchor, view.top, "view")).toBe(0);
    expect(scrollAnchorShift(view.scroller, anchor, view.top, "content")).toBe(0);
  });

  it("takes back a row above that got shorter while the view is not at the end", () => {
    const view = chat([100, 100, 100, 100, 100, 100]);
    view.scrollTo(250);
    const anchor = captureScrollAnchor(view.scroller, view.rows, view.top);
    view.resize(0, 40);
    expect(scrollAnchorShift(view.scroller, anchor, view.top, "view")).toBe(-60);
  });

  it("gives no shift for a row that is gone", () => {
    const view = chat([100, 100, 100]);
    view.scrollTo(150);
    const anchor = captureScrollAnchor(view.scroller, view.rows, view.top);
    anchor?.element.remove();
    expect(scrollAnchorShift(view.scroller, anchor, view.top)).toBe(0);
  });

  it("does not take a slide animation of a row for a move", () => {
    const view = chat([100, 100, 100, 100]);
    view.scrollTo(150);
    const anchor = captureScrollAnchor(view.scroller, view.rows, view.top);
    const row = view.rows.item(1);
    if (!(row instanceof HTMLElement)) throw new Error("no row");
    row.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 400, width: 400, height: 100 });
    expect(scrollAnchorShift(view.scroller, anchor, view.top)).toBe(0);
  });

  it("keeps the view in place when a block grows higher up in the same tall row", () => {
    const view = chat([100, 600, 100]);
    const row = view.rows.item(1);
    if (!(row instanceof HTMLElement)) throw new Error("no row");
    const blocks = [200, 200, 200].map(() => row.appendChild(document.createElement("div")));
    const blockSizes = [200, 200, 200];
    blocks.forEach((block, index) => {
      block.getBoundingClientRect = () => {
        const rowTop = row.getBoundingClientRect().top;
        const top = rowTop + blockSizes.slice(0, index).reduce((sum, size) => sum + size, 0);
        return DOMRect.fromRect({ x: 0, y: top, width: 400, height: blockSizes[index] ?? 0 });
      };
    });
    view.scrollTo(450);
    const anchor = captureScrollAnchor(view.scroller, view.rows, view.top);
    expect(anchor?.inner?.element).toBe(blocks[1]);
    blockSizes[0] = 290;
    expect(scrollAnchorShift(view.scroller, anchor, view.top)).toBe(90);
  });

  it("has no anchor in an empty chat", () => {
    const view = chat([]);
    expect(captureScrollAnchor(view.scroller, view.rows, view.top)).toBeUndefined();
  });
});
